"use strict";

// Node test for handover bill credit, the per-bill outstanding amount, the
// employee-safe bill shape and the duration breakdown.
//
// Runs against the REAL InsuranceServer/db/brokerBills.js (see
// test/serverPath.cjs) with an in-memory fake of broker_bills /
// broker_bill_credits.
//
// Run with:  node test/server/brokerBillCredit.test.cjs   (or: npm test)

const { serverFile } = require("../serverPath.cjs");
const billModel = require(serverFile("db", "brokerBills.js"));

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

// --- fake connection for broker_bills / broker_bill_credits -----------------
function makeConn(state) {
  const flat = (s) => String(s).replace(/\s+/g, " ").trim();
  state.nextCreditId = state.nextCreditId || 1;
  return {
    query: async (sql, params = []) => {
      const s = flat(sql);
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
                b.BrokerId === Number(p[0]) &&
                b.Status === "open" &&
                (Number(b.CreditApplied) || 0) + (Number(b.PaymentsApplied) || 0) >
                  Number(b.Amount)
            )
            .map((b) => ({
              id: b.id,
              Amount: b.Amount,
              CreditApplied: b.CreditApplied,
              PaymentsApplied: b.PaymentsApplied || 0,
            })),
        ];
      }
      if (
        s.startsWith("SELECT id, Amount, CreditApplied, PaymentsApplied FROM broker_bills")
      ) {
        return [
          state.bills
            .filter((b) => b.BrokerId === Number(p[0]) && b.Status === "open" && b.Amount > 0)
            .sort((a, b) => String(a.PeriodStart).localeCompare(String(b.PeriodStart)) || a.id - b.id)
            .map((b) => ({
              id: b.id,
              Amount: b.Amount,
              CreditApplied: b.CreditApplied || 0,
              PaymentsApplied: b.PaymentsApplied || 0,
            })),
        ];
      }
      if (s.startsWith("SELECT COALESCE(SUM(Remaining), 0) AS credit")) {
        const sum = state.credits
          .filter((c) => c.BrokerId === Number(p[0]) && c.Remaining > 0)
          .reduce((acc, c) => acc + Number(c.Remaining), 0);
        return [[{ credit: sum }]];
      }
      if (s.startsWith("SELECT id, Remaining FROM broker_bill_credits")) {
        return [
          state.credits
            .filter((c) => c.BrokerId === Number(p[0]) && c.Remaining > 0)
            .sort((a, b) => String(a.CreatedAt).localeCompare(String(b.CreatedAt)) || a.id - b.id)
            .map((c) => ({ id: c.id, Remaining: c.Remaining })),
        ];
      }
      if (s.startsWith("INSERT INTO broker_bill_credits")) {
        const row = {
          id: state.nextCreditId++,
          BrokerId: Number(p[0]),
          Amount: Number(p[1]),
          Remaining: Number(p[2]),
          Type: p[3],
          Reason: p[4],
          Author: p[5],
          CreatedAt: p[6],
        };
        state.credits.push(row);
        return [{ insertId: row.id }];
      }
      if (s.startsWith("UPDATE broker_bill_credits SET Remaining = 0 WHERE BrokerId")) {
        for (const c of state.credits) {
          if (c.BrokerId === Number(p[0]) && c.Remaining > 0) c.Remaining = 0;
        }
        return [{ affectedRows: 1 }];
      }
      if (s.startsWith("UPDATE broker_bill_credits SET Remaining = ? WHERE id = ?")) {
        const c = state.credits.find((x) => x.id === Number(p[1]));
        if (c) c.Remaining = Number(p[0]);
        return [{ affectedRows: c ? 1 : 0 }];
      }
      if (s.startsWith("UPDATE broker_bills SET CreditApplied = Amount WHERE id = ?")) {
        const b = state.bills.find((x) => x.id === Number(p[0]));
        if (b) b.CreditApplied = b.Amount;
        return [{ affectedRows: b ? 1 : 0 }];
      }
      if (s.startsWith("UPDATE broker_bills SET CreditApplied = ?, Status = 'paid'")) {
        const b = state.bills.find((x) => x.id === Number(p[3]) && x.Status === "open");
        if (b) {
          b.CreditApplied = Number(p[0]);
          b.Status = "paid";
          b.PaidAt = p[1];
          b.PaidBy = p[2];
          b.PaymentType = "handover";
          b.Branch = null;
        }
        return [{ affectedRows: b ? 1 : 0 }];
      }
      if (s.startsWith("UPDATE broker_bills SET CreditApplied = ? WHERE id = ?")) {
        const b = state.bills.find((x) => x.id === Number(p[1]));
        if (b) b.CreditApplied = Number(p[0]);
        return [{ affectedRows: b ? 1 : 0 }];
      }
      throw new Error("unexpected SQL: " + s);
    },
  };
}

function makeState(bills = [], credits = []) {
  return { bills, credits, nextCreditId: credits.length + 1 };
}

console.log("Broker bills - handover credit, outstanding, employee view");

(async () => {
  await check("lines are summarized by duration (15, 90, no duration last)", () => {
    const summary = billModel.summarizeByDuration([
      { duration: 90, amount: 20, annulled: false },
      { duration: 15, amount: 10, annulled: false },
      { duration: 90, amount: 5, annulled: true },
      { duration: 0, amount: 7, annulled: false },
    ]);
    eq(
      summary.map((d) => [d.duration, d.count, d.annulled, d.sum]),
      [
        [15, 1, 0, 10],
        [90, 2, 1, 25],
        [0, 1, 0, 7],
      ],
      "duration buckets"
    );
  });

  await check("a serialized bill carries byDuration, creditApplied and outstanding", () => {
    const bill = billModel.serializeBill({
      id: 4,
      BrokerId: 2,
      PeriodStart: "2026-12-01",
      PeriodEnd: "2026-12-14",
      Amount: "100.00",
      CreditApplied: "40.00",
      CutOffSkipped: 1,
      Status: "open",
      Breakdown: JSON.stringify({
        byType: [{ type: "Automobile", count: 2, annulled: 0, sum: 40 }],
        byDuration: [{ duration: 90, count: 2, annulled: 0, sum: 40 }],
      }),
    });
    eq(bill.creditApplied, 40, "credit applied");
    eq(bill.outstanding, 60, "outstanding = amount - credit");
    eq(bill.cutOffSkipped, true, "one-time cut-off skip flag serialized");
    eq(bill.byDuration, [{ duration: 90, count: 2, annulled: 0, sum: 40 }], "durations");
  });

  await check("the employee bill is the total only (no breakdown fields)", () => {
    const full = {
      id: 9,
      brokerId: 3,
      periodStart: "2026-12-01",
      periodEnd: "2026-12-14",
      amount: 120,
      creditApplied: 20,
      status: "open",
      currency: "EUR",
      breakdown: [{ type: "Automobile", count: 5 }],
      byDuration: [{ duration: 90, count: 5, sum: 100 }],
      refunds: [{ policyNumber: "1" }],
      revivals: [],
      annulments: [],
      chargesBack: [],
      sub: { charged: 10 },
      costToUs: 8,
      profit: 2,
      charges: 130,
      refund: 10,
      carriedOver: 0,
      credit: 0,
      policyCount: 5,
      annulledCount: 1,
      adjustReason: "x",
      emails: ["a@b.c"],
    };
    const plain = billModel.stripBillDetail(full);
    eq(plain.amount, 100, "outstanding total");
    eq(plain.outstanding, 100, "outstanding field");
    eq(plain.dueBy, "2026-12-17", "due date (72h)");
    eq(plain.cutOffFrom, "2026-12-18", "cut-off date");
    eq(plain.cutOffSkipped, false, "skip flag is visible to the employee");
    for (const secret of [
      "breakdown",
      "byDuration",
      "refunds",
      "revivals",
      "sub",
      "profit",
      "costToUs",
      "charges",
      "refund",
      "credit",
      "policyCount",
      "annulledCount",
      "creditApplied",
      "emails",
    ]) {
      ok(!(secret in plain), "employee bill must not carry " + secret);
    }
  });

  await check("credit is spent on the bill that was picked; with none named the oldest", async () => {
    const state = makeState(
      [
        { id: 2, BrokerId: 7, PeriodStart: "2026-12-01", Amount: 100, CreditApplied: 0, Status: "open" },
        { id: 1, BrokerId: 7, PeriodStart: "2026-11-15", Amount: 80, CreditApplied: 0, Status: "open" },
      ],
      [{ id: 1, BrokerId: 7, Amount: 150, Remaining: 150, CreatedAt: "2026-12-15 10:00:00" }]
    );
    const conn = makeConn(state);
    // The selected bill is paid on its own, even while an older one is open:
    // bills are paid separately and never folded into one another.
    const picked = await billModel.applyBillCredit(conn, 7, { billId: 2, author: "admin" });
    eq(picked.bill.id, 2, "the picked bill took the credit");
    eq(picked.applied, 100, "fully covered");
    eq(picked.paid, true, "marked paid");
    eq(picked.remainingCredit, 50, "leftover credit stays");
    eq(state.bills.find((b) => b.id === 2).Status, "paid", "the picked bill is paid");
    eq(state.bills.find((b) => b.id === 1).Status, "open", "the older bill is NOT auto-paid");
    // With no bill named (a handover recorded on the Brokers tab), the oldest
    // open bill is the one the money settles.
    const fallback = await billModel.applyBillCredit(conn, 7, { author: "admin" });
    eq(fallback.bill.id, 1, "the oldest open bill");
    eq(fallback.applied, 50, "partial credit");
    eq(fallback.paid, false, "bill stays open for the remainder");
    eq(fallback.remainingCredit, 0, "credit used up");
    eq(state.bills.find((b) => b.id === 1).CreditApplied, 50, "credit applied stored");
  });

  await check("credit for a bill that is not open is refused", async () => {
    const state = makeState(
      [{ id: 2, BrokerId: 7, PeriodStart: "2026-12-01", Amount: 100, CreditApplied: 0, Status: "open" }],
      [{ id: 1, BrokerId: 7, Amount: 50, Remaining: 50, CreatedAt: "2026-12-15 10:00:00" }]
    );
    const conn = makeConn(state);
    const res = await billModel.applyBillCredit(conn, 7, { billId: 9 });
    eq(res.reason, "bill-not-open", "a bill that is not open cannot take the credit");
    eq(res.applied, 0, "nothing applied");
    eq(state.bills[0].CreditApplied, 0, "the open bill is left alone");
  });

  await check("no credit means nothing is applied", async () => {
    const state = makeState([
      { id: 1, BrokerId: 7, PeriodStart: "2026-12-01", Amount: 100, CreditApplied: 0, Status: "open" },
    ]);
    const conn = makeConn(state);
    const res = await billModel.applyBillCredit(conn, 7, {});
    eq(res.reason, "no-credit", "no credit");
    eq(state.bills[0].CreditApplied, 0, "bill untouched");
  });

  await check("a bill lowered below the applied credit releases the overflow", async () => {
    const state = makeState(
      [{ id: 1, BrokerId: 7, PeriodStart: "2026-12-01", Amount: 30, CreditApplied: 40, Status: "open" }],
      [{ id: 1, BrokerId: 7, Amount: 40, Remaining: 0, CreatedAt: "2026-12-15 10:00:00" }]
    );
    const conn = makeConn(state);
    const res = await billModel.applyBillCredit(conn, 7, {});
    eq(state.bills[0].CreditApplied, 30, "clamped to the bill amount");
    eq(res.reason, "no-open-bill", "the bill has nothing left to pay");
    const released = state.credits.reduce((sum, c) => sum + c.Remaining, 0);
    eq(released, 10, "the 10 overflow is back in the credit pool");
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
