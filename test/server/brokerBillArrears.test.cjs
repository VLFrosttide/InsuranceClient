"use strict";

// Node test for what a broker bill asks for and how the debts stay apart.
//
// A bill asks for the broker's WHOLE debt at the end of its period:
//
//   Amount = max(0, -balance at the end of PeriodEnd)
//
// The balance already nets every payment the broker made (a top-up, a
// hand-over, an earlier bill paid), so the period's charges are information,
// not the total. Because the new bill carries the whole debt, an earlier bill
// that is still open is folded into it (marked `carried` and pointing at the
// new one): the same debt can never be paid twice - a broker has one payable
// bill at a time. Only an open bill is owed; a carried and a paid one are not.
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

console.log("Broker bills - the period-end-debt amount and the carried bills");

(async () => {
  await check("the total is the debt at the end of the period (the signed balance)", async () => {
    eq(billTotal({ balanceAtEnd: -1240 }), 1240, "a negative balance is owed");
    eq(billTotal({ balanceAtEnd: -1240.5 }), 1240.5, "cents");
    eq(billTotal({ balanceAtEnd: 300 }), 0, "a positive balance (credit) asks nothing");
    eq(billTotal({ balanceAtEnd: 0 }), 0, "settled");
    eq(billTotal(), 0, "nothing");
    eq(billTotal({ balanceAtEnd: "-100.10" }), 100.1, "strings");
    eq(billTotal({ balanceAtEnd: 0.1 }), 0, "rounded");
    // The charges are NOT the total: the balance already nets every payment the
    // broker made (the 500 inside the 740 of debt is not added again).
    eq(
      billTotal({ charges: 1240, refund: 0, balanceAtEnd: -740 }),
      740,
      "payments are inside the balance"
    );
  });

  await check("a new bill carries the whole debt and folds the earlier open bills into it", async () => {
    const src = fs.readFileSync(serverFile("db", "brokerBills.js"), "utf8");
    ok(
      /SET Status = 'carried', CarriedIntoBillId = \?/.test(src),
      "the earlier open bills point at the new one"
    );
    ok(
      /Status = 'open' AND Amount > 0 AND id <> \?/.test(src),
      "only the OTHER open bills are folded, never the new one"
    );
    ok(
      /const amount = billTotal\(\{\s*balanceAtEnd/.test(src),
      "the amount comes from the period-end balance, not charges - refund"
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

  await check("every open bill counts on its own, less what is already covered", async () => {
    const bills = [
      { id: 2, status: "open", amount: 600 },
      { id: 1, status: "open", amount: 400, creditApplied: 50, paymentsApplied: 30 },
    ];
    const owed = outstandingOf(bills);
    eq(owed.total, 920, "400 - 50 credit - 30 paid, plus 600");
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
