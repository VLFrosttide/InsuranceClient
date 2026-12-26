"use strict";

// Node test for printing: the trail a print leaves, the file that is kept when
// the paper copy did not come out, and the result the worker is told about.
//
// Why these three:
//
//   * "the PDFs / attachments do not print on that PC" could not be answered at
//     all - the outcome only ever reached the main-process console, which a
//     worker cannot read and which is gone once the app closes. Every print now
//     writes one line to userData/logs/network.log (`print`), the same file a
//     connection problem is reported in;
//   * the Desktop PDFs were deleted in EVERY outcome (printed, cancelled or
//     failed), so a copy that did not come out left nothing to print a second
//     time from and the only way back was to download the policy again. A job
//     that is not confirmed is now moved into "Insurance (not printed)" instead;
//   * the dashboard's Print button threw the result of PrintAttachment away
//     (it resolves `{ ok: false }` rather than throwing), so a refused print was
//     completely silent. It also downloaded the file again for every press.
//
// Run with:  node test/client/printDiagnostics.test.cjs   (or: npm test)

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.join(__dirname, "..", "..");
const MAIN_JS = path.join(ROOT, "src", "main.js");
const WORKPAGE_JS = path.join(ROOT, "renderer", "WorkPage", "WorkPage.js");
const ADD_JS = path.join(ROOT, "renderer", "AddInsurance", "AddInsurance.js");
const COMMON_JS = path.join(ROOT, "renderer", "common.js");

const main = fs.readFileSync(MAIN_JS, "utf8");
const workpage = fs.readFileSync(WORKPAGE_JS, "utf8");
const add = fs.readFileSync(ADD_JS, "utf8");
const common = fs.readFileSync(COMMON_JS, "utf8");

let passed = 0;
let failed = 0;
async function check(name, fn) {
  try {
    await fn();
    passed++;
    console.log("  PASS  " + name);
  } catch (err) {
    failed++;
    console.log("  FAIL  " + name + "  -> " + err.message);
  }
}
function eq(actual, expected, msg) {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error((msg || "values differ") + ` (got ${a}, want ${b})`);
}
function ok(value, msg) {
  if (!value) throw new Error(msg || "expected a truthy value");
}

// A block of a file, from a marker to the next line that starts at column 0 with
// "}" (the end of a top-level function / handler). CRLF-safe.
function cutBlock(source, startMarker, endMarker = "\n}") {
  const start = source.indexOf(startMarker);
  if (start < 0) throw new Error(`could not locate ${startMarker}`);
  const end = source.indexOf(endMarker, start);
  if (end < 0) throw new Error(`could not find the end of ${startMarker}`);
  return source.slice(start, end + endMarker.length);
}


(async () => {
  // -------------------------------------------------------------------------
  // The trail in network.log
  // -------------------------------------------------------------------------
  console.log("Print diagnostics");

  await check("every print writes one line to the client log", () => {
    ok(
      /const LogPrint = \(tag, message\) =>\s+AppendNetLog\("print"/.test(main),
      "LogPrint appends to the `print` channel of network.log"
    );
    ok(
      main.includes('LogPrint("[PrintImage]", `The picture ${PrintOutcomeText(result)}.`)'),
      "an image print reports its outcome"
    );
    ok(
      main.includes('LogPrint(logTag, `"${filename}" ${PrintOutcomeText(result)}.`)'),
      "a document print reports its outcome"
    );
    ok(
      main.includes('LogPrint(logTag, `Printing silently to "${target.displayName}".`)'),
      "the printer a silent job goes to is named"
    );
  });

  await check("an unreported silent job is not called a plain success", () => {
    const outcome = cutBlock(main, "function PrintOutcomeText(result)");
    ok(outcome.includes("unconfirmed"), "an unconfirmed job says so");
    ok(outcome.includes("no result reported"), "in words a support read can act on");
    ok(outcome.includes("cancelled"), "a cancellation is told apart");
    ok(outcome.includes("failed:"), "and a failure carries its reason");
  });

  await check("the fallback dialog names why it was needed", () => {
    const options = cutBlock(main, "async function PrintOptionsFor(webContents, logTag)");
    ok(options.includes("No default printer among"), "the printer list is logged");
    ok(options.includes("needs the dialog"), "a dialog-only device is logged");
    ok(options.includes("Printing silently to"), "the silent case is logged");
    ok(
      (options.match(/LogPrint\(/g) || []).length >= 3,
      "each branch leaves a line"
    );
  });

  await check("the attachment print says what it actually received", () => {
    const block = cutBlock(
      main,
      "async function PrintAttachmentFile(file)",
      "\n}"
    );
    ok(block.includes("Request for"), "the request is logged");
    ok(block.includes("approxKb"), "with its size, so missing bytes are visible");
    ok(block.includes("nothing was printed"), "a refused request is logged too");
  });

  // -------------------------------------------------------------------------
  // The dialog must be visible
  // -------------------------------------------------------------------------
  console.log("\nThe print dialog");

  await check("the fallback dialog is brought to the front", () => {
    const front = cutBlock(
      main,
      "function BringPrintWindowToFront(printWin, logTag, filename)"
    );
    ok(front.includes("setAlwaysOnTop(true)"), "it stays above the main window");
    ok(front.includes(".show()"), "and is shown");
    ok(front.includes("focus()"), "and focused");
    ok(front.includes("moveTop()"), "and moved to the top");
    ok(front.includes("LogPrint("), "the moment is logged");
    ok(
      main.includes("BringPrintWindowToFront(printWin, logTag, filename);"),
      "PrintDocument uses it instead of a bare focus()"
    );
    ok(
      main.includes('BringPrintWindowToFront(printWin, "[PrintImage]", "the picture");'),
      "so does the picture printer"
    );
  });

  // -------------------------------------------------------------------------
  // A silent print never shows its window
  // -------------------------------------------------------------------------
  // A silent print (the cropped and straightened scan picture, a Desktop PDF, a
  // rotated attachment) must not put a window in front of the app: showInactive()
  // still raises the window over the main window and interrupted the UI. Both
  // print windows are created hidden and stay hidden for the job - Chromium
  // renders and prints a hidden window.
  console.log("\nThe print window");

  await check("a silent print keeps its window hidden", () => {
    const doc = cutBlock(main, "function PrintDocument(base64, filename");
    const image = cutBlock(main, "function printImageDataUrl(dataUrl)");
    ok(doc.includes("show: false"), "the document window is created hidden");
    ok(image.includes("show: false"), "the picture window is created hidden");
    ok(
      doc.includes("paintWhenInitiallyHidden: true") &&
        image.includes("paintWhenInitiallyHidden: true"),
      "a hidden window still paints, so it can be printed"
    );
    ok(
      doc.includes("backgroundThrottling: false") &&
        image.includes("backgroundThrottling: false"),
      "and keeps rendering while the print is prepared"
    );
    ok(
      !doc.includes("printWin.showInactive()"),
      "the document print never shows its window up front"
    );
    ok(
      !image.includes("printWin.showInactive()"),
      "the picture print never shows its window up front"
    );
  });

  await check("only a blank hidden render falls back to a shown window", () => {
    const fallback = cutBlock(
      main,
      "function ShowPrintWindowFallback(printWin, logTag, filename)"
    );
    ok(fallback.includes("showInactive()"), "the window is shown without taking the keyboard");
    ok(fallback.includes("isDestroyed()"), "a window already gone is left alone");
    ok(fallback.includes("LogPrint("), "and the fallback is logged");
    ok(
      main.includes('BringPrintWindowToFront(printWin, logTag, filename);') &&
        main.includes('ShowPrintWindowFallback(printWin, logTag, filename);'),
      "the document print shows its window only for the dialog or a blank render"
    );
    const doc = cutBlock(main, "function PrintDocument(base64, filename");
    const image = cutBlock(main, "function printImageDataUrl(dataUrl)");
    ok(
      doc.includes('if (check.state === "blank" && !printWin.isVisible())'),
      "the document print retries only while the window was hidden"
    );
    ok(
      doc.includes("await pdfReady.wait(PrintPdfReadyTimeoutMs)"),
      "and waits for the shown viewer again"
    );
    ok(
      image.includes('if (check.state === "blank" && !printWin.isVisible())') &&
        image.includes('ShowPrintWindowFallback(printWin, "[PrintImage]", "the picture");'),
      "the picture print retries only while the window was hidden"
    );
    ok(
      image.includes("await WaitForImageDecode(printWin.webContents);"),
      "and waits for the image again"
    );
  });

  // -------------------------------------------------------------------------
  // A copy that did not come out keeps its file
  // -------------------------------------------------------------------------
  console.log("\nThe source file");

  await check("only a confirmed print deletes its Desktop PDF", () => {
    const queue = cutBlock(main, "async function drainDesktopPrintQueue()");
    ok(queue.includes("result.unconfirmed !== true"), "an unconfirmed job never deletes");
    ok(queue.includes("if (printed) {"), "the delete sits behind the confirmed case");
    ok(
      queue.includes("await KeepUnprintedPdf(job.filePath, job.signature);"),
      "everything else is kept"
    );
  });

  await check("a kept file is moved, not left on the Desktop", () => {
    ok(
      main.includes('const DesktopPdfKeepDirName = "Insurance (not printed)";'),
      "the folder has a name a worker can recognise"
    );
    const keep = cutBlock(main, "async function KeepUnprintedPdf(filePath, signature)");
    ok(keep.includes("fs.promises.mkdir(dir"), "the folder is created on demand");
    ok(keep.includes("fs.promises.rename(filePath, file)"), "the file is moved");
    ok(keep.includes("LogPrint("), "and where it went is logged");
    ok(!keep.includes("unlink"), "nothing is deleted");
    ok(
      keep.indexOf("pdfSignature(fs.statSync(filePath)) !== signature") <
        keep.indexOf("fs.promises.rename(filePath, file)"),
      "a replaced file is never moved"
    );
  });

  await check("a walk-in prints both PDFs, policy first; a broker policy prints only the invoice", () => {
    const scan = cutBlock(main, "async function ScanDesktopPdfsOnce({ final = false } = {})");
    ok(
      scan.includes("QueueWalkInPrint(watch, {") &&
        scan.includes("isPolicy: isPolicyPdf,"),
      "every PDF a walk-in downloads is queued for printing"
    );
    ok(
      scan.includes("if (!final && watch.foundCount >= 2)"),
      "the walk-in watch stops polling once both PDFs are in"
    );
    const queue = cutBlock(main, "function QueueWalkInPrint(watch, job)");
    ok(
      queue.includes("onSettled: () => CountWalkInPrint(watch)"),
      "each walk-in print reports back so the watch can stop after both"
    );
    ok(
      main.includes("for (const job of desktopPdfPrintOrder(jobs))"),
      "the policy PDF is queued before the invoice"
    );
    ok(
      scan.includes("if (desktopPdfShouldPrint(entry.name))") &&
        scan.includes("enqueueDesktopPrint(base64, entry.name, {") &&
        scan.includes("await DeleteDesktopPdfFile(filePath, undefined, identity.signature)"),
      "a broker policy prints the invoice; the attached policy PDF is deleted up front"
    );
  });


  // -------------------------------------------------------------------------
  // The dashboard Print button reports its result and keeps the bytes
  // -------------------------------------------------------------------------
  console.log("\nPrinting a request document");

  const WP_START = workpage.indexOf("const requestDocumentFiles = new Map();");
  const WP_END = workpage.indexOf("// The client/vehicle facts the BrokerClient");
  ok(
    WP_START >= 0 && WP_END > WP_START,
    "the request-document printing block is found"
  );
  const WP_BLOCK = workpage.slice(WP_START, WP_END);

  function workpageContext(bridge) {
    const ctx = {
      console,
      window: { bridge },
      toasts: [],
      fetched: [],
      printed: [],
      opened: [],
    };
    ctx.t = (key) => key;
    ctx.toast = (message, kind) => ctx.toasts.push({ message, kind });
    ctx.api = async (url) => {
      ctx.fetched.push(url);
      return {
        document: { filename: "scan.pdf", mimeType: "application/pdf", base64: "QUJD" },
      };
    };
    if (bridge && typeof bridge.PrintAttachment === "function") {
      const print = bridge.PrintAttachment;
      ctx.window.bridge = Object.assign({}, bridge, {
        PrintAttachment: (file) => {
          ctx.printed.push(file);
          return print(file);
        },
      });
    }
    if (bridge && typeof bridge.OpenAttachmentExternal === "function") {
      const open = bridge.OpenAttachmentExternal;
      ctx.window.bridge = Object.assign({}, ctx.window.bridge, {
        OpenAttachmentExternal: (file) => {
          ctx.opened.push(file);
          return open(file);
        },
      });
    }
    vm.createContext(ctx);
    vm.runInContext(WP_BLOCK, ctx, { filename: "WorkPage.js" });
    return ctx;
  }

  await check("a second print reuses the bytes instead of downloading again", async () => {
    const ctx = workpageContext({ PrintAttachment: async () => ({ ok: true }) });
    await ctx.printRequestDocument(7, { id: 3, filename: "scan.pdf" });
    await ctx.printRequestDocument(7, { id: 3, filename: "scan.pdf" });
    eq(ctx.fetched, ["/requests/7/documents/3"], "the file is fetched once");
    eq(ctx.printed.length, 2, "but printed twice");
    eq(ctx.printed[1].base64, "QUJD", "from the bytes already in hand");
    eq(ctx.toasts[0].message, "add.printSuccess", "and the worker is told");
  });

  await check("a failed print is reported, with what to do next", async () => {
    const ctx = workpageContext({
      PrintAttachment: async () => ({ ok: false, error: "blank page" }),
    });
    await ctx.printRequestDocument(1, { id: 2, filename: "a.pdf" });
    eq(ctx.toasts.length, 1, "one message");
    eq(ctx.toasts[0].kind, "error", "as an error");
    ok(ctx.toasts[0].message.includes("add.printFailed"), "it says it failed");
    ok(
      ctx.toasts[0].message.includes("add.printFailedHint"),
      "and that the file can be opened and printed instead"
    );
  });

  await check("a cancelled print is not an error", async () => {
    const ctx = workpageContext({
      PrintAttachment: async () => ({ ok: false, cancelled: true }),
    });
    await ctx.printRequestDocument(1, { id: 2, filename: "a.pdf" });
    eq(ctx.toasts[0].kind, "info", "informational");
    eq(ctx.toasts[0].message, "email.printCancelled");
  });

  await check("the kept bytes are bounded", async () => {
    const ctx = workpageContext({ PrintAttachment: async () => ({ ok: true }) });
    for (let i = 0; i < 25; i += 1) {
      await ctx.printRequestDocument(1, { id: i, filename: `f${i}.pdf` });
    }
    eq(
      vm.runInContext("requestDocumentFiles.size", ctx),
      vm.runInContext("REQUEST_DOCUMENT_CACHE_MAX", ctx),
      "the oldest entry makes room for the newest"
    );
  });

  await check("without a print bridge the file is opened instead", async () => {
    const ctx = workpageContext({ OpenAttachmentExternal: () => {} });
    await ctx.printRequestDocument(5, { id: 1, filename: "a.pdf" });
    eq(ctx.toasts.length, 0, "no print, so no toast");
    eq(ctx.opened.length, 1, "the file is handed to the system viewer");
  });


  // -------------------------------------------------------------------------
  // The same message in the add-insurance form, in both languages
  // -------------------------------------------------------------------------
  console.log("\nLabels");

  await check("a failed print in the form points at the file too", () => {
    ok(
      add.includes('toast(`${t("add.printFailed")} - ${t("add.printFailedHint")}`, "error")') ||
        common.includes('toast(`${t("add.printFailed")} - ${t("add.printFailedHint")}`, "error")'),
      "the failure toast carries the hint"
    );
  });

  await check("the hint exists in English and Bulgarian", () => {
    const en = cutBlock(common, "  en: {", "  bg: {");
    const bg = common.slice(common.indexOf("  bg: {"));
    ok(en.includes('"add.printFailedHint"'), "English");
    ok(bg.includes('"add.printFailedHint"'), "Bulgarian");
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exitCode = failed === 0 ? 0 : 1;
})();

