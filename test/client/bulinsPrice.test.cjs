"use strict";

// Node test for src/bulinsPrice.js - the amount the completion banner shows a
// walk-in customer.
//
// Run with:  node test/client/bulinsPrice.test.cjs   (or: npm test)

const path = require("path");
const { pathToFileURL } = require("url");

const ROOT = path.join(__dirname, "..", "..");

let passed = 0;
let failed = 0;
async function check(name, fn) {
  try {
    await fn();
    passed++;
    console.log("  PASS  " + name);
  } catch (err) {
    failed++;
    console.log("  FAIL  " + name + "  -> " + ((err && err.message) || err));
  }
}
function eq(actual, expected, label) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${label || "value"}: expected ${e}, got ${a}`);
}

const PRICING = {
  Auto: { 15: 25, 30: 45, 90: 110 },
  Motor: { 15: 15, 30: 25.5, 90: 60 },
};

(async () => {
  const {
    chargeForRecord,
    currencyFromRecord,
    durationDaysFromRecord,
    pricingVehicleKey,
  } = await import(pathToFileURL(path.join(ROOT, "src", "bulinsPrice.js")).href);

  await check("the contract dates give the form's duration", () => {
    eq(durationDaysFromRecord({ ContractBegin: "19.11.2026", ContractEnd: "19.12.2026" }), 30);
    eq(durationDaysFromRecord({ ContractBegin: "19.11.2026", ContractEnd: "04.12.2026" }), 15);
    eq(durationDaysFromRecord({ ContractBegin: "19.11.2026", ContractEnd: "17.02.2027" }), 90);
  });

  await check("a period text/value is the fallback", () => {
    eq(durationDaysFromRecord({ ValidityMonths: "1" }), 30);
    eq(durationDaysFromRecord({ ValidityMonths: "3" }), 90);
    eq(durationDaysFromRecord({ Duration: "1 месеца" }), 30);
    eq(durationDaysFromRecord({ Duration: "15 GÜN" }), 15);
  });

  await check("an unknown duration is not guessed", () => {
    eq(durationDaysFromRecord({ ContractBegin: "31.02.2024", ValidityMonths: "1" }), 0);
    eq(durationDaysFromRecord({}), 0);
    eq(durationDaysFromRecord({ ValidityMonths: "12" }), 0);
  });

  await check("the portal's vehicle text maps onto the tariff keys", () => {
    eq(pricingVehicleKey("Лек автомобил до 120 Kw"), "Auto");
    eq(pricingVehicleKey("Motosiklet"), "Motor");
    eq(pricingVehicleKey("Minibüs"), "Bus");
    eq(pricingVehicleKey("Römork"), "Trailer");
    eq(pricingVehicleKey("Kamyon"), "");
  });

  await check("the amount is the branch tariff plus non-Turk", () => {
    const record = {
      ContractBegin: "19.11.2026",
      ContractEnd: "19.12.2026",
      VehicleKind: "Лек автомобил до 120 Kw",
    };
    eq(chargeForRecord({ record, pricing: PRICING }), {
      known: true,
      amount: 45,
      currency: "EUR",
      cardFee: 2,
    });
    eq(chargeForRecord({ record, pricing: PRICING, nonTurk: true }).amount, 50);
  });

  await check("TRY uses the lira table and the 200 fee", () => {
    const record = {
      ContractBegin: "19.11.2026",
      ContractEnd: "19.12.2026",
      VehicleKind: "Otomobil",
      CurrencyType: "TRY",
    };
    eq(currencyFromRecord(record), "TRY");
    const tryPricing = { Auto: { 30: 245 } };
    eq(chargeForRecord({ record, pricing: PRICING, tryPricing }), {
      known: true,
      amount: 245,
      currency: "TRY",
      cardFee: 2,
    });
    eq(
      chargeForRecord({ record, pricing: PRICING, tryPricing, nonTurk: true }).amount,
      445
    );
  });

  await check("a missing tariff is never a guessed price", () => {
    const record = {
      ContractBegin: "19.11.2026",
      ContractEnd: "19.12.2026",
      VehicleKind: "Лек автомобил до 120 Kw",
    };
    eq(chargeForRecord({ record, pricing: {} }), {
      known: false,
      amount: null,
      currency: "EUR",
      cardFee: 2,
    });
    eq(chargeForRecord({ record: {}, pricing: PRICING }).known, false);
  });

  console.log(`\nbulinsPrice: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
