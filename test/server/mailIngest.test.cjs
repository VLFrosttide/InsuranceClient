"use strict";

// Node test for ingesting one email into a card (InsuranceServer/Mail/ProcessEmail.js).
//
// The server keeps track of what it has seen: a message that becomes a card is
// marked READ in Gmail immediately, so `is:unread` never returns it again and the
// sweep only pays for mail it has never read. That is what makes the sweep cheap,
// and it also means an email we do NOT serve (not a broker, a cut-off broker) must
// not be touched at all - it is remembered instead.
//
// Run with:  node test/server/mailIngest.test.cjs   (or: npm test)

const fs = require("fs");
const vm = require("vm");
const { serverFile } = require("../serverPath.cjs");

const PROCESS_JS = serverFile("Mail", "ProcessEmail.js");
const QUOTA_JS = serverFile("Mail", "quota.js");
const BOUNCES_JS = serverFile("Mail", "bounces.js");
const quota = require(QUOTA_JS);
const bounces = require(BOUNCES_JS);


// --- fakes -------------------------------------------------------------------
const state = {
  show: true,
  fetchCalls: 0,
  modifyCalls: [],
  headerFrom: "",
  payload: null,
  bounces: [],
  attachmentCards: [],
};

const added = [];
const ignored = [];
const pushed = [];
const stored = new Set();
// How many attachments each email carried when mailStore.add() was called: the
// card is persisted from that moment (MySQL row, day's archive, JSON mirror), so
// they must already be on it.
const addedAttachmentCounts = [];

const store = {
  has: (account, id) => stored.has(id),
  // No card in this test is ever in a finished state: only the real store
  // keeps the completed/dismissed history (Mail/mailStore.js isFinished).
  isFinished: () => false,
  isIgnored: () => false,
  markIgnored: (account, id) => ignored.push(id),
  add: (email) => {
    addedAttachmentCounts.push(
      Array.isArray(email.attachments) ? email.attachments.length : 0
    );
    added.push(email);
    stored.add(email.messageId);
  },
  clearAnsweredForThread: () => {},
  touchReleased: () => {},
  markRead: async (account, id) => {
    state.modifyCalls.push({ account, id });
  },
};

const STUBS = {
  "node:path": require("path"),
  "./walkParts.js": {
    selectAttachments: () => [],
    messageAttachments: () => state.attachmentCards.slice(),
  },
  "./messageText.js": {
    headerValue: (headers, name) => {
      const found = (headers || []).find(
        (h) => String(h.name).toLowerCase() === String(name).toLowerCase()
      );
      return found ? found.value : "";
    },
    readMessageBody: () => ({ body: "Please issue the policy.", bag: {} }),
  },
  "../Users/websocket.js": { notifyUnreadEmail: (email) => pushed.push(email) },
  "./mailStore.js": store,
  "./quota.js": quota,
  "./brokerSenders.js": { shouldShowBrokerEmail: async () => state.show },
  // The delivery policy (preview / size limits) is tested in attachmentPreview
  // and attachmentDelivery: here every attachment goes out unchanged.
  "./attachmentDelivery.js": {
    prepareAttachmentForClient: async (buffer, opts = {}) => ({
      ok: true,
      tooLarge: false,
      compressed: false,
      size: buffer.length,
      originalSize: buffer.length,
      mimeType: (opts && opts.mimeType) || "",
      buffer,
      preview: null,
    }),
  },
  // A delivery failure report is handled before the broker gate (a reply that
  // bounced is not a card); the parser is the real one, the outbox is a fake.
  "./bounces.js": bounces,
  "./emailOutbox.js": {
    recordBounce: async () => {
      state.bounces.push("recorded");
      return { stopped: [], failed: null };
    },
    recordSent: async () => null,
  },
};

const mod = { exports: {} };
const CTX = { console, module: mod, exports: mod.exports, Buffer, process, Date };
CTX.require = (id) => {
  if (!Object.prototype.hasOwnProperty.call(STUBS, id)) {
    throw new Error("unexpected require in ProcessEmail.js: " + id);
  }
  return STUBS[id];
};
vm.createContext(CTX);
vm.runInContext(fs.readFileSync(PROCESS_JS, "utf8"), CTX, {
  filename: "Mail/ProcessEmail.js",
});
const { ProcessEmail } = mod.exports;

function fakeGmail() {
  return {
    users: {
      messages: {
        get: async () => {
          state.fetchCalls += 1;
          return {
            data: {
              threadId: "thread-1",
              snippet: "",
              payload: state.payload || {
                mimeType: "text/plain",
                headers: [{ name: "From", value: state.headerFrom }],
              },
            },
          };
        },
      },
    },
  };
}

// --- tiny assert helpers -----------------------------------------------------
let passed = 0;
let failed = 0;
async function check(name, fn) {
  try {
    await fn();
    passed++;
    console.log("  PASS  " + name);
  } catch (err) {
    failed++;
    console.log("  FAIL  " + name + "  -> " + err.message);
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

function reset() {
  state.show = true;
  state.fetchCalls = 0;
  state.modifyCalls = [];
  state.headerFrom = "Broker <broker@example.com>";
  state.payload = null;
  state.bounces.length = 0;
  state.attachmentCards = [];
  added.length = 0;
  addedAttachmentCounts.length = 0;
  ignored.length = 0;
  pushed.length = 0;
  stored.clear();
  quota.reset();
}

// Gmail's own delivery report, as the API returns it.
function bouncePayload() {
  const deliveryStatus = [
    "Reporting-MTA: dns; googlemail.com",
    "",
    "Final-Recipient: rfc822; yesilsigorta@borderinsurance.net",
    "Action: failed",
    "Status: 5.1.1",
    "Diagnostic-Code: smtp; 550 5.1.1 The email account that you tried to",
    " reach does not exist",
  ].join("\r\n");
  return {
    mimeType: "multipart/report",
    headers: [
      {
        name: "From",
        value: "Mail Delivery Subsystem <mailer-daemon@googlemail.com>",
      },
      { name: "Subject", value: "Delivery Status Notification (Failure)" },
      {
        name: "Content-Type",
        value: 'multipart/report; report-type=delivery-status',
      },
    ],
    parts: [
      {
        mimeType: "text/plain",
        body: { data: Buffer.from("Адресът не е намерен", "utf8").toString("base64url") },
      },
      {
        mimeType: "message/delivery-status",
        body: { data: Buffer.from(deliveryStatus, "utf8").toString("base64url") },
      },
    ],
  };
}


(async () => {
  console.log("ingesting one email into a card");

  await check("a stored card marks its Gmail message read at once", async () => {
    reset();
    const email = await ProcessEmail(fakeGmail(), "m1", "Account3");

    eq(state.fetchCalls, 1, "one full read");
    eq(added.map((e) => e.messageId), ["m1"], "stored");
    eq(pushed.map((e) => e.messageId), ["m1"], "broadcast to the clients");
    eq(
      state.modifyCalls,
      [{ account: "Account3", id: "m1" }],
      "and marked read, so is:unread never returns it"
    );
    eq(ignored, [], "not ignored");
    eq(email.messageId, "m1", "returned the stored card");
  });

  await check("a card's attachments are on it before it is stored", async () => {
    reset();
    state.attachmentCards = [
      {
        id: "att-m1-0",
        filename: "policy.pdf",
        mimeType: "application/pdf",
        size: 1234,
      },
    ];
    const email = await ProcessEmail(fakeGmail(), "m1", "Account3");

    // mailStore.add() persists the card (MySQL row + archive) from the object
    // as it is at that moment: an attachment list filled afterwards left the
    // stored card empty, so a restart lost its files.
    eq(addedAttachmentCounts, [1], "stored with the attachments");
    eq(
      email.attachments.map((a) => a.id),
      ["att-m1-0"],
      "returned with the attachments"
    );
    eq(
      pushed[0].attachments.map((a) => a.id),
      ["att-m1-0"],
      "broadcast with the attachments"
    );
  });

  await check("a message that is already a card costs no Gmail call", async () => {
    // Same reset, but the first ingest already put m1 in the store.
    reset();
    await ProcessEmail(fakeGmail(), "m1", "Account3");
    const before = state.fetchCalls;
    const result = await ProcessEmail(fakeGmail(), "m1", "Account3");
    eq(result, null, "nothing new");
    eq(state.fetchCalls, before, "no second read");
    eq(added.length, 1, "stored once");
    eq(state.modifyCalls.length, 1, "and marked read once");
  });

  await check("an email we do not serve is left alone and remembered", async () => {
    reset();
    state.show = false; // e.g. a newsletter, or a broker that is cut off
    const result = await ProcessEmail(fakeGmail(), "news-1", "Account3");

    eq(result, null, "no card");
    eq(added, [], "nothing stored");
    eq(pushed, [], "nothing broadcast");
    eq(state.modifyCalls, [], "the office's mail is not marked read");
    eq(ignored, ["news-1"], "remembered, so the next sweep skips it");
  });

  await check("a failed read-mark does not lose the card", async () => {
    reset();
    const gmail = fakeGmail();
    store.markRead = async () => {
      throw Object.assign(new Error("boom"), { code: 500 });
    };
    try {
      const email = await ProcessEmail(gmail, "m2", "Account3");
      ok(email, "the card is still returned");
      eq(added.map((e) => e.messageId), ["m2"], "and stored");
      eq(pushed.map((e) => e.messageId), ["m2"], "and broadcast");
    } finally {
      store.markRead = async (account, id) => {
        state.modifyCalls.push({ account, id });
      };
    }
  });

  await check("a bounced reply is recorded, never a card", async () => {
    reset();
    state.payload = bouncePayload();
    const email = await ProcessEmail(fakeGmail(), "bounce-1", "Account3");

    eq(email, null, "no card");
    eq(added, [], "nothing stored");
    eq(pushed, [], "nothing broadcast to the dashboards");
    eq(state.bounces, ["recorded"], "the reply queue was told");
    eq(ignored, ["bounce-1"], "remembered, so the sweep stops re-reading it");
    eq(
      state.modifyCalls,
      [{ account: "Account3", id: "bounce-1" }],
      "and marked read, so the conversation stops looking unread"
    );
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});

