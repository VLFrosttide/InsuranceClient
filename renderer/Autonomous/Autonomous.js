"use strict";

// The autonomous kiosk page (renderer/Autonomous/Autonomous.html).
//
// Runs the walk-in insurance for a customer with no worker involved:
//
//   start       the landing page: language (Türkçe / English) and country
//               (Turkey first and selected by default); Continue switches to
//               the scan screen
//   idle        "place your document on the scanner"
//   processing  a scan arrived and the OCR is running (ScanProcessing /
//               ScanCaptured from main); a loading animation is shown
//   visit       the Bulins portal is opened over this page in touch mode (the
//               autonomous wizard in src/bulinsFields.js), filled from the scan
//   done/error  the visit ended; back to the landing page after a few seconds
//
// The visit starts exactly like the dashboard's scanned walk-in
// (WorkPage.startScannedWalkIn), only with autonomous: true - main draws the
// portal view on THIS window. On the portal's saved page main completes the
// visit by itself once both PDFs are here; the close then hands the policy to
// the auto-save form in the app's own window (localStorage + IPC) and the
// kiosk shows its Done screen. See docs/autonomous-mode.md.

const Kiosk = document.getElementById("Kiosk");
const ScreenIds = {
  login: "LoginScreen",
  start: "StartScreen",
  idle: "IdleScreen",
  processing: "ProcessingScreen",
  done: "DoneScreen",
  error: "ErrorScreen",
};
const IdleTitle = document.getElementById("IdleTitle");
const IdleHint = document.getElementById("IdleHint");
const ProcessingTitle = document.getElementById("ProcessingTitle");
const ProcessingHint = document.getElementById("ProcessingHint");
const DoneTitle = document.getElementById("DoneTitle");
const DoneHint = document.getElementById("DoneHint");
const ErrorTitle = document.getElementById("ErrorTitle");
const ErrorHint = document.getElementById("ErrorHint");
const LoginHint = document.getElementById("LoginHint");
const LoginUsername = document.getElementById("LoginUsername");
const LoginPassword = document.getElementById("LoginPassword");
const LoginError = document.getElementById("LoginError");
const LoginSubmit = document.getElementById("LoginSubmit");
const LoginKeyboard = document.getElementById("LoginKeyboard");
const StartTitle = document.getElementById("StartTitle");
const StartHint = document.getElementById("StartHint");
const StartLangLabel = document.getElementById("StartLangLabel");
const StartLangTr = document.getElementById("StartLangTr");
const StartLangEn = document.getElementById("StartLangEn");
const StartCountryTitle = document.getElementById("StartCountryTitle");
const StartCountryHint = document.getElementById("StartCountryHint");
const StartCountrySearch = document.getElementById("StartCountrySearch");
const StartCountryClear = document.getElementById("StartCountryClear");
const StartCountryList = document.getElementById("StartCountryList");
const StartContinue = document.getElementById("StartContinue");
const StartBrand = document.getElementById("StartBrand");

// The landing page's words and the scan screens follow the language the
// customer picks on the landing page (Türkçe or English - the same two the
// portal wizard speaks). The landing page's own title is in the selected
// language, with a big "Türkçe" / "English" choice right below it.
const START_TEXT = {
  tr: {
    title: "Dil ve Ülke Seçimi",
    hint: "Dilinizi ve ülkenizi seçin, ardından belgenizi tarayın.",
    langLabel: "Dil",
    countryTitle: "Ülke",
    countryHint: "Türkiye varsayılan olarak seçilidir",
    countrySearch: "Ülke ara...",
    clear: "Temizle",
    noCountry: "Ülke bulunamadı",
    start: "Devam",
    brand: "Sınır Sigortası · Self Servis",
  },
  en: {
    title: "Language & country",
    hint: "Choose your language and country, then scan your document.",
    langLabel: "Language",
    countryTitle: "Country",
    countryHint: "Turkey is selected by default",
    countrySearch: "Search country...",
    clear: "Clear",
    noCountry: "No country found",
    start: "Continue",
    brand: "Border insurance · Self-service",
  },
};

const SCREEN_TEXT = {
  tr: {
    idleTitle: "Belgeyi tarayıcıya yerleştirin",
    idleHint: "Araç tescil belgesini tarayıcıya koyun.",
    processingTitle: "Belge okunuyor…",
    processingHint: "Lütfen birkaç saniye bekleyin.",
    doneTitle: "Tamamlandı!",
    doneHint: "Poliçeniz yazdırılıyor. Lütfen belgelerinizi alın.",
    errorTitle: "Lütfen bir görevliye başvurun",
    errorHint: "Belge otomatik olarak işlenemedi.",
    unreadableTitle: "Belge okunamadı",
    unreadableHint: "Lütfen bir görevliye başvurun.",
  },
  en: {
    idleTitle: "Place your document on the scanner",
    idleHint: "Put your vehicle registration certificate on the scanner.",
    processingTitle: "Reading your document…",
    processingHint: "Please wait a few seconds.",
    doneTitle: "Done!",
    doneHint: "Your policy is being printed. Please take your documents.",
    errorTitle: "Please ask an employee at the desk",
    errorHint: "The document could not be processed automatically.",
    unreadableTitle: "The document could not be read",
    unreadableHint: "Please ask an employee at the desk.",
  },
};

// The kiosk's own Bulins login screen (first launch, or after the login was
// deleted in Settings / refused by the portal). Set up once by the admin, so
// it stays bilingual.
const LOGIN_TEXT = {
  loginTitle: "Вход в Bulins / Bulins sign-in",
  loginHint:
    "Въведете потребителското име и паролата за портала Bulins. / Enter the username and password for the Bulins portal.",
  loginHintRejected:
    "Bulins отхвърли запазения вход. Въведете данните отново. / Bulins refused the saved login. Please enter it again.",
  loginMissing:
    "Въведете потребителско име и парола. / Enter both the username and the password.",
  loginSaveFailed:
    "Входът не можа да бъде запазен. Опитайте отново. / The login could not be saved. Please try again.",
  loginSaving: "Записване… / Saving…",
  loginSubmit: "Вход / Sign in",
};

// The landing page: the language and the country are picked BEFORE the scan
// screen. The confirmed choice (`startChoice`) travels with the visit
// (BulinsOpen -> autoLang / autoCountry) so the portal wizard opens straight
// on the customer's form; while the landing page is up no scan is started.
const landingState = { lang: "tr", country: "TR" };
let startChoice = null;
// The complete ISO country list, the same one the portal wizard offers: Turkey
// first and selected by default, every other country alphabetical in the
// chosen language, every name localized (never Bulgarian), every row flagged.
const START_COUNTRY_CODES = (
  "AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS XK YE YT ZA ZM ZW"
).split(" ");
const START_COUNTRY_FIX = {
  TR: { tr: "Türkiye", en: "Turkey" },
  GB: { tr: "Birleşik Krallık", en: "United Kingdom" },
  US: { tr: "Amerika Birleşik Devletleri", en: "United States" },
};
const START_COUNTRY_ALIASES = {
  TR: ["turkiye", "turkey", "турция", "turkiye cumhuriyeti"],
  US: ["usa", "us", "united states", "amerika", "abd", "сащ", "сша"],
  GB: ["uk", "united kingdom", "great britain", "england", "britain", "великобритания", "англия"],
  NL: ["holland", "holanda", "hollanda", "холандия", "нидерландия"],
  AE: ["uae", "united arab emirates", "bae", "oae", "оае"],
  CZ: ["czech republic", "czechia", "чехия", "чешка"],
  MK: ["macedonia", "north macedonia", "makedonya", "kuzey makedonya", "македония"],
  XK: ["kosovo", "kosova", "косово"],
  RU: ["russia", "russian federation", "rusya", "русия", "руска федерация"],
  KR: ["south korea", "korea", "güney kore", "южна корея"],
  KP: ["north korea", "kuzey kore", "северна корея"],
  ZA: ["south africa", "юар", "южна африка"],
  CD: ["dr congo", "drc", "др конго", "democratic republic of the congo"],
  CG: ["congo", "конго", "republic of the congo"],
  CI: ["ivory coast", "cote d ivoire", "кот д ивоар"],
  SZ: ["swaziland", "eswatini", "свазиленд", "есватини"],
  TL: ["east timor", "timor leste", "тимор лесте"],
  VA: ["vatican", "holy see", "ватикан", "свети престол"],
  SY: ["syria", "сирия", "suriye"],
  IR: ["iran", "иран"],
  EG: ["egypt", "мисър", "egipt"],
  MM: ["myanmar", "burma", "мианмар", "бирма"],
  LA: ["laos", "лаос"],
  VN: ["vietnam", "виетнам"],
  MD: ["moldova", "молдова"],
  BO: ["bolivia", "боливия"],
  VE: ["venezuela", "венецуела"],
  TZ: ["tanzania", "танзания"],
  CY: ["cyprus", "кипър", "kibris"],
  SA: ["saudi arabia", "саудитска арабия"],
  PS: ["palestine", "палестина"],
  TW: ["taiwan", "тайван"],
};
const startDisplayNames = {};
let startCountryOrder = [];
let startCountrySort = "";



function startFold(value) {
  let text = String(value == null ? "" : value).toLowerCase().trim();
  try {
    text = text.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  } catch (err) {}
  return text
    .replace(/\u0307/g, "")
    .replace(/\u0131/g, "i")
    .replace(/[^a-z0-9\u0400-\u04ff]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function startCountryName(code, lang) {
  const key = lang === "tr" ? "tr" : "en";
  const fixed = START_COUNTRY_FIX[code];
  if (fixed && fixed[key]) return fixed[key];
  try {
    if (typeof Intl !== "undefined" && Intl.DisplayNames) {
      if (!startDisplayNames[key]) {
        startDisplayNames[key] = new Intl.DisplayNames([key], { type: "region" });
      }
      const name = startDisplayNames[key].of(code);
      if (name && name !== code) return String(name);
    }
  } catch (err) {}
  if (key !== "en") return startCountryName(code, "en");
  return code;
}

function startCountryItems() {
  const lang = landingState.lang === "en" ? "en" : "tr";
  if (startCountrySort !== lang) {
    startCountryOrder = START_COUNTRY_CODES.slice().sort((a, b) => {
      if (a === "TR" && b !== "TR") return -1;
      if (b === "TR" && a !== "TR") return 1;
      const an = startFold(startCountryName(a, lang));
      const bn = startFold(startCountryName(b, lang));
      if (an < bn) return -1;
      if (an > bn) return 1;
      return 0;
    });
    startCountrySort = lang;
  }
  return startCountryOrder;
}

function renderStartCountries() {
  if (!StartCountryList) return;
  const lang = landingState.lang === "en" ? "en" : "tr";
  const query = startFold(StartCountrySearch ? StartCountrySearch.value : "");
  const list = StartCountryList;
  const scrollTop = list.scrollTop || 0;
  list.textContent = "";
  let shown = 0;
  for (const code of startCountryItems()) {
    const name = startCountryName(code, lang);
    if (query) {
      const en = startCountryName(code, "en");
      const tr = startCountryName(code, "tr");
      const aliases = (START_COUNTRY_ALIASES[code] || []).join(" ");
      const hay = startFold([name, en, tr, code, aliases].join(" "));
      if (hay.indexOf(query) === -1) continue;
    }
    const row = document.createElement("button");
    row.type = "button";
    row.className =
      "kiosk-country-item" + (landingState.country === code ? " selected" : "");
    const flag = document.createElement("img");
    flag.className = "kiosk-country-flag";
    flag.alt = code;
    flag.setAttribute(
      "src",
      "https://flagcdn.com/w80/" + code.toLowerCase() + ".png"
    );
    row.appendChild(flag);
    const label = document.createElement("span");
    label.className = "kiosk-country-name";
    label.textContent = name;
    row.appendChild(label);
    row.addEventListener("click", () => {
      landingState.country = code;
      renderStartCountries();
    });
    list.appendChild(row);
    shown += 1;
  }
  if (!shown) {
    const empty = document.createElement("div");
    empty.className = "kiosk-country-empty";
    empty.textContent = (START_TEXT[lang] || START_TEXT.tr).noCountry;
    list.appendChild(empty);
  }
  list.scrollTop = scrollTop;
}

function renderStartScreen() {
  const lang = landingState.lang === "en" ? "en" : "tr";
  const text = START_TEXT[lang] || START_TEXT.tr;
  if (StartTitle) StartTitle.textContent = text.title;
  if (StartHint) StartHint.textContent = text.hint;
  if (StartLangLabel) StartLangLabel.textContent = text.langLabel;
  if (StartLangTr) StartLangTr.classList.toggle("selected", lang === "tr");
  if (StartLangEn) StartLangEn.classList.toggle("selected", lang === "en");
  if (StartCountryTitle) StartCountryTitle.textContent = text.countryTitle;
  if (StartCountryHint) StartCountryHint.textContent = text.countryHint;
  if (StartCountrySearch) {
    StartCountrySearch.setAttribute("placeholder", text.countrySearch);
  }
  if (StartCountryClear) {
    StartCountryClear.setAttribute("aria-label", text.clear);
    StartCountryClear.setAttribute("title", text.clear);
  }
  if (StartContinue) StartContinue.textContent = text.start;
  if (StartBrand) StartBrand.textContent = text.brand;
  renderStartCountries();
}

function chooseLandingLang(lang) {
  landingState.lang = lang === "en" ? "en" : "tr";
  renderStartScreen();
}

// Continue on the landing page: from here on the scan screen is up and a
// waiting scan may start, carrying the chosen language and country with it.
function confirmLanding() {
  startChoice = {
    lang: landingState.lang === "en" ? "en" : "tr",
    country: landingState.country || "TR",
  };
  klog(`landing: lang=${startChoice.lang} country=${startChoice.country}`);
  setState("idle");
  void checkPendingScans();
}

function kioskLang() {
  if (startChoice && startChoice.lang === "en") return "en";
  return landingState.lang === "en" ? "en" : "tr";
}

function kioskText(key) {
  const table = SCREEN_TEXT[kioskLang()] || SCREEN_TEXT.en;
  return table[key] || SCREEN_TEXT.en[key] || "";
}

// How long the Done / Error screens stay before the kiosk returns to the
// landing page.
const RESET_TIMEOUTS = { done: 9000, error: 14000 };
let resetTimer = null;
// The portal visit that is open right now: { scan, visitId } or null.
let visit = null;
// One scan at a time while the visit is starting / a scan is being claimed.
let busy = false;
// The auto-save hand-off runs once per completed visit.
let handoffDone = false;
// When the processing screen went up (a spinner with no scan behind it must
// not stay up for ever).
let processingSince = 0;
// Scans whose visit just failed: a short cooldown, so a broken portal or a
// refused login is not retried in a tight loop. The scan stays queued.
const SCAN_RETRY_COOLDOWN_MS = 90 * 1000;
const scanCooldowns = new Map();

// One line in the app's network log for each kiosk step, so a stuck screen can
// be traced afterwards (userData/logs/network.log).
function klog(message) {
  try {
    if (window.bridge && typeof window.bridge.LogEvent === "function") {
      window.bridge.LogEvent("autonomous", String(message));
    }
  } catch (err) {}
}

function scanCooldownActive(id) {
  if (!id) return false;
  const key = String(id);
  const at = scanCooldowns.get(key);
  if (!at) return false;
  if (Date.now() - at >= SCAN_RETRY_COOLDOWN_MS) {
    scanCooldowns.delete(key);
    return false;
  }
  return true;
}
// The kiosk's own Bulins login as main reports it: saved? which username? did
// the portal refuse it? Nothing starts (and no scan is taken) until it is set.
let credentialsState = { saved: false, username: "", rejected: false };
// The login screen's bottom-half on-screen keyboard.
let loginKbTarget = null;
let loginKbLayout = "abc";
let loginKbShift = false;
const LOGIN_KB_ROWS = {
  abc: [
    ["q", "w", "e", "r", "t", "y", "u", "i", "o", "p"],
    ["a", "s", "d", "f", "g", "h", "j", "k", "l"],
    ["z", "x", "c", "v", "b", "n", "m"],
  ],
  num: [
    ["1", "2", "3", "4", "5", "6", "7", "8", "9", "0"],
    ["-", "_", ".", "@", "!", "#", "$", "%"],
  ],
};

function setState(state, title, hint) {
  const target = ScreenIds[state] ? state : "start";
  if (target === "processing" && Kiosk.dataset.state !== "processing") {
    processingSince = Date.now();
  }
  Kiosk.dataset.state = target;
  for (const [name, id] of Object.entries(ScreenIds)) {
    const node = document.getElementById(id);
    if (!node) continue;
    node.classList.toggle("hidden", name !== target);
  }
  if (target === "start") {
    renderStartScreen();
  } else if (target === "idle") {
    IdleTitle.textContent = kioskText("idleTitle");
    IdleHint.textContent = kioskText("idleHint");
  } else if (target === "processing") {
    ProcessingTitle.textContent = title || kioskText("processingTitle");
    ProcessingHint.textContent = hint || kioskText("processingHint");
  } else if (target === "done") {
    DoneTitle.textContent = title || kioskText("doneTitle");
    DoneHint.textContent = hint || kioskText("doneHint");
  } else if (target === "error") {
    ErrorTitle.textContent = title || kioskText("errorTitle");
    ErrorHint.textContent = hint || kioskText("errorHint");
  } else if (target === "login") {
    updateLoginTexts();
  }
  if (resetTimer) {
    clearTimeout(resetTimer);
    resetTimer = null;
  }
  const wait = RESET_TIMEOUTS[target];
  if (wait) {
    resetTimer = setTimeout(() => {
      resetTimer = null;
      if (visit) return;
      // A finished customer: back to the landing page, so the next customer
      // picks their own language and country before the scan screen.
      startChoice = null;
      setState("start");
    }, wait);
  }
}

function newVisitId() {
  return `walkin:${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

// ---------------------------------------------------------------------------
// The kiosk's own Bulins login
// ---------------------------------------------------------------------------
// Shown the first time the kiosk runs without a saved login (and again after
// the admin deletes it in Settings, or when Bulins refuses the saved pair).
// Main keeps the pair encrypted with Windows DPAPI and it never expires; the
// portal signs in with it on every kiosk visit.
function credentialsReady() {
  return credentialsState.saved === true && credentialsState.rejected !== true;
}

function updateLoginTexts() {
  if (LoginHint) {
    LoginHint.textContent = credentialsState.rejected
      ? LOGIN_TEXT.loginHintRejected
      : LOGIN_TEXT.loginHint;
  }
  if (LoginUsername && !LoginUsername.value && credentialsState.username) {
    LoginUsername.value = credentialsState.username;
  }
}

function applyCredentialsState(status) {
  if (!status || typeof status !== "object") return;
  credentialsState = {
    saved: status.saved === true,
    username: String(status.username || ""),
    rejected: status.rejected === true,
  };
  if (!credentialsReady()) {
    // The login screen is up: nothing (and no scan) starts until it is done.
    startChoice = null;
    if (Kiosk.dataset.state !== "login") setState("login");
    else updateLoginTexts();
    return;
  }
  if (Kiosk.dataset.state === "login") {
    startChoice = null;
    setState("start");
  }
}

function loginKbEdit(text, backspace) {
  const input = loginKbTarget;
  if (!input) return;
  const value = String(input.value == null ? "" : input.value);
  let start =
    typeof input.selectionStart === "number" ? input.selectionStart : value.length;
  let end =
    typeof input.selectionEnd === "number" ? input.selectionEnd : value.length;
  if (start < 0) start = value.length;
  if (end < start) end = start;
  let next;
  let caret;
  if (backspace) {
    if (end > start) {
      next = value.slice(0, start) + value.slice(end);
      caret = start;
    } else if (start > 0) {
      next = value.slice(0, start - 1) + value.slice(end);
      caret = start - 1;
    } else {
      return;
    }
  } else {
    next = value.slice(0, start) + text + value.slice(end);
    caret = start + text.length;
  }
  input.value = next;
  try {
    if (typeof input.setSelectionRange === "function") {
      input.setSelectionRange(caret, caret);
    }
  } catch (err) {}
}
function loginKbPress(entry) {
  if (!entry) return;
  if (entry.layout) {
    loginKbLayout = loginKbLayout === "abc" ? "num" : "abc";
    loginKbShift = false;
    renderLoginKeyboard();
    return;
  }
  if (entry.shift) {
    loginKbShift = !loginKbShift;
    renderLoginKeyboard();
    return;
  }
  if (entry.done) {
    closeLoginKeyboard();
    return;
  }
  if (entry.backspace) {
    loginKbEdit("", true);
    return;
  }
  if (entry.ch) loginKbEdit(String(entry.ch), false);
}

function renderLoginKeyboard() {
  if (!LoginKeyboard) return;
  LoginKeyboard.textContent = "";
  const rows = LOGIN_KB_ROWS[loginKbLayout] || LOGIN_KB_ROWS.abc;
  const addRow = () => {
    const row = document.createElement("div");
    row.className = "kiosk-login-row";
    return row;
  };
  const addKey = (row, label, action, extraClass) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "kiosk-login-key" + (extraClass ? " " + extraClass : "");
    btn.textContent = label;
    const hold = (event) => {
      if (event && event.preventDefault) event.preventDefault();
    };
    btn.addEventListener("mousedown", hold);
    btn.addEventListener("touchstart", hold);
    btn.addEventListener("click", () => loginKbPress(action));
    row.appendChild(btn);
    return btn;
  };
  rows.forEach((keys, index) => {
    const row = addRow();
    if (loginKbLayout === "abc" && index === rows.length - 1) {
      addKey(row, "⇧", { shift: true }, loginKbShift ? "wide accent" : "wide");
    }
    keys.forEach((ch) => {
      const out = loginKbShift && loginKbLayout === "abc" ? ch.toUpperCase() : ch;
      addKey(row, out, { ch: out });
    });
    LoginKeyboard.appendChild(row);
  });
  const controls = addRow();
  addKey(controls, loginKbLayout === "abc" ? "123" : "abc", { layout: true }, "wide");
  addKey(controls, "@", { ch: "@" }, "wide");
  addKey(controls, ".", { ch: "." }, "wide");
  addKey(controls, "⌫", { backspace: true }, "wide");
  addKey(controls, "Готово / Done", { done: true }, "wide accent");
  LoginKeyboard.appendChild(controls);
}

function openLoginKeyboard(input) {
  loginKbTarget = input;
  loginKbLayout = "abc";
  loginKbShift = false;
  if (LoginKeyboard) LoginKeyboard.classList.remove("hidden");
  renderLoginKeyboard();
}

function closeLoginKeyboard() {
  loginKbTarget = null;
  if (LoginKeyboard) LoginKeyboard.classList.add("hidden");
}

async function submitLogin() {
  const username = String(LoginUsername.value || "").trim();
  const password = String(LoginPassword.value || "");
  if (!username || !password) {
    LoginError.textContent = LOGIN_TEXT.loginMissing;
    return;
  }
  LoginError.textContent = "";
  LoginSubmit.disabled = true;
  LoginSubmit.textContent = LOGIN_TEXT.loginSaving;
  try {
    const bridge = window.bridge || {};
    let result = null;
    if (typeof bridge.AutonomousCredentialsSave === "function") {
      result = await bridge.AutonomousCredentialsSave(username, password);
    } else {
      result = { ok: false };
    }
    if (result && result.ok) {
      credentialsState = {
        saved: true,
        username: result.username || username,
        rejected: false,
      };
      LoginPassword.value = "";
      closeLoginKeyboard();
      // The landing page next: the customer picks the language and country
      // before the scan screen.
      startChoice = null;
      setState("start");
    } else {
      LoginError.textContent = LOGIN_TEXT.loginSaveFailed;
    }
  } catch (err) {
    LoginError.textContent = LOGIN_TEXT.loginSaveFailed;
  } finally {
    LoginSubmit.disabled = false;
    LoginSubmit.textContent = LOGIN_TEXT.loginSubmit;
  }
}
// A different insurance: nothing from an earlier scan or walk-in may leak into
// this visit (the same keys the dashboard clears before a scanned walk-in).
function clearWalkInHandoff() {
  try {
    for (const key of [
      "bulinsPrefill",
      "pendingScanFile",
      "autoSaveInsurance",
      "pendingEmail",
      "pendingRequest",
      "addInsuranceDraft:walkin",
    ]) {
      localStorage.removeItem(key);
    }
  } catch (err) {
    console.error("[Autonomous] Failed to clear the hand-off:", err);
  }
}

// The branch's walk-in tariff for the portal's saved-page banner (same endpoint
// the dashboard's loadWalkInPricing uses; the cached pricing is the fallback).
async function loadWalkInPricing() {
  const branch = localStorage.getItem("branch") || "";
  try {
    const data = await api(
      `/tariffs/policy-pricing?branch=${encodeURIComponent(branch)}`
    );
    return {
      pricing: (data && data.pricing) || {},
      tryPricing: (data && data.tryPricing) || {},
    };
  } catch (err) {
    return {
      pricing:
        (typeof getPricingCache === "function" && getPricingCache()) || {},
      tryPricing: {},
    };
  }
}

// The injected portal panel's words (the same table the dashboard hands over).
function kioskBulinsLabels() {
  const base = typeof scanControlLabels === "function" ? scanControlLabels() : {};
  return {
    ...base,
    title: t("bulinsScan.title"),
    requestTitle: t("bulinsScan.requestTitle"),
    infoTitle: t("bulinsScan.infoTitle"),
    valuesTitle: t("bulinsScan.valuesTitle"),
    fillAgain: t("bulinsScan.fillAgain"),
    clear: t("bulinsScan.clear"),
    hide: t("bulinsScan.hide"),
    show: t("bulinsScan.show"),
    prev: t("bulinsScan.prev"),
    next: t("bulinsScan.next"),
    saved: t("bulinsScan.saved"),
    complete: t("bulinsScan.complete"),
    completeHint: t("bulinsScan.completeHint"),
    completeReady: t("bulinsScan.completeReady"),
    completeWaiting: t("bulinsScan.completeWaiting"),
    nonTurk: t("add.nonTurk"),
    payment: t("paymentType"),
    cash: t("payment.Cash"),
    card: t("payment.Card"),
    charge: t("bulinsScan.charge"),
    chargeUnavailable: t("bulinsScan.chargeUnavailable"),
    cardFee: t("bulinsScan.cardFee"),
    empty: t("email.emptyBody"),
    from: t("email.from"),
    date: t("email.date"),
  };
}
// Start the walk-in for one scan: claim it in main, then open the Bulins portal
// with the OCR values on this window (autonomous: true).
async function handleScan(scan) {
  if (!scan || !scan.file) return;
  // Only an admin's session runs the kiosk; a worker's session on this computer
  // must not start a visit even if a scan message reaches the page.
  if (typeof isAutonomousModeEnabled === "function" && !isAutonomousModeEnabled()) {
    return;
  }
  // The kiosk asks for its Bulins login first, then for the landing page's
  // language and country: the scan waits in main's queue until both are done.
  if (!credentialsReady()) return;
  if (!startChoice) return;
  if (visit || busy) return; // the scan stays queued in main until the kiosk is free
  if (scanCooldownActive(scan.id)) {
    // This scan's visit just failed (portal page did not load, login refused):
    // wait before trying it again. Nothing claimed it, so it stays queued.
    if (Kiosk.dataset.state === "processing" && !visit && !busy) {
      setState("idle");
    }
    return;
  }
  const choice = startChoice;
  busy = true;
  try {
    if (scan.unreadable === true) {
      klog(`scan ${scan.id || scan.name || ""}: unreadable`);
      setState("error", kioskText("unreadableTitle"), kioskText("unreadableHint"));
      return;
    }
    setState("processing");
    const visitId = scan.visitId || newVisitId();
    const username = localStorage.getItem("username") || "";
    const branch = localStorage.getItem("branch") || "";
    klog(`scan ${scan.id || scan.name || ""}: captured; claiming (visit ${visitId}).`);
    if (
      window.bridge &&
      typeof window.bridge.ScansTouchPending === "function" &&
      scan.id
    ) {
      const claim = await window.bridge.ScansTouchPending(scan.id, {
        visitId,
        username,
        branch,
        recover: scan.state === "issued",
      });
      if (!claim || !claim.ok) {
        klog(`scan ${scan.id}: claim refused.`);
        setState("error");
        return;
      }
    }
    visit = { scan, visitId, startedAt: Date.now() };
    handoffDone = false;
    clearWalkInHandoff();
    try {
      localStorage.setItem("bulinsVisitId", visitId);
      localStorage.setItem("desktopPdfWatchSinceMs", String(Date.now()));
    } catch (err) {}
    const pricingPromise = loadWalkInPricing();
    let started = null;
    try {
      started = await window.bridge.BulinsOpen({
        mode: "walkin",
        visitId,
        branch,
        paymentType: "Cash",
        source: "scan",
        scanId: scan.id || "",
        fields: scan.fields || {},
        suspicious: scan.suspicious || [],
        translations: scan.translations,
        conflicts: scan.conflicts,
        scanFile: scan.file,
        labels: kioskBulinsLabels(),
        autonomous: true,
        autoLang: choice.lang,
        autoCountry: choice.country,
      });
    } catch (err) {
      started = { ok: false, error: String((err && err.message) || err) };
    }
    if (started && started.ok) {
      klog(`visit ${visitId}: portal view opened.`);
      pricingPromise.then((pricing) => {
        if (window.bridge && typeof window.bridge.BulinsSetPricing === "function") {
          window.bridge.BulinsSetPricing(pricing);
        }
      });
    } else {
      klog(
        `visit ${visitId}: could not open the portal (${(started && started.error) || "unknown"}).`
      );
      visit = null;
      if (scan.id) scanCooldowns.set(String(scan.id), Date.now());
      setState("error");
    }
  } finally {
    busy = false;
  }
}
// The portal visit ended. A completed visit hands the policy to the auto-save
// form in the app's own window (exactly the hand-off the dashboard does for a
// completed walk-in); anything else asks the customer to see an employee - the
// scan stays in main's queue for the normal flow.
function handleBulinsClosed(context) {
  if (!context || context.autonomous !== true) return;
  if (!visit && !context.scanId) return;
  visit = null;
  klog(
    `visit closed: reason=${context.reason || "?"} completed=${context.completed === true} issued=${context.issued === true}`
  );
  if (context.reason === "login-failed" || context.reason === "login-required") {
    // Bulins refused the saved login (or there was none): the kiosk asks for it
    // again (main sends the credentials change too). The saved pair itself is
    // kept until it is deleted in Settings or replaced here; the scan stays in
    // the queue (with a cooldown, so it is not retried in a tight loop).
    credentialsState = {
      ...credentialsState,
      saved: context.reason === "login-required" ? false : credentialsState.saved,
      rejected: context.reason === "login-failed",
    };
    if (context.scanId) scanCooldowns.set(String(context.scanId), Date.now());
    setState("login");
    return;
  }
  if (context.completed === true && !handoffDone) {
    handoffDone = true;
    try {
      const prefill = {
        fields: { ...(context.fields || {}), ...(context.record || {}) },
        portalRecord: context.record || {},
        scanFields: context.scanFields || context.fields,
        scanId: context.scanId,
        conflicts: context.conflicts,
        translations: context.translations,
        suspicious: Array.isArray(context.suspicious) ? context.suspicious : [],
        nonTurk: context.nonTurk === true,
        paymentType: context.paymentType === "Card" ? "Card" : "Cash",
        errors: Array.isArray(context.errors) ? context.errors : [],
        issued: context.issued === true,
      };
      localStorage.setItem("bulinsPrefill", JSON.stringify(prefill));
      if (context.scanFile) {
        localStorage.setItem("pendingScanFile", String(context.scanFile));
      }
      localStorage.setItem("autoSaveInsurance", "1");
      if (!localStorage.getItem("desktopPdfWatchSinceMs")) {
        localStorage.setItem("desktopPdfWatchSinceMs", String(Date.now()));
      }
      localStorage.removeItem("pendingRequest");
      localStorage.removeItem("pendingEmail");
    } catch (err) {
      console.error("[Autonomous] Failed to store the hand-off:", err);
    }
    setState("done");
    try {
      if (
        window.bridge &&
        typeof window.bridge.AutonomousOpenAutoSave === "function"
      ) {
        window.bridge.AutonomousOpenAutoSave();
      }
    } catch (err) {
      console.error("[Autonomous] Could not open the auto-save form:", err);
    }
    return;
  }
  // The visit ended without issuing the policy (the portal page did not load,
  // an unresolved error, a missing PDF): ask an employee; the scan goes back to
  // the queue and retries after a short cooldown.
  if (context.scanId) scanCooldowns.set(String(context.scanId), Date.now());
  setState("error");
}

// A scan that arrived while the kiosk was busy stays queued in main: pick it up
// while idle (the same poll the dashboard runs). Also the safety net for a
// spinner that has no scan behind it (a missed capture, a dismissed scan).
async function checkPendingScans() {
  if (visit || busy) return;
  if (!credentialsReady()) return;
  // The landing page's language and country come first: nothing starts (and a
  // queued scan keeps waiting in main) until Continue is tapped.
  if (!startChoice) return;
  if (typeof isAutonomousModeEnabled === "function" && !isAutonomousModeEnabled()) {
    return;
  }
  if (!window.bridge || typeof window.bridge.ScansListPending !== "function") return;
  try {
    if (typeof window.bridge.BulinsGetState === "function") {
      const state = await window.bridge.BulinsGetState();
      if (state && state.open) return;
    }
    const scans = await window.bridge.ScansListPending();
    const next = Array.isArray(scans)
      ? scans.find((scan) => scan && scan.id && !scanCooldownActive(scan.id))
      : null;
    if (!next) {
      // Nothing waiting: a "processing" screen that has been up for a while
      // with no scan behind it must not stay there for ever.
      if (
        Kiosk.dataset.state === "processing" &&
        !visit &&
        !busy &&
        processingSince &&
        Date.now() - processingSince > 12000
      ) {
        klog("processing with no scan waiting: back to idle");
        setState("idle");
      }
      return;
    }
    void handleScan(next);
  } catch (err) {
    console.warn("[Autonomous] Could not read the queued scans:", err);
  }
}

// Safety net for a lost close message: while a visit is open, ask main whether
// the portal view is still open. If it is gone, the kiosk must not sit on a
// stale screen (or refuse every later scan because `visit` is still set).
async function reconcileVisit() {
  if (!visit) return;
  if (Date.now() - (visit.startedAt || 0) < 5000) return;
  if (!window.bridge || typeof window.bridge.BulinsGetState !== "function") return;
  try {
    const state = await window.bridge.BulinsGetState();
    if (!state || state.open) return;
    klog("visit reconciled: main reports the portal view closed");
    visit = null;
    if (state.completed === true) setState("done");
    else setState("error");
  } catch (err) {}
}

function initKiosk() {
  if (!Kiosk) return;
  // The kiosk is admin-only: with a non-admin account signed in on this
  // computer the page stays inert (main closes its window too).
  if (typeof getRole === "function" && getRole() !== "1") return;
  IdleTitle.textContent = kioskText("idleTitle");
  IdleHint.textContent = kioskText("idleHint");
  ProcessingTitle.textContent = kioskText("processingTitle");
  ProcessingHint.textContent = kioskText("processingHint");
  DoneTitle.textContent = kioskText("doneTitle");
  DoneHint.textContent = kioskText("doneHint");
  ErrorTitle.textContent = kioskText("errorTitle");
  ErrorHint.textContent = kioskText("errorHint");

  // The landing page: the language buttons, the country filter and Continue
  // (which switches to the scan screen).
  if (StartLangTr) {
    StartLangTr.addEventListener("click", () => chooseLandingLang("tr"));
  }
  if (StartLangEn) {
    StartLangEn.addEventListener("click", () => chooseLandingLang("en"));
  }
  if (StartCountrySearch) {
    StartCountrySearch.addEventListener("input", () => renderStartCountries());
  }
  if (StartCountryClear) {
    StartCountryClear.addEventListener("click", () => {
      if (StartCountrySearch) StartCountrySearch.value = "";
      renderStartCountries();
      try {
        if (StartCountrySearch) StartCountrySearch.focus();
      } catch (err) {}
    });
  }
  if (StartContinue) {
    StartContinue.addEventListener("click", () => confirmLanding());
  }

  const bridge = window.bridge || {};
  if (typeof bridge.OnScanProcessing === "function") {
    bridge.OnScanProcessing(() => {
      if (!visit && startChoice && Kiosk.dataset.state !== "login") {
        setState("processing");
      }
    });
  }
  if (typeof bridge.OnScanCaptured === "function") {
    bridge.OnScanCaptured((scan) => {
      void handleScan(scan);
    });
  }
  if (typeof bridge.OnBulinsClosed === "function") {
    bridge.OnBulinsClosed((context) => handleBulinsClosed(context));
  }
  // The kiosk's own Bulins login: the login screen first, when none is saved.
  if (LoginUsername && LoginPassword && LoginSubmit) {
    const onField = (input) => () => openLoginKeyboard(input);
    LoginUsername.addEventListener("focus", onField(LoginUsername));
    LoginUsername.addEventListener("click", onField(LoginUsername));
    LoginPassword.addEventListener("focus", onField(LoginPassword));
    LoginPassword.addEventListener("click", onField(LoginPassword));
    const clearError = () => {
      LoginError.textContent = "";
    };
    LoginUsername.addEventListener("input", clearError);
    LoginPassword.addEventListener("input", clearError);
    const onEnter = (event) => {
      if (event && (event.key === "Enter" || event.keyCode === 13)) void submitLogin();
    };
    LoginUsername.addEventListener("keydown", onEnter);
    LoginPassword.addEventListener("keydown", onEnter);
    LoginSubmit.addEventListener("click", () => void submitLogin());
  }
  if (typeof bridge.AutonomousCredentialsStatus === "function") {
    bridge
      .AutonomousCredentialsStatus()
      .then(applyCredentialsState)
      .catch(() => {});
  } else {
    // A build without the kiosk login: behave as if it was saved.
    credentialsState = { saved: true, username: "", rejected: false };
  }
  if (typeof bridge.OnAutonomousCredentialsChanged === "function") {
    bridge.OnAutonomousCredentialsChanged(applyCredentialsState);
  }
  // The localStorage mirror of the mode follows the main process.
  const applySettings = (state) => {
    if (!state || typeof state !== "object") return;
    if (typeof setAutonomousModeEnabled === "function") {
      setAutonomousModeEnabled(state.enabled === true);
    }
    if (typeof setAutonomousDisplayId === "function") {
      setAutonomousDisplayId(state.displayId || "");
    }
  };
  if (typeof bridge.AutonomousGetSettings === "function") {
    bridge
      .AutonomousGetSettings()
      .then(applySettings)
      .catch(() => {});
  }
  if (typeof bridge.OnAutonomousSettings === "function") {
    bridge.OnAutonomousSettings(applySettings);
  }

  setState("start");
  // A scan queued while the kiosk was busy (or before it opened) is picked up
  // once the customer is past the landing page, the same way the dashboard's
  // scan poller does it. The poll also runs while the processing screen is up
  // (a capture that never arrived is picked up from the queue), and an open
  // visit is checked against main so a lost close message cannot leave the
  // kiosk stuck.
  setInterval(() => {
    if (visit) {
      void reconcileVisit();
      return;
    }
    const state = Kiosk.dataset.state;
    if (state === "idle" || state === "processing") void checkPendingScans();
  }, 4000);
}

initKiosk();
