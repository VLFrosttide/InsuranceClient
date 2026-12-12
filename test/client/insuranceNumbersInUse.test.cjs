"use strict";

// Node test for the duplicate-number guard of the add-insurance forms.
//
// A blank number is the policy's key on the server, and a policy number is not
// unique in the database, so before anything is queued or POSTed both forms ask
// whether the numbers already belong to a stored insurance
// (renderer/common.js: findUsedInsuranceNumbers). A taken number stops the save
// with a message on that field; a failed or slow lookup must NEVER block a save,
// because the durable outbox is exactly what keeps working while the server
// cannot be reached (see docs/insurance-save-and-reply-emails.md).
//
// Like the other renderer tests, the REAL code is cut out of common.js and run
// in a vm; the two forms are checked in the source so a form that forgets the
// check - or checks after sending - fails here.
//
// Run with:  node test/client/insuranceNumbersInUse.test.cjs   (or: npm test)

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.join(__dirname, "..", "..");
const COMMON_JS = path.join(ROOT, "renderer", "common.js");
const ADD_JS = path.join(ROOT, "renderer", "AddInsurance", "AddInsurance.js");
const ADMIN_JS = path.join(
  ROOT,
  "renderer",
  "AdminInsurance",
  "AdminInsurance.js"
);

const COMMON = fs.readFileSync(COMMON_JS, "utf8");
const ADD = fs.readFileSync(ADD_JS, "utf8").replace(/\r\n/g, "\n");
const ADMIN = fs.readFileSync(ADMIN_JS, "utf8").replace(/\r\n/g, "\n");

// The number-check section of common.js: from its divider to the DOM factory.
const START = "// Used insurance numbers (asked before a policy is saved)";
const END = "// DOM factory.";
const start = COMMON.indexOf(START);
const end = start < 0 ? -1 : COMMON.indexOf(END, start);
if (start < 0 || end < 0) {
  console.error("Could not locate the number check in common.js (moved?)");
  process.exit(1);
}
const block = COMMON.slice(COMMON.lastIndexOf("\n// ---", start) + 1, end);

// --- stubs -------------------------------------------------------------------
let apiCalls = [];
let answerFor = () => ({ insurances: [] });
let apiError = null;
let hang = false;
let warns = [];

const CTX = {
  console: {
    log: () => {},
    warn: (...args) => warns.push(args.join(" ")),
    error: () => {},
  },
  api: async (url) => {
    apiCalls.push(url);
    if (apiError) throw new Error(apiError);
    // A request that never answers: the form has to give up on its own.
    if (hang) return new Promise(() => {});
    return answerFor(url);
  },
  setTimeout,
  clearTimeout,
};
vm.createContext(CTX);
vm.runInContext(block, CTX, { filename: "common.js#usedInsuranceNumbers" });

for (const name of [
  "normalizePolicyNumber",
  "sameInsuranceNumber",
  "usedInsuranceRow",
  "findUsedInsuranceNumbers",
]) {
  if (typeof CTX[name] !== "function") {
    console.error(name + " did not load - block markers changed?");
    process.exit(1);
  }
}
const { normalizePolicyNumber, sameInsuranceNumber, findUsedInsuranceNumbers } =
  CTX;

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
    console.log("  FAIL  " + name + "  -> " + ((err && err.message) || err));
  }
}
function eq(actual, expected, msg) {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b)
    throw new Error((msg || "values differ") + ` (got ${a}, want ${b})`);
}
function ok(value, msg) {
  if (!value) throw new Error(msg || "expected a truthy value");
}
function reset() {
  apiCalls = [];
  answerFor = () => ({ insurances: [] });
  apiError = null;
  hang = false;
  warns = [];
}

(async () => {
  console.log("Insurance — blank / policy number already in use");

  // --- the lookup -----------------------------------------------------------
  await check("both numbers are asked about, each on its own", async () => {
    reset();
    await findUsedInsuranceNumbers({
      blancNumber: "149990",
      policyNumber: "AB123456",
    });
    eq(
      apiCalls,
      ["/insurances?blancNumber=149990", "/insurances?policyNumber=AB123456"],
      "one request per number"
    );
  });

  await check("a stored blank number stops the save", async () => {
    reset();
    const row = { BlancNumber: "149990", PolicyNumber: "AB123456" };
    answerFor = (url) =>
      url.includes("blancNumber")
        ? { insurances: [row] }
        : { insurances: [] };
    const used = await findUsedInsuranceNumbers({
      blancNumber: "149990",
      policyNumber: "AB123456",
    });
    eq(used.blanc, row, "the stored policy is reported");
    eq(used.policy, null, "the policy number is still free");
  });

  await check("a stored policy number stops the save", async () => {
    reset();
    const row = { BlancNumber: "999999", PolicyNumber: "AB123456" };
    answerFor = (url) =>
      url.includes("policyNumber")
        ? { insurances: [row] }
        : { insurances: [] };
    const used = await findUsedInsuranceNumbers({
      blancNumber: "149990",
      policyNumber: "AB123456",
    });
    eq(used.policy, row, "the stored policy is reported");
    eq(used.blanc, null, "the blank number is still free");
  });

  await check(
    "the partial server search is not mistaken for a duplicate",
    async () => {
      reset();
      // GET /insurances finds a row for a FRAGMENT of the number, so a longer
      // (or shorter) stored number must not block the new policy.
      answerFor = () => ({
        insurances: [
          { BlancNumber: "1499901", PolicyNumber: "AB1234567" },
          { BlancNumber: "114999", PolicyNumber: "00001234" },
        ],
      });
      const used = await findUsedInsuranceNumbers({
        blancNumber: "149990",
        policyNumber: "AB123456",
      });
      eq(used, { blanc: null, policy: null }, "no exact match, nothing is used");
    }
  );

  await check("MySQL numbers come back as numbers and still match", async () => {
    reset();
    answerFor = (url) =>
      url.includes("blancNumber")
        ? { insurances: [{ BlancNumber: 149990 }] }
        : { insurances: [{ PolicyNumber: 123456 }] };
    const used = await findUsedInsuranceNumbers({
      blancNumber: "149990",
      policyNumber: "123456",
    });
    ok(used.blanc, "a numeric blank number matches");
    ok(used.policy, "a numeric policy number matches");
  });

  await check("letter case never turns a match into a free number", async () => {
    reset();
    answerFor = () => ({ insurances: [{ PolicyNumber: "ab123456" }] });
    const used = await findUsedInsuranceNumbers({ policyNumber: "AB123456" });
    ok(used.policy, "the stored row is found");
    ok(
      sameInsuranceNumber("ab123456", "AB123456"),
      "case-insensitive equality"
    );
  });

  await check("a zero-width space is not part of the number", async () => {
    reset();
    // A value copied out of a PDF / email can carry U+200B, which trim() keeps
    // and the server would then store as a second key.
    eq(
      normalizePolicyNumber("\u200B149990\u200B"),
      "149990",
      "the visible number"
    );
    eq(
      normalizePolicyNumber(" 149990\u00A0"),
      "149990",
      "NBSP and spaces go too"
    );
    eq(
      normalizePolicyNumber("1499 90"),
      "1499 90",
      "an inner space stays (the length rule rejects it)"
    );

    const used = await findUsedInsuranceNumbers({
      blancNumber: "149990\u200B",
      policyNumber: " AB123456 ",
    });
    eq(
      apiCalls,
      ["/insurances?blancNumber=149990", "/insurances?policyNumber=AB123456"],
      "the lookup asks for the stored spelling"
    );
    eq(used, { blanc: null, policy: null }, "both free");
  });

  await check("a legacy row stored with a trailing space is a duplicate", async () => {
    reset();
    // Such a row really exists in older databases (see
    // db/check-duplicate-blancs.js on the server). The comparison must still
    // recognise it, or the form would happily create a third one.
    answerFor = (url) =>
      url.includes("blancNumber")
        ? { insurances: [{ BlancNumber: "149990 " }] }
        : { insurances: [] };
    const used = await findUsedInsuranceNumbers({ blancNumber: "149990" });
    ok(used.blanc, "the look-alike row blocks the save");
  });

  await check("an empty number is not looked up", async () => {
    reset();
    const used = await findUsedInsuranceNumbers({
      blancNumber: "   ",
      policyNumber: "",
    });
    eq(apiCalls, [], "no request is made");
    eq(used, { blanc: null, policy: null }, "nothing is used");
  });

  await check(
    "a failed lookup saves anyway (the outbox is the fallback)",
    async () => {
      reset();
      apiError = "Network error: ERR_INTERNET_DISCONNECTED";
      const used = await findUsedInsuranceNumbers({
        blancNumber: "149990",
        policyNumber: "AB123456",
      });
      eq(used, { blanc: null, policy: null }, "nothing blocks the save");
      eq(warns.length, 2, "both failed lookups are logged");
    }
  );

  await check("a hanging server is given up on after the budget", async () => {
    reset();
    hang = true;
    const startedAt = Date.now();
    const used = await findUsedInsuranceNumbers({
      blancNumber: "149990",
      policyNumber: "AB123456",
      timeoutMs: 20,
    });
    const waited = Date.now() - startedAt;
    eq(used, { blanc: null, policy: null }, "nothing blocks the save");
    ok(
      waited < 2000,
      "the form is not held for the request (" + waited + " ms)"
    );
  });


  // --- the forms -------------------------------------------------------------
  await check("the worker form checks BEFORE the policy is sent", () => {
    const call = ADD.search(/findUsedInsuranceNumbers\(\{\s*blancNumber,/);
    ok(call > 0, "AddInsurance.js does not run the check");
    ok(
      call < ADD.indexOf("const clientRef = newClientRef();"),
      "the check runs after the submission id was made"
    );
    ok(
      call < ADD.indexOf("const outcome = await submitWithOutbox("),
      "the check runs after the outbox submission"
    );
    ok(
      ADD.includes("findUsedInsuranceNumbers({ blancNumber, policyNumber })"),
      "both numbers are checked"
    );
    ok(
      ADD.includes("normalizePolicyNumber(trimmed.PolicyNumberInput)") &&
        ADD.includes("normalizePolicyNumber(trimmed.BlancNumberInput)"),
      "the numbers are normalized before they are sent"
    );
    ok(
      ADD.includes('"add.blancNumberInUse"') &&
        ADD.includes('"add.policyNumberInUse"'),
      "both numbers get their own message"
    );
    ok(
      ADD.includes('"BlancNumberInput" : "PolicyNumberInput"'),
      "the field that is taken is the one focused"
    );
  });

  await check("the admin form checks BEFORE the policy is posted", () => {
    const call = ADMIN.search(/findUsedInsuranceNumbers\(\{\s*blancNumber,/);
    ok(call > 0, "AdminInsurance.js does not run the check");
    ok(
      call < ADMIN.indexOf('api("/admin/insurances"'),
      "the check runs after the POST"
    );
    ok(
      ADMIN.includes('policyNumber: hollow ? "" : policyNumber'),
      "a hollow policy checks only its blank (it sends nothing else)"
    );
    ok(
      ADMIN.includes("normalizePolicyNumber(trimmed.PolicyNumberInput)") &&
        ADMIN.includes("normalizePolicyNumber(trimmed.BlancNumberInput)"),
      "the numbers are normalized before they are sent"
    );
    ok(
      ADMIN.includes('"add.blancNumberInUse"') &&
        ADMIN.includes('"add.policyNumberInUse"'),
      "both numbers get their own message"
    );
    ok(
      ADMIN.includes('"BlancNumberInput" : "PolicyNumberInput"'),
      "the field that is taken is the one focused"
    );
  });

  // --- the messages ----------------------------------------------------------
  await check("both messages exist in both languages and name the number", () => {
    // Only the dictionary literal is executed - the rest of common.js expects
    // a browser.
    const dictStart = COMMON.indexOf("const I18N = {");
    const dictEnd = COMMON.indexOf("\n};", dictStart);
    ok(dictStart >= 0 && dictEnd > dictStart, "the I18N literal was found");
    const ctx = { console };
    vm.createContext(ctx);
    vm.runInContext(
      `${COMMON.slice(dictStart, dictEnd + 3)}\n;this.__I18N = I18N;`,
      ctx,
      { filename: "common.js" }
    );
    const I18N = ctx.__I18N;
    for (const key of ["add.blancNumberInUse", "add.policyNumberInUse"]) {
      for (const lang of ["bg", "en"]) {
        const text = I18N[lang][key];
        ok(
          typeof text === "string" && text.includes("{n}"),
          `${lang}.${key} is missing (or does not name the number)`
        );
      }
    }
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exitCode = 1;
})();

