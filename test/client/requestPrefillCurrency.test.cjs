"use strict";

// Node test for the pre-fill of a form opened from a broker request
// (renderer/AddInsurance/AddInsurance.js, "Pre-filling the form from a broker
// request").
//
// What it pins down:
//
//   * every request is priced in EURO unless the broker said otherwise - the
//     broker's form does not ask for a currency, so the office form must not
//     greet the employee with an empty, red "not provided" currency;
//   * a value the broker DID send is used as it is (currency included);
//   * the fields the broker left out are still marked, so the employee sees
//     what is left to type.
//
// Like the other renderer tests, this cuts the REAL block out of AddInsurance.js
// and runs it in a vm with a fake `document`.
//
// Run with:  node test/client/requestPrefillCurrency.test.cjs   (or: npm test)

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.join(__dirname, "..", "..");
const ADD_JS = path.join(ROOT, "renderer", "AddInsurance", "AddInsurance.js");

const START_MARKER = "const REQUEST_FIELD_INPUTS = [";
const END_RE = /\n\/\/ -+\r?\n\/\/ File drop area\r?\n/;

const src = fs.readFileSync(ADD_JS, "utf8");
const start = src.indexOf(START_MARKER);
const endMatch = start < 0 ? null : END_RE.exec(src.slice(start));
if (start < 0 || !endMatch) {
  console.error("Could not locate the request pre-fill block in AddInsurance.js (moved?)");
  process.exit(1);
}
const block = src.slice(start, start + endMatch.index + endMatch[0].length);

// --- fakes -------------------------------------------------------------------

// A fake field wrapper: what markMissingFromRequest toggles and fills.
function fakeField() {
  const classes = new Set();
  const children = [];
  return {
    classList: {
      toggle(name, on) {
        if (on) classes.add(name);
        else classes.delete(name);
      },
      contains: (name) => classes.has(name),
    },
    querySelector: () =>
      children.find((node) => node.class === "field-missing-hint") || null,
    appendChild(node) {
      children.push(node);
    },
    get hintCount() {
      return children.length;
    },
  };
}

function fakeInput({ tagName = "INPUT", value = "", options = null } = {}) {
  const listeners = {};
  const field = fakeField();
  return {
    tagName,
    value,
    options: options || undefined,
    closest: () => field,
    addEventListener(type, fn) {
      (listeners[type] = listeners[type] || []).push(fn);
    },
    // The real listeners only re-mark the field, so they can run right away.
    fire(type) {
      for (const fn of listeners[type] || []) fn();
    },
    field,
  };
}

// `el` as the page uses it for the small hint node.
function fakeEl(tag, text, attrs) {
  return {
    tag,
    text,
    class: attrs && attrs.class ? attrs.class : "",
    remove() {
      this.removed = true;
    },
  };
}


function buildContext({ fields, openedFromRequest = true }) {
  const els = {
    CarNumberInput: fakeInput(),
    PolicyNumberInput: fakeInput(),
    BlancNumberInput: fakeInput(),
    DurationInput: fakeInput({ tagName: "SELECT", options: [{ value: "1 месец" }] }),
    AutoTypeInput: fakeInput({ tagName: "SELECT", options: [{ value: "Automobile" }] }),
    StartDateInput: fakeInput(),
    CurrencyInput: fakeInput({
      tagName: "SELECT",
      value: "EUR",
      options: [{ value: "EUR" }, { value: "TRY" }],
    }),
  };
  let priced = 0;
  const CTX = {
    console,
    document: { getElementById: (id) => els[id] || null },
    el: fakeEl,
    t: (key) => key,
    OpenedFromRequest: openedFromRequest,
    PendingRequest: { id: 1, fields },
    autofillPrice: () => {
      priced++;
    },
  };
  vm.createContext(CTX);
  vm.runInContext(block + "\n;prefillFromRequest();", CTX, {
    filename: "AddInsurance.js#requestPrefill",
  });
  return { els, priced: () => priced };
}

let passed = 0;
let failed = 0;
function check(name, fn) {
  try {
    fn();
    passed++;
    console.log("  PASS  " + name);
  } catch (err) {
    failed++;
    console.log("  FAIL  " + name);
    console.log("        " + ((err && err.message) || err));
  }
}
function eq(actual, expected, label) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${label || "value"}: expected ${e}, got ${a}`);
}

// A request without a currency (every request the broker client sends today).
check("a request with no currency is priced in euro", () => {
  const { els } = buildContext({
    fields: {
      carNumber: "CB1234AB",
      blancNumber: 174505,
      duration: "1 месец",
      vehicleType: "Automobile",
      startDate: "2026-12-01",
    },
  });
  eq(els.CurrencyInput.value, "EUR");
});

check("the euro default is not marked as missing from the broker", () => {
  const { els } = buildContext({ fields: {} });
  eq(els.CurrencyInput.field.classList.contains("prefill-missing"), false);
  eq(els.CurrencyInput.field.hintCount, 0, "no hint under the currency");
});

check("a currency the request does carry is kept", () => {
  const { els } = buildContext({ fields: { currency: "TRY" } });
  eq(els.CurrencyInput.value, "TRY");
});

check("the fields the broker left out are still marked", () => {
  const { els } = buildContext({ fields: { carNumber: "CB1234AB" } });
  eq(els.PolicyNumberInput.field.classList.contains("prefill-missing"), true);
  eq(els.PolicyNumberInput.field.hintCount, 1, "a hint under the empty field");
  eq(els.CarNumberInput.field.classList.contains("prefill-missing"), false);
});

check("a value the broker sent clears its mark", () => {
  const { els } = buildContext({ fields: { policyNumber: "P-001" } });
  eq(els.PolicyNumberInput.value, "P-001");
  eq(els.PolicyNumberInput.field.classList.contains("prefill-missing"), false);
});

check("typing into a field removes its mark", () => {
  const { els } = buildContext({ fields: {} });
  const field = els.BlancNumberInput.field;
  eq(field.classList.contains("prefill-missing"), true);
  els.BlancNumberInput.fire("input");
  eq(field.classList.contains("prefill-missing"), false);
});

check("the price is recalculated once, after the pre-fill", () => {
  const { priced } = buildContext({
    fields: {
      carNumber: "CB1234AB",
      blancNumber: 174505,
      duration: "1 месец",
      vehicleType: "Automobile",
      startDate: "2026-12-01",
    },
  });
  eq(priced(), 1);
});

check("a form that was not opened from a request is left alone", () => {
  const { els, priced } = buildContext({
    openedFromRequest: false,
    fields: { currency: "TRY" },
  });
  eq(els.CurrencyInput.value, "EUR", "the page default is untouched");
  eq(priced(), 0);
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exitCode = 1;
