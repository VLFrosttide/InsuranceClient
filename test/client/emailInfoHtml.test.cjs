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

  console.log(`\nemailInfoHtml: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
