"use strict";
// Splitting an upright certificate page into its two panels, along the thick
// blue spine printed between them.
//
// The certificate prints two panels side by side: the vehicle's data on the
// left and the owner / notary / document number on the right, with a thick
// blue spine bar between them. The spine is the one blue band that runs from
// top to bottom of the page's interior near the middle - the same blue rule
// src/scanOrient.js uses for the outer outline finds it.
//
// A picture with NO middle spine is not split: it is a single-page document,
// and the caller treats it as one page (the reason says why). There is no
// fallback to the geometric middle: a page that is not the two-panel
// certificate must not be cut in half.
//
// Pure pixels on { width, height, data } (BGRA, the byte order Electron's
// nativeImage.toBitmap()/createFromBitmap() use on Windows), so plain-Node
// tests drive it (see test/client/scanSplit.test.cjs).
import { BLUE_MIN_B, BLUE_MIN_BR, BLUE_MIN_BG } from "./scanOrient.js";

// ---------------------------------------------------------------------------
// Tunables
// ---------------------------------------------------------------------------
// The spine sits near the middle of the page, so only the central window is
// searched: the outer blue border never counts. The vertical share keeps the
// top and bottom border out of the scan.
const WINDOW_X0 = 0.25;
const WINDOW_X1 = 0.75;
const WINDOW_Y0 = 0.12;
const WINDOW_Y1 = 0.88;

// The spine is the one blue band spanning the interior height: at least 80 % of
// the scanned rows. A column belongs to the band from 20 % coverage up, and
// internal gaps up to 12 px are bridged (a bright fold stripe can fade a few
// columns inside the band). A band narrower than 8 px is an ink streak; wider
// than 12 % of the page is not a spine either.
const SPINE_MIN_COVERAGE = 0.8;
const SPINE_COLUMN_SHARE = 0.2;
const SPINE_GAP = 12;
const SPINE_MIN_WIDTH = 8;
const SPINE_MAX_SHARE = 0.12;

const isBlue = (data, i) => {
  const b = data[i];
  return b > BLUE_MIN_B && b - data[i + 2] > BLUE_MIN_BR && b - data[i + 1] > BLUE_MIN_BG;
};

/**
 * The middle blue spine of an upright page: the thick, full-height blue band
 * between the two panels. Returns { found, reason } and, when found, the band's
 * pixel columns [x0, x1] (inclusive), its width, the share of scanned rows it
 * spans (`coverage`) and its centre in continuous coordinates (pixel i spans
 * [i, i + 1], so the centre is (x0 + x1 + 1) / 2).
 */
export function findMiddleSpine(image) {
  const { width: W, height: H, data } = image || {};
  if (!W || !H || !data) {
    throw new Error("findMiddleSpine needs a picture: { width, height, data }");
  }
  const x0 = Math.floor(W * WINDOW_X0);
  const x1 = Math.ceil(W * WINDOW_X1);
  const y0 = Math.floor(H * WINDOW_Y0);
  const y1 = Math.ceil(H * WINDOW_Y1);
  const rows = y1 - y0;
  const cols = x1 - x0;
  if (rows < 10 || cols < 10) return { found: false, coverage: 0, reason: "too-small" };

  // Blue coverage of every column in the central window.
  const counts = new Int32Array(cols);
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      if (isBlue(data, (y * W + x) * 4)) counts[x - x0] += 1;
    }
  }
  let peak = 0;
  let peakCol = 0;
  for (let c = 0; c < cols; c += 1) {
    if (counts[c] > peak) {
      peak = counts[c];
      peakCol = c;
    }
  }
  const coverage = rows > 0 ? peak / rows : 0;
  if (peak === 0 || coverage < SPINE_MIN_COVERAGE) {
    return { found: false, coverage: coverage, reason: "no-spine" };
  }

  // The band around the peak: columns carrying at least SPINE_COLUMN_SHARE of
  // the interior rows, bridging internal gaps up to SPINE_GAP px wide.
  const qualified = rows * SPINE_COLUMN_SHARE;
  let start = peakCol;
  let end = peakCol;
  let gap = 0;
  for (let c = peakCol - 1; c >= 0; c -= 1) {
    if (counts[c] >= qualified) {
      start = c;
      gap = 0;
    } else {
      gap += 1;
      if (gap > SPINE_GAP) break;
    }
  }
  gap = 0;
  for (let c = peakCol + 1; c < cols; c += 1) {
    if (counts[c] >= qualified) {
      end = c;
      gap = 0;
    } else {
      gap += 1;
      if (gap > SPINE_GAP) break;
    }
  }
  const bandX0 = x0 + start;
  const bandX1 = x0 + end;
  const bandWidth = bandX1 - bandX0 + 1;
  if (bandWidth < SPINE_MIN_WIDTH) {
    return { found: false, coverage: coverage, width: bandWidth, reason: "band-too-thin" };
  }
  if (bandWidth > W * SPINE_MAX_SHARE) {
    return { found: false, coverage: coverage, width: bandWidth, reason: "band-too-wide" };
  }
  return {
    found: true,
    reason: "",
    x0: bandX0,
    x1: bandX1,
    width: bandWidth,
    coverage: coverage,
    center: (bandX0 + bandX1 + 1) / 2,
  };
}

/**
 * Splits an upright certificate page at its middle blue spine:
 *
 *   { ok: true, cut, spine, left, right }
 *
 * `left` (the vehicle panel) is columns [0, cut) and `right` (the owner /
 * notary panel) columns [cut, width): `left.width + right.width === width`.
 *
 * When no middle spine is found the page is NOT cut - it is a single-page
 * document:
 *
 *   { ok: false, reason, spine }
 */
export function splitScan(image) {
  const { width: W, height: H, data } = image || {};
  if (!W || !H || !data) {
    throw new Error("splitScan needs a picture: { width, height, data }");
  }
  const spine = findMiddleSpine(image);
  if (!spine.found) {
    return { ok: false, reason: spine.reason || "no-spine", spine };
  }
  // The cut is the spine's centre line, nudged to a pixel boundary.
  const cut = Math.round(spine.center);
  if (cut < 1 || cut > W - 1) {
    return { ok: false, reason: "cut-outside-page", spine };
  }
  const copyColumns = (from, to) => {
    const width = to - from;
    const out = new Uint8Array(width * H * 4);
    for (let y = 0; y < H; y += 1) {
      const rowStart = (y * W + from) * 4;
      out.set(data.subarray(rowStart, rowStart + width * 4), y * width * 4);
    }
    return { width: width, height: H, data: out };
  };
  return {
    ok: true,
    reason: "",
    cut: cut,
    spine: spine,
    left: copyColumns(0, cut),
    right: copyColumns(cut, W),
  };
}
