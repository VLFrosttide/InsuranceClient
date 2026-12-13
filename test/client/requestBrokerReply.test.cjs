"use strict";

// Node test for requestHasBrokerReply (renderer/requestMessages.js): a broker
// request card is violet, and it ALSO gets the amber reply mark when the broker
// has written on it after sending it - a reply or a new message, never the
// request's own opening body.
//
// Run with:  node test/client/requestBrokerReply.test.cjs   (or: npm test)

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const RENDERER = path.join(__dirname, "..", "..", "renderer");
const CTX = { console };
vm.createContext(CTX);
vm.runInContext(
  fs.readFileSync(path.join(RENDERER, "requestMessages.js"), "utf8"),
  CTX,
  { filename: "requestMessages.js" }
);

const { requestHasBrokerReply } = CTX;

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
function eq(actual, expected, label) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${label || "value"}: expected ${e}, got ${a}`);
}

const SENT_AT = "2026-12-06T09:00:00Z";
const LATER = "2026-12-06T10:00:00Z";

check("the request's own opening body is not a reply", () => {
  // No message thread at all, and a payload whose newest message is the request
  // itself: the card stays violet only.
  eq(requestHasBrokerReply({}), false, "no last message");
  eq(requestHasBrokerReply(null), false, "no request");
  eq(
    requestHasBrokerReply({
      createdAt: SENT_AT,
      lastMessage: { direction: "client", at: SENT_AT },
    }),
    false,
    "the opening message carries the request's own time"
  );
  eq(
    requestHasBrokerReply({
      createdAt: SENT_AT,
      messages: [{ direction: "client", at: SENT_AT }],
      lastMessage: { direction: "client", at: SENT_AT },
    }),
    false,
    "a thread of only the opening message"
  );
});

check("a broker message after the request is a reply", () => {
  eq(
    requestHasBrokerReply({
      createdAt: SENT_AT,
      lastMessage: { direction: "client", at: LATER },
    }),
    true,
    "newer than the request itself"
  );
  eq(
    requestHasBrokerReply({
      messages: [
        { direction: "client", at: SENT_AT },
        { direction: "client", at: LATER },
      ],
      lastMessage: { direction: "client", at: LATER },
    }),
    true,
    "the second entry of the thread"
  );
  eq(
    requestHasBrokerReply({
      messages: [
        { direction: "client", at: SENT_AT },
        { direction: "employee", at: "2026-12-06T09:30:00Z" },
        { direction: "client", at: LATER },
      ],
      lastMessage: { direction: "client", at: LATER },
    }),
    true,
    "after an office answer, the broker wrote again"
  );
});

check("the office's own last message is not a broker reply", () => {
  eq(
    requestHasBrokerReply({
      createdAt: SENT_AT,
      lastMessage: { direction: "employee", at: LATER },
    }),
    false,
    "the office wrote last"
  );
  eq(
    requestHasBrokerReply({
      lastMessage: { direction: "client", at: "not a date" },
    }),
    false,
    "an unusable time cannot make a reply"
  );
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exitCode = 1;
