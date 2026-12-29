"use strict";

// Node test for the one-time "November salaries are paid" bookkeeping
// (InsuranceServer/db/markSalariesPaid.js).
//
// Salaries are paid a month back now (in December the November salary). The
// November 2026 payroll was already paid before the payroll tracked payments, so
// it is marked PAID once - WITHOUT an expense:
//
//   * a `payroll_payments` row per person for the missing part of that month;
//   * NO `cash_transactions` row, no drawer/Cash from Brokers move;
//   * the month's base salary is frozen (payroll_periods);
//   * a live worker without a payroll row gets one first, like opening the
//     payroll does; a test, suspended or deleted account is left out;
//   * the run is remembered in `app_settings`, so it never runs twice.
//
// It loads the REAL server module against an in-memory fake MySQL, like
// test/server/cashFromBrokersBackfill.test.cjs does.
//
// Run with:  node test/server/markSalariesPaid.test.cjs   (or: npm test)

const { serverFile } = require("../serverPath.cjs");

const {
  markSalariesPaid,
  settingName,
  PAID_BY,
} = require(serverFile("db", "markSalariesPaid.js"));

const round = (n) => Math.round(Number(n) * 100) / 100;

// --- fake MySQL --------------------------------------------------------------
function makeDb() {
  const db = {
    settings: new Map(), // app_settings
    users: [], // users
    employees: [], // payroll_employees
    periods: [], // payroll_periods
    mistakes: [], // payroll_mistakes
    payments: [], // payroll_payments
    cashTransactions: [], // cash_transactions - must stay empty
    sqlLog: [],
  };

  db.user = (extra = {}) => {
    const row = {
      Username: "worker1",
      Role: 2,
      Status: "active",
      Deleted: 0,
      Tags: null,
    };
    Object.assign(row, extra);
    db.users.push(row);
    return row;
  };

  db.employee = (extra = {}) => {
    const row = {
      id: db.employees.length + 1,
      Kind: "worker",
      Username: null,
      Name: "person",
      BaseSalary: 2000,
      Active: 1,
      Deleted: 0,
    };
    Object.assign(row, extra);
    db.employees.push(row);
    return row;
  };

  db.payment = (extra = {}) => {
    const row = {
      id: db.payments.length + 1,
      EmployeeId: 1,
      Period: "2026-11",
      Amount: 0,
      Currency: "EUR",
      Branch: "",
      Method: "cash",
      PaidAt: "2026-11-30 23:59:59",
      PaidBy: "admin1",
      CashTransactionId: null,
      Deleted: 0,
    };
    Object.assign(row, extra);
    db.payments.push(row);
    return row;
  };

  db.query = async (sql, params = []) => {
    const s = String(sql).replace(/\s+/g, " ").trim();
    const p = params || [];
    db.sqlLog.push(s);

    if (s.startsWith("SELECT value FROM app_settings")) {
      return [db.settings.has(p[0]) ? [{ value: db.settings.get(p[0]) }] : []];
    }
    if (s.startsWith("INSERT INTO app_settings")) {
      db.settings.set(p[0], p[1]);
      return [{ affectedRows: 1 }];
    }
    if (s.startsWith("SELECT Username, Role, Status, Deleted, Tags FROM users")) {
      return [db.users.filter((u) => Number(u.Role) === 2).map((u) => ({ ...u }))];
    }
    if (
      s.startsWith(
        "SELECT Username FROM payroll_employees WHERE Username IS NOT NULL"
      )
    ) {
      return [
        db.employees.filter((e) => e.Username).map((e) => ({ Username: e.Username })),
      ];
    }
    if (
      s.startsWith(
        "INSERT IGNORE INTO payroll_employees (Kind, Username, Name, BaseSalary)"
      )
    ) {
      const exists = db.employees.some((e) => e.Username === p[0]);
      if (exists) return [{ affectedRows: 0 }];
      db.employee({
        Kind: "worker",
        Username: p[0],
        Name: p[1],
        BaseSalary: p[2],
      });
      return [{ affectedRows: 1 }];
    }
    if (s.startsWith("SELECT p.id, p.Kind, p.Username, p.Name, p.BaseSalary")) {
      const rows = db.employees
        .filter((e) => Number(e.Deleted) === 0 && Number(e.Active) === 1)
        .map((e) => {
          const user = e.Username
            ? db.users.find((u) => String(u.Username) === String(e.Username)) || null
            : null;
          return {
            id: e.id,
            Kind: e.Kind,
            Username: e.Username,
            Name: e.Name,
            BaseSalary: e.BaseSalary,
            UserRole: user ? user.Role : null,
            UserStatus: user ? user.Status : null,
            UserDeleted: user ? user.Deleted : null,
            UserTags: user ? user.Tags : null,
          };
        });
      return [rows];
    }
    if (
      s.startsWith(
        "SELECT BaseSalary FROM payroll_periods WHERE EmployeeId = ? AND Period = ?"
      )
    ) {
      return [
        db.periods
          .filter((r) => Number(r.EmployeeId) === Number(p[0]) && r.Period === p[1])
          .map((r) => ({ BaseSalary: r.BaseSalary })),
      ];
    }
    if (s.startsWith("INSERT IGNORE INTO payroll_periods")) {
      const exists = db.periods.some(
        (r) => Number(r.EmployeeId) === Number(p[0]) && r.Period === p[1]
      );
      if (exists) return [{ affectedRows: 0 }];
      db.periods.push({ EmployeeId: Number(p[0]), Period: p[1], BaseSalary: p[2] });
      return [{ affectedRows: 1 }];
    }
    if (
      s.startsWith("SELECT COALESCE(SUM(Amount), 0) AS Total FROM payroll_mistakes")
    ) {
      const total = db.mistakes
        .filter(
          (m) =>
            Number(m.EmployeeId) === Number(p[0]) &&
            m.Period === p[1] &&
            Number(m.Deleted) === 0
        )
        .reduce((sum, m) => sum + Number(m.Amount), 0);
      return [[{ Total: round(total) }]];
    }
    if (
      s.startsWith("SELECT COALESCE(SUM(Amount), 0) AS Paid FROM payroll_payments")
    ) {
      const paid = db.payments
        .filter(
          (m) =>
            Number(m.EmployeeId) === Number(p[0]) &&
            m.Period === p[1] &&
            Number(m.Deleted) === 0
        )
        .reduce((sum, m) => sum + Number(m.Amount), 0);
      return [[{ Paid: round(paid) }]];
    }
    if (s.startsWith("INSERT INTO payroll_payments")) {
      db.payments.push({
        id: db.payments.length + 1,
        EmployeeId: Number(p[0]),
        Period: p[1],
        Amount: p[2],
        Currency: p[3],
        Branch: "",
        Method: "cash",
        PaidAt: p[4],
        PaidBy: p[5],
        CashTransactionId: null,
        Deleted: 0,
      });
      return [{ insertId: db.payments.length, affectedRows: 1 }];
    }
    throw new Error("fake DB: unhandled SQL -> " + s);
  };

  return db;
}

// --- tiny assert helpers ------------------------------------------------------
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
  if (a !== b) {
    throw new Error((msg || "values differ") + ` (got ${a}, want ${b})`);
  }
}
function ok(cond, msg) {
  if (!cond) throw new Error(msg || "expected truthy");
}

(async () => {
  console.log("Payroll - marking November salaries paid (no expense)");

  await check("November is marked paid for everyone, without an expense", async () => {
    const db = makeDb();
    db.user({ Username: "worker1" });
    db.employee({ id: 1, Kind: "worker", Username: "worker1", Name: "worker1", BaseSalary: 2000 });
    db.employee({ id: 2, Kind: "employee", Username: null, Name: "Ivan (driver)", BaseSalary: 1700 });
    // worker1's November mistakes: 80 + 150 = 230 -> 1770 to pay.
    db.mistakes.push(
      { EmployeeId: 1, Period: "2026-11", Amount: 80, Deleted: 0 },
      { EmployeeId: 1, Period: "2026-11", Amount: 150, Deleted: 0 },
      // Another month's mistake must not count.
      { EmployeeId: 1, Period: "2026-10", Amount: 999, Deleted: 0 },
      // A removed mistake must not count either.
      { EmployeeId: 1, Period: "2026-11", Amount: 500, Deleted: 1 }
    );

    const result = await markSalariesPaid(db, { period: "2026-11" });

    eq(result.ran, true, "it ran");
    eq(result.marked, 2, "both people are marked");
    eq(result.skipped, 0, "nobody skipped");
    eq(result.total, 3470, "1770 + 1700");

    const worker = db.payments.find((p) => p.EmployeeId === 1);
    eq(worker.Period, "2026-11", "the salary month");
    eq(worker.Amount, 1770, "the base minus that month's mistakes");
    eq(worker.Method, "cash", "the plain payment method");
    eq(worker.Currency, "EUR", "the default currency");
    eq(worker.Branch, "", "no branch: it is not an expense of one");
    eq(worker.PaidBy, PAID_BY, "booked under the migration's name");
    eq(worker.PaidAt, "2026-11-30 23:59:59", "dated the last day of the salary month");
    eq(worker.CashTransactionId, null, "linked to NO ledger row");
    eq(
      db.payments.find((p) => p.EmployeeId === 2).Amount,
      1700,
      "the outside employee's whole salary"
    );
    eq(db.cashTransactions, [], "no cash row was written");
    ok(
      !db.sqlLog.some((sql) => sql.includes("cash_transactions")),
      "no statement even mentions the cash ledger"
    );
    eq(
      db.periods.map((r) => [r.EmployeeId, r.Period, r.BaseSalary]),
      [
        [1, "2026-11", 2000],
        [2, "2026-11", 1700],
      ],
      "the month's base salary is frozen"
    );
    ok(db.settings.has(settingName("2026-11")), "the run is remembered in app_settings");
  });

  await check("only the part that was not paid yet is marked", async () => {
    const db = makeDb();
    db.employee({ id: 1, Kind: "employee", Name: "Cleaner", BaseSalary: 1500 });
    db.payment({ EmployeeId: 1, Period: "2026-11", Amount: 500 });

    const result = await markSalariesPaid(db, { period: "2026-11" });

    eq(result.marked, 1, "marked");
    eq(result.total, 1000, "1500 - 500 already paid");
    eq(
      db.payments.filter((p) => p.Period === "2026-11").map((p) => p.Amount),
      [500, 1000],
      "the missing part is booked"
    );
  });

  await check("a month already paid in full is skipped, and so is a zero salary", async () => {
    const db = makeDb();
    db.employee({ id: 1, Kind: "employee", Name: "Paid", BaseSalary: 1700 });
    db.payment({ EmployeeId: 1, Period: "2026-11", Amount: 1700 });
    db.employee({ id: 2, Kind: "employee", Name: "Docked", BaseSalary: 1700 });
    db.mistakes.push({ EmployeeId: 2, Period: "2026-11", Amount: 1700, Deleted: 0 });

    const result = await markSalariesPaid(db, { period: "2026-11" });

    eq(result.marked, 0, "nobody marked");
    eq(result.skipped, 2, "both skipped");
    eq(db.payments.length, 1, "no new payment");
    eq(
      db.periods.map((r) => r.EmployeeId).sort(),
      [1, 2],
      "but both months keep a frozen salary"
    );
  });

  await check("test, suspended and deleted accounts are left out; a live worker is added", async () => {
    const db = makeDb();
    db.user({ Username: "worker1" });
    db.user({ Username: "worker2", Tags: "test" });
    db.user({ Username: "worker3", Status: "suspended" });
    db.user({ Username: "worker4", Deleted: 1 });
    // A fifth live worker nobody ever opened the payroll for.
    db.user({ Username: "worker5" });
    db.employee({ id: 1, Kind: "worker", Username: "worker1", Name: "worker1", BaseSalary: 2000 });
    db.employee({ id: 2, Kind: "worker", Username: "worker2", Name: "worker2", BaseSalary: 1700 });
    db.employee({ id: 3, Kind: "worker", Username: "worker4", Name: "worker4", BaseSalary: 1700 });

    const result = await markSalariesPaid(db, { period: "2026-11" });

    const added = db.employees.find((e) => e.Username === "worker5");
    ok(added, "the live worker got a payroll row");
    eq(added.BaseSalary, 1700, "at the default base salary");
    eq(
      db.payments.map((p) => p.EmployeeId).sort(),
      [1, added.id].sort(),
      "only the live workers are marked (worker5 got a row first)"
    );
    eq(result.marked, 2, "two people marked");
    eq(result.total, 3700, "2000 + 1700");
  });

  await check("it runs once: a marked month is never marked again", async () => {
    const db = makeDb();
    db.employee({ id: 1, Kind: "employee", Name: "Cleaner", BaseSalary: 1500 });
    await markSalariesPaid(db, { period: "2026-11" });
    const before = db.payments.length;

    const again = await markSalariesPaid(db, { period: "2026-11" });

    eq(again.ran, false, "it knows it already ran");
    eq(again.marked, 0, "nothing marked");
    eq(db.payments.length, before, "nothing written");
  });

  await check("a report run writes nothing", async () => {
    const db = makeDb();
    db.employee({ id: 1, Kind: "employee", Name: "Cleaner", BaseSalary: 1500 });

    const result = await markSalariesPaid(db, { period: "2026-11", apply: false });

    eq(result.ran, true, "planned");
    eq(result.marked, 1, "one to mark");
    eq(result.total, 1500, "the amount");
    eq(db.payments, [], "no payment written");
    eq(db.periods, [], "no snapshot written");
    ok(!db.settings.has(settingName("2026-11")), "not marked as done");
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
