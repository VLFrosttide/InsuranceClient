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
const { parseBrokerInfo, hasBrokerInfo, requestMessageText, REQUEST_INFO_KEYS } =
  CTX;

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
  "Color: Черен",
  "",
  "Моля, издайте полицата.",
].join("\n");

check("the five keys are the ones the broker client sends", () => {
  eq(
    REQUEST_INFO_KEYS.map(([key]) => key),
    ["clientName", "address", "chassisNumber", "carBrand", "color"]
  );
});

check("the facts are parsed out of the body", () => {
  eq(parseBrokerInfo(BODY), {
    clientName: "Иван Иванов",
    address: "София, ул. „Витоша“ 12",
    chassisNumber: "WVWZZZ1JZ3W386752",
    carBrand: "Volkswagen",
    color: "Черен",
  });
});

check("a body without a block yields nothing", () => {
  eq(parseBrokerInfo("Моля, издайте полицата."), {
    clientName: "",
    address: "",
    chassisNumber: "",
    carBrand: "",
    color: "",
  });
  eq(parseBrokerInfo(""), { clientName: "", address: "", chassisNumber: "", carBrand: "", color: "" });
  eq(parseBrokerInfo(null).address, "");
});

check("a block with some lines missing still parses the rest", () => {
  eq(parseBrokerInfo("[Broker info]\nClient name: Мария\nColor: Червен"), {
    clientName: "Мария",
    address: "",
    chassisNumber: "",
    carBrand: "",
    color: "Червен",
  });
});

check("an old message that merely starts with a colon line is not a block", () => {
  eq(parseBrokerInfo("Note: please hurry").color, "");
});

check("hasBrokerInfo says whether anything was provided", () => {
  eq(hasBrokerInfo(parseBrokerInfo(BODY)), true);
  eq(hasBrokerInfo(parseBrokerInfo("")), false);
  eq(hasBrokerInfo(parseBrokerInfo("[Broker info]\nColor: Бял")), true);
});

check("the broker's own words are what is left", () => {
  eq(requestMessageText(BODY), "Моля, издайте полицата.");
  eq(requestMessageText("Моля"), "Моля");
  eq(requestMessageText("[Broker info]\nClient name: Мария"), "");
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exitCode = 1;
