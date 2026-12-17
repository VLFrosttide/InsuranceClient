"use strict";

// Node test for the dashboard's own page walk (the mouse side buttons and
// Alt+← / Alt+→): renderer/WorkPage/WorkPage.js + src/main.js +
// renderer/preload.js + renderer/common.js.
//
// The page walk block is cut out of the REAL WorkPage.js and run in a vm with
// tiny stubs, so the stack itself is exercised: the dashboard is the root, a
// broker history walks back to the tab that opened it and then to the
// dashboard, paging inside a history stays one step, forward retraces the steps
// and a new page drops the ones ahead. Each click closes an open window (the
// confirmation dialog over the modal, else the modal) before walking. The
// wiring (side-button events, the window's AppCommand bridge and the browser
// history never running backwards into the login page) is checked in the
// sources.
//
// Run with:  node test/client/pageWalkNavigation.test.cjs   (or: npm test)

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.join(__dirname, "..", "..");
const WORKPAGE_JS = path.join(ROOT, "renderer", "WorkPage", "WorkPage.js");
const MAIN_JS = path.join(ROOT, "src", "main.js");
const PRELOAD_JS = path.join(ROOT, "renderer", "preload.js");
const COMMON_JS = path.join(ROOT, "renderer", "common.js");
const src = fs.readFileSync(WORKPAGE_JS, "utf8");
const mainSrc = fs.readFileSync(MAIN_JS, "utf8");
const preloadSrc = fs.readFileSync(PRELOAD_JS, "utf8");
const commonSrc = fs.readFileSync(COMMON_JS, "utf8");

let passed = 0;
let failed = 0;
function check(name, fn) {
  try {
    fn();
    passed++;
    console.log("  PASS  " + name);
  } catch (err) {
    failed++;
    console.log("  FAIL  " + name + "  -> " + err.message);
  }
}
function eq(actual, expected, msg) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error((msg || "values differ") + ` (got ${a}, want ${e})`);
}
function ok(value, msg) {
  if (!value) throw new Error(msg || "expected a truthy value");
}

// --- the page walk block, run for real ---------------------------------------
const START_MARKER = "const pageWalk = { steps: [], index: -1 };";
const END_MARKER = "// Navigation setup";
const start = src.indexOf(START_MARKER);
const end = src.indexOf(END_MARKER, start);
if (start < 0 || end < 0) {
  console.error("Could not locate the page walk in WorkPage.js (moved?)");
  process.exit(1);
}
const walkSource = src.slice(start, end);

let nowMs = 1000;
let confirmOpen = false;
let modalOpen = false;
const calls = { closedModal: 0, confirm: 0, active: [], loaded: [], history: [] };

const ModalBackdrop = {
  classList: {
    contains: (name) => name === "hidden" && !modalOpen,
  },
};
function closeModal() {
  calls.closedModal += 1;
  modalOpen = false;
}
function closeOpenConfirmDialog() {
  if (!confirmOpen) return false;
  calls.confirm += 1;
  confirmOpen = false;
  return true;
}
function activateNav(load) {
  calls.active.push(load);
  return true;
}
function runLoader(load) {
  calls.loaded.push(load);
  const done = load();
  return done && typeof done.then === "function" ? done : Promise.resolve();
}
function brokerHistoryView(broker, page, date, includeDeleted) {
  calls.history.push({
    id: broker && broker.id,
    page,
    date,
    includeDeleted,
  });
  return Promise.resolve();
}
function toast() {}

// The broker history step lights the Brokers tab through activateNav(brokersView).
function brokersView() {}

const CTX = {
  console,
  Number,
  String,
  Boolean,
  Date: { now: () => nowMs },
  ModalBackdrop,
  closeModal,
  closeOpenConfirmDialog,
  activateNav,
  runLoader,
  brokerHistoryView,
  brokersView,
  toast,
};
vm.createContext(CTX);
vm.runInContext(
  walkSource +
    "\nthis.__exports = { pageWalk, resetPageWalk, pushPageStep, recordBrokerHistoryStep," +
    " walkPagesBack, walkPagesForward, handleHistoryWalk, historyButtonDirection," +
    " currentPageStep, samePageStep };",
  CTX,
  { filename: "WorkPage.js#pageWalk" }
);
const walk = CTX.__exports;

function dashboard() {
  return function emailCardsView() {};
}
function brokersTab() {
  return function brokersView() {};
}
function billsTab() {
  return function billsView() {};
}
function resetCalls() {
  calls.closedModal = 0;
  calls.confirm = 0;
  calls.active = [];
  calls.loaded = [];
  calls.history = [];
  confirmOpen = false;
  modalOpen = false;
}
function names(fns) {
  return fns.map((fn) => fn && fn.name);
}

console.log("Page walk - the stack");

const home = dashboard();
const brokers = brokersTab();
const bills = billsTab();

check("the dashboard is the root and back there goes nowhere", () => {
  resetCalls();
  walk.resetPageWalk({ kind: "tab", load: home });
  eq(walk.pageWalk.index, 0, "standing on the root");
  walk.walkPagesBack();
  eq(walk.pageWalk.index, 0, "still on the root");
  eq(names(calls.loaded), [], "nothing was re-rendered");
});

check("broker history backs to its tab and then to the dashboard", () => {
  resetCalls();
  walk.resetPageWalk({ kind: "tab", load: home });
  walk.pushPageStep({ kind: "tab", load: brokers });
  walk.recordBrokerHistoryStep({ id: 7, Name: "Alpha" }, 1, "", false);
  eq(walk.pageWalk.steps.length, 3, "dashboard -> Brokers -> history");
  eq(walk.pageWalk.index, 2, "on the history");

  walk.walkPagesBack();
  eq(walk.pageWalk.index, 1, "one step back");
  eq(names(calls.active), ["brokersView"], "the Brokers tab is lit");
  eq(names(calls.loaded), ["brokersView"], "the Brokers tab is rendered");

  walk.walkPagesBack();
  eq(walk.pageWalk.index, 0, "back at the dashboard");
  eq(
    names(calls.loaded),
    ["brokersView", "emailCardsView"],
    "the dashboard is rendered"
  );

  walk.walkPagesBack();
  eq(walk.pageWalk.index, 0, "never walks past the dashboard");
  eq(calls.loaded.length, 2, "no extra render at the root");
});

check("paging or picking a day inside a history stays one step", () => {
  resetCalls();
  walk.resetPageWalk({ kind: "tab", load: home });
  walk.pushPageStep({ kind: "tab", load: brokers });
  walk.recordBrokerHistoryStep({ id: 7, Name: "Alpha" }, 1, "", false);
  walk.recordBrokerHistoryStep({ id: 7, Name: "Alpha" }, 3, "2026-12-17", true);
  eq(walk.pageWalk.steps.length, 3, "still one history step");
  const step = walk.currentPageStep();
  eq(step.page, 3, "its page is remembered");
  eq(step.date, "2026-12-17", "its day is remembered");
  eq(step.includeDeleted, true, "its include-deleted flag is remembered");

  walk.walkPagesBack();
  eq(walk.pageWalk.index, 1, "back lands on the tab that opened it");
  eq(names(calls.loaded), ["brokersView"], "not on another page of the history");
});

check("forward retraces the steps; a new page drops the ones ahead", () => {
  resetCalls();
  walk.resetPageWalk({ kind: "tab", load: home });
  walk.pushPageStep({ kind: "tab", load: brokers });
  walk.recordBrokerHistoryStep({ id: 7, Name: "Alpha" }, 2, "2026-12-17", true);
  walk.walkPagesBack();
  eq(walk.pageWalk.index, 1, "went back to Brokers");
  walk.walkPagesForward();
  eq(walk.pageWalk.index, 2, "forward returns to the history");
  eq(
    calls.history,
    [{ id: 7, page: 2, date: "2026-12-17", includeDeleted: true }],
    "the history is reopened on the same page/day/filter"
  );

  walk.walkPagesBack();
  walk.pushPageStep({ kind: "tab", load: bills });
  eq(walk.pageWalk.steps.length, 3, "the forward step was dropped");
  eq(walk.pageWalk.index, 2, "standing on the new page");
  walk.walkPagesForward();
  eq(walk.pageWalk.index, 2, "nothing left forward");
});

check("rendering the same page again is not a step", () => {
  resetCalls();
  walk.resetPageWalk({ kind: "tab", load: home });
  walk.pushPageStep({ kind: "tab", load: brokers });
  walk.pushPageStep({ kind: "tab", load: brokers });
  eq(walk.pageWalk.steps.length, 2, "the tab was not stacked twice");
});

check("one physical press seen twice walks only once", () => {
  resetCalls();
  walk.resetPageWalk({ kind: "tab", load: home });
  walk.pushPageStep({ kind: "tab", load: brokers });
  walk.pushPageStep({ kind: "tab", load: bills });
  nowMs = 5000;
  walk.handleHistoryWalk("back");
  eq(walk.pageWalk.index, 1, "the mouseup walked back");
  walk.handleHistoryWalk("back");
  eq(walk.pageWalk.index, 1, "the AppCommand of the same press is ignored");
  nowMs = 5200;
  walk.handleHistoryWalk("back");
  eq(walk.pageWalk.index, 0, "a real second press walks again");
});

console.log("Page walk - closing what is open first");

check("an open modal closes before the page walks back", () => {
  resetCalls();
  walk.resetPageWalk({ kind: "tab", load: home });
  walk.pushPageStep({ kind: "tab", load: brokers });
  modalOpen = true;
  nowMs = 6000;
  walk.handleHistoryWalk("back");
  eq(calls.closedModal, 1, "the modal was closed");
  eq(walk.pageWalk.index, 1, "the page behind it did not move");
  nowMs = 6200;
  walk.handleHistoryWalk("back");
  eq(walk.pageWalk.index, 0, "the next click walks the page back");
});

check("a confirmation dialog over the modal closes first", () => {
  resetCalls();
  walk.resetPageWalk({ kind: "tab", load: home });
  walk.pushPageStep({ kind: "tab", load: brokers });
  modalOpen = true;
  confirmOpen = true;
  nowMs = 7000;
  walk.handleHistoryWalk("back");
  eq(calls.confirm, 1, "the question was dismissed");
  eq(calls.closedModal, 0, "the modal behind it stays open");
  eq(walk.pageWalk.index, 1, "the page did not move");
  nowMs = 7200;
  walk.handleHistoryWalk("back");
  eq(calls.closedModal, 1, "the next click closes the modal");
  eq(walk.pageWalk.index, 1, "still not moving the page");
});

check("the side buttons map to back and forward", () => {
  eq(walk.historyButtonDirection(3), "back", "X1 is back");
  eq(walk.historyButtonDirection(4), "forward", "X2 is forward");
  eq(walk.historyButtonDirection(0), "", "the left button is not a page button");
  eq(walk.historyButtonDirection(1), "", "the middle button is not a page button");
});

console.log("Page walk - wiring");

check("the dashboard starts the walk at its first tab", () => {
  ok(
    src.includes('resetPageWalk({ kind: "tab", load: defs[0].load })'),
    "init() resets the walk to defs[0] (the dashboard)"
  );
  ok(
    src.includes('pushPageStep({ kind: "tab", load: d.load })'),
    "a nav tab click is a step"
  );
  ok(
    src.includes('pushPageStep({ kind: "tab", load: currentCashView })'),
    "the reminder's Current cash shortcut is a step"
  );
  ok(
    src.includes("recordBrokerHistoryStep(broker, page, date, includeDeleted)"),
    "opening a broker history records its step"
  );
  ok(
    src.includes("if (pageWalk.index > 0) walkPagesBack();"),
    "the history page's Back button walks the same stack"
  );
});

check("mouse side buttons use the page's own walk, never the browser history", () => {
  ok(src.includes("ClaimHistoryNavigation(true)"), "the dashboard claims the buttons");
  ok(src.includes("OnNavigateHistory("), "the window's AppCommand reaches the page");
  ok(
    /window\.addEventListener\(\s*"mouseup"/.test(src),
    "mouseup in the page is handled"
  );
  ok(src.includes(".date-field-popup:not([hidden])"), "an open calendar is closed first");
  ok(
    /"mouseup"[\s\S]{0,400}event\.preventDefault\(\)/.test(src),
    "the release cancels Chromium's own history navigation"
  );
});

check("main stops its own history and forwards the direction", () => {
  ok(mainSrc.includes('win.on("app-command"'), "the window listens for AppCommands");
  ok(mainSrc.includes('command === "browser-backward"'), "back is mapped");
  ok(mainSrc.includes('command === "browser-forward"'), "forward is mapped");
  ok(
    mainSrc.includes('win.webContents.send("AppNavigateHistory", direction)'),
    "the direction reaches the page"
  );
  ok(mainSrc.includes('ipcMain.on("HistoryNavClaim"'), "the page can claim the buttons");
  ok(
    mainSrc.includes("HistoryNavClaimed = false;") &&
      mainSrc.includes("win.webContents.navigationHistory.clear();"),
    "a page change clears the browser history (the login page is never behind)"
  );
  ok(
    preloadSrc.includes("ClaimHistoryNavigation:") &&
      preloadSrc.includes("OnNavigateHistory:") &&
      preloadSrc.includes('"AppNavigateHistory"'),
    "the preload bridge exposes the claim and the listener"
  );
});

check("the confirmation dialog can be dismissed like Escape", () => {
  ok(commonSrc.includes("function closeOpenConfirmDialog()"), "the helper exists");
  ok(
    commonSrc.includes("confirmDialogDismiss = dismiss;"),
    "the dialog keeps what Escape does to it"
  );
  ok(
    src.includes('typeof closeOpenConfirmDialog === "function"'),
    "the dashboard checks for it defensively"
  );
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
