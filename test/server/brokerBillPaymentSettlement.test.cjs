"use strict";

// Node test for the broker's PAYMENTS recorded against its bills and the
// automatic cut-off that follows from it.
//
// A bill asks for what the broker still owes: Amount - CreditApplied -
// PaymentsApplied. The broker's live payments (increase / handover) are put on
// the open bills by reconcilePayments():
//   - a payment CONNECTED to a bill (broker_payments.BillId) counts whatever
//     day it was paid, and what the bill does not need spills onto the oldest
//     bill still owing, then the next one;
//   - an unconnected payment dated inside a bill's period counts only on a
//     charges-based bill - a period-end-debt bill already nets the period's
//     payments inside its Amount;
//   - disconnecting a payment gives the money back (idempotent / reversible).
// And a bill with nothing left to pay - covered by credit OR by payments -
// never latches the automatic cut-off, whatever its stored Amount says.
//
// Runs against the REAL InsuranceServer/db/brokerBills.js and
// InsuranceServer/Requests/BrokerCutOff.js (see test/serverPath.cjs).
//
// Run with:  node test/server/brokerBillPaymentSettlement.test.cjs   (or: npm test)

const { serverFile } = require("../serverPath.cjs");
const bills = require(serverFile("db", "brokerBills.js"));
const cutOff = require(serverFile("Requests", "BrokerCutOff.js"));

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
const at = (y, m, d) => new Date(y, m - 1, d, 0, 0, 0);

// A fake of the tables the modules touch, answering their exact queries.
function fakeDb({ brokers = [], bills: billRows = [], payments = [] } = {}) {
  const state = {
    brokers: brokers.map((b, i) => ({
      id: i + 1,
      CutOff: 0,
      BillCutOff: 0,
      BillCutOffAt: null,
      CutOffRestoredAt: null,
      Deleted: 0,
      ...b,
    })),
    bills: billRows.map((b, i) => ({
      id: b.id || i + 1,
      Status: "open",
      Refund: 0,
      CarriedOver: 0,
      CreditApplied: 0,
      PaymentsApplied: 0,
      Charges: 0,
      OriginalAmount: null,
      ...b,
    })),
    payments: payments.map((p, i) => ({
      id: p.id || i + 1,
      Type: "increase",
      BillId: null,
      Deleted: 0,
      ...p,
    })),
    updates: [],
  };
  const brokerRow = (id) =>
    state.brokers.find((b) => Number(b.id) === Number(id)) || null;

  const query = async (sql, params = []) => {
    const s = String(sql).replace(/\s+/g, " ").trim();
    const p = params || [];
    if (
      s.startsWith("CREATE TABLE IF NOT EXISTS broker_bills") ||
      s.startsWith("CREATE TABLE IF NOT EXISTS broker_bill_credits") ||
      s.startsWith("CREATE TABLE IF NOT EXISTS broker_payments") ||
      s.startsWith("ALTER TABLE broker_bills") ||
      s.startsWith("ALTER TABLE broker_payments")
    ) {
      return [{}];
    }
    if (s.startsWith("SELECT id, CreatedAt FROM broker_payments")) return [[]];
    if (s.startsWith("SELECT id, PeriodStart, PeriodEnd, Amount, CreditApplied, PaymentsApplied,")) {
      const open = state.bills
        .filter(
          (b) => Number(b.BrokerId) === Number(p[0]) && b.Status === "open" && Number(b.Amount) > 0
        )
        .sort(
          (a, b) =>
            String(a.PeriodStart).localeCompare(String(b.PeriodStart)) || a.id - b.id
        );
      return [open];
    }
    if (s.startsWith("SELECT id, Amount, Type, CreatedAt, BillId FROM broker_payments")) {
      const rows = state.payments.filter(
        (x) =>
          Number(x.BrokerId) === Number(p[0]) &&
          !Number(x.Deleted || 0) &&
          (x.Type === "increase" || x.Type === "handover")
      );
      return [rows];
    }
    if (s.startsWith("UPDATE broker_bills SET PaymentsApplied = ?")) {
      const bill = state.bills.find((b) => Number(b.id) === Number(p[1]) && b.Status === "open");
      state.updates.push({ sql: s, params: p });
      if (bill) bill.PaymentsApplied = Number(p[0]);
      return [{ affectedRows: bill ? 1 : 0 }];
    }
    if (s.startsWith("SELECT id, PeriodStart, PeriodEnd, Amount, Status, CreditApplied, PaymentsApplied, CutOffSkipped")) {
      const rows = state.bills
        .filter(
          (b) =>
            Number(b.BrokerId) === Number(p[0]) &&
            b.Status === "open" &&
            Number(b.Amount) > 0 &&
            Number(b.Amount) - Number(b.CreditApplied) - Number(b.PaymentsApplied) > 0
        )
        .sort((a, b) => String(a.PeriodStart).localeCompare(String(b.PeriodStart)));
      return [rows];
    }
    if (s.startsWith("SELECT CutOff, BillCutOff, BillCutOffAt")) {
      const row = brokerRow(p[0]);
      return [row ? [row] : []];
    }
    if (s.startsWith("SELECT id FROM brokers WHERE Deleted = 0")) {
      return [state.brokers.filter((b) => !Number(b.Deleted)).map((b) => ({ id: b.id }))];
    }
    if (s.startsWith("UPDATE brokers SET BillCutOff = 1")) {
      const row = brokerRow(p[1]);
      row.BillCutOff = 1;
      row.BillCutOffAt = p[0];
      return [{ affectedRows: 1 }];
    }
    if (s.startsWith("UPDATE brokers SET BillCutOff = 0")) {
      const row = brokerRow(p[0]);
      const affected = row && Number(row.BillCutOff) ? 1 : 0;
      if (row) {
        row.BillCutOff = 0;
        row.BillCutOffAt = null;
      }
      return [{ affectedRows: s.includes("AND BillCutOff = 1") ? affected : 1 }];
    }
    throw new Error("unexpected SQL in test: " + s);
  };

  return { state, query };
}

console.log("Broker bill payments -> PaymentsApplied and the automatic cut-off");

(async () => {
  await check("a serialized bill and the owed total take PaymentsApplied off", async () => {
    const bill = bills.serializeBill({
      id: 4,
      BrokerId: 2,
      PeriodStart: "2026-12-01",
      PeriodEnd: "2026-12-14",
      Amount: 980,
      CreditApplied: 200,
      PaymentsApplied: 300,
      Status: "open",
    });
    eq(bill.paymentsApplied, 300, "payments recorded on the bill");
    eq(bill.outstanding, 480, "980 - 200 credit - 300 payments");
    eq(bills.outstandingOf([bill]).total, 480, "the owed total follows");
    eq(bills.stripBillDetail(bill).outstanding, 480, "the employee view follows");
    const covered = bills.serializeBill({
      id: 5,
      BrokerId: 2,
      PeriodStart: "2026-12-15",
      PeriodEnd: "2026-12-31",
      Amount: 300,
      PaymentsApplied: 300,
      Status: "open",
    });
    eq(covered.outstanding, 0, "a bill its payments cover has nothing due");
    eq(bills.outstandingOf([covered]).count, 0, "and is not owed");
  });

  await check("a payment connected to a bill is recorded on it, whatever the day", async () => {
    const db = fakeDb({
      bills: [
        { BrokerId: 7, PeriodStart: "2026-12-01", PeriodEnd: "2026-12-14", Amount: 980, Charges: 980 },
      ],
      payments: [
        // Paid on 16 Dec (after the period), connected to the 1-14 Dec bill.
        { BrokerId: 7, Amount: 500, CreatedAt: "2026-12-16 10:00:00", BillId: 1 },
      ],
    });
    const res = await bills.reconcilePayments(db, 7);
    eq(db.state.bills[0].PaymentsApplied, 500, "recorded on the bill");
    eq(bills.outstandingOf(db.state.bills.map(bills.serializeBill)).total, 480, "980 - 500 still due");
    eq(res.changed, 1, "one bill updated");
    eq(res.applied, [{ billId: 1, amount: 500, was: 0 }], "what changed");
    // Idempotent: the same money is not counted twice.
    const again = await bills.reconcilePayments(db, 7);
    eq(again.changed, 0, "nothing left to write");
    eq(db.state.bills[0].PaymentsApplied, 500, "still 500");
  });

  await check("a payment bigger than its bill spills onto the oldest bill still owing", async () => {
    const db = fakeDb({
      bills: [
        // The newer bill is the one the payment is connected to.
        { id: 2, BrokerId: 7, PeriodStart: "2026-12-15", PeriodEnd: "2026-12-31", Amount: 980, Charges: 980 },
        { id: 1, BrokerId: 7, PeriodStart: "2026-11-15", PeriodEnd: "2026-11-30", Amount: 300, Charges: 300 },
      ],
      payments: [
        { BrokerId: 7, Amount: 1200, CreatedAt: "2026-12-16 10:00:00", BillId: 2 },
      ],
    });
    await bills.reconcilePayments(db, 7);
    const byId = new Map(db.state.bills.map((b) => [Number(b.id), b]));
    eq(byId.get(2).PaymentsApplied, 980, "the connected bill takes its 980");
    eq(byId.get(1).PaymentsApplied, 220, "the 220 leftover spills to the oldest bill");
    eq(bills.outstandingOf(db.state.bills.map(bills.serializeBill)).total, 80, "300 - 220 still due");
  });

  await check("an unconnected payment inside the period counts only on a charges-based bill", async () => {
    // A charges-based bill (asks its own charges): the period's payments were
    // NOT netted into its amount, so they come off it.
    const legacy = fakeDb({
      bills: [
        { BrokerId: 7, PeriodStart: "2026-12-01", PeriodEnd: "2026-12-14", Amount: 980, Charges: 980 },
      ],
      payments: [
        { BrokerId: 7, Amount: 500, CreatedAt: "2026-12-05 10:00:00" },
      ],
    });
    await bills.reconcilePayments(legacy, 7);
    eq(legacy.state.bills[0].PaymentsApplied, 500, "the 500 paid in the period comes off");

    // A period-end-debt bill (amount 480 = the 980 charges less that 500):
    // the payment is already inside its amount and must not count twice.
    const netted = fakeDb({
      bills: [
        { BrokerId: 7, PeriodStart: "2026-12-01", PeriodEnd: "2026-12-14", Amount: 480, Charges: 980 },
      ],
      payments: [
        { BrokerId: 7, Amount: 500, CreatedAt: "2026-12-05 10:00:00" },
      ],
    });
    await bills.reconcilePayments(netted, 7);
    eq(netted.state.bills[0].PaymentsApplied, 0, "not taken off a period-end-debt bill");
    eq(bills.outstandingOf(netted.state.bills.map(bills.serializeBill)).total, 480, "the 480 is still owed");
  });

  await check("a connected payment from the bill's own period is already inside a period-end bill", async () => {
    // A period-end-debt bill (480 = the 980 charges less 500 paid on 5 Dec):
    // connecting that same 500 to it must not take it off a second time, nor
    // spill it onto another bill.
    const inside = fakeDb({
      bills: [
        { BrokerId: 7, PeriodStart: "2026-12-01", PeriodEnd: "2026-12-14", Amount: 480, Charges: 980 },
        { id: 2, BrokerId: 7, PeriodStart: "2026-11-15", PeriodEnd: "2026-11-30", Amount: 400, Charges: 400 },
      ],
      payments: [
        { BrokerId: 7, Amount: 500, CreatedAt: "2026-12-05 10:00:00", BillId: 1 },
      ],
    });
    await bills.reconcilePayments(inside, 7);
    eq(inside.state.bills[0].PaymentsApplied, 0, "already inside the bill's amount");
    eq(inside.state.bills[1].PaymentsApplied, 0, "and nothing spills onto the older bill");
    eq(bills.outstandingOf(inside.state.bills.map(bills.serializeBill)).total, 880, "480 + 400 still owed");

    // A payment from before the period was also already in the balance the bill
    // was struck for.
    const earlier = fakeDb({
      bills: [
        { BrokerId: 7, PeriodStart: "2026-12-01", PeriodEnd: "2026-12-14", Amount: 480, Charges: 980 },
      ],
      payments: [
        { BrokerId: 7, Amount: 500, CreatedAt: "2026-11-20 10:00:00", BillId: 1 },
      ],
    });
    await bills.reconcilePayments(earlier, 7);
    eq(earlier.state.bills[0].PaymentsApplied, 0, "not taken off twice either");

    // A payment made AFTER the period closed is money the amount never saw: it
    // counts for the bill it is connected to.
    const after = fakeDb({
      bills: [
        { BrokerId: 7, PeriodStart: "2026-12-01", PeriodEnd: "2026-12-14", Amount: 480, Charges: 980 },
      ],
      payments: [
        { BrokerId: 7, Amount: 300, CreatedAt: "2026-12-17 10:00:00", BillId: 1 },
      ],
    });
    await bills.reconcilePayments(after, 7);
    eq(after.state.bills[0].PaymentsApplied, 300, "the late payment is taken off");
    eq(bills.outstandingOf(after.state.bills.map(bills.serializeBill)).total, 180, "480 - 300 still owed");
  });
  await check("disconnecting a payment gives the money back", async () => {
    const db = fakeDb({
      bills: [
        { BrokerId: 7, PeriodStart: "2026-12-01", PeriodEnd: "2026-12-14", Amount: 980, Charges: 980 },
      ],
      payments: [
        { BrokerId: 7, Amount: 980, CreatedAt: "2026-12-16 10:00:00", BillId: 1 },
      ],
    });
    await bills.reconcilePayments(db, 7);
    eq(db.state.bills[0].PaymentsApplied, 980, "covered while connected");
    db.state.payments[0].BillId = null;
    const res = await bills.reconcilePayments(db, 7);
    eq(db.state.bills[0].PaymentsApplied, 0, "back to owing");
    eq(res.applied, [{ billId: 1, amount: 0, was: 980 }], "the change is reported");
    eq(bills.outstandingOf(db.state.bills.map(bills.serializeBill)).total, 980, "still owed");
  });

  await check("a bill its handover credit covers no longer cuts the broker off", async () => {
    const db = fakeDb({
      brokers: [{ Name: "Ahmed" }],
      bills: [
        {
          BrokerId: 1,
          PeriodStart: "2026-12-01",
          PeriodEnd: "2026-12-14",
          Amount: 1240,
          Charges: 1240,
          CreditApplied: 1240,
        },
      ],
    });
    const result = await cutOff.evaluateBrokerCutOff(db, 1, at(2026, 12, 18));
    eq(result.cutOff, false, "nothing left to pay: no block");
    eq(result.changed, false, "nothing latched");
    eq(result.overdue, [], "no overdue bill");
    eq(db.state.brokers[0].BillCutOff, 0, "broker stays open");
  });

  await check("a bill its connected payment covers no longer cuts the broker off", async () => {
    const db = fakeDb({
      brokers: [{ Name: "Ahmed" }],
      bills: [
        {
          BrokerId: 1,
          PeriodStart: "2026-12-01",
          PeriodEnd: "2026-12-14",
          Amount: 980,
          Charges: 980,
        },
      ],
      payments: [
        { BrokerId: 1, Amount: 980, CreatedAt: "2026-12-16 10:00:00", BillId: 1 },
      ],
    });
    const result = await cutOff.evaluateBrokerCutOff(db, 1, at(2026, 12, 18));
    eq(result.cutOff, false, "the connected payment settles the bill");
    eq(db.state.bills[0].PaymentsApplied, 980, "recorded on the bill");
    eq(db.state.brokers[0].BillCutOff, 0, "not blocked");
  });

  await check("a bill only partly covered still blocks, for what is left", async () => {
    const db = fakeDb({
      brokers: [{ Name: "Beta" }],
      bills: [
        {
          BrokerId: 1,
          PeriodStart: "2026-12-01",
          PeriodEnd: "2026-12-14",
          Amount: 980,
          Charges: 980,
        },
      ],
      payments: [
        { BrokerId: 1, Amount: 480, CreatedAt: "2026-12-16 10:00:00", BillId: 1 },
      ],
    });
    const result = await cutOff.evaluateBrokerCutOff(db, 1, at(2026, 12, 18));
    eq(result.cutOff, true, "480 of 980 is still owed");
    eq(db.state.brokers[0].BillCutOff, 1, "latched");
    eq(result.oldest.amount, 500, "the amount in the block is what is left");
  });

  await check("the sweep releases a broker whose bills the payments now cover", async () => {
    const db = fakeDb({
      brokers: [{ Name: "Gamma" }],
      bills: [
        {
          BrokerId: 1,
          PeriodStart: "2026-12-01",
          PeriodEnd: "2026-12-14",
          Amount: 900,
          Charges: 900,
          CreditApplied: 400,
        },
      ],
    });
    await cutOff.evaluateBrokerCutOff(db, 1, at(2026, 12, 18));
    eq(db.state.brokers[0].BillCutOff, 1, "blocked while 500 is owed");

    // The broker pays 500 on 16 Dec, connected to the bill; the next sweep
    // records it and lifts the block.
    db.state.payments.push({
      BrokerId: 1,
      Amount: 500,
      Type: "increase",
      CreatedAt: "2026-12-16 10:00:00",
      BillId: db.state.bills[0].id,
      Deleted: 0,
    });
    const swept = await cutOff.sweepCutOffs(db, at(2026, 12, 19));
    eq(swept.cleared, [1], "released");
    eq(swept.flagged, [], "nothing flagged");
    eq(db.state.bills[0].PaymentsApplied, 500, "400 credit + 500 paid = 900");
    eq(db.state.brokers[0].BillCutOff, 0, "unblocked");
  });
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
