"use strict";
// The blank series ("Серия:") the office last used, remembered per branch.
//
// The portal's `border.Series` field is the series of the blank sticker, and a
// branch works through one series for many policies. Unlike the per-visit
// remembered portal values, this one has to survive the visit (and an app
// restart), so it is written to userData. A branch keeps its own value: two
// offices use different blank batches.
//
// Free of Electron (the branch/value are passed in), so it is tested with plain
// Node (test/client/bulinsSeries.test.cjs).

export const MAX_SERIES_LENGTH = 40;

/** Trim/collapse a series; "" means "no series". */
export function normalizeSeries(value) {
  return String(value == null ? "" : value)
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_SERIES_LENGTH);
}

/** Accept the stored shape (and an older bare string) without losing anything. */
export function sanitizeSeriesStore(raw) {
  if (typeof raw === "string") {
    const series = normalizeSeries(raw);
    return { version: 1, byBranch: series ? { "": series } : {} };
  }
  const source = raw && typeof raw === "object" ? raw : {};
  const input =
    source.byBranch && typeof source.byBranch === "object" ? source.byBranch : {};
  const byBranch = {};
  for (const [branch, value] of Object.entries(input)) {
    const key = String(branch || "").slice(0, 200);
    if (
      key === "__proto__" ||
      key === "constructor" ||
      key === "prototype"
    ) {
      continue;
    }
    const series = normalizeSeries(value);
    if (series) byBranch[key] = series;
  }
  return { version: 1, byBranch };
}

/** The series saved for a branch, or "" when there is none. */
export function seriesForBranch(store, branch) {
  const clean = sanitizeSeriesStore(store);
  const key = String(branch || "");
  // An older store (or a visit without a branch) kept one global value; it is
  // still a sensible starting point for a branch that has none of its own.
  return clean.byBranch[key] || clean.byBranch[""] || "";
}

/** A copy of the store with one branch's series set ("" removes it). */
export function setSeriesForBranch(store, branch, value) {
  const clean = sanitizeSeriesStore(store);
  const key = String(branch || "").slice(0, 200);
  if (key === "__proto__" || key === "constructor" || key === "prototype") {
    return clean;
  }
  const series = normalizeSeries(value);
  if (series) clean.byBranch[key] = series;
  else delete clean.byBranch[key];
  return clean;
}
