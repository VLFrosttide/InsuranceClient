"use strict";
// Orientation and cropping for photos of walk-in certificates.
//
// The scans this handles are photographs of a registration certificate: a
// thick blue outline around two printed panels and a QR code printed in one
// corner (bottom right once the page is upright). They arrive sideways,
// upside down and turned by anything up to 20 degrees, and the page only fills
// part of the picture, so the OCR engine reads slanted or turned text unless
// the picture is straightened first.
//
// The steps, all on pixels (no Electron import here, so the plain-Node tests
// can drive it - see test/client/scanOrient.test.cjs):
//
//   1. Blue outline. A blue mask, a small dilation (a blurred outline breaks
//      into pieces that the dilation joins again), connected components, and
//      only a component that is long, thick and heavy enough - the outline is
//      always the thickest blue line and about the same size. Blue pen ink
//      (stamps, signatures) is small and thin and is dropped by the same rule.
//   2. Outline angle. The smallest box that holds the outline's pixels gives
//      the angle the page is turned by and the page's own long side; the
//      certificate is always wider than tall, so that side must end up
//      horizontal. This works at any angle, not only a slight tilt.
//   3. QR orientation. The QR code is decoded (jsQR); its topLeft -> topRight
//      vector is the page's own x axis, so it gives the exact turn - tilt
//      included - and says which of the two ways up the page is. Without a
//      decode, the corner the QR's dark block sits in chooses the way up, and
//      the outline's angle still makes the page landscape.
//   4. Crop. The outline's outer rectangle, turned upright, is the picture
//      kept. The result is landscape, the aspect stays near 1.46 and the QR
//      lands bottom right - the checks the caller can rely on.
//
// Every step is a pure function of { width, height, data } with `data` in the
// byte order Electron's nativeImage.toBitmap()/createFromBitmap() use on
// Windows: BGRA, 4 bytes per pixel.
import jsQR from "jsqr";

// ---------------------------------------------------------------------------
// Tunables
// ---------------------------------------------------------------------------
// The outline is a blue band, roughly RGB 120/140/180. Blue has to beat red by
// only a little: a blurred or washed-out outline is still blue, while paper
// (warm white) and black print never are. Exported for src/scanSplit.js, which
// finds the middle spine by the same blue rule.
export const BLUE_MIN_B = 85;
export const BLUE_MIN_BR = 22;
export const BLUE_MIN_BG = 6;

// The search runs on every second pixel; the crop comes from the full picture.
const ANALYSIS_SCALE = 2;

// A blurred outline breaks into pieces; dilating the mask by this much (in
// analysis pixels) joins them again. Pen ink stays separate.
const DILATE = 2;

// The outline always is the thickest blue line and about the same size: a long
// side of a quarter of the picture, at least 8 px thick and 5000 px of ink.
// A pen stamp or signature is a few hundred px of ink at most.
const FRAME_MIN_LONGEST = 0.25; // share of the shorter picture side
const FRAME_MIN_THICKNESS = 8; // px, full picture
const FRAME_MIN_AREA = 5000; // px, full picture

// The QR code's modules are dark on white paper.
const DARK_FOR_QR = 130;
const QR_CELL = 8; // analysis pixels per darkness cell
const QR_CELL_DARK = 0.25; // share of dark pixels for a cell to count

// The QA test: the QR's own angle and the outline's fitted angle must agree to
// within this many degrees (a half turn apart is the same page box). A genuine
// QR corner error is a degree or two; more than this means the code decoded is
// not this page's, or the outline's angle is wrong - either way the QR is not
// trusted for the way up.
const QR_AGREEMENT_DEG = 10;

// The upright certificate is wider than tall, about 1.46 : 1.
export const ASPECT_MIN = 1.3;
export const ASPECT_MAX = 1.65;

const round3 = (value) => Math.round(value * 1000) / 1000;
const normalizeDeg = (value) => ((value % 360) + 360) % 360;
// How far apart two angles are when a half turn does not matter (the outline's
// box is the same either way round).
function angleGap180(a, b) {
  const gap = Math.abs((a - b) % 180);
  return Math.min(gap, 180 - gap);
}

// ---------------------------------------------------------------------------
// Picture helpers
// ---------------------------------------------------------------------------
// One (x, y) point in a picture is a continuous coordinate over the pixels:
// the picture spans [0, width] x [0, height] and pixel i starts at i, so its
// centre is i + 0.5. All rotations and crops below work in that space.

/**
 * Rotates a picture by `angleDeg` degrees counter-clockwise (as seen on
 * screen) and returns the geometry of the result: its size and the mapping of
 * points both ways. The inverse map is what the resampler samples with.
 */
export function rotateTransform(width, height, angleDeg) {
  const radians = (angleDeg * Math.PI) / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  // The 1e-6 takes the float noise off exact quarter turns: cos(90 deg) is
  // 6e-17, which would otherwise round a 60 px side up to 61.
  const newWidth = Math.max(1, Math.ceil(Math.abs(width * cos) + Math.abs(height * sin) - 1e-6));
  const newHeight = Math.max(1, Math.ceil(Math.abs(width * sin) + Math.abs(height * cos) - 1e-6));
  const cx = width / 2;
  const cy = height / 2;
  const ncx = newWidth / 2;
  const ncy = newHeight / 2;
  return {
    width: newWidth,
    height: newHeight,
    // Old point -> the same point in the rotated picture.
    forward(x, y) {
      const dx = x - cx;
      const dy = y - cy;
      return [ncx + dx * cos + dy * sin, ncy - dx * sin + dy * cos];
    },
    // Point in the rotated picture -> where it was in the old picture.
    inverse(x, y) {
      const dx = x - ncx;
      const dy = y - ncy;
      return [cx + dx * cos - dy * sin, cy + dx * sin + dy * cos];
    },
  };
}

/** Bilinear sample of one BGRA pixel at a continuous point; writes BGRA. */
function sampleBilinear(data, width, height, x, y, out, offset) {
  if (!(x >= 0.5)) x = 0.5;
  else if (x > width - 0.5) x = width - 0.5;
  if (!(y >= 0.5)) y = 0.5;
  else if (y > height - 0.5) y = height - 0.5;
  const fx = x - 0.5;
  const fy = y - 0.5;
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const x1 = x0 + 1 < width ? x0 + 1 : x0;
  const y1 = y0 + 1 < height ? y0 + 1 : y0;
  const tx = fx - x0;
  const ty = fy - y0;
  const i00 = (y0 * width + x0) * 4;
  const i10 = (y0 * width + x1) * 4;
  const i01 = (y1 * width + x0) * 4;
  const i11 = (y1 * width + x1) * 4;
  for (let c = 0; c < 3; c += 1) {
    const top = data[i00 + c] * (1 - tx) + data[i10 + c] * tx;
    const bottom = data[i01 + c] * (1 - tx) + data[i11 + c] * tx;
    out[offset + c] = Math.round(top * (1 - ty) + bottom * ty);
  }
  out[offset + 3] = 255;
}

/**
 * The half-size blue mask and grey picture the analysis runs on. A mask pixel
 * is blue when any of its 2x2 source pixels is, so a thin line is not lost to
 * the downscale.
 */
function analysisPixels(image) {
  const { width: W, height: H, data } = image;
  const w2 = Math.floor(W / ANALYSIS_SCALE);
  const h2 = Math.floor(H / ANALYSIS_SCALE);
  const mask = new Uint8Array(w2 * h2);
  const gray = new Uint8Array(w2 * h2);
  const total = ANALYSIS_SCALE * ANALYSIS_SCALE;
  for (let y = 0; y < h2; y += 1) {
    for (let x = 0; x < w2; x += 1) {
      let blue = 0;
      let sum = 0;
      for (let dy = 0; dy < ANALYSIS_SCALE; dy += 1) {
        for (let dx = 0; dx < ANALYSIS_SCALE; dx += 1) {
          const i = ((y * ANALYSIS_SCALE + dy) * W + x * ANALYSIS_SCALE + dx) * 4;
          const b = data[i];
          const g = data[i + 1];
          const r = data[i + 2];
          if (b > BLUE_MIN_B && b - r > BLUE_MIN_BR && b - g > BLUE_MIN_BG) blue = 1;
          sum += (r * 299 + g * 587 + b * 114) / 1000;
        }
      }
      mask[y * w2 + x] = blue;
      gray[y * w2 + x] = Math.round(sum / total);
    }
  }
  return { w2, h2, mask, gray };
}

/** Grows a mask by `radius` pixels in every direction (a square dilation). */
function dilateMask(mask, width, height, radius) {
  let current = mask;
  for (let step = 0; step < radius; step += 1) {
    const next = new Uint8Array(current);
    for (let y = 0; y < height; y += 1) {
      const row = y * width;
      for (let x = 0; x < width; x += 1) {
        if (!current[row + x]) continue;
        if (x > 0) next[row + x - 1] = 1;
        if (x < width - 1) next[row + x + 1] = 1;
        if (y > 0) next[row - width + x] = 1;
        if (y < height - 1) next[row + width + x] = 1;
      }
    }
    current = next;
  }
  return current;
}

/**
 * 4-connected components of the dilated mask. Each component keeps only the
 * pixels that were really blue (`pixels`, analysis-size indices) and its box;
 * the dilation is just what joined them.
 */
function outlineComponents(dilated, mask, width, height) {
  const label = new Int32Array(width * height).fill(-1);
  const stack = new Int32Array(width * height);
  const components = [];
  for (let start = 0; start < width * height; start += 1) {
    if (!dilated[start] || label[start] !== -1) continue;
    const id = components.length;
    let top = 0;
    stack[top++] = start;
    label[start] = id;
    const pixels = [];
    while (top > 0) {
      const p = stack[--top];
      if (mask[p]) pixels.push(p);
      const x = p % width;
      const y = (p - x) / width;
      if (x > 0) {
        const n = p - 1;
        if (dilated[n] && label[n] === -1) {
          label[n] = id;
          stack[top++] = n;
        }
      }
      if (x < width - 1) {
        const n = p + 1;
        if (dilated[n] && label[n] === -1) {
          label[n] = id;
          stack[top++] = n;
        }
      }
      if (y > 0) {
        const n = p - width;
        if (dilated[n] && label[n] === -1) {
          label[n] = id;
          stack[top++] = n;
        }
      }
      if (y < height - 1) {
        const n = p + width;
        if (dilated[n] && label[n] === -1) {
          label[n] = id;
          stack[top++] = n;
        }
      }
    }
    if (pixels.length >= 200) components.push({ pixels, count: pixels.length });
  }
  return components;
}

// ---------------------------------------------------------------------------
// The blue outline
// ---------------------------------------------------------------------------
/**
 * The outline among the blue components: the big, thick one. Anything that is
 * not long, thick and heavy enough is pen ink and is ignored.
 */
function pickFrame(components, gridWidth, width, height) {
  const minSide = Math.min(width, height);
  let best = null;
  for (const component of components) {
    let minX = gridWidth;
    let minY = Infinity;
    let maxX = 0;
    let maxY = 0;
    for (const p of component.pixels) {
      const x = p % gridWidth;
      const y = (p - x) / gridWidth;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    const longest = Math.max(maxX - minX + 1, maxY - minY + 1) * ANALYSIS_SCALE;
    const area = component.count * ANALYSIS_SCALE * ANALYSIS_SCALE;
    const thickness = area / longest;
    component.box = { minX, minY, maxX, maxY };
    component.longest = longest;
    component.area = area;
    component.thickness = thickness;
    if (longest < FRAME_MIN_LONGEST * minSide) continue;
    if (thickness < FRAME_MIN_THICKNESS) continue;
    if (area < FRAME_MIN_AREA) continue;
    if (!best || area > best.area) best = component;
  }
  return best;
}

/** The box of the outline's pixels turned by `angleDeg` (half-size units). */
function boxAt(xs, ys, count, stride, angleDeg) {
  const radians = (angleDeg * Math.PI) / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  for (let i = 0; i < count; i += stride) {
    const u = xs[i] * cos + ys[i] * sin;
    const v = -xs[i] * sin + ys[i] * cos;
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
  }
  return { width: maxU - minU, height: maxV - minV, area: (maxU - minU) * (maxV - minV) };
}

/**
 * The smallest box that holds the outline's pixels, and the counter-clockwise
 * angle that turns the outline to sit square on the picture's axes. The box is
 * the same at a quarter turn, so the angle is normalised to [0, 90) and the
 * width/height belong to it. Sizes are full-picture pixels.
 */
function minAreaBox(component, gridWidth) {
  const pixels = component.pixels;
  const count = pixels.length;
  const xs = new Float64Array(count);
  const ys = new Float64Array(count);
  for (let i = 0; i < count; i += 1) {
    const p = pixels[i];
    const x = p % gridWidth;
    xs[i] = x + 0.5;
    ys[i] = (p - x) / gridWidth + 0.5;
  }
  const stride = Math.max(1, Math.floor(count / 4000));
  let best = { angle: 0, width: 0, height: 0, area: Infinity };
  for (let angle = -45; angle < 45; angle += 0.5) {
    const box = boxAt(xs, ys, count, stride, angle);
    if (box.area < best.area) best = { angle, ...box };
  }
  for (let angle = best.angle - 0.5; angle <= best.angle + 0.5; angle += 0.02) {
    const box = boxAt(xs, ys, count, 1, angle);
    if (box.area < best.area) best = { angle, ...box };
  }
  let angle = best.angle;
  let boxWidth = best.width;
  let boxHeight = best.height;
  while (angle < 0) {
    angle += 90;
    const swap = boxWidth;
    boxWidth = boxHeight;
    boxHeight = swap;
  }
  while (angle >= 90) {
    angle -= 90;
    const swap = boxWidth;
    boxWidth = boxHeight;
    boxHeight = swap;
  }
  return {
    angle,
    width: boxWidth * ANALYSIS_SCALE,
    height: boxHeight * ANALYSIS_SCALE,
  };
}

// ---------------------------------------------------------------------------
// The QR code
// ---------------------------------------------------------------------------
/**
 * The densest dark block of the picture at cell resolution: the QR code sits
 * in it. A block is scored by how dark it is, how completely it fills its box
 * and how square it is, so printed text (sparse, wide) loses to the QR.
 * Coordinates are analysis (half-size) pixels.
 */
function darkBlock(gray, width, height) {
  const cols = Math.floor(width / QR_CELL);
  const rows = Math.floor(height / QR_CELL);
  if (cols < 2 || rows < 2) return null;
  const density = new Float32Array(cols * rows);
  for (let cy = 0; cy < rows; cy += 1) {
    for (let cx = 0; cx < cols; cx += 1) {
      let dark = 0;
      for (let y = 0; y < QR_CELL; y += 1) {
        const row = (cy * QR_CELL + y) * width + cx * QR_CELL;
        for (let x = 0; x < QR_CELL; x += 1) {
          if (gray[row + x] < DARK_FOR_QR) dark += 1;
        }
      }
      density[cy * cols + cx] = dark / (QR_CELL * QR_CELL);
    }
  }
  const seen = new Uint8Array(cols * rows);
  const stack = [];
  let best = null;
  for (let start = 0; start < cols * rows; start += 1) {
    if (seen[start] || density[start] < QR_CELL_DARK) continue;
    const cells = [];
    let minX = cols;
    let minY = rows;
    let maxX = 0;
    let maxY = 0;
    seen[start] = 1;
    stack.push(start);
    while (stack.length > 0) {
      const cell = stack.pop();
      cells.push(cell);
      const cx = cell % cols;
      const cy = (cell - cx) / cols;
      if (cx < minX) minX = cx;
      if (cx > maxX) maxX = cx;
      if (cy < minY) minY = cy;
      if (cy > maxY) maxY = cy;
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          const nx = cx + dx;
          const ny = cy + dy;
          if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
          const n = ny * cols + nx;
          if (seen[n] || density[n] < QR_CELL_DARK) continue;
          seen[n] = 1;
          stack.push(n);
        }
      }
    }
    if (cells.length < 3) continue;
    const boxCells = (maxX - minX + 1) * (maxY - minY + 1);
    const boxW = maxX - minX + 1;
    const boxH = maxY - minY + 1;
    let mass = 0;
    for (const cell of cells) mass += density[cell];
    const compactness = cells.length / boxCells;
    const meanDensity = mass / cells.length;
    const squareness = Math.min(boxW, boxH) / Math.max(boxW, boxH);
    const score = meanDensity * compactness * squareness * Math.min(1, cells.length / 8);
    if (!best || score > best.score) best = { score, minX, minY, maxX, maxY };
  }
  if (!best || best.score < 0.12) return null;
  const x0 = best.minX * QR_CELL;
  const y0 = best.minY * QR_CELL;
  const x1 = (best.maxX + 1) * QR_CELL;
  const y1 = (best.maxY + 1) * QR_CELL;
  return {
    x0,
    y0,
    x1,
    y1,
    cx: (x0 + x1) / 2,
    cy: (y0 + y1) / 2,
    width: x1 - x0,
    height: y1 - y0,
    score: best.score,
  };
}

/** Grows a box by a share of its longer side, kept inside the picture. */
function expandRegion(box, width, height, share) {
  const pad = Math.max(box.x1 - box.x0, box.y1 - box.y0) * share;
  const x0 = Math.max(0, Math.floor(box.x0 - pad));
  const y0 = Math.max(0, Math.floor(box.y0 - pad));
  const x1 = Math.min(width, Math.ceil(box.x1 + pad));
  const y1 = Math.min(height, Math.ceil(box.y1 + pad));
  return { x: x0, y: y0, width: Math.max(1, x1 - x0), height: Math.max(1, y1 - y0) };
}

/**
 * Decodes the QR code in `region` of the picture with jsQR. `scale` resamples
 * the region first (3 = three times bigger, 0.5 = half size), which is what
 * makes the small, blurry code of a phone photo readable. `angle` (degrees,
 * counter-clockwise) reads the region from the picture turned by that angle,
 * so the caller can point at the page in its own coordinates. The corners come
 * back in picture coordinates; null when no QR code is there.
 */
export function decodeQrRegion(image, { region, scale, angle = 0 }) {
  const { width: W, height: H, data } = image;
  const w = Math.max(1, Math.round(region.width * scale));
  const h = Math.max(1, Math.round(region.height * scale));
  if (w * h > 16 * 1000 * 1000) return null;
  const turned = rotateTransform(W, H, angle);
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y += 1) {
    const ry = region.y + (y + 0.5) / scale;
    for (let x = 0; x < w; x += 1) {
      const rx = region.x + (x + 0.5) / scale;
      const [sx, sy] = turned.inverse(rx, ry);
      sampleBilinear(data, W, H, sx, sy, rgba, (y * w + x) * 4);
    }
  }
  // jsQR wants red first; the buffer is BGRA.
  for (let i = 0; i < rgba.length; i += 4) {
    const b = rgba[i];
    rgba[i] = rgba[i + 2];
    rgba[i + 2] = b;
  }
  const found = jsQR(rgba, w, h, { inversionAttempts: "attemptBoth" });
  if (!found || !found.location) return null;
  const toPicture = (point) => {
    const [x, y] = turned.inverse(region.x + point.x / scale, region.y + point.y / scale);
    return { x, y };
  };
  return {
    text: typeof found.data === "string" ? found.data : "",
    topLeft: toPicture(found.location.topLeftCorner),
    topRight: toPicture(found.location.topRightCorner),
    bottomLeft: toPicture(found.location.bottomLeftCorner),
    bottomRight: toPicture(found.location.bottomRightCorner),
  };
}

// ---------------------------------------------------------------------------
// The plan
// ---------------------------------------------------------------------------
function cornerOf(x, y, box) {
  const midX = (box.x0 + box.x1) / 2;
  const midY = (box.y0 + box.y1) / 2;
  return (y > midY ? "b" : "t") + (x > midX ? "r" : "l");
}

// How thick the outline is on each side of its box, in upright pixels: the
// width of the blue band, measured from the box's edge along the middle of
// the side. The spine bar dividing the two panels runs down the middle of the
// page and is thicker than the border, so the bands stay away from it.
function outlineThickness(points, box) {
  const w = box.x1 - box.x0;
  const h = box.y1 - box.y0;
  const band = 80;
  const sides = { left: 0, top: 0, right: 0, bottom: 0 };
  for (const [u, v] of points) {
    if (v > box.y0 + 0.3 * h && v < box.y0 + 0.7 * h) {
      if (u - box.x0 < band) sides.left = Math.max(sides.left, u - box.x0 + 0.5);
      if (box.x1 - u < band) sides.right = Math.max(sides.right, box.x1 - u + 0.5);
    }
    if (u > box.x0 + 0.15 * w && u < box.x0 + 0.35 * w) {
      if (v - box.y0 < band) sides.top = Math.max(sides.top, v - box.y0 + 0.5);
      if (box.y1 - v < band) sides.bottom = Math.max(sides.bottom, box.y1 - v + 0.5);
    }
  }
  return {
    left: Math.round(sides.left),
    top: Math.round(sides.top),
    right: Math.round(sides.right),
    bottom: Math.round(sides.bottom),
  };
}

// The outline's pixels in the picture as `turned` rotates it, and the box they
// fill there. The box is the page's own rectangle.
function turnedBox(frame, gridWidth, turned) {
  const points = [];
  let minU = Infinity;
  let minV = Infinity;
  let maxU = -Infinity;
  let maxV = -Infinity;
  for (const p of frame.pixels) {
    const x = p % gridWidth;
    const y = (p - x) / gridWidth;
    const [u, v] = turned.forward((x + 0.5) * ANALYSIS_SCALE, (y + 0.5) * ANALYSIS_SCALE);
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
    points.push([u, v]);
  }
  return {
    points,
    box: {
      x0: Math.max(0, Math.floor(minU - 1)),
      y0: Math.max(0, Math.floor(minV - 1)),
      x1: Math.min(turned.width, Math.ceil(maxU + 1)),
      y1: Math.min(turned.height, Math.ceil(maxV + 1)),
    },
  };
}

// The outline's own edges, fitted: the smallest box can sit a degree or two
// off when a corner is smudged or a bar is thicker than its neighbour, so the
// angle is refined from the boundary pixels of the four edges (`points` are
// the outline's pixels in the picture as the box was measured). Returns
// { delta, edges }: `delta` is the correction to that angle in degrees,
// counter-clockwise (null when no edge could be fitted, or the fit is beyond a
// plausible correction), `edges` is how many of the four edges carried the fit.
function edgeTilt(points, box) {
  const w = box.x1 - box.x0;
  const h = box.y1 - box.y0;
  const band = 90;
  const bucket = 6;
  if (w < 200 || h < 200) return 0;
  const edges = { top: new Map(), bottom: new Map(), left: new Map(), right: new Map() };
  for (const [u, v] of points) {
    if (v < box.y0 + band && u > box.x0 + 0.15 * w && u < box.x0 + 0.85 * w) {
      const key = Math.floor((u - box.x0) / bucket);
      const current = edges.top.get(key);
      if (current === undefined || v < current) edges.top.set(key, v);
    }
    if (v > box.y1 - band && u > box.x0 + 0.15 * w && u < box.x0 + 0.85 * w) {
      const key = Math.floor((u - box.x0) / bucket);
      const current = edges.bottom.get(key);
      if (current === undefined || v > current) edges.bottom.set(key, v);
    }
    if (u < box.x0 + band && v > box.y0 + 0.15 * h && v < box.y0 + 0.85 * h) {
      const key = Math.floor((v - box.y0) / bucket);
      const current = edges.left.get(key);
      if (current === undefined || u < current) edges.left.set(key, u);
    }
    if (u > box.x1 - band && v > box.y0 + 0.15 * h && v < box.y0 + 0.85 * h) {
      const key = Math.floor((v - box.y0) / bucket);
      const current = edges.right.get(key);
      if (current === undefined || u > current) edges.right.set(key, u);
    }
  }
  // The slope of one edge: its edge values against the buckets it spans.
  const slope = (map) => {
    if (map.size < 8) return null;
    let sumKey = 0;
    let sumValue = 0;
    for (const [key, value] of map) {
      sumKey += key;
      sumValue += value;
    }
    const meanKey = sumKey / map.size;
    const meanValue = sumValue / map.size;
    let keyVariance = 0;
    let covariance = 0;
    for (const [key, value] of map) {
      keyVariance += (key - meanKey) * (key - meanKey);
      covariance += (key - meanKey) * (value - meanValue);
    }
    if (keyVariance < 1) return null;
    return covariance / keyVariance / bucket; // rise per run, in pixels
  };
  let sum = 0;
  let weight = 0;
  let fitted = 0;
  const add = (map, sign) => {
    const rise = slope(map);
    if (rise === null) return;
    const degrees = ((Math.atan(rise) * 180) / Math.PI) * sign;
    sum += degrees * map.size;
    weight += map.size;
    fitted += 1;
  };
  add(edges.top, 1);
  add(edges.bottom, 1);
  add(edges.left, -1);
  add(edges.right, -1);
  if (weight === 0 || fitted === 0) return { delta: null, edges: 0 };
  const delta = sum / weight;
  // A correction this large is a misread edge, not a tilt of the smallest box.
  if (!Number.isFinite(delta) || Math.abs(delta) > 10) return { delta: null, edges: fitted };
  return { delta, edges: fitted };
}


/**
 * Works out how a scan has to be turned and cropped, without touching the
 * pixels. The answer is the plan orientScan applies:
 *
 *   {
 *     ok,       // the blue outline was found
 *     reason,   // why not, when ok is false
 *     angle,    // degrees counter-clockwise to rotate the picture by
 *     turn,     // the quarter turn inside `angle` (0, 90, 180 or 270)
 *     tilt,     // the rest of `angle`: the small tilt straightened out
 *     frame,    // the outline's box in the turned picture, the crop taken
 *     crop,     // the same box (kept for the caller: what will be kept)
 *     size,     // { width, height } of the upright crop
 *     trim,     // per-side outline thickness, for dropping the blue border
 *     qr,       // how the way up was found: jsqr, block or none
 *     checks,   // what the caller can rely on after the crop
 *   }
 *
 * `decodeQr` is injectable for the tests: (image, { region, scale }) -> corners
 * or null; it defaults to jsQR (decodeQrRegion above).
 */
export function analyzeScan(image, { decodeQr = decodeQrRegion } = {}) {
  const { width: W, height: H, data } = image || {};
  if (!W || !H || !data) {
    throw new Error("analyzeScan needs a picture: { width, height, data }");
  }

  const grid = analysisPixels(image);
  const dilated = dilateMask(grid.mask, grid.w2, grid.h2, DILATE);
  const components = outlineComponents(dilated, grid.mask, grid.w2, grid.h2);
  const frame = pickFrame(components, grid.w2, W, H);
  if (!frame) {
    return {
      ok: false,
      reason: "no-blue-outline",
      angle: 0,
      turn: 0,
      tilt: 0,
      frame: null,
      crop: null,
      size: null,
      trim: null,
      qr: { found: false, method: "none", text: "", corner: "" },
      checks: {
        outline: false,
        qr: "none",
        qrAgrees: null,
        qrTilt: 0,
        outlineEdges: 0,
        landscape: false,
        aspect: 0,
        aspectOk: false,
        qrCorner: "",
        qrBottomRight: false,
      },
    };
  }

  // The page's own axes, from the outline: the angle that squares the outline
  // up and the long side, which has to end up horizontal (the certificate is
  // always wider than tall). `baseAngle` lays the page landscape; it is then
  // either upright or a half turn over, and the outline's own edges say how
  // far off square it still is.
  const outline = minAreaBox(frame, grid.w2);
  const baseAngle =
    outline.width >= outline.height
      ? normalizeDeg(outline.angle)
      : normalizeDeg(outline.angle + 90);
  const baseView = turnedBox(frame, grid.w2, rotateTransform(W, H, baseAngle));
  // The outline's own edges: how far off square it still is, and how many of
  // the edges carried that fit (the confidence of the angle).
  const outlineFit = edgeTilt(baseView.points, baseView.box);
  const fittedTilt = outlineFit.delta;
  const alignedAngle = normalizeDeg(baseAngle + (fittedTilt === null ? 0 : fittedTilt));

  // The QR code: decoded when jsQR can read it. Its topLeft -> topRight vector
  // is the page's own horizontal axis, so it says which quarter turn - and
  // which way up - the page is at. Its corners can sit a few pixels out on a
  // blurred or smeared code, which is a degree or two at the code's size, so
  // the tilt is taken from the outline's edges above and the QR only picks the
  // half turn. When it cannot be decoded, the corner its dark block sits in
  // chooses between the two ways up.
  const block = darkBlock(grid.gray, grid.w2, grid.h2);
  const qr = { found: false, method: "none", text: "", corner: "" };
  let angle = alignedAngle;
  let qrAgrees = null;
  let qrTilt = 0;
  let qrCenter = null;

  const attempts = [];
  // The QR code sits in the bottom-right corner of the upright page (the top
  // left corner of an upside-down one): try those two corners of the page
  // first, read through the page's own axes.
  const pageBox = baseView.box;
  const pageWidth = pageBox.x1 - pageBox.x0;
  const pageHeight = pageBox.y1 - pageBox.y0;
  if (pageWidth >= 150 && pageHeight >= 150) {
    const corner = (right, bottom) => ({
      x: right ? pageBox.x0 + 0.65 * pageWidth : pageBox.x0,
      y: bottom ? pageBox.y0 + 0.60 * pageHeight : pageBox.y0,
      width: 0.35 * pageWidth,
      height: 0.40 * pageHeight,
    });
    for (const scale of [2, 3, 4]) {
      attempts.push({ region: corner(true, true), scale, angle: baseAngle });
      attempts.push({ region: corner(false, false), scale, angle: baseAngle });
    }
  }
  if (block) {
    const full = {
      x0: block.x0 * ANALYSIS_SCALE,
      y0: block.y0 * ANALYSIS_SCALE,
      x1: block.x1 * ANALYSIS_SCALE,
      y1: block.y1 * ANALYSIS_SCALE,
    };
    attempts.push(
      { region: expandRegion(full, W, H, 0.35), scale: 3 },
      { region: expandRegion(full, W, H, 0.8), scale: 2 },
      { region: expandRegion(full, W, H, 0.8), scale: 4 }
    );
  }
  attempts.push({ region: { x: 0, y: 0, width: W, height: H }, scale: 0.5 });

  let decoded = null;
  for (const attempt of attempts) {
    let result = null;
    try {
      result = decodeQr(image, attempt);
    } catch {
      result = null;
    }
    if (result && result.topLeft && result.topRight) {
      decoded = result;
      break;
    }
  }

  if (decoded) {
    const dx = decoded.topRight.x - decoded.topLeft.x;
    const dy = decoded.topRight.y - decoded.topLeft.y;
    // The page's own turn, counter-clockwise: an upright code has its top
    // edge pointing right, a turned one points its top edge elsewhere.
    const turned = (Math.atan2(-dy, dx) * 180) / Math.PI;
    const fix = normalizeDeg(-turned);
    qrAgrees = angleGap180(fix, alignedAngle) <= QR_AGREEMENT_DEG;
    if (qrAgrees) {
      // The two measurements agree on a quarter turn: the QR picks the half
      // turn (which way up), the outline's edges give the tilt. Without a
      // fitted outline edge the QR's own angle is all there is.
      const halfTurn = Math.round((fix - alignedAngle) / 180) * 180;
      angle = fittedTilt === null ? fix : normalizeDeg(alignedAngle + halfTurn);
      qrTilt = ((fix - angle + 540) % 360) - 180;
      qr.found = true;
      qr.method = "jsqr";
      qr.text = decoded.text || "";
      const corners = [decoded.topLeft, decoded.topRight, decoded.bottomLeft, decoded.bottomRight];
      qrCenter = {
        x: corners.reduce((sum, corner) => sum + corner.x, 0) / corners.length,
        y: corners.reduce((sum, corner) => sum + corner.y, 0) / corners.length,
      };
    }
  }
  if (!qrAgrees) {
    // The outline fixed the page landscape but not which way up: the QR block
    // sits at the right end of the page when the page is upright, and at the
    // left end when it is upside down.
    if (block) {
      const turnedByBase = rotateTransform(W, H, alignedAngle);
      const [blockU] = turnedByBase.forward(
        block.cx * ANALYSIS_SCALE,
        block.cy * ANALYSIS_SCALE
      );
      let sumX = 0;
      let sumY = 0;
      for (const p of frame.pixels) {
        const x = p % grid.w2;
        const y = (p - x) / grid.w2;
        sumX += (x + 0.5) * ANALYSIS_SCALE;
        sumY += (y + 0.5) * ANALYSIS_SCALE;
      }
      const [frameU] = turnedByBase.forward(
        sumX / frame.pixels.length,
        sumY / frame.pixels.length
      );
      angle = blockU > frameU ? alignedAngle : normalizeDeg(alignedAngle + 180);
      qr.method = "block";
      qrCenter = {
        x: block.cx * ANALYSIS_SCALE,
        y: block.cy * ANALYSIS_SCALE,
      };
    } else {
      angle = alignedAngle;
    }
  }

  // The upright geometry: the outline's pixels turned by `angle`, boxed.
  const turned = rotateTransform(W, H, angle);
  const view = turnedBox(frame, grid.w2, turned);
  const crop = view.box;
  const size = { width: crop.x1 - crop.x0, height: crop.y1 - crop.y0 };

  let qrCorner = "";
  if (qrCenter) {
    const [ux, uy] = turned.forward(qrCenter.x, qrCenter.y);
    qrCorner = cornerOf(ux, uy, crop);
  }

  const aspect = size.height > 0 ? size.width / size.height : 0;
  const quarterTurn = Math.round(angle / 90) * 90;
  const checks = {
    outline: true,
    qr: qr.method,
    qrAgrees,
    // How far the QR's own angle was from the one applied (degrees), and how
    // many of the outline's four edges carried the fitted tilt.
    qrTilt: round3(qrTilt),
    outlineEdges: outlineFit.edges,
    landscape: size.width > size.height,
    aspect: round3(aspect),
    aspectOk: aspect >= ASPECT_MIN && aspect <= ASPECT_MAX,
    qrCorner,
    qrBottomRight: qrCorner === "br",
  };

  return {
    ok: true,
    reason: "",
    angle: round3(angle),
    turn: normalizeDeg(quarterTurn),
    tilt: round3(angle - quarterTurn),
    frame: crop,
    crop,
    size,
    trim: outlineThickness(view.points, crop),
    qr,
    checks,
  };
}

// ---------------------------------------------------------------------------
// Applying the plan
// ---------------------------------------------------------------------------
/**
 * Rotates and crops a scan as analyzeScan planned it, in one resample: every
 * output pixel is drawn straight from the picture through the rotation, so the
 * text is only interpolated once.
 *
 * `trim` drops the blue outline from the crop: each side is shortened by the
 * thickness analyzeScan measured for it.
 *
 * Returns { width, height, data, cropped, plan }: the data is BGRA in the byte
 * order nativeImage.createFromBitmap() takes. A picture with no outline comes
 * back untouched, with `cropped` false.
 */
export function orientScan(image, plan, { trim = false } = {}) {
  const { width: W, height: H, data } = image;
  const keep = { width: W, height: H, data, cropped: false, plan };
  if (!plan || !plan.ok || !plan.crop) return keep;

  const turned = rotateTransform(W, H, plan.angle || 0);
  // A plan that only guessed its way up (`flip`) keeps the crop it measured at
  // the other angle: here it is the same box mirrored across the picture.
  let box = plan.flip
    ? {
        x0: turned.width - plan.crop.x1,
        y0: turned.height - plan.crop.y1,
        x1: turned.width - plan.crop.x0,
        y1: turned.height - plan.crop.y0,
      }
    : { ...plan.crop };
  if (trim && plan.trim) {
    const trimmed = {
      x0: box.x0 + (plan.trim.left || 0),
      y0: box.y0 + (plan.trim.top || 0),
      x1: box.x1 - (plan.trim.right || 0),
      y1: box.y1 - (plan.trim.bottom || 0),
    };
    // A box trimmed to nothing means the thickness was misread: keep the
    // outline rather than return an empty picture.
    if (trimmed.x1 - trimmed.x0 >= 10 && trimmed.y1 - trimmed.y0 >= 10) box = trimmed;
  }
  const width = box.x1 - box.x0;
  const height = box.y1 - box.y0;
  if (width < 10 || height < 10) return keep;

  const out = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    const fy = box.y0 + y + 0.5;
    for (let x = 0; x < width; x += 1) {
      const fx = box.x0 + x + 0.5;
      const [sx, sy] = turned.inverse(fx, fy);
      sampleBilinear(data, W, H, sx, sy, out, (y * width + x) * 4);
    }
  }
  return { width, height, data: out, cropped: true, plan };
}

/**
 * The same plan turned the other way up: a half turn on top of its rotation.
 * Used when the way up could not be read from the QR code - the caller tries
 * both plans and keeps the one its OCR engine reads the page's labels from.
 */
export function flipPlan(plan) {
  if (!plan || !plan.ok) return plan;
  const angle = normalizeDeg((plan.angle || 0) + 180);
  const quarterTurn = Math.round(angle / 90) * 90;
  return {
    ...plan,
    angle: round3(angle),
    turn: normalizeDeg(quarterTurn),
    tilt: round3(angle - quarterTurn),
    flip: !plan.flip,
    trim: plan.trim
      ? {
          left: plan.trim.right,
          top: plan.trim.bottom,
          right: plan.trim.left,
          bottom: plan.trim.top,
        }
      : plan.trim,
  };
}







