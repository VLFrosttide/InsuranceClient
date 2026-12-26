"use strict";

// Exercise the actual visit callbacks without opening a portal, using a private
// temporary Desktop and simulated Electron DownloadItems.
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { pathToFileURL } = require("node:url");

(async () => {
  const root = path.resolve(__dirname, "../../src");
  const desktop = fs.mkdtempSync(path.join(os.tmpdir(), "scan-visit-"));
  const source = (name) => fs.readFileSync(path.join(root, name), "utf8").replace(/\r\n/g, "\n");
  const controller = source("bulins.js");
  const main = source("main.js");
  const pdf = await import(pathToFileURL(path.join(root, "desktopPdfWatch.js")));
  const lifecycle = await import(pathToFileURL(path.join(root, "scanLifecycle.js")));
  const calls = [];
  const watch = { visitId: "a", downloads: new Map() };
  const visit = vm.runInNewContext(`new (class {\n${controller.slice(controller.indexOf("  downloadTarget(filename) {"), controller.indexOf("  start(context) {"))}\n})()`, {
    fs, path, console, app: { getPath: () => desktop }, isPolicyPdfName: pdf.visitPolicyPdf, pdfSignature: pdf.pdfSignature,
  });
  Object.assign(visit, {
    isOpen: true, issued: true, visitId: "a", downloads: new Map(), seenUrls: new Set(),
    requestedUrls: new Set(["link:a", "link:b", "link:c"]),
    onVisitPdf: (download) => pdf.registerVisitPdf(watch, download),
    log() {}, publishDownloads() {}, noteError(kind, message) { throw new Error(message); },
  });
  function download(url, filename) {
    const item = Object.assign(new EventEmitter(), {
      getFilename: () => filename, getURL: () => "redirect:" + url, getURLChain: () => [url],
      setSavePath(target) { this.target = target; }, getSavePath() { return this.target; },
      cancel() { this.cancelled = true; },
    });
    visit.handleDownload(item);
    return item;
  }
  try {
    const name = "BG_02_ FI12345678.pdf";
    const prior = path.join(desktop, name);
    fs.writeFileSync(prior, "prior");
    const item = download("link:a", name);
    assert.notEqual(item.target, prior);
    assert.equal(fs.readFileSync(prior, "utf8"), "prior");
    assert.equal(watch.downloads.size, 0);
    fs.writeFileSync(item.target, "new");
    item.emit("done", null, "completed");
    assert.equal(watch.downloads.get(item.target).filename, name);
    assert.equal(download("link:a", name).cancelled, true);
    const preview = download("unregistered", "other.pdf");
    preview.emit("done", null, "completed");
    assert.equal(watch.downloads.size, 1);
    console.log("  PASS  only a completed requested download counts, and collisions preserve the original");
    const late = download("link:b", "other.pdf");
    visit.downloads = new Map();
    late.emit("done", null, "completed");
    assert.equal(watch.downloads.size, 1);
    console.log("  PASS  late downloads cannot enter a new visit");

    const sender = { isLoadingMainFrame: () => false };
    const bulins = { context: { scanId: "s", mode: "walkin", labels: {} }, isOpen: true,
      view: { webContents: sender }, close: (reason) => calls.push(reason), noteError() { throw new Error("cancel failed"); } };
    const dialog = { showMessageBox: async () => ({ response: 1 }) };
    let cancel;
    const begin = main.indexOf("  let confirming = false;", main.indexOf("const SetupBulins"));
    vm.runInNewContext(main.slice(begin, main.indexOf("\n};", begin)), {
      dialog, bulins, win: {}, ipcMain: { on: (_, handler) => { cancel = handler; } },
      DismissScan(id) { calls.push(id); return { ok: true }; },
    });
    const waiting = cancel({ sender });
    bulins.issued = true;
    await waiting;
    await cancel({ sender });
    assert.deepEqual(calls, []);
    bulins.issued = false;
    await cancel({ sender });
    assert.deepEqual(calls, ["s", "scan-cancelled"]);
    console.log("  PASS  issuance while the cancel dialog is open vetoes cancellation");

    const form = source("../renderer/AddInsurance/AddInsurance.js");
    const handler = form.slice(form.indexOf("async function goBack()"), form.indexOf("\n}", form.indexOf("async function goBack()")) + 2);
    const actions = [];
    const ctx = {
      ScanId: "s", redirecting: false, SubmitFormButton: { disabled: false }, AUTO_SAVE: false,
      t: (key) => key, appConfirm: async () => true, bulinsIssuedSeen: false,
      bulinsFormValues: () => ({ PolicyNumber: "12345678" }), CashInput: { checked: true }, NonTurkInput: null,
      window: { bridge: {
        ScansDismissPending: async () => { actions.push("dismiss"); return { ok: true }; },
        ScansDeferIssued: async () => { actions.push("defer"); return { ok: true }; },
        LoadNewPage: () => actions.push("dashboard"),
      } }, clearFormDraft() {}, stopDesktopPdfWatch() {},
    };
    const back = vm.runInNewContext(handler + "\ngoBack", ctx);
    await back();
    ctx.redirecting = false;
    ctx.bulinsIssuedSeen = true;
    await back();
    assert.deepEqual(actions, ["dismiss", "dashboard", "defer", "dashboard"]);
    console.log("  PASS  manual Back dismisses only unissued scans and defers issued work");

    const dir = path.join(desktop, "Scans");
    fs.mkdirSync(dir);
    const file = path.join(dir, "new.jpg");
    fs.writeFileSync(file, "first");
    const signature = lifecycle.scanSignature(fs.statSync(file));
    const id = lifecycle.scanIdentity(file, signature);
    const cleanup = vm.runInNewContext(main.slice(main.indexOf("async function DeleteScanFile"), main.indexOf("const SCAN_LOG_MAX_BYTES")) + "\nDeleteScanFile", {
      ...lifecycle, app: { getPath: () => desktop }, scanLifecycle: { forget() {} },
      SCAN_EXTENSIONS: new Set([".jpg"]), fs, path, console, setTimeout,
    });
    fs.writeFileSync(file, "second picture");
    assert.equal((await cleanup({ id, file, signature })).ok, false);
    assert.equal(fs.readFileSync(file, "utf8"), "second picture");
    const next = lifecycle.scanSignature(fs.statSync(file));
    assert.equal((await cleanup({ file, signature: next, id: lifecycle.scanIdentity(file, next) })).ok, true);
    assert.equal(fs.existsSync(file), false);
    console.log("  PASS  cleanup checks the original file identity before deletion");
  } finally {
    fs.rmSync(desktop, { recursive: true, force: true });
  }
})().catch((err) => { console.error(err); process.exitCode = 1; });