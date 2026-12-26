"use strict";
// Reading the registration certificate's two printed panels.
//
// The certificate is printed as two panels (split at the blue spine, see
// ./scanSplit.js): the vehicle's data on the left and the owner's first rows on
// the right. The Windows OCR engine only reports words with rectangles and a
// reading order that mixes columns, so the words are placed into the panels'
// printed grids by their rectangles:
//
// - LEFT (the vehicle panel): a fixed grid of 14 field rows closed by 13
//   horizontal rules; 11 of the rows are printed in two cells split by a
//   vertical rule. Each mapped cell's top line is its printed label - dropped
//   by matching it against the label the cell is known to carry - and the rest
//   of the cell is the value. The value is then cleaned to the field's own
//   shape (a plate, a date, a 17-character VIN, a number...), and the Turkish
//   fuel/purpose/colour values are translated where the Bulgarian option is
//   known.
// - RIGHT (the owner panel): the first four rows are closed by four rules
//   printed in a fixed pattern - rows 1-3 the same height, the address row
//   twice as tall (r1, r1+s, r1+2s, r1+4s). The printed label sits in the left
//   column of its row; the names are printed to the right of it and the address
//   starts on the lines below. Row 1 (identity/tax no.) is read but not mapped;
//   the form's Име (OwnerName) is row 3 (first name) + row 2 (family name).
//
// The panel is read in ONE pass: a 5x upscaled greyscale copy with the levels
// stretched (the best single pass in docs/scan-fields.md). `readLeftPanel` and
// `readRightPanel` take the OCR words of that pass and the scale their
// rectangles are in (see engineScale) and return the mapped fields.
//
// Only deliberate choices on translated dropdowns can teach the dictionary.
// Identifiers, free text and model names always belong to this document alone.
//
// Pure pixels on { width, height, data } (BGRA, the byte order Electron's
// nativeImage.toBitmap()/createFromBitmap() use on Windows) and plain Node, so
// the module is tested without Electron (see test/client/scanPanels.test.cjs).

import fs from "fs";

// ---------------------------------------------------------------------------
// The pixel grid
// ---------------------------------------------------------------------------
// Print is dark on warm white paper: a pixel under this luminance counts as ink.
export const DARK_LUM = 175;

// A row is part of a printed rule when at least this share of its pixels is ink
// and its longest unbroken stretch reaches RULE_MIN_RUN of the width.
const DEFAULT_MIN_SHARE = 0.5;
const RULE_MIN_RUN = 0.7;
const RUN_GAP = 2;

// A rule is 1-4 px thick; a thicker dark run is a stamp or a filled box.
const MAX_LINE_ROWS = 8;

// The left panel is a fixed grid of field rows, printed evenly: 14 rows, so 13
// rules, about 38 px apart on these panels.
export const PANEL_ROWS = 14;
const LINE_TOL_SHARE = 0.12;
const LINE_TOL_MIN = 2;
const LATTICE_MIN_STEP = 12;
const LATTICE_MAX_STEP = 100;
const EDGE_INSET = 4;

// A line the strict test missed is looked for again in a narrow window round
// its expected position, at these lower limits (a rule that is broken or worn).
const RECOVER_SHARE = 0.35;
const RECOVER_RUN = 0.5;

// The left panel's rows printed in two halves, split by a vertical rule (1-based
// row numbers; rows 1, 7 and 8 run the full width).
const SPLIT_ROWS = [2, 3, 4, 5, 6, 9, 10, 11, 12, 13, 14];
const FULL_ROWS = new Set([1, 7, 8]);
const DIVIDER_WINDOW = [0.3, 0.7];
const DIVIDER_MIN_COVERAGE = 0.7;
const DIVIDER_MAX_WIDTH = 6;
const DIVIDER_INSET = 2;

// The right panel's four rows: rows 1-3 the same height, the address row twice
// as tall, closed by rules at r1, r1+s, r1+2s, r1+4s.
const ROW_STEPS = [1, 1, 1, 2];
const RULE_OFFSETS = [0, 1, 2, 4];
const ROWS = ROW_STEPS.length;
const STEP_MIN_SHARE = 0.045;
const STEP_MAX_SHARE = 0.11;

// A rule the strict test missed is recovered at these lower limits (the
// half-width rules of the split rows below stay under RECOVER_RUN).
const RIGHT_RECOVER_RUN = 0.6;

/**
 * The ink profile of every row: `shares[y]` the share of its pixels that are
 * ink, `runs[y]` the longest unbroken stretch of ink on the row (a break of up
 * to RUN_GAP px is bridged) as a share of the width.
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
// One band of rows whose ink looks like a rule: a run of rows at `minShare`
// dark whose longest stretch reaches `minRun` of the width. A run thicker than
// MAX_LINE_ROWS px is a dark block (a stamp, a filled box) and is rejected.
function inkBands(image, { minShare = DEFAULT_MIN_SHARE, minRun = RULE_MIN_RUN } = {}) {
  const { shares, runs } = rowProfiles(image);
  const bands = [];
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
    if (thickness > MAX_LINE_ROWS) rejected.push({ ...row, reason: "block" });
    else if (band < minRun) rejected.push({ ...row, reason: "no-band" });
    else bands.push(row);
    y = end + 1;
  }
  return { bands: bands, rejected: rejected, shares: shares, runs: runs };
}

// The left panel's rule bands: a run of rows whose ink share reaches `minShare`
// is one band (its longest-stretch run is the best of its rows - a worn rule can
// break on one row of the band and still carry the band on another). A band
// thicker than MAX_LINE_ROWS px is a dark block; one whose best run stays under
// `minRun` is print, not a rule.
function shareBands(image, { minShare = DEFAULT_MIN_SHARE, minRun = RULE_MIN_RUN } = {}) {
  const { shares, runs } = rowProfiles(image);
  const bands = [];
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
    if (thickness > MAX_LINE_ROWS) rejected.push({ ...row, reason: "block" });
    else if (band < minRun) rejected.push({ ...row, reason: "no-band" });
    else bands.push(row);
    y = end + 1;
  }
  return { bands: bands, rejected: rejected, shares: shares, runs: runs };
}

// The even grid of rules the left panel's rows are printed on.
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
        if (!best || matched > best.matched || (matched === best.matched && error < best.error - 1e-9)) {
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
// The 13 horizontal rules of the left panel, top to bottom, each taken from the
// row grid (a rule, a recovered worn rule, or a missing one at its expected
// position, which still closes the row).
function findLeftRules(image, { rows = PANEL_ROWS } = {}) {
  const { height: H } = image;
  const lines = Math.max(1, rows - 1);
  const { bands, rejected, shares, runs } = shareBands(image);
  const grid = fitGrid(bands.map((c) => c.centre), H, { lines: lines });
  if (!grid) {
    return { rules: [], grid: null, offGrid: [], rejected: rejected, missing: lines };
  }
  const taken = new Set();
  const rules = [];
  let missing = 0;
  for (const position of grid.positions) {
    let pick = -1;
    for (let i = 0; i < bands.length; i += 1) {
      if (taken.has(i)) continue;
      const d = Math.abs(bands[i].centre - position);
      if (d > grid.tol) continue;
      if (pick < 0 || d < Math.abs(bands[pick].centre - position)) pick = i;
    }
    if (pick >= 0) {
      taken.add(pick);
      rules.push({ ...bands[pick], expected: position, found: "rule" });
      continue;
    }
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
  const offGrid = bands.filter((_, i) => !taken.has(i));
  for (const c of offGrid) rejected.push({ ...c, reason: "off-grid" });
  return { rules: rules, grid: grid, offGrid: offGrid, rejected: rejected, missing: missing };
}

// The vertical rule that splits one row in two: the column band near the middle
// whose ink spans the row's height.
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

// The dividers of the left panel's split rows.
function findDividers(image, rules, { splitRows = SPLIT_ROWS } = {}) {
  const { height: H } = image;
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
// The four rules closing the right panel's first four rows. The step that lands
// on the most bands wins; a rule the strict test missed is recovered in a narrow
// window round its expected position.
function findRightRules(image) {
  const { height: H } = image;
  const { bands, rejected, shares, runs } = inkBands(image);
  const stepMin = H * STEP_MIN_SHARE;
  const stepMax = H * STEP_MAX_SHARE;
  const inset = bands.filter(
    (band) => band.centre >= EDGE_INSET && band.centre <= H - 1 - EDGE_INSET
  );
  if (inset.length < 2) {
    return { rules: [], edges: null, grid: null, off: [], rejected: rejected, missing: ROWS };
  }
  const anchor = inset[0];
  let fit = null;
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
      if (!fit || matched > fit.matched || (matched === fit.matched && error < fit.error - 1e-9)) {
        fit = { matched: matched, error: error, step: step, tol: tol, expected: expected };
      }
    }
  }
  if (!fit) {
    return { rules: [], edges: null, grid: null, off: [], rejected: rejected, missing: ROWS };
  }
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
    const from = Math.max(0, Math.floor(position - fit.tol));
    const to = Math.min(H - 1, Math.ceil(position + fit.tol));
    let recover = -1;
    for (let y = from; y <= to; y += 1) {
      if (shares[y] < RECOVER_SHARE || runs[y] < RIGHT_RECOVER_RUN) continue;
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
  return {
    rules: rules,
    edges: [0, ...rules.map((rule) => rule.centre)],
    grid: fit,
    off: off,
    rejected: rejected,
    missing: missing,
  };
}

/**
 * The left panel's grid, found on its own pixels. `ok` is true when all 13
 * positions fit the page and at least three rules have real pixel support.
 */
export function analyzeLeftPanel(image) {
  const { rules, grid, rejected, missing } = findLeftRules(image, { rows: PANEL_ROWS });
  const dividers = rules.length > 0 ? findDividers(image, rules) : [];
  const ok = Boolean(grid) && rules.length === PANEL_ROWS - 1 && rules.length - missing >= 3;
  return {
    ok: ok,
    rules: rules,
    grid: grid,
    dividers: dividers,
    edges: ok ? [0, ...rules.map((rule) => rule.centre), image.height] : [],
    missing: missing,
    rejected: rejected,
    rulesOnGrid: rules.filter((rule) => rule.found === "rule").length,
    dividersFound: dividers.filter((divider) => divider.found).length,
  };
}

/** The right panel's first four rows, found on its own pixels. */
export function analyzeRightPanel(image) {
  const found = findRightRules(image);
  const ok = Boolean(found.grid) && found.rules.length === ROWS && found.rules.length - found.missing >= 2;
  return {
    ok: ok,
    rules: found.rules,
    edges: ok ? found.edges : [],
    grid: found.grid,
    missing: found.missing,
    rejected: found.rejected,
    rulesOnGrid: found.rules.filter((rule) => rule.found === "rule").length,
  };
}
// ---------------------------------------------------------------------------
// Word placement and what the OCR rectangles are scaled by
// ---------------------------------------------------------------------------
// The OCR script reads a small page at twice its pixel size (READ_LONG and
// READ_SCALE in src/scans.js), so the word rectangles come back in the doubled
// picture. The panel handed to the engine here is already upscaled 5x, so its
// long side is over READ_LONG and the engine does not double it again.
export const READ_LONG = 2000;
export const READ_SCALE = 2;
// The engine's own limit on the picture it reads (Windows OCR's
// MaxImageDimension).
export const MAX_IMAGE_DIMENSION = 10000;

export function engineScale(width, height) {
  const long = Math.max(width, height);
  let scale = long < READ_LONG ? READ_SCALE : 1;
  if (long * scale > MAX_IMAGE_DIMENSION) scale = MAX_IMAGE_DIMENSION / long;
  return scale;
}

/** The words of one OCR page, in the engine's own text order. */
export function pageWords(page) {
  const texts = (page && page.texts) || [];
  const engine = texts.find((entry) => entry.lines && entry.lines.length) || texts[0];
  const words = [];
  for (const line of (engine && engine.lines) || []) {
    for (const word of line.words || []) {
      if (!word.text) continue;
      words.push({
        text: word.text,
        x: word.x,
        y: word.y,
        width: word.width,
        height: word.height,
        top: word.y,
        bottom: word.y + word.height,
      });
    }
  }
  return words;
}

// Grayscale with the panel's levels stretched: the paper is warm white and a
// faded value sits just under it, so 2 %..98 % of the luminance is mapped onto
// 0..255 before the engine sees the picture.
export function grayLevels(image) {
  const { width: W, height: H, data } = image;
  const total = W * H;
  const lum = new Uint8Array(total);
  const hist = new Float64Array(256);
  for (let p = 0, i = 0; p < total; p += 1, i += 4) {
    const v = Math.round((data[i + 2] * 299 + data[i + 1] * 587 + data[i] * 114) / 1000);
    lum[p] = v;
    hist[v] += 1;
  }
  let acc = 0;
  let low = 0;
  let high = 255;
  for (let v = 0; v < 256; v += 1) {
    acc += hist[v];
    if (!low && acc >= total * 0.02) low = v;
    if (acc >= total * 0.98) {
      high = v;
      break;
    }
  }
  if (high - low < 8) {
    low = 0;
    high = 255;
  }
  const lut = new Uint8Array(256);
  for (let v = 0; v < 256; v += 1) {
    lut[v] = Math.max(0, Math.min(255, Math.round(((v - low) * 255) / (high - low))));
  }
  const out = Buffer.alloc(total * 4);
  for (let p = 0, i = 0; p < total; p += 1, i += 4) {
    const v = lut[lum[p]];
    out[i] = v;
    out[i + 1] = v;
    out[i + 2] = v;
    out[i + 3] = 255;
  }
  return { width: W, height: H, data: out };
}
// ---------------------------------------------------------------------------
// What each cell of the left panel is for (docs/scan-fields.md)
// ---------------------------------------------------------------------------
// The panel's 14 rows; only the cells below are read, the rest are ignored.
// `code` and `name` are the printed label - the top line of the cell - used to
// drop the label from the OCR text; `key` is the Bulins form's own key (see
// src/bulinsFields.js FILL_TARGETS) and `target` the Bulgarian input label.
export const LEFT_PANEL_FIELDS = [
  { row: 2, cell: "left", code: "(A)", name: "PLAKA", key: "CarNumber", target: "Регистрационен номер (ДКН)" },
  { row: 2, cell: "right", code: "(B)", name: "İLK TESCİL TARİHİ", key: "RegistrationDate", target: "Дата на първоначална регистрация" },
  { row: 3, cell: "left", code: "(Y.2)", name: "TESCİL SIRA NO", key: "RegistrationNumber", target: "Номер на свидетелство за регистрация на МПС" },
  { row: 4, cell: "left", code: "(D.1)", name: "MARKASI", key: "Make", target: "Марка" },
  { row: 4, cell: "right", code: "(D.2)", name: "TİPİ", key: "Model", target: "Модел" },
  { row: 5, cell: "left", code: "(D.3)", name: "TİCARİ ADI", key: "Model", alt: "Coupe", target: "Модел (когато (D.2) е твърде кратък) / Купе" },
  { row: 6, cell: "left", code: "(D.5)", name: "CİNSİ", key: "VehicleKind", target: "Вид МПС" },
  { row: 6, cell: "right", code: "(R)", name: "RENGİ", key: "Colour", target: "Цвят" },
  { row: 7, cell: "full", code: "(P.5)", name: "MOTOR NO", key: "EngineNumber", target: "Номер на двигател" },
  { row: 8, cell: "full", code: "(E)", name: "ŞASE NO", key: "Vin", target: "Рама" },
  { row: 11, cell: "left", code: "(S.1)", name: "KOLTUK SAYISI (Sür.Dahil)", key: "Seats", target: "Брой места" },
  { row: 12, cell: "left", code: "(P.1)", name: "SİLİNDİR HACMİ", key: "EngineCapacity", target: "Обем на двигателя" },
  { row: 12, cell: "right", code: "(P.2)", name: "MOTOR GÜCÜ", key: "Power", target: "Мощност KW" },
  { row: 13, cell: "left", code: "(P.3)", name: "YAKIT CİNSİ", key: "Fuel", target: "Гориво" },
  { row: 14, cell: "left", code: "(Y.3)", name: "KULLANIM AMACI", key: "Purpose", target: "Предназначение" },
];

// The right panel's first four rows, top to bottom. Row 1 is the identity / tax
// number and is skipped. `part` is the row's part of the form's Име (row 3 the
// first name, row 2 the family name); `key` and `target` are the Bulins form's.
export const RIGHT_ROW_SPECS = {
  1: { row: 1, code: "(Y.4)", name: "T.C. KİMLİK NO / VERGİ NO", skipped: true, target: "(skipped)" },
  2: { row: 2, code: "(C.1.1)", name: "SOYADI / TİCARİ UNVANI", part: "family", role: "Family name", target: "Family name" },
  3: { row: 3, code: "(C.1.2)", name: "ADI", part: "first", role: "First name", target: "First name" },
  4: { row: 4, code: "(C.1.3)", name: "ADRESİ", key: "OwnerAddress", target: "Адрес" },
};

// The form's Име is row 3 + row 2: the first name, then the family name.
export const COMBINED_NAME = {
  code: "(C.1.2) + (C.1.1)",
  name: "ADI + SOYADI",
  key: "OwnerName",
  target: "Име",
  rows: [3, 2],
};
// ---------------------------------------------------------------------------
// Text: Turkish letters folded, fuzzy label matching, printed lines
// ---------------------------------------------------------------------------
// Turkish letters fold to ASCII so "CİNSİ" and "CINSI" (or "ŞASE" and "SASE")
// compare equal; the dotted/dotless i is folded too.
const FOLD = {
  "İ": "I",
  "I": "I",
  "ı": "I",
  "Ş": "S",
  "ş": "S",
  "Ğ": "G",
  "ğ": "G",
  "Ü": "U",
  "ü": "U",
  "Ö": "O",
  "ö": "O",
  "Ç": "C",
  "ç": "C",
};

export function foldText(text) {
  return String(text || "")
    .replace(/\u0307/g, "")
    .replace(/[A-Za-zİIıŞşĞğÜüÖöÇç]/g, (ch) => FOLD[ch] || ch)
    .toUpperCase();
}

function normText(text) {
  return foldText(text).replace(/[^A-Z0-9]/g, "");
}

function editDistance(a, b) {
  const cols = b.length + 1;
  let prev = new Array(cols);
  let curr = new Array(cols);
  for (let c = 0; c < cols; c += 1) prev[c] = c;
  for (let r = 1; r <= a.length; r += 1) {
    curr[0] = r;
    for (let c = 1; c < cols; c += 1) {
      const cost = a[r - 1] === b[c - 1] ? 0 : 1;
      curr[c] = Math.min(prev[c] + 1, curr[c - 1] + 1, prev[c - 1] + cost);
    }
    [prev, curr] = [curr, prev];
  }
  return prev[cols - 1];
}

function similarText(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  return 1 - editDistance(a, b) / Math.max(a.length, b.length);
}

// How close a word must be to a word of the printed label to count as the
// label: a 3+ char word may miss a quarter of its letters; a 2-char code or
// word may miss one letter; a 1-char code has to be exact. A cut-short prefix
// of a 3+ letter label word matches too.
const NAME_MATCH = 0.6;
const SHORT_MATCH = 0.5;
const LABEL_MIN_SHARE = 0.25;
const LABEL_MIN_LETTERS = 3;
const LABEL_TAIL = 1;

function labelWordMatches(text, token) {
  if (!text || !token) return false;
  if (token.length <= 1) return text === token;
  const score = similarText(text, token);
  if (score >= (token.length === 2 ? SHORT_MATCH : NAME_MATCH)) return true;
  return token.length >= 3 && text.length >= 3 && text.length < token.length && token.startsWith(text);
}

// Words on one printed line overlap each other by at least this share of the
// smaller word's height (the rule src/scans.js pageCells uses).
const ROW_OVERLAP = 0.5;

// Words of one cell/row -> the printed lines, top to bottom, each left to
// right. A word joins the line above it while its box overlaps that line by at
// least ROW_OVERLAP of the smaller height (a label line and the value line just
// under it overlap by a pixel or two and stay two lines).
function cellLines(words) {
  const sorted = [...words].sort((a, b) => a.top - b.top || a.x - b.x);
  const lines = [];
  for (const word of sorted) {
    const line = lines[lines.length - 1];
    if (line) {
      const overlap = Math.min(line.bottom, word.bottom) - Math.max(line.top, word.top);
      if (overlap >= ROW_OVERLAP * Math.min(line.bottom - line.top, word.bottom - word.top)) {
        line.words.push(word);
        line.top = Math.min(line.top, word.top);
        line.bottom = Math.max(line.bottom, word.bottom);
        continue;
      }
    }
    lines.push({ top: word.top, bottom: word.bottom, words: [word] });
  }
  return lines.map((line) => ({
    top: line.top,
    bottom: line.bottom,
    words: [...line.words].sort((a, b) => a.x - b.x),
  }));
}

const joinWords = (words) =>
  words
    .map((word) => word.text)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
// ---------------------------------------------------------------------------
// What is typed: the OCR text cleaned to the field's own shape
// ---------------------------------------------------------------------------
// The OCR text of a cell is messy on purpose. The field's printed shape picks
// the value that would be typed into the form out of it: a date for (B), a long
// number for (Y.2), a 17-character VIN for (E), an integer for (S.1), (P.1) and
// (P.2), a plate for (A). A cell where nothing has the shape is left for the
// worker.
const pad2 = (value) => String(value).padStart(2, "0");

// (A) PLAKA - Turkish plates are two digits, 1-3 letters and 2-5 digits; a
// leading I read for the province's 1 is tried as 1 too. Anything with both a
// letter and a digit that is 6-9 characters long is kept when nothing has the
// Turkish shape.
const PLATE_SHAPE = /^(?=.*[A-Z])(?=.*\d)[A-Z0-9]{6,9}$/;
const PLATE_TURKISH = /^\d{2}[A-Z]{1,3}\d{2,5}$/;

export function cleanPlate(text) {
  const plain = foldText(text);
  const groups = plain.split(/[^A-Z0-9]+/).filter(Boolean);
  const candidates = [];
  for (const group of groups) candidates.push(group);
  for (let i = 0; i < groups.length; i += 1) {
    for (let take = 2; take <= 3 && i + take <= groups.length; take += 1) {
      candidates.push(groups.slice(i, i + take).join(""));
    }
  }
  candidates.push(groups.join(""));
  for (const shape of [PLATE_TURKISH, PLATE_SHAPE]) {
    for (const candidate of candidates) {
      for (const fixed of [candidate, candidate.replace(/^[IL](?=\d)/, "1")]) {
        if (shape.test(fixed)) return fixed;
      }
    }
  }
  return "";
}

// (B) İLK TESCİL TARİHİ - a date, printed dd-mm-yyyy (or with dots/slashes).
// The first date in the cell whose day, month and year make sense wins; it is
// written dd-mm-yyyy. A two-digit year up to 35 is 20xx, above is 19xx.
export function validCalendarDate(year, month, day) {
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() + 1 === month && date.getUTCDate() === day;
}

export function cleanDate(text) {
  const plain = foldText(text);
  for (const match of plain.matchAll(/(?<!\d)(\d{1,2})\s*[.\-/]\s*(\d{1,2})\s*[.\-/]\s*(\d{2,4})(?!\d)/g)) {
    const day = Number(match[1]);
    const month = Number(match[2]);
    let year = Number(match[3]);
    if (match[3].length === 2) year += year <= 35 ? 2000 : 1900;
    if (!validCalendarDate(year, month, day) || year < 1950 || year > new Date().getFullYear() + 1) continue;
    return `${pad2(day)}-${pad2(month)}-${year}`;
  }
  return "";
}

// (Y.2) TESCİL SIRA NO - the registration certificate's number: one long run of
// digits (10-20 of them), printed with or without spaces around the label.
export function cleanSerial(text) {
  const digits = foldText(text).replace(/\D/g, "");
  return digits.length >= 10 && digits.length <= 20 ? digits : "";
}

// (E) ŞASE NO - the VIN: 17 characters, letters and digits, with O read as 0
// and I/Q read as 1 (a VIN never prints I, O or Q). A VIN always carries at
// least one letter: a run of digits is the registration certificate's own
// serial ((Y.2), 10-20 digits), never the chassis number. Without that rule a
// certificate whose VIN cell was read together with the serial copied the
// Registration certificate no. into the VIN field.
const VIN_SHAPE = /^[A-HJ-NPR-Z0-9]{17}$/;
const vinFix = (text) => text.replace(/O/g, "0").replace(/[IQ]/g, "1");
const isVin = (text) => VIN_SHAPE.test(text) && /[A-Z]/.test(text);

export function cleanVin(text) {
  const plain = foldText(text);
  const tokens = plain.split(/[^A-Z0-9]+/).filter(Boolean);
  const compact = vinFix(plain.replace(/[^A-Z0-9]/g, ""));
  if (isVin(compact)) return compact;
  for (const token of tokens) {
    const fixed = vinFix(token);
    if (isVin(fixed)) return fixed;
  }
  for (let i = 0; i < tokens.length; i += 1) {
    let acc = "";
    for (let j = i; j < tokens.length && acc.length < 17; j += 1) {
      acc += tokens[j];
      if (acc.length === 17) {
        const fixed = vinFix(acc);
        if (isVin(fixed)) return fixed;
        break;
      }
    }
  }
  return "";
}

// (S.1) KOLTUK SAYISI - the number of seats: the last one- or two-digit token.
export function cleanSeats(text) {
  let found = "";
  for (const token of foldText(text).split(/[^A-Z0-9]+/).filter(Boolean)) {
    if (/^\d{1,2}$/.test(token)) {
      const count = Number(token);
      if (count >= 1 && count <= 20) found = String(count);
    }
  }
  return found;
}

// (P.1) SİLİNDİR HACMİ - the engine size in cm3: a 3-5 digit number (300-8000).
export function cleanCapacity(text) {
  let found = "";
  for (const token of foldText(text).split(/[^A-Z0-9]+/).filter(Boolean)) {
    if (/^\d{3,5}$/.test(token)) {
      const cc = Number(token);
      if (cc >= 300 && cc <= 8000) found = String(cc);
    }
  }
  return found;
}

// (P.2) MOTOR GÜCÜ - the power in kW: a 2-3 digit number (30-500); a date's
// digits are dropped first.
export function cleanPower(text) {
  const plain = foldText(text).replace(/\d{1,2}\s*[.\-/]\s*\d{1,2}\s*[.\-/]\s*\d{2,4}/g, " ");
  for (const match of plain.matchAll(/(?<!\d)(\d{2,3})(?!\d)/g)) {
    const kw = Number(match[1]);
    if (kw >= 30 && kw <= 500) return String(kw);
  }
  return "";
}
// (P.3) YAKIT CİNSİ - the fuel: the value starts at the first fuel word.
const FUEL_WORDS = /\b(?:D[I1]?ZEL|BENZINL[I1]?|BENZIN|LPG|ELEKTRIK|HIBRIT)\b/;

export function cleanFuel(text) {
  const plain = foldText(text);
  const match = plain.match(FUEL_WORDS);
  if (!match) return "";
  return plain
    .slice(match.index)
    .replace(/\s+/g, " ")
    .replace(/^[^A-Z0-9]+|[^A-Z0-9]+$/g, "")
    .trim();
}

// (Y.3) KULLANIM AMACI - the purpose: the value starts at the first usage word
// and ends at HUSUSİ (the scrap after it is OCR noise from the border).
const PURPOSE_WORDS = /\b(?:YOLCU|Y[UÜ]K|SAKAT|NAKL[I1]?|HUSUS[I1]?|TICARI|RESMI)\b/;

export function cleanPurpose(text) {
  const plain = foldText(text);
  const match = plain.match(PURPOSE_WORDS);
  if (!match) return "";
  let rest = plain.slice(match.index).replace(/\s+/g, " ");
  const hususi = rest.match(/\bHUSUS[I1]?\b/);
  if (hususi) rest = rest.slice(0, hususi.index + hususi[0].length);
  return rest.replace(/[^A-Z0-9]+$/g, "").trim();
}

// The Bulgarian options the Purpose and Fuel values are typed into. Only the
// options the app already knows are translated; the rest stays Turkish for the
// worker and is learned from the submitted value.
const PURPOSE_BG = [[/^YOLCU\s+NAKL[I1]?\s*-?\s*HUSUS[I1]?$/, "Лични нужди"]];
const FUEL_BG = [
  [/^D[I1]?ZEL$/, "Дизел"],
  [/^BENZ[I1]?NL[I1]?$/, "Бензин"],
];
// The colour (R) RENGİ. The certificate prints it in Turkish ("BEYAZ (Buz)",
// "GRİ (GÜMÜŞ)") while the portal's Цвят dropdown is a Bulgarian list ("Бял",
// "Черен", "Сив", ...). With no translation the read value matched no option
// at all, so the field kept the office's "Бял" default however clearly the
// cell was read. Only the base colour is translated: the bracket carries the
// paint's trade name, which the portal's list does not offer. Every pattern is
// matched on the folded text (foldText: upper case, Turkish letters to ASCII),
// so "GRİ (GÜMÜŞ)" is seen as "GRI (GUMUS)".
const COLOUR_BG = [
  [/^BEYAZ\b/, "Бял"],
  [/^SIYAH\b/, "Черен"],
  [/^GUMUS\s+GRI\b/, "Сив"],
  [/^GRI\b/, "Сив"],
  [/^GUMUS\b/, "Сребрист"],
  [/^KIRMIZI\b/, "Червен"],
  [/^LACIVERT\b/, "Тъмносин"],
  [/^MAVI\b/, "Син"],
  [/^YESIL\b/, "Зелен"],
  [/^SARI\b/, "Жълт"],
  [/^TURUNCU\b/, "Оранжев"],
  [/^KAHVERENGI\b/, "Кафяв"],
  [/^KAHVE\b/, "Кафяв"],
  [/^BEJ\b/, "Бежов"],
  [/^MOR\b/, "Лилав"],
  [/^PEMBE\b/, "Розов"],
  [/^ALTIN\b/, "Златен"],
  [/^BORDO\b/, "Бордо"],
  [/^VISNE\b/, "Вишнев"],
];

export function translate(table, turkish) {
  const text = String(turkish == null ? "" : turkish);
  // The Turkish letters are folded first, so a pattern only has to name the
  // ASCII spelling ("SIYAH" also matches "SİYAH"); the raw text stays a
  // fallback for a value that already is Bulgarian.
  const folded = foldText(text);
  for (const [pattern, bulgarian] of table) {
    if (pattern.test(folded) || pattern.test(text)) return bulgarian;
  }
  return "";
}

// code -> the cleaner of its cell; codes without one are typed as read.
const CLEANERS = {
  "(A)": cleanPlate,
  "(B)": cleanDate,
  "(Y.2)": cleanSerial,
  "(E)": cleanVin,
  "(S.1)": cleanSeats,
  "(P.1)": cleanCapacity,
  "(P.2)": cleanPower,
  "(P.3)": cleanFuel,
  "(Y.3)": cleanPurpose,
};

const TRANSLATORS = {
  "(P.3)": FUEL_BG,
  "(Y.3)": PURPOSE_BG,
  "(R)": COLOUR_BG,
};
// The code -> its translation table, for the tests (the injected form only
// ever sees the translated value, see readLeftField).
export { TRANSLATORS };

// The mapped cells whose form control is a dropdown (a <select> on the Bulins
// form): an employee's answer learned for one is the option text itself (in
// Bulgarian), not a correction of what OCR read.
const OPTION_CODES = new Map([
  ["Colour", "(R)"], ["VehicleKind", "(D.5)"], ["Fuel", "(P.3)"], ["Purpose", "(Y.3)"],
]);
export const OPTION_FIELDS = new Set(OPTION_CODES.values());

// Free text ((D.1), (D.2), (D.3), (D.5), (R), (P.5)): typed as read, with the
// scraps of its own printed label trimmed off the ends.
const FREE_TEXT_CODES = new Set(["(D.1)", "(D.2)", "(D.3)", "(D.5)", "(R)", "(P.5)"]);

export function cleanFreeText(text, label) {
  const tokens = String(text || "").trim().split(/\s+/).filter(Boolean);
  const labelTokens = String(label || "")
    .split(/\s+/)
    .map(normText)
    .filter(Boolean);
  const looksLikeLabel = (token) => {
    const norm = normText(token);
    if (!norm) return true;
    return labelTokens.some((word) => {
      if (norm === word) return true;
      if (norm.length >= 2 && word.startsWith(norm)) return true;
      if (norm.length >= 3 && word.length >= 3 && (word.includes(norm) || norm.includes(word))) return true;
      return norm.length >= 3 && word.length >= 3 && similarText(norm, word) >= 0.7;
    });
  };
  let from = 0;
  let to = tokens.length;
  while (from < to && from < 4) {
    const token = tokens[from];
    if (/[()[\]'"]/.test(token) || looksLikeLabel(token)) {
      from += 1;
      continue;
    }
    break;
  }
  while (to > from) {
    const token = tokens[to - 1];
    if (/['"`•?]/.test(token)) {
      to -= 1;
      continue;
    }
    break;
  }
  return tokens.slice(from, to).join(" ").trim();
}

/** The typed value of one left-panel cell: its shape picks it out of the text. */
export function cleanLeftValue(code, raw, label) {
  if (!raw) return "";
  const cleaner = CLEANERS[code];
  if (cleaner) return cleaner(raw) || "";
  if (FREE_TEXT_CODES.has(code)) return cleanFreeText(raw, label);
  return raw;
}
// ---------------------------------------------------------------------------
// Reading the left panel: OCR words -> grid cells -> the value
// ---------------------------------------------------------------------------
// One cell's lines -> its printed `label` and the `value` OCR read. The label
// is matched word by word against the label the cell is known to carry (see
// LEFT_PANEL_FIELDS); a cell whose label OCR missed altogether is all value.
function splitCellValue(lines, label) {
  const tokens = String(label)
    .split(/\s+/)
    .map(normText)
    .filter(Boolean);
  const letters = tokens.join("").length;
  if (lines.length === 0) return { label: "", value: "" };
  const top = lines[0].words;
  const used = tokens.map(() => false);
  let lastMatch = -1;
  let matched = 0;
  for (let i = 0; i < top.length; i += 1) {
    const text = normText(top[i].text);
    let pick = -1;
    let best = 0;
    for (let t = 0; t < tokens.length; t += 1) {
      if (used[t] || !labelWordMatches(text, tokens[t])) continue;
      const score = similarText(text, tokens[t]);
      if (pick < 0 || score > best) {
        pick = t;
        best = score;
      }
    }
    if (pick >= 0) {
      used[pick] = true;
      lastMatch = i;
      matched += tokens[pick].length;
    }
  }
  const need = Math.max(LABEL_MIN_LETTERS, letters * LABEL_MIN_SHARE);
  if (lastMatch < 0 || matched < need) {
    return { label: "", value: lines.map((line) => joinWords(line.words)).filter(Boolean).join(" ") };
  }
  const tail = top.slice(lastMatch + 1);
  const tailLetters = tail.map((word) => normText(word.text)).join("").length;
  const labelWords = tailLetters <= LABEL_TAIL ? top : top.slice(0, lastMatch + 1);
  const valueLines = [];
  if (labelWords.length < top.length) valueLines.push(joinWords(top.slice(labelWords.length)));
  for (let k = 1; k < lines.length; k += 1) valueLines.push(joinWords(lines[k].words));
  return {
    label: joinWords(labelWords),
    value: valueLines.filter(Boolean).join(" ").trim(),
  };
}

// OCR words (in the picture handed to the engine, scaled by `scale`) -> the
// panel's cells, keyed "row|cell" ("2|left", "2|right", "7|full"). A word
// belongs to the row its centre falls in and to the side of the row's divider;
// a split row whose divider was not found gets "nodiv" and its mapped cells
// come back empty.
function cellOfWords(words, edges, dividers, scale) {
  const dividerByRow = new Map();
  for (const divider of dividers) {
    if (divider.found) dividerByRow.set(divider.row, divider.centre);
  }
  const cells = new Map();
  for (const word of words) {
    const box = {
      text: word.text,
      x: word.x / scale,
      y: word.y / scale,
      width: word.width / scale,
      height: word.height / scale,
      top: word.top / scale,
      bottom: word.bottom / scale,
    };
    const cx = box.x + box.width / 2;
    const cy = box.top + box.height / 2;
    let row = 1;
    while (row < PANEL_ROWS && cy >= edges[row]) row += 1;
    let cell = "full";
    if (!FULL_ROWS.has(row)) {
      const divider = dividerByRow.get(row);
      cell = divider === undefined ? "nodiv" : cx < divider ? "left" : "right";
    }
    const key = `${row}|${cell}`;
    if (!cells.has(key)) cells.set(key, []);
    cells.get(key).push(box);
  }
  return cells;
}

// One mapped left field from the words of its cell: the raw OCR value, the
// value the field's shape picks out of it (`typed`) and its Bulgarian
// translation where a table knows it.
function readLeftField(field, words) {
  const lines = cellLines(words);
  const raw = lines.map((line) => joinWords(line.words)).filter(Boolean);
  const printed = `${field.code} ${field.name}`;
  const split = splitCellValue(lines, printed);
  const typed = cleanLeftValue(field.code, split.value, printed);
  const translator = TRANSLATORS[field.code];
  const translated = translator && typed ? translate(translator, typed) : "";
  return {
    row: field.row,
    cell: field.cell,
    code: field.code,
    name: field.name,
    key: field.key,
    alt: field.alt || "",
    target: field.target,
    label: split.label,
    value: split.value,
    typed: typed,
    translated: translated,
    state: typed ? "single" : "empty",
    conflict: "",
    learned: "",
    ocrKey: "",
    raw: raw,
  };
}

/**
 * Read the left panel from one OCR pass. `grid` is `analyzeLeftPanel(image)`,
 * `words` are the OCR words of that pass and `scale` is what their rectangles
 * are scaled by (see engineScale). `learned` is the learned table or null.
 */
export function readLeftPanel(grid, words, scale, learned = null) {
  if (!grid || !grid.ok) {
    return { ok: false, reason: "no-grid", fields: [] };
  }
  const cells = cellOfWords(words || [], grid.edges, grid.dividers, scale);
  const fields = LEFT_PANEL_FIELDS.map((field) =>
    readLeftField(field, cells.get(`${field.row}|${field.cell}`) || [])
  );
  return { ok: true, reason: "", fields: translatePanel(fields, learned) };
}
// ---------------------------------------------------------------------------
// Reading the right panel: the owner's four rows
// ---------------------------------------------------------------------------
// A name is typed as read; a stray token with no letter (a slash, a bullet) is
// dropped. An address is typed as read too: pure punctuation tokens and a lone
// lowercase letter (the "/" of the print read as "ı") are dropped, while "MAH.",
// "NO:", "701/6" and "FIRAT(160)" stay.
function tidyTokens(text) {
  return String(text || "")
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean);
}

export function cleanName(text) {
  const kept = [];
  for (const token of tidyTokens(text)) {
    if (!/\p{L}/u.test(token)) continue;
    kept.push(token);
  }
  return kept.join(" ");
}

export function cleanAddress(text) {
  const kept = [];
  for (const token of tidyTokens(text)) {
    if (!/[\p{L}\p{N}]/u.test(token)) continue;
    // A lone lowercase letter is a "/" or a smudge read as a letter.
    if (token.length === 1 && /\p{Ll}/u.test(token)) continue;
    kept.push(token);
  }
  return kept.join(" ");
}

function cleanRowValue(row, text) {
  if (row === 2 || row === 3) return cleanName(text);
  if (row === 4) return cleanAddress(text);
  return "";
}

/** Row 3 + row 2: the first name, then the family name. */
export function combineName(first, family) {
  return [cleanName(first), cleanName(family)].filter(Boolean).join(" ");
}

// The printed label of a row sits in the left column of the panel (its words'
// middles under a quarter of the width); the name rows print their value to
// the right of it and the address starts on the lines below its label.
const LABEL_ZONE = 0.25;
const CENTRED_VALUE_ROWS = new Set([2, 3]);

// The value's printed lines: words whose middles are closer than this share of
// the median word height belong to the same line (a tall OCR box must not
// swallow the line under it).
const VALUE_LINE_GAP = 0.5;

/** The value words read as printed lines, top to bottom, each left to right. */
function valueText(words) {
  if (!words || !words.length) return "";
  const heights = words.map((word) => word.bottom - word.top).sort((a, b) => a - b);
  const median = heights[Math.floor(heights.length / 2)] || 1;
  const gap = median * VALUE_LINE_GAP;
  const sorted = [...words].sort(
    (a, b) => a.top + a.bottom - (b.top + b.bottom) || a.x - b.x
  );
  const lines = [];
  let last = null;
  for (const word of sorted) {
    const cy = (word.top + word.bottom) / 2;
    if (last === null || cy - last > gap) lines.push([]);
    lines[lines.length - 1].push(word);
    last = cy;
  }
  return lines
    .map((line) => joinWords([...line].sort((a, b) => a.x - b.x)))
    .filter(Boolean)
    .join(" ");
}

/** The label's words as folded tokens: "(C.1.1) SOYADI / TİCARİ UNVANI" -> C11, SOYADI, TICARI, UNVANI. */
function labelTokens(field) {
  return String(`${field.code} ${field.name}`)
    .split(/\s+/)
    .map(normText)
    .filter(Boolean);
}
// The words of a row that belong to its printed label, and the value's words.
// `width` is the panel's own width (the words are in panel pixels).
function splitRow(words, field, width) {
  const lines = cellLines(words);
  const raw = lines.map((line) => joinWords(line.words)).filter(Boolean);
  const tokens = labelTokens(field);
  const letters = tokens.join("").length;
  const zone = (word) => word.x + word.width / 2 < width * LABEL_ZONE;

  // Which left-zone words read the label's words (word by word, each token
  // used once, the same match the left panel's cells use).
  const used = tokens.map(() => false);
  const matched = new Set();
  let matchedLetters = 0;
  for (const line of lines) {
    for (const word of line.words) {
      if (!zone(word)) continue;
      const text = normText(word.text);
      if (!text) continue;
      let pick = -1;
      let best = 0;
      for (let t = 0; t < tokens.length; t += 1) {
        if (used[t] || !labelWordMatches(text, tokens[t])) continue;
        const score = similarText(text, tokens[t]);
        if (pick < 0 || score > best) {
          pick = t;
          best = score;
        }
      }
      if (pick >= 0) {
        used[pick] = true;
        matched.add(word);
        matchedLetters += tokens[pick].length;
      }
    }
  }
  const need = Math.max(LABEL_MIN_LETTERS, letters * LABEL_MIN_SHARE);

  const labelWords = new Set();
  if (CENTRED_VALUE_ROWS.has(field.row)) {
    // The name rows: the label is the left column of the row and the value is
    // printed to its right. Everything in the left column is the label - even
    // when OCR garbled or merged its words - and the rest is the value.
    for (const word of words) {
      if (zone(word)) labelWords.add(word);
    }
  } else {
    if (matchedLetters < need) {
      // The address row with no readable label: the whole row is taken as the
      // value - the reader does not guess.
      return { label: "", value: valueText(words), raw: raw };
    }
    // Row 4: the label is the top line of the row (left column); the address
    // starts on the lines below it. Only the left-column words of the label's
    // lines are dropped - the lines up to the last one carrying a label word.
    let lastLabelLine = -1;
    lines.forEach((line, index) => {
      if (line.words.some((word) => matched.has(word))) lastLabelLine = index;
    });
    for (let k = 0; k <= lastLabelLine; k += 1) {
      for (const word of lines[k].words) {
        if (zone(word)) labelWords.add(word);
      }
    }
  }

  const labelRead = [];
  const valueWords = [];
  for (const line of lines) {
    const kept = line.words.filter((word) => !labelWords.has(word));
    if (kept.length) valueWords.push(...kept);
    else if (line.words.length) {
      labelRead.push(joinWords(line.words.filter((word) => labelWords.has(word))));
    }
  }
  return {
    label: labelRead.filter(Boolean).join(" / "),
    value: valueText(valueWords),
    raw: raw,
  };
}
// OCR words (in the picture handed to the engine, scaled by `scale`) -> the
// panel's first four rows, keyed by row number 1..4. A word belongs to the row
// its centre falls in between the row edges [0, r1, r2, r3, r4]; a word below
// the fourth rule is not in the four rows and is dropped.
function wordsByRow(words, edges, scale) {
  const rows = new Map();
  for (const word of words) {
    const box = {
      text: word.text,
      x: word.x / scale,
      y: word.y / scale,
      width: word.width / scale,
      height: word.height / scale,
      top: word.top / scale,
      bottom: word.bottom / scale,
    };
    const cy = box.top + box.height / 2;
    let row = 0;
    for (let k = 1; k <= ROWS; k += 1) {
      if (cy < edges[k]) {
        row = k;
        break;
      }
    }
    if (!row) continue;
    if (!rows.has(row)) rows.set(row, []);
    rows.get(row).push(box);
  }
  return rows;
}

// One row read: the printed label found, the raw OCR value and the typed value.
function readRightRow(field, words, width) {
  const split = splitRow(words, field, width);
  const base = {
    row: field.row,
    code: field.code,
    name: field.name,
    key: field.key || "",
    part: field.part || "",
    role: field.role || "",
    target: field.target || "",
    skipped: Boolean(field.skipped),
    label: split.label,
    value: split.value,
    typed: "",
    translated: "",
    state: "empty",
    conflict: "",
    learned: "",
    ocrKey: "",
    raw: split.raw,
  };
  if (field.skipped) return { ...base, state: "skipped" };
  const typed = cleanRowValue(field.row, split.value);
  return { ...base, typed: typed, state: typed ? "single" : "empty" };
}

// The form's Име (OwnerName): row 3 (first name) + row 2 (family name). Typed
// only when both names were read; a missing part says which name is missing.
function buildCombinedSingle(rows) {
  const first = rows[3];
  const family = rows[2];
  const base = {
    row: "3+2",
    code: COMBINED_NAME.code,
    name: COMBINED_NAME.name,
    key: COMBINED_NAME.key,
    part: "name",
    role: COMBINED_NAME.target,
    target: COMBINED_NAME.target,
    skipped: false,
    label: [first.label, family.label].filter(Boolean).join(" + "),
    value: [first.value, family.value].filter(Boolean).join(" "),
    typed: "",
    translated: "",
    state: "empty",
    conflict: "",
    learned: "",
    ocrKey: "",
    note: "",
    raw: [],
  };
  if (first.typed && family.typed) {
    return { ...base, typed: combineName(first.typed, family.typed), state: "single" };
  }
  if (!first.typed && !family.typed) return base;
  return { ...base, note: first.typed ? "family name missing" : "first name missing" };
}

/**
 * Read the right panel's first four rows from one OCR pass. `grid` is
 * `analyzeRightPanel(image)`, `width` is the panel's own width and `scale` is
 * what the word rectangles are scaled by (see engineScale). Owner fields never
 * use a dictionary. Returns the rows 1..4 and the mapped fields (rows 1-4
 * and the combined name).
 */
export function readRightPanel(grid, words, scale, width) {
  if (!grid || !grid.ok) {
    return { ok: false, reason: "no-grid", rows: null, fields: [] };
  }
  const byRow = wordsByRow(words || [], grid.edges, scale);
  const rows = {};
  for (let row = 1; row <= ROWS; row += 1) {
    rows[row] = readRightRow(RIGHT_ROW_SPECS[row], byRow.get(row) || [], width);
  }
  const combined = buildCombinedSingle(rows);
  return { ok: true, reason: "", rows: rows, fields: [rows[1], rows[2], rows[3], rows[4], combined] };
}
// ---------------------------------------------------------------------------
// Learning from the employees (docs/scan-fields.md)
// ---------------------------------------------------------------------------
// Exact, field-specific translations. V1 mixed employee edits, defaults and
// guesses, so its votes cannot be treated as confirmed choices.
export const LEARNED_VERSION = 2;
export const MAX_LEARNED_PER_FIELD = 500;

export function emptyLearned() {
  return { version: LEARNED_VERSION, fields: {} };
}

function voteResult(values) {
  const ranked = Object.entries(values).sort((a, b) => b[1] - a[1]);
  const seen = ranked.reduce((sum, [, count]) => sum + count, 0);
  return { value: ranked[0][0], seen, values };
}

export function sanitizeLearned(raw) {
  const table = emptyLearned();
  if (raw?.version !== LEARNED_VERSION) return table;
  for (const code of OPTION_FIELDS) {
    const entries = {};
    for (const [key, entry] of Object.entries(raw.fields?.[code] || {})) {
      if (!key || key.length > 250 || key === "__proto__") continue;
      if (code === "(D.5)" && !/^(low|high):/.test(key)) continue;
      const values = {};
      for (const [option, count] of Object.entries(entry?.values || {})) {
        if (validOption(option) && Number.isSafeInteger(count) && count > 0) values[option] = count;
      }
      if (Object.keys(values).length) entries[key] = voteResult(values);
      if (Object.keys(entries).length >= MAX_LEARNED_PER_FIELD) break;
    }
    if (Object.keys(entries).length) table.fields[code] = entries;
  }
  return table;
}

export function loadLearned(file) {
  try {
    return sanitizeLearned(JSON.parse(fs.readFileSync(file, "utf8")));
  } catch {
    return emptyLearned();
  }
}

export function saveLearned(file, table) {
  const tmp = file + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(sanitizeLearned(table), null, 2), "utf8");
  fs.renameSync(tmp, file);
}

export function learnedKey(field, power) {
  if (!OPTION_FIELDS.has(field.code)) return "";
  const key = foldText(field.typed || field.value).trim().replace(/\s+/g, " ");
  if (!key || key.length > 230 || !/[A-Z]/.test(key)) return "";
  if (field.code !== "(D.5)") return key;
  // A missing power must not silently become the lower tariff group.
  if (!(Number(power) >= 30 && Number(power) <= 500)) return "";
  return (Number(power) <= 120 ? "low:" : "high:") + key;
}

export function translatePanel(fields, table) {
  const power = fields.find((field) => field.code === "(P.2)")?.typed;
  return fields.map((field) => applyLearned(field, table, power));
}

export function applyLearned(field, table, power) {
  const ocrKey = learnedKey(field, power);
  const base = { ...field, ocrKey, learned: "" };
  if (!ocrKey || table?.version !== LEARNED_VERSION) return base;
  const entry = table.fields?.[field.code]?.[ocrKey];
  if (!entry || entry.seen < 2 || !entry.values) return base;
  const incompatiblePower = field.code === "(D.5)" &&
    ((Number(power) > 120 && /\bдо\s*120|до\s*120/i.test(entry.value)) ||
      (Number(power) <= 120 && /над\s*120/i.test(entry.value)));
  if (incompatiblePower || entry.values[entry.value] / entry.seen < 0.85) {
    const conflict = Object.entries(entry.values).map(([option, n]) => `${option} (${n})`).join(", ");
    return { ...base, state: "conflict", translated: "", conflict };
  }
  return { ...base, learned: entry.value, translated: entry.value, state: "learned", conflict: "" };
}

function validOption(text) {
  return typeof text === "string" && text.length <= 200 && /[a-z\u0400-\u04ff]/i.test(text) &&
    !/^(?:choose|select|изберете|няма|seçiniz)$/i.test(text.replace(/^[-\s]+|[-\s]+$/g, ""));
}

// Only the final, trusted change of a real select counts. A later clear
// invalidates an earlier selection. Never learn from the merged visit record.
export function learnAnswersFromRecord(edits) {
  const answers = {};
  for (const edit of Array.isArray(edits) ? edits : []) {
    const code = OPTION_CODES.get(edit.target);
    if (!code) continue;
    delete answers[code];
    const text = String(edit.selectedText || "").trim().replace(/\s+/g, " ");
    if (edit.tag !== "select" || !edit.changed || edit.cleared || !edit.value || !validOption(text)) continue;
    answers[code] = text;
  }
  return answers;
}

// Shared by the desktop client and the offline evaluation tool.
export function learnFromAnswers(answers, reads, table) {
  const summary = { pictures: 0, answers: 0, matched: 0, agreed: 0, corrected: 0, noText: 0, fresh: 0, updated: 0 };
  const byKey = new Map();
  for (const [name, read] of Object.entries(reads || {})) {
    byKey.set(name, read);
    byKey.set(name.replace(/\.[^.]+$/, ""), read);
  }
  for (const [picture, given] of Object.entries(answers || {})) {
    const read = byKey.get(picture);
    if (!read) continue;
    summary.pictures++;
    for (const [code, answer] of Object.entries(given || {})) {
      if (!OPTION_FIELDS.has(code) || !validOption(answer)) continue;
      const field = read.fields.find((item) => item.code === code);
      if (!field) continue;
      summary.answers++;
      const key = field.ocrKey || learnedKey(field, read.fields.find((item) => item.code === "(P.2)")?.typed);
      if (!key) { summary.noText++; continue; }
      summary.matched++;
      if (field.translated === answer || field.typed === answer) summary.agreed++;
      else summary.corrected++;
      const entries = table.fields[code] ||= {};
      const existing = entries[key];
      if (existing) summary.updated++;
      else summary.fresh++;
      const values = existing?.values || {};
      values[answer] = (Object.hasOwn(values, answer) ? values[answer] : 0) + 1;
      entries[key] = voteResult(values);
      const keys = Object.keys(entries);
      if (keys.length > MAX_LEARNED_PER_FIELD) {
        delete entries[keys.reduce((a, b) => entries[a].seen <= entries[b].seen ? a : b)];
      }
    }
  }
  return summary;
}

// One panel's fields as the text saved to OCRScans.txt: one line per mapped
// field, its printed label, a tab, then the value the form will get (or the
// raw OCR text when nothing of the field's shape was read).
export function panelReadText(panelRead) {
  const lines = [];
  for (const side of ["left", "right"]) {
    const panel = panelRead && panelRead[side];
    if (!panel || !panel.ok) continue;
    lines.push(side === "left" ? "LEFT PANEL (vehicle)" : "RIGHT PANEL (owner)");
    for (const field of panel.fields) {
      if (field.skipped) continue;
      const label = `${field.code} ${field.name}`.trim();
      const value = field.translated || field.typed || field.value || "";
      lines.push(`${label}\t${value}`.replace(/\t$/, "\t"));
    }
    lines.push("");
  }
  return lines.join("\n").trimEnd();
}
