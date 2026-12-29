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
  const bridgeCalls = { payments: [], downloadCalls: [], completed: [], errors: [], downloadCallbacks: [], nonTurkCalls: [], cancels: [] };
  // Every alert the page raises (the portal's own validation alert is caught by
  // the kiosk wizard, so a blocked alert leaves this list empty).
  const alertCalls = [];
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
    cancelKiosk: () => bridgeCalls.cancels.push("kiosk"),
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
    alert: (message) => {
      alertCalls.push(String(message));
    },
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
    alertCalls,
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
    eq(overlayPayload({ mode: "walkin", autoLang: "bg" }, {}).autoLang, "bg", "Bulgarian is a kiosk language");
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
  await check("several kiosk logins: save, choose, delete, and the chosen one signs the kiosk in", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "autonomous-creds-"));
    try {
      const file = path.join(dir, "autonomous-credentials.json");
      const seal = (text) => Buffer.from("sealed:" + text, "utf8").toString("base64");
      const unseal = (payload) =>
        Buffer.from(String(payload), "base64")
          .toString("utf8")
          .replace(/^sealed:/, "");
      const store = new credentialModule.AutonomousCredentialStore({ file, seal, unseal });
      eq(store.list(), [], "nothing saved yet");
      ok(store.save("kiosk-a", "pass-a") === true, "the first login is saved");
      ok(store.save("kiosk-b", "pass-b") === true, "a second login is saved");
      eq(store.list(), ["kiosk-a", "kiosk-b"], "both are kept");
      eq(store.activeUsername(), "kiosk-b", "the newly saved login is the one used");
      eq(store.get(), { username: "kiosk-b", password: "pass-b" }, "the portal signs in with it");
      // Choose which saved login the kiosk signs in with.
      ok(store.select("kiosk-a") === true, "the chosen login is selected");
      eq(store.activeUsername(), "kiosk-a", "the choice is kept");
      eq(store.get(), { username: "kiosk-a", password: "pass-a" }, "the portal signs in with the chosen one");
      ok(store.select("nope") === false, "an unknown login is refused");
      eq(store.activeUsername(), "kiosk-a", "and the choice is untouched");
      // The next app / machine start (the first session of the day) keeps the
      // list and the chosen login: nothing has to be typed again.
      const reloaded = new credentialModule.AutonomousCredentialStore({ file, seal, unseal });
      eq(reloaded.list(), ["kiosk-a", "kiosk-b"], "the list persists across sessions");
      eq(reloaded.activeUsername(), "kiosk-a", "so does the chosen login");
      eq(reloaded.get("kiosk-b"), { username: "kiosk-b", password: "pass-b" }, "each login keeps its own password");
      ok(!fs.readFileSync(file, "utf8").includes("pass-b"), "no password is on disk in the clear");
      // Saving an already saved username replaces its password (one entry).
      ok(reloaded.save("KIOSK-B", "pass-b2") === true, "an existing login is updated");
      eq(reloaded.list(), ["kiosk-a", "KIOSK-B"], "one entry per username");
      eq(reloaded.get("kiosk-b"), { username: "KIOSK-B", password: "pass-b2" }, "with the new password");
      eq(reloaded.activeUsername(), "KIOSK-B", "and it becomes the one used");
      // Deleting the chosen login hands the kiosk over to the first remaining one.
      ok(reloaded.remove("kiosk-b") === true, "the chosen login is deleted");
      eq(reloaded.list(), ["kiosk-a"], "the other login stays");
      eq(reloaded.activeUsername(), "kiosk-a", "the first remaining login takes over");
      eq(reloaded.get(), { username: "kiosk-a", password: "pass-a" }, "and signs the kiosk in");
      ok(reloaded.remove("kiosk-a") === true, "the last login is deleted");
      eq(reloaded.list(), [], "the list is empty");
      eq(reloaded.get(), null, "nothing left to sign in with");
      ok(!fs.existsSync(file), "the file is removed");
      // A version 1 file (the single login of older builds) is read as one login.
      fs.writeFileSync(
        file,
        JSON.stringify({
          version: 1,
          payload: seal(JSON.stringify({ username: "old", password: "pw" })),
        }),
        "utf8"
      );
      const legacy = new credentialModule.AutonomousCredentialStore({ file, seal, unseal });
      eq(legacy.list(), ["old"], "the old single login is kept");
      eq(legacy.activeUsername(), "old", "as the one the kiosk uses");
      eq(legacy.get(), { username: "old", password: "pw" }, "with its password");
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
  const KIOSK_CSS = read("renderer/Autonomous/Autonomous.css");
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
    ok(MAIN.includes('kiosk.webContents.send("ScanActivity"'), "the scanning-now signal");
    const activity = MAIN.slice(MAIN.indexOf("onActivity: (info) =>"), MAIN.indexOf("onScan: (scan) =>"));
    ok(activity.includes("ActiveAutonomousWindow()"), "only while the kiosk window is open");
    ok(activity.includes("scanning: info.scanning === true"), "the scanner state travels with it");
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
      "AutonomousCancel",
      "OnAutonomousSettings",
      "OnScanProcessing",
      "OnScanActivity",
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
    ok(KIOSK_JS.includes("bridge.OnScanActivity("), "the scan screen follows the scanner working");
    ok(KIOSK_JS.includes('IdleScreen.classList.toggle("scanning", scanning)'), "the idle animation changes while the scanner writes");
    ok(KIOSK_JS.includes('scanningTitle: "Scanning now…"'), "the scan screen says scanning now");
    ok(KIOSK_JS.includes('scanningTitle: "Belge taranıyor…"') && KIOSK_JS.includes('scanningTitle: "Документът се сканира…"'), "in all three languages");
    ok(
      /#IdleScreen\.scanning \.kiosk-scan-beam[\s\S]*animation: kiosk-scan-beam-active/.test(KIOSK_CSS),
      "the scanning animation is styled"
    );
    const activity = KIOSK_JS.slice(
      KIOSK_JS.indexOf("function applyScanActivity(info)"),
      KIOSK_JS.indexOf("function setState(state, title, hint)")
    );
    ok(
      activity.includes('if (Kiosk.dataset.state === "idle" && startChoice && !visit) renderIdleScreen();'),
      "only the scan screen draws the scanner state (not the landing page or a visit)"
    );
    ok(KIOSK_JS.includes("function renderIdleScreen()"), "the scan screen is redrawn for both states");
    const open = KIOSK_JS.slice(KIOSK_JS.indexOf("window.bridge.BulinsOpen({"), KIOSK_JS.indexOf("} catch (err) {\n      started ="));
    ok(open.includes('mode: "walkin"') && open.includes("autonomous: true"), "the visit is autonomous");
    ok(open.includes('source: "scan"') && open.includes("scanId:"), "and belongs to the scan");
    ok(KIOSK_JS.includes("ScansTouchPending("), "the scan is claimed");
    ok(KIOSK_JS.includes('localStorage.setItem("autoSaveInsurance", "1")'), "a completed visit hands off to the auto-save");
    ok(KIOSK_JS.includes("bridge.AutonomousOpenAutoSave()"), "and opens the auto-save form");
    ok(KIOSK_JS.includes("handleBulinsClosed("), "the portal's close is handled");
  });

  await check("a corrected QR plate keeps the kiosk going and the field is outlined orange", () => {
    const scan = KIOSK_JS.slice(
      KIOSK_JS.indexOf("async function handleScan"),
      KIOSK_JS.indexOf("function handleBulinsClosed")
    );
    ok(scan.includes("warning.code !== \"plate-mismatch\""),
      "the plate-mismatch warning (already resolved from the QR) is not a blocking warning");
    ok(scan.includes("blockingWarnings.length > 0"), "only the remaining warnings stop the kiosk");
    ok(FIELDS.includes(".auto-card.auto-suspect .auto-input"), "the kiosk wizard has an orange suspect outline");
    ok(/classList\.toggle\(\s*"auto-suspect"/.test(FIELDS),
      "a card the scan marked suspicious gets the orange outline");
    ok(FIELDS.includes("(PAYLOAD.suspicious || []).indexOf(suspectTarget) !== -1"),
      "the outline follows the scan's suspicious fields");
  });

  await check("the kiosk error screen shows the actual error details", () => {
    ok(KIOSK_HTML.includes('id="ErrorDetail"'), "the error screen has a detail block");
    ok(KIOSK_JS.includes("ErrorDetail.textContent = detailText"), "the detail is written");
    ok(KIOSK_JS.includes("function kioskWarningDetails(warnings)"), "scan warnings are turned into text");
    ok(KIOSK_JS.includes("kioskWarningDetails(blockingWarnings)"),
      "the blocking warnings are what the error screen shows");
    ok(KIOSK_JS.includes('detail.length ? detail : kioskText("unreadableDetail")'),
      "an unreadable scan says that no readable text was found");
    ok(KIOSK_JS.includes('String((started && started.error) || kioskText("portalOpenFailedDetail"))'),
      "a portal that could not open shows why");
    ok(KIOSK_JS.includes("kioskErrorDetails(context.errors)"),
      "the Bulins errors of a failed visit are shown with the stop reason");
    ok(/kioskErrorDetails\(\s*state\.errors/.test(KIOSK_JS),
      "a reconciled closed visit shows the stored errors");
    for (const key of [
      "unreadableDetail",
      "claimRefusedDetail",
      "portalOpenFailedDetail",
      "loginFailedDetail",
      "loginRequiredDetail",
      "visitEndedDetail",
    ]) {
      ok(KIOSK_JS.split(`${key}:`).length - 1 >= 3, `${key} is in all three languages`);
    }
  });

  await check("the scan screen's Start scanning button scans the flatbed at 200 dpi", () => {
    const idle = KIOSK_HTML.slice(
      KIOSK_HTML.indexOf('id="IdleScreen"'),
      KIOSK_HTML.indexOf('id="ProcessingScreen"')
    );
    ok(
      idle.includes('id="ScanStartButton"') && idle.includes("kiosk-scan-button"),
      "the scan screen carries the button"
    );
    ok(KIOSK_JS.includes('document.getElementById("ScanStartButton")'), "the page holds the button");
    ok(KIOSK_JS.includes('scanStart: "Start scanning"'), "its English words");
    ok(
      KIOSK_JS.includes('scanStart: "Taramayı başlat"') &&
        KIOSK_JS.includes('scanStart: "Започни сканиране"'),
      "in all three languages"
    );
    ok(
      KIOSK_JS.includes('ScanStartButton.addEventListener("click", () => void startScanning())'),
      "the button starts the scan"
    );
    ok(KIOSK_JS.includes("async function startScanning()"), "the scan request exists");
    ok(KIOSK_JS.includes("window.bridge.AutonomousScanNow"), "it asks main for the scan");
    const start = KIOSK_JS.slice(
      KIOSK_JS.indexOf("async function startScanning()"),
      KIOSK_JS.indexOf("function applyScanActivity(info)")
    );
    ok(start.includes('Kiosk.dataset.state !== "idle"'), "only on the scan screen");
    ok(start.includes("if (scanRequestAt) return;"), "one request at a time");
    ok(start.includes("scannerBusy = true;"), "the scanning screen shows as soon as the scan is in");
    ok(start.includes("scanRequestError = String("), "a failure is shown, not thrown");
    ok(KIOSK_JS.includes('scanFailed: "The document could not be scanned.'), "the failure words");
    ok(/\.kiosk-scan-button\s*\{[\s\S]*min-height/.test(KIOSK_CSS), "the button is styled for the touch screen");
    ok(PRELOAD.includes('AutonomousScanNow: () => ipcRenderer.invoke("AutonomousScanNow")'), "the bridge exposes it");
    ok(MAIN.includes('ipcMain.handle("AutonomousScanNow"'), "main answers it");
    const handler = MAIN.slice(
      MAIN.indexOf('ipcMain.handle("AutonomousScanNow"'),
      MAIN.indexOf('ipcMain.handle("AutonomousPrintState"')
    );
    ok(handler.length > 0, "the handler is in the autonomous setup");
    ok(handler.includes("event.sender !== kiosk.webContents"), "only the kiosk's own page may scan");
    ok(handler.includes("if (!autonomousAdmin)"), "and only an admin session");
    ok(handler.includes("autonomousScanRunning"), "one scan job at a time");
    ok(
      handler.includes('path.join(app.getPath("desktop"), "Scans")') &&
        handler.includes("scanFlatbedInto(dir, {") &&
        handler.includes("dpi: SCAN_DPI,") &&
        handler.includes("scanner: adminSettings.scanner,"),
      "the page goes into Desktop\\Scans at 200 dpi, on the scanner picked in Settings"
    );
    ok(MAIN.includes("scanFlatbedInto,") && MAIN.includes("SCAN_DPI,"), "main imports the scan helper");
    ok(SCANS.includes("export const SCAN_DPI = 200;"), "200 dpi is the asked resolution");
    ok(
      SCANS.includes("Windows.Devices.Scanners.ImageScanner") &&
        SCANS.includes("ScanFilesToFolderAsync"),
      "the Windows scanner API acquires the page"
    );
    ok(SCANS.includes("Flatbed"), "from the flatbed");
    ok(SCANS.includes("export async function scanFlatbedInto("), "the scan helper exists");
    // A cancel while the scanner works: the picture that lands afterwards
    // belongs to nobody and is not read (the next customer never sees it).
    ok(MAIN.includes("DropLandedKioskScan(result.file, result.name)"), "a scan landing after a cancel is dropped");
    ok(
      MAIN.includes("if (autonomousScanRunning) autonomousScanCancelled = true;"),
      "the cancel flags a running scan request"
    );
    const ignore = MAIN.slice(
      MAIN.indexOf("ignore: (file, signature, options = {}) => {"),
      MAIN.indexOf("startupGraceMs: 2 * 60 * 1000")
    );
    ok(ignore.includes("autonomousDroppedScans.has(id)"), "the watcher drops it, never reads it");
  });

  await check("the kiosk thanks the customer once the policy is printed, then shows the landing page", () => {
    // The Done screen no longer says "being printed" and disappears: it waits
    // for the policy's two paper copies (main reports them), turns into the
    // "insurance issued, thank you" screen and lingers 4 s before the landing
    // page - where the next customer picks a language and a country.
    ok(
      KIOSK_JS.includes('doneTitle: "Insurance issued"') &&
        KIOSK_JS.includes('doneTitle: "Poliçeniz düzenlendi"') &&
        KIOSK_JS.includes('doneTitle: "Полицата е издадена"'),
      "the issued title is in all three languages"
    );
    ok(
      KIOSK_JS.includes('doneHint: "Thank you! Your policy has been printed. Please take your documents."') &&
        KIOSK_JS.includes('doneHint: "Teşekkür ederiz! Poliçeniz yazdırıldı. Lütfen belgelerinizi alın."') &&
        KIOSK_JS.includes('doneHint: "Благодарим ви! Полицата ви е отпечатана. Моля, вземете документите си."'),
      "the thank-you words are in all three languages"
    );
    ok(
      KIOSK_JS.includes('donePrintingHint: "Your policy is being printed. Please take your documents."') &&
        KIOSK_JS.includes('donePrintingHint: "Poliçeniz yazdırılıyor. Lütfen belgelerinizi alın."') &&
        KIOSK_JS.includes('donePrintingHint: "Полицата ви се отпечатва. Моля, вземете документите си."'),
      "the screen says the documents are being printed until they are out"
    );
    ok(
      KIOSK_JS.includes("const RESET_TIMEOUTS = { done: 4000, error: 14000 }"),
      "the thank-you screen lingers 4 seconds"
    );
    ok(
      KIOSK_JS.includes("const PRINT_SETTLE_TIMEOUT_MS = 25000") &&
        KIOSK_JS.includes("printWaitTimer = setTimeout(() => {") &&
        KIOSK_JS.includes("finishDoneScreen();"),
      "a print that never reports back releases the screen instead of pinning the kiosk"
    );
    const setState = KIOSK_JS.slice(
      KIOSK_JS.indexOf("function setState(state, title, hint, detail)"),
      KIOSK_JS.indexOf("function armPrintWait()")
    );
    ok(
      setState.includes('kioskText("donePrintingHint")') &&
        setState.includes('kioskText(skipPrint ? "doneHintNoPrint" : "doneHint")'),
      "the screen speaks the printing words first, the thank-you ones once printed"
    );
    ok(
      /target === "done"\s*\?\s*\(donePrinted \? RESET_TIMEOUTS\.done : 0\)/.test(setState) &&
        setState.includes("RESET_TIMEOUTS[target]"),
      "the 4 s countdown starts with the thank-you screen, not with the printing one"
    );
    const print = KIOSK_JS.slice(
      KIOSK_JS.indexOf("function armPrintWait()"),
      KIOSK_JS.indexOf("function newVisitId()")
    );
    ok(
      print.includes("bridge.AutonomousPrintState(doneVisitId)") &&
        print.includes("if (doneVisitId && id && id !== doneVisitId) return;"),
      "main is asked whether the paper is out, and a report for another visit is ignored"
    );
    ok(
      KIOSK_JS.includes('bridge.OnAutonomousPrintSettled((info) => handlePrintSettled(info))'),
      "the print report from main is listened for"
    );
    ok(
      KIOSK_JS.includes('doneVisitId = String(context.visitId || "");') &&
        KIOSK_JS.includes("setState(\"start\");"),
      "the screen remembers the visit it waits for and the landing page comes after it"
    );
    ok(
      MAIN.includes('if (watch.printedCount >= 2) NotifyAutonomousPrintSettled(watch.visitId || "")') &&
        MAIN.includes("function NotifyAutonomousPrintSettled(visitId)") &&
        MAIN.includes('kiosk.webContents.send("AutonomousPrintSettled"') &&
        MAIN.includes('ipcMain.handle("AutonomousPrintState"'),
      "main reports the visit's two paper copies settled and answers the kiosk's question"
    );
    ok(
      PRELOAD.includes('ipcRenderer.on("AutonomousPrintSettled", listener)') &&
        PRELOAD.includes("AutonomousPrintState: (visitId) =>") &&
        PRELOAD.includes("OnAutonomousPrintSettled: (callback) =>"),
      "the bridge carries the report and the question"
    );
  });

  await check("the reading screen shows the document being read, not a bare spinner", () => {
    const section = KIOSK_HTML.slice(
      KIOSK_HTML.indexOf('id="ProcessingScreen"'),
      KIOSK_HTML.indexOf('id="DoneScreen"')
    );
    ok(section.includes("kiosk-read-icon"), "the reading icon is on the processing screen");
    ok((section.match(/kiosk-read-line/g) || []).length >= 5, "the sheet carries its printed lines");
    ok(section.includes("kiosk-read-beam"), "a reading beam sweeps over the sheet");
    ok(!KIOSK_HTML.includes("kiosk-spinner"), "the old ring spinner is gone");
    ok(/\.kiosk-read-beam\s*\{[\s\S]*?animation:\s*kiosk-read-beam/.test(KIOSK_CSS), "the beam is animated");
    ok(/\.kiosk-read-line\s*\{[\s\S]*?animation:\s*kiosk-read-line/.test(KIOSK_CSS), "the lines light up");
    ok(/@keyframes kiosk-read-beam/.test(KIOSK_CSS) && /@keyframes kiosk-read-line/.test(KIOSK_CSS), "both keyframes are defined");
    ok(/\.kiosk-read-line:nth-child\(6\)[\s\S]*?animation-delay/.test(KIOSK_CSS), "the lines light up one after the other");
  });

  await check("the customer can cancel the whole process and start over - after confirming", () => {
    ok(
      KIOSK_HTML.includes('id="CancelButton"') && KIOSK_HTML.includes('id="CancelConfirm"'),
      "the cancel button and its confirmation card"
    );
    ok(KIOSK_HTML.includes('id="CancelKeep"') && KIOSK_HTML.includes('id="CancelYes"'), "continue or really start over");
    ok(
      /\[data-state="idle"\] \.kiosk-cancel-btn[\s\S]*?\[data-state="processing"\] \.kiosk-cancel-btn/.test(KIOSK_CSS),
      "offered while a process runs"
    );
    ok(/\.kiosk-confirm\s*\{[\s\S]*?position:\s*fixed/.test(KIOSK_CSS), "the confirmation is a modal card");
    ok(KIOSK_JS.includes("function openCancelConfirm()") && KIOSK_JS.includes("function cancelWholeProcess()"), "the cancel flow exists");
    ok(KIOSK_JS.includes("if (cancelAvailable()) openCancelConfirm();"), "the button asks first");
    ok(KIOSK_JS.includes("bridge.AutonomousCancel()"), "confirming tells main");
    ok(KIOSK_JS.includes("function resetKioskFlow()") && KIOSK_JS.includes("flowEpoch"), "the kiosk drops the cancelled work and starts over");
    ok(KIOSK_JS.includes('context.reason === "kiosk-cancelled"') && KIOSK_JS.includes("resetKioskFlow();"), "a cancelled visit returns to the landing page");
    ok(KIOSK_JS.includes("function renderCancelControls()"), "the cancel words follow the chosen language");
    for (const text of [
      'cancelTitle: "Baştan başlamak istiyor musunuz?"',
      'cancelTitle: "Start over?"',
      'cancelTitle: "Да започнем ли отначало?"',
    ]) {
      ok(KIOSK_JS.includes(text), `the confirmation speaks: ${text}`);
    }
    // The wizard's own cancel control: the portal view covers the kiosk page.
    ok(FIELDS.includes('autoCancelBtn.id = "autoCancel"'), "the wizard header has its cancel button");
    ok(FIELDS.includes('autoConfirmBox.id = "autoConfirm"'), "with its own confirmation card");
    ok(FIELDS.includes("window.bulinsBridge.cancelKiosk()"), "confirming cancels in the wizard too");
    ok(FIELDS.includes('autoCancelBtn.style.display = issued ? "none" : "inline-flex"'), "hidden once the policy is issued");
    // Main: the visit closes, the scan is dismissed, a running read is dropped.
    ok(MAIN.includes('ipcMain.handle("AutonomousCancel"'), "main answers the cancel");
    ok(MAIN.includes("function CancelAutonomousFlow()"), "the kiosk's cancel helper exists");
    ok(MAIN.includes('bulins.close("kiosk-cancelled")'), "the portal view closes with the cancel reason");
    ok(MAIN.includes('scanLifecycle.items.get(entry.id)?.state === "dismissed"'), "a read cancelled midway is dropped");
    ok(MAIN.includes("autonomousReadingScan = {"), "the read in progress is remembered for a cancel");
    ok(MAIN.includes("was cancelled while being read; dropped"), "and its answer is dropped");
    ok(PRELOAD.includes('AutonomousCancel: () => ipcRenderer.invoke("AutonomousCancel")'), "the kiosk page bridge");
    const VIEW_PRELOAD = read("renderer/bulinsViewPreload.js");
    ok(VIEW_PRELOAD.includes('cancelKiosk: () => ipcRenderer.invoke("AutonomousCancel")'), "the wizard's bridge");
    ok(BULINS.includes('reason === "kiosk-cancelled"'), "a cancelled kiosk visit is forgotten completely");
  });

  await check("the kiosk prints the scanned certificate silently, cropped and upright", () => {
    ok(MAIN.includes("function PrintAutonomousScan(context)"), "the scan's own print exists");
    const open = MAIN.slice(
      MAIN.indexOf('ipcMain.handle("BulinsOpen"'),
      MAIN.indexOf('ipcMain.handle("BulinsStart"')
    );
    ok(open.includes("void PrintAutonomousScan(context);"), "it runs when the kiosk's visit opens");
    ok(open.includes("void OpenScanWindowForVisit(context);"), "the worker's scan window stays for the other visits");
    const print = MAIN.slice(
      MAIN.indexOf("async function PrintAutonomousScan(context)"),
      MAIN.indexOf("// Scan straightening")
    );
    ok(print.includes("entry.picture"), "the upright preview PrepareScanPicture made");
    ok(print.includes("ScanPreview(pixels, entry.previewPlan)"), "rebuilt from the plan after a restart");
    ok(print.includes("entry.scanPrinted"), "one copy per scan");
    ok(print.includes("printImageDataUrl(`data:${mimeType};base64,${picture}`)"), "printed silently, in memory");
    ok(print.includes("SCAN_PICTURE_EXTENSIONS.has(ext)"), "a picture with no outline is printed as it is");
    ok(MAIN.includes("orientScan(image, plan, { trim: true })"), "the preview is cropped to the blue outline");
    ok(MAIN.includes("return { silent: true, deviceName };"), "the print is silent (no dialog)");
  });

  await check("the kiosk starts on a language + country landing page, then the scan screen", () => {
    ok(KIOSK_HTML.includes('id="StartScreen"'), "the landing screen exists");
    ok(
      KIOSK_HTML.includes('id="StartLangTr"') &&
        KIOSK_HTML.includes('id="StartLangEn"') &&
        KIOSK_HTML.includes('id="StartLangBg"'),
      "the language choices"
    );
    ok(KIOSK_HTML.includes("Български"), "the Bulgarian choice is labelled in Bulgarian");
    ok(KIOSK_HTML.includes('id="StartCountrySearch"') && KIOSK_HTML.includes('id="StartCountryList"'), "the country filter and list");
    ok(KIOSK_HTML.includes('id="StartContinue"'), "the Continue button");
    ok(
      KIOSK_HTML.indexOf('id="StartScreen"') < KIOSK_HTML.indexOf('id="IdleScreen"'),
      "the landing comes before the scan screen"
    );
    ok(
      KIOSK_HTML.includes("../flags/tr.png") &&
        KIOSK_HTML.includes("../flags/gb.png") &&
        KIOSK_HTML.includes("../flags/bg.png"),
      "the language choices carry their shipped flags"
    );
    ok(KIOSK_JS.includes('start: "StartScreen"') && KIOSK_JS.includes('setState("start")'), "the kiosk opens on the landing page");
    ok(KIOSK_JS.includes("START_COUNTRY_CODES") && KIOSK_JS.includes('"../flags/"'), "every country is offered with its shipped flag");
    ok(KIOSK_JS.includes('a === "TR" && b !== "TR"'), "Turkey is listed first");
    ok(KIOSK_JS.includes('const landingState = { lang: "tr", country: "TR" }'), "Turkey is the default country");
    ok(KIOSK_JS.includes("function renderStartScreen()") && KIOSK_JS.includes("function renderStartCountries()"), "the landing is drawn");
    ok(KIOSK_JS.includes('StartLangTr.addEventListener("click"') && KIOSK_JS.includes('StartLangEn.addEventListener("click"') && KIOSK_JS.includes('StartLangBg.addEventListener("click"'), "the language buttons switch the landing's language");
    ok(KIOSK_JS.includes('title: "Избор на език и държава"') && KIOSK_JS.includes('start: "Продължи"'), "the landing speaks Bulgarian");
    ok(KIOSK_JS.includes('idleTitle: "Поставете документа на скенера"'), "the scan screens speak Bulgarian");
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

  await check("the kiosk's country picker leaves out the EU member states and Kosovo", () => {
    // The picker's list is built from the constants at load: run them and see
    // what the landing page really offers.
    const start = KIOSK_JS.indexOf("const START_COUNTRY_EXCLUDED");
    const end = KIOSK_JS.indexOf("const startDisplayNames");
    ok(start >= 0 && end > start, "the exclusion list is defined beside the ISO list");
    const ctx = {};
    vm.runInNewContext(
      KIOSK_JS.slice(start, end) + "\nstartCodes = START_COUNTRY_CODES;\naliases = START_COUNTRY_ALIASES;",
      ctx
    );
    const codes = ctx.startCodes;
    const offered = new Set(codes);
    const EU = "AT BE BG CY CZ DE DK EE ES FI FR GR HR HU IE IT LT LU LV MT NL PL PT RO SE SI SK".split(" ");
    eq(EU.length, 27, "the 27 member states are the reference list");
    for (const code of EU.concat(["XK"])) {
      ok(!offered.has(code), code + " is not offered on the kiosk's landing page");
    }
    ok(offered.has("TR") && offered.has("US") && offered.has("GB"), "Turkey and the non-EU countries stay");
    for (const code of ["CH", "NO", "RS", "MK", "UA", "RU", "AE", "JP"]) {
      ok(offered.has(code), code + " is still offered");
    }
    ok(codes.length === offered.size, "no country is offered twice");
    ok(codes.length >= 150, "the rest of the world is still there (" + codes.length + " offered)");
    ok(KIOSK_JS.includes('const landingState = { lang: "tr", country: "TR" }'), "the default is still Turkey");
    ok(
      Object.keys(ctx.aliases).every((code) => offered.has(code)),
      "no search alias is left for a country the picker no longer offers"
    );
    // Only the kiosk's landing page changed: the portal wizard's own country
    // picker (the fallback inside the portal) keeps the complete ISO list.
    const wizardCodes = ((FIELDS.match(/var AUTO_COUNTRY_CODES = \(\s*"([^"]+)"/) || [])[1] || "").split(" ");
    for (const code of EU.concat(["XK"])) {
      ok(wizardCodes.includes(code), code + " stays in the portal wizard's country picker");
    }
  });

  await check("the flag pictures ship with the app and are served locally", () => {
    // No flagcdn.com request is left: the kiosk page (a local file) loads its
    // flags from the repo (renderer/flags/<cc>.png) and the wizard, which runs
    // inside the remote Bulins page, over the app's own `flag://` scheme; main
    // serves them from the app folder, and only as <cc>.png.
    ok(
      !KIOSK_HTML.includes("flagcdn") && !KIOSK_JS.includes("flagcdn") && !FIELDS.includes("flagcdn"),
      "no flag is fetched from the internet any more"
    );
    ok(
      MAIN.includes("protocol.registerSchemesAsPrivileged") && MAIN.includes('const FLAG_SCHEME = "flag"'),
      "the flag scheme is registered before the app is ready"
    );
    ok(
      /scheme: FLAG_SCHEME,[\s\S]{0,220}secure: true,[\s\S]{0,160}bypassCSP: true/.test(MAIN),
      "the scheme is secure and bypasses the remote page's CSP"
    );
    ok(MAIN.includes("protocol.handle(FLAG_SCHEME, ServeFlag)"), "the scheme serves the pictures from main");
    ok(MAIN.includes("!/^[a-z]{2}\\.png$/.test(name)"), "only a two-letter <cc>.png is served (no other file)");

    const wizardCodes = ((FIELDS.match(/var AUTO_COUNTRY_CODES = \(\s*"([^"]+)"/) || [])[1] || "").split(" ");
    const landing = KIOSK_JS.slice(
      KIOSK_JS.indexOf("const START_COUNTRY_CODES = ("),
      KIOSK_JS.indexOf("const START_COUNTRY_FIX")
    );
    const kioskCodes = ((landing.match(/^\s*"([^"]+)"/m) || [])[1] || "").split(" ");
    const wanted = new Set(
      wizardCodes.concat(kioskCodes, ["TR", "GB", "BG"]).filter((code) => /^[A-Z]{2}$/.test(code))
    );
    ok(wanted.size >= 150, "the lists still name the countries (" + wanted.size + ")");
    const missing = [];
    for (const code of wanted) {
      const file = path.join(ROOT, "renderer", "flags", code.toLowerCase() + ".png");
      let bytes = null;
      try {
        bytes = fs.readFileSync(file);
      } catch (err) {
        bytes = null;
      }
      if (
        !bytes ||
        bytes.length < 50 ||
        bytes[0] !== 0x89 ||
        bytes[1] !== 0x50 ||
        bytes[2] !== 0x4e ||
        bytes[3] !== 0x47
      ) {
        missing.push(code);
      }
    }
    eq(missing, [], "every country has its shipped PNG flag");
  });

  await check("the injected script carries the autonomous wizard", () => {
    ok(FIELDS.includes("autonomous: source.autonomous === true"), "the payload flag");
    ok(FIELDS.includes("if (PAYLOAD.autonomous === true) {"), "the wizard is gated on it");
    ok(FIELDS.includes(".auto-shell{position:fixed") && FIELDS.includes("background:#1e222a"), "the dark touch shell");
    ok(!FIELDS.includes("AUTO_KB_ROWS") && !FIELDS.includes("autoKb"), "no hand-made keyboard: native inputs use Windows' own");
    ok(FIELDS.includes('input.setAttribute("inputmode", "numeric")'), "number/date fields ask for the numeric keyboard");
    ok(FIELDS.includes("var AUTO_TEXT = {") && FIELDS.includes('stepLang: "Dil Seçimi"'), "Turkish and English wizard labels");
    ok(FIELDS.includes('stepLang: "Избор на език"') && FIELDS.includes('nextStep: "Следваща стъпка"'), "Bulgarian wizard labels");
    ok(FIELDS.includes('addChoice("bg", "Български", "bg")') && FIELDS.includes('addLangButton("bg", "BG", "autoLangSwitchBg")'), "Bulgarian language choice and switch");
    ok(FIELDS.includes('declaration: "Декларирам"'), "Bulgarian field labels");
    ok(FIELDS.includes("var autoRenderLanguage = function") && FIELDS.includes("var autoRenderCountries = function"), "language then country screens");
    ok(FIELDS.includes("AUTO_COUNTRY_CODES") && FIELDS.includes('"flag://w80/"'), "every country carries a locally served flag");
    ok(
      FIELDS.includes("@keyframes auto-await-border") &&
        FIELDS.includes(".auto-card.auto-awaiting.auto-await-paused .auto-input") &&
        !FIELDS.includes("auto-shimmer"),
      "an empty field pulses its border, paused while the customer is in it"
    );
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
  await check("the wizard's step buttons sit at the bottom of the page, not pinned over the cards", () => {
    ok(
      FIELDS.includes(".auto-scroll{position:absolute;left:0;top:0;right:0;bottom:0;overflow-y:auto;overflow-x:hidden;") &&
        FIELDS.includes('autoEl("div", "auto-scroll")'),
      "one scrolling page carries the whole wizard"
    );
    ok(
      !/\.auto-nav\{[^}]*position:\s*(sticky|fixed)/.test(FIELDS) &&
        !/\.auto-nav\{[^}]*bottom:\s*0/.test(FIELDS),
      "the step bar is never sticky or fixed"
    );
    ok(
      FIELDS.includes('autoScroll.appendChild(autoNavBar)') &&
        FIELDS.includes('autoScroll.appendChild(autoNotice)') &&
        FIELDS.includes('autoScroll.appendChild(top)') &&
        FIELDS.includes('autoScroll.appendChild(autoBody)'),
      "the header, the cards, the notice and the buttons are all in the scrolling page"
    );
    ok(
      FIELDS.includes(".auto-body{flex:1 0 auto;min-height:0;padding:20px 22px;}") &&
        !FIELDS.includes(".auto-body{flex:1;min-height:0;overflow-y:auto"),
      "the cards no longer scroll in a box of their own under a pinned bar"
    );
    ok(
      FIELDS.includes(".auto-nav{flex:0 0 auto;") &&
        FIELDS.includes(".auto-notice{flex:0 0 auto;") &&
        FIELDS.includes(".auto-top{position:relative;z-index:2147483632;flex:0 0 auto;"),
      "the page's own parts keep their height in the scrolling column"
    );
    ok(
      FIELDS.includes('autoShell.appendChild(autoPickBox)') &&
        FIELDS.includes('autoShell.appendChild(autoDateBox)') &&
        FIELDS.includes('autoShell.appendChild(autoConfirmBox)') &&
        FIELDS.includes('autoShell.appendChild(autoBusyBox)'),
      "the picker, the calendar, the confirmation and the veil stay on the fixed shell (they cover the whole screen)"
    );
    ok(
      FIELDS.includes("var autoResetPageScroll = function") &&
        FIELDS.includes("autoResetPageScroll();"),
      "a new step starts at the top of the page"
    );
  });
  await check("scrolling the freshly loaded form does not fight the pulses or the page cover", async () => {
    // Right after the kiosk form loads, dozens of cards can still be waiting for
    // a value and pulse their border. Animating a soft ring (box-shadow) for
    // each of them had to be re-rasterized on every frame, and the preload's
    // preparing cover (with its own spinner) stayed in the page behind the
    // shell - so the scroll stuttered. The pulse is a border colour only, it
    // pauses while the page is being scrolled, and the cover is hidden.
    ok(
      FIELDS.includes('"@keyframes auto-await-border{0%,100%{border-color:#3f5578;}"') &&
        FIELDS.includes('"50%{border-color:#4f8cff;}}"') &&
        !/@keyframes auto-await-border\{[^"]*box-shadow/.test(FIELDS),
      "the awaiting pulse animates a border colour only, never a shadow ring"
    );
    ok(
      FIELDS.includes(".auto-shell.auto-scrolling .auto-card.auto-awaiting .auto-input,") &&
        FIELDS.includes("animation-play-state:paused;}"),
      "the pulses pause while the page scrolls"
    );

    const page = fakePage();
    page.makeInput({ name: "vehicle.dkn", placeholder: "Регистрационен номер (ДКН):" });
    const cover = page.document.createElement("div");
    cover.id = "__insurance_auto_cover__";
    cover.style.display = "flex";
    page.document.body.appendChild(cover);
    const context = {
      mode: "walkin",
      source: "scan",
      scanFile: "f.jpg",
      autonomous: true,
      visitId: "vScroll",
      autoLang: "en",
      autoCountry: "TR",
      fields: {},
      suspicious: [],
      translations: {},
      conflicts: {},
    };
    runOverlay(page, overlayPayload(context, { ready: true, fill: false, issued: false }));
    const shadow = page.overlayShadow();
    const shell = shadow.getElementById("autoShell");
    eq(cover.style.display, "none", "the preload's spinning cover is hidden once the wizard is up");
    const scroller = shadow.getElementById("autoScroll");
    ok(scroller, "the wizard's page is the scroll area");
    scroller.dispatchEvent({ type: "scroll", target: scroller });
    ok(shell.classList.contains("auto-scrolling"), "a scroll of the page pauses the pulses");
    await new Promise((resolve) => setTimeout(resolve, 260));
    ok(!shell.classList.contains("auto-scrolling"), "the pulses resume once the page is still");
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
    // The hand-over from the reading screen to the client step: every portal
    // page's first paint is a dark "Preparing…" cover (spinner + label in the
    // kiosk's language), the view goes over the kiosk window only once that page
    // is ready (the kiosk's own "Preparing your form…" screen stays up meanwhile)
    // and a portal page with no controls (the menu/redirect hops) keeps the
    // spinner instead of showing an empty form.
    ok(
      VIEW_PRELOAD.includes('sendSync("BulinsViewPreparing")') &&
        VIEW_PRELOAD.includes("__insuranceAutoSpinner") &&
        VIEW_PRELOAD.includes("__insuranceAutoLabel"),
      "the preload cover is a preparing screen (spinner + label) from the first frame"
    );
    ok(
      MAIN.includes('ipcMain.on("BulinsViewPreparing"') && MAIN.includes("autonomousPreparingLabel()"),
      "main answers the cover's label in the visit's language"
    );
    ok(
      BULINS.includes("autonomousPreparingLabel() {") &&
        BULINS.includes('if (lang === "tr") return "Hazırlanıyor…"') &&
        BULINS.includes('if (lang === "bg") return "Подготовка…"'),
      "the kiosk's three languages carry the preparing words"
    );
    ok(
      BULINS.includes("attachOnReady(view, win)") &&
        BULINS.includes('wc.once("dom-ready", attach)') &&
        BULINS.includes("if (this.isAutonomousVisit()) this.attachOnReady(view, win);"),
      "a kiosk visit puts the view over the kiosk window only when its first page is ready"
    );
    ok(
      KIOSK_JS.includes('portalTitle: "Preparing your form…"') &&
        KIOSK_JS.includes('kioskText("portalTitle")'),
      "the reading screen says it is preparing the form while the portal opens"
    );
    ok(
      FIELDS.includes("state.noControlsSince") &&
        FIELDS.includes(".auto-top{position:relative;z-index:2147483632"),
      "a control-less portal page keeps the spinner and the header stays above the veil"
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
    // The preparing screen is a pass of its own: the document's readyState
    // decides whether an injection is the ready pass, so a side pass landing
    // mid-load (the price, an error) cannot lift the veil and draw the
    // half-built form, and the side passes wait for the finished page.
    ok(
      FIELDS.includes('document.readyState !== "complete"') &&
        FIELDS.includes("PAYLOAD.ready = false;"),
      "an unfinished document is never the ready pass, whatever the payload says"
    );
    ok(
      BULINS.includes("overlayRefreshAllowed() {") &&
        BULINS.includes("if (!this.pageLoaded) return false;") &&
        BULINS.includes("this.pageLoaded = true;") &&
        BULINS.includes("this.pageLoaded = false;"),
      "the price, the error list and the saved page wait for the finished page"
    );
    const sidePasses = BULINS.slice(BULINS.indexOf("publishErrors() {"), BULINS.indexOf("overlayRefreshAllowed() {"));
    ok(
      sidePasses.includes("if (this.overlayRefreshAllowed()) {") &&
        !sidePasses.includes("if (this.isOpen) void this.injectOverlay"),
      "an error mid-load does not rebuild the wizard"
    );
    ok(
      BULINS.includes("current === this.lastPageUrl") &&
        BULINS.includes("BULINS_FORM_URL_PATTERN.test(current)"),
      "a reused view left on the previous visit's page is not shown for the new visit"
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
    ok(KIOSK_JS.includes('context.reason === "login-failed"'), "a refused login is handled");
    ok(KIOSK_JS.includes("function renderLoginKeyboard()"), "the login keyboard is drawn");
  });

  await check("saved logins: a new one can be saved, the chosen one is used, and the kiosk never asks for a manual login", () => {
    // Main: several saved logins, one chosen for the sign-in, the portal's old
    // session dropped when the choice changes, and the next saved login takes
    // over when the portal refuses one.
    ok(MAIN.includes('ipcMain.handle("AutonomousCredentialsSelect"'), "main answers the login choice");
    ok(MAIN.includes("autonomousCredentials.list()"), "the snapshot lists the saved logins");
    ok(MAIN.includes("function ForgetAutonomousPortalSession()"), "the portal session follows the chosen login");
    ok(MAIN.includes("function AutonomousNextCredential()"), "a refused login moves on to the next saved one");
    ok(MAIN.includes("const next = AutonomousNextCredential();"), "and the refusal hands over to it");
    ok(MAIN.includes("getAutonomousCredentials: () => AutonomousCredentialPair()"), "the portal signs in with the chosen login");
    ok(PRELOAD.includes("AutonomousCredentialsSelect:"), "the bridge exposes the choice");
    ok(PRELOAD.includes("AutonomousCredentialsDelete: (username)"), "delete names the login to drop");
    // Settings tab: a picker for the login used and a username + password row
    // that saves a new one.
    const card = BOARD.slice(
      BOARD.indexOf("function autonomousSettingsCard()"),
      BOARD.indexOf("async function syncAutonomousMode()")
    );
    ok(card.includes("AutonomousCredentialsSelect"), "the Settings tab chooses which login is used");
    ok(card.includes('id = "AutonomousLoginSelect"'), "with a picker of the saved logins");
    ok(card.includes('id = "AutonomousLoginUser"') && card.includes('input("password"'), "and a username + password row");
    ok(card.includes("AutonomousCredentialsSave"), "that saves the new login");
    ok(card.includes('"autonomous.credentialsAdd"'), "with its own button");
    ok(card.includes("AutonomousCredentialsDelete"), "and deletes the chosen login");
    // The kiosk page: the saved logins listed (tap one to choose it), a new one
    // saved from the same screen, opened from the landing page's corner button.
    ok(KIOSK_HTML.includes('id="LoginAccounts"'), "the kiosk lists the saved logins");
    ok(KIOSK_HTML.includes('id="LoginDone"'), "the saved-logins screen can be closed");
    ok(KIOSK_HTML.includes('id="StartLogins"'), "the landing page opens the saved logins");
    ok(KIOSK_JS.includes("function renderLoginAccounts()"), "the saved logins are drawn");
    ok(KIOSK_JS.includes("bridge.AutonomousCredentialsSelect("), "tapping one makes it the login used");
    ok(KIOSK_JS.includes("function openSavedLogins()") && KIOSK_JS.includes("function closeSavedLogins()"), "the saved-logins screen opens and closes");
    ok(/LoginSubmit\.textContent = hasAccounts\s*\?\s*LOGIN_TEXT\.loginSubmitAdd/.test(KIOSK_JS), "the form saves a new login when one is already saved");
    ok(KIOSK_CSS.includes(".kiosk-login-account"), "the saved-logins list is styled");
    // A saved login is used automatically - the first visit of the day included:
    // the login screen is only the gate when nothing is saved at all, and a
    // refused login shows the error screen instead of asking for a password.
    ok(
      /function credentialsReady\(\)\s*\{\s*return \(\s*credentialsState\.saved === true \|\|/.test(KIOSK_JS),
      "a saved account is ready without a manual login"
    );
    ok(
      !/return credentialsState\.saved === true && credentialsState\.rejected !== true/.test(KIOSK_JS),
      "a refused login no longer forces the login screen"
    );
    const closed = KIOSK_JS.slice(
      KIOSK_JS.indexOf("function handleBulinsClosed(context)"),
      KIOSK_JS.indexOf("async function checkPendingScans()")
    );
    ok(
      /if \(credentialsReady\(\)\) \{\s*setState\("error",/.test(closed),
      "a refused saved login ends on the error screen, not the login screen"
    );
    ok(
      /credentialsState\.screenOpen = false;\s*setState\("login"\);/.test(closed),
      "only with no saved login at all is the login screen the gate"
    );
    for (const key of [
      "settings.autonomousLogin",
      "autonomous.credentialsUser",
      "autonomous.credentialsPass",
      "autonomous.credentialsAdd",
      "autonomous.credentialsAdded",
      "autonomous.credentialsAddMissing",
      "autonomous.credentialsAddFailed",
      "autonomous.credentialsSwitched",
    ]) {
      const hits = COMMON.split(`"${key}"`).length - 1;
      ok(hits >= 2, `${key} is in both dictionaries (${hits})`);
    }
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

  await check("a scanned document never drops back to the scan screen (cooldown or slow read)", () => {
    const cooldown = KIOSK_JS.slice(
      KIOSK_JS.indexOf("if (scanCooldownActive(scan.id)) {"),
      KIOSK_JS.indexOf("const choice = startChoice;")
    );
    ok(cooldown.includes('setState("processing"'), "a cooled-down scan keeps the waiting screen");
    ok(!cooldown.includes('setState("idle")'), "it never falls back to asking for a scan");
    ok(cooldown.includes("waiting out its retry cooldown"), "and says so in the log");
    const pending = KIOSK_JS.slice(
      KIOSK_JS.indexOf("async function checkPendingScans()"),
      KIOSK_JS.indexOf("async function reconcileVisit()")
    );
    ok(
      pending.includes("const waiting = queued.length > 0 || scanReading();"),
      "a queued or reading scan counts as a scan in hand"
    );
    ok(
      pending.indexOf("!waiting &&") < pending.indexOf('setState("idle")'),
      "the spinner only falls back to idle when nothing is waiting"
    );
    ok(
      pending.includes('Kiosk.dataset.state === "idle"') &&
        pending.includes('setState("processing", kioskText("portalTitle"), kioskText("portalHint"))'),
      "a queued scan waiting out its cooldown waits on the reading screen, not the scan screen"
    );
    ok(KIOSK_JS.includes("function scanReading()"), "a slow OCR read is tracked");
    const processing = KIOSK_JS.slice(
      KIOSK_JS.indexOf('if (typeof bridge.OnScanProcessing === "function")'),
      KIOSK_JS.indexOf('if (typeof bridge.OnScanActivity === "function")')
    );
    ok(processing.includes("scanReadingAt = Date.now();"), "from ScanProcessing");
    const captured = KIOSK_JS.slice(
      KIOSK_JS.indexOf('if (typeof bridge.OnScanCaptured === "function")'),
      KIOSK_JS.indexOf('if (typeof bridge.OnBulinsClosed === "function")')
    );
    ok(
      captured.indexOf("scanReadingAt = 0;") >= 0 &&
        captured.indexOf("scanReadingAt = 0;") < captured.indexOf("void handleScan(scan);"),
      "cleared by its ScanCaptured answer"
    );
    ok(
      captured.includes("scanCooldowns.delete(String(scan.id))") &&
        captured.indexOf("scanCooldowns.delete(String(scan.id))") <
          captured.indexOf("void handleScan(scan);"),
      "a paper scanned again is taken up at once, not after a failed visit's wait"
    );
    ok(KIOSK_JS.includes("function clearScanCooldowns()"), "the cooldown can be dropped");
    const credentials = KIOSK_JS.slice(
      KIOSK_JS.indexOf("function applyCredentialsState(status)"),
      KIOSK_JS.indexOf("function loginKbEdit(")
    );
    ok(
      credentials.indexOf("clearScanCooldowns();") > credentials.indexOf("if (!credentialsReady()) {"),
      "a usable kiosk login drops the cooldown a refused login set"
    );
    const submit = KIOSK_JS.slice(
      KIOSK_JS.indexOf("async function submitLogin()"),
      KIOSK_JS.indexOf("function clearWalkInHandoff()")
    );
    ok(submit.includes("clearScanCooldowns();"), "saving the kiosk login drops it too");
  });

  await check("a cancelled scan is read again when the same document is scanned again", () => {
    // The dismissal marker keeps the app's own startup pass off the old file,
    // but it must never swallow a picture the scanner has just put in Scans:
    // the same document scanned again is the identical file (same name, size
    // and time), so the marker matched it and the kiosk stayed on its scan
    // screen for ever ("scanning started" with no read in scans.log).
    const ignore = MAIN.slice(
      MAIN.indexOf("ignore: (file, signature, options = {}) => {"),
      MAIN.indexOf("startupGraceMs: 2 * 60 * 1000")
    );
    ok(ignore.length > 0, "main's ignore callback is the one that checks the marker");
    ok(ignore.includes('const row = scanLifecycle.items.get(id);'), "the dismissed/issued state is read");
    ok(
      ignore.indexOf('if (row.state !== "dismissed")') < ignore.indexOf("scanLifecycle.forget(id)"),
      "issued work and pending cleanup are refused before anything is cleared"
    );
    ok(
      ignore.includes('if (options.startup === true)') &&
        ignore.indexOf('if (options.startup === true)') < ignore.indexOf("scanLifecycle.forget(id)"),
      "the startup pass still keeps a dismissed file closed"
    );
    ok(ignore.includes("scanLifecycle.forget(id);"), "a picture landing now drops the marker");
    ok(
      ignore.lastIndexOf("return false;") > ignore.indexOf("scanLifecycle.forget(id)"),
      "and is read"
    );
    ok(ignore.includes("scanned again, so it is read"), "the drop is logged in scans.log");
    // The watcher tells the two passes apart.
    ok(SCANS.includes("scan(startup = false) {"), "the startup pass is marked in the watcher");
    ok(SCANS.includes("if (startup) this.startupNames.add(name);"), "a file from the grace window keeps the mark");
    ok(SCANS.includes("const startup = this.startupNames.delete(name);"), "the mark travels with the settle wait");
    ok(SCANS.includes("this.process(name, sig, startup)"), "and reaches the read");
    ok(SCANS.includes("this.ignore(file, signature, { startup: startup === true })"), "the caller is told which pass it is");
    ok(SCANS.includes("if (this.startupGraceMs > 0) this.scan(true);"), "start() runs the marked pass");
    ok(!/if \(this\.startupGraceMs > 0\) this\.scan\(\);/.test(SCANS), "the plain pass is not marked");
  });

  await check("a cancelled visit never turns into the error screen (the reconciler's stale answer is dropped)", () => {
    const reconcile = KIOSK_JS.slice(
      KIOSK_JS.indexOf("async function reconcileVisit()"),
      KIOSK_JS.indexOf("function initKiosk()")
    );
    ok(reconcile.includes("const current = visit;"), "the visit being checked is remembered before the question");
    ok(reconcile.includes("const epoch = flowEpoch;"), "and so is the flow it belongs to");
    ok(
      reconcile.includes("if (visit !== current || epoch !== flowEpoch) return;"),
      "an answer about a cancelled visit touches nothing"
    );
    ok(
      reconcile.indexOf("if (visit !== current || epoch !== flowEpoch) return;") <
        reconcile.indexOf('setState("error",'),
      "the stale answer is dropped before it can show the error screen"
    );
    ok(
      KIOSK_JS.slice(KIOSK_JS.indexOf("function resetKioskFlow()"), KIOSK_JS.indexOf("async function cancelWholeProcess()")).includes(
        "flowEpoch += 1;"
      ),
      "starting over bumps the epoch, so work still in flight is stale"
    );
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

  // A clock the injected script sees: the starting hour and its date rollover
  // depend on the time of day (an insurance made at 23:45 starts at 00 the next
  // day), so the test has to be able to stand at a given minute.
  function fakeClock(page, year, month, day, hour, minute) {
    const RealDate = Date;
    const stamp = new RealDate(year, month - 1, day, hour, minute, 0, 0).getTime();
    class FakeDate extends RealDate {
      constructor(...args) {
        if (args.length === 0) super(stamp);
        else super(...args);
      }
      static now() {
        return stamp;
      }
    }
    page.sandbox.Date = FakeDate;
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

    // The first screen is the language choice (Türkçe / English / Български), not the form.
    ok(!shadow.getElementById("autoLang").classList.contains("auto-hidden"), "language screen first");
    ok(shadow.getElementById("autoFields").classList.contains("auto-hidden"), "the form waits");
    eq(shadow.getElementById("autoLangTr").textContent, "Türkçe", "Turkish choice");
    eq(shadow.getElementById("autoLangEn").textContent, "English", "English choice");
    eq(shadow.getElementById("autoLangBg").textContent, "Български", "Bulgarian choice");
    shadow.getElementById("autoLangEn").click();

    // Then the country screen: Turkey first and selected by default, with flags.
    ok(!shadow.getElementById("autoCountry").classList.contains("auto-hidden"), "country screen second");
    const items = findClass(shell, "auto-country-item");
    ok(items.length >= 3, "the portal's countries are listed");
    ok(items[0].textContent.includes("Turkey"), "Turkey is first");
    ok(items[0].className.includes("selected"), "Turkey is the default selection");
    const flags = page.findAll(shadow.getElementById("autoCountry"), (node) => node.tagName === "IMG");
    ok(flags.length >= 3, "every country has a flag");
    ok(flags[0].getAttribute("src").includes("flag://w80/tr.png"), "the Turkish flag");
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
    shadow.getElementById("autoLangSwitchBg").click();
    eq(shadow.getElementById("autoNext").textSpan.textContent, "Напред", "Bulgarian Next");
    ok(shadow.getElementById("autoCountry").textContent.includes("Избор на държава"), "Bulgarian country title");
    ok(findClass(shell, "auto-country-item")[0].textContent.includes("Турция"), "Turkey in Bulgarian");
    shadow.getElementById("autoLangSwitchEn").click();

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
      (node) => node.className.includes("auto-pick-item") && node.textContent === "Black"
    )[0];
    ok(option, "the portal's own options are offered in the wizard's language");
    option.click();
    eq(colour.selectedIndex, 2, "the portal select changed");
    ok(colour._dispatched.includes("change"), "its change event fired");
    ok(!findClass(shell, "auto-pick-box").length, "the picker closes after the pick");
    eq(findClass(shell, "auto-pick-value")[0].textContent, "Black", "the new option is shown translated");

    eq(shadow.getElementById("autoNext").style.display, "flex", "Next is shown");
    eq(shadow.getElementById("autoPrev").style.display, "flex", "Back is shown");
    eq(shadow.getElementById("autoIssue").style.display, "none", "no Issue button on this page");
    shadow.getElementById("autoNext").click();
    ok(next.clicked === true, "Next clicked the portal's own next control");
    ok(shell.classList.contains("auto-nav-busy"), "the dark veil covers the page while it navigates");
  });
  await check("a date card in the wizard gets a calendar that writes the portal's date", () => {
    const page = fakePage();
    // A day of the next month: the portal's own date, and a day the calendar can
    // pick that is not in the past (a start in the past is moved, see the
    // starting-moment test below).
    const now = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    const fmt = (d) => pad(d.getDate()) + "." + pad(d.getMonth() + 1) + "." + d.getFullYear();
    const iso = (d) => d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
    const opened = new Date(now.getFullYear(), now.getMonth() + 1, 1);
    const picked = new Date(now.getFullYear(), now.getMonth() + 1, 2);
    const start = page.makeInput({
      name: "contract.ContractBegin",
      placeholder: "Начална дата",
      value: fmt(opened),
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
      (node) => node.getAttribute && node.getAttribute("data-iso") === iso(picked)
    )[0];
    ok(day, "the day cell is drawn");
    day.click();
    eq(start.value, fmt(picked), "the portal input got the picked day in its own format");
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
    eq(
      findClass(shadow.getElementById("autoBusy"), "auto-busy-text")[0].textContent,
      "Issuing your policy…",
      "the veil says the policy is being issued"
    );
    ok(shadow.getElementById("autoIssue").disabled === true, "the save button stays disabled");
  });

  await check("a save keeps its veil up for the whole issuance, not for three seconds", async () => {
    // The portal answers a save with the saved page, and issuing a policy and
    // drawing its two PDFs takes the portal a while. The veil used to come off
    // after three seconds: the customer saw the policy step again with the save
    // button live, tapped it once more and the portal restarted the issuance -
    // which is what made the wait after the last step feel endless.
    ok(
      FIELDS.includes("var AUTO_ISSUE_VEIL_MS = 20000") &&
        FIELDS.includes("autoShowNavVeil(AUTO_ISSUE_VEIL_MS)"),
      "the save's veil is held for the whole issuance (20 s, then released so it can be retried)"
    );
    const page = fakePage();
    page.makeInput({
      tag: "select",
      name: "border.ValidityMonths",
      placeholder: "Период",
      options: [{ text: "15 дни", value: "4" }],
      selectedIndex: 0,
    });
    const save = page.makeButton("Запиши");
    runOverlay(
      page,
      overlayPayload(
        {
          mode: "walkin",
          source: "scan",
          scanFile: "f.jpg",
          autonomous: true,
          visitId: "vIssueHold",
          autoLang: "en",
          autoCountry: "TR",
          fields: {},
        },
        { ready: true, fill: false, issued: false }
      )
    );
    const shadow = page.overlayShadow();
    const shell = shadow.getElementById("autoShell");
    const saveBtn = shadow.getElementById("autoIssue");
    let saveClicks = 0;
    const portalClick = save.click;
    save.click = () => {
      saveClicks += 1;
      portalClick();
    };
    saveBtn.click();
    eq(saveClicks, 1, "the portal's save control was clicked once");
    const busyText = findClass(shadow.getElementById("autoBusy"), "auto-busy-text")[0];
    eq(busyText.textContent, "Issuing your policy…", "the wait is named");
    await new Promise((resolve) => setTimeout(resolve, 3300));
    ok(shell.classList.contains("auto-nav-busy"), "the veil is still up after the old 3 s window");
    ok(saveBtn.disabled === true, "the save button is still disabled - no second issuance");
    eq(busyText.textContent, "Issuing your policy…", "the wait is still named");
    saveBtn.click();
    eq(saveClicks, 1, "a second tap while it is issuing does nothing");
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
    ok(
      flags.every((img) => /^flag:\/\/w80\/[a-z]{2}\.png$/.test(img.getAttribute("src"))),
      "flags come from the app's own flag scheme"
    );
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

  await check("the wizard opens straight on the form in Bulgarian when the landing page chose it", () => {
    const page = fakePage();
    page.makeInput({ name: "border.ClientFullName", placeholder: "Име:" });
    runOverlay(
      page,
      overlayPayload(
        {
          mode: "walkin",
          source: "scan",
          scanFile: "f.jpg",
          autonomous: true,
          visitId: "vSeedBg",
          autoLang: "bg",
          autoCountry: "TR",
          fields: {},
        },
        { ready: true, fill: false, issued: false }
      )
    );
    const shadow = page.overlayShadow();
    ok(shadow.getElementById("autoLang").classList.contains("auto-hidden"), "no language screen");
    ok(shadow.getElementById("autoCountry").classList.contains("auto-hidden"), "no country screen");
    ok(!shadow.getElementById("autoFields").classList.contains("auto-hidden"), "straight to the form");
    const labels = findClass(shadow.getElementById("autoFields"), "auto-card-label").map((n) => n.textContent);
    ok(labels.includes("Име и фамилия"), `Bulgarian labels follow the landing choice (got ${JSON.stringify(labels)})`);
    eq(shadow.getElementById("autoNext").textSpan.textContent, "Напред", "the buttons speak Bulgarian");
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
    ok(
      checksTr.some((text) => /beyan ederim/i.test(text) && /sigorta sözleşmesi/i.test(text)),
      `the declaration checkbox is translated to Turkish in full (got ${JSON.stringify(checksTr)})`
    );
    ok(!labelsTr.some((text) => /[\u0400-\u04FF]/.test(text)), "no Bulgarian field label is left in Turkish mode");
    shadow.getElementById("autoLangSwitchEn").click();
    const labelsEn = findClass(shadow.getElementById("autoFields"), "auto-card-label").map((n) => n.textContent);
    for (const wanted of ["Full name", "Plate (DKN)", "Registration certificate no.", "VIN", "Number of seats", "Start date", "Duration"]) {
      ok(labelsEn.includes(wanted), `English label ${wanted} (got ${JSON.stringify(labelsEn)})`);
    }
    ok(
      findClass(shadow.getElementById("autoFields"), "auto-check-text").some(
        (n) =>
          n.textContent ===
          "I declare that I am responsible for the accuracy of the collected and provided data about the subject and the object of the insurance contract."
      ),
      "the declaration checkbox is translated to English in full"
    );
    shadow.getElementById("autoLangSwitchBg").click();
    const labelsBg = findClass(shadow.getElementById("autoFields"), "auto-card-label").map((n) => n.textContent);
    for (const wanted of ["Име и фамилия", "Регистрационен номер (ДКН)", "Номер на свидетелство за регистрация", "Рама (VIN)", "Брой места", "Начална дата", "Период"]) {
      ok(labelsBg.includes(wanted), `Bulgarian label ${wanted} (got ${JSON.stringify(labelsBg)})`);
    }
    ok(
      findClass(shadow.getElementById("autoFields"), "auto-check-text").some(
        (n) =>
          n.textContent ===
          "Декларирам, че нося отговорност за верността на събраните и предоставени данни за субекта и обекта по застрахователния договор."
      ),
      "the declaration checkbox is shown in full in Bulgarian"
    );
  });

  await check("the kiosk's blanc number is typed into 'Единен номер на полица:' after Серия", () => {
    const page = fakePage();
    const series = page.makeInput({ name: "border.Series", value: "FA", placeholder: "Серия:" });
    const unified = page.makeInput({
      name: "border.GFNumber",
      placeholder: "Единен номер на полица:",
      value: "171446",
    });
    runOverlay(
      page,
      overlayPayload(
        {
          mode: "walkin",
          source: "scan",
          scanFile: "f.jpg",
          autonomous: true,
          visitId: "vBlancBox",
          autoLang: "en",
          autoCountry: "TR",
          fields: { BlancNumber: "175973" },
          scanFields: {},
          overwriteFields: ["BlancNumber"],
        },
        { ready: true, fill: true, issued: false }
      )
    );
    eq(unified.value, "175973", "the printer's next blanc replaces the portal's prefilled number");
    eq(series.value, "FA", "the series is left as the portal had it");
    const shadow = page.overlayShadow();
    const labels = findClass(shadow.getElementById("autoFields"), "auto-card-label").map(
      (n) => n.textContent
    );
    ok(
      labels.includes("Blank number"),
      `the box is shown as the blank number (got ${JSON.stringify(labels)})`
    );
    ok(!labels.includes("Policy number"), "it is not shown as a policy number");
  });

  await check("the starting hour is its own card and the starting minutes are dropped", () => {
    // The policy page carries three controls at its start with the same words:
    // the starting date, the starting hour and the starting minute - all three
    // used to show up as "Start date". The date stays the date, the hour is
    // "Starting time (hours)" and the minute is not asked at all.
    const page = fakePage();
    const start = page.makeInput({
      name: "contract.ContractBegin",
      placeholder: "Başlangıç Tarihi",
      value: "19.11.2026",
    });
    const hour = page.makeInput({
      tag: "select",
      name: "contract.ContractBeginHour",
      placeholder: "Başlangıç Saati",
      options: [
        { text: "00", value: "0" },
        { text: "13", value: "13" },
      ],
      selectedIndex: 1,
    });
    page.makeInput({
      tag: "select",
      name: "contract.ContractBeginMinute",
      placeholder: "Başlangıç Dakikası",
      options: [
        { text: "00", value: "0" },
        { text: "30", value: "30" },
      ],
      selectedIndex: 0,
    });
    page.makeInput({
      tag: "select",
      name: "border.ValidityMonths",
      placeholder: "Süre",
      options: [{ text: "1 AY", value: "1" }],
      selectedIndex: 0,
    });
    const context = {
      mode: "walkin",
      source: "scan",
      scanFile: "f.jpg",
      autonomous: true,
      visitId: "vStartHour",
      autoLang: "en",
      autoCountry: "TR",
      fields: { StartDate: "19.11.2026", Duration: "1 месец" },
      suspicious: [],
      translations: {},
      conflicts: {},
    };
    runOverlay(page, overlayPayload(context, { ready: true, fill: false, issued: false }));
    const shadow = page.overlayShadow();
    const fields = shadow.getElementById("autoFields");
    eq(
      findClass(fields, "auto-card-label").map((n) => n.textContent),
      ["Start date", "Starting time (hours)", "Duration"],
      "the three start-date cards became date, hour and duration (the minutes dropped)"
    );
    eq(findClass(fields, "auto-card").length, 3, "no fourth card for the minutes");
    eq(findClass(fields, "auto-date-btn").length, 1, "only the date gets a calendar button");
    eq(findClass(fields, "auto-pick").length, 1, "only the hour is a dropdown picker");
    eq(
      findClass(fields, "auto-option-btn").map((n) => n.textContent),
      ["1 month"],
      "the period (duration) is a row of buttons"
    );
    eq(start.value, "19.11.2026", "the portal's date is left alone");
    eq(hour.selectedIndex, 1, "the portal's chosen hour is left alone");
    // The hour's own list is the portal's hours, kept as the portal prints them.
    findClass(fields, "auto-pick")[0].click();
    const hourBox = findClass(shadow.getElementById("autoShell"), "auto-pick-box")[0];
    ok(hourBox, "the hour picker opens");
    eq(
      findClass(hourBox, "auto-pick-item").map((n) => n.textContent),
      ["00", "13"],
      "the portal's hours are offered as they are"
    );
    findClass(hourBox, "auto-pick-close")[0].click();

    // The same labels in the other languages (the landing page's choice).
    shadow.getElementById("autoLangSwitchTr").click();
    eq(
      findClass(fields, "auto-card-label").map((n) => n.textContent),
      ["Başlangıç Tarihi", "Başlangıç Saati (saat)", "Süre"],
      "Turkish labels"
    );
    shadow.getElementById("autoLangSwitchBg").click();
    eq(
      findClass(fields, "auto-card-label").map((n) => n.textContent),
      ["Начална дата", "Начален час (часове)", "Период"],
      "Bulgarian labels"
    );
  });

  await check("the starting hour and minute are told apart by their control names too", () => {
    // The portal may print the very same words ("Начална дата") beside all
    // three controls: the control's own name still tells the hour from the
    // date and the minute from both. A page that labels them in Bulgarian
    // ("Начален час" / "Начална минута") is read the same way, name or no name.
    const page = fakePage();
    page.makeInput({ name: "contract.ContractBegin", placeholder: "Начална дата" });
    page.makeInput({
      tag: "select",
      name: "contract.ContractBeginHour",
      placeholder: "Начална дата",
      options: [{ text: "00", value: "0" }],
      selectedIndex: 0,
    });
    page.makeInput({
      tag: "select",
      name: "contract.ContractBeginMinute",
      placeholder: "Начална дата",
      options: [{ text: "00", value: "0" }],
      selectedIndex: 0,
    });
    page.makeInput({
      tag: "select",
      placeholder: "Начален час",
      options: [{ text: "00", value: "0" }],
      selectedIndex: 0,
    });
    page.makeInput({
      tag: "select",
      placeholder: "Начална минута",
      options: [{ text: "00", value: "0" }],
      selectedIndex: 0,
    });
    runOverlay(
      page,
      overlayPayload(
        {
          mode: "walkin",
          source: "scan",
          scanFile: "f.jpg",
          autonomous: true,
          visitId: "vStartNames",
          autoLang: "en",
          autoCountry: "TR",
          fields: {},
          suspicious: [],
          translations: {},
          conflicts: {},
        },
        { ready: true, fill: false, issued: false }
      )
    );
    const shadow = page.overlayShadow();
    eq(
      findClass(shadow.getElementById("autoFields"), "auto-card-label").map((n) => n.textContent),
      ["Start date", "Starting time (hours)", "Starting time (hours)"],
      "the hours are named and both minutes are never asked"
    );
  });

  // The policy page of the real portal, as captured on 17.11.2026: ONE label -
  // "Начален час и минути:" - is printed beside the hour (contract.startHour)
  // and the minute (contract.StartMinutes). The control's own name is what
  // tells them apart: the hour is asked and starts at the next whole hour, the
  // minute is dropped and left exactly as the portal has it.
  const policyHours = () => {
    const hours = [];
    for (let h = 0; h < 24; h += 1) hours.push({ text: (h < 10 ? "0" : "") + h, value: String(h) });
    return hours;
  };

  await check("the starting hour sits beside the start date and the period is the bottom row of buttons", () => {
    // The policy page prints its starting date, the period and the starting
    // hour one after another: the wizard draws the hour right next to its
    // date and keeps the period at the bottom, as a row of buttons.
    const page = fakePage();
    page.makeInput({
      name: "contract.ContractBegin",
      placeholder: "Начална дата на валидност:",
      value: "20.11.2026",
    });
    const duration = page.makeInput({
      tag: "select",
      name: "border.ValidityMonths",
      placeholder: "Период:",
      options: [
        { text: "1 месеца", value: "1" },
        { text: "2 месеца", value: "2" },
        { text: "3 месеца", value: "3" },
        { text: "15 дни", value: "4" },
      ],
      selectedIndex: 0,
    });
    page.makeInput({
      tag: "select",
      name: "contract.startHour",
      placeholder: "Начален час и минути:",
      options: policyHours(),
      selectedIndex: 0,
    });
    fakeClock(page, 2026, 11, 20, 10, 20);
    runOverlay(
      page,
      overlayPayload(
        {
          mode: "walkin",
          source: "scan",
          scanFile: "f.jpg",
          autonomous: true,
          visitId: "vStartBeside",
          autoLang: "en",
          autoCountry: "TR",
          fields: {},
        },
        { ready: true, fill: false, issued: false }
      )
    );
    const shadow = page.overlayShadow();
    const fields = shadow.getElementById("autoFields");
    eq(
      findClass(fields, "auto-card-label").map((n) => n.textContent),
      ["Start date", "Starting time (hours)", "Duration"],
      "the hour follows its date and the period is the last card"
    );
    const cards = findClass(fields, "auto-card");
    ok(findClass(cards[0], "auto-date-btn").length === 1, "the first card is the date");
    ok(findClass(cards[1], "auto-pick").length === 1, "the hour sits right beside the date");
    const buttons = findClass(cards[2], "auto-option-btn");
    eq(
      buttons.map((n) => n.textContent),
      ["15 days", "1 month", "3 months"],
      "the period is the last card, as a row of buttons, 15 days first"
    );
    eq(findClass(fields, "auto-pick").length, 1, "only the hour is a dropdown picker");
    buttons[0].click();
    eq(duration.selectedIndex, 3, "the tapped period is written into the portal select");
    ok(buttons[0].classList.contains("selected"), "the tapped button is marked");
    shadow.getElementById("autoLangSwitchTr").click();
    eq(
      findClass(fields, "auto-option-btn").map((n) => n.textContent),
      ["15 Gün", "1 Ay", "3 Ay"],
      "the period buttons follow the chosen language"
    );
  });

  await check("the real policy page's starting hour is asked and starts at the next whole hour", () => {
    const page = fakePage();
    const date = page.makeInput({
      name: "contract.ContractBegin",
      placeholder: "Начална дата на валидност:",
      value: "20.11.2026",
    });
    const hour = page.makeInput({
      tag: "select",
      name: "contract.startHour",
      placeholder: "Начален час и минути:",
      options: policyHours(),
      selectedIndex: 0,
    });
    const minute = page.makeInput({
      tag: "select",
      name: "contract.StartMinutes",
      placeholder: "Начален час и минути:",
      options: [
        { text: "00", value: "0" },
        { text: "02", value: "2" },
      ],
      selectedIndex: 1,
    });
    fakeClock(page, 2026, 11, 20, 10, 20);
    runOverlay(
      page,
      overlayPayload(
        {
          mode: "walkin",
          source: "scan",
          scanFile: "f.jpg",
          autonomous: true,
          visitId: "vStartMoment",
          autoLang: "en",
          autoCountry: "TR",
          fields: {},
        },
        { ready: true, fill: false, issued: false }
      )
    );
    const shadow = page.overlayShadow();
    const fields = shadow.getElementById("autoFields");
    eq(
      findClass(fields, "auto-card-label").map((n) => n.textContent),
      ["Start date", "Starting time (hours)"],
      "the hour is its own card and the minute is not asked"
    );
    eq(hour.selectedIndex, 11, "the start hour is the next whole hour (10:20 -> 11)");
    eq(minute.selectedIndex, 1, "the portal's own minute is left alone");
    eq(date.value, "20.11.2026", "a start later today keeps the portal's own day");
    ok(hour._dispatched.includes("change"), "the portal sees the hour's change");
  });

  await check("an insurance made at 23:45 starts at 00 the next day, and re-picking today is moved there", () => {
    const page = fakePage();
    const date = page.makeInput({
      name: "contract.ContractBegin",
      placeholder: "Начална дата на валидност:",
      value: "20.11.2026",
    });
    const hour = page.makeInput({
      tag: "select",
      name: "contract.startHour",
      placeholder: "Начален час и минути:",
      options: policyHours(),
      selectedIndex: 0,
    });
    page.makeInput({
      tag: "select",
      name: "contract.StartMinutes",
      placeholder: "Начален час и минути:",
      options: [{ text: "00", value: "0" }],
      selectedIndex: 0,
    });
    fakeClock(page, 2026, 11, 20, 23, 45);
    runOverlay(
      page,
      overlayPayload(
        {
          mode: "walkin",
          source: "scan",
          scanFile: "f.jpg",
          autonomous: true,
          visitId: "vLateStart",
          autoLang: "en",
          autoCountry: "TR",
          fields: {},
        },
        { ready: true, fill: false, issued: false }
      )
    );
    eq(hour.selectedIndex, 0, "the next whole hour is 00");
    eq(date.value, "21.11.2026", "the start date rolled over to the next day");
    // The customer opens the calendar and taps today: 00 today is already in
    // the past, so the start is moved back to tomorrow 00 - the earliest moment
    // the cover can start.
    const shadow = page.overlayShadow();
    findClass(shadow.getElementById("autoFields"), "auto-date-btn")[0].click();
    const box = findClass(shadow.getElementById("autoShell"), "auto-date-box")[0];
    const today = page.findAll(
      box,
      (node) => node.getAttribute && node.getAttribute("data-iso") === "2026-11-20"
    )[0];
    ok(today, "the calendar offers today");
    today.click();
    eq(date.value, "21.11.2026", "a day that would start in the past is moved to the next day");
    eq(hour.selectedIndex, 0, "the hour stays at 00");
  });

  await check("the period list never offers the 2-month cover", () => {
    const page = fakePage();
    const fixture = JSON.parse(read("test/client/bulinsPortalOptions.json"));
    const duration = page.makeInput({
      tag: "select",
      name: "border.ValidityMonths",
      placeholder: "Период:",
      options: fixture.lists["border.ValidityMonths"].map((text, i) => ({ text, value: String(i + 1) })),
      selectedIndex: 0,
    });
    runOverlay(
      page,
      overlayPayload(
        {
          mode: "walkin",
          source: "scan",
          scanFile: "f.jpg",
          autonomous: true,
          visitId: "vPeriod",
          autoLang: "en",
          autoCountry: "TR",
          fields: {},
        },
        { ready: true, fill: false, issued: false }
      )
    );
    const shadow = page.overlayShadow();
    const fields = shadow.getElementById("autoFields");
    const buttons = findClass(fields, "auto-option-btn");
    eq(
      buttons.map((n) => n.textContent),
      ["15 days", "1 month", "3 months"],
      "the 2-month cover is not offered, and the periods are in the kiosk's own order"
    );
    eq(findClass(fields, "auto-pick").length, 0, "the period is not a dropdown picker");
    ok(buttons[1].classList.contains("selected"), "the portal's own choice is marked");
    eq(duration.selectedIndex, 0, "the portal keeps the period it opened on");
    buttons[2].click();
    eq(duration.selectedIndex, 2, "the tapped period is written into the portal select");
    ok(duration._dispatched.includes("change"), "the portal sees the period's change");
    ok(buttons[2].classList.contains("selected"), "the tapped button is marked");
    ok(!buttons[1].classList.contains("selected"), "the earlier choice is cleared");
  });

  await check("a portal period select that opens on 2 months is moved to the first period offered", () => {
    const page = fakePage();
    const fixture = JSON.parse(read("test/client/bulinsPortalOptions.json"));
    const duration = page.makeInput({
      tag: "select",
      name: "border.ValidityMonths",
      placeholder: "Период:",
      options: fixture.lists["border.ValidityMonths"].map((text, i) => ({ text, value: String(i + 1) })),
      selectedIndex: 1,
    });
    runOverlay(
      page,
      overlayPayload(
        {
          mode: "walkin",
          source: "scan",
          scanFile: "f.jpg",
          autonomous: true,
          visitId: "vPeriod2",
          autoLang: "en",
          autoCountry: "TR",
          fields: {},
        },
        { ready: true, fill: false, issued: false }
      )
    );
    eq(
      duration.selectedIndex,
      3,
      "the 2-month cover the portal opened on is replaced by 15 days - the first period the kiosk offers"
    );
  });

  await check("the ГГО Бонус box is not asked but stays ticked, and the declaration is shown in full", () => {
    const page = fakePage();
    const ggo = page.makeInput({
      id: "border_IsBorderPromo",
      name: "border.IsBorderPromo",
      type: "checkbox",
      placeholder: "ГГО Бонус",
    });
    const declaration = page.makeInput({
      name: "vehicle.AgreeWithData",
      type: "checkbox",
      placeholder:
        "Декларирам, че нося отговорност за верността на събраните и предоставени данни за субекта и обекта по застрахователния договор.",
    });
    // The portal prints the caption beside the box (the same table cell on the
    // real page) and its validation message in the title attribute - that is
    // not the box's caption.
    declaration.setAttribute(
      "aria-label",
      "Декларирам, че нося отговорност за верността на събраните и предоставени данни за субекта и обекта по застрахователния договор."
    );
    declaration.setAttribute("title", "Полето е задължително.");
    ggo.setAttribute("name", "border.IsBorderPromo");
    declaration.setAttribute("name", "vehicle.AgreeWithData");
    runOverlay(
      page,
      overlayPayload(
        {
          mode: "walkin",
          source: "scan",
          scanFile: "f.jpg",
          autonomous: true,
          visitId: "vGgo",
          autoLang: "en",
          autoCountry: "TR",
          fields: {},
        },
        { ready: true, fill: false, issued: false }
      )
    );
    const shadow = page.overlayShadow();
    const fields = shadow.getElementById("autoFields");
    const checks = findClass(fields, "auto-check-text").map((n) => n.textContent);
    ok(
      !checks.some((text) => /гго|ggo/i.test(text)),
      `the ГГО Бонус box is not asked (got ${JSON.stringify(checks)})`
    );
    ok(
      !checks.some((text) => /задължително|required/i.test(text)),
      `the portal's validation message is not used as a caption (got ${JSON.stringify(checks)})`
    );
    ok(
      checks.includes(
        "I declare that I am responsible for the accuracy of the collected and provided data about the subject and the object of the insurance contract."
      ),
      `the declaration is shown in full (got ${JSON.stringify(checks)})`
    );
    eq(ggo.checked, true, "the ГГО Бонус box is ticked");
    eq(declaration.checked, true, "the declaration is ticked");
  });

  await check("the live vehicle wordings reported from the kiosk are translated", () => {
    // The live lists print wordings the 17.11.2026 capture did not have: the
    // campers, the three-wheelers, the spelled-out "техника" and the reworded
    // trailers. Every one of them must come out in the wizard's language - and
    // so must a combination the exact table does not name (the band and word
    // rules).
    const reported = [
      "Кемпери",
      "Къмпинг и багажни ремаркета",
      "Строителна и земеделска техника",
      "Мотоциклети, мотопеди, АТВ, триколки до 350 куб.",
      // The same kinds of option with another wording or another bound: the
      // band rules and the word table build these.
      "Мотоциклети, мотопеди, АТВ, триколки до 350 куб.см",
      "Кемпери и къмпинг ремаркета",
      "Строителна и земеделска техн.",
      "Мотопеди, мотоциклети, АТВ",
      "Багажни и къмпинг ремаркета"
    ];
    for (const lang of ["en", "tr"]) {
      const page = fakePage();
      page.makeInput({
        tag: "select",
        name: "vehicle.type.id",
        placeholder: "Вид МПС по обем/тонаж/места:",
        options: reported.map((text, i) => ({ text, value: String(i + 1) })),
        selectedIndex: 1,
      });
      runOverlay(
        page,
        overlayPayload(
          {
            mode: "walkin",
            source: "scan",
            scanFile: "f.jpg",
            autonomous: true,
            visitId: "vLiveLists" + lang,
            autoLang: lang,
            autoCountry: "TR",
            fields: {},
          },
          { ready: true, fill: false, issued: false }
        )
      );
      const shadow = page.overlayShadow();
      const fields = shadow.getElementById("autoFields");
      findClass(fields, "auto-pick")[0].click();
      const box = findClass(shadow.getElementById("autoShell"), "auto-pick-box")[0];
      const items = findClass(box, "auto-pick-item").map((n) => n.textContent);
      const left = items.filter((text) => /[\u0400-\u04FF]/.test(text));
      ok(
        !left.length,
        `no Bulgarian wording is left (${lang}): ${JSON.stringify(left)}`
      );
      ok(items.includes(lang === "en" ? "Campers" : "Karavanlar"), `campers (${lang})`);
      ok(
        items.includes(
          lang === "en"
            ? "Camping and luggage trailers"
            : "Kamp ve bagaj römorkları"
        ),
        `the camping trailers (${lang})`
      );
      ok(
        items.includes(
          lang === "en"
            ? "Construction and agricultural equipment"
            : "İnşaat ve tarım ekipmanı"
        ),
        `the construction equipment (${lang})`
      );
      findClass(box, "auto-pick-close")[0].click();
    }
  });

  await check("every option of the real colour, purpose, fuel, body and vehicle-kind lists is translated", () => {
    const fixture = JSON.parse(read("test/client/bulinsPortalOptions.json"));
    const order = [
      "vehicle.colour.id",
      "vehicle.purpose.id",
      "vehicle.fuel.id",
      "vehicle.coupe.id",
      "vehicle.vehiclehp.id",
      "border.ValidityMonths"
    ];
    for (const lang of ["en", "tr"]) {
      const page = fakePage();
      for (const name of order) {
        page.makeInput({
          tag: "select",
          name,
          placeholder: name,
          options: fixture.lists[name].map((text, i) => ({ text, value: String(i) })),
          selectedIndex: 0,
        });
      }
      runOverlay(
        page,
        overlayPayload(
          {
            mode: "walkin",
            source: "scan",
            scanFile: "f.jpg",
            autonomous: true,
            visitId: "vRealLists" + lang,
            autoLang: lang,
            autoCountry: "TR",
            fields: {},
          },
          { ready: true, fill: false, issued: false }
        )
      );
      const shadow = page.overlayShadow();
      const fields = shadow.getElementById("autoFields");
      const picks = findClass(fields, "auto-pick");
      const pickNames = order.filter((name) => name !== "border.ValidityMonths");
      eq(picks.length, pickNames.length, `one picker per dropdown list (${lang})`);
      for (let i = 0; i < pickNames.length; i += 1) {
        const name = pickNames[i];
        picks[i].click();
        const box = findClass(shadow.getElementById("autoShell"), "auto-pick-box")[0];
        const items = findClass(box, "auto-pick-item").map((n) => n.textContent);
        const left = items.filter((text) => /[\u0400-\u04FF]/.test(text));
        ok(
          !left.length,
          `no Bulgarian option is left in ${name} (${lang}): ${JSON.stringify(left.slice(0, 8))}`
        );
        eq(items.length, fixture.lists[name].length, `every option of ${name} is offered (${lang})`);
        findClass(box, "auto-pick-close")[0].click();
      }
      // The period is a row of buttons at the bottom of the page, not a picker,
      // and its buttons are translated too.
      const periods = findClass(fields, "auto-option-btn").map((n) => n.textContent);
      eq(
        periods.length,
        fixture.lists["border.ValidityMonths"].length - 1,
        `every period but the 2-month one is offered (${lang})`
      );
      ok(
        !periods.some((text) => /[\u0400-\u04FF]/.test(text)),
        `the period buttons speak the chosen language (${lang}): ${JSON.stringify(periods)}`
      );
      // ... and they read 15 days, 1 month, 3 months whatever order the
      // portal's own list is in ("1 месеца | 2 месеца | 3 месеца | 15 дни").
      eq(
        periods,
        {
          en: ["15 days", "1 month", "3 months"],
          tr: ["15 Gün", "1 Ay", "3 Ay"],
          bg: ["15 дни", "1 месец", "3 месеца"],
        }[lang],
        `the periods are listed 15 days, 1 month, 3 months (${lang})`
      );
    }
  });

  await check("the kiosk keeps the alarm and the immobilizer at Да and never asks them", () => {
    const page = fakePage();
    const yesNo = [
      { text: "--- изберете ---", value: "0" },
      { text: "Да", value: "1" },
      { text: "Не", value: "2" },
    ];
    const alarm = page.makeInput({
      tag: "select",
      name: "vehicle.alarm",
      placeholder: "АЛАРМА:",
      options: yesNo,
      selectedIndex: 2,
    });
    const immobilizer = page.makeInput({
      tag: "select",
      name: "vehicle.immobilizer",
      placeholder: "ИМОБИЛАЙЗЕР:",
      options: yesNo,
      selectedIndex: 0,
    });
    const remote = page.makeInput({
      name: "vehicle.remotecontrolcount",
      placeholder: "Бр. дистанционни управления:",
    });
    page.makeInput({ name: "border.ClientFullName", placeholder: "Име:" });
    runOverlay(
      page,
      overlayPayload(
        { mode: "walkin", source: "scan", scanFile: "f.jpg", autonomous: true, visitId: "vYes", fields: {} },
        { ready: true, fill: false, issued: false }
      )
    );
    const shadow = page.overlayShadow();
    languageThenCountry(shadow, "autoLangEn");
    const fields = shadow.getElementById("autoFields");
    const labels = findClass(fields, "auto-card-label").map((n) => n.textContent);
    ok(
      !labels.some((text) => /alarm|immobil|remote|дистанционни/i.test(text)),
      `no alarm / immobilizer / remote-control card is drawn (got ${JSON.stringify(labels)})`
    );
    eq(findClass(fields, "auto-pick").length, 0, "none of them is asked as a picker");
    eq(alarm.value, "1", "the alarm is put to Да");
    eq(immobilizer.value, "1", "the immobilizer is put to Да");
    ok(alarm._dispatched.includes("change"), "the portal sees the alarm's change");
    eq(remote.value, "", "the remote-control count is left alone");
  });

  await check("the payload is not asked, the right-hand drive box is, and the dropdown options are translated", () => {
    const page = fakePage();
    page.makeInput({ name: "vehicle.vehicleload", placeholder: "Товароносимост = F.1 - G (кг):" });
    page.makeInput({ name: "vehicle.isrightwheel", type: "checkbox" });
    page.makeInput({
      tag: "select",
      name: "colour",
      placeholder: "Цвят",
      options: [
        { text: "--- изберете ---", value: "0" },
        { text: "Бял", value: "1" },
        { text: "Черен - перла", value: "2" },
        { text: "Бял перла", value: "3" },
        { text: "Специален", value: "4" },
      ],
      selectedIndex: 1,
    });
    page.makeInput({
      tag: "select",
      name: "vehicle.type.id",
      placeholder: "Вид МПС по обем/тонаж/места",
      options: [
        { text: "--- изберете ---", value: "0" },
        { text: "Тонаж", value: "1" },
      ],
      selectedIndex: 1,
    });
    runOverlay(
      page,
      overlayPayload(
        { mode: "walkin", source: "scan", scanFile: "f.jpg", autonomous: true, visitId: "vOpt", fields: {} },
        { ready: true, fill: false, issued: false }
      )
    );
    const shadow = page.overlayShadow();
    languageThenCountry(shadow, "autoLangTr");
    const fields = shadow.getElementById("autoFields");
    let labels = findClass(fields, "auto-card-label").map((n) => n.textContent);
    ok(
      !labels.some((text) => /taşıma kapasitesi|товароносимост|payload/i.test(text)),
      `no payload card is drawn (got ${JSON.stringify(labels)})`
    );
    const checks = findClass(fields, "auto-check-text").map((n) => n.textContent);
    ok(
      checks.includes("Sağ direksiyon (direksiyon sağda)"),
      `the right-hand drive box names itself (got ${JSON.stringify(checks)})`
    );
    let values = findClass(fields, "auto-pick-value").map((n) => n.textContent);
    eq(values[0], "Beyaz", "the chosen colour is shown in Turkish");
    eq(values[1], "Tonaj", "the chosen vehicle type is shown in Turkish");

    // The picker lists the portal's options in the customer's language; a word
    // the wizard does not know stays as the portal wrote it.
    findClass(fields, "auto-pick")[0].click();
    let box = findClass(shadow.getElementById("autoShell"), "auto-pick-box")[0];
    const items = findClass(box, "auto-pick-item").map((n) => n.textContent);
    ok(box.textContent.includes("Seçin · Renk"), "the picker's own title");
    ok(items.includes("Beyaz"), "a colour option");
    ok(items.includes("Siyah İnci"), `a two-word colour option (got ${JSON.stringify(items)})`);
    ok(items.includes("Beyaz İnci"), "a colour option built from two known words");
    ok(items.includes("Специален"), "an unknown option is left as the portal wrote it");
    findClass(box, "auto-pick-close")[0].click();

    shadow.getElementById("autoLangSwitchEn").click();
    labels = findClass(fields, "auto-card-label").map((n) => n.textContent);
    ok(
      !labels.some((text) => /payload|товароносимост|taşıma kapasitesi/i.test(text)),
      `the payload is not asked in English either (got ${JSON.stringify(labels)})`
    );
    ok(labels.includes("Vehicle type (volume/tonnage/seats)"), "the vehicle type's English label");
    const checksEn = findClass(fields, "auto-check-text").map((n) => n.textContent);
    ok(
      checksEn.includes("Right-hand drive (steering wheel on the right)"),
      `the right-hand drive box in English (got ${JSON.stringify(checksEn)})`
    );
    values = findClass(fields, "auto-pick-value").map((n) => n.textContent);
    eq(values[0], "White", "the chosen colour follows the language switch");
    eq(values[1], "Tonnage", "the chosen vehicle type follows the language switch");
    findClass(fields, "auto-pick")[0].click();
    box = findClass(shadow.getElementById("autoShell"), "auto-pick-box")[0];
    const itemsEn = findClass(box, "auto-pick-item").map((n) => n.textContent);
    ok(itemsEn.includes("Black Pearl") && itemsEn.includes("White Pearl"), "the options are in English too");
    findClass(box, "auto-pick-close")[0].click();

    shadow.getElementById("autoLangSwitchBg").click();
    labels = findClass(fields, "auto-card-label").map((n) => n.textContent);
    ok(
      !labels.some((text) => /товароносимост|payload/i.test(text)),
      `no payload card in Bulgarian either (got ${JSON.stringify(labels)})`
    );
    values = findClass(fields, "auto-pick-value").map((n) => n.textContent);
    eq(values[0], "Бял", "the chosen colour in Bulgarian");
  });

  await check("the key counts are office answers: hidden, 2 original keys, duplicates empty or 0", () => {
    const page = fakePage();
    const original = page.makeInput({
      name: "vehicle.originalkeycount",
      placeholder: "Бр. оригинални ключове:",
    });
    const duplicate = page.makeInput({
      name: "vehicle.duplicatekeycount",
      placeholder: "Бр. ключове дубликати:",
    });
    const requiredDuplicate = page.makeInput({
      name: "vehicle.sparekeycount",
      placeholder: "Бр. ключове дубликати:",
    });
    requiredDuplicate.required = true;
    page.makeInput({ name: "border.ClientFullName", placeholder: "Име:" });
    runOverlay(
      page,
      overlayPayload(
        { mode: "walkin", source: "scan", scanFile: "f.jpg", autonomous: true, visitId: "vKeys", fields: {} },
        { ready: true, fill: false, issued: false }
      )
    );
    const shadow = page.overlayShadow();
    languageThenCountry(shadow, "autoLangEn");
    const fields = shadow.getElementById("autoFields");
    const labels = findClass(fields, "auto-card-label").map((n) => n.textContent);
    ok(
      !labels.some((text) => /key|ключ/i.test(text)),
      `no key-count card is drawn (got ${JSON.stringify(labels)})`
    );
    eq(original.value, "2", "the original keys default to 2");
    eq(duplicate.value, "", "the duplicate keys stay empty");
    eq(requiredDuplicate.value, "0", "a required duplicate-keys field gets 0");
  });

  await check("a missing required field is named in the wizard, never the portal's bare alert", () => {
    const page = fakePage();
    const declaration = page.makeInput({
      name: "some.check",
      type: "checkbox",
      placeholder: "Декларирам, че нося отговорност за данните.",
    });
    declaration.required = true;
    page.makeButton("Напред");
    runOverlay(
      page,
      overlayPayload(
        { mode: "walkin", source: "scan", scanFile: "f.jpg", autonomous: true, visitId: "vReqMsg", fields: {} },
        { ready: true, fill: false, issued: false }
      )
    );
    const shadow = page.overlayShadow();
    languageThenCountry(shadow, "autoLangEn");
    const shell = shadow.getElementById("autoShell");
    const fields = shadow.getElementById("autoFields");
    const card = findClass(fields, "auto-card")[0];
    const notice = shadow.getElementById("autoNotice");
    ok(notice, "the wizard draws a notice line above the step buttons");
    ok(notice.classList.contains("auto-hidden"), "nothing is shown before Next is pressed");

    shadow.getElementById("autoNext").click();
    ok(card.classList.contains("auto-missing"), "the missing required card is outlined in red");
    eq(notice.textContent, "Declaration is required", "the notice names the field");
    ok(!notice.classList.contains("auto-hidden"), "the notice is shown");
    ok(!shell.classList.contains("auto-nav-busy"), "no step is taken while a required field is empty");
    ok(card.scrolledIntoView, "the missing card is scrolled into view");

    // The portal's own alert ("Полето е задължително.") is caught the same way:
    // no native box, the same named message instead.
    page.window.alert("Полето е задължително.");
    eq(page.alertCalls.length, 0, "the portal's bare alert never reaches the customer");
    eq(notice.textContent, "Declaration is required", "the wizard still names the field");

    // A different alert still reaches the page.
    page.window.alert("Something else");
    eq(page.alertCalls, ["Something else"], "an unrelated alert is left alone");

    // Ticking the checkbox clears the outline and the notice, and Next moves on.
    const check = findClass(fields, "auto-check")[0].children[0];
    check.checked = true;
    check.dispatchEvent({ type: "change" });
    shadow.__insuranceSync();
    ok(!card.classList.contains("auto-missing"), "a ticked checkbox clears the outline");
    ok(notice.classList.contains("auto-hidden"), "nothing missing: the notice is hidden");
    shadow.getElementById("autoNext").click();
    ok(shell.classList.contains("auto-nav-busy"), "Next goes through once the box is ticked");
  });

  await check("every option of the purpose, vehicle type and make lists is translated", () => {
    const page = fakePage();
    page.makeInput({
      tag: "select",
      name: "vehicle.purpose.id",
      placeholder: "Предназначение",
      options: [
        { text: "--- изберете ---", value: "0" },
        { text: "Лични нужди", value: "1" },
        { text: "Търговски цели", value: "2" },
        { text: "Превоз на товари", value: "3" },
        { text: "Таксиметров превоз", value: "4" },
      ],
      selectedIndex: 1,
    });
    page.makeInput({
      tag: "select",
      name: "vehicle.type.id",
      placeholder: "Вид МПС по обем/тонаж/места",
      options: [
        { text: "--- изберете ---", value: "0" },
        { text: "Леки автомобили до 1200 см3", value: "1" },
        { text: "Леки автомобили от 1201 см3 до 1500 см3", value: "2" },
        { text: "Товарни автомобили до 3.5 т", value: "3" },
        { text: "Автобуси до 22 места", value: "4" },
      ],
      selectedIndex: 1,
    });
    const make = page.makeInput({
      tag: "select",
      name: "vehicle.make",
      placeholder: "Марка",
      options: [
        { text: "-", value: "-" },
        { text: "АУДИ", value: "1" },
        { text: "DACIA", value: "2" },
        { text: "ДРУГА МАРКА", value: "3" },
      ],
      selectedIndex: 0,
    });
    runOverlay(
      page,
      overlayPayload(
        { mode: "walkin", source: "scan", scanFile: "f.jpg", autonomous: true, visitId: "vOptAll", fields: {} },
        { ready: true, fill: false, issued: false }
      )
    );
    const shadow = page.overlayShadow();
    languageThenCountry(shadow, "autoLangEn");
    const shell = shadow.getElementById("autoShell");
    const fields = shadow.getElementById("autoFields");
    const picks = findClass(fields, "auto-pick");
    eq(picks.length, 3, "purpose, vehicle type and make are pickers");
    eq(picks[0].children[0].textContent, "Personal use", "the chosen purpose is shown in English");

    picks[0].click();
    let box = findClass(shell, "auto-pick-box")[0];
    let items = findClass(box, "auto-pick-item").map((n) => n.textContent);
    ok(items.includes("Choose"), `the list's own placeholder is translated (got ${JSON.stringify(items)})`);
    ok(items.includes("Personal use"), "the personal-use option");
    ok(items.includes("Commercial use"), "the commercial-use option");
    ok(items.includes("Freight transport"), "the freight option");
    ok(items.includes("Taxi"), "the taxi option");
    ok(!items.some((text) => /[\u0400-\u04FF]/.test(text)), "no Bulgarian option is left in the purpose list");
    findClass(box, "auto-pick-close")[0].click();

    eq(
      picks[1].children[0].textContent,
      "Passenger cars up to 1200 cm³",
      "the chosen vehicle type is shown in English"
    );
    picks[1].click();
    box = findClass(shell, "auto-pick-box")[0];
    items = findClass(box, "auto-pick-item").map((n) => n.textContent);
    ok(items.includes("Passenger cars from 1201 to 1500 cm³"), `a volume band (got ${JSON.stringify(items)})`);
    ok(items.includes("Trucks up to 3.5 t"), "a tonnage band");
    ok(items.includes("Buses up to 22 seats"), "a seats band");
    ok(!items.some((text) => /[\u0400-\u04FF]/.test(text)), "no Bulgarian option is left in the vehicle type list");
    findClass(box, "auto-pick-close")[0].click();

    // The make list opens on "Another (I'll type it in myself)"; a Cyrillic
    // brand is shown in Latin, the portal's own "other" option translated.
    eq(
      picks[2].children[0].textContent,
      "Another (I'll type it in myself)",
      "the make card shows the type-it-in choice"
    );
    picks[2].click();
    box = findClass(shell, "auto-pick-box")[0];
    items = findClass(box, "auto-pick-item").map((n) => n.textContent);
    eq(items[0], "Another (I'll type it in myself)", "the type-it-in choice is the first entry");
    ok(items.includes("AUDI"), "a Cyrillic make is shown in Latin");
    ok(items.includes("DACIA"), "a Latin make stays as it is");
    ok(items.includes("Other brand"), "the portal's own other-make option is translated");
    ok(!items.some((text) => /[\u0400-\u04FF]/.test(text)), "no Cyrillic is left in the make list");

    // Picking "Another (I'll type it in myself)" selects the portal's other option.
    findClass(box, "auto-pick-item")[0].click();
    eq(make.selectedIndex, 3, "choosing the type-it-in entry picks the portal's other option");
  });

  await check("every option of the real vehicle type list is translated", () => {
    const page = fakePage();
    // The exact options the Bulins form prints (a captured page, 17.11.2026):
    // compound classes, payload wording, куб.см, two bounds and two bands in
    // one option, and the fixed entries.
    const typeOptions = [
      "--- изберете ---",
      "Леки автомобили до 1200 см3",
      "Леки автомобили от 1201 см3 до 1300 см3",
      "Леки автомобили от 1301 см3 до 1400 см3",
      "Леки автомобили от 1401 см3 до 1500 см3",
      "Леки автомобили от 1501 см3 до 1600 см3",
      "Леки автомобили от 1601 см3 до 1800 см3",
      "Леки автомобили от 1801 см3 до 2000 см3",
      "Леки автомобили от 2001 см3 до 2500 см3",
      "Леки автомобили над 2501 см3",
      "Мотоциклети, мотопеди до 350 куб.см",
      "МОТОЦИКЛЕТИ над 350 куб.см",
      "Товарни автомобили с товароносимост до 1.5 т.",
      "Товарни автомобили с товароносимост от 1.5 т. до 2.5 т.",
      "Товарни автомобили с товароносимост от 2.5 т. до 3.5 т.",
      "Товарни автомобили с товароносимост от 3.5 т. до 5 т.",
      "Товарни автомобили с товароносимост от 5 т. до 10 т.",
      "Товарни автомобили с товароносимост от 10 т. до 20 т.",
      "Товарни автомобили с товароносимост над 20 т.",
      "СЕДЛОВИ ВЛЕКАЧИ БЕЗ ПРИКАЧНИ УСТРОЙСТВА",
      "Ремаркета",
      "Леки автомобили над 7 места и автобуси до 20 места",
      "Автобуси над 20 места до 40 места",
      "Автобуси над 40 места",
      "Тролейбуси, трамвай",
      "Строителна техника"
    ];
    const expectedEn = [
      "Choose",
      "Passenger cars up to 1200 cm³",
      "Passenger cars from 1201 to 1300 cm³",
      "Passenger cars from 1301 to 1400 cm³",
      "Passenger cars from 1401 to 1500 cm³",
      "Passenger cars from 1501 to 1600 cm³",
      "Passenger cars from 1601 to 1800 cm³",
      "Passenger cars from 1801 to 2000 cm³",
      "Passenger cars from 2001 to 2500 cm³",
      "Passenger cars over 2501 cm³",
      "Motorcycles, mopeds up to 350 cm³",
      "Motorcycles over 350 cm³",
      "Trucks with payload up to 1.5 t",
      "Trucks with payload from 1.5 to 2.5 t",
      "Trucks with payload from 2.5 to 3.5 t",
      "Trucks with payload from 3.5 to 5 t",
      "Trucks with payload from 5 to 10 t",
      "Trucks with payload from 10 to 20 t",
      "Trucks with payload over 20 t",
      "Tractor units without coupling devices",
      "Trailers",
      "Passenger cars over 7 seats and buses up to 20 seats",
      "Buses over 20 seats up to 40 seats",
      "Buses over 40 seats",
      "Trolleybuses, trams",
      "Construction equipment"
    ];
    const expectedTr = [
      "Seçiniz",
      "1200 cm³'e kadar otomobil",
      "1201 - 1300 cm³ arası otomobil",
      "1301 - 1400 cm³ arası otomobil",
      "1401 - 1500 cm³ arası otomobil",
      "1501 - 1600 cm³ arası otomobil",
      "1601 - 1800 cm³ arası otomobil",
      "1801 - 2000 cm³ arası otomobil",
      "2001 - 2500 cm³ arası otomobil",
      "2501 cm³ üzeri otomobil",
      "350 cm³'e kadar motosiklet, moped",
      "350 cm³ üzeri motosiklet",
      "1.5 tona kadar taşıma kapasiteli kamyonet",
      "1.5 - 2.5 ton arası taşıma kapasiteli kamyonet",
      "2.5 - 3.5 ton arası taşıma kapasiteli kamyonet",
      "3.5 - 5 ton arası taşıma kapasiteli kamyonet",
      "5 - 10 ton arası taşıma kapasiteli kamyonet",
      "10 - 20 ton arası taşıma kapasiteli kamyonet",
      "20 ton üzeri taşıma kapasiteli kamyonet",
      "Bağlantı tertibatı olmayan çekiciler",
      "Römork",
      "7 koltuk üzeri otomobil ve 20 koltuğa kadar otobüs",
      "20 koltuk üzeri 40 koltuğa kadar otobüs",
      "40 koltuk üzeri otobüs",
      "Troleybüs, tramvay",
      "İnşaat ekipmanı"
    ];
    eq(typeOptions.length, expectedEn.length, "the English expectations cover the list");
    eq(typeOptions.length, expectedTr.length, "the Turkish expectations cover the list");
    page.makeInput({
      tag: "select",
      name: "vehicle.type.id",
      placeholder: "Вид МПС по обем/тонаж/места",
      options: typeOptions.map((text, i) => ({ text, value: String(i) })),
      selectedIndex: 1,
    });
    runOverlay(
      page,
      overlayPayload(
        { mode: "walkin", source: "scan", scanFile: "f.jpg", autonomous: true, visitId: "vTypeAll", fields: {} },
        { ready: true, fill: false, issued: false }
      )
    );
    const shadow = page.overlayShadow();
    languageThenCountry(shadow, "autoLangEn");
    const shell = shadow.getElementById("autoShell");
    const fields = shadow.getElementById("autoFields");
    eq(
      findClass(fields, "auto-pick-value")[0].textContent,
      expectedEn[1],
      "the chosen vehicle type is shown in English"
    );
    findClass(fields, "auto-pick")[0].click();
    let box = findClass(shell, "auto-pick-box")[0];
    eq(
      findClass(box, "auto-pick-item").map((n) => n.textContent),
      expectedEn,
      "the whole vehicle type list in English"
    );
    ok(
      !findClass(box, "auto-pick-item").some((n) => /[\u0400-\u04FF]/.test(n.textContent)),
      "no Bulgarian option is left in the vehicle type list"
    );
    findClass(box, "auto-pick-close")[0].click();

    shadow.getElementById("autoLangSwitchTr").click();
    eq(
      findClass(fields, "auto-pick-value")[0].textContent,
      expectedTr[1],
      "the chosen vehicle type follows the language switch"
    );
    findClass(fields, "auto-pick")[0].click();
    box = findClass(shell, "auto-pick-box")[0];
    eq(
      findClass(box, "auto-pick-item").map((n) => n.textContent),
      expectedTr,
      "the whole vehicle type list in Turkish"
    );
    ok(
      !findClass(box, "auto-pick-item").some((n) => /[\u0400-\u04FF]/.test(n.textContent)),
      "no Bulgarian option is left in the Turkish list"
    );
    findClass(box, "auto-pick-close")[0].click();
  });

  // The vehicle type by volume ("Вид МПС по обем/тонаж/места") is derived from
  // the engine capacity ("Обем на двигателя") the scan or the customer gave.
  const TYPE_VOLUME_OPTIONS = [
    "--- изберете ---",
    "Леки автомобили до 1200 см3",
    "Леки автомобили от 1201 см3 до 1300 см3",
    "Леки автомобили от 1301 см3 до 1400 см3",
    "Леки автомобили от 1401 см3 до 1500 см3",
    "Леки автомобили от 1501 см3 до 1600 см3",
    "Леки автомобили от 1601 см3 до 1800 см3",
    "Леки автомобили от 1801 см3 до 2000 см3",
    "Леки автомобили от 2001 см3 до 2500 см3",
    "Леки автомобили над 2501 см3",
    "Мотоциклети, мотопеди до 350 куб.см",
    "МОТОЦИКЛЕТИ над 350 куб.см",
    "Товарни автомобили с товароносимост до 1.5 т.",
    "Леки автомобили над 7 места и автобуси до 20 места",
  ];
  function vehicleTypePage({ capacity = "", kindIndex = 1 } = {}) {
    const page = fakePage();
    page.makeInput({
      name: "vehicle.enginecapacity",
      placeholder: "ОБЕМ НА ДВИГАТЕЛЯ:",
      value: capacity,
    });
    const volume = page.makeInput({
      tag: "select",
      name: "vehicle.type.id",
      placeholder: "Вид МПС по обем/тонаж/места",
      options: TYPE_VOLUME_OPTIONS.map((text, i) => ({ text, value: String(i) })),
      selectedIndex: 0,
    });
    const kind = page.makeInput({
      tag: "select",
      name: "vehicle.vehiclehp.id",
      placeholder: "Вид МПС:",
      options: [
        { text: "--- изберете ---", value: "0" },
        { text: "Лек автомобил до 120 Kw", value: "1" },
        { text: "Мотопеди, мотоциклети, АТВ", value: "2" },
        { text: "Товарни автомобили до 3.5 - 20 тона", value: "3" },
      ],
      selectedIndex: kindIndex,
    });
    runOverlay(
      page,
      overlayPayload(
        {
          mode: "walkin",
          source: "scan",
          scanFile: "f.jpg",
          autonomous: true,
          visitId: "vTypeAuto",
          fields: {},
        },
        { ready: true, fill: false, issued: false }
      )
    );
    const shadow = page.overlayShadow();
    languageThenCountry(shadow, "autoLangEn");
    return { page, shadow, volume, kind };
  }

  await check("the vehicle type by volume is picked from the engine capacity", () => {
    // 1598 cm3 in a passenger car: the 1501-1600 band, never the
    // "МОТОЦИКЛЕТИ над 350 куб.см" band that also holds 1598.
    const t = vehicleTypePage({ capacity: "1598" });
    eq(t.volume.selectedIndex, 5, "1598 cm3 is the 1501-1600 band");
    ok(t.volume._dispatched.includes("change"), "the portal sees the change");
    eq(
      t.volume.getAttribute("data-insurance-worker-edited"),
      "1",
      "the picked band is the customer's answer from then on"
    );
    const fields = t.shadow.getElementById("autoFields");
    eq(
      findClass(fields, "auto-pick-value")[0].textContent,
      "Passenger cars from 1501 to 1600 cm³",
      "the card shows the picked band"
    );
    // The band edges, the thousands space and litres ("1.6") all read as cm3.
    eq(vehicleTypePage({ capacity: "1200" }).volume.selectedIndex, 1, "1200 is the up-to-1200 band");
    eq(vehicleTypePage({ capacity: "1201" }).volume.selectedIndex, 2, "1201 starts the next band");
    eq(vehicleTypePage({ capacity: "2500" }).volume.selectedIndex, 8, "2500 is the 2001-2500 band");
    eq(vehicleTypePage({ capacity: "2501" }).volume.selectedIndex, 9, "2501 is the over-2501 band");
    eq(vehicleTypePage({ capacity: "1 598" }).volume.selectedIndex, 5, "a thousands space still reads 1598");
    eq(vehicleTypePage({ capacity: "1.6" }).volume.selectedIndex, 5, "litres read as cm3");
    // Nothing to derive from: the portal keeps its own placeholder.
    eq(vehicleTypePage({ capacity: "" }).volume.selectedIndex, 0, "an empty capacity picks nothing");
    eq(vehicleTypePage({ capacity: "abc" }).volume.selectedIndex, 0, "a non-number picks nothing");
  });

  await check("the Вид МПС class picks the list the volume band is read from", () => {
    // A 600 cm3 motorcycle is the "над 350" band, a 250 cm3 one the "до 350".
    eq(
      vehicleTypePage({ capacity: "600", kindIndex: 2 }).volume.selectedIndex,
      11,
      "a 600 cm3 motorcycle is over 350"
    );
    eq(
      vehicleTypePage({ capacity: "250", kindIndex: 2 }).volume.selectedIndex,
      10,
      "a 250 cm3 motorcycle is up to 350"
    );
    // A truck's band is a payload, not an engine capacity: nothing is guessed.
    eq(
      vehicleTypePage({ capacity: "2500", kindIndex: 3 }).volume.selectedIndex,
      0,
      "a truck gets no car band"
    );
    // The customer changes the class: the band follows it.
    const t = vehicleTypePage({ capacity: "600" });
    eq(t.volume.selectedIndex, 1, "a car's 600 cm3 is the up-to-1200 band");
    findClass(t.shadow.getElementById("autoFields"), "auto-pick")[1].click();
    const box = findClass(t.shadow.getElementById("autoShell"), "auto-pick-box")[0];
    // "Мотопеди, мотоциклети, АТВ" is the third row of the Вид МПС picker (its
    // own placeholder comes first).
    findClass(box, "auto-pick-item")[2].click();
    eq(t.kind.selectedIndex, 2, "the kind pick lands in the portal select");
    eq(t.volume.selectedIndex, 11, "the motorcycle band replaces the car one");
  });

  await check("a capacity the customer types picks the band, and their own picks stand", () => {
    const t = vehicleTypePage({ capacity: "" });
    const fields = t.shadow.getElementById("autoFields");
    const input = findClass(fields, "auto-input")[0];
    input.value = "1598";
    input.dispatchEvent({ type: "input" });
    input.dispatchEvent({ type: "blur" });
    eq(t.volume.selectedIndex, 5, "the band follows the typed capacity");
    eq(
      findClass(fields, "auto-pick-value")[0].textContent,
      "Passenger cars from 1501 to 1600 cm³",
      "the card shows the band after the field is left"
    );

    // A band the customer picks by hand stands while the capacity is unchanged.
    findClass(fields, "auto-pick")[0].click();
    const box = findClass(t.shadow.getElementById("autoShell"), "auto-pick-box")[0];
    // The picker's rows follow the portal's options (placeholder first): row 8
    // is the 2001-2500 band.
    findClass(box, "auto-pick-item")[8].click();
    eq(t.volume.selectedIndex, 8, "the customer's own band");
    t.shadow.__insuranceSync();
    eq(t.volume.selectedIndex, 8, "their band stands while the capacity is unchanged");

    // ...and follows a new capacity.
    input.value = "1100";
    input.dispatchEvent({ type: "input" });
    input.dispatchEvent({ type: "blur" });
    eq(t.volume.selectedIndex, 1, "a new capacity picks its own band");
  });

  await check("a tonnage or seats choice is never replaced by the engine capacity", () => {
    const t = vehicleTypePage({ capacity: "1598" });
    const fields = t.shadow.getElementById("autoFields");
    const input = findClass(fields, "auto-input")[0];
    // The customer picks the truck band (picker row 12 is "Товарни автомобили
    // с товароносимост до 1.5 т.").
    findClass(fields, "auto-pick")[0].click();
    const box = findClass(t.shadow.getElementById("autoShell"), "auto-pick-box")[0];
    findClass(box, "auto-pick-item")[12].click();
    eq(t.volume.selectedIndex, 12, "the tonnage band is chosen");
    input.value = "1000";
    input.dispatchEvent({ type: "input" });
    input.dispatchEvent({ type: "blur" });
    t.shadow.__insuranceSync();
    eq(t.volume.selectedIndex, 12, "the tonnage band is left alone");
  });

  await check("the scanned engine capacity fills the form and its band with it", () => {
    const page = fakePage();
    const capacity = page.makeInput({
      name: "vehicle.enginecapacity",
      placeholder: "ОБЕМ НА ДВИГАТЕЛЯ:",
    });
    const volume = page.makeInput({
      tag: "select",
      name: "vehicle.type.id",
      placeholder: "Вид МПС по обем/тонаж/места",
      options: TYPE_VOLUME_OPTIONS.map((text, i) => ({ text, value: String(i) })),
      selectedIndex: 0,
    });
    page.makeInput({
      tag: "select",
      name: "vehicle.vehiclehp.id",
      placeholder: "Вид МПС:",
      options: [
        { text: "--- изберете ---", value: "0" },
        { text: "Лек автомобил до 120 Kw", value: "1" },
        { text: "Мотопеди, мотоциклети, АТВ", value: "2" },
      ],
      selectedIndex: 0,
    });
    runOverlay(
      page,
      overlayPayload(
        {
          mode: "walkin",
          source: "scan",
          scanFile: "f.jpg",
          autonomous: true,
          visitId: "vTypeScan",
          fields: { EngineCapacity: "1598" },
        },
        { ready: true, fill: true, issued: false }
      )
    );
    const shadow = page.overlayShadow();
    languageThenCountry(shadow, "autoLangEn");
    eq(capacity.value, "1598", "the scan's capacity is typed into the portal");
    eq(volume.selectedIndex, 5, "the band follows the scanned capacity");
  });

  // "Вид МПС" splits the car kind at 120 kW: "Мощност (kW)" decides which one.
  const VEHICLE_KIND_OPTIONS = [
    "--- изберете ---",
    "Лек автомобил до 120 Kw",
    "Лек автомобил над 120 Kw",
    "Мотопеди, мотоциклети, АТВ",
    "Товарни автомобили до 3.5 - 20 тона",
  ];
  function vehicleKindPage({ power = "", kindIndex = 1, fields = {}, fill = false } = {}) {
    const page = fakePage();
    const powerInput = page.makeInput({
      name: "vehicle.power",
      placeholder: "МОЩНОСТ (KW):",
      value: power,
    });
    const kind = page.makeInput({
      tag: "select",
      name: "vehicle.vehiclehp.id",
      placeholder: "Вид МПС:",
      options: VEHICLE_KIND_OPTIONS.map((text, i) => ({ text, value: String(i) })),
      selectedIndex: kindIndex,
    });
    runOverlay(
      page,
      overlayPayload(
        {
          mode: "walkin",
          source: "scan",
          scanFile: "f.jpg",
          autonomous: true,
          visitId: "vKindAuto",
          fields,
        },
        { ready: true, fill, issued: false }
      )
    );
    const shadow = page.overlayShadow();
    languageThenCountry(shadow, "autoLangEn");
    return { page, shadow, kind, powerInput };
  }

  await check("the Вид МПС 120 kW split is picked from the power", () => {
    eq(vehicleKindPage({ power: "85" }).kind.selectedIndex, 1, "85 kW is the up-to-120 kind");
    eq(vehicleKindPage({ power: "120" }).kind.selectedIndex, 1, "120 kW stays in the up-to-120 kind");
    eq(vehicleKindPage({ power: "120.5" }).kind.selectedIndex, 2, "120.5 kW is the over-120 kind");
    eq(vehicleKindPage({ power: "150" }).kind.selectedIndex, 2, "150 kW is the over-120 kind");
    eq(vehicleKindPage({ power: "66 kW" }).kind.selectedIndex, 1, "a unit typed after the number is read");
    // An empty kind (no scan, no default yet) is filled by the power too.
    eq(vehicleKindPage({ power: "150", kindIndex: 0 }).kind.selectedIndex, 2, "an empty kind is filled");
    // A power band already chosen (the default's "до 120 Kw") follows the power.
    const t = vehicleKindPage({ power: "150" });
    ok(t.kind._dispatched.includes("change"), "the portal sees the change");
    eq(
      t.kind.getAttribute("data-insurance-worker-edited"),
      "1",
      "the pick is the customer's answer from then on"
    );
    eq(
      findClass(t.shadow.getElementById("autoFields"), "auto-pick-value")[0].textContent,
      "Car over 120 kW",
      "the card shows the picked kind"
    );
    // Nothing to derive from, and other classes are never touched.
    eq(vehicleKindPage({ power: "" }).kind.selectedIndex, 1, "no power: the portal value stays");
    eq(
      vehicleKindPage({ power: "150", kindIndex: 3 }).kind.selectedIndex,
      3,
      "a motorcycle kind is left alone"
    );
    eq(
      vehicleKindPage({ power: "150", kindIndex: 4 }).kind.selectedIndex,
      4,
      "a truck kind is left alone"
    );
  });

  await check("a power the customer types picks the kind, and their own pick stands", () => {
    const t = vehicleKindPage({ power: "" });
    const fields = t.shadow.getElementById("autoFields");
    const input = findClass(fields, "auto-input")[0];
    input.value = "150";
    input.dispatchEvent({ type: "input" });
    input.dispatchEvent({ type: "blur" });
    eq(t.kind.selectedIndex, 2, "the kind follows the typed power");
    eq(
      findClass(fields, "auto-pick-value")[0].textContent,
      "Car over 120 kW",
      "the card shows the kind after the field is left"
    );

    // A kind picked by hand stands while the power is unchanged.
    findClass(fields, "auto-pick")[0].click();
    const box = findClass(t.shadow.getElementById("autoShell"), "auto-pick-box")[0];
    findClass(box, "auto-pick-item")[1].click();
    eq(t.kind.selectedIndex, 1, "the customer's own kind");
    t.shadow.__insuranceSync();
    eq(t.kind.selectedIndex, 1, "their kind stands while the power is unchanged");

    // ...and follows a new power.
    input.value = "160";
    input.dispatchEvent({ type: "input" });
    input.dispatchEvent({ type: "blur" });
    eq(t.kind.selectedIndex, 2, "a new power picks its own kind");
  });

  await check("the scanned power decides the 120 kW kind, even against a scan's kind", () => {
    const scanned = vehicleKindPage({
      kindIndex: 0,
      fields: { Power: "150" },
      fill: true,
    });
    eq(scanned.powerInput.value, "150", "the scan's power is typed into the portal");
    eq(scanned.kind.selectedIndex, 2, "150 kW from the scan is the over-120 kind");
    const mixed = vehicleKindPage({
      kindIndex: 0,
      fields: { Power: "150", VehicleKind: "Лек автомобил до 120 Kw" },
      fill: true,
    });
    eq(mixed.kind.selectedIndex, 2, "the power wins over the scan's up-to-120 wording");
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
    eq(
      picks[0].children[0].textContent,
      "Another (I'll type it in myself)",
      "the make defaults to typing it in"
    );
    eq(
      picks[1].children[0].textContent,
      "Another (I'll type it in myself)",
      "the model defaults to typing it in too"
    );
    picks[1].click();
    let box = findClass(shell, "auto-pick-box")[0];
    ok(box && box.textContent.includes("Choose make first"), "the empty picker explains itself");
    ok(
      findClass(box, "auto-pick-item")[0].textContent === "Another (I'll type it in myself)",
      "the empty model list still offers typing it in"
    );
    findClass(box, "auto-pick-close")[0].click();

    // The portal loads the model list (same select element).
    model.options = [
      { text: "-", value: "-" },
      { text: "Duster", value: "11" },
      { text: "Logan", value: "12" },
    ];
    shadow.__insuranceSync();
    picks = findClass(fields, "auto-pick");
    eq(
      picks[1].children[0].textContent,
      "Another (I'll type it in myself)",
      "once options load the model still defaults to typing it in"
    );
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

  await check("a control-less portal page (the menu after the login) keeps the preparing spinner", () => {
    // After the automatic login the portal lands on its home page, and the visit
    // opens the border form from there: that page has no fields. The wizard keeps
    // its preparing veil and spinner up (never an empty form or a "no fields"
    // message), so the customer only sees the transition, then the client step.
    const page = fakePage();
    page.makeButton("Напред");
    runOverlay(
      page,
      overlayPayload(
        {
          mode: "walkin",
          source: "scan",
          scanFile: "f.jpg",
          autonomous: true,
          visitId: "vMenu",
          autoLang: "en",
          autoCountry: "TR",
          fields: {},
          suspicious: [],
          translations: {},
          conflicts: {},
        },
        { ready: true, fill: false, issued: false }
      )
    );
    const shadow = page.overlayShadow();
    const shell = shadow.getElementById("autoShell");
    ok(shell.classList.contains("auto-waiting"), "the preparing veil is up on a page with no fields");
    const busy = shadow.getElementById("autoBusy");
    ok(busy, "the spinner is drawn");
    eq(
      findClass(busy, "auto-busy-text")[0].textContent,
      "Preparing…",
      "the spinner says what the cover says"
    );
    eq(shadow.getElementById("autoNav").style.display, "none", "no step buttons on a page with no fields");
  });

  await check("the veil on a control-less page comes off by itself, so that page's save step is reachable", async () => {
    // The portal's own confirm step (BorderStatusStep.isc) carries no fields at
    // all: its only control is the "Запиши" submit that posts the policy to
    // BorderStatusStep-Save.isc. A submit is not a field, so the page counts as
    // control-less and gets the preparing veil - but the portal draws nothing
    // more on it and the fill pass has nothing to type, so nothing would ever
    // refresh the wizard again: the veil stayed up for ever, the kiosk sat on
    // "Подготовка…" and the customer could never finish the policy.
    ok(
      FIELDS.includes("var AUTO_NO_CONTROLS_MS = 4000") &&
        FIELDS.includes("waiting = Date.now() - state.noControlsSince < AUTO_NO_CONTROLS_MS"),
      "the control-less veil is a timed window, not an open-ended wait"
    );
    ok(
      FIELDS.includes("autoWaitTimer = setTimeout(function () {"),
      "the wizard re-checks itself when that window ends"
    );
    const page = fakePage();
    const save = page.makeInput({ type: "submit", id: "saveButton" });
    save.setAttribute("value", "Запиши");
    runOverlay(
      page,
      overlayPayload(
        {
          mode: "walkin",
          source: "scan",
          scanFile: "f.jpg",
          autonomous: true,
          visitId: "vConfirm",
          autoLang: "bg",
          autoCountry: "TR",
          fields: {},
          suspicious: [],
          translations: {},
          conflicts: {},
        },
        { ready: true, fill: false, issued: false }
      )
    );
    const shadow = page.overlayShadow();
    const shell = shadow.getElementById("autoShell");
    ok(shell.classList.contains("auto-waiting"), "the preparing veil is up while the page is read");
    eq(shadow.getElementById("autoNav").style.display, "none", "no step buttons while it is up");
    await new Promise((resolve) => setTimeout(resolve, 4300));
    ok(!shell.classList.contains("auto-waiting"), "the veil comes off when the window ends");
    const issue = shadow.getElementById("autoIssue");
    eq(issue.style.display, "flex", "the portal's own save control is offered as Next step");
    issue.click();
    eq(save.clicked, true, "the portal's \"Запиши\" control was clicked");
  });

  await check("a kiosk page not ready yet keeps the loading veil, then shows the filled form", () => {
    // Every portal page is injected twice: at dom-ready (not ready, nothing
    // typed) and again when it finished loading (ready, values typed in).
    // While the page is not ready the wizard keeps its dark loading veil and
    // spinner up, so the customer never sees the empty cards flash before the
    // values arrive.
    const page = fakePage();
    const plate = page.makeInput({
      name: "vehicle.dkn",
      placeholder: "Регистрационен номер (ДКН):",
    });
    const context = {
      mode: "walkin",
      source: "scan",
      scanFile: "f.jpg",
      autonomous: true,
      visitId: "vWait",
      autoLang: "en",
      autoCountry: "TR",
      fields: { CarNumber: "34ABC123" },
      suspicious: [],
      translations: {},
      conflicts: {},
    };
    runOverlay(page, overlayPayload(context, { ready: false, fill: false, issued: false }));
    let shadow = page.overlayShadow();
    let shell = shadow.getElementById("autoShell");
    ok(shell.classList.contains("auto-waiting"), "the loading veil is up while the page is not ready");
    const busy = shadow.getElementById("autoBusy");
    ok(busy, "the loading spinner is drawn");
    eq(findClass(busy, "auto-spinner").length, 1, "one spinner on the veil");
    eq(plate.value, "", "nothing is typed before the page is ready");

    runOverlay(page, overlayPayload(context, { ready: true, fill: true, issued: false }));
    shadow = page.overlayShadow();
    shell = shadow.getElementById("autoShell");
    ok(!shell.classList.contains("auto-waiting"), "the veil comes off once the page is ready");
    eq(plate.value, "34ABC123", "the value is typed into the portal");
    const cards = findClass(shadow.getElementById("autoFields"), "auto-card");
    eq(cards.length, 1, "one card on the step");
    const shown = page.findAll(shadow.getElementById("autoFields"), (n) => n.className === "auto-input")[0];
    ok(shown, "the wizard input is drawn");
    eq(shown.value, "34ABC123", "the card already holds the value on its first paint");
    ok(!cards[0].classList.contains("auto-awaiting"), "no loading sweep once the value is in");
  });

  await check("a freshly loaded form is not handed over before it has settled", async () => {
    // The fill pass, its retries and the wizard's own passes still run for a
    // second or two after the page finished loading: a customer who started
    // scrolling the instant the cards appeared felt the page stutter. The
    // preparing veil stays up a moment longer, then the form is handed over
    // already still.
    ok(
      FIELDS.includes("var AUTO_SETTLE_MS = 1800") &&
        FIELDS.includes("var AUTO_SETTLE_MAX_MS = 3200") &&
        FIELDS.includes('autoShell.classList.toggle("auto-settling", settling)'),
      "the settle veil has its own window (1.8 s, capped at 3.2 s for a fill that keeps retrying)"
    );
    ok(
      FIELDS.includes(".auto-shell.auto-settling::after") &&
        FIELDS.includes(".auto-shell.auto-settling .auto-busy{display:flex;}"),
      "the settle veil covers the screen with the same spinner as the preparing one"
    );
    ok(
      FIELDS.includes("if (autoShell.parentNode == null) return;"),
      "the timers of a shell a later injection replaced stop working on it"
    );
    const page = fakePage();
    page.makeInput({ name: "vehicle.dkn", placeholder: "Регистрационен номер (ДКН):" });
    runOverlay(
      page,
      overlayPayload(
        {
          mode: "walkin",
          source: "scan",
          scanFile: "f.jpg",
          autonomous: true,
          visitId: "vSettle",
          autoLang: "bg",
          autoCountry: "TR",
          fields: {},
        },
        { ready: true, fill: false, issued: false }
      )
    );
    const shadow = page.overlayShadow();
    const shell = shadow.getElementById("autoShell");
    ok(shell.classList.contains("auto-settling"), "the settle veil is up the moment the page is ready");
    ok(!shell.classList.contains("auto-waiting"), "the page itself is ready (not still loading)");
    eq(
      findClass(shadow.getElementById("autoBusy"), "auto-busy-text")[0].textContent,
      "Подготовка…",
      "it says the same words as the loading screen"
    );
    ok(findClass(shadow.getElementById("autoFields"), "auto-card").length === 1, "the form is drawn under it");
    await new Promise((resolve) => setTimeout(resolve, 2100));
    ok(!shell.classList.contains("auto-settling"), "the veil is gone once the form has settled");
  });

  await check("a side pass landing while the page is still building keeps the preparing screen", () => {
    // The app re-injects the wizard on its own too: the branch tariff arrives
    // right after the visit opens, an error is noted, the error list changes.
    // Such a pass can land between dom-ready and did-finish-load with ready:
    // true - the document's own readyState is what counts then. Before, that
    // pass lifted the preparing veil and drew the half-built form, and the
    // finished pass rebuilt it: the "Preparing..." screen flickered a couple
    // of times while a slow page loaded.
    const page = fakePage();
    const plate = page.makeInput({
      name: "vehicle.dkn",
      placeholder: "Регистрационен номер (ДКН):",
    });
    const context = {
      mode: "walkin",
      source: "scan",
      scanFile: "f.jpg",
      autonomous: true,
      visitId: "vSlow",
      autoLang: "bg",
      autoCountry: "TR",
      fields: { CarNumber: "34ABC123" },
      suspicious: [],
      translations: {},
      conflicts: {},
    };
    page.document.readyState = "interactive";
    runOverlay(page, overlayPayload(context, { ready: false, fill: false, issued: false }));
    let shadow = page.overlayShadow();
    let shell = shadow.getElementById("autoShell");
    ok(shell.classList.contains("auto-waiting"), "the preparing veil is up at dom-ready");

    // The tariff reaches the page while the document is still being built.
    runOverlay(page, overlayPayload(context, { ready: true, fill: false, issued: false }));
    shadow = page.overlayShadow();
    shell = shadow.getElementById("autoShell");
    ok(
      shell.classList.contains("auto-waiting"),
      "a ready pass on an unfinished document keeps the preparing veil"
    );
    const busy = shadow.getElementById("autoBusy");
    eq(
      findClass(busy, "auto-busy-text")[0].textContent,
      "Подготовка…",
      "the veil still says it is preparing"
    );
    eq(plate.value, "", "nothing is typed into a document that is still loading");

    // The finished page: only now does the veil come off and the value go in.
    page.document.readyState = "complete";
    runOverlay(page, overlayPayload(context, { ready: true, fill: true, issued: false }));
    shadow = page.overlayShadow();
    shell = shadow.getElementById("autoShell");
    ok(!shell.classList.contains("auto-waiting"), "the veil comes off on the finished document");
    eq(plate.value, "34ABC123", "the finished page is filled");
  });

  await check("a field whose value is still on its way pulses its border until the value is in", () => {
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
        {
          mode: "walkin",
          source: "scan",
          scanFile: "f.jpg",
          autonomous: true,
          visitId: "vSweep",
          autoLang: "en",
          autoCountry: "TR",
          fields: { Model: "Duster" },
          suspicious: [],
          translations: {},
          conflicts: {},
        },
        { ready: true, fill: true, issued: false }
      )
    );
    const shadow = page.overlayShadow();
    const fields = shadow.getElementById("autoFields");
    let cards = findClass(fields, "auto-card");
    eq(cards.length, 2, "make and model cards");
    ok(!cards[0].classList.contains("auto-awaiting"), "the make is not waiting");
    ok(cards[1].classList.contains("auto-awaiting"), "the model's border pulses while its list is loading");
    eq(cards[1].getAttribute("aria-busy"), "true", "the waiting card is announced as busy");

    // Tapping the field pauses the pulse; closing the list while the field is
    // still empty brings the pulse back.
    const pick = findClass(fields, "auto-pick")[1];
    pick.click();
    ok(cards[1].classList.contains("auto-await-paused"), "tapping the field pauses the pulse");
    const pickBox = findClass(shadow.getElementById("autoShell"), "auto-pick-box")[0];
    findClass(pickBox, "auto-pick-close")[0].click();
    ok(!cards[1].classList.contains("auto-await-paused"), "closing the list ends the pause");
    ok(cards[1].classList.contains("auto-awaiting"), "the still-empty field pulses again");

    // The portal loads the model list: the fill pass types the value and the
    // pulse stops.
    model.options = [
      { text: "-", value: "-" },
      { text: "Duster", value: "11" },
    ];
    shadow.__insuranceRunFill();
    eq(model.value, "11", "the model is chosen in the portal select");
    // A real <select> moves its selectedIndex with the typed value.
    model.selectedIndex = 1;
    shadow.__insuranceSync();
    cards = findClass(fields, "auto-card");
    ok(!cards[1].classList.contains("auto-awaiting"), "the pulse stops once the value is in");
  });

  await check("an empty required field pulses again after the customer leaves it empty", () => {
    const page = fakePage();
    const plate = page.makeInput({
      name: "vehicle.dkn",
      placeholder: "Регистрационен номер (ДКН):",
    });
    plate.required = true;
    // The portal's own validation: a Turkish plate shape.
    plate.checkValidity = () => /^\d{2}[A-Z]{1,3}\d{2,5}$/.test(String(plate.value || ""));
    runOverlay(
      page,
      overlayPayload(
        {
          mode: "walkin",
          source: "scan",
          scanFile: "f.jpg",
          autonomous: true,
          visitId: "vReq",
          autoLang: "en",
          autoCountry: "TR",
          fields: {},
          suspicious: [],
          translations: {},
          conflicts: {},
        },
        { ready: true, fill: false, issued: false }
      )
    );
    const shadow = page.overlayShadow();
    const fields = shadow.getElementById("autoFields");
    const card = findClass(fields, "auto-card")[0];
    ok(card.classList.contains("auto-awaiting"), "the empty required field pulses its border");
    const input = page.findAll(fields, (n) => n.className === "auto-input")[0];
    ok(input, "the wizard input is drawn");

    input.dispatchEvent({ type: "focus" });
    ok(card.classList.contains("auto-await-paused"), "clicking into the field pauses the pulse");
    input.value = "34ABC123";
    input.dispatchEvent({ type: "input" });
    ok(!card.classList.contains("auto-awaiting"), "a typed value stops the pulse");
    input.value = "";
    input.dispatchEvent({ type: "input" });
    input.dispatchEvent({ type: "blur" });
    ok(card.classList.contains("auto-awaiting"), "left empty: the pulse is back");
    ok(!card.classList.contains("auto-await-paused"), "the pause ended with the focus");

    // A value the portal's validation refuses: the pulse comes back too.
    input.value = "not-a-plate";
    input.dispatchEvent({ type: "input" });
    input.dispatchEvent({ type: "blur" });
    ok(card.classList.contains("auto-awaiting"), "an invalid value pulses again");

    input.value = "34ABC123";
    input.dispatchEvent({ type: "input" });
    input.dispatchEvent({ type: "blur" });
    ok(!card.classList.contains("auto-awaiting"), "a valid value keeps the pulse off");
    eq(plate.value, "34ABC123", "the typed value reached the portal");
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
    ok(!saved.classList.contains("auto-hidden"), "and its .auto-hidden class is off (it would beat the inline display)");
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
    ok(
      !shadow.getElementById("autoPrep").classList.contains("auto-hidden"),
      "and its .auto-hidden class is off (it would beat the inline display)"
    );
    eq(shadow.getElementById("autoNav").style.display, "none", "no nav buttons on the login page");
  });

  await check("the wizard's cancel asks first and then cancels the whole process", () => {
    const page = fakePage();
    page.makeInput({ name: "border.ClientFullName", placeholder: "Име на клиента" });
    const payload = overlayPayload(
      { mode: "walkin", source: "scan", scanFile: "f.jpg", autonomous: true, visitId: "vC", fields: {} },
      { ready: true, fill: false, issued: false }
    );
    runOverlay(page, payload);
    const shadow = page.overlayShadow();
    const cancel = shadow.getElementById("autoCancel");
    ok(cancel, "the wizard header has the cancel button");
    const confirm = shadow.getElementById("autoConfirm");
    ok(confirm, "the confirmation card exists");
    ok(confirm.classList.contains("auto-hidden"), "it starts hidden");
    cancel.click();
    ok(!confirm.classList.contains("auto-hidden"), "the cancel button asks first");
    eq(page.bridgeCalls.cancels, [], "nothing is cancelled before the answer");
    shadow.getElementById("autoConfirmKeep").click();
    ok(confirm.classList.contains("auto-hidden"), "No closes the card");
    eq(page.bridgeCalls.cancels, [], "No keeps the visit");
    cancel.click();
    shadow.getElementById("autoConfirmYes").click();
    ok(confirm.classList.contains("auto-hidden"), "Yes closes the card");
    eq(page.bridgeCalls.cancels, ["kiosk"], "Yes cancels the whole process in main");
  });

  await check("the wizard's cancel button is gone once the policy is issued", () => {
    const page = fakePage();
    const payload = overlayPayload(
      { mode: "walkin", source: "scan", scanFile: "f.jpg", autonomous: true, visitId: "vC2", fields: {} },
      { ready: true, fill: false, issued: true }
    );
    runOverlay(page, payload);
    const shadow = page.overlayShadow();
    eq(shadow.getElementById("autoCancel").style.display, "none", "no cancelling a saved policy");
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
