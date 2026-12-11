"use strict";

// Node test for delivery failure reports ("bounces") in InsuranceServer.
//
// `messages.send` answering 200 means only "Gmail took it": the recipient's
// server decides later, and its refusal comes back as a separate message from
// mailer-daemon, inside the conversation it belongs to. Until this was handled,
// the office was told the reply went out (the outbox row was deleted on the 200),
// the report was read as "unknown sender" and dropped with one console line, and
// the same reply kept being retried into a dead address - 7 bounces, 700 quota
// units and 7 unread messages in the card's Gmail thread for one policy.
//
// Mail/bounces.js recognises the report; Mail/emailOutbox.js -> recordBounce
// parks the reply that "went out" as failed, stops the retries for that address
// and notifies the dashboards through the existing email_send_failed push.
//
// Run with:  node test/server/mailBounce.test.cjs   (or: npm test)

const fs = require("fs");
const vm = require("vm");
const { serverFile } = require("../serverPath.cjs");

const BOUNCES_JS = serverFile("Mail", "bounces.js");
const OUTBOX_JS = serverFile("Mail", "emailOutbox.js");

const bounces = require(BOUNCES_JS);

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

// --- payloads ----------------------------------------------------------------
function encode(text) {
  return Buffer.from(text, "utf8").toString("base64url");
}

// Gmail's own NDR, as the API returns it.
function bouncePayload(status = "5.1.1", action = "failed", extra = {}) {
  const deliveryStatus = [
    "Reporting-MTA: dns; googlemail.com",
    "",
    "Final-Recipient: rfc822; yesilsigorta@borderinsurance.net",
    `Action: ${action}`,
    `Status: ${status}`,
    "Diagnostic-Code: smtp; 550 5.1.1 The email account that you tried to",
    " reach does not exist. Please try double-checking the recipient's",
  ].join("\r\n");
  const headers = [
    {
      name: "From",
      value: "Mail Delivery Subsystem <mailer-daemon@googlemail.com>",
    },
    { name: "Subject", value: "Delivery Status Notification (Failure)" },
    { name: "Content-Type", value: 'multipart/report; report-type=delivery-status' },
  ];
  for (const [name, value] of Object.entries(extra)) headers.push({ name, value });
  return {
    mimeType: "multipart/report",
    headers,
    parts: [
      { mimeType: "text/plain", body: { data: encode("Адресът не е намерен") } },
      { mimeType: "message/delivery-status", body: { data: encode(deliveryStatus) } },
    ],
  };
}

// A plain broker email: subject line, no report anywhere.
const normalPayload = {
  mimeType: "multipart/alternative",
  headers: [
    { name: "From", value: "SIGORTA 359 <sigorta359@hotmail.com>" },
    { name: "Subject", value: "59 AOY 998" },
    { name: "Content-Type", value: "multipart/alternative" },
  ],
  parts: [{ mimeType: "text/plain", body: { data: encode("НОМЕР НА КОЛАТА: 59 AOY 998") } }],
};

function headersOf(payload) {
  return payload.headers;
}

// --- the outbox, loaded for real with a fake database -------------------------
const queries = [];
const notifications = [];
const statePushes = [];
const dbState = { pending: [], sent: [] };

const db = {
  query: async (sql, params) => {
    const text = String(sql);
    queries.push({ sql: text, params: params || [] });
    if (/Status = 'pending'/.test(text) && /FROM email_outbox/.test(text)) {
      return [dbState.pending];
    }
    if (/Status = 'sent'/.test(text) && /FROM email_outbox/.test(text)) {
      return [dbState.sent];
    }
    return [{ insertId: 11, affectedRows: 1 }];
  },
};

const STUBS = {
  "./mailStore.js": { isGmailReady: () => true },
  "./quota.js": { isBlocked: () => false, cooldownRemaining: () => 0 },
  "./SendReply.js": {
    sendReplyOnce: async () => ({ ok: true }),
    isRetryableError: () => false,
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

function resetOutbox() {
  queries.length = 0;
  notifications.length = 0;
  statePushes.length = 0;
  dbState.pending = [];
  dbState.sent = [];
}

const stopUpdates = () =>
  queries.filter(
    (q) => q.sql.startsWith("UPDATE email_outbox") && q.sql.includes("Status = 'failed'")
  );

(async () => {
  console.log("delivery failure reports (bounces)");

  await check("a report names the address, the code and the reason", () => {
    const parsed = bounces.parseBounce(headersOf(bouncePayload()), bouncePayload());
    ok(parsed, "recognised");
    eq(parsed.recipients, ["yesilsigorta@borderinsurance.net"], "the failed address");
    eq(parsed.status, "5.1.1", "the SMTP status");
    eq(parsed.action, "failed", "the action");
    eq(parsed.permanent, true, "5.x.x can never succeed on a retry");
    ok(/550 5\.1\.1/.test(parsed.diagnostic), "the diagnostic, unfolded: " + parsed.diagnostic);
    ok(/yesilsigorta@borderinsurance\.net/.test(parsed.summary), "summary names it");
  });

  await check("a 4.x.x report is not permanent (the mail may still arrive)", () => {
    const payload = bouncePayload("4.4.1", "delayed");
    const parsed = bounces.parseBounce(headersOf(payload), payload);
    eq(parsed.permanent, false, "a delay is not a failure");
    eq(parsed.status, "4.4.1");
  });

  await check("an ordinary broker email is not a bounce", () => {
    eq(bounces.parseBounce(headersOf(normalPayload), normalPayload), null);
  });

  await check("X-Failed-Recipients alone identifies the report", () => {
    const payload = {
      mimeType: "multipart/report",
      headers: [
        { name: "From", value: "Mail Delivery Subsystem <mailer-daemon@googlemail.com>" },
        { name: "Subject", value: "Delivery Status Notification (Failure)" },
        { name: "X-Failed-Recipients", value: "ayse@balkantravel.com.tr" },
      ],
      parts: [{ mimeType: "text/plain", body: { data: encode("Адресът не е намерен") } }],
    };
    const parsed = bounces.parseBounce(payload.headers, payload);
    ok(parsed, "recognised without a delivery-status part");
    eq(parsed.recipients, ["ayse@balkantravel.com.tr"]);
    eq(parsed.permanent, true, "no status: 'failed' is treated as permanent");
  });

  await check("describe() gives one line for the log", () => {
    const parsed = bounces.parseBounce(headersOf(bouncePayload()), bouncePayload());
    const line = bounces.describe(parsed);
    ok(line.includes("yesilsigorta@borderinsurance.net"), line);
    ok(/550 5\.1\.1/.test(line), line);
  });

  await check("a bounced reply stops the retries still queued for the address", async () => {
    resetOutbox();
    dbState.pending = [
      { id: 5, MessageId: "m-5", Recipient: "yesilsigorta@borderinsurance.net", BlancNumber: "202069", Attempts: 2 },
    ];
    const parsed = bounces.parseBounce(headersOf(bouncePayload()), bouncePayload());
    const result = await outbox.recordBounce(parsed, { messageId: "ndr-1", account: "Account3" });

    eq(result.stopped, [5], "the queued retry was stopped");
    const update = stopUpdates();
    eq(update.length, 1, "one job parked as failed");
    ok(/does not exist|550 5\.1\.1/.test(update[0].params[0]), "with the reason: " + update[0].params[0]);
    eq(statePushes[statePushes.length - 1].status, "failed", "the panel is told");
    eq(notifications.length, 1, "the office is told once");
    eq(notifications[0].recipient, "yesilsigorta@borderinsurance.net");
  });

  await check("the reply that 'went out' is parked as failed (policy pill)", async () => {
    resetOutbox();
    dbState.sent = [
      { id: 9, MessageId: "m-9", Recipient: "yesilsigorta@borderinsurance.net", BlancNumber: "202069", Attempts: 0 },
    ];
    const parsed = bounces.parseBounce(headersOf(bouncePayload()), bouncePayload());
    const result = await outbox.recordBounce(parsed, {});

    ok(result.failed, "the sent row was found");
    eq(result.failed.id, 9);
    eq(stopUpdates().length, 1, "it is no longer counted as delivered");
    eq(statePushes[statePushes.length - 1].blancNumber, "202069", "so the policy is marked");
    eq(notifications[0].blancNumber, "202069", "and the toast names it");
  });

  await check("a report with no address still reaches the office", async () => {
    resetOutbox();
    const parsed = { recipients: [], status: "5.1.1", diagnostic: "smtp; 550", permanent: true };
    const result = await outbox.recordBounce(parsed, { subject: "Delivery Status Notification" });

    eq(result.stopped, [], "nothing to stop");
    eq(stopUpdates(), [], "no row was touched");
    eq(notifications.length, 1, "but the office still learns a reply did not arrive");
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
