"use strict";

// Node test for the dashboard's email_released handling
// (renderer/WorkPage/WorkPage.js): a released card is only rebuilt from a real
// email payload. A bare message id would paint an empty card nobody can open -
// exactly the "email that does not exist" a worker must never see.
//
// WorkPage.js touches the DOM when it loads, so this test reads the real file
// and checks the two guards that keep such a card out of the grid.
//
// Run with:  node test/client/emailRelease.test.cjs   (or: npm test)

const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..", "..");
const src = fs.readFileSync(
  path.join(ROOT, "renderer", "WorkPage", "WorkPage.js"),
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
    console.log("  FAIL  " + name);
    console.log("        " + (err && err.message ? err.message : err));
  }
}
function ok(cond, label) {
  if (!cond) throw new Error(label || "expected truthy");
}

console.log("Released email cards");

check("a release without the email is not turned into a blank card", () => {
  const start = src.indexOf("email_released: (msg) =>");
  ok(start >= 0, "the handler is still there");
  const end = src.indexOf("},", src.indexOf("fetchUnreadEmails()", start));
  const handler = src.slice(start, end > start ? end : start + 600);
  ok(
    !handler.includes('addEmailCard({ messageId: msg.messageId, subject: "" })'),
    "the old placeholder card is gone"
  );
  ok(
    handler.includes("fetchUnreadEmails()"),
    "the server list is asked instead"
  );
});

check("a card needs more than a message id", () => {
  const start = src.indexOf("function addEmailCard(");
  ok(start >= 0, "addEmailCard is still there");
  const body = src.slice(start, src.indexOf("function removeEmailCard(", start));
  ok(
    body.includes("!email.from && !email.subject && !email.date && !email.body"),
    "an email with no content is refused"
  );
});

if (failed > 0) {
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(1);
}
console.log(`\n${passed} passed, 0 failed`);
