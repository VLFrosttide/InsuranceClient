"use strict";

// Node test for the notification message helper the clients share
// (renderer/notificationHtml.js).
//
// A broker notification can now be a formatted message - bold, lists, links,
// paragraphs - and that markup is put into two pages: the office's dashboard
// (the composer and the detail window) and the broker's card. This file pins
// down what may survive that trip:
//
//   - the tags a Gmail-style composer produces are kept;
//   - anything that can execute or restyle is dropped, with its content;
//   - a link is a link in the composer, and only a tooltip everywhere else (a
//     click in a card must never navigate the app away from itself);
//   - the readable text is what the counter and the "is it empty" check use;
//   - an older, text-only notification still renders, as paragraphs.
//
// Run with:  node test/client/notificationHtml.test.cjs   (or: npm test)

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.join(__dirname, "..", "..");
const SOURCE = fs
  .readFileSync(path.join(ROOT, "renderer", "notificationHtml.js"), "utf8")
  .replace(/\r\n/g, "\n");
const WORKPAGE_HTML = fs
  .readFileSync(path.join(ROOT, "renderer", "WorkPage", "WorkPage.html"), "utf8")
  .replace(/\r\n/g, "\n");

const CTX = { console };
vm.createContext(CTX);
vm.runInContext(SOURCE, CTX, { filename: "renderer/notificationHtml.js" });

const N = CTX;

let passed = 0;
let failed = 0;
function check(name, fn) {
  try {
    fn();
    passed++;
    console.log("  PASS  " + name);
  } catch (err) {
    failed++;
    console.log("  FAIL  " + name);
    console.log("        " + ((err && err.message) || err));
  }
}
function ok(value, label) {
  if (!value) throw new Error(label || "expected a truthy value");
}
function eq(actual, expected, label) {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error((label || "values differ") + ` (got ${a}, want ${b})`);
}

check("the page loads the helper before the script that uses it", () => {
  const helper = WORKPAGE_HTML.indexOf("../notificationHtml.js");
  const page = WORKPAGE_HTML.indexOf("WorkPage.js");
  ok(helper > 0, "WorkPage.html includes renderer/notificationHtml.js");
  ok(helper < page, "and before WorkPage.js");
});

// ---------------------------------------------------------------------------
// What a formatted message may keep
// ---------------------------------------------------------------------------

check("the tags a formatting toolbar produces are kept", () => {
  const html =
    "<p>Здравейте,</p><p><b>важно</b> <i>курсив</i> <u>подчертано</u></p>" +
    "<ul><li>едно</li><li>две</li></ul><ol><li>първо</li></ol><blockquote>цитат</blockquote>";
  const clean = N.notificationSanitizeHtml(html);
  for (const fragment of [
    "<p>",
    "<b>",
    "<i>",
    "<u>",
    "<ul>",
    "<li>",
    "<ol>",
    "<blockquote>",
  ]) {
    ok(clean.includes(fragment), `${fragment} survives`);
  }
});

check("a script goes away with everything inside it", () => {
  const clean = N.notificationSanitizeHtml(
    "<p>преди</p><script>alert('x')</script><p>след</p>"
  );
  ok(!/script/i.test(clean), "no <script>");
  ok(!clean.includes("alert"), "its code is gone too");
  eq(clean, "<p>преди</p><p>след</p>", "the message around it is untouched");
});

check("an event handler and a style attribute are dropped, the text is not", () => {
  const clean = N.notificationSanitizeHtml(
    '<p onclick="steal()">текст</p><span style="position:fixed;top:0">още</span>'
  );
  ok(!/onclick/i.test(clean), "no event handler");
  ok(!/style/i.test(clean), "no style");
  ok(clean.includes("текст") && clean.includes("още"), "the words are kept");
});

check("an unknown tag loses its box, not its content", () => {
  const clean = N.notificationSanitizeHtml("<table><tr><td>клетка</td></tr></table>");
  ok(!/<table|<td|<tr/i.test(clean), "the table is not rendered");
  ok(clean.includes("клетка"), "the text is");
});

check("an iframe is dropped with its content", () => {
  const clean = N.notificationSanitizeHtml(
    '<p>a</p><iframe src="https://evil.example">fallback</iframe><p>b</p>'
  );
  ok(!/iframe/i.test(clean), "no iframe");
  ok(!clean.includes("fallback"), "and no fallback text");
});


// ---------------------------------------------------------------------------
// Links
// ---------------------------------------------------------------------------

check("a real link is kept in the composer, with its scheme checked", () => {
  const clean = N.notificationSanitizeHtml(
    '<a href="https://bulsig.online/prices?x=1&amp;y=2">цени</a>',
    { keepLinks: true }
  );
  ok(
    /<a href="https:\/\/bulsig\.online\/prices\?x=1&amp;y=2"/.test(clean),
    "the address survives, un-doubled"
  );
  ok(/rel="noopener noreferrer"/.test(clean), "and cannot reach back into the page");
});

check("a javascript: link is refused", () => {
  for (const href of [
    "javascript:alert(1)",
    "JaVaScRiPt:alert(1)",
    " java\nscript:alert(1)",
    "&#106;avascript:alert(1)",
    "data:text/html;base64,PHNjcmlwdD4=",
    "vbscript:msgbox(1)",
  ]) {
    const clean = N.notificationSanitizeHtml(`<a href="${href}">x</a>`, {
      keepLinks: true,
    });
    ok(!/href=/i.test(clean), `refused: ${JSON.stringify(href)}`);
  }
});

check("outside the composer a link keeps its address in a tooltip only", () => {
  const clean = N.notificationSanitizeHtml(
    '<a href="https://bulsig.online">цени</a>'
  );
  ok(!/href=/i.test(clean), "no live link");
  ok(
    /<a title="https:\/\/bulsig\.online">цени<\/a>/.test(clean),
    "the address is shown on hover"
  );
});

// ---------------------------------------------------------------------------
// Readable text
// ---------------------------------------------------------------------------

check("the readable text is what the counter and the empty check count", () => {
  eq(
    N.notificationPlainText(
      "<p>Здравейте</p><p><br></p><ul><li>едно</li><li>две</li></ul>"
    ),
    // A list is a bullet per line, and the blank paragraph in the middle of the
    // markup is a blank line - exactly what the office typed.
    "Здравейте\n\n• едно\n• две",
    "paragraphs and bullets"
  );
  eq(N.notificationPlainText("<p><br></p><div><br></div>"), "", "empty markup is empty");
  eq(N.notificationPlainText("a &amp; b &lt; c"), "a & b < c", "entities are decoded");
});

check("plain text becomes paragraphs, and is escaped on the way", () => {
  eq(
    N.notificationTextToHtml("a < b\n\nsecond & line"),
    "<p>a &lt; b</p><p>second &amp; line</p>",
    "escaped and split on the blank line"
  );
  // A message with no tag at all is plain text (an older client, or one line
  // typed into the box): it goes through the same trip without losing anything.
  eq(
    N.notificationSanitizeHtml("a < b\n\nsecond & line"),
    "<p>a &lt; b</p><p>second &amp; line</p>",
    "a message of text only is paragraph-split, not read as markup"
  );
  eq(
    N.notificationSanitizeHtml("a &amp; b"),
    "<p>a &amp; b</p>",
    "and a line that is already escaped is not escaped twice"
  );
});

check("a notification uses bodyHtml when it has it, the text otherwise", () => {
  eq(
    N.notificationBodyHtml({ bodyHtml: "<p><b>x</b></p>", body: "x" }),
    "<p><b>x</b></p>",
    "the formatted message wins"
  );
  eq(
    N.notificationBodyHtml({ bodyHtml: null, body: "a\nb" }),
    "<p>a<br>b</p>",
    "an older row is turned into paragraphs"
  );
  eq(N.notificationBodyHtml({}), "", "nothing to show is nothing");
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exitCode = 1;
