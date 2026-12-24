"use strict";

// Node test for brokerPricingGrid - the rows and columns of the broker pricing
// sheet in the admin Brokers tab. The bug it guards: the sheet used to be built
// from the broker's SAVED prices only, so a new broker with no prices yet got
// an empty grid and "No data." instead of the list of insurance types to price.
//
// The helper lives in renderer/WorkPage/WorkPage.js, which touches the DOM the
// moment it is loaded, so this test cuts the block out of the REAL file - from
// the PRICING_VEHICLE_TYPES declaration up to brokerPricingEditor - and runs it
// in a vm. If the block is ever moved or renamed the markers stop matching and
// the test fails loudly instead of silently testing nothing.
//
// Run with:  node test/client/brokerPricingGrid.test.cjs   (or: npm test)

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.join(__dirname, "..", "..");
const WORKPAGE_JS = path.join(ROOT, "renderer", "WorkPage", "WorkPage.js");

const START_MARKER = 'const PRICING_VEHICLE_TYPES = ["Auto", "Motor", "Bus", "Trailer"];';
const END_MARKER = "\nasync function brokerPricingEditor(broker) {";

const src = fs.readFileSync(WORKPAGE_JS, "utf8");
const start = src.indexOf(START_MARKER);
const end = src.indexOf(END_MARKER);
if (start < 0 || end < 0 || end <= start) {
  console.error(
    "Could not locate brokerPricingGrid in WorkPage.js " + "(markers moved?)"
  );
  process.exit(1);
}

// --- shared context (no DOM needed: the helper is pure) ---------------------
const CTX = { console };
vm.createContext(CTX);
vm.runInContext(src.slice(start, end), CTX, {
  filename: "WorkPage.js#brokerPricingGrid",
});

const { brokerPricingGrid } = CTX;

// --- tiny assert helper ------------------------------------------------------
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
  const b = JSON.stringify(expected);
  if (a !== b)
    throw new Error((msg || "values differ") + ` (got ${a}, want ${b})`);
}

const STANDARD_TYPES = ["Auto", "Bus", "Motor", "Trailer"];
const STANDARD_DURATIONS = [15, 30, 90];

// --- a broker with no saved prices gets the whole sheet ----------------------
check("an empty price list still shows every insurance type and term", () => {
  const grid = brokerPricingGrid({});
  eq(grid.types, STANDARD_TYPES, "types");
  eq(grid.durations, STANDARD_DURATIONS, "durations");
});

check("a missing price list behaves like an empty one", () => {
  eq(brokerPricingGrid(undefined).types, STANDARD_TYPES);
  eq(brokerPricingGrid(null).types, STANDARD_TYPES);
  eq(brokerPricingGrid(undefined).durations, STANDARD_DURATIONS);
});

// --- saved prices keep their place, standard rows stay ------------------------
check("a partial price list keeps the standard rows and terms", () => {
  const grid = brokerPricingGrid({
    Auto: { 15: 21.5, 30: 26, 90: 33.5 },
    Motor: { 30: 25, 90: 56.5 },
  });
  eq(grid.types, STANDARD_TYPES, "types");
  eq(grid.durations, STANDARD_DURATIONS, "durations");
});

check("a full price list is unchanged", () => {
  const grid = brokerPricingGrid({
    Auto: { 15: 21.5, 30: 26, 90: 33.5 },
    Motor: { 30: 25, 90: 56.5 },
    Bus: { 30: 40, 90: 51.5 },
    Trailer: { 30: 89, 90: 100.5 },
  });
  eq(grid.types, STANDARD_TYPES, "types");
  eq(grid.durations, STANDARD_DURATIONS, "durations");
});

// --- unusual legacy rows are never hidden or dropped --------------------------
check("an extra type or duration already saved is still shown", () => {
  const grid = brokerPricingGrid({ Truck: { 7: 10, 30: 12 } });
  eq(grid.types, ["Auto", "Bus", "Motor", "Trailer", "Truck"], "types");
  eq(grid.durations, [7, 15, 30, 90], "durations");
});

check("non-numeric and non-positive duration keys are ignored", () => {
  const grid = brokerPricingGrid({ Auto: { abc: 5, 0: 3, "-5": 1, 45: 9 } });
  eq(grid.durations, [15, 30, 45, 90], "durations");
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
