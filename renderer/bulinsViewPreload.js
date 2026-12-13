const { contextBridge, ipcRenderer } = require("electron");

// Bridge for the Bulins web form loaded in a WebContentsView. The fixed
// "← Insurance" button injected into the page calls close() to hand control
// back to the app.
contextBridge.exposeInMainWorld("bulinsBridge", {
  close: () => ipcRenderer.send("BulinsViewCloseRequest"),
  // Ask the app to download one of the portal's two "ФАЙЛ ЗА ПРИНТИРАНЕ" links
  // (the policy and the payment slip) straight to the Desktop.
  download: (url) => ipcRenderer.send("BulinsViewDownload", String(url || "")),
  // The explicit end of the visit: only allowed with both PDFs downloaded.
  complete: () => ipcRenderer.invoke("BulinsComplete"),
  // The office's own non-Turk tick (shown on the client page).
  nonTurk: (value) => ipcRenderer.send("BulinsSetNonTurk", value === true),
  // What the worker typed straight into a portal page. The app keeps it for the
  // rest of the visit, so going to the next page (or back to the form and into
  // the portal again) does not lose it. Only the worker's own edits are sent.
  remember: (values) => ipcRenderer.send("BulinsRememberInputs", values),
  // Live "which of the two PDFs are here" state for the completion button.
  onDownloads: (callback) => {
    const listener = (event, state) => callback(state);
    ipcRenderer.on("BulinsDownloadState", listener);
    return () => ipcRenderer.removeListener("BulinsDownloadState", listener);
  },
});
