"use strict";

// Node test for password management in the office client
// (renderer/WorkPage/WorkPage.js): the admin's "Set password" action and the
// "Password requests" tab where the brokers' change requests are approved or
// rejected.
//
// What is pinned down here:
//
//   - the Password requests tab is in the ADMIN navigation only;
//   - the Users tab offers Set password, which posts to
//     POST /admin/users/:username/password (the server hashes it - the plaintext
//     never reaches the database and is never sent back);
//   - the requests tab lists GET /admin/password-requests and approves/rejects
//     through the two decide endpoints, with a confirmation before rejecting;
//   - every key the feature asks for exists in Bulgarian and English.
//
// Run with:  node test/client/passwordManagement.test.cjs   (or: npm test)

const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..", "..");
const read = (relative) =>
  fs.readFileSync(path.join(ROOT, relative), "utf8").replace(/\r\n/g, "\n");

const WORKPAGE = read("renderer/WorkPage/WorkPage.js");
const COMMON = read("renderer/common.js");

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

/** The body of one function; a top-level `}` in column 0 closes it. */
function functionBody(source, name) {
  const start = source.indexOf(`function ${name}(`);
  ok(start >= 0, `function ${name} not found`);
  const end = source.indexOf("\n}", start);
  ok(end >= 0, `function ${name} is not closed`);
  return source.slice(start, end + 2);
}

function dictionary(lang) {
  const start = COMMON.indexOf(`  ${lang}: {`);
  ok(start >= 0, `the ${lang} dictionary is missing`);
  const end = COMMON.indexOf("\n  },", start);
  return COMMON.slice(start, end);
}

// ---------------------------------------------------------------------------
// The tab is the admin's
// ---------------------------------------------------------------------------

check("the Password requests tab is in the admin navigation only", () => {
  const defs = WORKPAGE.slice(WORKPAGE.indexOf("const NAV_DEFS = {"));
  const role1 = defs.slice(0, defs.indexOf("  2: ["));
  const role2 = defs.slice(defs.indexOf("  2: ["), defs.indexOf("  3: ["));
  ok(
    role1.includes('{ key: "nav.passwordRequests", load: passwordRequestsView }'),
    "the admin bar has the tab"
  );
  ok(!role2.includes("passwordRequests"), "workers never get the tab");
});

check("the tab reads the pending requests and decides them", () => {
  const view = functionBody(WORKPAGE, "passwordRequestsView");
  ok(view.includes('api("/admin/password-requests")'), "reads the list");
  ok(
    view.includes("/admin/password-requests/${r.id}/approve"),
    "approves through the decide endpoint"
  );
  ok(view.includes("rejectPasswordRequest(r)"), "offers Reject");
  ok(/renderTable\(/.test(view), "draws a table of the waiting requests");
  ok(view.includes('key: "Username"'), "names whose request it is");
  ok(view.includes('key: "BrokerName"'), "names the broker");
  ok(view.includes('key: "RequestedAt"'), "shows when it was asked");
  ok(view.includes("passwordRequests.empty"), "says when nothing waits");

  const reject = functionBody(WORKPAGE, "rejectPasswordRequest");
  ok(/appConfirm\(/.test(reject), "asks before rejecting");
  ok(reject.includes("/admin/password-requests/${row.id}/reject"), "rejects");
});

// ---------------------------------------------------------------------------
// Admin sets a password from the Users tab
// ---------------------------------------------------------------------------

check("the Users tab offers Set password", () => {
  const users = functionBody(WORKPAGE, "adminUsers");
  ok(users.includes('label: t("setPassword")'), "the action is on the row");
  ok(users.includes("setUserPasswordForm(u)"), "it opens the set form");
});

check("the set form posts the new password to the admin endpoint", () => {
  const form = functionBody(WORKPAGE, "setUserPasswordForm");
  ok(
    form.includes("/admin/users/${encodeURIComponent(user.Username)}/password"),
    "posts to the right account"
  );
  ok(/method: "POST"/.test(form), "uses POST");
  ok(form.includes("JSON.stringify({ password })"), "sends the password");
  ok(form.includes("password.length < 6"), "refuses a short password");
  ok(form.includes('t("err.passwordLength")'), "names the length rule");
  ok(form.includes('t("passwordMismatch")'), "refuses a mismatch");
  ok(form.includes('type: "password"'), "types the fields masked");
  ok(form.includes('toast(fmt(t("userPasswordSet")'), "confirms on success");
});

check("the Settings tab offers a self-service change", () => {
  const settings = functionBody(WORKPAGE, "settingsView");
  ok(settings.includes('api("/account/password"'), "posts to the self-service endpoint");
  ok(settings.includes("currentPassword"), "asks for the current password");
  ok(settings.includes("newPassword"), "sends the new password");
  ok(settings.includes("passwordCard"), "draws its own card");
  ok(settings.includes('t("settings.changePassword")'), "labels the submit");
});

// ---------------------------------------------------------------------------
// Every string exists in both languages
// ---------------------------------------------------------------------------

check("every key the feature asks for exists in English and Bulgarian", () => {
  const keys = [
    "nav.passwordRequests",
    "setPassword",
    "newPassword",
    "confirmPassword",
    "passwordMismatch",
    "userPasswordSet",
    "settings.passwordTitle",
    "settings.passwordHint",
    "settings.currentPassword",
    "settings.passwordRequired",
    "settings.passwordChanged",
    "settings.changePassword",
    "passwordRequests.requested",
    "passwordRequests.approve",
    "passwordRequests.reject",
    "passwordRequests.hint",
    "passwordRequests.empty",
    "passwordRequests.approvedToast",
    "passwordRequests.rejectedToast",
    "passwordRequests.rejectConfirm",
  ];
  for (const lang of ["en", "bg"]) {
    const dict = dictionary(lang);
    for (const key of keys) {
      // A simple identifier key is written without quotes in the dictionaries;
      // a dotted key is always quoted.
      const pattern = new RegExp(`"?${key.replace(/\./g, "\\.")}"?:`);
      ok(pattern.test(dict), `${key} is missing from ${lang}`);
    }
  }
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
