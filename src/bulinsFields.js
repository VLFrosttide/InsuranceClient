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
  ["RegistrationDate", ["tescil tarihi", "ilk tescil", "registration date", "first registration", "дата на регистрация"]],
  // The registration certificate's number. "Свидетелство" is unique: the plate
  // ("регистрационен номер") and the first-registration date ("дата на
  // регистрация") never carry it.
  ["RegistrationNumber", ["номер на свидетелство", "свидетелство за регистрация", "registration certificate"]],
  // The policy's purpose ("Лични нужди"), the first page's own select.
  ["Purpose", ["предназначение", "purpose"]],
  ["VehicleClass", ["araç sınıfı", "arac sinifi", "sınıf", "sinif", "vehicle class"]],
  ["Fuel", ["yakit", "yakıt", "fuel", "гориво"]],
  ["EngineCapacity", ["motor hacmi", "hacim", "engine capacity", "cm3", "обем на двигателя"]],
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
  ["BlancNumber", ["blanc", "formul", "бланка"]],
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
    // folded; one started from a scan opens it shown (see `scan` below).
    mode: typeof source.mode === "string" ? source.mode : "",
    // True when this insurance started from a scan in Desktop\Scans (the
    // dashboard sends `source: "scan"` and the scan file, and the form sends
    // the scan file back when it reopens the portal). A scanned walk-in opens
    // its info panel, the button one keeps it folded.
    scan:
      Boolean(source.scanFile) ||
      source.source === "scan",
    fields: source.fields && typeof source.fields === "object" ? source.fields : {},
    // Keys whose value does not look like what the field expects: outlined in
    // orange, still typed in (the worker checks it).
    suspicious: Array.isArray(source.suspicious) ? source.suspicious : [],
    // Rows shown in the panel: [{ label, value, key }].
    hint: Array.isArray(source.hint) ? source.hint : [],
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
// walk-in only - the top-right info toggle/panel (folded unless the insurance
// came from a scan). An email or a broker request draws no panel: its rows,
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

    var labelOf = function (el) {
      var parts = [];
      try {
        if (el.id) {
          var lab = document.querySelector('label[for="' + el.id + '"]');
          if (lab) parts.push(lab.innerText || lab.textContent);
        }
        var wrap = el.closest ? el.closest("label") : null;
        if (wrap) parts.push(wrap.innerText || wrap.textContent);
        var cell = el.closest ? el.closest("td, th, div, li, p") : null;
        if (cell) parts.push(cell.innerText || cell.textContent);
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
        // exact value/text exists is a partial match used.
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
    var rememberTarget = function (el) {
      var text = labelOf(el);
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
      if (matched.PolicyNumber && matched.BlancNumber) return "";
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
      if (!list.length) return 0;
      var nodes = document.querySelectorAll("input, select, textarea");
      var applied = 0;
      for (var r = 0; r < list.length; r += 1) {
        var entry = list[r];
        if (!entry) continue;
        for (var i = 0; i < nodes.length; i += 1) {
          var el = nodes[i];
          if (!rememberable(el)) continue;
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
          } else if (fieldIsEmpty(el)) {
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
    var rememberQueue = {};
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
        }
      }
      rememberQueue = {};
      if (!list.length) return;
      if (
        window.bulinsBridge &&
        typeof window.bulinsBridge.remember === "function"
      ) {
        try {
          window.bulinsBridge.remember(list);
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
    if (document.addEventListener) {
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
      try {
        el.setAttribute("data-insurance-worker-edited", "1");
      } catch (e) {}
      var entry = rememberedEntry(el);
      if (
        entry &&
        window.bulinsBridge &&
        typeof window.bulinsBridge.remember === "function"
      ) {
        try {
          entry.changed = true;
          window.bulinsBridge.remember([entry]);
        } catch (e) {}
      }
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
      next: ["next", "continue", "devam", "ileri", "sonraki", "напред", "продължи", "следващ"],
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
      ["value", "alt", "title", "name", "id", "aria-label", "src"].forEach(function (attr) {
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
    // never fought on the next sync.
    var GGO_BONUS_WORDS = ["гго бонус", "гго", "ggo bonus", "ggo"];

    var applyGgoBonus = function () {
      var nodes = document.querySelectorAll("input");
      for (var i = 0; i < nodes.length; i++) {
        var el = nodes[i];
        if (String(el.type || "").toLowerCase() !== "checkbox") continue;
        if (el.disabled) continue;
        if (el.getAttribute("data-insurance-ggo") === "1") continue;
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
        if (!hit || !fieldIsEmpty(el)) continue;
        if (setCountryDefault(el)) {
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
      if (!fieldIsEmpty(el)) return;
      if (!setValue(el, series, "BlancSeries")) return;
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
      (PAYLOAD.remembered || []).forEach(function (entry) {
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
      if (
        el.getAttribute &&
        el.getAttribute("data-insurance-worker-cleared") === "1"
      ) {
        return;
      }
      var remembered = latestRememberedForTarget(target);
      if (remembered && remembered.cleared === true) return;
      // The form's own value is still to be typed (runFill retries on pages
      // that draw their controls late): do not steal the field from it.
      if (PAYLOAD.fields && PAYLOAD.fields[target] && !state.filled[target]) {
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
            if (setValue(el, desired, target)) return;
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
        if (setValue(el, wanted, target)) return;
      }
    };

    var applyVehicleDefaults = function () {
      if (portalHasError()) return;

      // Купе: the portal opens on "- няма -". A value from the worker, a scan
      // or a request always wins; otherwise the office's usual "Седан" is
      // chosen. A remembered worker choice is applied here because
      // applyRemembered() does not call a neutral select "empty".
      var coupe = findByNameOrTarget("vehicle.coupe.id", "Coupe");
      if (coupe && coupe.tagName === "SELECT") {
        var rememberedCoupe = latestRememberedForTarget("Coupe");
        if (rememberedCoupe && rememberedCoupe.cleared === true) {
          // The worker cleared it deliberately: leave the neutral choice.
        } else {
          var desired = rememberedCoupe
            ? String(rememberedCoupe.selectedText || rememberedCoupe.value || "")
            : "";
          if (desired) {
            if (neutralChoice(coupe) && !choiceIs(coupe, desired)) {
              setValue(coupe, desired, "Coupe");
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
        if (!fieldIsEmpty(seats)) return;
        if (PAYLOAD.fields && PAYLOAD.fields.Seats && !state.filled.Seats) {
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
        if (wantedSeat) setValue(seats, wantedSeat, "Seats");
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
      if (!PAYLOAD.fields) return;
      if (portalHasError()) return;
      if (!isRetry) {
        // A fresh fill (the load pass, or "Fill again") starts a new sequence.
        state.fillPasses = 0;
        if (state.fillTimer) {
          clearTimeout(state.fillTimer);
          state.fillTimer = null;
        }
      }
      var elements = [];
      var nodes = document.querySelectorAll("input, textarea, select");
      for (var i = 0; i < nodes.length; i++) {
        var el = nodes[i];
        if (!fillable(el) || !visible(el)) continue;
        // The worker cleared this field in the portal: it stays empty, the
        // form's older value must not come back.
        if (
          el.getAttribute &&
          el.getAttribute("data-insurance-worker-cleared") === "1"
        ) {
          continue;
        }
        if (el.getAttribute("data-insurance-filled") === "1") continue;
        elements.push({ el: el, text: labelOf(el), used: false });
      }
      pairs.forEach(function (pair) {
        var value = PAYLOAD.fields[pair.key];
        if (value == null || value === "") return;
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
        if (pair.key !== "Vin" && looksLikeVin(value)) {
          var vinText = String(PAYLOAD.labels.errorVin).replace(
            "{value}",
            String(value).slice(0, 40)
          );
          reportBulinsError("number", vinText);
          return;
        }
        for (var j = 0; j < elements.length; j++) {
          var item = elements[j];
          if (item.used) continue;
          if (!textHasKeyword(item.text, pair.keyword)) continue;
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
          if (
            !fieldIsEmpty(item.el) &&
            pair.key !== "Alarm" &&
            pair.key !== "Coupe"
          ) {
            continue;
          }
          // Where a select sat before we change it (its "choose..." option),
          // so "Clear filled" can put it back there.
          var previousIndex = Number(item.el.selectedIndex);
          if (!setValue(item.el, String(value), pair.key)) continue;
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
          break;
        }
      });
      refreshRows();

      // The portal loads the model list AFTER the make is chosen, and only then
      // reveals the "other model" input. A single pass would therefore leave
      // Модел empty. Re-run a few times (never for ever) so those fields are
      // filled as soon as the page has drawn them.
      state.fillPasses = (state.fillPasses || 0) + 1;
      var outstanding = pairs.some(function (pair) {
        var value = PAYLOAD.fields[pair.key];
        return value != null && value !== "" && !state.filled[pair.key];
      });
      if (outstanding && state.fillPasses < 6) {
        state.fillTimer = setTimeout(function () {
          state.fillTimer = null;
          runFill(true);
        }, 700);
      }
    };

    // Put back what was there before we typed. A field the worker has changed
    // since is left exactly as they left it.
    var clearFilled = function () {
      state.touched.forEach(function (entry) {
        try {
          if (String(entry.el.value || "") !== entry.value) return;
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

    // The info panel belongs to a walk-in only. An email or a broker request
    // shows the same rows, the non-Turk tick and the two buttons in its own
    // window beside the app, so nothing is attached to the portal page for it.
    if (
      (PAYLOAD.mode === "walkin" || PAYLOAD.mode === "") &&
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

      // A scan walk-in opens with the panel on show (the worker has just
      // scanned the document and checks the values); a walk-in started with
      // the button keeps it folded until the worker asks for it.
      var panelShown = PAYLOAD.scan === true;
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

    if (!shadow.getElementById("nav")) {
      // Fixed page arrows: the portal's own ones live under its form, so the
      // worker would have to scroll to the bottom to move on. These copies sit
      // at the bottom-right and click the portal's controls themselves.
      var nav = document.createElement("div");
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

      var prevBtn = makeNavButton("prevPage", "←", PAYLOAD.labels.prev, "prev");
      var nextBtn = makeNavButton("nextPage", "→", PAYLOAD.labels.next, "next");
      nav.appendChild(prevBtn);
      nav.appendChild(nextBtn);
      shadow.appendChild(nav);

      var syncNav = function () {
        // A page that is still building (dom-ready) or one showing the portal's
        // error must not offer a click that could send a partial postback.
        var allowed = PAYLOAD.ready === true && !portalHasError() && !state.navBusy;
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
      if (PAYLOAD.fill) {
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

    // Defaults run on every load (an email flow carries no fields to type, so
    // they cannot hang off the fill pass) and again shortly after, for pages
    // that draw their controls after the document is ready.
    var syncAll = function () {
      if (checkPageError()) return;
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
