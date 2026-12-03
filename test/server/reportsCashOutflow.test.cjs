"use strict";

// Node test for GET /reports/cash-outflow — the expenses and hand-overs of a
// period, which the admin Profits tab reads next to the profit figures.
//
// The report must answer, for one inclusive day range:
//   - the branch EXPENSES: the manual reductions of the drawer only. The
//     refunds/corrections the insurances routes write ("Annul <blanc>",
//     "Delete <blanc>", ...) are policy movements, not spends, and a
//     hand-over is a ledger type of its own, so neither is an expense;
//   - the CASH HAND-OVERS of the period: how much was handed to a person from
//     the drawer or from Cash from Brokers, how much came back (in the period),
//     how much is still out (every return ever recorded is subtracted, so money
//     returned later is not counted twice) and how much was undone by deleting
//     the hand-over;
//   - the BROKER-BALANCE hand-overs of the period apart: that money was paid by
//     a broker to the owner, it never left a branch drawer.
//
// It loads the REAL server files (InsuranceServer/Requests/Reports.js and the
// splitExpences/normalize helpers of CurrentCash.js, see test/serverPath.cjs) in
// a vm against an in-memory fake MySQL, so the assertions are about what the
// deployed code actually returns.
//
// Run with:  node test/server/reportsCashOutflow.test.cjs   (or: npm test)

const fs = require("fs");
const vm = require("vm");

const { serverFile } = require("../serverPath.cjs");

let passed = 0;
let failed = 0;
function check(name, fn) {
  try {
    fn();
    passed++;
    console.log("  PASS  " + name);
  } catch (err) {
    failed++;
    console.log("  FAIL  " + name + "  -> " + (err && err.message ? err.message : err));
  }
}
async function checkAsync(name, fn) {
  try {
    await fn();
    passed++;
    console.log("  PASS  " + name);
  } catch (err) {
    failed++;
    console.log("  FAIL  " + name + "  -> " + (err && err.message ? err.message : err));
  }
}
function eq(actual, expected, msg) {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) {
    throw new Error((msg || "values differ") + ` (got ${a}, want ${b})`);
  }
}
function ok(value, msg) {
  if (!value) throw new Error(msg || "expected a truthy value");
}

// --- the real CurrentCash.js helpers, loaded on their own --------------------
function loadCurrentCash() {
  const mod = { exports: {} };
  const CTX = { console, module: mod, exports: mod.exports, Buffer, process };
  const stubs = {
    express: { Router: () => ({}) },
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
  vm.runInContext(
    fs.readFileSync(serverFile("Requests", "CurrentCash.js"), "utf8"),
    CTX,
    { filename: "CurrentCash.js" }
  );
  return mod.exports;
}

// --- the real Reports.js, with the router captured ---------------------------
const AUTH_STUB = {
  requireAuth: () => "auth",
  requireRole: (...roles) => {
    const gate = () => "role-gate";
    gate.roles = roles;
    return gate;
  },
};
// The other routes of Reports.js only use this to recognise the crossings; the
// cash outflow report never calls it.
const TIER_STUB = { brokerNameMatches: () => false };

function loadReports(cashModule, DBConnection) {
  const mod = { exports: {} };
  const CTX = { console, module: mod, exports: mod.exports, Buffer, process };
  const routes = new Map();
  const router = {
    get: (path, ...handlers) => routes.set(path, handlers),
    post: () => {},
    put: () => {},
    patch: () => {},
    delete: () => {},
    use: () => {},
  };
  const stubs = {
    express: { Router: () => router },
    "./Auth.js": AUTH_STUB,
    "./TierEndpoints.js": TIER_STUB,
    "./CurrentCash.js": cashModule,
  };
  CTX.require = (id) => {
    if (!Object.prototype.hasOwnProperty.call(stubs, id)) {
      throw new Error("unexpected require in Reports.js: " + id);
    }
    return stubs[id];
  };
  vm.createContext(CTX);
  vm.runInContext(
    fs.readFileSync(serverFile("Requests", "Reports.js"), "utf8"),
    CTX,
    { filename: "Reports.js" }
  );
  mod.exports.createReportsRouter(DBConnection);
  return { exports: mod.exports, routes };
}

const CC = loadCurrentCash();
// The route is built once, with the connection the app would hand it. Each test
// then points that connection at its own fixture, so the real handler runs
// against exactly the rows the case describes.
let activeDb = { query: async () => [[], []] };
const DB_PROXY = {
  query: (sql, params) => activeDb.query(sql, params),
};
const REPORTS = loadReports(CC, DB_PROXY);

// --- the fake connection -----------------------------------------------------
// The report makes four reads; each is answered from the fixture that belongs
// to its table, so the queries only have to be right about what they ask.
function makeDb(fixture = {}) {
  const calls = [];
  return {
    calls,
    async query(sql, params) {
      calls.push({ sql, params });
      if (sql.includes("FROM cash_transactions h")) return [fixture.handovers || [], []];
      if (sql.includes("FROM cash_handover_returns")) return [fixture.returns || [], []];
      if (sql.includes("FROM broker_balance_movements")) return [fixture.broker || [], []];
      if (sql.includes("FROM cash_transactions")) return [fixture.drawer || [], []];
      return [[], []];
    },
  };
}

const money = (eur, tryAmount) => ({ EUR: eur, TRY: tryAmount });

// One period: two expenses, policy refunds that are not expenses, four cash
// hand-overs (one partly, one fully back, one undone) and two broker ones.
const FIXTURE = {
  drawer: [
    { Branch: "Офис Харманли", Type: "reduce", Amount: "50.00", Currency: "EUR", Reason: "Rent" },
    { Branch: "Офис Харманли", Type: "reduce", Amount: "20.00", Currency: "TRY", Reason: "Supplies" },
    // Written by the insurances routes: a refund, never a spend.
    { Branch: "Капитан Андреево", Type: "reduce", Amount: "10.00", Currency: "EUR", Reason: "Annul 12345" },
    { Branch: "Капитан Андреево", Type: "reduce", Amount: "7.00", Currency: "EUR", Reason: "Edit 777" },
    // Money in, never an expense.
    { Branch: "Офис Харманли", Type: "increase", Amount: "100.00", Currency: "EUR", Reason: "Change" },
    // A hand-over is its own type and is read by the hand-over query.
    { Branch: "Офис Харманли", Type: "handover", Amount: "100.00", Currency: "EUR", Reason: "Runner" },
  ],
  returns: [
    { Branch: "Офис Харманли", Currency: "EUR", Destination: "drawer", Amount: "40.00" },
    { Branch: "Офис Харманли", Currency: "EUR", Destination: "bank", Amount: "15.00" },
  ],
  handovers: [
    // Partly back: 60 EUR is still with the runner.
    { Branch: "Офис Харманли", Currency: "EUR", Amount: "100.00", Pool: "drawer", Deleted: 0, Returned: "40.00" },
    // Taken from Cash from Brokers and fully back.
    { Branch: "Капитан Андреево", Currency: "TRY", Amount: "200.00", Pool: "broker", Deleted: 0, Returned: "200.00" },
    // Handed over and fully back.
    { Branch: "Офис Харманли", Currency: "EUR", Amount: "50.00", Pool: "drawer", Deleted: 0, Returned: "50.00" },
    // Deleted instead of returned: undone, not outstanding.
    { Branch: "Офис Харманли", Currency: "EUR", Amount: "30.00", Pool: "drawer", Deleted: 1, Returned: "0.00" },
  ],
  broker: [
    { Currency: "EUR", Amount: "300.00", Deleted: 0 },
    { Currency: "TRY", Amount: "100.00", Deleted: 1 },
  ],
};

function callRoute(db, query) {
  const handlers = REPORTS.routes.get("/reports/cash-outflow");
  ok(handlers, "GET /reports/cash-outflow is registered");
  activeDb = db;
  const res = {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
  return Promise.resolve(handlers[handlers.length - 1]({ query }, res)).then(
    () => res
  );
}

(async () => {
  console.log("Reports — cash outflow (expenses and hand-overs of a period)");

  check("the route is auth + admin gate + handler", () => {
    const handlers = REPORTS.routes.get("/reports/cash-outflow");
    eq(handlers.length, 3, "three handlers");
    eq(handlers[1].roles, [1], "admins only");
  });

  await checkAsync("a missing or reversed range is refused before any query", async () => {
    for (const query of [
      {},
      { from: "2026-11-01" },
      { from: "2026-11-31", to: "2026-11-30" },
      { from: "01-11-2026", to: "2026-11-30" },
    ]) {
      const db = makeDb(FIXTURE);
      const res = await callRoute(db, query);
      eq(res.statusCode, 400, JSON.stringify(query));
      ok(res.body && res.body.error, "the reason is sent back");
      eq(db.calls.length, 0, "nothing is read");
    }
  });

  await checkAsync("the range is read once, with the last day included", async () => {
    const db = makeDb(FIXTURE);
    await callRoute(db, { from: "2026-11-01", to: "2026-11-30" });
    eq(db.calls.length, 4, "drawer, returns, hand-overs and broker hand-overs");
    for (const call of db.calls) {
      eq(call.params, ["2026-11-01 00:00:00", "2026-12-01 00:00:00"], call.sql);
    }
    const drawer = db.calls.find((call) =>
      /FROM cash_transactions\s+WHERE/.test(call.sql)
    );
    ok(drawer, "the drawer's rows are read");
    ok(drawer.sql.includes("Deleted = 0"), "a deleted ledger row never counts");
  });

  await checkAsync("only the manual reductions are expenses", async () => {
    const res = await callRoute(makeDb(FIXTURE), {
      from: "2026-11-01",
      to: "2026-11-30",
    });
    const expenses = res.body.expenses;
    eq(expenses.count, 2, "rent and supplies");
    eq(expenses.counts, { EUR: 1, TRY: 1 }, "one row per currency");
    eq(expenses.total, money(50, 20), "per currency, cents exact");
  });

  await checkAsync("hand-overs are counted apart from the expenses", async () => {
    const res = await callRoute(makeDb(FIXTURE), {
      from: "2026-11-01",
      to: "2026-11-30",
    });
    const h = res.body.handovers;
    eq(h.count, 3, "the live hand-overs of the period, not the undone one");
    eq(h.counts, { EUR: 2, TRY: 1 }, "per currency");
    eq(h.handedOver, money(150, 200), "both pools together");
    eq(h.handedOverDrawer, money(150, 0), "taken from the drawer");
    eq(h.handedOverBrokerCash, money(0, 200), "taken from Cash from Brokers");
  });

  await checkAsync("the returns of the period are split by destination", async () => {
    const res = await callRoute(makeDb(FIXTURE), {
      from: "2026-11-01",
      to: "2026-11-30",
    });
    const h = res.body.handovers;
    eq(h.returned, money(55, 0), "drawer + bank returns");
    eq(h.returnedCounts, { EUR: 2, TRY: 0 }, "two return rows");
    eq(h.returnedToDrawer, money(40, 0), "back into the drawer");
    eq(h.returnedToBank, money(15, 0), "and part straight to the bank");
  });

  await checkAsync("what is still handed over subtracts every return", async () => {
    const res = await callRoute(makeDb(FIXTURE), {
      from: "2026-11-01",
      to: "2026-11-30",
    });
    eq(
      res.body.handovers.outstanding,
      money(60, 0),
      "100 - 40 still with the runner; the fully returned one is 0"
    );
    eq(
      res.body.handovers.undone,
      money(30, 0),
      "a deleted hand-over is undone, not outstanding"
    );
    eq(res.body.handovers.undoneCounts, { EUR: 1, TRY: 0 });
  });

  await checkAsync("the broker hand-overs are reported apart", async () => {
    const res = await callRoute(makeDb(FIXTURE), {
      from: "2026-11-01",
      to: "2026-11-30",
    });
    const b = res.body.brokerHandovers;
    eq(b.count, 1, "the live one");
    eq(b.handedOver, money(300, 0), "money a broker paid to the owner");
    eq(b.undone, money(0, 100), "the deleted one is undone");
    // They carry no branch, so the drawer's table is not inflated by them.
    eq(res.body.byBranch.length, 2, "two branches had money moving");
  });

  await checkAsync("the by-branch table merges expenses and hand-overs", async () => {
    const res = await callRoute(makeDb(FIXTURE), {
      from: "2026-11-01",
      to: "2026-11-30",
    });
    const rows = res.body.byBranch;
    ok(
      rows.every((row, i) => i === 0 || String(rows[i - 1].branch) <= String(row.branch)),
      "sorted by branch"
    );
    const office = rows.find((row) => row.branch === "Офис Харманли");
    eq(office.expenses, money(50, 20), "its own expenses");
    eq(office.handedOver, money(150, 0), "the money it handed over");
    eq(office.returned, money(55, 0), "and the money that came back to it");
    eq(office.outstanding, money(60, 0), "what is still out");
    const crossing = rows.find((row) => row.branch === "Капитан Андреево");
    eq(crossing.expenses, money(0, 0), "the refund is not an expense");
    eq(crossing.handedOver, money(0, 200), "its broker-pool hand-over");
    eq(crossing.outstanding, money(0, 0), "already fully back");
  });

  await checkAsync("the period is reported as days, and an empty period is zeros", async () => {
    const full = await callRoute(makeDb(FIXTURE), {
      from: "2026-11-01",
      to: "2026-11-30",
    });
    eq(full.body.days, 30, "a whole month");
    eq(full.body.from, "2026-11-01");
    eq(full.body.to, "2026-11-30");
    eq(full.body.currencies, ["EUR", "TRY"]);

    const empty = await callRoute(makeDb({}), {
      from: "2026-11-01",
      to: "2026-11-01",
    });
    eq(empty.statusCode, 200, "an empty period is not an error");
    eq(empty.body.expenses.total, money(0, 0));
    eq(empty.body.handovers.handedOver, money(0, 0));
    eq(empty.body.byBranch, [], "no branch row for nothing");
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
