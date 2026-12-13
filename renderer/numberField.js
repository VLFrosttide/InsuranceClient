"use strict";

// Pure, DOM-free helpers for the number fields on the add-insurance form.
//
// Kept in a separate classic <script> (no DOM access) so the exact same code
// runs in the browser and in the Node test harness (test/client/numberField.test.cjs),
// following the same pattern as emailThread.js / emailAge.js.
//
// The numbers are read out of the policy PDFs (the Desktop watcher in main.js
// and pdfFields.js); nothing is read out of a broker's email any more.

// Extract the policy number from a policy PDF filename. The insurer names the
// PDF "BG_02_ FI<policy>.pdf": a "BG_02_ " prefix, then an "FI" marker, then
// the policy number, then the ".pdf" extension marks the end. The "FI" marker
// is stripped, and there is no fixed length, so everything between the marker
// and the ".pdf" is returned - as one complete value, with any whitespace the
// name happens to carry removed ("26 170 121" -> "26170121").
//
//   extractPolicyNumber("BG_02_ FI26170121.pdf")    -> "26170121"
//   extractPolicyNumber("BG_02_ FI 26 170 121.pdf") -> "26170121"
//   extractPolicyNumber("BG_02_FI12345.pdf")        -> "12345"
//   extractPolicyNumber("policy.pdf")               -> null
function extractPolicyNumber(filename) {
  const m = String(filename || "").match(/BG_02_\s*FI([^.]+)\.pdf$/i);
  return m ? stripWhitespace(m[1]) : null;
}

// Remove every whitespace character (spaces, tabs, newlines, non-breaking
// spaces, ...) whether leading, trailing or in the middle, so an autofilled or
// pasted "54 ZS 584" / "  54ZS584  " lands as "54ZS584" - the whole value,
// never a piece of it.
function stripWhitespace(value) {
  return String(value || "").replace(/\s+/g, "");
}

// ---------------------------------------------------------------------------
// Which number belongs to which field
// ---------------------------------------------------------------------------
// The form itself keeps these rules (a policy number is 8 digits, the blank
// number 6 - the numbers this office issues), and the PDF reader, the portal
// record and this page all use them to tell the two apart: a 6-digit value is
// never a policy number, an 8-digit one is never a blank. The invisible
// characters are the same ones normalizePolicyNumber (common.js) strips, so a
// value pasted out of a PDF is judged exactly as it will be stored.
const INVISIBLE_NUMBER_CHARS =
  /[\u00A0\u00AD\u180E\u2000-\u200F\u2028-\u202F\u205F-\u206F\uFEFF]/g;

function cleanNumber(value) {
  return String(value || "")
    .replace(INVISIBLE_NUMBER_CHARS, "")
    .replace(/\s+/g, "");
}

//   policyNumberLooksRight("26170121") -> true
//   policyNumberLooksRight("175973")   -> false (6 digits: a blank)
// A policy number is 8 DIGITS (every number the office issues is numeric), which
// keeps a blanc with its series glued on ("FA175973") from passing as a policy
// number.
function policyNumberLooksRight(value) {
  return /^[0-9]{8}$/.test(cleanNumber(value));
}

//   blankNumberLooksRight("175973")    -> true
//   blankNumberLooksRight("26170121")  -> false (8 digits: a policy)
function blankNumberLooksRight(value) {
  return /^[0-9]{6}$/.test(cleanNumber(value));
}

