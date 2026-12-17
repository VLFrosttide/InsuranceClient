"use strict";

// Node test for the bill credit reconciliation against the broker's BALANCE.
//
// Credit is any positive balance the broker has (payments - charges > 0),
// whatever made it: a handover, a branch top-up ("increase"), an annulment
// refund, a deletion. An open bill is a snapshot taken at its period's end and
// is never lowered by money that arrived afterwards, so a broker in credit can
// still carry an "open" bill its money already covers.
//
// reconcileBillCredit() fixes that, idempotently:
//   - a credit row dated AFTER a bill's period end is applied to the bill
//     (CreditApplied, marked paid when covered);
//   - a credit row dated ON/BEFORE the bill's period end is already inside the
//     bill's Amount (the period-end balance nets it), so it is consumed instead
//     of being applied a second time;
//   - a positive balance settles every open bill from that credit and consumes
//     leftover credit rows (the money is the balance itself).
//
// Runs against the REAL InsuranceServer/db/brokerBills.js (see
// test/serverPath.cjs).
//
// Run with:  node test/server/brokerBillBalanceCredit.test.cjs   (or: npm test)

const fs = require("fs");
const { serverFile } = require("../serverPath.cjs");
const bills = require(serverFile("db", "brokerBills.js"));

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
  if (a !== b) throw new Error((msg || "values differ") + ` (got ${a}, want ${b})`);
}
function ok(value, msg) {
  if (!value) throw new Error(msg || "expected a truthy value");
}

function fakeDb({ balance = 0, billRows = [], credits = [] } = {}) {
  const state = {
    balance,
    bills: billRows.map((b, i) => ({
      id: b.id || i + 1,
      BrokerId: 7,
      PeriodStart: "2026-12-01",
      PeriodEnd: "2026-12-14",
      Amount: 100,
      CreditApplied: 0,
      PaymentsApplied: 0,
      Status: "open",
      PaymentType: null,
      ...b,
    })),
    credits: credits.map((c, i) => ({
      id: c.id || i + 1,
      BrokerId: 7,
      Remaining: 0,
      CreatedAt: "2026-12-10 10:00:00",
      ...c,
    })),
    updates: [],
  };
  const query = async (sql, params = []) => {
    const s = String(sql).replace(/\s+/g, " ").trim();
    const p = params || [];
    if (
      s.startsWith("CREATE TABLE IF NOT EXISTS broker_bills") ||
      s.startsWith("CREATE TABLE IF NOT EXISTS broker_bill_credits") ||
      s.startsWith("ALTER TABLE broker_bills")
    ) {
      return [{}];
    }
    if (
      s.startsWith("SELECT id, Amount, CreditApplied, PaymentsApplied FROM broker_bills") &&
      s.includes("CreditApplied + PaymentsApplied > Amount")
    ) {
      return [
        state.bills
          .filter(
            (b) =>
              b.Status === "open" &&
              Number(b.CreditApplied) + Number(b.PaymentsApplied) > Number(b.Amount)
          )
          .map((b) => ({
            id: b.id,
            Amount: b.Amount,
            CreditApplied: b.CreditApplied,
            PaymentsApplied: b.PaymentsApplied,
          })),
      ];
    }
    if (
      s.startsWith(
        "SELECT id, PeriodStart, PeriodEnd, Amount, CreditApplied, PaymentsApplied FROM broker_bills"
      ) &&
      s.includes("Status = 'open' AND Amount > 0")
    ) {
      return [
        state.bills
          .filter(
            (b) =>
              Number(b.BrokerId) === Number(p[0]) &&
              b.Status === "open" &&
              Number(b.Amount) > 0
          )
          .sort(
            (a, b) =>
              String(a.PeriodStart).localeCompare(String(b.PeriodStart)) || a.id - b.id
          ),
      ];
    }
    if (s.startsWith("SELECT CashBalance FROM brokers WHERE id = ?")) {
      return [[{ CashBalance: state.balance }]];
    }
    if (s.startsWith("SELECT id, Remaining, CreatedAt FROM broker_bill_credits")) {
      return [
        state.credits
          .filter((c) => Number(c.BrokerId) === Number(p[0]) && Number(c.Remaining) > 0)
          .sort(
            (a, b) =>
              String(a.CreatedAt).localeCompare(String(b.CreatedAt)) || a.id - b.id
          ),
      ];
    }
    if (s.startsWith("SELECT COALESCE(SUM(Remaining), 0) AS credit")) {
      const sum = state.credits
        .filter((c) => Number(c.BrokerId) === Number(p[0]) && Number(c.Remaining) > 0)
        .reduce((acc, c) => acc + Number(c.Remaining), 0);
      return [[{ credit: sum }]];
    }
    if (
      s.startsWith("UPDATE broker_bills SET CreditApplied = ?, Status = 'paid'") &&
      s.includes("PaidBy = ?")
    ) {
      const bill = state.bills.find((b) => b.id === Number(p[3]) && b.Status === "open");
      state.updates.push({ sql: s, params: p });
      if (bill) {
        bill.CreditApplied = Number(p[0]);
        bill.Status = "paid";
        bill.PaidAt = p[1];
        bill.PaidBy = p[2];
        bill.PaymentType = "credit";
      }
      return [{ affectedRows: bill ? 1 : 0 }];
    }
    if (s.startsWith("UPDATE broker_bills SET CreditApplied = ? WHERE id = ?")) {
      const bill = state.bills.find((b) => b.id === Number(p[1]));
      state.updates.push({ sql: s, params: p });
      if (bill) bill.CreditApplied = Number(p[0]);
      return [{ affectedRows: bill ? 1 : 0 }];
    }
    if (s.startsWith("UPDATE broker_bill_credits SET Remaining = ? WHERE id = ?")) {
      const credit = state.credits.find((c) => c.id === Number(p[1]));
      state.updates.push({ sql: s, params: p });
      if (credit) credit.Remaining = Number(p[0]);
      return [{ affectedRows: credit ? 1 : 0 }];
    }
    throw new Error("unexpected SQL in test: " + s);
  };
  return { state, query };
}

console.log("Broker bills - credit reconciliation against the balance");
(async () => {
  await check("a positive balance settles an open bill its credit covers", async () => {
    const db = fakeDb({ balance: 150, billRows: [{ id: 1, Amount: 100 }] });
    const res = await bills.reconcileBillCredit(db, 7);
    eq(res.applied, [{ billId: 1, amount: 100, source: "balance" }], "applied from balance");
    eq(db.state.bills[0].CreditApplied, 100, "credit recorded on the bill");
    eq(db.state.bills[0].Status, "paid", "bill marked paid");
    eq(db.state.bills[0].PaymentType, "credit", "paid from credit");
    eq(db.state.balance, 150, "the balance stays credit for future charges");
    eq(bills.outstandingOf(db.state.bills.map(bills.serializeBill)).total, 0, "nothing owed");
    const again = await bills.reconcileBillCredit(db, 7);
    eq(again.changed, 0, "second pass is a no-op");
    eq(again.applied, [], "nothing applied again");
  });

  await check("a positive balance settles every open bill and consumes leftover credit", async () => {
    const db = fakeDb({
      balance: 40,
      billRows: [
        { id: 1, PeriodStart: "2026-11-15", PeriodEnd: "2026-11-30", Amount: 100 },
        { id: 2, PeriodStart: "2026-12-01", PeriodEnd: "2026-12-14", Amount: 50 },
      ],
      credits: [{ id: 9, Remaining: 30, CreatedAt: "2026-12-16 10:00:00" }],
    });
    const res = await bills.reconcileBillCredit(db, 7);
    eq(db.state.bills[0].Status, "paid", "older bill settled");
    eq(db.state.bills[0].CreditApplied, 100, "older bill covered by credit");
    eq(db.state.bills[1].Status, "paid", "newer bill settled");
    eq(db.state.bills[1].CreditApplied, 50, "newer bill covered by credit");
    eq(db.state.credits[0].Remaining, 0, "handover credit spent once, never applied twice");
    ok(res.applied.length >= 2, "both bills reported");
    eq(bills.outstandingOf(db.state.bills.map(bills.serializeBill)).total, 0, "nothing owed");
  });

  await check("credit dated after the bill's period end is applied to it", async () => {
    // Balance is still negative (the bill is genuinely owed): the handover on
    // 16 Dec came after the 14 Dec period end, so it was not in the bill's
    // Amount and must be applied now.
    const db = fakeDb({
      balance: -50,
      billRows: [{ id: 1, PeriodEnd: "2026-12-14", Amount: 100 }],
      credits: [{ id: 3, Remaining: 150, CreatedAt: "2026-12-16 10:00:00" }],
    });
    const res = await bills.reconcileBillCredit(db, 7);
    eq(res.applied, [{ billId: 1, amount: 100, source: "credit" }], "applied from credit");
    eq(db.state.bills[0].CreditApplied, 100, "the bill is covered");
    eq(db.state.bills[0].Status, "paid", "bill marked paid");
    eq(db.state.credits[0].Remaining, 50, "the leftover stays as credit");
    eq(bills.outstandingOf(db.state.bills.map(bills.serializeBill)).total, 0, "nothing owed");
  });

  await check("credit dated on/before the period end is consumed, not applied twice", async () => {
    // The handover (10 Dec) is already inside the period-end debt (Amount 100):
    // deducting it again would undercharge the broker.
    const db = fakeDb({
      balance: -100,
      billRows: [{ id: 1, PeriodEnd: "2026-12-14", Amount: 100 }],
      credits: [{ id: 4, Remaining: 150, CreatedAt: "2026-12-10 10:00:00" }],
    });
    const res = await bills.reconcileBillCredit(db, 7);
    eq(res.applied, [], "not applied to the bill");
    eq(res.consumed, [{ creditId: 4, amount: 150 }], "credit consumed");
    eq(db.state.credits[0].Remaining, 0, "no credit left claiming cover");
    eq(db.state.bills[0].CreditApplied, 0, "the bill amount is untouched");
    eq(db.state.bills[0].Status, "open", "the bill keeps what it really still owes");
  });

  await check("a partial credit dated after the period end lowers what is left", async () => {
    const db = fakeDb({
      balance: -60,
      billRows: [{ id: 1, PeriodEnd: "2026-12-14", Amount: 100 }],
      credits: [{ id: 5, Remaining: 40, CreatedAt: "2026-12-15 09:00:00" }],
    });
    const res = await bills.reconcileBillCredit(db, 7);
    eq(res.applied, [{ billId: 1, amount: 40, source: "credit" }], "40 applied");
    eq(db.state.bills[0].CreditApplied, 40, "credit recorded");
    eq(db.state.bills[0].Status, "open", "still open for the rest");
    eq(bills.serializeBill(db.state.bills[0]).outstanding, 60, "60 left to pay");
  });

  await check("no open bill keeps the credit waiting for the next one", async () => {
    const db = fakeDb({
      balance: -50,
      billRows: [],
      credits: [{ id: 6, Remaining: 150, CreatedAt: "2026-12-16 10:00:00" }],
    });
    const res = await bills.reconcileBillCredit(db, 7);
    eq(res.changed, 0, "nothing changed");
    eq(db.state.credits[0].Remaining, 150, "credit waits");
  });

  await check("bills read, bill creation and the cut-off all reconcile credit", () => {
    const model = fs.readFileSync(serverFile("db", "brokerBills.js"), "utf8");
    const cut = fs.readFileSync(serverFile("Requests", "BrokerCutOff.js"), "utf8");
    ok(/await reconcileBillCredit\(conn, brokerId\);/.test(model), "model calls it");
    ok(
      /async function loadBills[\s\S]{0,1200}reconcileBillCredit\(conn, brokerId\)/.test(model),
      "loadBills reconciles credit"
    );
    ok(
      /async function createBill[\s\S]{0,6000}reconcileBillCredit\(conn, brokerId\)/.test(model),
      "createBill reconciles credit"
    );
    ok(
      /reconcileBillCredit\(conn, brokerId\)/.test(cut),
      "BrokerCutOff reconciles credit"
    );
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
