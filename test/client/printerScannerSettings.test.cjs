"use strict";

// Node test for the per-computer default printer and scanner (Settings tab,
// admins only): which printer the app prints on and which scanner the kiosk's
// "Start scanning" button takes the document from.
//
// Covered:
//
//   * src/adminSettings.js - printer / scanner normalize, save and load;
//   * src/main.js - the IPC surface (AdminSettingsSetPrinter /
//     AdminSettingsSetScanner / PrintersList / ScannersList, gated), main's
//     snapshot carrying the choices, PrintOptionsFor preferring the chosen
//     printer and falling back to the Windows default, PrintersList reading
//     getPrintersAsync(), and the kiosk's scan using the chosen scanner;
//   * renderer/preload.js - the bridge;
//   * renderer/common.js - the strings in both languages;
//   * renderer/WorkPage/WorkPage.js + WorkPage.css - the admin-only card, its
//     pickers, the bridge calls and the styling;
//   * docs - the settings written down.
//
// Run with:  node test/client/printerScannerSettings.test.cjs   (or: npm test)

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
const BOARD_CSS = read("renderer/WorkPage/WorkPage.css");
const DOC_FLOW = read("docs/bulins-flow.md");
const DOC_KIOSK = read("docs/autonomous-mode.md");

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

  await check("the settings keep the printer and the scanner", () => {
    eq(settingsModule.normalizeAdminSettings(null), {
      skipPrinting: false,
      printer: "",
      scanner: "",
    });
    const full = settingsModule.normalizeAdminSettings({
      skipPrinting: true,
      printer: "  Brother_QL_820NWB  ",
      scanner: "\\\\?\\usb#vid_04b8#1#{6bdd1fc6}",
    });
    eq(
      full,
      {
        skipPrinting: true,
        printer: "Brother_QL_820NWB",
        scanner: "\\\\?\\usb#vid_04b8#1#{6bdd1fc6}",
      },
      "trimmed and kept"
    );
    eq(
      settingsModule.normalizeAdminSettings({ printer: 12, scanner: null }),
      { skipPrinting: false, printer: "", scanner: "" },
      "anything but a string is automatic"
    );
    ok(
      settingsModule.normalizeAdminSettings({ printer: "p".repeat(400) }).printer.length === 256,
      "the printer name is bounded"
    );
    ok(
      settingsModule.normalizeAdminSettings({ scanner: "s".repeat(900) }).scanner.length === 512,
      "the scanner id is bounded"
    );
  });

  await check("the choices are written and read back with the switch", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "insurance-device-settings-"));
    try {
      const file = settingsModule.adminSettingsPath(dir);
      settingsModule.saveAdminSettings(file, {
        skipPrinting: false,
        printer: "Brother_QL_820NWB",
        scanner: "scan-1",
      });
      eq(
        settingsModule.loadAdminSettings(file),
        { skipPrinting: false, printer: "Brother_QL_820NWB", scanner: "scan-1" },
        "read back"
      );
      // An old file (only the switch) still loads: both devices are automatic.
      fs.writeFileSync(file, JSON.stringify({ skipPrinting: true }), "utf8");
      eq(
        settingsModule.loadAdminSettings(file),
        { skipPrinting: true, printer: "", scanner: "" },
        "an older file means automatic"
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  await check("main answers the device settings and lists the devices", () => {
    ok(MAIN.includes("loadAdminSettings(AdminSettingsFile())"), "the file is loaded on start");
    const snapshot = MAIN.slice(
      MAIN.indexOf("const AdminSettingsSnapshot"),
      MAIN.indexOf("const SkipPrintingEnabled")
    );
    ok(snapshot.includes('printer: adminSettings.printer || ""'), "the snapshot carries the printer");
    ok(snapshot.includes('scanner: adminSettings.scanner || ""'), "and the scanner");
    for (const handler of [
      "AdminSettingsSetPrinter",
      "AdminSettingsSetScanner",
      "PrintersList",
      "ScannersList",
    ]) {
      ok(MAIN.includes(`ipcMain.handle("${handler}"`), `${handler} is answered`);
    }
  });

  await check("only the app window may set a device, and only an admin picks one", () => {
    const printerAt = MAIN.indexOf('ipcMain.handle("AdminSettingsSetPrinter"');
    const printer = MAIN.slice(printerAt, printerAt + 1200);
    ok(printer.includes("event.sender !== win.webContents"), "the printer setter is the app window's");
    ok(printer.includes("if (wanted && !autonomousAdmin)"), "only an admin picks a printer");
    ok(printer.includes("adminSettings.printer = wanted;"), "the choice is stored");
    ok(printer.includes("PersistAdminSettings();"), "and written to the file");
    ok(printer.includes('BroadcastToWindows("AdminSettingsChanged"'), "every page is told");
    const scannerAt = MAIN.indexOf('ipcMain.handle("AdminSettingsSetScanner"');
    const scanner = MAIN.slice(scannerAt, scannerAt + 1200);
    ok(scanner.includes("event.sender !== win.webContents"), "the scanner setter is the app window's");
    ok(scanner.includes("if (wanted && !autonomousAdmin)"), "only an admin picks a scanner");
    ok(scanner.includes("adminSettings.scanner = wanted;"), "the choice is stored");
    ok(scanner.includes("PersistAdminSettings();"), "and written to the file");
    const listAt = MAIN.indexOf('ipcMain.handle("PrintersList"');
    const printers = MAIN.slice(listAt, listAt + 800);
    ok(printers.includes("event.sender !== win.webContents"), "the device lists are the app window's");
    ok(printers.includes("return ListPrinters();"), "the printers come from ListPrinters");
    const scanners = MAIN.slice(MAIN.indexOf('ipcMain.handle("ScannersList"'), listAt + 900);
    ok(scanners.includes("await listScanners()"), "the scanners come from scans.js");
  });

  await check("the printer list is read from Windows", () => {
    const list = fnBody(MAIN, "ListPrinters");
    ok(list.includes("getPrintersAsync()"), "webContents.getPrintersAsync lists them");
    ok(list.includes("name: String(printer.name"), "the OS device name is kept");
    ok(list.includes("displayName: String(printer.displayName"), "with the printable name");
    ok(list.includes("isDefault: printer.isDefault === true"), "and which one Windows calls default");
  });

  await check("every silent print goes to the chosen printer", () => {
    const options = fnBody(MAIN, "PrintOptionsFor");
    ok(options.includes('const chosenName = String(adminSettings.printer || "")'), "the choice is read");
    ok(
      options.indexOf("adminSettings.printer") < options.indexOf("const defaultPrinter"),
      "it is looked up before the Windows default is taken"
    );
    ok(
      options.includes(
        "const defaultPrinter = chosen || printers.find((printer) => printer.isDefault);"
      ),
      "the chosen printer wins over the Windows default"
    );
    ok(
      options.includes(
        'The chosen printer "${chosenName}" is not on this computer; using the Windows default.'
      ),
      "a printer that is gone falls back and says so"
    );
    ok(options.includes("return { silent: true, deviceName };"), "the silent print still names the device");
  });

  await check("the kiosk's scan button scans on the chosen scanner", () => {
    const at = MAIN.indexOf('ipcMain.handle("AutonomousScanNow"');
    const handler = MAIN.slice(at, MAIN.indexOf('ipcMain.handle("AutonomousPrintState"'));
    ok(handler.includes("scanner: adminSettings.scanner,"), "the chosen scanner is handed to the scan");
    ok(handler.includes("result.scanner"), "and the scanner that answered is logged");
  });

  await check("the preload exposes the device bridge", () => {
    for (const method of [
      "AdminSettingsSetPrinter",
      "AdminSettingsSetScanner",
      "PrintersList",
      "ScannersList",
    ]) {
      ok(PRELOAD.includes(`${method}:`), `${method} is exposed`);
    }
    ok(PRELOAD.includes('ipcRenderer.invoke("AdminSettingsSetPrinter", String(name || ""))'), "the printer call");
    ok(PRELOAD.includes('ipcRenderer.invoke("AdminSettingsSetScanner", String(id || ""))'), "the scanner call");
  });

  await check("the strings exist in both languages", () => {
    for (const key of [
      "settings.devices",
      "settings.devicesHint",
      "settings.defaultPrinter",
      "settings.defaultPrinterHint",
      "printer.auto",
      "printer.saved",
      "settings.defaultScanner",
      "settings.defaultScannerHint",
      "scanner.auto",
      "scanner.saved",
      "scanner.none",
    ]) {
      const hits = COMMON.split(`"${key}"`).length - 1;
      ok(hits >= 2, `${key} is in both dictionaries (${hits})`);
    }
  });

  await check("the Settings tab shows the card to admins only", () => {
    const view = BOARD.slice(
      BOARD.indexOf("function settingsView()"),
      BOARD.indexOf("function autonomousSettingsCard()")
    );
    ok(
      view.includes('if (userRole === "1") cards.push(printerScannerSettingsCard());'),
      "admin-only"
    );
  });

  await check("the card picks a printer and a scanner and stores them in main", () => {
    const card = fnBody(BOARD, "printerScannerSettingsCard");
    ok(card.includes('t("settings.devices")'), "titled");
    ok(
      card.includes('makePicker("settings.defaultPrinter", "printer.auto")') &&
        card.includes('makePicker("settings.defaultScanner", "scanner.auto")'),
      "both pickers labelled, each offering Automatic"
    );
    ok(
      card.includes("t(labelKey)") && card.includes("t(autoKey)"),
      "the labels and the Automatic option are translated"
    );
    ok(card.includes('t("settings.defaultPrinterHint")') && card.includes('t("settings.defaultScannerHint")'), "the hints explain each");
    ok(card.includes(".AdminSettingsGet()"), "the current choices are read from main");
    ok(card.includes(".PrintersList()"), "the printers are listed");
    ok(card.includes(".ScannersList()"), "the scanners are listed");
    ok(
      card.includes('"AdminSettingsSetPrinter"') && card.includes('"AdminSettingsSetScanner"'),
      "a change reaches main"
    );
    ok(card.includes("result.ok === false"), "a refusal is shown, not swallowed");
    ok(card.includes('t("scanner.none")'), "no scanner is said plainly");
    ok(/\.settings-device-row\s*\{/.test(BOARD_CSS), "the pickers are styled");
  });

  await check("the settings are written down", () => {
    ok(DOC_FLOW.includes("## The default printer and scanner (admins only)"), "the settings section");
    ok(DOC_FLOW.includes("`{ skipPrinting, printer, scanner }`"), "the file's shape");
    ok(
      DOC_FLOW.includes("AdminSettingsSetPrinter") && DOC_FLOW.includes("AdminSettingsSetScanner"),
      "the setters"
    );
    ok(DOC_FLOW.includes("PrintOptionsFor"), "where the printer is used");
    ok(DOC_FLOW.includes("SCAN_SCANNER_ID"), "where the scanner is used");
    ok(DOC_KIOSK.includes("Printer & scanner"), "the kiosk doc points at the scanner setting");
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});