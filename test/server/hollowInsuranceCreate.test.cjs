"use strict";

// Node test: POST /admin/insurances creates HOLLOW insurances.
//
// A hollow insurance records that a blanc was used when nothing else is known
// about the sale: it carries the blanc (and the broker, when the blanc is that
// broker's) and nothing else - no price, no duration, no vehicle, no numbers, and
// no money movement. It is admin-only (the worker endpoint refuses the kind) and,
// because the row carries the blanc inside the broker's batch, it eats one of
// that broker's blancs.
//
// The REAL server file (InsuranceServer/Requests/TierEndpoints.js, see
// test/serverPath.cjs) is loaded in a vm with its requires stubbed, then the
// admin create handler is driven directly. It asserts:
//   - the kind is admin-only and the worker endpoint refuses it with 403,
//   - a hollow create needs nothing but the blanc (everything else stays empty),
//   - whatever the form sends for the other fields is dropped again,
//   - no cash/card money moves and no broker is charged,
//   - with a broker the blanc must be one of that broker's blancs (or be forced
//     in, which adds it to the batches) - that is the blanc it eats,
//   - a blank blanc is rejected.
//
// Run with:  node test/server/hollowInsuranceCreate.test.cjs   (or: npm test)

const fs = require("fs");
const vm = require("vm");
const { serverFile } = require("../serverPath.cjs");

const TIER_JS = serverFile("Requests", "TierEndpoints.js");

// --- fakes -------------------------------------------------------------------
const routes = [];
const queries = [];
const brokerCharges = [];
const movements = [];
const autoBatches = [];
let blancInBrokerBatchesResult = true;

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
    toDecimal: (v) => {
      if (v === undefined || v === null || v === "") return null;
      const n =
        typeof v === "number" ? v : parseFloat(String(v).replace(",", "."));
      return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
    },
    recordCashMovement: async () => {
      movements.push({ channel: "Cash" });
    },
    recordCashLedgerOnly: async () => {},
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
      movements.push({ channel: source });
    },
    movePolicyBranch: async () => {},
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
    blancInBrokerBatches: async () => blancInBrokerBatchesResult,
    findOtherBrokerWithBlanc: async () => null,
    addAutoBlancBatch: async (conn, brokerId, blancNumber, author) => {
      autoBatches.push({ brokerId, blancNumber, author });
      return true;
    },
    decreaseBrokerForInsurance: async (conn, brokerId, price, meta) => {
      brokerCharges.push({ brokerId, price, meta });
    },
    refreshBrokerBalance: async () => null,
    restoreBrokerForAnnulment: async () => {},
    restoreBrokerForDeletion: async () => {},
    adjustBrokerForPriceChange: async () => {},
    getBrokerAllowNegativeBalance: async () => true,
    salePricingFor: async () => ({ pricing: {} }),
    loadOwnBrokerTariffs: async () => ({}),
    attachSubBrokerStatus: async () => {},
    // A tariff row exists, so a border policy would be priced from it: the hollow
    // row must NOT take it.
    computePolicyTariffPrice: () => 99,
    isHollowBlanc: async () => false,
    tagHollowBlanc: async () => ({ ok: true }),
    ensureHollowTable: async () => {},
  },
};
STUBS["./PaymentSchedule.js"] = { getSchedule: async () => null };
STUBS["./BrokerCutOff.js"] = { isCutOffByBill: async () => false };
STUBS["../db/branches.js"] = { isBranchEnabled: async () => true };
STUBS["../Mail/SendReply.js"] = { sendReply: async () => {} };
STUBS["../Mail/mailStore.js"] = { markAnswered: () => null };
STUBS["../Mail/threadHistory.js"] = { fetchThreadConversation: async () => null };

const BROKER = { id: 5, Name: "Тест Брокер", ParentBrokerId: null };

const fakeDb = {
  query: async (sql, params) => {
    const s = String(sql);
    queries.push({ sql: s, params: params || [] });
    if (/^SELECT id, Name, ParentBrokerId FROM brokers WHERE id = \?/.test(s)) {
      const id = Number((params || [])[0]);
      return id === BROKER.id ? [[BROKER]] : [[]];
    }
    if (/^SELECT id FROM broker_balance_movements/.test(s)) return [[]];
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
if (typeof createTierRouter !== "function") {
  console.error("createTierRouter is not exported - server file changed?");
  process.exit(1);
}
createTierRouter(fakeDb);

function handlerFor(method, routePath) {
  const route = routes.find((r) => r.method === method && r.path === routePath);
  if (!route) {
    console.error(`${method.toUpperCase()} ${routePath} was not registered`);
    process.exit(1);
  }
  return route.handlers[route.handlers.length - 1];
}
const adminHandler = handlerFor("post", "/admin/insurances");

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

// Column order of the INSERT:
//   Author, CreationDate, PolicyNumber, BlancNumber, CarNumber, Price,
//   CurrencyType, Duration, Broker, Branch, Otomobil, Kind, PaymentType,
//   StartDate, BrokerId, NonTurk, CardFee
const COL = {
  Author: 0,
  CreationDate: 1,
  PolicyNumber: 2,
  BlancNumber: 3,
  CarNumber: 4,
  Price: 5,
  CurrencyType: 6,
  Duration: 7,
  Broker: 8,
  Branch: 9,
  Otomobil: 10,
  Kind: 11,
  PaymentType: 12,
  StartDate: 13,
  BrokerId: 14,
  NonTurk: 15,
  CardFee: 16,
};

function makeRes() {
  return {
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
}

async function create(body, opts) {
  queries.length = 0;
  brokerCharges.length = 0;
  movements.length = 0;
  autoBatches.length = 0;
  blancInBrokerBatchesResult =
    opts && opts.blancInBatches === false ? false : true;
  const res = makeRes();
  await adminHandler(
    {
      params: {},
      query: {},
      body: Object.assign(
        {
          // A border policy's full form: the hollow create must drop all of this
          // except the blanc.
          BlancNumber: "123456",
          PolicyNumber: "12345678",
          CarNumber: "CA1234AB",
          Price: "45.00",
          CurrencyType: "EUR",
          Duration: 30,
          Branch: "Офис Харманли",
          Otomobil: "Automobile",
          PaymentType: "Cash",
          StartDate: "2026-11-01",
        },
        body
      ),
      user: { role: 1, username: "admin1" },
    },
    res
  );
  const insert = queries.find((q) => q.sql.startsWith("INSERT INTO insurance"));
  return { status: res.statusCode, insert, body: res.body };
}

const workerHandler = handlerFor("post", "/worker/insurances");


(async () => {
  console.log("POST /admin/insurances — hollow insurance");

  await check("only admins can create one", async () => {
    // The kind is admin-only: the worker endpoint answers 403 before anything is
    // written, exactly like medical / civil.
    queries.length = 0;
    const res = makeRes();
    await workerHandler(
      {
        params: {},
        query: {},
        body: {
          Kind: "hollow",
          BlancNumber: "123456",
          PolicyNumber: "12345678",
          CarNumber: "CA1234AB",
          Branch: "Офис Харманли",
        },
        user: { role: 2, username: "worker1" },
      },
      res
    );
    eq(res.statusCode, 403, "status");
    ok(
      String(res.body && res.body.error).startsWith(
        "Only admins can create hollow insurance"
      ),
      "message: " + (res.body && res.body.error)
    );
    eq(
      queries.find((q) => q.sql.startsWith("INSERT INTO insurance")),
      undefined,
      "nothing is written"
    );
  });

  await check("it needs only the blanc and stores nothing else", async () => {
    // The body carries a whole border form; the hollow row keeps the blanc only.
    const r = await create({ Kind: "hollow" });
    eq(r.status, 201, "status");
    ok(r.insert, "insert issued");
    const p = r.insert.params;
    eq(p[COL.BlancNumber], "123456", "the blanc is kept");
    eq(p[COL.Kind], "hollow", "stored kind");
    eq(p[COL.CarNumber], "", "no car number");
    eq(p[COL.PolicyNumber], "", "no policy number");
    eq(p[COL.Price], "", "no price");
    eq(p[COL.Duration], 0, "no duration");
    eq(p[COL.CurrencyType], "", "no currency");
    eq(p[COL.Otomobil], "", "no vehicle type");
    eq(p[COL.StartDate], null, "no start date");
    eq(p[COL.PaymentType], "", "no payment type (a walk-in hollow was not paid)");
    eq(p[COL.BrokerId], null, "no broker");
    eq(p[COL.NonTurk], 0, "no non-Turk fee");
    eq(p[COL.CardFee], 0, "no card fee");
    eq(r.body && r.body.hollow, true, "the answer says it is hollow");
    eq(r.body && r.body.kind, "hollow", "and names the kind");
  });

  await check("it moves no money at all", async () => {
    const r = await create({ Kind: "hollow", Price: "45.00" });
    eq(r.status, 201, "status");
    eq(movements, [], "no cash / card movement");
    eq(brokerCharges, [], "no broker charge");
  });

  await check("the blanc is required", async () => {
    const r = await create({ Kind: "hollow", BlancNumber: "   " });
    eq(r.status, 400, "status");
    ok(
      String(r.body && r.body.error).startsWith("BlancNumber is required"),
      "message: " + (r.body && r.body.error)
    );
    eq(r.insert, undefined, "nothing is inserted");
  });

  await check("with a broker the blanc is that broker's blanc", async () => {
    const r = await create({ Kind: "hollow", BrokerId: 5 });
    eq(r.status, 201, "status");
    const p = r.insert.params;
    eq(p[COL.BrokerId], 5, "broker id");
    eq(p[COL.Broker], BROKER.Name, "broker name");
    eq(p[COL.PaymentType], "Broker", "broker payment type");
    eq(p[COL.Price], "", "still no price");
    eq(brokerCharges, [], "a hollow policy charges the broker nothing");
    eq(movements, [], "and moves no money");
  });

  await check("a blanc outside the broker's batches is refused unless forced", async () => {
    const rejected = await create(
      { Kind: "hollow", BrokerId: 5 },
      { blancInBatches: false }
    );
    eq(rejected.status, 422, "status");
    eq(
      rejected.body && rejected.body.code,
      "BLANC_OUTSIDE_BROKER_BATCHES",
      "error code"
    );
    eq(rejected.insert, undefined, "nothing is inserted");
    eq(autoBatches, [], "a rejected create adds no blanc to the batches");

    const forced = await create(
      { Kind: "hollow", BrokerId: 5, ForceOutsideBlancBatch: true },
      { blancInBatches: false }
    );
    eq(forced.status, 201, "forced status");
    ok(forced.insert, "forced insert issued");
    eq(
      autoBatches,
      [{ brokerId: 5, blancNumber: "123456", author: "admin1" }],
      "the forced blanc joins the broker's batches, so it is eaten"
    );
    eq(brokerCharges, [], "still no charge");
  });

  await check("a fee or a currency the form sent is dropped, not stored", async () => {
    // An older client posts the whole border form: none of it may reach a hollow
    // row, and the non-Turk tax (which a broker policy normally may not carry)
    // does not reject it either.
    const r = await create({
      Kind: "hollow",
      BrokerId: 5,
      NonTurk: true,
      CurrencyType: "TRY",
      CardFee: true,
    });
    eq(r.status, 201, "status");
    const p = r.insert.params;
    eq(p[COL.NonTurk], 0, "no non-Turk flag");
    eq(p[COL.CardFee], 0, "no card fee flag");
    eq(p[COL.CurrencyType], "", "no currency");
  });

  await check("an unknown broker is rejected", async () => {
    const r = await create({ Kind: "hollow", BrokerId: 999 });
    eq(r.status, 404, "status");
    eq(r.insert, undefined, "nothing is inserted");
  });

  if (failed) {
    console.log(`\n${passed} passed, ${failed} failed`);
    process.exit(1);
  }
  console.log(`\n${passed} passed, 0 failed`);
})();

