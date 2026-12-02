"use strict";

// Pure, DOM-free helpers for the search bar of the Requests tab.
//
// The bar behaves exactly like the one on the office client's email cards: the
// page joins the text of every card it currently shows (subject, message, the
// policy fields, the file names and the office's answer) and these helpers
// decide whether a card matches what the broker typed.
//
// Kept in a separate <script> so the same code runs in the page and in the Node
// test harness (test/client/requestsSearch.test.cjs).
//
// Matching is literal and case-insensitive: every word of the input must occur
// somewhere in the card's text, in any order. A blank input matches everything.

function requestsSearchNormalize(value) {
  return String(value === undefined || value === null ? "" : value)
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function requestsSearchTokens(query) {
  return Array.from(
    new Set(requestsSearchNormalize(query).split(" ").filter(Boolean))
  );
}

function requestsSearchMatches(haystack, query) {
  const tokens = requestsSearchTokens(query);
  if (tokens.length === 0) return true;
  const text = requestsSearchNormalize(haystack);
  return tokens.every((token) => text.includes(token));
}

/**
 * Every searchable text of one request: the subject, the broker's message, the
 * policy details it carries, the file names and the newest answer.
 *
 * @param {Object} request  A request as the server returns it.
 * @returns {string}
 */
function requestSearchText(request) {
  if (!request) return "";
  const fields = request.fields || {};
  const parts = [
    request.subject,
    request.body,
    fields.carNumber,
    fields.policyNumber,
    fields.blancNumber,
    fields.duration,
    fields.vehicleType,
    fields.startDate,
    fields.currency,
    request.lastMessage && request.lastMessage.text,
    request.handledByName,
  ];
  for (const document of request.documents || []) {
    if (document) parts.push(document.filename);
  }
  return parts
    .filter((part) => part !== undefined && part !== null && part !== "")
    .join("\n");
}

/**
 * Whether one request card matches the search input.
 *
 * @param {Object} request
 * @param {*} query
 * @returns {boolean}
 */
function requestMatchesSearch(request, query) {
  if (requestsSearchTokens(query).length === 0) return true;
  return requestsSearchMatches(requestSearchText(request), query);
}
