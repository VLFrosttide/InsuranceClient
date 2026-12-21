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
  "bills.cutOffSkippedTag": "cut-off skipped",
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
    "function billsBillOptionLabel(",
    "function billsHasSkippedCutOff(",
    "function billsRowState(",
    "function billsNameClass(",
    "function billsRowSignature(",
    "function billsRound(",
    "function billCreditApplied(",
    "function billNetsPeriodPayments(",
    "function billsDatePayments(",
    "function billsPeriodPayments(",
    "function billsPeriodHandoverPayments(",
    "function billsFigures(",
    "function billStatusChip(",
    "function billStatusSortRank(",
    "function billsCarriedCell(",
    "function billsTotalCell(",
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
  billsBillOptionLabel,
  billsHasSkippedCutOff,
  billsRowState,
  billsNameClass,
  billsRowSignature,
  billsRound,
  billCreditApplied,
  billNetsPeriodPayments,
  billsPeriodPayments,
  billsPeriodHandoverPayments,
  billsFigures,
  billStatusChip,
  billStatusSortRank,
  billsCarriedCell,
  billsTotalCell,
  billsBreakdownLines,
  billsBreakdownText,
  billsPayPayload,
} = CTX;

console.log("Bills tab - helpers, roles and wiring");

check("a bill period is shortened to 15–31.12.2026 / 01–14.01.2027", () => {
  eq(
    billPeriodLabel({ periodStart: "2026-12-01", periodEnd: "2026-12-14" }),
    "01–14.12.2026",
    "first half of the month"
  );
  eq(
    billPeriodLabel({ periodStart: "2026-12-15", periodEnd: "2026-12-31" }),
    "15–31.12.2026",
    "second half of the month"
  );
  eq(
    billPeriodLabel({ periodStart: "2027-01-01", periodEnd: "2027-01-14" }),
    "01–14.01.2027",
    "new year"
  );
  eq(
    billPeriodLabel({ periodStart: "2026-12-26", periodEnd: "2027-01-08" }),
    "26.12.2026–08.01.2027",
    "crosses a year"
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

check("bill figures follow the website: prev period, owed for period, total, paid, left", () => {
  // An older charges-based bill: amount 1280 = charges 980 + carried 300.
  const bill = {
    id: 11,
    status: "open",
    periodStart: "2026-11-01",
    periodEnd: "2026-11-14",
    charges: 980,
    refund: 0,
    carriedOver: 300,
    amount: 1280,
    creditApplied: 0,
  };
  const payments = [
    { id: 1, Type: "increase", Amount: 500, CreatedAt: "2026-11-05 10:00:00" },
    { id: 2, Type: "handover", Amount: 100, CreatedAt: "2026-11-14 09:00:00" },
    // After the period ends and not a payment: neither counts.
    { id: 3, Type: "increase", Amount: 200, CreatedAt: "2026-11-15 00:00:00" },
    { id: 4, Type: "decrease", Amount: 50, CreatedAt: "2026-11-06 12:00:00" },
  ];
  eq(billsPeriodPayments(payments, bill), 600, "payments inside the period");
  eq(billNetsPeriodPayments(bill), false, "a charges-based bill does not net them");
  const figs = billsFigures(bill, {
    payments,
    ledger: { opening: 0, closing: 780 },
  });
  eq(figs.paid, 600, "paid in period");
  eq(figs.carried, 400, "prev period: closing 780 + paid 600 - charges 980");
  eq(figs.periodOwed, 980, "owed for period");
  eq(figs.total, 1380, "the two summed");
  eq(figs.payable, 780, "left to pay follows the closing balance");
  eq(figs.state, "partial", "partly covered");
  eq(figs.excess, 0, "nothing above the bill's own charges");
});

check("a bill struck for the period-end debt nets the period's payments", () => {
  // The server's period-end-debt bill: amount 780 = closing after 500 paid.
  const bill = {
    id: 12,
    status: "open",
    periodStart: "2026-11-01",
    periodEnd: "2026-11-14",
    charges: 980,
    refund: 0,
    carriedOver: 0,
    amount: 780,
    creditApplied: 0,
  };
  eq(billNetsPeriodPayments(bill), true, "already nets the period's payments");
  const payments = [
    { id: 1, Type: "increase", Amount: 500, CreatedAt: "2026-11-05 10:00:00" },
  ];
  const figs = billsFigures(bill, {
    payments,
    ledger: { opening: 0, closing: 780 },
  });
  eq(figs.carried, 300, "the previous period's balance");
  eq(figs.periodOwed, 980, "the period's own charges");
  eq(figs.total, 1280, "total");
  eq(figs.payable, 780, "left to pay");
  // Without a ledger the period-end bill carries its balance inside amount.
  const noLedger = billsFigures(bill, { payments });
  eq(noLedger.carried, 0, "no carried figure on a period-end bill");
  eq(noLedger.periodOwed, 780, "amount is owed for the period");
  eq(noLedger.total, 780, "total");
  eq(noLedger.payable, 780, "payments are not taken off twice");
});

check("an adjusted bill keeps the office's figure; excess is flagged", () => {
  const adjusted = billsFigures(
    {
      id: 13,
      status: "open",
      periodStart: "2026-11-01",
      periodEnd: "2026-11-14",
      charges: 980,
      refund: 0,
      carriedOver: 300,
      amount: 1200,
      originalAmount: 1280,
      creditApplied: 100,
    },
    {
      payments: [
        { id: 1, Type: "increase", Amount: 500, CreatedAt: "2026-11-05 10:00:00" },
      ],
      ledger: { opening: 0, closing: 780 },
    }
  );
  eq(adjusted.payable, 600, "amount 1200 - credit 100 - paid 500");
  const raised = billsFigures({
    id: 14,
    status: "open",
    periodStart: "2026-11-01",
    periodEnd: "2026-11-14",
    charges: 980,
    refund: 0,
    carriedOver: 0,
    amount: 1300,
  });
  eq(raised.excess, 320, "1300 asks 320 more than its 980 of policies");
  eq(billStatusChip({ status: "open" }, raised).key, "bills.statusAnomaly", "flagged");
});

check("an employee's bill (amount only) falls back to the final sum", () => {
  const bill = {
    id: 15,
    status: "open",
    periodStart: "2026-11-01",
    periodEnd: "2026-11-14",
    amount: 780,
    outstanding: 780,
  };
  const figs = billsFigures(bill, {});
  eq(figs.carried, 0, "nothing carried");
  eq(figs.periodOwed, 780, "owed for period");
  eq(figs.total, 780, "total");
  eq(figs.payable, 780, "left to pay is the server's amount");
  eq(figs.paid, 0, "no history is sent to an employee");
  eq(billStatusChip(bill, figs).key, "bills.statusOpen", "open");
  const paid = { ...bill, status: "paid", amount: 0 };
  eq(billStatusChip(paid, figs).key, "bills.statusPaid", "paid");
  eq(billsFigures(paid, {}).payable, 0, "a paid bill has nothing to pay");
});

check("the status chip names coverage like the website", () => {
  const open = { status: "open" };
  eq(billStatusChip({ status: "carried" }, null).key, "bills.statusCarried", "carried");
  eq(
    billStatusChip(open, { state: "full", covered: 50, excess: 0 }).key,
    "bills.statusCredit",
    "covered by handover credit"
  );
  eq(
    billStatusChip(open, { state: "full", covered: 0, excess: 0 }).key,
    "bills.statusPaidInPeriod",
    "covered by the period's payments"
  );
  eq(
    billStatusChip(open, { state: "partial", covered: 0, excess: 0 }).key,
    "bills.statusPartial",
    "partly covered"
  );
  eq(
    billStatusChip({ status: "open", originalAmount: 100 }, { state: "none" }).key,
    "bills.statusAdjusted",
    "adjusted"
  );
  eq(billStatusChip(open, { state: "none" }).key, "bills.statusOpen", "plain open");
});

check("a bill its carried credit covers is 'Covered by credit', not Open", () => {
  // The broker's credit (a negative carried balance / credit total) leaves
  // nothing to pay, even though no payment or handover credit is recorded on
  // the bill itself.
  const bill = {
    id: 40,
    status: "open",
    periodStart: "2026-12-01",
    periodEnd: "2026-12-14",
    charges: 100,
    refund: 0,
    carriedOver: 0,
    amount: 100,
    creditApplied: 0,
  };
  const figs = billsFigures(bill, {
    payments: [],
    ledger: { opening: -100, closing: 0 },
  });
  eq(figs.payable, 0, "nothing left to pay");
  eq(figs.state, "full", "covered");
  eq(figs.creditCovered, true, "covered by credit");
  eq(billStatusChip(bill, figs).key, "bills.statusCredit", "covered by credit chip");
  // A bill with money still to pay keeps the partial/open wording.
  const owing = billsFigures(bill, {
    payments: [],
    ledger: { opening: 0, closing: 100 },
  });
  eq(owing.payable, 100, "still owed");
  eq(owing.creditCovered, false, "not covered");
  eq(billStatusChip(bill, owing).key, "bills.statusOpen", "open chip");
});

check("the carried balance is signed like the website", () => {
  eq(
    billsCarriedCell({ carried: 300 }),
    { text: "-300.00", cls: "bills-carried-owed", hintKey: "bills.carriedOwedHint" },
    "owed from before"
  );
  eq(
    billsCarriedCell({ carried: -50 }),
    { text: "+50.00", cls: "bills-carried-credit", hintKey: "bills.carriedCreditHint" },
    "credit from before"
  );
  eq(billsCarriedCell({ carried: 0 }), { text: "—", cls: "", hintKey: "" }, "nothing");
});

check("the total is credit-positive and debt-negative", () => {
  // 187 credit from before, 159 owed this period -> 28 credit overflows.
  const figs = billsFigures(
    {
      id: 30,
      status: "open",
      periodStart: "2026-12-01",
      periodEnd: "2026-12-14",
      charges: 159,
      refund: 0,
      carriedOver: 0,
      amount: 159,
      creditApplied: 0,
    },
    { payments: [], ledger: { opening: 0, closing: -28 } }
  );
  eq(billsCarriedCell(figs).text, "+187.00", "prev period shows the 187 credit");
  eq(figs.periodOwed, 159, "this period's charges");
  eq(figs.total, -28, "net: 28 credit left over");
  eq(
    billsTotalCell(figs),
    { text: "+28.00", cls: "bills-total-credit" },
    "total is positive when credit exceeds the bill"
  );
  eq(figs.payable, 0, "nothing left to pay");
  eq(
    billsTotalCell({ total: 159 }),
    { text: "-159.00", cls: "bills-total-debt" },
    "total is negative when the bill still owes"
  );
  eq(
    billsTotalCell({ total: 0 }),
    { text: "0.00", cls: "bills-total-zero" },
    "settled is 0"
  );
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

  // A broker may leave more than the bill: the amount received travels with a
  // cash payment or a handover, never with credit (which moves no new money).
  const overpaid = billsPayPayload({
    method: "increase",
    branch: "Office",
    amount: 200,
    createdAt: "2026-12-15 10:00:00",
  });
  eq(overpaid.amount, 200, "amount received travels for a cash payment");
  const handoverOver = billsPayPayload({
    method: "handover",
    recipient: "The Owner",
    amount: "200",
  });
  eq(handoverOver.amount, 200, "and for a handover");
  const without = billsPayPayload({
    method: "increase",
    branch: "Office",
    createdAt: "2026-12-15 10:00:00",
  });
  ok(!("amount" in without), "without an amount the payload is unchanged");
  const creditAmt = billsPayPayload({ method: "credit", amount: 200 });
  ok(!("amount" in creditAmt), "credit never sends an amount");
});

check("the Pay dialog takes an amount above the bill - the excess stays as credit", () => {
  const start = source.indexOf("function billsPayForm(row, bill)");
  ok(start >= 0, "the pay dialog exists");
  const end = source.indexOf("// Navigation setup", start);
  const block = source.slice(start, end);
  ok(block.includes('key: "amount"'), "an amount field is in the form");
  ok(block.includes('t("bills.amountReceived")'), "labelled Amount received");
  ok(block.includes("min: due"), "it cannot go below what the bill asks");
  ok(block.includes("value: due"), "it opens on the left to pay");
  ok(block.includes('t("bills.amountHint")'), "the hint explains the credit");
  ok(
    block.includes('fmt(t("bills.amountTooLow")') &&
      block.includes("amount >= due - 0.005"),
    "an amount below the bill is refused before the request"
  );
  ok(
    block.includes('amount: method === "credit" ? undefined : amount'),
    "credit sends no amount"
  );
  ok(
    block.includes('t("bills.paidWithCredit")') &&
      block.includes("Math.max(0, amount - due)"),
    "the toast names what stays as credit"
  );
});

check("the Bills tab is in the nav for admins and employees, but not brokers", () => {
  const occurrences = source.split('{ key: "nav.bills", load: billsView }').length - 1;
  eq(occurrences, 2, "one entry for role 1 and one for role 2");
  const role3 = source.slice(source.indexOf("  3: ["));
  ok(!role3.slice(0, 200).includes("nav.bills"), "no Bills tab in the broker client");
});

check("the view reads the unpaid endpoint and live-refreshes", () => {
  ok(source.includes('api("/brokers/bills/unpaid")'), "GET /brokers/bills/unpaid");
  ok(
    source.includes("refreshActiveBrokersView = () => refreshBillsRows();"),
    "live refresh patches the rows in place"
  );
  ok(source.includes('view.dataset.brokersView = "bills"'), "marks the view for pushes");
  ok(
    source.includes("/brokers/${row.brokerId}/bills/${bill.id}/pay"),
    "pays one selected bill"
  );
});

check("the Skip cutoff button targets one selected bill only and toggles it back on", () => {
  ok(source.includes("async function skipBillCutOff("), "skip helper exists");
  ok(
    source.includes("/brokers/${row.brokerId}/bills/${bill.id}/skip-cutoff"),
    "skip endpoint"
  );
  ok(
    source.includes(
      'label: t(skipped ? "bills.turnOnCutoff" : "bills.skipCutoff")'
    ),
    "button label flips between Skip cutoff and Turn on cutoff"
  );
  ok(
    source.includes("body: JSON.stringify({ skip: !turnOn })"),
    "sends skip true/false for the selected bill"
  );
  const start = source.indexOf("async function skipBillCutOff(");
  const end = source.indexOf("function billsPayForm(", start);
  const block = source.slice(start, end);
  ok(!block.includes("billsView()"), "skip no longer re-renders the whole tab");
  ok(!block.includes("appConfirm"), "no confirmation dialog for cutoff changes");
  ok(block.includes("onSaved("), "the row is patched from the answer");
  ok(
    source.includes("const applyCutOffChange = (row, bill, data, skipped) =>"),
    "one row is patched in place"
  );
  ok(source.includes("billsNameClass"), "names are colour-coded");
  ok(
    source.includes("bills-name-cutoff") && source.includes("bills-name-skipped"),
    "pink and blue name classes exist"
  );
  ok(
    source.includes("paintNameColour(row)"),
    "the name colour is patched in place"
  );
  ok(
    !source.includes('class: "broker-tag is-skipcutoff"'),
    "no pill under the name"
  );
});

check("the Skip cutoff button is offered to admins only", () => {
  const viewStart = source.indexOf("async function billsView()");
  const viewEnd = source.indexOf("async function skipBillCutOff(", viewStart);
  const view = source.slice(viewStart, viewEnd);
  ok(
    /const isAdmin = userRole === "1";/.test(view),
    "isAdmin is the admin role"
  );
  const rowStart = view.indexOf("const rowActions = (row) => {");
  const rowEnd = view.indexOf("const tableHolder = el(", rowStart);
  ok(rowStart >= 0 && rowEnd > rowStart, "the row actions exist");
  const rowActions = view.slice(rowStart, rowEnd);
  const gate = rowActions.indexOf("if (isAdmin && hasBill) {");
  const skipAt = rowActions.indexOf("bills.skipCutoff");
  ok(gate >= 0, "the cutoff action is admin-gated");
  ok(
    skipAt > gate && skipAt > 0,
    "the Skip cutoff / Turn on cutoff button sits inside the admin-only branch"
  );
  const payAt = rowActions.indexOf('label: t("bills.pay")');
  ok(payAt >= 0 && payAt < gate, "Pay stays available to employees");
  ok(
    !rowActions.slice(0, gate).includes("skipButton"),
    "nothing of the cutoff button is built for an employee"
  );
});

check("a skipped bill is marked in the dropdown and on the broker", () => {
  const bill = {
    periodStart: "2026-12-01",
    periodEnd: "2026-12-14",
    amount: 100,
    outstanding: 100,
    cutOffSkipped: true,
  };
  ok(billsBillOptionLabel(bill).includes("cut-off skipped"), "option marker");
  eq(
    billsBillOptionLabel({ ...bill, cutOffSkipped: false }),
    "01–14.12.2026 — 100.00",
    "plain label"
  );
  eq(
    billsHasSkippedCutOff({
      bills: [{ id: 1, cutOffSkipped: false }, { id: 2, cutOffSkipped: true }],
    }),
    true,
    "any skipped bill marks the broker"
  );
  eq(billsHasSkippedCutOff({ bills: [{ id: 1 }] }), false, "no skip");
});

check("the live refresh tells a cut-off change from a real balance change", () => {
  const row = {
    brokerId: 1,
    name: "Alpha",
    code: "A1",
    creditAvailable: 0,
    outstanding: 100,
    billCount: 1,
    oldestBillId: 10,
    cutOff: true,
    bills: [
      {
        id: 10,
        periodStart: "2026-12-01",
        periodEnd: "2026-12-14",
        status: "open",
        amount: 100,
        creditApplied: 0,
        outstanding: 100,
        cutOffSkipped: false,
      },
    ],
  };
  const skipped = {
    ...row,
    cutOff: false,
    bills: [{ ...row.bills[0], cutOffSkipped: true }],
  };
  eq(billsRowSignature(row), billsRowSignature(skipped), "only the cut-off state moved");
  const paid = {
    ...row,
    outstanding: 0,
    bills: [{ ...row.bills[0], status: "paid", amount: 0, outstanding: 0 }],
  };
  ok(billsRowSignature(row) !== billsRowSignature(paid), "a paid bill needs a rebuild");
});

check("handover credit flows into Payments during the period", () => {
  // Bill for 1-14 Nov: 980 charges. 100 was paid in cash during the period and
  // 300 of handover credit was applied to the bill afterwards (hand-over money
  // taken outside the period). Payments during the period shows 400.
  const bill = {
    id: 21,
    status: "open",
    periodStart: "2026-11-01",
    periodEnd: "2026-11-14",
    charges: 980,
    refund: 0,
    carriedOver: 0,
    amount: 980,
    creditApplied: 300,
  };
  const payments = [
    { id: 1, Type: "increase", Amount: 100, CreatedAt: "2026-11-05 10:00:00" },
    { id: 2, Type: "handover", Amount: 700, CreatedAt: "2026-11-20 10:00:00" },
  ];
  eq(billsPeriodPayments(payments, bill), 100, "only the in-period movement");
  eq(billsPeriodHandoverPayments(payments, bill), 0, "no hand-over in period");
  const figs = billsFigures(bill, { payments, ledger: { opening: 0, closing: 880 } });
  eq(figs.paid, 400, "100 cash + 300 handover credit");
  eq(figs.carried, 0, "carried still uses the period's own payments");
  eq(figs.payable, 580, "closing 880 - credit 300");

  // A hand-over paid inside the period is not counted twice with its credit.
  const same = billsFigures(
    { ...bill, creditApplied: 500 },
    {
      payments: [
        { id: 3, Type: "handover", Amount: 500, CreatedAt: "2026-11-10 09:00:00" },
      ],
      ledger: { opening: 0, closing: 480 },
    }
  );
  eq(same.paid, 500, "hand-over in period counted once");
});

check("broker names are colour-coded by their cut-off state", () => {
  const today = "2026-12-17";
  eq(
    billsRowState(
      { bills: [{ dueBy: "2026-12-17", cutOffFrom: "2026-12-18" }] },
      today
    ),
    "cutoff",
    "the grace ends today: the broker will be cut off"
  );
  eq(
    billsRowState(
      { bills: [{ dueBy: "2026-12-18", cutOffFrom: "2026-12-19" }] },
      today
    ),
    "safe",
    "still time left in the grace period"
  );
  eq(
    billsRowState({ bills: [{ cutOffFrom: "2026-12-17" }] }, today),
    "cutoff",
    "cut-off day is used when dueBy is missing"
  );
  eq(
    billsRowState(
      {
        bills: [
          { dueBy: "2026-12-17", cutOffFrom: "2026-12-18", cutOffSkipped: true },
        ],
      },
      today
    ),
    "skipped",
    "a skipped bill does not threaten the cut-off"
  );
  eq(
    billsRowState(
      { cutOff: true, bills: [{ dueBy: "2026-12-30", cutOffFrom: "2026-12-31" }] },
      today
    ),
    "cutoff",
    "already cut off"
  );
  eq(
    billsNameClass(
      { bills: [{ dueBy: "2026-12-17", cutOffFrom: "2026-12-18" }] },
      today
    ),
    "bills-name-cutoff",
    "reddish pink name"
  );
  eq(
    billsNameClass(
      { bills: [{ dueBy: "2026-12-18", cutOffFrom: "2026-12-19" }] },
      today
    ),
    "bills-name-safe",
    "light green name"
  );
  eq(
    billsNameClass(
      {
        bills: [
          { dueBy: "2026-12-17", cutOffFrom: "2026-12-18", cutOffSkipped: true },
        ],
      },
      today
    ),
    "bills-name-skipped",
    "light blue name"
  );
  // A bill with nothing left to pay does not threaten the cut-off, even when
  // its grace has run out: the name stays green (not pink).
  eq(
    billsRowState(
      { bills: [{ dueBy: "2026-12-17", cutOffFrom: "2026-12-18" }] },
      today,
      () => true
    ),
    "safe",
    "a settled bill is safe when its grace ends"
  );
  eq(
    billsNameClass(
      { bills: [{ dueBy: "2026-12-17", cutOffFrom: "2026-12-18" }] },
      today,
      () => true
    ),
    "bills-name-safe",
    "light green name when nothing is left to pay"
  );
  eq(
    billsRowState(
      {
        bills: [
          { dueBy: "2026-12-17", cutOffFrom: "2026-12-18", id: 1 },
          { dueBy: "2026-12-17", cutOffFrom: "2026-12-18", id: 2 },
        ],
      },
      today,
      (b) => b.id === 1
    ),
    "cutoff",
    "a second bill still owing keeps the name pink"
  );
  eq(
    billsRowState(
      { cutOff: true, bills: [{ dueBy: "2026-12-17", cutOffFrom: "2026-12-18" }] },
      today,
      () => true
    ),
    "cutoff",
    "a latched cut-off stays pink"
  );
});

check("a hand-over inside the period is not counted twice in left to pay", () => {
  // 980 billed for 1-14 Dec; the broker handed over 600 on 10 Dec, which is
  // recorded as a payment of the period AND as the credit applied to the bill.
  // It must be taken off once: 380 is still owed, so the bill is only partly
  // covered (it stays open, is listed and is not "covered by credit").
  const bill = {
    id: 31,
    status: "open",
    periodStart: "2026-12-01",
    periodEnd: "2026-12-14",
    charges: 980,
    refund: 0,
    carriedOver: 0,
    amount: 980,
    creditApplied: 600,
  };
  const payments = [
    { id: 7, Type: "handover", Amount: 600, CreatedAt: "2026-12-10 09:00:00" },
  ];
  const figs = billsFigures(bill, {
    payments,
    ledger: { opening: 0, closing: 380 },
    bills: [bill],
  });
  eq(figs.paid, 600, "the hand-over shows once in the payments column");
  eq(figs.payable, 380, "left to pay is what the bill still owes");
  eq(figs.state, "partial", "partly covered, not covered by credit");
  eq(
    billStatusChip(bill, figs).key,
    "bills.statusPartial",
    "the chip says partly covered"
  );
  // With no ledger (an employee / fallback) the same holds.
  const plain = billsFigures(bill, { payments, bills: [bill] });
  eq(plain.payable, 380, "no ledger: the hand-over is still taken off once");
});

check("the Bills table is sortable by the requested columns and filters on Name", () => {
  const viewStart = source.indexOf("async function billsView()");
  const viewEnd = source.indexOf("function billsPayForm(");
  const viewBlock = source.slice(viewStart, viewEnd);
  ok(viewBlock.includes("sortableTable("), "the table is a sortable table");
  ok(viewBlock.includes("sort: billsSort"), "sort state is wired");
  ok(
    viewBlock.includes(
      "headerRender: () => billsNameFilterHeader(applyBillsNameFilter)"
    ),
    "the Name header is the filter input"
  );
  ok(
    viewBlock.includes("applyHeaderFilterToRows(filterRows, query)"),
    "the Name filter hides rows in place"
  );
  ok(viewBlock.includes("onRender: (sorted, holder) =>"), "a sort re-applies the filter");
  ok(
    source.includes("function billsNameFilterHeader(") &&
      source.includes('placeholder: t("name")'),
    "the filter input uses Name as placeholder"
  );
  for (const key of [
    "billCarried",
    "billPeriodOwed",
    "billTotal",
    "billPaidInPeriod",
    "billPayable",
    "billStatus",
  ]) {
    ok(viewBlock.includes(`key: "${key}"`), "sortable column: " + key);
  }
  ok(viewBlock.includes('key: "code"'), "ID column present");
  ok(!viewBlock.includes('key: "billCount"'), "Bills number column removed");
  ok(!viewBlock.includes('key: "billDue"'), "Pay within 72 hours column removed");
  ok(!viewBlock.includes('key: "breakdown"'), "Quick breakdown column removed");
  ok(
    !viewBlock.includes('key: "creditAvailable"'),
    "Handover credit column removed"
  );
  ok(!common.includes('"bills.colCredit"'), "Handover credit label removed");
  ok(
    viewBlock.includes('class: "broker-name-cell bills-name-cell"'),
    "colour coding is on the broker name"
  );
  ok(
    viewBlock.includes('class: "broker-name-link"') &&
      viewBlock.includes("brokerHistoryView({ id: row.brokerId, Name: row.name || \"\" })"),
    "clicking the broker name opens its history"
  );
  ok(!source.includes("bills-row-"), "no whole-row tint classes remain");
});

check("the pay dialog keeps the admin-only breakdown; the table has no column", () => {
  ok(
    source.includes("if (isAdmin && bill.breakdownInfo)"),
    "the pay dialog checks the admin role before rendering the breakdown"
  );
  const viewStart = source.indexOf("async function billsView()");
  const viewEnd = source.indexOf("function billsPayForm(");
  const viewBlock = source.slice(viewStart, viewEnd);
  ok(!viewBlock.includes("Quick breakdown column"), "no breakdown column in the table");
  ok(
    viewBlock.includes('t("bills.billSelect")'),
    "the employee selector exists"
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

check("the Bills tab lists every broker - a row with no open bill gets Add balance", () => {
  ok(
    source.includes(
      "const owedBrokers = rows.filter((r) => Number(r.billCount) > 0).length;"
    ),
    "the admin KPI counts only the brokers with an unpaid bill"
  );
  ok(
    source.includes('class: "muted bills-no-bill"'),
    "a broker without a bill shows a dash, not an empty dropdown"
  );
  ok(
    source.includes("const hasBill = (row.bills || []).length > 0;"),
    "the row action follows whether the broker has a bill"
  );
  ok(
    source.includes('label: t("bills.addBalance")') &&
      source.includes("billsAddBalanceForm(broker)"),
    "Add balance is offered for a broker with no open bill"
  );
  ok(
    source.includes("nodes.status.textContent = bill ? \"…\" : \"—\"") ||
      source.includes('nodes.period.textContent = bill ? billPeriodLabel(bill) : "—"'),
    "the figures of a broker without a bill stay dashes"
  );
  const start = source.indexOf("function billsAddBalanceForm(row)");
  ok(start >= 0, "the Add balance dialog exists");
  const end = source.indexOf("// The page walk", start);
  const block = source.slice(start, end);
  ok(
    block.includes("api(`/brokers/${row.brokerId}/${method}`") &&
      block.includes('value: "increase"') &&
      block.includes('value: "handover"'),
    "it records the payment through the increase / handover routes"
  );
  ok(
    block.includes('t("bills.upfrontReason")'),
    "the reason is prefilled (the server requires one)"
  );
  ok(
    block.includes("requestBody.branch = getBranch()"),
    "branch cash carries the worker's branch"
  );
  ok(
    block.includes("requestBody.Recipient = recipient"),
    "a handover carries the recipient"
  );
  ok(
    block.includes('t("err.amountPositive")') &&
      block.includes('t("err.recipientRequired")'),
    "an empty amount / recipient is refused before the request"
  );
  ok(block.includes('t("bills.balanceAdded")'), "success toast");
});

check("the selected bill is calculated like the website from the broker's history", () => {
  ok(source.includes("function billsFigures("), "figures helper exists");
  ok(source.includes("function billsLedgerFor("), "period ledger reader exists");
  ok(source.includes("function billsPaymentsFor("), "period payments reader exists");
  ok(
    source.includes("/history?page=${page}&pageSize=${BILLS_PAYMENT_PAGE_SIZE}"),
    "reads every history page for the period's payments"
  );
  ok(
    source.includes("&page=1&pageSize=1&tzOffset="),
    "reads the period's opening/closing balance"
  );
  ok(
    source.includes("billsFigures(bill, {") &&
      source.includes("payments: payments || [],") &&
      source.includes("ledger,") &&
      source.includes("bills: broker.bills || [],"),
    "the figures use the payments, the period ledger and the broker's bills"
  );
  ok(
    source.includes("sorted.forEach((row) => loadFigures(row));"),
    "every row loads its selected bill's figures"
  );
  ok(source.includes("selectBill(row, sel.value);"), "the dropdown recomputes the figures");
});

check("the detail columns are admin-only; employees see left to pay and the status", () => {
  const viewStart = source.indexOf("async function billsView()");
  const viewEnd = source.indexOf("function billsPayForm(");
  const viewBlock = source.slice(viewStart, viewEnd).replace(/\r\n/g, "\n");
  const detailStart = viewBlock.indexOf("if (isAdmin) {\n    columns.push(");
  const detailEnd = viewBlock.indexOf(
    '  columns.push(\n    {\n      key: "billPayable"'
  );
  ok(detailStart > 0, "the admin detail columns are gated by isAdmin");
  ok(detailEnd > detailStart, "the admin detail block closes before left to pay");
  const detail = viewBlock.slice(detailStart, detailEnd);
  for (const label of [
    "bills.colCarried",
    "bills.colPeriodOwed",
    "bills.colPeriodTotal",
    "bills.colPaidInPeriod",
  ]) {
    ok(detail.includes(`t("${label}")`), "admin column: " + label);
  }
  const shared = viewBlock.slice(detailEnd);
  ok(shared.includes('t("bills.colPayable")'), "left to pay is shown to both roles");
  ok(shared.includes('t("bills.colStatus")'), "the status chip is shown to both roles");
  ok(viewBlock.includes('t("bills.colPeriod")'), "the period is shown to both roles");
});

check("the bills KPI strip is admin-only", () => {
  const viewStart = source.indexOf("async function billsView()");
  const viewEnd = source.indexOf("function billsPayForm(", viewStart);
  const view = source.slice(viewStart, viewEnd).replace(/\r\n/g, "\n");
  const gate = view.indexOf("if (isAdmin) {");
  const stripAt = view.indexOf('class: "brokers-kpis"');
  ok(gate >= 0 && stripAt > gate, "the KPI strip sits inside an admin-only branch");
  ok(
    view.slice(gate, stripAt).includes('const strip = el("div", null, {'),
    "the strip is built after the admin gate"
  );
  const closeAt = view.indexOf("if (!rows.length) {", stripAt);
  ok(closeAt > stripAt, "the table still follows the strip");
  const block = view.slice(gate, closeAt);
  ok(block.includes("view.appendChild(strip);"), "the strip is appended inside the gate");
  ok(
    (block.match(/\{/g) || []).length === (block.match(/\}/g) || []).length,
    "the admin branch closes again before the table is built"
  );
});

check("all Bills labels exist in both languages and payment errors are mapped", () => {
  const keys = [
    "nav.bills",
    "bills.pay",
    "bills.methodCash",
    "bills.methodHandover",
    "bills.methodCredit",
    "bills.amountReceived",
    "bills.amountHint",
    "bills.amountTooLow",
    "bills.paidWithCredit",
    "bills.addBalance",
    "bills.addBalanceInfo",
    "bills.addBalanceHint",
    "bills.upfrontReason",
    "bills.balanceAdded",
    "bills.skipCutoff",
    "bills.turnOnCutoff",
    "bills.turnOnCutoffHint",
    "bills.cutOffSkippedSaved",
    "bills.cutOffRestoredSaved",
    "bills.cutOffSkippedTag",
    "bills.cutOffSkippedHint",
    "bills.breakdownDuration",
    "bills.breakdownAnnulled",
    "bills.breakdownCreditPrev",
    "bills.dueWithCut",
    "bills.colPeriod",
    "bills.colCarried",
    "bills.colPeriodOwed",
    "bills.colPeriodTotal",
    "bills.colPaidInPeriod",
    "bills.colPayable",
    "bills.colStatus",
    "bills.carriedOwedHint",
    "bills.carriedCreditHint",
    "bills.periodOwedHint",
    "bills.periodTotalHint",
    "bills.paidInPeriodHint",
    "bills.payableHint",
    "bills.exceedsPolicies",
    "bills.statusOpen",
    "bills.statusPaid",
    "bills.statusCarried",
    "bills.statusAdjusted",
    "bills.statusCredit",
    "bills.statusPaidInPeriod",
    "bills.statusPartial",
    "bills.statusAnomaly",
    "err.billNotOpen",
    "err.billAmountTooLow",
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
    common.includes(
      '"amount is below what is left to pay": "err.billAmountTooLow"'
    ),
    "amount-below-bill server error mapped"
  );
  ok(
    !common.includes("err.billsOldestFirst"),
    "the oldest-first payment rule is gone"
  );
});

check("a payment connected to a bill counts for it whatever its day", () => {
  const bill = { id: 12, periodStart: "2026-12-15", periodEnd: "2026-12-31", amount: 159 };
  // Paid on 3 Dec (outside the bill's period) but connected to bill 12.
  eq(
    billsPeriodPayments(
      [{ Type: "increase", Amount: 50, CreatedAt: "2026-12-03 10:00:00", BillId: 12 }],
      bill
    ),
    50,
    "a connected payment counts for its bill"
  );
  // Not connected and outside the period: stays out.
  eq(
    billsPeriodPayments(
      [{ Type: "increase", Amount: 50, CreatedAt: "2026-12-03 10:00:00", BillId: null }],
      bill
    ),
    0,
    "an unconnected payment outside the period does not count"
  );
  // Connected AND inside the period: counted once.
  eq(
    billsPeriodPayments(
      [{ Type: "increase", Amount: 20, CreatedAt: "2026-12-20 10:00:00", BillId: 12 }],
      bill
    ),
    20,
    "never counted twice"
  );
  // Connected to another bill and dated inside this period: NOT counted here.
  eq(
    billsPeriodPayments(
      [{ Type: "increase", Amount: 30, CreatedAt: "2026-12-20 10:00:00", BillId: 11 }],
      bill
    ),
    0,
    "a payment connected to another bill never counts here by its date"
  );
  // The hand-over filter keeps working on connected payments too.
  eq(
    billsPeriodHandoverPayments(
      [
        { Type: "handover", Amount: 40, CreatedAt: "2026-12-03 10:00:00", BillId: 12 },
        { Type: "increase", Amount: 50, CreatedAt: "2026-12-03 10:00:00", BillId: 12 },
      ],
      bill
    ),
    40,
    "only hand-overs when asked for them"
  );
});

check("a leftover payment spills onto the other bills, oldest still owing first", () => {
  const older = { id: 10, periodStart: "2026-11-15", periodEnd: "2026-11-30", amount: 100 };
  const middle = { id: 11, periodStart: "2026-12-01", periodEnd: "2026-12-14", amount: 100 };
  const newer = { id: 12, periodStart: "2026-12-15", periodEnd: "2026-12-31", amount: 159 };

  // 200 paid on 3 Dec, connected to the 15-31 Dec bill (159): 41 is left over.
  const over = [{ Type: "increase", Amount: 200, CreatedAt: "2026-12-03 10:00:00", BillId: 12 }];
  eq(billsPeriodPayments(over, newer, undefined, [newer, older]), 159, "the linked bill takes its 159");
  eq(billsPeriodPayments(over, older, undefined, [newer, older]), 41, "the leftover spills back onto the older bill");
  eq(billsPeriodPayments(over, newer), 159, "without the other bills nothing spills");
  eq(billsPeriodPayments(over, older), 0, "and the other bill stays out");

  // Big enough to cover everything: the leftover keeps spilling to the next.
  const three = [newer, middle, older];
  const big = [{ Type: "increase", Amount: 500, CreatedAt: "2026-12-03 10:00:00", BillId: 12 }];
  eq(billsPeriodPayments(big, newer, undefined, three), 159, "linked bill");
  eq(billsPeriodPayments(big, older, undefined, three), 100, "oldest still owing covered first");
  eq(billsPeriodPayments(big, middle, undefined, three), 100, "then the next one, until used up");

  // Spilling forwards too: a big payment on the OLDEST bill covers the newer.
  const forwards = [{ Type: "increase", Amount: 259, CreatedAt: "2026-11-20 10:00:00", BillId: 10 }];
  eq(billsPeriodPayments(forwards, older, undefined, [newer, older]), 100, "the linked bill keeps its 100");
  eq(billsPeriodPayments(forwards, newer, undefined, [newer, older]), 159, "the leftover covers the newer bill");

  // The handover credit already applied covers part of the bill (the need).
  const withCredit = {
    id: 12,
    periodStart: "2026-12-15",
    periodEnd: "2026-12-31",
    amount: 159,
    creditApplied: 50,
  };
  const paid = [{ Type: "increase", Amount: 200, CreatedAt: "2026-12-03 10:00:00", BillId: 12 }];
  eq(billsPeriodPayments(paid, withCredit, undefined, [withCredit, older]), 109, "credit + payment cover the bill");
  eq(billsPeriodPayments(paid, older, undefined, [withCredit, older]), 91, "the leftover spills to the older bill");
});

check("the bill figures take the spillover into account", () => {
  const older = {
    id: 10,
    status: "open",
    periodStart: "2026-11-15",
    periodEnd: "2026-11-30",
    charges: 100,
    refund: 0,
    carriedOver: 0,
    amount: 100,
    creditApplied: 0,
  };
  const newer = {
    id: 12,
    status: "open",
    periodStart: "2026-12-15",
    periodEnd: "2026-12-31",
    charges: 159,
    refund: 0,
    carriedOver: 0,
    amount: 159,
    creditApplied: 0,
  };
  const payments = [
    { id: 1, Type: "increase", Amount: 200, CreatedAt: "2026-12-20 10:00:00", BillId: 12 },
  ];
  const bills = [older, newer];
  const newerFigs = billsFigures(newer, {
    payments,
    ledger: { opening: 0, closing: -41 },
    bills,
  });
  eq(newerFigs.paid, 159, "the linked bill is paid in full (capped at what it asks)");
  eq(newerFigs.payable, 0, "nothing left to pay on it");
  eq(newerFigs.state, "full", "covered");
  eq(newerFigs.carried, 0, "the carried balance still follows the payment's own day");

  const olderFigs = billsFigures(older, {
    payments,
    ledger: { opening: 0, closing: 100 },
    bills,
  });
  eq(olderFigs.paid, 41, "the leftover spilled back onto the older bill");
  eq(olderFigs.payable, 59, "the older bill is 59 short");
  eq(olderFigs.state, "partial", "partly covered");
});

check("a period-end-debt bill keeps its own period's money - no cap, no spill", () => {
  // Charges 1,000, paid 700 on 20 Nov: the balance of the period's last day
  // (the bill's amount) is 300, and the 700 is already inside it. Capping the
  // payment at the bill's 300 would leave 700 to pay and spill the other 400
  // onto an older bill.
  const bill = {
    id: 20,
    status: "open",
    periodStart: "2026-11-15",
    periodEnd: "2026-11-30",
    charges: 1000,
    refund: 0,
    carriedOver: 0,
    amount: 300,
    creditApplied: 0,
  };
  const older = {
    id: 19,
    status: "open",
    periodStart: "2026-11-01",
    periodEnd: "2026-11-14",
    charges: 400,
    refund: 0,
    carriedOver: 0,
    amount: 400,
    creditApplied: 0,
  };
  eq(billNetsPeriodPayments(bill), true, "the bill already nets the period's payments");
  const payments = [
    { id: 1, Type: "increase", Amount: 700, CreatedAt: "2026-11-20 10:00:00" },
  ];
  eq(billsPeriodPayments(payments, bill, undefined, [bill, older]), 0, "no new money for it");
  const figs = billsFigures(bill, {
    payments,
    ledger: { opening: 0, closing: 300 },
    bills: [bill, older],
  });
  eq(figs.paid, 700, "the period's payment is shown in full");
  eq(figs.total, 1000, "total");
  eq(figs.payable, 300, "left to pay is the period-end debt");
  eq(figs.state, "partial", "partly covered");
  const olderFigs = billsFigures(older, {
    payments,
    ledger: { opening: 0, closing: 400 },
    bills: [bill, older],
  });
  eq(olderFigs.paid, 0, "nothing spilled onto the older bill");
  eq(olderFigs.payable, 400, "the older bill is untouched");

  // Connected to the bill it was paid for, on a day the bill already nets:
  // counted once, not twice.
  const connected = [{ ...payments[0], BillId: 20 }];
  eq(billsPeriodPayments(connected, bill, undefined, [bill, older]), 0, "already inside the amount");
  const connectedFigs = billsFigures(bill, {
    payments: connected,
    ledger: { opening: 0, closing: 300 },
    bills: [bill, older],
  });
  eq(connectedFigs.paid, 700, "counted once");
  eq(connectedFigs.payable, 300, "left to pay stays the period-end debt");
});

check("the Bills tab has an admin-only Unpaid / Paid switch reading the paid bills", () => {
  ok(
    source.includes('api("/brokers/bills?status=paid")'),
    "the paid view reads GET /brokers/bills?status=paid"
  );
  ok(source.includes("async function paidBillsView()"), "the paid view exists");
  ok(
    source.includes('if (userRole !== "1") return null;'),
    "the switch is admin-only"
  );
  ok(
    source.includes('{ mode: "open", label: t("bills.modeOpen"), open: () => billsView() }'),
    "Unpaid switches back to the unpaid view"
  );
  ok(
    source.includes('{ mode: "paid", label: t("bills.modePaid"), open: () => paidBillsView() }'),
    "Paid opens the paid bills"
  );
  ok(
    source.includes("const billsSwitch = billsModeSwitch(\"open\");"),
    "the unpaid view shows the switch"
  );
  ok(
    source.includes('view.dataset.brokersView = "paid"') &&
      source.includes("refreshActiveBrokersView = () => paidBillsView();"),
    "the paid view live-refreshes"
  );
  const start = source.indexOf("async function paidBillsView()");
  const end = source.indexOf("async function billsView()", start);
  ok(start >= 0 && end > start, "the paid view block");
  const block = source.slice(start, end);
  ok(
    block.includes('sortableTable(rows, columns, null, null, null, { tableId: "paid-bills" })'),
    "a read-only sortable table of settled bills"
  );
  ok(
    block.includes('t("bills.paidAt")') &&
      block.includes('t("bills.paidBy")') &&
      block.includes('t("bills.method")') &&
      block.includes('billsPaymentMethodLabel(bill.paymentType)'),
    "paid at / paid by / method columns"
  );
  ok(
    block.includes('el("span", t("bills.statusPaid"), { class: "bills-status is-paid" })'),
    "a Paid status chip"
  );
  ok(
    block.includes("brokerHistoryView({ id: brokerId, Name: String(bill.brokerName || \"\") })"),
    "the broker name still opens its history"
  );
});

check("the Paid mode labels exist in both languages", () => {
  for (const key of [
    "bills.modeOpen",
    "bills.modePaid",
    "bills.paidSubtitle",
    "bills.paidEmpty",
    "bills.paidAt",
    "bills.paidBy",
  ]) {
    const occurrences =
      common.split(`"${key}":`).length - 1 + common.split(`${key}:`).length - 1;
    ok(occurrences >= 2, "translated in both languages: " + key);
  }
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
