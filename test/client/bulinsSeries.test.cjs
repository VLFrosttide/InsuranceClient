"use strict";

// Node test for src/bulinsSeries.js - the per-branch blank series memory.
//
// Run with:  node test/client/bulinsSeries.test.cjs   (or: npm test)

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

(async () => {
  const {
    MAX_SERIES_LENGTH,
    normalizeSeries,
    sanitizeSeriesStore,
    seriesForBranch,
    setSeriesForBranch,
  } = await import(pathToFileURL(path.join(ROOT, "src", "bulinsSeries.js")).href);

  await check("a series is trimmed and bounded", () => {
    eq(normalizeSeries("  10  "), "10");
    eq(normalizeSeries("A  1"), "A 1");
    eq(normalizeSeries("x".repeat(80)).length, MAX_SERIES_LENGTH);
    eq(normalizeSeries(null), "");
  });

  await check("a branch keeps its own series", () => {
    let store = setSeriesForBranch({}, "Офис Харманли", "10");
    store = setSeriesForBranch(store, "ГКПП Лесово", "4");
    eq(seriesForBranch(store, "Офис Харманли"), "10");
    eq(seriesForBranch(store, "ГКПП Лесово"), "4");
    eq(seriesForBranch(store, "Other"), "");
  });

  await check("clearing a branch's series forgets it", () => {
    const store = setSeriesForBranch(
      setSeriesForBranch({}, "Офис Харманли", "10"),
      "Офис Харманли",
      ""
    );
    eq(seriesForBranch(store, "Офис Харманли"), "");
    eq(store.byBranch, {});
  });

  await check("an older bare string is still accepted", () => {
    eq(seriesForBranch("10", ""), "10");
    eq(seriesForBranch({ version: 1, byBranch: { "": "10" } }, "Other"), "10");
    eq(sanitizeSeriesStore("10"), { version: 1, byBranch: { "": "10" } });
  });

  await check("a broken store falls back to empty", () => {
    eq(sanitizeSeriesStore(null), { version: 1, byBranch: {} });
    eq(sanitizeSeriesStore({ byBranch: "x" }), { version: 1, byBranch: {} });
  });

  console.log(`\nbulinsSeries: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
