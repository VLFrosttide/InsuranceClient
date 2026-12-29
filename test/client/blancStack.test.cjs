"use strict";

// Node test for the blanc stack: the pre-numbered blank policy forms (blancs)
// loaded in the printer. The Settings tab takes the starting and ending number
// of the stack; the walk-in form fills the next blanc in by itself and every
// saved walk-in policy moves the pointer one number forward.
//
// Covered:
//
//   * src/blancStack.js - the stack file and its rules (normalizing, loading,
//     saving, setting the range, using one blanc up, the next number, what is
//     left);
//   * src/main.js - the IPC surface (BlancStackGet / BlancStackSet /
//     BlancStackAdvance) and the file being loaded on app ready;
//   * renderer/preload.js - the bridge;
//   * renderer/common.js - the localStorage mirror (getBlancStack /
//     setBlancStack / nextBlancNumber) and both languages' strings;
//   * renderer/WorkPage/WorkPage.js - the Settings card (admins only, next to the
//     kiosk card), the range reaching main, and the mirror being synced on every
//     dashboard load;
//   * renderer/Autonomous/Autonomous.js - the kiosk marks its hand-off
//     (`autonomous: true`), which is what makes the form a kiosk visit;
//   * renderer/AddInsurance/AddInsurance.js - the next blanc going into an
//     empty blanc-number box of the kiosk's own visit only (never a worker's
//     walk-in, an email or a request form, never over a portal / PDF number),
//     and the stack moving on only after a finished save;
//   * docs/blanc-stack.md - the written-down rules.
//
// Run with:  node test/client/blancStack.test.cjs   (or: npm test)

const fs = require("fs");
const os = require("os");
const path = require("path");
const vm = require("vm");
const { pathToFileURL } = require("url");

const ROOT = path.join(__dirname, "..", "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const MAIN = read("src/main.js");
const PRELOAD = read("renderer/preload.js");
const COMMON = read("renderer/common.js");
const BOARD = read("renderer/WorkPage/WorkPage.js");
const KIOSK = read("renderer/Autonomous/Autonomous.js");
const FORM = read("renderer/AddInsurance/AddInsurance.js");
const CSS = read("renderer/WorkPage/WorkPage.css");
const DOC = read("docs/blanc-stack.md");

let passed = 0;
let failed = 0;
async function check(name, fn) {
  try {
    await fn();
    passed++;
    console.log("  PASS  " + name);
  } catch (err) {
    failed++;
    console.log("  FAIL  " + name + "  -> " + err.message);
  }
}
function eq(actual, expected, msg) {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error((msg || "values differ") + ` (got ${a}, want ${b})`);
}
function ok(value, msg) {
  if (!value) throw new Error(msg || "expected a truthy value");
}

// A top-level function's source: from its declaration to the closing brace the
// next declaration starts at column 0 with.
function fnBody(src, name) {
  const start = src.indexOf(`function ${name}(`);
  if (start < 0) throw new Error(`function ${name} not found`);
  const rest = src.slice(start);
  const end = rest.indexOf("\n}");
  if (end < 0) throw new Error(`end of ${name} not found`);
  return rest.slice(0, end + 2);
}

// The three common.js mirror functions, run against a fake localStorage.
function mirrorContext() {
  const store = new Map();
  const localStorage = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
  };
  const start = COMMON.indexOf("const BLANC_STACK_KEY");
  const end = COMMON.indexOf("function getPricingCache()");
  if (start < 0 || end <= start) throw new Error("the mirror helpers are in common.js");
  const ctx = vm.createContext({ localStorage });
  vm.runInContext(COMMON.slice(start, end), ctx);
  return { ctx, store, run: (code) => vm.runInContext(code, ctx) };
}

(async () => {
  const stackModule = await import(
    pathToFileURL(path.join(ROOT, "src", "blancStack.js")).href
  );

  // -------------------------------------------------------------------------
  // The stack file
  // -------------------------------------------------------------------------
  console.log("\nThe stack file (src/blancStack.js)");

  await check("the file is named blanc-stack.json in the profile folder", () => {
    eq(stackModule.BLANC_STACK_FILE, "blanc-stack.json");
    const file = stackModule.blancStackPath("C:\\profile");
    ok(file.endsWith("blanc-stack.json"), "the file name");
    ok(file.startsWith("C:\\profile"), "inside the profile folder");
  });

  await check("an empty, broken or reversed stack is simply 'no blancs loaded'", () => {
    eq(stackModule.normalizeBlancStack(null), { start: 0, end: 0, next: 0 });
    eq(stackModule.normalizeBlancStack({}), { start: 0, end: 0, next: 0 });
    eq(stackModule.normalizeBlancStack({ start: "x", end: "y" }), { start: 0, end: 0, next: 0 });
    eq(
      stackModule.normalizeBlancStack({ start: 200, end: 100, next: 200 }),
      { start: 0, end: 0, next: 0 },
      "an ending number lower than the starting one"
    );
    eq(stackModule.normalizeBlancStack({ start: 175900 }), { start: 0, end: 0, next: 0 });
  });

  await check("the pointer starts at the lowest number and never leaves the stack", () => {
    eq(
      stackModule.normalizeBlancStack({ start: 175900, end: 175999 }),
      { start: 175900, end: 175999, next: 175900 },
      "no next yet: the top sheet"
    );
    eq(
      stackModule.normalizeBlancStack({ start: 175900, end: 175999, next: 175950 }),
      { start: 175900, end: 175999, next: 175950 },
      "a pointer inside the stack is kept"
    );
    eq(
      stackModule.normalizeBlancStack({ start: 175900, end: 175999, next: 175800 }),
      { start: 175900, end: 175999, next: 175900 },
      "below the stack: back to the lowest"
    );
    eq(
      stackModule.normalizeBlancStack({ start: 175900, end: 175999, next: 176500 }),
      { start: 175900, end: 175999, next: 176000 },
      "past the stack: used up"
    );
    eq(
      stackModule.normalizeBlancStack({ start: "175900", end: "175999.9", next: "175901" }),
      { start: 175900, end: 175999, next: 175901 },
      "values from the inputs are whole numbers"
    );
  });

  await check("a missing or broken file is 'no blancs loaded'", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "insurance-blanc-stack-"));
    try {
      const file = stackModule.blancStackPath(dir);
      eq(stackModule.loadBlancStack(file), { start: 0, end: 0, next: 0 }, "missing");
      fs.writeFileSync(file, "{ not json", "utf8");
      eq(stackModule.loadBlancStack(file), { start: 0, end: 0, next: 0 }, "broken");
      eq(stackModule.loadBlancStack(""), { start: 0, end: 0, next: 0 }, "no path");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  await check("the stack is written and read back", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "insurance-blanc-stack-"));
    try {
      const file = stackModule.blancStackPath(dir);
      const saved = stackModule.saveBlancStack(file, { start: 175900, end: 175999 });
      eq(saved, { start: 175900, end: 175999, next: 175900 }, "the saved copy is normalized");
      eq(
        stackModule.loadBlancStack(file),
        { start: 175900, end: 175999, next: 175900 },
        "read back"
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  await check("loading a range starts at its lowest number; a new range starts over", () => {
    eq(
      stackModule.setBlancStackRange({ start: 0, end: 0, next: 0 }, 175900, 175999),
      { start: 175900, end: 175999, next: 175900 },
      "a fresh stack"
    );
    eq(
      stackModule.setBlancStackRange({ start: 175900, end: 175999, next: 175950 }, 176000, 176099),
      { start: 176000, end: 176099, next: 176000 },
      "a new ream"
    );
    eq(
      stackModule.setBlancStackRange({ start: 175900, end: 175999, next: 175950 }, 175900, 175999),
      { start: 175900, end: 175999, next: 175950 },
      "re-saving the card never hands out a used blanc"
    );
    eq(
      stackModule.setBlancStackRange({ start: 175900, end: 175999, next: 175950 }, 0, 0),
      { start: 0, end: 0, next: 0 },
      "clear"
    );
  });

  await check("a range that does not make sense is refused", () => {
    eq(stackModule.setBlancStackRange({ start: 0, end: 0, next: 0 }, 175999, 175900), null);
    eq(stackModule.setBlancStackRange({ start: 0, end: 0, next: 0 }, 175900, 0), null);
    eq(stackModule.setBlancStackRange({ start: 0, end: 0, next: 0 }, 0, 175999), null);
    eq(stackModule.setBlancStackRange({ start: 0, end: 0, next: 0 }, -5, 100), null);
  });

  await check("one saved policy uses one blanc, and the stack ends cleanly", () => {
    let stack = { start: 175900, end: 175902, next: 175900 };
    eq(stackModule.nextBlancNumber(stack), 175900, "lowest first");
    eq(stackModule.blancStackRemaining(stack), 3, "three sheets");

    stack = stackModule.advanceBlancStack(stack);
    eq(stack, { start: 175900, end: 175902, next: 175901 }, "moved on by one");
    eq(stackModule.nextBlancNumber(stack), 175901);
    eq(stackModule.blancStackRemaining(stack), 2);

    stack = stackModule.advanceBlancStack(stack);
    stack = stackModule.advanceBlancStack(stack);
    eq(stack, { start: 175900, end: 175902, next: 175903 }, "used up: ends at end + 1");
    eq(stackModule.nextBlancNumber(stack), 0, "nothing left to offer the form");
    eq(stackModule.blancStackRemaining(stack), 0);

    eq(
      stackModule.advanceBlancStack(stack),
      { start: 175900, end: 175902, next: 175903 },
      "a used-up stack stays where it is"
    );
    eq(
      stackModule.advanceBlancStack({ start: 0, end: 0, next: 0 }),
      { start: 0, end: 0, next: 0 },
      "no stack never advances"
    );
  });

  // -------------------------------------------------------------------------
  // main.js
  // -------------------------------------------------------------------------
  console.log("\nmain.js");

  await check("main owns the stack: the file, the snapshot and the pointer", () => {
    ok(MAIN.includes('from "./blancStack.js"'), "the helpers are imported");
    ok(MAIN.includes("loadBlancStack(BlancStackFile())"), "the stack file is loaded");
    ok(MAIN.includes("saveBlancStack(BlancStackFile(), blancStack)"), "and saved");
    ok(
      MAIN.includes(
        'const BlancStackFile = () => blancStackPath(app.getPath("userData"));'
      ),
      "the file lives in the profile folder"
    );
    ok(/app\.whenReady\(\)[\s\S]*SetupBlancStack\(\);/.test(MAIN), "the setup runs on app ready");
  });

  await check("main answers the stack and refuses another window's call", () => {
    ok(MAIN.includes('ipcMain.handle("BlancStackGet"'), "the getter is answered");
    const setAt = MAIN.indexOf('ipcMain.handle("BlancStackSet"');
    ok(setAt >= 0, "the range setter is answered");
    const setHandler = MAIN.slice(setAt, setAt + 1800);
    ok(setHandler.includes("event.sender !== win.webContents"), "only the app window sets it");
    ok(setHandler.includes("setBlancStackRange(blancStack, start, end)"), "the range is checked");
    ok(setHandler.includes("PersistBlancStack();"), "the range is written to the file");
    ok(setHandler.includes('BroadcastToWindows("BlancStackChanged"'), "every page is told");

    const advAt = MAIN.indexOf('ipcMain.handle("BlancStackAdvance"');
    ok(advAt >= 0, "the advance is answered");
    const advHandler = MAIN.slice(advAt, advAt + 1600);
    ok(advHandler.includes("event.sender !== win.webContents"), "only the app window advances it");
    ok(advHandler.includes("advanceBlancStack(blancStack)"), "one blanc is used up");
    ok(advHandler.includes('BroadcastToWindows("BlancStackChanged"'), "every page is told");
  });

  // -------------------------------------------------------------------------
  // preload / common
  // -------------------------------------------------------------------------
  console.log("\npreload.js and common.js");

  await check("the preload exposes the blanc-stack bridge", () => {
    for (const method of ["BlancStackGet", "BlancStackSet", "BlancStackAdvance", "OnBlancStack"]) {
      ok(PRELOAD.includes(`${method}:`), `${method} is exposed`);
    }
    ok(
      PRELOAD.includes('ipcRenderer.invoke("BlancStackGet")') &&
        PRELOAD.includes('ipcRenderer.invoke("BlancStackSet"') &&
        PRELOAD.includes('ipcRenderer.invoke("BlancStackAdvance")') &&
        PRELOAD.includes('ipcRenderer.on("BlancStackChanged", listener)'),
      "the channels match main"
    );
  });

  await check("common.js keeps the localStorage mirror the form reads", () => {
    ok(COMMON.includes('const BLANC_STACK_KEY = "blancStack";'), "the key");
    const { run, store } = mirrorContext();
    eq(run("getBlancStack()"), { start: 0, end: 0, next: 0 }, "nothing loaded");
    eq(run("nextBlancNumber()"), 0, "nothing to offer");

    run("setBlancStack({ start: 175900, end: 175999, next: 175900 })");
    ok(String(store.get("blancStack")).includes("175900"), "the stack is in localStorage");
    eq(run("nextBlancNumber()"), 175900, "the lowest number is offered");

    run("setBlancStack({ start: 175900, end: 175999, next: 176000 })");
    eq(run("nextBlancNumber()"), 0, "a used-up stack offers nothing");

    run("setBlancStack({ start: 0, end: 0, next: 0 })");
    eq(store.has("blancStack"), false, "clearing removes the key");

    store.set("blancStack", "{ broken");
    eq(run("getBlancStack()"), { start: 0, end: 0, next: 0 }, "a broken mirror is no blancs");
  });

  await check("the strings exist in both languages", () => {
    for (const key of [
      "settings.blancStack",
      "settings.blancStackHint",
      "settings.blancStart",
      "settings.blancEnd",
      "blancStack.none",
      "blancStack.next",
      "blancStack.finished",
      "blancStack.saved",
      "blancStack.cleared",
      "blancStack.invalid",
      "blancStack.unavailable",
    ]) {
      const hits = COMMON.split(`"${key}"`).length - 1;
      ok(hits >= 2, `${key} is in both dictionaries (${hits})`);
    }
  });

  // -------------------------------------------------------------------------
  // The Settings tab
  // -------------------------------------------------------------------------
  console.log("\nThe Settings tab (WorkPage.js)");

  await check("the card is shown to admins only, next to the kiosk card", () => {
    const view = fnBody(BOARD, "settingsView");
    ok(view.includes("blancStackSettingsCard()"), "the settings view draws the card");
    ok(
      view.includes('if (userRole === "1") cards.push(blancStackSettingsCard());'),
      "admins only: the kiosk only runs for an admin session"
    );
    ok(
      !view.includes("[card, passwordCard, blancStackSettingsCard()]"),
      "not for every account"
    );
  });

  await check("the card takes the starting and the ending number", () => {
    const card = fnBody(BOARD, "blancStackSettingsCard");
    ok(card.includes('t("settings.blancStack")'), "titled");
    ok(card.includes('input("number"'), "number inputs");
    ok(card.includes('t("settings.blancStart")'), "the starting number");
    ok(card.includes('t("settings.blancEnd")'), "the ending number");
    ok(card.includes("window.bridge.BlancStackSet(start, end)"), "the range reaches main");
    ok(card.includes("applyStack(0, 0)"), "the stack can be cleared");
    ok(card.includes("setBlancStack(result)"), "the mirror follows main's answer");
    ok(card.includes("result.ok === false"), "a refusal is shown, not swallowed");
    ok(card.includes('t("settings.blancStackHint")'), "the hint explains the stack");
    ok(card.includes("nextBlancNumber()"), "the card shows what the form will offer next");
    ok(
      card.includes("blancStack.none") && card.includes("blancStack.finished"),
      "and when there is none"
    );
  });

  await check("the card has its own styles", () => {
    ok(CSS.includes(".settings-blanc-row"), "the row");
    ok(CSS.includes(".settings-blanc-row .settings-input"), "the two number inputs");
    ok(CSS.includes(".settings-blanc-state"), "the next-blanc line");
  });

  await check("the mirror is synced on every dashboard load", () => {
    ok(/syncSkipPrinting\(\);\s+syncBlancStack\(\);/.test(BOARD), "on init");
    const sync = fnBody(BOARD, "syncBlancStack");
    ok(sync.includes("window.bridge.BlancStackGet()"), "main's answer is read");
    ok(sync.includes("setBlancStack(state)"), "and mirrored");
    ok(sync.includes("window.bridge.OnBlancStack("), "later changes are followed");
    ok(!sync.includes('userRole !== "1"'), "the stack is per computer, not per account");
  });

  // -------------------------------------------------------------------------
  // The kiosk's form
  // -------------------------------------------------------------------------
  console.log("\nThe kiosk's form (Autonomous.js and AddInsurance.js)");

  await check("the kiosk marks its hand-off as the kiosk's", () => {
    const handoff = fnBody(KIOSK, "handleBulinsClosed");
    ok(handoff.includes("autonomous: true"), "the prefill says it is the kiosk's");
    ok(
      handoff.indexOf("autonomous: true") < handoff.indexOf('localStorage.setItem("bulinsPrefill"'),
      "inside the prefill the form reads"
    );
    const mark = FORM.slice(
      FORM.indexOf("const KioskVisit = "),
      FORM.indexOf("const KioskVisit = ") + 120
    );
    ok(
      mark.includes("BulinsPrefill && BulinsPrefill.autonomous === true"),
      "the form reads the mark once"
    );
  });

  await check("the kiosk's portal wizard is filled with the next blanc before it opens", () => {
    const helper = fnBody(KIOSK, "nextPrinterBlanc");
    ok(helper.includes("nextBlancNumber()"), "the blanc comes from the same stack the Settings card writes");
    ok(
      helper.includes('typeof nextBlancNumber !== "function"') && helper.includes('return ""'),
      "a missing mirror or an empty / used-up stack simply leaves the wizard without a blanc"
    );
    const scan = KIOSK.slice(
      KIOSK.indexOf("async function handleScan"),
      KIOSK.indexOf("function handleBulinsClosed")
    );
    const readAt = scan.indexOf("const printerBlanc = nextPrinterBlanc();");
    const openAt = scan.indexOf("window.bridge.BulinsOpen({");
    ok(readAt > 0 && openAt > readAt, "the next blanc is read before the visit is opened");
    const open = scan.slice(openAt, scan.indexOf("} catch (err) {\n      started ="));
    ok(open.includes("...(scan.fields || {})"), "the scan values still travel with the visit");
    ok(
      open.includes("...(printerBlanc ? { BlancNumber: printerBlanc } : {})"),
      "the blanc is one of the visit's fields, so the wizard fills the portal's blanc box"
    );
    ok(
      open.indexOf("...(scan.fields || {})") <
        open.indexOf("...(printerBlanc ? { BlancNumber: printerBlanc } : {})"),
      "the printer's blanc wins over anything the certificate read"
    );
    ok(
      open.includes("scanFields: scan.fields || {}"),
      "the blanc is not reported as a value the certificate read"
    );
    ok(
      open.includes('overwriteFields: printerBlanc ? ["BlancNumber"] : []'),
      "the printer's blanc replaces a number the portal may have prefilled"
    );
  });

  await check("the next blanc goes into an empty box of the kiosk's visit only", () => {
    const prefill = fnBody(FORM, "prefillBlancFromStack");
    ok(prefill.includes("if (!KioskVisit) return false;"), "the kiosk's visit only");
    ok(!prefill.includes("isWalkInForm"), "a worker's walk-in never takes one");
    ok(
      prefill.includes('const input = document.getElementById("BlancNumberInput")'),
      "the blanc-number box"
    );
    ok(
      prefill.indexOf('if (String(input.value || "").trim()) return false;') > 0,
      "an existing number always stays"
    );
    ok(prefill.includes("nextBlancNumber()"), "the next blanc comes from the stack");
    ok(
      prefill.indexOf('autoFillNumber("BlancNumberInput", String(next))') >
        prefill.indexOf("nextBlancNumber()"),
      "written as the form's own value, so a portal / PDF number may still replace it"
    );
  });

  await check("the kiosk's form fills it once the numbers it was opened with are in", () => {
    const initAt = FORM.indexOf("restoreFormDraft();");
    ok(initAt > 0, "the init order is known");
    ok(FORM.indexOf("pruneFormDrafts();", initAt) > initAt, "the draft is pruned next");
    const prefillAt = FORM.indexOf("prefillBlancFromStack();", initAt);
    ok(prefillAt > initAt, "the stack is read right after the draft is restored");
    ok(
      prefillAt > FORM.indexOf("applyBulinsPrefill("),
      "after the portal / scan values: they always win"
    );
    ok(
      prefillAt > FORM.indexOf('document.getElementById("PolicyNumberInput")'),
      "after the number fields exist"
    );
    const clear = fnBody(FORM, "clearForm");
    ok(clear.includes("prefillBlancFromStack();"), "a cleared form offers the next blanc again");
  });

  await check("one saved kiosk policy moves the stack one number on", () => {
    const advance = fnBody(FORM, "markPrinterBlancUsed");
    ok(advance.includes("if (!KioskVisit) return;"), "the kiosk's visit only");
    ok(!advance.includes("isWalkInForm"), "a worker's policy never moves it");
    ok(advance.includes("window.bridge.BlancStackAdvance()"), "main is told");
    ok(advance.includes("setBlancStack(state)"), "the mirror follows main's answer");
    ok(!advance.includes("throw"), "a bridge failure never stops the save");

    const submit = FORM.slice(FORM.indexOf('InsuranceForm.addEventListener("submit"'));
    const callAt = submit.indexOf("await markPrinterBlancUsed();");
    ok(callAt > 0, "the save moves the stack on");
    const failedAt = submit.indexOf('if (outcome.status === "failed")');
    ok(failedAt >= 0 && failedAt < callAt, "never for a rejected save");
    const catchAt = submit.indexOf("} catch (error) {");
    ok(catchAt > callAt, "the rejected path (the catch) never reaches it");
    ok(
      callAt < submit.indexOf('window.bridge.LoadNewPage("renderer/WorkPage/WorkPage.html")'),
      "the stack moves on before the form leaves for the dashboard"
    );
  });

  // -------------------------------------------------------------------------
  // The written-down rules
  // -------------------------------------------------------------------------
  console.log("\nThe docs");

  await check("docs/blanc-stack.md tells the whole story", () => {
    ok(DOC.includes("Starting number") && DOC.includes("Ending number"), "the two inputs");
    ok(DOC.includes("blanc-stack.json"), "where the state lives");
    ok(DOC.includes("prefillBlancFromStack"), "the form's fill");
    ok(DOC.includes("markPrinterBlancUsed"), "the pointer moving on");
    ok(DOC.includes("Kiosk mode only"), "kiosk mode only");
    ok(DOC.includes("KioskVisit"), "and how the form knows it is the kiosk's visit");
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
})();


