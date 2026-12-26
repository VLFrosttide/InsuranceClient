"use strict";
// The amount a walked-in customer pays at the counter, from what the portal
// issued and the branch's own tariff.
//
// The portal's own premium is what the office pays Bulins; the worker charges
// the branch walk-in tariff (the same grid the Add Insurance form prices from)
// plus the office's non-Turk fee (+5 EUR / +200 TRY). The +2 card fee is added
// only to the displayed amount - it goes to the bank and is never stored, just
// like on the form (see AddInsurance.js `currentDisplayPrice`).
//
// Free of Electron (the record and the tariff tables are passed in), so it is
// tested with plain Node (test/client/bulinsPrice.test.cjs), the same way
// ./bulinsScrape.js is.

export const NON_TURK_FEE = 5;
export const NON_TURK_FEE_TRY = 200;
export const CARD_FEE = 2;

const norm = (value) =>
  String(value == null ? "" : value)
    .toLowerCase()
    .replace(/\u0307/g, "")
    .replace(/\u0131/g, "i")
    .replace(/\s+/g, " ")
    .trim();

function round2(value) {
  return Math.round(value * 100) / 100;
}

/** dd.mm.yyyy / dd/mm/yyyy / yyyy-mm-dd -> a UTC day count, or 0. */
function dayNumber(value) {
  const text = String(value == null ? "" : value).trim();
  if (!text) return 0;
  const iso = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const parts = iso ? [text, iso[3], iso[2], iso[1]] : text.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/);
  if (!parts) return 0;
  const day = Number(parts[1]);
  const month = Number(parts[2]);
  if (day < 1 || day > 31 || month < 1 || month > 12) return 0;
  const time = Date.UTC(Number(parts[3]), month - 1, day);
  return new Date(time).getUTCDate() === day ? time / 86400000 : 0;
}

/** The form's duration option's day count, with the same tolerance as the form. */
export function durationDaysFromRecord(record) {
  const source = record && typeof record === "object" ? record : {};
  const start = dayNumber(source.ContractBegin || source.StartDate);
  const end = dayNumber(source.ContractEnd);
  if (((source.ContractBegin || source.StartDate) && !start) || (source.ContractEnd && !end)) return 0;
  if (start && end) {
    const days = Math.round(end - start);
    if (days > 0) {
      if (Math.abs(days - 15) <= 1) return 15;
      if (Math.abs(days - 30) <= 2) return 30;
      if (Math.abs(days - 90) <= 3) return 90;
    }
  }
  // The period control: "1", "3", "0.5", "1 AY", "15 GÜN", "1 месеца"...
  const period = norm(source.ValidityMonths || source.Duration);
  if (!period) return 0;
  if (/(ден|дни|дена|\bday\b|\bdays\b|\bgün\b|\bgun\b)/.test(period) && /(^|\D)15(\D|$)/.test(period)) {
    return 15;
  }
  if (/(месец|месеца|месеци|month|months|\bay\b)/.test(period)) {
    if (/(^|\D)3(\D|$)/.test(period)) return 90;
    if (/(^|\D)1(\D|$)/.test(period)) return 30;
  }
  const months = Number(period.replace(",", "."));
  if (Number.isFinite(months) && months > 0) {
    if (Math.abs(months - 0.5) < 1e-9 || months === 15) return 15;
    if (months === 1) return 30;
    if (months === 3) return 90;
  }
  return 0;
}

/** The tariff table key ("Auto" / "Motor" / "Bus" / "Trailer") or "". */
export function pricingVehicleKey(value) {
  const text = norm(value);
  if (!text) return "";
  if (text.includes("motosiklet") || text.includes("motorsiklet") || text.includes("motor") || text.includes("мотор")) {
    return "Motor";
  }
  if (
    text.includes("minibus") ||
    text.includes("minibüs") ||
    text.includes("midibus") ||
    text.includes("микробус") ||
    text.includes("автобус") ||
    text.includes("бус") ||
    text === "bus"
  ) {
    return "Bus";
  }
  if (
    text.includes("romork") ||
    text.includes("römork") ||
    text.includes("remork") ||
    text.includes("ремарке") ||
    text.includes("trailer") ||
    text.includes("treyler")
  ) {
    return "Trailer";
  }
  if (
    text.includes("otomobil") ||
    text.includes("automobile") ||
    text.includes("автомобил") ||
    text.includes("binek") ||
    text === "auto" ||
    text === "car"
  ) {
    return "Auto";
  }
  return "";
}

/** EUR unless the portal's currency really is Turkish lira. */
export function currencyFromRecord(record) {
  const source = record && typeof record === "object" ? record : {};
  const text = norm(source.CurrencyType);
  if (text.includes("try") || text.includes("lira") || text === "tl") return "TRY";
  return "EUR";
}

/**
 * The amount to show on the completion banner:
 *   { known, amount, currency, cardFee }
 *
 * `known` is false whenever a fact or a tariff is missing - the caller shows
 * "—" instead of a guessed price.
 */
export function chargeForRecord({ record, pricing, tryPricing, nonTurk } = {}) {
  const currency = currencyFromRecord(record);
  const days = durationDaysFromRecord(record);
  const vehicle = pricingVehicleKey(
    (record && (record.VehicleKind || record.Otomobil)) || ""
  );
  const table =
    currency === "TRY"
      ? tryPricing && typeof tryPricing === "object"
        ? tryPricing
        : pricing
      : pricing && typeof pricing === "object"
        ? pricing
        : tryPricing;

  const row = table && table[vehicle];
  const raw = row && days ? row[days] : undefined;
  const numeric = raw === null || raw === undefined || raw === "" ? NaN : Number(raw);
  if (!vehicle || !days || !Number.isFinite(numeric)) {
    return { known: false, amount: null, currency, cardFee: CARD_FEE };
  }

  const fee = nonTurk === true
    ? currency === "TRY"
      ? NON_TURK_FEE_TRY
      : NON_TURK_FEE
    : 0;
  return {
    known: true,
    amount: round2(numeric + fee),
    currency,
    cardFee: CARD_FEE,
  };
}
