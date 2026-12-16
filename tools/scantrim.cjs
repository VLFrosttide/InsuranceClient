"use strict";
// Test tool for the two image steps after the upright crop: cutting the blue
// outline off the certificate page and separating its two panels along the
// middle blue spine.
//
//   npx electron tools/scantrim.cjs <input folder> <left output folder> <right output folder>
//                                   [--margin N] [--spine-margin N]
//
// Every input page is one upright certificate (the output of tools/scanfix.cjs,
// outline still on). Two panels are written per page, one per output folder:
//
//   <left folder>/<name>_left.jpg    the vehicle panel - columns from the left
//                                    border to the spine band;
//   <right folder>/<name>_right.jpg  the owner / notary panel - columns from
//                                    the spine band to the right border.
//
// Both folders get the report (report.md) and the measurements (plans.json).
//
// The outer blue border is measured on the picture itself: on each of the four
// sides the band is followed inward from the picture edge over the middle of
// that side, and the cut is the innermost blue pixel plus `margin`. The margin
// is NEGATIVE by default (-3): the cut stops 3 px short of the innermost blue
// pixel, so a printed cell printed right against the border is not clipped and
// a thin sliver of the border's inner edge is kept instead (--margin 2 cuts
// past the border as it used to). The middle spine is the band
// src/scanSplit.js findMiddleSpine walks, and the WHOLE band is dropped, not
// just its centre: the left panel ends `spine-margin` px before the band and
// the right one starts as far after it.
//
// The border's inner edge slants at the page's corners, so a rectangle cannot
// follow it exactly: a small wedge of it can stay at a panel corner next to the
// spine, and there the page is flagged `edge NO` in the report (it is reported,
// not repaired - the cut keeps the printed cells next to the border whole).
//
// The report (report.md, boxes and measurements in plans.json) lists the border
// depth per side, the spine band, the panel sizes and the check that decides a
// page: how DEEP blue still reaches into each panel from its edges - the kept
// sliver is a few px (EDGE_MAX_DEPTH), a cut that missed the border would show
// the whole band.
//
// The blue rule and the spine search are the app's own (src/scanOrient.js,
// src/scanSplit.js); the border measurement is kept as plain functions on
// { width, height, data } (BGRA, the byte order Electron's nativeImage
// .toBitmap()/.createFromBitmap() use on Windows) so it can move into src/ once
// the results are approved.
const fs = require("fs");
const path = require("path");
const { pathToFileURL } = require("url");
const { app, nativeImage } = require("electron");

const PICTURE_EXTENSIONS = new Set([".jpg", ".jpeg", ".png", ".bmp"]);
const ROOT = path.join(__dirname, "..");

// The outer border is printed on the picture edge, so it is followed from the
// edge inward. Left/right: the middle 80 % of the height. Top/bottom: the two
// spans either side of the middle spine, so neither the spine (it is blue too)
// nor the QR corner is ever sampled.
const SIDE_SPANS_X = [
  [0.1, 0.42],
  [0.58, 0.9],
];
const SIDE_SPAN_Y = [0.1, 0.9];
const SIDE_STEP = 2;

// A line whose first blue pixel is further in than this has no border on that
// side (the page is white at the edge there - a blue mark in the middle of a
// line must not be read as border). Once the band has started it is followed
// bridging gaps up to BORDER_GAP px: a blurred or worn patch a couple of px
// wide inside the band does not end it.
const BORDER_START_MAX = 6;
const BORDER_GAP = 2;

// A side is only cut when the band was found on at least this share of its
// sampled lines. A stray blue mark cannot stretch the cut: a single line far
// past the rest of the band loses to the 90th percentile of the lines.
const BORDER_MIN_SHARE = 0.5;
const BORDER_OUTLIER = 8;

// The cut never goes deeper than this (px, or a fifth of the shorter side), and
// a page is never cut below KEEP_MIN_SHARE of its width/height - a misread must
// never eat a page.
const BORDER_MAX_DEPTH = 40;
const KEEP_MIN_SHARE = 0.6;

// The cut is the innermost blue pixel plus this margin. It is NEGATIVE now: the
// cut stops 3 px short of the innermost blue pixel (5 px less than the +2 it
// used to take), so a printed cell that sits right against the border is not
// clipped - a thin sliver of the border's inner edge stays instead. The spine
// band itself is still dropped whole, with this much on either side of it.
const DEFAULT_MARGIN = -3;
const DEFAULT_SPINE_MARGIN = 2;

// With a negative margin the cut keeps the border's innermost sliver on
// purpose, so a few px of blue along a panel edge is expected. The edge check
// therefore measures how DEEP blue still reaches into the panel (in the outer
// EDGE_FRAME px band): a kept sliver is a few px, a trim that missed would show
// the whole band (9-27 px on these pages).
const EDGE_FRAME = 8;
const EDGE_MAX_DEPTH = 4;

// ---------------------------------------------------------------------------
// The border and the panels
// ---------------------------------------------------------------------------
/**
 * How deep the outer blue band runs on one line of the picture, walking in
 * from that side's edge: the band must start within BORDER_START_MAX px and is
 * followed inward, bridging gaps up to BORDER_GAP px, to its innermost blue
 * pixel. `t` is the row (left/right) or column (top/bottom); the answer is how
 * many px to cut off that line (0 when no band starts at the edge on it).
 */
function lineDepth(image, isBlue, side, t, cap) {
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

/**
 * The outer blue border of one side of the page, measured over the middle of
 * that side (SIDE_SPAN_Y for left/right, SIDE_SPANS_X for top/bottom - the
 * corners and the middle spine are never sampled). Returns { side, found,
 * share, lines, linesWithBand, median, max, depth }: `depth` is how many px to
 * cut off that side (0 when no border was found there).
 */
function sideBorder(image, isBlue, side) {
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
    const depth = lineDepth(image, isBlue, side, t, cap);
    if (depth > 0) depths.push(depth - 1);
  }

  const share = lines.length > 0 ? depths.length / lines.length : 0;
  if (depths.length === 0 || share < BORDER_MIN_SHARE) {
    return {
      side,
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
    side,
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
function findBorder(image, isBlue) {
  return {
    left: sideBorder(image, isBlue, "left"),
    top: sideBorder(image, isBlue, "top"),
    right: sideBorder(image, isBlue, "right"),
    bottom: sideBorder(image, isBlue, "bottom"),
  };
}

/**
 * The cut on one axis: the two borders plus the margin, kept inside what the
 * page can give up (at least KEEP_MIN_SHARE of the axis stays, and at least 10
 * px). Returns [cutBefore, cutAfter].
 */
function cuts(depthBefore, depthAfter, size, margin) {
  // A negative margin stops short of the innermost blue pixel; a side shallower
  // than the margin is not cut at all.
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

/** Copies the box { x0, y0, x1, y1 } (x1/y1 exclusive) out of the picture. */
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
 * How deep blue still reaches into a panel: the deepest blue pixel in the outer
 * `frame` px band (its distance from the nearest edge), and how many blue
 * pixels the band holds. A kept sliver of the border is a few px deep; a cut
 * that missed the border altogether shows the whole band.
 */
function edgeBlue(image, isBlue, frame = EDGE_FRAME) {
  const { width: W, height: H, data } = image;
  let deepest = 0;
  let count = 0;
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      const d = Math.min(x, W - 1 - x, y, H - 1 - y);
      if (d >= frame) {
        x = W - frame - 1;
        continue;
      }
      if (!isBlue(data, (y * W + x) * 4)) continue;
      count += 1;
      if (d > deepest) deepest = d;
    }
  }
  return { deepest: deepest, count: count };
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
    margin: DEFAULT_MARGIN,
    spineMargin: DEFAULT_SPINE_MARGIN,
  };
  const rest = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--margin" || arg === "--spine-margin") {
      const value = Number(argv[i + 1]);
      // --margin may be negative (stop short of the innermost blue pixel);
      // --spine-margin only widens the gap left for the dropped spine band.
      const ok = Number.isFinite(value) && (arg === "--margin" ? value >= -BORDER_MAX_DEPTH : value >= 0);
      if (ok) {
        if (arg === "--margin") args.margin = Math.round(value);
        else args.spineMargin = Math.round(value);
      }
      i += 1;
    } else {
      rest.push(arg);
    }
  }
  args.input = rest[0] || "";
  args.left = rest[1] || "";
  args.right = rest[2] || "";
  return args;
}

async function run() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.input || !args.left || !args.right) {
    console.error(
      "Usage: npx electron tools/scantrim.cjs <input folder> <left output folder> <right output folder> [--margin N] [--spine-margin N]"
    );
    return 2;
  }
  const inputDir = path.resolve(args.input);
  const leftDir = path.resolve(args.left);
  const rightDir = path.resolve(args.right);
  if (!fs.existsSync(inputDir)) {
    console.error(`Input folder not found: ${inputDir}`);
    return 2;
  }
  fs.mkdirSync(leftDir, { recursive: true });
  fs.mkdirSync(rightDir, { recursive: true });

  const { BLUE_MIN_B, BLUE_MIN_BR, BLUE_MIN_BG } = await import(
    pathToFileURL(path.join(ROOT, "src", "scanOrient.js")).href
  );
  const { findMiddleSpine } = await import(
    pathToFileURL(path.join(ROOT, "src", "scanSplit.js")).href
  );
  // The app's own blue rule (src/scanOrient.js), on one BGRA pixel.
  const isBlue = (data, i) => {
    const b = data[i];
    return b > BLUE_MIN_B && b - data[i + 2] > BLUE_MIN_BR && b - data[i + 1] > BLUE_MIN_BG;
  };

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
  let written = 0;

  for (const name of names) {
    const file = path.join(inputDir, name);
    const picture = nativeImage.createFromPath(file);
    if (picture.isEmpty()) {
      rows.push([name, "-", "-", "-", "-", "-", "-", "-", "-", "-", "cannot decode"]);
      continue;
    }
    const size = picture.getSize();
    const bitmap = picture.toBitmap(); // BGRA on Windows
    const image = { width: size.width, height: size.height, data: bitmap };

    const border = findBorder(image, isBlue);
    const [cutLeft, cutRight] = cuts(
      border.left.depth,
      border.right.depth,
      size.width,
      args.margin
    );
    const [cutTop, cutBottom] = cuts(
      border.top.depth,
      border.bottom.depth,
      size.height,
      args.margin
    );
    const spine = findMiddleSpine(image);

    // Every page lands in plans.json with the same keys, whatever happened next.
    const page = {
      width: size.width,
      height: size.height,
      margin: args.margin,
      spineMargin: args.spineMargin,
      border: border,
      spine: spine,
      panels: null,
    };

    const inputCell = `${size.width}x${size.height}`;
    const borderCell = `${border.left.depth}/${border.top.depth}/${border.right.depth}/${border.bottom.depth}`;
    const spineCell = spine.found ? `${spine.x0}-${spine.x1}` : "-";
    const spineWidthCell = spine.found ? String(spine.width) : "-";

    if (!spine.found) {
      plans[name] = page;
      rows.push([
        name,
        inputCell,
        border.left.depth,
        border.top.depth,
        border.right.depth,
        border.bottom.depth,
        spineCell,
        spineWidthCell,
        "-",
        "-",
        `spine NO (${spine.reason || "no-spine"})`,
      ]);
      continue;
    }

    // The whole spine band is dropped: the left panel ends `spineMargin` px
    // before it, the right panel starts as far after it.
    const leftBox = {
      x0: cutLeft,
      y0: cutTop,
      x1: spine.x0 - args.spineMargin,
      y1: size.height - cutBottom,
    };
    const rightBox = {
      x0: spine.x1 + 1 + args.spineMargin,
      y0: cutTop,
      x1: size.width - cutRight,
      y1: size.height - cutBottom,
    };
    if (
      leftBox.x1 - leftBox.x0 < 10 ||
      rightBox.x1 - rightBox.x0 < 10 ||
      leftBox.y1 - leftBox.y0 < 10
    ) {
      plans[name] = { ...page, leftBox: leftBox, rightBox: rightBox };
      rows.push([
        name,
        inputCell,
        border.left.depth,
        border.top.depth,
        border.right.depth,
        border.bottom.depth,
        spineCell,
        spineWidthCell,
        "-",
        "-",
        "panels too small",
      ]);
      continue;
    }

    const stem = name.replace(/\.[^.]+$/, "");
    const panels = {
      left: cropBox(image, leftBox),
      right: cropBox(image, rightBox),
    };
    const edges = {
      left: edgeBlue(panels.left, isBlue),
      right: edgeBlue(panels.right, isBlue),
    };
    const outNames = { left: `${stem}_left.jpg`, right: `${stem}_right.jpg` };
    fs.writeFileSync(path.join(leftDir, outNames.left), encode(panels.left).toJPEG(92));
    fs.writeFileSync(path.join(rightDir, outNames.right), encode(panels.right).toJPEG(92));
    written += 2;

    const edgeOk = edges.left.deepest <= EDGE_MAX_DEPTH && edges.right.deepest <= EDGE_MAX_DEPTH;
    const edgeCell = `${edgeOk ? "edge ok" : "edge NO"} (L${edges.left.deepest} R${edges.right.deepest})`;
    plans[name] = {
      ...page,
      panels: {
        left: {
          name: outNames.left,
          box: leftBox,
          width: panels.left.width,
          height: panels.left.height,
          edge: edges.left,
        },
        right: {
          name: outNames.right,
          box: rightBox,
          width: panels.right.width,
          height: panels.right.height,
          edge: edges.right,
        },
      },
    };

    rows.push([
      name,
      inputCell,
      border.left.depth,
      border.top.depth,
      border.right.depth,
      border.bottom.depth,
      spineCell,
      spineWidthCell,
      `${panels.left.width}x${panels.left.height}`,
      `${panels.right.width}x${panels.right.height}`,
      edgeCell,
    ]);
    console.log(
      `  ${name}: border ${borderCell} spine ${spineCell} (w ${spine.width}) -> left ${panels.left.width}x${panels.left.height}, right ${panels.right.width}x${panels.right.height} ${edgeCell}`
    );
  }


  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  const columns = [
    "file",
    "input",
    "L",
    "T",
    "R",
    "B",
    "spine band",
    "w",
    "left panel",
    "right panel",
    "checks",
  ];
  const widths = [46, 9, 3, 3, 3, 3, 11, 3, 10, 10, 24];
  const out = table(columns, rows, widths);
  const marginNote =
    args.margin >= 0
      ? `cut past its innermost blue pixel plus ${args.margin} px`
      : `cut ${-args.margin} px SHORT of its innermost blue pixel (margin ${args.margin})`;
  const lines = [
    `# Blue outline trim and panel split (${names.length} page(s), ${seconds} s)`,
    "",
    `Outer border: ${marginNote}; the spine band is dropped whole, ${args.spineMargin} px either side.`,
    "",
    "`L/T/R/B` is how many px were cut off each side for the blue border (0 = no border found there),",
    "`spine band` is the middle spine's pixel columns [x0, x1] on the page and `w` its width,",
    "`left panel` / `right panel` are the output sizes (`<name>_left.jpg`, `<name>_right.jpg`),",
    "`edge ok` means blue in the outer " +
      `${EDGE_FRAME} px band of BOTH panels reaches no deeper than ${EDGE_MAX_DEPTH} px`,
    " (the brackets are that depth, L = left panel, R = right panel); with the relaxed margin the",
    "cut keeps the border's inner sliver on purpose, so a few px is expected - `edge NO` means",
    "blue reached deeper than that (a trim that missed or was too shallow),",
    "`spine NO` means the page has no middle spine and was not split (single-page document).",
    "",
    "```",
    ...out,
    "```",
    "",
  ];
  const report = lines.join("\n");
  const measurements = JSON.stringify(plans, null, 2);
  for (const dir of [leftDir, rightDir]) {
    fs.writeFileSync(path.join(dir, "report.md"), report, "utf8");
    fs.writeFileSync(path.join(dir, "plans.json"), measurements, "utf8");
  }

  console.log("\n" + out.join("\n"));
  console.log(`\n${names.length} page(s) in ${seconds} s, ${written} panel(s) written`);
  console.log(`  left:  ${leftDir}`);
  console.log(`  right: ${rightDir}`);
  const failed = rows.some((row) => {
    const flags = row[row.length - 1];
    return flags === "cannot decode" || /edge NO|spine NO|panels too small/.test(flags);
  });
  return failed ? 1 : 0;
}

app
  .whenReady()
  .then(run)
  .then((code) => app.exit(code))
  .catch((err) => {
    console.error(err);
    app.exit(1);
  });

