"use strict";

// UI test for the hand-over AMOUNT fields (renderer/WorkPage/WorkPage.js).
//
// A <input type="number"> without a step defaults to whole numbers, so the
// browser refuses "12.50" as invalid and the form cannot be sent: a hand-over
// with cents was impossible to record or to correct. Every amount field that
// records or corrects a hand-over must therefore allow 0.01 steps, exactly like
// the price field (see test/client/insuranceEditPriceRecalc.test.cjs). The
// server already rounds money to two decimals (toDecimal in the hand-over and
// broker routes), so only the client's step was in the way.
//
// Run with:  node test/client/handoverAmountDecimals.test.cjs   (or: npm test)

const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..", "..");
const WORKPAGE_JS = path.join(ROOT, "renderer", "WorkPage", "WorkPage.js");
const source = fs.readFileSync(WORKPAGE_JS, "utf8");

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

// From a marker up to the next marker (exclusive).
function between(startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  ok(start !== -1, "could not find " + startMarker);
  const end = source.indexOf(endMarker, start + startMarker.length);
  ok(end !== -1, "could not find " + endMarker);
  return source.slice(start, end);
}

// One top-level function, from its first line to the first "}" at column 0.
function cutFunction(marker) {
  const start = source.indexOf(marker);
  ok(start !== -1, "could not find " + marker);
  const tail = source.slice(start);
  const closing = /\r?\n}\r?\n/.exec(tail);
  ok(closing, "could not find the end of " + marker);
  return tail.slice(0, closing.index + closing[0].length);
}

// The amount field's own spec object: the "{ ... }" that holds key: "amount".
// None of these specs nests braces, so a plain brace walk finds its end.
function amountSpec(block) {
  const at = block.indexOf('key: "amount"');
  ok(at !== -1, "the form has an amount field");
  const open = block.lastIndexOf("{", at);
  ok(open !== -1, "the amount field is an object literal");
  let depth = 0;
  for (let i = open; i < block.length; i++) {
    const ch = block[i];
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return block.slice(open, i + 1);
    }
  }
  throw new Error("the amount field is never closed");
}

console.log("Hand-over amount fields accept decimals");

check("the cash hand-over form allows cents", () => {
  const form = between(
    "function cashForm(kind, title) {",
    "function openTransactionEditor(tx) {"
  );
  const amount = amountSpec(form);
  ok(amount.includes('type: "number"'), "a number field");
  ok(amount.includes('step: "0.01"'), "cents are allowed, so 12.50 is valid");
});

check("a corrected hand-over allows cents", () => {
  const editor = between(
    "function openTransactionEditor(tx) {",
    "// Undo a hand-over"
  );
  const amount = amountSpec(editor);
  ok(amount.includes('type: "number"'), "a number field");
  ok(
    amount.includes('step: "0.01"'),
    "cents are allowed, so a stored decimal amount survives the correction"
  );
});

check("the broker hand-over form allows cents", () => {
  const block = cutFunction("function brokerAdjust(broker, kind) {");
  const amount = amountSpec(block);
  ok(amount.includes('type: "number"'), "a number field");
  ok(amount.includes('step: "0.01"'), "cents are allowed, so 12.50 is valid");
});

check("buildForm passes the step on to the input", () => {
  const form = cutFunction("function buildForm(spec, onSubmit, submitLabel) {");
  ok(
    form.includes("if (s.step !== undefined && s.step !== null) control.step = s.step;"),
    "the spec's step becomes the input's step"
  );
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
