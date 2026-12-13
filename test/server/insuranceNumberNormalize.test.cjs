"use strict";

// Node test for the numbers a policy is stored under.
//
// `insurance.BlancNumber` is the table's PRIMARY KEY, and it is a VARCHAR under
// `utf8mb4_0900_ai_ci` - a NO PAD collation. So `'149990'` and `'149990 '` are
// two different keys, and a zero-width space is a different key under ANY
// collation. One such character in a submitted body used to create a second
// policy that looked exactly like the first one, and (on a database whose
// `insurance` table predates the schema) there might have been no key at all.
//
// This test pins the three pieces that close that:
//   1. Requests/InsuranceKinds.js normalizePolicyNumber - the one rule,
//   2. every write path in Requests/TierEndpoints.js runs the numbers through
//      it, and
//   3. db/setup.js verifies the unique key on start-up and NEVER deletes rows
//      (duplicates are left for a human - db/check-duplicate-blancs.js finds
//      them).
//
// Run with:  node test/server/insuranceNumberNormalize.test.cjs   (or: npm test)

const fs = require("fs");
const { serverFile } = require("../serverPath.cjs");

const kinds = require(serverFile("Requests", "InsuranceKinds.js"));
// Normalized newlines: the function slices below assume "\n}" on its own line.
const readText = (file) =>
  fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n");
const TIER = readText(serverFile("Requests", "TierEndpoints.js"));
const SETUP = readText(serverFile("db", "setup.js"));
const REPORT = readText(serverFile("db", "check-duplicate-blancs.js"));

// --- tiny assert helpers -----------------------------------------------------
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
function ok(value, msg) {
  if (!value) throw new Error(msg || "expected a truthy value");
}

// The function is loaded for real: the create / edit endpoints and db/setup.js
// all read this one implementation.
const normalize = kinds.normalizePolicyNumber;
if (typeof normalize !== "function") {
  console.error("normalizePolicyNumber is not exported - server file changed?");
  process.exit(1);
}

console.log("Policy numbers — stored form");

check("a plain number is left alone", () => {
  eq(normalize("149990"), "149990");
  eq(normalize(149990), "149990", "a numeric body value");
});

check("surrounding whitespace is removed", () => {
  eq(normalize(" 149990 "), "149990");
  eq(normalize("\t149990\n"), "149990");
});

check("invisible characters are removed", () => {
  // zero-width space, word joiner, soft hyphen, NBSP, BOM
  eq(normalize("149\u200B990"), "149990");
  eq(normalize("\u2060149990"), "149990");
  eq(normalize("149990\u00AD"), "149990");
  eq(normalize("\u00A0149990\u00A0"), "149990");
  eq(normalize("\uFEFF149990"), "149990");
});

check("an inner space is kept, so the length rule still rejects it", () => {
  eq(normalize("149 990"), "149 990");
});

check("a made-up reference keeps its prefix", () => {
  eq(normalize(" MED-20260101010101-ABCD "), "MED-20260101010101-ABCD");
});

check("nothing becomes an empty string, never 'null'", () => {
  eq(normalize(null), "");
  eq(normalize(undefined), "");
  eq(normalize("  "), "");
});

// ---------------------------------------------------------------------------
// Every write path uses it
// ---------------------------------------------------------------------------
const callCount = (TIER.match(/insuranceKinds\.normalizePolicyNumber\(/g) || [])
  .length;

check("the create, edit and hollow-tag endpoints all normalize", () => {
  // admin create: policy + blanc; worker create: policy + blanc; hollow tag;
  // edit: the blanc and the policy number = 7.
  ok(callCount >= 7, "only " + callCount + " normalized write(s) found");
});

check("the admin create route stores normalized numbers", () => {
  ok(
    /let policyNumber = insuranceKinds\.normalizePolicyNumber\(/.test(TIER),
    "the admin policy number is stored raw"
  );
  ok(
    /let blancNumber = insuranceKinds\.normalizePolicyNumber\(/.test(TIER),
    "the admin blanc number is stored raw"
  );
});

check("the worker create route stores normalized numbers", () => {
  ok(
    /const policyNumber = insuranceKinds\.normalizePolicyNumber\(/.test(TIER),
    "the worker policy number is stored raw"
  );
  ok(
    /const blancNumber = insuranceKinds\.normalizePolicyNumber\(/.test(TIER),
    "the worker blanc number is stored raw"
  );
});

check("the old untrimmed readings are gone", () => {
  // These are the two spellings that used to reach the INSERT untouched.
  ok(
    !TIER.includes('String(b.BlancNumber ?? b.blancNumber ?? "")'),
    'the admin create still reads String(b.BlancNumber ?? "")'
  );
  ok(
    !/blancNumber = b\.BlancNumber \?\? b\.blancNumber \?\? "";/.test(TIER),
    "a route still reads b.BlancNumber untouched"
  );
  ok(
    !TIER.includes("const requestedBlanc = String(blancValue).trim();"),
    "the edit path still only trims the blanc"
  );
});

// ---------------------------------------------------------------------------
// db/setup.js: the key is verified, nothing is deleted
// ---------------------------------------------------------------------------
const fnStart = SETUP.indexOf("async function ensureInsuranceBlancKey(");
const fnEnd = fnStart < 0 ? -1 : SETUP.indexOf("\n}\n", fnStart);
const keyCheck = fnStart < 0 || fnEnd < 0 ? "" : SETUP.slice(fnStart, fnEnd);

check("setup verifies the unique key on insurance.BlancNumber", () => {
  ok(fnStart > 0, "ensureInsuranceBlancKey is gone");
  ok(
    keyCheck.includes("information_schema.STATISTICS"),
    "it does not read the real index list"
  );
  ok(
    keyCheck.includes(
      "ALTER TABLE insurance ADD UNIQUE KEY BlancNumber_UNIQUE (BlancNumber)"
    ),
    "it does not add the missing key"
  );
  ok(
    /await ensureInsuranceBlancKey\(db\);/.test(SETUP),
    "runSetup never calls it"
  );
});

check("the key check never deletes a policy", () => {
  ok(
    !/DELETE\s+FROM/i.test(keyCheck),
    "ensureInsuranceBlancKey deletes rows"
  );
  ok(!/DROP\s+/i.test(keyCheck), "ensureInsuranceBlancKey drops something");
  ok(
    keyCheck.includes("ER_DUP_ENTRY"),
    "existing duplicates are not expected (the ALTER would just fail silently)"
  );
  ok(
    keyCheck.includes("db/check-duplicate-blancs.js"),
    "the message does not point at the report"
  );
});

// ---------------------------------------------------------------------------
// db/check-duplicate-blancs.js: read-only
// ---------------------------------------------------------------------------
check("the duplicate report is read-only", () => {
  ok(REPORT.includes("normalizePolicyNumber"), "it does not use the same rule");
  ok(
    REPORT.includes("information_schema.STATISTICS"),
    "it does not report the missing key"
  );
  ok(REPORT.includes("hollow_blancs"), "it does not report hollow conflicts");
  for (const statement of [
    /DELETE\s+FROM/i,
    /UPDATE\s+insurance/i,
    /INSERT\s+INTO/i,
    /DROP\s+/i,
    /TRUNCATE/i,
  ]) {
    ok(
      !statement.test(REPORT),
      "the report writes to the database: " + statement
    );
  }
});

// ---------------------------------------------------------------------------
// A deleted policy frees its blanc (the PRIMARY KEY is renamed)
// ---------------------------------------------------------------------------
const { tombstoneBlancNumber, realBlancNumber } = kinds;

check("a deleted row's key is a unique tombstone that keeps the real number", () => {
  const key = tombstoneBlancNumber("204710", 77);
  eq(key, "DEL#77#204710", "prefix + row id + the real number");
  ok(key.length <= 45, "fits insurance.BlancNumber");
  ok(key !== tombstoneBlancNumber("204710", 78), "one per row, so it can be deleted twice");
  eq(realBlancNumber({ BlancNumber: key, OriginalBlancNumber: "204710" }), "204710");
  eq(realBlancNumber({ BlancNumber: "204710" }), "204710", "a live row keeps its key");
});

check("a long number is cut to fit the key, the original is kept in full", () => {
  const long = "TEST-1791014393239-2-nw4t";
  const key = tombstoneBlancNumber(long, 123456);
  ok(key.length <= 45, "fits insurance.BlancNumber");
  eq(realBlancNumber({ BlancNumber: key, OriginalBlancNumber: long }), long);
});

check("setup adds the columns and frees the existing deleted rows", () => {
  for (const fragment of [
    "ADD COLUMN id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT",
    "ADD COLUMN OriginalBlancNumber VARCHAR(45) NULL",
    "SELECT id, BlancNumber FROM insurance",
    "tombstoneBlancNumber(original, row.id)",
  ]) {
    ok(SETUP.includes(fragment), `setup is missing: ${fragment}`);
  }
  ok(
    SETUP.includes("WHERE Deleted = 1 AND (OriginalBlancNumber IS NULL"),
    "the backfill only touches rows deleted before the change (idempotent)"
  );
});

check("the delete renames the key instead of keeping it", () => {
  ok(
    TIER.includes("const tombstone = tombstoneBlancNumber(blancNumber, insurance.id)"),
    "the delete builds the tombstone"
  );
  ok(
    TIER.includes("SET OriginalBlancNumber = ?, BlancNumber = ?"),
    "it keeps the real number and renames the key"
  );
  ok(
    TIER.includes("UPDATE insurance_notes SET BlancNumber = ?"),
    "the notes follow the row"
  );
});

check("the restore takes the real number back only while it is free", () => {
  ok(
    TIER.includes("const restoreBlanc = realBlancNumber(insurance)"),
    "the real number is restored"
  );
  ok(
    TIER.includes('code: "BLANC_REUSED"'),
    "a reused number is refused"
  );
  ok(
    TIER.includes("SET BlancNumber = ?, OriginalBlancNumber = NULL"),
    "the tombstone marker is cleared"
  );
});

check("the ledgers match a deleted row's real number", () => {
  const CURRENT_CASH = readText(serverFile("Requests", "CurrentCash.js"));
  ok(
    CURRENT_CASH.includes("SELECT OriginalBlancNumber AS BlancNumber FROM insurance"),
    "the cash joins include the real number of deleted rows"
  );
  const BROKERS = readText(serverFile("Requests", "Brokers.js"));
  ok(
    BROKERS.includes("AND i.CreationDate <= m.CreatedAt"),
    "an old ledger row cannot be attributed to a newer policy on the same number"
  );
});

check("the duplicate report shows the real number of a deleted row", () => {
  ok(REPORT.includes("realBlancNumber"), "the report uses the real number");
  ok(
    REPORT.includes("OriginalBlancNumber"),
    "the report reads the kept original"
  );
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exitCode = 1;

