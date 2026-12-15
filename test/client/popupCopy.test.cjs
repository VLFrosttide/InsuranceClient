"use strict";

// Node test for copying from the pop-up windows (src/main.js):
//
//   - Ctrl+C copies the selected text in EVERY window the app opens: the main
//     window (an in-app modal included), the email/request info window, a
//     certificate window and an attachment window;
//   - every pop-up window has a right-click Copy menu: the main window and the
//     certificate/attachment windows through ShowContextMenu (Copy, Copy image
//     for a picture, Paste), the read-only info window through its copy-only
//     menu (Copy, only with a selection);
//   - the text of the in-app pop-ups (#Modal, .confirm-dialog) is selectable.
//
// Run with:  node test/client/popupCopy.test.cjs   (or: npm test)

const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..", "..");
const MAIN = fs.readFileSync(path.join(ROOT, "src", "main.js"), "utf8");
const APP_CSS = fs.readFileSync(path.join(ROOT, "renderer", "app.css"), "utf8");

let passed = 0;
let failed = 0;
function check(name, fn) {
  try {
    fn();
    passed++;
    console.log("  PASS  " + name);
  } catch (err) {
    failed++;
    console.log("  FAIL  " + name + "  -> " + (err && err.message ? err.message : err));
  }
}
function ok(value, msg) {
  if (!value) throw new Error(msg || "expected a truthy value");
}

function fnBlock(marker, close = "\n}") {
  const start = MAIN.indexOf(marker);
  ok(start >= 0, "could not find " + marker);
  const end = MAIN.indexOf(close, start);
  ok(end > start, "could not find the end of " + marker);
  return MAIN.slice(start, end + close.length);
}
// The text of the nearest enclosing block that starts at `marker`.
function around(marker, size = 1400) {
  const at = MAIN.indexOf(marker);
  ok(at >= 0, "could not find " + marker);
  return MAIN.slice(Math.max(0, at - 200), at + size);
}

console.log("Copying from the pop-up windows");

check("Ctrl+C is wired on every window of the app", () => {
  const shortcut = fnBlock("function EnableCopyShortcut(targetWin)");
  ok(shortcut.includes('"before-input-event"'), "listens to the key input");
  ok(shortcut.includes('input.type !== "keyDown"'), "only a key press copies");
  ok(shortcut.includes("input.control || input.meta"), "Ctrl (or Cmd) only");
  ok(shortcut.includes('key !== "c" && code !== "KeyC"'), "the C key only");
  ok(shortcut.includes("event.preventDefault()"), "the page does not repeat it");
  ok(shortcut.includes("targetWin.webContents.copy()"), "the selection is copied");

  // The main window (the in-app modals live on it).
  ok(
    around('win.webContents.on("context-menu"', 260).includes("EnableCopyShortcut(win)"),
    "the main window has it"
  );
  // The email / request info window.
  ok(
    MAIN.includes('ShowEmailInfoContextMenu(w, params)') &&
      around("ShowEmailInfoContextMenu(w, params)", 260).includes("EnableCopyShortcut(w)"),
    "the flow-info window has it"
  );
  // The certificate window and the attachment windows.
  const certificate = around("certificateWindow = w;", 600);
  ok(certificate.includes("EnableCopyShortcut(w)"), "the certificate window has it");
  ok(
    certificate.includes("ShowContextMenu(w, params)"),
    "and a right-click Copy menu"
  );
  const attachment = around("attachmentWindows.set(key, {", 700);
  ok(
    MAIN.slice(Math.max(0, MAIN.indexOf("attachmentWindows.set(key, {") - 400), MAIN.indexOf("attachmentWindows.set(key, {")).includes("EnableCopyShortcut(w)"),
    "the attachment windows have it"
  );
  ok(
    MAIN.slice(Math.max(0, MAIN.indexOf("attachmentWindows.set(key, {") - 400), MAIN.indexOf("attachmentWindows.set(key, {")).includes("ShowContextMenu(w, params)"),
    "and a right-click Copy menu"
  );
  ok(attachment.length > 0, "attachment windows are still built");
});

check("the right-click menu copies text, a picture and pastes into fields", () => {
  const menu = fnBlock("const ShowContextMenu = async (targetWin, params) => {", "\n};");
  ok(menu.includes('role: "copy"'), "Copy copies the selected text");
  ok(menu.includes("enabled: hasSelection"), "Copy needs a selection");
  ok(menu.includes('String(params.mediaType || "") === "image"'), "a picture is offered its own copy");
  ok(menu.includes("copyImageAt("), "the picture under the pointer is copied");
  ok(menu.includes('role: "paste"'), "Paste is still there for fields");
  ok(menu.includes("menu.popup({ window: targetWin"), "the menu is shown on that window");
  ok(
    MAIN.includes('copy: "Копирай"') && MAIN.includes('copy: "Copy"'),
    "the Copy label is translated"
  );
  ok(
    MAIN.includes('copyImage: "Копирай изображението"') &&
      MAIN.includes('copyImage: "Copy image"'),
    "so is Copy image"
  );
});

check("the read-only info window keeps its copy-only menu", () => {
  const infoMenu = fnBlock("function ShowEmailInfoContextMenu(targetWin, params)");
  ok(infoMenu.includes('role: "copy"'), "it copies the selected text");
  ok(infoMenu.includes("enabled: hasSelection"), "only when text is selected");
  ok(!infoMenu.includes("selectAll"), "there is no whole-area select");
  ok(!infoMenu.includes("copyTitle") && !infoMenu.includes("copyBody"), "no whole-area copy");
  ok(!infoMenu.includes('role: "paste"'), "a read-only window has no paste");
});

check("the text of the in-app pop-ups is selectable", () => {
  ok(
    /#Modal,\s*\n?\s*\.email-card,\s*\n?\s*\.confirm-dialog\s*\{[^}]*user-select:\s*text/.test(
      APP_CSS
    ),
    "the modal and the confirmation dialog allow a text selection"
  );
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);