"use strict";

// The policy facts Bulins issued, in OUR form's own values.
//
// The portal's record carries the contract's first and last day
// (contract.ContractBegin / contract.ContractEnd), the period in months
// (border.ValidityMonths) and the vehicle type (vehicle.vehiclehp.id, "Вид
// МПС"). Our form prices a policy from a duration (15 / 30 / 90 days) and a
// vehicle type (Automobile / Motor / Bus / Trailer), so the two have to be
// mapped EXACTLY - a guessed duration or type would silently misprice the
// policy. `ok` is false whenever a fact does not map, and the caller then shows
// the pre-filled form instead of saving.
//
// A classic renderer script (like requestInfo.js): the pages load it with a
// <script> tag and the Node tests run the same file in a vm.

function issuedNumbersConflict(record, pdf) {
  if (pdf?.conflict) return true;
  const clean = (value) => String(value || "").replace(/[\s.-]/g, "").toUpperCase();
  return [["CarNumber", "carNumber"], ["PolicyNumber", "policyNumber"], ["BlancNumber", "blancNumber"]]
    .some(([key, name]) => record?.[key] && pdf?.[name] && clean(record[key]) !== clean(pdf[name]));
}

function portalNormalize(text) {
  return String(text == null ? "" : text)
    .toLowerCase()
    .replace(/\u0307/g, "")
    .replace(/ı/g, "i")
    .replace(/\s+/g, " ")
    .trim();
}

// dd.mm.yyyy (the portal), dd/mm/yyyy, yyyy-mm-dd -> yyyy-mm-dd. Anything else
// is "", never a guessed date.
function portalDate(value) {
  const text = String(value == null ? "" : value).trim();
  if (!text) return "";
  const iso = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const parts = iso ? [text, iso[3], iso[2], iso[1]] : text.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/);
  if (!parts) return "";
  const pad = (n) => String(n).padStart(2, "0");
  const day = Number(parts[1]);
  const month = Number(parts[2]);
  if (day < 1 || day > 31 || month < 1 || month > 12) return "";
  const result = `${parts[3]}-${pad(month)}-${pad(day)}`;
  const date = new Date(`${result}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === result ? result : "";
}

function portalDaysBetween(startDate, endDate) {
  if (!startDate || !endDate) return 0;
  const start = Date.parse(`${startDate}T00:00:00Z`);
  const end = Date.parse(`${endDate}T00:00:00Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return 0;
  const days = Math.round((end - start) / 86400000);
  return days > 0 ? days : 0;
}

// The form's three duration options, with a small tolerance for how the portal
// counts a month (28-31 days).
function portalDurationOption(days) {
  if (!Number.isFinite(days) || days <= 0) return "";
  if (Math.abs(days - 15) <= 1) return "15 дена";
  if (Math.abs(days - 30) <= 2) return "1 месец";
  if (Math.abs(days - 90) <= 3) return "3 месеца";
  return "";
}

// A duration already in OUR form's words (the scrape records it from the
// period field, whatever language the portal used).
function portalDurationDays(option) {
  const text = portalNormalize(option);
  if (!text) return 0;
  if (text === portalNormalize("15 дена") || text === portalNormalize("15 дни")) {
    return 15;
  }
  if (text === portalNormalize("1 месец")) return 30;
  if (text === portalNormalize("3 месеца")) return 90;
  return 0;
}

// The period field's value when it is not a plain number: "1 AY"/"1 месец"/
// "15 GÜN" and the like. Anything else is 0 - never a guessed duration.
function portalPeriodDays(value) {
  const text = portalNormalize(value);
  if (!text) return 0;
  if (
    /(ден|дни|дена|\bday\b|\bdays\b|\bgün\b|\bgun\b)/.test(text) &&
    /(^|\D)15(\D|$)/.test(text)
  ) {
    return 15;
  }
  if (/(месец|месеца|месеци|month|months|\bay\b)/.test(text)) {
    if (/(^|\D)3(\D|$)/.test(text)) return 90;
    if (/(^|\D)1(\D|$)/.test(text)) return 30;
  }
  const months = Number(text.replace(",", "."));
  if (Number.isFinite(months) && months > 0) {
    if (Math.abs(months - 0.5) < 1e-9 || months === 15) return 15;
    if (months === 1) return 30;
    if (months === 3) return 90;
  }
  return 0;
}

// The portal's vehicle type -> the form's. Only unambiguous names are mapped:
// a Kamyon/Kamyonet is not one of our four tariff groups, so it falls back to
// the form (with the plate and every other value already filled in).
function portalAutoType(value) {
  const text = portalNormalize(value);
  if (!text) return "";
  if (text.includes("motosiklet") || text.includes("motorsiklet") ||
      text.includes("motor") || text.includes("мотор")) {
    return "Motor";
  }
  if (text.includes("minibus") || text.includes("minibüs") ||
      text.includes("midibus") || text.includes("микробус") ||
      text.includes("автобус") || text.includes("бус") ||
      text === "bus") {
    return "Bus";
  }
  if (text.includes("romork") || text.includes("römork") ||
      text.includes("remork") || text.includes("ремарке") ||
      text.includes("trailer") || text.includes("treyler")) {
    return "Trailer";
  }
  if (text.includes("otomobil") || text.includes("automobile") ||
      text.includes("автомобил") || text.includes("binek") ||
      text === "auto" || text === "car") {
    return "Automobile";
  }
  return "";
}

function portalCurrency(value) {
  const text = portalNormalize(value);
  if (!text) return "EUR";
  if (text.includes("try") || text.includes("lira") || text === "tl") return "TRY";
  return "EUR";
}

// { ok, reasons, startDate, durationDays, durationOption, autoType, currency }
function portalPolicyFacts(record) {
  const source = record && typeof record === "object" ? record : {};
  const startDate = portalDate(source.ContractBegin || source.StartDate);
  const endDate = portalDate(source.ContractEnd);

  // The contract's own dates are the best source; the period control is the
  // fallback when the end day is missing. It may carry our duration option
  // ("3 месеца") or the portal's own text ("3 AY"), so both are understood.
  let durationDays = portalDaysBetween(startDate, endDate);
  if (!durationDays) durationDays = portalDurationDays(source.Duration);
  if (!durationDays) durationDays = portalPeriodDays(source.ValidityMonths);
  const durationOption = portalDurationOption(durationDays);
  const autoType = portalAutoType(source.VehicleKind || source.Otomobil);
  const currency = portalCurrency(source.CurrencyType);

  const reasons = [];
  if (!startDate) reasons.push("start");
  if (source.ContractEnd && !endDate) reasons.push("end");
  if (!durationOption) reasons.push("duration");
  if (!autoType) reasons.push("vehicle");

  return {
    ok: reasons.length === 0,
    reasons,
    startDate,
    durationDays,
    durationOption,
    autoType,
    currency,
  };
}
