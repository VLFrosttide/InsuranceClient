"use strict";

// Node test for the certificate panel reader (/src/scanPanels.js): the left
// panel's printed grid and the right panel's first four rows, found on
// synthetic pixels, with OCR word boxes placed into their cells.
//
// The panels are built in memory (no customer document is in the repository,
// see README).
//
// Run with:  node test/client/scanPanels.test.cjs   (or: npm test)

const fs = require("fs");
const os = require("os");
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
    console.log("  FAIL  " + name + "  -> " + ((err && err.stack) || err));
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

// A word box in the panel's own pixels.
function word(text, x, y, width = 40, height = 12) {
  return { text: text, x: x, y: y, width: width, height: height, top: y, bottom: y + height };
}

// A printed line: [text, width] pairs, laid left to right from `x`.
function line(parts, x, y) {
  const out = [];
  let cursor = x;
  for (const [text, width] of parts) {
    out.push(word(text, cursor, y, width));
    cursor += width + 4;
  }
  return out;
}

// The left panel: 14 rows (13 rules 38 px apart) and the divider on the 11
// split rows (at x 180-181). Returns the pixels and the row tops.
function leftPanelPixels() {
  const width = 380;
  const height = 540;
  const panel = makeCanvas(width, height);
  const ruleTops = [];
  for (let k = 1; k <= 13; k += 1) {
    const y = 38 * k;
    ruleTops.push(y);
    fillRect(panel, 0, y, width, y + 2, DARK);
  }
  const splitRows = [2, 3, 4, 5, 6, 9, 10, 11, 12, 13, 14];
  const centres = ruleTops.map((y) => y + 1);
  const bounds = [0, ...centres, height - 1];
  for (const row of splitRows) {
    fillRect(panel, 180, bounds[row - 1] + 1, 182, bounds[row] - 1, DARK);
  }
  const tops = [0, 0, ...centres];
  return { panel: panel, tops: tops };
}

// A word line for one cell of the left panel: the printed label on the cell's
// top line and the value below it.
function leftCell(tops, row, side, labelParts, valueParts) {
  const top = tops[row] + 3;
  const x = side === "right" ? 190 : 4;
  const words = line(labelParts, x, top);
  if (valueParts) words.push(...line(valueParts, x + 6, top + 15));
  return words;
}
// The words OCR read on the left panel (the labels and values of the mapped
// cells; the header row and the ignored cells are left out).
function leftPanelWords(tops) {
  const words = [];
  words.push(...leftCell(tops, 2, "left", [["(A)", 18], ["PLAKA", 44]], [["35", 18], ["GD", 18], ["3795", 34]]));
  words.push(...leftCell(tops, 2, "right", [["(B)", 18], ["İLK", 22], ["TESCİL", 44], ["TARİHİ", 40]], [["20-04-2016", 80]]));
  words.push(...leftCell(tops, 3, "left", [["(Y.2)", 28], ["TESCİL", 44], ["SIRA", 30], ["NO", 18]], [["201006071536465691", 140]]));
  words.push(...leftCell(tops, 4, "left", [["(D.1)", 28], ["MARKASI", 54]], [["OPEL", 36]]));
  words.push(...leftCell(tops, 4, "right", [["(D.2)", 28], ["TİPİ", 26]], null));
  words.push(...leftCell(tops, 5, "left", [["(D.3)", 28], ["TİCARİ", 44], ["ADI", 24]], [["KANGOO", 60]]));
  words.push(...leftCell(tops, 6, "left", [["(D.5)", 28], ["CİNSİ", 34]], [["OTOMOBİL", 64], ["(AF", 24]]));
  words.push(...leftCell(tops, 6, "right", [["(R)", 20], ["RENGİ", 34]], [["BEYAZ", 40]]));
  words.push(...leftCell(tops, 7, "full", [["(P.5)", 28], ["MOTOR", 40], ["NO", 18]], [["BBV524557", 70]]));
  words.push(...leftCell(tops, 8, "full", [["(E)", 18], ["ŞASE", 34], ["NO", 18]], [["VFIKW98C5S4872176", 130]]));
  words.push(...leftCell(tops, 11, "left", [["(S.1)", 26], ["KOLTUK", 44], ["SAYISI", 38]], [["5", 10]]));
  words.push(...leftCell(tops, 12, "left", [["(P.1)", 28], ["SİLİNDİR", 48], ["HACMİ", 36]], [["1461", 32]]));
  words.push(...leftCell(tops, 12, "right", [["(P.2)", 28], ["MOTOR", 40], ["GÜCÜ", 32]], [["66", 16]]));
  words.push(...leftCell(tops, 13, "left", [["(P.3)", 28], ["YAKIT", 34], ["CİNSİ", 34]], [["DİZEL", 36]]));
  words.push(
    ...leftCell(
      tops,
      14,
      "left",
      [["(Y.3)", 28], ["KULLANIM", 56], ["AMACI", 40]],
      [["YOLCU", 38], ["NAKLİ", 36], ["-", 8], ["HUSUSİ", 44]]
    )
  );
  return words;
}

// The right panel: four rules at r1, r1+s, r1+2s, r1+4s (38 px step at this
// height).
function rightPanelPixels() {
  const width = 380;
  const height = 540;
  const panel = makeCanvas(width, height);
  for (const y of [100, 140, 180, 260]) fillRect(panel, 0, y, width, y + 2, DARK);
  return { panel: panel, edges: [0, 101, 141, 181, 261] };
}

function rightPanelWords(withFirstName = true) {
  const words = [];
  // Row 1 (identity no.) - read but skipped.
  words.push(...line([["(Y.4)", 28], ["T.C.", 24], ["KİMLİK", 38], ["NO", 18]], 4, 60));
  words.push(...line([["33886360388", 70]], 140, 78));
  // Row 2: family name.
  words.push(...line([["(C.1.1)", 40], ["SOYADI", 40]], 4, 108));
  words.push(...line([["AVCI", 36]], 140, 116));
  // Row 3: first name.
  words.push(...line([["(C.1.2)", 40], ["ADI", 28]], 4, 148));
  if (withFirstName) words.push(...line([["ORHAN", 52]], 140, 156));
  // Row 4: address (two printed lines under the label).
  words.push(...line([["(C.1.3)", 40], ["ADRESİ", 42]], 4, 188));
  words.push(
    ...line([["GOLCUKLER", 62], ["MAH.", 30], ["701/6", 36], ["SK.", 22], ["NO:", 26], ["28", 16]], 4, 204)
  );
  words.push(...line([["MENDERES", 62], ["İZMİR", 38], ["/", 6]], 4, 222));
  // Below the fourth rule: not one of the four rows, dropped.
  words.push(...line([["NOTER", 40]], 140, 300));
  return words;
}
setTimeout(() => {
  console.error("scanPanels tests timed out");
  process.exit(1);
}, 30000).unref();

(async () => {
  const panels = await import(pathToFileURL(path.join(ROOT, "src", "scanPanels.js")).href);
  const {
    analyzeLeftPanel,
    analyzeRightPanel,
    readLeftPanel,
    readRightPanel,
    cleanPlate,
    cleanDate,
    cleanSerial,
    cleanVin,
    cleanSeats,
    cleanCapacity,
    cleanPower,
    cleanFuel,
    cleanPurpose,
    cleanName,
    cleanAddress,
    combineName,
    translate,
    applyLearned,
    learnFromAnswers,
    learnAnswersFromRecord,
    learnedKey,
    emptyLearned,
    sanitizeLearned,
    loadLearned,
    saveLearned,
    panelReadText,
    foldText,
  } = panels;

  await check("the left panel's grid, dividers and mapped fields are read", async () => {
    const { panel, tops } = leftPanelPixels();
    const grid = analyzeLeftPanel(panel);
    eq(grid.ok, true, "grid found");
    eq(grid.rulesOnGrid, 13, "13 rules on the grid");
    eq(grid.dividersFound, 11, "11 dividers found");
    eq(grid.rules.map((rule) => rule.found), Array(13).fill("rule"), "every rule is strict");

    const words = leftPanelWords(tops);
    const read = readLeftPanel(grid, words, 1, null);
    eq(read.ok, true, "read ok");
    const byCode = Object.fromEntries(read.fields.map((field) => [field.code, field]));
    eq(byCode["(A)"].typed, "35GD3795", "plate");
    eq(byCode["(A)"].value, "35 GD 3795", "plate raw");
    eq(byCode["(B)"].typed, "20-04-2016", "first registration date");
    eq(byCode["(Y.2)"].typed, "201006071536465691", "certificate serial");
    eq(byCode["(D.1)"].typed, "OPEL", "make");
    eq(byCode["(D.2)"].typed, "", "short type not read");
    eq(byCode["(D.3)"].typed, "KANGOO", "trade name");
    eq(byCode["(D.5)"].typed, "OTOMOBİL (AF", "vehicle kind raw text");
    eq(byCode["(R)"].typed, "BEYAZ", "colour");
    eq(byCode["(R)"].translated, "Бял", "colour translated to the portal's option");
    eq(byCode["(P.5)"].typed, "BBV524557", "engine number");
    eq(byCode["(E)"].typed, "VF1KW98C5S4872176", "VIN (I read as 1)");
    eq(byCode["(S.1)"].typed, "5", "seats");
    eq(byCode["(P.1)"].typed, "1461", "engine capacity");
    eq(byCode["(P.2)"].typed, "66", "power");
    eq(byCode["(P.3)"].typed, "DIZEL", "fuel");
    eq(byCode["(P.3)"].translated, "Дизел", "fuel translated");
    eq(byCode["(Y.3)"].typed, "YOLCU NAKLI - HUSUSI", "purpose");
    eq(byCode["(Y.3)"].translated, "Лични нужди", "purpose translated");
    ok(
      read.fields.every((field) => !field.ocrKey || panels.OPTION_FIELDS.has(field.code)), "translation cells only"
    );
  });
  await check("the Turkish colour is translated to the portal's Bulgarian option", async () => {
    // The colour is printed in Turkish, the portal's Цвят list is Bulgarian: an
    // untranslated value matched no option, so the field kept the office default.
    const cases = {
      "(R)": [
        ["BEYAZ", "Бял"],
        ["BEYAZ (Buz)", "Бял"],
        ["BEYAZ (Sedef)", "Бял"],
        ["SİYAH", "Черен"],
        ["SIYAH (Perla)", "Черен"],
        ["GRİ", "Сив"],
        ["GRİ (GÜMÜŞ)", "Сив"],
        ["GÜMÜŞ GRİ", "Сив"],
        ["GÜMÜŞ", "Сребрист"],
        ["KIRMIZI", "Червен"],
        ["MAVİ", "Син"],
        ["LACİVERT", "Тъмносин"],
        ["YEŞİL", "Зелен"],
        ["SARI", "Жълт"],
        ["TURUNCU", "Оранжев"],
        ["KAHVERENGİ", "Кафяв"],
        ["BEJ", "Бежов"],
        ["MOR", "Лилав"],
        ["PEMBE", "Розов"],
        ["ALTIN", "Златен"],
        ["BORDO", "Бордо"],
        ["VİŞNE", "Вишнев"],
      ],
      "(P.3)": [
        ["DİZEL", "Дизел"],
        ["BENZİNLİ", "Бензин"],
      ],
      "(Y.3)": [["YOLCU NAKLI - HUSUSİ", "Лични нужди"]],
    };
    for (const [code, list] of Object.entries(cases)) {
      for (const [turkish, bulgarian] of list) {
        eq(
          translate(panels.TRANSLATORS[code], turkish),
          bulgarian,
          `${code} "${turkish}" -> ${bulgarian}`
        );
      }
    }
    eq(translate(panels.TRANSLATORS["(R)"], "НЕИЗВЕСТЕН"), "", "an unknown colour stays untranslated");
    eq(panels.TRANSLATORS["(A)"], undefined, "only the dropdown fields have a table");
    eq(translate([], "BEYAZ"), "", "an empty table translates nothing");
  });
  await check("the right panel's four rows give the owner's name and address", async () => {
    const { panel } = rightPanelPixels();
    const grid = analyzeRightPanel(panel);
    eq(grid.ok, true, "row grid found");
    eq(grid.rulesOnGrid, 4, "4 rules on the pattern");
    eq(grid.edges, [0, 101, 141, 181, 261], "row edges");

    const read = readRightPanel(grid, rightPanelWords(true), 1, 380, null);
    eq(read.ok, true, "read ok");
    eq(read.rows[1].state, "skipped", "row 1 (identity no.) is read but skipped");
    eq(read.rows[2].typed, "AVCI", "family name");
    eq(read.rows[3].typed, "ORHAN", "first name");
    eq(read.rows[4].typed, "GOLCUKLER MAH. 701/6 SK. NO: 28 MENDERES İZMİR", "address");
    const combined = read.fields.find((field) => field.code === "(C.1.2) + (C.1.1)");
    eq(combined.typed, "ORHAN AVCI", "Име is first name then family name");
    eq(combined.state, "single", "state");
    ok(!read.rows[4].typed.includes("NOTER"), "a word below the fourth rule is dropped");
  });

  await check("a missing name part leaves Име untyped and says which part", async () => {
    const { panel } = rightPanelPixels();
    const grid = analyzeRightPanel(panel);
    const read = readRightPanel(grid, rightPanelWords(false), 1, 380, null);
    eq(read.rows[3].typed, "", "first name empty");
    const combined = read.fields.find((field) => field.code === "(C.1.2) + (C.1.1)");
    eq(combined.typed, "", "no combined name");
    eq(combined.note, "first name missing", "the note says what is missing");
  });

  await check("the field shapes pick the value out of messy OCR text", async () => {
    eq(cleanPlate("16.JEY54"), "16JEY54");
    eq(cleanPlate("I6 CHS 25"), "16CHS25", "leading I read as 1");
    eq(cleanDate("11 20-07-2010"), "20-07-2010");
    eq(cleanSerial("il 202007171346208102"), "202007171346208102");
    eq(cleanVin("VFIKW98C5S4872176"), "VF1KW98C5S4872176");
    // The registration certificate no. is a run of digits: it is never a VIN.
    eq(cleanSerial("201006071536465691") === cleanVin("201006071536465691"), false);
    eq(cleanVin("201006071536465691"), "", "the certificate serial is not a VIN");
    eq(cleanVin("20100607134620810"), "", "a 17-digit serial is not a VIN");
    eq(cleanVin("20250110103913670 42"), "", "a serial in two tokens is not a VIN");
    eq(cleanVin("201006071536465691 VF1KW98C5S4872176"), "VF1KW98C5S4872176", "the VIN is still picked out beside a serial");
    eq(cleanSeats("(S.l) KOLTUK SAYISI 5"), "5");
    eq(cleanCapacity("(P.I)S K 1461"), "1461");
    eq(cleanPower("G CU 55.1 kW"), "55");
    eq(cleanFuel("C N BENZİNLİ"), "BENZINLI");
    eq(cleanPurpose("Yük Nakli - HUSUSİ"), "YUK NAKLI - HUSUSI");
    eq(cleanName("AHMET / YILMAZ"), "AHMET YILMAZ");
    eq(cleanAddress("/ GOLCUKLER MAH. ı 701/6"), "GOLCUKLER MAH. 701/6");
    eq(combineName("ORHAN", "AVCI"), "ORHAN AVCI");
    eq(foldText("TESCİL"), "TESCIL");
    eq(cleanPlate("..." ), "", "nothing of the shape types nothing");
  });
  await check("only explicit changes to translation selects teach the dictionary", () => {
    const select = { tag: "select", changed: true, value: "1", selectedText: "Бял" };
    eq(learnAnswersFromRecord([
      { ...select, target: "Colour" }, { ...select, target: "Model" },
      { ...select, target: "Purpose", tag: "input" }, { ...select, target: "Fuel", changed: false },
      { ...select, target: "VehicleKind", cleared: true }, { ...select, target: "OwnerName" },
    ]), { "(R)": "Бял" });
    eq(learnAnswersFromRecord({ CarNumber: "34ABC123", Colour: "Бял" }), {}, "no scraped defaults");
  });

  await check("open fields and model never learn, even with old or manually supplied answers", () => {
    const table = emptyLearned();
    for (const code of ["(A)", "(E)", "(D.2)", "(D.3)", "(P.5)", "(C.1.3)", "(S.1)", "(P.2)"]) {
      const field = { code, typed: "34ABC124", ocrKey: "34ABC124" };
      eq(learnFromAnswers({ a: { [code]: "34ABC123" } }, { a: { fields: [field] } }, table).matched, 0);
      const old = { version: 2, fields: { [code]: { "34ABC124": { value: "34ABC123", seen: 2, values: { "34ABC123": 2 } } } } };
      eq(applyLearned(field, old).typed, "34ABC124");
      eq(sanitizeLearned(old).fields, {});
    }
    eq(table.fields, {});
  });

  await check("two identical choices enable translation; conflicts suspend it, never fuzzy match", () => {
    const field = { code: "(R)", typed: "BEYAZ", value: "BEYAZ" };
    const table = emptyLearned();
    const vote = (value) => learnFromAnswers({ a: { "(R)": value } }, { a: { fields: [field] } }, table);
    vote("Бял");
    eq(applyLearned(field, table).learned, "");
    vote("Бял");
    eq(applyLearned(field, table).translated, "Бял");
    eq(applyLearned({ ...field, typed: "BEYAZX" }, table).learned, "");
    vote("Бял перла");
    eq(applyLearned(field, table).state, "conflict");
    for (let i = 0; i < 4; i++) vote("Бял");
    eq(applyLearned(field, table).translated, "Бял");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "scan-panels-test-"));
    const file = path.join(dir, "learned.json");
    saveLearned(file, table);
    eq(loadLearned(file), table);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  await check("vehicle class translations need matching engine power context", () => {
    const { panel, tops } = leftPanelPixels();
    const read = readLeftPanel(analyzeLeftPanel(panel), leftPanelWords(tops), 1);
    const table = emptyLearned();
    for (let i = 0; i < 2; i++) learnFromAnswers({ a: { "(D.5)": "Лек автомобил до 120 Kw" } }, { a: read }, table);
    const kind = read.fields.find((item) => item.code === "(D.5)");
    eq(applyLearned(kind, table, 110).translated, "Лек автомобил до 120 Kw");
    eq(applyLearned(kind, table, 150).learned, "");
    eq(applyLearned(kind, table).learned, "");
  });

  await check("calendar dates and weak grids", () => {
    for (const text of ["31.02.2024", "29.02.2025", "31.04.2025", "32.02.2024"]) eq(cleanDate(text), "");
    eq(cleanDate("29/02/2024"), "29-02-2024");
    const image = makeCanvas(380, 540);
    for (const y of [38, 76]) fillRect(image, 0, y, 380, y + 2, DARK);
    eq(analyzeLeftPanel(image).ok, false, "two marks cannot supply the whole grid");
    fillRect(image, 0, 114, 380, 116, DARK);
    eq(analyzeLeftPanel(image).ok, true, "three rules suffice even when cells are blank");
  });
  await check("the saved text lists the mapped fields with the typed values", async () => {
    const { tops, panel: leftImage } = leftPanelPixels();
    const leftGrid = analyzeLeftPanel(leftImage);
    const leftRead = readLeftPanel(leftGrid, leftPanelWords(tops), 1, null);
    const { panel: rightImage } = rightPanelPixels();
    const rightGrid = analyzeRightPanel(rightImage);
    const rightRead = readRightPanel(rightGrid, rightPanelWords(true), 1, 380, null);
    const text = panelReadText({ left: leftRead, right: rightRead });
    ok(text.includes("LEFT PANEL (vehicle)"), "left heading");
    ok(text.includes("(A) PLAKA\t35GD3795"), "the plate line");
    ok(text.includes("(P.3) YAKIT CİNSİ\tДизел"), "the translated fuel");
    ok(text.includes("RIGHT PANEL (owner)"), "right heading");
    ok(text.includes("(C.1.3) ADRESİ\tGOLCUKLER MAH."), "the address line");
    ok(!text.includes("(Y.4)"), "the skipped identity row is not listed");
  });

  console.log(`\nscanPanels: ${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});




