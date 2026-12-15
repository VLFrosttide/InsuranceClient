"use strict";

// Node test for GET /reports/bill-payments — the cash inflow of the billing
// periods that overlap the requested range, which the admin Profits tab reads
// next to the profit of the selected period.
//
// A payment carries the billing period it was made for (db/brokerPayments.js):
// a bill payment the bill's own period, a manual payment the period of its day.
// The report groups them per period, per payment type and per currency, and a
// period counts when it overlaps [from, to] (picking 1..14 Dec shows that bill's
// payments, picking the whole month shows both periods of it).
//
// Loads the REAL InsuranceServer/Requests/Reports.js (see test/serverPath.cjs)
// in a vm against an in-memory fake MySQL.
//
// Run with:  node test/server/reportsBillPayments.test.cjs   (or: npm test)

const fs = require("fs");
const vm = require("vm");

const { serverFile } = require("../serverPath.cjs");

let passed = 0;
let failed = 0;
async function check(name, fn) {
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

const AUTH_STUB = {
  requireAuth: () => "auth",
  requireRole: (...roles) => {
    const gate = () => "role-gate";
    gate.roles = roles;
    return gate;
  },
};
const TIER_STUB = { brokerNameMatches: () => false };
// The report only needs the helpers the router imports at load time.
const CASH_STUB = {
  splitExpences: () => ({ expences: [] }),
  normalizeCurrency: (v) => {
    const s = String(v || "").trim().toUpperCase();
    return ["EUR", "TRY"].includes(s) ? s : "EUR";
  },
  normalizeHandoverPool: (v) => (String(v).trim() === "broker" ? "broker" : "drawer"),
  roundMoney: (v) => Math.round((Number(v) || 0) * 100) / 100,
};

let activeDb = { query: async () => [[]] };
const DB_PROXY = { query: (sql, params) => activeDb.query(sql, params) };

function loadReports() {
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
    "./CurrentCash.js": CASH_STUB,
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
  mod.exports.createReportsRouter(DB_PROXY);
  return { exports: mod.exports, routes };
}

const REPORTS = loadReports();

function makeDb(rows = []) {
  const calls = [];
  return {
    calls,
    async query(sql, params) {
      calls.push({ sql, params });
      if (sql.includes("FROM broker_payments")) return [rows];
      return [[], []];
    },
  };
}

async function callRoute(db, query) {
  const handlers = REPORTS.routes.get("/reports/bill-payments");
  ok(handlers, "GET /reports/bill-payments is registered");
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
  await handlers[handlers.length - 1]({ query }, res);
  return res;
}

const ROWS = [
  // 1..14 Dec bill: 600 EUR cash, 200 EUR handover.
  { periodStart: "2026-12-01", periodEnd: "2026-12-14", type: "increase", currency: "EUR", amount: "600.00", count: 3 },
  { periodStart: "2026-12-01", periodEnd: "2026-12-14", type: "handover", currency: "EUR", amount: "200.00", count: 1 },
  // 15..31 Dec bill: 500 EUR and 1000 TRY.
  { periodStart: "2026-12-15", periodEnd: "2026-12-31", type: "increase", currency: "EUR", amount: "500.00", count: 2 },
  { periodStart: "2026-12-15", periodEnd: "2026-12-31", type: "increase", currency: "TRY", amount: "1000.00", count: 1 },
];

(async () => {
  console.log("Reports — bill payments (cash inflow tied to the billing period)");

  await check("the route is auth + admin gate + handler", () => {
    const handlers = REPORTS.routes.get("/reports/bill-payments");
    eq(handlers.length, 3, "three handlers");
    eq(handlers[1].roles, [1], "admins only");
  });

  await check("a missing or reversed range is refused before any query", async () => {
    for (const query of [{}, { from: "2026-12-01" }, { from: "2026-12-15", to: "2026-12-01" }]) {
      const db = makeDb(ROWS);
      const res = await callRoute(db, query);
      eq(res.statusCode, 400, JSON.stringify(query));
      ok(res.body && res.body.error, "the reason is sent back");
      eq(db.calls.length, 0, "nothing is read");
    }
  });

  await check("the query selects live bill payments whose period overlaps the range", async () => {
    const db = makeDb(ROWS);
    await callRoute(db, { from: "2026-12-01", to: "2026-12-14" });
    eq(db.calls.length, 1, "one read");
    const call = db.calls[0];
    ok(call.sql.includes("FROM broker_payments"), "reads broker_payments");
    ok(call.sql.includes("Deleted = 0"), "a deleted payment never counts");
    ok(call.sql.includes("Type IN ('increase', 'handover')"), "only money the broker paid");
    ok(call.sql.includes("BillingPeriodStart <= ? AND BillingPeriodEnd >= ?"), "overlap");
    eq(call.params, ["2026-12-14", "2026-12-01"], "to, from - an inclusive overlap");
  });

  await check("the totals, types and the periods of the range are summed per currency", async () => {
    const res = await callRoute(makeDb(ROWS), { from: "2026-12-01", to: "2026-12-31" });
    eq(res.statusCode, 200, "ok");
    eq(res.body.total, { EUR: 1300, TRY: 1000 }, "all money in");
    eq(res.body.count, 7, "3 + 1 + 2 + 1 payments");
    eq(res.body.counts, { EUR: 6, TRY: 1 }, "per currency");
    eq(res.body.byType.increase, { EUR: 1100, TRY: 1000 }, "branch cash");
    eq(res.body.byType.handover, { EUR: 200, TRY: 0 }, "handovers apart");
    eq(res.body.periods.length, 2, "two billing periods");
    eq(
      res.body.periods.map((p) => [p.periodStart, p.periodEnd]),
      [
        ["2026-12-01", "2026-12-14"],
        ["2026-12-15", "2026-12-31"],
      ],
      "ordered by period"
    );
    const first = res.body.periods[0];
    eq(first.total, { EUR: 800, TRY: 0 }, "period 1 total");
    eq(first.byType.increase, { EUR: 600, TRY: 0 }, "period 1 cash");
    eq(first.byType.handover, { EUR: 200, TRY: 0 }, "period 1 handover");
    eq(first.count, 4, "period 1 payments");
  });

  await check("an empty range is zeros, not an error", async () => {
    const res = await callRoute(makeDb([]), { from: "2026-12-01", to: "2026-12-14" });
    eq(res.statusCode, 200, "ok");
    eq(res.body.total, { EUR: 0, TRY: 0 }, "no money");
    eq(res.body.periods, [], "no period rows");
    eq(res.body.from, "2026-12-01", "echoed range");
    eq(res.body.to, "2026-12-14", "echoed range");
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
