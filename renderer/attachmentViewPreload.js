const { contextBridge, ipcRenderer } = require("electron");

// Bridge for an attachment window (right-click -> open in a new window). The
// window only shows the file; the toolbar's Print button asks the main process
// to print exactly the file this window was opened with - or, when the picture
// was rotated in the window, the turned picture the worker sees. A PDF passes
// nothing and is printed as itself.
contextBridge.exposeInMainWorld("attachmentView", {
  print: (turnedSrc) =>
    turnedSrc
      ? ipcRenderer.invoke("PrintAttachmentWindow", turnedSrc)
      : ipcRenderer.invoke("PrintAttachmentWindow"),
});
