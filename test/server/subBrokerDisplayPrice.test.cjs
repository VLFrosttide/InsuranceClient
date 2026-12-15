"use strict";

// Node test for the sub-broker DISPLAY PRICE snapshot (insurance.DisplayPrice).
//
// A sub-broker's policies are shown and billed at the sub-broker's own tariff
// list ("display price"). That price used to be looked up live, so raising the
// tariff list re-priced every old policy. The price is now frozen on the policy
// when it is written; these tests cover that every display path prefers the
// frozen value and falls back to the current tariff only for older rows.
//
// Runs against the REAL InsuranceServer files (see test/serverPath.cjs).
//
// Run with:  node test/server/subBrokerDisplayPrice.test.cjs   (or: npm test)

const { serverFile } = require("../serverPath.cjs");
const Brokers = require(serverFile("Requests", "Brokers.js"));
const BrokerHistory = require(serverFile("Requests", "BrokerHistory.js"));
const bills = require(serverFile("db", "brokerBills.js"));
const repair = require(serverFile("db", "repair-display-prices.js"));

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
function eq(actual, expected, msg) {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b)
    throw new Error((msg || "values differ") + ` (got ${a}, want ${b})`);
}

console.log("Sub-broker display price is frozen on the policy");

check("the frozen DisplayPrice wins over the current (raised) tariff", () => {
  const row = {
    DisplayPrice: "19.5",
    Otomobil: "Automobile",
    Duration: 15,
    NonTurk: 0,
  };
  eq(Brokers.displayPriceFor(row, { Auto: { 15: 20 } }), 19.5, "frozen price");
});

check("a legacy row without DisplayPrice falls back to the tariff", () => {
  const row = { Otomobil: "Automobile", Duration: 15, NonTurk: 1 };
  eq(Brokers.displayPriceFor(row, { Auto: { 15: 20 } }), 25, "tariff + NonTurk");
  eq(
    Brokers.displayPriceFor({ ...row, DisplayPrice: "" }, { Auto: { 15: 20 } }),
    25,
    "a blank DisplayPrice falls back too"
  );
});

check("a sub-broker bill line is charged its frozen price, not the new tariff", () => {
  const row = {
    Price: "30",
    Otomobil: "Automobile",
    Duration: 15,
    NonTurk: 0,
    DisplayPrice: "19.5",
  };
  const priced = bills.priceLineForBroker(
    bills.toBillLine(row),
    row,
    { subPricing: { Auto: { 15: 20 } }, priceFor: Brokers.displayPriceFor }
  );
  eq(priced.amount, 19.5, "charged the frozen price");
  eq(priced.cost, 30, "cost to us stays the stored sale price");
  eq(priced.displayPrice, 19.5, "display price reported");
});

check("the broker history API prices a sub-broker policy at its frozen price", () => {
  const mapped = BrokerHistory.mapPolicy(
    {
      Price: "30",
      Annulled: 0,
      Otomobil: "Automobile",
      Duration: 15,
      DisplayPrice: "19.5",
    },
    { isSub: true, pricing: { Auto: { 15: 20 } } }
  );
  eq(mapped.price, 19.5, "history price");
});

// --- the repair runbook helpers ---------------------------------------------

check("the old tariff subtracts the documented raise only where it applied", () => {
  const old = repair.oldPricingFrom(
    { Auto: { 15: 19.5, 90: 42.5, 30: 30, 365: 0 }, Motor: { 15: 0 } },
    repair.parseDeltas("")
  );
  eq(old.Auto["15"], 19, "15d - 0.50");
  eq(old.Auto["90"], 41, "90d - 1.50");
  eq(old.Auto["30"], 30, "30d untouched");
  eq(old.Auto["365"], 0, "zero stays zero");
  eq(old.Motor["15"], 0, "a zero 15d stays zero");
});

check("a policy written before the raise keeps the old tariff price", () => {
  const oldPricing = { Auto: { 15: 19, 90: 41 } };
  const currentPricing = { Auto: { 15: 19.5, 90: 42.5 } };
  const before = "2026-12-15 00:00:00";
  const base = { Otomobil: "Automobile", Duration: 15, NonTurk: 0 };
  eq(
    repair.plannedDisplayPrice(
      { ...base, CreationDate: "2026-12-10 09:00:00" },
      { oldPricing, currentPricing, before }
    ),
    19,
    "pre-raise policy gets the old price"
  );
  eq(
    repair.plannedDisplayPrice(
      { ...base, CreationDate: "2026-12-16 09:00:00" },
      { oldPricing, currentPricing, before }
    ),
    19.5,
    "post-raise policy gets the current price"
  );
  eq(
    repair.plannedDisplayPrice(
      { ...base, NonTurk: 1, CreationDate: "2026-12-10 09:00:00" },
      { oldPricing, currentPricing, before }
    ),
    24,
    "the non-Turk +5 is added to the old price"
  );
});

check("the raise moment accepts an override and defaults without a marker", () => {
  eq(
    repair.resolveRaiseMoment("", "2026-12-15"),
    "2026-12-15 00:00:00",
    "a bare day becomes midnight"
  );
  eq(
    repair.resolveRaiseMoment("", "2026-12-15 08:30"),
    "2026-12-15 08:30:00",
    "a clock is kept"
  );
  eq(
    repair.resolveRaiseMoment("not-a-date", ""),
    repair.DEFAULT_BEFORE,
    "a bad marker falls back to the default"
  );
});

check("deltas parse with a default and reject garbage", () => {
  eq(repair.parseDeltas(""), { 15: 0.5, 90: 1.5 }, "default raise");
  eq(repair.parseDeltas("15:1,90:2.5"), { 15: 1, 90: 2.5 }, "custom deltas");
  let threw = false;
  try {
    repair.parseDeltas("nonsense");
  } catch {
    threw = true;
  }
  eq(threw, true, "garbage is rejected");
});

(async () => {
  await checkAsync("the sub-broker display balance uses the frozen price", async () => {
    const row = {
      BlancNumber: "300001",
      Otomobil: "Automobile",
      Duration: 15,
      NonTurk: 0,
      Annulled: 0,
      DisplayPrice: "19.5",
    };
    const conn = {
      query: async (sql) => {
        const s = String(sql);
        if (s.includes("FROM insurance")) return [[row]];
        if (s.includes("AS Paid")) return [[{ Paid: 0 }]];
        return [[]];
      },
    };
    const disp = await Brokers.computeSubBrokerDisplayData(conn, 1, {
      Auto: { 15: 20 },
    });
    eq(
      disp.mapMovementAmount({ Type: "policy", BlancNumber: "300001" }),
      -19.5,
      "balance charges the frozen price"
    );
  });
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();

