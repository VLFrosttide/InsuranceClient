"use strict";

// Server test for the annulment DECISION (InsuranceServer/Requests/TierEndpoints.js):
//
//   * a worker only REQUESTS an annulment (POST /insurances/:blanc/annul): no
//     tax, no fault and no money move - the policy keeps counting as active;
//   * GET /admin/annulments lists those requests, with the author's payroll card
//     so the admin knows whose salary the tax would be docked from;
//   * POST /admin/annulments/:blanc decides: the tax and the fault are stored,
//     the whole price is refunded through the policy's channel (only a
//     BROKER's tax is kept back), and an EMPLOYEE-fault decision writes the tax
//     as a payroll mistake described by the blanc number (the Employees tab then
//     shows it under that person) - the tax never stays in the cash drawer;
//   * a no-fault or broker-fault decision docks nobody;
//   * DELETE /admin/annulments/:blanc refuses the request without touching money.
//
// Like the other server tests this loads the REAL server file in a vm with its
// requires stubbed, then calls the handlers with a fake req/res and a small
// in-memory database.
//
// Run with:  node test/server/annulmentDecision.test.cjs   (or: npm test)

const fs = require("fs");
const vm = require("vm");
const { serverFile } = require("../serverPath.cjs");

const TIER_JS = serverFile("Requests", "TierEndpoints.js");
const PAYROLL_JS = serverFile("Requests", "Payroll.js");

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
  if (a !== b)
    throw new Error((msg || "values differ") + ` (got ${a}, want ${b})`);
}
function ok(cond, msg) {
  if (!cond) throw new Error(msg || "expected truthy");
}

// --- fakes -------------------------------------------------------------------
const routes = [];
const fakeRouter = {
  get: (path, ...handlers) => routes.push({ method: "get", path, handlers }),
  post: (path, ...handlers) => routes.push({ method: "post", path, handlers }),
  put: (path, ...handlers) => routes.push({ method: "put", path, handlers }),
  patch: (path, ...handlers) => routes.push({ method: "patch", path, handlers }),
  delete: (path, ...handlers) => routes.push({ method: "delete", path, handlers }),
  use: () => {},
};

// What the fake database holds. One outstanding policy is enough: every check
// starts from a fresh fixture.
let policy = null;
let users = [];
let payroll = [];
let periods = [];
let mistakes = [];
let queries = [];
let nextMistakeId = 500;
let requestDocumentsByRequest = new Map();
let policyDocumentsByBlanc = new Map();

// The money helpers are stubs, so the checks assert exactly which movements the
// endpoint asks for.
const movements = [];
const brokerRestores = [];

function toDecimal(value) {
  if (value === undefined || value === null || value === "") return null;
  const n =
    typeof value === "number"
      ? value
      : parseFloat(String(value).replace(",", "."));
  if (!Number.isFinite(n)) return null;
  return Math.round(n * 100) / 100;
}

function checkPositive(amount, reason) {
  const decimal = toDecimal(amount);
  if (decimal === null || decimal <= 0) {
    throw new Error("amount must be a positive number");
  }
  if (typeof reason !== "string" || !reason.trim()) {
    throw new Error("reason is required");
  }
  return decimal;
}

// A calendar day `days` away from today, local time like the server.
function dayOffset(days) {
  const d = new Date();
  d.setDate(d.getDate() + days);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// The LAST day of the salary month that is already behind us. A salary month is
// the calendar month, so that is the last day of the previous month: it always
// belongs to that month and never to the one today is in, whichever day the
// suite happens to run on.
function dayInPreviousSalaryMonth() {
  const today = new Date();
  const last = new Date(today.getFullYear(), today.getMonth(), 0);
  const p = (n) => String(n).padStart(2, "0");
  return `${last.getFullYear()}-${p(last.getMonth() + 1)}-${p(last.getDate())}`;
}

// The policy every check starts from: a walk-in cash policy sold for 100.
function resetFixtures(overrides = {}) {
  policy = {
    BlancNumber: "1234567",
    PolicyNumber: "P-001",
    CarNumber: "CA1234AB",
    Author: "worker1",
    CreationDate: `${dayOffset(0)} 09:00:00`,
    Price: "100.00",
    OriginalPrice: null,
    CurrencyType: "EUR",
    Branch: "Офис Харманли",
    Otomobil: "Лек автомобил",
    PaymentType: "Cash",
    Duration: 365,
    StartDate: dayOffset(-30),
    Kind: "border",
    Annulled: 0,
    AnnulReason: null,
    AnnulFee: null,
    AnnulDate: null,
    AnnulBy: null,
    AnnulPending: 1,
    AnnulRequestedAt: `${dayOffset(0)} 10:00:00`,
    AnnulRequestedBy: "worker1",
    AnnulMistakeId: null,
    Deleted: 0,
    ...overrides,
  };
  users = [
    { Username: "admin1", Role: 1, Status: "active", Deleted: 0, Tags: null },
    { Username: "worker1", Role: 2, Status: "active", Deleted: 0, Tags: null },
    { Username: "test1", Role: 2, Status: "active", Deleted: 0, Tags: "test" },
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
  ];
  periods = [];
  mistakes = [];
  queries = [];
  warnings.length = 0;
  movements.length = 0;
  brokerRestores.length = 0;
  nextMistakeId = 500;
  requestDocumentsByRequest = new Map();
  policyDocumentsByBlanc = new Map();
}

// --- the in-memory database --------------------------------------------------
// MySQL compares these columns case-insensitively (utf8mb4_0900_ai_ci), which
// matters here: a policy carries the name the worker typed at login ("IVAILO")
// while the account is stored lower-cased ("ivailo"), and the payroll must still
// find the person. The fake mirrors that.
const sameName = (a, b) =>
  String(a ?? "").trim().toLowerCase() === String(b ?? "").trim().toLowerCase();

const userOf = (username) =>
  users.find((u) => sameName(u.Username, username)) || null;

const fakeDb = {
  query: async (sql, params) => {
    const flat = String(sql).replace(/\s+/g, " ").trim();
    const q = flat.toLowerCase();
    const p = params || [];
    queries.push({ sql: flat, params: p });

    // --- insurance ---------------------------------------------------------
    if (q === "select * from insurance where blancnumber = ?") {
      return [policy ? [{ ...policy }] : []];
    }
    if (
      q.startsWith("select i.*") &&
      q.includes("from insurance i") &&
      q.includes("i.annulpending = 1")
    ) {
      const pending =
        policy &&
        Number(policy.AnnulPending) === 1 &&
        !Number(policy.Deleted) &&
        !Number(policy.Annulled)
          ? [
              {
                ...policy,
                RequestId: policy.AnnulRequestId ?? null,
                RequestBrokerId: null,
                RequestReason: null,
                RequestExpiresAt: null,
                RequestBrokerName: null,
                RequestBrokerCode: null,
              },
            ]
          : [];
      return [pending];
    }
    if (
      q.startsWith("select * from insurance where annulpending = 1") &&
      q.includes("deleted = 0")
    ) {
      const pending =
        policy && Number(policy.AnnulPending) === 1 && !Number(policy.Deleted)
          ? [{ ...policy }]
          : [];
      return [pending];
    }
    if (
      q.startsWith("update insurance set annulpending = 0") &&
      q.includes("where blancnumber = ?")
    ) {
      if (!policy || Number(policy.AnnulPending) !== 1 || Number(policy.Annulled)) {
        return [{ affectedRows: 0 }];
      }
      policy.AnnulPending = 0;
      policy.AnnulRequestedAt = null;
      policy.AnnulRequestedBy = null;
      return [{ affectedRows: 1 }];
    }
    if (q.startsWith("update insurance set")) {
      // `col = ?` takes the next parameter, `col = NULL` clears the column and a
      // literal (`Annulled = 1`, `AnnulDate = NOW()`) is applied as written.
      const setPart = flat.slice(
        "UPDATE insurance SET".length,
        flat.indexOf(" WHERE ")
      );
      let at = 0;
      for (const assignment of setPart.split(",")) {
        const [column, value] = assignment.split("=").map((s) => s.trim());
        if (value === "?") policy[column] = p[at++];
        else if (/^-?\d+(\.\d+)?$/.test(value)) policy[column] = Number(value);
        else if (/^NULL$/i.test(value)) policy[column] = null;
      }
      return [{ affectedRows: 1 }];
    }

    // --- accounts and the payroll ------------------------------------------
    if (q.startsWith("select username, role, status, deleted, tags from users")) {
      return [userOf(p[0]) ? [{ ...userOf(p[0]) }] : []];
    }
    if (
      q.startsWith("select id, username, name from payroll_employees") &&
      q.includes("username is not null")
    ) {
      return [
        payroll
          .filter((row) => row.Username && !row.Deleted)
          .map((row) => ({ id: row.id, Username: row.Username, Name: row.Name })),
      ];
    }
    if (
      q.startsWith("select id, basesalary from payroll_employees") &&
      q.includes("where username = ?")
    ) {
      const row = payroll.find(
        (r) => sameName(r.Username, p[0]) && !r.Deleted && Number(r.Active) === 1
      );
      return [row ? [{ id: row.id, BaseSalary: row.BaseSalary }] : []];
    }
    if (q.startsWith("insert ignore into payroll_employees")) {
      const id = 900 + payroll.length;
      payroll.push({
        id,
        Kind: "worker",
        Username: p[0],
        Name: p[1],
        Position: "",
        BaseSalary: p[2],
        Active: 1,
        Deleted: 0,
      });
      return [{ insertId: id, affectedRows: 1 }];
    }
    if (q.startsWith("insert ignore into payroll_periods")) {
      const existing = periods.find(
        (row) => Number(row.EmployeeId) === Number(p[0]) && row.Period === p[1]
      );
      if (!existing) {
        periods.push({ EmployeeId: Number(p[0]), Period: p[1], BaseSalary: p[2] });
      }
      return [{ affectedRows: 1 }];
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
    if (q.startsWith("update payroll_mistakes set amount")) {
      const row = mistakes.find((m) => m.id === Number(p[4]) && !m.Deleted);
      if (!row) return [{ affectedRows: 0 }];
      row.Amount = p[0];
      row.Reason = p[1];
      // `COALESCE(?, Period)` / `COALESCE(?, MistakeDate)` keep the stored value
      // when no day was sent (a tax correction must not move the deduction).
      if (p[2] !== null && p[2] !== undefined) row.Period = p[2];
      if (p[3] !== null && p[3] !== undefined) row.Day = p[3];
      return [{ affectedRows: 1 }];
    }
    if (q.startsWith("update payroll_mistakes set deleted = 1")) {
      const row = mistakes.find((m) => m.id === Number(p[1]) && !m.Deleted);
      if (!row) return [{ affectedRows: 0 }];
      row.Deleted = 1;
      row.DeletedBy = p[0];
      return [{ affectedRows: 1 }];
    }

    throw new Error("unexpected SQL in the annulment decision test: " + flat);
  },
  withTransaction: async (fn) => fn(fakeDb),
};

// --- the router, loaded for real ---------------------------------------------
let lastDownloadOptions = null;
const attachmentDeliveryStub =
  require("../serverStubs.cjs").attachmentDeliveryStub();
attachmentDeliveryStub.prepareStoredDocumentForDownload = async (
  document,
  options = {}
) => {
  lastDownloadOptions = options;
  return {
    ...document,
    mimeType: options.pdfAsFile ? "application/pdf" : "image/jpeg",
    base64: "c2FtcGxl",
  };
};

const STUBS = {
  "../Mail/branchRouting.js": require(serverFile("Mail", "branchRouting.js")),
  // The server file is loaded for real; the modules it loads at start-up that
  // this test does not exercise get the shared harmless stub (test/serverStubs.cjs).
  "../Mail/attachmentDelivery.js": attachmentDeliveryStub,
  "./InsuranceKinds.js": require(serverFile("Requests", "InsuranceKinds.js")),
  // The real payroll module: the salary-month rule and the default base salary
  // used when a worker's payroll row has not been created yet come from it.
  "./Payroll.js": require(PAYROLL_JS),
  express: new Proxy(
    {},
    {
      get(_t, prop) {
        if (prop === "Router") return () => fakeRouter;
        return () => (req, res, next) => (next ? next() : undefined);
      },
    }
  ),
  "./AccountTags.js": require(serverFile("Requests", "AccountTags.js")),
  "./Auth.js": {
    requireAuth: () => (req, res, next) => next(),
    requireRole: () => (req, res, next) => next(),
    extractToken: () => "",
  },
  "./CurrentCash.js": {
    toDecimal,
    POLICY_MOVEMENT_REASON_PREFIXES: [
      "Annul ",
      "Delete ",
      "Restore ",
      "Edit ",
      "Price change ",
    ],
    recordCashMovement: async (conn, branch, username, type, amount, reason, currency) => {
      const decimal = checkPositive(amount, reason);
      movements.push(
        `cash ${type} ${decimal} ${currency || "EUR"} (${reason.trim()})`
      );
      return decimal;
    },
    recordCashLedgerOnly: async (conn, branch, username, type, amount, reason, currency) => {
      const decimal = checkPositive(amount, reason);
      movements.push(
        `cash-ledger ${type} ${decimal} ${currency || "EUR"} (${reason.trim()})`
      );
      return decimal;
    },
    recordChannelMovement: async (
      conn,
      branch,
      username,
      type,
      amount,
      reason,
      currency,
      source
    ) => {
      const decimal = checkPositive(amount, reason);
      movements.push(
        `total/${source} ${type} ${decimal} ${currency || "EUR"} (${reason.trim()})`
      );
      return decimal;
    },
    movePolicyBranch: async () => 0,
  },
  "./CardPayments.js": {
    recordCardPayment: async () => 0,
    reduceCardBalance: async (conn, branch, username, amount, reason) => {
      const decimal = checkPositive(amount, reason);
      movements.push(`card reduce ${decimal} (${reason.trim()})`);
      return decimal;
    },
  },
  "./OrderTypes.js": {
    CURRENCY_ERROR: "Currency is always EUR for broker orders",
    expressFeeConfig: () => ({ enabled: false, amount: 0, currency: "EUR" }),
  },
  "./Brokers.js": {
    resolveBrokerByEmail: async () => null,
    blancInBrokerBatches: async () => true,
    decreaseBrokerForInsurance: async () => 0,
    refreshBrokerBalance: async () => null,
    settleBrokerForUnannulment: async () => 0,
    restoreBrokerForAnnulment: async (conn, brokerId, amount) => {
      brokerRestores.push(`${Number(amount)} -> broker ${brokerId}`);
    },
    adjustBrokerForPriceChange: async () => 0,
    resolveBrokerCutOff: async () => false,
    getBrokerAllowNegativeBalance: async () => true,
  },
  "./BrokerCutOff.js": { isCutOffByBill: async () => false },
  "../db/brokerRequests.js": {
    normalizeDocuments: (docs) => ({
      documents: Array.isArray(docs) ? docs : [],
      error: null,
    }),
    MAX_MESSAGE_LENGTH: 2000,
    API_CARD_TTL_HOURS: 24,
    addRequestMessage: async () => {},
    addRequestDocuments: async () => {},
    getBrokerRequest: async () => null,
    approveAnnulmentCardForPolicy: async () => null,
    listRequestDocuments: async (_db, requestIds) => {
      const out = new Map();
      for (const id of requestIds) {
        if (requestDocumentsByRequest.has(Number(id))) {
          out.set(Number(id), requestDocumentsByRequest.get(Number(id)));
        }
      }
      return out;
    },
    listPolicyDocuments: async (_db, blancNumbers) => {
      const out = new Map();
      for (const key of blancNumbers) {
        if (policyDocumentsByBlanc.has(String(key))) {
          out.set(String(key), policyDocumentsByBlanc.get(String(key)));
        }
      }
      return out;
    },
    getInsuranceDocument: async (_db, blancNumber, documentId) => {
      const documents = policyDocumentsByBlanc.get(String(blancNumber)) || [];
      return documents.find((document) => Number(document.id) === Number(documentId)) || null;
    },
  },
  "./PaymentSchedule.js": { getSchedule: async () => null },
  "../db/branches.js": { isBranchEnabled: async () => true },
  "../Mail/SendReply.js": { sendReply: async () => {} },
  "../Mail/mailStore.js": { markAnswered: () => null },
  "../Mail/threadHistory.js": { fetchThreadConversation: async () => null },
};

const mod = { exports: {} };
// The warnings the annulment writes when a tax cannot be put on a payroll are
// captured here: a skipped deduction must never be silent, and the checks assert
// it is said out loud.
const warnings = [];
const CTX = {
  console: {
    log: (...args) => console.log(...args),
    warn: (...args) => warnings.push(args.map(String).join(" ")),
    error: (...args) => console.error(...args),
  },
  module: mod,
  exports: mod.exports,
  Buffer,
  process,
};
CTX.require = (id) => {
  if (!Object.prototype.hasOwnProperty.call(STUBS, id)) {
    throw new Error("unexpected require in TierEndpoints.js: " + id);
  }
  return STUBS[id];
};
vm.createContext(CTX);
vm.runInContext(fs.readFileSync(TIER_JS, "utf8"), CTX, {
  filename: "Requests/TierEndpoints.js",
});
if (typeof mod.exports.createTierRouter !== "function") {
  console.error("createTierRouter is not exported - server file changed?");
  process.exit(1);
}
mod.exports.createTierRouter(fakeDb);

function handlerOf(method, path) {
  const route = routes.find((r) => r.method === method && r.path === path);
  if (!route) {
    throw new Error(`${method.toUpperCase()} ${path} is not registered`);
  }
  // Last handler = the route body (the earlier ones are the auth middlewares).
  return route.handlers[route.handlers.length - 1];
}

async function call(method, path, opts = {}) {
  const res = {
    statusCode: 200,
    body: undefined,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
  await handlerOf(method, path)(
    {
      params: opts.params || {},
      query: opts.query || {},
      body: opts.body || {},
      user: opts.user || { role: 1, username: "admin1" },
    },
    res
  );
  return res;
}

// --- the checks --------------------------------------------------------------
const decide = (body, opts = {}) =>
  call("post", "/admin/annulments/:blancNumber", {
    params: { blancNumber: opts.blancNumber || "1234567" },
    body,
    user: opts.user,
  });

(async () => {
  console.log("Annulment decision (server)");

  await check("the pending list names the author whose salary the tax would dock", async () => {
    resetFixtures({ StartDate: dayOffset(3) });
    const r = await call("get", "/admin/annulments");
    eq(r.statusCode, 200, "status");
    eq(r.body.count, 1, "one request");
    const card = r.body.annulments[0];
    eq(card.BlancNumber, "1234567", "the policy");
    eq(card.SalePrice, 100, "the price it was sold at");
    eq(card.SuggestedFee, 1, "the 1/9 suggestion (not in effect yet)");
    eq(card.InEffect, false, "the card knows the policy has not started");
    eq(card.PayrollName, "worker1", "the author's payroll card");
    eq(card.PayrollEmployeeId, 1, "its id");
  });

  await check("a pending card carries the policy dossier beside its annulment photos", async () => {
    resetFixtures({ AnnulRequestId: 42, RequestId: 42 });
    requestDocumentsByRequest.set(42, [
      { id: 10, requestId: 42, filename: "damage.jpg", mimeType: "image/jpeg" },
    ]);
    policyDocumentsByBlanc.set("1234567", [
      {
        id: 11,
        blancNumber: "1234567",
        direction: "client",
        filename: "broker.jpg",
        mimeType: "image/jpeg",
        sourceName: "broker.jpg",
      },
      {
        id: 12,
        blancNumber: "1234567",
        direction: "employee",
        filename: "policy.pdf",
        mimeType: "application/pdf",
        sourceName: "policy.pdf",
      },
      {
        id: 13,
        blancNumber: "1234567",
        direction: "employee",
        filename: "invoice.pdf",
        mimeType: "application/pdf",
        sourceName: "invoice.pdf",
      },
    ]);
    const r = await call("get", "/admin/annulments");
    eq(r.statusCode, 200, "status");
    const card = r.body.annulments[0];
    eq(
      card.RequestDocuments.map((doc) => doc.id),
      [10],
      "the current annulment card keeps its own photo list"
    );
    eq(
      card.InsuranceDocuments.map((doc) => doc.filename),
      ["broker.jpg", "policy.pdf", "invoice.pdf"],
      "every file associated with the insurance is listed"
    );
    ok(
      card.InsuranceDocuments.every((doc) => doc.base64 === undefined),
      "the dossier list carries metadata only"
    );
  });

  await check("an insurance PDF can be fetched as the PDF for admin review", async () => {
    resetFixtures();
    policyDocumentsByBlanc.set("1234567", [
      {
        id: 12,
        blancNumber: "1234567",
        direction: "employee",
        filename: "policy.pdf",
        mimeType: "application/pdf",
      },
    ]);
    const params = { blancNumber: "1234567", docId: "12" };
    let r = await call("get", "/insurances/:blancNumber/documents/:docId", {
      params,
      query: { pdf: "1" },
    });
    eq(r.statusCode, 200, "status");
    eq(
      lastDownloadOptions,
      { pdfAsFile: true },
      "the stored PDF is delivered as a file"
    );
    eq(r.body.document.mimeType, "application/pdf", "the real PDF reaches the admin");

    r = await call("get", "/insurances/:blancNumber/documents/:docId", {
      params,
      query: {},
    });
    eq(r.statusCode, 200, "status");
    eq(
      lastDownloadOptions,
      {},
      "the office thumbnail keeps the rendered picture by default"
    );
  });

  await check("the list leaves out everything that is not waiting", async () => {
    resetFixtures({ AnnulPending: 0 });
    let r = await call("get", "/admin/annulments");
    eq(r.body.count, 0, "no request");

    resetFixtures({ Annulled: 1, AnnulPending: 0 });
    r = await call("get", "/admin/annulments");
    eq(r.body.count, 0, "an already annulled policy is not pending");

    resetFixtures({ Deleted: 1 });
    r = await call("get", "/admin/annulments");
    eq(r.body.count, 0, "nor a deleted one");
  });

  await check("the employee at fault pays the tax as a mistake", async () => {
    resetFixtures();
    // A fixed CreatedAt pins the decision to the policy's own day, so the refund
    // is a live drawer movement and not a back-dated ledger entry.
    const r = await decide({
      payer: "worker",
      fee: 9,
      CreatedAt: `${dayOffset(0)} 12:00:00`,
    });
    eq(r.statusCode, 200, "status");
    eq(r.body.fee, 9, "the typed tax");
    // The tax never stays in the drawer: the employee pays it out of their
    // salary, so the whole price is refunded and no cash is kept.
    eq(r.body.refund, 100, "the whole price leaves the drawer");
    eq(movements, ["cash reduce 100 EUR (Annul 1234567)"], "the full refund");
    eq(r.body.insurance.Annulled, 1, "the policy is annulled");
    eq(r.body.insurance.AnnulPending, 0, "and no longer pending");
    eq(r.body.insurance.AnnulReason, "worker", "who was at fault");
    eq(r.body.insurance.AnnulFee, 9, "the stored tax");
    eq(r.body.insurance.Price, 9, "the tax is the price now");
    eq(r.body.insurance.OriginalPrice, 100, "the sale price is kept");

    eq(mistakes.length, 1, "one payroll mistake");
    const mistake = mistakes[0];
    eq(mistake.EmployeeId, 1, "on the author's payroll row");
    eq(mistake.Amount, 9, "for the tax");
    eq(mistake.Reason, "1234567", "described by the blanc number");
    eq(mistake.CreatedBy, "admin1", "recorded by the admin who decided");
    eq(r.body.insurance.AnnulMistakeId, mistake.id, "and linked to the policy");
    eq(r.body.mistake.reason, "1234567", "the answer names the mistake");
    // The salary month of the mistake is the one the tax belongs to.
    const { payrollPeriodKey } = require(PAYROLL_JS);
    eq(mistake.Period, payrollPeriodKey(dayOffset(0)), "its salary month");
    eq(periods.length, 1, "the month keeps its base salary");
    eq(periods[0].BaseSalary, 2000, "from the payroll row");
  });

  await check("the tax is dated the day it is annulled, not the day the worker asked", async () => {
    // A request left waiting across the start of a salary month is still paid
    // from the salary month the annulment actually happened in: the deduction
    // follows AnnulDate (the day the decision runs, here today), never the
    // request day. `asked` is a day of the salary month BEFORE today's, whichever
    // day the suite runs on.
    const { payrollPeriodKey } = require(PAYROLL_JS);
    const asked = `${dayInPreviousSalaryMonth()} 10:00:00`;
    resetFixtures({ AnnulRequestedAt: asked });
    const r = await decide({
      payer: "worker",
      fee: 9,
      CreatedAt: `${dayOffset(0)} 12:00:00`,
    });
    eq(r.statusCode, 200, "status");
    eq(mistakes[0].Day, dayOffset(0), "dated the annulment day");
    eq(
      mistakes[0].Period,
      payrollPeriodKey(dayOffset(0)),
      "in the annulment's salary month"
    );
    ok(
      mistakes[0].Period !== payrollPeriodKey(asked.slice(0, 10)),
      "and not in the month the worker asked in"
    );
  });

  await check("a no-fault decision refunds everything and docks nobody", async () => {
    resetFixtures();
    const r = await decide({
      payer: "none",
      fee: 9,
      CreatedAt: `${dayOffset(0)} 12:00:00`,
    });
    eq(r.statusCode, 200, "status");
    eq(r.body.fee, 0, "no fault is always free");
    eq(r.body.refund, 100, "the whole price comes back");
    eq(movements, ["cash reduce 100 EUR (Annul 1234567)"], "refund");
    eq(mistakes.length, 0, "no payroll mistake");
    eq(r.body.insurance.AnnulMistakeId, null, "nothing linked");
    eq(r.body.insurance.AnnulReason, "none", "the fault is stored");
  });

  await check("a broker at fault keeps the tax back from its balance", async () => {
    resetFixtures({ BrokerId: 7, BrokerName: "Euroins", PaymentType: "Broker" });
    const r = await decide({ payer: "broker", fee: 9 });
    eq(r.statusCode, 200, "status");
    eq(movements, ["total/Broker reduce 91 EUR (Annul 1234567)"], "no drawer");
    eq(brokerRestores, ["91 -> broker 7"], "price - tax returns to the broker");
    eq(mistakes.length, 0, "the broker's fault is not the employee's");
  });

  await check("a worker at fault gives the broker the whole price back", async () => {
    resetFixtures({ BrokerId: 7, BrokerName: "Euroins", PaymentType: "Broker" });
    await decide({ payer: "worker", fee: 9 });
    eq(brokerRestores, ["100 -> broker 7"], "the whole price returns");
    eq(mistakes.length, 1, "and the employee pays the tax");
  });

  await check("a policy that is not waiting cannot be decided", async () => {
    resetFixtures({ AnnulPending: 0 });
    let r = await decide({ payer: "worker", fee: 9 });
    eq(r.statusCode, 400, "status");
    eq(
      r.body,
      { error: "Insurance is not awaiting the annulment decision" },
      "error"
    );

    resetFixtures({ Annulled: 1, AnnulPending: 0 });
    r = await decide({ payer: "worker", fee: 9 });
    eq(r.statusCode, 400, "an annulled policy is not decided twice");
    eq(movements, [], "no money moves");

    resetFixtures();
    r = await decide({ payer: "client" });
    eq(r.statusCode, 400, "the fault must be broker / worker / none");
    eq(
      r.body,
      { error: "payer must be one of 'broker', 'worker' or 'none'" },
      "error"
    );
    r = await decide({ payer: "worker", fee: -1 });
    eq(r.body, { error: "fee must be a non-negative number" }, "fee error");
    eq(movements, [], "nothing moved");
  });

  await check("a test account has no payroll to dock", async () => {
    resetFixtures({ Author: "test1" });
    const r = await decide({ payer: "worker", fee: 9 });
    eq(r.statusCode, 200, "status");
    eq(r.body.refund, 100, "the whole price still goes back");
    eq(mistakes.length, 0, "a test account is not on the payroll");
    eq(r.body.mistake, null, "nothing was written");
    eq(r.body.insurance.AnnulMistakeId, null, "nothing linked");
    // ... and it is said out loud, so a tax that never reaches a payslip is not
    // discovered months later.
    ok(
      warnings.some(
        (line) => line.includes("was NOT put on a payroll") && line.includes("test1")
      ),
      "the skipped deduction is logged"
    );
  });

  await check("a worker without a payroll row gets one before it is docked", async () => {
    resetFixtures({ Author: "worker2" });
    users.push({
      Username: "worker2",
      Role: 2,
      Status: "active",
      Deleted: 0,
      Tags: null,
    });
    const r = await decide({ payer: "worker", fee: 5 });
    eq(r.statusCode, 200, "status");
    const row = payroll.find((entry) => entry.Username === "worker2");
    ok(row, "the payroll row is created on the spot");
    eq(row.BaseSalary, 1700, "with the default base salary");
    eq(mistakes.length, 1, "and the mistake lands on it");
    eq(mistakes[0].EmployeeId, row.id, "its id");
  });

  await check("a zero tax docks nobody", async () => {
    resetFixtures();
    const r = await decide({ payer: "worker", fee: 0 });
    eq(r.statusCode, 200, "status");
    eq(r.body.refund, 100, "nothing was kept");
    eq(mistakes.length, 0, "a 0 mistake would not be a deduction");
  });

  await check("the admin can refuse a request without touching money", async () => {
    resetFixtures();
    const r = await call("delete", "/admin/annulments/:blancNumber", {
      params: { blancNumber: "1234567" },
    });
    eq(r.statusCode, 200, "status");
    eq(policy.AnnulPending, 0, "the request is cleared");
    eq(policy.Annulled, 0, "the policy stays active");
    eq(movements, [], "no money moved");
    eq(mistakes.length, 0, "no payroll entry");

    const again = await call("delete", "/admin/annulments/:blancNumber", {
      params: { blancNumber: "1234567" },
    });
    eq(again.statusCode, 404, "nothing left to refuse");
  });

  await check("a corrected tax keeps the linked payroll mistake in step", async () => {
    resetFixtures();
    const first = await decide({ payer: "worker", fee: 9 });
    ok(first.body.mistake, "the decision wrote a mistake");
    const day = mistakes[0].Day;
    const period = mistakes[0].Period;

    // The admin fixes the tax through the insurance editor: the SAME deduction
    // follows it - no second one is written - and its day/month stay put.
    const r = await call("patch", "/insurances/:blancNumber", {
      params: { blancNumber: "1234567" },
      body: { AnnulFee: 4, CreatedAt: `${dayOffset(0)} 13:00:00` },
    });
    eq(r.statusCode, 200, "status");
    eq(mistakes.length, 1, "still one mistake");
    eq(mistakes[0].id, first.body.mistake.id, "the same one");
    eq(mistakes[0].Amount, 4, "the deduction follows the tax");
    eq(mistakes[0].Day, day, "the day is kept");
    eq(mistakes[0].Period, period, "so is the salary month");
  });

  await check("a fault that is no longer the employee's takes the mistake back", async () => {
    resetFixtures();
    await decide({ payer: "worker", fee: 9 });
    eq(mistakes.length, 1, "a mistake to start with");

    const r = await call("patch", "/insurances/:blancNumber", {
      params: { blancNumber: "1234567" },
      body: { AnnulReason: "broker", CreatedAt: `${dayOffset(0)} 13:00:00` },
    });
    eq(r.statusCode, 200, "status");
    eq(mistakes.length, 1, "the row is kept for the audit trail");
    eq(mistakes[0].Deleted, 1, "but tagged as removed");
    eq(mistakes[0].DeletedBy, "admin1", "by the admin who changed the fault");
  });

  // -------------------------------------------------------------------------
  // The ADMIN'S OWN annulment (the row's Annul action), not a decided request.
  // Both routes promise the same deduction, so both are checked here.
  // -------------------------------------------------------------------------
  const annulDirect = (body, opts = {}) =>
    call("post", "/insurances/:blancNumber/annul", {
      params: { blancNumber: opts.blancNumber || "1234567" },
      body,
      user: opts.user || { role: 1, username: "admin1" },
    });

  await check("an admin's own annulment docks the author's pay", async () => {
    resetFixtures({ AnnulPending: 0, AnnulRequestedAt: null, AnnulRequestedBy: null });
    const r = await annulDirect({ payer: "worker", fee: 9 });
    eq(r.statusCode, 200, "status");
    eq(mistakes.length, 1, "one mistake on the author's payroll");
    eq(mistakes[0].Amount, 9, "for the tax");
    eq(mistakes[0].Reason, "1234567", "described by the blanc number");
    eq(mistakes[0].Day, dayOffset(0), "dated the day it is annulled");
    eq(mistakes[0].Period, require(PAYROLL_JS).payrollPeriodKey(dayOffset(0)), "in that salary month");
    eq(policy.AnnulMistakeId, mistakes[0].id, "and linked to the policy");
  });

  await check("the author's account name is matched whatever its case", async () => {
    // Live rows carry Author = "IVAILO" while the account is "ivailo": the
    // lookup must still find the person (MySQL compares these case-insensitively).
    resetFixtures({
      AnnulPending: 0,
      AnnulRequestedAt: null,
      AnnulRequestedBy: null,
      Author: "WORKER1",
    });
    const r = await annulDirect({ payer: "worker", fee: 1 });
    eq(r.statusCode, 200, "status");
    eq(mistakes.length, 1, "the deduction is written for the mixed-case author");
    eq(mistakes[0].EmployeeId, 1, "on the existing payroll row, not a duplicate");
  });

  await check("a broker or no-fault admin annulment docks nobody", async () => {
    resetFixtures({ AnnulPending: 0, AnnulRequestedAt: null, AnnulRequestedBy: null });
    let r = await annulDirect({ payer: "broker", fee: 9 });
    eq(r.statusCode, 200, "broker fault");
    eq(mistakes.length, 0, "the company keeps the tax, nobody is docked");

    resetFixtures({ AnnulPending: 0, AnnulRequestedAt: null, AnnulRequestedBy: null });
    r = await annulDirect({ payer: "none", fee: 0 });
    eq(r.statusCode, 200, "no fault");
    eq(mistakes.length, 0, "nothing to dock");
  });

  await check("a worker's own call only requests the annulment", async () => {
    resetFixtures({ AnnulPending: 0, AnnulRequestedAt: null, AnnulRequestedBy: null });
    const r = await annulDirect(
      { payer: "worker", fee: 9 },
      { user: { role: 2, username: "worker1" } }
    );
    eq(r.statusCode, 202, "accepted as a request");
    eq(policy.AnnulPending, 1, "the policy waits for a decision");
    eq(mistakes.length, 0, "and no money moved");
  });

  await check("correcting the fault to the employee starts the deduction", async () => {
    // The policy was annulled with the broker at fault (no deduction), then the
    // admin decides the employee is at fault after all: the tax must start
    // coming out of that person's pay from then on.
    resetFixtures({
      AnnulPending: 0,
      Annulled: 1,
      AnnulReason: "broker",
      AnnulFee: 9,
      AnnulDate: `${dayOffset(-2)} 12:00:00`,
      OriginalPrice: 100,
      Price: 9,
      AnnulRequestedAt: null,
      AnnulRequestedBy: null,
    });
    eq(mistakes.length, 0, "nothing to start with");

    const r = await call("patch", "/insurances/:blancNumber", {
      params: { blancNumber: "1234567" },
      body: { AnnulReason: "worker", AnnulFee: 9, CreatedAt: `${dayOffset(0)} 13:00:00` },
    });
    eq(r.statusCode, 200, "status");
    eq(mistakes.length, 1, "the deduction is written");
    eq(mistakes[0].Amount, 9, "for the tax");
    eq(mistakes[0].Reason, "1234567", "described by the blanc number");
    eq(policy.AnnulMistakeId, mistakes[0].id, "and linked to the policy");
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
