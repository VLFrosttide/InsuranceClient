"use strict";
//Starts with: npm start

import {
  app,
  BrowserWindow,
  globalShortcut,
  screen,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  dialog,
  shell,
  powerMonitor,
  net,
  session,
  safeStorage,
} from "electron";
import path from "path";
import fs from "fs";
import os from "node:os";
import https from "node:https";
import dnsLookup from "node:dns";
import crypto from "node:crypto";
import electronUpdater from "electron-updater";
import { Outbox } from "./outbox.js";
import { BulinsController } from "./bulins.js";
import {
  ScanWatcher,
  ensureOcrLanguages,
  SCAN_EXTENSIONS,
  recognizeFile,
  scanWordHits,
} from "./scans.js";
import { analyzeScan, orientScan, flipPlan } from "./scanOrient.js";
import { splitScan } from "./scanSplit.js";
import {
  pdfFields,
  policyPdfName,
  policyNumberLooksRight,
  blankNumberLooksRight,
} from "./pdfFields.js";
import { emailInfoWindowHtml } from "./emailInfoHtml.js";
import {
  desktopPdfAlreadyHandled,
  desktopPdfBelongsToForm,
  desktopPdfIdentity,
  desktopPdfPrintOrder,
  desktopPdfShouldPrint,
} from "./desktopPdfWatch.js";
import { API } from "./config.js";
import { runDocumentArchive, defaultArchiveDir } from "./documentArchive.js";
const { autoUpdater } = electronUpdater;
let win;
// True while the page on screen walks its own pages with the mouse side
// buttons (the dashboard, WorkPage). It claims the buttons over IPC; a page
// change drops the claim (see the LoadPage handler below).
let HistoryNavClaimed = false;
let PreloadPath = path.join(app.getAppPath(), "/renderer/preload.js");

// The API host is defined once in config.js; the CSP, the outbox allow-list,
// the diagnostics and the renderer all use these values.
console.log(`[API] Using ${API.apiBase} (WebSocket ${API.wsUrl})`);

// The app's release number (package.json "version"). Reading package.json
// directly keeps this accurate in both `npm start` (unpackaged) and the
// packaged build, where `app.getVersion()` would report Electron's own version
// during development instead of the app's release number.
let APP_VERSION = "";
try {
  APP_VERSION = JSON.parse(
    fs.readFileSync(path.join(app.getAppPath(), "package.json"), "utf8")
  ).version;
} catch {
  APP_VERSION = app.getVersion();
}

// Surface the release number in the process name so it is easy to confirm
// which build is actually running (Task Manager / process list).
process.title = `Insurance ${APP_VERSION}`;

// ---------------------------------------------------------------------------
// One profile per build, and one running copy per profile.
//
// The installed app and an `npm start` run used to share %APPDATA%\Insurance.
// Two Chromium instances cannot initialise the same Cache / GPUCache folders
// (the "Unable to move the cache: Access is denied" lines), and both main
// processes would write the same outbox, diagnostics and log files - a queued
// policy could even be retried by both. An unpackaged run therefore gets its
// own profile, so it can run next to the installed app; a second launch of the
// SAME build only brings the window that is already open to the front.
//
// INSURANCE_USER_DATA_DIR points a run at another profile on purpose (e.g. to
// reuse the installed app's profile while testing a build).
// ---------------------------------------------------------------------------
const UserDataOverride = String(
  process.env.INSURANCE_USER_DATA_DIR || ""
).trim();
if (UserDataOverride) {
  app.setPath("userData", path.resolve(UserDataOverride));
} else if (!app.isPackaged) {
  app.setPath("userData", path.join(app.getPath("appData"), "Insurance (dev)"));
}

// The lock lives in the profile above, so each build has its own copy.
const HasSingleInstanceLock = app.requestSingleInstanceLock();
if (!HasSingleInstanceLock) {
  // Another copy of this build is already running; it gets the focus below.
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!win || win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    if (!win.isVisible()) win.show();
    win.focus();
  });
}
console.log(
  `[Profile] ${app.getPath("userData")}${
    HasSingleInstanceLock ? "" : " (another copy is already running)"
  }`
);

const CreateWindow = () => {
  win = new BrowserWindow({
    width: 1280,
    height: 860,
    x: 60,
    y: 40,
    title: `Insurance ${APP_VERSION}`,

    webPreferences: {
      nodeIntegration: false,
      sandbox: true,
      contextIsolation: true,
      preload: PreloadPath,
      // Built from config.js: connect-src lists the API/WebSocket host and the
      // local dev server, so the policy never has to be edited by hand.
      contentSecurityPolicy: API.csp,
      // --api-base / --ws-url for renderer/preload.js (window.bridge.ApiBase).
      additionalArguments: API.rendererArgs,
    },
  });

  win.loadFile("renderer/LoginPage/index.html");
  GuardWindowClose(win);
  // A normal certificate window would otherwise outlive the app's own window.
  win.on("closed", () => CloseCertificateWindow());
  // The same for the email-info and attachment windows opened from the form.
  win.on("closed", () => CloseEmailInfoWindow());
  win.on("closed", () => CloseAttachmentWindows());

  // Keep the release number visible in the title bar even after a page sets
  // its own document title (e.g. "Insurance - Login").
  win.on("page-title-updated", (event) => {
    event.preventDefault();
    win.setTitle(`Insurance ${APP_VERSION}`);
  });

  // Ctrl + ~ (backquote) toggles DevTools. The application menu is removed, so
  // its built-in accelerator is unavailable; handle the key directly instead.
  win.webContents.on("before-input-event", (event, input) => {
    if (
      input.type === "keyDown" &&
      input.control &&
      !input.alt &&
      (input.code === "Backquote" || input.key === "`" || input.key === "~")
    ) {
      win.webContents.toggleDevTools();
      event.preventDefault();
    }
  });

  // Right-click context menu with a "Copy" action, available on every page of
  // the app. The application menu is removed, so Electron shows no menu on
  // right-click by default; build one on demand instead.
  win.webContents.on("context-menu", (event, params) => {
    ShowContextMenu(win, params);
  });
  EnableCopyShortcut(win);

  // Mouse side buttons (back / forward). Some mice send them as AppCommands
  // (Windows) while others arrive in the page as mouseup buttons 3 / 4. A page
  // that walks its own pages - the dashboard (WorkPage) - claims the buttons:
  // the default Chromium history navigation is stopped (it still held the
  // login page, so walking back logged the worker out) and the direction is
  // handed to the page instead.
  win.on("app-command", (event, command) => {
    const direction =
      command === "browser-backward"
        ? "back"
        : command === "browser-forward"
          ? "forward"
          : "";
    if (!direction || !HistoryNavClaimed) return;
    event.preventDefault();
    win.webContents.send("AppNavigateHistory", direction);
  });
};

// Labels for the right-click menu, following the language chosen in the UI
// (stored by renderer/common.js in localStorage under "lang", default "bg").
const CONTEXT_MENU_LABELS = {
  bg: { copy: "Копирай", copyImage: "Копирай изображението", paste: "Постави" },
  en: { copy: "Copy", copyImage: "Copy image", paste: "Paste" },
};

// Ctrl+C copies the selected text in EVERY window the app opens - the main
// window, a modal on it, the email/request window, a certificate window and an
// attachment window. The application menu is removed, so the shortcut is wired
// explicitly instead of relying on a menu accelerator: it reaches the page
// whatever element holds the selection (a paragraph in the info window, text in
// a PDF, a value in a form field).
function EnableCopyShortcut(targetWin) {
  if (!targetWin || !targetWin.webContents) return;
  targetWin.webContents.on("before-input-event", (event, input) => {
    if (!input || input.type !== "keyDown") return;
    if (input.alt || !(input.control || input.meta)) return;
    const key = String(input.key || "").toLowerCase();
    const code = String(input.code || "");
    if (key !== "c" && code !== "KeyC") return;
    event.preventDefault();
    targetWin.webContents.copy();
  });
}

const ShowContextMenu = async (targetWin, params) => {
  let lang = "bg";
  try {
    const stored = await targetWin.webContents.executeJavaScript(
      'localStorage.getItem("lang")',
      true
    );
    if (stored && CONTEXT_MENU_LABELS[stored]) lang = stored;
  } catch {
    // Page not ready / navigating — fall back to the default language.
  }

  if (targetWin.isDestroyed()) return;

  const labels = CONTEXT_MENU_LABELS[lang];
  const hasSelection =
    Boolean(params.selectionText && params.selectionText.trim()) ||
    Boolean(params.editFlags && params.editFlags.canCopy);

  // Paste is available when there is something in the clipboard that can be
  // inserted into the focused editable element.
  const canPaste = Boolean(params.editFlags && params.editFlags.canPaste);
  // A picture (the certificate window, an attachment window) can be copied as
  // a picture: the right click names the image under the pointer.
  const onImage = String(params.mediaType || "") === "image";

  const template = [
    {
      label: labels.copy,
      role: "copy",
      accelerator: "CmdOrCtrl+C",
      enabled: hasSelection,
    },
  ];
  if (onImage) {
    template.push({
      label: labels.copyImage,
      accelerator: "CmdOrCtrl+Shift+C",
      click: () => {
        try {
          targetWin.webContents.copyImageAt(
            Number(params.x) || 0,
            Number(params.y) || 0
          );
        } catch (err) {
          console.error("[ContextMenu] Could not copy the image:", err);
        }
      },
    });
  }
  template.push({
    label: labels.paste,
    role: "paste",
    accelerator: "CmdOrCtrl+V",
    enabled: canPaste,
  });

  const menu = Menu.buildFromTemplate(template);
  menu.popup({ window: targetWin, x: params.x, y: params.y });
};

// ---------------------------------------------------------------------------
// Auto-update: download state + banner
// ---------------------------------------------------------------------------
// electron-updater downloads a new release in the background (autoDownload is
// on). The renderer draws a banner along the top of the window with the live
// percentage and, once the download has finished, the "Restart now / Later"
// buttons - those replaced the native modal dialog, which interrupted whatever
// the worker was typing.
//
// The state lives here, not in a page: every page change destroys the renderer,
// so a freshly loaded page asks for the current state (UpdateGetState) and then
// follows the broadcasts.
const UpdateState = {
  phase: "idle", // "idle" | "downloading" | "ready"
  version: null, // release being downloaded / waiting to be installed
  percent: null, // 0-100; null while the total size is still unknown
  transferred: 0,
  total: 0,
  bytesPerSecond: 0,
  demo: false, // set by INSURANCE_UPDATE_DEMO, see SetupUpdateDemo below
  dismissedVersion: null, // the worker chose "Later" for this version
};

const UpdateStateSnapshot = () => ({
  phase: UpdateState.phase,
  version: UpdateState.version,
  percent: UpdateState.percent,
  transferred: UpdateState.transferred,
  total: UpdateState.total,
  bytesPerSecond: UpdateState.bytesPerSecond,
  demo: UpdateState.demo,
});

// Merge a patch into the state and push it to every open window.
const SetUpdateState = (patch) => {
  Object.assign(UpdateState, patch);
  BroadcastToWindows("UpdateState", UpdateStateSnapshot());
};

// Unpackaged builds never download a release, so during `npm start` the banner
// would never appear. INSURANCE_UPDATE_DEMO=1 walks the real states (0 -> 100 %
// and then "ready") with a fake version, so the look can be checked without
// publishing anything; its buttons are inert.
const SetupUpdateDemo = () => {
  const version = `${APP_VERSION}-demo`;
  UpdateState.demo = true;
  let percent = 0;
  SetUpdateState({
    phase: "downloading",
    version,
    percent: 0,
    transferred: 0,
    total: 0,
    bytesPerSecond: 0,
  });
  const timer = setInterval(() => {
    percent = Math.min(100, percent + 4);
    SetUpdateState({
      percent,
      transferred: percent,
      total: 100,
      bytesPerSecond: 1250 * 1024,
    });
    if (percent >= 100) {
      clearInterval(timer);
      SetUpdateState({ phase: "ready" });
    }
  }, 400);
  console.log(`Auto-update: DEMO mode, simulating version ${version}.`);
};

// Auto-update from GitHub Releases. Only runs in the packaged app, but the IPC
// handlers are registered on every build so the renderer can always ask for the
// state (an unpackaged build simply never leaves "idle").
const SetupAutoUpdater = () => {
  ipcMain.handle("UpdateGetState", () => UpdateStateSnapshot());

  // "Restart now" in the banner. The reply is returned before the restart so
  // the renderer can still report a failure.
  ipcMain.handle("UpdateInstall", () => {
    if (UpdateState.phase !== "ready") return { ok: false, error: "not-ready" };
    // The demo has no downloaded installer behind it.
    if (UpdateState.demo) return { ok: false, error: "demo" };
    setImmediate(() => autoUpdater.quitAndInstall());
    return { ok: true };
  });

  // "Later" in the banner: take it off the screen for this version.
  // autoInstallOnAppQuit then installs the update the next time the app closes,
  // and a newer release asks again.
  ipcMain.handle("UpdateDismiss", () => {
    UpdateState.dismissedVersion = UpdateState.version;
    SetUpdateState({ phase: "idle" });
    return { ok: true };
  });

  if (!app.isPackaged) {
    if (process.env.INSURANCE_UPDATE_DEMO === "1") SetupUpdateDemo();
    return;
  }

  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;

  // Log each lifecycle step so update behaviour is easy to trace when
  // diagnosing whether auto-update is working.
  autoUpdater.on("checking-for-update", () => {
    console.log("Auto-update: checking for updates…");
  });
  autoUpdater.on("update-available", (info) => {
    console.log(`Auto-update: version ${info.version} available, downloading…`);
    // "Later" was chosen for exactly this release: keep it off the screen.
    if (UpdateState.dismissedVersion === info.version) return;
    SetUpdateState({
      phase: "downloading",
      version: info.version,
      percent: 0,
      transferred: 0,
      total: 0,
      bytesPerSecond: 0,
    });
  });
  autoUpdater.on("update-not-available", () => {
    console.log("Auto-update: already up to date.");
  });

  // The progress event fires for every chunk; the banner only needs a few
  // updates per second (its CSS keeps the line moving in between), so the
  // broadcasts are throttled. The final 100 % is always sent.
  let lastProgressAt = 0;
  autoUpdater.on("download-progress", (progress) => {
    const total = Number(progress && progress.total) || 0;
    const transferred = Number(progress && progress.transferred) || 0;
    const reported = Number(progress && progress.percent);
    const percent = Number.isFinite(reported)
      ? reported
      : total > 0
        ? (transferred / total) * 100
        : null;
    const rounded =
      percent === null ? null : Math.max(0, Math.min(100, Math.round(percent)));
    const now = Date.now();
    if (rounded !== 100 && now - lastProgressAt < 250) return;
    lastProgressAt = now;
    SetUpdateState({
      phase: "downloading",
      percent: rounded,
      transferred,
      total,
      bytesPerSecond: Number(progress && progress.bytesPerSecond) || 0,
    });
  });

  autoUpdater.on("error", (err) => {
    console.error("Auto-update error:", err);
    // Never leave the banner stuck at "downloading 37 %": an error that stops
    // the download takes it off the screen.
    if (UpdateState.phase === "downloading") SetUpdateState({ phase: "idle" });
  });

  // "Restart now" on an update must not be blocked by the unsent-policies
  // prompt: queued policies are on disk and are sent after the restart.
  autoUpdater.on("before-quit-for-update", () => {
    closeConfirmed = true;
  });

  // The download has finished: the banner turns into the "Restart now / Later"
  // prompt. This used to be a native modal dialog, which interrupted whatever
  // the worker was typing. A periodic re-check re-emits this event for the
  // cached download, so "Later" is remembered per version and a newer release
  // asks again.
  autoUpdater.on("update-downloaded", (info) => {
    console.log(`Auto-update: version ${info.version} downloaded.`);
    if (info.version === UpdateState.dismissedVersion) return;
    SetUpdateState({ phase: "ready", version: info.version, percent: 100 });
  });

  // Check for new releases while the app keeps running, so users do not have
  // to restart it just to discover that an update is live. One check an hour is
  // enough: a published release stays published, and the focus/resume checks
  // below catch the moment someone comes back to the app.
  const UPDATE_CHECK_INTERVAL_MS = 60 * 60 * 1000; // hourly background poll
  const MIN_CHECK_GAP_MS = 60 * 1000; // throttle for focus/resume triggers
  let checking = false;
  let lastCheckAt = 0;

  const check = async () => {
    if (checking) return;
    checking = true;
    lastCheckAt = Date.now();
    try {
      await autoUpdater.checkForUpdates();
    } catch {
      // Already logged by the "error" listener above.
    } finally {
      checking = false;
    }
  };

  // Extra checks on window focus / wake-from-sleep, throttled so they never
  // hammer the release server.
  const checkIfStale = () => {
    if (Date.now() - lastCheckAt >= MIN_CHECK_GAP_MS) check();
  };

  check();
  setInterval(check, UPDATE_CHECK_INTERVAL_MS);
  app.on("browser-window-focus", checkIfStale);
  // Timers do not run while the PC sleeps; check as soon as it wakes up.
  powerMonitor.on("resume", checkIfStale);
  powerMonitor.on("unlock-screen", checkIfStale);
};

// ---------------------------------------------------------------------------
// Outbox: requests (new policies + their files) that must reach the server even
// when the connection is slow or down. Runs here, not in a page, because every
// page change destroys the renderer - the retry loop must survive the worker
// moving on to the next policy. Stored under userData so it survives restarts.
// ---------------------------------------------------------------------------
// Only these API origins may be used by queued requests (same list as the CSP:
// the API host plus the local dev server - see config.js).
const OUTBOX_ALLOWED_ORIGINS = new Set(API.allowedOrigins);
const OUTBOX_ALLOWED_PATHS = new Set(["/worker/insurances"]);
const OUTBOX_DEFAULT_ORIGIN = API.apiBase;

let outbox = null;
let outboxReady = null;

// Push the queue state to every open window (the badge on each page).
const BroadcastToWindows = (channel, payload) => {
  for (const w of BrowserWindow.getAllWindows()) {
    if (!w.isDestroyed()) w.webContents.send(channel, payload);
  }
};

const SetupOutbox = () => {
  // The queue contains the session token and the full policy (including
  // attachments), so it is encrypted at rest with the OS keystore (DPAPI on
  // Windows). A machine without an available keystore falls back to plain text
  // rather than losing queued work; the files still live in the per-user
  // userData folder.
  const SealOutbox = (text) => {
    try {
      if (safeStorage.isEncryptionAvailable()) {
        return "enc:v1:" + safeStorage.encryptString(String(text)).toString("base64");
      }
    } catch (err) {
      console.error("[Outbox] Could not encrypt the saved queue:", err);
    }
    return String(text);
  };
  const UnsealOutbox = (text) => {
    const raw = String(text || "");
    if (!raw.startsWith("enc:v1:")) return raw;
    return safeStorage.decryptString(Buffer.from(raw.slice("enc:v1:".length), "base64"));
  };
  outbox = new Outbox({
    dir: path.join(app.getPath("userData"), "outbox"),
    baseUrl: OUTBOX_DEFAULT_ORIGIN,
    // Chromium's network stack: honours the system proxy like the renderer.
    fetch: (url, init) => net.fetch(url, init),
    seal: SealOutbox,
    unseal: UnsealOutbox,
    onChange: (state) => BroadcastToWindows("OutboxState", state),
    onDelivered: (item, result) =>
      BroadcastToWindows("OutboxDelivered", { item, result }),
  });
  outboxReady = outbox.init().catch((err) => {
    console.error("[Outbox] Failed to load the saved queue:", err);
  });

  // Timers do not run while the PC sleeps and the network is often just back
  // after a wake-up: retry right away instead of waiting for the next tick.
  const retryNow = () => outbox && outbox.retryAll(false);
  powerMonitor.on("resume", retryNow);
  powerMonitor.on("unlock-screen", retryNow);
};

// Validate an enqueue request coming from a renderer before it is persisted.
const SanitizeOutboxRequest = (req) => {
  if (!req || typeof req !== "object") throw new Error("Invalid request");
  const origin = String(req.baseUrl || OUTBOX_DEFAULT_ORIGIN).replace(/\/+$/, "");
  if (!OUTBOX_ALLOWED_ORIGINS.has(origin)) {
    throw new Error(`Outbox: origin not allowed (${origin})`);
  }
  if (!OUTBOX_ALLOWED_PATHS.has(req.path)) {
    throw new Error(`Outbox: path not allowed (${req.path})`);
  }
  if (typeof req.body !== "string") throw new Error("Outbox: invalid body");
  let verify = null;
  if (req.verify && typeof req.verify === "object") {
    const vPath = String(req.verify.path || "");
    if (vPath.startsWith("/insurances?")) {
      verify = {
        path: vPath,
        listKey: String(req.verify.listKey || "insurances"),
        match: Object.fromEntries(
          Object.entries(req.verify.match || {}).map(([k, v]) => [
            String(k),
            String(v ?? ""),
          ])
        ),
      };
    }
  }
  return {
    baseUrl: origin,
    path: req.path,
    method: "POST",
    body: req.body,
    token: String(req.token || ""),
    username: String(req.username || ""),
    label: String(req.label || "").slice(0, 200),
    kind: String(req.kind || "").slice(0, 50),
    messageId: req.messageId ? String(req.messageId) : null,
    verify,
  };
};

ipcMain.handle("OutboxSubmit", async (event, req, waitMs) => {
  await outboxReady;
  const wait = Math.min(Math.max(Number(waitMs) || 0, 0), 60000);
  return outbox.submit(SanitizeOutboxRequest(req), wait);
});
ipcMain.handle("OutboxGetState", async () => {
  await outboxReady;
  return outbox.getState();
});
ipcMain.handle("OutboxRetryAll", async (event, includeFailed) => {
  await outboxReady;
  return outbox.retryAll(includeFailed === true);
});
ipcMain.handle("OutboxRetry", async (event, id) => {
  await outboxReady;
  return outbox.retry(id);
});
ipcMain.handle("OutboxDiscard", async (event, id) => {
  await outboxReady;
  return outbox.discard(id);
});
ipcMain.handle("OutboxAcknowledge", async (event, id) => {
  await outboxReady;
  return outbox.acknowledge(id);
});
ipcMain.handle("OutboxUpdateToken", async (event, username, token) => {
  await outboxReady;
  return outbox.updateToken(username, token);
});

// ---------------------------------------------------------------------------
// Network diagnostics + log.
//
// A connection problem in the field leaves no trace today: the only evidence is
// the DevTools console (Ctrl + ~), which a worker cannot read and support cannot
// collect. Every interesting client event is therefore appended to
// userData/logs/network.log, and a failing login can ask for one timed /ping so
// the client knows WHICH stage is slow: DNS, TCP, TLS, or the server's first
// byte. That is what separates "the network blocks/slows us" from "the server is
// down".
// ---------------------------------------------------------------------------
const NET_LOG_MAX_BYTES = 512 * 1024;

const NetLogPath = () =>
  path.join(app.getPath("userData"), "logs", "network.log");

const AppendNetLog = (channel, message) => {
  const line = `${new Date().toISOString()} [${channel || "client"}] ${message}`;
  try {
    const file = NetLogPath();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    try {
      if (fs.statSync(file).size > NET_LOG_MAX_BYTES) {
        fs.renameSync(file, `${file}.1`);
      }
    } catch {
      // No file yet (or the rename was refused): append() will create it.
    }
    fs.appendFileSync(file, line + "\n");
  } catch (err) {
    console.error("[netlog] write failed:", err);
  }
};

ipcMain.on("ClientLog", (event, channel, message) => {
  AppendNetLog(
    String(channel || "client").slice(0, 24),
    String(message || "").slice(0, 2000)
  );
});

// Printing leaves a trail in the same file. "The PDFs / attachments do not print
// on my PC" is a report that can only be answered from the machine itself: the
// main-process console is not something a worker can read or hand over, and it
// is gone as soon as the app closes. One line per attempt and per outcome -
// which printer was used, whether the dialog was the fallback, and the reason
// when nothing came out - is what makes such a report diagnosable.
const LogPrint = (tag, message) =>
  AppendNetLog("print", `${tag || "[Print]"} ${message}`);

// ---------------------------------------------------------------------------
// Client diagnostics queue (renderer/diag.js).
//
// The renderer records every failed request (403 first) and the first success
// after a 403. The queue lives HERE, on disk, so it survives a page change, a
// crash or an app restart - the exact conditions under which an intermittent
// 403 is most likely to be missed. The renderer uploads it to POST /diag/client
// whenever the API is reachable again and then removes the delivered entries.
//
// The file is JSON Lines so a single damaged line can be skipped instead of
// losing the whole queue.
// ---------------------------------------------------------------------------
const DIAG_QUEUE_MAX_ENTRIES = 200;
const DIAG_QUEUE_MAX_BYTES = 4 * 1024 * 1024;

const DiagDir = () => path.join(app.getPath("userData"), "diag");
const DiagQueuePath = () => path.join(DiagDir(), "pending.jsonl");
const DiagClientIdPath = () => path.join(DiagDir(), "client-id.txt");

function EnsureDiagDir() {
  fs.mkdirSync(DiagDir(), { recursive: true });
}

// Stable per-install id. Distinguishes two PCs even when they share a Windows
// user name or a public IP, which is exactly what a 403 investigation needs.
function DiagClientId() {
  try {
    const file = DiagClientIdPath();
    if (fs.existsSync(file)) {
      const existing = String(fs.readFileSync(file, "utf8")).trim();
      if (existing) return existing;
    }
    const id = crypto.randomBytes(12).toString("hex");
    EnsureDiagDir();
    fs.writeFileSync(file, id);
    return id;
  } catch (err) {
    console.error("[diag] client id unavailable:", err);
    return "";
  }
}

function ReadDiagQueue() {
  try {
    const file = DiagQueuePath();
    if (!fs.existsSync(file)) return [];
    const text = fs.readFileSync(file, "utf8");
    const queue = [];
    for (const line of text.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const entry = JSON.parse(line);
        if (entry && typeof entry === "object" && entry.url) queue.push(entry);
      } catch {
        // Skip a damaged line; the rest of the queue is still usable.
      }
    }
    return queue;
  } catch (err) {
    console.error("[diag] queue read failed:", err);
    return [];
  }
}

function TrimDiagQueue(queue) {
  let trimmed = queue.slice(-DIAG_QUEUE_MAX_ENTRIES);
  const encoded = () => trimmed.map((e) => JSON.stringify(e)).join("\n");
  let text = encoded();
  while (text.length > DIAG_QUEUE_MAX_BYTES && trimmed.length > 1) {
    trimmed = trimmed.slice(Math.ceil(trimmed.length / 10));
    text = encoded();
  }
  return { queue: trimmed, text };
}

function WriteDiagQueue(queue) {
  try {
    const { text } = TrimDiagQueue(Array.isArray(queue) ? queue : []);
    EnsureDiagDir();
    fs.writeFileSync(DiagQueuePath(), text ? text + "\n" : "");
    return true;
  } catch (err) {
    console.error("[diag] queue write failed:", err);
    return false;
  }
}

ipcMain.handle("DiagQueueRead", async () => ReadDiagQueue());
ipcMain.handle("DiagQueueSave", async (event, queue) => {
  return WriteDiagQueue(queue);
});
ipcMain.handle("DiagQueueState", async () => {
  let bytes = 0;
  try {
    bytes = fs.statSync(DiagQueuePath()).size;
  } catch {
    bytes = 0;
  }
  return {
    path: DiagQueuePath(),
    clientId: DiagClientId(),
    entries: ReadDiagQueue().length,
    bytes,
  };
});

// ---------------------------------------------------------------------------
// Diagnostics environment.
//
// Everything the renderer cannot see on its own but a 403 investigation needs:
// which proxy Chromium resolved for the API (antivirus web filters show up
// here), the public IP (an IP-range block shows up here), the TLS certificate
// issuer (an HTTPS-scanning antivirus replaces it), hostname/OS user and the
// build's versions. Cached for ten minutes; the public-IP lookup is the only
// slow part.
// ---------------------------------------------------------------------------
const DIAG_ENV_TTL_MS = 10 * 60 * 1000;
let diagEnvCache = null;
let diagEnvAt = 0;

function FetchPublicIp() {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    Promise.resolve()
      .then(() =>
        net.fetch("https://api.ipify.org?format=json", {
          signal: AbortSignal.timeout(8000),
          cache: "no-store",
        })
      )
      .then(async (res) => {
        if (!res.ok) return finish({ error: `HTTP ${res.status}` });
        const text = await res.text();
        let ip = "";
        try {
          const parsed = JSON.parse(text);
          ip = String(parsed && parsed.ip ? parsed.ip : "");
        } catch {
          ip = String(text || "").trim();
        }
        finish(ip ? { ip } : { error: "empty answer" });
      })
      .catch((err) => finish({ error: String((err && err.message) || err) }));
  });
}

// The issuer of the certificate the API host actually presented. If an
// antivirus or a corporate proxy scans HTTPS, this is ITS name instead of the
// hosting provider's - the clearest sign that something intercepts TLS.
function FetchTlsIssuer() {
  return new Promise((resolve) => {
    let url;
    try {
      url = new URL(OUTBOX_DEFAULT_ORIGIN);
    } catch {
      resolve(null);
      return;
    }
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const req = https.request(
      {
        protocol: url.protocol,
        host: url.hostname,
        port: url.port || 443,
        path: "/ping",
        method: "HEAD",
        agent: false,
        // Capture the issuer even when an antivirus replaced the certificate.
        rejectUnauthorized: false,
        timeout: 8000,
      },
      (res) => {
        let cert = null;
        try {
          cert = res.socket ? res.socket.getPeerCertificate() : null;
        } catch {
          cert = null;
        }
        res.destroy();
        finish(
          cert
            ? {
                issuer: cert.issuer || null,
                subject: cert.subject || null,
                validFrom: cert.valid_from || null,
                validTo: cert.valid_to || null,
                fingerprint256: cert.fingerprint256 || null,
              }
            : null
        );
      }
    );
    req.on("timeout", () => {
      req.destroy();
      finish(null);
    });
    req.on("error", () => finish(null));
    req.end();
  });
}

async function CollectDiagContext(force) {
  if (!force && diagEnvCache && Date.now() - diagEnvAt < DIAG_ENV_TTL_MS) {
    return diagEnvCache;
  }

  let proxy = null;
  try {
    proxy = await session.defaultSession.resolveProxy(OUTBOX_DEFAULT_ORIGIN);
  } catch (err) {
    proxy = `unavailable: ${String((err && err.message) || err)}`;
  }

  const publicIp = await FetchPublicIp();
  const tls = await FetchTlsIssuer();

  const networkInterfaces = {};
  try {
    for (const [name, addresses] of Object.entries(os.networkInterfaces())) {
      networkInterfaces[name] = (addresses || [])
        .filter((address) => !address.internal)
        .map((address) => ({
          family: address.family,
          address: address.address,
          mac: address.mac,
        }));
    }
  } catch {
    // Leave it empty.
  }

  let osUser = null;
  try {
    osUser = os.userInfo().username;
  } catch {
    osUser = null;
  }

  let systemLocale = null;
  try {
    systemLocale =
      typeof app.getSystemLocale === "function" ? app.getSystemLocale() : null;
  } catch {
    systemLocale = null;
  }

  diagEnvCache = {
    collectedAt: new Date().toISOString(),
    clientId: DiagClientId(),
    appVersion: APP_VERSION,
    hostname: os.hostname(),
    osUser,
    platform: process.platform,
    osRelease: os.release(),
    arch: process.arch,
    totalMemoryBytes: os.totalmem(),
    cpuCount: (os.cpus() || []).length,
    electron: process.versions.electron || null,
    chrome: process.versions.chrome || null,
    node: process.versions.node || null,
    v8: process.versions.v8 || null,
    locale: app.getLocale(),
    systemLocale,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    proxy: { resolved: proxy, apiOrigin: OUTBOX_DEFAULT_ORIGIN },
    publicIp: publicIp.ip || null,
    publicIpError: publicIp.error || null,
    tls,
    networkInterfaces,
  };
  diagEnvAt = Date.now();
  return diagEnvCache;
}

ipcMain.handle("DiagContext", async (event, force) =>
  CollectDiagContext(force === true)
);

// One GET /ping with every stage timed. /ping needs no auth and never touches
// the database, so this is safe to run while a login is failing.
const DIAGNOSE_TIMEOUT_MS = 20000;

const DiagnoseServer = () =>
  new Promise((resolve) => {
    let url;
    try {
      url = new URL(OUTBOX_DEFAULT_ORIGIN);
    } catch (err) {
      resolve({
        ok: false,
        stage: "url",
        error: String((err && err.message) || err),
      });
      return;
    }

    const startedAt = process.hrtime.bigint();
    const since = () => Number(process.hrtime.bigint() - startedAt) / 1e6;
    const summary = {
      ok: false,
      host: url.host,
      timeoutMs: DIAGNOSE_TIMEOUT_MS,
    };
    let dnsMs = null;
    let connectMs = null;
    let tlsMs = null;
    let settled = false;

    const finish = (extra) => {
      if (settled) return;
      settled = true;
      Object.assign(summary, { dnsMs, connectMs, tlsMs, totalMs: since() }, extra);
      AppendNetLog("diagnose", JSON.stringify(summary));
      resolve(summary);
    };

    const req = https.request({
      protocol: url.protocol,
      host: url.hostname,
      port: url.port || 443,
      path: "/ping",
      method: "GET",
      agent: false,
      headers: {
        "User-Agent": `Insurance/${APP_VERSION}`,
        Accept: "application/json",
      },
      // Time the resolver separately: a filtered or hijacked DNS answer is the
      // difference between "this network blocks us" and "the app is slow".
      lookup: (hostname, options, callback) => {
        dnsLookup.lookup(hostname, options, (err, address, family) => {
          if (!err) {
            dnsMs = since();
          } else {
            finish({
              stage: "dns",
              error: String((err && (err.code || err.message)) || "lookup failed"),
            });
          }
          callback(err, address, family);
        });
      },
    });

    req.setTimeout(DIAGNOSE_TIMEOUT_MS, () => {
      const err = new Error("timeout");
      err.code = "ETIMEDOUT";
      req.destroy(err);
    });

    req.on("socket", (socket) => {
      socket.once("connect", () => {
        connectMs = since();
      });
      socket.once("secureConnect", () => {
        tlsMs = since();
      });
    });

    req.on("response", (res) => {
      const ttfbMs = since();
      res.resume();
      res.on("end", () =>
        finish({
          ok: true,
          status: res.statusCode,
          ttfbMs,
          server: res.headers.server || null,
        })
      );
      res.on("error", () =>
        finish({
          ok: false,
          stage: "body",
          status: res.statusCode,
          ttfbMs,
          error: "response stream failed",
        })
      );
    });

    req.on("error", (err) => {
      const code = String((err && err.code) || "");
      const stage =
        code === "ETIMEDOUT" || code === "ESOCKETTIMEDOUT"
          ? "timeout"
          : connectMs == null
            ? "connect"
            : tlsMs == null
              ? "tls"
              : "response";
      finish({
        stage,
        error: `${code || (err && err.name) || "error"}${
          err && err.message ? `: ${err.message}` : ""
        }`,
      });
    });

    req.end();
  });

ipcMain.handle("ServerDiagnose", () => DiagnoseServer());

// ---------------------------------------------------------------------------
// WebSocket handshake probe (runs in the main process: no CORS, no browser
// redirect-hiding).
//
// When `new WebSocket()` in the renderer fails, Chromium only reports
// "Unexpected response code: 307" and hides the Location header. This raw
// handshake captures the real status + Location + `server` header so the app
// can (a) tell the worker whether the redirect came from Hostinger's CDN
// (`server: hcdn`) or from a client-side proxy/antivirus, and (b) follow a
// stable redirect target that the browser WebSocket API refuses to follow.
// ---------------------------------------------------------------------------
const WS_PROBE_HOST = new URL(OUTBOX_DEFAULT_ORIGIN).host;
const WS_PROBE_PATH = "/ws";

function probeWsHandshake() {
  return new Promise((resolve) => {
    const req = https.request({
      host: WS_PROBE_HOST,
      port: 443,
      method: "GET",
      path: WS_PROBE_PATH,
      agent: false,
      headers: {
        Connection: "Upgrade",
        Upgrade: "websocket",
        "Sec-WebSocket-Version": "13",
        "Sec-WebSocket-Key": crypto.randomBytes(16).toString("base64"),
      },
    });

    let done = false;
    const finish = (summary) => {
      if (done) return;
      done = true;
      try {
        req.destroy();
      } catch {
        /* ignore */
      }
      resolve(summary);
    };

    // Non-101 response (3xx redirects, 4xx, 5xx, ...).
    req.on("response", (res) => {
      const summary = {
        status: res.statusCode,
        location: res.headers.location || null,
        server: res.headers.server || null,
        requestId: res.headers["x-hcdn-request-id"] || null,
      };
      res.destroy();
      finish(summary);
    });

    // 101 Switching Protocols: Node emits "upgrade" instead of "response".
    req.on("upgrade", (res, socket) => {
      const summary = {
        status: res.statusCode,
        location: res.headers.location || null,
        server: res.headers.server || null,
        requestId: res.headers["x-hcdn-request-id"] || null,
        ok: res.statusCode === 101,
      };
      try {
        socket.destroy();
      } catch {
        /* ignore */
      }
      finish(summary);
    });

    req.setTimeout(6000, () => finish({ status: "timeout" }));
    req.on("error", (err) => finish({ status: "error", error: err.message }));
    req.end();
  });
}

ipcMain.handle("WsHandshakeProbe", () => probeWsHandshake());

// ---------------------------------------------------------------------------
// Desktop PDF watcher
// ---------------------------------------------------------------------------
// While a worker processes a policy, an external tool downloads the policy
// PDFs to the user's Desktop. The renderer starts this watcher when the email
// card or the walk-in insurance button is clicked; we then poll the Desktop
// every second for PDFs downloaded after that moment and queue paper copies in
// the background (see the print queue below).
//
// Only files that belong to THIS form are touched. Anything already sitting on
// the Desktop when the watch starts is left alone, however old it is, and
// nothing that predates the click is ever printed, uploaded or deleted. Two
// signals decide that together:
//   - a snapshot of the Desktop's PDFs taken when the watch starts: a file that
//     is not in it appeared after the form was opened, so it is ours;
//   - the file's creation time, for the one case the snapshot cannot see: a PDF
//     downloaded in the gap between the click and the form finishing loading
//     (it is in the snapshot, but created after the click).
// The timestamp alone is not enough: a downloader may keep the server's
// (older) timestamp, and a filesystem without a usable creation time reports
// the modification time instead — either would make a fresh PDF look old and
// leave it on the Desktop forever.
//
// Email / request mode: both PDFs are pushed to the form at once and deleted
// from the Desktop; the policy PDF ("BG_02_ FI<policy>.pdf") is uploaded but
// never auto-printed - a broker policy only ever prints invoices (the payment
// slip), never the policy itself (see desktopPdfShouldPrint in
// ./desktopPdfWatch.js). The watcher stops once it has collected both files.
//
// Walk-in mode: both PDFs get a paper copy - the policy first, the invoice
// after it, whichever of the two was downloaded first (QueueWalkInPrint holds
// an invoice until the policy is in the print queue, for at most
// WalkInPolicyWaitMs) - and each Desktop file is deleted only after its print
// has settled - printed, cancelled or failed - so a file this watch took over
// is never left behind.
let DesktopPdfWatch = null; // { mode, sinceMs, timer, existing, emitted, sizes, foundPolicy, foundOther, foundCount, printedCount, pendingPrints, policyWaitTimer, fields }

function DesktopPdfDirectory() {
  try {
    return app.getPath("desktop");
  } catch (err) {
    console.error("[DesktopPdfWatch] Could not resolve the Desktop path:", err);
    return null;
  }
}

// Every PDF already on the Desktop when a watch starts, with the size and
// creation time it had at that moment. A file that is not in here was written
// after the watch started, so it can only belong to the form being opened.
// Which of these files may then be handled is decided by
// desktopPdfBelongsToForm (./desktopPdfWatch.js).
function DesktopPdfSnapshot(dir) {
  const snapshot = new Map();
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    console.error("[DesktopPdfWatch] Failed to list the Desktop:", err);
    return snapshot;
  }
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    if (path.extname(entry.name).toLowerCase() !== ".pdf") continue;
    const filePath = path.join(dir, entry.name);
    try {
      snapshot.set(filePath, desktopPdfIdentity(fs.statSync(filePath)));
    } catch (err) {
      // Vanished or unreadable: leave it out. When it does turn up it is treated
      // like any other new file.
    }
  }
  return snapshot;
}

// True when this PDF may have been downloaded for the form that opened the
// watch, so it may be uploaded, printed and deleted. The rules - and why the
// snapshot and the click time are both needed - live in ./desktopPdfWatch.js.

// Windows keeps a freshly downloaded PDF locked for a moment (the downloader,
// antivirus or a viewer may still hold it open), so a single unlink can fail
// with EBUSY/EPERM and the file would stay on the Desktop. Retry with a growing
// delay, and treat an already-missing file as deleted.
const DesktopPdfDeleteAttempts = 8;
const DesktopPdfDeleteRetryMs = 250;

async function DeleteDesktopPdfFile(filePath, logTag = "[DesktopPdfWatch]") {
  for (let attempt = 1; attempt <= DesktopPdfDeleteAttempts; attempt += 1) {
    try {
      await fs.promises.unlink(filePath);
      return true;
    } catch (err) {
      if (err.code === "ENOENT") return true;
      const locked =
        err.code === "EBUSY" || err.code === "EPERM" || err.code === "EACCES";
      if (!locked || attempt === DesktopPdfDeleteAttempts) {
        console.error(`${logTag} Failed to delete "${filePath}":`, err);
        return false;
      }
      await printDelay(DesktopPdfDeleteRetryMs * attempt);
    }
  }
  return false;
}

// Where a PDF goes when its paper copy did NOT come out. Deleting the source in
// every outcome (printed, cancelled or failed) leaves the worker nothing to print
// a second time from, so the only way back to a copy was to download the policy
// again - which is exactly what slows the work down. The file is moved, not left
// on the Desktop, so the Desktop still stays clean.
const DesktopPdfKeepDirName = "Insurance (not printed)";

async function KeepUnprintedPdf(filePath) {
  const base = path.basename(filePath);
  const dir = path.join(
    DesktopPdfDirectory() || path.dirname(filePath),
    DesktopPdfKeepDirName
  );
  try {
    await fs.promises.mkdir(dir, { recursive: true });
    // The same name may already be kept from an earlier attempt: keep both.
    let file = path.join(dir, base);
    if (fs.existsSync(file)) {
      const ext = path.extname(base);
      file = path.join(dir, `${path.basename(base, ext)}-${Date.now()}${ext}`);
    }
    await fs.promises.rename(filePath, file);
    console.log(`[DesktopPdfWatch] Kept "${base}" (not printed) at ${file}.`);
    LogPrint("[DesktopPdfWatch]", `Kept "${base}" (not printed) at ${file}.`);
    return file;
  } catch (err) {
    // A locked file (a viewer still holds it) or a refused move: leaving it on
    // the Desktop is better than losing it, so say where it is instead.
    console.error(`[DesktopPdfWatch] Could not keep "${filePath}":`, err);
    LogPrint(
      "[DesktopPdfWatch]",
      `Could not keep "${base}": ${(err && err.message) || err}`
    );
    return "";
  }
}

function StopDesktopPdfWatch() {
  const watch = DesktopPdfWatch;
  // `stopping` also keeps the final pass below from re-entering this function
  // (a scan that finds both PDFs calls it as usual).
  if (!watch || watch.stopping) return;
  watch.stopping = true;
  if (watch.timer) clearInterval(watch.timer);
  watch.timer = null;
  if (watch.policyWaitTimer) {
    clearTimeout(watch.policyWaitTimer);
    watch.policyWaitTimer = null;
  }

  // A walk-in's paper copies are the whole point of its flow: both PDFs were
  // downloaded while the portal was still open, so they are already on the
  // Desktop when the form starts its watch - and the worker may save before the
  // next one-second poll. One last pass queues whatever the last poll did not
  // see. For a walk-in it only reads stats and queues prints (no `await`), so
  // the files are picked up before the watch is dropped: do not add an await
  // before QueueWalkInPrint in that branch.
  if (watch.mode === "walkin") {
    LogPrint("[DesktopPdfWatch]", "Final scan before the watch stops.");
    try {
      // The walk-in part of the pass is synchronous (stats + queueing), so it
      // finishes before the watch is dropped below; the promise only carries
      // the rest of the async function, whose failures are logged here.
      const pass = ScanDesktopPdfsOnce({ final: true });
      if (pass && typeof pass.catch === "function") {
        pass.catch((err) => {
          console.error("[DesktopPdfWatch] Final scan failed:", err);
          LogPrint(
            "[DesktopPdfWatch]",
            `Final scan failed: ${(err && err.message) || err}`
          );
        });
      }
    } catch (err) {
      console.error("[DesktopPdfWatch] Final scan failed:", err);
      LogPrint(
        "[DesktopPdfWatch]",
        `Final scan failed: ${(err && err.message) || err}`
      );
    }
  }

  // The final pass may have started the invoice's wait timer: there is no next
  // poll to release it, so its job is handed over below.
  if (watch.policyWaitTimer) {
    clearTimeout(watch.policyWaitTimer);
    watch.policyWaitTimer = null;
  }

  // Walk-in invoices still held for the policy must not be dropped when the
  // watch ends (the worker may save and close the form seconds after the
  // downloads): hand them to the print queue now. There is no watch left to
  // count them, so the queue just prints and deletes them.
  const held = watch.pendingPrints;
  DesktopPdfWatch = null;
  LogPrint("[DesktopPdfWatch]", `Stopped (${watch.mode} mode).`);
  if (held && held.length) EnqueueWalkInPrints(held, null);
}

// Give up loading a document for printing after this long (did-finish-load
// never firing otherwise wedges the print request).
const PrintLoadTimeoutMs = 20000;
// Settle time used when the document cannot tell us it is ready (non-PDF files,
// or if the internal readiness event below is unavailable). Printing too early
// can produce blank pages.
const PrintRenderDelayMs = 500;
// Give up waiting for webContents.print() to finish after this long. On some
// Electron versions printing a loaded PDF never fires the print callback, which
// would otherwise leave the print promise (and the queue) hanging and the
// "Print" window open forever. Generous because it only applies when the
// fallback dialog is shown (a silent print uses PrintSilentHandoffMs); the
// timer only fires when nothing settles the print in time.
const PrintResultTimeoutMs = 5 * 60 * 1000;

// ---------------------------------------------------------------------------
// Silent printing
// ---------------------------------------------------------------------------
// Every paper copy is printed without the native print dialog. The workers use
// one printer with its own settings and never pick copies, a tray or a page
// size; a copy that did not come out is simply printed again with the Print
// button (which now prints silently too). webContents.print() prints straight
// to that printer when it is given `silent: true`; the dialog is opened only
// when the app cannot print silently (see PrintOptionsFor below), so a job can
// never disappear without a trace.
//
// Electron 34 does not always report the result of a silently printed PDF
// (electron/electron#47272: the paper comes out, the callback never runs), so
// a silent job that reports nothing is treated as sent after a short hand-off
// instead of waiting the interactive timeout - otherwise the print window
// would stay on screen for five minutes after every policy.
const PrintSilent = true;
const PrintSilentHandoffMs = 10 * 1000;

// The options for one print. An empty object means "show the native dialog",
// which is the fallback when the system has no printer the app can use.
async function PrintOptionsFor(webContents, logTag) {
  if (!PrintSilent) return {};
  if (typeof webContents.getPrintersAsync !== "function") return {};

  let printers = [];
  try {
    const listed = await webContents.getPrintersAsync();
    printers = Array.isArray(listed) ? listed : [];
  } catch (err) {
    console.error(`${logTag} Could not list the printers; showing the print dialog.`, err);
    LogPrint(logTag, `Could not list the printers (${(err && err.message) || err}); showing the dialog.`);
    return {};
  }

  const defaultPrinter = printers.find((printer) => printer.isDefault);
  // Without a default printer Windows has no opinion, so only a single printer
  // is unambiguous; with several, let the worker pick one in the dialog.
  const target = defaultPrinter || (printers.length === 1 ? printers[0] : null);
  if (!target) {
    console.warn(`${logTag} No default printer; showing the print dialog.`);
    LogPrint(
      logTag,
      `No default printer among ${printers.length} printer(s) ` +
        `(${printers.map((p) => p.displayName || p.name).join(", ") || "none"}); ` +
        `showing the dialog.`
    );
    return {};
  }

  // "Microsoft Print to PDF", "Microsoft XPS Document Writer", OneNote and fax
  // devices ask for a file name or a phone number, which a silent job cannot
  // supply: its document would be dropped. Fall back to the dialog for those.
  if (/pdf|xps|onenote|fax/i.test(`${target.name} ${target.displayName}`)) {
    console.warn(
      `${logTag} The default printer "${target.displayName}" needs the print dialog; ` +
        `showing it.`
    );
    LogPrint(
      logTag,
      `The default printer "${target.displayName}" needs the dialog; showing it.`
    );
    return {};
  }

  console.log(`${logTag} Printing silently to "${target.displayName}".`);
  LogPrint(logTag, `Printing silently to "${target.displayName}".`);
  // deviceName is the OS name ("Brother_QL_820NWB"), not the printable one
  // ("Brother QL-820NWB"); it is what Chromium matches the driver against.
  const deviceName = target.name || target.displayName;
  if (!deviceName) {
    console.warn(`${logTag} The printer has no usable name; showing the print dialog.`);
    return {};
  }
  return { silent: true, deviceName };
}

// How one print ended, in words, for the log: "sent to the printer" - or "sent
// to the printer (no result reported)", because Electron 34 does not always call
// back for a silently printed PDF - "cancelled", or "failed: <reason>".
function PrintOutcomeText(result) {
  if (!result) return "failed: no result";
  if (result.ok) {
    return result.unconfirmed
      ? "sent to the printer (no result reported)"
      : "sent to the printer";
  }
  if (result.cancelled) return "cancelled";
  return `failed: ${result.error || "unknown error"}`;
}

// The fallback dialog has to be SEEN. The print window is created unactivated and
// out of the taskbar (a silent print must never steal the focus or a taskbar
// slot), so when the native dialog is the only way to print it has to be brought
// to the front explicitly - otherwise it opens behind the main window, the worker
// sees nothing happen, and the job is dismissed (or times out) as "not printed".
function BringPrintWindowToFront(printWin, logTag, filename) {
  LogPrint(logTag, `Showing the print dialog for "${filename}".`);
  try {
    printWin.setAlwaysOnTop(true);
    printWin.show();
    printWin.focus();
    printWin.webContents.focus();
    printWin.moveTop();
  } catch (err) {
    console.error(`${logTag} Could not bring the print window to the front.`, err);
  }
}

// ---------------------------------------------------------------------------
// Blank-page ("white paper") protection
// ---------------------------------------------------------------------------
// Chromium's PDF viewer keeps loading its content AFTER did-finish-load: the
// page reports "loaded" while the viewer is still fetching/rendering the
// document, and printing in that window prints blank pages. That is the root
// cause of the Electron printing white-pages bug (electron/electron#30947,
// upstream-fixed for Electron 32+ in #43309, but the race is still there).
//
// Measured on Electron 34 with a small PDF:
//   - did-finish-load fires at ~290 ms,
//   - "-pdf-ready-to-print" fires at ~810 ms (0.5-2 s later for bigger PDFs),
//   - a snapshot taken at did-finish-load is exactly the size of a blank page.
// The old fixed 500 ms delay therefore sat right on the edge and often printed
// before the viewer was ready.
//
// The viewer's internal "-pdf-ready-to-print" event is the reliable signal; the
// snapshot check below guarantees that a blank page is never sent to the
// printer even if that event is missed or removed by a future Electron.

// Let the first frame paint after the document reports it is ready.
const PrintSettleAfterReadyMs = 150;
// How long to wait for Chromium to report that a loaded PDF is printable.
const PrintPdfReadyTimeoutMs = 10000;
// How long to wait for the printable image to finish loading.
const PrintImageDecodeTimeoutMs = 15000;
// How often the image readiness poll runs while it is still loading.
const PrintImagePollIntervalMs = 100;
// A blank printed page snapshots to ~0.73-0.8 KB (measured on Electron 34), so
// anything below 1 KB means Chromium rendered no text, image or shape at all.
// Real policies (text, scans) snapshot to tens of KB or more, so they are never
// affected.
const PrintBlankSnapshotBytes = 1000;
// Snapshot retries while the document is still blank (the viewer may still be
// rendering) and the per-attempt backoff.
const PrintSnapshotAttempts = 5;
const PrintSnapshotRetryMs = 500;
// One snapshot can take a while for a big scanned policy; don't wait forever.
const PrintSnapshotTimeoutMs = 20000;
const printDelay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Reject if `promise` does not settle within `ms` (used to bound the snapshot
// calls, which have no timeout of their own).
function WithPrintTimeout(promise, ms, message) {
  let timer = null;
  const timeout = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

// Watches Chromium's internal "-pdf-ready-to-print" event, which fires when the
// PDF viewer has loaded its content and is ready to print. The event exists in
// the Electron versions this app ships on but is undocumented, so listening is
// best-effort and every wait has a timeout.
function PdfReadyWatcher(webContents) {
  let ready = false;
  const waiters = new Set();

  const onReady = () => {
    ready = true;
    for (const resolve of waiters) resolve(true);
    waiters.clear();
  };

  try {
    webContents.on("-pdf-ready-to-print", onReady);
  } catch (err) {
    console.error("[Print] Could not listen for -pdf-ready-to-print:", err);
  }

  return {
    // Resolves true when the viewer becomes ready, false on timeout.
    wait(timeoutMs) {
      if (ready) return Promise.resolve(true);
      return new Promise((resolve) => {
        const done = () => {
          clearTimeout(timer);
          waiters.delete(done);
          resolve(true);
        };
        const timer = setTimeout(() => {
          waiters.delete(done);
          resolve(false);
        }, timeoutMs);
        waiters.add(done);
      });
    },
    dispose() {
      try {
        webContents.removeListener("-pdf-ready-to-print", onReady);
      } catch {
        // The window is already gone.
      }
    },
  };
}

// Snapshot the document in memory (printToPDF opens no dialog) and check that it
// actually contains something. Returns "ready" when content is present, "blank"
// when every snapshot was an empty page, and "unknown" when snapshotting itself
// failed — in that case the caller prints anyway, exactly as before.
async function CheckPrintableContent(webContents, logTag, filename) {
  let snapshots = 0;

  for (let attempt = 1; attempt <= PrintSnapshotAttempts; attempt += 1) {
    try {
      const pdf = await WithPrintTimeout(
        webContents.printToPDF({}),
        PrintSnapshotTimeoutMs,
        "printToPDF timed out."
      );
      snapshots += 1;
      const bytes = pdf ? pdf.length : 0;
      if (bytes >= PrintBlankSnapshotBytes) return { state: "ready", bytes };
      console.warn(
        `${logTag} "${filename}" still renders as a blank page ` +
          `(${bytes} bytes, attempt ${attempt}/${PrintSnapshotAttempts}); ` +
          `waiting for the document to finish rendering.`
      );
    } catch (err) {
      console.error(
        `${logTag} Blank-page check failed for "${filename}" ` +
          `(attempt ${attempt}/${PrintSnapshotAttempts}).`,
        err
      );
    }
    if (attempt < PrintSnapshotAttempts) {
      await printDelay(PrintSnapshotRetryMs * attempt);
    }
  }

  return { state: snapshots > 0 ? "blank" : "unknown", bytes: 0 };
}

// Resolve once the <img> in the print page has finished loading. Large scans
// used to print white when print() ran before the image was ready.
//
// Polls <img>.complete from the main process instead of awaiting img.decode():
// awaiting a Promise returned by executeJavaScript is subject to renderer task
// throttling and can stall for seconds (or forever) if the window is background.
// Returns "ok", "error" (unrenderable image), "missing" or "timeout".
async function WaitForImageDecode(webContents) {
  const deadline = Date.now() + PrintImageDecodeTimeoutMs;
  let lastError = null;

  do {
    try {
      const state = await webContents.executeJavaScript(
        `(() => {
          const img = document.images && document.images[0];
          if (!img) return "missing";
          if (!img.complete) return "loading";
          return img.naturalWidth > 0 && img.naturalHeight > 0 ? "ok" : "error";
        })()`,
        true
      );
      if (state !== "loading") return state;
    } catch (err) {
      lastError = err;
    }
    await printDelay(PrintImagePollIntervalMs);
  } while (Date.now() < deadline);

  console.error(
    "[PrintImage] Timed out waiting for the image to load.",
    lastError || "(still loading)"
  );
  return "timeout";
}

let DesktopPdfScanning = false;

// Read the fields out of a downloaded PDF and push whatever is new to the form.
// Each PDF only carries some of them (the policy number and the blank number
// are split between the two, while the car number may be printed on either), so
// the values are collected on the watcher and each field is sent once - a later
// file never overwrites a value already found. Anything that goes wrong here is
// logged and ignored: the upload and the print must never depend on the form
// being fillable.
//
// A value is only accepted when it has the form's own shape: the policy number
// 8 digits, the blank number 6. Reading the two by shape (instead of trusting
// which file arrived first) is what keeps them out of each other's fields - a
// sticker/slip downloaded under the policy's name carries a blank, never a
// policy number. Every file leaves one persisted log line with what was read and
// what was kept or rejected, so a report of "the numbers are wrong" can be
// answered from the log alone.
function SendDesktopPdfFields(watch, filename, bytes) {
  if (!watch || !bytes) return;
  if (!watch.fields) watch.fields = {};
  let fields;
  try {
    fields = pdfFields(bytes, filename);
  } catch (err) {
    console.warn(`[DesktopPdfWatch] Could not read the fields of "${filename}":`, err);
    return;
  }
  if (!fields) return;

  const found = {};
  const rejected = [];
  for (const key of ["policyNumber", "carNumber", "blancNumber"]) {
    const value = fields[key];
    if (!value) continue;
    const fits =
      key === "policyNumber"
        ? policyNumberLooksRight(value)
        : key === "blancNumber"
        ? blankNumberLooksRight(value)
        : true;
    if (!fits) {
      rejected.push(`${key}=${value} (does not fit the field)`);
      continue;
    }
    if (watch.fields[key]) continue;
    // The same number can never be both: one of them would be wrong.
    const otherKey = key === "policyNumber" ? "blancNumber" : key === "blancNumber" ? "policyNumber" : "";
    if (otherKey && watch.fields[otherKey] === value) {
      rejected.push(`${key}=${value} (already the other number)`);
      continue;
    }
    watch.fields[key] = value;
    found[key] = value;
  }

  const NUMBER_KEYS = ["policyNumber", "carNumber", "blancNumber"];
  const describe = (source) =>
    NUMBER_KEYS.filter(
      (key) => source[key] !== null && source[key] !== undefined && source[key] !== ""
    )
      .map((key) => `${key}=${source[key]}`)
      .join(", ");
  const conflict = fields.policyNumberConflict || null;
  LogPrint(
    "[DesktopPdfWatch]",
    `"${filename}" -> ${describe(fields) || "no numbers"}` +
      (Object.keys(found).length ? `; kept ${describe(found)}` : "") +
      (conflict
        ? `; file name says policyNumber=${conflict.file} but the document prints ${conflict.printed} (the file name's number is kept)`
        : "") +
      (rejected.length ? `; rejected ${rejected.join(", ")}` : "")
  );
  // A value that was read out of a PDF but does not fit its field is a number
  // problem the worker should see (the visit's error box / the form's list),
  // never a silent drop: a number in the wrong shape usually comes from a mis-read
  // PDF or a value from another document.
  if (rejected.length && bulins) {
    bulins.noteError(
      "number",
      `The PDF "${filename}" carried a number that does not fit its field.`,
      rejected.join(", ")
    );
  }
  // The file name is the default policy number; the document confirms it. When
  // the two disagree the file name's number is kept (it is what the office works
  // with) but the worker is told, because the printed policy then carries a
  // different number than the one being saved.
  if (conflict && bulins) {
    bulins.noteError(
      "policy-number-mismatch",
      `The policy PDF "${filename}" does not match its own number: the file name ` +
        `says ${conflict.file}, the document prints ${conflict.printed}. ` +
        `The file name's number (${conflict.file}) was kept - check the policy on the Bulins site.`,
      `file=${conflict.file} · printed=${conflict.printed}`
    );
  }
  if (!Object.keys(found).length) return;

  console.log(`[DesktopPdfWatch] "${filename}" -> ${describe(found)}`);
  // A flow watch has no form listening yet; StartDesktopPdfWatch sends these
  // buffered values when the form attaches.
  if (watch.attached === false) return;
  if (win && !win.isDestroyed()) {
    win.webContents.send("DesktopPdfFields", found);
  }
}

// Single-flight guard: only one scan runs at a time. Printing is handled by the
// background queue (see below), so the scan itself never blocks on a dialog.
async function ScanDesktopPdfs() {
  if (!DesktopPdfWatch || DesktopPdfScanning) return;
  DesktopPdfScanning = true;
  try {
    await ScanDesktopPdfsOnce();
  } finally {
    DesktopPdfScanning = false;
  }
}

async function ScanDesktopPdfsOnce({ final = false } = {}) {
  const dir = DesktopPdfDirectory();
  if (!dir) return;

  const watch = DesktopPdfWatch;
  if (!watch) return;
  const isWalkIn = watch.mode === "walkin";

  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    console.error("[DesktopPdfWatch] Failed to list the Desktop:", err);
    return;
  }

  for (const entry of entries) {
    if (!entry.isFile()) continue;
    if (path.extname(entry.name).toLowerCase() !== ".pdf") continue;

    const filePath = path.join(dir, entry.name);

    // The policy PDF ("BG_02_ FI<policy>.pdf") is auto-attached like every
    // other PDF. A broker policy (email card, broker request) never prints it -
    // there only the invoice (the payment slip) gets a paper copy, see
    // desktopPdfShouldPrint in ./desktopPdfWatch.js - while a walk-in gets both
    // paper copies, policy first (see QueueWalkInPrint). `/^BG_02_\s*FI/i`
    // lives in pdfFields.js as policyPdfName so this and the field reader
    // cannot drift.
    const isPolicyPdf = policyPdfName(entry.name);

    let stat;
    try {
      stat = fs.statSync(filePath);
    } catch (err) {
      continue; // transient (still being written) — retry next poll
    }
    const identity = desktopPdfIdentity(stat);

    // Already handled in this watch - unless the file at that name has been
    // written again since (same name, new download), which must be handled too
    // or it would stay on the Desktop forever.
    if (desktopPdfAlreadyHandled(watch.emitted.get(filePath), identity)) {
      continue;
    }

    // Only PDFs downloaded for this form are touched. Files that were already
    // on the Desktop before it was opened - including leftovers from an earlier
    // walk-in - are left exactly where they are. A policy PDF ignored here is
    // what used to make "nothing printed" impossible to diagnose, so it leaves
    // one line in the print log (once per file and watch).
    if (!desktopPdfBelongsToForm(watch, filePath, identity)) {
      if (isPolicyPdf) {
        if (!watch.ignored) watch.ignored = new Set();
        if (!watch.ignored.has(filePath)) {
          watch.ignored.add(filePath);
          LogPrint(
            "[DesktopPdfWatch]",
            `Ignoring "${entry.name}" (created before this flow).`
          );
        }
      }
      continue;
    }

    // A download may still be in progress (its size keeps growing). Accept the
    // file only once its size has held steady across one poll cycle. The final
    // pass (see StopDesktopPdfWatch) is the last chance to take it: the worker
    // has already saved, so the file is taken as it is.
    if (!final && watch.sizes.get(filePath) !== stat.size) {
      watch.sizes.set(filePath, stat.size);
      continue;
    }
    watch.sizes.delete(filePath);

    let bytes;
    try {
      bytes = fs.readFileSync(filePath);
    } catch (err) {
      console.error(`[DesktopPdfWatch] Failed to read "${entry.name}":`, err);
      continue;
    }
    const base64 = bytes.toString("base64");

    watch.emitted.set(filePath, identity);
    watch.foundCount += 1;
    if (isPolicyPdf) {
      watch.foundPolicy = true;
    } else {
      watch.foundOther = true;
    }

    // A flow watch (the portal's saved page) reports the file to the controller:
    // that is the watcher's half of "both PDFs are downloaded" and it enables
    // the "Mark as completed" button even when Chromium's download manager
    // reported nothing.
    if (watch.flow === true && bulins) {
      try {
        bulins.noteDesktopFile(entry.name, isPolicyPdf);
      } catch (err) {
        console.error("[DesktopPdfWatch] Could not report the file:", err);
      }
    }

    // Pre-fill the add-insurance form from the PDF that just arrived, in both
    // modes (an email policy and a walk-in carry the same two PDFs). The policy
    // number is the file name's, confirmed by the number printed inside the
    // document (a mismatch keeps the file name's and warns - see pdfFields.js),
    // the car number comes from whichever PDF prints it (three times) and the
    // blank number from the other PDF's text.
    SendDesktopPdfFields(watch, entry.name, bytes);

    if (isWalkIn) {
      // Walk-ins are print-only: nothing is attached to the form. Every PDF
      // downloaded for the visit gets a paper copy - the policy first, the
      // invoice after it, however the two arrived (QueueWalkInPrint) - and the
      // Desktop file is kept until that print has settled (see the print queue
      // below), so the source is still there if the print fails. A copy that did
      // come out deletes its file; one that did not is moved into the "not
      // printed" folder, so nothing is left on the Desktop either way.
      QueueWalkInPrint(watch, {
        base64,
        filename: entry.name,
        filePath,
        isPolicy: isPolicyPdf,
      });

      // Both downloads are in hand: stop polling so unrelated PDFs saved to
      // the Desktop are not picked up. The watcher stays alive (without a
      // timer) until both print jobs settle, which is when it is stopped. The
      // final pass keeps going, so nothing that landed late is left behind.
      if (!final && watch.foundCount >= 2) {
        if (watch.timer) clearInterval(watch.timer);
        watch.timer = null;
        break;
      }
      continue;
    }

    // Broker policies - an email policy and a broker request - get both PDFs
    // attached to the form and only the invoice printed. They share this path
    // today, but each is its own mode (email / request) so a future request-only
    // rule has an obvious place to live.
    if (win && !win.isDestroyed()) {
      win.webContents.send("DesktopPdfFound", {
        filename: entry.name,
        mimeType: "application/pdf",
        size: stat.size,
        base64,
      });
    }

    // Only the invoice is auto-printed: the policy PDF is attached and
    // uploaded, never sent to the printer.
    if (desktopPdfShouldPrint(entry.name)) {
      enqueueDesktopPrint(base64, entry.name, {
        filePath,
        deleteAfterPrint: true,
      });
    } else {
      // A PDF that was just downloaded is often still locked for a moment, so the
      // delete retries instead of leaving the file on the Desktop.
      await DeleteDesktopPdfFile(filePath);
    }

    if (watch.foundPolicy && watch.foundOther) {
      StopDesktopPdfWatch();
      break;
    }
  }
}

// ---------------------------------------------------------------------------
// Walk-in print order
// ---------------------------------------------------------------------------
// A walk-in gets two paper copies: the policy ("BG_02_ FI<policy>.pdf") and the
// invoice (the payment slip, named after the upload id). The policy must always
// be the first sheet printed, but the tool downloads the two files in no
// guaranteed order and the queue starts a job as soon as it is handed one - so
// an invoice that arrives first is held here until the policy PDF is queued (or
// WalkInPolicyWaitMs passes), and only then handed to the queue after it.
//
// Holding an invoice cannot lose it: its Desktop file is left untouched until
// the job is queued, and a watch that ends while an invoice is still held (the
// worker saved and closed the form) flushes it from StopDesktopPdfWatch.
const WalkInPolicyWaitMs = 15 * 1000;

// Queue one PDF downloaded for a walk-in, policy first. `job` is
// { base64, filename, filePath, isPolicy }.
function QueueWalkInPrint(watch, job) {
  if (!watch || !job || !job.base64) return;

  // The policy goes straight into the queue: it is first by definition. An
  // invoice that has been waiting for it may follow now.
  if (job.isPolicy) {
    enqueueDesktopPrint(job.base64, job.filename, {
      filePath: job.filePath,
      deleteAfterPrint: true,
      onSettled: () => CountWalkInPrint(watch),
    });
    FlushWalkInPrints(watch);
    return;
  }

  watch.pendingPrints.push(job);

  // The policy is already in hand (queued, printing or printed): the invoice
  // can be queued after it.
  if (watch.foundPolicy) {
    FlushWalkInPrints(watch);
    return;
  }

  // The policy may still be downloading: give it until WalkInPolicyWaitMs
  // before printing the invoice on its own, so a missing policy can only delay
  // the copy, never lose it.
  if (watch.policyWaitTimer) return;
  watch.policyWaitTimer = setTimeout(() => {
    watch.policyWaitTimer = null;
    if (watch !== DesktopPdfWatch) return;
    if (!watch.foundPolicy) {
      console.warn(
        `[DesktopPdfWatch] The policy PDF did not arrive within ` +
          `${WalkInPolicyWaitMs / 1000}s; printing the invoice without it.`
      );
    }
    FlushWalkInPrints(watch);
  }, WalkInPolicyWaitMs);
}

// Hand every held walk-in print to the queue, policy first.
function FlushWalkInPrints(watch) {
  if (!watch || !watch.pendingPrints || !watch.pendingPrints.length) return;
  if (watch.policyWaitTimer) {
    clearTimeout(watch.policyWaitTimer);
    watch.policyWaitTimer = null;
  }
  EnqueueWalkInPrints(watch.pendingPrints.splice(0), watch);
}

// Queue walk-in jobs in print order (desktopPdfPrintOrder puts the policy
// first). `watch` is null when the watch that collected the jobs is already
// gone - the copies are still printed and their Desktop files deleted, there is
// simply nothing left to count them for.
function EnqueueWalkInPrints(jobs, watch) {
  for (const job of desktopPdfPrintOrder(jobs)) {
    enqueueDesktopPrint(job.base64, job.filename, {
      filePath: job.filePath,
      deleteAfterPrint: true,
      onSettled: watch ? () => CountWalkInPrint(watch) : null,
    });
  }
}

// Count one finished paper copy (printed, cancelled or failed) for the walk-in
// that queued it and stop the watcher once both copies are done. Only a print
// for the watch that queued it counts: the form may have been closed and
// reopened (a new walk-in watch) while an older job was still being handed to
// the printer.
function CountWalkInPrint(watch) {
  if (watch !== DesktopPdfWatch || watch.mode !== "walkin") return;
  watch.printedCount += 1;
  // A flow watch is kept until the form takes it over: it still holds the
  // values read out of the PDFs, which the form needs when it loads. The same
  // goes for a form's own watch lent to a visit ("Bulins →").
  if (
    watch.printedCount >= 2 &&
    watch.attached !== false &&
    watch.flow !== true
  ) {
    StopDesktopPdfWatch();
  }
}

// ---------------------------------------------------------------------------
// Desktop PDF print queue
// ---------------------------------------------------------------------------
// Printing a paper copy is decoupled from the Desktop scan so preparing and
// handing a job to the printer can never stall the upload of the next PDF or
// wedge the watcher. PDFs are printed one at a time in the background, and each
// job is attempted exactly once: if it fails (or the fallback dialog is
// dismissed) the job is never retried on its own, so the print window cannot
// pop up again after the worker has already moved on. A missing copy is
// reprinted on demand with the Print button.
let DesktopPrintQueue = []; // { base64, filename, filePath, deleteAfterPrint, onSettled }
let DesktopPrintRunning = false;

function enqueueDesktopPrint(base64, filename, options = {}) {
  if (!base64) return;
  // One print per file name. A second request for a name that is still queued
  // must not be dropped outright: its Desktop source still has to be removed
  // once the queued print settles, so the delete is merged into that job
  // instead (dropping it left the file on the Desktop forever).
  const queued = DesktopPrintQueue.find((job) => job.filename === filename);
  if (queued) {
    if (options.filePath && !queued.filePath) queued.filePath = options.filePath;
    if (options.deleteAfterPrint === true) queued.deleteAfterPrint = true;
    if (typeof options.onSettled === "function" && !queued.onSettled) {
      queued.onSettled = options.onSettled;
    }
    return;
  }
  // One line per paper copy in the print log: the outcome line (PrintDocument)
  // then says whether it really reached the printer.
  LogPrint("[DesktopPdfWatch]", `Queueing "${filename}" for printing.`);
  DesktopPrintQueue.push({
    base64,
    filename,
    // Walk-in jobs keep the Desktop source around until this print settles.
    filePath: options.filePath || "",
    deleteAfterPrint: options.deleteAfterPrint === true,
    onSettled:
      typeof options.onSettled === "function" ? options.onSettled : null,
  });
  drainDesktopPrintQueue();
}

async function drainDesktopPrintQueue() {
  if (DesktopPrintRunning) return;
  DesktopPrintRunning = true;
  try {
    while (DesktopPrintQueue.length) {
      const job = DesktopPrintQueue.shift();

      let result;
      try {
        result = await PrintDocument(job.base64, job.filename);
      } catch (err) {
        console.error(`[DesktopPdfWatch] Print threw for "${job.filename}":`, err);
        result = { ok: false, error: String((err && err.message) || err) };
      }

      // The paper copy is finished one way or another: it printed, it was
      // handed to the printer and never reported back, or it failed. Do NOT
      // retry on its own — that used to bring the print window back after the
      // worker had already moved on. Log the outcome and continue with the next
      // queued PDF instead.
      if (!result || !result.ok) {
        if (result && result.cancelled) {
          console.log(`[DesktopPdfWatch] Printing of "${job.filename}" was cancelled.`);
        } else {
          console.warn(
            `[DesktopPdfWatch] Printing of "${job.filename}" did not complete` +
              (result && result.error ? `: ${result.error}` : ".")
          );
        }
      }

      // The source file is deleted only when the paper copy really came out. A
      // job that failed, was cancelled, or was never reported back is moved into
      // the "not printed" folder instead, so a second attempt needs no download:
      // losing the file in every outcome is what forced the workers to fetch the
      // policy again just to print it. A freshly downloaded file is often still
      // locked, so the delete retries for a few seconds.
      if (job.deleteAfterPrint && job.filePath) {
        const printed =
          !!result && result.ok === true && result.unconfirmed !== true;
        if (printed) {
          const deleted = await DeleteDesktopPdfFile(job.filePath);
          if (deleted) {
            console.log(`[DesktopPdfWatch] Deleted "${job.filename}" after printing.`);
          }
        } else {
          await KeepUnprintedPdf(job.filePath);
        }
      }

      // Lets the walk-in watcher count finished prints and stop itself once
      // both paper copies are done.
      if (job.onSettled) {
        try {
          job.onSettled(result);
        } catch (err) {
          console.error(
            `[DesktopPdfWatch] Print callback threw for "${job.filename}":`,
            err
          );
        }
      }
    }
  } finally {
    DesktopPrintRunning = false;
  }
}

// Print a document (usually a PDF, but any file Chromium can render) to the
// system printer. Mirrors printImageDataUrl: the bytes are written to a temp
// file, loaded in a visible window and handed to webContents.print(), which
// prints silently to the printer chosen in PrintOptionsFor - no dialog, so the
// worker never has to confirm anything. A copy that did not come out is simply
// printed again with the Print button.
//
// Blank pages happen when print() is issued before Chromium's PDF viewer has
// actually loaded the document, so the print waits for the viewer's readiness
// event (not just a fixed delay) and then verifies with an in-memory snapshot
// that the document really has printable content. A load timeout prevents a
// stalled view from hanging forever.
//
// `ext` is the temp-file extension (default ".pdf") so the same helper also
// prints other attachments, and `logTag` prefixes the log lines so the Desktop
// queue and the manual print button are easy to tell apart.
function PrintDocument(base64, filename, ext = ".pdf", logTag = "[DesktopPdfWatch]") {
  return new Promise((resolve) => {
    let tempFile = "";
    let settled = false;
    let loadTimer = null;
    let printTimer = null;
    let pdfReady = null;
    // did-finish-load can fire more than once (reload/navigation); only prepare
    // and print one job per window.
    let preparingPrint = false;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (loadTimer) clearTimeout(loadTimer);
      if (printTimer) clearTimeout(printTimer);
      if (pdfReady) pdfReady.dispose();
      try {
        if (printWin && !printWin.isDestroyed()) printWin.close();
      } catch (err) {
        console.error(`${logTag} Error closing print window for "${filename}".`, err);
      }
      if (tempFile) {
        fs.promises.unlink(tempFile).catch((err) => {
          console.error(`${logTag} Failed to remove temp print file for "${filename}":`, err);
        });
      }
      // The one line that answers "why did nothing print on that PC?".
      LogPrint(logTag, `"${filename}" ${PrintOutcomeText(result)}.`);
      resolve(result);
    };

    let printWin;
    try {
      // A real, visible window: Chromium renders the PDF viewer on screen, which
      // avoids the blank-page issues seen with hidden windows. Background
      // throttling is disabled so a window that loses focus (or is occluded)
      // keeps rendering while the print is being prepared. It is created hidden
      // and then shown without activation: printing is silent, so the window
      // must never take the keyboard focus away from whatever the worker is
      // typing, and it is kept out of the taskbar.
      printWin = new BrowserWindow({
        width: 900,
        height: 700,
        center: true,
        show: false,
        skipTaskbar: true,
        title: "Print",
        webPreferences: {
          sandbox: true,
          contextIsolation: true,
          backgroundThrottling: false,
        },
      });
    } catch (err) {
      console.error(`${logTag} Failed to create print window for "${filename}".`, err);
      finish({ ok: false, error: "Failed to open the print window." });
      return;
    }

    // Shown, but without activation (see above). It stays up only while the
    // document is prepared and handed to the printer.
    printWin.showInactive();

    // Closing the print window by hand settles the job at once. Without this
    // the queue only noticed when the result timeout fired, so a walk-in PDF
    // the worker closed the window on stayed on the Desktop for minutes - and
    // forever if the app was closed first. (finish() closes the window itself;
    // `settled` keeps this handler from running twice.)
    printWin.on("closed", () => {
      if (settled) return;
      console.log(`${logTag} Print window for "${filename}" was closed.`);
      finish({ ok: false, cancelled: true, error: "Print window closed." });
    });

    // Listen from the start: the viewer may report readiness before
    // did-finish-load fires. Only PDFs emit it; other documents fall back to a
    // settle delay (see below).
    pdfReady = PdfReadyWatcher(printWin.webContents);

    // Fail-safe: if the PDF never finishes loading (stalled viewer, missing
    // plugin, ...), give up after a bounded wait instead of hanging forever.
    loadTimer = setTimeout(() => {
      finish({ ok: false, error: "Timed out loading the PDF for printing." });
    }, PrintLoadTimeoutMs);

    printWin.webContents.on("did-fail-load", (e, errorCode, errorDescription) => {
      console.error(
        `${logTag} Failed to load "${filename}" for printing` +
          ` (${errorCode}${errorDescription ? ": " + errorDescription : ""}).`
      );
      finish({ ok: false, error: errorDescription || "Failed to load the PDF for printing." });
    });

    printWin.webContents.on("did-finish-load", () => {
      clearTimeout(loadTimer);
      if (preparingPrint) return;
      preparingPrint = true;
      (async () => {
        try {
          // A loaded PDF keeps rendering after did-finish-load. Wait for the
          // viewer to report that its content is printable, then let the last
          // paint settle; printing in between prints a blank page.
          const isPdf = String(ext || "").toLowerCase() === ".pdf";
          if (isPdf) {
            const ready = await pdfReady.wait(PrintPdfReadyTimeoutMs);
            if (ready) {
              await printDelay(PrintSettleAfterReadyMs);
            } else {
              console.warn(
                `${logTag} "${filename}" did not report it was ready to print` +
                  ` within ${PrintPdfReadyTimeoutMs} ms; falling back to a settle delay.`
              );
              await printDelay(PrintRenderDelayMs);
            }
          } else {
            await printDelay(PrintRenderDelayMs);
          }
          if (settled) return;

          // Never send white paper to the printer: snapshot the document and
          // keep waiting while Chromium still renders an empty page.
          const check = await CheckPrintableContent(printWin.webContents, logTag, filename);
          if (settled) return;
          if (check.state === "blank") {
            console.error(
              `${logTag} Refusing to print "${filename}": Chromium rendered only blank pages.`
            );
            finish({
              ok: false,
              error: "The document did not render (blank page), so nothing was printed.",
            });
            return;
          }
          if (check.state === "unknown") {
            console.warn(
              `${logTag} Could not verify the print output of "${filename}"; printing anyway.`
            );
          }

          const printOptions = await PrintOptionsFor(printWin.webContents, logTag);
          if (settled) return;
          // A silent print opens no dialog, so nothing has to be brought to the
          // foreground. Only the fallback dialog does - and it must not end up
          // behind the main window (see BringPrintWindowToFront).
          if (printOptions.silent !== true) {
            BringPrintWindowToFront(printWin, logTag, filename);
          }
          // Fail-safe: if print() never reports back (Electron 34 skips the
          // callback for a silently printed PDF, electron/electron#47272),
          // settle and clean up rather than leaving the promise hanging and the
          // window open forever.
          const silent = printOptions.silent === true;
          printTimer = setTimeout(() => {
            if (silent) {
              // No dialog is open, so nothing is waiting for the worker. The
              // document had already been handed to the spooler when this timer
              // was started, and the blank-page check above refused an empty
              // one, so an unreported silent job counts as sent. A paper copy
              // that did not come out is printed again with the Print button.
              console.warn(
                `${logTag} No print result reported for "${filename}"; ` +
                  `the job was already handed to the printer.`
              );
              finish({ ok: true, unconfirmed: true });
              return;
            }
            finish({ ok: false, error: "Timed out waiting for the print dialog." });
          }, silent ? PrintSilentHandoffMs : PrintResultTimeoutMs);
          const result = printWin.webContents.print(printOptions, (success, failureReason) => {
            if (settled) return;
            if (success) {
              console.log(`${logTag} "${filename}" sent to printer.`);
              finish({ ok: true });
            } else {
              const cancelled = /cancel/i.test(failureReason || "");
              console.log(
                `${logTag} Print of "${filename}" ${cancelled ? "cancelled" : "failed"}` +
                  (failureReason ? `: ${failureReason}` : ".")
              );
              finish({
                ok: false,
                cancelled,
                error: failureReason || (cancelled ? "Print cancelled." : "Print failed."),
              });
            }
          });
          // Newer Electron versions return a Promise from print() (and some may
          // stop invoking the callback). Handle both so a print is recorded as
          // a success or failure exactly once.
          if (result && typeof result.then === "function") {
            result.then(
              () => {
                if (settled) return;
                console.log(`${logTag} "${filename}" sent to printer (promise).`);
                finish({ ok: true });
              },
              (err) => {
                if (settled) return;
                const message = String((err && err.message) || err);
                console.error(`${logTag} print() promise rejected for "${filename}".`, err);
                finish({ ok: false, cancelled: /cancel/i.test(message), error: message });
              }
            );
          }
        } catch (err) {
          console.error(`${logTag} Exception printing "${filename}".`, err);
          finish({ ok: false, error: String(err) });
        }
      })();
    });

    const dir = path.join(app.getPath("temp"), "insurance-print");
    tempFile = path.join(dir, `print-${Date.now()}-${Math.random().toString(36).slice(2, 8)}${ext}`);

    (async () => {
      try {
        await fs.promises.mkdir(dir, { recursive: true });
        await fs.promises.writeFile(tempFile, Buffer.from(base64, "base64"));
      } catch (err) {
        console.error(`${logTag} Failed to write temp print file for "${filename}".`, err);
        finish({ ok: false, error: "Failed to prepare the print document." });
        return;
      }
      try {
        await printWin.loadFile(tempFile);
      } catch (err) {
        console.error(`${logTag} Failed to load temp print file for "${filename}".`, err);
        finish({ ok: false, error: String(err) });
      }
    })();
  });
}

// One Desktop watch, built in one place: the renderer's StartDesktopPdfWatch and
// the walk-in flow watch (started from the portal's saved page) must agree on
// every field.
function CreateDesktopPdfWatch({ mode, sinceMs, flow = false, attached = true } = {}) {
  const dir = DesktopPdfDirectory();
  if (!dir) return null;

  StopDesktopPdfWatch();
  const since = Number(sinceMs) || Date.now();
  DesktopPdfWatch = {
    mode,
    sinceMs: since,
    // A "flow" watch belongs to the portal visit: it prints a walk-in's two
    // PDFs while the worker is still on the site. `attached` stays false until
    // the form loads and takes the same watch over (StartDesktopPdfWatch), so
    // the values read out of the PDFs are kept for it.
    flow: flow === true,
    attached: attached !== false,
    timer: setInterval(ScanDesktopPdfs, 1000),
    // The Desktop as it is right now: anything in here predates the form and is
    // never touched (see desktopPdfBelongsToForm in ./desktopPdfWatch.js).
    existing: DesktopPdfSnapshot(dir),
    // path -> { size, createdMs } of the files already handled in this watch.
    emitted: new Map(),
    sizes: new Map(),
    // Policy PDFs that were left alone because they predate this flow; they
    // are logged once each (see ScanDesktopPdfsOnce).
    ignored: new Set(),
    // Set while the watch is being torn down, so the final scan cannot re-enter
    // StopDesktopPdfWatch (see above).
    stopping: false,
    foundPolicy: false,
    foundOther: false,
    foundCount: 0,
    printedCount: 0,
    // Walk-in paper copies waiting for the policy PDF and the timer that
    // releases them if it never arrives (see QueueWalkInPrint).
    pendingPrints: [],
    policyWaitTimer: null,
    // Values read out of the PDFs for the add-insurance form; each is sent to
    // the renderer once, the first time it is found (see SendDesktopPdfFields).
    fields: {},
  };
  console.log(
    `[DesktopPdfWatch] Watching the Desktop (${mode}${flow ? " flow" : ""} mode); ` +
      `${DesktopPdfWatch.existing.size} older PDF(s) ignored.`
  );
  LogPrint(
    "[DesktopPdfWatch]",
    `Watching (${mode}${flow ? " flow" : ""} mode) from ${new Date(since).toISOString()}; ` +
      `${DesktopPdfWatch.existing.size} PDF(s) already there.`
  );
  return DesktopPdfWatch;
}

// The portal has just confirmed the policy (BorderStatusStep-Save.isc). For a
// walk-in, the two PDFs must come out while the worker is still on the site, so
// the Desktop watch starts here - before the links are clicked. The snapshot is
// taken now, on the saved page, so a preview PDF downloaded earlier is not
// mistaken for the issued policy.
function StartWalkInFlowPrintWatch(info) {
  if (!info || info.mode !== "walkin") return;
  // The form can open the portal again over itself ("Bulins →"). Its own watch
  // is already printing and feeding the form, so it is only marked as the
  // visit's watch (the controller then sees the files it claims); replacing it
  // would cut off the form from the numbers read out of the PDFs.
  if (
    DesktopPdfWatch &&
    DesktopPdfWatch.mode === "walkin" &&
    DesktopPdfWatch.attached !== false
  ) {
    DesktopPdfWatch.flow = true;
    LogPrint(
      "[DesktopPdfWatch]",
      "The open walk-in form's watch covers this visit too."
    );
    return;
  }
  const watch = CreateDesktopPdfWatch({
    mode: "walkin",
    sinceMs: info.issuedAt || Date.now(),
    flow: true,
    attached: false,
  });
  if (!watch) return;
  LogPrint(
    "[DesktopPdfWatch]",
    "Flow watch started on the portal's saved page."
  );
}

ipcMain.handle("StartDesktopPdfWatch", (event, sinceMs, options) => {
  const opts = options && typeof options === "object" ? options : {};
  // Three modes: a walk-in prints BOTH PDFs (the policy first, then the
  // invoice) and keeps nothing; an email policy and a broker request attach
  // both PDFs and print only the invoice. "request" is its own mode (not
  // "email") so the two can drift apart later without one changing the other
  // (see ScanDesktopPdfsOnce).
  const mode =
    opts.mode === "walkin" ? "walkin" : opts.mode === "request" ? "request" : "email";
  const since = Number(sinceMs) || Date.now();

  const current = DesktopPdfWatch;
  if (current && current.flow === true && mode === "walkin") {
    // The visit's own watch is already printing. Attach the form to it instead
    // of starting a second watch (which would print the same files again) and
    // hand it the values already read out of the two PDFs.
    current.attached = true;
    current.sinceMs = Math.min(Number(current.sinceMs) || since, since);
    const fields = { ...(current.fields || {}) };
    if (Object.keys(fields).length && event && event.sender) {
      try {
        event.sender.send("DesktopPdfFields", fields);
      } catch (err) {
        console.error("[DesktopPdfWatch] Could not send the fields:", err);
      }
    }
    LogPrint(
      "[DesktopPdfWatch]",
      `Attached to the walk-in flow watch (${Object.keys(fields).length} value(s) read).`
    );
    return { ok: true, attached: true, fields };
  }

  const watch = CreateDesktopPdfWatch({ mode, sinceMs: since, attached: true });
  if (!watch) return { ok: false };
  return { ok: true, fields: { ...(watch.fields || {}) } };
});

ipcMain.handle("StopDesktopPdfWatch", () => {
  StopDesktopPdfWatch();
  return { ok: true };
});

// Closing the window with undelivered policies: they are stored on disk and
// sent on the next start, but warn so the worker does not assume they landed.
// Hooked on the window's "close" (not app "before-quit") so the window is still
// there when the worker chooses to keep it open, and so auto-update installs
// (quitAndInstall) are never blocked.
let closeConfirmed = false;
const GuardWindowClose = (window) => {
  window.on("close", (event) => {
    if (closeConfirmed || !outbox || outbox.unsentCount() === 0) return;
    event.preventDefault();
    const count = outbox.unsentCount();
    dialog
      .showMessageBox(window, {
        type: "warning",
        buttons: ["Close anyway", "Keep the app open"],
        defaultId: 1,
        cancelId: 1,
        title: "Unsent policies",
        message: `${count} polic${count === 1 ? "y has" : "ies have"} not reached the server yet.`,
        detail:
          "They are saved on this computer and will be sent automatically the next time the app is started with an internet connection. Keep the app open to send them now.",
      })
      .then(({ response }) => {
        if (response === 0 && !window.isDestroyed()) {
          closeConfirmed = true;
          window.close();
        }
      })
      .catch((err) => console.error("[Outbox] Close prompt failed:", err));
  });
};

// ---------------------------------------------------------------------------
// Scans folder (Desktop\Scans)
// ---------------------------------------------------------------------------
// Created on start when it is missing. Every scan dropped into it is read with
// the Windows OCR engine in Turkish - every scan is assumed to be Turkish and
// upright, though the quarter turn a phone photo keeps in EXIF is applied - and
// the text is logged (see ./scans.js) and saved to Desktop\OCRScans.txt, which
// each new scan overwrites. Each field is saved as its label, a tab, then its
// data. The Turkish OCR language pack is checked on every start and installed
// when missing, which makes Windows ask for permission.
//
// A scan also starts a walk-in form by itself: what the paper says is typed into
// the Bulins form (see ./bulinsFields.js), so the worker checks it instead of
// retyping. The scans wait in a small queue here until the dashboard takes one,
// which is what keeps a long VIN out of the worker's hands.
let scanWatcher = null;

// Scans that were read but not started yet. The dashboard takes them one at a
// time; anything older than the TTL is dropped, so a scan from an hour ago never
// pops a form under the worker.
const PENDING_SCAN_MAX = 5;
// A scan is kept until its policy is saved (or the file is removed). The
// dashboard opens it by itself; the entry is not taken out of the queue at
// open, so an abandoned walk-in can be offered again.
const PENDING_SCAN_TTL_MS = 2 * 60 * 60 * 1000;
let pendingScans = [];
let pendingScanSeq = 0;

function TrimPendingScans() {
  const cutoff = Date.now() - PENDING_SCAN_TTL_MS;
  pendingScans = pendingScans.filter(
    (scan) =>
      scan.at >= cutoff && (!scan.file || fs.existsSync(String(scan.file)))
  );
  if (pendingScans.length > PENDING_SCAN_MAX) {
    pendingScans = pendingScans.slice(-PENDING_SCAN_MAX);
  }
  ForgetScanWindows();
}

// Delete the scan a saved insurance came from. Only a file that really sits in
// the scans folder is ever removed, whatever path the renderer sends.
async function DeleteScanFile(file) {
  let target;
  try {
    const root = path.resolve(path.join(app.getPath("desktop"), "Scans"));
    target = path.resolve(String(file || ""));
    const relative = path.relative(root, target);
    if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
      return { ok: false, error: "Not a scan file." };
    }
    if (!SCAN_EXTENSIONS.has(path.extname(target).toLowerCase())) {
      return { ok: false, error: "Not a scan file." };
    }
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }

  // A file a scanner or an indexer still holds cannot be removed this instant.
  for (let attempt = 1; attempt <= 8; attempt += 1) {
    try {
      await fs.promises.unlink(target);
      // The policy this scan produced is saved: its queue entry must not open a
      // second form later.
      pendingScans = pendingScans.filter(
        (scan) => String(scan.file || "") !== target
      );
      ForgetScanWindows();
      console.log(`[Scans] Removed the scan of a saved insurance: ${target}`);
      return { ok: true };
    } catch (err) {
      if (err && err.code === "ENOENT") {
        pendingScans = pendingScans.filter(
          (scan) => String(scan.file || "") !== target
        );
        ForgetScanWindows();
        return { ok: true };
      }
      if (attempt === 8) {
        console.error("[Scans] Failed to remove the scan:", err);
        return { ok: false, error: String((err && err.message) || err) };
      }
      await new Promise((resolve) => setTimeout(resolve, 250 * attempt));
    }
  }
  return { ok: true };
}

// A small, bounded log next to the other diagnostics. A scan that does not open
// a form is otherwise invisible: this records what the watcher read, what was
// broadcast, and (from the dashboard) which gate stopped the flow.
const SCAN_LOG_MAX_BYTES = 1024 * 1024;
function LogScan(message) {
  const line = `${new Date().toISOString()} ${message}\n`;
  console.log(`[Scans] ${message}`);
  try {
    const dir = path.join(app.getPath("userData"), "logs");
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, "scans.log");
    try {
      if (fs.statSync(file).size > SCAN_LOG_MAX_BYTES) fs.writeFileSync(file, "");
    } catch {
      // First write, or a file another process removed.
    }
    fs.appendFileSync(file, line, "utf8");
  } catch (err) {
    // Logging must never break the scan flow.
  }
}

/** The MIME type of a scan the popup can show. */
function ScanFileMimeType(filename) {
  const ext = path.extname(String(filename || "")).toLowerCase();
  if (ext === ".pdf") return "application/pdf";
  if (ext === ".png") return "image/png";
  if (ext === ".bmp") return "image/bmp";
  if (ext === ".tif" || ext === ".tiff") return "image/tiff";
  return "image/jpeg";
}

/** The scan window's toolbar words, in both languages (the app's own toggle is
 *  renderer state, which main does not read here). */
function ScanWindowLabels() {
  return {
    zoomIn: "Увеличи / Zoom in",
    zoomOut: "Намали / Zoom out",
    resetZoom: "Нулирай мащаба / Reset zoom",
    fit: "Побери / Fit",
    rotateLeft: "Завърти наляво / Rotate left",
    rotateRight: "Завърти надясно / Rotate right",
    print: "Принтирай / Print",
  };
}

/**
 * Show a newly scanned file beside the app, with the same zoom/pan viewer as a
 * broker attachment. Only a file inside Desktop\Scans is ever read.
 *
 * `picture` is the straightened crop kept in memory by PrepareScanPicture
 * (base64 JPEG): the worker sees the page the way the OCR engine saw it. When
 * it is empty the file itself is shown.
 */
async function OpenScanWindow(file, name, picture = "") {
  try {
    const root = path.resolve(path.join(app.getPath("desktop"), "Scans"));
    const target = path.resolve(String(file || ""));
    const relative = path.relative(root, target);
    if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
      return { ok: false, error: "Not a scan file." };
    }
    if (!SCAN_EXTENSIONS.has(path.extname(target).toLowerCase())) {
      return { ok: false, error: "Not a scan file." };
    }
    const filename = path.basename(target) || String(name || "scan");
    const straightened = typeof picture === "string" && picture.length > 0;
    let base64 = picture;
    let mimeType = ScanFileMimeType(filename);
    let shownName = filename;
    if (straightened) {
      shownName = `${filename.replace(/\.[^.]+$/, "")}-fixed.jpg`;
      mimeType = "image/jpeg";
    } else {
      const stat = await fs.promises.stat(target);
      if (stat.size > 50 * 1024 * 1024) {
        LogScan(`"${name || filename}" is too big for the side window.`);
        return { ok: false, error: "The scan is too big to preview." };
      }
      base64 = (await fs.promises.readFile(target)).toString("base64");
    }
    const result = await ShowAttachmentWindow({
      filename: shownName,
      mimeType,
      base64,
      labels: ScanWindowLabels(),
      // The scanned document stays beside the app across page switches; the
      // worker can still read it while finishing the policy in the form.
      persistent: true,
    });
    LogScan(
      `"${shownName}" side window: ${result && result.ok ? "opened" : "failed"}.`
    );
    return result;
  } catch (err) {
    LogScan(
      `"${name || file}" side window failed: ${String(
        (err && err.message) || err
      )}`
    );
    return { ok: false, error: String((err && err.message) || err) };
  }
}

// Scans whose own window was already opened. The window belongs to the scan's
// visit: it is created the moment the Bulins site opens for that scan (or the
// in-app form that takes over when the portal is off or could not open), never
// while the paper merely waits in the queue. One window per scan - reopening
// the portal from the form, or a window the worker closed, never creates a
// second one - and the mark goes with the queue entry, so a later scan can
// have a window of its own.
const scanWindowsShown = new Set();

function ForgetScanWindows() {
  if (!scanWindowsShown.size) return;
  const queued = new Set(pendingScans.map((scan) => String(scan.file || "")));
  for (const file of Array.from(scanWindowsShown)) {
    if (!queued.has(file)) scanWindowsShown.delete(file);
  }
}

/**
 * Show the scan's own window when its visit starts. The dashboard calls
 * BulinsOpen with the scan's id/file the moment the portal opens (and the same
 * handler runs when the portal could not open and the in-app form takes over);
 * the form fallback asks for it directly through ScansShowWindow. Returns the
 * window result, or `{ ok: true }` when the scan's window was already opened.
 */
function OpenScanWindowForVisit(source) {
  const scan = source && typeof source === "object" ? source : {};
  const scanId = String(scan.scanId || scan.id || "");
  const scanFile = String(scan.scanFile || scan.file || "");
  if (!scanId && !scanFile) return Promise.resolve({ ok: false });
  TrimPendingScans();
  const entry =
    (scanId ? pendingScans.find((item) => item.id === scanId) : null) ||
    (scanFile
      ? pendingScans.find((item) => String(item.file || "") === scanFile)
      : null) ||
    null;
  const file = String((entry && entry.file) || scanFile || "");
  if (!file) return Promise.resolve({ ok: false });
  if (scanWindowsShown.has(file)) return Promise.resolve({ ok: true });
  scanWindowsShown.add(file);
  return Promise.resolve(
    OpenScanWindow(
      file,
      (entry && entry.name) || path.basename(file),
      (entry && entry.picture) || ""
    )
  ).then((result) => {
    // A window that failed to open leaves no mark behind: the next call can
    // try again.
    if (!result || result.ok !== true) scanWindowsShown.delete(file);
    return result;
  });
}

// ---------------------------------------------------------------------------
// Scan straightening (see docs/scan-orientation.md)
// ---------------------------------------------------------------------------
// Walk-in scans are photographs of the certificate: sideways or upside down,
// turned by up to ~20 degrees, and only partly filling the picture. The OCR
// engine only undoes the quarter turn a phone stores in EXIF, and these photos
// carry none, so the page is straightened and cropped here first - in memory,
// with nativeImage: the picture the OCR engine then reads is the bytes handed
// back, never a file on disk.
//
// The way up comes from the QR code the page prints in its bottom right corner
// (jsQR, or the code's dark block). When neither can be read, the OCR engine
// itself decides: it reads the certificate's printed words in the page that is
// the right way up and only gibberish in the one turned over.
const SCAN_PICTURE_EXTENSIONS = new Set([".jpg", ".jpeg", ".png", ".bmp"]);

// How many of the certificate's printed words an OCR read of one picture finds.
async function ScanPictureWords(file, image) {
  try {
    const pages = await recognizeFile(file, { image });
    const text = pages
      .map((page) => page.texts.map((entry) => entry.text).join(" "))
      .join(" ");
    return { hits: scanWordHits(text), length: text.replace(/\s+/g, " ").trim().length };
  } catch (err) {
    LogScan(
      `"${path.basename(String(file || ""))}" could not be read while choosing the way up: ${String(
        (err && err.message) || err
      )}`
    );
    return { hits: -1, length: 0 };
  }
}

/**
 * Straightens and crops a scan photograph in memory, as src/scanOrient.js
 * plans it. Resolves with { image, base64, width, height, plan }, where
 * `image` are the encoded bytes (JPEG) the OCR engine reads instead of the file
 * on disk and `plan` is a short note of what was done. Null when there is
 * nothing to do - another file type (a PDF or a TIFF, already upright), a
 * picture with no blue outline, or one that cannot be decoded - and the scan is
 * then read as it always was.
 */
async function PrepareScanPicture(file) {
  try {
    if (!SCAN_PICTURE_EXTENSIONS.has(path.extname(String(file || "")).toLowerCase())) {
      return null;
    }
    const picture = nativeImage.createFromPath(file);
    if (picture.isEmpty()) return null;
    const size = picture.getSize();
    const image = { width: size.width, height: size.height, data: picture.toBitmap() };
    const plan = analyzeScan(image);
    if (!plan.ok) return null;

    const encode = (result) =>
      nativeImage
        .createFromBitmap(Buffer.from(result.data), {
          width: result.width,
          height: result.height,
        })
        .toJPEG(92);

    let chosenPlan = plan;
    let fixed = orientScan(image, plan);
    let bytes = encode(fixed);
    let orientation = plan.qr.method;

    if (plan.qr.method === "none" || !plan.checks.qrBottomRight) {
      const turnedPlan = flipPlan(plan);
      const turned = orientScan(image, turnedPlan);
      const turnedBytes = encode(turned);
      const [upright, flipped] = await Promise.all([
        ScanPictureWords(file, bytes),
        ScanPictureWords(file, turnedBytes),
      ]);
      const flippedBetter =
        flipped.hits > upright.hits ||
        (flipped.hits === upright.hits && flipped.length > upright.length + 60);
      LogScan(
        `"${path.basename(String(file))}" way up by OCR: ${upright.hits} -> ${flipped.hits} words${
          flippedBetter ? " (turned over)" : ""
        }`
      );
      if (flippedBetter) {
        chosenPlan = turnedPlan;
        fixed = turned;
        bytes = turnedBytes;
      }
      orientation = `${orientation}+ocr`;
    }

    // The certificate page prints two panels (vehicle data on the left, owner /
    // notary on the right) separated by a thick blue spine. Split along that
    // spine so each panel is read as its own OCR page and carries its section
    // (see src/scanSplit.js). A picture with no middle spine is a single-page
    // document: it is NOT cut and is read as one page, as before.
    const split = splitScan(fixed);
    let images = [];
    let sections = [];
    if (split.ok) {
      images = [encode(split.left), encode(split.right)];
      sections = ["left", "right"];
    }

    return {
      image: bytes,
      base64: bytes.toString("base64"),
      width: fixed.width,
      height: fixed.height,
      images,
      sections,
      plan: {
        angle: chosenPlan.angle,
        turn: chosenPlan.turn,
        tilt: chosenPlan.tilt,
        width: fixed.width,
        height: fixed.height,
        orientation,
        qrText: chosenPlan.qr.text || "",
        aspect: chosenPlan.checks.aspect,
        split: split.ok
          ? { ok: true, cut: split.cut, spineWidth: split.spine.width }
          : { ok: false, reason: split.reason },
      },
    };
  } catch (err) {
    LogScan(
      `"${path.basename(String(file || ""))}" could not be straightened: ${String(
        (err && err.message) || err
      )}`
    );
    return null;
  }
}

const SetupScans = () => {
  try {
    const desktop = app.getPath("desktop");
    scanWatcher = new ScanWatcher({
      dir: path.join(desktop, "Scans"),
      outFile: path.join(desktop, "OCRScans.txt"),
      // A scan made moments before the app finished starting is still opened;
      // anything older is treated as an old file.
      startupGraceMs: 2 * 60 * 1000,
      // Straighten and crop a picture before the OCR engine reads it; the
      // upright crop is kept in memory only (see PrepareScanPicture).
      prepare: PrepareScanPicture,
      onScan: (scan) => {
        pendingScanSeq += 1;
        const entry = {
          ...scan,
          id: `${Date.now()}-${pendingScanSeq}`,
          at: Date.now(),
        };
        pendingScans.push(entry);
        TrimPendingScans();
        const filled = Object.keys(scan.fields || {}).length;
        LogScan(
          `"${scan.name}" read (${filled} field(s), ${scan.unreadable ? "no text" : "text"}).`
        );
        if (scan.oriented) {
          LogScan(
            `"${scan.name}" straightened: ${scan.oriented.angle} degrees, ${scan.oriented.width}x${scan.oriented.height} (${scan.oriented.orientation}).`
          );
        }
        // The form may open first; the scan window is created after it, so the
        // paper stays visible beside the portal. The window waits for its
        // visit: OpenScanWindowForVisit creates it when the dashboard opens
        // the Bulins site for this scan (or the in-app form it falls back
        // to), never while the paper merely waits in this queue. It shows the
        // straightened crop the OCR engine read, not the sideways photograph.
        BroadcastToWindows("ScanCaptured", entry);
      },
      onError: (info) => {
        // The document could not be read, but it is still a new scan: show it
        // and open a blank walk-in form, so the worker can type it by hand.
        pendingScanSeq += 1;
        const entry = {
          file: info.file || "",
          name: info.name || "scan",
          fields: {},
          suspicious: [],
          hint: [],
          rows: [],
          text: "",
          unreadable: true,
          error: info.error || "",
          oriented: info.oriented || null,
          picture: info.picture || "",
          id: `${Date.now()}-${pendingScanSeq}`,
          at: Date.now(),
        };
        pendingScans.push(entry);
        TrimPendingScans();
        LogScan(`"${entry.name}" could not be read: ${entry.error}`);
        BroadcastToWindows("ScanCaptured", entry);
      },
    });
    scanWatcher.start();
  } catch (err) {
    console.error("[Scans] Failed to watch the scans folder:", err);
  }
  ensureOcrLanguages().catch((err) => {
    console.error("[Scans] Failed to check the OCR language packs:", err);
  });
};

ipcMain.handle("ScansListPending", () => {
  TrimPendingScans();
  return pendingScans;
});

ipcMain.handle("ScansTakePending", (event, id) => {
  TrimPendingScans();
  const index = pendingScans.findIndex((scan) => scan.id === id);
  if (index === -1) return null;
  const entry = pendingScans.splice(index, 1)[0];
  ForgetScanWindows();
  return entry;
});

// The dashboard started this scan's walk-in: keep the entry alive while the
// worker is in the portal (it is not removed until the policy is saved).
ipcMain.handle("ScansTouchPending", (event, id) => {
  TrimPendingScans();
  const entry = pendingScans.find((scan) => scan.id === id);
  if (entry) entry.at = Date.now();
  return { ok: Boolean(entry) };
});

ipcMain.handle("ScansDismissPending", (event, id) => {
  pendingScans = pendingScans.filter((scan) => scan.id !== id);
  ForgetScanWindows();
  return { ok: true };
});

// A scan whose flow runs in the in-app form (the Bulins switch is off, or the
// portal could not open): the dashboard asks for the scan's own window the
// moment that form opens, so the paper is never popped up before its visit.
ipcMain.handle("ScansShowWindow", (event, scan) => {
  const source = scan && typeof scan === "object" ? scan : {};
  return OpenScanWindowForVisit({
    scanId: source.id || source.scanId || "",
    scanFile: source.file || source.scanFile || "",
  });
});

ipcMain.handle("DeleteScanFile", (event, file) => DeleteScanFile(file));

// ---------------------------------------------------------------------------
// Daily document archive (after a shift is closed).
//
// The documents older than the 7-day window are downloaded to THIS PC and only
// then removed from the database (server: db/documentArchive.js). The download
// runs in the main process — a day of files is hundreds of MB, which must not
// travel through the renderer — and the files go to
// `Documents\Insurance Archives\<day>\<blanc|req-<id>|unlinked>\...`, with a
// manifest per run in `manifests\`. INSURANCE_ARCHIVE_DIR overrides the folder.
// ---------------------------------------------------------------------------
function ArchiveBaseDir() {
  if (process.env.INSURANCE_ARCHIVE_DIR) return process.env.INSURANCE_ARCHIVE_DIR;
  try {
    return defaultArchiveDir(app.getPath("documents"), app.getPath("userData"));
  } catch (err) {
    return path.join(app.getPath("userData"), "archives");
  }
}

ipcMain.handle("DocumentArchive", async (event, payload) => {
  try {
    const token = String((payload && payload.token) || "");
    if (!token) return { skipped: true, reason: "no-token" };
    const result = await runDocumentArchive({
      apiBase: API.apiBase,
      token,
      baseDir: ArchiveBaseDir(),
      pcName: os.hostname(),
      log: (message) => console.log("[archive] " + message),
      onProgress: (progress) => {
        try {
          if (!event.sender.isDestroyed()) {
            event.sender.send("DocumentArchiveProgress", progress);
          }
        } catch (err) {
          // The window is gone; the download goes on.
        }
      },
    });
    if (result && result.files > 0) {
      console.log(
        `[archive] ${result.files} file(s), ${result.bytes} bytes written to ${result.folder}`
      );
    }
    return result;
  } catch (err) {
    console.error("[archive] the document archive failed:", err);
    return { error: (err && err.message) || String(err) };
  }
});


app.whenReady().then(() => {
  // A second launch quit above: it must not open a window of its own.
  if (!HasSingleInstanceLock) return;
  SetupOutbox();
  CreateWindow();
  SetupBulins();
  SetupScans();
  Menu.setApplicationMenu(null);
  SetupAutoUpdater();
});

ipcMain.on("LoadPage", (event, page) => {
  // Leaving the form (its policy saved, or the form cancelled) ends the
  // certificate's reason to be on screen. The attachment windows opened from
  // the form belong to the same page and go with it.
  CloseCertificateWindow();
  CloseEmailInfoWindow();
  // Broker attachments belong to the page that opened them; a scan window is
  // the document itself and stays until the worker closes it.
  CloseAttachmentWindows(true);
  // The page being replaced no longer owns the mouse side buttons; the new page
  // claims them itself if it walks its own pages (the dashboard does).
  HistoryNavClaimed = false;
  // A page change starts with no browser history behind it: the app walks its
  // own pages (the dashboard's tabs, broker history and open windows), so the
  // login page the window started on can never be walked back into.
  win
    .loadFile(page)
    .then(() => {
      if (win.isDestroyed()) return;
      win.webContents.navigationHistory.clear();
    })
    .catch(() => {});
});

// The dashboard (WorkPage) claims the mouse side buttons while it is on screen:
// the window then stops Chromium's own back/forward and sends the direction to
// the page (see AppNavigateHistory in renderer/preload.js).
ipcMain.on("HistoryNavClaim", (event, claimed) => {
  if (!win || win.isDestroyed() || event.sender !== win.webContents) return;
  HistoryNavClaimed = claimed !== false;
});

// ---------------------------------------------------------------------------
// Bulins web form (WebContentsView)
// ---------------------------------------------------------------------------
// Bulins can show its border-insurance website in a WebContentsView layered over
// the main window, in place of the in-app AddInsurance form, and scrape every
// page the worker visits (see ./bulins.js for the controller + scraper). The
// renderer decides whether a flow opens it (the dashboard's Bulins on/off
// switch - see bulinsWebFormEnabled in renderer/WorkPage/WorkPage.js); the
// handlers below only run when the page asks for them.
let bulins = null;

// The flow-info window of an email or a broker request: the portal covers the
// form, so the flow's own text, the rows being typed into the portal, the
// non-Turk tick and the panel's two buttons are shown beside the app. A
// walk-in has no such window: its panel stays on the page (folded unless it
// came from a scan), and an earlier flow's window is closed.
function OpenFlowInfoWindow(context, result) {
  if (!result || result.ok !== true) return;
  const source = context && typeof context === "object" ? context : {};
  const mode = source.mode;
  if (mode !== "email" && mode !== "request") {
    CloseEmailInfoWindow();
    return;
  }
  const labels =
    source.labels && typeof source.labels === "object" ? source.labels : {};
  const email =
    source.email && typeof source.email === "object" ? source.email : {};
  const request =
    source.request && typeof source.request === "object" ? source.request : {};
  const isEmail = mode === "email";
  const broker = [request.brokerName, request.brokerCode]
    .filter(Boolean)
    .join(" · ");
  const title = isEmail
    ? String(email.subject || labels.infoTitle || "Email")
    : String(request.subject || labels.requestTitle || "Request");
  void ShowEmailInfoWindow({
    title,
    from: isEmail ? String(email.from || "") : broker,
    date: isEmail ? String(email.date || "") : String(request.createdAt || ""),
    body: isEmail ? String(email.body || "") : String(request.body || ""),
    rows: Array.isArray(source.hint) ? source.hint : [],
    nonTurk: source.nonTurk === true,
    lang: source.lang === "en" ? "en" : "bg",
    labels,
  });
}

const SetupBulins = () => {
  bulins = new BulinsController({
    getWindow: () => win,
    // The portal's own persistent session (partition "persist:bulins"). It is
    // reachable even before the view is created, so an account switch can remove
    // the previous worker's portal cookies (see BulinsController.bindClientUser).
    getSession: () => session.fromPartition("persist:bulins"),
    onScraped: (entry) => BroadcastToWindows("BulinsScraped", entry),
    onClosed: (context) => {
      BroadcastToWindows("BulinsClosed", context);
      // The window belongs to the visit: the form under it is back in view.
      CloseEmailInfoWindow();
    },
    // The visit's error list: every page (the form, the dashboard) lists the
    // same errors the portal page shows in its error box.
    onErrors: (list) => BroadcastToWindows("BulinsErrors", list),
    // The portal's "policy saved" page: a walk-in's two PDFs are printed from
    // there, while the worker is still on the site.
    onSavedPage: (info) => StartWalkInFlowPrintWatch(info),
    // The ✓/• marks and the tick the flow-info window mirrors.
    onOverlayState: (state) => SendBulinsInfoState(state),
    log: (tag, message) => LogPrint(tag, message),
  });

  ipcMain.handle("BulinsOpen", (event, context) => {
    const result = bulins.open(context);
    OpenFlowInfoWindow(context, result);
    // A scan's own window opens with its visit, not when the paper was read:
    // the dashboard hands the scan's id/file with this context. When the
    // portal could not open the in-app form takes over, and the paper is
    // needed beside that form just the same.
    void OpenScanWindowForVisit(context);
    return result;
  });
  // The email certificate step: the file is printed by the renderer first, so
  // this only opens the form with the email it belongs to.
  ipcMain.handle("BulinsStart", (event, context) => {
    const result = bulins.start(context);
    OpenFlowInfoWindow(context, result);
    return result;
  });
  // Closing reads the page one last time first: a value typed on the page the
  // worker is leaving must still reach the form (see closeWithScrape).
  ipcMain.handle("BulinsClose", () => bulins.closeWithScrape());
  ipcMain.handle("BulinsGetState", () => bulins.getState());
  ipcMain.handle("BulinsListScrapes", (event, limit) => bulins.listScrapes(limit));
  // The explicit end of the visit: only the worker's click on "Mark as
  // completed" finishes it, and only with both PDFs downloaded. The Cash/Card
  // choice travels with that click as a last, race-free update.
  ipcMain.handle("BulinsComplete", (event, payment) => {
    if (payment === "Card" || payment === "Cash") {
      bulins.setPaymentType(payment);
    }
    return bulins.complete();
  });
  // "Fill again" / "Clear filled" in the flow-info window. Only that window
  // may ask, and it acts on the portal page the visit is on.
  ipcMain.handle("BulinsInfoAction", (event, kind) => {
    if (
      !emailInfoWindow ||
      emailInfoWindow.isDestroyed() ||
      event.sender.id !== emailInfoWindow.webContents.id
    ) {
      return { ok: false };
    }
    return bulins.overlayAction(kind === "clear" ? "clear" : "fill");
  });
  // The office's non-Turk tick from the portal's client page.
  ipcMain.on("BulinsSetNonTurk", (event, value) =>
    bulins.setNonTurk(value === true)
  );
  // The branch walk-in tariff for the saved-page banner. The dashboard fetches
  // it in the background while the portal opens.
  ipcMain.on("BulinsSetPricing", (event, payload) =>
    bulins.setPricing(payload)
  );
  // Cash / Card chosen on the portal's saved page.
  ipcMain.on("BulinsSetPayment", (event, value) =>
    bulins.setPaymentType(value)
  );
  // What the worker typed straight into the portal page. It is kept for the
  // rest of the visit, so moving between the portal's pages (and back to the
  // form) never loses it (see BulinsController.rememberInputs).
  ipcMain.on("BulinsRememberInputs", (event, list) =>
    bulins.rememberInputs(list)
  );
  // A completed client name/address edit, kept on this PC for the next visit.
  ipcMain.on("BulinsSuggestValue", (event, payload) =>
    bulins.suggestValue(payload)
  );
  // The manual login pair, kept in memory until the portal accepts it.
  ipcMain.on("BulinsCredentials", (event, payload) =>
    bulins.captureCredentials(payload)
  );
  // The desktop account that just signed in. The stored 12-hour Bulins login
  // belongs to one account: a DIFFERENT account signing in clears it (and the
  // portal's cookies), so it must type the Bulins credentials again.
  ipcMain.handle("BulinsSetClientUser", (event, username) =>
    bulins.bindClientUser(username)
  );
  // The automatic login submitted the form; a return to the login page means
  // the stored pair is no longer accepted.
  ipcMain.on("BulinsAutoLoginStarted", () => bulins.noteAutoLoginStarted());
  // The portal's own .NET error, written to bulins-errors.log.
  ipcMain.on("BulinsPageError", (event, payload) => bulins.notePageError(payload));
  // An error the injected page caught itself (a script error, a number that
  // was not typed because it does not fit its box): shown in the error box.
  ipcMain.on("BulinsReportError", (event, payload) =>
    bulins.noteReportedError(payload)
  );
  // The worker dismissed one error (its "Dismiss" button in the error box).
  ipcMain.on("BulinsDismissError", (event, id) => bulins.dismissError(id));
  // A "ФАЙЛ ЗА ПРИНТИРАНЕ" link on the saved page: downloaded through the
  // session's manager, straight to the Desktop.
  ipcMain.on("BulinsViewDownload", (event, url) => bulins.download(url));
  // Sent from the "← Insurance" button injected into the Bulins page (top-left,
  // like the in-app form's own back button). The page is read once more before
  // it closes, exactly like the dashboard's BulinsClose.
  ipcMain.on("BulinsViewCloseRequest", () => {
    void bulins.closeWithScrape();
  });
};

// Print an image (data URL) by loading it in a visible window and sending it to
// the printer silently (see PrintOptionsFor). Used by the "printable picture"
// feature and by the per-file "Print" button for image attachments - the button
// stays the way to get another copy, and it does not ask for confirmation
// either.
//
// Resolves with `{ ok: true }` on success, or
// `{ ok: false, error, cancelled }` on failure/cancellation so the caller can
// surface a toast to the user.
function printImageDataUrl(dataUrl) {
  if (typeof dataUrl !== "string" || !dataUrl.startsWith("data:")) {
    console.error("[PrintImage] Invalid image data received (expected a data URL).");
    return Promise.resolve({ ok: false, error: "Invalid image data." });
  }

  let printWin;
  try {
    printWin = new BrowserWindow({
      width: 900,
      height: 700,
      center: true,
      show: false,
      skipTaskbar: true,
      title: "Print",
      // Background throttling off: an unfocused/occluded print window must keep
      // rendering the page while the print is prepared, or the output is blank.
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        backgroundThrottling: false,
      },
    });
  } catch (err) {
    console.error("[PrintImage] Failed to create the print window.", err);
    return Promise.resolve({ ok: false, error: "Failed to open the print window." });
  }

  // Shown without activation: the print is silent, so the window must not take
  // the keyboard focus (or a taskbar slot) away from the worker. It stays up
  // only while the image is prepared and handed to the printer.
  printWin.showInactive();

  return new Promise((resolve) => {
    let tempFile = "";
    let settled = false;
    let loadTimer = null;
    let printTimer = null;
    // Only prepare and print one job even if did-finish-load fires again.
    let preparingPrint = false;

    // Resolve exactly once and clean up (close the window + remove temp file).
    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (loadTimer) clearTimeout(loadTimer);
      if (printTimer) clearTimeout(printTimer);
      try {
        printWin.close();
      } catch (err) {
        console.error("[PrintImage] Error closing the print window.", err);
      }
      if (tempFile) {
        fs.promises.unlink(tempFile).catch((err) => {
          console.error("[PrintImage] Failed to remove temp file:", tempFile, err);
        });
      }
      LogPrint("[PrintImage]", `The picture ${PrintOutcomeText(result)}.`);
      resolve(result);
    };

    // Fail-safe: if the document never finishes loading, give up after a
    // bounded wait instead of leaving the renderer's print request hanging.
    loadTimer = setTimeout(() => {
      finish({ ok: false, error: "Timed out loading the document for printing." });
    }, PrintLoadTimeoutMs);

    printWin.webContents.on("did-finish-load", () => {
      clearTimeout(loadTimer);
      if (preparingPrint) return;
      preparingPrint = true;
      (async () => {
        try {
          // Printing before the image decodes produced white pages for large
          // scans, so wait for the <img> to be fully decoded first.
          const imageState = await WaitForImageDecode(printWin.webContents);
          if (settled) return;
          if (imageState === "error" || imageState === "missing") {
            console.error(`[PrintImage] The image could not be rendered (${imageState}).`);
            finish({ ok: false, error: "The image could not be rendered for printing." });
            return;
          }
          if (imageState === "timeout") {
            console.warn(
              "[PrintImage] The image did not finish decoding in time; continuing."
            );
          }
          await printDelay(PrintSettleAfterReadyMs);
          if (settled) return;

          // Never send a white page to the printer.
          const check = await CheckPrintableContent(
            printWin.webContents,
            "[PrintImage]",
            "image"
          );
          if (settled) return;
          if (check.state === "blank") {
            console.error("[PrintImage] Refusing to print: the page rendered blank.");
            finish({
              ok: false,
              error: "The image did not render (blank page), so nothing was printed.",
            });
            return;
          }
          if (check.state === "unknown") {
            console.warn("[PrintImage] Could not verify the print output; printing anyway.");
          }

          const printOptions = await PrintOptionsFor(printWin.webContents, "[PrintImage]");
          if (settled) return;
          // Only the fallback dialog needs to be brought to the foreground; a
          // silent print opens no dialog at all.
          if (printOptions.silent !== true) {
            BringPrintWindowToFront(printWin, "[PrintImage]", "the picture");
          }
          // Fail-safe: if print() never reports back, settle and clean up rather
          // than leaving a lingering print window behind.
          const silent = printOptions.silent === true;
          printTimer = setTimeout(() => {
            if (silent) {
              // Nothing is waiting for the worker: the image was already handed
              // to the spooler, so an unreported silent job counts as sent. It
              // can be printed again from the viewer/attachment Print button.
              console.warn(
                "[PrintImage] No print result reported; the job was already handed to the printer."
              );
              finish({ ok: true, unconfirmed: true });
              return;
            }
            finish({ ok: false, error: "Timed out waiting for the print dialog." });
          }, silent ? PrintSilentHandoffMs : PrintResultTimeoutMs);
          const result = printWin.webContents.print(printOptions, (success, failureReason) => {
            if (settled) return;
            if (success) {
              console.log("[PrintImage] Print job completed successfully.");
              finish({ ok: true });
            } else {
              const cancelled = /cancel/i.test(failureReason || "");
              const message = `[PrintImage] Print ${cancelled ? "cancelled" : "failed"}` +
                (failureReason ? `: ${failureReason}` : ".");
              if (cancelled) console.log(message);
              else console.error(message);
              finish({
                ok: false,
                cancelled,
                error: failureReason || (cancelled ? "Print cancelled." : "Print failed."),
              });
            }
          });
          // Newer Electron versions return a Promise from print() (and some may
          // stop invoking the callback). Handle both so a print is recorded as
          // a success or failure exactly once.
          if (result && typeof result.then === "function") {
            result.then(
              () => {
                if (settled) return;
                console.log("[PrintImage] Print job completed successfully (promise).");
                finish({ ok: true });
              },
              (err) => {
                if (settled) return;
                const message = String((err && err.message) || err);
                console.error("[PrintImage] print() promise rejected.", err);
                finish({ ok: false, cancelled: /cancel/i.test(message), error: message });
              }
            );
          }
        } catch (err) {
          console.error("[PrintImage] Exception while calling print().", err);
          finish({ ok: false, error: String(err) });
        }
      })();
    });

    printWin.webContents.on("did-fail-load", (e, errorCode, errorDescription) => {
      console.error(
        `[PrintImage] Failed to load the print document` +
        ` (${errorCode}${errorDescription ? ": " + errorDescription : ""}).`
      );
      finish({
        ok: false,
        error: errorDescription || "Failed to load the print document.",
      });
    });

    // Wrap the image in an HTML document so it fills the page and prints well.
    //
    // The document is written to a temp file and loaded with loadFile() instead
    // of navigating to a giant `data:` URL. Chromium caps navigation URLs at
    // 2 MB (url::kMaxURLChars), so a large base64 image used to make loadURL()
    // fail silently and the print never started — the print button looked like
    // it did nothing. loadFile() has no such limit, and the embedded
    // <img src="data:..."> is fetched as a subresource (exactly like the
    // on-screen viewer already does), so large images now print correctly.
    const html = `<!DOCTYPE html><html><head><meta charset="utf-8" />
  <title>Print</title>
  <style>
    html, body { margin: 0; padding: 0; }
    img { display: block; max-width: 100%; max-height: 100vh; margin: 0 auto; }
  </style></head>
  <body><img src="${dataUrl}" /></body></html>`;

    const dir = path.join(app.getPath("temp"), "insurance-print");
    tempFile = path.join(dir, `print-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.html`);

    (async () => {
      try {
        await fs.promises.mkdir(dir, { recursive: true });
        await fs.promises.writeFile(tempFile, html, "utf8");
      } catch (err) {
        console.error("[PrintImage] Failed to write the temp print document.", err);
        finish({ ok: false, error: "Failed to prepare the print document." });
        return;
      }

      try {
        await printWin.loadFile(tempFile);
      } catch (err) {
        console.error("[PrintImage] Failed to load the temp print document.", err);
        finish({ ok: false, error: String(err) });
      }
    })();
  });
}

ipcMain.handle("PrintImage", async (event, dataUrl) => {
  return printImageDataUrl(dataUrl);
});

// Pick a temp-file extension for a file the worker wants to print manually.
// Prefer the original file's extension; fall back from the MIME type; default
// to ".pdf" so policy PDFs (the common case) always print correctly.
function AttachmentPrintExt(filename, mimeType) {
  const name = String(filename || "");
  const dot = name.lastIndexOf(".");
  if (dot > -1 && dot < name.length - 1) {
    const ext = name.slice(dot).toLowerCase();
    if (/^\.[a-z0-9]{1,10}$/.test(ext)) return ext;
  }

  const mime = String(mimeType || "").toLowerCase();
  if (mime === "application/pdf") return ".pdf";
  if (mime === "image/png") return ".png";
  if (mime === "image/jpeg") return ".jpg";
  if (mime === "image/gif") return ".gif";
  if (mime === "image/webp") return ".webp";
  if (mime === "image/bmp") return ".bmp";
  return ".pdf";
}

// Print a single attached file on demand. The renderer shows a "Print" button
// next to each upload so the worker can manually print a paper copy even after
// the automatic Desktop print has already finished. The right-click menu and
// the attachment window's own Print button use this same path.
async function PrintAttachmentFile(file) {
  if (!file || typeof file.base64 !== "string" || !file.base64) {
    console.error("[PrintAttachment] Invalid attachment data received.");
    LogPrint("[PrintAttachment]", "Invalid attachment data received; nothing was printed.");
    return { ok: false, error: "Invalid attachment data." };
  }

  const filename = String(file.filename || "attachment");
  const mimeType = String(file.mimeType || "").toLowerCase();
  // The size proves the bytes actually reached the main process: a renderer that
  // prints a file it no longer holds is a different bug from a printer that
  // refuses the job.
  const approxKb = Math.round(((file.base64.length * 3) / 4) / 1024);
  LogPrint(
    "[PrintAttachment]",
    `Request for "${filename}" (${mimeType || "no type"}, ~${approxKb} KB).`
  );

  if (mimeType.startsWith("image/")) {
    return printImageDataUrl(`data:${file.mimeType};base64,${file.base64}`);
  }

  return PrintDocument(file.base64, filename, AttachmentPrintExt(filename, mimeType), "[PrintAttachment]");
}

ipcMain.handle("PrintAttachment", async (event, file) => PrintAttachmentFile(file));

// Open an image (data URL) with the system's default image viewer, i.e.
// outside of the Electron window. The data is written to a temp file with the
// correct extension and then handed off to the OS via shell.openPath().
ipcMain.on("OpenImageExternal", (event, dataUrl) => {
  if (typeof dataUrl !== "string" || !dataUrl.startsWith("data:")) {
    console.error("[OpenImageExternal] Invalid image data received (expected a data URL).");
    return;
  }

  const comma = dataUrl.indexOf(",");
  if (comma === -1) {
    console.error("[OpenImageExternal] Malformed data URL (missing comma separator).");
    return;
  }

  const header = dataUrl.slice(0, comma);
  const payload = dataUrl.slice(comma + 1);

  const mimeMatch = header.match(/^data:([^;]+)/);
  const mimeType = mimeMatch ? mimeMatch[1] : "image/png";

  // Map the MIME type to a file extension. Falls back to .png.
  const MIME_EXT = {
    "image/jpeg": ".jpg",
    "image/png": ".png",
    "image/gif": ".gif",
    "image/webp": ".webp",
    "image/bmp": ".bmp",
    "image/svg+xml": ".svg",
  };
  const ext = MIME_EXT[mimeType] || ".png";

  let buffer;
  try {
    buffer = Buffer.from(payload, "base64");
  } catch (err) {
    console.error("[OpenImageExternal] Failed to decode base64 image data.", err);
    return;
  }

  const dir = path.join(app.getPath("temp"), "insurance-viewer");
  fs.mkdir(dir, { recursive: true }, (err) => {
    if (err) {
      console.error("[OpenImageExternal] Failed to create temp directory:", err);
      return;
    }

    const filePath = path.join(dir, `image-${Date.now()}${ext}`);
    fs.writeFile(filePath, buffer, (writeErr) => {
      if (writeErr) {
        console.error("[OpenImageExternal] Failed to write temp image file:", writeErr);
        return;
      }
      shell.openPath(filePath).catch((err) => {
        console.error("[OpenImageExternal] Could not open the image externally:", err);
      });
    });
  });
});

// Open any email attachment (PDF, Word, Excel, …) with the system's default
// application. The bytes are written to a temp file that keeps the original
// (sanitized) file name and extension, so the OS picks the right program.
function OpenAttachmentFileExternally(file) {
  if (!file || typeof file.base64 !== "string" || !file.base64) {
    console.error("[OpenAttachmentExternal] Invalid attachment data received.");
    return;
  }

  let name = String(file.filename || "attachment")
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")
    .replace(/[. ]+$/, "")
    .trim();
  if (!name || name === "." || name === "..") name = "attachment";
  if (!path.extname(name) && file.mimeType === "application/pdf") name += ".pdf";

  let buffer;
  try {
    buffer = Buffer.from(file.base64, "base64");
  } catch (err) {
    console.error("[OpenAttachmentExternal] Failed to decode base64 data.", err);
    return;
  }

  // A fresh sub-folder per open keeps the original file name without
  // colliding with (or overwriting) a file that is still open elsewhere.
  const dir = path.join(
    app.getPath("temp"),
    "insurance-attachments",
    String(Date.now())
  );
  fs.mkdir(dir, { recursive: true }, (err) => {
    if (err) {
      console.error("[OpenAttachmentExternal] Failed to create temp directory:", err);
      return;
    }
    const filePath = path.join(dir, name);
    fs.writeFile(filePath, buffer, (writeErr) => {
      if (writeErr) {
        console.error("[OpenAttachmentExternal] Failed to write temp file:", writeErr);
        return;
      }
      shell.openPath(filePath).then((errorMessage) => {
        if (errorMessage) {
          console.error("[OpenAttachmentExternal] Could not open the file:", errorMessage);
        }
      });
    });
  });
}

ipcMain.on("OpenAttachmentExternal", (event, file) =>
  OpenAttachmentFileExternally(file)
);

// ---------------------------------------------------------------------------
// Certificate window (the file printed before Bulins opens)
// ---------------------------------------------------------------------------
// Bulins covers the whole main window with its WebContentsView, so the
// registration certificate the worker just printed would be out of sight
// exactly while its vehicle details are typed into the portal. It is shown in
// its own ordinary window instead: no parent and no always-on-top, so the
// worker places it beside the portal themselves - and it remembers that place
// and size for the next certificate and the next start of the app.
const CertificateWindowStateFile = () =>
  path.join(app.getPath("userData"), "certificate-window.json");

let certificateWindow = null;
// The document the window is showing; removed when it is replaced or closed.
let certificateTempFile = "";
// The opening placement is not the worker's own choice, so only the move/resize
// events that happen after the window is up are saved.
let certificateBoundsReady = false;
let certificateBoundsTimer = null;

/** The remembered rect, or null when there is none (or it is unusable). */
function ReadCertificateWindowState() {
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(CertificateWindowStateFile(), "utf8"));
  } catch (err) {
    if (err && err.code !== "ENOENT") {
      console.error("[CertificateWindow] Could not read the saved window state:", err);
    }
    return null;
  }
  if (!raw || typeof raw !== "object") return null;

  const bounds = {
    x: Number(raw.x),
    y: Number(raw.y),
    width: Number(raw.width),
    height: Number(raw.height),
  };
  if (![bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isFinite)) {
    return null;
  }
  if (bounds.width < 320 || bounds.height < 320) return null;

  // The monitor the worker used may be gone (unplugged, another desk): a rect
  // that touches no display at all falls back to the default beside the app.
  const visible = screen.getAllDisplays().some((display) => {
    const area = display.workArea;
    return (
      bounds.x < area.x + area.width &&
      bounds.x + bounds.width > area.x &&
      bounds.y < area.y + area.height &&
      bounds.y + bounds.height > area.y
    );
  });
  if (!visible) return null;

  return { bounds, maximized: raw.maximized === true };
}

/** Pull a remembered rect fully onto the display it belongs to. */
function ClampCertificateBounds(bounds) {
  const area = screen.getDisplayMatching(bounds).workArea;
  const width = Math.max(320, Math.min(Math.round(bounds.width), area.width));
  const height = Math.max(320, Math.min(Math.round(bounds.height), area.height));
  return {
    x: Math.max(area.x, Math.min(Math.round(bounds.x), area.x + area.width - width)),
    y: Math.max(area.y, Math.min(Math.round(bounds.y), area.y + area.height - height)),
    width,
    height,
  };
}

/** The first certificate opens beside the app, never on top of the portal. */
function DefaultCertificateBounds() {
  const base = win && !win.isDestroyed() ? win.getBounds() : null;
  const area = screen.getDisplayMatching(
    base || screen.getPrimaryDisplay().bounds
  ).workArea;
  const width = Math.min(560, Math.max(360, Math.round(area.width * 0.32)));
  const height = Math.max(
    320,
    Math.min(area.height - 24, (base ? base.height : area.height) - 24)
  );

  let x = base ? base.x + base.width + 12 : area.x + area.width - width - 12;
  if (x + width > area.x + area.width) x = area.x + area.width - width - 12;
  x = Math.max(area.x + 12, x);

  let y = base ? base.y : area.y + 12;
  y = Math.max(area.y + 12, Math.min(y, area.y + area.height - height - 12));

  return { x: Math.round(x), y: Math.round(y), width, height };
}

/** Write the window's current place/size to disk (tiny file, so sync is fine). */
function SaveCertificateWindowState(target) {
  const w = target && !target.isDestroyed() ? target : certificateWindow;
  if (!w || w.isDestroyed()) return;
  let state;
  try {
    const bounds = w.getNormalBounds();
    state = {
      x: Math.round(bounds.x),
      y: Math.round(bounds.y),
      width: Math.round(bounds.width),
      height: Math.round(bounds.height),
      maximized: w.isMaximized(),
    };
  } catch (err) {
    console.error("[CertificateWindow] Could not read the window bounds:", err);
    return;
  }
  try {
    fs.writeFileSync(
      CertificateWindowStateFile(),
      JSON.stringify(state, null, 2),
      "utf8"
    );
  } catch (err) {
    console.error("[CertificateWindow] Could not save the window state:", err);
  }
}

function ScheduleCertificateWindowStateSave() {
  if (!certificateBoundsReady) return;
  if (certificateBoundsTimer) clearTimeout(certificateBoundsTimer);
  certificateBoundsTimer = setTimeout(() => {
    certificateBoundsTimer = null;
    SaveCertificateWindowState();
  }, 500);
}

function RemoveCertificateTempFile() {
  const file = certificateTempFile;
  certificateTempFile = "";
  if (!file) return;
  fs.promises.unlink(file).catch((err) => {
    if (err && err.code !== "ENOENT") {
      console.error("[CertificateWindow] Could not remove the temp file:", err);
    }
  });
}

/**
 * Close the window and forget the file. Called when the form page is left
 * (LoadPage), when the main window closes and when the app quits - a normal
 * window that stayed behind would otherwise keep the app alive on its own.
 */
function CloseCertificateWindow() {
  if (certificateBoundsTimer) {
    clearTimeout(certificateBoundsTimer);
    certificateBoundsTimer = null;
  }
  const w = certificateWindow;
  certificateWindow = null;
  certificateBoundsReady = false;
  if (w && !w.isDestroyed()) {
    SaveCertificateWindowState(w);
    try {
      w.destroy();
    } catch (err) {
      console.error("[CertificateWindow] Could not close the window:", err);
    }
  }
  RemoveCertificateTempFile();
}

/** HTML-escape a value that goes into the image window's document. */
const EscapeImageWindowHtml = (text) =>
  String(text == null ? "" : text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

/**
 * The page a picture window shows: a toolbar (zoom / fit / rotate / print) and
 * a scrollable stage whose picture is sized in real pixels, so zooming grows
 * the scrollable area and the picture can be dragged with the mouse. Shared by
 * the certificate window and by the attachment windows, so both behave the
 * same. Rotations are always rendered from the original picture, so repeated
 * quarter turns never degrade its quality.
 * PDFs are loaded as themselves and keep Chromium's own viewer.
 */
function ImageWindowHtml(payload) {
  const source = payload && typeof payload === "object" ? payload : {};
  const title = EscapeImageWindowHtml(
    source.filename || source.title || "Image"
  );
  const labels =
    source.labels && typeof source.labels === "object" ? source.labels : {};
  const label = (key, fallback) => {
    const value = labels[key];
    return EscapeImageWindowHtml(
      typeof value === "string" && value ? value : fallback
    );
  };
  const mime =
    typeof source.mimeType === "string" && source.mimeType.startsWith("image/")
      ? source.mimeType
      : "image/png";
  const dataUrl = `data:${mime};base64,${source.base64 || ""}`;
  const printButton =
    source.showPrint === true
      ? `<button id="print" type="button" title="${label("print", "Print")}">🖨</button>`
      : "";

  return `<!DOCTYPE html><html><head><meta charset="utf-8" />
<title>${title}</title>
<style>
  html, body { margin: 0; height: 100%; background: #24262b; color: #e8ecf3;
    font: 13px system-ui, -apple-system, "Segoe UI", sans-serif; }
  body { display: flex; flex-direction: column; height: 100vh; overflow: hidden; }
  #bar { display: flex; align-items: center; gap: 6px; padding: 6px 10px;
    background: #1e222a; border-bottom: 1px solid #3a4250; flex: 0 0 auto; }
  #bar button { min-width: 34px; height: 28px; padding: 0 8px;
    border: 1px solid #3a4250; border-radius: 6px; background: #2a303a;
    color: #e8ecf3; font-size: 14px; line-height: 1; cursor: pointer; }
  #bar button:hover { background: #333b48; }
  #bar button:disabled { opacity: .55; cursor: default; }
  #name { margin-left: auto; overflow: hidden; text-overflow: ellipsis;
    white-space: nowrap; color: #9aa3b2; }
  #stage { position: relative; flex: 1 1 auto; min-height: 0; overflow: auto;
    padding: 12px; box-sizing: border-box; touch-action: none; }
  #stage.scrollable { cursor: grab; }
  #stage.scrollable.dragging { cursor: grabbing; }
  #canvas { display: flex; align-items: center; justify-content: center;
    width: max-content; height: max-content;
    min-width: 100%; min-height: 100%; box-sizing: border-box; }
  #pic { display: block; max-width: none; max-height: none;
    user-select: none; -webkit-user-drag: none; }
</style></head>
<body>
  <div id="bar">
    <button id="out" type="button" title="${label("zoomOut", "Zoom out")}">−</button>
    <button id="pct" type="button" title="${label("resetZoom", "Reset zoom")}">100%</button>
    <button id="in" type="button" title="${label("zoomIn", "Zoom in")}">+</button>
    <button id="fit" type="button" title="${label("fit", "Fit")}">⤢</button>
    <button id="rotL" type="button" title="${label("rotateLeft", "Rotate left")}">⟲</button>
    <button id="rotR" type="button" title="${label("rotateRight", "Rotate right")}">⟳</button>
    ${printButton}
    <span id="name">${title}</span>
  </div>
  <div id="stage"><div id="canvas"><img id="pic" alt="${title}" draggable="false" src="${dataUrl}" /></div></div>
  <script>  (() => {
    var stage = document.getElementById("stage");
    var pic = document.getElementById("pic");
    var pct = document.getElementById("pct");
    var printBtn = document.getElementById("print");
    var scale = 1, fit = 1, naturalW = 0, naturalH = 0, drag = null;
    // The picture as it was opened (rotations always start from it) and the
    // quarter turn currently shown (0 / 90 / 180 / 270). The token ignores a
    // slow, stale rotation when the button is clicked rapidly.
    var originalSrc = pic.getAttribute("src") || "";
    var rotation = 0, rotateToken = 0;

    var stageBox = function () {
      var style = window.getComputedStyle(stage);
      var padX = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
      var padY = (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0);
      return {
        width: Math.max(0, stage.clientWidth - padX),
        height: Math.max(0, stage.clientHeight - padY)
      };
    };
    var computeFit = function () {
      if (!naturalW || !naturalH) return 1;
      var box = stageBox();
      if (!box.width || !box.height) return 1;
      var value = Math.min(box.width / naturalW, box.height / naturalH, 1);
      return value > 0 ? value : 1;
    };
    var percent = function () {
      if (pct) pct.textContent = Math.round(fit * scale * 100) + "%";
    };
    var apply = function (anchor) {
      var oldW = pic.offsetWidth, oldH = pic.offsetHeight;
      if (naturalW && naturalH) {
        var width = Math.max(1, Math.round(naturalW * fit * scale));
        var height = Math.max(1, Math.round(naturalH * fit * scale));
        pic.style.width = width + "px";
        pic.style.height = height + "px";
      }
      percent();
      var newW = pic.offsetWidth, newH = pic.offsetHeight;
      if (anchor && oldW && oldH && newW && newH) {
        stage.scrollLeft = (stage.scrollLeft + anchor.x) * (newW / oldW) - anchor.x;
        stage.scrollTop = (stage.scrollTop + anchor.y) * (newH / oldH) - anchor.y;
      }
      // Ask the scrolling stage, not the picture: the padding and the canvas
      // count too, and a picture only slightly larger than the visible area
      // must still be draggable.
      stage.classList.toggle(
        "scrollable",
        stage.scrollWidth > stage.clientWidth ||
          stage.scrollHeight > stage.clientHeight
      );
    };
    var center = function () {
      return { x: stage.clientWidth / 2, y: stage.clientHeight / 2 };
    };
    var zoom = function (delta, anchor) {
      scale = Math.max(0.1, Math.min(8, Math.round((scale + delta) * 100) / 100));
      apply(anchor);
    };
    var refit = function () {
      scale = 1;
      fit = computeFit();
      apply(center());
    };
    var loadImage = function (src) {
      return new Promise(function (resolve, reject) {
        var img = new Image();
        img.onload = function () { resolve(img); };
        img.onerror = function () { reject(new Error("Failed to load image for rotation.")); };
        img.src = src;
      });
    };
    // Produce a data URL of the source rotated clockwise by degrees (0/90/180/270).
    // Keeps JPEG/WebP (high quality) to avoid huge PNG re-encodes of photos.
    var rotateSource = function (src, degrees) {
      return loadImage(src).then(function (img) {
        var w = img.naturalWidth, h = img.naturalHeight;
        var quarter = degrees === 90 || degrees === 270;
        var canvas = document.createElement("canvas");
        canvas.width = quarter ? h : w;
        canvas.height = quarter ? w : h;
        var ctx = canvas.getContext("2d");
        ctx.translate(canvas.width / 2, canvas.height / 2);
        ctx.rotate((degrees * Math.PI) / 180);
        ctx.drawImage(img, -w / 2, -h / 2);
        var match = /^data:([^;,]+)/.exec(src);
        var mime = match ? match[1].toLowerCase() : "";
        if (mime === "image/jpeg" || mime === "image/jpg") {
          return canvas.toDataURL("image/jpeg", 0.95);
        }
        if (mime === "image/webp") {
          return canvas.toDataURL("image/webp", 0.95);
        }
        return canvas.toDataURL("image/png");
      });
    };
    // Turn the picture by delta degrees (+90 = right, -90 = left). Back at 0
    // the untouched original is shown again. The picture's load event measures
    // the new width/height and refits it to whatever orientation it ended in.
    var rotate = function (delta) {
      if (!originalSrc) return;
      rotation = (((rotation + delta) % 360) + 360) % 360;
      var token = ++rotateToken;
      if (rotation === 0) {
        pic.src = originalSrc;
        return;
      }
      rotateSource(originalSrc, rotation)
        .then(function (turned) {
          if (token !== rotateToken) return;
          pic.src = turned;
        })
        .catch(function () {});
    };
    pic.addEventListener("load", function () {
      naturalW = pic.naturalWidth || 0;
      naturalH = pic.naturalHeight || 0;
      fit = computeFit();
      apply();
    });
    if (pic.complete && pic.naturalWidth) {
      naturalW = pic.naturalWidth;
      naturalH = pic.naturalHeight;
      fit = computeFit();
      apply();
    }
    document.getElementById("in").addEventListener("click", function () {
      zoom(0.25, center());
    });
    document.getElementById("out").addEventListener("click", function () {
      zoom(-0.25, center());
    });
    if (pct) pct.addEventListener("click", refit);
    var fitBtn = document.getElementById("fit");
    if (fitBtn) fitBtn.addEventListener("click", refit);
    var rotL = document.getElementById("rotL");
    if (rotL) rotL.addEventListener("click", function () { rotate(-90); });
    var rotR = document.getElementById("rotR");
    if (rotR) rotR.addEventListener("click", function () { rotate(90); });
    // The wheel zooms around the pointer, like an ordinary picture viewer.
    stage.addEventListener("wheel", function (event) {
      event.preventDefault();
      var box = stage.getBoundingClientRect();
      zoom(event.deltaY < 0 ? 0.25 : -0.25, {
        x: event.clientX - box.left,
        y: event.clientY - box.top
      });
    }, { passive: false });
    // Dragging pans the picture once it is bigger than the stage; pointer
    // capture keeps a fast drag panning even outside the stage.
    stage.addEventListener("pointerdown", function (event) {
      if (event.button !== 0) return;
      if (!stage.classList.contains("scrollable")) return;
      drag = {
        id: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        left: stage.scrollLeft,
        top: stage.scrollTop
      };
      stage.setPointerCapture(event.pointerId);
      stage.classList.add("dragging");
      event.preventDefault();
    });
    stage.addEventListener("pointermove", function (event) {
      if (!drag || drag.id !== event.pointerId) return;
      stage.scrollLeft = drag.left - (event.clientX - drag.x);
      stage.scrollTop = drag.top - (event.clientY - drag.y);
    });
    var endDrag = function (event) {
      if (!drag || drag.id !== event.pointerId) return;
      if (stage.hasPointerCapture(event.pointerId)) {
        stage.releasePointerCapture(event.pointerId);
      }
      drag = null;
      stage.classList.remove("dragging");
    };
    stage.addEventListener("pointerup", endDrag);
    stage.addEventListener("pointercancel", endDrag);
    window.addEventListener("resize", function () {
      fit = computeFit();
      apply();
    });
    window.addEventListener("keydown", function (event) {
      if (event.key === "+" || event.key === "=") {
        zoom(0.25, center());
        event.preventDefault();
      } else if (event.key === "-") {
        zoom(-0.25, center());
        event.preventDefault();
      } else if (event.key === "0") {
        refit();
        event.preventDefault();
      }
    });
    // The attachment windows carry a Print button (they have a preload); the
    // certificate window is a reading aid only and shows no button.
    if (printBtn) {
      printBtn.addEventListener("click", function () {
        if (!window.attachmentView || typeof window.attachmentView.print !== "function") {
          return;
        }
        printBtn.disabled = true;
        // A rotated picture prints the way the worker sees it; an untouched
        // picture (or a PDF) goes through the original file.
        Promise.resolve(
          rotation
            ? window.attachmentView.print(pic.src)
            : window.attachmentView.print()
        )
          .catch(function () {})
          .finally(function () {
            printBtn.disabled = false;
          });
      });
    }
  })();</script>
</body></html>`;
}


/**
 * Write the certificate to a temp file the window can load: a PDF as itself,
 * a picture inside the shared zoom/pan page. A large data URL in the navigation
 * itself hits Chromium's 2 MB URL cap (the same reason printImageDataUrl wraps
 * its picture in a temp document), and the wrapper lets the title carry the
 * name.
 */
async function WriteCertificateContent(payload) {
  const dir = path.join(app.getPath("temp"), "insurance-certificate");
  await fs.promises.mkdir(dir, { recursive: true });
  const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const filename = String(payload.filename || "certificate");
  const mimeType = String(payload.mimeType || "").toLowerCase();
  const isPdf =
    mimeType === "application/pdf" ||
    path.extname(filename).toLowerCase() === ".pdf";

  if (isPdf) {
    const file = path.join(dir, `certificate-${id}.pdf`);
    await fs.promises.writeFile(file, Buffer.from(payload.base64, "base64"));
    return file;
  }

  const mime = mimeType.startsWith("image/") ? mimeType : "image/png";
  const file = path.join(dir, `certificate-${id}.html`);
  const html = ImageWindowHtml({
    filename,
    mimeType: mime,
    base64: payload.base64,
    labels: payload.labels,
    showPrint: false,
  });
  await fs.promises.writeFile(file, html, "utf8");
  return file;
}

/**
 * Show the certificate in its own window: one window, reused for the next
 * certificate, at the place and size the worker left it. Returns
 * `{ ok: true }` or `{ ok: false, error }`; the caller never waits on it.
 */
async function ShowCertificateWindow(payload) {
  if (!payload || typeof payload.base64 !== "string" || !payload.base64) {
    return { ok: false, error: "Invalid certificate data." };
  }

  let file = "";
  try {
    file = await WriteCertificateContent(payload);
  } catch (err) {
    console.error("[CertificateWindow] Could not prepare the certificate:", err);
    return { ok: false, error: "Could not prepare the certificate." };
  }

  let w =
    certificateWindow && !certificateWindow.isDestroyed()
      ? certificateWindow
      : null;
  let restoreMaximized = false;

  if (!w) {
    const saved = ReadCertificateWindowState();
    const bounds = saved
      ? ClampCertificateBounds(saved.bounds)
      : DefaultCertificateBounds();
    restoreMaximized = Boolean(saved && saved.maximized);
    try {
      // An ordinary window: no parent, no always-on-top. It also gets a
      // taskbar entry, so it can be brought back after the portal covered it.
      w = new BrowserWindow({
        ...bounds,
        show: false,
        minWidth: 320,
        minHeight: 320,
        title: String(payload.filename || payload.title || "Certificate"),
        webPreferences: {
          sandbox: true,
          contextIsolation: true,
          backgroundThrottling: false,
        },
      });
    } catch (err) {
      console.error("[CertificateWindow] Could not create the window:", err);
      fs.promises.unlink(file).catch(() => {});
      return { ok: false, error: "Could not open the certificate window." };
    }
    certificateWindow = w;
    certificateBoundsReady = false;
    // A certificate window is a pop-up window of the app too: right-click
    // offers Copy (text of a PDF, or the picture itself) and Ctrl+C copies the
    // selection, exactly like the main window.
    w.webContents.on("context-menu", (_event, params) => {
      ShowContextMenu(w, params);
    });
    EnableCopyShortcut(w);
    w.on("move", ScheduleCertificateWindowStateSave);
    w.on("resize", ScheduleCertificateWindowStateSave);
    w.on("maximize", ScheduleCertificateWindowStateSave);
    w.on("unmaximize", ScheduleCertificateWindowStateSave);
    w.on("close", () => SaveCertificateWindowState(w));
    w.on("closed", () => {
      if (certificateWindow === w) certificateWindow = null;
      certificateBoundsReady = false;
      RemoveCertificateTempFile();
    });
  }

  const previous = certificateTempFile;
  certificateTempFile = file;
  try {
    await w.loadFile(file);
  } catch (err) {
    certificateTempFile = previous;
    fs.promises.unlink(file).catch(() => {});
    console.error("[CertificateWindow] Could not load the certificate:", err);
    return { ok: false, error: String((err && err.message) || err) };
  }
  if (previous && previous !== file) {
    fs.promises.unlink(previous).catch(() => {});
  }

  try {
    w.setTitle(String(payload.filename || payload.title || "Certificate"));
    if (restoreMaximized) w.maximize();
    if (w.isMinimized()) w.restore();
    // Shown without activation: the worker keeps typing in the portal.
    w.showInactive();
  } catch (err) {
    console.error("[CertificateWindow] The window was closed while loading:", err);
    return { ok: false, error: "The certificate window was closed." };
  }
  certificateBoundsReady = true;

  const approxKb = Math.round(((payload.base64.length * 3) / 4) / 1024);
  console.log(
    `[CertificateWindow] showing "${payload.filename || "certificate"}" (~${approxKb} KB).`
  );
  return { ok: true };
}

ipcMain.handle("ShowCertificateWindow", async (event, payload) => {
  try {
    return await ShowCertificateWindow(payload);
  } catch (err) {
    console.error("[CertificateWindow] Failed to show the certificate:", err);
    return { ok: false, error: String((err && err.message) || err) };
  }
});

// ---------------------------------------------------------------------------
// Flow-info window (the email/request text, the portal rows and the tick)
// ---------------------------------------------------------------------------
// The Bulins view covers the form, so the email a worker is answering - or the
// broker request they are filling in - would be out of sight. A small ordinary
// window shows its title and latest description, the rows the portal is being
// filled with (✓ typed / • not), the office's non-Turk tick and the panel's
// "Fill again" / "Clear filled": no parent, no always-on-top, placed where the
// worker left it. An email and a request share it; a walk-in keeps its panel on
// the portal page instead (folded unless the insurance came from a scan).
const EmailInfoWindowStateFile = () =>
  path.join(app.getPath("userData"), "email-info-window.json");

// The window's two buttons call back into the portal page (see
// BulinsController.overlayAction).
const InfoWindowPreloadPath = path.join(
  app.getAppPath(),
  "renderer",
  "infoWindowPreload.js"
);

let emailInfoWindow = null;
let emailInfoTempFile = "";
let emailInfoBoundsReady = false;
let emailInfoBoundsTimer = null;
let emailInfoLang = "bg";

function ReadEmailInfoWindowState() {
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(EmailInfoWindowStateFile(), "utf8"));
  } catch (err) {
    if (err && err.code !== "ENOENT") {
      console.error("[EmailInfoWindow] Could not read the saved window state:", err);
    }
    return null;
  }
  if (!raw || typeof raw !== "object") return null;
  const bounds = {
    x: Number(raw.x),
    y: Number(raw.y),
    width: Number(raw.width),
    height: Number(raw.height),
  };
  if (![bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isFinite)) {
    return null;
  }
  if (bounds.width < 320 || bounds.height < 240) return null;
  const visible = screen.getAllDisplays().some((display) => {
    const area = display.workArea;
    return (
      bounds.x < area.x + area.width &&
      bounds.x + bounds.width > area.x &&
      bounds.y < area.y + area.height &&
      bounds.y + bounds.height > area.y
    );
  });
  if (!visible) return null;
  return { bounds, maximized: raw.maximized === true };
}

function ClampEmailInfoBounds(bounds) {
  const area = screen.getDisplayMatching(bounds).workArea;
  const width = Math.max(320, Math.min(Math.round(bounds.width), area.width));
  const height = Math.max(240, Math.min(Math.round(bounds.height), area.height));
  return {
    x: Math.max(area.x, Math.min(Math.round(bounds.x), area.x + area.width - width)),
    y: Math.max(area.y, Math.min(Math.round(bounds.y), area.y + area.height - height)),
    width,
    height,
  };
}

/** The first email window opens on the LEFT of the app (the certificate uses
 * the right), so the two can be read together. */
function DefaultEmailInfoBounds() {
  const base = win && !win.isDestroyed() ? win.getBounds() : null;
  const area = screen.getDisplayMatching(
    base || screen.getPrimaryDisplay().bounds
  ).workArea;
  const width = Math.min(560, Math.max(360, Math.round(area.width * 0.3)));
  const height = Math.max(
    240,
    Math.min(area.height - 24, (base ? base.height : area.height) - 24)
  );

  let x = base ? base.x - width - 12 : area.x + 12;
  if (x < area.x + 12) {
    // No room on the left: use the right side but offset from the certificate.
    x = base ? base.x + base.width + 12 : area.x + area.width - width - 12;
  }
  x = Math.max(area.x + 12, Math.min(x, area.x + area.width - width - 12));

  let y = base ? base.y : area.y + 12;
  y = Math.max(area.y + 12, Math.min(y, area.y + area.height - height - 12));
  return { x: Math.round(x), y: Math.round(y), width, height };
}

function SaveEmailInfoWindowState(target) {
  const w = target && !target.isDestroyed() ? target : emailInfoWindow;
  if (!w || w.isDestroyed()) return;
  let state;
  try {
    const bounds = w.getNormalBounds();
    state = {
      x: Math.round(bounds.x),
      y: Math.round(bounds.y),
      width: Math.round(bounds.width),
      height: Math.round(bounds.height),
      maximized: w.isMaximized(),
    };
  } catch (err) {
    console.error("[EmailInfoWindow] Could not read the window bounds:", err);
    return;
  }
  try {
    fs.writeFileSync(
      EmailInfoWindowStateFile(),
      JSON.stringify(state, null, 2),
      "utf8"
    );
  } catch (err) {
    console.error("[EmailInfoWindow] Could not save the window state:", err);
  }
}

function ScheduleEmailInfoWindowStateSave() {
  if (!emailInfoBoundsReady) return;
  if (emailInfoBoundsTimer) clearTimeout(emailInfoBoundsTimer);
  emailInfoBoundsTimer = setTimeout(() => {
    emailInfoBoundsTimer = null;
    SaveEmailInfoWindowState();
  }, 500);
}

function RemoveEmailInfoTempFile() {
  const file = emailInfoTempFile;
  emailInfoTempFile = "";
  if (!file) return;
  fs.promises.unlink(file).catch((err) => {
    if (err && err.code !== "ENOENT") {
      console.error("[EmailInfoWindow] Could not remove the temp file:", err);
    }
  });
}

function CloseEmailInfoWindow() {
  if (emailInfoBoundsTimer) {
    clearTimeout(emailInfoBoundsTimer);
    emailInfoBoundsTimer = null;
  }
  const w = emailInfoWindow;
  emailInfoWindow = null;
  emailInfoBoundsReady = false;
  if (w && !w.isDestroyed()) {
    SaveEmailInfoWindowState(w);
    try {
      w.destroy();
    } catch (err) {
      console.error("[EmailInfoWindow] Could not close the window:", err);
    }
  }
  RemoveEmailInfoTempFile();
}

// The right-click menu of the read-only window: ONLY the selected text can be
// copied. There is deliberately no "Copy title/body" or "select all" item.
function ShowEmailInfoContextMenu(targetWin, params) {
  if (!targetWin || targetWin.isDestroyed()) return;
  const labels = CONTEXT_MENU_LABELS[emailInfoLang] || CONTEXT_MENU_LABELS.bg;
  const hasSelection = Boolean(
    params && params.selectionText && String(params.selectionText).trim()
  );
  const menu = Menu.buildFromTemplate([
    {
      label: labels.copy,
      role: "copy",
      accelerator: "CmdOrCtrl+C",
      enabled: hasSelection,
    },
  ]);
  menu.popup({
    window: targetWin,
    x: params && Number.isFinite(params.x) ? params.x : undefined,
    y: params && Number.isFinite(params.y) ? params.y : undefined,
  });
}

// Push the page's current ✓/• marks and non-Turk tick into the flow-info
// window, so it mirrors the panel the email/request flows no longer draw. A
// window the worker closed is simply skipped.
function SendBulinsInfoState(state) {
  const w = emailInfoWindow;
  if (!w || w.isDestroyed()) return;
  try {
    w.webContents.send("BulinsInfoState", state);
  } catch (err) {
    console.error("[FlowInfoWindow] Could not update the window:", err);
  }
}

async function ShowEmailInfoWindow(payload) {
  const source = payload && typeof payload === "object" ? payload : {};
  const title = String(source.title || "Email").slice(0, 500);
  const body = String(source.body || "").slice(0, 200000);
  // The portal rows are a checklist, never a document: cap what a page can ask
  // to show.
  const rows = Array.isArray(source.rows) ? source.rows.slice(0, 80) : [];
  emailInfoLang = source.lang === "en" ? "en" : "bg";

  let file = "";
  try {
    const dir = path.join(app.getPath("temp"), "insurance-email-info");
    await fs.promises.mkdir(dir, { recursive: true });
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    file = path.join(dir, `email-${id}.html`);
    await fs.promises.writeFile(
      file,
      emailInfoWindowHtml({ ...source, rows, title, body }),
      "utf8"
    );
  } catch (err) {
    console.error("[EmailInfoWindow] Could not prepare the email page:", err);
    return { ok: false, error: "Could not prepare the email page." };
  }

  let w =
    emailInfoWindow && !emailInfoWindow.isDestroyed() ? emailInfoWindow : null;
  let restoreMaximized = false;
  if (!w) {
    const saved = ReadEmailInfoWindowState();
    const bounds = saved
      ? ClampEmailInfoBounds(saved.bounds)
      : DefaultEmailInfoBounds();
    restoreMaximized = Boolean(saved && saved.maximized);
    try {
      w = new BrowserWindow({
        ...bounds,
        show: false,
        minWidth: 320,
        minHeight: 240,
        title,
        webPreferences: {
          sandbox: true,
          contextIsolation: true,
          preload: InfoWindowPreloadPath,
          backgroundThrottling: false,
        },
      });
    } catch (err) {
      console.error("[EmailInfoWindow] Could not create the window:", err);
      fs.promises.unlink(file).catch(() => {});
      return { ok: false, error: "Could not open the email window." };
    }
    emailInfoWindow = w;
    emailInfoBoundsReady = false;
    w.webContents.on("context-menu", (_event, params) =>
      ShowEmailInfoContextMenu(w, params)
    );
    // Ctrl+C copies the selected text here too (see EnableCopyShortcut).
    EnableCopyShortcut(w);
    w.on("move", ScheduleEmailInfoWindowStateSave);
    w.on("resize", ScheduleEmailInfoWindowStateSave);
    w.on("maximize", ScheduleEmailInfoWindowStateSave);
    w.on("unmaximize", ScheduleEmailInfoWindowStateSave);
    w.on("close", () => SaveEmailInfoWindowState(w));
    w.on("closed", () => {
      if (emailInfoWindow === w) emailInfoWindow = null;
      emailInfoBoundsReady = false;
      RemoveEmailInfoTempFile();
    });
  }

  const previous = emailInfoTempFile;
  emailInfoTempFile = file;
  try {
    await w.loadFile(file);
  } catch (err) {
    emailInfoTempFile = previous;
    fs.promises.unlink(file).catch(() => {});
    console.error("[EmailInfoWindow] Could not load the email page:", err);
    return { ok: false, error: String((err && err.message) || err) };
  }
  if (previous && previous !== file) {
    fs.promises.unlink(previous).catch(() => {});
  }

  try {
    w.setTitle(title);
    if (restoreMaximized) w.maximize();
    if (w.isMinimized()) w.restore();
    // Shown without activation: the worker keeps typing in the portal.
    w.showInactive();
  } catch (err) {
    console.error("[EmailInfoWindow] The window was closed while loading:", err);
    return { ok: false, error: "The email window was closed." };
  }
  emailInfoBoundsReady = true;
  return { ok: true };
}

ipcMain.handle("ShowEmailInfoWindow", async (event, payload) => {
  try {
    return await ShowEmailInfoWindow(payload);
  } catch (err) {
    console.error("[EmailInfoWindow] Failed to show the email:", err);
    return { ok: false, error: String((err && err.message) || err) };
  }
});

// ---------------------------------------------------------------------------
// Attachment windows (right-click -> open in its own window)
// ---------------------------------------------------------------------------
// The worker can open several attachments of one policy side by side: every
// "Open in a new window" gets its own ordinary window, placed beside the app
// and cascaded so the next one is never hidden exactly behind it. A picture
// gets the same zoom/pan page as the certificate; a PDF keeps Chromium's own
// viewer. They are closed when the form page is left, like the certificate.
const AttachmentViewPreloadPath = path.join(
  app.getAppPath(),
  "renderer",
  "attachmentViewPreload.js"
);

let attachmentWindowSeq = 0;
// webContents.id -> { win, file, payload }
const attachmentWindows = new Map();

/** True when the window page can show the file: a picture or a PDF. */
function AttachmentPreviewable(filename, mimeType) {
  const mime = String(mimeType || "").toLowerCase();
  if (mime.startsWith("image/")) return true;
  if (mime === "application/pdf") return true;
  return path.extname(String(filename || "")).toLowerCase() === ".pdf";
}

/** The first attachment opens beside the app; the next ones cascade. */
function DefaultAttachmentBounds() {
  const base = win && !win.isDestroyed() ? win.getBounds() : null;
  const area = screen.getDisplayMatching(
    base || screen.getPrimaryDisplay().bounds
  ).workArea;
  const width = Math.min(900, Math.max(480, Math.round(area.width * 0.46)));
  const height = Math.max(
    360,
    Math.min(area.height - 24, (base ? base.height : area.height) - 24)
  );
  const step = 28 * (attachmentWindowSeq % 8);
  let x = (base ? base.x + 24 : area.x + 24) + step;
  let y = (base ? base.y + 24 : area.y + 24) + step;
  x = Math.max(area.x + 8, Math.min(x, area.x + area.width - width - 8));
  y = Math.max(area.y + 8, Math.min(y, area.y + area.height - height - 8));
  return { x: Math.round(x), y: Math.round(y), width, height };
}

/** Write the attachment to a temp file the window can load. */
async function WriteAttachmentWindowContent(payload) {
  const dir = path.join(app.getPath("temp"), "insurance-attachment-windows");
  await fs.promises.mkdir(dir, { recursive: true });
  const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const filename = String(payload.filename || "attachment");
  const mimeType = String(payload.mimeType || "").toLowerCase();
  const isPdf =
    mimeType === "application/pdf" ||
    path.extname(filename).toLowerCase() === ".pdf";

  if (isPdf) {
    const file = path.join(dir, `attachment-${id}.pdf`);
    await fs.promises.writeFile(file, Buffer.from(payload.base64, "base64"));
    return file;
  }

  const file = path.join(dir, `attachment-${id}.html`);
  const html = ImageWindowHtml({
    filename,
    mimeType: mimeType.startsWith("image/") ? mimeType : "image/png",
    base64: payload.base64,
    labels: payload.labels,
    showPrint: true,
  });
  await fs.promises.writeFile(file, html, "utf8");
  return file;
}

/** Open one attachment in its own window. One window per call, never reused. */
async function ShowAttachmentWindow(payload) {
  if (!payload || typeof payload.base64 !== "string" || !payload.base64) {
    return { ok: false, error: "Invalid attachment data." };
  }
  const filename = String(payload.filename || "attachment");
  const mimeType = String(payload.mimeType || "").toLowerCase();
  if (!AttachmentPreviewable(filename, mimeType)) {
    return {
      ok: false,
      error: "This file can only be opened with its own application.",
    };
  }

  let file = "";
  try {
    file = await WriteAttachmentWindowContent(payload);
  } catch (err) {
    console.error("[AttachmentWindow] Could not prepare the attachment:", err);
    return { ok: false, error: "Could not prepare the attachment." };
  }

  let w = null;
  try {
    w = new BrowserWindow({
      ...DefaultAttachmentBounds(),
      show: false,
      minWidth: 320,
      minHeight: 320,
      title: filename,
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        preload: AttachmentViewPreloadPath,
        backgroundThrottling: false,
      },
    });
  } catch (err) {
    console.error("[AttachmentWindow] Could not create the window:", err);
    fs.promises.unlink(file).catch(() => {});
    return { ok: false, error: "Could not open the attachment window." };
  }

  const key = w.webContents.id;
  // Attachment windows are pop-up windows too: right-click Copy works in them
  // (text in a PDF, the picture itself for an image) and so does Ctrl+C.
  w.webContents.on("context-menu", (_event, params) => {
    ShowContextMenu(w, params);
  });
  EnableCopyShortcut(w);
  attachmentWindows.set(key, {
    win: w,
    file,
    payload,
    // A scan window belongs to the document, not to the page that opened it:
    // it survives a page switch until the worker closes it.
    persistent: payload.persistent === true,
  });
  w.on("closed", () => {
    const entry = attachmentWindows.get(key);
    attachmentWindows.delete(key);
    if (entry && entry.file) fs.promises.unlink(entry.file).catch(() => {});
  });

  try {
    await w.loadFile(file);
  } catch (err) {
    attachmentWindows.delete(key);
    try {
      if (!w.isDestroyed()) w.destroy();
    } catch (closeErr) {
      // Already gone.
    }
    fs.promises.unlink(file).catch(() => {});
    console.error("[AttachmentWindow] Could not load the attachment:", err);
    return { ok: false, error: String((err && err.message) || err) };
  }

  attachmentWindowSeq += 1;
  try {
    w.setTitle(filename);
    w.show();
  } catch (err) {
    console.error("[AttachmentWindow] The window was closed while loading:", err);
    return { ok: false, error: "The attachment window was closed." };
  }
  const approxKb = Math.round(((payload.base64.length * 3) / 4) / 1024);
  console.log(
    `[AttachmentWindow] showing "${filename}" (~${approxKb} KB).`
  );
  return { ok: true };
}

/** Close every attachment window and remove its temp file. A persistent scan
 *  window is kept when the app only switches page (see LoadPage). */
function CloseAttachmentWindows(keepPersistent = false) {
  const entries = Array.from(attachmentWindows.values());
  attachmentWindows.clear();
  for (const entry of entries) {
    if (
      keepPersistent &&
      entry.persistent &&
      entry.win &&
      !entry.win.isDestroyed()
    ) {
      // Put it back: the map is keyed by webContents id, and the window stays.
      try {
        attachmentWindows.set(entry.win.webContents.id, entry);
        continue;
      } catch {
        // The window went away meanwhile; its temp file is removed below.
      }
    }
    try {
      if (entry.win && !entry.win.isDestroyed()) entry.win.destroy();
    } catch (err) {
      console.error("[AttachmentWindow] Could not close the window:", err);
    }
    if (entry.file) fs.promises.unlink(entry.file).catch(() => {});
  }
}

/**
 * The right-click menu of an attachment. It only names the choice; the page
 * does the work (open the window and/or print), so the result of a print can
 * still be reported to the worker with the existing toasts.
 */
function ShowAttachmentMenu(payload, targetWin) {
  if (!payload || typeof payload.base64 !== "string" || !payload.base64) {
    return Promise.resolve({ ok: false, error: "Invalid attachment data." });
  }
  const winForMenu = targetWin && !targetWin.isDestroyed() ? targetWin : win;
  if (!winForMenu || winForMenu.isDestroyed()) {
    return Promise.resolve({ ok: false, error: "The window is not available." });
  }

  const labels =
    payload.labels && typeof payload.labels === "object" ? payload.labels : {};
  const label = (key, fallback) => {
    const value = labels[key];
    return typeof value === "string" && value ? value : fallback;
  };
  const preview =
    payload.canPreview !== false &&
    AttachmentPreviewable(payload.filename, payload.mimeType);

  return new Promise((resolve) => {
    let action = null;
    let resolved = false;
    const finish = () => {
      if (resolved) return;
      resolved = true;
      resolve({ ok: true, action });
    };

    const template = [];
    if (preview) {
      template.push({
        label: label("openWindow", "Open in a new window"),
        click: () => {
          action = "openWindow";
        },
      });
      template.push({
        label: label("openWindowAndPrint", "Open in a new window & print"),
        click: () => {
          action = "openWindowAndPrint";
        },
      });
      template.push({ type: "separator" });
    }
    template.push({
      label: label("openExternal", "Open with the default app"),
      click: () => {
        action = "openExternal";
      },
    });

    try {
      const menu = Menu.buildFromTemplate(template);
      // The click handler runs before the popup's close callback; the timeout
      // keeps that order even if a platform reports the close first.
      menu.popup({
        window: winForMenu,
        callback: () => setTimeout(finish, 0),
      });
    } catch (err) {
      console.error("[AttachmentMenu] Could not show the menu:", err);
      resolve({ ok: false, error: String((err && err.message) || err) });
    }
  });
}

ipcMain.handle("OpenAttachmentWindow", async (event, payload) => {
  try {
    return await ShowAttachmentWindow(payload);
  } catch (err) {
    console.error("[AttachmentWindow] Failed to show the attachment:", err);
    return { ok: false, error: String((err && err.message) || err) };
  }
});

ipcMain.handle("ShowAttachmentMenu", async (event, payload) => {
  try {
    const targetWin = BrowserWindow.fromWebContents(event.sender);
    return await ShowAttachmentMenu(payload, targetWin);
  } catch (err) {
    console.error("[AttachmentMenu] Failed to show the menu:", err);
    return { ok: false, error: String((err && err.message) || err) };
  }
});

/** The file an attachment window prints. A picture rotated in the window
 *  arrives as its turned data URL and prints the way the worker sees it; an
 *  untouched picture or a PDF keeps the payload the window was opened with. */
function AttachmentWindowTurnedFile(payload, turnedSrc) {
  if (typeof turnedSrc === "string" && turnedSrc.startsWith("data:")) {
    const comma = turnedSrc.indexOf(",");
    const header = comma > 0 ? turnedSrc.slice(0, comma) : "";
    const typeMatch = /^data:([^;,]+)/.exec(header);
    const mimeType = typeMatch ? typeMatch[1].toLowerCase() : "";
    if (comma > 0 && mimeType.startsWith("image/")) {
      return {
        filename: payload.filename,
        mimeType,
        base64: turnedSrc.slice(comma + 1),
      };
    }
  }
  return {
    filename: payload.filename,
    mimeType: payload.mimeType,
    base64: payload.base64,
  };
}

// The Print button inside an attachment window: print the file that window
// was opened with, without having to go back to the form.
ipcMain.handle("PrintAttachmentWindow", async (event, turnedSrc) => {
  const entry = attachmentWindows.get(event.sender.id);
  if (!entry) {
    return { ok: false, error: "Unknown attachment window." };
  }
  return PrintAttachmentFile(
    AttachmentWindowTurnedFile(entry.payload, turnedSrc)
  );
});

// A normal window that stayed behind would keep the app alive on its own.
app.on("before-quit", () => {
  CloseCertificateWindow();
  CloseEmailInfoWindow();
  CloseAttachmentWindows();
});
