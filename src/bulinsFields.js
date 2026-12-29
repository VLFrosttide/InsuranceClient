"use strict";
// What the app types into the Bulins form, and the script that does it.
//
// Besides the values we hold, the script keeps the page usable: the
// declaration and the ГГО Бонус box are ticked, the country defaults to
// Турция and the vehicle form's usual answers (colour, purpose, the
// registration certificate number, vehicle kind, doors, alarm, immobilizer,
// coupe and seats) are typed while their fields are still untouched, the back
// button sits where our own form puts it, and the portal's own page arrows get
// fixed copies so the worker never has to scroll to the bottom of the form to
// move on.
//
// Kept free of Electron (and of any other import) so the keyword tables and the
// injected script can be checked with plain Node (see
// test/client/bulinsFill.test.cjs), the same way ./desktopPdfWatch.js is.

// Where a value we already hold (a scan, or a broker request) may be typed into
// the Bulins form: one keyword list per value. Each keyword is compared with the
// input's label / name / id / placeholder / surrounding cell, lowercased.
// Turkish, Bulgarian and English words are all listed because the portal mixes
// them.
//
// The lists must not steal each other's fields: the plate is "plaka" and the
// first-registration date is "tescil", so a bare "reg" would match both and is
// never used on its own.
export const FILL_TARGETS = [
  ["CarNumber", ["plaka", "plate", "car number", "tescil plaka", "рег. номер", "гос номер", "регистрационен номер"]],
  // The portal's label is "Рама:" - the old list had only the Turkish/English
  // words, so the VIN was never typed into the Bulins form.
  ["Vin", ["şasi", "sasi", "şase", "sase", "vin", "шаси", "рама"]],
  ["EngineNumber", ["motor no", "motor numara", "motor numarası", "номер на двигател"]],
  ["Make", ["marka", "markasi", "markası", "make", "марка"]],
  ["OtherMark", ["друга марка", "other mark", "other brand"]],
  ["Model", ["ticari adi", "ticari adı", "model", "tip", "модел"]],
  ["OtherModel", ["друг модел", "other model"]],
  ["ModelYear", ["model yili", "model yılı", "model year", "year", "година"]],
  ["Colour", ["renk", "colour", "color", "цвят"]],
  ["RegistrationDate", ["tescil tarihi", "ilk tescil", "registration date", "first registration", "дата на регистрация", "дата на първоначална регистрация"]],
  // The registration certificate's number. "Свидетелство" is unique: the plate
  // ("регистрационен номер") and the first-registration date ("дата на
  // регистрация") never carry it.
  ["RegistrationNumber", ["номер на свидетелство", "свидетелство за регистрация", "registration certificate"]],
  // The policy's purpose ("Лични нужди"), the first page's own select.
  ["Purpose", ["предназначение", "purpose"]],
  ["VehicleClass", ["araç sınıfı", "arac sinifi", "sınıf", "sinif", "vehicle class"]],
  ["Fuel", ["yakit", "yakıt", "fuel", "гориво"]],
  ["EngineCapacity", ["motor hacmi", "hacim", "engine capacity", "cm3", "обем на двигателя"]],
  // The engine power in kW printed on the registration certificate ("Мощност
  // KW"): read as (P.2) MOTOR GÜCÜ and typed into the portal's own field.
  ["Power", ["мощност", "power kw", "power"]],
  // The vehicle form's own selects, in the order the portal shows them.
  ["VehicleTypeVolume", ["вид мпс по обем", "тонаж", "vehicle type by volume"]],
  ["Coupe", ["купе", "coupe", "body type"]],
  ["VehicleKind", ["вид мпс:", "vehicle kind"]],
  ["Seats", ["брой места", "seats", "koltuk"]],
  ["Doors", ["брой врати", "doors", "kapi", "kapı"]],
  ["Alarm", ["аларма", "alarm"]],
  ["Immobilizer", ["имобилайзер", "immobilizer", "immobiliser"]],
  ["OwnerName", ["ad soyad", "adi soyadi", "adı soyadı", "isim", "sahibi", "owner", "име", "собственик"]],
  ["OwnerAddress", ["adres", "address", "адрес"]],
  ["PolicyNumber", ["poliçe", "police", "policy", "полица"]],
  // The portal's own blanc box is named border.GFNumber and printed "Единен
  // номер на полица:" right after "Серия:". Without that phrase its label's
  // "полица" matched only the policy number, so the blanc never reached it.
  ["BlancNumber", ["blanc", "formul", "бланка", "единен номер на полица", "gfnumber"]],
  // The blank series next to the policy number. It is typed from the last one
  // the office used (see PAYLOAD.defaults.series), never from a scan.
  ["BlancSeries", ["серия", "series", "seri"]],
  ["StartDate", ["başlangıç", "baslangic", "start", "valid from", "начало"]],
  ["Duration", ["süre", "sure", "duration", "period", "срок", "период", "validity", "months", "month"]],
  ["Otomobil", ["araç cinsi", "arac cinsi", "otomobil", "vehicle type", "вид"]],
  ["CurrencyType", ["döviz", "doviz", "currency", "валута"]],
  // The country select on the first page. Its options are in Bulgarian (the
  // broker client sends the Bulgarian name, e.g. "Турция"), so the visible text
  // and the value are both matched by the overlay as usual.
  ["Country", ["ülke", "ulke", "country", "държава", "страна"]],
];

// The panel's own words. The renderer passes the worker's language; these are
// the fallback for a page that opened without it.
const DEFAULT_LABELS = {
  cancelScan: "Отказ",
  scanFill: "Попълни",
  scanClear: "Изчисти",
  showScan: "Покажи талона",
  scanned: "От скана",
  translated: "Превод",
  office: "Служебна стойност",
  employee: "Въведено от служител",
  check: "Проверете стойността",
  conflict: "Противоречиви преводи. Изберете ръчно",
  title: "От скана / From the scan",
  requestTitle: "От заявката / From the request",
  infoTitle: "Инфо / Info",
  fillAgain: "Попълни пак / Fill again",
  clear: "Изчисти / Clear filled",
  hide: "Скрий инфо / Hide info",
  show: "Покажи инфо / Show info",
  prev: "Предишна страница / Previous page",
  next: "Следваща страница / Next page",
  saved: "✓ Полицата е записана / Policy saved",
  complete: "Маркирай като завършена / Mark as completed",
  completeHint: "Изтеглени PDF: {n}/2",
  completeReady: "Двата PDF са изтеглени / Both PDFs are downloaded",
  completeWaiting: "Изтегли двата PDF първо / Download the two PDFs first",
  nonTurk: "Не-турчин (+5 €) / Non-Turk (+5 €)",
  payment: "Начин на плащане / Payment method",
  cash: "В брой / Cash",
  card: "С карта / Card",
  charge: "За плащане / To charge",
  chargeUnavailable: "—",
  cardFee: "вкл. +2 € такса карта / includes +2 € card fee",
  // The visit's error box (see renderErrors in the script below).
  errorTitle: "Грешка в Bulins / Bulins error",
  errorCopy: "Копирай / Copy",
  errorCopied: "Копирано / Copied",
  errorDetails: "Подробности / Details",
  errorHide: "Скрий / Hide",
  errorDismiss: "Скрий грешката / Dismiss",
  errorNumberPolicy:
    "Полица номер „{value}“ не изглежда като номер на полица (8 цифри) - не е попълнен в портала. / The policy number \"{value}\" does not look like a policy number (8 digits) - it was not typed into the portal.",
  errorNumberBlanc:
    "Бланка номер „{value}“ не изглежда като номер на бланка (6 цифри) - не е попълнен в портала. / The blank number \"{value}\" does not look like a blank number (6 digits) - it was not typed into the portal.",
  errorVin:
    "Стойността „{value}“ изглежда като VIN и не е попълнена в друго поле. / The value \"{value}\" looks like a VIN and was not typed into another field.",
  // The autonomous (kiosk) wizard's own words. The customer at the touch
  // screen may speak Bulgarian, Turkish or English, so the labels carry all
  // three languages.
  autoBrand: "Самообслужване / Self-service",
  autoStepClient: "Данни на клиента / Client details",
  autoStepVehicle: "Превозно средство / Vehicle",
  autoStepPolicy: "Полица / Policy",
  autoStepGeneric: "Гранична застраховка / Border insurance",
  autoNext: "Напред / Next",
  autoPrev: "Назад / Back",
  autoIssue: "Напред / Next step",
  autoSaving: "Изпращане… / Saving…",
  autoPreparing: "Подготовка… / Preparing…",
  autoSavedTitle: "Полицата е записана / Policy saved",
  autoSavedHint: "Печатане на документите… / Printing your documents…",
  autoSavedDone: "Готово / Done",
  autoSavedWaiting: "Изтегляне на PDF: {n}/2 / Downloading PDFs: {n}/2",
  autoDone: "Готово / Done",
  autoSpace: "Интервал / Space",
  autoClear: "Изчисти / Clear",
  autoPickTitle: "Изберете / Choose",
  autoKeyboardHint: "Докоснете поле, за да пишете / Tap a field to type",
  autoUnavailable: "Моля, обърнете се към служител / Please ask an employee",
  autoEmptyPage: "Няма полета за попълване на тази страница / No fields to fill on this page",
};

// The portal's own "the policy was successfully saved" page. It offers the two
// PDFs (the policy itself and the payment slip); our explicit "Mark as
// completed" button belongs there, and the app starts watching for those two
// downloads as soon as it is seen.
export const BULINS_SAVED_URL_PATTERN = /\/ims\/tpl\/BorderStatusStep-Save\.isc/i;

export function isPortalSavedUrl(url) {
  return BULINS_SAVED_URL_PATTERN.test(String(url || ""));
}

// The country a border policy is written for, used only while the portal's
// country field is still empty. A value from a scan, a request or the worker
// always wins (see the injected script below).
export const DEFAULT_COUNTRY = "Турция";

// The vehicle form's own defaults. The portal opens Купе on "- няма -" and
// leaves seats empty; the office writes almost every border policy for a sedan
// with five seats, so those are typed in only while the fields are still
// untouched. Any value from a scan, a request or the worker wins.
export const DEFAULT_COUPE = "Седан";
export const DEFAULT_SEATS = "5";
export const SEAT_CHOICES = [4, 5, 6, 7, 8, 9, 10];

// The rest of the vehicle form's usual answers, so the worker does not have to
// clear past the portal's empty/neutral choice for every policy. Same rule as
// above: only an untouched field is filled, and a scan, a request, the worker
// or this visit's remembered edits always win (see applyValueDefault below).
// "Лек автомобил до 120 Kw" is the portal's own option text; the plural form
// the office sometimes writes is kept as an alias.
export const DEFAULT_COLOUR = "Бял";
export const DEFAULT_PURPOSE = "Лични нужди";
export const DEFAULT_REGISTRATION_NUMBER = "0000000";
export const DEFAULT_VEHICLE_KIND = "Лек автомобил до 120 Kw";
export const DEFAULT_VEHICLE_KIND_ALIASES = [
  DEFAULT_VEHICLE_KIND,
  "Леки автомобили до 120 Kw",
];
export const DEFAULT_DOORS = "5";
export const DEFAULT_ALARM = "Да";
export const DEFAULT_IMMOBILIZER = "Да";

function suggestionList(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  const seen = new Set();
  for (const item of value) {
    const text = String(item == null ? "" : item)
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 200);
    if (text.length < 2) continue;
    const key = text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(text);
    if (out.length >= 200) break;
  }
  return out;
}

// Everything the injected script needs, as plain JSON. Exported so the payload
// shape can be checked without Electron.
export function overlayPayload(
  context = {},
  {
    fill = false,
    ready = true,
    issued = false,
    downloads = null,
    remembered = [],
    suggestions = null,
    autoLogin = null,
    autoLoginFailed = false,
    charge = null,
    payment = "Cash",
    series = "",
    errors = [],
  } = {}
) {
  const source = context && typeof context === "object" ? context : {};
  const saved = suggestions && typeof suggestions === "object" ? suggestions : {};
  const amount =
    charge && charge.amount !== null && charge.amount !== undefined
      ? Number(charge.amount)
      : NaN;
  const cardFee = charge && Number(charge.cardFee);
  const chargePayload = {
    known: Boolean(charge && charge.known === true && Number.isFinite(amount)),
    amount: Number.isFinite(amount) ? amount : null,
    currency: charge && charge.currency === "TRY" ? "TRY" : "EUR",
    cardFee: Number.isFinite(cardFee) && cardFee >= 0 ? cardFee : 2,
  };
  const login =
    autoLogin && autoLogin.username && autoLogin.password
      ? {
          username: String(autoLogin.username).slice(0, 200),
          password: String(autoLogin.password).slice(0, 500),
        }
      : null;
  return {
    // "email" | "walkin" | "request": only a walk-in draws the info panel on
    // the page (an email or broker request shows its rows in its own window,
    // see the flow-info window). A walk-in started with the button opens it
    // folded; a scan shows compact controls instead (see `scan` below).
    mode: typeof source.mode === "string" ? source.mode : "",
    visitId: String(source.visitId || ""),
    // Autonomous (kiosk) mode: the injected script draws its own touch wizard
    // over the portal instead of the worker's bars and arrows (see the
    // "Autonomous (kiosk) mode" section below). Only the kiosk visit sets it.
    autonomous: source.autonomous === true,
    // The kiosk landing page's language and country choice. With both set the
    // wizard starts straight on the customer's form instead of asking again
    // (see autoLoadWizard in the script below).
    autoLang:
      source.autoLang === "tr" || source.autoLang === "en" || source.autoLang === "bg"
        ? source.autoLang
        : "",
    autoCountry: /^[a-z]{2}$/i.test(String(source.autoCountry || ""))
      ? String(source.autoCountry).toUpperCase()
      : "",
    // Scans have field markers and compact controls instead of a data panel.
    scan:
      Boolean(source.scanFile) ||
      source.source === "scan",
    fields: source.fields && typeof source.fields === "object" ? source.fields : {},
    translations: source.translations || {},
    conflicts: source.conflicts || {},
    workerFields: source.workerFields || [],
    scanFields: source.scanFields || source.fields || {},
    // Values the visit's caller says are authoritative, so they may replace a
    // number the portal already prefilled (today: the kiosk's next blanc from
    // the printer stack). A value the worker typed is still never replaced -
    // see the workerOwns check in runFill.
    overwriteFields: (Array.isArray(source.overwriteFields) ? source.overwriteFields : [])
      .filter((key) => typeof key === "string" && key)
      .slice(0, 20),
    // Keys whose value does not look like what the field expects: outlined in
    // orange, still typed in (the worker checks it).
    suspicious: Array.isArray(source.suspicious) ? source.suspicious : [],
    // Scan warnings (image decode failure, QR/OCR plate disagreement) with the
    // renderer's localised text. The portal page shows them until the visit ends.
    warnings: (Array.isArray(source.warnings) ? source.warnings : [])
      .map((entry) => {
        if (typeof entry === "string") return { code: "", text: entry, message: entry };
        const warning = entry && typeof entry === "object" ? entry : {};
        const text = String(warning.text || warning.message || "");
        return {
          code: String(warning.code || ""),
          text,
          message: text,
          ocrPlate: String(warning.ocrPlate || ""),
          qrPlate: String(warning.qrPlate || ""),
        };
      })
      .filter((entry) => entry.text),
    // Rows shown in the panel: [{ label, value, key }].
    hint: !source.scanFile && source.source !== "scan" && Array.isArray(source.hint) ? source.hint : [],
    // What the worker typed straight into the portal on an earlier page of this
    // visit (see BulinsController.rememberInputs). The script types these back
    // into the matching empty controls, so moving between pages (or back from
    // the form) never loses them.
    remembered: Array.isArray(remembered) ? remembered : [],
    targets: FILL_TARGETS,
    fill: Boolean(fill),
    // True once the document has finished loading: the declaration and country
    // defaults are applied then, not while the portal is still building its
    // form (an own start-up handler could reset a checkbox we ticked).
    ready: Boolean(ready),
    // True on the portal's "policy saved" page: the bar offers the explicit
    // "Mark as completed" button, enabled once both PDFs are downloaded.
    issued: Boolean(issued),
    downloads: {
      policy: Boolean(downloads && downloads.policy),
      invoice: Boolean(downloads && downloads.invoice),
    },
    // The office's own non-Turk tick, kept for the whole visit.
    nonTurk: source.nonTurk === true,
    // What the worker collects on the saved page. Walk-ins only (the controller
    // sends null for an email or a broker request). `known: false` means no
    // tariff could be read: the banner shows a dash, never a guessed price.
    charge: chargePayload,
    payment: payment === "Card" ? "Card" : "Cash",
    // Client names/addresses the worker entered before (this PC only). The
    // script offers them in a small dropdown, but never forces a value.
    suggestions: {
      names: suggestionList(saved.names),
      addresses: suggestionList(saved.addresses),
    },
    // A stored login from the 12-hour window, used only on the portal's login
    // page. It is never written into the scrape or the remembered values.
    autoLogin: login,
    autoLoginFailed: Boolean(autoLoginFailed),
    // The values the page should never be left without, applied only where
    // the field is still empty.
    defaults: {
      country: DEFAULT_COUNTRY,
      coupe: DEFAULT_COUPE,
      seats: DEFAULT_SEATS,
      seatChoices: SEAT_CHOICES,
      // The rest of the vehicle form's usual answers (see the constants above).
      colour: DEFAULT_COLOUR,
      purpose: DEFAULT_PURPOSE,
      registrationNumber: DEFAULT_REGISTRATION_NUMBER,
      vehicleKind: DEFAULT_VEHICLE_KIND,
      vehicleKindAliases: DEFAULT_VEHICLE_KIND_ALIASES,
      doors: DEFAULT_DOORS,
      alarm: DEFAULT_ALARM,
      immobilizer: DEFAULT_IMMOBILIZER,
      // The blank series last used at this branch (see ./bulinsSeries.js).
      series: String(series == null ? "" : series).slice(0, 40),
    },
    // An unbalanced/invalid label table must never take the overlay down: only
    // plain strings reach the page.
    labels: {
      ...DEFAULT_LABELS,
      ...(source.labels && typeof source.labels === "object" ? source.labels : {}),
    },
    // Every Bulins error caught during this visit (see
    // BulinsController.noteError). The page draws them so the worker sees what
    // went wrong while the portal covers the app - a toast on the form page is
    // hidden underneath. Dismissed entries stay in the list (`resolved`), so
    // the banner does not come back on the next page load.
    errors: (Array.isArray(errors) ? errors : [])
      .filter((entry) => entry && typeof entry === "object")
      .slice(0, 40)
      .map((entry) => ({
        id: String(entry.id == null ? "" : entry.id).slice(0, 80),
        at: String(entry.at == null ? "" : entry.at).slice(0, 40),
        kind: String(entry.kind == null ? "" : entry.kind).slice(0, 40),
        message: String(entry.message == null ? "" : entry.message).slice(0, 500),
        detail: String(entry.detail == null ? "" : entry.detail).slice(0, 1500),
        resolved: entry.resolved === true,
      })),
  };
}

// ---------------------------------------------------------------------------
// Injected into the Bulins page on every load. Runs in the page's main world:
// draws the top-left "← Insurance" button, the fixed page arrows and - for a
// walk-in only - the top-right controls (no data panel for scanned work).
// An email or a broker request draws no panel: its rows,
// non-Turk tick and "Fill again" / "Clear filled" live in the flow-info window
// beside the app. The script also types the values into the page's own empty
// inputs and applies the declaration / country defaults. Deliberately
// defensive - a page we do not control must never break the flow - and free of
// template literals, because this string is a template literal itself.
// ---------------------------------------------------------------------------
export const OVERLAY_SCRIPT = String.raw`
(() => {
  try {
    var PAYLOAD = __PAYLOAD__;
    // The document itself decides whether this run is the "ready" pass. Every
    // portal page is injected at dom-ready (not ready) and again once it has
    // finished loading; a side pass (a new price, the error list, the saved
    // page) can land in between with ready: true while the document is still
    // being built. That pass used to lift the kiosk's dark preparing veil and
    // draw the half-built form (and the finished pass then rebuilt everything),
    // so the "Preparing..." screen flickered a few times on a slow page. Only a
    // complete document is the ready pass.
    try {
      if (
        PAYLOAD &&
        PAYLOAD.ready === true &&
        document.readyState &&
        document.readyState !== "complete"
      ) {
        PAYLOAD.ready = false;
      }
    } catch (e) {}
    var HOST_ID = "__insurance_overlay__";
    var STYLE_ID = "__insurance_scan_style__";
    var SUSPECT = "insurance-scan-suspect";

    var norm = function (value) {
      // The Turkish dotted i: "CİNSİ".toLowerCase() is "ci\u0307nsi\u0307", which
      // would never match "cinsi", so the combining dot is dropped.
      return String(value == null ? "" : value)
        .toLowerCase()
        .replace(/\u0307/g, "")
        .replace(/\s+/g, " ")
        .trim();
    };

    // A word character (letters of any of the portal's languages, digits). Used
    // to keep a SHORT keyword from matching inside another word: "vin" used to
    // match "vinç", "вид"/"име" matched inside longer words, and a value could
    // land in a field that merely contained the letters.
    var isWordChar = function (ch) {
      return Boolean(ch) && /[0-9A-Za-z\u00C0-\u024F\u0400-\u04FF]/.test(ch);
    };
    var textHasKeyword = function (text, keyword) {
      var hay = String(text == null ? "" : text);
      var word = String(keyword == null ? "" : keyword);
      if (!word) return false;
      if (word.length > 4) return hay.indexOf(word) !== -1;
      var from = 0;
      while (from <= hay.length) {
        var at = hay.indexOf(word, from);
        if (at === -1) return false;
        var before = at > 0 ? hay.charAt(at - 1) : "";
        var after = hay.charAt(at + word.length);
        if (!isWordChar(before) && !isWordChar(after)) return true;
        from = at + 1;
      }
      return false;
    };

    // The two numbers, by shape - the same rule the form keeps (a policy number
    // is 8 digits, a blank 6). A value that does not have the shape never goes
    // into that box, and a VIN never goes into anything but the VIN field.
    var numberShapeFits = function (key, value) {
      var text = String(value == null ? "" : value).replace(/\s+/g, "");
      if (key === "PolicyNumber") return /^[0-9]{8}$/.test(text);
      if (key === "BlancNumber") return /^[0-9]{6}$/.test(text);
      return true;
    };
    var looksLikeVin = function (value) {
      var text = String(value == null ? "" : value)
        .toUpperCase()
        .replace(/[\s-]/g, "");
      return /^[A-HJ-NPR-Z0-9]{17}$/.test(text);
    };

    // The one piece of styling this script adds: an orange OUTLINE on a value
    // that does not look like what the field expects. Never a filled background
    // (the page's own colours are left exactly as they are), and never on a
    // value that looks fine.
    if (!document.getElementById(STYLE_ID)) {
      var style = document.createElement("style");
      style.id = STYLE_ID;
      style.textContent =
        "." + SUSPECT + "{outline:2px solid rgba(210,153,34,.85)!important;" +
        "outline-offset:1px!important;}";
      (document.head || document.documentElement).appendChild(style);
    }

    var host = document.getElementById(HOST_ID);
    var shadow = null;
    if (!host) {
      host = document.createElement("div");
      host.id = HOST_ID;
      shadow = host.attachShadow({ mode: "open" });
      (document.body || document.documentElement).appendChild(host);
    } else {
      shadow = host.shadowRoot;
    }
    if (!shadow) return;

    // A second injection into the same page (dom-ready, then did-finish-load)
    // must reuse what the first one drew and typed.
    var state = shadow.__insuranceState || { filled: {}, touched: [] };
    shadow.__insuranceState = state;

    // The printed text of the control's own cell. A cell holding several
    // controls (a shared table cell or form row) carries the labels of its
    // neighbours too: a long keyword of another field then beat this control's
    // own short label. That is how the VIN box ("Рама:") was filled with the
    // Registration certificate no. ("Номер на свидетелство за регистрация на
    // МПС:") - the certificate number's keyword matched the shared cell first.
    // Such a shared cell contributes nothing; the control's own label, attrs
    // and stable name still identify it.
    var cellTextOf = function (el) {
      var cell = el.closest ? el.closest("td, th, div, li, p") : null;
      if (!cell) return "";
      try {
        if (typeof cell.querySelectorAll === "function") {
          var list = cell.querySelectorAll("input, select, textarea");
          if (list && typeof list.length === "number" && list.length > 1) return "";
        }
      } catch (e) {}
      return String(cell.innerText || cell.textContent || "");
    };

    var labelOf = function (el) {
      var parts = [];
      try {
        if (el.id) {
          var lab = document.querySelector('label[for="' + el.id + '"]');
          if (lab) parts.push(lab.innerText || lab.textContent);
        }
        var wrap = el.closest ? el.closest("label") : null;
        if (wrap) parts.push(wrap.innerText || wrap.textContent);
        parts.push(cellTextOf(el));
      } catch (e) {}
      ["aria-label", "placeholder", "name", "id", "title"].forEach(function (attr) {
        try {
          var value = el.getAttribute(attr);
          if (value) parts.push(value);
        } catch (e) {}
      });
      return norm(parts.join(" "));
    };

    // The portal's own reports and lists are search forms, not the policy being
    // issued: their filter boxes ("Номер на полица:", "Номер на автомобил:",
    // the date range) hold whatever was searched last, so nothing on them is
    // filled from our form or remembered as the worker's answer. The scrape
    // skips the same pages (isPortalReportUrl in ./bulinsScrape.js).
    var reportPage = false;
    try {
      reportPage = /\/ims\/reports\//i.test(String(location.pathname || ""));
    } catch (e) {}

    var fillable = function (el) {
      if (reportPage) return false;
      if (!el || el.disabled || el.readOnly) return false;
      var tag = el.tagName;
      if (tag === "SELECT") return true;
      if (tag !== "INPUT" && tag !== "TEXTAREA") return false;
      var type = String(el.type || "text").toLowerCase();
      return (
        type !== "hidden" && type !== "checkbox" && type !== "radio" &&
        type !== "file" && type !== "submit" && type !== "button" &&
        type !== "reset" && type !== "image"
      );
    };

    var visible = function (el) {
      try {
        if (window.getComputedStyle) {
          var cs = window.getComputedStyle(el);
          if (cs && (cs.display === "none" || cs.visibility === "hidden")) return false;
        }
        var box = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
        if (box && box.width === 0 && box.height === 0) return false;
      } catch (e) {}
      return true;
    };

    // Our own fill tells the page the value changed, but does NOT fake a blur:
    // portal fields often bind validation/AJAX to blur, and running that on a
    // half-filled form was one way to provoke the portal's server-side
    // "Object reference not set" error. The worker's real blur still fires.
    var notify = function (el, options) {
      var events =
        options && options.blur === true
          ? ["input", "change", "blur"]
          : ["input", "change"];
      events.forEach(function (name) {
        try {
          el.dispatchEvent(new Event(name, { bubbles: true }));
        } catch (e) {}
      });
    };

    // The portal's selects open on a "choose..." option that has a REAL value
    // ("0" on the first form's country select, "-" on the vehicle make/model),
    // so the browser reports the field as filled even though nothing was
    // chosen. These words are that "nothing chosen"; the portal decorates some
    // of them with dashes ("--- изберете ---", "- изберете -"), which
    // bareChoiceText strips. "- няма -" is a real choice of "none", not in the
    // list, so it is never treated as empty.
    var EMPTY_VALUES = [
      "",
      "0",
      "seçiniz",
      "seciniz",
      "seçin",
      "secin",
      "select",
      "choose",
      "изберете",
      "избор",
      "-",
    ];

    var bareChoiceText = function (text) {
      return norm(text).replace(/^[-–—\s]+|[-–—\s]+$/g, "");
    };

    var selectedOption = function (el) {
      var options = el.options || [];
      if (!options.length) return null;
      var index = Number(el.selectedIndex);
      if (Number.isFinite(index) && index >= 0 && options[index]) {
        return options[index];
      }
      var value = norm(el.value);
      for (var i = 0; i < options.length; i++) {
        if (norm(options[i].value) === value) return options[i];
      }
      return index === 0 && options[0] ? options[0] : null;
    };

    // Whether nothing has been chosen in a field yet. A select still sitting on
    // its "choose..." option counts as EMPTY, so a value we hold (and the
    // country default) may still be typed into it - the portal's first form
    // opens its country select on value "0" / "--- изберете ---", and skipping
    // it left the country neither typed nor defaulted.
    var fieldIsEmpty = function (el) {
      if (!el) return true;
      if (el.tagName !== "SELECT") return !String(el.value || "").trim();
      var option = selectedOption(el);
      if (!option) return true;
      return (
        EMPTY_VALUES.indexOf(norm(option.value)) !== -1 &&
        EMPTY_VALUES.indexOf(bareChoiceText(option.text)) !== -1
      );
    };

    // Our form's three duration values against the portal's own option texts.
    // The portal's period list is Turkish on some pages ("1 AY", "15 GÜN"),
    // Bulgarian on others and numeric on older ones, so the value has to match
    // one of those forms - the label alone only finds the field.
    var DURATION_ALIASES = {
      "15 дена": ["15 gün", "15 gun", "15 days", "15 дни", "15", "0.5"],
      "1 месец": ["1 ay", "1 month", "1 месяца", "1 месеца", "1"],
      "3 месеца": ["3 ay", "3 months", "3 месяца", "3 месеца", "3"],
    };
    // The words the period control answers to. A duration is only typed into a
    // select, or into a field whose own text BEGINS with one of these - never
    // into a date that merely sits in a cell mentioning the period.
    var PERIOD_WORDS = [
      "период", "süre", "sure", "duration", "period", "срок",
      "validity", "months", "month"
    ];
    var looksLikePeriodField = function (item) {
      if (item.el.tagName === "SELECT") return true;
      for (var i = 0; i < PERIOD_WORDS.length; i++) {
        if (item.text.indexOf(PERIOD_WORDS[i]) === 0) return true;
      }
      return false;
    };
    var valueCandidates = function (value, key) {
      var out = [String(value)];
      if (key !== "Duration") return out;
      var aliases = DURATION_ALIASES[norm(value)] || [];
      for (var i = 0; i < aliases.length; i++) out.push(aliases[i]);
      return out;
    };

    // Type one value. A <select> is only touched when one of its options really
    // matches; an input whose maxlength is shorter than the value is left alone
    // (a cut VIN is worse than an empty one).
    var setValue = function (el, value, key) {
      var max = Number(el.maxLength);
      // Seats may be a one-character field on the portal, but the office also
      // writes 10 seats; that value is still typed, and the field's own
      // maxLength is raised by applyVehicleDefaults.
      if (Number.isFinite(max) && max > 0 && value.length > max && key !== "Seats") {
        return false;
      }
      if (el.tagName === "SELECT") {
        var options = el.options || [];
        var candidates = valueCandidates(value, key);
        // Exact first, over the WHOLE list: "ЧЕРЕН" must pick "ЧЕРЕН", not
        // "ЧЕРЕН - ПЕРЛА" just because that option comes first. Only when no
        // exact value/text exists is a partial match used - also for a value
        // that came from a translation ("Сив" into a list offering only
        // "Сив металик").
        var partial = null;
        for (var c = 0; c < candidates.length; c++) {
          var want = norm(candidates[c]);
          if (!want) continue;
          for (var i = 0; i < options.length; i++) {
            var option = options[i];
            var text = norm(option.text);
            if (norm(option.value) === want || text === want) {
              el.value = option.value;
              notify(el);
              return true;
            }
            if (partial === null && want.length > 2 && text.indexOf(want) !== -1) {
              partial = option;
            }
          }
        }
        if (partial) {
          el.value = partial.value;
          notify(el);
          return true;
        }
        return false;
      }
      el.value = value;
      notify(el);
      return true;
    };

    // ------------------------------------------------------------------
    // What the worker typed straight into the portal.
    //
    // The form's values are typed in on every page already, but a value the
    // worker edits HERE has no other home: moving to the next page (or back to
    // the form and into the portal again) would show the field empty. These
    // helpers report the worker's own edits (trusted events only - never our
    // own fill) to the app, which keeps them for the visit and sends them back
    // in this payload. They are typed back into matching EMPTY controls, so a
    // value the portal drew itself is never overwritten.
    // ------------------------------------------------------------------
    var namedTarget = function (el) {
      var name = norm(el.name || el.id).replace(/_/g, ".");
      return ({
        "vehicle.dkn": "CarNumber", "vehicle.registrationnumber": "RegistrationNumber",
        // The chassis number ("Рама:"). Pinned by name like the plate and the
        // certificate number: its printed label is short ("Рама:") and must
        // never be resolved through a neighbour's text.
        "vehicle.rama": "Vin",
        "vehicle.vehiclehp.id": "VehicleKind", "vehicle.coupe.id": "Coupe",
        "vehicle.seats": "Seats", "border.clientfullname": "OwnerName",
        "border.clientaddress": "OwnerAddress", "border.country.id": "Country",
        // "Единен номер на полица:" right after "Серия:" - the blanc box.
        "border.gfnumber": "BlancNumber"
      })[name] || "";
    };

    // The starting hour and minute controls sit right beside the start date on
    // the policy page ("Başlangıç Saati" / "Başlangıç Dakikası", or named
    // contract.ContractBeginHour / ...Minute). They carry the same start words
    // the StartDate target and the date field are matched by, so they have to
    // be told apart from the date itself: the date value is never typed into
    // them and a worker's edit there is not a start date. The kiosk wizard asks
    // the hour under its own label ("Starting time (hours)") and drops the
    // minutes altogether (AUTO_SKIP_KEYS).
    var startTimePart = function (text) {
      var hay = norm(text)
        .replace(/\u0307/g, "")
        .replace(/\u0131/g, "i")
        .replace(/\u015f/g, "s")
        .replace(/\u011f/g, "g")
        .replace(/\u00e7/g, "c");
      if (!hay) return "";
      if (!/baslang|start|begin|contract|\u043d\u0430\u0447\u0430\u043b/.test(hay)) return "";
      // Only the starting date's own pieces are split out here: an end date's
      // hour is not the starting hour.
      if (/end|bitis|\u043a\u0440\u0430\u0439\u043d|\u0431\u0438\u0442\u0438\u0441/.test(hay)) return "";
      if (/dakika|minute|\u043c\u0438\u043d\u0443\u0442/.test(hay)) return "startMinute";
      if (/saat|hour|\u0447\u0430\u0441/.test(hay)) return "startHour";
      return "";
    };

    // The control's own name (property and attribute): the portal names its
    // inputs (contract.ContractBeginHour) and the name is what tells the start
    // date's hour / minute apart from the date when the label reads the same.
    var controlNameOf = function (el) {
      try {
        return String(el.name || "") + " " + String(el.getAttribute("name") || "");
      } catch (e) {
        return "";
      }
    };

    var rememberTarget = function (el) {
      var known = namedTarget(el);
      if (known) return known;
      var text = labelOf(el);
      // The start date's hour / minute are not the start date (see
      // startTimePart): no target, so a date never lands in them. The control's
      // own name is read too: the portal names them ...BeginHour / ...BeginMinute
      // and the printed label is often just the date's.
      if (startTimePart(text + " " + controlNameOf(el))) return "";
      var bestKey = "";
      var bestLen = 0;
      var matched = {};
      (PAYLOAD.targets || []).forEach(function (entry) {
        var key = entry[0];
        (entry[1] || []).forEach(function (keyword) {
          var word = norm(keyword);
          if (!word || !textHasKeyword(text, word)) return;
          matched[key] = true;
          if (word.length > bestLen) {
            bestLen = word.length;
            bestKey = key;
          }
        });
      });
      // A label that names BOTH numbers ("Полица / Бланка №", the portal's
      // shared hint) does not say which box this is: no guess at all. Guessing
      // one of them is how a worker's edit was filed under the wrong number.
      if (matched.PolicyNumber && matched.BlancNumber) {
        // The real blanc box is printed "Единен номер на полица:": it says
        // "полица", but "Единен номер" (and its GFNumber name) identifies
        // this one box. A truly shared hint ("Полица / Бланка №") still
        // yields no guess.
        if (textHasKeyword(text, "единен номер на полица") || textHasKeyword(text, "gfnumber")) {
          return "BlancNumber";
        }
        return "";
      }
      return bestKey;
    };

    // A stable identity for one control. The portal names its inputs
    // (border.ClientAddress, vehicle.dkn), so the name is the identity;
    // id and label are the fallbacks for controls without one.
    var rememberKey = function (el) {
      var tag = String(el.tagName || "").toUpperCase();
      var type = String(el.type || "").toLowerCase();
      var name = String(el.name || "").trim();
      var id = String(el.id || "").trim();
      if (name && (type === "radio" || type === "checkbox")) {
        return "n:" + name + "=v:" + String(el.value || "");
      }
      if (name) return "n:" + name;
      if (id) return "i:" + id;
      return "l:" + labelOf(el).slice(0, 160) + "|" + tag + "|" + type;
    };

    // The portal's login fields are never remembered, suggested or scraped as
    // client data. A password must not live in the visit's value map either.
    var isLoginField = function (el) {
      if (!el) return false;
      var type = String(el.type || "").toLowerCase();
      if (type === "password") return true;
      var name = String(el.name || "") + " " + String(el.id || "");
      if (/username|user[_ -]?name|password|passwd|rememberme|remember[_ -]?me/i.test(name)) {
        return true;
      }
      var text = labelOf(el);
      return /потребител|парола|password|şifre|sifre|remember me|запомни ме/i.test(text);
    };

    var rememberable = function (el) {
      // A report/list page is a search form: what the worker types there is a
      // filter, never an answer about this policy (see reportPage above).
      if (reportPage) return false;
      if (!el || el.disabled || el.readOnly) return false;
      var tag = String(el.tagName || "").toUpperCase();
      if (tag !== "INPUT" && tag !== "SELECT" && tag !== "TEXTAREA") return false;
      var type = String(el.type || "").toLowerCase();
      if (
        type === "hidden" || type === "file" || type === "submit" ||
        type === "button" || type === "reset" || type === "image"
      ) {
        return false;
      }
      if (!visible(el)) return false;
      // Our own controls are not portal answers.
      if (el.id === "__insurance_nonturk__") return false;
      if (el.getAttribute && el.getAttribute("data-insurance-declared") === "1") {
        return false;
      }
      if (isLoginField(el)) return false;
      return true;
    };

    // One control as the app stores it: identity, what it holds now, and which
    // of our form fields it is (so the form's value can win on a resume).
    var rememberedEntry = function (el) {
      if (!rememberable(el)) return null;
      var tag = String(el.tagName || "").toUpperCase();
      var type = String(el.type || "").toLowerCase();
      var selectedText = "";
      if (tag === "SELECT") {
        var option = selectedOption(el);
        if (option) selectedText = String(option.text || option.value || "");
      }
      var checkboxLike = type === "checkbox" || type === "radio";
      return {
        key: rememberKey(el),
        name: String(el.name || ""),
        id: String(el.id || ""),
        tag: tag.toLowerCase(),
        type: type,
        label: labelOf(el).slice(0, 200),
        value: String(el.value == null ? "" : el.value),
        selectedText: selectedText,
        cleared: tag === "SELECT" && fieldIsEmpty(el),
        checked: checkboxLike ? el.checked === true : false,
        target: rememberTarget(el),
        group: type === "radio" && el.name ? "n:" + String(el.name) : "",
      };
    };

    var markSuspect = function (el, key) {
      if ((PAYLOAD.suspicious || []).indexOf(key) === -1) return;
      try {
        el.classList.add(SUSPECT);
      } catch (e) {}
    };

    // Draw in the overlay, not in the portal's table. A marker has no tab
    // stop and never takes space from a field or its dropdown arrow.
    var markers = shadow.__scanMarkers || new Map();
    shadow.__scanMarkers = markers;
    var workerOwns = function (el) {
      return el.getAttribute("data-insurance-worker-edited") === "1" ||
        el.getAttribute("data-insurance-worker-cleared") === "1" ||
        el.getAttribute("data-insurance-remembered") === "1";
    };
    var positionMarkers = function () {
      markers.forEach(function (icon, el) {
        if (el.isConnected === false) {
          icon.remove();
          markers.delete(el);
          return;
        }
        var box = el.getBoundingClientRect();
        var x = box.left + box.width + 3;
        var y = box.top + (box.height - 14) / 2;
        var fits = visible(el) && !(x + 14 > window.innerWidth) && y >= 0 && y < window.innerHeight;
        if (fits && document.elementsFromPoint) {
          for (var i = 1; i < 14; i += 6) {
            if ([1, 7, 13].some(function (dy) { return document.elementsFromPoint(x + i, y + dy).some(function (other) {
              return /^(INPUT|SELECT|TEXTAREA|BUTTON|A|LABEL)$/.test(other.tagName);
            }); })) { fits = false; break; }
          }
        }
        icon.style.display = fits ? "block" : "none";
        icon.style.left = x + "px";
        icon.style.top = y + "px";
        if (el.style) el.style.boxShadow = fits ? icon.originalShadow : "0 0 0 1px " + icon.style.color;
        if (!fits && !icon.originalTitle) el.setAttribute("title", icon.title);
        else if (fits && !icon.originalTitle) el.removeAttribute("title");
      });
    };
    var markSource = function (el, source, detail) {
      // The kiosk wizard has its own field cards: no badge icons float over it.
      if (!PAYLOAD.scan || PAYLOAD.autonomous === true || !el) return;
      var icon = markers.get(el);
      if (source === "employee") el.classList.remove(SUSPECT);
      if (!source || (source === "employee" && fieldIsEmpty(el))) {
        if (icon) {
          if (el.style) el.style.boxShadow = icon.originalShadow;
          if (!icon.originalTitle) el.removeAttribute("title");
          icon.remove();
          markers.delete(el);
        }
        el.removeAttribute("data-insurance-source");
        return;
      }
      var badges = { scanned: ["✓", "#188145"], translated: ["⇄", "#2464c9"],
        office: ["◇", "#717680"], employee: ["✎", "#565e6a"],
        check: ["⚠", "#c87900"], conflict: ["⚠", "#c87900"] };
      if (!icon) {
        icon = document.createElement("span");
        icon.originalShadow = el.style && el.style.boxShadow || "";
        icon.originalTitle = el.getAttribute("title");
        icon.style.cssText = "position:fixed;z-index:2147483645;font:700 13px/14px system-ui;width:14px;text-align:center;cursor:help;pointer-events:auto";
        shadow.appendChild(icon);
        markers.set(el, icon);
      }
      el.setAttribute("data-insurance-source", source);
      icon.textContent = badges[source][0];
      icon.style.color = badges[source][1];
      icon.title = PAYLOAD.labels[source] + (detail ? ": " + detail : "");
      icon.setAttribute("aria-label", icon.title);
      if (source === "conflict") el.classList.add(SUSPECT);
      if (window.requestAnimationFrame) {
        if (!state.markerFrame) state.markerFrame = window.requestAnimationFrame(function () {
          state.markerFrame = null;
          positionMarkers();
        });
      } else positionMarkers();
    };
    if (PAYLOAD.scan && !shadow.__markerSync && window.addEventListener) {
      shadow.__markerSync = positionMarkers;
      window.addEventListener("scroll", positionMarkers, true);
      window.addEventListener("resize", positionMarkers);
    }

    // Click a control the way the worker would: the portal often binds its
    // work to the click, not to a plain checked/value assignment.
    var clickEl = function (el) {
      if (!el) return;
      try {
        if (typeof el.click === "function") {
          el.click();
          return;
        }
      } catch (e) {}
      try {
        el.dispatchEvent(
          new MouseEvent("click", { bubbles: true, cancelable: true, view: window })
        );
      } catch (e) {}
    };

    // Does this control hold the same field the remembered entry names?
    var rememberedMatches = function (el, entry) {
      var name = String(el.name || "");
      var id = String(el.id || "");
      if (entry.name && name === entry.name) {
        if (entry.type === "radio" || entry.type === "checkbox") {
          return !entry.value || String(el.value || "") === entry.value;
        }
        return true;
      }
      if (entry.id && id === entry.id) return true;
      if (!entry.name && !entry.id && entry.label) {
        return labelOf(el).slice(0, 200) === entry.label;
      }
      return false;
    };

    // Type the remembered values into the matching controls that are still
    // empty. A control the worker cleared stays empty (its tombstone keeps the
    // form's own fill out of it, see runFill).
    var applyRemembered = function () {
      var list = PAYLOAD.remembered || [];
      if (state.edits) {
        list = list.filter(function (edit) { return !state.edits[edit.key]; }).concat(Object.values(state.edits));
      }
      if (!list.length) return 0;
      var nodes = document.querySelectorAll("input, select, textarea");
      var applied = 0;
      for (var r = 0; r < list.length; r += 1) {
        var entry = list[r];
        if (!entry) continue;
        for (var i = 0; i < nodes.length; i += 1) {
          var el = nodes[i];
          if (!rememberable(el) || el.getAttribute("data-insurance-worker-edited") === "1") continue;
          if (
            el.getAttribute &&
            el.getAttribute("data-insurance-remembered") === "1"
          ) {
            continue;
          }
          if (!rememberedMatches(el, entry)) continue;
          var type = String(el.type || "").toLowerCase();
          var written = false;
          if (type === "checkbox" || type === "radio") {
            if (entry.checked === true) {
              if (!el.checked) clickEl(el);
              if (!el.checked) {
                try {
                  el.checked = true;
                  notify(el);
                } catch (e) {}
              }
              written = el.checked === true;
            } else if (el.checked) {
              clickEl(el);
              if (el.checked) {
                try {
                  el.checked = false;
                  notify(el);
                } catch (e) {}
              }
              written = el.checked !== true;
            } else {
              written = true;
            }
          } else if (entry.cleared === true) {
            try {
              el.setAttribute("data-insurance-worker-cleared", "1");
            } catch (e) {}
            if (!fieldIsEmpty(el)) {
              if (el.tagName === "SELECT") {
                try {
                  el.selectedIndex = 0;
                } catch (e) {}
              } else {
                el.value = "";
              }
              notify(el);
            }
            written = true;
          } else if (PAYLOAD.scan && String(el.value) === String(entry.value)) {
            written = true;
          } else if (fieldIsEmpty(el) || (PAYLOAD.scan && el.getAttribute("data-insurance-source") === "office")) {
            written = setValue(
              el,
              String(entry.value == null ? "" : entry.value),
              entry.target
            );
            if (!written && el.tagName === "SELECT" && entry.selectedText) {
              written = setValue(el, String(entry.selectedText), entry.target);
            }
          }
          // Only a control that really took its remembered value is marked:
          // one the page has not drawn completely yet is retried by syncAll.
          if (written) {
            if (type !== "radio" && type !== "checkbox") markSource(el, "employee");
            try {
              el.setAttribute("data-insurance-remembered", "1");
            } catch (e) {}
            applied += 1;
          }
          break;
        }
      }
      return applied;
    };

    // Report the worker's edits to the app, batched (a keystroke is followed
    // by more keystrokes). Only trusted events count: our own fill dispatches
    // untrusted ones, so a value we typed is never mistaken for the worker's.
    var rememberQueue = shadow.__pendingEdits || {};
    shadow.__pendingEdits = rememberQueue;
    var rememberTimer = null;
    var flushRemembered = function () {
      if (rememberTimer) {
        clearTimeout(rememberTimer);
        rememberTimer = null;
      }
      var list = [];
      for (var key in rememberQueue) {
        if (Object.prototype.hasOwnProperty.call(rememberQueue, key)) {
          list.push(rememberQueue[key]);
          delete rememberQueue[key];
        }
      }
      if (!list.length) return;
      if (
        window.bulinsBridge &&
        typeof window.bulinsBridge.remember === "function"
      ) {
        try {
          window.bulinsBridge.remember(list, PAYLOAD.visitId);
        } catch (e) {}
      }
    };
    var queueRemember = function (el, changed) {
      var entry = rememberedEntry(el);
      if (!entry) return;
      // The main process scrapes the page once after a completed edit (a
      // change, not every keystroke), so a value the portal filled in itself
      // after the edit is captured too.
      entry.changed = changed === true;
      if (PAYLOAD.scan && fillable(el)) {
        entry.cleared = fieldIsEmpty(el);
        state.edits = state.edits || {};
        state.edits[entry.key] = entry;
      }
      rememberQueue[entry.key] = entry;
      if (rememberTimer) clearTimeout(rememberTimer);
      rememberTimer = setTimeout(flushRemembered, 120);
    };
    var onWorkerEdit = function (event) {
      if (!event || event.isTrusted !== true) return;
      var el = event.target;
      if (!el) return;
      // A trusted edit of a login field means its auto-filled/remembered state
      // is no longer valid; it must be captured as the worker's own login if
      // the form is submitted.
      if (isLoginField(el)) {
        try {
          el.setAttribute("data-insurance-worker-edited", "1");
          el.removeAttribute("data-insurance-autologin");
        } catch (e) {}
        // A retyped pair after a failed submit may be sent again.
        state.credentialsSent = false;
        return;
      }
      if (rememberable(el) && fillable(el)) markSource(el, "employee");
      try {
        el.setAttribute("data-insurance-worker-edited", "1");
      } catch (e) {}
      queueRemember(el, event.type === "change");
      if (event.type === "change") {
        reportSuggestionValue(el);
        // The vehicle type can enable Купе/места after a change; give the page
        // a moment to draw them, then run the defaults again.
        setTimeout(function () {
          if (shadow.__insuranceSync) shadow.__insuranceSync();
        }, 250);
      }
    };
    if (document.addEventListener && !shadow.__workerListener) {
      shadow.__workerListener = true;
      document.addEventListener("input", onWorkerEdit, true);
      document.addEventListener("change", onWorkerEdit, true);
    }

    // ------------------------------------------------------------------
    // Client name / address suggestions and the seats/vehicle dropdowns.
    //
    // The app's own lookup filters use a visible autocomplete instead of a
    // native <datalist> (which is easy to miss). The portal gets the same small
    // dropdown, drawn in the overlay's shadow root so its CSS cannot leak into
    // the portal. It never opens by itself: the seats list waits for a click on
    // its field, the name/address history for the first typed character. It
    // never replaces free text unless the worker clicks an option.
    // ------------------------------------------------------------------
    var suggestionKindOf = function (el) {
      if (!el || isLoginField(el)) return "";
      var target = rememberTarget(el);
      var name = String(el.name || "");
      if (target === "OwnerName" || /clientfullname/i.test(name)) return "names";
      if (target === "OwnerAddress" || /clientaddress/i.test(name)) return "addresses";
      return "";
    };

    var reportSuggestionValue = function (el) {
      var kind = suggestionKindOf(el);
      if (!kind) return;
      var value = String(el.value || "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 200);
      if (value.length < 2) return;
      if (
        window.bulinsBridge &&
        typeof window.bulinsBridge.suggest === "function"
      ) {
        try {
          window.bulinsBridge.suggest({ kind: kind, value: value });
        } catch (e) {}
      }
    };

    // A value chosen from our dropdown is the worker's own input, even though
    // the event we dispatch is not trusted. Keep it for the next page and in
    // the name/address history.
    var reportWorkerPick = function (el) {
      markSource(el, "employee");
      try {
        el.setAttribute("data-insurance-worker-edited", "1");
      } catch (e) {}
      queueRemember(el, true);
      flushRemembered();
      reportSuggestionValue(el);
    };

    var flushSuggestions = function () {
      var nodes = document.querySelectorAll("input, textarea");
      for (var i = 0; i < nodes.length; i += 1) {
        var el = nodes[i];
        if (!el || isLoginField(el)) continue;
        if (
          el.getAttribute &&
          el.getAttribute("data-insurance-worker-edited") === "1"
        ) {
          reportSuggestionValue(el);
        }
      }
    };

    var pickerSeq = 0;
    var pickerClosers = shadow.__insurancePickers || [];
    shadow.__insurancePickers = pickerClosers;

    // One small dropdown per field. getItems(query) returns [{ value }].
    // "options.openOnFocus" (default true) lets a click/focus offer the whole
    // list (the seats field). The name/address suggestions pass false, so their
    // history only appears once the worker starts typing.
    var attachPicker = function (input, getItems, onPick, options) {
      if (!input || String(input.tagName || "").toUpperCase() !== "INPUT") {
        return null;
      }
      if (typeof getItems !== "function") return null;
      var settings = options && typeof options === "object" ? options : {};
      if (input.__insurancePicker) {
        // A later sync supplies a fresh list but must never open the menu: only
        // the worker's own focus/click/typing may do that.
        input.__insurancePicker.update(getItems, onPick, settings);
        return input.__insurancePicker;
      }

      var itemsSource = getItems;
      var pickHandler = typeof onPick === "function" ? onPick : null;
      var openOnFocus = settings.openOnFocus !== false;
      var lastFiltered = true;

      var menu = document.createElement("div");
      menu.id = "__insurance_picker_" + (++pickerSeq) + "__";
      menu.style.cssText =
        "position:fixed;z-index:2147483647;display:none;max-height:220px;" +
        "overflow:auto;background:#1e222a;border:1px solid #3a4250;" +
        "border-radius:6px;box-shadow:0 6px 22px rgba(0,0,0,.45);" +
        "font:13px system-ui,-apple-system,Segoe UI,sans-serif;color:#e8ecf3;" +
        "padding:3px 0;";
      shadow.appendChild(menu);

      var items = [];
      var active = -1;
      var close = function () {
        // The window's scroll / resize listeners call this for every picker on
        // every event: a menu that is already closed has nothing to hide, and
        // every style write while the page is being scrolled costs a style
        // recalculation.
        if (!menu.__insuranceOpen) return;
        menu.style.display = "none";
        menu.__insuranceOpen = false;
      };
      var highlight = function (index) {
        if (!items.length) return;
        active = (index + items.length) % items.length;
        for (var i = 0; i < menu.children.length; i += 1) {
          var child = menu.children[i];
          if (child && child.style) {
            child.style.background = i === active ? "#2d3441" : "transparent";
          }
        }
      };
      var pick = function (index) {
        var item = items[index];
        if (!item) return;
        input.value = String(item.value);
        notify(input);
        if (pickHandler) pickHandler(item, index);
        close();
      };
      var position = function () {
        var rect = input.getBoundingClientRect
          ? input.getBoundingClientRect()
          : null;
        if (!rect) return;
        var viewportWidth =
          window.innerWidth ||
          (document.documentElement && document.documentElement.clientWidth) ||
          1024;
        var viewportHeight = window.innerHeight || 800;
        var width = Math.max(160, Math.min(Math.round(rect.width || 0), 440));
        var left = Math.max(
          4,
          Math.min(Math.round(rect.left || 0), viewportWidth - width - 4)
        );
        var top = Math.round(rect.bottom || 0) + 4;
        var maxHeight = 220;
        if (top + maxHeight > viewportHeight) {
          top = Math.max(4, Math.round(rect.top || 0) - maxHeight - 4);
        }
        menu.style.left = left + "px";
        menu.style.width = width + "px";
        menu.style.top = top + "px";
      };
      var render = function (filterByValue) {
        // On focus/click the full list is offered (so a field already holding
        // "5" still shows 4-10); typing filters it.
        lastFiltered = filterByValue !== false;
        var query = lastFiltered ? String(input.value || "").trim() : "";
        items = (itemsSource(query) || [])
          .filter(function (item) {
            return item && String(item.value || "") !== "";
          })
          .slice(0, 20);
        if (!items.length) {
          close();
          return;
        }
        while (menu.firstChild) menu.removeChild(menu.firstChild);
        for (var i = 0; i < items.length; i += 1) {
          (function (index) {
            var item = items[index];
            var row = document.createElement("div");
            row.textContent = String(item.value);
            row.style.cssText =
              "padding:6px 10px;cursor:pointer;white-space:nowrap;" +
              "overflow:hidden;text-overflow:ellipsis;";
            row.addEventListener("mousedown", function (event) {
              // Keep the focus in the input; otherwise its blur would close
              // the menu before the click is handled.
              if (event && event.preventDefault) event.preventDefault();
              pick(index);
            });
            row.addEventListener("mouseenter", function () {
              highlight(index);
            });
            menu.appendChild(row);
          })(i);
        }
        active = -1;
        menu.style.display = "block";
        menu.__insuranceOpen = true;
        position();
      };

      // Our own fill (and the portal's own scripts) dispatch input events as
      // well: only the worker's real focus/click/typing may open a dropdown.
      var isWorkerEvent = function (event) {
        return !event || event.isTrusted === true;
      };
      var openFromPointer = function (event) {
        if (!isWorkerEvent(event) || !openOnFocus) return;
        render(false);
      };
      input.addEventListener("focus", openFromPointer);
      input.addEventListener("click", openFromPointer);
      input.addEventListener("input", function (event) {
        if (!isWorkerEvent(event)) return;
        // A suggestion list finishes what the worker is typing: an empty field
        // (or one the worker cleared again) shows nothing.
        if (!openOnFocus && !String(input.value || "").trim()) {
          close();
          return;
        }
        render(true);
      });
      input.addEventListener("blur", function () {
        setTimeout(close, 150);
      });
      input.addEventListener("keydown", function (event) {
        if (!event || menu.style.display === "none") return;
        if (event.key === "ArrowDown") {
          if (event.preventDefault) event.preventDefault();
          highlight(active + 1);
        } else if (event.key === "ArrowUp") {
          if (event.preventDefault) event.preventDefault();
          highlight(active - 1);
        } else if (event.key === "Enter" && active >= 0) {
          if (event.preventDefault) event.preventDefault();
          if (event.stopImmediatePropagation) event.stopImmediatePropagation();
          pick(active);
        } else if (event.key === "Escape") {
          if (event.preventDefault) event.preventDefault();
          close();
        }
      });

      input.__insurancePicker = {
        // A re-attach (every sync) hands over the newest list and pick handler.
        // The menu is only redrawn while it is already open, so a background
        // sync can never pop it open by itself.
        update: function (nextItems, nextPick, nextSettings) {
          if (typeof nextItems === "function") itemsSource = nextItems;
          if (typeof nextPick === "function") pickHandler = nextPick;
          if (nextSettings && typeof nextSettings === "object") {
            openOnFocus = nextSettings.openOnFocus !== false;
          }
          if (!menu.__insuranceOpen) return input.__insurancePicker;
          if (!openOnFocus && !String(input.value || "").trim()) {
            close();
            return input.__insurancePicker;
          }
          render(lastFiltered);
          return input.__insurancePicker;
        },
        refresh: function () {
          if (!menu.__insuranceOpen) return;
          if (!openOnFocus && !String(input.value || "").trim()) {
            close();
            return;
          }
          render(lastFiltered);
        },
        close: close,
      };
      pickerClosers.push(close);
      if (window.addEventListener) {
        window.addEventListener("scroll", close, true);
        window.addEventListener("resize", close);
      }
      return input.__insurancePicker;
    };

    var seatPickerItems = function () {
      return function (query) {
        var choices =
          PAYLOAD.defaults && Array.isArray(PAYLOAD.defaults.seatChoices)
            ? PAYLOAD.defaults.seatChoices
            : [4, 5, 6, 7, 8, 9, 10];
        var q = norm(query);
        return choices
          .map(function (value) {
            return String(value);
          })
          .filter(function (value) {
            return !q || value.indexOf(q) !== -1;
          })
          .map(function (value) {
            return { value: value };
          });
      };
    };

    // A word match that ignores "feedback" matching "back", "nextstep" matching
    // "next" and the like. Turkish and Cyrillic letters count as letters.
    var isLetter = function (ch) {
      return /[a-z0-9а-яıçğöşü]/.test(ch);
    };
    var hasWord = function (text, word) {
      var at = text.indexOf(word);
      while (at !== -1) {
        var before = at === 0 ? " " : text.charAt(at - 1);
        var after = text.charAt(at + word.length) || " ";
        if (!isLetter(before) && !isLetter(after)) return true;
        at = text.indexOf(word, at + 1);
      }
      return false;
    };

    // ------------------------------------------------------------------
    // Page navigation: fixed copies of the portal's own arrows. Clicking one
    // clicks the page's control, so its validation and submission still run.
    // ------------------------------------------------------------------
    var NAV_WORDS = {
      prev: ["previous", "prev", "back", "geri", "onceki", "önceki", "назад", "предиш", "обратно"],
      next: ["next", "continue", "forward", "devam", "ileri", "sonraki", "напред", "продължи", "следващ"],
    };
    var NAV_GLYPHS = {
      prev: ["←", "◀", "«", "‹"],
      next: ["→", "▶", "»", "›"],
    };

    var navText = function (el) {
      var visible = [];
      var attrs = [];
      try {
        visible.push(el.innerText || el.textContent || "");
      } catch (e) {}
      ["value", "alt", "title", "name", "id", "aria-label", "src", "href", "onclick"].forEach(function (attr) {
        try {
          var value = el.getAttribute(attr);
          if (value) attrs.push(value);
        } catch (e) {}
      });
      try {
        if (window.getComputedStyle) {
          var cs = window.getComputedStyle(el);
          if (cs && cs.backgroundImage && cs.backgroundImage !== "none") {
            attrs.push(cs.backgroundImage);
          }
        }
      } catch (e) {}
      return { vis: norm(visible.join(" ")), attr: norm(attrs.join(" ")) };
    };

    var navCandidates = function () {
      var out = [];
      var nodes = document.querySelectorAll("a, button, input, img, [role=button]");
      for (var i = 0; i < nodes.length; i++) {
        var el = nodes[i];
        var tag = el.tagName;
        if (tag === "INPUT") {
          var type = String(el.type || "").toLowerCase();
          if (type !== "image" && type !== "submit" && type !== "button") continue;
        } else if (tag !== "A" && tag !== "BUTTON" && tag !== "IMG") {
          continue;
        }
        if (!visible(el)) continue;
        out.push(el);
      }
      return out;
    };

    var findNavTarget = function (dir) {
      var words = NAV_WORDS[dir] || [];
      var glyphs = NAV_GLYPHS[dir] || [];
      var viewport =
        window.innerHeight ||
        (document.documentElement && document.documentElement.clientHeight) ||
        0;
      var candidates = navCandidates();
      var best = null;
      var bestScore = 0;
      for (var i = 0; i < candidates.length; i++) {
        var el = candidates[i];
        var text = navText(el);
        if (!text.vis && !text.attr) continue;
        var score = 0;
        for (var w = 0; w < words.length; w++) {
          // Visible words need boundaries ("feedback" is not "back"), while
          // attribute names are often written as btnNext / btn_ileri and are
          // matched inside the value.
          if (hasWord(text.vis, words[w]) || text.attr.indexOf(words[w]) !== -1) {
            score += 2;
          }
        }
        for (var g = 0; g < glyphs.length; g++) {
          if (text.vis.indexOf(glyphs[g]) !== -1 || text.attr.indexOf(glyphs[g]) !== -1) {
            score += 4;
          }
        }
        if (!score) continue;
        try {
          var box = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
          // The portal's arrows sit under the form, so a control in the lower
          // half wins when two labels look alike.
          if (box && viewport && box.top > viewport / 2) score += 1;
        } catch (e) {}
        if (score > bestScore) {
          bestScore = score;
          best = el;
        }
      }
      if (!best) return null;
      try {
        return best.closest ? best.closest("a") || best : best;
      } catch (e) {
        return best;
      }
    };

    var activateNav = function (dir) {
      if (state.navBusy) return;
      if (portalHasError()) return;
      // Report the last keystroke/value before the page goes: its own input
      // event may still be waiting for the batch timer.
      state.navBusy = true;
      setTimeout(function () {
        state.navBusy = false;
      }, 1200);
      flushRemembered();
      flushSuggestions();
      var target = findNavTarget(dir);
      if (target) clickEl(target);
    };

    // ------------------------------------------------------------------
    // Defaults that keep the page usable: the declaration is ticked and the
    // country is filled with Турция while it is still empty. Each control is
    // marked once handled, so unticking/rewriting it by hand is never undone.
    // ------------------------------------------------------------------
    var nearLabel = function (el) {
      var parts = [];
      try {
        if (el.id) {
          var lab = document.querySelector('label[for="' + el.id + '"]');
          if (lab) parts.push(lab.innerText || lab.textContent);
        }
        var wrap = el.closest ? el.closest("label") : null;
        if (wrap) parts.push(wrap.innerText || wrap.textContent);
        var cell = el.closest ? el.closest("td, li, p") : null;
        if (cell) parts.push(cell.innerText || cell.textContent);
      } catch (e) {}
      ["aria-label", "name", "id", "title"].forEach(function (attr) {
        try {
          var value = el.getAttribute(attr);
          if (value) parts.push(value);
        } catch (e) {}
      });
      return norm(parts.join(" "));
    };

    var DECLARATION_WORDS = [
      "декларирам",
      "декларац",
      "declar",
      "beyan",
      "taahhüt",
      "taahhut",
    ];

    var applyDeclaration = function () {
      var nodes = document.querySelectorAll("input, textarea, select");
      for (var i = 0; i < nodes.length; i++) {
        var el = nodes[i];
        if (String(el.type || "").toLowerCase() !== "checkbox") continue;
        if (el.disabled) continue;
        if (el.getAttribute("data-insurance-declared") === "1") continue;
        var text = nearLabel(el);
        var hit = false;
        for (var w = 0; w < DECLARATION_WORDS.length; w++) {
          if (text.indexOf(DECLARATION_WORDS[w]) !== -1) {
            hit = true;
            break;
          }
        }
        if (!hit) continue;
        if (!el.checked) {
          clickEl(el);
          if (!el.checked) {
            try {
              el.checked = true;
              notify(el);
            } catch (e) {}
          }
        }
        try {
          el.setAttribute("data-insurance-declared", "1");
        } catch (e) {}
        state.declared = true;
      }
    };

    // The office sells the policy with the ГГО Бонус box ticked. Like the
    // declaration, it is marked once handled, so a worker who unticks it is
    // never fought on the next sync. The portal names the box
    // border.IsBorderPromo and captions it "ГГО Бонус": the kiosk does not ask
    // for it at all (AUTO_SKIP_KEYS), it is simply kept ticked here.
    var GGO_BONUS_WORDS = ["гго бонус", "гго", "ggo bonus", "ggo", "isborderpromo"];

    var applyGgoBonus = function () {
      var nodes = document.querySelectorAll("input");
      for (var i = 0; i < nodes.length; i++) {
        var el = nodes[i];
        if (String(el.type || "").toLowerCase() !== "checkbox") continue;
        if (el.disabled) continue;
        if (el.getAttribute("data-insurance-ggo") === "1" || workerOwns(el)) continue;
        var text = nearLabel(el);
        var hit = false;
        for (var w = 0; w < GGO_BONUS_WORDS.length; w++) {
          if (text.indexOf(GGO_BONUS_WORDS[w]) !== -1) {
            hit = true;
            break;
          }
        }
        if (!hit) continue;
        if (!el.checked) {
          clickEl(el);
          if (!el.checked) {
            try {
              el.checked = true;
              notify(el);
            } catch (e) {}
          }
        }
        try {
          el.setAttribute("data-insurance-ggo", "1");
        } catch (e) {}
        state.ggo = true;
      }
    };

    var COUNTRY_WORDS = ["ülke", "ulke", "country", "държава", "страна"];
    var COUNTRY_NAMES = [
      "türkiye",
      "turkiye",
      "turkey",
      "турция",
      "türkiye cumhuriyeti",
      "turkiye cumhuriyeti",
      "republic of turkey",
    ];
    var COUNTRY_CODES = ["tr", "tur"];

    var setCountryDefault = function (el) {
      var fallback =
        PAYLOAD.defaults && PAYLOAD.defaults.country
          ? String(PAYLOAD.defaults.country)
          : "Турция";
      if (el.tagName === "SELECT") {
        var options = el.options || [];
        var passes = [COUNTRY_NAMES, COUNTRY_CODES];
        for (var p = 0; p < passes.length; p++) {
          for (var i = 0; i < options.length; i++) {
            var option = options[i];
            var text = norm(option.text);
            var value = norm(option.value);
            for (var j = 0; j < passes[p].length; j++) {
              if (text === passes[p][j] || value === passes[p][j]) {
                el.value = option.value;
                notify(el);
                return true;
              }
            }
          }
        }
        return false;
      }
      el.value = fallback;
      notify(el);
      return true;
    };

    var applyCountryDefault = function () {
      var nodes = document.querySelectorAll("input, textarea, select");
      for (var i = 0; i < nodes.length; i++) {
        var el = nodes[i];
        if (!fillable(el) || !visible(el)) continue;
        var tag = el.tagName;
        if (tag !== "SELECT" && tag !== "INPUT") continue;
        // nearLabel deliberately skips a generic container, so the country
        // words must come from this field's own label - never from a wrapper
        // that happens to hold the whole form.
        var text = nearLabel(el);
        var hit = false;
        for (var w = 0; w < COUNTRY_WORDS.length; w++) {
          if (text.indexOf(COUNTRY_WORDS[w]) !== -1) {
            hit = true;
            break;
          }
        }
        if (!hit || !fieldIsEmpty(el) || workerOwns(el)) continue;
        if (setCountryDefault(el)) {
          markSource(el, "office");
          try {
            el.setAttribute("data-insurance-country", "1");
          } catch (e) {}
        }
      }
    };

    // The blank series the office used last (per branch, kept by the app). It
    // is typed only into the still-empty Серия field; a value the worker typed
    // always wins, and a field the worker cleared stays empty on this page.
    var applySeriesDefault = function () {
      var series =
        PAYLOAD.defaults && PAYLOAD.defaults.series
          ? String(PAYLOAD.defaults.series)
          : "";
      if (!series) return;
      var el = findByNameOrTarget("border.Series", "BlancSeries");
      if (!el || !fillable(el) || !visible(el)) return;
      if (!fieldIsEmpty(el) || workerOwns(el)) return;
      if (!setValue(el, series, "BlancSeries")) return;
      markSource(el, "office");
      try {
        el.setAttribute("data-insurance-series", "1");
      } catch (e) {}
    };

    // ------------------------------------------------------------------
    // The portal's own error page. "Object reference not set to an instance of
    // an object" is a server-side .NET NullReferenceException; once it is on
    // the page we stop touching fields/navigation and report it to main so its
    // URL and step are written to bulins-errors.log.
    // ------------------------------------------------------------------
    var PAGE_ERROR_PATTERN =
      /object reference not set|not set to an instance of an object|nullreferenceexception|изключение/i;

    var pageErrorText = function () {
      try {
        var text = document.body
          ? String(document.body.innerText || document.body.textContent || "")
          : "";
        var match = PAGE_ERROR_PATTERN.exec(text);
        if (!match) return "";
        return text.slice(Math.max(0, match.index - 80), match.index + 320).trim();
      } catch (e) {
        return "";
      }
    };

    var reportPageError = function (text) {
      if (!text || state.pageErrorReported) return;
      state.pageErrorReported = true;
      if (
        window.bulinsBridge &&
        typeof window.bulinsBridge.pageError === "function"
      ) {
        try {
          window.bulinsBridge.pageError({
            url: (typeof location !== "undefined" && location.href) || "",
            title: document.title || "",
            text: String(text).slice(0, 400),
          });
        } catch (e) {}
      }
    };

    var checkPageError = function () {
      var text = pageErrorText();
      if (!text) return false;
      reportPageError(text);
      return true;
    };

    var portalHasError = function () {
      return Boolean(pageErrorText());
    };

    // Anything else that went wrong on the page (a script error, a value that
    // could not be typed into the portal) is reported to the app through the
    // visit's error list, so it is shown in the error box below and kept in
    // bulins-errors.log. Once per message per page: a broken page must not
    // flood the list.
    var reportedLocalErrors = {};
    var reportBulinsError = function (kind, message, detail) {
      var text = String(message == null ? "" : message);
      if (!text) return;
      var key = String(kind || "") + "|" + text;
      if (reportedLocalErrors[key]) return;
      reportedLocalErrors[key] = true;
      if (window.bulinsBridge && typeof window.bulinsBridge.error === "function") {
        try {
          window.bulinsBridge.error({
            kind: String(kind || "error"),
            message: text.slice(0, 400),
            detail: String(detail == null ? "" : detail).slice(0, 1200),
            url: (typeof location !== "undefined" && location.href) || "",
          });
        } catch (e) {}
      }
    };

    // Report a JS exception/alert too; the .NET message is often shown in a
    // modal or an alert that never reaches the body text.
    if (typeof window.alert === "function" && !window.__insuranceAlertWrapped) {
      window.__insuranceAlertWrapped = true;
      var originalAlert = window.alert;
      window.alert = function (message) {
        var text = String(message == null ? "" : message);
        if (PAGE_ERROR_PATTERN.test(text)) reportPageError(text);
        // The kiosk's validation alert ("Полето е задължително." / "This field
        // is required."): drawn in the wizard, naming the field that is
        // missing, never a blocking native box that says nothing.
        if (
          typeof autoHandleValidationAlert === "function" &&
          autoHandleValidationAlert(text)
        ) {
          return;
        }
        return originalAlert.apply(window, arguments);
      };
    }
    if (window.addEventListener) {
      window.addEventListener("error", function (event) {
        var text = String(
          (event && event.message) ||
            (event && event.error && event.error.message) ||
            ""
        );
        if (!text) return;
        reportPageError(text);
        // The portal's own script error (not the .NET page): shown to the
        // worker and logged, once per message.
        if (!PAGE_ERROR_PATTERN.test(text)) {
          reportBulinsError(
            "page-script",
            "The Bulins page reported a script error: " + text.slice(0, 160),
            text + (event && event.filename ? " (" + event.filename + ")" : "")
          );
        }
      });
      window.addEventListener("unhandledrejection", function (event) {
        var reason = event && event.reason;
        var text = String(
          (reason && reason.message) || reason || ""
        );
        if (!text) return;
        reportPageError(text);
        if (!PAGE_ERROR_PATTERN.test(text)) {
          reportBulinsError(
            "page-script",
            "The Bulins page reported a script error: " + text.slice(0, 160),
            text
          );
        }
      });
    }

    // Longest keyword first: "model yılı" must claim its input before the
    // shorter "model" does, and "tescil tarihi" before "tescil".
    var pairs = [];
    (PAYLOAD.targets || []).forEach(function (entry) {
      (entry[1] || []).forEach(function (keyword) {
        pairs.push({ key: entry[0], keyword: norm(keyword) });
      });
    });
    pairs.sort(function (a, b) {
      return b.keyword.length - a.keyword.length;
    });
    // Rows of the panel, and the marker each one carries: ✓ typed into the form,
    // • not typed (or nothing to type it into), orange when it looks wrong.
    var rowNodes = shadow.__insuranceRows || [];
    var list = shadow.__insuranceList || null;
    var refreshRows = function () {
      rowNodes.forEach(function (row) {
        var filled = Boolean(row.key && state.filled[row.key]);
        var suspect = (PAYLOAD.suspicious || []).indexOf(row.key) !== -1;
        row.mark.textContent = filled ? "✓" : "•";
        row.mark.style.color = suspect ? "#d29922" : filled ? "#3fb950" : "#8b949e";
        row.value.style.color = suspect ? "#e8b341" : "";
      });
    };

    var findByNameOrTarget = function (name, target) {
      // Not every portal field has a known name (the colour select, for one):
      // an empty name falls straight through to the keyword table.
      if (name) {
        try {
          var byName = document.querySelector('[name="' + name + '"]');
          if (byName) return byName;
        } catch (e) {}
      }
      var nodes = document.querySelectorAll("input, select, textarea");
      for (var i = 0; i < nodes.length; i += 1) {
        var el = nodes[i];
        if (!fillable(el) || !visible(el)) continue;
        if (rememberTarget(el) === target) return el;
      }
      return null;
    };

    var choiceIs = function (el, wanted) {
      if (!el || el.tagName !== "SELECT") return false;
      var option = selectedOption(el);
      if (!option) return false;
      var want = norm(wanted);
      if (!want) return false;
      return (
        norm(option.value) === want ||
        norm(option.text) === want ||
        bareChoiceText(option.text) === want
      );
    };

    // The portal's neutral "nothing chosen" choice on Купе: value 0 with the
    // text "- няма -". It is not a real answer, even though fieldIsEmpty()
    // treats "няма" as one (it is a real choice on other selects).
    var neutralChoice = function (el) {
      if (!el) return true;
      if (el.tagName !== "SELECT") return !String(el.value || "").trim();
      if (fieldIsEmpty(el)) return true;
      var option = selectedOption(el);
      if (!option) return true;
      var value = norm(option.value);
      var text = bareChoiceText(option.text);
      return (
        (value === "0" || value === "-" || value === "") &&
        (text === "няма" || text === "none" || text === "no" || text === "нет")
      );
    };

    var latestRememberedForTarget = function (target) {
      var found = null;
      (PAYLOAD.remembered || []).concat(Object.values(state.edits || {})).forEach(function (entry) {
        if (entry && entry.target === target) found = entry;
      });
      return found;
    };

    // One untouched field's office default. Only the portal's empty/neutral
    // choice is replaced; a value the form is about to type (runFill), a scan,
    // a request, the worker's own value or this visit's remembered edit always
    // wins, and a field the worker cleared stays empty. The default may be one
    // value or a list of aliases (the vehicle kind has two valid wordings).
    var applyValueDefault = function (name, target, fallback) {
      var el = findByNameOrTarget(name, target);
      if (!el || !fillable(el) || !visible(el)) return;
      if (workerOwns(el) || PAYLOAD.conflicts[target]) return;
      if (PAYLOAD.scan && target === "VehicleKind" && Number(PAYLOAD.fields.Power) > 120) return;
      var remembered = latestRememberedForTarget(target);
      if (remembered && remembered.cleared === true) return;
      // The form's own value is still to be typed (runFill retries on pages
      // that draw their controls late): do not steal the field from it.
      if (PAYLOAD.fields && PAYLOAD.fields[target] && (PAYLOAD.scan || !state.filled[target])) {
        return;
      }
      var aliases = Array.isArray(fallback) ? fallback : [fallback];
      var isSelect = el.tagName === "SELECT";
      if (isSelect) {
        // A remembered choice is applied here because applyRemembered() does
        // not call a neutral select "empty".
        if (remembered) {
          var desired = String(
            remembered.selectedText || remembered.value || ""
          );
          if (desired && neutralChoice(el) && !choiceIs(el, desired)) {
            if (setValue(el, desired, target)) { markSource(el, "employee"); return; }
          }
        }
        if (!(fieldIsEmpty(el) || neutralChoice(el))) return;
      } else if (!fieldIsEmpty(el)) {
        return;
      }
      for (var i = 0; i < aliases.length; i += 1) {
        var wanted = String(aliases[i] == null ? "" : aliases[i]);
        if (!wanted) continue;
        if (isSelect && choiceIs(el, wanted)) return;
        if (setValue(el, wanted, target)) { markSource(el, "office"); return; }
      }
    };

    var applyVehicleDefaults = function () {
      if (portalHasError()) return;

      // Купе: the portal opens on "- няма -". A value from the worker, a scan
      // or a request always wins; otherwise the office's usual "Седан" is
      // chosen. A remembered worker choice is applied here because
      // applyRemembered() does not call a neutral select "empty".
      var coupe = findByNameOrTarget("vehicle.coupe.id", "Coupe");
      if (coupe && coupe.tagName === "SELECT" && !workerOwns(coupe)) {
        var rememberedCoupe = latestRememberedForTarget("Coupe");
        if (rememberedCoupe && rememberedCoupe.cleared === true) {
          // The worker cleared it deliberately: leave the neutral choice.
        } else {
          var desired = rememberedCoupe
            ? String(rememberedCoupe.selectedText || rememberedCoupe.value || "")
            : "";
          if (desired) {
            if (neutralChoice(coupe) && !choiceIs(coupe, desired)) {
              if (setValue(coupe, desired, "Coupe")) markSource(coupe, "employee");
            }
          } else if (
            !(PAYLOAD.fields && PAYLOAD.fields.Coupe && !state.filled.Coupe)
          ) {
            var aliases = [
              (PAYLOAD.defaults && PAYLOAD.defaults.coupe) || "Седан",
              "Седан",
              "Sedan",
            ];
            for (var c = 0; c < aliases.length; c += 1) {
              if (!aliases[c] || choiceIs(coupe, aliases[c])) break;
              if (neutralChoice(coupe) && setValue(coupe, aliases[c], "Coupe")) {
                markSource(coupe, "office");
                break;
              }
            }
          }
        }
      }

      // The rest of the form's usual answers. Colour, purpose, the registration
      // certificate number, the vehicle kind, doors, alarm and immobilizer are
      // typed only where the portal still shows nothing chosen; a request's or
      // a scan's value (runFill) and the worker's own value always win.
      var defaults = PAYLOAD.defaults || {};
      applyValueDefault("", "Colour", defaults.colour || "Бял");
      applyValueDefault("", "Purpose", defaults.purpose || "Лични нужди");
      applyValueDefault(
        "vehicle.RegistrationNumber",
        "RegistrationNumber",
        defaults.registrationNumber || "0000000"
      );
      applyValueDefault(
        "vehicle.vehiclehp.id",
        "VehicleKind",
        Array.isArray(defaults.vehicleKindAliases) &&
          defaults.vehicleKindAliases.length
          ? defaults.vehicleKindAliases
          : [defaults.vehicleKind || "Лек автомобил до 120 Kw"]
      );
      applyValueDefault("", "Doors", defaults.doors || "5");
      applyValueDefault("", "Alarm", defaults.alarm || "Да");
      applyValueDefault("", "Immobilizer", defaults.immobilizer || "Да");

      // Брой места: a free text field that opens a 4-10 dropdown. The value is
      // still typed freely; the list only makes the common choices one click
      // away. "5" is entered only while the field is empty and untouched.
      var seats = findByNameOrTarget("vehicle.seats", "Seats");
      if (seats && String(seats.tagName || "").toUpperCase() === "INPUT") {
        var max = Number(seats.maxLength);
        if (Number.isFinite(max) && max > 0 && max < 2) {
          try {
            seats.maxLength = 2;
          } catch (e) {}
        }
        var seatPick = function () {
          reportWorkerPick(seats);
        };
        attachPicker(seats, seatPickerItems(), seatPick, { openOnFocus: true });
        var rememberedSeats = latestRememberedForTarget("Seats");
        if (rememberedSeats && rememberedSeats.cleared === true) return;
        if (!fieldIsEmpty(seats) || workerOwns(seats)) return;
        if (PAYLOAD.fields && PAYLOAD.fields.Seats && (PAYLOAD.scan || !state.filled.Seats)) {
          return;
        }
        var wantedSeat = rememberedSeats
          ? String(rememberedSeats.value || "")
          : "";
        if (!wantedSeat) {
          wantedSeat = String(
            (PAYLOAD.defaults && PAYLOAD.defaults.seats) || "5"
          );
        }
        if (wantedSeat && setValue(seats, wantedSeat, "Seats")) markSource(seats, rememberedSeats ? "employee" : "office");
        attachPicker(seats, seatPickerItems(), seatPick, { openOnFocus: true });
      }
    };

    var applySuggestionPickers = function () {
      if (portalHasError()) return;
      var saved = PAYLOAD.suggestions || {};
      var nodes = document.querySelectorAll("input, textarea");
      for (var i = 0; i < nodes.length; i += 1) {
        var el = nodes[i];
        if (!el || !fillable(el) || !visible(el)) continue;
        if (String(el.tagName || "").toUpperCase() !== "INPUT") continue;
        var kind = suggestionKindOf(el);
        if (!kind) continue;
        var values = Array.isArray(saved[kind]) ? saved[kind] : [];
        if (!values.length) continue;
        (function (input, list) {
          attachPicker(
            input,
            function (query) {
              var q = norm(query);
              return list
                .filter(function (value) {
                  return !q || norm(value).indexOf(q) !== -1;
                })
                .map(function (value) {
                  return { value: value };
                });
            },
            function () {
              reportWorkerPick(input);
            },
            // Client name/address: the history is offered only once the worker
            // has typed something, never on focus/click alone.
            { openOnFocus: false }
          );
        })(el, values);
      }
    };

    var applyRememberMe = function () {
      if (portalHasError()) return;
      var words = ["запомни ме", "remember me", "beni hatırla", "beni hatirla"];
      var nodes = document.querySelectorAll("input");
      for (var i = 0; i < nodes.length; i += 1) {
        var el = nodes[i];
        if (String(el.type || "").toLowerCase() !== "checkbox") continue;
        if (el.disabled || !visible(el)) continue;
        if (el.getAttribute("data-insurance-remember") === "1") continue;
        var text = nearLabel(el);
        var hit = /rememberme/i.test(
          String(el.name || "") + " " + String(el.id || "")
        );
        for (var w = 0; w < words.length && !hit; w += 1) {
          if (text.indexOf(words[w]) !== -1) hit = true;
        }
        if (!hit) continue;
        if (!el.checked) {
          clickEl(el);
          if (!el.checked) {
            try {
              el.checked = true;
              notify(el);
            } catch (e) {}
          }
        }
        try {
          el.setAttribute("data-insurance-remember", "1");
        } catch (e) {}
      }
    };

    var findLoginInput = function (kind) {
      var nodes = document.querySelectorAll("input");
      for (var i = 0; i < nodes.length; i += 1) {
        var el = nodes[i];
        var type = String(el.type || "").toLowerCase();
        var name = String(el.name || "").toLowerCase();
        var id = String(el.id || "").toLowerCase();
        if (kind === "password" && type === "password") return el;
        if (
          kind === "username" &&
          type !== "password" &&
          (name === "username" || id === "username" || name === "user" || id === "user")
        ) {
          return el;
        }
      }
      return null;
    };

    var findLoginSubmit = function () {
      var nodes = document.querySelectorAll("input, button");
      for (var i = 0; i < nodes.length; i += 1) {
        var el = nodes[i];
        var type = String(el.type || "").toLowerCase();
        if (type !== "submit" && type !== "image") continue;
        var text = norm(String(el.value || "") + " " + String(el.innerText || ""));
        if (
          !text ||
          text.indexOf("вход") !== -1 ||
          text.indexOf("login") !== -1 ||
          text.indexOf("giriş") !== -1 ||
          text.indexOf("giris") !== -1
        ) {
          return el;
        }
      }
      return null;
    };

    var clearAutoLoginFields = function () {
      ["username", "password"].forEach(function (kind) {
        var el = findLoginInput(kind);
        if (!el) return;
        try {
          el.removeAttribute("data-insurance-autologin");
          if (el.value) {
            el.value = "";
            notify(el);
          }
        } catch (e) {}
      });
    };

    var applyAutoLogin = function () {
      if (!PAYLOAD.autoLogin) return;
      if (state.autoLoginStarted) return;
      var user = findLoginInput("username");
      var pass = findLoginInput("password");
      if (!user || !pass) return;
      // Never overwrite something the worker has already typed.
      if (
        (user.getAttribute && user.getAttribute("data-insurance-worker-edited") === "1") ||
        (pass.getAttribute && pass.getAttribute("data-insurance-worker-edited") === "1")
      ) {
        return;
      }
      var submit = findLoginSubmit();
      if (!submit) return;
      state.autoLoginStarted = true;
      try {
        user.value = String(PAYLOAD.autoLogin.username || "");
        pass.value = String(PAYLOAD.autoLogin.password || "");
        user.setAttribute("data-insurance-autologin", "1");
        pass.setAttribute("data-insurance-autologin", "1");
        notify(user);
        notify(pass);
        applyRememberMe();
        if (
          window.bulinsBridge &&
          typeof window.bulinsBridge.autoLoginStarted === "function"
        ) {
          try {
            window.bulinsBridge.autoLoginStarted();
          } catch (e) {}
        }
      } catch (e) {
        return;
      }
      // Let the page settle (and React/ASP.NET handlers bind) before the click.
      setTimeout(function () {
        try {
          // The worker started typing while the page settled: their submit is
          // the one to use, not a click over their hands.
          var userNow = findLoginInput("username");
          var passNow = findLoginInput("password");
          if (
            (userNow &&
              userNow.getAttribute &&
              userNow.getAttribute("data-insurance-worker-edited") === "1") ||
            (passNow &&
              passNow.getAttribute &&
              passNow.getAttribute("data-insurance-worker-edited") === "1")
          ) {
            return;
          }
          if (!submit.disabled) clickEl(submit);
        } catch (e) {}
      }, 450);
    };

    var loginCredentials = function () {
      var user = findLoginInput("username");
      var pass = findLoginInput("password");
      if (!user || !pass) return null;
      var username = String(user.value || "").trim();
      var password = String(pass.value || "");
      if (!username || !password) return null;
      // A pair our own auto-login filled is not a new manual login.
      var autoUser =
        user.getAttribute && user.getAttribute("data-insurance-autologin") === "1";
      var autoPass =
        pass.getAttribute && pass.getAttribute("data-insurance-autologin") === "1";
      if (autoUser && autoPass) return null;
      return { username: username, password: password };
    };

    var captureLoginCredentials = function () {
      if (state.credentialsSent) return;
      var payload = loginCredentials();
      if (!payload) return;
      state.credentialsSent = true;
      if (
        window.bulinsBridge &&
        typeof window.bulinsBridge.credentials === "function"
      ) {
        try {
          window.bulinsBridge.credentials(payload);
        } catch (e) {}
      }
    };

    var isSubmitControl = function (el) {
      if (!el) return false;
      var type = String(el.type || "").toLowerCase();
      if (type === "submit" || type === "image") return true;
      var text = norm(String(el.value || "") + " " + String(el.innerText || ""));
      return /вход|login|giriş|giris/.test(text);
    };

    if (document.addEventListener) {
      document.addEventListener(
        "submit",
        function (event) {
          if (!event || event.isTrusted !== true) return;
          // A submit may come from the button or from Enter in a field; the
          // login inputs themselves decide whether a pair can be captured.
          captureLoginCredentials();
        },
        true
      );
      document.addEventListener(
        "click",
        function (event) {
          if (!event || event.isTrusted !== true) return;
          if (isSubmitControl(event.target)) captureLoginCredentials();
        },
        true
      );
    }
    if (PAYLOAD.autoLoginFailed) clearAutoLoginFields();

    var runFill = function (isRetry) {
      if (!PAYLOAD.fields) { state.fillSettled = true; return; }
      if (PAYLOAD.scan && PAYLOAD.issued) { state.fillSettled = true; return; }
      if (isRetry && state.cleared) return;
      if (!isRetry) state.cleared = false;
      if (portalHasError()) { state.fillSettled = true; return; }
      if (!isRetry) {
        // A fresh fill (the load pass, or "Fill again") starts a new sequence.
        state.fillPasses = 0;
        // The kiosk's input shimmer shows while the pass is still on its way.
        state.fillSettled = false;
        if (state.fillTimer) {
          clearTimeout(state.fillTimer);
          state.fillTimer = null;
        }
      }
      var elements = [];
      var nodes = document.querySelectorAll("input, textarea, select");
      for (var i = 0; i < nodes.length; i++) {
        var el = nodes[i];
        if (!fillable(el) || !visible(el) || isLoginField(el)) continue;
        // The worker cleared this field in the portal: it stays empty, the
        // form's older value must not come back.
        if (
          el.getAttribute &&
          el.getAttribute("data-insurance-worker-cleared") === "1"
        ) {
          continue;
        }
        if (el.getAttribute("data-insurance-filled") === "1") continue;
        if (workerOwns(el)) continue;
        var target = rememberTarget(el);
        if (PAYLOAD.scan && PAYLOAD.conflicts[target] && el.tagName === "SELECT") {
          markSource(el, "conflict", PAYLOAD.conflicts[target]);
          continue;
        }
        if (PAYLOAD.scan && !PAYLOAD.fields[target] && (PAYLOAD.suspicious.indexOf(target) >= 0 ||
            (target === "VehicleKind" && Number(PAYLOAD.fields.Power) > 120))) {
          markSource(el, "check");
        }
        var labelText = labelOf(el);
        // The start date's hour / minute selects are not the start date (see
        // startTimePart): the date value is never typed into them.
        if (startTimePart(labelText + " " + controlNameOf(el))) continue;
        elements.push({ el: el, text: labelText, named: namedTarget(el), used: false });
      }
      pairs.forEach(function (pair) {
        var value = PAYLOAD.fields[pair.key];
        if (value == null || value === "" || PAYLOAD.conflicts[pair.key]) return;
        // A number only goes into a field in its own shape, and a VIN never
        // goes anywhere but the VIN field: the portal shows what is typed and
        // would take a VIN as the number it sits in. The worker is told (the
        // error box on the page) instead of the value silently going missing.
        var numberKey = pair.key === "PolicyNumber" || pair.key === "BlancNumber";
        if (numberKey && (!numberShapeFits(pair.key, value) || looksLikeVin(value))) {
          var shapeText = String(
            pair.key === "PolicyNumber"
              ? PAYLOAD.labels.errorNumberPolicy
              : PAYLOAD.labels.errorNumberBlanc
          ).replace("{value}", String(value));
          reportBulinsError("number", shapeText);
          return;
        }
        var certificateNumber = pair.key === "RegistrationNumber" && /^\d{10,20}$/.test(String(value));
        if (!certificateNumber && pair.key !== "Vin" && looksLikeVin(value)) {
          var vinText = String(PAYLOAD.labels.errorVin).replace(
            "{value}",
            String(value).slice(0, 40)
          );
          reportBulinsError("number", vinText);
          return;
        }
        // A control the portal NAMES is that field's own box and is tried
        // first; the keyword pass only looks at the unnamed controls. Without
        // the named-first order a control matched by a shared/neighbour label
        // earlier in the page could take the value meant for the named one -
        // the VIN box ("Рама:") ending up with the Registration certificate no.
        var candidates = [];
        for (var j = 0; j < elements.length; j++) {
          var namedItem = elements[j];
          if (namedItem.used || namedItem.named !== pair.key) continue;
          candidates.push(namedItem);
        }
        for (var u = 0; u < elements.length; u++) {
          var unnamed = elements[u];
          if (unnamed.used || unnamed.named) continue;
          if (!textHasKeyword(unnamed.text, pair.keyword)) continue;
          candidates.push(unnamed);
        }
        for (var c = 0; c < candidates.length; c++) {
          var item = candidates[c];
          if (item.used) continue;
          if (PAYLOAD.translations[pair.key] && item.el.tagName !== "SELECT") continue;
          if (pair.key === "Duration" && !looksLikePeriodField(item)) continue;
          // Never overwrite a value that is already there: it may be the
          // worker's own, or one the portal generated. A select still on its
          // "choose..." option counts as empty (see fieldIsEmpty), so a value
          // we hold can replace the country select's "--- изберете ---".
          //
          // The alarm is the exception: the portal opens it on "Да", so an
          // empty-check would never let a "Не" from the request through.
          // The alarm and Купе are the two selects whose portal default is a
          // real-looking value ("Да" / "- няма -"), so a request/scan value may
          // replace it.
          var authoritative =
            Boolean(PAYLOAD.overwriteFields) &&
            PAYLOAD.overwriteFields.indexOf(pair.key) !== -1 &&
            !workerOwns(item.el);
          if (
            !fieldIsEmpty(item.el) && item.el.getAttribute("data-insurance-source") !== "office" &&
            pair.key !== "Alarm" &&
            pair.key !== "Coupe" &&
            !authoritative
          ) {
            continue;
          }
          // Where a select sat before we change it (its "choose..." option),
          // so "Clear filled" can put it back there.
          var previousIndex = Number(item.el.selectedIndex);
          if (!setValue(item.el, String(value), pair.key)) {
            if (PAYLOAD.scan && item.el.tagName === "SELECT" && rememberTarget(item.el) === pair.key) {
              markSource(item.el, "check");
            }
            continue;
          }
          item.used = true;
          state.filled[pair.key] = true;
          // What the control now HOLDS - for a select that is the chosen
          // option's value ("59"), not the label we typed - so "Clear filled"
          // can tell our value from the worker's later choice.
          state.touched.push({
            el: item.el,
            value: String(item.el.value || ""),
            previousIndex: Number.isFinite(previousIndex) ? previousIndex : -1,
          });
          try {
            item.el.setAttribute("data-insurance-filled", "1");
          } catch (e) {}
          markSuspect(item.el, pair.key);
          var translation = PAYLOAD.translations[pair.key];
          var source = PAYLOAD.workerFields.indexOf(pair.key) >= 0 ? "employee" :
            PAYLOAD.suspicious.indexOf(pair.key) >= 0 ? "check" :
            PAYLOAD.scanFields[pair.key] !== value ? "" : translation ? "translated" : "scanned";
          markSource(item.el, source, source === "translated" ? translation : "");
          break;
        }
      });
      // The portal loads the model list AFTER the make is chosen, and only then
      // reveals the "other model" input. A single pass would therefore leave
      // Модел empty. Re-run a few times (never for ever) so those fields are
      // filled as soon as the page has drawn them.
      state.fillPasses = (state.fillPasses || 0) + 1;
      var outstanding = pairs.some(function (pair) {
        var value = PAYLOAD.fields[pair.key];
        return value != null && value !== "" && !state.filled[pair.key];
      });
      // False once every value is in, or the last pass has run: the kiosk's
      // input shimmer stops then instead of waiting for ever. The retry timer
      // is set BEFORE the wizard refresh below, so that refresh sees the
      // pending fill (state.fillTimer) instead of starting another fresh pass.
      state.fillSettled = !(outstanding && state.fillPasses < 6);
      if (!state.fillSettled) {
        state.fillTimer = setTimeout(function () {
          state.fillTimer = null;
          runFill(true);
        }, 700);
      }
      refreshRows();
      // The kiosk wizard mirrors the values the fill pass just typed.
      if (typeof __autonomousRefresh === "function") __autonomousRefresh();
    };

    // Put back what was there before we typed. A field the worker has changed
    // since is left exactly as they left it.
    var clearFilled = function () {
      state.cleared = true;
      state.touched.forEach(function (entry) {
        try {
          if (workerOwns(entry.el) || String(entry.el.value || "") !== entry.value) return;
          markSource(entry.el, "");
          if (entry.el.tagName === "SELECT") {
            // Back to the option the select opened with (the portal's
            // "--- изберете ---"), never a blank select with nothing chosen.
            entry.el.selectedIndex =
              Number.isFinite(entry.previousIndex) && entry.previousIndex >= 0
                ? entry.previousIndex
                : 0;
          } else {
            entry.el.value = "";
          }
          entry.el.classList.remove(SUSPECT);
          entry.el.removeAttribute("data-insurance-filled");
          notify(entry.el);
        } catch (e) {}
      });
      state.touched = [];
      state.filled = {};
      // A retry that is still waiting must not put everything back.
      state.fillPasses = 0;
      if (state.fillTimer) {
        clearTimeout(state.fillTimer);
        state.fillTimer = null;
      }
      refreshRows();
    };

    // The panel's own actions, exposed for the flow-info window an email or a
    // broker request uses instead of the in-page panel: "Fill again" and
    // "Clear filled" keep working there (see src/main.js and src/bulins.js).
    shadow.__insuranceRunFill = function () {
      runFill(false);
    };
    shadow.__insuranceClearFilled = function () {
      clearFilled();
    };
    // What that window mirrors: each row as the panel draws it (label, value,
    // ✓ typed / • not typed, orange when suspect) and the office's non-Turk
    // tick. Built from the payload's rows, so it works even when no panel is
    // attached to the page (an email or a broker request). Read over
    // executeJavaScript after every fill pass and tick change.
    shadow.__insurancePanelState = function () {
      var box = document.getElementById("__insurance_nonturk__");
      var ticked =
        box && box.isConnected !== false
          ? box.checked === true
          : Boolean(PAYLOAD.nonTurk);
      var rows = [];
      (PAYLOAD.hint || []).forEach(function (entry) {
        if (!entry || entry.value == null || entry.value === "") return;
        var key = entry.key || "";
        rows.push({
          key: key,
          label: entry.label || "",
          value: String(entry.value),
          filled: Boolean(key && state.filled[key]),
          suspect: (PAYLOAD.suspicious || []).indexOf(key) !== -1,
        });
      });
      return { rows: rows, nonTurk: ticked };
    };

    var copy = function (text) {
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(text);
          return;
        }
      } catch (e) {}
      try {
        var area = document.createElement("textarea");
        area.value = text;
        area.style.position = "fixed";
        area.style.opacity = "0";
        (document.body || document.documentElement).appendChild(area);
        area.select();
        document.execCommand("copy");
        area.remove();
      } catch (e) {}
    };
    if (!shadow.getElementById("back")) {
      // Back to the app, top-left like the in-app form's own header.
      var back = document.createElement("button");
      back.id = "back";
      back.type = "button";
      back.textContent = "← Insurance";
      back.style.cssText =
        "position:fixed;top:10px;left:10px;z-index:2147483647;padding:8px 14px;" +
        "background:#3a4250;color:#e8ecf3;border:1px solid #3a4250;border-radius:6px;" +
        "font-family:system-ui,-apple-system,Segoe UI,sans-serif;font-size:13px;" +
        "cursor:pointer;box-shadow:0 2px 8px rgba(0,0,0,.35);";
      back.addEventListener("click", function () {
        try {
          flushRemembered();
          flushSuggestions();
          if (window.bulinsBridge && window.bulinsBridge.close) window.bulinsBridge.close();
        } catch (e) {}
      });
      shadow.appendChild(back);
    }

    // ------------------------------------------------------------------
    // The visit's errors. Everything the app caught (the portal's own .NET
    // error page, a page that did not load, a PDF that did not download, a
    // number that did not fit its box, a policy the portal saved without a
    // number) is shown here: the portal covers the app, so a toast on the form
    // underneath would never be seen. The box stays until the worker dismisses
    // the error; the list lives in the app, so it survives the page load.
    // ------------------------------------------------------------------
    var errorEntries = function () {
      return (PAYLOAD.errors || []).filter(function (entry) {
        return entry && !entry.resolved && entry.message;
      });
    };
    var errorBox = shadow.getElementById("errorBox");
    if (!errorBox) {
      errorBox = document.createElement("div");
      errorBox.id = "errorBox";
      errorBox.setAttribute("role", "alert");
      errorBox.style.cssText =
        "position:fixed;bottom:14px;left:50%;transform:translateX(-50%);" +
        "z-index:2147483647;width:min(640px,92vw);max-height:46vh;overflow:auto;" +
        "background:#2a1416;border:2px solid #e5534b;border-radius:10px;" +
        "box-shadow:0 8px 26px rgba(0,0,0,.5);padding:10px 12px;" +
        "font-family:system-ui,-apple-system,Segoe UI,sans-serif;color:#ffd7d5;" +
        "pointer-events:auto;display:none;";
      shadow.appendChild(errorBox);
    }
    var errorButtonStyle =
      "padding:5px 10px;background:#3a4250;color:#e8ecf3;border:1px solid #3a4250;" +
      "border-radius:6px;font-size:12px;cursor:pointer;";
    var renderErrors = function () {
      if (!errorBox) return;
      var list = errorEntries();
      errorBox.textContent = "";
      if (!list.length) {
        errorBox.style.display = "none";
        return;
      }
      errorBox.style.display = "block";
      var head = document.createElement("div");
      head.style.cssText =
        "font-weight:700;font-size:13px;margin-bottom:2px;color:#ffb4af;";
      head.textContent =
        String(PAYLOAD.labels.errorTitle || "Bulins error") + " (" + list.length + ")";
      errorBox.appendChild(head);
      list.forEach(function (entry) {
        var item = document.createElement("div");
        item.style.cssText =
          "margin-top:8px;padding-top:8px;border-top:1px solid rgba(229,83,75,.45);";
        var msg = document.createElement("div");
        msg.style.cssText = "font-size:13px;line-height:1.4;word-break:break-word;";
        msg.textContent = String(entry.message);
        item.appendChild(msg);
        var meta = document.createElement("div");
        meta.style.cssText = "font-size:11px;color:#e3a9a6;margin-top:2px;";
        meta.textContent = [entry.kind, entry.at].filter(Boolean).join(" · ");
        if (meta.textContent) item.appendChild(meta);
        var actions = document.createElement("div");
        actions.style.cssText = "display:flex;gap:8px;margin-top:6px;flex-wrap:wrap;";
        var detailBox = null;
        if (entry.detail) {
          var detailsBtn = document.createElement("button");
          detailsBtn.type = "button";
          detailsBtn.textContent = PAYLOAD.labels.errorDetails || "Details";
          detailsBtn.style.cssText = errorButtonStyle;
          detailsBtn.addEventListener("click", function () {
            if (!detailBox) {
              detailBox = document.createElement("pre");
              detailBox.style.cssText =
                "margin:6px 0 0;padding:6px 8px;background:#1e1113;border-radius:6px;" +
                "font:11px Consolas,monospace;white-space:pre-wrap;word-break:break-word;" +
                "max-height:140px;overflow:auto;";
              detailBox.textContent = String(entry.detail);
              item.appendChild(detailBox);
              detailsBtn.textContent = PAYLOAD.labels.errorHide || "Hide";
            } else {
              detailBox.remove();
              detailBox = null;
              detailsBtn.textContent = PAYLOAD.labels.errorDetails || "Details";
            }
          });
          actions.appendChild(detailsBtn);
        }
        var copyBtn = document.createElement("button");
        copyBtn.type = "button";
        copyBtn.textContent = PAYLOAD.labels.errorCopy || "Copy";
        copyBtn.style.cssText = errorButtonStyle;
        copyBtn.addEventListener("click", function () {
          copy(
            [entry.message, entry.detail, entry.kind, entry.at]
              .filter(Boolean)
              .join("\n")
          );
          copyBtn.textContent = PAYLOAD.labels.errorCopied || "Copied";
          setTimeout(function () {
            copyBtn.textContent = PAYLOAD.labels.errorCopy || "Copy";
          }, 1200);
        });
        actions.appendChild(copyBtn);
        var dismissBtn = document.createElement("button");
        dismissBtn.type = "button";
        dismissBtn.textContent = PAYLOAD.labels.errorDismiss || "Dismiss";
        dismissBtn.style.cssText = errorButtonStyle;
        dismissBtn.addEventListener("click", function () {
          if (
            window.bulinsBridge &&
            typeof window.bulinsBridge.dismissError === "function"
          ) {
            try {
              window.bulinsBridge.dismissError(String(entry.id || ""));
            } catch (e) {}
          }
          entry.resolved = true;
          renderErrors();
        });
        actions.appendChild(dismissBtn);
        item.appendChild(actions);
        errorBox.appendChild(item);
      });
    };
    shadow.__insuranceErrors = renderErrors;
    renderErrors();

    // The scan warnings stay on screen for the whole visit: a toast on the
    // form underneath would be covered by the portal view. The message is
    // already localised by the renderer that opened this visit.
    var scanWarningBox = shadow.getElementById("scanWarnings");
    if (!scanWarningBox) {
      scanWarningBox = document.createElement("div");
      scanWarningBox.id = "scanWarnings";
      scanWarningBox.setAttribute("role", "alert");
      scanWarningBox.style.cssText =
        "position:fixed;top:56px;left:50%;transform:translateX(-50%);" +
        "z-index:2147483647;width:min(680px,90vw);max-height:38vh;overflow:auto;" +
        "background:#33270f;border:2px solid #d29922;border-radius:10px;" +
        "box-shadow:0 8px 26px rgba(0,0,0,.45);padding:10px 12px;" +
        "font-family:system-ui,-apple-system,Segoe UI,sans-serif;color:#ffe8b3;" +
        "pointer-events:auto;display:none;";
      shadow.appendChild(scanWarningBox);
    }
    var scanWarnings = (PAYLOAD.warnings || []).filter(function (entry) {
      return entry && (entry.text || entry.message);
    });
    scanWarningBox.textContent = "";
    if (scanWarnings.length) {
      scanWarningBox.style.display = "block";
      var warningHead = document.createElement("div");
      warningHead.style.cssText =
        "font-weight:700;font-size:13px;margin-bottom:4px;color:#f0b63a;";
      warningHead.textContent = String(PAYLOAD.labels.warningTitle || "Scan warning");
      scanWarningBox.appendChild(warningHead);
      scanWarnings.forEach(function (entry) {
        var warningRow = document.createElement("div");
        warningRow.style.cssText = "font-size:13px;line-height:1.4;margin-top:3px;";
        warningRow.textContent = String(entry.text || entry.message);
        scanWarningBox.appendChild(warningRow);
      });
    } else {
      scanWarningBox.style.display = "none";
    }

    // Re-evaluate on every injection, including a saved page drawn in place.
    if (PAYLOAD.scan && PAYLOAD.mode === "walkin") {
      var cancelScan = shadow.getElementById("cancelScan");
      if (!cancelScan && !PAYLOAD.issued) {
        cancelScan = document.createElement("button");
        cancelScan.id = "cancelScan";
        cancelScan.type = "button";
        cancelScan.textContent = PAYLOAD.labels.cancelScan;
        cancelScan.style.cssText = "position:fixed;left:134px;top:10px;z-index:2147483647;padding:8px 12px;background:#7c3333;color:white;border:1px solid #7c3333;border-radius:6px;font:13px system-ui;cursor:pointer;pointer-events:auto";
        cancelScan.addEventListener("click", function () {
          if (window.bulinsBridge && !cancelScan.hidden) window.bulinsBridge.cancelScan();
        });
        shadow.appendChild(cancelScan);
      }
      if (cancelScan) cancelScan.hidden = PAYLOAD.issued;
      if (!shadow.getElementById("bar")) {
        var controls = document.createElement("div");
        controls.id = "bar";
        controls.style.cssText = "display:flex;gap:4px;position:fixed;top:10px;right:10px;z-index:2147483647;pointer-events:auto";
        var action = function (id, text, fn) {
          var btn = document.createElement("button");
          btn.type = "button";
          btn.id = id;
          btn.textContent = text;
          btn.style.cssText = "padding:6px 8px;background:#272d38;color:#e8ecf3;border:1px solid #3a4250;border-radius:5px;font:12px system-ui;cursor:pointer";
          btn.addEventListener("click", fn);
          controls.appendChild(btn);
          return btn;
        };
        action("fillAgain", PAYLOAD.labels.scanFill, function () { shadow.__insuranceRunFill(); });
        action("clear", PAYLOAD.labels.scanClear, function () { shadow.__insuranceClearFilled(); });
        var showScan = action("showScan", "▣", function () { window.bulinsBridge.showScan(); });
        showScan.title = PAYLOAD.labels.showScan;
        showScan.setAttribute("aria-label", showScan.title);
        shadow.appendChild(controls);
      }
    }

    // The info panel belongs to a walk-in only. An email or a broker request
    // shows the same rows, the non-Turk tick and the two buttons in its own
    // window beside the app, so nothing is attached to the portal page for it.
    if (
      !PAYLOAD.scan && (PAYLOAD.mode === "walkin" || PAYLOAD.mode === "") &&
      !shadow.getElementById("bar")
    ) {
      // The info toggle and its panel stay top-right, out of the form's way.
      var card = document.createElement("div");
      card.style.cssText =
        "position:fixed;top:10px;right:10px;z-index:2147483647;width:340px;" +
        "font-family:system-ui,-apple-system,Segoe UI,sans-serif;font-size:13px;" +
        "color:#e8ecf3;pointer-events:none;";

      var bar = document.createElement("div");
      bar.id = "bar";
      bar.style.cssText = "display:flex;gap:8px;justify-content:flex-end;";

      var toggle = document.createElement("button");
      toggle.id = "toggle";
      toggle.type = "button";
      toggle.textContent = PAYLOAD.labels.hide;
      toggle.style.cssText =
        "padding:8px 12px;background:#272d38;color:#e8ecf3;border:1px solid #3a4250;" +
        "border-radius:6px;font-size:13px;cursor:pointer;pointer-events:auto;";

      bar.appendChild(toggle);

      var panel = document.createElement("div");
      panel.id = "panel";
      panel.style.cssText =
        "display:none;margin-top:8px;background:#1e222a;border:1px solid #3a4250;" +
        "border-radius:8px;box-shadow:0 6px 22px rgba(0,0,0,.45);overflow:hidden;" +
        "pointer-events:auto;";

      var rowCount = 0;
      (PAYLOAD.hint || []).forEach(function (entry) {
        if (entry && entry.value != null && entry.value !== "") rowCount += 1;
      });

      var title = document.createElement("div");
      title.id = "panelTitle";
      title.textContent = rowCount
        ? PAYLOAD.labels.title
        : PAYLOAD.labels.infoTitle;
      title.style.cssText =
        "padding:8px 10px;background:#272d38;border-bottom:1px solid #3a4250;" +
        "font-weight:600;";

      list = document.createElement("div");
      list.style.cssText = "max-height:46vh;overflow:auto;padding:4px 0;";
      shadow.__insuranceList = list;

      (PAYLOAD.hint || []).forEach(function (entry) {
        if (!entry || entry.value == null || entry.value === "") return;
        var row = document.createElement("div");
        row.style.cssText =
          "display:flex;gap:8px;align-items:flex-start;padding:5px 10px;cursor:pointer;";
        var mark = document.createElement("span");
        mark.style.cssText = "width:14px;flex:0 0 14px;font-weight:700;";
        var wrap = document.createElement("div");
        wrap.style.cssText = "flex:1;display:flex;flex-direction:column;gap:2px;";
        var label = document.createElement("span");
        label.textContent = entry.label || "";
        label.style.cssText = "color:#9aa3b2;font-size:11px;text-transform:uppercase;";
        var value = document.createElement("span");
        value.textContent = String(entry.value);
        value.style.cssText = "color:#e8ecf3;word-break:break-word;font-weight:600;";
        wrap.appendChild(label);
        wrap.appendChild(value);
        row.appendChild(mark);
        row.appendChild(wrap);
        row.addEventListener("click", function () {
          copy(String(entry.value));
          mark.textContent = "⧉";
          setTimeout(refreshRows, 700);
        });
        list.appendChild(row);
        rowNodes.push({
          key: entry.key || "",
          label: entry.label || "",
          mark: mark,
          value: value,
        });
      });
      shadow.__insuranceRows = rowNodes;

      if (!rowNodes.length) {
        var empty = document.createElement("div");
        empty.textContent = "—";
        empty.style.cssText = "padding:10px;color:#8b949e;text-align:center;";
        list.appendChild(empty);
      }

      // The office's own non-Turk tick, shown on every page so it can be
      // checked before finishing. The tick itself lives on the client page (see
      // the block after this one); this is only its mirror.
      var flagRow = document.createElement("div");
      flagRow.style.cssText =
        "display:flex;gap:8px;align-items:center;padding:6px 10px;" +
        "border-top:1px solid #2a303a;";
      var flagLabel = document.createElement("span");
      flagLabel.textContent = PAYLOAD.labels.nonTurk;
      flagLabel.style.cssText =
        "color:#9aa3b2;font-size:11px;text-transform:uppercase;flex:1;";
      var flagValue = document.createElement("span");
      flagValue.style.cssText = "font-weight:700;color:#8b949e;";
      flagValue.textContent = PAYLOAD.nonTurk ? "✓" : "—";
      flagRow.appendChild(flagLabel);
      flagRow.appendChild(flagValue);
      list.appendChild(flagRow);
      shadow.__insuranceNonTurkValue = flagValue;

      var foot = document.createElement("div");
      foot.style.cssText =
        "display:flex;gap:6px;padding:8px 10px;border-top:1px solid #3a4250;";

      var again = document.createElement("button");
      again.id = "fillAgain";
      again.type = "button";
      again.textContent = PAYLOAD.labels.fillAgain;
      again.style.cssText =
        "flex:1;padding:6px 8px;background:#272d38;color:#e8ecf3;" +
        "border:1px solid #3a4250;border-radius:5px;font-size:12px;cursor:pointer;";
      again.addEventListener("click", runFill);

      var clear = document.createElement("button");
      clear.id = "clear";
      clear.type = "button";
      clear.textContent = PAYLOAD.labels.clear;
      clear.style.cssText = again.style.cssText;
      clear.addEventListener("click", clearFilled);

      foot.appendChild(again);
      foot.appendChild(clear);
      if (rowNodes.length) panel.appendChild(foot);

      var panelShown = false;
      var setPanel = function () {
        panel.style.display = panelShown ? "block" : "none";
        toggle.textContent = panelShown ? PAYLOAD.labels.hide : PAYLOAD.labels.show;
      };
      toggle.addEventListener("click", function () {
        panelShown = !panelShown;
        setPanel();
      });
      setPanel();
      shadow.__insuranceSetPanel = setPanel;

      panel.appendChild(title);
      panel.appendChild(list);
      card.appendChild(bar);
      card.appendChild(panel);
      shadow.appendChild(card);
    }

    // Fixed page arrows: the portal's own ones live under its form, so the
    // worker would have to scroll to the bottom to move on. These copies sit
    // at the bottom-right and click the portal's controls themselves.
    //
    // A page is injected twice (dom-ready with ready:false, then did-finish-load
    // with ready:true). The arrows are created once, but the sync is bound again
    // on every injection: a sync kept from the first injection would hold that
    // payload's ready:false for ever and the arrows would never appear on a
    // finished page.
    var nav = shadow.getElementById("nav");
    if (!nav) {
      nav = document.createElement("div");
      nav.id = "nav";
      nav.style.cssText =
        "position:fixed;right:14px;bottom:14px;z-index:2147483647;display:none;" +
        "gap:8px;padding:6px;background:#1e222a;border:1px solid #3a4250;" +
        "border-radius:10px;box-shadow:0 6px 22px rgba(0,0,0,.45);" +
        "font-family:system-ui,-apple-system,Segoe UI,sans-serif;";

      var makeNavButton = function (id, glyph, label, dir) {
        var button = document.createElement("button");
        button.id = id;
        button.type = "button";
        button.textContent = glyph;
        button.title = label;
        button.setAttribute("aria-label", label);
        button.style.cssText =
          "width:38px;height:34px;display:inline-flex;align-items:center;" +
          "justify-content:center;background:#4f8cff;color:#fff;border:none;" +
          "border-radius:6px;font-size:16px;line-height:1;cursor:pointer;";
        button.addEventListener("click", function () {
          activateNav(dir);
        });
        return button;
      };

      nav.appendChild(makeNavButton("prevPage", "←", PAYLOAD.labels.prev, "prev"));
      nav.appendChild(makeNavButton("nextPage", "→", PAYLOAD.labels.next, "next"));
      shadow.appendChild(nav);
    }
    var prevBtn = shadow.getElementById("prevPage");
    var nextBtn = shadow.getElementById("nextPage");
    if (nav && prevBtn && nextBtn) {
      // The tooltips follow the language of the injection that bound last.
      prevBtn.title = PAYLOAD.labels.prev;
      prevBtn.setAttribute("aria-label", PAYLOAD.labels.prev);
      nextBtn.title = PAYLOAD.labels.next;
      nextBtn.setAttribute("aria-label", PAYLOAD.labels.next);
      var syncNav = function () {
        // A page that is still building (dom-ready) or one showing the portal's
        // error must not offer a click that could send a partial postback. In
        // autonomous mode the kiosk wizard draws its own big Back/Next bar, so
        // the small fixed arrows stay hidden.
        var allowed =
          PAYLOAD.autonomous !== true &&
          PAYLOAD.ready === true &&
          !portalHasError() &&
          !state.navBusy;
        var prev = allowed ? findNavTarget("prev") : null;
        var next = allowed ? findNavTarget("next") : null;
        prevBtn.style.display = prev ? "inline-flex" : "none";
        nextBtn.style.display = next ? "inline-flex" : "none";
        nav.style.display = prev || next ? "inline-flex" : "none";
      };
      shadow.__insuranceNav = { prev: prevBtn, next: nextBtn, sync: syncNav };
      syncNav();
    }

    // ------------------------------------------------------------------
    // Date helpers, used by the kiosk wizard's date cards. The employee pages
    // leave the portal's date inputs to the portal's own calendar - no overlay
    // button or popup is drawn into them. The wizard reads the portal's own
    // dd.mm.yyyy values, lays out a month grid and writes a picked day back in
    // the portal's format (see the "Autonomous (kiosk) mode" section below).
    // ------------------------------------------------------------------
    var datePad2 = function (n) { return (n < 10 ? "0" : "") + n; };
    var dateIsoFromDate = function (d) {
      return d.getFullYear() + "-" + datePad2(d.getMonth() + 1) + "-" + datePad2(d.getDate());
    };
    var dateTodayIso = function () { return dateIsoFromDate(new Date()); };
    var dateIsoFromValue = function (value) {
      var text = String(value == null ? "" : value).trim();
      if (!text) return "";
      var m = text.match(/^(\d{4})-(\d{2})-(\d{2})/);
      if (m) {
        var y = Number(m[1]);
        var mo = Number(m[2]);
        var da = Number(m[3]);
        var d = new Date(y, mo - 1, da);
        if (d.getFullYear() === y && d.getMonth() === mo - 1 && d.getDate() === da) {
          return m[1] + "-" + m[2] + "-" + m[3];
        }
        return "";
      }
      m = text.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{4})/);
      if (!m) return "";
      var day = Number(m[1]);
      var month = Number(m[2]);
      var year = Number(m[3]);
      var dd = new Date(year, month - 1, day);
      if (dd.getFullYear() !== year || dd.getMonth() !== month - 1 || dd.getDate() !== day) {
        return "";
      }
      return year + "-" + datePad2(month) + "-" + datePad2(day);
    };
    var dateMonthGrid = function (iso) {
      var base = dateIsoFromValue(iso) || dateTodayIso();
      var y = Number(base.slice(0, 4));
      var mo = Number(base.slice(5, 7));
      var first = new Date(y, mo - 1, 1);
      // Monday first, the way the office reads a week.
      var start = new Date(y, mo - 1, 1 - ((first.getDay() + 6) % 7));
      var cells = [];
      for (var i = 0; i < 42; i += 1) {
        cells.push(dateIsoFromDate(new Date(start.getFullYear(), start.getMonth(), start.getDate() + i)));
      }
      return cells;
    };
    var formatPortalDate = function (el, iso) {
      var value = dateIsoFromValue(iso);
      if (!value) return "";
      var type = String((el && el.type) || "").toLowerCase();
      if (type === "date") return value;
      if (type === "datetime-local") return value + "T00:00";
      var sep = ".";
      try {
        var current = String((el && el.value) || "").trim();
        var m = current.match(/^\d{1,2}([./-])\d{1,2}\1\d{4}/);
        if (m) sep = m[1];
      } catch (e) {}
      return value.slice(8, 10) + sep + value.slice(5, 7) + sep + value.slice(0, 4);
    };

    // ------------------------------------------------------------------
    // The office's own non-Turk tick, on the page that asks for the client's
    // name, address and country. It is a REAL checkbox placed ABOVE the country
    // field, at the top of that page, but with no name attribute: the portal
    // never submits it. Its value goes to the app over the bridge and comes back
    // with the payload on every page, so it survives navigation.
    // ------------------------------------------------------------------
    var nonTurkBox = document.getElementById("__insurance_nonturk__");
    // The tick as this PAGE knows it: updated on every click, so a portal that
    // redraws the client form does not lose it (the payload only carries the
    // value the page opened with).
    var nonTurkValue = Boolean(PAYLOAD.nonTurk);
    var nonTurkPanelValue = shadow.__insuranceNonTurkValue || null;
    var refreshNonTurkPanel = function () {
      var checked =
        nonTurkBox && nonTurkBox.isConnected !== false
          ? nonTurkBox.checked === true
          : nonTurkValue;
      if (!nonTurkPanelValue) return;
      nonTurkPanelValue.textContent = checked ? "✓" : "—";
      nonTurkPanelValue.style.color = checked ? "#3fb950" : "#8b949e";
    };
    var ensureNonTurk = function () {
      if (nonTurkBox && nonTurkBox.isConnected !== false) {
        // Never reset a tick the worker has just made: the payload is the
        // value the page OPENED with.
        refreshNonTurkPanel();
        return;
      }
      nonTurkBox = null;
      // The country control: by its own name, then the id variants the portal
      // has used, then its visible label. The tick goes just above its row.
      var countryAnchor = null;
      try {
        countryAnchor = document.querySelector('[name="border.Country.ID"]');
      } catch (e) {}
      if (!countryAnchor) {
        var countryIds = [
          "border_Country_ID",
          "border_CountryID",
          "border_Country",
          "border.Country.ID",
        ];
        for (var ci = 0; ci < countryIds.length; ci++) {
          countryAnchor = document.getElementById(countryIds[ci]);
          if (countryAnchor) break;
        }
      }
      if (!countryAnchor) {
        // A country select found by its label ("Държава:", "ÜLKE", ...). Only a
        // select is accepted here: a text input saying "country" is not the field.
        var countryCandidates = document.querySelectorAll("select, input");
        for (var fi = 0; fi < countryCandidates.length && !countryAnchor; fi++) {
          var candidate = countryCandidates[fi];
          if (
            !candidate ||
            String(candidate.tagName || "").toUpperCase() !== "SELECT"
          ) {
            continue;
          }
          var candidateText = nearLabel(candidate);
          for (var wi = 0; wi < COUNTRY_WORDS.length; wi++) {
            if (candidateText.indexOf(COUNTRY_WORDS[wi]) !== -1) {
              countryAnchor = candidate;
              break;
            }
          }
        }
      }
      var aboveCountry = Boolean(countryAnchor);
      // Older pages may not draw the country select in a way we can find: keep
      // the tick by the address there instead of losing it.
      var anchor = countryAnchor || document.getElementById("border_ClientAddress");
      if (!anchor || !anchor.parentNode) return;
      var row = null;
      try {
        row = anchor.closest ? anchor.closest("tr") || anchor.parentNode : anchor.parentNode;
      } catch (e) {
        row = anchor.parentNode;
      }
      if (!row || !row.parentNode) return;

      var wrap = document.createElement("div");
      wrap.id = "__insurance_nonturk_row__";
      wrap.style.cssText =
        "margin:8px 0 4px;padding:6px 10px;background:#fff7e0;" +
        "border:1px solid #d29922;border-radius:6px;";
      var label = document.createElement("label");
      label.style.cssText =
        "display:flex;align-items:center;gap:8px;cursor:pointer;" +
        "font:600 13px system-ui,-apple-system,Segoe UI,sans-serif;color:#6b4f00;";
      var box = document.createElement("input");
      box.type = "checkbox";
      box.id = "__insurance_nonturk__";
      // No name: the portal's form must never serialise this field.
      box.checked = nonTurkValue;
      box.style.cssText = "width:16px;height:16px;accent-color:#d29922;";
      var text = document.createElement("span");
      text.textContent = PAYLOAD.labels.nonTurk;
      box.addEventListener("change", function () {
        nonTurkValue = box.checked === true;
        if (window.bulinsBridge && typeof window.bulinsBridge.nonTurk === "function") {
          try {
            window.bulinsBridge.nonTurk(nonTurkValue);
          } catch (e) {}
        }
        refreshNonTurkPanel();
      });
      label.appendChild(box);
      label.appendChild(text);
      wrap.appendChild(label);
      // A portal table row must stay a row: a bare <div> inside a <tbody> can
      // render nowhere. The label is wrapped in one cell spanning the row.
      if (String(row.tagName || "").toUpperCase() === "TR") {
        var tr = document.createElement("tr");
        var td = document.createElement("td");
        try {
          td.colSpan = 2;
        } catch (e) {}
        td.appendChild(wrap);
        tr.appendChild(td);
        // Above the country row; after the address only on the old fallback.
        row.parentNode.insertBefore(tr, aboveCountry ? row : row.nextSibling);
      } else {
        row.parentNode.insertBefore(
          wrap,
          aboveCountry ? row : row.nextSibling
        );
      }
      nonTurkBox = box;
      refreshNonTurkPanel();
    };
    ensureNonTurk();

    // ------------------------------------------------------------------
    // The explicit end of the visit. On the portal's "policy saved" page the
    // bar shows "Mark as completed"; it is disabled until BOTH PDFs (the
    // policy and the payment slip) are downloaded. main sends the live count
    // over BulinsDownloadState, and the worker's click is what closes the
    // portal and hands the flow to the app.
    // ------------------------------------------------------------------
    var downloadState = shadow.__insuranceDownloads || {
      policy: Boolean(PAYLOAD.downloads && PAYLOAD.downloads.policy),
      invoice: Boolean(PAYLOAD.downloads && PAYLOAD.downloads.invoice),
    };
    shadow.__insuranceDownloads = downloadState;
    var downloadCount = function () {
      return (downloadState.policy ? 1 : 0) + (downloadState.invoice ? 1 : 0);
    };
    var completeBanner = shadow.getElementById("completeBanner");
    var completeButton = shadow.getElementById("completeButton");
    var completeHint = shadow.getElementById("completeHint");
    var chargeBox = shadow.getElementById("chargeBox");
    var chargeAmount = shadow.getElementById("chargeAmount");
    var chargeFee = shadow.getElementById("chargeFee");
    var payCash = shadow.getElementById("payCash");
    var payCard = shadow.getElementById("payCard");
    // The worker's choice lives on the shadow root, so a second injection on
    // the same page (pricing arriving late, a re-read) keeps it.
    var paymentChoice =
      shadow.__insurancePayment ||
      (PAYLOAD.payment === "Card" ? "Card" : "Cash");
    shadow.__insurancePayment = paymentChoice;

    var styleChoice = function (button, selected) {
      if (!button) return;
      button.style.background = selected ? "#4f8cff" : "transparent";
      button.style.color = selected ? "#fff" : "#e8ecf3";
      button.style.borderColor = selected ? "#4f8cff" : "#3a4250";
      try {
        button.setAttribute("aria-checked", selected ? "true" : "false");
      } catch (e) {}
    };

    var renderCharge = function () {
      var walkin = PAYLOAD.mode === "walkin" || PAYLOAD.mode === "";
      if (!walkin) {
        if (chargeBox) chargeBox.style.display = "none";
        return;
      }
      if (!chargeBox) return;
      chargeBox.style.display = "block";
      var charge = PAYLOAD.charge || {};
      var known = charge.known === true && charge.amount != null;
      var amount = known ? Number(charge.amount) : 0;
      var cardFee = known ? Number(charge.cardFee) || 0 : 0;
      if (paymentChoice === "Card") amount += cardFee;
      var symbol = charge.currency === "TRY" ? "TRY" : "€";
      if (chargeAmount) {
        chargeAmount.textContent = known
          ? amount.toFixed(2) + " " + symbol
          : PAYLOAD.labels.chargeUnavailable || "—";
      }
      if (chargeFee) {
        chargeFee.textContent =
          known && paymentChoice === "Card"
            ? PAYLOAD.labels.cardFee || ""
            : "";
      }
      styleChoice(payCash, paymentChoice !== "Card");
      styleChoice(payCard, paymentChoice === "Card");
    };

    var choosePayment = function (value) {
      paymentChoice = value === "Card" ? "Card" : "Cash";
      shadow.__insurancePayment = paymentChoice;
      renderCharge();
      if (
        window.bulinsBridge &&
        typeof window.bulinsBridge.payment === "function"
      ) {
        try {
          window.bulinsBridge.payment(paymentChoice);
        } catch (e) {}
      }
    };

    var renderComplete = function () {
      if (!completeBanner) return;
      completeBanner.style.display = PAYLOAD.issued ? "block" : "none";
      var count = downloadCount();
      if (completeHint) {
        completeHint.textContent =
          count >= 2
            ? PAYLOAD.labels.completeReady
            : String(PAYLOAD.labels.completeHint || "{n}/2").replace(
                "{n}",
                String(count)
              ) +
              (PAYLOAD.labels.completeWaiting
                ? " — " + PAYLOAD.labels.completeWaiting
                : "");
        completeHint.style.color = count >= 2 ? "#3fb950" : "#9aa3b2";
      }
      if (completeButton) {
        completeButton.disabled = count < 2;
        completeButton.style.opacity = count < 2 ? "0.55" : "1";
        completeButton.style.cursor = count < 2 ? "default" : "pointer";
      }
      renderCharge();
      // The kiosk's own saved-page screen reads the same download state.
      if (typeof __autonomousRefresh === "function") __autonomousRefresh();
    };
    if (PAYLOAD.issued && !completeBanner) {
      completeBanner = document.createElement("div");
      completeBanner.id = "completeBanner";
      completeBanner.style.cssText =
        "position:fixed;top:10px;left:50%;transform:translateX(-50%);" +
        "z-index:2147483647;min-width:360px;max-width:90vw;padding:12px 16px;" +
        "background:#1e222a;border:1px solid #3a4250;border-radius:10px;" +
        "box-shadow:0 8px 26px rgba(0,0,0,.5);" +
        "font-family:system-ui,-apple-system,Segoe UI,sans-serif;color:#e8ecf3;";

      var completeTitle = document.createElement("div");
      completeTitle.textContent = PAYLOAD.labels.saved;
      completeTitle.style.cssText =
        "font-weight:700;color:#3fb950;margin-bottom:4px;";

      completeHint = document.createElement("div");
      completeHint.id = "completeHint";
      completeHint.style.cssText =
        "font-size:12px;color:#9aa3b2;margin-bottom:8px;";

      // What a walk-in collects, and how. An email policy or a broker request
      // shows neither (their price is not the worker's to read).
      if (PAYLOAD.mode === "walkin" || PAYLOAD.mode === "") {
        chargeBox = document.createElement("div");
        chargeBox.id = "chargeBox";
        chargeBox.style.cssText =
          "margin:2px 0 10px;padding-top:8px;border-top:1px solid #3a4250;";

        var chargeLabel = document.createElement("div");
        chargeLabel.textContent = PAYLOAD.labels.charge || "To charge";
        chargeLabel.style.cssText =
          "font-size:11px;color:#9aa3b2;text-transform:uppercase;" +
          "letter-spacing:.4px;";

        chargeAmount = document.createElement("div");
        chargeAmount.id = "chargeAmount";
        chargeAmount.style.cssText =
          "font-size:24px;font-weight:700;color:#e8ecf3;margin:2px 0;";

        chargeFee = document.createElement("div");
        chargeFee.id = "chargeFee";
        chargeFee.style.cssText = "font-size:11px;color:#9aa3b2;min-height:14px;";

        var payRow = document.createElement("div");
        payRow.style.cssText = "display:flex;gap:8px;margin-top:6px;";
        var makePayButton = function (id, text) {
          var button = document.createElement("button");
          button.id = id;
          button.type = "button";
          button.textContent = text;
          button.setAttribute("role", "radio");
          button.setAttribute("aria-checked", "false");
          button.style.cssText =
            "flex:1;padding:7px 10px;border:1px solid #3a4250;border-radius:999px;" +
            "background:transparent;color:#e8ecf3;font-size:13px;font-weight:600;" +
            "cursor:pointer;";
          return button;
        };
        payCash = makePayButton("payCash", PAYLOAD.labels.cash || "Cash");
        payCard = makePayButton("payCard", PAYLOAD.labels.card || "Card");
        payCash.addEventListener("click", function () {
          choosePayment("Cash");
        });
        payCard.addEventListener("click", function () {
          choosePayment("Card");
        });
        payRow.appendChild(payCash);
        payRow.appendChild(payCard);

        chargeBox.appendChild(chargeLabel);
        chargeBox.appendChild(chargeAmount);
        chargeBox.appendChild(chargeFee);
        chargeBox.appendChild(payRow);
        completeBanner.appendChild(chargeBox);
      }

      completeButton = document.createElement("button");
      completeButton.id = "completeButton";
      completeButton.type = "button";
      completeButton.textContent = PAYLOAD.labels.complete;
      completeButton.style.cssText =
        "width:100%;padding:10px 14px;background:#2ea043;color:#fff;border:none;" +
        "border-radius:6px;font-size:14px;font-weight:700;cursor:pointer;";
      completeButton.addEventListener("click", function () {
        if (downloadCount() < 2) return;
        if (window.bulinsBridge && typeof window.bulinsBridge.complete === "function") {
          try {
            window.bulinsBridge.complete(paymentChoice);
          } catch (e) {}
        }
      });

      completeBanner.appendChild(completeTitle);
      completeBanner.appendChild(completeHint);
      completeBanner.appendChild(completeButton);
      shadow.appendChild(completeBanner);
    }

    // The two "ФАЙЛ ЗА ПРИНТИРАНЕ" links on the saved page are the policy and
    // the payment slip. The worker often forgets them, so the app asks for both
    // as soon as the page is here; the button still waits for the files to
    // really arrive (the live download state).
    var requestedLinks = shadow.__insuranceDownloadLinks || {};
    shadow.__insuranceDownloadLinks = requestedLinks;
    var requestPrintLinks = function () {
      if (!PAYLOAD.issued) return 0;
      if (!window.bulinsBridge || typeof window.bulinsBridge.download !== "function") {
        return 0;
      }
      var anchors = document.querySelectorAll ? document.querySelectorAll("a") : [];
      var asked = 0;
      for (var i = 0; i < anchors.length; i += 1) {
        var anchor = anchors[i];
        var title = "";
        try {
          title = anchor.getAttribute ? anchor.getAttribute("title") || "" : "";
        } catch (e) {
          title = "";
        }
        var text = norm((anchor.innerText || anchor.textContent || "") + " " + title);
        if (text.indexOf("принтиране") === -1 && text.indexOf("print") === -1) {
          continue;
        }
        var href = String(anchor.href || "");
        if (!/^https?:/i.test(href) || requestedLinks[href]) continue;
        requestedLinks[href] = true;
        try {
          window.bulinsBridge.download(href);
        } catch (e) {}
        asked += 1;
      }
      return asked;
    };
    if (PAYLOAD.issued) {
      requestPrintLinks();
      // The page may draw the links a moment after the document is ready.
      var linkTries = 0;
      var linkTimer = setInterval(function () {
        linkTries += 1;
        requestPrintLinks();
        if (linkTries >= 8) clearInterval(linkTimer);
      }, 700);
    }

    renderComplete();
    if (window.bulinsBridge && typeof window.bulinsBridge.onDownloads === "function") {
      try {
        window.bulinsBridge.onDownloads(function (state) {
          downloadState.policy = Boolean(state && state.policy);
          downloadState.invoice = Boolean(state && state.invoice);
          renderComplete();
        });
      } catch (e) {}
    }

    // What the worker typed on an earlier page comes first: it is newer than
    // the form's copy for the same field, and runFill only touches what is
    // still empty afterwards. A page showing the portal's .NET error is left
    // completely alone.
    if (PAYLOAD.ready && !checkPageError()) {
      applyRemembered();
      applyAutoLogin();
      applyRememberMe();
      if ((PAYLOAD.fill || PAYLOAD.scan) && !state.cleared && !PAYLOAD.issued) {
        runFill();
      } else {
        refreshRows();
      }
      applyVehicleDefaults();
      applySuggestionPickers();
      if (PAYLOAD.autoLoginFailed) clearAutoLoginFields();
    } else if (!PAYLOAD.ready) {
      if (PAYLOAD.fill) runFill();
      else refreshRows();
    }

    // ------------------------------------------------------------------
    // Autonomous (kiosk) mode: our own touch wizard drawn over the portal
    // ------------------------------------------------------------------
    // The portal page stays underneath, untouched: its own validation,
    // postbacks and issuing still run. This layer is the only thing the
    // customer sees - big touch controls that proxy the portal's real inputs,
    // an on-screen keyboard in the bottom half of the screen for typing, and
    // large Back / Next / Issue buttons that click the portal's own arrows and
    // save control. Everything here is gated on PAYLOAD.autonomous, so every
    // other flow keeps the worker's overlay unchanged.
    var __autonomousRefresh = null;
    if (PAYLOAD.autonomous === true) {
      // When this document's form was first handed over as ready (the
      // did-finish-load pass, or the first complete pass of the same
      // document): the settle veil below counts from here. The state record is
      // the shadow host's own, shared by the passes of one document.
      if (PAYLOAD.ready === true && !state.readyAt) state.readyAt = Date.now();
      var autoHidePageChrome = function () {
        try {
          var pageStyle = document.getElementById("__insurance_auto_page_css__");
          if (!pageStyle) {
            pageStyle = document.createElement("style");
            pageStyle.id = "__insurance_auto_page_css__";
            pageStyle.textContent =
              "html,body{overflow:hidden!important;background:#1e222a!important;}" +
              "html,body,body *{scrollbar-width:none!important;}" +
              "html::-webkit-scrollbar,body::-webkit-scrollbar," +
              "html *::-webkit-scrollbar,body *::-webkit-scrollbar{display:none!important;width:0!important;height:0!important;}";
            (document.head || document.documentElement).appendChild(pageStyle);
          }
          [document.documentElement, document.body].forEach(function (node) {
            if (!node || !node.style) return;
            if (typeof node.style.setProperty === "function") {
              node.style.setProperty("overflow", "hidden", "important");
              node.style.setProperty("background", "#1e222a", "important");
            } else {
              node.style.overflow = "hidden";
              node.style.background = "#1e222a";
            }
          });
        } catch (e) {}
      };
      autoHidePageChrome();
      // Same thin rounded scrollbars as the employee app (renderer/app.css),
      // scoped to the overlay's shadow tree. The standard scrollbar properties
      // are reset to their initial (auto) values so the portal's inherited ones
      // can never disable the -webkit- pill styling.
      var AUTO_CSS = [
        "*{box-sizing:border-box;}",
        ".auto-shell,.auto-shell *{scrollbar-width:initial;scrollbar-color:initial;}",
        ".auto-shell::-webkit-scrollbar,.auto-shell ::-webkit-scrollbar{width:12px;height:12px;}",
        ".auto-shell::-webkit-scrollbar-track,.auto-shell ::-webkit-scrollbar-track,",
        ".auto-shell::-webkit-scrollbar-corner,.auto-shell ::-webkit-scrollbar-corner{background:transparent;}",
        ".auto-shell::-webkit-scrollbar-button,.auto-shell ::-webkit-scrollbar-button{display:none;width:0;height:0;}",
        ".auto-shell::-webkit-scrollbar-thumb,.auto-shell ::-webkit-scrollbar-thumb{background-color:rgba(154,163,178,.28);",
        "background-clip:content-box;border:3px solid transparent;border-radius:999px;}",
        ".auto-shell::-webkit-scrollbar-thumb:hover,.auto-shell ::-webkit-scrollbar-thumb:hover{background-color:rgba(154,163,178,.5);}",
        ".auto-shell::-webkit-scrollbar-thumb:active,.auto-shell ::-webkit-scrollbar-thumb:active{background-color:rgba(79,140,255,.55);}",
        // While a portal step is running (our click on the portal's arrow, a
        // postback) and while a freshly loaded page is not ready yet, the shell
        // keeps its dark veil with a spinner over it: the customer never sees
        // the old/empty cards flash between steps.
        ".auto-shell.auto-nav-busy::after,.auto-shell.auto-waiting::after,.auto-shell.auto-settling::after{content:'';position:fixed;left:0;top:0;right:0;bottom:0;",
        "background:#1e222a;z-index:2147483630;}",
        ".auto-busy{position:fixed;left:0;top:0;right:0;bottom:0;z-index:2147483631;display:none;",
        "flex-direction:column;align-items:center;justify-content:center;gap:16px;pointer-events:none;}",
        ".auto-shell.auto-nav-busy .auto-busy,.auto-shell.auto-waiting .auto-busy,.auto-shell.auto-settling .auto-busy{display:flex;}",
        ".auto-busy-text{font-size:18px;color:#c7cfdb;}",
        // The header stays above the veil and the spinner: its step name, language
        // switches and the cancel button are the wizard's own, never the portal's,
        // and the customer can always cancel while a page is loading.
        ".auto-shell{position:fixed;left:0;top:0;right:0;bottom:0;z-index:2147483600;display:flex;",
        "flex-direction:column;background:#1e222a;color:#e8ecf3;",
        "font-family:'Segoe UI',system-ui,-apple-system,sans-serif;}",
        // The wizard is ONE scrolling page: the header, the cards and the
        // Back / Next bar all live in this scroll area, so the step buttons sit
        // at the bottom of the page, in normal flow - never pinned (sticky or
        // fixed) over the cards. Only the overlays (the spinner veil, the
        // cancel confirmation, the picker and the calendar sheets) stay on the
        // fixed shell itself, so they always cover the whole screen.
        ".auto-scroll{position:absolute;left:0;top:0;right:0;bottom:0;overflow-y:auto;overflow-x:hidden;",
        "display:flex;flex-direction:column;}",
        ".auto-top{position:relative;z-index:2147483632;flex:0 0 auto;display:flex;align-items:center;justify-content:space-between;gap:14px;padding:14px 22px;",
        "background:#2a303b;border-bottom:1px solid #3a4250;}",
        ".auto-step{font-size:22px;font-weight:700;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}",
        ".auto-top-right{display:flex;align-items:center;gap:14px;flex:0 0 auto;}",
        ".auto-brand{font-size:12px;color:#9aa3b2;letter-spacing:.5px;text-transform:uppercase;}",
        ".auto-lang-switch{display:inline-flex;gap:6px;}",
        ".auto-lang-btn{min-height:42px;min-width:56px;padding:6px 12px;border-radius:10px;border:1px solid #3a4250;",
        "background:#1b2029;color:#c7cfdb;font-size:15px;font-weight:700;cursor:pointer;touch-action:manipulation;}",
        ".auto-lang-btn.active{background:#4f8cff;border-color:#4f8cff;color:#fff;}",
        ".auto-body{flex:1 0 auto;min-height:0;padding:20px 22px;}",
        ".auto-fields{display:flex;flex-direction:column;gap:14px;max-width:1100px;margin:0 auto;width:100%;}",
        // The required-fields notice (above the step buttons) and the red
        // outline on the cards whose required value is still missing.
        ".auto-notice{flex:0 0 auto;padding:12px 22px;background:#3a2020;border-top:1px solid #e5534b;color:#ffb4af;",
        "font-size:17px;font-weight:700;line-height:1.35;}",
        // A value the scan marked suspicious (the OCR plate disagreed with the
        // certificate's QR code, or a field did not look like its kind): a light
        // orange border, never the red of a missing required field.
        ".auto-card.auto-suspect .auto-input,.auto-card.auto-suspect .auto-pick,",
        ".auto-card.auto-suspect .auto-check,.auto-card.auto-suspect .auto-option-btn{",
        "border-color:#d29922;box-shadow:0 0 0 3px rgba(210,153,34,.28);}",
        ".auto-card.auto-missing .auto-input,.auto-card.auto-missing .auto-pick,.auto-card.auto-missing .auto-check,",
        ".auto-card.auto-missing .auto-option-btn{",
        "border-color:#e5534b;box-shadow:0 0 0 3px rgba(229,83,75,.28);}",
        ".auto-card{display:flex;flex-direction:column;gap:6px;}",
        ".auto-card-label{font-size:15px;font-weight:600;color:#c7cfdb;}",
        // An empty field that still needs a value (the fill pass is on its way,
        // or it is empty and the portal marks it required / the visit holds a
        // value that never arrived): the border pulses, so the box never looks
        // settled while it still waits. Tapping into the field pauses the pulse
        // (.auto-await-paused, the accent border stays) and leaving it resumes
        // the pulse while the value is still missing.
        ".auto-card.auto-awaiting .auto-input,.auto-card.auto-awaiting .auto-pick,",
        ".auto-card.auto-awaiting .auto-option-btn{",
        "border-color:#3f5578;animation:auto-await-border 1300ms ease-in-out infinite;}",
        ".auto-card.auto-awaiting.auto-await-paused .auto-input,",
        ".auto-card.auto-awaiting.auto-await-paused .auto-pick,",
        ".auto-card.auto-awaiting.auto-await-paused .auto-option-btn{",
        "animation:none;border-color:#4f8cff;box-shadow:0 0 0 3px rgba(79,140,255,.25);}",
        // The pulse is a border colour only. It used to animate a soft ring
        // (box-shadow) as well, and that ring had to be re-rasterized on every
        // frame for every waiting card - dozens of them right after the form
        // loaded - which made the page stutter while it was scrolled. The ring
        // stays for the paused (focused) field, where it is painted once.
        "@keyframes auto-await-border{0%,100%{border-color:#3f5578;}",
        "50%{border-color:#4f8cff;}}",
        // A scroll of the wizard's page pauses the pulse altogether (the shell
        // carries .auto-scrolling while the page moves, see autoBuildShell), so
        // the scroll never competes with a repaint per waiting card.
        ".auto-shell.auto-scrolling .auto-card.auto-awaiting .auto-input,",
        ".auto-shell.auto-scrolling .auto-card.auto-awaiting .auto-pick,",
        ".auto-shell.auto-scrolling .auto-card.auto-awaiting .auto-option-btn{",
        "animation-play-state:paused;}",
        ".auto-input-row{display:flex;align-items:stretch;gap:10px;width:100%;}",
        ".auto-clear{flex:0 0 62px;min-height:56px;display:flex;align-items:center;justify-content:center;",
        "border-radius:12px;border:1px solid #3a4250;background:#2a313d;color:#e8ecf3;font-size:32px;",
        "font-weight:700;line-height:1;cursor:pointer;touch-action:manipulation;padding:0;}",
        ".auto-clear:active{background:#3d4757;}",
        ".auto-date-btn{flex:0 0 62px;min-height:56px;display:flex;align-items:center;justify-content:center;",
        "border-radius:12px;border:1px solid #3a4250;background:#2a313d;color:#e8ecf3;font-size:26px;",
        "line-height:1;cursor:pointer;touch-action:manipulation;padding:0;}",
        ".auto-date-btn:active{background:#3d4757;}",
        ".auto-input{flex:1;min-width:0;width:100%;min-height:56px;font-size:20px;padding:12px 14px;background:#1b2029;",
        "color:#e8ecf3;border:1px solid #3a4250;border-radius:12px;outline:none;}",
        "textarea.auto-input{min-height:110px;resize:vertical;}",
        ".auto-input:focus{border-color:#4f8cff;box-shadow:0 0 0 3px rgba(79,140,255,.25);}",
        ".auto-pick{width:100%;min-height:56px;display:flex;align-items:center;justify-content:space-between;",
        "text-align:left;font-size:20px;padding:12px 14px;background:#1b2029;color:#e8ecf3;",
        "border:1px solid #3a4250;border-radius:12px;cursor:pointer;}",
        ".auto-pick::after{content:'▾';color:#9aa3b2;font-size:18px;margin-left:10px;}",
        ".auto-pick-value{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}",
        ".auto-pick.auto-empty .auto-pick-value{color:#6b7688;}",
        // A short fixed list (the period: 1 month / 3 months / 15 days) is a row
        // of big touch buttons the customer picks in ONE tap - never a dropdown
        // that has to be opened first.
        ".auto-options{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:10px;width:100%;}",
        ".auto-option-btn{min-height:60px;display:flex;align-items:center;justify-content:center;",
        "text-align:center;padding:10px 14px;border-radius:12px;border:1px solid #3a4250;background:#1b2029;",
        "color:#e8ecf3;font-size:19px;font-weight:600;line-height:1.25;cursor:pointer;touch-action:manipulation;}",
        ".auto-option-btn:active{background:#2a313d;}",
        ".auto-option-btn.selected{border-color:#4f8cff;background:rgba(79,140,255,.16);color:#fff;font-weight:700;}",
        ".auto-check{display:flex;align-items:center;gap:14px;min-height:56px;padding:10px 14px;",
        "background:#232a35;border:1px solid #3a4250;border-radius:12px;cursor:pointer;font-size:18px;}",
        ".auto-check input{width:28px;height:28px;accent-color:#4f8cff;margin:0;}",
        ".auto-hint{font-size:16px;color:#9aa3b2;text-align:center;padding:10px 0;}",
        ".auto-choice{display:flex;flex-direction:column;gap:16px;max-width:1100px;margin:0 auto;width:100%;}",
        ".auto-choice-title{font-size:28px;font-weight:800;text-align:center;margin-top:10px;}",
        ".auto-choice-hint{font-size:17px;color:#9aa3b2;text-align:center;margin-bottom:8px;}",
        ".auto-lang-choices{display:flex;flex-direction:column;gap:16px;align-items:stretch;max-width:620px;",
        "margin:20px auto 0;width:100%;}",
        ".auto-lang-choice{min-height:92px;display:flex;align-items:center;justify-content:center;gap:16px;",
        "font-size:26px;font-weight:700;border-radius:16px;border:1px solid #3a4250;background:#1b2029;",
        "color:#e8ecf3;cursor:pointer;touch-action:manipulation;}",
        ".auto-lang-choice:active{background:#2a313d;}",
        ".auto-lang-choice.selected{border-color:#4f8cff;background:rgba(79,140,255,.16);}",
        ".auto-choice-flag{width:44px;height:32px;object-fit:cover;border-radius:4px;flex:0 0 auto;border:1px solid #3a4250;}",
        ".auto-country-list{display:flex;flex-direction:column;gap:10px;max-width:1100px;margin:0 auto;width:100%;}",
        ".auto-country-item{min-height:60px;display:flex;align-items:center;gap:16px;padding:10px 16px;",
        "border-radius:12px;border:1px solid #3a4250;background:#1b2029;color:#e8ecf3;font-size:20px;",
        "text-align:left;cursor:pointer;touch-action:manipulation;}",
        ".auto-country-item:active{background:#2a313d;}",
        ".auto-country-item.selected{border-color:#4f8cff;background:rgba(79,140,255,.16);}",
        ".auto-country-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}",
        // The step buttons close the page: the last thing in the scroll area,
        // never a pinned bar over the form.
        ".auto-nav{flex:0 0 auto;display:flex;align-items:center;gap:14px;padding:14px 22px;background:#2a303b;",
        "border-top:1px solid #3a4250;}",
        ".auto-btn{flex:1;min-height:68px;display:flex;align-items:center;justify-content:center;gap:10px;",
        "font-size:22px;font-weight:700;border-radius:14px;border:1px solid #3a4250;background:#3a4250;",
        "color:#e8ecf3;cursor:pointer;touch-action:manipulation;}",
        ".auto-btn:active{transform:scale(.98);}",
        ".auto-btn-primary{background:#4f8cff;border-color:#4f8cff;color:#fff;}",
        ".auto-btn-issue{background:#2b5aa7;border-color:#2b5aa7;color:#fff;}",
        ".auto-btn[disabled]{opacity:.45;cursor:default;}",
        ".auto-btn-icon{font-size:26px;line-height:1;}",
        ".auto-cancel-btn{display:inline-flex;align-items:center;gap:8px;min-height:42px;",
        "padding:6px 14px;border-radius:10px;border:1px solid #5a3a3a;background:#3a2424;",
        "color:#ffb4af;font-size:15px;font-weight:700;cursor:pointer;touch-action:manipulation;}",
        ".auto-cancel-btn:active{background:#4a2b2b;}",
        ".auto-btn-danger{background:#b3402f;border-color:#b3402f;color:#fff;}",
        ".auto-confirm{position:absolute;left:0;top:0;right:0;bottom:0;z-index:2147483647;",
        "background:rgba(10,13,18,.72);display:flex;align-items:center;justify-content:center;padding:24px;}",
        ".auto-confirm-card{width:min(620px,94vw);display:flex;flex-direction:column;gap:14px;",
        "padding:26px;border-radius:18px;border:1px solid #3a4250;background:#272d38;text-align:center;",
        "box-shadow:0 18px 50px rgba(0,0,0,.45);}",
        ".auto-confirm-title{font-size:26px;font-weight:800;}",
        ".auto-confirm-hint{font-size:18px;line-height:1.4;color:#c7cfdb;}",
        ".auto-confirm-actions{display:flex;gap:14px;margin-top:6px;}",
        ".auto-hidden{display:none !important;}"
      ].join("");
      AUTO_CSS += [
        ".auto-saved{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;",
        "gap:14px;padding:24px;text-align:center;}",
        ".auto-saved-title{font-size:34px;font-weight:800;color:#3fb950;}",
        ".auto-saved-amount{font-size:44px;font-weight:800;}",
        ".auto-saved-fee{font-size:16px;color:#9aa3b2;}",
        ".auto-saved-hint{font-size:20px;color:#c7cfdb;}",
        ".auto-payrow{display:flex;gap:14px;width:min(620px,92%);}",
        ".auto-payrow .auto-btn{flex:1;}",
        ".auto-pay-selected{background:#4f8cff !important;border-color:#4f8cff !important;color:#fff !important;}",
        ".auto-prep{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:18px;}",
        ".auto-spinner{width:64px;height:64px;border-radius:50%;border:6px solid #3a4250;",
        "border-top-color:#4f8cff;animation:auto-spin 900ms linear infinite;}",
        "@keyframes auto-spin{to{transform:rotate(360deg);}}",
        // The select picker and the calendar are sheets over the wizard. They
        // sit inside the shell (position:absolute over the fixed full-screen
        // shell, NOT position:fixed with vh units of their own): the portal page
        // under us may zoom or scroll its own document, and a fixed box or a
        // 70vh panel measured against that document came out below the visible
        // screen with its bottom cut off. Inside the shell the sheet is exactly
        // the screen the customer sees, the panel is at most the box's own
        // height and it keeps a margin from every edge (bottom included). The
        // panel is centred in the box, so a short list sits in the middle of
        // the screen instead of hugging the bottom of the page.
        ".auto-pick-box{position:absolute;left:0;top:0;right:0;bottom:0;z-index:2147483647;",
        "background:rgba(10,13,18,.72);display:flex;align-items:center;justify-content:center;",
        "padding:16px;box-sizing:border-box;}",
        ".auto-pick-panel{width:min(760px,100%);max-height:100%;background:#272d38;border:1px solid #3a4250;",
        "border-radius:16px;display:flex;flex-direction:column;overflow:hidden;}",
        ".auto-pick-head{flex:0 0 auto;padding:14px 18px;font-size:18px;font-weight:700;border-bottom:1px solid #3a4250;",
        "display:flex;justify-content:space-between;align-items:center;gap:12px;}",
        ".auto-pick-panel .auto-input-row{flex:0 0 auto;padding:10px 12px 0;}",
        ".auto-pick-search{min-height:48px;font-size:18px;}",
        ".auto-pick-panel .auto-clear{flex:0 0 52px;min-height:48px;font-size:26px;}",
        ".auto-pick-list{flex:1 1 auto;min-height:0;overflow-y:auto;padding:8px;display:flex;flex-direction:column;gap:8px;}",
        ".auto-pick-item{min-height:56px;padding:12px 16px;font-size:19px;text-align:left;border-radius:10px;",
        "border:1px solid #3a4250;background:#1b2029;color:#e8ecf3;cursor:pointer;}",
        ".auto-pick-item.selected{border-color:#4f8cff;background:rgba(79,140,255,.16);}",
        ".auto-pick-close{background:transparent;border:1px solid #3a4250;color:#e8ecf3;border-radius:8px;",
        "min-height:44px;padding:6px 14px;font-size:16px;cursor:pointer;}",
        ".auto-date-nav{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 14px 0;}",
        ".auto-date-nav button{min-width:52px;min-height:48px;border-radius:10px;border:1px solid #3a4250;",
        "background:#1b2029;color:#e8ecf3;font-size:26px;cursor:pointer;touch-action:manipulation;}",
        ".auto-date-month{flex:1;text-align:center;font-size:19px;font-weight:700;}",
        ".auto-date-week,.auto-date-grid{display:grid;grid-template-columns:repeat(7,1fr);gap:6px;padding:8px 12px 0;}",
        ".auto-date-week span{text-align:center;font-size:13px;color:#9aa3b2;}",
        ".auto-date-day{min-height:52px;border-radius:10px;border:1px solid #3a4250;background:#1b2029;",
        "color:#e8ecf3;font-size:18px;cursor:pointer;touch-action:manipulation;}",
        ".auto-date-day.out{color:#6b7688;}",
        ".auto-date-day.today{border-color:#4f8cff;}",
        ".auto-date-day.selected{background:#4f8cff;border-color:#4f8cff;color:#fff;font-weight:700;}",
        ".auto-date-foot{display:flex;gap:10px;padding:10px 12px 12px;}",
        ".auto-date-foot button{flex:1;min-height:52px;border-radius:10px;border:1px solid #3a4250;",
        "background:#1b2029;color:#e8ecf3;font-size:18px;cursor:pointer;touch-action:manipulation;}",
        // A short screen: the calendar scrolls inside its card instead of
        // clipping the day grid or the Today / Clear row at the bottom.
        ".auto-date-panel{overflow-y:auto;}"
      ].join("");
      var autoShell = null;
      var autoTopStep = null;
      var autoBrandNode = null;
      var autoLangSwitch = null;
      var autoBody = null;
      var autoLangBox = null;
      var autoCountryBox = null;
      var autoCountrySearch = null;
      var autoCountryList = null;
      var autoFieldsBox = null;
      var autoSavedBox = null;
      var autoPrepBox = null;
      var autoPrepText = null;
      var autoBusyBox = null;
      var autoBusyText = null;
      var autoNavBar = null;
      var autoPrevBtn = null;
      var autoNextBtn = null;
      var autoIssueBtn = null;
      var autoCancelBtn = null;
      var autoCancelText = null;
      var autoConfirmBox = null;
      var autoConfirmTitle = null;
      var autoConfirmHint = null;
      var autoConfirmKeep = null;
      var autoConfirmYes = null;
      var autoPickBox = null;
      var autoDateBox = null;
      var autoNotice = null;
      var autoPage = null;
      var autoPageStage = "";
      var autoCards = [];
      var autoSignature = "";
      var autoBusy = false;
      var autoCountries = null;
      var autoCountrySortLang = "";
      var autoCountryLookup = null;
      var autoCountryDisplay = {};
      // A finished page is not handed to the customer the instant it loads.
      // The fill pass is still typing its values (and retrying a few times for
      // the lists the portal draws late), the portal's own scripts are still
      // working and the wizard's passes run right after the page became ready -
      // all of it in the same second or two the customer starts scrolling the
      // freshly drawn form, which is what made that scroll stutter. The dark
      // veil (and its spinner, the .auto-settling class) stays up instead until
      // the page has settled: at least AUTO_SETTLE_MS after it became ready,
      // and while the fill pass still has values to type - never longer than
      // AUTO_SETTLE_MAX_MS, so a page that never settles still shows its form.
      var AUTO_SETTLE_MS = 1800;
      var AUTO_SETTLE_MAX_MS = 3200;
      var autoSettleTimer = null;
      // A ready portal page with no controls at all - the menu / redirect hop
      // after the automatic login, or the portal's own confirm page that carries
      // nothing but its "Запиши" save button - keeps the preparing veil for this
      // long (see autoRefresh). The portal does not change such a page any more
      // and the fill pass has nothing to type, so nothing else would ever touch
      // it again: the veil has to come off by itself when the window ends
      // (autoWaitTimer), or the kiosk sits on "Preparing…" for ever with no Next
      // step button (the portal's own confirm step was never reached that way).
      var AUTO_NO_CONTROLS_MS = 4000;
      var autoWaitTimer = null;
      var autoSettling = function () {
        if (!state.readyAt) return false;
        var held = Date.now() - state.readyAt;
        if (held >= AUTO_SETTLE_MAX_MS) return false;
        if (held < AUTO_SETTLE_MS) return true;
        return state.fillSettled === false;
      };

      // The wizard's own words, in the three languages the customer chooses
      // between at the start. Every label follows the chosen language.
      var AUTO_TEXT = {
        tr: {
          brand: "Self Servis",
          stepLang: "Dil Seçimi",
          stepCountry: "Ülke Seçimi",
          stepClient: "Müşteri Bilgileri",
          stepVehicle: "Araç Bilgileri",
          stepPolicy: "Poliçe",
          stepGeneric: "Sınır Sigortası",
          next: "İleri",
          nextStep: "Sonraki Adım",
          back: "Geri",
          saving: "Kaydediliyor…",
          issuing: "Poliçe düzenleniyor…",
          preparing: "Hazırlanıyor…",
          loading: "Yükleniyor…",
          savedTitle: "Poliçe kaydedildi",
          savedHint: "Belgeleriniz yazdırılıyor…",
          savedWaiting: "PDF indiriliyor: {n}/2",
          done: "Tamam",
          pickTitle: "Seçin",
          unavailable: "Lütfen bir görevliye başvurun",
          emptyPage: "Bu sayfada doldurulacak alan yok",
          requiredField: "{field} zorunludur",
          requiredFields: "{fields} zorunludur",
          requiredMissing: "Lütfen zorunlu alanları doldurun",
          nonTurk: "Türk değil (+5 €)",
          cash: "Nakit",
          card: "Kart",
          cardFee: "+2 € kart ücreti dahil",
          langTitle: "Dil Seçimi",
          langHint: "Formu kullanacağınız dili seçin",
          countryTitle: "Ülke Seçimi",
          countryHint: "Türkiye varsayılan olarak seçilidir",
          countrySearch: "Ülke ara...",
          noCountry: "Ülke bulunamadı",
          clear: "Temizle",
          field: "Alan",
          choose: "Seçin",
          chooseOther: "Diğer (kendim yazacağım)",
          chooseMakeFirst: "Önce marka seçin",
          noOptions: "Seçenek yok",
          pickSearch: "Ara...",
          pickNoMatch: "Sonuç bulunamadı",
          pickDate: "Tarih Seç",
          today: "Bugün",
          prevMonth: "Önceki Ay",
          nextMonth: "Sonraki Ay",
          cancel: "Vazgeç",
          cancelTitle: "Baştan başlamak istiyor musunuz?",
          cancelHint: "İşlem iptal edilecek ve ilk ekrana dönülecek.",
          cancelKeep: "Hayır, devam et",
          cancelYes: "Evet, baştan başla"
        },
        en: {
          brand: "Self-service",
          stepLang: "Language",
          stepCountry: "Select country",
          stepClient: "Client details",
          stepVehicle: "Vehicle",
          stepPolicy: "Policy",
          stepGeneric: "Border insurance",
          next: "Next",
          nextStep: "Next step",
          back: "Back",
          saving: "Saving…",
          issuing: "Issuing your policy…",
          preparing: "Preparing…",
          loading: "Loading…",
          savedTitle: "Policy saved",
          savedHint: "Printing your documents…",
          savedWaiting: "Downloading PDFs: {n}/2",
          done: "Done",
          pickTitle: "Choose",
          unavailable: "Please ask an employee",
          emptyPage: "No fields to fill on this page",
          requiredField: "{field} is required",
          requiredFields: "{fields} are required",
          requiredMissing: "Please fill in the required fields",
          nonTurk: "Non-Turk (+5 €)",
          cash: "Cash",
          card: "Card",
          cardFee: "includes +2 € card fee",
          langTitle: "Language",
          langHint: "Choose the language for this form",
          countryTitle: "Select country",
          countryHint: "Turkey is selected by default",
          countrySearch: "Search country...",
          noCountry: "No country found",
          clear: "Clear",
          field: "Field",
          choose: "Choose",
          chooseOther: "Another (I'll type it in myself)",
          chooseMakeFirst: "Choose make first",
          noOptions: "No options",
          pickSearch: "Search...",
          pickNoMatch: "No matches",
          pickDate: "Choose date",
          today: "Today",
          prevMonth: "Previous month",
          nextMonth: "Next month",
          cancel: "Cancel",
          cancelTitle: "Start over?",
          cancelHint:
            "The current process will be cancelled and you will return to the first screen.",
          cancelKeep: "No, continue",
          cancelYes: "Yes, start over"
        },
        bg: {
          brand: "Самообслужване",
          stepLang: "Избор на език",
          stepCountry: "Избор на държава",
          stepClient: "Данни на клиента",
          stepVehicle: "Данни на МПС",
          stepPolicy: "Полица",
          stepGeneric: "Гранична застраховка",
          next: "Напред",
          nextStep: "Следваща стъпка",
          back: "Назад",
          saving: "Запазване…",
          issuing: "Издаване на полицата…",
          preparing: "Подготовка…",
          loading: "Зареждане…",
          savedTitle: "Полицата е запазена",
          savedHint: "Документите ви се отпечатват…",
          savedWaiting: "Изтегляне на PDF: {n}/2",
          done: "Готово",
          pickTitle: "Изберете",
          unavailable: "Моля, обърнете се към служител",
          emptyPage: "Няма полета за попълване на тази страница",
          requiredField: "{field} е задължително поле",
          requiredFields: "{fields} са задължителни полета",
          requiredMissing: "Моля, попълнете задължителните полета",
          nonTurk: "Не турчин (+5 €)",
          cash: "В брой",
          card: "Карта",
          cardFee: "включва +2 € такса за карта",
          langTitle: "Избор на език",
          langHint: "Изберете езика за този формуляр",
          countryTitle: "Избор на държава",
          countryHint: "По подразбиране е избрана Турция",
          countrySearch: "Търсене на държава...",
          noCountry: "Няма намерена държава",
          clear: "Изчисти",
          field: "Поле",
          choose: "Изберете",
          chooseOther: "Друга (ще я напиша сам)",
          chooseMakeFirst: "Първо изберете марка",
          noOptions: "Няма опции",
          pickSearch: "Търсене...",
          pickNoMatch: "Няма резултати",
          pickDate: "Изберете дата",
          today: "Днес",
          prevMonth: "Предишен месец",
          nextMonth: "Следващ месец",
          cancel: "Отказ",
          cancelTitle: "Да започнем ли отначало?",
          cancelHint: "Текущият процес ще бъде отменен и ще се върнете към първия екран.",
          cancelKeep: "Не, продължи",
          cancelYes: "Да, отначало"
        }
      };
      // The portal's own field names/labels are Bulgarian. The wizard shows
      // these translations instead, keyed by the control's stable portal name
      // or the app's own target key (the same targets the fill pass uses).
      var AUTO_FIELD_TEXT = {
        tr: {
          clientName: "Ad Soyad",
          clientAddress: "Adres",
          country: "Ülke",
          policyNumber: "Poliçe No",
          blancNumber: "Blanko No",
          blancSeries: "Seri",
          startDate: "Başlangıç Tarihi",
          startHour: "Başlangıç Saati (saat)",
          startMinute: "Başlangıç Dakikası",
          endDate: "Bitiş Tarihi",
          duration: "Süre",
          carNumber: "Plaka (DKN)",
          registrationNumber: "Tescil Belgesi No",
          vin: "Şasi No (VIN)",
          dknValidStart: "Plaka Geçerlilik Başlangıcı",
          dknValidEnd: "Plaka Geçerlilik Bitişi",
          vehicleKind: "Araç Cinsi",
          typeVolume: "Araç Tipi (Hacim/Tonaj/Koltuk)",
          payload: "Taşıma Kapasitesi (F.1 - G, kg)",
          coupe: "Kasa Tipi",
          seats: "Koltuk Sayısı",
          doors: "Kapı Sayısı",
          alarm: "Alarm",
          immobilizer: "İmmobilizer",
          rightWheel: "Sağ direksiyon (direksiyon sağda)",
          make: "Marka",
          otherMark: "Diğer Marka",
          model: "Model",
          otherModel: "Diğer Model",
          modelYear: "Model Yılı",
          colour: "Renk",
          registrationDate: "İlk Tescil Tarihi",
          purpose: "Kullanım Amacı",
          vehicleClass: "Araç Sınıfı",
          fuel: "Yakıt",
          engineCapacity: "Motor Hacmi",
          power: "Motor Gücü (KW)",
          engineNumber: "Motor No",
          currency: "Döviz",
          declaration: "Beyan",
          consent: "Onay",
          ggoBonus: "GGO Bonusu"
        },
        en: {
          clientName: "Full name",
          clientAddress: "Address",
          country: "Country",
          policyNumber: "Policy number",
          blancNumber: "Blank number",
          blancSeries: "Series",
          startDate: "Start date",
          // The policy page puts the starting hour and minute beside the
          // start date, all three carrying the start words: the hour is asked
          // as its own field and the minute is never asked (AUTO_SKIP_KEYS).
          startHour: "Starting time (hours)",
          startMinute: "Starting time (minutes)",
          endDate: "End date",
          duration: "Duration",
          carNumber: "Plate (DKN)",
          registrationNumber: "Registration certificate no.",
          vin: "VIN",
          dknValidStart: "Plate valid from",
          dknValidEnd: "Plate valid to",
          vehicleKind: "Vehicle kind",
          typeVolume: "Vehicle type (volume/tonnage/seats)",
          payload: "Payload capacity (F.1 - G, kg)",
          coupe: "Body type",
          seats: "Number of seats",
          doors: "Number of doors",
          alarm: "Alarm",
          immobilizer: "Immobilizer",
          rightWheel: "Right-hand drive (steering wheel on the right)",
          make: "Make",
          otherMark: "Other brand",
          model: "Model",
          otherModel: "Other model",
          modelYear: "Model year",
          colour: "Colour",
          registrationDate: "First registration date",
          purpose: "Purpose",
          vehicleClass: "Vehicle class",
          fuel: "Fuel",
          engineCapacity: "Engine capacity",
          power: "Power (kW)",
          engineNumber: "Engine number",
          currency: "Currency",
          declaration: "Declaration",
          consent: "Consent",
          ggoBonus: "GGO Bonus"
        },
        bg: {
          clientName: "Име и фамилия",
          clientAddress: "Адрес",
          country: "Държава",
          policyNumber: "Номер на полица",
          blancNumber: "Номер на бланка",
          blancSeries: "Серия",
          startDate: "Начална дата",
          startHour: "Начален час (часове)",
          startMinute: "Начална минута",
          endDate: "Крайна дата",
          duration: "Период",
          carNumber: "Регистрационен номер (ДКН)",
          registrationNumber: "Номер на свидетелство за регистрация",
          vin: "Рама (VIN)",
          dknValidStart: "Валидност на ДКН от",
          dknValidEnd: "Валидност на ДКН до",
          vehicleKind: "Вид МПС",
          typeVolume: "Вид МПС по обем/тонаж/места",
          payload: "Товароносимост (F.1 - G, kg)",
          coupe: "Тип купе",
          seats: "Брой места",
          doors: "Брой врати",
          alarm: "Аларма",
          immobilizer: "Имобилайзер",
          rightWheel: "Дясно управление (волан отдясно)",
          make: "Марка",
          otherMark: "Друга марка",
          model: "Модел",
          otherModel: "Друг модел",
          modelYear: "Година на производство",
          colour: "Цвят",
          registrationDate: "Първоначална регистрация",
          purpose: "Предназначение",
          vehicleClass: "Клас на МПС",
          fuel: "Гориво",
          engineCapacity: "Обем на двигателя",
          power: "Мощност (kW)",
          engineNumber: "Номер на двигател",
          currency: "Валута",
          declaration: "Декларирам",
          consent: "Съгласие",
          ggoBonus: "ГГО бонус"
        }
      };
      var AUTO_FIELD_NAME_KEYS = {
        "border.clientfullname": "clientName",
        "border.clientaddress": "clientAddress",
        "border.country.id": "country",
        "result.policy": "policyNumber",
        "result.blanc": "blancNumber",
        "border.series": "blancSeries",
        // "Единен номер на полица:" - the blanc box right after "Серия:".
        "border.gfnumber": "blancNumber",
        "border.validitymonths": "duration",
        "contract.contractbegin": "startDate",
        // The starting hour and minute controls beside the start date. The
        // portal names them with the date's own words, so the label matching
        // alone put all three cards under "Start date". The policy page prints
        // one label - "Начален час и минути:" - for both of them, so the
        // control's own name (contract.startHour / contract.StartMinutes) is
        // what tells the hour from the minutes.
        "contract.starthour": "startHour",
        "contract.starthours": "startHour",
        "contract.contractbeginhour": "startHour",
        "contract.contractbeginhours": "startHour",
        "contract.contractstarthour": "startHour",
        "contract.startminutes": "startMinute",
        "contract.startminute": "startMinute",
        "contract.startmin": "startMinute",
        "contract.contractbeginminute": "startMinute",
        "contract.contractbeginminutes": "startMinute",
        "contract.contractbeginmin": "startMinute",
        "contract.contractstartminute": "startMinute",
        "contract.contractend": "endDate",
        "vehicle.dkn": "carNumber",
        "vehicle.registrationnumber": "registrationNumber",
        "vehicle.rama": "vin",
        "vehicle.dknvaliditystart": "dknValidStart",
        "vehicle.dknvalidityend": "dknValidEnd",
        "vehicle.vehiclehp.id": "vehicleKind",
        "vehicle.type.id": "typeVolume",
        // The payload ("Товароносимост = F.1 - G (кг)", vehicle.vehicleload on
        // the portal) and the right-hand drive box: both are shown with the
        // wizard's own words, never the portal's Bulgarian label or the bare
        // control name. The payload is not asked on the kiosk at all
        // (AUTO_SKIP_KEYS).
        "vehicle.vehicleload": "payload",
        "vehicle.payload": "payload",
        "vehicle.isrightwheel": "rightWheel",
        // The declaration on the vehicle page: its control name says nothing
        // ("AgreeWithData") and the portal prints its validation message in the
        // title attribute instead of a label, so the name decides.
        "vehicle.agreewithdata": "declaration",
        // The ГГО Бонус box of the policy page: its own name decides when the
        // caption is not beside it (the box is not asked on the kiosk).
        "border.isborderpromo": "ggoBonus",
        "vehicle.coupe.id": "coupe",
        "vehicle.seats": "seats"
      };
      var AUTO_TARGET_FIELD_KEYS = {
        CarNumber: "carNumber",
        Vin: "vin",
        EngineNumber: "engineNumber",
        Make: "make",
        OtherMark: "otherMark",
        Model: "model",
        OtherModel: "otherModel",
        ModelYear: "modelYear",
        Colour: "colour",
        RegistrationDate: "registrationDate",
        RegistrationNumber: "registrationNumber",
        Purpose: "purpose",
        VehicleClass: "vehicleClass",
        Fuel: "fuel",
        EngineCapacity: "engineCapacity",
        Power: "power",
        VehicleTypeVolume: "typeVolume",
        Coupe: "coupe",
        VehicleKind: "vehicleKind",
        Seats: "seats",
        Doors: "doors",
        Alarm: "alarm",
        Immobilizer: "immobilizer",
        OwnerName: "clientName",
        OwnerAddress: "clientAddress",
        PolicyNumber: "policyNumber",
        BlancNumber: "blancNumber",
        BlancSeries: "blancSeries",
        StartDate: "startDate",
        Duration: "duration",
        CurrencyType: "currency",
        Country: "country"
      };
      // The other direction: a card's field key -> the app's target key.
      var AUTO_KEY_TARGETS = {};
      Object.keys(AUTO_TARGET_FIELD_KEYS).forEach(function (target) {
        AUTO_KEY_TARGETS[AUTO_TARGET_FIELD_KEYS[target]] = target;
      });
      // True while the fill pass still has a value to type for this target: the
      // box shows a loading sweep instead of an empty box that fills in later.
      var autoAwaitingTarget = function (target) {
        if (!target) return false;
        if (!(PAYLOAD.fill || PAYLOAD.scan)) return false;
        if (state.cleared || PAYLOAD.issued || PAYLOAD.ready !== true) return false;
        if (PAYLOAD.conflicts && PAYLOAD.conflicts[target]) return false;
        var value = PAYLOAD.fields ? PAYLOAD.fields[target] : "";
        if (value == null || value === "") return false;
        if (state.filled && state.filled[target]) return false;
        return state.fillSettled !== true;
      };
      // True while a card should draw the customer's eye:
      //  * the fill pass still has a value on its way for it, or
      //  * it is empty and needs one: the portal marks it required, or the visit
      //    holds a value for it (a scan) that never arrived (the fill settled).
      // The border pulse stops while the customer is in the field
      // (.auto-await-paused) and comes back after, while it is still empty.
      var autoAwaitingCard = function (portal, isEmpty) {
        // A filled box the portal's own validation still refuses (a pattern, a
        // number out of range) counts as needing a value too.
        if (!isEmpty) {
          var invalid = false;
          try {
            invalid = typeof portal.checkValidity === "function" && portal.checkValidity() === false;
          } catch (e) {}
          if (!invalid) return false;
        }
        var key = "";
        try { key = autoFieldKeyFor(portal); } catch (e) {}
        var target = AUTO_KEY_TARGETS[key] || "";
        if (autoAwaitingTarget(target)) return true;
        if (PAYLOAD.issued || PAYLOAD.ready !== true) return false;
        var required = false;
        try {
          required =
            portal.required === true ||
            String((portal.getAttribute && portal.getAttribute("aria-required")) || "").toLowerCase() === "true";
        } catch (e) {}
        // A make / model typed in the Other brand / Other model box answers the
        // select: no pulse while the portal's list is still on its placeholder.
        if (required && (key === "make" || key === "model")) {
          var otherKey = key === "make" ? "otherMark" : "otherModel";
          try {
            var all = autoControls();
            for (var c = 0; c < all.length; c += 1) {
              if (autoFieldKeyFor(all[c]) === otherKey && !autoControlEmpty(all[c])) return false;
            }
          } catch (e2) {}
        }
        if (required) return true;
        var expected = target && PAYLOAD.fields ? PAYLOAD.fields[target] : "";
        return Boolean(expected && state.fillSettled === true);
      };
      // The customer tapped into the field: the pulse pauses (the box keeps the
      // accent border) until they leave it.
      var autoSetCardPaused = function (card, paused) {
        if (!card || !card.node || !card.node.classList) return;
        card.node.classList.toggle("auto-await-paused", paused === true);
      };
      var autoAnythingAwaiting = function () {
        if (!autoCards || !autoCards.length) return false;
        for (var i = 0; i < autoCards.length; i += 1) {
          if (autoCards[i] && autoCards[i].node && autoCards[i].node.classList) {
            if (autoCards[i].node.classList.contains("auto-awaiting")) return true;
          }
        }
        return false;
      };
      var autoEl = function (tag, cls, text) {
        var node = document.createElement(tag);
        if (cls) node.className = cls;
        if (text != null) node.textContent = String(text);
        return node;
      };
      // The flag pictures ship with the app (renderer/flags/<cc>.png) and are
      // served over the app's own flag:// scheme (see src/main.js): this
      // script runs inside the remote Bulins page, which cannot read local
      // files, and nothing is fetched from the internet any more.
      var AUTO_FLAG_BASE = "flag://w80/";
      var autoFlagSrc = function (code) {
        return AUTO_FLAG_BASE + String(code || "un").toLowerCase() + ".png";
      };
      var autoFold = function (value) {
        var text = String(value == null ? "" : value).toLowerCase().trim();
        try {
          text = text.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
        } catch (e) {}
        return text
          .replace(/\u0307/g, "")
          .replace(/\u0131/g, "i")
          .replace(/[^a-z0-9\u0400-\u04ff]+/g, " ")
          .replace(/\s+/g, " ")
          .trim();
      };
      var autoLangKey = function () {
        return autoWizard.lang === "tr" ? "tr" : autoWizard.lang === "bg" ? "bg" : "en";
      };
      var autoText = function (name) {
        var table = AUTO_TEXT[autoLangKey()] || AUTO_TEXT.en;
        var value = table[name];
        if (typeof value === "string") return value;
        var fallback = AUTO_TEXT.en[name];
        if (typeof fallback === "string") return fallback;
        var labels = PAYLOAD.labels || {};
        var fromPayload = labels[name];
        return typeof fromPayload === "string" ? fromPayload : "";
      };
      var autoWizardKey = "__insurance_auto_wizard__";
      var autoStorage = function () {
        try {
          if (window.sessionStorage) return window.sessionStorage;
        } catch (e) {}
        try {
          if (window.localStorage) return window.localStorage;
        } catch (e) {}
        return null;
      };
      var autoWizardSnapshot = function () {
        return {
          visitId: autoWizard.visitId,
          lang: autoWizard.lang,
          country: autoWizard.country,
          stage: autoWizard.stage
        };
      };
      var autoSaveWizard = function () {
        var snapshot = autoWizardSnapshot();
        try {
          shadow.__insuranceAutoWizard = snapshot;
        } catch (e) {}
        try {
          var store = autoStorage();
          if (store) store.setItem(autoWizardKey, JSON.stringify(snapshot));
        } catch (e) {}
      };
      var autoLoadWizard = function () {
        var visitId = String(PAYLOAD.visitId || "");
        var data = null;
        try {
          var store = autoStorage();
          if (store) {
            var raw = store.getItem(autoWizardKey);
            if (raw) data = JSON.parse(raw);
          }
        } catch (e) {}
        if (!data || typeof data !== "object") {
          try {
            data = shadow.__insuranceAutoWizard || null;
          } catch (e) {
            data = null;
          }
        }
        if (!data || typeof data !== "object" || data.visitId !== visitId) {
          // The kiosk landing page already asked for the language and the
          // country: with both set the wizard opens straight on the form. A
          // visit that arrives without them (an older caller) still asks.
          var seedLang =
            PAYLOAD.autoLang === "tr" || PAYLOAD.autoLang === "en" || PAYLOAD.autoLang === "bg"
              ? PAYLOAD.autoLang
              : "";
          var seedCountry = String(PAYLOAD.autoCountry || "").toUpperCase();
          if (!/^[A-Z]{2}$/.test(seedCountry)) seedCountry = "";
          data = {
            visitId: visitId,
            lang: seedLang,
            country: seedCountry || "TR",
            stage: seedLang ? (seedCountry ? "form" : "country") : "lang"
          };
        }
        if (data.lang !== "tr" && data.lang !== "en" && data.lang !== "bg") data.lang = "";
        if (!data.country) data.country = "TR";
        if (data.stage !== "lang" && data.stage !== "country" && data.stage !== "form") {
          data.stage = "lang";
        }
        if (!data.lang) data.stage = "lang";
        return {
          visitId: visitId,
          lang: data.lang,
          country: data.country,
          stage: data.stage
        };
      };
      var autoWizard = autoLoadWizard();
      var autoIsLoginPage = function () {
        var href = "";
        try {
          href = String((document.location && document.location.href) || "");
        } catch (e) {}
        if (/\/ims\/login\/index\.isc/i.test(href)) return true;
        try {
          var pw = document.querySelector ? document.querySelector('input[type="password"]') : null;
          if (pw && visible(pw)) return true;
        } catch (e) {}
        return false;
      };
      // The portal's own validation wording, printed in a control's title
      // attribute: never a field's name (see autoFieldLabel).
      var AUTO_VALIDATION_TITLE = /задължително|задължителни|попълнете|required|zorunlu|doldurun/i;
      var autoFieldLabel = function (el) {
        var text = "";
        try {
          if (el.id) {
            var lab = document.querySelector('label[for="' + el.id + '"]');
            if (lab) text = String(lab.innerText || lab.textContent || "");
          }
          if (!text && el.closest) {
            var wrap = el.closest("label");
            if (wrap) text = String(wrap.innerText || wrap.textContent || "");
          }
        } catch (e) {}
        if (!text) {
          var attrs = ["aria-label", "placeholder", "title"];
          for (var a = 0; a < attrs.length && !text; a += 1) {
            try {
              var v = el.getAttribute(attrs[a]);
              // The portal prints its validation message in the title attribute
              // ("Полето е задължително."): that is not the field's name, so the
              // control's own name is used instead.
              if (v && !AUTO_VALIDATION_TITLE.test(String(v))) text = String(v);
            } catch (e) {}
          }
        }
        if (!text) {
          try {
            var cell = el.closest ? el.closest("td, th") : null;
            // A cell holding several controls does not point at this one: its
            // previous sibling's text may be another field's label (the VIN box
            // labelled as the registration certificate number, say).
            var siblings = 0;
            if (cell && typeof cell.querySelectorAll === "function") {
              siblings = (cell.querySelectorAll("input, select, textarea") || []).length;
            }
            var prev = siblings <= 1 && cell && cell.previousElementSibling ? cell.previousElementSibling : null;
            if (prev) text = String(prev.innerText || prev.textContent || "");
          } catch (e) {}
        }
        if (!text) {
          try {
            text = String(el.getAttribute("name") || el.id || "").replace(/[._]+/g, " ");
          } catch (e) {}
        }
        text = String(text || "").replace(/\s+/g, " ").trim();
        if (text.length > 90) text = text.slice(0, 90) + "…";
        return text || "Поле";
      };
      var autoFieldText = function (key) {
        var table = AUTO_FIELD_TEXT[autoLangKey()] || AUTO_FIELD_TEXT.en;
        var value = table[key];
        if (typeof value === "string") return value;
        var fallback = AUTO_FIELD_TEXT.en[key];
        return typeof fallback === "string" ? fallback : "";
      };
      var AUTO_FIELD_LABEL_RULES = [
        [["ggo", "гго"], "ggoBonus"],
        [["declar", "деклар", "beyan", "taahhut", "taahhüt"], "declaration"],
        // A consent / personal-data box (the portal's other required ticks).
        [["съглас", "consent", "onay", "agree"], "consent"],
        [["друга марка", "other mark", "other brand"], "otherMark"],
        [["друг модел", "other model"], "otherModel"],
        // The chassis number before the certificate number: "Рама" / "VIN" is
        // short and unambiguous, while a label cell that also names the
        // registration certificate no. ("свидетелство") must not take the VIN's
        // card for the certificate number.
        [["рама", "шаси", "şasi", "sasi", "vin"], "vin"],
        [["свидетелство", "registration certificate", "tescil belgesi"], "registrationNumber"],
        [["първоначална регистрация", "first registration", "ilk tescil"], "registrationDate"],
        [["номер на двигател", "motor no", "engine number"], "engineNumber"],
        [["регистрационен номер", "plaka", "plate"], "carNumber"],
        [["рама", "шаси", "şasi", "sasi", "vin"], "vin"],
        [["марка", "make"], "make"],
        [["модел", "model"], "model"],
        [["година", "model year", "model yili"], "modelYear"],
        [["цвят", "colour", "color", "renk"], "colour"],
        [["предназначение", "purpose", "kullanim"], "purpose"],
        [["гориво", "fuel", "yakit"], "fuel"],
        [["обем на двигателя", "engine capacity", "motor hacmi"], "engineCapacity"],
        [["мощност", "power", "motor gucu"], "power"],
        // Товароносимост = F.1 - G (кг), the payload: the portal prints the
        // formula in the label, so the words alone name the field.
        [["товароносимост", "payload", "tasima kapasitesi"], "payload"],
        [["вид мпс по обем", "тонаж", "vehicle type by volume"], "typeVolume"],
        [["вид мпс", "vehicle kind", "arac cinsi"], "vehicleKind"],
        [["купе", "coupe", "kasa tipi"], "coupe"],
        [["брой места", "seats", "koltuk"], "seats"],
        [["брой врати", "doors", "kapi"], "doors"],
        [["аларма", "alarm"], "alarm"],
        [["имобилайзер", "immobilizer", "immobiliser"], "immobilizer"],
        // IsRightWheel: the portal's own control name is all a label-less box
        // carries, so it is matched too and shown as the right-hand drive
        // question ("Дясно управление (волан отдясно)").
        [["isrightwheel", "right wheel", "right-hand drive", "десен волан", "дясно управление", "sag direksiyon"], "rightWheel"],
        [["име", "ad soyad", "adi soyadi", "isim", "owner", "собственик"], "clientName"],
        [["адрес", "address", "adres"], "clientAddress"],
        // The portal's blanc box is "Единен номер на полица:" (after "Серия:").
        // It also contains "полица", so this rule must come before the policy
        // number's rule; the identity is the whole phrase.
        [["единен номер на полица", "gfnumber"], "blancNumber"],
        [["полица", "policy", "poliçe", "police"], "policyNumber"],
        [["бланка", "blanc", "formul"], "blancNumber"],
        [["серия", "series", "seri"], "blancSeries"],
        [["период", "duration", "sure", "süre"], "duration"],
        [["начална дата", "start", "baslangic"], "startDate"],
        [["крайна дата", "end date", "bitis"], "endDate"],
        [["валута", "currency", "doviz", "döviz"], "currency"],
        [["държава", "country", "ulke", "ülke"], "country"]
      ];
      var autoFieldKeyFromText = function (portal, raw) {
        var name = String((portal && (portal.name || portal.id)) || "");
        var hay = autoFold(raw + " " + name);
        if (!hay) return "";
        if (
          hay.indexOf("дкн") !== -1 &&
          (hay.indexOf("дата") !== -1 || hay.indexOf("date") !== -1 || hay.indexOf("tarih") !== -1)
        ) {
          return (
            hay.indexOf("крайна") !== -1 || hay.indexOf("bitis") !== -1 ||
            hay.indexOf("end") !== -1 || hay.indexOf("son") !== -1
          ) ? "dknValidEnd" : "dknValidStart";
        }
        // The starting hour and minute controls beside the start date carry the
        // same start words as the date ("Başlangıç Saati" / "Başlangıç
        // Dakikası"): without this all three cards were labelled "Start date".
        // The hour is asked as its own field, the minute is never asked (see
        // AUTO_SKIP_KEYS). The policy page prints ONE label for both of them
        // ("Начален час и минути:"): the control's own name (contract.startHour
        // / contract.StartMinutes) is read FIRST, the printed label only when
        // the name says nothing - otherwise the hour read as the minutes and
        // its card was dropped.
        var timePart = startTimePart(name) || startTimePart(raw + " " + name);
        if (timePart) return timePart;
        for (var i = 0; i < AUTO_FIELD_LABEL_RULES.length; i += 1) {
          var words = AUTO_FIELD_LABEL_RULES[i][0];
          for (var w = 0; w < words.length; w += 1) {
            if (hay.indexOf(autoFold(words[w])) !== -1) return AUTO_FIELD_LABEL_RULES[i][1];
          }
        }
        return "";
      };
      var autoFieldKeyFor = function (portal) {
        var name = "";
        try {
          name = String((portal && (portal.name || portal.id)) || "")
            .toLowerCase()
            .replace(/_/g, ".");
        } catch (e) {}
        var key = AUTO_FIELD_NAME_KEYS[name] || "";
        if (!key) {
          var target = "";
          try { target = rememberTarget(portal); } catch (e) {}
          if (target && AUTO_TARGET_FIELD_KEYS[target]) key = AUTO_TARGET_FIELD_KEYS[target];
        }
        if (!key) key = autoFieldKeyFromText(portal, autoFieldLabel(portal));
        return key;
      };
      var autoFieldLabelFor = function (portal) {
        var raw = autoFieldLabel(portal);
        var key = autoFieldKeyFor(portal);
        if (key) {
          var translated = autoFieldText(key);
          if (translated) return translated;
        }
        if (autoFold(raw) === autoFold("Поле")) return autoText("field");
        return raw;
      };
      // The tick boxes whose caption is a sentence of its own. The portal prints
      // the declaration in full ("Декларирам, че нося отговорност за верността
      // на събраните и предоставени данни за субекта и обекта по
      // застрахователния договор."): the customer reads the whole sentence in
      // their own language, not a one-word label. The short names in
      // AUTO_FIELD_TEXT stay for the "… is required" notice.
      var AUTO_CHECK_TEXT = {
        declaration: {
          tr: "Sigorta sözleşmesinin konusu ve ilgili kişiler hakkında toplanan ve sunulan verilerin doğruluğundan sorumlu olduğumu beyan ederim.",
          en: "I declare that I am responsible for the accuracy of the collected and provided data about the subject and the object of the insurance contract.",
          bg: "Декларирам, че нося отговорност за верността на събраните и предоставени данни за субекта и обекта по застрахователния договор."
        }
      };
      var autoCheckText = function (portal) {
        var key = "";
        try { key = autoFieldKeyFor(portal); } catch (e) { key = ""; }
        var rows = key ? AUTO_CHECK_TEXT[key] : null;
        if (rows) {
          var lang = autoLangKey();
          var sentence = rows[lang] || rows.en || "";
          if (sentence) return sentence;
        }
        return autoFieldLabelFor(portal);
      };
      // The portal's dropdown options are written in Bulgarian (some pages in
      // Turkish); only the country list is the wizard's own. The customer sees
      // them in the language picked at the kiosk: a known option text is
      // replaced, an option built only from known words is translated word by
      // word ("ЧЕРЕН - ПЕРЛА" -> "Siyah İnci"), and anything else (a model, a
      // number range) stays exactly as the portal wrote it. Each row: the
      // Bulgarian word, the Turkish word ("" when the portal does not print it
      // in Turkish), then the Turkish, English and Bulgarian texts the wizard
      // shows.
      var AUTO_OPTION_ROWS = [
        // Colours (Цвят).
        ["бял", "beyaz", "Beyaz", "White", "Бял"],
        ["черен", "siyah", "Siyah", "Black", "Черен"],
        ["сив", "gri", "Gri", "Grey", "Сив"],
        ["сребрист", "gumus", "Gümüş", "Silver", "Сребрист"],
        ["червен", "kirmizi", "Kırmızı", "Red", "Червен"],
        ["син", "mavi", "Mavi", "Blue", "Син"],
        ["зелен", "yesil", "Yeşil", "Green", "Зелен"],
        ["жълт", "sari", "Sarı", "Yellow", "Жълт"],
        ["оранжев", "turuncu", "Turuncu", "Orange", "Оранжев"],
        ["кафяв", "kahverengi", "Kahverengi", "Brown", "Кафяв"],
        ["бежов", "bej", "Bej", "Beige", "Бежов"],
        ["лилав", "mor", "Mor", "Purple", "Лилав"],
        ["розов", "pembe", "Pembe", "Pink", "Розов"],
        ["златен", "altin", "Altın", "Gold", "Златен"],
        ["тъмносин", "lacivert", "Lacivert", "Dark blue", "Тъмносин"],
        ["бордо", "bordo", "Bordo", "Burgundy", "Бордо"],
        ["вишнев", "visne", "Vişne", "Cherry", "Вишнев"],
        ["перла", "inci", "İnci", "Pearl", "Перла"],
        ["металик", "metalik", "Metalik", "Metallic", "Металик"],
        // The alarm, the immobilizer and every other yes/no select.
        ["да", "evet", "Evet", "Yes", "Да"],
        ["не", "hayir", "Hayır", "No", "Не"],
        ["няма", "yok", "Yok", "None", "- няма -"],
        // The period (Период / Süre): the portal's own option texts, in the
        // spellings the pages have used ("1 AY", "1 месец", "15 GÜN").
        ["1 месец", "1 ay", "1 Ay", "1 month", "1 месец"],
        ["1 месеца", "1 ay", "1 Ay", "1 month", "1 месец"],
        ["3 месеца", "3 ay", "3 Ay", "3 months", "3 месеца"],
        ["15 дена", "15 gun", "15 Gün", "15 days", "15 дена"],
        ["15 дни", "15 gun", "15 Gün", "15 days", "15 дена"],
        // Fuel (Гориво).
        ["дизел", "dizel", "Dizel", "Diesel", "Дизел"],
        ["бензин", "benzinli", "Benzinli", "Petrol", "Бензин"],
        ["газ", "lpg", "LPG", "LPG", "Газ"],
        ["метан", "", "Doğal gaz", "Natural gas", "Метан"],
        ["електрически", "elektrik", "Elektrik", "Electric", "Електрически"],
        ["хибрид", "hibrit", "Hibrit", "Hybrid", "Хибрид"],
        // Purpose (Предназначение).
        ["лични нужди", "", "Hususi (kişisel kullanım)", "Personal use", "Лични нужди"],
        ["", "hususi", "Hususi (kişisel kullanım)", "Personal use", "Лични нужди"],
        ["търговски", "ticari", "Ticari", "Commercial", "Търговски"],
        ["товарен", "yuk", "Yük", "Freight", "Товарен"],
        ["такси", "taksi", "Taksi", "Taxi", "Такси"],
        // Vehicle kind (Вид МПС) and the Turkish class printed on the talon.
        ["лек автомобил до 120 kw", "", "120 kW'a kadar otomobil", "Car up to 120 kW", "Лек автомобил до 120 Kw"],
        ["лек автомобил над 120 kw", "", "120 kW üzeri otomobil", "Car over 120 kW", "Лек автомобил над 120 Kw"],
        ["леки автомобили до 120 kw", "", "120 kW'a kadar otomobil", "Car up to 120 kW", "Леки автомобили до 120 Kw"],
        ["леки автомобили над 120 kw", "", "120 kW üzeri otomobil", "Car over 120 kW", "Леки автомобили над 120 Kw"],
        ["автомобил", "otomobil", "Otomobil", "Car", "Автомобил"],
        ["мотопед", "", "Moped", "Moped", "Мотопед"],
        ["мотоциклет", "motosiklet", "Motosiklet", "Motorcycle", "Мотоциклет"],
        ["мотор", "", "Motosiklet", "Motorcycle", "Мотор"],
        ["автобус", "otobus", "Otobüs", "Bus", "Автобус"],
        ["микробус", "minibus", "Minibüs", "Minibus", "Микробус"],
        ["камион", "kamyon", "Kamyon", "Truck", "Камион"],
        ["камионет", "kamyonet", "Kamyonet", "Van", "Камионет"],
        ["трактор", "traktor", "Traktör", "Tractor", "Трактор"],
        ["ремарке", "romork", "Römork", "Trailer", "Ремарке"],
        // Body type (Купе).
        ["седан", "sedan", "Sedan", "Sedan", "Седан"],
        ["хечбек", "hatchback", "Hatchback", "Hatchback", "Хечбек"],
        ["хетчбек", "", "Hatchback", "Hatchback", "Хечбек"],
        ["комби", "", "Station wagon", "Station wagon", "Комби"],
        ["купе", "coupe", "Coupé", "Coupé", "Купе"],
        ["кабрио", "cabrio", "Cabrio", "Convertible", "Кабрио"],
        ["джип", "", "SUV", "SUV", "Джип"],
        ["ван", "van", "Van", "Van", "Ван"],
        ["пикап", "pickup", "Pickup", "Pickup", "Пикап"],
        ["лимузина", "", "Limuzin", "Limousine", "Лимузина"],
        ["родстер", "", "Roadster", "Roadster", "Родстер"],
        // The words of the volume / tonnage / seats list.
        ["тонаж", "", "Tonaj", "Tonnage", "Тонаж"],
        ["обем", "", "Hacim", "Volume", "Обем"],
        ["места", "", "Koltuk", "Seats", "Места"],
        // The fixed entries of the same list (no volume / tonnage / seats band).
        ["ремаркета", "", "Römork", "Trailers", "Ремаркета"],
        [
          "седлови влекачи без прикачни устройства",
          "",
          "Bağlantı tertibatı olmayan çekiciler",
          "Tractor units without coupling devices",
          "Седлови влекачи без прикачни устройства"
        ],
        ["тролейбуси, трамвай", "", "Troleybüs, tramvay", "Trolleybuses, trams", "Тролейбуси, трамвай"],
        ["строителна техника", "", "İnşaat ekipmanı", "Construction equipment", "Строителна техника"],
        // The "choose..." placeholder every list opens with ("--- изберете ---").
        ["изберете", "seçiniz", "Seçiniz", "Choose", "Изберете"],
        ["избор", "seçim", "Seçim", "Choose", "Избор"],
        // Purpose (Предназначение): the longer wordings the portal prints.
        ["търговски цели", "ticari amaç", "Ticari amaç", "Commercial use", "Търговски цели"],
        ["търговска дейност", "ticari faaliyet", "Ticari faaliyet", "Commercial activity", "Търговска дейност"],
        ["служебни нужди", "resmî kullanım", "Resmî kullanım", "Official use", "Служебни нужди"],
        ["превоз на товари", "yük taşımacılığı", "Yük taşımacılığı", "Freight transport", "Превоз на товари"],
        ["превоз на пътници", "yolcu taşımacılığı", "Yolcu taşımacılığı", "Passenger transport", "Превоз на пътници"],
        ["таксиметров превоз", "taksi", "Taksi", "Taxi", "Таксиметров превоз"],
        ["таксиметрови услуги", "taksi hizmeti", "Taksi hizmeti", "Taxi service", "Таксиметрови услуги"],
        ["обществен превоз", "toplu taşıma", "Toplu taşıma", "Public transport", "Обществен превоз"],
        ["международен превоз", "uluslararası taşıma", "Uluslararası taşıma", "International transport", "Международен превоз"],
        ["вътрешен превоз", "yurt içi taşıma", "Yurt içi taşıma", "Domestic transport", "Вътрешен превоз"],
        ["селскостопански", "tarımsal", "Tarımsal", "Agricultural", "Селскостопански"],
        // The "other" entries of the make / model lists.
        ["друга марка", "diğer marka", "Diğer Marka", "Other brand", "Друга марка"],
        ["друг модел", "diğer model", "Diğer Model", "Other model", "Друг модел"],
        ["друга", "diğer", "Diğer", "Other", "Друга"],
        ["друг", "diğer", "Diğer", "Other", "Друг"],
        // Body types and fuels the portal also prints.
        ["лифтбек", "liftback", "Liftback", "Liftback", "Лифтбек"],
        ["кабриолет", "kabriolet", "Cabrio", "Convertible", "Кабриолет"],
        ["миниван", "minivan", "Minivan", "Minivan", "Миниван"],
        ["всъдеход", "", "SUV", "SUV", "Всъдеход"],
        ["бензин/газ", "benzin/lpg", "Benzin/LPG", "Petrol/LPG", "Бензин/Газ"],
        ["пропан-бутан", "propan-bütan", "Propan-Bütan", "Propane-butane", "Пропан-бутан"],
        ["електро", "elektrik", "Elektrik", "Electric", "Електро"]
      ];
      // Single words the option lists are built from, so a long option the
      // exact rows do not name still comes out translated: "Търговски цели",
      // "Превоз на товари", "Таксиметров превоз" and the rest of every list.
      // An option with a word the wizard does not know is never half-translated:
      // the portal's own text stays.
      var AUTO_OPTION_WORDS = {
        "до": { tr: "kadar", en: "up to", bg: "до" },
        "от": { tr: "", en: "from", bg: "от" },
        "над": { tr: "üzeri", en: "over", bg: "над" },
        "под": { tr: "altı", en: "under", bg: "под" },
        "и": { tr: "ve", en: "and", bg: "и" },
        "или": { tr: "veya", en: "or", bg: "или" },
        "на": { tr: "", en: "of", bg: "на" },
        "за": { tr: "için", en: "for", bg: "за" },
        "с": { tr: "ile", en: "with", bg: "с" },
        "без": { tr: "olmadan", en: "without", bg: "без" },
        "см3": { tr: "cm³", en: "cm³", bg: "см3" },
        "cm3": { tr: "cm³", en: "cm³", bg: "см3" },
        "kw": { tr: "kW", en: "kW", bg: "kW" },
        "кв": { tr: "kW", en: "kW", bg: "kW" },
        "кг": { tr: "kg", en: "kg", bg: "кг" },
        "kg": { tr: "kg", en: "kg", bg: "kg" },
        "т": { tr: "ton", en: "t", bg: "т" },
        "тона": { tr: "ton", en: "tonnes", bg: "тона" },
        "тонаж": { tr: "tonaj", en: "tonnage", bg: "тонаж" },
        "обем": { tr: "hacim", en: "volume", bg: "обем" },
        "места": { tr: "koltuk", en: "seats", bg: "места" },
        "място": { tr: "koltuk", en: "seat", bg: "място" },
        "литра": { tr: "litre", en: "litres", bg: "литра" },
        // Vehicle classes.
        "лек": { tr: "binek", en: "passenger", bg: "лек" },
        "леки": { tr: "binek", en: "passenger", bg: "леки" },
        "автомобил": { tr: "otomobil", en: "car", bg: "автомобил" },
        "автомобили": { tr: "otomobil", en: "cars", bg: "автомобили" },
        "товарен": { tr: "yük", en: "freight", bg: "товарен" },
        "товарни": { tr: "yük", en: "freight", bg: "товарни" },
        "камион": { tr: "kamyon", en: "truck", bg: "камион" },
        "камиони": { tr: "kamyon", en: "trucks", bg: "камиони" },
        "камионет": { tr: "kamyonet", en: "van", bg: "камионет" },
        "автобус": { tr: "otobüs", en: "bus", bg: "автобус" },
        "автобуси": { tr: "otobüs", en: "buses", bg: "автобуси" },
        "микробус": { tr: "minibüs", en: "minibus", bg: "микробус" },
        "микробуси": { tr: "minibüs", en: "minibuses", bg: "микробуси" },
        "мотоциклет": { tr: "motosiklet", en: "motorcycle", bg: "мотоциклет" },
        "мотоциклети": { tr: "motosiklet", en: "motorcycles", bg: "мотоциклети" },
        "мотор": { tr: "motosiklet", en: "motorcycle", bg: "мотор" },
        "мотопед": { tr: "moped", en: "moped", bg: "мотопед" },
        "мотопеди": { tr: "moped", en: "mopeds", bg: "мотопеди" },
        // The live pages also print the three-wheelers, the ATVs and the
        // campers beside them ("Мотоциклети, мотопеди, АТВ, триколки до 350
        // куб.", "Кемпери").
        "атв": { tr: "ATV", en: "ATV", bg: "атв" },
        "atv": { tr: "ATV", en: "ATV", bg: "atv" },
        "триколка": { tr: "üç tekerli", en: "tricycle", bg: "триколка" },
        "триколки": { tr: "üç tekerli", en: "tricycles", bg: "триколки" },
        "кемпер": { tr: "karavan", en: "camper", bg: "кемпер" },
        "кемпери": { tr: "karavan", en: "campers", bg: "кемпери" },
        "каравана": { tr: "karavan", en: "caravan", bg: "каравана" },
        "каравани": { tr: "karavan", en: "caravans", bg: "каравани" },
        "къмпинг": { tr: "kamp", en: "camping", bg: "къмпинг" },
        "багажни": { tr: "bagaj", en: "luggage", bg: "багажни" },
        "багажен": { tr: "bagaj", en: "luggage", bg: "багажен" },
        "куб": { tr: "cm³", en: "cm³", bg: "куб" },
        "земеделска": { tr: "tarım", en: "agricultural", bg: "земеделска" },
        "земеделски": { tr: "tarım", en: "agricultural", bg: "земеделски" },
        "седлови": { tr: "çekici", en: "tractor unit", bg: "седлови" },
        "влекач": { tr: "çekici", en: "tractor", bg: "влекач" },
        "влекачи": { tr: "çekici", en: "tractors", bg: "влекачи" },
        "прикачни": { tr: "bağlantı", en: "coupling", bg: "прикачни" },
        "прикач": { tr: "bağlantı", en: "coupling", bg: "прикач" },
        "устройства": { tr: "tertibat", en: "devices", bg: "устройства" },
        "устройство": { tr: "tertibat", en: "device", bg: "устройство" },
        "лт": { tr: "hafif ticari", en: "light commercial", bg: "лт" },
        "трактор": { tr: "traktör", en: "tractor", bg: "трактор" },
        "ремарке": { tr: "römork", en: "trailer", bg: "ремарке" },
        "ремаркета": { tr: "römork", en: "trailers", bg: "ремаркета" },
        "специализиран": { tr: "özel", en: "specialised", bg: "специализиран" },
        "обществен": { tr: "toplu", en: "public", bg: "обществен" },
        "международен": { tr: "uluslararası", en: "international", bg: "международен" },
        "вътрешен": { tr: "yurt içi", en: "domestic", bg: "вътрешен" },
        // The purpose list (Предназначение).
        "предназначение": { tr: "kullanım amacı", en: "purpose", bg: "предназначение" },
        "нужди": { tr: "ihtiyaç", en: "use", bg: "нужди" },
        "лични": { tr: "hususi", en: "personal", bg: "лични" },
        "търговски": { tr: "ticari", en: "commercial", bg: "търговски" },
        "търговска": { tr: "ticari", en: "commercial", bg: "търговска" },
        "цели": { tr: "amaç", en: "use", bg: "цели" },
        "дейност": { tr: "faaliyet", en: "activity", bg: "дейност" },
        "служебни": { tr: "resmî", en: "official", bg: "служебни" },
        "служебен": { tr: "resmî", en: "official", bg: "служебен" },
        "превоз": { tr: "taşıma", en: "transport", bg: "превоз" },
        "превози": { tr: "taşıma", en: "transport", bg: "превози" },
        "пътници": { tr: "yolcu", en: "passengers", bg: "пътници" },
        "пътнически": { tr: "yolcu", en: "passenger", bg: "пътнически" },
        "товари": { tr: "yük", en: "goods", bg: "товари" },
        "такси": { tr: "taksi", en: "taxi", bg: "такси" },
        "таксиметров": { tr: "taksi", en: "taxi", bg: "таксиметров" },
        "таксиметрови": { tr: "taksi", en: "taxi", bg: "таксиметрови" },
        "услуги": { tr: "hizmet", en: "services", bg: "услуги" },
        "селскостопански": { tr: "tarımsal", en: "agricultural", bg: "селскостопански" },
        // The fixed entries of the volume / tonnage / seats list.
        "товароносимост": { tr: "taşıma kapasitesi", en: "payload", bg: "товароносимост" },
        "строителна": { tr: "inşaat", en: "construction", bg: "строителна" },
        "техника": { tr: "ekipman", en: "equipment", bg: "техника" },
        "тролейбуси": { tr: "troleybüs", en: "trolleybuses", bg: "тролейбуси" },
        "тролейбус": { tr: "troleybüs", en: "trolleybus", bg: "тролейбус" },
        "трамвай": { tr: "tramvay", en: "tram", bg: "трамвай" },
        // Body types and fuels the portal also prints.
        "лифтбек": { tr: "liftback", en: "liftback", bg: "лифтбек" },
        "кабриолет": { tr: "kabriolet", en: "convertible", bg: "кабриолет" },
        "миниван": { tr: "minivan", en: "minivan", bg: "миниван" },
        "всъдеход": { tr: "arazi", en: "off-road", bg: "всъдеход" },
        "бензин": { tr: "benzin", en: "petrol", bg: "бензин" },
        "дизел": { tr: "dizel", en: "diesel", bg: "дизел" },
        "пропан": { tr: "propan", en: "propane", bg: "пропан" },
        "бутан": { tr: "bütan", en: "butane", bg: "бутан" },
        "електрически": { tr: "elektrik", en: "electric", bg: "електрически" },
        "хибрид": { tr: "hibrit", en: "hybrid", bg: "хибрид" },
        "метан": { tr: "doğal gaz", en: "natural gas", bg: "метан" }
      };

      // The portal's own option lists, translated entry by entry, exactly as
      // the Bulins pages print them: the whole colour list (211 names), the
      // purpose, fuel, body type, vehicle kind and period lists. An exact row
      // here wins over the word table below; an option these rows do not name
      // is still built word by word or band by band, and the make and model
      // lists keep their own (Latin) names.
      var AUTO_OPTION_EXACT = {
        "БАНАНОВ": ["Muz Sarısı", "Banana Yellow"],
        "БАНАНОВ МЕТАЛИК": ["Muz Sarısı Metalik", "Banana Yellow Metallic"],
        "БЕЖОВ": ["Bej", "Beige"],
        "БЕЖОВ - БЯЛ": ["Bej - Beyaz", "Beige - White"],
        "БЕЖОВ - СВ. СИВ": ["Bej - Açık Gri", "Beige - Light Grey"],
        "БЕЖОВ, ДОП. ЧЕР": ["Bej, Ek Siyah", "Beige, Secondary Black"],
        "БЕЖОВ И КАФЯВ": ["Bej ve Kahverengi", "Beige and Brown"],
        "БЕЖОВ МАЙФЕЪР МЕТАЛИК": ["Bej Mayfair Metalik", "Beige Mayfair Metallic"],
        "БЕЖОВ МЕТАЛИК": ["Bej Metalik", "Beige Metallic"],
        "БЕЖОВ С ЧЕРВЕНА ЛЕНТА": ["Kırmızı Şeritli Bej", "Beige with Red Stripe"],
        "БЕЖОВ-ТЪМНО ЗЕЛЕН": ["Bej - Koyu Yeşil", "Beige - Dark Green"],
        "БЛЕДО ЖЪЛТ": ["Soluk Sarı", "Pale Yellow"],
        "БЛЕДО ЖЪЛТ МЕТАЛИК": ["Soluk Sarı Metalik", "Pale Yellow Metallic"],
        "БОРДО": ["Bordo", "Burgundy"],
        "БОРДО МЕТАЛИК": ["Bordo Metalik", "Burgundy Metallic"],
        "БЯЛ": ["Beyaz", "White"],
        "БЯЛ - ЗЕЛЕН": ["Beyaz - Yeşil", "White - Green"],
        "БЯЛ И ЖЪЛТ": ["Beyaz ve Sarı", "White and Yellow"],
        "БЯЛ И КАФЯВ": ["Beyaz ve Kahverengi", "White and Brown"],
        "БЯЛ И СИН": ["Beyaz ve Mavi", "White and Blue"],
        "БЯЛ И ТЪМНО СИН": ["Beyaz ve Koyu Mavi", "White and Dark Blue"],
        "БЯЛ И ЧЕРВЕН": ["Beyaz ve Kırmızı", "White and Red"],
        "БЯЛ, ЛИЛАВ": ["Beyaz, Lila", "White, Lilac"],
        "БЯЛ МЕТАЛИК": ["Beyaz Metalik", "White Metallic"],
        "БЯЛ С РЕКЛ. НАДПИСИ": ["Reklam Yazılı Beyaz", "White with Advertising Lettering"],
        "БЯЛ С ЦВЕТНИ ЛЕНТИ": ["Renkli Şeritli Beyaz", "White with Coloured Stripes"],
        "БЯЛ С ЧЕРВЕНИ ЛЕНТИ": ["Kırmızı Şeritli Beyaz", "White with Red Stripes"],
        "БЯЛ С ЧЕРВЕНИ НАДПИСИ DHL": ["Kırmızı DHL Yazılı Beyaz", "White with Red DHL Lettering"],
        "БЯЛ, СИВ": ["Beyaz, Gri", "White, Grey"],
        "БЯЛ-СВЕТЛО ЗЕЛЕН": ["Beyaz - Açık Yeşil", "White - Light Green"],
        "БЯЛ-СВЕТЛО КАФЯВ": ["Beyaz - Açık Kahverengi", "White - Light Brown"],
        "БЯЛ-СВЕТЛО ЛИЛАВ": ["Beyaz - Açık Lila", "White - Light Lilac"],
        "БЯЛ-СВЕТЛО СИН": ["Beyaz - Açık Mavi", "White - Light Blue"],
        "БЯЛ-СИН-ЧЕР": ["Beyaz - Mavi - Siyah", "White - Blue - Black"],
        "БЯЛ-ТЪМНО ЗЕЛЕН": ["Beyaz - Koyu Yeşil", "White - Dark Green"],
        "БЯЛ-ЧЕР": ["Beyaz - Siyah", "White - Black"],
        "ВИНЕНО ЧЕРВЕН": ["Şarap Kırmızısı", "Wine Red"],
        "ВИНЕНО ЧЕРВЕН МЕТАЛИК": ["Şarap Kırmızısı Metalik", "Wine Red Metallic"],
        "ВИОЛЕТОВ": ["Viyole", "Violet"],
        "ВИОЛЕТОВ МЕТАЛИК": ["Viyole Metalik", "Violet Metallic"],
        "ВИШНЕВО ЧЕРВЕН": ["Vişne Çürüğü", "Cherry Red"],
        "ВИШНЕВО ЧЕРВЕН МЕТАЛИК": ["Vişne Çürüğü Metalik", "Cherry Red Metallic"],
        "ГРАФИТ - МЕТАЛИК": ["Grafit Metalik", "Graphite Metallic"],
        "ГЪЛЪБОВО СИВ": ["Güvercin Grisi", "Dove Grey"],
        "ГЪЛЪБОВО СИН": ["Güvercin Mavisi", "Dove Blue"],
        "ЕЛЕКТРИКОВО СИН": ["Elektrik Mavisi", "Electric Blue"],
        "ЖЪЛТ": ["Sarı", "Yellow"],
        "ЖЪЛТ МЕТАЛИК": ["Sarı Metalik", "Yellow Metallic"],
        "ЖЪЛТ С ЧЕРВЕНИ ЛЕНТИ": ["Kırmızı Şeritli Sarı", "Yellow with Red Stripes"],
        "ЖЪЛТО - СИН": ["Sarı - Mavi", "Yellow - Blue"],
        "ЗЕЛЕН": ["Yeşil", "Green"],
        "ЗЕЛЕН БАНАН": ["Muz Yeşili", "Banana Green"],
        "ЗЕЛЕН ЕЛЕКТРИК": ["Elektrik Yeşili", "Electric Green"],
        "ЗЕЛЕН МЕТАЛИК": ["Yeşil Metalik", "Green Metallic"],
        "ЗЕЛЕН С ЧЕРВЕНА ЛЕНТА": ["Kırmızı Şeritli Yeşil", "Green with Red Stripe"],
        "ЗЕЛЕН, СИВ": ["Yeşil, Gri", "Green, Grey"],
        "ЗЛАТЕН МЕТАЛИК": ["Altın Metalik", "Gold Metallic"],
        "ЗЛАТИСТ": ["Altın Sarısı", "Golden"],
        "КАРАМЕЛ": ["Karamel", "Caramel"],
        "КАФЯВ": ["Kahverengi", "Brown"],
        "КАФЯВ МЕТАЛИК": ["Kahverengi Metalik", "Brown Metallic"],
        "КАФЯВА-БЕЖОВ": ["Kahverengi - Bej", "Brown - Beige"],
        "КВАРЦОВ МЕТАЛИК": ["Kuvars Metalik", "Quartz Metallic"],
        "КРЕМАВ": ["Krem", "Cream"],
        "КРЕМАВ МЕТАЛИК": ["Krem Metalik", "Cream Metallic"],
        "ЛИЛАВ": ["Lila", "Lilac"],
        "ЛИЛАВО МЕТАЛИК": ["Lila Metalik", "Lilac Metallic"],
        "ЛИМОН ЖЪЛТ И ОРАНЖ": ["Limon Sarısı ve Turuncu", "Lemon Yellow and Orange"],
        "ЛИМОНЕНО ЖЪЛТ": ["Limon Sarı", "Lemon Yellow"],
        "ЛИМОНЕНО ЖЪЛТ МЕТАЛИК": ["Limon Sarı Metalik", "Lemon Yellow Metallic"],
        "МАСЛЕНО ЗЕЛЕН": ["Zeytin Yeşil", "Olive Green"],
        "МАСЛЕНО ЗЕЛЕН МЕТАЛИК": ["Zeytin Yeşil Metalik", "Olive Green Metallic"],
        "МАШИННО СИВ": ["Makine Grisi", "Machine Grey"],
        "МЕТАЛНО СИВ": ["Metal Gri", "Metal Grey"],
        "МЕТАЛНО СИВ МЕТАЛИК": ["Metal Gri Metalik", "Metal Grey Metallic"],
        "МЕТАЛНО СИН": ["Metal Mavi", "Metal Blue"],
        "МЛЕЧНО ЗЕЛЕН": ["Süt Yeşil", "Milky Green"],
        "МЛЕЧНО ЗЕЛЕН МЕТАЛИК": ["Süt Yeşil Metalik", "Milky Green Metallic"],
        "МЛЕЧНО ЗЕЛЕН/СИВ": ["Süt Yeşil / Gri", "Milky Green / Grey"],
        "МРЪСНО БЯЛ": ["Kirli Beyaz", "Dirty White"],
        "НЕБЕСНО СИН": ["Gök Mavisi", "Sky Blue"],
        "НЕБЕСНО СИН МЕТАЛИК": ["Gök Mavisi Metalik", "Sky Blue Metallic"],
        "НЕБЕСНО СИН/СИВ": ["Gök Mavisi / Gri", "Sky Blue / Grey"],
        "НЕРАЗПОЗНАТ": ["Tanımsız", "Unidentified"],
        "ОКСИД": ["Oksit", "Oxide"],
        "ОКСИДНО ЖЪЛТ": ["Oksit Sarı", "Oxide Yellow"],
        "ОКСИДНО ЖЪЛТ МЕТАЛИК": ["Oksit Sarı Metalik", "Oxide Yellow Metallic"],
        "ОКСИДНО ЧЕРВЕН": ["Oksit Kırmızı", "Oxide Red"],
        "ОКСИДНО ЧЕРВЕН МЕТАЛИК": ["Oksit Kırmızı Metalik", "Oxide Red Metallic"],
        "ОКСИДНО ЧЕРВЕНО": ["Oksit Kırmızı", "Oxide Red"],
        "ОЛОВЕН МЕТАЛИК": ["Kurşun Metalik", "Lead Metallic"],
        "ОРАНЖ": ["Turuncu", "Orange"],
        "ОРАНЖ - ЧЕРВЕН": ["Turuncu - Kırmızı", "Orange - Red"],
        "ОРАНЖ МЕТАЛИК": ["Turuncu Metalik", "Orange Metallic"],
        "ОРАНЖ, СИВ": ["Turuncu, Gri", "Orange, Grey"],
        "ОРАНЖ-БЯЛ": ["Turuncu - Beyaz", "Orange - White"],
        "ОРАНЖЕВ": ["Turuncu", "Orange"],
        "ОРАНЖЕВ МЕТАЛИК": ["Turuncu Metalik", "Orange Metallic"],
        "ОСН. БЕЖОВ, ДОП. СИН": ["Ana Bej, Ek Mavi", "Main Beige, Secondary Blue"],
        "ОСН. ЧЕРВЕН, ДОП. ЧЕР": ["Ana Kırmızı, Ek Siyah", "Main Red, Secondary Black"],
        "ОСН.СИН,ДОП.ЗЕЛЕН": ["Ana Mavi, Ek Yeşil", "Main Blue, Secondary Green"],
        "ОХРА": ["Oker", "Ochre"],
        "ПЕРЛЕН СИН": ["İnci Mavi", "Pearl Blue"],
        "ПЕТРОЛЕНО ЗЕЛЕН": ["Petrol Yeşil", "Petrol Green"],
        "ПЛАТИНА МЕТАЛИК": ["Platin Metalik", "Platinum Metallic"],
        "ПУРПУР": ["Mor", "Purple"],
        "ПЯСЪЧНО БЕЖОВ": ["Kum Beji", "Sand Beige"],
        "ПЯСЪЧНО БЕЖОВ МЕТАЛИК": ["Kum Beji Metalik", "Sand Beige Metallic"],
        "РЕЗЕДА": ["Reseda", "Reseda"],
        "РЕЗЕДА МЕТАЛИК": ["Reseda Metalik", "Reseda Metallic"],
        "РЕЗЕДА-ЖЪЛТО": ["Reseda - Sarı", "Reseda - Yellow"],
        "РОЗОВ": ["Pembe", "Pink"],
        "РОЗОВ И БЯЛ": ["Pembe ve Beyaz", "Pink and White"],
        "РОЗОВ МЕТАЛИК": ["Pembe Metalik", "Pink Metallic"],
        "СВЕТЛО БЕЖОВ": ["Açık Bej", "Light Beige"],
        "СВЕТЛО ВИОЛЕТОВ": ["Açık Viyole", "Light Violet"],
        "СВЕТЛО ЖЪЛТ": ["Açık Sarı", "Light Yellow"],
        "СВЕТЛО ЗЕЛЕН": ["Açık Yeşil", "Light Green"],
        "СВЕТЛО ЗЕЛЕН МЕТАЛИК": ["Açık Yeşil Metalik", "Light Green Metallic"],
        "СВЕТЛО ЗЕЛЕН С ЧЕРВ.ЛЕНТИ": ["Kırmızı Şeritli Açık Yeşil", "Light Green with Red Stripes"],
        "СВЕТЛО ЗЕЛЕН/СИВ": ["Açık Yeşil / Gri", "Light Green / Grey"],
        "СВЕТЛО КАФЯВ": ["Açık Kahverengi", "Light Brown"],
        "СВЕТЛО КАФЯВ МЕТАЛИК": ["Açık Kahverengi Metalik", "Light Brown Metallic"],
        "СВЕТЛО СИВ": ["Açık Gri", "Light Grey"],
        "СВЕТЛО СИВ - РОЗОВ": ["Açık Gri - Pembe", "Light Grey - Pink"],
        "СВЕТЛО СИВ МЕТАЛИК": ["Açık Gri Metalik", "Light Grey Metallic"],
        "СВЕТЛО СИВ-ЧЕР": ["Açık Gri - Siyah", "Light Grey - Black"],
        "СВЕТЛО СИН": ["Açık Mavi", "Light Blue"],
        "СВЕТЛО СИН / ВИОЛЕТОВ": ["Açık Mavi / Viyole", "Light Blue / Violet"],
        "СВЕТЛО СИН - СИВ": ["Açık Mavi - Gri", "Light Blue - Grey"],
        "СВЕТЛО СИН - ТЪМНО СИН": ["Açık Mavi - Koyu Mavi", "Light Blue - Dark Blue"],
        "СВЕТЛО СИН, ДОП. БЯЛ": ["Açık Mavi, Ek Beyaz", "Light Blue, Secondary White"],
        "СВЕТЛО СИН МЕТАЛИК": ["Açık Mavi Metalik", "Light Blue Metallic"],
        "СВЕТЛО СИН/БЯЛ": ["Açık Mavi / Beyaz", "Light Blue / White"],
        "СВЕТЛО СИН,ТЪМНО СИН": ["Açık Mavi, Koyu Mavi", "Light Blue, Dark Blue"],
        "СВЕТЛО СРЕБРИСТ МЕТАЛИК": ["Açık Gümüş Metalik", "Light Silver Metallic"],
        "СВЕТЛО ЧЕРВЕН": ["Açık Kırmızı", "Light Red"],
        "СВЕТЛО ЧЕРВЕН МЕТАЛИК": ["Açık Kırmızı Metalik", "Light Red Metallic"],
        "СИВ": ["Gri", "Grey"],
        "СИВ И БЯЛ": ["Gri ve Beyaz", "Grey and White"],
        "СИВ И ЧЕР": ["Gri ve Siyah", "Grey and Black"],
        "СИВ МЕТАЛИК": ["Gri Metalik", "Grey Metallic"],
        "СИВОЗЕЛЕН": ["Gri Yeşil", "Grey Green"],
        "СИВОЗЕЛЕН МЕТАЛИК": ["Gri Yeşil Metalik", "Grey Green Metallic"],
        "СИВО-СИН": ["Gri Mavi", "Grey Blue"],
        "СИГНАЛНО ЧЕРВЕН": ["Sinyal Kırmızı", "Signal Red"],
        "СИГНАЛНО ЧЕРВЕН МЕТАЛИК": ["Sinyal Kırmızı Metalik", "Signal Red Metallic"],
        "СИН": ["Mavi", "Blue"],
        "СИН, ДОП. МАСЛ. ЗЕЛЕН": ["Mavi, Ek Zeytin Yeşili", "Blue, Secondary Olive Green"],
        "СИН И БЯЛ": ["Mavi ve Beyaz", "Blue and White"],
        "СИН И ЖЪЛТ": ["Mavi ve Sarı", "Blue and Yellow"],
        "СИН И ЗЕЛЕН": ["Mavi ve Yeşil", "Blue and Green"],
        "СИН И СИВ": ["Mavi ve Gri", "Blue and Grey"],
        "СИН И ЧЕРВЕН": ["Mavi ve Kırmızı", "Blue and Red"],
        "СИН МЕТАЛИК": ["Mavi Metalik", "Blue Metallic"],
        "СИН С ЖЪЛТА ЛЕНТА": ["Sarı Şeritli Mavi", "Blue with Yellow Stripe"],
        "СИН-ЗЕЛЕН": ["Mavi - Yeşil", "Blue - Green"],
        "СИНЬОЗЕЛЕН МЕТАЛИК": ["Mavi Yeşil Metalik", "Blue Green Metallic"],
        "СЛ КОСТ/Т.КАФЯВ": ["Fildişi / Koyu Kahverengi", "Ivory / Dark Brown"],
        "СЛОНОВА КОСТ": ["Fildişi", "Ivory"],
        "СЛОНОВА КОСТ МЕТАЛИК": ["Fildişi Metalik", "Ivory Metallic"],
        "СРЕБРИСТ": ["Gümüş", "Silver"],
        "СРЕБРИСТ МЕТАЛИК": ["Gümüş Metalik", "Silver Metallic"],
        "СТАРО ЗЛАТО": ["Eski Altın", "Antique Gold"],
        "ТУРСКО СИН": ["Turkuaz", "Turquoise"],
        "ТЪМНО БЕЖОВ": ["Koyu Bej", "Dark Beige"],
        "ТЪМНО БЕЖОВ МЕТАЛИК": ["Koyu Bej Metalik", "Dark Beige Metallic"],
        "ТЪМНО ВИОЛЕТОВ": ["Koyu Viyole", "Dark Violet"],
        "ТЪМНО ЖЪЛТ": ["Koyu Sarı", "Dark Yellow"],
        "ТЪМНО ЖЪЛТ И БЯЛ": ["Koyu Sarı ve Beyaz", "Dark Yellow and White"],
        "ТЪМНО ЖЪЛТ МЕТАЛИК": ["Koyu Sarı Metalik", "Dark Yellow Metallic"],
        "ТЪМНО ЗЕЛЕН": ["Koyu Yeşil", "Dark Green"],
        "ТЪМНО ЗЕЛЕН И СВЕТЛО СИВ": ["Koyu Yeşil ve Açık Gri", "Dark Green and Light Grey"],
        "ТЪМНО ЗЕЛЕН МЕТАЛИК": ["Koyu Yeşil Metalik", "Dark Green Metallic"],
        "ТЪМНО КАФЯВ": ["Koyu Kahverengi", "Dark Brown"],
        "ТЪМНО КАФЯВ МЕТАЛИК": ["Koyu Kahverengi Metalik", "Dark Brown Metallic"],
        "ТЪМНО ЛИЛАВ": ["Koyu Lila", "Dark Lilac"],
        "ТЪМНО РЕЗЕДА": ["Koyu Reseda", "Dark Reseda"],
        "ТЪМНО РЕЗЕДА МЕТАЛИК": ["Koyu Reseda Metalik", "Dark Reseda Metallic"],
        "ТЪМНО СИВ": ["Koyu Gri", "Dark Grey"],
        "ТЪМНО СИВ МЕТАЛИК": ["Koyu Gri Metalik", "Dark Grey Metallic"],
        "ТЪМНО СИН": ["Koyu Mavi", "Dark Blue"],
        "ТЪМНО СИН МЕТАЛИК": ["Koyu Mavi Metalik", "Dark Blue Metallic"],
        "ТЪМНО ЧЕРВЕН": ["Koyu Kırmızı", "Dark Red"],
        "ТЪМНО ЧЕРВЕН МЕТАЛИК": ["Koyu Kırmızı Metalik", "Dark Red Metallic"],
        "ТЮТЮНЕВ": ["Tütün", "Tobacco"],
        "ХРОМОВО ЗЕЛЕН": ["Krom Yeşili", "Chrome Green"],
        "ХРОМОВО ЗЕЛЕН МЕТАЛИК": ["Krom Yeşili Metalik", "Chrome Green Metallic"],
        "ЧЕР И БЯЛ": ["Siyah ve Beyaz", "Black and White"],
        "ЧЕРВЕН": ["Kırmızı", "Red"],
        "ЧЕРВЕН - МАРОН МЕТАЛИК": ["Kırmızı - Maron Metalik", "Red - Maroon Metallic"],
        "ЧЕРВЕН И БЯЛ": ["Kırmızı ve Beyaz", "Red and White"],
        "ЧЕРВЕН И СИН": ["Kırmızı ve Mavi", "Red and Blue"],
        "ЧЕРВЕН МЕТАЛИК": ["Kırmızı Metalik", "Red Metallic"],
        "ЧЕРВЕН-ЖЪЛТ": ["Kırmızı - Sarı", "Red - Yellow"],
        "ЧЕРВЕН,СИВ": ["Kırmızı, Gri", "Red, Grey"],
        "ЧЕРЕН": ["Siyah", "Black"],
        "ЧЕРЕН - ПЕРЛА": ["Siyah İnci", "Black Pearl"],
        "ЧЕРЕН - ЧЕРВЕН": ["Siyah - Kırmızı", "Black - Red"],
        "ЧЕРЕН МЕТАЛИК": ["Siyah Metalik", "Black Metallic"],
        "ЧЕРЕН, СИВ": ["Siyah, Gri", "Black, Grey"],
        "ЧЕРНО - БОРДО": ["Siyah - Bordo", "Black - Burgundy"],
        "ШАМПАНСКО": ["Şampanya", "Champagne"],
        "Лични нужди": ["Hususi (kişisel kullanım)", "Personal use"],
        "Служебни нужди": ["Resmî kullanım", "Official use"],
        "Таксиметрови услуги": ["Taksi hizmeti", "Taxi service"],
        "Военен": ["Askeri", "Military"],
        "Отдаване под наем": ["Kiralama", "Rental"],
        "Учебни цели": ["Eğitim amaçlı", "Educational use"],
        "Производствена дейност": ["Üretim faaliyeti", "Production activity"],
        "Отдаване на лизинг": ["Leasing", "Leasing"],
        "Превоз на опасни товари": ["Tehlikeli madde taşımacılığı", "Carriage of dangerous goods"],
        "Специален режим на движение": ["Özel hareket rejimi", "Special traffic regime"],
        "Участия в състезания": ["Yarışmalara katılım", "Racing events"],
        "Куриерска дейност": ["Kurye faaliyeti", "Courier activity"],
        "Бензин": ["Benzin", "Petrol"],
        "Дизел": ["Dizel", "Diesel"],
        "БЕНЗИН/ВТЕЧНЕН НЕФТЕН ГАЗ": ["Benzin/LPG", "Petrol/LPG"],
        "БЕНЗИН/Е85": ["Benzin/E85", "Petrol/E85"],
        "Електродвигател": ["Elektrik motoru", "Electric motor"],
        "БИОГОРИВО": ["Biyoyakıt", "Biofuel"],
        "ВОДОРОДНО ГОРИВО": ["Hidrojen yakıtı", "Hydrogen fuel"],
        "ВТЕЧНЕН НЕФТЕН ГАЗ": ["LPG", "LPG"],
        "ГАЗ": ["Gaz", "Gas"],
        "ДИЗЕЛ/ЕЛЕКТРИЧЕСТВО": ["Dizel/Elektrik", "Diesel/Electric"],
        "ДИЗЕЛ/ПРИРОДЕН ГАЗ": ["Dizel/Doğal gaz", "Diesel/Natural gas"],
        "ПРИРОДЕН ГАЗ": ["Doğal gaz", "Natural gas"],
        "БЕНЗИН/ГАЗ": ["Benzin/Gaz", "Petrol/Gas"],
        "БЕНЗИН/ЕЛЕКТРИЧЕСТВО": ["Benzin/Elektrik", "Petrol/Electric"],
        "Ван": ["Van", "Van"],
        "Кабрио": ["Cabrio", "Convertible"],
        "Катафалка": ["Cenaze aracı", "Hearse"],
        "Комби": ["Station wagon", "Station wagon"],
        "Купе": ["Coupé", "Coupé"],
        "Лимузина": ["Limuzin", "Limousine"],
        "Линейка": ["Ambulans", "Ambulance"],
        "Миниван": ["Minivan", "Minivan"],
        "Пикап": ["Pickup", "Pickup"],
        "Седан": ["Sedan", "Sedan"],
        "Хечбек": ["Hatchback", "Hatchback"],
        "Лек автомобил до 120 Kw": ["120 kW'a kadar otomobil", "Car up to 120 kW"],
        "Лек автомобил над 120 Kw": ["120 kW üzeri otomobil", "Car over 120 kW"],
        "Микробуси и ЛТ автомобили до 3.5 тона": ["3.5 tona kadar minibüs ve hafif ticari araç", "Minibuses and light commercial vehicles up to 3.5 t"],
        "Мотопеди, мотоциклети, АТВ": ["Moped, motosiklet, ATV", "Mopeds, motorcycles, ATVs"],
        "Багажни и къмпинг ремаркета": ["Bagaj ve kamp römorkları", "Luggage and camping trailers"],
        "Товарни автомобили до 3.5 - 20 тона": ["3.5 - 20 ton arası kamyon", "Trucks from 3.5 to 20 t"],
        "Товарни автомобили над 20 тона": ["20 ton üzeri kamyon", "Trucks over 20 t"],
        "Седлови влекач без прикач. у-ства": ["Bağlantı tertibatı olmayan çekici", "Tractor unit without coupling device"],
        "Товарни ремаркета до 10 тона": ["10 tona kadar yük römorku", "Truck trailers up to 10 t"],
        "Товарни ремаркета над 10 тона": ["10 ton üzeri yük römorku", "Truck trailers over 10 t"],
        "Автобуси до 10 - 20 места": ["10 - 20 koltuklu otobüs", "Buses with 10 - 20 seats"],
        "Автобуси над 20 - 40 места": ["20 - 40 koltuklu otobüs", "Buses with 20 - 40 seats"],
        "Автобуси над 40 места": ["40 koltuk üzeri otobüs", "Buses over 40 seats"],
        "Тролейбуси": ["Troleybüs", "Trolleybuses"],
        "Вътрешно заводски транспорт": ["Fabrika içi taşıma", "In-plant transport"],
        "Строителна и земеделска техн.": ["İnşaat ve tarım ekipmanı", "Construction and agricultural equipment"],
        "ДА": ["Evet", "Yes"],
        "НЕ": ["Hayır", "No"],
        "1 месеца": ["1 Ay", "1 month"],
        "2 месеца": ["2 Ay", "2 months"],
        "3 месеца": ["3 Ay", "3 months"],
        "15 дни": ["15 Gün", "15 days"],
        // The wordings the live pages print that the 17.11.2026 capture did not
        // have (reported from the kiosk): the vehicle lists were reworded, the
        // campers and the three-wheelers joined them and "техн." is spelled
        // out. The band rules and the word table cover a new combination of
        // these words as well.
        "Кемпери": ["Karavanlar", "Campers"],
        "Кемпер": ["Karavan", "Camper"],
        "Каравани": ["Karavanlar", "Caravans"],
        "Къмпинг и багажни ремаркета": ["Kamp ve bagaj römorkları", "Camping and luggage trailers"],
        "Къмпинг ремаркета": ["Kamp römorkları", "Camping trailers"],
        "Багажни ремаркета": ["Bagaj römorkları", "Luggage trailers"],
        "Багажни и къмпинг ремаркета": ["Bagaj ve kamp römorkları", "Luggage and camping trailers"],
        "Строителна и земеделска техника": [
          "İnşaat ve tarım ekipmanı",
          "Construction and agricultural equipment"
        ],
        "Строителна и земеделска техн.": [
          "İnşaat ve tarım ekipmanı",
          "Construction and agricultural equipment"
        ],
        "Мотоциклети, мотопеди, АТВ, триколки до 350 куб.": [
          "350 cm³'e kadar motosiklet, moped, ATV, üç tekerli",
          "Motorcycles, mopeds, ATVs, tricycles up to 350 cm³"
        ],
        "Мотопеди, мотоциклети, АТВ, триколки до 350 куб.": [
          "350 cm³'e kadar motosiklet, moped, ATV, üç tekerli",
          "Motorcycles, mopeds, ATVs, tricycles up to 350 cm³"
        ],
        "Мотоциклети, мотопеди, АТВ, триколки над 350 куб.": [
          "350 cm³ üzeri motosiklet, moped, ATV, üç tekerli",
          "Motorcycles, mopeds, ATVs, tricycles over 350 cm³"
        ],
        "Мотоциклети, мотопеди, АТВ до 350 куб.": [
          "350 cm³'e kadar motosiklet, moped, ATV",
          "Motorcycles, mopeds, ATVs up to 350 cm³"
        ],
        "Мотопеди, мотоциклети, АТВ до 350 куб.": [
          "350 cm³'e kadar motosiklet, moped, ATV",
          "Motorcycles, mopeds, ATVs up to 350 cm³"
        ],
        // The vehicle kinds reworded: "техн." spelled out and the campers /
        // three-wheelers added (see above).
        "Микробуси и леки товарни автомобили до 3.5 тона": [
          "3.5 tona kadar minibüs ve hafif ticari araç",
          "Minibuses and light commercial vehicles up to 3.5 t"
        ]
      };

      // Built once: the folded portal word -> { tr, en, bg }.
      var autoOptionMap = null;
      var autoOptionLookup = function () {
        if (autoOptionMap) return autoOptionMap;
        autoOptionMap = {};
        // The portal's own lists first: an exact entry always wins over the
        // general word table.
        Object.keys(AUTO_OPTION_EXACT).forEach(function (text) {
          var key = autoFold(text);
          if (!key) return;
          var row = AUTO_OPTION_EXACT[text];
          // Bulgarian is the portal's own language: an empty bg lets the
          // caller keep the portal's own text (its casing included).
          autoOptionMap[key] = { tr: row[0], en: row[1], bg: "" };
        });
        AUTO_OPTION_ROWS.forEach(function (row) {
          var entry = { tr: row[2], en: row[3], bg: row[4] };
          for (var i = 0; i < 2; i += 1) {
            var key = autoFold(row[i]);
            if (key && !autoOptionMap[key]) autoOptionMap[key] = entry;
          }
        });
        Object.keys(AUTO_OPTION_WORDS).forEach(function (word) {
          var key = autoFold(word);
          if (key && !autoOptionMap[key]) autoOptionMap[key] = AUTO_OPTION_WORDS[word];
        });
        return autoOptionMap;
      };
      // One option's text in the wizard's language, or "" when the option is
      // not made of words the wizard knows: the caller then shows the portal's
      // own text, so a model or an unknown wording is never mangled.
      var autoOptionText = function (text) {
        var raw = String(text == null ? "" : text).replace(/\s+/g, " ").trim();
        if (!raw) return "";
        var map = autoOptionLookup();
        var lang = autoLangKey();
        var whole = autoFold(raw);
        if (map[whole]) return map[whole][lang] || "";
        // Bulgarian is the portal's own language: everything the exact rows do
        // not name is shown as the portal wrote it (casing included).
        if (lang === "bg") return "";
        var band = autoBandText(raw, lang);
        if (band) return band;
        // Words only: the signs fold away ("ЧЕРЕН - ПЕРЛА" -> "Siyah İnci").
        var words = whole.split(" ").filter(Boolean);
        if (words.length >= 2) {
          var wordOut = [];
          var allKnown = true;
          for (var w = 0; w < words.length; w += 1) {
            var wEntry = map[words[w]];
            if (!wEntry) {
              allKnown = false;
              break;
            }
            var wText = wEntry[lang] || "";
            if (wText) wordOut.push(wText);
          }
          if (allKnown && wordOut.length) return wordOut.join(" ");
        }
        // Mixed text with numbers or brackets ("Бензин/Газ", "120 kW"): numbers
        // and separators stay as the portal wrote them, every word is
        // translated.
        var pieces = raw.split(/(\s+|[()[\]{},./\\\-–—+:;])/);
        var out = [];
        var known = 0;
        for (var i = 0; i < pieces.length; i += 1) {
          var piece = pieces[i];
          if (!piece) continue;
          if (/^[\s()[\]{},./\\\-–—+:;]+$/.test(piece)) {
            out.push(piece);
            continue;
          }
          if (/^[0-9]+([.,][0-9]+)?$/.test(piece)) {
            out.push(piece);
            known += 1;
            continue;
          }
          var numUnit = /^([0-9]+(?:[.,][0-9]+)?)([a-zA-Z\u00C0-\u024F\u0400-\u04FF]+)$/.exec(piece);
          if (numUnit) {
            var unit = map[autoFold(numUnit[2])];
            if (!unit || !unit[lang]) return "";
            out.push(numUnit[1] + " " + unit[lang]);
            known += 1;
            continue;
          }
          var folded = autoFold(piece);
          var entry = folded ? map[folded] : null;
          if (!entry) return "";
          var pieceText = entry[lang] || "";
          if (pieceText) out.push(pieceText);
          known += 1;
        }
        if (!known) return "";
        var joined = out.join("").replace(/\s+/g, " ").replace(/\s+([.,;:])/g, "$1").trim();
        return joined && joined !== raw ? joined : "";
      };
      // The volume / tonnage / seats bands: "Леки автомобили до 1200 см3",
      // "Леки автомобили от 1201 см3 до 1300 см3", "Товарни автомобили с
      // товароносимост от 3.5 т. до 5 т.", "Мотоциклети, мотопеди до 350
      // куб.см", "Автобуси над 20 места до 40 места" and "Леки автомобили над
      // 7 места и автобуси до 20 места". Turkish puts the number first ("1200
      // cm³'e kadar otomobil"), so these are built from the class, the numbers
      // and the unit instead of translated word by word.
      var AUTO_BAND_CLASSES = [
        [/^(леки автомобили|леки автомобил|лек автомобил|леки автомобила|автомобили|автомобил|леки|лек)$/, { tr: "otomobil", en: "Passenger cars" }],
        [
          /^(товарни автомобили|товарни автомобил|товарен автомобил|товарни|товарен|камиони|камион)$/,
          {
            tr: "kamyonet",
            en: "Trucks",
            trPayload: "taşıma kapasiteli kamyonet",
            enPayload: "Trucks with payload"
          }
        ],
        [/^(автобуси|автобус)$/, { tr: "otobüs", en: "Buses" }],
        [/^(микробуси|микробус)$/, { tr: "minibüs", en: "Minibuses" }],
        [/^(мотоциклети|мотоциклет)$/, { tr: "motosiklet", en: "Motorcycles" }],
        [/^(мотопеди|мотопед)$/, { tr: "moped", en: "Mopeds" }],
        /* The live pages list the three-wheelers, the ATVs and the campers
           beside the motorcycles: "Мотоциклети, мотопеди, АТВ, триколки до 350
           куб." (the compound class is split at the commas and every part is
           named here). */
        [/^(атв|atv)$/, { tr: "ATV", en: "ATV" }],
        [/^(триколки|триколка)$/, { tr: "üç tekerli", en: "Tricycles" }],
        [/^(кемпери|кемпер|каравани|каравана)$/, { tr: "karavan", en: "Campers" }],
        [/^(ремаркета|ремарке)$/, { tr: "römork", en: "Trailers" }],
        [/^(багажни ремаркета|багажно ремарке)$/, { tr: "bagaj römorku", en: "Luggage trailers" }],
        [/^(къмпинг ремаркета|къмпинг ремарке)$/, { tr: "kamp römorku", en: "Camping trailers" }],
        [/^(строителна и земеделска техника|строителна и земеделска техн|строителна техника)$/, { tr: "inşaat ve tarım ekipmanı", en: "Construction and agricultural equipment" }],
        [/^(трактори|трактор)$/, { tr: "traktör", en: "Tractors" }]
      ];
      var AUTO_BAND_UNITS = [
        [/^(см3|cm3|куб ?см|куб)$/, { tr: "cm³", en: "cm³", trUp: "cm³'e" }],
        [/^(kw|кв)$/, { tr: "kW", en: "kW", trUp: "kW'a" }],
        [/^(т|тона)$/, { tr: "ton", en: "t", trUp: "tona" }],
        [/^(кг|kg)$/, { tr: "kg", en: "kg", trUp: "kg'a" }],
        [/^(места|място|пътници)$/, { tr: "koltuk", en: "seats", trUp: "koltuğa" }]
      ];
      var autoLowerFirst = function (text) {
        var value = String(text || "");
        if (!value) return value;
        var first = value.charAt(0);
        return first === first.toLowerCase() ? value : first.toLowerCase() + value.slice(1);
      };
      // Folded the band's own way: numbers keep their decimal point ("3.5 т")
      // and a "³" becomes "3", which autoFold would both break apart. Every
      // spelling of "куб.см" ("куб. см.", "куб см", "куб.см3") folds onto the
      // one unit token "см3".
      var autoBandFold = function (raw) {
        var text = String(raw == null ? "" : raw).toLowerCase();
        try {
          text = text.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
        } catch (e) {}
        return text
          .replace(/\u0307/g, "")
          .replace(/\u0131/g, "i")
          .replace(/\u00b3/g, "3")
          .replace(/куб\.?\s*см\.?(?:3)?/g, "см3")
          .replace(/\s+/g, " ")
          .trim();
      };
      var autoBandClass = function (text) {
        var folded = autoFold(text);
        for (var i = 0; i < AUTO_BAND_CLASSES.length; i += 1) {
          if (AUTO_BAND_CLASSES[i][0].test(folded)) return AUTO_BAND_CLASSES[i][1];
        }
        return null;
      };
      // A class printed with a qualifier ("Товарни автомобили с товароносимост
      // до 1.5 т.") still names the class at its start: the longest matching
      // leading run of words is the class.
      var autoBandClassPart = function (text) {
        var folded = autoFold(text);
        if (!folded) return null;
        var direct = autoBandClass(folded);
        if (direct) return direct;
        var words = folded.split(" ");
        for (var n = words.length - 1; n >= 1; n -= 1) {
          var hit = autoBandClass(words.slice(0, n).join(" "));
          if (hit) return hit;
        }
        return null;
      };
      // The class words of one band, in the wizard's language: a compound
      // class ("Мотоциклети, мотопеди") reads every comma-separated part, and
      // "с товароносимост" turns the class into the payload wording ("Trucks
      // with payload" / "taşıma kapasiteli kamyonet").
      var autoBandNames = function (classText, lang, payload) {
        if (!classText) return "";
        var parts = String(classText).split(",");
        var names = [];
        for (var i = 0; i < parts.length; i += 1) {
          var part = parts[i].trim();
          if (!part) continue;
          var cls = autoBandClassPart(part);
          if (!cls) return "";
          var name = lang === "tr" ? cls.tr : cls.en;
          if (payload && lang === "tr" && cls.trPayload) name = cls.trPayload;
          if (payload && lang !== "tr" && cls.enPayload) name = cls.enPayload;
          if (!name) return "";
          // "ATV" stays "ATV": only a name that is not all caps is lowered to
          // read inside the list ("Motorcycles, mopeds, ATV").
          if (names.length && lang !== "tr" && name !== name.toUpperCase()) name = autoLowerFirst(name);
          names.push(name);
        }
        return names.join(", ");
      };
      var autoBandUnit = function (text) {
        var folded = autoFold(text);
        if (!folded) return null;
        for (var j = 0; j < AUTO_BAND_UNITS.length; j += 1) {
          if (AUTO_BAND_UNITS[j][0].test(folded)) return AUTO_BAND_UNITS[j][1];
        }
        return null;
      };
      var autoBandText = function (raw, lang) {
        if (lang === "bg") return "";
        var text = autoBandFold(raw);
        // Two bands in one option ("Леки автомобили над 7 места и автобуси до
        // 20 места"): each half is translated on its own and joined again.
        var andParts = text.split(/\s+и\s+/);
        if (andParts.length > 1) {
          var joinedParts = [];
          var allBands = true;
          for (var a = 0; a < andParts.length; a += 1) {
            var one = autoBandText(andParts[a], lang);
            if (!one) {
              allBands = false;
              break;
            }
            if (a > 0 && lang !== "tr") one = autoLowerFirst(one);
            joinedParts.push(one);
          }
          if (allBands && joinedParts.length) {
            return joinedParts.join(lang === "tr" ? " ve " : " and ");
          }
        }
        var m = /^(.*?)\s*(от|до|над|под)\s+([0-9]+(?:[.,][0-9]+)?)\s*([^\s]+)?(?:\s+(?:до|и)\s+([0-9]+(?:[.,][0-9]+)?)\s*([^\s]+)?)?$/.exec(text);
        if (!m) return "";
        var classText = m[1] || "";
        var name = classText
          ? autoBandNames(classText, lang, /товароносимост/.test(autoBandFold(classText)))
          : "";
        if (classText && !name) return "";
        var num1 = m[3];
        var unit1 = autoBandUnit(m[4]) || autoBandUnit(m[6]);
        var num2 = m[5] || "";
        var unit2 = autoBandUnit(m[6]) || unit1;
        if (!unit1) return "";
        var out = "";
        if (m[2] === "от") {
          if (num2) {
            out = lang === "tr"
              ? num1 + " - " + num2 + " " + unit1.tr + " arası"
              : "from " + num1 + " to " + num2 + " " + unit2.en;
          } else {
            out = lang === "tr"
              ? num1 + " " + unit1.tr + " ve üzeri"
              : "from " + num1 + " " + unit1.en;
          }
        } else if (m[2] === "над") {
          if (num2) {
            // "Автобуси над 20 места до 40 места": a lower and an upper bound
            // in one option - neither may be dropped.
            out = lang === "tr"
              ? num1 + " " + unit1.tr + " üzeri " + num2 + " " + (unit2.trUp || unit2.tr) + " kadar"
              : "over " + num1 + " " + unit1.en + " up to " + num2 + " " + unit2.en;
          } else {
            out = lang === "tr" ? num1 + " " + unit1.tr + " üzeri" : "over " + num1 + " " + unit1.en;
          }
        } else if (m[2] === "под") {
          out = lang === "tr" ? num1 + " " + unit1.tr + " altı" : "under " + num1 + " " + unit1.en;
        } else {
          out = lang === "tr"
            ? num1 + " " + (unit1.trUp || unit1.tr) + " kadar"
            : "up to " + num1 + " " + unit1.en;
        }
        if (!name) {
          if (lang !== "tr" && out) out = out.charAt(0).toUpperCase() + out.slice(1);
          return out;
        }
        return lang === "tr" ? out + " " + name : name + " " + out;
      };
      // The make and model lists open on "Another (I'll type it in myself)":
      // the customer types a make / model the portal's list does not offer into
      // the Other brand / Other model box (the portal's list stays one tap
      // away). Picking it selects the portal's own "other" option when the list
      // has one, and otherwise leaves the list on its empty placeholder.
      var AUTO_OTHER_KEYS = { make: 1, model: 1 };
      var autoIsOtherOption = function (text) {
        var folded = autoFold(text);
        return /^(друга|друг|друга марка|друг модел|other|other mark|other brand|other model|diğer|diger|diğer marka|diğer model)$/.test(folded);
      };
      var autoPickOther = function (portal) {
        var list = portal && portal.options ? portal.options : [];
        var emptyIndex = -1;
        var otherIndex = -1;
        for (var i = 0; i < list.length; i += 1) {
          var opt = list[i];
          if (otherIndex === -1 && autoIsOtherOption(String((opt && opt.text) || ""))) {
            otherIndex = i;
          }
          if (
            emptyIndex === -1 &&
            EMPTY_VALUES.indexOf(norm(opt && opt.value)) !== -1 &&
            bareChoiceText(String((opt && opt.text) || "")) === ""
          ) {
            emptyIndex = i;
          }
        }
        if (otherIndex !== -1) return otherIndex;
        return emptyIndex;
      };
      // The make / model lists are proper names. The portal prints some of them
      // in Cyrillic ("АУДИ", "МЕРЦЕДЕС"): the customer reads them in Latin when
      // English or Turkish is chosen.
      var AUTO_MAKE_LATIN = {
        "ауди": "AUDI", "бмв": "BMW", "мерцедес": "MERCEDES", "мерцедес бенц": "MERCEDES-BENZ",
        "фолксваген": "VOLKSWAGEN", "волксваген": "VOLKSWAGEN", "опел": "OPEL", "форд": "FORD",
        "рено": "RENAULT", "пежо": "PEUGEOT", "ситроен": "CITROEN", "тойота": "TOYOTA",
        "хонда": "HONDA", "хюндай": "HYUNDAI", "хюндаи": "HYUNDAI", "киа": "KIA",
        "нисан": "NISSAN", "мазда": "MAZDA", "шкода": "SKODA", "сеат": "SEAT",
        "шевролет": "CHEVROLET", "фиат": "FIAT", "дачия": "DACIA", "лада": "LADA",
        "ваз": "VAZ", "волво": "VOLVO", "субару": "SUBARU", "мицубиши": "MITSUBISHI",
        "сузуки": "SUZUKI", "лексус": "LEXUS", "алфа ромео": "ALFA ROMEO",
        "ягуар": "JAGUAR", "ленд ровър": "LAND ROVER", "рейндж ровър": "RANGE ROVER",
        "мини": "MINI", "порше": "PORSCHE", "тесла": "TESLA", "джип": "JEEP",
        "додж": "DODGE", "крайслер": "CHRYSLER", "ивеко": "IVECO", "скания": "SCANIA",
        "ман": "MAN", "даф": "DAF", "тата": "TATA", "инфинити": "INFINITI",
        "кадилак": "CADILLAC", "бюик": "BUICK", "москвич": "MOSKVICH", "газ": "GAZ",
        "зил": "ZIL", "камаз": "KAMAZ"
      };
      var AUTO_TRANSLIT = {
        "а": "a", "б": "b", "в": "v", "г": "g", "д": "d", "е": "e", "ж": "zh",
        "з": "z", "и": "i", "й": "y", "к": "k", "л": "l", "м": "m", "н": "n",
        "о": "o", "п": "p", "р": "r", "с": "s", "т": "t", "у": "u", "ф": "f",
        "х": "h", "ц": "ts", "ч": "ch", "ш": "sh", "щ": "sht", "ъ": "a",
        "ь": "y", "ю": "yu", "я": "ya"
      };
      var autoTranslit = function (text) {
        var raw = String(text == null ? "" : text).replace(/\s+/g, " ").trim();
        if (!raw) return "";
        var known = AUTO_MAKE_LATIN[autoFold(raw)];
        if (known) return known;
        var out = "";
        for (var i = 0; i < raw.length; i += 1) {
          var ch = raw.charAt(i);
          var lower = ch.toLowerCase();
          var latin = AUTO_TRANSLIT[lower];
          if (!latin) {
            out += ch;
            continue;
          }
          out += ch === lower
            ? latin
            : latin.charAt(0).toUpperCase() + latin.slice(1);
        }
        return out.replace(/\s+/g, " ").trim();
      };
      // One option's text for one control: the make and model lists are proper
      // names, so a Cyrillic brand is shown in Latin instead of left in
      // Bulgarian (the Bulgarian wizard keeps the portal's own Cyrillic).
      var autoOptionTextFor = function (portal, text) {
        var translated = autoOptionText(text);
        if (translated) return translated;
        var key = "";
        try { key = autoFieldKeyFor(portal); } catch (e) {}
        if ((key === "make" || key === "model") && autoLangKey() !== "bg") {
          var raw = String(text == null ? "" : text).replace(/\s+/g, " ").trim();
          if (/[\u0400-\u04FF]/.test(raw)) return autoTranslit(raw);
        }
        return "";
      };
      var AUTO_COUNTRY_CODES = (
        "AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS XK YE YT ZA ZM ZW"
      ).split(" ");
      var AUTO_COUNTRY_NAME_FIX = {
        TR: { tr: "Türkiye", en: "Turkey", bg: "Турция" },
        GB: { tr: "Birleşik Krallık", en: "United Kingdom", bg: "Обединено кралство" },
        US: {
          tr: "Amerika Birleşik Devletleri",
          en: "United States",
          bg: "Съединени американски щати"
        }
      };
      var AUTO_COUNTRY_ALIASES = {
        TR: ["turkiye", "turkey", "турция", "turkiye cumhuriyeti"],
        US: ["usa", "us", "united states", "amerika", "abd", "сащ", "сша", "съединени американски щати"],
        GB: ["uk", "united kingdom", "great britain", "england", "britain", "velikobritaniya", "angliya", "великобритания", "англия", "обединено кралство"],
        NL: ["holland", "holanda", "hollanda", "холандия", "нидерландия"],
        AE: ["uae", "united arab emirates", "bae", "oae", "оае"],
        CZ: ["czech republic", "czechia", "чехия", "чешка"],
        MK: ["macedonia", "north macedonia", "makedonya", "kuzey makedonya", "македония", "северна македония"],
        XK: ["kosovo", "kosova", "косово"],
        RU: ["russia", "russian federation", "rusya", "русия", "руска федерация"],
        KR: ["south korea", "korea", "güney kore", "южна корея"],
        KP: ["north korea", "kuzey kore", "северна корея"],
        ZA: ["south africa", "юар", "южна африка"],
        CD: ["dr congo", "drc", "др конго", "демократична република конго", "конго демократична република", "конго киншаса", "democratic republic of the congo"],
        CG: ["congo", "конго", "конго бразавил", "republic of the congo"],
        CI: ["ivory coast", "cote d ivoire", "кот д ивоар"],
        SZ: ["swaziland", "eswatini", "свазиленд", "есватини"],
        TL: ["east timor", "timor leste", "тимор лесте", "източен тимор"],
        VA: ["vatican", "holy see", "ватикан", "свети престол"],
        SY: ["syria", "сирия", "suriye"],
        IR: ["iran", "иран"],
        EG: ["egypt", "мисър", "egipt"],
        MM: ["myanmar", "burma", "мианмар", "мианма", "мианмар бирма", "бирма"],
        LA: ["laos", "лаос"],
        VN: ["vietnam", "виетнам"],
        MD: ["moldova", "молдова"],
        BO: ["bolivia", "боливия"],
        VE: ["venezuela", "венецуела"],
        TZ: ["tanzania", "танзания"],
        CY: ["cyprus", "кипър", "kibris"],
        SA: ["saudi arabia", "саудитска арабия"],
        PS: ["palestine", "палестина", "палестински територии", "палестински автономни територии"],
        TW: ["taiwan", "тайван"]
      };
      // The country names are looked up once and kept: rendering the country
      // list (every keystroke of its search, every step) asked Intl.DisplayNames
      // for ~200 countries x 4 languages over and over, which made the list
      // crawl on a touch-screen kiosk PC.
      var autoCountryNameCache = {};
      var autoCountryName = function (code, lang) {
        var key = lang === "tr" ? "tr" : lang === "bg" ? "bg" : "en";
        var cacheKey = key + ":" + code;
        if (autoCountryNameCache[cacheKey]) return autoCountryNameCache[cacheKey];
        var fixed = AUTO_COUNTRY_NAME_FIX[code];
        if (fixed && fixed[key]) {
          autoCountryNameCache[cacheKey] = fixed[key];
          return fixed[key];
        }
        var found = "";
        try {
          if (typeof Intl !== "undefined" && Intl.DisplayNames) {
            if (!autoCountryDisplay[key]) {
              autoCountryDisplay[key] = new Intl.DisplayNames([key], { type: "region" });
            }
            var name = autoCountryDisplay[key].of(code);
            if (name && name !== code) found = String(name);
          }
        } catch (e) {}
        if (!found) found = key !== "en" ? autoCountryName(code, "en") : code;
        autoCountryNameCache[cacheKey] = found;
        return found;
      };
      var autoCountryLookupMap = function () {
        if (autoCountryLookup) return autoCountryLookup;
        autoCountryLookup = {};
        var add = function (text, code) {
          var key = autoFold(text);
          if (!key) return;
          if (!autoCountryLookup[key]) autoCountryLookup[key] = code;
        };
        AUTO_COUNTRY_CODES.forEach(function (code) {
          add(code, code);
          add(autoCountryName(code, "bg"), code);
          add(autoCountryName(code, "tr"), code);
          add(autoCountryName(code, "en"), code);
          var aliases = AUTO_COUNTRY_ALIASES[code] || [];
          aliases.forEach(function (alias) {
            add(alias, code);
          });
        });
        return autoCountryLookup;
      };
      var autoCountryCodeFor = function (text, value) {
        var map = autoCountryLookupMap();
        var t = autoFold(text);
        var v = autoFold(value);
        if (v && map[v] && map[v] === v.toUpperCase()) return map[v];
        if (t && map[t]) return map[t];
        if (t.length >= 3) {
          var keys = Object.keys(map);
          var best = "";
          var bestCode = "";
          for (var i = 0; i < keys.length; i += 1) {
            var k = keys[i];
            if (k.length < 4) continue;
            if (t.indexOf(k) !== -1 || k.indexOf(t) !== -1) {
              if (k.length > best.length) {
                best = k;
                bestCode = map[k];
              }
            }
          }
          if (bestCode) return bestCode;
        }
        return "";
      };
      var autoIsCountryControl = function (el) {
        if (!el) return false;
        var tag = String(el.tagName || "").toUpperCase();
        if (tag !== "SELECT" && tag !== "INPUT") return false;
        if (tag === "INPUT") {
          var inputType = String(el.type || "text").toLowerCase();
          if (inputType !== "text" && inputType !== "search") return false;
        }
        var nm = "";
        var id = "";
        try { nm = String(el.name || el.getAttribute("name") || "").toLowerCase(); } catch (e) {}
        try { id = String(el.id || el.getAttribute("id") || "").toLowerCase(); } catch (e) {}
        if (nm === "border.country.id" || id === "border.country.id") return true;
        if (id === "border_country_id" || id === "border_countryid" || id === "border_country") return true;
        try {
          if (el.getAttribute("data-insurance-country") === "1") return true;
        } catch (e) {}
        var text = "";
        try {
          text = autoFold(autoFieldLabel(el) + " " + nearLabel(el));
        } catch (e) {}
        for (var w = 0; w < COUNTRY_WORDS.length; w += 1) {
          var word = autoFold(COUNTRY_WORDS[w]);
          if (word && text.indexOf(word) !== -1) return true;
        }
        return false;
      };
      var autoCountryControl = function () {
        var nodes = document.querySelectorAll ? document.querySelectorAll("select, input") : [];
        for (var i = 0; i < nodes.length; i += 1) {
          if (autoIsCountryControl(nodes[i])) return nodes[i];
        }
        return null;
      };
      // The kiosk never asks the customer these: the alarm and the immobilizer
      // are always "Да" (set silently - see autoForceYes), the number of
      // remote controls is left exactly as the portal shows it, and the key
      // counts ("Бр. оригинални ключове", "Бр. ключове дубликати") are office
      // answers set by autoForceKeys. The worker's own overlay (and the fill
      // pass) still handles them. The starting minute beside the start date is
      // dropped too: the portal already holds a minute (02/00) and the kiosk
      // neither asks nor needs it - the starting hour is its own card
      // (startHour, "Starting time (hours)").
      //
      // The payload ("Товароносимост = F.1 - G (кг)", vehicle.payload) is an
      // office figure the customer never reads off the windscreen: the card is
      // not drawn and the portal's field is left as it is. The ГГО Бонус box
      // (border.IsBorderPromo) is sold with every policy: it is not asked
      // either, and applyGgoBonus keeps it ticked.
      var AUTO_SKIP_KEYS = { alarm: 1, immobilizer: 1, startMinute: 1, payload: 1, ggoBonus: 1 };
      var AUTO_SKIP_WORDS = /дистанционни|дистанционно|remote|kumanda/;
      var AUTO_KEYS_WORDS = /оригиналн[\u0400-\u04ffa-z]*\s*ключ|original\s*keys?|orijinal\s*anahtar|дубликат|duplicate\s*keys?|kopya\s*anahtar|yedek\s*anahtar|originalkeys?|duplicatekeys?|keycount|keynumber|keyqty|\bkeys?\b/;
      var autoSkipControl = function (el) {
        if (!el) return false;
        var key = "";
        try { key = autoFieldKeyFor(el); } catch (e) {}
        if (key && AUTO_SKIP_KEYS[key]) return true;
        var text = "";
        try {
          text = autoFold(
            autoFieldLabel(el) + " " + String((el.getAttribute && el.getAttribute("name")) || "")
          );
        } catch (e) {}
        if (AUTO_SKIP_WORDS.test(text)) return true;
        return AUTO_KEYS_WORDS.test(text);
      };
      var autoControls = function () {
        var out = [];
        var nodes = document.querySelectorAll
          ? document.querySelectorAll("input, select, textarea")
          : [];
        for (var i = 0; i < nodes.length; i += 1) {
          var el = nodes[i];
          if (!el) continue;
          if (el.id === "__insurance_nonturk__") {
            // The non-Turk tax is applied automatically from the country
            // choice (not Turkey), never asked as a customer control.
            continue;
          }
          if (autoIsCountryControl(el)) continue;
          if (autoSkipControl(el)) continue;
          var tag = String(el.tagName || "").toUpperCase();
          var type = String(el.type || "text").toLowerCase();
          if (tag === "INPUT") {
            if (
              type === "hidden" || type === "submit" || type === "button" ||
              type === "reset" || type === "image" || type === "file" ||
              type === "password" || type === "radio"
            ) {
              continue;
            }
          }
          if (isLoginField(el)) continue;
          if (el.disabled) continue;
          if (!visible(el)) continue;
          if (tag === "INPUT" && type === "checkbox") {
            out.push(el);
            continue;
          }
          if (!fillable(el)) continue;
          out.push(el);
        }
        return out;
      };
      // --- Which fields the portal wants filled ----------------------------
      // The portal's own validators say what is required: a required /
      // aria-required control (the HTML attributes), an ASP.NET MVC
      // data-val-required hint, the portal's own validate="required", or a
      // RequiredFieldValidator next to the control (controltovalidate /
      // data-valmsg-for). The kiosk uses this to NAME the missing field
      // ("Declaration is required") instead of the portal's bare
      // "Полето е задължително." which never says which field it means.
      var autoPortalValidators = function () {
        var out = [];
        var nodes = [];
        try {
          nodes = document.querySelectorAll
            ? document.querySelectorAll("span, em, div, label")
            : [];
        } catch (e) {
          nodes = [];
        }
        for (var i = 0; i < nodes.length; i += 1) {
          var n = nodes[i];
          if (!n || typeof n.getAttribute !== "function") continue;
          var target =
            n.getAttribute("controltovalidate") || n.getAttribute("data-valmsg-for") || "";
          if (!target) continue;
          out.push({
            node: n,
            target: String(target),
            text: String(n.innerText || n.textContent || "").trim()
          });
        }
        return out;
      };
      var autoValidatorTargetsControl = function (target, el) {
        var wanted = autoFold(target).replace(/[_\s]+/g, ".");
        if (!wanted) return false;
        var names = [];
        try {
          if (el.name) names.push(autoFold(el.name).replace(/[_\s]+/g, "."));
          if (el.id) names.push(autoFold(el.id).replace(/[_\s]+/g, "."));
        } catch (e) {}
        for (var i = 0; i < names.length; i += 1) {
          var name = names[i];
          if (!name) continue;
          if (name === wanted) return true;
          if (wanted.length > name.length && wanted.slice(-(name.length + 1)) === "." + name) return true;
          if (name.length > wanted.length && name.slice(-(wanted.length + 1)) === "." + wanted) return true;
        }
        return false;
      };
      var autoControlRequired = function (el, validators) {
        if (!el) return false;
        try {
          if (el.required === true) return true;
          if (String(el.getAttribute("aria-required") || "").toLowerCase() === "true") return true;
          if (el.getAttribute("data-val-required") != null) return true;
          var validate = String(
            el.getAttribute("validate") || el.getAttribute("data-validate") || ""
          ).toLowerCase();
          if (validate.indexOf("required") !== -1) return true;
          var cls = " " + String(el.className || "").toLowerCase() + " ";
          if (cls.indexOf(" required ") !== -1 || cls.indexOf(" mandatory ") !== -1) return true;
        } catch (e) {}
        var list = validators || autoPortalValidators();
        for (var i = 0; i < list.length; i += 1) {
          if (autoValidatorTargetsControl(list[i].target, el)) return true;
        }
        return false;
      };
      var autoControlEmpty = function (el) {
        if (!el) return false;
        var tag = String(el.tagName || "").toUpperCase();
        var type = String(el.type || "").toLowerCase();
        if (tag === "INPUT" && (type === "checkbox" || type === "radio")) return el.checked !== true;
        if (tag === "SELECT") return fieldIsEmpty(el);
        return !String(el.value == null ? "" : el.value).trim();
      };
      var autoRequiredMissing = function () {
        var out = [];
        var controls = autoControls();
        var validators = autoPortalValidators();
        // A make / model the customer typed in the Other brand / Other model box
        // is an answer too: a required make / model select left on its
        // placeholder does not block the step then.
        var otherFilled = { make: false, model: false };
        for (var c = 0; c < controls.length; c += 1) {
          var otherKey = "";
          try { otherKey = autoFieldKeyFor(controls[c]); } catch (e) {}
          if (otherKey === "otherMark" && !autoControlEmpty(controls[c])) otherFilled.make = true;
          if (otherKey === "otherModel" && !autoControlEmpty(controls[c])) otherFilled.model = true;
        }
        for (var i = 0; i < controls.length; i += 1) {
          var el = controls[i];
          if (!autoControlEmpty(el)) continue;
          var key = "";
          try { key = autoFieldKeyFor(el); } catch (e) {}
          if (key === "make" && otherFilled.make) continue;
          if (key === "model" && otherFilled.model) continue;
          if (!autoControlRequired(el, validators)) continue;
          out.push(el);
        }
        return out;
      };
      // The controls the portal's own validators are showing an error for right
      // now (the message the portal's alert quotes: "Полето е задължително.").
      var AUTO_REQUIRED_TEXT = /задължително|задължителни|попълнете|required|zorunlu|doldurun|fill in|must be|необходимо/i;
      var autoValidatorShown = function (node) {
        if (!node) return false;
        try {
          if (node.style && (node.style.display === "none" || node.style.visibility === "hidden")) {
            return false;
          }
        } catch (e) {}
        return visible(node);
      };
      var autoFlaggedControls = function () {
        var out = [];
        var controls = autoControls();
        var validators = autoPortalValidators();
        for (var i = 0; i < validators.length; i += 1) {
          var v = validators[i];
          if (!v.text || !AUTO_REQUIRED_TEXT.test(autoFold(v.text))) continue;
          if (!autoValidatorShown(v.node)) continue;
          for (var c = 0; c < controls.length; c += 1) {
            if (autoValidatorTargetsControl(v.target, controls[c])) {
              if (out.indexOf(controls[c]) === -1) out.push(controls[c]);
              break;
            }
          }
        }
        return out;
      };
      var autoNumericControl = function (el) {
        var type = String(el.type || "").toLowerCase();
        if (type === "number") return true;
        try {
          var inputmode = String(el.getAttribute("inputmode") || "").toLowerCase();
          if (inputmode === "numeric" || inputmode === "decimal" || inputmode === "tel") {
            return true;
          }
        } catch (e) {}
        var label = autoFieldLabel(el).toLowerCase();
        if (/(kw|cm3|см3|места|брой|година|дата|date|tarih|seats|power|year|engine capacity)/.test(label) &&
            !/(име|name|адрес|address|собственик|owner)/.test(label)) {
          return true;
        }
        return false;
      };
      // The wizard's date cards get a calendar button of their own: the real
      // portal's calendar is hidden under the wizard shell, so a date was a
      // plain text box for the customer.
      var AUTO_DATE_KEYS = {
        startDate: 1,
        endDate: 1,
        registrationDate: 1,
        dknValidStart: 1,
        dknValidEnd: 1
      };
      var AUTO_DATE_MONTHS = {
        tr: ["Ocak", "Şubat", "Mart", "Nisan", "Mayıs", "Haziran", "Temmuz", "Ağustos", "Eylül", "Ekim", "Kasım", "Aralık"],
        en: ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"],
        bg: ["Януари", "Февруари", "Март", "Април", "Май", "Юни", "Юли", "Август", "Септември", "Октомври", "Ноември", "Декември"]
      };
      var AUTO_DATE_WEEKDAYS = {
        tr: ["Pt", "Sa", "Ça", "Pe", "Cu", "Ct", "Pz"],
        en: ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"],
        bg: ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Нд"]
      };
      var autoIsDateControl = function (el) {
        if (!el) return false;
        var tag = String(el.tagName || "").toUpperCase();
        if (tag !== "INPUT") return false;
        var type = String(el.type || "text").toLowerCase();
        if (type === "date" || type === "datetime-local") return true;
        if (type !== "text" && type !== "search" && type !== "") return false;
        var key = "";
        try { key = autoFieldKeyFor(el); } catch (e) {}
        if (AUTO_DATE_KEYS[key]) return true;
        // The starting hour (and minute) are never a date, even when the
        // portal prints the start date's words beside them.
        if (key === "startHour" || key === "startMinute") return false;
        var name = "";
        try { name = String(el.name || el.id || el.getAttribute("name") || "").toLowerCase(); } catch (e) {}
        if (/contract\.?(begin|end)|contractbegin|contractend|startdate|enddate|registrationdate|dknvalidity/.test(name)) {
          return true;
        }
        var text = autoFold(autoFieldLabel(el) + " " + name);
        if (hasWord(text, "date") || hasWord(text, "tarih") || text.indexOf("дата") !== -1) {
          return true;
        }
        return false;
      };
      var autoBuildCountries = function () {
        // Always the complete country list (ISO codes), never the portal's own
        // option texts: those are Bulgarian and several do not match a known
        // name, which left them untranslated at the end of the list.
        var out = [];
        AUTO_COUNTRY_CODES.forEach(function (code) {
          out.push({ key: code, code: code, index: -1, text: "", value: "" });
        });
        return out;
      };
      var autoCountryLabel = function (item, lang) {
        if (item.code) return autoCountryName(item.code, lang);
        return item.text || "";
      };
      var autoCountryItems = function () {
        if (!autoCountries) autoCountries = autoBuildCountries();
        var lang = autoLangKey();
        if (autoCountrySortLang !== lang) {
          autoCountries.sort(function (a, b) {
            if (a.code === "TR" && b.code !== "TR") return -1;
            if (b.code === "TR" && a.code !== "TR") return 1;
            var an = autoFold(autoCountryLabel(a, lang));
            var bn = autoFold(autoCountryLabel(b, lang));
            if (an < bn) return -1;
            if (an > bn) return 1;
            return 0;
          });
          autoCountrySortLang = lang;
        }
        return autoCountries;
      };
      var autoFindCountryOption = function (control, item) {
        if (!control || !control.options) return -1;
        var wanted = item && item.code ? item.code : "";
        if (!wanted) return -1;
        var options = control.options;
        for (var i = 0; i < options.length; i += 1) {
          var opt = options[i];
          if (!opt) continue;
          var text = String(opt.text || opt.value || "").replace(/\s+/g, " ").trim();
          var value = String(opt.value == null ? "" : opt.value);
          if (!text) continue;
          if (EMPTY_VALUES.indexOf(norm(value)) !== -1 && bareChoiceText(text) === "") continue;
          if (autoCountryCodeFor(text, value) === wanted) return i;
        }
        // A second pass on the names themselves: option texts that follow a
        // naming scheme the lookup did not know.
        var names = [];
        ["bg", "tr", "en"].forEach(function (lang) {
          var name = autoFold(autoCountryName(wanted, lang));
          if (name) names.push(name);
        });
        (AUTO_COUNTRY_ALIASES[wanted] || []).forEach(function (alias) {
          var name = autoFold(alias);
          if (name) names.push(name);
        });
        var best = -1;
        var bestScore = 0;
        for (var j = 0; j < options.length; j += 1) {
          var opt2 = options[j];
          if (!opt2) continue;
          var text2 = String(opt2.text || opt2.value || "").replace(/\s+/g, " ").trim();
          if (!text2) continue;
          var t = autoFold(text2);
          if (autoFold(opt2.value == null ? "" : opt2.value) === autoFold(wanted)) return j;
          for (var n = 0; n < names.length; n += 1) {
            var name = names[n];
            if (!name) continue;
            var score = 0;
            if (t === name) score = 1000 + name.length;
            else if (name.length >= 4 && (t.indexOf(name) !== -1 || name.indexOf(t) !== -1)) {
              score = 100 + Math.min(name.length, t.length);
            }
            if (score > bestScore) {
              bestScore = score;
              best = j;
            }
          }
        }
        return best;
      };
      // The office's non-Turk tax is not a customer toggle anymore: it applies
      // by itself whenever the chosen country is not Turkey.
      var autoApplyNonTurk = function () {
        var wanted = String(autoWizard.country || "").trim().toUpperCase();
        if (!wanted) return;
        var isTurkey = wanted === "TR";
        var items = autoCountryItems();
        for (var i = 0; i < items.length; i += 1) {
          if (items[i].key === wanted || (items[i].code && items[i].code === wanted)) {
            isTurkey = items[i].code === "TR";
            break;
          }
        }
        var want = !isTurkey;
        try {
          if (!nonTurkBox) {
            try { ensureNonTurk(); } catch (e) {}
          }
          if (!nonTurkBox) return;
          if (nonTurkBox.checked === want) {
            try { refreshNonTurkPanel(); } catch (e) {}
            return;
          }
          try { nonTurkBox.click(); } catch (e) {}
          if (nonTurkBox.checked !== want) {
            try { nonTurkBox.checked = want; } catch (e) {}
            nonTurkValue = want;
            if (window.bulinsBridge && typeof window.bulinsBridge.nonTurk === "function") {
              try { window.bulinsBridge.nonTurk(want); } catch (e) {}
            }
            try { refreshNonTurkPanel(); } catch (e) {}
          }
        } catch (e) {}
      };
      var autoApplyCountry = function () {
        var wanted = String(autoWizard.country || "").trim();
        if (!wanted) return;
        var items = autoCountryItems();
        var item = null;
        for (var i = 0; i < items.length; i += 1) {
          if (items[i].key === wanted || (items[i].code && items[i].code === wanted)) {
            item = items[i];
            break;
          }
        }
        autoApplyNonTurk();
        if (!item) return;
        var control = autoCountryControl();
        if (!control) return;
        if (String(control.tagName || "").toUpperCase() !== "SELECT") {
          var bgName = item.code ? autoCountryName(item.code, "bg") : item.text;
          if (!bgName) return;
          if (String(control.value || "") === bgName) return;
          try { control.value = bgName; } catch (e) {}
          notify(control);
          try { control.setAttribute("data-insurance-worker-edited", "1"); } catch (e) {}
          try { control.setAttribute("data-insurance-country", "1"); } catch (e) {}
          queueRemember(control, true);
          flushRemembered();
          return;
        }
        var index = autoFindCountryOption(control, item);
        if (index < 0) return;
        if (Number(control.selectedIndex) === index) return;
        try { control.selectedIndex = index; } catch (e) {}
        notify(control);
        try { control.setAttribute("data-insurance-worker-edited", "1"); } catch (e) {}
        try { control.setAttribute("data-insurance-country", "1"); } catch (e) {}
        queueRemember(control, true);
        flushRemembered();
      };
      // The kiosk's two silent answers: the alarm and the immobilizer are
      // always "Да". The portal opens them on "Да" (or on nothing at all), and
      // the customer is never asked - see autoSkipControl. A value the portal
      // left as "Не" (or a remembered edit) is put to "Да" here, whether the
      // control is a Да/Не select or a tick box.
      var autoForceYes = function () {
        var nodes = document.querySelectorAll ? document.querySelectorAll("select, input") : [];
        var wanted = ["Да", "Evet", "Yes"];
        for (var i = 0; i < nodes.length; i += 1) {
          var el = nodes[i];
          if (!el || el.disabled || !visible(el)) continue;
          var tag = String(el.tagName || "").toUpperCase();
          var type = String(el.type || "").toLowerCase();
          if (tag === "INPUT" && type !== "checkbox") continue;
          var key = "";
          try { key = autoFieldKeyFor(el); } catch (e) {}
          if (key !== "alarm" && key !== "immobilizer") continue;
          if (tag === "INPUT") {
            if (el.checked === true) continue;
            try { el.click(); } catch (e) {}
            if (el.checked !== true) {
              try { el.checked = true; } catch (e) {}
              notify(el);
            }
            try { el.setAttribute("data-insurance-worker-edited", "1"); } catch (e) {}
            continue;
          }
          var already = false;
          for (var w = 0; w < wanted.length; w += 1) {
            if (choiceIs(el, wanted[w])) { already = true; break; }
          }
          if (already) continue;
          for (var a = 0; a < wanted.length; a += 1) {
            var target = key === "alarm" ? "Alarm" : "Immobilizer";
            if (setValue(el, wanted[a], target)) {
              markSource(el, "office");
              break;
            }
          }
        }
      };
      // The key counts on the vehicle form ("Бр. оригинални ключове", "Бр.
      // ключове дубликати") are office answers, not questions for the customer:
      // their cards are not drawn (see autoSkipControl) and the portal's own
      // fields are set here - 2 original keys, duplicates left empty (0 when
      // the portal marks the field required, so its own validation lets the
      // form through).
      var AUTO_KEYS_ORIGINAL_DEFAULT = "2";
      var autoKeyFieldKind = function (el) {
        if (!el) return "";
        var text = "";
        try {
          text = autoFold(
            autoFieldLabel(el) + " " +
              String((el.getAttribute && el.getAttribute("name")) || "") + " " +
              String(el.id || "")
          );
        } catch (e) {}
        if (!text) return "";
        if (!/ключ|anahtar|key/.test(text)) return "";
        if (/дубликат|duplicate|kopya|yedek/.test(text)) return "duplicate";
        // Anything else that names a key count is the original-keys field: 2
        // original keys is the office's answer.
        return "original";
      };
      var autoForceKeys = function () {
        var nodes = document.querySelectorAll ? document.querySelectorAll("select, input") : [];
        var validators = autoPortalValidators();
        for (var i = 0; i < nodes.length; i += 1) {
          var el = nodes[i];
          if (!el || el.disabled) continue;
          var kind = "";
          try { kind = autoKeyFieldKind(el); } catch (e) { kind = ""; }
          if (!kind) continue;
          var tag = String(el.tagName || "").toUpperCase();
          var type = String(el.type || "text").toLowerCase();
          if (
            tag === "INPUT" &&
            type !== "text" && type !== "number" && type !== "tel" && type !== ""
          ) {
            continue;
          }
          var want = AUTO_KEYS_ORIGINAL_DEFAULT;
          if (kind === "duplicate") {
            want = autoControlRequired(el, validators) ? "0" : "";
          }
          if (tag === "SELECT") {
            var options = el.options || [];
            var index = -1;
            for (var o = 0; o < options.length; o += 1) {
              var opt = options[o];
              if (want === "") {
                if (EMPTY_VALUES.indexOf(norm(opt && opt.value)) !== -1) {
                  index = o;
                  break;
                }
              } else if (
                norm(opt && opt.value) === norm(want) ||
                norm(opt && opt.text) === norm(want)
              ) {
                index = o;
                break;
              }
            }
            if (index === -1 || Number(el.selectedIndex) === index) continue;
            try { el.selectedIndex = index; } catch (e) {}
            notify(el);
            try { el.setAttribute("data-insurance-worker-edited", "1"); } catch (e) {}
            continue;
          }
          if (String(el.value == null ? "" : el.value).trim() === want) continue;
          try { el.value = want; } catch (e) {}
          notify(el);
          try { el.setAttribute("data-insurance-worker-edited", "1"); } catch (e) {}
        }
      };
      // --- Вид МПС по обем/тонаж/места, read off the engine capacity --------
      // The portal's tariff band (vehicle.type.id, "Вид МПС по обем/тонаж/места")
      // is decided by the engine capacity the scan (or the customer) gave in
      // "Обем на двигателя": 1598 cm3 is "Леки автомобили от 1501 см3 до 1600
      // см3". The wizard reads the bands off the portal's own options - the
      // numbers and the cm3 / куб.см unit, never a table of its own - and
      // selects the band that holds the number:
      //
      //   * the class the Вид МПС select names picks the list: a 1598 cm3 car is
      //     a passenger car, not the "МОТОЦИКЛЕТИ над 350 куб.см" band that
      //     also holds 1598;
      //   * only a volume band is read - the tonnage ("т.") and seats ("места")
      //     bands are payloads and seats, not engine capacities;
      //   * a band the customer picks by hand stands while the capacity is
      //     unchanged, and a non-volume choice (a tonnage band, a seats band, a
      //     trailer...) is never touched at all.
      var AUTO_VOLUME_UNIT = /см3|cm3|(?:^|\s)куб(?:\.|\s|$)/;
      // The class an option names ("Леки автомобили ...", "Мотоциклети ...",
      // "Товарни автомобили ..."). The "Вид МПС" list names the same classes.
      var autoBandCategory = function (text) {
        var folded = autoFold(text);
        if (!folded) return "";
        if (/ремарке|römork|romork|remork/.test(folded)) return "trailer";
        if (/кемпер|караван|karavan/.test(folded)) return "camper";
        if (/мотопед|мотоциклет|триколк|moped|motosiklet/.test(folded)) return "moto";
        if (/(^| )атв( |$)/.test(folded)) return "moto";
        if (/автобус|тролейбус/.test(folded)) return "bus";
        if (/микробус|minibus/.test(folded)) return "minibus";
        if (/товарни|товарен|камион/.test(folded)) return "truck";
        if (/седлови|влекач/.test(folded)) return "tractor";
        if (/строителна|земеделска|трактор/.test(folded)) return "equipment";
        if (/автомобил|otomobil/.test(folded)) return "car";
        return "";
      };
      // The numbers a volume band holds: "до 1200 см3" (up to), "от 1201 см3 до
      // 1300 см3" (between), "над 2501 см3" (over) - and the Turkish wordings
      // the portal has printed too ("1200 cm³'e kadar", "1201 - 1300 cm³
      // arası", "2501 cm³ üzeri"). The lower bound is inclusive: the portal's
      // "над 2501 см3" follows the "от 2001 см3 до 2500 см3" band, so 2501 is
      // in it (and 350 stays in the "до 350" band, which is the narrower one).
      var autoVolumeBand = function (raw) {
        var text = autoBandFold(raw);
        if (!text || !AUTO_VOLUME_UNIT.test(text)) return null;
        var between = /от\s+(\d+)\s*(?:см3|cm3)?\s+до\s+(\d+)/.exec(text);
        if (between) return { lo: Number(between[1]), hi: Number(between[2]) };
        var range = /(\d+)\s*-\s*(\d+)\s*(?:см3|cm3)/.exec(text);
        if (range) return { lo: Number(range[1]), hi: Number(range[2]) };
        var up = /(?:^|\s)до\s+(\d+)/.exec(text) ||
          /(\d+)\s*(?:см3|cm3)?\s*'?[ea]?\s*kadar/.exec(text);
        if (up) return { lo: 0, hi: Number(up[1]) };
        var over = /(?:^|\s)над\s+(\d+)/.exec(text) ||
          /(\d+)\s*(?:см3|cm3)\s*uzeri/.exec(text);
        if (over) return { lo: Number(over[1]), hi: Infinity };
        var under = /(?:^|\s)под\s+(\d+)/.exec(text);
        if (under) return { lo: 0, hi: Number(under[1]) };
        return null;
      };
      // The first positive number in a typed value: "1598", "1 598", "1.6" and
      // "85 kW" all read the number, and the token itself tells a decimal point
      // from a thousands space. Anything else is -1 (nothing to read).
      var autoNumberText = function (value) {
        var raw = String(value == null ? "" : value)
          .replace(/[\s\u00a0']/g, "")
          .replace(/,/g, ".");
        var hit = /(\d+(?:\.\d+)?)/.exec(raw);
        if (!hit) return { number: -1, token: "" };
        var number = Number(hit[1]);
        if (!isFinite(number) || number <= 0) return { number: -1, token: "" };
        return { number: number, token: hit[1] };
      };
      // The capacity as a number of cm3: "1598", "1 598", "1.6" (litres) and
      // "1.598" all read the same way. Anything that is not a positive number
      // (-1) picks nothing.
      var autoParseEngineCapacity = function (value) {
        var hit = autoNumberText(value);
        if (hit.number < 0) return -1;
        var number = hit.number;
        if (hit.token.indexOf(".") !== -1 && number < 20) number = number * 1000;
        return Math.round(number);
      };
      // The power in kW ("Мощност (kW)"): a plain number, decimals kept.
      var autoParsePower = function (value) {
        var hit = autoNumberText(value);
        if (hit.number < 0) return -1;
        return Math.round(hit.number * 100) / 100;
      };
      // The power split the Вид МПС list prints: "Лек автомобил до 120 Kw" /
      // "Лек автомобил над 120 Kw" (and the Turkish "120 kW'a kadar otomobil" /
      // "120 kW üzeri otomobil", the English "up to / over 120 kW"). Only the
      // car kinds carry a kW band - the other classes (a motorcycle, a truck, a
      // bus...) say "места" or "тона", never kW - so nothing else is read.
      var autoPowerBand = function (raw) {
        var text = autoBandFold(raw);
        if (!text) return null;
        var up = /(?:^|\s)(?:до|под)\s+(\d+)\s*(?:kw|кв)/.exec(text) ||
          /(\d+)\s*(?:kw|кв)\s*'?\s*(?:[ae]\s+)?kadar/.exec(text) ||
          /(?:up to|under|not over)\s+(\d+)\s*(?:kw|кв)/.exec(text);
        if (up) return { lo: 0, hi: Number(up[1]) };
        var over = /(?:^|\s)(?:над|свыше)\s+(\d+)\s*(?:kw|кв)/.exec(text) ||
          /(\d+)\s*(?:kw|кв)\s*uzeri/.exec(text) ||
          /(?:over|above|more than)\s+(\d+)\s*(?:kw|кв)/.exec(text);
        if (over) return { lo: Number(over[1]), hi: Infinity };
        return null;
      };
      // The kind whose power band holds the number: 120 is the "до 120" band
      // (it is the narrower one), 120.5 the "над 120" one.
      var autoPowerChoice = function (kindEl, power) {
        var options = autoSelectOptions(kindEl);
        var best = null;
        var bestSpan = 0;
        for (var i = 0; i < options.length; i += 1) {
          var entry = options[i];
          var band = autoPowerBand(entry.text);
          if (!band) continue;
          if (power < band.lo || power > band.hi) continue;
          var span = band.hi - band.lo;
          if (!isFinite(span)) span = 1e9;
          if (best === null || span < bestSpan) {
            best = entry;
            bestSpan = span;
          }
        }
        return best;
      };
      // The band that holds the capacity: the narrowest one of the class the
      // Вид МПС select names (a class the portal did not name is only a
      // fallback), so "до 350" beats an open-ended band for 300 and the car
      // list never answers for a motorcycle.
      var autoTypeVolumeChoice = function (typeEl, capacity, wantedClass) {
        var options = autoSelectOptions(typeEl);
        var best = null;
        var bestScore = 0;
        var bestSpan = 0;
        for (var i = 0; i < options.length; i += 1) {
          var entry = options[i];
          var band = autoVolumeBand(entry.text);
          if (!band) continue;
          if (capacity < band.lo || capacity > band.hi) continue;
          var cls = autoBandCategory(entry.text);
          if (wantedClass && cls && cls !== wantedClass) continue;
          var score = wantedClass && cls === wantedClass ? 0 : 1;
          var span = band.hi - band.lo;
          if (!isFinite(span)) span = 1e9;
          if (
            best === null ||
            score < bestScore ||
            (score === bestScore && span < bestSpan)
          ) {
            best = entry;
            bestScore = score;
            bestSpan = span;
          }
        }
        return best;
      };
      // One of the controls the wizard draws a card for, by its field key.
      var autoWizardControl = function (key, wantTag) {
        var controls = autoControls();
        for (var i = 0; i < controls.length; i += 1) {
          var el = controls[i];
          if (wantTag && String(el.tagName || "").toUpperCase() !== wantTag) continue;
          var found = "";
          try { found = autoFieldKeyFor(el); } catch (e) { found = ""; }
          if (found === key) return el;
        }
        return null;
      };
      var autoCurrentEngineCapacity = function () {
        var el = autoWizardControl("engineCapacity");
        return el ? autoParseEngineCapacity(el.value) : -1;
      };
      // The capacity a hand-picked band belongs to (see autoOpenPicker): while
      // it is unchanged the customer's own pick stands.
      var autoTypeVolumeManual = null;
      // Selects "Вид МПС по обем/тонаж/места" from the engine capacity. Returns
      // true when it changed the portal's select.
      var autoApplyVehicleType = function () {
        if (PAYLOAD.ready !== true || PAYLOAD.issued === true || state.cleared) return false;
        // One scan of the page's controls: the whole pass reads three of them
        // and each label lookup is layout work.
        var controls = autoControls();
        var typeEl = null;
        var capEl = null;
        var kindEl = null;
        for (var i = 0; i < controls.length; i += 1) {
          var el = controls[i];
          var key = "";
          try { key = autoFieldKeyFor(el); } catch (e) { key = ""; }
          var isSelect = String(el.tagName || "").toUpperCase() === "SELECT";
          if (key === "typeVolume") {
            if (!typeEl && isSelect) typeEl = el;
          } else if (key === "engineCapacity") {
            if (!capEl) capEl = el;
          } else if (key === "vehicleKind") {
            if (!kindEl && isSelect) kindEl = el;
          }
        }
        if (!typeEl || !capEl) return false;
        var capacity = autoParseEngineCapacity(capEl.value);
        if (capacity <= 0) return false;
        var current = selectedOption(typeEl);
        var currentText = current ? String(current.text || current.value || "") : "";
        var currentBand = autoVolumeBand(currentText);
        // Nothing chosen yet ("--- изберете ---"): the band is filled in. A
        // volume band already there follows the capacity, unless the customer
        // picked it by hand for this very capacity; any other answer (a tonnage
        // band, a seats band, a trailer...) is their own choice of class and is
        // never fought.
        if (!fieldIsEmpty(typeEl) && !currentBand) return false;
        if (currentBand && autoTypeVolumeManual === capacity) return false;
        autoTypeVolumeManual = null;
        var wantedClass = "";
        if (kindEl) {
          var kindOpt = selectedOption(kindEl);
          wantedClass = autoBandCategory(
            kindOpt ? String(kindOpt.text || kindOpt.value || "") : ""
          );
        }
        var pick = autoTypeVolumeChoice(typeEl, capacity, wantedClass);
        if (!pick) return false;
        if (Number(typeEl.selectedIndex) === pick.index) return false;
        try { typeEl.selectedIndex = pick.index; } catch (e) { return false; }
        // The portal's own validation and postbacks run on the change, exactly
        // as for a pick made in the portal page itself.
        notify(typeEl);
        try { typeEl.setAttribute("data-insurance-worker-edited", "1"); } catch (e) {}
        queueRemember(typeEl, true);
        flushRemembered();
        // The pick on the card shows the band at once, not on the next refresh.
        for (var c = 0; c < autoCards.length; c += 1) {
          if (autoCards[c] && autoCards[c].el === typeEl) autoSyncCard(autoCards[c]);
        }
        return true;
      };
      var autoCurrentPower = function () {
        var el = autoWizardControl("power");
        return el ? autoParsePower(el.value) : -1;
      };
      // The power a hand-picked Вид МПС belongs to (see autoOpenPicker): while
      // it is unchanged the customer's own pick stands.
      var autoVehicleKindManual = null;
      // Selects "Вид МПС" from "Мощност (kW)": the portal's own list splits the
      // car kind at 120 kW ("Лек автомобил до 120 Kw" / "Лек автомобил над 120
      // Kw"), and the power the scan (or the customer) gave decides which one.
      // This is the same split the scan's learned answers and the office
      // default already use (they skip the default when a scan's Power is over
      // 120). Returns true when it changed the portal's select.
      var autoApplyVehicleKind = function () {
        if (PAYLOAD.ready !== true || PAYLOAD.issued === true || state.cleared) return false;
        var controls = autoControls();
        var kindEl = null;
        var powerEl = null;
        for (var i = 0; i < controls.length; i += 1) {
          var el = controls[i];
          var key = "";
          try { key = autoFieldKeyFor(el); } catch (e) { key = ""; }
          var isSelect = String(el.tagName || "").toUpperCase() === "SELECT";
          if (key === "vehicleKind") {
            if (!kindEl && isSelect) kindEl = el;
          } else if (key === "power") {
            if (!powerEl) powerEl = el;
          }
        }
        if (!kindEl || !powerEl) return false;
        var power = autoParsePower(powerEl.value);
        if (power <= 0) return false;
        var current = selectedOption(kindEl);
        var currentText = current ? String(current.text || current.value || "") : "";
        var currentBand = autoPowerBand(currentText);
        // Nothing chosen yet ("--- изберете ---"): the kind the power holds is
        // filled in. A power band already there follows the power, unless the
        // customer picked it by hand for this very power; any other class (a
        // motorcycle, a truck, a bus, a trailer...) is never touched.
        if (!fieldIsEmpty(kindEl) && !currentBand) return false;
        if (currentBand && autoVehicleKindManual === power) return false;
        autoVehicleKindManual = null;
        var pick = autoPowerChoice(kindEl, power);
        if (!pick) return false;
        if (Number(kindEl.selectedIndex) === pick.index) return false;
        try { kindEl.selectedIndex = pick.index; } catch (e) { return false; }
        // The portal's own validation and postbacks run on the change, exactly
        // as for a pick made in the portal page itself.
        notify(kindEl);
        try { kindEl.setAttribute("data-insurance-worker-edited", "1"); } catch (e) {}
        queueRemember(kindEl, true);
        flushRemembered();
        // The pick on the card shows the kind at once, not on the next refresh.
        for (var c = 0; c < autoCards.length; c += 1) {
          if (autoCards[c] && autoCards[c].el === kindEl) autoSyncCard(autoCards[c]);
        }
        return true;
      };
      var autoClearButton = function (input, after) {
        var btn = autoEl("button", "auto-clear", "✕");
        btn.type = "button";
        btn.setAttribute("aria-label", autoText("clear"));
        btn.setAttribute("title", autoText("clear"));
        btn.addEventListener("click", function () {
          input.value = "";
          if (typeof after === "function") after();
        });
        return btn;
      };
      // What the customer types in our field goes to the portal's real input
      // with the same events a real edit sends, and is remembered for the
      // visit (and marked as the worker's own edit, so a later fill pass never
      // overwrites it).
      var autoPushValue = function (portal, value, final) {
        var text = String(value == null ? "" : value);
        try { portal.value = text; } catch (e) {}
        try { portal.dispatchEvent(new Event("input", { bubbles: true })); } catch (e) {}
        if (final) {
          try { portal.dispatchEvent(new Event("change", { bubbles: true })); } catch (e) {}
        }
        try {
          portal.setAttribute("data-insurance-worker-edited", "1");
          if (final && text === "") portal.setAttribute("data-insurance-worker-cleared", "1");
          else portal.removeAttribute("data-insurance-worker-cleared");
        } catch (e) {}
        queueRemember(portal, final === true);
        if (final) {
          try {
            if (typeof reportSuggestionValue === "function") reportSuggestionValue(portal);
          } catch (e) {}
          // The kiosk wizard: a new engine capacity, power or Вид МПС re-picks
          // the derived vehicle answers (see autoApplyVehicleType and
          // autoApplyVehicleKind).
          try {
            if (typeof autoApplyVehicleType === "function") {
              autoApplyVehicleType();
              if (typeof autoApplyVehicleKind === "function" && autoApplyVehicleKind()) {
                autoApplyVehicleType();
              }
            }
          } catch (e) {}
        }
      };

      // --- The moment the policy starts -----------------------------------
      // The policy page asks for the start date, its hour and its minute. The
      // portal opens on its own moment (today, 00:xx); the customer standing at
      // the kiosk needs the cover to start an hour from now: the NEXT WHOLE
      // HOUR (now + 1 h). When that hour is on the next day (an insurance made
      // at 23:45 starts at 00 tomorrow) the date rolls over with it, so the
      // start is never in the past. The customer's own pick is never undone; a
      // date or hour they pick that would start in the past is moved to that
      // next whole hour instead, and the date with it when the hour alone
      // cannot save it.
      var autoPad2Number = function (value) {
        var n = Math.floor(Number(value));
        if (!isFinite(n) || n < 0) n = 0;
        return (n < 10 ? "0" : "") + n;
      };
      var autoStartControls = function () {
        var out = { date: null, hour: null, minute: null };
        var controls = autoControls();
        for (var i = 0; i < controls.length; i += 1) {
          var key = "";
          try { key = autoFieldKeyFor(controls[i]); } catch (e) { key = ""; }
          if (key === "startDate" && !out.date) out.date = controls[i];
          if (key === "startHour" && !out.hour) out.hour = controls[i];
          if (key === "startMinute" && !out.minute) out.minute = controls[i];
        }
        return out;
      };
      // The hour / minute a select shows, as a number (-1 when nothing is
      // chosen): the portal prints them as "00".."23" and "00".."59".
      var autoSelectNumber = function (el) {
        if (!el || !el.options) return -1;
        var opt = el.options[Number(el.selectedIndex)];
        if (!opt) return -1;
        var text = String((opt && (opt.text || opt.value)) || "").trim();
        var value = String(opt && opt.value != null ? opt.value : "").trim();
        var hit = /^(\d{1,2})/.exec(text) || /^(\d{1,2})/.exec(value);
        return hit ? Number(hit[1]) : -1;
      };
      // Picks the option a number stands for ("00".."23"). A pick the wizard
      // made on its own (markEdited) is the customer's answer from then on: the
      // default pass never touches it again.
      var autoPickNumberOption = function (el, number, markEdited) {
        if (!el || !el.options) return false;
        var wanted = autoPad2Number(number);
        var bare = String(Number(wanted));
        var list = el.options;
        for (var i = 0; i < list.length; i += 1) {
          var opt = list[i];
          var text = String((opt && (opt.text || opt.value)) || "").replace(/\s+/g, " ").trim();
          var value = String(opt && opt.value != null ? opt.value : "").trim();
          if (text !== wanted && value !== wanted && text !== bare && value !== bare) continue;
          if (Number(el.selectedIndex) === i) return true;
          try { el.selectedIndex = i; } catch (e) { return false; }
          notify(el);
          if (markEdited) {
            try { el.setAttribute("data-insurance-worker-edited", "1"); } catch (e) {}
          }
          return true;
        }
        return false;
      };
      // Now, and the next whole hour it starts from.
      var autoNextHour = function () {
        var now = new Date();
        var next = new Date(now.getTime() + 60 * 60 * 1000);
        return {
          now: now,
          hour: next.getHours(),
          dateIso: dateIsoFromDate(next),
          todayIso: dateIsoFromDate(now)
        };
      };
      // The default: the next whole hour, and the date rolled over when that
      // hour is on the next day. Only the portal's own values are replaced.
      var autoApplyStartMoment = function () {
        var ctl = autoStartControls();
        if (!ctl.hour && !ctl.date) return;
        var at = autoNextHour();
        if (ctl.hour && !workerOwns(ctl.hour)) autoPickNumberOption(ctl.hour, at.hour, false);
        if (ctl.date && at.dateIso !== at.todayIso && !workerOwns(ctl.date)) {
          var current = dateIsoFromValue(ctl.date.value);
          // Once per page: a portal that redraws its own day back must not be
          // fought in a loop.
          if ((!current || current === at.todayIso) && state.startRolledIso !== at.dateIso) {
            state.startRolledIso = at.dateIso;
            autoPushValue(ctl.date, formatPortalDate(ctl.date, at.dateIso), true);
            try { ctl.date.setAttribute("data-insurance-worker-edited", "1"); } catch (e) {}
          }
        }
      };
      // The customer just picked the date or the hour: a start in the past is
      // moved to the next whole hour (and the date with it when that hour is on
      // the next day) - the portal would refuse it otherwise.
      var autoNudgeStartMoment = function (source) {
        var key = "";
        try { key = autoFieldKeyFor(source); } catch (e) { key = ""; }
        if (key !== "startDate" && key !== "startHour") return;
        var ctl = autoStartControls();
        var at = autoNextHour();
        var iso = dateIsoFromValue(ctl.date ? ctl.date.value : "") || at.todayIso;
        var hour = autoSelectNumber(ctl.hour);
        if (hour < 0) hour = at.hour;
        var minute = autoSelectNumber(ctl.minute);
        if (minute < 0) minute = 0;
        var year = Number(iso.slice(0, 4));
        var month = Number(iso.slice(5, 7)) - 1;
        var day = Number(iso.slice(8, 10));
        var chosen = new Date(year, month, day, hour, minute, 0, 0);
        if (isNaN(chosen.getTime()) || chosen.getTime() >= at.now.getTime()) return;
        if (ctl.hour) autoPickNumberOption(ctl.hour, at.hour, true);
        var after = autoSelectNumber(ctl.minute);
        if (after < 0) after = 0;
        var sameDay = new Date(year, month, day, at.hour, after, 0, 0);
        if (sameDay.getTime() >= at.now.getTime()) return;
        if (ctl.date) {
          autoPushValue(ctl.date, formatPortalDate(ctl.date, at.dateIso), true);
          try { ctl.date.setAttribute("data-insurance-worker-edited", "1"); } catch (e) {}
        }
      };

      // The period (border.ValidityMonths) is a short fixed list - 1 month,
      // 3 months, 15 days - that the customer picks in ONE tap: a row of big
      // buttons under the card's label instead of a dropdown to open first
      // (autoBuildCard draws the row, autoSyncCard keeps it in step with the
      // portal's select). The 2-month cover stays dropped (autoSelectOptions).
      var autoChoiceButtons = function (card) {
        if (!card || !card.choiceBox) return;
        var portal = card.el;
        var options = autoSelectOptions(portal);
        var sig = options
          .map(function (entry) { return entry.index + ":" + entry.text; })
          .join("|");
        if (sig !== card.choicesSig) {
          card.choicesSig = sig;
          card.choiceBox.textContent = "";
          card.choices = [];
          options.forEach(function (entry) {
            var label = autoOptionTextFor(portal, entry.text) || entry.text;
            var btn = autoEl("button", "auto-option-btn", label);
            btn.type = "button";
            btn.addEventListener("click", function () {
              var before = Number(portal.selectedIndex);
              try { portal.selectedIndex = entry.index; } catch (e) {}
              if (Number(portal.selectedIndex) !== before) {
                // The portal's own validation and postbacks run on the change,
                // exactly as for a pick made in the portal page itself.
                notify(portal);
                try { portal.setAttribute("data-insurance-worker-edited", "1"); } catch (e) {}
                queueRemember(portal, true);
                flushRemembered();
              }
              autoSyncCard(card);
              if (__autonomousRefresh) __autonomousRefresh();
              setTimeout(function () {
                if (__autonomousRefresh) __autonomousRefresh();
              }, 400);
              setTimeout(function () {
                if (__autonomousRefresh) __autonomousRefresh();
              }, 1200);
            });
            card.choiceBox.appendChild(btn);
            card.choices.push({ index: entry.index, node: btn });
          });
          if (!options.length) {
            card.choiceBox.appendChild(autoEl("div", "auto-hint", autoText("noOptions")));
          }
        }
        var current = Number(portal.selectedIndex);
        for (var i = 0; i < card.choices.length; i += 1) {
          var on = card.choices[i].index === current;
          if (card.choices[i].node.classList) {
            card.choices[i].node.classList.toggle("selected", on);
          }
          card.choices[i].node.setAttribute("aria-pressed", on ? "true" : "false");
        }
      };

      var autoBuildCard = function (portal) {
        var tag = String(portal.tagName || "").toUpperCase();
        var type = String(portal.type || "text").toLowerCase();
        var wrap = autoEl("div", "auto-card");
        var card = { el: portal, kind: "text", node: wrap, ourInput: null, valueEl: null, numeric: false };

        if (portal.id === "__insurance_nonturk__" || (tag === "INPUT" && type === "checkbox")) {
          card.kind = "checkbox";
          var row = autoEl("label", "auto-check");
          var box = document.createElement("input");
          box.type = "checkbox";
          box.checked = portal.checked === true;
          var text =
            portal.id === "__insurance_nonturk__"
              ? autoText("nonTurk")
              : autoCheckText(portal);
          row.appendChild(box);
          row.appendChild(autoEl("span", "auto-check-text", text));
          box.addEventListener("change", function () {
            var want = box.checked === true;
            if (portal.checked !== want) {
              try { portal.click(); } catch (e) {}
              if (portal.checked !== want) {
                try { portal.checked = want; } catch (e) {}
                notify(portal);
              }
            }
            try { portal.setAttribute("data-insurance-worker-edited", "1"); } catch (e) {}
            if (portal.id === "__insurance_nonturk__") {
              try { refreshNonTurkPanel(); } catch (e) {}
            } else {
              queueRemember(portal, true);
            }
            flushRemembered();
            setTimeout(function () {
              if (__autonomousRefresh) __autonomousRefresh();
            }, 60);
          });
          card.ourInput = box;
          wrap.appendChild(row);
          return card;
        }

        wrap.appendChild(autoEl("div", "auto-card-label", autoFieldLabelFor(portal)));

        if (tag === "SELECT") {
          var selectKey = "";
          try { selectKey = autoFieldKeyFor(portal); } catch (e) { selectKey = ""; }
          if (selectKey === "duration") {
            // The period is a row of buttons (autoChoiceButtons), not a picker.
            card.kind = "choices";
            card.choicesSig = null;
            card.choices = [];
            card.choiceBox = autoEl("div", "auto-options");
            wrap.appendChild(card.choiceBox);
            return card;
          }
          card.kind = "select";
          var pick = autoEl("button", "auto-pick");
          pick.type = "button";
          var val = autoEl("span", "auto-pick-value", "");
          pick.appendChild(val);
          pick.addEventListener("click", function () { autoOpenPicker(card); });
          card.valueEl = val;
          wrap.appendChild(pick);
          return card;
        }

        card.kind = "text";
        card.numeric = autoNumericControl(portal);
        card.date = autoIsDateControl(portal);
        var input = document.createElement(tag === "TEXTAREA" ? "textarea" : "input");
        input.className = "auto-input";
        if (tag !== "TEXTAREA") input.type = "text";
        if (card.numeric) input.setAttribute("inputmode", "numeric");
        input.value = String(portal.value == null ? "" : portal.value);
        input.setAttribute("autocomplete", "off");
        input.setAttribute("autocapitalize", "characters");
        input.setAttribute("spellcheck", "false");
        input.addEventListener("input", function () {
          autoPushValue(portal, input.value, false);
          autoSyncCard(card);
        });
        input.addEventListener("focus", function () {
          // The customer is in the field: the border pulse pauses.
          autoSetCardPaused(card, true);
        });
        input.addEventListener("blur", function () {
          autoPushValue(portal, input.value, true);
          autoSetCardPaused(card, false);
          // A start date the customer typed that would put the policy in the
          // past is moved to the next whole hour (see autoNudgeStartMoment).
          autoNudgeStartMoment(portal);
          // Still empty after leaving it: the pulse comes back; a value typed
          // in stops it.
          autoSyncCard(card);
        });
        card.ourInput = input;
        var inputRow = autoEl("div", "auto-input-row");
        inputRow.appendChild(
          autoClearButton(input, function () {
            autoPushValue(portal, "", true);
            flushRemembered();
            try {
              if (typeof input.focus === "function") input.focus();
            } catch (e) {}
            autoSyncCard(card);
          })
        );
        inputRow.appendChild(input);
        if (card.date) {
          var dateBtn = autoEl("button", "auto-date-btn", "📅");
          dateBtn.type = "button";
          dateBtn.setAttribute("aria-label", autoText("pickDate"));
          dateBtn.setAttribute("title", autoText("pickDate"));
          dateBtn.addEventListener("click", function () {
            autoOpenDatePicker(card);
          });
          inputRow.appendChild(dateBtn);
        }
        wrap.appendChild(inputRow);
        return card;
      };
      var autoNodeSeq = 0;
      var autoNodeUid = function (el) {
        if (!el) return "";
        try {
          if (!el.__insuranceAutoUid) {
            autoNodeSeq += 1;
            el.__insuranceAutoUid = "u" + autoNodeSeq;
          }
          return el.__insuranceAutoUid;
        } catch (e) {
          return "";
        }
      };
      // The period list (border.ValidityMonths). The office does not sell a
      // 2-month border policy: that option is never offered on the kiosk, so it
      // is left out of the picker - and a portal select that opens on it is
      // moved to the first period the kiosk does offer, in the kiosk's own order
      // (15 days, see autoAvoidDroppedPeriod).
      var AUTO_DROPPED_PERIOD = /^2\s*(месец|месеца|месеци|ay|ayi|aylik|month|months)(?![\u0400-\u04ffa-z0-9])/;
      var autoDroppedOption = function (portal, text) {
        var key = "";
        try { key = autoFieldKeyFor(portal); } catch (e) { key = ""; }
        if (key !== "duration") return false;
        return AUTO_DROPPED_PERIOD.test(autoFold(text));
      };
      // The order the kiosk offers the periods in, whatever order the portal
      // prints them in ("1 месеца | 2 месеца | 3 месеца | 15 дни"): 15 days
      // first, then 1 month, then 3 months. A wording the table does not name
      // keeps the portal's own order, after those three. The rank is only used
      // for the period list - every other select keeps the portal's order.
      var AUTO_PERIOD_ORDER = [
        /^15\s*(?:дни|дена|ден|gun|gün|day|days)(?![\u0400-\u04ffa-z0-9])/,
        /^1\s*(?:месец|месеца|месеци|ay|ayi|aylik|month|months)(?![\u0400-\u04ffa-z0-9])/,
        /^3\s*(?:месец|месеца|месеци|ay|ayi|aylik|month|months)(?![\u0400-\u04ffa-z0-9])/,
      ];
      var autoPeriodRank = function (portal, text) {
        var folded = autoFold(text);
        for (var i = 0; i < AUTO_PERIOD_ORDER.length; i += 1) {
          if (AUTO_PERIOD_ORDER[i].test(folded)) return i + 1;
        }
        return AUTO_PERIOD_ORDER.length + 1;
      };
      var autoIsPeriodList = function (portal) {
        var key = "";
        try { key = autoFieldKeyFor(portal); } catch (e) { key = ""; }
        return key === "duration";
      };
      var autoAvoidDroppedPeriod = function () {
        var nodes = document.querySelectorAll ? document.querySelectorAll("select") : [];
        for (var i = 0; i < nodes.length; i += 1) {
          var el = nodes[i];
          if (!el || el.disabled || !visible(el)) continue;
          var key = "";
          try { key = autoFieldKeyFor(el); } catch (e) { key = ""; }
          if (key !== "duration") continue;
          var list = el.options || [];
          var opt = list[Number(el.selectedIndex)];
          var text = String((opt && (opt.text || opt.value)) || "").replace(/\s+/g, " ").trim();
          if (!autoDroppedOption(el, text)) continue;
          // The first period the kiosk DOES offer, in the kiosk's own order
          // (15 days first) - not the portal's first one.
          var best = -1;
          var bestRank = 0;
          for (var o = 0; o < list.length; o += 1) {
            var other = list[o];
            var otherText = String((other && (other.text || other.value)) || "").replace(/\s+/g, " ").trim();
            if (!otherText || autoDroppedOption(el, otherText)) continue;
            if (EMPTY_VALUES.indexOf(norm(other.value)) !== -1 && bareChoiceText(otherText) === "") continue;
            var rank = autoPeriodRank(el, otherText);
            if (best < 0 || rank < bestRank) {
              best = o;
              bestRank = rank;
            }
          }
          if (best < 0) continue;
          try { el.selectedIndex = best; } catch (e2) { continue; }
          notify(el);
        }
      };
      var autoSelectOptions = function (portal) {
        var out = [];
        var list = portal && portal.options ? portal.options : [];
        for (var i = 0; i < list.length; i += 1) {
          var opt = list[i];
          var text = String((opt && (opt.text || opt.value)) || "").replace(/\s+/g, " ").trim();
          var value = String(opt && opt.value != null ? opt.value : "");
          if (!text) continue;
          if (autoDroppedOption(portal, text)) continue;
          if (EMPTY_VALUES.indexOf(norm(value)) !== -1 && bareChoiceText(text) === "") continue;
          if (EMPTY_VALUES.indexOf(norm(text)) !== -1 && bareChoiceText(text) === "") continue;
          out.push({ index: i, text: text });
        }
        // The period buttons read 15 days, 1 month, 3 months - the kiosk's own
        // order, never the portal's ("1 месеца | 3 месеца | 15 дни"). The
        // portal's own option index stays with each entry, so a pick still
        // selects the right option of the real select.
        if (out.length > 1 && autoIsPeriodList(portal)) {
          var ranked = out.map(function (entry, at) {
            return { entry: entry, at: at, rank: autoPeriodRank(portal, entry.text) };
          });
          ranked.sort(function (a, b) {
            if (a.rank !== b.rank) return a.rank - b.rank;
            return a.at - b.at;
          });
          out = ranked.map(function (item) { return item.entry; });
        }
        return out;
      };
      var autoSyncCard = function (card) {
        var portal = card.el;
        // The scan marked this field suspicious (see the scan warnings / the
        // QR plate check): its kiosk card carries a light orange border.
        var suspectTarget = "";
        try {
          suspectTarget = AUTO_KEY_TARGETS[autoFieldKeyFor(portal)] || "";
        } catch (e) {}
        if (card.node && card.node.classList) {
          card.node.classList.toggle(
            "auto-suspect",
            Boolean(suspectTarget) &&
              (PAYLOAD.suspicious || []).indexOf(suspectTarget) !== -1
          );
        }
        if (card.kind === "checkbox") {
          if (card.ourInput) card.ourInput.checked = portal.checked === true;
          if (card.node && card.node.classList && portal.checked === true) {
            card.node.classList.remove("auto-missing");
          }
          return;
        }
        if (card.kind === "choices") {
          autoChoiceButtons(card);
          var choice = selectedOption(portal);
          var choiceEmpty = !choice || fieldIsEmpty(portal);
          var hasChoiceOptions = autoSelectOptions(portal).length > 0;
          // A list that has not been filled in (or an empty required one)
          // pulses its buttons, exactly like an empty picker does.
          var choiceAwaiting = autoAwaitingCard(portal, choiceEmpty || !hasChoiceOptions);
          if (card.node && card.node.classList) {
            card.node.classList.toggle("auto-awaiting", Boolean(choiceAwaiting));
            if (card.node.classList.contains("auto-missing") && !autoControlEmpty(portal)) {
              card.node.classList.remove("auto-missing");
            }
          }
          if (card.node && typeof card.node.setAttribute === "function") {
            card.node.setAttribute("aria-busy", choiceAwaiting ? "true" : "false");
          }
          return;
        }
        if (card.kind === "select") {
          var option = selectedOption(portal);
          var text = option ? String(option.text || option.value || "") : "";
          var empty = !option || fieldIsEmpty(portal);
          var hasOptions = autoSelectOptions(portal).length > 0;
          if (card.valueEl) {
            var key = "";
            try { key = autoFieldKeyFor(portal); } catch (e) {}
            if (empty) {
              // The make and model lists open on "Another (I'll type it in
              // myself)": the customer types that make / model in the Other
              // brand / Other model box; the portal's list stays one tap away.
              card.valueEl.textContent = AUTO_OTHER_KEYS[key]
                ? autoText("chooseOther")
                : hasOptions
                  ? autoText("choose")
                  : key === "model" ? autoText("chooseMakeFirst") : autoText("noOptions");
              if (!hasOptions) empty = true;
            } else if (AUTO_OTHER_KEYS[key] && autoIsOtherOption(text)) {
              card.valueEl.textContent = autoText("chooseOther");
            } else {
              card.valueEl.textContent = autoOptionTextFor(portal, text) || text || "—";
            }
            var btn = card.valueEl.parentNode;
            if (btn && btn.classList) {
              if (empty) btn.classList.add("auto-empty");
              else btn.classList.remove("auto-empty");
            }
          }
          // A select still waiting for its options/value (the model list after
          // the make) or an empty required one pulses while the value is missing.
          var selectAwaiting = autoAwaitingCard(portal, empty || !hasOptions);
          if (card.node && card.node.classList) {
            card.node.classList.toggle("auto-awaiting", Boolean(selectAwaiting));
            if (card.node.classList.contains("auto-missing") && !autoControlEmpty(portal)) {
              card.node.classList.remove("auto-missing");
            }
          }
          if (card.node && typeof card.node.setAttribute === "function") {
            card.node.setAttribute("aria-busy", selectAwaiting ? "true" : "false");
          }
          return;
        }
        if (card.ourInput) {
          var value = String(portal.value == null ? "" : portal.value);
          if (card.ourInput.value !== value) card.ourInput.value = value;
        }
        var awaiting = autoAwaitingCard(portal, !String(portal.value == null ? "" : portal.value).trim());
        if (card.node && card.node.classList) {
          card.node.classList.toggle("auto-awaiting", Boolean(awaiting));
          if (card.node.classList.contains("auto-missing") && !autoControlEmpty(portal)) {
            card.node.classList.remove("auto-missing");
          }
        }
        if (card.node && typeof card.node.setAttribute === "function") {
          card.node.setAttribute("aria-busy", awaiting ? "true" : "false");
        }
      };
      // The required-fields notice, above the step buttons: names the field the
      // portal wants filled ("Declaration is required") in the customer's
      // language. The portal's own error sits under the wizard shell - or is a
      // bare "Полето е задължително." alert that names nothing at all.
      var autoShowNotice = function (text) {
        if (!autoNotice) return;
        autoNotice.textContent = String(text || "");
        autoNotice.classList.toggle("auto-hidden", !text);
      };
      var autoHideNotice = function () {
        autoShowNotice("");
      };
      var autoRequiredLabel = function (el) {
        var label = "";
        try { label = autoFieldLabelFor(el); } catch (e) { label = ""; }
        return label || autoText("field");
      };
      // Red-outlines the cards whose value is still missing and shows the
      // notice naming them. Returns true when nothing is missing.
      var autoMarkRequired = function (extra, opts) {
        var missing = autoRequiredMissing();
        var fromAlert = Boolean(opts && opts.alert === true);
        if (extra && extra.length) {
          for (var x = 0; x < extra.length; x += 1) {
            if (missing.indexOf(extra[x]) === -1) missing.push(extra[x]);
          }
        }
        var firstCard = null;
        for (var i = 0; i < autoCards.length; i += 1) {
          var card = autoCards[i];
          if (!card || !card.node || !card.node.classList) continue;
          var bad = missing.indexOf(card.el) !== -1;
          card.node.classList.toggle("auto-missing", bad);
          if (bad && !firstCard) firstCard = card;
        }
        if (!missing.length) {
          if (fromAlert) {
            autoShowNotice(autoText("requiredMissing"));
            return false;
          }
          autoHideNotice();
          return true;
        }
        var names = [];
        for (var n = 0; n < missing.length && n < 3; n += 1) {
          var label = autoRequiredLabel(missing[n]);
          if (names.indexOf(label) === -1) names.push(label);
        }
        var text;
        if (names.length === 1) {
          text = String(autoText("requiredField")).replace("{field}", names[0]);
        } else {
          text = String(autoText("requiredFields")).replace("{fields}", names.join(", "));
        }
        if (missing.length > names.length) text += " …";
        autoShowNotice(text);
        if (firstCard && (!opts || opts.scroll !== false)) {
          if (typeof firstCard.node.scrollIntoView === "function") {
            try {
              firstCard.node.scrollIntoView({ block: "center" });
            } catch (e) {
              try { firstCard.node.scrollIntoView(); } catch (e2) {}
            }
          }
        }
        return false;
      };
      // The portal's own validation alert ("Полето е задължително." / "This
      // field is required."): never a blocking native box, and never without
      // saying WHICH field. The wizard names the field and outlines its card.
      var autoHandleValidationAlert = function (text) {
        if (PAYLOAD.autonomous !== true) return false;
        if (!autoShell) return false;
        var raw = String(text == null ? "" : text);
        if (!raw) return false;
        if (PAGE_ERROR_PATTERN.test(raw)) return false;
        if (!AUTO_REQUIRED_TEXT.test(autoFold(raw))) return false;
        state.requiredMarked = true;
        autoMarkRequired(autoFlaggedControls(), { alert: true });
        return true;
      };

      var autoClosePicker = function () {
        if (autoPickBox && autoPickBox.parentNode) {
          autoPickBox.parentNode.removeChild(autoPickBox);
        }
        autoPickBox = null;
        if (autoDateBox && autoDateBox.parentNode) {
          autoDateBox.parentNode.removeChild(autoDateBox);
        }
        autoDateBox = null;
        // The picker/calendar the customer had open is gone: every card's border
        // pulse may run again - one whose value is still missing starts over.
        for (var p = 0; p < autoCards.length; p += 1) autoSetCardPaused(autoCards[p], false);
      };
      var autoOpenPicker = function (card) {
        autoClosePicker();
        // The customer tapped this field: its pulse pauses while the list is up.
        autoSetCardPaused(card, true);
        var portal = card.el;
        var options = autoSelectOptions(portal);
        autoPickBox = autoEl("div", "auto-pick-box");
        var panel = autoEl("div", "auto-pick-panel");
        var head = autoEl("div", "auto-pick-head");
        head.appendChild(
          autoEl("span", "", autoText("pickTitle") + " · " + autoFieldLabelFor(portal))
        );
        var closeBtn = autoEl("button", "auto-pick-close", "✕");
        closeBtn.type = "button";
        closeBtn.addEventListener("click", autoClosePicker);
        head.appendChild(closeBtn);
        panel.appendChild(head);
        var listBox = autoEl("div", "auto-pick-list");
        var currentIndex = Number(portal.selectedIndex);
        var pickSearch = null;
        var pickKey = "";
        try { pickKey = autoFieldKeyFor(portal); } catch (e) {}
        // The make and model lists carry "Another (I'll type it in myself)" as
        // their first entry (and their default choice): the customer types that
        // make / model in the Other brand / Other model box.
        var otherEntry = AUTO_OTHER_KEYS[pickKey] ? { index: -1, text: "", other: true } : null;
        var pickOption = function (entry) {
          if (entry.other) {
            var otherIndex = autoPickOther(portal);
            if (otherIndex < 0) return;
            var before = Number(portal.selectedIndex);
            try { portal.selectedIndex = otherIndex; } catch (e) {}
            if (Number(portal.selectedIndex) === before) return;
            notify(portal);
            try { portal.setAttribute("data-insurance-worker-edited", "1"); } catch (e) {}
            queueRemember(portal, true);
            flushRemembered();
            return;
          }
          try { portal.selectedIndex = entry.index; } catch (e) {}
          // The portal's own validation and postbacks run on the change, just
          // as they do for a pick made in the portal page itself.
          notify(portal);
          try { portal.setAttribute("data-insurance-worker-edited", "1"); } catch (e) {}
          queueRemember(portal, true);
          flushRemembered();
          // A start hour the customer picked that would put the policy in the
          // past is moved to the next whole hour (see autoNudgeStartMoment).
          autoNudgeStartMoment(portal);
          // "Вид МПС по обем/тонаж/места" and "Вид МПС": a band the customer
          // picks by hand stands while the engine capacity / power is unchanged;
          // a new Вид МПС re-picks the volume band that class uses (see
          // autoApplyVehicleType / autoApplyVehicleKind).
          if (pickKey === "typeVolume") {
            autoTypeVolumeManual = autoCurrentEngineCapacity();
          } else if (pickKey === "vehicleKind") {
            autoVehicleKindManual = autoCurrentPower();
            autoTypeVolumeManual = null;
            autoApplyVehicleType();
          }
        };
        var renderList = function () {
          listBox.textContent = "";
          var query = autoFold(pickSearch ? pickSearch.value : "");
          var shown = 0;
          var selectedNode = null;
          var rows = otherEntry ? [otherEntry].concat(options) : options;
          rows.forEach(function (entry) {
            // The portal's option text stays the list's identity; what the
            // customer reads (and searches) is its translation, when known.
            var label = entry.other
              ? autoText("chooseOther")
              : (autoOptionTextFor(portal, entry.text) || entry.text);
            if (query && autoFold(entry.text + " " + label).indexOf(query) === -1) return;
            var isSelected = entry.other
              ? (currentIndex < 0 || fieldIsEmpty(portal))
              : entry.index === currentIndex;
            var item = autoEl(
              "button",
              "auto-pick-item" + (isSelected ? " selected" : ""),
              label
            );
            item.type = "button";
            if (isSelected) selectedNode = item;
            item.addEventListener("click", function () {
              pickOption(entry);
              autoClosePicker();
              if (__autonomousRefresh) __autonomousRefresh();
              setTimeout(function () {
                if (__autonomousRefresh) __autonomousRefresh();
              }, 400);
              setTimeout(function () {
                if (__autonomousRefresh) __autonomousRefresh();
              }, 1200);
            });
            listBox.appendChild(item);
            shown += 1;
          });
          if (!shown) {
            var emptyText = options.length
              ? autoText("pickNoMatch")
              : pickKey === "model" ? autoText("chooseMakeFirst") : autoText("noOptions");
            listBox.appendChild(autoEl("div", "auto-hint", emptyText));
          } else if (!options.length && pickKey === "model") {
            // The model list is still waiting for the make: the hint sits under
            // the "Another" entry, so the empty list explains itself.
            listBox.appendChild(autoEl("div", "auto-hint", autoText("chooseMakeFirst")));
          }
          // A long list (the models, the makes) opens scrolled to the option
          // the portal already has: the customer sees the current choice, not
          // the top of the list.
          if (selectedNode && typeof selectedNode.scrollIntoView === "function") {
            try {
              selectedNode.scrollIntoView({ block: "center" });
            } catch (e) {
              try { selectedNode.scrollIntoView(); } catch (e2) {}
            }
          }
        };
        // A long list (e.g. the models) gets a filter input on top; a short one
        // (10-20 options) is quick enough to scroll without one.
        if (options.length > 20) {
          var searchRow = autoEl("div", "auto-input-row auto-pick-search-row");
          pickSearch = document.createElement("input");
          pickSearch.className = "auto-input auto-pick-search";
          pickSearch.type = "text";
          pickSearch.setAttribute("autocomplete", "off");
          pickSearch.setAttribute("spellcheck", "false");
          pickSearch.setAttribute("placeholder", autoText("pickSearch"));
          searchRow.appendChild(
            autoClearButton(pickSearch, function () {
              renderList();
              try {
                if (typeof pickSearch.focus === "function") pickSearch.focus();
              } catch (e) {}
            })
          );
          searchRow.appendChild(pickSearch);
          panel.appendChild(searchRow);
          pickSearch.addEventListener("input", renderList);
        }
        renderList();
        panel.appendChild(listBox);
        autoPickBox.appendChild(panel);
        autoShell.appendChild(autoPickBox);
      };
      // The date cards' own calendar: a dark bottom sheet over the wizard (the
      // same shape as the select picker), Monday first, with Today / Temizle.
      // A picked day is written into the real portal input in its own format
      // (dd.mm.yyyy) and into the wizard's field, exactly like typing it.
      var autoOpenDatePicker = function (card) {
        autoClosePicker();
        // The customer tapped the calendar: the field's pulse pauses while it is up.
        autoSetCardPaused(card, true);
        var portal = card.el;
        var input = card.ourInput;
        var monthIso = dateIsoFromValue(portal.value) || dateTodayIso();
        autoDateBox = autoEl("div", "auto-pick-box auto-date-box");
        var panel = autoEl("div", "auto-pick-panel auto-date-panel");
        var head = autoEl("div", "auto-pick-head");
        head.appendChild(
          autoEl("span", "", autoText("pickDate") + " · " + autoFieldLabelFor(portal))
        );
        var closeBtn = autoEl("button", "auto-pick-close", "✕");
        closeBtn.type = "button";
        closeBtn.addEventListener("click", autoClosePicker);
        head.appendChild(closeBtn);
        panel.appendChild(head);

        var nav = autoEl("div", "auto-date-nav");
        var prevBtn = autoEl("button", "", "‹");
        prevBtn.type = "button";
        prevBtn.setAttribute("aria-label", autoText("prevMonth"));
        var monthLabel = autoEl("div", "auto-date-month", "");
        var nextBtn = autoEl("button", "", "›");
        nextBtn.type = "button";
        nextBtn.setAttribute("aria-label", autoText("nextMonth"));
        nav.appendChild(prevBtn);
        nav.appendChild(monthLabel);
        nav.appendChild(nextBtn);
        panel.appendChild(nav);

        var week = autoEl("div", "auto-date-week");
        var weekNames = AUTO_DATE_WEEKDAYS[autoLangKey()] || AUTO_DATE_WEEKDAYS.en;
        weekNames.forEach(function (name) {
          week.appendChild(autoEl("span", "", name));
        });
        panel.appendChild(week);

        var grid = autoEl("div", "auto-date-grid");
        panel.appendChild(grid);

        var foot = autoEl("div", "auto-date-foot");
        var todayBtn = autoEl("button", "", autoText("today"));
        todayBtn.type = "button";
        var clearBtn = autoEl("button", "", autoText("clear"));
        clearBtn.type = "button";
        foot.appendChild(todayBtn);
        foot.appendChild(clearBtn);
        panel.appendChild(foot);

        var applyDay = function (iso, clear) {
          var text = clear ? "" : formatPortalDate(portal, iso);
          autoPushValue(portal, text, true);
          if (input) input.value = text;
          // A day picked in the calendar that would start the policy in the
          // past is moved to the next whole hour (see autoNudgeStartMoment).
          autoNudgeStartMoment(portal);
          autoClosePicker();
          if (__autonomousRefresh) __autonomousRefresh();
          setTimeout(function () {
            if (__autonomousRefresh) __autonomousRefresh();
          }, 400);
          setTimeout(function () {
            if (__autonomousRefresh) __autonomousRefresh();
          }, 1200);
        };
        var renderGrid = function () {
          var month = dateIsoFromValue(monthIso) || dateTodayIso();
          var monthKey = month.slice(0, 7);
          var names = AUTO_DATE_MONTHS[autoLangKey()] || AUTO_DATE_MONTHS.en;
          monthLabel.textContent =
            names[Number(month.slice(5, 7)) - 1] + " " + month.slice(0, 4);
          var selected = dateIsoFromValue(portal.value);
          var today = dateTodayIso();
          grid.textContent = "";
          dateMonthGrid(month).forEach(function (day) {
            var btn = autoEl(
              "button",
              "auto-date-day" +
                (day.slice(0, 7) !== monthKey ? " out" : "") +
                (day === today ? " today" : "") +
                (day === selected ? " selected" : ""),
              String(Number(day.slice(8, 10)))
            );
            btn.type = "button";
            btn.setAttribute("data-iso", day);
            btn.addEventListener("click", function () {
              applyDay(day, false);
            });
            grid.appendChild(btn);
          });
        };
        var shiftMonth = function (delta) {
          var base = dateIsoFromValue(monthIso) || dateTodayIso();
          monthIso = dateIsoFromDate(
            new Date(Number(base.slice(0, 4)), Number(base.slice(5, 7)) - 1 + delta, 1)
          );
          renderGrid();
        };
        prevBtn.addEventListener("click", function () { shiftMonth(-1); });
        nextBtn.addEventListener("click", function () { shiftMonth(1); });
        todayBtn.addEventListener("click", function () { applyDay(dateTodayIso(), false); });
        clearBtn.addEventListener("click", function () { applyDay("", true); });
        renderGrid();
        autoDateBox.appendChild(panel);
        autoShell.appendChild(autoDateBox);
      };
      // Typing goes straight into a native input: the Windows on-screen
      // keyboard (brought up by the system) types into it.
      // The portal's own save/submit control (the last page's "Запиши" / save
      // button). Login buttons never match: the login page is skipped entirely.
      var AUTO_SAVE_WORDS = [
        "запиши", "запази", "издай", "изпрати", "потвърди",
        "save", "issue", "submit", "kaydet", "onayla", "tamamla"
      ];
      var AUTO_LOGIN_WORDS = ["вход", "login", "giriş", "giris"];
      var findSaveTarget = function () {
        var candidates = navCandidates();
        var best = null;
        var bestScore = 0;
        for (var i = 0; i < candidates.length; i += 1) {
          var el = candidates[i];
          var text = navText(el);
          if (!text.vis && !text.attr) continue;
          var isLogin = false;
          for (var l = 0; l < AUTO_LOGIN_WORDS.length; l += 1) {
            if (hasWord(text.vis, AUTO_LOGIN_WORDS[l])) { isLogin = true; break; }
          }
          if (isLogin) continue;
          var score = 0;
          for (var w = 0; w < AUTO_SAVE_WORDS.length; w += 1) {
            if (hasWord(text.vis, AUTO_SAVE_WORDS[w]) || text.attr.indexOf(AUTO_SAVE_WORDS[w]) !== -1) {
              score += 2;
            }
          }
          if (!score && String(el.type || "").toLowerCase() === "submit") score = 1;
          if (!score) continue;
          if (score > bestScore) {
            bestScore = score;
            best = el;
          }
        }
        if (!best) return null;
        try {
          return best.closest ? best.closest("a") || best : best;
        } catch (e) {
          return best;
        }
      };

      var autoPageTitle = function () {
        var names = [];
        var nodes = document.querySelectorAll
          ? document.querySelectorAll("input, select, textarea")
          : [];
        for (var i = 0; i < nodes.length; i += 1) {
          var n = nodes[i];
          if (!n || n.id === "__insurance_nonturk__" || isLoginField(n)) continue;
          var key = "";
          try {
            key = String((n.getAttribute && (n.getAttribute("name") || n.id)) || "").toLowerCase();
          } catch (e) {}
          if (key) names.push(key);
        }
        var joined = names.join(" ");
        if (/contract\.|validity|border\.policy|blanc/i.test(joined)) {
          return autoText("stepPolicy");
        }
        if (/vehicle\.|plaka|plate|vin|sase|sasi/i.test(joined)) {
          return autoText("stepVehicle");
        }
        if (/client|owner|adres|address|fullname|country|ulke/i.test(joined)) {
          return autoText("stepClient");
        }
        return autoText("stepGeneric");
      };
      // A signature of the controls on the page as they are now: a change means
      // the portal swapped its fields (another step, an UpdatePanel postback),
      // so the cards must be redrawn - and the values typed in first.
      var autoFieldSignature = function (controls) {
        return (controls || autoControls())
          .map(function (el) {
            var name = "";
            try { name = String((el.getAttribute && el.getAttribute("name")) || ""); } catch (e) {}
            var opts = "";
            if (String(el.tagName || "").toUpperCase() === "SELECT" && el.options) {
              var list = el.options;
              var first = list[0] ? String(list[0].text || "") : "";
              var last = list.length ? String(list[list.length - 1].text || "") : "";
              opts = "|" + list.length + "|" + first.slice(0, 40) + "|" + last.slice(0, 40);
            }
            return autoNodeUid(el) + "|" + String(el.id || "") + "|" + name + "|" +
              String(el.tagName || "") + "|" + String(el.type || "") + opts;
          })
          .join("~");
      };
      // The order of the cards. The policy page prints its start date, the
      // period and the starting hour one after another, so the date and its
      // hour used to be separated by the Duration picker. The hour is drawn
      // right beside its date, and the period goes last - the bottom of the
      // page, as a row of buttons (autoChoiceButtons).
      var autoOrderControls = function (controls) {
        var list = controls.slice();
        var keyOf = function (el) {
          try { return autoFieldKeyFor(el); } catch (e) { return ""; }
        };
        var dateAt = -1;
        var hourAt = -1;
        for (var i = 0; i < list.length; i += 1) {
          var k = keyOf(list[i]);
          if (k === "startDate" && dateAt < 0) dateAt = i;
          if (k === "startHour" && hourAt < 0) hourAt = i;
        }
        if (dateAt >= 0 && hourAt >= 0 && hourAt !== dateAt + 1) {
          var hour = list.splice(hourAt, 1)[0];
          if (hourAt < dateAt) dateAt -= 1;
          list.splice(dateAt + 1, 0, hour);
        }
        var out = [];
        var tail = [];
        for (var j = 0; j < list.length; j += 1) {
          if (keyOf(list[j]) === "duration") tail.push(list[j]);
          else out.push(list[j]);
        }
        return out.concat(tail);
      };
      var autoRenderFields = function (controls) {
        if (!autoFieldsBox) return false;
        // The refresh hands over the controls it already read (see autoRefresh):
        // scanning the whole portal page again for the same list was wasted
        // work on every sync.
        if (!controls) controls = autoOrderControls(autoControls());
        var sig = autoFieldSignature(controls);
        if (sig === autoSignature) {
          for (var i = 0; i < autoCards.length; i += 1) autoSyncCard(autoCards[i]);
          return false;
        }
        autoClosePicker();
        autoSignature = sig;
        autoFieldsBox.textContent = "";
        autoCards = [];
        controls.forEach(function (portal) {
          var card = autoBuildCard(portal);
          autoCards.push(card);
          autoFieldsBox.appendChild(card.node);
        });
        if (!controls.length) {
          autoFieldsBox.appendChild(
            autoEl("div", "auto-hint", autoText("emptyPage"))
          );
        }
        for (var j = 0; j < autoCards.length; j += 1) autoSyncCard(autoCards[j]);
        return true;
      };
      var autoChooseLanguage = function (lang, advance) {
        autoWizard.lang = lang === "tr" ? "tr" : lang === "bg" ? "bg" : "en";
        if (advance === true && autoWizard.stage === "lang") autoWizard.stage = "country";
        autoSaveWizard();
        autoSignature = "";
        if (__autonomousRefresh) __autonomousRefresh();
      };
      var autoRenderLanguage = function () {
        if (!autoLangBox) return;
        autoLangBox.textContent = "";
        autoLangBox.appendChild(
          autoEl("div", "auto-choice-title", "Dil Seçimi / Language / Език")
        );
        autoLangBox.appendChild(
          autoEl(
            "div",
            "auto-choice-hint",
            "Formu kullanacağınız dili seçin / Choose the language for this form / Изберете езика за формуляра"
          )
        );
        var choices = autoEl("div", "auto-lang-choices");
        var choiceIds = { tr: "autoLangTr", en: "autoLangEn", bg: "autoLangBg" };
        var addChoice = function (lang, label, flagCode) {
          var btn = autoEl(
            "button",
            "auto-lang-choice" + (autoWizard.lang === lang ? " selected" : ""),
            ""
          );
          btn.type = "button";
          btn.id = choiceIds[lang] || "autoLangEn";
          var img = document.createElement("img");
          img.className = "auto-choice-flag";
          img.alt = "";
          img.setAttribute("src", autoFlagSrc(flagCode));
          btn.appendChild(img);
          btn.appendChild(autoEl("span", "", label));
          btn.addEventListener("click", function () {
            autoChooseLanguage(lang, true);
          });
          choices.appendChild(btn);
        };
        addChoice("tr", "Türkçe", "tr");
        addChoice("en", "English", "gb");
        addChoice("bg", "Български", "bg");
        autoLangBox.appendChild(choices);
      };
      var autoRenderCountries = function () {
        if (!autoCountryList) return;
        var lang = autoLangKey();
        var query = autoFold(autoCountrySearch ? autoCountrySearch.value : "");
        autoCountryList.textContent = "";
        var items = autoCountryItems();
        var shown = 0;
        items.forEach(function (item) {
          var name = autoCountryLabel(item, lang);
          if (query) {
            var en = item.code ? autoCountryName(item.code, "en") : item.text;
            var tr = item.code ? autoCountryName(item.code, "tr") : item.text;
            var bg = item.code ? autoCountryName(item.code, "bg") : item.text;
            var hay = autoFold([name, en, tr, bg, item.code, item.text].join(" "));
            if (hay.indexOf(query) === -1) return;
          }
          var selected =
            autoWizard.country === item.key ||
            (item.code && autoWizard.country === item.code);
          var row = autoEl(
            "button",
            "auto-country-item" + (selected ? " selected" : ""),
            ""
          );
          row.type = "button";
          var flag = document.createElement("img");
          flag.className = "auto-choice-flag";
          flag.alt = item.code || "";
          flag.setAttribute("loading", "lazy");
          flag.setAttribute("decoding", "async");
          flag.setAttribute("src", autoFlagSrc(item.code || "un"));
          row.appendChild(flag);
          row.appendChild(autoEl("span", "auto-country-name", name || item.text));
          row.addEventListener("click", function () {
            autoWizard.country = item.key;
            autoSaveWizard();
            autoApplyCountry();
            autoRenderCountries();
          });
          autoCountryList.appendChild(row);
          shown += 1;
        });
        if (!shown) {
          autoCountryList.appendChild(autoEl("div", "auto-hint", autoText("noCountry")));
        }
      };

      var autoRenderSaved = function () {
        if (!autoSavedBox) return;
        autoSavedBox.textContent = "";
        autoSavedBox.appendChild(
          autoEl("div", "auto-saved-title", autoText("savedTitle"))
        );
        var count = typeof downloadCount === "function" ? downloadCount() : 0;
        if (count >= 2) {
          autoSavedBox.appendChild(
            autoEl("div", "auto-saved-hint", autoText("savedHint"))
          );
        } else {
          var waiting = String(autoText("savedWaiting")).replace("{n}", String(count));
          autoSavedBox.appendChild(autoEl("div", "auto-saved-hint", waiting));
          autoSavedBox.appendChild(autoEl("div", "auto-spinner"));
        }
        var walkin = PAYLOAD.mode === "walkin" || PAYLOAD.mode === "";
        var charge = PAYLOAD.charge || {};
        var known = charge.known === true && charge.amount != null;
        var payment = shadow.__insurancePayment || PAYLOAD.payment || "Cash";
        if (walkin && known) {
          var amount = Number(charge.amount) || 0;
          var cardFee = Number(charge.cardFee) || 0;
          if (payment === "Card") amount += cardFee;
          var symbol = charge.currency === "TRY" ? "TRY" : "€";
          autoSavedBox.appendChild(
            autoEl("div", "auto-saved-amount", amount.toFixed(2) + " " + symbol)
          );
          if (payment === "Card" && cardFee > 0) {
            autoSavedBox.appendChild(
              autoEl("div", "auto-saved-fee", String(autoText("cardFee")))
            );
          }
        }
        if (walkin) {
          var payRow = autoEl("div", "auto-payrow");
          var makePay = function (value, text) {
            var btn = autoEl(
              "button",
              "auto-btn" + (payment === value ? " auto-pay-selected" : ""),
              text
            );
            btn.type = "button";
            btn.addEventListener("click", function () {
              try { choosePayment(value); } catch (e) {}
              if (__autonomousRefresh) __autonomousRefresh();
            });
            return btn;
          };
          payRow.appendChild(makePay("Cash", autoText("cash")));
          payRow.appendChild(makePay("Card", autoText("card")));
          autoSavedBox.appendChild(payRow);
        }
      };

      var autoUpdateNav = function () {
        if (!autoNavBar) return;
        try {
          if (autoWizard.stage !== "form") {
            if (autoWizard.stage === "country") {
              autoPrevBtn.style.display = "flex";
              autoNextBtn.style.display = "flex";
              autoIssueBtn.style.display = "none";
              autoNavBar.style.display = "flex";
            } else {
              autoPrevBtn.style.display = "none";
              autoNextBtn.style.display = "none";
              autoIssueBtn.style.display = "none";
              autoNavBar.style.display = "none";
            }
            return;
          }
          var ready =
            PAYLOAD.ready === true &&
            !portalHasError() &&
            !state.navBusy &&
            !autoBusy &&
            !(autoShell && autoShell.classList && autoShell.classList.contains("auto-waiting"));
          var prev = ready ? findNavTarget("prev") : null;
          var next = ready ? findNavTarget("next") : null;
          var save = ready ? findSaveTarget() : null;
          if (save && next === save) next = null;
          autoPrevBtn.style.display = prev ? "flex" : "none";
          autoNextBtn.style.display = next ? "flex" : "none";
          autoIssueBtn.style.display = save ? "flex" : "none";
          autoNavBar.style.display = prev || next || save ? "flex" : "none";
        } catch (err) {
          // A page whose arrows cannot be read must not leave stale buttons up.
          autoPrevBtn.style.display = "none";
          autoNextBtn.style.display = "none";
          autoIssueBtn.style.display = "none";
          autoNavBar.style.display = "none";
        }
      };
      // While the portal's own postback/navigation runs, the old page is about
      // to be replaced: a dark veil on our shell (plus the dark view background
      // and the preload cover on the new page) keeps the real page from ever
      // showing between two steps. The veil normally comes off after a few
      // seconds (a click that did nothing must not leave it up for ever); a
      // save that is really issuing keeps it up far longer (see the Next step
      // button - the portal takes its time to issue the policy and draw the
      // two PDFs).
      var AUTO_NAV_VEIL_MS = 3000;
      var AUTO_ISSUE_VEIL_MS = 20000;
      var autoNavVeilTimer = null;
      var autoShowNavVeil = function (holdMs) {
        if (autoShell) autoShell.classList.add("auto-nav-busy");
        if (autoNavVeilTimer) clearTimeout(autoNavVeilTimer);
        autoNavVeilTimer = setTimeout(function () {
          autoNavVeilTimer = null;
          autoHideNavVeil();
        }, Number(holdMs) > 0 ? Number(holdMs) : AUTO_NAV_VEIL_MS);
      };
      var autoHideNavVeil = function () {
        if (autoNavVeilTimer) {
          clearTimeout(autoNavVeilTimer);
          autoNavVeilTimer = null;
        }
        if (autoShell && autoShell.classList) autoShell.classList.remove("auto-nav-busy");
      };
      // The wizard's page scrolls as a whole (see .auto-scroll): a new screen
      // of the wizard starts at the top, so the customer never lands on the
      // bottom of a step they have not seen yet.
      var autoResetPageScroll = function () {
        if (!autoPage) return;
        try {
          autoPage.scrollTop = 0;
        } catch (e) {}
      };
      var autoBuildShell = function () {
        if (autoShell) return;
        // Every injection runs this script afresh: drop the shell an earlier
        // injection drew (dom-ready, then did-finish-load, ...) so only the
        // newest one - with this run's field cards - is on screen.
        var previous = shadow.getElementById ? shadow.getElementById("autoShell") : null;
        if (previous && previous.parentNode) {
          try {
            previous.parentNode.removeChild(previous);
          } catch (e) {}
        }
        autoShell = document.createElement("div");
        autoShell.id = "autoShell";
        autoShell.className = "auto-shell";
        var style = document.createElement("style");
        style.textContent = AUTO_CSS;
        autoShell.appendChild(style);

        // The wizard's page: it scrolls as a whole (see .auto-scroll), so the
        // Back / Next bar is the last thing on the page instead of a bar pinned
        // over the cards. Everything inside it moves with the scroll; the
        // overlays below stay on the fixed shell.
        var autoScroll = autoEl("div", "auto-scroll");
        autoScroll.id = "autoScroll";
        autoPage = autoScroll;
        autoShell.appendChild(autoScroll);
        // The border pulses of the cards still waiting for a value pause while
        // the customer scrolls the page (see .auto-scrolling in AUTO_CSS): the
        // scroll is the first thing a customer does on a freshly drawn form, and
        // a repaint per waiting card on every frame is what made it stutter. The
        // class comes off a moment after the scrolling stops, so the pulse is
        // back as soon as the page is still.
        var autoScrollIdle = null;
        if (autoScroll.addEventListener) {
          autoScroll.addEventListener(
            "scroll",
            function () {
              if (!autoShell || !autoShell.classList) return;
              if (!autoShell.classList.contains("auto-scrolling")) {
                autoShell.classList.add("auto-scrolling");
              }
              if (autoScrollIdle) clearTimeout(autoScrollIdle);
              autoScrollIdle = setTimeout(function () {
                autoScrollIdle = null;
                if (autoShell && autoShell.classList) {
                  autoShell.classList.remove("auto-scrolling");
                }
              }, 200);
            },
            { passive: true }
          );
        }

        var top = autoEl("div", "auto-top");
        autoTopStep = autoEl("div", "auto-step", "");
        top.appendChild(autoTopStep);
        var topRight = autoEl("div", "auto-top-right");
        autoLangSwitch = autoEl("div", "auto-lang-switch");
        var addLangButton = function (lang, label, id) {
          var b = autoEl("button", "auto-lang-btn", label);
          b.type = "button";
          b.id = id;
          b.addEventListener("click", function () {
            autoChooseLanguage(lang, autoWizard.stage === "lang");
          });
          autoLangSwitch.appendChild(b);
          return b;
        };
        autoLangSwitch.__tr = addLangButton("tr", "TR", "autoLangSwitchTr");
        autoLangSwitch.__en = addLangButton("en", "EN", "autoLangSwitchEn");
        autoLangSwitch.__bg = addLangButton("bg", "BG", "autoLangSwitchBg");
        topRight.appendChild(autoLangSwitch);
        autoBrandNode = autoEl("div", "auto-brand", autoText("brand"));
        topRight.appendChild(autoBrandNode);
        // Cancel and start over: the customer's way out of the whole process
        // while the portal covers the kiosk page. It asks first (autoConfirmBox
        // below) and is hidden once the policy is issued.
        autoCancelBtn = autoEl("button", "auto-cancel-btn", "");
        autoCancelBtn.type = "button";
        autoCancelBtn.id = "autoCancel";
        autoCancelBtn.appendChild(autoEl("span", "auto-cancel-x", "✕"));
        autoCancelText = autoEl("span", "auto-cancel-text", autoText("cancel"));
        autoCancelBtn.appendChild(autoCancelText);
        autoCancelBtn.addEventListener("click", function () {
          if (autoConfirmBox) autoConfirmBox.classList.remove("auto-hidden");
        });
        topRight.appendChild(autoCancelBtn);
        top.appendChild(topRight);
        autoScroll.appendChild(top);

        autoBody = autoEl("div", "auto-body");
        autoLangBox = autoEl("div", "auto-choice auto-hidden");
        autoLangBox.id = "autoLang";
        autoBody.appendChild(autoLangBox);

        autoCountryBox = autoEl("div", "auto-choice auto-hidden");
        autoCountryBox.id = "autoCountry";
        autoCountryBox.appendChild(autoEl("div", "auto-choice-title", ""));
        autoCountryBox.appendChild(autoEl("div", "auto-choice-hint", ""));
        var searchRow = autoEl("div", "auto-input-row");
        var search = document.createElement("input");
        search.className = "auto-input auto-country-search";
        search.type = "text";
        search.setAttribute("autocomplete", "off");
        search.setAttribute("spellcheck", "false");
        // The country names are cached (see autoCountryName) and the flags load
        // lazily, so redrawing the list on each keystroke stays fast.
        search.addEventListener("input", function () {
          autoRenderCountries();
        });
        autoCountrySearch = search;
        searchRow.appendChild(
          autoClearButton(search, function () {
            autoRenderCountries();
            try {
              if (typeof search.focus === "function") search.focus();
            } catch (e) {}
          })
        );
        searchRow.appendChild(search);
        autoCountryBox.appendChild(searchRow);
        autoCountryList = autoEl("div", "auto-country-list");
        autoCountryBox.appendChild(autoCountryList);
        autoBody.appendChild(autoCountryBox);

        autoFieldsBox = autoEl("div", "auto-fields auto-hidden");
        autoFieldsBox.id = "autoFields";
        autoBody.appendChild(autoFieldsBox);
        autoScroll.appendChild(autoBody);

        autoPrepBox = autoEl("div", "auto-prep auto-hidden");
        autoPrepBox.id = "autoPrep";
        autoPrepBox.appendChild(autoEl("div", "auto-spinner"));
        autoPrepText = autoEl("div", "auto-saved-hint", autoText("preparing"));
        autoPrepBox.appendChild(autoPrepText);
        autoScroll.appendChild(autoPrepBox);

        autoSavedBox = autoEl("div", "auto-saved auto-hidden");
        autoSavedBox.id = "autoSaved";
        autoScroll.appendChild(autoSavedBox);

        autoNavBar = autoEl("div", "auto-nav");
        autoNavBar.id = "autoNav";
        autoNotice = autoEl("div", "auto-notice auto-hidden", "");
        autoNotice.id = "autoNotice";
        autoNotice.setAttribute("role", "alert");
        var makeButton = function (id, icon, text, cls) {
          var btn = document.createElement("button");
          btn.type = "button";
          btn.id = id;
          btn.className = cls;
          btn.appendChild(autoEl("span", "auto-btn-icon", icon));
          var span = autoEl("span", "auto-btn-text", text);
          btn.appendChild(span);
          btn.textSpan = span;
          btn.style.display = "none";
          return btn;
        };
        autoPrevBtn = makeButton("autoPrev", "←", autoText("back"), "auto-btn");
        autoIssueBtn = makeButton(
          "autoIssue", "→", autoText("nextStep"), "auto-btn auto-btn-issue"
        );
        autoNextBtn = makeButton(
          "autoNext", "→", autoText("next"), "auto-btn auto-btn-primary"
        );
        autoNavBar.appendChild(autoPrevBtn);
        autoNavBar.appendChild(autoIssueBtn);
        autoNavBar.appendChild(autoNextBtn);
        // The notice and the step buttons end the page: they scroll with the
        // cards above them (never a sticky/fixed bar over them).
        autoScroll.appendChild(autoNotice);
        autoScroll.appendChild(autoNavBar);

        // The spinner shown on the dark veil while a step runs or a freshly
        // loaded page is still preparing (see .auto-nav-busy / .auto-waiting).
        autoBusyBox = autoEl("div", "auto-busy");
        autoBusyBox.id = "autoBusy";
        autoBusyBox.appendChild(autoEl("div", "auto-spinner"));
        autoBusyText = autoEl("div", "auto-busy-text", autoText("loading"));
        autoBusyBox.appendChild(autoBusyText);
        autoShell.appendChild(autoBusyBox);

        // The cancel confirmation: drawn in the wizard (a portal page asks
        // nothing by itself). Confirming ends the visit in main through
        // AutonomousCancel - the portal view closes, the scan is dismissed and
        // the kiosk page returns to its landing page for the next customer.
        autoConfirmBox = autoEl("div", "auto-confirm auto-hidden");
        autoConfirmBox.id = "autoConfirm";
        var autoConfirmCard = autoEl("div", "auto-confirm-card");
        autoConfirmTitle = autoEl("div", "auto-confirm-title", autoText("cancelTitle"));
        autoConfirmHint = autoEl("div", "auto-confirm-hint", autoText("cancelHint"));
        var autoConfirmActions = autoEl("div", "auto-confirm-actions");
        autoConfirmKeep = autoEl("button", "auto-btn", autoText("cancelKeep"));
        autoConfirmKeep.type = "button";
        autoConfirmKeep.id = "autoConfirmKeep";
        autoConfirmYes = autoEl(
          "button",
          "auto-btn auto-btn-danger",
          autoText("cancelYes")
        );
        autoConfirmYes.type = "button";
        autoConfirmYes.id = "autoConfirmYes";
        autoConfirmKeep.addEventListener("click", function () {
          if (autoConfirmBox) autoConfirmBox.classList.add("auto-hidden");
        });
        autoConfirmYes.addEventListener("click", function () {
          if (autoConfirmBox) autoConfirmBox.classList.add("auto-hidden");
          try {
            if (
              window.bulinsBridge &&
              typeof window.bulinsBridge.cancelKiosk === "function"
            ) {
              window.bulinsBridge.cancelKiosk();
            }
          } catch (e) {}
        });
        autoConfirmActions.appendChild(autoConfirmKeep);
        autoConfirmActions.appendChild(autoConfirmYes);
        autoConfirmCard.appendChild(autoConfirmTitle);
        autoConfirmCard.appendChild(autoConfirmHint);
        autoConfirmCard.appendChild(autoConfirmActions);
        autoConfirmBox.appendChild(autoConfirmCard);
        autoShell.appendChild(autoConfirmBox);

        // The worker's own overlay chrome is not the kiosk's: keep it hidden.
        ["back", "bar", "cancelScan", "nav", "completeBanner"].forEach(function (id) {
          var node = shadow.getElementById ? shadow.getElementById(id) : null;
          if (node && node.style) node.style.display = "none";
        });
        try {
          var err = shadow.getElementById ? shadow.getElementById("errorBox") : null;
          if (err && err.style) err.style.bottom = "110px";
        } catch (e) {}

        autoPrevBtn.addEventListener("click", function () {
          if (state.navBusy || autoBusy) return;
          if (autoWizard.stage === "country") {
            autoWizard.stage = "lang";
            autoSaveWizard();
            if (__autonomousRefresh) __autonomousRefresh();
            return;
          }
          autoShowNavVeil();
          activateNav("prev");
          setTimeout(function () { if (__autonomousRefresh) __autonomousRefresh(); }, 1500);
        });
        autoNextBtn.addEventListener("click", function () {
          if (state.navBusy || autoBusy) return;
          if (autoWizard.stage === "country") {
            autoApplyCountry();
            autoWizard.stage = "form";
            autoSaveWizard();
            if (__autonomousRefresh) __autonomousRefresh();
            return;
          }
          // An empty required field: name it (and outline its card) instead of
          // letting the portal's bare "Полето е задължително." say nothing.
          state.requiredMarked = true;
          if (!autoMarkRequired(null, { scroll: true })) return;
          autoShowNavVeil();
          activateNav("next");
          setTimeout(function () { if (__autonomousRefresh) __autonomousRefresh(); }, 1500);
        });
        autoIssueBtn.addEventListener("click", function () {
          if (state.navBusy || autoBusy) return;
          var ready = PAYLOAD.ready === true && !portalHasError();
          var target = ready ? findSaveTarget() : null;
          if (!target) return;
          state.requiredMarked = true;
          if (!autoMarkRequired(null, { scroll: true })) return;
          flushRemembered();
          flushSuggestions();
          autoBusy = true;
          state.navBusy = true;
          autoIssueBtn.disabled = true;
          if (autoIssueBtn.textSpan) {
            autoIssueBtn.textSpan.textContent = autoText("saving");
          }
          // The portal is issuing the policy: its answer IS the saved page, so
          // the veil and the disabled button stay up until that page arrives (a
          // new document runs this script afresh, so this timer never fires for
          // a save that worked). It used to come off after a couple of seconds
          // and show the old form again with the button live - the customer,
          // seeing the same step back, tapped save once more and the portal had
          // to start the whole issuance again, which is what made the wait
          // after the last step feel endless. A save the portal ignored is
          // released after AUTO_ISSUE_VEIL_MS so the customer can try again.
          autoShowNavVeil(AUTO_ISSUE_VEIL_MS);
          // The veil says what the wait is: the portal is issuing the policy.
          if (autoBusyText) autoBusyText.textContent = autoText("issuing");
          clickEl(target);
          setTimeout(function () {
            // Released (or the page never moved): the customer may try again.
            if (!autoBusy) return;
            autoBusy = false;
            state.navBusy = false;
            autoIssueBtn.disabled = false;
            if (autoIssueBtn.textSpan) {
              autoIssueBtn.textSpan.textContent = autoText("nextStep");
            }
            autoHideNavVeil();
            if (__autonomousRefresh) __autonomousRefresh();
          }, AUTO_ISSUE_VEIL_MS);
        });

        shadow.appendChild(autoShell);
        // The preload's first-paint cover (renderer/bulinsViewPreload.js) has
        // done its job now that the opaque shell is up. Left in the page its
        // spinner kept animating behind the wizard for the rest of the visit -
        // a repaint of the page on every frame, which also showed up as a
        // stuttering scroll on the form. The next portal page gets its own
        // fresh cover from the preload.
        try {
          var autoCover = document.getElementById
            ? document.getElementById("__insurance_auto_cover__")
            : null;
          if (autoCover && autoCover.style) autoCover.style.display = "none";
        } catch (e) {}
      };
      // The wizard must never die silently and leave an empty screen behind: a
      // failure is drawn (and reported to the app's error list) instead.
      var autoShowError = function (err) {
        try {
          if (!autoFieldsBox) return;
          autoFieldsBox.textContent = "";
          autoFieldsBox.appendChild(
            autoEl("div", "auto-hint", autoText("unavailable"))
          );
          var detail = String((err && err.message) || err || "").slice(0, 200);
          if (detail) autoFieldsBox.appendChild(autoEl("div", "auto-hint", detail));
        } catch (e) {}
        try {
          if (window.bulinsBridge && typeof window.bulinsBridge.error === "function") {
            window.bulinsBridge.error({
              kind: "overlay",
              message: "The kiosk form could not be drawn on this page.",
              detail: String((err && err.stack) || err || "").slice(0, 1500),
            });
          }
        } catch (e) {}
      };
      var autoSyncLabels = function () {
        if (autoBrandNode) autoBrandNode.textContent = autoText("brand");
        if (autoPrepText) autoPrepText.textContent = autoText("preparing");
        if (autoBusyText) autoBusyText.textContent = autoText(autoBusy ? "issuing" : "loading");
        if (autoCancelText) autoCancelText.textContent = autoText("cancel");
        if (autoConfirmTitle) autoConfirmTitle.textContent = autoText("cancelTitle");
        if (autoConfirmHint) autoConfirmHint.textContent = autoText("cancelHint");
        if (autoConfirmKeep) autoConfirmKeep.textContent = autoText("cancelKeep");
        if (autoConfirmYes) autoConfirmYes.textContent = autoText("cancelYes");
        if (autoPrevBtn && autoPrevBtn.textSpan) autoPrevBtn.textSpan.textContent = autoText("back");
        if (autoNextBtn && autoNextBtn.textSpan) autoNextBtn.textSpan.textContent = autoText("next");
        if (autoIssueBtn && autoIssueBtn.textSpan && !autoBusy) {
          autoIssueBtn.textSpan.textContent = autoText("nextStep");
        }
        if (autoLangSwitch) {
          if (autoLangSwitch.__tr) autoLangSwitch.__tr.classList.toggle("active", autoWizard.lang === "tr");
          if (autoLangSwitch.__en) autoLangSwitch.__en.classList.toggle("active", autoWizard.lang === "en");
          if (autoLangSwitch.__bg) autoLangSwitch.__bg.classList.toggle("active", autoWizard.lang === "bg");
        }
        if (autoCountryBox && autoCountryBox.children) {
          if (autoCountryBox.children[0]) autoCountryBox.children[0].textContent = autoText("countryTitle");
          if (autoCountryBox.children[1]) autoCountryBox.children[1].textContent = autoText("countryHint");
        }
        if (autoCountrySearch) autoCountrySearch.setAttribute("placeholder", autoText("countrySearch"));
      };
      var autoRefreshing = false;
      var autoRefresh = function () {
        if (!autoShell || autoRefreshing) return;
        // A later injection (dom-ready, did-finish-load, a side pass) replaced
        // the shell this run drew - its leftover timers (syncAll at 500 / 1500
        // ms, the fill retries, the settle veil) must not keep working on a
        // shell that is no longer on the page: reading every control and
        // rebuilding the cards for a removed shell was wasted work at the very
        // moment the customer is on the new one.
        if (autoShell.parentNode == null) return;
        var issued = PAYLOAD.issued === true;
        var login = false;
        var langStage = false;
        var countryStage = false;
        var waiting = false;
        try {
          ["back", "bar", "cancelScan", "nav", "completeBanner"].forEach(function (id) {
            var node = shadow.getElementById ? shadow.getElementById(id) : null;
            if (node && node.style) node.style.display = "none";
          });
          autoSyncLabels();
          // Once the policy is issued there is nothing left to cancel: the
          // saved screen stays up while the PDFs print and the visit completes
          // itself.
          if (autoCancelBtn) autoCancelBtn.style.display = issued ? "none" : "inline-flex";
          if (autoConfirmBox && issued) autoConfirmBox.classList.add("auto-hidden");
          login = !issued && autoIsLoginPage();
          langStage = !issued && !login && autoWizard.stage === "lang";
          countryStage = !issued && !login && autoWizard.stage === "country";
          // A page that has not finished loading yet (the dom-ready injection
          // runs before the portal's form is complete) - or a portal page with
          // no controls at all (the menu / redirect pages the kiosk's automatic
          // login and form opening pass through): the dark veil and its spinner
          // stay up, so the customer never sees half-built, empty or "no fields"
          // screens between the reading screen and the form. A page that stays
          // control-less for a few seconds shows its cards (the empty hint)
          // instead, so a visit can never hide behind the spinner for ever.
          waiting = PAYLOAD.ready !== true && !issued && !login;
          var settling = false;
          if (!waiting && !issued && !login && !langStage && !countryStage) {
            var hasControls = false;
            try { hasControls = autoControls().length > 0; } catch (e) { hasControls = true; }
            if (!hasControls) {
              if (!state.noControlsSince) state.noControlsSince = Date.now();
              waiting = Date.now() - state.noControlsSince < AUTO_NO_CONTROLS_MS;
            } else {
              state.noControlsSince = 0;
              // The page is ready, but the wizard is still dressing it (the fill
              // pass, its retries, the passes right after the load). The veil
              // stays a moment longer, so the customer is handed a form that is
              // already still instead of one still being worked on (see
              // autoSettling).
              settling = autoSettling();
            }
          } else if (issued || login || langStage || countryStage) {
            state.noControlsSince = 0;
          }
          if (autoShell && autoShell.classList) {
            autoShell.classList.toggle("auto-waiting", waiting);
            autoShell.classList.toggle("auto-settling", settling);
          }
          // The same words as the preload's first-paint cover while a page is
          // preparing; "Loading…" while a step's postback runs and "Issuing…"
          // while the portal is saving the policy.
          if (autoBusyText) {
            autoBusyText.textContent = autoText(
              waiting || settling ? "preparing" : autoBusy ? "issuing" : "loading"
            );
          }
          // The settle veil comes off by itself when its window ends (a fill
          // that finishes refreshes anyway - see runFill).
          if (settling) {
            if (!autoSettleTimer) {
              autoSettleTimer = setTimeout(function () {
                autoSettleTimer = null;
                if (autoRefresh) autoRefresh();
              }, 250);
            }
          } else if (autoSettleTimer) {
            clearTimeout(autoSettleTimer);
            autoSettleTimer = null;
          }
          // The control-less page's veil is a grace window, not a wait for
          // something else to happen: the portal draws no new nodes on such a
          // page and the fill pass has nothing to type there, so a re-check has
          // to be scheduled for the moment the window ends (see
          // AUTO_NO_CONTROLS_MS). Without it the veil stayed up for ever and the
          // kiosk never showed that page's own save step (its "Запиши" button is
          // a submit control, so it is not a field and the page counts as
          // control-less). A page that is not ready yet needs no timer: its
          // did-finish-load pass injects the script again.
          var waitLeft = 0;
          if (waiting && PAYLOAD.ready === true && state.noControlsSince) {
            waitLeft = Math.max(0, AUTO_NO_CONTROLS_MS - (Date.now() - state.noControlsSince));
          }
          if (waitLeft > 0) {
            if (!autoWaitTimer) {
              autoWaitTimer = setTimeout(function () {
                autoWaitTimer = null;
                if (autoRefresh) autoRefresh();
              }, waitLeft + 50);
            }
          } else if (autoWaitTimer) {
            clearTimeout(autoWaitTimer);
            autoWaitTimer = null;
          }
          if (autoTopStep) {
            autoTopStep.textContent = issued
              ? autoText("savedTitle")
              : login
                ? autoText("preparing")
                : langStage
                  ? "Dil Seçimi / Language / Език"
                  : countryStage
                    ? autoText("stepCountry")
                    : autoPageTitle();
          }
          if (autoBody) autoBody.style.display = issued || login ? "none" : "";
          if (autoLangBox) autoLangBox.classList.toggle("auto-hidden", !langStage);
          if (autoCountryBox) autoCountryBox.classList.toggle("auto-hidden", !countryStage);
          if (autoFieldsBox) {
            autoFieldsBox.classList.toggle("auto-hidden", !( !issued && !login && !langStage && !countryStage ));
          }
          if (autoPrepBox) {
            autoPrepBox.style.display = login ? "flex" : "none";
            // The box carries .auto-hidden (display:none !important): an inline
            // display alone cannot beat it, so the class goes with it.
            autoPrepBox.classList.toggle("auto-hidden", !login);
          }
          if (autoSavedBox) {
            autoSavedBox.style.display = issued ? "flex" : "none";
            autoSavedBox.classList.toggle("auto-hidden", !issued);
          }
          if (autoNavBar) autoNavBar.style.display = issued || login ? "none" : "flex";
          // The required-fields notice belongs to the form step only.
          if (autoNotice && (issued || login || langStage || countryStage)) {
            autoNotice.classList.add("auto-hidden");
          }
          // Another screen of the wizard starts at the top of the page: the
          // customer was at the bottom (the step buttons) of the old one.
          var pageStage = issued
            ? "saved"
            : login
              ? "login"
              : langStage
                ? "lang"
                : countryStage
                  ? "country"
                  : "form";
          if (pageStage !== autoPageStage) {
            autoPageStage = pageStage;
            autoResetPageScroll();
          }
        } catch (e) {}
        if (issued) {
          try {
            autoRenderSaved();
          } catch (err) {
            autoShowError(err);
          }
          return;
        }
        if (login) return;
        if (langStage) {
          try {
            autoRenderLanguage();
          } catch (err) {
            autoShowError(err);
          }
          autoUpdateNav();
          return;
        }
        if (countryStage) {
          try {
            if (PAYLOAD.ready === true) autoApplyCountry();
            autoRenderCountries();
          } catch (err) {
            autoShowError(err);
          }
          autoUpdateNav();
          return;
        }
        // The portal answered the save with an error of its own instead of the
        // saved page: the veil is released at once, so the customer sees the
        // error and can correct the step (see the Next step button).
        if (autoBusy && portalHasError()) {
          autoBusy = false;
          state.navBusy = false;
          if (autoIssueBtn) {
            autoIssueBtn.disabled = false;
            if (autoIssueBtn.textSpan) {
              autoIssueBtn.textSpan.textContent = autoText("nextStep");
            }
          }
          autoHideNavVeil();
        }
        // A document that has not finished loading is drawing nothing yet: the
        // finished page injects this script again (did-finish-load) and rebuilds
        // the shell, so every card built here would be thrown away a moment
        // later. Building them was a good share of the work that ran while the
        // page was still loading (and it slowed the page down further). The
        // veil is already up; the ready pass draws the form.
        if (waiting && PAYLOAD.ready !== true) {
          autoUpdateNav();
          return;
        }
        try {
          if (PAYLOAD.ready === true) autoApplyCountry();
          // The alarm and the immobilizer are always "Да" on the kiosk; the
          // cards for them are not drawn (see autoSkipControl).
          if (PAYLOAD.ready === true) autoForceYes();
          // The key counts: 2 original keys, duplicates left empty (0 when the
          // portal requires them). Hidden cards too - see autoForceKeys.
          if (PAYLOAD.ready === true) autoForceKeys();
          // The period list never offers the 2-month cover, and the policy
          // starts at the next whole hour (the date rolling over with it when
          // that hour is on the next day) - see autoApplyStartMoment.
          if (PAYLOAD.ready === true) autoAvoidDroppedPeriod();
          if (PAYLOAD.ready === true) autoApplyStartMoment();
          // The visit's values are typed into the portal BEFORE the cards are
          // drawn: the first paint of a step already holds them, and a
          // same-document step swap (a changed control signature) is filled the
          // same way - no empty -> value flash. A fill that is already on its
          // retry cycle (state.fillTimer) is left to its retries, so a value
          // that can never be typed cannot start a fresh pass on every sync.
          // The page's controls are read once per refresh. The same scan used to
          // run three times over the portal page (the step signature, the card
          // order, the signature again), and every control it visits is asked
          // for its box and its label - a lot of layout work at the very moment
          // the form is filling and being scrolled. The signature is taken from
          // the same (ordered) list the cards are drawn from, so a step whose
          // cards merely moved (the start hour beside its date, the period at
          // the bottom) is no longer mistaken for a new step, which restarted a
          // fresh fill pass on every sync.
          var autoControlsNow = autoFieldsBox
            ? autoOrderControls(autoControls())
            : null;
          var stepChanged =
            Boolean(autoControlsNow) && autoFieldSignature(autoControlsNow) !== autoSignature;
          if (
            PAYLOAD.ready === true &&
            (PAYLOAD.fill || PAYLOAD.scan) &&
            !state.cleared &&
            !PAYLOAD.issued &&
            !state.fillTimer &&
            !portalHasError() &&
            (stepChanged || autoAnythingAwaiting())
          ) {
            autoRefreshing = true;
            try {
              runFill();
            } finally {
              autoRefreshing = false;
            }
          }
          // "Вид МПС по обем/тонаж/места" follows the engine capacity the scan
          // (or the customer) gave: the band that holds the number is selected
          // on its own (see autoApplyVehicleType). Then "Вид МПС" follows
          // "Мощност (kW)" (the 120 kW split - see autoApplyVehicleKind), and a
          // kind it picks re-reads the volume band's class.
          if (PAYLOAD.ready === true) autoApplyVehicleType();
          if (PAYLOAD.ready === true && autoApplyVehicleKind()) autoApplyVehicleType();
          var rebuilt = autoRenderFields(autoControlsNow);
          if (rebuilt) {
            // A new step (or a redrawn one): the old required message belongs
            // to the old cards, and the page starts at its top again (the
            // customer pressed the buttons at the bottom of the old step).
            state.requiredMarked = false;
            autoHideNotice();
            autoResetPageScroll();
          } else {
            // The portal's own inline validation ("Полето е задължително." next
            // to a field) sits under the wizard shell: when one of its
            // validators is showing, the field is named here instead.
            var flaggedNow = autoFlaggedControls();
            if (flaggedNow.length) {
              state.requiredMarked = true;
              autoMarkRequired(flaggedNow, { scroll: false });
            } else if (state.requiredMarked) {
              autoMarkRequired(null, { scroll: false });
            }
          }
          // A same-document postback (an UpdatePanel step) swaps the fields in
          // place: the veil comes off once the new cards carry their values.
          // A save that is on its way keeps its veil up until the portal's page
          // arrives (see the Next step button).
          if (!autoBusy && (rebuilt || !state.navBusy) && !autoAnythingAwaiting()) autoHideNavVeil();
        } catch (err) {
          autoShowError(err);
        }
        autoUpdateNav();
      };
      __autonomousRefresh = autoRefresh;
      autoBuildShell();
      autoRefresh();
      if (
        window.bulinsBridge &&
        typeof window.bulinsBridge.onDownloads === "function" &&
        !shadow.__autoDownloadsListener
      ) {
        shadow.__autoDownloadsListener = true;
        try {
          window.bulinsBridge.onDownloads(function (state) {
            downloadState.policy = Boolean(state && state.policy);
            downloadState.invoice = Boolean(state && state.invoice);
            if (__autonomousRefresh) __autonomousRefresh();
          });
        } catch (e) {}
      }
    }

    // Defaults run on every load (an email flow carries no fields to type, so
    // they cannot hang off the fill pass) and again shortly after, for pages
    // that draw their controls after the document is ready.
    var syncAll = function () {
      if (checkPageError()) return;
      if (PAYLOAD.scan && PAYLOAD.autonomous !== true) positionMarkers();
      if (PAYLOAD.ready) {
        // A page that draws its inputs late still gets the worker's values.
        applyRemembered();
        applyAutoLogin();
        applyDeclaration();
        applyGgoBonus();
        applyCountryDefault();
        applySeriesDefault();
        applyRememberMe();
        applyVehicleDefaults();
        applySuggestionPickers();
        if (PAYLOAD.autoLoginFailed) clearAutoLoginFields();
      }
      // The client page may be drawn a moment after the document is ready: the
      // non-Turk tick belongs to it, so try again with the same passes the
      // defaults use.
      ensureNonTurk();
      if (shadow.__insuranceNav && shadow.__insuranceNav.sync) {
        shadow.__insuranceNav.sync();
      }
      if (typeof __autonomousRefresh === "function") __autonomousRefresh();
    };
    shadow.__insuranceSync = syncAll;
    syncAll();
    setTimeout(syncAll, 500);
    setTimeout(syncAll, 1500);

    // The portal may draw the arrows / country select late; re-check when its
    // DOM changes, but only once per burst.
    try {
      if (!shadow.__insuranceObserver && typeof MutationObserver === "function") {
        var pending = null;
        var observer = new MutationObserver(function () {
          if (pending) return;
          pending = setTimeout(function () {
            pending = null;
            if (shadow.__insuranceSync) shadow.__insuranceSync();
            if (PAYLOAD.scan && !state.cleared && shadow.__insuranceRunFill) shadow.__insuranceRunFill();
          }, 400);
        });
        observer.observe(document.body || document.documentElement, {
          childList: true,
          subtree: true,
        });
        shadow.__insuranceObserver = observer;
      }
    } catch (e) {}

    // A page that is left (the portal's own arrow, history, the back button)
    // reports the last keystroke before it goes. A page restored from the
    // browser's cache has no fresh injection, so its values are put back here.
    if (window.addEventListener) {
      window.addEventListener("pagehide", function () {
        flushRemembered();
        flushSuggestions();
      });
      window.addEventListener("beforeunload", function () {
        flushRemembered();
        flushSuggestions();
      });
      window.addEventListener("pageshow", function (event) {
        state.navBusy = false;
        if (!event || event.persisted !== true) return;
        if (checkPageError()) return;
        applyRemembered();
        applyAutoLogin();
        if (PAYLOAD.fill) runFill();
        applyVehicleDefaults();
        applySuggestionPickers();
      });
    }

  } catch (e) {}
})()
`;
