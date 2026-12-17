"use strict";

// Node test for the idempotency key of POST /worker/insurances
// (InsuranceServer/Requests/TierEndpoints.js, insurance.ClientRef).
//
// The desktop client re-sends a queued policy until it gets an answer, so the
// same submission can arrive twice. With the key the server can tell
//   "this exact submission already created the policy"  -> 201, nothing created
//   "somebody else already used this blanc number"      -> 409, a real conflict
// apart - a unique BlancNumber alone cannot express the difference.
//
// Run with:  node test/server/insuranceClientRef.test.cjs   (or: npm test)

const fs = require("fs");
const vm = require("vm");
const { serverFile } = require("../serverPath.cjs");

const TIER_JS = serverFile("Requests", "TierEndpoints.js");

// --- fakes -------------------------------------------------------------------
const routes = [];
const queries = [];
const movements = [];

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

// The policy a previous attempt created (looked up by ClientRef).
const state = {
  clientRefRow: null,
  insertError: null,
};

const STUBS = {
  // The policy-create path loads the broker-request store for every policy;
  // these tests attach no files, so the shared no-op stub stands in
  // (test/serverStubs.cjs).
  "../db/brokerRequests.js": require("../serverStubs.cjs").brokerRequestsStub(),
  "../Mail/branchRouting.js": require(serverFile("Mail", "branchRouting.js")),
  // The server file is loaded for real; the modules it loads at start-up that
  // this test does not exercise get the shared harmless stub (test/serverStubs.cjs).
  "../Mail/attachmentDelivery.js": require("../serverStubs.cjs").attachmentDeliveryStub(),
  "./InsuranceKinds.js": require(serverFile("Requests", "InsuranceKinds.js")),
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
    recordCashMovement: async (conn, branch, username, type, amount, reason) => {
      movements.push({ channel: "Cash", type, reason });
    },
    recordChannelMovement: async (conn, branch, username, type, amount, reason, currency, source) => {
      movements.push({ channel: source, type, reason });
    },
    toDecimal: (v) => (Number.isFinite(Number(v)) ? Number(v) : null),
  },
  "./CardPayments.js": {
    recordCardPayment: async () => {},
    reduceCardBalance: async () => {},
  },
  "./OrderTypes.js": {
    CURRENCY_ERROR: "Currency is always EUR for broker orders",
    expressFeeConfig: () => ({ enabled: false, amount: 0, currency: "EUR" }),
  },
  "./Brokers.js": {
    resolveBrokerByEmail: async () => null,
    decreaseBrokerForInsurance: async () => {},
    restoreBrokerForAnnulment: async () => {},
    adjustBrokerForPriceChange: async () => {},
    refreshBrokerBalance: async () => null,
    resolveBrokerCutOff: async () => false,
    getBrokerAllowNegativeBalance: async () => true,
  },
  "./BrokerCutOff.js": { isCutOffByBill: async () => false },
  "./PaymentSchedule.js": { getSchedule: async () => null },
  "../db/branches.js": { isBranchEnabled: async () => true },
  "../Mail/SendReply.js": { sendReply: async () => {} },
  "../Mail/mailStore.js": { markAnswered: () => null },
  "../Mail/threadHistory.js": { fetchThreadConversation: async () => null },
};

const fakeDb = {
  query: async (sql, params) => {
    const text = String(sql);
    queries.push({ sql: text, params: params || [] });
    if (text.includes("FROM insurance WHERE ClientRef = ?")) {
      return [state.clientRefRow ? [state.clientRefRow] : []];
    }
    if (text.startsWith("INSERT INTO insurance") && state.insertError) {
      throw state.insertError;
    }
    return [[]];
  },
  withTransaction: async (fn) => fn(fakeDb),
};

const mod = { exports: {} };
const CTX = { console, module: mod, exports: mod.exports, Buffer, process };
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

const { createTierRouter } = mod.exports;
createTierRouter(fakeDb);

const createRoute = routes.find(
  (r) => r.method === "post" && r.path === "/worker/insurances"
);
if (!createRoute) {
  console.error("POST /worker/insurances route was not registered");
  process.exit(1);
}
const createHandler = createRoute.handlers[createRoute.handlers.length - 1];

// --- tiny assert helpers -----------------------------------------------------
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

const POLICY_ROW = {
  BlancNumber: "123456",
  PolicyNumber: "87654321",
  Author: "worker1",
  Kind: "border",
};

async function create(body) {
  queries.length = 0;
  movements.length = 0;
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
  await createHandler(
    {
      params: {},
      query: {},
      body: Object.assign(
        {
          BlancNumber: "123456",
          PolicyNumber: "87654321",
          CarNumber: "CA1234AB",
          Price: 50,
          CurrencyType: "EUR",
          Duration: 30,
          Branch: "Офис Харманли",
          Otomobil: "Лек автомобил",
          PaymentType: "Cash",
          DisableReturnEmail: true,
        },
        body
      ),
      user: { role: 2, username: "worker1" },
    },
    res
  );
  const insert = queries.find((q) => q.sql.startsWith("INSERT INTO insurance"));
  return { status: res.statusCode, body: res.body, insert };
}

(async () => {
  console.log("insurance ClientRef (idempotency)");

  await check("a re-sent submission answers 'already created' and creates nothing", async () => {
    state.clientRefRow = POLICY_ROW;
    state.insertError = null;
    const r = await create({ ClientRef: "ref-1" });
    eq(r.status, 201, "status");
    eq(r.body.alreadyCreated, true, "alreadyCreated");
    eq(r.body.blancNumber, "123456");
    eq(r.insert, undefined, "no INSERT was issued");
    eq(movements, [], "no money moved");
    state.clientRefRow = null;
  });

  await check("the key is stored with the new policy", async () => {
    state.clientRefRow = null;
    state.insertError = null;
    const r = await create({ ClientRef: "ref-2" });
    eq(r.status, 201);
    ok(r.insert, "the policy was inserted");
    eq(r.insert.params[17], "ref-2", "ClientRef is bound last");
    eq(r.body.alreadyCreated, undefined, "a fresh create is not a replay");
  });

  await check("an older client without the key behaves exactly as before", async () => {
    state.clientRefRow = null;
    state.insertError = null;
    const r = await create({});
    eq(r.status, 201);
    eq(r.insert.params[17], null, "ClientRef stays NULL");
    eq(
      queries.filter((q) => q.sql.includes("FROM insurance WHERE ClientRef = ?"))
        .length,
      0,
      "no lookup without a key"
    );
  });

  await check("a duplicate blanc WITH another key is a real conflict", async () => {
    state.clientRefRow = null;
    state.insertError = Object.assign(new Error("dup"), { code: "ER_DUP_ENTRY" });
    const r = await create({ ClientRef: "ref-3" });
    eq(r.status, 409, "status");
    eq(r.body, { error: "Insurance with this BlancNumber already exists" });
    state.insertError = null;
  });

  await check("a concurrent retry of the SAME submission is success, not a conflict", async () => {
    // Both retries passed the lookup and the unique key let only one insert:
    // the loser must report the policy as created, not as a duplicate.
    state.clientRefRow = null;
    state.insertError = Object.assign(new Error("dup"), { code: "ER_DUP_ENTRY" });
    const originalQuery = fakeDb.query;
    fakeDb.query = async (sql, params) => {
      const text = String(sql);
      if (text.startsWith("INSERT INTO insurance")) {
        // The other retry committed while this one was inserting.
        state.clientRefRow = POLICY_ROW;
        queries.push({ sql: text, params: params || [] });
        throw state.insertError;
      }
      return originalQuery(sql, params);
    };
    try {
      const r = await create({ ClientRef: "ref-4" });
      eq(r.status, 201, "status");
      eq(r.body.alreadyCreated, true);
      eq(r.body.blancNumber, "123456");
    } finally {
      fakeDb.query = originalQuery;
      state.clientRefRow = null;
      state.insertError = null;
    }
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
