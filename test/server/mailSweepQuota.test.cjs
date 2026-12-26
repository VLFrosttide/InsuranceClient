"use strict";

// Node test for the unread sweep (InsuranceServer/Mail/Mail.js): the poll that
// turns unread Gmail messages into cards must stay inside one mailbox's minute.
//
// Every unread message of an inbox comes back on every poll, and a full read is
// 10 of the mailbox's 6,000 units a minute. A message that will never be a card
// (not a broker, a cut-off broker, a broker over its balance) stays unread
// forever, so the sweep used to re-read the whole backlog every 45 seconds and
// kept Account3 permanently over Google's limit - which is why conversations,
// attachments and the broker's reply all failed with "Quota exceeded".
//
// Run with:  node test/server/mailSweepQuota.test.cjs   (or: npm test)

const fs = require("fs");
const vm = require("vm");
const { serverFile } = require("../serverPath.cjs");

const MAIL_JS = serverFile("Mail", "Mail.js");
const QUOTA_JS = serverFile("Mail", "quota.js");
const quota = require(QUOTA_JS);

// Pacing is read once, when Mail.js loads.
process.env.GMAIL_MAX_NEW_PER_SWEEP = "2";

// Gmail's `after:` counts from delivery while a skip starts on the first fetch,
// so the sweep looks back the whole skip memory PLUS this retry headroom
// (see retryWindowMs in Mail/Mail.js, and Test/mailBrokerRetry.test.cjs in the
// server repo, which locks the same numbers).
const HEADROOM_MS = 60 * 60 * 1000;

// --- fakes -------------------------------------------------------------------
const state = {
  unread: [], // ids `messages.list` returns
  listCalls: 0,
  queries: [], // the `q` of every list call
  reads: [], // ids the sweep asked ProcessEmail to read
  failOn: null,
  failWith: null,
};

const stored = new Set(); // messages already on the dashboard
const ignored = new Set(); // messages known never to become a card
const store = {
  has: (account, id) => stored.has(id),
  // No card in this test is ever in a finished state (see Mail/mailStore.js).
  isFinished: () => false,
  isIgnored: (account, id) => ignored.has(id),
  markIgnored: (account, id) => ignored.add(id),
  // The sweep keeps its window at least as wide as this (Mail/mailStore.js), so
  // a message it decided against is still in scope when the decision expires.
  ignoredTtlMs: () => {
    const value = Number(process.env.GMAIL_IGNORED_TTL_MS);
    return Number.isFinite(value) && value > 0 ? value : 24 * 60 * 60 * 1000;
  },
  listByAccount: () => [],
  evict: () => {},
  remove: () => {},
  markUnread: async () => {},
};

const gmailQuotaError = () =>
  Object.assign(
    new Error(
      "Quota exceeded for quota metric 'Total Query Cost' and limit " +
        "'Units per minute per user' of service 'gmail.googleapis.com'."
    ),
    { code: 403 }
  );

const STUBS = {
  "node:path": require("path"),
  googleapis: { google: { auth: { OAuth2: function OAuth2() {} } } },
  "./ProcessEmail.js": {
    ProcessEmail: async (gmail, messageId) => {
      state.reads.push(messageId);
      if (state.failOn === messageId) throw state.failWith;
      return { messageId };
    },
  },
  "./secrets.js": {
    loadCredentials: () => ({}),
    accountSuffix: () => "",
    hasCredentials: () => true,
    clearTokens: () => {},
    loadTokens: () => null,
    parseExpiryDate: () => null,
  },
  "./Authorize.js": async () => {},
  "./mailStore.js": store,
  "./quota.js": quota,
  "./renewalReminder.js": { startWeeklyRefreshReminder: () => {} },
  "../Users/websocket.js": { notifyEmailRead: () => {} },
  "./brokerSenders.js": { shouldShowBrokerEmail: async () => true },
};

const mod = { exports: {} };
const CTX = {
  console,
  module: mod,
  exports: mod.exports,
  Buffer,
  process,
  Date,
  Promise,
  setInterval: () => 0,
};
CTX.require = (id) => {
  if (!Object.prototype.hasOwnProperty.call(STUBS, id)) {
    throw new Error("unexpected require in Mail.js: " + id);
  }
  return STUBS[id];
};
vm.createContext(CTX);
vm.runInContext(fs.readFileSync(MAIL_JS, "utf8"), CTX, {
  filename: "Mail/Mail.js",
});
const mail = mod.exports;

function fakeGmail() {
  return {
    users: {
      messages: {
        list: async (options) => {
          state.listCalls += 1;
          state.queries.push((options && options.q) || "");
          return { data: { messages: state.unread.map((id) => ({ id })) } };
        },
      },
    },
  };
}

// The `after:` bound of a list query, in epoch milliseconds.
function afterOf(query) {
  const match = /after:(\d+)/.exec(String(query));
  return match ? Number(match[1]) * 1000 : null;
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

function reset(unread) {
  state.unread = unread || [];
  state.listCalls = 0;
  state.queries = [];
  state.reads = [];
  state.failOn = null;
  state.failWith = null;
  stored.clear();
  ignored.clear();
  quota.reset();
}

const withBudget = async (units, fn) => {
  const before = process.env.GMAIL_UNITS_PER_MINUTE;
  process.env.GMAIL_UNITS_PER_MINUTE = String(units);
  try {
    await fn();
  } finally {
    if (before === undefined) delete process.env.GMAIL_UNITS_PER_MINUTE;
    else process.env.GMAIL_UNITS_PER_MINUTE = before;
  }
};

(async () => {
  console.log("unread sweep within the mailbox quota");

  await check("new mail is read, but only up to the per-sweep cap", async () => {
    reset(["m1", "m2", "m3", "m4", "m5"]);
    await mail.processUnreadMessages(fakeGmail(), "Account3");
    eq(state.reads, ["m1", "m2"], "two reads (GMAIL_MAX_NEW_PER_SWEEP)");
    eq(state.listCalls, 1, "one list call");
  });

  await check("a message already on the dashboard is not read again", async () => {
    reset(["m1", "m2", "m3"]);
    stored.add("m1");
    await mail.processUnreadMessages(fakeGmail(), "Account3");
    eq(state.reads, ["m2", "m3"], "the stored one is skipped");
  });

  await check("a message that can never be a card costs nothing", async () => {
    reset(["newsletter-1", "newsletter-2", "m3"]);
    // What ProcessEmail concluded about them on an earlier sweep.
    ignored.add("newsletter-1");
    ignored.add("newsletter-2");
    await mail.processUnreadMessages(fakeGmail(), "Account3");
    eq(state.reads, ["m3"], "only the unknown message is read");
  });

  await check("one quota error stops the whole sweep", async () => {
    reset(["m1", "m2", "m3", "m4", "m5"]);
    state.failOn = "m2";
    state.failWith = gmailQuotaError();
    await mail.processUnreadMessages(fakeGmail(), "Account3");
    eq(state.reads, ["m1", "m2"], "the sweep stopped at the failure");
    eq(quota.isBlocked("Account3"), true, "the mailbox is left alone");

    // The next poll must not spend a single call on a cooling mailbox.
    state.listCalls = 0;
    state.reads = [];
    await mail.processUnreadMessages(fakeGmail(), "Account3");
    eq(state.listCalls, 0, "no list call while cooling down");
    eq(state.reads, [], "no reads while cooling down");
  });

  await check("the sweep stops when the mailbox's minute is spent", async () => {
    reset(["m1", "m2", "m3", "m4", "m5"]);
    // list (5) + 1 read (10) = 15, so the second read is already over a
    // 15-unit minute - before the per-sweep cap is reached.
    await withBudget(15, async () => {
      await mail.processUnreadMessages(fakeGmail(), "Account3");
    });
    eq(state.reads, ["m1"], "only the read that fits");
    eq(quota.snapshot("Account3").used, 15, "the minute was respected");
  });

  await check("a permanent failure of one message does not stop the rest", async () => {
    reset(["m1", "m2", "m3"]);
    state.failOn = "m1";
    state.failWith = new Error("malformed message");
    await mail.processUnreadMessages(fakeGmail(), "Account3");
    eq(state.reads, ["m1", "m2"], "the sweep carried on (and honoured the cap)");
    eq(quota.isBlocked("Account3"), false, "a broken message is not a quota error");
  });

  await check("the poll looks back as far as a skip is remembered, not an hour", async () => {
    reset(["m1"]);
    await mail.processUnreadMessages(fakeGmail(), "Account3");
    eq(state.listCalls, 1, "one list call");
    const query = state.queries[0];
    ok(/^is:unread after:\d+$/.test(query), "query is bounded: " + query);
    const since = afterOf(query);
    const dayAgo = Date.now() - 24 * 60 * 60 * 1000;
    ok(
      Math.abs(since - dayAgo) < 5000,
      `a day back, so a message that could not become a card stays in scope (got ${new Date(
        since
      ).toISOString()})`
    );
    eq(state.reads, ["m1"], "the mail inside the window is still read");
  });

  await check("mail older than an hour is still looked at (no restart needed)", async () => {
    reset(["old-1"]);
    await mail.processUnreadMessages(fakeGmail(), "Account3");
    const since = afterOf(state.queries[0]);
    const ninetyMinutesAgo = Date.now() - 90 * 60 * 1000;
    ok(
      since <= ninetyMinutesAgo,
      `the window covers 90 minutes ago (got ${new Date(since).toISOString()})`
    );
    eq(state.reads, ["old-1"], "so a stranded email becomes a card on its own");
  });

  await check("the window is never shorter than the skip memory", async () => {
    const before = process.env.GMAIL_IGNORED_TTL_MS;
    process.env.GMAIL_IGNORED_TTL_MS = String(48 * 60 * 60 * 1000);
    try {
      reset(["m1"]);
      await mail.processUnreadMessages(fakeGmail(), "Account3");
      const since = afterOf(state.queries[0]);
      const twoDaysAgo = Date.now() - 48 * 60 * 60 * 1000;
      ok(
        Math.abs(since - twoDaysAgo) < 5000,
        `a two-day skip memory widens the window (got ${new Date(
          since
        ).toISOString()})`
      );
    } finally {
      if (before === undefined) delete process.env.GMAIL_IGNORED_TTL_MS;
      else process.env.GMAIL_IGNORED_TTL_MS = before;
    }
  });

  await check("a short skip memory does not shrink the window below a day", async () => {
    const before = process.env.GMAIL_IGNORED_TTL_MS;
    process.env.GMAIL_IGNORED_TTL_MS = String(5 * 60 * 1000);
    try {
      reset(["m1"]);
      await mail.processUnreadMessages(fakeGmail(), "Account3");
      const since = afterOf(state.queries[0]);
      const dayAgo = Date.now() - 24 * 60 * 60 * 1000;
      ok(
        Math.abs(since - dayAgo) < 5000,
        `still a day back (got ${new Date(since).toISOString()})`
      );
    } finally {
      if (before === undefined) delete process.env.GMAIL_IGNORED_TTL_MS;
      else process.env.GMAIL_IGNORED_TTL_MS = before;
    }
  });

  await check("the first sweep after a start looks a day back", async () => {
    reset(["m1"]);
    await mail.processUnreadMessages(fakeGmail(), "Account3", {
      windowMs: 24 * 60 * 60 * 1000,
    });
    const since = afterOf(state.queries[0]);
    const dayAgo = Date.now() - 24 * 60 * 60 * 1000;
    ok(Math.abs(since - dayAgo) < 5000, "a day back (catch-up after downtime)");
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});

