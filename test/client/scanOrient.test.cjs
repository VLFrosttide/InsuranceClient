"use strict";

// Node test for the scan orientation/crop module (/src/scanOrient.js).
//
// The pictures are built in memory: a certificate page with a thick blue
// outline, a spine bar, thin printed lines and a dense dark block where the QR
// code sits, put into a larger canvas turned by a quarter turn plus a tilt.
// No customer document is in the repository (see README).
//
// Run with:  node test/client/scanOrient.test.cjs   (or: npm test)

const path = require("path");
const { pathToFileURL } = require("url");

const ROOT = path.join(__dirname, "..", "..");

let passed = 0;
let failed = 0;
async function check(name, fn) {
  try {
    await fn();
    passed++;
    console.log("  PASS  " + name);
  } catch (err) {
    failed++;
    console.log("  FAIL  " + name + "  -> " + (err && err.stack ? err.stack : err));
  }
}
function ok(cond, msg) {
  if (!cond) throw new Error(msg || "expected truthy");
}
function eq(actual, expected, msg) {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error((msg || "values differ") + ` (got ${a}, want ${b})`);
}
function near(actual, expected, tolerance, msg) {
  if (!(Math.abs(actual - expected) <= tolerance)) {
    throw new Error(`${msg || "values differ"} (got ${actual}, want ${expected} +- ${tolerance})`);
  }
}
// Two angles the same way round.
function sameAngle(actual, expected, tolerance, msg) {
  const gap = Math.abs(((actual - expected + 540) % 360) - 180);
  near(gap, 0, tolerance, msg);
}

const OUTLINE = [180, 150, 120]; // BGRA of the printed blue
const INK = [215, 95, 70]; // blue pen ink: blue, but thin and small
const DARK = [25, 25, 25];
const PAPER = [238, 238, 238];

function makeCanvas(width, height) {
  const data = Buffer.alloc(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = PAPER[0];
    data[i + 1] = PAPER[1];
    data[i + 2] = PAPER[2];
    data[i + 3] = 255;
  }
  return { width, height, data };
}
function fillRect(image, x0, y0, x1, y1, color) {
  const startX = Math.max(0, Math.round(x0));
  const startY = Math.max(0, Math.round(y0));
  const endX = Math.min(image.width, Math.round(x1));
  const endY = Math.min(image.height, Math.round(y1));
  for (let y = startY; y < endY; y += 1) {
    for (let x = startX; x < endX; x += 1) {
      const i = (y * image.width + x) * 4;
      image.data[i] = color[0];
      image.data[i + 1] = color[1];
      image.data[i + 2] = color[2];
      image.data[i + 3] = 255;
    }
  }
}

/**
 * The upright certificate: a landscape page with a thick blue outline, the
 * thicker spine bar between its two panels, thin printed lines and a dense
 * dark block where the QR code is (bottom right unless said otherwise).
 */
function uprightPage({
  width = 480,
  height = 320,
  border = 12,
  blockCorner = "br",
  blockSize = 56,
  missing = "",
} = {}) {
  const page = makeCanvas(width, height);
  if (!missing.includes("l")) fillRect(page, 0, 0, border, height, OUTLINE);
  if (!missing.includes("r")) fillRect(page, width - border, 0, width, height, OUTLINE);
  if (!missing.includes("t")) fillRect(page, 0, 0, width, border, OUTLINE);
  if (!missing.includes("b")) fillRect(page, 0, height - border, width, height, OUTLINE);
  fillRect(page, width / 2 - 8, 0, width / 2 + 8, height, OUTLINE);
  // thin printed rows: dark enough to look like text, too sparse for a QR
  for (let y = 40; y < height - 30; y += 26) {
    fillRect(page, 30, y, width * 0.42, y + 2, DARK);
    fillRect(page, width * 0.55, y, width * 0.88, y + 2, DARK);
  }
  if (blockSize > 0) {
    const margin = 20;
    let bx = margin;
    let by = margin;
    if (blockCorner === "br") {
      bx = width - margin - blockSize;
      by = height - margin - blockSize;
    } else if (blockCorner === "bl") {
      bx = margin;
      by = height - margin - blockSize;
    } else if (blockCorner === "tr") {
      bx = width - margin - blockSize;
      by = margin;
    }
    // a solid dark square: at the cell size the analysis works at, a real QR
    // code (dark and white modules close together) reads as a dense block too
    fillRect(page, bx, by, bx + blockSize, by + blockSize, DARK);
  }
  return page;
}

/**
 * Puts the upright page into a bigger canvas, content turned counter-clockwise
 * by `turnDeg + tiltDeg` degrees (nearest neighbour - the analysis must not
 * lean on smooth edges).
 */
function photograph(
  page,
  { turnDeg = 0, tiltDeg = 0, canvasWidth = 640, canvasHeight = 760, atX = 0.5, atY = 0.5 } = {}
) {
  const canvas = makeCanvas(canvasWidth, canvasHeight);
  const radians = ((turnDeg + tiltDeg) * Math.PI) / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  const cx = page.width / 2;
  const cy = page.height / 2;
  const ncx = atX * canvasWidth;
  const ncy = atY * canvasHeight;
  for (let y = 0; y < canvasHeight; y += 1) {
    for (let x = 0; x < canvasWidth; x += 1) {
      const dx = x + 0.5 - ncx;
      const dy = y + 0.5 - ncy;
      const sx = cx + dx * cos - dy * sin;
      const sy = cy + dx * sin + dy * cos;
      if (sx < 0 || sy < 0 || sx >= page.width || sy >= page.height) continue;
      const si = (Math.floor(sy) * page.width + Math.floor(sx)) * 4;
      const di = (y * canvasWidth + x) * 4;
      canvas.data[di] = page.data[si];
      canvas.data[di + 1] = page.data[si + 1];
      canvas.data[di + 2] = page.data[si + 2];
      canvas.data[di + 3] = 255;
    }
  }
  return canvas;
}

// A stand-in QR decoder: the positions the QR code's corners would have in the
// photograph, worked out from where the page was put.
function fakeDecoder({ page, turnDeg = 0, tiltDeg = 0, blockCorner = "br", blockSize = 56 }) {
  const radians = ((turnDeg + tiltDeg) * Math.PI) / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  const ncx = 0.5 * 640;
  const ncy = 0.5 * 760;
  const cx = page.width / 2;
  const cy = page.height / 2;
  const half = (blockSize ?? 56) / 2;
  const margin = 20;
  const right = blockCorner === "br" || blockCorner === "tr";
  const bottom = blockCorner === "br" || blockCorner === "bl";
  const bx = right ? page.width - margin - half : margin + half;
  const by = bottom ? page.height - margin - half : margin + half;
  const place = (px, py) => {
    const dx = px - cx;
    const dy = py - cy;
    return { x: ncx + dx * cos + dy * sin, y: ncy - dx * sin + dy * cos };
  };
  return () => ({
    text: "TEST-QR",
    topLeft: place(bx - half, by - half),
    topRight: place(bx + half, by - half),
    bottomLeft: place(bx - half, by + half),
    bottomRight: place(bx + half, by + half),
  });
}

setTimeout(() => {
  console.error("scanOrient tests timed out");
  process.exit(1);
}, 60000).unref();

(async () => {
  const { analyzeScan, orientScan, flipPlan, rotateTransform } = await import(
    pathToFileURL(path.join(ROOT, "src", "scanOrient.js")).href
  );

  await check("rotateTransform maps a point there and back, and swaps at 90", () => {
    const turned = rotateTransform(100, 60, 90);
    eq([turned.width, turned.height], [60, 100], "size after a quarter turn");
    const [x, y] = turned.forward(10, 20);
    const [bx, by] = turned.inverse(x, y);
    near(bx, 10, 1e-9, "x round trip");
    near(by, 20, 1e-9, "y round trip");
    const tilted = rotateTransform(100, 60, 12.5);
    const [tx, ty] = tilted.forward(33, 44);
    const [rx, ry] = tilted.inverse(tx, ty);
    near(rx, 33, 1e-9, "tilted x round trip");
    near(ry, 44, 1e-9, "tilted y round trip");
  });

  await check("an upright page is kept as it is", async () => {
    const page = uprightPage();
    const photo = photograph(page, { turnDeg: 0 });
    const plan = analyzeScan(photo, { decodeQr: fakeDecoder({ page, turnDeg: 0 }) });
    ok(plan.ok, "no outline found");
    sameAngle(plan.angle, 0, 1.5, "rotation");
    eq(plan.turn, 0, "quarter turn");
    ok(plan.checks.landscape, "landscape");
    ok(plan.checks.aspectOk, "aspect");
    ok(plan.checks.qrBottomRight, "QR bottom right");
    near(plan.size.width, 480, 6, "crop width");
    near(plan.size.height, 320, 6, "crop height");
    const fixed = orientScan(photo, plan);
    eq([fixed.width, fixed.height], [plan.size.width, plan.size.height], "output size");
  });

  await check("a quarter turn is turned back (both ways)", async () => {
    const page = uprightPage();
    for (const turnDeg of [90, 270]) {
      const photo = photograph(page, { turnDeg });
      const plan = analyzeScan(photo, { decodeQr: fakeDecoder({ page, turnDeg }) });
      sameAngle(plan.angle, (360 - turnDeg) % 360, 1.5, `rotation for turn ${turnDeg}`);
      eq(plan.turn, (360 - turnDeg) % 360, `quarter turn for ${turnDeg}`);
      ok(plan.checks.landscape, `landscape for ${turnDeg}`);
      ok(plan.checks.qrBottomRight, `QR bottom right for ${turnDeg}`);
      near(plan.size.width, 480, 8, `crop width for ${turnDeg}`);
      near(plan.size.height, 320, 8, `crop height for ${turnDeg}`);
    }
  });

  await check("a half turn is turned back", async () => {
    const page = uprightPage();
    const photo = photograph(page, { turnDeg: 180 });
    const plan = analyzeScan(photo, { decodeQr: fakeDecoder({ page, turnDeg: 180 }) });
    sameAngle(plan.angle, 180, 1.5, "rotation");
    eq(plan.turn, 180, "half turn");
    ok(plan.checks.qrBottomRight, "QR bottom right");
    near(plan.size.width, 480, 8, "crop width");
  });

  await check("a tilted photo is straightened and the tilt reported", async () => {
    const page = uprightPage();
    const photo = photograph(page, { turnDeg: 90, tiltDeg: 8 });
    const plan = analyzeScan(photo, { decodeQr: fakeDecoder({ page, turnDeg: 90, tiltDeg: 8 }) });
    sameAngle(plan.angle, 360 - 98, 1.5, "rotation (quarter turn plus tilt)");
    eq(plan.turn, 270, "quarter turn");
    near(plan.tilt, -8, 1.5, "tilt reported");
    ok(plan.checks.landscape, "landscape");
    ok(plan.checks.qrBottomRight, "QR bottom right");
  });

  await check("without a QR decode the dark block still picks the way up", async () => {
    const page = uprightPage();
    const photo = photograph(page, { turnDeg: 90 });
    const plan = analyzeScan(photo, { decodeQr: () => null });
    eq(plan.qr.method, "block", "how the way up was found");
    eq(plan.turn, 270, "quarter turn");
    ok(plan.checks.qrBottomRight, "block lands bottom right");
    ok(plan.checks.landscape, "landscape");
  });

  await check("a blurred QR corner does not tilt the page", async () => {
    const page = uprightPage();
    const photo = photograph(page, { turnDeg: 90 });
    const exact = fakeDecoder({ page, turnDeg: 90 });
    // A corner a few pixels out - what a blurred or smeared code gives jsQR -
    // is some 4 degrees of tilt at this code's size (56 px between corners).
    const blurred = () => {
      const corners = exact();
      return {
        ...corners,
        topRight: { x: corners.topRight.x + 4, y: corners.topRight.y },
      };
    };
    const plan = analyzeScan(photo, { decodeQr: blurred });
    eq(plan.qr.method, "jsqr", "the decode must still be trusted for the way up");
    eq(plan.checks.qrAgrees, true, "the two angles agree on a quarter turn");
    sameAngle(plan.angle, 270, 1.5, "the tilt must come from the outline, not the QR corner");
    near(Math.abs(plan.checks.qrTilt), 4.1, 1.2, "the QR's own tilt error must be recorded");
    ok(plan.checks.outlineEdges >= 2, "the outline's edges carried the tilt");
    const fixed = orientScan(photo, plan);
    const again = analyzeScan(fixed, { decodeQr: () => null });
    near(again.tilt, 0, 1.0, "the fixed page must be read as square");
  });

  await check("a QR that disagrees with the outline is not trusted", async () => {
    const page = uprightPage();
    const photo = photograph(page, { turnDeg: 90 });
    const exact = fakeDecoder({ page, turnDeg: 90 });
    // A code that decodes 12 degrees off the outline's own angle.
    const skewed = () => {
      const corners = exact();
      const dx = corners.topRight.x - corners.topLeft.x;
      const dy = corners.topRight.y - corners.topLeft.y;
      const radians = (12 * Math.PI) / 180;
      const cos = Math.cos(radians);
      const sin = Math.sin(radians);
      return {
        ...corners,
        topRight: {
          x: corners.topLeft.x + dx * cos - dy * sin,
          y: corners.topLeft.y + dx * sin + dy * cos,
        },
      };
    };
    const plan = analyzeScan(photo, { decodeQr: skewed });
    eq(plan.checks.qrAgrees, false, "the QR must not be trusted");
    eq(plan.qr.method, "block", "the way up falls back to the dark block");
    sameAngle(plan.angle, 270, 2, "the outline's angle is used");
    ok(plan.checks.landscape, "landscape");
    ok(plan.checks.qrBottomRight, "block lands bottom right");
  });

  await check("with no QR at all the page is laid landscape, and flipPlan turns it over", async () => {
    const page = uprightPage({ blockSize: 0 });
    const photo = photograph(page, { turnDeg: 90 });
    const plan = analyzeScan(photo, { decodeQr: () => null });
    eq(plan.qr.method, "none", "no way up found");
    ok(plan.turn === 90 || plan.turn === 270, `quarter turn must be a side turn (got ${plan.turn})`);
    ok(plan.checks.landscape, "landscape");
    const other = flipPlan(plan);
    eq(other.flip, true, "flipped");
    sameAngle(other.angle, plan.angle + 180, 0.01, "half turn apart");
    const a = orientScan(photo, plan);
    const b = orientScan(photo, other);
    eq([b.width, b.height], [a.width, a.height], "both ways up keep the same crop");
    sameAngle(flipPlan(other).angle, plan.angle, 0.01, "flipped twice is the plan again");
  });

  await check("blue pen ink is not the outline", async () => {
    const page = uprightPage();
    // thin blue pen marks inside the printed area
    fillRect(page, 60, 150, 61, 190, INK);
    fillRect(page, 62, 190, 120, 191, INK);
    fillRect(page, 200, 210, 201, 240, INK);
    const photo = photograph(page, { turnDeg: 0 });
    const plan = analyzeScan(photo, { decodeQr: fakeDecoder({ page, turnDeg: 0 }) });
    ok(plan.ok, "outline lost to the ink");
    near(plan.size.width, 480, 6, "crop width");
    near(plan.size.height, 320, 6, "crop height");
  });

  await check("a missing side of the outline still crops to the bars that are there", async () => {
    const page = uprightPage({ missing: "r" });
    const photo = photograph(page, { turnDeg: 0 });
    const plan = analyzeScan(photo, { decodeQr: fakeDecoder({ page, turnDeg: 0 }) });
    ok(plan.ok, "no outline found");
    near(plan.size.width, 480, 8, "crop width");
    near(plan.size.height, 320, 8, "crop height");
  });

  await check("a picture with no outline is handed back untouched", async () => {
    const photo = makeCanvas(640, 760);
    fillRect(photo, 200, 300, 300, 380, DARK);
    const plan = analyzeScan(photo, { decodeQr: () => null });
    eq(plan.ok, false, "an outline was found");
    eq(plan.reason, "no-blue-outline");
    const same = orientScan(photo, plan);
    eq(same.cropped, false, "cropped anyway");
    eq([same.width, same.height], [640, 760], "size changed");
    ok(same.data === photo.data, "the pixels were copied");
  });

  await check("trim drops the outline from the crop", async () => {
    const page = uprightPage();
    const photo = photograph(page, { turnDeg: 0 });
    const plan = analyzeScan(photo, { decodeQr: fakeDecoder({ page, turnDeg: 0 }) });
    ok(plan.trim.left >= 8 && plan.trim.right >= 8, "outline thickness measured");
    const kept = orientScan(photo, plan);
    const trimmed = orientScan(photo, plan, { trim: true });
    ok(
      trimmed.width <= kept.width - plan.trim.left - plan.trim.right + 2,
      `trimmed width ${trimmed.width} vs kept ${kept.width}`
    );
    ok(trimmed.height < kept.height, "trimmed height");
  });

  await check("a fixed picture is stable when read again", async () => {
    const page = uprightPage();
    const photo = photograph(page, { turnDeg: 90, tiltDeg: 4 });
    const plan = analyzeScan(photo, { decodeQr: fakeDecoder({ page, turnDeg: 90, tiltDeg: 4 }) });
    const fixed = orientScan(photo, plan);
    const again = analyzeScan(fixed, { decodeQr: () => null });
    ok(again.ok, "outline lost after the crop");
    ok(again.turn === 0 || again.turn === 180, `needs a turn: ${again.turn}`);
    near(again.tilt, 0, 2.5, "needs a tilt");
    ok(again.size.width >= fixed.width * 0.9, "width shrank");
    ok(again.size.height >= fixed.height * 0.9, "height shrank");
  });

  await check("a page that is not certificate-shaped is flagged", async () => {
    const page = uprightPage({ width: 480, height: 400 });
    const photo = photograph(page, { turnDeg: 0 });
    const plan = analyzeScan(photo, { decodeQr: fakeDecoder({ page, turnDeg: 0 }) });
    ok(plan.ok, "no outline found");
    ok(plan.checks.landscape, "landscape");
    eq(plan.checks.aspectOk, false, "aspect 1.2 must be flagged");
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});


