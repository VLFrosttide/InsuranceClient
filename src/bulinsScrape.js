"use strict";
// Mapping of a scraped Bulins page onto our insurance fields.
//
// The portal names its controls in a way that is stable across languages
// (`contract.ContractBegin`, `border.ValidityMonths`, `vehicle.dkn`, ...), while
// its visible labels are Bulgarian/Turkish and often look alike ("Регистрационен
// номер (ДКН)" against "Начална дата на валидност на ДКН"). Matching keywords
// against labels therefore grabbed the WRONG controls (a date landed in the car
// number, another date in the duration). The names below are authoritative for
// the facts that decide the price and the dates; the loose keyword table is kept
// only for the policy / blank numbers on pages that put them in text inputs,
// and the two PDFs are the final source for every number anyway.
//
// Free of Electron (the caller passes a snapshot object), so it is tested with
// plain Node (see test/client/bulinsScrape.test.cjs), the same way
// ./bulinsFields.js and ./desktopPdfWatch.js are.

export function normalize(text) {
  return String(text || "").toLowerCase().replace(/\s+/g, " ").trim();
}

// The portal input name -> our field. Only the names seen on the real pages are
// listed; anything else is left to the keyword fallback below.
const EXACT_NAMES = {
  "vehicle.dkn": "CarNumber",
  "contract.ContractBegin": "ContractBegin",
  "contract.ContractEnd": "ContractEnd",
  "border.ValidityMonths": "ValidityMonths",
  "vehicle.vehiclehp.id": "VehicleKind",
  "border.Country.ID": "Country",
  "border.ClientFullName": "ClientName",
  "border.ClientAddress": "ClientAddress",
};

// The two numbers the portal only shows as generated values on its result
// pages. The policy number is also read out of the policy PDF's file name and
// the blank number out of the sticker PDF, so these are a first guess that the
// PDFs then confirm or correct.
const NUMBER_TARGETS = [
  ["PolicyNumber", ["полица", "policy", "poliçe", "police"]],
  ["BlancNumber", ["blanc", "бланка", "formul"]],
];

// Which of the two PDFs is the policy (same rule pdfFields.js reads the policy
// number with). Re-exported here so the flow code has one import for the scrape
// and the download classification.
export function isPolicyPdfName(filename) {
  return /^BG_02_\s*FI/i.test(String(filename || ""));
}

function inputValue(input) {
  // A select reports its chosen option's value in `value` and its visible text
  // in `selectedText`; the text is what the worker sees and what our form's
  // option lists are compared against.
  const text = String(
    input && input.selectedText != null && String(input.selectedText).trim()
      ? input.selectedText
      : input && input.value != null
        ? input.value
        : ""
  ).trim();
  return text;
}

// One snapshot -> { PolicyNumber, BlancNumber, CarNumber, ContractBegin,
// ContractEnd, ValidityMonths, VehicleKind, Country, ClientName, ClientAddress,
// StartDate, Duration, Otomobil, CurrencyType } (only the keys that carry a
// value).
export function extractInsuranceRecord(snapshot) {
  const inputs = (snapshot && snapshot.inputs) || [];
  const record = {};

  for (const input of inputs) {
    const name = String((input && input.name) || "").trim();
    const key = EXACT_NAMES[name];
    if (!key) continue;
    // The period select's VALUE is the number of months; its visible text
    // ("1 месеца") is only a label. Every other field is read as the worker
    // sees it (a selected option's text).
    const value =
      name === "border.ValidityMonths"
        ? String(input.value == null ? "" : input.value).trim()
        : inputValue(input);
    if (value) record[key] = value;
  }

  for (const [key, keywords] of NUMBER_TARGETS) {
    if (record[key]) continue;
    let best = "";
    let bestScore = 0;
    for (const input of inputs) {
      if (!input || (input.tag && input.tag !== "input")) continue;
      const text = normalize(
        [input.label, input.name, input.id, input.placeholder].join(" ")
      );
      if (!text) continue;
      let score = 0;
      for (const keyword of keywords) {
        if (text.includes(keyword)) score += 1;
      }
      if (!score) continue;
      const value = inputValue(input);
      if (!value) continue;
      score += 2; // a value already present beats an empty field
      if (score > bestScore) {
        bestScore = score;
        best = value;
      }
    }
    if (best) record[key] = best;
  }

  // The form's own names for the same facts. `Duration`/`Otomobil` are the
  // portal's visible texts ("1 месеца", "Otomobil"); the auto-save maps them
  // onto our option values, and the form keeps its defaults when they do not
  // match.
  if (record.ContractBegin) record.StartDate = record.ContractBegin;
  if (record.ValidityMonths && !record.Duration) {
    const months = Number(String(record.ValidityMonths).replace(",", "."));
    if (Number.isFinite(months) && months > 0) {
      record.Duration = months === 1 ? "1 месец" : months === 3 ? "3 месеца" : "";
      if (!record.Duration) delete record.Duration;
    }
  }
  if (record.VehicleKind && !record.Otomobil) record.Otomobil = record.VehicleKind;

  return record;
}

// Fold the records of one visit into one, oldest first: a later page replaces
// an earlier value for the same key, but a key only the earlier page carried
// (the vehicle type on VehicleStep, the dates on BorderStep) survives.
export function mergeVisitRecords(records) {
  const merged = {};
  for (const record of records || []) {
    if (!record || typeof record !== "object") continue;
    for (const [key, value] of Object.entries(record)) {
      if (value == null || value === "") continue;
      merged[key] = value;
    }
  }
  return merged;
}
