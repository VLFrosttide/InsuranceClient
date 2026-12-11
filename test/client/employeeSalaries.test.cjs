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
  await checkAsync("the view asks for the salary month and shows the people", async () => {
    const ctx = renderContext();
    const requested = await renderView(ctx, "2026-11-20", PAYROLL);
    eq(requested, ["/admin/payroll?period=2026-11"], "the open month is read");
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
    await renderView(ctx, "2026-11-20", EMPTY_PAYROLL);
    const host = { tag: "main", text: "", children: run(ctx, "Content.children") };
    ok(renderText(host).includes("salary.noEmployees"), "the empty message");
    eq(collect(host, "article").length, 0, "no cards");
  });

  await checkAsync("a failing read says what happened and keeps the month", async () => {
    const ctx = renderContext();
    await renderView(ctx, "2026-11-20", () => {
      throw new Error("nope");
    });
    const host = { tag: "main", text: "", children: run(ctx, "Content.children") };
    ok(renderText(host).includes("errorPrefix"), "the error is shown");
    eq(run(ctx, "salaryPeriodState"), "2026-11", "the month is unchanged");
  });

  await checkAsync("an open month follows the server across the 1st", async () => {
    const ctx = renderContext();
    // The window is still on November, the server has already opened December.
    run(ctx, "salaryPeriodState = '2026-11'; salaryPeriodCurrent = true;");
    const requested = await renderView(ctx, "2026-12-01", {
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
    await renderView(ctx, "2026-11-20", PAYROLL);
    run(ctx, "salaryGo('2026-09')");
    // salaryGo repaints in the background; wait for it, then read the state.
    await new Promise((resolve) => setTimeout(resolve, 0));
    eq(run(ctx, "salaryPeriodState"), "2026-09", "the picked month is kept");
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exitCode = failed === 0 ? 0 : 1;
})();

