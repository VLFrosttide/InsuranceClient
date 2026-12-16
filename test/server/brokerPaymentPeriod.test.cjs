"use strict";

// Node test for the billing period a broker payment is tied to
// (InsuranceServer/db/brokerPayments.js):
//
//   - a payment that settles a bill carries the bill's OWN period;
//   - a payment made outside a bill belongs to the period of its own day;
//   - recordBrokerPayment writes BillId + the period onto the payment row;
//   - old payments without a period get the period of their day (backfill).
//
// Run with:  node test/server/brokerPaymentPeriod.test.cjs   (or: npm test)

const { serverFile } = require("../serverPath.cjs");
const payments = require(serverFile("db", "brokerPayments.js"));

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
  if (a !== b) throw new Error((msg || "values differ") + ` (got ${a}, want ${b})`);
}
function ok(value, msg) {
  if (!value) throw new Error(msg || "expected a truthy value");
}

console.log("Broker payments — tied to the billing period");

(async () => {
  await check("a payment to a bill takes the bill's own period", async () => {
    eq(
      payments.paymentPeriod("2026-12-16 10:00:00", {
        billingPeriodStart: "2026-12-01",
        billingPeriodEnd: "2026-12-14",
      }),
      { start: "2026-12-01", end: "2026-12-14" },
      "late payment keeps the bill's period"
    );
  });

  await check("a payment outside a bill belongs to the period of its own day", async () => {
    eq(payments.paymentPeriod("2026-12-05 10:00:00"), { start: "2026-12-01", end: "2026-12-14" }, "1..14");
    eq(payments.paymentPeriod("2026-12-16 10:00:00"), { start: "2026-12-15", end: "2026-12-31" }, "15..31");
    eq(payments.paymentPeriod("2026-02-20 10:00:00"), { start: "2026-02-15", end: "2026-02-28" }, "short month");
    eq(
      payments.paymentPeriod(new Date(2026, 11, 5, 12, 0, 0)),
      { start: "2026-12-01", end: "2026-12-14" },
      "a Date value"
    );
  });

  await check("recordBrokerPayment stores the bill and its period on the payment row", async () => {
    const calls = [];
    const conn = {
      query: async (sql, params) => {
        calls.push({ sql: String(sql), params });
        if (String(sql).includes("broker_balance_movements")) return [{ insertId: 5 }];
        return [{}];
      },
    };
    await payments.recordBrokerPayment(conn, 3, 80, "increase", {
      createdAt: "2026-12-16 09:00:00",
      branch: "Office",
      author: "admin",
      billId: 10,
      billingPeriodStart: "2026-12-01",
      billingPeriodEnd: "2026-12-14",
    });
    const insert = calls.find((c) => c.sql.includes("INSERT INTO broker_payments"));
    ok(insert, "the payment row is written");
    ok(insert.sql.includes("BillId"), "BillId column");
    ok(insert.sql.includes("BillingPeriodStart"), "period start column");
    ok(insert.sql.includes("BillingPeriodEnd"), "period end column");
    eq(insert.params.slice(-3), [10, "2026-12-01", "2026-12-14"], "bill id + period");
    eq(insert.params[1], 80, "the amount");
  });

  await check("a manual payment (no bill) gets the period of its day", async () => {
    const calls = [];
    const conn = {
      query: async (sql, params) => {
        calls.push({ sql: String(sql), params });
        if (String(sql).includes("broker_balance_movements")) return [{ insertId: 6 }];
        return [{}];
      },
    };
    await payments.recordBrokerPayment(conn, 3, 50, "handover", {
      createdAt: "2026-12-20 11:00:00",
      recipient: "Owner",
    });
    const insert = calls.find((c) => c.sql.includes("INSERT INTO broker_payments"));
    eq(insert.params.slice(-3), [null, "2026-12-15", "2026-12-31"], "no bill, the day's period");
  });

  await check("old payments get the period of their own day", async () => {
    const updates = [];
    const db = {
      query: async (sql, params) => {
        if (/SELECT id, CreatedAt FROM broker_payments/.test(sql)) {
          return [
            [
              { id: 1, CreatedAt: "2026-12-16 09:00:00" },
              { id: 2, CreatedAt: new Date(2026, 11, 5, 12, 0, 0) },
            ],
          ];
        }
        if (/UPDATE broker_payments/.test(sql)) {
          updates.push(params);
          return [{}];
        }
        return [[]];
      },
    };
    await payments.fillPaymentPeriods(db);
    eq(
      updates,
      [
        ["2026-12-15", "2026-12-31", 1],
        ["2026-12-01", "2026-12-14", 2],
      ],
      "each row filled with its own day's period"
    );
  });

  await check("a re-dated manual payment's period follows its new day", async () => {
    const updates = [];
    const conn = {
      query: async (sql, params) => {
        updates.push({ sql: String(sql), params });
        if (/SELECT id, BillId FROM broker_payments WHERE MovementId = \?/.test(sql)) {
          return [[{ id: 9, BillId: null }]];
        }
        return [{}];
      },
    };
    await payments.syncBrokerPaymentFromMovement(conn, {
      brokerId: 3,
      movementId: 4,
      type: "handover",
      amount: 50,
      recipient: "Owner",
      createdAt: "2026-12-20 11:00:00",
      deleted: false,
    });
    const period = updates.find((u) =>
      /UPDATE broker_payments SET BillingPeriodStart = \?, BillingPeriodEnd = \?/.test(
        u.sql
      )
    );
    ok(period, "the period is refreshed");
    eq(
      period.params,
      ["2026-12-15", "2026-12-31", 9],
      "the period of the corrected day"
    );
  });

  await check("a bill payment keeps the bill's own period when re-dated", async () => {
    const updates = [];
    const conn = {
      query: async (sql, params) => {
        updates.push({ sql: String(sql), params });
        if (/SELECT id, BillId FROM broker_payments WHERE MovementId = \?/.test(sql)) {
          return [[{ id: 9, BillId: 3 }]];
        }
        return [{}];
      },
    };
    await payments.syncBrokerPaymentFromMovement(conn, {
      brokerId: 3,
      movementId: 4,
      type: "increase",
      amount: 80,
      reason: "Bill payment",
      createdAt: "2026-12-20 11:00:00",
      deleted: false,
    });
    ok(
      !updates.some((u) => /BillingPeriodStart/.test(u.sql)),
      "the bill's period is untouched"
    );
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();