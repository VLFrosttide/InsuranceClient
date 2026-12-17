"use strict";

// Node test for the broker API credentials modal (admin-only, Brokers tab).
//
// The broker machine API stores only a key's SHA-256 hash, so the plaintext is
// shown once, right after the POST that creates it. The modal gives an admin:
//
//   * the broker's keys (label + prefix, scopes, status, last use, created) and
//     a Revoke button (DELETE /brokers/:id/api-keys/:keyId),
//   * an "issue a new key" form (label, scopes, optional expiry, hidePrices)
//     whose response is shown once with a Copy button and never re-fetchable,
//   * the IP allowlist (default deny) with register/revoke
//     (POST/DELETE /brokers/:id/api-ips),
//   * the collapsed audit trail (GET /brokers/:id/api-events?limit=100).
//
// The pure helpers (status, scopes, payloads, status node) are the REAL
// functions cut out of renderer/WorkPage/WorkPage.js and run in a vm with `el` /
// `t` / `fmt` stubbed; the wiring and translations are checked in the sources,
// like the other WorkPage tests do.
//
// Run with:  node test/client/brokerApiUi.test.cjs   (or: npm test)

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.join(__dirname, "..", "..");
const WORKPAGE_JS = path.join(ROOT, "renderer", "WorkPage", "WorkPage.js");
const WORKPAGE_CSS = path.join(ROOT, "renderer", "WorkPage", "WorkPage.css");
const COMMON_JS = path.join(ROOT, "renderer", "common.js");
const source = fs.readFileSync(WORKPAGE_JS, "utf8");
const css = fs.readFileSync(WORKPAGE_CSS, "utf8");
const common = fs.readFileSync(COMMON_JS, "utf8");

// One function, from its first line to the first "}" at column 0 (CRLF file).
function cutFunction(marker) {
  const start = source.indexOf(marker);
  if (start === -1) {
    console.error("Could not find in WorkPage.js: " + marker);
    process.exit(1);
  }
  const tail = source.slice(start);
  const closing = /\r?\n}\r?\n/.exec(tail);
  if (!closing) {
    console.error("Could not find the end of " + marker);
    process.exit(1);
  }
  return tail.slice(0, closing.index + closing[0].length);
}

// The scope constants, cut out of the source so the test runs the real lists.
function cutConstants() {
  const start = source.indexOf("const BROKER_API_SCOPES = [");
  const defaults = source.indexOf("const BROKER_API_DEFAULT_SCOPES = [");
  const end = source.indexOf("];", defaults) + 2;
  if (start === -1 || defaults === -1 || end <= defaults) {
    console.error("Could not find the BROKER_API scope constants");
    process.exit(1);
  }
  return source.slice(start, end);
}

// --- fake DOM just rich enough for brokerApiStatusNode ------------------------
function makeNode(tag, text, attrs) {
  const node = {
    tag,
    text: text === undefined || text === null ? "" : String(text),
    children: [],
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
  return node;
}

const CTX = {
  console,
  el: makeNode,
  t: (key) =>
    ({
      brokerApiKeyExpiresOn: "expires {date}",
      brokerApiKeyRevokedOn: "revoked {date} by {user}",
    })[key] || `T:${key}`,
  fmt: (text, vars) =>
    String(text).replace(/\{(\w+)\}/g, (m, k) =>
      vars && vars[k] !== undefined ? String(vars[k]) : m
    ),
  formatDateTime: (v) => `DT:${v}`,
  formatDateOnly: (v) => `D:${v}`,
};
vm.createContext(CTX);
vm.runInContext(
  cutConstants() +
    "\n" +
    [
      "function brokerApiStatus(entry, now = Date.now()) {",
      "function brokerApiScopes(key) {",
      "function brokerApiScopesText(key) {",
      "function brokerApiKeyPayload(options) {",
      "function brokerApiIpPayload(options) {",
      "function brokerApiKeyLabel(key) {",
      "function brokerApiExpiryDate(value) {",
      "function brokerApiKeyEditPayload(options) {",
      "function brokerApiStatusNode(entry) {",
    ]
      .map(cutFunction)
      .join("\n"),
  CTX,
  { filename: "WorkPage.js#brokerApi" }
);
const {
  brokerApiStatus,
  brokerApiScopes,
  brokerApiScopesText,
  brokerApiKeyPayload,
  brokerApiIpPayload,
  brokerApiKeyLabel,
  brokerApiExpiryDate,
  brokerApiKeyEditPayload,
  brokerApiStatusNode,
} = CTX;
// `const` declarations stay lexical in a vm script, so read the two lists back
// through the context instead of off the context object.
const [BROKER_API_SCOPES, BROKER_API_DEFAULT_SCOPES] = vm.runInContext(
  "[BROKER_API_SCOPES, BROKER_API_DEFAULT_SCOPES]",
  CTX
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
function eq(actual, expected, label) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${label}: expected ${e}, got ${a}`);
}
function ok(value, label) {
  if (!value) throw new Error(label || "expected a truthy value");
}
// Every text inside a rendered node, in document order.
function textOf(node) {
  return node.text + (node.children || []).map(textOf).join(" | ");
}

const NOW = Date.UTC(2026, 11, 15, 12, 0, 0);

console.log("Brokers tab - broker API credentials modal");

check("the scope lists mirror the server's ALLOWED_SCOPES / DEFAULT_SCOPES", () => {
  eq(
    Array.from(BROKER_API_SCOPES),
    [
      "insurance-requests:read",
      "insurance-requests:write",
      "insurance-requests:express",
      "annulment-requests:read",
      "annulment-requests:write",
      "blancs:read",
      "order-types:read",
      "balance:read",
    ],
    "allowed scopes"
  );
  eq(
    Array.from(BROKER_API_DEFAULT_SCOPES),
    [
      "insurance-requests:read",
      "insurance-requests:write",
      "blancs:read",
      "order-types:read",
    ],
    "default scopes"
  );
  for (const scope of BROKER_API_DEFAULT_SCOPES) {
    ok(BROKER_API_SCOPES.includes(scope), scope + " is also allowed");
  }
  ok(
    !BROKER_API_DEFAULT_SCOPES.includes("insurance-requests:express"),
    "express is opt-in"
  );
  ok(
    !BROKER_API_DEFAULT_SCOPES.includes("annulment-requests:write"),
    "annulment writes are opt-in"
  );
});

check("status: revoked wins, then an expiry that has passed", () => {
  eq(brokerApiStatus({}, NOW), "active", "fresh key");
  eq(
    brokerApiStatus({ RevokedAt: "2026-12-01T00:00:00.000Z" }, NOW),
    "revoked",
    "RevokedAt"
  );
  eq(brokerApiStatus({ revoked: true }, NOW), "revoked", "revoked flag");
  eq(
    brokerApiStatus(
      { revoked: true, ExpiresAt: "2030-01-01T00:00:00.000Z" },
      NOW
    ),
    "revoked",
    "revoked beats a future expiry"
  );
  eq(
    brokerApiStatus({ ExpiresAt: "2026-12-14T23:59:59.000Z" }, NOW),
    "expired",
    "past expiry"
  );
  eq(
    brokerApiStatus({ ExpiresAt: "2026-12-16T00:00:00.000Z" }, NOW),
    "active",
    "future expiry"
  );
  eq(
    brokerApiStatus({ ExpiresAt: "not a date" }, NOW),
    "active",
    "an unreadable expiry never hides a key"
  );
});

check("scopes are read from the stored column and from the POST shape", () => {
  eq(
    brokerApiScopes({ Scopes: "insurance-requests:read, blancs:read" }),
    ["insurance-requests:read", "blancs:read"],
    "comma-separated column, trimmed"
  );
  eq(
    brokerApiScopes({ scopes: ["blancs:read"] }),
    ["blancs:read"],
    "array shape"
  );
  eq(brokerApiScopes({}), [], "no scopes");
  eq(brokerApiScopesText({ Scopes: "a,b" }), "a, b", "joined text");
  eq(brokerApiScopesText({}), "—", "dash when empty");
});

check("the key payload trims, drops unknown scopes and leaves an empty expiry out", () => {
  eq(
    brokerApiKeyPayload({
      label: "  Broker server  ",
      scopes: ["blancs:read", "bogus:scope", "blancs:read"],
      expiresAt: "2027-01-31",
      hidePrices: true,
    }),
    {
      label: "Broker server",
      hidePrices: true,
      scopes: ["blancs:read", "blancs:read"],
      expiresAt: "2027-01-31",
    },
    "label trimmed, unknown scope dropped, expiry kept"
  );
  eq(
    brokerApiKeyPayload({
      label: "",
      scopes: [],
      expiresAt: "",
      hidePrices: false,
    }),
    { label: "", hidePrices: false },
    "no scopes -> the server's defaults apply; no expiry"
  );
  eq(
    brokerApiKeyPayload({ scopes: ["bogus:scope"] }),
    { label: "", hidePrices: false },
    "only unknown scopes -> defaults again"
  );
  eq(
    brokerApiKeyPayload({ hidePrices: "yes" }),
    { label: "", hidePrices: true },
    "hidePrices is a boolean"
  );
});

check("the IP payload trims and sends apiKeyId only when it is a real key id", () => {
  eq(
    brokerApiIpPayload({
      cidr: " 203.0.113.10/32 ",
      label: " prod ",
      apiKeyId: "",
    }),
    { cidr: "203.0.113.10/32", label: "prod" },
    "all keys (no apiKeyId)"
  );
  eq(
    brokerApiIpPayload({ cidr: "10.0.0.0/8", apiKeyId: "7" }),
    { cidr: "10.0.0.0/8", label: "", apiKeyId: 7 },
    "tied to one key"
  );
  eq(
    brokerApiIpPayload({ cidr: "10.0.0.0/8", apiKeyId: "abc" }),
    { cidr: "10.0.0.0/8", label: "" },
    "a junk key id is left out"
  );
});

check("the key name falls back to the prefix, then the id", () => {
  eq(
    brokerApiKeyLabel({ Label: " Pilot ", KeyPrefix: "brapi_abc123" }),
    "Pilot",
    "label"
  );
  eq(
    brokerApiKeyLabel({ Label: "", KeyPrefix: "brapi_abc123" }),
    "brapi_abc123",
    "prefix"
  );
  eq(brokerApiKeyLabel({ id: 9 }), "#9", "id");
});

check("the edit payload always carries the expiry and keeps the ticked scopes", () => {
  eq(
    brokerApiKeyEditPayload({
      label: "  Broker server ",
      scopes: ["insurance-requests:read", "bogus:scope", "blancs:read"],
      expiresAt: "2027-01-31",
      hidePrices: true,
    }),
    {
      label: "Broker server",
      hidePrices: true,
      expiresAt: "2027-01-31",
      scopes: ["insurance-requests:read", "blancs:read"],
    },
    "label trimmed, unknown scope dropped, expiry kept"
  );
  eq(
    brokerApiKeyEditPayload({ label: "", scopes: [], expiresAt: "", hidePrices: false }),
    { label: "", hidePrices: false, expiresAt: "" },
    "an empty expiry is sent so it can be cleared; no scopes leaves them alone"
  );
  eq(
    brokerApiKeyEditPayload({ scopes: ["bogus:scope"], expiresAt: null }),
    { label: "", hidePrices: false, expiresAt: "" },
    "only unknown scopes -> scopes left out"
  );
});

check("a stored expiry becomes the day the date field expects", () => {
  eq(
    brokerApiExpiryDate("2026-12-31T21:59:59.000Z"),
    "2026-12-31",
    "ISO string keeps its day"
  );
  eq(brokerApiExpiryDate("2026-12-31 23:59:59"), "2026-12-31", "MySQL datetime");
  eq(brokerApiExpiryDate(null), "", "no expiry");
  eq(brokerApiExpiryDate("not a date"), "", "junk is empty, never a bad date");
  eq(
    vm.runInContext("brokerApiExpiryDate(new Date(2026, 11, 31))", CTX),
    "2026-12-31",
    "a Date is read in local time, so the day never shifts"
  );
});

check("the status pill explains a revoked key and an expiry", () => {
  const active = brokerApiStatusNode({});
  eq(active.children[0].text, "T:brokerApiActive", "active text");
  eq(active.children[0].className, "api-status is-active", "active class");
  eq(active.children.length, 1, "no detail line without an expiry");

  const expiring = brokerApiStatusNode({
    ExpiresAt: "2026-12-31T00:00:00.000Z",
  });
  eq(expiring.children.length, 2, "expiry detail line");
  ok(textOf(expiring).includes("expires "), "expiry label translated");
  ok(textOf(expiring).includes("D:2026-12-31"), "expiry date formatted");

  const revoked = brokerApiStatusNode({
    RevokedAt: "2026-12-01T00:00:00.000Z",
    RevokedBy: "admin",
  });
  eq(revoked.children[0].className, "api-status is-revoked", "revoked class");
  ok(textOf(revoked).includes("T:brokerApiRevoked"), "revoked label");
  ok(textOf(revoked).includes("admin"), "who revoked it");
  ok(
    textOf(revoked).includes("DT:2026-12-01T00:00:00.000Z"),
    "when it was revoked"
  );
});

check("the row action is admin-only and opens the modal", () => {
  const start = source.indexOf("...(isAdmin");
  ok(start >= 0, "admin-only action block");
  const block = source.slice(start, start + 1800);
  ok(
    block.includes('label: t("brokerApiKeys")') &&
      block.includes("onClick: (broker) => brokerApiView(broker)"),
    "API keys action sits with the admin actions"
  );
  const fn = cutFunction("async function brokerApiView(broker) {");
  ok(
    fn.includes('if (userRole !== "1") return;'),
    "the modal refuses a non-admin before any request"
  );
  ok(
    fn.includes("openModal(title, holder)"),
    "the modal opens with the manager node"
  );
});

check("the modal calls the admin routes and keeps the plaintext once-only", () => {
  const fn = cutFunction("async function brokerApiView(broker) {");
  ok(fn.includes("`/brokers/${brokerId}/api-keys`"), "GET/POST keys");
  ok(fn.includes("`/brokers/${brokerId}/api-ips`"), "GET ips");
  ok(
    fn.includes("`/brokers/${brokerId}/api-events?limit=100`"),
    "events (limit 100)"
  );
  ok(
    fn.includes("`/brokers/${brokerId}/api-keys/${key.id}`") &&
      fn.includes('method: "DELETE"'),
    "revoking a key"
  );
  ok(
    fn.includes("`/brokers/${brokerId}/api-keys/${key.id}?purge=1`") &&
      fn.includes("brokerApiDeleteKeyConfirm"),
    "deleting a key for good asks first and purges the row"
  );
  ok(fn.includes("`/brokers/${brokerId}/api-ips/${ip.id}`"), "revoking an IP");
  ok(
    fn.includes("appConfirm(") && fn.includes("brokerApiRevokeKeyConfirm"),
    "a revoke asks first"
  );
  // The plaintext comes only from the POST response in the form.
  const form = cutFunction("function brokerApiKeyForm(brokerId, onIssued) {");
  ok(
    form.includes("(data && data.apiKey)"),
    "the created key is read from the POST response"
  );
  ok(form.includes("await onIssued("), "and handed to the modal");
  eq(
    (source.match(/revealedKey = \{/g) || []).length,
    1,
    "only the create callback stores a plaintext key"
  );
  ok(
    !/\.apiKeys[\s\S]{0,200}revealedKey/.test(fn),
    "the list response never becomes the reveal"
  );
  ok(
    fn.includes("Modal.scrollTop = 0"),
    "the reveal box at the top of the modal is scrolled into view after issuing"
  );
  ok(
    form.includes("brokerApiKeyPayload({"),
    "the form builds its body with brokerApiKeyPayload"
  );
  const ipForm = cutFunction("function brokerApiIpForm(brokerId, keys, onAdded) {");
  ok(
    ipForm.includes("brokerApiIpPayload({"),
    "the IP form builds its body with brokerApiIpPayload"
  );
  ok(ipForm.includes("brokerApiIpKeyAll"), "the key select offers 'all keys'");
});

check("a key can be edited: scopes trimmed, expiry and prices updated", () => {
  const edit = cutFunction(
    "function brokerApiKeyEditForm(brokerId, key, onSaved, onCancel) {"
  );
  ok(
    edit.includes("`/brokers/${brokerId}/api-keys/${key.id}`") &&
      edit.includes('method: "PATCH"'),
    "the edit form PATCHes the key"
  );
  ok(
    edit.includes("brokerApiKeyEditPayload({"),
    "and builds its body with brokerApiKeyEditPayload"
  );
  ok(
    edit.includes("brokerApiScopes(key)") &&
      edit.includes("current.includes(scope)"),
    "the scope pills start ticked with what the key has now"
  );
  ok(
    edit.includes('toast(t("brokerApiNoScopes"), "error")') &&
      edit.includes("scopes.length === 0"),
    "a key with no permission left is refused before the request"
  );
  ok(
    edit.includes("expiresInput.rejected") &&
      edit.includes('toast(t("err.brokerApiExpires"), "error")'),
    "an unreadable expiry is refused instead of clearing it"
  );
  ok(
    edit.includes("brokerApiExpiryDate(key.ExpiresAt)"),
    "the expiry field opens on the key's own day"
  );
  ok(
    edit.includes("onCancel") && edit.includes('t("confirmCancel")'),
    "with a cancel button that closes the form"
  );
  ok(
    !/revealedKey|\.key\b|data\.key\b/.test(edit.replace(/key\.id/g, "")),
    "the plaintext is never touched by an edit"
  );

  const fn = cutFunction("async function brokerApiView(broker) {");
  ok(
    fn.includes("editingKey = null;") && fn.includes("let editingKey"),
    "the modal keeps the key being edited"
  );
  ok(
    fn.includes("brokerApiKeysTable(keys, {") &&
      fn.includes("onEdit: editKey") &&
      fn.includes("onRevoke: revokeKey") &&
      fn.includes("onDelete: deleteKey"),
    "the row actions are wired to edit, revoke and delete"
  );
  ok(
    fn.includes("brokerApiKeyEditForm(") && fn.includes("api-key-edit-box"),
    "the edit form is rendered in its own box"
  );
  ok(
    fn.includes("if (editingKey)") && fn.includes("brokerApiEditSavedToast"),
    "saving closes the form, toasts and refreshes"
  );
});

check("the reveal box is the only place the plaintext is shown, with a copy button", () => {
  const reveal = cutFunction(
    "function brokerApiRevealNode(revealed, onDismiss) {"
  );
  ok(
    reveal.includes('class: "api-key-plaintext"'),
    "the key is rendered in its own code box"
  );
  ok(reveal.includes('t("brokerApiRevealTitle")'), "titled 'shown once'");
  ok(reveal.includes('t("brokerApiCopy")'), "Copy button");
  ok(reveal.includes("copyBrokerApiKey(revealed.key)"), "copies the plaintext");
  const copy = cutFunction("function copyBrokerApiKey(text) {");
  ok(copy.includes("navigator.clipboard.writeText"), "uses the clipboard API");
  ok(
    copy.includes('document.execCommand("copy")'),
    "falls back on file:// pages"
  );
});

check("tables and forms are drawn from the existing helpers", () => {
  const keysTable = cutFunction(
    "function brokerApiKeysTable(keys, handlers) {"
  );
  ok(keysTable.includes("renderTable("), "keys table via renderTable");
  ok(keysTable.includes('t("brokerApiRevoke")'), "revoke action");
  ok(
    keysTable.includes('t("brokerApiEdit")') && keysTable.includes("act.onEdit"),
    "edit action"
  );
  ok(
    keysTable.includes('t("brokerApiDelete")') &&
      keysTable.includes("act.onDelete"),
    "delete action"
  );
  ok(
    keysTable.includes('brokerApiStatus(k) === "revoked"') &&
      keysTable.includes("return [erase]"),
    "a revoked key offers only Delete (it cannot be revoked or edited again)"
  );
  ok(
    /if \(brokerApiStatus\(k\) === "revoked"\) return \[erase\];\s*return \[\s*\{[\s\S]*brokerApiEdit[\s\S]*brokerApiRevoke[\s\S]*erase,/.test(
      keysTable
    ),
    "a live key offers Edit, Revoke and Delete"
  );
  const ipsTable = cutFunction(
    "function brokerApiIpsTable(ips, keys, onRevoke) {"
  );
  ok(
    ipsTable.includes('t("brokerApiIpKeyAll")'),
    "IPs with no key id show 'all keys'"
  );
  ok(ipsTable.includes("renderTable("), "IPs table via renderTable");
  const eventsNode = cutFunction(
    "function brokerApiEventsNode(events, eventsError) {"
  );
  ok(eventsNode.includes('el("details"'), "the activity log is collapsed");
  ok(eventsNode.includes('el("summary"'), "with a summary line");
});

check("the styles exist for the reveal box, status pills and the wider modal", () => {
  ok(/\.api-key-reveal\s*\{/.test(css), ".api-key-reveal");
  ok(/\.api-key-edit-box\s*\{/.test(css), ".api-key-edit-box");
  ok(/\.api-key-edit-actions\s*\{/.test(css), ".api-key-edit-actions");
  ok(/\.api-status\.is-revoked\s*\{/.test(css), ".api-status.is-revoked");
  ok(/\.api-status\.is-active\s*\{/.test(css), ".api-status.is-active");
  ok(/\.api-status\.is-expired\s*\{/.test(css), ".api-status.is-expired");
  ok(/#Modal:has\(\.api-manager\)\s*\{/.test(css), "the modal widens for the tables");
  ok(/\.api-scope-list\s*\{/.test(css), ".api-scope-list");
});

check("every new label exists in both dictionaries", () => {
  const keys = [
    "brokerApiKeys",
    "brokerApiTitle",
    "brokerApiHint",
    "brokerApiNoKeys",
    "brokerApiKeyLabel",
    "brokerApiKeyScopes",
    "brokerApiStatus",
    "brokerApiKeyLastUsed",
    "brokerApiKeyCreated",
    "brokerApiKeyNeverUsed",
    "brokerApiKeyRevokedOn",
    "brokerApiKeyExpiresOn",
    "brokerApiActive",
    "brokerApiRevoked",
    "brokerApiExpired",
    "brokerApiNewKey",
    "brokerApiScopesHint",
    "brokerApiExpiresAt",
    "brokerApiExpiresHint",
    "brokerApiHidePrices",
    "brokerApiHidePricesHint",
    "brokerApiIssue",
    "brokerApiKeyCreatedToast",
    "brokerApiRevealTitle",
    "brokerApiRevealHint",
    "brokerApiCopy",
    "brokerApiCopied",
    "brokerApiCopyFailed",
    "brokerApiRevealDismiss",
    "brokerApiRevoke",
    "brokerApiRevokeKeyConfirm",
    "brokerApiRevokedToast",
    "brokerApiEdit",
    "brokerApiDelete",
    "brokerApiEditTitle",
    "brokerApiEditHint",
    "brokerApiEditScopesHint",
    "brokerApiNoScopes",
    "brokerApiSave",
    "brokerApiEditSavedToast",
    "brokerApiDeleteKeyConfirm",
    "brokerApiDeletedToast",
    "brokerApiIps",
    "brokerApiIpsHint",
    "brokerApiIpsEmpty",
    "brokerApiIp",
    "brokerApiIpCidr",
    "brokerApiIpLabel",
    "brokerApiIpLabelPlaceholder",
    "brokerApiIpKey",
    "brokerApiIpKeyAll",
    "brokerApiIpAddedAt",
    "brokerApiIpAdd",
    "brokerApiIpAdded",
    "brokerApiIpRevokeConfirm",
    "brokerApiIpRevokedToast",
    "brokerApiActivity",
    "brokerApiActivityHint",
    "brokerApiActivityEmpty",
    "brokerApiEvent",
    "brokerApiRequest",
    "brokerApiDetail",
    "brokerApiRetry",
  ];
  for (const key of keys) {
    const needle = new RegExp(`\\b${key}:`, "g");
    eq((common.match(needle) || []).length, 2, `${key} exists in EN and BG`);
  }
  for (const key of [
    "err.brokerApiCidr",
    "err.brokerApiExpires",
    "err.brokerApiKeyNotFound",
    "err.brokerApiKeyRevoked",
    "err.brokerApiScopesRequired",
    "err.brokerApiIpNotFound",
  ]) {
    const needle = new RegExp(`"${key}":`, "g");
    eq((common.match(needle) || []).length, 2, `${key} exists in EN and BG`);
  }
});

check("server errors from the key/IP routes are translated", () => {
  ok(
    common.includes(
      '"cidr must be an IP address or CIDR range": "err.brokerApiCidr"'
    ),
    "CIDR refusal"
  );
  ok(
    common.includes('"expiresAt must be a valid date": "err.brokerApiExpires"'),
    "bad expiry"
  );
  ok(
    common.includes(
      '"API key not found for this broker": "err.brokerApiKeyNotFound"'
    ),
    "key not found"
  );
  ok(
    common.includes(
      '"Revoked API key cannot be edited": "err.brokerApiKeyRevoked"'
    ),
    "revoked key cannot be edited"
  );
  ok(
    common.includes(
      '"At least one scope is required": "err.brokerApiScopesRequired"'
    ),
    "a key needs at least one scope"
  );
  ok(
    common.includes('"Registered IP not found": "err.brokerApiIpNotFound"'),
    "IP not found"
  );
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);



