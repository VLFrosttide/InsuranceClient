"use strict";

// The client/vehicle facts a broker request carries in its body.
//
// The BrokerClient writes them as labelled lines at the top of the body, under
// a fixed marker, because the request table has no columns (and no need) for
// them:
//
//   [Broker info]
//   Client name: Иван Иванов
//   Address: София, ул. „Витоша“ 12
//   Chassis number: WVWZZZ1JZ3W386752
//   Car brand: BMW
//   Color: ЧЕРЕН
//   Country: Турция
//   Car model: X1
//   Engine number: ABC123
//   Vehicle type by volume: Леки автомобили от 1601 см3 до 1800 см3
//   Engine capacity: 1798
//   Coupe: Седан
//   Vehicle kind: Лек автомобил до 120 Kw
//   Seats: 5
//   Doors: 4
//   Alarm: Да
//   Mode: express
//
//   <the broker's own message, optional>
//
// The labels are FIXED ENGLISH KEYS, never translated, so they can be matched
// whatever language the broker's client is set to. Standard requests carry only
// the Mode line. This file only parses them: the dashboard and the add-insurance
// side panel decide how to show them.
//
// Keep in step with BrokerClient/renderer/requestFields.js (the writer), and
// see test/client/requestInfo.test.cjs.

const REQUEST_INFO_MARKER = "[Broker info]";
const REQUEST_INFO_KEYS = [
  ["clientName", "Client name"],
  ["address", "Address"],
  ["chassisNumber", "Chassis number"],
  ["carBrand", "Car brand"],
  ["color", "Color"],
  // Appended, never inserted: a body written by an older broker client has no
  // Country/Car model lines, and this parser still reads the five above.
  ["country", "Country"],
  ["carModel", "Car model"],
  // The vehicle facts the Bulins form asks for. Keep this list identical to
  // BrokerClient/renderer/requestFields.js: the writer and this parser are two
  // halves of one format.
  ["engineNumber", "Engine number"],
  ["carBrandOther", "Other car brand"],
  ["carModelOther", "Other car model"],
  ["vehicleTypeVolume", "Vehicle type by volume"],
  ["engineCapacity", "Engine capacity"],
  ["coupe", "Coupe"],
  ["vehicleKind", "Vehicle kind"],
  ["seats", "Seats"],
  ["doors", "Doors"],
  ["alarm", "Alarm"],
  // Last on purpose: an older office client stops at the first label it does
  // not know, and must still read every fact above it.
  ["mode", "Mode"],
];

function requestInfoLabelMap() {
  const map = new Map();
  for (const [key, label] of REQUEST_INFO_KEYS) {
    map.set(label.toLowerCase(), key);
  }
  return map;
}

/**
 * The facts a request body carries, keyed by the field names the BrokerClient
 * uses. Missing values are empty strings; a body without a block (an older
 * request, or just a message) yields all empty.
 *
 * @param {string} body
 * @returns {{clientName: string, address: string, chassisNumber: string,
 *   carBrand: string, color: string, country: string, carModel: string}}
 */
function parseBrokerInfo(body) {
  const info = {};
  for (const [key] of REQUEST_INFO_KEYS) info[key] = "";

  const text = String(body === undefined || body === null ? "" : body).replace(
    /\r\n?/g,
    "\n"
  );
  if (!text.trim()) return info;

  const lines = text.split("\n");
  const marker = REQUEST_INFO_MARKER.toLowerCase();
  let start = lines.findIndex((line) => line.trim().toLowerCase() === marker);
  start = start >= 0 ? start + 1 : 0;

  const labels = requestInfoLabelMap();
  for (let i = start; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) break;
    const match = /^([A-Za-z][A-Za-z ]*):\s*(.*)$/.exec(line);
    if (!match) break;
    const key = labels.get(match[1].trim().toLowerCase());
    if (!key) break;
    info[key] = match[2].trim();
  }
  return info;
}

/** Whether anything at all was provided. */
function hasBrokerInfo(info) {
  return REQUEST_INFO_KEYS.some(([key]) => info && info[key]);
}

/** The body without the block: the broker's own words only. */
function requestMessageText(body) {
  const text = String(body === undefined || body === null ? "" : body).replace(
    /\r\n?/g,
    "\n"
  );
  const lines = text.split("\n");
  const marker = REQUEST_INFO_MARKER.toLowerCase();
  const start = lines.findIndex((line) => line.trim().toLowerCase() === marker);
  if (start < 0) return text.trim();

  let end = start + 1;
  while (end < lines.length && lines[end].trim()) end++;

  return [
    lines.slice(0, start).join("\n").trim(),
    lines.slice(end).join("\n").trim(),
  ]
    .filter(Boolean)
    .join("\n\n");
}

// ---------------------------------------------------------------------------
// Card pre-payment of a request (Requests/BrokerCheckout.js on the server)
// ---------------------------------------------------------------------------

/**
 * The payment summary a request carries, or null when none was started.
 * The statuses are the ones the server stamps on broker_requests.
 */
function requestPaymentInfo(request) {
  const payment = request && request.payment;
  if (!payment || typeof payment !== "object") return null;
  return {
    status: String(payment.status || "").trim().toLowerCase(),
    amount: Number.isFinite(Number(payment.amount)) ? Number(payment.amount) : null,
    currency: String(payment.currency || "EUR").trim().toUpperCase() || "EUR",
    paidAt: payment.paidAt || null,
  };
}

/** The translation key of a request payment's state, or "" when none. */
function requestPaymentLabelKey(payment) {
  const status = String((payment && payment.status) || "").toLowerCase();
  if (status === "paid") return "requests.payment.paid";
  if (status === "open") return "requests.payment.open";
  if (status === "failed") return "requests.payment.failed";
  if (status === "expired") return "requests.payment.expired";
  if (status === "cancelled") return "requests.payment.cancelled";
  return "";
}
