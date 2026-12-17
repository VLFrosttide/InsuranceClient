"use strict";

// Node test for broker BLANC BATCHES.
//
// Admins hand blancs to a broker in batches (each a [RangeStart, RangeEnd]
// range) instead of a single range per broker, and the broker's inactive
// blancs are calculated from ALL of its batch ranges:
//
//     InactivePolicies = sum of (RangeEnd - RangeStart + 1)
//                      - blancs in those ranges used by a live insurance
//
// This loads the REAL server file (InsuranceServer/Requests/Brokers.js, see
// test/serverPath.cjs) in a vm with its requires
// stubbed, registers the routes on a fake router, and drives the handlers
// against an in-memory fake MySQL that understands only the statements the
// batch code issues (anything else is a hard error).
//
// Run with:  node test/server/brokerBlancBatches.test.cjs   (or: npm test)

const fs = require("fs");
const vm = require("vm");
const { serverFile } = require("../serverPath.cjs");

const BROKERS_JS = serverFile("Requests", "Brokers.js");

// --- in-memory fake MySQL ----------------------------------------------------
let db;
function resetDb() {
  db = {
    brokers: [
      { id: 1, Name: "Alpha", CashBalance: 0 },
      { id: 2, Name: "Beta", CashBalance: 0 },
    ],
    broker_emails: [],
    batches: [],
    insurance: [],
    app_settings: {},
    // Starting balances written when a broker is created (creation balance).
    startingBalances: {},
    nextBroker: 3,
    nextBatch: 1,
    // Addresses the fake websocket layer was asked to evict.
    evicted: [],
  };
}

const flat = (s) => String(s).replace(/\s+/g, " ").trim();

// Mirrors the SQL sub-query: distinct numeric blancs of non-deleted
// insurances (annulled ones keep their blanc used up).
function usedIn(batch) {
  const seen = new Set();
  for (const i of db.insurance) {
    const s = String(i.BlancNumber ?? "").trim();
    if (!/^[0-9]+$/.test(s) || i.Deleted) continue;
    const n = Number(s);
    if (n >= batch.RangeStart && n <= batch.RangeEnd) seen.add(n);
  }
  return seen.size;
}

const brokerById = (id) => db.brokers.filter((b) => b.id === Number(id));

async function query(sql, params = []) {
  const s = flat(sql);
  const p = params || [];

  if (s.startsWith("CREATE TABLE IF NOT EXISTS broker_blanc_batches")) {
    return [{}];
  }
  if (s.startsWith("CREATE TABLE IF NOT EXISTS broker_starting_balances")) {
    return [{}];
  }
  if (s.startsWith("INSERT INTO broker_starting_balances")) {
    const [brokerId, amount, effectiveDate, updatedBy] = p;
    db.startingBalances[String(Number(brokerId))] = {
      Amount: Number(amount),
      EffectiveDate: effectiveDate,
      UpdatedBy: updatedBy,
    };
    return [{ affectedRows: 1 }];
  }
  if (s.startsWith("SELECT id FROM brokers WHERE id = ?")) {
    return [brokerById(p[0]).map((b) => ({ id: b.id }))];
  }
  if (
    s.startsWith("SELECT id, Name, Code, CashBalance, ParentBrokerId, CutOff") &&
    s.includes("WHERE id = ?")
  ) {
    return [brokerById(p[0]).map((b) => ({ ...b }))];
  }
  if (s.startsWith("SELECT id, CashBalance FROM brokers WHERE id = ?")) {
    return [brokerById(p[0]).map((b) => ({ id: b.id, CashBalance: b.CashBalance }))];
  }
  if (
    s.startsWith("SELECT id, Name, Code, CashBalance, ParentBrokerId, CutOff") &&
    s.includes("WHERE Deleted = 0")
  ) {
    return [db.brokers.filter((b) => !b.Deleted).map((b) => ({ ...b }))];
  }
  if (s.startsWith("SELECT Email FROM broker_emails WHERE BrokerId = ?")) {
    return [db.broker_emails.filter((e) => e.BrokerId === Number(p[0]))];
  }
  if (s.startsWith("SELECT BrokerId, Email FROM broker_emails")) {
    return [db.broker_emails.slice()];
  }
  // Billing addresses (bills + notification emails): none in these fixtures.
  if (s.includes("FROM broker_billing_emails")) return [[]];
  if (s.startsWith("SELECT COUNT(*) AS n FROM insurance WHERE BrokerId = ?")) {
    const n = db.insurance.filter((i) => i.BrokerId === Number(p[0])).length;
    return [[{ n }]];
  }
  if (/^SELECT BrokerId, COUNT\(\*\) AS n FROM insurance (WHERE Deleted = 0 )?GROUP BY/.test(s)) {
    return [[]];
  }
  if (s.startsWith("SELECT b.id, b.BrokerId, b.RangeStart, b.RangeEnd")) {
    if (!s.includes("i.Deleted = 0")) {
      throw new Error("used-blanc count must skip deleted policies");
    }
    if (s.includes("Annulled")) {
      throw new Error("annulled policies keep their blanc used up");
    }
    const one = s.includes("WHERE b.BrokerId = ?");
    const rows = db.batches
      .filter((b) => !one || b.BrokerId === Number(p[0]))
      .sort((a, b) => a.BrokerId - b.BrokerId || a.RangeStart - b.RangeStart)
      .map((b) => ({ ...b, Used: usedIn(b) }));
    return [rows];
  }
  if (s.startsWith("SELECT bb.id, bb.BrokerId, bb.RangeStart, bb.RangeEnd, br.Name")) {
    const [end, start] = p;
    const rows = db.batches
      .filter((b) => b.RangeStart <= end && b.RangeEnd >= start)
      .map((b) => ({ ...b, Name: (brokerById(b.BrokerId)[0] || {}).Name }));
    return [rows];
  }
  if (s.startsWith("SELECT BrokerId AS id FROM broker_blanc_batches")) {
    const rows = db.batches
      .filter((b) => b.RangeStart <= p[0] && b.RangeEnd >= p[1])
      .map((b) => ({ id: b.BrokerId }));
    return [rows];
  }
  // findBlancOwners / findOtherBrokerWithBlanc: another broker holding that
  // number, with the code the office check reads.
  if (
    s.startsWith(
      "SELECT bb.BrokerId AS id, br.Name AS name, br.Code AS code FROM broker_blanc_batches bb"
    )
  ) {
    const [brokerId, numeric] = p;
    const rows = db.batches
      .filter(
        (b) =>
          b.BrokerId !== Number(brokerId) &&
          b.RangeStart <= numeric &&
          b.RangeEnd >= numeric
      )
      .map((b) => ({
        id: b.BrokerId,
        name: (brokerById(b.BrokerId)[0] || {}).Name,
        code: (brokerById(b.BrokerId)[0] || {}).Code,
      }));
    return [rows];
  }
  if (s.startsWith("SELECT id FROM broker_blanc_batches WHERE id = ? AND BrokerId = ?")) {
    return [db.batches.filter((b) => b.id === p[0] && b.BrokerId === p[1])];
  }
  // blancInBrokerBatches: is the number inside one of THAT broker's batches?
  if (
    s.startsWith(
      "SELECT id FROM broker_blanc_batches WHERE BrokerId = ? AND RangeStart <= ? AND RangeEnd >= ?"
    )
  ) {
    return [
      db.batches.filter(
        (b) => b.BrokerId === Number(p[0]) && b.RangeStart <= p[2] && b.RangeEnd >= p[1]
      ),
    ];
  }
  if (s.startsWith("INSERT INTO broker_blanc_batches")) {
    const id = db.nextBatch++;
    db.batches.push({
      id,
      BrokerId: p[0],
      RangeStart: p[1],
      RangeEnd: p[2],
      CreatedBy: p[3],
      // A handed-out batch leaves the column out (default 0); the auto-added
      // one names it in the column list and writes 1.
      AutoAdded: /AutoAdded/.test(s) ? 1 : 0,
      CreatedAt: "2026-10-10 12:00:00",
    });
    return [{ insertId: id }];
  }
  if (s.startsWith("UPDATE broker_blanc_batches SET RangeStart = ?, RangeEnd = ?, AutoAdded = 0 WHERE id = ?")) {
    const b = db.batches.find((x) => x.id === p[2]);
    b.RangeStart = p[0];
    b.RangeEnd = p[1];
    // An admin's edit adopts the batch: it is no longer auto-added.
    b.AutoAdded = 0;
    return [{ affectedRows: 1 }];
  }
  if (s.startsWith("DELETE FROM broker_blanc_batches WHERE id = ? AND BrokerId = ?")) {
    const before = db.batches.length;
    db.batches = db.batches.filter((b) => !(b.id === p[0] && b.BrokerId === p[1]));
    return [{ affectedRows: before - db.batches.length }];
  }
  if (s.startsWith("INSERT INTO brokers")) {
    const id = db.nextBroker++;
    // (Name, Code, CashBalance, PolicyRangeStart, PolicyRangeEnd,
    //  InactivePolicies, ParentBrokerId)
    db.brokers.push({
      id,
      Name: p[0],
      Code: p[1],
      CashBalance: Number(p[2]) || 0,
      ParentBrokerId: p[6] ?? null,
    });
    return [{ insertId: id }];
  }
  if (s.startsWith("INSERT INTO broker_emails")) {
    db.broker_emails.push({ BrokerId: p[0], Email: p[1] });
    return [{}];
  }
  // Signed broker-balance ledger entries (recordBrokerMovement). The helpers
  // under test only await the insert, they never read the result.
  if (s.startsWith("INSERT INTO broker_balance_movements")) {
    return [{ insertId: 1 }];
  }
  if (/^UPDATE brokers SET CashBalance = CashBalance [-+] \? WHERE id = \?$/.test(s)) {
    return [{ affectedRows: 1 }];
  }
  if (s.startsWith("UPDATE brokers SET Code = ? WHERE id = ?")) {
    const broker = db.brokers.find((x) => x.id === Number(p[1]));
    if (broker) broker.Code = p[0];
    return [{ affectedRows: broker ? 1 : 0 }];
  }
  // --- soft delete / restore of a broker -----------------------------------
  if (s.startsWith("SELECT id, Deleted FROM brokers WHERE id = ?")) {
    return [brokerById(p[0]).map((b) => ({ id: b.id, Deleted: b.Deleted || 0 }))];
  }
  if (
    s.startsWith(
      "UPDATE brokers SET Deleted = 1, DeletedAt = NOW(), DeletedBy = ? WHERE id = ?"
    )
  ) {
    const broker = db.brokers.find((x) => x.id === Number(p[1]));
    if (!broker) return [{ affectedRows: 0 }];
    broker.Deleted = 1;
    broker.DeletedAt = "2026-12-11 10:30:00";
    broker.DeletedBy = p[0];
    return [{ affectedRows: 1 }];
  }
  if (
    s.startsWith(
      "UPDATE brokers SET Deleted = 0, DeletedAt = NULL, DeletedBy = NULL WHERE id = ?"
    )
  ) {
    const broker = db.brokers.find((x) => x.id === Number(p[0]));
    if (!broker) return [{ affectedRows: 0 }];
    broker.Deleted = 0;
    broker.DeletedAt = null;
    broker.DeletedBy = null;
    return [{ affectedRows: 1 }];
  }
  if (
    s.startsWith("SELECT id, Name, Code, CashBalance, ParentBrokerId, CutOff") &&
    s.includes("WHERE Deleted = 1")
  ) {
    return [db.brokers.filter((b) => b.Deleted).map((b) => ({ ...b }))];
  }
  if (s.startsWith("SELECT value FROM app_settings WHERE name = ?")) {
    const v = db.app_settings[p[0]];
    return [v === undefined ? [] : [{ value: v }]];
  }
  if (s.startsWith("INSERT INTO app_settings")) {
    db.app_settings[p[0]] = p[1];
    return [{}];
  }
  if (s.startsWith("CREATE TABLE IF NOT EXISTS broker_balance_movements")) {
    return [{}];
  }
  if (
    s.startsWith(
      "SELECT BrokerId, COALESCE(SUM(Amount), 0) AS since FROM broker_balance_movements"
    )
  ) {
    return [[]];
  }
  // The brokers list also asks for each broker's newest payment (the "Last
  // payment" column), read from the money table. This fake has no payments.
  if (
    s.startsWith(
      "SELECT p.BrokerId, p.Amount, p.Currency, p.CreatedAt FROM broker_payments p"
    )
  ) {
    return [[]];
  }
  throw new Error("unexpected SQL in test: " + s);
}

const fakeDb = { query, withTransaction: async (fn) => fn(fakeDb) };

// Faithful copies of CurrentCash.js's exported helpers (Brokers.js now depends
// on them for stamping broker movements in the client's local time).
function parseClientDateTime(value) {
  if (typeof value !== "string") return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})$/.exec(value.trim());
  if (!m) return null;
  const [y, mo, d, h, mi, s] = m.slice(1).map(Number);
  const t = new Date(Date.UTC(y, mo - 1, d, h, mi, s));
  if (
    t.getUTCFullYear() !== y ||
    t.getUTCMonth() !== mo - 1 ||
    t.getUTCDate() !== d ||
    t.getUTCHours() !== h ||
    t.getUTCMinutes() !== mi ||
    t.getUTCSeconds() !== s
  ) {
    return null;
  }
  return `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}:${m[6]}`;
}
function clientLocalDateTime(offsetMinutes, now = new Date()) {
  let offset = Number(offsetMinutes);
  if (!Number.isFinite(offset) || offset < -720 || offset > 840) offset = 0;
  const local = new Date(now.getTime() + Math.round(offset) * 60000);
  const p = (n) => String(n).padStart(2, "0");
  return (
    `${local.getUTCFullYear()}-${p(local.getUTCMonth() + 1)}-${p(local.getUTCDate())} ` +
    `${p(local.getUTCHours())}:${p(local.getUTCMinutes())}:${p(local.getUTCSeconds())}`
  );
}

// --- load the real router ----------------------------------------------------
const routes = [];
// Keep every handler (middleware + route handler) so the test can run the full
// chain. The middleware matters: requireBrokerView sets req.brokerScope, which
// the /brokers list now uses to decide whether to scope the query.
const recorder = (method) => (routePath, ...handlers) => {
  routes.push({ method, path: routePath, handlers });
};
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
    recordCashMovement: async () => {},
    normalizeCurrency: (c) => c || "EUR",
    normalizeBranch: (b) => b || "",
    clientLocalDateTime,
    parseClientDateTime,
    // Faithful copy of CurrentCash.resolvePickedTime: the admin's 24-hour clock
    // that travels next to `date`.
    resolvePickedTime: (body) => {
      const b = body || {};
      const raw = b.time ?? b.Time;
      if (raw === undefined || raw === null || !String(raw).trim()) {
        return { time: "" };
      }
      const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(String(raw).trim());
      if (!m) return { error: "Time must be HH:mm" };
      const h = Number(m[1]);
      const mi = Number(m[2]);
      const s = m[3] === undefined ? 0 : Number(m[3]);
      if (h > 23 || mi > 59 || s > 59) return { error: "Time must be HH:mm" };
      const p = (n) => String(n).padStart(2, "0");
      return { time: `${p(h)}:${p(mi)}:${p(s)}` };
    },
  },
  "./PaymentSchedule.js": { getSchedule: () => ({}) },
  // Only the broker delete evicts live email claims (like the cut-off toggle).
  "../Users/websocket.js": {
    evictEmailsForAddresses: async (addresses) => {
      db.evicted.push(...(addresses || []));
    },
  },
  // Payments have their own table now (the balance formula reads it); these
  // helpers only insert, never read back.
  "../db/brokerPayments.js": {
    ensureBrokerPaymentsTable: async () => {},
    sumBrokerPayments: async () => 0,
    recordBrokerPayment: async (conn, brokerId, amount, type, meta = {}) =>
      conn.query(
        `INSERT INTO broker_balance_movements
           (BrokerId, Amount, Type, Reason, Author, BlancNumber, CreatedAt, Branch, Currency)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          brokerId,
          amount,
          type,
          meta.reason || "",
          meta.author || "",
          null,
          meta.createdAt || null,
          typeof meta.branch === "string" ? meta.branch : null,
          meta.currency || "EUR",
        ]
      ),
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

function route(method, p) {
  const r = routes.find((x) => x.method === method && x.path === p);
  if (!r) throw new Error(`route ${method.toUpperCase()} ${p} not registered`);
  return r.handlers;
}

// Objects built inside the vm come from another realm, so responses are
// round-tripped through JSON before comparing.
const plain = (v) => (v === undefined ? v : JSON.parse(JSON.stringify(v)));

async function call(method, p, { params = {}, body = {}, query = {} } = {}) {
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
  const req = { params, body, query, user: { username: "admin1", role: 1 } };
  // Run the middleware chain in order, the same way Express would: middleware
  // calls next() to continue, the final handler responds without calling it.
  for (const handler of route(method, p)) {
    let calledNext = false;
    const next = () => {
      calledNext = true;
    };
    await handler(req, res, next);
    if (!calledNext) break;
  }
  return out;
}

// --- tiny assert helpers -----------------------------------------------------
let passed = 0;
let failed = 0;
async function check(name, fn) {
  resetDb();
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
  const a = JSON.stringify(plain(actual));
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error(`${msg}: expected ${b}, got ${a}`);
}
function ok(cond, msg) {
  if (!cond) throw new Error(msg);
}

const addBatch = (id, RangeStart, RangeEnd) =>
  call("post", "/brokers/:id/batches", {
    params: { id: String(id) },
    body: { RangeStart, RangeEnd },
  });
const brokerOf = async (id) =>
  (await call("get", "/brokers")).body.brokers.find((b) => b.id === id);


(async () => {
  console.log("Broker blanc batches");

  await check("parseBlancBatch validates the start and end numbers", async () => {
    eq(M.parseBlancBatch({ RangeStart: "100", RangeEnd: "199" }).ok, true, "valid");
    eq(M.parseBlancBatch({ RangeStart: 5, RangeEnd: 5 }).RangeEnd, 5, "one blanc");
    eq(M.parseBlancBatch({ RangeStart: "", RangeEnd: "9" }).ok, false, "no start");
    eq(M.parseBlancBatch({ RangeStart: "9", RangeEnd: "1" }).ok, false, "end<start");
    eq(M.parseBlancBatch({ RangeStart: "-1", RangeEnd: "5" }).ok, false, "negative");
    eq(M.parseBlancBatch({ RangeStart: "1.5", RangeEnd: "5" }).ok, false, "decimal");
  });

  await check("inactive blancs are summed over all batch ranges", async () => {
    const s = M.summarizeBlancBatches([
      { id: 1, BrokerId: 1, RangeStart: 100, RangeEnd: 199, Used: 10 },
      { id: 2, BrokerId: 1, RangeStart: 500, RangeEnd: 549, Used: 0 },
      { id: 3, BrokerId: 2, RangeStart: 1000, RangeEnd: 1009, Used: 10 },
    ]);
    const a = s.get(1);
    eq([a.BlancTotal, a.BlancUsed, a.InactivePolicies], [150, 10, 140], "broker 1");
    eq(a.batches.map((b) => b.Inactive), [90, 50], "per batch");
    eq(s.get(2).InactivePolicies, 0, "broker 2 fully used");
  });

  await check("a broker without batches has 0 inactive blancs", async () => {
    const b = M.applyBlancSummary({ id: 7, InactivePolicies: 55 }, new Map());
    eq([b.batches.length, b.InactivePolicies], [0, 0], "old stored value ignored");
  });

  await check("admins add several batches; inactive is calculated", async () => {
    eq((await addBatch(1, 100, 199)).status, 201, "first batch");
    const r = await addBatch(1, 300, 349);
    eq(r.status, 201, "second batch");
    eq(r.body.broker.InactivePolicies, 150, "100 + 50 blancs");
    eq(r.body.broker.batches.length, 2, "two batches");

    db.insurance.push(
      { BlancNumber: "105", Deleted: 0, Annulled: 0 },
      { BlancNumber: " 320 ", Deleted: 0, Annulled: 0 },
      { BlancNumber: "330", Deleted: 0, Annulled: 1 }, // annulled -> stays used
      { BlancNumber: "331", Deleted: 1, Annulled: 0 }, // deleted -> back
      { BlancNumber: "999", Deleted: 0, Annulled: 0 } // outside every batch
    );
    const alpha = await brokerOf(1);
    eq(
      [alpha.BlancTotal, alpha.BlancUsed, alpha.InactivePolicies],
      [150, 3, 147],
      "alpha"
    );
    eq((await brokerOf(2)).InactivePolicies, 0, "beta has no batches");
  });

  await check("several batches can be added in one request", async () => {
    const r = await call("post", "/brokers/:id/batches", {
      params: { id: "1" },
      body: {
        batches: [
          { RangeStart: 1, RangeEnd: 10 },
          { RangeStart: 20, RangeEnd: 29 },
        ],
      },
    });
    eq(r.status, 201, "status");
    eq(r.body.broker.InactivePolicies, 20, "10 + 10");
  });

  await check("overlapping batches are rejected", async () => {
    await addBatch(1, 100, 199);
    eq((await addBatch(1, 150, 250)).status, 409, "overlaps own batch");
    const other = await addBatch(2, 199, 199);
    eq(other.status, 409, "overlaps another broker's batch");
    ok(String(other.body.error).includes("Alpha"), "names owner: " + other.body.error);
    const inside = await call("post", "/brokers/:id/batches", {
      params: { id: "2" },
      body: {
        batches: [
          { RangeStart: 1, RangeEnd: 10 },
          { RangeStart: 5, RangeEnd: 15 },
        ],
      },
    });
    eq(inside.status, 409, "overlap inside one request");
    eq(db.batches.length, 1, "nothing extra stored");
    eq((await addBatch(2, 200, 299)).status, 201, "adjacent range is fine");
  });

  await check("invalid batch input is rejected", async () => {
    eq((await addBatch(1, "", 5)).status, 400, "missing start");
    eq((await addBatch(1, 9, 1)).status, 400, "end < start");
    eq((await addBatch(99, 1, 5)).status, 404, "unknown broker");
    eq(db.batches.length, 0, "nothing stored");
  });


  await check("editing a batch recalculates and may not overlap", async () => {
    await addBatch(1, 100, 199);
    await addBatch(1, 300, 399);
    const id = String(db.batches[0].id);
    const grow = await call("patch", "/brokers/:id/batches/:batchId", {
      params: { id: "1", batchId: id },
      body: { RangeStart: 100, RangeEnd: 249 },
    });
    eq(grow.status, 200, "own range may change");
    eq(grow.body.broker.InactivePolicies, 250, "150 + 100");
    const clash = await call("patch", "/brokers/:id/batches/:batchId", {
      params: { id: "1", batchId: id },
      body: { RangeStart: 100, RangeEnd: 300 },
    });
    eq(clash.status, 409, "clash with the second batch");
    const wrong = await call("patch", "/brokers/:id/batches/:batchId", {
      params: { id: "2", batchId: id },
      body: { RangeStart: 1, RangeEnd: 2 },
    });
    eq(wrong.status, 404, "batch of another broker");
  });

  await check("deleting a batch removes its blancs from inactive", async () => {
    await addBatch(1, 100, 199);
    await addBatch(1, 300, 309);
    const r = await call("delete", "/brokers/:id/batches/:batchId", {
      params: { id: "1", batchId: String(db.batches[0].id) },
    });
    eq(r.status, 200, "status");
    eq(r.body.broker.InactivePolicies, 10, "only the second batch left");
  });

  await check("GET /brokers/:id/batches returns batches and totals", async () => {
    await addBatch(1, 100, 109);
    db.insurance.push({ BlancNumber: "101", Deleted: 0, Annulled: 0 });
    const r = await call("get", "/brokers/:id/batches", { params: { id: "1" } });
    eq(
      [r.body.BlancTotal, r.body.BlancUsed, r.body.InactivePolicies],
      [10, 1, 9],
      "totals"
    );
    eq(r.body.batches[0].Used, 1, "per-batch used");
  });

  await check("a forced blanc joins the broker's batches and is flagged", async () => {
    await addBatch(1, 100, 199);
    eq(await M.addAutoBlancBatch(fakeDb, 1, "250", "worker1"), true, "added");

    const stored = db.batches.find((b) => b.RangeStart === 250);
    ok(stored, "one-number batch stored");
    eq(
      [stored.RangeEnd, stored.AutoAdded, stored.CreatedBy],
      [250, 1, "worker1"],
      "single blanc, flagged, author kept"
    );

    const r = await call("get", "/brokers/:id/batches", { params: { id: "1" } });
    const auto = r.body.batches.find((b) => b.RangeStart === 250);
    const handedOut = r.body.batches.find((b) => b.RangeStart === 100);
    eq(auto.AutoAdded, true, "flagged in the batch list");
    eq(auto.Total, 1, "one blanc");
    eq(handedOut.AutoAdded, false, "a handed-out batch stays normal");
    eq(r.body.BlancTotal, 101, "the forced blanc is part of the broker's blancs");

    const broker = await brokerOf(1);
    eq(broker.batches.find((b) => b.RangeStart === 250).AutoAdded, true, "in the list");
  });

  await check("a blanc inside the batches (or not a number) is not added twice", async () => {
    await addBatch(1, 100, 199);
    eq(await M.addAutoBlancBatch(fakeDb, 1, " 150 ", "worker1"), false, "inside");
    eq(await M.addAutoBlancBatch(fakeDb, 1, "ABC12", "worker1"), false, "no number");
    eq(await M.addAutoBlancBatch(fakeDb, 1, "12.5", "worker1"), false, "decimal");
    eq(await M.addAutoBlancBatch(fakeDb, 0, "300", "worker1"), false, "no broker");
    eq(db.batches.length, 1, "nothing added");
  });

  await check("a blanc held by another broker is reported and never duplicated", async () => {
    await addBatch(1, 100, 199); // Alpha holds 100-199
    eq(
      await M.findOtherBrokerWithBlanc(fakeDb, 2, "150"),
      { id: 1, name: "Alpha" },
      "names the broker that holds it"
    );
    eq(await M.findOtherBrokerWithBlanc(fakeDb, 1, "150"), null, "its own broker");
    eq(await M.findOtherBrokerWithBlanc(fakeDb, 2, "900"), null, "nobody holds it");
    eq(await M.findOtherBrokerWithBlanc(fakeDb, 2, "abc"), null, "not a number");

    eq(await M.addAutoBlancBatch(fakeDb, 2, "150", "worker1"), false, "not added");
    eq(db.batches.length, 1, "nothing duplicated");
  });

  await check("editing a batch's range clears its auto-added flag", async () => {
    await addBatch(1, 100, 199);
    eq(await M.addAutoBlancBatch(fakeDb, 1, "250", "worker1"), true, "auto batch added");
    const auto = db.batches.find((b) => b.RangeStart === 250);
    eq(auto.AutoAdded, 1, "pink before the edit");

    const r = await call("patch", "/brokers/:id/batches/:batchId", {
      params: { id: "1", batchId: String(auto.id) },
      body: { RangeStart: 250, RangeEnd: 259 },
    });
    eq(r.status, 200, "edited status");
    const edited = r.body.broker.batches.find((b) => b.RangeStart === 250);
    eq(edited.AutoAdded, false, "no longer pink");
    eq(edited.Total, 10, "the edited range is used");
  });

  await check("creating a broker accepts batches, or none", async () => {
    const r = await call("post", "/brokers", {
      body: {
        Name: "Gamma",
        batches: [
          { RangeStart: 1, RangeEnd: 50 },
          { RangeStart: 60, RangeEnd: 69 },
        ],
      },
    });
    eq(r.status, 201, "status");
    eq(r.body.broker.InactivePolicies, 60, "50 + 10");
    const none = await call("post", "/brokers", { body: { Name: "Delta" } });
    eq([none.status, none.body.broker.InactivePolicies], [201, 0], "no batches");
    const legacy = await call("post", "/brokers", {
      body: { Name: "Eps", PolicyRangeStart: 500, PolicyRangeEnd: 509 },
    });
    eq(legacy.body.broker.batches.length, 1, "old single range -> one batch");
    const clash = await call("post", "/brokers", {
      body: { Name: "Zeta", batches: [{ RangeStart: 40, RangeEnd: 45 }] },
    });
    eq(clash.status, 409, "overlap rejected");
    ok(!db.brokers.some((b) => b.Name === "Zeta"), "broker not created");
  });

  await check("a broker's creation balance is its starting balance", async () => {
    const created = await call("post", "/brokers", {
      body: { Name: "Eta", Code: "E1", CashBalance: 125 },
    });
    eq(created.status, 201, "status");
    eq(created.body.broker.CashBalance, 125, "balance kept");
    const id = String(created.body.broker.id);
    eq(db.startingBalances[id].Amount, 125, "stored as the starting balance");
    ok(
      /^\d{4}-\d{2}-\d{2}$/.test(db.startingBalances[id].EffectiveDate),
      "dated today"
    );
    eq(db.startingBalances[id].UpdatedBy, "admin1", "author");

    // A broker created without a balance starts from an explicit 0.
    const zero = await call("post", "/brokers", { body: { Name: "Theta" } });
    eq(
      db.startingBalances[String(zero.body.broker.id)].Amount,
      0,
      "an explicit zero starting balance"
    );
  });

  await check("PATCH /brokers/:id can no longer set the counter", async () => {
    const r = await call("patch", "/brokers/:id", {
      params: { id: "1" },
      body: { InactivePolicies: 500 },
    });
    eq(r.status, 400, "nothing to update");
  });

  await check("admins can set and clear a broker's code (ID)", async () => {
    const set = await call("patch", "/brokers/:id", {
      params: { id: "1" },
      body: { Code: "4.2" },
    });
    eq(set.status, 200, "set status");
    eq(set.body.broker.Code, "4.2", "code returned");
    eq(db.brokers[0].Code, "4.2", "code persisted");

    const clear = await call("patch", "/brokers/:id", {
      params: { id: "1" },
      body: { Code: "" },
    });
    eq(clear.status, 200, "clear status");
    eq(clear.body.broker.Code, null, "cleared code is null");
    eq(db.brokers[0].Code, null, "cleared code persisted as null");
  });

  await check("insurance create / annul / delete only move the balance", async () => {
    eq(
      (await M.decreaseBrokerForInsurance(fakeDb, 1, 30)).amount,
      30,
      "charge"
    );
    eq(await M.restoreBrokerForAnnulment(fakeDb, 1, 30), 30, "annul refund");
    eq(await M.restoreBrokerForDeletion(fakeDb, 1, 30), 30, "delete refund");
    eq(await M.restoreBrokerForDeletion(fakeDb, 1, 0), 0, "delete after annul");
  });

  await check("deleting a policy gives its blanc back, annulling does not", async () => {
    await addBatch(1, 100, 109);
    db.insurance.push({ BlancNumber: "101", Deleted: 0, Annulled: 0 });
    eq((await brokerOf(1)).InactivePolicies, 9, "after create");
    db.insurance[0].Annulled = 1;
    eq((await brokerOf(1)).InactivePolicies, 9, "annul keeps it used");
    db.insurance[0].Deleted = 1;
    eq((await brokerOf(1)).InactivePolicies, 10, "delete gives it back");
  });

  await check("a blanc number resolves to the broker holding it", async () => {
    await addBatch(1, 100, 199);
    await addBatch(2, 700, 799);
    eq(await M.resolveBrokerId(fakeDb, { blancNumber: "750" }), 2, "2nd broker");
    eq(await M.resolveBrokerId(fakeDb, { blancNumber: "150" }), 1, "1st broker");
  });

  await check("CSV export lists every batch", async () => {
    await addBatch(1, 100, 199);
    await addBatch(1, 300, 309);
    const r = await call("get", "/brokers/export", { query: { format: "csv" } });
    const lines = String(r.body).split("\n");
    ok(lines[0].includes("BlancBatches"), lines[0]);
    ok(lines[1].includes('"100-199;300-309",110,0,110'), lines[1]);
  });

  await check("negative-balance setting defaults to reject and can be toggled", async () => {
    eq(await M.getBrokerAllowNegativeBalance(fakeDb), false, "default reject");
    const list = await call("get", "/brokers");
    eq(list.body.allowNegativeBalance, false, "list exposes the default");

    const off = await call("put", "/brokers/settings", {
      body: { allowNegativeBalance: false },
    });
    eq(off.status, 200, "update status");
    eq(off.body.allowNegativeBalance, false, "update echoes false");
    eq(await M.getBrokerAllowNegativeBalance(fakeDb), false, "persisted false");
    eq(
      (await call("get", "/brokers")).body.allowNegativeBalance,
      false,
      "list reflects false"
    );

    const on = await call("put", "/brokers/settings", {
      body: { allowNegativeBalance: true },
    });
    eq(on.body.allowNegativeBalance, true, "back to true");
    eq(await M.getBrokerAllowNegativeBalance(fakeDb), true, "persisted true");
  });

  await check("settings write stores '1'/'0' strings in app_settings", async () => {
    await M.setBrokerAllowNegativeBalance(fakeDb, false);
    eq(db.app_settings.broker_allow_negative_balance, "0", "stored as 0");
    await M.setBrokerAllowNegativeBalance(fakeDb, true);
    eq(db.app_settings.broker_allow_negative_balance, "1", "stored as 1");
  });

  await check("deleting a broker only tags the row", async () => {
    await addBatch(1, 100, 199);
    db.broker_emails.push({ BrokerId: 1, Email: "alpha@example.com" });
    const r = await call("delete", "/brokers/:id", { params: { id: 1 } });

    eq(r.status, 200, "status");
    eq(r.body.deleted, true, "reports a soft delete");
    const broker = db.brokers.find((b) => b.id === 1);
    ok(broker, "the broker row is still there");
    eq(broker.Deleted, 1, "flagged");
    eq(broker.DeletedBy, "admin1", "who deleted it");
    ok(broker.DeletedAt, "when it was deleted");
    eq(db.batches.length, 1, "its blanc batches are kept");
    eq(db.broker_emails.length, 1, "its email addresses are kept");
    eq(db.evicted, ["alpha@example.com"], "live email claims are evicted");
  });

  await check("a deleted broker is hidden from the list and can be restored", async () => {
    const del = await call("delete", "/brokers/:id", { params: { id: 1 } });
    eq(del.status, 200, "deleted");

    const list = await call("get", "/brokers");
    eq(list.body.brokers.map((b) => b.id), [2], "the live list skips it");
    eq(list.body.deleted, [], "nothing is asked for");

    const withDeleted = await call("get", "/brokers", {
      query: { includeDeleted: "1" },
    });
    eq(
      withDeleted.body.deleted.map((b) => b.id),
      [1],
      "the deleted list has it"
    );
    eq(withDeleted.body.includeDeleted, true, "flagged in the response");

    const back = await call("post", "/brokers/:id/restore", {
      params: { id: 1 },
    });
    eq(back.status, 200, "restored");
    eq((await call("get", "/brokers")).body.brokers.length, 2, "back in the list");
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();

