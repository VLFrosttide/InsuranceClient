"use strict";

// Node test for renderer/requestInfo.js - the client/vehicle facts the
// BrokerClient writes into a broker request's body. Runs the REAL renderer file
// in a vm.
//
// Run with:  node test/client/requestInfo.test.cjs   (or: npm test)

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const SOURCE = fs.readFileSync(
  path.join(__dirname, "..", "..", "renderer", "requestInfo.js"),
  "utf8"
);

const CTX = { console };
vm.createContext(CTX);
vm.runInContext(
  SOURCE + "\nthis.REQUEST_INFO_KEYS = REQUEST_INFO_KEYS;",
  CTX,
  { filename: "requestInfo.js" }
);
const {
  parseBrokerInfo,
  hasBrokerInfo,
  requestMessageText,
  REQUEST_INFO_KEYS,
  requestPaymentInfo,
  requestPaymentLabelKey,
} = CTX;

let passed = 0;
let failed = 0;
function check(name, fn) {
  try {
    fn();
    passed++;
    console.log("  PASS  " + name);
  } catch (err) {
    failed++;
    console.log("  FAIL  " + name);
    console.log("        " + ((err && err.message) || err));
  }
}
function eq(actual, expected, label) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${label || "value"}: expected ${e}, got ${a}`);
}

const BODY = [
  "[Broker info]",
  "Client name: Иван Иванов",
  "Address: София, ул. „Витоша“ 12",
  "Chassis number: WVWZZZ1JZ3W386752",
  "Car brand: Volkswagen",
  "Color: ЧЕРЕН",
  "Country: Турция",
  "Car model: Passat",
  "Engine number: ABC123456",
  "Seats: 5",
  "Alarm: Да",
  "Mode: express",
  "",
  "Моля, издайте полицата.",
].join("\n");

/** Every fact empty - what a plain message parses to. */
function emptyInfo() {
  return parseBrokerInfo("");
}

check("the keys are the ones the broker client sends", () => {
  eq(REQUEST_INFO_KEYS.map(([key]) => key), [
    "clientName",
    "address",
    "chassisNumber",
    "carBrand",
    "color",
    "country",
    "carModel",
    "engineNumber",
    "carBrandOther",
    "carModelOther",
    "vehicleTypeVolume",
    "engineCapacity",
    "coupe",
    "vehicleKind",
    "seats",
    "doors",
    "alarm",
    "mode",
  ]);
});

check("the facts are parsed out of the body", () => {
  const expected = emptyInfo();
  Object.assign(expected, {
    clientName: "Иван Иванов",
    address: "София, ул. „Витоша“ 12",
    chassisNumber: "WVWZZZ1JZ3W386752",
    carBrand: "Volkswagen",
    color: "ЧЕРЕН",
    country: "Турция",
    carModel: "Passat",
    engineNumber: "ABC123456",
    seats: "5",
    alarm: "Да",
    mode: "express",
  });
  eq(parseBrokerInfo(BODY), expected);
});

check("a body without a block yields nothing", () => {
  eq(parseBrokerInfo("Моля, издайте полицата."), emptyInfo());
  eq(parseBrokerInfo(""), emptyInfo());
  eq(parseBrokerInfo(null).address, "");
});

check("a block with some lines missing still parses the rest", () => {
  const expected = emptyInfo();
  expected.clientName = "Мария";
  expected.color = "Червен";
  eq(parseBrokerInfo("[Broker info]\nClient name: Мария\nColor: Червен"), expected);
});

check("a body from before the new facts still parses the old ones", () => {
  const old = parseBrokerInfo(
    "[Broker info]\nClient name: Иван\nCar brand: BMW\nCar model: X1"
  );
  eq(old.clientName, "Иван");
  eq(old.carBrand, "BMW");
  eq(old.carModel, "X1");
  eq(old.engineNumber, "");
  eq(old.mode, "");
});

check("an old message that merely starts with a colon line is not a block", () => {
  eq(parseBrokerInfo("Note: please hurry").color, "");
});

check("hasBrokerInfo says whether anything was provided", () => {
  eq(hasBrokerInfo(parseBrokerInfo(BODY)), true);
  eq(hasBrokerInfo(parseBrokerInfo("")), false);
  eq(hasBrokerInfo(parseBrokerInfo("[Broker info]\nColor: Бял")), true);
  eq(hasBrokerInfo(parseBrokerInfo("[Broker info]\nMode: standard")), true);
});

check("the broker's own words are what is left", () => {
  eq(requestMessageText(BODY), "Моля, издайте полицата.");
  eq(requestMessageText("Моля"), "Моля");
  eq(requestMessageText("[Broker info]\nClient name: Мария"), "");
});

check("a request's card payment is read and labelled by its state", () => {
  eq(requestPaymentInfo({}), null);
  eq(requestPaymentInfo({ payment: null }), null);
  const paid = requestPaymentInfo({
    payment: {
      status: "paid",
      amount: "50.00",
      currency: "eur",
      paidAt: "2027-01-01T12:00:00.000Z",
    },
  });
  eq(paid.status, "paid");
  eq(paid.amount, 50);
  eq(paid.currency, "EUR");
  eq(requestPaymentLabelKey(paid), "requests.payment.paid");
  eq(
    requestPaymentLabelKey({ status: "open" }),
    "requests.payment.open"
  );
  eq(
    requestPaymentLabelKey({ status: "failed" }),
    "requests.payment.failed"
  );
  eq(
    requestPaymentLabelKey({ status: "expired" }),
    "requests.payment.expired"
  );
  eq(
    requestPaymentLabelKey({ status: "cancelled" }),
    "requests.payment.cancelled"
  );
  eq(requestPaymentLabelKey({ status: "something-else" }), "");
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exitCode = 1;
