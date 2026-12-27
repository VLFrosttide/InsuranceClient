"use strict";

// Node test for the admin "skip printing" setting: the per-computer switch in
// the Settings tab (admins only) that makes the app skip the printing steps it
// normally does by itself.
//
// Covered:
//
//   * src/adminSettings.js - the settings file (normalizing, loading, saving);
//   * src/main.js - the IPC surface (AdminSettingsGet /
//     AdminSettingsSetSkipPrinting, gated to the admin session), the settings
//     file is loaded on app ready, and the two prints main does on its own obey
//     the switch: PrintAutonomousScan (the kiosk's scan) and the Desktop PDF
//     print queue (the policy / invoice PDFs);
//   * renderer/preload.js - the bridge;
//   * renderer/common.js - the localStorage mirror (isSkipPrintingEnabled /
//     setSkipPrintingEnabled) and both languages' strings;
//   * renderer/WorkPage/WorkPage.js - the admin-only Settings card, the switch
//     reaching main, and the mirror being synced on every dashboard load;
//   * renderer/AddInsurance/AddInsurance.js - the certificate step no longer
//     requires its print: the blue button accepts the file and opens Bulins;
//   * renderer/Autonomous/Autonomous.js - the kiosk's Done screen no longer
//     promises paper;
//   * src/bulinsFields.js - the kiosk's picker / calendar sheets are anchored to
//     the wizard shell (not to the portal page's viewport), so they can no
//     longer render below the visible screen with their bottom cut off.
//
// Run with:  node test/client/skipPrinting.test.cjs   (or: npm test)

const fs = require("fs");
const os = require("os");
const path = require("path");
const { pathToFileURL } = require("url");

const ROOT = path.join(__dirname, "..", "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const MAIN = read("src/main.js");
const PRELOAD = read("renderer/preload.js");
const COMMON = read("renderer/common.js");
const BOARD = read("renderer/WorkPage/WorkPage.js");
const FORM = read("renderer/AddInsurance/AddInsurance.js");
const KIOSK_JS = read("renderer/Autonomous/Autonomous.js");
const FIELDS = read("src/bulinsFields.js");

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

// A top-level function's source: from its declaration to the closing brace the
// next declaration starts at column 0 with.
function fnBody(src, name) {
  const start = src.indexOf(`function ${name}(`);
  if (start < 0) throw new Error(`function ${name} not found`);
  const rest = src.slice(start);
  const end = rest.indexOf("\n}");
  if (end < 0) throw new Error(`end of ${name} not found`);
  return rest.slice(0, end + 2);
}

(async () => {
  const settingsModule = await import(
    pathToFileURL(path.join(ROOT, "src", "adminSettings.js")).href
  );

  // -------------------------------------------------------------------------
  // The settings file
  // -------------------------------------------------------------------------
  console.log("\nThe settings file (src/adminSettings.js)");

  await check("the file is named admin-settings.json in the profile folder", () => {
    eq(settingsModule.ADMIN_SETTINGS_FILE, "admin-settings.json");
    const file = settingsModule.adminSettingsPath("C:\\profile");
    ok(file.endsWith("admin-settings.json"), "the file name");
    ok(file.startsWith("C:\\profile"), "inside the profile folder");
  });

  await check("the settings normalize to a strict boolean", () => {
    eq(settingsModule.normalizeAdminSettings(null), {
      skipPrinting: false,
      printer: "",
      scanner: "",
    });
    eq(settingsModule.normalizeAdminSettings({ skipPrinting: "yes" }), {
      skipPrinting: false,
      printer: "",
      scanner: "",
    });
    eq(settingsModule.normalizeAdminSettings({ skipPrinting: true }), {
      skipPrinting: true,
      printer: "",
      scanner: "",
    });
    eq(settingsModule.normalizeAdminSettings({ other: 1 }), {
      skipPrinting: false,
      printer: "",
      scanner: "",
    });
  });

  await check("a missing or broken file is simply off", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "insurance-admin-settings-"));
    const empty = { skipPrinting: false, printer: "", scanner: "" };
    try {
      const file = settingsModule.adminSettingsPath(dir);
      eq(settingsModule.loadAdminSettings(file), empty, "missing");
      fs.writeFileSync(file, "{ not json", "utf8");
      eq(settingsModule.loadAdminSettings(file), empty, "broken");
      eq(settingsModule.loadAdminSettings(""), empty, "no path");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  await check("the switch is written and read back", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "insurance-admin-settings-"));
    try {
      const file = settingsModule.adminSettingsPath(dir);
      const saved = settingsModule.saveAdminSettings(file, { skipPrinting: true });
      eq(saved, { skipPrinting: true, printer: "", scanner: "" }, "the saved copy is normalized");
      eq(
        settingsModule.loadAdminSettings(file),
        { skipPrinting: true, printer: "", scanner: "" },
        "read back on"
      );
      settingsModule.saveAdminSettings(file, { skipPrinting: false });
      eq(
        settingsModule.loadAdminSettings(file),
        { skipPrinting: false, printer: "", scanner: "" },
        "read back off"
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  // -------------------------------------------------------------------------
  // main.js
  // -------------------------------------------------------------------------
  console.log("\nmain.js");

  await check("main owns the setting: the file, the snapshot and the switch", () => {
    ok(MAIN.includes('from "./adminSettings.js"'), "the helpers are imported");
    ok(MAIN.includes("loadAdminSettings(AdminSettingsFile())"), "the settings file is loaded");
    ok(MAIN.includes("saveAdminSettings(AdminSettingsFile(), adminSettings)"), "and saved");
    ok(MAIN.includes("const SkipPrintingEnabled = () => adminSettings.skipPrinting === true;"), "one reader");
    ok(/app\.whenReady\(\)[\s\S]*SetupAdminSettings\(\);/.test(MAIN), "the setup runs on app ready");
  });

  await check("main answers the setting, only for the app window and only an admin turns it on", () => {
    ok(MAIN.includes('ipcMain.handle("AdminSettingsGet"'), "the getter is answered");
    const at = MAIN.indexOf('ipcMain.handle("AdminSettingsSetSkipPrinting"');
    ok(at >= 0, "the setter is answered");
    const handler = MAIN.slice(at, at + 1400);
    ok(handler.includes("event.sender !== win.webContents"), "only the dashboard may change it");
    ok(
      handler.includes("if (enabled === true && !autonomousAdmin)"),
      "a non-admin session cannot turn it on"
    );
    ok(handler.includes("PersistAdminSettings();"), "the choice is written to the file");
    ok(handler.includes('BroadcastToWindows("AdminSettingsChanged"'), "every page is told");
    ok(handler.includes("adminSettings.skipPrinting = enabled === true;"), "the switch is stored");
  });

  await check("the kiosk's scan print is skipped when the switch is on", () => {
    const print = fnBody(MAIN, "PrintAutonomousScan");
    ok(print.includes("if (SkipPrintingEnabled())"), "the switch is checked");
    ok(
      print.indexOf("if (SkipPrintingEnabled())") <
        print.indexOf("printImageDataUrl(`data:${mimeType};base64,${picture}`)"),
      "before the picture is printed"
    );
    const skip = print.slice(0, print.indexOf("let picture = entry.picture"));
    ok(skip.includes("entry.scanPrinted = true"), "one decision per scan");
    ok(skip.includes("skipped"), "the skip is logged");
    ok(
      print.includes("scanned copy skipped (skip printing is on)."),
      "with words a support read can act on"
    );
  });

  await check("the Desktop PDFs are still cleaned up but not printed", () => {
    const queue = fnBody(MAIN, "drainDesktopPrintQueue");
    ok(queue.includes("if (SkipPrintingEnabled())"), "the switch is checked");
    ok(queue.includes("result = { ok: true, skipped: true };"), "the job settles as printed");
    ok(
      queue.indexOf("if (SkipPrintingEnabled())") <
        queue.indexOf("result = await PrintDocument(job.base64, job.filename)"),
      "no print window is opened"
    );
    ok(queue.includes("result.unconfirmed !== true"), "the delete still hangs on a confirmed job");
    ok(queue.includes("if (printed) {"), "so a skipped print deletes its Desktop copy");
    ok(queue.includes("KeepUnprintedPdf(job.filePath, job.signature)"), "a real failure still keeps it");
    ok(queue.includes("job.onSettled(result);"), "the walk-in watcher still counts it");
  });

  // -------------------------------------------------------------------------
  // preload / common
  // -------------------------------------------------------------------------
  console.log("\npreload.js and common.js");

  await check("the preload exposes the admin-settings bridge", () => {
    for (const method of [
      "AdminSettingsGet",
      "AdminSettingsSetSkipPrinting",
      "OnAdminSettings",
    ]) {
      ok(PRELOAD.includes(`${method}:`), `${method} is exposed`);
    }
    ok(
      PRELOAD.includes('ipcRenderer.invoke("AdminSettingsGet")') &&
        PRELOAD.includes('ipcRenderer.invoke("AdminSettingsSetSkipPrinting", enabled === true)') &&
        PRELOAD.includes('ipcRenderer.on("AdminSettingsChanged", listener)'),
      "the channels match main"
    );
  });

  await check("common.js keeps the localStorage mirror", () => {
    ok(COMMON.includes('const SKIP_PRINTING_KEY = "skipPrinting";'), "the key");
    const readFn = COMMON.slice(
      COMMON.indexOf("function isSkipPrintingEnabled()"),
      COMMON.indexOf("function setSkipPrintingEnabled(")
    );
    ok(readFn.includes('localStorage.getItem(SKIP_PRINTING_KEY) === "1"'), "off unless stored on");
    const writeFn = COMMON.slice(
      COMMON.indexOf("function setSkipPrintingEnabled("),
      COMMON.indexOf("function getPricingCache()")
    );
    ok(writeFn.includes('localStorage.setItem(SKIP_PRINTING_KEY, "1")'), "turning it on");
    ok(writeFn.includes("localStorage.removeItem(SKIP_PRINTING_KEY)"), "turning it off");
  });

  await check("the strings exist in both languages", () => {
    for (const key of [
      "settings.skipPrinting",
      "settings.skipPrintingHint",
      "skipPrinting.toggle",
      "skipPrinting.toggleHint",
      "skipPrinting.on",
      "skipPrinting.off",
      "skipPrinting.savedOn",
      "skipPrinting.savedOff",
      "pickCert.skipPrintHint",
    ]) {
      const hits = COMMON.split(`"${key}"`).length - 1;
      ok(hits >= 2, `${key} is in both dictionaries (${hits})`);
    }
  });

  // -------------------------------------------------------------------------
  // The Settings tab
  // -------------------------------------------------------------------------
  console.log("\nThe Settings tab (WorkPage.js)");

  await check("the card is shown to admins only", () => {
    const view = BOARD.slice(
      BOARD.indexOf("function settingsView()"),
      BOARD.indexOf("function autonomousSettingsCard()")
    );
    ok(view.includes('if (userRole === "1") cards.push(skipPrintingSettingsCard());'), "admin-only");
    ok(view.includes('if (userRole === "1") cards.push(autonomousSettingsCard());'), "next to the kiosk card");
  });

  await check("the switch stores the choice and reaches main", () => {
    const card = fnBody(BOARD, "skipPrintingSettingsCard");
    ok(card.includes("checkboxToggle("), "a switch");
    ok(card.includes('t("settings.skipPrinting")'), "titled");
    ok(card.includes("setSkipPrintingEnabled(on)"), "the mirror follows at once");
    ok(card.includes("window.bridge.AdminSettingsSetSkipPrinting(on)"), "main is told");
    ok(card.includes("result.ok === false"), "a refusal is shown, not swallowed");
    ok(card.includes('t("settings.skipPrintingHint")'), "the hint explains what is skipped");
  });

  await check("the mirror is synced on every dashboard load", () => {
    ok(/syncAutonomousMode\(\);\s+syncSkipPrinting\(\);/.test(BOARD), "on init");
    const sync = fnBody(BOARD, "syncSkipPrinting");
    ok(sync.includes("window.bridge.AdminSettingsGet()"), "main's answer is read");
    ok(sync.includes("setSkipPrintingEnabled(state.skipPrinting === true)"), "and mirrored");
    ok(sync.includes("window.bridge.OnAdminSettings("), "later changes are followed");
    ok(!sync.includes('userRole !== "1"'), "the switch is per computer, not per account");
  });

  // -------------------------------------------------------------------------
  // The certificate step
  // -------------------------------------------------------------------------
  console.log("\nThe certificate step (AddInsurance.js)");

  await check("the blue button opens Bulins without printing when the switch is on", () => {
    const print = fnBody(FORM, "printViewerImage");
    const skipAt = print.indexOf("isSkipPrintingEnabled()");
    ok(skipAt >= 0, "the switch is read");
    const printAt = print.indexOf("window.bridge.PrintImage(ViewerImage.src)");
    ok(printAt > skipAt, "before the print is attempted");
    const skip = print.slice(skipAt, printAt);
    ok(skip.includes("selectCertificate(choice.kind, choice.item)"), "the file is accepted");
    ok(skip.includes("certificateConfirmedKey = certificateKey("), "and confirmed");
    ok(skip.includes("certificatePicture = ViewerImage.src"), "the certificate window still has the picture");
    ok(skip.includes("closeImageViewer()"), "the viewer closes");
    ok(skip.includes("await certificateOpenHandler()"), "Bulins opens");
    ok(
      print.slice(printAt).includes("if (!result || !result.ok)"),
      "with the switch off the print is still required"
    );
  });

  await check("the picker says printing is skipped", () => {
    const setup = fnBody(FORM, "setupCertificateMode");
    ok(setup.includes('t("pickCert.skipPrintHint")'), "the hint is shown");
    ok(
      setup.indexOf("isSkipPrintingEnabled()") < setup.indexOf('t("pickCert.skipPrintHint")'),
      "only while the switch is on"
    );
    ok(!setup.includes('t("pickCert.printOpen")'), "still no print button of its own");
  });

  // -------------------------------------------------------------------------
  // The kiosk page
  // -------------------------------------------------------------------------
  console.log("\nThe kiosk Done screen (Autonomous.js)");

  await check("the Done screen does not promise paper while printing is skipped", () => {
    ok(KIOSK_JS.includes('doneHintNoPrint: "Your policy is ready."'), "English");
    ok(KIOSK_JS.includes('doneHintNoPrint: "Poliçeniz hazır."'), "Turkish");
    ok(KIOSK_JS.includes('doneHintNoPrint: "Полицата ви е готова."'), "Bulgarian");
    const setState = fnBody(KIOSK_JS, "setState");
    ok(setState.includes("isSkipPrintingEnabled()"), "the switch is read");
    ok(
      setState.includes('kioskText(skipPrint ? "doneHintNoPrint" : "doneHint")'),
      "and picks the words"
    );
  });

  // -------------------------------------------------------------------------
  // The kiosk's dropdown sheets
  // -------------------------------------------------------------------------
  console.log("\nThe kiosk's picker and calendar sheets (bulinsFields.js)");

  await check("the sheets sit inside the wizard shell, not in the portal page's viewport", () => {
    ok(FIELDS.includes(".auto-shell{position:fixed;left:0;top:0;right:0;bottom:0;"), "the shell fills the screen");
    ok(
      FIELDS.includes(".auto-pick-box{position:absolute;left:0;top:0;right:0;bottom:0;"),
      "the sheet is anchored to the shell"
    );
    ok(!FIELDS.includes(".auto-pick-box{position:fixed"), "never fixed to the portal page");
    const pickBox = FIELDS.slice(
      FIELDS.indexOf(".auto-pick-box{"),
      FIELDS.indexOf(".auto-pick-panel{")
    );
    ok(pickBox.includes("align-items:center"), "a short list centres in the screen");
    ok(!pickBox.includes("align-items:flex-end"), "it no longer hugs the bottom of the page");
    ok(!FIELDS.includes("max-height:70vh"), "no vh height of its own");
    ok(FIELDS.includes(".auto-pick-panel{width:min(760px,100%);max-height:100%;"), "capped at the shell's height");
    ok(FIELDS.includes("padding:16px;box-sizing:border-box;}"), "with a margin so the bottom is never cut off");
    ok(
      FIELDS.includes("border-radius:16px;display:flex;flex-direction:column;overflow:hidden;}"),
      "a complete card"
    );
    ok(
      FIELDS.includes(".auto-pick-list{flex:1 1 auto;min-height:0;overflow-y:auto;"),
      "the list scrolls instead of spilling out of the panel"
    );
    ok(FIELDS.includes(".auto-confirm{position:absolute;"), "the cancel card too");
  });

  await check("a long list opens at the option the portal already has", () => {
    const start = FIELDS.indexOf("var autoOpenPicker = function (card) {");
    ok(start >= 0, "the picker exists");
    const end = FIELDS.indexOf("autoShell.appendChild(autoPickBox);", start);
    ok(end > start, "the picker builds the sheet");
    const picker = FIELDS.slice(start, end);
    ok(
      picker.includes('selectedNode.scrollIntoView({ block: "center" })'),
      "the chosen row is brought into view"
    );
    ok(
      picker.indexOf("if (entry.index === currentIndex) selectedNode = item;") <
        picker.indexOf("selectedNode.scrollIntoView"),
      "after the rows are built"
    );
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
})();




