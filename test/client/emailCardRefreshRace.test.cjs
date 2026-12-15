"use strict";

// Node test for the email cards' list/push race (renderer/WorkPage/WorkPage.js).
//
// Clicking a card claims it; returning to the dashboard releases it. The server
// announces the release with `email_released`, while the returning dashboard is
// asking `list_emails`. That answer is a snapshot of the server's pool taken
// when it was asked: while the email was still claimed it is NOT in it. If the
// release push arrives before that stale answer, reconcileEmailCards() used to
// drop the card the push had just restored - the card then stayed gone until
// the next relist (a relog).
//
// This runs the REAL block of WorkPage.js (push sequence, requestEmailList,
// handleEmailListAnswer, reconcileEmailCards) in a vm against tiny stubs.
//
// Run with:  node test/client/emailCardRefreshRace.test.cjs   (or: npm test)

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const SOURCE = fs
  .readFileSync(
    path.join(__dirname, "..", "..", "renderer", "WorkPage", "WorkPage.js"),
    "utf8"
  )
  .replace(/\r\n/g, "\n");

const START = SOURCE.indexOf(
  "// Keeping the email cards in step with the socket pushes"
);
const END = SOURCE.indexOf(
  "// Keep today's archive in step with the server.",
  START
);
if (START < 0 || END < 0 || END <= START) {
  throw new Error("WorkPage.js: the email card reconcile block was not found");
}
const BLOCK = SOURCE.slice(START, END);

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
    throw new Error(
      (label || "values differ") + ` (got ${actual}, expected ${expected})`
    );
  }
}

function makeEmail(messageId) {
  return {
    account: "Account1",
    messageId,
    threadId: `thread-${messageId}`,
    from: "Broker <b@x.com>",
    subject: "Policy",
    date: new Date().toUTCString(),
    body: "Hello",
    attachments: [],
  };
}

function loadPage() {
  const state = { sent: [], adds: [], renders: 0, refetches: 0, errors: [] };
  const ctx = {
    console,
    userRole: "2",
    reportError: (label, err) => state.errors.push({ label, err }),
    emailCards: new Map(),
    outboxEmailIds: () => new Set(),
    reconcileArchivedEmails: () => {},
    renderEmailCardsIfVisible: () => {
      state.renders += 1;
    },
    updateEmailCard: () => {},
    addEmailCard(email) {
      state.adds.push(email.messageId);
      let entry = ctx.emailCards.get(email.messageId);
      if (!entry) {
        entry = { key: email.messageId, emails: [], email, node: {} };
        ctx.emailCards.set(email.messageId, entry);
      }
      entry.emails.push(email);
      entry.email = email;
    },
    fetchUnreadEmails() {
      state.refetches += 1;
    },
    emailSocket: {
      isReady: () => true,
      send: (msg) => {
        state.sent.push(msg);
      },
    },
  };
  vm.createContext(ctx);
  vm.runInContext(
    BLOCK +
      "\n;globalThis.__api = { noteEmailCardPush, requestEmailList, dropEmailListRequest, handleEmailListAnswer, reconcileEmailCards, emailPushState };\n",
    ctx,
    { filename: "WorkPage.js (email push/list race)" }
  );
  return { ctx, state, api: ctx.__api };
}

console.log("Email cards vs list snapshots");

check("a released card is not removed by a list answer asked before the release", () => {
  const page = loadPage();
  const email = makeEmail("m1");
  // The returning dashboard asks for the list while the email is still claimed.
  page.api.requestEmailList();
  eq(page.state.sent.length, 1, "list requested");
  eq(page.state.sent[0].type, "list_emails", "list_emails frame");
  // The release lands before the (stale) answer: the push restores the card.
  page.api.noteEmailCardPush("m1", true);
  page.ctx.addEmailCard(email);
  // The answer was built while the email was still claimed: it does not list it.
  page.api.handleEmailListAnswer([], []);
  ok(page.ctx.emailCards.has("m1"), "the released card stays on the dashboard");
  eq(page.ctx.emailCards.get("m1").emails.length, 1, "its emails are intact");
});

check("the next fresh list still removes it when the server really no longer has it", () => {
  const page = loadPage();
  const email = makeEmail("m1");
  page.api.requestEmailList();
  page.api.noteEmailCardPush("m1", true);
  page.ctx.addEmailCard(email);
  page.api.handleEmailListAnswer([], []);
  ok(page.ctx.emailCards.has("m1"), "kept after the stale answer");
  // A list asked for AFTER the push is authoritative: the card is really gone.
  page.api.requestEmailList();
  page.api.handleEmailListAnswer([], []);
  eq(page.ctx.emailCards.has("m1"), false, "dropped by the fresh answer");
});

check("a stale answer cannot bring back an email a push just claimed", () => {
  const page = loadPage();
  const email = makeEmail("m2");
  page.api.requestEmailList();
  // Another worker's click claims the email while our list is on its way.
  page.api.noteEmailCardPush("m2", false);
  // The answer's snapshot still lists it (built before the claim).
  page.api.handleEmailListAnswer([email], []);
  eq(page.ctx.emailCards.has("m2"), false, "the stale card is not rebuilt");
  eq(page.state.adds.length, 0, "addEmailCard was not called for it");
});

check("a normal list answer still adds and drops cards as before", () => {
  const page = loadPage();
  const email = makeEmail("m3");
  page.api.requestEmailList();
  page.api.handleEmailListAnswer([email], []);
  ok(page.ctx.emailCards.has("m3"), "listed email added");
  // A later list without it (completed while we were away) removes it.
  page.api.requestEmailList();
  page.api.handleEmailListAnswer([], []);
  eq(page.ctx.emailCards.has("m3"), false, "unlisted email removed");
});

check("an ask while a list is on its way asks once more after it lands", () => {
  const page = loadPage();
  page.api.requestEmailList();
  page.api.requestEmailList();
  page.api.requestEmailList();
  eq(page.state.sent.length, 1, "only one list request is in flight");
  page.state.refetches = 0;
  page.api.handleEmailListAnswer([], []);
  eq(page.state.refetches, 1, "a fresh list was asked for again");
});

check("a dropped connection forgets the in-flight request", () => {
  const page = loadPage();
  page.api.requestEmailList();
  page.api.dropEmailListRequest();
  page.api.requestEmailList();
  eq(page.state.sent.length, 2, "the next ask goes out on the new connection");
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);

