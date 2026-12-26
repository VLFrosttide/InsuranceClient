"use strict";

// Node test for splitting an upright certificate page at its middle blue
// spine (/src/scanSplit.js).
//
// The pages are built in memory; no customer document is in the repository
// (see README). A page with a thick blue spine between two panels is split at
// the spine's centre; a page without one is NOT cut (single-page document).
//
// Run with:  node test/client/scanSplit.test.cjs   (or: npm test)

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

const BLUE = [180, 150, 120]; // BGRA of the printed blue
const PAPER = [238, 238, 238];
const DARK = [25, 25, 25];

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
const pixel = (image, x, y) => {
  const i = (y * image.width + x) * 4;
  return [image.data[i], image.data[i + 1], image.data[i + 2]];
};

/**
 * An upright certificate-shaped page: a blue outer border and, optionally, the
 * thick blue spine between the two panels (`spine: [from, to]` in columns),
 * with a fold stripe faded out of it (`fold: [from, to]`) where given.
 */
function certificatePage({
  width = 480,
  height = 320,
  border = 10,
  spine = null,
  fold = null,
} = {}) {
  const page = makeCanvas(width, height);
  if (border > 0) {
    fillRect(page, 0, 0, width, border, BLUE);
    fillRect(page, 0, height - border, width, height, BLUE);
    fillRect(page, 0, 0, border, height, BLUE);
    fillRect(page, width - border, 0, width, height, BLUE);
  }
  if (spine) {
    fillRect(page, spine[0], 0, spine[1], height, BLUE);
    if (fold) fillRect(page, fold[0], 0, fold[1], height, PAPER);
  }
  // printed text on both panels
  fillRect(page, 40, 100, 170, 104, DARK);
  fillRect(page, width - 170, 100, width - 40, 104, DARK);
  return page;
}

setTimeout(() => {
  console.error("scanSplit tests timed out");
  process.exit(1);
}, 30000).unref();

(async () => {
  const { findMiddleSpine, splitScan, panelCrops } = await import(
    pathToFileURL(path.join(ROOT, "src", "scanSplit.js")).href
  );

  await check("two panels are split at the spine's centre", async () => {
    const page = certificatePage({ spine: [200, 225] });
    const spine = findMiddleSpine(page);
    eq(spine.found, true, "spine found");
    eq([spine.x0, spine.x1], [200, 224], "spine band columns");
    eq(spine.width, 25, "spine width");
    eq(spine.center, 212.5, "spine centre");

    const split = splitScan(page);
    eq(split.ok, true, "split ok");
    eq(split.cut, 213, "cut at the spine centre");
    eq([split.left.width, split.left.height], [213, 320], "left panel size");
    eq([split.right.width, split.right.height], [267, 320], "right panel size");
    eq(split.left.width + split.right.width, 480, "the halves cover the page");
    // The left half keeps its columns; the right half starts at the cut.
    eq(pixel(split.left, 205, 160), BLUE, "left keeps its side of the spine");
    eq(pixel(split.right, 220 - split.cut, 160), BLUE, "right keeps its side of the spine");
    eq(pixel(split.left, 50, 101), pixel(page, 50, 101), "left pixel mapping");
    eq(pixel(split.right, 300 - split.cut, 101), pixel(page, 300, 101), "right pixel mapping");
    ok(
      pixel(split.left, 5, 160)[0] === BLUE[0] &&
        pixel(split.right, 480 - 10 - split.cut + 5, 160)[0] === BLUE[0],
      "the outer border travels with each half"
    );
  });

  await check("a faded fold stripe inside the spine does not split the band", async () => {
    const page = certificatePage({ spine: [180, 205], fold: [189, 194] });
    const spine = findMiddleSpine(page);
    eq(spine.found, true, "spine still found");
    eq([spine.x0, spine.x1], [180, 204], "the whole band, across the fade");
    const split = splitScan(page);
    eq(split.ok, true, "split ok");
    eq(split.cut, Math.round(spine.center), "cut at the healed band's centre");
  });

  await check("a page with no middle spine is not split", async () => {
    const page = certificatePage({ spine: null });
    const split = splitScan(page);
    eq(split.ok, false, "must not split");
    eq(split.reason, "no-spine", "reason");
    ok(split.left === undefined && split.right === undefined, "no halves made");
    ok(split.cut === undefined, "no cut made");
  });

  await check("only the outer blue border is never a spine", async () => {
    const page = certificatePage({ spine: null, border: 15 });
    eq(findMiddleSpine(page).found, false, "the border is outside the window");
  });

  await check("a thin blue streak is not a spine", async () => {
    const page = certificatePage({ spine: [230, 233] });
    const spine = findMiddleSpine(page);
    eq(spine.found, false, "3 px streak must be rejected");
    eq(spine.reason, "band-too-thin", "reason");
    eq(splitScan(page).ok, false, "must not split on a streak");
  });

  await check("a too-wide blue area is not a spine", async () => {
    const page = certificatePage({ spine: [130, 350] });
    const spine = findMiddleSpine(page);
    eq(spine.found, false, "220 px band must be rejected");
    eq(spine.reason, "band-too-wide", "reason");
    eq(splitScan(page).ok, false, "must not split on a wide band");
  });

  await check("a spine that does not span the height is not a spine", async () => {
    const page = certificatePage({ spine: null });
    fillRect(page, 200, 0, 225, 180, BLUE); // stops halfway down the page
    const spine = findMiddleSpine(page);
    eq(spine.found, false, "a half-height band must be rejected");
    eq(spine.reason, "no-spine", "reason");
    eq(splitScan(page).ok, false, "must not split");
  });

  await check("splitScan needs a picture", async () => {
    let threw = false;
    try {
      splitScan(null);
    } catch {
      threw = true;
    }
    ok(threw, "a missing picture must throw");
  });

  await check("panelCrops cuts the border and drops the whole spine band", async () => {
    const page = certificatePage({ spine: [200, 225] });
    const crops = panelCrops(page);
    eq(crops.ok, true, "panels cut");
    eq(crops.leftBox, { x0: 7, y0: 7, x1: 198, y1: 313 }, "left box");
    eq(crops.rightBox, { x0: 227, y0: 7, x1: 473, y1: 313 }, "right box");
    eq([crops.left.width, crops.left.height], [191, 306], "left panel size");
    eq([crops.right.width, crops.right.height], [246, 306], "right panel size");
    // The kept sliver of the outer border stays at the panel's own edge...
    eq(pixel(crops.left, 0, 150), BLUE, "a thin sliver of the border is kept");
    eq(pixel(crops.left, 3, 150), PAPER, "the page itself starts after the border");
    // ...and the whole spine band is gone: the last left column is before it
    // and the first right column is after it, both paper.
    eq(pixel(crops.left, crops.left.width - 1, 150), PAPER, "left ends before the spine");
    eq(pixel(crops.right, 0, 150), PAPER, "right starts after the spine");
    // The panels map back to the page pixels they were copied from.
    eq(pixel(crops.left, 10, 10), pixel(page, 7 + 10, 7 + 10), "left pixel mapping");
    eq(pixel(crops.right, 10, 10), pixel(page, 227 + 10, 7 + 10), "right pixel mapping");
  });

  await check("panelCrops does not cut a page with no middle spine", async () => {
    const page = certificatePage({ spine: null });
    const crops = panelCrops(page);
    eq(crops.ok, false, "must not cut");
    eq(crops.reason, "no-spine", "reason");
    ok(crops.left === null && crops.right === null, "no panels made");
  });

  await check("panelCrops needs a picture", async () => {
    let threw = false;
    try {
      panelCrops(null);
    } catch {
      threw = true;
    }
    ok(threw, "a missing picture must throw");
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
