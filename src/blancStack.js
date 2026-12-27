"use strict";
// The blancs (pre-numbered blank policy forms) loaded in the kiosk's printer.
//
// The kiosk's printer is loaded with a stack of blank policy forms, each with
// its own number, lowest on top. The admin types the first and the last number
// of that stack in the Settings tab; the auto-save form of the kiosk's own visit
// (renderer/AddInsurance, KioskVisit) then puts the next blanc - the lowest one
// still in the stack - into its blanc-number box by itself, and every kiosk
// policy that is saved moves the pointer one number forward. Kiosk mode only:
// a worker's own walk-in, an email policy and a broker request never touch the
// stack (see docs/blanc-stack.md).
//
// This module holds the Electron-free pieces, like ./adminSettings.js: the small
// settings file (userData/blanc-stack.json) the main process owns. The renderer
// mirrors it in localStorage (renderer/common.js, getBlancStack) because the
// form page reads the next blanc synchronously when it loads; main.js wraps the
// file with the IPC surface and the broadcast that keeps every page in step.
//
// The shape is always `{ start, end, next }` - plain integers, 0 when nothing is
// loaded:
//
//   * start  - the lowest number of the stack (the first sheet to print on),
//   * end    - the highest number of the stack,
//   * next   - the next blanc to use; `end + 1` means the stack is used up.
import fs from "node:fs";
import path from "node:path";

export const BLANC_STACK_FILE = "blanc-stack.json";

// A blanc number is a whole, positive number; anything else is "not set". The
// renderer may hand a string over (an <input type="number"> value), so the
// conversion is done here as well, never at the call sites.
function toBlancNumber(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  const whole = Math.floor(number);
  return whole > 0 ? whole : 0;
}

/** `{ start, end, next }` with the types and bounds the rest of the code expects. */
export function normalizeBlancStack(raw) {
  const source = raw && typeof raw === "object" ? raw : {};
  const start = toBlancNumber(source.start);
  const end = toBlancNumber(source.end);
  // A stack only exists when both ends are set and the range makes sense; a
  // broken file is "no blancs loaded", never an infinite stack.
  if (!start || !end || end < start) return { start: 0, end: 0, next: 0 };
  let next = toBlancNumber(source.next);
  // The pointer starts at the top sheet (the lowest number) and can never point
  // below it; past the last number is simply "used up" (end + 1).
  if (!next || next < start) next = start;
  if (next > end + 1) next = end + 1;
  return { start, end, next };
}

/** Read the stack file; a missing or broken file is simply "no blancs loaded". */
export function loadBlancStack(file) {
  try {
    if (!file || !fs.existsSync(file)) {
      return normalizeBlancStack(null);
    }
    return normalizeBlancStack(JSON.parse(fs.readFileSync(file, "utf8")));
  } catch (err) {
    return normalizeBlancStack(null);
  }
}

/** Write the stack file (temp + rename, like the outbox). Never throws. */
export function saveBlancStack(file, stack) {
  const clean = normalizeBlancStack(stack);
  if (!file) return clean;
  try {
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(clean, null, 2), "utf8");
    fs.renameSync(tmp, file);
  } catch (err) {
    // A stack that cannot be written must not take the app down: the running
    // window keeps its state and the next change tries again.
  }
  return clean;
}

export function blancStackPath(userDataDir) {
  return path.join(String(userDataDir || ""), BLANC_STACK_FILE);
}

/**
 * The stack for the numbers typed in the Settings tab. Returns the new stack,
 * or null when the range does not make sense (the caller reports it and keeps
 * the old stack). `(0, 0)` clears the stack - nothing is loaded.
 *
 * Loading the SAME range again keeps the pointer where it was: re-saving the
 * card (or just pressing the button) must never hand out a blanc that was
 * already used. A new range starts again at its lowest number.
 */
export function setBlancStackRange(stack, start, end) {
  const current = normalizeBlancStack(stack);
  const from = toBlancNumber(start);
  const to = toBlancNumber(end);
  if (!from && !to) return { start: 0, end: 0, next: 0 };
  if (!from || !to || to < from) return null;
  const same = current.start === from && current.end === to && current.next > 0;
  const next = same ? current.next : from;
  return normalizeBlancStack({ start: from, end: to, next });
}

/**
 * One blanc is used up (a kiosk policy was saved): the printer's stack moves one
 * number forward - the next sheet on top. The pointer never moves past "used
 * up" (end + 1), so the last blanc leaves the form empty for typing.
 */
export function advanceBlancStack(stack) {
  const clean = normalizeBlancStack(stack);
  if (!clean.start || !clean.end) return clean;
  if (clean.next > clean.end) return clean;
  return { ...clean, next: clean.next + 1 };
}

/** The next blanc to put into the form: the lowest one still in the stack, or 0. */
export function nextBlancNumber(stack) {
  const clean = normalizeBlancStack(stack);
  if (!clean.start || !clean.end) return 0;
  if (clean.next < clean.start || clean.next > clean.end) return 0;
  return clean.next;
}

/** How many blancs are still in the printer (0 when none is loaded or used up). */
export function blancStackRemaining(stack) {
  const clean = normalizeBlancStack(stack);
  if (!clean.start || !clean.end) return 0;
  return Math.max(0, clean.end - clean.next + 1);
}
