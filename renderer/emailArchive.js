"use strict";

// Pure, DOM-free helpers for the "today's archive" of the email tab.
//
// The server keeps every email it saw during the day after the email leaves the
// unread pool (completed, dismissed or read outside the app) - see
// InsuranceServer/Mail/mailStore.js (listDailyArchive). Those emails are sent
// beside the live cards in the `list_emails` answer, on the `archived` field.
// They can no longer be claimed (the server dropped them from its pool), so the
// dashboard shows them read-only, and only while the worker searches: the
// archive exists for looking an email up later, not for working the queue.
//
// Kept in a separate classic <script> so the exact same code runs in the
// dashboard (WorkPage.js) and in the Node test harness
// (test/client/emailArchive.test.cjs).

// The server prunes its archive after a day; mirror that here so a stale
// payload (or a long-running window) cannot show yesterday's mail.
const EMAIL_ARCHIVE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/**
 * Normalize the two shapes the archive can arrive in into one entry:
 *   - the WebSocket payload: the email itself plus `archivedAt` /
 *     `archivedStatus` (see Users/websocket.js, list_emails)
 *   - the store entry: `{ email, seenAt, status, at }` (mailStore.js)
 *
 * @param {*} item
 * @returns {{email: object, status: string, at: number}|null}
 */
function emailArchiveNormalize(item) {
  if (!item || typeof item !== "object") return null;
  const email =
    item.email && item.email.messageId ? item.email : item.messageId ? item : null;
  if (!email) return null;
  const status = String(
    item.archivedStatus || item.status || email.archivedStatus || ""
  ).trim();
  const rawAt = Number(
    item.archivedAt || item.at || email.archivedAt || email.at
  );
  return { email, status, at: rawAt };
}

/**
 * The emails of the day's archive that may be shown right now.
 *
 * Entries without a message id are skipped, duplicates are collapsed (the same
 * Gmail message id can appear on two inboxes), emails that are still live on
 * the dashboard or queued in the outbox are skipped (`skipIds`), entries still
 * marked "waiting" are skipped (they are live cards, not archive), and anything
 * older than `maxAgeMs` is dropped.
 *
 * @param {Array} list  `archived` from list_emails.
 * @param {{now?: number, maxAgeMs?: number, skipIds?: Set<string>|string[]}} [options]
 * @returns {Array<{messageId: string, email: object, status: string, archivedAt: number}>}
 */
function emailArchiveEntries(list, options) {
  const opts = options || {};
  const now = Number.isFinite(opts.now) ? opts.now : Date.now();
  const maxAgeMs = Number.isFinite(opts.maxAgeMs)
    ? opts.maxAgeMs
    : EMAIL_ARCHIVE_MAX_AGE_MS;
  const skipIds =
    opts.skipIds instanceof Set ? opts.skipIds : new Set(opts.skipIds || []);

  const out = [];
  const seen = new Set();
  for (const item of Array.isArray(list) ? list : []) {
    const normalized = emailArchiveNormalize(item);
    if (!normalized) continue;
    const { email, status } = normalized;
    const messageId = String(email.messageId);
    if (!messageId) continue;
    if (seen.has(messageId) || skipIds.has(messageId)) continue;
    // A waiting email is still on the dashboard as a live card.
    if (status === "waiting") continue;
    const archivedAt =
      Number.isFinite(normalized.at) && normalized.at > 0 ? normalized.at : now;
    if (now - archivedAt > maxAgeMs) continue;

    seen.add(messageId);
    out.push({ messageId, email, status, archivedAt });
  }

  // Newest first: the email handled most recently is the one most likely to be
  // looked up.
  out.sort((a, b) => b.archivedAt - a.archivedAt);
  return out;
}

/**
 * Translation key of an archive status. Unknown/older payloads fall back to the
 * neutral "read" label.
 *
 * @param {string} status  "completed" | "dismissed" | "read"
 * @returns {string}
 */
function emailArchiveStatusKey(status) {
  if (status === "completed") return "email.archiveCompleted";
  if (status === "dismissed") return "email.archiveDismissed";
  return "email.archiveRead";
}

/**
 * A short, single-line preview of an archived email's body. Newlines and tabs
 * become single spaces and a long text is cut at a word boundary, so the
 * read-only card shows what the email was about without growing.
 *
 * @param {*} body
 * @param {number} [max]  Longest preview length (default 180).
 * @returns {string}
 */
function emailArchiveSnippet(body, max) {
  const limit = Number.isFinite(max) && max > 0 ? Math.floor(max) : 180;
  const text = String(body === undefined || body === null ? "" : body)
    .replace(/\s+/g, " ")
    .trim();
  if (text.length <= limit) return text;
  const cut = text.slice(0, limit);
  const space = cut.lastIndexOf(" ");
  return `${space > limit * 0.6 ? cut.slice(0, space) : cut}…`;
}

// ---------------------------------------------------------------------------
// The copy kept on this PC
// ---------------------------------------------------------------------------
// The dashboard keeps today's archive in memory, so the search answers straight
// away while the app is open. This copy is what makes it answer as soon as the
// app starts (before the WebSocket has answered list_emails) and keeps it
// working while the server cannot be reached. It is only ever a cache: every
// list_emails answer replaces it, and the same 24-hour filter runs when it is
// read back, so yesterday's mail can never appear from a stale copy.
//
// The two limits guard the browser's storage quota: only the newest entries are
// kept, and each body is cut down to more than the read-only card shows (its
// 180-character snippet) while still holding enough text for the search to
// match. A cache that cannot be written is dropped silently - losing it may
// never break the dashboard.
const EMAIL_ARCHIVE_CACHE_KEY = "emailArchiveCache";
const EMAIL_ARCHIVE_CACHE_LIMIT = 200;
const EMAIL_ARCHIVE_CACHE_BODY_LIMIT = 4000;

/**
 * Write today's archive to `storage` (window.localStorage in the dashboard).
 *
 * @param {Storage|*} storage  Anything with setItem/removeItem.
 * @param {Array} list  The `archived` payload of list_emails.
 * @param {{now?: number, maxAgeMs?: number, skipIds?: Set<string>|string[],
 *   limit?: number}} [options]
 * @returns {number} How many entries were written (0 when storage refused).
 */
function emailArchiveCacheSave(storage, list, options) {
  if (!storage || typeof storage.setItem !== "function") return 0;
  const opts = options || {};
  const limit =
    Number.isFinite(opts.limit) && opts.limit > 0
      ? Math.floor(opts.limit)
      : EMAIL_ARCHIVE_CACHE_LIMIT;
  const entries = emailArchiveEntries(list, opts).slice(0, limit);

  const items = entries.map((entry) => {
    const email = { ...entry.email };
    if (
      typeof email.body === "string" &&
      email.body.length > EMAIL_ARCHIVE_CACHE_BODY_LIMIT
    ) {
      email.body = email.body.slice(0, EMAIL_ARCHIVE_CACHE_BODY_LIMIT);
    }
    // The shape list_emails sends, so the cache round-trips through the same
    // emailArchiveEntries() filter the live payload goes through.
    return { ...email, archivedAt: entry.archivedAt, archivedStatus: entry.status };
  });

  try {
    storage.setItem(EMAIL_ARCHIVE_CACHE_KEY, JSON.stringify(items));
  } catch (err) {
    // Full or disabled storage: nobody needs this copy, so give the space back
    // and stay on the server's payload.
    try {
      storage.removeItem(EMAIL_ARCHIVE_CACHE_KEY);
    } catch (ignored) {
      // ignore
    }
    return 0;
  }
  return items.length;
}

/**
 * Read the archive cached on this PC, already filtered like a fresh payload.
 *
 * @param {Storage|*} storage
 * @param {{now?: number, maxAgeMs?: number, skipIds?: Set<string>|string[]}} [options]
 * @returns {Array<{messageId: string, email: object, status: string, archivedAt: number}>}
 */
function emailArchiveCacheLoad(storage, options) {
  if (!storage || typeof storage.getItem !== "function") return [];
  let raw;
  try {
    raw = storage.getItem(EMAIL_ARCHIVE_CACHE_KEY);
  } catch (err) {
    return [];
  }
  if (!raw) return [];
  let items;
  try {
    items = JSON.parse(raw);
  } catch (err) {
    return [];
  }
  return emailArchiveEntries(items, options);
}
