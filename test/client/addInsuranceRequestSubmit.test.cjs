"use strict";

// Node test for SAVING the policy of a broker request
// (renderer/AddInsurance/AddInsurance.js, the InsuranceForm submit handler).
//
// A request form has no email: `if (PendingRequest) PendingEmail = null` at the
// top of the page, yet saving it must still send its files (they approve the
// request server-side). Deriving the outbox's email reservation from that
// "needs files" rule ("returnEmailEnabled()") read `PendingEmail.messageId` on a
// null PendingEmail, so every save from a request card died with
// "Cannot read properties of null (reading 'messageId')" before anything was
// sent. The reservation belongs to an EMAIL policy only.
//
// Like the other renderer tests, this cuts the REAL code out of AddInsurance.js
// (the submitWithOutbox call plus returnEmailEnabled / pendingEmailMessageId)
// and runs it in a vm with a fake outbox that records what would be sent.
//
// Run with:  node test/client/addInsuranceRequestSubmit.test.cjs   (or: npm test)

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.join(__dirname, "..", "..");
const ADD_JS = path.join(ROOT, "renderer", "AddInsurance", "AddInsurance.js");

const SRC = fs.readFileSync(ADD_JS, "utf8").replace(/\r\n/g, "\n");

// The whole durable submission: from the outbox call to its wait argument.
const START_MARKER = "const outcome = await submitWithOutbox(";
const END_MARKER = "OUTBOX_WAIT_MS\n      );";

let passed = 0;
let failed = 0;
async function check(name, fn) {
  try {
    await fn();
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

/** The body of one top-level function; a top-level `}` closes it. */
function functionBody(name) {
  const start = SRC.indexOf(`function ${name}(`);
  ok(start >= 0, `function ${name} not found in AddInsurance.js`);
  const end = SRC.indexOf("\n}", start);
  ok(end >= 0, `function ${name} is not closed`);
  return SRC.slice(start, end + 2);
}

/** The real outbox submission block, as the form runs it. */
function submitBlock() {
  const start = SRC.indexOf(START_MARKER);
  ok(start >= 0, `the outbox submission (${START_MARKER}) is gone`);
  const end = SRC.indexOf(END_MARKER, start);
  ok(end >= 0, `the end of the outbox submission (${END_MARKER}) is gone`);
  return SRC.slice(start, end + END_MARKER.length);
}

/**
 * Run the real submission block against a fake outbox.
 * `pendingEmail` / `pendingRequest` are the hand-offs the page loads.
 */
async function submitAs({ pendingEmail = null, pendingRequest = null, scanId = null } = {}) {
  const submitted = [];
  const context = {
    PendingEmail: pendingEmail,
    ScanId: scanId,
    PendingRequest: pendingRequest,
    // The flags are captured once when the page loads, like the real page.
    OpenedFromEmail: Boolean(pendingEmail),
    OpenedFromRequest: Boolean(pendingRequest),
    outbound: { BlancNumber: "123456", CarNumber: "CA1234" },
    OUTBOX_WAIT_MS: 1,
    URLSearchParams,
    getUsername: () => "ivan",
    submitWithOutbox: async (req) => {
      submitted.push(req);
      return { status: "sent", queued: false, result: {} };
    },
  };
  vm.createContext(context);
  await vm.runInContext(
    functionBody("returnEmailEnabled") +
      "\n" +
      functionBody("pendingEmailMessageId") +
      "\n(async () => {\n" +
      submitBlock() +
      "\n})()",
    context,
    { filename: "AddInsurance.js#submit" }
  );
  return { submitted, context };
}

(async () => {
  await check("a broker request is saved without reading a missing email", async () => {
    // This is the crash from the report: PendingEmail is null on a request.
    const { submitted } = await submitAs({
      pendingRequest: { id: 7, brokerId: 3 },
    });
    eq(submitted.length, 1, "the policy is still handed to the outbox");
    eq(submitted[0].messageId, null, "a request reserves no Gmail message");
    eq(submitted[0].path, "/worker/insurances", "it is the insurance save");
    eq(submitted[0].kind, "insurance", "with its outbox kind");
  });

  await check("an email policy still reserves its message", async () => {
    const { submitted } = await submitAs({
      pendingEmail: { messageId: "m1", from: "broker@example.com" },
    });
    eq(submitted[0].messageId, "m1", "the queued save keeps the email reserved");
  });

  await check("a walk-in reserves nothing", async () => {
    const { submitted } = await submitAs();
    eq(submitted[0].messageId, null, "there is no email to reserve");
  });

  await check("a scan reference stays with the local outbox, not the insurance payload", async () => {
    const { submitted } = await submitAs({ scanId: "scan-1" });
    eq(submitted[0].scanId, "scan-1");
    eq(JSON.parse(submitted[0].body).scanId, undefined);
  });

  await check("the body still carries the request's approval", () => {
    // The server marks the request approved and keeps the files when it gets
    // RequestId; the return email stays off because there is no email at all.
    ok(
      SRC.includes("RequestId: PendingRequest ? PendingRequest.id : null"),
      "the request id is sent with the policy"
    );
    ok(
      SRC.includes("MessageId: PendingEmail ? PendingEmail.messageId || null : null"),
      "the body's MessageId stays guarded"
    );
    ok(SRC.includes("DisableReturnEmail: !PendingEmail"), "no return email for it");
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exitCode = 1;
})();
