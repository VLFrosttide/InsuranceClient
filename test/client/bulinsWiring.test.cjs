"use strict";

// Node test for the wiring of the Bulins flow: who opens the portal, who keeps a
// broker request's lease, who saves the policy afterwards, and what happens to
// the scan a walk-in came from.
//
// The pages involved (WorkPage, AddInsurance, main, the preload bridge) cannot
// run without Electron, so this checks the REAL sources the way the other UI
// tests in this suite do: the shape of the call, and the guard that keeps one
// flow from touching another.
//
// Run with:  node test/client/bulinsWiring.test.cjs   (or: npm test)

const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..", "..");
const read = (relative) =>
  fs.readFileSync(path.join(ROOT, relative), "utf8").replace(/\r\n/g, "\n");

const BOARD = read("renderer/WorkPage/WorkPage.js");
const FORM = read("renderer/AddInsurance/AddInsurance.js");
const PRELOAD = read("renderer/preload.js");
const MAIN = read("src/main.js");
const BULINS = read("src/bulins.js");
const FIELDS = read("src/bulinsFields.js");
const COMMON = read("renderer/common.js");

let passed = 0;
let failed = 0;
function check(name, fn) {
  try {
    fn();
    passed++;
    console.log("  PASS  " + name);
  } catch (err) {
    failed++;
    console.log("  FAIL  " + name + "  -> " + ((err && err.message) || err));
  }
}
function ok(cond, msg) {
  if (!cond) throw new Error(msg || "expected truthy");
}

/** The body of one function, found by matching braces. */
function fnBody(source, name) {
  const start = source.indexOf(`function ${name}(`);
  ok(start >= 0, `function ${name} not found`);
  let depth = 0;
  for (let i = source.indexOf("{", start); i < source.length; i += 1) {
    if (source[i] === "{") depth += 1;
    else if (source[i] === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`function ${name} is not closed`);
}
check("the web form is switched on in the dashboard", () => {
  ok(
    BOARD.includes("const USE_BULINS_WEB_FORM = true;"),
    "the dashboard must have the portal flow enabled"
  );
});

check("an email card opens the form in certificate mode", () => {
  const body = fnBody(BOARD, "openClaimedEmail");
  ok(
    body.includes('localStorage.setItem("addInsuranceMode", "certificate")'),
    "the picker is switched on"
  );
  ok(
    !body.includes("BulinsOpen("),
    "the portal is opened by the form page, not by the dashboard (the claim and the email stay there)"
  );
  ok(
    body.includes('localStorage.removeItem("bulinsPrefill")'),
    "values from another insurance never leak into this one"
  );
});

check("values from a scan never reach an email form", () => {
  ok(
    FORM.includes("if (BulinsPrefill && !OpenedFromEmail)"),
    "the scan/portal values are kept out of an email policy"
  );
});

check("a walk-in opens the portal, and the form opens after it", () => {
  ok(BOARD.includes("void startWalkInBulins();"), "the button starts the walk-in flow");
  const body = fnBody(BOARD, "startWalkInBulins");
  ok(body.includes('mode: "walkin"'), "the view is opened as a walk-in");
  ok(
    body.includes('LoadNewPage("renderer/AddInsurance/AddInsurance.html")'),
    "the in-app form is the fallback when the portal cannot open"
  );
});

check("a broker request keeps its lease while the portal is open", () => {
  const body = fnBody(BOARD, "openRequestInForm");
  ok(body.includes("startBulinsRequestClaim(full)"), "the dashboard renews the lease");
  ok(body.includes('mode: "request"'), "the view knows it is a request");
  ok(body.includes("requestBulinsValues(full)"), "the broker's values are handed over");
  ok(
    body.includes("releaseBulinsRequestClaim();"),
    "a view that never opened gives the lease back"
  );
  const renew = fnBody(BOARD, "renewBulinsRequestClaim");
  ok(renew.includes("/claim"), "the lease endpoint");
  ok(renew.includes('method: "POST"'), "renewed with a POST");
  ok(
    BOARD.includes("const REQUEST_VIEW_RENEW_MS = 60000;"),
    "renewed every minute (the lease lasts three)"
  );
});

check("the client and car facts prefill the portal too", () => {
  const body = fnBody(BOARD, "requestBulinsValues");
  ok(body.includes("parseBrokerInfo(request.body)"), "the body is parsed for the facts");
  for (const key of [
    "OwnerName",
    "OwnerAddress",
    "Vin",
    "Make",
    "Model",
    "Country",
    "Colour",
    "EngineNumber",
    "OtherMark",
    "OtherModel",
    "VehicleTypeVolume",
    "EngineCapacity",
    "Coupe",
    "VehicleKind",
    "Seats",
    "Doors",
    "Alarm",
  ]) {
    ok(BOARD.includes(`["${key}"`), `${key} is mapped`);
  }
});

check("closing the portal hands the values to the form", () => {
  const body = fnBody(BOARD, "setupBulinsHandlers");
  ok(body.includes('if (mode === "email") return;'), "the email flow is left to its own page");
  ok(body.includes('localStorage.setItem("bulinsPrefill"'), "the values are handed over");
  ok(body.includes("context.record"), "the portal's own result page wins over the scan");
  ok(body.includes("context.scanFile"), "the scan travels with the flow");
  ok(body.includes("stopBulinsRequestClaim();"), "the dashboard stops renewing before the form takes over");
  ok(
    body.includes('LoadNewPage("renderer/AddInsurance/AddInsurance.html")'),
    "the form that saves the policy is opened"
  );
});
check("a scan is queued, and asked about - never forced", () => {
  const ask = fnBody(BOARD, "askPendingScans");
  ok(ask.includes("ScansListPending"), "the queue is read from the main process");
  ok(ask.includes("appConfirm("), "the worker is asked before a form opens");
  ok(ask.includes("dismissPendingScan"), "a refused scan is dropped from the queue");
  const handle = fnBody(BOARD, "handleScanCaptured");
  ok(handle.includes("startScannedWalkIn"), "a scan opens the walk-in flow");
  const start = fnBody(BOARD, "startScannedWalkIn");
  ok(start.includes("bulinsViewIsOpen"), "a busy dashboard is respected");
  ok(start.includes('mode: "walkin"'), "it opens as a walk-in");
  ok(start.includes("scanFile: scan.file"), "the scan file travels with the flow");
  const init = fnBody(BOARD, "init");
  ok(init.includes("setupScanHandlers();"), "the scan events are subscribed");
  ok(init.includes("askPendingScans();"), "queued scans are asked about on load");
});

check("the certificate is printed for real, with a way past a broken printer", () => {
  ok(FORM.includes("const PRINT_CERTIFICATE_FOR_REAL = true;"), "printing is on");
  const body = fnBody(FORM, "setupCertificateMode");
  ok(body.includes("pickCert.openWithoutPrint"), "the escape hatch exists");
  ok(body.includes("pickCert.fillMyself"), "the in-app form stays reachable");
  ok(body.includes("BulinsStart("), "the portal is opened from this page");
  ok(body.includes('mode: "email"'), "with the email it belongs to");
  ok(!body.includes("certificate: bytes"), "the certificate is printed, never attached or sent");
  ok(body.includes("PRINT_CERTIFICATE_FOR_REAL"), "the printer check runs before the portal opens");
});

check("the form comes back when the portal closes, and deletes the scan on save", () => {
  const watcher = fnBody(FORM, "setupBulinsCloseWatcher");
  ok(
    watcher.includes("if (!certificateOpened && !bulinsSwitchOpened) return;"),
    "only the flow that opened the view reacts"
  );
  ok(watcher.includes("leaveCertificateMode()"), "the picker gives way to the form");
  ok(watcher.includes("applyBulinsResult("), "the form is filled from the portal");
  ok(
    watcher.includes("setupBulinsSwitch()"),
    "the way back to the portal is offered once the picker has gone"
  );
  const save = FORM.slice(FORM.indexOf("toast(flash.text, flash.type);"));
  ok(save.includes("DeleteScanFile(ScanFile)"), "the scan is removed once the policy exists");
});

check("the form has a button that goes back to the portal", () => {
  const html = read("renderer/AddInsurance/AddInsurance.html");
  ok(html.includes('id="BulinsButton"'), "the header button exists");
  ok(html.includes('data-i18n="add.openBulins"'), "it is translated");
  const setup = fnBody(FORM, "setupBulinsSwitch");
  ok(setup.includes('BulinsButton.addEventListener("click"'), "the click opens the portal");
  ok(
    setup.includes('CERTIFICATE_MODE && document.getElementById("CertificatePanel")'),
    "the certificate picker keeps its own buttons"
  );
  const open = fnBody(FORM, "openBulinsFromForm");
  ok(open.includes("bulinsSwitchContext()"), "the flow's values go along");
  ok(open.includes("BulinsStart("), "an email policy reopens its own portal");
  ok(open.includes("BulinsOpen("), "a walk-in and a request use the plain open");
  ok(open.includes("restartDesktopPdfWatch()"), "the new visit's PDFs are watched");
  const context = fnBody(FORM, "bulinsSwitchContext");
  ok(context.includes('OpenedFromRequest ? "request"'), "the flow is the one this form is");
  ok(context.includes("PendingRequest.id"), "the request keeps its lease");
  ok(context.includes("ScanFile"), "the scan of the walk-in is kept");
});

check("a new visit replaces what the page filled in, never what the worker typed", () => {
  ok(FORM.includes("const workerTypedInputs = new Set();"), "typing is tracked");
  const result = fnBody(FORM, "applyBulinsResult");
  ok(
    result.includes("workerTypedInputs.has(id)"),
    "a value the worker typed is never overwritten"
  );
  ok(result.includes("BULINS_NUMBER_INPUTS.has(id)"), "a PDF may correct a portal number");
  const write = fnBody(FORM, "writeBulinsValue");
  ok(write.includes('input.type === "date"'), "a portal date is converted, never emptied");
  ok(write.includes('input.type === "number"'), "a number keeps its digits");
  const restart = fnBody(FORM, "restartDesktopPdfWatch");
  ok(restart.includes("StartDesktopPdfWatch("), "the watcher is started again");
  ok(BULINS.includes("this.lastSnapshots = [];"), "a new visit starts with no record");
});

check("the portal's grouped numbers reach the form as one value", () => {
  // The portal prints numbers the way its own layout groups them
  // ("26 170 121"); the form refuses a policy number that is not exactly 8
  // characters, so a spaced one would block Save altogether.
  const values = fnBody(FORM, "bulinsPrefillValues");
  ok(values.includes("BULINS_NUMBER_INPUTS.has(id)"), "only the number fields");
  ok(values.includes("stripWhitespace(text)"), "the grouping spaces are removed");
});

check("a broker request is given the PDFs the portal downloaded", () => {
  // The server refuses to approve a request without an attachment; main.js
  // sends the downloaded PDFs in "request" mode exactly as it does for an
  // email card, so the form must listen for them too.
  const watch = fnBody(FORM, "startDesktopPdfWatch");
  ok(
    watch.includes("if (OpenedFromEmail || OpenedFromRequest)"),
    "the request's policy/invoice are attached like an email card's"
  );
});

check("the Desktop watch keeps the moment the flow started", () => {
  // The policy's PDFs are downloaded DURING the portal visit. Re-stamping the
  // watch with "now" when the view closes would make them look older than the
  // form and they would be ignored, leaving the numbers empty.
  const body = fnBody(BOARD, "setupBulinsHandlers");
  ok(
    body.includes('if (!localStorage.getItem("desktopPdfWatchSinceMs"))'),
    "an earlier (click / scan) moment is never overwritten"
  );
});

check("both walk-ins hand the flow to the form - with or without the portal", () => {
  const button = fnBody(BOARD, "startWalkInBulins");
  const scan = fnBody(BOARD, "startScannedWalkIn");
  for (const [name, body] of [
    ["button", button],
    ["scan", scan],
  ]) {
    const flag = body.indexOf("bulinsOpenedWalkIn = true;");
    const open = body.indexOf("await window.bridge.BulinsOpen(");
    ok(
      flag >= 0 && open > flag,
      `${name}: the close event is recognised from the first moment`
    );
    ok(
      body.includes("bulinsOpenedWalkIn = false;"),
      `${name}: a view that never opened is released`
    );
  }
  ok(
    button.includes('LoadNewPage("renderer/AddInsurance/AddInsurance.html")'),
    "the button falls back to the in-app form"
  );
  ok(
    scan.includes("openScannedFormWithoutBulins(scan)"),
    "a scan falls back with its values instead of being lost"
  );
  ok(
    scan.includes("await takePendingScan(scan)"),
    "the scan is consumed by that fallback, so it is not offered twice"
  );
  ok(
    scan.includes('localStorage.removeItem("bulinsPrefill")'),
    "no earlier prefill leaks into the scanned form"
  );
  ok(
    scan.includes('localStorage.removeItem("pendingScanFile")'),
    "no earlier scan file leaks into the scanned form"
  );
  ok(
    scan.includes('localStorage.setItem("desktopPdfWatchSinceMs"'),
    "the print watch keeps the scan flow's own start"
  );
});

check("a saved policy closes the portal, confirms it, and returns to the cards", () => {
  const close = fnBody(FORM, "closeBulinsPortal");
  ok(close.includes("window.bridge.BulinsClose()"), "the portal is closed explicitly");
  const save = FORM.slice(FORM.indexOf("await closeBulinsPortal();"));
  ok(save.includes("appAlert("), "the saved policy is confirmed");
  ok(
    save.indexOf("appAlert(") <
      save.indexOf('LoadNewPage("renderer/WorkPage/WorkPage.html")'),
    "the confirmation comes before the dashboard"
  );
  ok(
    save.includes('fmt(t("add.savedBody"), { n: blancNumber })'),
    "the dialog names the policy"
  );
  ok(
    FORM.includes("if (!savedNow) toast(flash.text, flash.type);"),
    "a saved policy is not announced twice"
  );
  const watcher = fnBody(FORM, "setupBulinsCloseWatcher");
  ok(
    watcher.includes("if (savedAndLeaving) return;"),
    "the leaving page ignores the close event"
  );
});

check("a walk-in's PDFs print even if the form closes before the next poll", () => {
  const stop = fnBody(MAIN, "StopDesktopPdfWatch");
  ok(
    stop.includes("ScanDesktopPdfsOnce({ final: true })"),
    "one last scan before the watch is dropped"
  );
  ok(stop.includes('LogPrint("[DesktopPdfWatch]"'), "the print log records it");
  ok(
    MAIN.includes("async function ScanDesktopPdfsOnce({ final = false } = {})"),
    "the scan can be a final pass"
  );
  ok(
    MAIN.includes("if (!final && watch.sizes.get(filePath) !== stat.size)"),
    "the final pass takes the file as it is"
  );
  ok(
    MAIN.includes('`Queueing "${filename}" for printing.`'),
    "every paper copy is logged"
  );
  ok(MAIN.includes("created before this flow"), "an ignored policy PDF is logged");
});

check("a broker request uses its own Desktop watcher mode", () => {
  ok(
    FORM.includes('OpenedFromRequest ? "request" : OpenedFromEmail ? "email" : "walkin"'),
    "the request is not a walk-in"
  );
  ok(MAIN.includes('opts.mode === "request"'), "the main process accepts it");
});

check("the preload bridge exposes the whole flow", () => {
  for (const name of [
    "BulinsStart",
    "ScansListPending",
    "ScansTakePending",
    "ScansDismissPending",
    "DeleteScanFile",
    "OnScanCaptured",
    "OnScanFailed",
  ]) {
    ok(PRELOAD.includes(`${name}:`), `the bridge is missing ${name}`);
  }
});

check("the main process answers the flow", () => {
  ok(MAIN.includes('ipcMain.handle("BulinsStart"'), "BulinsStart is handled");
  ok(MAIN.includes('ipcMain.handle("ScansListPending"'), "the scan queue is listable");
  ok(MAIN.includes('ipcMain.handle("ScansTakePending"'), "a scan can be taken");
  ok(MAIN.includes('ipcMain.handle("ScansDismissPending"'), "a scan can be refused");
  ok(MAIN.includes('ipcMain.handle("DeleteScanFile"'), "a scan can be removed");
  ok(MAIN.includes("TrimPendingScans()"), "the queue is bounded");
  ok(MAIN.includes("PENDING_SCAN_TTL_MS"), "a stale scan expires");
});

check("only a file inside the scans folder is ever deleted", () => {
  const body = fnBody(MAIN, "DeleteScanFile");
  ok(body.includes("path.relative(root, target)"), "the path is compared with the scans folder");
  ok(body.includes('relative.startsWith("..")'), "a path outside the folder is refused");
  ok(body.includes("SCAN_EXTENSIONS"), "only a scan file is deleted");
});

check("the portal controller hands over its own result page", () => {
  ok(BULINS.includes("start(context) {"), "the start entry point exists");
  ok(BULINS.includes("context.record = this.lastRecord();"), "the newest record travels back");
  ok(BULINS.includes("hasFillValues()"), "the fill comes from the values the flow holds");
  ok(!BULINS.includes("claimFill"), "there is no per-page fill ledger");
  ok(!BULINS.includes("      snapshot,"), "the raw page is not kept");
  ok(BULINS.includes("const saved = {"), "the saved file has an explicit shape");
});

check("every portal page load is filled, however the worker got there", () => {
  ok(!BULINS.includes("filledUrls"), "no page is skipped by a ledger");
  ok(
    BULINS.includes("fill: this.hasFillValues()"),
    "the finished page is typed into on every load"
  );
  ok(BULINS.includes("hasFillValues() {"), "the decision is the values the flow holds");
  ok(
    BULINS.includes("const fields = this.context && this.context.fields;"),
    "from this visit's context"
  );
  const fill = FIELDS.slice(FIELDS.indexOf("var runFill = function"));
  ok(
    fill.includes('if (!fieldIsEmpty(item.el) && pair.key !== "Alarm") continue;'),
    "a field that already holds a real value is never overwritten (the alarm's default is the one exception)"
  );
  ok(
    fill.includes("state.fillPasses"),
    "the model list the portal loads after the make is retried"
  );
  ok(
    /var fieldIsEmpty = function[\s\S]{0,900}EMPTY_VALUES\.indexOf\(bareChoiceText/.test(FIELDS),
    "a select on the portal's '--- изберете ---' option counts as empty"
  );
});


check("the overlay keeps the info panel and page movement in reach", () => {
  ok(
    FIELDS.includes('mode: typeof source.mode === "string"'),
    "the flow's mode travels to the overlay"
  );
  ok(
    FIELDS.includes('var panelShown = PAYLOAD.mode !== "request";'),
    "a broker request starts collapsed"
  );
  ok(FIELDS.includes("applyDeclaration"), "the declaration is handled");
  ok(FIELDS.includes("applyCountryDefault"), "the country default is handled");
  ok(FIELDS.includes("if (PAYLOAD.ready)"), "the defaults wait for the finished document");
  ok(
    BULINS.includes("this.injectOverlay({ fill: this.hasFillValues(), ready: true });"),
    "every finished page is filled, and is the ready pass"
  );
  ok(FIELDS.includes("findNavTarget"), "the fixed arrows find the portal's own");
  ok(FIELDS.includes('back.id = "back";'), "the back button has its own fixed spot");
  for (const helper of [BOARD, FORM]) {
    ok(
      helper.includes('requestTitle: t("bulinsScan.requestTitle")'),
      "the panel title is translated"
    );
    ok(helper.includes('prev: t("bulinsScan.prev")'), "the page arrows are translated");
  }
  ok(COMMON.includes('"bulinsScan.hide": "Hide info"'), "English toggle");
  ok(COMMON.includes('"bulinsScan.hide": "Скрий инфо"'), "Bulgarian toggle");
});

console.log(`\nbulinsWiring: ${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);


