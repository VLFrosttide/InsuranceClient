"use strict";

// Node test for src/bulinsScrape.js - how one portal page is turned into our
// insurance fields.
//
// The important promise: the portal's own control NAMES decide the facts that
// price the policy (dates, period, vehicle type, plate), never a keyword guess
// on labels - "Регистрационен номер (ДКН)" and "Начална дата на валидност на
// ДКН" look alike, and a date must never land in the car number again.
//
// Run with:  node test/client/bulinsScrape.test.cjs   (or: npm test)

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
function ok(cond, message) {
  if (!cond) throw new Error(message || "expected truthy");
}

// One vehicle page as the portal really draws it (names copied from a saved
// snapshot; the values are a made-up policy).
const VEHICLE_PAGE = {
  url: "https://online.bulins.bg/ims/tpl/VehicleStep.isc",
  inputs: [
    { tag: "input", label: "Регистрационен номер (ДКН):", name: "vehicle.dkn", value: "34UK252" },
    {
      tag: "input",
      label: "Номер на свидетелство за регистрация на МПС:",
      name: "vehicle.RegistrationNumber",
      value: "SF123456",
    },
    { tag: "input", label: "Рама:", name: "vehicle.rama", value: "JTDBR32E720123456" },
    {
      tag: "input",
      label: "Начална дата на валидност на ДКН:",
      name: "vehicle.DKNValidityStart",
      value: "18.11.2026",
    },
    {
      tag: "input",
      label: "Крайна дата на валидност на ДКН:",
      name: "vehicle.DKNValidityEnd",
      value: "18.11.2026",
    },
    {
      tag: "select",
      label: "Вид МПС:",
      name: "vehicle.vehiclehp.id",
      value: "5",
      selectedText: "Otomobil",
    },
    {
      tag: "select",
      label: "Вид МПС по обем/тонаж/места:",
      name: "vehicle.type.id",
      value: "33",
      selectedText: "Леки автомобили от 1501 см3 до 1600 см3",
    },
  ],
};

// The contract page: the REAL policy dates and the period.
const CONTRACT_PAGE = {
  url: "https://online.bulins.bg/ims/tpl/BorderStep.isc",
  inputs: [
    {
      tag: "input",
      label: "Серия:",
      name: "border.Series",
      value: "FA",
    },
    {
      tag: "input",
      label: "Единен номер на полица:",
      name: "border.GFNumber",
      value: "171446",
    },
    {
      tag: "input",
      label: "Начална дата на валидност:",
      name: "contract.ContractBegin",
      value: "19.11.2026",
    },
    {
      tag: "input",
      label: "Крайна дата на валидност:",
      name: "contract.ContractEnd",
      value: "19.12.2026",
    },
    {
      tag: "select",
      label: "Период:",
      name: "border.ValidityMonths",
      value: "1",
      selectedText: "1 месеца",
    },
  ],
};

const CLIENT_PAGE = {
  url: "https://online.bulins.bg/ims/tpl/BorderClientStep.isc?instype=border",
  inputs: [
    {
      tag: "select",
      label: "Държава:",
      name: "border.Country.ID",
      value: "TR",
      selectedText: "Турция",
    },
    { tag: "input", label: "Име:", name: "border.ClientFullName", value: "AHMET YILMAZ" },
    { tag: "input", label: "Адрес:", name: "border.ClientAddress", value: "İZMİT" },
    { tag: "input", label: "Полица номер:", name: "result.policy", value: "26170121" },
    { tag: "input", label: "Бланка номер:", name: "result.blanc", value: "987654" },
  ],
};

(async () => {
  const {
    extractInsuranceRecord,
    mergeVisitRecords,
    mergeRememberedInputs,
    recordKeyForControlName,
    isPolicyPdfName,
    isPortalReportUrl,
    durationFromPeriod,
  } = await import(pathToFileURL(path.join(ROOT, "src", "bulinsScrape.js")).href);

  await check("the plate comes from vehicle.dkn, never from a DK date", () => {
    const record = extractInsuranceRecord(VEHICLE_PAGE);
    eq(record.CarNumber, "34UK252", "plate");
    ok(!record.StartDate, "no start date on the vehicle page");
    ok(!record.Duration, "no duration on the vehicle page");
  });

  await check("the vehicle type is the Vid MPS select, not the volume class", () => {
    const record = extractInsuranceRecord(VEHICLE_PAGE);
    eq(record.VehicleKind, "Otomobil", "kind");
    eq(record.Otomobil, "Otomobil", "the form name for it");
  });

  await check("the real policy dates come from contract.ContractBegin/End", () => {
    const record = extractInsuranceRecord(CONTRACT_PAGE);
    eq(record.ContractBegin, "19.11.2026", "begin");
    eq(record.ContractEnd, "19.12.2026", "end");
    eq(record.StartDate, "19.11.2026", "the form start date is the contract one");
    eq(record.Duration, "1 месец", "the period is the form option");
    eq(record.BlancSeries, "FA", "the blank series is remembered for the next policy");
    eq(record.BlancNumber, "171446", "the unified policy number after Серия is the blanc");
    ok(!("PolicyNumber" in record), "it is not the policy number");
  });
  await check("the period is found by its 'Период:' label, whatever its name", () => {
    const record = extractInsuranceRecord({
      inputs: [
        {
          tag: "input",
          label: "Начална дата на валидност:",
          name: "contract.ContractBegin",
          value: "01.02.2026",
        },
        {
          tag: "select",
          label: "Период:",
          name: "contract.Validity",
          value: "3",
          selectedText: "3 AY",
        },
      ],
    });
    eq(record.Duration, "3 месеца", "the period option");
    eq(record.ValidityMonths, "3", "the raw value is kept");
  });
  await check("a period name carrying 'Validity' is found without a label", () => {
    const byName = extractInsuranceRecord({
      inputs: [
        {
          tag: "select",
          name: "border.ValidityMonth",
          value: "3",
          selectedText: "3 AY",
        },
      ],
    });
    eq(byName.Duration, "3 месеца", "the singular name variant");

    const byText = extractInsuranceRecord({
      inputs: [
        {
          tag: "select",
          name: "border.ValidityMonths",
          value: "1 AY",
          selectedText: "1 AY",
        },
      ],
    });
    eq(byText.Duration, "1 месец", "the value is the option's text");
  });



  await check("the period's own text is understood", () => {
    eq(durationFromPeriod("1 AY"), "1 месец", "one Turkish month");
    eq(durationFromPeriod("15 GÜN"), "15 дена", "fifteen Turkish days");
    eq(durationFromPeriod("1 месеца"), "1 месец", "Bulgarian month");
    eq(durationFromPeriod("3"), "3 месеца", "numeric months");
    eq(durationFromPeriod("0.5"), "15 дена", "half a month");
    eq(durationFromPeriod("59 дни"), "", "unsupported is never guessed");
  });

  await check("a date label never becomes the period", () => {
    const record = extractInsuranceRecord({
      inputs: [
        {
          tag: "input",
          label: "Начална дата на валидност на ДКН:",
          name: "vehicle.DKNValidityStart",
          value: "18.11.2026",
        },
        {
          tag: "input",
          label: "Начална дата на валидност:",
          name: "contract.ContractBegin",
          value: "19.11.2026",
        },
      ],
    });
    ok(!record.Duration, "no duration from a date");
    ok(!record.ValidityMonths, "no period value invented");
  });
  await check("a period split across table cells is still found", () => {
    const record = extractInsuranceRecord({
      inputs: [],
      tables: [
        [
          ["Период:", "3 AY"],
          ["Начална дата:", "01.02.2026"],
        ],
      ],
    });
    eq(record.Duration, "3 месеца", "the cell next to the label");
  });





  await check("the portal's report/list page never becomes the visit record", () => {
    // "Регистър на полиците" (/ims/Reports/Insurances/index.isc) is a search
    // form: its "Номер на полица:" box carries a 26-series number (the number
    // the portal is about to hand out), and it also has a plate and a date
    // range. Read as the policy it replaced the 27-series number printed on the
    // issued PDF, which is what the Reconcile tab flagged for every advance sale.
    const reportPage = {
      url: "https://online.bulins.bg/ims/Reports/Insurances/index.isc",
      title: "IMS - Регистър на полиците",
      inputs: [
        {
          tag: "input",
          label: "Номер на полица:",
          name: "policyNumber",
          id: "policyNumber",
          value: "26205614",
        },
        {
          tag: "input",
          label: "Номер на автомобил:",
          name: "vehicleDKN",
          id: "vehicleDKN",
          value: "34NYD925",
        },
        {
          tag: "input",
          label: "Начална дата:",
          name: "startDate",
          id: "startDate",
          value: "24.12.2026 г.",
        },
      ],
      tables: [],
    };
    eq(extractInsuranceRecord(reportPage), {}, "nothing at all is read from it");
    ok(isPortalReportUrl(reportPage.url), "the page is recognised as a report");
    ok(
      !isPortalReportUrl("https://online.bulins.bg/ims/tpl/BorderStep.isc"),
      "a policy page is not a report"
    );
    // ... so a visit with the report page still carries the policy's own plate
    // and dates, never the filter's.
    const merged = mergeVisitRecords([
      extractInsuranceRecord(CONTRACT_PAGE),
      extractInsuranceRecord(reportPage),
    ]);
    eq(merged.StartDate, "19.11.2026", "the contract dates survive");
    ok(!("PolicyNumber" in merged), "no policy number comes from the report");
  });

  await check("the client page carries the country, the name and the address", () => {
    const record = extractInsuranceRecord(CLIENT_PAGE);
    eq(record.Country, "Турция", "country");
    eq(record.ClientName, "AHMET YILMAZ", "name");
    eq(record.ClientAddress, "İZMİT", "address");
    eq(record.PolicyNumber, "26170121", "policy");
    eq(record.BlancNumber, "987654", "blanc");
    ok(!("Price" in record), "no price is ever mapped");
  });

  await check("a visit pages fold into one record", () => {
    const merged = mergeVisitRecords([
      extractInsuranceRecord(VEHICLE_PAGE),
      extractInsuranceRecord(CONTRACT_PAGE),
      extractInsuranceRecord(CLIENT_PAGE),
    ]);
    eq(merged.CarNumber, "34UK252", "plate from the vehicle page");
    eq(merged.Otomobil, "Otomobil", "vehicle type from the vehicle page");
    eq(merged.StartDate, "19.11.2026", "dates from the contract page");
    eq(merged.PolicyNumber, "26170121", "numbers from the client page");
  });

  await check("a later value wins, an earlier one is not lost", () => {
    const merged = mergeVisitRecords([
      { CarNumber: "34 A", StartDate: "2026-01-01" },
      { CarNumber: "34 B" },
    ]);
    eq(merged.CarNumber, "34 B", "newer");
    eq(merged.StartDate, "2026-01-01", "older key kept");
  });

  await check("the policy PDF is told from the invoice", () => {
    ok(isPolicyPdfName("BG_02_ FI26170121.pdf"), "policy");
    ok(isPolicyPdfName("BG_02_FI26170121.pdf"), "policy without a space");
    ok(!isPolicyPdfName("7786912d-c345-4815-868c-c46dd5644016.pdf"), "invoice");
    ok(!isPolicyPdfName(""), "empty");
  });

  await check("the control names are matched without regard to case", () => {
    eq(recordKeyForControlName("vehicle.dkn"), "CarNumber");
    eq(recordKeyForControlName("Vehicle.DKN"), "CarNumber");
    eq(recordKeyForControlName("border.ClientFullName"), "ClientName");
    eq(recordKeyForControlName("border.GFNumber"), "BlancNumber");
    eq(recordKeyForControlName("unknown.control"), "");
  });

  await check("the unified policy number box after Серия is the blanc number", () => {
    const byLabel = extractInsuranceRecord({
      inputs: [
        { tag: "input", label: "Серия:", name: "border.Series", value: "FA" },
        { tag: "input", label: "Единен номер на полица:", value: "171446" },
      ],
    });
    eq(byLabel.BlancNumber, "171446", "the label after Серия names the blanc");
    ok(!("PolicyNumber" in byLabel), "the label's полица does not make it the policy number");
    eq(byLabel.BlancSeries, "FA", "the series stays on its own field");
  });

  await check("a plate typed on VehicleStep reaches the visit record", () => {
    // Every real VehicleStep snapshot is taken before the worker types, so the
    // snapshot has an empty plate. The remembered worker edit is the only copy.
    const page = extractInsuranceRecord({
      ...VEHICLE_PAGE,
      inputs: VEHICLE_PAGE.inputs.map((input) =>
        input.name === "vehicle.dkn" ? { ...input, value: "" } : input
      ),
    });
    eq(page.CarNumber, undefined, "the load-time snapshot has no plate");
    const merged = mergeRememberedInputs(page, [
      {
        key: "n:vehicle.dkn",
        name: "vehicle.dkn",
        tag: "input",
        type: "text",
        value: "34UK252",
        target: "CarNumber",
      },
    ]);
    eq(merged.CarNumber, "34UK252", "the worker's plate is used");
  });

  await check("names, addresses and selects come from the remembered values", () => {
    const merged = mergeRememberedInputs({}, [
      {
        name: "border.ClientFullName",
        tag: "input",
        type: "text",
        value: "AHMET YILMAZ",
        target: "OwnerName",
      },
      {
        name: "border.ClientAddress",
        tag: "input",
        type: "text",
        value: "İZMİT",
        target: "OwnerAddress",
      },
      {
        name: "vehicle.vehiclehp.id",
        tag: "select",
        type: "select-one",
        value: "5",
        selectedText: "Otomobil",
        target: "VehicleKind",
      },
      {
        name: "vehicle.dkn",
        tag: "input",
        type: "text",
        value: "34UK252",
        target: "CarNumber",
      },
    ]);
    eq(merged.ClientName, "AHMET YILMAZ", "client name");
    eq(merged.ClientAddress, "İZMİT", "client address");
    eq(merged.VehicleKind, "Otomobil", "the visible select text");
    eq(merged.Otomobil, "Otomobil", "the form's name for it");
    eq(merged.CarNumber, "34UK252", "the plate");
  });

  await check("a cleared field removes its stale page value", () => {
    const merged = mergeRememberedInputs({ CarNumber: "34OLD" }, [
      {
        name: "vehicle.dkn",
        tag: "input",
        type: "text",
        value: "",
        cleared: true,
        target: "CarNumber",
      },
    ]);
    ok(!("CarNumber" in merged), "the cleared plate is gone");
  });

  await check("a remembered period becomes the form duration", () => {
    const merged = mergeRememberedInputs({}, [
      {
        name: "border.ValidityMonths",
        tag: "select",
        type: "select-one",
        value: "3",
        selectedText: "3 AY",
        target: "ValidityMonths",
      },
    ]);
    eq(merged.ValidityMonths, "3", "the raw value");
    eq(merged.Duration, "3 месеца", "the form option");
  });

  await check("a remembered contract date fills the start date", () => {
    const merged = mergeRememberedInputs({}, [
      {
        name: "contract.ContractBegin",
        tag: "input",
        type: "text",
        value: "19.11.2026",
        target: "StartDate",
      },
    ]);
    eq(merged.ContractBegin, "19.11.2026");
    eq(merged.StartDate, "19.11.2026");
  });

  await check("a broken page never throws", () => {
    eq(extractInsuranceRecord(null), {}, "null");
    eq(extractInsuranceRecord({}), {}, "no inputs");
    eq(mergeVisitRecords(null), {}, "no records");
  });

  await check("one control never becomes both numbers", () => {
    // The portal's labels can name both numbers at once (a shared <label>, the
    // same hint over the pair, "Полица / Бланка №"). Without the shape check and
    // the one-control rule, the first input's value became BOTH keys - a saved
    // walk-in then showed the same number in both fields and could not auto-save.
    const shared = "Полица / Бланка №";
    const record = extractInsuranceRecord({
      inputs: [
        { tag: "input", label: "", name: "", id: "", placeholder: shared, value: "175973" },
        { tag: "input", label: "", name: "", id: "", placeholder: shared, value: "26192158" },
      ],
    });
    eq(record.PolicyNumber, "26192158", "the 8-character value is the policy");
    eq(record.BlancNumber, "175973", "the 6-digit value is the blank");
    ok(record.PolicyNumber !== record.BlancNumber, "never the same value twice");
  });

  await check("a shared label in the other order still maps by shape", () => {
    const shared = "Полица / Бланка №";
    const record = extractInsuranceRecord({
      inputs: [
        { tag: "input", label: "", name: "", id: "", placeholder: shared, value: "26192158" },
        { tag: "input", label: "", name: "", id: "", placeholder: shared, value: "175973" },
      ],
    });
    eq(record.PolicyNumber, "26192158", "policy");
    eq(record.BlancNumber, "175973", "blank");
  });

  await check("a remembered blank edit cannot rewrite the policy number", () => {
    // A control without a stable name is remembered by the target guessed from
    // its label, and the label named both numbers - so the worker's blanc edit
    // arrived as target "PolicyNumber". Its shape keeps it out of that field.
    const merged = mergeRememberedInputs({ PolicyNumber: "26192158" }, [
      {
        key: "l:полица / бланка №|input|text",
        name: "",
        id: "",
        tag: "input",
        type: "text",
        value: "175973",
        target: "PolicyNumber",
      },
    ]);
    eq(merged.PolicyNumber, "26192158", "the policy number is untouched");
    ok(!("BlancNumber" in merged), "no blanc is invented from the guess");
  });

  await check("a remembered policy edit still reaches the policy number", () => {
    const merged = mergeRememberedInputs({}, [
      {
        key: "n:result.policy",
        name: "result.policy",
        tag: "input",
        type: "text",
        value: "26170121",
        target: "PolicyNumber",
      },
    ]);
    eq(merged.PolicyNumber, "26170121", "the worker's own policy number");
  });

  await check("a VIN is never taken for the policy or the blank number", () => {
    // A control whose label/placeholder names a number (the portal's shared
    // "Полица / Бланка №") carrying a VIN: the value's own shape decides, and a
    // 17-character VIN is neither an 8-digit policy nor a 6-digit blank.
    const vin = "WVWZZZ1JZ3W386752";
    const record = extractInsuranceRecord({
      inputs: [
        {
          tag: "input",
          label: "",
          name: "",
          id: "",
          placeholder: "Полица / Бланка №",
          value: vin,
        },
        {
          tag: "input",
          label: "Рама:",
          name: "vehicle.rama",
          id: "vehicle_rama",
          placeholder: "",
          value: vin,
        },
      ],
    });
    ok(!("PolicyNumber" in record), "not the policy number");
    ok(!("BlancNumber" in record), "not the blank number");
  });

  await check("a cleared shared-number field does not wipe a good policy number", () => {
    // The worker emptied the blanc box of a shared "Полица / Бланка №" pair.
    // A guessed target (no name on the control) must not delete the policy.
    const merged = mergeRememberedInputs({ PolicyNumber: "26192158" }, [
      {
        key: "l:полица / бланка №|input|text",
        name: "",
        id: "",
        tag: "input",
        type: "text",
        label: "полица / бланка №",
        value: "",
        cleared: true,
        target: "PolicyNumber",
      },
    ]);
    eq(merged.PolicyNumber, "26192158", "the policy number stays");
  });

  await check("a named control's cleared value is still removed", () => {
    const merged = mergeRememberedInputs({ PolicyNumber: "26192158" }, [
      {
        key: "n:result.policy",
        name: "result.policy",
        id: "",
        tag: "input",
        type: "text",
        value: "",
        cleared: true,
        target: "PolicyNumber",
      },
    ]);
    ok(!("PolicyNumber" in merged), "the worker cleared that very field");
  });

  console.log(`\nbulinsScrape: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
