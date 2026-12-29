"use strict";

// UI test for the Current cash cards, the folded reports and the combined
// Transactions table (renderer/WorkPage/WorkPage.js + renderer/common.js +
// renderer/WorkPage/WorkPage.css).
//
// Run with:  node test/client/cashCardsAndBankUi.test.cjs   (or: npm test)

const fs = require("fs");
const path = require("path");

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

const ROOT = path.join(__dirname, "..", "..");
const WORKPAGE = fs.readFileSync(
  path.join(ROOT, "renderer", "WorkPage", "WorkPage.js"),
  "utf8"
);
const CSS = fs.readFileSync(
  path.join(ROOT, "renderer", "WorkPage", "WorkPage.css"),
  "utf8"
);
const COMMON = fs.readFileSync(path.join(ROOT, "renderer", "common.js"), "utf8");
// Whitespace-insensitive copy for regexes spanning lines (the file is CRLF).
const flat = WORKPAGE.replace(/\s+/g, " ");
const flatCommon = COMMON.replace(/\s+/g, " ");

console.log("Current cash cards, folded reports and combined transactions");

check("the big reports start folded", () => {
  ok(flat.includes('foldedCard(t("handoverStats")'), "hand-over statistics");
  ok(flat.includes('foldedCard(t("dailyReport")'), "daily report");
  const helper = WORKPAGE.slice(
    WORKPAGE.indexOf("function foldedCard("),
    WORKPAGE.indexOf("\n}", WORKPAGE.indexOf("function foldedCard("))
  );
  ok(helper.includes('el("details"'), "a details element");
  ok(!helper.includes("open = true"), "it is not opened by default");
  ok(CSS.includes(".balance-card.folded-card"), "the folded card is styled");
});

check("the drawers and the bank account are gone", () => {
  ok(!flat.includes('foldedCard(t("drawers")'), "no Drawers card");
  ok(!flat.includes("drawersCard"), "and nothing builds it");
  ok(!flat.includes("drawers-card"), "its class is gone");
  ok(!flat.includes("bankSection"), "no bank section");
  ok(!flat.includes("bankCard"), "no bank card");
  ok(!flat.includes("/bank?"), "the bank report is not requested");
  ok(!flat.includes('api("/bank/handover"'), "nor a bank hand-over posted");
  ok(!flat.includes("openBankHandoverForm"), "the bank hand-over form is gone");
});

check("Available cash is a card without a branch name and opens walk-in cash", () => {
  ok(
    flat.includes('balanceCard.appendChild(el("h3", t("availableCash")))'),
    "the card title has no branch name"
  );
  ok(
    /activateCashCard\(\s*balanceCard,[\s\S]{0,500}?cashInsurancesSection/.test(
      WORKPAGE
    ),
    "clicking it opens the walk-in cash list"
  );
  ok(
    flat.includes('collapsibleSection( t("cashInsurances"),'),
    "the walk-in cash section exists"
  );
});

check("Card balance is a card that opens the walk-in card list", () => {
  ok(
    flat.includes('cardCard.appendChild(el("h3", t("cardBalance")))'),
    "the card is built for every role"
  );
  ok(
    /activateCashCard\(\s*cardCard,[\s\S]{0,500}?cardInsurancesSection/.test(
      WORKPAGE
    ),
    "clicking it opens the walk-in card list"
  );
});

check("Card balance shows the picked day's walk-in card money", () => {
  ok(
    flat.includes("const dayWalkInCard = cashRowsTotal(daily.cardPayments)"),
    "the branch's walk-in card rows of the shown day are added up"
  );
  ok(
    flat.includes("fillBalanceCard(cardCard, dayWalkInCard)"),
    "the total is rendered per currency, like Available cash"
  );
  ok(
    !flat.includes("money(data.cardBalance)"),
    "the live since-last-reset balance is no longer shown"
  );
  ok(
    /activateCashCard\(\s*cardCard,[\s\S]{0,400}?hasNonZeroCash\(dayWalkInCard\)/.test(
      WORKPAGE
    ),
    "the card opens the very list it sums"
  );
  ok(
    flatCommon.includes("same money as “Balance from walk-ins card”"),
    "the hint names the Daily report line it matches"
  );
  ok(
    flat.includes("const walkInCard = cashRowsTotal(dailyAll.cardPayments)") &&
      !flat.includes("const walkInCard = cashRowsTotal(daily.cardPayments)"),
    "the Daily report line stays country-wide, the card stays branch-scoped"
  );
});

check("Transactions is the first table on the page", () => {
  const view = WORKPAGE.indexOf("async function currentCashView(");
  const start = WORKPAGE.indexOf("Content.replaceChildren(", view);
  const block = WORKPAGE.slice(start, WORKPAGE.indexOf("\n}", start));
  const picker = block.indexOf("dateRow,");
  const transactions = block.indexOf("transactionsSection,");
  ok(picker >= 0 && transactions > picker, "Transactions follows the day picker");
  for (const section of [
    "cashInsurancesSection",
    "cardInsurancesSection",
    "brokerCashSection",
    "expensesSection",
    "resetsSection",
  ]) {
    ok(
      block.indexOf(section) > transactions,
      `${section} comes after Transactions`
    );
  }
});

check("the combined Transactions list reads every source", () => {
  ok(
    flat.includes("const combinedTransactions = combinedCashTransactions(data)"),
    "the table is built from the combined list"
  );
  const start = WORKPAGE.indexOf("function combinedCashTransactions(");
  const block = WORKPAGE.slice(start, WORKPAGE.indexOf("\n}", start));
  for (const key of [
    "transactions",
    "cashInsurances",
    "cardInsurances",
    "brokerInsurances",
    "brokerCashTransactions",
    "brokerHandovers",
  ]) {
    ok(block.includes(`source.${key}`), `it includes ${key}`);
  }
  ok(
    flat.includes('t("transactionPolicyCash")') &&
      flat.includes('t("transactionPolicyCard")') &&
      flat.includes('t("transactionPolicyBroker")'),
    "walk-in and broker policies have their own type labels"
  );
});

check("the hand-overs card sits under the expenses one", () => {
  ok(
    flat.includes('const moneyCol = el("div", null, { class: "cash-cards-stack" })'),
    "Expenses and Hand-overs share a column"
  );
  const expenses = flat.indexOf("moneyCol.appendChild(expensesCard)");
  const handovers = flat.indexOf("moneyCol.appendChild(handoversCard)");
  ok(expenses >= 0 && handovers > expenses, "the hand-overs card follows the expenses one");
  ok(
    flat.includes('cashTransactionsTotal(data.transactions, "handover")'),
    "it sums the picked day's hand-overs of this branch"
  );
  ok(flat.includes("function cashTransactionsTotal("), "with a helper of its own");
});

check("the cards keep their place, folded or not", () => {
  const left = WORKPAGE.slice(
    WORKPAGE.indexOf("const leftCol = el("),
    WORKPAGE.indexOf("cardsRow.appendChild(leftCol)")
  );
  const available = left.indexOf('t("availableCash")');
  const card = left.indexOf('t("cardBalance")');
  const brokers = left.indexOf('t("cashFromBrokers")');
  ok(
    available >= 0 && card > available && brokers > card,
    "Available cash, then Card balance, then Cash from brokers last"
  );
  ok(CSS.includes(".cash-cards > .balance-card"), "the folded cards are sized");
  ok(
    /\.cash-cards > \.balance-card \{[^}]*flex: 0 0 320px/.test(CSS),
    "by a fixed width, open or closed"
  );
  ok(
    /\.cash-cards-left,\s*\.cash-cards-stack \{[^}]*flex: 0 0 320px/.test(CSS),
    "and so are the columns"
  );
  ok(!CSS.includes(".drawers-card"), "nothing sizes the removed Drawers card");
});

check("the daily report's walk-in card line sums the card prices", () => {
  ok(
    flat.includes("const walkInCard = cashRowsTotal(dailyAll.cardPayments)"),
    "the day's walk-in card prices are added up"
  );
  ok(
    flatCommon.includes(
      "all walk-in policies paid by card on this day, added together"
    ),
    "the hint says exactly that"
  );
});

check("the new labels exist in both languages", () => {
  for (const key of [
    "cashInsurances",
    "cashInsurancesHint",
    "brokerCashTransactionsHint",
    "dayHandovers",
    "dayHandoversHint",
    "transactionPolicyCash",
    "transactionPolicyCard",
    "transactionPolicyBroker",
  ]) {
    eq(
      (COMMON.match(new RegExp(`\\b${key}:`, "g")) || []).length,
      2,
      `${key} in EN and BG`
    );
  }
});

check("Cash from brokers list is the same money as the card", () => {
  ok(
    flat.includes(
      'el("p", t("brokerCashTransactionsHint"), { class: "muted" })'
    ),
    "the day's top-up list carries a hint"
  );
  ok(
    flatCommon.includes("hand-overs taken out of that money") &&
      flatCommon.includes("salaries paid out of it") &&
      flatCommon.includes("add up to the"),
    "the hint says the card and the list are the same money"
  );
  ok(
    flatCommon.includes("a historical correction appears on its own day"),
    "the hint says a backdated top-up stays on its own day"
  );
  ok(
    !COMMON.includes("cashFromBrokersSinceReset"),
    "the old since-last-reset figure is gone"
  );
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
