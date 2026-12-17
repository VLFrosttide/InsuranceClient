"use strict";

// Node test for connecting a broker PAYMENT to a certain BILL:
// PUT /brokers/:id/payments/:paymentId/bill (admin only).
//
// A payment the broker made (a top-up / `increase` or a hand-over / `handover`)
// can be connected to one of the broker's bills (or taken off it again):
//   - `BillId` is stored on the payment and its billing period follows the
//     bill, so GET /reports/bill-payments counts the money in that bill's
//     period whatever day it was paid on;
//   - disconnecting (`billId: null`) puts the period back to the payment's own
//     day (the 1st-14th / 15th-end half of the month it was paid in);
//   - the amount, the broker's balance and the bill's own figures never change:
//     the money was already counted as paid.
//
// Loads the REAL InsuranceServer/Requests/BrokerBills.js and the REAL
// db/brokerPayments.js (`loadBrokerPayment` / `setPaymentBill`) in a vm, with
// only the database connection faked.
//
// Run with:  node test/server/brokerPaymentBillLink.test.cjs   (or: npm test)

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

const realBills = require(serverFile("db", "brokerBills.js"));
const realPayments = require(serverFile("db", "brokerPayments.js"));
const schedule = require(serverFile("Requests", "PaymentSchedule.js"));

// --- fakes ------------------------------------------------------------------
const routes = [];
const fakeRouter = {
  get: (...args) => routes.push({ method: "get", path: args[0], handler: args[args.length - 1] }),
  post: (...args) => routes.push({ method: "post", path: args[0], handler: args[args.length - 1] }),
  put: (...args) =>
    routes.push({
      method: "put",
      path: args[0],
      guards: args.slice(1, args.length - 1),
      handler: args[args.length - 1],
    }),
  patch: (...args) => routes.push({ method: "patch", path: args[0], handler: args[args.length - 1] }),
  delete: (...args) => routes.push({ method: "delete", path: args[0], handler: args[args.length - 1] }),
};

const state = {
  // broker_payments rows: only the columns loadBrokerPayment/setPaymentBill read.
  payments: [],
  bills: [],
  updates: [],
  roleCalls: [],
  cutOffEval: 0,
};

const db = {
  query: async (sql, params = []) => {
    const s = String(sql).replace(/\s+/g, " ").trim();
    const p = params || [];
    if (s.startsWith("SELECT id, BrokerId, Amount, Type, Reason, Recipient, Author, Branch,")) {
      const row = state.payments.find(
        (x) =>
          Number(x.id) === Number(p[0]) &&
          Number(x.BrokerId) === Number(p[1]) &&
          Number(x.Deleted || 0) === 0 &&
          (x.Type === "increase" || x.Type === "handover")
      );
      return [row ? [{ ...row }] : []];
    }
    if (s.startsWith("UPDATE broker_payments SET BillId = ?")) {
      const row = state.payments.find((x) => Number(x.id) === Number(p[3]));
      state.updates.push({ sql: s, params: p });
      if (row) {
        row.BillId = p[0];
        row.BillingPeriodStart = p[1];
        row.BillingPeriodEnd = p[2];
      }
      return [{ affectedRows: row ? 1 : 0 }];
    }
    if (s.startsWith("UPDATE broker_payments SET BillId = NULL")) {
      const row = state.payments.find((x) => Number(x.id) === Number(p[2]));
      state.updates.push({ sql: s, params: p });
      if (row) {
        row.BillId = null;
        row.BillingPeriodStart = p[0];
        row.BillingPeriodEnd = p[1];
      }
      return [{ affectedRows: row ? 1 : 0 }];
    }
    throw new Error("unexpected SQL: " + s);
  },
  withTransaction: async (fn) => fn(db),
};

const brokerBillsStub = {
  ...realBills,
  ensureBillTable: async () => {},
  loadBill: async (_conn, brokerId, billId) =>
    state.bills.find(
      (b) => Number(b.brokerId) === Number(brokerId) && Number(b.id) === Number(billId)
    ) || null,
};

// The real payment module: loadBrokerPayment and setPaymentBill are exercised
// as they ship; only the table-preparation call is stubbed.
const paymentsStub = {
  ...realPayments,
  ensureBrokerPaymentsTable: async () => {},
};

const STUBS = {
  express: { Router: () => fakeRouter },
  "./Auth.js": {
    requireAuth: () => (req, res, next) => next(),
    requireRole: (...roles) => {
      state.roleCalls.push(roles);
      const middleware = (req, res, next) => next();
      middleware.roles = roles;
      return middleware;
    },
  },
  "./CurrentCash.js": {
    normalizeBranch: (b) => String(b || "").trim(),
    clientLocalDateTime: () => "2026-12-15 10:00:00",
    parseClientDateTime: (v) => (typeof v === "string" ? v : null),
  },
  "./PaymentSchedule.js": schedule,
  "./Brokers.js": {
    refreshBrokerBalance: async () => {},
    resolveBrokerCreatedAt: (body) => ({ createdAt: (body && body.CreatedAt) || "2026-12-15 10:00:00" }),
    resolveChosenMovementDay: (body, user, createdAt) => ({ createdAt }),
  },
  "../db/brokerPayments.js": paymentsStub,
  "../db/brokerBills.js": brokerBillsStub,
  "./BrokerCutOff.js": {
    evaluateBrokerCutOff: async () => {
      state.cutOffEval += 1;
      return { changed: false, cutOff: false };
    },
  },
  "../Mail/brokerBilling.js": { sendPendingBills: async () => ({}), closePeriodNow: async () => ({}) },
  "../Mail/brokerBillMail.js": { sendBillMail: async () => ({ sent: true }) },
};
function loadModule(file, stubs) {
  const mod = { exports: {} };
  const CTX = { console, module: mod, exports: mod.exports, Buffer, process: { env: { BILLING_ENABLED: "1" } } };
  CTX.require = (id) => {
    if (!Object.prototype.hasOwnProperty.call(stubs, id)) {
      throw new Error("unexpected require: " + id);
    }
    return stubs[id];
  };
  vm.createContext(CTX);
  vm.runInContext(fs.readFileSync(file, "utf8"), CTX, { filename: file });
  return mod.exports;
}

const { createBrokerBillsRouter } = loadModule(serverFile("Requests", "BrokerBills.js"), STUBS);
createBrokerBillsRouter(db);

const BILL_PATH = "/brokers/:id/payments/:paymentId/bill";

function route(method, path) {
  const r = routes.find((x) => x.method === method && x.path === path);
  if (!r) throw new Error(`route ${method.toUpperCase()} ${path} not registered`);
  return r.handler;
}

async function call(method, path, { params = {}, body = {}, user = { role: "1", username: "admin" } } = {}) {
  const out = { status: 200, body: null };
  const res = {
    status(c) { out.status = c; return res; },
    json(b) { out.body = b; return res; },
  };
  await route(method, path)({ params, body, query: {}, user, brokerScope: null }, res);
  return out;
}

function reset() {
  state.payments = [
    // A manual top-up paid on 3 Dec, not connected to a bill yet.
    {
      id: 7,
      BrokerId: 1,
      Amount: 50,
      Type: "increase",
      Reason: "Top-up",
      Recipient: null,
      Author: "admin",
      Branch: "Office",
      Currency: "EUR",
      CreatedAt: "2026-12-03 10:00:00",
      MovementId: 31,
      BillId: null,
      BillingPeriodStart: "2026-12-01",
      BillingPeriodEnd: "2026-12-14",
      Deleted: 0,
    },
    // A hand-over already paid for a bill.
    {
      id: 8,
      BrokerId: 1,
      Amount: 100,
      Type: "handover",
      Reason: "Owner took it",
      Recipient: "Owner",
      Author: "admin",
      Branch: null,
      Currency: "EUR",
      CreatedAt: "2026-11-20 12:00:00",
      MovementId: 32,
      BillId: 10,
      BillingPeriodStart: "2026-11-15",
      BillingPeriodEnd: "2026-11-30",
      Deleted: 0,
    },
    // Another broker's payment.
    {
      id: 9,
      BrokerId: 2,
      Amount: 20,
      Type: "increase",
      Reason: "Top-up",
      Recipient: null,
      Author: "admin",
      Branch: "Office",
      Currency: "EUR",
      CreatedAt: "2026-12-03 10:00:00",
      MovementId: 33,
      BillId: null,
      BillingPeriodStart: "2026-12-01",
      BillingPeriodEnd: "2026-12-14",
      Deleted: 0,
    },
    // A soft-deleted payment of this broker.
    {
      id: 10,
      BrokerId: 1,
      Amount: 15,
      Type: "increase",
      Reason: "Deleted",
      Recipient: null,
      Author: "admin",
      Branch: "Office",
      Currency: "EUR",
      CreatedAt: "2026-12-02 10:00:00",
      MovementId: 34,
      BillId: null,
      BillingPeriodStart: "2026-12-01",
      BillingPeriodEnd: "2026-12-14",
      Deleted: 1,
    },
  ];
  state.bills = [
    { id: 10, brokerId: 1, periodStart: "2026-11-15", periodEnd: "2026-11-30", amount: 100, status: "paid" },
    { id: 11, brokerId: 1, periodStart: "2026-12-01", periodEnd: "2026-12-14", amount: 60, status: "open" },
    { id: 12, brokerId: 1, periodStart: "2026-12-15", periodEnd: "2026-12-31", amount: 159, status: "open" },
    { id: 13, brokerId: 2, periodStart: "2026-12-01", periodEnd: "2026-12-14", amount: 20, status: "open" },
  ];
  state.updates = [];
  state.roleCalls = [];
  state.cutOffEval = 0;
}

console.log("Broker payment -> bill link (PUT /brokers/:id/payments/:paymentId/bill)");
(async () => {
  await check("the route is admin-only", async () => {
    reset();
    const r = routes.find((x) => x.method === "put" && x.path === BILL_PATH);
    ok(r, "the route is registered");
    ok(
      (r.guards || []).some(
        (g) => Array.isArray(g.roles) && g.roles.length === 1 && g.roles[0] === 1
      ),
      "requireRole(1) guards the route"
    );
  });

  await check("a payment is connected to a bill and takes the bill's period", async () => {
    reset();
    // Paid on 3 Dec (period 1-14 Dec) but connected to the 15-31 Dec bill.
    const r = await call("put", BILL_PATH, {
      params: { id: "1", paymentId: "7" },
      body: { billId: 12 },
    });
    eq(r.status, 200, "ok");
    eq(r.body.payment, {
      id: 7,
      brokerId: 1,
      billId: 12,
      periodStart: "2026-12-15",
      periodEnd: "2026-12-31",
    }, "the link and the bill's period come back");
    const row = state.payments.find((x) => x.id === 7);
    eq(row.BillId, 12, "BillId stored on the payment");
    eq(row.BillingPeriodStart, "2026-12-15", "period follows the bill");
    eq(row.BillingPeriodEnd, "2026-12-31", "period end follows the bill");
    // The money itself is untouched.
    eq([row.Amount, row.Type, row.CreatedAt], [50, "increase", "2026-12-03 10:00:00"], "the payment's money never changes");
    eq(state.updates.length, 1, "one update");
    eq(state.updates[0].params, [12, "2026-12-15", "2026-12-31", 7], "update parameters");
    eq(state.cutOffEval, 1, "the automatic cut-off is re-evaluated after the link");
  });

  await check("the capitalised BillId is accepted like the lowercase one", async () => {
    reset();
    const r = await call("put", BILL_PATH, {
      params: { id: "1", paymentId: "7" },
      body: { BillId: "11" },
    });
    eq(r.status, 200, "ok");
    eq(r.body.payment.billId, 11, "connected");
    eq(state.payments.find((x) => x.id === 7).BillId, 11, "stored");
  });

  await check("a payment can be moved from one bill to another", async () => {
    reset();
    // Payment 8 is connected to bill 10 (15-30 Nov); move it to bill 11.
    const r = await call("put", BILL_PATH, {
      params: { id: "1", paymentId: "8" },
      body: { billId: 11 },
    });
    eq(r.status, 200, "ok");
    eq(r.body.payment, {
      id: 8,
      brokerId: 1,
      billId: 11,
      periodStart: "2026-12-01",
      periodEnd: "2026-12-14",
    }, "moved to bill 11's period");
    const row = state.payments.find((x) => x.id === 8);
    eq([row.BillId, row.BillingPeriodStart, row.BillingPeriodEnd], [11, "2026-12-01", "2026-12-14"], "stored");
  });

  await check("a payment is disconnected with billId: null and returns to its own day's period", async () => {
    reset();
    // Payment 8 (paid 20 Nov, period 15-30 Nov) is connected to bill 10.
    const r = await call("put", BILL_PATH, {
      params: { id: "1", paymentId: "8" },
      body: { billId: null },
    });
    eq(r.status, 200, "ok");
    eq(r.body.payment, {
      id: 8,
      brokerId: 1,
      billId: null,
      periodStart: "2026-11-15",
      periodEnd: "2026-11-30",
    }, "no bill, back to the period of the payment's own day");
    const row = state.payments.find((x) => x.id === 8);
    eq([row.BillId, row.BillingPeriodStart, row.BillingPeriodEnd], [null, "2026-11-15", "2026-11-30"], "stored");
    eq(state.updates[0].sql.includes("BillId = NULL"), true, "the SQL clears BillId");
  });

  await check("an empty billId disconnects the payment as well", async () => {
    reset();
    const r = await call("put", BILL_PATH, {
      params: { id: "1", paymentId: "8" },
      body: { billId: "" },
    });
    eq(r.status, 200, "ok");
    eq(r.body.payment.billId, null, "disconnected");
    eq(state.payments.find((x) => x.id === 8).BillId, null, "stored");
  });

  await check("a payment of another broker or a deleted one is not found", async () => {
    reset();
    const other = await call("put", BILL_PATH, {
      params: { id: "1", paymentId: "9" },
      body: { billId: 11 },
    });
    eq([other.status, other.body.error], [404, "Payment not found"], "another broker's payment");
    const gone = await call("put", BILL_PATH, {
      params: { id: "1", paymentId: "10" },
      body: { billId: 11 },
    });
    eq([gone.status, gone.body.error], [404, "Payment not found"], "a soft-deleted payment");
    const missing = await call("put", BILL_PATH, {
      params: { id: "1", paymentId: "999" },
      body: { billId: 11 },
    });
    eq(missing.status, 404, "unknown payment");
    eq(state.updates.length, 0, "nothing was written");
  });

  await check("a bill of another broker or an unknown one is refused", async () => {
    reset();
    const otherBill = await call("put", BILL_PATH, {
      params: { id: "1", paymentId: "7" },
      body: { billId: 13 },
    });
    eq([otherBill.status, otherBill.body.error], [404, "Bill not found"], "another broker's bill");
    const missing = await call("put", BILL_PATH, {
      params: { id: "1", paymentId: "7" },
      body: { billId: 999 },
    });
    eq([missing.status, missing.body.error], [404, "Bill not found"], "unknown bill");
    eq(state.updates.length, 0, "nothing was written");
    eq(state.payments.find((x) => x.id === 7).BillId, null, "the payment stays as it was");
  });

  await check("malformed ids and bill ids are refused", async () => {
    reset();
    for (const [params, body, label] of [
      [{ id: "x", paymentId: "7" }, { billId: 11 }, "bad broker id"],
      [{ id: "1", paymentId: "0" }, { billId: 11 }, "bad payment id"],
      [{ id: "1", paymentId: "7" }, { billId: "abc" }, "bad bill id"],
    ]) {
      const r = await call("put", BILL_PATH, { params, body });
      eq(r.status, 400, label);
      ok(r.body.error, label + " has a message");
    }
    eq(state.updates.length, 0, "nothing was written");
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();


