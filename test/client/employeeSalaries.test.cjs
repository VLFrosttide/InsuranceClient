"use strict";

// Tests for the admin's "Employees" tab (the monthly payroll):
// renderer/WorkPage/salary-core.js + WorkPage.js + WorkPage.css + app.css +
// common.js.
//
// The money lives on the server (InsuranceServer/Requests/Payroll.js, covered by
// test/server/payroll.test.cjs). What is checked here is the screen: the salary
// month arithmetic, the card and its three click targets, the totals, the tags
// in the Users panel, and that nothing is kept on this computer any more.
//
// Run with:  node test/client/employeeSalaries.test.cjs   (or: npm test)

const fs = require("fs");
const path = require("path");
const vm = require("vm");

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
async function checkAsync(name, fn) {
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
  if (a !== b) throw new Error((msg || "values differ") + ` (got ${a}, want ${b})`);
}

const ROOT = path.join(__dirname, "..", "..");
const WORKPAGE_DIR = path.join(ROOT, "renderer", "WorkPage");
const CORE = fs.readFileSync(path.join(WORKPAGE_DIR, "salary-core.js"), "utf8");
const WORKPAGE = fs.readFileSync(path.join(WORKPAGE_DIR, "WorkPage.js"), "utf8");
const HTML = fs.readFileSync(path.join(WORKPAGE_DIR, "WorkPage.html"), "utf8");
const CSS = fs.readFileSync(path.join(WORKPAGE_DIR, "WorkPage.css"), "utf8");
const APP_CSS = fs.readFileSync(path.join(ROOT, "renderer", "app.css"), "utf8");
const COMMON = fs.readFileSync(path.join(ROOT, "renderer", "common.js"), "utf8");

// Whitespace-insensitive copies for regexes that span lines (the files are CRLF).
const flat = WORKPAGE.replace(/\s+/g, " ");

// The two language blocks of the I18N dictionary.
const enStart = COMMON.indexOf("  en: {");
const bgStart = COMMON.indexOf("  bg: {");
const dictEnd = COMMON.indexOf("\n};", bgStart);
const EN = COMMON.slice(enStart, bgStart);
const BG = COMMON.slice(bgStart, dictEnd);

// Only the salary section of WorkPage.js, so "no localStorage in here" can be
// checked without matching the rest of the dashboard.
const uiStart = WORKPAGE.indexOf("let salaryPeriodState = null;");
const uiEnd = WORKPAGE.indexOf("\n// Navigation setup", uiStart);
const SALARY_UI = uiStart >= 0 && uiEnd > uiStart ? WORKPAGE.slice(uiStart, uiEnd) : "";
const flatSalary = SALARY_UI.replace(/\s+/g, " ");

const context = () => {
  const ctx = { console };
  vm.createContext(ctx);
  vm.runInContext(CORE, ctx, { filename: "salary-core.js" });
  return ctx;
};
const run = (ctx, code, vars) => vm.runInContext(code, Object.assign(ctx, vars || {}));
const json = (ctx, expr, vars) =>
  JSON.parse(run(ctx, `JSON.stringify(${expr})`, vars));

console.log("Employee payroll (core)");

check("the salary month is the calendar month", () => {
  const ctx = context();
  const key = (day) => run(ctx, `salaryPeriodKey('${day}')`);
  eq(key("2026-10-31"), "2026-10", "the last day of a month stays in it");
  eq(key("2026-11-01"), "2026-11", "the 1st starts a new one");
  eq(key("2026-11-30"), "2026-11");
  eq(key("2026-01-05"), "2026-01", "January the 5th is January");
  eq(key("2026-02-31"), "", "an impossible day is not a date");
  eq(json(ctx, "salaryPeriodRange('2026-11')"), {
    from: "2026-11-01",
    to: "2026-11-30",
  });
  eq(
    json(ctx, "salaryPeriodRange('2028-02')"),
    { from: "2028-02-01", to: "2028-02-29" },
    "a leap February ends on the 29th"
  );
  eq(run(ctx, "salaryMonthShift('2026-12', 1)"), "2027-01", "the year rolls over");
  eq(run(ctx, "salaryMonthShift('2026-01', -1)"), "2025-12");
  // A mistake is always dated inside the month it belongs to.
  eq(run(ctx, "salaryClampDate('2026-12-20', '2026-11-01', '2026-11-30')"), "2026-11-30");
  eq(run(ctx, "salaryClampDate('2026-10-01', '2026-11-01', '2026-11-30')"), "2026-11-01");
  eq(run(ctx, "salaryRound(1699.995)"), 1700);
});

check("salaries are paid a month back", () => {
  const ctx = context();
  const paid = (day) => run(ctx, `salaryPaidPeriodKey('${day}')`);
  eq(paid("2026-12-28"), "2026-11", "December pays the November salary");
  eq(paid("2026-12-01"), "2026-11", "the whole month, from the 1st");
  eq(paid("2026-12-31"), "2026-11", "to its last day");
  eq(paid("2027-01-01"), "2026-12", "the year rolls over");
  eq(paid("2026-01-15"), "2025-12", "January pays the December before");
  eq(paid("2026-02-31"), "", "an impossible day has no pay month");
  eq(paid(""), "", "nor has an empty day");
});

check("the card colour follows the name", () => {
  const ctx = context();
  const hue = (name) => run(ctx, `salaryHue('${name}')`);
  const a = hue("worker1");
  ok(a >= 150 && a <= 320, "a calm hue, clear of the red / amber / green states");
  eq(hue("worker1"), a, "the same person keeps the colour");
  ok(hue("worker2") !== a, "different people get different colours");
  eq(run(ctx, "salaryInitials('worker1')"), "WO");
  eq(run(ctx, "salaryInitials('')"), "?");
});

// ---------------------------------------------------------------------------
// The wiring: the tab, the endpoint, the click targets, the translations, the
// styles.
// ---------------------------------------------------------------------------
console.log("\nEmployee payroll tab");

check("the tab is the admin's payroll and the worker's own month", () => {
  const defs = WORKPAGE.slice(WORKPAGE.indexOf("const NAV_DEFS = {"));
  const role1 = defs.slice(0, defs.indexOf("  2: ["));
  const role2 = defs.slice(defs.indexOf("  2: ["), defs.indexOf("  3: ["));
  const role3 = defs.slice(defs.indexOf("  3: ["));
  ok(
    role1.includes('{ key: "nav.employees", load: employeesView }'),
    "the admin tab is registered"
  );
  // A worker gets the same tab, but employeesView sends a role-2 account to
  // workerSalaryView: only its OWN balance for the month is shown.
  ok(
    role2.includes('{ key: "nav.employees", load: employeesView }'),
    "workers get the tab for their own balance"
  );
  ok(!role3.includes("employeesView"), "clients do not see it");
});

check("the payroll comes from the server, not from this computer", () => {
  ok(flat.includes("await api(`/admin/payroll?period="), "the payroll is read");
  ok(
    flat.includes("`/admin/payroll/employees/${employee.id}`"),
    "the base salary is saved on the server"
  );
  ok(
    flat.includes("`/admin/payroll/employees/${employee.id}/mistakes`"),
    "a mistake is recorded on the server"
  );
  ok(
    flat.includes("`/admin/payroll/employees/${employee.id}/mistakes/${mistake.id}`"),
    "a mistake is taken back on the server"
  );
  ok(
    flat.includes("`/admin/payroll/employees/${employee.id}/history`"),
    "the history is read from the server"
  );
  ok(flat.includes('api("/admin/payroll/employees", {'), "an outside employee is added");
  ok(
    flat.includes("`/admin/payroll/employees/${employee.id}/payments`"),
    "a confirmed salary payment is saved on the server"
  );
  ok(
    flat.includes("`/admin/payroll/employees/${employee.id}/payments/${target.id}`"),
    "and its undo too"
  );
  ok(SALARY_UI.length > 0, "the salary section is found");
  ok(
    flatSalary.includes("localStorage") === false,
    "the payroll keeps nothing in this window"
  );
});

check("the card is the whole target", () => {
  ok(flat.includes('card.addEventListener("click", openMistake)'), "the card records a mistake");
  ok(flat.includes('event.stopPropagation();'), "the inner targets stop the card's click");
  ok(flat.includes("salary-net-button"), "the amount is its own button");
  ok(flat.includes("actions.onEditBase"), "it edits the base salary");
  ok(flat.includes("salary-history-button"), "the mistakes block is its own button");
  ok(flat.includes("actions.onHistory"), "it opens the history");
  ok(flat.includes("salary-last-mistake"), "the last mistake is shown");
  ok(flat.includes('t("salary.lastMistake")'), "with its label");
  ok(
    !flat.includes('t("salary.baseSalary"), baseValue'),
    "the base salary row is gone from the card"
  );
  ok(
    !flat.includes('t("salary.addMistake"), { class: "small"'),
    "the Add mistake button is gone"
  );
  ok(
    !flat.includes('t("salary.history"), { class: "secondary small"'),
    "the History button is gone"
  );
  ok(flat.includes('event.key !== "Enter"'), "the card answers the keyboard too");
});

check("only the last mistake is listed on the card", () => {
  ok(
    flat.includes("list[list.length - 1]") &&
      flat.includes("const list = Array.isArray(employee.mistakes)"),
    "the newest mistake is picked"
  );
  ok(!flat.includes("for (const mistake of employee.mistakes)"), "not all of them");
  ok(flat.includes("salary-figure"), "the total stays a figure of its own");
});


check("every label has an English and a Bulgarian translation", () => {
  const keys = new Set();
  const re = /salary\.[A-Za-z0-9]+/g;
  for (const text of [WORKPAGE, CORE]) {
    let m;
    while ((m = re.exec(text))) keys.add(m[0]);
  }
  for (const key of ["nav.employees", "tags", "tag.test"]) keys.add(key);
  ok(keys.size > 30, "the tab uses its own keys");
  for (const key of keys) {
    const pattern = key.includes(".") ? `"${key}":` : `${key}:`;
    ok(EN.includes(pattern), `missing English translation for ${key}`);
    ok(BG.includes(pattern), `missing Bulgarian translation for ${key}`);
  }
});

check("the core is loaded before the dashboard", () => {
  const coreTag = HTML.indexOf('src="salary-core.js"');
  const pageTag = HTML.indexOf('src="WorkPage.js"');
  ok(coreTag !== -1, "the core script is included");
  ok(pageTag !== -1 && coreTag < pageTag, "the core script comes first");
});

check("the cards are coloured, animated and not selectable", () => {
  for (const selector of [
    ".salary-card",
    ".salary-grid",
    ".salary-avatar",
    ".salary-bar-fill",
    ".salary-chip-docked",
    ".salary-card-remove",
    ".salary-payment",
    ".salary-pay-button",
    ".salary-paid",
    ".salary-paid-undo",
    ".salary-card-paid",
    ".salary-month-paid",
    ".salary-own-paid",
    ".salary-net-button",
    ".salary-history-button",
    ".salary-last-mistake",
    ".salary-month",
    ".salary-mistake",
    ".salary-period-label",
    ".tag-chip-test",
  ]) {
    ok(CSS.includes(selector), selector + " is styled");
  }
  ok(CSS.includes("@keyframes salary-card-in"), "the cards settle in");
  ok(/animation:\s*salary-card-in/.test(CSS), "the animation is used");
  ok(CSS.includes("hsl(var(--salary-hue)"), "the colour comes from the employee");
  ok(/\.salary-card \{[^}]*user-select: none/.test(CSS), "the card is not selectable");
  ok(/\.salary-card \{[^}]*cursor: pointer/.test(CSS), "and says it can be clicked");
  ok(
    /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[^}]*\.salary-card/.test(CSS),
    "reduced motion switches it off"
  );
  ok(
    /#App \{[^}]*user-select: none/.test(APP_CSS),
    "the dashboard itself is not selectable"
  );
  ok(
    /input,\s*select,\s*textarea,\s*td,[^}]*user-select: text/.test(APP_CSS),
    "inputs, table cells and windows with text stay copyable"
  );
  ok(flat.includes('card.style.setProperty("--salary-hue"'), "the hue is set per card");
  ok(flat.includes("animationDelay"), "the cards are staggered");
});

check("the Users panel owns the tags", () => {
  ok(flat.includes('key: "Tags"'), "the users table has a tag column");
  ok(flat.includes("accountTagChips("), "the tags are drawn as chips");
  ok(flat.includes("key: `tag.${tag}`"), "one pill per pre-made tag");
  ok(flat.includes("`/admin/users/${u.Username}/tags`"), "the tags are saved");
  ok(
    flat.includes("const tagOptions = Array.isArray(data && data.tags)"),
    "the list comes from the server, so nothing can be invented"
  );
  ok(flat.includes('t(`tag.${tag}`, tag)'), "a tag label falls back to its value");
});


// ---------------------------------------------------------------------------
// The card and the view, rendered for real against a tiny DOM stub.
// ---------------------------------------------------------------------------
console.log("\nEmployee payroll cards");

const STUBS = `
  let profitSettingsCache = null;
  function profitLoadSettings() { return { currency: "EUR" }; }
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
    return node;
  }
  function t(key) { return key; }
  function fmt(text, vars) {
    return String(text).replace(/\\{(\\w+)\\}/g, (m, k) =>
      vars && vars[k] !== undefined ? String(vars[k]) : m
    );
  }
  function formatDateOnly(value) { return String(value); }
  function profitMoney(value) {
    const n = Number(value);
    return (Number.isFinite(n) ? n : 0).toFixed(2);
  }
  function localDateString() {
    return typeof __today === "string" ? __today : "2026-11-20";
  }
  function translateError(text) { return String(text || ""); }
  function toast() {}
  async function api(url, options) { return __api(url, options); }
  const Content = { children: [], replaceChildren(...kids) { this.children = kids; } };
  // The payment confirmation's neighbours in WorkPage.js.
  const CASH_CURRENCY_OPTIONS = [
    { label: "EUR", value: "EUR" },
    { label: "TRY", value: "TRY" },
  ];
  function getBranch() { return typeof __branch === "string" ? __branch : "Varna"; }
  function localDateTimeInputNow() { return "2026-11-20T12:00"; }
  function localDateTimeNow() { return "2026-11-20 12:00:00"; }
  function brokerMovementCreatedAt(picked) {
    const parts = String(picked || "").replace("T", " ").split(" ");
    if (!parts[0] || parts[0].length !== 10) return "2026-11-20 12:00:00";
    const time = parts[1] && parts[1].length === 5 ? parts[1] + ":00" : "12:00:00";
    return parts[0] + " " + time;
  }
  function dateFieldParseDateTime(value) {
    const parts = String(value || "").replace("T", " ").split(" ");
    if (!parts[0] || parts[0].length !== 10 || !parts[1]) return { iso: "", time: "" };
    return { iso: parts[0], time: parts[1].length === 5 ? parts[1] + ":00" : parts[1] };
  }
  let __modal = null;
  function openModal(title, form) { __modal = { title, form }; }
  function closeModal() { __modal = null; }
  function appConfirm() { return Promise.resolve(true); }
  function buildForm(spec, onSubmit, submitLabel) {
    const form = el("form", submitLabel, { class: "built-form" });
    form.spec = spec;
    form.submit = async (values) => { await onSubmit(Object.assign({}, values)); };
    return form;
  }
`;

const renderContext = () => {
  const ctx = { console };
  vm.createContext(ctx);
  vm.runInContext(CORE, ctx, { filename: "salary-core.js" });
  ok(SALARY_UI.length > 0, "the salary section is found");
  vm.runInContext(SALARY_UI, ctx, { filename: "WorkPage-salaries.js" });
  vm.runInContext(STUBS, ctx, { filename: "stubs.js" });
  ctx.__api = () => EMPTY_PAYROLL;
  return ctx;
};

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
const click = (node, event) => {
  const fake = event || { stopPropagation() {}, preventDefault() {} };
  for (const fn of node.handlers.click || []) fn(fake);
};

const EMPTY_PAYROLL = {
  period: "2026-11",
  currentPeriod: "2026-11",
  range: { from: "2026-11-01", to: "2026-11-30" },
  employees: [],
};

// Two people: a worker with two mistakes, and an outside employee.
const PAYROLL = {
  period: "2026-11",
  currentPeriod: "2026-11",
  range: { from: "2026-11-01", to: "2026-11-30" },
  employees: [
    {
      id: 1,
      kind: "worker",
      username: "worker1",
      name: "worker1",
      base: 2000,
      mistakes: [
        { id: 7, date: "2026-11-14", amount: 80, reason: "Wrong tariff" },
        { id: 9, date: "2026-11-20", amount: 150, reason: "Cash short" },
      ],
      count: 2,
      total: 230,
      net: 1770,
    },
    {
      id: 2,
      kind: "employee",
      username: null,
      name: "Ivan (driver)",
      base: 1700,
      mistakes: [],
      count: 0,
      total: 0,
      net: 1700,
    },
  ],
};


check("the card shows the pay, the total and the last mistake only", () => {
  const ctx = renderContext();
  const card = run(ctx, "salaryCardNode(__employee, '2026-11', {}, 1)", {
    __employee: PAYROLL.employees[0],
  });
  const text = renderText(card);
  ok(text.includes("worker1"), "the person is named");
  ok(text.includes("salary.kindWorker"), "the kind of person is said");
  ok(text.includes("1770.00 EUR"), "what is left to pay");
  ok(text.includes("230.00 EUR"), "the mistakes add up");
  ok(text.includes("salary.mistakeMany"), "the chip counts the mistakes");
  ok(text.includes("2026-11-20") && text.includes("Cash short"), "the last mistake");
  ok(text.includes("150.00 EUR"), "with its amount");
  ok(!text.includes("2026-11-14"), "the earlier mistake is not on the card");
  ok(!text.includes("Wrong tariff"), "nor its reason");
  ok(!text.includes("salary.baseSalary"), "the base salary row is gone");
  eq(card.style.values["--salary-hue"], String(run(ctx, "salaryHue('worker1')")), "the hue");
  eq(card.style.animationDelay, "45ms", "the second card is staggered");
  ok(card.classes.includes("salary-card-docked"), "the card is marked as docked");
  const fill = findClass(card, "salary-bar-fill")[0];
  ok(fill, "the bar fill exists");
  eq(fill.style.width, "88.5%", "it shows how much of the salary is left");
});

check("a clean month shows an outside employee without a mistake line", () => {
  const ctx = renderContext();
  const card = run(ctx, "salaryCardNode(__employee, '2026-11', {}, 0)", {
    __employee: PAYROLL.employees[1],
  });
  const text = renderText(card);
  ok(text.includes("Ivan (driver)"), "the name");
  ok(text.includes("salary.kindEmployee"), "the outside employee kind");
  ok(text.includes("1700.00 EUR"), "the default salary");
  ok(text.includes("salary.noMistakes"), "the empty chip");
  ok(!text.includes("salary.lastMistake"), "no last-mistake line");
  ok(card.classes.includes("salary-card-clean"), "the card is marked as clean");
});

check("the position is shown on the card when the person has one", () => {
  const ctx = renderContext();
  const card = run(ctx, "salaryCardNode(__employee, '2026-11', {}, 0)", {
    __employee: { ...PAYROLL.employees[1], position: "Driver" },
  });
  const meta = findClass(card, "salary-ident-meta")[0];
  ok(meta, "the line under the name exists");
  eq(meta.text, "Driver", "the position replaces the kind");
});

check("adding an employee asks for name, position and salary", () => {
  const form = flatSalary.slice(
    flatSalary.indexOf("function salaryEmployeeForm()")
  );
  for (const field of ['key: "name"', 'key: "position"', 'key: "base"']) {
    ok(form.includes(field), field + " is asked for");
  }
  ok(form.includes('t("salary.position")'), "the position is labelled");
  ok(form.includes('t("salary.errPosition")'), "it must be filled in");
  ok(form.includes("name,\n          position,") || /name,\s*position,\s*baseSalary/.test(form),
    "the position is sent to the server");
});

check("a salary history draws its <details> months instead of pasting them as text", () => {
  ok(
    flat.includes("host.replaceChildren(...months.map(salaryMonthNode))"),
    "the month blocks are spread into the window"
  );
  ok(
    !flat.includes("host.replaceChildren(months.map(salaryMonthNode))"),
    "an array is never passed as one child (it becomes [object HTMLDetailsElement])"
  );
  ok(flat.includes('t("salary.historyEmpty")'), "an empty history says so");
});

check("the three click targets are wired", () => {
  const ctx = renderContext();
  const calls = [];
  const handlers = {
    onEditBase: () => calls.push("base"),
    onAddMistake: () => calls.push("add"),
    onHistory: () => calls.push("history"),
  };
  const card = run(ctx, "salaryCardNode(__employee, '2026-11', __handlers, 0)", {
    __employee: PAYROLL.employees[0],
    __handlers: handlers,
  });
  click(card);
  click(findClass(card, "salary-net-button")[0]);
  click(findClass(card, "salary-history-button")[0]);
  eq(calls, ["add", "base", "history"], "card, amount and mistakes row");

  // The keyboard does what a click does.
  calls.length = 0;
  for (const fn of card.handlers.keydown || []) {
    fn({ key: "Enter", preventDefault() {} });
  }
  eq(calls, ["add"], "Enter records a mistake");
});

check("the card can take the person off the payroll", () => {
  const ctx = renderContext();
  const calls = [];
  let stopped = 0;
  const card = run(ctx, "salaryCardNode(__employee, '2026-11', __handlers, 0)", {
    __employee: PAYROLL.employees[0],
    __handlers: { onRemove: (e) => calls.push(e.name) },
  });
  const removeBtn = findClass(card, "salary-card-remove")[0];
  ok(removeBtn, "the remove button is on the card");
  eq(
    removeBtn.attrs["aria-label"],
    "salary.removeFromPayroll",
    "and is labelled"
  );
  click(removeBtn, { stopPropagation() { stopped++; }, preventDefault() {} });
  eq(calls, ["worker1"], "it asks to remove that person");
  eq(stopped, 1, "and the card's own click (a mistake) is stopped");
});

check("the history window offers the way out of the payroll to anyone", () => {
  ok(
    flatSalary.includes('el("div", null, { class: "salary-history-actions" })'),
    "the footer is drawn for every person"
  );
  ok(
    !flatSalary.includes('if (employee.kind === "employee") {'),
    "not only an outside employee any more"
  );
  ok(
    flatSalary.includes('t("salary.removeFromPayroll")'),
    "the button says what it does"
  );
  ok(
    flatSalary.includes("salaryEmployeeRemoveAsk(employee)"),
    "and asks the same question as the card's ×"
  );
  ok(
    flatSalary.includes("onRemove: (employee) =>") &&
      flatSalary.includes("salaryEmployeeRemoveAsk(employee).catch"),
    "the card's × opens the confirmation"
  );
});


check("the payment confirmation is wired to the card and the server", () => {
  ok(
    flat.includes("onPay: (employee) => salaryPaymentForm(employee, periodKey)"),
    "the card's confirm button opens the payment form"
  );
  ok(
    flat.includes("onUndoPayment: (employee, payment) =>") &&
      flatSalary.includes("salaryPaymentUndoAsk(employee, periodKey, payment).catch"),
    "the undo button asks before deleting, for the payment that was clicked"
  );
  ok(
    flatSalary.includes('t("salary.confirmPayment")'),
    "the confirm button is labelled"
  );
  ok(
    flatSalary.includes('"salary.paidSummary"') &&
      flatSalary.includes('"salary.paidSummaryBank"') &&
      flatSalary.includes('"salary.paidSummaryBroker"'),
    "a paid card names the payment (and says so when the bank or Cash from Brokers paid it)"
  );
  ok(flatSalary.includes('t("salary.undoPayment")'), "and offers the undo");
  ok(
    flatSalary.includes("month.payment"),
    "a paid month is marked in the history"
  );
  ok(
    flat.includes("salaryPaymentForm") &&
      flat.includes("salaryPaymentUndoAsk"),
    "both sides of the payment live in the salary tab"
  );
});

check("an unpaid month offers the payment confirmation", () => {
  const ctx = renderContext();
  const calls = [];
  let stopped = 0;
  const card = run(ctx, "salaryCardNode(__employee, '2026-11', __handlers, 0)", {
    __employee: PAYROLL.employees[0],
    __handlers: { onPay: (e) => calls.push(e.name) },
  });
  const payBtn = findClass(card, "salary-pay-button")[0];
  ok(payBtn, "the confirm button is on the card");
  eq(payBtn.text, "salary.confirmPayment", "and labelled");
  eq(payBtn.disabled, false, "nothing is paid yet, so it is clickable");
  click(payBtn, { stopPropagation() { stopped++; }, preventDefault() {} });
  eq(calls, ["worker1"], "it asks to pay that person");
  eq(stopped, 1, "and stops the card's own click (a mistake)");
  eq(findClass(card, "salary-paid").length, 0, "no paid row yet");
  ok(!card.classes.includes("salary-card-paid"), "the card is not marked paid");
});

check("a paid month shows the payment and the way to undo it", () => {
  const ctx = renderContext();
  const seen = [];
  const calls = [];
  let stopped = 0;
  run(
    ctx,
    "fmt = (text, vars) => { __seen.push([text, vars || {}]); return String(text); };",
    { __seen: seen }
  );
  const paid = {
    ...PAYROLL.employees[0],
    payment: {
      id: 42,
      amount: 1770,
      currency: "EUR",
      branch: "Varna",
      paidAt: "2026-11-30 18:30:00",
      paidBy: "admin1",
      cashTransactionId: 900,
    },
  };
  const card = run(ctx, "salaryCardNode(__employee, '2026-11', __handlers, 0)", {
    __employee: paid,
    __handlers: { onUndoPayment: (e) => calls.push(e.name) },
  });
  ok(card.classes.includes("salary-card-paid"), "the card is marked paid");
  ok(findClass(card, "salary-paid").length === 1, "the paid row is drawn");
  eq(findClass(card, "salary-pay-button").length, 0, "the confirm button is gone");
  const summary = seen.find((entry) => entry[0] === "salary.paidSummary");
  ok(summary, "the paid summary is filled in");
  eq(summary[1].amount, "1770.00 EUR", "with the amount paid");
  ok(String(summary[1].d).includes("2026-11-30"), "the day it was paid");
  eq(summary[1].u, "admin1", "and the admin who confirmed it");

  const undoBtn = findClass(card, "salary-paid-undo")[0];
  ok(undoBtn, "the undo button is on the paid row");
  eq(undoBtn.text, "salary.undoPayment", "labelled");
  click(undoBtn, { stopPropagation() { stopped++; }, preventDefault() {} });
  eq(calls, ["worker1"], "it asks to undo that payment");
  eq(stopped, 1, "and stops the card's own click");
});

check("nothing left to pay cannot be confirmed", () => {
  const ctx = renderContext();
  const card = run(ctx, "salaryCardNode(__employee, '2026-11', {}, 0)", {
    __employee: { ...PAYROLL.employees[0], base: 230, total: 230, net: 0 },
  });
  const payBtn = findClass(card, "salary-pay-button")[0];
  ok(payBtn, "the button is still shown");
  eq(payBtn.disabled, true, "but it cannot book an expense of nothing");
});

check("the payment payload carries the month, the branch and the picked moment", () => {
  const ctx = renderContext();
  const payload = json(ctx, "salaryPaymentPayload(__o)", {
    __o: {
      period: "2026-11",
      branch: "Varna",
      currency: "try",
      createdAt: "2026-11-19 18:30:00",
      date: "2026-11-19",
      time: "18:30:00",
      tzOffset: 120,
    },
  });
  eq(payload.period, "2026-11", "the salary month");
  eq(payload.branch, "Varna", "the drawer the money leaves");
  eq(payload.currency, "TRY", "the currency the admin picked");
  eq(payload.CreatedAt, "2026-11-19 18:30:00", "the local moment");
  eq(payload.date, "2026-11-19", "the picked day");
  eq(payload.time, "18:30:00", "and its time");
  eq(payload.TzOffset, 120, "the client's offset");
  eq(payload.method, "cash", "the drawer is the default source");
  ok(!("amount" in payload), "no amount: the server works out the month's own");

  // A part, from the bank account.
  const part = json(ctx, "salaryPaymentPayload(__o)", {
    __o: {
      period: "2026-11",
      branch: "Varna",
      currency: "EUR",
      method: " BANK ",
      amount: 500,
    },
  });
  eq(part.method, "bank", "the bank can be named");
  eq(part.amount, 500, "a part travels as its own amount");

  // A part, out of Cash from Brokers.
  const fromBroker = json(ctx, "salaryPaymentPayload(__o)", {
    __o: {
      period: "2026-11",
      branch: "Varna",
      currency: "EUR",
      method: " BROKER ",
      amount: 200,
    },
  });
  eq(fromBroker.method, "broker", "Cash from Brokers can be named");
  eq(fromBroker.amount, 200, "and carries its own amount");

  const blank = json(ctx, "salaryPaymentPayload(__o)", {
    __o: { period: "2026-11", branch: "Varna", currency: "EUR", amount: "" },
  });
  ok(!("amount" in blank), "an empty amount is no amount at all");

  const fallback = json(ctx, "salaryPaymentPayload(__o)", {
    __o: { period: "2026-11", branch: "Varna", currency: "usd" },
  });
  eq(fallback.currency, "EUR", "an unknown currency falls back to euros");
  ok(!("date" in fallback), "no picked day travels as no date");
});


// The view itself: the fetch, the totals, the month that is followed.
const renderView = async (ctx, today, payroll) => {
  ctx.__today = today;
  const requested = [];
  ctx.__api = (url) => {
    requested.push(url);
    if (typeof payroll === "function") return payroll(url);
    return payroll;
  };
  await run(ctx, "employeesView()");
  return requested;
};

(async () => {
  await checkAsync("the view asks for the salary month being paid and shows the people", async () => {
    const ctx = renderContext();
    // In December the November salary is paid: the tab opens on 2026-11.
    const requested = await renderView(ctx, "2026-12-20", PAYROLL);
    eq(requested, ["/admin/payroll?period=2026-11"], "the month being paid is read");
    const host = { tag: "main", text: "", children: run(ctx, "Content.children") };
    const text = renderText(host);
    ok(text.includes("salary.employeesCount"), "the people card");
    ok(text.includes("3700.00 EUR"), "the base payroll (2000 + 1700)");
    ok(text.includes("230.00 EUR"), "the mistakes");
    ok(text.includes("3470.00 EUR"), "what is left to pay");
    eq(collect(host, "article").length, 2, "one card per person");
    eq(
      collect(host, "div").filter((node) => node.classes.includes("salary-stat")).length,
      4,
      "the four totals"
    );
    ok(text.includes("2026-11-01 – 2026-11-30"), "the month is named by its days");
  });

  await checkAsync("an empty payroll says so instead of drawing a grid", async () => {
    const ctx = renderContext();
    await renderView(ctx, "2026-12-20", EMPTY_PAYROLL);
    const host = { tag: "main", text: "", children: run(ctx, "Content.children") };
    ok(renderText(host).includes("salary.noEmployees"), "the empty message");
    eq(collect(host, "article").length, 0, "no cards");
  });

  await checkAsync("a failing read says what happened and keeps the month", async () => {
    const ctx = renderContext();
    await renderView(ctx, "2026-12-20", () => {
      throw new Error("nope");
    });
    const host = { tag: "main", text: "", children: run(ctx, "Content.children") };
    ok(renderText(host).includes("errorPrefix"), "the error is shown");
    eq(run(ctx, "salaryPeriodState"), "2026-11", "the month is unchanged");
  });

  await checkAsync("the month being paid follows the server into the next one", async () => {
    const ctx = renderContext();
    // The window is still on November, the server has already moved on to
    // December (in January the December salary is paid).
    run(ctx, "salaryPeriodState = '2026-11'; salaryPeriodCurrent = true;");
    const requested = await renderView(ctx, "2027-01-01", {
      ...PAYROLL,
      period: "2026-12",
      currentPeriod: "2026-12",
      range: { from: "2026-12-01", to: "2026-12-31" },
      employees: [],
    });
    eq(requested, ["/admin/payroll?period=2026-11", "/admin/payroll?period=2026-12"],
      "the new month is read instead");
    eq(run(ctx, "salaryPeriodState"), "2026-12", "and stays on screen");
  });

  await checkAsync("a month the admin picked stays until he moves it", async () => {
    const ctx = renderContext();
    await renderView(ctx, "2026-12-20", PAYROLL);
    run(ctx, "salaryGo('2026-09')");
    // salaryGo repaints in the background; wait for it, then read the state.
    await new Promise((resolve) => setTimeout(resolve, 0));
    eq(run(ctx, "salaryPeriodState"), "2026-09", "the picked month is kept");
  });

  await checkAsync("removal confirms first and only then deletes the payroll row", async () => {
    const ctx = renderContext();
    const asked = [];
    const calls = [];
    ctx.__asked = asked;
    ctx.__answer = true;
    ctx.__api = (url, options) => {
      if (options && options.method === "DELETE") calls.push(url);
      if (url.startsWith("/admin/payroll?")) return EMPTY_PAYROLL;
      return {};
    };
    run(
      ctx,
      "appConfirm = (prompt, opts) => { __asked.push([prompt, opts && opts.danger]); return Promise.resolve(__answer); }"
    );

    await run(ctx, "salaryEmployeeRemoveAsk(__employee)", {
      __employee: PAYROLL.employees[0],
    });
    eq(calls, ["/admin/payroll/employees/1"], "the worker's payroll row is deleted");
    eq(asked.length, 1, "the admin is asked first");
    ok(
      asked[0][0].includes("salary.untrackWorkerConfirm"),
      "a worker's account is said to stay"
    );
    eq(asked[0][1], true, "as a dangerous action");
    await new Promise((resolve) => setTimeout(resolve, 0));

    // Refusing the question writes nothing.
    ctx.__answer = false;
    await run(ctx, "salaryEmployeeRemoveAsk(__employee)", {
      __employee: PAYROLL.employees[0],
    });
    eq(calls.length, 1, "a refused removal sends nothing");

    // An outside employee has no account: its own warning is used.
    ctx.__answer = true;
    await run(ctx, "salaryEmployeeRemoveAsk(__employee)", {
      __employee: PAYROLL.employees[1],
    });
    eq(
      calls,
      ["/admin/payroll/employees/1", "/admin/payroll/employees/2"],
      "the outside employee's row is deleted"
    );
    ok(
      asked[asked.length - 1][0].includes("salary.removeEmployeeConfirm"),
      "with the outside-employee wording"
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  await checkAsync("confirming the payment posts the month, the branch, the currency and the moment", async () => {
    const ctx = renderContext();
    const calls = [];
    ctx.__api = (url, options) => {
      calls.push({ url, options });
      return {};
    };
    run(ctx, "salaryPaymentForm(__employee, '2026-11')", {
      __employee: PAYROLL.employees[0],
    });
    const modal = run(ctx, "__modal");
    ok(modal, "the payment window opens");
    ok(modal.title.includes("salary.payTitle"), "titled as the payment");
    const form = collect(modal.form, "form")[0];
    ok(form, "the form is in the window");
    const currency = form.spec.find((s) => s.key === "currency");
    eq(currency.value, "EUR", "the payroll currency is the default");
    eq(currency.options.length, 2, "both currencies can be picked");
    const date = form.spec.find((s) => s.key === "date");
    eq(date.type, "datetime-local", "the admin picks the moment");
    eq(date.max, "2026-11-20", "a day that has not happened cannot be picked");
    const info = renderText(modal.form);
    ok(info.includes("salary.payInfo"), "the person, month and amount are named");
    ok(info.includes("salary.payExpenseHint"), "the expense is explained");

    await form.submit({ currency: "TRY", date: "2026-11-19T18:30" });
    const posted = calls.filter((call) => call.options && call.options.method === "POST");
    eq(posted.length, 1, "one confirmation request");
    eq(posted[0].url, "/admin/payroll/employees/1/payments", "the payment endpoint");
    const body = JSON.parse(posted[0].options.body);
    eq(body.period, "2026-11", "the salary month");
    eq(body.branch, "Varna", "the branch whose drawer pays it");
    eq(body.currency, "TRY", "the picked currency");
    eq(body.CreatedAt, "2026-11-19 18:30:00", "the local moment");
    eq(body.date, "2026-11-19", "the picked day");
    eq(body.time, "18:30:00", "and its time");
    eq(body.TzOffset, -new Date().getTimezoneOffset(), "the client's offset");
    ok(!("amount" in body), "the amount is the server's own figure");
    eq(run(ctx, "__modal"), null, "the window closes after the payment");
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  await checkAsync("undoing a payment confirms first and only then deletes it", async () => {
    const ctx = renderContext();
    const calls = [];
    const asked = [];
    ctx.__api = (url, options) => {
      if (options && options.method === "DELETE") calls.push(url);
      return {};
    };
    ctx.__confirmAnswer = true;
    ctx.__asked = asked;
    run(
      ctx,
      "appConfirm = (prompt, opts) => { __asked.push([prompt, opts && opts.danger]); return Promise.resolve(__confirmAnswer); }"
    );
    const paid = {
      ...PAYROLL.employees[0],
      payment: {
        id: 42,
        amount: 1770,
        currency: "EUR",
        paidAt: "2026-11-30 18:30:00",
        paidBy: "admin1",
      },
    };

    await run(ctx, "salaryPaymentUndoAsk(__employee, '2026-11')", {
      __employee: paid,
    });
    eq(calls, ["/admin/payroll/employees/1/payments/42"], "the payment is deleted");
    eq(asked.length, 1, "the admin is asked first");
    ok(
      asked[0][0].includes("salary.undoPaymentConfirm"),
      "with the payment's own question"
    );
    eq(asked[0][1], true, "as a dangerous action");
    await new Promise((resolve) => setTimeout(resolve, 0));

    // Refusing the question writes nothing.
    ctx.__confirmAnswer = false;
    await run(ctx, "salaryPaymentUndoAsk(__employee, '2026-11')", {
      __employee: paid,
    });
    eq(calls.length, 1, "a refused undo sends nothing");

    // A month that was never paid has nothing to undo.
    ctx.__confirmAnswer = true;
    await run(ctx, "salaryPaymentUndoAsk(__employee, '2026-11')", {
      __employee: PAYROLL.employees[0],
    });
    eq(calls.length, 1, "no payment, no request");
    eq(asked.length, 2, "and no question either");
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  await checkAsync("a partly paid month lists its parts and still offers the rest", async () => {
    const ctx = renderContext();
    const seen = [];
    const calls = [];
    run(
      ctx,
      "fmt = (text, vars) => { __seen.push([text, vars || {}]); return String(text); };",
      { __seen: seen }
    );
    const paid = {
      ...PAYROLL.employees[0],
      paid: 700,
      remaining: 1070,
      payments: [
        {
          id: 42,
          amount: 700,
          currency: "EUR",
          paidAt: "2026-11-15 10:00:00",
          paidBy: "admin1",
          method: "bank",
        },
      ],
    };
    const card = run(ctx, "salaryCardNode(__employee, '2026-11', __handlers, 0)", {
      __employee: paid,
      __handlers: {
        onPay: () => calls.push("pay"),
        onUndoPayment: (_employee, payment) => calls.push(`undo:${payment.id}`),
      },
    });
    ok(card.classes.includes("salary-card-partly"), "the card is marked as partly paid");
    ok(!card.classes.includes("salary-card-paid"), "and never as finished");
    eq(findClass(card, "salary-paid").length, 1, "the part that was paid is listed");
    const summary = seen.find((entry) => entry[0] === "salary.paidSummaryBank");
    ok(summary, "a payment from the bank says so");
    eq(summary[1].amount, "700.00 EUR", "with its own amount");
    const sofar = seen.find((entry) => entry[0] === "salary.paidSoFar");
    ok(sofar, "what is left is said next to it");
    eq(sofar[1].paid, "700.00 EUR", "what was paid");
    eq(sofar[1].remaining, "1070.00 EUR", "and what is still owed");
    const payBtn = findClass(card, "salary-pay-button")[0];
    ok(payBtn, "the rest can still be paid");
    eq(payBtn.text, "salary.payRest", "labelled as the rest");
    eq(payBtn.disabled, false, "and clickable");
    click(payBtn, { stopPropagation() {}, preventDefault() {} });
    click(findClass(card, "salary-paid-undo")[0], {
      stopPropagation() {},
      preventDefault() {},
    });
    eq(calls, ["pay", "undo:42"], "each button acts on the month or that payment");
  });

  await checkAsync("the payment form asks how much and from where", async () => {
    const ctx = renderContext();
    const calls = [];
    ctx.__api = (url, options) => {
      calls.push({ url, options });
      return {};
    };
    run(ctx, "salaryPaymentForm(__employee, '2026-11')", {
      __employee: {
        ...PAYROLL.employees[0],
        paid: 700,
        remaining: 1070,
        payments: [
          {
            id: 42,
            amount: 700,
            currency: "EUR",
            paidAt: "2026-11-15 10:00:00",
            paidBy: "admin1",
          },
        ],
      },
    });
    const modal = run(ctx, "__modal");
    const form = collect(modal.form, "form")[0];
    const amount = form.spec.find((s) => s.key === "amount");
    ok(amount, "the amount is asked for");
    eq(amount.value, 1070, "starting at what is still owed");
    eq(amount.max, "1070", "and capped at it");
    eq(amount.min, "0.01", "a part is at least a cent");
    eq(amount.step, "0.01", "cents are allowed");
    const method = form.spec.find((s) => s.key === "method");
    ok(method, "the source is asked for");
    eq(method.value, "cash", "the office drawer is the default");
    eq(
      method.options.map((option) => option.value),
      ["cash", "broker", "bank"],
      "the office drawer, Cash from Brokers or the bank account"
    );
    eq(
      run(ctx, "salaryPayHintKey('broker')"),
      "salary.payBrokerHint",
      "Cash from Brokers has its own explanation"
    );
    eq(
      run(ctx, "salaryRecordedKey('broker')"),
      "salary.paymentRecordedBroker",
      "and its own confirmation"
    );
    ok(typeof method.onChange === "function", "the hint follows the pick");
    ok(
      renderText(modal.form).includes("salary.payExpenseHint"),
      "the drawer is explained first"
    );

    // A part from the bank: the amount and the source travel.
    await form.submit({
      amount: 500,
      method: "bank",
      currency: "EUR",
      date: "2026-11-19T18:30",
    });
    const posted = calls.filter((call) => call.options && call.options.method === "POST");
    eq(posted.length, 1, "one confirmation");
    const body = JSON.parse(posted[0].options.body);
    eq(body.amount, 500, "the part that is paid now");
    eq(body.method, "bank", "and where it comes from");

    // A part out of Cash from Brokers: the source travels as "broker".
    await form.submit({
      amount: 300,
      method: "broker",
      currency: "EUR",
      date: "2026-11-19T18:30",
    });
    const posts = calls.filter((call) => call.options && call.options.method === "POST");
    eq(posts.length, 2, "a second confirmation");
    const brokerBody = JSON.parse(posts[1].options.body);
    eq(brokerBody.amount, 300, "its own part");
    eq(brokerBody.method, "broker", "and Cash from Brokers as its source");
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  await checkAsync("the 'to pay' figure goes down when part of the month is paid", async () => {
    const ctx = renderContext();
    const card = run(ctx, "salaryCardNode(__employee, '2026-11', {}, 0)", {
      __employee: {
        ...PAYROLL.employees[0],
        paid: 700,
        remaining: 1070,
        payments: [
          {
            id: 42,
            amount: 700,
            currency: "EUR",
            paidAt: "2026-11-15 10:00:00",
            paidBy: "admin1",
          },
        ],
      },
    });
    eq(
      findClass(card, "salary-net-value")[0].text,
      "1070.00 EUR",
      "what is still owed, not the month's untouched net"
    );
    eq(
      findClass(card, "salary-bar-fill")[0].style.width,
      "53.5%",
      "the bar shows what is left of the base salary too"
    );
    ok(
      !renderText(card).includes("1770.00 EUR"),
      "the untouched net is no longer called the 'to pay' figure"
    );
  });

  await checkAsync("the client works the rest out of the payments when the server sent no figure", async () => {
    const ctx = renderContext();
    const card = run(ctx, "salaryCardNode(__employee, '2026-11', {}, 0)", {
      __employee: {
        ...PAYROLL.employees[0],
        payments: [
          {
            id: 42,
            amount: 500,
            currency: "EUR",
            paidAt: "2026-11-15 10:00:00",
            paidBy: "admin1",
          },
          {
            id: 43,
            amount: 200,
            currency: "EUR",
            paidAt: "2026-11-20 10:00:00",
            paidBy: "admin1",
          },
        ],
      },
    });
    eq(
      findClass(card, "salary-net-value")[0].text,
      "1070.00 EUR",
      "net 1770 less the 700 already paid"
    );
  });

  await checkAsync("the 'to pay' total above the cards is what is still owed after the payments", async () => {
    const ctx = renderContext();
    const totalsOf = (grid) =>
      collect(grid, "div")
        .filter((node) => node.classes.includes("salary-stat"))
        .map((node) => renderText(node));
    const grid = run(ctx, "salarySummaryNodes(__employees)", {
      __employees: [
        { ...PAYROLL.employees[0], paid: 700, remaining: 1070 },
        PAYROLL.employees[1],
      ],
    });
    const toPay = totalsOf(grid).find((text) => text.includes("salary.toPay"));
    ok(toPay, "the to-pay total is drawn");
    ok(toPay.includes("2770.00 EUR"), "1070 + 1700 is what is still to pay");
    ok(!toPay.includes("3470.00 EUR"), "not the untouched net of the month");

    const done = run(ctx, "salarySummaryNodes(__employees)", {
      __employees: [
        { ...PAYROLL.employees[0], paid: 1770, remaining: 0 },
        PAYROLL.employees[1],
      ],
    });
    ok(
      totalsOf(done)
        .find((text) => text.includes("salary.toPay"))
        .includes("1700.00 EUR"),
      "a month paid in full owes nothing more"
    );
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exitCode = failed === 0 ? 0 : 1;
})();

