"use strict";

// Node test for the attachment windows and their right-click menu: one window
// per file, the shared zoom/pan page, the menu that opens and/or prints, and
// the cleanup when the form page is left.
//
// Run with:  node test/client/attachmentWindows.test.cjs   (or: npm test)

const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..", "..");
const read = (relative) =>
  fs.readFileSync(path.join(ROOT, relative), "utf8").replace(/\r\n/g, "\n");

const MAIN = read("src/main.js");
const PRELOAD = read("renderer/preload.js");
const VIEW_PRELOAD = read("renderer/attachmentViewPreload.js");
const FORM = read("renderer/AddInsurance/AddInsurance.js");
const BOARD = read("renderer/WorkPage/WorkPage.js");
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

check("the right-click menu is localised and names all three actions", () => {
  for (const [label, text] of [
    ["openWindow", "Open in a new window"],
    ["openWindowAndPrint", "Open in a new window & print"],
    ["openExternal", "Open with the default app"],
  ]) {
    ok(
      COMMON.includes(`"attachments.${label}": "${text}"`),
      `English "${label}"`
    );
  }
  ok(
    COMMON.includes('"attachments.openWindow": "Отвори в нов прозорец"'),
    "Bulgarian open-window item"
  );
  ok(
    COMMON.includes(
      '"attachments.openWindowAndPrint": "Отвори в нов прозорец и принтирай"'
    ),
    "Bulgarian open-and-print item"
  );
  ok(
    COMMON.includes(
      '"attachments.openExternal": "Отвори с програмата по подразбиране"'
    ),
    "Bulgarian external-open item"
  );
});

check("the main process builds the menu and reports the choice", () => {
  ok(
    MAIN.includes('ipcMain.handle("ShowAttachmentMenu"'),
    "the menu channel exists"
  );
  const menu = fnBody(MAIN, "ShowAttachmentMenu");
  ok(
    menu.includes('label("openWindow", "Open in a new window")'),
    "the open-only item"
  );
  ok(
    menu.includes('label("openWindowAndPrint", "Open in a new window & print")'),
    "the open-and-print item"
  );
  ok(
    menu.includes('label("openExternal", "Open with the default app")'),
    "the external-open item"
  );
  ok(menu.includes('action = "openWindowAndPrint"'), "the print action is named");
  ok(menu.includes("Menu.buildFromTemplate(template)"), "a native menu is built");
  ok(menu.includes("menu.popup("), "and shown at the mouse");
  ok(menu.includes("resolve({ ok: true, action })"), "the page gets the choice");
  ok(
    menu.includes("AttachmentPreviewable(payload.filename, payload.mimeType)"),
    "a file the window cannot show gets no window item"
  );
});

check("every open is a new window, cascaded and cleaned up", () => {
  ok(
    MAIN.includes('ipcMain.handle("OpenAttachmentWindow"'),
    "the window channel exists"
  );
  const show = fnBody(MAIN, "ShowAttachmentWindow");
  ok(show.includes("new BrowserWindow({"), "a window is created");
  ok(!show.includes("attachmentWindow &&"), "no single window is reused");
  ok(
    show.includes("attachmentWindows.set(key, {") &&
      show.includes("payload,"),
    "the window is tracked with its payload"
  );
  ok(
    show.includes('w.on("closed", () => {') &&
      show.includes("fs.promises.unlink(entry.file)"),
    "its temp file is removed when it closes"
  );
  ok(
    show.includes("attachmentWindowSeq += 1"),
    "the next window is placed further along"
  );
  const bounds = fnBody(MAIN, "DefaultAttachmentBounds");
  ok(
    bounds.includes("attachmentWindowSeq % 8"),
    "the windows cascade instead of stacking exactly"
  );
  ok(bounds.includes("area.width - width - 8"), "and stay on the screen");

  const close = fnBody(MAIN, "CloseAttachmentWindows");
  ok(close.includes("attachmentWindows.clear()"), "closing forgets every window");
  ok(close.includes("entry.win.destroy()"), "and destroys them");

  const loadAt = MAIN.indexOf('ipcMain.on("LoadPage"');
  const load = MAIN.slice(loadAt, loadAt + 500);
  ok(
    load.includes("CloseAttachmentWindows(true)"),
    "leaving the form closes the page's attachments but keeps a scan window"
  );
  ok(
    close.includes("entry.persistent"),
    "a persistent scan window survives a page switch"
  );
  ok(
    MAIN.includes('win.on("closed", () => CloseAttachmentWindows())'),
    "the app window closing closes them too"
  );
  ok(
    /before-quit[\s\S]{0,160}CloseAttachmentWindows\(\)/.test(MAIN),
    "and so does quitting"
  );
});

check("the picture window zooms, pans and can print again", () => {
  const html = fnBody(MAIN, "ImageWindowHtml");
  ok(html.includes('id="stage"'), "there is a scrolling stage");
  ok(html.includes('id="pic"'), "and the picture");
  ok(html.includes('addEventListener("wheel"'), "the wheel zooms");
  ok(html.includes('addEventListener("pointerdown"'), "the mouse drags");
  ok(html.includes('addEventListener("pointermove"'), "the picture follows");
  ok(html.includes("scrollable"), "only a bigger-than-stage picture is draggable");
  // A flex-centred picture larger than the stage overflows to the left/top,
  // where scrollLeft/scrollTop cannot reach. The canvas must grow with the
  // picture (max-content) so every side can be dragged into view.
  ok(
    /#canvas\s*\{[^}]*width:\s*max-content/.test(html),
    "the canvas grows with the picture"
  );
  ok(
    /#canvas\s*\{[^}]*height:\s*max-content/.test(html),
    "and so does its height"
  );
  ok(
    html.includes("stage.scrollWidth > stage.clientWidth") &&
      html.includes("stage.scrollHeight > stage.clientHeight"),
    "the whole scrollable area decides when dragging is possible"
  );
  ok(html.includes('id="fit"'), "there is a fit/reset button");
  ok(html.includes("showPrint === true"), "the print button is opt-in");
  ok(
    html.includes("window.attachmentView.print()"),
    "it calls the window's print bridge"
  );
  ok(
    VIEW_PRELOAD.includes('ipcRenderer.invoke("PrintAttachmentWindow")'),
    "the window preload exposes the print call"
  );
  ok(
    MAIN.includes('ipcMain.handle("PrintAttachmentWindow"'),
    "the main process prints the window's own file"
  );
  const printAt = MAIN.indexOf('ipcMain.handle("PrintAttachmentWindow"');
  const printWindow = MAIN.slice(printAt, printAt + 500);
  ok(
    printWindow.includes("attachmentWindows.get(event.sender.id)"),
    "by the window that asked"
  );
  ok(printWindow.includes("PrintAttachmentFile("), "through the shared print path");
});

check("the picture window rotates from the original and prints the turned picture", () => {
  const html = fnBody(MAIN, "ImageWindowHtml");
  ok(html.includes('id="rotL"'), "there is a rotate-left button");
  ok(html.includes('id="rotR"'), "and a rotate-right button");
  ok(html.includes('rotate(-90)'), "left turns a quarter counter-clockwise");
  ok(html.includes('rotate(90)'), "right turns a quarter clockwise");
  ok(
    html.includes('label("rotateLeft", "Rotate left")') &&
      html.includes('label("rotateRight", "Rotate right")'),
    "the buttons are localised"
  );
  ok(
    html.includes('pic.getAttribute("src")') && html.includes("var rotation = 0"),
    "the untouched original is kept for every turn"
  );
  ok(
    html.includes("rotateSource(originalSrc, rotation)"),
    "every turn is drawn from the original, never a previous turn"
  );
  ok(html.includes('canvas.toDataURL("image/jpeg", 0.95)'), "JPEG stays JPEG");
  ok(html.includes('canvas.toDataURL("image/webp", 0.95)'), "WebP stays WebP");
  ok(html.includes('canvas.toDataURL("image/png")'), "anything else is PNG");
  ok(html.includes("if (rotation === 0)") && html.includes("pic.src = originalSrc;"),
    "a full turn shows the untouched original again");
  ok(
    html.includes("window.attachmentView.print(pic.src)") &&
      html.includes("window.attachmentView.print()"),
    "printing sends the turned picture, or nothing when untouched"
  );

  // The window's words come from the app's language table.
  ok(
    COMMON.includes('"viewer.rotateLeft": "Rotate left"') &&
      COMMON.includes('"viewer.rotateRight": "Rotate right"'),
    "English viewer rotate labels"
  );
  ok(
    COMMON.includes('"viewer.rotateLeft": "Завърти наляво"') &&
      COMMON.includes('"viewer.rotateRight": "Завърти надясно"'),
    "Bulgarian viewer rotate labels"
  );
  const words = fnBody(COMMON, "attachmentViewerLabels");
  ok(
    words.includes('rotateLeft: t("viewer.rotateLeft")') &&
      words.includes('rotateRight: t("viewer.rotateRight")'),
    "the attachment window receives them"
  );
  const scanLabels = fnBody(MAIN, "ScanWindowLabels");
  ok(
    scanLabels.includes("rotateLeft") && scanLabels.includes("rotateRight"),
    "the scan window has its bilingual rotate labels too"
  );

  // The preload passes the turned picture through, and main prints it.
  ok(
    VIEW_PRELOAD.includes('ipcRenderer.invoke("PrintAttachmentWindow", turnedSrc)'),
    "the preload passes the turned picture"
  );
  const handlerAt = MAIN.indexOf('ipcMain.handle("PrintAttachmentWindow"');
  ok(handlerAt >= 0, "the print handler exists");
  const handler = MAIN.slice(handlerAt, handlerAt + 500);
  ok(
    handler.includes("AttachmentWindowTurnedFile(entry.payload, turnedSrc)"),
    "the handler uses the turned picture"
  );
  const turned = fnBody(MAIN, "AttachmentWindowTurnedFile");
  ok(turned.includes('turnedSrc.startsWith("data:")'), "only a data URL counts");
  ok(turned.includes('mimeType.startsWith("image/")'), "and only a picture");
  ok(turned.includes("turnedSrc.slice(comma + 1)"), "its bytes are printed");
  ok(
    turned.includes("base64: payload.base64"),
    "an untouched picture or PDF keeps its own bytes"
  );
});

check("the certificate window shares the zoom page but prints nothing", () => {
  const write = fnBody(MAIN, "WriteCertificateContent");
  ok(write.includes("ImageWindowHtml({"), "it uses the shared page");
  ok(write.includes("showPrint: false"), "the reading aid has no print button");
  ok(
    fnBody(MAIN, "WriteAttachmentWindowContent").includes("showPrint: true"),
    "an attachment window does"
  );
});

check("the pages expose the bridges safely", () => {
  ok(
    PRELOAD.includes('ipcRenderer.invoke("ShowAttachmentMenu", payload)'),
    "the menu bridge"
  );
  ok(
    PRELOAD.includes('ipcRenderer.invoke("OpenAttachmentWindow", payload)'),
    "the window bridge"
  );
  ok(
    PRELOAD.includes('ipcRenderer.invoke("ShowCertificateWindow", payload)'),
    "the certificate bridge is untouched"
  );
});

check("a picture or PDF opens in a window, anything else only externally", () => {
  const previewable = fnBody(COMMON, "attachmentPreviewable");
  ok(previewable.includes('mime.startsWith("image/")'), "pictures");
  ok(previewable.includes('mime === "application/pdf"'), "PDFs");
  ok(previewable.includes('endsWith(".pdf")'), "a PDF by its name too");
  const view = fnBody(MAIN, "AttachmentPreviewable");
  ok(view.includes('mime.startsWith("image/")'), "the main process agrees");
  ok(view.includes('mime === "application/pdf"'), "for PDFs");
});

check("the menu's open-and-print action opens first, then prints", () => {
  const menu = fnBody(COMMON, "attachmentContextMenu");
  ok(menu.includes("ShowAttachmentMenu(payload)"), "it asks for the menu");
  ok(
    menu.includes('"openWindow"') && menu.includes('"openWindowAndPrint"'),
    "both window actions are handled"
  );
  ok(menu.includes("OpenAttachmentWindow(payload)"), "the window is opened");
  ok(
    menu.indexOf("OpenAttachmentWindow(payload)") <
      menu.indexOf("printAttachmentFile(payload)"),
    "and the print follows the window"
  );
  ok(menu.includes('choice.action === "openExternal"'), "the external item");
  ok(menu.includes("OpenAttachmentExternal(payload)"), "opens with the OS");
  const print = fnBody(COMMON, "printAttachmentFile");
  ok(print.includes("PrintAttachment("), "printing uses the existing silent path");
  ok(print.includes('toast(t("add.printSuccess")'), "success is reported");
  ok(print.includes('t("email.printCancelled")'), "cancellation is reported");
  ok(print.includes('t("add.printFailed")'), "failure is reported");
});

check("every attachment in the form has the right-click menu", () => {
  const wire = fnBody(FORM, "wireAttachmentImage");
  ok(wire.includes('addEventListener("contextmenu"'), "pictures");
  ok(wire.includes("attachmentContextMenu("), "open the menu");
  ok(wire.includes("dataUrlAttachment(img.src)"), "with the picture's bytes");

  const email = FORM.slice(FORM.indexOf("function openEmailAttachmentMenu"));
  ok(
    FORM.includes('tile.addEventListener("contextmenu"'),
    "email file tiles"
  );
  ok(
    email.includes("maybeOpenEmailAttachmentMenu") ||
      FORM.includes("function maybeOpenEmailAttachmentMenu"),
    "a file still loading opens its menu when the bytes arrive"
  );
  const requestRow = fnBody(FORM, "requestDocumentRow");
  ok(
    requestRow.includes('item.addEventListener("contextmenu"'),
    "request documents"
  );
  ok(
    requestRow.includes("openRequestDocumentMenu("),
    "which fetch their bytes first"
  );
  const dropped = fnBody(FORM, "renderDroppedFiles");
  ok(
    dropped.includes('li.addEventListener("contextmenu"'),
    "dropped and Desktop files"
  );
  ok(
    FORM.includes('ViewerImage.addEventListener("contextmenu"'),
    "the large picture in the viewer"
  );
  const viewerAt = FORM.indexOf('ViewerImage.addEventListener("contextmenu"');
  const viewer = FORM.slice(viewerAt, viewerAt + 600);
  ok(viewer.includes("attachmentContextMenu("), "opens the same menu");
});

check("a request document on the dashboard has the menu too", () => {
  const panelAt = BOARD.indexOf("for (const document of full.documents)");
  const panel = BOARD.slice(panelAt, panelAt + 900);
  ok(panel.includes('item.addEventListener("contextmenu"'), "the row is wired");
  ok(panel.includes("loadRequestDocumentFile(full.id, document)"), "bytes are loaded");
  ok(panel.includes("attachmentContextMenu(file)"), "the shared menu is used");
});

console.log(`\nattachmentWindows: ${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);

