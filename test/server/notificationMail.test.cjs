"use strict";

// Node test for the notification email queue
// (InsuranceServer/Mail/notificationMail.js).
//
// The office's announcement must reach EVERY registered address, so this file
// pins down the parts that make that true:
//
//   - the MIME message is valid and carries the office's own words (including
//     Bulgarian in the subject);
//   - one send per address, and a failed address does not stop the next one;
//   - a transient failure keeps the row queued with a growing delay, while a
//     rejected address is parked as 'failed' for a human;
//   - with no Gmail inbox connected nothing is marked, so the queue simply
//     waits instead of losing the mails.
//
// Run with:  node test/server/notificationMail.test.cjs   (or: npm test)

const fs = require("fs");
const vm = require("vm");
const { serverFile } = require("../serverPath.cjs");

// What the fake Gmail client is told to do: a queue of outcomes.
let sendResults = [];
const sent = [];

const fakeGmail = {
  users: {
    messages: {
      send: async (request) => {
        const outcome = sendResults.shift();
        sent.push(request);
        if (outcome instanceof Error) throw outcome;
        return { data: { id: "m1" } };
      },
    },
  },
};

// Connected inboxes (the stub for mailStore.listGmail).
let inboxes = [[null, fakeGmail]];

// The queue the fake database module hands back, and what was written to it.
let dueRows = [];
const writes = [];

const queueStub = {
  loadDueNotificationEmails: async () => dueRows,
  markNotificationEmailSent: async (_conn, id) => {
    writes.push({ type: "sent", id });
    return true;
  },
  markNotificationEmailFailed: async (_conn, info) => {
    writes.push({ type: "failed", ...info });
    return true;
  },
};

const STUBS = {
  "./mailStore.js": {
    listGmail: () => inboxes,
  },
  "../db/brokerNotifications.js": queueStub,
  // The real HTML allowlist and email wrapper: the tests assert on the message
  // that really goes out, so nothing here is a copy.
  "./notificationHtml.js": require(serverFile("Mail", "notificationHtml.js")),
};

const mod = { exports: {} };
const CTX = { console, module: mod, exports: mod.exports, Buffer, process, Date };
CTX.require = (id) => {
  if (!Object.prototype.hasOwnProperty.call(STUBS, id)) {
    throw new Error("unexpected require in notificationMail.js: " + id);
  }
  return STUBS[id];
};
vm.createContext(CTX);
vm.runInContext(
  fs.readFileSync(serverFile("Mail", "notificationMail.js"), "utf8"),
  CTX,
  { filename: "Mail/notificationMail.js" }
);
const M = mod.exports;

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
  if (a !== b) throw new Error((msg || "values differ") + ` (got ${a}, want ${b})`);
}
function ok(value, msg) {
  if (!value) throw new Error(msg || "expected a truthy value");
}
function reset() {
  sendResults = [];
  sent.length = 0;
  writes.length = 0;
  dueRows = [];
  inboxes = [[null, fakeGmail]];
}
const fakeDb = { query: async () => [[]] };

function decodeRaw(raw) {
  return Buffer.from(raw, "base64url").toString("utf8");
}

(async () => {
  console.log("Notification mail queue");

  // -------------------------------------------------------------------------
  // The message
  // -------------------------------------------------------------------------

  await check("the subject is the office's title", () => {
    const message = M.buildNotificationMessage({
      title: "Ново работно време",
      body: "От понеделник до 18:00.",
    });
    eq(message.subject, "Ново работно време", "verbatim");
    ok(message.body.includes("От понеделник до 18:00."), "the text is kept");
    ok(message.body.includes("Булсиг"), "signed");
  });

  await check("an important notification is marked in the subject", () => {
    const message = M.buildNotificationMessage({
      title: "Спиране на тока",
      body: "Утре.",
      priority: "important",
    });
    eq(message.subject, "ВАЖНО: Спиране на тока", "marked");
    const normal = M.buildNotificationMessage({
      title: "T",
      body: "B",
      priority: "normal",
    });
    eq(normal.subject, "T", "a normal one is not");
  });

  await check("the MIME message is valid and keeps a Bulgarian subject intact", () => {
    const raw = M.buildNotificationMime("broker@example.com", "Нови цени", "Здравейте,\n\nПоздрави.");
    const text = decodeRaw(raw);
    ok(/^To: broker@example\.com\r\n/.test(text), "To header");
    ok(/Subject: =\?UTF-8\?B\?/.test(text), "the subject is RFC 2047 encoded");
    const encoded = text.match(/Subject: =\?UTF-8\?B\?([^?]+)\?=/)[1];
    eq(Buffer.from(encoded, "base64").toString("utf8"), "Нови цени", "it decodes back");
    ok(text.includes("Content-Type: text/plain; charset=\"UTF-8\""), "plain text, UTF-8");
    ok(text.includes("Здравейте,\n\nПоздрави."), "the body is untouched");
  });

  await check("a plain ASCII subject is not encoded", () => {
    const text = decodeRaw(M.buildNotificationMime("a@b.c", "Price list", "Body"));
    ok(text.includes("Subject: Price list\r\n"), "left alone");
  });

  await check("a formatted message goes out as plain text AND html", () => {
    const raw = M.buildNotificationMime(
      "broker@example.com",
      "Нови цени",
      "Здравейте,\n\n--\nБулсиг / Bulsig\n",
      "<!DOCTYPE html><html><body><p><b>Здравейте</b></p></body></html>"
    );
    const text = decodeRaw(raw);
    ok(/Content-Type: multipart\/alternative; boundary="/.test(text), "both parts");
    ok(text.includes('Content-Type: text/plain; charset="UTF-8"'), "the text part");
    ok(text.includes('Content-Type: text/html; charset="UTF-8"'), "and the html one");
    ok(text.includes("<b>Здравейте</b>"), "the office's formatting is there");
    const boundary = text.match(/boundary="([^"]+)"/)[1];
    ok(text.includes(`--${boundary}--`), "and the message is closed properly");
  });

  await check("a message written before the composer is still a plain mail", () => {
    const text = decodeRaw(M.buildNotificationMime("a@b.c", "S", "Body"));
    ok(!/multipart/.test(text), "one part");
    ok(text.includes('Content-Type: text/plain; charset="UTF-8"'), "text/plain");
  });

  await check("the html part is the office's message in the agency's wrapper", () => {
    const message = M.buildNotificationMessage({
      title: "T",
      body: "Здравейте",
      bodyHtml: "<p><b>Здравейте</b></p>",
      priority: "important",
    });
    ok(message.html.includes("<b>Здравейте</b>"), "the office's markup");
    ok(/ВАЖНО/.test(message.html), "marked when it is important");
    ok(/Булсиг/.test(message.html), "and signed");
  });

  await check("a dangerous message is cleaned on its way into the email", () => {
    const message = M.buildNotificationMessage({
      title: "T",
      body: "ok",
      bodyHtml:
        '<p>ok</p><script>alert(1)</script><img src=x onerror=alert(1)>' +
        '<a href="javascript:alert(1)">x</a>',
    });
    ok(!/<script/i.test(message.html), "no script");
    ok(!/onerror/i.test(message.html), "no event handler");
    ok(!/javascript:/i.test(message.html), "no javascript: link");
    ok(message.html.includes("ok"), "the words stay");
  });

  // -------------------------------------------------------------------------
  // One address at a time
  // -------------------------------------------------------------------------

  await check("a successful send is reported, not thrown", async () => {
    reset();
    const result = await M.sendNotificationEmail({
      to: "broker@example.com",
      title: "T",
      body: "B",
    });
    eq(result, { sent: true }, "sent");
    eq(sent.length, 1, "one message");
    ok(decodeRaw(sent[0].requestBody.raw).includes("broker@example.com"), "to the address");
  });

  await check("a transient failure is retried, not parked", async () => {
    reset();
    sendResults = [new Error("Backend Error")];
    const result = await M.sendNotificationEmail({
      to: "broker@example.com",
      title: "T",
      body: "B",
    });
    eq(result.sent, false, "not sent");
    eq(Boolean(result.permanent), false, "still worth retrying");
    ok(result.error.includes("Backend Error"), "the reason is kept");
  });

  await check("a rejected address is permanent", async () => {
    reset();
    const err = new Error("Invalid To header");
    err.code = 400;
    sendResults = [err];
    const result = await M.sendNotificationEmail({
      to: "not-an-address",
      title: "T",
      body: "B",
    });
    eq(result.permanent, true, "a human has to fix it");
  });

  await check("no connected inbox leaves the mail for later", async () => {
    reset();
    inboxes = [];
    const result = await M.sendNotificationEmail({
      to: "broker@example.com",
      title: "T",
      body: "B",
    });
    eq(result.sent, false, "not sent");
    eq(Boolean(result.permanent), false, "not the address's fault");
    eq(sent.length, 0, "nothing was attempted");
  });

  // -------------------------------------------------------------------------
  // Draining the queue
  // -------------------------------------------------------------------------

  await check("every due address is sent, one failure does not stop the rest", async () => {
    reset();
    dueRows = [
      { id: 1, email: "a@broker.example", attempts: 0, title: "T", body: "B" },
      { id: 2, email: "b@broker.example", attempts: 3, title: "T", body: "B" },
      { id: 3, email: "c@broker.example", attempts: 0, title: "T", body: "B" },
    ];
    sendResults = [null, new Error("Rate limit"), null];
    const result = await M.drainQueue(fakeDb, { pauseMs: 0 });

    eq(result, { sent: 2, failed: 1, remaining: 0 }, "two out, one kept");
    eq(sent.length, 3, "all three were attempted");
    eq(writes.map((w) => w.type), ["sent", "failed", "sent"], "recorded in order");
    const failure = writes[1];
    eq(failure.id, 2, "the failed row");
    eq(failure.attempts, 4, "the attempt counter grows");
    ok(failure.nextAttemptAt instanceof Date, "a next attempt is stored");
    ok(failure.nextAttemptAt.getTime() > Date.now(), "in the future");
    eq(Boolean(failure.permanent), false, "retried later");
  });

  await check("a rejected address is parked, the others still go", async () => {
    reset();
    dueRows = [
      { id: 1, email: "bad", attempts: 0, title: "T", body: "B" },
      { id: 2, email: "good@broker.example", attempts: 0, title: "T", body: "B" },
    ];
    const err = new Error("Invalid Recipient");
    err.code = 400;
    sendResults = [err, null];
    const result = await M.drainQueue(fakeDb, { pauseMs: 0 });
    eq(result.sent, 1, "the good one went out");
    eq(result.failed, 1, "the bad one was recorded");
    eq(writes[0].permanent, true, "parked for a human");
    eq(writes[1].type, "sent", "and the queue moved on");
  });

  await check("a queued row is mailed with its formatting", async () => {
    reset();
    dueRows = [
      {
        id: 1,
        email: "a@broker.example",
        attempts: 0,
        title: "T",
        body: "B",
        bodyHtml: "<p><b>B</b></p>",
      },
    ];
    const result = await M.drainQueue(fakeDb, { pauseMs: 0 });
    eq(result.sent, 1, "sent");
    const raw = decodeRaw(sent[0].requestBody.raw);
    ok(/multipart\/alternative/.test(raw), "the formatted message, not only text");
    ok(raw.includes("<b>B</b>"), "with the office's bold");
  });

  await check("with no inbox nothing is marked, so nothing is lost", async () => {
    reset();
    inboxes = [];
    dueRows = [{ id: 1, email: "a@broker.example", attempts: 0, title: "T", body: "B" }];
    const result = await M.drainQueue(fakeDb, { pauseMs: 0 });
    eq(result, { sent: 0, failed: 0, remaining: 1 }, "still waiting");
    eq(writes, [], "no row was touched");
  });

  await check("no database is reported, not crashed on", async () => {
    reset();
    const result = await M.drainQueue(null, { pauseMs: 0 });
    eq(result.skipped, "no database", "a clear skip");
  });

  await check("the backoff grows to an hour and then starts again", () => {
    const minute = 60 * 1000;
    eq(M.backoffFor(1), minute, "1 min");
    eq(M.backoffFor(2), 2 * minute, "2 min");
    eq(M.backoffFor(3), 4 * minute, "4 min");
    eq(M.backoffFor(7), 60 * minute, "capped at an hour");
    eq(M.backoffFor(8), minute, "then a quick retry again");
    eq(M.backoffFor(0), minute, "attempt 0 is attempt 1");
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
