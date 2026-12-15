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
  const { ScanWatcher, scanRecord, scanFieldLooksOff, vehicleClassFromText } =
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
    eq(scanFieldLooksOff("ModelYear", String(new Date().getFullYear())), false, "this year");
    eq(scanFieldLooksOff("OwnerName", "AHMET YILMAZ"), false, "a name is never wrong");
    eq(scanFieldLooksOff("Colour", "BEYAZ"), false, "a colour is never wrong");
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

  console.log(`\nscanFields: ${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);


})();
