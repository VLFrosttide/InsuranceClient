"use strict";

// Node test for the hand-off into renderer/AddInsurance (WorkPage -> form): a
// walk-in must stay a walk-in, an email must stay an email, and a broker REQUEST
// left behind by a form that was closed - or by the app being killed while one
// was open - must never take over the next customer.
//
// The rule it protects: AddInsurance gives a request precedence over everything
// else (`if (PendingRequest) PendingEmail = null`), fills its fields from that
// request and prices the policy at that request's broker. A stale hand-off would
// therefore put ANOTHER broker's details on this customer's policy and approve
// that broker's request with it. The two entry points that do NOT come from a
// request must drop the request key.
//
// WorkPage.js and AddInsurance.js are whole pages (DOM, sockets), so the paths
// are checked on the REAL sources, the way the other UI tests in this suite do.
//
// Run with:  node test/client/addInsuranceHandoff.test.cjs   (or: npm test)

const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..", "..");
const read = (relative) =>
  fs.readFileSync(path.join(ROOT, relative), "utf8").replace(/\r\n/g, "\n");

const WORK_PAGE = read("renderer/WorkPage/WorkPage.js");
const FORM = read("renderer/AddInsurance/AddInsurance.js");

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
function eq(actual, expected, label) {
  if (actual !== expected) {
    throw new Error(`${label || "value"}: expected ${expected}, got ${actual}`);
  }
}

/** The source between two markers (both included), or a failure if absent. */
function blockAfter(source, startMarker, endMarker, label) {
  const start = source.indexOf(startMarker);
  ok(start >= 0, `${label}: "${startMarker}" not found`);
  const end = source.indexOf(endMarker, start);
  ok(end >= 0, `${label}: "${endMarker}" not found after the start marker`);
  return source.slice(start, end + endMarker.length);
}

/** The body of one top-level function; a top-level `}` closes it. */
function functionBody(source, name) {
  const start = source.indexOf(`function ${name}(`);
  ok(start >= 0, `function ${name} not found`);
  const end = source.indexOf("\n}", start);
  ok(end >= 0, `function ${name} is not closed`);
  return source.slice(start, end + 2);
}

check("a request still takes precedence inside the form (why the clears matter)", () => {
  ok(
    FORM.includes('if (PendingRequest) PendingEmail = null;'),
    "AddInsurance must still prefer the request over an email"
  );
  ok(
    FORM.includes("const isWalkIn = !PendingEmail && !PendingRequest;"),
    "a leftover request must still keep the form out of walk-in mode"
  );
  ok(
    FORM.includes("RequestId: PendingRequest ? PendingRequest.id : null"),
    "saving from the form still approves the request it was opened for"
  );
});

check("the walk-in button drops both hand-offs", () => {
  const handler = blockAfter(
    WORK_PAGE,
    'const addBtn = el("button", t("addInsurance"));',
    "Nav.appendChild(addBtn);",
    "the + Add Insurance button"
  );
  ok(
    handler.includes('localStorage.removeItem("pendingEmail");'),
    "the walk-in form still drops a leftover email"
  );
  ok(
    handler.includes('localStorage.removeItem("pendingRequest");'),
    "the walk-in form must also drop a leftover broker request"
  );
});

check("opening an unread email drops a leftover broker request", () => {
  const body = functionBody(WORK_PAGE, "openClaimedEmail");
  ok(
    body.includes('localStorage.setItem("pendingEmail"'),
    "the email is still handed over"
  );
  ok(
    body.includes('localStorage.removeItem("pendingRequest");'),
    "a leftover request must not hijack the email form"
  );
});

check("opening a request drops the email hand-off and keeps the request one", () => {
  const opener = blockAfter(
    WORK_PAGE,
    'localStorage.removeItem("pendingEmail");',
    'localStorage.setItem("pendingRequest", JSON.stringify(full));',
    "the request card's open path"
  );
  ok(
    opener.includes('localStorage.removeItem("pendingEmail");'),
    "a request form is never an email form"
  );
  ok(
    opener.includes('localStorage.setItem("pendingRequest"'),
    "the request itself is handed over"
  );
});

check("the hand-off is one-shot once the form is done with it", () => {
  const clear = functionBody(FORM, "clearPendingEmail");
  ok(
    clear.includes('localStorage.removeItem("pendingEmail");'),
    "saving or leaving clears the email hand-off"
  );
  ok(
    clear.includes('localStorage.removeItem("pendingRequest");'),
    "saving or leaving clears the request hand-off"
  );
  const back = functionBody(FORM, "goBack");
  ok(
    back.includes("clearPendingEmail();"),
    "going back clears the hand-off too, so the dashboard is never reopened on it"
  );
});

check("the form pins the attachments of a secondary reply", () => {
  // WorkPage hands over every email of the conversation on the card.
  const open = functionBody(WORK_PAGE, "openEmailInNewForm");
  ok(open.includes("threadEmails: entry.emails.map"), "every card email travels");
  ok(
    open.includes("attachments: Array.isArray(item.attachments)"),
    "with its attachment metadata"
  );

  // The Gmail thread messages' attachments are merged into the gallery.
  const load = functionBody(FORM, "loadConversationHistory");
  ok(load.includes("mergePendingThreadEmails(messages)"), "thread files merged");
  ok(load.includes("renderEmailAttachmentsSection()"), "the gallery is rebuilt");
  const merge = functionBody(FORM, "mergePendingThreadEmails");
  ok(
    merge.includes("emailConversationMergeThreadEmails"),
    "by the shared merge helper"
  );
  const side = functionBody(FORM, "renderEmailSide");
  ok(side.includes("renderEmailAttachmentsSection();"), "the gallery is rendered");

  // A reply arriving while the form is open is pinned too, and completed with
  // the policy.
  const socket = functionBody(FORM, "setupEmailSocket");
  ok(
    socket.includes("new_email: (msg) => handleEmailCardReply(msg)"),
    "the form follows a reply in its conversation"
  );
  const reply = functionBody(FORM, "handleEmailCardReply");
  ok(reply.includes("PendingEmail.threadMessageIds"), "it joins the completed set");
  ok(reply.includes("mergePendingThreadEmails"), "its files are merged");
  ok(reply.includes("renderEmailAttachmentsSection()"), "and shown");
});

if (failed > 0) {
  console.error(`\n${passed} passed, ${failed} failed`);
  process.exit(1);
}
console.log(`\n${passed} passed, ${failed} failed`);
