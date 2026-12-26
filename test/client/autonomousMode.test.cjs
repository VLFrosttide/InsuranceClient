"use strict";

// Node test for Autonomous mode (the admin-only kiosk on a second monitor):
// src/autonomous.js (display picking, bounds, settings), the wiring in main /
// scans / BulinsController / dashboard / preload, and the injected touch wizard
// (the real OVERLAY_SCRIPT run in a small fake portal DOM with autonomous:true).
//
// Run with:  node test/client/autonomousMode.test.cjs   (or: npm test)

const path = require("path");
const vm = require("vm");
const fs = require("fs");
const os = require("os");
const { pathToFileURL } = require("url");

const ROOT = path.join(__dirname, "..", "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

let passed = 0;
let failed = 0;
async function check(name, fn) {
  try {
    await fn();
    passed++;
    console.log("  PASS  " + name);
  } catch (err) {
    failed++;
    console.log("  FAIL  " + name + "  -> " + ((err && err.stack) || err));
  }
}
function ok(cond, msg) {
  if (!cond) throw new Error(msg || "expected truthy");
}
function eq(actual, expected, msg) {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error((msg || "values differ") + ` (got ${a}, want ${b})`);
}

// A tiny localStorage/sessionStorage stand-in: a later fake page with the same
// `storage` sees what the earlier page saved (as a portal navigation would).
function memoryStorage() {
  const data = new Map();
  return {
    getItem: (key) => (data.has(String(key)) ? data.get(String(key)) : null),
    setItem: (key, value) => {
      data.set(String(key), String(value));
    },
    removeItem: (key) => {
      data.delete(String(key));
    },
    clear: () => data.clear(),
  };
}

// A small fake portal page: only the DOM the injected script touches.
function fakePage({ loginUrl = false, storage = null } = {}) {
  const shadowRoots = [];
  const sessionStore = storage || memoryStorage();

  function makeNode(tag) {
    const node = {
      tagName: String(tag).toUpperCase(),
      style: {},
      children: [],
      parentNode: null,
      attributes: {},
      _text: "",
      _events: [],
      _dispatched: [],
      disabled: false,
      readOnly: false,
      type: "",
      name: "",
      value: "",
      checked: false,
      options: [],
      selectedIndex: -1,
    };
    node.__classes = new Set();
    node.classList = {
      add(name) {
        node.__classes.add(String(name));
      },
      remove(name) {
        node.__classes.delete(String(name));
      },
      contains(name) {
        return node.__classes.has(String(name));
      },
      toggle(name, force) {
        const on = force === undefined ? !node.__classes.has(String(name)) : Boolean(force);
        if (on) node.__classes.add(String(name));
        else node.__classes.delete(String(name));
        return on;
      },
    };
    Object.defineProperty(node, "className", {
      get() {
        return Array.from(node.__classes).join(" ");
      },
      set(value) {
        node.__classes = new Set(String(value || "").split(/\s+/).filter(Boolean));
      },
      configurable: true,
    });
    Object.defineProperty(node, "textContent", {
      get() {
        if (node.children.length) {
          return node.children.map((child) => child.textContent || "").join("");
        }
        return node._text;
      },
      set(value) {
        node._text = String(value);
        if (value === "") node.children = [];
      },
      configurable: true,
    });
    Object.defineProperty(node, "innerText", {
      get() {
        return node._text;
      },
      set(value) {
        node._text = String(value);
      },
      configurable: true,
    });
    node.appendChild = (child) => {
      child.parentNode = node;
      node.children.push(child);
      return child;
    };
    node.removeChild = (child) => {
      const i = node.children.indexOf(child);
      if (i >= 0) node.children.splice(i, 1);
      child.parentNode = null;
      return child;
    };
    node.append = (...kids) => kids.forEach((kid) => node.appendChild(kid));
    node.remove = () => {
      if (node.parentNode) node.parentNode.removeChild(node);
    };
    node.setAttribute = (name, value) => {
      node.attributes[String(name)] = String(value);
      if (name === "id") node.id = String(value);
    };
    node.getAttribute = (name) =>
      Object.prototype.hasOwnProperty.call(node.attributes, String(name))
        ? node.attributes[String(name)]
        : null;
    node.removeAttribute = (name) => {
      delete node.attributes[String(name)];
    };
    node.addEventListener = (type, fn) => {
      node._events.push({ type: String(type), fn });
    };
    node.removeEventListener = (type, fn) => {
      node._events = node._events.filter(
        (entry) => !(entry.type === String(type) && entry.fn === fn)
      );
    };
    node.dispatchEvent = (event) => {
      const type = event && event.type ? String(event.type) : "";
      if (event && event.target == null) event.target = node;
      node._dispatched.push(type);
      node._events.filter((entry) => entry.type === type).forEach((entry) => entry.fn(event));
      return true;
    };
    node.click = () => {
      node.clicked = true;
      if (String(node.type || "").toLowerCase() === "checkbox") {
        node.checked = !node.checked;
      }
      node.dispatchEvent({ type: "click", target: node, isTrusted: true });
    };
    node.contains = (other) => {
      let cur = other;
      while (cur) {
        if (cur === node) return true;
        cur = cur.parentNode;
      }
      return false;
    };
    node.closest = (selector) => {
      const wanted = String(selector || "")
        .split(",")
        .map((part) => part.trim().toUpperCase())
        .filter(Boolean);
      let cur = node.parentNode;
      while (cur) {
        if (wanted.includes(String(cur.tagName || "").toUpperCase())) return cur;
        cur = cur.parentNode;
      }
      return null;
    };
    node.getBoundingClientRect = () => ({ width: 10, height: 10, top: 0, left: 0 });
    node.scrollIntoView = () => {
      node.scrolledIntoView = true;
    };
    node.setSelectionRange = (start, end) => {
      node.selectionStart = start;
      node.selectionEnd = end;
    };
    node.attachShadow = () => {
      const shadow = makeNode("#shadow-root");
      shadow.host = node;
      node.shadowRoot = shadow;
      shadowRoots.push(shadow);
      return shadow;
    };
    node.getElementById = (wanted) => findById(node, String(wanted));
    return node;
  }

  const head = makeNode("head");
  const body = makeNode("body");
  const documentElement = makeNode("html");
  documentElement.appendChild(head);
  documentElement.appendChild(body);

  const matches = (node, tokens) => {
    const tag = String(node.tagName || "").toLowerCase();
    return tokens.some((token) => {
      if (token === "[role=button]") return node.getAttribute("role") === "button";
      const m = /^([a-z]+)(?:\[([a-z-]+)=?"?([^"\]]*)"?\])?$/.exec(token);
      if (!m || tag !== m[1]) return false;
      if (!m[2]) return true;
      return String(node.getAttribute(m[2]) || "") === String(m[3] || "");
    });
  };
  const walk = (node, visit) => {
    for (const child of node.children || []) {
      visit(child);
      walk(child, visit);
    }
  };
  const findById = (root, id) => {
    let hit = null;
    const find = (node) => {
      if (hit) return;
      if (node.id === id) {
        hit = node;
        return;
      }
      for (const child of node.children || []) find(child);
    };
    find(root);
    return hit;
  };

  const document = {
    head,
    body,
    documentElement,
    title: "",
    location: {
      href: loginUrl
        ? "https://online.bulins.bg/ims/login/index.isc"
        : "https://online.bulins.bg/ims/tpl/BorderClientStep.isc?instype=border",
    },
    createElement: (tag) => makeNode(tag),
    getElementById(wanted) {
      const id = String(wanted);
      const hit = findById(documentElement, id);
      if (hit) return hit;
      for (const root of shadowRoots) {
        const shadowHit = findById(root, id);
        if (shadowHit) return shadowHit;
      }
      return null;
    },
    querySelector(selector) {
      const list = document.querySelectorAll(selector);
      return list[0] || null;
    },
    querySelectorAll(selector) {
      // The portal's own DOM (the page body); the overlay's shadow is separate.
      const tokens = String(selector || "")
        .split(",")
        .map((part) => part.trim().toLowerCase())
        .filter(Boolean);
      const out = [];
      walk(documentElement, (node) => {
        if (matches(node, tokens)) out.push(node);
      });
      return out;
    },
    addEventListener() {},
    execCommand: () => true,
  };
  const bridgeCalls = { payments: [], downloadCalls: [], completed: [], errors: [], downloadCallbacks: [], nonTurkCalls: [] };
  const bridge = {
    payment: (value) => bridgeCalls.payments.push(value),
    download: (url) => bridgeCalls.downloadCalls.push(url),
    complete: (value) => bridgeCalls.completed.push(value),
    remember: () => {},
    suggest: () => {},
    nonTurk: (value) => bridgeCalls.nonTurkCalls.push(value),
    error: (payload) => bridgeCalls.errors.push(payload),
    dismissError: () => {},
    close: () => {},
    pageError: () => {},
    onDownloads: (cb) => {
      bridgeCalls.downloadCallbacks.push(cb);
    },
  };
  const windowObj = {
    getComputedStyle: () => ({}),
    innerHeight: 1080,
    addEventListener() {},
    bulinsBridge: bridge,
    sessionStorage: sessionStore,
    localStorage: sessionStore,
  };
  class FakeEvent {
    constructor(type, opts) {
      this.type = String(type);
      this.bubbles = Boolean(opts && opts.bubbles);
    }
  }
  const sandbox = {
    document,
    window: windowObj,
    location: document.location,
    navigator: {},
    Event: FakeEvent,
    MouseEvent: FakeEvent,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    console,
  };

  const helpers = {
    document,
    window: windowObj,
    sandbox,
    bridgeCalls,
    shadowRoots,
    // A portal control in the page body.
    makeInput({
      tag = "input",
      id = "",
      name = "",
      type = "text",
      value = "",
      placeholder = "",
      options = [],
      selectedIndex = 0,
      checked = false,
    } = {}) {
      const node = makeNode(tag);
      if (id) node.id = id;
      node.name = name;
      node.type = type;
      node.value = value;
      node.checked = checked;
      node.options = options;
      node.selectedIndex = selectedIndex;
      if (placeholder) node.setAttribute("placeholder", placeholder);
      body.appendChild(node);
      return node;
    },
    makeButton(text, attrs = {}) {
      const node = makeNode("button");
      node.type = attrs.type || "button";
      if (attrs.name) node.name = attrs.name;
      node.textContent = text;
      body.appendChild(node);
      return node;
    },
    // Every node in a subtree (the shadow root included) matching a predicate.
    findAll(root, predicate) {
      const out = [];
      walk(root, (node) => {
        if (predicate(node)) out.push(node);
      });
      return out;
    },
    // The open shadow root of the overlay host.
    overlayShadow() {
      const host = document.getElementById("__insurance_overlay__");
      return host && host.shadowRoot ? host.shadowRoot : null;
    },
  };
  return helpers;
}
(async () => {
  const autonomousModule = await import(
    pathToFileURL(path.join(ROOT, "src", "autonomous.js")).href
  );
  const credentialModule = await import(
    pathToFileURL(path.join(ROOT, "src", "autonomousCredentials.js")).href
  );
  const { overlayPayload, OVERLAY_SCRIPT } = await import(
    pathToFileURL(path.join(ROOT, "src", "bulinsFields.js")).href
  );
  const runOverlay = (page, payload) => {
    const script = OVERLAY_SCRIPT.replace("__PAYLOAD__", () => JSON.stringify(payload));
    vm.runInNewContext(script, page.sandbox);
  };

  // --- src/autonomous.js: the display and the settings file -----------------
  await check("automatic picks the second monitor, then the primary one", () => {
    const displays = [
      { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, isPrimary: true },
      { id: 2, bounds: { x: 1920, y: 0, width: 1280, height: 1024 } },
    ];
    eq(autonomousModule.pickAutonomousDisplay(displays, "").id, 2, "second monitor");
    eq(autonomousModule.pickAutonomousDisplay(displays, "auto").id, 2, "auto alias");
    eq(
      autonomousModule.pickAutonomousDisplay(displays, "1").id,
      1,
      "a chosen screen wins while it is attached"
    );
    eq(
      autonomousModule.pickAutonomousDisplay(displays, "99").id,
      2,
      "a screen that is gone falls back to automatic"
    );
    eq(
      autonomousModule.pickAutonomousDisplay([displays[0]], "").id,
      1,
      "one monitor: the primary one"
    );
    eq(autonomousModule.pickAutonomousDisplay([], ""), null, "no displays at all");
  });

  await check("the display list has readable labels and string ids", () => {
    const displays = [
      { id: 1, label: "LCD 24", bounds: { x: 0, y: 0, width: 1920, height: 1080 } },
      { id: 7, label: "", bounds: { x: 1920, y: 0, width: 2560, height: 1440 } },
    ];
    const list = autonomousModule.describeDisplays(displays, 1);
    eq(list[0].id, "1");
    ok(list[0].label.includes("1920×1080"), "the size is in the label");
    ok(list[0].label.includes("primary"), "the primary screen is marked");
    ok(list[0].primary === true && list[1].primary === false, "primary flag");
    ok(list[1].label.includes("Display 2") && list[1].label.includes("2560×1440"), "unnamed screen");
  });

  await check("the kiosk bounds fill the display and its work area", () => {
    const display = {
      id: 2,
      bounds: { x: 1920, y: 0, width: 1920, height: 1080 },
      workArea: { x: 1920, y: 0, width: 1920, height: 1040 },
    };
    eq(autonomousModule.kioskBounds(display), { x: 1920, y: 0, width: 1920, height: 1080 });
    eq(autonomousModule.kioskWorkAreaBounds(display), {
      x: 1920,
      y: 0,
      width: 1920,
      height: 1040,
    });
    ok(autonomousModule.kioskBounds(windowlessDisplay()).width >= 320, "safe defaults");
    function windowlessDisplay() {
      return {};
    }
  });

  await check("the autonomous settings file round-trips (a broken file is off)", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "autonomous-test-"));
    try {
      const file = autonomousModule.autonomousSettingsPath(dir);
      ok(file.endsWith("autonomous-settings.json"), "the file name");
      eq(autonomousModule.loadAutonomousSettings(file), { enabled: false, displayId: "" });
      autonomousModule.saveAutonomousSettings(file, { enabled: true, displayId: 7 });
      eq(autonomousModule.loadAutonomousSettings(file), { enabled: true, displayId: "7" });
      fs.writeFileSync(file, "{ not json", "utf8");
      eq(autonomousModule.loadAutonomousSettings(file), { enabled: false, displayId: "" });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  await check("the payload carries the autonomous flag", () => {
    eq(overlayPayload({ mode: "walkin", autonomous: true }, {}).autonomous, true);
    eq(overlayPayload({ mode: "walkin" }, {}).autonomous, false);
  });

  await check("the landing page's language and country travel in the payload", () => {
    const seeded = overlayPayload(
      { mode: "walkin", autonomous: true, autoLang: "tr", autoCountry: "de" },
      {}
    );
    eq(seeded.autoLang, "tr", "the chosen language");
    eq(seeded.autoCountry, "DE", "the country code is uppercased");
    eq(overlayPayload({ mode: "walkin", autoLang: "fr" }, {}).autoLang, "", "an unknown language is dropped");
    eq(overlayPayload({ mode: "walkin", autoCountry: "germany" }, {}).autoCountry, "", "a non-code country is dropped");
  });

  await check("the kiosk login store encrypts, persists without expiry and clears", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "autonomous-creds-"));
    try {
      const file = path.join(dir, "autonomous-credentials.json");
      const seal = (text) => Buffer.from("sealed:" + text, "utf8").toString("base64");
      const unseal = (payload) =>
        Buffer.from(String(payload), "base64")
          .toString("utf8")
          .replace(/^sealed:/, "");
      let store = new credentialModule.AutonomousCredentialStore({ file, seal, unseal });
      eq(store.get(), null, "nothing saved yet");
      ok(store.save("kiosk", "secret123") === true, "saved");
      ok(!fs.readFileSync(file, "utf8").includes("secret123"), "the password is not on disk in the clear");
      eq(store.get(), { username: "kiosk", password: "secret123" });
      // A new store (the next app / machine start) reads the same pair: no expiry.
      store = new credentialModule.AutonomousCredentialStore({ file, seal, unseal });
      eq(store.get(), { username: "kiosk", password: "secret123" }, "persists across sessions");
      store.clear();
      eq(store.get(), null, "deleted");
      ok(!fs.existsSync(file), "the file is removed");
      ok(store.save("", "x") === false, "an empty username is refused");
      ok(store.save("u", "") === false, "an empty password is refused");
      // Without encryption nothing is written.
      const noSeal = new credentialModule.AutonomousCredentialStore({
        file,
        seal: () => {
          throw new Error("no seal");
        },
        unseal,
      });
      ok(noSeal.save("a", "b") === false && !fs.existsSync(file), "never plaintext without encryption");
      fs.writeFileSync(file, JSON.stringify({ version: 1, payload: "garbage" }), "utf8");
      const broken = new credentialModule.AutonomousCredentialStore({ file, seal, unseal });
      eq(broken.get(), null, "a corrupt/undecryptable file is dropped");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
  // --- wiring: main, scans, controller, dashboard, preload ------------------
  const MAIN = read("src/main.js");
  const SCANS = read("src/scans.js");
  const BULINS = read("src/bulins.js");
  const FIELDS = read("src/bulinsFields.js");
  const BOARD = read("renderer/WorkPage/WorkPage.js");
  const COMMON = read("renderer/common.js");
  const PRELOAD = read("renderer/preload.js");
  const KIOSK_HTML = read("renderer/Autonomous/Autonomous.html");
  const KIOSK_JS = read("renderer/Autonomous/Autonomous.js");
  const LOGIN = read("renderer/LoginPage/logic.js");

  await check("the scan watcher reports the start of a read (onBegin)", () => {
    ok(SCANS.includes("onBegin = null"), "the option exists");
    ok(SCANS.includes('this.onBegin = typeof onBegin === "function"'), "it is stored");
    const begin = SCANS.indexOf("this.onBegin({ file, name, signature })");
    const prepare = SCANS.indexOf("prepared = await this.prepare(file)");
    ok(begin >= 0 && prepare > begin, "it fires before the picture is straightened");
  });

  await check("main owns the autonomous settings, the display list and the kiosk window", () => {
    ok(MAIN.includes('from "./autonomous.js"'), "the helpers are imported");
    for (const handler of [
      "AutonomousGetSettings",
      "AutonomousDisplays",
      "AutonomousSetEnabled",
      "AutonomousSetDisplay",
      "AutonomousSetAdmin",
      "AutonomousEnsure",
      "AutonomousOpenAutoSave",
    ]) {
      ok(MAIN.includes(`ipcMain.handle("${handler}"`), `${handler} is answered`);
    }
    ok(MAIN.includes("loadAutonomousSettings(") && MAIN.includes("saveAutonomousSettings("), "the settings file is used");
    ok(MAIN.includes("pickAutonomousDisplay(displays, autonomousSettings.displayId)"), "the display comes from the shared helper");
    ok(MAIN.includes('loadFile("renderer/Autonomous/Autonomous.html")'), "the kiosk page is loaded");
    ok(MAIN.includes('display-added') && MAIN.includes('display-removed'), "the kiosk follows display changes");
    ok(/app\.whenReady\(\)[\s\S]*SetupAutonomous\(\);/.test(MAIN), "the setup runs on app ready");
    const ensure = MAIN.slice(MAIN.indexOf("function EnsureAutonomousWindow"), MAIN.indexOf("function BulinsHostWindow"));
    ok(ensure.includes("frame: true"), "a framed window in window mode (F12) so it can be dragged");
    ok(ensure.includes('kiosk.once("ready-to-show", showKiosk)'), "shown once it is ready");
    ok(ensure.includes("kiosk.setFullScreen(true)"), "opens full screen");
    ok(
      ensure.indexOf("kiosk.setBounds(kioskBounds(display))") <
        ensure.indexOf("kiosk.setFullScreen(true)"),
      "placed on its own display before going full screen"
    );
    ok(
      ensure.includes('kiosk.on("moved"') &&
        ensure.includes("RememberAutonomousDisplayFromWindow(kiosk)"),
      "dragging it remembers the screen"
    );
  });

  await check("the kiosk opens on the second monitor and follows the monitors", () => {
    ok(
      MAIN.includes('RepositionAutonomousWindow(autonomousSettings.displayId === "")'),
      "a newly attached monitor is used at once in Automatic mode"
    );
    ok(MAIN.includes('screen.on("display-removed", () => RepositionAutonomousWindow())'), "an unplugged monitor moves it away");
    ok(MAIN.includes("RepositionAutonomousWindow(true);"), "the Settings picker moves the kiosk there at once");
    const reposition = MAIN.slice(
      MAIN.indexOf("function RepositionAutonomousWindow"),
      MAIN.indexOf("function CloseAutonomousWindow")
    );
    ok(
      reposition.includes("IsBoundsOnAnyDisplay(kiosk.getBounds())"),
      "a windowed kiosk the admin placed is not snapped back on every display event"
    );
    ok(
      reposition.includes("String(current.id) === String(display.id)"),
      "a full-screen kiosk already on its display is left alone"
    );
    const remember = MAIN.slice(
      MAIN.indexOf("function RememberAutonomousDisplayFromWindow"),
      MAIN.indexOf("function ToggleAutonomousFullScreen")
    );
    ok(
      remember.includes("autonomousSettings.displayId = id") &&
        remember.includes('BroadcastToWindows("AutonomousSettingsChanged"'),
      "the dragged screen is remembered and the Settings picker follows"
    );
    ok(
      remember.includes('pickAutonomousDisplay(screen.getAllDisplays(), "")'),
      "Automatic stays automatic on the screen it already means"
    );
  });

  await check("F12 toggles the kiosk's full screen (page and portal view), never mode off", () => {
    ok(MAIN.includes('input.key === "F12" || input.code === "F12"'), "the kiosk page handles F12");
    ok(MAIN.includes("kiosk.setFullScreen(false)") && MAIN.includes("kiosk.setFullScreen(true)"), "full screen toggles both ways");
    const toggle = MAIN.slice(MAIN.indexOf("function ToggleAutonomousFullScreen"), MAIN.indexOf("function RepositionAutonomousWindow"));
    ok(!toggle.includes("autonomousSettings.enabled ="), "F12 never turns the mode off");
    ok(toggle.includes("screen.getDisplayMatching(kiosk.getBounds())"), "full screen fills the screen the window is on (dragged or not)");
    ok(BULINS.includes('input.key === "F12" || input.code === "F12"'), "the portal view handles F12 too");
    ok(BULINS.includes("this.context.autonomous === true") && BULINS.includes("this.onToggleFullScreen()"), "only on an autonomous visit");
    ok(MAIN.includes("onToggleFullScreen: () => ToggleAutonomousFullScreen()"), "main supplies the callback");
  });
  await check("while autonomous mode is on, scans go to the kiosk only", () => {
    ok(MAIN.includes('kiosk.webContents.send("ScanProcessing"'), "the loading animation signal");
    const scan = MAIN.slice(MAIN.indexOf("onScan: (scan) =>"), MAIN.indexOf("onError: (info) =>"));
    ok(scan.includes("ActiveAutonomousWindow()") && scan.includes('kiosk.webContents.send("ScanCaptured"'), "scans go to the kiosk first");
    ok(scan.includes('else if (win && !win.isDestroyed()) win.webContents.send("ScanCaptured"'), "the dashboard only when no kiosk is up");
    const error = MAIN.slice(MAIN.indexOf("onError: (info) =>"));
    const errorBody = error.slice(0, error.indexOf("});"));
    ok(errorBody.includes('kiosk.webContents.send("ScanCaptured"'), "an unreadable scan reaches the kiosk too");
  });

  await check("the portal visit is hosted by the kiosk and its close goes to the kiosk", () => {
    ok(MAIN.includes("getWindow: () => BulinsHostWindow()"), "the host window is resolved per visit");
    ok(MAIN.includes("bulins.context.autonomous === true"), "the visit's flag decides");
    const host = MAIN.slice(MAIN.indexOf("function BulinsHostWindow"), MAIN.indexOf("const SetupAutonomous"));
    ok(host.includes("const kiosk = ActiveAutonomousWindow();") && host.includes("return kiosk;"), "the kiosk wins for autonomous visits");
    ok(MAIN.includes('kiosk.webContents.send("BulinsClosed", context)'), "the kiosk hears the end of its visit");
    ok(!MAIN.includes("autoClose"), "the existing invariant stays");
  });

  await check("closing the kiosk turns the mode off and the Settings switch follows", () => {
    const closed = MAIN.slice(MAIN.indexOf('kiosk.on("closed"'), MAIN.indexOf("function BulinsHostWindow"));
    ok(closed.includes("autonomousSettings.enabled = false"), "closing turns the mode off");
    ok(closed.includes('BroadcastToWindows("AutonomousSettingsChanged"'), "the dashboard is told");
    ok(MAIN.includes("AppQuitting = true;") && MAIN.includes('app.on("before-quit"'), "quitting is not closing by hand");
    const close = MAIN.slice(MAIN.indexOf("function CloseAutonomousWindow"), MAIN.indexOf("function EnsureAutonomousWindow"));
    ok(close.includes('EndAutonomousVisit("kiosk-closed")'), "the mode off ends an open visit with the kiosk");
    ok(close.includes("bulins.closeWithScrape(reason)"), "the visit is closed through the scrape");
    ok(close.includes("entry.active = false"), "its unissued scan goes back to the waiting queue");
    // Closing the kiosk window by hand is the documented way to stop it: it must
    // end the visit too, or `bulins.isOpen` stays true and the next claim is refused.
    ok(closed.includes('EndAutonomousVisit("kiosk-closed")'), "closing the window by hand ends its visit");
    ok(
      close.includes('function EndAutonomousVisit(reason = "kiosk-closed")'),
      "one helper ends a visit for the mode off and for the window closed"
    );
  });

  await check("BulinsController: host window, auto-complete, timer cleared", () => {
    ok(BULINS.includes("maybeAutoComplete() {"), "the auto-complete exists");
    const auto = BULINS.slice(BULINS.indexOf("maybeAutoComplete() {"), BULINS.indexOf("noteDesktopFile("));
    ok(auto.includes("this.context.autonomous !== true"), "autonomous visits only");
    ok(auto.includes("this.downloadSummary().count < 2"), "needs both PDFs");
    ok(auto.includes("!entry.resolved"), "never with an unresolved error");
    ok(auto.includes("this.complete();"), "same as Mark as completed");
    ok(BULINS.includes('"autonomous visit complete: both PDFs are here."'), "logged");
    ok(BULINS.includes("this.maybeAutoComplete();"), "hooked into downloads and error dismissal");
    ok(BULINS.includes("clearTimeout(this.autoCompleteTimer)"), "the timer is cleared");
    const open = BULINS.slice(BULINS.indexOf("  open(context) {"), BULINS.indexOf("  close(reason) {"));
    ok(open.indexOf("this.context =") < open.indexOf("const win = this.getWindow();"), "context is set before getWindow");
  });
  await check("the dashboard keeps the kiosk's visits and scans out of its own flows", () => {
    ok(BOARD.includes("if (context.autonomous === true) return;"), "an autonomous close is ignored");
    const captured = BOARD.slice(BOARD.indexOf("async function handleScanCaptured"), BOARD.indexOf("async function askPendingScans"));
    ok(captured.includes("if (isAutonomousModeEnabled()) return;"), "captured scans are left to the kiosk");
    const pending = BOARD.slice(BOARD.indexOf("async function askPendingScans"), BOARD.indexOf("let scanPollTimer"));
    ok(pending.includes("if (isAutonomousModeEnabled()) return;"), "queued scans are left to the kiosk");
    ok(/setupScanPoller\(\);\s+syncAutonomousMode\(\);/.test(BOARD), "the mode is synced on init");
    const sync = BOARD.slice(BOARD.indexOf("async function syncAutonomousMode()"), BOARD.indexOf("function renderHeader()"));
    ok(sync.includes('if (userRole !== "1")'), "only the admin's dashboard uses the mode");
    ok(sync.includes("setAutonomousModeEnabled(false);"), "a worker's dashboard never hands scans to a kiosk");
  });

  await check("the Settings tab shows the card to admins only, with a monitor picker", () => {
    const view = BOARD.slice(BOARD.indexOf("function settingsView()"), BOARD.indexOf("function autonomousSettingsCard()"));
    ok(view.includes('if (userRole === "1") cards.push(autonomousSettingsCard())'), "admin-only");
    const card = BOARD.slice(BOARD.indexOf("function autonomousSettingsCard()"), BOARD.indexOf("async function syncAutonomousMode()"));
    ok(card.includes("checkboxToggle("), "a switch");
    ok(card.includes("window.bridge.AutonomousSetEnabled"), "the switch reaches main");
    ok(card.includes("window.bridge.AutonomousDisplays"), "the screens are listed");
    ok(card.includes("AutonomousSetDisplay"), "the picker reaches main");
    ok(card.includes('"settings.autonomousDisplayAuto"'), "an automatic option is always present");
  });

  await check("the kiosk runs for admin accounts only", () => {
    // Renderer: the effective mode is off for every non-admin account.
    const effective = COMMON.slice(
      COMMON.indexOf("function isAutonomousModeEnabled()"),
      COMMON.indexOf("function setAutonomousModeEnabled(")
    );
    ok(effective.includes('getRole() === "1"'), "only an admin account has the mode on");
    // Dashboard: the role is handed to main on every dashboard load.
    const sync = BOARD.slice(BOARD.indexOf("async function syncAutonomousMode()"), BOARD.indexOf("function renderHeader()"));
    ok(sync.includes("AutonomousSetAdmin(false)"), "a worker's dashboard revokes the kiosk in main");
    ok(sync.includes("AutonomousSetAdmin(true)"), "an admin's dashboard grants it");
    // Main: the kiosk never opens and no switch works without an admin session.
    ok(PRELOAD.includes("AutonomousSetAdmin:"), "the preload exposes the role handshake");
    ok(
      LOGIN.includes('AutonomousSetAdmin(data.role === "1")'),
      "the login page hands the account role to main before the dashboard loads"
    );
    ok(MAIN.includes('ipcMain.handle("AutonomousSetAdmin"'), "main answers the role handshake");
    const setAdmin = MAIN.slice(
      MAIN.indexOf('ipcMain.handle("AutonomousSetAdmin"'),
      MAIN.indexOf('ipcMain.handle("AutonomousSetEnabled"')
    );
    ok(setAdmin.includes("event.sender !== win.webContents"), "only the app window may set the role");
    ok(setAdmin.includes("autonomousAdmin = next;"), "the role is remembered in memory");
    ok(setAdmin.includes("CloseAutonomousWindow();"), "a non-admin sign-in closes the kiosk");
    const ensure = MAIN.slice(MAIN.indexOf("function EnsureAutonomousWindow"), MAIN.indexOf("function BulinsHostWindow"));
    ok(
      ensure.includes("if (!autonomousAdmin) return null;"),
      "the kiosk window refuses to open for a non-admin session"
    );
    const handlers = MAIN.slice(
      MAIN.indexOf('ipcMain.handle("AutonomousSetEnabled"'),
      MAIN.indexOf("ipcMain.handle(\"AutonomousOpenAutoSave\"")
    );
    ok(
      handlers.includes("if (enabled === true && !autonomousAdmin)"),
      "a non-admin session cannot switch the kiosk on"
    );
    ok(handlers.includes("if (!autonomousAdmin)"), "nor pick its screen");
    ok(
      handlers.includes("if (!autonomousAdmin || !autonomousSettings.enabled)"),
      "nor re-open it after login"
    );
    const loadPage = MAIN.slice(MAIN.indexOf('ipcMain.on("LoadPage"'), MAIN.indexOf('ipcMain.on("HistoryNavClaim"'));
    ok(
      loadPage.includes('endsWith("renderer/LoginPage/index.html")') &&
        loadPage.includes("autonomousAdmin = false;") &&
        loadPage.includes("CloseAutonomousWindow();"),
      "signing out closes the kiosk and drops the admin session"
    );
    // Kiosk page: inert for any account that is not an admin.
    ok(
      KIOSK_JS.includes('if (typeof getRole === "function" && getRole() !== "1") return;'),
      "the kiosk page stays inert for a worker"
    );
    ok(
      KIOSK_JS.includes("if (typeof isAutonomousModeEnabled === \"function\" && !isAutonomousModeEnabled())"),
      "and never starts a scan without the admin mode"
    );
  });

  await check("the preload exposes the autonomous bridge", () => {
    for (const method of [
      "AutonomousGetSettings",
      "AutonomousDisplays",
      "AutonomousSetEnabled",
      "AutonomousSetDisplay",
      "AutonomousSetAdmin",
      "AutonomousEnsure",
      "AutonomousOpenAutoSave",
      "OnAutonomousSettings",
      "OnScanProcessing",
    ]) {
      ok(PRELOAD.includes(`${method}:`), `${method} is exposed`);
    }
  });

  await check("common.js carries the helpers and both languages' strings", () => {
    for (const fn of [
      "isAutonomousModeEnabled",
      "setAutonomousModeEnabled",
      "getAutonomousDisplayId",
      "setAutonomousDisplayId",
    ]) {
      ok(COMMON.includes(`function ${fn}(`), `${fn} exists`);
    }
    for (const key of [
      "settings.autonomous",
      "settings.autonomousHint",
      "autonomous.toggle",
      "autonomous.on",
      "autonomous.off",
      "autonomous.savedOn",
      "autonomous.savedOff",
      "settings.autonomousDisplay",
      "settings.autonomousDisplayHint",
      "settings.autonomousDisplayAuto",
      "settings.autonomousDisplaySaved",
    ]) {
      const hits = COMMON.split(`"${key}"`).length - 1;
      ok(hits >= 2, `${key} is in both dictionaries (${hits})`);
    }
  });
  await check("the kiosk page runs the autonomous walk-in", () => {
    ok(KIOSK_HTML.includes('src="Autonomous.js"') && KIOSK_HTML.includes('href="Autonomous.css"'), "its files are linked");
    ok(KIOSK_HTML.includes('id="IdleScreen"') && KIOSK_HTML.includes('id="ProcessingScreen"'), "the idle and loading screens");
    ok(KIOSK_HTML.includes('id="DoneScreen"') && KIOSK_HTML.includes('id="ErrorScreen"'), "the done and error screens");
    ok(KIOSK_JS.includes("bridge.OnScanProcessing(") && KIOSK_JS.includes('setState("processing")'), "the loading animation follows the read");
    const open = KIOSK_JS.slice(KIOSK_JS.indexOf("window.bridge.BulinsOpen({"), KIOSK_JS.indexOf("} catch (err) {\n      started ="));
    ok(open.includes('mode: "walkin"') && open.includes("autonomous: true"), "the visit is autonomous");
    ok(open.includes('source: "scan"') && open.includes("scanId:"), "and belongs to the scan");
    ok(KIOSK_JS.includes("ScansTouchPending("), "the scan is claimed");
    ok(KIOSK_JS.includes('localStorage.setItem("autoSaveInsurance", "1")'), "a completed visit hands off to the auto-save");
    ok(KIOSK_JS.includes("bridge.AutonomousOpenAutoSave()"), "and opens the auto-save form");
    ok(KIOSK_JS.includes("handleBulinsClosed("), "the portal's close is handled");
  });

  await check("the kiosk starts on a language + country landing page, then the scan screen", () => {
    ok(KIOSK_HTML.includes('id="StartScreen"'), "the landing screen exists");
    ok(KIOSK_HTML.includes('id="StartLangTr"') && KIOSK_HTML.includes('id="StartLangEn"'), "the language choices");
    ok(KIOSK_HTML.includes('id="StartCountrySearch"') && KIOSK_HTML.includes('id="StartCountryList"'), "the country filter and list");
    ok(KIOSK_HTML.includes('id="StartContinue"'), "the Continue button");
    ok(
      KIOSK_HTML.indexOf('id="StartScreen"') < KIOSK_HTML.indexOf('id="IdleScreen"'),
      "the landing comes before the scan screen"
    );
    ok(
      KIOSK_HTML.includes("flagcdn.com/w80/tr.png") && KIOSK_HTML.includes("flagcdn.com/w80/gb.png"),
      "the language choices carry their flags"
    );
    ok(KIOSK_JS.includes('start: "StartScreen"') && KIOSK_JS.includes('setState("start")'), "the kiosk opens on the landing page");
    ok(KIOSK_JS.includes("START_COUNTRY_CODES") && KIOSK_JS.includes("https://flagcdn.com/w80/"), "every country is offered with its flag");
    ok(KIOSK_JS.includes('a === "TR" && b !== "TR"'), "Turkey is listed first");
    ok(KIOSK_JS.includes('const landingState = { lang: "tr", country: "TR" }'), "Turkey is the default country");
    ok(KIOSK_JS.includes("function renderStartScreen()") && KIOSK_JS.includes("function renderStartCountries()"), "the landing is drawn");
    ok(KIOSK_JS.includes('StartLangTr.addEventListener("click"') && KIOSK_JS.includes('StartLangEn.addEventListener("click"'), "the language buttons switch the landing's language");
    ok(KIOSK_JS.includes("StartCountrySearch.addEventListener(\"input\""), "the country filter narrows the list");
    const confirm = KIOSK_JS.slice(
      KIOSK_JS.indexOf("function confirmLanding()"),
      KIOSK_JS.indexOf("function kioskLang()")
    );
    ok(confirm.includes("startChoice = {") && confirm.includes("lang:") && confirm.includes("country:"), "Continue keeps the chosen language and country");
    ok(confirm.includes('setState("idle")'), "Continue transitions to the scan screen");
    const open = KIOSK_JS.slice(KIOSK_JS.indexOf("window.bridge.BulinsOpen({"), KIOSK_JS.indexOf("} catch (err) {\n      started ="));
    ok(open.includes("autoLang: choice.lang") && open.includes("autoCountry: choice.country"), "the choice travels with the visit to the wizard");
    ok(KIOSK_JS.includes("if (!startChoice) return;"), "no scan starts while the landing page is up");
    ok(/startChoice = null;\s*setState\("start"\);/.test(KIOSK_JS), "a finished customer returns to the landing page");
  });

  await check("the injected script carries the autonomous wizard", () => {
    ok(FIELDS.includes("autonomous: source.autonomous === true"), "the payload flag");
    ok(FIELDS.includes("if (PAYLOAD.autonomous === true) {"), "the wizard is gated on it");
    ok(FIELDS.includes(".auto-shell{position:fixed") && FIELDS.includes("background:#1e222a"), "the dark touch shell");
    ok(!FIELDS.includes("AUTO_KB_ROWS") && !FIELDS.includes("autoKb"), "no hand-made keyboard: native inputs use Windows' own");
    ok(FIELDS.includes('input.setAttribute("inputmode", "numeric")'), "number/date fields ask for the numeric keyboard");
    ok(FIELDS.includes("var AUTO_TEXT = {") && FIELDS.includes('stepLang: "Dil Seçimi"'), "Turkish and English wizard labels");
    ok(FIELDS.includes("var autoRenderLanguage = function") && FIELDS.includes("var autoRenderCountries = function"), "language then country screens");
    ok(FIELDS.includes("AUTO_COUNTRY_CODES") && FIELDS.includes("https://flagcdn.com/w80/"), "every country carries a flag");
    ok(FIELDS.includes("var autoClearButton = function") && FIELDS.includes('"auto-clear"'), "the clear X beside every input");
    ok(FIELDS.includes(".auto-btn-issue{background:#2b5aa7") && !FIELDS.includes(".auto-btn-issue{background:#3fb950"), "the bottom save button is dark blue, not green");
    ok(
      FIELDS.includes(".auto-shell::-webkit-scrollbar,.auto-shell ::-webkit-scrollbar{width:12px;height:12px;}") &&
        FIELDS.includes(".auto-shell::-webkit-scrollbar-thumb,.auto-shell ::-webkit-scrollbar-thumb{background-color:rgba(154,163,178,.28)") &&
        FIELDS.includes(".auto-shell ::-webkit-scrollbar-thumb:active{background-color:rgba(79,140,255,.55);}") &&
        FIELDS.includes(".auto-shell,.auto-shell *{scrollbar-width:initial;scrollbar-color:initial;}"),
      "the wizard's scrollbar pills are scoped inside its shadow tree"
    );
    ok(FIELDS.includes('autoText("nextStep")') && !FIELDS.includes("Issue policy"), "the save button says Next step, not Issue policy");
    ok(FIELDS.includes("var findSaveTarget = function"), "the portal's save control is found");
    ok(FIELDS.includes('"autoIssue"'), "the save control button id stays");
    ok(FIELDS.includes("autoRenderSaved"), "the saved-page screen");
    ok(FIELDS.includes("PAYLOAD.autonomous !== true &&"), "the worker's small arrows stay hidden");
    ok(FIELDS.includes('if (typeof __autonomousRefresh === "function") __autonomousRefresh();'), "the wizard follows fills and syncs");
  });
  await check("the real portal never flashes between the wizard's pages", () => {
    const VIEW_PRELOAD = read("renderer/bulinsViewPreload.js");
    ok(VIEW_PRELOAD.includes("BulinsViewAutonomous"), "the view preload asks whether the visit is the kiosk's");
    ok(VIEW_PRELOAD.includes("__insurance_auto_cover__"), "and covers the page from its first paint");
    ok(VIEW_PRELOAD.includes("z-index:2147483500"), "the cover sits below the overlay shell");
    ok(FIELDS.includes(".auto-shell{position:fixed;left:0;top:0;right:0;bottom:0;z-index:2147483600"), "the overlay shell stays above the cover");
    ok(MAIN.includes('ipcMain.on("BulinsViewAutonomous"'), "main answers the synchronous question");
    ok(MAIN.includes("event.returnValue = Boolean("), "with a plain boolean");
    ok(
      VIEW_PRELOAD.includes("__insurance_auto_page_css__") &&
        VIEW_PRELOAD.includes("overflow:hidden!important;background:#1e222a!important;") &&
        VIEW_PRELOAD.includes("scrollbar-width:none!important;") &&
        VIEW_PRELOAD.includes('root.style.setProperty("overflow", "hidden", "important")'),
      "the portal page itself is dark and scrollbar-less while the wizard is up"
    );
    ok(
      BULINS.includes('view.setBackgroundColor(this.isAutonomousVisit() ? "#1e222a" : "#ffffff")'),
      "the view's own unpainted background is dark (no white flash between pages)"
    );
    ok(
      FIELDS.includes(".auto-shell.auto-nav-busy::after") &&
        FIELDS.includes("var autoShowNavVeil = function"),
      "a dark veil covers the old page while the portal postback runs"
    );
  });
  await check("the kiosk keeps its own Bulins login (no expiry) and Settings can delete it", () => {
    const CREDS = read("src/autonomousCredentials.js");
    ok(CREDS.includes("class AutonomousCredentialStore"), "the encrypted store exists");
    ok(!CREDS.includes("12 * 60 * 60"), "it is not the 12-hour store");
    ok(MAIN.includes("new AutonomousCredentialStore({"), "main creates the kiosk login store");
    ok(MAIN.includes('ipcMain.handle("AutonomousCredentialsStatus"'), "the status is answered");
    ok(MAIN.includes('ipcMain.handle("AutonomousCredentialsSave"'), "the login screen can save it");
    ok(MAIN.includes('ipcMain.handle("AutonomousCredentialsDelete"'), "Settings can delete it");
    ok(MAIN.includes('BroadcastToWindows("AutonomousCredentialsChanged"'), "every change is broadcast");
    ok(MAIN.includes("safeStorage.isEncryptionAvailable()"), "it is encrypted with safeStorage (never plaintext)");
    ok(MAIN.includes("getAutonomousCredentials: () => AutonomousCredentialPair()"), "the portal controller reads it");
    ok(MAIN.includes('context.reason === "login-failed"'), "a refused login is noticed");
    ok(MAIN.includes("autonomousLoginRejected = true;"), "the kiosk asks for the login again");
    const onClosed = MAIN.slice(MAIN.indexOf("onClosed: (context) =>"), MAIN.indexOf("onErrors:"));
    ok(onClosed.includes("entry.active = false;"), "an unissued autonomous visit returns its scan to the queue");

    ok(BULINS.includes("isAutonomousVisit() {"), "the controller knows an autonomous visit");
    ok(BULINS.includes("autonomousCredentials() {"), "and reads the kiosk's own pair");
    ok(
      /isAutonomousVisit\(\)\s*\?\s*this\.autonomousCredentials\(\)\s*:\s*this\.credentials\(\)/.test(BULINS),
      "the portal signs in with the kiosk login"
    );
    ok(
      /if \(!this\.isAutonomousVisit\(\)\) \{\s*this\.credentials\(\);\s*\}/.test(BULINS),
      "an autonomous visit never starts the worker's 12-hour window"
    );
    ok(BULINS.includes("keepAutonomousLoginCookies(ses)"), "the kiosk's portal cookies are kept alive (no 12h cut)");
    ok(
      !BULINS.slice(
        BULINS.indexOf("async keepAutonomousLoginCookies"),
        BULINS.indexOf("handleLoginState(url)")
      ).includes("expireCredentials"),
      "the kiosk login is never expired"
    );
    const loginState = BULINS.slice(BULINS.indexOf("handleLoginState(url) {"), BULINS.indexOf("complete() {"));
    const autonomousBranch = loginState.slice(
      loginState.indexOf("if (this.isAutonomousVisit()) {"),
      loginState.indexOf("this.clearCredentials(")
    );
    ok(autonomousBranch.includes('this.close("login-failed")'), "a refused kiosk login ends the visit");
    ok(!autonomousBranch.includes("clearCredentials"), "and never deletes the saved pair (Settings does)");
    ok(BULINS.includes('context.reason = String(reason || "");'), "the close reason reaches main");

    ok(PRELOAD.includes("AutonomousCredentialsStatus:"), "the bridge exposes the status");
    ok(PRELOAD.includes("AutonomousCredentialsSave:"), "the bridge exposes the save");
    ok(PRELOAD.includes("AutonomousCredentialsDelete:"), "the bridge exposes the delete");
    ok(PRELOAD.includes("OnAutonomousCredentialsChanged:"), "the bridge exposes the change event");

    const card = BOARD.slice(
      BOARD.indexOf("function autonomousSettingsCard()"),
      BOARD.indexOf("async function syncAutonomousMode()")
    );
    ok(card.includes("AutonomousCredentialsStatus"), "the Settings card shows the kiosk login");
    ok(card.includes("AutonomousCredentialsDelete"), "and has the delete button");
    ok(card.includes('"autonomous.credentialsDelete"'), "with its own label");
    ok(BOARD.includes("OnAutonomousCredentialsChanged"), "the Settings tab follows changes");

    for (const key of [
      "settings.autonomousCredentials",
      "settings.autonomousCredentialsHint",
      "autonomous.credentialsSaved",
      "autonomous.credentialsNone",
      "autonomous.credentialsDelete",
      "autonomous.credentialsDeleted",
    ]) {
      const hits = COMMON.split(`"${key}"`).length - 1;
      ok(hits >= 2, `${key} is in both dictionaries (${hits})`);
    }
  });

  await check("the kiosk shows a login screen until the Bulins login is saved", () => {
    ok(KIOSK_HTML.includes('id="LoginScreen"'), "the login screen exists");
    ok(KIOSK_HTML.includes('id="LoginUsername"') && KIOSK_HTML.includes('id="LoginPassword"'), "with username and password fields");
    ok(KIOSK_HTML.includes('id="LoginSubmit"'), "and a sign-in button");
    ok(KIOSK_HTML.includes('id="LoginKeyboard"'), "and its on-screen keyboard");
    ok(KIOSK_JS.includes("AutonomousCredentialsStatus()"), "the kiosk asks for the login state");
    ok(KIOSK_JS.includes("bridge.AutonomousCredentialsSave("), "the login screen saves the pair");
    ok(KIOSK_JS.includes("OnAutonomousCredentialsChanged("), "deleting it in Settings re-opens the login screen");
    ok(KIOSK_JS.includes("function credentialsReady()"), "nothing starts without the login");
    ok(/if \(!credentialsReady\(\)\) return;/.test(KIOSK_JS), "scans wait while the login screen is up");
    ok(KIOSK_JS.includes('context.reason === "login-failed"'), "a refused login shows the login screen again");
    ok(KIOSK_JS.includes("function renderLoginKeyboard()"), "the login keyboard is drawn");
  });

  await check("an autonomous visit never leaves a blank or stuck portal view", () => {
    ok(BULINS.includes("AUTONOMOUS_PAGE_LOAD_TIMEOUT_MS"), "a page-load timeout exists");
    ok(BULINS.includes("this.loadWatch = setTimeout("), "the load watchdog is armed in open()");
    ok(BULINS.includes("clearTimeout(this.loadWatch)"), "and cleared when a page loads / the visit ends");
    const fail = BULINS.slice(BULINS.indexOf('wc.on("did-fail-load"'), BULINS.indexOf('wc.on("before-input-event"'));
    ok(
      fail.includes('if (this.isAutonomousVisit() && this.isOpen) this.close("page-load")'),
      "a failed page load ends the autonomous visit"
    );
    ok(BULINS.includes('this.close("page-load");'), "the load timeout closes the visit");
    ok(BULINS.includes("AUTONOMOUS_LOGIN_TIMEOUT_MS"), "a login-stall timeout exists");
    ok(BULINS.includes("this.loginWatch = setTimeout("), "the login watchdog is armed on the login page");
    ok(BULINS.includes('this.close("login-required");'), "a login page with no saved login ends the visit");
    ok(BULINS.includes('this.close("login-failed");'), "a stalled automatic login ends the visit as refused");
    const open = MAIN.slice(MAIN.indexOf('ipcMain.handle("BulinsOpen"'), MAIN.indexOf('ipcMain.handle("BulinsStart"'));
    ok(open.includes("if (context && context.autonomous === true) {"), "main treats an autonomous open separately");
    ok(
      /if \(context && context\.autonomous === true\)[\s\S]*?void OpenScanWindowForVisit\(context\);/.test(open),
      "the worker's scan side window only opens for the worker's visits"
    );
    ok(open.includes("LogScan("), "the kiosk visit is logged to scans.log");
  });

  await check("after the automatic kiosk login the visit opens the border form", () => {
    // The portal's login returns to its own menu (…/ims/home/index.isc), not to
    // the border form: a worker clicks the menu entry, the kiosk has no menu.
    ok(
      BULINS.includes("const BULINS_FORM_URL_PATTERN = /\\/ims\\/tpl\\//i;"),
      "the portal's form steps are told apart from its menu"
    );
    const openForm = BULINS.slice(
      BULINS.indexOf("  openAutonomousForm() {"),
      BULINS.indexOf("  handleLoginState(url) {")
    );
    ok(openForm.includes("if (!this.isAutonomousVisit() || !this.isOpen) return;"), "the kiosk only");
    ok(openForm.includes("wc.loadURL(BULINS_START_URL)"), "the border form is opened");
    ok(
      openForm.includes("BULINS_FORM_URL_PATTERN.test(current) || isBulinsLoginUrl(current)"),
      "never on a form step or the login page"
    );
    ok(openForm.includes("if (this.autonomousFormNav >= 2) return;"), "bounded, never a redirect loop");
    ok(openForm.includes('this.close("page-load")'), "a form that cannot open ends the visit");
    const login = BULINS.slice(
      BULINS.indexOf("  handleLoginState(url) {"),
      BULINS.indexOf('  // The worker pressed "Mark as completed"')
    );
    ok(login.includes("const autoLoggedIn = this.autoLoginAttempts > 0;"), "the automatic login is noticed");
    ok(/this\.autoLoginAttempts = 0;[\s\S]*if \(autoLoggedIn\) this\.openAutonomousForm\(\);/.test(login), "the form opens right after it");
    ok(BULINS.includes("this.autonomousFormNav = 0;"), "a new visit starts the count over");
    ok(
      /const targetUrl =[\s\S]*?this\.context\.autonomous !== true \|\|[\s\S]*?BULINS_FORM_URL_PATTERN\.test\(this\.lastPageUrl\)/.test(BULINS),
      "a kiosk visit never resumes on the portal's menu"
    );
  });

  await check("the kiosk page recovers from a stuck spinner or a lost close", () => {
    ok(KIOSK_JS.includes("function reconcileVisit()"), "an open visit is reconciled with main");
    ok(KIOSK_JS.includes("void reconcileVisit();"), "the poll checks it");
    ok(KIOSK_JS.includes('if (state === "idle" || state === "processing") void checkPendingScans();'), "the poll also runs under the processing screen");
    ok(KIOSK_JS.includes("processingSince"), "a spinner with no scan behind it is timed out");
    ok(KIOSK_JS.includes("function scanCooldownActive("), "a failed scan waits before a retry");
    ok(KIOSK_JS.includes("process.env") === false, "no process access in the renderer");
    ok(
      KIOSK_JS.includes('context.reason === "login-failed" || context.reason === "login-required"'),
      "login-required shows the login screen too"
    );
    ok(KIOSK_JS.includes("function klog("), "the kiosk logs its steps");
  });

  await check("the wizard never dies silently into an empty screen", () => {
    ok(FIELDS.includes("var autoShowError = function"), "a wizard failure is drawn, never a blank screen");
    ok(FIELDS.includes('shadow.getElementById ? shadow.getElementById("autoShell") : null'), "an earlier shell is replaced by the latest injection");
    ok(FIELDS.includes("if (!PAYLOAD.scan || PAYLOAD.autonomous === true || !el) return;"), "no scan badges float over the wizard");
    ok(FIELDS.includes("if (PAYLOAD.scan && PAYLOAD.autonomous !== true) positionMarkers();"), "no scan markers on the kiosk");
    ok(FIELDS.includes('autoText("emptyPage")') || FIELDS.includes('"autoEmptyPage"'), "an empty portal page says so instead of showing a bare hint");
    const nav = FIELDS.slice(FIELDS.indexOf("var autoUpdateNav = function"), FIELDS.indexOf("var autoBuildShell = function"));
    ok(nav.includes("} catch (err) {"), "nav detection failures hide the buttons safely");
  });

  // --- the injected touch wizard (the real OVERLAY_SCRIPT, fake portal) -----
  const findClass = (root, cls) =>
    fakeFind(root, (node) => node.className.split(/\s+/).includes(cls));
  function fakeFind(root, predicate) {
    const out = [];
    const walk = (node) => {
      for (const child of node.children || []) {
        if (predicate(child)) out.push(child);
        walk(child);
      }
    };
    walk(root);
    return out;
  }

  // Walk the two opening screens (language, then country with Turkey already
  // selected) to reach the portal's field form.
  function languageThenCountry(shadow, langId = "autoLangEn") {
    const langBtn = shadow.getElementById(langId);
    ok(langBtn, "the language choice is shown first");
    langBtn.click();
    const next = shadow.getElementById("autoNext");
    ok(next, "the country screen has a Next button");
    next.click();
  }

  await check("the wizard starts with language and country, then draws the touch form", () => {
    const page = fakePage();
    const nameInput = page.makeInput({
      name: "border.ClientFullName",
      placeholder: "Име на клиента",
    });
    const country = page.makeInput({
      tag: "select",
      name: "border.Country.ID",
      placeholder: "Държава",
      options: [
        { text: "--- изберете ---", value: "0" },
        { text: "Турция", value: "59" },
        { text: "Германия", value: "8" },
      ],
      selectedIndex: 0,
    });
    const colour = page.makeInput({
      tag: "select",
      name: "colour",
      placeholder: "Цвят",
      options: [
        { text: "--- изберете ---", value: "0" },
        { text: "Бял", value: "1" },
        { text: "Черен", value: "2" },
      ],
      selectedIndex: 0,
    });
    const next = page.makeButton("Напред");
    page.makeButton("Назад");
    const payload = overlayPayload(
      {
        mode: "walkin",
        source: "scan",
        scanFile: "C:\\Scans\\doc.jpg",
        autonomous: true,
        visitId: "v1",
        fields: { OwnerName: "Иван Петров" },
      },
      { ready: true, fill: true, issued: false }
    );
    runOverlay(page, payload);
    const shadow = page.overlayShadow();
    ok(shadow, "the overlay host exists");
    const shell = shadow.getElementById("autoShell");
    ok(shell, "the kiosk shell is drawn");
    ok(
      page
        .findAll(shell, (node) => node.tagName === "STYLE")
        .some((s) => s.textContent.includes(".auto-shell") && s.textContent.includes("#1e222a")),
      "the dark theme is injected"
    );
    ok(!shadow.getElementById("autoKb"), "no hand-made keyboard is drawn");
    eq(shadow.getElementById("back").style.display, "none", "the worker's back button is hidden");
    eq(shadow.getElementById("nav").style.display, "none", "the worker's small arrows are hidden");

    // The first screen is the language choice (Türkçe / English), not the form.
    ok(!shadow.getElementById("autoLang").classList.contains("auto-hidden"), "language screen first");
    ok(shadow.getElementById("autoFields").classList.contains("auto-hidden"), "the form waits");
    eq(shadow.getElementById("autoLangTr").textContent, "Türkçe", "Turkish choice");
    eq(shadow.getElementById("autoLangEn").textContent, "English", "English choice");
    shadow.getElementById("autoLangEn").click();

    // Then the country screen: Turkey first and selected by default, with flags.
    ok(!shadow.getElementById("autoCountry").classList.contains("auto-hidden"), "country screen second");
    const items = findClass(shell, "auto-country-item");
    ok(items.length >= 3, "the portal's countries are listed");
    ok(items[0].textContent.includes("Turkey"), "Turkey is first");
    ok(items[0].className.includes("selected"), "Turkey is the default selection");
    const flags = page.findAll(shadow.getElementById("autoCountry"), (node) => node.tagName === "IMG");
    ok(flags.length >= 3, "every country has a flag");
    ok(flags[0].getAttribute("src").includes("flagcdn.com/w80/tr.png"), "the Turkish flag");
    const search = findClass(shadow.getElementById("autoCountry"), "auto-country-search")[0];
    ok(search, "a search input sits on top of the list");
    search.value = "germ";
    search.dispatchEvent({ type: "input" });
    eq(findClass(shell, "auto-country-item").length, 1, "the search filters by name");
    ok(findClass(shell, "auto-country-item")[0].textContent.includes("Germany"), "Germany is found");
    search.parentNode.children[0].click();
    eq(search.value, "", "the X clears the country search");
    ok(findClass(shell, "auto-country-item")[0].textContent.includes("Turkey"), "the list is back");

    // Changing the language from the header re-labels the wizard.
    shadow.getElementById("autoLangSwitchTr").click();
    eq(shadow.getElementById("autoNext").textSpan.textContent, "İleri", "Turkish Next");
    ok(shadow.getElementById("autoCountry").textContent.includes("Ülke Seçimi"), "Turkish country title");
    shadow.getElementById("autoLangSwitchEn").click();
    eq(shadow.getElementById("autoNext").textSpan.textContent, "Next", "English Next");
    ok(shadow.getElementById("autoCountry").textContent.includes("Select country"), "English country title");

    // Picking Germany sets the portal's own country select; Next opens the form.
    const german = findClass(shell, "auto-country-item").find((node) => node.textContent.includes("Germany"));
    ok(german, "Germany is listed");
    german.click();
    eq(country.selectedIndex, 2, "the portal country select got Germany");
    ok(country._dispatched.includes("change"), "its change event fired");
    shadow.getElementById("autoNext").click();
    ok(shadow.getElementById("autoCountry").classList.contains("auto-hidden"), "the country screen closes");
    ok(!shadow.getElementById("autoFields").classList.contains("auto-hidden"), "the form is shown");
    eq(findClass(shell, "auto-pick").length, 1, "the country is not asked again as a picker");

    eq(nameInput.value, "Иван Петров", "runFill typed the scanned owner name");
    const textCard = findClass(shadow.getElementById("autoFields"), "auto-input")[0];
    ok(textCard, "the touch input is drawn");
    eq(textCard.value, "Иван Петров", "the wizard mirrors the portal's value");
    const clearBtn = textCard.parentNode.children[0];
    ok(clearBtn.className.includes("auto-clear"), "a large X sits left of the input");
    eq(clearBtn.textContent, "✕", "the X label");
    clearBtn.click();
    eq(textCard.value, "", "the X cleared the wizard input");
    eq(nameInput.value, "", "and the portal input");
    eq(nameInput.getAttribute("data-insurance-worker-cleared"), "1", "the cleared value is marked");

    // Typing goes straight into the native input (the Windows keyboard types it).
    textCard.value = "Иван Петров";
    textCard.dispatchEvent({ type: "input" });
    eq(nameInput.value, "Иван Петров", "the portal input follows the typing");
    ok(nameInput._dispatched.includes("input"), "the portal sees an input event");
    eq(nameInput.getAttribute("data-insurance-worker-edited"), "1", "marked as the customer's edit");
    textCard.dispatchEvent({ type: "blur" });
    ok(nameInput._dispatched.includes("change"), "the portal sees the final change");

    const pick = findClass(shell, "auto-pick")[0];
    ok(pick, "the select is a big touch picker");
    pick.click();
    const box = findClass(shell, "auto-pick-box")[0];
    ok(box, "the picker opens");
    const option = page.findAll(
      box,
      (node) => node.className.includes("auto-pick-item") && node.textContent === "Черен"
    )[0];
    ok(option, "the portal's own options are offered");
    option.click();
    eq(colour.selectedIndex, 2, "the portal select changed");
    ok(colour._dispatched.includes("change"), "its change event fired");
    ok(!findClass(shell, "auto-pick-box").length, "the picker closes after the pick");
    eq(findClass(shell, "auto-pick-value")[0].textContent, "Черен", "the new option is shown");

    eq(shadow.getElementById("autoNext").style.display, "flex", "Next is shown");
    eq(shadow.getElementById("autoPrev").style.display, "flex", "Back is shown");
    eq(shadow.getElementById("autoIssue").style.display, "none", "no Issue button on this page");
    shadow.getElementById("autoNext").click();
    ok(next.clicked === true, "Next clicked the portal's own next control");
    ok(shell.classList.contains("auto-nav-busy"), "the dark veil covers the page while it navigates");
  });
  await check("a date card in the wizard gets a calendar that writes the portal's date", () => {
    const page = fakePage();
    const start = page.makeInput({
      name: "contract.ContractBegin",
      placeholder: "Начална дата",
      value: "19.11.2026",
    });
    const payload = overlayPayload(
      {
        mode: "walkin",
        source: "scan",
        scanFile: "C:\\Scans\\doc.jpg",
        autonomous: true,
        visitId: "vDate",
        fields: {},
      },
      { ready: true, fill: false, issued: false }
    );
    runOverlay(page, payload);
    const shadow = page.overlayShadow();
    shadow.getElementById("autoLangEn").click();
    shadow.getElementById("autoNext").click();
    const shell = shadow.getElementById("autoShell");
    ok(!shadow.getElementById("autoFields").classList.contains("auto-hidden"), "the form is shown");
    const dateBtn = findClass(shell, "auto-date-btn")[0];
    ok(dateBtn, "the date field has a calendar button");
    dateBtn.click();
    const box = findClass(shell, "auto-date-box")[0];
    ok(box, "the calendar opens");
    const day = page.findAll(
      box,
      (node) => node.getAttribute && node.getAttribute("data-iso") === "2026-11-20"
    )[0];
    ok(day, "the day cell is drawn");
    day.click();
    eq(start.value, "20.11.2026", "the portal input got the picked day in its own format");
    ok(!findClass(shell, "auto-date-box").length, "the calendar closes after the pick");
  });
  await check("the bottom save button says Next step and clicks the portal's own save control", () => {
    const page = fakePage();
    page.makeInput({
      tag: "select",
      name: "border.ValidityMonths",
      placeholder: "Период",
      options: [{ text: "1 AY", value: "1" }],
      selectedIndex: 0,
    });
    const save = page.makeButton("Запиши");
    const payload = overlayPayload(
      {
        mode: "walkin",
        source: "scan",
        scanFile: "f.jpg",
        autonomous: true,
        visitId: "v2",
        fields: {},
      },
      { ready: true, fill: true, issued: false }
    );
    runOverlay(page, payload);
    const shadow = page.overlayShadow();
    languageThenCountry(shadow);
    eq(shadow.getElementById("autoIssue").style.display, "flex", "the save button is shown where the portal saves");
    eq(shadow.getElementById("autoNext").style.display, "none", "Next is hidden when the save button covers it");
    eq(shadow.getElementById("autoIssue").textSpan.textContent, "Next step", "it says Next step, not Issue policy");
    shadow.getElementById("autoIssue").click();
    ok(save.clicked === true, "the portal's save button was clicked");
    eq(shadow.getElementById("autoIssue").textSpan.textContent, "Saving…", "the saving state");
    ok(
      shadow.getElementById("autoShell").classList.contains("auto-nav-busy"),
      "the dark veil stays up while the portal saves and navigates"
    );
  });

  await check("the country list has every country flagged, Turkey first, and filters by name", () => {
    const page = fakePage();
    const payload = overlayPayload(
      { mode: "walkin", source: "scan", scanFile: "f.jpg", autonomous: true, visitId: "vC", fields: {} },
      { ready: true, fill: false, issued: false }
    );
    runOverlay(page, payload);
    const shadow = page.overlayShadow();
    shadow.getElementById("autoLangEn").click();
    const shell = shadow.getElementById("autoShell");
    const items = findClass(shell, "auto-country-item");
    ok(items.length > 150, "all countries are offered");
    ok(items[0].textContent.includes("Turkey"), "Turkey is first");
    ok(items[0].className.includes("selected"), "and selected by default");
    ok(
      items.every((node) => !/[\u0400-\u04FF]/.test(node.textContent)),
      "no country name is left in Bulgarian"
    );
    const flags = page.findAll(shadow.getElementById("autoCountry"), (n) => n.tagName === "IMG");
    ok(flags.length === items.length, "every country has its flag");
    ok(flags.every((img) => img.getAttribute("src").includes("flagcdn.com/w80/")), "flags come from flagcdn");
    shadow.getElementById("autoPrev").click();
    ok(!shadow.getElementById("autoLang").classList.contains("auto-hidden"), "Back returns to the language choice");
    ok(shadow.getElementById("autoCountry").classList.contains("auto-hidden"), "the country screen hides");
    shadow.getElementById("autoLangTr").click();
    ok(!shadow.getElementById("autoCountry").classList.contains("auto-hidden"), "Turkish goes on to the countries");
    ok(findClass(shell, "auto-country-item")[0].textContent.includes("Türkiye"), "Turkey in Turkish");
    eq(shadow.getElementById("autoNext").textSpan.textContent, "İleri", "Turkish Next");
  });

  await check("the language and country survive portal pages; a new visit starts over", () => {
    const storage = memoryStorage();
    const makeCountry = (page) =>
      page.makeInput({
        tag: "select",
        name: "border.Country.ID",
        placeholder: "Държава",
        options: [
          { text: "--- изберете ---", value: "0" },
          { text: "Турция", value: "59" },
          { text: "Германия", value: "8" },
        ],
        selectedIndex: 0,
      });
    const page1 = fakePage({ storage });
    const country1 = makeCountry(page1);
    runOverlay(
      page1,
      overlayPayload(
        { mode: "walkin", source: "scan", scanFile: "f.jpg", autonomous: true, visitId: "v9", fields: {} },
        { ready: true, fill: false, issued: false }
      )
    );
    const shadow1 = page1.overlayShadow();
    shadow1.getElementById("autoLangTr").click();
    const german = findClass(shadow1.getElementById("autoShell"), "auto-country-item")
      .find((node) => node.textContent.includes("Almanya"));
    ok(german, "Almanya is listed in Turkish");
    german.click();
    shadow1.getElementById("autoNext").click();
    eq(country1.selectedIndex, 2, "page 1 got Germany");

    // The next portal page (same visit) skips the two opening screens.
    const page2 = fakePage({ storage });
    const country2 = makeCountry(page2);
    runOverlay(
      page2,
      overlayPayload(
        { mode: "walkin", source: "scan", scanFile: "f.jpg", autonomous: true, visitId: "v9", fields: {} },
        { ready: true, fill: false, issued: false }
      )
    );
    const shadow2 = page2.overlayShadow();
    ok(shadow2.getElementById("autoLang").classList.contains("auto-hidden"), "no language screen again");
    ok(shadow2.getElementById("autoCountry").classList.contains("auto-hidden"), "no country screen again");
    ok(!shadow2.getElementById("autoFields").classList.contains("auto-hidden"), "straight to the form");
    eq(shadow2.getElementById("autoNext").textSpan.textContent, "İleri", "Turkish is kept");
    eq(country2.selectedIndex, 2, "the next page re-applies Germany");

    // A new visit asks again.
    const page3 = fakePage({ storage });
    runOverlay(
      page3,
      overlayPayload(
        { mode: "walkin", source: "scan", scanFile: "f.jpg", autonomous: true, visitId: "v10", fields: {} },
        { ready: true, fill: false, issued: false }
      )
    );
    const shadow3 = page3.overlayShadow();
    ok(!shadow3.getElementById("autoLang").classList.contains("auto-hidden"), "a new visit starts with language");
  });

  await check("the wizard opens straight on the form when the landing page chose language and country", () => {
    const page = fakePage();
    const country = page.makeInput({
      tag: "select",
      name: "border.Country.ID",
      placeholder: "Държава",
      options: [
        { text: "--- изберете ---", value: "0" },
        { text: "Турция", value: "59" },
        { text: "Германия", value: "8" },
      ],
      selectedIndex: 0,
    });
    page.makeInput({ name: "border.ClientFullName", placeholder: "Име:" });
    runOverlay(
      page,
      overlayPayload(
        {
          mode: "walkin",
          source: "scan",
          scanFile: "f.jpg",
          autonomous: true,
          visitId: "vSeed",
          autoLang: "tr",
          autoCountry: "DE",
          fields: {},
        },
        { ready: true, fill: false, issued: false }
      )
    );
    const shadow = page.overlayShadow();
    ok(shadow.getElementById("autoLang").classList.contains("auto-hidden"), "no language screen again");
    ok(shadow.getElementById("autoCountry").classList.contains("auto-hidden"), "no country screen again");
    ok(!shadow.getElementById("autoFields").classList.contains("auto-hidden"), "straight to the form");
    const labels = findClass(shadow.getElementById("autoFields"), "auto-card-label").map((n) => n.textContent);
    ok(labels.includes("Ad Soyad"), `Turkish labels follow the landing choice (got ${JSON.stringify(labels)})`);
    eq(country.selectedIndex, 2, "the landing country is written into the portal select");
  });

  await check("the portal's Bulgarian field labels are translated in the wizard", () => {
    const page = fakePage();
    page.makeInput({ name: "border.ClientFullName", placeholder: "Име:" });
    page.makeInput({ name: "vehicle.dkn", placeholder: "Регистрационен номер (ДКН):" });
    page.makeInput({ name: "vehicle.RegistrationNumber", placeholder: "Номер на свидетелство за регистрация на МПС:" });
    page.makeInput({ name: "vehicle.rama", placeholder: "Рама:" });
    page.makeInput({ name: "vehicle.seats", placeholder: "Брой места" });
    page.makeInput({ name: "contract.ContractBegin", placeholder: "Начална дата на валидност:" });
    page.makeInput({
      name: "border.ValidityMonths",
      tag: "select",
      placeholder: "Период:",
      options: [{ text: "1 месеца", value: "1" }],
      selectedIndex: 0,
    });
    page.makeInput({ name: "some.check", type: "checkbox", placeholder: "Декларирам, че нося отговорност за данните." });
    runOverlay(
      page,
      overlayPayload(
        { mode: "walkin", source: "scan", scanFile: "f.jpg", autonomous: true, visitId: "vL", fields: {} },
        { ready: true, fill: false, issued: false }
      )
    );
    const shadow = page.overlayShadow();
    languageThenCountry(shadow, "autoLangTr");
    const shell = shadow.getElementById("autoShell");
    const labelsTr = findClass(shadow.getElementById("autoFields"), "auto-card-label").map((n) => n.textContent);
    for (const wanted of ["Ad Soyad", "Plaka (DKN)", "Tescil Belgesi No", "Şasi No (VIN)", "Koltuk Sayısı", "Başlangıç Tarihi", "Süre"]) {
      ok(labelsTr.includes(wanted), `Turkish label ${wanted} (got ${JSON.stringify(labelsTr)})`);
    }
    const checksTr = findClass(shadow.getElementById("autoFields"), "auto-check-text").map((n) => n.textContent);
    ok(checksTr.includes("Beyan"), "the declaration checkbox is translated to Turkish");
    ok(!labelsTr.some((text) => /[\u0400-\u04FF]/.test(text)), "no Bulgarian field label is left in Turkish mode");
    shadow.getElementById("autoLangSwitchEn").click();
    const labelsEn = findClass(shadow.getElementById("autoFields"), "auto-card-label").map((n) => n.textContent);
    for (const wanted of ["Full name", "Plate (DKN)", "Registration certificate no.", "VIN", "Number of seats", "Start date", "Duration"]) {
      ok(labelsEn.includes(wanted), `English label ${wanted} (got ${JSON.stringify(labelsEn)})`);
    }
    ok(
      findClass(shadow.getElementById("autoFields"), "auto-check-text").some((n) => n.textContent === "Declaration"),
      "the declaration checkbox is translated to English"
    );
  });

  await check("the non-Turk tax follows the country choice automatically", () => {
    const page = fakePage();
    const nonTurk = page.makeInput({
      type: "checkbox",
      id: "__insurance_nonturk__",
      placeholder: "Не-турчин (+5 €)",
    });
    nonTurk.addEventListener("click", () => {
      page.bridgeCalls.nonTurkCalls.push(nonTurk.checked);
    });
    page.makeInput({
      tag: "select",
      name: "border.Country.ID",
      placeholder: "Държава",
      options: [
        { text: "--- изберете ---", value: "" },
        { text: "Турция", value: "59" },
        { text: "Германия", value: "8" },
      ],
      selectedIndex: 0,
    });
    page.makeInput({ name: "border.ClientFullName", placeholder: "Име:" });
    runOverlay(
      page,
      overlayPayload(
        { mode: "walkin", source: "scan", scanFile: "f.jpg", autonomous: true, visitId: "vT", fields: {} },
        { ready: true, fill: false, issued: false }
      )
    );
    const shadow = page.overlayShadow();
    shadow.getElementById("autoLangEn").click();
    const shell = shadow.getElementById("autoShell");
    eq(nonTurk.checked, false, "Turkey (the default) has no non-Turk tax");
    const findCountry = (text) =>
      findClass(shell, "auto-country-item").find((node) => node.textContent.includes(text));
    findCountry("Germany").click();
    eq(nonTurk.checked, true, "another country turns the tax on automatically");
    eq(page.bridgeCalls.nonTurkCalls[page.bridgeCalls.nonTurkCalls.length - 1], true, "the app is told the tax applies");
    findCountry("Turkey").click();
    eq(nonTurk.checked, false, "choosing Turkey turns it back off");
    eq(page.bridgeCalls.nonTurkCalls[page.bridgeCalls.nonTurkCalls.length - 1], false, "the app is told it no longer applies");
    findCountry("Germany").click();
    shadow.getElementById("autoNext").click();
    eq(
      findClass(shadow.getElementById("autoFields"), "auto-check").length,
      0,
      "the non-Turk tax is not shown as a customer control"
    );
  });

  await check("a dependent dropdown (Model) shows a hint and picks up loaded/replaced options", () => {
    const page = fakePage();
    page.makeInput({
      tag: "select",
      name: "vehicle.make",
      placeholder: "Марка",
      options: [
        { text: "-", value: "-" },
        { text: "DACIA", value: "1" },
      ],
      selectedIndex: 0,
    });
    const model = page.makeInput({
      tag: "select",
      name: "vehicle.model",
      placeholder: "Модел",
      options: [],
      selectedIndex: 0,
    });
    runOverlay(
      page,
      overlayPayload(
        { mode: "walkin", source: "scan", scanFile: "f.jpg", autonomous: true, visitId: "vM", fields: {} },
        { ready: true, fill: false, issued: false }
      )
    );
    const shadow = page.overlayShadow();
    languageThenCountry(shadow);
    const shell = shadow.getElementById("autoShell");
    const fields = shadow.getElementById("autoFields");
    ok(
      findClass(fields, "auto-card-label").some((n) => n.textContent === "Model"),
      "the Model field is labelled in English"
    );
    let picks = findClass(fields, "auto-pick");
    eq(picks.length, 2, "make and model are pickers");
    eq(picks[1].children[0].textContent, "Choose make first", "the empty model says to choose the make first");
    picks[1].click();
    let box = findClass(shell, "auto-pick-box")[0];
    ok(box && box.textContent.includes("Choose make first"), "the empty picker explains itself");
    findClass(box, "auto-pick-close")[0].click();

    // The portal loads the model list (same select element).
    model.options = [
      { text: "-", value: "-" },
      { text: "Duster", value: "11" },
      { text: "Logan", value: "12" },
    ];
    shadow.__insuranceSync();
    picks = findClass(fields, "auto-pick");
    eq(picks[1].children[0].textContent, "Choose", "once options load the placeholder is localized");
    picks[1].click();
    box = findClass(shell, "auto-pick-box")[0];
    const duster = page
      .findAll(box, (n) => n.className.includes("auto-pick-item") && n.textContent === "Duster")[0];
    ok(duster, "the loaded models are offered");
    duster.click();
    eq(model.selectedIndex, 1, "the portal model select changed");

    // An ASP.NET partial postback replaces the element with a new node.
    const replacement = page.makeInput({
      tag: "select",
      name: "vehicle.model",
      placeholder: "Модел",
      options: [
        { text: "-", value: "-" },
        { text: "Sandero", value: "21" },
      ],
      selectedIndex: 0,
    });
    model.parentNode.removeChild(model);
    shadow.__insuranceSync();
    picks = findClass(fields, "auto-pick");
    picks[1].click();
    box = findClass(shell, "auto-pick-box")[0];
    const sandero = page
      .findAll(box, (n) => n.className.includes("auto-pick-item") && n.textContent === "Sandero")[0];
    ok(sandero, "a replaced select is rebound to the new portal node");
    sandero.click();
    eq(replacement.selectedIndex, 1, "the new portal select changed");
  });

  await check("long dropdowns get a filter input; short ones stay scroll-only", () => {
    const page = fakePage();
    const many = [{ text: "--- изберете ---", value: "0" }];
    for (let i = 1; i <= 25; i += 1) many.push({ text: "Model " + String(i).padStart(2, "0"), value: String(i) });
    page.makeInput({
      tag: "select",
      name: "vehicle.model",
      placeholder: "Модел",
      options: many,
      selectedIndex: 0,
    });
    const few = [{ text: "--- изберете ---", value: "0" }];
    for (let i = 1; i <= 15; i += 1) few.push({ text: "Цвят " + i, value: String(i) });
    page.makeInput({
      tag: "select",
      name: "vehicle.colour",
      placeholder: "Цвят",
      options: few,
      selectedIndex: 0,
    });
    runOverlay(
      page,
      overlayPayload(
        { mode: "walkin", source: "scan", scanFile: "f.jpg", autonomous: true, visitId: "vP", fields: {} },
        { ready: true, fill: false, issued: false }
      )
    );
    const shadow = page.overlayShadow();
    languageThenCountry(shadow);
    const shell = shadow.getElementById("autoShell");
    const fields = shadow.getElementById("autoFields");
    const picks = findClass(fields, "auto-pick");
    picks[0].click();
    let box = findClass(shell, "auto-pick-box")[0];
    const search = findClass(box, "auto-pick-search")[0];
    ok(search, "25 options get a search input on top");
    eq(search.getAttribute("placeholder"), "Search...", "localized placeholder");
    search.value = "17";
    search.dispatchEvent({ type: "input" });
    eq(findClass(box, "auto-pick-item").length, 1, "the filter narrows the picker list");
    ok(findClass(box, "auto-pick-item")[0].textContent.includes("Model 17"), "the matching option stays");
    search.parentNode.children[0].click();
    eq(search.value, "", "the X clears the picker filter");
    findClass(box, "auto-pick-close")[0].click();
    picks[1].click();
    box = findClass(shell, "auto-pick-box")[0];
    ok(!findClass(box, "auto-pick-search").length, "15 options need no search input");
  });

  await check("a same-document step swap removes the navigation veil and redraws the fields", () => {
    const page = fakePage();
    const oldInput = page.makeInput({ name: "vehicle.dkn", placeholder: "Регистрационен номер (ДКН):" });
    page.makeButton("Напред");
    runOverlay(
      page,
      overlayPayload(
        { mode: "walkin", source: "scan", scanFile: "f.jpg", autonomous: true, visitId: "vU", fields: {} },
        { ready: true, fill: false, issued: false }
      )
    );
    const shadow = page.overlayShadow();
    languageThenCountry(shadow);
    const shell = shadow.getElementById("autoShell");
    shadow.getElementById("autoNext").click();
    ok(shell.classList.contains("auto-nav-busy"), "the veil is up while the postback runs");
    oldInput.parentNode.removeChild(oldInput);
    page.makeInput({ name: "contract.ContractBegin", placeholder: "Начална дата на валидност:" });
    shadow.__insuranceSync();
    ok(!shell.classList.contains("auto-nav-busy"), "the veil comes off when the new step is drawn");
    ok(
      findClass(shadow.getElementById("autoFields"), "auto-card-label").some((n) => n.textContent === "Start date"),
      "the swapped screen's fields are drawn"
    );
  });

  await check("the saved page shows the kiosk's saved screen and payment choice", () => {
    const page = fakePage();
    const payload = overlayPayload(
      { mode: "walkin", source: "scan", scanFile: "f.jpg", autonomous: true, visitId: "v3", fields: {} },
      {
        ready: true,
        fill: false,
        issued: true,
        charge: { known: true, amount: 25, currency: "EUR", cardFee: 2 },
        payment: "Cash",
        downloads: { policy: true, invoice: false },
      }
    );
    runOverlay(page, payload);
    const shadow = page.overlayShadow();
    const saved = shadow.getElementById("autoSaved");
    eq(saved.style.display, "flex", "the saved screen is up");
    eq(shadow.getElementById("completeBanner").style.display, "none", "the worker's banner is hidden");
    ok(saved.textContent.includes("25.00 €"), "the tariff price is shown");
    const cardButton = page.findAll(
      saved,
      (node) => node.tagName === "BUTTON" && node.textContent.includes("Card")
    )[0];
    ok(cardButton, "the Card button exists");
    cardButton.click();
    eq(page.bridgeCalls.payments, ["Card"], "the payment choice reached the app");
    ok(saved.textContent.includes("27.00 €"), "the card fee is added");
    const callbacks = page.bridgeCalls.downloadCallbacks;
    ok(callbacks.length > 0, "the download listener is registered");
    callbacks[callbacks.length - 1]({ policy: true, invoice: true });
    ok(
      saved.textContent.includes("Печатане") || saved.textContent.includes("Printing"),
      "both PDFs here: printing"
    );
  });

  await check("the portal's login page shows a preparing screen, not a form", () => {
    const page = fakePage({ loginUrl: true });
    page.makeInput({ name: "username", placeholder: "Потребител" });
    const payload = overlayPayload(
      { mode: "walkin", source: "scan", scanFile: "f.jpg", autonomous: true, visitId: "v4", fields: {} },
      { ready: true, fill: false, issued: false }
    );
    runOverlay(page, payload);
    const shadow = page.overlayShadow();
    eq(shadow.getElementById("autoPrep").style.display, "flex", "the preparing screen is up");
    eq(shadow.getElementById("autoNav").style.display, "none", "no nav buttons on the login page");
  });

  await check("a worker's (non-autonomous) visit has no kiosk wizard", () => {
    const page = fakePage();
    page.makeInput({ name: "border.ClientFullName", placeholder: "Име на клиента" });
    page.makeButton("Напред");
    const payload = overlayPayload(
      { mode: "walkin", source: "scan", scanFile: "f.jpg", fields: { OwnerName: "Иван Петров" } },
      { ready: true, fill: true, issued: false }
    );
    runOverlay(page, payload);
    const shadow = page.overlayShadow();
    ok(!shadow.getElementById("autoShell"), "no kiosk shell");
    ok(!shadow.getElementById("autoKb"), "no keyboard");
    ok(shadow.getElementById("back").style.display !== "none", "the worker's back button stays");
    eq(shadow.getElementById("nav").style.display, "inline-flex", "the worker's arrows stay visible");
  });

  console.log(`\nautonomousMode: ${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
})();



