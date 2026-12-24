"use strict";

// Node test for the "edit an insurance" modal's price recalculation.
//
// Changing the duration, the vehicle type or the currency of a policy in the
// edit modal has to recalculate its price from the tariffs (broker tariffs for
// email policies, branch walk-in tariffs for walk-ins) plus the policy's stored
// non-Turk fee (+5 EUR / +200 TRY) - and a lira policy is priced from the
// branch's Turkish-lira grid, so a currency switch never leaves the euro
// amount on the row. The +2 card fee is visual-only and never added.
//
// Like insuranceEditorRefresh.test.cjs this cuts the REAL code out of
// renderer/WorkPage/WorkPage.js - from the edit-price helpers down to the end
// of openInsuranceEditor - and runs it in a vm with buildForm / openModal /
// toast / t / api stubbed. buildForm is replaced with a tiny fake form whose
// controls are found through querySelector('[data-key="..."]'), the same way
// the production buildForm tags them.
//
// Run with:  node test/client/insuranceEditPriceRecalc.test.cjs   (or: npm test)

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.join(__dirname, "..", "..");
const WORKPAGE_JS = path.join(ROOT, "renderer", "WorkPage", "WorkPage.js");

const HELPERS_MARKER = "const EDIT_DURATION_OPTIONS = ";
const START_MARKER = "function openInsuranceEditor(insurance, onDone) {";

const src = fs.readFileSync(WORKPAGE_JS, "utf8");
const helpersStart = src.indexOf(HELPERS_MARKER);
const start = src.indexOf(START_MARKER);
if (helpersStart < 0 || start < 0 || helpersStart > start) {
  console.error("Could not locate the edit-price code in WorkPage.js (moved?)");
  process.exit(1);
}
const tail = src.slice(start);
const closing = /\r?\n\}\r?\n/.exec(tail);
if (!closing) {
  console.error("Could not find the end of openInsuranceEditor");
  process.exit(1);
}
const block =
  src.slice(helpersStart, start) +
  tail.slice(0, closing.index + closing[0].length);

// --- fakes -------------------------------------------------------------------
let apiCalls = [];
let toasts = [];
let lastForm = null;
let lastSpec = null;
// url -> response (object) or Error to throw.
let apiRoutes = {};

function fakeControl(spec) {
  const listeners = {};
  return {
    spec,
    value:
      spec.value === undefined || spec.value === null ? "" : String(spec.value),
    // Checkboxes carry their state in `checked`, like the real buildForm.
    checked: spec.type === "checkbox" ? !!spec.value : undefined,
    disabled: false,
    addEventListener(type, fn) {
      (listeners[type] = listeners[type] || []).push(fn);
    },
    async fire(type) {
      for (const fn of listeners[type] || []) await fn();
    },
  };
}

const CTX = {
  console,
  // The production code reads the viewer's role to hide the price field from
  // workers; these tests exercise the admin (role "1") editing path.
  userRole: "1",
  t: (key, fallback) => (fallback !== undefined ? fallback : key),
  // The kind labels fall back to the server's language-specific label.
  getLang: () => "bg",
  buildForm: (spec) => {
    lastSpec = spec;
    const controls = {};
    for (const s of spec) controls[s.key] = fakeControl(s);
    lastForm = {
      controls,
      querySelector(sel) {
        const m = /^\[data-key="([^"]+)"\]$/.exec(sel);
        return m ? controls[m[1]] || null : null;
      },
    };
    return lastForm;
  },
  openModal: () => {},
  closeModal: () => {},
  toast: (message, kind) => toasts.push(`${kind}: ${message}`),
  api: async (url) => {
    apiCalls.push(url);
    const r = apiRoutes[url];
    if (r instanceof Error) throw r;
    if (r === undefined) throw new Error(`unexpected request ${url}`);
    return r;
  },
};
vm.createContext(CTX);
vm.runInContext(block, CTX, { filename: "WorkPage.js#editPriceRecalc" });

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
  if (a !== b)
    throw new Error((msg || "values differ") + ` (got ${a}, want ${b})`);
}

const BRANCH = "Офис Харманли";
const BRANCH_URL = `/tariffs/branch/${encodeURIComponent(BRANCH)}`;
const BRANCH_PRICING = {
  Auto: { 15: 25, 30: 45, 90: 110 },
  Motor: { 15: 15, 30: 25, 90: 60 },
  Bus: { 30: 70 },
  Trailer: { 30: 20 },
};
// The Turkish-lira walk-in grid of the branch (Auto only, at the border
// crossings); every other type has no lira tariff.
const BRANCH_TRY_PRICING = { Auto: { 15: 1650, 30: 2000, 90: 2300 } };
const BROKER_PRICING = { Auto: { 15: 20, 30: 40, 90: 100 }, Bus: { 30: 65 } };

const walkIn = (extra) => ({
  BlancNumber: "1234567",
  PolicyNumber: "P-001",
  Price: "45.00",
  CurrencyType: "EUR",
  Duration: 30,
  Branch: BRANCH,
  Otomobil: "Automobile",
  StartDate: "2026-10-01",
  PaymentType: "Cash",
  BrokerId: null,
  NonTurk: 0,
  CardFee: 0,
  Annulled: 0,
  ...extra,
});

function open(row) {
  apiCalls = [];
  toasts = [];
  apiRoutes = {
    [BRANCH_URL]: {
      branch: BRANCH,
      pricing: BRANCH_PRICING,
      tryPricing: BRANCH_TRY_PRICING,
    },
  };
  CTX.openInsuranceEditor(row);
  const c = lastForm.controls;
  return {
    c,
    async set(key, value) {
      c[key].value = String(value);
      await c[key].fire("change");
    },
  };
}

(async () => {
  console.log("openInsuranceEditor — price recalculation");

  await check("duration and vehicle type are dropdowns with the stored values", async () => {
    open(walkIn());
    const d = lastSpec.find((s) => s.key === "Duration");
    const v = lastSpec.find((s) => s.key === "Otomobil");
    eq(d.type, "select", "duration type");
    eq(d.options.map((o) => o.value), [15, 30, 90], "duration options");
    eq(d.value, 30, "duration value");
    eq(v.type, "select", "vehicle type");
    eq(v.options.map((o) => o.value), ["Automobile", "Motor", "Bus", "Trailer"]);
    eq(v.value, "Automobile", "vehicle value");
  });

  await check("unknown stored values are kept as extra options", async () => {
    open(walkIn({ Duration: 365, Otomobil: "Лек автомобил" }));
    const d = lastSpec.find((s) => s.key === "Duration");
    const v = lastSpec.find((s) => s.key === "Otomobil");
    eq(d.options[d.options.length - 1].value, 365, "365 kept");
    eq(v.options[v.options.length - 1].value, "Лек автомобил", "legacy kept");
  });

  await check("the branch is a dropdown of the known branches", async () => {
    open(walkIn());
    const b = lastSpec.find((s) => s.key === "Branch");
    eq(b.type, "select", "branch type");
    eq(
      b.options.map((o) => o.value),
      ["ГКПП Капитан Андреево", "ГКПП Лесово", "Офис Харманли"],
      "branch options"
    );
    eq(b.value, "Офис Харманли", "stored branch selected");
  });

  await check("an unknown stored branch is kept as an extra option", async () => {
    open(walkIn({ Branch: "Старият клон" }));
    const b = lastSpec.find((s) => s.key === "Branch");
    eq(
      b.options[b.options.length - 1].value,
      "Старият клон",
      "legacy branch kept"
    );
  });

  await check("a policy without a branch starts on the blank option", async () => {
    open(walkIn({ Branch: "" }));
    const b = lastSpec.find((s) => s.key === "Branch");
    eq(b.options[0].value, "", "blank option first");
  });

  await check("opening the editor does not touch the price or fetch tariffs", async () => {
    const e = open(walkIn({ Price: "50.00" }));
    eq(e.c.Price.value, "50.00", "price untouched");
    eq(apiCalls, [], "no requests yet");
  });

  await check("the price field accepts decimal numbers (cents)", async () => {
    // A type="number" input without a step only accepts whole numbers; the
    // browser then refuses "45.50" on save. The spec must allow 0.01 steps.
    open(walkIn({ Price: "45.50" }));
    const price = lastSpec.find((s) => s.key === "Price");
    eq(price.type, "number", "a number field");
    eq(price.step, "0.01", "cents allowed");
    eq(price.min, "0", "never negative");
  });

  await check("changing the duration recalculates from branch tariffs", async () => {
    const e = open(walkIn());
    await e.set("Duration", 90);
    eq(e.c.Price.value, "110.00", "Auto / 90");
    eq(apiCalls, [BRANCH_URL], "branch tariffs");
  });

  await check("changing the vehicle type recalculates the price", async () => {
    const e = open(walkIn());
    await e.set("Otomobil", "Motor");
    eq(e.c.Price.value, "25.00", "Motor / 30");
    await e.set("Duration", 15);
    eq(e.c.Price.value, "15.00", "Motor / 15");
    eq(apiCalls.length, 1, "tariffs fetched once per modal");
  });

  await check("the non-Turk fee is added on top", async () => {
    const e = open(walkIn({ NonTurk: 1 }));
    await e.set("Duration", 15);
    eq(e.c.Price.value, "30.00", "25 + 5");
  });

  await check("the card fee is visual-only and never changes the price", async () => {
    const e = open(walkIn({ PaymentType: "Card", CardFee: 1 }));
    await e.set("Duration", 15);
    eq(e.c.Price.value, "25.00", "25 without the +2 card tax");
    e.c.CardFee.checked = false;
    await e.c.CardFee.fire("change");
    eq(e.c.Price.value, "25.00", "unticking the card fee changes nothing");
  });

  await check("email policies use the broker's tariffs", async () => {
    const e = open(walkIn({ BrokerId: 7, PaymentType: "Broker", CardFee: 1 }));
    apiRoutes["/tariffs/broker/7"] = { brokerId: 7, pricing: BROKER_PRICING };
    await e.set("Otomobil", "Bus");
    eq(e.c.Price.value, "65.00", "broker Bus / 30, no card fee");
    eq(apiCalls, ["/tariffs/broker/7"], "broker tariffs only");
  });

  await check("a broker without tariffs falls back to the branch tariffs", async () => {
    const e = open(walkIn({ BrokerId: 8, PaymentType: "Broker" }));
    apiRoutes["/tariffs/broker/8"] = { brokerId: 8, pricing: {} };
    await e.set("Duration", 90);
    eq(e.c.Price.value, "110.00", "branch Auto / 90");
  });

  await check("the edited branch decides which walk-in tariffs apply", async () => {
    const e = open(walkIn());
    const other = "Офис Лесово";
    const url = `/tariffs/branch/${encodeURIComponent(other)}`;
    apiRoutes[url] = { branch: other, pricing: { Auto: { 15: 30 } } };
    e.c.Branch.value = other;
    await e.set("Duration", 15);
    eq(e.c.Price.value, "30.00", "other branch's price");
  });

  await check("the non-Turk and card fee options are shown as checkboxes with their stored state", async () => {
    open(walkIn({ PaymentType: "Card", NonTurk: 1, CardFee: 1 }));
    const n = lastSpec.find((s) => s.key === "NonTurk");
    const c = lastSpec.find((s) => s.key === "CardFee");
    eq(n && n.type, "checkbox", "non-Turk checkbox");
    eq(n.value, true, "non-Turk ticked");
    eq(c && c.type, "checkbox", "card fee checkbox");
    eq(c.value, true, "card fee ticked");
  });

  await check("unticked options are shown unticked", async () => {
    open(walkIn());
    eq(lastSpec.find((s) => s.key === "NonTurk").value, false, "non-Turk");
    eq(lastSpec.find((s) => s.key === "CardFee").value, false, "card fee");
  });

  await check("email policies show neither the non-Turk nor the card fee option", async () => {
    open(walkIn({ BrokerId: 7, PaymentType: "Broker", NonTurk: 1 }));
    eq(lastSpec.some((s) => s.key === "NonTurk"), false, "no non-Turk");
    eq(lastSpec.some((s) => s.key === "CardFee"), false, "no card fee");
    eq(lastSpec.some((s) => s.key === "PaymentType"), false, "no payment type");
  });

  await check("an email policy's recalculated price never includes the non-Turk tax", async () => {
    const e = open(walkIn({ BrokerId: 7, PaymentType: "Broker", NonTurk: 1 }));
    apiRoutes["/tariffs/broker/7"] = { brokerId: 7, pricing: BROKER_PRICING };
    await e.set("Duration", 15);
    eq(e.c.Price.value, "20.00", "broker Auto / 15, no +5");
  });

  await check("ticking non-Turk adds 5 to the current price", async () => {
    const e = open(walkIn({ Price: "47.30" }));
    e.c.NonTurk.checked = true;
    await e.c.NonTurk.fire("change");
    eq(e.c.Price.value, "52.30", "hand-set price kept + 5");
    eq(apiCalls, [], "no tariffs needed");
  });

  await check("unticking non-Turk takes the 5 off again", async () => {
    const e = open(walkIn({ Price: "50.00", NonTurk: 1 }));
    e.c.NonTurk.checked = false;
    await e.c.NonTurk.fire("change");
    eq(e.c.Price.value, "45.00", "50 - 5");
  });

  await check("the non-Turk fee is 200 when the policy currency is TRY", async () => {
    const e = open(walkIn({ CurrencyType: "TRY", Price: "45.00" }));
    e.c.NonTurk.checked = true;
    await e.c.NonTurk.fire("change");
    eq(e.c.Price.value, "245.00", "45 + 200");
    e.c.NonTurk.checked = false;
    await e.c.NonTurk.fire("change");
    eq(e.c.Price.value, "45.00", "back to 45");
  });

  await check("switching the currency to lira re-prices from the lira tariff", async () => {
    // A 15-day Auto sold in lira is 1650 TRY, not the 25 EUR of the euro grid.
    const e = open(walkIn({ Price: "25.00", Duration: 15 }));
    await e.set("CurrencyType", "TRY");
    eq(e.c.Price.value, "1650.00", "lira Auto / 15");
    await e.set("Duration", 90);
    eq(e.c.Price.value, "2300.00", "lira Auto / 90");
    eq(apiCalls, [BRANCH_URL], "tariffs fetched once per modal");
  });

  await check("switching back to euro returns the euro price", async () => {
    const e = open(walkIn({ Duration: 30 }));
    await e.set("CurrencyType", "TRY");
    eq(e.c.Price.value, "2000.00", "lira Auto / 30");
    await e.set("CurrencyType", "EUR");
    eq(e.c.Price.value, "45.00", "euro Auto / 30");
  });

  await check("the lira non-Turk fee follows a currency switch", async () => {
    // 45 EUR + 5 = 50 EUR; in lira the same policy is 2000 + 200 TRY.
    const e = open(walkIn({ NonTurk: 1 }));
    eq(e.c.Price.value, "45.00", "the stored price before any change");
    await e.set("CurrencyType", "TRY");
    eq(e.c.Price.value, "2200.00", "lira tariff + 200");
    await e.set("CurrencyType", "EUR");
    eq(e.c.Price.value, "50.00", "euro tariff + 5 again");
  });

  await check("a lira tariff missing for the combination keeps the price and warns", async () => {
    // The lira grid has Auto only: a Motor policy has no lira price to use.
    const e = open(walkIn({ Otomobil: "Motor", Price: "25.00" }));
    await e.set("CurrencyType", "TRY");
    eq(e.c.Price.value, "25.00", "unchanged, never half-converted");
    eq(toasts, ["error: edit.priceUnavailable"], "warning toast");
  });

  await check("ticking the card fee does not change the price", async () => {
    const e = open(walkIn({ PaymentType: "Card", Price: "47.30" }));
    e.c.CardFee.checked = true;
    await e.c.CardFee.fire("change");
    eq(e.c.Price.value, "47.30", "price unchanged (visual only)");
    eq(apiCalls, [], "no tariffs needed");
  });

  await check("the card fee checkbox is locked while the policy is paid in cash", async () => {
    const e = open(walkIn({ PaymentType: "Cash", CardFee: 1, Price: "45.00" }));
    eq(e.c.CardFee.disabled, true, "disabled for cash");
    eq(e.c.CardFee.checked, false, "unticked for cash");
    eq(e.c.Price.value, "45.00", "price untouched");
  });

  await check("a toggled option is used by the tariff recalculation", async () => {
    const e = open(walkIn({ PaymentType: "Card" }));
    e.c.NonTurk.checked = true;
    await e.c.NonTurk.fire("change");
    eq(e.c.Price.value, "50.00", "45 + 5");
    await e.set("Duration", 15);
    eq(e.c.Price.value, "30.00", "25 + 5");
    // After a recalculation the fees are not applied twice.
    e.c.NonTurk.checked = false;
    await e.c.NonTurk.fire("change");
    eq(e.c.Price.value, "25.00", "25");
  });

  await check("an empty price is not turned into a bare fee", async () => {
    const e = open(walkIn({ Price: "" }));
    e.c.NonTurk.checked = true;
    await e.c.NonTurk.fire("change");
    eq(e.c.Price.value, "", "still empty");
  });

  await check("no tariff for the combination keeps the price and warns", async () => {
    const e = open(walkIn());
    await e.set("Otomobil", "Trailer");
    eq(e.c.Price.value, "20.00", "Trailer / 30 exists");
    await e.set("Duration", 90);
    eq(e.c.Price.value, "20.00", "Trailer / 90 missing: unchanged");
    eq(toasts, ["error: edit.priceUnavailable"], "warning toast");
  });

  await check("a failed tariff request keeps the price and reports it", async () => {
    const e = open(walkIn());
    apiRoutes[BRANCH_URL] = new Error("boom");
    await e.set("Duration", 90);
    eq(e.c.Price.value, "45.00", "unchanged");
    eq(toasts, ["error: edit.pricingLoadFailed"], "error toast");
  });

  await check("a worker sees the walk-in price read-only", async () => {
    CTX.userRole = "2";
    try {
      open(walkIn());
      const price = lastSpec.find((s) => s.key === "Price");
      eq(price && price.type, "number", "walk-in price is visible");
      eq(price && price.readonly, true, "but workers cannot type it");
    } finally {
      CTX.userRole = "1";
    }
  });

  await check("a worker does not see the broker price", async () => {
    CTX.userRole = "2";
    try {
      open(walkIn({ BrokerId: 7, PaymentType: "Broker" }));
      eq(lastSpec.some((s) => s.key === "Price"), false, "broker price hidden");
    } finally {
      CTX.userRole = "1";
    }
  });

  await check("a worker ticking non-Turk adds the fee to the walk-in price", async () => {
    CTX.userRole = "2";
    try {
      const e = open(walkIn());
      e.c.NonTurk.checked = true;
      await e.c.NonTurk.fire("change");
      eq(e.c.Price.value, "50.00", "45 + 5");
    } finally {
      CTX.userRole = "1";
    }
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
