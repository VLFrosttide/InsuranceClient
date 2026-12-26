"use strict";

// Node test for renderer/portalPolicyFacts.js - the portal's own policy facts
// mapped onto OUR form's values. The auto-save may only run when every fact
// maps exactly, so the "no guess" cases matter as much as the good ones.
//
// Run with:  node test/client/portalPolicyFacts.test.cjs   (or: npm test)

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const SOURCE = fs.readFileSync(
  path.join(__dirname, "..", "..", "renderer", "portalPolicyFacts.js"),
  "utf8"
);

const CTX = { console };
vm.createContext(CTX);
vm.runInContext(SOURCE + "\nthis.portalPolicyFacts = portalPolicyFacts;", CTX, {
  filename: "portalPolicyFacts.js",
});
const { portalPolicyFacts } = CTX;

let passed = 0;
let failed = 0;
function check(name, fn) {
  try {
    fn();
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
function ok(cond, message) {
  if (!cond) throw new Error(message || "expected truthy");
}

// A real saved-policy record: the contract runs 19.11 -> 19.12 (30 days).
const POLICY = {
  ContractBegin: "19.11.2026",
  ContractEnd: "19.12.2026",
  ValidityMonths: "1",
  VehicleKind: "Otomobil",
};

check("invalid calendar days never auto-price an issued policy", () => {
  eq(portalPolicyFacts({ ...POLICY, ContractEnd: "31.04.2026" }).ok, false);
  eq(portalPolicyFacts({ ...POLICY, ContractBegin: "2026-02-29" }).ok, false);
});

check("issued facts and PDF fields must agree after formatting", () => {
  eq(CTX.issuedNumbersConflict({ CarNumber: "34 AB 123" }, { carNumber: "34ab123" }), false);
  eq(CTX.issuedNumbersConflict({ CarNumber: "34 AB 123" }, { carNumber: "34AB124" }), true);
  eq(CTX.issuedNumbersConflict({ PolicyNumber: "12345678" }, { policyNumber: "12345679" }), true);
  eq(CTX.issuedNumbersConflict({}, { conflict: true }), true);
});

check("a full record maps to the form's own values", () => {
  const facts = portalPolicyFacts(POLICY);
  eq(facts.ok, true, "ok");
  eq(facts.startDate, "2026-11-19", "the contract's first day, as yyyy-mm-dd");
  eq(facts.durationDays, 30, "days");
  eq(facts.durationOption, "1 месец", "the form's duration option");
  eq(facts.autoType, "Automobile", "the form's vehicle type");
  eq(facts.currency, "EUR", "the branch currency");
});

check("15 days and 3 months are the other two form options", () => {
  eq(
    portalPolicyFacts({ ContractBegin: "01.01.2026", ContractEnd: "16.01.2026" })
      .durationOption,
    "15 дена",
    "15 days"
  );
  eq(
    portalPolicyFacts({ ContractBegin: "01.01.2026", ContractEnd: "01.04.2026" })
      .durationOption,
    "3 месеца",
    "90 days"
  );
});

check("the period select is the fallback when the end day is missing", () => {
  const facts = portalPolicyFacts({
    ContractBegin: "2026-01-01",
    ValidityMonths: "1",
  });
  eq(facts.durationDays, 30, "one month");
  eq(facts.durationOption, "1 месец", "option");
});
check("a period in the portal's own words is understood", () => {
  eq(
    portalPolicyFacts({ ContractBegin: "2026-01-01", ValidityMonths: "1 AY" })
      .durationOption,
    "1 месец",
    "Turkish one month"
  );
  eq(
    portalPolicyFacts({ ContractBegin: "2026-01-01", ValidityMonths: "15 GÜN" })
      .durationOption,
    "15 дена",
    "Turkish fifteen days"
  );
  eq(
    portalPolicyFacts({ ContractBegin: "2026-01-01", Duration: "3 месеца" })
      .durationOption,
    "3 месеца",
    "the scrape's own Duration option"
  );
});



check("a start day is required, and is never guessed", () => {
  const facts = portalPolicyFacts({ ContractEnd: "19.12.2026", VehicleKind: "Otomobil" });
  eq(facts.ok, false, "not ok");
  ok(facts.reasons.includes("start"), "the reason names the start day");
  eq(facts.startDate, "", "no date is invented");
});

check("an unsupported duration is not rounded into a tariff group", () => {
  const facts = portalPolicyFacts({
    ContractBegin: "01.01.2026",
    ContractEnd: "01.03.2026", // 59 days: not 15/30/90
    VehicleKind: "Otomobil",
  });
  eq(facts.ok, false, "not ok");
  ok(facts.reasons.includes("duration"), "the duration is the reason");
});

check("the portal's vehicle types map onto the form's four", () => {
  const base = { ContractBegin: "19.11.2026", ContractEnd: "19.12.2026" };
  eq(portalPolicyFacts({ ...base, VehicleKind: "Otomobil" }).autoType, "Automobile", "car");
  eq(portalPolicyFacts({ ...base, VehicleKind: "Автомобил" }).autoType, "Automobile", "car (bg)");
  eq(portalPolicyFacts({ ...base, VehicleKind: "Motosiklet" }).autoType, "Motor", "motorcycle");
  eq(portalPolicyFacts({ ...base, VehicleKind: "Мотор" }).autoType, "Motor", "motorcycle (bg)");
  eq(portalPolicyFacts({ ...base, VehicleKind: "Minibüs" }).autoType, "Bus", "minibus");
  eq(portalPolicyFacts({ ...base, VehicleKind: "Römork" }).autoType, "Trailer", "trailer");
});

check("a vehicle type outside the four groups falls back to the form", () => {
  const facts = portalPolicyFacts({
    ContractBegin: "19.11.2026",
    ContractEnd: "19.12.2026",
    VehicleKind: "Kamyon",
  });
  eq(facts.ok, false, "not ok");
  ok(facts.reasons.includes("vehicle"), "the type is the reason");
  eq(facts.autoType, "", "nothing is guessed");
});

check("the vehicle type may come from the form's own Otomobil key", () => {
  // Older records carry the value under the form's name; the mapping is the
  // same one.
  const facts = portalPolicyFacts({
    ContractBegin: "19.11.2026",
    ContractEnd: "19.12.2026",
    Otomobil: "Otomobil",
  });
  eq(facts.ok, true, "ok");
  eq(facts.autoType, "Automobile", "car");
});

check("TRY is recognised, everything else is the branch's EUR", () => {
  const base = { ContractBegin: "19.11.2026", ContractEnd: "19.12.2026", VehicleKind: "Otomobil" };
  eq(portalPolicyFacts({ ...base, CurrencyType: "TRY" }).currency, "TRY", "lira");
  eq(portalPolicyFacts({ ...base, CurrencyType: "TL" }).currency, "TRY", "TL");
  eq(portalPolicyFacts({ ...base, CurrencyType: "EUR" }).currency, "EUR", "euro");
  eq(portalPolicyFacts(base).currency, "EUR", "no currency field");
});

check("the date parser takes the portal's dd.mm.yyyy and iso alike", () => {
  eq(portalPolicyFacts({ ...POLICY, ContractBegin: "2026-11-19" }).startDate, "2026-11-19", "iso");
  eq(portalPolicyFacts({ ...POLICY, ContractBegin: "19/11/2026" }).startDate, "2026-11-19", "slashes");
  const bad = portalPolicyFacts({ ...POLICY, ContractBegin: "not a date" });
  eq(bad.ok, false, "a broken date is not a date");
});

check("a broken record never throws", () => {
  eq(portalPolicyFacts(null).ok, false, "null");
  eq(portalPolicyFacts({}).ok, false, "empty");
});

console.log(`\nportalPolicyFacts: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
