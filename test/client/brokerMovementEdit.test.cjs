"use strict";

// Node test for correcting the money a broker paid - a balance top-up
// ("increase") and a hand-over ("handout") - from the Brokers tab
// (renderer/WorkPage/WorkPage.js).
//
// Those rows record money that was handed over by hand, with no policy behind
// them, so they are corrected on the row itself: the SAME hover pencil ("✎")
// the insurance rows got in the other tabs opens the movement editor. A
// policy-derived row keeps opening the insurance, a retired reduce/adjust row
// stays read-only, and every row keeps its hover-only behaviour (no always
// visible "Edit" that a stray click could open).
//
// The pure type helper is lifted out of the REAL file and run in a vm; the
// action and the editor are checked in the source so a change that drops the
// pencil - or the page it refreshes - fails here loudly instead of silently
// testing nothing.
//
// Run with:  node test/client/brokerMovementEdit.test.cjs   (or: npm test)

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.join(__dirname, "..", "..");
const WORKPAGE_JS = path.join(ROOT, "renderer", "WorkPage", "WorkPage.js");
const COMMON_JS = path.join(ROOT, "renderer", "common.js");
const src = fs.readFileSync(WORKPAGE_JS, "utf8");
const common = fs.readFileSync(COMMON_JS, "utf8");

// --- the type helper, run for real ------------------------------------------
const START_MARKER = "// Movement types the server writes FROM a policy";
const END_MARKER = "// Label for a broker balance movement type";
const start = src.indexOf(START_MARKER);
const end = start < 0 ? -1 : src.indexOf(END_MARKER, start);
if (start < 0 || end < 0) {
  console.error(
    "Could not locate the movement-type helpers in WorkPage.js (moved?)"
  );
  process.exit(1);
}
const helperCtx = { console };
vm.createContext(helperCtx);
vm.runInContext(src.slice(start, end), helperCtx, {
  filename: "WorkPage.js#movementTypes",
});
const { movementIsManualPayment, movementHasInsurance } = helperCtx;
for (const [name, fn] of [
  ["movementIsManualPayment", movementIsManualPayment],
  ["movementHasInsurance", movementHasInsurance],
]) {
  if (typeof fn !== "function") {
    console.error(name + " did not load - block markers changed?");
    process.exit(1);
  }
}

// --- source blocks -----------------------------------------------------------
function block(from, to) {
  const fromIndex = src.indexOf(from);
  if (fromIndex < 0) {
    console.error("Could not find " + from + " in WorkPage.js (moved?)");
    process.exit(1);
  }
  const toIndex = src.indexOf(to, fromIndex + from.length);
  if (toIndex < 0) {
    console.error("Could not find " + to + " in WorkPage.js (moved?)");
    process.exit(1);
  }
  return src.slice(fromIndex, toIndex);
}

// One top-level function, from its first line to the first "}" at column 0.
function cutFunction(marker) {
  const from = src.indexOf(marker);
  if (from < 0) {
    console.error("Could not find " + marker + " in WorkPage.js (moved?)");
    process.exit(1);
  }
  const tail = src.slice(from);
  const closing = /\r?\n\}\r?\n/.exec(tail);
  if (!closing) {
    console.error("Could not find the end of " + marker);
    process.exit(1);
  }
  return tail.slice(0, closing.index + closing[0].length);
}

const historyBlock = block(
  "function renderBrokerHistory(",
  "// Restore a previously soft-deleted broker movement"
);
const actionsBlock = block(
  "const historyActions = (m) => {",
  '// "No." column: renderTable hands a column the row itself'
);
const editorBlock = cutFunction(
  "function brokerHistoryEditForm(broker, movement, page, date, includeDeleted = false) {"
);

// --- tiny assert helpers -----------------------------------------------------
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
function eq(actual, expected, msg) {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error((msg || "values differ") + ` (got ${a}, want ${b})`);
}

console.log("Brokers — correcting a top-up and a hand-over from the history");

// --- which rows are the broker's own money -----------------------------------
check("a top-up and a hand-over are the broker's own payments", () => {
  ok(movementIsManualPayment({ Type: "increase" }), "increase");
  ok(movementIsManualPayment({ Type: "handover" }), "handover");
  ok(movementIsManualPayment({ Type: " HandOver " }), "trimmed, any case");
  ok(movementIsManualPayment({ Type: "INCREASE" }), "upper case");
});

check("a policy-derived or retired row is not a manual payment", () => {
  for (const type of ["policy", "annulment", "deletion", "price_change"]) {
    ok(!movementIsManualPayment({ Type: type }), type);
  }
  // A retired reduce/adjust row is legacy history: it never moves the balance.
  for (const type of ["reduce", "adjust"]) {
    ok(!movementIsManualPayment({ Type: type }), type);
  }
  ok(!movementIsManualPayment({}), "no type");
  ok(!movementIsManualPayment(null), "no movement");
  ok(!movementIsManualPayment(undefined), "undefined");
});

check("the two pictures of a movement never disagree", () => {
  // A policy row keeps its insurance editor; a money row is edited as a
  // movement. A top-up an admin gave a blanc number still opens the policy.
  ok(!movementHasInsurance({ Type: "increase" }), "a top-up has no policy");
  ok(!movementHasInsurance({ Type: "handover" }), "a hand-over has no policy");
  ok(
    movementHasInsurance({
      Type: "increase",
      BlancNumber: "1",
      PolicyBrokerId: 2,
    }),
    "a top-up that resolves to a live policy"
  );
  ok(movementIsManualPayment({ Type: "increase", PolicyBrokerId: 2 }), "still money");
});

// --- the hover pencil in the history ----------------------------------------
check("the broker history offers the hover pencil on a payment row", () => {
  ok(
    actionsBlock.includes(
      '} else if (movementIsManualPayment(m) && userRole === "1")'
    ),
    "a money row, admins only (the server requires an admin)"
  );
  ok(actionsBlock.includes('label: t("editMovement")'), "labelled Edit movement");
  ok(actionsBlock.includes('class: "edit"'), "styled as the edit, not the delete");
  ok(actionsBlock.includes("hover: true"), "it only appears on hover");
  ok(actionsBlock.includes('icon: "✎"'), "the same pencil the insurances use");
  ok(
    actionsBlock.includes(
      "brokerHistoryEditForm(broker, m, page, date, includeDeleted)"
    ),
    "it opens the movement editor for that row"
  );
});

check("a policy row is never opened as a movement", () => {
  // The money branch is an `else if` of the insurance one, so a row can never
  // offer both editors.
  ok(
    actionsBlock.indexOf("if (movementHasInsurance(m))") <
      actionsBlock.indexOf("} else if (movementIsManualPayment(m)"),
    "the insurance branch comes first"
  );
  ok(
    actionsBlock.includes("openInsuranceEditorForRow(m, refreshHistory)"),
    "a policy row still opens the insurance"
  );
});

check("the movement pencil is a hover action, never a plain Edit", () => {
  ok(
    !/rowActions\.push\(\s*\{\s*label: t\("edit"\)/.test(actionsBlock),
    "no always-visible Edit is pushed"
  );
  ok(
    actionsBlock.indexOf("} else if (movementIsManualPayment(m)") <
      actionsBlock.indexOf('if (userRole !== "1") return rowActions;'),
    "the pencil is added before the admin-only delete"
  );
  ok(
    actionsBlock.includes('label: t("deleteMovement")') &&
      actionsBlock.includes('class: "danger"'),
    "the hover delete X is still there"
  );
});

check("saving re-reads the same page of the history", () => {
  ok(
    historyBlock.includes("const refreshHistory = () =>") &&
      historyBlock.includes(
        "brokerHistoryView(broker, page, date, includeDeleted)"
      ),
    "the history refresh keeps the page and the picked day"
  );
});

// --- the editor behind the pencil -------------------------------------------
check("the editor corrects the payment itself", () => {
  ok(editorBlock.includes('key: "amount"'), "the amount");
  ok(editorBlock.includes('key: "reason"'), "the reason");
  ok(editorBlock.includes('key: "author"'), "the author");
  ok(editorBlock.includes('key: "blancNumber"'), "the blanc number");
  ok(
    editorBlock.includes(
      "await api(`/brokers/${broker.id}/history/${movement.id}`, {"
    ) && editorBlock.includes('method: "PATCH"'),
    "one PATCH on the movement"
  );
  ok(
    editorBlock.includes('toast(t("movementUpdated"), "success")'),
    "a confirmation"
  );
  ok(
    editorBlock.includes(
      "brokerHistoryView(broker, page, date, includeDeleted)"
    ),
    "the history is re-read on the same page"
  );
});

check("a hand-over also keeps its recipient, day and clock correctable", () => {
  ok(editorBlock.includes("const isHandover ="), "hand-overs are told apart");
  ok(editorBlock.includes('key: "Recipient"'), "who received the money");
  ok(editorBlock.includes('key: "date"'), "the day and the clock");
  ok(editorBlock.includes('type: "datetime-local"'), "a 24-hour picker");
  ok(editorBlock.includes("payload.time = parts.time"), "the clock is sent");
  ok(editorBlock.includes("payload.TzOffset"), "the offset is sent");
});

check("every payment can be re-dated, not only a hand-over", () => {
  // The editor only opens on a payment row, so the day and clock picker is
  // built for the whole form: a top-up is corrected exactly like a hand-over.
  ok(
    editorBlock.includes(
      'label: isHandover ? t("handoverDate") : t("increaseDate")'
    ),
    "the picker is labelled for the kind of payment"
  );
  ok(
    editorBlock.indexOf("if (isHandover)") <
      editorBlock.indexOf('key: "date"') &&
      editorBlock.indexOf('key: "date"') > editorBlock.indexOf('key: "Recipient"'),
    "the date picker is not inside the hand-over-only block"
  );
  ok(
    editorBlock.includes("if (payload.date)") &&
      !editorBlock.includes("if (isHandover && payload.date)"),
    "the picked day and clock are sent for every payment"
  );
});

check("an increase keeps its type list and cannot become a hand-over", () => {
  // Turning a branch top-up into a hand-over (or back) would move the money
  // between the balance and Cash from Brokers; the server refuses it, so the
  // hand-over form is the only one without a type select.
  ok(editorBlock.includes("if (!isHandover)"), "no type select for a hand-over");
  const listStart = editorBlock.indexOf("const typeOptions = [");
  const listEnd = editorBlock.indexOf("].map((value)", listStart);
  ok(listStart >= 0 && listEnd > listStart, "the selectable types are listed");
  const types = editorBlock.slice(listStart, listEnd);
  ok(types.includes('"increase"'), "a top-up keeps its own type");
  ok(!types.includes('"handover"'), "a hand-over is not one of the types");
});

// --- the strings ------------------------------------------------------------
check("the labels exist in both languages", () => {
  for (const key of ["editMovement", "movementUpdated", "editInsurance"]) {
    eq(
      (common.match(new RegExp(`\\b${key}:`, "g")) || []).length,
      2,
      `${key} in EN and BG`
    );
  }
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);

