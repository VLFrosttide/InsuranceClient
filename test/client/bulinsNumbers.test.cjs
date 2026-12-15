"use strict";

// Node test for which number the add-insurance form takes from the portal
// record (renderer/AddInsurance/AddInsurance.js, bulinsPrefillValues) and for
// the shape rules that keep the policy and the blank number out of each other's
// fields.
//
// What it pins down:
//
//   * the same value can never fill BOTH number fields. A walk-in whose portal
//     record named both numbers the same (the portal's labels say "Полица /
//     Бланка №") used to show that one number in both boxes, which the auto-save
//     then refused forever (policy 8 characters, blank 6);
//   * the shape decides which field keeps it: an 8-character value is the policy
//     number, a 6-digit one the blank;
//   * the grouped numbers the portal prints ("26 170 121") are still joined.
//
// Like the other renderer tests, this cuts the REAL block out of AddInsurance.js
// and runs it in a vm; the shape helpers are the REAL renderer/numberField.js.
//
// Run with:  node test/client/bulinsNumbers.test.cjs   (or: npm test)

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.join(__dirname, "..", "..");
const ADD_JS = path.join(ROOT, "renderer", "AddInsurance", "AddInsurance.js");
const BOARD_JS = path.join(ROOT, "renderer", "WorkPage", "WorkPage.js");
const MAIN_JS = path.join(ROOT, "src", "main.js");

const FORM = fs.readFileSync(ADD_JS, "utf8");
const BOARD = fs.readFileSync(BOARD_JS, "utf8");
const MAIN = fs.readFileSync(MAIN_JS, "utf8");

const START = "const BULINS_PREFILL_INPUTS = [";
const END = "// Every field the worker has typed in since this page loaded.";
const start = FORM.indexOf(START);
const end = FORM.indexOf(END, start);
if (start < 0 || end < 0) {
  console.error("Could not locate the Bulins number block in AddInsurance.js (moved?)");
  process.exit(1);
}
const valuesBlock = FORM.slice(start, end);

/** The body of one function, found by matching braces. */
function fnBody(source, name) {
  const at = source.indexOf(`function ${name}(`);
  if (at < 0) throw new Error(`function ${name} not found`);
  let depth = 0;
  for (let i = source.indexOf("{", at); i < source.length; i += 1) {
    if (source[i] === "{") depth += 1;
    else if (source[i] === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(at, i + 1);
    }
  }
  throw new Error(`function ${name} is not closed`);
}

const NUMBER_FIELD = fs.readFileSync(
  path.join(ROOT, "renderer", "numberField.js"),
  "utf8"
);

function runValues(record) {
  const logged = [];
  const CTX = {
    console,
    logNumbers: (message) => logged.push(String(message)),
  };
  vm.createContext(CTX);
  vm.runInContext(NUMBER_FIELD, CTX, { filename: "numberField.js" });
  vm.runInContext(valuesBlock + "\n" + fnBody(FORM, "bulinsPrefillValues"), CTX, {
    filename: "AddInsurance.js#bulinsPrefillValues",
  });
  const values = vm.runInContext(
    `bulinsPrefillValues(${JSON.stringify(record)})`,
    CTX
  );
  return { values, logged };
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
    console.log("  FAIL  " + name + "  -> " + ((err && err.message) || err));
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

check("a portal record that names both numbers the same fills only one field", () => {
  // The blank (6 digits) won both keys in the record; the policy field must stay
  // empty for the worker (or the PDFs), never take the blank's value.
  const { values, logged } = runValues({
    PolicyNumber: "175973",
    BlancNumber: "175973",
    CarNumber: "34CGR718",
  });
  eq(values.PolicyNumberInput, undefined, "the policy field stays empty");
  eq(values.BlancNumberInput, "175973", "the blank keeps the value");
  eq(values.CarNumberInput, "34CGR718", "the car number is unaffected");
  ok(
    logged.some((line) => line.includes("same number")),
    "the duplicate is written to the log"
  );
});

check("the same value twice that fits the policy keeps the policy", () => {
  const { values } = runValues({
    PolicyNumber: "26192158",
    BlancNumber: "26192158",
  });
  eq(values.PolicyNumberInput, "26192158", "the policy keeps the value");
  eq(values.BlancNumberInput, undefined, "the blank field stays empty");
});

check("two different numbers keep both fields", () => {
  const { values } = runValues({
    PolicyNumber: "26192158",
    BlancNumber: "175973",
  });
  eq(values, { PolicyNumberInput: "26192158", BlancNumberInput: "175973" }, "both");
});

check("numbers the portal grouped are joined", () => {
  const { values } = runValues({
    PolicyNumber: "26 192 158",
    BlancNumber: "175 973",
  });
  eq(values.PolicyNumberInput, "26192158", "policy");
  eq(values.BlancNumberInput, "175973", "blank");
});

check("a record with no numbers gives nothing", () => {
  eq(runValues({}).values, {}, "empty record");
  eq(runValues(null).values, {}, "null record");
});

check("a VIN under a number key is never prefilled", () => {
  // The portal's shared "Полица / Бланка №" label can put a VIN under a number
  // key in the record: it must never reach the form's box.
  const { values, logged } = runValues({
    PolicyNumber: "WVWZZZ1JZ3W386752",
    BlancNumber: "175973",
  });
  eq(values, { BlancNumberInput: "175973" }, "only the real blank number");
  ok(
    logged.some((line) => line.includes("does not fit")),
    "the rejected VIN is logged"
  );

  const both = runValues({ PolicyNumber: "WVWZZZ1JZ3W386752" });
  eq(both.values, {}, "a VIN alone fills nothing");

  const fitted = runValues({
    PolicyNumber: "26 192 158",
    BlancNumber: "175 973",
  });
  eq(fitted.values, { PolicyNumberInput: "26192158", BlancNumberInput: "175973" }, "real numbers still fit");
});

// --- wiring: the same rule is applied at every hand-off ---------------------

check("the form only writes a number that fits its field", () => {
  ok(FORM.includes("function numberValueFitsInput("), "the shape check exists");
  const apply = fnBody(FORM, "applyPdfFields");
  ok(apply.includes('autoFillNumberIfFits("PolicyNumberInput"'), "policy checked");
  ok(apply.includes('autoFillNumberIfFits("BlancNumberInput"'), "blank checked");
  const prefill = fnBody(FORM, "prefillNumbersFromFilename");
  ok(
    prefill.includes("policyNumberLooksRight(number)"),
    "an 8-character name value is the policy"
  );
  ok(
    prefill.includes("blankNumberLooksRight(number)"),
    "a 6-digit name value is the blank"
  );
  const result = fnBody(FORM, "applyBulinsResult");
  ok(
    result.includes("!numberValueFitsInput(id, value)"),
    "a portal value that does not fit never replaces a good one"
  );
  const restore = fnBody(FORM, "restoreFormDraftFields");
  ok(
    restore.includes("!numberValueFitsInput(id, value)"),
    "a draft number that does not fit is not restored"
  );
  ok(
    FORM.includes("function bulinsRejectedNumbers("),
    "a rejected number is collected for the worker"
  );
  ok(
    fnBody(FORM, "applyBulinsPrefill").includes("reportRejectedBulinsNumbers(record)"),
    "the prefill reports it instead of dropping it silently"
  );
  ok(
    fnBody(FORM, "applyBulinsResult").includes("reportRejectedBulinsNumbers(record)"),
    "the portal result reports it too"
  );
});

check("the PDF hand-off only keeps numbers that fit", () => {
  const send = fnBody(MAIN, "SendDesktopPdfFields");
  ok(send.includes("policyNumberLooksRight(value)"), "policy shape checked");
  ok(send.includes("blankNumberLooksRight(value)"), "blank shape checked");
  ok(send.includes("LogPrint("), "each file leaves a persisted line");
});

check("a new walk-in never inherits the previous walk-in's draft", () => {
  ok(
    BOARD.includes('const WALK_IN_DRAFT_KEY = "addInsuranceDraft:walkin";'),
    "the shared key is named"
  );
  ok(BOARD.includes("function clearWalkInDraft()"), "the draft is cleared");
  for (const name of [
    "startWalkInBulins",
    "startScannedWalkIn",
    "openScannedFormWithoutBulins",
  ]) {
    ok(fnBody(BOARD, name).includes("clearWalkInDraft()"), `${name} clears it`);
  }
  const addButton = BOARD.slice(BOARD.indexOf('addBtn.addEventListener("click"'));
  ok(addButton.includes("clearWalkInDraft();"), "the dashboard's add button clears it");
});

console.log(`\nbulinsNumbers: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
