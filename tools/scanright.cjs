"use strict";
// Test tool: read the first four field rows of the RIGHT panel of the
// registration certificate - the owner: family name, first name and address -
// row by row, and write one text file per picture so the OCR can be eyeballed
// against the picture.
//
//   npx electron tools/scanright.cjs <right panels folder> <output folder>
//
// Every picture in the input folder (the right panels tools/scantrim.cjs wrote)
// is read with the Windows OCR engine (src/scans.js recognizeFile - the same
// engine the app uses). The panel's first four rows are closed by four rules
// printed in a fixed pattern (tools/scanrows.cjs finds them on the same
// pixels): rows 1-3 are the same height and the address row (two lines of
// print) is twice as tall, so the rules sit r1, r1 + s, r1 + 2s, r1 + 4s.
//
// The rows are:
//
//   row 1  (Y.4) T.C. KİMLİK NO / VERGİ NO     skipped (the identity/tax no.)
//   row 2  (C.1.1) SOYADI / TİCARİ UNVANI      Family name
//   row 3  (C.1.2) ADI                         First name
//   row 4  (C.1.3) ADRESİ                      Адрес   (Bulins: OwnerAddress)
//
// and the form's Име (Bulins: OwnerName) is row 3 + row 2 - the first name
// followed by the family name ("MESUT SEN"). The mapping is recorded in
// RIGHT_PANEL_ROWS and COMBINED_NAME below (and in docs/scan-fields.md).
//
// Nothing is cut vertically: every row is read across the whole panel. The
// OCR words are placed into the rows by their rectangles - never by the
// engine's own reading order. The printed label sits in the left column of its
// row (row 2's label is printed in two lines, the names are printed to the
// right of it, the address starts on the lines below its label): the label is
// dropped and what is left is the value. The name rows drop their left column
// whole (even a garbled or merged label word); the address row drops the lines
// up to its last label word, and when OCR did not read the label at all the
// whole row is taken as the value - the reader does not guess. The value's
// words are read as printed lines (middles within half the median word height)
// so a tall OCR box cannot drag the next line into the previous one.
//
// Beyond the raw OCR value, every mapped row is also given its *typed* value:
// the text that would be typed into the form (cleanName / cleanAddress below
// drop a token with no letter or a lone lowercase noise letter). The Име
// field is only typed when both names were read - one missing part is left for
// the worker.
//
// Options (the defaults are the improved read; the flags reproduce single
// passes):
//
//   --passes 1|2     two passes (default): the panel's own bytes and the
//                    prepared copy below, merged per field - agreement typed,
//                    a single-source value typed, a disagreement is a conflict
//   --scale N        upscale the prepared panel N times (default 5)
//   --gray/--no-gray grayscale + levels stretch (2 %..98 %) (default on)
//   --png            hand the engine PNG (lossless) instead of JPEG
//
// Plain pixels on { width, height, data } (BGRA, the byte order Electron's
// nativeImage.toBitmap()/createFromBitmap() use on Windows), so the reading
// can move into src/ once the results are approved. The row profiles and the
// band rule are the ones tools/scanrows.cjs draws the right panel's rules with.
const fs = require("fs");
const path = require("path");
const { pathToFileURL } = require("url");
const { app, nativeImage } = require("electron");

const PICTURE_EXTENSIONS = new Set([".jpg", ".jpeg", ".png", ".bmp"]);
const ROOT = path.join(__dirname, "..");

// ---------------------------------------------------------------------------
// The grid (tools/scanrows.cjs)
// ---------------------------------------------------------------------------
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
// The half-width rules of the split rows below stay under RECOVER_RUN.
const RECOVER_SHARE = 0.35;
const RECOVER_RUN = 0.6;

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
 * of it. The stretch is asked of EVERY row of the band, so a label printed
 * right under a rule cannot merge with it. A run thicker than MAX_LINE_ROWS px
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

/**
 * The step of the panel's printed pattern. The bands closer than EDGE_INSET to
 * the top/bottom edge are the trimmed border, not rules, and are dropped first.
 * The first rule left is r1 (row 1 starts at the picture's top edge); every
 * later band is tried as rule 2, 3 or 4 of the pattern and the step it implies
 * is kept when it is a plausible row height. The step that lands on the most
 * bands (the smallest total error on a tie) wins.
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
 * taken at its expected position all the same). `off` are the bands the
 * pattern did not use.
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

/** The four rules that close the panel's first four rows (tools/scanrows.cjs). */
function findRowRules(image) {
  const { height: H } = image;
  const { bands, rejected, shares, runs } = ruleBands(image);
  const { fit, inset } = fitRows(bands, H);
  if (!fit) {
    return { rules: [], edges: null, grid: null, off: [], rejected: rejected, missing: ROWS, bands: bands };
  }
  const { rules, off, missing } = pickRules(inset, shares, runs, fit);
  const edges = [0, ...rules.map((rule) => rule.centre)];
  return {
    rules: rules,
    edges: edges,
    grid: fit,
    off: off,
    rejected: rejected,
    missing: missing,
    bands: bands,
  };
}

// ---------------------------------------------------------------------------
// What each row of the right panel is for (docs/scan-fields.md)
// ---------------------------------------------------------------------------
// The panel's first four rows, top to bottom. Row 1 is the identity / tax
// number and is skipped. `code` and `name` are the printed label - the top
// left of the row - used to find the label's words; `part` is the row's part
// of the form's Име (row 3 the first name, row 2 the family name); `key` and
// `target` are the Bulins form's own (see src/bulinsFields.js FILL_TARGETS).
const ROW_SPECS = {
  1: {
    row: 1,
    code: "(Y.4)",
    name: "T.C. KİMLİK NO / VERGİ NO",
    skipped: true,
    target: "(skipped)",
  },
  2: {
    row: 2,
    code: "(C.1.1)",
    name: "SOYADI / TİCARİ UNVANI",
    part: "family",
    role: "Family name",
    target: "Family name",
  },
  3: {
    row: 3,
    code: "(C.1.2)",
    name: "ADI",
    part: "first",
    role: "First name",
    target: "First name",
  },
  4: {
    row: 4,
    code: "(C.1.3)",
    name: "ADRESİ",
    key: "OwnerAddress",
    target: "Адрес",
  },
};

// The form's Име is row 3 + row 2: the first name, then the family name.
const COMBINED_NAME = {
  code: "(C.1.2) + (C.1.1)",
  name: "ADI + SOYADI",
  key: "OwnerName",
  target: "Име",
  rows: [3, 2],
};

// The rows that are NOT read, for the report and the record.
const SKIPPED_ROWS = [
  { row: 1, what: "(Y.4) T.C. KİMLİK NO / VERGİ NO - the owner's identity / tax number (skipped)" },
  { row: "5+", what: "the rest of the right panel (the notary box, the QR code, the document series)" },
];

// ---------------------------------------------------------------------------
// What is typed: the OCR text cleaned to the field's shape
// ---------------------------------------------------------------------------
// A name is typed as read; a stray token with no letter (a slash, a bullet)
// is dropped, the rest stays as printed. An address is typed as read too: pure
// punctuation tokens and a lone lowercase letter (the "/" of the print read as
// "ı") are dropped, while "MAH.", "NO:", "701/6" and "FIRAT(160)" stay.
function tidyTokens(text) {
  return String(text || "")
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean);
}

function cleanName(text) {
  const kept = [];
  for (const token of tidyTokens(text)) {
    if (!/\p{L}/u.test(token)) continue;
    kept.push(token);
  }
  return kept.join(" ");
}

function cleanAddress(text) {
  const kept = [];
  for (const token of tidyTokens(text)) {
    if (!/[\p{L}\p{N}]/u.test(token)) continue;
    // A lone lowercase letter is a "/" or a smudge read as a letter.
    if (token.length === 1 && /\p{Ll}/u.test(token)) continue;
    kept.push(token);
  }
  return kept.join(" ");
}

/** The cleaner of a row's value: row 2 and 3 are names, row 4 the address. */
function cleanRowValue(row, text) {
  if (row === 2 || row === 3) return cleanName(text);
  if (row === 4) return cleanAddress(text);
  return "";
}

/** Row 3 + row 2: the first name, then the family name. */
function combineName(first, family) {
  return [cleanName(first), cleanName(family)].filter(Boolean).join(" ");
}

// ---------------------------------------------------------------------------
// Reading the panel: OCR words -> rows -> the value
// ---------------------------------------------------------------------------
// The OCR script reads a small page at twice its pixel size (READ_LONG and
// READ_SCALE in src/scans.js), so the word rectangles come back in the doubled
// picture: a panel is ~380x540 and is always read at twice that.
const READ_LONG = 2000;
const READ_SCALE = 2;
// The engine's own limit on the picture it reads (Windows OCR's
// MaxImageDimension, asked of the engine on this PC: 10000).
const MAX_IMAGE_DIMENSION = 10000;

// What the engine's Read-Frame does to a picture handed to it (src/scans.js):
// a page whose long side is under READ_LONG is read at twice its size, and a
// page too large for the engine is scaled down to the limit.
function engineScale(width, height) {
  const long = Math.max(width, height);
  let scale = long < READ_LONG ? READ_SCALE : 1;
  if (long * scale > MAX_IMAGE_DIMENSION) scale = MAX_IMAGE_DIMENSION / long;
  return scale;
}

// Grayscale with the panel's levels stretched: the paper is warm white and a
// faded value sits just under it, so 2 %..98 % of the luminance is mapped onto
// 0..255 before the engine sees the picture (the same copy tools/scanleft.cjs
// prepares).
function grayLevels(image) {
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

// The bytes handed to the engine: colour or grayscale + levels, scaled by
// `factor` with nativeImage's best filter, JPEG or PNG.
function prepareBytes(image, factor, gray, png) {
  const prepared = gray ? grayLevels(image) : image;
  let picture = nativeImage.createFromBitmap(Buffer.from(prepared.data), {
    width: prepared.width,
    height: prepared.height,
  });
  if (factor !== 1) {
    picture = picture.resize({
      width: Math.round(prepared.width * factor),
      height: Math.round(prepared.height * factor),
      quality: "best",
    });
  }
  return png ? picture.toPNG() : picture.toJPEG(95);
}

// The words of a page OCR read, in the engine's own text order.
function pageWords(page) {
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

// Words on one printed line overlap each other by at least this share of the
// smaller word's height (the rule src/scans.js pageCells uses).
const ROW_OVERLAP = 0.5;

// Words of one row -> the printed lines of the row, top to bottom, each left
// to right. A word joins the line above it while its box overlaps that line by
// at least ROW_OVERLAP of the smaller height.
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

// Turkish letters fold to ASCII so "ADRESİ" and "ADRESI" compare equal; the
// dotted/dotless i is folded too.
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

function foldText(text) {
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

// How close a word must be to a word of the row's printed label to count as
// the label: the same text once both are reduced to capitals and letters; a
// word OCR cut short ("AD" for "ADI", "SOYA" for "SOYADI" - the label starts
// it and it is 3+ letters long); or close enough by edit distance. OCR drops
// or swaps a letter, so a word of 3+ chars may miss a quarter of its letters;
// a 2-char code or word ("C1" for "(C.1)") may miss one letter (0.5); a 1-char
// code has to be exact.
const NAME_MATCH = 0.6;
const SHORT_MATCH = 0.5;

function labelWordMatches(text, token) {
  if (!text || !token) return false;
  if (token.length <= 1) return text === token;
  const score = similarText(text, token);
  if (score >= (token.length === 2 ? SHORT_MATCH : NAME_MATCH)) return true;
  return token.length >= 3 && text.length >= 3 && text.length < token.length && token.startsWith(text);
}

// The top left of the row is where the label is printed: its words sit in the
// left column of the panel (their middles under a quarter of its width) and
// the value of the name rows is printed to the right of them. Row 4's address
// starts on the lines below its label, at the left margin too.
const LABEL_ZONE = 0.25;

// The label counts as read when at least this share of its letters was found
// in its words (and never fewer than LABEL_MIN_LETTERS: one stray word must not
// swallow a row of data).
const LABEL_MIN_SHARE = 0.25;
const LABEL_MIN_LETTERS = 3;

// The rows whose value is printed to the right of the label; row 4's address
// starts on the lines below its label.
const CENTRED_VALUE_ROWS = new Set([2, 3]);

// The value's printed lines: words whose middles are closer than this share of
// the median word height belong to the same line (a tall OCR box - "İÇ" is 34
// px where the rest is 22 - must not swallow the line under it).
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
    // when OCR garbled or merged its words ("IC.1.2)AD1") - and the rest is
    // the value.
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


// One row read: the printed label found, the raw OCR value and the typed value
// (the field's cleaner picks it out of the OCR text).
function readRow(field, words, width) {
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
    state: "empty",
    conflict: "",
    plainTyped: "",
    scaledTyped: "",
    raw: split.raw,
  };
  if (field.skipped) return { ...base, state: "skipped" };
  const typed = cleanRowValue(field.row, split.value);
  return { ...base, typed: typed, state: typed ? "single" : "empty" };
}

// One pass over the panel: the words in each of the first four rows, read.
function readPass(byRow, width) {
  const rows = {};
  for (let row = 1; row <= ROWS; row += 1) {
    rows[row] = readRow(ROW_SPECS[row], byRow.get(row) || [], width);
  }
  return rows;
}

// Two passes merged per row: the same typed value from both is "agree"; a
// typed value from only one pass is taken from it ("plain" / "scaled"); two
// different typed values are a "conflict" - nothing is typed and both readings
// are kept for the worker; no typed value is "empty". The skipped row 1 is
// only its OCR value.
function mergeRows(plain, scaled) {
  const rows = {};
  for (let row = 1; row <= ROWS; row += 1) {
    const first = plain[row];
    const second = scaled[row];
    if (first.skipped) {
      rows[row] = {
        ...first,
        value: first.value || second.value,
        raw: first.raw.length ? first.raw : second.raw,
      };
      continue;
    }
    let typed = "";
    let state = "empty";
    let conflict = "";
    if (first.typed && second.typed) {
      if (first.typed === second.typed) {
        typed = first.typed;
        state = "agree";
      } else {
        state = "conflict";
        conflict = `${first.typed} | ${second.typed}`;
      }
    } else if (first.typed) {
      typed = first.typed;
      state = "plain";
    } else if (second.typed) {
      typed = second.typed;
      state = "scaled";
    }
    rows[row] = {
      ...first,
      label: first.label || second.label,
      value: first.value || second.value,
      typed: typed,
      state: state,
      conflict: conflict,
      plainTyped: first.typed,
      scaledTyped: second.typed,
      raw: first.raw.length ? first.raw : second.raw,
    };
  }
  return rows;
}

// The form's Име: row 3 (first name) + row 2 (family name). The field is only
// typed when both names were read; a part the passes disagree on makes the
// whole name a conflict (both combined readings shown); a missing part leaves
// it to the worker and says which part is missing.
function buildCombined(rows, plain, scaled) {
  const first = rows[3];
  const family = rows[2];
  const plainCombined = combineName(plain[3].typed, plain[2].typed);
  const scaledCombined = combineName(scaled[3].typed, scaled[2].typed);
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
    state: "empty",
    conflict: "",
    note: "",
    plainTyped: plainCombined,
    scaledTyped: scaledCombined,
    raw: [],
  };
  if (first.state === "conflict" || family.state === "conflict") {
    return { ...base, state: "conflict", conflict: `${plainCombined} | ${scaledCombined}` };
  }
  if (first.typed && family.typed) {
    const states = [first.state, family.state].map((s) => (s === "single" ? "agree" : s));
    let state = "agree";
    if (states.includes("plain") && states.includes("scaled")) state = "mixed";
    else if (states.includes("plain")) state = "plain";
    else if (states.includes("scaled")) state = "scaled";
    return { ...base, typed: combineName(first.typed, family.typed), state: state };
  }
  if (!first.typed && !family.typed) return base;
  return { ...base, note: first.typed ? "family name missing" : "first name missing" };
}

// ---------------------------------------------------------------------------
// The text file and the report
// ---------------------------------------------------------------------------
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

// How the typed value reads in the text file: a conflict shows both passes
// ("?? plain | scaled"), a value only one pass found carries its tag, a
// missing part of Име says which name is missing and the skipped row says so.
function typedDisplay(field) {
  if (field.skipped) return "(skipped)";
  if (field.state === "conflict") return `?? ${field.conflict}`;
  if (!field.typed) return field.note ? `(not filled: ${field.note})` : "(not filled)";
  const tags = [];
  if (field.state === "plain") tags.push("plain");
  if (field.state === "scaled") tags.push("scaled");
  if (field.state === "mixed") tags.push("mixed");
  return tags.length ? `${field.typed} (${tags.join(", ")})` : field.typed;
}

// The Bulgarian input a mapped field fills: its target and the Bulins form
// key where there is one ("Адрес (OwnerAddress)").
function targetDisplay(field) {
  return field.key ? `${field.target} (${field.key})` : field.target;
}

// One picture's text file: the skipped row and every mapped field (row 2, 3
// and 4, then the combined Име) with its printed label, the Bulgarian input it
// fills, the OCR value and the value that would be typed, followed by what OCR
// read in each of the first four rows so the reading can be checked.
function panelText(name, size, grid, read) {
  const lines = [];
  lines.push(
    `${name}  ${size.width}x${size.height}  ` +
      `rules ${grid.rulesOnGrid}/${grid.rulesTotal}  step ${grid.step}`
  );
  lines.push("");
  lines.push("fields (row -> printed label -> Bulgarian input : OCR value -> typed value)");
  lines.push("  (plain)/(scaled): only that pass found the value; ?? a | b: the passes disagree");
  lines.push("  (skipped): the row is read but not mapped; (not filled: ...) says what is missing");
  for (const field of read.fields) {
    const row = padStart(field.row, 3);
    const printed = `${field.code} ${field.name}`;
    lines.push(
      `  ${row} ${pad(printed, 32)} -> ${pad(targetDisplay(field), 24)} : ` +
        `${field.value || "(no value)"} -> ${typedDisplay(field)}`
    );
  }
  lines.push("");
  lines.push("cells (what OCR read in each of the first four rows - label line and value together)");
  for (let row = 1; row <= ROWS; row += 1) {
    const field = read.rows[row];
    lines.push(`  ${padStart(row, 3)} ${field.raw.join(" / ") || "(nothing read)"}`);
  }
  return lines.join("\n") + "\n";
}

// The command line: the two folders and the options (see the top of the
// file). The defaults are the improved read: two passes over each panel (the
// panel's own bytes and an upscaled grayscale/levels copy), merged per row.
function parseArgs(argv) {
  const args = {
    input: "",
    output: "",
    passes: 2,
    scale: 5,
    gray: true,
    png: false,
  };
  const rest = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--gray") args.gray = true;
    else if (arg === "--no-gray") args.gray = false;
    else if (arg === "--png") args.png = true;
    else if (arg === "--scale" || arg === "--passes") {
      const value = argv[i + 1];
      i += 1;
      if (arg === "--scale") args.scale = Math.max(1, Math.round(Number(value) || 1));
      else args.passes = Math.min(2, Math.max(1, Math.round(Number(value) || 1)));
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
  const inputDir = args.input ? path.resolve(args.input) : "";
  const outputDir = args.output ? path.resolve(args.output) : "";
  if (!inputDir || !outputDir) {
    console.error(
      "Usage: npx electron tools/scanright.cjs <right panels folder> <output folder>" +
        " [--passes 1|2] [--scale N] [--gray|--no-gray] [--png]"
    );
    return 2;
  }
  if (!fs.existsSync(inputDir)) {
    console.error(`Input folder not found: ${inputDir}`);
    return 2;
  }
  fs.mkdirSync(outputDir, { recursive: true });

  const { recognizeFile, ensureOcrLanguages } = await import(
    pathToFileURL(path.join(ROOT, "src", "scans.js")).href
  );
  await ensureOcrLanguages().catch(() => {});

  const names = fs
    .readdirSync(inputDir, { withFileTypes: true })
    .filter(
      (entry) => entry.isFile() && PICTURE_EXTENSIONS.has(path.extname(entry.name).toLowerCase())
    )
    .map((entry) => entry.name)
    .sort();

  const mappedLabels = [
    `${ROW_SPECS[2].code} ${ROW_SPECS[2].name}`,
    `${ROW_SPECS[3].code} ${ROW_SPECS[3].name}`,
    `${ROW_SPECS[4].code} ${ROW_SPECS[4].name}`,
    `${COMBINED_NAME.code} ${COMBINED_NAME.name}`,
  ];
  const rows = [];
  const plans = {};
  const tally = new Map();
  const tallyTyped = new Map();
  const tallyConflict = new Map();
  for (const label of mappedLabels) {
    tally.set(label, 0);
    tallyTyped.set(label, 0);
    tallyConflict.set(label, 0);
  }
  const started = Date.now();
  // The improved read is two passes over the panel: its own bytes ("plain")
  // and the prepared, upscaled copy ("scaled"), merged per row.
  const passes = args.passes;
  const shade = args.gray ? "gray" : "colour";
  const options =
    passes === 2
      ? `two passes: plain + scale ${args.scale} ${shade}${args.png ? ", png" : ""}`
      : `one pass: scale ${args.scale} ${shade}${args.png ? ", png" : ""}`;
  // Several panels go to the engine in one child process: one page per picture
  // per pass.
  const BATCH = 6;

  for (let from = 0; from < names.length; from += BATCH) {
    const batch = names.slice(from, from + BATCH).map((name) => {
      const file = path.join(inputDir, name);
      const startedFile = Date.now();
      const picture = nativeImage.createFromPath(file);
      if (picture.isEmpty()) return { name, file, startedFile, error: "cannot decode" };
      const size = picture.getSize();
      const pictureImage = { width: size.width, height: size.height, data: picture.toBitmap() };
      const grid = findRowRules(pictureImage);
      return {
        name,
        file,
        startedFile,
        size,
        image: pictureImage,
        rules: grid.rules,
        edges: grid.edges,
        grid: grid.grid,
        missing: grid.missing,
      };
    });
    const readable = batch.filter((entry) => !entry.error && entry.rules.length > 0);
    for (const entry of readable) {
      entry.ocrBytes = [];
      entry.ocrScales = [];
      if (passes === 2) {
        // Pass 0: the panel's own bytes; pass 1: the prepared upscaled copy.
        entry.ocrBytes.push(fs.readFileSync(entry.file));
        entry.ocrScales.push(engineScale(entry.size.width, entry.size.height));
        entry.ocrBytes.push(prepareBytes(entry.image, args.scale, args.gray, args.png));
        entry.ocrScales.push(
          args.scale *
            engineScale(
              Math.round(entry.size.width * args.scale),
              Math.round(entry.size.height * args.scale)
            )
        );
      } else {
        if (args.scale === 1 && !args.gray && !args.png) {
          entry.ocrBytes.push(fs.readFileSync(entry.file));
        } else {
          entry.ocrBytes.push(prepareBytes(entry.image, args.scale, args.gray, args.png));
        }
        entry.ocrScales.push(
          args.scale *
            engineScale(
              Math.round(entry.size.width * args.scale),
              Math.round(entry.size.height * args.scale)
            )
        );
      }
    }
    if (readable.length > 0) {
      try {
        const images = [];
        const sections = [];
        for (let p = 0; p < passes; p += 1) {
          for (const entry of readable) {
            images.push(entry.ocrBytes[p]);
            sections.push(`${entry.name}|${p}`);
          }
        }
        const pages = await recognizeFile(path.join(inputDir, readable[0].name), {
          images,
          sections,
        });
        readable.forEach((entry, index) => {
          entry.pages = [];
          for (let p = 0; p < passes; p += 1) entry.pages.push(pages[p * readable.length + index]);
        });
      } catch (err) {
        for (const entry of readable) {
          entry.error = `OCR failed: ${String((err && err.message) || err)}`;
        }
      }
    }

    for (const entry of batch) {
      const stem = entry.name.replace(/\.[^.]+$/, "");
      if (entry.error) {
        plans[entry.name] = { error: entry.error };
        rows.push([entry.name, "-", "-", "-", "-", "-", entry.error]);
        continue;
      }
      const size = entry.size;
      const passRows = [];
      for (let p = 0; p < passes; p += 1) {
        const byRow = wordsByRow(pageWords(entry.pages[p]), entry.edges, entry.ocrScales[p]);
        passRows.push(readPass(byRow, size.width));
      }
      const merged = passRows.length === 2 ? mergeRows(passRows[0], passRows[1]) : passRows[0];
      const scaledRows = passRows.length === 2 ? passRows[1] : passRows[0];
      const combined = buildCombined(merged, passRows[0], scaledRows);
      const read = {
        rows: merged,
        fields: [merged[1], merged[2], merged[3], merged[4], combined],
        mapped: [merged[2], merged[3], merged[4], combined],
      };

      const onGrid = entry.rules.filter((rule) => rule.found === "rule").length;
      const grid = {
        rules: entry.rules.length,
        rulesOnGrid: onGrid,
        rulesTotal: ROWS,
        step: entry.grid ? entry.grid.step.toFixed(1) : "-",
      };
      fs.writeFileSync(
        path.join(outputDir, `${stem}.txt`),
        panelText(entry.name, size, grid, read),
        "utf8"
      );

      const mapped = read.mapped;
      const withValue = mapped.filter((field) => field.value).length;
      const withTyped = mapped.filter((field) => field.typed).length;
      const conflictCount = mapped.filter((field) => field.state === "conflict").length;
      const empty = mapped
        .filter((field) => !field.typed && field.state !== "conflict")
        .map((field) => field.row);
      const conflicts = mapped
        .filter((field) => field.state === "conflict")
        .map((field) => field.row);
      for (const field of mapped) {
        const key = `${field.code} ${field.name}`;
        if (field.value) tally.set(key, (tally.get(key) || 0) + 1);
        if (field.typed) tallyTyped.set(key, (tallyTyped.get(key) || 0) + 1);
        if (field.state === "conflict") tallyConflict.set(key, (tallyConflict.get(key) || 0) + 1);
      }
      const checks = [];
      if (entry.rules.length === 0) checks.push("rule NO");
      if (entry.missing > 0) checks.push(`miss ${entry.missing}`);
      rows.push([
        entry.name,
        `${size.width}x${size.height}`,
        `${onGrid}/${entry.rules.length}`,
        `${withValue}/${mapped.length}`,
        `${withTyped}/${mapped.length}`,
        String(conflictCount),
        checks.length ? checks.join(", ") : "reads ok",
      ]);
      plans[entry.name] = {
        width: size.width,
        height: size.height,
        scales: entry.ocrScales,
        rules: {
          count: entry.rules.length,
          onGrid: onGrid,
          missing: entry.missing,
          step: entry.grid ? Math.round(entry.grid.step * 100) / 100 : null,
          centres: entry.rules.map((rule) => Math.round(rule.centre * 100) / 100),
        },
        fields: mapped.map((field) => ({
          row: field.row,
          code: field.code,
          name: field.name,
          key: field.key,
          target: field.target,
          label: field.label,
          value: field.value,
          typed: field.typed,
          state: field.state,
          conflict: field.conflict || "",
          note: field.note || "",
        })),
        skipped: {
          row: merged[1].row,
          code: merged[1].code,
          name: merged[1].name,
          value: merged[1].value,
        },
        cells: {
          1: merged[1].raw,
          2: merged[2].raw,
          3: merged[3].raw,
          4: merged[4].raw,
        },
      };
      console.log(
        `  [${Date.now() - entry.startedFile} ms] ${entry.name}: ${withValue}/${mapped.length} read, ` +
          `${withTyped}/${mapped.length} typed` +
          (conflictCount ? `, ${conflictCount} conflict` : "") +
          (empty.length ? `, none for ${empty.join(" ")}` : "") +
          (conflicts.length ? `, conflict ${conflicts.join(" ")}` : "")
      );
    }
  }

  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  const columns = ["file", "input", "rules", "read", "typed", "conflict", "checks"];
  const widths = [50, 9, 6, 6, 6, 8, 12];
  const out = table(columns, rows, widths);
  const mappedSpecs = [
    { ...ROW_SPECS[2], label: `${ROW_SPECS[2].code} ${ROW_SPECS[2].name}` },
    { ...ROW_SPECS[3], label: `${ROW_SPECS[3].code} ${ROW_SPECS[3].name}` },
    { ...ROW_SPECS[4], label: `${ROW_SPECS[4].code} ${ROW_SPECS[4].name}` },
    { ...COMBINED_NAME, label: `${COMBINED_NAME.code} ${COMBINED_NAME.name}` },
  ];
  const fieldRows = mappedSpecs.map((field) => [
    field.label,
    field.target,
    field.key || "-",
    `${tally.get(field.label) || 0}/${names.length}`,
    `${tallyTyped.get(field.label) || 0}/${names.length}`,
    `${tallyConflict.get(field.label) || 0}/${names.length}`,
  ]);
  const fieldTable = table(
    ["printed label", "Bulgarian input", "form key", "read", "typed", "conflict"],
    fieldRows,
    [32, 15, 12, 6, 6, 8]
  );
  const lines = [
    `# The right panel's first four rows (${names.length} picture(s), ${seconds} s) - ${options}`,
    "",
    "The right (owner) panel's first four rows are closed by four rules printed in a fixed",
    "pattern: rows 1-3 the same height and the address row twice as tall (r1, r1 + s,",
    "r1 + 2s, r1 + 4s; tools/scanrows.cjs). Every OCR word is put into the row its rectangle",
    "falls in and each mapped row is read as its value (the printed label in the row's top",
    "left is dropped).",
    "",
    "| Row | Printed label | Mapped to | Form key |",
    "| --- | --- | --- | --- |",
    "| 1 | `(Y.4) T.C. KİMLİK NO / VERGİ NO` | *skipped* | - |",
    "| 2 | `(C.1.1) SOYADI / TİCARİ UNVANI` | Family name (part of Име) | - |",
    "| 3 | `(C.1.2) ADI` | First name (part of Име) | - |",
    "| 4 | `(C.1.3) ADRESİ` | Адрес | `OwnerAddress` |",
    "| 3 + 2 | `(C.1.2) ADI` + `(C.1.1) SOYADI` | Име (first name, then family name) | `OwnerName` |",
    "",
    "With two passes (the default) the panel is read twice - its own bytes and the upscaled",
    "grayscale/levels copy - and merged per row: the same typed value from both passes is",
    "typed; a typed value only one pass found is taken from it; two different typed values are a",
    "`conflict` - nothing is typed and both readings are kept for the worker. The Име is only",
    "typed when both names were read; a part the passes disagree on makes the whole name a",
    "conflict, a missing part leaves it to the worker (the text file says which name is missing).",
    "",
    "`rules` is the grid rules found on the pattern; `read` how many of the 4 mapped fields",
    "(row 2, row 3, row 4 and the combined Име) got an OCR value; `typed` how many have a",
    "value for the form; `conflict` the fields the two passes disagree on. Each picture's own",
    "text file (`<name>.txt`) carries the OCR value, the typed value and what OCR read in the",
    "first four rows.",
    "",
    "```",
    ...out,
    "```",
    "",
    "## How often each field got a value",
    "",
    "```",
    ...fieldTable,
    "```",
    "",
    "Not read (skipped on purpose):",
    "",
    ...SKIPPED_ROWS.map((skipped) => `- row ${skipped.row}: ${skipped.what}`),
    "",
  ];
  fs.writeFileSync(path.join(outputDir, "report.md"), lines.join("\n"), "utf8");
  fs.writeFileSync(path.join(outputDir, "plans.json"), JSON.stringify(plans, null, 2), "utf8");

  console.log("\n" + out.join("\n"));
  console.log(`\n${names.length} picture(s) in ${seconds} s`);
  console.log(`  report: ${path.join(outputDir, "report.md")}`);
  const failed = rows.some((row) => {
    const flags = row[row.length - 1];
    return /cannot decode|rule NO|miss |OCR failed/.test(flags);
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
