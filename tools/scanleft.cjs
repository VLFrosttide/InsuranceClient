"use strict";
// Test tool: read the LEFT panel of the registration certificate - the vehicle
// panel - cell by cell, and write one text file per picture so the OCR can be
// eyeballed against the picture.
//
//   npx electron tools/scanleft.cjs <input folder> <output folder>
//
// Every picture in the input folder (the left panels tools/scantrim.cjs wrote)
// is read with the Windows OCR engine (src/scans.js recognizeFile - the same
// engine the app uses). The panel is a printed grid: 14 field rows closed by 13
// horizontal rules, and 11 of those rows are printed in two cells split by a
// vertical rule (tools/scanline.cjs finds the rules and dividers on the same
// pixels). The OCR words are placed into that grid by their rectangles - never
// by the engine's own reading order, which mixes the columns.
//
// What each cell is for is recorded in LEFT_PANEL_FIELDS below (and in
// docs/scan-fields.md): the certificate's code and name, and the Bulgarian
// input of the Bulins form it fills. Only the VALUE is read out of a cell: the
// printed label (the code and the name on the cell's top line) is matched
// against the label the cell is known to carry and dropped; what is left on
// the line (a long value can run on beside a short label) and the lines below
// it are the value. When OCR did not read the label at all, the whole cell is
// taken as the value - the reader does not guess.
//
// The output folder gets <name>.txt for every picture (the mapped fields and
// what OCR read in each of their cells), a report.md table and plans.json with
// the full numbers (grid, cells, values).
//
// Beyond the raw OCR value, every mapped cell is also given its *typed* value:
// the text that would be typed into the form. The cell's OCR text still carries
// scraps of the printed label ("11 20-07-2010" for the date) or an OCR slip
// outside the field's shape; the field's own shape (a date, a 17-char VIN, an
// integer, a plate) picks the value out of the cell text (`cleanValue` below).
// When nothing in the cell has the field's shape, nothing is typed - the worker
// fills it in. Fuel and purpose are also translated to the Bulgarian option
// where the table knows it.
//
// Options (the defaults are the improved read; the flags reproduce single
// passes and the experiments behind it):
//
//   --passes 1|2     two passes (default): the panel's own bytes and the
//                    prepared copy below, merged per field - agreement typed,
//                    a single-source value typed, a disagreement is a conflict
//   --scale N        upscale the prepared panel N times (default 5)
//   --gray/--no-gray grayscale + levels stretch (2 %..98 %) (default on)
//   --png            hand the engine PNG (lossless) instead of JPEG
//   --mode cells     crop each mapped cell and read it as its own picture
//   --cell-scale N   the upscale of a cell crop (cells mode, default 4)
//   --answers FILE   the employees' filled values (JSON) to learn from
//   --learned FILE   the learned table (default <output>/learned.json): read
//                    before the read, updated from the answers after it
//
// Plain pixels on { width, height, data } (BGRA, the byte order Electron's
// nativeImage.toBitmap()/createFromBitmap() use on Windows), so the reading
// can move into src/ once the results are approved. The rule/divider detection
// and its constants are the ones tools/scanline.cjs draws the grid with.
const fs = require("fs");
const path = require("path");
const { pathToFileURL } = require("url");
const { app, nativeImage } = require("electron");

const PICTURE_EXTENSIONS = new Set([".jpg", ".jpeg", ".png", ".bmp"]);
const ROOT = path.join(__dirname, "..");

// ---------------------------------------------------------------------------
// The grid (tools/scanline.cjs)
// ---------------------------------------------------------------------------
// Print is dark on warm white paper: a pixel under this luminance counts as ink.
const DARK_LUM = 175;

// A row is part of a printed rule when at least this share of its pixels is ink.
const DEFAULT_MIN_SHARE = 0.5;

// A rule is 1-4 px thick; a thicker dark run is a picture or a filled box.
const MAX_LINE_ROWS = 8;

// The left panel is a fixed grid of field rows, printed evenly: 14 rows, so 13
// rules, about 38 px apart on these panels.
const PANEL_ROWS = 14;
const LINE_TOL_SHARE = 0.12;
const LINE_TOL_MIN = 2;
const LATTICE_MIN_STEP = 12;
const LATTICE_MAX_STEP = 100;
const EDGE_INSET = 4;

// A line the strict test missed is looked for again in a narrow window round
// its expected position, at these lower limits (a rule that is broken or worn).
const RECOVER_SHARE = 0.35;
const RECOVER_RUN = 0.5;

// The panel's rows that are printed in two halves, split by a vertical rule:
// 1-based row numbers (row 1 is the header, rows 7 and 8 - MOTOR NO and SASE
// NO - run the full width, and so does the header).
const SPLIT_ROWS = [2, 3, 4, 5, 6, 9, 10, 11, 12, 13, 14];
const FULL_ROWS = new Set([1, 7, 8]);
const DIVIDER_WINDOW = [0.3, 0.7];
const DIVIDER_MIN_COVERAGE = 0.7;
const DIVIDER_MAX_WIDTH = 6;
const DIVIDER_INSET = 2;

// A rule is ONE band of ink across the row: the longest unbroken stretch (a
// break of up to RUN_GAP px bridged) must reach this share of the width.
const RULE_MIN_RUN = 0.7;
const RUN_GAP = 2;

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

/** The rows whose ink looks like a rule: a run at least minShare dark whose longest stretch reaches minRun of the width. */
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
    const row = { y0: y, y1: end, thickness: thickness, centre: (y + end + 1) / 2, share: peak, run: band };
    if (thickness > MAX_LINE_ROWS) rejected.push({ ...row, reason: "block" });
    else if (band < minRun) rejected.push({ ...row, reason: "no-band" });
    else candidates.push(row);
    y = end + 1;
  }
  return { candidates: candidates, rejected: rejected, shares: shares, runs: runs };
}

/** The even grid of rules the panel's rows are printed on. */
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

/** The horizontal rules of a page, top to bottom, each taken from the row grid. */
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

/** The vertical rule that splits one row in two (tools/scanline.cjs): the column band near the middle whose ink spans the row's height. */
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

/** The dividers of the panel's split rows. */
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

// ---------------------------------------------------------------------------
// What each cell of the left panel is for (docs/scan-fields.md)
// ---------------------------------------------------------------------------
// The panel's 14 rows; only the cells below are read, the rest are ignored
// (the header, the second half of some rows, the weights, model year, ...).
// `code` and `name` are the printed label - the top line of the cell - used to
// drop the label from the OCR text; `key` is the Bulins form's own key (see
// src/bulinsFields.js FILL_TARGETS; "Power" is not in that table yet) and
// `target` the Bulgarian input label the value is typed into.
const LEFT_PANEL_FIELDS = [
  {
    row: 2,
    cell: "left",
    code: "(A)",
    name: "PLAKA",
    key: "CarNumber",
    target: "Регистрационен номер (ДКН)",
  },
  {
    row: 2,
    cell: "right",
    code: "(B)",
    name: "İLK TESCİL TARİHİ",
    key: "RegistrationDate",
    target: "Дата на първоначална регистрация",
  },
  {
    row: 3,
    cell: "left",
    code: "(Y.2)",
    name: "TESCİL SIRA NO",
    key: "RegistrationNumber",
    target: "Номер на свидетелство за регистрация на МПС",
  },
  {
    row: 4,
    cell: "left",
    code: "(D.1)",
    name: "MARKASI",
    key: "Make",
    target: "Марка",
  },
  {
    row: 4,
    cell: "right",
    code: "(D.2)",
    name: "TİPİ",
    key: "Model",
    target: "Модел",
  },
  {
    row: 5,
    cell: "left",
    code: "(D.3)",
    name: "TİCARİ ADI",
    key: "Model",
    alt: "Coupe",
    target: "Модел (когато (D.2) е твърде кратък) / Купе",
    note: "Second source of the model (the certificate's full trade name) and the body type (Coupe)",
  },
  {
    row: 6,
    cell: "left",
    code: "(D.5)",
    name: "CİNSİ",
    key: "VehicleKind",
    target: "Вид МПС",
  },
  {
    row: 6,
    cell: "right",
    code: "(R)",
    name: "RENGİ",
    key: "Colour",
    target: "Цвят",
  },
  {
    row: 7,
    cell: "full",
    code: "(P.5)",
    name: "MOTOR NO",
    key: "EngineNumber",
    target: "Номер на двигател",
  },
  {
    row: 8,
    cell: "full",
    code: "(E)",
    name: "ŞASE NO",
    key: "Vin",
    target: "Рама",
  },
  {
    row: 11,
    cell: "left",
    code: "(S.1)",
    name: "KOLTUK SAYISI (Sür.Dahil)",
    key: "Seats",
    target: "Брой места",
    note: "A number",
  },
  {
    row: 12,
    cell: "left",
    code: "(P.1)",
    name: "SİLİNDİR HACMİ",
    key: "EngineCapacity",
    target: "Обем на двигателя",
    note: "A number",
  },
  {
    row: 12,
    cell: "right",
    code: "(P.2)",
    name: "MOTOR GÜCÜ",
    key: "Power",
    target: "Мощност KW",
    note: "A number",
  },
  {
    row: 13,
    cell: "left",
    code: "(P.3)",
    name: "YAKIT CİNSİ",
    key: "Fuel",
    target: "Гориво",
  },
  {
    row: 14,
    cell: "left",
    code: "(Y.3)",
    name: "KULLANIM AMACI",
    key: "Purpose",
    target: "Предназначение",
    note: "Turkish value translated to the Bulgarian option (YOLCU NAKLİ - HUSUSİ -> Лични нужди)",
  },
];

// The rows and cells that are NOT read, for the report and the record.
const IGNORED_CELLS = [
  { row: 1, cell: "full", what: "(Y.1) VERİLDİĞİ İL/İLÇE - the notary office (header)" },
  { row: 3, cell: "right", what: "(I) TESCİL TARİHİ" },
  { row: 5, cell: "right", what: "(D.4) MODEL YILI / (J) ARAÇ SINIFI" },
  { row: 9, cell: "full", what: "(G.1) NET AĞIRLIĞI / (E.1) AZAMİ YÜKLÜ AĞIRLIĞI" },
  { row: 10, cell: "full", what: "(K) KATAR AĞIRLIĞI / (G.2) RÖMORK AZAMİ YÜKLÜ AĞIRLIĞI" },
  { row: 11, cell: "right", what: "(S.2) AYAKTA YOLCU SAYISI" },
  { row: 13, cell: "right", what: "(Q) GÜÇ AĞIRLIK ORANI" },
  { row: 14, cell: "right", what: "(K) TİP ONAY NO" },
];

// ---------------------------------------------------------------------------
// What is typed: the OCR text cleaned to the field's own shape
// ---------------------------------------------------------------------------
// The OCR text of a cell is messy on purpose - it is what the engine read. The
// value that would be typed into the form is picked out of it by the shape the
// field prints: a date for (B), a long number for (Y.2), a 17-character VIN for
// (E), an integer for (S.1), (P.1) and (P.2), a plate for (A). A cell where
// nothing has the shape is left for the worker.
//
// Turkish letters are folded to ASCII first (the same table as the label
// matching) so "ŞASE" reads "SASE" and "İ" reads "I".

function foldText(text) {
  return String(text || "")
    .replace(/\u0307/g, "")
    .replace(/[A-Za-zİIıŞşĞğÜüÖöÇç]/g, (ch) => FOLD[ch] || ch)
    .toUpperCase();
}

const pad2 = (value) => String(value).padStart(2, "0");

// (A) PLAKA - the plate: groups of letters and digits joined ("34 RC 8266" ->
// "34RC8266", "16.JEY54" -> "16JEY54"). Turkish plates are two digits, 1-3
// letters and 2-5 digits; a leading I read for the province's 1 ("I6 CHS 25")
// is tried as 1 too. Anything with both a letter and a digit that is 6-9
// characters long is kept when nothing has the Turkish shape.
const PLATE_SHAPE = /^(?=.*[A-Z])(?=.*\d)[A-Z0-9]{6,9}$/;
const PLATE_TURKISH = /^\d{2}[A-Z]{1,3}\d{2,5}$/;

function cleanPlate(text) {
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
// The first date in the cell whose day, month and year make sense wins;
// it is written dd-mm-yyyy. A two-digit year up to 35 is 20xx, above is 19xx.
function cleanDate(text) {
  const plain = foldText(text);
  for (const match of plain.matchAll(/(\d{1,2})\s*[.\-/]\s*(\d{1,2})\s*[.\-/]\s*(\d{2,4})/g)) {
    const day = Number(match[1]);
    const month = Number(match[2]);
    let year = Number(match[3]);
    if (match[3].length === 2) year += year <= 35 ? 2000 : 1900;
    if (day < 1 || month < 1 || month > 12 || year < 1950 || year > new Date().getFullYear() + 1 || day > new Date(Date.UTC(year, month, 0)).getUTCDate()) continue;
    return `${pad2(day)}-${pad2(month)}-${year}`;
  }
  return "";
}

// (Y.2) TESCİL SIRA NO - the registration certificate's number: one long run of
// digits (10-20 of them), printed with or without spaces around the label.
function cleanSerial(text) {
  const digits = foldText(text).replace(/\D/g, "");
  return digits.length >= 10 && digits.length <= 20 ? digits : "";
}

// (E) ŞASE NO - the VIN: 17 characters, letters and digits, with O read as 0
// and I/Q read as 1 (a VIN never prints I, O or Q). It is printed as one token
// or in groups; the one 17-character run that is a VIN wins. A VIN always
// carries at least one letter - a run of digits is the certificate serial
// ((Y.2) TESCİL SIRA NO, 10-20 digits), never the chassis number.
const VIN_SHAPE = /^[A-HJ-NPR-Z0-9]{17}$/;
const vinFix = (text) => text.replace(/O/g, "0").replace(/[IQ]/g, "1");
const isVin = (text) => VIN_SHAPE.test(text) && /[A-Z]/.test(text);

function cleanVin(text) {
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

// (S.1) KOLTUK SAYISI - the number of seats: the last one- or two-digit token
// ("(S.1) 5" has the 1 of its own code in front; the value is the 5).
function cleanSeats(text) {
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
function cleanCapacity(text) {
  let found = "";
  for (const token of foldText(text).split(/[^A-Z0-9]+/).filter(Boolean)) {
    if (/^\d{3,5}$/.test(token)) {
      const cc = Number(token);
      if (cc >= 300 && cc <= 8000) found = String(cc);
    }
  }
  return found;
}

// (P.2) MOTOR GÜCÜ - the power in kW: a 2-3 digit number (30-500); the "kW",
// "k." trailing the value and a date's digits are not part of it.
function cleanPower(text) {
  const plain = foldText(text).replace(/\d{1,2}\s*[.\-/]\s*\d{1,2}\s*[.\-/]\s*\d{2,4}/g, " ");
  for (const match of plain.matchAll(/(?<!\d)(\d{2,3})(?!\d)/g)) {
    const kw = Number(match[1]);
    if (kw >= 30 && kw <= 500) return String(kw);
  }
  return "";
}

// (P.3) YAKIT CİNSİ - the fuel: the cell may start with a scrap of its label
// ("C N BENZİNLİ"); the value starts at the first fuel word.
const FUEL_WORDS = /\b(?:D[I1]?ZEL|BENZINL[I1]?|BENZIN|LPG|ELEKTRIK|HIBRIT)\b/;

function cleanFuel(text) {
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
// and ends at HUSUSİ (the scrap after it is OCR noise from the border). The
// Turkish value is translated to the Bulgarian option where it is known.
const PURPOSE_WORDS = /\b(?:YOLCU|Y[UÜ]K|SAKAT|NAKL[I1]?|HUSUS[I1]?|TICARI|RESMI)\b/;

function cleanPurpose(text) {
  const plain = foldText(text);
  const match = plain.match(PURPOSE_WORDS);
  if (!match) return "";
  let rest = plain.slice(match.index).replace(/\s+/g, " ");
  const hususi = rest.match(/\bHUSUS[I1]?\b/);
  if (hususi) rest = rest.slice(0, hususi.index + hususi[0].length);
  return rest.replace(/[^A-Z0-9]+$/g, "").trim();
}

// The Bulgarian options the Purpose and Fuel values are typed into. The
// Bulgarian portal's own option texts are not all known yet; only the ones the
// app already uses are translated, the rest stays Turkish for the worker.
const PURPOSE_BG = [[/^YOLCU\s+NAKL[I1]?\s*-?\s*HUSUS[I1]?$/, "Лични нужди"]];
const FUEL_BG = [
  [/^D[I1]?ZEL$/, "Дизел"],
  [/^BENZ[I1]?NL[I1]?$/, "Бензин"],
];

function translate(table, turkish) {
  for (const [pattern, bulgarian] of table) {
    if (pattern.test(turkish)) return bulgarian;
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
};

// Free text ((D.1), (D.2), (D.3), (D.5), (R), (P.5)): typed as read, but with
// the scraps of its own printed label trimmed off the ends - a leading token
// carrying a bracket or an apostrophe ("(1)-9", "'D.2)TP"), a leading token
// that is a word (or the cut tail) of the label ("MARKASI" read "KASI", "TİPİ"
// read "Ti"), and a trailing token of the same junk ("PEUGEOT•I?'•").
const FREE_TEXT_CODES = new Set(["(D.1)", "(D.2)", "(D.3)", "(D.5)", "(R)", "(P.5)"]);

function cleanFreeText(text, label) {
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

// A cell read: the raw OCR text (`value`) and what would be typed (`typed`).
// A shaped field with nothing of its shape in the cell types nothing; a
// free-text field is typed as read, trimmed of its label's scraps; the
// translation table (Fuel, Purpose) translates where it knows the option.
function cleanValue(code, raw, label) {
  if (!raw) return "";
  const cleaner = CLEANERS[code];
  if (cleaner) return cleaner(raw) || "";
  if (FREE_TEXT_CODES.has(code)) return cleanFreeText(raw, label);
  return raw;
}


// ---------------------------------------------------------------------------
// Reading a panel: OCR words -> grid cells -> the value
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
// page too large for the engine is scaled down to the limit. The picture is
// upscaled by the caller first (the experiments below), so the scale from the
// panel's pixels to the word rectangles is factor * engineScale(...).
function engineScale(width, height) {
  const long = Math.max(width, height);
  let scale = long < READ_LONG ? READ_SCALE : 1;
  if (long * scale > MAX_IMAGE_DIMENSION) scale = MAX_IMAGE_DIMENSION / long;
  return scale;
}

// Grayscale with the panel's levels stretched: the paper is warm white and a
// faded value sits just under it, so 2 %..98 % of the luminance is mapped onto
// 0..255 before the engine sees the picture.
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

// Copies the box { x0, y0, x1, y1 } (x1/y1 exclusive) out of the picture.
function cropPicture(image, box) {
  const { width: W, data } = image;
  const width = box.x1 - box.x0;
  const height = box.y1 - box.y0;
  const out = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    const from = ((box.y0 + y) * W + box.x0) * 4;
    out.set(data.subarray(from, from + width * 4), y * width * 4);
  }
  return { width: width, height: height, data: out };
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

// The box of one mapped cell on the panel: the row between its two rules, the
// side of the row's divider (null when a split row has no divider). A pixel
// inside a printed rule is left out of the crop.
function cellBoxFor(edges, dividers, row, cell, width, height) {
  const top = row <= 1 ? 0 : Math.ceil(edges[row - 1]) + 1;
  const bottom = row >= PANEL_ROWS ? height : Math.floor(edges[row]) - 1;
  if (bottom - top < 6) return null;
  if (FULL_ROWS.has(row)) return cell === "full" ? { x0: 0, y0: top, x1: width, y1: bottom } : null;
  const divider = dividers.find((item) => item.row === row && item.found);
  if (!divider) return null;
  if (cell === "left") {
    return { x0: 0, y0: top, x1: Math.max(6, Math.floor(divider.centre) - 1), y1: bottom };
  }
  if (cell === "right") {
    return { x0: Math.min(width - 6, Math.ceil(divider.centre) + 1), y0: top, x1: width, y1: bottom };
  }
  return null;
}

// Words on one printed line overlap each other by at least this share of the
// smaller word's height (the rule src/scans.js pageCells uses).
const ROW_OVERLAP = 0.5;

// How close a word must be to a word of the cell's printed label to count as
// the label: the same text once both are reduced to capitals and letters; a
// word OCR cut short ("TAR" for "TARİHİ", "Sil" for "SİLİNDİR" - the label
// starts it and it is 3+ letters long); or close enough by edit distance. OCR
// drops or swaps a letter ("MOIOR" for "MOTOR" is 0.80 of the word, "ciys" for
// "CİNSİ" 0.60), so a word of 3+ chars may miss a quarter of its letters; a
// 2-char code or word ("S1" for "(S.1)", "D5" for "(D.5)") may miss one letter
// (0.5); a 1-char code ("(A)", "(E)") has to be exact.
const NAME_MATCH = 0.6;
const SHORT_MATCH = 0.5;

// The top line of a cell is the printed label when at least this share of the
// label's letters was found on it (and never fewer than LABEL_MIN_LETTERS: a
// single stray word must not swallow a line of data).
const LABEL_MIN_SHARE = 0.25;
const LABEL_MIN_LETTERS = 3;

// A single garbled letter right after the last matching label word ("CİNSİ"
// read "C") is still the label; anything longer is the value printed on beside
// a short label ("(D.5) CİNSİ OTOMOBİL (AC" - the value starts on the label's
// own line, and the 2-char type "(D.2) TİPİ SD" reads its value "SO" there).
const LABEL_TAIL = 1;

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

function normText(text) {
  return String(text || "")
    .replace(/\u0307/g, "")
    .replace(/[A-Za-zİIıŞşĞğÜüÖöÇç]/g, (ch) => FOLD[ch] || ch)
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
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

function labelWordMatches(text, token) {
  if (!text || !token) return false;
  if (token.length <= 1) return text === token;
  const score = similarText(text, token);
  if (score >= (token.length === 2 ? SHORT_MATCH : NAME_MATCH)) return true;
  // OCR cut the label word short: "TAR" for "TARİHİ", "Sil" for "SİLİNDİR".
  return token.length >= 3 && text.length >= 3 && text.length < token.length && token.startsWith(text);
}

// Words of one cell -> the printed lines of the cell, top to bottom, each left
// to right. A word joins the line above it while its box overlaps that line by
// at least ROW_OVERLAP of the smaller height (a label line and the value line
// just under it overlap by a pixel or two and stay two lines).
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

// OCR words (in the doubled picture) -> the panel's cells, keyed "row|cell"
// ("2|left", "2|right", "7|full"). A word belongs to the row its centre falls
// in and to the side of the row's divider; a split row whose divider was not
// found gets "nodiv" and its mapped cells come back empty.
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

// One mapped field from the words of its cell: the raw OCR value, the value
// the field's shape picks out of it (`typed`) and its Bulgarian translation
// where a table knows it.
function readField(field, words) {
  const lines = cellLines(words);
  const raw = lines.map((line) => joinWords(line.words)).filter(Boolean);
  const printed = `${field.code} ${field.name}`;
  const split = splitCellValue(lines, printed);
  const typed = cleanValue(field.code, split.value, printed);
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
    note: field.note || "",
    label: split.label,
    value: split.value,
    typed: typed,
    translated: translated,
    state: typed ? "single" : "empty",
    conflict: "",
    raw: raw,
  };
}

// Two passes over one panel, merged per field: the same typed value from both
// is "agree"; a typed value from only one pass is taken from it ("plain" /
// "scaled"); two different typed values are a "conflict" - nothing is typed
// and both readings are kept for the worker; no typed value is "empty".
function mergeReads(plain, scaled) {
  const fields = plain.fields.map((first, i) => {
    const second = scaled.fields[i];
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
    const translator = TRANSLATORS[first.code];
    const translated = translator && typed ? translate(translator, typed) : "";
    const value = first.value || second.value;
    return {
      ...first,
      value: value,
      typed: typed,
      translated: translated,
      state: state,
      conflict: conflict,
      raw: first.raw && first.raw.length ? first.raw : second.raw,
    };
  });
  return { fields: fields, cells: plain.cells };
}

// ---------------------------------------------------------------------------
// One panel read: the grid, the OCR words in its cells, and the mapped fields.
function readPanel(image, dividers, cells) {
  const fields = LEFT_PANEL_FIELDS.map((field) =>
    readField(field, cells.get(`${field.row}|${field.cell}`) || [])
  );
  const all = {};
  for (const [key, words] of cells) {
    all[key] = cellLines(words)
      .map((line) => joinWords(line.words))
      .filter(Boolean);
  }
  return { fields: fields, cells: all };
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
// ("?? plain | scaled"), a value only one pass found carries its tag, and an
// answer the learned table supplied is marked "(learned)".
function typedDisplay(field) {
  if (field.state === "conflict") return `?? ${field.conflict}`;
  if (!field.typed) return field.learned ? `${field.learned} (learned)` : "(not filled)";
  const value =
    field.translated && field.translated !== field.typed
      ? `${field.typed} => ${field.translated}`
      : field.typed;
  const tags = [];
  if (field.state === "plain") tags.push("plain");
  if (field.state === "scaled") tags.push("scaled");
  if (field.learned) tags.push("learned");
  return tags.length ? `${value} (${tags.join(", ")})` : value;
}

// One picture's text file: every mapped cell in reading order, its printed
// label, the Bulgarian input it fills, the OCR value and the value that would
// be typed (the field's own shape picks it out of the OCR text), followed by
// the raw OCR lines of the same cell so the reading can be checked at a glance.
function panelText(name, size, grid, read) {
  const lines = [];
  lines.push(
    `${name}  ${size.width}x${size.height}  ` +
      `rules ${grid.rulesOnGrid}/${grid.rulesTotal}  dividers ${grid.dividers}/${grid.dividersTotal}`
  );
  lines.push("");
  lines.push("fields (cell -> printed label -> Bulgarian input : OCR value -> typed value)");
  lines.push("  (plain)/(scaled): only that pass found the value; ?? a | b: the passes disagree");
  lines.push("  (learned): the value comes from an employee's earlier answer (learned.json)");
  for (const field of read.fields) {
    const cell = `${padStart(field.row, 2)} ${pad(field.cell, 5)}`;
    const printed = `${field.code} ${field.name}`;
    lines.push(
      `  ${cell} ${pad(printed, 34)} -> ${pad(field.target, 44)} : ${field.value || "(no value)"} -> ${typedDisplay(field)}`
    );
  }
  lines.push("");
  lines.push("cells (what OCR read in each mapped cell - label line and value together)");
  for (const field of read.fields) {
    const cell = `${padStart(field.row, 2)} ${pad(field.cell, 5)}`;
    lines.push(`  ${cell} ${field.raw.join(" / ") || "(nothing read)"}`);
  }
  return lines.join("\n") + "\n";
}

// The command line: the two folders and the options (see the top of the
// file). The defaults are the improved read: two passes over each panel (the
// panel's own bytes and an upscaled grayscale/levels copy), merged per field.
function parseArgs(argv) {
  const args = {
    input: "",
    output: "",
    passes: 2,
    scale: 5,
    gray: true,
    png: false,
    mode: "panel",
    cellScale: 4,
    answers: "",
    learned: "",
  };
  const rest = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--gray") args.gray = true;
    else if (arg === "--no-gray") args.gray = false;
    else if (arg === "--png") args.png = true;
    else if (arg === "--answers" || arg === "--learned") {
      const value = argv[i + 1];
      i += 1;
      if (arg === "--answers") args.answers = value || "";
      else args.learned = value || "";
    } else if (arg === "--scale" || arg === "--cell-scale" || arg === "--mode" || arg === "--passes") {
      const value = argv[i + 1];
      i += 1;
      if (arg === "--scale") args.scale = Math.max(1, Math.round(Number(value) || 1));
      else if (arg === "--cell-scale") args.cellScale = Math.max(1, Math.round(Number(value) || 4));
      else if (arg === "--passes") args.passes = Math.min(2, Math.max(1, Math.round(Number(value) || 1)));
      else if (arg === "--mode") args.mode = value === "cells" ? "cells" : "panel";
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
      "Usage: npx electron tools/scanleft.cjs <left panels folder> <output folder>" +
        " [--passes 1|2] [--scale N] [--gray|--no-gray] [--png] [--mode cells]" +
        " [--cell-scale N] [--answers FILE] [--learned FILE]"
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

  const rows = [];
  const plans = {};
  const reads = {};
  const tally = new Map();
  const tallyTyped = new Map();
  const tallyConflict = new Map();
  const tallyLearned = new Map();
  for (const field of LEFT_PANEL_FIELDS) {
    tally.set(`${field.code} ${field.name}`, 0);
    tallyTyped.set(`${field.code} ${field.name}`, 0);
    tallyConflict.set(`${field.code} ${field.name}`, 0);
    tallyLearned.set(`${field.code} ${field.name}`, 0);
  }
  // The learned table: what earlier employees' answers taught (loaded before
  // the read so every field can use it; rewritten after learning).
  const learnedFile = args.learned
    ? path.resolve(args.learned)
    : path.join(outputDir, "learned.json");
  const { loadLearned, learnFromAnswers, translatePanel, saveLearned } = await import(
    pathToFileURL(path.join(ROOT, "src", "scanPanels.js")).href
  );
  const learnedTable = loadLearned(learnedFile);
  const started = Date.now();
  // The improved read is two passes over the panel: its own bytes ("plain")
  // and the prepared, upscaled copy ("scaled"), merged per field.
  const passes = args.mode === "cells" ? 1 : args.passes;
  const shade = args.gray ? "gray" : "colour";
  const options =
    args.mode === "cells"
      ? `cells, cell-scale ${args.cellScale}, ${shade}${args.png ? ", png" : ""}`
      : passes === 2
        ? `two passes: plain + scale ${args.scale} ${shade}${args.png ? ", png" : ""}`
        : `one pass: scale ${args.scale} ${shade}${args.png ? ", png" : ""}`;
  // Several panels go to the engine in one child process: one page per picture.
  const BATCH = 6;

  for (let from = 0; from < names.length; from += BATCH) {
    const batch = names.slice(from, from + BATCH).map((name) => {
      const file = path.join(inputDir, name);
      const startedFile = Date.now();
      const picture = nativeImage.createFromPath(file);
      if (picture.isEmpty()) return { name, file, startedFile, error: "cannot decode" };
      const size = picture.getSize();
      const pictureImage = { width: size.width, height: size.height, data: picture.toBitmap() };
      const { rules, grid, missing } = findRules(pictureImage, { rows: PANEL_ROWS });
      const dividers = rules.length > 0 ? findDividers(pictureImage, rules) : [];
      const edges = [0, ...rules.map((rule) => rule.centre), size.height];
      return {
        name,
        file,
        startedFile,
        size,
        image: pictureImage,
        rules,
        grid,
        missing,
        dividers,
        edges,
      };
    });
    const readable = batch.filter((entry) => !entry.error && entry.rules.length > 0);

    if (args.mode === "cells") {
      // Each mapped cell is its own picture: crop the cell, prepare and scale
      // the crop, read all of a panel's cells in one child process.
      for (const entry of readable) {
        try {
          const images = [];
          const order = [];
          for (let i = 0; i < LEFT_PANEL_FIELDS.length; i += 1) {
            const field = LEFT_PANEL_FIELDS[i];
            const box = cellBoxFor(
              entry.edges,
              entry.dividers,
              field.row,
              field.cell,
              entry.size.width,
              entry.size.height
            );
            if (!box) continue;
            const crop = cropPicture(entry.image, box);
            images.push(prepareBytes(crop, args.cellScale, args.gray, args.png));
            order.push(i);
          }
          if (images.length === 0) continue;
          const pages = await recognizeFile(entry.file, {
            images,
            sections: order.map((i) => LEFT_PANEL_FIELDS[i].code),
          });
          const cellWords = LEFT_PANEL_FIELDS.map(() => []);
          order.forEach((fieldIndex, k) => {
            cellWords[fieldIndex] = pageWords(pages[k]);
          });
          entry.cellWords = cellWords;
        } catch (err) {
          entry.error = `OCR failed: ${String((err && err.message) || err)}`;
        }
      }
    } else if (readable.length > 0) {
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
      let read;
      let scales = [];
      if (args.mode === "cells") {
        const fields = LEFT_PANEL_FIELDS.map((field, i) =>
          readField(field, (entry.cellWords && entry.cellWords[i]) || [])
        );
        const cells = {};
        for (const field of fields) cells[`${field.row}|${field.cell}`] = field.raw;
        read = { fields: fields, cells: cells };
      } else {
        scales = entry.ocrScales;
        const parts = [];
        for (let p = 0; p < passes; p += 1) {
          const cells = cellOfWords(
            pageWords(entry.pages[p]),
            entry.edges,
            entry.dividers,
            entry.ocrScales[p]
          );
          parts.push(readPanel(entry.image, entry.dividers, cells));
        }
        read = parts.length === 2 ? mergeReads(parts[0], parts[1]) : parts[0];
      }
      // What the learned table knows about these cells (a learned answer on an
      // option field is its translation; never a free-text correction).
      read = {
        fields: translatePanel(read.fields, learnedTable),
        cells: read.cells,
      };
      reads[entry.name] = read;
      const onGrid = entry.rules.filter((rule) => rule.found === "rule").length;
      const splitOk = entry.dividers.filter((divider) => divider.found).length;
      const grid = {
        rules: entry.rules.length,
        rulesOnGrid: onGrid,
        rulesTotal: PANEL_ROWS - 1,
        dividers: splitOk,
        dividersTotal: SPLIT_ROWS.length,
      };
      fs.writeFileSync(
        path.join(outputDir, `${stem}.txt`),
        panelText(entry.name, size, grid, read),
        "utf8"
      );

      const withValue = read.fields.filter((field) => field.value).length;
      // What the form gets: a value field's typed value, or a dropdown's
      // option (the translation / the learned answer).
      const filled = (field) => field.translated || field.typed;
      const withTyped = read.fields.filter(filled).length;
      const conflictCount = read.fields.filter((field) => field.state === "conflict").length;
      const empty = read.fields
        .filter((field) => !filled(field) && field.state !== "conflict")
        .map((field) => field.code);
      const conflicts = read.fields
        .filter((field) => field.state === "conflict")
        .map((field) => field.code);
      for (const field of read.fields) {
        const key = `${field.code} ${field.name}`;
        if (field.value) tally.set(key, (tally.get(key) || 0) + 1);
        if (field.translated || field.typed) tallyTyped.set(key, (tallyTyped.get(key) || 0) + 1);
        if (field.state === "conflict") tallyConflict.set(key, (tallyConflict.get(key) || 0) + 1);
        if (field.learned) tallyLearned.set(key, (tallyLearned.get(key) || 0) + 1);
      }
      const checks = [];
      if (entry.rules.length === 0) checks.push("rule NO");
      if (entry.missing > 0) checks.push(`miss ${entry.missing}`);
      if (splitOk < SPLIT_ROWS.length) checks.push(`div NO ${SPLIT_ROWS.length - splitOk}`);
      rows.push([
        entry.name,
        `${size.width}x${size.height}`,
        `${onGrid}/${entry.rules.length}`,
        `${splitOk}/${SPLIT_ROWS.length}`,
        `${withValue}/${read.fields.length}`,
        `${withTyped}/${read.fields.length}`,
        String(conflictCount),
        checks.length ? checks.join(", ") : "reads ok",
      ]);
      plans[entry.name] = {
        width: size.width,
        height: size.height,
        scales: scales,
        rules: {
          count: entry.rules.length,
          onGrid: onGrid,
          missing: entry.missing,
          step: entry.grid ? Math.round(entry.grid.step * 100) / 100 : null,
          centres: entry.rules.map((rule) => Math.round(rule.centre * 100) / 100),
        },
        dividers: entry.dividers.map((divider) => ({
          row: divider.row,
          found: divider.found,
          centre: divider.found ? Math.round(divider.centre * 100) / 100 : null,
        })),
        fields: read.fields.map((field) => ({
          row: field.row,
          cell: field.cell,
          code: field.code,
          name: field.name,
          key: field.key,
          target: field.target,
          label: field.label,
          value: field.value,
          typed: field.typed,
          translated: field.translated,
          filled: field.translated || field.typed,
          state: field.state,
          conflict: field.conflict || "",
          learned: field.learned || "",
        })),
        cells: read.cells,
      };
      console.log(
        `  [${Date.now() - entry.startedFile} ms] ${entry.name}: ${withValue}/${read.fields.length} read, ` +
          `${withTyped}/${read.fields.length} typed` +
          (conflictCount ? `, ${conflictCount} conflict` : "") +
          (empty.length ? `, none for ${empty.join(" ")}` : "") +
          (conflicts.length ? `, conflict ${conflicts.join(" ")}` : "")
      );
    }
  }

  // The employees' answers, when given, teach the learned table: each answer
  // is keyed by the OCR text of its cell and saved for the next read.
  let learnedSummary = null;
  if (args.answers) {
    const answersFile = path.resolve(args.answers);
    let answers = {};
    try {
      answers = JSON.parse(fs.readFileSync(answersFile, "utf8"));
    } catch (err) {
      console.error(`answers file not read: ${answersFile}: ${String((err && err.message) || err)}`);
    }
    learnedSummary = learnFromAnswers(answers, reads, learnedTable);
    saveLearned(learnedFile, learnedTable);
  }

  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  const columns = ["file", "input", "rules", "div", "read", "typed", "conflict", "checks"];
  const widths = [48, 9, 6, 6, 6, 6, 8, 14];
  const out = table(columns, rows, widths);
  const fieldRows = [];
  for (const field of LEFT_PANEL_FIELDS) {
    const printed = `${field.code} ${field.name}`;
    fieldRows.push([
      printed,
      field.target,
      field.key + (field.alt ? ` / ${field.alt}` : ""),
      `${tally.get(printed) || 0}/${names.length}`,
      `${tallyTyped.get(printed) || 0}/${names.length}`,
      `${tallyConflict.get(printed) || 0}/${names.length}`,
      `${tallyLearned.get(printed) || 0}/${names.length}`,
    ]);
  }
  const fieldTable = table(
    ["printed label", "Bulgarian input", "form key", "read", "typed", "conflict", "learned"],
    fieldRows,
    [32, 44, 20, 7, 7, 8, 7]
  );
  const lines = [
    `# The left panel's fields (${names.length} picture(s), ${seconds} s) - ${options}`,
    "",
    "The left (vehicle) panel is the printed grid of 14 rows: 13 rules and, on 11 of the rows,",
    "a divider between two cells. Every OCR word is put into the cell its rectangle falls in",
    "and each mapped cell is read as its value (the printed label on the cell's top line is",
    "dropped).",
    "",
    "With two passes (the default) the panel is read twice - its own bytes and the upscaled",
    "grayscale/levels copy - and merged per field: the same typed value from both passes is",
    "typed; a typed value only one pass found is taken from it; two different typed values are a",
    "`conflict` - nothing is typed and both readings are kept for the worker.",
    "",
    "`rules` is the grid rules found on the grid; `div` the split rows with their divider;",
    "`read` how many of the 15 mapped cells got an OCR value; `typed` how many have a value",
    "for the form - the field's own shape (a date, a VIN, an integer, a plate) or, on a",
    "dropdown field (Цвят, Модел, Вид МПС, Предназначение, Гориво), a translated or learned",
    "option; `conflict` the fields the two passes disagree on; `learned` the cells an",
    "employee's earlier answer filled. Each picture's own text file (`<name>.txt`) carries the",
    "OCR value, the typed value and what OCR read in the cell.",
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
    ...(learnedSummary
      ? [
          "## Learned from the employees' answers",
          "",
          `- pictures answered: ${learnedSummary.pictures}, answers given: ${learnedSummary.answers}`,
          `- matched to an OCR cell: ${learnedSummary.matched} (agreed with the read: ${learnedSummary.agreed}, corrections: ${learnedSummary.corrected})`,
          `- no OCR text to key on: ${learnedSummary.noText}`,
          `- learned entries: ${learnedSummary.fresh} new, ${learnedSummary.updated} updated -> ${path.basename(learnedFile)}`,
          "",
          "Each answer is kept under its field and the OCR text of its cell; the next read applies",
          "it (an option field as the translation, any other as a correction of what OCR read).",
          "",
        ]
      : []),
    "Not read (ignored on purpose):",
    "",
    ...IGNORED_CELLS.map((ignored) => `- row ${ignored.row} ${ignored.cell}: ${ignored.what}`),
    "",
  ];
  fs.writeFileSync(path.join(outputDir, "report.md"), lines.join("\n"), "utf8");
  fs.writeFileSync(path.join(outputDir, "plans.json"), JSON.stringify(plans, null, 2), "utf8");

  console.log("\n" + out.join("\n"));
  console.log(`\n${names.length} picture(s) in ${seconds} s`);
  console.log(`  report: ${path.join(outputDir, "report.md")}`);
  const failed = rows.some((row) => {
    const flags = row[row.length - 1];
    return /cannot decode|rule NO|div NO|miss |OCR failed/.test(flags);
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









