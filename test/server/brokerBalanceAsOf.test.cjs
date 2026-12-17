"use strict";

// Node test for the brokers tab's day picker: GET /brokers?asOf=YYYY-MM-DD.
//
// The tab lists every broker with its balance, and that balance is today's
// stored figure. Picking a day asks a different question - "what did the broker
// hold when that day ended?" - so the handler walks the broker's balance ledger
// (broker_balance_movements) back to the end of the picked day:
//
//   - a broker with a stored starting balance walks FORWARD from it (the same
//     base the balance history page shows);
//   - a broker without one walks BACK from today's stored balance;
//   - a retired reduce/adjust row never moves the balance, a soft-deleted row is
//     gone from the ledger, and a movement stamped 00:00:00 belongs to the day
//     that starts - not to the day that just ended;
//   - a worker (role 2) gets no balance at all, so no figure for a past day
//     either, and an impossible day (?asOf=2026-02-31) is refused;
//   - the day that was applied comes back as `asOf`, so a client can tell "that
//     day" from "the server did not understand the parameter".
//
// The REAL server file (InsuranceServer/Requests/Brokers.js, see
// test/serverPath.cjs) is loaded in a vm with its requires stubbed, and the
// /brokers list handler is driven against an in-memory fake MySQL that
// understands only the statements that handler issues.
//
// Run with:  node test/server/brokerBalanceAsOf.test.cjs   (or: npm test)

const fs = require("fs");
const vm = require("vm");
const { serverFile } = require("../serverPath.cjs");

const BROKERS_JS = serverFile("Requests", "Brokers.js");

const flat = (s) => String(s).replace(/\s+/g, " ").trim();

function eq(actual, expected, msg) {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error(`${msg || "values differ"}: expected ${b}, got ${a}`);
}
function ok(cond, msg) {
  if (!cond) throw new Error(msg || "expected a truthy value");
}

// --- in-memory fake MySQL ----------------------------------------------------
let db;
function resetDb() {
  db = {
    brokers: [
      // Walks BACK from today's stored balance: no starting balance is set.
      { id: 1, Name: "Alpha", Code: "1,2", CashBalance: 55, ParentBrokerId: null, CutOff: 0 },
      // Walks FORWARD from its stored starting balance.
      { id: 2, Name: "Beta", Code: "B1", CashBalance: 40, ParentBrokerId: null, CutOff: 0 },
    ],
    deletedBrokers: [],
    emails: [],
    payments: [],
    movements: [],
    startingBalances: {},
    app_settings: { broker_allow_negative_balance: "1" },
    asOfSql: "",
    startingSql: "",
  };
  let id = 1;

  // One broker_balance_movements row, stamped in the client's wall clock the way
  // the real server stores it.
  const addMovement = (brokerId, amount, createdAt, extra = {}) => {
    db.movements.push({
      id: id++,
      BrokerId: brokerId,
      Amount: amount,
      Type: extra.Type || "increase",
      Reason: extra.Reason || "",
      Recipient: null,
      Author: "",
      BlancNumber: extra.BlancNumber === undefined ? null : extra.BlancNumber,
      CreatedAt: createdAt,
      Deleted: extra.Deleted ? 1 : 0,
      DeletedAt: null,
      DeletedBy: null,
      Branch: null,
      Currency: "EUR",
    });
  };

  // Alpha: today 55 = 100 - 30 - 5 - 10 (the -50 "reduce" is retired history and
  // the -40 policy row is soft-deleted, so neither is money).
  addMovement(1, 100, "2026-11-01 10:00:00");
  addMovement(1, -30, "2026-11-10 12:00:00", { Type: "policy", BlancNumber: "1001" });
  addMovement(1, -50, "2026-11-20 09:00:00", { Type: "reduce" });
  addMovement(1, -40, "2026-11-25 09:00:00", {
    Type: "policy",
    BlancNumber: "1002",
    Deleted: true,
  });
  // Exactly at the midnight that starts 01.12: it belongs to that day.
  addMovement(1, -5, "2026-12-01 00:00:00", { Type: "policy", BlancNumber: "1003" });
  addMovement(1, -10, "2026-12-02 10:00:00", { Type: "policy", BlancNumber: "1004" });

  // Beta: starts at -100, and its -20 "adjust" row is retired history too.
  db.startingBalances = { 2: -100 };
  addMovement(2, -45, "2026-10-05 10:00:00", { Type: "policy", BlancNumber: "2001" });
  addMovement(2, 200, "2026-11-15 10:00:00");
  addMovement(2, -20, "2026-11-28 10:00:00", { Type: "adjust" });
  addMovement(2, -15, "2026-12-03 10:00:00", { Type: "policy", BlancNumber: "2002" });
}
resetDb();

async function query(sql, params = []) {
  const s = flat(sql);
  const p = params || [];

  if (s.startsWith("CREATE TABLE IF NOT EXISTS broker_blanc_batches")) return [{}];
  if (s.startsWith("CREATE TABLE IF NOT EXISTS broker_balance_movements")) return [{}];
  if (s.startsWith("CREATE TABLE IF NOT EXISTS broker_starting_balances")) return [{}];

  // Blanc batches: none handed out in these fixtures.
  if (s.startsWith("SELECT b.id, b.BrokerId, b.RangeStart, b.RangeEnd")) return [[]];

  if (
    s ===
    "SELECT id, Name, Code, CashBalance, ParentBrokerId, CutOff, IsSubBroker, HidePrices FROM brokers WHERE Deleted = 0 ORDER BY id"
  ) {
    // DECIMAL columns come back as strings from mysql2, so the fake does that too
    // (a hidden balance stays null, the way the server answers a worker).
    return [
      db.brokers.map((b) => ({
        ...b,
        CashBalance: b.CashBalance === null ? null : Number(b.CashBalance).toFixed(2),
      })),
    ];
  }
  if (
    s ===
    "SELECT id, Name, Code, CashBalance, ParentBrokerId, CutOff, IsSubBroker, HidePrices, DeletedAt, DeletedBy FROM brokers WHERE Deleted = 1 ORDER BY id"
  ) {
    return [db.deletedBrokers.map((b) => ({ ...b }))];
  }

  if (s.startsWith("SELECT BrokerId, Email FROM broker_emails")) return [db.emails.slice()];

  // Billing addresses (bills + notification emails): none in these fixtures.
  if (s.includes("FROM broker_billing_emails")) return [[]];

  // attachPaymentStatus: nothing paid in the current period.
  if (s.startsWith("SELECT BrokerId, COALESCE(SUM(Amount), 0) AS since")) return [[]];

  // attachLastPayments: nobody paid in these fixtures.
  if (
    s.startsWith("SELECT p.BrokerId, p.Amount, p.Currency, p.CreatedAt FROM broker_payments p")
  ) {
    return [[]];
  }

  // THE STATEMENT UNDER TEST - the two sums around the end of the picked day.
  // The fake reads its own placeholders back out: two bounds in the CASE, the
  // broker ids of the IN list and the retired types.
  if (s.startsWith("SELECT BrokerId, COALESCE(SUM(CASE WHEN CreatedAt < ?")) {
    ok(/Deleted = 0/.test(s), "a soft-deleted movement must not move the balance");
    ok(
      /Type NOT IN \(\?, \?\)/.test(s),
      "retired reduce/adjust rows are left out of the sums"
    );
    db.asOfSql = s;
    const idCount = p.length - 4;
    ok(idCount > 0, "the query is scoped to the listed brokers");
    const endOfDay = String(p[0]);
    const ids = p.slice(2, 2 + idCount).map(Number);
    const retired = new Set(p.slice(2 + idCount).map(String));

    const sums = new Map();
    for (const m of db.movements) {
      if (Number(m.Deleted) === 1) continue;
      if (!ids.includes(Number(m.BrokerId))) continue;
      if (retired.has(String(m.Type))) continue;
      const entry = sums.get(Number(m.BrokerId)) || {
        BeforeAmount: 0,
        AfterAmount: 0,
      };
      if (m.CreatedAt < endOfDay) entry.BeforeAmount += Number(m.Amount);
      else entry.AfterAmount += Number(m.Amount);
      sums.set(Number(m.BrokerId), entry);
    }
    return [
      [...sums.entries()].map(([brokerId, v]) => ({
        BrokerId: brokerId,
        BeforeAmount: v.BeforeAmount.toFixed(2),
        AfterAmount: v.AfterAmount.toFixed(2),
      })),
    ];
  }

  if (s.startsWith("SELECT BrokerId, Amount FROM broker_starting_balances")) {
    ok(/BrokerId IN \(/.test(s), "only the listed brokers are read");
    db.startingSql = s;
    const wanted = p.map(Number);
    return [
      Object.entries(db.startingBalances)
        .filter(([brokerId]) => wanted.includes(Number(brokerId)))
        .map(([brokerId, amount]) => ({
          BrokerId: Number(brokerId),
          Amount: Number(amount).toFixed(2),
        })),
    ];
  }

  if (s.startsWith("SELECT value FROM app_settings WHERE name = ?")) {
    const v = db.app_settings[p[0]];
    return [v === undefined ? [] : [{ value: v }]];
  }

  throw new Error("unexpected SQL in broker fake: " + s);
}

const fakeDb = { query, withTransaction: async (fn) => fn(fakeDb) };


// Faithful copies of CurrentCash.js's exported helpers, which Brokers.js needs
// for stamping and comparing movements in the client's local time.
function parseClientDateTime(value) {
  if (typeof value !== "string") return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})$/.exec(value.trim());
  if (!m) return null;
  return `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}:${m[6]}`;
}
function clientLocalDateTime(offsetMinutes) {
  const local = new Date(Date.now() + (Number(offsetMinutes) || 0) * 60000);
  const p = (n) => String(n).padStart(2, "0");
  return (
    `${local.getFullYear()}-${p(local.getMonth() + 1)}-${p(local.getDate())} ` +
    `${p(local.getHours())}:${p(local.getMinutes())}:${p(local.getSeconds())}`
  );
}

// --- load the real router ----------------------------------------------------
const routes = [];
const recorder = (method) => (routePath, ...handlers) =>
  routes.push({ method, path: routePath, handlers });
const fakeRouter = {
  get: recorder("get"),
  post: recorder("post"),
  put: recorder("put"),
  patch: recorder("patch"),
  delete: recorder("delete"),
  use: () => {},
};

const STUBS = {
  "../db/legacy-upgrades.js": require("../serverStubs.cjs").legacyUpgradesStub(),
  // The server file is loaded for real; the modules it loads at start-up that
  // this test does not exercise get the shared harmless stub (test/serverStubs.cjs).
  "../db/brokerBillingEmails.js": require("../serverStubs.cjs").brokerBillingEmailsStub(),
  express: { Router: () => fakeRouter },
  "./Auth.js": {
    requireAuth: () => (req, res, next) => next(),
    requireRole: () => (req, res, next) => next(),
  },
  "../db/BrokerInfo.js": {
    Pricing: {},
    seedBrokerTariffsIfMissing: async () => 0,
  },
  "./CurrentCash.js": {
    toDecimal: (v) => (Number.isFinite(Number(v)) ? Number(v) : null),
    normalizeCurrency: (c) =>
      String(c || "").toUpperCase() === "TRY" ? "TRY" : "EUR",
    normalizeBranch: (b) => String(b || ""),
    clientLocalDateTime,
    parseClientDateTime,
    resolvePickedTime: () => ({ time: "" }),
  },
  "./PaymentSchedule.js": {
    getSchedule: () => ({ periodStart: "2026-11-01", days: 14 }),
  },
  "../db/brokerPayments.js": {
    ensureBrokerPaymentsTable: async () => {},
    sumBrokerPayments: async () => 0,
    recordBrokerPayment: async () => ({ id: null, amount: 0 }),
    syncBrokerPaymentFromMovement: async () => {},
  },
};

const mod = { exports: {} };
const CTX = { console, module: mod, exports: mod.exports, Buffer, process };
CTX.require = (id) => {
  if (!Object.prototype.hasOwnProperty.call(STUBS, id)) {
    throw new Error("unexpected require in Brokers.js: " + id);
  }
  return STUBS[id];
};
vm.createContext(CTX);
vm.runInContext(fs.readFileSync(BROKERS_JS, "utf8"), CTX, {
  filename: "Requests/Brokers.js",
});
const M = mod.exports;
if (typeof M.createBrokerRouter !== "function") {
  console.error("createBrokerRouter is not exported - server file changed?");
  process.exit(1);
}
M.createBrokerRouter(fakeDb);


function routeHandlers(method, p) {
  const r = routes.find((x) => x.method === method && x.path === p);
  if (!r) throw new Error(`route ${method.toUpperCase()} ${p} not registered`);
  return r.handlers;
}

// Objects built inside the vm come from another realm, so responses are
// round-tripped through JSON before comparing.
const plain = (v) => (v === undefined ? v : JSON.parse(JSON.stringify(v)));

async function call(method, p, { params = {}, body = {}, query: q = {}, user } = {}) {
  const out = { status: 200, body: null };
  const res = {
    status(c) {
      out.status = c;
      return res;
    },
    json(b) {
      out.body = plain(b);
      return res;
    },
    send(b) {
      out.body = b;
      return res;
    },
    setHeader() {},
  };
  const req = {
    params,
    body,
    query: q,
    user: user || { username: "admin1", role: 1 },
  };
  // Run the middleware chain in order, the way Express would: requireBrokerView
  // sets req.brokerScope from the user, and the handler reads it.
  for (const handler of routeHandlers(method, p)) {
    let calledNext = false;
    const next = () => {
      calledNext = true;
    };
    await handler(req, res, next);
    if (!calledNext) break;
  }
  return out;
}

let passed = 0;
let failed = 0;
async function check(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`ok   ${name}`);
  } catch (err) {
    failed++;
    console.log(`FAIL ${name}`);
    console.log(String((err && err.stack) || err));
  }
}

const brokerByName = (body, name) => (body.brokers || []).find((b) => b.Name === name);


(async () => {
  await check("without ?asOf nothing changes: no as-of figure at all", async () => {
    const r = await call("get", "/brokers");
    eq(r.status, 200, "status");
    eq(r.body.asOf, null, "the applied day is null");
    for (const b of r.body.brokers) {
      ok(!("CashBalanceAt" in b), `${b.Name} carries no as-of figure`);
    }
    eq(Number(brokerByName(r.body, "Alpha").CashBalance), 55, "today's stored balance");
  });

  await check("a broker without a starting balance walks back from today", async () => {
    const r = await call("get", "/brokers", { query: { asOf: "2026-11-30" } });
    eq(r.status, 200, "status");
    eq(r.body.asOf, "2026-11-30", "the day is echoed back");
    // 55 today + the 5 and 10 charged on 01.12 and 02.12 = 70 when 30.11 ended.
    eq(brokerByName(r.body, "Alpha").CashBalanceAt, 70, "balance at the end of 30.11");
  });

  await check("an earlier day is walked further back", async () => {
    const r = await call("get", "/brokers", { query: { asOf: "2026-11-09" } });
    // Only the 100 top-up had happened: the 30, 5 and 10 come later.
    eq(brokerByName(r.body, "Alpha").CashBalanceAt, 100, "before everything but the top-up");
  });

  await check("a movement stamped at midnight belongs to the day it starts", async () => {
    const r = await call("get", "/brokers", { query: { asOf: "2026-11-30" } });
    // The -5 of 01.12 00:00:00 is NOT part of 30.11; if it were, the figure
    // would be 65 instead of 70.
    eq(brokerByName(r.body, "Alpha").CashBalanceAt, 70, "the next day's first second");
    const later = await call("get", "/brokers", { query: { asOf: "2026-12-01" } });
    eq(brokerByName(later.body, "Alpha").CashBalanceAt, 65, "and it is money on 01.12");
  });

  await check("retired rows and soft-deleted movements never move the figure", async () => {
    // 20.11 holds the retired -50 "reduce" and 25.11 the soft-deleted -40 policy.
    for (const day of ["2026-11-20", "2026-11-25"]) {
      const r = await call("get", "/brokers", { query: { asOf: day } });
      eq(brokerByName(r.body, "Alpha").CashBalanceAt, 70, `nothing moves on ${day}`);
    }
    ok(/Type NOT IN \(\?, \?\)/.test(db.asOfSql), "the sums skip the retired types");
    ok(/Deleted = 0/.test(db.asOfSql), "and the soft-deleted rows");
  });

  await check("a broker with a starting balance walks forward from it", async () => {
    const first = await call("get", "/brokers", { query: { asOf: "2026-11-01" } });
    // -100 to start, and the -45 policy of 05.10 is the only movement by then.
    eq(brokerByName(first.body, "Beta").CashBalanceAt, -145, "before the top-up");
    const later = await call("get", "/brokers", { query: { asOf: "2026-11-30" } });
    // -100 - 45 + 200 = 55; the -20 "adjust" is retired history and the -15
    // policy of 03.12 has not happened yet.
    eq(brokerByName(later.body, "Beta").CashBalanceAt, 55, "after the top-up");
    const last = await call("get", "/brokers", { query: { asOf: "2026-12-31" } });
    eq(brokerByName(last.body, "Beta").CashBalanceAt, 40, "the 15 is charged too");
  });

  await check("the stored starting balance is read for the listed brokers", async () => {
    await call("get", "/brokers", { query: { asOf: "2026-11-30" } });
    ok(db.startingSql.includes("broker_starting_balances"), "the base table is read");
    ok(/BrokerId IN \(/.test(db.startingSql), "scoped to the rows on the page");
  });

  await check("a worker gets no money, past or present", async () => {
    const r = await call("get", "/brokers", {
      query: { asOf: "2026-11-30" },
      user: { username: "worker1", role: 2 },
    });
    eq(r.status, 200, "status");
    eq(r.body.asOf, "2026-11-30", "the day is still acknowledged");
    for (const b of r.body.brokers) {
      eq(b.CashBalance, null, `${b.Name} keeps today's balance hidden`);
      eq(b.CashBalanceAt, null, `${b.Name} gets no as-of figure either`);
    }
  });

  await check("a broker without a balance gets no figure (it is not 0.00)", async () => {
    db.brokers[0].CashBalance = null; // e.g. pricing hidden by the server
    const r = await call("get", "/brokers", { query: { asOf: "2026-11-30" } });
    eq(brokerByName(r.body, "Alpha").CashBalanceAt, null, "a dash, not a zero");
    resetDb();
  });

  await check("an impossible day is refused", async () => {
    for (const day of ["2026-02-31", "30-11-2026", "2026-13-01", "yesterday"]) {
      const r = await call("get", "/brokers", { query: { asOf: day } });
      eq(r.status, 400, `status for ${day}`);
      eq(r.body.error, "asOf must be YYYY-MM-DD", `error for ${day}`);
    }
  });

  await check("the soft-deleted brokers keep today's balance", async () => {
    db.deletedBrokers = [
      { id: 9, Name: "Old", Code: "9", CashBalance: 12.5, ParentBrokerId: null, CutOff: 0 },
    ];
    const r = await call("get", "/brokers", {
      query: { asOf: "2026-11-30", includeDeleted: "1" },
    });
    eq(r.body.deleted.length, 1, "the deleted broker is listed");
    eq(r.body.deleted[0].CashBalance, 12.5, "its stored balance is untouched");
    ok(!("CashBalanceAt" in r.body.deleted[0]), "the Restore panel has no as-of column");
    resetDb();
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();

