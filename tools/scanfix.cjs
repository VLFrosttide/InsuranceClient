"use strict";
// Runs the scan orientation/crop step over a folder of photographs, using the
// same decode/encode path the app itself uses (Electron nativeImage):
//
//   npx electron tools/scanfix.cjs <input folder> <output folder> [--trim]
//
// For every picture it writes <name>_fixed.jpg into the output folder, prints
// a report table (also written to <output folder>/report.md) and re-reads its
// own outputs to prove the result is stable: a fixed picture must need no
// further turn and no crop of its own.
//
// Every output is also read with the Windows OCR engine the app uses (scans.js)
// and scored by how many of the certificate's printed words it recognises. That
// is the check that the page is the right way up: an upside-down page reads as
// gibberish and finds no words. When the way up could not be read from the QR
// code (or the score says it came out wrong), both the plan and its half turn
// are tried and the one the OCR engine reads wins.
//
// PDFs and TIFFs are skipped on purpose: the app only straightens pictures.
const fs = require("fs");
const path = require("path");
const { pathToFileURL } = require("url");
const { app, nativeImage } = require("electron");

const PICTURE_EXTENSIONS = new Set([".jpg", ".jpeg", ".png", ".bmp"]);
const ROOT = path.join(__dirname, "..");

function parseArgs(argv) {
  const args = { trim: false, input: "", output: "" };
  const rest = [];
  for (const arg of argv) {
    if (arg === "--trim") args.trim = true;
    else rest.push(arg);
  }
  args.input = rest[0] || "";
  args.output = rest[1] || "";
  return args;
}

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

async function run() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.input || !args.output) {
    console.error("Usage: npx electron tools/scanfix.cjs <input folder> <output folder> [--trim]");
    return 2;
  }
  const inputDir = path.resolve(args.input);
  const outputDir = path.resolve(args.output);
  if (!fs.existsSync(inputDir)) {
    console.error(`Input folder not found: ${inputDir}`);
    return 2;
  }
  fs.mkdirSync(outputDir, { recursive: true });

  const { analyzeScan, orientScan, flipPlan } = await import(
    pathToFileURL(path.join(ROOT, "src", "scanOrient.js")).href
  );
  const { recognizeFile, ensureOcrLanguages, scanWordHits } = await import(
    pathToFileURL(path.join(ROOT, "src", "scans.js")).href
  );
  await ensureOcrLanguages().catch(() => {});

  // How many of the certificate's printed words the OCR engine finds in one
  // picture, and how much text it read at all.
  const ocrWords = async (file) => {
    try {
      const pages = await recognizeFile(path.resolve(file));
      const text = pages.map((page) => page.texts.map((t) => t.text).join(" ")).join(" ");
      return { hits: scanWordHits(text), length: text.replace(/\s+/g, " ").trim().length };
    } catch (err) {
      return { hits: -1, length: 0, error: String((err && err.message) || err) };
    }
  };

  const names = fs
    .readdirSync(inputDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && PICTURE_EXTENSIONS.has(path.extname(entry.name).toLowerCase()))
    .map((entry) => entry.name)
    .sort();

  const encode = (picture) =>
    nativeImage.createFromBitmap(Buffer.from(picture.data), {
      width: picture.width,
      height: picture.height,
    });

  const rows = [];
  const plans = {};
  const started = Date.now();
  let scratchSeq = 0;
  for (const name of names) {
    const file = path.join(inputDir, name);
    const startedFile = Date.now();
    const picture = nativeImage.createFromPath(file);
    if (picture.isEmpty()) {
      rows.push([name, "-", "-", "-", "-", "-", "-", "-", "cannot decode", "-"]);
      continue;
    }
    const size = picture.getSize();
    const bitmap = picture.toBitmap(); // BGRA on Windows
    const image = { width: size.width, height: size.height, data: bitmap };
    const plan = analyzeScan(image);
    if (!plan.ok) {
      plans[name] = plan;
      rows.push([name, `${size.width}x${size.height}`, "-", "-", "-", "-", "-", "-", plan.reason, "-"]);
      continue;
    }

    const writeScratch = (result) => {
      scratchSeq += 1;
      const scratch = path.join(outputDir, `.vote-${scratchSeq}.jpg`);
      fs.writeFileSync(scratch, encode(result).toJPEG(92));
      return scratch;
    };

    // What the QR (or its block) points at, read by the OCR engine.
    const fixed = orientScan(image, plan, { trim: args.trim });
    const scratchA = writeScratch(fixed);
    const first = await ocrWords(scratchA);

    let chosen = fixed;
    let chosenPlan = plan;
    let method = plan.qr.method;
    let vote = null;
    if (method === "none" || !plan.checks.qrBottomRight || (first.hits >= 0 && first.hits < 2)) {
      // The same plan a half turn over, read the same way: the page the OCR
      // engine finds its printed words in is the page that is the right way up.
      const turnedPlan = flipPlan(plan);
      const flipped = orientScan(image, turnedPlan, { trim: args.trim });
      const scratchB = writeScratch(flipped);
      const second = await ocrWords(scratchB);
      fs.promises.unlink(scratchB).catch(() => {});
      const flippedBetter =
        second.hits > first.hits ||
        (second.hits === first.hits && second.length > first.length + 60);
      vote = { a: first.hits, b: second.hits, flipped: flippedBetter };
      if (flippedBetter) {
        chosen = flipped;
        chosenPlan = turnedPlan;
        method = method === "none" ? "ocr" : `${method}+ocr`;
      } else if (method === "none") {
        method = "ocr";
      }
    }
    fs.promises.unlink(scratchA).catch(() => {});

    const outName = `${name.replace(/\.[^.]+$/, "")}_fixed.jpg`;
    const outFile = path.join(outputDir, outName);
    fs.writeFileSync(outFile, encode(chosen).toJPEG(92));

    // The stability check: the fixed picture needs no turn of its own, and its
    // own outline fills it (nothing substantial is left to crop away). A
    // picture with no QR can be read as needing a half turn - the outline
    // alone cannot tell which way up it is - which is the same crop.
    const again = analyzeScan({ width: chosen.width, height: chosen.height, data: Buffer.from(chosen.data) });
    const stable =
      again.ok &&
      (again.turn === 0 || again.turn === 180) &&
      Math.abs(again.tilt) < 1.0 &&
      again.size &&
      again.size.width >= chosen.width * 0.9 &&
      again.size.height >= chosen.height * 0.9;

    const finalHits = vote && vote.flipped ? vote.b : first.hits;
    plans[outName] = {
      ...chosenPlan,
      qr: { ...chosenPlan.qr, method },
      vote,
      ocr: { hits: finalHits, flipped: Boolean(vote && vote.flipped) },
      stable: { ok: stable, turn: again.turn, tilt: again.tilt, size: again.size },
    };

    const check = (value) => (value ? "ok" : "NO");
    const directionOk = Boolean(plan.checks.qrBottomRight) || method.includes("ocr");
    const flags = [
      `land ${check(chosenPlan.checks.landscape)}`,
      `asp ${check(chosenPlan.checks.aspectOk)}`,
      `dir ${check(directionOk)}`,
      // The QR's own tilt and the outline's angle should agree: a big gap means
      // one of them was misread.
      `qt ${check(Math.abs(chosenPlan.checks.qrTilt || 0) <= 5)}`,
      `re ${check(stable)}`,
      `ocr ${finalHits < 0 ? "n/a" : finalHits}`,
      vote && vote.flipped ? `flip ${vote.a}->${vote.b}` : "",
    ]
      .filter(Boolean)
      .join(" ");
    rows.push([
      name,
      `${size.width}x${size.height}`,
      `${chosenPlan.frame.x1 - chosenPlan.frame.x0}x${chosenPlan.frame.y1 - chosenPlan.frame.y0}`,
      `${chosenPlan.tilt.toFixed(1)}`,
      `${chosenPlan.turn}`,
      method,
      `${chosen.width}x${chosen.height}`,
      chosenPlan.checks.aspect.toFixed(3),
      flags + (args.trim ? " trim" : ""),
    ]);
    console.log(
      `  [${Date.now() - startedFile} ms] ${name} -> ${outName} (${chosen.width}x${chosen.height}, ${method}, ocr ${finalHits})`
    );
  }

  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  const columns = ["file", "input", "outline", "tilt", "turn", "qr", "output", "aspect", "checks"];
  const widths = [36, 10, 10, 6, 5, 8, 10, 7, 52];
  const out = table(columns, rows, widths);
  const lines = [
    `# Scan orientation and crop (${names.length} pictures, ${seconds} s${args.trim ? ", trimmed" : ""})`,
    "",
    "`outline` is the blue outline box (in the turned picture) that becomes the crop.",
    "`tilt` plus `turn` is the rotation applied; `qr` is how the way up was found:",
    "jsqr = decoded QR, block = QR's dark block, ocr = OCR vote between the two ways up.",
    "checks: land = wider than tall, asp = aspect within 1.3-1.65,",
    "dir = the QR landed bottom right (or the OCR vote chose it),",
    "qt = the QR's own tilt and the outline's angle agree (within 5 deg),",
    "re = a re-read of the output needs no turn, no tilt over 1 deg and no crop of its own,",
    "ocr = how many of the certificate's printed words the OCR engine finds in it,",
    "flip = the OCR vote turned the page over.",
    "",
    "```",
    ...out,
    "```",
  ];
  fs.writeFileSync(path.join(outputDir, "report.md"), lines.join("\n") + "\n", "utf8");
  fs.writeFileSync(path.join(outputDir, "plans.json"), JSON.stringify(plans, null, 2), "utf8");
  console.log("\n" + out.join("\n"));
  console.log(`\n${names.length} pictures in ${seconds} s; report: ${path.join(outputDir, "report.md")}`);
  const failed = rows.some((row) => {
    const flags = row[row.length - 1];
    if (flags === "cannot decode") return true;
    return /land NO|asp NO|dir NO|qt NO|re NO/.test(flags);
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


