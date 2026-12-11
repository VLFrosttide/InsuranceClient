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
//   * an outside employee (no account) can be added and removed, a worker cannot;
//   * a mistake must be a positive amount on a real day, and it lands in the
//     month of that day;
//   * only the pre-made tags are accepted, and a tag is what hides a test account
//     from the payroll.
//
// Run with:  node test/server/payroll.test.cjs   (or: npm test)

const fs = require("fs");
const vm = require("vm");
const { serverFile } = require("../serverPath.cjs");

const PAYROLL_JS = serverFile("Requests", "Payroll.js");
const TAGS_JS = serverFile("Requests", "AccountTags.js");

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
let queries = [];
let nextEmployeeId = 10;
let nextMistakeId = 100;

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
  nextEmployeeId = 10;
  nextMistakeId = 100;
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
const { payrollPeriodKey, payrollPeriodRange } = mod.exports;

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
// the day the tests happen to run.
const today = new Date();
const todayIso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
const CURRENT = payrollPeriodKey(todayIso);
const PREVIOUS = (() => {
  const [y, m] = CURRENT.split("-").map(Number);
  const stamp = new Date(Date.UTC(y, m - 2, 1));
  return `${stamp.getUTCFullYear()}-${String(stamp.getUTCMonth() + 1).padStart(2, "0")}`;
})();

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

  await check("the base salary is saved and frozen into the open month", async () => {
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
    ok(snapshot, "the current month gets a snapshot");
    eq(snapshot.BaseSalary, 2200, "with the new figure");
    // The month that is over keeps its own figure.
    periods.push({ EmployeeId: 1, Period: PREVIOUS, BaseSalary: 1900 });
    const asked = await call("get", "/admin/payroll", { query: { period: PREVIOUS } });
    eq(
      asked.body.employees.find((e) => e.name === "worker1").base,
      1900,
      "the earlier month keeps 1900"
    );
    const now = await call("get", "/admin/payroll", { query: { period: CURRENT } });
    eq(
      now.body.employees.find((e) => e.name === "worker1").base,
      2200,
      "the open month follows the raise"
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
    // A month that is over, with a mistake of its own. It must not be the month
    // the fixtures use ("2026-11"): between the 1st and the end of December that
    // IS the previous month, and the two would merge into one block.
    const OLDER = PREVIOUS === "2026-11" ? "2026-10" : PREVIOUS;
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
    eq(months[0].period, CURRENT, "the open month comes first");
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

  await check("an outside employee can be removed, a worker cannot", async () => {
    resetFixtures();
    const worker = await call("delete", "/admin/payroll/employees/:id", {
      params: { id: "1" },
    });
    eq(worker.statusCode, 409, "a worker's payroll follows the account");
    const removed = await call("delete", "/admin/payroll/employees/:id", {
      params: { id: "2" },
    });
    eq(removed.statusCode, 200, "removed");
    eq(payroll.find((r) => r.id === 2).Deleted, 1, "the row is tagged, not removed");
    const list = await call("get", "/admin/payroll", { query: { period: "2026-11" } });
    eq(
      list.body.employees.map((e) => e.name),
      ["worker1"],
      "and it is gone from the payroll"
    );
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

  await check("the worker's month defaults to the one running now", async () => {
    resetFixtures();
    payroll[0].BaseSalary = 2100;
    const own = await call("get", "/payroll/me", {
      user: { username: "worker1", role: 2 },
    });
    eq(own.body.currentPeriod, CURRENT, "the server's own month");
    eq(own.body.period, CURRENT, "which is what is shown");
    eq(own.body.employee.base, 2100, "the live base salary of an open month");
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
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exitCode = failed === 0 ? 0 : 1;
})();

