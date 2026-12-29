"use strict";

// UI test for the hand-over POOL (renderer/WorkPage/WorkPage.js + common.js).
//
// A hand-over may take its money from either of the branch's two cash pools:
//   - "drawer"  the current cash the drawer holds (what the button always did);
//   - "broker"  the branch's Cash from brokers - money brokers handed over that
//               is kept apart from the drawer.
// The popup must ASK which one, default to the drawer, and the rest of the tab
// must follow: the undo dialog returns the money to its own pool, the
// outstanding list names the pool, and the statistics keep the two apart.
//
// Run with:  node test/client/cashHandoverPoolUi.test.cjs   (or: npm test)

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.join(__dirname, "..", "..");
const WORKPAGE_JS = path.join(ROOT, "renderer", "WorkPage", "WorkPage.js");
const COMMON_JS = path.join(ROOT, "renderer", "common.js");

const src = fs.readFileSync(WORKPAGE_JS, "utf8");
const common = fs.readFileSync(COMMON_JS, "utf8");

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
  if (a !== b) throw new Error((msg || "values differ") + ` (got ${a}, want ${b})`);
}
function ok(value, msg) {
  if (!value) throw new Error(msg || "expected a truthy value");
}

// From a marker up to the next marker (exclusive).
function between(startMarker, endMarker) {
  const start = src.indexOf(startMarker);
  ok(start !== -1, "could not find " + startMarker);
  const end = src.indexOf(endMarker, start + startMarker.length);
  ok(end !== -1, "could not find " + endMarker);
  return src.slice(start, end);
}

// The tinting/label helpers of the combined ledger live in WorkPage.js; they
// are lifted out and run with a pass-through translator, like the other tests.
const START = "const NOTABLE_AMOUNT = 100;";
const END = "\nfunction openModal(";
const blockStart = src.indexOf(START);
const blockEnd = blockStart < 0 ? -1 : src.indexOf(END, blockStart);
ok(blockStart >= 0 && blockEnd >= 0, "could not locate the ledger helpers");
const CTX = { t: (key) => key };
vm.createContext(CTX);
vm.runInContext(
  src.slice(blockStart, blockEnd) +
    "\nglobalThis.transactionRowClass = transactionRowClass;" +
    "\nglobalThis.transactionTypeLabel = transactionTypeLabel;" +
    "\nglobalThis.combinedCashTransactions = combinedCashTransactions;",
  CTX,
  { filename: "WorkPage.js#handoverPool" }
);

console.log("Hand-over: which pool the money comes from");

// --- the popup --------------------------------------------------------------
check("the hand-over popup asks which pool the money comes from", () => {
  const form = between(
    "function cashForm(kind, title) {",
    "function openTransactionEditor(tx) {"
  );
  ok(
    /if \(kind === "handover"\) \{[\s\S]{0,400}?key: "Pool"/.test(form),
    "the pool field is only offered for a hand-over"
  );
  ok(form.includes('t("handoverPool")'), "it has its own label");
  ok(
    /value: "drawer"[\s\S]{0,300}?value: "broker"/.test(form),
    "both pools can be picked"
  );
  ok(
    /key: "Pool",[\s\S]{0,600}?value: "drawer"/.test(form),
    "the drawer is the default"
  );
  ok(
    form.includes('t("handoverPoolDrawer")') &&
      form.includes('t("handoverPoolBroker")'),
    "both options are named"
  );
  ok(
    form.includes("JSON.stringify(payload)"),
    "the picked pool travels in the payload"
  );
});

check("the pool selector is asked before the amount", () => {
  const form = between(
    "function cashForm(kind, title) {",
    "function openTransactionEditor(tx) {"
  );
  const poolIndex = form.indexOf('key: "Pool"');
  const amountIndex = form.indexOf('key: "amount"');
  ok(poolIndex !== -1 && amountIndex !== -1, "both fields exist");
  ok(poolIndex < amountIndex, "the pool is asked first");
  ok(
    /if \(kind === "handover"\) \{/.test(form.slice(0, poolIndex + 200)),
    "the field is gated by the hand-over kind"
  );
});

// --- editing and undoing ----------------------------------------------------
check("a hand-over keeps its pool when it is corrected", () => {
  const editor = between(
    "function openTransactionEditor(tx) {",
    "// Undo a hand-over"
  );
  ok(
    /isHandover\) \{[\s\S]{0,600}?handoverPool/.test(editor),
    "the pool is shown on the editor"
  );
  ok(
    editor.includes('String(tx.Pool || "drawer") === "broker"'),
    "a broker-pool hand-over is named as such"
  );
});

check("undoing a hand-over sends the money back to its own pool", () => {
  const undo = between("function openUndoHandover(handover) {", "// The hover");
  ok(
    undo.includes('String((handover && handover.Pool) || "drawer") === "broker"'),
    "the pool is read from the hand-over"
  );
  ok(undo.includes('t("undoHandoverBrokerCash")'), "the broker option says so");
  ok(undo.includes('t("undoHandoverDrawer")'), "the drawer option stays");
  ok(
    undo.includes('t("handoverReturnedToBrokerCash")'),
    "the toast names the pool the money went back to"
  );
});

check("the handed-over list lets an admin correct a hand-over too", () => {
  const table = between("const handoversTable = sortableTable(", "handoverSection =");
  ok(
    /openTransactionEditor\(\{ \.\.\.h, Type: "handover", Source: "cash" \}\)/.test(
      table
    ),
    "the list offers the editor, so a broker-cash hand-over stays editable"
  );
});

// --- the lists and the statistics ------------------------------------------
check("the handed-over list names the pool of each hand-over", () => {
  const table = between("const handoversTable = sortableTable(", "handoverSection =");
  ok(table.includes('key: "Pool"'), "a From column");
  ok(
    table.includes('t("handoverPoolBrokerShort")') &&
      table.includes('t("handoverPoolDrawerShort")'),
    "the two pools are worded"
  );
});

check("the handed-over list shows who recorded each hand-over", () => {
  const table = between("const handoversTable = sortableTable(", "handoverSection =");
  ok(
    /key: "Username",\s*label: t\("author"\),\s*format: \(v\) => v \|\| "[^"]+",/.test(
      table
    ),
    "an Author column (the hand-over's Username), with a placeholder when empty"
  );
});

check("the statistics keep the two cash pools apart", () => {
  const card = between('if (isAdmin && data.handoverStats) {', "// Daily report");
  ok(card.includes("stats.cash.handedOverFromDrawer"), "handed over from the drawer");
  ok(
    card.includes("stats.cash.handedOverFromBrokerCash"),
    "handed over from cash from brokers"
  );
  ok(card.includes("stats.cash.returnedToBrokerCash"), "returned to cash from brokers");
  ok(
    card.includes("stats.cash.brokerCashOutstanding"),
    "cash from brokers still handed over"
  );
});

check("the Cash from brokers list shows a hand-over as money out", () => {
  const table = between(
    "const brokerCashTable = sortableTable(",
    "// Walk-in policies paid by card"
  );
  ok(table.includes('key: "Type"'), "a Type column");
  ok(
    /cashLedgerRowClass\([\s\S]{0,200}?=== "handover"[\s\S]{0,120}?\? "handover"/.test(
      table
    ),
    "a hand-over row carries the amber hand-over tint"
  );
  ok(
    /=== "reduce"[\s\S]{0,60}\? "reduce"/.test(table),
    "a salary paid out of the pool carries the expense tint"
  );
});

check("the combined ledger labels a broker-cash hand-over", () => {
  eq(
    CTX.transactionTypeLabel({ Type: "broker_cash_handover" }),
    "handOver",
    "the hand-over label"
  );
  eq(
    CTX.transactionTypeLabel({ Type: "broker_cash_handover_return" }),
    "handoverReturn",
    "the return label"
  );
  eq(
    CTX.transactionTypeLabel({ Type: "broker_cash_expense" }),
    "expense",
    "an expense paid out of the pool is labelled as an expense"
  );
  eq(
    CTX.transactionRowClass({ Type: "broker_cash_handover", Amount: 40 }),
    "row-handover",
    "amber, like every hand-over"
  );
  eq(
    CTX.transactionRowClass({ Type: "broker_cash_handover_return", Amount: 40 }),
    "row-increase",
    "money back in is green"
  );
  eq(
    CTX.transactionRowClass({ Type: "broker_cash_expense", Amount: -40 }),
    "row-reduce",
    "money out of the pool is red, and never mistaken for money in"
  );
  eq(
    CTX.transactionRowClass({ Type: "broker_cash_expense", Amount: -1770 }),
    "row-reduce row-large-reduce",
    "a big salary is tinted stronger, by its size whatever the sign"
  );
  const rows = CTX.combinedCashTransactions({
    brokerCashTransactions: [
      { id: 1, Type: "increase", Amount: 100 },
      { id: 2, Type: "handover", Amount: -40 },
      { id: 3, Type: "handover_return", Amount: 10 },
      { id: 4, Type: "reduce", Amount: -1770 },
    ],
  });
  eq(
    rows.map((r) => r.Type).sort(),
    [
      "broker_cash_expense",
      "broker_cash_handover",
      "broker_cash_handover_return",
      "broker_increase",
    ],
    "the server's own type decides how each pool row is shown"
  );
});

// --- wording ----------------------------------------------------------------
check("both languages name the pools and the returned money", () => {
  for (const key of [
    "handoverPool",
    "handoverPoolDrawer",
    "handoverPoolBroker",
    "handoverPoolDrawerShort",
    "handoverPoolBrokerShort",
    "handedOverFromBrokerCash",
    "handedOverFromBrokerCashHint",
    "returnedToBrokerCash",
    "returnedToBrokerCashHint",
    "handoverBrokerCashOutstanding",
    "handoverBrokerCashOutstandingHint",
    "handoverReturnedToBrokerCash",
    "undoHandoverBrokerCash",
  ]) {
    const uses = (common.match(new RegExp(`\\b${key}:`, "g")) || []).length;
    ok(uses >= 2, `${key} is translated in both languages`);
  }
});

check("the server's pool errors are shown in the user's language", () => {
  ok(
    common.includes('"insufficient cash from brokers for this hand-over"'),
    "the broker-pool limit is mapped"
  );
  ok(common.includes('"err.insufficientBrokerCash"'), "and has its own text");
  ok(
    common.includes('"a hand-over cannot change the pool it was taken from'),
    "the fixed pool is mapped"
  );
  ok(common.includes('"err.handoverPoolFixed"'), "and has its own text");
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
