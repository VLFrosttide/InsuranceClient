"use strict";

// The conversation and the files of a broker request, as the office client shows
// them.
//
// A request lives on the server with its whole thread (`messages`, oldest first)
// and its files (`documents`, metadata only). `lastMessage` repeats the newest
// one, and `seenByOfficeAt` says when the office last opened the request - the
// server clears it whenever the BROKER writes, so the two are enough to know
// whether a card carries something nobody has read yet. The request's OWN
// opening message is never news: the card itself is the arrival (see
// requestHasBrokerReply).
//
// Everything here is pure: no DOM and no network, so the rules can be tested
// (test/client/requestMessages.test.cjs) and both pages share them - the
// dashboard builds its cards with them and the add-insurance form builds the
// side panel and the conversation with them.
//
// requestInfo.js (the [Broker info] block) is loaded on the same pages; the
// `typeof` guard keeps these helpers usable on their own, in the tests.

/** Whether one message of the thread was written by the office. */
function requestMessageIsEmployee(message) {
  return Boolean(message) && String(message.direction || "") === "employee";
}

/**
 * Epoch ms of one timestamp, or 0 when it is missing or unusable.
 *
 * @param {*} value  Epoch ms, Date or an ISO / local date string.
 * @returns {number}
 */
function requestMessageTime(value) {
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : 0;
  }
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  const ms = Date.parse(
    String(value === undefined || value === null ? "" : value).trim()
  );
  return Number.isFinite(ms) ? ms : 0;
}

/**
 * One message as the conversation shows it.
 *
 * The broker's OPENING message is the request's own body: it repeats the client
 * info block that the panel shows on its own, so only its own words belong in
 * the conversation (see requestMessageText in requestInfo.js). Every later
 * message is already just what was typed.
 */
function requestOwnWords(message) {
  const text = String((message && message.text) || "");
  if (requestMessageIsEmployee(message)) return text;
  if (typeof requestMessageText === "function") return requestMessageText(text);
  return text.trim();
}

/**
 * The conversation of a request, oldest first, as the office reads it.
 *
 * @param {Object} request  A request with its `messages`.
 * @returns {Array<{direction: string, author: string, at: *, text: string}>}
 */
function requestConversationEntries(request) {
  const messages = Array.isArray(request && request.messages)
    ? request.messages
    : [];
  const entries = [];
  for (const message of messages) {
    const text = requestOwnWords(message).trim();
    if (!text) continue;
    entries.push({
      direction: requestMessageIsEmployee(message) ? "employee" : "client",
      author: String((message && message.author) || ""),
      at: (message && message.at) || null,
      text,
    });
  }
  return entries;
}

/**
 * Whether the office has not read the broker's newest message yet.
 *
 * A card with an unread message is highlighted: it is a question the broker is
 * waiting on, and nothing else on the dashboard would announce it. Opening the
 * request clears it (the server stamps SeenByOfficeAt, and the dashboard marks
 * the card as read at once).
 *
 * Only a message written AFTER the request was sent counts. The request's own
 * opening body is its `lastMessage` the moment it arrives, and that is not a
 * "new message" - the card itself is the arrival, so it keeps its plain request
 * chip until the broker writes again (requestHasBrokerReply).
 *
 * @param {Object} request  A request as the server returns it.
 * @returns {boolean}
 */
function requestUnreadForOffice(request) {
  const last = request && request.lastMessage;
  if (!last || requestMessageIsEmployee(last)) return false;
  const lastAt = requestMessageTime(last.at);
  if (!lastAt) return false;
  // The request's own opening message is not news: nothing has arrived on top
  // of the request yet, so there is nothing to announce.
  if (!requestHasBrokerReply(request)) return false;
  const seenAt = requestMessageTime(request.seenByOfficeAt);
  return !seenAt || seenAt < lastAt;
}

/** Epoch ms of the broker's newest message; 0 when the office wrote last. */
function requestBrokerMessageAt(request) {
  const last = request && request.lastMessage;
  if (!last || requestMessageIsEmployee(last)) return 0;
  return requestMessageTime(last.at);
}

/**
 * Whether the broker wrote on a request AFTER sending it - a reply or a new
 * message, as opposed to the request's own opening body.
 *
 * Such a card is marked with the email reply's amber edge AS WELL AS its violet
 * request mark: the card is still a request, and the amber says the broker has
 * written on it since it arrived.
 *
 * The thread's first entry is the request's own body, so a second entry means a
 * follow-up. When the list is not sent, the request's own timestamps answer
 * instead.
 *
 * @param {Object} request  A request as the server returns it.
 * @returns {boolean}
 */
function requestHasBrokerReply(request) {
  const last = request && request.lastMessage;
  if (!last || requestMessageIsEmployee(last)) return false;
  const lastAt = requestMessageTime(last.at);
  if (!lastAt) return false;
  const messages = Array.isArray(request && request.messages)
    ? request.messages
    : [];
  if (messages.length > 1) return true;
  const sentAt = requestMessageTime(request && request.createdAt);
  return sentAt > 0 && lastAt > sentAt;
}

/**
 * Whether `next` carries a message from the BROKER that `previous` did not: the
 * card was already on screen and the broker has just written on it.
 *
 * That is the one thing the dashboard has to announce - a bump on a request the
 * employee is working. The office's own answer needs none: the employee who
 * wrote it knows, and a card that merely carries an older answer is not news.
 *
 * @param {Object} previous  The request the card was built from.
 * @param {Object} next      The request that just arrived.
 * @returns {boolean}
 */
function requestBrokerMessageArrivedSince(previous, next) {
  const before = requestBrokerMessageAt(previous);
  const after = requestBrokerMessageAt(next);
  return after > 0 && after > before;
}

/**
 * Which side is changing the request right now: "office", "broker" or null.
 *
 * A request is LEASED while somebody works on it (see the server's
 * db/brokerRequests.js): the office takes it when it opens the form, the broker
 * when it opens a pending card to correct it. The lease is short and is renewed
 * by its holder, so one that has run out means nobody is working on it any more -
 * it must never keep the other side waiting.
 *
 * @param {Object} request  A request as the server returns it.
 * @param {number} [now]    Epoch ms; defaults to Date.now().
 * @returns {"office"|"broker"|null}
 */
function requestClaimSide(request, now) {
  const side = String((request && request.claimedBy) || "")
    .trim()
    .toLowerCase();
  if (side !== "office" && side !== "broker") return null;
  const expiry = requestMessageTime(request && request.claimExpiresAt);
  // No usable lease stamp: treat it as nobody. Staying blocked for ever because
  // of a broken payload would be worse than an occasional double start.
  if (!expiry) return null;
  const at = Number.isFinite(now) ? now : Date.now();
  return expiry > at ? side : null;
}

/**
 * Whether the BROKER is editing this request right now: an employee must not
 * start on it, because what the broker sends may change under them.
 */
function requestClaimedByBroker(request, now) {
  return requestClaimSide(request, now) === "broker";
}

/**
 * Whether the OFFICE is working on it (the form is open somewhere): the broker
 * cannot correct, withdraw or delete it until that is finished.
 */
function requestClaimedByOffice(request, now) {
  return requestClaimSide(request, now) === "office";
}

/**
 * Whether SOMEBODY is working on the request right now - an employee in the
 * office form, or the broker correcting it on their own client.
 *
 * A claimed request is not queue work: its card is parked in the dashboard's
 * low-priority block (bottom right), exactly like an answered email card, and
 * comes back to the queue the moment the lease is given back. The side does not
 * matter here - only that the details may change under whoever opens it.
 *
 * @param {Object} request  A request as the server returns it.
 * @param {number} [now]    Epoch ms; defaults to Date.now().
 * @returns {boolean}
 */
function requestClaimedByAnyone(request, now) {
  return requestClaimSide(request, now) !== null;
}


/** Epoch ms of the newest message of any kind; 0 when the request has none. */
function requestNewestMessageAt(request) {
  const messages = Array.isArray(request && request.messages)
    ? request.messages
    : [];
  let newest = 0;
  for (const message of messages) {
    const at = requestMessageTime(message && message.at);
    if (at > newest) newest = at;
  }
  if (newest) return newest;
  const last = request && request.lastMessage;
  return requestMessageTime(last && last.at);
}

/**
 * One line of text, whitespace collapsed, cut at `max` characters with an
 * ellipsis. Used for a preview; never for what is sent.
 *
 * @param {*} text
 * @param {number} [max]
 * @returns {string}
 */
function requestMessageSnippet(text, max) {
  const limit = Number.isFinite(max) && max > 0 ? Math.floor(max) : 120;
  const clean = String(text === undefined || text === null ? "" : text)
    .replace(/\s+/g, " ")
    .trim();
  if (clean.length <= limit) return clean;
  return clean.slice(0, Math.max(limit - 1, 1)).trimEnd() + "…";
}

/**
 * The broker's newest words, on one line and short enough for a card.
 * Empty when the office wrote last.
 *
 * @param {Object} request
 * @param {number} [max]  Characters to keep (default 120).
 * @returns {string}
 */
function requestBrokerMessageText(request, max) {
  const last = request && request.lastMessage;
  if (!last || requestMessageIsEmployee(last)) return "";
  return requestMessageSnippet(last.text, max);
}

// The extensions a browser can show as a picture. The broker's client sends the
// browser's mime type, which is application/octet-stream for some uploads, so
// the file name is the fallback a preview has to rely on.
const REQUEST_IMAGE_EXTENSIONS = [
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "bmp",
  "heic",
  "heif",
  "tif",
  "tiff",
];

const REQUEST_IMAGE_MIME_BY_EXTENSION = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  heic: "image/heic",
  heif: "image/heif",
  tif: "image/tiff",
  tiff: "image/tiff",
};

/** The lower-case extension of a file name, or "". */
function requestDocumentExtension(document) {
  const name = String((document && document.filename) || "").toLowerCase();
  const dot = name.lastIndexOf(".");
  if (dot < 0 || dot === name.length - 1) return "";
  return name.slice(dot + 1);
}

/**
 * Whether a document can be PREVIEWED as a picture. A PDF or a spreadsheet is a
 * file to open, not a preview, even when its mime type is unhelpful.
 *
 * @param {{filename?: string, mimeType?: string}} document
 * @returns {boolean}
 */
function requestDocumentIsImage(document) {
  const mime = String((document && document.mimeType) || "").toLowerCase();
  if (mime.startsWith("image/")) return true;
  return REQUEST_IMAGE_EXTENSIONS.includes(requestDocumentExtension(document));
}

/**
 * Whether a document is a PDF. The server renders a PDF's first page to a
 * picture for the preview (see getAttachment on the mail side), so a PDF can
 * show a thumbnail like a photo even though the file itself is a PDF.
 *
 * @param {{filename?: string, mimeType?: string}} document
 * @returns {boolean}
 */
function requestDocumentIsPdf(document) {
  const mime = String((document && document.mimeType) || "").toLowerCase();
  if (mime === "application/pdf") return true;
  return requestDocumentExtension(document) === "pdf";
}

/**
 * The mime type to build a picture's data URL with: the upload's own when it is
 * an image, otherwise the one its extension stands for.
 */
function requestDocumentImageMime(document) {
  const mime = String((document && document.mimeType) || "").toLowerCase();
  if (mime.startsWith("image/")) return mime;
  return (
    REQUEST_IMAGE_MIME_BY_EXTENSION[requestDocumentExtension(document)] ||
    "image/jpeg"
  );
}
