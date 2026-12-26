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
// The Bulins view has its own bridge (the injected bar talks to it).
const VIEW_PRELOAD = read("renderer/bulinsViewPreload.js");
const MAIN = read("src/main.js");
const BULINS = read("src/bulins.js");
const FIELDS = read("src/bulinsFields.js");
const COMMON = read("renderer/common.js");
const LOGIN = read("renderer/LoginPage/logic.js");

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
check("the web form is switched on in the dashboard, and can be turned off", () => {
  ok(
    BOARD.includes("function bulinsWebFormEnabled()"),
    "the dashboard reads the per-computer switch"
  );
  ok(
    COMMON.includes("function isBulinsWebFormEnabled()"),
    "the setting is shared with the form page"
  );
  ok(
    COMMON.includes('localStorage.getItem(BULINS_WEB_FORM_KEY) !== "0"'),
    "the portal is on unless the switch says otherwise"
  );
  ok(
    COMMON.includes("function setBulinsWebFormEnabled("),
    "the switch can be changed"
  );
  ok(
    BOARD.includes('{ key: "nav.settings", load: settingsView }'),
    "the Settings tab exists for admins and employees"
  );
  const defs = BOARD.slice(BOARD.indexOf("const NAV_DEFS = {"));
  const role1 = defs.slice(0, defs.indexOf("  2: ["));
  const role2 = defs.slice(defs.indexOf("  2: ["), defs.indexOf("  3: ["));
  ok(role1.includes('key: "nav.settings"'), "an admin has the Settings tab");
  ok(role2.includes('key: "nav.settings"'), "an employee has it too");
  const setup = fnBody(BOARD, "settingsView");
  ok(
    setup.includes("checkboxToggle(t(\"settings.bulins\")"),
    "the Settings tab holds the Bulins switch"
  );
  ok(
    setup.includes("setBulinsWebFormEnabled(toggle.input.checked)"),
    "flipping it stores the choice"
  );
});

check("the switch is translated in both languages", () => {
  for (const key of [
    "bulinsToggle.on",
    "bulinsToggle.off",
    "bulinsToggle.hint",
    "bulinsToggle.savedOn",
    "bulinsToggle.savedOff",
    "nav.settings",
    "settings.intro",
    "settings.bulins",
    "settings.bulinsHint",
  ]) {
    const hits = COMMON.split(`"${key}"`).length - 1;
    ok(hits >= 2, `${key} must exist in English and Bulgarian`);
  }
});

check("switching Bulins off sends every flow to the in-app form", () => {
  // A walk-in, a scan, an email and a broker request all leave the portal alone
  // and open the form that saves the insurance itself.
  ok(
    fnBody(BOARD, "startWalkInBulins").includes("if (!bulinsWebFormEnabled())"),
    "the walk-in button falls back to the form"
  );
  ok(
    fnBody(BOARD, "startScannedWalkIn").includes('if (!bulinsWebFormEnabled() || scan.state === "issued")'),
    "a scan opens the form directly"
  );
  ok(
    fnBody(BOARD, "openClaimedEmail").includes("bulinsWebFormEnabled()"),
    "an email card skips the certificate step"
  );
  ok(
    fnBody(BOARD, "openRequestInForm").includes("!bulinsWebFormEnabled()"),
    "a broker request skips it too"
  );
  ok(
    fnBody(FORM, "bulinsSwitchAvailable").includes("isBulinsWebFormEnabled()"),
    "the form hides its way back into the portal"
  );
  ok(
    FORM.includes("isBulinsWebFormEnabled() &&"),
    "the certificate picker is skipped while the portal is off"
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

check("a broker request opens the form first, in certificate mode", () => {
  const body = fnBody(BOARD, "openRequestInForm");
  ok(
    body.includes('localStorage.setItem("addInsuranceMode", "certificate")'),
    "the certificate picker is switched on for a request too"
  );
  ok(body.includes("requestBulinsValues(full)"), "the broker's values are handed over");
  ok(
    body.includes('localStorage.setItem("bulinsPrefill"'),
    "the portal prefill travels with the form"
  );
  ok(
    body.includes('LoadNewPage("renderer/AddInsurance/AddInsurance.html")'),
    "the form opens before the portal"
  );
  ok(!body.includes("window.bridge.BulinsOpen({"), "the portal waits for the certificate");
  ok(
    !body.includes("startBulinsRequestClaim(full)"),
    "the dashboard does not keep a lease for a page it has left"
  );
  ok(
    FORM.includes("startRequestClaim();"),
    "the form holds and renews the request's lease"
  );
});

check("the attachments themselves are the certificate picker", () => {
  ok(
    FORM.includes("let certificatePicking = CERTIFICATE_MODE;"),
    "the picker mode can give way to the ordinary form"
  );
  const attachment = fnBody(FORM, "renderEmailAttachment");
  ok(
    attachment.includes('certificateKey("email", att.id)'),
    "an email attachment is a certificate candidate"
  );
  ok(
    attachment.includes(
      'wireAttachmentImage(img, att.filename, { kind: "email", item: att })'
    ),
    "clicking the picture hands it to the viewer as the choice"
  );
  ok(
    !attachment.includes("attachment-certificate-print"),
    "there is no extra blue button under the attachment"
  );
  const wire = fnBody(FORM, "wireAttachmentImage");
  ok(
    wire.includes("selectCertificate(certificateItem.kind, certificateItem.item)"),
    "the picture click chooses the certificate before the viewer opens"
  );
  const select = fnBody(FORM, "selectCertificate");
  ok(
    select.includes('typeof rawId === "number"') &&
      select.includes('String(rawId == null ? "" : rawId).trim()'),
    "both numeric request ids and string email ids are accepted"
  );
  ok(
    !select.includes("Number.isInteger"),
    "a string email attachment id is never rejected"
  );
  const requestFile = fnBody(FORM, "requestDocumentRow");
  ok(
    requestFile.includes('certificateKey("request", document.id)'),
    "a request file is a certificate candidate"
  );
  ok(
    requestFile.includes('kind: "request"'),
    "a request picture hands its document to the viewer"
  );
  ok(
    !requestFile.includes("attachment-certificate-print"),
    "there is no extra blue button on a request file"
  );
  ok(
    FORM.includes("wireAttachmentImage(img, entry.att.filename, {"),
    "a rebuilt preview keeps the certificate choice"
  );
  const setup = fnBody(FORM, "setupCertificateMode");
  ok(!setup.includes('type: "radio"'), "there is no separate radio list");
  ok(
    !setup.includes('t("pickCert.printOpen")'),
    "the picker adds no print button of its own"
  );
  ok(
    setup.includes("window.bridge.BulinsOpen(bulinsSwitchContext())"),
    "a request goes back to the portal with its lease and values"
  );
  ok(FORM.includes("certificateConfirmedKey"), "the certificate mark is kept");
  const viewerPrint = fnBody(FORM, "printViewerImage");
  ok(viewerPrint.includes("if (certificatePicking)"), "the viewer knows the picker");
  ok(
    viewerPrint.includes("viewerCertificateItem || certificateChoice"),
    "the viewed or the clicked file is used"
  );
  ok(viewerPrint.includes("pickCert.pickFirst"), "a click with no chosen file says so");
  ok(
    !viewerPrint.includes("Number.isInteger"),
    "the viewer accepts a string attachment id"
  );
  ok(
    viewerPrint.includes("window.bridge.PrintImage(ViewerImage.src)"),
    "the existing print window is the print path"
  );
  const skipPrintAt = viewerPrint.indexOf("isSkipPrintingEnabled()");
  ok(skipPrintAt >= 0, "the admin's skip printing switch is honoured");
  const certificatePrintAt = viewerPrint.indexOf(
    "window.bridge.PrintImage(ViewerImage.src)"
  );
  ok(
    skipPrintAt < certificatePrintAt,
    "the switch is read before a print is attempted"
  );
  ok(
    viewerPrint
      .slice(skipPrintAt, certificatePrintAt)
      .includes("await certificateOpenHandler()"),
    "with skip printing on, the file is accepted and Bulins opens without printing"
  );
  ok(
    viewerPrint.slice(certificatePrintAt).includes("certificateConfirmedKey"),
    "with the switch off the picture is printed before it is accepted as the certificate"
  );
  ok(
    viewerPrint.indexOf("certificatePicking") <
      viewerPrint.indexOf("window.bridge.PrintImage"),
    "the certificate never falls through to a plain print"
  );
  ok(
    viewerPrint.includes("certificateOpenHandler()"),
    "the viewer's blue Print button opens Bulins"
  );
  ok(
    !viewerPrint.includes("PrintAttachment"),
    "the certificate step does not print a second time"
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
check("a scan opens the walk-in by itself, and a busy portal is retried", () => {
  const ask = fnBody(BOARD, "askPendingScans");
  ok(ask.includes("ScansListPending"), "the queue is read from the main process");
  ok(!ask.includes("appConfirm("), "no question stands between the scan and its form");
  ok(ask.includes("startScannedWalkIn"), "the queued scan is opened");
  const handle = fnBody(BOARD, "handleScanCaptured");
  ok(handle.includes("startScannedWalkIn"), "a scan opens the walk-in flow");
  ok(!handle.includes("takePendingScan"), "the scan stays queued until it is saved");
  const start = fnBody(BOARD, "startScannedWalkIn");
  ok(start.includes("bulinsViewIsOpen"), "a busy portal is respected");
  ok(start.includes("touchPendingScan"), "the queued scan is kept alive while the portal is open");
  ok(start.includes('mode: "walkin"'), "it opens as a walk-in");
  ok(start.includes("scanFile: scan.file"), "the scan file travels with the flow");
  ok(start.includes("scanId: scan.id"), "the scan's queue id travels too");
  const init = fnBody(BOARD, "init");
  ok(init.includes("setupScanHandlers();"), "the scan events are subscribed");
  ok(init.includes("setupScanPoller();"), "a scan behind a portal is retried");
  ok(init.includes("askPendingScans();"), "queued scans are opened on load");
});

check("the viewer's existing blue Print is the certificate trigger", () => {
  ok(
    FORM.includes("isBulinsWebFormEnabled() &&") &&
      FORM.includes("!!(PendingEmail || PendingRequest)"),
    "requests use the same certificate picker, while Bulins is switched on"
  );
  const body = fnBody(FORM, "setupCertificateMode");
  ok(body.includes("pickCert.openWithoutPrint"), "the escape hatch exists");
  ok(body.includes("pickCert.fillMyself"), "the in-app form stays reachable");
  ok(body.includes("BulinsStart("), "the portal is opened from this page");
  ok(body.includes('mode: "email"'), "with the email it belongs to");
  ok(!body.includes('t("pickCert.printOpen")'), "the picker adds no print button");
  ok(!body.includes("PrintAttachment"), "the picker does not print a second time");
  ok(!FORM.includes("PRINT_CERTIFICATE_FOR_REAL"), "there is no second print path");
  ok(!body.includes("certificate: bytes"), "the certificate is printed, never attached or sent");
  ok(
    FORM.includes("if (entry && (!certificatePicking || !isImageAttachment(att)))"),
    "a picture in certificate mode gets no extra print button"
  );
  ok(
    FORM.includes("if (!certificatePicking || !isImage)"),
    "a request picture in certificate mode gets no extra print button"
  );
});

check("the printed certificate stays readable in its own window", () => {
  const viewerPrint = fnBody(FORM, "printViewerImage");
  ok(
    viewerPrint.includes("certificatePicture = ViewerImage.src;"),
    "the picture that was printed is kept for its window"
  );
  ok(
    viewerPrint.indexOf("certificatePicture = ViewerImage.src;") <
      viewerPrint.indexOf("closeImageViewer();"),
    "and captured before the viewer closes"
  );
  const setup = fnBody(FORM, "setupCertificateMode");
  ok(
    setup.includes(
      "showCertificateWindow(certificateWindowPayload(certificateChoice, picture))"
    ),
    "the certificate step opens the window"
  );
  ok(
    setup.indexOf("if (!started || !started.ok)") <
      setup.indexOf("showCertificateWindow("),
    "only after the portal really opened"
  );
  const payload = fnBody(FORM, "certificateWindowPayload");
  ok(
    payload.includes('t("pickCert.windowTitle")'),
    "the window title is translated"
  );
  ok(
    payload.includes("certificateChoiceBytes(choice)"),
    "a PDF certificate uses the bytes already in hand"
  );
  const show = fnBody(FORM, "showCertificateWindow");
  ok(
    show.includes("window.bridge.ShowCertificateWindow(payload)"),
    "the page hands the file to the main process"
  );

  ok(
    PRELOAD.includes('ipcRenderer.invoke("ShowCertificateWindow", payload)'),
    "the bridge exposes the certificate window"
  );
  ok(
    MAIN.includes('ipcMain.handle("ShowCertificateWindow"'),
    "the main process answers it"
  );
  const certificateWin = fnBody(MAIN, "ShowCertificateWindow");
  ok(!certificateWin.includes("parent:"), "the window is not parented");
  ok(!certificateWin.includes("alwaysOnTop:"), "and is never on top");
  ok(certificateWin.includes("showInactive()"), "it never takes the keyboard");
  ok(
    MAIN.includes('path.join(app.getPath("userData"), "certificate-window.json")'),
    "its place and size live in the app's profile"
  );
  ok(MAIN.includes("getNormalBounds()"), "the saved rect ignores maximization");
  ok(
    MAIN.includes("screen.getAllDisplays()"),
    "a rect from a monitor that is gone is dropped"
  );
  const loadAt = MAIN.indexOf('ipcMain.on("LoadPage"');
  const load = MAIN.slice(loadAt, loadAt + 400);
  ok(load.includes("CloseCertificateWindow()"), "leaving the form closes it");
  ok(
    MAIN.includes('win.on("closed", () => CloseCertificateWindow())'),
    "it can never keep the app alive"
  );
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
  ok(!save.includes("DeleteScanFile(ScanFile)"), "the renderer cannot remove a queued scan");
  ok(MAIN.includes("onScanSaved:") && MAIN.includes("void DeleteScanFile(scan)"), "acknowledged delivery cleans up");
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
    !scan.includes("await takePendingScan(scan)"),
    "the scan stays queued until its policy is saved"
  );
  ok(
    scan.includes("touchPendingScan(scan, visitId)"),
    "the queued scan is kept alive while the walk-in is open"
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
  // The manual save (email / broker request) still confirms with the dialog.
  const save = FORM.slice(FORM.indexOf("savedNow && !AUTO_SAVE"));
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

check("a completed walk-in saves itself and lands on the dashboard", () => {
  // The worker pressed "Mark as completed" on the portal; the form is only an
  // auto-save page. It must not ask again with the dialog: the dashboard toast
  // is the confirmation.
  ok(FORM.includes("const AUTO_SAVE = (() =>"), "the auto-save mode is read once");
  ok(
    FORM.includes('localStorage.setItem("autoSaveInsurance", "1")') === false,
    "the form never sets the hand-off itself"
  );
  ok(
    BOARD.includes('localStorage.setItem("autoSaveInsurance", "1")'),
    "the dashboard sets it only for a completed walk-in"
  );
  ok(
    BOARD.includes("mode === \"walkin\" && context.completed === true"),
    "only a completed walk-in is auto-saved"
  );
  const auto = fnBody(FORM, "setupAutoSave");
  ok(auto.includes("portalPolicyFacts("), "the facts come from the portal record");
  ok(auto.includes("facts.durationOption"), "the duration is the portal's own");
  ok(auto.includes("facts.autoType"), "the vehicle type is the portal's own");
  ok(auto.includes("facts.startDate"), "the start day is the contract's");
  ok(auto.includes("requestSubmit()"), "the form submits itself");
  ok(auto.includes("revealAutoSaveForm(\"add.autoSaveTimeout\")"), "a missing PDF shows the form");
  ok(auto.includes("add.autoSaveNoFacts"), "unreadable facts show the form");
  const save = FORM.slice(FORM.indexOf("savedNow && AUTO_SAVE"));
  ok(save.includes('t("add.autoSaved")'), "the toast names the saved policy");
  ok(
    save.indexOf('LoadNewPage("renderer/WorkPage/WorkPage.html")') > 0,
    "the dashboard is the endpoint"
  );
});

check("an auto-save validation error brings the form back", () => {
  ok(FORM.includes("let autoSaveReveal = null;"), "there is one reveal hook");
  const set = fnBody(FORM, "setMessage");
  ok(set.includes("if (isError) revealAutoSaveForm();"), "every error reveals the form");
  const auto = fnBody(FORM, "setupAutoSave");
  ok(
    auto.includes('form.style.display = "none"'),
    "the form is hidden while the policy saves"
  );
  ok(
    auto.includes("form.style.display = \"\""),
    "the form is shown again when it is needed"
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
    MAIN.includes("for (const [filePath, download] of watch.downloads)") && MAIN.includes("registerVisitPdf(watch, download)"),
    "even a final pass considers only completed downloads of this visit"
  );
  ok(
    MAIN.includes('`Queueing "${filename}" for printing.`'),
    "every paper copy is logged"
  );
  ok(!MAIN.includes("function DesktopPdfSnapshot"), "no arbitrary Desktop files are collected");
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
    "BulinsSetPricing",
    "ScansListPending",
    "ScansRecover",
    "ScansTouchPending",
    "ScansDismissPending",
    "ScansDeferIssued",
    "OnScanCaptured",
    "OnScanFailed",
  ]) {
    ok(PRELOAD.includes(`${name}:`), `the bridge is missing ${name}`);
  }
  ok(VIEW_PRELOAD.includes("payment:"), "the portal page can report Cash / Card");
});

check("the main process answers the flow", () => {
  ok(MAIN.includes('ipcMain.handle("BulinsStart"'), "BulinsStart is handled");
  ok(MAIN.includes('ipcMain.handle("ScansListPending"'), "the scan queue is listable");
  ok(MAIN.includes('ipcMain.handle("ScansRecover"'), "issued scans can be recovered");
  ok(MAIN.includes('ipcMain.handle("ScansTouchPending"'), "a scan can be kept alive");
  ok(MAIN.includes('ipcMain.handle("ScansDismissPending"'), "a scan can be refused");
  ok(!MAIN.includes('ipcMain.handle("DeleteScanFile"'), "deletion is private to main");
  ok(MAIN.includes('ipcMain.on("BulinsSetPricing"'), "the walk-in tariff reaches the banner");
  ok(MAIN.includes('ipcMain.on("BulinsSetPayment"'), "the payment choice reaches the visit");
  ok(MAIN.includes("TrimPendingScans()"), "the queue is bounded");
  ok(MAIN.includes("PENDING_SCAN_TTL_MS"), "a stale scan expires");
});

check("a scan is shown beside the app, with its visit, and always opens a form", () => {
  ok(
    MAIN.includes("function OpenScanWindowForVisit("),
    "the scan window opens with its visit, not when the paper is read"
  );
  ok(
    MAIN.includes("void OpenScanWindowForVisit(context);"),
    "the portal's open shows the scan"
  );
  ok(
    MAIN.includes('ipcMain.handle("ScansShowWindow"'),
    "the in-app fallback form asks for it too"
  );
  ok(PRELOAD.includes("ScansShowWindow:"), "the bridge exposes it");
  ok(BOARD.includes("ScansShowWindow("), "the dashboard asks as it falls back to the form");
  const onScan = MAIN.slice(
    MAIN.indexOf("onScan: (scan) => {"),
    MAIN.indexOf("onError: (info)")
  );
  ok(
    onScan.length > 0 && !onScan.includes("OpenScanWindow("),
    "a merely read scan opens no window"
  );
  ok(MAIN.includes("ShowAttachmentWindow({"), "the broker attachment viewer is reused");
  ok(MAIN.includes("startupGraceMs: 2 * 60 * 1000"), "a just-made scan is not treated as old");
  ok(MAIN.includes("LogScan("), "the scan reason is logged");
  const error = MAIN.slice(MAIN.indexOf("onError: (info)"));
  ok(error.includes('send("ScanCaptured", ScanForDashboard(entry))'), "an unreadable scan still opens a form");
  ok(error.includes("unreadable: true"), "and is marked unreadable");
  const watcher = read("src/scans.js");
  ok(
    watcher.includes("unreadable: !pages.some"),
    "a page with no text still reaches the walk-in"
  );
});

check("a scanned photograph is straightened in memory before the OCR reads it", () => {
  ok(MAIN.includes("prepare: PrepareScanPicture"), "the watcher straightens each scan");
  ok(MAIN.includes("async function PrepareScanPicture(file)"), "from the file on disk");
  ok(
    MAIN.includes("analyzeScan(image)") && MAIN.includes("orientScan(image, plan)"),
    "with the scan orientation module"
  );
  ok(MAIN.includes("flipPlan(plan)"), "the two ways up are tried when the QR is not readable");
  ok(MAIN.includes("scanWordHits(text)"), "the OCR read picks the way up");
  ok(
    MAIN.includes("recognizeFile(file, { image })"),
    "the OCR engine reads the crop from memory"
  );
  const prepare = fnBody(MAIN, "PrepareScanPicture");
  ok(!prepare.includes("writeFile"), "the straightened picture is never written to disk");
  ok(!prepare.includes("fs."), "nothing touches the filesystem");
  ok(
    prepare.includes("toJPEG(92)") && prepare.includes("createFromBitmap("),
    "the crop is encoded with nativeImage"
  );
  const watcher = read("src/scans.js");
  ok(watcher.includes("this.prepare(file)"), "the watcher runs the straightening first");
  ok(
    watcher.includes("this.recognize(file, prepared || undefined)"),
    "the OCR then reads the prepared picture"
  );
  ok(
    watcher.includes("picture: prepared && prepared.base64 ? prepared.base64 : \"\""),
    "the straightened picture travels with the scan"
  );
  ok(watcher.includes("SCAN_OCR_INLINE: \"1\""), "the picture goes to the engine in memory");
  ok(watcher.includes("[Console]::In.ReadToEnd()"), "over the child's stdin");
  ok(MAIN.includes('import { panelCrops } from "./scanSplit.js"'), "the clean panel-cut module is wired");
  ok(prepare.includes("panelCrops(DecodeScanJpeg(bytes, fixed))"), "the upright crop is cut into its two clean panels");
  ok(
    MAIN.includes("toJPEG(92)") && MAIN.includes("PanelPicture("),
    "the panels get the JPEG-92 round trip the readers were tuned on"
  );
  ok(
    MAIN.includes("analyzeLeftPanel(") && MAIN.includes("analyzeRightPanel("),
    "the panels' printed grids are found on their pixels"
  );
  ok(
    MAIN.includes("readLeftPanel(") && MAIN.includes("readRightPanel("),
    "the panels are read into the form's own fields"
  );
  ok(
    prepare.includes("PanelScaledPicture(panels.left)") &&
      prepare.includes("PanelScaledPicture(panels.right)"),
    "each panel is read in one 5x greyscale pass"
  );
  ok(watcher.includes("prepared.pages"), "the panel reader's pages are used, not a second OCR call");
  ok(watcher.includes("prepared.panelRead"), "the panel read is handed to the scan record");
  ok(
    watcher.includes("images = null") && watcher.includes("sections = null"),
    "the OCR reads the panels as separate pages"
  );
  ok(watcher.includes("section: String(names[index])"), "each page carries its section");
  ok(
    watcher.includes("read as a single page"),
    "a picture with no spine stays a single page"
  );
  const scanWindow = fnBody(MAIN, "OpenScanWindow");
  ok(scanWindow.includes("picture = \"\""), "the window takes the straightened picture");
  ok(
    scanWindow.includes("if (straightened) {") && scanWindow.includes('mimeType = "image/jpeg"'),
    "and shows it instead of the sideways file"
  );
});

check("the saved-page banner prices and collects a walk-in", () => {
  ok(BULINS.includes("chargeSummary()"), "the controller prices the visit");
  ok(BULINS.includes("setPaymentType(value)"), "Cash / Card is kept on the visit");
  ok(BULINS.includes("rememberSeries("), "the blank series is remembered");
  ok(FIELDS.includes('id = "chargeBox"'), "the banner has a charge row");
  ok(FIELDS.includes('"payCash"'), "the banner has a cash button");
  ok(FIELDS.includes('"payCard"'), "the banner has a card button");
  ok(FIELDS.includes("applySeriesDefault"), "the remembered series is typed in");
  ok(BOARD.includes("loadWalkInPricing"), "the dashboard loads the branch tariff");
  ok(BOARD.includes("BulinsSetPricing"), "and hands it to the portal");
  ok(FORM.includes("BulinsPrefill.paymentType"), "the saved policy follows the choice");
  ok(FORM.includes("pricing:"), "the form's tariff travels back to the portal");
});

check("only a file inside the scans folder is ever deleted", () => {
  const body = MAIN.slice(MAIN.indexOf("async function DeleteScanFile"), MAIN.indexOf("const SCAN_LOG_MAX_BYTES"));
  ok(body.includes("scanSignature(stat) !== signature"), "a replacement is never removed");
  ok(body.includes("path.relative(root, target)"), "the path is compared with the scans folder");
  ok(body.includes('relative.startsWith("..")'), "a path outside the folder is refused");
  ok(body.includes("SCAN_EXTENSIONS"), "only a scan file is deleted");
});

check("the portal controller hands over its own result page", () => {
  ok(BULINS.includes("start(context) {"), "the start entry point exists");
  ok(
    BULINS.includes("context.record = this.visitRecord();"),
    "the whole visit's record travels back"
  );
  ok(
    BULINS.includes("mergeVisitRecords("),
    "the vehicle step and the contract step are folded together"
  );
  ok(BULINS.includes("hasFillValues()"), "the fill comes from the values the flow holds");
  ok(!BULINS.includes("claimFill"), "there is no per-page fill ledger");
  ok(!BULINS.includes("      snapshot,"), "the raw page is not kept");
  ok(BULINS.includes("const saved = {"), "the saved file has an explicit shape");
});

check("the portal downloads are tracked and only two PDFs complete the visit", () => {
  const ctor = BULINS.slice(BULINS.indexOf("export class BulinsController"));
  ok(ctor.includes('wc.session.on("will-download"'), "Chromium downloads are watched");
  ok(ctor.includes("item.setSavePath(target)"), "a PDF is written to the Desktop");
  ok(ctor.includes("this.downloadTarget(filename)"), "the Desktop path is chosen in one place");
  ok(ctor.includes("isPolicyPdfName(filename)"), "the policy is told from the invoice");
  ok(ctor.includes("item.cancel()"), "a duplicate click is cancelled");
  ok(ctor.includes("this.retriedUrls"), "a failed download is retried once");
  ok(ctor.includes("this.publishDownloads()"), "the button follows the live count");
  ok(ctor.includes('wc.send("BulinsDownloadState", summary)'), "the view gets the count");
  const complete = BULINS.slice(BULINS.indexOf("  complete() {"));
  ok(complete.includes("summary.count < 2"), "one PDF is not enough to finish");
  ok(complete.includes('this.close("completed")'), "the visit closes as completed");
  ok(!BULINS.slice(BULINS.indexOf("  close(reason) {")).includes("completed: true"), "no second completion is invented");
  const saved = BULINS.slice(BULINS.indexOf("  handleSavedPage(url) {"));
  ok(saved.includes("isPortalSavedUrl(url)"), "the portal's saved page is recognised");
  ok(saved.includes("onSavedPage("), "main starts the print watch from there");
  ok(saved.includes("this.issued = true"), "the visit remembers it");
  const download = BULINS.slice(BULINS.indexOf("  download(url) {"));
  ok(download.includes("downloadURL(target)"), "a link is downloaded, never navigated");
  ok(download.includes("this.requestedUrls"), "the same link is asked for once");
  // The close context carries the visit's end state.
  const close = BULINS.slice(BULINS.indexOf("  close(reason) {"));
  ok(close.includes("context.completed = this.completed;"), "the completion travels");
  ok(close.includes("context.nonTurk = this.nonTurk;"), "the non-Turk tick travels");
  ok(close.includes("context.issued = this.issued;"), "the issued flag travels");
});

check("the office's non-Turk tick lives on the portal's client page", () => {
  ok(FIELDS.includes('id = "__insurance_nonturk__"'), "a real checkbox is injected");
  ok(
    FIELDS.includes('[name="border.Country.ID"]') &&
      FIELDS.includes('"border_Country_ID"'),
    "it is placed by the country field"
  );
  ok(
    FIELDS.indexOf("border.Country.ID") <
      FIELDS.indexOf('document.getElementById("border_ClientAddress")'),
    "the country field is tried before the old address fallback"
  );
  ok(
    FIELDS.includes("aboveCountry ? row : row.nextSibling"),
    "the tick is inserted above the country row"
  );
  ok(FIELDS.includes("box.checked = nonTurkValue"), "the visit's value is restored");
  ok(FIELDS.includes("window.bulinsBridge.nonTurk"), "its value goes over the bridge");
  ok(FIELDS.includes("portal.nonTurk") === false, "nothing is named 'portal'");
  ok(VIEW_PRELOAD.includes('"BulinsSetNonTurk"'), "the bridge sends it");
  ok(MAIN.includes('ipcMain.on("BulinsSetNonTurk"'), "main receives it");
  ok(
    BULINS.includes("setNonTurk(value)") && BULINS.includes("this.nonTurk = value === true"),
    "the controller keeps it for the visit"
  );
  ok(
    FORM.includes("BulinsPrefill.nonTurk === true") &&
      FORM.includes("NonTurkInput.checked = true"),
    "the form applies it before pricing"
  );
});

check("printing starts while the walk-in is still on the portal", () => {
  ok(
    MAIN.includes("function StartWalkInFlowPrintWatch"),
    "main starts a flow watch from the saved page"
  );
  ok(
    MAIN.includes('mode: "walkin",\n    sinceMs: info.issuedAt'),
    "the watch starts on the saved page"
  );
  ok(MAIN.includes("flow: true"), "it is marked as the visit's own watch");
  ok(MAIN.includes("attached: false"), "no form is listening yet");
  ok(
    MAIN.includes("current && current.flow === true && mode === \"walkin\""),
    "the form attaches to the flow watch instead of starting a second one"
  );
  ok(
    MAIN.includes("const fields = { ...(current.fields || {}) };"),
    "the values read while on the site are handed to the form"
  );
  ok(
    MAIN.includes("if (watch.attached === false) return;"),
    "no DesktopPdfFields is sent while the dashboard is under the view"
  );
  ok(
    MAIN.includes("watch.printedCount >= 2 &&") &&
      MAIN.includes("watch.flow !== true"),
    "a flow watch is kept for the form that follows"
  );
  ok(
    MAIN.includes("QueueWalkInPrint(watch, {") &&
      MAIN.includes("for (const job of desktopPdfPrintOrder(jobs))"),
    "a walk-in prints both PDFs, policy first"
  );
  ok(
    MAIN.includes("desktopPdfShouldPrint(entry.name)"),
    "an email or broker-request policy still prints only the invoice"
  );
  ok(
    MAIN.includes("DesktopPdfWatch.flow = true"),
    "the open form's own watch is lent to the visit"
  );
  const scan = MAIN.slice(MAIN.indexOf("async function ScanDesktopPdfsOnce"));
  ok(scan.includes("bulins.visitId === watch.visitId"), "the watcher reports only its own flow files");
  ok(scan.includes("bulins.noteDesktopFile(entry.name, isPolicyPdf)"), "both signals feed the button");
});

check("the completion button is explicit and gated on both PDFs", () => {
  ok(FIELDS.includes('id = "completeButton"'), "the banner has a button");
  ok(FIELDS.includes("completeButton.disabled = count < 2"), "it is disabled below 2/2");
  ok(
    FIELDS.includes("window.bulinsBridge.complete(paymentChoice)"),
    "the click is what ends the visit, with the payment choice"
  );
  ok(FIELDS.includes('id = "completeHint"'), "the count is shown");
  ok(
    FIELDS.includes("downloadState.policy = Boolean(state && state.policy)"),
    "live state updates the button"
  );
  ok(VIEW_PRELOAD.includes('"BulinsComplete"'), "the bridge asks main to complete");
  ok(MAIN.includes('ipcMain.handle("BulinsComplete"'), "main answers it");
  ok(!MAIN.includes("autoClose"), "nothing closes the visit on its own");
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
    fill.includes('pair.key !== "Alarm"') && fill.includes('pair.key !== "Coupe"'),
    "a field that already holds a real value is never overwritten (the alarm/Kupe defaults are the exceptions)"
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


check("the folded info panel is replaced by compact controls on a scan", () => {
  ok(
    FIELDS.includes('mode: typeof source.mode === "string"'),
    "the flow's mode travels to the overlay"
  );
  ok(
    FIELDS.includes("Boolean(source.scanFile) ||"),
    "the scan origin travels to the overlay too"
  );
  ok(
    FIELDS.includes('(PAYLOAD.mode === "walkin" || PAYLOAD.mode === "")'),
    "only a walk-in draws the panel: an email/request has its own window"
  );
  ok(
    FIELDS.includes("var panelShown = false;") && FIELDS.includes('action("fillAgain"'),
    "a scan shows controls, not a panel of OCR text"
  );
  ok(FIELDS.includes("__insuranceRunFill"), "Fill again is exposed to the window");
  ok(FIELDS.includes("__insuranceClearFilled"), "Clear filled is exposed too");
  ok(FIELDS.includes("__insurancePanelState"), "the rows and tick are exposed too");
  ok(BULINS.includes("usesInfoWindow()"), "the controller knows who has the window");
  ok(BULINS.includes("publishPanelState()"), "it pushes the marks after every fill");
  ok(BULINS.includes("overlayAction(kind)"), "the window's buttons reach the page");
  ok(FIELDS.includes("applyDeclaration"), "the declaration is handled");
  ok(FIELDS.includes("applyGgoBonus"), "the ГГО Бонус box is ticked");
  ok(FIELDS.includes("applyValueDefault"), "the usual vehicle answers are defaulted");
  ok(FIELDS.includes("DEFAULT_DOORS"), "the doors default is declared");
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

check("what the worker types into the portal survives the pages and the form", () => {
  // The injected script reports the worker's own edits only, types them back
  // into empty controls and keeps a cleared field empty.
  ok(
    FIELDS.includes("event.isTrusted !== true"),
    "our own fill is never mistaken for the worker's typing"
  );
  ok(
    FIELDS.includes("remembered: Array.isArray(remembered)"),
    "the remembered values travel in the payload"
  );
  ok(FIELDS.includes("applyRemembered"), "the page types them back in");
  ok(
    FIELDS.includes('data-insurance-worker-cleared'),
    "a field the worker cleared stays empty"
  );
  ok(
    FIELDS.includes("flushRemembered()"),
    "the last keystroke is reported before the page goes"
  );

  ok(
    VIEW_PRELOAD.includes('ipcRenderer.send("BulinsRememberInputs"'),
    "the portal page has a bridge for its values"
  );
  ok(
    MAIN.includes('"BulinsRememberInputs"'),
    "and the main process receives them"
  );
  ok(BULINS.includes("rememberInputs(list)"), "the controller keeps them");
  ok(BULINS.includes("this.rememberedInputs = new Map()"), "in memory only");
  ok(
    BULINS.includes("const resumed = this.context.resume === true;"),
    "a resumed visit keeps them"
  );
  ok(
    BULINS.includes("this.rememberedInputs.clear();"),
    "a new or issued visit starts clean"
  );
  ok(
    BULINS.includes("remembered: this.rememberedList()"),
    "the next page receives them"
  );

  const switchContext = fnBody(FORM, "bulinsSwitchContext");
  ok(
    switchContext.includes("resume: true"),
    "the form's switch back to the portal continues the same visit"
  );
  ok(
    switchContext.includes('mode === "request" ? [] : ["PolicyNumber", "BlancNumber"]'),
    "a new walk-in/email policy does not refill the old numbers from memory"
  );
  const certificate = fnBody(FORM, "setupCertificateMode");
  ok(
    certificate.includes("resume: true"),
    "the certificate step continues it too"
  );
  ok(
    certificate.includes('suppressRemembered: ["PolicyNumber", "BlancNumber"]'),
    "and never types the earlier policy's numbers into its portal"
  );
  ok(
    BULINS.includes("delete this.context.suppressRemembered;"),
    "the instruction is consumed by the controller"
  );

  ok(BULINS.includes("async closeWithScrape(reason)"), "closing reads the page once more");
  ok(
    MAIN.includes('ipcMain.handle("BulinsClose", () => bulins.closeWithScrape())'),
    "the dashboard's close reads it"
  );
  ok(
    MAIN.includes("void bulins.closeWithScrape();"),
    "and so does the injected back button"
  );
  ok(
    BULINS.includes('OVERLAY_SCRIPT.replace("__PAYLOAD__", () => JSON.stringify(payload))'),
    "typed text with $ patterns cannot break the payload"
  );
});

check("the encrypted 12-hour login is wired end to end", () => {
  ok(VIEW_PRELOAD.includes('ipcRenderer.send("BulinsCredentials"'), "the page reports a manual login");
  ok(VIEW_PRELOAD.includes('ipcRenderer.send("BulinsAutoLoginStarted"'), "the automatic attempt is reported");
  ok(MAIN.includes('"BulinsCredentials"'), "main receives the pair");
  ok(MAIN.includes('"BulinsAutoLoginStarted"'), "main receives the attempt");
  ok(BULINS.includes("BulinsCredentialStore"), "the encrypted store is used");
  ok(BULINS.includes("captureCredentials(payload)"), "the manual pair is captured");
  ok(BULINS.includes("persistPendingCredentials()"), "it is stored only after a logged-in page");
  ok(BULINS.includes("clearCredentials("), "it can be cleared");
  ok(BULINS.includes("expireCredentials("), "the window end removes the login");
  ok(BULINS.includes("credentialStore.expire()"), "only a non-secret expiry marker remains");
  ok(BULINS.includes("removeAuthCookies()"), "the expired auth cookies are removed");
  ok(BULINS.includes("+ BULINS_SESSION_MS"), "the 12-hour window starts at the first login");
  ok(BULINS.includes("keepLoginCookies()"), "the auth cookie is kept for the window");
  ok(
    BULINS.includes('partition: "persist:bulins"'),
    "the portal keeps its own persistent session"
  );
  ok(FIELDS.includes("applyAutoLogin"), "the login page can auto-login");
  ok(FIELDS.includes("data-insurance-autologin"), "an auto-filled pair is marked, not captured again");
  ok(FIELDS.includes("autoLoginFailed"), "a failed attempt clears the fields");
  ok(FIELDS.includes("data-insurance-remember"), "the portal's own remember-me is ticked");
  ok(!BULINS.includes("console.log(pair.password"), "no password is logged");
  ok(!BULINS.includes("record.password"), "no password is put in a visit record");
});

check("the stored login belongs to one desktop account", () => {
  ok(BULINS.includes("BulinsOwnerStore"), "the account owner store is used");
  ok(BULINS.includes("bulins-owner.json"), "it remembers the account on disk");
  ok(BULINS.includes("bindClientUser("), "an account switch binds the login");
  ok(
    BULINS.includes("credentialStore.exists()"),
    "a login written before owners existed is not inherited"
  );
  ok(
    MAIN.includes('"BulinsSetClientUser"'),
    "main receives the signed-in account"
  );
  ok(
    PRELOAD.includes("BulinsSetClientUser"),
    "the login page's bridge can report it"
  );
  ok(
    LOGIN.includes("BulinsSetClientUser"),
    "a successful app login reports the account before the work page opens"
  );
});

check("the name/address history is local and suggested on the portal", () => {
  ok(VIEW_PRELOAD.includes('ipcRenderer.send("BulinsSuggestValue"'), "the page reports a completed name/address");
  ok(MAIN.includes('"BulinsSuggestValue"'), "main receives it");
  ok(BULINS.includes("suggestionsFile"), "a local history file");
  ok(BULINS.includes("suggestValue(payload)"), "values are added to it");
  ok(BULINS.includes("suggestionsPayload()"), "it travels to every page");
  ok(BULINS.includes("rememberRecordSuggestions("), "a saved policy also feeds it");
  ok(FIELDS.includes("applySuggestionPickers"), "the page draws the suggestions");
  ok(FIELDS.includes("suggestionKindOf"), "only client names/addresses are used");
  ok(FIELDS.includes("isLoginField"), "login fields are excluded");
});

check("the portal's .NET error is logged with its page", () => {
  ok(BULINS.includes("bulins-errors.log"), "the log file");
  ok(BULINS.includes("notePortalError("), "the error is recorded");
  ok(BULINS.includes('wc.on("console-message"'), "console errors are watched");
  ok(VIEW_PRELOAD.includes('ipcRenderer.send("BulinsPageError"'), "the page reports its own error text");
  ok(MAIN.includes('"BulinsPageError"'), "main receives it");
  ok(FIELDS.includes("PAGE_ERROR_PATTERN"), "the page recognises the .NET message");
  ok(FIELDS.includes("checkPageError"), "the page checks before filling");
  ok(FIELDS.includes("reportPageError"), "it reports to main");
  ok(FIELDS.includes("options && options.blur === true"), "a synthetic blur is opt-in only");
});

check("a resume returns to the same portal page, not the start page", () => {
  ok(FORM.includes("const BulinsVisitId"), "the form names its visit");
  ok(FORM.includes("visitId: BulinsVisitId"), "the visit id travels with the portal context");
  ok(BULINS.includes("const sameVisit = Boolean("), "the controller recognises the same visit");
  ok(BULINS.includes("this.lastPageUrl"), "it remembers the last page");
  ok(BULINS.includes("const targetUrl ="), "it chooses the page to load");
  ok(BULINS.includes("? this.lastPageUrl"), "a same visit reopens that page");
});

check("the email info window is a remembered read-only window", () => {
  const html = read("renderer/AddInsurance/AddInsurance.html");
  ok(html.includes('id="EmailInfoButton"'), "the form has an Email button");
  ok(PRELOAD.includes('ipcRenderer.invoke("ShowEmailInfoWindow"'), "the bridge exposes it");
  ok(MAIN.includes('ipcMain.handle("ShowEmailInfoWindow"'), "main answers it");
  ok(MAIN.includes("email-info-window.json"), "its bounds are remembered");
  ok(MAIN.includes("getNormalBounds()"), "the restored rect ignores maximization");
  ok(MAIN.includes("screen.getAllDisplays()"), "a rect from a removed monitor is dropped");
  ok(MAIN.includes("showInactive()"), "it never takes the keyboard from the portal");
  ok(MAIN.includes("CloseEmailInfoWindow();"), "leaving the form closes it");
  ok(MAIN.includes('win.on("closed", () => CloseEmailInfoWindow())'), "the main window closes it too");
  const menu = fnBody(MAIN, "ShowEmailInfoContextMenu");
  ok(menu.includes('role: "copy"'), "the menu copies the selected text");
  ok(!menu.includes("selectAll"), "there is no whole-area select");
  ok(!menu.includes("copyTitle"), "there is no title copy");
  ok(!menu.includes("copyBody"), "there is no body copy");
  ok(FORM.includes("function emailInfoPayload"), "the form builds the email title/description");
  ok(FORM.includes("function showEmailInfoWindow"), "it opens the window");
  ok(FORM.includes("function setupEmailInfoButton"), "the header button is wired");
  ok(COMMON.includes('"add.emailInfo"'), "the button is translated");
  const side = fnBody(FORM, "renderEmailSide");
  ok(
    !side.includes("showEmailInfoWindow()"),
    "the form never pops the email window up before the portal opens"
  );
  const open = fnBody(MAIN, "OpenFlowInfoWindow");
  ok(
    open.includes("if (!result || result.ok !== true) return;"),
    "main opens it only when the Bulins site really opened"
  );
});

check("an email or a request shows its info in the flow-info window, not on the page", () => {
  ok(MAIN.includes("function OpenFlowInfoWindow("), "main opens the window per visit");
  ok(
    MAIN.includes('mode !== "email" && mode !== "request"'),
    "a walk-in gets no window"
  );
  ok(
    MAIN.includes("rows: Array.isArray(source.hint) ? source.hint : []"),
    "the portal rows travel with the visit"
  );
  ok(
    MAIN.includes('ipcMain.handle("BulinsInfoAction"'),
    "the window's two buttons are answered"
  );
  ok(
    MAIN.includes("event.sender.id !== emailInfoWindow.webContents.id"),
    "only that window may ask"
  );
  ok(MAIN.includes("bulins.overlayAction("), "and the action reaches the page");
  ok(
    MAIN.includes('w.webContents.send("BulinsInfoState", state)'),
    "the ✓/• marks and tick are pushed live"
  );
  ok(MAIN.includes("onOverlayState:"), "the controller publishes them");
  ok(MAIN.includes("InfoWindowPreloadPath"), "the window has its own bridge");
  ok(MAIN.includes("CloseEmailInfoWindow();"), "and it is closed with the visit");

  const preload = read("renderer/infoWindowPreload.js");
  ok(preload.includes('"BulinsInfoAction"'), "run/clear go through the bridge");
  ok(preload.includes('"BulinsInfoState"'), "the state comes back the same way");

  const html = read("src/emailInfoHtml.js");
  ok(html.includes("InfoFillAgain"), "the window draws Fill again");
  ok(html.includes("InfoClear"), "and Clear filled");
  ok(html.includes("InfoNonTurkValue"), "and the non-Turk tick");
  ok(html.includes("info-row"), "and the values rows");

  ok(FORM.includes("brokerName:"), "the request's broker travels with the context");
  ok(
    FORM.includes("requestMessageText(PendingRequest.body)"),
    "and so does the broker's message"
  );
  ok(COMMON.includes('"bulinsScan.valuesTitle"'), "the rows heading is translated");
});

check("every Bulins error is caught, shown on the portal page and listed on the form", () => {
  // The controller keeps the visit's errors, logs them, broadcasts them and
  // redraws the portal page's error box.
  for (const method of [
    "errorList()",
    "rememberError(",
    "writeErrorLog(",
    "publishErrors()",
    "noteError(",
    "noteReportedError(",
    "dismissError(",
  ]) {
    ok(BULINS.includes(method), `the controller has ${method}`);
  }
  ok(BULINS.includes('wc.send("BulinsErrors", list)'), "the view is sent the list");
  ok(BULINS.includes("errors: this.errorList()"), "the overlay payload carries the errors");
  ok(BULINS.includes("context.errors = this.errorList()"), "the close hand-off carries them");
  ok(BULINS.includes("this.onErrors(list)"), "the app pages get the same list");
  ok(MAIN.includes("onErrors: (list) => BroadcastToWindows(\"BulinsErrors\", list)"), "main broadcasts it");
  ok(MAIN.includes('ipcMain.on("BulinsReportError"'), "an error the page caught reaches main");
  ok(MAIN.includes('ipcMain.on("BulinsDismissError"'), "a dismissal reaches main");
  ok(VIEW_PRELOAD.includes('ipcRenderer.send("BulinsReportError"'), "the page's bridge reports errors");
  ok(VIEW_PRELOAD.includes('ipcRenderer.send("BulinsDismissError"'), "and dismissals");
  ok(PRELOAD.includes("OnBulinsErrors"), "the form listens for the list");

  // The sources that used to be console-only now feed noteError.
  for (const kind of ['"portal-error"', '"page-load"', '"view-crash"', '"download"', '"scrape"', '"overlay"', '"login"', '"complete"']) {
    ok(BULINS.includes(kind), `the ${kind} error is recorded`);
  }
  ok(FIELDS.includes('id = "errorBox"'), "the overlay draws an error box");
  ok(FIELDS.includes("renderErrors"), "the box is rendered from the payload");
  ok(FIELDS.includes("window.bulinsBridge.dismissError"), "Dismiss reaches the app");
  ok(FIELDS.includes("reportBulinsError"), "the page can report its own errors");

  // The form: the list, the panel, the "save anyway" question, the auto-save
  // guard, and the missing policy number message.
  ok(FORM.includes("function setupBulinsErrorWatch()"), "the form watches the list");
  ok(FORM.includes("OnBulinsErrors"), "it subscribes to the main process");
  ok(FORM.includes("function renderBulinsErrorPanel()"), "it draws the panel");
  ok(FORM.includes('id: "BulinsErrorPanel"'), "above the Save button");
  ok(FORM.includes("function unresolvedBulinsErrors()"), "and knows what is unresolved");
  const submit = FORM.slice(FORM.indexOf('InsuranceForm.addEventListener("submit"'));
  ok(submit.includes("unresolvedBulinsErrors()"), "saving checks the unresolved errors");
  ok(submit.includes("appConfirm("), "and asks before saving with one");
  ok(submit.includes('t("bulins.errorConfirm")'), "with the confirmation wording");
  ok(submit.includes('confirmLabel: t("bulins.errorSaveAnyway")'), "and a clear 'save anyway'");
  const auto = FORM.slice(FORM.indexOf("function setupAutoSave()"));
  ok(auto.includes("unresolvedBulinsErrors()"), "the auto-save stops with an unresolved error");
  ok(auto.includes('reportBulinsError(\n            "policy-number"'), "a saved policy without a number is named");
  ok(FORM.includes("function reportMissingPolicyNumberIfIssued("), "the missing policy number is caught");
  ok(COMMON.includes('"bulins.noPolicyNumber"'), "and its message exists");
  ok(BOARD.includes("errors: Array.isArray(context.errors) ? context.errors : []"), "the dashboard hands the errors to the form");
  ok(
    BOARD.includes("throw new Error(t(\"add.policyNumberRequired\"))"),
    "the edit dialog refuses to blank a border policy's number"
  );
  const html = read("renderer/AddInsurance/AddInsurance.css");
  ok(html.includes(".bulins-errors"), "the form's error card is styled");
  for (const key of ["bulins.errorsTitle", "bulins.errorHint", "bulins.errorConfirm", "bulins.errorSaveAnyway"]) {
    const hits = COMMON.split(`"${key}"`).length - 1;
    ok(hits >= 2, `${key} must exist in English and Bulgarian`);
  }
});

console.log(`\nbulinsWiring: ${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);


