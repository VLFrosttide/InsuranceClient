"use strict";
// Test tool for the next image processing step: separating the certificate
// page in two at the blue spine between the two panels.
//
//   npx electron tools/scansplit.cjs <input folder> <center output folder> <blue output folder>
//
// Every input page is written twice, each time with a straight vertical red
// line 6 px wide drawn over the full height:
//
//   center folder - the line sits at the exact pixel middle of the picture
//                   (width / 2, no detection at all);
//   blue folder   - the middle blue spine is detected and the straight line is
//                   drawn on top of it (its centre).
//
// The report (report.md in both folders, full plans in plans.json) compares
// the two: where the spine is, how wide it is, how far the pixel-count line
// misses it and how many of its 6 px land on the spine. The spine is only
// accepted when it runs nearly the full height of the page - that is what
// tells it apart from pen ink and stamps.
//
// The blue rule is the same one src/scanOrient.js uses for the outline; the
// detection is kept as plain functions on { width, height, data } (BGRA, the
// byte order Electron's nativeImage.toBitmap()/createFromBitmap() use on
// Windows) so it can move into src/ once the results are approved.
const fs = require("fs");
const path = require("path");
const { app, nativeImage } = require("electron");

const PICTURE_EXTENSIONS = new Set([".jpg", ".jpeg", ".png", ".bmp"]);

// Same blue thresholds as src/scanOrient.js: the spine has to be recognisably
// blue by exactly the rule the orientation step uses.
const BLUE_MIN_B = 85;
const BLUE_MIN_BR = 22;
const BLUE_MIN_BG = 6;

// The divider is a straight red line, 6 px wide, over the full page height.
const LINE_WIDTH = 6;
const RED_B = 0;
const RED_G = 0;
const RED_R = 255;

// The spine runs top to bottom between the two panels near the middle of the
// page, so only the central window is searched: the outer blue border can
// never count. The vertical share keeps the top/bottom border out of the scan.
const WINDOW_X0 = 0.25;
const WINDOW_X1 = 0.75;
const WINDOW_Y0 = 0.12;
const WINDOW_Y1 = 0.88;

// The spine is the one blue band that spans the interior height: at least 80 %
// of the scanned rows. A column counts as part of the band from 20 % coverage
// up, and small gaps (a bright fold or faded stripe down the spine drops a few
// columns below that) are bridged for up to SPINE_GAP px, so the band stays one
// piece and its centre is the spine's centre. A band a few px wide is an ink
// streak, and a band wider than 12 % of the page is not a spine either.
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
 * between the two panels. Returns { found, coverage, ... }: the band's pixel
 * columns [x0, x1] (inclusive) and its centre in continuous coordinates (pixel
 * i spans [i, i + 1], so the centre is (x0 + x1 + 1) / 2). `skew` is the
 * difference between the band's mean centre at the bottom and at the top of
 * the interior - reported, not followed: the line drawn is always vertical.
 */
function findMiddleSpine(image) {
  const { width: W, height: H, data } = image;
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
  // the interior rows, bridging internal gaps up to SPINE_GAP px wide (a
  // bright fold line or a faded stripe inside the spine).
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
  if (bandWidth < SPINE_MIN_WIDTH || bandWidth > W * SPINE_MAX_SHARE) {
    return { found: false, coverage: coverage, width: bandWidth, reason: "band-width" };
  }
  const center = (bandX0 + bandX1 + 1) / 2;
  // How much of the band is really blue: 100 % on a clean spine, lower where
  // the fold stripe runs down it.
  let bandBlue = 0;
  for (let c = start; c <= end; c += 1) bandBlue += counts[c];
  const fill = bandBlue / (bandWidth * rows);

  // Verticality probe: the band's mean centre in the top and bottom thirds of
  // the interior. How far the mean pixel moves says how vertical the spine is.
  const third = Math.max(1, Math.floor(rows / 3));
  const meanCenter = (from, to) => {
    let sum = 0;
    let count = 0;
    const fromX = Math.max(0, bandX0 - 2);
    const toX = Math.min(W - 1, bandX1 + 2);
    for (let y = from; y < to; y += 1) {
      for (let x = fromX; x <= toX; x += 1) {
        if (isBlue(data, (y * W + x) * 4)) {
          sum += x + 0.5;
          count += 1;
        }
      }
    }
    return count > 0 ? sum / count : center;
  };
  const topCenter = meanCenter(y0, y0 + third);
  const bottomCenter = meanCenter(y1 - third, y1);

  return {
    found: true,
    x0: bandX0,
    x1: bandX1,
    center: center,
    width: bandWidth,
    coverage: coverage,
    fill: fill,
    topCenter: topCenter,
    bottomCenter: bottomCenter,
    skew: bottomCenter - topCenter,
  };
}

/**
 * Draws the straight vertical red line over the whole height, centred on
 * `centerX` (continuous coordinates). Returns the columns it covers.
 */
function drawVerticalLine(image, centerX) {
  const { width: W, height: H, data } = image;
  let start = Math.floor(centerX - LINE_WIDTH / 2);
  if (start < 0) start = 0;
  if (start + LINE_WIDTH > W) start = W - LINE_WIDTH;
  for (let y = 0; y < H; y += 1) {
    for (let dx = 0; dx < LINE_WIDTH; dx += 1) {
      const i = (y * W + start + dx) * 4;
      data[i] = RED_B;
      data[i + 1] = RED_G;
      data[i + 2] = RED_R;
      data[i + 3] = 255;
    }
  }
  return { x0: start, x1: start + LINE_WIDTH - 1, center: start + LINE_WIDTH / 2 };
}


const pad = (text, width) => String(text).padEnd(width).slice(0, width);
const padStart = (text, width) => String(text).padStart(width).slice(0, width);

function table(headers, rows, widths) {
  const header = headers
    .map((text, i) => (i === 0 ? pad(text, widths[i]) : padStart(text, widths[i])))
    .join(" | ");
  const line = widths.map((w) => "-".repeat(w)).join("-|-");
  const body = rows.map((row) =>
    row
      .map((text, i) => (i === 0 ? pad(text, widths[i]) : padStart(text, widths[i])))
      .join(" | ")
  );
  return [header, line, ...body];
}

async function run() {
  const argv = process.argv.slice(2);
  const inputDir = argv[0] ? path.resolve(argv[0]) : "";
  const centerDir = argv[1] ? path.resolve(argv[1]) : "";
  const blueDir = argv[2] ? path.resolve(argv[2]) : "";
  if (!inputDir || !centerDir || !blueDir) {
    console.error(
      "Usage: npx electron tools/scansplit.cjs <input folder> <center output folder> <blue output folder>"
    );
    return 2;
  }
  if (!fs.existsSync(inputDir)) {
    console.error(`Input folder not found: ${inputDir}`);
    return 2;
  }
  fs.mkdirSync(centerDir, { recursive: true });
  fs.mkdirSync(blueDir, { recursive: true });

  const names = fs
    .readdirSync(inputDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && PICTURE_EXTENSIONS.has(path.extname(entry.name).toLowerCase()))
    .map((entry) => entry.name)
    .sort();

  const encode = (picture) =>
    nativeImage.createFromBitmap(Buffer.from(picture.data), {
      width: picture.width,
      height: picture.height,
    });

  const rows = [];
  const centerPlans = {};
  const bluePlans = {};
  const started = Date.now();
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

    const spine = findMiddleSpine(image);
    const naiveCenter = size.width / 2;

    const centerPicture = { width: size.width, height: size.height, data: Buffer.from(bitmap) };
    const centerLine = drawVerticalLine(centerPicture, naiveCenter);

    const bluePicture = { width: size.width, height: size.height, data: Buffer.from(bitmap) };
    const blueLine = spine.found ? drawVerticalLine(bluePicture, spine.center) : null;

    const stem = name.replace(/\.[^.]+$/, "");
    const centerName = `${stem}_center.jpg`;
    const blueName = `${stem}_blue.jpg`;
    fs.writeFileSync(path.join(centerDir, centerName), encode(centerPicture).toJPEG(92));
    fs.writeFileSync(path.join(blueDir, blueName), encode(bluePicture).toJPEG(92));

    // How much of the pixel-count line lands on the spine's blue band.
    let overlap = 0;
    if (spine.found) {
      overlap = Math.max(
        0,
        Math.min(centerLine.x1, spine.x1) - Math.max(centerLine.x0, spine.x0) + 1
      );
    }
    const delta = spine.found ? spine.center - naiveCenter : NaN;

    centerPlans[centerName] = {
      mode: "center",
      width: size.width,
      height: size.height,
      line: centerLine,
      spine: spine,
      deltaPx: spine.found ? Math.round(delta * 100) / 100 : null,
      lineOnSpinePx: spine.found ? overlap : null,
    };
    bluePlans[blueName] = {
      mode: "blue",
      width: size.width,
      height: size.height,
      line: blueLine,
      spine: spine,
      deltaPx: spine.found ? Math.round(delta * 100) / 100 : null,
      lineOnSpinePx: spine.found ? overlap : null,
    };

    const flags = spine.found
      ? `spine ok fill ${(spine.fill * 100).toFixed(0)}% skew ${spine.skew >= 0 ? "+" : ""}${spine.skew.toFixed(1)}`
      : `spine NO (${spine.reason || "no-spine"})`;
    rows.push([
      name,
      `${size.width}x${size.height}`,
      naiveCenter.toFixed(1),
      spine.found ? `${spine.x0}-${spine.x1}` : "-",
      spine.found ? String(spine.width) : "-",
      spine.found ? spine.center.toFixed(1) : "-",
      spine.found ? `${(spine.coverage * 100).toFixed(0)}%` : "-",
      spine.found ? `${delta >= 0 ? "+" : ""}${delta.toFixed(1)}` : "-",
      spine.found ? `${((delta / size.width) * 100).toFixed(2)}%` : "-",
      spine.found ? `${overlap}/${LINE_WIDTH}` : "-",
      flags,
    ]);
    console.log(
      `  ${name}: ${size.width}x${size.height} naive ${naiveCenter.toFixed(1)}` +
        (spine.found
          ? `, spine ${spine.x0}-${spine.x1} (w ${spine.width}) center ${spine.center.toFixed(1)}, delta ${delta >= 0 ? "+" : ""}${delta.toFixed(1)} px, ${overlap}/6 px on spine`
          : `, ${flags}`)
    );
  }

  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  const columns = [
    "file",
    "input",
    "naive x",
    "spine band",
    "w",
    "spine x",
    "cov",
    "delta px",
    "delta %",
    "on spine",
    "checks",
  ];
  const widths = [42, 9, 7, 12, 3, 7, 5, 8, 8, 8, 24];
  const out = table(columns, rows, widths);
  const intro = [
    "`naive x` is the pixel-count middle (width / 2) - the line in the center folder.",
    "`spine band` is the detected blue spine's pixel columns [x0, x1] (inclusive) and `spine x` its centre - the line in the blue folder.",
    "`w` is the spine's width, `cov` the share of scanned rows it spans, `delta` = spine x - naive x,",
    "`on spine` how many of the naive line's 6 px land on the spine band,",
    "`skew` is how far the spine's mean centre moves from top to bottom of the page (px) - reported, the line is always vertical.",
  ];
  const report = (mode) =>
    [
      `# Split line test - ${mode} folder (${names.length} pictures, ${seconds} s)`,
      "",
      mode === "center"
        ? "Every page with a 6 px red line at the exact pixel middle (`width / 2`), no detection."
        : "Every page with a 6 px straight red line centred on the detected middle blue spine.",
      "",
      ...intro,
      "",
      "```",
      ...out,
      "```",
      "",
    ].join("\n");

  fs.writeFileSync(path.join(centerDir, "report.md"), report("center"), "utf8");
  fs.writeFileSync(path.join(blueDir, "report.md"), report("blue"), "utf8");
  fs.writeFileSync(path.join(centerDir, "plans.json"), JSON.stringify(centerPlans, null, 2), "utf8");
  fs.writeFileSync(path.join(blueDir, "plans.json"), JSON.stringify(bluePlans, null, 2), "utf8");

  console.log("\n" + out.join("\n"));
  console.log(`\n${names.length} pictures in ${seconds} s`);
  console.log(`  center: ${path.join(centerDir, "report.md")}`);
  console.log(`  blue:   ${path.join(blueDir, "report.md")}`);
  return rows.some((row) => /cannot decode|spine NO/.test(row[row.length - 1])) ? 1 : 0;
}

app
  .whenReady()
  .then(run)
  .then((code) => app.exit(code))
  .catch((err) => {
    console.error(err);
    app.exit(1);
  });

