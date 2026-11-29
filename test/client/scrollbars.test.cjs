"use strict";

// UI test: the app's scrollbars (renderer/app.css).
//
// The native Windows scrollbar is a wide light strip with arrows, which stands
// out against the dark dashboard. The app replaces it with a slim, rounded
// muted thumb on a completely transparent track. Every page loads app.css, so
// one set of global rules must cover the page, tables, modals and the image
// viewer alike.
//
// Run with:  node test/client/scrollbars.test.cjs   (or: npm test)

const fs = require("fs");
const path = require("path");

let passed = 0;
let failed = 0;
function check(name, fn) {
  try {
    fn();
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

const ROOT = path.join(__dirname, "..", "..");
const read = (...parts) => fs.readFileSync(path.join(ROOT, ...parts), "utf8");
const APP_CSS = read("renderer", "app.css");
const flat = (text) => text.replace(/\s+/g, " ");
const CSS_FLAT = flat(APP_CSS);

// Every page loads app.css, which is what makes the global rules reach all of
// them. Collect the pages that exist so a new one cannot quietly miss it.
function htmlFiles(dir) {
  const found = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) found.push(...htmlFiles(full));
    else if (entry.name.endsWith(".html")) found.push(full);
  }
  return found;
}
function cssFiles(dir) {
  const found = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) found.push(...cssFiles(full));
    else if (entry.name.endsWith(".css")) found.push(full);
  }
  return found;
}

console.log("Scrollbars are slim and match the dashboard theme");

check("the scrollbar palette is declared with the other theme tokens", () => {
  const root = /:root\s*\{([\s\S]*?)\}/.exec(APP_CSS);
  ok(root, "a :root block exists");
  ok(/--scrollbar-size:\s*12px;/.test(root[1]), "the strip is 12px");
  ok(
    /--scrollbar-thumb:\s*rgba\(154, 163, 178, 0\.28\)/.test(root[1]),
    "the thumb is the muted text colour, barely there"
  );
  ok(
    /--scrollbar-thumb-hover:\s*rgba\(154, 163, 178, 0\.5\)/.test(root[1]),
    "hover brightens it"
  );
  ok(
    /--scrollbar-thumb-active:\s*rgba\(79, 140, 255, 0\.55\)/.test(root[1]),
    "dragging tints it with the accent"
  );
});

check("one global rule sizes every scrollbar from the token", () => {
  ok(
    /::-webkit-scrollbar\s*\{[^}]*width:\s*var\(--scrollbar-size\)/.test(CSS_FLAT),
    "vertical scrollbars use the token"
  );
  ok(
    /::-webkit-scrollbar\s*\{[^}]*height:\s*var\(--scrollbar-size\)/.test(CSS_FLAT),
    "horizontal scrollbars use the token"
  );
});

check("the track and the corner are invisible", () => {
  ok(
    /::-webkit-scrollbar-track,\s*::-webkit-scrollbar-corner\s*\{[^}]*background:\s*transparent/.test(
      CSS_FLAT
    ),
    "no painted gutter or corner block"
  );
});

check("the stepper arrows are gone", () => {
  ok(
    /::-webkit-scrollbar-button\s*\{[^}]*display:\s*none/.test(CSS_FLAT),
    "no arrows"
  );
});

check("the thumb is a slim rounded pill in the theme's colours", () => {
  const thumb = /::-webkit-scrollbar-thumb\s*\{([^}]*)\}/.exec(CSS_FLAT);
  ok(thumb, "the thumb rule exists");
  ok(
    /background-color:\s*var\(--scrollbar-thumb\)/.test(thumb[1]),
    "painted with the muted token"
  );
  ok(/background-clip:\s*content-box/.test(thumb[1]), "inset painting");
  ok(
    /border:\s*3px solid transparent/.test(thumb[1]),
    "the inset border thins the visible pill"
  );
  ok(/border-radius:\s*999px/.test(thumb[1]), "rounded ends");
});

check("hovering and dragging keep following the palette", () => {
  ok(
    /::-webkit-scrollbar-thumb:hover\s*\{[^}]*background-color:\s*var\(--scrollbar-thumb-hover\)/.test(
      CSS_FLAT
    ),
    "hover state"
  );
  ok(
    /::-webkit-scrollbar-thumb:active\s*\{[^}]*background-color:\s*var\(--scrollbar-thumb-active\)/.test(
      CSS_FLAT
    ),
    "drag state"
  );
});

check("the standard properties are not mixed in (they would win)", () => {
  for (const file of cssFiles(path.join(ROOT, "renderer"))) {
    const css = fs.readFileSync(file, "utf8");
    ok(
      !/(^|[;{\s])scrollbar-color\s*:/.test(css),
      path.basename(file) + " sets scrollbar-color"
    );
    ok(
      !/(^|[;{\s])scrollbar-width\s*:/.test(css),
      path.basename(file) + " sets scrollbar-width"
    );
  }
});

check("every page loads app.css, so the rules reach it", () => {
  const pages = htmlFiles(path.join(ROOT, "renderer"));
  ok(pages.length > 0, "pages found");
  for (const page of pages) {
    ok(
      /href="[^"]*app\.css"/.test(fs.readFileSync(page, "utf8")),
      path.relative(ROOT, page) + " does not load app.css"
    );
  }
});

if (failed) process.exit(1);
console.log(`scrollbars: ${passed} passed, ${failed} failed`);
