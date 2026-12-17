"use strict";

// Node test for connecting a broker PAYMENT to a BILL in the office client
// (renderer/WorkPage/WorkPage.js + common.js):
//   - every list that shows a broker payment (brokers tab balance history, the
//     Current cash day ledger and the Cash from brokers table) has a "Bill"
//     column reading the payment's bill ("#12 · 15–31.12.2026" or "—");
//   - an admin clicks that cell to open the bill picker, which reads
//     GET /brokers/:id/bills and saves with
//     PUT /brokers/:id/payments/:paymentId/bill { billId } (null = no bill);
//   - everyone else only reads the label.
//
// The pure label helper is lifted out of the REAL file and run in a vm; the
// tables and the form are checked in the source so a change that drops a list
// - or the save - fails here loudly.
//
// Run with:  node test/client/brokerPaymentBillUi.test.cjs   (or: npm test)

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
function block(from, to) {
  const fromIndex = src.indexOf(from);
  if (fromIndex < 0) throw new Error("Could not find " + from + " in WorkPage.js");
  const toIndex = src.indexOf(to, fromIndex + from.length);
  if (toIndex < 0) throw new Error("Could not find " + to + " in WorkPage.js");
  return src.slice(fromIndex, toIndex);
}
// One top-level function, from its first line to the first "}" at column 0.
function cutFunction(marker) {
  const from = src.indexOf(marker);
  if (from < 0) throw new Error("Could not find " + marker + " in WorkPage.js");
  const tail = src.slice(from);
  const closing = /\r?\n\}\r?\n/.exec(tail);
  if (!closing) throw new Error("Could not find the end of " + marker);
  return tail.slice(0, closing.index + closing[0].length);
}

// --- the pure label helper, run for real ------------------------------------
const CTX = { console };
vm.createContext(CTX);
vm.runInContext(
  cutFunction("function billPeriodLabel(") +
    "\n" +
    cutFunction("function brokerPaymentBillLabel(") +
    "\nglobalThis.brokerPaymentBillLabel = brokerPaymentBillLabel;",
  CTX,
  { filename: "WorkPage.js#paymentBillLabel" }
);

console.log("Broker payment -> bill: the Bill cells and the picker");
check("a connected payment shows its bill and its period", () => {
  eq(
    CTX.brokerPaymentBillLabel({
      BillId: 12,
      BillPeriodStart: "2026-12-15",
      BillPeriodEnd: "2026-12-31",
    }),
    "#12 · 15–31.12.2026",
    "bill with its shortened period"
  );
});

check("a payment with no bill shows a dash", () => {
  eq(CTX.brokerPaymentBillLabel({ BillId: null }), "—", "no bill");
  eq(CTX.brokerPaymentBillLabel({}), "—", "not a payment");
  eq(CTX.brokerPaymentBillLabel(null), "—", "no row");
});

check("a bill link without its period still names the bill", () => {
  eq(CTX.brokerPaymentBillLabel({ BillId: 12 }), "#12", "id only");
});

check("the bill cell is an admin button and a plain label for everyone else", () => {
  const cell = cutFunction("function brokerPaymentBillCell(");
  ok(cell.includes('userRole === "1"'), "only an admin may open the picker");
  ok(
    cell.includes("brokerPaymentBillForm(broker, payment, onDone)"),
    "the click opens the picker"
  );
  ok(cell.includes('el("button", linked ? label : t("bills.connectPayment")'), "an unconnected admin cell says Connect to bill, a connected one names the bill");
  ok(cell.includes('el("span", label'), "everyone else sees plain text");
});

check("the picker reads the broker's bills and saves the chosen bill", () => {
  const form = cutFunction("function brokerPaymentBillForm(");
  ok(
    form.includes("api(`/brokers/${brokerId}/bills`)"),
    "the bills are read live (paid bills can be reconnected too)"
  );
  ok(
    form.includes("api(`/brokers/${brokerId}/payments/${paymentId}/bill`, {"),
    "saves through the link endpoint"
  );
  ok(form.includes('method: "PUT"'), "PUT");
  ok(
    form.includes("billId: chosen ? Number(chosen) : null"),
    "a picked bill is a number; No bill sends null (disconnects)"
  );
  ok(
    form.includes('t("bills.connectPaymentNone")'),
    "an option to take the payment off the bill"
  );
  ok(
    form.includes('t(linked ? "bills.connectPaymentSaved" : "bills.connectPaymentCleared")'),
    "the toast names the outcome"
  );
});
check("the broker balance history has the Bill column", () => {
  const table = block(
    "function renderBrokerHistory(",
    "// With a date picked the history is a single day"
  );
  ok(table.includes('key: "BillId"'), "a Bill column");
  ok(
    table.includes("brokerPaymentBillCell(broker, m, refreshHistory)"),
    "the cell opens the picker and refreshes the page afterwards"
  );
  ok(table.includes('t("bills.colBill")'), "labelled Bill");
});

check("the Current cash day ledger has the Bill column", () => {
  const table = block(
    "const txTable = sortableTable(",
    "// Handed-over cash that has not come back yet"
  );
  ok(table.includes('key: "BillId"'), "a Bill column");
  ok(
    table.includes("brokerPaymentBillCell(") &&
      table.includes("() => currentCashView(branch, date)"),
    "the cell opens the picker and reloads the view afterwards"
  );
  ok(table.includes("tx && tx.BrokerId"), "the broker is read from the row");
});

check("the Cash from brokers table has the Bill column too", () => {
  const table = block(
    "const brokerCashTable = sortableTable(",
    "// Walk-in policies paid by card"
  );
  ok(table.includes('key: "BillId"'), "a Bill column");
  ok(
    table.includes("brokerPaymentBillCell(") &&
      table.includes("() => currentCashView(branch, date)"),
    "the cell opens the picker and reloads the view afterwards"
  );
});

check("the labels exist in both languages", () => {
  const keys = [
    "bills.colBill",
    "bills.connectPayment",
    "bills.connectPaymentHint",
    "bills.connectPaymentInfo",
    "bills.connectPaymentNone",
    "bills.connectPaymentSaved",
    "bills.connectPaymentCleared",
  ];
  for (const key of keys) {
    const occurrences = common.split(`"${key}":`).length - 1;
    ok(occurrences >= 2, "translated in both languages: " + key);
  }
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);


