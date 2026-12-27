"use strict";
// Admin settings: per-computer choices an admin account sets in the Settings
// tab (renderer/WorkPage/WorkPage.js).
//
//   * "Skip printing" (skipPrintingSettingsCard). While it is on the app skips
//     the printing steps it normally does by itself:
//
//       - the certificate print before Bulins opens (renderer/AddInsurance),
//       - the kiosk's silent print of the scanned certificate (PrintAutonomousScan),
//       - the automatic printing of the downloaded policy / invoice PDFs (the
//         Desktop PDF print queue in main.js),
//
//     so a computer without a printer (or one the office does not want printing)
//     still runs the whole flow. Manual Print buttons keep working.
//   * The default printer (`printer`): the OS device name every silent print
//     goes to (PrintOptionsFor in main.js). Empty means the Windows default
//     printer.
//   * The default scanner (`scanner`): the scanner id the kiosk's "Start
//     scanning" button acquires the document on (scanFlatbedInto in
//     ./scans.js). Empty means the first flatbed scanner Windows lists.
//
// This module holds the Electron-free pieces, like ./autonomous.js: the small
// settings file (userData/admin-settings.json) the main process owns. The
// renderer mirrors `skipPrinting` in localStorage (renderer/common.js,
// isSkipPrintingEnabled) because the form page checks it synchronously when the
// certificate step runs. main.js wraps it with the IPC surface.
import fs from "node:fs";
import path from "node:path";

export const ADMIN_SETTINGS_FILE = "admin-settings.json";

/** `{ skipPrinting, printer, scanner }` with the types the rest of the code expects. */
export function normalizeAdminSettings(raw) {
  const source = raw && typeof raw === "object" ? raw : {};
  const text = (value, max) =>
    typeof value === "string" ? value.trim().slice(0, max) : "";
  return {
    skipPrinting: source.skipPrinting === true,
    // "" = automatic: the Windows default printer / the first flatbed scanner.
    printer: text(source.printer, 256),
    scanner: text(source.scanner, 512),
  };
}

/** Read the settings file; a missing or broken file is simply "off". */
export function loadAdminSettings(file) {
  try {
    if (!file || !fs.existsSync(file)) {
      return normalizeAdminSettings(null);
    }
    return normalizeAdminSettings(JSON.parse(fs.readFileSync(file, "utf8")));
  } catch (err) {
    return normalizeAdminSettings(null);
  }
}

/** Write the settings file (temp + rename, like the outbox). Never throws. */
export function saveAdminSettings(file, settings) {
  const clean = normalizeAdminSettings(settings);
  if (!file) return clean;
  try {
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(clean, null, 2), "utf8");
    fs.renameSync(tmp, file);
  } catch (err) {
    // A settings file that cannot be written must not take the app down: the
    // running window keeps its state and the next change tries again.
  }
  return clean;
}

export function adminSettingsPath(userDataDir) {
  return path.join(String(userDataDir || ""), ADMIN_SETTINGS_FILE);
}
