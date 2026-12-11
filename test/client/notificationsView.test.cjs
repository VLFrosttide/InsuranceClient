"use strict";

// Node test for the office's Notifications tab
// (renderer/WorkPage/WorkPage.js -> notificationsView).
//
// What is pinned down here:
//
//   - the tab is the ADMIN's (the recipient list comes from /brokers and the
//     send writes to every broker, so a worker must not have it);
//   - the three recipient categories the office offers reach the server as the
//     three values it knows, and "selected brokers" sends the ticked ids only;
//   - the reach shown under the form and the send itself use the SAME payload
//     builder, so the preview cannot disagree with what goes out;
//   - nothing is sent without the confirmation, and an incomplete form is
//     refused with a named reason;
//   - the history offers the two follow-up actions (retry the failed emails,
//     delete the notification) and opens the per-account detail;
//   - every key the tab asks for exists in Bulgarian and English.
//
// Run with:  node test/client/notificationsView.test.cjs   (or: npm test)

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.join(__dirname, "..", "..");
const read = (relative) =>
  fs.readFileSync(path.join(ROOT, relative), "utf8").replace(/\r\n/g, "\n");

const WORKPAGE = read("renderer/WorkPage/WorkPage.js");
const CSS = read("renderer/WorkPage/WorkPage.css");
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

/** The body of the first rule whose selector is exactly `selector`. */
function ruleBody(css, selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`(?:^|\\})\\s*${escaped}\\s*\\{([^}]*)\\}`, "m").exec(css);
  return match ? match[1] : "";
}

const NOTIF = WORKPAGE.slice(
  WORKPAGE.indexOf("// Notifications (admins): one message to the broker accounts"),
  WORKPAGE.indexOf("// Navigation setup")
);
ok(NOTIF.length > 2000, "the notifications section was found in WorkPage.js");

// ---------------------------------------------------------------------------
// Only the admin has it
// ---------------------------------------------------------------------------

check("the tab is in the admin navigation only", () => {
  const defs = WORKPAGE.slice(WORKPAGE.indexOf("const NAV_DEFS = {"));
  const role1 = defs.slice(0, defs.indexOf("  2: ["));
  const role2 = defs.slice(defs.indexOf("  2: ["), defs.indexOf("  3: ["));
  const role3 = defs.slice(defs.indexOf("  3: ["));
  ok(/nav\.notifications/.test(role1), "the admin has the tab");
  ok(!/nav\.notifications/.test(role2), "the worker does not");
  ok(!/nav\.notifications/.test(role3), "the broker account does not");
  ok(
    /\{ key: "nav\.notifications", load: notificationsView \}/.test(role1),
    "and it loads notificationsView"
  );
});

check("the view reads what only an admin may read", () => {
  ok(NOTIF.includes('api("/brokers")'), "the broker list");
  ok(NOTIF.includes('api("/office/notifications")'), "the history");
});

// ---------------------------------------------------------------------------
// The three categories and the selection
// ---------------------------------------------------------------------------

check("all three recipient categories are offered", () => {
  for (const value of ["all", "priced", "owners"]) {
    ok(
      NOTIF.includes(`["${value}", "notif.category`),
      `the "${value}" category has a radio`
    );
  }
  const payload = functionBody(NOTIF, "notificationPayload");
  ok(/category: draft\.category/.test(payload), "the choice travels as category");
});

check("'all brokers' sends no ids, a selection sends exactly the ticked ones", () => {
  const payload = functionBody(NOTIF, "notificationPayload");
  ok(
    /brokerIds: draft\.selection === "selected" \? draft\.brokerIds\.slice\(\) : null/.test(
      payload
    ),
    "null for all, the list for selected"
  );
  const picker = functionBody(NOTIF, "notificationBrokerPicker");
  ok(/draft\.brokerIds\.push\(id\)/.test(picker), "a tick adds the broker");
  ok(/draft\.brokerIds\.filter\(\(value\) => value !== id\)/.test(picker), "unticking removes it");
  ok(picker.includes("draft.brokerFilter"), "the picker is searchable");
});

check("both channels are separate options", () => {
  const payload = functionBody(NOTIF, "notificationPayload");
  ok(/channels\.push\("inapp"\)/.test(payload), "the in-app card");
  ok(/channels\.push\("email"\)/.test(payload), "the email");
  const compose = functionBody(NOTIF, "notificationComposeNode");
  ok(compose.includes('t("notif.channelInapp")'), "a toggle for the card");
  ok(compose.includes('t("notif.channelEmail")'), "and one for the email");
});

check("the recipient filters are all there", () => {
  const compose = functionBody(NOTIF, "notificationComposeNode");
  for (const key of [
    "notif.skipCutOff",
    "notif.includeSubs",
    "notif.includeSuspended",
    "notif.priorityNormal",
    "notif.priorityImportant",
    "notif.fieldExpires",
  ]) {
    // Most are captions passed through t(); the option toggles carry their key
    // as data in a list, so both spellings count as "offered".
    ok(
      compose.includes(`t("${key}")`) || compose.includes(`"${key}"`),
      `${key} is offered`
    );
  }
});

// ---------------------------------------------------------------------------
// Preview, confirmation and the send
// ---------------------------------------------------------------------------

check("the preview and the send share one payload builder", () => {
  const preview = functionBody(NOTIF, "refreshNotificationReach");
  const send = functionBody(NOTIF, "sendNotification");
  ok(
    preview.includes('api("/office/notifications/preview"'),
    "the preview endpoint is asked"
  );
  ok(preview.includes("notificationPayload(draft)"), "with the built payload");
  ok(send.includes('api("/office/notifications"'), "the send posts to the collection");
  ok(send.includes("notificationPayload(draft)"), "with the SAME builder");
  ok(
    preview.includes('method: "POST"') && send.includes('method: "POST"'),
    "both are posts"
  );
});

check("the reach is debounced, not asked per keystroke", () => {
  const preview = functionBody(NOTIF, "refreshNotificationReach");
  ok(/clearTimeout\(notificationPreviewTimer\)/.test(preview), "the old timer is cleared");
  ok(/setTimeout\(async \(\) =>/.test(preview), "one request after a pause");
});

check("nothing is sent without confirming, and the numbers are repeated", () => {
  const send = functionBody(NOTIF, "sendNotification");
  ok(
    send.indexOf("await appConfirm(") < send.indexOf('api("/office/notifications"'),
    "the question comes before the send"
  );
  ok(/if \(!confirmed\) return;/.test(send), "a cancelled question sends nothing");
  ok(/fmt\(t\("notif\.confirm"\)/.test(send), "the confirmation names who it reaches");
  ok(/danger: true/.test(send), "and is marked as an irreversible action");
});

check("an email-only reach is not reported as nobody", () => {
  const preview = functionBody(NOTIF, "refreshNotificationReach");
  ok(
    /counts\.accounts === 0 && counts\.emails === 0/.test(preview),
    "only 'no account AND no address' is the empty reach"
  );
  ok(
    preview.includes('t("notif.reachEmailOnly")'),
    "an address-only reach is explained, not called empty"
  );
  const send = functionBody(NOTIF, "sendNotification");
  ok(send.includes('t("notif.confirmEmailOnly")'), "and confirmed in its own words");
  ok(send.includes('t("notif.sentEmailOnly")'), "and reported without a fake account count");
});

check("an incomplete form is refused with a named reason", () => {
  const problem = functionBody(NOTIF, "notificationProblem");
  ok(/notif\.titleRequired/.test(problem), "title");
  ok(/notif\.bodyRequired/.test(problem), "message");
  ok(/notif\.channelRequired/.test(problem), "at least one channel");
  ok(/notif\.brokerRequired/.test(problem), "at least one broker when selecting");
  const send = functionBody(NOTIF, "sendNotification");
  ok(/toast\(t\(problem\), "error"\)/.test(send), "the reason is shown");
});

check("the two refusals the admin can act on are explained", () => {
  const send = functionBody(NOTIF, "sendNotification");
  ok(send.includes('err.code === "no_recipients"'), "nobody matched");
  ok(send.includes('err.code === "no_email_addresses"'), "no address to mail");
});

// ---------------------------------------------------------------------------
// The history and its follow-up actions
// ---------------------------------------------------------------------------

check("the history shows the delivery figures", () => {
  const history = functionBody(NOTIF, "notificationHistoryNode");
  for (const key of [
    "notif.colWhen",
    "notif.colTitle",
    "notif.colChannels",
    "notif.colRead",
    "notif.colEmails",
  ]) {
    ok(history.includes(`t("${key}")`), `${key} is a column`);
  }
  ok(/stats\.seen/.test(history) && /stats\.recipients/.test(history), "seen of reached");
});

check("a failed address can be retried, and a notification can be removed", () => {
  const history = functionBody(NOTIF, "notificationHistoryNode");
  ok(/stats\.failed\) > 0/.test(history), "retry only when something failed");
  const retry = functionBody(NOTIF, "retryNotificationEmailsAction");
  ok(retry.includes("/retry-emails"), "the retry endpoint");
  ok(/method: "POST"/.test(retry), "is a post");
  const del = functionBody(NOTIF, "deleteNotificationAction");
  ok(/method: "DELETE"/.test(del), "the delete is a real delete");
  ok(/appConfirm\(/.test(del), "asked first");
});

check("a row opens every account and every address", () => {
  const detail = functionBody(NOTIF, "showNotificationDetail");
  ok(detail.includes("detail.accounts"), "the accounts");
  ok(detail.includes("detail.emails"), "the mail queue");
  ok(detail.includes('t("notif.detailUnread")'), "who has not read it");
  ok(detail.includes("lastError"), "and the last error of an address");
  ok(/openModal\(/.test(detail), "in the shared modal");
  const history = functionBody(NOTIF, "notificationHistoryNode");
  ok(/showNotificationDetail\(row\)/.test(history), "reached by clicking a row");
});

check("a half-written announcement survives leaving the tab", () => {
  ok(/let notificationDraft = null;/.test(WORKPAGE), "one draft for the session");
  const state = functionBody(NOTIF, "notificationDraftState");
  ok(/if \(!notificationDraft\)/.test(state), "created once");
  ok(/return notificationDraft;/.test(state), "and reused after that");
});

// ---------------------------------------------------------------------------
// The message is formatted, not a wall of text
// ---------------------------------------------------------------------------

check("the message is a formatting box, not a plain textarea", () => {
  const compose = functionBody(NOTIF, "notificationComposeNode");
  ok(compose.includes("notificationEditorNode(draft"), "the composer uses the rich editor");
  ok(!/textarea\(/.test(NOTIF), "no plain textarea is left in the tab");
  const editor = functionBody(NOTIF, "notificationEditorNode");
  ok(/contenteditable: "true"/.test(editor), "an editable box");
  ok(/class: "notif-toolbar"/.test(editor), "with a toolbar");
  ok(/NOTIFICATION_FORMAT_BUTTONS/.test(editor), "whose buttons are the commands");
  ok(
    /document\.execCommand/.test(functionBody(NOTIF, "notificationApplyFormat")),
    "applied with execCommand"
  );
  for (const command of [
    "bold",
    "italic",
    "underline",
    "strikeThrough",
    "insertUnorderedList",
    "insertOrderedList",
    "createLink",
    "removeFormat",
  ]) {
    ok(NOTIF.includes(`command: "${command}"`), `${command} is offered`);
  }
});

check("what is sent is the formatted message, and empty markup is not a message", () => {
  const payload = functionBody(NOTIF, "notificationPayload");
  ok(
    /body: String\(draft\.body \|\| ""\)\.trim\(\)/.test(payload),
    "the editor's HTML travels as body"
  );
  const problem = functionBody(NOTIF, "notificationProblem");
  ok(
    /notificationPlainText\(payload\.body\)/.test(problem),
    "the emptiness check reads the words, not the markup"
  );
  const compose = functionBody(NOTIF, "notificationComposeNode");
  ok(
    /notificationPlainText\(draft\.body\)\.length/.test(compose),
    "the counter counts the words the broker will read"
  );
  ok(compose.includes("NOTIFICATION_BODY_LIMIT"), "and shows the limit");
});

check("a pasted message is cleaned before it goes into the box", () => {
  const editor = functionBody(NOTIF, "notificationEditorNode");
  ok(editor.includes('addEventListener("paste"'), "paste is handled");
  ok(
    /notificationSanitizeHtml\(html, \{ keepLinks: true \}\)/.test(editor),
    "the pasted markup goes through the same allowlist"
  );
  ok(/insertText/.test(editor), "and plain text is the fallback");
});

check("a link is inserted through the app's own dialog", () => {
  const link = functionBody(NOTIF, "openNotificationLinkDialog");
  ok(/openModal\(/.test(link), "the app's modal, not a browser prompt");
  ok(/notificationSafeHref\(candidate\)/.test(link), "the address is checked first");
  ok(/createLink/.test(link), "the selection becomes the link");
  ok(/restoreRange\(\)/.test(link), "the selection survives the dialog");
  ok(/notif\.linkInvalid/.test(link), "and a refused address is explained");
});

check("the words chosen for a link survive the dialog taking the focus", () => {
  const editor = functionBody(NOTIF, "notificationEditorNode");
  // The browser empties the selection as the link dialog takes the focus, so a
  // collapsed caret was being saved over the office's selection - the address
  // then landed at the start of the message instead of linking the words.
  ok(
    /const rememberRange = \(\) => \{\n\s+if \(document\.activeElement !== editor\) return;/.test(
      editor
    ),
    "a selection is only remembered while the box is the one being edited"
  );
  ok(
    /addEventListener\("keyup", \(\) => \{\n\s+rememberRange\(\);/.test(editor),
    "a keyboard selection (shift+arrows) is remembered too"
  );
  ok(
    /addEventListener\("mouseup", \(\) => \{\n\s+rememberRange\(\);/.test(editor),
    "and a mouse selection is"
  );
  ok(
    !/addEventListener\("(blur|focus)", rememberRange\)/.test(editor),
    "neither focus nor blur overwrites it"
  );
});

check("the detail window shows the formatted message, sanitized", () => {
  const detail = functionBody(NOTIF, "showNotificationDetail");
  ok(/notificationBodyHtml\(item\)/.test(detail), "the same helper the cards use");
  ok(/messageBody\.innerHTML =/.test(detail), "painted as markup");
});

// ---------------------------------------------------------------------------
// Look
// ---------------------------------------------------------------------------

check("the compose form and the history have their own styles", () => {
  for (const selector of [
    ".notif-compose",
    ".notif-grid",
    ".notif-picker-list",
    ".notif-actions",
    ".notif-history-empty",
    ".notif-detail",
  ]) {
    ok(ruleBody(CSS, selector), `${selector} is styled`);
  }
  ok(/grid-column: 1 \/ -1/.test(ruleBody(CSS, ".notif-field-wide")), "wide fields span");
  ok(
    /@media \(max-width: 900px\)/.test(CSS),
    "the grid folds to one column on a narrow window"
  );
});

check("the formatting box looks like one control", () => {
  for (const selector of [".notif-editor", ".notif-toolbar", ".notif-tool"]) {
    ok(ruleBody(CSS, selector), `${selector} is styled`);
  }
  ok(
    /\.notif-tool\[aria-pressed="true"\]/.test(CSS),
    "a command that is on is marked"
  );
  ok(
    /\.notif-editor\.is-empty::before/.test(CSS),
    "the placeholder is a pseudo-element, not text in the box"
  );
});

// ---------------------------------------------------------------------------
// Every string exists in both languages
// ---------------------------------------------------------------------------

check("the tab's strings exist in Bulgarian and English", () => {
  // Only the dictionary literal is executed: the rest of common.js expects a
  // browser, and nothing here needs it.
  const start = COMMON.indexOf("const I18N = {");
  const end = COMMON.indexOf("\n};", start);
  ok(start >= 0 && end > start, "the I18N literal was found");
  const CTX = { console };
  vm.createContext(CTX);
  vm.runInContext(`${COMMON.slice(start, end + 3)}\n;this.__I18N = I18N;`, CTX, {
    filename: "common.js",
  });
  const I18N = CTX.__I18N;

  const keys = new Set();
  for (const match of NOTIF.matchAll(/\bt\(\s*"((?:notif|nav)\.[^"]+)"/g)) {
    keys.add(match[1]);
  }
  // The toolbar keeps its captions as data (`label: "notif.fmtBold"`), so they
  // are collected here as well - a tooltip nobody translated is a bug too.
  for (const match of NOTIF.matchAll(/label: "((?:notif|nav)\.[^"]+)"/g)) {
    keys.add(match[1]);
  }
  ok(keys.size > 40, `found only ${keys.size} keys - did the section change?`);
  for (const lang of ["bg", "en"]) {
    const missing = [...keys].filter((key) => I18N[lang][key] === undefined);
    ok(missing.length === 0, `${lang} is missing: ${missing.join(", ")}`);
  }
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exitCode = 1;
