"use strict";

// Node test for the reply-email retry queue (InsuranceServer/Mail/emailOutbox.js).
//
// The policy is already saved when a reply email is queued; the documents still
// have to reach the broker. A transient error is retried on a cycle of 1, 2, 4,
// 8, 16, 32, 60 minutes, then 1 minute again - but only for a fixed attempt
// budget (MAX_ATTEMPTS, 20 by default, about five hours). A reply that cannot
// be sent (a mailbox nobody re-authorized, an address that keeps refusing it)
// must not be tried forever, spending a 100-unit send call on every attempt. A
// job ends when the mail goes out, on a permanent error (the original email no
// longer exists), when the budget is spent or when a human cancels it - and a
// stopped job stays in the table so the missing files remain visible (Retry
// gives it a fresh budget).
//
// Run with:  node test/server/emailOutboxRetry.test.cjs   (or: npm test)

const fs = require("fs");
const vm = require("vm");
const { serverFile } = require("../serverPath.cjs");

const OUTBOX_JS = serverFile("Mail", "emailOutbox.js");

// --- fakes -------------------------------------------------------------------
const queries = [];
const notifications = [];
const statePushes = [];
const state = { due: [], row: null, rows: [], sendResult: null };

const db = {
  query: async (sql, params) => {
    const text = String(sql);
    queries.push({ sql: text, params: params || [] });
    if (/FROM email_outbox\s+WHERE Status = 'pending'/.test(text)) {
      return [state.due];
    }
    if (text.includes("FROM email_outbox WHERE id = ?")) {
      return [state.row ? [state.row] : []];
    }
    if (text.includes("WHERE Status IN")) {
      return [state.rows];
    }
    return [{ insertId: 7, affectedRows: 1 }];
  },
};

const sendCalls = [];
const STUBS = {
  "./mailStore.js": { isGmailReady: () => true },
  // The real guard (Mail/quota.js) has no dependencies; it is not the subject of
  // this test, so an account that is never cooling down is all that is needed.
  "./quota.js": { isBlocked: () => false, cooldownRemaining: () => 0 },
  "./SendReply.js": {
    sendReplyOnce: async (messageId) => {
      sendCalls.push(messageId);
      if (state.sendResult instanceof Error) throw state.sendResult;
      return { ok: true };
    },
    isRetryableError: (err) => Boolean(err && err.retryable),
  },
  "../Users/websocket.js": {
    notifyEmailSendFailed: (info) => notifications.push(info),
    notifyEmailReplyState: (info) => statePushes.push(info),
  },
};

const mod = { exports: {} };
const CTX = { console, module: mod, exports: mod.exports, Buffer, process, Date };
CTX.require = (id) => {
  if (!Object.prototype.hasOwnProperty.call(STUBS, id)) {
    throw new Error("unexpected require in emailOutbox.js: " + id);
  }
  return STUBS[id];
};
vm.createContext(CTX);
vm.runInContext(fs.readFileSync(OUTBOX_JS, "utf8"), CTX, {
  filename: "Mail/emailOutbox.js",
});

const outbox = mod.exports;
outbox.setDb(db);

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
function eq(actual, expected, msg) {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b)
    throw new Error((msg || "values differ") + ` (got ${a}, want ${b})`);
}
function ok(cond, msg) {
  if (!cond) throw new Error(msg || "expected truthy");
}
const MIN = 60 * 1000;
const reset = () => {
  queries.length = 0;
  notifications.length = 0;
  statePushes.length = 0;
  sendCalls.length = 0;
  state.due = [];
  state.row = null;
  state.rows = [];
  state.sendResult = null;
};
const transient = () =>
  Object.assign(new Error("Internal error"), { retryable: true });
const permanent = () =>
  Object.assign(new Error("Original email not found"), { retryable: false });
const lastUpdate = () =>
  queries.filter((q) => q.sql.startsWith("UPDATE email_outbox")).pop();

(async () => {
  console.log("reply email retry queue");

  await check("the delay cycles 1..60 minutes, then starts again at 1", () => {
    const minutes = [];
    for (let attempt = 1; attempt <= 9; attempt += 1) {
      minutes.push(Math.round(outbox.backoffFor(attempt) / MIN));
    }
    eq(minutes, [1, 2, 4, 8, 16, 32, 60, 1, 2]);
    eq(outbox.BACKOFF_STEPS.length, 7);
  });

  await check("the attempt budget is a finite, sensible number", () => {
    ok(
      Number.isInteger(outbox.MAX_ATTEMPTS) && outbox.MAX_ATTEMPTS > 1,
      "MAX_ATTEMPTS: " + outbox.MAX_ATTEMPTS
    );
    eq(outbox.MAX_ATTEMPTS, 20, "the default budget");
  });

  await check("a transient failure is rescheduled while the budget lasts", async () => {
    reset();
    state.due = [
      { id: 1, MessageId: "m-1", Attempts: 3, Attachments: "[]", BlancNumber: "123456" },
    ];
    state.sendResult = transient();
    await outbox.drain();
    const update = lastUpdate();
    ok(update, "the job was rescheduled");
    eq(update.params[0], 4, "attempt counter keeps growing");
    ok(!update.sql.includes("'failed'"), "it was not given up on");
    eq(notifications, [], "no give-up notification");
    eq(statePushes[statePushes.length - 1].status, "pending");
  });

  await check(
    "the attempt that spends the budget stops the retries for good",
    async () => {
      reset();
      const last = outbox.MAX_ATTEMPTS;
      state.due = [
        {
          id: 1,
          MessageId: "m-1",
          Attempts: last - 1,
          Attachments: "[]",
          BlancNumber: "123456",
        },
      ];
      state.sendResult = transient();
      await outbox.drain();
      const update = lastUpdate();
      ok(update.sql.includes("Status = 'failed'"), update.sql);
      ok(update.sql.includes("Attempts = ?"), "the count reached is kept");
      eq(update.params[0], last, "the attempt that spent the budget");
      ok(
        /retry limit reached after \d+ attempt\(s\)/.test(update.params[1]),
        update.params[1]
      );
      ok(
        String(update.params[1]).startsWith("Internal error"),
        "the real reason stays in front: " + update.params[1]
      );
      eq(notifications.length, 1, "the office is told once");
      eq(notifications[0].status, "failed");
      eq(notifications[0].attempts, last);
      const pushed = statePushes[statePushes.length - 1];
      eq(pushed.status, "failed", "the panel shows it stopped");
      eq(pushed.attempts, last);
    }
  );

  await check(
    "one attempt before the budget is still retried, not stopped",
    async () => {
      reset();
      state.due = [
        {
          id: 1,
          MessageId: "m-1",
          Attempts: outbox.MAX_ATTEMPTS - 2,
          Attachments: "[]",
        },
      ];
      state.sendResult = transient();
      await outbox.drain();
      ok(!lastUpdate().sql.includes("'failed'"), lastUpdate().sql);
      eq(notifications, [], "not given up on yet");
      eq(statePushes[statePushes.length - 1].status, "pending");
    }
  );

  await check("a permanent error stops the retries and stays visible", async () => {
    reset();
    state.due = [{ id: 2, MessageId: "m-2", Attempts: 3, Attachments: "[]" }];
    state.sendResult = permanent();
    await outbox.drain();
    const update = lastUpdate();
    ok(update.sql.includes("Status = 'failed'"), "the job is marked failed");
    eq(notifications.length, 1, "the office is told once");
    eq(notifications[0].status, "failed");
    eq(statePushes[statePushes.length - 1].status, "failed");
  });

  await check("a delivered reply is marked sent and broadcast", async () => {
    reset();
    state.due = [{ id: 3, MessageId: "m-3", Attempts: 0, Attachments: "[]" }];
    await outbox.drain();
    const update = lastUpdate();
    ok(update.sql.includes("Status = 'sent'"), update.sql);
    eq(statePushes[statePushes.length - 1].status, "sent");
    eq(sendCalls, ["m-3"]);
  });

  await check("cancelling stops the retries and keeps the row", async () => {
    reset();
    state.row = { id: 4, Status: "pending", MessageId: "m-4", BlancNumber: "654321" };
    const result = await outbox.cancel(4);
    eq(result.ok, true);
    const update = lastUpdate();
    ok(update.sql.includes("Status = 'cancelled'"), update.sql);
    eq(statePushes[statePushes.length - 1].status, "cancelled");
  });

  await check("a reply that already went out cannot be cancelled", async () => {
    reset();
    state.row = { id: 5, Status: "sent" };
    const result = await outbox.cancel(5);
    eq(result.ok, false);
    eq(result.reason, "sent");
    eq(queries.filter((q) => q.sql.startsWith("UPDATE")), []);
  });

  await check("a stopped job can be put back into the retry loop", async () => {
    reset();
    state.row = { id: 6, Status: "failed", MessageId: "m-6" };
    const result = await outbox.retryNow(6);
    eq(result.ok, true);
    const update = lastUpdate();
    ok(update.sql.includes("Status = 'pending'"), update.sql);
    ok(update.sql.includes("Attempts = 0"), "the backoff starts from 1 minute again");
    eq(statePushes[statePushes.length - 1].status, "pending");
  });

  await check("the list only exposes the public columns", async () => {
    reset();
    state.rows = [];
    await outbox.list(["pending", "failed"]);
    const select = queries.find((q) => q.sql.includes("WHERE Status IN"));
    ok(select, "a select was issued");
    ok(!/Attachments/i.test(select.sql), "attachments stay on the server");
    ok(!/BodyText/i.test(select.sql), "the body stays on the server");
    eq(select.params, ["pending", "failed"]);
  });

  await check("an unknown status is never sent to the database", async () => {
    reset();
    eq(await outbox.list(["pending; DROP TABLE insurance"]), []);
    eq(queries, []);
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
