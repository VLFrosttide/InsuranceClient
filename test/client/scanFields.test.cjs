"use strict";

// Node test for what a scan gives the walk-in form (/scans.js): the fields read
// off a registration certificate, which of them look wrong, and the folder that
// has to survive being deleted while the app is running.
//
// Run with:  node test/client/scanFields.test.cjs   (or: npm test)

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
function eq(actual, expected, msg) {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error((msg || "values differ") + ` (got ${a}, want ${b})`);
}
function ok(cond, msg) {
  if (!cond) throw new Error(msg || "expected truthy");
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(cond, timeoutMs = 5000, msg = "condition") {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await cond()) return;
    await sleep(20);
  }
  throw new Error(`timed out waiting for ${msg}`);
}
const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "scan-fields-test-"));

function recorder() {
  const lines = [];
  const add = (...args) => lines.push(args.map(String).join(" "));
  return { lines, log: add, warn: add, error: add };
}

// Never let a stuck test hang `npm test`.
setTimeout(() => {
  console.error("scan field tests timed out");
  process.exit(1);
}, 60000).unref();

const word = (text, x, y, width = 60, height = 20) => ({ text, x, y, width, height });

// A page laid out like the printed certificate: a label - its code and its name
// - with the data in the box below it.
function certificatePage(rows) {
  const lines = [];
  rows.forEach(([label, value], index) => {
    const top = index * 100;
    lines.push({
      text: label,
      words: label.split(" ").map((part, i) => word(part, 100 + i * 70, top, 70)),
    });
    lines.push({ text: value, words: [word(value, 150, top + 40, 160)] });
  });
  return {
    texts: [
      { language: "tr-TR", text: rows.map((row) => row.join(" ")).join("\n"), lines },
    ],
  };
}

const fakeRecognize = async () => [
  { texts: [{ language: "tr-TR", text: "PLAKA 34TEST123", lines: [] }] },
];

(async () => {
  const { ScanWatcher, scanRecord, scanFieldLooksOff, vehicleClassFromText, plateFromQrText } =
    await import(pathToFileURL(path.join(ROOT, "src", "scans.js")).href);
  await check("a registration certificate is read into the form's fields", async () => {
    const page = certificatePage([
      ["(A) PLAKA", "34TEST123"],
      ["(E) ŞASİ NO", "NMTKR123456789012"],
      ["(D.1) MARKASI", "TOYOTA"],
      ["(D.4) MODEL YILI", "2021"],
      ["(R) RENK", "BEYAZ"],
      ["(P.3) MOTOR HACMI", "1598"],
      ["(J) ARAÇ SINIFI", "OTOMOBİL"],
      ["(C.1.1) ADI SOYADI", "AHMET YILMAZ"],
      ["(C.2) ADRESİ", "ISTANBUL KADIKOY"],
    ]);
    const scan = scanRecord([page]);
    eq(scan.fields.CarNumber, "34TEST123", "plate");
    eq(scan.fields.Vin, "NMTKR123456789012", "vin");
    eq(scan.fields.Make, "TOYOTA", "make");
    eq(scan.fields.ModelYear, "2021", "model year");
    eq(scan.fields.Colour, "BEYAZ", "colour");
    eq(scan.fields.EngineCapacity, "1598", "engine capacity");
    eq(scan.fields.OwnerName, "AHMET YILMAZ", "owner");
    eq(scan.fields.OwnerAddress, "ISTANBUL KADIKOY", "address");
    eq(scan.fields.Otomobil, "Automobile", "vehicle class for our form");
    eq(scan.suspicious, [], "nothing looks wrong");
    ok(scan.text.length > 0, "the text is kept");
    ok(
      scan.hint.some((row) => row.key === "Vin" && row.value === "NMTKR123456789012"),
      "the panel has the VIN row"
    );
    ok(
      !Object.prototype.hasOwnProperty.call(scan.fields, "Price"),
      "a price is never read"
    );
  });

  await check("a value is kept even when it does not look right - and flagged", async () => {
    const page = certificatePage([
      ["(A) PLAKA", "TOYOTA"],
      ["(E) ŞASİ NO", "NMTKR123"],
      ["(B) TESCİL TARİHİ", "31/13/2026"],
      ["(D.4) MODEL YILI", "20"],
      ["(P.3) MOTOR HACMI", "16 lit"],
    ]);
    const scan = scanRecord([page]);
    eq(scan.fields.CarNumber, "TOYOTA", "the plate is still typed in");
    eq(scan.fields.Vin, "NMTKR123", "the VIN is still typed in");
    ok(scan.suspicious.includes("CarNumber"), "a plate that is not a plate");
    ok(scan.suspicious.includes("Vin"), "a VIN that is not 17 characters");
    ok(scan.suspicious.includes("RegistrationDate"), "an impossible date");
    ok(!scan.fields.RegistrationDate, "impossible dates are never filled");
    ok(scan.suspicious.includes("ModelYear"), "a year that is not a year");
    ok(scan.suspicious.includes("EngineCapacity"), "an engine size that is not one");
  });

  await check("the shape checks are soft: real values pass", async () => {
    eq(scanFieldLooksOff("CarNumber", "34 CGR 718"), false, "a grouped plate");
    eq(scanFieldLooksOff("CarNumber", "CA1234AB"), false, "a foreign plate");
    eq(scanFieldLooksOff("Vin", "nmtkr123456789012"), false, "a lowercase VIN");
    eq(scanFieldLooksOff("Vin", "NMTKR12345678901"), true, "16 characters");
    eq(scanFieldLooksOff("RegistrationDate", "04.02.2026"), false, "a dotted date");
    eq(scanFieldLooksOff("RegistrationDate", "2026-02-04"), false, "an ISO date");
    eq(scanFieldLooksOff("RegistrationDate", "2025-02-29"), true, "not a leap year");
    eq(scanFieldLooksOff("ModelYear", String(new Date().getFullYear())), false, "this year");
    eq(scanFieldLooksOff("OwnerName", "AHMET YILMAZ"), false, "a name is never wrong");
    eq(scanFieldLooksOff("Colour", "BEYAZ"), false, "a colour is never wrong");
  });

  await check("the certificate's QR plate wins over a misread OCR plate and the field stays flagged", async () => {
    eq(
      plateFromQrText("EF333099-22DT215-30244852110"),
      "22DT215",
      "the middle segment is the plate"
    );
    eq(
      plateFromQrText("GF773550-16JEY54-38767017986"),
      "16JEY54",
      "a short plate is still a plate"
    );
    eq(plateFromQrText("not a certificate reference"), "", "arbitrary QR text is not a plate");

    const page = certificatePage([["(A) PLAKA", "22DT21S"]]);
    const mismatch = scanRecord([page], { qrText: "EF333099-22DT215-30244852110" });
    eq(mismatch.fields.CarNumber, "22DT215", "the QR plate is the value the form uses");
    ok(mismatch.suspicious.includes("CarNumber"), "the disagreeing plate stays outlined");
    eq(mismatch.warnings && mismatch.warnings[0] && mismatch.warnings[0].code,
      "plate-mismatch", "the disagreement travels with the scan");
    eq(mismatch.warnings[0].ocrPlate, "22DT21S", "the misread OCR plate is shown in the warning");
    eq(mismatch.warnings[0].qrPlate, "22DT215", "the QR plate is shown in the warning");

    const agree = scanRecord([page], { qrText: "EF333099-22DT21S-30244852110" });
    eq(agree.suspicious, [], "an agreeing plate is not flagged");
    ok(!agree.warnings || agree.warnings.length === 0, "an agreeing plate has no warning");
  });

  await check("the vehicle class is only picked on clear words", async () => {
    eq(vehicleClassFromText("OTOMOBİL"), "Automobile");
    eq(vehicleClassFromText("MOTOSİKLET"), "Motor");
    eq(vehicleClassFromText("OTOBÜS"), "Bus");
    eq(vehicleClassFromText("RÖMORK"), "Trailer");
    eq(vehicleClassFromText("MOTOR NO 1234"), "", "a motor number is not a motorcycle");
    eq(vehicleClassFromText(""), "");
  });

  await check("a scan with no readable text gives nothing", async () => {
    const scan = scanRecord([{ texts: [{ language: "tr-TR", text: "", lines: [] }] }]);
    eq(scan.text, "", "no text");
    eq(scan.fields, {}, "no fields");
  });

  await check("a split certificate's pages carry their section on the rows", async () => {
    const left = certificatePage([
      ["(A) PLAKA", "34TEST123"],
      ["(E) ŞASİ NO", "NMTKR123456789012"],
    ]);
    const right = certificatePage([
      ["(C.1.1) ADI SOYADI", "AHMET YILMAZ"],
      ["(C.2) ADRESİ", "ISTANBUL KADIKOY"],
    ]);
    const scan = scanRecord([
      { ...left, section: "left" },
      { ...right, section: "right" },
    ]);
    eq(scan.fields.CarNumber, "34TEST123", "left panel plate");
    eq(scan.fields.OwnerName, "AHMET YILMAZ", "right panel owner");
    ok(
      scan.hint.some((row) => row.key === "CarNumber" && row.section === "left"),
      "the plate row came from the left panel"
    );
    ok(
      scan.hint.some((row) => row.key === "OwnerName" && row.section === "right"),
      "the owner row came from the right panel"
    );
    eq(
      scanRecord([left]).hint.some((row) => "section" in row),
      false,
      "an unsplit page's rows carry no section"
    );
  });
  await check("the folder is created again after it was deleted", async () => {
    const dir = path.join(tmpDir(), "Scans");
    const scans = [];
    const watcher = new ScanWatcher({
      dir,
      log: recorder(),
      settleMs: 30,
      pollMs: 0,
      recognize: fakeRecognize,
      onScan: (scan) => scans.push(scan),
    });
    watcher.start();
    ok(fs.existsSync(dir), "the folder was created");

    fs.rmSync(dir, { recursive: true, force: true });
    ok(!fs.existsSync(dir), "the folder is gone");
    watcher.tick();
    ok(fs.existsSync(dir), "the heartbeat created the folder again");

    // A scan that lands after the folder came back is read and handed over.
    fs.writeFileSync(path.join(dir, "late.jpg"), "late scan");
    await until(() => scans.length === 1, 5000, "the scan after the re-creation");
    eq(scans[0].name, "late.jpg");
    ok(scans[0].text.includes("PLAKA"), "the text reached the handler");
    watcher.stop();
  });

  await check("a scan is handed over once, not on every heartbeat", async () => {
    const dir = tmpDir();
    const scans = [];
    const watcher = new ScanWatcher({
      dir,
      log: recorder(),
      settleMs: 30,
      pollMs: 0,
      recognize: fakeRecognize,
      onScan: (scan) => scans.push(scan),
    });
    watcher.start();
    fs.writeFileSync(path.join(dir, "a.jpg"), "one");
    await until(() => scans.length === 1, 5000, "the first scan");
    watcher.tick();
    watcher.tick();
    await sleep(300);
    eq(scans.length, 1, "the same scan was handed over again");
    watcher.stop();
  });

  await check("the OCR read stays in memory: the same picture is never read twice", async () => {
    const dir = tmpDir();
    const scans = [];
    let reads = 0;
    const watcher = new ScanWatcher({
      dir,
      log: recorder(),
      settleMs: 30,
      pollMs: 0,
      recognize: async (file) => {
        reads += 1;
        return fakeRecognize(file);
      },
      onScan: (scan) => scans.push(scan),
    });
    watcher.start();
    const file = path.join(dir, "kept.jpg");
    fs.writeFileSync(file, "one");
    await until(() => scans.length === 1, 5000, "the first read");
    eq(reads, 1, "the OCR engine read the picture once");

    // The same file version is asked for again (a page of the visit reopened,
    // the visit started again for the same paper): it comes from memory and
    // the engine is not run over the picture a second time.
    const signature = watcher.signature("kept.jpg");
    await watcher.process("kept.jpg", signature);
    await watcher.process("kept.jpg", signature);
    eq(reads, 1, "the OCR engine was not run again");
    eq(scans.length, 3, "each hand-over reached the caller");
    eq(scans[2].fields, scans[0].fields, "the fields read the first time are handed over");
    ok(scans[2].fields !== scans[0].fields, "as a copy the caller may change");
    eq(scans[2].elapsedMs, 0, "the hand-over from memory took no OCR time");
    ok(
      watcher.reads.size === 1,
      "one read is kept per file version"
    );

    // A new picture written over the same name is a new version: the watcher
    // reads it afresh and the old read is dropped.
    fs.writeFileSync(file, "a different, longer picture");
    ok(watcher.signature("kept.jpg") !== signature, "a rewritten file is a new version");
    await until(() => scans.length === 4, 5000, "the new version's read");
    eq(reads, 2, "the new version is read by the engine");
    ok(watcher.reads.size === 1, "the old version's read is replaced");
    watcher.stop();
  });

  await check("a failed OCR hands nothing over and reports it", async () => {
    const dir = tmpDir();
    const scans = [];
    const errors = [];
    const watcher = new ScanWatcher({
      dir,
      log: recorder(),
      settleMs: 30,
      pollMs: 0,
      recognize: async () => {
        throw new Error("engine broke");
      },
      onScan: (scan) => scans.push(scan),
      onError: (info) => errors.push(info),
    });
    watcher.start();
    fs.writeFileSync(path.join(dir, "bad.jpg"), "x");
    await until(() => errors.length === 1, 5000, "the OCR failure");
    eq(scans.length, 0, "a failed scan must not open a form");
    eq(errors[0].name, "bad.jpg");
    watcher.stop();
  });

  await check("stopping the watcher clears its heartbeat", async () => {
    const dir = tmpDir();
    const watcher = new ScanWatcher({
      dir,
      log: recorder(),
      settleMs: 30,
      pollMs: 50,
      recognize: fakeRecognize,
    });
    watcher.start();
    ok(watcher.pollTimer, "the heartbeat is running");
    watcher.stop();
    eq(watcher.pollTimer, null, "the heartbeat was cleared");
    eq(watcher.watcher, null, "the folder listener was closed");
  });

  await check("a certificate panel read fills the form's fields without the label heuristics", async () => {
    const f = (code, name, key, typed, value, extra = {}) => ({
      code,
      name,
      key,
      typed,
      value: value === undefined ? typed : value,
      translated: "",
      state: typed ? "single" : "empty",
      learned: "",
      ocrKey: typed || value || "",
      skipped: false,
      ...extra,
    });
    const left = {
      ok: true,
      fields: [
        f("(A)", "PLAKA", "CarNumber", "35GD3795", "35 GD 3795"),
        f("(B)", "İLK TESCİL TARİHİ", "RegistrationDate", "20-04-2016"),
        f("(Y.2)", "TESCİL SIRA NO", "RegistrationNumber", "201006071536465691"),
        f("(D.1)", "MARKASI", "Make", "OPEL"),
        f("(D.2)", "TİPİ", "Model", "", "SO"),
        f("(D.3)", "TİCARİ ADI", "Model", "KANGOO"),
        f("(D.5)", "CİNSİ", "VehicleKind", "OTOMOBİL (AF"),
        f("(R)", "RENGİ", "Colour", "BEYAZ"),
        f("(P.5)", "MOTOR NO", "EngineNumber", "BBV524557"),
        f("(E)", "ŞASE NO", "Vin", "VF1KW98C5S4872176"),
        f("(S.1)", "KOLTUK SAYISI (Sür.Dahil)", "Seats", "5"),
        f("(P.1)", "SİLİNDİR HACMİ", "EngineCapacity", "1461"),
        f("(P.2)", "MOTOR GÜCÜ", "Power", "66"),
        f("(P.3)", "YAKIT CİNSİ", "Fuel", "DIZEL", "Dizel", { translated: "Дизел" }),
        f("(Y.3)", "KULLANIM AMACI", "Purpose", "YOLCU NAKLI - HUSUSI", undefined, {
          translated: "Лични нужди",
        }),
      ],
    };
    const right = {
      ok: true,
      fields: [
        f("(Y.4)", "T.C. KİMLİK NO / VERGİ NO", "", "", "33886360388", { skipped: true }),
        f("(C.1.1)", "SOYADI / TİCARİ UNVANI", "", "AVCI"),
        f("(C.1.2)", "ADI", "", "ORHAN"),
        f("(C.1.3)", "ADRESİ", "OwnerAddress", "GOLCUKLER MAH. 701/6 SK. NO: 28"),
        f("(C.1.2) + (C.1.1)", "ADI + SOYADI", "OwnerName", "ORHAN AVCI"),
      ],
    };
    const pages = [
      { section: "left", texts: [{ language: "tr-TR", text: "", lines: [] }] },
      { section: "right", texts: [{ language: "tr-TR", text: "", lines: [] }] },
    ];
    const scan = scanRecord(pages, { panel: { left, right } });

    eq(scan.fields.CarNumber, "35GD3795", "plate");
    eq(scan.fields.RegistrationDate, "20-04-2016", "first registration date");
    eq(scan.fields.RegistrationNumber, "201006071536465691", "certificate serial");
    eq(scan.fields.Make, "OPEL", "make");
    eq(scan.fields.Model, "KANGOO", "model: (D.3) when (D.2) is too short");
    eq(scan.fields.VehicleKind, "OTOMOBİL (AF", "vehicle kind");
    eq(scan.fields.Colour, "BEYAZ", "colour");
    eq(scan.fields.EngineNumber, "BBV524557", "engine number");
    eq(scan.fields.Vin, "VF1KW98C5S4872176", "VIN");
    eq(scan.fields.Seats, "5", "seats");
    eq(scan.fields.EngineCapacity, "1461", "engine capacity");
    eq(scan.fields.Power, "66", "power");
    eq(scan.fields.Fuel, "Дизел", "fuel is the translated option");
    eq(scan.fields.Purpose, "Лични нужди", "purpose is the translated option");
    eq(scan.fields.OwnerName, "ORHAN AVCI", "owner name");
    eq(scan.fields.OwnerAddress, "GOLCUKLER MAH. 701/6 SK. NO: 28", "owner address");
    eq(scan.fields.Otomobil, "Automobile", "vehicle class for our form");
    eq(scan.suspicious, [], "the shaped values look right");
    ok(
      scan.hint.some((row) => row.key === "CarNumber" && row.value === "35GD3795" && row.section === "left"),
      "the plate hint row comes from the left panel"
    );
    ok(
      scan.hint.some((row) => row.key === "OwnerName" && row.value === "ORHAN AVCI" && row.section === "right"),
      "the owner hint row comes from the right panel"
    );
    ok(
      scan.hint.some((row) => row.value === "SO" && row.key === ""),
      "an unread short type stays copyable but is not typed"
    );
    ok(
      scan.panelFields.length > 0 && scan.panelFields.every((field) => ["(R)", "(D.5)", "(Y.3)", "(P.3)"].includes(field.code)),
      "only translation cells travel to the learner"
    );
    ok(scan.text.includes("LEFT PANEL (vehicle)"), "the panel text is kept");
    ok(
      !Object.prototype.hasOwnProperty.call(scan.fields, "Price"),
      "a price is never read"
    );
  });

  await check("a side whose grid was not found falls back to the label mapping", async () => {
    const leftPage = {
      ...certificatePage([["(A) PLAKA", "34TEST123"]]),
      section: "left",
    };
    const right = {
      ok: true,
      fields: [
        {
          code: "(C.1.2) + (C.1.1)",
          name: "ADI + SOYADI",
          key: "OwnerName",
          typed: "ORHAN AVCI",
          value: "ORHAN AVCI",
          translated: "",
          state: "single",
          learned: "",
          ocrKey: "ORHAN AVCI",
          skipped: false,
        },
      ],
    };
    const scan = scanRecord([leftPage, { section: "right", texts: [] }], {
      panel: { left: { ok: false, fields: [] }, right },
    });
    eq(scan.fields.OwnerName, "ORHAN AVCI", "the panel side still maps");
    eq(scan.fields.CarNumber, "34TEST123", "the other side falls back to its labels");
  });

  console.log(`\nscanFields: ${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);


})();
