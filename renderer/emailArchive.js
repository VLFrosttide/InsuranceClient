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
