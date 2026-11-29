"use strict";

// Tests for the second date on "Insurances by date": the tab can now scope a
// time period, while a single date keeps meaning exactly that day.
//
// The rule itself (`insuranceDateFilterParams`) is run for real; the wiring of
// the two pickers, the swapped-period refusal and the labels are checked on the
// files, and the matching server conditions are covered by
// test/server/insuranceSearchFilter.test.cjs.
//
// Run with:  node test/client/insuranceDateRange.test.cjs   (or: npm test)

const fs = require("fs");
const path = require("path");
const vm = require("vm");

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
function ok(value, msg) {
  if (!value) throw new Error(msg || "expected a truthy value");
}
function eq(actual, expected, msg) {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error((msg || "values differ") + ` (got ${a}, want ${b})`);
}

const ROOT = path.join(__dirname, "..", "..");
const WORKPAGE = fs.readFileSync(
  path.join(ROOT, "renderer", "WorkPage", "WorkPage.js"),
  "utf8"
);
const COMMON = fs.readFileSync(path.join(ROOT, "renderer", "common.js"), "utf8");
const flat = WORKPAGE.replace(/\s+/g, " ");

const enStart = COMMON.indexOf("  en: {");
const bgStart = COMMON.indexOf("  bg: {");
const dictEnd = COMMON.indexOf("\n};", bgStart);
const EN = COMMON.slice(enStart, bgStart);
const BG = COMMON.slice(bgStart, dictEnd);

console.log("Insurances by date - a second date");

// The rule, run for real out of the page (it only touches its arguments).
const helperSource = (() => {
  const start = WORKPAGE.indexOf("function insuranceDateFilterParams(");
  const end = WORKPAGE.indexOf("\nasync function adminInsurancesByDate");
  ok(start > 0 && end > start, "the helper is found");
  return WORKPAGE.slice(start, end);
})();
const ctx = { console };
vm.createContext(ctx);
vm.runInContext(helperSource, ctx, { filename: "WorkPage.js#dateRange" });
const paramsFor = (date, dateTo) =>
  JSON.parse(
    vm.runInContext(
      `JSON.stringify(insuranceDateFilterParams(${JSON.stringify(date)}, ${JSON.stringify(dateTo)}))`,
      ctx
    )
  );

check("two dates scope a period", () => {
  eq(
    paramsFor("2026-10-01", "2026-10-15"),
    [["dateFrom", "2026-10-01"], ["dateTo", "2026-10-15"]],
    "from and to"
  );
});

check("one date keeps the old single-day search", () => {
  eq(paramsFor("2026-10-01", ""), [["date", "2026-10-01"]], "just the day");
  eq(paramsFor("2026-10-01", null), [["date", "2026-10-01"]], "a missing end");
});

check("an end without a start means everything up to that day", () => {
  eq(paramsFor("", "2026-10-15"), [["dateTo", "2026-10-15"]], "up to");
});

check("no dates add no date filter", () => {
  eq(paramsFor("", ""), [], "nothing");
  eq(paramsFor(undefined, undefined), [], "nothing at all");
});

check("the tab has the second picker, next to the first", () => {
  ok(
    flat.includes('const dateToInput = input("date", initial("dateTo"))'),
    "the second date field"
  );
  ok(
    flat.includes('form.appendChild(field(t("dateTo"), dateToInput))'),
    "it is rendered in the filter row"
  );
  const dateAt = flat.indexOf('form.appendChild(field(t("date"), dateInput))');
  const toAt = flat.indexOf('form.appendChild(field(t("dateTo"), dateToInput))');
  ok(dateAt > 0 && toAt > dateAt, "right after the first one");
});

check("a swapped period is refused before the request", () => {
  ok(
    flat.includes("if (date && dateTo && dateTo < date) {"),
    "the order is checked"
  );
  ok(flat.includes('t("dateRangeOrder")'), "with its own message");
});

check("the second date is remembered and cleared with the rest", () => {
  ok(flat.includes("dateTo: dateToInput.value,"), "remembered for the next visit");
  ok(flat.includes("dateToInput.value = \"\";"), "cleared with the other filters");
  ok(
    flat.includes('dateToInput,') &&
      flat.includes('.forEach((inp) => inp.addEventListener("input", rememberSearch));'),
    "typing in it is remembered too"
  );
});

check("the whole period is searched, not a single day", () => {
  ok(
    flat.includes("for (const [key, value] of insuranceDateFilterParams(date, dateTo))"),
    "the date rule builds the query"
  );
  ok(
    flat.includes("!date && !dateTo &&"),
    "either date counts as a search criterion on its own"
  );
});

check("the exported file is named after the period", () => {
  ok(
    flat.includes("dateInput.value && dateToInput.value") &&
      flat.includes("${dateInput.value}_${dateToInput.value}"),
    "both days in the file stamp"
  );
});

check("every new label exists in both languages", () => {
  for (const key of ["dateTo", "dateRangeOrder"]) {
    ok(new RegExp(`\\n    ${key}:`).test(EN), `missing English ${key}`);
    ok(new RegExp(`\\n    ${key}:`).test(BG), `missing Bulgarian ${key}`);
  }
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exitCode = failed === 0 ? 0 : 1;
