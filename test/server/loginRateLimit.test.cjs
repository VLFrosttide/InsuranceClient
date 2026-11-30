"use strict";

// Node test for the login brute-force lockout
// (InsuranceServer/Requests/LoginRateLimit.js).
//
// Policy: 10 failures in 60 s -> 5 min; the next 10 -> 30 min; the next 10 ->
// 3 hours. A successful login clears the bucket.
//
// Run with:  node test/server/loginRateLimit.test.cjs   (or: npm test)

const { serverFile } = require("../serverPath.cjs");

const limiter = require(serverFile("Requests", "LoginRateLimit.js"));

let passed = 0;
let failed = 0;
function check(name, fn) {
  try {
    fn();
    passed++;
    console.log("  PASS  " + name);
  } catch (err) {
    failed++;
    console.log("  FAIL  " + name + "  -> " + (err && err.message ? err.message : err));
  }
}
function eq(actual, expected, msg) {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error((msg || "values differ") + ` (got ${a}, want ${b})`);
}
function ok(cond, msg) {
  if (!cond) throw new Error(msg || "expected truthy");
}

function failTimes(ip, count, start) {
  for (let i = 0; i < count; i++) limiter.recordFailure(ip, start + i);
}

console.log("login rate limit");

check("ten failures in a minute lock for five minutes", () => {
  limiter.reset();
  const ip = "203.0.113.10";
  const t = 1_000_000;
  failTimes(ip, 9, t);
  eq(limiter.check(ip, t + 9).allowed, true, "nine failures must not lock");

  const lock = limiter.recordFailure(ip, t + 9);
  eq(lock.locked, true, "the tenth failure locks");
  eq(lock.level, 1, "first lock level");
  eq(lock.retryAfterSeconds, 300, "five minutes");

  const blocked = limiter.check(ip, t + 10);
  eq(blocked.allowed, false, "blocked during the lock");
  ok(blocked.retryAfterSeconds > 290, "remaining lock time");
  eq(limiter.check(ip, t + 300_010).allowed, true, "unlocked after five minutes");
});

check("the next ten failures lock for thirty minutes", () => {
  limiter.reset();
  const ip = "203.0.113.11";
  const t = 2_000_000;
  failTimes(ip, 10, t);
  eq(limiter.check(ip, t + 10).allowed, false, "first lock");

  const after = t + 300_010;
  eq(limiter.check(ip, after).allowed, true, "first lock expired");
  failTimes(ip, 10, after);
  const second = limiter.check(ip, after + 10);
  eq(second.allowed, false, "second lock");
  eq(second.level, 2, "second level");
  ok(second.retryAfterSeconds > 1790, "thirty minutes");
});

check("the third ten failures lock for three hours and stay there", () => {
  limiter.reset();
  const ip = "203.0.113.12";
  const t = 3_000_000;
  failTimes(ip, 10, t);
  const t2 = t + 300_010;
  failTimes(ip, 10, t2);
  const t3 = t2 + 1_800_010;
  failTimes(ip, 10, t3);

  const third = limiter.check(ip, t3 + 10);
  eq(third.allowed, false, "third lock");
  eq(third.level, 3, "third level");
  ok(third.retryAfterSeconds > 10_790, "three hours");

  const t4 = t3 + 10_800_010;
  failTimes(ip, 10, t4);
  const fourth = limiter.check(ip, t4 + 10);
  eq(fourth.level, 3, "further rounds stay at three hours");
  ok(fourth.retryAfterSeconds > 10_790, "still three hours");
});

check("a successful login clears the failures and the level", () => {
  limiter.reset();
  const ip = "203.0.113.13";
  const t = 4_000_000;
  failTimes(ip, 9, t);
  limiter.recordSuccess(ip);
  failTimes(ip, 9, t + 20);
  eq(limiter.check(ip, t + 21).allowed, true, "the old nine were forgotten");
});

check("a day of quiet forgets the escalation level", () => {
  limiter.reset();
  const ip = "203.0.113.14";
  const t = 5_000_000;
  failTimes(ip, 10, t);
  const nextDay = t + 24 * 60 * 60 * 1000 + 100_000;
  failTimes(ip, 9, nextDay);
  const lock = limiter.recordFailure(ip, nextDay + 9);
  eq(lock.level, 1, "starts again at five minutes");
  eq(lock.retryAfterSeconds, 300, "five minutes after the quiet day");
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
