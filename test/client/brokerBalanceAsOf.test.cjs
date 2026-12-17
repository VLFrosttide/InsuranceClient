"use strict";

// Node test for the brokers tab's day picker (the ?asOf= date field above the
// list). The interesting parts are pure functions that live in
// renderer/WorkPage/WorkPage.js, which touches the DOM the moment it is loaded:
// this test cuts that block out of the REAL file - from the `let brokerAsOfDate`
// declaration up to the brokersView() function - and runs it in a vm. If the
// block is ever moved or renamed the markers stop matching and the test fails
// loudly instead of silently testing nothing.
//
// What must hold:
//   - with no day picked the list request is exactly what it was before
//     (?includeDeleted=1 for an admin, nothing for anyone else);
//   - a picked day travels as ?asOf=YYYY-MM-DD, next to the admin flag;
//   - the Balance column reads today's CashBalance without a day and the
//     server's CashBalanceAt with one, and a row the server could not answer for
//     stays empty instead of falling back to today's number (which would show
//     the wrong day without saying so).
//
// Run with:  node test/client/brokerBalanceAsOf.test.cjs   (or: npm test)

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.join(__dirname, "..", "..");
const WORKPAGE_JS = path.join(ROOT, "renderer", "WorkPage", "WorkPage.js");

const START_MARKER = 'let brokerAsOfDate = "";';
const END_MARKER = "async function brokersView() {";

const src = fs.readFileSync(WORKPAGE_JS, "utf8");
const start = src.indexOf(START_MARKER);
const end = src.indexOf(END_MARKER);
if (start < 0 || end < 0 || end <= start) {
  console.error(
    "Could not locate the brokers day picker in WorkPage.js (markers moved?)"
  );
  process.exit(1);
}
const block = src.slice(start, end);

// --- shared context ----------------------------------------------------------
// The helpers only need URLSearchParams; the DOM chips they build are never
// touched here.
const CTX = { console, URLSearchParams };
vm.createContext(CTX);
vm.runInContext(block, CTX, {
  filename: "WorkPage.js#brokerAsOf",
});

const { brokerListUrl, brokerBalanceShown } = CTX;

// --- tiny assert helper ------------------------------------------------------
let passed = 0;
let failed = 0;
function check(name, fn) {
  try {
    fn();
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

// --- the request -------------------------------------------------------------
check("without a day the list request is unchanged", () => {
  eq(brokerListUrl(false, ""), "/brokers", "a worker's own broker");
  eq(brokerListUrl(true, ""), "/brokers?includeDeleted=1", "an admin's list");
});

check("a picked day travels as asOf", () => {
  eq(
    brokerListUrl(false, "2026-11-30"),
    "/brokers?asOf=2026-11-30",
    "a plain broker account"
  );
  eq(
    brokerListUrl(true, "2026-11-30"),
    "/brokers?includeDeleted=1&asOf=2026-11-30",
    "an admin keeps the Restore panel and gets the day"
  );
});

// --- the figure the column shows ---------------------------------------------
const row = { CashBalance: 10, CashBalanceAt: 70 };

check("today is today's stored balance", () => {
  eq(brokerBalanceShown(row, ""), 10);
  eq(brokerBalanceShown(row, null), 10);
});

check("a picked day is the balance at the end of it", () => {
  eq(brokerBalanceShown(row, "2026-11-30"), 70);
});

check("a row without an as-of figure stays empty", () => {
  // A sub-broker read by its own account: the server sends no figure, and
  // falling back to today's 10 would label the wrong day.
  eq(brokerBalanceShown({ CashBalance: 10 }, "2026-11-30"), undefined);
  eq(brokerBalanceShown({ CashBalance: null, CashBalanceAt: null }, "2026-11-30"), null);
});

check("a missing row is not a crash", () => {
  eq(brokerBalanceShown(null, ""), undefined);
  eq(brokerBalanceShown(undefined, "2026-11-30"), undefined);
});

// --- the wiring inside brokersView -------------------------------------------
check("the list is read with the picked day", () => {
  if (!src.includes("brokerListUrl(isAdmin, requestedAsOf)")) {
    throw new Error("brokersView must pass the picked day to the request");
  }
  if (!src.includes('data.asOf')) {
    throw new Error("the day the server applied has to be checked");
  }
});

check("the balance column follows the day", () => {
  if (!src.includes('key: asOf ? "CashBalanceAt" : "CashBalance",')) {
    throw new Error("the column must read the as-of figure while a day is picked");
  }
  if (!src.includes("brokerBalanceShown(b, asOf)")) {
    throw new Error("the cell's colour has to follow the figure it shows");
  }
});

check("the figures above the table follow the day too", () => {
  if (!src.includes("brokerStatsStrip(")) {
    throw new Error("the figures strip is still built by brokerStatsStrip");
  }
  if (!src.includes("CashBalance: brokerBalanceShown(b, asOf)")) {
    throw new Error("the strip must be summed from the shown figures");
  }
});

check("the Brokers tab is for admins only", () => {
  const from = src.indexOf("const NAV_DEFS = {");
  if (from < 0) throw new Error("NAV_DEFS not found");
  const nav = src.slice(from);
  const admin = nav.slice(0, nav.indexOf("  2: ["));
  const worker = nav.slice(nav.indexOf("  2: ["), nav.indexOf("  3: ["));
  const client = nav.slice(nav.indexOf("  3: ["));
  if (!/\{ key: "nav\.brokers", load: brokersView \}/.test(admin)) {
    throw new Error("the admin keeps the Brokers tab");
  }
  if (/nav\.brokers|brokersView/.test(worker)) {
    throw new Error("employees must not get the Brokers tab");
  }
  if (/nav\.brokers|brokersView/.test(client)) {
    throw new Error("broker accounts do not have it either");
  }
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
