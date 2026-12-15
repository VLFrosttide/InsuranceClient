"use strict";

// Node test for what a broker bill asks for and how the debts stay apart.
//
// A bill holds ONE payment period only: its total is
//
//   policies of the period - refunds
//
// An earlier bill that is still unpaid is NEVER folded into a new one: it stays
// open with its own total and is paid on its own (payments go to a single bill).
// Only an open bill is owed; a carried bill (written by the older model) and a
// paid one are not.
//
// Runs against the REAL InsuranceServer/db/brokerBills.js (see
// test/serverPath.cjs).
//
// Run with:  node test/server/brokerBillArrears.test.cjs   (or: npm test)

const fs = require("fs");
const { serverFile } = require("../serverPath.cjs");
const {
  billTotal,
  outstandingOf,
  serializeBill,
} = require(serverFile("db", "brokerBills.js"));

let passed = 0;
let failed = 0;
async function check(name, fn) {
  try {
    await fn();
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
function ok(value, msg) {
  if (!value) throw new Error(msg || "expected a truthy value");
}

console.log("Broker bills - one bill per period, never merged");

(async () => {
  await check("the total is charges - refunds (nothing carried over)", async () => {
    eq(billTotal({ charges: 1240, refund: 0 }), 1240, "charges");
    eq(billTotal({ charges: 1240, refund: 90 }), 1150, "refund");
    eq(billTotal({ charges: 300, refund: 400 }), -100, "credit");
    eq(billTotal(), 0, "nothing");
    eq(billTotal({ charges: "100.10", refund: "0.10" }), 100, "strings");
    eq(billTotal({ charges: 0.1, refund: 0.2 }), -0.1, "rounded");
    // An arrears figure is ignored: a bill never absorbs an earlier unpaid one.
    eq(billTotal({ charges: 1240, refund: 0, arrears: 500 }), 1240, "no arrears");
  });

  await check("creating a bill never folds the earlier open bills into it", async () => {
    const src = fs.readFileSync(serverFile("db", "brokerBills.js"), "utf8");
    ok(!src.includes("SET Status = 'carried'"), "the earlier bills stay open");
    ok(!src.includes("loadArrears"), "nothing is summed from the earlier bills");
    ok(
      !/total = billTotal\(\{[^}]*arrears/.test(src),
      "the total has no arrears term"
    );
  });

  await check("only an open bill is owed; carried and paid ones are not", async () => {
    // Newest first, as loadBills returns them.
    const bills = [
      { id: 4, status: "open", amount: 1740 },
      { id: 3, status: "carried", amount: 500 },
      { id: 2, status: "paid", amount: 900 },
      { id: 1, status: "open", amount: 0 },
    ];
    const owed = outstandingOf(bills);
    eq(owed.total, 1740, "the running total");
    eq(owed.count, 1, "one payable bill");
    eq(owed.oldestPeriodStart, undefined, "no period on this fixture");
    eq(owed.lastUnpaidId, 4, "the newest payable bill");
  });

  await check("each open bill stays separate and counts on its own", async () => {
    const bills = [
      { id: 2, status: "open", amount: 600 },
      { id: 1, status: "open", amount: 400, creditApplied: 50 },
    ];
    const owed = outstandingOf(bills);
    eq(owed.total, 950, "400 - 50 plus 600 - two separate bills");
    eq(owed.count, 2, "two payable bills");
    eq(owed.lastUnpaidId, 2, "the newest open bill");
  });

  await check("a carried bill remembers the bill that settled it", async () => {
    const bill = serializeBill({
      id: 3,
      BrokerId: 7,
      PeriodStart: "2026-12-01",
      PeriodEnd: "2026-12-14",
      Amount: 500,
      CarriedOver: 500,
      Status: "carried",
      CarriedIntoBillId: 4,
    });
    eq(bill.status, "carried", "status");
    eq(bill.carriedIntoBillId, 4, "where it went");
    eq(bill.amount, 500, "what it was");
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
