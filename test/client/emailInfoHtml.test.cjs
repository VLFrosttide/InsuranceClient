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

  await check("the light theme inks every text colour the dark theme sets", () => {
    const html = emailInfoWindowHtml({
      title: "Request",
      body: "Please issue this policy.",
      rows: [
        { key: "CarNumber", label: "Plate", value: "34TEST123", filled: true },
        { key: "Vin", label: "VIN", value: "NMTKR123", suspect: true },
      ],
      nonTurk: true,
      lang: "en",
    });
    // The page's own <style> block, split into the dark rules and the light
    // overrides that follow the media query.
    const styleStart = html.indexOf("<style>");
    const styleEnd = html.indexOf("</style>", styleStart);
    ok(styleStart >= 0 && styleEnd > styleStart, "the page has a style block");
    const css = html.slice(styleStart + "<style>".length, styleEnd);
    const lightAt = css.indexOf("@media (prefers-color-scheme: light)");
    ok(lightAt >= 0, "the light palette is there");

    // selector -> the colour of its `color:` declaration (border-color and
    // background-color are not text ink and are skipped). CSS comments are
    // stripped first, so a comment above a rule is never read as a selector.
    const textColors = (source) => {
      const colors = new Map();
      const rule = /([^{}]+)\{([^{}]*)\}/g;
      const text = String(source).replace(/\/\*[\s\S]*?\*\//g, "");
      let match;
      while ((match = rule.exec(text))) {
        const color = /(?:^|[;\s])color\s*:\s*([^;]+)/.exec(match[2]);
        if (!color) continue;
        for (const selector of match[1].split(",")) {
          const key = selector.replace(/\s+/g, " ").trim();
          if (key) colors.set(key, color[1].trim());
        }
      }
      return colors;
    };
    const channel = (value) => {
      const c = value / 255;
      return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    };
    const contrastOnWhite = (hex) => {
      const match = /^#([0-9a-f]{6})$/i.exec(String(hex).trim());
      if (!match) return 0;
      const n = parseInt(match[1], 16);
      const luminance =
        0.2126 * channel((n >> 16) & 0xff) +
        0.7152 * channel((n >> 8) & 0xff) +
        0.0722 * channel(n & 0xff);
      return (1 + 0.05) / (luminance + 0.05);
    };

    const dark = textColors(css.slice(0, lightAt));
    const light = textColors(css.slice(lightAt));
    ok(dark.has(".info-row-value"), "the dark palette sets the row value colour");
    for (const [selector, color] of dark) {
      const ink = light.get(selector);
      ok(
        ink,
        `the light theme leaves ${selector}'s text colour (${color}) unset - it would keep the dark ink on white`
      );
      const contrast = contrastOnWhite(ink);
      ok(
        contrast >= 4.5,
        `${selector} in the light theme: ${ink} is only ${contrast.toFixed(2)}:1 on white`
      );
    }
  });

  console.log(`\nemailInfoHtml: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
