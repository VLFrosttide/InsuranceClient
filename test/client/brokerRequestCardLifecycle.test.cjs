"use strict";

// Node test for the card side of a broker request that stops existing: the
// broker deleted it, or the daily sweep removed it after it expired. The card
// must leave the dashboard at once (the socket says so) and must never be rebuilt
// from a tombstone.
//
// WorkPage.js is a full page (DOM, sockets, the whole dashboard), so this reads
// the real source and checks the paths, the same way the other UI tests in this
// suite do for code that cannot be loaded without a browser.
//
// Run with:  node test/client/brokerRequestCardLifecycle.test.cjs   (or: npm test)

const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..", "..");
const SOURCE = fs
  .readFileSync(path.join(ROOT, "renderer", "WorkPage", "WorkPage.js"), "utf8")
  .replace(/\r\n/g, "\n");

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

/** The body of one function, from its `function name(` to the next top-level `}`. */
function functionBody(name) {
  const start = SOURCE.indexOf(`function ${name}(`);
  if (start < 0) throw new Error(`function ${name} not found`);
  const end = SOURCE.indexOf("\n}", start);
  if (end < 0) throw new Error(`function ${name} is not closed`);
  return SOURCE.slice(start, end + 2);
}

check("one place takes a card off the dashboard", () => {
  const body = functionBody("dropRequestCard");
  ok(body.includes("entry.node.remove()"), "the card is removed from the page");
  ok(body.includes("requestCards.delete(key)"), "and forgotten by the dashboard");
});

check("a card whose request is gone is dropped, not rebuilt", () => {
  const body = functionBody("upsertRequestCard");
  ok(
    body.includes("request.deleted === true"),
    "a tombstone payload is recognised"
  );
  ok(
    /request\.deleted === true[\s\S]{0,120}dropRequestCard\(id\)/.test(body),
    "and it drops the card instead of building one"
  );
  const tombstone = body.indexOf("request.deleted === true");
  const build = body.indexOf("createRequestCard(request)");
  ok(tombstone >= 0 && build > tombstone, "before any card is created");
});

check("the dashboard listens for the deletion", () => {
  const handler = SOURCE.indexOf("request_deleted: (msg) =>");
  ok(handler >= 0, "the socket has a request_deleted handler");
  const body = SOURCE.slice(handler, SOURCE.indexOf("auth_ok:", handler));
  ok(
    body.includes("dropRequestCard(msg.data && msg.data.id)"),
    "it drops the card of the deleted request"
  );
  ok(body.includes("renderEmailCardsIfVisible()"), "and repaints the dashboard");
});

check("the list refresh takes missing cards off too", () => {
  const body = functionBody("loadBrokerRequests");
  ok(
    body.includes("dropRequestCard(id)"),
    "a request the server no longer lists loses its card"
  );
});

check("a card of yesterday's decision is refused, not shown", () => {
  const body = functionBody("upsertRequestCard");
  ok(
    body.includes("REQUEST_CARD_EXPIRED"),
    "the archive rule still decides what belongs on the dashboard"
  );
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exitCode = 1;
