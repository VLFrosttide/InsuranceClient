"use strict";

// Node test for the admin add-insurance form's HOLLOW insurance.
//
// A hollow insurance records that a blanc was used without anything else being
// known about the sale: it carries the blanc (and the broker, when the blanc is
// that broker's) and nothing else - no price, no duration, no vehicle, no
// numbers. The REAL price / kind block of
// renderer/AdminInsurance/AdminInsurance.js is cut out and run in a vm with fake
// fields, so the rules are checked against the shipping code:
//   - a hollow policy is neither tariff-priced nor hand-priced (nothing to save),
//   - it demands the blanc and nothing else (no car / policy number, no date),
//   - switching to it hides the fields it does not carry and shows its hint,
//   - switching back brings them all back,
//   - the form sends only the blanc / kind / branch / broker / date for it,
//   - the hint is translated in both languages.
//
// Run with:  node test/client/adminInsuranceHollow.test.cjs   (or: npm test)

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.join(__dirname, "..", "..");
const ADMIN_JS = path.join(
  ROOT,
  "renderer",
  "AdminInsurance",
  "AdminInsurance.js"
);
const ADMIN_HTML = path.join(
  ROOT,
  "renderer",
  "AdminInsurance",
  "AdminInsurance.html"
);
const COMMON_JS = path.join(ROOT, "renderer", "common.js");

const START_MARKER = "const NON_TURK_FEE = 5;";
const END_MARKER = "// Kinds of insurance (border / medical / civil / hollow)";

const src = fs.readFileSync(ADMIN_JS, "utf8");
const start = src.indexOf(START_MARKER);
const end = start < 0 ? -1 : src.indexOf(END_MARKER, start);
if (start < 0 || end < 0) {
  console.error("Could not locate the price block in AdminInsurance.js (moved?)");
  process.exit(1);
}
const block = src.slice(start, end);

// --- fakes -------------------------------------------------------------------
function fakeField(hidden = false) {
  const classes = new Set(hidden ? ["hidden"] : []);
  return {
    classList: {
      toggle(name, on) {
        if (on) classes.add(name);
        else classes.delete(name);
      },
      contains: (name) => classes.has(name),
    },
    isHidden() {
      return classes.has("hidden");
    },
  };
}

// The wrapper fields a hollow insurance hides (see HOLLOW_HIDDEN_FIELDS in the
// shipping file) plus the blanc field and the hint it shows instead.
const HOLLOW_FIELDS = [
  "CarNumberField",
  "PolicyNumberField",
  "DurationField",
  "AutoTypeField",
  "StartDateField",
  "CurrencyField",
  "CashField",
  "NonTurkField",
  "CardFeeField",
];

function setup() {
  const kinds = { value: "border" };
  const numbers = {
    CarNumberInput: { required: true },
    PolicyNumberInput: { required: true },
    BlancNumberInput: { required: true },
  };
  const fields = {};
  for (const id of HOLLOW_FIELDS) fields[id] = fakeField(false);
  fields.BlancNumberField = fakeField(false);
  fields.HollowNote = fakeField(true);

  const els = {
    KindInput: kinds,
    ManualPriceInput: { value: "" },
    TariffPriceField: fakeField(false),
    ManualPriceField: fakeField(true),
    TotalPriceDisplay: Object.assign(fakeField(false), { textContent: "" }),
    NonTurkInput: { checked: false },
    CardFeeInput: { checked: false, disabled: true },
    CashInput: { checked: true },
    AutoTypeInput: { value: "Automobile" },
    DurationInput: { value: "1 месец" },
    CurrencyInput: { value: "EUR" },
    BrokerSelect: { value: "" },
    ...fields,
  };

  const CTX = {
    console: { warn: () => {}, log: () => {}, error: () => {} },
    URLSearchParams,
    document: {
      getElementById: (id) => numbers[id] || fields[id] || null,
    },
    localStorage: { getItem: () => "Офис Харманли", setItem: () => {} },
    getPricingCache: () => null,
    defaultInsuranceKind: "border",
    // The real syncBrokerMode lives in the next block: it only shows / hides the
    // payment boxes, so the test just lets it run over the fake fields.
    syncBrokerMode: () => {},
    api: async () => ({}),
    t: (key, fallback) => (fallback !== undefined ? fallback : key),
    ...els,
  };
  vm.createContext(CTX);
  vm.runInContext(
    block +
      "\n;globalThis.__sync = () => syncKindPricing();" +
      "\nglobalThis.__manual = () => usesManualPrice();" +
      "\nglobalThis.__details = () => requiresPolicyDetails();" +
      "\nglobalThis.__blanc = () => requiresBlancNumber();" +
      "\nglobalThis.__hollow = () => isHollowKind();" +
      "\nglobalThis.__total = () => currentTotalPrice();" +
      "\nglobalThis.__hidden = () => HOLLOW_HIDDEN_FIELDS;",
    CTX,
    { filename: "AdminInsurance.js#hollow" }
  );
  return { CTX, els, kinds, numbers, fields };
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
  if (a !== b)
    throw new Error((msg || "values differ") + ` (got ${a}, want ${b})`);
}
function ok(cond, msg) {
  if (!cond) throw new Error(msg || "expected truthy");
}
const flat = (text) => String(text).replace(/\s+/g, " ");
const HTML = fs.readFileSync(ADMIN_HTML, "utf8");
const COMMON = fs.readFileSync(COMMON_JS, "utf8");

(async () => {
  console.log("Admin add-insurance form — hollow insurance");

  await check("a hollow policy is neither tariff-priced nor hand-priced", () => {
    const { CTX, kinds, els } = setup();
    kinds.value = "hollow";
    eq(CTX.__hollow(), true, "recognised");
    eq(CTX.__manual(), false, "not hand-priced");
    els.ManualPriceInput.value = "50";
    eq(CTX.__total(), null, "there is no price to save");
  });

  await check("it demands the blanc and nothing else", () => {
    const { CTX, kinds, numbers } = setup();
    kinds.value = "hollow";
    CTX.__sync();
    eq(CTX.__details(), false, "no border-form details");
    eq(CTX.__blanc(), true, "the blanc is required");
    eq(
      Object.fromEntries(
        Object.entries(numbers).map(([id, el]) => [id, el.required])
      ),
      {
        CarNumberInput: false,
        PolicyNumberInput: false,
        BlancNumberInput: true,
      },
      "only the blanc field is required"
    );
  });

  await check("switching to it hides every field it does not carry", () => {
    const { CTX, kinds, els, fields } = setup();
    kinds.value = "hollow";
    CTX.__sync();
    for (const id of CTX.__hidden()) {
      // The price areas live in their own globals; every other field is in the
      // document map.
      const field = fields[id] || els[id];
      ok(field, id + " is known");
      ok(field.isHidden(), id + " is hidden");
    }
    ok(!fields.BlancNumberField.isHidden(), "the blanc field stays");
    ok(els.TariffPriceField.isHidden(), "no tariff price");
    ok(els.ManualPriceField.isHidden(), "no hand-typed price");
    ok(!fields.HollowNote.isHidden(), "the hint is shown");
  });

  await check("switching back to border brings them all back", () => {
    const { CTX, kinds, els, fields } = setup();
    kinds.value = "hollow";
    CTX.__sync();
    kinds.value = "border";
    CTX.__sync();
    for (const id of CTX.__hidden()) {
      // The price areas show one at a time (the tariff output for border, the
      // hand-typed one for medical / civil), so they are checked on their own.
      if (id === "TariffPriceField" || id === "ManualPriceField") continue;
      const field = fields[id] || els[id];
      ok(field, id + " is known");
      ok(!field.isHidden(), id + " is back");
    }
    ok(!els.TariffPriceField.isHidden(), "the tariff price is back");
    ok(els.ManualPriceField.isHidden(), "the hand-typed price is not");
    ok(fields.HollowNote.isHidden(), "the hint is hidden again");
    eq(CTX.__details(), true, "border asks for the details again");
  });

  await check("medical / civil take neither the details nor the blanc", () => {
    const { CTX, kinds } = setup();
    kinds.value = "medical";
    eq(CTX.__details(), false, "no details");
    eq(CTX.__blanc(), false, "the blanc may stay blank");
  });


  await check("the form sends only the blanc (and the broker) for it", () => {
    const js = flat(src);
    const hollowBranch = /const payload = hollow\s*\?\s*\{([\s\S]*?)\}\s*:/.exec(
      src
    );
    ok(hollowBranch, "the hollow payload branch is found");
    ok(
      hollowBranch[1].includes("BlancNumber: blancNumber,"),
      "the hollow payload starts with the blanc"
    );
    ok(
      hollowBranch[1].includes("Kind: selectedKindValue,"),
      "the kind travels with it"
    );
    ok(
      hollowBranch[1].includes("BrokerId: brokerId || null,"),
      "the broker is the only optional extra"
    );
    for (const forbidden of ["Price:", "Duration:", "Otomobil:", "CarNumber:"]) {
      ok(
        !hollowBranch[1].includes(forbidden),
        "the hollow payload carries no " + forbidden.slice(0, -1)
      );
    }
    ok(
      js.includes("const totalPrice = hollow ? null : currentTotalPrice();"),
      "no price is demanded from a hollow policy"
    );
  });

  await check("the html gives the fields the ids the form hides", () => {
    for (const id of [
      "CarNumberField",
      "PolicyNumberField",
      "DurationField",
      "AutoTypeField",
      "StartDateField",
      "CurrencyField",
      "HollowNote",
    ]) {
      ok(HTML.includes(`id="${id}"`), id + " exists");
    }
    ok(
      /id="HollowNote"[\s\S]{0,200}?data-i18n="add\.hollowHint"/.test(HTML),
      "the hint is translated"
    );
  });

  await check("the hint is translated in both languages", () => {
    ok(/"add\.hollowHint":/.test(COMMON), "the key exists");
    ok(
      /"add\.hollowHint":\s*"A hollow insurance records only the used blanc/.test(
        COMMON
      ),
      "English text"
    );
    ok(
      /"add\.hollowHint":\s*"Празната застраховка записва само използваната бланка/.test(
        COMMON
      ),
      "Bulgarian text"
    );
  });

  if (failed) {
    console.log(`\n${passed} passed, ${failed} failed`);
    process.exit(1);
  }
  console.log(`\n${passed} passed, 0 failed`);
})();


