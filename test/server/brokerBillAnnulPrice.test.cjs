"use strict";

// Node test for the annulled-policy amounts in a broker bill.
//
// Once an annulled policy's tax becomes its new Price, the original sale price
// lives in OriginalPrice. The tax is kept from the broker ONLY when the BROKER
// was at fault (AnnulReason = 'broker'); an employee-fault or no-fault
// annulment refunds the broker the whole price (the tax comes out of the
// employee's payroll or is not charged at all), so it is charged 0 on the bill
// and the refund is the whole sale price. Same rule as the broker balance
// (Requests/Brokers.js recalculateBrokerBalance).
//
// Runs against the REAL InsuranceServer/db/brokerBills.js (see
// test/serverPath.cjs), so a change to the production helpers is caught here.
//
// Run with:  node test/server/brokerBillAnnulPrice.test.cjs   (or: npm test)

const { serverFile } = require("../serverPath.cjs");
const {
  refundAmount,
  policyAmount,
  toBillLine,
  priceLineForBroker,
} = require(serverFile("db", "brokerBills.js"));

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
function eq(actual, expected, msg) {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b)
    throw new Error((msg || "values differ") + ` (got ${a}, want ${b})`);
}

console.log("Broker bills — annulled policies (tax is Price, original is kept)");

check("a converted annulled row of the BROKER is billed its tax", () => {
  const row = {
    Price: "9",
    OriginalPrice: "100",
    AnnulFee: "9",
    Annulled: 1,
    AnnulReason: "broker",
  };
  eq(policyAmount(row), 9, "charged amount");
  eq(toBillLine(row).amount, 9, "bill line amount");
});

check("an employee-fault annulled row is billed 0", () => {
  // Example 170645: OriginalPrice 19.5, AnnulFee 1.00, AnnulReason 'worker'.
  // The broker got the whole 19.50 back (balance: policy -19.50, annulment
  // +19.50); the 1.00 came out of the employee's payroll, so the bill line is 0.
  const row = {
    Price: "1",
    OriginalPrice: "19.5",
    AnnulFee: "1.00",
    Annulled: 1,
    AnnulReason: "worker",
  };
  eq(policyAmount(row), 0, "charged amount");
  eq(toBillLine(row).amount, 0, "bill line amount");
  eq(toBillLine(row).annulled, true, "still marked annulled");
});

check("a no-fault annulled row is billed 0", () => {
  const row = {
    Price: "0",
    OriginalPrice: "40",
    AnnulFee: "0.00",
    Annulled: 1,
    AnnulReason: "none",
  };
  eq(policyAmount(row), 0, "charged amount");
});

check("a legacy annulled row without a reason is not the broker's fault", () => {
  // Matches the balance SQL: LOWER(TRIM(COALESCE(AnnulReason, ''))) = 'broker'
  // is the only case that keeps the fee.
  eq(
    policyAmount({ Price: "9", OriginalPrice: "100", AnnulFee: "9", Annulled: 1 }),
    0,
    "no AnnulReason stored"
  );
});

check("a legacy broker-fault row without AnnulFee keeps its Price (the tax)", () => {
  eq(
    policyAmount({
      Price: "7",
      OriginalPrice: "100",
      AnnulFee: null,
      Annulled: 1,
      AnnulReason: "broker",
    }),
    7,
    "COALESCE(AnnulFee, Price)"
  );
});

check("an active policy is still billed its Price", () => {
  eq(policyAmount({ Price: "30", Annulled: 0, AnnulReason: "broker" }), 30);
});

check("a converted annulled row of the broker refunds original - tax", () => {
  eq(
    refundAmount({
      Price: "9",
      OriginalPrice: "100",
      AnnulFee: "9",
      Annulled: 1,
      AnnulReason: "broker",
    }),
    91,
    "100 - 9"
  );
});

check("an employee-fault annulled row refunds the whole price", () => {
  eq(
    refundAmount({
      Price: "1",
      OriginalPrice: "19.5",
      AnnulFee: "1.00",
      Annulled: 1,
      AnnulReason: "worker",
    }),
    19.5,
    "the 1.00 is the employee's payroll mistake, not the broker's"
  );
});

check("an older annulled row without OriginalPrice still refunds", () => {
  eq(
    refundAmount({
      Price: "100",
      AnnulFee: "9",
      Annulled: 1,
      AnnulReason: "broker",
    }),
    91,
    "falls back to Price"
  );
});

check("a sub-broker refund uses its own display price", () => {
  eq(
    refundAmount(
      {
        Price: "9",
        OriginalPrice: "100",
        AnnulFee: "9",
        Annulled: 1,
        AnnulReason: "broker",
      },
      120
    ),
    111,
    "120 - 9"
  );
  eq(
    refundAmount(
      {
        Price: "1",
        OriginalPrice: "19.5",
        AnnulFee: "1",
        Annulled: 1,
        AnnulReason: "worker",
      },
      20.5
    ),
    20.5,
    "worker fault: the whole display price"
  );
});

check("an annulled sub-broker line of the broker is charged the tax, not the tariff", () => {
  const row = {
    Price: "9",
    OriginalPrice: "100",
    AnnulFee: "9",
    Annulled: 1,
    AnnulReason: "broker",
    Otomobil: "Automobile",
    Duration: 15,
  };
  const line = toBillLine(row);
  const priced = priceLineForBroker(
    line,
    row,
    { subPricing: { Automobile: { 15: 120 } }, priceFor: () => 120 }
  );
  eq(priced.amount, 9, "charged at the tax");
  eq(priced.cost, 9, "cost to us is the tax too");
});

check("an employee-fault annulled sub-broker line is charged 0", () => {
  const row = {
    Price: "1",
    OriginalPrice: "19.5",
    AnnulFee: "1",
    Annulled: 1,
    AnnulReason: "worker",
    Otomobil: "Automobile",
    Duration: 15,
    DisplayPrice: "20.5",
  };
  const line = toBillLine(row);
  const priced = priceLineForBroker(
    line,
    row,
    { subPricing: { Automobile: { 15: 20.5 } }, priceFor: () => 20.5 }
  );
  eq(priced.amount, 0, "charged 0, not the tax and not the tariff");
  eq(priced.cost, 0, "cost to us is 0 too");
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
