"use strict";

// Node test for what a broker bill asks for.
//
// A bill is NOT only the policies of its own period: its total is
//
//   policies of the period - refunds + whatever is still unpaid from before
//
// and the earlier bills are then marked `carried` (they point at the new bill),
// so the broker settles one running total and can never be asked to pay the same
// money twice.
//
// Runs against the REAL InsuranceServer/db/brokerBills.js (see
// test/serverPath.cjs).
//
// Run with:  node test/server/brokerBillArrears.test.cjs   (or: npm test)

const { serverFile } = require("../serverPath.cjs");
const {
  billTotal,
  loadArrears,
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

console.log("Broker bills - period charges plus the unpaid balance before them");

(async () => {
  await check("the total is charges - refunds + arrears", async () => {
    eq(billTotal({ charges: 1240, refund: 0, arrears: 500 }), 1740, "arrears");
    eq(billTotal({ charges: 1240, refund: 90, arrears: 500 }), 1650, "refund");
    eq(billTotal({ charges: 300, refund: 400, arrears: 0 }), -100, "credit");
    eq(billTotal({ charges: 0, refund: 0, arrears: 250 }), 250, "arrears only");
    eq(billTotal(), 0, "nothing");
    eq(billTotal({ charges: "100.10", refund: "0.10", arrears: "0.20" }), 100.2, "strings");
    eq(billTotal({ charges: 0.1, refund: 0, arrears: 0.2 }), 0.3, "rounded");
  });

  await check("the unpaid bills before this one are the arrears", async () => {
    const queries = [];
    const db = {
      query: async (sql, params) => {
        queries.push({ sql: String(sql), params });
        return [[{ id: 2, Amount: "120.00" }, { id: 1, Amount: "80.50" }]];
      },
    };
    const arrears = await loadArrears(db, 7);
    eq(arrears.total, 200.5, "summed");
    eq(arrears.billIds, [2, 1], "the bills that are folded in");
    eq(queries[0].params, [7], "one broker");
    // Only a bill that is still payable counts: open, with money on it.
    const sql = queries[0].sql;
    if (!/Status = 'open'/.test(sql)) throw new Error("carried bills must not count");
    if (!/Amount > 0/.test(sql)) throw new Error("settled bills must not count");
  });

  await check("no unpaid bill means no arrears", async () => {
    const empty = { query: async () => [[]] };
    eq(await loadArrears(empty, 1), { total: 0, billIds: [] }, "empty");

    const broken = {
      query: async () => {
        throw new Error("no such table");
      },
    };
    eq(
      await loadArrears(broken, 1),
      { total: 0, billIds: [] },
      "a database without the table"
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
