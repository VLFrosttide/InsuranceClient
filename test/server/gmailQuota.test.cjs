"use strict";

// Node test for the Gmail quota guard (InsuranceServer/Mail/quota.js) and for the
// two memories in the mail store that keep one mailbox inside its rate limit:
// messages that will never become a card are not read again, and a label change
// Gmail already confirmed is not sent twice.
//
// Why it matters: the Gmail API allows 6,000 quota units a minute PER MAILBOX
// (one `messages.send` is 100). Re-reading an inbox's whole unread backlog on
// every poll put Account3 beyond that permanently, and then every feature of that
// mailbox failed - including the reply that carries a policy to its broker, which
// used to be dropped because Google answers a quota error with a 403.
//
// Run with:  node test/server/gmailQuota.test.cjs   (or: npm test)

const { serverFile } = require("../serverPath.cjs");

const QUOTA = serverFile("Mail", "quota.js");
const STORE = serverFile("Mail", "mailStore.js");

const quota = require(QUOTA);

// A fresh mail store, as a restarted server would have (its maps are module
// state, so the checks must not share them).
function loadStore() {
  delete require.cache[require.resolve(STORE)];
  return require(STORE);
}

let passed = 0;
let failed = 0;
function check(name, fn) {
  try {
    fn();
    passed++;
    console.log("  PASS  " + name);
  } catch (err) {
    failed++;
    console.log("  FAIL  " + name);
    console.log("        " + (err && err.message ? err.message : err));
  }
}
async function checkAsync(name, fn) {
  try {
    await fn();
    passed++;
    console.log("  PASS  " + name);
  } catch (err) {
    failed++;
    console.log("  FAIL  " + name);
    console.log("        " + (err && err.message ? err.message : err));
  }
}
function eq(actual, expected, label) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${label}: expected ${e}, got ${a}`);
}
function ok(cond, label) {
  if (!cond) throw new Error(label || "expected truthy");
}

// The exact error the production log is full of (Google answers it with a 403).
function gmailQuotaError() {
  return Object.assign(
    new Error(
      "Quota exceeded for quota metric 'Total Query Cost' and limit " +
        "'Units per minute per user' of service 'gmail.googleapis.com' for " +
        "consumer 'project_number:147492728300'."
    ),
    { code: 403 }
  );
}
(async () => {
  console.log("Gmail quota guard");

  check("the production quota error is recognised", () => {
    eq(quota.isQuotaError(gmailQuotaError()), true, "403 Total Query Cost");
  });

  check("a 429 and the classic rate-limit reason are recognised too", () => {
    eq(quota.isQuotaError({ code: 429 }), true, "429");
    eq(
      quota.isQuotaError({
        code: 403,
        message: "User-rate limit exceeded.",
        errors: [{ reason: "rateLimitExceeded" }],
      }),
      true,
      "errors[].reason"
    );
  });

  check("a real failure is not mistaken for a quota error", () => {
    eq(quota.isQuotaError(new Error("Original email not found")), false, "generic");
    eq(
      quota.isQuotaError(Object.assign(new Error("not found"), { code: 404 })),
      false,
      "404"
    );
    eq(quota.isQuotaError(null), false, "null");
  });

  check("the guard's own error counts as a quota error", () => {
    const err = quota.makeQuotaError("Account3", 61000, "sending the reply");
    eq(quota.isQuotaError(err), true, "recognised");
    eq(err.retryInMs, 61000, "carries the wait");
    ok(/Account3/.test(err.message), "names the mailbox: " + err.message);
    ok(/retry in 61s/.test(err.message), "says how long: " + err.message);
  });

  check("the guard's own refusal stops the work without a cooldown", () => {
    quota.reset();
    const err = quota.makeQuotaError("Account3", 5000, "reading a message");
    eq(quota.noteQuotaError("Account3", err), true, "the caller is told to stop");
    eq(quota.isBlocked("Account3"), false, "no cooldown: the budget did the job");

    // An answer from Google itself still cools the mailbox down.
    eq(quota.noteQuotaError("Account3", gmailQuotaError()), true, "recorded");
    eq(quota.isBlocked("Account3"), true, "cooling down");
  });

  check("a quota error starts a cooldown that doubles while it lasts", () => {
    quota.reset();
    quota.noteQuotaError("Account3", gmailQuotaError());
    const first = quota.cooldownRemaining("Account3");
    ok(first > 0 && first <= 60000, "first cooldown is a minute: " + first);
    eq(quota.isBlocked("Account3"), true, "blocked");

    // A second error while the first cooldown is still running doubles the wait.
    quota.noteQuotaError("Account3", gmailQuotaError());
    const second = quota.cooldownRemaining("Account3");
    ok(second > first, `second cooldown is longer (${second} > ${first})`);
  });

  check("the cooldown ends on its own and on the next success", () => {
    quota.reset();
    quota.noteQuotaError("Account3", gmailQuotaError());
    const later = Date.now() + 16 * 60 * 1000;
    eq(quota.isBlocked("Account3", later), false, "expired after the wait");

    quota.reset();
    quota.noteQuotaError("Account2", gmailQuotaError());
    quota.noteSuccess("Account2");
    eq(quota.isBlocked("Account2"), false, "cleared by a success");
  });

  check("a blocked mailbox is not charged and reports how long to wait", () => {
    quota.reset();
    quota.noteQuotaError("Account3", gmailQuotaError());
    const result = quota.take("Account3", quota.COSTS.get);
    eq(result.ok, false, "refused");
    ok(result.retryInMs > 0, "says how long: " + result.retryInMs);
  });

  check("the minute budget stops a burst before Google does", () => {
    quota.reset();
    const before = process.env.GMAIL_UNITS_PER_MINUTE;
    process.env.GMAIL_UNITS_PER_MINUTE = "100";
    try {
      eq(quota.take("Account1", 50).ok, true, "first call fits");
      eq(quota.take("Account1", 50).ok, true, "second call fits");
      const refused = quota.take("Account1", 50);
      eq(refused.ok, false, "third one is over the minute");
      eq(refused.used, 100, "what was spent");
      ok(refused.retryInMs > 0, "when the window frees up");
      eq(quota.snapshot("Account1").used, 100, "snapshot");

      // The window rolls: the same call is allowed a minute later.
      const later = Date.now() + quota.WINDOW_MS + 1;
      eq(quota.take("Account1", 50, later).ok, true, "new minute");
    } finally {
      if (before === undefined) delete process.env.GMAIL_UNITS_PER_MINUTE;
      else process.env.GMAIL_UNITS_PER_MINUTE = before;
    }
  });

  check("each mailbox has its own budget", () => {
    quota.reset();
    const before = process.env.GMAIL_UNITS_PER_MINUTE;
    process.env.GMAIL_UNITS_PER_MINUTE = "10";
    try {
      eq(quota.take("Account1", 10).ok, true, "Account1 spends its minute");
      eq(quota.take("Account1", 10).ok, false, "Account1 is done");
      eq(quota.take("Account3", 10).ok, true, "Account3 is unaffected");
    } finally {
      if (before === undefined) delete process.env.GMAIL_UNITS_PER_MINUTE;
      else process.env.GMAIL_UNITS_PER_MINUTE = before;
    }
  });


  console.log("\nMail store: messages that can never become a card");

  check("an ignored message is remembered for a day, then forgotten", () => {
    const store = loadStore();
    eq(store.isIgnored("Account3", "m1"), false, "unknown");
    store.markIgnored("Account3", "m1");
    eq(store.isIgnored("Account3", "m1"), true, "remembered");
    eq(store.isIgnored("Account3", "m2"), false, "other id");
    eq(store.isIgnored("Account2", "m1"), false, "other inbox");

    // Still remembered an hour later (the default TTL is a day) ...
    const hourLater = Date.now() + 60 * 60 * 1000;
    eq(store.isIgnored("Account3", "m1", hourLater), true, "still ignored");

    // ... and forgotten after it.
    const dayLater = Date.now() + 25 * 60 * 60 * 1000;
    eq(store.isIgnored("Account3", "m1", dayLater), false, "expired");

    store.markIgnored("Account3", "m3");
    store.forgetIgnored("Account3", "m3");
    eq(store.isIgnored("Account3", "m3"), false, "forgotten");
  });

  check("a message that becomes a card is no longer ignored", () => {
    const store = loadStore();
    store.markIgnored("Account3", "m1");
    store.add({
      account: "Account3",
      messageId: "m1",
      threadId: "t1",
      from: "Broker <broker@example.com>",
      subject: "Policy",
      body: "Hi",
    });
    eq(store.isIgnored("Account3", "m1"), false, "cleared by add()");
  });

  console.log("\nMail store: Gmail label changes");

  await checkAsync("the same label state is sent to Gmail only once", async () => {
    const store = loadStore();
    quota.reset();
    const calls = [];
    store.setGmail("Account3", {
      users: {
        messages: {
          modify: async (req) => {
            calls.push(req.requestBody);
            return { data: {} };
          },
        },
      },
    });

    await store.markRead("Account3", "m1");
    await store.markRead("Account3", "m1"); // same state: no second call
    eq(calls.length, 1, "one modify");
    eq(calls[0], { removeLabelIds: ["UNREAD"] }, "read");

    await store.markUnread("Account3", "m1");
    eq(calls.length, 2, "the state really changed");
    eq(calls[1], { addLabelIds: ["UNREAD"] }, "unread");

    await store.markUnread("Account3", "m1");
    eq(calls.length, 2, "still two");
  });

  await checkAsync("no label change is sent while the minute is spent", async () => {
    const store = loadStore();
    quota.reset();
    const calls = [];
    store.setGmail("Account3", {
      users: {
        messages: {
          modify: async (req) => {
            calls.push(req.requestBody);
            return { data: {} };
          },
        },
      },
    });

    const before = process.env.GMAIL_UNITS_PER_MINUTE;
    process.env.GMAIL_UNITS_PER_MINUTE = "1"; // nothing left to spend
    try {
      await store.markRead("Account3", "m1");
      eq(calls.length, 0, "no call");
      // It is not remembered as applied either, so the next sync retries it.
      process.env.GMAIL_UNITS_PER_MINUTE = "100";
      await store.markRead("Account3", "m1");
      eq(calls.length, 1, "sent once the budget is back");
    } finally {
      if (before === undefined) delete process.env.GMAIL_UNITS_PER_MINUTE;
      else process.env.GMAIL_UNITS_PER_MINUTE = before;
    }
  });

  await checkAsync("a quota error from Gmail blocks the mailbox at once", async () => {
    const store = loadStore();
    quota.reset();
    store.setGmail("Account3", {
      users: {
        messages: {
          modify: async () => {
            throw gmailQuotaError();
          },
        },
      },
    });

    let thrown = null;
    try {
      await store.markRead("Account3", "m1");
    } catch (err) {
      thrown = err;
    }
    ok(thrown, "the caller still sees the failure");
    eq(quota.isBlocked("Account3"), true, "the mailbox is cooling down");
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});

