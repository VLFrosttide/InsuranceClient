"use strict";
// Test tool: draw the four horizontal rules that close the right panel's first
// four field rows as a red band 3 px thick, so the rows the OCR will be given
// can be eyeballed.
//
//   npx electron tools/scanrows.cjs <input folder> <output folder>
//                                   [--share N] [--width N]
//
// Every picture in the input folder (the right panels tools/scantrim.cjs wrote)
// gets a copy with the red bands drawn over it: <name>_rows.jpg.
//
// The first four rows are the owner: (Y.4) T.C. KIMLIK NO / VERGI NO, (C.1.1)
// SOYADI / TICARI UNVANI, (C.1.2) ADI, (C.1.3) ADRESI. They are read across the
// whole panel - nothing is cut vertically - and they are printed in a fixed
// pattern: the first three are the same height and the address row (two lines
// of print) is twice as tall. So the rules that close them sit a step apart
// three times and then two steps apart: r1, r1 + s, r1 + 2s, r1 + 4s.
//
// Row 1 starts at the picture's top edge - the certificate's top border was cut
// off with the blue outline - so the first rule is the first full-width rule on
// the panel and the step is fitted from the rules found on the page: a band is
// only accepted at an expected position, an expected line the strict test
// missed is looked for again in a narrow window round it, and a band off the
// pattern is dropped.
//
// A printed rule is a band of ink across the row: a run of rows whose ink
// covers at least `--share` of the width AND carries one unbroken stretch of at
// least RULE_MIN_RUN of the width (a break of up to RUN_GAP px bridged), no
// thicker than MAX_LINE_ROWS px. A row of print reaches the same ink share in
// places but its ink is a scatter of strokes - its longest stretch stays under
// a third of the width - and the half-width rules of the split rows further
// down (the Z.1 / Z.3 boxes) reach only about half the width, so neither
// counts as a rule.
//
// The report (report.md, full numbers and the bands in plans.json) gives the
// rules found (how many landed on the pattern, how many were recovered, how
// many are missing), the fitted step, the rule centres, the four row heights
// and the address row's ratio to the two above it (2.00 when it is twice as
// tall).
//
// Plain pixels on { width, height, data } (BGRA, the byte order Electron's
// nativeImage.toBitmap()/createFromBitmap() use on Windows), so the detection
// can move into src/ once the results are approved. The row profiles and the
// band rule are the ones tools/scanline.cjs draws the left panel's grid with.
const fs = require("fs");
const path = require("path");
const { app, nativeImage } = require("electron");

const PICTURE_EXTENSIONS = new Set([".jpg", ".jpeg", ".png", ".bmp"]);

// Print is dark on warm white paper: a pixel under this luminance counts as ink.
const DARK_LUM = 175;

// A row is part of a printed rule when at least this share of its pixels is
// ink AND its longest unbroken stretch is at least RULE_MIN_RUN of the width.
// Text rows reach the share but never the stretch.
const DEFAULT_MIN_SHARE = 0.5;
const RULE_MIN_RUN = 0.7;
const RUN_GAP = 2;

// A rule is 1-4 px thick; a thicker dark run is a stamp or a filled box.
const MAX_LINE_ROWS = 8;

// The pattern the first four rows are printed in: rows 1-3 the same height,
// the address row twice as tall. RULE_OFFSETS are the rules that close rows
// 1-4, in steps of `step` from the first rule.
const ROW_STEPS = [1, 1, 1, 2];
const RULE_OFFSETS = [0, 1, 2, 4];
const ROWS = ROW_STEPS.length;

// The step (the height of rows 1-3) is about 7 % of the panel's height on
// these pages (38 px of 540); the window is generous either side so a page
// scanned a little larger or smaller still fits, while a step of twice that
// (the second full-width rule below the address row, 8 steps down) is out.
const STEP_MIN_SHARE = 0.045;
const STEP_MAX_SHARE = 0.11;

// How far a rule may sit from its expected row (share of the step).
const LINE_TOL_SHARE = 0.12;
const LINE_TOL_MIN = 2; // px

// Grid points this close to the top/bottom edge are not rules: the trimmed
// border leaves a dark sliver there.
const EDGE_INSET = 4;

// A line the strict test missed is looked for again in a narrow window round
// its expected position, at these lower limits (a rule that is broken or worn).
// The half-width rules of the split rows stay under RECOVER_RUN.
const RECOVER_SHARE = 0.35;
const RECOVER_RUN = 0.6;

// The rule is a straight red band, 3 px tall, over the full width.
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
 * The rows whose ink looks like a printed rule: each run of rows whose ink
 * covers `minShare` of the width AND carries one unbroken stretch of `minRun`
 * of it. The stretch is asked of EVERY row of the band, not once for the run:
 * the label printed right under a rule ("(Y.4) T.C. KIMLIK NO") is dark enough
 * to join a run grouped on the ink share alone, and a rule merged with the text
 * under it would be rejected as a block. A run thicker than MAX_LINE_ROWS px
 * is a dark block (a stamp, a filled box) and lands in `rejected`.
 * `centre` is in continuous coordinates (row i spans [i, i + 1]).
 */
function ruleBands(image, { minShare = DEFAULT_MIN_SHARE, minRun = RULE_MIN_RUN } = {}) {
  const { shares, runs } = rowProfiles(image);
  const bands = [];
  const rejected = [];
  const isInk = (y) => shares[y] >= minShare && runs[y] >= minRun;
  let y = 0;
  while (y < shares.length) {
    if (!isInk(y)) {
      y += 1;
      continue;
    }
    let end = y;
    let peak = shares[y];
    let band = runs[y];
    while (end + 1 < shares.length && isInk(end + 1)) {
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
    if (thickness > MAX_LINE_ROWS) rejected.push({ ...row, reason: "block" });
    else bands.push(row);
    y = end + 1;
  }
  return { bands: bands, rejected: rejected, shares: shares, runs: runs };
}


// ---------------------------------------------------------------------------
// The four rows
// ---------------------------------------------------------------------------
/**
 * The step of the panel's printed pattern. The bands closer than EDGE_INSET to
 * the top/bottom edge are the trimmed border, not rules, and are dropped first.
 * The first rule left is r1 (row 1 starts at the picture's top edge); every
 * later band is tried as rule 2, 3 or 4 of the pattern and the step it implies
 * is kept when it is a plausible row height (STEP_MIN_SHARE..STEP_MAX_SHARE of
 * the panel's height). The step that lands on the most bands (the smallest
 * total error on a tie) wins. Returns { fit, inset }: `fit` is null when no
 * step can be fitted at all.
 */
function fitRows(bands, height) {
  const stepMin = height * STEP_MIN_SHARE;
  const stepMax = height * STEP_MAX_SHARE;
  const inset = bands.filter(
    (band) => band.centre >= EDGE_INSET && band.centre <= height - 1 - EDGE_INSET
  );
  if (inset.length < 2) return { fit: null, inset: inset };
  const anchor = inset[0];
  let best = null;
  for (let j = 1; j < inset.length; j += 1) {
    for (const k of RULE_OFFSETS.slice(1)) {
      const step = (inset[j].centre - anchor.centre) / k;
      if (!(step >= stepMin && step <= stepMax)) continue;
      const tol = Math.max(LINE_TOL_MIN, step * LINE_TOL_SHARE);
      const expected = RULE_OFFSETS.map((offset) => anchor.centre + offset * step);
      let matched = 0;
      let error = 0;
      for (const position of expected) {
        let nearest = Infinity;
        for (const band of inset) {
          const d = Math.abs(band.centre - position);
          if (d < nearest) nearest = d;
        }
        if (nearest <= tol) {
          matched += 1;
          error += nearest;
        }
      }
      if (
        !best ||
        matched > best.matched ||
        (matched === best.matched && error < best.error - 1e-9)
      ) {
        best = { matched: matched, error: error, step: step, tol: tol, expected: expected };
      }
    }
  }
  return { fit: best, inset: inset };
}

/**
 * The rule closing each of the four rows, top to bottom: a band at the expected
 * position (`found: "rule"`), one looked for again in the window round it
 * (`found: "recovered"`) or nothing there (`found: "missing"` - the line is
 * drawn at its expected position all the same). Returns { rules, off, missing }:
 * `off` are the bands the pattern did not use (the full-width rule under the
 * Z.1 / Z.3 block is one).
 */
function pickRules(inset, shares, runs, fit) {
  const taken = new Set();
  const rules = [];
  let missing = 0;
  fit.expected.forEach((position, index) => {
    let pick = -1;
    for (let i = 0; i < inset.length; i += 1) {
      if (taken.has(i)) continue;
      const d = Math.abs(inset[i].centre - position);
      if (d > fit.tol) continue;
      if (pick < 0 || d < Math.abs(inset[pick].centre - position)) pick = i;
    }
    if (pick >= 0) {
      taken.add(pick);
      rules.push({ row: index + 1, ...inset[pick], expected: position, found: "rule" });
      return;
    }
    // Nothing strict at the expected position: look for a broken or worn rule.
    const from = Math.max(0, Math.floor(position - fit.tol));
    const to = Math.min(shares.length - 1, Math.ceil(position + fit.tol));
    let recover = -1;
    for (let y = from; y <= to; y += 1) {
      if (shares[y] < RECOVER_SHARE || runs[y] < RECOVER_RUN) continue;
      if (recover < 0 || shares[y] > shares[recover]) recover = y;
    }
    if (recover >= 0) {
      rules.push({
        row: index + 1,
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
        row: index + 1,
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
  });
  const off = inset.filter((_, i) => !taken.has(i));
  return { rules: rules, off: off, missing: missing };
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

/**
 * The four rows as bands: row 1 from the top edge to the first rule, then rule
 * to rule. `ratio` is the address row's height over the mean height of rows 2
 * and 3 (2.00 when it is twice as tall).
 */
function rowBands(rules, height) {
  const edges = [0, ...rules.map((rule) => rule.centre), height - 1];
  const rows = [];
  for (let k = 0; k < ROWS; k += 1) {
    const top = edges[k];
    const bottom = edges[k + 1];
    rows.push({ row: k + 1, top: top, bottom: bottom, height: bottom - top });
  }
  const step = (rows[2].height + rows[1].height) / 2;
  const ratio = step > 0 ? rows[3].height / step : 0;
  return { rows: rows, ratio: ratio };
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
  };
  const rest = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--share" || arg === "--width") {
      const value = Number(argv[i + 1]);
      if (Number.isFinite(value) && value > 0) {
        if (arg === "--share") args.share = value;
        else args.width = Math.round(value);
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
      "Usage: npx electron tools/scanrows.cjs <input folder> <output folder> [--share N] [--width N]"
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
    const stem = name.replace(/\.[^.]+$/, "");
    const outName = `${stem}_rows.jpg`;
    if (picture.isEmpty()) {
      plans[name] = { error: "cannot decode", outName: outName };
      rows.push([name, "-", "-", "-", "-", "-", "-", "-", "-", "-", "-", "cannot decode"]);
      continue;
    }
    const size = picture.getSize();
    const bitmap = picture.toBitmap(); // BGRA on Windows
    const image = { width: size.width, height: size.height, data: bitmap };

    const { bands, rejected, shares, runs } = ruleBands(image, { minShare: args.share });
    const { fit, inset } = fitRows(bands, size.height);
    // Every page lands in plans.json with the same keys, whatever happened next.
    const page = {
      width: size.width,
      height: size.height,
      width_px: args.width,
      minShare: args.share,
      rowSteps: ROW_STEPS,
      ruleOffsets: RULE_OFFSETS,
      bands: bands,
      rejected: rejected,
      fit: fit,
      rules: [],
      off: [],
      rowBands: [],
      ratio: 0,
      lines: [],
      outName: outName,
    };
    if (!fit) {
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
        "rows NO",
      ]);
      // The picture is still written, without lines, so the folder is complete.
      fs.writeFileSync(path.join(outputDir, outName), encode(image).toJPEG(92));
      continue;
    }

    const { rules, off, missing } = pickRules(inset, shares, runs, fit);
    // The picture is measured before any red is drawn (a red band counts as ink).
    const lines = rules.map((rule) => drawHorizontalLine(image, rule.centre, args.width));
    fs.writeFileSync(path.join(outputDir, outName), encode(image).toJPEG(92));

    const bands4 = rowBands(rules, size.height);
    const centres = rules.map((rule) => Math.round(rule.centre));
    const heights = bands4.rows.map((row) => Math.round(row.height));
    const onGrid = rules.filter((rule) => rule.found === "rule").length;
    const recovered = rules.filter((rule) => rule.found === "recovered").length;
    const stepCell = fit.step.toFixed(1);
    const ratioCell = bands4.ratio.toFixed(2);
    const checks = [];
    if (missing > 0) checks.push(`miss ${missing}`);
    if (recovered > 0) checks.push(`rec ${recovered}`);
    if (Math.abs(bands4.ratio - 2) > 0.1) checks.push(`ratio ${ratioCell}`);
    plans[name] = {
      ...page,
      rules: rules,
      off: off,
      rowBands: bands4.rows,
      ratio: bands4.ratio,
      lines: lines,
      missing: missing,
    };
    rows.push([
      name,
      `${size.width}x${size.height}`,
      String(rules.length),
      `${onGrid}/${rules.length}`,
      String(recovered),
      String(missing),
      String(off.length),
      stepCell,
      centres.join(" "),
      heights.join(" "),
      ratioCell,
      checks.length ? checks.join(", ") : "rows ok",
    ]);
    console.log(
      `  ${name}: ${rules.length} rule(s) at ${centres.join(" ")} - ${onGrid} on pattern, ${recovered} recovered, ${missing} missing; step ${stepCell} px; rows ${heights.join(" ")} px (x${ratioCell}); ${off.length} off`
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
    "rows (px)",
    "x2",
    "checks",
  ];
  const widths = [52, 9, 5, 7, 3, 4, 3, 5, 18, 16, 4, 12];
  const out = table(columns, rows, widths);
  const lines = [
    `# The right panel's first four rows (${names.length} picture(s), ${seconds} s)`,
    "",
    `A red band ${args.width} px thick is drawn over each of the ${ROWS} rules that close the panel's first`,
    "four field rows - (Y.4) T.C. KIMLIK NO / VERGI NO, (C.1.1) SOYADI / TICARI UNVANI,",
    "(C.1.2) ADI, (C.1.3) ADRESI. Nothing is cut vertically: the rows are read across the",
    "whole panel and the first of them starts at the picture's top edge, where the",
    "certificate's top border was cut off.",
    "",
    "The four rows are printed in a fixed pattern: rows 1-3 are the same height and the address",
    "row below them (two lines of print) is twice as tall, so the rules that close them sit a",
    "step apart three times and then two steps apart: r1, r1 + s, r1 + 2s, r1 + 4s.",
    "The first rule on the page is r1 and the step is fitted from the rules found there",
    `(a plausible row height is between ${(STEP_MIN_SHARE * 100).toFixed(1)} % and ${(STEP_MAX_SHARE * 100).toFixed(1)} % of the panel's height).`,
    "",
    `A printed rule is a run of rows whose ink covers at least ${(args.share * 100).toFixed(0)} % of the width AND carries`,
    `one unbroken stretch at least ${(RULE_MIN_RUN * 100).toFixed(0)} % of the width long (a break of up to ${RUN_GAP} px bridged),`,
    `no thicker than ${MAX_LINE_ROWS} px. The stretch is asked of every row of the band, so a label printed`,
    "right under a rule cannot merge with it; a row of print has no stretch (under a third",
    "of the width) and the half-width rules of the Z.1 / Z.3 rows below reach only half the",
    "width - neither counts.",
    "",
    "A rule is only accepted at its expected position and an expected line the strict test",
    `missed is looked for again in a window of +-${(LINE_TOL_SHARE * 100).toFixed(0)} % of the step (at ${(RECOVER_SHARE * 100).toFixed(0)} % dark /`,
    `${(RECOVER_RUN * 100).toFixed(0)} % stretch); a band off the pattern is dropped.`,
    "",
    "`rules` is how many rules were placed (4 when a step could be fitted), `on grid` how many",
    "were found at an expected position, `rec` how many were recovered in the window, `miss`",
    "expected lines with nothing there, `off` bands the pattern did not use, `step` the height",
    "of rows 1-3 in px, `centres` the middle row of each rule, `rows` the four row heights in",
    "px (row 1 runs from the top edge to the first rule), `x2` the address row over the mean",
    "of rows 2 and 3 (2.00 = twice as tall), `checks` is `rows ok` or what went wrong.",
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
  return rows.some((row) => /cannot decode|rows NO|miss |rec |ratio /.test(row[row.length - 1]))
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




