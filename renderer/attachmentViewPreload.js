const { contextBridge, ipcRenderer } = require("electron");

// Bridge for an attachment window (right-click -> open in a new window). The
// window only shows the file; the toolbar's Print button asks the main process
// to print exactly the file this window was opened with.
contextBridge.exposeInMainWorld("attachmentView", {
  print: () => ipcRenderer.invoke("PrintAttachmentWindow"),
});
