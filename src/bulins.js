"use strict";
// Bulins border-insurance web form, embedded in the app with a WebContentsView.
//
// Opening an email or a new walk-in insurance used to navigate to the in-app
// AddInsurance form. It now shows the Bulins online platform instead, layered
// over the main window. While the worker fills in and submits the Bulins form
// (and navigates on to the pages it produces), every page is scraped - form
// fields, tables and body text - and persisted so it can later be turned into
// an insurance record for our server.

import { app, WebContentsView } from "electron";
import path from "path";
import fs from "fs";
import {
  OVERLAY_SCRIPT,
  overlayPayload,
  isPortalSavedUrl,
} from "./bulinsFields.js";
import {
  extractInsuranceRecord,
  mergeVisitRecords,
  isPolicyPdfName,
} from "./bulinsScrape.js";

export const BULINS_START_URL =
  "https://online.bulins.bg/ims/tpl/BorderClientStep.isc?instype=border";

// Keep at most this many scrape snapshots on disk.
const MAX_SCRAPE_FILES = 200;

// ---------------------------------------------------------------------------
// Injected into the Bulins page on every load. Runs in the page's main world
// and returns a JSON-serialisable snapshot. It is deliberately defensive so a
// page we do not control can never break the flow.
// ---------------------------------------------------------------------------
const SCRAPE_SCRIPT = String.raw`
(() => {
  try {
    var str = function (v) { return String(v == null ? "" : v).replace(/\s+/g, " ").trim(); };

    var inputs = [];
    var nodes = document.querySelectorAll("input, select, textarea");
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      if (el.type === "hidden") continue;
      var selectedText = "";
      if (el.tagName === "SELECT") {
        var opt = el.options[el.selectedIndex];
        if (opt) selectedText = str(opt.text || opt.value);
      }
      var state = "";
      if (el.tagName === "INPUT" && (el.type === "checkbox" || el.type === "radio")) {
        state = el.checked ? "checked" : "";
      }
      var label = "";
      if (el.id) {
        var lab = document.querySelector('label[for="' + el.id + '"]');
        if (lab) label = str(lab.innerText || lab.textContent);
      }
      if (!label && el.closest) {
        var wrap = el.closest("label");
        if (wrap) label = str(wrap.innerText || wrap.textContent);
      }
      // The portal also prints its labels as plain text in the same table cell,
      // with no <label> element: keep that text too, so a field like "Период:"
      // can still be found.
      var near = "";
      if (el.closest) {
        var holder = el.closest("td, th, li, p");
        if (holder) near = str(holder.innerText || holder.textContent).slice(0, 200);
      }
      inputs.push({
        tag: el.tagName.toLowerCase(),
        type: el.type || "",
        name: el.name || "",
        id: el.id || "",
        label: label,
        near: near,
        value: el.value || "",
        selectedText: selectedText,
        state: state,
        placeholder: el.placeholder || ""
      });
    }

    var tables = [];
    var tNodes = document.querySelectorAll("table");
    for (var j = 0; j < tNodes.length; j++) {
      var rows = [];
      var trs = tNodes[j].querySelectorAll("tr");
      for (var k = 0; k < trs.length; k++) {
        var cells = [];
        var tds = trs[k].querySelectorAll("th, td");
        for (var m = 0; m < tds.length; m++) {
          var cell = str(tds[m].innerText || tds[m].textContent);
          if (cell) cells.push(cell);
        }
        if (cells.length) rows.push(cells);
      }
      if (rows.length) tables.push(rows);
    }

    return {
      url: location.href,
      title: document.title || "",
      lang: (document.documentElement && document.documentElement.lang) || "",
      inputs: inputs,
      tables: tables,
      bodyText: str(document.body ? (document.body.innerText || document.body.textContent) : "").slice(0, 20000)
    };
  } catch (e) {
    return { url: location.href, error: String((e && e.message) || e) };
  }
})()
`;

// Keyword hints and the record mapping live in ./bulinsScrape.js: the portal's
// own control NAMES are what the price and dates are read from, so the mapping
// is exact instead of a keyword guess (which put a date in the car number and
// the vehicle class in "Otomobil"). The same module is tested with plain Node.

export class BulinsController {
  constructor({ getWindow, onScraped, onClosed, onSavedPage, log }) {
    this.getWindow = getWindow || (() => null);
    this.onScraped = typeof onScraped === "function" ? onScraped : () => {};
    this.onClosed = typeof onClosed === "function" ? onClosed : () => {};
    // Called once per visit, the moment the portal confirms the policy was
    // saved (BorderStatusStep-Save.isc): main starts the walk-in print watch
    // there, so the paper comes out while the worker is still on the site.
    this.onSavedPage =
      typeof onSavedPage === "function" ? onSavedPage : () => {};
    this.log =
      typeof log === "function"
        ? log
        : (tag, message) => console.log(`${tag} ${message}`);
    this.view = null;
    this.isOpen = false;
    // { mode: "email" | "walkin" | "request", email?, request?,
    //   fields?, suspicious?, hint?, scanFile?, nonTurk? }
    this.context = null;
    this.dataDir = path.join(app.getPath("userData"), "bulins-scrapes");
    this.lastSnapshots = [];
    this.overlayUrls = new Set();

    // The visit's own end: issued (the portal saved the policy), completed
    // (the worker pressed "Mark as completed" with both PDFs in hand) and the
    // office's non-Turk tick.
    this.issued = false;
    this.completed = false;
    this.issuedAt = 0;
    this.nonTurk = false;
    // Downloads of this visit. `will-download` is the live Chromium signal; the
    // Desktop watcher feeds the same map (noteDesktopFile), so the completion
    // button can never be stuck on a download Chromium did not report.
    this.downloads = new Map();
    this.requestedUrls = new Set();
    this.seenUrls = new Set();
    this.retriedUrls = new Set();
    this.downloadBound = false;
    this.publishedDownloads = { policy: false, invoice: false };
    // What the worker typed straight into the portal, kept for the visit:
    // moving between the portal's own pages (or back to the form and into the
    // portal again) types it back in. Memory only - never written to disk.
    this.rememberedInputs = new Map();
    // The fields the form supplied on a resumed visit: its value wins over an
    // older remembered one until the worker edits that field in the portal.
    this.formSuppressed = new Set();
    // One close at a time: the renderer's BulinsClose and the injected button
    // can both arrive (see closeWithScrape).
    this.closingPromise = null;
  }

  getState() {
    return {
      open: this.isOpen,
      context: this.context,
      startUrl: BULINS_START_URL,
      lastRecord: this.lastRecord(),
      issued: this.issued,
      completed: this.completed,
      nonTurk: this.nonTurk,
      downloads: this.downloadSummary(),
    };
  }

  // The newest scrape of this session, as our insurance fields.
  lastRecord() {
    for (let i = this.lastSnapshots.length - 1; i >= 0; i -= 1) {
      const record = this.lastSnapshots[i] && this.lastSnapshots[i].record;
      if (record && Object.keys(record).length) return record;
    }
    return {};
  }

  // Every page of the visit folded into one record: the vehicle type comes
  // from VehicleStep and the contract dates from BorderStep, so the newest
  // record alone would lose half of what the app needs.
  visitRecord() {
    return mergeVisitRecords(
      this.lastSnapshots.map((entry) => entry && entry.record)
    );
  }

  // Which of the two PDFs of this visit are already downloaded. A file the
  // watcher accepted counts just like a Chromium download that reported
  // "completed": either source alone is proof enough for the button.
  downloadSummary() {
    const summary = { policy: false, invoice: false, count: 0 };
    for (const entry of this.downloads.values()) {
      if (!entry || !entry.completed) continue;
      if (entry.isPolicy) summary.policy = true;
      else summary.invoice = true;
    }
    summary.count = (summary.policy ? 1 : 0) + (summary.invoice ? 1 : 0);
    return summary;
  }

  // Tell the view what is downloaded, so its "Mark as completed" button can
  // enable itself live. Only a real change is sent.
  publishDownloads() {
    const summary = this.downloadSummary();
    const last = this.publishedDownloads || {};
    if (summary.policy === last.policy && summary.invoice === last.invoice) {
      return summary;
    }
    this.publishedDownloads = summary;
    const wc = this.view && this.view.webContents;
    if (wc && !wc.isDestroyed()) {
      try {
        wc.send("BulinsDownloadState", summary);
      } catch (err) {
        console.error("[Bulins] failed to send the download state:", err);
      }
    }
    return summary;
  }

  // The watcher accepted one of the visit's PDFs (see ScanDesktopPdfsOnce in
  // main.js). This is the second, independent proof that the file is here.
  noteDesktopFile(filename, isPolicy) {
    const name = String(filename || "").trim();
    if (!name) return this.downloadSummary();
    const key = `desktop:${name}`;
    const entry = this.downloads.get(key) || {
      filename: name,
      isPolicy: false,
      completed: false,
      state: "desktop",
    };
    entry.isPolicy = Boolean(isPolicy);
    entry.completed = true;
    this.downloads.set(key, entry);
    this.log(
      "[Bulins]",
      `watcher has "${name}" (${entry.isPolicy ? "policy" : "invoice"}).`
    );
    return this.publishDownloads();
  }

  // The office's non-Turk tick from the portal's client page. It is carried
  // with the flow and applied to the form (and to the auto-save's price).
  setNonTurk(value) {
    this.nonTurk = value === true;
    if (this.context) this.context.nonTurk = this.nonTurk;
    this.log("[Bulins]", `non-Turk: ${this.nonTurk ? "yes" : "no"}`);
    return { ok: true, nonTurk: this.nonTurk };
  }

  /**
   * What the worker typed straight into a portal page (sent by the injected
   * script for the worker's own edits only). Kept by control identity - the
   * portal's stable `name`, then `id`, then the visible label - so the same
   * field is typed back in on the next page, or when the visit is resumed from
   * the form. Memory only: a portal value is never written to disk.
   */
  rememberInputs(list) {
    if (!Array.isArray(list)) return { ok: false };
    for (const raw of list.slice(0, 400)) {
      if (!raw || typeof raw !== "object") continue;
      const key = String(raw.key || "").trim().slice(0, 300);
      if (!key) continue;
      const type = String(raw.type || "").slice(0, 20);
      const record = {
        key,
        name: String(raw.name || "").slice(0, 200),
        id: String(raw.id || "").slice(0, 200),
        tag: String(raw.tag || "").slice(0, 20),
        type,
        label: String(raw.label || "").slice(0, 300),
        value: String(raw.value == null ? "" : raw.value).slice(0, 2000),
        selectedText: String(raw.selectedText || "").slice(0, 500),
        checked: raw.checked === true,
        target: String(raw.target || "").slice(0, 80),
        group: String(raw.group || "").slice(0, 220),
      };
      // A cleared text/select is remembered as such: it must stay empty on the
      // next page even when the form still has an older value for it.
      record.cleared =
        type !== "checkbox" && type !== "radio" && record.value === "";

      // A radio group holds one value: picking another option drops the old
      // entry instead of leaving two answers for the same group.
      if (record.group && record.checked) {
        for (const [oldKey, old] of this.rememberedInputs) {
          if (oldKey !== key && old && old.group === record.group) {
            this.rememberedInputs.delete(oldKey);
          }
        }
      }
      // Re-insert so the newest edit is also the last to be dropped when the
      // map is at its bound.
      this.rememberedInputs.delete(key);
      this.rememberedInputs.set(key, record);
      // The worker's own edit in the portal is newer than the form's value for
      // that target (see the suppression in open()).
      if (record.target) this.formSuppressed.delete(record.target);
    }
    while (this.rememberedInputs.size > 200) {
      const oldest = this.rememberedInputs.keys().next().value;
      if (oldest === undefined) break;
      this.rememberedInputs.delete(oldest);
    }
    return { ok: true, count: this.rememberedInputs.size };
  }

  /** The remembered values a page may type back in (see applyRemembered). */
  rememberedList() {
    const out = [];
    for (const entry of this.rememberedInputs.values()) {
      if (entry.target && this.formSuppressed.has(entry.target)) continue;
      out.push(entry);
    }
    return out;
  }

  // The worker pressed "Mark as completed". Only a visit where the portal
  // confirmed the save AND both PDFs are here may finish.
  complete() {
    if (!this.isOpen) {
      return { ok: false, error: "The Bulins view is not open." };
    }
    if (!this.issued) {
      return {
        ok: false,
        error: "The policy has not been saved on the portal yet.",
      };
    }
    const summary = this.downloadSummary();
    if (summary.count < 2) {
      return {
        ok: false,
        error: `The two PDFs are not downloaded yet (${summary.count}/2).`,
      };
    }
    this.completed = true;
    this.log(
      "[Bulins]",
      `completed by the worker (${summary.count}/2 PDFs downloaded).`
    );
    this.close("completed");
    return { ok: true };
  }

  // Where a PDF from the portal is saved: the Desktop, because that is where
  // the Desktop watcher looks. The policy's name carries its number, so an
  // existing same-named file is replaced rather than suffixed (" (2)" would
  // break extractPolicyNumber); the invoice's upload id is unique.
  downloadTarget(filename) {
    let dir = "";
    try {
      dir = app.getPath("desktop");
    } catch (err) {
      console.error("[Bulins] could not resolve the Desktop:", err);
      return "";
    }
    const safe = path
      .basename(String(filename || "policy.pdf"))
      // Windows refuses these in a name; the portal's own names never carry
      // them, but a broken response must not make the save path fail.
      .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_");
    if (!safe || safe === "." || safe === "..") return "";
    const target = path.join(dir, safe);
    if (isPolicyPdfName(safe) && fs.existsSync(target)) {
      try {
        fs.rmSync(target, { force: true });
      } catch (err) {
        console.error("[Bulins] could not replace the old policy PDF:", err);
      }
    }
    return target;
  }

  // Ask the portal for one of its two PDFs (the overlay found the link on the
  // saved page). downloadURL goes through the session's download manager, so
  // the file is written where handleDownload puts it - no navigation, no
  // "Save as" dialog.
  download(url) {
    const wc = this.view && this.view.webContents;
    if (!wc || wc.isDestroyed()) {
      return { ok: false, error: "The Bulins view is not open." };
    }
    const target = String(url || "").trim();
    if (!/^https?:/i.test(target)) {
      return { ok: false, error: "Not a web address." };
    }
    if (this.requestedUrls.has(target) || this.seenUrls.has(target)) {
      return { ok: true, duplicate: true };
    }
    this.requestedUrls.add(target);
    try {
      wc.downloadURL(target);
    } catch (err) {
      this.requestedUrls.delete(target);
      return { ok: false, error: String((err && err.message) || err) };
    }
    this.log("[Bulins]", `asked the portal for ${target}`);
    return { ok: true };
  }

  // The portal's own "the insurance was successfully saved" page. It is the
  // start of the end of the visit: main starts watching the Desktop for the
  // two PDFs (and printing them for a walk-in) and the page is re-drawn with
  // the "Mark as completed" button.
  handleSavedPage(url) {
    if (this.issued || !isPortalSavedUrl(url)) return;
    this.issued = true;
    this.issuedAt = Date.now();
    this.log(
      "[Bulins]",
      "the portal saved the policy; waiting for the two PDFs."
    );
    try {
      this.onSavedPage({
        mode: this.context && this.context.mode ? this.context.mode : "walkin",
        issuedAt: this.issuedAt,
      });
    } catch (err) {
      console.error("[Bulins] saved-page handler failed:", err);
    }
    this.publishDownloads();
    this.injectOverlay({ fill: false, ready: true });
  }

  // One PDF downloaded by the portal. Everything is written to the Desktop, so
  // the same watcher that reads the numbers and prints the walk-in copies sees
  // it - whatever the machine's default download folder is and whoever
  // clicked the link.
  handleDownload(item) {
    if (!item) return;
    let filename = "policy.pdf";
    try {
      filename = String(item.getFilename() || filename);
    } catch (err) {
      // Keep the fallback name.
    }
    if (path.extname(filename).toLowerCase() !== ".pdf") return;

    let url = "";
    try {
      url = String(item.getURL() || "");
    } catch (err) {
      url = "";
    }
    if (url && this.seenUrls.has(url)) {
      // The worker clicked the link our overlay already asked for (or clicked
      // it twice): the first file is here, a second copy would be printed too.
      try {
        item.cancel();
      } catch (err) {
        // Already gone.
      }
      this.log("[Bulins]", `ignored a duplicate download of "${filename}".`);
      return;
    }
    if (url) this.seenUrls.add(url);

    const isPolicy = isPolicyPdfName(filename);
    // Only the files downloaded AFTER the portal confirmed the save are the
    // issued policy and its payment slip. A preview ("ПРЕГЛЕД") downloaded on
    // an earlier page is still sent to the Desktop (it is the worker's file) but
    // it must never make the completion button light up.
    const counted = this.issued === true;
    const target = this.downloadTarget(filename);
    if (target) {
      try {
        item.setSavePath(target);
      } catch (err) {
        console.error("[Bulins] could not set the download path:", err);
      }
    }

    if (!counted) {
      this.log(
        "[Bulins]",
        `"${filename}" was downloaded before the policy was saved; not counted.`
      );
      return;
    }

    const key = url || `file:${filename}`;
    const entry = {
      url,
      filename,
      isPolicy,
      savePath: target,
      state: "started",
      completed: false,
    };
    this.downloads.set(key, entry);
    this.log(
      "[Bulins]",
      `downloading "${filename}" (${isPolicy ? "policy" : "invoice"}).`
    );

    item.once("done", (_event, state) => {
      entry.state = String(state || "");
      if (state === "completed") {
        try {
          const saved = entry.savePath || item.getSavePath();
          const stat = fs.statSync(saved);
          entry.savePath = saved;
          entry.size = stat.size;
        } catch (err) {
          // The size is only for the log; the file is still there.
        }
        entry.completed = true;
        this.log(
          "[Bulins]",
          `downloaded "${filename}"${entry.size ? ` (${entry.size} bytes)` : ""}.`
        );
        this.publishDownloads();
        return;
      }

      this.log("[Bulins]", `download of "${filename}" ended as "${state}".`);
      if (!url || this.retriedUrls.has(url)) return;
      // One retry: a dropped connection or a stray cancel must not leave the
      // visit without a PDF. The URL leaves `seenUrls` first, or the retry
      // would be treated as a duplicate and cancelled.
      this.retriedUrls.add(url);
      this.seenUrls.delete(url);
      try {
        this.view.webContents.downloadURL(url);
        this.log("[Bulins]", `retrying "${filename}".`);
      } catch (err) {
        console.error("[Bulins] could not retry the download:", err);
      }
    });
  }

  // Open the form for a flow that already did its own checks: the email
  // certificate mode (printed already) and the phone-scanner flow both end here.
  // No bytes are stored - a certificate is printed from the file the broker
  // sent and never kept or sent back (see renderer/AddInsurance).
  start(context) {
    return this.open(context);
  }

  ensureView() {
    const win = this.getWindow();
    if (this.view && !this.view.webContents.isDestroyed()) return this.view;
    if (this.view && win && !win.isDestroyed()) {
      try {
        win.contentView.removeChildView(this.view);
      } catch (err) {
        console.error("[Bulins] failed to remove a stale view:", err);
      }
    }

    this.view = new WebContentsView({
      webPreferences: {
        // A dedicated persistent session keeps the worker logged in to Bulins
        // across app restarts, independent of the app's own session.
        partition: "persist:bulins",
        preload: path.join(app.getAppPath(), "renderer", "bulinsViewPreload.js"),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });

    const wc = this.view.webContents;

    // Any popup / target=_blank link stays inside the same view so navigation
    // (and therefore scraping) is never lost to a separate window.
    wc.setWindowOpenHandler(({ url }) => {
      if (url && /^https?:/i.test(url)) {
        wc.loadURL(url).catch(() => {});
      }
      return { action: "deny" };
    });

    // Every PDF the portal downloads is written to the Desktop and tracked
    // here: that is both what makes the paper come out while the site is still
    // open (the main-process flow watch prints it) and the live signal for the
    // "Mark as completed" button.
    if (!this.downloadBound) {
      this.downloadBound = true;
      try {
        wc.session.on("will-download", (_event, item) =>
          this.handleDownload(item)
        );
      } catch (err) {
        console.error("[Bulins] could not watch the downloads:", err);
      }
    }

    // Every finished page is typed into: moving forward, back, or to a page the
    // portal has redrawn fills its empty inputs again, so the worker never has
    // to retype what the app already knows. A corrected value is non-empty and
    // is never overwritten (see the injected script in ./bulinsFields.js).
    wc.on("did-finish-load", () => {
      // The portal's "policy saved" page is the start of the end of the visit:
      // it starts the walk-in print watch and draws the completion button.
      this.handleSavedPage(wc.getURL());
      this.injectOverlay({ fill: this.hasFillValues(), ready: true });
      this.scrape();
    });
    wc.on("dom-ready", () => {
      // Belt-and-braces: make sure the bar exists even on pages that never
      // report did-finish-load with a usable document. The values are typed
      // only once the document is complete (see did-finish-load), and so are
      // the declaration/country defaults.
      this.injectOverlay({ fill: false, ready: false });
    });
    wc.on("did-navigate", (_event, url) => {
      // The save confirmation is a navigation of its own: detect it before the
      // page finishes loading, so the Desktop watch starts before the two
      // downloads it is waiting for.
      this.handleSavedPage(url);
      this.log("[Bulins]", `navigated to ${url}`);
    });
    wc.on("did-fail-load", (_event, errorCode, errorDescription, url) => {
      console.error(
        `[Bulins] failed to load ${url} (${errorCode}${
          errorDescription ? ": " + errorDescription : ""
        })`
      );
      // The error page can still host the overlay so the worker can return.
      this.injectOverlay({ fill: false, ready: false });
    });
    // Ctrl/Cmd+Shift+B closes the Bulins form - a fallback for pages where the
    // injected button cannot be shown.
    wc.on("before-input-event", (event, input) => {
      if (
        input.type === "keyDown" &&
        (input.control || input.meta) &&
        input.shift &&
        (input.key === "b" || input.key === "B")
      ) {
        event.preventDefault();
        void this.closeWithScrape("shortcut");
      }
    });
    wc.on("render-process-gone", (_event, details) => {
      console.error(
        "[Bulins] renderer gone:",
        (details && details.reason) || "unknown"
      );
    });

    return this.view;
  }

  // True when this flow holds anything to type into the portal. Every page load
  // is filled; there is no per-page ledger, so a page the worker comes back to
  // (or one the portal redraws) is filled again - only its empty inputs.
  hasFillValues() {
    const fields = this.context && this.context.fields;
    return Boolean(fields && Object.keys(fields).length);
  }

  layout() {
    const win = this.getWindow();
    if (!this.view || !win || win.isDestroyed()) return;
    const [width, height] = win.getContentSize();
    this.view.setBounds({
      x: 0,
      y: 0,
      width: Math.max(0, width),
      height: Math.max(0, height),
    });
  }

  open(context) {
    const win = this.getWindow();
    if (!win || win.isDestroyed()) {
      return { ok: false, error: "The main window is not available." };
    }

    this.context =
      context && typeof context === "object" ? context : { mode: "walkin" };
    this.context.nonTurk = this.context.nonTurk === true;

    // A resumed visit (the form sends `resume: true` when it opens the portal
    // again) keeps what the worker typed into the portal before. On a resumed
    // start the form's own values win for the fields it supplies, until the
    // worker edits one of them in the portal (see rememberInputs); a brand-new
    // visit starts with nothing remembered.
    const resumed = this.context.resume === true;
    if (resumed) {
      const fields =
        this.context.fields && typeof this.context.fields === "object"
          ? this.context.fields
          : {};
      this.formSuppressed = new Set(Object.keys(fields));
      // Policy/blanc numbers of an earlier visit must not come back through the
      // remembered values either when this visit issues a new policy.
      if (Array.isArray(this.context.suppressRemembered)) {
        for (const key of this.context.suppressRemembered) {
          if (key) this.formSuppressed.add(String(key));
        }
      }
    } else {
      this.rememberedInputs.clear();
      this.formSuppressed.clear();
    }
    // These only told this method what to do; they are not part of the visit.
    delete this.context.resume;
    delete this.context.suppressRemembered;

    // A new visit: a record from the previous one (the worker went back to the
    // portal from the form) must not come back if this visit produced none -
    // and neither may the previous visit's end state or downloads.
    this.lastSnapshots = [];
    this.issued = false;
    this.completed = false;
    this.issuedAt = 0;
    this.nonTurk = this.context.nonTurk;
    this.downloads = new Map();
    this.requestedUrls = new Set();
    this.seenUrls = new Set();
    this.retriedUrls = new Set();
    this.publishedDownloads = { policy: false, invoice: false };

    const view = this.ensureView();
    if (!this.isOpen) {
      win.contentView.addChildView(view);
      this.isOpen = true;
      if (!this.resizeBound) {
        this.resizeBound = true;
        win.on("resize", () => this.layout());
      }
    }

    this.layout();
    view.webContents.loadURL(BULINS_START_URL).catch((err) => {
      console.error("[Bulins] failed to open the start page:", err);
    });
    view.webContents.focus();
    console.log(`[Bulins] opened in ${this.context.mode || "walkin"} mode`);
    return { ok: true };
  }

  close(reason) {
    if (!this.isOpen) return;
    const win = this.getWindow();
    this.isOpen = false;
    if (win && !win.isDestroyed()) {
      try {
        win.contentView.removeChildView(this.view);
      } catch (err) {
        console.error("[Bulins] failed to remove the view:", err);
      }
    }
    // The page under the view decides what happens next (the form, the request
    // lease, the scan file), so it gets the context back with what the form
    // itself produced: every page of the visit folded into one record, whether
    // the portal confirmed the save, and the office's non-Turk tick.
    const context = { ...(this.context || {}) };
    context.record = this.visitRecord();
    context.issued = this.issued;
    context.completed = this.completed;
    context.nonTurk = this.nonTurk;
    this.context = null;
    this.log(
      "[Bulins]",
      `closed (${reason || "user"}${context.completed ? ", completed" : ""}).`
    );
    this.onClosed(context);
    // A saved/completed policy ends this visit for good: the next open is a new
    // customer and must not inherit the remembered portal values.
    if (this.issued || this.completed) {
      this.rememberedInputs.clear();
      this.formSuppressed.clear();
    }
  }

  /**
   * Close the visit, reading the current page one last time. `close()` reports
   * the pages that finished loading; a value typed on the page the worker is
   * leaving right now (client name, address, a corrected number) would
   * otherwise never reach the form. The read is bounded so a stuck page cannot
   * hold the close.
   */
  async closeWithScrape(reason) {
    if (!this.isOpen) {
      return { ok: false, error: "The Bulins view is not open." };
    }
    if (this.closingPromise) return this.closingPromise;
    this.closingPromise = (async () => {
      try {
        await Promise.race([
          this.scrape(),
          new Promise((resolve) => setTimeout(resolve, 1200)),
        ]);
      } catch (err) {
        console.error("[Bulins] the final scrape failed:", err);
      }
      try {
        this.close(reason);
      } catch (err) {
        console.error("[Bulins] the close after the final scrape failed:", err);
      }
      return { ok: true };
    })();
    try {
      return await this.closingPromise;
    } finally {
      this.closingPromise = null;
    }
  }

  // The overlay injected into every page: the back button sits top-left like
  // the in-app form's own header, the info toggle/panel top-right (collapsed
  // for broker requests), and fixed page arrows sit bottom-right. The
  // declaration and country defaults are in ./bulinsFields.js. Values are
  // typed into the page's own empty inputs on every load of every page, so
  // moving around never means retyping and the worker just checks them; a value
  // that does not look like what its field expects is outlined in orange (never
  // filled with an amber background); the rest are left exactly as the page drew
  // them.
  injectOverlay({ fill = false, ready = false } = {}) {
    const wc = this.view && this.view.webContents;
    if (!wc || wc.isDestroyed()) return;

    const payload = overlayPayload(this.context || {}, {
      fill,
      ready,
      issued: this.issued,
      downloads: this.downloadSummary(),
      remembered: this.rememberedList(),
    });
    wc.executeJavaScript(
      // A replacer function, not a replacement string: the payload now carries
      // text the worker typed, and "$&"-like sequences in it must stay literal.
      OVERLAY_SCRIPT.replace("__PAYLOAD__", () => JSON.stringify(payload)),
      true
    ).catch(() => {});
  }

  async scrape() {
    const wc = this.view && this.view.webContents;
    if (!wc || wc.isDestroyed()) return null;

    let snapshot;
    try {
      snapshot = await wc.executeJavaScript(SCRAPE_SCRIPT, true);
    } catch (err) {
      console.error("[Bulins] scrape failed:", err);
      return null;
    }
    if (!snapshot || typeof snapshot !== "object") return null;

    const record = extractInsuranceRecord(snapshot);
    // Only the mapped fields and the page's identity are kept. The raw snapshot
    // would carry every value on the page - the price included - and nothing
    // reads it, so it is neither stored nor written to disk.
    const entry = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      capturedAt: new Date().toISOString(),
      mode: this.context && this.context.mode ? this.context.mode : "walkin",
      emailFrom:
        this.context && this.context.email && this.context.email.from
          ? this.context.email.from
          : "",
      messageId:
        this.context && this.context.email && this.context.email.messageId
          ? this.context.email.messageId
          : null,
      url: snapshot.url || "",
      title: snapshot.title || "",
      record,
    };

    await this.persist(entry);
    this.lastSnapshots.push(entry);
    while (this.lastSnapshots.length > 20) this.lastSnapshots.shift();
    this.onScraped(entry);

    const filled = Object.keys(record).filter((k) => record[k]).length;
    console.log(`[Bulins] scraped ${filled} field(s) from ${entry.url}`);
    return entry;
  }

  async persist(entry) {
    try {
      await fs.promises.mkdir(this.dataDir, { recursive: true });
      const file = path.join(this.dataDir, `${entry.id}.json`);
      // An explicit shape, so a field added to the entry later can never leak a
      // price (or the raw page) onto the disk by accident.
      const saved = {
        id: entry.id,
        capturedAt: entry.capturedAt,
        mode: entry.mode,
        emailFrom: entry.emailFrom,
        messageId: entry.messageId,
        url: entry.url,
        title: entry.title,
        record: entry.record,
      };
      await fs.promises.writeFile(file, JSON.stringify(saved, null, 2), "utf8");

      // Bound the on-disk history: older snapshots are dropped first.
      const files = (await fs.promises.readdir(this.dataDir))
        .filter((n) => n.endsWith(".json"))
        .sort();
      while (files.length > MAX_SCRAPE_FILES) {
        const oldest = files.shift();
        await fs.promises.unlink(path.join(this.dataDir, oldest)).catch(() => {});
      }
    } catch (err) {
      console.error("[Bulins] failed to persist a scrape:", err);
    }
  }

  async listScrapes(limit = 50) {
    const count = Math.min(Math.max(Number(limit) || 50, 1), 200);
    try {
      const files = (await fs.promises.readdir(this.dataDir))
        .filter((n) => n.endsWith(".json"))
        .sort()
        .reverse();
      const out = [];
      for (const name of files.slice(0, count)) {
        try {
          const raw = JSON.parse(
            await fs.promises.readFile(path.join(this.dataDir, name), "utf8")
          );
          out.push({
            id: raw.id,
            capturedAt: raw.capturedAt,
            mode: raw.mode,
            url: raw.url,
            title: raw.title,
            record: raw.record,
            emailFrom: raw.emailFrom,
            messageId: raw.messageId,
          });
        } catch {
          // Skip corrupt files.
        }
      }
      return out;
    } catch {
      return [];
    }
  }
}
