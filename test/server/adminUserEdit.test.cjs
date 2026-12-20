"use strict";

// Node test for the Users panel's Edit dialog:
//
//   1. the client (renderer/WorkPage/WorkPage.js): the Edit dialog can change
//      the broker a self-registered account asked for (users.RequestedBrokerName)
//      and sends it in the PATCH; the Main broker select is offered only while
//      the linked broker works as a sub-broker (visibleWhen), and changing the
//      Broker select moves the field with it;
//   2. buildForm (cut out of WorkPage.js and run for real): a field whose
//      visibleWhen is false is hidden and left out of the submitted payload;
//   3. the server (InsuranceServer/Requests/TierEndpoints.js, loaded in a vm):
//      PATCH /admin/users/:username stores RequestedBrokerName (trimmed, empty
//      becomes NULL) and refuses a name longer than 100 characters.
//
// Run with:  node test/server/adminUserEdit.test.cjs   (or: npm test)

const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { serverFile } = require("../serverPath.cjs");

const ROOT = path.join(__dirname, "..", "..");
const WORKPAGE_JS = path.join(ROOT, "renderer", "WorkPage", "WorkPage.js");
const COMMON_JS = path.join(ROOT, "renderer", "common.js");
const TIER_JS = serverFile("Requests", "TierEndpoints.js");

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
function ok(value, msg) {
  if (!value) throw new Error(msg || "expected a truthy value");
}

// ---------------------------------------------------------------------------
// 1) The client source: the Edit dialog
// ---------------------------------------------------------------------------
const pageSource = fs.readFileSync(WORKPAGE_JS, "utf8");
const flat = (text) => text.replace(/\s+/g, " ");

function cutFunction(marker) {
  const start = pageSource.indexOf(marker);
  if (start < 0) {
    throw new Error(`Could not locate ${marker} in WorkPage.js (moved?)`);
  }
  const tail = pageSource.slice(start);
  const closing = /\r?\n\}\r?\n/.exec(tail);
  if (!closing) throw new Error("Could not find the end of " + marker);
  return tail.slice(0, closing.index + closing[0].length);
}

const usersStart = pageSource.indexOf("async function adminUsers() {");
const usersEnd = pageSource.indexOf("\nfunction registerUserForm()", usersStart);
const USERS = flat(
  usersStart >= 0 && usersEnd > usersStart
    ? pageSource.slice(usersStart, usersEnd)
    : ""
);
const BUILD_FORM = flat(
  cutFunction("function buildForm(spec, onSubmit, submitLabel) {")
);

console.log("Users panel - Edit dialog (client + server)");

(async () => {
await check("the Edit dialog has a Requested broker field", () => {
  ok(USERS.includes('key: "requestedBroker"'), "the field is in the spec");
  ok(
    USERS.includes('label: t("requestedBroker")'),
    "labelled Requested broker"
  );
  ok(
    USERS.includes('value: String(u.RequestedBrokerName || "")'),
    "shows what the account asked for"
  );
  ok(
    USERS.includes(
      'userPatch.RequestedBrokerName = String( payload.requestedBroker ?? "" ).trim()'
    ),
    "the save sends the new name"
  );
});

await check("Main broker is offered only for a sub-broker", () => {
  ok(USERS.includes('key: "mainBroker"'), "the field exists");
  ok(USERS.includes("visibleWhen: (controls) =>"), "guarded by visibleWhen");
  ok(
    USERS.includes("Number(b.IsSubBroker) === 1") &&
      USERS.includes("Number(b.ParentBrokerId) > 0"),
    "a broker is a sub-broker when flagged or given a main broker"
  );
  ok(
    /visibleWhen: \(controls\) => \{[\s\S]{0,400}isSubBroker\(/.test(USERS),
    "the guard asks whether the picked broker is a sub-broker"
  );
  ok(
    USERS.includes("onChange: (controls) => {") &&
      USERS.includes("mainBrokerOptionsFor(pickedId)"),
    "changing the Broker select rebuilds the Main broker options"
  );
});

await check("buildForm honours visibleWhen", () => {
  ok(BUILD_FORM.includes("s.visibleWhen"), "the condition is read");
  ok(
    BUILD_FORM.includes(
      'if (typeof s.visibleWhen === "function" && !isShown(s)) continue;'
    ),
    "a hidden field is left out of the payload"
  );
  ok(
    BUILD_FORM.includes('holder.style.display = shown ? "" : "none"'),
    "and its holder is hidden"
  );
});

// ---------------------------------------------------------------------------
// buildForm run for real in a small stub DOM
// ---------------------------------------------------------------------------
function makeNode(tag) {
  const listeners = new Map();
  const classes = new Set();
  const node = {
    tagName: String(tag || "div").toUpperCase(),
    children: [],
    dataset: {},
    style: {},
    textContent: "",
    value: "",
    placeholder: "",
    checked: false,
    disabled: false,
    selected: false,
    id: "",
    title: "",
    type: "",
    html: "",
    classList: {
      add(...names) {
        names.forEach((n) => classes.add(n));
      },
      remove(...names) {
        names.forEach((n) => classes.delete(n));
      },
      contains: (name) => classes.has(name),
      toggle(name, force) {
        const on = force === undefined ? !classes.has(name) : !!force;
        if (on) classes.add(name);
        else classes.delete(name);
      },
    },
    setAttribute(name, value) {
      if (name === "class") node.className = String(value);
      else node.attrs = Object.assign(node.attrs || {}, { [name]: value });
    },
    getAttribute(name) {
      return node.attrs && name in node.attrs ? node.attrs[name] : null;
    },
    removeAttribute() {},
    appendChild(child) {
      node.children.push(child);
      return child;
    },
    replaceChildren(...kids) {
      node.children = kids;
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    async dispatch(type, event) {
      const ev = event || { preventDefault() {} };
      for (const fn of listeners.get(type) || []) await fn(ev);
    },
    focus() {},
    select() {},
    querySelector() {
      return null;
    },
    get className() {
      return [...classes].join(" ");
    },
    set className(value) {
      classes.clear();
      String(value)
        .split(/\s+/)
        .filter(Boolean)
        .forEach((name) => classes.add(name));
    },
    get innerHTML() {
      return node.html;
    },
    set innerHTML(value) {
      node.html = String(value);
    },
  };
  return node;
}

const storage = new Map([["lang", "en"]]);
const document = {
  documentElement: { lang: "" },
  body: makeNode("body"),
  visibilityState: "visible",
  readyState: "complete",
  createElement: (tag) => makeNode(tag),
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
};
const clientCtx = {
  console,
  document,
  localStorage: {
    getItem: (key) => (storage.has(key) ? storage.get(key) : null),
    setItem: (key, value) => storage.set(key, String(value)),
    removeItem: (key) => storage.delete(key),
    clear: () => storage.clear(),
  },
  addEventListener() {},
  removeEventListener() {},
  setTimeout,
  clearTimeout,
  setInterval,
  clearInterval,
};
clientCtx.window = clientCtx;
vm.createContext(clientCtx);
vm.runInContext(fs.readFileSync(COMMON_JS, "utf8"), clientCtx, {
  filename: "common.js",
});
const helpersStart = pageSource.indexOf("let fieldIdCounter = 0;");
const helpersEnd = pageSource.indexOf("// Table helper", helpersStart);
if (helpersStart < 0 || helpersEnd < 0) {
  console.error("Could not locate the form helpers in WorkPage.js (moved?)");
  process.exit(1);
}
vm.runInContext(pageSource.slice(helpersStart, helpersEnd), clientCtx, {
  filename: "WorkPage.js#formHelpers",
});

await check("a visibleWhen field is hidden until its condition holds, and hidden values stay out of the payload", async () => {
  const submitted = [];
  let changes = 0;
  const form = vm.runInContext("buildForm", clientCtx)(
    [
      {
        key: "broker",
        label: "Broker",
        type: "select",
        options: [
          { label: "—", value: "" },
          { label: "Main", value: "1" },
          { label: "Sub", value: "2" },
        ],
        value: "",
        onChange: () => changes++,
      },
      {
        key: "mainBroker",
        label: "Main broker",
        type: "select",
        options: [
          { label: "—", value: "" },
          { label: "Main", value: "1" },
        ],
        value: "",
        visibleWhen: (controls) => controls.broker.value === "2",
      },
      { key: "requestedBroker", label: "Requested broker", value: "Old" },
    ],
    async (payload) => submitted.push(payload),
    "Save"
  );

  const brokerHolder = form.children[0];
  const mainHolder = form.children[1];
  const requestedHolder = form.children[2];
  const brokerSelect = brokerHolder.children[1];
  const mainSelect = mainHolder.children[1];
  const requestedInput = requestedHolder.children[1];

  eq(mainHolder.style.display, "none", "hidden for a broker that is not a sub");

  brokerSelect.value = "2";
  await brokerSelect.dispatch("change");
  eq(mainHolder.style.display, "", "shown for a sub-broker");
  ok(changes >= 1, "the onChange hook ran");

  mainSelect.value = "1";
  requestedInput.value = "New Name";
  await form.dispatch("submit");
  eq(
    submitted[0],
    { broker: "2", mainBroker: "1", requestedBroker: "New Name" },
    "the payload carries the visible fields"
  );

  brokerSelect.value = "1";
  await brokerSelect.dispatch("change");
  eq(mainHolder.style.display, "none", "hidden again for a main broker");
  await form.dispatch("submit");
  ok(
    !Object.prototype.hasOwnProperty.call(submitted[1], "mainBroker"),
    "a hidden field is not sent"
  );
  eq(submitted[1].requestedBroker, "New Name", "the rest still travels");
});

// ---------------------------------------------------------------------------
// 2) The server handler
// ---------------------------------------------------------------------------
const routes = [];
const updates = [];
const users = [
  {
    Username: "worker1",
    Role: "3",
    BrokerId: null,
    IsBrokerOwner: 0,
    RequestedBrokerName: "Old Name",
  },
];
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
const fakeDb = {
  query: async (sql, params) => {
    const s = String(sql).replace(/\s+/g, " ").trim();
    const p = params || [];
    if (
      s ===
      "SELECT Username, Role, BrokerId, IsBrokerOwner FROM users WHERE Username = ? AND Deleted = 0"
    ) {
      const u = users.find((row) => row.Username === String(p[0]));
      return [u ? [{ ...u }] : []];
    }
    if (/^UPDATE users SET /.test(s)) {
      updates.push({ sql: s, params: p });
      return [{ affectedRows: 1 }];
    }
    throw new Error("unexpected SQL in test: " + s);
  },
  withTransaction: async (fn) => fn(fakeDb),
};

const STUBS = {
  "../db/brokerRequests.js": require("../serverStubs.cjs").brokerRequestsStub(),
  "../Mail/branchRouting.js": require(serverFile("Mail", "branchRouting.js")),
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
    recordCashMovement: async () => 0,
    recordCashLedgerOnly: async () => 0,
    recordChannelMovement: async () => 0,
    movePolicyBranch: async () => {},
    toDecimal: (v) =>
      v === null || v === undefined || v === "" ? null : Number(v),
  },
  "./CardPayments.js": {
    recordCardPayment: async () => 0,
    reduceCardBalance: async () => 0,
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
    restoreBrokerForAnnulment: async () => {},
    restoreBrokerForDeletion: async () => {},
    adjustBrokerForPriceChange: async () => {},
    getBrokerAllowNegativeBalance: async () => true,
    salePricingFor: async () => ({ pricing: {} }),
    loadOwnBrokerTariffs: async () => ({}),
    attachSubBrokerStatus: async () => {},
    computePolicyTariffPrice: () => null,
  },
  "./BrokerCutOff.js": { isCutOffByBill: async () => false },
  "./PaymentSchedule.js": { getSchedule: async () => null },
  "../db/branches.js": { isBranchEnabled: async () => true },
  "../Mail/SendReply.js": { sendReply: async () => {} },
  "../Mail/mailStore.js": { markAnswered: () => null },
  "../Mail/threadHistory.js": { fetchThreadConversation: async () => null },
};
const mod = { exports: {} };
const serverCtx = { console, module: mod, exports: mod.exports, Buffer, process };
serverCtx.require = (id) => {
  if (!Object.prototype.hasOwnProperty.call(STUBS, id)) {
    throw new Error("unexpected require in TierEndpoints.js: " + id);
  }
  return STUBS[id];
};
vm.createContext(serverCtx);
vm.runInContext(fs.readFileSync(TIER_JS, "utf8"), serverCtx, {
  filename: "Requests/TierEndpoints.js",
});
mod.exports.createTierRouter(fakeDb);

function routeHandler(method, routePath) {
  const route = routes.find((r) => r.method === method && r.path === routePath);
  if (!route) {
    throw new Error(`${method.toUpperCase()} ${routePath} is not registered`);
  }
  return route.handlers[route.handlers.length - 1];
}
async function patchUser(body) {
  const res = {
    statusCode: 200,
    body: null,
    status(code) {
      res.statusCode = code;
      return res;
    },
    json(payload) {
      res.body = payload;
      return res;
    },
  };
  const req = {
    params: { username: "worker1" },
    query: {},
    body,
    user: { username: "admin1", role: "1" },
  };
  await routeHandler("patch", "/admin/users/:username")(req, res);
  return res;
}

await check("PATCH /admin/users/:username stores a trimmed RequestedBrokerName", async () => {
  updates.length = 0;
  const r = await patchUser({ RequestedBrokerName: "  Euroins  " });
  eq(r.statusCode, 200, "status");
  eq(updates.length, 1, "one update");
  eq(
    updates[0].sql,
    "UPDATE users SET RequestedBrokerName = ? WHERE Username = ?",
    "the requested broker is written"
  );
  eq(updates[0].params, ["Euroins", "worker1"], "trimmed and named user");
});

await check("the camelCase requestedBrokerName is accepted too", async () => {
  updates.length = 0;
  const r = await patchUser({ requestedBrokerName: "Bulsig" });
  eq(r.statusCode, 200, "status");
  eq(updates[0].params, ["Bulsig", "worker1"], "stored");
});

await check("an empty requested broker clears the column", async () => {
  updates.length = 0;
  const r = await patchUser({ RequestedBrokerName: "   " });
  eq(r.statusCode, 200, "status");
  eq(updates[0].params, [null, "worker1"], "NULL clears what was asked");
});

await check("a requested broker longer than 100 characters is refused", async () => {
  updates.length = 0;
  const r = await patchUser({ RequestedBrokerName: "x".repeat(101) });
  eq(r.statusCode, 400, "bad request");
  eq(updates, [], "nothing is written");
});

await check("the requested broker can move together with the broker link", async () => {
  updates.length = 0;
  const r = await patchUser({ BrokerId: null, RequestedBrokerName: "New" });
  eq(r.statusCode, 200, "status");
  ok(
    updates[0].sql.includes("BrokerId = ?") &&
      updates[0].sql.includes("RequestedBrokerName = ?"),
    "both columns in one update"
  );
  eq(updates[0].params, [null, "New", "worker1"], "both values and the user");
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
})();
