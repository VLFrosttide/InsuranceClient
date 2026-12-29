"use strict";

// Node test for the scan image normalisation (/scanImage.js): the formats
// Electron cannot open are converted to PNG in memory before the scan
// straightening and OCR see them.
//
// Run with:  node test/client/scanImage.test.cjs   (or: npm test)

const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");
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

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "scan-image-test-"));

// A small real picture in both formats, made with the same Windows imaging
// stack the app's converter uses. No customer scan is kept in the repository.
function generatedPictures(dir) {
  const bmp = path.join(dir, "sample.bmp");
  const png = path.join(dir, "sample.png");
  const quote = (value) => "'" + String(value).replace(/'/g, "''") + "'";
  const script = [
    "Add-Type -AssemblyName System.Drawing",
    "$bmp = New-Object System.Drawing.Bitmap -ArgumentList 40, 24",
    "$g = [System.Drawing.Graphics]::FromImage($bmp)",
    "$g.Clear([System.Drawing.Color]::White)",
    "$g.FillRectangle([System.Drawing.Brushes]::Navy, 4, 4, 20, 10)",
    "$g.Dispose()",
    `$bmp.Save(${quote(bmp)}, [System.Drawing.Imaging.ImageFormat]::Bmp)`,
    `$bmp.Save(${quote(png)}, [System.Drawing.Imaging.ImageFormat]::Png)`,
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
  return { bmp, png };
}

// Electron's nativeImage opens PNG/JPEG only; this fake behaves the same way
// for the purposes of the module and reads the PNG header for its dimensions.
function fakeNativeImage() {
  const seen = [];
  return {
    seen,
    createFromBuffer(bytes) {
      const png =
        bytes.length >= 24 &&
        bytes[0] === 0x89 &&
        bytes[1] === 0x50 &&
        bytes[2] === 0x4e &&
        bytes[3] === 0x47;
      seen.push(png ? "png" : "other");
      if (!png) {
        return { isEmpty: () => true, getSize: () => ({ width: 0, height: 0 }), toBitmap: () => Buffer.alloc(0) };
      }
      const width = bytes.readUInt32BE(16);
      const height = bytes.readUInt32BE(20);
      return {
        isEmpty: () => false,
        getSize: () => ({ width, height }),
        toBitmap: () => Buffer.alloc(width * height * 4),
      };
    },
  };
}

// Never let a stuck test hang `npm test`.
setTimeout(() => {
  console.error("scan image tests timed out");
  process.exit(1);
}, 120000).unref();

(async () => {
  const {
    scanImageFormat,
    convertScanImageToPng,
    decodeScanImage,
  } = await import(pathToFileURL(path.join(ROOT, "src", "scanImage.js")).href);

  await check("pictures are recognised by their bytes, not their name", async () => {
    eq(scanImageFormat(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), "png");
    eq(scanImageFormat(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), "jpeg");
    eq(scanImageFormat(Buffer.from("BM", "ascii")), "bmp");
    eq(scanImageFormat(Buffer.from([0x49, 0x49, 0x2a, 0x00])), "tiff");
    eq(scanImageFormat(Buffer.from([0x4d, 0x4d, 0x00, 0x2a])), "tiff");
    eq(scanImageFormat(Buffer.from("not a picture")), "unknown");
  });

  await check("a BMP picture is converted to PNG losslessly in memory", async () => {
    const dir = tmpDir();
    const { bmp } = generatedPictures(dir);
    const result = await convertScanImageToPng(bmp);
    eq(result.png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a", "PNG signature");
    eq(result.width, 40, "width");
    eq(result.height, 24, "height");
    eq(result.frames, 1, "one frame");
  });

  await check("a BMP scan is decoded for preprocessing despite nativeImage not opening BMP", async () => {
    const dir = tmpDir();
    const { bmp } = generatedPictures(dir);
    const fake = fakeNativeImage();
    let conversions = 0;
    const decoded = await decodeScanImage(bmp, fake, {
      convert: async (file, options) => {
        conversions += 1;
        return convertScanImageToPng(file, options);
      },
    });
    eq(conversions, 1, "the BMP went through the converter");
    eq(decoded.sourceFormat, "bmp", "the original format is reported");
    eq(decoded.converted, true, "the conversion is reported");
    eq(decoded.width, 40, "decoded width");
    eq(decoded.height, 24, "decoded height");
    eq(decoded.data.length, 40 * 24 * 4, "BGRA pixels for the rest of the pipeline");
    ok(fake.seen.includes("png"), "the converter output was opened by the native decoder");
  });

  await check("a PNG scan is decoded directly and never converted", async () => {
    const dir = tmpDir();
    const { png } = generatedPictures(dir);
    const fake = fakeNativeImage();
    let conversions = 0;
    const decoded = await decodeScanImage(png, fake, {
      convert: async () => {
        conversions += 1;
        throw new Error("must not convert a PNG");
      },
    });
    eq(conversions, 0, "no needless conversion");
    eq(decoded.sourceFormat, "png", "PNG format");
    eq(decoded.converted, false, "not converted");
    eq(decoded.width, 40, "decoded width");
  });

  await check("a picture no decoder can open reports the real reason", async () => {
    const dir = tmpDir();
    const file = path.join(dir, "broken.bmp");
    fs.writeFileSync(file, Buffer.concat([Buffer.from("BM"), Buffer.alloc(64)]));
    const fake = fakeNativeImage();
    let error = null;
    try {
      await decodeScanImage(file, fake, {
        convert: async () => {
          throw new Error("the decoder is not available");
        },
      });
    } catch (err) {
      error = err;
    }
    ok(error, "the failure must reject");
    ok(error.message.includes("BMP scan image could not be decoded"), "the format is named");
    ok(error.message.includes("the decoder is not available"), "the cause travels");
  });

  console.log(`\nscanImage: ${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
})();
