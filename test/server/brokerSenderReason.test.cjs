"use strict";

// Node test for the *reason* a broker email is not shown
// (InsuranceServer/Mail/brokerSenders.js -> explainBrokerEmail).
//
// "Why is this email not coming in?" used to be unanswerable: ProcessEmail only
// had a yes/no decision, so a sender missing from broker_emails, a cut-off
// broker, an unpaid bill and a negative balance all looked identical (and
// invisible). explainBrokerEmail names the gate, and ProcessEmail/Mail.js log
// it. These cases pin that table down.
//
// Run with:  node test/server/brokerSenderReason.test.cjs   (or: npm test)

const fs = require("fs");
const vm = require("vm");
const { serverFile } = require("../serverPath.cjs");

const SENDERS_JS = serverFile("Mail", "brokerSenders.js");

// --- fakes -------------------------------------------------------------------
const state = {
  broker: null, // what resolveBrokerByEmail answers
  balance: 0,
  cutOffFlag: 0,
  bill: false,
  allowNegative: false,
  resolveThrows: false,
  warnings: [],
  errors: [],
};

const STUBS = {
  // The static fallback list: one known address, so a database failure can be
  // told apart from "not a broker at all".
  "../db/BrokerInfo.js": { BrokerData: { Known: ["known@broker.test"] } },
  "./branchRouting.js": {
    extractAddress: (from) => {
      const text = String(from || "");
      const match = text.match(/<([^>]+)>/);
      return String(match ? match[1] : text).trim().toLowerCase();
    },
  },
  "../Requests/Brokers.js": {
    resolveBrokerByEmail: async () => {
      if (state.resolveThrows) throw new Error("db down");
      return state.broker;
    },
    getBrokerAllowNegativeBalance: async () => state.allowNegative,
  },
  "../Requests/BrokerCutOff.js": {
    isCutOffByBill: async () => state.bill,
  },
};

const db = {
  query: async () => [[{ CashBalance: state.balance, CutOff: state.cutOffFlag }]],
};

const mod = { exports: {} };
const CTX = {
  console: {
    log: () => {},
    warn: (message) => state.warnings.push(String(message)),
    error: (message) => state.errors.push(String(message)),
  },
  module: mod,
  exports: mod.exports,
  Buffer,
  process,
  Date,
};
CTX.require = (id) => {
  if (!Object.prototype.hasOwnProperty.call(STUBS, id)) {
    throw new Error("unexpected require in brokerSenders.js: " + id);
  }
  return STUBS[id];
};
vm.createContext(CTX);
vm.runInContext(fs.readFileSync(SENDERS_JS, "utf8"), CTX, {
  filename: "Mail/brokerSenders.js",
});
const { explainBrokerEmail, shouldShowBrokerEmail, setDb } = mod.exports;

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
function eq(actual, expected, label) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${label}: expected ${e}, got ${a}`);
}
function ok(cond, label) {
  if (!cond) throw new Error(label || "expected truthy");
}

const FROM = "Ayşe Sezgin <ayse@balkantravel.com.tr>";

function reset() {
  state.broker = { id: 7, name: "Balkan Travel", cutOff: false };
  state.balance = 100;
  state.cutOffFlag = 0;
  state.bill = false;
  state.allowNegative = false;
  state.resolveThrows = false;
  state.warnings = [];
  state.errors = [];
  setDb(db);
}

// --- the table ---------------------------------------------------------------
(async () => {
  console.log("explainBrokerEmail: why a broker email is (not) a card");

  await check("a message without a sender address is refused", async () => {
    reset();
    const verdict = await explainBrokerEmail("");
    eq(verdict.showable, false, "showable");
    eq(verdict.reason, "no-sender", "reason");
  });

  await check("an unregistered address is 'unknown-sender'", async () => {
    reset();
    state.broker = null;
    const verdict = await explainBrokerEmail(FROM);
    eq(verdict.showable, false, "showable");
    eq(verdict.reason, "unknown-sender", "reason");
    eq(verdict.address, "ayse@balkantravel.com.tr", "address");
    ok(verdict.text.includes("ayse@balkantravel.com.tr"), "names the address");
  });

  await check("a manually cut-off broker is 'cut-off'", async () => {
    reset();
    state.broker = { id: 7, name: "Balkan Travel", cutOff: true };
    const verdict = await explainBrokerEmail(FROM);
    eq(verdict.reason, "cut-off", "reason");
    eq(verdict.showable, false, "showable");
  });

  await check("CutOff in the row (stale broker object) is 'cut-off' too", async () => {
    reset();
    state.cutOffFlag = 1;
    const verdict = await explainBrokerEmail(FROM);
    eq(verdict.reason, "cut-off", "reason");
  });

  await check("an unpaid bill past its grace is 'bill-cut-off'", async () => {
    reset();
    state.bill = true;
    const verdict = await explainBrokerEmail(FROM);
    eq(verdict.reason, "bill-cut-off", "reason");
    eq(verdict.showable, false, "showable");
  });

  await check("a negative balance with negative not allowed is refused", async () => {
    reset();
    state.balance = -12.5;
    state.allowNegative = false;
    const verdict = await explainBrokerEmail(FROM);
    eq(verdict.reason, "negative-balance", "reason");
    eq(verdict.balance, -12.5, "balance");
    eq(verdict.allowNegativeBalance, false, "allowNegativeBalance");
    ok(verdict.text.includes("-12.5"), "the text carries the balance");
  });

  await check("the same negative balance is allowed when the toggle is on", async () => {
    reset();
    state.balance = -12.5;
    state.allowNegative = true;
    const verdict = await explainBrokerEmail(FROM);
    eq(verdict.showable, true, "showable");
    eq(verdict.reason, null, "reason");
  });

  await check("a healthy broker is allowed and named", async () => {
    reset();
    const verdict = await explainBrokerEmail(FROM);
    eq(verdict.showable, true, "showable");
    eq(verdict.reason, null, "reason");
    eq(verdict.broker.name, "Balkan Travel", "broker");
    ok(verdict.text.includes("Balkan Travel"), "the text names the broker");
  });


  await check("a DB failure falls back to the seed list (known address)", async () => {
    reset();
    state.resolveThrows = true;
    const verdict = await explainBrokerEmail("Known <known@broker.test>");
    eq(verdict.showable, true, "showable");
    eq(verdict.reason, null, "reason");
    ok(verdict.error.includes("db down"), "the db error is reported");
    ok(state.errors.length > 0, "the failure is still logged as before");
  });

  await check("a DB failure says 'lookup-failed', not 'unknown-sender'", async () => {
    reset();
    state.resolveThrows = true;
    const verdict = await explainBrokerEmail(FROM);
    eq(verdict.showable, false, "showable");
    eq(verdict.reason, "lookup-failed", "reason");
    ok(verdict.text.includes("unreachable"), "the text says it was unreachable");
  });

  await check("without a database the seed list decides", async () => {
    reset();
    setDb(null);
    const known = await explainBrokerEmail("known@broker.test");
    eq(known.showable, true, "known address");
    const unknown = await explainBrokerEmail(FROM);
    eq(unknown.showable, false, "unknown address");
    eq(unknown.reason, "unknown-sender", "reason");
  });

  await check("shouldShowBrokerEmail mirrors the verdict", async () => {
    reset();
    eq(await shouldShowBrokerEmail(FROM), true, "allowed");
    state.broker = { id: 7, name: "Balkan Travel", cutOff: true };
    eq(await shouldShowBrokerEmail(FROM), false, "cut off");
    state.broker = null;
    eq(await shouldShowBrokerEmail(FROM), false, "unknown");
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exitCode = 1;
})();

