"use strict";

// Pure, DOM-free helpers for the decided broker requests on the dashboard.
//
// A request sent from the BrokerClient is part of the queue while it is pending:
// its card sits on the dashboard next to the unread emails (see WorkPage.js).
// Once the office decides it - the policy is saved (approved) or the card's X
// declines it (rejected) - the card must leave the queue. It then follows the
// same rule as a handled email (see emailArchive.js):
//
//   * it stays HIDDEN but SEARCHABLE for the rest of the day it belongs to;
//   * the moment the date changes it drops off the search list as well, so the
//     dashboard never accumulates yesterday's decisions.
//
// "The day it belongs to" is the day the request arrived or the day it was
// decided, so a request that waited overnight (pending requests stay on the
// dashboard for as long as it takes) does not become unsearchable the second it
// is finally handled. Nothing survives the following date change either way.
//
// Kept in a separate classic <script> so the exact same code runs in the
// dashboard (WorkPage.js) and in the Node test harness
// (test/client/requestsArchive.test.cjs).

// How a request's card has to be treated right now.
const REQUEST_CARD_QUEUE = "queue";
const REQUEST_CARD_ARCHIVED = "archive";
const REQUEST_CARD_EXPIRED = "expired";

/**
 * The local calendar day of a timestamp, as "2026-12-05".
 *
 * The server sends the request times as ISO strings (UTC); the office works in
 * local time, so the timestamp is converted to local time first and its date
 * part is what counts. An unusable `value` falls back to `fallback` (epoch ms,
 * e.g. "now") and an unusable fallback yields "".
 *
 * @param {*} value  Epoch ms, Date or an ISO / local date string.
 * @param {number} [fallback]  Epoch ms used when `value` cannot be read.
 * @returns {string}  "YYYY-MM-DD", or "" when neither is usable.
 */
function requestArchiveDayKey(value, fallback) {
  let ms = NaN;
  if (value instanceof Date) {
    ms = value.getTime();
  } else if (typeof value === "number") {
    ms = value;
  } else {
    ms = Date.parse(
      String(value === undefined || value === null ? "" : value).trim()
    );
  }
  if (!Number.isFinite(ms)) {
    if (!Number.isFinite(fallback)) return "";
    ms = fallback;
  }
  const date = new Date(ms);
  if (!Number.isFinite(date.getTime())) return "";
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * Whether the office has decided the request: anything but "pending" counts
 * (approved, rejected, or withdrawn by the broker). A payload without a status
 * is treated as pending, so an older answer can never hide a live card.
 *
 * @param {Object} request
 * @returns {boolean}
 */
function requestIsDecided(request) {
  const status = String((request && request.status) || "")
    .trim()
    .toLowerCase();
  return status !== "" && status !== "pending";
}

/**
 * When the request left the queue (epoch ms): the decision time when the server
 * sends one, otherwise the last change, otherwise its arrival. 0 when the
 * request carries no usable time at all.
 *
 * @param {Object} request
 * @returns {number}
 */
function requestArchiveAt(request) {
  if (!request) return 0;
  const values = [
    request.statusChangedAt,
    request.updatedAt,
    request.createdAt,
  ];
  for (const value of values) {
    const ms =
      value instanceof Date ? value.getTime() : Date.parse(String(value ?? ""));
    if (Number.isFinite(ms)) return ms;
  }
  return 0;
}

/**
 * How the request's card has to be treated right now.
 *
 *   "queue"    a pending request: it is worked from the dashboard;
 *   "archive"  decided, and its day is still today: the card is hidden from the
 *              queue but stays searchable until the date changes;
 *   "expired"  decided on an earlier day: it is not on the dashboard at all any
 *              more, not even in the search.
 *
 * A decided request whose timestamps are unusable cannot be proven to belong to
 * an earlier day, so it is kept (hidden and searchable) instead of being
 * dropped: the server always sends `createdAt`, and losing a decision over a
 * broken payload would be worse than showing it. The `now` fallback keeps such a
 * card from ever being mistaken for yesterday's.
 *
 * @param {Object} request  A request as the server returns it.
 * @param {{now?: number}} [options]
 * @returns {"queue"|"archive"|"expired"}
 */
function requestCardState(request, options) {
  const opts = options || {};
  const now = Number.isFinite(opts.now) ? opts.now : Date.now();
  if (!requestIsDecided(request)) return REQUEST_CARD_QUEUE;

  const today = requestArchiveDayKey(now);
  if (requestArchiveDayKey(request.createdAt, now) === today) {
    return REQUEST_CARD_ARCHIVED;
  }
  const decidedDay = requestArchiveDayKey(
    request.statusChangedAt || request.updatedAt,
    now
  );
  return decidedDay === today ? REQUEST_CARD_ARCHIVED : REQUEST_CARD_EXPIRED;
}
