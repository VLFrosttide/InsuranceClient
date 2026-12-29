const { ipcRenderer, contextBridge } = require("electron");
//Example window.bridge.GlobalKey((event, data) => {})
// Or window.bridge.GlobalKey()

// The API host for this build. main.js takes it from config.js (API_DOMAIN) and
// passes it down through webPreferences.additionalArguments, so no renderer
// file has to hardcode the domain.
const ArgValue = (prefix) => {
  const hit = (process.argv || []).find((arg) => String(arg).startsWith(prefix));
  return hit ? String(hit).slice(prefix.length) : "";
};
const API_BASE = ArgValue("--api-base=");
const WS_URL = ArgValue("--ws-url=");

contextBridge.exposeInMainWorld("bridge", {
  // ---------------------------------------------------------------------------
  // API host (renderer/common.js reads these as API_BASE / WS_URL).
  // apiBase: https origin of the API, wsUrl: its wss .../ws endpoint.
  // ---------------------------------------------------------------------------
  ApiBase: API_BASE,
  WsUrl: WS_URL,

  LoadNewPage: (page) => {
    ipcRenderer.send("LoadPage", page);
  },
  // ---------------------------------------------------------------------------
  // Mouse side buttons (back / forward). The dashboard walks its own pages and
  // claims the buttons with ClaimHistoryNavigation: while it owns them the main
  // process stops Chromium's browser history (which still holds the login page)
  // and sends the direction here instead. OnNavigateHistory returns an
  // unsubscribe function.
  // ---------------------------------------------------------------------------
  ClaimHistoryNavigation: (claimed) => {
    ipcRenderer.send("HistoryNavClaim", claimed !== false);
  },
  OnNavigateHistory: (callback) => {
    const listener = (event, direction) => callback(direction);
    ipcRenderer.on("AppNavigateHistory", listener);
    return () => ipcRenderer.removeListener("AppNavigateHistory", listener);
  },
  PrintImage: (dataUrl) => {
    return ipcRenderer.invoke("PrintImage", dataUrl);
  },
  OpenImageExternal: (dataUrl) => {
    ipcRenderer.send("OpenImageExternal", dataUrl);
  },
  // The certificate the worker printed stays readable while Bulins covers the
  // app: its own window, remembering where the worker last placed it.
  // payload: { filename, mimeType, base64, title }
  ShowCertificateWindow: (payload) => {
    return ipcRenderer.invoke("ShowCertificateWindow", payload);
  },
  // The email title + latest description in its own read-only window, shown
  // while the Bulins view covers the form. The window remembers its place and
  // size (see ShowEmailInfoWindow in main.js).
  ShowEmailInfoWindow: (payload) => {
    return ipcRenderer.invoke("ShowEmailInfoWindow", payload);
  },
  // The right-click menu of an attachment: open it in its own window and/or
  // print it. Resolves the chosen action: "openWindow" (the page then opens
  // and prints), "openWindowAndPrint", "openExternal", or null (dismissed).
  // payload: { filename, mimeType, base64, canPreview, labels }
  ShowAttachmentMenu: (payload) => {
    return ipcRenderer.invoke("ShowAttachmentMenu", payload);
  },
  // One window per call, so several attachments can be open at once.
  // payload: { filename, mimeType, base64, labels }
  OpenAttachmentWindow: (payload) => {
    return ipcRenderer.invoke("OpenAttachmentWindow", payload);
  },
  // Open any email attachment (PDF, document, …) with the OS default app.
  // file: { filename, mimeType, base64 }
  OpenAttachmentExternal: (file) => {
    ipcRenderer.send("OpenAttachmentExternal", file);
  },
  // Print a single attached file (image or PDF). The print is silent - no
  // dialog to confirm - so the worker can print a paper copy on demand by just
  // clicking the button.
  // file: { filename, mimeType, base64 }
  PrintAttachment: (file) => {
    return ipcRenderer.invoke("PrintAttachment", file);
  },

  // Desktop PDF watcher: while a policy is being processed, the worker's tools
  // download the two policy PDFs to the Desktop. The main process polls the
  // Desktop and either streams the new PDFs back here (email policies, where
  // only the invoice is printed) or prints them both - the policy file first,
  // then the invoice - and deletes them (walk-in insurances).
  // options: { mode: "email" | "walkin" | "request" }
  StartDesktopPdfWatch: (sinceMs, options) =>
    ipcRenderer.invoke("StartDesktopPdfWatch", sinceMs, options),
  StopDesktopPdfWatch: (visitId) => ipcRenderer.invoke("StopDesktopPdfWatch", visitId),
  OnDesktopPdfFound: (callback) => {
    const listener = (event, file) => callback(file);
    ipcRenderer.on("DesktopPdfFound", listener);
    return () => ipcRenderer.removeListener("DesktopPdfFound", listener);
  },
  // Values read out of those PDFs as they arrive: { policyNumber, carNumber,
  // blancNumber } - only the ones found in that file. Sent for walk-ins too,
  // which get no attachments but still fill the form from their PDFs.
  OnDesktopPdfFields: (callback) => {
    const listener = (event, fields) => callback(fields);
    ipcRenderer.on("DesktopPdfFields", listener);
    return () => ipcRenderer.removeListener("DesktopPdfFields", listener);
  },

  // Durable outbox (main process): requests that keep retrying until they
  // reach the server, across page changes and app restarts.
  OutboxSubmit: (req, waitMs) => ipcRenderer.invoke("OutboxSubmit", req, waitMs),
  OutboxGetState: () => ipcRenderer.invoke("OutboxGetState"),
  OutboxRetryAll: (includeFailed) =>
    ipcRenderer.invoke("OutboxRetryAll", includeFailed === true),
  OutboxRetry: (id) => ipcRenderer.invoke("OutboxRetry", id),
  OutboxDiscard: (id) => ipcRenderer.invoke("OutboxDiscard", id),
  OutboxAcknowledge: (id) => ipcRenderer.invoke("OutboxAcknowledge", id),
  OutboxUpdateToken: (username, token) =>
    ipcRenderer.invoke("OutboxUpdateToken", username, token),
  // Daily document archive: after the worker ends his shift, the documents that
  // left the 7-day window are downloaded to this PC and then removed from the
  // database (main process: src/documentArchive.js). Resolves to
  // { runs, files, bytes, folder } or { error } / { skipped, reason }.
  DocumentArchive: (payload) => ipcRenderer.invoke("DocumentArchive", payload),
  OnDocumentArchiveProgress: (callback) => {
    const listener = (event, progress) => callback(progress);
    ipcRenderer.on("DocumentArchiveProgress", listener);
    return () => ipcRenderer.removeListener("DocumentArchiveProgress", listener);
  },
  // Privileged raw WebSocket-upgrade probe (bypasses CORS + browser redirect
  // hiding) so the renderer can learn the status + Location a CDN returned.
  WsHandshakeProbe: () => ipcRenderer.invoke("WsHandshakeProbe"),
  // Timed GET /ping from the main process: DNS, TCP, TLS and first-byte
  // timings, so a failed login can say which stage is slow or blocked.
  DiagnoseServer: () => ipcRenderer.invoke("ServerDiagnose"),
  // Append one line to userData/logs/network.log (the trail a worker can hand
  // over when a login misbehaves only on their network).
  LogEvent: (channel, message) =>
    ipcRenderer.send("ClientLog", String(channel || "client"), String(message || "")),
  // The desktop account that just signed in. The stored 12-hour Bulins login is
  // kept only for that account: a different account signing in on this PC
  // clears it (and the portal's cookies) so it has to log in to Bulins itself.
  BulinsSetClientUser: (username) =>
    ipcRenderer.invoke("BulinsSetClientUser", username),

  // ---------------------------------------------------------------------------
  // Client diagnostics (renderer/diag.js).
  //
  // Failed requests (403 first) are kept in userData/diag/pending.jsonl by the
  // main process so they survive page changes and restarts, then uploaded to
  // the server when it is reachable again. DiagContext supplies the facts the
  // renderer cannot read: proxy, public IP, TLS issuer, hostname, versions.
  // ---------------------------------------------------------------------------
  DiagRead: () => ipcRenderer.invoke("DiagQueueRead"),
  DiagSave: (queue) => ipcRenderer.invoke("DiagQueueSave", queue),
  DiagState: () => ipcRenderer.invoke("DiagQueueState"),
  DiagContext: (force) => ipcRenderer.invoke("DiagContext", force === true),
  // Subscribe to queue changes / late deliveries. Returns an unsubscribe fn.
  OnOutboxState: (callback) => {
    const listener = (event, state) => callback(state);
    ipcRenderer.on("OutboxState", listener);
    return () => ipcRenderer.removeListener("OutboxState", listener);
  },
  OnOutboxDelivered: (callback) => {
    const listener = (event, payload) => callback(payload);
    ipcRenderer.on("OutboxDelivered", listener);
    return () => ipcRenderer.removeListener("OutboxDelivered", listener);
  },

  // Auto-update banner. The download state is owned by the main process (a page
  // change destroys this renderer), so a page asks for it on load and then
  // follows the broadcasts. `state` is
  // { phase: "idle" | "downloading" | "ready", version, percent, total, … }.
  UpdateGetState: () => ipcRenderer.invoke("UpdateGetState"),
  // "Restart now" / "Later" on the finished download.
  UpdateInstall: () => ipcRenderer.invoke("UpdateInstall"),
  UpdateDismiss: () => ipcRenderer.invoke("UpdateDismiss"),
  OnUpdateState: (callback) => {
    const listener = (event, state) => callback(state);
    ipcRenderer.on("UpdateState", listener);
    return () => ipcRenderer.removeListener("UpdateState", listener);
  },

  // Bulins border-insurance web form (WebContentsView). Opening an email or a
  // walk-in insurance shows this form instead of the in-app form; the main
  // process scrapes every page the worker visits.
  BulinsOpen: (context) => ipcRenderer.invoke("BulinsOpen", context),
  // The certificate step of the email flow: printed by the form, opened here.
  BulinsStart: (context) => ipcRenderer.invoke("BulinsStart", context),
  // The branch walk-in tariff the completion banner prices from. It is fetched
  // after the portal opens (the visit does not wait for it).
  BulinsSetPricing: (payload) => ipcRenderer.send("BulinsSetPricing", payload),
  BulinsClose: () => ipcRenderer.invoke("BulinsClose"),
  BulinsGetState: () => ipcRenderer.invoke("BulinsGetState"),
  BulinsListScrapes: (limit) => ipcRenderer.invoke("BulinsListScrapes", limit),
  OnBulinsScraped: (callback) => {
    const listener = (event, entry) => callback(entry);
    ipcRenderer.on("BulinsScraped", listener);
    return () => ipcRenderer.removeListener("BulinsScraped", listener);
  },
  OnBulinsClosed: (callback) => {
    const listener = (event, context) => callback(context);
    ipcRenderer.on("BulinsClosed", listener);
    return () => ipcRenderer.removeListener("BulinsClosed", listener);
  },
  // The visit's error list (the same errors the portal page's error box shows):
  // the form lists them and asks before saving with one unresolved.
  OnBulinsErrors: (callback) => {
    const listener = (event, list) => callback(list);
    ipcRenderer.on("BulinsErrors", listener);
    return () => ipcRenderer.removeListener("BulinsErrors", listener);
  },
  // Report an error the form itself caught about the visit (the portal saved a
  // policy without a policy number): it joins the same list and the error box.
  BulinsReportError: (payload) => ipcRenderer.send("BulinsReportError", payload),

  // Scans folder (Desktop\Scans). A scan is read with OCR and waits in the main
  // process until the dashboard starts its walk-in form; the file is deleted
  // only once that policy was saved.
  ScansListPending: () => ipcRenderer.invoke("ScansListPending"),
  ScansTouchPending: (id, details) => ipcRenderer.invoke("ScansTouchPending", id, details),
  ScansDismissPending: (id) => ipcRenderer.invoke("ScansDismissPending", id),
  ScansRecover: (username, branch) => ipcRenderer.invoke("ScansRecover", username, branch),
  OnScanRecoveryChanged: (callback) => {
    const listener = () => callback();
    ipcRenderer.on("ScanRecoveryChanged", listener);
    return () => ipcRenderer.removeListener("ScanRecoveryChanged", listener);
  },
  ScansDeferIssued: (id, fields) => ipcRenderer.invoke("ScansDeferIssued", id, fields),
  // The scan's own window beside the app: main opens it with the Bulins site
  // (the scan's id/file travel with BulinsOpen); when the portal is off or
  // could not open the dashboard asks for it here, as the in-app form opens.
  ScansShowWindow: (scan) => ipcRenderer.invoke("ScansShowWindow", scan),
  // Sent the moment a settled scan starts being read (before the OCR): the
  // autonomous kiosk shows its loading animation from this signal.
  OnScanProcessing: (callback) => {
    const listener = (event, info) => callback(info);
    ipcRenderer.on("ScanProcessing", listener);
    return () => ipcRenderer.removeListener("ScanProcessing", listener);
  },
  // Sent when the scanner starts writing a new file and again when it has
  // settled: the autonomous kiosk swaps its scan screen for "scanning now".
  OnScanActivity: (callback) => {
    const listener = (event, info) => callback(info);
    ipcRenderer.on("ScanActivity", listener);
    return () => ipcRenderer.removeListener("ScanActivity", listener);
  },
  OnScanCaptured: (callback) => {
    const listener = (event, scan) => callback(scan);
    ipcRenderer.on("ScanCaptured", listener);
    return () => ipcRenderer.removeListener("ScanCaptured", listener);
  },
  OnScanFailed: (callback) => {
    const listener = (event, info) => callback(info);
    ipcRenderer.on("ScanFailed", listener);
    return () => ipcRenderer.removeListener("ScanFailed", listener);
  },

  // ---------------------------------------------------------------------------
  // Autonomous mode (admin only): the kiosk window on a second monitor.
  // The main process owns the settings file and the window; the Settings tab
  // and the kiosk page read and change them through these calls.
  // ---------------------------------------------------------------------------
  AutonomousGetSettings: () => ipcRenderer.invoke("AutonomousGetSettings"),
  AutonomousDisplays: () => ipcRenderer.invoke("AutonomousDisplays"),
  AutonomousSetEnabled: (enabled) =>
    ipcRenderer.invoke("AutonomousSetEnabled", enabled === true),
  AutonomousSetDisplay: (displayId) =>
    ipcRenderer.invoke("AutonomousSetDisplay", String(displayId || "")),
  // The dashboard tells main whether the signed-in account is an admin: only an
  // admin account may run the kiosk (a worker's sign-in closes it).
  AutonomousSetAdmin: (isAdmin) =>
    ipcRenderer.invoke("AutonomousSetAdmin", isAdmin === true),
  // The dashboard calls this after login: re-open the kiosk when the mode was
  // left on from last time.
  AutonomousEnsure: () => ipcRenderer.invoke("AutonomousEnsure"),
  // The kiosk finished a completed visit: open the auto-save form in the app.
  AutonomousOpenAutoSave: () => ipcRenderer.invoke("AutonomousOpenAutoSave"),
  // The customer cancelled the whole process (after confirming): main closes
  // the portal view, dismisses the scan and the kiosk starts over.
  AutonomousCancel: () => ipcRenderer.invoke("AutonomousCancel"),
  // The kiosk's "Start scanning" button: main acquires one page from the
  // flatbed scanner at 200 dpi into Desktop\Scans, where the scan watcher reads
  // it like any other scan. Resolves { ok, file, name, dpi } or { ok: false, error }.
  AutonomousScanNow: () => ipcRenderer.invoke("AutonomousScanNow"),
  // The kiosk's Done screen: has this visit's paper come out yet, and the
  // report from main once both copies have settled (printed, skipped or
  // failed). The kiosk turns the screen into the thank-you one on that report.
  AutonomousPrintState: (visitId) =>
    ipcRenderer.invoke("AutonomousPrintState", String(visitId || "")),
  OnAutonomousPrintSettled: (callback) => {
    const listener = (event, info) => callback(info);
    ipcRenderer.on("AutonomousPrintSettled", listener);
    return () => ipcRenderer.removeListener("AutonomousPrintSettled", listener);
  },
  OnAutonomousSettings: (callback) => {
    const listener = (event, state) => callback(state);
    ipcRenderer.on("AutonomousSettingsChanged", listener);
    return () => ipcRenderer.removeListener("AutonomousSettingsChanged", listener);
  },
  // The kiosk's own Bulins logins (never expire): the kiosk's login screen and
  // the Settings tab save, choose and delete them.
  AutonomousCredentialsStatus: () =>
    ipcRenderer.invoke("AutonomousCredentialsStatus"),
  AutonomousCredentialsSave: (username, password) =>
    ipcRenderer.invoke(
      "AutonomousCredentialsSave",
      String(username || ""),
      String(password || "")
    ),
  AutonomousCredentialsSelect: (username) =>
    ipcRenderer.invoke("AutonomousCredentialsSelect", String(username || "")),
  AutonomousCredentialsDelete: (username) =>
    ipcRenderer.invoke(
      "AutonomousCredentialsDelete",
      username == null ? "" : String(username)
    ),
  OnAutonomousCredentialsChanged: (callback) => {
    const listener = (event, state) => callback(state);
    ipcRenderer.on("AutonomousCredentialsChanged", listener);
    return () => ipcRenderer.removeListener("AutonomousCredentialsChanged", listener);
  },

  // ---------------------------------------------------------------------------
  // Admin settings (Settings tab, admins only): per-computer choices main owns
  // (userData/admin-settings.json). "Skip printing": while it is on the app
  // skips the printing steps it normally does by itself (the certificate print
  // before Bulins opens, the kiosk's scan print and the automatic printing of
  // the downloaded PDFs). "printer" / "scanner": the default printer every
  // silent print goes to and the scanner the kiosk's Start scanning button
  // scans on ("" = automatic). The dashboard mirrors the answer to localStorage
  // (common.js: isSkipPrintingEnabled); the form page reads that copy
  // synchronously.
  // ---------------------------------------------------------------------------
  AdminSettingsGet: () => ipcRenderer.invoke("AdminSettingsGet"),
  AdminSettingsSetSkipPrinting: (enabled) =>
    ipcRenderer.invoke("AdminSettingsSetSkipPrinting", enabled === true),
  // The default printer (its OS device name) and the default scanner (its
  // device id) the Settings tab picks for this computer; "" means automatic.
  AdminSettingsSetPrinter: (name) =>
    ipcRenderer.invoke("AdminSettingsSetPrinter", String(name || "")),
  AdminSettingsSetScanner: (id) =>
    ipcRenderer.invoke("AdminSettingsSetScanner", String(id || "")),
  // The devices the Settings tab's pickers offer: printers ([{ name,
  // displayName, isDefault }]) and scanners ({ ok, scanners: [{ id, name }] }).
  PrintersList: () => ipcRenderer.invoke("PrintersList"),
  ScannersList: () => ipcRenderer.invoke("ScannersList"),
  OnAdminSettings: (callback) => {
    const listener = (event, state) => callback(state);
    ipcRenderer.on("AdminSettingsChanged", listener);
    return () => ipcRenderer.removeListener("AdminSettingsChanged", listener);
  },

  // ---------------------------------------------------------------------------
  // Blanc stack: the pre-numbered blank policy forms loaded in the kiosk's
  // printer (Settings tab, admins only; kiosk mode only - docs/blanc-stack.md).
  // The main process owns the stack (userData/blanc-stack.json) and the
  // pointer; the dashboard mirrors it to localStorage (common.js: getBlancStack)
  // and the kiosk's auto-save form fills the next blanc in and moves the stack
  // on (BlancStackAdvance) once the policy is saved.
  // ---------------------------------------------------------------------------
  BlancStackGet: () => ipcRenderer.invoke("BlancStackGet"),
  BlancStackSet: (start, end) =>
    ipcRenderer.invoke("BlancStackSet", Number(start) || 0, Number(end) || 0),
  BlancStackAdvance: () => ipcRenderer.invoke("BlancStackAdvance"),
  OnBlancStack: (callback) => {
    const listener = (event, state) => callback(state);
    ipcRenderer.on("BlancStackChanged", listener);
    return () => ipcRenderer.removeListener("BlancStackChanged", listener);
  },
});
// GetIconPath: (callback) => ipcRenderer.on("GetIconPath", callback),
