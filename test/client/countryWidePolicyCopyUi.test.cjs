"use strict";

// UI test for the country-wide policy numbers of the Daily report
// (renderer/WorkPage/WorkPage.js + renderer/common.js + renderer/WorkPage/WorkPage.css).
//
// The two policies that bound the country-wide policy-number range ("From
// policy" / "To policy", and "Only policy" when one policy sets both ends) are
// copied to the clipboard when their number is clicked. The rule that only
// border insurances take part in the range is enforced by the server and is
// pinned by test/server/insuranceTotalCash.test.cjs.
//
// Run with:  node test/client/countryWidePolicyCopyUi.test.cjs   (or: npm test)

const fs = require("fs");
const path = require("path");
const vm = require("vm");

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
const CSS = fs.readFileSync(
  path.join(ROOT, "renderer", "WorkPage", "WorkPage.css"),
  "utf8"
);
const COMMON = fs.readFileSync(path.join(ROOT, "renderer", "common.js"), "utf8");
const flat = WORKPAGE.replace(/\s+/g, " ");

// From a marker up to the next marker (exclusive).
function between(startMarker, endMarker) {
  const start = WORKPAGE.indexOf(startMarker);
  ok(start !== -1, "could not find " + startMarker);
  const end = WORKPAGE.indexOf(endMarker, start + startMarker.length);
  ok(end !== -1, "could not find " + endMarker);
  return WORKPAGE.slice(start, end);
}

// copyPolicyNumber, lifted out of WorkPage.js and run against a stub DOM.
const copyStart = WORKPAGE.indexOf("function copyPolicyNumber(text) {");
const copyEndMatch =
  copyStart < 0 ? null : /\r?\n\}\r?\n/.exec(WORKPAGE.slice(copyStart));
ok(copyStart >= 0 && copyEndMatch, "could not locate copyPolicyNumber");
const COPY_SOURCE = WORKPAGE.slice(
  copyStart,
  copyStart + copyEndMatch.index + copyEndMatch[0].length
);

function runCopy({ clipboard, execResult, text }) {
  const copied = [];
  const toasts = [];
  const areas = [];
  const CTX = {
    navigator: clipboard ? { clipboard } : {},
    document: {
      body: {
        appendChild(node) {
          areas.push(node);
        },
      },
      execCommand(command) {
        if (command !== "copy") return false;
        return execResult;
      },
    },
    el(tag) {
      return {
        tag,
        value: "",
        style: {},
        attrs: {},
        setAttribute(key, value) {
          this.attrs[key] = value;
        },
        select() {
          copied.push(this.value);
        },
        remove() {
          this.removed = true;
        },
      };
    },
    toast(message, kind) {
      toasts.push([message, kind]);
    },
    t(key) {
      return key;
    },
  };
  vm.createContext(CTX);
  vm.runInContext(
    COPY_SOURCE + "\nglobalThis.copyPolicyNumber = copyPolicyNumber;",
    CTX,
    { filename: "WorkPage.js#copyPolicyNumber" }
  );
  CTX.copyPolicyNumber(text);
  return { copied, toasts, areas };
}

(async () => {
  console.log("Country-wide policy numbers — click to copy");
  await check("the range's policy lines are buttons that copy the number", () => {
    const stat = between("const dailyRangeStat = ", "// Hand-over statistics");
    ok(
      /el\("button", null, \{[\s\S]{0,200}?class: "daily-report-policy"/.test(stat),
      "the whole policy line is a button"
    );
    ok(
      stat.includes('t("countryWideCopyPolicyHint")'),
      "hovering says the number can be copied"
    );
    ok(
      /line\.addEventListener\("click",\s*\(\) =>\s*copyPolicyNumber\(policy\.PolicyNumber\)\s*\);/.test(
        stat
      ),
      "clicking the line copies the policy number of that line"
    );
    ok(
      stat.includes("line.appendChild(el(\"span\", t(labelKey)") &&
        stat.includes('class: "daily-report-policy-number"'),
      "the label and the number are still shown"
    );
  });

  await check("both ends and the single policy copy the same way", () => {
    const stat = between("const dailyRangeStat = ", "// Hand-over statistics");
    ok(
      stat.includes('entries.push(["countryWideSinglePolicy", first])'),
      "one policy sets both ends"
    );
    ok(
      stat.includes('entries.push(["countryWideFromPolicy", first])') &&
        stat.includes('entries.push(["countryWideToPolicy", last])'),
      "two policies name the from and the to"
    );
    // Every entry goes through the same loop, so all of them get the button.
    ok(
      /for \(const \[labelKey, policy\] of entries\) \{[\s\S]{0,900}?copyPolicyNumber\(policy\.PolicyNumber\)/.test(
        stat
      ),
      "the copy handler is inside the per-policy loop"
    );
  });

  await check("copyPolicyNumber copies through the clipboard API", async () => {
    const copied = [];
    const clipboard = {
      writeText(value) {
        copied.push(value);
        return Promise.resolve();
      },
    };
    const result = runCopy({ clipboard, text: " 900103 " });
    await Promise.resolve();
    await Promise.resolve();
    eq(copied, ["900103"], "the trimmed policy number reaches the clipboard");
    eq(
      result.toasts,
      [["countryWidePolicyCopied", "success"]],
      "and it says so"
    );
  });

  await check("a failed copy reports the error", async () => {
    const clipboard = {
      writeText() {
        return Promise.reject(new Error("denied"));
      },
    };
    const result = runCopy({ clipboard, text: "101" });
    await Promise.resolve();
    await Promise.resolve();
    eq(
      result.toasts,
      [["countryWidePolicyCopyFailed", "error"]],
      "the failure is shown"
    );
  });

  await check("without the clipboard API the old copy command is used", () => {
    const { copied, toasts } = runCopy({ execResult: true, text: "101" });
    eq(copied, ["101"], "the temporary box carries the number and is selected");
    eq(toasts, [["countryWidePolicyCopied", "success"]], "copied");
    const failedRun = runCopy({ execResult: false, text: "101" });
    eq(
      failedRun.toasts,
      [["countryWidePolicyCopyFailed", "error"]],
      "a refused copy reports the error"
    );
  });

  await check("an empty number copies nothing", () => {
    const copied = [];
    const clipboard = {
      writeText(value) {
        copied.push(value);
        return Promise.resolve();
      },
    };
    runCopy({ clipboard, text: "   " });
    eq(copied, [], "nothing copied");
    eq(runCopy({ execResult: true, text: "" }).toasts, [], "no toast either");
  });

  await check("the button looks like the plain line it was", () => {
    ok(
      /\.daily-report-policy-number \{[^}]*font-weight: 600/.test(CSS),
      "the number keeps its weight"
    );
    ok(
      /button\.daily-report-policy \{[^}]*border: none[^}]*background: none[^}]*cursor: pointer/s.test(
        CSS
      ),
      "no button chrome, just a pointer"
    );
    ok(
      /button\.daily-report-policy:hover \.daily-report-policy-number \{[^}]*text-decoration: underline/s.test(
        CSS
      ),
      "hover underlines the number"
    );
  });

  await check("the copy labels exist in both languages", () => {
    for (const key of [
      "countryWideCopyPolicyHint",
      "countryWidePolicyCopied",
      "countryWidePolicyCopyFailed",
    ]) {
      eq(
        (COMMON.match(new RegExp(`\\b${key}:`, "g")) || []).length,
        2,
        `${key} in EN and BG`
      );
    }
    const flatCommon = COMMON.replace(/\s+/g, " ");
    ok(
      flatCommon.includes("Only border insurances count"),
      "the hint says medical / civil policies are left out"
    );
    ok(
      flatCommon.includes("Щракнете върху номер на полица, за да го копирате"),
      "and the BG hint says clicking copies"
    );
    ok(
      flat.includes('t("countryWideCopyPolicyHint")'),
      "the UI uses the new hint"
    );
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
