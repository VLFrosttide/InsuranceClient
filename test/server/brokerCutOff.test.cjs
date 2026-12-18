"use strict";

// Node test for the automatic (bill) cut-off of a broker.
//
// A bill issued on the 1st or the 15th may be paid for three days (the issue day
// counts): the 15 Dec bill is payable through 17 Dec and the broker is cut off
// from 18 Dec 00:00. The block is STORED, so it survives until the bill is paid
// or an admin restores the broker - and a restore waives only the bills that are
// already overdue, not the next one.
//
// Runs against the REAL InsuranceServer/Requests/BrokerCutOff.js and its
// schedule (see test/serverPath.cjs) with an in-memory fake of the two queries
// it makes, so the production rules are what is asserted.
//
// Run with:  node test/server/brokerCutOff.test.cjs   (or: npm test)

const { serverFile } = require("../serverPath.cjs");
const cutOff = require(serverFile("Requests", "BrokerCutOff.js"));

const {
  isEnforced,
  evaluateBrokerCutOff,
  sweepCutOffs,
  clearBillCutOff,
  restoreBroker,
  setManualCutOff,
  loadCutOffState,
  localStamp,
} = cutOff;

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
async function checkAsync(name, fn) {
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
const at = (y, m, d) => new Date(y, m - 1, d, 0, 0, 0);

// A fake of the tables the module touches, answering its exact queries.
function fakeDb({ brokers = [], bills = [], movements = [], starting = [] } = {}) {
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
    bills: bills.map((b, i) => ({
      id: i + 1,
      Status: "open",
      PeriodEnd: "",
      ...b,
    })),
    movements: movements.map((m, i) => ({
      id: i + 1,
      BrokerId: 1,
      Type: "policy",
      Deleted: 0,
      ...m,
    })),
    starting: starting.map((s) => ({ BrokerId: 1, Amount: 0, ...s })),
  };
  const brokerRow = (id) =>
    state.brokers.find((b) => Number(b.id) === Number(id)) || null;

  const query = async (sql, params = []) => {
    const s = String(sql).replace(/\s+/g, " ").trim();
    if (s.startsWith("SELECT id, PeriodStart, PeriodEnd, Amount, Status")) {
      const rows = state.bills
        .filter(
          (b) =>
            Number(b.BrokerId) === Number(params[0]) &&
            b.Status !== "paid" &&
            Number(b.Amount) > 0
        )
        .sort((a, b) => String(a.PeriodStart).localeCompare(String(b.PeriodStart)));
      return [rows];
    }
    if (s.startsWith("SELECT CutOff, BillCutOff, BillCutOffAt")) {
      const row = brokerRow(params[0]);
      return [row ? [row] : []];
    }
    if (s.startsWith("SELECT COALESCE(SUM(CASE WHEN CreatedAt < ?")) {
      const [endOfDay, , brokerId, ...retired] = params;
      const rows = state.movements.filter(
        (m) =>
          Number(m.BrokerId) === Number(brokerId) &&
          !Number(m.Deleted) &&
          !retired.includes(m.Type)
      );
      const before = rows
        .filter((m) => String(m.CreatedAt) < String(endOfDay))
        .reduce((sum, m) => sum + (Number(m.Amount) || 0), 0);
      const after = rows
        .filter((m) => String(m.CreatedAt) >= String(endOfDay))
        .reduce((sum, m) => sum + (Number(m.Amount) || 0), 0);
      return [[{ BeforeAmount: before, AfterAmount: after }]];
    }
    if (s.startsWith("SELECT Amount FROM broker_starting_balances")) {
      const row = state.starting.find(
        (x) => Number(x.BrokerId) === Number(params[0])
      );
      return [row ? [{ Amount: row.Amount }] : []];
    }
    if (s.startsWith("SELECT CashBalance FROM brokers")) {
      const row = brokerRow(params[0]);
      return [row && row.CashBalance !== undefined ? [{ CashBalance: row.CashBalance }] : []];
    }
    if (s.startsWith("SELECT BillCutOff FROM brokers")) {
      const row = brokerRow(params[0]);
      return [row ? [{ BillCutOff: row.BillCutOff }] : []];
    }
    if (s.startsWith("SELECT id FROM brokers WHERE Deleted = 0")) {
      const rows = state.brokers
        .filter((b) => !Number(b.Deleted))
        .sort((a, b) => a.id - b.id)
        .map((b) => ({ id: b.id }));
      return [rows];
    }
    if (s.startsWith("UPDATE brokers SET BillCutOff = 1")) {
      const row = brokerRow(params[1]);
      row.BillCutOff = 1;
      row.BillCutOffAt = params[0];
      return [{ affectedRows: 1 }];
    }
    if (s.startsWith("UPDATE brokers SET BillCutOff = 0")) {
      const row = brokerRow(params[0]);
      const affected = row && Number(row.BillCutOff) ? 1 : 0;
      if (row) {
        row.BillCutOff = 0;
        row.BillCutOffAt = null;
      }
      return [{ affectedRows: s.includes("AND BillCutOff = 1") ? affected : 1 }];
    }
    if (s.startsWith("UPDATE brokers SET CutOff = 0, BillCutOff = 0")) {
      const row = brokerRow(params[1]);
      row.CutOff = 0;
      row.BillCutOff = 0;
      row.BillCutOffAt = null;
      row.CutOffRestoredAt = params[0];
      return [{ affectedRows: 1 }];
    }
    if (s.startsWith("UPDATE brokers SET CutOff = ?")) {
      const row = brokerRow(params[1]);
      row.CutOff = Number(params[0]);
      return [{ affectedRows: 1 }];
    }
    throw new Error("unexpected SQL in test: " + s);
  };

  return { state, query };
}

console.log("Broker cut-off - unpaid bill, grace, restore");

check("only semi-monthly, un-waived bills can cut a broker off", () => {
  // The bill ISSUED on 15 Dec covers 1..14 Dec, so its PeriodStart is
  // 2026-12-01: due 17 Dec, blocked 18 Dec.
  ok(isEnforced({ PeriodStart: "2026-12-01" }, null), "the 15 Dec bill");
  ok(!isEnforced({ PeriodStart: "2026-11-16" }, null), "a legacy bill");
  ok(
    !isEnforced({ PeriodStart: "2026-12-01" }, "2026-12-18 10:00:00"),
    "restored on the day the block began"
  );
  ok(
    isEnforced({ PeriodStart: "2026-12-01" }, "2026-12-17 10:00:00"),
    "restored before the block began"
  );
  ok(
    isEnforced({ PeriodStart: "2026-12-01" }, "2026-11-01 10:00:00"),
    "an old restore does not waive a later bill"
  );
  ok(!isEnforced({ PeriodStart: "nonsense" }, null), "an invalid date");
});

check("the local stamp is what the broker columns expect", () => {
  ok(
    /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(localStamp(at(2026, 12, 18))),
    "YYYY-MM-DD HH:MM:SS"
  );
});

(async () => {
  await checkAsync("the broker is free through the 17th and cut off on the 18th", async () => {
    const db = fakeDb({
      brokers: [{ Name: "Ahmed" }],
      bills: [
        {
          BrokerId: 1,
          PeriodStart: "2026-12-01",
          PeriodEnd: "2026-12-14",
          Amount: 1240,
        },
      ],
    });

    const before = await evaluateBrokerCutOff(db, 1, at(2026, 12, 17));
    eq(before.cutOff, false, "17 Dec 00:00 is still grace");
    eq(before.changed, false, "nothing to change");
    eq(db.state.brokers[0].BillCutOff, 0, "still open");

    const after = await evaluateBrokerCutOff(db, 1, at(2026, 12, 18));
    eq(after.cutOff, true, "18 Dec 00:00 blocks");
    eq(after.changed, true, "the flag is latched");
    eq(db.state.brokers[0].BillCutOff, 1, "stored");
    eq(db.state.brokers[0].BillCutOffAt, "2026-12-18 00:00:00", "stamped");
    eq(after.oldest.periodStart, "2026-12-01", "the bill in the message");
    eq(after.oldest.dueBy, "2026-12-17", "paid by");
    eq(after.oldest.cutOffFrom, "2026-12-18", "blocked from");
    eq(after.oldest.amount, 1240, "the amount");
  });

  await checkAsync("a paid bill never cuts a broker off", async () => {
    const db = fakeDb({
      brokers: [{ Name: "Beta" }],
      bills: [
        { BrokerId: 1, PeriodStart: "2026-12-15", Amount: 500, Status: "paid" },
      ],
    });
    const result = await evaluateBrokerCutOff(db, 1, at(2027, 1, 10));
    eq(result.cutOff, false, "paid");
    eq(db.state.brokers[0].BillCutOff, 0, "open");
  });

  await checkAsync("paying the bill clears the block", async () => {
    const db = fakeDb({
      brokers: [{ Name: "Gamma" }],
      bills: [{ BrokerId: 1, PeriodStart: "2026-12-01", Amount: 900 }],
    });
    await evaluateBrokerCutOff(db, 1, at(2026, 12, 18));
    eq(db.state.brokers[0].BillCutOff, 1, "blocked");

    // The payment marks the bill and clears the automatic flag.
    db.state.bills[0].Status = "paid";
    const cleared = await clearBillCutOff(db, 1);
    eq(cleared, 1, "one row cleared");
    eq(db.state.brokers[0].BillCutOff, 0, "unblocked");
    eq(db.state.brokers[0].BillCutOffAt, null, "the stamp goes too");

    const again = await evaluateBrokerCutOff(db, 1, at(2026, 12, 19));
    eq(again.cutOff, false, "and it stays unblocked");
  });

  await checkAsync("the manual block is not lifted by a payment", async () => {
    const db = fakeDb({ brokers: [{ Name: "Delta", CutOff: 1 }] });
    await clearBillCutOff(db, 1);
    eq(db.state.brokers[0].CutOff, 1, "the admin's block stands");
    const state = await loadCutOffState(db, 1);
    eq(state.cutOff, true, "still cut off");
    eq(state.reason, "manual", "for the admin's reason");
  });

  await checkAsync("a legacy unpaid bill keeps the manual rule", async () => {
    const db = fakeDb({
      brokers: [{ Name: "Legacy" }],
      bills: [{ BrokerId: 1, PeriodStart: "2026-11-16", Amount: 700 }],
    });
    const result = await evaluateBrokerCutOff(db, 1, at(2027, 1, 10));
    eq(result.cutOff, false, "not enforced automatically");
    eq(result.overdue, [], "no overdue bill under the new rule");
  });

  await checkAsync("an admin restore clears both flags and waives that bill", async () => {
    const db = fakeDb({
      brokers: [{ Name: "Epsilon", CutOff: 1 }],
      bills: [{ BrokerId: 1, PeriodStart: "2026-12-01", Amount: 300 }],
    });
    await evaluateBrokerCutOff(db, 1, at(2026, 12, 18));
    eq(db.state.brokers[0].BillCutOff, 1, "blocked");

    const stamp = await restoreBroker(db, 1, at(2026, 12, 19));
    eq(stamp, "2026-12-19 00:00:00", "the restore is stamped");
    eq(db.state.brokers[0].CutOff, 0, "manual cleared");
    eq(db.state.brokers[0].BillCutOff, 0, "automatic cleared");

    const afterRestore = await evaluateBrokerCutOff(db, 1, at(2026, 12, 20));
    eq(afterRestore.cutOff, false, "the sweep does not re-cut the same bill");

    // The next bill (15..31 Dec, issued 1 Jan, blocked 4 Jan) does cut again.
    db.state.bills.push({
      id: 2,
      BrokerId: 1,
      PeriodStart: "2026-12-15",
      PeriodEnd: "2026-12-31",
      Amount: 400,
      Status: "open",
    });
    const nextBill = await evaluateBrokerCutOff(db, 1, at(2027, 1, 3));
    eq(nextBill.cutOff, false, "3 Jan is still grace for it");
    const blocked = await evaluateBrokerCutOff(db, 1, at(2027, 1, 4));
    eq(blocked.cutOff, true, "a later bill is not waived");
    eq(blocked.oldest.periodStart, "2026-12-15", "the new period");
    eq(blocked.oldest.dueBy, "2027-01-03", "paid by 3 Jan");
  });

  await checkAsync("the sweep flags and clears only what changed", async () => {
    const db = fakeDb({
      brokers: [{ Name: "One" }, { Name: "Two" }],
      bills: [
        { BrokerId: 1, PeriodStart: "2026-12-01", Amount: 100 },
        { BrokerId: 2, PeriodStart: "2026-12-15", Amount: 200 },
      ],
    });
    const first = await sweepCutOffs(db, at(2026, 12, 18));
    eq(first.flagged, [1], "only the overdue broker");
    eq(first.cleared, [], "nobody was cleared");

    db.state.bills[0].Status = "paid";
    const second = await sweepCutOffs(db, at(2026, 12, 19));
    eq(second.flagged, [], "nothing new");
    eq(second.cleared, [1], "the paid one is released");
  });

  await checkAsync("the state says why the broker is blocked", async () => {
    const db = fakeDb({ brokers: [{ Name: "Zeta" }] });
    await setManualCutOff(db, 1, true);
    let state = await loadCutOffState(db, 1);
    eq([state.cutOff, state.reason], [true, "manual"], "manual first");

    db.state.brokers[0].CutOff = 0;
    db.state.brokers[0].BillCutOff = 1;
    db.state.brokers[0].BillCutOffAt = "2026-12-18 00:05:00";
    state = await loadCutOffState(db, 1);
    eq([state.cutOff, state.reason], [true, "bill"], "the bill");
    eq(state.billCutOffAt, "2026-12-18 00:05:00", "since when");

    db.state.brokers[0].BillCutOff = 0;
    state = await loadCutOffState(db, 1);
    eq([state.cutOff, state.reason], [false, null], "clear");
  });

  await checkAsync("a skipped bill does not cut the broker off; the next bill still does", async () => {
    const db = fakeDb({
      brokers: [{ Name: "Skipped" }],
      bills: [
        {
          BrokerId: 1,
          PeriodStart: "2026-12-01",
          Amount: 500,
          Status: "open",
          CutOffSkipped: 1,
        },
      ],
    });
    const skipped = await evaluateBrokerCutOff(db, 1, at(2026, 12, 18));
    eq(skipped.cutOff, false, "the skipped bill does not block");
    eq(skipped.changed, false, "nothing latched");
    eq(db.state.brokers[0].BillCutOff, 0, "broker stays open");

    // The next bill (15..31 Dec, issued 1 Jan, blocked 4 Jan) is a new bill
    // with its own flag (default off) and blocks normally.
    db.state.bills.push({
      id: 2,
      BrokerId: 1,
      PeriodStart: "2026-12-15",
      Amount: 300,
      Status: "open",
      CutOffSkipped: 0,
    });
    const next = await evaluateBrokerCutOff(db, 1, at(2027, 1, 4));
    eq(next.cutOff, true, "the next bill blocks");
    eq(next.oldest.periodStart, "2026-12-15", "the new bill is the cause");
    eq(db.state.brokers[0].BillCutOff, 1, "flagged by the new bill");
  });

  await checkAsync("a broker in credit at the period end is never cut off", async () => {
    // The old charges-based bill still says 159, but the balance at the end of
    // 14 Dec was +28 (today -27 because two policies were sold on 16 Dec,
    // which are billed on 1 Jan, not now).
    const db = fakeDb({
      brokers: [{ Name: "AhmetSemsek", CashBalance: -27 }],
      bills: [
        {
          BrokerId: 1,
          PeriodStart: "2026-12-01",
          PeriodEnd: "2026-12-14",
          Charges: 159,
          Amount: 159,
        },
      ],
      movements: [
        { Amount: -33.5, CreatedAt: "2026-12-16 10:51:49" },
        { Amount: -21.5, CreatedAt: "2026-12-16 13:23:36" },
      ],
    });
    const result = await evaluateBrokerCutOff(db, 1, at(2026, 12, 18));
    eq(result.cutOff, false, "balance +28 at 14 Dec: nothing was owed then");
    eq(result.changed, false, "nothing latched");
    eq(result.overdue, [], "no overdue bill");
    eq(db.state.brokers[0].BillCutOff, 0, "broker stays open");
  });

  await checkAsync("the period-end balance is read from the starting balance and the ledger", async () => {
    const db = fakeDb({
      brokers: [{ Name: "Ledger", CashBalance: -40 }],
      bills: [
        {
          BrokerId: 1,
          PeriodStart: "2026-12-01",
          PeriodEnd: "2026-12-14",
          Charges: 150,
          Amount: 150,
        },
      ],
      starting: [{ BrokerId: 1, Amount: -100 }],
      movements: [
        { Amount: 200, Type: "increase", CreatedAt: "2026-12-10 10:00:00" },
        { Amount: -50, Type: "policy", CreatedAt: "2026-12-12 10:00:00" },
        // After the period: billed on 1 Jan, not now.
        { Amount: -90, Type: "policy", CreatedAt: "2026-12-16 10:00:00" },
      ],
    });
    const result = await evaluateBrokerCutOff(db, 1, at(2026, 12, 18));
    eq(result.cutOff, false, "-100 + 200 - 50 = +50 at 14 Dec (credit)");
    eq(db.state.brokers[0].BillCutOff, 0, "not latched");
  });

  await checkAsync("a zero balance at the period end does not cut the broker off", async () => {
    const db = fakeDb({
      brokers: [{ Name: "Settled", CashBalance: 0 }],
      bills: [
        {
          BrokerId: 1,
          PeriodStart: "2026-12-01",
          PeriodEnd: "2026-12-14",
          Charges: 100,
          Amount: 100,
        },
      ],
      starting: [{ BrokerId: 1, Amount: -100 }],
      movements: [
        { Amount: 100, Type: "increase", CreatedAt: "2026-12-10 10:00:00" },
      ],
    });
    const result = await evaluateBrokerCutOff(db, 1, at(2026, 12, 18));
    eq(result.cutOff, false, "the period ended at 0: nothing was owed");
    eq(db.state.brokers[0].BillCutOff, 0, "not latched");
  });

  await checkAsync("a negative balance at the period end still cuts the broker off", async () => {
    const db = fakeDb({
      brokers: [{ Name: "Debtor", CashBalance: 500 }],
      bills: [
        {
          BrokerId: 1,
          PeriodStart: "2026-12-01",
          PeriodEnd: "2026-12-14",
          Charges: 200,
          Amount: 200,
        },
      ],
      starting: [{ BrokerId: 1, Amount: -50 }],
      movements: [
        { Amount: -175, Type: "policy", CreatedAt: "2026-12-05 10:00:00" },
      ],
    });
    const result = await evaluateBrokerCutOff(db, 1, at(2026, 12, 18));
    eq(result.cutOff, true, "-50 - 175 = -225 at 14 Dec: owed");
    eq(db.state.brokers[0].BillCutOff, 1, "latched");
    eq(result.oldest.amount, 200, "the bill's outstanding");
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();


