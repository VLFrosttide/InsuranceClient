"use strict";

// Server test for payroll (InsuranceServer/Requests/Payroll.js).
//
// The router is loaded in a vm with its requires stubbed (like the other server
// tests) and driven through its handlers against an in-memory table set, so the
// salary month, the default salary, the mistakes, the history and the account
// tags are checked as code:
//
//   * a salary month is the calendar month (1st -> its last day) and the mistakes
//     of a month never leak into the next one;
//   * a worker's payroll row is created from a live role-2 account, while a
//     suspended or "test"-tagged account is left out;
//   * an outside employee (no account) can be added and removed; a worker is
//     only taken off the payroll (the account itself is never touched);
//   * a mistake must be a positive amount on a real day, and it lands in the
//     month of that day;
//   * only the pre-made tags are accepted, and a tag is what hides a test account
//     from the payroll;
//   * confirming the payment of a salary month records its net as an EXPENSE of
//     the branch's drawer: the REAL CurrentCash.js writes the `cash_transactions`
//     row of Type 'reduce' (no policy-movement reason, so splitExpences counts
//     it), and the payment is kept with the ledger row's id. A month is paid
//     once (409 on a second confirmation), the amount comes from the server and
//     never from the client, and undoing the payment reverses the expense. The
//     same salary can be paid from Cash from Brokers (method 'broker'): the row
//     then carries Pool = 'broker', the office drawer is untouched, the pool is
//     held to what it holds and the undo puts the money back into it - or from
//     the bank account (method 'bank'), where Pool = 'bank' and no money moves.
//
// Run with:  node test/server/payroll.test.cjs   (or: npm test)

const fs = require("fs");
const vm = require("vm");
const { serverFile } = require("../serverPath.cjs");

const PAYROLL_JS = serverFile("Requests", "Payroll.js");
const TAGS_JS = serverFile("Requests", "AccountTags.js");
const CASH_JS = serverFile("Requests", "CurrentCash.js");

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

// --- the routing + the fixtures ---------------------------------------------
const routes = [];
const fakeRouter = {
  get: (path, ...handlers) => routes.push({ method: "get", path, handlers }),
  post: (path, ...handlers) => routes.push({ method: "post", path, handlers }),
  put: (path, ...handlers) => routes.push({ method: "put", path, handlers }),
  patch: (path, ...handlers) => routes.push({ method: "patch", path, handlers }),
  delete: (path, ...handlers) => routes.push({ method: "delete", path, handlers }),
  use: () => {},
};

let users = [];
let payroll = [];
let periods = [];
let mistakes = [];
// The salary payments and the drawer ledger the REAL CurrentCash.js writes.
let payments = [];
let cashTransactions = [];
let totalCashTransactions = [];
let cashBalances = {};
// The broker top-ups behind the branch's Cash from Brokers pool (the pool a
// salary may also be paid from). The pool is derived: top-ups minus the pool's
// own ledger rows (hand-overs and the salaries paid out of it, plus returns).
let brokerTopUps = [];
let queries = [];
let nextEmployeeId = 10;
let nextMistakeId = 100;
let nextPaymentId = 500;
let nextCashTransactionId = 900;

const cashKey = (branch, currency) => `${branch}|${currency}`;

function resetFixtures() {
  users = [
    { Username: "admin1", Role: 1, Status: "active", Deleted: 0, Tags: null },
    { Username: "worker1", Role: 2, Status: "active", Deleted: 0, Tags: null },
    { Username: "worker2", Role: 2, Status: "active", Deleted: 0, Tags: "test" },
    { Username: "suspended1", Role: 2, Status: "suspended", Deleted: 0, Tags: null },
    { Username: "client1", Role: 3, Status: "active", Deleted: 0, Tags: null },
  ];
  payroll = [
    {
      id: 1,
      Kind: "worker",
      Username: "worker1",
      Name: "worker1",
      Position: "",
      BaseSalary: 2000,
      Active: 1,
      Deleted: 0,
    },
    {
      id: 2,
      Kind: "employee",
      Username: null,
      Name: "Ivan (driver)",
      Position: "Driver",
      BaseSalary: 1700,
      Active: 1,
      Deleted: 0,
    },
  ];
  periods = [{ EmployeeId: 1, Period: "2026-11", BaseSalary: 2000 }];
  mistakes = [
    {
      id: 11,
      EmployeeId: 1,
      Period: "2026-11",
      Amount: 80,
      Reason: "Wrong tariff",
      Day: "2026-11-14",
      CreatedBy: "admin1",
      Deleted: 0,
    },
    {
      id: 12,
      EmployeeId: 1,
      Period: "2026-11",
      Amount: 150,
      Reason: "Cash short",
      Day: "2026-11-20",
      CreatedBy: "admin1",
      Deleted: 0,
    },
  ];
  queries = [];
  payments = [];
  cashTransactions = [];
  totalCashTransactions = [];
  // The drawer the salary is paid out of, with enough money in it.
  cashBalances = { [cashKey("Varna", "EUR")]: 5000, [cashKey("Varna", "TRY")]: 50000 };
  // The branch's Cash from Brokers, with enough money to pay a salary from it.
  brokerTopUps = [
    {
      Branch: "Varna",
      Currency: "EUR",
      Amount: 4000,
      Type: "increase",
      Deleted: 0,
      CreatedAt: "2026-11-01 09:00:00",
    },
    {
      Branch: "Varna",
      Currency: "TRY",
      Amount: 40000,
      Type: "increase",
      Deleted: 0,
      CreatedAt: "2026-11-01 09:00:00",
    },
  ];
  nextEmployeeId = 10;
  nextMistakeId = 100;
  nextPaymentId = 500;
  nextCashTransactionId = 900;
}

const userOf = (username) =>
  users.find((u) => String(u.Username) === String(username)) || null;

function joinedPayrollRow(row) {
  const user = row.Username ? userOf(row.Username) : null;
  return {
    id: row.id,
    Kind: row.Kind,
    Username: row.Username,
    Name: row.Name,
    Position: row.Position || "",
    BaseSalary: row.BaseSalary,
    Active: row.Active,
    UserRole: user ? user.Role : null,
    UserStatus: user ? user.Status : null,
    UserDeleted: user ? user.Deleted : null,
    UserTags: user ? user.Tags : null,
  };
}

const fakeDb = {
  query: async (sql, params) => {
    const s = String(sql).replace(/\s+/g, " ").trim();
    const q = s.toLowerCase();
    const p = params || [];
    queries.push({ sql: s, params: p });

    // --- users -------------------------------------------------------------
    if (q === "select username, role, status, deleted, tags from users where role = 2") {
      return [users.filter((u) => Number(u.Role) === 2).map((u) => ({ ...u }))];
    }
    if (q.startsWith("select username from users where username = ? and deleted = 0")) {
      const u = userOf(p[0]);
      return [u && !u.Deleted ? [{ Username: u.Username }] : []];
    }
    if (q.startsWith("update users set tags = ? where username = ?")) {
      const u = userOf(p[1]);
      if (!u) return [{ affectedRows: 0 }];
      u.Tags = p[0];
      return [{ affectedRows: 1 }];
    }

    // --- the payroll rows --------------------------------------------------
    if (q === "select username from payroll_employees where username is not null") {
      return [
        payroll.filter((row) => row.Username).map((row) => ({ Username: row.Username })),
      ];
    }
    if (
      (q.startsWith("insert into payroll_employees (kind, username, name, basesalary)") ||
        q.startsWith("insert ignore into payroll_employees (kind, username, name, basesalary)")) &&
      q.includes("('worker'")
    ) {
      const id = nextEmployeeId++;
      payroll.push({
        id,
        Kind: "worker",
        Username: p[0],
        Name: p[1],
        BaseSalary: p[2],
        Active: 1,
        Deleted: 0,
      });
      return [{ insertId: id, affectedRows: 1 }];
    }
    if (
      q.startsWith(
        "insert into payroll_employees (kind, username, name, position, basesalary, createdby)"
      ) &&
      q.includes("('employee'")
    ) {
      const id = nextEmployeeId++;
      payroll.push({
        id,
        Kind: "employee",
        Username: null,
        Name: p[0],
        Position: p[1],
        BaseSalary: p[2],
        CreatedBy: p[3],
        Active: 1,
        Deleted: 0,
      });
      return [{ insertId: id, affectedRows: 1 }];
    }
    if (
      q.includes("from payroll_employees p") &&
      q.includes("where p.deleted = 0 and p.active = 1")
    ) {
      return [
        payroll
          .filter((row) => !row.Deleted && Number(row.Active) === 1)
          .map(joinedPayrollRow),
      ];
    }
    if (q.includes("from payroll_employees p") && q.includes("where p.id = ? and p.deleted = 0")) {
      const row = payroll.find((r) => r.id === Number(p[0]) && !r.Deleted);
      return [row ? [joinedPayrollRow(row)] : []];
    }
    if (q.startsWith("select id from payroll_employees where id = ? and deleted = 0")) {
      const row = payroll.find((r) => r.id === Number(p[0]) && !r.Deleted);
      return [row ? [{ id: row.id }] : []];
    }
    if (q.startsWith("select id, basesalary from payroll_employees where id = ? and deleted = 0")) {
      const row = payroll.find((r) => r.id === Number(p[0]) && !r.Deleted);
      return [row ? [{ id: row.id, BaseSalary: row.BaseSalary }] : []];
    }
    if (q.startsWith("select id, kind from payroll_employees where id = ? and deleted = 0")) {
      const row = payroll.find((r) => r.id === Number(p[0]) && !r.Deleted);
      return [row ? [{ id: row.id, Kind: row.Kind }] : []];
    }
    if (q.startsWith("select id, name, username, position, basesalary from payroll_employees")) {
      const row = payroll.find((r) => r.id === Number(p[0]) && !r.Deleted);
      return [row ? [{ ...row }] : []];
    }
    if (
      q.startsWith("update payroll_employees set") &&
      q.includes("where id = ?") &&
      !q.includes("set deleted = 1")
    ) {
      const row = payroll.find((r) => r.id === Number(p[p.length - 1]));
      if (!row) return [{ affectedRows: 0 }];
      // Only the columns this test looks at are applied, in the order the
      // server builds the SET list (name, position, base salary, active).
      let at = 0;
      if (q.includes("name = ?")) row.Name = p[at++];
      if (q.includes("position = ?")) row.Position = p[at++];
      if (q.includes("basesalary = ?")) row.BaseSalary = p[at++];
      if (q.includes("active = ?")) row.Active = p[at++];
      return [{ affectedRows: 1 }];
    }
    if (q.startsWith("update payroll_employees set deleted = 1")) {
      const row = payroll.find((r) => r.id === Number(p[1]));
      if (!row) return [{ affectedRows: 0 }];
      row.Deleted = 1;
      return [{ affectedRows: 1 }];
    }

    // --- the salary payments (payroll_payments) -----------------------------
    if (
      q.startsWith("select id from payroll_payments") &&
      q.includes("employeeid = ? and period = ? and deleted = 0")
    ) {
      const found = payments.filter(
        (row) =>
          Number(row.EmployeeId) === Number(p[0]) &&
          row.Period === p[1] &&
          !row.Deleted
      );
      return [found.map((row) => ({ id: row.id }))];
    }
    // The live payments of one month, locked by a new confirmation (partial
    // payments: the amounts and the currency of what was already paid).
    if (
      q.startsWith("select id, amount, currency, method from payroll_payments") &&
      q.includes("employeeid = ? and period = ? and deleted = 0")
    ) {
      const found = payments
        .filter(
          (row) =>
            Number(row.EmployeeId) === Number(p[0]) &&
            row.Period === p[1] &&
            !row.Deleted
        )
        .sort((a, b) => a.id - b.id);
      return [found.map((row) => ({ ...row }))];
    }
    if (q.startsWith("select id, amount, currency, date_format(paidat")) {
      const found = payments
        .filter(
          (row) =>
            Number(row.EmployeeId) === Number(p[0]) &&
            row.Period === p[1] &&
            !row.Deleted
        )
        .sort((a, b) => a.id - b.id);
      return [found.map((row) => ({ ...row }))];
    }
    if (
      q.startsWith("select id, employeeid, period, amount, currency, branch") &&
      q.includes("from payroll_payments")
    ) {
      if (q.includes("where id = ? and employeeid = ? and deleted = 0")) {
        const row = payments.find(
          (entry) =>
            Number(entry.id) === Number(p[0]) &&
            Number(entry.EmployeeId) === Number(p[1]) &&
            !entry.Deleted
        );
        return [row ? [{ ...row }] : []];
      }
      if (q.includes("where period = ? and deleted = 0")) {
        return [
          payments
            .filter((entry) => entry.Period === p[0] && !entry.Deleted)
            .map((entry) => ({ ...entry })),
        ];
      }
      if (q.includes("where employeeid = ? and deleted = 0")) {
        return [
          payments
            .filter(
              (entry) => Number(entry.EmployeeId) === Number(p[0]) && !entry.Deleted
            )
            .map((entry) => ({ ...entry })),
        ];
      }
    }
    if (q.startsWith("insert into payroll_payments")) {
      const id = nextPaymentId++;
      payments.push({
        id,
        EmployeeId: Number(p[0]),
        Period: p[1],
        Amount: p[2],
        Currency: p[3],
        Branch: p[4],
        Method: p[5],
        PaidAt: p[6],
        PaidBy: p[7],
        CashTransactionId: p[8],
        Deleted: 0,
      });
      return [{ insertId: id, affectedRows: 1 }];
    }
    if (q.startsWith("update payroll_payments set deleted = 1")) {
      const row = payments.find((entry) => Number(entry.id) === Number(p[2]));
      if (!row) return [{ affectedRows: 0 }];
      row.Deleted = 1;
      row.DeletedAt = p[0];
      row.DeletedBy = p[1];
      return [{ affectedRows: 1 }];
    }
    if (
      q.startsWith(
        "select coalesce(sum(amount), 0) as total from payroll_mistakes where employeeid = ? and period = ? and deleted = 0"
      )
    ) {
      const total = mistakes
        .filter(
          (row) =>
            Number(row.EmployeeId) === Number(p[0]) &&
            row.Period === p[1] &&
            !row.Deleted
        )
        .reduce((sum, row) => sum + Number(row.Amount), 0);
      return [[{ Total: total }]];
    }
    if (q.startsWith("select basesalary from payroll_periods where employeeid = ? and period = ?")) {
      const row = periods.find(
        (entry) => Number(entry.EmployeeId) === Number(p[0]) && entry.Period === p[1]
      );
      return [row ? [{ BaseSalary: row.BaseSalary }] : []];
    }

    // --- the drawer ledger the REAL CurrentCash.js writes -------------------
    if (q.startsWith("insert ignore into current_cash")) {
      const key = cashKey(p[1], p[2]);
      if (cashBalances[key] === undefined) cashBalances[key] = 0;
      return [{ affectedRows: 1 }];
    }
    if (
      q.startsWith(
        "select currentcash from current_cash where id = ? and branch = ? and currency = ?"
      )
    ) {
      const key = cashKey(p[1], p[2]);
      return [[{ CurrentCash: cashBalances[key] || 0 }]];
    }
    if (
      q.startsWith(
        "update current_cash set currentcash = currentcash - ? where id = ? and branch = ? and currency = ?"
      )
    ) {
      const key = cashKey(p[2], p[3]);
      const balance = cashBalances[key] || 0;
      if (Number(p[0]) > balance) {
        throw new Error("insufficient current cash for reduction");
      }
      cashBalances[key] = Math.round((balance - Number(p[0])) * 100) / 100;
      return [{ affectedRows: 1 }];
    }
    if (
      q.startsWith(
        "update current_cash set currentcash = currentcash + ? where id = ? and branch = ? and currency = ?"
      )
    ) {
      const key = cashKey(p[2], p[3]);
      cashBalances[key] =
        Math.round(((cashBalances[key] || 0) + Number(p[0])) * 100) / 100;
      return [{ affectedRows: 1 }];
    }
    if (
      q.startsWith(
        "insert into cash_transactions (branch, type, amount, currency, username, reason, createdat)"
      )
    ) {
      const id = nextCashTransactionId++;
      cashTransactions.push({
        id,
        Branch: p[0],
        Type: p[1],
        Amount: p[2],
        Currency: p[3],
        Username: p[4],
        Reason: p[5],
        Pool: "drawer",
        CreatedAt: p[6],
        Deleted: 0,
      });
      return [{ insertId: id, affectedRows: 1 }];
    }
    // A salary paid from the BANK ACCOUNT: the reduction carries Pool = 'bank'
    // and no drawer balance is touched (see recordBankExpense).
    if (
      q.startsWith(
        "insert into cash_transactions (branch, type, amount, currency, username, reason, pool, createdat)"
      )
    ) {
      const id = nextCashTransactionId++;
      cashTransactions.push({
        id,
        Branch: p[0],
        Type: p[1],
        Amount: p[2],
        Currency: p[3],
        Username: p[4],
        Reason: p[5],
        Pool: p[6],
        CreatedAt: p[7],
        Deleted: 0,
      });
      return [{ insertId: id, affectedRows: 1 }];
    }
    if (q.startsWith("insert into total_cash_transactions")) {
      totalCashTransactions.push({
        Branch: p[0],
        Type: p[1],
        Amount: p[2],
        Currency: p[3],
        Source: p[4],
        Username: p[5],
        Reason: p[6],
        CreatedAt: p[7],
      });
      return [{ affectedRows: 1 }];
    }
    if (q.startsWith("select * from cash_transactions where id = ? for update")) {
      const row = cashTransactions.find((entry) => Number(entry.id) === Number(p[0]));
      return [row ? [{ ...row }] : []];
    }
    if (q.startsWith("update cash_transactions set deleted = 1")) {
      const row = cashTransactions.find((entry) => Number(entry.id) === Number(p[2]));
      if (!row) return [{ affectedRows: 0 }];
      row.Deleted = 1;
      row.DeletedAt = p[0];
      row.DeletedBy = p[1];
      return [{ affectedRows: 1 }];
    }

    // --- Cash from Brokers: the pool a salary can also be paid from ---------
    // getLiveBrokerCash() opens the period at the branch's last reset of the
    // pool (none in these fixtures) and sums the top-ups and the pool's own
    // ledger rows: hand-overs and salaries out, returns in.
    if (q.startsWith("select createdat from broker_cash_resets")) {
      return [[]];
    }
    if (
      q.startsWith("select m.currency") &&
      q.includes("from broker_balance_movements")
    ) {
      const [branch, from, to] = p;
      const totals = {};
      for (const row of brokerTopUps) {
        if (row.Branch !== branch || Number(row.Deleted) !== 0) continue;
        if (row.Type !== "increase" || !(Number(row.Amount) > 0)) continue;
        if (!(row.CreatedAt >= from && row.CreatedAt < to)) continue;
        totals[row.Currency] =
          Math.round(((totals[row.Currency] || 0) + Number(row.Amount)) * 100) /
          100;
      }
      return [
        Object.entries(totals).map(([Currency, Total]) => ({ Currency, Total })),
      ];
    }
    if (
      q.startsWith("select ct.currency") &&
      q.includes("from cash_transactions ct")
    ) {
      const [branch, from, to] = p;
      const totals = {};
      for (const row of cashTransactions) {
        if (row.Branch !== branch || Number(row.Deleted) !== 0) continue;
        if (String(row.Pool || "").trim().toLowerCase() !== "broker") continue;
        const type = String(row.Type || "").trim().toLowerCase();
        if (
          type !== "handover" &&
          type !== "handover_return" &&
          type !== "reduce"
        ) {
          continue;
        }
        if (!(row.CreatedAt >= from && row.CreatedAt < to)) continue;
        const sign = type === "handover_return" ? 1 : -1;
        totals[row.Currency] =
          Math.round(
            ((totals[row.Currency] || 0) + sign * Number(row.Amount)) * 100
          ) / 100;
      }
      return [
        Object.entries(totals).map(([Currency, Total]) => ({ Currency, Total })),
      ];
    }

    // --- the salary months and the mistakes --------------------------------
    if (q.startsWith("select employeeid, basesalary from payroll_periods where period = ?")) {
      return [periods.filter((row) => row.Period === p[0]).map((row) => ({ ...row }))];
    }
    if (q.startsWith("select period, basesalary from payroll_periods where employeeid = ?")) {
      return [
        periods
          .filter((row) => Number(row.EmployeeId) === Number(p[0]))
          .map((row) => ({ ...row })),
      ];
    }
    if (
      q.startsWith("insert into payroll_periods") ||
      q.startsWith("insert ignore into payroll_periods")
    ) {
      const employeeId = Number(p[0]);
      const period = p[1];
      const base = p[2];
      const existing = periods.find(
        (row) => Number(row.EmployeeId) === employeeId && row.Period === period
      );
      if (existing) {
        if (q.includes("on duplicate key update")) existing.BaseSalary = base;
        return [{ affectedRows: q.includes("ignore") ? 0 : 1 }];
      }
      periods.push({ EmployeeId: employeeId, Period: period, BaseSalary: base });
      return [{ affectedRows: 1 }];
    }
    if (q.includes("from payroll_mistakes") && q.includes("where period = ? and deleted = 0")) {
      return [
        mistakes
          .filter((row) => row.Period === p[0] && !row.Deleted)
          .sort((a, b) => (a.Day < b.Day ? -1 : a.Day > b.Day ? 1 : a.id - b.id))
          .map((row) => ({ ...row })),
      ];
    }
    if (q.includes("from payroll_mistakes") && q.includes("where employeeid = ? and deleted = 0")) {
      return [
        mistakes
          .filter((row) => Number(row.EmployeeId) === Number(p[0]) && !row.Deleted)
          .sort((a, b) => (a.Day < b.Day ? -1 : a.Day > b.Day ? 1 : a.id - b.id))
          .map((row) => ({ ...row })),
      ];
    }
    if (q.startsWith("insert into payroll_mistakes")) {
      const id = nextMistakeId++;
      mistakes.push({
        id,
        EmployeeId: Number(p[0]),
        Period: p[1],
        Amount: p[2],
        Reason: p[3],
        Day: p[4],
        CreatedBy: p[5],
        Deleted: 0,
      });
      return [{ insertId: id, affectedRows: 1 }];
    }
    if (q.startsWith("select id from payroll_mistakes where id = ? and employeeid = ?")) {
      const row = mistakes.find(
        (m) => m.id === Number(p[0]) && Number(m.EmployeeId) === Number(p[1]) && !m.Deleted
      );
      return [row ? [{ id: row.id }] : []];
    }
    if (q.startsWith("update payroll_mistakes set deleted = 1")) {
      const row = mistakes.find((m) => m.id === Number(p[1]));
      if (!row) return [{ affectedRows: 0 }];
      row.Deleted = 1;
      return [{ affectedRows: 1 }];
    }

    throw new Error("unexpected SQL in the payroll test: " + s);
  },
  withTransaction: async (fn) => fn(fakeDb),
};


// --- the router, loaded for real --------------------------------------------
// The REAL CurrentCash.js helpers, loaded in their own vm: the salary payment
// writes its expense through them, so the ledger row it produces is exactly the
// one the deployed server writes.
function loadCurrentCash() {
  const mod = { exports: {} };
  const CTX = { console, module: mod, exports: mod.exports, Buffer, process };
  const stubs = {
    express: {
      Router: () => ({
        get: () => {},
        post: () => {},
        put: () => {},
        patch: () => {},
        delete: () => {},
        use: () => {},
      }),
    },
    "./Auth.js": {
      requireAuth: () => (req, res, next) => next(),
      requireRole: () => (req, res, next) => next(),
    },
  };
  CTX.require = (id) => {
    if (!Object.prototype.hasOwnProperty.call(stubs, id)) {
      throw new Error("unexpected require in CurrentCash.js: " + id);
    }
    return stubs[id];
  };
  vm.createContext(CTX);
  vm.runInContext(fs.readFileSync(CASH_JS, "utf8"), CTX, {
    filename: "Requests/CurrentCash.js",
  });
  return mod.exports;
}
const CASH = loadCurrentCash();

const STUBS = {
  express: {
    Router: () => fakeRouter,
  },
  "./Auth.js": {
    requireAuth: () => (req, res, next) => next(),
    requireRole: () => (req, res, next) => next(),
  },
  // The real tag module: the pre-made list and the validation are exercised as
  // they ship.
  "./AccountTags.js": require(TAGS_JS),
  // The real cash ledger: recording a salary's expense is its job.
  "./CurrentCash.js": CASH,
};

const mod = { exports: {} };
const serverCtx = { console, module: mod, exports: mod.exports, Buffer, process };
serverCtx.require = (id) => {
  if (!Object.prototype.hasOwnProperty.call(STUBS, id)) {
    throw new Error("unexpected require in Payroll.js: " + id);
  }
  return STUBS[id];
};
vm.createContext(serverCtx);
vm.runInContext(fs.readFileSync(PAYROLL_JS, "utf8"), serverCtx, {
  filename: "Requests/Payroll.js",
});

if (typeof mod.exports.createPayrollRouter !== "function") {
  console.error("createPayrollRouter is not exported - server file changed?");
  process.exit(1);
}
mod.exports.createPayrollRouter(fakeDb);
const { payrollPeriodKey, payrollPeriodRange, payrollPayPeriodKey } = mod.exports;

function routeHandler(method, routePath) {
  const route = routes.find((r) => r.method === method && r.path === routePath);
  if (!route) {
    throw new Error(`${method.toUpperCase()} ${routePath} is not registered`);
  }
  // Last handler = the route body (the earlier ones are the auth middlewares).
  return route.handlers[route.handlers.length - 1];
}

async function call(method, routePath, opts = {}) {
  const res = {
    statusCode: 200,
    body: null,
    status(code) {
      res.statusCode = code;
      return res;
    },
    json(body) {
      res.body = body;
      return res;
    },
  };
  const req = {
    params: opts.params || {},
    query: opts.query || {},
    body: opts.body || {},
    user: opts.user || { username: "admin1", role: "1" },
  };
  await routeHandler(method, routePath)(req, res);
  return res;
}

// The month the server itself considers open, so the assertions do not depend on
// the day the tests happen to run: CURRENT is the calendar month being worked
// now and PREVIOUS (PAYABLE) the salary month being PAID now - a month back.
const today = new Date();
const todayIso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
const CURRENT = payrollPeriodKey(todayIso);
const PREVIOUS = (() => {
  const [y, m] = CURRENT.split("-").map(Number);
  const stamp = new Date(Date.UTC(y, m - 2, 1));
  return `${stamp.getUTCFullYear()}-${String(stamp.getUTCMonth() + 1).padStart(2, "0")}`;
})();
const PAYABLE = payrollPayPeriodKey(todayIso);

// A day and a moment that are always in the past / future, so the payment tests
// do not depend on the day they happen to run.
const dayOffset = (days) => {
  const stamp = new Date();
  stamp.setDate(stamp.getDate() + days);
  const p = (n) => String(n).padStart(2, "0");
  return `${stamp.getFullYear()}-${p(stamp.getMonth() + 1)}-${p(stamp.getDate())}`;
};
const YESTERDAY = dayOffset(-1);
const TOMORROW = dayOffset(1);
const PAID_AT = `${YESTERDAY} 18:30:00`;
const PAID_LEDGER_REASON = "Salary 2026-11 - worker1";

(async () => {
  console.log("Payroll (server)");

  await check("the salary month is the calendar month", () => {
    eq(payrollPeriodKey("2026-10-31"), "2026-10", "the last day of a month stays in it");
    eq(payrollPeriodKey("2026-11-01"), "2026-11", "the 1st starts a new one");
    eq(payrollPeriodKey("2026-11-30"), "2026-11");
    eq(payrollPeriodKey("2026-01-05"), "2026-01", "January the 5th is January");
    eq(payrollPeriodKey("2026-02-31"), "", "an impossible day is not a date");
    eq(payrollPeriodRange("2026-11"), { from: "2026-11-01", to: "2026-11-30" });
    eq(payrollPeriodRange("2026-12"), { from: "2026-12-01", to: "2026-12-31" });
    eq(payrollPeriodRange("2028-02"), { from: "2028-02-01", to: "2028-02-29" }, "a leap February");
    eq(payrollPeriodRange("2026-02"), { from: "2026-02-01", to: "2026-02-28" });
  });

  await check("salaries are paid a month back", () => {
    // In December the November salary is paid, in January the December one.
    eq(payrollPayPeriodKey("2026-12-28"), "2026-11", "December pays November");
    eq(payrollPayPeriodKey("2026-12-01"), "2026-11", "the whole month, from the 1st");
    eq(payrollPayPeriodKey("2026-12-31"), "2026-11", "to its last day");
    eq(payrollPayPeriodKey("2027-01-01"), "2026-12", "the year rolls over");
    eq(payrollPayPeriodKey("2026-01-15"), "2025-12", "January pays the December before");
    eq(payrollPayPeriodKey("2026-02-31"), "", "an impossible day has no pay month");
    eq(payrollPayPeriodKey(""), "", "nor has an empty day");
    eq(PAYABLE, PREVIOUS, "the open salary month is the previous calendar month");
  });

  await check("GET /admin/payroll opens on the salary month being paid now", async () => {
    resetFixtures();
    const r = await call("get", "/admin/payroll");
    eq(r.statusCode, 200, "status");
    eq(r.body.period, PAYABLE, "the salary month being paid (a month back)");
    eq(r.body.currentPeriod, PAYABLE, "which is also the open one");
    eq(
      r.body.range,
      payrollPeriodRange(PAYABLE),
      "named by the payable month's own days"
    );
  });

  await check("GET /admin/payroll lists the people who are being paid", async () => {
    resetFixtures();
    const r = await call("get", "/admin/payroll", { query: { period: "2026-11" } });
    eq(r.statusCode, 200, "status");
    eq(r.body.period, "2026-11", "the month that was asked for");
    eq(
      r.body.employees.map((e) => e.name),
      ["worker1", "Ivan (driver)"],
      "the worker and the outside employee"
    );
    const worker = r.body.employees[0];
    eq(worker.base, 2000, "the base salary");
    eq(worker.count, 2, "both mistakes of the month");
    eq(worker.total, 230, "they add up");
    eq(worker.net, 1770, "and come off the salary");
    eq(worker.mistakes[1].date, "2026-11-20", "the mistakes keep their day");
    eq(r.body.employees[1].id, 2, "an outside employee has no account");
    eq(r.body.employees[1].username, null);
    eq(r.body.employees[1].position, "Driver", "the position comes with the person");
    eq(r.body.employees[1].total, 0);
    // A worker's row has no position of its own.
    eq(r.body.employees[0].position, "", "a worker's position is left empty");
  });

  await check("a worker gets a payroll row, a test or suspended account does not", async () => {
    resetFixtures();
    // worker1 already has a row; a fresh live worker is added, the test-tagged and
    // the suspended ones are left out.
    users.push({ Username: "worker3", Role: 2, Status: "active", Deleted: 0, Tags: null });
    await call("get", "/admin/payroll", { query: { period: "2026-11" } });
    const added = payroll.filter((row) => row.Username === "worker3");
    eq(added.length, 1, "the live worker is on the payroll");
    eq(added[0].BaseSalary, 1700, "at the default salary");
    eq(payroll.filter((row) => row.Username === "worker2").length, 0, "a test account is not");
    eq(
      payroll.filter((row) => row.Username === "suspended1").length,
      0,
      "nor a suspended one"
    );
    // Running it again does not duplicate anything.
    await call("get", "/admin/payroll", { query: { period: "2026-11" } });
    eq(payroll.filter((row) => row.Username === "worker3").length, 1, "no duplicate row");
  });


  await check("an outside employee can be added, a worker cannot", async () => {
    resetFixtures();
    const worker = await call("post", "/admin/payroll/employees", {
      body: { kind: "worker", name: "nope" },
    });
    eq(worker.statusCode, 400, "a worker cannot be created here");
    eq(payroll.length, 2, "nothing was written");

    const noName = await call("post", "/admin/payroll/employees", { body: { name: "  " } });
    eq(noName.statusCode, 400, "a name is required");

    const longPosition = await call("post", "/admin/payroll/employees", {
      body: { name: "Cleaner", position: "x".repeat(121), baseSalary: 1500 },
    });
    eq(longPosition.statusCode, 400, "an over-long position is refused");

    const badBase = await call("post", "/admin/payroll/employees", {
      body: { name: "Cleaner", position: "Cleaner", baseSalary: -5 },
    });
    eq(badBase.statusCode, 400, "a negative salary is refused");

    const created = await call("post", "/admin/payroll/employees", {
      body: { name: "Cleaner", position: "  Cleaner  ", baseSalary: 1500 },
    });
    eq(created.statusCode, 201, "created");
    eq(created.body.employee.position, "Cleaner", "the response carries the position");
    const row = payroll.find((r) => r.Name === "Cleaner");
    ok(row, "the person exists");
    eq(row.Kind, "employee");
    eq(row.Username, null, "with no account");
    eq(row.Position, "Cleaner", "the position is trimmed and stored");
    eq(row.BaseSalary, 1500);
  });

  await check("a raise applies to the month being worked and never rewrites the month being paid", async () => {
    resetFixtures();
    const bad = await call("patch", "/admin/payroll/employees/:id", {
      params: { id: "1" },
      body: { baseSalary: -1 },
    });
    eq(bad.statusCode, 400, "a negative salary is refused");

    const okRes = await call("patch", "/admin/payroll/employees/:id", {
      params: { id: "1" },
      body: { baseSalary: 2200 },
    });
    eq(okRes.statusCode, 200, "saved");
    eq(payroll.find((r) => r.id === 1).BaseSalary, 2200, "the row keeps it");
    const snapshot = periods.find(
      (row) => Number(row.EmployeeId) === 1 && row.Period === CURRENT
    );
    ok(snapshot, "the month being worked gets a snapshot");
    eq(snapshot.BaseSalary, 2200, "with the new figure");
    // The month being PAID now (a month back) keeps the salary it had before
    // the raise: the snapshot is frozen at the old figure if it had none yet.
    const paid = periods.find(
      (row) => Number(row.EmployeeId) === 1 && row.Period === PAYABLE
    );
    ok(paid, "the month being paid is frozen too");
    eq(paid.BaseSalary, 2000, "at the salary it was worked at, not the raise");
    const asked = await call("get", "/admin/payroll", { query: { period: PAYABLE } });
    eq(
      asked.body.employees.find((e) => e.name === "worker1").base,
      2000,
      "the month being paid keeps 2000"
    );
    const now = await call("get", "/admin/payroll", { query: { period: CURRENT } });
    eq(
      now.body.employees.find((e) => e.name === "worker1").base,
      2200,
      "the month being worked follows the raise"
    );
  });

  await check("the position can be corrected", async () => {
    resetFixtures();
    const tooLong = await call("patch", "/admin/payroll/employees/:id", {
      params: { id: "2" },
      body: { position: "x".repeat(121) },
    });
    eq(tooLong.statusCode, 400, "an over-long position is refused");
    const saved = await call("patch", "/admin/payroll/employees/:id", {
      params: { id: "2" },
      body: { position: "  Cleaner  " },
    });
    eq(saved.statusCode, 200, "saved");
    eq(payroll.find((r) => r.id === 2).Position, "Cleaner", "the row keeps it");
    const list = await call("get", "/admin/payroll", { query: { period: "2026-11" } });
    eq(
      list.body.employees.find((e) => e.id === 2).position,
      "Cleaner",
      "and the list shows it"
    );
    const nothing = await call("patch", "/admin/payroll/employees/:id", {
      params: { id: "2" },
      body: {},
    });
    eq(nothing.statusCode, 400, "an empty update is refused");
  });

  await check("a mistake must be a positive amount on a real day", async () => {
    resetFixtures();
    const zero = await call("post", "/admin/payroll/employees/:id/mistakes", {
      params: { id: "1" },
      body: { amount: 0, date: "2026-11-20" },
    });
    eq(zero.statusCode, 400, "zero is refused");
    const badDay = await call("post", "/admin/payroll/employees/:id/mistakes", {
      params: { id: "1" },
      body: { amount: 10, date: "2026-02-31" },
    });
    eq(badDay.statusCode, 400, "an impossible day is refused");
    const missing = await call("post", "/admin/payroll/employees/:id/mistakes", {
      params: { id: "99" },
      body: { amount: 10, date: "2026-11-20" },
    });
    eq(missing.statusCode, 404, "an unknown person is refused");
    eq(mistakes.length, 2, "nothing was written");
  });

  await check("a mistake lands in the month of its own day", async () => {
    resetFixtures();
    const r = await call("post", "/admin/payroll/employees/:id/mistakes", {
      params: { id: "2" },
      body: { amount: 120.5, reason: "Broke a window", date: "2026-12-03" },
    });
    eq(r.statusCode, 201, "created");
    const added = mistakes.find((m) => m.EmployeeId === 2);
    ok(added, "the mistake exists");
    eq(added.Period, "2026-12", "December the 3rd is a December deduction");
    eq(added.Amount, 120.5, "a decimal amount is kept");
    eq(added.Reason, "Broke a window");
    const snapshot = periods.find(
      (row) => Number(row.EmployeeId) === 2 && row.Period === "2026-12"
    );
    ok(snapshot, "the month freezes the salary it was worked at");
    eq(snapshot.BaseSalary, 1700);
  });

  await check("a mistake can be taken back, and only from its own person", async () => {
    resetFixtures();
    const wrong = await call("delete", "/admin/payroll/employees/:id/mistakes/:mistakeId", {
      params: { id: "2", mistakeId: "11" },
    });
    eq(wrong.statusCode, 404, "the mistake belongs to somebody else");
    const removed = await call("delete", "/admin/payroll/employees/:id/mistakes/:mistakeId", {
      params: { id: "1", mistakeId: "11" },
    });
    eq(removed.statusCode, 200, "removed");
    eq(mistakes.find((m) => m.id === 11).Deleted, 1, "the row is tagged, not removed");
    const again = await call("delete", "/admin/payroll/employees/:id/mistakes/:mistakeId", {
      params: { id: "1", mistakeId: "11" },
    });
    eq(again.statusCode, 404, "and cannot be removed twice");
  });


  await check("the history lists every month, newest first", async () => {
    resetFixtures();
    // A month that is long over, with a mistake of its own (picked far enough
    // back that it can never be the month being paid now).
    const OLDER = "2025-05";
    periods.push({ EmployeeId: 1, Period: OLDER, BaseSalary: 1900 });
    mistakes.push({
      id: 90,
      EmployeeId: 1,
      Period: OLDER,
      Amount: 40,
      Reason: "Late filing",
      Day: `${OLDER}-20`,
      CreatedBy: "admin1",
      Deleted: 0,
    });
    const r = await call("get", "/admin/payroll/employees/:id/history", {
      params: { id: "1" },
    });
    eq(r.statusCode, 200, "status");
    const months = r.body.months;
    eq(months[0].period, PAYABLE, "the month being paid now comes first");
    eq(months[0].current, true, "and is marked");
    const november = months.find((month) => month.period === "2026-11");
    ok(november, "the month with mistakes is there");
    eq(november.count, 2, "with its mistakes");
    eq(november.total, 230);
    eq(november.net, 1770);
    eq(november.mistakes[0].id, 11, "and the mistakes themselves");
    const older = months.find((month) => month.period === OLDER);
    eq(older.base, 1900, "a month that is over keeps its salary");
    eq(older.net, 1860);
  });

  await check("a person can be taken off the payroll without touching the account", async () => {
    resetFixtures();
    // A WORKER: the payroll row is switched off, the role-2 account is not
    // touched at all - no suspension, no deletion.
    const worker = await call("delete", "/admin/payroll/employees/:id", {
      params: { id: "1" },
    });
    eq(worker.statusCode, 200, "the worker is taken off the payroll");
    const row = payroll.find((r) => r.id === 1);
    ok(row, "the payroll row is kept");
    eq(row.Active, 0, "it is switched off, not deleted");
    eq(row.Deleted, 0, "and not soft-deleted");
    const account = userOf("worker1");
    eq(account.Status, "active", "the account keeps working");
    eq(account.Deleted, 0, "and is not deleted");
    eq(account.Role, 2, "still a worker");

    const list = await call("get", "/admin/payroll", { query: { period: "2026-11" } });
    eq(
      list.body.employees.map((e) => e.name),
      ["Ivan (driver)"],
      "the worker is gone from the payroll"
    );
    eq(
      payroll.filter((r) => r.Username === "worker1").length,
      1,
      "and the row is not created again"
    );

    const own = await call("get", "/payroll/me", {
      user: { username: "worker1", role: 2 },
    });
    eq(own.body.employee, null, "the untracked worker is shown no salary");

    // Reactivating the row puts the worker back on the payroll.
    const back = await call("patch", "/admin/payroll/employees/:id", {
      params: { id: "1" },
      body: { active: 1 },
    });
    eq(back.statusCode, 200, "the row is active again");
    const relisted = await call("get", "/admin/payroll", { query: { period: "2026-11" } });
    eq(
      relisted.body.employees.map((e) => e.name),
      ["worker1", "Ivan (driver)"],
      "and the worker is tracked again"
    );

    // An OUTSIDE EMPLOYEE: no account at all, so the row is soft-deleted.
    const removed = await call("delete", "/admin/payroll/employees/:id", {
      params: { id: "2" },
    });
    eq(removed.statusCode, 200, "removed");
    eq(payroll.find((r) => r.id === 2).Deleted, 1, "the row is tagged, not removed");

    const missing = await call("delete", "/admin/payroll/employees/:id", {
      params: { id: "99" },
    });
    eq(missing.statusCode, 404, "an unknown person is a 404");
  });

  await check("only the pre-made tags can be put on an account", async () => {
    resetFixtures();
    const unknown = await call("put", "/admin/users/:username/tags", {
      params: { username: "worker1" },
      body: { tags: ["vip"] },
    });
    eq(unknown.statusCode, 400, "an invented tag is refused");
    eq(userOf("worker1").Tags, null, "and nothing is written");

    const tagged = await call("put", "/admin/users/:username/tags", {
      params: { username: "worker1" },
      body: { tags: ["test"] },
    });
    eq(tagged.statusCode, 200, "tagged");
    eq(tagged.body.tags, ["test"], "the response names the tag");
    eq(userOf("worker1").Tags, "test", "stored on the account");

    // The tag is what hides the account from the payroll.
    const list = await call("get", "/admin/payroll", { query: { period: "2026-11" } });
    eq(
      list.body.employees.map((e) => e.name),
      ["Ivan (driver)"],
      "a test account is left out"
    );

    const cleared = await call("put", "/admin/users/:username/tags", {
      params: { username: "worker1" },
      body: { tags: [] },
    });
    eq(cleared.statusCode, 200, "cleared");
    eq(userOf("worker1").Tags, null, "an empty list stores NULL");

    const missing = await call("put", "/admin/users/:username/tags", {
      params: { username: "ghost" },
      body: { tags: ["test"] },
    });
    eq(missing.statusCode, 404, "an unknown account is refused");
  });

  await check("a worker reads only their OWN month", async () => {
    resetFixtures();
    const own = await call("get", "/payroll/me", {
      query: { period: "2026-11" },
      user: { username: "worker1", role: 2 },
    });
    eq(own.statusCode, 200, "status");
    eq(own.body.period, "2026-11", "the month");
    eq(own.body.range, { from: "2026-11-01", to: "2026-11-30" }, "its days");
    const employee = own.body.employee;
    ok(employee, "their payroll row");
    eq(employee.name, "worker1", "the signed-in worker");
    eq(employee.base, 2000, "the base salary");
    eq(
      employee.mistakes.map((m) => m.reason),
      ["Wrong tariff", "Cash short"],
      "their own mistakes"
    );
    eq(employee.total, 230, "the deductions");
    eq(employee.net, 1770, "what is left to pay");
    ok(!("employees" in own.body), "nobody else is in the answer");
  });

  await check("a worker who is not on the payroll gets no invented salary", async () => {
    resetFixtures();
    // worker2 is tagged \"test\", so no payroll row follows the account.
    const own = await call("get", "/payroll/me", {
      user: { username: "worker2", role: 2 },
    });
    eq(own.statusCode, 200, "status");
    eq(own.body.employee, null, "no row, no salary");
    ok(own.body.period, "the month is still named");
  });

  await check("the worker's month defaults to the one being paid now - a month back", async () => {
    resetFixtures();
    payroll[0].BaseSalary = 2100;
    const own = await call("get", "/payroll/me", {
      user: { username: "worker1", role: 2 },
    });
    eq(own.body.currentPeriod, PAYABLE, "the salary month being paid now");
    eq(own.body.period, PAYABLE, "which is what is shown");
    // The month being worked now is the one that follows the live base salary.
    const working = await call("get", "/payroll/me", {
      query: { period: CURRENT },
      user: { username: "worker1", role: 2 },
    });
    eq(working.body.employee.base, 2100, "the live base salary of the month being worked");
    // A mistake of somebody else in the same month never reaches the worker.
    mistakes.push({
      id: 90,
      EmployeeId: 2,
      Period: CURRENT,
      Amount: 500,
      Reason: "Not mine",
      Day: `${CURRENT}-12`,
      CreatedBy: "admin1",
      Deleted: 0,
    });
    const again = await call("get", "/payroll/me", {
      query: { period: CURRENT },
      user: { username: "worker1", role: 2 },
    });
    ok(
      !again.body.employee.mistakes.some((m) => m.reason === "Not mine"),
      "another person's mistake is left out"
    );
    eq(
      again.body.employee.net,
      Math.round((2100 - again.body.employee.total) * 100) / 100,
      "base minus the month's own mistakes"
    );
  });

  // -------------------------------------------------------------------------
  // Paying a salary month (the payment is an expense of the drawer).
  // -------------------------------------------------------------------------
  await check("confirming the payment books the salary as a drawer expense", async () => {
    resetFixtures();
    const r = await call("post", "/admin/payroll/employees/:id/payments", {
      params: { id: "1" },
      body: {
        period: "2026-11",
        branch: "Varna",
        currency: "EUR",
        date: YESTERDAY,
        time: "18:30",
        TzOffset: 120,
      },
    });
    eq(r.statusCode, 201, "created");
    const payment = payments.find((entry) => entry.EmployeeId === 1);
    ok(payment, "the payment is kept");
    eq(payment.Period, "2026-11", "for the salary month");
    eq(payment.Amount, 1770, "the month's own to pay (2000 - 230)");
    eq(payment.Method, "cash", "out of the drawer when no method is named");
    eq(payment.Currency, "EUR");
    eq(payment.Branch, "Varna");
    eq(payment.PaidAt, PAID_AT, "the admin's picked day and time");
    eq(payment.PaidBy, "admin1", "who confirmed it");
    eq(payment.CashTransactionId, 900, "linked to the ledger row it wrote");
    eq(r.body.payment.amount, 1770, "the response carries the payment");
    eq(r.body.payment.method, "cash", "and where it came from");
    eq(r.body.paid, 1770, "the month is paid");
    eq(r.body.remaining, 0, "and nothing is left");

    const expense = cashTransactions.find(
      (tx) => tx.id === payment.CashTransactionId
    );
    ok(expense, "the expense row exists");
    eq(expense.Type, "reduce", "it is a reduction");
    eq(expense.Amount, 1770, "of the whole net");
    eq(expense.Currency, "EUR");
    eq(expense.Branch, "Varna");
    eq(expense.Username, "admin1");
    eq(expense.Reason, PAID_LEDGER_REASON, "the reason names the month and the person");
    eq(expense.CreatedAt, PAID_AT, "booked at the moment the money was given");

    // The drawer really paid it and the Total cash ledger lists it too.
    eq(cashBalances[cashKey("Varna", "EUR")], 3230, "the drawer went down by the salary");
    ok(
      totalCashTransactions.some(
        (row) =>
          row.Reason === PAID_LEDGER_REASON &&
          row.Type === "reduce" &&
          row.Source === "Cash"
      ),
      "a Total cash row is written as well"
    );

    // THIS is the point: the expenses see it as money the branch spent.
    const split = CASH.splitExpences(cashTransactions);
    eq(split.totalExpences, { EUR: 1770, TRY: 0 }, "counted as an expense");
    eq(split.expences.map((row) => row.id), [expense.id], "and listed as one");

    // The list shows the payment on the person (and nothing on the other one).
    const list = await call("get", "/admin/payroll", { query: { period: "2026-11" } });
    const worker = list.body.employees.find((e) => e.id === 1);
    eq(worker.payment.id, payment.id, "the payment is on the list");
    eq(worker.payment.amount, 1770);
    eq(worker.payment.currency, "EUR");
    eq(worker.payment.paidAt, PAID_AT);
    eq(worker.payment.paidBy, "admin1");
    eq(worker.payment.cashTransactionId, expense.id);
    eq(
      list.body.employees.find((e) => e.id === 2).payment,
      null,
      "an unpaid person has no payment"
    );
  });

  await check("a salary month is paid once - a second confirmation is refused", async () => {
    resetFixtures();
    const first = await call("post", "/admin/payroll/employees/:id/payments", {
      params: { id: "1" },
      body: { period: "2026-11", branch: "Varna", currency: "EUR" },
    });
    eq(first.statusCode, 201, "the first confirmation is accepted");
    const second = await call("post", "/admin/payroll/employees/:id/payments", {
      params: { id: "1" },
      body: { period: "2026-11", branch: "Varna", currency: "EUR" },
    });
    eq(second.statusCode, 409, "the second one is refused");
    eq(second.body.error, "The salary of this month has already been paid");
    eq(payments.filter((p) => !p.Deleted).length, 1, "one payment only");
    eq(cashTransactions.length, 1, "one expense row only");
    eq(cashBalances[cashKey("Varna", "EUR")], 3230, "the drawer moved once");
  });

  await check("the currency picks the drawer and the month is frozen", async () => {
    resetFixtures();
    // An outside employee (1700, no mistakes) paid in lira out of the TRY drawer.
    const r = await call("post", "/admin/payroll/employees/:id/payments", {
      params: { id: "2" },
      body: { period: "2026-11", branch: "Varna", currency: "TRY" },
    });
    eq(r.statusCode, 201, "created");
    const payment = payments.find((entry) => entry.EmployeeId === 2);
    eq(payment.Amount, 1700);
    eq(payment.Currency, "TRY");
    eq(cashBalances[cashKey("Varna", "TRY")], 48300, "taken from the TRY drawer");
    eq(cashBalances[cashKey("Varna", "EUR")], 5000, "the EUR drawer is untouched");
    eq(
      CASH.splitExpences(cashTransactions).totalExpences,
      { EUR: 0, TRY: 1700 },
      "counted in its own currency"
    );
    // The month now keeps the salary it was paid at, even after a raise.
    const snapshot = periods.find(
      (row) => Number(row.EmployeeId) === 2 && row.Period === "2026-11"
    );
    ok(snapshot, "the month's base salary is frozen");
    eq(snapshot.BaseSalary, 1700);
  });

  await check("a payment is validated like every other drawer expense", async () => {
    resetFixtures();
    const payment = (id, body) =>
      call("post", "/admin/payroll/employees/:id/payments", {
        params: { id: String(id) },
        body,
      });

    const missing = await payment(99, { period: "2026-11", branch: "Varna" });
    eq(missing.statusCode, 404, "an unknown person has no salary to pay");

    const noBranch = await payment(1, { period: "2026-11" });
    eq(noBranch.statusCode, 400, "a branch is required");
    eq(noBranch.body.error, "branch is required for a salary payment");

    const badPeriod = await payment(1, { period: "2026-13-01", branch: "Varna" });
    eq(badPeriod.statusCode, 400, "the month must be YYYY-MM");

    const future = await payment(1, {
      period: "2026-11",
      branch: "Varna",
      date: TOMORROW,
    });
    eq(future.statusCode, 400, "a day that has not happened is refused");
    eq(future.body.error, "Date cannot be in the future");

    // A month whose mistakes eat the whole salary has nothing to pay.
    mistakes.push({
      id: 90,
      EmployeeId: 2,
      Period: "2026-11",
      Amount: 5000,
      Reason: "Way too much",
      Day: "2026-11-20",
      CreatedBy: "admin1",
      Deleted: 0,
    });
    const nothing = await payment(2, { period: "2026-11", branch: "Varna" });
    eq(nothing.statusCode, 400, "nothing to pay");
    eq(nothing.body.error, "There is nothing to pay for this month");

    // An empty drawer cannot pay a salary.
    cashBalances[cashKey("Varna", "EUR")] = 100;
    const poor = await payment(1, { period: "2026-11", branch: "Varna" });
    eq(poor.statusCode, 400, "the drawer cannot fund the expense");
    eq(poor.body.error, "insufficient current cash for reduction");

    eq(payments.length, 0, "no payment was written");
    eq(cashTransactions.length, 0, "no expense was written");
  });

  await check("undoing a payment reverses the expense and frees the month", async () => {
    resetFixtures();
    const paid = await call("post", "/admin/payroll/employees/:id/payments", {
      params: { id: "1" },
      body: { period: "2026-11", branch: "Varna", currency: "EUR" },
    });
    eq(paid.statusCode, 201, "paid");
    const paymentId = paid.body.payment.id;
    const undone = await call(
      "delete",
      "/admin/payroll/employees/:id/payments/:paymentId",
      {
        params: { id: "1", paymentId: String(paymentId) },
        body: { CreatedAt: "2026-11-26 10:00:00" },
      }
    );
    eq(undone.statusCode, 200, "undone");
    const payment = payments.find((p) => p.id === paymentId);
    eq(payment.Deleted, 1, "the payment is soft-deleted");
    eq(payment.DeletedBy, "admin1");
    const tx = cashTransactions.find((t) => t.id === payment.CashTransactionId);
    eq(tx.Deleted, 1, "its expense row is soft-deleted too");
    eq(tx.DeletedAt, "2026-11-26 10:00:00", "at the client's own time");
    eq(cashBalances[cashKey("Varna", "EUR")], 5000, "the money went back into the drawer");
    ok(
      totalCashTransactions.some(
        (row) =>
          row.Type === "increase" &&
          row.Reason === `Delete of salary payment #${paymentId}`
      ),
      "the Total cash ledger gets the reversal"
    );
    // The server reads only live rows (Deleted = 0) before splitting them.
    const liveLedger = () => cashTransactions.filter((row) => !row.Deleted);
    eq(
      CASH.splitExpences(liveLedger()).totalExpences,
      { EUR: 0, TRY: 0 },
      "it no longer counts as an expense"
    );
    const list = await call("get", "/admin/payroll", { query: { period: "2026-11" } });
    eq(
      list.body.employees.find((e) => e.id === 1).payment,
      null,
      "the month reads unpaid again"
    );

    // The month can be confirmed anew.
    const again = await call("post", "/admin/payroll/employees/:id/payments", {
      params: { id: "1" },
      body: { period: "2026-11", branch: "Varna", currency: "EUR" },
    });
    eq(again.statusCode, 201, "paid again");
    eq(payments.filter((p) => !p.Deleted).length, 1, "one live payment");

    // The undone payment cannot be undone a second time, and it belongs to its
    // own person only.
    const twice = await call(
      "delete",
      "/admin/payroll/employees/:id/payments/:paymentId",
      { params: { id: "1", paymentId: String(paymentId) } }
    );
    eq(twice.statusCode, 404, "an undone payment is gone");
    const stranger = await call(
      "delete",
      "/admin/payroll/employees/:id/payments/:paymentId",
      { params: { id: "2", paymentId: String(again.body.payment.id) } }
    );
    eq(stranger.statusCode, 404, "another person's payment is refused");
  });

  await check("a salary month can be paid in parts until nothing is left", async () => {
    resetFixtures();
    const pay = (body) =>
      call("post", "/admin/payroll/employees/:id/payments", {
        params: { id: "1" },
        body: Object.assign(
          { period: "2026-11", branch: "Varna", currency: "EUR" },
          body
        ),
      });

    const first = await pay({ amount: 700 });
    eq(first.statusCode, 201, "the first part is accepted");
    eq(first.body.payment.amount, 700, "only what was asked is paid");
    eq(first.body.paid, 700, "the month shows what was paid");
    eq(first.body.remaining, 1070, "and what is left (1770 - 700)");
    eq(cashBalances[cashKey("Varna", "EUR")], 4300, "the drawer paid that part");
    eq(
      CASH.splitExpences(cashTransactions).totalExpences,
      { EUR: 700, TRY: 0 },
      "and it is the expense of the day"
    );

    // The list carries every part of the month on the person.
    const list = await call("get", "/admin/payroll", { query: { period: "2026-11" } });
    const worker = list.body.employees.find((e) => e.id === 1);
    eq(worker.payments.map((p) => p.amount), [700], "the part is listed");
    eq(worker.paid, 700, "paid so far");
    eq(worker.net, 1770, "the month's net is untouched");
    eq(worker.remaining, 1070, "what is still owed");
    eq(worker.payment.amount, 700, "and the last payment is still named");

    // More than what is left is refused and writes nothing.
    const tooMuch = await pay({ amount: 1071 });
    eq(tooMuch.statusCode, 400, "an overpayment is refused");
    eq(tooMuch.body.error, "amount exceeds what is still to pay");
    eq(payments.filter((p) => !p.Deleted).length, 1, "no row was written");
    eq(cashTransactions.length, 1, "and no expense either");

    // Without an amount the server pays the whole rest itself.
    const rest = await pay({});
    eq(rest.statusCode, 201, "the rest is paid");
    eq(rest.body.payment.amount, 1070, "to the cent");
    eq(rest.body.remaining, 0, "and nothing is left");
    eq(cashBalances[cashKey("Varna", "EUR")], 3230, "the drawer paid the whole net");
    eq(
      CASH.splitExpences(cashTransactions).totalExpences,
      { EUR: 1770, TRY: 0 },
      "the expenses add up to the salary"
    );

    // Now nothing is owed, so nothing more may be booked.
    const third = await pay({ amount: 1 });
    eq(third.statusCode, 409, "a fully paid month refuses another payment");
    eq(third.body.error, "The salary of this month has already been paid");

    // Undoing one part leaves the other paid: the month is partial again.
    const second = payments.filter((p) => !p.Deleted)[1];
    const undone = await call(
      "delete",
      "/admin/payroll/employees/:id/payments/:paymentId",
      {
        params: { id: "1", paymentId: String(second.id) },
        body: { CreatedAt: "2026-11-26 10:00:00" },
      }
    );
    eq(undone.statusCode, 200, "one part is undone");
    eq(cashBalances[cashKey("Varna", "EUR")], 4300, "its money went back into the drawer");
    const after = await call("get", "/admin/payroll", { query: { period: "2026-11" } });
    eq(
      after.body.employees.find((e) => e.id === 1).remaining,
      1070,
      "the rest is unpaid again"
    );
  });

  await check("a salary paid from the bank account is an expense that never touches the drawer", async () => {
    resetFixtures();
    const r = await call("post", "/admin/payroll/employees/:id/payments", {
      params: { id: "1" },
      body: {
        period: "2026-11",
        branch: "Varna",
        currency: "EUR",
        method: "bank",
        date: YESTERDAY,
        time: "18:30",
      },
    });
    eq(r.statusCode, 201, "created");
    eq(r.body.payment.method, "bank", "the payment says where the money came from");
    eq(r.body.payment.amount, 1770, "the whole month");
    eq(cashBalances[cashKey("Varna", "EUR")], 5000, "the EUR drawer is untouched");
    eq(cashBalances[cashKey("Varna", "TRY")], 50000, "and so is the TRY one");
    eq(totalCashTransactions.length, 0, "no Total cash row was written");

    const expense = cashTransactions.find(
      (tx) => tx.id === r.body.payment.cashTransactionId
    );
    ok(expense, "the expense row exists");
    eq(expense.Type, "reduce", "it is a reduction");
    eq(expense.Pool, "bank", "marked as bank money");
    eq(expense.Amount, 1770, "of the whole net");
    eq(expense.Branch, "Varna");
    eq(expense.Username, "admin1");
    eq(expense.CreatedAt, PAID_AT, "booked at the moment it was given");
    eq(
      expense.Reason,
      `${PAID_LEDGER_REASON} (bank)`,
      "the reason names the month, the person and the transfer"
    );

    // THIS is the point: the expenses see money the branch spent, the drawer
    // and the Total cash ledger do not move.
    const split = CASH.splitExpences(cashTransactions);
    eq(split.totalExpences, { EUR: 1770, TRY: 0 }, "counted as an expense");
    eq(split.expences.map((row) => row.id), [expense.id], "and listed as one");

    const list = await call("get", "/admin/payroll", { query: { period: "2026-11" } });
    const worker = list.body.employees.find((e) => e.id === 1);
    eq(worker.payments[0].method, "bank", "the list says it came from the bank");
    eq(worker.paid, 1770);
    eq(worker.remaining, 0);

    // Undoing it takes the expense back but puts NO money into any drawer: that
    // money never came out of one.
    const undone = await call(
      "delete",
      "/admin/payroll/employees/:id/payments/:paymentId",
      {
        params: { id: "1", paymentId: String(r.body.payment.id) },
        body: { CreatedAt: "2026-11-26 10:00:00" },
      }
    );
    eq(undone.statusCode, 200, "undone");
    eq(expense.Deleted, 1, "its expense row is soft-deleted");
    eq(cashBalances[cashKey("Varna", "EUR")], 5000, "the drawer never changed");
    ok(
      !totalCashTransactions.some((row) =>
        String(row.Reason).startsWith("Delete of salary payment")
      ),
      "and no Total cash reversal was written"
    );
    eq(
      CASH.splitExpences(cashTransactions.filter((tx) => !tx.Deleted)).totalExpences,
      { EUR: 0, TRY: 0 },
      "it no longer counts as an expense"
    );
  });

  await check("a part can be paid from the bank and the rest from the drawer", async () => {
    resetFixtures();
    const pay = (body) =>
      call("post", "/admin/payroll/employees/:id/payments", {
        params: { id: "1" },
        body: Object.assign(
          { period: "2026-11", branch: "Varna", currency: "EUR" },
          body
        ),
      });

    const part = await pay({ method: "bank", amount: 500 });
    eq(part.statusCode, 201, "a part from the bank");
    eq(part.body.remaining, 1270, "the rest is owed");
    eq(cashBalances[cashKey("Varna", "EUR")], 5000, "no drawer moved");

    const rest = await pay({ method: "cash" });
    eq(rest.statusCode, 201, "the rest from the drawer");
    eq(rest.body.payment.amount, 1270, "the whole rest");
    eq(rest.body.remaining, 0, "nothing is left");
    eq(cashBalances[cashKey("Varna", "EUR")], 3730, "the drawer paid only its part");
    eq(
      CASH.splitExpences(cashTransactions).totalExpences,
      { EUR: 1770, TRY: 0 },
      "both parts are expenses of their days"
    );
    ok(
      totalCashTransactions.some((row) => row.Reason === PAID_LEDGER_REASON),
      "the drawer part reached the Total cash ledger"
    );
    ok(
      !totalCashTransactions.some(
        (row) => row.Reason === `${PAID_LEDGER_REASON} (bank)`
      ),
      "the bank part never did"
    );
  });

  await check("a payment from the bank is validated like any other", async () => {
    resetFixtures();
    const pay = (body) =>
      call("post", "/admin/payroll/employees/:id/payments", {
        params: { id: "1" },
        body: Object.assign(
          { period: "2026-11", branch: "Varna", currency: "EUR" },
          body
        ),
      });

    const badMethod = await pay({ method: "card" });
    eq(badMethod.statusCode, 400, "an unknown method is refused");
    eq(badMethod.body.error, "method must be 'cash', 'broker' or 'bank'");

    const zero = await pay({ amount: 0 });
    eq(zero.statusCode, 400, "a zero part is no payment");
    eq(zero.body.error, "amount must be a positive number");
    const negative = await pay({ amount: -100 });
    eq(negative.statusCode, 400, "nor is a negative one");
    const text = await pay({ amount: "a lot" });
    eq(text.statusCode, 400, "nor is something that is not a number");

    // One currency per month: the net is a single figure.
    const inEuro = await pay({ amount: 500 });
    eq(inEuro.statusCode, 201, "part of the month in euros");
    const inLira = await pay({ amount: 500, currency: "TRY" });
    eq(inLira.statusCode, 400, "the same month cannot switch currency");
    eq(inLira.body.error, "a salary month is paid in one currency");
    eq(payments.filter((p) => !p.Deleted).length, 1, "nothing was written");

    // A bank payment needs no money in the drawer.
    cashBalances[cashKey("Varna", "EUR")] = 0;
    const fromBank = await pay({ method: "bank", amount: 100 });
    eq(fromBank.statusCode, 201, "an empty drawer does not block the bank");
    eq(cashBalances[cashKey("Varna", "EUR")], 0, "the drawer stays empty");
    eq(payments.filter((p) => !p.Deleted).length, 2, "the bank part is kept");
  });

  await check("a salary paid from Cash from Brokers leaves the drawer alone and lowers the pool", async () => {
    resetFixtures();
    eq(
      await CASH.getLiveBrokerCash(fakeDb, "Varna"),
      { EUR: 4000, TRY: 40000 },
      "the branch's Cash from Brokers before the payment"
    );
    const r = await call("post", "/admin/payroll/employees/:id/payments", {
      params: { id: "1" },
      body: {
        period: "2026-11",
        branch: "Varna",
        currency: "EUR",
        method: "broker",
        date: YESTERDAY,
        time: "18:30",
      },
    });
    eq(r.statusCode, 201, "created");
    eq(r.body.payment.method, "broker", "the payment says where the money came from");
    eq(r.body.payment.amount, 1770, "the whole month");
    eq(cashBalances[cashKey("Varna", "EUR")], 5000, "the EUR office drawer is untouched");
    eq(cashBalances[cashKey("Varna", "TRY")], 50000, "and so is the TRY one");
    eq(totalCashTransactions.length, 0, "no Total cash row was written");

    const expense = cashTransactions.find(
      (tx) => tx.id === r.body.payment.cashTransactionId
    );
    ok(expense, "the expense row exists");
    eq(expense.Type, "reduce", "it is a reduction");
    eq(expense.Pool, "broker", "tagged as Cash from Brokers money");
    eq(expense.Amount, 1770, "of the whole net");
    eq(expense.Branch, "Varna");
    eq(expense.Username, "admin1");
    eq(expense.CreatedAt, PAID_AT, "booked at the moment it was given");
    eq(
      expense.Reason,
      `${PAID_LEDGER_REASON} (cash from brokers)`,
      "the reason names the month, the person and the pool"
    );

    // THIS is the point: the expenses see money the branch spent, the office
    // drawer does not move, and Cash from Brokers drops by the salary.
    const split = CASH.splitExpences(cashTransactions);
    eq(split.totalExpences, { EUR: 1770, TRY: 0 }, "counted as an expense");
    eq(split.expences.map((row) => row.id), [expense.id], "and listed as one");
    eq(
      await CASH.getLiveBrokerCash(fakeDb, "Varna"),
      { EUR: 2230, TRY: 40000 },
      "the Cash from Brokers pool paid it"
    );

    const list = await call("get", "/admin/payroll", { query: { period: "2026-11" } });
    const worker = list.body.employees.find((e) => e.id === 1);
    eq(worker.payments[0].method, "broker", "the list says it came from Cash from Brokers");
    eq(worker.paid, 1770);
    eq(worker.remaining, 0);
  });

  await check("a salary from Cash from Brokers cannot take more than the pool holds", async () => {
    resetFixtures();
    // 500 EUR of broker money: not enough for the 1770 net.
    brokerTopUps = brokerTopUps.map((row) =>
      row.Currency === "EUR" ? { ...row, Amount: 500 } : row
    );
    const r = await call("post", "/admin/payroll/employees/:id/payments", {
      params: { id: "1" },
      body: {
        period: "2026-11",
        branch: "Varna",
        currency: "EUR",
        method: "broker",
      },
    });
    eq(r.statusCode, 400, "the pool cannot fund the expense");
    eq(
      r.body.error,
      "insufficient cash from brokers for this salary payment",
      "the pool's own limit is enforced"
    );
    eq(payments.length, 0, "no payment was written");
    eq(cashTransactions.length, 0, "and no expense either");
    eq(cashBalances[cashKey("Varna", "EUR")], 5000, "the office drawer never moved");
    eq(
      await CASH.getLiveBrokerCash(fakeDb, "Varna"),
      { EUR: 500, TRY: 40000 },
      "and the pool is intact"
    );
  });

  await check("undoing a payment from Cash from Brokers puts the money back into the pool", async () => {
    resetFixtures();
    const paid = await call("post", "/admin/payroll/employees/:id/payments", {
      params: { id: "1" },
      body: {
        period: "2026-11",
        branch: "Varna",
        currency: "EUR",
        method: "broker",
      },
    });
    eq(paid.statusCode, 201, "paid from the pool");
    const undone = await call(
      "delete",
      "/admin/payroll/employees/:id/payments/:paymentId",
      {
        params: { id: "1", paymentId: String(paid.body.payment.id) },
        body: { CreatedAt: "2026-11-26 10:00:00" },
      }
    );
    eq(undone.statusCode, 200, "undone");
    const tx = cashTransactions.find(
      (t) => t.id === paid.body.payment.cashTransactionId
    );
    eq(tx.Deleted, 1, "its expense row is soft-deleted");
    eq(cashBalances[cashKey("Varna", "EUR")], 5000, "the office drawer never changed");
    ok(
      !totalCashTransactions.some((row) =>
        String(row.Reason).startsWith("Delete of salary payment")
      ),
      "and no Total cash reversal was written"
    );
    eq(
      await CASH.getLiveBrokerCash(fakeDb, "Varna"),
      { EUR: 4000, TRY: 40000 },
      "the money is back in Cash from Brokers"
    );
    eq(
      CASH.splitExpences(cashTransactions.filter((row) => !row.Deleted))
        .totalExpences,
      { EUR: 0, TRY: 0 },
      "it no longer counts as an expense"
    );
  });

  await check("a part can be paid from Cash from Brokers and the rest from the office drawer", async () => {
    resetFixtures();
    const pay = (body) =>
      call("post", "/admin/payroll/employees/:id/payments", {
        params: { id: "1" },
        body: Object.assign(
          { period: "2026-11", branch: "Varna", currency: "EUR" },
          body
        ),
      });

    const part = await pay({ method: "broker", amount: 500 });
    eq(part.statusCode, 201, "a part from Cash from Brokers");
    eq(part.body.remaining, 1270, "the rest is owed");
    eq(
      await CASH.getLiveBrokerCash(fakeDb, "Varna"),
      { EUR: 3500, TRY: 40000 },
      "the pool paid its part"
    );
    eq(cashBalances[cashKey("Varna", "EUR")], 5000, "no office drawer moved");

    const rest = await pay({ method: "cash" });
    eq(rest.statusCode, 201, "the rest from the office drawer");
    eq(rest.body.payment.amount, 1270, "the whole rest");
    eq(rest.body.remaining, 0, "nothing is left");
    eq(cashBalances[cashKey("Varna", "EUR")], 3730, "the drawer paid only its part");
    eq(
      CASH.splitExpences(cashTransactions).totalExpences,
      { EUR: 1770, TRY: 0 },
      "both parts are expenses of their days"
    );
  });

  await check("the history and the worker see the confirmed payment", async () => {
    resetFixtures();
    await call("post", "/admin/payroll/employees/:id/payments", {
      params: { id: "1" },
      body: {
        period: "2026-11",
        branch: "Varna",
        currency: "EUR",
        date: YESTERDAY,
        time: "18:30",
      },
    });
    const history = await call("get", "/admin/payroll/employees/:id/history", {
      params: { id: "1" },
    });
    const november = history.body.months.find((m) => m.period === "2026-11");
    ok(november.payment, "the month names its payment");
    eq(november.payment.amount, 1770);
    eq(november.payment.paidAt, PAID_AT);
    eq(november.payment.paidBy, "admin1");

    const own = await call("get", "/payroll/me", {
      query: { period: "2026-11" },
      user: { username: "worker1", role: 2 },
    });
    ok(own.body.employee.payment, "the worker sees the month is paid");
    eq(own.body.employee.payment.paidAt, PAID_AT, "and when");
    eq(own.body.employee.payment.amount, 1770);
    ok(
      !("paidBy" in own.body.employee.payment),
      "but not who confirmed it or from which branch"
    );
  });

  await check("the own-month route is a GET with its middlewares", () => {
    const route = routes.find((r) => r.method === "get" && r.path === "/payroll/me");
    ok(route, "GET /payroll/me is mounted");
    ok(route.handlers.length >= 3, "auth + role + handler");
  });

  await check("every payroll route sits behind the admin check", () => {
    for (const route of routes) {
      ok(route.handlers.length >= 3, `${route.method} ${route.path} has its middlewares`);
    }
    ok(
      routes.some((r) => r.method === "get" && r.path === "/admin/payroll"),
      "the payroll list is mounted"
    );
    ok(
      routes.some((r) => r.method === "put" && r.path === "/admin/users/:username/tags"),
      "the tag endpoint is mounted"
    );
    ok(
      routes.some(
        (r) =>
          r.method === "post" &&
          r.path === "/admin/payroll/employees/:id/payments"
      ),
      "confirming a salary payment is mounted"
    );
    ok(
      routes.some(
        (r) =>
          r.method === "delete" &&
          r.path === "/admin/payroll/employees/:id/payments/:paymentId"
      ),
      "and so is undoing it"
    );
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exitCode = failed === 0 ? 0 : 1;
})();

