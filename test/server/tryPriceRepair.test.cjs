"use strict";

// Node test for the Turkish-lira price repair
// (InsuranceServer/db/repair-try-prices.js).
//
// The client's edit form used to keep the EURO amount when a policy's currency
// was switched to TRY (a 15-day Auto at Kap Andreevo stored as 25 TRY instead
// of 1 650 TRY). The form now re-prices on a currency change; the repair script
// fixes the rows written before that.
//
// What matters here:
//   - only a stored price that IS the branch's euro tariff is repaired (an
//     admin's own price is never overwritten, and a row already on the lira
//     tariff is left alone);
//   - nothing is written without --apply;
//   - --apply sets the policy price, moves the drawer by the difference and
//     corrects the policy's TRY rows in both cash ledgers;
//   - a broker or card policy is reported, never half-repaired.
//
// Run with:  node test/server/tryPriceRepair.test.cjs   (or: npm test)

const { serverFile } = require("../serverPath.cjs");

const repair = require(serverFile("db", "repair-try-prices.js"));
const { plannedLiraPrice, repairLiraPolicies, TRY_NON_TURK_FEE } = repair;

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
function eq(actual, expected, msg) {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b)
    throw new Error((msg || "values differ") + ` (got ${a}, want ${b})`);
}
function ok(value, msg) {
  if (!value) throw new Error(msg || "expected a truthy value");
}
const flat = (sql) => String(sql).replace(/\s+/g, " ").trim();

const BRANCH = "ГКПП Капитан Андреево";
// The branch as GET /tariffs/branch/:branch answers it.
const TARIFFS = {
  pricing: {
    Auto: { 15: 25, 30: 35, 90: 40 },
    Motor: { 30: 26, 90: 57 },
    Bus: { 30: 40, 90: 50 },
    Trailer: { 30: 89, 90: 99 },
  },
  tryPricing: { Auto: { 15: 1650, 30: 2000, 90: 2300 } },
};

const liraPolicy = (extra) => ({
  id: 17977,
  BlancNumber: "207497",
  PolicyNumber: "26205605",
  Branch: BRANCH,
  Otomobil: "Automobile",
  Duration: 15,
  Price: "25",
  CurrencyType: "TRY",
  Kind: "border",
  NonTurk: 0,
  Annulled: 0,
  Deleted: 0,
  PaymentType: "Cash",
  BrokerId: null,
  CreationDate: "2026-12-24 06:24:12",
  ...extra,
});

// A connection stub for the DB half: every statement is matched by a handler
// and recorded, so a test can assert both the plan and what was written.
function fakeDb(handlers = {}) {
  const log = [];
  return {
    log,
    wrote: (needle) =>
      log.some(
        (q) =>
          /^(INSERT|UPDATE|CREATE)/.test(flat(q.sql)) &&
          flat(q.sql).includes(needle)
      ),
    query: async (sql, params) => {
      log.push({ sql, params });
      for (const [needle, handler] of Object.entries(handlers)) {
        if (flat(sql).includes(needle)) return handler(params, sql);
      }
      return [[]];
    },
    beginTransaction: async () => log.push({ sql: "BEGIN" }),
    commit: async () => log.push({ sql: "COMMIT" }),
    rollback: async () => log.push({ sql: "ROLLBACK" }),
  };
}

// A stub that keeps the state a real run would leave behind, so a second run
// can prove it is a no-op.
function stateDb(initial) {
  const state = {
    insurance: initial.insurance.map((row) => ({ ...row })),
    currentCash: initial.currentCash,
    cashRows: initial.cashRows.map((row) => ({ ...row })),
    totalCashRows: initial.totalCashRows.map((row) => ({ ...row })),
    tariffs: initial.tariffs || TARIFFS,
    resetAt: initial.resetAt || "",
  };
  const db = fakeDb({
    "FROM insurance": () =>
      [state.insurance.filter((row) => row.CurrencyType === "TRY")],
    "FROM cash_resets": () =>
      [state.resetAt ? [{ CreatedAt: state.resetAt }] : []],
    "FROM branch_tariffs": () => {
      const rows = [];
      for (const [type, durations] of Object.entries(state.tariffs.pricing)) {
        for (const [duration, price] of Object.entries(durations)) {
          rows.push({
            InsuranceType: type,
            Duration: Number(duration),
            Price: price,
            Currency: "EUR",
          });
        }
      }
      for (const [type, durations] of Object.entries(state.tariffs.tryPricing)) {
        for (const [duration, price] of Object.entries(durations)) {
          rows.push({
            InsuranceType: type,
            Duration: Number(duration),
            Price: price,
            Currency: "TRY",
          });
        }
      }
      return [rows];
    },
    "UPDATE insurance SET Price": (params) => {
      const row = state.insurance.find((r) => r.id === params[1]);
      if (row && Number(row.Price) === Number(params[2])) {
        row.Price = String(params[0]);
      }
      return [{ affectedRows: 1 }];
    },
    "UPDATE current_cash SET CurrentCash": (params) => {
      state.currentCash = Number(state.currentCash) + Number(params[0]);
      return [{ affectedRows: 1 }];
    },
    "UPDATE cash_transactions SET Amount": (params) => {
      for (const row of state.cashRows) {
        if (
          row.Branch === params[1] &&
          row.Type === "increase" &&
          row.Currency === "TRY" &&
          row.Reason === params[2] &&
          Number(row.Amount) === Number(params[3])
        ) {
          row.Amount = String(params[0]);
        }
      }
      return [{ affectedRows: 1 }];
    },
    "UPDATE total_cash_transactions SET Amount": (params) => {
      for (const row of state.totalCashRows) {
        if (
          row.Branch === params[1] &&
          row.Type === "increase" &&
          row.Currency === "TRY" &&
          row.Reason === params[2] &&
          Number(row.Amount) === Number(params[3])
        ) {
          row.Amount = String(params[0]);
        }
      }
      return [{ affectedRows: 1 }];
    },
  });
  return { db, state };
}

(async () => {
  console.log("Turkish-lira price repair");

  // ------------------------------------------------------------ the planning

  await check("a lira policy left at the euro tariff is planned", () => {
    eq(plannedLiraPrice(liraPolicy({}), TARIFFS), {
      from: 25,
      to: 1650,
      euro: 25,
    });
  });

  await check("the other durations use their own lira price", () => {
    eq(plannedLiraPrice(liraPolicy({ Duration: 30, Price: "35.00" }), TARIFFS).to, 2000);
    eq(plannedLiraPrice(liraPolicy({ Duration: 90, Price: "40" }), TARIFFS).to, 2300);
  });

  await check("the non-turk tax is 200 TRY, not 5", () => {
    eq(TRY_NON_TURK_FEE, 200);
    // 25 EUR + 5 = 30 EUR stored -> 1650 + 200 = 1850 TRY.
    const plan = plannedLiraPrice(liraPolicy({ Price: "30.00", NonTurk: 1 }), TARIFFS);
    eq(plan.from, 30, "the euro price with its own fee");
    eq(plan.to, 1850, "the lira price with the lira fee");
  });

  await check("a policy already on the lira tariff needs nothing", () => {
    eq(plannedLiraPrice(liraPolicy({ Price: "1650.00" }), TARIFFS), null);
  });

  await check("an admin's own price is never overwritten", () => {
    eq(plannedLiraPrice(liraPolicy({ Price: "1999.00" }), TARIFFS), null);
    eq(plannedLiraPrice(liraPolicy({ Price: "0" }), TARIFFS), null);
    eq(plannedLiraPrice(liraPolicy({ Price: "" }), TARIFFS), null);
  });

  await check("euro, annulled, deleted and hand-priced policies are skipped", () => {
    eq(plannedLiraPrice(liraPolicy({ CurrencyType: "EUR" }), TARIFFS), null);
    eq(plannedLiraPrice(liraPolicy({ Annulled: 1 }), TARIFFS), null);
    eq(plannedLiraPrice(liraPolicy({ Deleted: 1 }), TARIFFS), null);
    eq(plannedLiraPrice(liraPolicy({ Kind: "medical" }), TARIFFS), null);
  });

  await check("a branch or type with no lira tariff is never converted", () => {
    eq(plannedLiraPrice(liraPolicy({ Otomobil: "Motor", Price: "26.00" }), TARIFFS), null);
    eq(plannedLiraPrice(liraPolicy({}), { pricing: TARIFFS.pricing, tryPricing: {} }), null);
    // A branch with no tariffs at all.
    eq(plannedLiraPrice(liraPolicy({}), { pricing: {}, tryPricing: {} }), null);
  });

  // ------------------------------------------------------------- the runbook

  const seedState = () => ({
    insurance: [liraPolicy({})],
    currentCash: 25,
    cashRows: [
      { id: 7315, Branch: BRANCH, Type: "increase", Amount: "25.00", Currency: "EUR", Reason: "207497" },
      { id: 7316, Branch: BRANCH, Type: "reduce", Amount: "25.00", Currency: "EUR", Reason: "Edit 207497" },
      { id: 7317, Branch: BRANCH, Type: "increase", Amount: "25.00", Currency: "TRY", Reason: "207497" },
    ],
    totalCashRows: [
      { id: 19611, Branch: BRANCH, Type: "increase", Amount: "25.00", Currency: "EUR", Reason: "207497" },
      { id: 19612, Branch: BRANCH, Type: "reduce", Amount: "25.00", Currency: "EUR", Reason: "Edit 207497" },
      { id: 19613, Branch: BRANCH, Type: "increase", Amount: "25.00", Currency: "TRY", Reason: "207497" },
    ],
  });

  await check("the report writes nothing", async () => {
    const { db } = stateDb(seedState());
    const result = await repairLiraPolicies(db, { apply: false });
    eq(result.rows.length, 1, "one candidate");
    eq(result.rows[0].blanc, "207497");
    eq([result.rows[0].from, result.rows[0].to], [25, 1650]);
    eq(result.applied, false);
    ok(!db.wrote("UPDATE insurance"), "no policy price written");
    ok(!db.wrote("UPDATE current_cash"), "no drawer movement");
    ok(!db.wrote("UPDATE cash_transactions"), "no ledger row written");
  });

  await check("--apply sets the price, the drawer and both TRY ledger rows", async () => {
    const { db, state } = stateDb(seedState());
    const result = await repairLiraPolicies(db, { apply: true });
    eq(result.applied, true);
    eq(state.insurance[0].Price, "1650", "the lira tariff on the policy");
    eq(state.currentCash, 1650, "the drawer holds the lira price");
    eq(state.cashRows[2].Amount, "1650", "the TRY sale row");
    eq(state.totalCashRows[2].Amount, "1650", "the TRY row of the total-cash ledger");
    // The euro history of the same policy is untouched.
    eq(state.cashRows[0].Amount, "25.00", "the euro sale stays");
    eq(state.cashRows[1].Amount, "25.00", "the euro reversal stays");
  });

  await check("a second run is a no-op", async () => {
    const { db, state } = stateDb(seedState());
    await repairLiraPolicies(db, { apply: true });
    const again = await repairLiraPolicies(db, { apply: true });
    eq(again.rows, [], "nothing planned");
    eq(state.insurance[0].Price, "1650", "still the repaired price");
    eq(state.currentCash, 1650, "the drawer did not move twice");
  });

  await check("a lira policy of a closed shift is reported, not repaired", async () => {
    // The shift was cashed up after the policy was written: its money was
    // already handed over, so moving the drawer now would invent cash today.
    const seed = seedState();
    seed.resetAt = "2026-12-24 08:00:00";
    const { db, state } = stateDb(seed);
    const result = await repairLiraPolicies(db, { apply: true });
    eq(result.rows, [], "nothing applied");
    eq(result.skipped.length, 1, "reported for a human");
    ok(result.skipped[0].reason.includes("reset"), "why it was left alone");
    eq(state.insurance[0].Price, "25", "the policy was not touched");
    eq(state.currentCash, 25, "today's drawer was not touched");
  });

  await check("a policy of the open shift survives an earlier reset", async () => {
    const seed = seedState();
    seed.resetAt = "2026-12-23 21:55:15";
    const { db, state } = stateDb(seed);
    const result = await repairLiraPolicies(db, { apply: true });
    eq(result.rows.length, 1, "repaired");
    eq(state.currentCash, 1650, "the drawer of the open shift moved");
  });

  await check("a card or broker lira policy is reported, never half-repaired", async () => {
    const seed = seedState();
    seed.insurance = [liraPolicy({ PaymentType: "Card" })];
    const { db, state } = stateDb(seed);
    const result = await repairLiraPolicies(db, { apply: true });
    eq(result.rows, [], "nothing to apply");
    eq(result.skipped.length, 1, "reported");
    ok(result.skipped[0].reason.includes("cash walk-in"), "the reason is kept");
    eq(state.insurance[0].Price, "25", "the policy was not touched");
    eq(state.currentCash, 25, "the drawer was not touched");
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exitCode = 1;
})();
