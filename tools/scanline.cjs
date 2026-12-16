"use strict";
// Test tool: draw the left panel's grid back over it - a red band 3 px thick on
// every printed horizontal rule and a red band of the same width on the
// vertical rule that splits the split rows in two - so the grid the OCR will be
// given can be eyeballed.
//
//   npx electron tools/scanline.cjs <input folder> <output folder>
//                                   [--share N] [--width N] [--rows N]
//
// Every picture in the input folder (the panels tools/scantrim.cjs wrote) gets a
// copy with the red bands drawn over it: <name>_lines.jpg.
//
// Horizontal rules. A printed rule is one band of ink across the row: a run of
// rows at least `--share` dark whose longest unbroken stretch (a break of up to
// RUN_GAP px bridged) is at least RULE_MIN_RUN of the width. A row of print can
// be just as dark, but its ink is a scatter of strokes, so it fails the band
// test; a run thicker than MAX_LINE_ROWS px is a dark block, not a rule.
//
// The panel is a fixed grid of `--rows` field rows (14), so `--rows - 1` rules,
// printed evenly. The step and the offset are fitted to the rows found on the
// page (the print drifts a little) and a rule is only accepted at an expected
// position: an expected line the strict test missed is looked for again in a
// narrow window round it, and a candidate off the grid is a false positive and
// is dropped.
//
// Vertical dividers. Row 1 (the header) and rows 7 and 8 (MOTOR NO, ŞASE NO) run
// the full width; the other rows (SPLIT_ROWS) are printed in two halves split by
// a vertical rule near the middle of the panel - NOT at the middle: it prints
// about 11 px to the left of it - which is looked for as the column band whose
// ink spans the row's height.
//
// The report (report.md, full numbers and the boxes in plans.json) gives the
// rules (count, how many landed on the grid, recovered, missing, off-grid), the
// fitted step, the rule centres, and the dividers found per split row.
//
// Plain pixels on { width, height, data } (BGRA, the byte order Electron's
// nativeImage.toBitmap()/createFromBitmap() use on Windows), so the detection
// can move into src/ once the results are approved.
const fs = require("fs");
const path = require("path");
const { app, nativeImage } = require("electron");

const PICTURE_EXTENSIONS = new Set([".jpg", ".jpeg", ".png", ".bmp"]);

// Print is dark on warm white paper: a pixel under this luminance counts as ink.
// A rule that came out faint is grey rather than black and its pixels sit in
// the 130-175 band, so the limit is set above the print - the text rows still
// stay under two fifths of a row.
const DARK_LUM = 175;

// A row is part of a printed rule when at least this share of its pixels is ink.
// Text rows stay under a third; the rules print at about two thirds.
const DEFAULT_MIN_SHARE = 0.5;

// A rule is 1-4 px thick; a thicker dark run is a picture or a filled box.
const MAX_LINE_ROWS = 8;

// The left panel is a fixed grid of field rows, printed evenly: 14 rows, so 13
// rules, about 38 px apart on these panels. The spacing and offset are fitted
// to the rows found on each page (the print drifts a little), and a rule is
// only accepted at its expected position - anything else is a false positive.
const PANEL_ROWS = 14;
const LINE_TOL_SHARE = 0.12; // how far a rule may sit from its expected row (share of the step)
const LINE_TOL_MIN = 2; // px
const LATTICE_MIN_STEP = 12; // px, the smallest row height that can be a grid
const LATTICE_MAX_STEP = 100; // px, the largest
const EDGE_INSET = 4; // grid points this close to the top/bottom edge are not rows

// A line the strict test missed is looked for again in a narrow window round
// its expected position, at these lower limits (a rule that is broken or worn).
const RECOVER_SHARE = 0.35;
const RECOVER_RUN = 0.5;

// The panel's rows that are printed in two halves, split by a vertical rule:
// 1-based row numbers (row 1 is the header, rows 7 and 8 - MOTOR NO and ŞASE
// NO - run the full width). The vertical rule is NOT in the middle of the
// panel (it sits about 11 px left of it on these pages), so it is looked for
// near the middle: the column band, inside this share of the width, whose ink
// spans the row's height.
const SPLIT_ROWS = [2, 3, 4, 5, 6, 9, 10, 11, 12, 13, 14];
const DIVIDER_WINDOW = [0.3, 0.7];
const DIVIDER_MIN_COVERAGE = 0.7; // share of the row's height the ink must span
const DIVIDER_MAX_WIDTH = 6; // px, a thicker dark band is not a divider
const DIVIDER_INSET = 2; // px from the rule above and below not sampled

// A rule is ONE band of ink across the row: the longest unbroken stretch (a
// break of up to RUN_GAP px bridged) must reach this share of the width. A row
// of print can be just as dark, but its ink is a scatter of strokes - it stays
// under a third of the width.
const RULE_MIN_RUN = 0.7;
const RUN_GAP = 2;

// The divider is a straight red band, 3 px tall, over the full width.
const DEFAULT_LINE_WIDTH = 3;
const RED_B = 0;
const RED_G = 0;
const RED_R = 255;

// ---------------------------------------------------------------------------
// The rule
// ---------------------------------------------------------------------------
/**
 * The ink profile of every row: `shares[y]` the share of its pixels that are
 * ink, `runs[y]` the longest unbroken stretch of ink on the row (a break of up
 * to RUN_GAP px is bridged) as a share of the width. A printed rule is one long
 * band (100 %); a row of print is a scatter of strokes with the same ink share
 * but no long run (well under a third).
 */
function rowProfiles(image) {
  const { width: W, height: H, data } = image;
  const shares = new Float64Array(H);
  const runs = new Float64Array(H);
  for (let y = 0; y < H; y += 1) {
    let dark = 0;
    let run = 0;
    let gap = 0;
    let best = 0;
    for (let x = 0; x < W; x += 1) {
      const i = (y * W + x) * 4;
      const lum = (data[i + 2] * 299 + data[i + 1] * 587 + data[i] * 114) / 1000;
      if (lum < DARK_LUM) {
        dark += 1;
        run += 1 + gap;
        gap = 0;
        if (run > best) best = run;
      } else if (run > 0) {
        gap += 1;
        if (gap > RUN_GAP) {
          run = 0;
          gap = 0;
        }
      }
    }
    shares[y] = dark / W;
    runs[y] = Math.min(1, best / W);
  }
  return { shares: shares, runs: runs };
}

/**
 * The rows whose ink looks like a rule: each run of rows whose dark share
 * reaches `minShare` and whose ink forms a band at least `minRun` of the width
 * long. A run thicker than MAX_LINE_ROWS px is a dark block (a stamp, a filled
 * box) and a run of print rows has no long band - both land in `rejected`.
 */
function ruleRows(image, { minShare = DEFAULT_MIN_SHARE, minRun = RULE_MIN_RUN } = {}) {
  const { shares, runs } = rowProfiles(image);
  const candidates = [];
  const rejected = [];
  let y = 0;
  while (y < shares.length) {
    if (shares[y] < minShare) {
      y += 1;
      continue;
    }
    let end = y;
    let peak = shares[y];
    let band = runs[y];
    while (end + 1 < shares.length && shares[end + 1] >= minShare) {
      end += 1;
      if (shares[end] > peak) peak = shares[end];
      if (runs[end] > band) band = runs[end];
    }
    const thickness = end - y + 1;
    const row = {
      y0: y,
      y1: end,
      thickness: thickness,
      centre: (y + end + 1) / 2,
      share: peak,
      run: band,
    };
    if (thickness > MAX_LINE_ROWS) {
      rejected.push({ ...row, reason: "block" });
    } else if (band < minRun) {
      rejected.push({ ...row, reason: "no-band" });
    } else {
      candidates.push(row);
    }
    y = end + 1;
  }
  return { candidates: candidates, rejected: rejected, shares: shares, runs: runs };
}

/**
 * The even grid of rules the panel's rows are printed on. Every pair of
 * candidate rules is tried as two grid points a whole number of steps apart;
 * the grid that lands on the most candidates (the smallest total error on a
 * tie) wins. `lines` is how many rules the grid has (rows - 1). Returns
 * { step, tol, positions, onGrid, error }: `positions` are the expected line
 * rows inside the panel (at least EDGE_INSET px from both edges), cut down to
 * `lines` by support when the fitted grid puts an extra point on the edge.
 */
function fitGrid(centres, height, { lines, minStep = LATTICE_MIN_STEP, maxStep = LATTICE_MAX_STEP }) {
  const spans = Math.max(1, lines - 1);
  let best = null;
  for (let i = 0; i < centres.length; i += 1) {
    for (let j = i + 1; j < centres.length; j += 1) {
      const span = centres[j] - centres[i];
      for (let k = 1; k <= spans; k += 1) {
        const step = span / k;
        if (step < minStep || step > maxStep) continue;
        const tol = Math.max(LINE_TOL_MIN, step * LINE_TOL_SHARE);
        let matched = 0;
        let error = 0;
        for (const c of centres) {
          const n = Math.round((c - centres[i]) / step);
          const d = Math.abs(c - (centres[i] + n * step));
          if (d <= tol) {
            matched += 1;
            error += d;
          }
        }
        if (
          !best ||
          matched > best.matched ||
          (matched === best.matched && error < best.error - 1e-9)
        ) {
          best = { matched: matched, error: error, step: step, origin: centres[i], tol: tol };
        }
      }
    }
  }
  if (!best) return null;

  const positions = [];
  const n0 = Math.ceil((EDGE_INSET - best.origin) / best.step);
  const n1 = Math.floor((height - 1 - EDGE_INSET - best.origin) / best.step);
  for (let n = n0; n <= n1; n += 1) positions.push(best.origin + n * best.step);

  // More grid points than lines: drop the least supported, then the one nearest
  // an edge. (The grid runs a full step past the first and last rule, so a page
  // printed a little taller can put a point on the panel edge.)
  const support = (p) => centres.filter((c) => Math.abs(c - p) <= best.tol).length;
  while (positions.length > lines) {
    let drop = 0;
    for (let k = 1; k < positions.length; k += 1) {
      const a = positions[k];
      const b = positions[drop];
      const sa = support(a);
      const sb = support(b);
      const edgeA = Math.min(a, height - 1 - a);
      const edgeB = Math.min(b, height - 1 - b);
      if (sa < sb || (sa === sb && edgeA < edgeB)) drop = k;
    }
    positions.splice(drop, 1);
  }
  return { step: best.step, tol: best.tol, positions: positions, onGrid: best.matched, error: best.error };
}


/**
 * The horizontal rules of a page, top to bottom, each taken from the panel's
 * even row grid (fitGrid): a rule is only accepted at an expected position, and
 * an expected line the strict test missed is looked for again in a narrow
 * window round its position (RECOVER_SHARE / RECOVER_RUN). Candidates off the
 * grid are false positives and are dropped. Returns { rules, grid, offGrid,
 * rejected, missing }: every rule is { y0, y1, thickness, centre, share, run,
 * expected, found }, `found` being "rule" (a candidate on the grid),
 * "recovered" (found in the window) or "missing" (nothing there - the line is
 * drawn at its expected position all the same).
 */
function findRules(image, { rows = PANEL_ROWS, minShare = DEFAULT_MIN_SHARE, minRun = RULE_MIN_RUN } = {}) {
  const { height: H } = image;
  const lines = Math.max(1, rows - 1);
  const { candidates, rejected, shares, runs } = ruleRows(image, { minShare, minRun });
  const grid = fitGrid(
    candidates.map((c) => c.centre),
    H,
    { lines: lines }
  );
  if (!grid) {
    // Too few rows to fit a grid: the candidates stand on their own.
    return {
      rules: candidates.map((c) => ({ ...c, expected: c.centre, found: "rule" })),
      grid: null,
      offGrid: [],
      rejected: rejected,
      missing: 0,
    };
  }

  const taken = new Set();
  const rules = [];
  let missing = 0;
  for (const position of grid.positions) {
    let pick = -1;
    for (let i = 0; i < candidates.length; i += 1) {
      if (taken.has(i)) continue;
      const d = Math.abs(candidates[i].centre - position);
      if (d > grid.tol) continue;
      if (pick < 0 || d < Math.abs(candidates[pick].centre - position)) pick = i;
    }
    if (pick >= 0) {
      taken.add(pick);
      rules.push({ ...candidates[pick], expected: position, found: "rule" });
      continue;
    }
    // Nothing strict at the expected position: look for a broken or worn rule.
    const from = Math.max(0, Math.floor(position - grid.tol));
    const to = Math.min(H - 1, Math.ceil(position + grid.tol));
    let recover = -1;
    for (let y = from; y <= to; y += 1) {
      if (shares[y] < RECOVER_SHARE || runs[y] < RECOVER_RUN) continue;
      if (recover < 0 || shares[y] > shares[recover]) recover = y;
    }
    if (recover >= 0) {
      rules.push({
        y0: recover,
        y1: recover,
        thickness: 1,
        centre: recover + 0.5,
        share: shares[recover],
        run: runs[recover],
        expected: position,
        found: "recovered",
      });
    } else {
      rules.push({
        y0: -1,
        y1: -1,
        thickness: 0,
        centre: position,
        share: 0,
        run: 0,
        expected: position,
        found: "missing",
      });
      missing += 1;
    }
  }
  const offGrid = candidates.filter((_, i) => !taken.has(i));
  for (const c of offGrid) rejected.push({ ...c, reason: "off-grid" });
  return { rules: rules, grid: grid, offGrid: offGrid, rejected: rejected, missing: missing };
}


/**
 * Draws the straight horizontal red band, `width` px tall, centred on
 * `centreY`, over the full width of the picture. Returns the rows it covers.
 */
function drawHorizontalLine(image, centreY, width = DEFAULT_LINE_WIDTH) {
  const { width: W, height: H, data } = image;
  const tall = Math.min(width, H);
  let start = Math.round(centreY - tall / 2);
  if (start < 0) start = 0;
  if (start + tall > H) start = H - tall;
  for (let y = start; y < start + tall; y += 1) {
    for (let x = 0; x < W; x += 1) {
      const i = (y * W + x) * 4;
      data[i] = RED_B;
      data[i + 1] = RED_G;
      data[i + 2] = RED_R;
      data[i + 3] = 255;
    }
  }
  return { y0: start, y1: start + tall - 1, centre: start + tall / 2 };
}


// ---------------------------------------------------------------------------
// The vertical dividers
// ---------------------------------------------------------------------------
/**
 * The vertical rule that splits one row in two: the column band near the
 * middle of the picture whose ink spans the row's height. Every column of the
 * divider window (DIVIDER_WINDOW) is scored by the share of the row's height
 * it covers; the band at DIVIDER_MIN_COVERAGE around the best column is the
 * divider. Returns { found, x0, x1, width, centre, coverage }: `centre` is in
 * continuous coordinates (column i spans [i, i + 1]), `coverage` the best
 * column's share of the row.
 */
function dividerInRow(image, top, bottom) {
  const { width: W, data } = image;
  const from = Math.round(W * DIVIDER_WINDOW[0]);
  const to = Math.round(W * DIVIDER_WINDOW[1]);
  const y0 = Math.round(top) + DIVIDER_INSET;
  const y1 = Math.round(bottom) - DIVIDER_INSET;
  const height = y1 - y0 + 1;
  if (height < 6 || to - from < 4) return { found: false, coverage: 0, width: 0 };

  const counts = new Int32Array(to - from + 1);
  for (let y = y0; y <= y1; y += 1) {
    for (let x = from; x < to; x += 1) {
      const i = (y * W + x) * 4;
      const lum = (data[i + 2] * 299 + data[i + 1] * 587 + data[i] * 114) / 1000;
      if (lum < DARK_LUM) counts[x - from] += 1;
    }
  }
  let peak = 0;
  let peakCol = 0;
  for (let c = 0; c < counts.length; c += 1) {
    if (counts[c] > peak) {
      peak = counts[c];
      peakCol = c;
    }
  }
  const coverage = peak / height;
  if (coverage < DIVIDER_MIN_COVERAGE) return { found: false, coverage: coverage, width: 0 };

  const qualified = height * DIVIDER_MIN_COVERAGE;
  let start = peakCol;
  let end = peakCol;
  while (start > 0 && counts[start - 1] >= qualified) start -= 1;
  while (end < counts.length - 1 && counts[end + 1] >= qualified) end += 1;
  const bandWidth = end - start + 1;
  if (bandWidth > DIVIDER_MAX_WIDTH) {
    return { found: false, coverage: coverage, width: bandWidth };
  }
  const x0 = from + start;
  const x1 = from + end;
  return {
    found: true,
    x0: x0,
    x1: x1,
    width: bandWidth,
    centre: (x0 + x1 + 1) / 2,
    coverage: coverage,
  };
}

/**
 * The dividers of the panel's split rows (SPLIT_ROWS): row `k` (1-based) runs
 * from the rule above it to the rule below it (row 1 starts at the top edge,
 * the last row ends at the bottom edge). Returns one entry per split row:
 * { row, top, bottom, found, x0, x1, width, centre, coverage }.
 */
function findDividers(image, rules, { splitRows = SPLIT_ROWS } = {}) {
  const { height: H } = image;
  // The row boundaries: the top edge, every rule, the bottom edge. Row `k`
  // (1-based) spans bounds[k - 1] .. bounds[k]; a panel whose grid came up
  // short simply has no row there (bounds clamped to the edge, height 0).
  const bounds = [0, ...rules.map((rule) => rule.centre), H - 1];
  const dividers = [];
  for (const row of splitRows) {
    const top = row - 1 < bounds.length ? bounds[row - 1] : H - 1;
    const bottom = row < bounds.length ? bounds[row] : H - 1;
    const divider = dividerInRow(image, top, bottom);
    dividers.push({ row: row, top: top, bottom: bottom, ...divider });
  }
  return dividers;
}

/**
 * Draws the vertical red band, `width` px wide, centred on `centreX`, from row
 * `top` to row `bottom` inclusive. Returns the columns and rows it covers.
 */
function drawVerticalLine(image, centreX, top, bottom, width = DEFAULT_LINE_WIDTH) {
  const { width: W, height: H, data } = image;
  const wide = Math.min(width, W);
  let start = Math.round(centreX - wide / 2);
  if (start < 0) start = 0;
  if (start + wide > W) start = W - wide;
  const y0 = Math.max(0, Math.min(top, bottom));
  const y1 = Math.min(H - 1, Math.max(top, bottom));
  for (let y = y0; y <= y1; y += 1) {
    for (let x = start; x < start + wide; x += 1) {
      const i = (y * W + x) * 4;
      data[i] = RED_B;
      data[i + 1] = RED_G;
      data[i + 2] = RED_R;
      data[i + 3] = 255;
    }
  }
  return { x0: start, x1: start + wide - 1, centre: start + wide / 2, y0: y0, y1: y1 };
}


// ---------------------------------------------------------------------------
// The report
// ---------------------------------------------------------------------------
const pad = (text, width) => String(text).padEnd(width).slice(0, width);
const padStart = (text, width) => String(text).padStart(width).slice(0, width);

function table(headers, rows, widths) {
  const header = headers
    .map((text, i) => (i === 0 ? pad(text, widths[i]) : padStart(text, widths[i])))
    .join(" | ");
  const line = widths.map((w) => "-".repeat(w)).join("-|");
  const body = rows.map((row) =>
    row
      .map((text, i) => (i === 0 ? pad(text, widths[i]) : padStart(text, widths[i])))
      .join(" | ")
  );
  return [header, "-".repeat(line.length), ...body];
}

function parseArgs(argv) {
  const args = {
    input: "",
    output: "",
    share: DEFAULT_MIN_SHARE,
    width: DEFAULT_LINE_WIDTH,
    rows: PANEL_ROWS,
  };
  const rest = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--share" || arg === "--width" || arg === "--rows") {
      const value = Number(argv[i + 1]);
      if (Number.isFinite(value) && value > 0) {
        if (arg === "--share") args.share = value;
        else if (arg === "--width") args.width = Math.round(value);
        else args.rows = Math.round(value);
      }
      i += 1;
    } else {
      rest.push(arg);
    }
  }
  args.input = rest[0] || "";
  args.output = rest[1] || "";
  return args;
}

async function run() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.input || !args.output) {
    console.error(
      "Usage: npx electron tools/scanline.cjs <input folder> <output folder> [--share N] [--width N] [--rows N]"
    );
    return 2;
  }
  const inputDir = path.resolve(args.input);
  const outputDir = path.resolve(args.output);
  if (!fs.existsSync(inputDir)) {
    console.error(`Input folder not found: ${inputDir}`);
    return 2;
  }
  fs.mkdirSync(outputDir, { recursive: true });

  const names = fs
    .readdirSync(inputDir, { withFileTypes: true })
    .filter(
      (entry) => entry.isFile() && PICTURE_EXTENSIONS.has(path.extname(entry.name).toLowerCase())
    )
    .map((entry) => entry.name)
    .sort();

  const encode = (picture) =>
    nativeImage.createFromBitmap(Buffer.from(picture.data), {
      width: picture.width,
      height: picture.height,
    });

  const rows = [];
  const plans = {};
  const started = Date.now();
  for (const name of names) {
    const file = path.join(inputDir, name);
    const picture = nativeImage.createFromPath(file);
    if (picture.isEmpty()) {
      rows.push([
        name,
        "-",
        "-",
        "-",
        "-",
        "-",
        "-",
        "-",
        "-",
        "cannot decode",
      ]);
      continue;
    }
    const size = picture.getSize();
    const bitmap = picture.toBitmap(); // BGRA on Windows
    const image = { width: size.width, height: size.height, data: bitmap };

    const { rules, grid, offGrid, rejected, missing } = findRules(image, {
      rows: args.rows,
      minShare: args.share,
    });
    const stem = name.replace(/\.[^.]+$/, "");
    const outName = `${stem}_lines.jpg`;
    // Every page lands in plans.json with the same keys, whatever happened next.
    const page = {
      width: size.width,
      height: size.height,
      width_px: args.width,
      rows: args.rows,
      rules: [],
      grid: grid,
      offGrid: offGrid,
      rejected: rejected,
      lines: [],
      dividers: [],
      splits: [],
      outName: outName,
    };
    if (rules.length === 0) {
      plans[name] = page;
      rows.push([
        name,
        `${size.width}x${size.height}`,
        "0",
        "-",
        "-",
        "-",
        "-",
        "-",
        "-",
        "-",
        "-",
        "rule NO",
      ]);
      // The picture is still written, without lines, so the folder is complete.
      fs.writeFileSync(path.join(outputDir, outName), encode(image).toJPEG(92));
      continue;
    }

    // The dividers are measured on the clean picture, before any red is drawn
    // (a red band counts as ink).
    const dividers = findDividers(image, rules);
    const lines = rules.map((rule) => drawHorizontalLine(image, rule.centre, args.width));
    const splits = dividers
      .filter((divider) => divider.found)
      .map((divider) =>
        drawVerticalLine(
          image,
          divider.centre,
          Math.round(divider.top) - 1,
          Math.round(divider.bottom) + 1,
          args.width
        )
      );
    fs.writeFileSync(path.join(outputDir, outName), encode(image).toJPEG(92));

    const centres = rules.map((rule) => Math.round(rule.centre));
    const onGrid = rules.filter((rule) => rule.found === "rule").length;
    const recovered = rules.filter((rule) => rule.found === "recovered").length;
    const stepCell = grid ? grid.step.toFixed(1) : "-";
    const splitOk = dividers.filter((divider) => divider.found).length;
    const dividerX = dividers.filter((divider) => divider.found).map((divider) => divider.centre);
    const dividerCell = dividerX.length
      ? Math.min(...dividerX) === Math.max(...dividerX)
        ? Math.min(...dividerX).toFixed(1)
        : `${Math.min(...dividerX).toFixed(1)}-${Math.max(...dividerX).toFixed(1)}`
      : "-";
    const checks = [];
    if (missing > 0) checks.push(`miss ${missing}`);
    if (splitOk < dividers.length) checks.push(`div NO ${dividers.length - splitOk}`);
    plans[name] = { ...page, rules: rules, lines: lines, dividers: dividers, splits: splits };
    rows.push([
      name,
      `${size.width}x${size.height}`,
      String(rules.length),
      `${onGrid}/${rules.length}`,
      String(recovered),
      String(missing),
      String(offGrid.length),
      stepCell,
      centres.join(" "),
      `${splitOk}/${dividers.length}`,
      dividerCell,
      checks.length ? checks.join(", ") : "lines ok",
    ]);
    console.log(
      `  ${name}: ${rules.length} rule(s) at ${centres.join(" ")} - ${onGrid} on grid, ${recovered} recovered, ${missing} missing, ${offGrid.length} off-grid; step ${stepCell} px; dividers ${splitOk}/${dividers.length} at x ${dividerCell}`
    );
  }

  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  const columns = [
    "file",
    "input",
    "rules",
    "on grid",
    "rec",
    "miss",
    "off",
    "step",
    "centres (px)",
    "split",
    "divider",
    "checks",
  ];
  const widths = [42, 9, 5, 7, 3, 4, 3, 5, 46, 6, 11, 12];
  const out = table(columns, rows, widths);
  const lines = [
    `# Horizontal rules and row dividers test (${names.length} picture(s), ${seconds} s)`,
    "",
    `A red band ${args.width} px thick is drawn over every printed horizontal rule, and a band of the`,
    `same width over the vertical rule that splits rows ${SPLIT_ROWS.join(", ")} in two.`,
    "",
    `The panel is a fixed grid of ${args.rows} field rows, so ${args.rows - 1} rules, printed evenly.`,
    "The step and the offset are fitted to the rows found on each page and a rule is only",
    "accepted at an expected position (a run of rows at least " +
      `${(args.share * 100).toFixed(0)} % dark with one band at least ` +
      `${(RULE_MIN_RUN * 100).toFixed(0)} % of the width long);`,
    `an expected line the strict test missed is looked for again in a window of +-${(LINE_TOL_SHARE * 100).toFixed(0)} % of the step`,
    `(at ${(RECOVER_SHARE * 100).toFixed(0)} % dark / ${(RECOVER_RUN * 100).toFixed(0)} % band).`,
    "",
    `The divider of a split row is the column band inside x ${(DIVIDER_WINDOW[0] * 100).toFixed(0)}-${(DIVIDER_WINDOW[1] * 100).toFixed(0)} % of the width`,
    `whose ink spans at least ${(DIVIDER_MIN_COVERAGE * 100).toFixed(0)} % of the row's height (a band up to ${DIVIDER_MAX_WIDTH} px wide).`,
    "It is NOT the middle of the panel - on these pages it prints about 11 px to the left of it.",
    "",
    "`rules` is how many rules the page has, `on grid` how many were found at an expected position,",
    "`rec` how many were recovered in the window, `miss` expected lines with nothing there,",
    "`off` candidates dropped for sitting off the grid (false positives), `step` the row height in px,",
    "`centres` the middle row of each rule, `split` how many split rows have their divider,",
    "`divider` the divider's centre column across the split rows (px), `checks` is `lines ok` or what went wrong.",
    "",
    "```",
    ...out,
    "```",
    "",
  ];
  fs.writeFileSync(path.join(outputDir, "report.md"), lines.join("\n"), "utf8");
  fs.writeFileSync(path.join(outputDir, "plans.json"), JSON.stringify(plans, null, 2), "utf8");

  console.log("\n" + out.join("\n"));
  console.log(`\n${names.length} picture(s) in ${seconds} s`);
  console.log(`  report: ${path.join(outputDir, "report.md")}`);
  return rows.some((row) => /cannot decode|rule NO|miss |div NO/.test(row[row.length - 1]))
    ? 1
    : 0;
}

app
  .whenReady()
  .then(run)
  .then((code) => app.exit(code))
  .catch((err) => {
    console.error(err);
    app.exit(1);
  });

