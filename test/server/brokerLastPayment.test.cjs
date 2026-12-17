"use strict";

// Node test for the brokers table's "Last payment" column (the brokers tab in
// renderer/WorkPage/WorkPage.js shows LastPaymentAmount / LastPaymentCurrency /
// LastPaymentAt from GET /brokers).
//
// The column is worked out on every read from `broker_payments`, the money
// table the balance is rebuilt from. What must hold:
//   - "last" is the payment with the LATEST CreatedAt, not the highest id. An
//     admin may record money on an earlier day (the Increase and Hand-over
//     forms have a date picker), so an entry made later can belong to an
//     earlier day and must not hide a later payment. MAX(id) did exactly that:
//     Ahmed's 4500 hand-over of 02.11, entered after his 2000 top-up of 26.11,
//     was shown as his last payment;
//   - a soft-deleted payment is skipped; only an 'increase' (branch top-up) or
//     a 'handover' (paid to the owner) counts; a tie inside the same second
//     goes to the row recorded last;
//   - a broker who never paid shows nulls (the client paints a dash);
//   - a worker (role 2) gets nulls for the balance AND the last payment: the
//     column is money the broker paid, and an employee never sees a broker's
//     money (the client drops the column as well, see canSeeBrokerBalance).
//
// The REAL server file (InsuranceServer/Requests/Brokers.js, see
// test/serverPath.cjs) is loaded in a vm with its requires stubbed, and the
// /brokers list handler is driven against an in-memory fake MySQL that
// understands only the statements that handler issues. The fake ANSWERS the
// statement it is given, so it emulates the old MAX(id) query too and the tests
// prove the difference instead of trusting the comment.
//
// Run with:  node test/server/brokerLastPayment.test.cjs   (or: npm test)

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
      { id: 1, Name: "Ahmed", Code: "1,2", CashBalance: 0, ParentBrokerId: null, CutOff: 0 },
      { id: 2, Name: "Beta", Code: "B1", CashBalance: 0, ParentBrokerId: null, CutOff: 0 },
    ],
    emails: [],
    // broker_payments - the money table the balance is rebuilt from.
    payments: [],
    // broker_balance_movements - the history journal. A payment is mirrored
    // there too, but that is NOT what this column reads.
    movements: [],
    app_settings: { broker_allow_negative_balance: "1" },
    // The statement the list issued for the payment column.
    lastPaymentSql: "",
  };
}
resetDb();

// A broker_payments row, shaped like mysql2 returns it (DECIMAL as a string).
function pay(id, brokerId, amount, type, createdAt, extra = {}) {
  return {
    id,
    BrokerId: brokerId,
    Amount: Number(amount).toFixed(2),
    Currency: "EUR",
    Type: type,
    CreatedAt: createdAt,
    Deleted: 0,
    ...extra,
  };
}


async function query(sql, params = []) {
  const s = flat(sql);
  const p = params || [];

  if (s.startsWith("CREATE TABLE IF NOT EXISTS broker_blanc_batches")) return [{}];
  if (s.startsWith("CREATE TABLE IF NOT EXISTS broker_balance_movements")) return [{}];

  // Blanc batches: no handed-out ranges in these fixtures. The list always
  // loads them, they are just not what this test is about.
  if (s.startsWith("SELECT b.id, b.BrokerId, b.RangeStart, b.RangeEnd")) return [[]];

  if (
    s ===
    "SELECT id, Name, Code, CashBalance, ParentBrokerId, CutOff, IsSubBroker, HidePrices FROM brokers WHERE Deleted = 0 ORDER BY id"
  ) {
    return [db.brokers.filter((b) => !b.Deleted).map((b) => ({ ...b }))];
  }

  if (s.startsWith("SELECT BrokerId, Email FROM broker_emails")) {
    return [db.emails.slice()];
  }

  // Billing addresses (bills + notification emails): none in these fixtures.
  if (s.includes("FROM broker_billing_emails")) return [[]];

  // attachPaymentStatus: nothing paid in the current period.
  if (
    s.startsWith(
      "SELECT BrokerId, COALESCE(SUM(Amount), 0) AS since FROM broker_balance_movements"
    )
  ) {
    return [[]];
  }

  // THE STATEMENT UNDER TEST - the "Last payment" column. The fake answers the
  // statement it is given, so the old one can be emulated too:
  //   - `MAX(id)` (the old bug): the most recently ENTERED payment;
  //   - `MAX(CreatedAt)` (the fix): the newest payment by the day it happened.
  if (
    s.startsWith(
      "SELECT p.BrokerId, p.Amount, p.Currency, p.CreatedAt FROM broker_payments p"
    )
  ) {
    // The fake cannot infer these from the SQL, so it checks the text (like
    // test/server/brokerBlancBatches.test.cjs does for its count).
    ok(/(?:p\.)?Deleted = 0/.test(s), "a soft-deleted payment must not be counted");
    ok(
      /(?:p\.)?Type IN \('increase', 'handover'\)/.test(s),
      "only a branch top-up or a hand-over is a payment"
    );
    db.lastPaymentSql = s;

    const live = db.payments.filter(
      (r) =>
        Number(r.Deleted) !== 1 &&
        (r.Type === "increase" || r.Type === "handover")
    );
    const newest = new Map();
    const beats = (row, seen) => {
      if (/MAX\(id\)/.test(s)) return Number(row.id) > Number(seen.id);
      return (
        row.CreatedAt > seen.CreatedAt ||
        (row.CreatedAt === seen.CreatedAt && Number(row.id) > Number(seen.id))
      );
    };
    for (const row of live) {
      const key = Number(row.BrokerId);
      const seen = newest.get(key);
      if (!seen || beats(row, seen)) newest.set(key, row);
    }
    return [
      [...newest.values()]
        .sort((a, b) => Number(a.BrokerId) - Number(b.BrokerId))
        .map((r) => ({
          BrokerId: r.BrokerId,
          Amount: r.Amount,
          Currency: r.Currency,
          CreatedAt: r.CreatedAt,
        })),
    ];
  }

  // "Allow negative balance" setting: the list always reads it.
  if (s.startsWith("SELECT value FROM app_settings WHERE name = ?")) {
    const v = db.app_settings[p[0]];
    return [v === undefined ? [] : [{ value: v }]];
  }

  throw new Error("unexpected SQL in broker fake: " + s);
}

const fakeDb = { query, withTransaction: async (fn) => fn(fakeDb) };

const brokerOf = (id) => db.brokers.find((b) => Number(b.id) === Number(id));

// Faithful copies of CurrentCash.js's exported helpers, which Brokers.js needs
// for stamping movements in the client's local time.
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
  // The payments table is created on first use; this fake needs no DDL for it.
  // Only the read matters here - the money table is the source of the column.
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
  // Run the middleware chain in order, the way Express would: middleware calls
  // next() to continue, the final handler responds without calling it.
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

const brokerFromList = async (id) =>
  (await call("get", "/brokers")).body.brokers.find((b) => b.id === id);

// --- tests -------------------------------------------------------------------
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

(async () => {
  console.log('Brokers tab - "Last payment" column');

  await check("a backdated payment entered later is not the last payment", async () => {
    // Ahmed paid 2000 on 26.11. Afterwards an admin recorded a 4500 hand-over
    // that happened on 02.11 (the Hand-over form's date picker), so that row
    // got the HIGHER id. Picking MAX(id) showed 02.11 / 4500 although his last
    // payment was the 26.11 top-up.
    db.payments = [
      pay(1, 1, 2000, "increase", "2026-11-26 10:07:48"),
      pay(2, 1, 4500, "handover", "2026-11-02 20:23:00"),
    ];
    const b = await brokerFromList(1);
    eq(
      [b.LastPaymentAmount, b.LastPaymentCurrency, b.LastPaymentAt],
      [2000, "EUR", "2026-11-26 10:07:48"],
      "the later payment wins although it has the lower id"
    );
  });

  await check("the newest payment is chosen by date, not by row order", async () => {
    db.payments = [
      pay(1, 1, 100, "increase", "2026-10-16 07:15:45"),
      pay(2, 1, 4000, "increase", "2026-11-11 14:26:48"),
      pay(3, 1, 1000, "handover", "2026-11-18 10:07:45"),
      // The last row entered, for the oldest day of them all.
      pay(4, 1, 4500, "handover", "2026-11-02 20:23:00"),
    ];
    const b = await brokerFromList(1);
    eq(
      [b.LastPaymentAmount, b.LastPaymentAt],
      [1000, "2026-11-18 10:07:45"],
      "the latest CreatedAt wins"
    );
  });

  await check("a soft-deleted payment is skipped", async () => {
    db.payments = [
      pay(1, 1, 2000, "increase", "2026-11-26 10:07:48"),
      pay(2, 1, 4500, "handover", "2026-11-28 09:00:00", { Deleted: 1 }),
    ];
    const b = await brokerFromList(1);
    eq(
      [b.LastPaymentAmount, b.LastPaymentAt],
      [2000, "2026-11-26 10:07:48"],
      "a deleted payment no longer counts as money received"
    );
  });

  await check("two payments in the same second: the one recorded last wins", async () => {
    // Paid bills are recorded together, so a tie is real.
    db.payments = [
      pay(1, 1, 100, "increase", "2026-11-26 10:00:00"),
      pay(2, 1, 250, "handover", "2026-11-26 10:00:00"),
    ];
    const b = await brokerFromList(1);
    eq(
      [b.LastPaymentAmount, b.LastPaymentAt],
      [250, "2026-11-26 10:00:00"],
      "the id breaks the tie"
    );
  });

  await check("the money table is read, not the history ledger", async () => {
    // The ledger carries a payment-typed row the money table does not have:
    // the balance does not count it, so the column must not show it either.
    db.movements = [
      {
        BrokerId: 1,
        Amount: 999,
        Type: "increase",
        CreatedAt: "2026-11-29 10:00:00",
        Deleted: 0,
      },
    ];
    db.payments = [pay(1, 1, 2000, "increase", "2026-11-26 10:07:48")];
    const b = await brokerFromList(1);
    eq(
      [b.LastPaymentAmount, b.LastPaymentAt],
      [2000, "2026-11-26 10:07:48"],
      "broker_payments decides"
    );
    ok(/FROM broker_payments/.test(db.lastPaymentSql), "read from broker_payments");
    ok(
      !/broker_balance_movements/.test(db.lastPaymentSql),
      "the history journal is not the source"
    );
    ok(!/MAX\(id\)/.test(db.lastPaymentSql), "the newest is not the highest id");
  });

  await check("a broker who never paid shows a dash (nulls)", async () => {
    db.payments = [pay(1, 1, 2000, "increase", "2026-11-26 10:07:48")];
    const b = await brokerFromList(2);
    eq(
      [b.LastPaymentAmount, b.LastPaymentCurrency, b.LastPaymentAt],
      [null, null, null],
      "no payment, no figure"
    );
  });

  // A worker works the brokers tab (top-ups, hand-overs, blancs) but must never
  // see how much money a broker holds - and a payment is money as well. The
  // balance, the overdue flag read off it and the last payment (amount,
  // currency and day) are all null for a worker; an admin keeps them.
  await check("a worker gets the brokers without their balance or payments", async () => {
    db.brokers[0].CashBalance = 120;
    db.brokers[1].CashBalance = -40;
    db.payments = [pay(1, 1, 2000, "increase", "2026-11-26 10:07:48")];

    const admin = (await call("get", "/brokers")).body.brokers.find(
      (b) => b.id === 1
    );
    eq(admin.CashBalance, 120, "an admin still sees the balance");
    eq(
      [admin.LastPaymentAmount, admin.LastPaymentAt],
      [2000, "2026-11-26 10:07:48"],
      "and the last payment"
    );

    const asWorker = async () =>
      (await call("get", "/brokers", { user: { username: "worker1", role: 2 } }))
        .body.brokers;

    const mine = (await asWorker()).find((b) => b.id === 1);
    eq(mine.CashBalance, null, "a worker does not get the balance");
    eq(mine.overdue, false, "nor the overdue flag read off it");
    eq(
      [mine.LastPaymentAmount, mine.LastPaymentCurrency, mine.LastPaymentAt],
      [null, null, null],
      "nor the last payment"
    );

    const negative = (await asWorker()).find((b) => b.id === 2);
    eq(negative.CashBalance, null, "a negative balance is hidden too");
    eq(negative.LastPaymentAmount, null, "and no payment leaks through it");
  });

  console.log(
    `\n${passed} passed, ${failed} failed` + (failed ? "" : " - all good")
  );
  process.exit(failed ? 1 : 0);
})();


