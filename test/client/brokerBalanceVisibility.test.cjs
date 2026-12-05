"use strict";

// Node test for hiding a broker's balance from employees (role 2).
//
// An employee works the brokers tab - they record top-ups and hand-overs, hand
// out blancs - but the balance itself is the owner's business, and so is the
// last payment (money the broker paid: a balance movement). So for a worker the
// brokers table has neither the Balance nor the Last payment column, the totals
// strip keeps only the broker count, the names and rows are not entry points to
// the balance history, and the history refuses to paint even if a stale handler
// tries. The server answers CashBalance = null and LastPayment* = null for a
// worker as well (test/server/brokerLastPayment.test.cjs and
// brokerHistory.test.cjs), so the figures are not even on the wire.
//
// canSeeBrokerBalance / brokerStatsStrip are the REAL functions cut out of
// renderer/WorkPage/WorkPage.js (which cannot be loaded directly) and run in a
// vm with `el` / `t` / `money` stubbed; the wiring around them is checked in the
// source, like the other WorkPage tests do.
//
// Run with:  node test/client/brokerBalanceVisibility.test.cjs   (or: npm test)

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.join(__dirname, "..", "..");
const WORKPAGE_JS = path.join(ROOT, "renderer", "WorkPage", "WorkPage.js");
const COMMON_JS = path.join(ROOT, "renderer", "common.js");
const source = fs.readFileSync(WORKPAGE_JS, "utf8");
const common = fs.readFileSync(COMMON_JS, "utf8");

// One function, from its first line to the first "}" at column 0 (CRLF file).
function cutFunction(marker) {
  const start = source.indexOf(marker);
  if (start === -1) {
    console.error("Could not find in WorkPage.js: " + marker);
    process.exit(1);
  }
  const tail = source.slice(start);
  const closing = /\r?\n\}\r?\n/.exec(tail);
  if (!closing) {
    console.error("Could not find the end of " + marker);
    process.exit(1);
  }
  return tail.slice(0, closing.index + closing[0].length);
}

// --- fake DOM just rich enough for brokerStatsStrip --------------------------
function makeNode(tag, text, attrs) {
  const node = {
    tag,
    text: text === undefined || text === null ? "" : String(text),
    children: [],
    className: (attrs && attrs.class) || "",
    attrs: Object.assign({}, attrs),
  };
  node.appendChild = (child) => {
    node.children.push(child);
    return child;
  };
  return node;
}

const CTX = {
  console,
  el: makeNode,
  t: (key) => `T:${key}`,
  money: (v) =>
    v === null || v === undefined ? "" : `EUR ${Number(v).toFixed(2)}`,
  userRole: "2",
};
vm.createContext(CTX);
vm.runInContext(
  cutFunction("function canSeeBrokerBalance() {") +
    "\n" +
    cutFunction("function brokerStatsStrip(brokers, showBalance = true) {"),
  CTX,
  { filename: "WorkPage.js#brokerBalanceVisibility" }
);
const { canSeeBrokerBalance, brokerStatsStrip } = CTX;

let passed = 0;
let failed = 0;
function check(name, fn) {
  try {
    fn();
    passed++;
    console.log("  PASS  " + name);
  } catch (err) {
    failed++;
    console.log("  FAIL  " + name);
    console.log("        " + (err && err.message ? err.message : err));
  }
}
function eq(actual, expected, label) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${label}: expected ${e}, got ${a}`);
}
function ok(value, label) {
  if (!value) throw new Error(label || "expected a truthy value");
}

// The KPI cards of a rendered strip, as { label, value } pairs.
function kpisOf(strip) {
  return strip.children.map((card) => ({
    label: (card.children[0] || {}).text,
    value: (card.children[1] || {}).text,
  }));
}

const BROKERS = [
  { Name: "Ahmed", CashBalance: 120 },
  { Name: "Beta", CashBalance: -40 },
];

console.log("Brokers tab - the balance is not shown to employees");

check("only an admin and a broker client may see a broker's balance", () => {
  CTX.userRole = "2";
  eq(canSeeBrokerBalance(), false, "an employee may not");
  CTX.userRole = "1";
  eq(canSeeBrokerBalance(), true, "an admin may");
  CTX.userRole = "3";
  eq(canSeeBrokerBalance(), true, "a broker client sees its own");
  CTX.userRole = "2";
});

check("the totals strip keeps only the broker count for an employee", () => {
  const strip = brokerStatsStrip(BROKERS, false);
  eq(strip.className, "brokers-kpis", "the strip is still rendered");
  eq(kpisOf(strip).length, 1, "one card instead of four");
  eq(kpisOf(strip)[0].label, "T:brokersStatCount", "the count stays");
  eq(kpisOf(strip)[0].value, "2", "and it counts the brokers");
});

check("an admin still gets the money cards", () => {
  const strip = brokerStatsStrip(BROKERS, true);
  const labels = kpisOf(strip).map((k) => k.label);
  eq(
    labels,
    [
      "T:brokersStatCount",
      "T:brokersStatBalance",
      "T:brokersStatPrepaid",
      "T:brokersStatNegativeTotal",
    ],
    "count and the three balance totals"
  );
  eq(kpisOf(strip)[1].value, "EUR 80.00", "120 - 40");
  eq(kpisOf(strip)[2].value, "EUR 120.00", "prepaid");
  eq(kpisOf(strip)[3].value, "EUR -40.00", "negative");
});

check("the workers view asks for the strip without the money", () => {
  ok(
    source.includes("const showBalance = canSeeBrokerBalance();"),
    "the view works out the permission once"
  );
  ok(
    source.includes("brokerStatsStrip(") &&
      source.includes("CashBalance: brokerBalanceShown(b, asOf)"),
    "the strip is summed from the figures the table shows"
  );
  ok(/\r?\n\s+showBalance\r?\n\s+\);/.test(source), "and it is told what to show");
  ok(
    source.includes("brokerNameCell(b, isAdmin, showBalance)"),
    "the name cell is told what to show"
  );
});

check("the balance column exists only for the users allowed to see it", () => {
  const start = source.indexOf("...(showBalance");
  ok(start >= 0, "the column is built conditionally");
  const block = source.slice(start, start + 2400);
  ok(
    block.includes('key: asOf ? "CashBalanceAt" : "CashBalance"'),
    "the balance column sits inside it"
  );
  ok(block.includes(": []),"), "and it is omitted otherwise");
});

check("the last payment - a balance movement - goes with it", () => {
  const start = source.indexOf("...(showBalance");
  ok(start >= 0, "the money columns are built conditionally");
  const block = source.slice(start, start + 2400);
  ok(
    block.includes('key: "LastPaymentAt"') &&
      block.includes("render: (_v, b) => brokerLastPaymentCell(b)"),
    "the last-payment column sits inside the same block"
  );
  ok(
    block.indexOf('key: "LastPaymentAt"') < block.indexOf(": []),"),
    "so an employee never gets it"
  );
  // Outside the block it would be an unconditional column again.
  const outside = source.slice(0, start) + source.slice(start + 2400);
  ok(
    !/key: "LastPaymentAt"/.test(outside),
    "the column is not also added unconditionally"
  );
});

check("an employee's name and row do not open the balance history", () => {
  const block = cutFunction("function brokerNameCell(");
  ok(
    block.includes("if (!showBalance)") &&
      block.includes('class: "broker-name-text"'),
    "the name is plain text for an employee"
  );
  ok(
    block.includes('class: "broker-name-link"') &&
      block.includes("brokerHistoryView(b)"),
    "the link (and the history) stays for everyone else"
  );
  ok(
    source.includes("(b) => brokerHistoryView(b, 1, brokerAsOfDate)") &&
      /showBalance\r?\n\s+\? \(b\) => brokerHistoryView\(/.test(source),
    "the row click is handed over only when the balance is visible"
  );
});

check("the balance history refuses to paint for an employee", () => {
  const block = cutFunction("async function brokerHistoryView(");
  ok(
    block.includes("if (!canSeeBrokerBalance())") &&
      block.includes('t("accessDenied")') &&
      block.includes("return;"),
    "the page is guarded before the request"
  );
});

check("the subtitle does not promise balances an employee cannot see", () => {
  ok(
    source.includes(
      'showBalance ? t("brokersSubtitle") : t("brokersSubtitleNoBalance")'
    ),
    "the heading text follows the permission"
  );
  eq(
    (common.match(/\bbrokersSubtitleNoBalance:/g) || []).length,
    2,
    "the new subtitle exists in EN and BG"
  );
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
