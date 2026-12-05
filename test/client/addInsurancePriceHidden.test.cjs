"use strict";

// Node test for hiding the price from an employee on a form opened from a
// broker email or a broker request (renderer/AddInsurance/AddInsurance.js,
// "HidePrice" / "hidePriceFromEmployee").
//
// A policy that came in on an email card or a broker request is paid from the
// broker's balance and its price is the broker's own, so the employee must not
// be able to read it - the same rule the insurance lists already apply to a
// broker (email) price (canSeePrice in WorkPage.js). A walk-in keeps its price:
// the worker has to charge exactly that amount.
//
// Like the other renderer tests, this cuts the REAL code out of AddInsurance.js
// (the "Auto-fill price" block, from NON_TURK_FEE down to the initial
// loadPolicyPricing() call) and runs it in a vm with a fake `document`, `api`,
// `localStorage` and pricing cache.
//
// Run with:  node test/client/addInsurancePriceHidden.test.cjs   (or: npm test)

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.join(__dirname, "..", "..");
const ADD_JS = path.join(ROOT, "renderer", "AddInsurance", "AddInsurance.js");
const ADD_HTML = path.join(ROOT, "renderer", "AddInsurance", "AddInsurance.html");

const START_MARKER = "const NON_TURK_FEE = 5;";
const END_RE = /\nloadPolicyPricing\(\);\r?\n/;

const src = fs.readFileSync(ADD_JS, "utf8");
const start = src.indexOf(START_MARKER);
const endMatch = start < 0 ? null : END_RE.exec(src.slice(start));
if (start < 0 || !endMatch) {
  console.error("Could not locate the price block in AddInsurance.js (moved?)");
  process.exit(1);
}
const block = src.slice(start, start + endMatch.index + endMatch[0].length);

// --- fakes -------------------------------------------------------------------

// A plain fake input/checkbox, as the price block uses them.
function fakeEl(props = {}) {
  const listeners = {};
  const classes = new Set();
  return {
    value: "",
    checked: false,
    disabled: false,
    textContent: "",
    ...props,
    classList: {
      toggle(name, on) {
        if (on) classes.add(name);
        else classes.delete(name);
      },
      contains: (name) => classes.has(name),
    },
    addEventListener(type, fn) {
      (listeners[type] = listeners[type] || []).push(fn);
    },
    async fire(type) {
      for (const fn of listeners[type] || []) await fn();
    },
  };
}

// Builds a fresh form + context and runs the block in it. `openedFromEmail` /
// `openedFromRequest` are the two flags AddInsurance.js sets before this block.
async function setup({
  openedFromEmail = false,
  openedFromRequest = false,
  pricing = { Auto: { 15: 25, 30: 45, 90: 110 } },
} = {}) {
  const field = {
    removed: false,
    remove() {
      this.removed = true;
    },
  };
  const display = {
    textContent: "…",
    removed: false,
    closest: (selector) => (selector === ".field" ? field : null),
    remove() {
      this.removed = true;
    },
    classList: fakeEl().classList,
  };
  const els = {
    NonTurkInput: fakeEl(),
    CardFeeInput: fakeEl({ disabled: true }),
    CashInput: fakeEl({ checked: true }),
    TotalPriceDisplay: display,
    AutoTypeInput: fakeEl({ value: "Automobile" }),
    DurationInput: fakeEl({ value: "1 месец" }),
    CurrencyInput: fakeEl({
      value: "EUR",
      options: [{ value: "EUR" }, { value: "TRY" }],
    }),
  };
  let release = null;
  const CTX = {
    console: { warn: () => {}, log: console.log, error: console.error },
    URLSearchParams,
    document: { getElementById: (id) => els[id] || null },
    localStorage: {
      getItem: (k) => (k === "branch" ? "Офис Харманли" : null),
    },
    PendingEmail: openedFromEmail ? { from: "broker@example.com" } : null,
    PendingRequest: openedFromRequest ? { id: 7, brokerId: 3 } : null,
    // Undefined for a walk-in, exactly like the page (the flags are only ever
    // set when the form was opened from a card).
    OpenedFromEmail: openedFromEmail ? true : undefined,
    OpenedFromRequest: openedFromRequest ? true : undefined,
    DurationInput: els.DurationInput,
    getPricingCache: () => null,
    api: () =>
      new Promise((resolve) => {
        release = () => resolve({ pricing, tryPricing: {} });
      }),
  };
  vm.createContext(CTX);
  vm.runInContext(
    block +
      "\n;globalThis.__total = () => currentTotalPrice();" +
      "\nglobalThis.__hide = () => HidePrice;",
    CTX,
    { filename: "AddInsurance.js#priceHidden" }
  );
  const loadingText = display.textContent;
  if (release) release();
  await new Promise((r) => setImmediate(r));
  return {
    els,
    field,
    display,
    loadingText,
    total: () => CTX.__total(),
    flag: () => CTX.__hide(),
  };
}


// --- tiny assert helpers -----------------------------------------------------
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
function ok(cond, msg) {
  if (!cond) throw new Error(msg || "expected truthy");
}

(async () => {
  console.log("Add insurance - the price is hidden on an email / request form");

  await check("the price is its own .field, so it can be taken away whole", async () => {
    const html = fs.readFileSync(ADD_HTML, "utf8");
    const at = html.indexOf('id="TotalPriceDisplay"');
    ok(at > 0, "TotalPriceDisplay exists");
    // The field wrapper starts above the output and closes after the `</output>`.
    const before = html.slice(0, at);
    const opens = before.lastIndexOf('<div class="field">');
    const closes = before.lastIndexOf("</div>");
    ok(opens > closes, "the price sits in a .field of its own");
  });

  await check("a form opened from an email never shows a price", async () => {
    const f = await setup({ openedFromEmail: true });
    eq(f.flag(), true, "the form knows the policy came in by email");
    eq(f.field.removed, true, "the price field is taken off the form");
    eq(f.loadingText, "…", "not even the loading dots are written");
    eq(f.display.textContent, "…", "the display is never filled");
  });

  await check("a form opened from a broker request never shows a price", async () => {
    const f = await setup({ openedFromRequest: true });
    eq(f.flag(), true, "the form knows the policy came in as a request");
    eq(f.field.removed, true, "the price field is taken off the form");
    eq(f.display.textContent, "…", "the display is never filled");
  });

  await check("the price is still calculated, so the save is unchanged", async () => {
    const byEmail = await setup({ openedFromEmail: true });
    eq(byEmail.total(), 45, "Auto / 30 is still priced for the email policy");
    const byRequest = await setup({ openedFromRequest: true });
    eq(byRequest.total(), 45, "Auto / 30 is still priced for the request");
  });

  await check("nothing re-fills the display when the tariffs arrive", async () => {
    const f = await setup({ openedFromEmail: true });
    eq(f.display.textContent, "…", "no price after the pricing loaded");
    eq(f.field.removed, true, "the field stays off the form");
  });

  await check("a walk-in keeps its price on the form", async () => {
    const f = await setup({});
    eq(f.flag(), false, "a walk-in is priced for the worker");
    eq(f.field.removed, false, "the price field stays");
    eq(f.loadingText, "…", "loading state");
    eq(f.display.textContent, "45.00", "the tariff price is shown");
    eq(f.total(), 45, "and it is what gets saved");
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
