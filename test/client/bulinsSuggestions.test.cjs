"use strict";

// Node test for src/bulinsSuggestions.js - the local name/address history.
//
// Run with:  node test/client/bulinsSuggestions.test.cjs   (or: npm test)

const path = require("path");
const { pathToFileURL } = require("url");

const ROOT = path.join(__dirname, "..", "..");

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
function eq(actual, expected, label) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${label || "value"}: expected ${e}, got ${a}`);
}
function ok(cond, message) {
  if (!cond) throw new Error(message || "expected truthy");
}

(async () => {
  const {
    MAX_BULINS_SUGGESTIONS,
    normalizeSuggestionValue,
    addSuggestion,
    sanitizeSuggestionList,
    sanitizeSuggestionStore,
    emptySuggestionStore,
    suggestionKindForTarget,
  } = await import(
    pathToFileURL(path.join(ROOT, "src", "bulinsSuggestions.js")).href
  );

  await check("a value is trimmed and its whitespace collapsed", () => {
    eq(normalizeSuggestionValue("  Иван   Иванов "), "Иван Иванов");
    eq(normalizeSuggestionValue("София,\nул. „Витоша“ 12"), "София, ул. „Витоша“ 12");
  });

  await check("a half-typed one-character value is not stored", () => {
    eq(normalizeSuggestionValue("A"), "");
    eq(normalizeSuggestionValue("  "), "");
    eq(normalizeSuggestionValue(null), "");
  });

  await check("a long value is bounded", () => {
    const long = "x".repeat(500);
    eq(normalizeSuggestionValue(long).length, 200);
  });

  await check("the newest value wins and duplicates ignore case", () => {
    let list = addSuggestion([], "AHMET YILMAZ");
    list = addSuggestion(list, "MEHMET");
    list = addSuggestion(list, "ahmet yilmaz");
    eq(list, ["ahmet yilmaz", "MEHMET"], "the repeated name moved to the top");
  });

  await check("the list is bounded", () => {
    let list = [];
    for (let i = 0; i < MAX_BULINS_SUGGESTIONS + 20; i += 1) {
      list = addSuggestion(list, `Name ${i}`);
    }
    eq(list.length, MAX_BULINS_SUGGESTIONS);
    eq(list[0], `Name ${MAX_BULINS_SUGGESTIONS + 19}`, "newest first");
  });

  await check("a stored list is cleaned without losing its order", () => {
    eq(
      sanitizeSuggestionList(["  A  B ", "a b", "CC", "", null]),
      ["A B", "CC"]
    );
  });

  await check("an old bare array is still accepted", () => {
    eq(sanitizeSuggestionStore(["One", "Two"]), {
      names: ["One", "Two"],
      addresses: [],
    });
  });

  await check("a broken store falls back to empty lists", () => {
    eq(sanitizeSuggestionStore(null), emptySuggestionStore());
    eq(sanitizeSuggestionStore({ names: "x", addresses: 3 }), {
      names: [],
      addresses: [],
    });
  });

  await check("the portal's own control names decide the history", () => {
    eq(suggestionKindForTarget("OwnerName", "border.ClientFullName"), "names");
    eq(suggestionKindForTarget("OwnerAddress", "border.ClientAddress"), "addresses");
    eq(suggestionKindForTarget("OwnerName", "username"), "names", "target fallback");
    eq(suggestionKindForTarget("CarNumber", "vehicle.dkn"), "");
    eq(suggestionKindForTarget("", "border.other"), "");
  });

  await check("the store has both lists", () => {
    ok(Array.isArray(emptySuggestionStore().names));
    ok(Array.isArray(emptySuggestionStore().addresses));
  });

  console.log(`\nbulinsSuggestions: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
