"use strict";

// Node test for the Bills tab: the pure payload/breakdown helpers run for real
// in a vm, and the wiring (nav entries, employee vs admin breakdown, the pay
// endpoint) is checked in the WorkPage source.
//
// Run with:  node test/client/billsTab.test.cjs   (or: npm test)

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.join(__dirname, "..", "..");
const WORKPAGE_JS = path.join(ROOT, "renderer", "WorkPage", "WorkPage.js");
const COMMON_JS = path.join(ROOT, "renderer", "common.js");
const source = fs.readFileSync(WORKPAGE_JS, "utf8");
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

const TEMPLATES = {
  "bills.breakdownDuration": "{count} × {duration} days{annulled}",
  "bills.breakdownDurationAnnulled": " ({n} annulled)",
  "bills.breakdownAnnulled": "Annulled policies: {count}",
  "bills.breakdownCarriedOver": "Unpaid from a previous period: {amount} EUR",
  "bills.breakdownCreditPrev": "Credit from previous period: -{amount} EUR",
  "bills.breakdownCreditNext": "Credit to next period: {amount} EUR",
  "bills.breakdownCreditApplied": "Handover credit applied: {amount} EUR",
  "bills.breakdownRevival": "Reinstated policy #{policy}: {amount} EUR",
  "bills.breakdownAdjusted": "Adjusted: was {was} EUR, now {now} EUR ({reason})",
  "bills.breakdownSub":
    "Sub-broker: charged {charged} EUR · to us {cost} EUR · profit {profit} EUR",
  "bills.dueWithCut": "by {due} 23:59 · blocked from {cut} 00:00",
  "bills.dueBy": "by {due} 23:59",
  "bills.cutFrom": "blocked from {cut} 00:00",
};

const CTX = {
  console,
  t: (key) => TEMPLATES[key] || key,
  fmt: (text, vars) =>
    String(text).replace(/\{(\w+)\}/g, (m, k) =>
      vars && vars[k] !== undefined ? String(vars[k]) : m
    ),
  money: (v) => (Math.round((Number(v) || 0) * 100) / 100).toFixed(2),
  formatDateOnly: (v) => String(v || "").split("-").reverse().join("-"),
};
vm.createContext(CTX);
vm.runInContext(
  [
    "function billPeriodLabel(",
    "function billsDueText(",
    "function billsOldestBill(",
    "function billByIdOf(",
    "function billsBreakdownLines(",
    "function billsBreakdownText(",
    "function billsPayPayload(",
  ]
    .map(cutFunction)
    .join("\n"),
  CTX,
  { filename: "WorkPage.js#bills" }
);
const {
  billPeriodLabel,
  billsDueText,
  billsOldestBill,
  billByIdOf,
  billsBreakdownLines,
  billsBreakdownText,
  billsPayPayload,
} = CTX;

console.log("Bills tab - helpers, roles and wiring");

check("a bill period is shown as dd-mm-yyyy – dd-mm-yyyy", () => {
  eq(
    billPeriodLabel({ periodStart: "2026-12-01", periodEnd: "2026-12-14" }),
    "01-12-2026 – 14-12-2026",
    "period label"
  );
});

check("the 72-hour window names the due date and the cut-off", () => {
  eq(
    billsDueText({ dueBy: "2026-12-17", cutOffFrom: "2026-12-18" }),
    "by 17-12-2026 23:59 · blocked from 18-12-2026 00:00",
    "due + cut-off"
  );
  eq(billsDueText(null), "—", "no dates");
});

check("the oldest bill is picked by oldestBillId (fallback: first in list)", () => {
  const row = {
    oldestBillId: 3,
    bills: [{ id: 5 }, { id: 3 }],
  };
  eq(billsOldestBill(row).id, 3, "oldest");
  eq(billByIdOf(row, 5).id, 5, "selected bill");
  eq(billByIdOf(row, 99).id, 3, "unknown id falls back to the oldest");
});

check("the admin quick breakdown lists durations, annuls and credits", () => {
  const lines = billsBreakdownLines({
    byDuration: [
      { duration: 90, count: 10, annulled: 0, sum: 190 },
      { duration: 15, count: 5, annulled: 1, sum: 60 },
    ],
    annulled: 9,
    refund: 120,
    carriedOver: 300,
    credit: 50,
    creditApplied: 20,
    revivals: [{ policyNumber: "AB1", amount: 10 }],
    adjustment: { originalAmount: 1000, amount: 950, reason: "fix" },
    sub: { charged: 500 },
    costToUs: 450,
    profit: 50,
  });
  ok(lines.includes("10 × 90 days"), "90-day line");
  ok(lines.includes("5 × 15 days (1 annulled)"), "15-day line with annuls");
  ok(lines.includes("Annulled policies: 9"), "annulled count");
  ok(lines.includes("Unpaid from a previous period: 300.00 EUR"), "carried over");
  ok(lines.includes("Credit from previous period: -120.00 EUR"), "previous credit");
  ok(lines.includes("Reinstated policy #AB1: 10.00 EUR"), "revival");
  ok(lines.includes("Credit to next period: 50.00 EUR"), "credit to next");
  ok(lines.includes("Handover credit applied: 20.00 EUR"), "credit applied");
  ok(lines.includes("Adjusted: was 1000.00 EUR, now 950.00 EUR (fix)"), "adjustment");
  ok(
    lines.includes("Sub-broker: charged 500.00 EUR · to us 450.00 EUR · profit 50.00 EUR"),
    "sub-broker"
  );
  ok(billsBreakdownText({ annulled: 9 }).includes("Annulled policies: 9"), "joined text");
});

check("payment payloads: cash branch, handover recipient, credit no extra fields", () => {
  const branch = billsPayPayload({
    method: "increase",
    branch: "Office",
    createdAt: "2026-12-15 10:00:00",
    tzOffset: 120,
  });
  eq(branch.paymentType, "increase", "increase type");
  eq(branch.branch, "Office", "branch sent");
  ok(!("Recipient" in branch), "no recipient for cash");
  eq(branch.TzOffset, 120, "tz offset");

  const handover = billsPayPayload({
    method: "handover",
    branch: "ignored",
    recipient: "  The Owner ",
    createdAt: "2026-12-15 10:00:00",
    date: "2026-12-14",
    time: "09:00:00",
  });
  eq(handover.paymentType, "handover", "handover type");
  eq(handover.Recipient, "The Owner", "recipient trimmed");
  ok(!("branch" in handover), "handover never carries a branch");
  eq(handover.date, "2026-12-14", "backdate sent");
  eq(handover.time, "09:00:00", "backdate time sent");

  const credit = billsPayPayload({
    method: "credit",
    branch: "ignored",
    date: "2026-12-14",
    createdAt: "2026-12-15 10:00:00",
  });
  eq(credit.paymentType, "credit", "credit type");
  ok(!("branch" in credit), "credit has no branch");
  ok(!("Recipient" in credit), "credit has no recipient");
  ok(!("date" in credit), "credit is applied now");
});

check("the Bills tab is in the nav for admins and employees, but not brokers", () => {
  const occurrences = source.split('{ key: "nav.bills", load: billsView }').length - 1;
  eq(occurrences, 2, "one entry for role 1 and one for role 2");
  const role3 = source.slice(source.indexOf("  3: ["));
  ok(!role3.slice(0, 200).includes("nav.bills"), "no Bills tab in the broker client");
});

check("the view reads the unpaid endpoint and live-refreshes", () => {
  ok(source.includes('api("/brokers/bills/unpaid")'), "GET /brokers/bills/unpaid");
  ok(source.includes("refreshActiveBrokersView = () => billsView();"), "live refresh");
  ok(source.includes('view.dataset.brokersView = "bills"'), "marks the view for pushes");
  ok(
    source.includes("/brokers/${row.brokerId}/bills/${bill.id}/pay"),
    "pays one selected bill"
  );
});

check("the Skip cutoff button targets one selected bill only", () => {
  ok(source.includes("async function skipBillCutOff("), "skip helper exists");
  ok(
    source.includes("/brokers/${row.brokerId}/bills/${bill.id}/skip-cutoff"),
    "skip endpoint"
  );
  ok(source.includes('label: t("bills.skipCutoff")'), "button label");
  ok(
    source.includes('body: JSON.stringify({ skip: true })'),
    "sends skip: true for the selected bill"
  );
});

check("the breakdown is rendered for admins only", () => {
  ok(
    source.includes("// Quick breakdown column: ADMINS ONLY."),
    "the column is commented as admin-only"
  );
  ok(
    source.includes("if (isAdmin && bill.breakdownInfo)"),
    "the pay dialog checks the admin role before rendering the breakdown"
  );
  const viewStart = source.indexOf("async function billsView()");
  const viewEnd = source.indexOf("function billsPayForm(");
  const viewBlock = source.slice(viewStart, viewEnd);
  const adminBreakdownAt = viewBlock.indexOf("if (isAdmin) {");
  ok(adminBreakdownAt > 0, "the breakdown column is behind isAdmin");
  ok(viewBlock.indexOf("bills-bill-select") > 0, "the employee selector exists");
  ok(
    viewBlock.slice(adminBreakdownAt).includes("billsBreakdownText(bill.breakdownInfo)"),
    "breakdown text only rendered in the admin column"
  );
});

check("any selected bill can be paid by any method", () => {
  const start = source.indexOf("function billsPayForm(row, bill)");
  ok(start >= 0, "the pay dialog exists");
  const end = source.indexOf("// Navigation setup", start);
  const block = source.slice(start, end);
  ok(!block.includes("isOldest"), "no oldest-bill restriction");
  ok(!block.includes("oldestOnlyHint"), "no oldest-only hint");
  ok(block.includes('t("bills.methodCash")'), "branch cash offered");
  ok(block.includes('t("bills.methodHandover")'), "handover offered");
  ok(block.includes('t("bills.methodCredit")'), "credit offered when the broker has it");
});

check("all Bills labels exist in both languages and payment errors are mapped", () => {
  const keys = [
    "nav.bills",
    "bills.pay",
    "bills.methodCash",
    "bills.methodHandover",
    "bills.methodCredit",
    "bills.skipCutoff",
    "bills.cutOffSkippedTag",
    "bills.breakdownDuration",
    "bills.breakdownAnnulled",
    "bills.breakdownCreditPrev",
    "bills.dueWithCut",
    "err.billNotOpen",
    "err.billsNoCredit",
    "err.branchRequired",
    "err.billSkipOnlyOpen",
  ];
  for (const key of keys) {
    const occurrences =
      common.split(`"${key}":`).length - 1 + common.split(`${key}:`).length - 1;
    ok(occurrences >= 2, "translated in both languages: " + key);
  }
  ok(
    common.includes('"This bill is no longer open for payment": "err.billNotOpen"'),
    "bill-not-open server error mapped"
  );
  ok(
    !common.includes("err.billsOldestFirst"),
    "the oldest-first payment rule is gone"
  );
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
