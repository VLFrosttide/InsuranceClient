"use strict";

// Node test for the AddInsurance form's email-attachment lifecycle
// (renderer/AddInsurance/AddInsurance.js):
//
//   * a PDF attachment becomes a picture preview when the server sends one
//     (its first page rendered to a JPEG), and keeps the PDF bytes for the
//     Print button / right-click menu (`entry.base64`);
//   * a reply without a preview stays the file tile;
//   * a too-large file shows its preview and is never asked for again;
//   * a server error is labelled "download failed" (not "connection lost");
//   * the request marks the socket as waiting for one long reply, so the
//     heartbeat does not judge the connection while the bytes are on the wire
//     (`beginLongReply` / `endLongReply`);
//   * a reconnect keeps the retry budget and skips refused files.
//
// The REAL attachment block is cut out of AddInsurance.js and run in a vm
// with a fake DOM, a fake socket and fake timers (like presenceSend.test.cjs).
//
// Run with:  node test/client/attachmentPreview.test.cjs   (or: npm test)

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.join(__dirname, "..", "..");
const ADD_JS = path.join(ROOT, "renderer", "AddInsurance", "AddInsurance.js");

function slice(src, startMarker, endMarker, file) {
  const start = src.indexOf(startMarker);
  const end = start < 0 ? -1 : src.indexOf(endMarker, start);
  if (start < 0 || end < 0) {
    throw new Error(`Could not locate the attachment block in ${file} (moved?)`);
  }
  return src.slice(start, end);
}

const addSrc = fs.readFileSync(ADD_JS, "utf8");
// The whole attachment block: identification, timers, progress, failures,
// previews, the request queue and the right-click helpers.
const attachmentBlock = slice(
  addSrc,
  "const emailAttachmentEntries = new Map();",
  "function emailSubject(email) {",
  "AddInsurance.js"
);
// Reconnect recovery + the get_attachment reply handler.
const replyBlock = slice(
  addSrc,
  "function retryPendingAttachments() {",
  "function setupEmailSocket() {",
  "AddInsurance.js"
);
// The PDF helpers the request panel uses live in requestMessages.js.
const REQUEST_JS = fs
  .readFileSync(path.join(ROOT, "renderer", "requestMessages.js"), "utf8")
  .replace(/\r\n/g, "\n");
const pdfDocBlock = slice(
  REQUEST_JS,
  "const REQUEST_IMAGE_EXTENSIONS = [",
  "/**\n * The mime type to build a picture's data URL with",
  "requestMessages.js"
);

let passed = 0;
let failed = 0;
function check(name, fn) {
  try {
    fn();
    passed++;
    console.log("  PASS  " + name);
  } catch (err) {
    failed++;
    console.log("  FAIL  " + name);
    console.log("        " + (err && err.message ? err.message : err));
  }
}
function eq(actual, expected, label) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${label}: expected ${e}, got ${a}`);
}
function ok(cond, label) {
  if (!cond) throw new Error(label || "expected truthy");
}

function makeClassList(initial) {
  const set = new Set(String(initial || "").split(/\s+/).filter(Boolean));
  return {
    add: (...names) => names.forEach((n) => set.add(n)),
    remove: (...names) => names.forEach((n) => set.delete(n)),
    toggle: (name, force) => {
      const on = force === undefined ? !set.has(name) : Boolean(force);
      if (on) set.add(name);
      else set.delete(name);
      return on;
    },
    contains: (name) => set.has(name),
    _set: set,
  };
}

/** A tiny DOM element: children, classList, listeners, click-free. */
function makeEl(tag, text, attrs = {}) {
  const element = {
    tagName: String(tag || "").toUpperCase(),
    textContent: text == null ? "" : String(text),
    alt: "",
    src: "",
    title: "",
    disabled: false,
    dataset: {},
    style: {},
    children: [],
    parentNode: null,
    className: (attrs && attrs.class) || "",
    classList: makeClassList(attrs && attrs.class),
    addEventListener: () => {},
    appendChild(child) {
      child.parentNode = this;
      this.children.push(child);
      return child;
    },
    insertBefore(child, ref) {
      child.parentNode = this;
      const i = this.children.indexOf(ref);
      if (i < 0) this.children.push(child);
      else this.children.splice(i, 0, child);
      return child;
    },
    replaceChild(next, old) {
      const i = this.children.indexOf(old);
      if (i >= 0) {
        old.parentNode = null;
        next.parentNode = this;
        this.children[i] = next;
      }
      return old;
    },
    replaceWith(next) {
      if (this.parentNode) this.parentNode.replaceChild(next, this);
    },
    remove() {
      if (!this.parentNode) return;
      const i = this.parentNode.children.indexOf(this);
      if (i >= 0) this.parentNode.children.splice(i, 1);
      this.parentNode = null;
    },
    querySelector: () => null,
  };
  Object.defineProperty(element, "firstChild", {
    get() {
      return this.children[0] || null;
    },
  });
  return element;
}

const PDF_BASE64 = Buffer.from("%PDF-1.4 sample pdf bytes").toString("base64");
const PREVIEW_BASE64 = Buffer.from("jpeg-preview-bytes").toString("base64");
const PREVIEW = {
  mimeType: "image/jpeg",
  base64: PREVIEW_BASE64,
  width: 1653,
  height: 2339,
  pages: 2,
};

function createPage() {
  const state = { timers: new Map(), timerSeq: 1, toasts: [], menus: [] };

  function setTimer(fn) {
    const id = state.timerSeq++;
    state.timers.set(id, { fn });
    return id;
  }
  function clearTimer(id) {
    state.timers.delete(id);
  }

  const socket = {
    ready: true,
    sends: [],
    begins: 0,
    ends: 0,
    isReady() {
      return this.ready;
    },
    send(obj) {
      this.sends.push(obj);
    },
    beginLongReply() {
      this.begins += 1;
    },
    endLongReply() {
      this.ends += 1;
    },
  };

  const ctx = {
    console: { log: () => {}, warn: () => {}, error: () => {} },
    JSON,
    Math,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Set,
    Map,
    Error,
    Promise,
    Date,
    setTimeout: setTimer,
    clearTimeout: clearTimer,
    setInterval: setTimer,
    clearInterval: clearTimer,
    el: makeEl,
    t: (key) => key,
    fmt: (template, vars) => template + JSON.stringify(vars || {}),
    attachmentProgressPercent: (size, elapsed, done) => (done ? 100 : 40),
    reportError: () => {},
    toast: (message, kind) => state.toasts.push({ message, kind }),
    emailSocket: socket,
    PendingEmail: { messageId: "m1" },
    certificatePicking: false,
    dataUrlAttachment: () => null,
    attachmentContextMenu: (file) => state.menus.push(file),
    trackCtrlCursor: () => {},
    applyCertificateMarks: () => {},
    openImageViewer: () => {},
    openImageExternal: () => {},
    selectCertificate: () => {},
    window: {},
    document: {},
  };
  vm.createContext(ctx);
  vm.runInContext(
    attachmentBlock +
      "\n" +
      replyBlock +
      "\n" +
      pdfDocBlock +
      "\nthis.__api = { emailAttachmentEntries, isPdfAttachment, isImageAttachment," +
      " attachmentDeliveryName, attachmentDeliveredMime, emailAttachmentMenuFile," +
      " showAttachmentImage, requestAttachment, handleAttachmentReply," +
      " retryPendingAttachments, pauseInFlightAttachments, giveUpOnAttachment," +
      " requestDocumentIsPdf };\n",
    ctx,
    { filename: "AddInsurance.js#attachments" }
  );
  return { ctx, api: ctx.__api, socket, state };
}

function pdfEntry(page, id = "att-1") {
  const { ctx, api } = page;
  const wrap = ctx.el("div", null, { class: "email-attachment" });
  const tile = ctx.el("button", "PDF", {
    class: "attachment-file attachment-loading",
  });
  wrap.appendChild(tile);
  const printBtn = ctx.el("button", "Print", {});
  printBtn.disabled = true;
  wrap.appendChild(printBtn);
  const entry = {
    tile,
    att: { id, filename: "scan.pdf", mimeType: "application/pdf", size: 2000 },
    messageId: "m1",
    wrap,
    preview: null,
    img: null,
    requested: false,
    attempts: 0,
    gaveUp: false,
    timer: null,
    retryTimer: null,
    base64: null,
    printBtn,
    deliveredMime: null,
    longReply: false,
    permanent: false,
    tooLarge: false,
    note: null,
  };
  api.emailAttachmentEntries.set(id, entry);
  return entry;
}

function imageEntry(page, id = "img-1") {
  const { ctx, api } = page;
  const wrap = ctx.el("div", null, { class: "email-attachment" });
  const preview = ctx.el("div", null, { class: "attachment-preview" });
  const img = ctx.el("img");
  preview.appendChild(img);
  wrap.appendChild(preview);
  const progress = {
    el: ctx.el("div", null, { class: "attachment-progress" }),
    label: ctx.el("span"),
    fill: ctx.el("div"),
  };
  const entry = {
    img,
    att: { id, filename: "photo.jpg", mimeType: "image/jpeg", size: 2000 },
    messageId: "m1",
    wrap,
    preview,
    progress,
    fallback: null,
    requested: false,
    attempts: 0,
    gaveUp: false,
    timer: null,
    retryTimer: null,
    progressTimer: null,
    progressHideTimer: null,
    progressStartedAt: 0,
    base64: null,
    printBtn: null,
    deliveredMime: null,
    longReply: false,
    permanent: false,
    tooLarge: false,
    note: null,
  };
  api.emailAttachmentEntries.set(id, entry);
  return entry;
}


console.log("email attachments: PDF previews, retries, long replies");

check("isPdfAttachment recognises a PDF by mime type or file name", () => {
  const page = createPage();
  const api = page.api;
  ok(api.isPdfAttachment({ mimeType: "application/pdf" }), "mime type");
  ok(api.isPdfAttachment({ filename: "scan.PDF" }), "file name");
  ok(!api.isPdfAttachment({ mimeType: "image/jpeg", filename: "a.jpg" }), "a photo is not a PDF");
  ok(!api.isPdfAttachment(null), "null");
  ok(api.requestDocumentIsPdf({ filename: "x.pdf" }), "a request document PDF");
});

check("requesting a PDF sends get_attachment and marks the socket busy", () => {
  const page = createPage();
  const entry = pdfEntry(page);
  page.api.requestAttachment(entry);
  eq(
    page.socket.sends,
    [{ type: "get_attachment", messageId: "m1", id: "att-1" }],
    "sent get_attachment"
  );
  eq(page.socket.begins, 1, "the socket knows one long reply is outstanding");
  eq(page.socket.ends, 0, "not ended yet");
  eq(entry.inFlight, true, "in flight");
});

check("a PDF reply is the rendered picture, and that picture is what prints/opens", () => {
  const page = createPage();
  const entry = pdfEntry(page);
  page.api.requestAttachment(entry);
  page.api.handleAttachmentReply({
    id: "att-1",
    ok: true,
    base64: PREVIEW_BASE64,
    mimeType: "image/jpeg",
    rendered: true,
    sentSize: PREVIEW_BASE64.length,
    size: 2000,
  });
  eq(page.socket.ends, 1, "the long reply is over");
  eq(entry.tile, null, "the tile gave way to the picture");
  ok(entry.img, "a picture is shown");
  eq(entry.img.src, `data:image/jpeg;base64,${PREVIEW_BASE64}`, "the picture data URL");
  eq(entry.base64, PREVIEW_BASE64, "the delivered picture's bytes are the attachment");
  eq(entry.deliveredMime, "image/jpeg", "delivered as a picture");
  eq(entry.printBtn.disabled, false, "the Print button is enabled");
  eq(entry.inFlight, false, "not in flight any more");
  ok(entry.wrap.children.includes(entry.preview), "the preview sits in the card");
  // Print / menu / open all act on the delivered picture, named as the image
  // it really is (a "scan.pdf" that holds JPEG bytes is never handed over).
  eq(
    page.api.emailAttachmentMenuFile(entry),
    { filename: "scan.jpg", mimeType: "image/jpeg", base64: PREVIEW_BASE64 },
    "the menu file is the picture"
  );
  eq(page.api.attachmentDeliveredMime(entry), "image/jpeg", "delivered mime");
  eq(page.api.attachmentDeliveryName("scan.pdf", "image/jpeg"), "scan.jpg", "name");
  eq(page.api.attachmentDeliveryName("photo.png", "image/jpeg"), "photo.png", "kept");
});

check("a PDF whose card has a generic mime type still gets the picture", () => {
  const page = createPage();
  const entry = pdfEntry(page, "att-9");
  entry.att = { id: "att-9", filename: "scan", mimeType: "application/octet-stream", size: 2000 };
  page.api.requestAttachment(entry);
  page.api.handleAttachmentReply({
    id: "att-9",
    ok: true,
    base64: PREVIEW_BASE64,
    mimeType: "image/jpeg",
    rendered: true,
  });
  ok(entry.img, "a picture is shown");
  eq(entry.img.src, `data:image/jpeg;base64,${PREVIEW_BASE64}`, "picture src");
  eq(entry.base64, PREVIEW_BASE64, "the picture bytes are the attachment");
  eq(page.api.attachmentDeliveryName("scan", "image/jpeg"), "scan.jpg", "name without extension");
});

check("a PDF the server could not render gives up at once", () => {
  const page = createPage();
  const entry = pdfEntry(page);
  page.api.requestAttachment(entry);
  page.api.handleAttachmentReply({
    id: "att-1",
    ok: false,
    failed: true,
    error: "Could not render the PDF",
  });
  eq(entry.gaveUp, true, "gave up");
  eq(entry.permanent, true, "never asked again");
  eq(entry.tile.disabled, true, "the tile is disabled");
  eq(entry.retryTimer, null, "no retry is scheduled");
  eq(entry.base64, null, "no file to open");
});

check("an older server's PDF bytes + preview still show the picture", () => {
  const page = createPage();
  const entry = pdfEntry(page);
  page.api.requestAttachment(entry);
  page.api.handleAttachmentReply({
    id: "att-1",
    ok: true,
    base64: PDF_BASE64,
    mimeType: "application/pdf",
    preview: PREVIEW,
  });
  ok(entry.img, "a picture is shown from the preview");
  eq(entry.img.src, `data:image/jpeg;base64,${PREVIEW_BASE64}`, "preview src");
  eq(entry.base64, PDF_BASE64, "that server delivered the PDF itself");
  eq(
    page.api.emailAttachmentMenuFile(entry),
    { filename: "scan.pdf", mimeType: "application/pdf", base64: PDF_BASE64 },
    "so the menu acts on the PDF"
  );
});

check("a non-image reply without a picture stays the file tile", () => {
  const page = createPage();
  const entry = pdfEntry(page);
  page.api.requestAttachment(entry);
  page.api.handleAttachmentReply({
    id: "att-1",
    ok: true,
    base64: PDF_BASE64,
    mimeType: "application/pdf",
  });
  ok(entry.tile, "the tile stays");
  eq(entry.img, null, "no picture");
  eq(entry.base64, PDF_BASE64, "bytes stored for opening the file");
  eq(entry.tile.disabled, false, "tile enabled");
  eq(entry.tile.classList.contains("attachment-loading"), false, "spinner off");
});

check("a too-large PDF shows its preview and is never asked for again", () => {
  const page = createPage();
  const entry = pdfEntry(page);
  page.api.requestAttachment(entry);
  page.api.handleAttachmentReply({
    id: "att-1",
    ok: false,
    tooLarge: true,
    base64: null,
    mimeType: "application/pdf",
    preview: PREVIEW,
  });
  ok(entry.img, "the preview picture is shown");
  eq(entry.img.src, `data:image/jpeg;base64,${PREVIEW_BASE64}`, "preview src");
  eq(entry.permanent, true, "permanent");
  eq(entry.tooLarge, true, "too large");
  eq(entry.printBtn.disabled, true, "Print stays disabled");
  ok(
    entry.note && entry.note.textContent === "email.downloadTooLarge",
    "a note explains it"
  );

  const sendsBefore = page.socket.sends.length;
  page.api.requestAttachment(entry);
  page.api.retryPendingAttachments();
  eq(page.socket.sends.length, sendsBefore, "no further request is sent");
});

check("a server error is labelled as a failed download and retried", () => {
  const page = createPage();
  const entry = imageEntry(page);
  page.api.requestAttachment(entry);
  page.api.handleAttachmentReply({ id: "img-1", ok: false, error: "Fetch failed" });
  eq(
    entry.progress.label.textContent,
    "email.downloadFailed",
    "the download-failed label, not connection lost"
  );
  eq(entry.inFlight, false, "not in flight");
  ok(entry.retryTimer, "a retry is scheduled");
  eq(entry.attempts, 1, "one attempt counted");
});

check("a dropped socket pauses the downloads that were in flight", () => {
  const page = createPage();
  const entry = imageEntry(page);
  page.api.requestAttachment(entry);
  page.api.pauseInFlightAttachments();
  eq(
    entry.progress.label.textContent,
    "email.downloadRetrying",
    "the connection-lost label"
  );
});

check("a reconnect keeps the retry budget and skips refused files", () => {
  const page = createPage();
  const entry = pdfEntry(page, "att-2");
  entry.attempts = 3;
  const refused = pdfEntry(page, "att-3");
  refused.permanent = true;
  page.api.retryPendingAttachments();
  eq(entry.attempts, 4, "the budget continues across the reconnect");
  eq(refused.attempts, 0, "a refused file is not requested again");
  eq(page.socket.sends.length, 1, "only the pending one was sent");
  eq(page.socket.sends[0].id, "att-2", "the right attachment");
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);

