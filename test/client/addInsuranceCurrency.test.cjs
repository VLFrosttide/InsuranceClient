"use strict";

// Node test for the currency dropdown on the add-insurance form
// (renderer/AddInsurance/AddInsurance.js, "The employee chooses the currency").
//
// The rule it pins down:
//
//   * the employee chooses the currency on a WALK-IN only - an email policy
//     or a broker request gets its currency from the broker (the request's
//     fields / the portal's record), so its select is locked while the value
//     is still filled and sent;
//   * on a walk-in Turkish lira is offered only for Auto policies at the
//     Lesovo / Kap Andreevo border crossings (everywhere else EUR only);
//   * a broker policy keeps the TRY it came with (the option stays offered),
//     and is never reset to EUR by the border rule.
//
// Like the other renderer tests, this cuts the REAL block out of
// AddInsurance.js and runs it in a vm with a fake `document` and storage.
//
// Run with:  node test/client/addInsuranceCurrency.test.cjs   (or: npm test)

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.join(__dirname, "..", "..");
const ADD_JS = path.join(ROOT, "renderer", "AddInsurance", "AddInsurance.js");

const START_MARKER = 'const CurrencyInput = document.getElementById("CurrencyInput");';
const END_MARKER = "\n// Initial calculation once pricing is loaded";

const src = fs.readFileSync(ADD_JS, "utf8");
const start = src.indexOf(START_MARKER);
const end = start < 0 ? -1 : src.indexOf(END_MARKER, start);
if (start < 0 || end < 0) {
  console.error("Could not locate the currency block in AddInsurance.js (moved?)");
  process.exit(1);
}
const block = src.slice(start, end);

// --- fakes -------------------------------------------------------------------

function fakeSelect(options, value) {
  const listeners = {};
  return {
    value,
    disabled: false,
    options: options.map((v) => ({ value: v, disabled: false })),
    addEventListener(type, fn) {
      (listeners[type] = listeners[type] || []).push(fn);
    },
    fire(type) {
      for (const fn of listeners[type] || []) fn();
    },
  };
}

const BRANCH_BORDER = "ГКПП Капитан Андреево";
const BRANCH_OFFICE = "Офис Харманли";

function setup({
  branch = BRANCH_BORDER,
  vehicle = "Automobile",
  value = "EUR",
  openedFromEmail = false,
  openedFromRequest = false,
} = {}) {
  const els = {
    AutoTypeInput: { value: vehicle },
    CurrencyInput: fakeSelect(["EUR", "TRY"], value),
  };
  const CTX = {
    console,
    document: { getElementById: (id) => els[id] || null },
    localStorage: { getItem: (k) => (k === "branch" ? branch : null) },
    AutoTypeInput: els.AutoTypeInput,
    OpenedFromEmail: openedFromEmail ? true : undefined,
    OpenedFromRequest: openedFromRequest ? true : undefined,
    autofillPrice: () => {},
  };
  vm.createContext(CTX);
  vm.runInContext(block, CTX, { filename: "AddInsurance.js#currency" });
  return {
    els,
    sync: () => CTX.syncCurrencyOptions(),
    tryOption: () => els.CurrencyInput.options.find((o) => o.value === "TRY"),
  };
}

// --- tiny assert helpers -----------------------------------------------------
let passed = 0;
let failed = 0;
function check(name, fn) {
  try {
    fn();
    passed++;
    console.log("  PASS  " + name);
  } catch (err) {
    failed++;
    console.log("  FAIL  " + name + "  -> " + ((err && err.message) || err));
  }
}
function eq(actual, expected, label) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${label || "value"}: expected ${e}, got ${a}`);
}

console.log("Add insurance — currency is chosen on a walk-in only");

check("a walk-in at a border crossing can choose TRY for an Auto", () => {
  const f = setup({ branch: BRANCH_BORDER, vehicle: "Automobile" });
  eq(f.els.CurrencyInput.disabled, false, "select is editable");
  eq(f.tryOption().disabled, false, "TRY is offered");
  f.els.CurrencyInput.value = "TRY";
  f.sync();
  eq(f.els.CurrencyInput.value, "TRY", "TRY stays selected");
});

check("a walk-in at the office gets EUR only", () => {
  const f = setup({ branch: BRANCH_OFFICE, vehicle: "Automobile" });
  eq(f.els.CurrencyInput.disabled, false, "select is editable");
  eq(f.tryOption().disabled, true, "TRY is disabled");
  f.els.CurrencyInput.value = "TRY";
  f.sync();
  eq(f.els.CurrencyInput.value, "EUR", "a TRY value is reset to EUR");
});

check("a walk-in with a non-Auto vehicle gets EUR only", () => {
  const f = setup({ branch: BRANCH_BORDER, vehicle: "Motor" });
  eq(f.els.CurrencyInput.disabled, false, "select is editable");
  eq(f.tryOption().disabled, true, "TRY is disabled");
});

check("an email policy's currency is locked", () => {
  const f = setup({ branch: BRANCH_BORDER, openedFromEmail: true });
  eq(f.els.CurrencyInput.disabled, true, "select is locked");
  eq(f.tryOption().disabled, false, "TRY option stays valid for the broker's currency");
});

check("a broker request's currency is locked", () => {
  const f = setup({ branch: BRANCH_BORDER, openedFromRequest: true });
  eq(f.els.CurrencyInput.disabled, true, "select is locked");
});

check("a broker policy keeps the TRY it came with, wherever the branch", () => {
  const request = setup({
    branch: BRANCH_OFFICE,
    value: "TRY",
    openedFromRequest: true,
  });
  eq(request.els.CurrencyInput.disabled, true, "request select is locked");
  eq(request.els.CurrencyInput.value, "TRY", "request TRY is not reset");
  const email = setup({
    branch: BRANCH_OFFICE,
    value: "TRY",
    openedFromEmail: true,
  });
  email.sync();
  eq(email.els.CurrencyInput.value, "TRY", "email TRY is not reset");
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exitCode = 1;
