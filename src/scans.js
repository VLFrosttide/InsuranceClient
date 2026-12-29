"use strict";
// Scans folder: OCR for scanned documents dropped into Desktop\Scans.
//
// On start the folder is created when missing and a listener is attached to
// it. Every new scan (image or PDF) is read with the OCR engine built into
// Windows (Windows.Media.Ocr). Diagnostic tools may write the latest scan to
// OCRScans.txt. The client sets outFile to null to disable raw output.
//
// The forms these scans carry print every field as a code and a name - "(D.1)
// MARKASI" - with the data in the box below it (or beside it, in a wide box).
// The saved text follows that: one line per field, the label, a tab, then the
// data. Data is centred in its box, so where it starts says nothing; it is tied
// to the label above it instead (see fieldRows).
//
// The prepare hook handles printed certificates; for a plain photo the fallback
// reads its EXIF rotation. A phone can store the pixels sideways, so that
// quarter turn is applied before the page is read. A small page is read at twice
// its pixel size, where the print is only 15-25 px high.
//
// The engine is reached through a Windows PowerShell child process, so no npm
// dependency is needed. Every scan is Turkish, so the Turkish engine is the
// only one used; it can only read languages whose Windows OCR language pack is
// installed, so the Turkish pack is checked on start and installed when missing
// (see ensureOcrLanguages).
//
// No Electron dependency (the folder, logger and OCR are injected), so the
// module can be tested with plain Node (see test/client/scans.test.cjs).

import fs from "fs";
import os from "os";
import path from "path";
import { spawn } from "child_process";
import { carNumberFromText } from "./pdfFields.js";
import { OPTION_FIELDS, panelReadText, validCalendarDate } from "./scanPanels.js";
import { scanSignature } from "./scanLifecycle.js";
import { scanImageFormat, convertScanImageToPng } from "./scanImage.js";

// File types a scanner produces that Windows can decode.
export const SCAN_EXTENSIONS = new Set([
  ".jpg",
  ".jpeg",
  ".png",
  ".bmp",
  ".tif",
  ".tiff",
  ".pdf",
]);

// The languages scans are read in, prefix -> pack. Every scanned document is
// Turkish, so Turkish is the only one. Add another entry here only if scans in
// that language must be read too.
export const OCR_LANGUAGES = { tr: "tr-TR" };

const OCR_TIMEOUT_MS = 5 * 60 * 1000;
// Downloading language packs from Windows Update can take several minutes.
const INSTALL_TIMEOUT_MS = 30 * 60 * 1000;

// ---------------------------------------------------------------------------
// Runs in Windows PowerShell 5.1 (the WinRT projection is not in PowerShell 7).
// Input comes from environment variables, the answer is one line of JSON.
// No backticks in here: it is a JS template literal.
// ---------------------------------------------------------------------------
const OCR_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
function Emit($obj) { [Console]::Out.WriteLine((ConvertTo-Json -InputObject $obj -Depth 10 -Compress)) }
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
  $null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics, ContentType = WindowsRuntime]
  $null = [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
  $null = [Windows.Storage.Streams.InMemoryRandomAccessStream, Windows.Storage.Streams, ContentType = WindowsRuntime]
  $null = [Windows.Storage.Streams.DataWriter, Windows.Storage.Streams, ContentType = WindowsRuntime]
  $null = [Windows.Data.Pdf.PdfDocument, Windows.Data.Pdf, ContentType = WindowsRuntime]
  $null = [Windows.Globalization.Language, Windows.Globalization, ContentType = WindowsRuntime]

  $installed = @([Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages | ForEach-Object { $_.LanguageTag })
  if ($env:SCAN_OCR_MODE -eq 'languages') { Emit @{ ok = $true; languages = $installed }; exit 0 }

  $ext = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 }
  $asOp = ($ext | Where-Object { $_.GetParameters()[0].ParameterType.Name -eq ('IAsyncOperation' + [char]96 + '1') })[0]
  $asAct = ($ext | Where-Object { $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncAction' })[0]
  function Await($op, $type) { $t = $asOp.MakeGenericMethod($type).Invoke($null, @($op)); $t.Wait(-1) | Out-Null; $t.Result }
  function AwaitAction($op) { $t = $asAct.Invoke($null, @($op)); $t.Wait(-1) | Out-Null }

  $engines = @()
  foreach ($prefix in $env:SCAN_OCR_LANGS.Split(',')) {
    $tag = $installed | Where-Object { $_.Split('-')[0] -eq $prefix } | Select-Object -First 1
    if ($tag) { $engines += @{ Tag = $tag; Engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage((New-Object Windows.Globalization.Language $tag)) } }
  }
  if ($engines.Count -eq 0) { throw 'None of the required OCR languages is installed.' }

  $max = [Windows.Media.Ocr.OcrEngine]::MaxImageDimension
  $nl = [string][char]10
  # The print of a small photo of a form is only 15-25 px high and the engine
  # misreads it, so a small page is read at twice its pixel size. A page that is
  # already large is read as it is: doubling it there only adds specks. Pages too
  # large for the engine are scaled down.
  $READ_LONG = 2000
  $READ_SCALE = 2

  # The quarter turn of the page: a phone photo keeps its rotation in EXIF and
  # stores the pixels sideways. Mirrored photos are rare and read as they are.
  # The orientation is read with System.Drawing: the WinRT property bag is
  # awkward to read from PowerShell.
  function Frame-Rotation($path) {
    $orientation = 1
    try {
      Add-Type -AssemblyName System.Drawing
      $image = [System.Drawing.Image]::FromFile($path)
      try { $orientation = [int]$image.GetPropertyItem(274).Value[0] } catch { }
      $image.Dispose()
    } catch { }
    if ($orientation -eq 3) { return [Windows.Graphics.Imaging.BitmapRotation]::Clockwise180Degrees }
    if ($orientation -eq 6) { return [Windows.Graphics.Imaging.BitmapRotation]::Clockwise90Degrees }
    if ($orientation -eq 8) { return [Windows.Graphics.Imaging.BitmapRotation]::Clockwise270Degrees }
    return [Windows.Graphics.Imaging.BitmapRotation]::None
  }

  function Read-Frame($frame, $rotation) {
    $long = [Math]::Max($frame.PixelWidth, $frame.PixelHeight)
    $scale = 1
    if ($long -lt $READ_LONG) { $scale = $READ_SCALE }
    if ($long * $scale -gt $max) { $scale = $max / $long }
    $tr = New-Object Windows.Graphics.Imaging.BitmapTransform
    $tr.Rotation = $rotation
    $tr.InterpolationMode = [Windows.Graphics.Imaging.BitmapInterpolationMode]::Fant
    if ($scale -ne 1) {
      $tr.ScaledWidth = [uint32][Math]::Round($frame.PixelWidth * $scale)
      $tr.ScaledHeight = [uint32][Math]::Round($frame.PixelHeight * $scale)
    }
    $bmp = Await ($frame.GetSoftwareBitmapAsync([Windows.Graphics.Imaging.BitmapPixelFormat]::Bgra8, [Windows.Graphics.Imaging.BitmapAlphaMode]::Premultiplied, $tr, [Windows.Graphics.Imaging.ExifOrientationMode]::IgnoreExifOrientation, [Windows.Graphics.Imaging.ColorManagementMode]::DoNotColorManage)) ([Windows.Graphics.Imaging.SoftwareBitmap])
    $texts = @()
    foreach ($e in $engines) {
      $r = Await ($e.Engine.RecognizeAsync($bmp)) ([Windows.Media.Ocr.OcrResult])
      $lines = @()
      foreach ($line in $r.Lines) {
        # Every word keeps its rectangle: the caller rebuilds the printed rows
        # and boxes from them (the engine only reports reading order).
        $words = @()
        foreach ($w in $line.Words) {
          $box = $w.BoundingRect
          $words += @{ t = $w.Text; x = [Math]::Round($box.X, 1); y = [Math]::Round($box.Y, 1); w = [Math]::Round($box.Width, 1); h = [Math]::Round($box.Height, 1) }
        }
        $lines += @{ text = $line.Text; words = $words }
      }
      $texts += @{ language = $e.Tag; text = (($lines | ForEach-Object { $_.text }) -join $nl); lines = $lines }
    }
    $bmp.Dispose()
    @{ texts = $texts }
  }

  $path = $env:SCAN_OCR_FILE
  $pages = @()
  if ($env:SCAN_OCR_INLINE -eq '1') {
    # The pictures arrive in memory - base64 over stdin, one per line, already
    # turned upright by the caller (Rotation None below) - so nothing is written
    # to disk to be read. Each picture is one page: a split certificate sends
    # its two panels, one picture each.
    foreach ($line in ([Console]::In.ReadToEnd() -split '\r?\n')) {
      $text = $line.Trim()
      if (-not $text) { continue }
      $bytes = [Convert]::FromBase64String($text)
      $stream = New-Object Windows.Storage.Streams.InMemoryRandomAccessStream
      $writer = New-Object Windows.Storage.Streams.DataWriter($stream)
      $writer.WriteBytes($bytes)
      $null = Await ($writer.StoreAsync()) ([uint32])
      $writer.DetachStream() | Out-Null
      $stream.Seek(0)
      $dec = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
      $pages += (Read-Frame (Await ($dec.GetFrameAsync(0)) ([Windows.Graphics.Imaging.BitmapFrame])) ([Windows.Graphics.Imaging.BitmapRotation]::None))
      $stream.Dispose()
    }
  } elseif ([IO.Path]::GetExtension($path) -eq '.pdf') {
    $file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($path)) ([Windows.Storage.StorageFile])
    $pdf = Await ([Windows.Data.Pdf.PdfDocument]::LoadFromFileAsync($file)) ([Windows.Data.Pdf.PdfDocument])
    for ($i = 0; $i -lt $pdf.PageCount; $i++) {
      $page = $pdf.GetPage($i)
      # Page sizes are in 1/96 inch: render at 300 dpi, within the engine limit.
      $scale = [Math]::Min(300 / 96, $max / [Math]::Max($page.Size.Width, $page.Size.Height))
      $opt = New-Object Windows.Data.Pdf.PdfPageRenderOptions
      $opt.DestinationWidth = [uint32][Math]::Floor($page.Size.Width * $scale)
      $ms = New-Object Windows.Storage.Streams.InMemoryRandomAccessStream
      AwaitAction ($page.RenderToStreamAsync($ms, $opt))
      $ms.Seek(0)
      $dec = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($ms)) ([Windows.Graphics.Imaging.BitmapDecoder])
      $pages += (Read-Frame (Await ($dec.GetFrameAsync(0)) ([Windows.Graphics.Imaging.BitmapFrame])) ([Windows.Graphics.Imaging.BitmapRotation]::None))
      $ms.Dispose()
      $page.Dispose()
    }
  } else {
    $file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($path)) ([Windows.Storage.StorageFile])
    $stream = Await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
    $dec = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
    # A photo of several pages (a TIFF) is turned once, from its first frame.
    $rotation = Frame-Rotation $path
    for ($i = 0; $i -lt $dec.FrameCount; $i++) {
      $pages += (Read-Frame (Await ($dec.GetFrameAsync($i)) ([Windows.Graphics.Imaging.BitmapFrame])) $rotation)
    }
    $stream.Dispose()
  }
  Emit @{ ok = $true; pages = $pages }
} catch {
  $inner = $_.Exception
  while ($inner.InnerException) { $inner = $inner.InnerException }
  Emit @{ ok = $false; error = [string]$inner.Message }
}
`;


// Installs the missing packs. Runs elevated (Windows asks for permission):
// Windows capabilities cannot be added from a normal user session. The Basic
// pack of a language has to be present before its OCR pack.
const INSTALL_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$failed = 0
foreach ($tag in '__TAGS__'.Split(',')) {
  foreach ($kind in 'Basic', 'OCR') {
    try {
      $name = 'Language.' + $kind + '~~~' + $tag + '~0.0.1.0'
      $cap = Get-WindowsCapability -Online -Name $name
      if ($cap.State -ne 'Installed') { $null = Add-WindowsCapability -Online -Name $name }
    } catch { $failed++ }
  }
}
exit $failed
`;

// Starts the elevated installer and waits for it. Exit code 0 = all installed.
const ELEVATE_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
try {
  $p = Start-Process -FilePath 'powershell.exe' -Verb RunAs -WindowStyle Hidden -Wait -PassThru -ArgumentList @('-NoProfile', '-NonInteractive', '-EncodedCommand', $env:SCAN_OCR_INSTALL)
  exit $p.ExitCode
} catch {
  [Console]::Error.WriteLine([string]$_.Exception.Message)
  exit 1223
}
`;

function powershellPath() {
  const root = process.env.SystemRoot || "C:\\Windows";
  return path.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
}

// -EncodedCommand takes UTF-16LE base64: no quoting problems, no script file.
const encode = (script) => Buffer.from(script, "utf16le").toString("base64");

// `stdin` is fed to the child and its stdin closed: the inline picture arrives
// this way (a file path would have to exist on disk, and it is kept in memory).
function runPowerShell(script, env, timeoutMs, stdin = null) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      powershellPath(),
      ["-NoProfile", "-NonInteractive", "-EncodedCommand", encode(script)],
      { env: { ...process.env, ...env }, windowsHide: true }
    );
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("PowerShell timed out"));
    }, timeoutMs);
    child.stdout.setEncoding("utf8").on("data", (c) => (stdout += c));
    child.stderr.setEncoding("utf8").on("data", (c) => (stderr += c));
    child.stdin.on("error", () => {
      // The child stops reading or exits early; its answer/exit code says why.
    });
    if (stdin !== null) child.stdin.end(String(stdin));
    else child.stdin.end();
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

// The WIA script is too big for a Windows command line (-EncodedCommand is
// capped at 32,767 characters), so it is written to a temporary .ps1 file and
// run with -File instead.
function runPowerShellScript(script, env, timeoutMs) {
  return new Promise((resolve, reject) => {
    let dir = "";
    let file = "";
    try {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), "insurance-scan-ps-"));
      file = path.join(dir, "scan.ps1");
      fs.writeFileSync(file, String(script), "ascii");
    } catch (err) {
      reject(err);
      return;
    }
    const cleanup = () => {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch (err) {
        // A leftover temp folder is harmless.
      }
    };
    const child = spawn(
      powershellPath(),
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", file],
      { env: { ...process.env, ...env }, windowsHide: true }
    );
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill();
      cleanup();
      reject(new Error("PowerShell timed out"));
    }, timeoutMs);
    child.stdout.setEncoding("utf8").on("data", (c) => (stdout += c));
    child.stderr.setEncoding("utf8").on("data", (c) => (stderr += c));
    child.stdin.on("error", () => {
      // The child stops reading or exits early; its answer/exit code says why.
    });
    child.stdin.end();
    child.on("error", (err) => {
      clearTimeout(timer);
      cleanup();
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      cleanup();
      resolve({ code, stdout, stderr });
    });
  });
}

// The script answers with one JSON line; anything else is a failure.
async function runOcrScript(env, stdin = null) {
  const { code, stdout, stderr } = await runPowerShell(OCR_SCRIPT, env, OCR_TIMEOUT_MS, stdin);
  const line = stdout.trim().split(/\r?\n/).pop() || "";
  let answer;
  try {
    answer = JSON.parse(line);
  } catch {
    throw new Error(`OCR gave no answer (exit ${code}): ${stderr.trim() || line}`);
  }
  if (!answer.ok) throw new Error(answer.error || "OCR failed");
  return answer;
}

// OCR language packs installed on this PC, e.g. ["en-US", "tr-TR"].
export async function listOcrLanguages() {
  const answer = await runOcrScript({ SCAN_OCR_MODE: "languages" });
  return [].concat(answer.languages || []);
}

// Required languages (see OCR_LANGUAGES) that have no pack on this PC.
export function missingOcrLanguages(installed) {
  const have = new Set(installed.map((tag) => String(tag).split("-")[0].toLowerCase()));
  return Object.keys(OCR_LANGUAGES).filter((prefix) => !have.has(prefix));
}

// One page of the script's answer: { texts: [{ language, text,
// lines: [{ text, words: [{ text, x, y, width, height }] }] }] }.
function pagesFromAnswer(answer) {
  return [].concat(answer.pages || []).map((page) => ({
    texts: [].concat(page.texts || []).map((entry) => ({
      language: entry.language,
      text: entry.text || "",
      lines: [].concat(entry.lines || []).map((line) => ({
        text: line.text || "",
        words: [].concat(line.words || []).map((word) => ({
          text: word.t || "",
          x: Number(word.x) || 0,
          y: Number(word.y) || 0,
          width: Number(word.w) || 0,
          height: Number(word.h) || 0,
        })),
      })),
    })),
  }));
}

// Read one scan. Resolves with one entry per page (see pagesFromAnswer).
//
// `image` is a picture (JPEG/PNG bytes) to read instead of the file at `file`:
// the straightened crop the caller made in memory. It travels to the engine
// over the child's stdin and is never written to disk. The page is read as it
// is (one page, upright), not turned by any EXIF and not per frame.
//
// `images` is a list of pictures to read instead, one page each, in one go -
// the two panels of a split certificate. `sections` names them (e.g.
// ["left", "right"]); each page comes back tagged with its section's name so
// the caller can tell which panel a value was read from.
export async function recognizeFile(
  file,
  { image = null, images = null, sections = null } = {}
) {
  const pictures =
    Array.isArray(images) && images.length > 0
      ? images.map((picture) => Buffer.from(picture))
      : image
        ? [Buffer.from(image)]
        : [];
  if (pictures.length > 0) {
    const answer = await runOcrScript(
      {
        SCAN_OCR_MODE: "ocr",
        SCAN_OCR_INLINE: "1",
        SCAN_OCR_FILE: String(file || ""),
        SCAN_OCR_LANGS: Object.keys(OCR_LANGUAGES).join(","),
      },
      pictures.map((picture) => picture.toString("base64")).join("\n")
    );
    const pages = pagesFromAnswer(answer);
    const names = Array.isArray(sections) ? sections : [];
    return pages.map((page, index) =>
      names[index] ? { ...page, section: String(names[index]) } : page
    );
  }
  const answer = await runOcrScript({
    SCAN_OCR_MODE: "ocr",
    SCAN_OCR_FILE: file,
    SCAN_OCR_LANGS: Object.keys(OCR_LANGUAGES).join(","),
  });
  return pagesFromAnswer(answer);
}

// Install OCR language packs (e.g. ["tr-TR"]). Windows shows its permission
// prompt; resolves with true when every pack was installed.
export async function installOcrLanguages(tags) {
  const safe = tags.filter((tag) => /^[a-z]{2}-[A-Z]{2}$/.test(tag));
  if (safe.length === 0) return true;
  const install = INSTALL_SCRIPT.replace("__TAGS__", safe.join(","));
  const { code, stderr } = await runPowerShell(
    ELEVATE_SCRIPT,
    { SCAN_OCR_INSTALL: encode(install) },
    INSTALL_TIMEOUT_MS
  );
  if (code !== 0 && stderr.trim()) throw new Error(stderr.trim());
  return code === 0;
}

// Make sure Turkish can be read: install the pack when it is missing and report
// what is still missing afterwards.
export async function ensureOcrLanguages({
  log = console,
  list = listOcrLanguages,
  install = installOcrLanguages,
} = {}) {
  let installed = await list();
  let missing = missingOcrLanguages(installed);
  if (missing.length === 0) {
    log.log(`[Scans] OCR languages ready: ${installed.join(", ")}`);
    return { installed, missing };
  }

  const tags = missing.map((prefix) => OCR_LANGUAGES[prefix]);
  log.log(`[Scans] Installing missing OCR language packs: ${tags.join(", ")}`);
  try {
    await install(tags);
  } catch (err) {
    log.error("[Scans] OCR language packs were not installed:", err);
  }

  installed = await list();
  missing = missingOcrLanguages(installed);
  if (missing.length === 0) {
    log.log(`[Scans] OCR languages ready: ${installed.join(", ")}`);
  } else {
    log.error(
      `[Scans] OCR language packs still missing: ${missing
        .map((prefix) => OCR_LANGUAGES[prefix])
        .join(", ")}. Scans are read with: ${installed.join(", ") || "nothing"}`
    );
  }
  return { installed, missing };
}

// ---------------------------------------------------------------------------
// Scanning from the scanner (the kiosk's "Start scanning" button)
// ---------------------------------------------------------------------------
// The kiosk customer puts the certificate on the scanner and taps "Start
// scanning": one page is acquired from the flatbed at SCAN_DPI (200) through the
// scanner API built into Windows (Windows.Devices.Scanners.ImageScanner, the
// same PowerShell 5.1 + WinRT bridge the OCR uses - no npm dependency) and the
// finished picture is dropped into the scans folder, so the watcher reads it
// exactly like a scan the scanner's own button wrote.
//
// The scanner writes into a fresh, empty temporary folder first and only the
// finished picture is MOVED into Scans, never scanned there directly:
//
//   * the scan API names its output itself (`Scan.jpg`, `Scan1.jpg`, ...), so
//     writing into Scans can overwrite an earlier scan or collide with a name
//     already there - and the scan identities (name + size + time), the
//     dismissal markers and the issued-policy records all hang on the name;
//   * a failed, aborted or half-written scan must never appear in Scans, where
//     the watcher would read a truncated picture (and refuse to read the next
//     real one);
//   * the move gives the page the kiosk's own name (`kiosk-<time>.<ext>`), so
//     the watcher sees one complete picture arrive once, and a scan a customer
//     cancelled can be recognised by its identity and dropped unread.
//
// `scanner` is the device id chosen in the Settings tab (userData/admin-
// settings.json, `scanner`); "" scans on the first flatbed scanner.

export const SCAN_DPI = 200;
const SCAN_TIMEOUT_MS = 3 * 60 * 1000;

// No backticks in here: it is a JS template literal.
const SCAN_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
function Emit($obj) { [Console]::Out.WriteLine((ConvertTo-Json -InputObject $obj -Depth 10 -Compress)) }
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $null = [Windows.Devices.Scanners.ImageScanner, Windows.Devices.Scanners, ContentType = WindowsRuntime]
  $null = [Windows.Devices.Scanners.ImageScannerResolution, Windows.Devices.Scanners, ContentType = WindowsRuntime]
  $null = [Windows.Devices.Scanners.ImageScannerScanSource, Windows.Devices.Scanners, ContentType = WindowsRuntime]
  $null = [Windows.Devices.Scanners.ImageScannerFormat, Windows.Devices.Scanners, ContentType = WindowsRuntime]
  $null = [Windows.Devices.Scanners.ImageScannerColorMode, Windows.Devices.Scanners, ContentType = WindowsRuntime]
  $null = [Windows.Devices.Scanners.ImageScannerScanResult, Windows.Devices.Scanners, ContentType = WindowsRuntime]
  $null = [Windows.Devices.Enumeration.DeviceInformation, Windows.Devices.Enumeration, ContentType = WindowsRuntime]
  $null = [Windows.Devices.Enumeration.DeviceInformationCollection, Windows.Devices.Enumeration, ContentType = WindowsRuntime]
  $null = [Windows.Storage.StorageFolder, Windows.Storage, ContentType = WindowsRuntime]

  $ext = [System.WindowsRuntimeSystemExtensions].GetMethods()
  $asOp = ($ext | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq ('IAsyncOperation' + [char]96 + '1') })[0]
  $asProgress = ($ext | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq ('IAsyncOperationWithProgress' + [char]96 + '2') })[0]
  function Await($op, $type) { $t = $asOp.MakeGenericMethod($type).Invoke($null, @($op)); $t.Wait(-1) | Out-Null; $t.Result }
  # A scan reports its progress (0-100), so its operation has two type arguments.
  function AwaitProgress($op, $type) { $t = $asProgress.MakeGenericMethod($type, [uint32]).Invoke($null, @($op)); $t.Wait(-1) | Out-Null; $t.Result }

  # Every scanner Windows knows - the list the Scan app shows. The id is what
  # the Settings tab stores; the name is what it shows.
  $selector = [Windows.Devices.Scanners.ImageScanner]::GetDeviceSelector()
  $devices = Await ([Windows.Devices.Enumeration.DeviceInformation]::FindAllAsync($selector)) ([Windows.Devices.Enumeration.DeviceInformationCollection])
  $found = @()
  foreach ($d in $devices) { $found += @{ id = [string]$d.Id; name = [string]$d.Name } }
  if ($env:SCAN_DEVICE_MODE -eq 'list') { Emit @{ ok = $true; scanners = $found }; exit 0 }
  if ($devices.Count -eq 0) { throw 'No scanner was found on this computer.' }

  # The scanner chosen in the Settings tab (its device id) wins. With none
  # chosen - or a scanner that is not attached any more - the first flatbed
  # scanner answers, and its name travels back with the answer so the log says
  # which one scanned.
  $wanted = [string]$env:SCAN_SCANNER_ID
  $scanner = $null
  $scannerName = ''
  foreach ($d in $devices) {
    if ($wanted -and ([string]$d.Id) -ne $wanted) { continue }
    $candidate = Await ([Windows.Devices.Scanners.ImageScanner]::FromIdAsync([string]$d.Id)) ([Windows.Devices.Scanners.ImageScanner])
    if ($candidate -and $candidate.IsScanSourceSupported([Windows.Devices.Scanners.ImageScannerScanSource]::Flatbed)) { $scanner = $candidate; $scannerName = [string]$d.Name; break }
  }
  if (-not $scanner -and $wanted) {
    foreach ($d in $devices) {
      $candidate = Await ([Windows.Devices.Scanners.ImageScanner]::FromIdAsync([string]$d.Id)) ([Windows.Devices.Scanners.ImageScanner])
      if ($candidate -and $candidate.IsScanSourceSupported([Windows.Devices.Scanners.ImageScannerScanSource]::Flatbed)) { $scanner = $candidate; $scannerName = [string]$d.Name; break }
    }
  }
  if (-not $scanner) { throw 'No flatbed scanner was found on this computer.' }

  # One page from the flatbed at the asked resolution, in colour JPEG. A
  # scanner only takes the resolutions it knows (and reports its own limits),
  # so the asked dpi is clamped to the scanner's own range.
  $flatbed = $scanner.FlatbedConfiguration
  $dpi = [single]$env:SCAN_DPI
  $min = [single]$flatbed.MinResolution.DpiX
  $max = [single]$flatbed.MaxResolution.DpiX
  if ($min -gt 0 -and $dpi -lt $min) { $dpi = $min }
  if ($max -gt 0 -and $dpi -gt $max) { $dpi = $max }
  $resolution = New-Object Windows.Devices.Scanners.ImageScannerResolution
  $resolution.DpiX = $dpi
  $resolution.DpiY = $dpi
  $flatbed.DesiredResolution = $resolution
  if ($flatbed.IsFormatSupported([Windows.Devices.Scanners.ImageScannerFormat]::Jpeg)) { $flatbed.Format = [Windows.Devices.Scanners.ImageScannerFormat]::Jpeg }
  if ($flatbed.IsColorModeSupported([Windows.Devices.Scanners.ImageScannerColorMode]::Color)) { $flatbed.ColorMode = [Windows.Devices.Scanners.ImageScannerColorMode]::Color }

  $folder = Await ([Windows.Storage.StorageFolder]::GetFolderFromPathAsync([string]$env:SCAN_OUT_DIR)) ([Windows.Storage.StorageFolder])
  $result = AwaitProgress ($scanner.ScanFilesToFolderAsync([Windows.Devices.Scanners.ImageScannerScanSource]::Flatbed, $folder)) ([Windows.Devices.Scanners.ImageScannerScanResult])
  $files = @()
  foreach ($f in $result.ScannedFiles) { $files += [string]$f.Path }
  if ($files.Count -eq 0) { throw 'The scanner returned no picture.' }
  Emit @{ ok = $true; files = $files; dpi = [Math]::Round($dpi, 0); scanner = $scannerName }
} catch {
  $inner = $_.Exception
  while ($inner.InnerException) { $inner = $inner.InnerException }
  Emit @{ ok = $false; error = [string]$inner.Message }
}
`;

// ---------------------------------------------------------------------------
// Scanning through WIA directly (scanners the Windows scanner API misses)
// ---------------------------------------------------------------------------
// The Windows scanner API (Windows.Devices.Scanners.ImageScanner, SCAN_SCRIPT
// above) only offers devices whose WIA device type is "scanner" (1): its
// selector requires System.Devices.WiaDeviceType:=1. A printer's built-in eSCL
// scanner (the in-box "Microsoft eSCL Class Driver", e.g. a Canon MF410 over
// USB) is a WIA device of type 65535, so the API lists nothing and the kiosk's
// scan button fails with "No scanner was found on this computer." - although
// WIA itself sees the device's "Scan" item.
//
// This script reaches such a device through WIA directly: the WIA device
// manager enumerates the devices (every type), the item's properties set the
// resolution and area, and the stream-based (banded) transfer brings the page
// back. The picture is saved into SCAN_OUT_DIR as a JPEG (the scanner's
// BMP/PNG/TIFF converted) and the answer lists it like SCAN_SCRIPT's answer
// does. The scanners this script finds are listed with a `wia:` id prefix (see
// listScanners), so the Settings picker can tell the two paths apart and
// scanFlatbedInto knows to use this script.
//
// No npm dependency: the WIA interop is a small C# class compiled in memory by
// PowerShell 5.1 (Add-Type), the same bridge the OCR and SCAN_SCRIPT use.
const WIA_SCAN_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
function Emit($obj) { [Console]::Out.WriteLine((ConvertTo-Json -InputObject $obj -Depth 10 -Compress)) }
try {
  Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;

public static class InsuranceWiaScanner
{
    [StructLayout(LayoutKind.Sequential)]
    public struct PROPSPEC { public uint ulKind; public IntPtr unionmember; }
    [StructLayout(LayoutKind.Sequential, Pack = 0)]
    public struct PROPARRAY { public uint cElems; public IntPtr pElems; }
    [StructLayout(LayoutKind.Explicit, Pack = 1)]
    public struct PROPVARIANT
    {
        [FieldOffset(0)] public ushort varType;
        [FieldOffset(2)] public ushort r1;
        [FieldOffset(4)] public ushort r2;
        [FieldOffset(6)] public ushort r3;
        [FieldOffset(8)] public int intVal;
        [FieldOffset(8)] public IntPtr ptr;
        [FieldOffset(8)] public PROPARRAY ca;
    }
    [StructLayout(LayoutKind.Sequential)]
    public struct WIA_DATA_TRANSFER_INFO
    {
        public uint ulSize; public uint ulSection; public uint ulBufferSize;
        [MarshalAs(UnmanagedType.Bool)] public bool bDoubleBuffer;
        public uint ulReserved1; public uint ulReserved2; public uint ulReserved3;
    }
    [StructLayout(LayoutKind.Sequential)]
    public struct STGMEDIUM { public int tymed; public IntPtr unionmember; public IntPtr pUnkForRelease; }
    [StructLayout(LayoutKind.Sequential)]
    public struct WIA_FORMAT_INFO { public Guid guidFormatID; public int lTymed; }

    [ComImport, Guid("98B5E8A0-29CC-491a-AAC0-E6DB4FDCCEB6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface IWiaPropertyStorage
    {
        void ReadMultiple(uint cpspec, [MarshalAs(UnmanagedType.LPArray, SizeParamIndex = 0)] PROPSPEC[] rgpspec,
            [Out, MarshalAs(UnmanagedType.LPArray, SizeParamIndex = 0)] PROPVARIANT[] rgpropvar);
        void WriteMultiple(uint cpspec, [MarshalAs(UnmanagedType.LPArray, SizeParamIndex = 0)] PROPSPEC[] rgpspec,
            [MarshalAs(UnmanagedType.LPArray, SizeParamIndex = 0)] PROPVARIANT[] rgpropvar, uint propidNameFirst);
        void DeleteMultiple(uint cpspec, [MarshalAs(UnmanagedType.LPArray, SizeParamIndex = 0)] PROPSPEC[] rgpspec);
        void ReadPropertyNames(uint cpropid, [MarshalAs(UnmanagedType.LPArray, SizeParamIndex = 0)] uint[] rgpropid,
            [Out, MarshalAs(UnmanagedType.LPArray, SizeParamIndex = 0, ArraySubType = UnmanagedType.LPWStr)] string[] rglpwstrName);
        void WritePropertyNames(uint cpropid, [MarshalAs(UnmanagedType.LPArray, SizeParamIndex = 0)] uint[] rgpropid,
            [MarshalAs(UnmanagedType.LPArray, SizeParamIndex = 0, ArraySubType = UnmanagedType.LPWStr)] string[] rglpwstrName);
        void DeletePropertyNames(uint cpropid, [MarshalAs(UnmanagedType.LPArray, SizeParamIndex = 0)] uint[] rgpropid);
        void Commit(uint grfCommitFlags);
        void Revert();
        IntPtr Enum();
        void SetTimes(ref System.Runtime.InteropServices.ComTypes.FILETIME pctime, ref System.Runtime.InteropServices.ComTypes.FILETIME patime, ref System.Runtime.InteropServices.ComTypes.FILETIME pmtime);
        void SetClass(ref Guid clsid);
        void Stat(IntPtr pstatpsstg);
        void GetPropertyAttributes(uint cpspec, [MarshalAs(UnmanagedType.LPArray, SizeParamIndex = 0)] PROPSPEC[] rgpspec,
            [Out, MarshalAs(UnmanagedType.LPArray, SizeParamIndex = 0)] uint[] rgflags,
            [Out, MarshalAs(UnmanagedType.LPArray, SizeParamIndex = 0)] PROPVARIANT[] rgpropvar);
        uint GetCount();
        void GetPropertyStream(out Guid pCompatibilityId, out IStream ppIStream);
        void SetPropertyStream(ref Guid pCompatibilityId, IStream pIStream);
    }
    [ComImport, Guid("5eb2502a-8cf1-11d1-bf92-0060081ed811"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface IWiaDevMgr10
    {
        IEnumWIA_DEV_INFO EnumDeviceInfo(int lFlag);
        [return: MarshalAs(UnmanagedType.IUnknown)]
        object CreateDevice([MarshalAs(UnmanagedType.BStr)] string bstrDeviceID);
    }
    [ComImport, Guid("a1f4e726-8cf1-11d1-bf92-0060081ed811")]
    public class WiaDevMgr10 { }

    [ComImport, Guid("5e38b83c-8cf1-11d1-bf92-0060081ed811"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface IEnumWIA_DEV_INFO
    {
        [PreserveSig] int Next(uint celt, [Out, MarshalAs(UnmanagedType.LPArray, SizeParamIndex = 0)] IWiaPropertyStorage[] rgelt, out uint pceltFetched);
        void Skip(uint celt);
        void Reset();
        IEnumWIA_DEV_INFO Clone();
        uint GetCount();
    }

    [ComImport, Guid("4db1ad10-3391-11d2-9a33-00c04fa36145"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface IWiaItem
    {
        int GetItemType();
        void AnalyzeItem(int lFlags);
        IEnumWiaItem EnumChildItems();
        void DeleteItem(int lFlags);
        IWiaItem CreateChildItem(int lFlags, [MarshalAs(UnmanagedType.BStr)] string bstrItemName, [MarshalAs(UnmanagedType.BStr)] string bstrFullItemName);
        IntPtr EnumRegisterEventInfo(int lFlags, ref Guid pEventGUID);
        IWiaItem FindItemByName(int lFlags, [MarshalAs(UnmanagedType.BStr)] string bstrFullItemName);
        [PreserveSig] int DeviceDlg(IntPtr hwndParent, int lFlags, int lIntent, out int plItemCount, out IntPtr ppIWiaItem);
        IWiaItem DeviceCommand(int lFlags, ref Guid pCmdGUID);
        IWiaItem GetRootItem();
        IntPtr EnumDeviceCapabilities(int lFlags);
        string DumpItemData();
        string DumpDrvItemData();
        string DumpTreeItemData();
        void Diagnostic(uint ulSize, [MarshalAs(UnmanagedType.LPArray)] byte[] pBuffer);
    }

    [ComImport, Guid("5e8383fc-3391-11d2-9a33-00c04fa36145"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface IEnumWiaItem
    {
        [PreserveSig] int Next(uint celt, [Out, MarshalAs(UnmanagedType.LPArray, SizeParamIndex = 0)] IWiaItem[] ppIWiaItem, out uint pceltFetched);
        void Skip(uint celt);
        void Reset();
        IEnumWiaItem Clone();
        uint GetCount();
    }

    [ComImport, Guid("a558a866-a5b0-11d2-a08f-00c04f72dc3c"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface IWiaDataCallback
    {
        [PreserveSig] int BandedDataCallback(int lMessage, int lStatus, int lPercentComplete, int lOffset, int lLength, int lReserved, int lResLength, [MarshalAs(UnmanagedType.LPArray, SizeParamIndex = 4)] byte[] pbBuffer);
    }

    [ComImport, Guid("a6cef998-a5b0-11d2-a08f-00c04f72dc3c"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface IWiaDataTransfer
    {
        [PreserveSig] int idtGetData(ref STGMEDIUM pMedium, IWiaDataCallback pIWiaDataCallback);
        [PreserveSig] int idtGetBandedData(ref WIA_DATA_TRANSFER_INFO pWiaDataTransInfo, IWiaDataCallback pIWiaDataCallback);
        void idtQueryGetData(ref WIA_FORMAT_INFO pfe);
        IntPtr idtEnumWIA_FORMAT_INFO();
        void idtGetExtendedTransferInfo(IntPtr pExtendedTransferInfo);
    }

    [DllImport("propsys.dll", PreserveSig = false)]
    static extern void PropVariantToBSTR(ref PROPVARIANT propvar, [MarshalAs(UnmanagedType.BStr)] out string pbstrOut);
    [DllImport("propsys.dll", PreserveSig = false)]
    static extern void PropVariantToInt32(ref PROPVARIANT propvarIn, out int plRet);
    [DllImport("ole32.dll", PreserveSig = false)]
    static extern void PropVariantClear(ref PROPVARIANT pvar);
    public class ScannerInfo { public string id; public string name; }
    public class ScanResult { public bool ok; public string file; public string format; public string error; public int dpi; public string scanner; }
    class DevInfo { public string id; public string name; public int type; }

    [ComVisible(true)]
    [ClassInterface(ClassInterfaceType.None)]
    public class BandCallback : IWiaDataCallback
    {
        public bool BmpMode = true;
        public List<byte[]> Pages = new List<byte[]>();
        public List<int> Messages = new List<int>();
        public int LastStatus = 0;
        private MemoryStream current;
        private bool bmpHeader;

        public int BandedDataCallback(int lMessage, int lStatus, int lPercentComplete, int lOffset, int lLength, int lReserved, int lResLength, byte[] pbBuffer)
        {
            Messages.Add(lMessage);
            if (lMessage == 2) // IT_MSG_DATA
            {
                if (current == null)
                {
                    current = new MemoryStream();
                    bmpHeader = false;
                    if (BmpMode)
                    {
                        bool hasHeader = pbBuffer != null && pbBuffer.Length >= 2 && pbBuffer[0] == 0x42 && pbBuffer[1] == 0x4D;
                        if (hasHeader) { bmpHeader = true; }
                        else
                        {
                            byte[] emptyHeader = new byte[] { 0x42, 0x4D, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0 };
                            current.Write(emptyHeader, 0, emptyHeader.Length);
                        }
                    }
                }
                if (pbBuffer != null && lLength > 0)
                {
                    current.Write(pbBuffer, 0, Math.Min(lLength, pbBuffer.Length));
                }
            }
            else if (lMessage == 3) { LastStatus = lStatus; }
            else if (lMessage == 4 || lMessage == 5) { Finish(); }
            return 0;
        }

        private void Finish()
        {
            if (current == null) return;
            byte[] data = current.ToArray();
            current = null;
            if (BmpMode && !bmpHeader && data.Length >= 18)
            {
                int headerBytes = BitConverter.ToInt32(data, 14) + 14;
                Array.Copy(BitConverter.GetBytes(data.Length), 0, data, 2, 4);
                Array.Copy(BitConverter.GetBytes(headerBytes), 0, data, 10, 4);
            }
            Pages.Add(data);
        }
    }

    static object ReadProp(IWiaPropertyStorage ps, int id)
    {
        PROPSPEC[] spec = new PROPSPEC[1];
        spec[0].ulKind = 1;
        spec[0].unionmember = new IntPtr(id);
        PROPVARIANT[] pv = new PROPVARIANT[1];
        ps.ReadMultiple(1, spec, pv);
        try
        {
            ushort vt = pv[0].varType;
            if (vt == 8 || vt == 31 || vt == 30)
            {
                string s;
                PropVariantToBSTR(ref pv[0], out s);
                return s;
            }
            if (vt == 2 || vt == 3 || vt == 18 || vt == 19)
            {
                int i;
                PropVariantToInt32(ref pv[0], out i);
                return i;
            }
            if (vt == 72)
            {
                byte[] g = new byte[16];
                Marshal.Copy(pv[0].ptr, g, 0, 16);
                return new Guid(g);
            }
            return null;
        }
        finally { PropVariantClear(ref pv[0]); }
    }

    static string ReadStr(IWiaPropertyStorage ps, int id)
    {
        try { object v = ReadProp(ps, id); return v == null ? "" : v.ToString(); }
        catch { return ""; }
    }
    static int ReadInt(IWiaPropertyStorage ps, int id)
    {
        try { object v = ReadProp(ps, id); return v is int ? (int)v : 0; }
        catch { return 0; }
    }
    static Guid ReadGuid(IWiaPropertyStorage ps, int id)
    {
        try { object v = ReadProp(ps, id); return v is Guid ? (Guid)v : Guid.Empty; }
        catch { return Guid.Empty; }
    }

    static void WriteInt(IWiaPropertyStorage ps, int id, int value)
    {
        PROPSPEC[] spec = new PROPSPEC[1];
        spec[0].ulKind = 1;
        spec[0].unionmember = new IntPtr(id);
        PROPVARIANT[] pv = new PROPVARIANT[1];
        pv[0].varType = 3;
        pv[0].intVal = value;
        ps.WriteMultiple(1, spec, pv, 4098);
    }
    static void TryWriteInt(IWiaPropertyStorage ps, int id, int value)
    {
        try { WriteInt(ps, id, value); } catch { }
    }
    static void WriteGuid(IWiaPropertyStorage ps, int id, Guid value)
    {
        PROPSPEC[] spec = new PROPSPEC[1];
        spec[0].ulKind = 1;
        spec[0].unionmember = new IntPtr(id);
        PROPVARIANT[] pv = new PROPVARIANT[1];
        byte[] bytes = value.ToByteArray();
        IntPtr pGuid = Marshal.AllocCoTaskMem(16);
        Marshal.Copy(bytes, 0, pGuid, 16);
        try
        {
            pv[0].varType = 72;
            pv[0].ptr = pGuid;
            ps.WriteMultiple(1, spec, pv, 4098);
        }
        finally { Marshal.FreeCoTaskMem(pGuid); }
    }
    static bool ReadAttr(IWiaPropertyStorage ps, int id, out uint flags, out int[] vals)
    {
        flags = 0;
        vals = new int[0];
        PROPSPEC[] spec = new PROPSPEC[1];
        spec[0].ulKind = 1;
        spec[0].unionmember = new IntPtr(id);
        uint[] pf = new uint[1];
        PROPVARIANT[] pv = new PROPVARIANT[1];
        ps.GetPropertyAttributes(1, spec, pf, pv);
        flags = pf[0];
        try
        {
            ushort vt = pv[0].varType;
            if ((vt & 0x1000) == 0) return false;
            ushort elem = (ushort)(vt & ~0x1000);
            if (elem != 2 && elem != 3 && elem != 18 && elem != 19) return false;
            int count = (int)pv[0].ca.cElems;
            if (count <= 0 || count > 4096) return false;
            vals = new int[count];
            int stride = (elem == 3 || elem == 19) ? 4 : 2;
            for (int i = 0; i < count; i++)
            {
                if (stride == 4) vals[i] = Marshal.ReadInt32(pv[0].ca.pElems, i * 4);
                else vals[i] = Marshal.ReadInt16(pv[0].ca.pElems, i * 2);
            }
            return true;
        }
        catch { return false; }
        finally { try { PropVariantClear(ref pv[0]); } catch { } }
    }

    static int NextNearest(int[] vals, int start, int wanted)
    {
        int best = vals[start];
        int bestDiff = Math.Abs(best - wanted);
        for (int i = start + 1; i < vals.Length; i++)
        {
            int diff = Math.Abs(vals[i] - wanted);
            if (diff < bestDiff) { bestDiff = diff; best = vals[i]; }
        }
        return best;
    }

    static int ChooseNearest(IWiaPropertyStorage ps, int id, int wanted, int fallback)
    {
        try
        {
            uint flags;
            int[] vals;
            if (ReadAttr(ps, id, out flags, out vals))
            {
                if ((flags & 0x20) != 0 && vals.Length >= 3) return NextNearest(vals, 2, wanted);
                if ((flags & 0x10) != 0 && vals.Length >= 4)
                {
                    int min = vals[0], max = vals[2], step = vals[3];
                    int v = wanted;
                    if (min > 0 && v < min) v = min;
                    if (max > 0 && v > max) v = max;
                    if (step > 1 && min >= 0) v = min + ((v - min) / step) * step;
                    return v;
                }
            }
        }
        catch { }
        return fallback;
    }

    static int ClampToAllowed(IWiaPropertyStorage ps, int id, int value)
    {
        try
        {
            uint flags;
            int[] vals;
            if (ReadAttr(ps, id, out flags, out vals))
            {
                if ((flags & 0x10) != 0 && vals.Length >= 4)
                {
                    int min = vals[0], max = vals[2];
                    if (min > 0 && value < min) value = min;
                    if (max > 0 && value > max) value = max;
                    return value;
                }
                if ((flags & 0x20) != 0 && vals.Length >= 3) return NextNearest(vals, 2, value);
            }
        }
        catch { }
        return value;
    }

    static bool AllowsValue(IWiaPropertyStorage ps, int id, int value)
    {
        try
        {
            uint flags;
            int[] vals;
            if (!ReadAttr(ps, id, out flags, out vals)) return true;
            if ((flags & 0x20) != 0 && vals.Length >= 3)
            {
                for (int i = 2; i < vals.Length; i++) { if (vals[i] == value) return true; }
                return false;
            }
            if ((flags & 0x10) != 0 && vals.Length >= 4)
            {
                int min = vals[0], max = vals[2];
                return value >= min && (max <= 0 || value <= max);
            }
        }
        catch { }
        return true;
    }
    static List<DevInfo> EnumerateDevices(out IWiaDevMgr10 mgr)
    {
        mgr = (IWiaDevMgr10)new WiaDevMgr10();
        List<DevInfo> list = new List<DevInfo>();
        IEnumWIA_DEV_INFO en = mgr.EnumDeviceInfo(0x10);
        IWiaPropertyStorage[] devs = new IWiaPropertyStorage[1];
        uint fetched;
        while (en.Next(1, devs, out fetched) == 0 && fetched == 1)
        {
            IWiaPropertyStorage d = devs[0];
            string id = ReadStr(d, 2);
            string name = ReadStr(d, 7);
            if (name.Length == 0) name = ReadStr(d, 4);
            int dtype = ReadInt(d, 5);
            if (id.Length > 0)
            {
                DevInfo dev = new DevInfo();
                dev.id = id;
                dev.name = name.Length > 0 ? name : id;
                dev.type = dtype;
                list.Add(dev);
            }
        }
        return list;
    }

    static IWiaItem OpenScanItem(IWiaDevMgr10 mgr, string deviceId, out IWiaPropertyStorage storage, out string itemName)
    {
        storage = null;
        itemName = "";
        object rootObj = mgr.CreateDevice(deviceId);
        if (rootObj == null) return null;
        IWiaItem root = (IWiaItem)rootObj;
        List<IWiaItem> items = new List<IWiaItem>();
        try
        {
            IEnumWiaItem ien = root.EnumChildItems();
            if (ien != null)
            {
                IWiaItem[] arr = new IWiaItem[1];
                uint fetched;
                while (ien.Next(1, arr, out fetched) == 0 && fetched == 1) items.Add(arr[0]);
            }
        }
        catch { }
        if (items.Count == 0) items.Add(root);
        IWiaItem best = null;
        IWiaPropertyStorage bestPs = null;
        string bestName = "";
        int bestScore = 0;
        foreach (IWiaItem it in items)
        {
            IWiaPropertyStorage ps = null;
            string nm = "";
            int xres = 0;
            try
            {
                ps = (IWiaPropertyStorage)it;
                nm = ReadStr(ps, 4098);
                xres = ReadInt(ps, 6147);
            }
            catch { continue; }
            if (xres <= 0) continue;
            string low = nm.ToLowerInvariant();
            int score = 1;
            if (low.IndexOf("flatbed") >= 0) score = 3;
            else if (low.IndexOf("scan") >= 0) score = 2;
            if (best == null || score > bestScore) { best = it; bestPs = ps; bestName = nm; bestScore = score; }
        }
        storage = bestPs;
        itemName = bestName;
        return best;
    }

    public static ScannerInfo[] List()
    {
        List<ScannerInfo> result = new List<ScannerInfo>();
        try
        {
            IWiaDevMgr10 mgr;
            List<DevInfo> devs = EnumerateDevices(out mgr);
            List<DevInfo> usable = new List<DevInfo>();
            List<string> vendorNames = new List<string>();
            // Vendor WIA drivers (type 1) first: opening an eSCL device that
            // shares the name can switch the printer into eSCL mode and make
            // the vendor scanner interface disappear.
            foreach (DevInfo dev in devs)
            {
                if (dev.type != 1) continue;
                IWiaPropertyStorage storage;
                string itemName;
                IWiaItem item = null;
                try { item = OpenScanItem(mgr, dev.id, out storage, out itemName); }
                catch { item = null; }
                if (item != null)
                {
                    usable.Add(dev);
                    vendorNames.Add(dev.name.ToLowerInvariant());
                }
            }
            foreach (DevInfo dev in devs)
            {
                if (dev.type == 1) continue;
                if (vendorNames.Contains(dev.name.ToLowerInvariant())) continue;
                IWiaPropertyStorage storage;
                string itemName;
                IWiaItem item = null;
                try { item = OpenScanItem(mgr, dev.id, out storage, out itemName); }
                catch { item = null; }
                if (item != null) usable.Add(dev);
            }
            foreach (DevInfo dev in usable)
            {
                ScannerInfo info = new ScannerInfo();
                info.id = dev.id;
                info.name = dev.name;
                result.Add(info);
            }
        }
        catch { }
        return result.ToArray();
    }
    public static ScanResult Scan(string wantedId, string outDir, int dpi)
    {
        ScanResult res = new ScanResult();
        res.ok = false;
        res.file = "";
        res.format = "";
        res.error = "";
        res.dpi = dpi;
        res.scanner = "";
        try
        {
            if (String.IsNullOrEmpty(outDir)) { res.error = "No scans folder."; return res; }
            IWiaDevMgr10 mgr;
            List<DevInfo> devs = EnumerateDevices(out mgr);
            DevInfo chosen = null;
            string want = String.IsNullOrEmpty(wantedId) ? "" : wantedId.Trim().ToLowerInvariant();
            if (want.Length > 0)
            {
                foreach (DevInfo d in devs)
                {
                    if (d.id.ToLowerInvariant() == want) { chosen = d; break; }
                }
            }
            if (chosen == null)
            {
                // A vendor WIA driver (type 1) wins over an eSCL device with
                // the same name; otherwise the first usable scanner answers.
                foreach (DevInfo d in devs)
                {
                    if (d.type != 1) continue;
                    IWiaPropertyStorage st;
                    string nm;
                    IWiaItem it = null;
                    try { it = OpenScanItem(mgr, d.id, out st, out nm); }
                    catch { it = null; }
                    if (it != null) { chosen = d; break; }
                }
            }
            if (chosen == null)
            {
                foreach (DevInfo d in devs)
                {
                    IWiaPropertyStorage st;
                    string nm;
                    IWiaItem it = null;
                    try { it = OpenScanItem(mgr, d.id, out st, out nm); }
                    catch { it = null; }
                    if (it != null) { chosen = d; break; }
                }
            }
            if (chosen == null)
            {
                res.error = "No scanner was found on this computer.";
                return res;
            }
            IWiaPropertyStorage ps;
            string itemName;
            IWiaItem item = OpenScanItem(mgr, chosen.id, out ps, out itemName);
            if (item == null || ps == null)
            {
                res.error = "The scanner \"" + chosen.name + "\" has no scanning item.";
                return res;
            }
            res.scanner = chosen.name;

            int origXRes = ReadInt(ps, 6147);
            int origYRes = ReadInt(ps, 6148);
            int origXExt = ReadInt(ps, 6151);
            int origYExt = ReadInt(ps, 6152);
            if (origXRes <= 0) origXRes = dpi > 0 ? dpi : 200;
            if (origYRes <= 0) origYRes = origXRes;

            int wantX = ChooseNearest(ps, 6147, dpi > 0 ? dpi : 200, origXRes);
            int wantY = ChooseNearest(ps, 6148, wantX, origYRes);
            TryWriteInt(ps, 6147, wantX);
            TryWriteInt(ps, 6148, wantY);
            int usedX = ReadInt(ps, 6147);
            int usedY = ReadInt(ps, 6148);
            if (usedX <= 0) usedX = wantX;
            if (usedY <= 0) usedY = wantY;
            res.dpi = usedX;

            // A4 scan area at the actual resolution (210 x 297 mm), never larger
            // than the scanner's own default area: the full 8.5 x 14 in platen
            // some drivers report makes the eSCL firmware refuse the job.
            int a4X = (int)Math.Round(210.0 / 25.4 * usedX);
            int a4Y = (int)Math.Round(297.0 / 25.4 * usedY);
            int origXScaled = origXExt > 0 && origXRes > 0 ? (int)Math.Round((double)origXExt * usedX / origXRes) : 0;
            int origYScaled = origYExt > 0 && origYRes > 0 ? (int)Math.Round((double)origYExt * usedY / origYRes) : 0;
            int xext = origXScaled > 0 ? Math.Min(a4X, origXScaled) : a4X;
            int yext = origYScaled > 0 ? Math.Min(a4Y, origYScaled) : a4Y;
            TryWriteInt(ps, 6149, 0);
            TryWriteInt(ps, 6150, 0);
            TryWriteInt(ps, 6151, ClampToAllowed(ps, 6151, xext));
            TryWriteInt(ps, 6152, ClampToAllowed(ps, 6152, yext));

            if (AllowsValue(ps, 4103, 3)) TryWriteInt(ps, 4103, 3);
            Guid bmp = new Guid("b96b3cab-0728-11d3-9d7b-0000f81ef32e");
            Guid memoryBmp = new Guid("b96b3caa-0728-11d3-9d7b-0000f81ef32e");
            bool bmpMode = false;
            try
            {
                WriteGuid(ps, 4106, bmp);
                Guid got = ReadGuid(ps, 4106);
                bmpMode = got == bmp || got == memoryBmp;
            }
            catch { }
            if (!bmpMode)
            {
                try
                {
                    WriteGuid(ps, 4106, memoryBmp);
                    Guid got = ReadGuid(ps, 4106);
                    bmpMode = got == bmp || got == memoryBmp;
                }
                catch { }
            }
            if (!AllowsValue(ps, 4108, 128))
            {
                res.error = "The scanner \"" + chosen.name + "\" does not support stream scanning.";
                return res;
            }
            TryWriteInt(ps, 4108, 128);
            BandCallback cb = new BandCallback();
            cb.BmpMode = bmpMode;
            IWiaDataTransfer transfer = (IWiaDataTransfer)item;
            WIA_DATA_TRANSFER_INFO info = new WIA_DATA_TRANSFER_INFO();
            info.ulSize = (uint)Marshal.SizeOf(typeof(WIA_DATA_TRANSFER_INFO));
            info.ulBufferSize = (uint)Math.Max(131072 * 2, ReadInt(ps, 4118));
            info.bDoubleBuffer = true;
            int hr = transfer.idtGetBandedData(ref info, cb);
            if (cb.Pages.Count == 0)
            {
                res.error = WiaError(hr, cb);
                return res;
            }
            byte[] data = cb.Pages[0];
            if (data == null || data.Length < 16)
            {
                res.error = "The scanner returned an empty picture.";
                return res;
            }
            string format = DetectFormat(data, bmpMode);
            string ext = format == "jpeg" ? ".jpg" : format == "png" ? ".png" : format == "tiff" ? ".tif" : ".bmp";
            Directory.CreateDirectory(outDir);
            string target = Path.Combine(outDir, "wia-scan" + ext);
            File.WriteAllBytes(target, data);
            res.ok = true;
            res.file = target;
            res.format = format;
            return res;
        }
        catch (Exception e)
        {
            res.error = "The scanner failed: " + e.Message;
            return res;
        }
    }

    static string DetectFormat(byte[] data, bool bmpMode)
    {
        if (data.Length >= 2 && data[0] == 0xFF && data[1] == 0xD8) return "jpeg";
        if (data.Length >= 8 && data[0] == 0x89 && data[1] == 0x50 && data[2] == 0x4E && data[3] == 0x47) return "png";
        if (data.Length >= 4 && ((data[0] == 0x49 && data[1] == 0x49 && data[2] == 0x2A && data[3] == 0x00) || (data[0] == 0x4D && data[1] == 0x4D && data[2] == 0x00 && data[3] == 0x2A))) return "tiff";
        if (data.Length >= 2 && data[0] == 0x42 && data[1] == 0x4D) return "bmp";
        return bmpMode ? "bmp" : "bin";
    }

    static string WiaError(int hr, BandCallback cb)
    {
        uint code = (uint)hr;
        if (code == 0x8019019Cu) return "The scanner did not accept the scan settings or is busy (HTTP 412). Wait a moment and try again.";
        if (code == 0x80210006u) return "The scanner is busy. Wait a moment and try again.";
        if (code == 0x80210005u) return "The scanner is offline.";
        if (code == 0x80210002u) return "Paper jam in the scanner.";
        if (code == 0x80210003u) return "The scanner has no paper to scan.";
        if (code == 0x80210016u) return "The scanner cover is open.";
        if (code == 0x80210017u) return "The scanner lamp is off.";
        if (code == 0x80210007u) return "The scanner is warming up. Try again in a moment.";
        if (code == 0x8021000Au) return "The scanner could not be reached.";
        if (code == 0x8021000Cu) return "The scanner does not accept the scan settings.";
        if (code == 0x8021000Du) return "The scanner is locked.";
        if (code == 0x8021000Eu) return "The scanner driver failed. Reconnect the scanner and try again.";
        if (code == 0x80210015u) return "The scanner is not connected.";
        if ((code & 0xFFFF0000u) == 0x80190000u)
        {
            return "The scanner refused the scan (HTTP " + (code & 0xFFFFu) + ").";
        }
        if (code == 0) return "The scanner returned no picture.";
        return "The scanner failed (0x" + code.ToString("X8") + ").";
    }
}
'@
  $mode = [string]$env:SCAN_DEVICE_MODE
  if ($mode -eq 'list') {
    $found = @()
    foreach ($s in [InsuranceWiaScanner]::List()) { $found += @{ id = [string]$s.id; name = [string]$s.name } }
    Emit @{ ok = $true; scanners = $found }
    exit 0
  }
  $dpi = 200
  if ($env:SCAN_DPI) { try { $dpi = [int]$env:SCAN_DPI } catch { $dpi = 200 } }
  $result = [InsuranceWiaScanner]::Scan([string]$env:SCAN_SCANNER_ID, [string]$env:SCAN_OUT_DIR, $dpi)
  if (-not $result.ok) { Emit @{ ok = $false; error = [string]$result.error }; exit 0 }
  $raw = [string]$result.file
  $format = [string]$result.format
  if ($format -eq 'bin') { Emit @{ ok = $false; error = 'The scanner returned an unknown picture format.' }; exit 0 }
  $final = $raw
  if ($format -ne 'jpeg') {
    try {
      Add-Type -AssemblyName System.Drawing
      $converted = Join-Path ([string]$env:SCAN_OUT_DIR) 'wia-scan.jpg'
      $image = [System.Drawing.Image]::FromFile($raw)
      try {
        $codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' } | Select-Object -First 1
        $params = New-Object System.Drawing.Imaging.EncoderParameters 1
        $params.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter ([System.Drawing.Imaging.Encoder]::Quality, [long]90)
        $image.Save($converted, $codec, $params)
      } finally {
        $image.Dispose()
      }
      $final = $converted
      Remove-Item -LiteralPath $raw -Force -ErrorAction SilentlyContinue
    } catch {
      # The scans pipeline reads BMP, PNG and TIFF too; keep the scanner's picture.
      $final = $raw
    }
  }
  Emit @{ ok = $true; files = @($final); dpi = [int]$result.dpi; scanner = [string]$result.scanner }
} catch {
  Emit @{ ok = $false; error = [string]$_.Exception.Message }
}
`;

// The scanners the WIA script finds carry this prefix on their id: it tells
// the Settings picker it is a fallback device and tells scanFlatbedInto which
// script to ask.
export const WIA_SCANNER_PREFIX = "wia:";

// Runs one of the two scanner scripts: the scanner writes its picture into the
// folder SCAN_OUT_DIR and the answer lists the files it wrote.
async function runScanAnswer(script, env, timeoutMs, viaStdin = false) {
  const runner = viaStdin ? runPowerShellScript : runPowerShell;
  const { code, stdout, stderr } = await runner(script, env, timeoutMs);
  const line = stdout.trim().split(/\r?\n/).pop() || "";
  let answer;
  try {
    answer = JSON.parse(line);
  } catch {
    throw new Error(`The scanner gave no answer (exit ${code}): ${stderr.trim() || line}`);
  }
  if (!answer.ok) throw new Error(answer.error || "The scan failed.");
  return answer;
}

async function runScanScript(env, timeoutMs = SCAN_TIMEOUT_MS) {
  return runScanAnswer(SCAN_SCRIPT, env, timeoutMs);
}

async function runWiaScanScript(env, timeoutMs = SCAN_TIMEOUT_MS) {
  return runScanAnswer(WIA_SCAN_SCRIPT, env, timeoutMs, true);
}

// The scanners Windows knows: [{ id, name }]. The id is what the Settings tab
// stores as the default scanner; the name is what it shows. The Windows
// scanner API's devices come first; scanners only the WIA fallback sees (a
// printer's built-in eSCL scanner) follow with a WIA_SCANNER_PREFIX id. A
// scanner both paths see is listed once, under the Windows scanner API.
export async function listScanners({ run = runScanScript, runWia = runWiaScanScript } = {}) {
  const answer = await run({ SCAN_DEVICE_MODE: "list" });
  const listed = [].concat(answer.scanners || []).map((entry) =>
    entry && typeof entry === "object"
      ? { id: String(entry.id || ""), name: String(entry.name || entry.id || "") }
      : { id: String(entry || ""), name: String(entry || "") }
  );
  let extra = [];
  try {
    const wiaAnswer = await runWia({ SCAN_DEVICE_MODE: "list" });
    extra = [].concat(wiaAnswer.scanners || []).map((entry) => {
      const id = String((entry && entry.id) || "");
      const name = String((entry && entry.name) || id);
      return {
        id: id.startsWith(WIA_SCANNER_PREFIX) ? id : WIA_SCANNER_PREFIX + id,
        name,
      };
    });
  } catch (err) {
    // The WIA path is a fallback for scanners the Windows scanner API misses;
    // a machine without it still lists the scanners above.
  }
  const seen = new Set(
    listed.map((scanner) => scanner.name.trim().toLowerCase()).filter(Boolean)
  );
  return listed.concat(
    extra.filter(
      (scanner) =>
        scanner.id.length > WIA_SCANNER_PREFIX.length &&
        !seen.has(scanner.name.trim().toLowerCase())
    )
  );
}

// One page from the flatbed scanner at `dpi` (200), dropped into `dir` as a new
// scan file (`kiosk-<time>.<ext>`, the extension the scanner delivered). The
// scanner writes into a fresh temporary folder, so a half-written or abandoned
// scan never appears in the scans folder: the watcher sees only the finished
// picture arrive. `scanner` is the device id chosen in the Settings tab ("" =
// the first flatbed scanner); a `wia:` id asks the WIA fallback script
// directly. When the Windows scanner API reports no flatbed scanner (a
// printer's built-in eSCL scanner is not a WIA "scanner" device), the WIA
// fallback answers instead. `run` / `runWia` are the PowerShell bridges (for
// tests).
const WIA_FALLBACK_ERROR = /no (?:flatbed |compatible )?scanner was found/i;

export async function scanFlatbedInto(
  dir,
  {
    dpi = SCAN_DPI,
    scanner = "",
    run = runScanScript,
    runWia = runWiaScanScript,
    convert = convertScanImageToPng,
    timeoutMs = SCAN_TIMEOUT_MS,
    log = console,
  } = {}
) {
  if (!dir) return { ok: false, error: "No scans folder." };
  const scansDir = path.resolve(String(dir));
  let temp = "";
  try {
    fs.mkdirSync(scansDir, { recursive: true });
    temp = fs.mkdtempSync(path.join(os.tmpdir(), "insurance-scan-"));
    const asked = Math.max(1, Math.round(Number(dpi) || SCAN_DPI));
    const wanted = String(scanner || "");
    const viaWia = wanted.startsWith(WIA_SCANNER_PREFIX);
    const env = {
      SCAN_DEVICE_MODE: "scan",
      SCAN_OUT_DIR: temp,
      SCAN_DPI: String(asked),
      SCAN_SCANNER_ID: viaWia ? wanted.slice(WIA_SCANNER_PREFIX.length) : wanted,
    };
    let answer = null;
    let wsdError = null;
    if (!viaWia) {
      try {
        answer = await run(env, timeoutMs);
      } catch (err) {
        const message = String((err && err.message) || err);
        // Only a "no flatbed scanner here" answer falls through to WIA: a
        // scanner that is there but failed (paper jam, busy) says its own
        // error and is not asked a second time.
        if (!WIA_FALLBACK_ERROR.test(message)) throw err;
        wsdError = err;
      }
    }
    if (!answer) {
      try {
        answer = await runWia(env, timeoutMs);
      } catch (err) {
        const message = String((err && err.message) || err);
        if (!message && wsdError) throw wsdError;
        throw new Error(message || String((wsdError && wsdError.message) || "The scan failed."));
      }
    }
    const produced = [].concat(answer && answer.files ? answer.files : [])
      .map((file) => path.resolve(String(file || "")))
      .filter((file) => {
        // Only what the scanner put inside the temporary folder is moved: a
        // stray path in the answer must never move a file from elsewhere.
        const relative = path.relative(temp, file);
        return Boolean(relative) && !relative.startsWith("..") && !path.isAbsolute(relative);
      });
    if (produced.length === 0) {
      return { ok: false, error: "The scanner returned no picture." };
    }
    let source = produced[0];
    if (!fs.existsSync(source)) return { ok: false, error: "The scanner's picture is missing." };
    // Electron's nativeImage only decodes PNG and JPEG. Keep every picture the
    // scanner delivers in one of those formats: a BMP or TIFF is converted
    // (losslessly) before it is moved into the scans folder, so the preview,
    // straightening and OCR never see a picture the image decoder cannot open.
    const sourceExt = path.extname(source).toLowerCase();
    if (sourceExt !== ".jpg" && sourceExt !== ".jpeg" && sourceExt !== ".png") {
      let format = "unknown";
      try {
        format = scanImageFormat(await fs.promises.readFile(source));
      } catch {
        // The conversion error below carries the useful reason.
      }
      try {
        const converted = await convert(source);
        if (!converted || !Buffer.isBuffer(converted.png) || converted.png.length === 0) {
          throw new Error("The converter returned no picture.");
        }
        const picture = path.join(temp, `scan-${Date.now()}-converted.png`);
        fs.writeFileSync(picture, converted.png);
        source = picture;
        log.log(
          `[Scans] Converted the scanner's ${format === "unknown" ? "unsupported" : format.toUpperCase()} picture to PNG.`
        );
      } catch (err) {
        const message = String((err && err.message) || err);
        log.error(`[Scans] The scanner's picture could not be converted: ${message}`);
        return {
          ok: false,
          error: `The scanner saved the picture in a format the app cannot open, and it could not be converted: ${message}`,
        };
      }
    }
    const ext = (path.extname(source) || ".jpg").toLowerCase();
    const name = `kiosk-${Date.now()}${ext}`;
    const target = path.join(scansDir, name);
    try {
      fs.renameSync(source, target);
    } catch (err) {
      // A temp folder on another volume: a copy, then.
      fs.copyFileSync(source, target);
    }
    const used = Math.round(Number(answer.dpi) || asked);
    const usedScanner = String((answer && answer.scanner) || "");
    log.log(
      `[Scans] Scanned one page from the flatbed at ${used} dpi: ${name}` +
        `${usedScanner ? ` (${usedScanner})` : ""}`
    );
    return { ok: true, file: target, name, dpi: used, scanner: usedScanner };
  } catch (err) {
    const message = String((err && err.message) || err);
    log.error(`[Scans] The flatbed scan failed: ${message}`);
    return { ok: false, error: message };
  } finally {
    if (temp) {
      try {
        fs.rmSync(temp, { recursive: true, force: true });
      } catch (err) {
        // A leftover temp folder is harmless; the next scan makes its own.
      }
    }
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ---------------------------------------------------------------------------
// Box layout
// ---------------------------------------------------------------------------
// The documents are forms: every value sits in a printed box. The engine only
// reports reading order, but it gives every word its rectangle, so the words are
// grouped into the cells of the printed boxes: a word joins the cell beside it
// while the gap is narrower than a box border. A wide gap starts a new cell.
const ROW_OVERLAP = 0.5; // share of the smaller word height two words must share
const CELL_GAP = 1.2; // word gap, in line heights, that counts as a box edge
export const CELL_SEPARATOR = "\t";

const median = (values) => {
  const sorted = values.filter((value) => value > 0).sort((a, b) => a - b);
  if (sorted.length === 0) return 0;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};

// Words -> the printed cells of the page, in reading order. A word joins the
// cell on its left while the gap is narrower than a printed border and both sit
// on one printed line; a wider gap starts the next cell. `row` counts the
// printed lines of the page: the cells of one line share it.
function pageCells(lines, { cellGap = CELL_GAP } = {}) {
  const words = [];
  for (const line of lines || []) {
    for (const word of line.words || []) {
      if (word.text) words.push(word);
    }
  }
  const lineHeight = median(words.map((word) => word.height));
  if (words.length === 0 || lineHeight === 0) return { cells: [], lineHeight: 0 };
  const gapWidth = cellGap * lineHeight;

  // The words are taken left to right. A word joins a cell when it touches the
  // cell's last word - the gap is narrower than a printed border and both sit on
  // one printed line. Taking them by x keeps a cell on one line: it is always
  // the next word across that is offered, never a word from the row below.
  const cells = [];
  for (const word of [...words].sort((a, b) => a.x - b.x || a.y - b.y)) {
    let cell = null;
    let nearest = Infinity;
    for (const open of cells) {
      const gap = word.x - open.right;
      if (gap > gapWidth || gap < -gapWidth) continue;
      const last = open.words[open.words.length - 1];
      const overlap =
        Math.min(last.y + last.height, word.y + word.height) - Math.max(last.y, word.y);
      if (overlap < ROW_OVERLAP * Math.min(last.height, word.height)) continue;
      if (gap < nearest) {
        nearest = gap;
        cell = open;
      }
    }
    if (!cell) {
      cell = { words: [] };
      cells.push(cell);
    }
    cell.words.push(word);
    cell.x = Math.min(cell.x === undefined ? word.x : cell.x, word.x);
    cell.right = Math.max(cell.right || 0, word.x + word.width);
    cell.top = Math.min(cell.top === undefined ? word.y : cell.top, word.y);
    cell.bottom = Math.max(cell.bottom || 0, word.y + word.height);
  }

  // The cells of one printed line are a row: a cell joins the row before it
  // while it sits on the line of that row's first cell. (The first cell, not the
  // row as it has grown: a tall cell would otherwise pull the rows below it in.)
  const rows = [];
  for (const cell of [...cells].sort((a, b) => a.top - b.top || a.x - b.x)) {
    const row = rows[rows.length - 1];
    const overlap = row ? Math.min(row.bottom, cell.bottom) - Math.max(row.top, cell.top) : 0;
    if (row && overlap >= ROW_OVERLAP * Math.min(row.bottom - row.top, cell.bottom - cell.top)) {
      cell.row = row.id;
      continue;
    }
    cell.row = rows.length + 1;
    rows.push({ id: cell.row, top: cell.top, bottom: cell.bottom });
  }

  return {
    cells: cells
      .sort((a, b) => a.row - b.row || a.x - b.x)
      .map((cell) => ({
        text: [...cell.words]
          .sort((a, b) => a.x - b.x)
          .map((word) => word.text)
          .join(" "),
        row: cell.row,
        x: cell.x,
        right: cell.right,
        top: cell.top,
        bottom: cell.bottom,
      })),
    lineHeight,
  };
}

// The cells per row, e.g. [["(A) PLAKA", "34TEST123"]].
export function layoutRows(lines, options = {}) {
  const { cells } = pageCells(lines, options);
  const rows = [];
  let row = null;
  for (const cell of [...cells].sort((a, b) => a.row - b.row || a.x - b.x)) {
    if (!row || row.id !== cell.row) {
      row = { id: cell.row, cells: [] };
      rows.push(row);
    }
    row.cells.push(cell.text);
  }
  return rows.map((printed) => printed.cells);
}

// ---------------------------------------------------------------------------
// Field layout
// ---------------------------------------------------------------------------
// Every field of these forms is printed as a code and a name - "(D.1) MARKASI"
// - in the top left of its box, with the data in the box below it (or, in a
// wide box, on the same line to its right). The data is centred in its box, so
// where it starts says nothing about the field it belongs to: only the label
// above it does. So the label of a field is found first, then the other cells
// are tied to the closest label above them.
const FIELD_CODE = /^[(\[][^)\]]{0,12}[)\]]/; // "(A)", "(D.1)", "(Z.3.4)"
const LABEL_ANCHOR = 1.5; // a column's labels start within this many line heights
const INLINE_VALUE = 12; // data right of its label on the same line, same box
const SIDEWAYS = 0.25; // what a line height of sideways distance counts against

// A label starts at its printed code. The reader now and then puts a speck in
// front of the bracket (a feather read as ";" or "4,"), so the few characters
// before the bracket are not part of the label.
function codeText(text) {
  const start = text.search(/[(\[]/);
  return start > 0 && start <= 4 ? text.slice(start).trim() : text;
}

// Where the labels of the page start, left to right: the columns of the form.
// Grouped so that the small differences of one column ("(A)" at 128, "(D.1)" at
// 127) are one anchor.
function labelAnchors(cells, lineHeight) {
  const anchors = [];
  for (const x of cells.map((cell) => cell.x).sort((a, b) => a - b)) {
    const last = anchors[anchors.length - 1];
    if (last && x - last.sum / last.count <= LABEL_ANCHOR * lineHeight) {
      last.sum += x;
      last.count += 1;
    } else {
      anchors.push({ sum: x, count: 1 });
    }
  }
  return anchors.map((anchor) => anchor.sum / anchor.count);
}

// The label above a cell: the closest one in height, with the sideways distance
// counted for less (a column of labels is walked down, so the label of one row
// is closer sideways but a whole row further away).
function labelAbove(fields, cell) {
  let best = null;
  let bestScore = Infinity;
  for (const field of fields) {
    if (field.top >= cell.top) continue; // below the data it would label
    const down = Math.max(0, cell.top - field.bottom);
    const sideways = Math.max(0, Math.max(field.x - cell.right, cell.x - field.right));
    const score = down + SIDEWAYS * sideways;
    if (score < bestScore) {
      bestScore = score;
      best = field;
    }
  }
  return best;
}

// The fields of one page, in reading order: [[label, data], ...] with an entry
// per label - the data is everything printed in its box, joined by spaces - and
// a cell with no label above it left as a line of its own. Falls back to the
// printed rows when the page carries no field codes at all.
export function fieldRows(lines, options = {}) {
  const { cells, lineHeight } = pageCells(lines, options);
  if (cells.length === 0) return [];

  // A label is its printed code. The reader also mangles a code now and then
  // ("(C.1.2)AD1" can come back as "(C.ı.2jAD1"), so a cell opening with a
  // bracket at one of the anchors of the page is a label too.
  const anchors = labelAnchors(
    cells.filter((cell) => FIELD_CODE.test(codeText(cell.text))),
    lineHeight
  );
  if (anchors.length === 0) return layoutRows(lines, options);
  const isLabel = (cell) => {
    const text = codeText(cell.text);
    return (
      FIELD_CODE.test(text) ||
      (text.startsWith("(") &&
        anchors.some((anchor) => Math.abs(anchor - cell.x) <= LABEL_ANCHOR * lineHeight))
    );
  };

  const fields = [];
  const loose = [];
  let label = null; // the last label read, which the cells beside it belong to
  for (const cell of cells) {
    // pageCells reads the page row by row, left to right.
    if (isLabel(cell)) {
      label = {
        label: codeText(cell.text),
        row: cell.row,
        top: cell.top,
        bottom: cell.bottom,
        x: cell.x,
        right: cell.right,
        values: [],
      };
      fields.push(label);
      continue;
    }
    // The data belongs to the label above it. It is centred in its box, so the
    // column it starts in says nothing, but a label whose box reaches across
    // the data is the one above it.
    const above = labelAbove(fields, cell);
    if (above && Math.min(above.right, cell.right) - Math.max(above.x, cell.x) > 0) {
      above.values.push(cell.text);
      continue;
    }
    // Data printed to the right of its label, on the label's own line, is in the
    // same box while it is close by; anything to its left or further right is
    // another box.
    const sameLine =
      label &&
      label.row === cell.row &&
      Math.min(label.bottom, cell.bottom) - Math.max(label.top, cell.top) >=
        ROW_OVERLAP * Math.min(label.bottom - label.top, cell.bottom - cell.top);
    if (
      sameLine &&
      cell.x >= label.right &&
      cell.x - label.right <= INLINE_VALUE * lineHeight
    ) {
      label.values.push(cell.text);
      continue;
    }
    if (above) above.values.push(cell.text);
    else loose.push(cell);
  }

  const rows = fields.map((field) => ({
    top: field.top,
    x: field.x,
    cells: [field.label, field.values.join(" ")].filter(Boolean),
  }));
  for (const cell of loose) {
    rows.push({ top: cell.top, x: cell.x, cells: [cell.text] });
  }
  rows.sort((a, b) => a.top - b.top || a.x - b.x);
  return rows.map((row) => row.cells);
}

// The saved text of one page: one line per field - its label, a tab, its data -
// with a line per printed row when the page carries no field codes. Falls back
// to the engine's own text when no rectangles came back.
export function pageText(page) {
  const texts = (page && page.texts) || [];
  const engine = texts.find((entry) => entry.lines && entry.lines.length) || texts[0];
  if (!engine) return "";
  const rows = fieldRows(engine.lines);
  if (rows.length === 0) return (engine.text || "").trim();
  return rows.map((cells) => cells.join(CELL_SEPARATOR)).join("\n");
}

// ---------------------------------------------------------------------------
// What a scan gives the form
// ---------------------------------------------------------------------------
// The labels a scanned registration certificate prints, mapped onto the same
// keys the Bulins form uses (see ./bulinsFields.js). The words are Turkish,
// which is the language the engine reads the scans in.
//
// The mapping is deliberately generous: a value is taken whenever its label is
// recognised, and a value that does not look like what its field expects is
// still kept - the form outlines that one in orange instead of throwing it away
// (see scanFieldLooksOff below).
export const SCAN_FIELD_LABELS = [
  ["CarNumber", ["plaka"]],
  ["Vin", ["şasi", "sasi", "şase", "sase"]],
  ["EngineNumber", ["motor no", "motor numarasi"]],
  ["Make", ["markasi", "marka"]],
  ["Model", ["ticari adi", "tipi"]],
  ["ModelYear", ["model yili"]],
  ["Colour", ["renk"]],
  ["RegistrationDate", ["tescil tarihi", "ilk tescil", "tescil"]],
  ["VehicleClass", ["arac sinifi", "arac cinsi", "cinsi"]],
  ["Fuel", ["yakit"]],
  ["EngineCapacity", ["motor hacmi", "hacmi"]],
  ["OwnerName", ["adi soyadi", "ad soyad", "sahibi"]],
  ["OwnerAddress", ["adres"]],
];

// The words printed on a registration certificate, used to tell a right-way-up
// read from an upside-down one: an upright page carries several of them, a page
// read upside down comes back as gibberish and carries none. This is what
// decides the way up when the QR code cannot be read (see src/scanOrient.js).
export const SCAN_VOTE_WORDS = [
  "plaka", "şasi", "sasi", "şase", "sase", "motor no", "motor numarasi", "markasi", "marka",
  "ticari adi", "ticari ismi", "tipi", "model yili", "renk", "tescil tarihi", "ilk tescil",
  "tescil", "araç sinifi", "araç cinsi", "cinsi", "yakit", "yakit cinsi", "motor hacmi",
  "hacmi", "adi soyadi", "ad soyad", "sahibi", "adres", "adresi", "tarihi",
  "noter", "noterin", "belge", "seri", "imza", "mühür", "muhur", "satis", "satış", "sayi",
  "sayı", "vergi", "kimlik", "hususi", "nakli", "yük", "yuk", "azami", "ağirlik", "agirlik",
  "silindir", "koltuk", "katar", "güç", "guc", "onay", "dizel", "benzin", "arac", "araç",
  "beyaz", "siyah", "gri", "kirmizi", "kırmızı", "mavi", "panelvan", "kamyonet", "otomobil",
  "motosiklet", "ticaret", "limited", "şirketi", "sirketi", "sanayi", "mahalle", "cadde",
];

/** How many of the certificate's printed words an OCR read contains. */
export function scanWordHits(text) {
  // Turkish dotted/dotless i: "TESCİL".toLowerCase() has a combining dot, so
  // it is dropped first (see scanRecord).
  const plain = String(text || "")
    .toLowerCase()
    .replace(/\u0307/g, "");
  let hits = 0;
  for (const word of SCAN_VOTE_WORDS) {
    if (plain.includes(word)) hits += 1;
  }
  return hits;
}

// The value a scan typed into the form is checked against these shapes only to
// decide whether to outline it in orange. Nothing is refused for failing them:
// a misread VIN is still typed in, because retyping 17 characters is exactly
// the work this flow exists to remove.
// A plate is a short run of letters and digits that contains both ("34CGR718",
// "CA1234AB", a plate read with a stray character). The range is deliberately
// generous: the check only decides whether to outline the field, and a real
// foreign plate must not be flagged as wrong.
const PLATE_SHAPE = /^(?=.*[A-Z])(?=.*\d)[A-Z0-9]{6,9}$/;
const VIN_SHAPE = /^[A-HJ-NPR-Z0-9]{17}$/;
const DATE_SHAPE =
  /^(\d{2}[./-]\d{2}[./-]\d{4}|\d{4}-\d{2}-\d{2}|\d{2}[./-]\d{2}[./-]\d{2})$/;
const YEAR_SHAPE = /^(19|20)\d{2}$/;
const CAPACITY_SHAPE = /^\d{3,5}$/;

/** True when a scanned value does not look like what its field expects. */
export function scanFieldLooksOff(key, value) {
  const text = String(value == null ? "" : value).trim();
  if (!text) return false;
  switch (key) {
    case "CarNumber":
      return !PLATE_SHAPE.test(text.toUpperCase().replace(/[\s.-]/g, ""));
    case "Vin":
      return !VIN_SHAPE.test(text.toUpperCase().replace(/[\s-]/g, ""));
    case "RegistrationDate": {
      if (!DATE_SHAPE.test(text)) return true;
      const parts = text.split(/[./-]/).map((part) => Number(part));
      if (parts.length !== 3) return true;
      const [a, b, c] = parts;
      // Only a four-digit first part is a year-first (ISO) date; a day-first
      // date can start with "20" too ("20-04-2016").
      const yearFirst = /^\d{4}[./-]/.test(text);
      const year = yearFirst ? a : c;
      const day = yearFirst ? c : a;
      const month = b;
      return (
        !(year >= 1950 && year <= new Date().getFullYear() + 1) ||
        !validCalendarDate(year, month, day)
      );
    }
    case "ModelYear": {
      if (!YEAR_SHAPE.test(text)) return true;
      const year = Number(text);
      return year < 1950 || year > new Date().getFullYear() + 1;
    }
    case "EngineCapacity":
      return !CAPACITY_SHAPE.test(text.replace(/\s/g, ""));
    case "RegistrationNumber":
      return !/^\d{10,20}$/.test(text);
    case "Seats":
      return !/^\d{1,2}$/.test(text) || Number(text) < 1 || Number(text) > 20;
    case "Power":
      return !/^\d{2,3}$/.test(text) || Number(text) < 30 || Number(text) > 500;
    default:
      return false;
  }
}

// The certificate's QR payload is "certificateSerial-plate-registrationNumber"
// (e.g. "EF333099-22DT215-30244852110"). The middle part is the registration
// plate printed on the certificate. Only a well-formed three-part payload is
// treated as carrying a plate: arbitrary QR text must never become a value.
export function plateFromQrText(qrText) {
  const text = String(qrText || "").trim();
  if (!text) return "";
  const parts = text.split("-").map((part) => part.trim()).filter(Boolean);
  if (parts.length !== 3) return "";
  const plate = parts[1].toUpperCase();
  return PLATE_SHAPE.test(plate) ? plate : "";
}

function normalizePlateText(value) {
  return String(value || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

// The QR code is printed on the certificate by the issuing authority, the OCR
// value is only a reading of it. The QR plate is therefore the value the form
// uses; the OCR plate stays in the warning (both values are shown) and the
// plate field is marked suspicious, so it is outlined in orange for a check.
function withQrPlateCheck(result, qrText) {
  if (!result) return result;
  const qrPlate = plateFromQrText(qrText);
  if (!qrPlate) return result;
  const ocrPlate = normalizePlateText(result.fields && result.fields.CarNumber);
  if (!ocrPlate || ocrPlate === qrPlate) return result;
  if (!result.fields) result.fields = {};
  result.fields.CarNumber = qrPlate;
  if (!Array.isArray(result.suspicious)) result.suspicious = [];
  if (!result.suspicious.includes("CarNumber")) result.suspicious.push("CarNumber");
  if (!Array.isArray(result.warnings)) result.warnings = [];
  result.warnings.push({
    code: "plate-mismatch",
    ocrPlate,
    qrPlate,
    message: `The certificate QR code shows plate ${qrPlate}, but OCR read ${ocrPlate}. Check the plate.`,
  });
  return result;
}

// The vehicle class our form (and the portal) understands, from the words the
// certificate prints. Anything else is left for the worker to pick.
const VEHICLE_CLASSES = [
  ["Motor", ["motosiklet", "motorsiklet", "moped"]],
  ["Bus", ["otobüs", "otobus", "midibüs", "midibus"]],
  ["Trailer", ["römork", "romork", "dorse"]],
  ["Automobile", ["otomobil", "binek"]],
];

/** The form's vehicle type ("Automobile" / "Motor" / "Bus" / "Trailer"), or "". */
export function vehicleClassFromText(text) {
  // The Turkish dotted/dotless i: "OTOMOBİL".toLowerCase() is "otomobi\u0307l",
  // which would never match "otomobil", so the combining dot is dropped.
  const plain = String(text || "")
    .toLowerCase()
    .replace(/\u0307/g, "");
  for (const [label, words] of VEHICLE_CLASSES) {
    if (words.some((word) => plain.includes(word))) return label;
  }
  return "";
}

/**
 * Everything a scan gives us, ready for the walk-in flow:
 *   { fields, suspicious, hint, rows, text }
 *
 * `fields` uses the form's own keys (see ./bulinsFields.js), so the same object
 * is typed into the portal and merged into our own form's prefill.
 */
function legacyScanRecord(pages) {
  const rows = [];
  for (const page of pages || []) {
    // A split certificate comes back as panel pages, each tagged with its
    // section ("left" / "right"); the tag rides along on every row and hint
    // entry so the caller knows which panel a value came from.
    const section = page && page.section ? String(page.section) : "";
    for (const row of pageFieldRows(page)) {
      if (!Array.isArray(row) || row.length < 2) continue;
      const label = String(row[0] || "").trim();
      const value = String(row[1] || "").replace(/\s+/g, " ").trim();
      if (label && value) rows.push({ label, value, section });
    }
  }

  const text = (pages || [])
    .map((page) => pageText(page))
    .filter(Boolean)
    .join("\n\n");
  const fields = {};
  const hint = [];

  // Longest keyword first, so "motor no" claims its row before "motor hacmi"
  // could, and "model yili" before "model".
  const pairs = [];
  for (const [key, keywords] of SCAN_FIELD_LABELS) {
    for (const keyword of keywords) pairs.push({ key, keyword: keyword.toLowerCase() });
  }
  pairs.sort((a, b) => b.keyword.length - a.keyword.length);

  const used = new Set();
  for (const pair of pairs) {
    if (fields[pair.key]) continue; // the first (most specific) row wins
    for (let i = 0; i < rows.length; i += 1) {
      if (used.has(i)) continue;
      // Labels are Turkish: "TESCİL".toLowerCase() is "tesci\u0307l", which would
      // never match "tescil", so the combining dot is dropped first.
      const label = rows[i].label.toLowerCase().replace(/\u0307/g, "");
      if (!label.includes(pair.keyword)) continue;
      fields[pair.key] = rows[i].value;
      used.add(i);
      const mapped = { label: rows[i].label, value: rows[i].value, key: pair.key };
      if (rows[i].section) mapped.section = rows[i].section;
      hint.push(mapped);
      break;
    }
  }

  // Rows we did not map are still worth showing: the worker can copy them.
  rows.forEach((row, index) => {
    if (used.has(index)) return;
    const extra = { label: row.label, value: row.value, key: "" };
    if (row.section) extra.section = row.section;
    hint.push(extra);
  });

  // The plate is the one value with a reader behind it (the same rule the policy
  // PDFs use). That reader is applied to the plate's OWN row - never to the whole
  // page, where the VIN (also eight characters, also letters and digits) would be
  // read as the plate. When it finds nothing, the row's text is kept as it was
  // read and the field is outlined in orange.
  if (fields.CarNumber) {
    fields.CarNumber =
      carNumberFromText(fields.CarNumber) ||
      fields.CarNumber.toUpperCase().replace(/[\s.-]/g, "");
  } else {
    const plate = carNumberFromText(text);
    if (plate) fields.CarNumber = plate;
  }

  const suspicious = Object.keys(fields).filter((key) =>
    scanFieldLooksOff(key, fields[key])
  );
  if (suspicious.includes("RegistrationDate")) delete fields.RegistrationDate;

  // The vehicle class also tells our own form what to pick; it is never typed
  // into a text box, so it carries no "looks off" check.
  const vehicle = vehicleClassFromText(
    [fields.VehicleClass, fields.Make, fields.Model, text].filter(Boolean).join(" ")
  );
  if (vehicle) fields.Otomobil = vehicle;

  return { fields, suspicious, hint, rows, text };
}

// A panel read -> the same scan record shape ({ fields, suspicious, hint,
// rows, text, panelFields }). Only a value the field's shape (or a learned
// answer) settled is typed; a field left empty keeps its raw OCR text in the
// hint rows so the worker can copy it. `panelFields` carries every mapped
// field's OCR key for the learning step on the portal visit.
function panelScanRecord(pages, panel) {
  const fields = {};
  const hint = [];
  const rows = [];
  const panelFields = [];
  const left = panel && panel.left && panel.left.ok ? panel.left.fields : [];
  const right = panel && panel.right && panel.right.ok ? panel.right.fields : [];
  const translations = {};
  const conflicts = {};
  const fieldValue = (field) => field.state === "conflict" ? "" : field.translated || field.typed || "";
  const addHint = (field, value, key, section) => {
    if (!value) return;
    const entry = { label: `${field.code} ${field.name}`.trim(), value: value, key: key || "" };
    if (section) entry.section = section;
    hint.push(entry);
  };
  const addRow = (field, value, section) => {
    if (!value) return;
    const entry = { label: `${field.code} ${field.name}`.trim(), value: value };
    if (section) entry.section = section;
    rows.push(entry);
  };
  const learnable = (field, section) => {
    if (!OPTION_FIELDS.has(field.code)) return;
    if (field.state === "conflict") conflicts[field.key] = field.conflict;
    else if (field.translated) translations[field.key] = field.typed || field.value;
    panelFields.push({
      code: field.code,
      name: field.name,
      key: field.key || "",
      label: field.label || "",
      value: field.value || "",
      typed: field.typed || "",
      translated: field.translated || "",
      state: field.state || "",
      learned: field.learned || "",
      ocrKey: field.ocrKey || "",
      section: section,
    });
  };

  // The two model cells ((D.2) TİPİ and (D.3) TİCARİ ADI): (D.2) is used when it
  // read a real value (3+ characters), otherwise (D.3) is the trade name. The
  // other reading stays in the hints, not typed.
  const d2 = left.find((field) => field.code === "(D.2)") || null;
  const d3 = left.find((field) => field.code === "(D.3)") || null;
  const v2 = d2 ? fieldValue(d2) : "";
  const v3 = d3 ? fieldValue(d3) : "";
  let chosenModel = "";
  if (v2 && v2.length >= 3) chosenModel = "(D.2)";
  else if (v3) chosenModel = "(D.3)";
  else if (v2) chosenModel = "(D.2)";

  for (const field of left) {
    learnable(field, "left");
    const value = fieldValue(field);
    let key = field.key || "";
    if (field.code === "(D.2)" || field.code === "(D.3)") {
      key = field.code === chosenModel ? "Model" : "";
      if (field.code === chosenModel && value) fields.Model = value;
    } else if (value && key) {
      fields[key] = value;
    }
    const hintValue = value || field.value || "";
    addHint(field, hintValue, value ? key : "", "left");
    addRow(field, field.value || value, "left");
  }

  // Right panel: the name parts are shown as rows; the combined Име and the
  // address are the mapped fields.
  for (const field of right) {
    if (field.skipped) continue;
    learnable(field, "right");
    const value = fieldValue(field);
    const key = value && field.key ? field.key : "";
    if (key) fields[key] = value;
    const hintValue = value || field.value || "";
    addHint(field, hintValue, key, "right");
    addRow(field, field.value || value, "right");
  }

  if (fields.CarNumber) {
    fields.CarNumber =
      carNumberFromText(fields.CarNumber) ||
      fields.CarNumber.toUpperCase().replace(/[\s.-]/g, "");
  }
  const text = panelReadText(panel) || legacyScanRecord(pages).text;
  const suspicious = Object.keys(fields).filter((key) => scanFieldLooksOff(key, fields[key]));
  const vehicle = vehicleClassFromText(
    [fields.VehicleKind, fields.Make, fields.Model, text].filter(Boolean).join(" ")
  );
  if (vehicle) fields.Otomobil = vehicle;
  if (left.some((field) => field.key === "RegistrationDate" && field.value && !field.typed)) {
    suspicious.push("RegistrationDate");
  }
  return { fields, suspicious, hint, rows, text, panelFields, translations, conflicts };
}

/**
 * Everything a scan gives us, ready for the walk-in flow:
 *   { fields, suspicious, hint, rows, text }
 *
 * `fields` uses the form's own keys (see ./bulinsFields.js), so the same object
 * is typed into the portal and merged into our own form's prefill.
 *
 * `options.panel` is the certificate panel read from ./scanPanels.js (the left
 * vehicle panel and the right owner panel): its fields are authoritative. A
 * side whose grid was not found, and a page with no panel read (a single-page
 * document), falls back to the old label mapping (`legacyScanRecord`).
 */
export function scanRecord(pages, options = {}) {
  const panel = options && options.panel ? options.panel : null;
  const leftOk = Boolean(panel && panel.left && panel.left.ok);
  const rightOk = Boolean(panel && panel.right && panel.right.ok);
  const qrText = options && typeof options.qrText === "string" ? options.qrText : "";
  if (!leftOk && !rightOk) return withQrPlateCheck(legacyScanRecord(pages), qrText);

  const result = panelScanRecord(pages, panel);
  const missingSide = (section) => {
    if (section === "left") return !leftOk;
    if (section === "right") return !rightOk;
    return false;
  };
  const missingPages = (pages || []).filter((page) => {
    const section = page && page.section ? String(page.section) : "";
    return missingSide(section);
  });
  if (missingPages.length) {
    const legacy = legacyScanRecord(missingPages);
    for (const key of Object.keys(legacy.fields)) {
      if (!result.fields[key]) result.fields[key] = legacy.fields[key];
    }
    result.hint.push(...legacy.hint);
    result.rows.push(...legacy.rows);
    if (legacy.text) result.text = [result.text, legacy.text].filter(Boolean).join("\n\n");
    result.suspicious = [...new Set([...result.suspicious, ...legacy.suspicious])];
    const vehicle = vehicleClassFromText(
      [result.fields.VehicleKind, result.fields.Make, result.fields.Model, result.text]
        .filter(Boolean)
        .join(" ")
    );
    if (vehicle) result.fields.Otomobil = vehicle;
  }
  return withQrPlateCheck(result, qrText);
}

function pageFieldRows(page) {
  const texts = (page && page.texts) || [];
  const engine = texts.find((entry) => entry.lines && entry.lines.length) || texts[0];
  if (!engine) return [];
  return fieldRows(engine.lines);
}

// Write via a temp file + rename so an interrupted save never leaves half the
// text behind. On Windows the rename can fail while an antivirus/indexer briefly
// holds the target; fall back to a direct write (same as ./outbox.js).
// holds the target; fall back to a direct write (same as ./outbox.js).
async function writeTextFile(file, text) {
  const tmp = `${file}.tmp`;
  await fs.promises.writeFile(tmp, text, "utf8");
  try {
    await fs.promises.rename(tmp, file);
  } catch {
    await fs.promises.writeFile(file, text, "utf8");
    await fs.promises.unlink(tmp).catch(() => {});
  }
}

// Watches the Scans folder and runs OCR on every scan that appears in it.
//
// The folder is treated as something that can disappear: a worker may delete or
// rename it, OneDrive may move it, and fs.watch dies silently on some network
// folders. A heartbeat re-creates the folder, re-attaches the listener and runs
// the normal scan pass, so a missed event can never leave scans unread.
export class ScanWatcher {
  constructor({
    dir,
    recognize = recognizeFile,
    log = console,
    ignore = () => false,
    // Called as ignore(file, signature, options) before a settled scan is read;
    // true means "do not read this one". `options.startup` is true for a file
    // that was already in the folder when the app started (see start / scan):
    // the same picture landing there later is a new scan of the paper.
    settleMs = 1000,
    outFile = path.join(path.dirname(dir), "OCRScans.txt"),
    pollMs = 5000,
    onScan = null,
    onError = null,
    // Called the moment a settled scan is handed to the reader, BEFORE the
    // picture is straightened and OCR'd: { file, name, signature }. The
    // autonomous kiosk shows its loading animation on this signal (the read can
    // take a few seconds on a phone photograph).
    onBegin = null,
    // Called when the scanner starts writing a scan - a new (or replaced) file
    // that has not settled yet - and again when nothing is being written any
    // more: { scanning, name }. The autonomous kiosk swaps its scan screen for
    // "scanning now" on this signal, before the read's own onBegin takes over.
    onActivity = null,
    // Straightens and crops a scan before it is read (see src/scanOrient.js):
    // async (file) -> { image, base64, width, height, plan } | null, where
    // `image` is the picture the OCR engine reads instead of the file - kept in
    // memory, nothing is written - and `plan` says what was done. Main passes
    // the nativeImage-based one; a scan it has nothing to do for (a PDF, a
    // picture with no outline) comes back null and is read as it is.
    prepare = null,
    // Files already in the folder when the app starts are normally old and must
    // not open a form. Main passes a short window so a scan made while the app
    // was starting (or just before it opened) is still picked up.
    startupGraceMs = 0,
  }) {
    this.dir = dir;
    // Where the recognised text goes: next to the scans folder by default.
    this.outFile = outFile;
    this.recognize = recognize;
    this.ignore = ignore;
    this.prepare = typeof prepare === "function" ? prepare : null;
    this.log = log;
    this.startupGraceMs = Math.max(0, Number(startupGraceMs) || 0);
    // A scan counts as complete once its size held steady for this long.
    this.settleMs = settleMs;
    this.settleTimeoutMs = 2 * 60 * 1000;
    this.pollMs = pollMs;
    // Called with { file, name, fields, suspicious, hint, rows, text,
    // oriented, picture } for every scan that was read. `picture` is the
    // straightened crop (base64 JPEG) for the scan window, `oriented` what was
    // done to get it (null when the scan was read as it is). A scan whose OCR
    // failed never reaches it.
    this.onScan = typeof onScan === "function" ? onScan : null;
    this.onError = typeof onError === "function" ? onError : null;
    this.onBegin = typeof onBegin === "function" ? onBegin : null;
    this.onActivity = typeof onActivity === "function" ? onActivity : null;
    this.watcher = null;
    this.pollTimer = null;
    this.seen = new Map(); // file name -> scanSignature of the handled version
    // File names the startup pass took in inside the grace window (see start /
    // scan): handed to `ignore` as options.startup.
    this.startupNames = new Set();
    this.pending = new Set(); // file names still being written
    this.scanning = false; // true while a pending file is being written
    this.scanningName = ""; // the last file reported as being scanned
    // The OCR read of each scan version, kept in memory (see readKey /
    // cachedRead): the engine never reads the same picture twice.
    this.reads = new Map();
    this.readCacheMax = 8;
    this.queue = Promise.resolve(); // OCR runs one scan at a time
    this.stopped = true;
    this.watchErrorLogged = false;
    this.folderMissingLogged = false;
  }

  // Create the folder when it is missing; true when it had to be created.
  ensureFolder() {
    if (fs.existsSync(this.dir)) return false;
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      this.log.log(`[Scans] Created the scans folder: ${this.dir}`);
      return true;
    } catch (err) {
      // No Desktop, no permission, a disconnected drive: the app keeps running
      // and the heartbeat tries again.
      this.log.error(`[Scans] Could not create the scans folder ${this.dir}:`, err);
      return false;
    }
  }

  // Remember what is already in the folder: those files are old, and an old scan
  // must never open a form. Used on start and whenever the folder is re-created.
  // With a startup grace window, a file written moments ago is left unseen, so
  // the normal scan pass picks it up.
  rememberExisting() {
    const now = Date.now();
    this.seen.clear();
    for (const name of this.list()) {
      const sig = this.signature(name);
      if (!sig) continue;
      if (this.startupGraceMs > 0) {
        let mtime = 0;
        try {
          mtime = fs.statSync(path.join(this.dir, name)).mtimeMs;
        } catch {
          mtime = 0;
        }
        if (mtime && now - mtime <= this.startupGraceMs) continue;
      }
      this.seen.set(name, sig);
    }
  }

  attach() {
    if (this.watcher) {
      try {
        this.watcher.close();
      } catch {
        // already closed
      }
      this.watcher = null;
    }
    try {
      this.watcher = fs.watch(this.dir, () => this.scan());
      this.watcher.on("error", (err) => {
        if (!this.watchErrorLogged) {
          this.watchErrorLogged = true;
          this.log.error("[Scans] The folder listener failed; watching again:", err);
        }
        this.watcher = null; // the heartbeat re-attaches
      });
      this.watchErrorLogged = false;
    } catch (err) {
      if (!this.watchErrorLogged) {
        this.watchErrorLogged = true;
        this.log.error("[Scans] Failed to watch the scans folder:", err);
      }
      this.watcher = null; // the heartbeat retries
    }
  }

  // Create the folder when it is missing and attach the listener. Files that
  // are already in the folder are not read: only new scans are.
  start() {
    const created = this.ensureFolder();
    if (!created) {
      this.log.log(`[Scans] Found the scans folder: ${this.dir}`);
    }
    this.stopped = false;
    this.rememberExisting();
    this.attach();
    // A file written within the grace window was left unseen; the normal pass
    // reads it now instead of ignoring it as an old scan. That pass is marked
    // as the startup one: those files were already in the folder, so they are
    // not a document the customer has just scanned.
    if (this.startupGraceMs > 0) this.scan(true);

    if (this.pollMs > 0) {
      this.pollTimer = setInterval(() => this.tick(), this.pollMs);
      // Never keep the app alive for the heartbeat.
      if (typeof this.pollTimer.unref === "function") this.pollTimer.unref();
    }
    return created;
  }

  stop() {
    this.stopped = true;
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = null;
    if (this.watcher) {
      try {
        this.watcher.close();
      } catch {
        // already closed
      }
    }
    this.watcher = null;
    this.pending.clear();
    this.startupNames.clear();
    this.scanning = false;
    this.scanningName = "";
  }

  // The heartbeat: the folder may have been deleted, the listener may have died,
  // and a notification may simply have been missed. All three look the same from
  // here, and all three are fixed the same way.
  tick() {
    if (this.stopped) return;
    if (!fs.existsSync(this.dir)) {
      if (!this.folderMissingLogged) {
        this.folderMissingLogged = true;
        this.log.error(`[Scans] The scans folder is gone; creating it again: ${this.dir}`);
      }
      if (!this.ensureFolder()) return;
      // Whatever a rename or a restore put back is old: ignore it.
      this.rememberExisting();
      this.attach();
      return;
    }
    this.folderMissingLogged = false;
    if (!this.watcher) this.attach();
    this.scan();
  }

  // Scans (by file type) currently in the folder.
  list() {
    try {
      return fs
        .readdirSync(this.dir, { withFileTypes: true })
        .filter((e) => e.isFile() && SCAN_EXTENSIONS.has(path.extname(e.name).toLowerCase()))
        .map((e) => e.name);
    } catch (err) {
      this.log.error("[Scans] Failed to list the scans folder:", err);
      return [];
    }
  }

  signature(name) {
    try {
      const stat = fs.statSync(path.join(this.dir, name));
      return scanSignature(stat);
    } catch {
      return null; // gone, or still locked by the scanner
    }
  }

  // --- The OCR read kept in memory -----------------------------------------
  //
  // One read costs the whole pipeline: straighten, crop, the two 5x greyscale
  // passes through the OCR engine and the panel readers. Opening the visit
  // again - a page reopened, the on-screen wizard walked back and forth, the
  // scan picked up again after a failed visit - must not pay for it twice.
  // Every finished read is kept under the file's own version (`scanSignature`:
  // size, mtime, birth, dev, ino), so it is handed over from memory while the
  // picture is unchanged; a newer write of the same name has a new signature
  // and is read afresh. Bounded: the oldest read goes first.
  readKey(file, signature) {
    return `${String(file || "").toLowerCase()}\n${String(signature || "")}`;
  }

  cachedRead(file, signature) {
    const key = this.readKey(file, signature);
    const hit = this.reads.get(key);
    if (!hit) return null;
    if (!fs.existsSync(file)) {
      this.reads.delete(key); // the paper is gone: nothing to hand over
      return null;
    }
    return hit;
  }

  rememberRead(file, signature, scan) {
    if (!scan) return;
    const key = this.readKey(file, signature);
    const prefix = `${String(file || "").toLowerCase()}\n`;
    // One read per file: a newer version replaces the older read.
    for (const existing of Array.from(this.reads.keys())) {
      if (existing !== key && existing.startsWith(prefix)) this.reads.delete(existing);
    }
    this.reads.set(key, scan);
    while (this.reads.size > this.readCacheMax) {
      this.reads.delete(this.reads.keys().next().value);
    }
  }

  // Hand one scan to the caller. `fields` and the row lists are copied, so the
  // queued scan in main is the caller's own to change - never the read kept
  // here for the next hand-over.
  emitScan(scan) {
    if (!this.onScan || !scan) return;
    try {
      this.onScan({
        ...scan,
        fields: { ...(scan.fields || {}) },
        suspicious: Array.isArray(scan.suspicious) ? [...scan.suspicious] : scan.suspicious,
        hint: Array.isArray(scan.hint) ? scan.hint.map((row) => ({ ...row })) : scan.hint,
      });
    } catch (err) {
      this.log.error(`[Scans] The scan handler failed for "${scan.name}":`, err);
    }
  }

  // Tell the caller whether the scanner is writing a file right now. One signal
  // when a new (or replaced) file appears, one when the last pending file has
  // settled, failed or was removed - only changes are reported, so the kiosk
  // gets one "scanning now" and one end signal per scan.
  activity() {
    const scanning = this.pending.size > 0;
    if (scanning === this.scanning) return;
    this.scanning = scanning;
    const name = scanning ? [...this.pending][0] || "" : this.scanningName;
    if (scanning) this.scanningName = name;
    if (!this.onActivity) return;
    try {
      this.onActivity({ scanning, name });
    } catch (err) {
      this.log.error("[Scans] The scan activity handler failed:", err);
    }
  }

  // One pass over the folder: every file whose version is not known yet is
  // taken in. `startup` marks the pass start() runs over the files the grace
  // window left unseen - they were already there, so they are not a new scan.
  scan(startup = false) {
    if (this.stopped) return;
    const names = this.list();
    for (const name of this.seen.keys()) {
      if (!names.includes(name)) {
        this.seen.delete(name);
        this.startupNames.delete(name);
      }
    }
    for (const name of names) {
      if (this.pending.has(name)) continue;
      const sig = this.signature(name);
      if (sig && this.seen.get(name) === sig) continue;
      this.pending.add(name);
      if (startup) this.startupNames.add(name);
      // The scanner has started writing this file: tell the caller before the
      // settle wait, so the kiosk can show "scanning now" while it works.
      this.activity();
      this.settle(name);
    }
  }

  // A scanner writes a file in pieces: wait until its size and time stop
  // changing, then queue it for OCR.
  async settle(name) {
    const started = Date.now();
    // Remembered here, so a file the startup pass took in is never mistaken for
    // a document scanned now (and the other way round).
    const startup = this.startupNames.delete(name);
    let last = null;
    try {
      while (!this.stopped && Date.now() - started < this.settleTimeoutMs) {
        await sleep(this.settleMs);
        const sig = this.signature(name);
        if (sig === null) {
          if (!fs.existsSync(path.join(this.dir, name))) return; // removed
          continue; // still locked
        }
        if (sig === last && !sig.startsWith("0:")) {
          this.seen.set(name, sig);
          this.queue = this.queue.then(() => this.process(name, sig, startup)).catch((err) => {
            this.log.error("[Scans] Processing failed:", err);
          });
          return;
        }
        last = sig;
      }
      if (!this.stopped) this.log.error(`[Scans] "${name}" never finished writing.`);
    } finally {
      this.pending.delete(name);
      this.activity();
    }
  }

  // `startup` is true for a file the startup pass took in (see start / scan):
  // it was already in the folder, not a document scanned now.
  async process(name, signature = this.signature(name), startup = false) {
    if (this.stopped || !signature || signature !== this.signature(name)) return;
    const file = path.join(this.dir, name);
    if (this.ignore(file, signature, { startup: startup === true })) return;
    // This exact picture was read already: hand the read over from memory
    // instead of running the OCR engine over it again (see cachedRead). Moving
    // back and forth between the visit's pages (or starting the visit again
    // for the same paper) is therefore instant.
    const cached = this.cachedRead(file, signature);
    if (cached) {
      this.log.log(
        `[Scans] "${name}" was already read (${cached.elapsedMs} ms); handed over from memory.`
      );
      this.emitScan({ ...cached, elapsedMs: 0 });
      return;
    }
    const startedAt = Date.now();
    this.log.log(`[Scans] New scan: ${name}`);
    // The read is starting: tell the caller before the picture is straightened
    // and OCR'd, so the kiosk can show its loading animation while it works.
    if (this.onBegin) {
      try {
        this.onBegin({ file, name, signature });
      } catch (err) {
        this.log.error(`[Scans] The scan begin handler failed for "${name}":`, err);
      }
    }
    let prepared = null;
    // Everything the user must know about this read: a scan the image
    // decoder could not open (it was read as it is), a failed preparation or
    // a plate that disagrees with the certificate's QR code. These travel with
    // the scan to the form instead of ending in a log nobody reads.
    const warnings = [];
    try {
      // Straighten and crop the picture first: the OCR engine then reads the
      // upright crop the caller made in memory instead of the photograph, so
      // nothing is written to disk and the text is not slanted or upside down.
      if (this.prepare) {
        try {
          prepared = await this.prepare(file);
        } catch (err) {
          this.log.error(`[Scans] Could not straighten "${name}"; reading it as it is:`, err);
          prepared = null;
          warnings.push({
            code: "scan-preprocess-failed",
            message: `The scan could not be prepared for reading: ${String((err && err.message) || err)}`,
            detail: String((err && err.message) || err),
          });
        }
      }
      if (prepared && Array.isArray(prepared.warnings)) {
        for (const warning of prepared.warnings) if (warning) warnings.push(warning);
      }
      if (prepared && prepared.plan) {
        const plan = prepared.plan;
        this.log.log(
          `[Scans] "${name}" straightened: ${plan.angle} degrees, ${plan.width}x${plan.height} (${plan.orientation})`
        );
        if (plan.split) {
          this.log.log(
            plan.split.ok
              ? `[Scans] "${name}" split at ${plan.split.cut}px (spine ${plan.split.spineWidth}px wide)`
              : `[Scans] "${name}" has no middle spine (${plan.split.reason}); read as a single page`
          );
        }
      }
      // The prepare hook reads the certificate's panels itself and hands the
      // OCR pages back; a scan it had nothing to do for (another file type, a
      // picture with no outline) is read here as it always was.
      const pages =
        prepared && Array.isArray(prepared.pages)
          ? prepared.pages
          : await this.recognize(file, prepared || undefined);
      if (this.stopped || signature !== this.signature(name)) return;
      const panel = prepared && prepared.panelRead ? prepared.panelRead : null;
      if (this.outFile) {
        pages.forEach((page, index) => {
          const section = page.section ? ` [${page.section}]` : "";
          this.log.log(`[Scans] ${name} - page ${index + 1} of ${pages.length}${section}`);
          for (const { language, text } of page.texts) {
            this.log.log(`[Scans] --- ${language} ---\n${text || "(no text found)"}`);
          }
        });
        await this.save(pages, prepared?.panelText || "");
      }

      // What the scan gives the form. Even a page with no readable text opens a
      // walk-in form (blank, with the scan file): the worker scanned it to start
      // the flow, so the paper must not be silently dropped.
      const scan = scanRecord(pages, {
        ...(panel ? { panel } : {}),
        qrText: prepared && prepared.plan ? prepared.plan.qrText || "" : "",
      });
      if (Array.isArray(scan.warnings)) warnings.push(...scan.warnings);
      for (const warning of warnings) {
        const text =
          warning && typeof warning === "object"
            ? warning.message || warning.code
            : String(warning || "");
        if (text) this.log.error(`[Scans] "${name}" warning: ${text}`);
      }
      const payload = {
        file,
        signature,
        name,
        ...scan,
        warnings: [...warnings],
        // What the straightening did, for the scan window and the log: the
        // upright crop kept in memory and a short note of the plan.
        oriented: prepared && prepared.plan ? prepared.plan : null,
        previewPlan: prepared?.previewPlan,
        picture: prepared && prepared.base64 ? prepared.base64 : "",
        elapsedMs: Date.now() - startedAt,
        unreadable: !pages.some((page) => page.texts.some((entry) =>
          String(entry.text || "").trim() || (entry.lines || []).some((line) => line.words?.length)
        )),
      };
      this.log.log(
        `[Scans] "${name}" read in ${payload.elapsedMs} ms: ` +
          `${Object.keys(scan.fields).length} field(s)` +
          (scan.panelFields ? `, ${scan.panelFields.length} mapped cell(s)` : "")
      );
      // The read stays in memory for this file version: the same picture is
      // never sent through the OCR engine twice.
      this.rememberRead(file, signature, payload);
      this.emitScan(payload);
    } catch (err) {
      // The text file keeps the previous scan: there is nothing to save.
      this.log.error(`[Scans] OCR failed for "${name}":`, err);
      if (this.onError && !this.stopped && signature === this.signature(name)) {
        try {
          this.onError({
            file,
            signature,
            name,
            error: String((err && err.message) || err),
            previewPlan: prepared?.previewPlan,
            oriented: prepared && prepared.plan ? prepared.plan : null,
            picture: prepared && prepared.base64 ? prepared.base64 : "",
            warnings: [...warnings],
          });
        } catch (handlerError) {
          this.log.error("[Scans] The scan error handler failed:", handlerError);
        }
      }
    }
  }

  // The recognised text of the latest scan replaces what the file held before.
  // A failed write is logged and leaves the previous text in place. `panelText`
  // is the formatted text the panel reader produced (one line per mapped field);
  // without it each OCR page's own text is written.
  async save(pages, panelText = "") {
    const text =
      panelText ||
      pages
        .map((page) => pageText(page))
        .filter(Boolean)
        .join("\n\n");
    try {
      await writeTextFile(this.outFile, text);
      this.log.log(`[Scans] Saved the text to ${this.outFile}`);
    } catch (err) {
      this.log.error(`[Scans] Failed to save the text to ${this.outFile}:`, err);
    }
  }
}
