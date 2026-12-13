const { contextBridge, ipcRenderer } = require("electron");

// Bridge for the flow-info window (an email or a broker request while the
// Bulins portal covers the form). The page shows the email/request text, the
// rows the portal is filled with and the office's non-Turk tick. Its two
// buttons act on the portal page exactly like the in-page panel's did, and main
// pushes the page's current marks here after every fill pass.
contextBridge.exposeInMainWorld("infoBridge", {
  runFill: () => ipcRenderer.invoke("BulinsInfoAction", "fill"),
  clearFilled: () => ipcRenderer.invoke("BulinsInfoAction", "clear"),
  onState: (callback) => {
    if (typeof callback !== "function") return () => {};
    const listener = (event, state) => callback(state);
    ipcRenderer.on("BulinsInfoState", listener);
    return () => ipcRenderer.removeListener("BulinsInfoState", listener);
  },
});
