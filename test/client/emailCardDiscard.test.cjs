"use strict";

// Node test for the X on an email card (renderer/WorkPage/WorkPage.js): a worker
// discards a card with it, and discarding HIDES the card - the server keeps the
// email (see InsuranceServer/Mail/mailStore.js `remove`) and the dashboard's
// search still finds it for the rest of the day.
//
// WorkPage.js touches the DOM the moment it is loaded, so - like
// hoverDeleteAction.test.cjs and insuranceEditorRefresh.test.cjs - this test cuts
// the one function it needs out of the REAL file and runs it in a vm with the
// helpers stubbed. If the function is moved or renamed the markers below stop
// matching and the test fails loudly instead of silently testing nothing.
//
// Run with:  node test/client/emailCardDiscard.test.cjs   (or: npm test)

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.join(__dirname, "..", "..");
const WORKPAGE_JS = path.join(ROOT, "renderer", "WorkPage", "WorkPage.js");
const src = fs.readFileSync(WORKPAGE_JS, "utf8");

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
    console.log("        " + (err && err.message ? err.message : err));
  }
}
function eq(actual, expected, label) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${label}: expected ${e}, got ${a}`);
}
function ok(cond, label) {
  if (!cond) throw new Error(label || "expected truthy");
}

// One function, from its first line to the first "}" at column 0.
function cutFunction(marker) {
  const start = src.indexOf(marker);
  if (start < 0) {
    console.error(`Could not locate ${marker} in WorkPage.js (moved?)`);
    process.exit(1);
  }
  const tail = src.slice(start);
  const closing = /\r?\n\}\r?\n/.exec(tail);
  if (!closing) {
    console.error("Could not find the end of " + marker);
    process.exit(1);
  }
  return tail.slice(0, closing.index + closing[0].length);
}

/**
 * The discard action in a vm, with the helpers it reaches for stubbed. Returns
 * the stub records so a check can look at what the click did.
 */
function makeDiscard({ ready = true, socket = true } = {}) {
  const sent = [];
  const queued = [];
  const removedCards = [];
  const toasts = [];
  const errors = [];
  let confirmAnswer = true;
  let ensureConnectedCalls = 0;

  const ctx = {
    console,
    localStorage: {},
    t: (key) => key,
    appConfirm: async () => confirmAnswer,
    emailSocket: socket
      ? {
          isReady: () => ready,
          send: (msg) => sent.push(msg),
          ensureConnected: () => {
            ensureConnectedCalls += 1;
          },
        }
      : null,
    queueDurableEmailWsAction: (action) => queued.push(action),
    reportError: (label, err) => errors.push(label),
    emailClearAnswered: () => {},
    emailClearWaitSince: () => {},
    removeEmailCard: (key) => removedCards.push(key),
    fetchUnreadEmails: () => {},
    toast: (text, kind) => toasts.push({ text, kind }),
  };
  vm.createContext(ctx);
  vm.runInContext(cutFunction("async function markEmailIrrelevant(entry) {"), ctx, {
    filename: "WorkPage.js#markEmailIrrelevant",
  });

  return {
    discard: (entry) => ctx.markEmailIrrelevant(entry),
    sent,
    queued,
    removedCards,
    toasts,
    errors,
    setConfirmAnswer: (value) => {
      confirmAnswer = value;
    },
    ensureConnectedCalls: () => ensureConnectedCalls,
  };
}

function cardEntry(...messageIds) {
  return {
    key: "thread:1",
    emails: messageIds.map((messageId) => ({ messageId })),
  };
}

(async () => {
  console.log("Discarding an email card with the X");

  await check("every card carries the X, wired to the discard action", () => {
    // The button itself (class + label) and its click handler, inside the card
    // the dashboard builds for every email.
    const cardStart = src.indexOf("function createEmailCard(");
    ok(cardStart >= 0, "createEmailCard is still there");
    const cardBody = src.slice(cardStart, src.indexOf("function addEmailCard("));
    ok(
      cardBody.includes('class: "email-card-x"'),
      "the card renders the X button"
    );
    ok(
      cardBody.includes('title: t("email.markIrrelevant")'),
      "with the discard tooltip"
    );
    ok(
      /xBtn\.addEventListener\("click",[\s\S]{0,200}markEmailIrrelevant\(entry\)/.test(
        cardBody
      ),
      "and its click discards the card"
    );
    // Nothing about the X depends on the role: a worker gets it too.
    ok(
      !/role/.test(cardBody.slice(cardBody.indexOf("email-card-x"), cardBody.indexOf("email-card-x") + 900)),
      "the X is not gated on a role"
    );
  });

  await check("cancelling the confirmation keeps the card", async () => {
    const h = makeDiscard();
    h.setConfirmAnswer(false);
    await h.discard(cardEntry("m1"));

    eq(h.sent.length, 0, "nothing was sent");
    eq(h.queued.length, 0, "nothing was queued");
    eq(h.removedCards.length, 0, "the card stayed on the dashboard");
    eq(h.toasts.length, 0, "and no toast claimed otherwise");
  });

  await check("discarding sends mark_irrelevant for the whole conversation", async () => {
    const h = makeDiscard();
    await h.discard(cardEntry("m1", "m2"));

    eq(
      h.sent,
      [
        { type: "mark_irrelevant", messageId: "m1" },
        { type: "mark_irrelevant", messageId: "m2" },
      ],
      "one dismissal per email of the thread (an older one must not come back"
    );
    eq(h.removedCards, ["thread:1"], "the card is taken off this dashboard");
    eq(h.toasts.length, 1, "the worker is told what happened");
    eq(h.toasts[0].kind, "success", "as a success");
    eq(h.errors.length, 0, "no error was reported");
  });

  await check("an offline worker's discard is queued, not lost", async () => {
    const h = makeDiscard({ ready: false });
    await h.discard(cardEntry("m1"));

    eq(h.sent.length, 0, "nothing was pushed on a dead socket");
    eq(
      h.queued,
      [{ type: "mark_irrelevant", messageId: "m1" }],
      "the dismissal waits for the next login"
    );
    eq(h.ensureConnectedCalls(), 1, "and the client tries to reconnect");
    eq(h.removedCards, ["thread:1"], "the card leaves the dashboard");
  });

  await check("without a socket the card is kept and the failure reported", async () => {
    const h = makeDiscard({ socket: false });
    await h.discard(cardEntry("m1"));

    eq(h.sent.length, 0, "nothing was sent");
    eq(h.queued.length, 0, "nothing was queued");
    eq(h.removedCards.length, 0, "the card stayed (the server never heard)");
    eq(h.errors.length, 1, "the failure is reported");
  });

  await check("an email with no message id is skipped", async () => {
    const h = makeDiscard();
    await h.discard({
      key: "thread:1",
      emails: [{ messageId: "" }, { messageId: "m2" }],
    });

    eq(
      h.sent,
      [{ type: "mark_irrelevant", messageId: "m2" }],
      "only the real message is dismissed"
    );
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
