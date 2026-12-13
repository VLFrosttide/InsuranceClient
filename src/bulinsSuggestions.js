"use strict";
// The small local history behind the Bulins client-name and address
// suggestions. It is written to userData (see BulinsController) and read back
// in the injected page script, so the worker is offered the names and addresses
// they entered before - on this PC only, never on the server.
//
// Kept free of Electron (and of any other import) so it is tested with plain
// Node (test/client/bulinsSuggestions.test.cjs), like ./bulinsScrape.js.

export const MAX_BULINS_SUGGESTIONS = 200;
export const MAX_SUGGESTION_LENGTH = 200;
// A one-character value suggests nothing useful and is usually a half-typed
// name that was left behind.
const MIN_SUGGESTION_LENGTH = 2;

export const SUGGESTION_KINDS = ["names", "addresses"];

/** Collapse the whitespace a pasted address may carry, and bound the value. */
export function normalizeSuggestionValue(value) {
  const text = String(value == null ? "" : value)
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_SUGGESTION_LENGTH);
  return text.length >= MIN_SUGGESTION_LENGTH ? text : "";
}

/**
 * Add one value, newest first, without a case-insensitive duplicate. The same
 * name typed again moves to the top instead of appearing twice.
 */
export function addSuggestion(list, value) {
  const cleaned = normalizeSuggestionValue(value);
  if (!cleaned) return Array.isArray(list) ? list.slice(0, MAX_BULINS_SUGGESTIONS) : [];
  const key = cleaned.toLowerCase();
  const out = (Array.isArray(list) ? list : []).filter((item) => {
    const text = normalizeSuggestionValue(item);
    return text && text.toLowerCase() !== key;
  });
  out.unshift(cleaned);
  return out.slice(0, MAX_BULINS_SUGGESTIONS);
}

/** Clean an array read from disk or from an older payload. */
export function sanitizeSuggestionList(value) {
  const seen = new Set();
  const out = [];
  for (const item of Array.isArray(value) ? value : []) {
    const text = normalizeSuggestionValue(item);
    if (!text) continue;
    const key = text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(text);
    if (out.length >= MAX_BULINS_SUGGESTIONS) break;
  }
  return out;
}

export function emptySuggestionStore() {
  return { names: [], addresses: [] };
}

/** Accept the stored shape and an older bare array without losing anything. */
export function sanitizeSuggestionStore(raw) {
  if (Array.isArray(raw)) {
    return { names: sanitizeSuggestionList(raw), addresses: [] };
  }
  const source = raw && typeof raw === "object" ? raw : {};
  return {
    names: sanitizeSuggestionList(source.names),
    addresses: sanitizeSuggestionList(source.addresses),
  };
}

/**
 * Which history a portal field feeds. The portal's own control names are
 * preferred so a login username (whose label also contains "име") can never be
 * stored as a client name.
 */
export function suggestionKindForTarget(target, controlName) {
  const name = String(controlName || "");
  if (/^border\.ClientFullName$/i.test(name)) return "names";
  if (/^border\.ClientAddress$/i.test(name)) return "addresses";
  if (target === "OwnerName") return "names";
  if (target === "OwnerAddress") return "addresses";
  return "";
}
