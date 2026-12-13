"use strict";

// Node test for the AddInsurance form draft: what the worker typed survives
// leaving and reopening the same form, without ever moving to another policy.
//
// AddInsurance.js is a whole page (DOM, sockets), so the paths are checked on
// the REAL source, the way the other UI tests in this suite do.
//
// Run with:  node test/client/formDraft.test.cjs   (or: npm test)

const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..", "..");
const FORM = fs
  .readFileSync(path.join(ROOT, "renderer/AddInsurance/AddInsurance.js"), "utf8")
  .replace(/\r\n/g, "\n");

let passed = 0;
let failed = 0;
function check(name, fn) {
  try {
    fn();
    passed++;
    console.log("  PASS  " + name);
  } catch (err) {
    failed++;
    console.log("  FAIL  " + name + "  -> " + ((err && err.message) || err));
  }
}
function ok(cond, msg) {
  if (!cond) throw new Error(msg || "expected truthy");
}

/** The body of one function, found by matching braces. */
function fnBody(source, name) {
  const start = source.indexOf(`function ${name}(`);
  ok(start >= 0, `function ${name} not found`);
  let depth = 0;
  for (let i = source.indexOf("{", start); i < source.length; i += 1) {
    if (source[i] === "{") depth += 1;
    else if (source[i] === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`function ${name} is not closed`);
}

check("a draft belongs to one policy, never to 'the form'", () => {
  ok(
    FORM.includes('const FORM_DRAFT_PREFIX = "addInsuranceDraft:";'),
    "the draft namespace exists"
  );
  ok(
    FORM.includes("if (AUTO_SAVE) return null;"),
    "the portal auto-save never restores a draft"
  );
  ok(
    FORM.includes("return `${FORM_DRAFT_PREFIX}request:${PendingRequest.id}`;"),
    "a request has its own key"
  );
  ok(
    FORM.includes("return `${FORM_DRAFT_PREFIX}email:${PendingEmail.messageId}`;"),
    "so does an email"
  );
  ok(
    FORM.includes("return `${FORM_DRAFT_PREFIX}walkin`;"),
    "and the walk-in has one of its own"
  );
});

check("every input, the ticks and the reply are saved", () => {
  const collect = fnBody(FORM, "collectFormDraft");
  ok(collect.includes("for (const input of FormInputArray)"), "the form's inputs");
  ok(
    collect.includes('input.type === "checkbox" ? input.checked === true'),
    "ticks keep their state"
  );
  ok(collect.includes("String(input.value || \"\")"), "text and selects keep theirs");
  ok(collect.includes("reply: ReplyInput"), "the reply box too");
  ok(collect.includes("savedAt: Date.now()"), "and the moment it was saved");
});

check("a draft only saves after it has been restored, and on a debounce", () => {
  const save = fnBody(FORM, "persistFormDraft");
  ok(
    save.includes("if (!draftReady || !FormDraftKey || draftSuppressed) return;"),
    "not during setup, and never after a saved policy"
  );
  ok(save.includes("localStorage.setItem(FormDraftKey"), "in localStorage");
  const schedule = fnBody(FORM, "scheduleDraftSave");
  ok(schedule.includes("setTimeout"), "one write per burst of typing");
  ok(schedule.includes("300"), "after a short pause");
  ok(
    schedule.includes("if (!draftReady || !FormDraftKey || draftSuppressed) return;"),
    "same guard"
  );
});

check("the files live in IndexedDB, with a bound", () => {
  ok(
    FORM.includes('const FORM_DRAFT_DB = "insurance-form-drafts";'),
    "a dedicated database"
  );
  ok(
    FORM.includes("const FORM_DRAFT_FILES_MAX_BYTES = 25 * 1024 * 1024;"),
    "a size bound"
  );
  ok(FORM.includes("indexedDB.open(FORM_DRAFT_DB, 1)"), "IndexedDB is opened");
  ok(FORM.includes('{ keyPath: "key" }'), "one record per policy");
  const saveFiles = fnBody(FORM, "saveFormDraftFiles");
  ok(saveFiles.includes("bytes > FORM_DRAFT_FILES_MAX_BYTES"), "big sets are skipped");
  ok(saveFiles.includes("store.put({ key, savedAt: Date.now(), files: stored })"), "stored");
  ok(fnBody(FORM, "loadFormDraftFiles").includes("store.get(key)"), "read back");
  ok(
    fnBody(FORM, "clearFormDraftFiles").includes("store.delete(key)"),
    "and removed with the draft"
  );
  const restoreFiles = fnBody(FORM, "restoreFormDraftFiles");
  ok(restoreFiles.includes("loadFormDraftFiles(FormDraftKey)"), "restored with it");
  ok(
    restoreFiles.includes("const seen = new Set(droppedFiles.map"),
    "without duplicating a file the watcher already attached"
  );
  ok(
    restoreFiles.includes("draftFilesSignature = draftFilesKey(droppedFiles)"),
    "and without writing the same set straight back"
  );
});

check("the draft is put back over the pre-fills, after the portal baseline", () => {
  const restore = fnBody(FORM, "restoreFormDraftFields");
  ok(restore.includes("localStorage.getItem(FormDraftKey)"), "the stored draft is read");
  ok(restore.includes('input.tagName === "SELECT"'), "a select takes a value it offers");
  ok(restore.includes('input.type === "checkbox"'), "a tick is restored");
  ok(
    restore.includes('input.value = value == null ? "" : String(value)'),
    "an empty value really empties the field"
  );
  ok(restore.includes("ReplyInput.value = draft.reply"), "the reply is restored");

  const initAt = FORM.indexOf("configureWalkInMode();");
  ok(initAt > 0, "the initialization block is found");
  const init = FORM.slice(initAt);
  const switchAt = init.indexOf("setupBulinsSwitch();");
  const restoreAt = init.indexOf("restoreFormDraft();");
  const emailAt = init.indexOf("setupEmailSocket();");
  ok(switchAt >= 0, "the portal baseline is taken");
  ok(
    switchAt < restoreAt,
    "the draft is restored AFTER it, so it is sent to the portal again"
  );
  ok(restoreAt < emailAt, "and before the live sockets/watcher start");
  ok(init.includes("pruneFormDrafts();"), "old drafts are cleaned up on load");
});

check("typing, clearing and leaving all keep the draft in step", () => {
  const initAt = FORM.indexOf("configureWalkInMode();");
  const init = FORM.slice(initAt);
  ok(
    init.includes('InsuranceForm.addEventListener("input", scheduleDraftSave);'),
    "typing schedules a save"
  );
  ok(
    init.includes('InsuranceForm.addEventListener("change", scheduleDraftSave);'),
    "selects and ticks too"
  );
  ok(
    init.includes('ReplyInput.addEventListener("input", scheduleDraftSave);'),
    "the reply box too"
  );

  const pagehide = FORM.slice(FORM.indexOf('window.addEventListener("pagehide"'));
  ok(pagehide.includes("persistFormDraft();"), "the last keystroke is flushed on the way out");

  const clear = fnBody(FORM, "clearFormDraft");
  ok(clear.includes("localStorage.removeItem(FormDraftKey)"), "Clear drops the values");
  ok(clear.includes("clearFormDraftFiles(FormDraftKey)"), "and the files");

  const clearAt = FORM.indexOf("  clearForm();\n  // Clear means");
  ok(clearAt > 0, "the Clear button empties the form");
  ok(
    FORM.slice(clearAt, clearAt + 160).includes("clearFormDraft();"),
    "and the draft goes with it"
  );

  const savedAt = FORM.indexOf("clearPendingEmail();\n      // The policy exists");
  ok(savedAt > 0, "the successful save is found");
  ok(
    FORM.slice(savedAt, savedAt + 220).includes("clearFormDraft(true);"),
    "a saved or queued policy ends its draft for good"
  );
});

check("what the portal and the PDFs wrote is part of the draft", () => {
  ok(
    fnBody(FORM, "applyBulinsResult").includes("scheduleDraftSave();"),
    "a portal result is saved"
  );
  ok(
    fnBody(FORM, "applyBulinsPrefill").includes("scheduleDraftSave();"),
    "a portal/scan prefill is saved"
  );
  ok(
    fnBody(FORM, "applyPdfFields").includes("scheduleDraftSave();"),
    "a PDF value is saved"
  );
  ok(
    fnBody(FORM, "renderDroppedFiles").includes("scheduleDraftFilesSave();"),
    "an attached file is saved"
  );
});

console.log(`\nformDraft: ${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);

