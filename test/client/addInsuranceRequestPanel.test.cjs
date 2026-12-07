"use strict";

// Node test for the form of a broker request (renderer/AddInsurance): the
// conversation, the previews of the documents the broker attached, the live
// update while the page is open - and the one rule about confirmations: a
// REQUEST is answered without a dialog, while an EMAIL reply still asks.
//
// AddInsurance.js is a whole page (DOM, sockets, the outbox), so the paths are
// checked on the REAL source and stylesheet, the way the other UI tests in this
// suite do for code that cannot run without a browser.
//
// Run with:  node test/client/addInsuranceRequestPanel.test.cjs   (or: npm test)

const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..", "..");
const read = (relative) =>
  fs.readFileSync(path.join(ROOT, relative), "utf8").replace(/\r\n/g, "\n");

const SOURCE = read("renderer/AddInsurance/AddInsurance.js");
const CSS = read("renderer/AddInsurance/AddInsurance.css");
const FORM_PAGE = read("renderer/AddInsurance/AddInsurance.html");
const BOARD_PAGE = read("renderer/WorkPage/WorkPage.html");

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

/** The body of one function; a top-level `}` in column 0 closes it. */
function functionBody(name) {
  const start = SOURCE.indexOf(`function ${name}(`);
  ok(start >= 0, `function ${name} not found`);
  const end = SOURCE.indexOf("\n}", start);
  ok(end >= 0, `function ${name} is not closed`);
  return SOURCE.slice(start, end + 2);
}


check("the conversation is filled for a request too - once", () => {
  const body = functionBody("renderConversationHistory");
  ok(body.includes("OpenedFromRequest"), "the request mode is recognised");
  ok(body.includes("requestConversationEntries(PendingRequest)"), "its thread is the source");
  ok(
    !body.includes("!ConversationHistory || !PendingEmail"),
    "an email is no longer required for the section to open"
  );
  const side = functionBody("renderEmailSide");
  ok(
    /if \(OpenedFromRequest\) \{[\s\S]{0,400}renderConversationHistory\(\);/.test(side),
    "the form fills the conversation section under itself"
  );
  // ...and the side panel does NOT build a second copy of the same thread.
  const panel = functionBody("renderRequestSide");
  ok(
    !panel.includes("requests.conversation"),
    "the side panel no longer carries a conversation of its own"
  );
  ok(
    !panel.includes("requestConversationEntries"),
    "the thread is read in exactly one place"
  );
  ok(!/request-side-thread/.test(CSS), "and its stylesheet rules are gone");
});

check("the form holds the request's lease while it is open", () => {
  const claim = functionBody("claimPendingRequest");
  ok(claim.includes("/claim`"), "it goes to the claim endpoint");
  ok(claim.includes("requests.brokerEditingHint"), "a broker's edit is reported");
  ok(functionBody("startRequestClaim").includes("setInterval"), "the lease is renewed");
  const release = functionBody("releaseRequestClaim");
  ok(release.includes('method: "DELETE"'), "and given back");
  ok(functionBody("goBack").includes("releaseRequestClaim()"), "closing the form releases it");
  const init = SOURCE.slice(SOURCE.indexOf("configureWalkInMode();"));
  ok(init.includes("startRequestClaim();"), "opening the form takes it");
  ok(
    init.includes("releaseRequestClaim();"),
    "and a page that is closed without a word gives it back too"
  );
});

check("a request deleted while the form is open cannot be saved", () => {
  const body = functionBody("handleRequestDeleted");
  ok(body.includes("requests.deletedWhileWorking"), "the reason is spelled out");
  ok(body.includes("SubmitFormButton.disabled = true"), "and Save is stopped");
  ok(body.includes("stopRequestClaim()"), "with nothing left to renew");
});

check("a picture the broker attached is previewed", () => {
  const side = functionBody("renderRequestSide");
  ok(side.includes("requestDocumentsList(request)"), "the files are built by the preview list");
  const row = functionBody("requestDocumentRow");
  ok(row.includes("requestDocumentIsImage(document)"), "only pictures get an image");
  ok(row.includes("request-side-thumb"), "the preview's class is there");
  ok(row.includes("wireAttachmentImage("), "a click opens the picture in the viewer");
  const bytes = functionBody("loadRequestDocumentBytes");
  ok(
    bytes.includes("api(`/requests/${requestId}/documents/${id}`)"),
    "the bytes come from the request's document endpoint"
  );
  ok(bytes.includes("requestDocumentBytes.get(id)"), "and are cached, so a re-render is free");
  ok(
    bytes.includes("data:${requestDocumentImageMime(document)};base64,"),
    "the preview is a data URL"
  );
  ok(/\.request-side-files \.request-side-thumb \{/.test(CSS), "the stylesheet sizes the thumbnail");
});

check("the form follows the request while it is open", () => {
  const socket = functionBody("setupEmailSocket");
  ok(socket.includes("followsRequest"), "a request form subscribes too");
  ok(socket.includes("request_updated: (msg) => handleRequestUpdated(msg)"), "an update is handled");
  ok(socket.includes("request_deleted: (msg) => handleRequestDeleted(msg)"), "a withdrawal is handled");
  const updated = functionBody("handleRequestUpdated");
  ok(updated.includes("applyPendingRequest(data)"), "the socket's payload is applied");
  ok(updated.includes("refreshPendingRequest()"), "an incomplete payload is re-read");
  const apply = functionBody("applyPendingRequest");
  ok(apply.includes("renderEmailSide()"), "the side panel is redrawn");
  ok(apply.includes('localStorage.setItem("pendingRequest"'), "the hand-off follows it");
  ok(apply.includes("pulseRequestConversation()"), "a new message highlights the conversation");
  ok(/\.conversation-history\.has-new-message/.test(CSS), "and the stylesheet animates it");
});

check("a request is answered without a dialog, an email still asks", () => {
  const body = functionBody("sendReply");
  const requestStart = body.indexOf("if (OpenedFromRequest && PendingRequest) {");
  const emailStart = body.indexOf("if (!PendingEmail || !PendingEmail.messageId) {");
  ok(requestStart >= 0, "the request branch is found");
  ok(emailStart > requestStart, "the email branch follows it");
  const requestBranch = body.slice(requestStart, emailStart);
  ok(!requestBranch.includes("appConfirm("), "a request answer is never confirmed");
  ok(
    body.includes('appConfirm(t("add.replyConfirm")'),
    "an email reply is still confirmed"
  );
  const confirmations = (SOURCE.match(/appConfirm\(t\("add\.replyConfirm"\)/g) || []).length;
  eq(confirmations, 1, "and only there");
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exitCode = 1;

check("both pages load the request helpers", () => {
  for (const page of [FORM_PAGE, BOARD_PAGE]) {
    ok(page.includes("../requestMessages.js"), "requestMessages.js is included");
  }
});
