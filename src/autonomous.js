"use strict";
// Autonomous mode: the kiosk that runs a walk-in insurance on its own on a
// second monitor (see docs/autonomous-mode.md).
//
// This module holds the Electron-free pieces: which monitor the kiosk window
// belongs on, its bounds, and the small per-computer settings file
// (userData/autonomous-settings.json) that remembers whether the mode is on and
// which screen was chosen. main.js wraps it with the real BrowserWindow/screen.
import fs from "node:fs";
import path from "node:path";

export const AUTONOMOUS_SETTINGS_FILE = "autonomous-settings.json";

// The picker's "Automatic" option: the second monitor when one is attached,
// otherwise the primary one.
export const AUTONOMOUS_AUTO_DISPLAY = "";

/** `{ enabled, displayId }` with the types the rest of the code expects. */
export function normalizeAutonomousSettings(raw) {
  const source = raw && typeof raw === "object" ? raw : {};
  return {
    enabled: source.enabled === true,
    displayId:
      source.displayId == null ? "" : String(source.displayId).slice(0, 64),
  };
}

/** Read the settings file; a missing or broken file is simply "off". */
export function loadAutonomousSettings(file) {
  try {
    if (!file || !fs.existsSync(file)) {
      return normalizeAutonomousSettings(null);
    }
    return normalizeAutonomousSettings(
      JSON.parse(fs.readFileSync(file, "utf8"))
    );
  } catch (err) {
    return normalizeAutonomousSettings(null);
  }
}

/** Write the settings file (temp + rename, like the outbox). Never throws. */
export function saveAutonomousSettings(file, settings) {
  const clean = normalizeAutonomousSettings(settings);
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

export function autonomousSettingsPath(userDataDir) {
  return path.join(String(userDataDir || ""), AUTONOMOUS_SETTINGS_FILE);
}

// The displays as the Settings picker lists them, with stable ids as strings
// (Electron's display ids are numbers; the picker stores a string).
export function describeDisplays(displays, primaryId = null) {
  const list = Array.isArray(displays) ? displays : [];
  const primary =
    primaryId != null
      ? primaryId
      : (list.find((d) => d && d.isPrimary) || {}).id;
  return list.map((display, index) => {
    const base = display && typeof display === "object" ? display : {};
    const bounds = base.bounds && typeof base.bounds === "object" ? base.bounds : {};
    const width = Number(bounds.width) || 0;
    const height = Number(bounds.height) || 0;
    const isPrimary =
      primary != null ? String(base.id) === String(primary) : base.isPrimary === true;
    const name = String(base.label || "").trim() || `Display ${index + 1}`;
    return {
      id: String(base.id == null ? index : base.id),
      label: `${name} — ${width}×${height}${isPrimary ? " (primary)" : ""}`,
      primary: isPrimary,
      bounds: {
        x: Number(bounds.x) || 0,
        y: Number(bounds.y) || 0,
        width,
        height,
      },
    };
  });
}

/**
 * The display the kiosk belongs on. A chosen id wins while that display is
 * still attached; otherwise "automatic" is the first non-primary display (the
 * second monitor), falling back to the primary one, then to whatever exists.
 */
export function pickAutonomousDisplay(displays, wantedId = "") {
  const list = (Array.isArray(displays) ? displays : []).filter(
    (d) => d && typeof d === "object"
  );
  if (!list.length) return null;
  const wanted = String(wantedId == null ? "" : wantedId).trim();
  if (wanted && wanted !== AUTONOMOUS_AUTO_DISPLAY) {
    const chosen = list.find((d) => String(d.id) === wanted);
    if (chosen) return chosen;
  }
  const primaryId =
    (list.find((d) => d.isPrimary === true) || {}).id ??
    (list.find((d) => d.primary === true) || {}).id;
  const secondary = list.find(
    (d) =>
      (primaryId == null ? false : String(d.id) !== String(primaryId)) &&
      d.isPrimary !== true &&
      d.primary !== true
  );
  if (secondary) return secondary;
  const primary = list.find(
    (d) => d.isPrimary === true || d.primary === true
  );
  return primary || list[0];
}

/** The kiosk fills the whole display when it opens (full screen). */
export function kioskBounds(display) {
  const bounds =
    display && display.bounds && typeof display.bounds === "object"
      ? display.bounds
      : {};
  return {
    x: Math.round(Number(bounds.x) || 0),
    y: Math.round(Number(bounds.y) || 0),
    width: Math.max(320, Math.round(Number(bounds.width) || 1280)),
    height: Math.max(240, Math.round(Number(bounds.height) || 720)),
  };
}

/** Where the kiosk sits after F12 leaves full screen: the display's work area. */
export function kioskWorkAreaBounds(display) {
  const area =
    display && display.workArea && typeof display.workArea === "object"
      ? display.workArea
      : display && display.bounds;
  const bounds = area && typeof area === "object" ? area : {};
  return {
    x: Math.round(Number(bounds.x) || 0),
    y: Math.round(Number(bounds.y) || 0),
    width: Math.max(320, Math.round(Number(bounds.width) || 1280)),
    height: Math.max(240, Math.round(Number(bounds.height) || 720)),
  };
}
