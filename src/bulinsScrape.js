"use strict";
// Mapping of a scraped Bulins page onto our insurance fields.
//
// The portal names its controls in a way that is stable across languages
// (`contract.ContractBegin`, `border.ValidityMonths`, `vehicle.dkn`, ...), while
// its visible labels are Bulgarian/Turkish and often look alike ("Регистрационен
// номер (ДКН)" against "Начална дата на валидност на ДКН"). Matching keywords
// against labels therefore grabbed the WRONG controls (a date landed in the car
// number, another date in the duration). The names below are authoritative for
// the facts that decide the price and the dates. The one exception is the
// period: it has appeared under more than one name and with its option's text
// ("1 AY", "15 GÜN") as the value, so it is also matched by its "Период:"
// label and parsed from that text. The loose keyword table is kept only for the
// policy / blank numbers on pages that put them in text inputs, and the two PDFs
// are the final source for every number anyway.
//
// Free of Electron (the caller passes a snapshot object), so it is tested with
// plain Node (see test/client/bulinsScrape.test.cjs), the same way
// ./bulinsFields.js and ./desktopPdfWatch.js are.

// The form's own rules for the two numbers, shared with the PDF reader so every
// hand-off judges a value the same way (8 characters for a policy, 6 digits for
// a blank).
import { policyNumberLooksRight, blankNumberLooksRight } from "./pdfFields.js";
import { visitPolicyPdf } from "./desktopPdfWatch.js";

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
  // The blank series ("Серия:") printed next to the policy number. The visit
  // record carries it so the controller can remember the last one the office
  // used (see ./bulinsSeries.js).
  "border.Series": "BlancSeries",
  // The blanc box right after "Серия:": printed "Единен номер на полица:",
  // named border.GFNumber (captured 17.11.2026). The label's "полица" alone
  // would otherwise read it as the policy number - its 6-digit shape rejects
  // that, and the blanc was then never read at all.
  "border.GFNumber": "BlancNumber",
};

// The two numbers on the portal's own pages. A policy number is also read out of
// the policy PDF (the printed "BG/02/FI…", with the download's file name as the
// fallback - see pdfFields.js) and the blank number out of the sticker PDF, so
// these are first guesses that the PDFs then confirm or correct. The portal's
// report/list pages never feed them (see isPortalReportUrl below).
//
// The labels can name BOTH numbers at once (one cell saying "Полица / Бланка
// №", the same hint over both inputs), and the matched text is only a set of
// keywords - so the value's own shape decides which number it is (a policy
// number is 8 digits, a blank 6, see pdfFields.js) and a control is never used
// for both. Without that, one input's value became both numbers, which is how a
// saved walk-in ended up with the same number in both fields.
const NUMBER_TARGETS = [
  ["PolicyNumber", ["полица", "policy", "poliçe", "police"]],
  ["BlancNumber", ["blanc", "бланка", "formul", "единен номер на полица", "gfnumber"]],
];

// Does this value belong to that number's field? Only the two numbers are
// shape-checked; a key that is not a number is always accepted.
function numberValueFits(key, value) {
  if (key === "PolicyNumber") return policyNumberLooksRight(value);
  if (key === "BlancNumber") return blankNumberLooksRight(value);
  return true;
}

// A VIN: 17 characters, letters and digits (no I, O or Q), sometimes printed
// with spaces or dashes. Such a value is never one of our numbers - not the
// policy number, not the blank, not the plate.
export function vinLooksRight(value) {
  const text = String(value == null ? "" : value)
    .toUpperCase()
    .replace(/[\s-]/g, "");
  return /^[A-HJ-NPR-Z0-9]{17}$/.test(text);
}


// The period control's visible label. The portal has shown it under more than
// one control name, and its value is sometimes the chosen option's TEXT
// ("1 AY", "15 GÜN") instead of the number of months, so the exact name is
// backed by a label match and a text parser below.
const PERIOD_WORDS = [
  "период",
  "süre",
  "sure",
  "duration",
  "period",
  "срок",
  // The control's name/id has historically carried the word "Validity"
  // (border.ValidityMonths). A date named DKNValidityStart is never taken:
  // durationFromPeriod() cannot read a date as a duration.
  "validity",
  "months",
  "month",
];
const PERIOD_DAY_WORDS = /(ден|дни|дена|\bday\b|\bdays\b|\bgün\b|\bgun\b)/;
const PERIOD_MONTH_WORDS = /(месец|месеца|месеци|month|months|\bay\b)/;

/**
 * The form's duration option ("15 дена" / "1 месец" / "3 месеца") for a period
 * control's value or visible text. Anything else is "" - never a guessed
 * duration.
 */
export function durationFromPeriod(value) {
  const text = normalize(value).replace(/\u0307/g, "");
  if (!text) return "";
  if (PERIOD_DAY_WORDS.test(text) && /(^|\D)15(\D|$)/.test(text)) {
    return "15 дена";
  }
  if (PERIOD_MONTH_WORDS.test(text)) {
    if (/(^|\D)3(\D|$)/.test(text)) return "3 месеца";
    if (/(^|\D)1(\D|$)/.test(text)) return "1 месец";
  }
  // A control whose value is just the number: 1 / 3 are months, 0.5 (half a
  // month) and 15 are the 15-day option some pages use.
  const months = Number(text.replace(",", "."));
  if (Number.isFinite(months) && months > 0) {
    if (Math.abs(months - 0.5) < 1e-9 || months === 15) return "15 дена";
    if (months === 1) return "1 месец";
    if (months === 3) return "3 месеца";
  }
  return "";
}


// Which of the two PDFs is the policy (same rule pdfFields.js reads the policy
// number with). Re-exported here so the flow code has one import for the scrape
// and the download classification.
export function isPolicyPdfName(filename) {
  return visitPolicyPdf(filename);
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

// The portal's own reports and lists ("Регистър на полиците" /
// "/ims/Reports/Insurances/index.isc") are SEARCH forms, not the policy that is
// being issued. Their filter boxes ("Номер на полица:", "Номер на автомобил:",
// "Начална дата:") hold whatever was searched last - or the number the portal
// is about to hand out - and never this policy's number. They were being read
// into the visit record like the policy's own pages, and the number sitting in
// the "Номер на полица:" box then REPLACED the number printed on the issued
// policy: a policy that starts in 2027 is registered in the 27 series while that
// box carries a 26-series number, so every advance sale was saved in our
// database with a number Bulins' own daily report does not have.
//
// The same pages are skipped by the injected script (no fill, no remembered
// edit) - see ./bulinsFields.js.
export function isPortalReportUrl(url) {
  return /\/ims\/reports\//i.test(String(url || ""));
}

// One snapshot -> { PolicyNumber, BlancNumber, CarNumber, ContractBegin,
// ContractEnd, ValidityMonths, VehicleKind, Country, ClientName, ClientAddress,
// StartDate, Duration, Otomobil, CurrencyType } (only the keys that carry a
// value).
export function extractInsuranceRecord(snapshot) {
  if (snapshot && isPortalReportUrl(snapshot.url)) return {};
  const inputs = (snapshot && snapshot.inputs) || [];
  const record = {};

  for (const input of inputs) {
    const name = String((input && input.name) || "").trim();
    const key = EXACT_NAMES[name];
    if (!key) continue;
    // A radio/checkbox is only read when it is ticked.
    if (
      (input.type === "radio" || input.type === "checkbox") &&
      input.state !== "checked"
    ) {
      continue;
    }
    // The period select's VALUE may be the number of months or the chosen
    // option's text ("1 AY"). Every other field is read as the worker sees it
    // (a selected option's text).
    const isPeriod = name === "border.ValidityMonths";
    const value = isPeriod
      ? String(input.value == null ? "" : input.value).trim() || inputValue(input)
      : inputValue(input);
    if (value) {
      record[key] = value;
      if (isPeriod) {
        const duration =
          durationFromPeriod(input.selectedText) || durationFromPeriod(value);
        if (duration) record.Duration = duration;
      }
    }
  }

  // The period is not always on border.ValidityMonths. Match the visible
  // "Период:" label (and its Turkish/English equivalents), preferring a select
  // whose text/value really is a duration. A date label never carries these
  // words, so it cannot be taken for the period.
  if (!record.Duration) {
    let best = null;
    let bestScore = 0;
    for (const input of inputs) {
      if (!input || (input.tag && input.tag !== "select" && input.tag !== "input")) {
        continue;
      }
      // A radio/checkbox period is only the one actually ticked.
      if (
        (input.type === "radio" || input.type === "checkbox") &&
        input.state !== "checked"
      ) {
        continue;
      }
      const text = normalize(
        [input.label, input.near, input.name, input.id, input.placeholder].join(
          " "
        )
      );
      if (!text) continue;
      if (!PERIOD_WORDS.some((word) => text.includes(word))) continue;
      const duration =
        durationFromPeriod(input.selectedText) || durationFromPeriod(input.value);
      if (!duration) continue;
      let score = 2;
      if (input.tag === "select") score += 2;
      if (text.includes("период")) score += 3;
      if (score > bestScore) {
        bestScore = score;
        best = input;
      }
    }
    if (best) {
      const value =
        String(best.value == null ? "" : best.value).trim() || inputValue(best);
      if (value) record.ValidityMonths = value;
      record.Duration =
        durationFromPeriod(best.selectedText) || durationFromPeriod(best.value);
    }
  }

  // Last resort: the label sits in one table cell and the value in the next
  // ("Период:" | "1 AY"), with no <label> linking them. A row is only accepted
  // when its text really names a unit, so a header row of bare numbers cannot
  // become a duration; dates and prices never parse as one anyway.
  if (!record.Duration && snapshot && Array.isArray(snapshot.tables)) {
    for (const rows of snapshot.tables) {
      for (const cells of rows || []) {
        if (!Array.isArray(cells) || cells.length < 2) continue;
        const text = normalize(cells.join(" "));
        const labelled = PERIOD_WORDS.some((word) => text.includes(word));
        const hasUnit =
          /(ден|дни|дена|месец|месеца|месеци|\bday\b|\bdays\b|month|months|\bgün\b|\bgun\b|\bay\b)/.test(
            text
          );
        if (!labelled || !hasUnit) continue;
        const duration = cells
          .map((cell) => durationFromPeriod(cell))
          .find((value) => value);
        if (duration) {
          record.Duration = duration;
          break;
        }
      }
      if (record.Duration) break;
    }
  }

  // One control may feed only one of the two numbers, and the value has to have
  // that number's shape: the portal's labels can name both ("Полица / Бланка
  // №"), and without this one input's value became BOTH numbers - a saved
  // walk-in then showed the same number in both fields.
  const usedNumberInputs = new Set();
  for (const [key, keywords] of NUMBER_TARGETS) {
    if (record[key]) continue;
    let best = null;
    let bestScore = 0;
    for (const input of inputs) {
      if (!input || (input.tag && input.tag !== "input")) continue;
      if (usedNumberInputs.has(input)) continue;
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
      // The value has to HAVE that number's shape. The keyword table is only a
      // hint (labels name both numbers at once, a control can be renamed): a
      // value shaped like the other number - or like a VIN - is never taken
      // for this one. Before this, a VIN in a control whose label mentioned
      // "полица"/"бланка" was recorded as the policy / blank number.
      if (!numberValueFits(key, value) || vinLooksRight(value)) continue;
      score += 2; // a value already present beats an empty field
      if (score > bestScore) {
        bestScore = score;
        best = { input, value };
      }
    }
    if (best) {
      record[key] = best.value;
      usedNumberInputs.add(best.input);
    }
  }

  // The form's own names for the same facts. `Duration`/`Otomobil` are the
  // portal's visible texts ("1 месеца", "Otomobil"); the auto-save maps them
  // onto our option values, and the form keeps its defaults when they do not
  // match.
  if (record.ContractBegin) record.StartDate = record.ContractBegin;
  if (record.ValidityMonths && !record.Duration) {
    const duration = durationFromPeriod(record.ValidityMonths);
    if (duration) record.Duration = duration;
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

/**
 * The portal's control name -> our field, case-insensitively. The names are
 * stable across the portal's pages but have shown different capitalisation, so
 * `vehicle.DKN` must reach the plate just like `vehicle.dkn`.
 */
export function recordKeyForControlName(name) {
  const raw = String(name || "").trim();
  if (!raw) return "";
  if (EXACT_NAMES[raw]) return EXACT_NAMES[raw];
  const lower = raw.toLowerCase();
  for (const [controlName, key] of Object.entries(EXACT_NAMES)) {
    if (controlName.toLowerCase() === lower) return key;
  }
  return "";
}

function rememberedValue(entry) {
  if (!entry) return "";
  const type = String(entry.type || "").toLowerCase();
  const tag = String(entry.tag || "").toLowerCase();
  if (type === "checkbox" || type === "radio") {
    if (entry.checked !== true) return "";
    return String(entry.selectedText || entry.value || "").trim();
  }
  if (tag === "select") {
    // The period control's VALUE can be the number of months ("1") while its
    // visible text is the option label ("1 AY"); every other select is read as
    // the worker sees it.
    if (entry.target === "ValidityMonths" || entry.key === "n:border.ValidityMonths") {
      return String(entry.value || entry.selectedText || "").trim();
    }
    return String(entry.selectedText || entry.value || "").trim();
  }
  return String(entry.value || "").trim();
}

/**
 * The values the worker typed straight into the portal are newer than a page
 * snapshot taken before they typed. This folds them into the visit record, so
 * a plate entered on VehicleStep is not lost when the worker finishes on the
 * saved page.
 *
 * `entries` is BulinsController.rememberedList(): [{ name, id, tag, type,
 * value, selectedText, target, cleared, checked }]. A cleared field is removed
 * from the record instead of leaving the load-time value behind.
 */
export function mergeRememberedInputs(record, entries) {
  const merged = record && typeof record === "object" ? record : {};
  let directStartDate = false;
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (!entry || typeof entry !== "object") continue;
    const key = recordKeyForControlName(entry.name) || String(entry.target || "");
    if (!key) continue;
    if (entry.cleared === true) {
      // A cleared control only removes the field its own NAME identifies, or
      // one whose label names a single number. A shared "Полица / Бланка №"
      // label (a guessed target) must not wipe a good policy number because
      // the worker emptied the blank box.
      const byName = recordKeyForControlName(entry.name);
      const labelText = String(entry.label || "").toLowerCase();
      const namesBothNumbers =
        /полица|policy|poliçe|police/.test(labelText) &&
        /blanc|бланка|formul/.test(labelText);
      if (
        !byName &&
        namesBothNumbers &&
        (key === "PolicyNumber" || key === "BlancNumber")
      ) {
        continue;
      }
      delete merged[key];
      if (key === "StartDate") directStartDate = true;
      continue;
    }
    const value = rememberedValue(entry);
    if (!value) continue;
    // A control without a stable name is remembered by the target GUESSED from
    // its label, and a label can name both numbers ("Полица / Бланка №"). A
    // value that does not fit that number's shape - a 6-digit blanc in the
    // policy box, a 17-character VIN - must not rewrite it: the worker's blanc
    // edit would otherwise become the policy number.
    if (numberValueFits(key, value) === false) continue;
    merged[key] = value;
    if (key === "StartDate") directStartDate = true;
    if (key === "ValidityMonths") {
      const duration =
        durationFromPeriod(entry.selectedText) || durationFromPeriod(value);
      if (duration) merged.Duration = duration;
    }
  }

  // The same aliases the page scrape applies, so a date/vehicle type typed into
  // the portal reaches the form's own field names.
  if (merged.ContractBegin && !directStartDate) {
    merged.StartDate = merged.ContractBegin;
  }
  if (merged.ValidityMonths && !merged.Duration) {
    const duration = durationFromPeriod(merged.ValidityMonths);
    if (duration) merged.Duration = duration;
  }
  if (merged.VehicleKind && !merged.Otomobil) {
    merged.Otomobil = merged.VehicleKind;
  }
  return merged;
}
