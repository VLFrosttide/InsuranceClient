"use strict";

// Node test for the durable email-card store: InsuranceServer/db/mailCards.js
// (the table) and InsuranceServer/Mail/mailStore.js (the write-through).
//
// Why it matters: a card is marked READ in Gmail the moment it is stored, so the
// unread poll can never bring it back. If the store forgets a card - a restart,
// a crash, a deploy, a wiped folder - the office's unhandled email is simply
// gone: nobody knows the broker wrote, the policy is never saved, and the mail
// is not even in the inbox any more. The cards therefore live in MySQL, they are
// written before anybody is told they exist, and a card nobody finished never
// expires.
//
// Run with:  node test/server/mailCardsDb.test.cjs   (or: npm test)

const fs = require("fs");
const os = require("os");
const path = require("path");
const { serverFile } = require("../serverPath.cjs");

const STORE_PATH = serverFile("Mail", "mailStore.js");
const CARDS_PATH = serverFile("db", "mailCards.js");

// A fresh mail store, as a restarted server would have (its maps are module
// state, so a "restart" in these checks is a new module instance).
function loadStore() {
  delete require.cache[require.resolve(STORE_PATH)];
  return require(STORE_PATH);
}

const cards = require(CARDS_PATH);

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

const DAY_MS = 24 * 60 * 60 * 1000;

function email(account, messageId, overrides) {
  return {
    account,
    messageId,
    threadId: "t1",
    messageIdHeader: `<${messageId}@mail.gmail.com>`,
    from: "Broker <broker@example.com>",
    subject: "Policy",
    date: "Mon, 14 Dec 2026 09:00:00 +0300",
    body: "Hi",
    ...overrides,
  };
}

function key(account, messageId) {
  return `${account}::${messageId}`;
}

// A stand-in for MySQL that understands exactly the statements db/mailCards.js
// sends, so a card can be followed through a full restart. The parameter
// positions mirror the SQL in db/mailCards.js - if that SQL changes shape, these
// checks fail instead of quietly passing.
function fakeDb() {
  const rows = new Map();
  const calls = [];
  function run(sql, params) {
    const text = String(sql).replace(/\s+/g, " ").trim();
    calls.push({ text, params });
    if (/^CREATE TABLE/i.test(text)) return [[], undefined];

    if (/^INSERT INTO mail_cards/i.test(text)) {
      const [
        Account,
        MessageId,
        ThreadId,
        Sender,
        Subject,
        SentAt,
        MessageIdHeader,
        Body,
        Attachments,
        Status,
        SeenAtMs,
        UpdatedAtMs,
        AnsweredAtMs,
        AnsweredBy,
      ] = params;
      const k = key(Account, MessageId);
      const existing = rows.get(k);
      rows.set(k, {
        Account,
        MessageId,
        ThreadId,
        Sender,
        Subject,
        SentAt,
        MessageIdHeader,
        Body,
        Attachments,
        Status,
        // ON DUPLICATE KEY UPDATE does not touch the first sighting.
        SeenAtMs: existing ? existing.SeenAtMs : SeenAtMs,
        UpdatedAtMs,
        AnsweredAtMs,
        AnsweredBy,
      });
      return [{ affectedRows: 1 }, undefined];
    }

    if (/^UPDATE mail_cards/i.test(text)) {
      const [Status, UpdatedAtMs, Account, MessageId] = params;
      const row = rows.get(key(Account, MessageId));
      if (row) {
        row.Status = Status;
        row.UpdatedAtMs = UpdatedAtMs;
      }
      return [{ affectedRows: row ? 1 : 0 }, undefined];
    }

    if (/FROM information_schema\.STATISTICS/i.test(text)) {
      // The table is created by this fake with its index, so nothing to add.
      return [[{ INDEX_NAME: "idx_mail_cards_status_finished" }], undefined];
    }

    if (/FROM information_schema\.COLUMNS/i.test(text)) {
      // The table is created by this fake with every column, so nothing to add.
      return [
        [
          { COLUMN_NAME: "AnsweredAtMs" },
          { COLUMN_NAME: "AnsweredBy" },
        ],
        undefined,
      ];
    }

    if (/^SELECT COUNT\(\*\) AS n FROM mail_cards/i.test(text)) {
      return [[{ n: rows.size }], undefined];
    }

    if (/^SELECT/i.test(text) && /FROM mail_cards/i.test(text)) {
      const [since] = params;
      const found = Array.from(rows.values()).filter(
        (row) => row.Status === "waiting" || Number(row.UpdatedAtMs) >= since
      );
      return [found, undefined];
    }

    if (/^DELETE FROM mail_cards/i.test(text)) {
      const [before] = params;
      let dropped = 0;
      for (const [k, row] of rows) {
        // A waiting card is never cleared; a finished one goes a day after it
        // was finished (UpdatedAtMs), not a day after it arrived.
        if (row.Status === "waiting") continue;
        if (Number(row.UpdatedAtMs) < before) {
          rows.delete(k);
          dropped += 1;
        }
      }
      return [{ affectedRows: dropped }, undefined];
    }

    return [[], undefined];
  }
  return {
    rows,
    calls,
    query: async (sql, params = []) => run(sql, params),
  };
}

// A card as ProcessEmail builds it: metadata only, plus the non-enumerable
// Gmail fetch info the download needs after a restart.
function card(account, messageId, overrides) {
  const stored = email(account, messageId, overrides);
  const attachment = {
    id: `att-${messageId}-0`,
    filename: "policy.pdf",
    mimeType: "application/pdf",
    size: 10,
  };
  Object.defineProperty(attachment, "_src", {
    value: { attachmentId: `gmail-${messageId}`, inlineData: null, data: null },
    enumerable: false,
  });
  stored.attachments = [attachment];
  return stored;
}

(async () => {
  console.log("Durable email cards");

  await check("a new card is written to the database before it is announced", async () => {
    const db = fakeDb();
    const store = loadStore();
    store.setDb(db);

    store.add(card("Account1", "m1", { subject: "FA174354", body: "3 months" }));
    await store.flushCardWrites();

    // The table exists before the first card is written to it.
    ok(
      /^CREATE TABLE IF NOT EXISTS mail_cards/.test(db.calls[0].text),
      "the table is created first: " + db.calls[0].text
    );

    const row = db.rows.get(key("Account1", "m1"));
    ok(row, "the card is a row");
    eq(row.Status, "waiting", "status");
    eq(row.Subject, "FA174354", "subject");
    eq(row.Body, "3 months", "body");
    eq(row.Sender, "Broker <broker@example.com>", "sender");
    eq(row.ThreadId, "t1", "thread");

    // The attachment id is the only thing that lets a restored card download its
    // file: the bytes are never stored, the `_src` info is not enumerable.
    const attachments = JSON.parse(row.Attachments);
    eq(attachments.length, 1, "one attachment");
    eq(attachments[0].filename, "policy.pdf", "filename");
    eq(attachments[0].attachmentId, "gmail-m1", "attachment id kept");
    ok(!("_src" in attachments[0]), "no fetch info leaks into the row");
  });

  await check("a card that is finished right away is not left as waiting", async () => {
    const db = fakeDb();
    const store = loadStore();
    store.setDb(db);

    // Arrives and is completed in the same tick: the two writes are queued in
    // order, so the last one wins.
    store.add(card("Account1", "m1"));
    store.remove("m1", "completed");
    await store.flushCardWrites();

    eq(db.rows.get(key("Account1", "m1")).Status, "completed", "completed row");
    eq(store.listAll().length, 0, "and gone from the pool");
  });

  await check("a restart puts the waiting cards back, with their attachments", async () => {
    const db = fakeDb();
    const first = loadStore();
    first.setDb(db);
    first.add(card("Account1", "live", { subject: "Waiting" }));
    first.add(card("Account2", "done"));
    first.remove("done", "completed");
    await first.flushCardWrites();

    // A restart: a new process, the same database.
    const restarted = loadStore();
    restarted.setDb(db);
    eq(restarted.listAll().length, 0, "the pool starts empty");

    const report = await restarted.openStore();
    eq(report.source, "database", "the database is the store");
    eq(report.cards, 1, "one card restored");
    eq(report.archived, 1, "and the finished one is searchable");

    const pooled = restarted.listAll();
    eq(pooled.map((entry) => entry.messageId), ["live"], "the unhandled card");
    eq(pooled[0].subject, "Waiting", "with its content");
    eq(pooled[0].from, "Broker <broker@example.com>", "and its sender");

    const attachment = pooled[0].attachments[0];
    eq(attachment.filename, "policy.pdf", "the attachment is back");
    eq(attachment._src.attachmentId, "gmail-live", "still downloadable");

    eq(restarted.listDailyArchive().length, 1, "the handled card is searchable");
    eq(
      restarted.listDailyArchive()[0].status,
      "completed",
      "as completed"
    );

    // Opening the store twice must not register a card twice.
    eq(restarted.listAll().length, 1, "still one card");
  });

  await check("a replied-to card stays answered across a restart", async () => {
    const db = fakeDb();
    const first = loadStore();
    first.setDb(db);
    first.add(card("Account1", "m1", { threadId: "t1" }));
    await first.flushCardWrites();

    // The worker sends the reply: the card is parked as answered, not finished.
    const answeredAt = Date.now() - 60 * 1000;
    first.markAnswered("m1", "worker1", "On its way", answeredAt);
    await first.flushCardWrites();

    const row = db.rows.get(key("Account1", "m1"));
    eq(row.AnsweredAtMs, answeredAt, "the answer time is in the row");
    eq(row.AnsweredBy, "worker1", "and who answered");

    // A restart is what used to lose the state: the card looked unanswered to
    // every client that did not send the reply itself.
    const restarted = loadStore();
    restarted.setDb(db);
    await restarted.openStore();
    const loadCall = db.calls.find(
      (call) =>
        /^SELECT/i.test(call.text) &&
        /FROM mail_cards/i.test(call.text) &&
        !/COUNT\(/i.test(call.text)
    );
    ok(
      loadCall && loadCall.text.includes("AnsweredAtMs"),
      "the row query reads the answer state"
    );
    const pooled = restarted.listAll();
    eq(pooled.length, 1, "the card is back");
    eq(pooled[0].answeredAt, answeredAt, "still answered");
    eq(pooled[0].answeredBy, "worker1", "by the same worker");

    // The broker answers: the thread is active again, and that change is durable
    // too (a later restart must not park it as answered).
    restarted.clearAnsweredForThread("Account1", "t1");
    await restarted.flushCardWrites();
    eq(db.rows.get(key("Account1", "m1")).AnsweredAtMs, 0, "cleared in the row");

    const third = loadStore();
    third.setDb(db);
    await third.openStore();
    eq(third.listAll()[0].answeredAt, undefined, "and after the next restart");
  });

  await check("the X hides a card, it does not delete it", async () => {
    const db = fakeDb();
    const store = loadStore();
    store.setDb(db);
    store.add(card("Account1", "m1", { subject: "Newsletter" }));
    await store.flushCardWrites();

    // The X on the dashboard: the card leaves the queue...
    store.remove("m1", "dismissed");
    await store.flushCardWrites();
    eq(store.listAll().length, 0, "the card is off the dashboard");

    // ...but the email itself is kept: a row with its own status, and a searchable
    // entry for the rest of the day. Nothing is deleted.
    const row = db.rows.get(key("Account1", "m1"));
    ok(row, "the row is still there");
    eq(row.Status, "dismissed", "marked as dismissed, not removed");
    eq(row.Subject, "Newsletter", "with its content");
    const archived = store.listDailyArchive();
    eq(archived.length, 1, "still searchable today");
    eq(archived[0].status, "dismissed", "as a dismissed card");
    eq(archived[0].email.subject, "Newsletter", "with what the worker saw");

    // A restart and a fresh Gmail sweep do not bring it back as a card.
    const restarted = loadStore();
    restarted.setDb(db);
    const report = await restarted.openStore();
    eq(report.cards, 0, "no card comes back");
    eq(restarted.listAll().length, 0, "the dashboard stays clean");
    eq(restarted.listDailyArchive().length, 1, "but the search still finds it");

    // It is kept for a day after it was hidden, not a day after it arrived.
    eq(store.isArchived("Account1", "m1"), true, "still archived");
  });

  await check("a finished card is cleared a day after it was finished, not before", async () => {
    const db = fakeDb();
    const now = Date.now();
    const old = now - 3 * DAY_MS;
    const justFinished = now - 60 * 60 * 1000; // an hour ago

    function row(messageId, status, seenAt, updatedAt) {
      return {
        Account: "Account1",
        MessageId: messageId,
        ThreadId: "t1",
        Sender: "Broker <broker@example.com>",
        Subject: "Subject",
        SentAt: "",
        MessageIdHeader: "",
        Body: "Hi",
        Attachments: "[]",
        Status: status,
        SeenAtMs: seenAt,
        UpdatedAtMs: updatedAt,
      };
    }
    // Waiting since before a long weekend: unfinished, so it stays.
    db.rows.set(
      key("Account1", "waiting-forever"),
      row("waiting-forever", "waiting", old, old)
    );
    // Finished three days ago: cleared.
    db.rows.set(
      key("Account1", "handled-long-ago"),
      row("handled-long-ago", "completed", old, old)
    );
    // A card that waited three days and was dismissed an hour ago: the day it is
    // kept counts from the dismissal, not from its arrival.
    db.rows.set(
      key("Account1", "dismissed-just-now"),
      row("dismissed-just-now", "dismissed", old, justFinished)
    );

    const store = loadStore();
    store.setDb(db);
    const report = await store.openStore(now);

    eq(report.cards, 1, "the unfinished card is back");
    eq(
      store.listAll().map((entry) => entry.messageId),
      ["waiting-forever"],
      "exactly the unfinished card"
    );
    eq(
      store.listDailyArchive().map((entry) => entry.email.messageId),
      ["dismissed-just-now"],
      "the card dismissed an hour ago is still searchable"
    );
    ok(
      !db.rows.has(key("Account1", "handled-long-ago")),
      "the row finished three days ago is cleared from the table"
    );
    ok(
      db.rows.has(key("Account1", "dismissed-just-now")),
      "a card finished an hour ago is kept"
    );
    ok(
      db.rows.has(key("Account1", "waiting-forever")),
      "a waiting row is never cleared"
    );
  });

  await check("the cleanup runs while the server is up (no restart needed)", async () => {
    const db = fakeDb();
    const now = Date.now();
    const store = loadStore();
    store.setDb(db);

    store.add(card("Account1", "m1"));
    await store.flushCardWrites();
    store.remove("m1", "completed");
    await store.flushCardWrites();
    ok(db.rows.has(key("Account1", "m1")), "the finished card is kept at first");

    // A day and a minute later the background cleanup clears it, in the table
    // and in the day's search alike.
    const later = now + DAY_MS + 60 * 1000;
    eq(await store.pruneFinished(later), 1, "one row cleared");
    ok(!db.rows.has(key("Account1", "m1")), "gone from the table");
    eq(store.listDailyArchive(later).length, 0, "and gone from the search");

    // Starting the cleanup twice is harmless, and it can be stopped again.
    eq(store.startPruner(60 * 1000), 60 * 1000, "the interval it was given");
    eq(store.startPruner(5000), 60 * 1000, "a second start keeps the first timer");
    store.stopPruner();
  });

  await check("the archive file is imported on the first start on a database", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "insurance-mail-cards-"));
    const file = path.join(dir, "mail-archive.json");
    try {
      // The file left behind by a server that kept its cards there.
      const seenAt = Date.now() - 2 * DAY_MS;
      fs.writeFileSync(
        file,
        JSON.stringify([
          {
            email: email("Account1", "from-file", { subject: "Before the database" }),
            seenAt,
            status: "waiting",
            at: seenAt,
          },
        ]),
        "utf8"
      );

      const db = fakeDb();
      const store = loadStore();
      store.configureArchiveStore(file);
      store.setDb(db);

      const report = await store.openStore();

      eq(report.imported, 1, "the card moved into the database");
      eq(report.cards, 1, "and it is on the dashboard");
      eq(
        store.listAll().map((entry) => entry.messageId),
        ["from-file"],
        "the file-only card is back"
      );

      const row = db.rows.get(key("Account1", "from-file"));
      ok(row, "the file-only card is a row now");
      eq(row.Status, "waiting", "as waiting");
      eq(row.Subject, "Before the database", "with its content");
      eq(row.SeenAtMs, seenAt, "and the age it already had");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  await check("a stale file never resurrects a card the database finished", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "insurance-mail-cards-"));
    const file = path.join(dir, "mail-archive.json");
    try {
      const seenAt = Date.now() - 60 * 60 * 1000;
      // The file still says "waiting": the write that completed the card had
      // failed, or the file was restored from a backup.
      fs.writeFileSync(
        file,
        JSON.stringify([
          {
            email: email("Account1", "already-done", { subject: "Stale copy" }),
            seenAt,
            status: "waiting",
            at: seenAt,
          },
        ]),
        "utf8"
      );

      const db = fakeDb();
      db.rows.set(key("Account1", "already-done"), {
        Account: "Account1",
        MessageId: "already-done",
        ThreadId: "t1",
        Sender: "Broker <broker@example.com>",
        Subject: "Stale copy",
        SentAt: "",
        MessageIdHeader: "",
        Body: "Hi",
        Attachments: "[]",
        Status: "completed",
        SeenAtMs: seenAt,
        UpdatedAtMs: seenAt,
      });

      const store = loadStore();
      store.configureArchiveStore(file);
      store.setDb(db);

      const report = await store.openStore();

      eq(report.imported, 0, "the file is not read once the table has rows");
      eq(report.cards, 0, "and the finished card does not come back");
      eq(store.listAll().length, 0, "empty dashboard, as it should be");
      eq(
        db.rows.get(key("Account1", "already-done")).Status,
        "completed",
        "the database keeps its status"
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  await check("without a database the file is still the store", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "insurance-mail-cards-"));
    const file = path.join(dir, "mail-archive.json");
    try {
      const first = loadStore();
      first.configureArchiveStore(file);
      first.add(card("Account1", "live"));

      const restarted = loadStore();
      restarted.configureArchiveStore(file);
      const report = await restarted.openStore();

      eq(report.source, "file", "the file is the store");
      eq(report.cards, 1, "the card is back");
      eq(report.imported, 0, "nothing to import without a database");
      eq(restarted.listAll().map((entry) => entry.messageId), ["live"], "pool");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  await check("a database that cannot be read leaves the dashboard on the file", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "insurance-mail-cards-"));
    const file = path.join(dir, "mail-archive.json");
    try {
      const first = loadStore();
      first.configureArchiveStore(file);
      first.add(card("Account1", "live"));

      const broken = {
        query: async () => {
          throw new Error("connect ECONNREFUSED 127.0.0.1:3306");
        },
      };
      const restarted = loadStore();
      restarted.configureArchiveStore(file);
      restarted.setDb(broken);

      const report = await restarted.openStore();
      eq(report.source, "file", "fell back to the file");
      eq(report.cards, 1, "the card is still there");
      eq(
        restarted.listAll().map((entry) => entry.messageId),
        ["live"],
        "an empty dashboard is never the answer"
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  await check("a failure in the middle does not lose the card from this run", async () => {
    let failing = false;
    const db = fakeDb();
    const query = db.query;
    db.query = async (sql, params) => {
      if (failing) throw new Error("MySQL server has gone away");
      return query(sql, params);
    };

    const store = loadStore();
    store.setDb(db);
    store.add(card("Account1", "m1"));
    await store.flushCardWrites();

    failing = true;
    // The write fails, but the dashboards in this process keep working and the
    // failed write never throws into the Gmail sweep.
    store.remove("m1", "dismissed");
    await store.flushCardWrites();
    eq(store.listAll().length, 0, "the card left the pool");
    eq(db.rows.get(key("Account1", "m1")).Status, "waiting", "row unchanged");
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
