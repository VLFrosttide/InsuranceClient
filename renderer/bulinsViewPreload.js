const { contextBridge, ipcRenderer } = require("electron");

// Bridge for the Bulins web form loaded in a WebContentsView. The fixed
// "← Insurance" button injected into the page calls close() to hand control
// back to the app.
contextBridge.exposeInMainWorld("bulinsBridge", {
  close: () => ipcRenderer.send("BulinsViewCloseRequest"),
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
  remember: (values) => ipcRenderer.send("BulinsRememberInputs", values),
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
