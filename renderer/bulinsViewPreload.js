const { contextBridge, ipcRenderer } = require("electron");

// A kiosk (autonomous) visit draws its own dark touch wizard over the portal
// (see src/bulinsFields.js). The wizard script can only run at dom-ready, so
// between two portal pages the real Bulins page would be painted for a moment.
// This page-start cover hides it from the very first paint: the customer only
// ever sees our wizard (the overlay shell sits above this cover). The main
// process says whether THIS view's open visit is autonomous.
let autonomousVisit = false;
let preparingLabel = "";
try {
  autonomousVisit = ipcRenderer.sendSync("BulinsViewAutonomous") === true;
  if (autonomousVisit) {
    preparingLabel = String(ipcRenderer.sendSync("BulinsViewPreparing") || "");
  }
} catch (err) {
  autonomousVisit = false;
  preparingLabel = "";
}
if (autonomousVisit) {
  const COVER_ID = "__insurance_auto_cover__";
  const PAGE_CSS_ID = "__insurance_auto_page_css__";
  const COVER_CSS_ID = "__insurance_auto_cover_css__";
  // The portal document itself must stay out of sight: hide its own (white,
  // platform-drawn) scrollbars and paint it dark while a new page loads, before
  // the overlay script can run. The inline !important styles cannot be beaten
  // by the portal's own stylesheets; the overlay's scroll areas are styled
  // inside its shadow root.
  const pageCss =
    "html,body{overflow:hidden!important;background:#1e222a!important;}" +
    "html,body,body *{scrollbar-width:none!important;}" +
    "html::-webkit-scrollbar,body::-webkit-scrollbar," +
    "html *::-webkit-scrollbar,body *::-webkit-scrollbar{display:none!important;width:0!important;height:0!important;}";
  // The cover is the kiosk's "Preparing…" screen, painted from the very first
  // frame of every portal page. The wizard script can only run at dom-ready, and
  // the view is only put over the kiosk window once that has happened (see
  // attachOnReady in src/bulins.js) - so between the kiosk's reading screen and
  // the form the customer sees this spinner, never an empty dark page.
  const coverCss =
    "@keyframes __insuranceAutoSpin{to{transform:rotate(360deg);}}" +
    "#" + COVER_ID + "{position:fixed;left:0;top:0;right:0;bottom:0;z-index:2147483500;" +
    "background:#1e222a;pointer-events:none;display:flex;flex-direction:column;" +
    "align-items:center;justify-content:center;gap:16px;}" +
    "#" + COVER_ID + " .__insuranceAutoSpinner{width:64px;height:64px;border-radius:50%;" +
    "border:6px solid #3a4250;border-top-color:#4f8cff;" +
    "animation:__insuranceAutoSpin 900ms linear infinite;}" +
    "#" + COVER_ID + " .__insuranceAutoLabel{font:600 18px 'Segoe UI',system-ui,-apple-system,sans-serif;" +
    "color:#c7cfdb;}";
  const hidePageChrome = () => {
    const root = document.documentElement;
    if (!root) return false;
    let style = document.getElementById(PAGE_CSS_ID);
    if (!style) {
      style = document.createElement("style");
      style.id = PAGE_CSS_ID;
      style.textContent = pageCss;
      (document.head || root).appendChild(style);
    } else if (document.head && style.parentNode !== document.head) {
      try {
        document.head.appendChild(style);
      } catch (err) {}
    }
    try {
      root.style.setProperty("overflow", "hidden", "important");
      root.style.setProperty("background", "#1e222a", "important");
    } catch (err) {}
    if (document.body) {
      try {
        document.body.style.setProperty("overflow", "hidden", "important");
        document.body.style.setProperty("background", "#1e222a", "important");
      } catch (err) {}
    }
    return true;
  };
  const ensureCoverCss = () => {
    const root = document.documentElement;
    if (!root) return;
    let style = document.getElementById(COVER_CSS_ID);
    if (!style) {
      style = document.createElement("style");
      style.id = COVER_CSS_ID;
      style.textContent = coverCss;
      (document.head || root).appendChild(style);
    } else if (document.head && style.parentNode !== document.head) {
      try {
        document.head.appendChild(style);
      } catch (err) {}
    }
  };
  const installCover = () => {
    const root = document.documentElement;
    if (!root) return false;
    hidePageChrome();
    ensureCoverCss();
    const container = document.body || root;
    let cover = document.getElementById(COVER_ID);
    if (!cover) {
      cover = document.createElement("div");
      cover.id = COVER_ID;
      cover.setAttribute("aria-hidden", "true");
      // The base look is inline as well: a portal page whose CSP drops our
      // <style> still paints the dark cover (and the ring, without the spin).
      cover.style.cssText =
        "position:fixed;left:0;top:0;right:0;bottom:0;z-index:2147483500;" +
        "background:#1e222a;pointer-events:none;display:flex;flex-direction:column;" +
        "align-items:center;justify-content:center;gap:16px;";
      const spinner = document.createElement("div");
      spinner.className = "__insuranceAutoSpinner";
      spinner.style.cssText =
        "width:64px;height:64px;border-radius:50%;border:6px solid #3a4250;" +
        "border-top-color:#4f8cff;";
      cover.appendChild(spinner);
      if (preparingLabel) {
        const label = document.createElement("div");
        label.className = "__insuranceAutoLabel";
        label.textContent = preparingLabel;
        label.style.cssText =
          "font:600 18px 'Segoe UI',system-ui,-apple-system,sans-serif;color:#c7cfdb;";
        cover.appendChild(label);
      }
      container.appendChild(cover);
    } else if (cover.parentNode && cover.parentNode !== container) {
      // It was attached to <html> before <body> existed: move it into the body.
      try {
        cover.parentNode.removeChild(cover);
        container.appendChild(cover);
      } catch (err) {}
    }
    // The body may appear a moment after <html>; keep observing until it is
    // there so its inline overflow/background are set before anything shows.
    return Boolean(document.body);
  };
  if (!installCover()) {
    try {
      if (typeof MutationObserver === "function") {
        const observer = new MutationObserver(() => {
          if (installCover()) observer.disconnect();
        });
        observer.observe(document, { childList: true, subtree: true });
      }
    } catch (err) {}
  }
  if (document.addEventListener) {
    document.addEventListener("DOMContentLoaded", installCover);
  }
}

// Bridge for the Bulins web form loaded in a WebContentsView. The fixed
// "← Insurance" button injected into the page calls close() to hand control
// back to the app.
contextBridge.exposeInMainWorld("bulinsBridge", {
  close: () => ipcRenderer.send("BulinsViewCloseRequest"),
  cancelScan: () => ipcRenderer.send("BulinsCancelScan"),
  // The kiosk's cancel & start over (asked and confirmed inside the wizard):
  // main closes the visit with the kiosk-cancelled reason, dismisses the scan
  // and the kiosk page returns to its landing page.
  cancelKiosk: () => ipcRenderer.invoke("AutonomousCancel"),
  showScan: () => ipcRenderer.send("BulinsShowScan"),
  // Ask the app to download one of the portal's two "ФАЙЛ ЗА ПРИНТИРАНЕ" links
  // (the policy and the payment slip) straight to the Desktop.
  download: (url) => ipcRenderer.send("BulinsViewDownload", String(url || "")),
  // The explicit end of the visit: only allowed with both PDFs downloaded. The
  // choice is passed with the click too, so a just-picked Cash/Card cannot be
  // lost to a late IPC message.
  complete: (value) =>
    ipcRenderer.invoke(
      "BulinsComplete",
      value === "Card" ? "Card" : value === "Cash" ? "Cash" : undefined
    ),
  // Cash or Card, chosen on the saved page; carried into the saved policy.
  payment: (value) => ipcRenderer.send("BulinsSetPayment", value === "Card" ? "Card" : "Cash"),
  // The office's own non-Turk tick (shown on the client page).
  nonTurk: (value) => ipcRenderer.send("BulinsSetNonTurk", value === true),
  // What the worker typed straight into a portal page. The app keeps it for the
  // rest of the visit, so going to the next page (or back to the form and into
  // the portal again) does not lose it. Only the worker's own edits are sent.
  remember: (values, visitId) => ipcRenderer.send("BulinsRememberInputs", values, visitId),
  // A completed client name/address edit feeds the local suggestion history.
  suggest: (payload) => ipcRenderer.send("BulinsSuggestValue", payload),
  // The credentials the worker submitted on the login page. Main keeps them in
  // memory until the portal accepts the login, then stores them encrypted.
  credentials: (payload) => ipcRenderer.send("BulinsCredentials", payload),
  // The automatic login really clicked the portal's submit button; a return to
  // the login page after this means the stored pair was rejected.
  autoLoginStarted: () => ipcRenderer.send("BulinsAutoLoginStarted"),
  // The portal's own .NET error page/alert, written to bulins-errors.log.
  pageError: (payload) => ipcRenderer.send("BulinsPageError", payload),
  // An error the overlay caught itself (a script error, a value that does not
  // fit its box): the app keeps it in the visit's error list and draws it in
  // the error box with the rest.
  error: (payload) => ipcRenderer.send("BulinsReportError", payload),
  // The worker dismissed one error in the error box.
  dismissError: (id) => ipcRenderer.send("BulinsDismissError", String(id || "")),
  // Live "which of the two PDFs are here" state for the completion button.
  onDownloads: (callback) => {
    const listener = (event, state) => callback(state);
    ipcRenderer.on("BulinsDownloadState", listener);
    return () => ipcRenderer.removeListener("BulinsDownloadState", listener);
  },
  // The visit's error list, re-sent whenever it changes (a new error, one
  // dismissed).
  onErrors: (callback) => {
    const listener = (event, list) => callback(list);
    ipcRenderer.on("BulinsErrors", listener);
    return () => ipcRenderer.removeListener("BulinsErrors", listener);
  },
});
