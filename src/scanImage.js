"use strict";
// Decodes the pictures scanners and phone cameras produce into the BGRA pixel
// form the rest of the scan pipeline uses (nativeImage.toBitmap()).
//
// Electron's nativeImage only decodes PNG and JPEG. Scanners also write BMP
// (and WIA can return TIFF), so those formats are converted to PNG with the
// Windows imaging stack first. The conversion is lossless and stays in memory:
// nothing is written next to the original scan.
//
// No Electron import: the caller passes its `nativeImage`, so plain Node tests
// can exercise the format detection and the Windows conversion.

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export const SCAN_IMAGE_FORMATS = new Set(["jpeg", "png"]);

const CONVERT_TIMEOUT_MS = 60 * 1000;

// Reads the magic number, not the extension: a scanner can name a BMP ".jpg".
export function scanImageFormat(bytes) {
  const data = Buffer.from(bytes || []);
  if (
    data.length >= 8 &&
    data[0] === 0x89 &&
    data[1] === 0x50 &&
    data[2] === 0x4e &&
    data[3] === 0x47 &&
    data[4] === 0x0d &&
    data[5] === 0x0a &&
    data[6] === 0x1a &&
    data[7] === 0x0a
  ) {
    return "png";
  }
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) {
    return "jpeg";
  }
  if (data.length >= 2 && data[0] === 0x42 && data[1] === 0x4d) return "bmp";
  if (
    data.length >= 4 &&
    ((data[0] === 0x49 && data[1] === 0x49 && data[2] === 0x2a && data[3] === 0x00) ||
      (data[0] === 0x4d && data[1] === 0x4d && data[2] === 0x00 && data[3] === 0x2a))
  ) {
    return "tiff";
  }
  return "unknown";
}

function powershellPath() {
  const root = process.env.SystemRoot || "C:\\Windows";
  return path.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
}

const encode = (script) => Buffer.from(script, "utf16le").toString("base64");

// Runs in Windows PowerShell 5.1 (System.Drawing/GDI+ is available there).
// The file path travels in the environment, never in the script text. The
// first line is metadata, the second is the PNG base64 (one unwrapped line).
const CONVERT_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try {
  Add-Type -AssemblyName System.Drawing
  $image = [System.Drawing.Image]::FromFile($env:SCAN_IMAGE_FILE)
  try {
    $frames = 1
    try { $frames = [int]$image.GetFrameCount([System.Drawing.Imaging.FrameDimension]::Page) } catch { $frames = 1 }
    $stream = New-Object System.IO.MemoryStream
    try {
      $image.Save($stream, [System.Drawing.Imaging.ImageFormat]::Png)
      $meta = @{ width = [int]$image.Width; height = [int]$image.Height; frames = $frames }
      [Console]::Out.WriteLine('SCAN_IMAGE_META ' + (ConvertTo-Json -InputObject $meta -Compress))
      [Console]::Out.WriteLine([Convert]::ToBase64String($stream.ToArray()))
    } finally {
      $stream.Dispose()
    }
  } finally {
    $image.Dispose()
  }
} catch {
  $inner = $_.Exception
  while ($inner.InnerException) { $inner = $inner.InnerException }
  [Console]::Error.WriteLine([string]$inner.Message)
  exit 1
}
`;

/**
 * Convert one picture of any format System.Drawing reads (BMP, TIFF, ...) to
 * PNG bytes in memory. Resolves { png, width, height, frames }.
 */
export function convertScanImageToPng(file, { timeoutMs = CONVERT_TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(
        powershellPath(),
        ["-NoProfile", "-NonInteractive", "-EncodedCommand", encode(CONVERT_SCRIPT)],
        {
          env: { ...process.env, SCAN_IMAGE_FILE: String(file || "") },
          windowsHide: true,
        }
      );
    } catch (err) {
      reject(err);
      return;
    }
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(value);
    };
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        // Already gone.
      }
      finish(reject, new Error("Decoding the scan image timed out."));
    }, timeoutMs);
    child.stdout.setEncoding("utf8").on("data", (chunk) => (stdout += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk) => (stderr += chunk));
    child.on("error", (err) => finish(reject, err));
    child.on("close", (code) => {
      if (settled) return;
      const lines = stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
      const metaLine = lines.find((line) => line.startsWith("SCAN_IMAGE_META "));
      const imageLine = lines.find(
        (line) => line !== metaLine && /^[A-Za-z0-9+/=]+$/.test(line)
      );
      if (code !== 0 || !metaLine || !imageLine) {
        const reason = stderr.trim() || lines.join(" ").trim();
        finish(
          reject,
          new Error(reason || `The picture could not be converted (exit ${code}).`)
        );
        return;
      }
      try {
        const meta = JSON.parse(metaLine.slice("SCAN_IMAGE_META ".length));
        const png = Buffer.from(imageLine, "base64");
        if (!png.length) throw new Error("The picture conversion returned no data.");
        finish(resolve, {
          png,
          width: Number(meta && meta.width) || 0,
          height: Number(meta && meta.height) || 0,
          frames: Math.max(1, Number(meta && meta.frames) || 1),
        });
      } catch (err) {
        finish(reject, err);
      }
    });
  });
}

/**
 * Read any scanned picture into { width, height, data, sourceFormat, converted,
 * frames }. `data` is nativeImage's BGRA bitmap, ready for scanOrient /
 * scanSplit / scanPanels. `nativeImage` is injected (Electron's in the app) so
 * this module stays usable from plain Node tests.
 */
export async function decodeScanImage(
  file,
  nativeImage,
  { convert = convertScanImageToPng, timeoutMs } = {}
) {
  if (!nativeImage || typeof nativeImage.createFromBuffer !== "function") {
    throw new Error("No image decoder is available.");
  }
  let bytes;
  try {
    bytes = await fs.promises.readFile(file);
  } catch (err) {
    throw new Error(`The scan file could not be read: ${(err && err.message) || err}`);
  }
  if (!bytes.length) throw new Error("The scan image is empty.");
  const sourceFormat = scanImageFormat(bytes);
  let converted = false;
  let frames = 1;

  const decode = (data) => {
    try {
      const image = nativeImage.createFromBuffer(data);
      if (!image || image.isEmpty()) return null;
      const size = image.getSize();
      if (!size || !(size.width > 0) || !(size.height > 0)) return null;
      return { width: size.width, height: size.height, data: image.toBitmap() };
    } catch {
      return null;
    }
  };

  let pixels = SCAN_IMAGE_FORMATS.has(sourceFormat) ? decode(bytes) : null;
  if (!pixels) {
    // BMP/TIFF (and a JPEG/PNG Electron happens not to decode) go through the
    // Windows imaging stack. This is also the fallback for a decoder error.
    let result;
    try {
      result = await convert(file, timeoutMs ? { timeoutMs } : undefined);
    } catch (err) {
      const label = sourceFormat === "unknown" ? "unknown format" : sourceFormat.toUpperCase();
      throw new Error(
        `The ${label} scan image could not be decoded: ${(err && err.message) || err}`
      );
    }
    converted = true;
    frames = result.frames || 1;
    pixels = decode(result.png);
    if (!pixels) {
      throw new Error("The converted scan image could not be opened by the image decoder.");
    }
  }
  return { ...pixels, sourceFormat, converted, frames };
}
