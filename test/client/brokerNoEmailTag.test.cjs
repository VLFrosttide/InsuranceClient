"use strict";

// Node test for the brokers table's "No email" tag.
//
// The tag (and the red row tint) warns that a real broker has no address on
// file, so requests from it cannot arrive. Our own branches sit in the same
// list as brokers - a walk-in policy sold at Lesovo or Kap Andreevo is stored
// under the branch's broker row - and those two never have an email by design,
// so they must not be flagged (there is nothing an admin could fix).
//
// brokerIsOwnBranch / brokerHasNoEmail and the REAL brokerNameCell are cut out
// of renderer/WorkPage/WorkPage.js (which cannot be loaded directly) and run in
// a vm with `el` / `t` stubbed, like the other WorkPage tests do.
//
// Run with:  node test/client/brokerNoEmailTag.test.cjs   (or: npm test)

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.join(__dirname, "..", "..");
const WORKPAGE_JS = path.join(ROOT, "renderer", "WorkPage", "WorkPage.js");
const source = fs.readFileSync(WORKPAGE_JS, "utf8");

// One function, from its first line to the first "}" at column 0 (CRLF file).
function cutFunction(marker) {
  const start = source.indexOf(marker);
  if (start === -1) {
    console.error("Could not find in WorkPage.js: " + marker);
    process.exit(1);
  }
  const tail = source.slice(start);
  const closing = /\r?\n\}\r?\n/.exec(tail);
  if (!closing) {
    console.error("Could not find the end of " + marker);
    process.exit(1);
  }
  return tail.slice(0, closing.index + closing[0].length);
}

// --- fake DOM just rich enough for brokerNameCell ----------------------------
function makeNode(tag, text, attrs) {
  const node = {
    tag,
    text: text === undefined || text === null ? "" : String(text),
    children: [],
    listeners: {},
    className: (attrs && attrs.class) || "",
    attrs: Object.assign({}, attrs),
  };
  node.appendChild = (child) => {
    node.children.push(child);
    return child;
  };
  node.setAttribute = (name, value) => {
    node.attrs[name] = value;
    if (name === "class") node.className = String(value);
  };
  node.addEventListener = (event, fn) => {
    (node.listeners[event] = node.listeners[event] || []).push(fn);
  };
  return node;
}

const CTX = {
  console,
  el: makeNode,
  t: (key) => `T:${key}`,
  brokerPricingEditor: () => {},
  brokerHistoryView: () => {},
};
vm.createContext(CTX);
vm.runInContext(
  cutFunction("function brokerIsOwnBranch(b) {") +
    "\n" +
    cutFunction("function brokerHasNoEmail(b) {") +
    "\n" +
    cutFunction("function brokerNameCell(b, isAdmin, showBalance = true) {"),
  CTX,
  { filename: "WorkPage.js#brokerNoEmail" }
);
const { brokerIsOwnBranch, brokerHasNoEmail, brokerNameCell } = CTX;

// All text of a rendered cell, read in document order.
function textOf(node) {
  return node.text + (node.children || []).map(textOf).join("");
}

// Every tag rendered next to the name (the name itself is a <button>).
function tagsOf(node) {
  return (node.children || []).filter((c) => c.tag === "span");
}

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
    console.log("        " + (err && err.message ? err.message : err));
  }
}
function eq(actual, expected, label) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${label}: expected ${e}, got ${a}`);
}
function ok(value, label) {
  if (!value) throw new Error(label || "expected a truthy value");
}

console.log('Brokers table - our branches are not tagged "No email"');

check("a real broker without an address is still flagged", () => {
  eq(brokerHasNoEmail({ Name: "Euroins", emails: [] }), true, "empty list");
  eq(brokerHasNoEmail({ Name: "Euroins" }), true, "no emails field");
  eq(brokerHasNoEmail({ Name: "Euroins", emails: ["", "   "] }), true, "blank");
});

check("Lesovo and Kap Andreevo are branches, not missing emails", () => {
  eq(brokerHasNoEmail({ Name: "Lesovo", emails: [] }), false, "Lesovo");
  eq(brokerHasNoEmail({ Name: "KapAndreevo", emails: [] }), false, "Andreevo");
});

check("every spelling of the branch names matches", () => {
  for (const name of [
    "Lesovo",
    "lesovo",
    "LESOVO",
    " Lesovo ",
    "KapAndreevo",
    "Kap Andreevo",
    "kapandreevo",
    "ГКПП Лесово",
    "ГКПП Капитан Андреево",
  ]) {
    eq(brokerIsOwnBranch({ Name: name }), true, name);
  }
  eq(brokerIsOwnBranch({ Name: "Nikolay" }), false, "Harmanli is not a broker");
  eq(brokerIsOwnBranch({ Name: "Euroins" }), false, "a normal broker");
  eq(brokerIsOwnBranch(null), false, "missing broker");
  eq(brokerIsOwnBranch({}), false, "broker without a name");
});

check("a broker with an address is never flagged", () => {
  eq(brokerHasNoEmail({ Name: "Euroins", emails: ["a@b"] }), false, "address");
  eq(brokerHasNoEmail({ Name: "Lesovo", emails: ["a@b"] }), false, "branch");
});

check("the tag is rendered only for the real broker", () => {
  const real = brokerNameCell({ Name: "Euroins", emails: [] }, false);
  eq(tagsOf(real).length, 1, "one tag");
  eq(tagsOf(real)[0].className, "broker-tag is-noemail", "tag class");
  eq(tagsOf(real)[0].attrs.title, "T:brokerNoEmailHint", "tag tooltip");
  ok(textOf(real).includes("T:brokerStatusNoEmail"), "tag text");

  const lesovo = brokerNameCell({ Name: "Lesovo", emails: [] }, true);
  eq(tagsOf(lesovo).length, 0, "no tag for a branch broker");
  eq(textOf(lesovo), "Lesovo", "just the name");
});

check("the cut-off tag still shows for a branch", () => {
  const cell = brokerNameCell({ Name: "Lesovo", cutOff: true, emails: [] }, false);
  eq(tagsOf(cell).length, 1, "cut-off tag only");
  eq(tagsOf(cell)[0].className, "broker-tag is-cutoff", "not the no-email tag");
});

check("the row tint follows the same rule", () => {
  ok(
    source.includes('if (brokerHasNoEmail(b)) classes.push("row-broker-alert");'),
    "the red row class is driven by brokerHasNoEmail"
  );
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);

