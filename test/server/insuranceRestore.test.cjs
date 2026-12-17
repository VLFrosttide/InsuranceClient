"use strict";

// Node test for the money side-effects of POST /insurances/:blancNumber/restore.
//
// A soft-deleted policy is brought back exactly as it was when it was deleted,
// and the money the deletion removed is re-applied: the policy's contribution
// is added back to current cash / the card balance / the Broker part of Total
// cash, and a (non-annulled) broker policy is charged back to the broker's
// balance. The row's Deleted flag is cleared.
//
// Like insuranceSearchFilter.test.cjs / insuranceEditCash.test.cjs, this loads
// the REAL server file (InsuranceServer/Requests/TierEndpoints.js, see
// test/serverPath.cjs) in a vm with its requires stubbed, registers the routes
// on a fake router, and then calls the restore handler directly with a fake
// req/res and a fake DB. The cash/card/broker helpers are stubbed with
// recorders so the test asserts exactly which movements the endpoint asks for.
//
// Run with:  node test/server/insuranceRestore.test.cjs   (or: npm test)

const fs = require("fs");
const vm = require("vm");
const { serverFile } = require("../serverPath.cjs");

const TIER_JS = serverFile("Requests", "TierEndpoints.js");

// --- fakes -------------------------------------------------------------------
const routes = [];
const queries = [];
const movements = [];
// Charges the endpoint asks Brokers.js to make against a broker's balance.
const brokerCharges = [];
let txCount = 0;
let txDepth = 0;
// When true the SELECT lookup returns no row (insurance "not found").
let missing = false;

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

// Copy of the real helper (Requests/CurrentCash.js) so amounts are parsed the
// same way in the test as on the server.
function toDecimal(value) {
  if (value === undefined || value === null || value === "") return null;
  const n =
    typeof value === "number" ? value : parseFloat(String(value).replace(",", "."));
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

const STUBS = {
  // The policy-create path loads the broker-request store for every policy;
  // these tests attach no files, so the shared no-op stub stands in
  // (test/serverStubs.cjs).
  "../db/brokerRequests.js": require("../serverStubs.cjs").brokerRequestsStub(),
  "../Mail/branchRouting.js": require(serverFile("Mail", "branchRouting.js")),
  // The server file is loaded for real; the modules it loads at start-up that
  // this test does not exercise get the shared harmless stub (test/serverStubs.cjs).
  "../Mail/attachmentDelivery.js": require("../serverStubs.cjs").attachmentDeliveryStub(),
  // The real kinds module (border / medical / civil), so the create, edit and
  // annul rules are exercised for real instead of being stubbed.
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
    toDecimal,
    recordCashMovement: async (
      conn,
      branch,
      username,
      type,
      amount,
      reason,
      currency
    ) => {
      const decimal = checkPositive(amount, reason);
      if (type !== "increase" && type !== "reduce") {
        throw new Error("type must be 'increase' or 'reduce'");
      }
      movements.push({
        where: "cash",
        type,
        amount: decimal,
        currency: currency || "EUR",
        branch: String(branch || ""),
        username,
        reason: reason.trim(),
      });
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
      if (type !== "increase" && type !== "reduce") {
        throw new Error("type must be 'increase' or 'reduce'");
      }
      if (source !== "Card" && source !== "Broker") {
        throw new Error("source must be 'Card' or 'Broker'");
      }
      movements.push({
        where: "total",
        source,
        type,
        amount: decimal,
        currency: currency || "EUR",
        branch: String(branch || ""),
        username,
        reason: reason.trim(),
      });
      return decimal;
    },
  },
  "./CardPayments.js": {
    recordCardPayment: async (conn, branch, username, amount, reason) => {
      const decimal = checkPositive(amount, reason);
      movements.push({
        where: "card",
        type: "increase",
        amount: decimal,
        currency: "",
        branch,
        username,
        reason: reason.trim(),
      });
      return decimal;
    },
    reduceCardBalance: async (conn, branch, username, amount, reason) => {
      const decimal = checkPositive(amount, reason);
      movements.push({
        where: "card",
        type: "reduce",
        amount: decimal,
        currency: "",
        branch,
        username,
        reason: reason.trim(),
      });
      return decimal;
    },
  },
  "./OrderTypes.js": {
    CURRENCY_ERROR: "Currency is always EUR for broker orders",
    expressFeeConfig: () => ({ enabled: false, amount: 0, currency: "EUR" }),
  },
  "./Brokers.js": {
    resolveBrokerByEmail: async () => null,
    decreaseBrokerForInsurance: async (conn, brokerId, price) => {
      brokerCharges.push({ brokerId, amount: Number(price) });
      return Number(price);
    },
    refreshBrokerBalance: async () => null,
    restoreBrokerForAnnulment: async () => {},
    restoreBrokerForDeletion: async () => {},
    adjustBrokerForPriceChange: async () => {},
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

// The row the lookups return. The UPDATE applies its SET clause onto it, so the
// final state reflects what the endpoint wrote.
let row = null;
// When set, a live policy with this number exists (the freed number was reused
// after the deletion); `restore` must refuse with 409 BLANC_REUSED.
let reusedNumber = "";

const fakeDb = {
  query: async (sql, params) => {
    const flat = String(sql).replace(/\s+/g, " ").trim();
    const p = params || [];
    queries.push({ sql: flat, params: p, inTx: txDepth > 0 });

    // The delete/restore lookup by the row identity.
    if (flat.startsWith("SELECT * FROM insurance WHERE id = ?")) {
      const hit =
        !missing && row && Number(row.id) === Number(p[0]) ? [{ ...row }] : [];
      return [hit];
    }
    // The restore lookup by the real number or by the row key.
    if (flat.startsWith("SELECT * FROM insurance WHERE Deleted = 1")) {
      const wanted = String(p[0] ?? "");
      const real = String(row?.OriginalBlancNumber || row?.BlancNumber || "");
      const hit =
        !missing &&
        row &&
        Number(row.Deleted) === 1 &&
        (real === wanted || String(row.BlancNumber) === wanted);
      return [hit ? [{ ...row }] : []];
    }
    // A live row with a number ("is this policy live" / "is the number free").
    if (
      flat.startsWith(
        "SELECT BlancNumber FROM insurance WHERE BlancNumber = ?"
      )
    ) {
      const wanted = String(p[0] ?? "");
      return [
        !missing && row && String(row.BlancNumber) === wanted
          ? [{ BlancNumber: row.BlancNumber }]
          : [],
      ];
    }
    // The reuse check: another live row already owns the freed number.
    if (flat.startsWith("SELECT id FROM insurance WHERE BlancNumber = ?")) {
      const wanted = String(p[0] ?? "");
      const hits = [];
      if (!missing && row && String(row.BlancNumber) === wanted) {
        hits.push({ id: row.id });
      }
      if (reusedNumber && wanted === reusedNumber) hits.push({ id: 999 });
      return [hits];
    }
    if (flat.startsWith("SELECT * FROM insurance")) {
      return [missing ? [] : row ? [{ ...row }] : []];
    }
    if (flat.startsWith("UPDATE insurance SET")) {
      const setPart = flat.slice(
        "UPDATE insurance SET".length,
        flat.indexOf(" WHERE ")
      );
      let paramIndex = 0;
      for (const assignment of setPart.split(",")) {
        const match = assignment.trim().match(/^(\w+)\s*=\s*(.+)$/);
        if (!match) continue;
        const column = match[1];
        const expression = match[2].trim();
        if (expression === "?") {
          row[column] = p[paramIndex];
          paramIndex += 1;
        } else if (/^null$/i.test(expression)) {
          row[column] = null;
        } else if (/^\d+$/.test(expression)) {
          row[column] = Number(expression);
        } else if (/^'.*'$/.test(expression)) {
          row[column] = expression.slice(1, -1);
        } else {
          row[column] = expression;
        }
      }
      return [{ affectedRows: 1 }];
    }
    if (flat.startsWith("UPDATE insurance_notes")) {
      return [{ affectedRows: 1 }];
    }
    return [[]];
  },
  withTransaction: async (fn) => {
    txCount++;
    txDepth++;
    try {
      return await fn(fakeDb);
    } finally {
      txDepth--;
    }
  },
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

if (typeof mod.exports.createTierRouter !== "function") {
  console.error("createTierRouter is not exported - server file changed?");
  process.exit(1);
}
mod.exports.createTierRouter(fakeDb);

const route = routes.find(
  (r) => r.method === "post" && r.path === "/insurances/:blancNumber/restore"
);
if (!route) {
  console.error("POST /insurances/:blancNumber/restore was not registered");
  process.exit(1);
}
// Last handler = the route body (the earlier ones are the auth middlewares).
const handler = route.handlers[route.handlers.length - 1];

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

// One-line description of a movement, mirroring the ledgers the user sees.
const describe = (m) =>
  m.where === "cash"
    ? `cash ${m.type} ${m.amount} ${m.currency} @ ${m.branch} (${m.reason}) by ${m.username}`
    : m.where === "total"
    ? `total/${m.source} ${m.type} ${m.amount} ${m.currency} @ ${m.branch} (${m.reason}) by ${m.username}`
    : `card ${m.type} ${m.amount} (${m.reason}) by ${m.username}`;

const BASE_ROW = {
  id: 7,
  BlancNumber: "1234567",
  PolicyNumber: "P-001",
  Price: "100.00",
  CurrencyType: "EUR",
  Branch: "Офис Харманли",
  PaymentType: "Cash",
  AnnulFee: 0,
  Annulled: 0,
  Deleted: 1,
  DeletedAt: null,
  DeletedBy: "admin1",
  BrokerId: null,
  Broker: "",
};

// Calls POST /insurances/:blancNumber/restore against a freshly seeded row and
// returns the response plus every balance movement / broker charge it asked for.
async function restore(opts = {}) {
  movements.length = 0;
  brokerCharges.length = 0;
  queries.length = 0;
  txCount = 0;
  missing = !!opts.missing;
  reusedNumber = opts.reusedNumber || "";
  row = { ...BASE_ROW, ...(opts.row || {}) };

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

  await handler(
    {
      params: { blancNumber: opts.routeBlanc || row.BlancNumber },
      query: {},
      body: opts.body || {},
      user: { role: 1, username: "admin1" },
    },
    res
  );

  return {
    status: res.statusCode,
    body: res.body,
    movements: movements.map(describe),
    brokerCharges: brokerCharges.map(
      (c) => `${c.amount} -> broker ${c.brokerId}`
    ),
    updated: queries
      .filter((q) => q.sql.startsWith("UPDATE insurance SET"))
      .map((q) => ({ params: q.params })),
    tx: txCount,
    row: { ...row },
  };
}

(async () => {
  console.log("POST /insurances/:blancNumber/restore — money side-effects");

  await check("restoring a live (non-deleted) policy is rejected", async () => {
    const r = await restore({ row: { Deleted: 0 } });
    eq(r.status, 400, "status");
    eq(r.body.error, "Insurance is not deleted", "message");
    eq(r.movements, [], "no movements expected");
    eq(r.brokerCharges, [], "no broker charge expected");
    eq(r.row.Deleted, 0, "the row is left live");
  });

  await check("restoring a missing policy returns 404", async () => {
    const r = await restore({ missing: true });
    eq(r.status, 404, "status");
    eq(r.body.error, "Insurance not found", "message");
    eq(r.movements, [], "no movements expected");
  });

  await check("a deleted cash policy re-adds its price to current cash", async () => {
    const r = await restore();
    eq(r.status, 200, "status");
    eq(
      r.movements,
      ["cash increase 100 EUR @ Офис Харманли (Restore 1234567) by admin1"],
      "movements"
    );
    eq(r.brokerCharges, [], "no broker charge expected");
    eq(r.row.Deleted, 0, "Deleted cleared");
    eq(r.row.DeletedAt, null, "DeletedAt cleared");
    eq(r.row.DeletedBy, null, "DeletedBy cleared");
    eq(r.body.restored, 100, "restored amount");
    eq(r.body.brokerCharge, 0, "broker charge amount");
  });

  await check("a deleted card policy re-adds its price to the card balance", async () => {
    const r = await restore({ row: { PaymentType: "Card" } });
    eq(
      r.movements,
      [
        "card increase 100 (Restore 1234567) by admin1",
        "total/Card increase 100 EUR @ Офис Харманли (Restore 1234567) by admin1",
      ],
      "movements"
    );
    eq(r.row.Deleted, 0, "Deleted cleared");
  });

  await check("an annulled policy re-adds only the kept annulment fee", async () => {
    // Only a broker's fee sits in the channel, so only that one comes back.
    const r = await restore({
      row: { Annulled: 1, AnnulReason: "broker", AnnulFee: 9 },
    });
    eq(
      r.movements,
      ["cash increase 9 EUR @ Офис Харманли (Restore 1234567) by admin1"],
      "movements"
    );
    eq(r.row.Deleted, 0, "Deleted cleared");
    eq(r.body.restored, 9, "restored amount");
  });

  await check("restoring an employee-fault annulment moves no cash", async () => {
    // The employee paid the tax through the payroll and the drawer had the
    // whole price back, so there is nothing to re-add: the tax must never
    // become cash of the branch.
    const r = await restore({
      row: { Annulled: 1, AnnulReason: "worker", AnnulFee: 9 },
    });
    eq(r.movements, [], "no cash comes back");
    eq(r.body.restored, 0, "nothing was removed from the channel");
    eq(r.row.Deleted, 0, "Deleted cleared");
  });

  await check("a broker policy re-adds Broker cash and re-charges the broker", async () => {
    const r = await restore({ row: { BrokerId: 7, Broker: "Euroins" } });
    eq(
      r.movements,
      [
        "total/Broker increase 100 EUR @ Офис Харманли (Restore 1234567) by admin1",
      ],
      "movements"
    );
    eq(r.brokerCharges, ["100 -> broker 7"], "broker is charged back");
    eq(r.body.brokerCharge, 100, "broker charge amount");
    eq(r.row.Deleted, 0, "Deleted cleared");
  });

  await check("an annulled broker policy is not charged back when the worker paid the fee", async () => {
    const r = await restore({
      row: {
        BrokerId: 7,
        Broker: "Euroins",
        Annulled: 1,
        AnnulReason: "worker",
        AnnulFee: 9,
      },
    });
    eq(
      r.movements,
      [],
      "the worker's tax was never in the Broker channel, so nothing comes back"
    );
    eq(r.brokerCharges, [], "the broker is not charged again");
    eq(r.body.brokerCharge, 0, "broker charge amount");
    eq(r.row.Deleted, 0, "Deleted cleared");
  });

  await check("an annulled broker policy is charged the fee again when the broker paid it", async () => {
    const r = await restore({
      row: {
        BrokerId: 7,
        Broker: "Euroins",
        Annulled: 1,
        AnnulReason: "broker",
        AnnulFee: 9,
      },
    });
    eq(r.brokerCharges, ["9 -> broker 7"], "the fee is charged back");
    eq(r.body.brokerCharge, 9, "broker charge amount");
    eq(r.row.Deleted, 0, "Deleted cleared");
  });

  await check("a deleted policy kept under a tombstone is restored by its real number", async () => {
    // The delete renamed the PRIMARY KEY (the real number is free for a new
    // policy) and kept it in OriginalBlancNumber.
    const r = await restore({
      row: { BlancNumber: "DEL#7#1234567", OriginalBlancNumber: "1234567" },
      routeBlanc: "1234567",
    });
    eq(r.status, 200, "status");
    eq(
      r.movements,
      ["cash increase 100 EUR @ Офис Харманли (Restore 1234567) by admin1"],
      "the money is re-added under the real number"
    );
    eq(r.row.BlancNumber, "1234567", "the real number is back");
    eq(r.row.OriginalBlancNumber, null, "the tombstone marker is cleared");
    eq(r.row.Deleted, 0, "Deleted cleared");
    ok(
      queries.some((q) => q.sql.startsWith("UPDATE insurance_notes")),
      "the notes follow the real number again"
    );
  });

  await check("restoring is refused once a new policy has taken the number", async () => {
    const r = await restore({ reusedNumber: "1234567" });
    eq(r.status, 409, "status");
    eq(r.body.code, "BLANC_REUSED", "code");
    ok(
      String(r.body.error).includes("cannot be restored"),
      "the message explains why"
    );
    eq(r.movements, [], "no money moves");
    eq(r.row.Deleted, 1, "the deleted row is left as it was");
  });

  await check("the row id names one exact deleted policy", async () => {
    // More than one deleted policy can exist for the same number over time; the
    // client sends the row id so the one the admin clicked is restored.
    const r = await restore({
      row: {
        id: 7,
        BlancNumber: "DEL#7#1234567",
        OriginalBlancNumber: "1234567",
      },
      routeBlanc: "9999999",
      body: { InsuranceId: 7 },
    });
    eq(r.status, 200, "status");
    eq(r.row.BlancNumber, "1234567", "the real number is back");
    ok(
      queries.some((q) =>
        q.sql.startsWith("SELECT * FROM insurance WHERE id = ?")
      ),
      "the row was found by its id"
    );
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();