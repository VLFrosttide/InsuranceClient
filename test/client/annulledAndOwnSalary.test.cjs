"use strict";

// Tests for the two screens added with the annulment workflow:
//
//   * Admin > "Annulled" - one card per annulment an employee requested, with
//     the tax and the fault decided on the card itself. Deciding posts to
//     /admin/annulments/:blanc; refusing deletes the request.
//   * The "Employees" tab as a WORKER sees it - only their own balance for the
//     month (/payroll/me), with the mistakes that made it up.
//
// The views build DOM and talk to the API, so this file runs the real sections
// of WorkPage.js in a vm against a tiny DOM stub (like employeeSalaries.test.cjs
// does for the admin payroll).
//
// Run with:  node test/client/annulledAndOwnSalary.test.cjs   (or: npm test)

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.join(__dirname, "..", "..");
const WORKPAGE_DIR = path.join(ROOT, "renderer", "WorkPage");
const WORKPAGE = fs.readFileSync(path.join(WORKPAGE_DIR, "WorkPage.js"), "utf8");
const CORE = fs.readFileSync(path.join(WORKPAGE_DIR, "salary-core.js"), "utf8");
const CSS = fs.readFileSync(path.join(WORKPAGE_DIR, "WorkPage.css"), "utf8");
const APP_CSS = fs.readFileSync(path.join(ROOT, "renderer", "app.css"), "utf8");
const COMMON = fs.readFileSync(path.join(ROOT, "renderer", "common.js"), "utf8");

let passed = 0;
let failed = 0;
async function check(name, fn) {
  try {
    await fn();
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
  if (a !== b)
    throw new Error((msg || "values differ") + ` (got ${a}, want ${b})`);
}

// --- the two sections of WorkPage.js under test ------------------------------
const SALARY_START = WORKPAGE.indexOf("let salaryPeriodState = null;");
const SALARY_END = WORKPAGE.indexOf("\n// Navigation setup", SALARY_START);
const SALARY_SECTION = WORKPAGE.slice(SALARY_START, SALARY_END);

const ANNULLED_START = WORKPAGE.indexOf(
  "// Annulled (admins): the annulments employees sent"
);
const ANNULLED_END = WORKPAGE.indexOf("function syncLangButton()", ANNULLED_START);
const ANNULLED_SECTION = WORKPAGE.slice(ANNULLED_START, ANNULLED_END);

// The admin's own annul dialog (the one the Annul button opens): it previews the
// refund the tax leaves for the customer.
const ANNUL_FORM_START = WORKPAGE.indexOf("function openAnnulForm(");
const ANNUL_FORM_END = WORKPAGE.indexOf("// Admin views", ANNUL_FORM_START);
const ANNUL_FORM_SECTION = WORKPAGE.slice(ANNUL_FORM_START, ANNUL_FORM_END);

// What a policy row shows in a cash ledger (the card/cash lists of the Current
// cash tab and the combined Transactions table).
const LEDGER_START = WORKPAGE.indexOf("function policyLedgerAmount(");
const LEDGER_END = WORKPAGE.indexOf("\n// The Transactions table is the day's full ledger", LEDGER_START);
const LEDGER_SECTION = WORKPAGE.slice(LEDGER_START, LEDGER_END);

// The two language blocks of the I18N dictionary.
const enStart = COMMON.indexOf("  en: {");
const bgStart = COMMON.indexOf("  bg: {");
const dictEnd = COMMON.indexOf("\n};", bgStart);
const EN = COMMON.slice(enStart, bgStart);
const BG = COMMON.slice(bgStart, dictEnd);

// --- the tiny DOM + dashboard stubs ------------------------------------------
const STUBS = `
  let profitSettingsCache = null;
  function profitLoadSettings() { return { currency: "EUR" }; }
  function profitMoney(value) {
    const n = Number(value);
    return (Number.isFinite(n) ? n : 0).toFixed(2);
  }
  function el(tag, text, attrs) {
    const node = {
      tag,
      text: text === undefined || text === null ? "" : String(text),
      attrs: attrs || {},
      children: [],
      classes: [],
      handlers: {},
      disabled: false,
      style: {
        width: "",
        values: {},
        setProperty(name, value) { this.values[name] = value; },
      },
    };
    node.className = (attrs && attrs.class) || "";
    node.classes = node.className ? node.className.split(" ").filter(Boolean) : [];
    node.classList = {
      add(...names) {
        for (const name of names) {
          if (name && node.classes.indexOf(name) === -1) node.classes.push(name);
        }
      },
      contains: (name) => node.classes.indexOf(name) !== -1,
      toggle() {},
    };
    node.appendChild = (child) => { node.children.push(child); return child; };
    node.replaceChildren = (...kids) => { node.children = kids; };
    node.setAttribute = (name, value) => { node.attrs[name] = value; };
    node.addEventListener = (type, fn) => {
      (node.handlers[type] = node.handlers[type] || []).push(fn);
    };
    // In a browser \`textContent\` IS the text of the node, so a view that
    // assigns it (the decision note does) behaves exactly like \`text\` here.
    Object.defineProperty(node, "textContent", {
      get() { return node.text; },
      set(value) {
        node.text = value === undefined || value === null ? "" : String(value);
      },
    });
    return node;
  }
  function input(type, value, placeholder) {
    const node = el("input");
    node.type = type;
    node.value = value === undefined || value === null ? "" : String(value);
    node.placeholder = placeholder || "";
    return node;
  }
  function select(options, value) {
    const node = el("select");
    for (const option of options) {
      const child = el("option", option.label, { value: option.value });
      if (String(option.value) === String(value)) child.selected = true;
      node.appendChild(child);
    }
    node.value = String(value === undefined || value === null ? "" : value);
    return node;
  }
  function t(key) { return key; }
  function fmt(text, vars) {
    return String(text).replace(/\\{(\\w+)\\}/g, (m, k) =>
      vars && vars[k] !== undefined ? String(vars[k]) : m
    );
  }
  function money(value) {
    const n = Number(value);
    return (Number.isFinite(n) ? n : 0).toFixed(2);
  }
  function formatDateOnly(value) {
    return value === undefined || value === null ? "" : String(value).slice(0, 10);
  }
  function formatDateTime(value) { return String(value || ""); }
  function localDateString() { return "2026-11-20"; }
  function localDateTimeNow() { return "2026-11-20 12:00:00"; }
  function translateError(text) { return String(text || ""); }
  function policyKindOf() { return "border"; }
  function policyKindLabel() { return "Border"; }
  function isHollowPolicy() { return false; }
  function insuranceDurationLabel(value) { return String(value) + "D"; }
  function paymentLabel(value) { return String(value || ""); }
  function toast(text, type) { __toasts.push({ text, type }); }
  async function api(url, options) { return __api(url, options); }
  async function loadInsuranceDocumentFile(blancNumber, document, options) {
    __documentCalls.push({
      kind: "insurance",
      blancNumber,
      id: document.id,
      pdf: Boolean(options && options.pdf),
    });
    return Object.assign({}, document, {
      mimeType: options && options.pdf ? "application/pdf" : document.mimeType,
      base64: "c2FtcGxl",
    });
  }
  async function loadRequestDocumentFile(requestId, document) {
    __documentCalls.push({ kind: "request", requestId, id: document.id });
    return Object.assign({}, document, { base64: "c2FtcGxl" });
  }
  async function attachmentContextMenu(file) {
    __attachmentFile = file;
    __documentCalls.push({ kind: "menu", filename: file.filename, mimeType: file.mimeType });
  }
  function appConfirm() { return Promise.resolve(__confirmAnswer); }
  const Content = { children: [], replaceChildren(...kids) { this.children = kids; } };
  // The annul dialog's neighbours in WorkPage.js.
  const ANNUL_FEE_IN_EFFECT = 9;
  const ANNUL_FEE_NOT_IN_EFFECT = 1;
  let __modal = null;
  function isPolicyInEffect(item) { return Boolean(item && item.StartDate); }
  function field(label, control) {
    const wrap = el("div", null, { class: "field" });
    wrap.appendChild(el("label", label));
    wrap.appendChild(control);
    return wrap;
  }
  function openModal(title, form) { __modal = { title, form }; }
  function closeModal() { __modal = null; }
`;

const renderContext = () => {
  const ctx = { console };
  vm.createContext(ctx);
  vm.runInContext(CORE, ctx, { filename: "salary-core.js" });
  ok(SALARY_SECTION.length > 0, "the salary section is found");
  ok(ANNULLED_SECTION.length > 0, "the annulled section is found");
  ok(ANNUL_FORM_SECTION.length > 0, "the annul dialog is found");
  ok(LEDGER_SECTION.length > 0, "the ledger amount helper is found");
  vm.runInContext(SALARY_SECTION, ctx, { filename: "WorkPage-salaries.js" });
  vm.runInContext(ANNULLED_SECTION, ctx, { filename: "WorkPage-annulled.js" });
  vm.runInContext(ANNUL_FORM_SECTION, ctx, { filename: "WorkPage-annul-form.js" });
  vm.runInContext(LEDGER_SECTION, ctx, { filename: "WorkPage-ledger-amount.js" });
  vm.runInContext(STUBS, ctx, { filename: "stubs.js" });
  ctx.__toasts = [];
  ctx.__documentCalls = [];
  ctx.__attachmentFile = null;
  ctx.__confirmAnswer = true;
  return ctx;
};
const run = (ctx, code, vars) =>
  vm.runInContext(code, Object.assign(ctx, vars || {}));

const renderText = (node) =>
  [node.text, ...(node.children || []).map(renderText)].join(" ");
const collect = (node, tag, out = []) => {
  if (node && node.tag === tag) out.push(node);
  for (const child of (node && node.children) || []) collect(child, tag, out);
  return out;
};
const findClass = (node, className, out = []) => {
  if (node && node.classes && node.classes.includes(className)) out.push(node);
  for (const child of (node && node.children) || []) findClass(child, className, out);
  return out;
};
const fire = (node, type, event) => {
  const fake = event || { stopPropagation() {}, preventDefault() {} };
  for (const fn of node.handlers[type] || []) fn(fake);
};

// What GET /admin/annulments answers: two policies waiting for a decision.
const PENDING = {
  count: 2,
  annulments: [
    {
      BlancNumber: "2223334",
      PolicyNumber: "P-77",
      CarNumber: "CA7777AB",
      Author: "worker1",
      Branch: "Офис Харманли",
      Kind: "border",
      Price: "100.00",
      SalePrice: 100,
      CurrencyType: "EUR",
      PaymentType: "Cash",
      Broker: null,
      BrokerId: null,
      Duration: 365,
      StartDate: "2026-10-01",
      CreationDate: "2026-11-01 09:00:00",
      AnnulPending: 1,
      AnnulRequestedAt: "2026-11-20 10:00:00",
      AnnulRequestedBy: "worker1",
      InEffect: true,
      SuggestedFee: 9,
      PayrollEmployeeId: 1,
      PayrollName: "worker1",
    },
    {
      BlancNumber: "5556667",
      PolicyNumber: "P-88",
      CarNumber: "CB1111CD",
      Author: "worker2",
      Branch: "ГКПП Лесово",
      Kind: "border",
      Price: "60.00",
      SalePrice: 60,
      CurrencyType: "TRY",
      PaymentType: "Broker",
      Broker: "Euroins",
      BrokerId: 7,
      Duration: 90,
      StartDate: "2026-12-01",
      CreationDate: "2026-11-18 09:00:00",
      AnnulPending: 1,
      AnnulRequestedAt: "2026-11-19 09:00:00",
      AnnulRequestedBy: "worker2",
      InEffect: false,
      SuggestedFee: 1,
      PayrollEmployeeId: null,
      PayrollName: "",
    },
  ],
};

(async () => {
  console.log("Annulled tab (admins)");

  await check("the tab is admin-only and reads the pending annulments", () => {
    const defs = WORKPAGE.slice(WORKPAGE.indexOf("const NAV_DEFS = {"));
    const role1 = defs.slice(0, defs.indexOf("  2: ["));
    const role2 = defs.slice(defs.indexOf("  2: ["), defs.indexOf("  3: ["));
    ok(
      role1.includes('{ key: "nav.annulled", load: annulledView }'),
      "the admin navigation has the tab"
    );
    ok(!role2.includes("annulledView"), "workers do not get it");
    ok(
      ANNULLED_SECTION.includes('api("/admin/annulments")'),
      "the list comes from GET /admin/annulments"
    );
    ok(
      ANNULLED_SECTION.includes(
        "`/admin/annulments/${encodeURIComponent(row.BlancNumber)}`"
      ),
      "one request per policy"
    );
    ok(
      ANNULLED_SECTION.includes('method: "DELETE"'),
      "refusing deletes the request"
    );
  });

  await check("the view draws one card per waiting policy", async () => {
    const ctx = renderContext();
    ctx.__api = () => PENDING;
    await run(ctx, "annulledView()");
    const host = { tag: "main", text: "", children: run(ctx, "Content.children") };
    const text = renderText(host);
    eq(collect(host, "article").length, 2, "one card per request");
    ok(text.includes("2223334") && text.includes("5556667"), "the blanc numbers");
    ok(text.includes("worker1") && text.includes("worker2"), "the authors");
    ok(text.includes("100.00 EUR") && text.includes("60.00 TRY"), "the prices");
    ok(text.includes("annulled.count"), "the waiting total");
    eq(
      collect(host, "div").filter((node) =>
        node.classes.includes("annulled-stat")
      ).length,
      2,
      "the two stat cards"
    );
  });

  await check("the card shows every policy file and downloads PDFs as PDFs", async () => {
    const ctx = renderContext();
    const row = {
      ...PENDING.annulments[0],
      AnnulRequestId: 42,
      RequestId: 42,
      RequestDocuments: [
        {
          id: 70,
          requestId: 42,
          filename: "annul-photo.jpg",
          mimeType: "image/jpeg",
          direction: "client",
        },
      ],
      InsuranceDocuments: [
        {
          id: 10,
          requestId: 9,
          blancNumber: "2223334",
          filename: "broker-original.jpg",
          sourceName: "broker-original.jpg",
          mimeType: "image/jpeg",
          direction: "client",
        },
        {
          id: 11,
          blancNumber: "2223334",
          filename: "policy.jpg",
          sourceName: "policy.pdf",
          mimeType: "image/jpeg",
          direction: "employee",
        },
        {
          id: 12,
          blancNumber: "2223334",
          filename: "policy.pdf",
          sourceName: "policy.pdf",
          mimeType: "application/pdf",
          direction: "employee",
        },
        {
          id: 13,
          blancNumber: "2223334",
          filename: "invoice.jpg",
          sourceName: "invoice.pdf",
          mimeType: "image/jpeg",
          direction: "employee",
        },
        {
          id: 14,
          blancNumber: "2223334",
          filename: "invoice.pdf",
          sourceName: "invoice.pdf",
          mimeType: "application/pdf",
          direction: "employee",
        },
      ],
    };
    const card = run(ctx, "annulledCardNode(__row, 1)", { __row: row });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const tiles = findClass(card, "annulled-attachment");
    eq(tiles.length, 4, "the broker photo, both PDFs and the annulment card photo");
    const names = tiles.map(renderText).join(" ");
    ok(names.includes("broker-original.jpg"), "the broker's original photo");
    ok(names.includes("annul-photo.jpg"), "the annulment card's photo");
    ok(names.includes("policy.pdf") && names.includes("invoice.pdf"), "both PDFs");
    ok(!names.includes("policy.jpg") && !names.includes("invoice.jpg"), "rendered page copies are deduplicated by the PDFs");
    eq(tiles.filter((tile) => tile.classes.includes("is-pdf")).length, 2, "the PDFs have their own tiles");
    const calls = run(ctx, "__documentCalls");
    ok(
      calls.some((call) => call.kind === "insurance" && call.id === 10 && call.pdf === false),
      "the broker photo comes from the insurance"
    );
    ok(
      calls.some((call) => call.kind === "request" && call.requestId === 42 && call.id === 70),
      "the annulment card photo still comes from its request"
    );
    ok(!calls.some((call) => call.id === 11 || call.id === 13), "no page-picture downloads for PDFs");

    const policyPdf = tiles.find((tile) => renderText(tile).includes("policy.pdf"));
    fire(policyPdf, "click");
    await new Promise((resolve) => setTimeout(resolve, 0));
    ok(
      calls.some(
        (call) =>
          call.kind === "insurance" &&
          call.id === 12 &&
          call.pdf === true
      ),
      "a PDF is fetched with the PDF flag, not as its page picture"
    );
    const menu = run(ctx, "__attachmentFile");
    ok(menu && menu.filename === "policy.pdf", "the PDF opens in the attachment menu");
    eq(menu.mimeType, "application/pdf", "with the real PDF MIME type");
  });

  await check("legacy broker photos read the original request that carried them", async () => {
    const ctx = renderContext();
    const row = {
      ...PENDING.annulments[0],
      RequestId: null,
      RequestDocuments: [],
      InsuranceDocuments: [
        {
          id: 15,
          requestId: 77,
          blancNumber: null,
          filename: "old-broker-photo.jpg",
          mimeType: "image/jpeg",
          direction: "client",
        },
      ],
    };
    const card = run(ctx, "annulledCardNode(__row, 0)", { __row: row });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const calls = run(ctx, "__documentCalls");
    ok(
      calls.some(
        (call) => call.kind === "request" && call.requestId === 77 && call.id === 15
      ),
      "an unlinked old photo is read through its own original request"
    );
    const photo = findClass(card, "annulled-attachment")[0];
    ok(photo && renderText(photo).includes("old-broker-photo.jpg"), "the legacy photo is shown");
  });

  await check("the annulment card's own photos still work without the policy list", async () => {
    const ctx = renderContext();
    const row = {
      ...PENDING.annulments[0],
      RequestId: 42,
      RequestDocuments: [
        {
          id: 70,
          requestId: 42,
          filename: "annul-photo.jpg",
          mimeType: "image/jpeg",
          direction: "client",
        },
      ],
    };
    const card = run(ctx, "annulledCardNode(__row, 0)", { __row: row });
    await new Promise((resolve) => setTimeout(resolve, 0));
    eq(findClass(card, "annulled-attachment").length, 1, "the existing request photo is kept");
    const calls = run(ctx, "__documentCalls");
    ok(
      calls.some((call) => call.kind === "request" && call.requestId === 42 && call.id === 70),
      "it uses the request endpoint as before"
    );
  });

  await check("an empty list says there is nothing to decide", async () => {
    const ctx = renderContext();
    ctx.__api = () => ({ count: 0, annulments: [] });
    await run(ctx, "annulledView()");
    const host = { tag: "main", text: "", children: run(ctx, "Content.children") };
    ok(renderText(host).includes("annulled.emptyTitle"), "the empty state");
    eq(collect(host, "article").length, 0, "no cards");
  });

  await check("a card starts from the suggested tax and a sensible fault", () => {
    const ctx = renderContext();
    const card = run(ctx, "annulledCardNode(__row, 1)", {
      __row: PENDING.annulments[0],
    });
    const text = renderText(card);
    ok(text.includes("2223334"), "the blanc number");
    ok(text.includes("annulled.fault"), "the fault field");
    ok(text.includes("annulled.tax"), "the tax field");
    ok(text.includes("9") && text.includes("EUR"), "the suggested tax is filled in");
    eq(collect(card, "select")[0].value, "worker", "a walk-in defaults to the employee");
    eq(card.style.animationDelay, "45ms", "the cards are staggered");
    const note = findClass(card, "annulled-decision-note")[0];
    ok(note.text.includes("annulled.mistakeNote"), "the payroll is named");
    ok(note.text.includes("annulled.refund"), "and the refund is previewed");
  });

  await check("a broker policy defaults to the broker", () => {
    const ctx = renderContext();
    const card = run(ctx, "annulledCardNode(__row, 0)", {
      __row: PENDING.annulments[1],
    });
    eq(collect(card, "select")[0].value, "broker", "the broker is at fault");
    const note = findClass(card, "annulled-decision-note")[0];
    ok(!note.text.includes("annulled.mistake"), "no payroll note for the broker");
    ok(note.text.includes("annulled.suggested"), "the suggestion is explained");
    ok(note.text.includes("59.00 TRY"), "the tax is taken off the refund");
  });

  await check("a no-fault decision zeroes the tax and docks nobody", () => {
    const ctx = renderContext();
    const card = run(ctx, "annulledCardNode(__row, 0)", {
      __row: PENDING.annulments[0],
    });
    const fault = collect(card, "select")[0];
    fault.value = "none";
    fire(fault, "change");
    const tax = collect(card, "input")[0];
    eq(tax.value, "0", "the tax is cleared");
    eq(tax.disabled, true, "and locked");
    const note = findClass(card, "annulled-decision-note")[0];
    ok(!note.text.includes("annulled.mistakeNote"), "nobody is docked");
    ok(note.text.includes("100.00 EUR"), "the whole price is refunded");
  });

  await check("submitting posts the fault, the tax and the local time", async () => {
    const ctx = renderContext();
    const calls = [];
    ctx.__api = (url, options) => {
      calls.push({ url, options });
      if (url === "/admin/annulments/2223334") {
        return {
          message: "Annulment decided",
          fee: 12,
          mistake: { id: 3, amount: 12, reason: "2223334" },
        };
      }
      return PENDING;
    };
    const card = run(ctx, "annulledCardNode(__row, 0)", {
      __row: PENDING.annulments[0],
    });
    const submit = collect(card, "button").find(
      (button) => button.text === "annulled.submit"
    );
    ok(submit, "the submit button exists");
    fire(submit, "click");
    // The handler is async; give the promise chain a turn.
    await new Promise((resolve) => setTimeout(resolve, 0));
    const post = calls.find((call) => call.url === "/admin/annulments/2223334");
    ok(post, "the decision is posted");
    eq(post.options.method, "POST", "method");
    const body = JSON.parse(post.options.body);
    eq(body.payer, "worker", "the fault");
    eq(body.fee, 9, "the tax");
    eq(body.CreatedAt, "2026-11-20 12:00:00", "the local time");
    const toasts = run(ctx, "__toasts");
    ok(
      toasts.some((entry) => entry.text.includes("annulled.decidedMistake")),
      "the toast names the payroll mistake"
    );
  });

  await check("the tax box is a free number, typed by the admin", async () => {
    const ctx = renderContext();
    const calls = [];
    ctx.__api = (url, options) => {
      calls.push({ url, options });
      return PENDING;
    };
    const card = run(ctx, "annulledCardNode(__row, 0)", {
      __row: PENDING.annulments[0],
    });
    const tax = collect(card, "input")[0];
    // A stepping number input refuses a decimal comma and snaps the digits to
    // its step; the admin types any amount here.
    eq(tax.type, "text", "a plain box");
    eq(tax.inputMode, "decimal", "with a decimal keypad hint");
    eq(tax.min, undefined, "no lower bound is forced on the box");
    eq(tax.step, undefined, "no step is forced on the box");

    // It starts from the suggestion, but typing is never overwritten: a 0 is a
    // 0, not the suggestion filling itself back in.
    eq(tax.value, "9", "the suggestion pre-fills the box");
    tax.value = "0";
    fire(tax, "input");
    eq(tax.value, "0", "the typed 0 stays");
    tax.value = "";
    fire(tax, "input");
    eq(tax.value, "", "clearing the box is allowed");

    // A decimal amount, typed with the comma of a Bulgarian keyboard.
    tax.value = "12,50";
    fire(tax, "input");
    const note = findClass(card, "annulled-decision-note")[0];
    // The default fault of a walk-in policy is the employee, whose tax is docked
    // from the salary - so the whole price goes back and the box only sets the
    // deduction, never the refund.
    ok(note.text.includes("100.00 EUR"), "the whole price is refunded to a walk-in");
    // With the BROKER at fault the tax IS kept from the refund.
    const fault = collect(card, "select")[0];
    fault.value = "broker";
    fire(fault, "change");
    ok(
      findClass(card, "annulled-decision-note")[0].text.includes("87.50 EUR"),
      "a broker's tax is kept from the refund"
    );
    const submit = collect(card, "button").find(
      (button) => button.text === "annulled.submit"
    );
    fire(submit, "click");
    await new Promise((resolve) => setTimeout(resolve, 0));
    const post = calls.find((call) => call.url === "/admin/annulments/2223334");
    ok(post, "the decision is posted");
    eq(JSON.parse(post.options.body).fee, 12.5, "the typed 12,50 is stored");
  });

  await check("an emptied tax box keeps the suggested tax", async () => {
    const ctx = renderContext();
    const calls = [];
    ctx.__api = (url, options) => {
      calls.push({ url, options });
      return PENDING;
    };
    const card = run(ctx, "annulledCardNode(__row, 0)", {
      __row: PENDING.annulments[0],
    });
    const tax = collect(card, "input")[0];
    tax.value = "";
    fire(tax, "input");
    const submit = collect(card, "button").find(
      (button) => button.text === "annulled.submit"
    );
    fire(submit, "click");
    await new Promise((resolve) => setTimeout(resolve, 0));
    const post = calls.find((call) => call.url === "/admin/annulments/2223334");
    ok(post, "the decision is posted");
    eq(JSON.parse(post.options.body).fee, 9, "the suggestion is kept");
  });

  await check("a tax that is not a number is refused, not guessed", async () => {
    const ctx = renderContext();
    const calls = [];
    ctx.__api = (url, options) => {
      calls.push({ url, options });
      return PENDING;
    };
    const card = run(ctx, "annulledCardNode(__row, 0)", {
      __row: PENDING.annulments[0],
    });
    const tax = collect(card, "input")[0];
    tax.value = "9 лв";
    fire(tax, "input");
    const submit = collect(card, "button").find(
      (button) => button.text === "annulled.submit"
    );
    fire(submit, "click");
    await new Promise((resolve) => setTimeout(resolve, 0));
    eq(
      calls.filter((call) => call.url === "/admin/annulments/2223334").length,
      0,
      "nothing is posted"
    );
    ok(
      run(ctx, "__toasts").some((entry) => entry.text === "annulFeeInvalid"),
      "the admin is told the tax is not a number"
    );
  });

  await check("a no-fault decision keeps the typed tax for later", async () => {
    const ctx = renderContext();
    const card = run(ctx, "annulledCardNode(__row, 0)", {
      __row: PENDING.annulments[0],
    });
    const fault = collect(card, "select")[0];
    const tax = collect(card, "input")[0];
    tax.value = "15";
    fire(tax, "input");
    fault.value = "none";
    fire(fault, "change");
    eq(tax.value, "0", "no fault shows a free annulment");
    eq(tax.disabled, true, "and locks the box");
    fault.value = "worker";
    fire(fault, "change");
    eq(tax.disabled, false, "the box is editable again");
    eq(tax.value, "15", "with the figure that was typed");
  });

  await check("refusing asks first and then deletes the request", async () => {
    const ctx = renderContext();
    const calls = [];
    ctx.__api = (url, options) => {
      calls.push({ url, options });
      return PENDING;
    };
    ctx.__confirmAnswer = false;
    const card = run(ctx, "annulledCardNode(__row, 0)", {
      __row: PENDING.annulments[0],
    });
    const refuse = collect(card, "button").find(
      (button) => button.text === "annulled.cancel"
    );
    fire(refuse, "click");
    await new Promise((resolve) => setTimeout(resolve, 0));
    eq(calls.length, 0, "nothing happens when the question is answered no");

    ctx.__confirmAnswer = true;
    fire(refuse, "click");
    await new Promise((resolve) => setTimeout(resolve, 0));
    const del = calls.find(
      (call) => call.options && call.options.method === "DELETE"
    );
    ok(del, "the request is deleted");
    eq(del.url, "/admin/annulments/2223334", "by its blanc number");
  });

  await check("the annul dialog refunds the whole price unless the broker pays", () => {
    const ctx = renderContext();
    run(ctx, 'userRole = "1";');
    run(ctx, "openAnnulForm(__policy, null)", {
      __policy: {
        BlancNumber: "1234567",
        Price: "100.00",
        CurrencyType: "EUR",
        StartDate: "2026-01-01",
        PaymentType: "Cash",
        Annulled: 0,
      },
    });
    const form = run(ctx, "__modal.form");
    ok(form, "the dialog opens");
    const refundLine = findClass(form, "big")[0];
    const payer = collect(form, "select")[0];
    const fee = collect(form, "input")[0];

    // The dialog opens with the broker as the payer, so the tax IS kept from
    // the refund (the suggested 9 pre-fills the box).
    eq(payer.value, "broker", "the payer starts as the broker");
    eq(fee.value, "9", "the suggested tax pre-fills the box");
    eq(refundLine.text, "annulRefund: 91.00 EUR", "the broker's tax is kept");

    // An employee-fault annulment docks the tax from the salary instead, so the
    // customer gets the whole price back - the drawer keeps no cash.
    payer.value = "worker";
    fire(payer, "change");
    eq(refundLine.text, "annulRefund: 100.00 EUR", "a worker's tax is not kept");

    payer.value = "none";
    fire(payer, "change");
    eq(refundLine.text, "annulRefund: 100.00 EUR", "no fault refunds everything");
  });

  await check("a cash ledger shows no money for an employee-fault annulment", () => {
    const ctx = renderContext();
    // An active policy is its price.
    eq(
      run(ctx, "policyLedgerAmount(__p)", {
        __p: { Price: "100.00", Annulled: 0 },
      }),
      100,
      "an active policy contributes its price"
    );
    // Only a broker's tax is money the channel kept.
    eq(
      run(ctx, "policyLedgerAmount(__p)", {
        __p: { Price: "9.00", Annulled: 1, AnnulReason: "broker", AnnulFee: 9 },
      }),
      9,
      "a broker's tax is the kept money"
    );
    // A row from before the fee column: its price IS the tax.
    eq(
      run(ctx, "policyLedgerAmount(__p)", {
        __p: { Price: "7.00", Annulled: 1, AnnulReason: "broker", AnnulFee: null },
      }),
      7,
      "a legacy broker row falls back to its price"
    );
    eq(
      run(ctx, "policyLedgerAmount(__p)", {
        __p: { Price: "9.00", Annulled: 1, AnnulReason: "worker", AnnulFee: 9 },
      }),
      0,
      "an employee's tax never becomes cash"
    );
    eq(
      run(ctx, "policyLedgerAmount(__p)", {
        __p: { Price: "0.00", Annulled: 1, AnnulReason: "none", AnnulFee: 0 },
      }),
      0,
      "a no-fault annulment left nothing behind"
    );
  });

  await check("an employee's annulment dialog has no tax and no fault", () => {
    ok(
      WORKPAGE.includes(
        'if (userRole !== "1") return openAnnulRequestForm(insurance, onDone);'
      ),
      "a worker is sent to the request dialog"
    );
    const start = WORKPAGE.indexOf("function openAnnulRequestForm(");
    const end = WORKPAGE.indexOf("function openAnnulForm(", start);
    ok(start >= 0 && end > start, "the request dialog exists");
    const block = WORKPAGE.slice(start, end);
    ok(!block.includes("annulPayer"), "no fault field");
    ok(!block.includes("feeInput"), "no tax field");
    ok(!block.includes("payerSelect"), "no payer select");
    ok(block.includes("pending: true"), "the server is told it is a request");
    ok(block.includes('t("annulRequestSubmit")'), "its own submit label");
  });

  // -------------------------------------------------------------------------
  // The Employees tab as a worker sees it.
  // -------------------------------------------------------------------------
  console.log("\nEmployees tab (worker)");

  const OWN = {
    period: "2026-11",
    currentPeriod: "2026-11",
    range: { from: "2026-11-01", to: "2026-11-30" },
    employee: {
      id: 1,
      kind: "worker",
      username: "worker1",
      name: "worker1",
      position: "",
      base: 2000,
      mistakes: [
        { id: 5, date: "2026-11-20", amount: 9, reason: "2223334" },
      ],
      count: 1,
      total: 9,
      net: 1991,
    },
  };

  await check("a worker only ever reads their own month", async () => {
    const ctx = renderContext();
    const requested = [];
    ctx.__api = (url) => {
      requested.push(url);
      return OWN;
    };
    run(ctx, 'userRole = "2";');
    await run(ctx, "employeesView()");
    eq(requested, ["/payroll/me"], "GET /payroll/me only");
    ok(
      !requested.some((url) => url.includes("/admin/payroll")),
      "the admin payroll is never asked for"
    );
    const host = { tag: "main", text: "", children: run(ctx, "Content.children") };
    const text = renderText(host);
    ok(text.includes("worker1"), "the person");
    ok(text.includes("1991.00 EUR"), "the balance of the month");
    ok(text.includes("2000.00 EUR"), "the base salary");
    ok(text.includes("2223334"), "the annulment tax, described by the blanc number");
    ok(text.includes("9.00 EUR"), "its amount");
    eq(collect(host, "article").length, 1, "exactly one card");
    ok(
      !text.includes("salary.employeesCount"),
      "no branch-wide totals"
    );
    eq(findClass(host, "salary-own-mistake").length, 1, "the mistake list");
  });

  await check("a paid month tells the worker it was paid and when", async () => {
    const ctx = renderContext();
    const seen = [];
    run(
      ctx,
      "fmt = (text, vars) => { __seen.push([text, vars || {}]); return String(text); };",
      { __seen: seen }
    );
    const paid = {
      ...OWN,
      employee: {
        ...OWN.employee,
        payment: {
          id: 42,
          amount: 1991,
          currency: "EUR",
          paidAt: "2026-11-30 18:30:00",
        },
      },
    };
    const requested = [];
    ctx.__api = (url) => {
      requested.push(url);
      return paid;
    };
    run(ctx, 'userRole = "2";');
    await run(ctx, "employeesView()");
    eq(requested, ["/payroll/me"], "still only the worker's own month");
    const host = { tag: "main", text: "", children: run(ctx, "Content.children") };
    eq(findClass(host, "salary-own-paid").length, 1, "the paid line is drawn");
    const line = seen.find((entry) => entry[0] === "salary.ownPaid");
    ok(line, "with its own label");
    eq(line[1].d, "2026-11-30", "and the day the salary was paid");
    ok(
      !renderText(host).includes("salary.paidSummary"),
      "the worker is not shown who confirmed it"
    );
  });

  await check("a partly paid month shows the worker only what is still owed", async () => {
    const ctx = renderContext();
    const seen = [];
    run(
      ctx,
      "fmt = (text, vars) => { __seen.push([text, vars || {}]); return String(text); };",
      { __seen: seen }
    );
    const partly = {
      ...OWN,
      employee: {
        ...OWN.employee,
        paid: 700,
        remaining: 1291,
        payment: {
          id: 42,
          amount: 700,
          currency: "EUR",
          paidAt: "2026-11-15 10:00:00",
        },
      },
    };
    ctx.__api = () => partly;
    run(ctx, 'userRole = "2";');
    await run(ctx, "employeesView()");
    const host = { tag: "main", text: "", children: run(ctx, "Content.children") };
    const balance = findClass(host, "salary-net-value")[0];
    ok(balance, "the balance is drawn");
    eq(balance.text, "1291.00 EUR", "the month's 1991 less the 700 already paid");
    const paid = findClass(host, "salary-own-paid");
    eq(paid.length, 1, "the part that was paid is said too");
    const line = seen.find((entry) => entry[0] === "salary.ownPaidPartly");
    ok(line, "with the partly-paid wording");
    eq(line[1].paid, "700.00 EUR", "what was paid");
    eq(line[1].net, "1991.00 EUR", "of the month's own figure");
  });

  await check("the admin view is untouched for an admin account", async () => {
    const ctx = renderContext();
    const requested = [];
    ctx.__api = (url) => {
      requested.push(url);
      // The context's day is 2026-11-20, so the month being paid is October.
      return { period: "2026-10", currentPeriod: "2026-10", employees: [] };
    };
    run(ctx, 'userRole = "1";');
    await run(ctx, "employeesView()");
    eq(requested, ["/admin/payroll?period=2026-10"], "the admin payroll is read");
  });

  await check("a worker without a payroll row is told so", async () => {
    const ctx = renderContext();
    ctx.__api = () => ({
      period: "2026-11",
      currentPeriod: "2026-11",
      range: { from: "2026-11-01", to: "2026-11-30" },
      employee: null,
    });
    run(ctx, 'userRole = "2";');
    await run(ctx, "employeesView()");
    const host = { tag: "main", text: "", children: run(ctx, "Content.children") };
    ok(renderText(host).includes("salary.ownEmptyTitle"), "the empty state");
    eq(collect(host, "article").length, 0, "no card is invented");
  });

  // -------------------------------------------------------------------------
  // Labels and styles.
  // -------------------------------------------------------------------------
  await check("every new label has an English and a Bulgarian translation", () => {
    const keys = new Set();
    const re = /annulled\.[A-Za-z]+/g;
    let match;
    while ((match = re.exec(WORKPAGE)) !== null) keys.add(match[0]);
    for (const text of [SALARY_SECTION]) {
      const own = /salary\.own[A-Za-z]+/g;
      let m;
      while ((m = own.exec(text)) !== null) keys.add(m[0]);
    }
    keys.add("nav.annulled");
    keys.add("annulRequestHint");
    keys.add("annulRequestSubmit");
    keys.add("annulRequestSubmitted");
    keys.add("refresh");
    ok(keys.size > 25, "the screens use their own keys");
    for (const key of keys) {
      const pattern = key.includes(".") ? `"${key}":` : `${key}:`;
      ok(EN.includes(pattern), `missing English translation for ${key}`);
      ok(BG.includes(pattern), `missing Bulgarian translation for ${key}`);
    }
  });

  await check("the new screens are styled", () => {
    for (const selector of [
      ".annulled-heading",
      ".annulled-grid",
      ".annulled-card",
      ".annulled-card-blanc",
      ".annulled-facts",
      ".annulled-fact",
      ".annulled-decision",
      ".annulled-tax-box",
      ".annulled-decision-note",
      ".annulled-actions",
      ".annulled-empty",
      ".annul-request-facts",
      ".salary-own-card",
      ".salary-own-net",
      ".salary-own-figures",
      ".salary-own-mistakes",
      ".salary-own-mistake",
      ".salary-own-empty",
    ]) {
      ok(CSS.includes(selector), selector + " is styled");
    }
    ok(CSS.includes("@keyframes annulled-card-in"), "the cards settle in");
    ok(
      /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[^}]*\.annulled-card/.test(
        CSS
      ),
      "reduced motion switches the animation off"
    );
    ok(APP_CSS.includes("tr.row-annul-pending td"), "a pending row is tinted");
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
