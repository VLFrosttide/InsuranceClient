"use strict";

// Node test for the admin Profits tab (renderer/WorkPage/WorkPage.js).
//
// The tab is special because its inputs must never leave the computer: the
// Bulins prices and the per-policy profits live in localStorage and the report
// is summed in the browser from the policies /admin/insurances already returns.
// These checks pin:
//   - the settings round-trip (localStorage, defaults, a broken entry),
//   - Income = price, Bulins payment = Bulins price - small profit,
//     clean profit = price - Bulins price + small profit
//     (so income = Bulins payment + clean profit),
//   - walk-in and broker policies reported apart, each from its own price,
//   - what counts: border policies; a lira one at its branch's euro tariff; an
//     annulled one only when the broker pays for it (broker fault) and then with
//     the fee that was kept and nothing to Bulins; deleted, refunded-annulled,
//     unpriced and hand-priced (medical / civil liability) policies never,
//   - the daily / monthly / per-type / per-duration / per-channel grouping,
//   - the day/month/custom period stepping behind the arrow buttons, and that a
//     picked date recalculates the report at once (no Calculate, no rebuild),
//   - the tab is in the ADMIN navigation only and the section only reads (the
//     policies and the branch tariffs), never uploads the inputs.
//
// Run with:  node test/client/profitsReport.test.cjs   (or: npm test)

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.join(__dirname, "..", "..");
const WORKPAGE_JS = path.join(ROOT, "renderer", "WorkPage", "WorkPage.js");
const COMMON_JS = path.join(ROOT, "renderer", "common.js");
const WORKPAGE_CSS = path.join(ROOT, "renderer", "WorkPage", "WorkPage.css");

const src = fs.readFileSync(WORKPAGE_JS, "utf8");
const common = fs.readFileSync(COMMON_JS, "utf8");
const css = fs.readFileSync(WORKPAGE_CSS, "utf8");

let passed = 0;
let failed = 0;
function check(name, fn) {
  try {
    fn();
    passed++;
    console.log("  PASS  " + name);
  } catch (err) {
    failed++;
    console.log("  FAIL  " + name + "  -> " + (err && err.message ? err.message : err));
  }
}
function ok(cond, msg) {
  if (!cond) throw new Error(msg || "expected truthy");
}
function eq(actual, expected, msg) {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error((msg || "values differ") + ` (got ${a}, want ${b})`);
}

// ---------------------------------------------------------------------------
// Load the real Profits section in a bare context (no DOM: the pure report
// helpers are what these checks exercise).
// ---------------------------------------------------------------------------
function sliceOf(text, startMarker, endMarker) {
  const start = text.indexOf(startMarker);
  ok(start >= 0, `marker not found: ${startMarker}`);
  const end = endMarker ? text.indexOf(endMarker, start) : -1;
  ok(end > start, `end marker not found: ${endMarker}`);
  return text.slice(start, end);
}
function slice(startMarker, endMarker) {
  return sliceOf(src, startMarker, endMarker);
}

const vehicleBlock = slice("function pricingVehicleKey(", "\n// MySQL flags arrive");
// The kind helpers decide which products belong in this (border tariff) report.
const kindsBlock = slice(
  'const BORDER_KIND = "border";',
  "// Duration dropdown options (values in days)"
);
// The Profits section runs from its local-storage key to the next admin
// section ("Employee statistics"), which now sits between it and the navigation
// setup. Keeping the boundary explicit means the checks below only ever count
// this section's own API calls.
const profitsBlock = slice(
  "const PROFIT_SETTINGS_KEY",
  "\n// Admin > Employee statistics"
);

const CTX = {
  // The real helpers the section calls (same code as the app, kept small).
  localDateString(d = new Date()) {
    const p = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  },
  nextLocalDate(dateString) {
    const [y, m, d] = dateString.split("-").map(Number);
    return CTX.localDateString(new Date(y, m - 1, d + 1));
  },
  previousLocalDate(dateString) {
    const [y, m, d] = dateString.split("-").map(Number);
    return CTX.localDateString(new Date(y, m - 1, d - 1));
  },
  t(key, fallback) {
    // One template with a placeholder, so the warning's {n} substitution is
    // exercised as well.
    if (key === "profits.unpriced") return "{n} unpriced policies";
    if (key === "profits.refunded") return "{n} refunded annulments";
    return fallback !== undefined ? fallback : key;
  },
  localStorage: null,
};
vm.createContext(CTX);
const store = new Map();
CTX.localStorage = {
  getItem: (key) => (store.has(key) ? store.get(key) : null),
  setItem: (key, value) => store.set(key, String(value)),
  removeItem: (key) => store.delete(key),
};
vm.runInContext(vehicleBlock + "\n" + kindsBlock + "\n" + profitsBlock, CTX, {
  filename: "WorkPage.js#profits",
});

// ---------------------------------------------------------------------------
// A tiny DOM, just enough for el()/renderTable()/the report builders. This runs
// the real rendering code, so a label or a column that stopped existing fails
// here instead of only in the app.
// ---------------------------------------------------------------------------
function makeElement(tag) {
  return {
    tagName: String(tag || "").toUpperCase(),
    className: "",
    textContent: "",
    title: "",
    hidden: false,
    disabled: false,
    value: "",
    children: [],
    attributes: {},
    dataset: {},
    appendChild(child) {
      this.children.push(child);
      return child;
    },
    replaceChildren(...nodes) {
      this.children = nodes.filter(Boolean);
    },
    setAttribute(name, value) {
      this.attributes[name] = String(value);
      if (name === "class") this.className = String(value);
    },
    getAttribute(name) {
      return this.attributes[name];
    },
    addEventListener() {},
    classList: { add() {}, remove() {}, toggle() {} },
    querySelector() {
      return null;
    },
  };
}
CTX.document = { createElement: makeElement };
CTX.input = (type, value) => {
  const node = makeElement("input");
  node.type = type || "text";
  if (value !== undefined && value !== null) node.value = value;
  return node;
};
CTX.formatDateOnly = (value) => {
  const day = CTX.profitDayOf(value);
  return day ? `${day.slice(8, 10)}-${day.slice(5, 7)}-${day.slice(0, 4)}` : "";
};
CTX.dateFieldMonthLabel = (iso) => {
  const day = CTX.profitDayOf(iso);
  return day ? `${day.slice(0, 7)}` : "";
};
CTX.fmt = (text, vars) =>
  String(text).replace(/\{(\w+)\}/g, (m, k) =>
    vars && vars[k] !== undefined ? String(vars[k]) : m
  );
// The section's failure line goes through the real translator in the app; here
// the message is returned as it came, which is all these checks need.
CTX.translateError = (message) => String(message || "");

const elBlock = sliceOf(
  common,
  "function el(tag, text, attrs) {",
  "\n// Password visibility toggle"
);
const moneyBlock = slice(
  "function money(value) {",
  "\n// The amount a worker should charge"
);
const renderTableBlock = slice("function renderTable(", "\n// Sortable tables");
vm.runInContext(
  [elBlock, moneyBlock, renderTableBlock].join("\n"),
  CTX,
  { filename: "WorkPage.js#render" }
);

function walk(node, visit) {
  if (!node) return;
  visit(node);
  for (const child of node.children || []) walk(child, visit);
}

// A policy row as /admin/insurances returns it (prices are strings).
function policy(overrides) {
  return {
    BlancNumber: "b",
    Price: "40.00",
    CurrencyType: "EUR",
    Otomobil: "Automobile",
    Duration: 15,
    CreationDate: "2026-11-02 10:00:00",
    PaymentType: "Cash",
    BrokerId: null,
    Annulled: 0,
    Deleted: 0,
    ...overrides,
  };
}

console.log("Profits — local Bulins prices, profit report and period paging");

check("settings start empty and a typed value survives a reload", () => {
  store.clear();
  const empty = CTX.profitLoadSettings();
  eq(empty.currency, "EUR");
  eq(empty.bulins.Auto["15"], "");
  eq(empty.profit.Bus["90"], "");

  empty.bulins.Auto["15"] = "40,50";
  empty.profit.Motor["90"] = "3";
  empty.currency = "TRY";
  eq(CTX.profitSaveSettings(empty), true);

  const loaded = CTX.profitLoadSettings();
  eq(loaded.bulins.Auto["15"], "40,50", "the typed text is kept");
  eq(loaded.profit.Motor["90"], "3");
  eq(loaded.currency, "TRY");
  ok(CTX.profitSettingsHasValues(loaded), "a filled grid is recognised");
});

check("a broken stored value falls back to clean settings", () => {
  store.clear();
  store.set("profitSettings.v1", "{not json");
  const loaded = CTX.profitLoadSettings();
  eq(loaded.bulins.Auto["15"], "");
  eq(loaded.currency, "EUR");

  store.set(
    "profitSettings.v1",
    JSON.stringify({ currency: "USD", bulins: { Auto: { 15: 12, Nope: 1 } } })
  );
  const cleaned = CTX.profitLoadSettings();
  eq(cleaned.currency, "EUR", "only the currencies the app knows");
  eq(cleaned.bulins.Auto["15"], "12");
  eq(cleaned.bulins.Nope, undefined, "unknown types are ignored");
});

check("prices accept a comma and ignore a currency sign", () => {
  eq(CTX.profitNumber(" 40,50 € "), 40.5);
  eq(CTX.profitNumber("181"), 181);
  eq(CTX.profitNumber("0"), 0);
  eq(Number.isNaN(CTX.profitNumber("")), true);
  eq(Number.isNaN(CTX.profitNumber("  ")), true);
});

check("Bulins payment = Bulins price - profit; profit = price - Bulins price + profit", () => {
  const settings = CTX.profitDefaultSettings();
  settings.bulins.Auto["15"] = "40";
  settings.profit.Auto["15"] = "5";
  const amounts = CTX.profitPolicyAmounts(policy({}), settings);
  eq(amounts.type, "Auto");
  eq(amounts.durationKey, "15");
  eq(amounts.priced, true);
  eq(amounts.broker, false);
  eq(amounts.income, 40);
  eq(amounts.bulins, 35, "40 - 5: the profit stays with us");
  eq(amounts.profit, 5, "40 - 35, i.e. price - Bulins price + 5");
  eq(
    CTX.profitRound(amounts.bulins + amounts.profit),
    CTX.profitRound(amounts.income),
    "the two add up to the price"
  );
});

check("the three lines hold for any price and any profit", () => {
  // Income = price, Bulins payment = Bulins price - profit,
  // Profit = price - Bulins price + profit, and the two add up to the price.
  for (const [price, bulinsPrice, share] of [
    ["25.00", "20.45", "3.63"],
    ["40.00", "35.79", "8.29"],
    ["19.00", "20.45", "3.63"],
    ["100.00", "99", "27.64"],
  ]) {
    const settings = CTX.profitDefaultSettings();
    settings.bulins.Auto["15"] = bulinsPrice;
    settings.profit.Auto["15"] = share;
    const a = CTX.profitPolicyAmounts(policy({ Price: price }), settings);
    eq(CTX.profitRound(a.income), Number(price), `income for ${price}`);
    eq(
      CTX.profitRound(a.bulins),
      CTX.profitRound(Number(bulinsPrice) - Number(share)),
      `Bulins payment for ${price}`
    );
    eq(
      CTX.profitRound(a.profit),
      CTX.profitRound(Number(price) - Number(bulinsPrice) + Number(share)),
      `Profit for ${price}`
    );
    eq(
      CTX.profitRound(a.bulins + a.profit),
      CTX.profitRound(a.income),
      `income = Bulins payment + profit for ${price}`
    );
  }
});

check("a walk-in and a broker policy use their own price", () => {
  // The example from the shop: a 15-day car policy is 25 EUR for a walk-in and
  // 21 EUR for the broker Ahmed, Bulins charges 20.45 and our profit is 3.63.
  const settings = CTX.profitDefaultSettings();
  settings.bulins.Auto["15"] = "20.45";
  settings.profit.Auto["15"] = "3.63";
  const walkIn = CTX.profitPolicyAmounts(policy({ Price: "25.00" }), settings);
  eq(walkIn.broker, false);
  eq(walkIn.bulins, 16.82, "20.45 - 3.63");
  eq(CTX.profitRound(walkIn.profit), 8.18, "25 - 16.82");
  const broker = CTX.profitPolicyAmounts(
    policy({ Price: "21.00", BrokerId: 7, PaymentType: "Broker" }),
    settings
  );
  eq(broker.broker, true);
  eq(broker.bulins, 16.82, "the same Bulins price, whatever the channel");
  eq(CTX.profitRound(broker.profit), 4.18, "21 - 16.82");
});

check("a broker is recognised by its id or its payment type", () => {
  eq(CTX.profitPolicyIsBroker(policy({})), false);
  eq(CTX.profitPolicyIsBroker(policy({ BrokerId: 7 })), true);
  eq(CTX.profitPolicyIsBroker(policy({ BrokerId: "7" })), true);
  eq(CTX.profitPolicyIsBroker(policy({ BrokerId: 0, PaymentType: "Broker" })), true);
  eq(CTX.profitPolicyIsBroker(policy({ BrokerId: "", PaymentType: "Card" })), false);
});

check("an express policy's folded fee is added as clean profit", () => {
  // The fee is folded into Price at creation. The Bulins cost stays the same
  // tariff-grid value, so the whole fee lands in clean profit; it is never
  // charged to Bulins.
  const settings = CTX.profitDefaultSettings();
  settings.bulins.Auto["15"] = "40";
  settings.profit.Auto["15"] = "5";
  const standard = CTX.profitPolicyAmounts(
    policy({ Price: "40.00", Otomobil: "Automobile", Duration: 15 }),
    settings
  );
  const express = CTX.profitPolicyAmounts(
    policy({
      Price: "50.00",
      OrderType: "express",
      ExpressFee: "10.00",
      Otomobil: "Automobile",
      Duration: 15,
    }),
    settings
  );
  eq(standard.income, 40);
  eq(standard.profit, 5, "40 - 40 + 5");
  eq(express.income, 50, "the price includes the folded fee");
  eq(express.bulins, standard.bulins, "Bulins is still paid the same");
  eq(express.profit, 15, "the 10 EUR fee is pure profit on top");
  eq(CTX.profitExpressFee(policy({ OrderType: "express", ExpressFee: "10" })), 10);
  eq(CTX.profitExpressFee(policy({ OrderType: "standard" })), 0);
});

check("a lira express policy converted to euros adds its EUR fee to profit", () => {
  // The euro income of a lira sale comes from the branch tariff, which has no
  // express fee; the recorded EUR fee is added on top so it still lands in
  // clean profit.
  const settings = CTX.profitDefaultSettings();
  settings.bulins.Auto["15"] = "40";
  settings.profit.Auto["15"] = "5";
  const converted = CTX.profitPolicyAmounts(
    policy({
      Price: "1000.00",
      CurrencyType: "TRY",
      OrderType: "express",
      ExpressFee: "10.00",
    }),
    settings,
    { income: 40 }
  );
  eq(converted.income, 50, "the euro tariff plus the EUR express fee");
  eq(converted.profit, 15, "40 - 40 + 5 + the 10 fee");
});

check("a policy with no Bulins price is skipped, not guessed", () => {
  const settings = CTX.profitDefaultSettings();
  const amounts = CTX.profitPolicyAmounts(policy({}), settings);
  eq(amounts.priced, false);
  eq(amounts.bulins, 0);
  eq(amounts.profit, 0, "nothing is counted for it");
});

check("legacy types and durations land in the Other cells", () => {
  const settings = CTX.profitDefaultSettings();
  settings.bulins.Other.other = "20";
  settings.profit.Other.other = "2";
  const amounts = CTX.profitPolicyAmounts(
    policy({ Otomobil: "Boat", Duration: 365, Price: "20" }),
    settings
  );
  eq(amounts.type, "Other");
  eq(amounts.durationKey, "other");
  eq(amounts.bulins, 18, "20 - 2");
  eq(amounts.profit, 2, "20 - 18");

  // "Otomobil" is the legacy spelling of a car, so it uses the Auto cells.
  const legacy = CTX.profitPolicyAmounts(
    policy({ Otomobil: "Otomobil", Duration: 30 }),
    settings
  );
  eq(legacy.type, "Auto");
  eq(legacy.durationKey, "30");

  const motor = CTX.profitPolicyAmounts(
    policy({ Otomobil: "Motor", Duration: 30 }),
    settings
  );
  eq(motor.type, "Motor");
  eq(motor.durationKey, "30");
});

// ---------------------------------------------------------------------------
// The report
// ---------------------------------------------------------------------------
function reportSettings() {
  const settings = CTX.profitDefaultSettings();
  settings.bulins.Auto["15"] = "40";
  settings.profit.Auto["15"] = "5";
  settings.bulins.Auto["90"] = "9";
  settings.profit.Auto["90"] = "0";
  settings.bulins.Motor["30"] = "30";
  settings.profit.Motor["30"] = "1";
  return settings;
}

const policies = [
  policy({ BlancNumber: "1", CreationDate: "2026-11-02 10:00:00" }),
  policy({ BlancNumber: "2", CreationDate: "2026-11-02 18:30:00" }),
  policy({
    BlancNumber: "3",
    Price: "9.00",
    Duration: 90,
    CreationDate: "2026-11-05 09:00:00",
  }),
  policy({
    BlancNumber: "4",
    Otomobil: "Motor",
    Duration: 30,
    Price: "31",
    CreationDate: "2026-11-05 12:00:00",
  }),
  // Left out of every figure below.
  policy({
    BlancNumber: "annulled",
    Annulled: 1,
    AnnulFee: 9,
    CreationDate: "2026-11-02 11:00:00",
  }),
  policy({ BlancNumber: "deleted", Deleted: "1", CreationDate: "2026-11-02 12:00:00" }),
  policy({ BlancNumber: "try", CurrencyType: "TRY", CreationDate: "2026-11-02 13:00:00" }),
  // Outside the reported period.
  policy({ BlancNumber: "old", CreationDate: "2026-10-30 08:00:00" }),
];

check("income sums the prices, without annulled, deleted and other currencies", () => {
  const report = CTX.profitReport(
    policies,
    reportSettings(),
    "2026-11-01",
    "2026-11-30"
  );
  eq(report.currency, "EUR");
  eq(report.totals.policies, 4);
  eq(report.totals.income, 120);
  eq(report.totals.bulins, 108, "the Bulins prices minus the profit kept on them");
  eq(report.totals.profit, 12);
  eq(
    CTX.profitRound(report.totals.bulins + report.totals.profit),
    report.totals.income,
    "the payment and the clean profit add up to the total insurance price"
  );
  eq(report.unpriced, 0);
  eq(report.otherCurrency, 1, "the TRY policy is counted separately");
  // Every fixture policy is a walk-in, so no broker figure is produced.
  eq(report.walkIn.policies, 4);
  eq(report.walkIn.profit, 12);
  eq(report.broker.policies, 0);
  eq(report.broker.profit, 0);
});

check("walk-in and broker profit are reported apart", () => {
  const settings = CTX.profitDefaultSettings();
  settings.bulins.Auto["15"] = "20.45";
  settings.profit.Auto["15"] = "3.63";
  const report = CTX.profitReport(
    [
      policy({ BlancNumber: "walk", Price: "25.00" }),
      policy({
        BlancNumber: "broker",
        Price: "21.00",
        BrokerId: 7,
        PaymentType: "Broker",
        CreationDate: "2026-11-02 11:00:00",
      }),
    ],
    settings,
    "2026-11-02",
    "2026-11-02"
  );
  eq(report.walkIn.profit, 8.18, "25 - 20.45 + 3.63");
  eq(report.broker.profit, 4.18, "21 - 20.45 + 3.63");
  eq(report.walkIn.bulins, 16.82, "20.45 - 3.63");
  eq(report.broker.bulins, 16.82, "20.45 - 3.63");
  eq(report.totals.profit, 12.36, "the two channels add up");
});

check("medical and civil liability policies are left out of the tariff report", () => {
  const report = CTX.profitReport(
    [
      policy({ BlancNumber: "border" }),
      policy({ BlancNumber: "med", Kind: "medical", Price: "500.00" }),
      policy({
        BlancNumber: "civil",
        Kind: "civil",
        Price: "300.00",
        CreationDate: "2026-11-02 11:00:00",
      }),
    ],
    reportSettings(),
    "2026-11-01",
    "2026-11-30"
  );
  eq(report.otherKind, 2, "the hand-priced policies are counted separately");
  eq(report.totals.policies, 1, "only border insurance is in the figures");
  eq(
    report.totals.income,
    40,
    "their hand-typed price is never measured against a border tariff"
  );
  eq(report.types.length, 1, "no medical / civil row in the breakdowns");
  eq(report.types[0].type, "Auto");
  eq(report.walkIn.policies, 1);
  const nodes = CTX.profitReportNodes(report);
  ok(
    nodes.some((node) => node.textContent === "profits.otherKind"),
    "the excluded hand-priced policies are mentioned"
  );
});

check("an annulled policy counts only when the broker pays for it", () => {
  // Auto/15 in reportSettings(): Bulins 40, small profit 5.
  const settings = reportSettings();
  const brokerFault = policy({
    Price: "1.00",
    Annulled: 1,
    AnnulReason: "broker",
    AnnulFee: 1,
  });
  const workerFault = policy({ Price: "0", Annulled: 1, AnnulReason: "worker" });
  const noFault = policy({ Price: "0", Annulled: 1, AnnulReason: "none" });
  const report = CTX.profitReport(
    [brokerFault, workerFault, noFault],
    settings,
    "2026-11-02",
    "2026-11-02"
  );
  // Only the fee the broker paid is money the company kept: it is the income,
  // and nothing is paid to Bulins for a policy that never flew.
  eq(report.totals, { policies: 1, income: 1, bulins: 0, profit: 1 });
  eq(report.refunded, 2, "the refunded annulments are left out");
  const nodes = CTX.profitReportNodes(report);
  ok(
    nodes.some((node) => node.textContent === "2 refunded annulments"),
    "the refunded annulments are mentioned under the cards"
  );
  eq(CTX.profitAnnulmentIsBrokerFault(brokerFault), true);
  eq(CTX.profitAnnulmentIsBrokerFault(workerFault), false);
  eq(CTX.profitAnnulmentIsBrokerFault(noFault), false);
  eq(CTX.profitAnnulmentIsBrokerFault(policy({})), false, "a live policy is not an annulment");
  // Its type and duration still put it in the breakdowns.
  eq(report.types, [{ type: "Auto", policies: 1, income: 1, bulins: 0, profit: 1 }]);
  const amounts = CTX.profitPolicyAmounts(brokerFault, settings);
  eq(amounts.priced, true, "an annulled policy needs no Bulins price");
  eq(amounts.bulins, 0);
  eq(amounts.profit, 1);
});

check("a lira policy is counted in euros at its branch tariff", () => {
  const settings = reportSettings();
  const branch = "ГКПП Капитан Андреево";
  const tariffs = { [branch]: { Auto: { 15: "25", 30: "35", 90: 40 } } };
  const lira = policy({ Price: "1600.00", CurrencyType: "TRY", Branch: branch });

  const report = CTX.profitReport(
    [lira],
    settings,
    "2026-11-02",
    "2026-11-02",
    tariffs
  );
  eq(report.totals.policies, 1, "the lira sale is in the euro report");
  eq(report.totals.income, 25, "the euro price of the same policy");
  eq(report.totals.bulins, 35, "the same Bulins price as a euro policy");
  eq(report.totals.profit, -10, "25 - 40 + 5");
  eq(report.otherCurrency, 0);

  // A duration with no tariff row, or a branch with no tariffs at all, has no
  // euro price: the policy is counted in the note, never guessed.
  const noRow = policy({ Price: "1600.00", CurrencyType: "TRY", Branch: branch, Duration: 15 });
  noRow.Duration = 5;
  eq(
    CTX.profitReport([noRow], settings, "2026-11-02", "2026-11-02", tariffs).otherCurrency,
    1
  );
  const bare = CTX.profitReport([lira], settings, "2026-11-02", "2026-11-02");
  eq(bare.totals.policies, 0, "without a tariff there is no euro price");
  eq(bare.otherCurrency, 1);
  eq(CTX.profitEuroPrice(lira, tariffs), 25);
  eq(Number.isNaN(CTX.profitEuroPrice(lira, {})), true);
});

check("the daily report groups by calendar day", () => {
  const report = CTX.profitReport(
    policies,
    reportSettings(),
    "2026-11-01",
    "2026-11-30"
  );
  eq(report.days.length, 2);
  eq(report.days[0], {
    date: "2026-11-02",
    policies: 2,
    income: 80,
    bulins: 70,
    profit: 10,
  });
  eq(report.days[1], {
    date: "2026-11-05",
    policies: 2,
    income: 40,
    bulins: 38,
    profit: 2,
  });
  eq(report.bestDay.date, "2026-11-02");
  eq(report.bestDay.profit, 10);
});

check("the monthly report groups by calendar month", () => {
  const report = CTX.profitReport(
    policies,
    reportSettings(),
    "2026-10-01",
    "2026-12-31"
  );
  eq(report.months.length, 2);
  eq(report.months[0].month, "2026-10");
  eq(report.months[0].policies, 1);
  eq(report.months[0].income, 40);
  eq(report.months[1].month, "2026-11");
  eq(report.months[1].policies, 4);
  eq(report.months[1].profit, 12);
  eq(report.bestMonth.month, "2026-11");
});

check("the statistics split the same totals by type and duration", () => {
  const report = CTX.profitReport(
    policies,
    reportSettings(),
    "2026-11-01",
    "2026-11-30"
  );
  eq(report.types, [
    { type: "Auto", policies: 3, income: 89, bulins: 79, profit: 10 },
    { type: "Motor", policies: 1, income: 31, bulins: 29, profit: 2 },
  ]);
  eq(report.durations, [
    { duration: "15", policies: 2, income: 80, bulins: 70, profit: 10 },
    { duration: "30", policies: 1, income: 31, bulins: 29, profit: 2 },
    { duration: "90", policies: 1, income: 9, bulins: 9, profit: 0 },
  ]);
  eq(CTX.profitMargin(10, 89), "11.2%");
  eq(CTX.profitMargin(0, 0), "");
  eq(CTX.profitRound(2.345), 2.35);
});

check("figures group their thousands so long sums stay readable", () => {
  eq(CTX.profitMoney(0), "0.00");
  eq(CTX.profitMoney(999.5), "999.50", "nothing to group below a thousand");
  eq(CTX.profitMoney(1234.5), "1\u00A0234.50", "a hard space between groups");
  eq(CTX.profitMoney(1234567.891), "1\u00A0234\u00A0567.89");
  eq(CTX.profitMoney(-1234.5), "-1\u00A0234.50", "the sign stays in front");
  eq(CTX.profitCount(1234), "1\u00A0234");
  eq(CTX.profitCount(12), "12");
  eq(CTX.profitCount("12"), "12");

  // The same grouping on screen: a seven-figure day shows up grouped in its
  // card and in its daily row.
  const settings = CTX.profitDefaultSettings();
  settings.bulins.Auto["15"] = "0";
  const report = CTX.profitReport(
    [policy({ Price: "1234567.89" })],
    settings,
    "2026-11-02",
    "2026-11-02"
  );
  const nodes = CTX.profitReportNodes(report);
  const cards = nodes.find((node) => node.className === "stat-grid");
  eq(cards.children[0].children[1].textContent, "1\u00A0234\u00A0567.89 EUR");
  const tables = [];
  walk({ children: nodes }, (node) => {
    if (node.tagName === "TABLE") tables.push(node);
  });
  // tables[0] is the channel card's; tables[1] is the daily report.
  eq(
    tables[1].children[1].children[0].children[2].textContent,
    "1\u00A0234\u00A0567.89",
    "the daily income is grouped too"
  );
});

check("unpriced policies are left out of every figure", () => {
  const settings = CTX.profitDefaultSettings();
  settings.bulins.Auto["15"] = "40";
  const report = CTX.profitReport(
    [
      policy({ BlancNumber: "priced", Price: "45.00" }),
      // Motor 15 has no Bulins price in these settings.
      policy({ BlancNumber: "unpriced", Otomobil: "Motor", Price: "80.00" }),
    ],
    settings,
    "2026-11-02",
    "2026-11-02"
  );
  eq(report.unpriced, 1);
  eq(report.totals, { policies: 1, income: 45, bulins: 40, profit: 5 });
  eq(report.walkIn, { policies: 1, income: 45, bulins: 40, profit: 5 });
  eq(report.broker, { policies: 0, income: 0, bulins: 0, profit: 0 });
  eq(report.days, [
    {
      date: "2026-11-02",
      policies: 1,
      income: 45,
      bulins: 40,
      profit: 5,
    },
  ]);
  eq(report.types, [
    { type: "Auto", policies: 1, income: 45, bulins: 40, profit: 5 },
  ]);
  eq(report.durations, [
    { duration: "15", policies: 1, income: 45, bulins: 40, profit: 5 },
  ]);
  const nodes = CTX.profitReportNodes(report);
  const warning = nodes.find((node) => node.className === "profit-warning");
  ok(warning, "the skipped policy is mentioned");
  ok(String(warning.textContent).includes("1"), "the note carries the count");

  // With no prices at all every figure stays at zero.
  const empty = CTX.profitReport(
    [policy({})],
    CTX.profitDefaultSettings(),
    "2026-11-02",
    "2026-11-02"
  );
  eq(empty.totals, { policies: 0, income: 0, bulins: 0, profit: 0 });
  eq(empty.days, []);
});

// ---------------------------------------------------------------------------
// The period behind the two pickers and the arrow buttons
// ---------------------------------------------------------------------------
check("a month ends on its real last day", () => {
  eq(CTX.profitMonthStart("2026-11-19"), "2026-11-01");
  eq(CTX.profitMonthEnd("2026-11-19"), "2026-11-30");
  eq(CTX.profitMonthEnd("2026-02-10"), "2026-02-28");
  eq(CTX.profitMonthEnd("2028-02-10"), "2028-02-29", "a leap year");
  eq(CTX.profitMonthEnd("2026-12-05"), "2026-12-31");
});

check("a period is recognised as a day, a month or a custom range", () => {
  eq(CTX.profitRangeMode("2026-11-02", "2026-11-02"), "day");
  eq(CTX.profitRangeMode("2026-11-01", "2026-11-30"), "month");
  eq(CTX.profitRangeMode("2026-11-01", "2026-11-29"), "custom");
  eq(CTX.profitDaysBetween("2026-11-04", "2026-11-10"), 7);
});

check("the arrows step a day, a month or a whole custom range", () => {
  eq(CTX.profitShiftRange("2026-11-10", "2026-11-10", 1), {
    from: "2026-11-11",
    to: "2026-11-11",
  });
  eq(CTX.profitShiftRange("2026-11-10", "2026-11-10", -1), {
    from: "2026-11-09",
    to: "2026-11-09",
  });
  eq(CTX.profitShiftRange("2026-11-01", "2026-11-30", 1), {
    from: "2026-12-01",
    to: "2026-12-31",
  });
  eq(CTX.profitShiftRange("2026-12-01", "2026-12-31", 1), {
    from: "2027-01-01",
    to: "2027-01-31",
  });
  eq(CTX.profitShiftRange("2026-11-04", "2026-11-10", -1), {
    from: "2026-10-28",
    to: "2026-11-03",
  });
});

check("picking a date keeps the period whole and never reversed", () => {
  // A single-day report moves both ends: the picked day is the period.
  eq(
    CTX.profitPickedPeriod("from", "2026-11-16", { from: "2026-11-10", to: "2026-11-10" }),
    { from: "2026-11-16", to: "2026-11-16" }
  );
  eq(
    CTX.profitPickedPeriod("to", "2026-11-16", { from: "2026-11-10", to: "2026-11-10" }),
    { from: "2026-11-10", to: "2026-11-16" },
    "picking the end of a day report widens it instead of moving it"
  );
  // A range keeps its other end, so 16.11 - 29.11 survives a change of one end.
  eq(
    CTX.profitPickedPeriod("from", "2026-11-16", { from: "2026-11-01", to: "2026-11-29" }),
    { from: "2026-11-16", to: "2026-11-29" }
  );
  eq(
    CTX.profitPickedPeriod("to", "2026-11-29", { from: "2026-11-16", to: "2026-11-30" }),
    { from: "2026-11-16", to: "2026-11-29" }
  );
  // The wrong way round collapses onto the day that was picked.
  eq(
    CTX.profitPickedPeriod("from", "2026-12-02", { from: "2026-11-16", to: "2026-11-29" }),
    { from: "2026-12-02", to: "2026-12-02" }
  );
  eq(
    CTX.profitPickedPeriod("to", "2026-11-02", { from: "2026-11-16", to: "2026-11-29" }),
    { from: "2026-11-02", to: "2026-11-02" }
  );
  // A field that is not a date yet (cleared, half typed) changes nothing.
  eq(
    CTX.profitPickedPeriod("from", "", { from: "2026-11-16", to: "2026-11-29" }),
    { from: "2026-11-16", to: "2026-11-29" }
  );
  eq(
    CTX.profitPickedPeriod("to", "", { from: "2026-11-16", to: "2026-11-29" }),
    { from: "2026-11-16", to: "2026-11-29" }
  );
});

check("a picked date recalculates the report at once, without a rebuild", () => {
  const view = slice("async function profitsView(", "\n// Admin > Employee statistics");
  // Both pickers listen to "input" (a pick in the calendar, a typed day) and to
  // "change" (leaving the field): neither needs the Calculate button.
  for (const which of ["from", "to"]) {
    const name = which === "from" ? "fromInput" : "toInput";
    const listens = (event) =>
      view.split(`${name}.addEventListener("${event}"`).length - 1;
    eq(listens("input"), 1, `${name} listens to every pick`);
    eq(listens("change"), 1, `${name} listens to the committed value`);
    ok(
      view.includes(`applyPeriod(profitPickedPeriod("${which}", ${name}.value, period))`),
      `${name} hands the pick to applyPeriod`
    );
  }
  const applyAt = view.indexOf("function applyPeriod(next) {");
  ok(applyAt >= 0, "applyPeriod exists");
  const applyBody = view.slice(applyAt, view.indexOf("\n  }", applyAt));
  ok(applyBody.includes("renderReport()"), "the report is recalculated in place");
  ok(!applyBody.includes("profitsView("), "the tab is not rebuilt under the admin");
  ok(applyBody.includes("setActiveMode()"), "the day/month/custom buttons follow");
  ok(
    view.includes("function reloadPolicies()") &&
      view.includes("insurances = await profitInsuranceRows(true)"),
    "Refresh re-reads the policies and redraws the same view"
  );
  // The arrows, the presets and the mode buttons go through the same path, so
  // no control can leave a period on screen that the figures do not belong to.
  for (const control of [
    [/applyPeriod\(\s*profitShiftRange\(/, "the two arrows"],
    [/applyPeriod\(\{ from: ref, to: ref \}\)/, "the Day button"],
    [/applyPeriod\(\{\s*from: profitMonthStart\(ref\),/, "the Month button"],
    [/applyPeriod\(\{\s*from: fromInput\.value \|\| ref,/, "the Custom button"],
    [/applyPeriod\(\{ from: today, to: today \}\)/, "Today"],
    [/applyPeriod\(\{ from: profitMonthStart\(today\), to: profitMonthEnd\(today\) \}\)/, "This month"],
  ]) {
    ok(control[0].test(view), `${control[1]} recalculates through applyPeriod`);
  }
  ok(!/\bgo\(\{/.test(view), "the old full-rebuild helper is gone");
});

// ---------------------------------------------------------------------------
// Rendering (real builders + real renderTable, on the tiny DOM above)
// ---------------------------------------------------------------------------
check("the totals, the channel card, the folded daily table and the statistics render", () => {
  const report = CTX.profitReport(
    policies,
    reportSettings(),
    "2026-11-01",
    "2026-11-30"
  );
  const nodes = CTX.profitReportNodes(report);
  const grids = nodes.filter((node) => node.className === "stat-grid");
  eq(grids.length, 2, "summary cards + statistics cards");
  eq(
    grids[0].children.length,
    5,
    "income, Bulins payment, profit, policies + the channel card"
  );
  eq(grids[0].children[0].children[0].textContent, "profits.totalIncome");
  eq(grids[0].children[0].children[1].textContent, "120.00 EUR");
  eq(grids[0].children[1].children[0].textContent, "profits.bulinsPayment");
  eq(
    grids[0].children[1].children[1].textContent,
    "108.00 EUR",
    "the Bulins prices minus the profit kept on them"
  );
  eq(grids[0].children[2].children[0].textContent, "profits.profit");
  eq(grids[0].children[2].children[1].textContent, "12.00 EUR");
  // The channels are a card of their own in the row of totals, with the same
  // six columns as the other breakdown tables.
  const channelCard = grids[0].children[4];
  ok(
    String(channelCard.className).includes("profit-channel-card"),
    "the channel breakdown is a card of the summary grid"
  );
  eq(channelCard.children[0].textContent, "profits.byChannel");
  const channelTable = channelCard.children[1];
  eq(channelTable.tagName, "TABLE", "the card holds one row per channel");
  eq(channelTable.children[0].children[0].children.length, 6, "six columns");
  const channelRows = channelTable.children[1].children;
  eq(channelRows.length, 2, "walk-ins and brokers, even when one is empty");
  eq(channelRows[0].children[0].textContent, "profits.walkIn");
  eq(channelRows[0].children[1].textContent, "4", "all four policies are walk-ins");
  eq(channelRows[0].children[4].textContent, "12.00", "walk-in profit");
  eq(channelRows[1].children[0].textContent, "profits.broker");
  eq(channelRows[1].children[4].textContent, "0.00", "no broker profit");
  // The statistics do not repeat the channels: they open with the best day.
  eq(
    grids[1].children.length,
    6,
    "best day, best month, selling days and the three averages"
  );
  eq(grids[1].children[0].children[0].textContent, "profits.bestDay");
  ok(
    nodes.some(
      (node) =>
        typeof node.className === "string" &&
        node.className.includes("profit-calc-hint") &&
        node.textContent === "profits.calcHint"
    ),
    "the profit formula is spelled out under the cards"
  );

  const tables = [];
  walk({ children: nodes }, (node) => {
    if (node.tagName === "TABLE") tables.push(node);
  });
  eq(
    tables.length,
    5,
    "channel card, daily, monthly, by type, by duration"
  );
  ok(tables[0] === channelTable, "the channel card's table comes first");
  const dailyRows = tables[1].children[1].children;
  eq(dailyRows.length, 2, "the two selling days of the period");
  eq(dailyRows[0].children[1].textContent, "2", "two policies on 02-11");
  eq(dailyRows[0].children[4].textContent, "10.00", "profit on 02-11");
  const monthlyRows = tables[2].children[1].children;
  eq(monthlyRows.length, 1, "one month in the period");
  eq(monthlyRows[0].children[4].textContent, "12.00", "the month's profit");
  const typeRows = tables[3].children[1].children;
  eq(typeRows.length, 2, "Auto and Motor");
  eq(typeRows[0].children[0].textContent, "vehicle.Automobile");
  eq(typeRows[0].children[5].textContent, "11.2%", "Auto margin");
  const durationRows = tables[4].children[1].children;
  eq(durationRows.length, 3, "the three durations of the fixture");
  ok(
    nodes.some((node) => node.textContent === "profits.otherCurrency"),
    "the excluded other-currency policy is mentioned"
  );
});

check("the daily report is a fold that starts closed and keeps its day count", () => {
  const report = CTX.profitReport(
    policies,
    reportSettings(),
    "2026-11-01",
    "2026-11-30"
  );
  const nodes = CTX.profitReportNodes(report);
  const fold = nodes.find(
    (node) =>
      node.tagName === "DETAILS" &&
      String(node.className).includes("collapsible-section")
  );
  ok(fold, "the daily report is a <details> section");
  eq(fold.open, false, "it starts folded, like the Current cash sections");
  eq(fold.children[0].tagName, "SUMMARY", "the heading is the click target");
  eq(fold.children[0].textContent, "profits.dailyReport");
  ok(
    String(fold.children[0].children[0].textContent).includes("2"),
    "the heading keeps the two selling days in view"
  );
  eq(fold.children[1].className, "collapsible-body", "the table sits in the fold");
  eq(
    fold.children[1].children.filter((node) => node.tagName === "TABLE").length,
    1,
    "one daily table inside the fold"
  );
  // The monthly report is not folded: it holds one row per month.
  ok(
    nodes.some(
      (node) =>
        node.tagName === "H3" && node.textContent === "profits.monthlyReport"
    ),
    "the monthly report keeps its heading"
  );
});

check("the warning line appears only when a policy has no Bulins price", () => {
  const priced = CTX.profitReportNodes(
    CTX.profitReport(policies, reportSettings(), "2026-11-01", "2026-11-30")
  );
  ok(
    !priced.some((node) => node.className === "profit-warning"),
    "nothing to warn about"
  );
  const unpriced = CTX.profitReportNodes(
    CTX.profitReport([policy({})], CTX.profitDefaultSettings(), "2026-11-02", "2026-11-02")
  );
  const warning = unpriced.find((node) => node.className === "profit-warning");
  ok(warning, "the unpriced policy is called out");
  ok(
    String(warning.textContent).includes("1"),
    "the warning carries the count"
  );
});

// ---------------------------------------------------------------------------
// The period's expenses and hand-overs (GET /reports/cash-outflow)
// ---------------------------------------------------------------------------
// The payload the server sends for 01.11 - 30.11: two EUR expenses and one
// lira one, 150 EUR handed over (60 of it still out), 40 EUR back, one
// hand-over undone, and a 300 EUR broker hand-over.
function cashPayload() {
  return {
    from: "2026-11-01",
    to: "2026-11-30",
    days: 30,
    currencies: ["EUR", "TRY"],
    expenses: { count: 3, counts: { EUR: 2, TRY: 1 }, total: { EUR: 50, TRY: 20 } },
    handovers: {
      count: 2,
      counts: { EUR: 2, TRY: 0 },
      handedOver: { EUR: 150, TRY: 0 },
      handedOverDrawer: { EUR: 100, TRY: 0 },
      handedOverBrokerCash: { EUR: 50, TRY: 0 },
      returned: { EUR: 40, TRY: 0 },
      returnedCounts: { EUR: 1, TRY: 0 },
      returnedToDrawer: { EUR: 40, TRY: 0 },
      returnedToBank: { EUR: 0, TRY: 0 },
      outstanding: { EUR: 60, TRY: 0 },
      undone: { EUR: 30, TRY: 0 },
      undoneCounts: { EUR: 1, TRY: 0 },
    },
    brokerHandovers: {
      count: 1,
      counts: { EUR: 1, TRY: 0 },
      handedOver: { EUR: 300, TRY: 0 },
      undone: { EUR: 0, TRY: 0 },
      undoneCounts: { EUR: 0, TRY: 0 },
    },
    byBranch: [
      {
        branch: "Капитан Андреево",
        expenses: { EUR: 10, TRY: 20 },
        handedOver: { EUR: 0, TRY: 0 },
        returned: { EUR: 0, TRY: 0 },
        outstanding: { EUR: 0, TRY: 0 },
      },
      {
        branch: "Офис Харманли",
        expenses: { EUR: 40, TRY: 0 },
        handedOver: { EUR: 150, TRY: 0 },
        returned: { EUR: 40, TRY: 0 },
        outstanding: { EUR: 60, TRY: 0 },
      },
      // A branch that moved nothing in euros has nothing to show in them.
      {
        branch: "Лесово",
        expenses: { EUR: 0, TRY: 0 },
        handedOver: { EUR: 0, TRY: 0 },
        returned: { EUR: 0, TRY: 0 },
        outstanding: { EUR: 0, TRY: 0 },
      },
    ],
  };
}

check("the expenses and hand-overs are summed in the report's currency", () => {
  const cash = CTX.profitCashStats(cashPayload(), "EUR");
  eq(cash.error, "", "a good payload is not an error");
  eq(cash.expenses, { amount: 50, count: 2 }, "the two euro expenses");
  eq(
    cash.handedOver,
    { amount: 150, count: 2, fromDrawer: 100, fromBrokerCash: 50 },
    "both pools, with the split"
  );
  eq(cash.returned, { amount: 40, count: 1, toBank: 0 }, "what came back");
  eq(cash.outstanding, { amount: 60 }, "what is still out");
  eq(cash.undone, { amount: 30, count: 1 }, "what was undone");
  eq(cash.broker, { amount: 300, count: 1 }, "the broker hand-over, apart");
  eq(cash.otherCurrencyRows, 1, "the lira expense is counted, never converted");
  eq(cash.branches.length, 2, "a branch with nothing in this currency is left out");
});

check("the other currency is counted, never converted", () => {
  const lira = CTX.profitCashStats(cashPayload(), "TRY");
  eq(lira.expenses, { amount: 20, count: 1 }, "the lira expense");
  eq(lira.handedOver.amount, 0, "no hand-over was in lira");
  eq(
    lira.otherCurrencyRows,
    6,
    "two expenses + two hand-overs + one return + one broker hand-over in euros"
  );
});

check("a failed read only costs the expenses section", () => {
  const report = CTX.profitReport(
    policies,
    reportSettings(),
    "2026-11-01",
    "2026-11-30",
    undefined,
    { error: "Failed to fetch the cash outflow report" }
  );
  eq(report.totals.profit, 12, "the profit figures are untouched");
  ok(report.cash.error.includes("cash outflow"), "the reason is kept");
  const nodes = CTX.profitReportNodes(report);
  const warning = nodes.find((node) => node.className === "profit-warning");
  ok(warning, "the section says the read failed");
  eq(
    nodes.filter((node) => node.className === "stat-grid").length,
    2,
    "no cards are drawn for figures that were never read"
  );
});

check("the section renders its cards, its table and its notes", () => {
  const report = CTX.profitReport(
    policies,
    reportSettings(),
    "2026-11-01",
    "2026-11-30",
    undefined,
    cashPayload()
  );
  eq(report.totals.profit, 12, "the report's own figures do not move");
  const nodes = CTX.profitReportNodes(report);

  const grids = nodes.filter((node) => node.className === "stat-grid");
  eq(grids.length, 3, "summary, statistics and the expenses / hand-overs");
  const cashGrid = grids[2];
  eq(
    cashGrid.children.length,
    5,
    "expenses, handed over, returned, still out and broker hand-overs"
  );
  eq(cashGrid.children[0].children[0].textContent, "profits.expenses");
  eq(cashGrid.children[0].children[1].textContent, "50.00 EUR");
  eq(cashGrid.children[1].children[0].textContent, "profits.handedOverCash");
  eq(cashGrid.children[1].children[1].textContent, "150.00 EUR");
  eq(cashGrid.children[2].children[0].textContent, "profits.cashReturned");
  eq(cashGrid.children[2].children[1].textContent, "40.00 EUR");
  eq(cashGrid.children[3].children[0].textContent, "profits.stillHandedOver");
  eq(cashGrid.children[3].children[1].textContent, "60.00 EUR");
  eq(cashGrid.children[4].children[0].textContent, "profits.brokerHandovers");
  eq(cashGrid.children[4].children[1].textContent, "300.00 EUR");

  const tables = [];
  walk({ children: nodes }, (node) => {
    if (node.tagName === "TABLE") tables.push(node);
  });
  eq(tables.length, 6, "the five policy tables and the by-branch one");
  const branchTable = tables[5];
  eq(
    branchTable.children[0].children[0].children.length,
    5,
    "branch + expenses, handed over, returned and still out"
  );
  const rows = branchTable.children[1].children;
  eq(rows.length, 2, "the two branches with money in euros");
  const office = rows.find((row) => row.children[0].textContent === "Офис Харманли");
  ok(office, "the office is listed");
  eq(office.children[1].textContent, "40.00", "its expenses");
  eq(office.children[2].textContent, "150.00", "what it handed over");
  eq(office.children[3].textContent, "40.00", "what came back to it");
  eq(office.children[4].textContent, "60.00", "what is still out");

  ok(
    nodes.some((node) => node.textContent === "profits.cashUndone"),
    "the undone hand-overs are explained"
  );
  ok(
    nodes.some((node) => node.textContent === "profits.cashOtherCurrency"),
    "the left-out currency is mentioned"
  );
  ok(
    nodes.some(
      (node) => node.tagName === "H3" && node.textContent === "profits.cashSection"
    ),
    "the section has its own heading"
  );
});

check("the section is simply absent until the cash flow is read", () => {
  const nodes = CTX.profitReportNodes(
    CTX.profitReport(policies, reportSettings(), "2026-11-01", "2026-11-30")
  );
  ok(
    !nodes.some(
      (node) => node.tagName === "H3" && node.textContent === "profits.cashSection"
    ),
    "no heading and no zeros before the server has answered"
  );
});

// ---------------------------------------------------------------------------
// Cash inflow by billing period (GET /reports/bill-payments)
// ---------------------------------------------------------------------------

function inflowPayload() {
  return {
    from: "2026-11-01",
    to: "2026-11-14",
    currencies: ["EUR", "TRY"],
    count: 4,
    counts: { EUR: 3, TRY: 1 },
    total: { EUR: 800, TRY: 1000 },
    byType: {
      increase: { EUR: 600, TRY: 1000 },
      handover: { EUR: 200, TRY: 0 },
    },
    typeCounts: { increase: { EUR: 2, TRY: 1 }, handover: { EUR: 1, TRY: 0 } },
    periods: [
      {
        periodStart: "2026-11-01",
        periodEnd: "2026-11-14",
        count: 4,
        counts: { EUR: 3, TRY: 1 },
        total: { EUR: 800, TRY: 1000 },
        byType: {
          increase: { EUR: 600, TRY: 1000 },
          handover: { EUR: 200, TRY: 0 },
        },
      },
    ],
  };
}

check("cash inflow is summed per billing period in the report's currency", () => {
  const inflow = CTX.profitInflowStats(inflowPayload(), "EUR");
  eq(inflow.error, "", "a good payload is not an error");
  eq(inflow.total, { amount: 800, count: 3 }, "the euro payments");
  eq(inflow.cash, { amount: 600, count: 2 }, "branch cash");
  eq(inflow.handover, { amount: 200, count: 1 }, "handover to the owner");
  eq(inflow.otherCurrencyRows, 1, "the lira payment is counted, never converted");
  eq(
    inflow.periods,
    [
      {
        periodStart: "2026-11-01",
        periodEnd: "2026-11-14",
        amount: 800,
        count: 3,
        cash: 600,
        handover: 200,
      },
    ],
    "the billing period of the selection"
  );
});

check("the cash inflow section renders its cards and its billing periods", () => {
  const report = CTX.profitReport(
    policies,
    reportSettings(),
    "2026-11-01",
    "2026-11-30",
    undefined,
    null,
    inflowPayload()
  );
  eq(report.totals.profit, 12, "the report's own figures do not move");
  const nodes = CTX.profitReportNodes(report);
  const grids = nodes.filter((node) => node.className === "stat-grid");
  eq(grids.length, 3, "summary, statistics and the cash inflow");
  const grid = grids[2];
  eq(grid.children.length, 3, "total, branch cash and handovers");
  eq(grid.children[0].children[0].textContent, "profits.inflowTotal");
  eq(grid.children[0].children[1].textContent, "800.00 EUR");
  eq(grid.children[1].children[0].textContent, "profits.inflowCash");
  eq(grid.children[1].children[1].textContent, "600.00 EUR");
  eq(grid.children[2].children[0].textContent, "profits.inflowHandover");
  eq(grid.children[2].children[1].textContent, "200.00 EUR");
  ok(
    nodes.some(
      (node) => node.tagName === "H3" && node.textContent === "profits.inflowSection"
    ),
    "the section has its own heading"
  );
  ok(
    nodes.some(
      (node) => node.tagName === "H3" && node.textContent === "profits.inflowByPeriod"
    ),
    "and a table of the billing periods"
  );
});

check("a failed cash inflow read only costs its own section", () => {
  const report = CTX.profitReport(
    policies,
    reportSettings(),
    "2026-11-01",
    "2026-11-30",
    undefined,
    null,
    { error: "Failed to fetch the bill payments report" }
  );
  eq(report.totals.profit, 12, "the profit figures are untouched");
  ok(report.inflow.error.includes("bill payments"), "the reason is kept");
  const nodes = CTX.profitReportNodes(report);
  ok(
    nodes.some((node) => node.className === "profit-warning"),
    "the section says the read failed"
  );
  eq(
    nodes.filter((node) => node.className === "stat-grid").length,
    2,
    "no cards are drawn for figures that were never read"
  );
});

check("the settings render one input per type and duration", () => {
  const grid = CTX.profitDefaultSettings().bulins;
  grid.Auto["15"] = "40";
  const block = CTX.profitSettingsTable("Bulins price", grid, () => {});
  const tables = [];
  walk(block, (node) => {
    if (node.tagName === "TABLE") tables.push(node);
  });
  eq(tables.length, 1, "one grid per table");
  const head = tables[0].children[0].children[0];
  eq(head.children.length, 5, "type + the four durations");
  eq(head.children[0].textContent, "profits.type");
  const rows = tables[0].children[1].children;
  eq(rows.length, 5, "Auto, Motor, Bus, Trailer, Other");
  eq(rows[0].children.length, 5, "a type cell + one cell per duration");
  eq(rows[0].children[0].textContent, "vehicle.Automobile");
  eq(rows[0].children[1].children[0].tagName, "INPUT");
  eq(rows[0].children[1].children[0].value, "40", "the typed value is shown");
  eq(rows[4].children[0].textContent, "profits.otherType");
});

// ---------------------------------------------------------------------------
// Wiring
// ---------------------------------------------------------------------------
check("the tab is in the admin navigation only", () => {
  const nav = slice("const NAV_DEFS = {", "\n// Admin switch");
  const adminPart = nav.slice(0, nav.indexOf("2: ["));
  ok(
    adminPart.includes('{ key: "nav.profits", load: profitsView }'),
    "admin navigation has the Profits tab"
  );
  eq(
    (src.match(/key: "nav\.profits", load: profitsView/g) || []).length,
    1,
    "workers and clients do not get the tab"
  );
});

check("the inputs are stored locally and never uploaded", () => {
  eq(
    (src.match(/const PROFIT_SETTINGS_KEY = "profitSettings\.v1";/g) || []).length,
    1,
    "one localStorage key, declared once"
  );
  ok(
    profitsBlock.includes("localStorage.setItem(PROFIT_SETTINGS_KEY"),
    "the settings are written to localStorage"
  );
  ok(
    profitsBlock.includes("localStorage.getItem(PROFIT_SETTINGS_KEY"),
    "and read back from it"
  );
  eq(
    (profitsBlock.match(/api\(/g) || []).length,
    4,
    "the section makes four API calls, all of them reads"
  );
  ok(
    profitsBlock.includes('api("/admin/insurances")'),
    "the policies are read"
  );
  ok(
    profitsBlock.includes("api(`/tariffs/branch/${encodeURIComponent(branch)}`)"),
    "the branch tariff is read, to price a lira policy in euros"
  );
  ok(
    profitsBlock.includes(
      "`/reports/cash-outflow?from=${encodeURIComponent("
    ),
    "the period's expenses and hand-overs are read from their own report"
  );
  ok(
    profitsBlock.includes(
      "`/reports/bill-payments?from=${encodeURIComponent("
    ),
    "the cash inflow of the billing periods is read from its own report"
  );
  ok(!profitsBlock.includes("method:"), "nothing is written back");
  ok(!profitsBlock.includes("fetch("), "nothing is posted anywhere");
  ok(
    !profitsBlock.includes("/currentcash") && !profitsBlock.includes("/expenses"),
    "the drawer is never read day by day - the report does that in one go"
  );
  ok(
    profitsBlock.includes("the local inputs (never uploaded)"),
    "the inputs are marked as local-only"
  );
});

check("typing changes the working copy; Calculate saves and recalculates", () => {
  const view = slice("async function profitsView(", "\n// Navigation setup");
  const storeAt = view.indexOf("function storeValue(table, type, key, value) {");
  ok(storeAt >= 0, "storeValue exists");
  const storeBody = view.slice(storeAt, view.indexOf("\n  }", storeAt));
  ok(!storeBody.includes("profitSaveSettings"), "a keystroke does not save");
  ok(!storeBody.includes("renderReport"), "a keystroke does not recalculate");
  ok(storeBody.includes("markDirty()"), "a keystroke marks the inputs unsaved");

  const calcAt = view.indexOf("function runCalculation() {");
  ok(calcAt >= 0, "runCalculation exists");
  const calcBody = view.slice(calcAt, view.indexOf("\n  }", calcAt));
  ok(
    calcBody.includes("profitSaveSettings(settings)"),
    "Calculate saves the inputs"
  );
  ok(calcBody.includes("renderReport()"), "Calculate refreshes the report");
  ok(
    view.includes('calculateBtn.addEventListener("click", runCalculation)'),
    "the Calculate button runs it"
  );
  ok(
    view.includes(
      't(profitSettingsDirty ? "profits.unsaved" : "profits.saved")'
    ),
    "the status starts from the saved/unsaved flag"
  );
  ok(
    view.includes('t("profits.calculate")'),
    "the button is labelled"
  );
  // The "Clear all prices" button is gone: the grid is edited and saved in
  // place, so the report must not be wipeable by one click.
  ok(!view.includes("resetBtn"), "no reset button is built");
  ok(!view.includes("profits.reset"), "no reset label is referenced");
  ok(!common.includes('"profits.reset":'), "the reset strings are gone");
});

check("the view keeps both pickers and an arrow on each side", () => {
  const view = slice("async function profitsView(", "\n// Navigation setup");
  ok(view.includes('const fromInput = input("date", period.from)'), "From picker");
  ok(view.includes('const toInput = input("date", period.to)'), "To picker");
  ok(view.includes('field(t("profits.from"), fromInput)'), "From is labelled");
  ok(view.includes('field(t("profits.to"), toInput)'), "To is labelled");
  ok(
    view.includes('previousBtn.addEventListener("click", () => step(-1))'),
    "left arrow"
  );
  ok(view.includes('nextBtn.addEventListener("click", () => step(1))'), "right arrow");
  ok(view.includes("profitShiftRange("), "the arrows move the whole period");
  const prevAt = view.indexOf("dateNav.appendChild(previousBtn)");
  const fromAt = view.indexOf('dateNav.appendChild(field(t("profits.from")');
  const toAt = view.indexOf('dateNav.appendChild(field(t("profits.to")');
  const nextAt = view.indexOf("dateNav.appendChild(nextBtn)");
  ok(prevAt > 0 && prevAt < fromAt && fromAt < toAt && toAt < nextAt,
    "left arrow, From, To, right arrow");
  ok(
    view.indexOf("headingRow.appendChild(periodBox)") > 0,
    "the period controls sit in the header row (top right)"
  );
  ok(
    view.includes("applyPeriod(profitShiftRange(") ||
      /applyPeriod\(\s*profitShiftRange\(/.test(view),
    "a period change recalculates the report in place"
  );
});

check("the two profits are called small and clean profit", () => {
  for (const [label, value] of [
    ["profits.settings", "Bulins price and small profit"],
    ["profits.profitTable", "Small profit (per policy)"],
    ["profits.profit", "Clean profit"],
    ["profits.walkInProfit", "Walk-in clean profit"],
    ["profits.brokerProfit", "Broker clean profit"],
    ["profits.avgProfitPerPolicy", "Average clean profit per policy"],
    ["profits.bulinsPayment", "Bulins payment"],
  ]) {
    ok(common.includes(`"${label}": "${value}"`), `${label} reads "${value}"`);
  }
  for (const [label, value] of [
    ["profits.settings", "Цена на Булинс и малка печалба"],
    ["profits.profitTable", "Малка печалба (за полица)"],
    ["profits.profit", "Чиста печалба"],
    ["profits.walkInProfit", "Чиста печалба на място"],
    ["profits.brokerProfit", "Чиста печалба от брокери"],
    ["profits.avgProfitPerPolicy", "Средна чиста печалба на полица"],
  ]) {
    ok(common.includes(`"${label}": "${value}"`), `${label} reads "${value}" (bg)`);
  }
  // The key inside profitSettings.v1 stays "profit", so a table saved before the
  // rename is still read - and Calculate keeps writing the same key.
  const section = slice("const PROFIT_SETTINGS_KEY", "\n// Admin > Employee statistics");
  ok(
    section.includes('storeValue("profit", type, key, value)'),
    "the localStorage key of the per-policy value is unchanged"
  );
  ok(
    section.includes('for (const table of ["bulins", "profit"])'),
    "the stored settings keep their shape"
  );
  ok(
    !common.includes('"profits.profit": "Profit"'),
    'the report no longer shows a bare "Profit" column'
  );
  ok(
    !common.includes('"profits.profitTable": "Profit (per policy)"'),
    "the grid is labelled as the small profit"
  );
});

check("every label exists in both languages and the styles are shipped", () => {
  for (const key of [
    "nav.profits",
    "profits.localOnly",
    "profits.settings",
    "profits.bulinsTable",
    "profits.profitTable",
    "profits.totalIncome",
    "profits.bulinsPayment",
    "profits.profit",
    "profits.dailyReport",
    "profits.monthlyReport",
    "profits.statistics",
    "profits.unpriced",
    "profits.refunded",
    "profits.otherCurrency",
    "profits.calculate",
    "profits.unsaved",
    "profits.settingsHint",
    "profits.profitHint",
    "profits.bulinsPaymentHint",
    "profits.calcHint",
    "profits.scopeHint",
    "profits.walkIn",
    "profits.broker",
    "profits.walkInProfit",
    "profits.walkInProfitHint",
    "profits.brokerProfit",
    "profits.brokerProfitHint",
    "profits.channel",
    "profits.byChannel",
    "profits.cashSection",
    "profits.cashHint",
    "profits.expenses",
    "profits.expensesHint",
    "profits.handedOverCash",
    "profits.handedOverCashHint",
    "profits.cashReturned",
    "profits.cashReturnedHint",
    "profits.stillHandedOver",
    "profits.stillHandedOverHint",
    "profits.cashUndone",
    "profits.brokerHandovers",
    "profits.brokerHandoversHint",
    "profits.cashByBranch",
    "profits.cashEmpty",
    "profits.cashNoBranch",
    "profits.cashOtherCurrency",
  ]) {
    const pattern = new RegExp(`"${key.replace(/\./g, "\\.")}":`, "g");
    eq((common.match(pattern) || []).length, 2, `${key} has an EN and a BG string`);
  }
  for (const rule of [
    ".profit-heading-row",
    ".profit-period",
    ".profit-date-nav",
    ".profit-settings-card",
    ".profit-input-table",
    ".profit-channel-card",
    ".profit-report .collapsible-section",
  ]) {
    ok(css.includes(rule), `${rule} is styled`);
  }
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
