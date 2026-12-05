"use strict";

// Node test for the broker payment schedule.
//
// A bill is issued on the 1st and the 15th of every month, and a period is
// simply the half of the month:
//
//   the 15 Dec bill covers 1..14 Dec   (14 Dec 23:59:59 belongs to it)
//   the  1 Jan bill covers 15..31 Dec
//
// Three days are given to pay, counting the issue day: the 15 Dec bill is
// payable through 17 Dec and the broker is cut off from 18 Dec 00:00.
//
// Runs against the REAL InsuranceServer/Requests/PaymentSchedule.js (see
// test/serverPath.cjs), so a change to the rules is caught here.
//
// Run with:  node test/server/paymentSchedule.test.cjs   (or: npm test)

const { serverFile } = require("../serverPath.cjs");
const schedule = require(serverFile("Requests", "PaymentSchedule.js"));

const {
  getSchedule,
  nextCutoff,
  periodFor,
  periodContaining,
  nextPeriodStart,
  previousPeriodStart,
  lastClosedPeriod,
  periodStartFor,
  shiftDays,
  GRACE_DAYS,
} = schedule;

let passed = 0;
let failed = 0;
function check(name, fn) {
  try {
    fn();
    passed++;
    console.log("  PASS  " + name);
  } catch (err) {
    failed++;
    console.log("  FAIL  " + name + "  -> " + err.message);
  }
}
function eq(actual, expected, msg) {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b)
    throw new Error((msg || "values differ") + ` (got ${a}, want ${b})`);
}
const window = (start) => {
  const p = periodFor(start);
  return {
    periodStart: p.periodStart,
    periodEnd: p.periodEnd,
    cutoff: p.cutoff,
    dueBy: p.dueBy,
    cutOffFrom: p.cutOffFrom,
  };
};

console.log("Broker payment schedule - bills on the 1st and the 15th");

check("the 15 Dec bill covers 1..14 Dec, the 1 Jan bill 15..31 Dec", () => {
  eq(
    window("2026-12-01"),
    {
      periodStart: "2026-12-01",
      periodEnd: "2026-12-14",
      cutoff: "2026-12-15",
      dueBy: "2026-12-17",
      cutOffFrom: "2026-12-18",
    },
    "the 15 Dec bill"
  );
  eq(
    window("2026-12-15"),
    {
      periodStart: "2026-12-15",
      periodEnd: "2026-12-31",
      cutoff: "2027-01-01",
      dueBy: "2027-01-03",
      cutOffFrom: "2027-01-04",
    },
    "the 1 Jan bill"
  );
});

check("14 Dec 23:59:59 is in the December bill, 15 Dec 00:00 is not", () => {
  eq(periodStartFor("2026-12-14 23:59:59"), "2026-12-01", "last moment");
  eq(periodStartFor("2026-12-14"), "2026-12-01", "the day itself");
  eq(periodStartFor("2026-12-01 00:00:00"), "2026-12-01", "first moment");
  eq(periodStartFor("2026-12-15 00:00:00"), "2026-12-15", "the next bill");
  eq(periodStartFor("2026-11-30 23:59:59"), "2026-11-15", "previous bill");
});

check("three days are given, counting the issue day", () => {
  for (const start of ["2026-11-15", "2026-12-01", "2026-12-15"]) {
    const p = periodFor(start);
    eq(p.graceDays, GRACE_DAYS, start + ": grace days");
    eq(
      p.dueBy,
      shiftDays(p.cutoff, GRACE_DAYS - 1),
      start + ": grace ends two days after the issue"
    );
    eq(
      p.cutOffFrom,
      shiftDays(p.dueBy, 1),
      start + ": blocked the next midnight"
    );
  }
});

check("month lengths: 30, 31 and February (plain and leap)", () => {
  eq(periodFor("2027-04-15").periodEnd, "2027-04-30", "April");
  eq(periodFor("2027-04-15").cutoff, "2027-05-01", "April cutoff");
  eq(periodFor("2027-02-15").periodEnd, "2027-02-28", "February");
  eq(periodFor("2027-02-15").cutoff, "2027-03-01", "February cutoff");
  eq(periodFor("2028-02-15").periodEnd, "2028-02-29", "leap February");
  eq(periodFor("2028-02-15").cutoff, "2028-03-01", "leap cutoff");
  eq(periodFor("2027-12-15").cutoff, "2028-01-01", "year rollover");
  eq(periodFor("2027-12-15").dueBy, "2028-01-03", "grace over New Year");
});

check("period lengths are what the calendar says", () => {
  eq(periodFor("2027-01-01").periodLengthDays, 14, "1..14");
  eq(periodFor("2027-01-15").periodLengthDays, 17, "15..31");
  eq(periodFor("2027-04-15").periodLengthDays, 16, "15..30");
  eq(periodFor("2028-02-15").periodLengthDays, 15, "15..29");
});

check("the billing run closes the period that just ended", () => {
  const closed = (day) => {
    const p = lastClosedPeriod(day);
    return [p.periodStart, p.periodEnd, p.cutoff];
  };
  eq(closed("2026-12-05"), ["2026-11-15", "2026-11-30", "2026-12-01"], "5 Dec");
  eq(closed("2026-12-14"), ["2026-11-15", "2026-11-30", "2026-12-01"], "14 Dec");
  eq(closed("2026-12-15"), ["2026-12-01", "2026-12-14", "2026-12-15"], "15 Dec");
  eq(closed("2026-12-16"), ["2026-12-01", "2026-12-14", "2026-12-15"], "16 Dec");
  eq(closed("2027-01-01"), ["2026-12-15", "2026-12-31", "2027-01-01"], "1 Jan");
  eq(closed("2027-01-14"), ["2026-12-15", "2026-12-31", "2027-01-01"], "14 Jan");
  eq(closed("2027-01-15"), ["2027-01-01", "2027-01-14", "2027-01-15"], "15 Jan");
});

check("today (2026-12-05) is the 1..14 December period", () => {
  const s = getSchedule("2026-12-05");
  eq(s.periodStart, "2026-12-01", "period start");
  eq(s.periodEnd, "2026-12-14", "period end");
  eq(s.cutoff, "2026-12-15", "issued on");
  eq(s.dueBy, "2026-12-17", "payable through");
  eq(s.cutOffFrom, "2026-12-18", "blocked from");
  eq(s.periodLengthDays, 14, "length");
  eq(s.graceDays, 3, "grace days");
  eq(nextCutoff("2026-12-05"), "2026-12-15", "nextCutoff");
});

check("24 consecutive periods cover every day exactly once", () => {
  let start = periodStartFor("2026-11-01");
  const seen = [];
  for (let i = 0; i < 24; i++) {
    const period = periodFor(start);
    seen.push(start);
    eq(
      period.periodEnd,
      shiftDays(nextPeriodStart(start), -1),
      `${start}: the period ends where the next one starts`
    );
    eq(
      period.cutoff,
      nextPeriodStart(start),
      `${start}: the next start is this period's issue day`
    );
    eq(
      previousPeriodStart(nextPeriodStart(start)),
      start,
      `${start}: stepping back returns here`
    );
    start = nextPeriodStart(start);
  }
  eq(
    seen,
    [
      "2026-11-01", "2026-11-15", "2026-12-01", "2026-12-15", "2027-01-01",
      "2027-01-15", "2027-02-01", "2027-02-15", "2027-03-01", "2027-03-15",
      "2027-04-01", "2027-04-15", "2027-05-01", "2027-05-15", "2027-06-01",
      "2027-06-15", "2027-07-01", "2027-07-15", "2027-08-01", "2027-08-15",
      "2027-09-01", "2027-09-15", "2027-10-01", "2027-10-15",
    ],
    "the walk"
  );
});

check("a day between two periods resolves to the one containing it", () => {
  eq(periodFor("2027-01-07").periodStart, "2027-01-01", "inside 1..14");
  eq(periodFor("2027-01-20").periodStart, "2027-01-15", "inside 15..31");
  eq(periodContaining("2027-02-03").periodStart, "2027-02-01", "contains");
  eq(periodFor("2026-11-30").periodStart, "2026-11-15", "the month's end");
});

check("an invalid value is refused instead of guessed", () => {
  eq(periodStartFor("not a date"), null, "periodStartFor");
  eq(periodFor("nope"), null, "periodFor");
  eq(nextPeriodStart("nope"), null, "nextPeriodStart");
  eq(previousPeriodStart(""), null, "previousPeriodStart");
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);

