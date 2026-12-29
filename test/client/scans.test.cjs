"use strict";

// Node test for the Scans folder watcher + OCR (/scans.js).
//
// Runs the REAL module: the folder checks use a real temp folder and a real
// fs.watch listener. OCR is injected for the watcher checks, and one check
// runs the real Windows OCR engine on a sample document (Windows only).
//
// Run with:  node test/client/scans.test.cjs   (or: npm test)

const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");
const { pathToFileURL } = require("url");

const ROOT = path.join(__dirname, "..", "..");

// The real OCR check uses a generated image, never a customer document. The
// repository must not carry scans of real policies or ID papers.
function generatedSample() {
  const out = path.join(tmpDir(), "sample.png");
  const quote = (value) => "'" + String(value).replace(/'/g, "''") + "'";
  const script = [
    "Add-Type -AssemblyName System.Drawing",
    "$bmp = New-Object System.Drawing.Bitmap -ArgumentList 1200, 420",
    "$g = [System.Drawing.Graphics]::FromImage($bmp)",
    "$g.Clear([System.Drawing.Color]::White)",
    "$font = New-Object System.Drawing.Font -ArgumentList 'Arial', 64, ([System.Drawing.FontStyle]::Bold)",
    "$brush = [System.Drawing.Brushes]::Black",
    "$g.DrawString('TOYOTA', $font, $brush, 40, 40)",
    "$g.DrawString('PLAKA 34TEST123', $font, $brush, 40, 180)",
    `$bmp.Save(${quote(out)}, [System.Drawing.Imaging.ImageFormat]::Png)`,
    "$g.Dispose()",
    "$bmp.Dispose()",
  ].join("; ");
  const powershell = path.join(
    process.env.SystemRoot || "C:\\Windows",
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe"
  );
  execFileSync(powershell, ["-NoProfile", "-NonInteractive", "-Command", script], {
    stdio: "ignore",
  });
  return out;
}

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
function eq(actual, expected, msg) {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error((msg || "values differ") + ` (got ${a}, want ${b})`);
}
function ok(cond, msg) {
  if (!cond) throw new Error(msg || "expected truthy");
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(cond, timeoutMs = 4000, msg = "condition") {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await cond()) return;
    await sleep(20);
  }
  throw new Error(`timed out waiting for ${msg}`);
}

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "scans-test-"));

// Collects everything the module logs.
function recorder() {
  const lines = [];
  const add = (...args) => lines.push(args.map(String).join(" "));
  return { lines, log: add, warn: add, error: add };
}

// Never let a stuck test hang `npm test`.
setTimeout(() => {
  console.error("scans tests timed out");
  process.exit(1);
}, 120000).unref();

(async () => {
  const {
    ScanWatcher,
    ensureOcrLanguages,
    missingOcrLanguages,
    recognizeFile,
    layoutRows,
    fieldRows,
    pageText,
    scanWordHits,
    scanFlatbedInto,
    listScanners,
    SCAN_DPI,
  } = await import(pathToFileURL(path.join(ROOT, "src", "scans.js")).href);

  // A watcher whose OCR is a fake that records which files it was given.
  function makeWatcher(dir, opts = {}) {
    const calls = [];
    const log = recorder();
    const watcher = new ScanWatcher({
      dir,
      log,
      settleMs: 60,
      recognize: async (file) => {
        calls.push({ file, size: fs.statSync(file).size });
        return [{ texts: [{ language: "tr-TR", text: "HELLO 123" }] }];
      },
      ...opts,
    });
    return { watcher, calls, log };
  }

  await check("the folder is created when it does not exist", async () => {
    const dir = path.join(tmpDir(), "Scans");
    const { watcher } = makeWatcher(dir);
    eq(watcher.start(), true, "start() reports that it created the folder");
    ok(fs.statSync(dir).isDirectory(), "folder missing");
    watcher.stop();
  });

  await check("an existing folder is kept and its old files are not read", async () => {
    const dir = tmpDir();
    fs.writeFileSync(path.join(dir, "old.jpg"), "old scan");
    const { watcher, calls } = makeWatcher(dir);
    eq(watcher.start(), false, "start() reports that the folder existed");
    await sleep(300);
    eq(calls.length, 0, "old file was read");
    ok(fs.existsSync(path.join(dir, "old.jpg")), "old file was removed");
    watcher.stop();
  });

  await check("a new scan is read and its text is logged", async () => {
    const dir = tmpDir();
    const { watcher, calls, log } = makeWatcher(dir);
    watcher.start();
    fs.writeFileSync(path.join(dir, "scan1.jpg"), "new scan");
    await until(() => calls.length === 1, 4000, "OCR of the new scan");
    eq(calls[0].file, path.join(dir, "scan1.jpg"));
    await until(() => log.lines.some((l) => l.includes("HELLO 123")), 2000, "the log");
    ok(log.lines.some((l) => l.includes("scan1.jpg")), "file name not logged");
    ok(fs.existsSync(path.join(dir, "scan1.jpg")), "the scan must stay in the folder");
    await sleep(300);
    eq(calls.length, 1, "the same scan was read twice");
    watcher.stop();
  });

  await check("a file left from startup is told apart from a document scanned now", async () => {
    const dir = tmpDir();
    const flags = [];
    const { watcher, calls } = makeWatcher(dir, {
      // The grace window leaves a file written just before the app started
      // unseen: the startup pass takes it in, and the caller is told so.
      startupGraceMs: 60 * 1000,
      // Main's rule: a picture it dismissed earlier is not reopened by the
      // startup pass, while the same picture landing again is a new scan.
      ignore: (file, signature, options) => {
        flags.push(options && options.startup === true);
        return options && options.startup === true;
      },
    });
    const file = path.join(dir, "again.jpg");
    fs.writeFileSync(file, "same paper");
    watcher.start();
    await until(() => flags.length === 1, 4000, "the startup pass");
    eq(flags[0], true, "the file already in the folder is the startup pass");
    eq(calls.length, 0, "the startup pass must not read it");
    // The customer puts the same paper on the scanner again: the file lands
    // again while the app runs, and that is a new scan of the paper.
    fs.rmSync(file, { force: true });
    await sleep(300);
    fs.writeFileSync(file, "same paper");
    await until(() => flags.length === 2, 4000, "the new scan");
    eq(flags[1], false, "a picture landing now is not the startup pass");
    await until(() => calls.length === 1, 4000, "the read of the new scan");
    await sleep(300);
    eq(calls.length, 1, "the re-scanned picture is read once");
    watcher.stop();
  });

  await check("files that are not scans are ignored", async () => {
    const dir = tmpDir();
    const { watcher, calls } = makeWatcher(dir);
    watcher.start();
    fs.writeFileSync(path.join(dir, "notes.txt"), "not a scan");
    fs.mkdirSync(path.join(dir, "folder.jpg"));
    await sleep(400);
    eq(calls.length, 0);
    watcher.stop();
  });

  await check("a scan still being written is read once, when complete", async () => {
    const dir = tmpDir();
    const { watcher, calls } = makeWatcher(dir, { settleMs: 200 });
    watcher.start();
    const fd = fs.openSync(path.join(dir, "slow.pdf"), "w");
    for (let i = 0; i < 12; i++) {
      fs.writeSync(fd, "x".repeat(1000));
      await sleep(40);
    }
    eq(calls.length, 0, "read before the scanner finished");
    fs.closeSync(fd);
    await until(() => calls.length === 1, 5000, "OCR of the finished scan");
    eq(calls[0].size, 12000, "read an incomplete file");
    await sleep(500);
    eq(calls.length, 1, "read more than once");
    watcher.stop();
  });

  await check("a scan being written is reported as the scanner working", async () => {
    const dir = tmpDir();
    const events = [];
    const { watcher, calls } = makeWatcher(dir, {
      settleMs: 120,
      onActivity: (info) => events.push(`activity:${info.scanning}:${info.name}`),
      onBegin: (info) => events.push(`begin:${info.name}`),
    });
    watcher.start();
    const fd = fs.openSync(path.join(dir, "live.jpg"), "w");
    fs.writeSync(fd, "x".repeat(500));
    await until(() => events.length > 0, 3000, "the scanner activity signal");
    eq(events[0], "activity:true:live.jpg", "the scanner working is reported as it starts");
    for (let i = 0; i < 4; i++) {
      await sleep(40);
      fs.writeSync(fd, "x".repeat(500));
    }
    eq(
      events.filter((event) => event.startsWith("activity:")).length,
      1,
      "one signal while the file keeps growing"
    );
    fs.closeSync(fd);
    await until(() => calls.length === 1, 5000, "OCR of the finished scan");
    await until(() => events.includes("activity:false:live.jpg"), 2000, "the end of the activity");
    eq(
      events.slice(0, 3),
      ["activity:true:live.jpg", "activity:false:live.jpg", "begin:live.jpg"],
      "the scanner signal ends before the read starts"
    );
    watcher.stop();
  });

  await check("a scan removed while being written ends the scanner activity", async () => {
    const dir = tmpDir();
    const events = [];
    const { watcher, calls } = makeWatcher(dir, {
      settleMs: 100,
      onActivity: (info) => events.push(info.scanning),
    });
    watcher.start();
    const file = path.join(dir, "gone.jpg");
    fs.writeFileSync(file, "x".repeat(100));
    await until(() => events.length === 1 && events[0] === true, 3000, "the scan starting");
    fs.unlinkSync(file);
    await until(() => events.includes(false), 3000, "the activity ending");
    eq(calls.length, 0, "a removed scan is never read");
    watcher.stop();
  });

  await check("a scan replaced under the same name is read again", async () => {
    const dir = tmpDir();
    const { watcher, calls } = makeWatcher(dir);
    watcher.start();
    fs.writeFileSync(path.join(dir, "scan.png"), "first");
    await until(() => calls.length === 1, 4000, "first OCR");
    fs.writeFileSync(path.join(dir, "scan.png"), "second version");
    await until(() => calls.length === 2, 4000, "second OCR");
    watcher.stop();
  });

  await check("the OCR text is saved to OCRScans.txt and each scan overwrites it", async () => {
    const dir = tmpDir();
    const outFile = path.join(tmpDir(), "OCRScans.txt");
    const { watcher } = makeWatcher(dir, {
      outFile,
      recognize: async (file) =>
        path.basename(file) === "a.jpg"
          ? [
              { rotation: 0, score: 5, texts: [{ language: "tr-TR", text: "BİRİNCİ SAYFA" }] },
              { rotation: 0, score: 4, texts: [{ language: "tr-TR", text: "İKİNCİ SAYFA" }] },
            ]
          : [{ rotation: 0, score: 5, texts: [{ language: "tr-TR", text: "YENİ TARAMA" }] }],
    });
    watcher.start();
    fs.writeFileSync(path.join(dir, "a.jpg"), "a");
    await until(
      () => fs.existsSync(outFile) && fs.readFileSync(outFile, "utf8") === "BİRİNCİ SAYFA\n\nİKİNCİ SAYFA",
      4000,
      "the pages of the first scan in OCRScans.txt"
    );
    fs.writeFileSync(path.join(dir, "b.jpg"), "b");
    await until(
      () => fs.readFileSync(outFile, "utf8") === "YENİ TARAMA",
      4000,
      "the second scan to replace the text"
    );
    watcher.stop();
  });

  await check("without an explicit file the text lands next to the scans folder", async () => {
    const parent = tmpDir();
    const dir = path.join(parent, "Scans");
    const { watcher } = makeWatcher(dir);
    watcher.start();
    fs.writeFileSync(path.join(dir, "a.jpg"), "a");
    await until(
      () =>
        fs.existsSync(path.join(parent, "OCRScans.txt")) &&
        fs.readFileSync(path.join(parent, "OCRScans.txt"), "utf8") === "HELLO 123",
      4000,
      "OCRScans.txt next to the folder"
    );
    watcher.stop();
  });

  await check("a failed OCR leaves the saved text alone", async () => {
    const dir = tmpDir();
    const outFile = path.join(tmpDir(), "OCRScans.txt");
    fs.writeFileSync(outFile, "ESKİ METİN");
    const { watcher, log } = makeWatcher(dir, {
      outFile,
      recognize: async () => {
        throw new Error("engine broke");
      },
    });
    watcher.start();
    fs.writeFileSync(path.join(dir, "a.jpg"), "a");
    await until(() => log.lines.some((l) => l.includes("engine broke")), 4000, "the failed OCR");
    eq(fs.readFileSync(outFile, "utf8"), "ESKİ METİN", "the old text was replaced");
    watcher.stop();
  });

  await check("words on one printed row become one line with a box per cell", async () => {
    const lines = [
      {
        text: "(A) PLAKA",
        words: [
          { text: "(A)", x: 100, y: 200, width: 40, height: 30 },
          { text: "PLAKA", x: 150, y: 200, width: 80, height: 30 },
        ],
      },
      { text: "34TEST123", words: [{ text: "34TEST123", x: 400, y: 198, width: 140, height: 32 }] },
      {
        text: "(B) TESCİL",
        words: [
          { text: "(B)", x: 100, y: 260, width: 40, height: 30 },
          { text: "TESCİL", x: 150, y: 260, width: 80, height: 30 },
        ],
      },
      { text: "04/02/2026", words: [{ text: "04/02/2026", x: 400, y: 258, width: 140, height: 32 }] },
    ];
    eq(layoutRows(lines), [
      ["(A) PLAKA", "34TEST123"],
      ["(B) TESCİL", "04/02/2026"],
    ]);
  });

  await check("a tall word does not pull the row below it into its line", async () => {
    const lines = [
      {
        words: [
          { text: "A", x: 0, y: 0, width: 20, height: 20 },
          { text: "TALL", x: 200, y: 10, width: 60, height: 30 },
          { text: "B", x: 0, y: 30, width: 20, height: 20 },
        ],
      },
    ];
    eq(layoutRows(lines), [["A", "TALL"], ["B"]]);
  });

  await check("two printed lines are two rows", async () => {
    const lines = [
      {
        words: [
          { text: "ONE", x: 0, y: 0, width: 60, height: 20 },
          { text: "TWO", x: 0, y: 30, width: 60, height: 20 },
        ],
      },
    ];
    eq(layoutRows(lines), [["ONE"], ["TWO"]]);
  });

  // A form page: every field is a label - its printed code and name - with the
  // data in the box below it.
  const word = (text, x, y, width = 60, height = 20) => ({ text, x, y, width, height });

  await check("data goes to the label above it, not to the column it starts in", async () => {
    const lines = [
      {
        words: [
          word("(A)", 100, 0),
          word("PLAKA", 170, 0, 80),
          word("(B)", 400, 0),
          word("TESCİL", 470, 0, 80),
          // The data is centred in its box, so it does not start under the
          // label's left edge.
          word("34TEST123", 150, 40, 110),
          word("04/02/2026", 330, 40, 120),
        ],
      },
    ];
    eq(fieldRows(lines), [
      ["(A) PLAKA", "34TEST123"],
      ["(B) TESCİL", "04/02/2026"],
    ]);
  });

  await check("data printed beside its label on the same line stays with it", async () => {
    const lines = [
      {
        words: [word("(A)", 0, 0), word("PLAKA", 70, 0, 80), word("34TEST123", 300, 0, 110)],
      },
    ];
    eq(fieldRows(lines), [["(A) PLAKA", "34TEST123"]]);
  });

  await check("a code the reader mangled still starts a label", async () => {
    const lines = [
      { words: [word("(B)", 400, 0), word("TESCİL", 470, 0, 80)] },
      // "(C.1.2)" came back without its closing bracket, but it starts where the
      // labels of its column start.
      { words: [word("(C.ı.2jAD1", 400, 40, 100)] },
      { words: [word("DİLHAN", 410, 80, 80)] },
    ];
    eq(fieldRows(lines), [
      ["(B) TESCİL"],
      ["(C.ı.2jAD1", "DİLHAN"],
    ]);
  });

  await check("a page without printed codes keeps its printed rows", async () => {
    const lines = [{ words: [word("HELLO", 0, 0), word("123", 200, 0)] }];
    eq(fieldRows(lines), [["HELLO", "123"]]);
  });

  await check("printed text with no label above it keeps a line of its own", async () => {
    const lines = [
      { words: [word("T.C.", 0, 0, 40), word("KİMLİK", 50, 0, 60)] },
      { words: [word("(A)", 0, 40), word("PLAKA", 70, 40, 80)] },
      { words: [word("34TEST123", 20, 80, 110)] },
    ];
    eq(fieldRows(lines), [["T.C. KİMLİK"], ["(A) PLAKA", "34TEST123"]]);
  });

  await check("the saved text puts each box in its own tab column", async () => {
    const dir = tmpDir();
    const outFile = path.join(tmpDir(), "OCRScans.txt");
    const { watcher } = makeWatcher(dir, {
      outFile,
      recognize: async () => [
        {
          texts: [
            {
              language: "tr-TR",
              text: "(A) PLAKA 34TEST123",
              lines: [
                {
                  text: "(A) PLAKA",
                  words: [
                    { text: "(A)", x: 0, y: 0, width: 40, height: 30 },
                    { text: "PLAKA", x: 50, y: 0, width: 80, height: 30 },
                  ],
                },
                {
                  text: "34TEST123",
                  words: [{ text: "34TEST123", x: 300, y: 0, width: 140, height: 30 }],
                },
              ],
            },
          ],
        },
      ],
    });
    watcher.start();
    fs.writeFileSync(path.join(dir, "a.jpg"), "a");
    await until(
      () => fs.existsSync(outFile) && fs.readFileSync(outFile, "utf8").includes("\t"),
      4000,
      "the tab separated text"
    );
    eq(fs.readFileSync(outFile, "utf8"), "(A) PLAKA\t34TEST123");
    watcher.stop();
  });

  await check("a failed OCR is logged and the next scan is still read", async () => {
    const dir = tmpDir();
    const seen = [];
    const { watcher, log } = makeWatcher(dir, {
      recognize: async (file) => {
        seen.push(path.basename(file));
        if (seen.length === 1) throw new Error("engine broke");
        return [{ texts: [{ language: "tr-TR", text: "SECOND" }] }];
      },
    });
    watcher.start();
    fs.writeFileSync(path.join(dir, "a.jpg"), "a");
    await until(() => seen.length === 1, 4000, "first OCR");
    fs.writeFileSync(path.join(dir, "b.jpg"), "b");
    await until(() => log.lines.some((l) => l.includes("SECOND")), 4000, "second OCR");
    ok(log.lines.some((l) => l.includes("engine broke")), "failure not logged");
    watcher.stop();
  });

  await check("the prepared picture is what the OCR reads and what the scan carries", async () => {
    const dir = tmpDir();
    const prepared = {
      image: Buffer.from("fake-jpeg"),
      base64: "ZmFrZS1qcGVn",
      width: 816,
      height: 564,
      plan: {
        angle: 270,
        turn: 270,
        tilt: 0.2,
        width: 816,
        height: 564,
        orientation: "jsqr",
        qrText: "TEST-QR",
        aspect: 1.447,
      },
    };
    const calls = [];
    const seen = [];
    const log = recorder();
    const watcher = new ScanWatcher({
      dir,
      log,
      settleMs: 60,
      prepare: async () => prepared,
      recognize: async (file, opts) => {
        calls.push(opts);
        return [{ texts: [{ language: "tr-TR", text: "HELLO 123" }] }];
      },
      onScan: (scan) => seen.push(scan),
    });
    watcher.start();
    fs.writeFileSync(path.join(dir, "scan.jpg"), "new scan");
    await until(() => seen.length === 1, 4000, "the scan");
    ok(calls[0] === prepared, "the OCR was not handed the prepared picture");
    eq(seen[0].picture, "ZmFrZS1qcGVn", "the straightened picture must travel with the scan");
    eq(seen[0].oriented.orientation, "jsqr", "the plan must travel with the scan");
    ok(log.lines.some((l) => l.includes("straightened")), "the straightening was not logged");
    watcher.stop();
  });

  await check("a split plan is logged and the panels are what the OCR reads", async () => {
    const dir = tmpDir();
    const prepared = {
      image: Buffer.from("whole-jpeg"),
      base64: "d2hvbGUtally",
      width: 816,
      height: 564,
      images: [Buffer.from("left-jpeg"), Buffer.from("right-jpeg")],
      sections: ["left", "right"],
      plan: {
        angle: 0,
        turn: 0,
        tilt: 0,
        width: 816,
        height: 564,
        orientation: "jsqr",
        split: { ok: true, cut: 407, spineWidth: 28 },
      },
    };
    const calls = [];
    const seen = [];
    const log = recorder();
    const watcher = new ScanWatcher({
      dir,
      log,
      settleMs: 60,
      prepare: async () => prepared,
      recognize: async (file, opts) => {
        calls.push(opts);
        return [
          { section: "left", texts: [{ language: "tr-TR", text: "(A) PLAKA 34TEST123" }] },
          { section: "right", texts: [{ language: "tr-TR", text: "(C.1.1) ADI SOYADI AHMET" }] },
        ];
      },
      onScan: (scan) => seen.push(scan),
    });
    watcher.start();
    fs.writeFileSync(path.join(dir, "split.jpg"), "new scan");
    await until(() => seen.length === 1, 4000, "the scan");
    ok(calls[0] === prepared, "the OCR was handed the prepared panels");
    eq(calls[0].sections, ["left", "right"], "the panel names travel");
    eq(seen[0].picture, "d2hvbGUtally", "the whole page still travels for the scan window");
    eq(seen[0].oriented.split.cut, 407, "the split travels in the scan's plan");
    ok(log.lines.some((l) => l.includes("split at 407px")), "the split was logged");
    watcher.stop();
  });

  await check("a scan the straightener cannot prepare is read as it is", async () => {
    const dir = tmpDir();
    const calls = [];
    const seen = [];
    const log = recorder();
    const watcher = new ScanWatcher({
      dir,
      log,
      settleMs: 60,
      prepare: async () => {
        throw new Error("no decoder");
      },
      recognize: async (file, opts) => {
        calls.push(opts);
        return [{ texts: [{ language: "tr-TR", text: "HELLO 123" }] }];
      },
      onScan: (scan) => seen.push(scan),
    });
    watcher.start();
    fs.writeFileSync(path.join(dir, "scan.jpg"), "new scan");
    await until(() => seen.length === 1, 4000, "the scan");
    eq(calls[0], undefined, "the OCR was handed a picture that was never made");
    eq(seen[0].picture, "", "no picture must travel");
    eq(seen[0].oriented, null, "no plan must travel");
    ok(log.lines.some((l) => l.includes("no decoder")), "the failure was not logged");
    eq(seen[0].warnings && seen[0].warnings[0] && seen[0].warnings[0].code,
      "scan-preprocess-failed", "the failed preparation must travel as a warning");
    watcher.stop();
  });

  await check("a warning from the image preparation travels with the scan", async () => {
    const dir = tmpDir();
    const seen = [];
    const log = recorder();
    const watcher = new ScanWatcher({
      dir,
      log,
      settleMs: 60,
      prepare: async () => ({
        warnings: [
          {
            code: "image-decode",
            message: "The scan image could not be decoded: no decoder",
          },
        ],
      }),
      recognize: async () => [{ texts: [{ language: "tr-TR", text: "HELLO 123" }] }],
      onScan: (scan) => seen.push(scan),
    });
    watcher.start();
    fs.writeFileSync(path.join(dir, "scan.bmp"), "new scan");
    await until(() => seen.length === 1, 4000, "the scan");
    eq(seen[0].warnings.length, 1, "the warning reached the scan");
    eq(seen[0].warnings[0].code, "image-decode", "the warning keeps its code");
    ok(log.lines.some((l) => l.includes("image could not be decoded")), "the warning is logged");
    watcher.stop();
  });

  await check("the certificate's printed words pick a right-way-up read from gibberish", async () => {
    ok(
      scanWordHits("PLAKA 34TEST123 TESCİL TARİHİ ŞASE NMOGXXTTPGAB21401") >= 3,
      "an upright read must find the printed words"
    );
    eq(scanWordHits("TOVTZ8V9dUXX90WN tovızgv oş N0101f 41 9tELT wvpwı"), 0, "gibberish");
    eq(scanWordHits(""), 0, "empty");
  });

  await check("missing languages are worked out from the installed packs", async () => {
    eq(missingOcrLanguages(["bg", "en-US"]), ["tr"]);
    eq(missingOcrLanguages(["tr-TR"]), []);
    eq(missingOcrLanguages([]), ["tr"]);
  });

  await check("nothing is installed when Turkish is present", async () => {
    let installs = 0;
    const result = await ensureOcrLanguages({
      log: recorder(),
      list: async () => ["en-US", "tr-TR"],
      install: async () => installs++,
    });
    eq(installs, 0);
    eq(result.missing, []);
  });

  await check("missing packs are installed and then checked again", async () => {
    let installed = ["bg", "en-US"];
    const asked = [];
    const result = await ensureOcrLanguages({
      log: recorder(),
      list: async () => installed,
      install: async (tags) => {
        asked.push(tags);
        installed = [...installed, "tr-TR"];
        return true;
      },
    });
    eq(asked, [["tr-TR"]]);
    eq(result.missing, []);
  });

  await check("a refused install is reported, not thrown", async () => {
    const log = recorder();
    const result = await ensureOcrLanguages({
      log,
      list: async () => ["en-US"],
      install: async () => {
        throw new Error("The operation was canceled by the user.");
      },
    });
    eq(result.missing, ["tr"]);
    ok(log.lines.some((l) => l.includes("still missing: tr-TR")), "not reported");
  });

  // --- the kiosk's "Start scanning" button: one flatbed page at 200 dpi ------
  await check("a flatbed scan at 200 dpi lands in the scans folder as a kiosk scan", async () => {
    const scansDir = path.join(tmpDir(), "Scans");
    const asked = [];
    const log = recorder();
    const result = await scanFlatbedInto(scansDir, {
      log,
      run: async (env) => {
        asked.push(env);
        const written = path.join(env.SCAN_OUT_DIR, "Scan0001.jpg");
        fs.writeFileSync(written, "fake-jpeg");
        return { ok: true, files: [written], dpi: 200, scanner: "Epson Perfection V39" };
      },
    });
    eq(SCAN_DPI, 200, "the kiosk asks for 200 dpi");
    eq(asked.length, 1, "the scanner was asked once");
    eq(asked[0].SCAN_DEVICE_MODE, "scan", "one page from the flatbed");
    eq(asked[0].SCAN_DPI, "200", "200 dpi is asked of the scanner");
    eq(asked[0].SCAN_SCANNER_ID, "", "no scanner chosen in Settings means automatic");
    ok(result.ok, "the scan failed: " + (result && result.error));
    ok(/^kiosk-\d+\.jpg$/.test(result.name), "the scan is named for the kiosk: " + result.name);
    eq(result.dpi, 200);
    eq(result.scanner, "Epson Perfection V39", "the scanner that answered is reported");
    eq(result.file, path.join(scansDir, result.name), "the file is in the scans folder");
    eq(fs.readFileSync(result.file, "utf8"), "fake-jpeg", "the scanner's picture is what landed");
    ok(!fs.existsSync(asked[0].SCAN_OUT_DIR), "the temporary folder is removed");
    ok(log.lines.some((l) => l.includes("200 dpi")), "the scan is logged at its dpi");
  });

  await check("a scanner BMP is converted to a supported PNG before it lands", async () => {
    const scansDir = path.join(tmpDir(), "Scans");
    const log = recorder();
    let asked = "";
    const result = await scanFlatbedInto(scansDir, {
      log,
      run: async (env) => {
        const written = path.join(env.SCAN_OUT_DIR, "wia-scan.bmp");
        fs.writeFileSync(written, Buffer.concat([Buffer.from("BM"), Buffer.alloc(64)]));
        return { ok: true, files: [written], dpi: 200, scanner: "Epson Perfection V39" };
      },
      convert: async (file) => {
        asked = file;
        return { png: Buffer.from("png-converted-bytes"), width: 12, height: 8, frames: 1 };
      },
    });
    ok(result.ok, "the scan failed: " + (result && result.error));
    ok(asked.endsWith("wia-scan.bmp"), "the BMP picture was the conversion input");
    ok(/^kiosk-\d+\.png$/.test(result.name), "the scan lands as PNG: " + result.name);
    eq(fs.readFileSync(result.file), Buffer.from("png-converted-bytes"), "the converted picture landed");
    ok(log.lines.some((l) => l.includes("BMP") && l.includes("PNG")), "the conversion is logged");
  });

  await check("a scanner picture that cannot be converted is a visible failure", async () => {
    const scansDir = path.join(tmpDir(), "Scans");
    const log = recorder();
    const result = await scanFlatbedInto(scansDir, {
      log,
      run: async (env) => {
        const written = path.join(env.SCAN_OUT_DIR, "wia-scan.bmp");
        fs.writeFileSync(written, Buffer.concat([Buffer.from("BM"), Buffer.alloc(64)]));
        return { ok: true, files: [written], dpi: 200, scanner: "Epson Perfection V39" };
      },
      convert: async () => {
        throw new Error("the decoder is not available");
      },
    });
    eq(result.ok, false, "an unconvertible scan must not look successful");
    ok(result.error.includes("cannot open"), "the kiosk gets a user-readable reason: " + result.error);
    ok(result.error.includes("decoder is not available"), "the decoder reason travels");
    eq(fs.readdirSync(scansDir).length, 0, "nothing unsupported landed in the scans folder");
    ok(log.lines.some((l) => l.includes("could not be converted")), "the failure is logged");
  });

  await check("the scanner chosen in Settings is asked of the scanner", async () => {
    const scansDir = path.join(tmpDir(), "Scans");
    const asked = [];
    const result = await scanFlatbedInto(scansDir, {
      scanner: "\\\\?\\usb#vid_04b8&pid_0110#58363430343437351#{6bdd1fc6-810f-11d0-bec7-08002be2092f}",
      log: recorder(),
      run: async (env) => {
        asked.push(env);
        const written = path.join(env.SCAN_OUT_DIR, "Scan0001.jpg");
        fs.writeFileSync(written, "fake-jpeg");
        return { ok: true, files: [written], dpi: 200, scanner: "Epson Perfection V39" };
      },
    });
    ok(result.ok, "the scan failed: " + (result && result.error));
    eq(
      asked[0].SCAN_SCANNER_ID,
      "\\\\?\\usb#vid_04b8&pid_0110#58363430343437351#{6bdd1fc6-810f-11d0-bec7-08002be2092f}",
      "the chosen scanner's device id travels to the scanner script"
    );
  });

  await check("the scanner list carries ids and names", async () => {
    const scanners = await listScanners({
      run: async (env) => {
        eq(env.SCAN_DEVICE_MODE, "list", "the script was asked for the list");
        return {
          ok: true,
          scanners: [
            { id: "scan-1", name: "Epson Perfection V39" },
            { id: "scan-2", name: "Brother ADS-1700W" },
          ],
        };
      },
      runWia: async () => ({ ok: true, scanners: [] }),
    });
    eq(
      scanners,
      [
        { id: "scan-1", name: "Epson Perfection V39" },
        { id: "scan-2", name: "Brother ADS-1700W" },
      ],
      "the picker needs the id to store and the name to show"
    );
  });

  await check("scanners only the WIA fallback sees are listed after the Windows ones", async () => {
    const asked = [];
    const scanners = await listScanners({
      run: async () => ({
        ok: true,
        scanners: [{ id: "scan-1", name: "Epson Perfection V39" }],
      }),
      runWia: async (env) => {
        asked.push(env);
        return {
          ok: true,
          scanners: [
            { id: "SWD\\EsclUsb\\{canon}", name: "Canon MF410 Series" },
            { id: "scan-1", name: "Epson Perfection V39" },
          ],
        };
      },
    });
    eq(asked[0].SCAN_DEVICE_MODE, "list", "the WIA fallback was asked for its list");
    eq(
      scanners,
      [
        { id: "scan-1", name: "Epson Perfection V39" },
        { id: "wia:SWD\\EsclUsb\\{canon}", name: "Canon MF410 Series" },
      ],
      "the fallback scanner is prefixed and a scanner both paths see is listed once"
    );
  });

  await check("a missing WIA fallback still leaves the Windows scanners listed", async () => {
    const scanners = await listScanners({
      run: async () => ({
        ok: true,
        scanners: [{ id: "scan-1", name: "Epson Perfection V39" }],
      }),
      runWia: async () => {
        throw new Error("The WIA script failed.");
      },
    });
    eq(
      scanners,
      [{ id: "scan-1", name: "Epson Perfection V39" }],
      "the WIA fallback is optional"
    );
  });

  await check("the scans folder is created when the flatbed scan is the first one", async () => {
    const scansDir = path.join(tmpDir(), "Scans");
    const result = await scanFlatbedInto(scansDir, {
      log: recorder(),
      run: async (env) => {
        const written = path.join(env.SCAN_OUT_DIR, "Scan.png");
        fs.writeFileSync(written, "png-bytes");
        return { ok: true, files: [written] };
      },
    });
    ok(result.ok, "the scan failed: " + (result && result.error));
    ok(fs.statSync(scansDir).isDirectory(), "the folder was not created");
    ok(/^kiosk-\d+\.png$/.test(result.name), "the scanner's own extension is kept: " + result.name);
    eq(result.dpi, 200, "the asked dpi is reported when the scanner did not say");
  });

  await check("a scanner failure is reported to the kiosk, not thrown", async () => {
    const scansDir = path.join(tmpDir(), "Scans");
    const result = await scanFlatbedInto(scansDir, {
      log: recorder(),
      run: async () => {
        throw new Error("No scanner was found on this computer.");
      },
      runWia: async () => {
        throw new Error("No scanner was found on this computer.");
      },
    });
    eq(result.ok, false, "a failure must not look like a scan");
    ok(result.error.includes("No scanner"), "the scanner's reason travels: " + result.error);
    eq(fs.readdirSync(scansDir).length, 0, "nothing landed in the scans folder");
  });

  await check("a scan falls back to WIA when the Windows scanner API has no scanner", async () => {
    const scansDir = path.join(tmpDir(), "Scans");
    const wiaAsked = [];
    const result = await scanFlatbedInto(scansDir, {
      log: recorder(),
      run: async () => {
        throw new Error("No scanner was found on this computer.");
      },
      runWia: async (env) => {
        wiaAsked.push(env);
        const written = path.join(env.SCAN_OUT_DIR, "wia-scan.jpg");
        fs.writeFileSync(written, "wia-jpeg");
        return { ok: true, files: [written], dpi: 300, scanner: "Canon MF410 Series" };
      },
    });
    ok(result.ok, "the WIA scan failed: " + (result && result.error));
    eq(wiaAsked.length, 1, "the WIA fallback ran once");
    eq(wiaAsked[0].SCAN_SCANNER_ID, "", "no scanner chosen in Settings means automatic");
    eq(wiaAsked[0].SCAN_DPI, "200", "the asked resolution still travels");
    ok(/^kiosk-\d+\.jpg$/.test(result.name), "the fallback scan is named for the kiosk: " + result.name);
    eq(result.dpi, 300, "the resolution the scanner used is reported");
    eq(result.scanner, "Canon MF410 Series", "the fallback scanner is named");
    eq(fs.readFileSync(result.file, "utf8"), "wia-jpeg", "the picture landed in the scans folder");
  });

  await check("a wia: scanner id asks the WIA fallback directly", async () => {
    const scansDir = path.join(tmpDir(), "Scans");
    const wiaAsked = [];
    let wsdAsked = 0;
    const result = await scanFlatbedInto(scansDir, {
      scanner: "wia:SWD\\EsclUsb\\{885cc387-ecf2-5902-875d-368ab57de000}",
      log: recorder(),
      run: async () => {
        wsdAsked++;
        return { ok: true, files: [], dpi: 200 };
      },
      runWia: async (env) => {
        wiaAsked.push(env);
        const written = path.join(env.SCAN_OUT_DIR, "wia-scan.jpg");
        fs.writeFileSync(written, "wia-jpeg");
        return { ok: true, files: [written], dpi: 300, scanner: "Canon MF410 Series" };
      },
    });
    ok(result.ok, "the WIA scan failed: " + (result && result.error));
    eq(wsdAsked, 0, "the Windows scanner API is not asked for a wia: scanner");
    eq(
      wiaAsked[0].SCAN_SCANNER_ID,
      "SWD\\EsclUsb\\{885cc387-ecf2-5902-875d-368ab57de000}",
      "the wia: prefix is stripped before the id reaches the WIA script"
    );
  });

  await check("a scanner that is present but failed is not retried through WIA", async () => {
    const scansDir = path.join(tmpDir(), "Scans");
    let wiaAsked = 0;
    const result = await scanFlatbedInto(scansDir, {
      log: recorder(),
      run: async () => {
        throw new Error("The scanner is busy. Wait a moment and try again.");
      },
      runWia: async () => {
        wiaAsked++;
        return { ok: true, files: [] };
      },
    });
    eq(result.ok, false, "the failure stays a failure");
    eq(wiaAsked, 0, "only a missing flatbed scanner falls through to WIA");
  });

  await check("the WIA fallback script uses the stream-based transfer", () => {
    const source = fs.readFileSync(path.join(ROOT, "src", "scans.js"), "utf8");
    ok(source.includes('export const WIA_SCANNER_PREFIX = "wia:";'), "the wia: prefix is exported");
    ok(
      source.includes("IWiaDataTransfer") && source.includes("idtGetBandedData"),
      "the banded transfer is the one used"
    );
    ok(
      source.includes("IWiaDataCallback") && source.includes("BandCallback"),
      "the callback collects the bands"
    );
    ok(source.includes("AppliesValue") || source.includes("AllowsValue"), "capabilities are respected");
    ok(source.includes("runPowerShellScript"), "the big script runs from a temp file");
  });

  await check("a scan with no picture (or a path outside the scanner's folder) is not moved in", async () => {
    const scansDir = path.join(tmpDir(), "Scans");
    const outside = path.join(tmpDir(), "elsewhere.jpg");
    fs.writeFileSync(outside, "not-the-scanners");
    for (const files of [[], [outside]]) {
      const result = await scanFlatbedInto(scansDir, {
        log: recorder(),
        run: async () => ({ ok: true, files }),
      });
      eq(result.ok, false, `files ${JSON.stringify(files)} must not be accepted`);
    }
    ok(fs.existsSync(outside), "a file outside the temp folder must not be moved");
    eq(fs.readdirSync(scansDir).length, 0, "nothing landed in the scans folder");
  });

  if (process.platform === "win32") {
    await check("the Windows scanner bridge runs the device query", async () => {
      // No scanner has to be attached: with none the list is simply empty. The
      // check is that the script's WinRT scanner types load and the query
      // answers (see SCAN_SCRIPT in src/scans.js).
      const names = await listScanners();
      ok(
        Array.isArray(names) && names.every((scanner) => typeof scanner.name === "string"),
        "the scanner list is not a list of { id, name }"
      );
    });
  }

  if (process.platform === "win32") {
    const sample = generatedSample();
    await check("the real Windows OCR reads a generated scan", async () => {
      const pages = await recognizeFile(sample);
      eq(pages.length, 1, "page count");
      const text = pages[0].texts.map((t) => t.text).join("\n");
      ok(/TOYOTA/i.test(text), "the make was not read");
      // The row of the box holding the plate is rebuilt with label and value,
      // and no confidence column is left in the saved text.
      const saved = pageText(pages[0]);
      const plateRow = saved.split("\n").find((line) => line.includes("PLAKA"));
      ok(
        plateRow && plateRow.replace(/\s+/g, "").toUpperCase().includes("34TEST123"),
        "the plate row was not rebuilt"
      );
      ok(!saved.includes("%"), "a confidence was left in the text");
    });

    await check("a picture kept in memory is read instead of the file", async () => {
      const bytes = fs.readFileSync(sample);
      const pages = await recognizeFile("not-a-real-file.jpg", { image: bytes });
      eq(pages.length, 1, "page count");
      const text = pages[0].texts.map((t) => t.text).join("\n");
      ok(/TOYOTA/i.test(text), "the picture in memory was not read");
    });

    await check("several pictures kept in memory are read as pages, one each", async () => {
      const bytes = fs.readFileSync(sample);
      const pages = await recognizeFile("not-a-real-file.jpg", {
        images: [bytes, bytes],
        sections: ["left", "right"],
      });
      eq(pages.length, 2, "one page per picture");
      eq(pages.map((page) => page.section), ["left", "right"], "pages tagged by section");
      for (const page of pages) {
        const text = page.texts.map((t) => t.text).join("\n");
        ok(/TOYOTA/i.test(text), "a picture in memory was not read");
      }
    });
  } else {
    console.log("  SKIP  the real Windows OCR check (needs Windows)");
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
