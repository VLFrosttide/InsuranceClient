"use strict";

// Node test for src/emailInfoHtml.js - the read-only email-info window page.
//
// Run with:  node test/client/emailInfoHtml.test.cjs   (or: npm test)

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
function ok(cond, message) {
  if (!cond) throw new Error(message || "expected truthy");
}
function includes(text, needle, label) {
  if (!String(text).includes(needle)) {
    throw new Error(`${label || "value"}: expected ${JSON.stringify(needle)}`);
  }
}

(async () => {
  const { escapeEmailInfoHtml, emailInfoWindowHtml } = await import(
    pathToFileURL(path.join(ROOT, "src", "emailInfoHtml.js")).href
  );

  await check("all five HTML characters are escaped", () => {
    const escaped = escapeEmailInfoHtml('<a href="x">&\'');
    ok(!escaped.includes("<"));
    ok(!escaped.includes(">"));
    ok(escaped.includes("&amp;"));
    ok(escaped.includes("&quot;"));
    ok(escaped.includes("&#39;"));
  });

  await check("the title, sender, date and body are shown", () => {
    const html = emailInfoWindowHtml({
      title: "Policy request",
      from: "broker@example.com",
      date: "18-11-2026 15:36",
      body: "First line\nSecond line",
      lang: "en",
      labels: { from: "From", date: "Date", empty: "(No description)" },
    });
    includes(html, "Policy request", "title");
    includes(html, "broker@example.com", "sender");
    includes(html, "18-11-2026 15:36", "date");
    includes(html, "First line\nSecond line", "body");
    includes(html, "white-space: pre-wrap", "the body keeps its line breaks");
  });

  await check("email HTML is never trusted", () => {
    const html = emailInfoWindowHtml({
      title: "<script>alert(1)</script>",
      body: "<img src=x onerror=alert(1)>",
    });
    ok(!html.includes("<script>alert(1)</script>"), "the title is escaped");
    ok(!html.includes("<img src=x"), "the body is escaped");
    includes(html, "&lt;script&gt;", "the title is shown as text");
  });

  await check("an empty description says so", () => {
    const html = emailInfoWindowHtml({
      title: "Empty",
      body: "",
      lang: "en",
      labels: { empty: "(No description)" },
    });
    includes(html, "(No description)");
    includes(html, 'class="empty"');
  });

  await check("the portal rows, the tick and the two actions are drawn", () => {
    const html = emailInfoWindowHtml({
      title: "Request",
      body: "Please issue this policy.",
      rows: [
        { key: "CarNumber", label: "Plate", value: "34TEST123", filled: true },
        { key: "Vin", label: "VIN", value: "NMTKR123", suspect: true },
      ],
      nonTurk: true,
      lang: "en",
      labels: {
        valuesTitle: "Values typed into the portal",
        fillAgain: "Fill again",
        clear: "Clear filled",
        nonTurk: "Non-Turk (+5 €)",
      },
    });
    includes(html, "Values typed into the portal", "the rows heading");
    includes(html, 'data-key="CarNumber"', "the row's key");
    includes(html, "34TEST123", "the row's value");
    includes(html, "mark filled", "a typed row is marked");
    includes(html, "mark suspect", "a suspicious row is marked");
    includes(html, 'id="InfoFillAgain"', "Fill again");
    includes(html, 'id="InfoClear"', "Clear filled");
    includes(html, 'id="InfoNonTurkValue"', "the tick");
    includes(html, "flag-value on", "the tick is on");
    includes(html, "bridge.onState", "the live marks arrive over the bridge");
  });

  await check("row values are escaped, and no rows means no buttons", () => {
    const html = emailInfoWindowHtml({
      rows: [
        {
          key: "CarNumber",
          label: "<b>plate</b>",
          value: "<img src=x>",
        },
      ],
    });
    ok(!html.includes("<img src=x"), "the row value is escaped");
    ok(!html.includes("<b>plate</b>"), "the label is escaped");
    includes(html, "&lt;img src=x&gt;", "shown as text");

    const emptyHtml = emailInfoWindowHtml({ title: "Empty", labels: {} });
    ok(!emptyHtml.includes("InfoFillAgain"), "no rows: no Fill again");
    ok(!emptyHtml.includes("InfoClear"), "no rows: no Clear filled");
  });

  console.log(`\nemailInfoHtml: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
