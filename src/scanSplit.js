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

// ---------------------------------------------------------------------------
// The two panels cut cleanly off the page (for the panel reader)
// ---------------------------------------------------------------------------
// The certificate's OCR panels are the pages the panel reader was tuned on
// (tools/scantrim.cjs): the outer blue border is measured on the page and cut
// off (stopping `margin` px short of the innermost blue pixel so a cell printed
// right against the border is not clipped), and the WHOLE middle spine band is
// dropped, not just its centre. `splitScan` above cuts at the spine's centre and
// keeps the outer border - that is the whole-page split the scan flow used
// before; `panelCrops` produces the clean left/right panels the grid finder and
// the field readers expect.
const SIDE_SPANS_X = [
  [0.1, 0.42],
  [0.58, 0.9],
];
const SIDE_SPAN_Y = [0.1, 0.9];
const SIDE_STEP = 2;
const BORDER_START_MAX = 6;
const BORDER_GAP = 2;
const BORDER_MIN_SHARE = 0.5;
const BORDER_OUTLIER = 8;
const BORDER_MAX_DEPTH = 40;
const KEEP_MIN_SHARE = 0.6;
export const PANEL_MARGIN = -3;
export const PANEL_SPINE_MARGIN = 2;

// How deep the outer blue band runs on one sampled line of the picture, walking
// in from that side's edge: the band must start within BORDER_START_MAX px and
// is followed inward, bridging gaps up to BORDER_GAP px, to its innermost blue
// pixel. The answer is how many px to cut off that line (0 when no band starts).
function lineDepth(image, side, t, cap) {
  const { width: W, height: H, data } = image;
  let last = -1;
  let gap = 0;
  for (let d = 0; d < cap; d += 1) {
    let x;
    let y;
    if (side === "left") {
      x = d;
      y = t;
    } else if (side === "right") {
      x = W - 1 - d;
      y = t;
    } else if (side === "top") {
      x = t;
      y = d;
    } else {
      x = t;
      y = H - 1 - d;
    }
    if (isBlue(data, (y * W + x) * 4)) {
      last = d;
      gap = 0;
    } else if (last < 0) {
      if (d >= BORDER_START_MAX) break;
    } else {
      gap += 1;
      if (gap > BORDER_GAP) break;
    }
  }
  // Depth index d is blue, so the first clean pixel is at d + 1.
  return last + 1;
}

// The outer blue border of one side of the page, measured over the middle of
// that side (the corners and the middle spine are never sampled). `depth` is
// how many px to cut off that side (0 when no border was found there).
function sideBorder(image, side) {
  const { width: W, height: H } = image;
  const cap = Math.min(BORDER_MAX_DEPTH, Math.floor(Math.min(W, H) / 5));
  const lines = [];
  if (side === "left" || side === "right") {
    const y0 = Math.floor(H * SIDE_SPAN_Y[0]);
    const y1 = Math.ceil(H * SIDE_SPAN_Y[1]);
    for (let y = y0; y < y1; y += SIDE_STEP) lines.push(y);
  } else {
    for (const [share0, share1] of SIDE_SPANS_X) {
      const x0 = Math.floor(W * share0);
      const x1 = Math.ceil(W * share1);
      for (let x = x0; x < x1; x += SIDE_STEP) lines.push(x);
    }
  }
  const depths = [];
  for (const t of lines) {
    const depth = lineDepth(image, side, t, cap);
    if (depth > 0) depths.push(depth - 1);
  }
  const share = lines.length > 0 ? depths.length / lines.length : 0;
  if (depths.length === 0 || share < BORDER_MIN_SHARE) {
    return {
      side: side,
      found: false,
      share: share,
      lines: lines.length,
      linesWithBand: depths.length,
      median: 0,
      max: 0,
      depth: 0,
    };
  }
  depths.sort((a, b) => a - b);
  const median = depths[Math.floor((depths.length - 1) / 2)];
  const max = depths[depths.length - 1];
  const end = max <= median + BORDER_OUTLIER ? max : depths[Math.floor(0.9 * (depths.length - 1))];
  return {
    side: side,
    found: true,
    share: share,
    lines: lines.length,
    linesWithBand: depths.length,
    median: median,
    max: max,
    depth: end + 1,
  };
}

/** The border on all four sides of an upright page. */
export function findPageBorder(image) {
  return {
    left: sideBorder(image, "left"),
    top: sideBorder(image, "top"),
    right: sideBorder(image, "right"),
    bottom: sideBorder(image, "bottom"),
  };
}
// The cut on one axis: the two borders plus the margin, kept inside what the
// page can give up (at least KEEP_MIN_SHARE of the axis stays, and at least 10
// px). A negative margin stops short of the innermost blue pixel.
function panelCuts(depthBefore, depthAfter, size, margin) {
  let before = depthBefore > 0 ? Math.max(0, depthBefore + margin) : 0;
  let after = depthAfter > 0 ? Math.max(0, depthAfter + margin) : 0;
  const min = size * KEEP_MIN_SHARE;
  if (size - before - after < min && before + after > 0) {
    const scale = Math.max(0, (size - min) / (before + after));
    before = Math.floor(before * scale);
    after = Math.floor(after * scale);
  }
  if (size - before - after < 10) return [0, 0];
  return [before, after];
}

// Copies the box { x0, y0, x1, y1 } (x1/y1 exclusive) out of the picture.
function cropBox(image, box) {
  const { width: W, data } = image;
  const width = box.x1 - box.x0;
  const height = box.y1 - box.y0;
  const out = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    const from = ((box.y0 + y) * W + box.x0) * 4;
    out.set(data.subarray(from, from + width * 4), y * width * 4);
  }
  return { width: width, height: height, data: out };
}

/**
 * The two clean panels of an upright certificate page: the outer blue border
 * cut off and the whole middle spine band dropped. Returns
 *
 *   { ok: true, cut, border, spine, leftBox, rightBox, left, right }
 *
 * or, when the page has no middle spine, `{ ok: false, reason, spine, border }`
 * - a single-page document is not cut. `left`/`right` are BGRA pixel pictures
 * ({ width, height, data }), ready for the panel grid finder and the OCR
 * encoder; nothing is written to disk.
 */
export function panelCrops(
  image,
  { margin = PANEL_MARGIN, spineMargin = PANEL_SPINE_MARGIN } = {}
) {
  const { width: W, height: H, data } = image || {};
  if (!W || !H || !data) {
    throw new Error("panelCrops needs a picture: { width, height, data }");
  }
  const cutMargin = Number.isFinite(margin) ? Math.round(margin) : PANEL_MARGIN;
  const gap = Number.isFinite(spineMargin) ? Math.round(spineMargin) : PANEL_SPINE_MARGIN;
  const border = findPageBorder(image);
  const spine = findMiddleSpine(image);
  if (!spine.found) {
    return {
      ok: false,
      reason: spine.reason || "no-spine",
      border: border,
      spine: spine,
      left: null,
      right: null,
    };
  }
  const [cutLeft, cutRight] = panelCuts(border.left.depth, border.right.depth, W, cutMargin);
  const [cutTop, cutBottom] = panelCuts(border.top.depth, border.bottom.depth, H, cutMargin);
  // The whole spine band is dropped: the left panel ends `spineMargin` px
  // before it, the right panel starts as far after it.
  const leftBox = { x0: cutLeft, y0: cutTop, x1: spine.x0 - gap, y1: H - cutBottom };
  const rightBox = { x0: spine.x1 + 1 + gap, y0: cutTop, x1: W - cutRight, y1: H - cutBottom };
  if (
    leftBox.x1 - leftBox.x0 < 10 ||
    rightBox.x1 - rightBox.x0 < 10 ||
    leftBox.y1 - leftBox.y0 < 10
  ) {
    return {
      ok: false,
      reason: "panels-too-small",
      border: border,
      spine: spine,
      leftBox: leftBox,
      rightBox: rightBox,
      left: null,
      right: null,
    };
  }
  return {
    ok: true,
    reason: "",
    cut: Math.round(spine.center),
    border: border,
    spine: spine,
    leftBox: leftBox,
    rightBox: rightBox,
    left: cropBox(image, leftBox),
    right: cropBox(image, rightBox),
  };
}
