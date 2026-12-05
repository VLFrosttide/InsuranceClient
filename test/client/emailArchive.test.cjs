"use strict";

// Node test for the dashboard's "today's archive" helpers
// (renderer/emailArchive.js): the archive the server sends beside the live
// cards in `list_emails` (already handled emails of the day), which the email
// tab shows read-only while the worker searches. Runs the REAL renderer files
// in a vm.
//
// Run with:  node test/client/emailArchive.test.cjs   (or: npm test)

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const CTX = { console };
vm.createContext(CTX);
for (const name of ["emailArchive.js", "emailSearch.js"]) {
  vm.runInContext(
    fs.readFileSync(path.join(__dirname, "..", "..", "renderer", name), "utf8"),
    CTX,
    { filename: name }
  );
}
const {
  emailArchiveEntries,
  emailArchiveStatusKey,
  emailArchiveSnippet,
  emailArchiveCacheLoad,
  emailArchiveCacheSave,
  emailCardMatchesSearch,
} = CTX;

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

const NOW = 10 * 24 * 60 * 60 * 1000;
// Same window as EMAIL_ARCHIVE_MAX_AGE_MS in renderer/emailArchive.js (a
// top-level `const` is not exposed on the vm context, so it is repeated here).
const DAY_MS = 24 * 60 * 60 * 1000;

// The WebSocket payload: the email fields plus archivedAt / archivedStatus on
// the same object (Users/websocket.js, list_emails).
function archived(messageId, overrides) {
  return {
    messageId,
    subject: "Policy for CA 1234 AB",
    from: "Broker One <broker@example.com>",
    body: "Please issue a policy.",
    archivedAt: NOW - 60 * 1000,
    archivedStatus: "completed",
    ...overrides,
  };
}

// A stand-in for window.localStorage: the cache helpers only use these three
// methods, so the dashboard's real storage is never touched by a test.
function memoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

console.log("Today's email archive");

check("a server payload becomes an archive entry", () => {
  const out = emailArchiveEntries([archived("m1")], { now: NOW });
  eq(out.length, 1, "one entry");
  eq(out[0].messageId, "m1", "message id");
  eq(out[0].status, "completed", "status");
  eq(out[0].archivedAt, NOW - 60 * 1000, "handled time");
  eq(out[0].email.subject, "Policy for CA 1234 AB", "email kept");
});

check("the store shape { email, at, status } is accepted too", () => {
  const list = [
    {
      email: archived("m2"),
      seenAt: NOW - 5000,
      at: NOW - 1000,
      status: "dismissed",
    },
  ];
  const out = emailArchiveEntries(list, { now: NOW });
  eq(out.length, 1, "one entry");
  eq(out[0].status, "dismissed", "status");
  eq(out[0].archivedAt, NOW - 1000, "handled time");
});

check("waiting emails, useless items and duplicates are skipped", () => {
  const out = emailArchiveEntries(
    [
      archived("m1", { archivedStatus: "waiting" }),
      archived("m2", { archivedAt: NOW - 2000 }),
      archived("m2", { archivedAt: NOW - 1000 }),
      archived("", {}),
      null,
      { subject: "no message id" },
    ],
    { now: NOW }
  );
  eq(out.length, 1, "only the duplicate collapsed survivor");
  eq(out[0].messageId, "m2", "message id");
  eq(out[0].archivedAt, NOW - 2000, "the first copy wins");
});

check("emails still live on the dashboard (or in the outbox) are skipped", () => {
  const out = emailArchiveEntries(
    [archived("m1"), archived("m2"), archived("m3")],
    { now: NOW, skipIds: new Set(["m1", "m3"]) }
  );
  eq(out.map((item) => item.messageId), ["m2"], "only the unhandled one");
  // An array works as well as a Set.
  eq(
    emailArchiveEntries([archived("m1")], { now: NOW, skipIds: ["m1"] }).length,
    0,
    "array of ids"
  );
});

check("newest handled first", () => {
  const out = emailArchiveEntries(
    [
      archived("old", { archivedAt: NOW - 60 * 60 * 1000 }),
      archived("new", { archivedAt: NOW - 60 * 1000 }),
      archived("middle", { archivedAt: NOW - 10 * 60 * 1000 }),
    ],
    { now: NOW }
  );
  eq(out.map((item) => item.messageId), ["new", "middle", "old"], "sorted");
});

check("entries older than a day are dropped", () => {
  const out = emailArchiveEntries(
    [
      archived("fresh", { archivedAt: NOW - DAY_MS + 1000 }),
      archived("stale", { archivedAt: NOW - DAY_MS - 1000 }),
    ],
    { now: NOW }
  );
  eq(out.map((item) => item.messageId), ["fresh"], "default max age");
  eq(
    emailArchiveEntries([archived("m1", { archivedAt: NOW - 120 * 1000 })], {
      now: NOW,
      maxAgeMs: 60 * 1000,
    }).length,
    0,
    "custom max age"
  );
});

check("the status maps to its translation key", () => {
  eq(emailArchiveStatusKey("completed"), "email.archiveCompleted", "completed");
  eq(emailArchiveStatusKey("dismissed"), "email.archiveDismissed", "dismissed");
  eq(emailArchiveStatusKey("read"), "email.archiveRead", "read");
  eq(emailArchiveStatusKey("something-new"), "email.archiveRead", "fallback");
  eq(emailArchiveStatusKey(""), "email.archiveRead", "empty");
});

check("the body preview is one trimmed line, cut at a word", () => {
  eq(
    emailArchiveSnippet("  Please issue\n a policy\tfor 1234 AB.\n"),
    "Please issue a policy for 1234 AB.",
    "whitespace collapsed"
  );
  eq(emailArchiveSnippet("Short body"), "Short body", "short body kept");
  eq(emailArchiveSnippet(""), "", "empty");
  eq(emailArchiveSnippet(null), "", "null");
  const long = "Please issue a policy for car CA 1234 AB and send it back today.";
  const cut = emailArchiveSnippet(long, 20);
  eq(cut.length <= 21, true, "cut near the limit");
  eq(cut.endsWith("…"), true, "ellipsis");
  eq(long.startsWith(cut.slice(0, -1)), true, "cut on a word");
});

check("archived emails stay searchable by subject, sender and body", () => {
  const [entry] = emailArchiveEntries([archived("m1")], { now: NOW });
  const card = { emails: [entry.email] };
  eq(emailCardMatchesSearch(card, "1234"), true, "subject");
  eq(emailCardMatchesSearch(card, "broker@example.com"), true, "sender");
  eq(emailCardMatchesSearch(card, "issue a policy"), true, "body");
  eq(emailCardMatchesSearch(card, "tractor"), false, "no match");
});

check("a missing or non-array list is empty", () => {
  eq(emailArchiveEntries(null, { now: NOW }), [], "null");
  eq(emailArchiveEntries(undefined, { now: NOW }), [], "undefined");
  eq(emailArchiveEntries({ messageId: "m1" }, { now: NOW }), [], "object");
});

// --- the copy kept on this PC (search works before the socket answers) ------

check("the archive is cached locally and read back searchable", () => {
  const storage = memoryStorage();
  const saved = emailArchiveCacheSave(
    storage,
    [
      archived("m1"),
      archived("m2", {
        archivedAt: NOW - 5 * 60 * 1000,
        archivedStatus: "dismissed",
      }),
    ],
    { now: NOW }
  );
  eq(saved, 2, "both entries written");

  const loaded = emailArchiveCacheLoad(storage, { now: NOW });
  eq(
    loaded.map((entry) => entry.messageId),
    ["m1", "m2"],
    "newest first"
  );
  eq(loaded[0].status, "completed", "status kept");
  eq(loaded[1].status, "dismissed", "dismissed kept");
  eq(loaded[0].archivedAt, NOW - 60 * 1000, "handled time kept");
  eq(
    emailCardMatchesSearch({ emails: [loaded[1].email] }, "1234"),
    true,
    "the cached email still matches the search"
  );
});

check("the cached copy still honours the one-day window", () => {
  const storage = memoryStorage();
  emailArchiveCacheSave(
    storage,
    [archived("fresh", { archivedAt: NOW }), archived("gone", { archivedAt: NOW })],
    { now: NOW }
  );
  // A cache read a day later must not show yesterday's mail: the same prune the
  // live payload gets runs on the way out.
  eq(
    emailArchiveCacheLoad(storage, { now: NOW + DAY_MS + 1000 }).length,
    0,
    "expired"
  );
  eq(
    emailArchiveCacheLoad(storage, { now: NOW + DAY_MS - 1000 }).length,
    2,
    "still fresh"
  );
});

check("only the newest entries are kept", () => {
  const storage = memoryStorage();
  const list = ["old", "middle", "new"].map((id, i) =>
    archived(id, { archivedAt: NOW - (3 - i) * 60 * 1000 })
  );
  eq(emailArchiveCacheSave(storage, list, { now: NOW, limit: 2 }), 2, "capped");
  eq(
    emailArchiveCacheLoad(storage, { now: NOW }).map((entry) => entry.messageId),
    ["new", "middle"],
    "the two most recent"
  );
});

check("a long body is cut when cached, so the quota is never filled", () => {
  const storage = memoryStorage();
  const long = "x".repeat(9000);
  emailArchiveCacheSave(storage, [archived("m1", { body: long })], {
    now: NOW,
  });
  const [entry] = emailArchiveCacheLoad(storage, { now: NOW });
  // Same value as EMAIL_ARCHIVE_CACHE_BODY_LIMIT in renderer/emailArchive.js
  // (a top-level `const` is not exposed on the vm context).
  eq(entry.email.body.length, 4000, "body trimmed");
  eq(emailCardMatchesSearch({ emails: [entry.email] }, "xxxxxxx"), true, "searchable");
});

check("a full or disabled storage never breaks the dashboard", () => {
  const full = {
    getItem: () => null,
    setItem: () => {
      throw new Error("quota");
    },
    removeItem: () => {},
  };
  eq(emailArchiveCacheSave(full, [archived("m1")], { now: NOW }), 0, "save reports 0");
  const broken = {
    getItem: () => {
      throw new Error("denied");
    },
  };
  eq(emailArchiveCacheLoad(broken), [], "load is empty");
  eq(emailArchiveCacheLoad(null), [], "no storage");
  eq(emailArchiveCacheSave(undefined, [archived("m1")]), 0, "no storage on save");
});

check("an unreadable cache is ignored", () => {
  const storage = memoryStorage();
  storage.setItem("emailArchiveCache", "{not json");
  eq(emailArchiveCacheLoad(storage, { now: NOW }), [], "corrupt copy");
  storage.setItem("emailArchiveCache", "{}");
  eq(emailArchiveCacheLoad(storage, { now: NOW }), [], "not a list");
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
