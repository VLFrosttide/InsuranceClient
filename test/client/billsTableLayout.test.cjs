"use strict";

// Node test for the Bills/Brokers table layout (renderer/WorkPage/WorkPage.css):
// the table must stay inside its card and shrink with the window instead of
// spilling sideways. What must hold:
//   - the card is the scroll box (overflow-x: auto) and cannot grow past its
//     column (min-width: 0 / max-width: 100%);
//   - headers and cells may wrap (white-space: normal), so a narrow window
//     makes the rows thicker instead of pushing the table past the card;
//   - the table keeps a sane minimum width, below which the card scrolls;
//   - the row actions wrap, the bill <select> shrinks, and the status chip
//     wraps instead of holding the column wide;
//   - every sortableTable wrapper is a scroll box of its own.
//
// Run with:  node test/client/billsTableLayout.test.cjs   (or: npm test)

const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..", "..");
const CSS = fs.readFileSync(
  path.join(ROOT, "renderer", "WorkPage", "WorkPage.css"),
  "utf8"
);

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
// One CSS rule block by its exact selector.
function rule(selector) {
  const at = CSS.indexOf(selector + " {");
  if (at < 0) throw new Error("missing CSS rule: " + selector);
  const end = CSS.indexOf("}", at);
  return CSS.slice(at, end + 1);
}

console.log("Bills/Brokers table layout - shrink and scroll");

check("the table card is the scroll box and cannot grow past its column", () => {
  const card = rule(".brokers-table-card");
  ok(card.includes("overflow-x: auto"), "the card scrolls sideways");
  ok(card.includes("min-width: 0"), "the card can shrink");
  ok(card.includes("max-width: 100%"), "the card never grows past its column");
});

check("the table keeps a sane minimum width before the card scrolls", () => {
  const table = rule(".brokers-table-card table");
  ok(/min-width:\s*\d+px/.test(table), "a min-width holds the columns readable");
});

check("headers and cells wrap so rows get thicker instead of the table wider", () => {
  for (const sel of [".brokers-table-card th", ".brokers-table-card td"]) {
    const block = rule(sel);
    ok(block.includes("white-space: normal"), sel + " may wrap");
    ok(block.includes("overflow-wrap: anywhere"), sel + " breaks long words");
  }
});

check("the row actions wrap onto a second line", () => {
  const actions = rule(".brokers-table-card .row.actions");
  ok(actions.includes("flex-wrap: wrap"), "actions wrap");
});

check("every sortable table wrapper is its own scroll box", () => {
  const wrap = rule(".sortable-table");
  ok(wrap.includes("overflow-x: auto"), "scrolls sideways");
  ok(wrap.includes("min-width: 0"), "can shrink");
  ok(wrap.includes("max-width: 100%"), "never wider than its column");
});

check("the bill picker shrinks with its cell", () => {
  const select = rule(".bills-bill-select");
  ok(select.includes("min-width: 0"), "no fixed minimum any more");
  ok(!select.includes("min-width: 200px"), "the old wide minimum is gone");
  ok(select.includes("width: 100%"), "takes the cell's width");
});

check("the status chip wraps instead of holding the column wide", () => {
  const chip = rule(".bills-status");
  ok(chip.includes("white-space: normal"), "chip text may wrap");
  ok(!chip.includes("white-space: nowrap"), "no nowrap on the chip");
  ok(chip.includes("max-width: 100%"), "never wider than its cell");
  ok(chip.includes("text-align: center"), "wrapped lines stay centred in the pill");
});

check("the status pill itself is centred in its cell", () => {
  const cell = rule(".bills-status-cell");
  ok(cell.includes("display: flex"), "a full-width flex box inside the cell");
  ok(cell.includes("justify-content: center"), "the pill is centred, not left-aligned");
});

check("the bill picker and the Name filter keep a small floor", () => {
  const select = rule(".bills-bill-select");
  const maxWidth = Number((/max-width:\s*(\d+)px/.exec(select) || [0, 0])[1]);
  ok(maxWidth > 0 && maxWidth <= 170, "the bill dropdown is capped at 170px or less");
  const nameInput = rule(".brokers-table-card .table-header-filter-input");
  const minWidth = Number((/min-width:\s*(\d+)px/.exec(nameInput) || [0, 0])[1]);
  ok(minWidth > 0 && minWidth <= 70, "the Name filter starts at 70px or less");
});

check("the views and the content column may shrink", () => {
  for (const sel of [".bills-view", ".brokers-view", "#Content"]) {
    const block = rule(sel);
    ok(block.includes("min-width: 0"), sel + " can shrink");
  }
});

check("the KPI strip shrinks below its card minimum", () => {
  const kpis = rule(".brokers-kpis");
  ok(kpis.includes("minmax(min(160px, 100%), 1fr)"), "cards shrink inside a narrow window");
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
