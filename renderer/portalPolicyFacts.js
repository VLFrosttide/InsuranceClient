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
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const parts = text.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/);
  if (!parts) return "";
  const pad = (n) => String(n).padStart(2, "0");
  const day = Number(parts[1]);
  const month = Number(parts[2]);
  if (day < 1 || day > 31 || month < 1 || month > 12) return "";
  return `${parts[3]}-${pad(month)}-${pad(day)}`;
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
  const months = Number(String(source.ValidityMonths || "").replace(",", "."));

  let durationDays = portalDaysBetween(startDate, endDate);
  if (!durationDays && Number.isFinite(months) && months > 0) {
    durationDays = Math.round(months * 30);
  }
  const durationOption = portalDurationOption(durationDays);
  const autoType = portalAutoType(source.VehicleKind || source.Otomobil);
  const currency = portalCurrency(source.CurrencyType);

  const reasons = [];
  if (!startDate) reasons.push("start");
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
