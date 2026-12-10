"use strict";

// Node test for the server's day archive (InsuranceServer/Mail/mailStore.js):
// emails that left the unread pool today stay searchable from the dashboard,
// and the archive is written to disk so a restart does not wipe it.
//
// Run with:  node test/server/mailStoreArchive.test.cjs   (or: npm test)

const fs = require("fs");
const os = require("os");
const path = require("path");
const { serverFile } = require("../serverPath.cjs");

const STORE_PATH = serverFile("Mail", "mailStore.js");

// A fresh module instance, as a restarted server would have.
function loadStore() {
  delete require.cache[require.resolve(STORE_PATH)];
  return require(STORE_PATH);
}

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
    console.log("        " + (err && err.message ? err.message : err));
  }
}
function eq(actual, expected, label) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${label}: expected ${e}, got ${a}`);
}
function email(account, messageId, overrides) {
  return {
    account,
    messageId,
    threadId: "t1",
    from: "Broker <broker@example.com>",
    subject: "Policy",
    body: "Hi",
    ...overrides,
  };
}

const DAY_MS = 24 * 60 * 60 * 1000;

console.log("Server day archive");

check("a waiting email is not listed, a completed one is", () => {
  const store = loadStore();
  store.add(email("a1", "m1"));
  eq(store.listDailyArchive().length, 0, "waiting is not archived");
  store.remove("m1");
  const list = store.listDailyArchive();
  eq(list.length, 1, "completed is archived");
  eq(list[0].status, "completed", "status");
  eq(list[0].email.messageId, "m1", "message id");
});

check("dismissed and evicted emails keep their status", () => {
  const store = loadStore();
  store.add(email("a1", "m1"));
  store.remove("m1", "dismissed");
  store.add(email("a1", "m2"));
  store.evict("m2");
  const byId = new Map(
    store.listDailyArchive().map((entry) => [entry.email.messageId, entry.status])
  );
  eq(byId.get("m1"), "dismissed", "dismissed");
  eq(byId.get("m2"), "read", "evicted");
});

check("the archive is pruned after a day", () => {
  const store = loadStore();
  store.add(email("a1", "m1"));
  store.remove("m1");
  eq(store.listDailyArchive(Date.now() + DAY_MS + 1000).length, 0, "pruned");
});

check("the archive is written to disk and survives a restart", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "insurance-email-archive-"));
  const file = path.join(dir, "mail-archive.json");
  try {
    const store = loadStore();
    store.configureArchiveStore(file);
    store.add(email("a1", "m1", { subject: "Policy 1234" }));
    store.remove("m1");

    const saved = JSON.parse(fs.readFileSync(file, "utf8"));
    eq(saved.length, 1, "one entry written");
    eq(saved[0].status, "completed", "status written");
    eq(saved[0].email.subject, "Policy 1234", "content written");

    const restarted = loadStore();
    restarted.configureArchiveStore(file);
    const list = restarted.listDailyArchive();
    eq(list.length, 1, "still listed after the restart");
    eq(list[0].email.messageId, "m1", "message id");
    eq(list[0].status, "completed", "status");
    eq(list[0].email.subject, "Policy 1234", "content");

    restarted.clearDailyArchive();
    eq(fs.existsSync(file), false, "clearing removes the file");
    eq(restarted.listDailyArchive().length, 0, "and the memory");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

check("entries that expired while the server was down are not loaded", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "insurance-email-archive-"));
  const file = path.join(dir, "mail-archive.json");
  try {
    const old = Date.now() - DAY_MS - 60 * 1000;
    fs.writeFileSync(
      file,
      JSON.stringify([
        {
          email: email("a1", "m1"),
          seenAt: old,
          status: "completed",
          at: old,
        },
      ]),
      "utf8"
    );
    const store = loadStore();
    store.configureArchiveStore(file);
    eq(store.listDailyArchive().length, 0, "expired entry dropped");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

check("persistence stays off when no file is configured", () => {
  const store = loadStore();
  store.configureArchiveStore(null);
  store.add(email("a1", "m1"));
  store.remove("m1");
  eq(store.listDailyArchive().length, 1, "archive still works in memory");
});

check("isArchived ignores a live (waiting) email", () => {
  const store = loadStore();
  store.configureArchiveStore(null);
  store.add(email("a1", "live"));
  eq(store.isArchived("a1", "live"), false, "live is not archived");
  store.remove("live");
  eq(store.isArchived("a1", "live"), true, "completed is archived");
  eq(store.isArchived("a1", "missing"), false, "unknown email");
});

check("the startup backfill adds many emails with one call", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "insurance-email-archive-"));
  const file = path.join(dir, "mail-archive.json");
  try {
    const store = loadStore();
    store.configureArchiveStore(file);
    store.add(email("a1", "live")); // still on the dashboard: must be skipped

    const added = store.rememberArchivedMany(
      [
        email("a1", "m1", { subject: "First handled" }),
        email("a2", "m2", { subject: "Second inbox" }),
        email("a1", "live"),
        null,
        { messageId: "" },
      ],
      "read"
    );

    eq(added, 2, "two emails archived");
    eq(store.isArchived("a1", "m1"), true, "m1 archived");
    eq(store.isArchived("a2", "m2"), true, "m2 archived from another inbox");
    eq(store.isArchived("a1", "live"), false, "live email skipped");
    const list = store.listDailyArchive();
    eq(list.length, 2, "both listed");
    eq(
      list.every((entry) => entry.status === "read"),
      true,
      "backfilled as read"
    );

    const saved = JSON.parse(fs.readFileSync(file, "utf8"));
    eq(saved.length, 3, "the batch and the live card are written");
    eq(
      saved
        .filter((entry) => entry.status === "waiting")
        .map((entry) => entry.email.messageId),
      ["live"],
      "a card still on the dashboard is persisted too"
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

check("a restart brings the unhandled cards back, with their attachments", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "insurance-email-archive-"));
  const file = path.join(dir, "mail-archive.json");
  const card = email("a1", "live", { subject: "Waiting" });
  const attachment = {
    id: "att-1",
    filename: "policy.pdf",
    mimeType: "application/pdf",
    size: 10,
  };
  // The Gmail fetch info lives on a non-enumerable `_src` (ProcessEmail.js), so
  // the archive has to keep the attachment id itself.
  Object.defineProperty(attachment, "_src", {
    value: { attachmentId: "gmail-att-1", inlineData: null, data: null },
    enumerable: false,
  });
  card.attachments = [attachment];

  try {
    const store = loadStore();
    store.configureArchiveStore(file);
    store.add(card);
    store.add(email("a1", "done"));
    store.remove("done", "completed");

    const restarted = loadStore();
    restarted.configureArchiveStore(file);
    eq(restarted.listAll().length, 0, "the pool starts empty");

    // A card is marked read in Gmail when it is stored, so the unread poll cannot
    // bring it back: the archive is what restores it.
    eq(restarted.restorePool(), 1, "one card restored");
    const pooled = restarted.listAll();
    eq(pooled.map((entry) => entry.messageId), ["live"], "the unhandled card");
    eq(pooled[0].subject, "Waiting", "with its content");
    eq(pooled[0].attachments.length, 1, "and its attachment");
    eq(
      pooled[0].attachments[0]._src.attachmentId,
      "gmail-att-1",
      "still downloadable"
    );
    eq(restarted.isIgnored("a1", "live"), false, "not ignored");

    eq(restarted.restorePool(), 0, "restoring twice is a no-op");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
