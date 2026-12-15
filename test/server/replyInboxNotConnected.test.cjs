"use strict";

// Node test for replying from an inbox this process has no Gmail client for
// (InsuranceServer/Mail/SendReply.js).
//
// The production error this covers:
//
//   Reply email failed to send: No Gmail client for account "Account3"
//
// A mail card restored from MySQL already carries its Account label, so the
// reply used to run against an empty client registry while the inboxes were
// still authorizing (restart race) - and a missing client was treated as a
// PERMANENT failure, so the reply with the policy files was never queued and
// simply lost. Now the reply waits for the inboxes to finish authorizing, and a
// still-missing inbox is a retryable failure: the reply goes into
// email_outbox and sends as soon as the inbox is connected again. The error
// names the inboxes that ARE connected, which is what points an admin at the
// missing one.
//
// Run with:  node test/server/replyInboxNotConnected.test.cjs   (or: npm test)

const fs = require("fs");
const vm = require("vm");
const { serverFile } = require("../serverPath.cjs");

const SEND_REPLY_JS = serverFile("Mail", "SendReply.js");

// --- fakes -------------------------------------------------------------------
const storeState = {
  ready: false,
  waitCalls: 0,
  // What a finishing startup does: register the inboxes that authorized.
  onWait: () => {},
  emails: new Map(), // messageId -> email record
  clients: new Map(), // account label -> Gmail API client
};

function fakeGmail() {
  const sent = [];
  return {
    sent,
    users: {
      messages: {
        send: async (req) => {
          sent.push(req);
          return { data: { id: "sent-1" } };
        },
        get: async () => {
          throw Object.assign(new Error("Requested entity was not found."), {
            code: 404,
          });
        },
      },
    },
  };
}

const mailStore = {
  isGmailReady: () => storeState.ready,
  waitForGmail: async () => {
    storeState.waitCalls += 1;
    storeState.onWait();
    storeState.ready = true;
    return true;
  },
  get: (messageId) => storeState.emails.get(messageId) || null,
  getGmail: (account) => storeState.clients.get(account) || null,
  listGmail: () => Array.from(storeState.clients.entries()),
};

const quota = {
  COSTS: { send: 100 },
  isQuotaError: () => false,
  take: () => ({ ok: true }),
  makeQuotaError: (account, retryInMs, what) =>
    Object.assign(new Error(`${account}: ${what}`), { quota: true, retryInMs }),
  noteSuccess: () => {},
  noteQuotaError: () => false,
};

const enqueued = [];
const failures = [];
const outbox = {
  enqueue: async (job) => {
    enqueued.push(job);
    return true;
  },
  notifyFailure: (info) => failures.push(info),
  recordSent: async () => {},
};

const STUBS = {
  "./mailStore.js": mailStore,
  "./quota.js": quota,
  "./emailOutbox.js": outbox,
};

const mod = { exports: {} };
const CTX = {
  console,
  module: mod,
  exports: mod.exports,
  Buffer,
  Date,
  Math,
  Promise,
  setTimeout,
  clearTimeout,
  // One in-process attempt: the retry delay is not the subject of this test.
  process: { env: { EMAIL_SEND_ATTEMPTS: "1", MAIL_READY_TIMEOUT_MS: "10" } },
};
CTX.require = (id) => {
  if (!Object.prototype.hasOwnProperty.call(STUBS, id)) {
    throw new Error("unexpected require in SendReply.js: " + id);
  }
  return STUBS[id];
};
vm.createContext(CTX);
vm.runInContext(fs.readFileSync(SEND_REPLY_JS, "utf8"), CTX, {
  filename: "Mail/SendReply.js",
});

const reply = mod.exports;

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

const ATTACHMENTS = [
  { filename: "policy.pdf", mimeType: "application/pdf", base64: "aGVsbG8=" },
];

// The card the server restored from MySQL: it already knows its inbox.
function restoredCard(account = "Account3") {
  return {
    account,
    messageId: "msg-1",
    threadId: "thr-1",
    messageIdHeader: "<abc@mail.gmail.com>",
    from: "Broker <broker@example.com>",
    subject: "59 AOY 998",
  };
}

function reset({ ready = false, accounts = [], onWait = () => {} } = {}) {
  storeState.ready = ready;
  storeState.waitCalls = 0;
  storeState.onWait = onWait;
  storeState.emails.clear();
  storeState.clients.clear();
  for (const account of accounts) {
    storeState.clients.set(account, fakeGmail());
  }
  storeState.emails.set("msg-1", restoredCard());
  enqueued.length = 0;
  failures.length = 0;
}

(async () => {
  console.log("reply from an inbox without a Gmail client");

  await check(
    "a restored card waits for its inbox instead of failing mid-startup",
    async () => {
      const gmail = fakeGmail();
      // Startup not finished: the card is in the store, but no client yet.
      reset({
        ready: false,
        accounts: ["Account1"],
        onWait: () => storeState.clients.set("Account3", gmail),
      });

      const sent = await reply.sendReplyOnce("msg-1", ATTACHMENTS, "hello");

      eq(storeState.waitCalls, 1, "waited for the inboxes");
      eq(sent.data.id, "sent-1", "the reply went out");
      eq(gmail.sent.length, 1, "sent through Account3's client");
    }
  );

  await check(
    "an inbox that never authorized fails with the connected inboxes named",
    async () => {
      // Startup finished with Account3 skipped: only Account1 and Account2
      // have clients, and the card's inbox is Account3.
      reset({ ready: true, accounts: ["Account1", "Account2"] });

      let err = null;
      try {
        await reply.sendReplyOnce("msg-1", ATTACHMENTS, "hello");
      } catch (e) {
        err = e;
      }
      ok(err, "the send failed");
      eq(
        err.message,
        'No Gmail client for account "Account3" (connected inboxes: Account1, Account2)',
        "the message points at the missing inbox"
      );
      eq(storeState.waitCalls, 0, "no waiting: startup is over");
    }
  );

  await check("no inbox connected at all still says so", async () => {
    reset({ ready: true, accounts: [] });

    let err = null;
    try {
      await reply.sendReplyOnce("msg-1", ATTACHMENTS, "hello");
    } catch (e) {
      err = e;
    }
    ok(err, "the send failed");
    eq(
      err.message,
      'No Gmail client for account "Account3" (no Gmail inbox is connected)',
      "the message says nothing is connected"
    );
  });

  await check(
    "a missing inbox is retryable; a missing original email is not",
    async () => {
      reset({ ready: true, accounts: ["Account1"] });

      let missingInbox = null;
      try {
        await reply.sendReplyOnce("msg-1", ATTACHMENTS);
      } catch (e) {
        missingInbox = e;
      }
      ok(missingInbox, "the send failed");
      eq(reply.isRetryableError(missingInbox), true, "queued, not dropped");

      const gone = new Error(
        "Original email not found (msg-9) in the mail store or any connected Gmail inbox"
      );
      eq(reply.isRetryableError(gone), false, "a gone email is permanent");
    }
  );

  await check(
    "the reply is queued in email_outbox instead of being lost",
    async () => {
      reset({ ready: true, accounts: ["Account1", "Account2"] });

      let err = null;
      try {
        await reply.sendReply("msg-1", ATTACHMENTS, "", {
          author: "ivan",
          blancNumber: "149990",
        });
      } catch (e) {
        err = e;
      }
      ok(err, "sendReply reports the failure");
      ok(
        /^Reply email failed to send and was queued for retry: /.test(err.message),
        "the worker is told it was queued: " + err.message
      );
      ok(
        err.message.includes('No Gmail client for account "Account3"'),
        "the reason travels with it: " + err.message
      );
      eq(enqueued.length, 1, "one job queued");
      eq(enqueued[0].account, "Account3", "queued for the card's inbox");
      eq(enqueued[0].blancNumber, "149990", "the policy travels with it");
      eq(failures.length, 1, "the office is notified");
      eq(failures[0].status, "queued", "and told it is waiting, not dead");
    }
  );

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});

