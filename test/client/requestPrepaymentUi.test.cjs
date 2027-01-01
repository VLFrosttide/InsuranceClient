"use strict";

// The office client's half of a broker request's card pre-payment:
//   * request cards stay plain - payment state lives in the server and in the
//     read-only history panel, not on the dashboard cards;
//   * the read-only request panel shows the state and, for an admin, the total;
//   * the add-insurance side panel is not turned into a payment billboard;
//   * both languages have every label.
//
// Run with:  node test/client/requestPrepaymentUi.test.cjs

const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..", "..");
const read = (relative) =>
  fs
    .readFileSync(path.join(ROOT, relative), "utf8")
    .replace(/\r\n/g, "\n");
const WORK = read("renderer/WorkPage/WorkPage.js");
const ADD = read("renderer/AddInsurance/AddInsurance.js");
const INFO = read("renderer/requestInfo.js");
const COMMON = read("renderer/common.js");
const WORK_CSS = read("renderer/WorkPage/WorkPage.css");
const ADD_CSS = read("renderer/AddInsurance/AddInsurance.css");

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
    console.log("        " + ((err && err.message) || err));
  }
}
function ok(value, label) {
  if (!value) throw new Error(label || "expected a truthy value");
}

function bodyOf(source, name) {
  const start = source.indexOf(`function ${name}(`);
  ok(start >= 0, `function ${name} not found`);
  const end = source.indexOf("\n}", start);
  ok(end >= 0, `function ${name} is not closed`);
  return source.slice(start, end + 2);
}

check("the request card stays free of payment state", () => {
  const card = bodyOf(WORK, "createRequestCard");
  ok(!card.includes("requestPaymentInfo"), "the request card shows payment state");
  ok(!card.includes("email-card-payment"), "the request card has a payment chip");
});

check("the read-only history panel shows the payment and only an admin sees the amount", () => {
  const panel = bodyOf(WORK, "openRequestPanel");
  ok(panel.includes("requestPaymentInfo(full)"), "the panel ignores request.payment");
  ok(panel.includes("request-payment-details"), "no payment details block");
  ok(panel.includes('userRole === "1"'), "the amount is not limited to an admin");
  ok(panel.includes('t("requests.payment.paidAmount")'), "no amount wording");
  ok(panel.includes('t("requests.payment.paidHint")'), "no paid explanation");
  ok(panel.includes('t("requests.payment.openHint")'), "no pending explanation");
});

check("the add-insurance side panel stays free of payment state", () => {
  const side = bodyOf(ADD, "renderRequestSide");
  ok(!side.includes("requestPaymentInfo"), "the side panel shows payment state");
  ok(!side.includes("request-side-payment"), "the side panel has a payment notice");
  ok(!ADD.includes("requestPaymentInfo"), "the add-insurance page must not show it");
  ok(
    ADD.includes('applyPendingRequest(request)') ||
      ADD.includes("function applyPendingRequest"),
    "the existing live request update still drives the side panel"
  );
});

check("the shared payment helper covers every server state", () => {
  for (const status of ["paid", "open", "failed", "expired", "cancelled"]) {
    ok(
      INFO.includes(`status === "${status}"`),
      `${status} has no label key`
    );
  }
  ok(INFO.includes("function requestPaymentInfo"), "no shared request payment reader");
  ok(INFO.includes("function requestPaymentLabelKey"), "no shared label helper");
});

check("both office languages define every card-payment string", () => {
  const keys = [
    "requests.payment.title",
    "requests.payment.paid",
    "requests.payment.open",
    "requests.payment.failed",
    "requests.payment.expired",
    "requests.payment.cancelled",
    "requests.payment.paidAmount",
    "requests.payment.paidHint",
    "requests.payment.openHint",
  ];
  for (const key of keys) {
    const found = COMMON.split(`"${key}":`).length - 1;
    ok(found === 2, `${key} should be in both en and bg (found ${found})`);
  }
});

check("the new office styles stay only on the history details panel", () => {
  ok(!WORK_CSS.includes(".email-card-payment"), "a card payment chip style was left behind");
  ok(WORK_CSS.includes(".request-payment-details"), "no panel style");
  ok(!ADD_CSS.includes(".request-side-payment"), "a side panel payment style was left behind");
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exitCode = 1;
