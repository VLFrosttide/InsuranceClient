"use strict";
// Bulins border-insurance web form, embedded in the app with a WebContentsView.
//
// Opening an email or a new walk-in insurance used to navigate to the in-app
// AddInsurance form. It now shows the Bulins online platform instead, layered
// over the main window. While the worker fills in and submits the Bulins form
// (and navigates on to the pages it produces), every page is scraped - form
// fields, tables and body text - and persisted so it can later be turned into
// an insurance record for our server.

import { app, safeStorage, WebContentsView } from "electron";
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
  mergeRememberedInputs,
  isPolicyPdfName,
} from "./bulinsScrape.js";
import { pdfSignature } from "./desktopPdfWatch.js";
import {
  BULINS_SESSION_MS,
  isBulinsAuthCookie,
  isBulinsLoginUrl,
  isBulinsPageUrl,
  sessionCookieSetDetails,
  sessionExpiresAt,
} from "./bulinsSession.js";
import { BulinsCredentialStore } from "./bulinsCredentials.js";
import { BulinsOwnerStore, normalizeOwner } from "./bulinsOwner.js";
import { chargeForRecord } from "./bulinsPrice.js";
import {
  normalizeSeries,
  sanitizeSeriesStore,
  seriesForBranch,
  setSeriesForBranch,
} from "./bulinsSeries.js";
import {
  addSuggestion as addSuggestionToList,
  emptySuggestionStore,
  normalizeSuggestionValue,
  sanitizeSuggestionStore,
  suggestionKindForTarget,
} from "./bulinsSuggestions.js";

export const BULINS_START_URL =
  "https://online.bulins.bg/ims/tpl/BorderClientStep.isc?instype=border";

// The portal's own form steps live under /ims/tpl/ (BorderClientStep,
// VehicleStep, BorderStatusStep-Save, ...). Anything else on the portal is its
// menu: the login returns to /ims/home/index.isc, NOT to the form the visit
// asked for (see openAutonomousForm below).
const BULINS_FORM_URL_PATTERN = /\/ims\/tpl\//i;

// An autonomous (kiosk) visit completes itself this long after both PDFs have
// arrived and no error is left unresolved (see maybeAutoComplete below).
const AUTONOMOUS_AUTO_COMPLETE_MS = 1200;

// The kiosk's own Bulins login never expires: its portal cookies are re-set
// this far ahead on every page load (see keepAutonomousLoginCookies).
const AUTONOMOUS_LOGIN_COOKIE_MS = 365 * 24 * 60 * 60 * 1000;

// An autonomous (kiosk) visit must never leave the customer on a blank or stuck
// view: a page that does not finish loading, or a login page that never moves
// on (the automatic login could not be submitted), ends the visit so the kiosk
// shows its error / login screen and the scan can be tried again.
const AUTONOMOUS_PAGE_LOAD_TIMEOUT_MS = 30000;
const AUTONOMOUS_LOGIN_TIMEOUT_MS = 20000;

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
  constructor({
    getWindow,
    getSession,
    onScraped,
    onClosed,
    onSavedPage,
    onVisitPdf,
    onErrors,
    log,
    onOverlayState,
    // F12 inside an autonomous (kiosk) visit toggles the kiosk window's full
    // screen. main.js supplies it; a non-autonomous visit never calls it.
    onToggleFullScreen,
    // The kiosk's own Bulins login (never expires; see
    // ./autonomousCredentials.js). main.js supplies the getter; only an
    // autonomous visit reads it.
    getAutonomousCredentials,
  }) {
    this.getWindow = getWindow || (() => null);
    // The session that holds the portal's cookies (persist:bulins). The view
    // provides it while open; main.js also passes it so the login can be cleared
    // on an account switch even when the view was never opened.
    this.getBulinsSession =
      typeof getSession === "function"
        ? getSession
        : () => {
            const wc = this.view && this.view.webContents;
            return wc && !wc.isDestroyed() ? wc.session : null;
          };
    this.onScraped = typeof onScraped === "function" ? onScraped : () => {};
    this.onClosed = typeof onClosed === "function" ? onClosed : () => {};
    this.onVisitPdf = onVisitPdf || (() => false);
    // Called once per visit, the moment the portal confirms the policy was
    // saved (BorderStatusStep-Save.isc): main starts the walk-in print watch
    // there, so the paper comes out while the worker is still on the site.
    this.onSavedPage =
      typeof onSavedPage === "function" ? onSavedPage : () => {};
    // The visit's error list (see noteError): broadcast to the app's pages so
    // the form shows the same errors the portal page does.
    this.onErrors = typeof onErrors === "function" ? onErrors : () => {};
    // The rows/ticks the flow-info window mirrors after every fill pass and
    // non-Turk change (email and broker-request visits only; a walk-in has
    // its panel in the page).
    this.onOverlayState =
      typeof onOverlayState === "function" ? onOverlayState : () => {};
    this.onToggleFullScreen =
      typeof onToggleFullScreen === "function" ? onToggleFullScreen : null;
    this.getAutonomousCredentials =
      typeof getAutonomousCredentials === "function"
        ? getAutonomousCredentials
        : () => null;
    this.log =
      typeof log === "function"
        ? log
        : (tag, message) => console.log(`${tag} ${message}`);
    this.view = null;
    this.isOpen = false;
    // True while the view is actually a child of the host window's contentView.
    // A kiosk visit loads its first portal page before the view is attached (the
    // kiosk page keeps showing "Preparing your form…" meanwhile), see attachOnReady.
    this.attached = false;
    // { mode: "email" | "walkin" | "request", email?, request?,
    //   fields?, suspicious?, hint?, scanFile?, nonTurk? }
    this.context = null;
    this.dataDir = path.join(app.getPath("userData"), "bulins-scrapes");
    this.lastSnapshots = [];
    this.overlayUrls = new Set();
    // The page the visit is on, so "Bulins →" can return to the same step
    // instead of starting a second server-side draft.
    this.visitId = "";
    this.lastPageUrl = "";
    // Errors the portal itself shows (the .NET "Object reference..." page) are
    // written here, with the URL, so the next occurrence can be traced.
    this.errorLogPath = path.join(app.getPath("userData"), "bulins-errors.log");
    this.reportedPageErrors = new Set();
    // Everything that went wrong in this visit (see noteError): the portal's
    // own .NET error page, a page that did not load, a PDF that did not
    // download, a number that did not fit its box, a policy the portal saved
    // without a policy number. Drawn in the portal page's error box, listed on
    // the form (which asks before saving with one unresolved), and written to
    // bulins-errors.log.
    this.errors = [];
    this.errorSeq = 0;
    // Client names/addresses the worker entered before (this PC only).
    this.suggestionsFile = path.join(
      app.getPath("userData"),
      "bulins-suggestions.json"
    );
    this.suggestions = this.loadSuggestions();
    // The blank series last used at each branch (the portal's "Серия:").
    this.seriesFile = path.join(
      app.getPath("userData"),
      "bulins-series.json"
    );
    this.seriesStore = this.loadSeries();
    // The branch's walk-in tariff, fetched by the dashboard while the portal
    // opens (see renderer/WorkPage). The banner prices the customer from it.
    this.pricing = null;
    this.tryPricing = null;
    this.branch = "";
    // What the worker chose to collect on the saved page. Cash until changed.
    this.paymentType = "Cash";
    // The encrypted Bulins login, valid for 12 hours from the first manual
    // login. safeStorage is wired here; without it no password is stored.
    this.credentialStore = new BulinsCredentialStore({
      file: path.join(app.getPath("userData"), "bulins-credentials.json"),
      seal: (text) => {
        if (!safeStorage.isEncryptionAvailable()) {
          throw new Error("safeStorage is not available");
        }
        return safeStorage.encryptString(String(text)).toString("base64");
      },
      unseal: (payload) =>
        safeStorage.decryptString(Buffer.from(String(payload), "base64")),
    });
    // Which desktop account the stored pair belongs to. A different account
    // signing in on this PC removes the pair (and the portal's cookies), so one
    // worker never inherits another's 12-hour login (see bindClientUser).
    this.ownerStore = new BulinsOwnerStore({
      file: path.join(app.getPath("userData"), "bulins-owner.json"),
    });
    this.pendingCredentials = null;
    this.pendingCredentialTimer = null;
    this.autoLoginAttempts = 0;
    this.autoLoginFailed = false;
    this.credentialExpiryTimer = null;
    this.scrapeTimer = null;
    // A manual login submitted in this run, before it is stored.
    this.pendingLoginStartedAt = 0;
    // A login that was never captured still gets one 12-hour window per run.
    this.sessionFallbackStartedAt = 0;
    // The window start whose auth cookies were already removed, so the removal
    // is not repeated/logged on every page load.
    this.authCookiesClearedFor = 0;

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
    // The hosted window (the app's main window, or the autonomous kiosk) and
    // its resize listener, so moving a visit to another window rebinds it.
    this.resizeWindow = null;
    this.resizeHandler = null;
    // Autonomous visits complete themselves once both PDFs are here (see
    // maybeAutoComplete); the timer is cleared when the visit ends.
    this.autoCompleteTimer = null;
    // Autonomous-visit watchdogs: a page that never finishes loading, and a
    // login page the automatic login never leaves (see open / handleLoginState).
    this.loadWatch = null;
    this.loginWatch = null;
    // True once the current portal document has finished loading
    // (did-finish-load). The overlay's side passes - a new price, the error
    // list, the saved page - wait for it: re-injecting into a page that is
    // still building tears the kiosk wizard down and builds it again, so the
    // preparing screen flickered a few times while a slow page loaded (see
    // overlayRefreshAllowed).
    this.pageLoaded = false;
    // When the page that is loading now was asked for: the navigation's own
    // start (a link/postback in the portal, or open()) and the last page start
    // that was logged. Every portal page logs how long the portal took to
    // answer (dom-ready, did-finish-load) into network.log, so a slow step -
    // the policy page's save, which issues the policy and its two PDFs on
    // Bulins' server - can be told from a slow app (see logPageTiming).
    this.pageAskAt = 0;
    this.pageNavAt = 0;
    this.pagePrevDoneAt = 0;
    // How many times this visit opened the border form after an automatic
    // login (see openAutonomousForm): a bounded count, never a redirect loop.
    this.autonomousFormNav = 0;
  }

  // One line in the app's network log for a portal page's own timings: when the
  // document began (did-navigate), when it was parsed (dom-ready) and when it
  // was complete (did-finish-load), plus the time since the previous page was
  // complete. The kiosk's "Preparing…" screen stays up for exactly that time,
  // so a long wait can be pinned on the portal's own answer (its step being
  // saved, the policy and its two PDFs being drawn) instead of the app.
  logPageTiming(stage, detail) {
    const now = Date.now();
    const since = (at) => (at ? ` +${now - at} ms` : " +? ms");
    const base = this.pagePrevDoneAt || this.pageAskAt;
    this.log(
      "[Bulins]",
      `${stage}${detail ? ` (${detail})` : ""}:${since(this.pageNavAt)} after the document began,` +
        `${since(base)} after the previous page was complete.`
    );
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
      paymentType: this.paymentType,
      branch: this.branch,
      downloads: this.downloadSummary(),
      errors: this.errorList(),
    };
  }

  // -------------------------------------------------------------------------
  // The visit's errors
  // -------------------------------------------------------------------------
  /** The errors of this visit, since the oldest retained one (copies). */
  errorList() {
    return this.errors.map((entry) => ({ ...entry }));
  }

  // Store one error (a copy) and return `{ entry, isNew }`. The same error
  // reported twice while it is still unresolved is kept once, so a retry loop
  // or a re-drawn page cannot fill the list.
  rememberError(kind, message, detail = "") {
    const text = String(message == null ? "" : message).trim().slice(0, 500);
    if (!text) return { entry: null, isNew: false };
    const kindText = String(kind || "error").trim().slice(0, 40) || "error";
    const detailText = String(detail == null ? "" : detail)
      .trim()
      .slice(0, 1500);
    const existing = this.errors.find(
      (entry) =>
        !entry.resolved &&
        entry.kind === kindText &&
        entry.message === text &&
        entry.detail === detailText
    );
    if (existing) return { entry: existing, isNew: false };
    const wc = this.view && this.view.webContents;
    const entry = {
      id: `${Date.now()}-${++this.errorSeq}`,
      at: new Date().toISOString(),
      kind: kindText,
      message: text,
      detail: detailText,
      url: wc && !wc.isDestroyed() ? wc.getURL() : "",
      resolved: false,
    };
    this.errors.push(entry);
    if (this.errors.length > 40) this.errors.shift();
    return { entry, isNew: true };
  }

  /** One JSON line in bulins-errors.log for a caught error. */
  writeErrorLog(entry) {
    try {
      fs.appendFileSync(
        this.errorLogPath,
        `${JSON.stringify({
          at: entry.at,
          source: entry.kind,
          kind: entry.kind,
          url: entry.url || "",
          message: entry.message,
          detail: entry.detail || "",
        })}\n`,
        "utf8"
      );
    } catch (err) {
      console.error("[Bulins] Could not write the error log:", err);
    }
  }

  /** Show the error list: in the portal page, on the app's pages, and in the log. */
  publishErrors() {
    const list = this.errorList();
    try {
      this.onErrors(list);
    } catch (err) {
      console.error("[Bulins] could not broadcast the errors:", err);
    }
    const wc = this.view && this.view.webContents;
    if (wc && !wc.isDestroyed()) {
      try {
        wc.send("BulinsErrors", list);
      } catch (err) {
        // The page is gone: the list still reaches the form.
      }
      // The list is drawn by the finished page's own pass while a page is
      // still loading: re-injecting then would rebuild the kiosk wizard (and
      // its preparing screen) for nothing.
      if (this.overlayRefreshAllowed()) {
        void this.injectOverlay({ fill: false, ready: true });
      }
    }
    return list;
  }

  // True when a side pass (a new price, the error list, the saved page) may
  // touch the overlay right now: the visit is open and the current document
  // has finished loading. Every such pass re-injects the whole wizard, and
  // doing that while a portal page is still building tore the kiosk's
  // preparing screen down and rebuilt it - the screen flickered a few times
  // on a slow page. The finished page's own injection (did-finish-load)
  // carries the same fresh payload, so a side pass simply waits for it.
  overlayRefreshAllowed() {
    const wc = this.view && this.view.webContents;
    if (!wc || wc.isDestroyed() || !this.isOpen) return false;
    if (!this.pageLoaded) return false;
    try {
      if (wc.isLoading()) return false;
    } catch (err) {}
    return true;
  }

  /**
   * A Bulins error, caught wherever it happened. Logged to bulins-errors.log,
   * broadcast to the app's pages (the form lists it and asks before saving
   * with it unresolved) and drawn in the portal page's error box.
   */
  noteError(kind, message, detail = "") {
    const { entry, isNew } = this.rememberError(kind, message, detail);
    if (!entry) return null;
    if (isNew) {
      this.writeErrorLog(entry);
      console.error(
        `[Bulins] error (${entry.kind}): ${entry.message}` +
          (entry.detail ? ` - ${entry.detail}` : "")
      );
      this.publishErrors();
    }
    return entry;
  }

  /** An error reported by the injected page (a script error, a rejected value). */
  noteReportedError(payload) {
    if (!payload || typeof payload !== "object") return { ok: false };
    const entry = this.noteError(
      payload.kind || "error",
      payload.message || "",
      payload.detail || ""
    );
    return { ok: Boolean(entry), id: entry ? entry.id : "" };
  }

  /** The worker dismissed one error: it leaves the page/form, not the log. */
  dismissError(id) {
    const wanted = String(id || "");
    let changed = false;
    for (const entry of this.errors) {
      if (entry && entry.id === wanted && !entry.resolved) {
        entry.resolved = true;
        changed = true;
      }
    }
    if (changed) this.publishErrors();
    this.maybeAutoComplete();
    return { ok: true, changed };
  }

  // The newest scrape of this session, as our insurance fields.
  lastRecord() {
    for (let i = this.lastSnapshots.length - 1; i >= 0; i -= 1) {
      const record = this.lastSnapshots[i] && this.lastSnapshots[i].record;
      if (record && Object.keys(record).length) {
        return mergeRememberedInputs(
          { ...record },
          this.rememberedList()
        );
      }
    }
    return {};
  }

  // Every page of the visit folded into one record: the vehicle type comes
  // from VehicleStep and the contract dates from BorderStep, so the newest
  // record alone would lose half of what the app needs.
  //
  // A page snapshot is taken when the document finishes loading - BEFORE the
  // worker types the plate/name/address. The remembered worker edits are the
  // only copy of those values, so they are folded in here (and win over the
  // load-time snapshot).
  visitRecord() {
    const record = mergeVisitRecords(
      this.lastSnapshots.map((entry) => entry && entry.record)
    );
    return mergeRememberedInputs(record, this.rememberedList());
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
      this.maybeAutoComplete();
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
    this.maybeAutoComplete();
    return summary;
  }

  // An autonomous (kiosk) visit has no worker to press "Mark as completed":
  // once the portal saved the policy, both PDFs are here and no error is left
  // unresolved, the visit finishes itself a moment later. Anything missing
  // keeps the visit open - the kiosk shows its "ask an employee" screen and
  // the scan stays in the queue for the normal walk-in flow.
  maybeAutoComplete() {
    if (!this.context || this.context.autonomous !== true) return;
    if (!this.isOpen || !this.issued || this.completed) return;
    if (this.autoCompleteTimer) return;
    if (this.downloadSummary().count < 2) return;
    if (this.errors.some((entry) => entry && !entry.resolved)) return;
    const visitId = this.visitId;
    this.autoCompleteTimer = setTimeout(() => {
      this.autoCompleteTimer = null;
      if (!this.isOpen || !this.issued || this.completed) return;
      if (this.visitId !== visitId) return;
      if (this.downloadSummary().count < 2) return;
      if (this.errors.some((entry) => entry && !entry.resolved)) return;
      this.log("[Bulins]", "autonomous visit complete: both PDFs are here.");
      this.complete();
    }, AUTONOMOUS_AUTO_COMPLETE_MS);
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
    // The flow-info window mirrors the tick; the page may be on any step.
    void this.publishPanelState();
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
    let sawChange = false;
    for (const raw of list.slice(0, 400)) {
      if (!raw || typeof raw !== "object") continue;
      const key = String(raw.key || "").trim().slice(0, 300);
      if (!key) continue;
      const type = String(raw.type || "").slice(0, 20);
      // Login credentials are never portal answers: the password must not sit
      // in the remembered-value map or be typed back into a page.
      if (/^(username|password|rememberme)$/i.test(String(raw.name || ""))) {
        continue;
      }
      if (type === "password") continue;
      const record = {
        key,
        name: String(raw.name || "").slice(0, 200),
        id: String(raw.id || "").slice(0, 200),
        tag: String(raw.tag || "").slice(0, 20),
        changed: raw.changed === true,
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
        type !== "checkbox" && type !== "radio" && (record.value === "" || raw.cleared === true);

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
      // A completed edit also feeds the local name/address history (the page
      // reports it itself too; this is the belt-and-braces path).
      if (raw.changed === true) {
        sawChange = true;
        // The blank series is the one portal value that survives the visit: a
        // branch reuses it until the worker changes it (see ./bulinsSeries.js).
        if (
          /^border\.Series$/i.test(record.name) ||
          record.target === "BlancSeries"
        ) {
          this.rememberSeries(record.value);
        }
        const kind = suggestionKindForTarget(record.target, record.name);
        if (kind && record.value) {
          this.suggestValue({ kind, value: record.value });
        }
      }
    }
    while (this.rememberedInputs.size > 200) {
      const oldest = this.rememberedInputs.keys().next().value;
      if (oldest === undefined) break;
      this.rememberedInputs.delete(oldest);
    }
    // A completed field edit is a good moment to read the page once more, so
    // values the portal itself filled in after the edit (a plate from a chosen
    // vehicle, for example) are captured too.
    if (sawChange) this.scheduleScrape();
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

  // -------------------------------------------------------------------------
  // Client name/address history (this PC only)
  // -------------------------------------------------------------------------
  loadSuggestions() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.suggestionsFile, "utf8"));
      return sanitizeSuggestionStore(raw);
    } catch (err) {
      if (err && err.code !== "ENOENT" && !(err instanceof SyntaxError)) {
        console.error("[Bulins] Could not read the name/address history:", err);
      }
      return emptySuggestionStore();
    }
  }

  saveSuggestions() {
    try {
      fs.writeFileSync(
        this.suggestionsFile,
        JSON.stringify({ version: 1, ...this.suggestions }, null, 2),
        "utf8"
      );
    } catch (err) {
      console.error("[Bulins] Could not save the name/address history:", err);
    }
  }

  suggestionsPayload() {
    return {
      names: this.suggestions.names.slice(),
      addresses: this.suggestions.addresses.slice(),
    };
  }

  // -------------------------------------------------------------------------
  // The blank series last used per branch ("Серия:")
  // -------------------------------------------------------------------------
  loadSeries() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.seriesFile, "utf8"));
      return sanitizeSeriesStore(raw);
    } catch (err) {
      if (err && err.code !== "ENOENT" && !(err instanceof SyntaxError)) {
        console.error("[Bulins] Could not read the blank series:", err);
      }
      return sanitizeSeriesStore(null);
    }
  }

  saveSeries() {
    try {
      fs.writeFileSync(
        this.seriesFile,
        JSON.stringify(this.seriesStore, null, 2),
        "utf8"
      );
    } catch (err) {
      console.error("[Bulins] Could not save the blank series:", err);
    }
  }

  /** The series this branch used last, for the still-empty portal field. */
  currentSeries() {
    return seriesForBranch(this.seriesStore, this.branch);
  }

  /** Remember the series a policy was issued with. */
  rememberSeries(value) {
    const series = normalizeSeries(value);
    const updated = setSeriesForBranch(this.seriesStore, this.branch, series);
    if (JSON.stringify(updated) === JSON.stringify(this.seriesStore)) return;
    this.seriesStore = updated;
    this.saveSeries();
    this.log(
      "[Bulins]",
      series
        ? `blank series for ${this.branch || "this branch"}: ${series}`
        : `blank series cleared for ${this.branch || "this branch"}`
    );
  }

  /**
   * The branch tariff the completion banner prices a walk-in from. The dashboard
   * fetches it while the portal opens; the form sends its own when it reopens
   * the portal. Ignored for an email/request visit (the worker must not see
   * their price).
   */
  setPricing(payload) {
    const source = payload && typeof payload === "object" ? payload : {};
    this.pricing =
      source.pricing && typeof source.pricing === "object"
        ? source.pricing
        : null;
    this.tryPricing =
      source.tryPricing && typeof source.tryPricing === "object"
        ? source.tryPricing
        : null;
    // The tariff reaches the overlay as soon as the page is finished; while a
    // page is still loading the finished page's own pass carries it (see
    // overlayRefreshAllowed).
    if (this.overlayRefreshAllowed()) {
      void this.injectOverlay({ fill: false, ready: true });
    }
    return { ok: true };
  }

  /** Cash or Card, chosen on the saved page. */
  setPaymentType(value) {
    this.paymentType = value === "Card" ? "Card" : "Cash";
    if (this.context) this.context.paymentType = this.paymentType;
    return { ok: true, paymentType: this.paymentType };
  }

  /** The amount the saved-page banner shows; null outside a walk-in. */
  chargeSummary() {
    const mode = this.context && this.context.mode ? this.context.mode : "walkin";
    if (mode !== "walkin" && mode !== "") return null;
    return chargeForRecord({
      record: this.visitRecord(),
      pricing: this.pricing,
      tryPricing: this.tryPricing,
      nonTurk: this.nonTurk,
    });
  }

  addSuggestion(kind, value) {
    if (kind !== "names" && kind !== "addresses") return false;
    const cleaned = normalizeSuggestionValue(value);
    if (!cleaned) return false;
    this.suggestions[kind] = addSuggestionToList(
      this.suggestions[kind],
      cleaned
    );
    return true;
  }

  /** Values chosen on the portal's login page are not client names. */
  suggestValue(payload) {
    if (!payload || typeof payload !== "object") return { ok: false };
    const kind =
      payload.kind === "addresses"
        ? "addresses"
        : payload.kind === "names"
          ? "names"
          : "";
    const value = normalizeSuggestionValue(payload.value);
    if (!kind || !value) return { ok: false };
    this.addSuggestion(kind, value);
    this.saveSuggestions();
    return { ok: true };
  }

  /** A closed visit's client name/address also becomes a suggestion. */
  rememberRecordSuggestions(record) {
    if (!record || typeof record !== "object") return;
    const name = normalizeSuggestionValue(
      record.ClientName || record.OwnerName || ""
    );
    const address = normalizeSuggestionValue(
      record.ClientAddress || record.OwnerAddress || ""
    );
    let changed = false;
    if (name && this.addSuggestion("names", name)) changed = true;
    if (address && this.addSuggestion("addresses", address)) changed = true;
    if (changed) this.saveSuggestions();
  }

  // -------------------------------------------------------------------------
  // The encrypted 12-hour Bulins login
  // -------------------------------------------------------------------------
  /** True while the open visit belongs to the autonomous kiosk. */
  isAutonomousVisit() {
    return Boolean(this.context && this.context.autonomous === true);
  }

  // The "Preparing…" words of the kiosk, in the language chosen on its landing
  // page (the same words the wizard uses, see AUTO_TEXT in ./bulinsFields.js).
  // The view preload paints them on its cover at the first frame of every portal
  // page, before the wizard script can run.
  autonomousPreparingLabel() {
    const lang = String((this.context && this.context.autoLang) || "");
    if (lang === "tr") return "Hazırlanıyor…";
    if (lang === "bg") return "Подготовка…";
    return "Preparing…";
  }

  // Put the view over its host window. Idempotent; a view already attached (or
  // a window that is gone) is left alone.
  attachView(view, win) {
    if (this.attached) return;
    const host = win && !win.isDestroyed() ? win : this.getWindow();
    if (!view || !view.webContents || view.webContents.isDestroyed()) return;
    if (!host || host.isDestroyed()) return;
    try {
      host.contentView.addChildView(view);
      this.attached = true;
      this.layout();
    } catch (err) {
      console.error("[Bulins] failed to attach the view:", err);
    }
  }

  // A kiosk visit is attached as soon as its first portal page is ready to be
  // drawn (dom-ready: the preload's preparing cover is up by then). Until that
  // moment the view is not on the window and the kiosk page stays visible with
  // its own "Preparing your form…" screen, so the customer never looks at an
  // empty dark page while the portal answers. The page loads (and its preload
  // runs) while the view is still unattached - the bounds are set by layout().
  attachOnReady(view, win) {
    const wc = view && view.webContents;
    if (!wc || wc.isDestroyed()) return;
    let done = false;
    const attach = () => {
      if (done) return;
      if (!this.isOpen || this.view !== view) return;
      done = true;
      this.attachView(view, win || this.getWindow());
    };
    try {
      wc.once("dom-ready", attach);
    } catch (err) {
      attach();
      return;
    }
    // A view that is already showing this visit's own page (the worker went
    // back to the form and opened the portal again) needs no wait. A reused
    // view still holding the PREVIOUS visit's last page must not be put over
    // the kiosk window: those old controls (and the previous customer's
    // values) would flash for as long as the new page takes to commit. Only a
    // portal form step of the same visit attaches at once (the same rule
    // open() uses to decide the page it loads); anything else waits for the
    // new document's dom-ready, while the kiosk keeps showing its own
    // "Preparing your form..." screen.
    try {
      const current = String(wc.getURL() || "");
      if (
        !wc.isLoading() &&
        current &&
        current === this.lastPageUrl &&
        BULINS_FORM_URL_PATTERN.test(current)
      ) {
        attach();
      }
    } catch (err) {}
    // Never leave the kiosk covered by nothing if the page answers late: the
    // load watchdog ends the visit when it never loads.
    setTimeout(attach, 4000);
  }

  /**
   * The kiosk's own saved Bulins login: no expiry, separate from the worker's
   * 12-hour window. Null when the admin has not entered it (or deleted it).
   */
  autonomousCredentials() {
    const pair = this.getAutonomousCredentials();
    if (!pair || !pair.username || !pair.password) return null;
    return { username: String(pair.username), password: String(pair.password) };
  }

  credentials() {
    const pair = this.credentialStore.get();
    if (pair) {
      this.scheduleCredentialExpiry();
      return pair;
    }
    return null;
  }

  firstLoginAt() {
    return this.credentialStore.firstLoginAt();
  }

  /**
   * The desktop app account that is now signed in.
   *
   * The stored Bulins login belongs to ONE account: when a different account
   * signs in on this PC, the encrypted pair and the portal's own auth cookies
   * are removed, so the new account has to log in to Bulins itself. The same
   * account signing in again (logout -> login) keeps the 12-hour window - that
   * is the point of it.
   *
   * A credential file written before the account was remembered (no owner
   * marker yet) cannot be attributed to anyone, so it is cleared rather than
   * silently inherited by whoever logs in first after the update.
   */
  async bindClientUser(username) {
    const who = normalizeOwner(username);
    if (!who) return { ok: false };
    const previous = this.ownerStore.get();
    // Compare the way the store does (case/space insensitive): MySQL matches a
    // username case-insensitively, so "Ivan" and "ivan" are one account.
    const changed =
      Boolean(previous) && previous.toLowerCase() !== who.toLowerCase();
    // A file written before the account was remembered cannot be attributed.
    const unowned = !previous && this.credentialStore.exists();
    let removed = 0;
    if (changed || unowned) {
      // Clear FIRST, remember the new account second: a crash in between leaves
      // "no login" (safe) rather than "someone else's login, now believed to be
      // mine".
      this.clearCredentials(
        changed
          ? `the desktop account changed from "${previous}" to "${who}"; the stored Bulins login was cleared.`
          : "the stored Bulins login belonged to no account; it was cleared."
      );
      removed = await this.removeAuthCookies();
    }
    this.ownerStore.set(who);
    return {
      ok: true,
      changed: changed || unowned,
      owner: who,
      previous,
      removedCookies: removed,
    };
  }

  /** A manual login submit; it is stored only after the portal accepts it. */
  captureCredentials(payload) {
    if (!payload || typeof payload !== "object") return { ok: false };
    const username = String(
      payload.username == null ? "" : payload.username
    ).trim();
    const password = String(payload.password == null ? "" : payload.password);
    if (!username || !password) return { ok: false };
    this.pendingCredentials = { username, password };
    this.pendingLoginStartedAt = Date.now();
    this.sessionFallbackStartedAt = 0;
    this.authCookiesClearedFor = 0;
    if (this.pendingCredentialTimer) clearTimeout(this.pendingCredentialTimer);
    // A submit that never reaches a logged-in page must not keep the password
    // in memory forever.
    this.pendingCredentialTimer = setTimeout(() => {
      this.pendingCredentials = null;
      this.pendingCredentialTimer = null;
    }, 120000);
    this.log("[Bulins]", "manual login submitted; waiting for the session.");
    return { ok: true };
  }

  async hasAuthCookie() {
    const ses = this.getBulinsSession();
    if (!ses) return false;
    try {
      const cookies = await ses.cookies.get({});
      return cookies.some((cookie) => isBulinsAuthCookie(cookie));
    } catch (err) {
      console.error("[Bulins] Could not read the login cookies:", err);
      return false;
    }
  }

  async persistPendingCredentials() {
    if (!this.pendingCredentials) return;
    if (!(await this.hasAuthCookie())) return;
    const pair = this.pendingCredentials;
    this.pendingCredentials = null;
    if (this.pendingCredentialTimer) {
      clearTimeout(this.pendingCredentialTimer);
      this.pendingCredentialTimer = null;
    }
    if (this.credentialStore.save(pair.username, pair.password)) {
      this.pendingLoginStartedAt = 0;
      this.sessionFallbackStartedAt = 0;
      this.authCookiesClearedFor = 0;
      this.scheduleCredentialExpiry();
      this.log("[Bulins]", "the login is stored for 12 hours.");
    } else {
      // Without encryption the pair is not written anywhere.
      this.pendingLoginStartedAt = 0;
      this.log(
        "[Bulins]",
        "the login could not be stored; it stays memory-only."
      );
    }
  }

  noteAutoLoginStarted() {
    this.autoLoginAttempts += 1;
    this.log("[Bulins]", "automatic login submitted.");
    return { ok: true };
  }

  clearCredentials(reason) {
    this.credentialStore.clear();
    this.pendingCredentials = null;
    this.pendingLoginStartedAt = 0;
    this.sessionFallbackStartedAt = 0;
    this.authCookiesClearedFor = 0;
    this.autoLoginAttempts = 0;
    if (this.pendingCredentialTimer) {
      clearTimeout(this.pendingCredentialTimer);
      this.pendingCredentialTimer = null;
    }
    if (this.credentialExpiryTimer) {
      clearTimeout(this.credentialExpiryTimer);
      this.credentialExpiryTimer = null;
    }
    this.log("[Bulins]", reason || "the stored login was cleared.");
  }

  /**
   * The 12-hour window ended: remove the encrypted pair (keeping only the
   * non-secret window start) and take the portal's auth cookies out of the
   * session, so a long-lived cookie cannot quietly sign the worker back in.
   */
  async expireCredentials(reason) {
    const first = this.firstLoginAt();
    if (
      this.authCookiesClearedFor === -1 ||
      (first && this.authCookiesClearedFor === first)
    ) {
      return;
    }
    this.authCookiesClearedFor = first || -1;
    this.credentialStore.expire();
    this.pendingCredentials = null;
    this.pendingLoginStartedAt = 0;
    this.sessionFallbackStartedAt = 0;
    this.autoLoginAttempts = 0;
    if (this.pendingCredentialTimer) {
      clearTimeout(this.pendingCredentialTimer);
      this.pendingCredentialTimer = null;
    }
    if (this.credentialExpiryTimer) {
      clearTimeout(this.credentialExpiryTimer);
      this.credentialExpiryTimer = null;
    }
    await this.removeAuthCookies();
    this.log("[Bulins]", reason || "the 12-hour login window has ended.");
  }

  async removeAuthCookies() {
    const ses = this.getBulinsSession();
    if (!ses) return 0;
    let removed = 0;
    try {
      const cookies = await ses.cookies.get({});
      for (const cookie of cookies) {
        if (!isBulinsAuthCookie(cookie)) continue;
        const details = sessionCookieSetDetails(cookie, Date.now() + 60000);
        if (!details) continue;
        try {
          await ses.cookies.remove(details.url, cookie.name);
          removed += 1;
        } catch (err) {
          console.error(
            `[Bulins] Could not remove the expired login cookie "${cookie.name}":`,
            err
          );
        }
      }
      if (removed) await ses.cookies.flushStore();
    } catch (err) {
      console.error("[Bulins] Could not remove the expired login cookies:", err);
    }
    return removed;
  }

  scheduleCredentialExpiry() {
    if (this.credentialExpiryTimer) {
      clearTimeout(this.credentialExpiryTimer);
      this.credentialExpiryTimer = null;
    }
    const first = this.firstLoginAt();
    if (!first) return;
    const end = first + BULINS_SESSION_MS;
    const delay = end - Date.now();
    if (delay <= 0) {
      void this.expireCredentials("the 12-hour login window has ended.");
      return;
    }
    this.credentialExpiryTimer = setTimeout(() => {
      void this.expireCredentials("the 12-hour login window has ended.");
    }, delay);
  }

  /**
   * The portal's own auth cookie expires about an hour after login. Re-set it
   * (and any session-only cookie) to the end of the 12-hour window so the
   * worker is asked to log in only after that.
   */
  async keepLoginCookies() {
    const ses = this.getBulinsSession();
    if (!ses) return 0;
    // The kiosk's login does not expire: keep its portal cookies far ahead and
    // leave the worker's 12-hour window alone.
    if (this.isAutonomousVisit()) return await this.keepAutonomousLoginCookies(ses);
    const pair = this.credentials();
    let first = pair ? pair.firstLoginAt : this.firstLoginAt();
    if (this.pendingCredentials) {
      // A manual login that has not reached the logged-in page yet still
      // starts its window at the submit moment.
      first = this.pendingLoginStartedAt || Date.now();
    }
    if (!first) {
      // No stored login was ever captured (e.g. encryption unavailable): one
      // 12-hour window per app run, never a forever-renewed one.
      if (!this.sessionFallbackStartedAt) {
        this.sessionFallbackStartedAt = Date.now();
      }
      first = this.sessionFallbackStartedAt;
    }
    const expiresAt = sessionExpiresAt(first, Date.now());
    if (!expiresAt) {
      await this.expireCredentials("the 12-hour login window has ended.");
      return 0;
    }
    let changed = 0;
    try {
      const cookies = await ses.cookies.get({});
      for (const cookie of cookies) {
        if (!isBulinsAuthCookie(cookie)) continue;
        // Already at the right expiry: leave it alone so every page load does
        // not write the same cookie (and log) again.
        const currentExpiry = Number(cookie.expirationDate) * 1000;
        if (
          cookie.session !== true &&
          Number.isFinite(currentExpiry) &&
          Math.abs(currentExpiry - expiresAt) < 1000
        ) {
          continue;
        }
        const details = sessionCookieSetDetails(cookie, expiresAt);
        if (!details) continue;
        try {
          await ses.cookies.set(details);
          changed += 1;
        } catch (err) {
          console.error(
            `[Bulins] Could not keep the login cookie "${cookie.name}":`,
            err
          );
        }
      }
      if (changed) {
        try {
          await ses.cookies.flushStore();
        } catch (err) {
          console.error("[Bulins] Could not flush the login cookies:", err);
        }
      }
    } catch (err) {
      console.error("[Bulins] Could not refresh the login cookies:", err);
    }
    if (changed) {
      this.log(
        "[Bulins]",
        `kept the login for 12 hours (${changed} cookie(s)).`
      );
    }
    return changed;
  }

  /**
   * Keep an autonomous visit's portal cookies far from expiring. The kiosk's
   * login itself never expires; this is what keeps the portal signed in across
   * app restarts and machine starts.
   */
  async keepAutonomousLoginCookies(ses) {
    const expiresAt = Date.now() + AUTONOMOUS_LOGIN_COOKIE_MS;
    let changed = 0;
    try {
      const cookies = await ses.cookies.get({});
      for (const cookie of cookies) {
        if (!isBulinsAuthCookie(cookie)) continue;
        const currentExpiry = Number(cookie.expirationDate) * 1000;
        // Already comfortably ahead: leave it alone (no repeated writes/logs).
        if (
          cookie.session !== true &&
          Number.isFinite(currentExpiry) &&
          currentExpiry > Date.now() + AUTONOMOUS_LOGIN_COOKIE_MS / 2
        ) {
          continue;
        }
        const details = sessionCookieSetDetails(cookie, expiresAt);
        if (!details) continue;
        try {
          await ses.cookies.set(details);
          changed += 1;
        } catch (err) {
          console.error(
            `[Bulins] Could not keep the kiosk login cookie "${cookie.name}":`,
            err
          );
        }
      }
      if (changed) {
        try {
          await ses.cookies.flushStore();
        } catch (err) {
          console.error("[Bulins] Could not flush the kiosk login cookies:", err);
        }
      }
    } catch (err) {
      console.error("[Bulins] Could not keep the kiosk login cookies:", err);
    }
    if (changed) this.log("[Bulins]", `kept the kiosk login (${changed} cookie(s)).`);
    return changed;
  }

  /**
   * After the automatic kiosk login the portal shows its home page (the login's
   * ReturnUrl is /ims/home/index.isc), not the border-insurance form the visit
   * was opened for. A worker clicks the portal's own menu entry; the kiosk
   * customer never sees the portal at all, so the visit opens the form itself -
   * otherwise the wizard has no fields to draw and the customer sits on an
   * empty page. Only the kiosk does this: a worker keeps the portal they know.
   */
  openAutonomousForm() {
    if (!this.isAutonomousVisit() || !this.isOpen) return;
    const wc = this.view && this.view.webContents;
    if (!wc || wc.isDestroyed()) return;
    const current = String(wc.getURL() || "");
    // A step page is the form itself; the login page is the auto-login's job.
    if (BULINS_FORM_URL_PATTERN.test(current) || isBulinsLoginUrl(current)) return;
    // A refused login pair bounces back through here once: the login watchdog,
    // or the return to the login page after the automatic submit, ends the
    // visit (see handleLoginState) - this never loops.
    if (this.autonomousFormNav >= 2) return;
    this.autonomousFormNav += 1;
    this.log(
      "[Bulins]",
      `autonomous visit: opening the border form from ${current || "the portal menu"}.`
    );
    this.pageAskAt = Date.now();
    wc.loadURL(BULINS_START_URL).catch((err) => {
      console.error("[Bulins] failed to open the portal form:", err);
      this.noteError(
        "page-load",
        "The Bulins page could not be opened.",
        String((err && err.message) || err || "")
      );
      if (this.isAutonomousVisit() && this.isOpen) this.close("page-load");
    });
  }

  handleLoginState(url) {
    if (isBulinsLoginUrl(url)) {
      // The login form is loading. If an automatic attempt was just submitted
      // and we are back here, the saved pair is not accepted.
      if (this.autoLoginAttempts > 0) {
        this.autoLoginFailed = true;
        if (this.isAutonomousVisit()) {
          // The kiosk's saved login is never deleted here (only the Settings
          // button deletes it): the visit ends and the kiosk shows its login
          // screen again so the admin can enter the pair anew.
          this.noteError(
            "login",
            "The saved Bulins login was refused. Sign in to Bulins again on this page.",
            "The portal returned to its login page after the automatic login."
          );
          // A failed auto-login must not leave an old auth cookie behind.
          void this.removeAuthCookies();
          if (this.isOpen) this.close("login-failed");
          return;
        }
        this.clearCredentials(
          "the automatic login failed; credentials cleared."
        );
        this.noteError(
          "login",
          "The saved Bulins login was refused. Sign in to Bulins again on this page.",
          "The portal returned to its login page after the automatic login."
        );
        // A failed auto-login must not leave an old auth cookie behind.
        void this.removeAuthCookies();
        return;
      }
      if (this.isAutonomousVisit() && this.isOpen) {
        if (!this.autonomousCredentials()) {
          // No kiosk login to sign in with: end the visit and let the kiosk ask
          // for it (the login screen), instead of showing "preparing" for ever.
          this.noteError(
            "login",
            "The kiosk has no saved Bulins login.",
            "The Bulins login page opened without a saved kiosk login."
          );
          this.close("login-required");
          return;
        }
        // The automatic login was handed to the page; if the portal stays on
        // its login page and the submit never happens, the visit must not hang.
        if (!this.loginWatch) {
          const loginVisitId = this.visitId;
          this.loginWatch = setTimeout(() => {
            this.loginWatch = null;
            if (!this.isOpen || this.visitId !== loginVisitId) return;
            const wc = this.view && this.view.webContents;
            const current = wc && !wc.isDestroyed() ? wc.getURL() : "";
            if (!isBulinsLoginUrl(current)) return;
            this.noteError(
              "login",
              "The saved Bulins login was refused. Sign in to Bulins again on this page.",
              "The portal stayed on its login page after the automatic login."
            );
            void this.removeAuthCookies();
            this.close("login-failed");
          }, AUTONOMOUS_LOGIN_TIMEOUT_MS);
        }
      }
      return;
    }
    if (isBulinsPageUrl(url)) {
      // An automatic login was just accepted: the portal lands on its home page
      // (the login's ReturnUrl), not on the form the visit was opened for.
      const autoLoggedIn = this.autoLoginAttempts > 0;
      if (this.loginWatch) {
        clearTimeout(this.loginWatch);
        this.loginWatch = null;
      }
      this.autoLoginAttempts = 0;
      this.autoLoginFailed = false;
      // Only a worker's manual login is stored for 12 hours; the kiosk uses its
      // own saved login.
      if (!this.isAutonomousVisit()) void this.persistPendingCredentials();
      // Nobody is at the portal's menu on the kiosk: the visit opens the form.
      if (autoLoggedIn) this.openAutonomousForm();
    }
  }

  // The worker pressed "Mark as completed". Only a visit where the portal
  // confirmed the save AND both PDFs are here may finish.
  complete() {
    if (!this.isOpen) {
      const error = "The Bulins view is not open.";
      this.noteError("complete", "The policy could not be marked as completed.", error);
      return { ok: false, error };
    }
    if (!this.issued) {
      const error = "The policy has not been saved on the portal yet.";
      this.noteError("complete", "The policy could not be marked as completed.", error);
      return { ok: false, error };
    }
    const summary = this.downloadSummary();
    if (summary.count < 2) {
      const error = `The two PDFs are not downloaded yet (${summary.count}/2).`;
      this.noteError("complete", "The policy could not be marked as completed.", error);
      return { ok: false, error };
    }
    this.completed = true;
    this.log(
      "[Bulins]",
      `completed by the worker (${summary.count}/2 PDFs downloaded).`
    );
    this.close("completed");
    return { ok: true };
  }

  // Keep both files on collisions. Parsing uses the original portal name,
  // independent of the suffix on the file actually saved to the Desktop.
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
    let target = path.join(dir, safe);
    const reserved = new Set([...this.downloads.values()].map((entry) => entry.savePath));
    for (let n = 2; fs.existsSync(target) || reserved.has(target); n++) {
      target = path.join(dir, `${safe.slice(0, -4)} (${n}).pdf`);
    }
    return target;
  }

  // Ask the portal for one of its two PDFs (the overlay found the link on the
  // saved page). downloadURL goes through the session's download manager, so
  // the file is written where handleDownload puts it - no navigation, no
  // "Save as" dialog.
  download(url) {
    const wc = this.view && this.view.webContents;
    if (!wc || wc.isDestroyed() || !this.isOpen || !this.issued || !isPortalSavedUrl(wc.getURL())) {
      const error = "The Bulins view is not open.";
      this.noteError("download", "A policy PDF could not be downloaded.", error);
      return { ok: false, error };
    }
    const target = String(url || "").trim();
    if (!/^https?:/i.test(target)) {
      const error = "Not a web address.";
      this.noteError("download", "A policy PDF could not be downloaded.", error);
      return { ok: false, error };
    }
    if (this.requestedUrls.has(target) || this.seenUrls.has(target)) {
      return { ok: true, duplicate: true };
    }
    this.requestedUrls.add(target);
    try {
      wc.downloadURL(target);
    } catch (err) {
      this.requestedUrls.delete(target);
      const error = String((err && err.message) || err);
      this.noteError("download", "A policy PDF could not be downloaded.", error);
      return { ok: false, error };
    }
    this.log("[Bulins]", `asked the portal for ${target}`);
    return { ok: true };
  }

  // The portal's own "the insurance was successfully saved" page. It is the
  // start of the end of the visit: main starts watching the Desktop for the
  // two PDFs (and printing them for a walk-in) and the page is re-drawn with
  // the "Mark as completed" button.
  handleSavedPage(url) {
    if (!this.isOpen || this.issued || !isPortalSavedUrl(url)) return;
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
        visitId: this.visitId,
        scanId: this.context?.scanId,
        record: this.visitRecord(),
        nonTurk: this.nonTurk,
        paymentType: this.paymentType,
      });
    } catch (err) {
      console.error("[Bulins] saved-page handler failed:", err);
    }
    this.publishDownloads();
    // The saved page is drawn by the pass of the page that just finished
    // loading (did-finish-load): the navigation that brought us here is still
    // loading the document, and re-injecting into it now would only tear the
    // kiosk's preparing screen down and rebuild it.
    if (this.overlayRefreshAllowed()) {
      this.injectOverlay({ fill: false, ready: true });
    }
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
    const chain = typeof item.getURLChain === "function" ? item.getURLChain() : [];
    const requested = [...chain, url].find((link) => this.requestedUrls.has(link));
    if (requested) url = requested;
    if (requested && this.seenUrls.has(url)) {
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
    if (requested) this.seenUrls.add(url);

    const isPolicy = isPolicyPdfName(filename);
    // Only the files downloaded AFTER the portal confirmed the save are the
    // issued policy and its payment slip. A preview ("ПРЕГЛЕД") downloaded on
    // an earlier page is still sent to the Desktop (it is the worker's file) but
    // it must never make the completion button light up.
    const visitId = this.visitId;
    const downloads = this.downloads;
    const counted = this.isOpen && this.issued && visitId && requested;
    const target = this.downloadTarget(filename);
    if (target) {
      try {
        item.setSavePath(target);
      } catch (err) {
        console.error("[Bulins] could not set the download path:", err);
        this.noteError("download", "Could not save the PDF on the Desktop.", String(err));
        return;
      }
    }

    if (!counted || !target) {
      this.log(
        "[Bulins]",
        `"${filename}" is not an issued print link for this visit; not counted.`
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
      if (downloads !== this.downloads) return;
      entry.state = String(state || "");
      if (state === "completed") {
        try {
          const saved = item.getSavePath() || entry.savePath;
          if (path.resolve(saved) !== path.resolve(target)) throw new Error("Unexpected PDF path");
          const stat = fs.statSync(saved);
          if (!stat.isFile() || !stat.size) throw new Error("Empty download");
          entry.savePath = saved;
          entry.size = stat.size;
          if (!this.onVisitPdf({ visitId, filename, savePath: saved, signature: pdfSignature(stat) })) {
            throw new Error("PDF does not belong to the active watch");
          }
        } catch (err) {
          this.noteError("download", `Could not confirm ${filename}.`, String(err));
          return;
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
      if (!url || this.retriedUrls.has(url)) {
        // The one retry is spent and the file is still not here: the worker
        // must know, or the completion button simply never lights up.
        if (state !== "completed") {
          this.noteError(
            "download",
            `"${filename}" could not be downloaded (${state || "failed"}).`,
            url || ""
          );
        }
        return;
      }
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
        this.noteError(
          "download",
          `"${filename}" could not be downloaded.`,
          String((err && err.message) || err || "")
        );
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
        wc.session.on("will-download", (_event, item, sender) => {
          if (sender === this.view?.webContents && this.isOpen) this.handleDownload(item);
        });
      } catch (err) {
        console.error("[Bulins] could not watch the downloads:", err);
      }
    }

    // Every finished page is typed into: moving forward, back, or to a page the
    // portal has redrawn fills its empty inputs again, so the worker never has
    // to retype what the app already knows. A corrected value is non-empty and
    // is never overwritten (see the injected script in ./bulinsFields.js).
    wc.on("did-finish-load", () => {
      // The document is complete: the side overlay passes (a price, the error
      // list, the saved page) may touch it again (see overlayRefreshAllowed).
      this.pageLoaded = true;
      // How long the portal took to deliver the page: its own answer time is
      // what the kiosk's "Preparing…" screen covers, so a slow step can be
      // told from a slow app (see logPageTiming).
      this.logPageTiming("page complete", wc.getURL());
      this.pagePrevDoneAt = Date.now();
      // A page finished: the load watchdog of an autonomous visit is done.
      if (this.loadWatch) {
        clearTimeout(this.loadWatch);
        this.loadWatch = null;
      }
      const url = wc.getURL();
      if (isBulinsPageUrl(url)) this.lastPageUrl = url;
      // The portal's "policy saved" page is the start of the end of the visit:
      // it starts the walk-in print watch and draws the completion button.
      this.handleSavedPage(url);
      this.handleLoginState(url);
      void this.keepLoginCookies();
      // The page is scraped AFTER the overlay has typed the remembered values
      // back in, so a plate/name that was typed on an earlier page is part of
      // this snapshot too.
      const overlay = this.injectOverlay({ fill: this.hasFillValues(), ready: true });
      void overlay.then(() => this.scrape());
    });
    wc.on("dom-ready", () => {
      // A new document that is still building: a side pass waits for
      // did-finish-load instead of rebuilding the wizard mid-load (see
      // overlayRefreshAllowed).
      this.pageLoaded = false;
      this.logPageTiming("page parsed", wc.getURL());
      // Belt-and-braces: make sure the bar exists even on pages that never
      // report did-finish-load with a usable document. The values are typed
      // only once the document is complete (see did-finish-load), and so are
      // the declaration/country defaults.
      this.injectOverlay({ fill: false, ready: false });
    });
    wc.on("did-navigate", (_event, url) => {
      // A navigation committed: its document is loading until did-finish-load.
      this.pageLoaded = false;
      this.pageNavAt = Date.now();
      if (isBulinsPageUrl(url)) this.lastPageUrl = url;
      // The save confirmation is a navigation of its own: detect it before the
      // page finishes loading, so the Desktop watch starts before the two
      // downloads it is waiting for.
      this.handleSavedPage(url);
      this.handleLoginState(url);
      void this.keepLoginCookies();
      this.log("[Bulins]", `navigated to ${url}`);
      this.logPageTiming("document began", url);
    });
    wc.on("console-message", (_event, level, message, line, sourceId) => {
      // Only the portal's own error text is interesting; the full console is
      // not echoed (it could contain personal data).
      this.handleConsoleMessage(message, sourceId || String(line || ""));
    });
    wc.on("did-fail-load", (_event, errorCode, errorDescription, url, isMainFrame) => {
      console.error(
        `[Bulins] failed to load ${url} (${errorCode}${
          errorDescription ? ": " + errorDescription : ""
        })`
      );
      // The error page can still host the overlay so the worker can return.
      this.pageLoaded = false;
      this.injectOverlay({ fill: false, ready: false });
      // A sub-frame failing, or a navigation the app itself replaced
      // (ERR_ABORTED = -3), is not an error of the visit.
      const aborted = Number(errorCode) === -3;
      if (isMainFrame === false || aborted) return;
      this.noteError(
        "page-load",
        `The Bulins page did not load (${errorCode}${
          errorDescription ? ": " + errorDescription : ""
        }).`,
        String(url || "")
      );
      // A blank view must not sit over the kiosk: the autonomous visit ends and
      // the kiosk shows its error screen (the scan goes back to the queue).
      if (this.isAutonomousVisit() && this.isOpen) this.close("page-load");
    });
    // Ctrl/Cmd+Shift+B closes the Bulins form - a fallback for pages where the
    // injected button cannot be shown. F12, on an autonomous visit, toggles the
    // kiosk window's full screen (never DevTools there).
    wc.on("before-input-event", (event, input) => {
      if (
        input.type === "keyDown" &&
        (input.key === "F12" || input.code === "F12") &&
        this.context &&
        this.context.autonomous === true &&
        typeof this.onToggleFullScreen === "function"
      ) {
        event.preventDefault();
        this.onToggleFullScreen();
        return;
      }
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
      this.noteError(
        "view-crash",
        "The Bulins page stopped working and had to be closed.",
        String((details && details.reason) || "unknown")
      );
      // A dead view must not keep `open` true for ever: a scan checks that flag
      // and would stay queued behind a window that can never be used again.
      if (this.context?.scanId && this.isOpen) this.close("view-crash");
      this.isOpen = false;
      const wasAttached = this.attached;
      this.attached = false;
      try {
        if (win && !win.isDestroyed() && this.view && wasAttached) {
          win.contentView.removeChildView(this.view);
        }
      } catch (err) {
        // Already detached.
      }
      this.view = null;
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
    this.context =
      context && typeof context === "object" ? context : { mode: "walkin" };
    // The host window is resolved AFTER the context is known: an autonomous
    // (kiosk) visit is drawn on the kiosk window, every other visit on the app.
    const win = this.getWindow();
    if (!win || win.isDestroyed()) {
      const message = "The main window is not available.";
      this.noteError("open", "The Bulins form could not be opened.", message);
      return { ok: false, error: message };
    }

    this.context.nonTurk = this.context.nonTurk === true;
    this.context.paymentType =
      this.context.paymentType === "Card" ? "Card" : "Cash";
    this.paymentType = this.context.paymentType;
    this.branch = String(this.context.branch || "");
    const mode = this.context.mode || "walkin";
    // A walk-in is priced from the branch tariff; an email/request price is the
    // broker's and must never be rendered on the page.
    this.pricing =
      mode === "walkin" || mode === ""
        ? this.context.pricing && typeof this.context.pricing === "object"
          ? this.context.pricing
          : null
        : null;
    this.tryPricing =
      mode === "walkin" || mode === ""
        ? this.context.tryPricing && typeof this.context.tryPricing === "object"
          ? this.context.tryPricing
          : null
        : null;

    // A resumed visit (the form sends `resume: true` when it opens the portal
    // again) keeps what the worker typed into the portal before. On a resumed
    // start the form's own values win for the fields it supplies, until the
    // worker edits one of them in the portal (see rememberInputs); a brand-new
    // visit starts with nothing remembered.
    const resumed = this.context.resume === true;
    const visitId = String(this.context.visitId || "");
    const sameVisit = Boolean(resumed && visitId && visitId === this.visitId);
    if (!sameVisit) this.visitId = visitId;
    if (this.scrapeTimer) {
      clearTimeout(this.scrapeTimer);
      this.scrapeTimer = null;
    }
    this.autoLoginAttempts = 0;
    this.autoLoginFailed = false;
    // Loads a stored login (clearing it if the 12-hour window has ended) and
    // schedules its deletion at the end of the window. An autonomous (kiosk)
    // visit uses the kiosk's own saved login instead (see autonomousCredentials)
    // - it never expires, and the worker's 12-hour window is left untouched.
    if (!this.isAutonomousVisit()) {
      this.credentials();
    }
    if (!sameVisit) this.rememberedInputs.clear();
    if (resumed) {
      const fields =
        this.context.fields && typeof this.context.fields === "object"
          ? this.context.fields
          : {};
      this.formSuppressed = new Set(this.context.scanId ? this.context.workerFields || [] : Object.keys(fields));
      // Policy/blanc numbers of an earlier visit must not come back through the
      // remembered values either when this visit issues a new policy.
      if (Array.isArray(this.context.suppressRemembered)) {
        for (const key of this.context.suppressRemembered) {
          if (key) this.formSuppressed.add(String(key));
        }
      }
    } else {
      this.formSuppressed.clear();
    }
    // These only told this method what to do; they are not part of the visit.
    delete this.context.resume;
    delete this.context.suppressRemembered;

    // A new visit: a record from the previous one (the worker went back to the
    // portal from the form) must not come back if this visit produced none -
    // and neither may the previous visit's end state or downloads. A real
    // resume (same visit id) keeps the current page and its end state, so the
    // portal's server-side draft is not abandoned by reloading the start page.
    if (!sameVisit) {
      this.lastSnapshots = [];
      this.errors = [];
      this.issued = false;
      this.completed = false;
      this.issuedAt = 0;
      if (this.autoCompleteTimer) {
        clearTimeout(this.autoCompleteTimer);
        this.autoCompleteTimer = null;
      }
      this.nonTurk = this.context.nonTurk;
      this.downloads = new Map();
      this.requestedUrls = new Set();
      this.seenUrls = new Set();
      this.retriedUrls = new Set();
      this.publishedDownloads = { policy: false, invoice: false };
      this.lastPageUrl = "";
      // The new visit loads its own first page: until that page has finished
      // loading, no side pass touches the overlay (see overlayRefreshAllowed).
      this.pageLoaded = false;
      this.autonomousFormNav = 0;
    }

    const view = this.ensureView();
    // The kiosk wizard is dark: a light view background would show as a white
    // flash between portal pages and before the page's preload cover exists.
    try {
      view.setBackgroundColor(this.isAutonomousVisit() ? "#1e222a" : "#ffffff");
    } catch (err) {
      console.error("[Bulins] could not set the view background:", err);
    }
    if (!this.isOpen) {
      this.isOpen = true;
      // The hosting window gets the resize listener. An autonomous visit lives
      // on the kiosk window, so a host change lets the old window go first.
      if (!this.resizeHandler) this.resizeHandler = () => this.layout();
      if (
        this.resizeWindow &&
        this.resizeWindow !== win &&
        !this.resizeWindow.isDestroyed()
      ) {
        try {
          this.resizeWindow.removeListener("resize", this.resizeHandler);
        } catch (err) {
          // The old host is already gone.
        }
      }
      if (this.resizeWindow !== win) {
        this.resizeWindow = win;
        try {
          win.on("resize", this.resizeHandler);
        } catch (err) {
          console.error("[Bulins] could not watch the window's size:", err);
        }
      }
      // A worker's visit is covered at once. A kiosk visit waits for the first
      // portal page to be ready (attachOnReady): the kiosk page keeps showing
      // its "Preparing your form…" screen meanwhile, so the customer never sees
      // an empty dark page while the portal answers.
      if (this.isAutonomousVisit()) this.attachOnReady(view, win);
      else this.attachView(view, win);
    }

    this.layout();
    const targetUrl =
      sameVisit &&
      this.lastPageUrl &&
      isBulinsPageUrl(this.lastPageUrl) &&
      !isBulinsLoginUrl(this.lastPageUrl) &&
      // A kiosk visit resumes only on a portal form step: its menu (where the
      // login lands) is no place to draw the customer's wizard.
      (this.context.autonomous !== true ||
        BULINS_FORM_URL_PATTERN.test(this.lastPageUrl))
        ? this.lastPageUrl
        : BULINS_START_URL;
    this.pageAskAt = Date.now();
    view.webContents.loadURL(targetUrl).catch((err) => {
      console.error("[Bulins] failed to open the portal page:", err);
      this.noteError(
        "page-load",
        "The Bulins page could not be opened.",
        String((err && err.message) || err || "")
      );
      if (this.isAutonomousVisit() && this.isOpen) this.close("page-load");
    });
    // An autonomous visit ends itself when the portal never finishes loading: a
    // blank view would hide the kiosk and keep every later scan queued.
    if (this.loadWatch) clearTimeout(this.loadWatch);
    this.loadWatch = null;
    if (this.isAutonomousVisit()) {
      const loadVisitId = this.visitId;
      this.loadWatch = setTimeout(() => {
        this.loadWatch = null;
        if (!this.isOpen || this.visitId !== loadVisitId || this.issued) return;
        this.noteError(
          "page-load",
          "The Bulins page did not finish loading.",
          targetUrl
        );
        this.close("page-load");
      }, AUTONOMOUS_PAGE_LOAD_TIMEOUT_MS);
    }
    view.webContents.focus();
    // A scan can start this flow by itself while the app is behind another
    // window: bring the app forward so the portal is actually seen.
    try {
      if (win && !win.isDestroyed()) {
        win.show();
        win.focus();
      }
    } catch (err) {
      console.error("[Bulins] could not focus the main window:", err);
    }
    console.log(`[Bulins] opened in ${this.context.mode || "walkin"} mode`);
    return { ok: true };
  }

  close(reason) {
    if (!this.isOpen) return;
    if (this.scrapeTimer) {
      clearTimeout(this.scrapeTimer);
      this.scrapeTimer = null;
    }
    if (this.autoCompleteTimer) {
      clearTimeout(this.autoCompleteTimer);
      this.autoCompleteTimer = null;
    }
    if (this.loadWatch) {
      clearTimeout(this.loadWatch);
      this.loadWatch = null;
    }
    if (this.loginWatch) {
      clearTimeout(this.loginWatch);
      this.loginWatch = null;
    }
    const win = this.getWindow();
    const view = this.view;
    // A kiosk window closed by hand takes its view with it: there is nothing
    // left to detach, and the visit must still end cleanly (see EndAutonomousVisit
    // in src/main.js).
    const viewAlive = Boolean(
      view && view.webContents && !view.webContents.isDestroyed()
    );
    this.isOpen = false;
    const wasAttached = this.attached;
    this.attached = false;
    if (win && !win.isDestroyed() && viewAlive && wasAttached) {
      try {
        win.contentView.removeChildView(view);
      } catch (err) {
        console.error("[Bulins] failed to remove the view:", err);
      }
    }
    if (!viewAlive) this.view = null;
    // The page under the view decides what happens next (the form, the request
    // lease, the scan file), so it gets the context back with what the form
    // itself produced: every page of the visit folded into one record, whether
    // the portal confirmed the save, and the office's non-Turk tick.
    const context = { ...(this.context || {}) };
    context.record = this.visitRecord();
    context.reason = String(reason || "");
    // A cancelled visit (the worker's Отказ, or the kiosk customer's own cancel
    // & start over) is forgotten completely: no remembered inputs, no
    // suggestions from a policy that was abandoned.
    context.cancelled =
      (reason === "scan-cancelled" || reason === "kiosk-cancelled") && !this.issued;
    if (context.scanId) {
      // A deliberately cleared plate must not be resurrected when the dashboard
      // combines the scan with the portal's record.
      context.fields = { ...context.fields };
      for (const edit of this.rememberedList()) {
        if (edit.cleared && edit.target) delete context.fields[edit.target];
      }
    }
    if (context.scanId && this.issued) {
      context.scanSelections = this.rememberedList().filter((entry) => entry.tag === "select");
    }
    context.issued = this.issued;
    context.completed = this.completed;
    context.nonTurk = this.nonTurk;
    context.paymentType = this.paymentType;
    // The errors this visit ended with, so the form can list them and ask
    // before saving a policy with one unresolved.
    context.errors = this.errorList().filter((entry) => !entry.resolved);
    // The series this policy was issued with becomes the branch's next default.
    // A missing key simply means this visit never touched the field; a value the
    // worker cleared was already forgotten by rememberInputs.
    if (this.issued && context.record.BlancSeries) {
      this.rememberSeries(context.record.BlancSeries);
    }
    // The client name/address of this policy become local suggestions too.
    if (!context.cancelled) this.rememberRecordSuggestions(context.record);
    this.context = null;
    this.log(
      "[Bulins]",
      `closed (${reason || "user"}${context.completed ? ", completed" : ""}).`
    );
    this.onClosed(context);
    // A saved/completed policy ends this visit for good: the next open is a new
    // customer and must not inherit the remembered portal values or resume the
    // saved page.
    if (this.issued || this.completed || context.cancelled) {
      if (context.cancelled) this.lastSnapshots = [];
      this.rememberedInputs.clear();
      this.formSuppressed.clear();
      this.visitId = "";
      this.lastPageUrl = "";
      // The context above carries the errors to the form; a finished visit
      // starts the next one clean (the log keeps them all).
      this.errors = [];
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
    if (!wc || wc.isDestroyed()) return Promise.resolve();

    // A stored login is offered only on the portal's login page, and only once
    // per page load. The page reports back when it actually submits it.
    let autoLogin = null;
    if (
      ready &&
      isBulinsLoginUrl(wc.getURL()) &&
      !this.autoLoginFailed &&
      this.autoLoginAttempts < 1
    ) {
      const pair = this.isAutonomousVisit()
        ? this.autonomousCredentials()
        : this.credentials();
      if (pair) {
        autoLogin = { username: pair.username, password: pair.password };
      }
    }

    const payload = overlayPayload(this.context || {}, {
      fill,
      ready,
      issued: this.issued,
      downloads: this.downloadSummary(),
      remembered: this.rememberedList(),
      suggestions: this.suggestionsPayload(),
      autoLogin,
      autoLoginFailed: this.autoLoginFailed,
      charge: this.chargeSummary(),
      payment: this.paymentType,
      series: this.currentSeries(),
      errors: this.errorList(),
    });
    return wc
      .executeJavaScript(
        // A replacer function, not a replacement string: the payload now carries
        // text the worker typed, and "$&"-like sequences in it must stay literal.
        OVERLAY_SCRIPT.replace("__PAYLOAD__", () => JSON.stringify(payload)),
        true
      )
      // The popup (email/request) mirrors the ✓/• marks the fill just set.
      .then(() => this.publishPanelState())
      .catch((err) => {
        // The page cannot be reached (a dead view, a page still loading): the
        // error is kept and shown on the form. Never re-entered from here - a
        // failure that repeats is deduplicated by noteError.
        this.noteError(
          "overlay",
          "The Bulins page could not be reached by the app.",
          String((err && err.message) || err || "")
        );
      });
  }

  // True for the flows that show the rows in their own window instead of the
  // page's panel (see the flow-info window in src/main.js).
  usesInfoWindow() {
    const mode = this.context && this.context.mode;
    return mode === "email" || mode === "request";
  }

  // The rows and the non-Turk tick as the page sees them right now. Null when
  // the overlay is not there (a page that never loaded, or a dead view).
  async panelState() {
    const wc = this.view && this.view.webContents;
    if (!wc || wc.isDestroyed()) return null;
    try {
      return await wc.executeJavaScript(
        "(function () {" +
          'var h = document.getElementById("__insurance_overlay__");' +
          "if (!h || !h.shadowRoot || typeof h.shadowRoot.__insurancePanelState !== \"function\") return null;" +
          "return h.shadowRoot.__insurancePanelState();" +
          "})()",
        true
      );
    } catch (err) {
      return null;
    }
  }

  // Tell the flow-info window what the page now shows. A walk-in has no such
  // window, so nothing is read there.
  async publishPanelState() {
    if (!this.isOpen || !this.usesInfoWindow()) return null;
    const state = await this.panelState();
    if (state && this.isOpen && this.usesInfoWindow()) {
      this.onOverlayState(state);
    }
    return state;
  }

  // "Fill again" / "Clear filled" from the flow-info window: the same two
  // helpers the in-page panel calls (exposed by the injected script).
  async overlayAction(kind) {
    const wc = this.view && this.view.webContents;
    if (!wc || wc.isDestroyed()) return { ok: false };
    const name =
      kind === "clear" ? "__insuranceClearFilled" : "__insuranceRunFill";
    try {
      const ran = await wc.executeJavaScript(
        "(function () {" +
          'var h = document.getElementById("__insurance_overlay__");' +
          "if (!h || !h.shadowRoot || typeof h.shadowRoot[\"" +
          name +
          "\"] !== \"function\") return false;" +
          'h.shadowRoot["' +
          name +
          '"]();' +
          "return true;" +
          "})()",
        true
      );
      // The ✓ marks change the moment the fill runs.
      await this.publishPanelState();
      return { ok: ran === true };
    } catch (err) {
      return { ok: false };
    }
  }

  // A completed field edit schedules one extra read of the page. It is debounced
  // so typing does not write a snapshot per keystroke.
  scheduleScrape() {
    if (!this.isOpen) return;
    if (this.scrapeTimer) return;
    this.scrapeTimer = setTimeout(() => {
      this.scrapeTimer = null;
      if (!this.isOpen) return;
      void this.scrape().catch((err) => {
        this.noteError(
          "scrape",
          "The Bulins page could not be read.",
          String((err && err.message) || err || "")
        );
      });
    }, 300);
  }

  /**
   * The portal's own server error page. There is no fix for a .NET
   * NullReferenceException from here, but the URL/step/timestamp in
   * bulins-errors.log is what makes the next occurrence traceable.
   */
  notePortalError(source, url, text, title = "") {
    const raw = String(text || "");
    const match = /object reference not set|not set to an instance of an object|nullreferenceexception|изключение/i.exec(
      raw
    );
    if (!match) return false;
    const excerpt = raw
      .slice(Math.max(0, match.index - 80), match.index + 320)
      .replace(/\s+/g, " ")
      .trim();
    const pageUrl = String(url || "");
    const key = `${pageUrl}|${excerpt.slice(0, 120)}`;
    if (this.reportedPageErrors.has(key)) return false;
    this.reportedPageErrors.add(key);
    const line = JSON.stringify({
      at: new Date().toISOString(),
      source: String(source || "page"),
      url: pageUrl,
      title: String(title || ""),
      text: excerpt,
    });
    try {
      fs.appendFileSync(this.errorLogPath, `${line}\n`, "utf8");
    } catch (err) {
      console.error("[Bulins] Could not write the portal error log:", err);
    }
    console.error(`[Bulins] portal error (${source || "page"}) on ${pageUrl}: ${excerpt}`);
    // The worker sees it too: the portal page shows its own .NET error with no
    // way back, so the error box names it and the form lists it.
    const { isNew } = this.rememberError(
      "portal-error",
      "The Bulins site showed an internal error (Object reference not set to an instance of an object).",
      `${excerpt}${pageUrl ? ` (${pageUrl})` : ""}`
    );
    if (isNew) this.publishErrors();
    return true;
  }

  notePageError(payload) {
    if (!payload || typeof payload !== "object") return { ok: false };
    this.notePortalError(
      "page",
      payload.url,
      payload.text,
      payload.title
    );
    return { ok: true };
  }

  handleConsoleMessage(message, sourceId) {
    const text = String(message || "");
    const wc = this.view && this.view.webContents;
    const url = wc && !wc.isDestroyed() ? wc.getURL() : "";
    if (/object reference|not set to an instance|nullreference|изключение/i.test(text)) {
      this.notePortalError("console", url, `${text} (${sourceId || ""})`);
      return;
    }
    // The portal's own uncaught script errors are the other half of "the site
    // is broken": kept (deduplicated) so the next occurrence has a trace and the
    // worker sees the page is not to be trusted.
    if (/uncaught|is not defined|cannot read propert|null is not an object|undefined is not/i.test(text)) {
      this.noteError(
        "page-script",
        `The Bulins page reported a script error: ${text.slice(0, 160)}`,
        `${text} (${sourceId || ""})${url ? ` @ ${url}` : ""}`
      );
    }
  }

  async scrape() {
    const visit = this.context;
    const wc = this.view && this.view.webContents;
    if (!visit || !wc || wc.isDestroyed()) return null;

    let snapshot;
    try {
      snapshot = await wc.executeJavaScript(SCRAPE_SCRIPT, true);
    } catch (err) {
      console.error("[Bulins] scrape failed:", err);
      this.noteError(
        "scrape",
        "The Bulins page could not be read.",
        String((err && err.message) || err || "")
      );
      return null;
    }
    if (visit !== this.context || !snapshot || typeof snapshot !== "object") return null;

    // A portal page that shows its .NET NullReferenceException is recorded with
    // its URL before anything else; the raw page is still not kept.
    this.notePortalError(
      "page",
      snapshot.url,
      snapshot.bodyText,
      snapshot.title
    );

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

    if (!visit.scanId) await this.persist(entry);
    if (visit !== this.context) return null;
    this.lastSnapshots.push(entry);
    while (this.lastSnapshots.length > 20) this.lastSnapshots.shift();
    if (!visit.scanId) this.onScraped(entry);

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
