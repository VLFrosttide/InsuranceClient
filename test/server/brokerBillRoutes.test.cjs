"use strict";

// Node test for the broker bill ROUTES: employees get totals only, the unpaid
// listing, and paying one bill (branch cash = outstanding, handover = credit on
// the oldest bill, credit = existing handover credit on the oldest bill).
//
// Loads the REAL InsuranceServer/Requests/BrokerBills.js in a vm with stubbed
// database/mail modules (like test/server/brokerHandover.test.cjs).
//
// Run with:  node test/server/brokerBillRoutes.test.cjs   (or: npm test)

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
const schedule = require(serverFile("Requests", "PaymentSchedule.js"));

// --- fakes ------------------------------------------------------------------
const routes = [];
const fakeRouter = {
  get: (...args) => routes.push({ method: "get", path: args[0], handler: args[args.length - 1] }),
  post: (...args) => routes.push({ method: "post", path: args[0], handler: args[args.length - 1] }),
  put: (...args) => routes.push({ method: "put", path: args[0], handler: args[args.length - 1] }),
  patch: (...args) => routes.push({ method: "patch", path: args[0], handler: args[args.length - 1] }),
  delete: (...args) => routes.push({ method: "delete", path: args[0], handler: args[args.length - 1] }),
};

const state = {
  brokers: [
    { id: 1, Name: "Alpha", Code: "A1", CashBalance: -100, ParentBrokerId: null, CutOff: 0, BillCutOff: 0, BillCutOffAt: null },
  ],
  bills: [],
  creditAvailable: 0,
  payments: [],
  credits: [],
  paidMarks: [],
  applied: [],
  markPaidResult: 1,
  applyResult: null,
  batchBill: null,
  documentLines: [],
  emailed: [],
  sentMails: [],
  targetEmails: undefined,
  balanceRows: null,
  skips: [],
  cutOffEval: 0,
};

function openBill(id, periodStart, amount, extra = {}) {
  return {
    id,
    brokerId: 1,
    periodStart,
    periodEnd: periodStart < "2026-12-01" ? "2026-11-30" : "2026-12-14",
    currency: "EUR",
    amount,
    creditApplied: 0,
    status: "open",
    breakdown: [{ type: "Automobile", count: 5, annulled: 1, sum: amount }],
    byDuration: [{ duration: 90, count: 10, annulled: 0, sum: amount }],
    refunds: [{ policyNumber: "1", amount: 10 }],
    revivals: [],
    annulments: [],
    chargesBack: [],
    sub: { charged: amount, paidToUs: 90, profit: 10 },
    costToUs: 90,
    profit: 10,
    charges: amount + 10,
    refund: 10,
    carriedOver: 0,
    credit: 0,
    policyCount: 5,
    annulledCount: 1,
    originalAmount: null,
    adjustReason: "",
    emails: ["billing@example.com"],
    ...extra,
  };
}

const brokerBillsStub = {
  ...realBills,
  ensureBillTable: async () => {},
  loadBills: async (_conn, brokerId, options = {}) => {
    const all = state.bills.filter((b) => b.brokerId === Number(brokerId));
    const scoped = options.status ? all.filter((b) => b.status === options.status) : all;
    return scoped.slice().sort((a, b) => String(b.periodStart).localeCompare(String(a.periodStart)));
  },
  availableBillCredit: async () => state.creditAvailable,
  markBillPaid: async (conn, billId, info) => {
    state.paidMarks.push({ billId, info });
    return state.markPaidResult;
  },
  addBillCredit: async (conn, brokerId, amount, meta) => {
    state.credits.push({ brokerId, amount, meta });
    return { id: 1, amount };
  },
  applyBillCredit: async (conn, brokerId, options) => {
    state.applied.push({ brokerId, options });
    if (state.applyResult) return state.applyResult;
    const bill = state.bills.find((b) => b.id === Number(options.billId));
    const due = bill ? Math.max(0, bill.amount - (bill.creditApplied || 0)) : 0;
    return {
      applied: due,
      paid: true,
      bill: { id: options.billId, creditApplied: bill ? bill.amount : 0, outstanding: 0, paid: true },
      remainingCredit: 0,
      reason: null,
    };
  },
  loadMailTarget: async () => ({
    name: "Alpha",
    recipientName: "Alpha",
    code: "A1",
    emails:
      state.targetEmails === undefined
        ? ["billing@example.com"]
        : state.targetEmails,
    subWithoutParent: false,
  }),
  createBill: async () =>
    state.batchBill ? { created: true, bill: state.batchBill } : { created: true, bill: null },
  loadBillDocumentLines: async () => state.documentLines || [],
  markBillEmailed: async (conn, billId, info) => {
    state.emailed.push({ billId, info });
    if (state.batchBill && Number(state.batchBill.id) === Number(billId)) {
      state.batchBill.emailedAt = "2026-12-15 12:00:00";
    }
  },
  markBillMailFailed: async () => {},
  loadBill: async (_conn, brokerId, billId) =>
    state.bills.find(
      (b) => Number(b.brokerId) === Number(brokerId) && Number(b.id) === Number(billId)
    ) || null,
  setBillCutOffSkipped: async (_conn, billId, skipped) => {
    const bill = state.bills.find((b) => Number(b.id) === Number(billId));
    if (!bill || bill.status !== "open") return 0;
    state.skips.push({ billId: Number(billId), skipped: Boolean(skipped) });
    bill.cutOffSkipped = Boolean(skipped);
    return 1;
  },
};

const db = {
  query: async (sql, params = []) => {
    const s = String(sql).replace(/\s+/g, " ").trim();
    if (s.startsWith("SELECT id, Name, Code, CashBalance FROM brokers WHERE id = ?")) {
      return [state.brokers.filter((b) => b.id === Number(params[0]))];
    }
    if (s.startsWith("SELECT id FROM brokers WHERE id = ?")) {
      const row = state.brokers.find((b) => b.id === Number(params[0]));
      return [row ? [{ id: row.id }] : []];
    }
    if (s.startsWith("SELECT id, Name, Code, ParentBrokerId, CutOff, BillCutOff, BillCutOffAt FROM brokers")) {
      return [state.brokers];
    }
    if (s.startsWith("SELECT DISTINCT BrokerId FROM broker_bills")) {
      const ids = [...new Set(state.bills.filter((b) => b.status === "open" && b.amount > 0).map((b) => b.brokerId))];
      return [ids.map((BrokerId) => ({ BrokerId }))];
    }
    if (s.startsWith("SELECT b.id, b.Name, b.Code, b.CashBalance, b.ParentBrokerId,")) {
      if (state.balanceRows) return [state.balanceRows];
      return [
        state.brokers.map((b) => ({
          ...b,
          AfterAmount: 0,
        })),
      ];
    }
    if (s.startsWith("UPDATE brokers SET CashBalance")) return [{ affectedRows: 1 }];
    throw new Error("unexpected SQL: " + s);
  },
  withTransaction: async (fn) => fn(db),
};

const STUBS = {
  express: { Router: () => fakeRouter },
  "./Auth.js": {
    requireAuth: () => (req, res, next) => next(),
    requireRole: () => (req, res, next) => next(),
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
    resolveChosenMovementDay: (body, user, createdAt, label) => {
      if (body && body.date) {
        if (String(user && user.role) !== "1") {
          return { status: 403, error: `Only an admin can record ${label} on an earlier date` };
        }
        return { createdAt: `${body.date} ${body.time || "10:00:00"}`, changed: true };
      }
      return { createdAt };
    },
  },
  "../db/brokerPayments.js": {
    ensureBrokerPaymentsTable: async () => {},
    recordBrokerPayment: async (conn, brokerId, amount, type, meta = {}) => {
      state.payments.push({ brokerId, amount, type, meta });
      return { id: 1, amount };
    },
  },
  "../db/brokerBills.js": brokerBillsStub,
  "../Mail/brokerBilling.js": { sendPendingBills: async () => ({}), closePeriodNow: async () => ({}) },
  "../Mail/brokerBillMail.js": {
    sendBillMail: async (input) => {
      state.sentMails.push(input);
      return { sent: true };
    },
  },
  "./BrokerCutOff.js": {
    evaluateBrokerCutOff: async () => {
      state.cutOffEval += 1;
      return { changed: true, cutOff: false };
    },
  },
  "../Users/websocket.js": { notifyBrokerBalanceChanged: () => {} },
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

function route(method, path) {
  const r = routes.find((x) => x.method === method && x.path === path);
  if (!r) throw new Error(`route ${method.toUpperCase()} ${path} not registered`);
  return r.handler;
}

async function call(method, path, { params = {}, body = {}, query = {}, user = { role: "1", username: "admin" } } = {}) {
  const out = { status: 200, body: null };
  const res = {
    status(c) { out.status = c; return res; },
    json(b) { out.body = b; return res; },
  };
  await route(method, path)({ params, body, query, user, brokerScope: null }, res);
  return out;
}

function reset() {
  state.bills = [
    openBill(11, "2026-12-01", 60),
    openBill(10, "2026-11-15", 100, { creditApplied: 20 }),
  ];
  state.creditAvailable = 0;
  state.payments = [];
  state.credits = [];
  state.paidMarks = [];
  state.applied = [];
  state.markPaidResult = 1;
  state.applyResult = null;
  state.batchBill = null;
  state.documentLines = [];
  state.emailed = [];
  state.sentMails = [];
  state.targetEmails = undefined;
  state.balanceRows = null;
  state.skips = [];
  state.cutOffEval = 0;
}

console.log("Broker bill routes - roles, unpaid listing, payment methods");

(async () => {
  await check("the unpaid list gives employees totals only and admins the breakdown", async () => {
    reset();
    const admin = await call("get", "/brokers/bills/unpaid", { user: { role: "1", username: "admin" } });
    eq(admin.status, 200, "admin ok");
    eq(admin.body.brokers.length, 1, "one broker");
    const adminBill = admin.body.brokers[0].bills.find((b) => b.id === 10);
    ok(adminBill.breakdownInfo, "admin gets the quick breakdown");
    eq(adminBill.breakdownInfo.byDuration, [{ duration: 90, count: 10, annulled: 0, sum: 100 }], "duration rows");
    eq(adminBill.breakdownInfo.annulled, 1, "annulled count");
    eq(adminBill.dueBy, "2026-12-03", "15 Nov bill is due 3 Dec (72 hours)");
    eq(adminBill.outstanding, 80, "outstanding = amount - credit applied");
    eq(
      admin.body.brokers[0].bills.find((b) => b.id === 11).dueBy,
      "2026-12-17",
      "1-14 Dec bill is due 17 Dec (72 hours)"
    );

    const worker = await call("get", "/brokers/bills/unpaid", { user: { role: "2", username: "worker" } });
    eq(worker.status, 200, "worker ok");
    const workerBill = worker.body.brokers[0].bills.find((b) => b.id === 10);
    eq(workerBill.amount, 80, "employee sees the total due");
    ok(!("breakdownInfo" in workerBill), "no breakdown for an employee");
    ok(!("byDuration" in workerBill), "no duration breakdown for an employee");
    ok(!("refunds" in workerBill), "no refunds for an employee");
    ok(!("sub" in workerBill), "no sub-broker figures for an employee");
    ok(!("creditApplied" in workerBill), "no internal credit breakdown for an employee");
    eq(worker.body.brokers[0].oldestBillId, 10, "oldest bill named");
  });

  await check("the list holds every live broker - one with no open bill has nothing to pay", async () => {
    reset();
    state.brokers.push({
      id: 2,
      Name: "Beta",
      Code: "B2",
      CashBalance: 0,
      ParentBrokerId: null,
      CutOff: 0,
      BillCutOff: 0,
      BillCutOffAt: null,
    });
    try {
      for (const user of [
        { role: "1", username: "admin" },
        { role: "2", username: "worker" },
      ]) {
        const res = await call("get", "/brokers/bills/unpaid", { user });
        eq(res.status, 200, "ok for " + user.role);
        eq(
          res.body.brokers.map((b) => b.brokerId),
          [1, 2],
          "the broker with a bill comes first, the one without after it"
        );
        const beta = res.body.brokers.find((b) => b.brokerId === 2);
        eq(beta.name, "Beta", "the broker without a bill is still named");
        eq(beta.bills, [], "no bills to pay");
        eq(beta.billCount, 0, "bill count 0");
        eq(beta.oldestBillId, null, "no oldest bill");
        eq(beta.outstanding, 0, "nothing owed by it");
        eq(beta.creditAvailable, 0, "no credit to spend without a bill");
        eq(res.body.outstanding.brokers, 1, "only the broker with a bill counts");
        eq(res.body.outstanding.total, 140, "only the bills' outstanding");
        const alpha = res.body.brokers.find((b) => b.brokerId === 1);
        eq(alpha.bills.length, 2, "the broker with bills still carries them");
      }
    } finally {
      state.brokers.pop();
    }
  });

  await check("GET /brokers/:id/bills is stripped for an employee and full for an admin", async () => {
    reset();
    const worker = await call("get", "/brokers/:id/bills", { params: { id: "1" }, user: { role: "2", username: "worker" } });
    eq(worker.status, 200, "ok");
    ok(!("breakdown" in worker.body.bills[0]), "employee bill has no breakdown");
    ok(!("breakdownInfo" in worker.body.bills[0]), "employee bill has no breakdownInfo");
    eq(worker.body.outstanding.total, 140, "total owed 60 + 80");
    const admin = await call("get", "/brokers/:id/bills", { params: { id: "1" }, user: { role: "1", username: "admin" } });
    ok(Array.isArray(admin.body.bills.find((b) => b.id === 10).byDuration), "admin sees byDuration");
  });

  await check("handover requires a recipient and pays the selected bill", async () => {
    reset();
    const missing = await call("post", "/brokers/:id/bills/:billId/pay", {
      params: { id: "1", billId: "10" },
      body: { paymentType: "handover", branch: "Office" },
    });
    eq(missing.status, 400, "recipient required");
    eq(missing.body.error, "recipient is required", "clear message");
    eq(state.payments.length, 0, "nothing recorded");

    const workerBackdate = await call("post", "/brokers/:id/bills/:billId/pay", {
      params: { id: "1", billId: "10" },
      body: { paymentType: "handover", Recipient: "Boss", date: "2026-12-14" },
      user: { role: "2", username: "worker" },
    });
    eq(workerBackdate.status, 403, "a worker cannot backdate");
  });

  await check("any open bill is paid on its own - never merged, never all at once", async () => {
    reset();
    // The NEWER bill can be paid by handover on its own: the older open bill is
    // left exactly as it was, with its own amount still due.
    const newer = await call("post", "/brokers/:id/bills/:billId/pay", {
      params: { id: "1", billId: "11" },
      body: { paymentType: "handover", Recipient: "Boss" },
    });
    eq(newer.status, 200, "the newer bill is paid");
    eq(newer.body.total, 60, "only its own outstanding");
    eq(state.payments.length, 1, "one payment row");
    eq(state.payments[0].amount, 60, "the selected bill's amount only");
    eq(state.payments[0].meta.billId, 11, "payment tied to the bill");
    eq(state.payments[0].meta.billingPeriodStart, "2026-12-01", "and its billing period start");
    eq(state.payments[0].meta.billingPeriodEnd, "2026-12-14", "and its billing period end");
    eq(state.applied.length, 1, "the credit went to one bill");
    eq(state.applied[0].options.billId, 11, "the selected bill");
    eq(state.paidMarks.length, 0, "the other bill was not marked paid");

    // A bill that is no longer open is refused instead of paying a different one.
    const gone = await call("post", "/brokers/:id/bills/:billId/pay", {
      params: { id: "1", billId: "99" },
      body: { paymentType: "increase", branch: "Office" },
    });
    eq(gone.status, 400, "unknown bill refused");
    eq(gone.body.error, "This bill is no longer open for payment", "clear message");

    // There is no bulk pay-all route any more.
    ok(
      !routes.find((r) => r.method === "post" && r.path === "/brokers/:id/bills/pay"),
      "no pay-all route"
    );
  });

  await check("handover on the oldest bill records a handover payment (no branch) + credit", async () => {
    reset();
    const res = await call("post", "/brokers/:id/bills/:billId/pay", {
      params: { id: "1", billId: "10" },
      body: { paymentType: "handover", Recipient: "The Owner", branch: "ignored", CreatedAt: "2026-12-15 11:00:00" },
    });
    eq(res.status, 200, "paid");
    eq(res.body.paymentType, "handover", "payment type");
    eq(res.body.recipient, "The Owner", "recipient echoed");
    eq(res.body.total, 80, "outstanding (100 - 20 credit) was handed over");
    eq(state.payments.length, 1, "one payment row");
    eq(state.payments[0].type, "handover", "handover payment");
    eq(state.payments[0].amount, 80, "amount is the outstanding");
    eq(state.payments[0].meta.recipient, "The Owner", "recipient stored");
    ok(!("branch" in state.payments[0].meta), "a handover never carries a branch");
    eq(state.credits.length, 1, "credit added");
    eq(state.credits[0].amount, 80, "credit = handover amount");
    eq(state.applied.length, 1, "credit spent on the oldest bill");
    eq(state.applied[0].options.billId, 10, "oldest bill targeted");
    eq(res.body.paid.length, 1, "one paid bill");
    eq(res.body.paid[0].status, "paid", "marked paid");
  });

  await check("branch cash pays the outstanding amount of the selected bill", async () => {
    reset();
    const res = await call("post", "/brokers/:id/bills/:billId/pay", {
      params: { id: "1", billId: "11" },
      body: { paymentType: "increase", branch: "Office Harmanli" },
      user: { role: "2", username: "worker" },
    });
    eq(res.status, 200, "paid");
    eq(state.paidMarks.length, 1, "bill marked paid");
    eq(state.paidMarks[0].billId, 11, "selected bill (cash can pay any open bill)");
    eq(state.paidMarks[0].info.paymentType, "increase", "increase type");
    eq(state.paidMarks[0].info.branch, "Office Harmanli", "branch stored");
    eq(state.payments.length, 1, "payment row");
    eq(state.payments[0].type, "increase", "increase payment");
    eq(state.payments[0].amount, 60, "full outstanding of bill 11");
    eq(state.payments[0].meta.branch, "Office Harmanli", "branch on payment");
    eq(state.payments[0].meta.billId, 11, "payment tied to the bill");
    eq(state.payments[0].meta.billingPeriodStart, "2026-12-01", "billing period start");
    eq(state.payments[0].meta.billingPeriodEnd, "2026-12-14", "billing period end");
    eq(res.body.total, 60, "total");
    eq(res.body.creditKept, 0, "nothing above the bill, no credit kept");
  });

  await check("a payment may be more than the bill - the excess stays as credit", async () => {
    reset();
    // Bill 11 asks for 60; the broker hands over 200 at the branch - the other
    // 140 stays on the broker's balance as credit for the next bill.
    const cash = await call("post", "/brokers/:id/bills/:billId/pay", {
      params: { id: "1", billId: "11" },
      body: { paymentType: "increase", branch: "Office Harmanli", amount: 200 },
      user: { role: "2", username: "worker" },
    });
    eq(cash.status, 200, "paid");
    eq(cash.body.total, 200, "the whole amount received is recorded");
    eq(cash.body.creditKept, 140, "what the bill did not need stays as credit");
    eq(state.payments.length, 1, "one payment row");
    eq(state.payments[0].amount, 200, "the payment carries the whole amount");
    eq(state.payments[0].type, "increase", "increase payment");
    eq(state.payments[0].meta.billId, 11, "tied to the selected bill");
    eq(state.paidMarks[0].billId, 11, "the bill is settled");
    eq(state.paidMarks[0].info.paymentType, "increase", "increase type");

    reset();
    // A handover above the bill adds the whole amount as credit; the selected
    // bill spends what it owes and the rest stays available for the next one.
    const handover = await call("post", "/brokers/:id/bills/:billId/pay", {
      params: { id: "1", billId: "11" },
      body: { paymentType: "handover", Recipient: "The Owner", amount: "200" },
      user: { role: "2", username: "worker" },
    });
    eq(handover.status, 200, "paid");
    eq(handover.body.total, 200, "the whole amount received");
    eq(handover.body.creditKept, 140, "excess kept as credit");
    eq(state.payments.length, 1, "one payment row");
    eq(state.payments[0].amount, 200, "handover payment of the whole amount");
    eq(state.credits.length, 1, "credit added");
    eq(state.credits[0].amount, 200, "credit of the whole amount");
    eq(state.applied.length, 1, "spent on the selected bill");
    eq(state.applied[0].options.billId, 11, "selected bill targeted");
  });

  await check("an amount below what is left to pay (or not a number) is refused", async () => {
    reset();
    // Bill 10 has 80 outstanding (100 - 20 credit already applied).
    const low = await call("post", "/brokers/:id/bills/:billId/pay", {
      params: { id: "1", billId: "10" },
      body: { paymentType: "increase", branch: "Office", amount: 50 },
    });
    eq(low.status, 400, "a partial payment is refused");
    eq(low.body.error, "amount is below what is left to pay", "clear message");
    eq(state.payments.length, 0, "no money recorded");
    eq(state.paidMarks.length, 0, "the bill is not marked paid");

    const bad = await call("post", "/brokers/:id/bills/:billId/pay", {
      params: { id: "1", billId: "10" },
      body: { paymentType: "handover", Recipient: "Boss", amount: "abc" },
    });
    eq(bad.status, 400, "not a number");
    eq(bad.body.error, "amount must be a positive number", "positive number");
    eq(state.payments.length, 0, "nothing recorded");

    // The minimum itself is fine and keeps no credit.
    const exact = await call("post", "/brokers/:id/bills/:billId/pay", {
      params: { id: "1", billId: "10" },
      body: { paymentType: "increase", branch: "Office", amount: 80 },
    });
    eq(exact.status, 200, "the outstanding itself is accepted");
    eq(exact.body.total, 80, "full outstanding");
    eq(exact.body.creditKept, 0, "no credit kept");
    eq(state.payments[0].amount, 80, "the outstanding");

    // `credit` moves no new money, so it takes no amount (it is ignored).
    reset();
    state.creditAvailable = 30;
    state.applyResult = {
      applied: 30,
      paid: false,
      bill: { id: 10, creditApplied: 50, outstanding: 50, paid: false },
      remainingCredit: 0,
      reason: null,
    };
    const credit = await call("post", "/brokers/:id/bills/:billId/pay", {
      params: { id: "1", billId: "10" },
      body: { paymentType: "credit", amount: 500 },
      user: { role: "2", username: "worker" },
    });
    eq(credit.status, 200, "credit applied");
    eq(credit.body.total, 0, "no money moved");
    eq(credit.body.creditKept, 0, "nothing kept as credit");
    eq(state.payments.length, 0, "no new payment row");
  });

  await check("existing handover credit can pay the oldest bill without a new payment", async () => {
    reset();
    const none = await call("post", "/brokers/:id/bills/:billId/pay", {
      params: { id: "1", billId: "10" },
      body: { paymentType: "credit" },
      user: { role: "2", username: "worker" },
    });
    eq(none.status, 400, "no credit refused");
    eq(none.body.error, "No handover credit available", "message");

    state.creditAvailable = 30;
    state.applyResult = {
      applied: 30,
      paid: false,
      bill: { id: 10, creditApplied: 50, outstanding: 50, paid: false },
      remainingCredit: 0,
      reason: null,
    };
    const partial = await call("post", "/brokers/:id/bills/:billId/pay", {
      params: { id: "1", billId: "10" },
      body: { paymentType: "credit" },
      user: { role: "2", username: "worker" },
    });
    eq(partial.status, 200, "credit applied");
    eq(partial.body.creditUsed, 30, "credit used reported");
    eq(partial.body.total, 0, "no money moved");
    eq(state.payments.length, 0, "no new payment row");
    eq(state.applied[0].options.billId, 10, "oldest bill targeted");
    eq(partial.body.paid.length, 0, "partial credit does not mark the bill paid");
    eq(partial.body.bills.find((b) => b.id === 10).byDuration, undefined, "worker response stays stripped");
  });

  await check("an admin may backdate a handover payment", async () => {
    reset();
    const res = await call("post", "/brokers/:id/bills/:billId/pay", {
      params: { id: "1", billId: "10" },
      body: { paymentType: "handover", Recipient: "The Owner", date: "2026-12-14", time: "09:30:00" },
      user: { role: "1", username: "admin" },
    });
    eq(res.status, 200, "paid");
    eq(res.body.paidAt, "2026-12-14 09:30:00", "backdated timestamp used");
    eq(state.payments[0].meta.createdAt, "2026-12-14 09:30:00", "payment stamped with the picked moment");
  });

  await check("the negative-balance batch is a dry run unless send is true, and mails billing addresses only", async () => {
    reset();
    state.balanceRows = [
      { id: 1, Name: "Alpha", Code: "A1", CashBalance: -100, ParentBrokerId: null, CutOff: 0, BillCutOff: 0, AfterAmount: 0 },
      { id: 2, Name: "Beta", Code: "B1", CashBalance: 100, ParentBrokerId: null, CutOff: 0, BillCutOff: 0, AfterAmount: 0 },
    ];
    state.batchBill = { id: 77, status: "open", amount: 120, emailedAt: null, currency: "EUR" };
    state.targetEmails = ["bills@broker.example"];
    state.documentLines = [{ policyNumber: "P1", amount: 120 }];

    const dry = await call("post", "/brokers/bills/send-negative", {
      body: { asOf: "2026-12-14" },
      user: { role: "1", username: "admin" },
    });
    eq(dry.status, 200, "dry run ok");
    eq(dry.body.dryRun, true, "default is a dry run");
    eq(dry.body.period.periodStart, "2026-12-01", "1 Dec period");
    eq(dry.body.period.periodEnd, "2026-12-14", "through 14 Dec");
    eq(dry.body.negativeBrokers, 1, "only the negative broker is selected");
    const dryRow = dry.body.results[0];
    eq(dryRow.brokerId, 1, "Alpha");
    eq(dryRow.balanceAt, -100, "balance at the end of 14 Dec");
    eq(dryRow.emails, ["bills@broker.example"], "billing email listed");
    eq(dryRow.mailed, false, "nothing mailed on a dry run");
    eq(state.sentMails.length, 0, "no mail sent");

    const sent = await call("post", "/brokers/bills/send-negative", {
      body: { asOf: "2026-12-14", send: true },
      user: { role: "1", username: "admin" },
    });
    eq(sent.status, 200, "send ok");
    eq(sent.body.mailed, 1, "one bill mailed");
    eq(state.sentMails.length, 1, "one send");
    eq(state.sentMails[0].emails, ["bills@broker.example"], "only the billing address got the bill");
    eq(state.sentMails[0].lines, [{ policyNumber: "P1", amount: 120 }], "the period's insurances are attached");
    eq(state.sentMails[0].bill.id, 77, "the period bill mailed");
    eq(state.emailed.length, 1, "bill marked emailed");

    // Already emailed: skipped unless resend.
    const again = await call("post", "/brokers/bills/send-negative", {
      body: { asOf: "2026-12-14", send: true },
      user: { role: "1", username: "admin" },
    });
    eq(again.body.results[0].skipped, "already emailed", "no duplicate mail");
    eq(state.sentMails.length, 1, "still one send");
  });

  await check("skip cutoff is one-time per bill and re-evaluates the cut-off", async () => {
    reset();
    const res = await call("post", "/brokers/:id/bills/:billId/skip-cutoff", {
      params: { id: "1", billId: "10" },
      body: {},
      user: { role: "2", username: "worker" },
    });
    eq(res.status, 200, "skipped");
    eq(state.skips, [{ billId: 10, skipped: true }], "flag set on the selected bill");
    eq(res.body.bill.cutOffSkipped, true, "bill returned with the flag");
    eq(res.body.bill.byDuration, undefined, "employee response stays stripped");
    eq(state.cutOffEval, 1, "cut-off re-evaluated");
    eq(
      Boolean(state.bills.find((b) => b.id === 11).cutOffSkipped),
      false,
      "the other/next bill is not skipped"
    );

    state.bills.find((b) => b.id === 11).status = "carried";
    const refused = await call("post", "/brokers/:id/bills/:billId/skip-cutoff", {
      params: { id: "1", billId: "11" },
      body: {},
      user: { role: "2", username: "worker" },
    });
    eq(refused.status, 400, "only an open bill can skip");
    eq(refused.body.error, "Only an unpaid bill can skip the cut-off", "message");
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
