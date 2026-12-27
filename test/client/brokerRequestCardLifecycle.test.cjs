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

// ---------------------------------------------------------------------------
// A card the broker writes on, and a card the office has just answered
// ---------------------------------------------------------------------------

const CSS = fs
  .readFileSync(path.join(ROOT, "renderer", "WorkPage", "WorkPage.css"), "utf8")
  .replace(/\r\n/g, "\n");

check("an unread broker message is on the card", () => {
  const body = functionBody("createRequestCard");
  ok(body.includes("card.dataset.requestId = String(request.id)"), "the card carries its id");
  ok(body.includes("requestUnreadForOffice(request)"), "the unread rule is asked");
  ok(
    /let badgeText = t\("requests\.cardChip"\)/.test(body),
    "a request that has just arrived keeps its plain chip"
  );
  ok(body.includes("requests.unreadBrokerMessage"), "the badge says a message arrived");
  // The card is an email card: one badge and the request's own violet mark, no
  // second note box and no separate "awaiting approval" pill.
  ok(body.includes('class: "email-card-badge"'), "one badge");
  ok(!body.includes("request-card-note"), "no note box of its own");
  ok(!body.includes("request-status"), "no awaiting-approval pill");
  ok(
    body.includes("requestHasBrokerReply(request)"),
    "a broker's follow-up is asked about"
  );
  ok(
    /if \(!decided && requestHasBrokerReply\(request\)\)[\s\S]{0,120}classList\.add\("email-card-reply"\)/.test(
      body
    ),
    "only a broker's follow-up adds the amber reply edge, next to the violet mark"
  );
  ok(
    /\.email-card\.email-card-request\.email-card-reply \.email-card-badge \{[\s\S]{0,160}rgba\(210, 153, 34/.test(
      CSS
    ),
    "and its badge turns amber with the reply"
  );
  ok(
    /\.email-card\.email-card-request-express \{[\s\S]{0,200}rgba\(163, 113, 247/.test(CSS),
    "the stylesheet marks an express request violet"
  );
  ok(
    /\.email-card\.email-card-request-express \.email-card-badge \{[\s\S]{0,200}rgba\(163, 113, 247/.test(
      CSS
    ),
    "and its badge is violet too"
  );
  ok(
    !/\.email-card\.email-card-request\s*\{[\s\S]{0,200}rgba\(163, 113, 247/.test(CSS),
    "a standard request has no violet rule of its own"
  );
  ok(!/request-card-note/.test(CSS), "and no note styles left behind");
});

check("only an express request wears the violet mark", () => {
  const body = functionBody("createRequestCard");
  // Both the broker API and the BrokerClient write the same `Mode:` line, so
  // the card reads it back from the body for either source.
  ok(
    body.includes("const requestMode = parseBrokerInfo(request.body).mode;"),
    "the card reads the mode from the request body"
  );
  ok(
    /const express = requestMode === "express";[\s\S]{0,200}\? "email-card email-card-request email-card-request-express"[\s\S]{0,80}: "email-card email-card-request",/.test(
      body
    ),
    "only an express card gets the violet class; a standard one is a plain email card"
  );
  ok(
    body.includes('class: "email-card-badge"'),
    "both keep the one email card badge"
  );
});

check("a new message never animates the card", () => {
  const body = functionBody("upsertRequestCard");
  ok(
    !body.includes("markRequestCardAnswered"),
    "the card is simply rebuilt - no arrival animation is played"
  );
  ok(
    !SOURCE.includes("markRequestCardAnswered"),
    "the animation helper is gone from the page"
  );
  ok(!/request-card-answer/.test(CSS), "the keyframes are gone from the stylesheet");
  ok(!/email-card-request-answered/.test(CSS), "and nothing refers to them any more");
  ok(
    !/email-card-request-unread/.test(CSS),
    "the violet unread ring is gone as well: the email colours say it now"
  );
});

check("a claimed request is not work", () => {
  const body = functionBody("createRequestCard");
  ok(body.includes("requestClaimSide(request)"), "the lease is asked");
  ok(body.includes("openBtn.disabled = true"), "the card cannot be opened");
  ok(body.includes("requests.brokerEditing"), "a broker's edit is named");
  ok(body.includes("requests.claimed"), "so is an employee's claim");
  ok(
    body.includes('"email-card-low-priority", "email-card-request-claimed"'),
    "it is parked like a low-priority card"
  );
  ok(
    /\.email-card\.email-card-request-claimed \{/.test(CSS),
    "the stylesheet dims it"
  );
  const decline = body.slice(body.indexOf("Declining, right on the card"));
  ok(
    /if \(request\.status === "pending" && !claimSide\)/.test(decline),
    "and it cannot be declined while somebody works on it"
  );
});

check("opening a pending request takes its lease first", () => {
  const body = functionBody("openRequestInForm");
  ok(
    body.includes("api(`/requests/${full.id}/claim`"),
    "the office claims it before the form opens"
  );
  ok(body.includes('method: "POST"'), "as a POST");
  ok(body.includes("requestClaimedByBroker(full)"), "a broker's edit stops it at once");
  ok(body.includes("requests.alreadyClaimed"), "and a second employee is told");
});

check("opening a request clears its unread look at once", () => {
  const form = functionBody("openRequestInForm");
  ok(form.includes("markRequestCardSeen(full.id, full)"), "the form marks the card read");
  const panel = functionBody("openRequestPanel");
  ok(panel.includes("markRequestCardSeen(full.id, full)"), "so does the read-only panel");
  const mark = functionBody("markRequestCardSeen");
  ok(mark.includes("seenByOfficeAt"), "the unread mark is what is cleared");
  ok(mark.includes("requestUnreadForOffice(current)"), "a card already read is left alone");
  ok(mark.includes("upsertRequestCard(entry.request)"), "and the card is rebuilt");
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exitCode = 1;
