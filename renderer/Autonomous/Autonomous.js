"use strict";

// The autonomous kiosk page (renderer/Autonomous/Autonomous.html).
//
// Runs the walk-in insurance for a customer with no worker involved:
//
//   start       the landing page: language (Türkçe / English / Български) and
//               country (Turkey first and selected by default); Continue
//               switches to the scan screen
//   idle        "place your document on the scanner"
//   processing  a scan arrived and the OCR is running (ScanProcessing /
//               ScanCaptured from main); a loading animation is shown
//   visit       the Bulins portal is opened over this page in touch mode (the
//               autonomous wizard in src/bulinsFields.js), filled from the scan
//   done/error  the visit ended: once the policy's paper copies are out the
//               Done screen is the "insurance issued, thank you" one, which
//               lingers a few seconds and then returns to the landing page
//
// The visit starts exactly like the dashboard's scanned walk-in
// (WorkPage.startScannedWalkIn), only with autonomous: true - main draws the
// portal view on THIS window. On the portal's saved page main completes the
// visit by itself once both PDFs are here; the close then hands the policy to
// the auto-save form in the app's own window (localStorage + IPC) and the
// kiosk shows its Done screen - first saying the documents are being printed,
// then the thank-you screen once the print queue reports both copies settled.
// See docs/autonomous-mode.md.

const Kiosk = document.getElementById("Kiosk");
const ScreenIds = {
  login: "LoginScreen",
  start: "StartScreen",
  idle: "IdleScreen",
  processing: "ProcessingScreen",
  done: "DoneScreen",
  error: "ErrorScreen",
};
const IdleScreen = document.getElementById("IdleScreen");
const IdleTitle = document.getElementById("IdleTitle");
const IdleHint = document.getElementById("IdleHint");
const ScanStartButton = document.getElementById("ScanStartButton");
const ProcessingTitle = document.getElementById("ProcessingTitle");
const ProcessingHint = document.getElementById("ProcessingHint");
const DoneTitle = document.getElementById("DoneTitle");
const DoneHint = document.getElementById("DoneHint");
const ErrorTitle = document.getElementById("ErrorTitle");
const ErrorHint = document.getElementById("ErrorHint");
const ErrorDetail = document.getElementById("ErrorDetail");
const LoginHint = document.getElementById("LoginHint");
const LoginAccounts = document.getElementById("LoginAccounts");
const LoginUsername = document.getElementById("LoginUsername");
const LoginPassword = document.getElementById("LoginPassword");
const LoginError = document.getElementById("LoginError");
const LoginSubmit = document.getElementById("LoginSubmit");
const LoginDone = document.getElementById("LoginDone");
const LoginKeyboard = document.getElementById("LoginKeyboard");
const StartLogins = document.getElementById("StartLogins");
const StartTitle = document.getElementById("StartTitle");
const StartHint = document.getElementById("StartHint");
const StartLangLabel = document.getElementById("StartLangLabel");
const StartLangTr = document.getElementById("StartLangTr");
const StartLangEn = document.getElementById("StartLangEn");
const StartLangBg = document.getElementById("StartLangBg");
const StartCountryTitle = document.getElementById("StartCountryTitle");
const StartCountryHint = document.getElementById("StartCountryHint");
const StartCountrySearch = document.getElementById("StartCountrySearch");
const StartCountryClear = document.getElementById("StartCountryClear");
const StartCountryList = document.getElementById("StartCountryList");
const StartContinue = document.getElementById("StartContinue");
const StartBrand = document.getElementById("StartBrand");
const CancelButton = document.getElementById("CancelButton");
const CancelButtonText = document.getElementById("CancelButtonText");
const CancelConfirm = document.getElementById("CancelConfirm");
const CancelConfirmTitle = document.getElementById("CancelConfirmTitle");
const CancelConfirmHint = document.getElementById("CancelConfirmHint");
const CancelKeep = document.getElementById("CancelKeep");
const CancelYes = document.getElementById("CancelYes");

// The landing page's words and the scan screens follow the language the
// customer picks on the landing page (Türkçe, English or Български - the same
// three the portal wizard speaks). The landing page's own title is in the
// selected language, with a big "Türkçe" / "English" / "Български" choice
// right below it.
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
    logins: "Bulins girişleri",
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
    logins: "Bulins logins",
  },
  bg: {
    title: "Избор на език и държава",
    hint: "Изберете език и държава, след което сканирайте документа си.",
    langLabel: "Език",
    countryTitle: "Държава",
    countryHint: "По подразбиране е избрана Турция",
    countrySearch: "Търсене на държава...",
    clear: "Изчисти",
    noCountry: "Няма намерена държава",
    start: "Продължи",
    brand: "Гранична застраховка · Самообслужване",
    logins: "Входове за Bulins",
  },
};

const SCREEN_TEXT = {
  tr: {
    idleTitle: "Belgeyi tarayıcıya yerleştirin",
    idleHint: "Araç tescil belgesini tarayıcıya koyun.",
    scanningTitle: "Belge taranıyor…",
    scanningHint: "Lütfen bekleyin, belge taranıyor.",
    scanStart: "Taramayı başlat",
    scanStarting: "Tarayıcı başlatılıyor…",
    scanFailed: "Belge taranamadı. Lütfen bir görevliye başvurun.",
    processingTitle: "Belge okunuyor…",
    processingHint: "Lütfen birkaç saniye bekleyin.",
    portalTitle: "Form hazırlanıyor…",
    portalHint: "Lütfen birkaç saniye bekleyin.",
    doneTitle: "Poliçeniz düzenlendi",
    donePrintingHint: "Poliçeniz yazdırılıyor. Lütfen belgelerinizi alın.",
    doneHint: "Teşekkür ederiz! Poliçeniz yazdırıldı. Lütfen belgelerinizi alın.",
    doneHintNoPrint: "Poliçeniz hazır.",
    errorTitle: "Lütfen bir görevliye başvurun",
    errorHint: "Belge otomatik olarak işlenemedi.",
    unreadableTitle: "Belge okunamadı",
    unreadableHint: "Lütfen bir görevliye başvurun.",
    unreadableDetail: "Belgede okunabilir metin bulunamadı.",
    warningTitle: "Belge için görevli kontrolü gerekli",
    warningHint: "Lütfen bir görevliye başvurun.",
    claimRefusedDetail: "Tarama artık kullanılamıyor veya başka bir işlem zaten açık.",
    portalOpenFailedDetail: "Bulins portalı açılamadı.",
    loginFailedDetail: "Kiosk Bulins'e giriş yapamadı.",
    loginRequiredDetail: "Kiosk için kayıtlı Bulins girişi yok.",
    visitEndedDetail: "İşlem, poliçe düzenlenmeden sona erdi ({reason}).",
    cancel: "Vazgeç ve baştan başla",
    cancelTitle: "Baştan başlamak istiyor musunuz?",
    cancelHint: "İşlem iptal edilecek ve ilk ekrana dönülecek.",
    cancelKeep: "Hayır, devam et",
    cancelYes: "Evet, baştan başla",
  },
  en: {
    idleTitle: "Place your document on the scanner",
    idleHint: "Put your vehicle registration certificate on the scanner.",
    scanningTitle: "Scanning now…",
    scanningHint: "Please wait, your document is being scanned.",
    scanStart: "Start scanning",
    scanStarting: "Starting the scanner…",
    scanFailed: "The document could not be scanned. Please ask an employee at the desk.",
    processingTitle: "Reading your document…",
    processingHint: "Please wait a few seconds.",
    portalTitle: "Preparing your form…",
    portalHint: "Please wait a few seconds.",
    doneTitle: "Insurance issued",
    donePrintingHint: "Your policy is being printed. Please take your documents.",
    doneHint: "Thank you! Your policy has been printed. Please take your documents.",
    doneHintNoPrint: "Your policy is ready.",
    errorTitle: "Please ask an employee at the desk",
    errorHint: "The document could not be processed automatically.",
    unreadableTitle: "The document could not be read",
    unreadableHint: "Please ask an employee at the desk.",
    unreadableDetail: "No readable text was found in the document.",
    warningTitle: "This document needs an employee's check",
    warningHint: "Please ask an employee at the desk.",
    claimRefusedDetail: "The scan is no longer available, or another visit is already open.",
    portalOpenFailedDetail: "The Bulins portal could not be opened.",
    loginFailedDetail: "The kiosk could not sign in to Bulins.",
    loginRequiredDetail: "There is no saved Bulins login for the kiosk.",
    visitEndedDetail: "The visit ended before the policy was issued ({reason}).",
    cancel: "Cancel & start over",
    cancelTitle: "Start over?",
    cancelHint:
      "The current process will be cancelled and you will return to the first screen.",
    cancelKeep: "No, continue",
    cancelYes: "Yes, start over",
  },
  bg: {
    idleTitle: "Поставете документа на скенера",
    idleHint: "Поставете свидетелството за регистрация на МПС на скенера.",
    scanningTitle: "Документът се сканира…",
    scanningHint: "Моля, изчакайте, документът се сканира.",
    scanStart: "Започни сканиране",
    scanStarting: "Скенерът се стартира…",
    scanFailed: "Документът не можа да бъде сканиран. Моля, обърнете се към служител.",
    processingTitle: "Документът се разчита…",
    processingHint: "Моля, изчакайте няколко секунди.",
    portalTitle: "Формулярът се подготвя…",
    portalHint: "Моля, изчакайте няколко секунди.",
    doneTitle: "Полицата е издадена",
    donePrintingHint: "Полицата ви се отпечатва. Моля, вземете документите си.",
    doneHint: "Благодарим ви! Полицата ви е отпечатана. Моля, вземете документите си.",
    doneHintNoPrint: "Полицата ви е готова.",
    errorTitle: "Моля, обърнете се към служител",
    errorHint: "Документът не можа да бъде обработен автоматично.",
    unreadableTitle: "Документът не можа да бъде прочетен",
    unreadableHint: "Моля, обърнете се към служител.",
    unreadableDetail: "В документа не беше открит текст за разчитане.",
    warningTitle: "Документът се нуждае от проверка от служител",
    warningHint: "Моля, обърнете се към служител.",
    claimRefusedDetail: "Сканирането вече не е налично или вече е отворено друго посещение.",
    portalOpenFailedDetail: "Порталът Bulins не можа да бъде отворен.",
    loginFailedDetail: "Терминалът не можа да влезе в Bulins.",
    loginRequiredDetail: "Няма запазен вход в Bulins за терминала.",
    visitEndedDetail: "Посещението приключи, преди полицата да бъде издадена ({reason}).",
    cancel: "Отказ и отначало",
    cancelTitle: "Да започнем ли отначало?",
    cancelHint: "Текущият процес ще бъде отменен и ще се върнете към първия екран.",
    cancelKeep: "Не, продължи",
    cancelYes: "Да, отначало",
  },
};

// The kiosk's own Bulins logins screen (the gate when no login is saved yet, and
// the place to choose among the saved ones / save a new one). Set up once by
// the admin, so it stays bilingual.
const LOGIN_TEXT = {
  loginTitle: "Вход в Bulins / Bulins sign-in",
  loginHint:
    "Въведете потребителското име и паролата за портала Bulins. / Enter the username and password for the Bulins portal.",
  loginAccountsHint:
    "Запазени входове - докоснете, за да изберете с кой терминалът влиза. / Saved logins - tap one to choose the login the kiosk signs in with.",
  loginHintRejected:
    "Bulins отхвърли запазения вход. Изберете друг или запазете нов. / Bulins refused the saved login. Choose another one or save a new login.",
  loginMissing:
    "Въведете потребителско име и парола. / Enter both the username and the password.",
  loginSaveFailed:
    "Входът не можа да бъде запазен. Опитайте отново. / The login could not be saved. Please try again.",
  loginSaving: "Записване… / Saving…",
  loginSubmit: "Вход / Sign in",
  loginSubmitAdd: "Запази нов вход / Save new login",
  loginActive: "Използван / In use",
  loginUse: "Използвай / Use",
  loginDone: "Готово / Done",
};

// The landing page: the language and the country are picked BEFORE the scan
// screen. The confirmed choice (`startChoice`) travels with the visit
// (BulinsOpen -> autoLang / autoCountry) so the portal wizard opens straight
// on the customer's form; while the landing page is up no scan is started.
const landingState = { lang: "tr", country: "TR" };
let startChoice = null;
// The kiosk's three languages; anything else falls back to Turkish, the
// default the landing page opens on.
function normalizeKioskLang(value) {
  return value === "en" || value === "bg" ? value : "tr";
}
// The kiosk offers the ISO country list the portal wizard offers, **minus the
// European Union (its 27 member states) and Kosovo**: those are not offered on
// the landing page. Turkey first and selected by default, every other country
// alphabetical in the chosen language, every name localized in that language,
// every row flagged.
const START_COUNTRY_EXCLUDED = (
  "AT BE BG CY CZ DE DK EE ES FI FR GR HR HU IE IT LT LU LV MT NL PL PT RO SE SI SK XK"
).split(" ");
const START_COUNTRY_CODES = (
  "AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS XK YE YT ZA ZM ZW"
)
  .split(" ")
  .filter((code) => START_COUNTRY_EXCLUDED.indexOf(code) === -1);
const START_COUNTRY_FIX = {
  TR: { tr: "Türkiye", en: "Turkey", bg: "Турция" },
  GB: { tr: "Birleşik Krallık", en: "United Kingdom", bg: "Обединено кралство" },
  US: {
    tr: "Amerika Birleşik Devletleri",
    en: "United States",
    bg: "Съединени американски щати",
  },
};
const START_COUNTRY_ALIASES = {
  TR: ["turkiye", "turkey", "турция", "turkiye cumhuriyeti"],
  US: ["usa", "us", "united states", "amerika", "abd", "сащ", "сша"],
  GB: ["uk", "united kingdom", "great britain", "england", "britain", "великобритания", "англия"],
  AE: ["uae", "united arab emirates", "bae", "oae", "оае"],
  MK: ["macedonia", "north macedonia", "makedonya", "kuzey makedonya", "македония"],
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
  SA: ["saudi arabia", "саудитска арабия"],
  PS: ["palestine", "палестина"],
  TW: ["taiwan", "тайван"],
};
const startDisplayNames = {};
// Country names are looked up once (Intl.DisplayNames is slow) so the landing
// page's ~200-row country list opens and filters at once.
const startCountryNames = {};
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
  const key = lang === "tr" ? "tr" : lang === "bg" ? "bg" : "en";
  const cacheKey = key + ":" + code;
  if (startCountryNames[cacheKey]) return startCountryNames[cacheKey];
  const fixed = START_COUNTRY_FIX[code];
  if (fixed && fixed[key]) {
    startCountryNames[cacheKey] = fixed[key];
    return fixed[key];
  }
  let found = "";
  try {
    if (typeof Intl !== "undefined" && Intl.DisplayNames) {
      if (!startDisplayNames[key]) {
        startDisplayNames[key] = new Intl.DisplayNames([key], { type: "region" });
      }
      const name = startDisplayNames[key].of(code);
      if (name && name !== code) found = String(name);
    }
  } catch (err) {}
  if (!found) found = key !== "en" ? startCountryName(code, "en") : code;
  startCountryNames[cacheKey] = found;
  return found;
}

function startCountryItems() {
  const lang = normalizeKioskLang(landingState.lang);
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
  const lang = normalizeKioskLang(landingState.lang);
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
      const bg = startCountryName(code, "bg");
      const aliases = (START_COUNTRY_ALIASES[code] || []).join(" ");
      const hay = startFold([name, en, tr, bg, code, aliases].join(" "));
      if (hay.indexOf(query) === -1) continue;
    }
    const row = document.createElement("button");
    row.type = "button";
    row.className =
      "kiosk-country-item" + (landingState.country === code ? " selected" : "");
    const flag = document.createElement("img");
    flag.className = "kiosk-country-flag";
    flag.alt = code;
    flag.setAttribute("loading", "lazy");
    flag.setAttribute("decoding", "async");
    // The flag pictures ship with the app (renderer/flags/<cc>.png): the page is
    // a local file, so a relative path loads them with no network at all.
    flag.setAttribute("src", "../flags/" + code.toLowerCase() + ".png");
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
  const lang = normalizeKioskLang(landingState.lang);
  const text = START_TEXT[lang] || START_TEXT.tr;
  if (StartTitle) StartTitle.textContent = text.title;
  if (StartHint) StartHint.textContent = text.hint;
  if (StartLangLabel) StartLangLabel.textContent = text.langLabel;
  if (StartLangTr) StartLangTr.classList.toggle("selected", lang === "tr");
  if (StartLangEn) StartLangEn.classList.toggle("selected", lang === "en");
  if (StartLangBg) StartLangBg.classList.toggle("selected", lang === "bg");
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
  if (StartLogins) StartLogins.textContent = text.logins;
  renderStartCountries();
}

function chooseLandingLang(lang) {
  landingState.lang = normalizeKioskLang(lang);
  renderStartScreen();
}

// Continue on the landing page: from here on the scan screen is up and a
// waiting scan may start, carrying the chosen language and country with it.
function confirmLanding() {
  startChoice = {
    lang: normalizeKioskLang(landingState.lang),
    country: landingState.country || "TR",
  };
  // A failure the previous customer saw on the scan screen is not this one's.
  scanRequestAt = 0;
  scanRequestError = "";
  klog(`landing: lang=${startChoice.lang} country=${startChoice.country}`);
  setState("idle");
  void checkPendingScans();
}

function kioskLang() {
  if (startChoice && startChoice.lang) return normalizeKioskLang(startChoice.lang);
  return normalizeKioskLang(landingState.lang);
}

function kioskText(key) {
  const table = SCREEN_TEXT[kioskLang()] || SCREEN_TEXT.en;
  return table[key] || SCREEN_TEXT.en[key] || "";
}

// ---------------------------------------------------------------------------
// Cancel the whole process and start over
// ---------------------------------------------------------------------------
// The customer can abandon everything (the scan screen, the reading screen, the
// error screen) and go back to the landing page - after confirming, in the
// language they picked. During a visit the portal view covers this page: the
// touch wizard draws its own cancel button and its own confirmation, and both
// end in the same AutonomousCancel call in main (the portal view closes, the
// scan is dismissed and a read still running is dropped). `flowEpoch` marks
// the work already under way (a claim, the portal opening) as stale: it aborts
// itself instead of landing on the new customer's screen.
let flowEpoch = 0;

function renderCancelControls() {
  if (CancelButtonText) CancelButtonText.textContent = kioskText("cancel");
  if (CancelButton) CancelButton.setAttribute("aria-label", kioskText("cancel"));
  if (CancelConfirmTitle) CancelConfirmTitle.textContent = kioskText("cancelTitle");
  if (CancelConfirmHint) CancelConfirmHint.textContent = kioskText("cancelHint");
  if (CancelKeep) CancelKeep.textContent = kioskText("cancelKeep");
  if (CancelYes) CancelYes.textContent = kioskText("cancelYes");
}

// The cancel control is only offered while a customer's process is running:
// on the scan screen, while the document is read, and on the error screen
// (instead of waiting for the reset timer).
function cancelAvailable() {
  const state = Kiosk.dataset.state;
  return state === "idle" || state === "processing" || state === "error";
}

function openCancelConfirm() {
  renderCancelControls();
  if (CancelConfirm) CancelConfirm.classList.remove("hidden");
}

function closeCancelConfirm() {
  if (CancelConfirm) CancelConfirm.classList.add("hidden");
}

// Everything the cancelled customer had under way is dropped and the kiosk
// starts over on its landing page, so the next customer picks their own
// language and country.
function resetKioskFlow() {
  if (resetTimer) {
    clearTimeout(resetTimer);
    resetTimer = null;
  }
  // Anything still in flight (a claim, the portal opening, the visit
  // reconciler) belongs to the cancelled customer: the epoch makes it drop its
  // answer instead of landing on the next customer's screen.
  flowEpoch += 1;
  visit = null;
  busy = false;
  handoffDone = false;
  startChoice = null;
  credentialsState.screenOpen = false;
  // A read still running belongs to the cancelled customer: its answer is
  // dropped in main (see CancelAutonomousFlow), so it is no longer a scan the
  // kiosk is waiting for.
  scanReadingAt = 0;
  // A "Start scanning" request of the cancelled customer is dropped too: main
  // drops the picture that lands after the cancel (see AutonomousScanNow in
  // src/main.js), so it never opens a visit for the next customer.
  scanRequestAt = 0;
  scanRequestError = "";
  closeCancelConfirm();
  clearWalkInHandoff();
  try {
    localStorage.removeItem("bulinsVisitId");
    localStorage.removeItem("desktopPdfWatchSinceMs");
  } catch (err) {}
  setState(credentialsReady() ? "start" : "login");
}

// The customer confirmed the cancel: main closes the portal view, dismisses
// the scan the kiosk was working on (a read still running is dropped when it
// finishes) and the kiosk returns to its landing page.
async function cancelWholeProcess() {
  flowEpoch += 1;
  closeCancelConfirm();
  klog("customer cancelled the process; starting over.");
  try {
    const bridge = window.bridge || {};
    if (typeof bridge.AutonomousCancel === "function") {
      await bridge.AutonomousCancel();
    }
  } catch (err) {
    console.warn("[Autonomous] the cancel request failed:", err);
  }
  resetKioskFlow();
}

// How long the Done / Error screens stay before the kiosk returns to the
// landing page. The Done screen is the "insurance issued, thank you" one by the
// time this countdown starts: it waits for the policy's two paper copies first
// (see armPrintWait / finishDoneScreen), and only then shows its thank-you words
// for this long before the next customer picks a language and country.
const RESET_TIMEOUTS = { done: 4000, error: 14000 };
// How long the Done screen waits for main to report the visit's printing
// before it shows the thank-you screen anyway: a print that never reports back
// (or a paper copy that was never printed) must not pin the kiosk on it.
const PRINT_SETTLE_TIMEOUT_MS = 25000;
let resetTimer = null;
let printWaitTimer = null;
// The finished visit whose printing the Done screen is waiting for, and whether
// its paper copies have settled (the thank-you screen is up).
let doneVisitId = "";
let donePrinted = false;
// The portal visit that is open right now: { scan, visitId } or null.
let visit = null;
// One scan at a time while the visit is starting / a scan is being claimed.
let busy = false;
// The auto-save hand-off runs once per completed visit.
let handoffDone = false;
// When the processing screen went up (a spinner with no scan behind it must
// not stay up for ever).
let processingSince = 0;
// When the ScanWatcher began reading a document (ScanProcessing), cleared by
// its ScanCaptured answer: while a read is running the document IS a scan in
// hand, so the kiosk keeps its waiting screen (it never falls back to "place
// your document on the scanner" with the paper already being read). The OCR
// read is bounded in main (src/scans.js), so a read whose answer never comes
// cannot pin the screen longer than this.
let scanReadingAt = 0;
const SCAN_READING_TIMEOUT_MS = 5 * 60 * 1000;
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

// The real reasons behind an error screen, not just "ask an employee": the
// warning messages (with their code) and the Bulins errors stay visible on the
// kiosk so the issue can be read without a log.
function kioskWarningDetails(warnings) {
  const list = typeof scanWarningList === "function"
    ? scanWarningList({ warnings: Array.isArray(warnings) ? warnings : [] })
    : [];
  const lines = list.map((warning) => {
    const text = String((warning && warning.text) || "").trim();
    const code = String((warning && warning.code) || "").trim();
    if (text) return code ? `${text} [${code}]` : text;
    return code;
  });
  if (!lines.some(Boolean)) {
    for (const warning of Array.isArray(warnings) ? warnings : []) {
      const line = typeof warning === "string"
        ? warning
        : String((warning && (warning.message || warning.code)) || "");
      if (line.trim()) lines.push(line.trim());
    }
  }
  return lines.filter(Boolean);
}

function kioskErrorDetails(errors, fallback) {
  const lines = [];
  for (const entry of Array.isArray(errors) ? errors : []) {
    if (!entry || entry.resolved === true) continue;
    const message = String(entry.message || entry.text || "").trim();
    const detail = String(entry.detail || "").trim();
    const kind = String(entry.kind || "").trim();
    if (!message && !detail) continue;
    let line = message && detail ? `${message} (${detail})` : message || detail;
    if (kind) line += ` [${kind}]`;
    lines.push(line);
  }
  if (!lines.length && fallback) lines.push(String(fallback));
  return lines;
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

// The kiosk's own Bulins login was entered again (or accepted again): what put
// the last scan on a cooldown was the refused login, and that is fixed now, so
// the wait is dropped and a document that is already scanned continues at once
// instead of sitting in the queue until the cooldown runs out.
function clearScanCooldowns() {
  scanCooldowns.clear();
}

// True while the ScansFolder is reading a document right now (ScanProcessing
// arrived and its ScanCaptured answer has not come back yet).
function scanReading() {
  return scanReadingAt > 0 && Date.now() - scanReadingAt < SCAN_READING_TIMEOUT_MS;
}
// The kiosk's own Bulins logins as main reports them: the saved usernames, the
// one the kiosk signs in with, and whether the portal refused it. Nothing starts
// (and no scan is taken) while the list is empty - the login screen is the gate.
// `screenOpen` is true while the admin opened the saved logins from the landing
// page to choose one or save a new one.
let credentialsState = {
  saved: false,
  username: "",
  accounts: [],
  rejected: false,
  screenOpen: false,
};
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

// The scanner is writing a new file right now (ScanActivity from main): the
// scan screen swaps the invitation for the "scanning now" animation until the
// file settles (the processing screen takes over when the read starts).
// `scannerBusyAt` stamps the last signal, so a lost message cannot leave the
// animation up for ever.
let scannerBusy = false;
let scannerBusyAt = 0;
const SCANNER_BUSY_TIMEOUT_MS = 2 * 60 * 1000;
// The customer tapped "Start scanning" and main is acquiring the page from the
// flatbed scanner at 200 dpi (AutonomousScanNow): `scanRequestAt` is when the
// scanner was asked (0 = not asking) and `scanRequestError` is the last
// failure, drawn on the scan screen until the next try.
let scanRequestAt = 0;
let scanRequestError = "";
const SCAN_REQUEST_TIMEOUT_MS = 3 * 60 * 1000;

// Draw the scan screen: the invitation, or "scanning now" while the scanner
// is asked for the page / writing the document. The "Start scanning" button is
// down while the scanner works (and gone once the file is being scanned).
function renderIdleScreen() {
  if (!IdleScreen) return;
  const scanning =
    scannerBusy && Date.now() - scannerBusyAt < SCANNER_BUSY_TIMEOUT_MS;
  if (!scanning) scannerBusy = false;
  const asking = scanRequestAt > 0 && Date.now() - scanRequestAt < SCAN_REQUEST_TIMEOUT_MS;
  if (!asking) scanRequestAt = 0;
  IdleScreen.classList.toggle("scanning", scanning);
  IdleScreen.classList.toggle("asking", asking);
  const working = scanning || asking;
  if (IdleTitle) {
    IdleTitle.textContent = kioskText(working ? "scanningTitle" : "idleTitle");
  }
  if (IdleHint) {
    IdleHint.textContent = scanRequestError
      ? kioskText("scanFailed")
      : kioskText(working ? "scanningHint" : "idleHint");
  }
  if (ScanStartButton) {
    ScanStartButton.textContent = kioskText(asking ? "scanStarting" : "scanStart");
    ScanStartButton.disabled = working;
  }
}

// The "Start scanning" button: the document on the scanner is acquired from the
// flatbed at 200 dpi by main (AutonomousScanNow) and written into Desktop\Scans;
// the scan watcher then reads it exactly like a scan the scanner's own button
// wrote (ScanActivity -> "scanning now", ScanProcessing -> the reading screen,
// ScanCaptured -> the visit). The button only asks for the scan; it opens
// nothing itself.
async function startScanning() {
  if (Kiosk.dataset.state !== "idle" || !startChoice || visit || busy) return;
  if (scanRequestAt) return;
  if (scannerBusy && Date.now() - scannerBusyAt < SCANNER_BUSY_TIMEOUT_MS) return;
  if (typeof isAutonomousModeEnabled === "function" && !isAutonomousModeEnabled()) {
    return;
  }
  const epoch = flowEpoch;
  scanRequestError = "";
  scanRequestAt = Date.now();
  renderIdleScreen();
  klog("scan button: asking for the document on the scanner (200 dpi).");
  let answer = null;
  try {
    answer =
      window.bridge && typeof window.bridge.AutonomousScanNow === "function"
        ? await window.bridge.AutonomousScanNow()
        : { ok: false, error: "unavailable" };
  } catch (err) {
    answer = { ok: false, error: String((err && err.message) || err) };
  }
  if (epoch !== flowEpoch) return; // the customer cancelled while the scanner ran
  scanRequestAt = 0;
  if (answer && answer.ok) {
    // The picture is in the scans folder: the watcher's activity signal is on
    // its way, so the scan screen already shows "Scanning now" and the button
    // stays down until the read's processing screen takes over.
    scannerBusy = true;
    scannerBusyAt = Date.now();
    klog(
      `scan button: scanned "${answer.name || answer.file || "document"}" at ${
        answer.dpi || 200
      } dpi.`
    );
  } else {
    scanRequestError = String((answer && answer.error) || "scan failed");
    klog(`scan button: the scanner failed (${scanRequestError}).`);
  }
  if (Kiosk.dataset.state === "idle" && startChoice && !visit) renderIdleScreen();
}

// ScanActivity from main: true while the scanner writes a new scan, false when
// the file settled (or was removed). The state is remembered even on the
// landing page (Continue mid-scan shows "scanning now" at once); only the scan
// screen draws it - the login and the visit screens keep their own state.
function applyScanActivity(info) {
  scannerBusy = info && info.scanning === true;
  scannerBusyAt = scannerBusy ? Date.now() : 0;
  // A scan is arriving: the last "Start scanning" failure is no longer news.
  if (scannerBusy) scanRequestError = "";
  if (Kiosk.dataset.state === "idle" && startChoice && !visit) renderIdleScreen();
}

function setState(state, title, hint, detail) {
  const target = ScreenIds[state] ? state : "start";
  if (target === "processing" && Kiosk.dataset.state !== "processing") {
    processingSince = Date.now();
  }
  Kiosk.dataset.state = target;
  renderCancelControls();
  // The confirmation belongs to the running process: a screen without the
  // cancel control (the landing page, done, login) never keeps it open.
  if (target !== "idle" && target !== "processing" && target !== "error") {
    closeCancelConfirm();
  }
  for (const [name, id] of Object.entries(ScreenIds)) {
    const node = document.getElementById(id);
    if (!node) continue;
    node.classList.toggle("hidden", name !== target);
  }
  if (target !== "done") {
    // The thank-you screen belongs to the visit that just finished: the next
    // screen drops its print wait, and a late print report is ignored.
    donePrinted = false;
    doneVisitId = "";
    if (printWaitTimer) {
      clearTimeout(printWaitTimer);
      printWaitTimer = null;
    }
  }
  if (target === "start") {
    renderStartScreen();
  } else if (target === "idle") {
    renderIdleScreen();
  } else if (target === "processing") {
    ProcessingTitle.textContent = title || kioskText("processingTitle");
    ProcessingHint.textContent = hint || kioskText("processingHint");
  } else if (target === "done") {
    DoneTitle.textContent = title || kioskText("doneTitle");
    // With the admin's "Skip printing" switch on nothing is printed, so the
    // Done screen does not tell the customer to wait for paper.
    const skipPrint =
      typeof isSkipPrintingEnabled === "function" && isSkipPrintingEnabled();
    if (skipPrint) donePrinted = true;
    // The policy is issued; its two paper copies come out a moment later (main
    // reports them, see handlePrintSettled). Until then the screen says the
    // documents are being printed - the thank-you screen follows.
    DoneHint.textContent =
      hint ||
      (donePrinted
        ? kioskText(skipPrint ? "doneHintNoPrint" : "doneHint")
        : kioskText("donePrintingHint"));
    if (!donePrinted) armPrintWait();
  } else if (target === "error") {
    ErrorTitle.textContent = title || kioskText("errorTitle");
    ErrorHint.textContent = hint || kioskText("errorHint");
    const detailText = Array.isArray(detail)
      ? detail.filter(Boolean).join("\n")
      : String(detail == null ? "" : detail).trim();
    if (ErrorDetail) {
      ErrorDetail.textContent = detailText;
      ErrorDetail.hidden = !detailText;
    }
  } else if (target === "login") {
    updateLoginTexts();
  }
  if (resetTimer) {
    clearTimeout(resetTimer);
    resetTimer = null;
  }
  // The Done screen's countdown starts with the thank-you screen (the paper is
  // out); the error screen simply lingers.
  const wait =
    target === "done"
      ? (donePrinted ? RESET_TIMEOUTS.done : 0)
      : RESET_TIMEOUTS[target];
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

// The Done screen waits for the visit's two paper copies: main reports them
// (AutonomousPrintSettled) once the print queue has handed the last copy to the
// printer, and only then does the screen turn into the thank-you one. The
// copies are usually out before the visit closes, so the state is asked once
// when the screen opens as well; a print that never reports back releases the
// screen after PRINT_SETTLE_TIMEOUT_MS instead of pinning the kiosk on it.
function armPrintWait() {
  if (printWaitTimer) return;
  printWaitTimer = setTimeout(() => {
    printWaitTimer = null;
    finishDoneScreen();
  }, PRINT_SETTLE_TIMEOUT_MS);
  const bridge = window.bridge || {};
  if (doneVisitId && typeof bridge.AutonomousPrintState === "function") {
    Promise.resolve(bridge.AutonomousPrintState(doneVisitId))
      .then((answer) => {
        if (answer && answer.settled === true) {
          handlePrintSettled({ visitId: doneVisitId });
        }
      })
      .catch(() => {});
  }
}

// main: both paper copies of this visit have settled (printed, skipped or
// failed). A report for another visit is ignored - the screen may already be
// the next customer's.
function handlePrintSettled(info) {
  if (Kiosk.dataset.state !== "done") return;
  const id = info && info.visitId ? String(info.visitId) : "";
  if (doneVisitId && id && id !== doneVisitId) return;
  finishDoneScreen();
}

// The thank-you screen: the same Done screen, now that the paper is out. It
// lingers RESET_TIMEOUTS.done, then the kiosk returns to the landing page
// (language and country) for the next customer.
function finishDoneScreen() {
  if (printWaitTimer) {
    clearTimeout(printWaitTimer);
    printWaitTimer = null;
  }
  if (Kiosk.dataset.state !== "done" || donePrinted) return;
  donePrinted = true;
  klog("policy printed; showing the thank-you screen.");
  setState("done");
}

function newVisitId() {
  return `walkin:${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

// ---------------------------------------------------------------------------
// The kiosk's own Bulins logins
// ---------------------------------------------------------------------------
// The kiosk can keep several Bulins logins (user + password), saved from the
// Settings tab or on this screen. One of them is the ACTIVE login: the portal
// signs in with it automatically on every visit - the first visit of the day
// included - so nobody types a password while a login is saved. This screen is
// the gate when no login is saved at all, and the admin's login manager (opened
// from the landing page's corner button) to choose among the saved ones or save
// a new one. Main keeps the logins encrypted with Windows DPAPI; they never
// expire.
function credentialsReady() {
  return (
    credentialsState.saved === true ||
    (Array.isArray(credentialsState.accounts) &&
      credentialsState.accounts.length > 0)
  );
}

// The saved logins listed on the login screen: tapping one makes it the login
// the kiosk signs in with.
function renderLoginAccounts() {
  if (!LoginAccounts) return;
  const accounts = Array.isArray(credentialsState.accounts)
    ? credentialsState.accounts
    : [];
  LoginAccounts.textContent = "";
  LoginAccounts.classList.toggle("hidden", accounts.length === 0);
  if (!accounts.length) return;
  const hint = document.createElement("div");
  hint.className = "kiosk-login-accounts-hint";
  hint.textContent = LOGIN_TEXT.loginAccountsHint;
  LoginAccounts.appendChild(hint);
  for (const name of accounts) {
    const username = String(name);
    const active = username === String(credentialsState.username || "");
    const row = document.createElement("button");
    row.type = "button";
    row.className = "kiosk-login-account" + (active ? " active" : "");
    row.dataset.username = username;
    const label = document.createElement("span");
    label.className = "kiosk-login-account-name";
    label.textContent = username;
    row.appendChild(label);
    const mark = document.createElement("span");
    mark.className = "kiosk-login-account-mark";
    mark.textContent = active ? LOGIN_TEXT.loginActive : LOGIN_TEXT.loginUse;
    row.appendChild(mark);
    row.addEventListener("click", () => void chooseLoginAccount(username));
    LoginAccounts.appendChild(row);
  }
}

// Tap on a saved login: it becomes the login the kiosk signs in with (main
// drops the portal's old session, so the next visit really signs in with it).
async function chooseLoginAccount(username) {
  if (!username) return;
  if (LoginError) LoginError.textContent = "";
  try {
    const bridge = window.bridge || {};
    let result = null;
    if (typeof bridge.AutonomousCredentialsSelect === "function") {
      result = await bridge.AutonomousCredentialsSelect(username);
    } else {
      result = { ok: false };
    }
    if (result && result.ok) {
      applyCredentialsState(result);
      clearScanCooldowns();
      klog(`saved Bulins login chosen: ${username}`);
    } else if (LoginError) {
      LoginError.textContent = LOGIN_TEXT.loginSaveFailed;
    }
  } catch (err) {
    if (LoginError) LoginError.textContent = LOGIN_TEXT.loginSaveFailed;
  }
}

function updateLoginTexts() {
  const accounts = Array.isArray(credentialsState.accounts)
    ? credentialsState.accounts
    : [];
  const hasAccounts = accounts.length > 0;
  if (LoginHint) {
    LoginHint.textContent = credentialsState.rejected
      ? LOGIN_TEXT.loginHintRejected
      : hasAccounts
        ? LOGIN_TEXT.loginAccountsHint
        : LOGIN_TEXT.loginHint;
  }
  if (LoginUsername && !LoginUsername.value && credentialsState.username) {
    LoginUsername.value = credentialsState.username;
  }
  if (LoginSubmit) {
    LoginSubmit.textContent = hasAccounts
      ? LOGIN_TEXT.loginSubmitAdd
      : LOGIN_TEXT.loginSubmit;
  }
  if (LoginDone) {
    LoginDone.textContent = LOGIN_TEXT.loginDone;
    LoginDone.classList.toggle(
      "hidden",
      !hasAccounts || credentialsState.screenOpen !== true
    );
  }
  renderLoginAccounts();
}

function applyCredentialsState(status) {
  if (!status || typeof status !== "object") return;
  const accounts = Array.isArray(status.accounts)
    ? status.accounts.map((name) => String(name || "")).filter(Boolean)
    : [];
  const active = String(status.active || status.username || "");
  // An older main only knows the single login: treat it as a list of one.
  if (status.saved === true && !accounts.length && active) accounts.push(active);
  credentialsState = {
    saved: accounts.length > 0 || status.saved === true,
    username: accounts.includes(active) ? active : accounts[0] || active,
    accounts,
    rejected: status.rejected === true,
    screenOpen: credentialsState.screenOpen === true,
  };
  if (!credentialsReady()) {
    // No login is saved: the login screen is the gate - nothing (and no scan)
    // starts until one is saved.
    credentialsState.screenOpen = false;
    startChoice = null;
    if (Kiosk.dataset.state !== "login") setState("login");
    else updateLoginTexts();
    return;
  }
  // A saved login exists: the kiosk signs in by itself. Whatever a refusal had
  // put on a cooldown may continue (see clearScanCooldowns).
  clearScanCooldowns();
  if (Kiosk.dataset.state === "login") {
    if (credentialsState.screenOpen) {
      // The admin is managing the saved logins on this screen: stay here while
      // the list follows the changes.
      updateLoginTexts();
      return;
    }
    startChoice = null;
    setState("start");
  }
}

// The admin opened the saved logins from the landing page: choose one or save a
// new one. While any login is saved this screen is optional - "Done" returns.
function openSavedLogins() {
  credentialsState.screenOpen = true;
  if (LoginError) LoginError.textContent = "";
  closeLoginKeyboard();
  setState("login");
}

function closeSavedLogins() {
  credentialsState.screenOpen = false;
  if (LoginError) LoginError.textContent = "";
  closeLoginKeyboard();
  if (!credentialsReady()) {
    updateLoginTexts();
    return;
  }
  startChoice = null;
  setState("start");
  void checkPendingScans();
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
      // The saved login is added to the list (or its password replaced) and
      // becomes the one the kiosk signs in with.
      applyCredentialsState({
        saved: true,
        username: result.username || username,
        accounts: Array.isArray(result.accounts)
          ? result.accounts
          : [result.username || username],
        active: result.active || result.username || username,
        rejected: false,
      });
      LoginPassword.value = "";
      closeLoginKeyboard();
      // The refused login is replaced by a usable one: the scan that hit the
      // refusal may continue (see clearScanCooldowns).
      clearScanCooldowns();
      if (credentialsState.screenOpen && credentialsReady()) {
        // The admin is adding logins from the saved-logins screen: the list
        // follows, the screen stays until "Done".
        updateLoginTexts();
      } else {
        // The landing page next: the customer picks the language and country
        // before the scan screen.
        credentialsState.screenOpen = false;
        startChoice = null;
        setState(credentialsReady() ? "start" : "login");
      }
    } else {
      LoginError.textContent = LOGIN_TEXT.loginSaveFailed;
    }
  } catch (err) {
    LoginError.textContent = LOGIN_TEXT.loginSaveFailed;
  } finally {
    LoginSubmit.disabled = false;
    LoginSubmit.textContent =
      credentialsState.accounts && credentialsState.accounts.length
        ? LOGIN_TEXT.loginSubmitAdd
        : LOGIN_TEXT.loginSubmit;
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
// The next blanc from the stack the admin loaded in Settings
// (docs/blanc-stack.md): the sheet on top of the kiosk's printer. The portal
// wizard fills the blanc box from the fields the visit starts with - the
// border.GFNumber control printed "Единен номер на полица:" right after
// "Серия:" - so the number the policy is issued under is the one typed here.
// Empty when no stack is loaded (or it is used up): the wizard then leaves the
// field to the portal exactly as before.
function nextPrinterBlanc() {
  try {
    if (typeof nextBlancNumber !== "function") return "";
    const next = nextBlancNumber();
    return next ? String(next) : "";
  } catch (err) {
    return "";
  }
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
    // it is tried again once the cooldown is over. Nothing claimed it, so it
    // stays queued in main - and the kiosk keeps its waiting screen until then.
    // Dropping back to "place your document on the scanner" invited a second
    // scan of the same paper (which the cooldown refused too), so the flow
    // looked like it had started over. The 4 s poll picks the scan up again the
    // moment the cooldown is over.
    klog(`scan ${scan.id || scan.name || ""}: waiting out its retry cooldown.`);
    if (Kiosk.dataset.state !== "processing") {
      setState("processing", kioskText("portalTitle"), kioskText("portalHint"));
    }
    return;
  }
  const choice = startChoice;
  const epoch = flowEpoch;
  busy = true;
  try {
    const scanWarnings = Array.isArray(scan.warnings) ? scan.warnings : [];
    if (scan.unreadable === true) {
      klog(`scan ${scan.id || scan.name || ""}: unreadable`);
      const detail = kioskWarningDetails(scanWarnings);
      setState("error", kioskText("unreadableTitle"), kioskText("unreadableHint"),
        detail.length ? detail : kioskText("unreadableDetail"));
      return;
    }
    // A plate the OCR read differently from the certificate's QR code is not a
    // stop: the scan record already carries the QR plate and the field stays
    // outlined as suspicious for the customer to check. Every other warning
    // (the image could not be decoded, was not straightened, ...) still needs
    // an employee.
    const blockingWarnings = scanWarnings.filter(
      (warning) => !warning || warning.code !== "plate-mismatch"
    );
    if (blockingWarnings.length > 0) {
      // A scan the image decoder could not open, or one that was not
      // straightened, must not be issued unattended.
      klog(
        `scan ${scan.id || scan.name || ""}: employee check needed (${blockingWarnings
          .map((warning) => (warning && warning.code) || String(warning || ""))
          .join(", ")})`
      );
      setState("error", kioskText("warningTitle"), kioskText("warningHint"),
        kioskWarningDetails(blockingWarnings));
      return;
    }
    // The document is read; the portal is opened now and its first page loaded
    // before the view is put over the kiosk window (attachOnReady): the reading
    // screen says "Preparing your form…" until the view takes over with its
    // preparing cover, so the hand-over never shows an empty page.
    setState("processing", kioskText("portalTitle"), kioskText("portalHint"));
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
      if (epoch !== flowEpoch) {
        // The customer cancelled while the scan was being claimed: main has
        // already dismissed it and the kiosk has started over.
        klog(`scan ${scan.id}: cancelled while claiming.`);
        return;
      }
      if (!claim || !claim.ok) {
        klog(`scan ${scan.id}: claim refused.`);
        setState("error", kioskText("errorTitle"), kioskText("errorHint"),
          String((claim && claim.error) || kioskText("claimRefusedDetail")));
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
    const printerBlanc = nextPrinterBlanc();
    if (printerBlanc) {
      klog(`visit ${visitId}: the blanc ${printerBlanc} comes from the printer's stack.`);
    }
    let started = null;
    try {
      started = await window.bridge.BulinsOpen({
        mode: "walkin",
        visitId,
        branch,
        paymentType: "Cash",
        source: "scan",
        scanId: scan.id || "",
        // The next blanc from the printer's stack wins over anything the
        // certificate read: only the administrator can see which sheet is on
        // top of the printer.
        fields: {
          ...(scan.fields || {}),
          ...(printerBlanc ? { BlancNumber: printerBlanc } : {}),
        },
        // What the certificate itself read stays the scan's own fields: the
        // blanc came from Settings, not from the paper, so the wizard must not
        // badge it as scanned.
        scanFields: scan.fields || {},
        // The sheet on top of the kiosk's printer is authoritative: its blanc
        // replaces a number the portal may have prefilled in the field after
        // "Серия:" ("Единен номер на полица:").
        overwriteFields: printerBlanc ? ["BlancNumber"] : [],
        suspicious: scan.suspicious || [],
        translations: scan.translations,
        conflicts: scan.conflicts,
        warnings: scanWarningList(scan),
        scanFile: scan.file,
        labels: kioskBulinsLabels(),
        autonomous: true,
        autoLang: choice.lang,
        autoCountry: choice.country,
      });
    } catch (err) {
      started = { ok: false, error: String((err && err.message) || err) };
    }
    if (epoch !== flowEpoch) {
      // Cancelled while the portal was opening: main closed the visit.
      klog(`visit ${visitId}: cancelled while the portal was opening.`);
      return;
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
      setState("error", kioskText("errorTitle"), kioskText("errorHint"),
        String((started && started.error) || kioskText("portalOpenFailedDetail")));
    }
  } catch (err) {
    // An unexpected failure must land on the error screen with its real
    // message, never leave the kiosk stuck on the loading screen.
    klog(`scan ${(scan && (scan.id || scan.name)) || ""}: unexpected error: ${String(err)}`);
    if (epoch === flowEpoch) {
      visit = null;
      if (scan && scan.id) scanCooldowns.set(String(scan.id), Date.now());
      setState("error", kioskText("errorTitle"), kioskText("errorHint"),
        String((err && (err.stack || err.message)) || err));
    }
  } finally {
    // A cancelled flow already dropped `busy` (resetKioskFlow); a new scan may
    // be running by now, so a stale claim must not clear its busy flag.
    if (epoch === flowEpoch) busy = false;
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
  if (context.reason === "kiosk-cancelled") {
    // The customer cancelled the whole process (from the wizard's own cancel
    // button): back to the landing page for the next customer.
    klog("visit cancelled by the customer; starting over.");
    resetKioskFlow();
    return;
  }
  if (context.reason === "login-failed" || context.reason === "login-required") {
    // Bulins refused the saved login (or there was none at all). While a login
    // is saved the kiosk never asks for a manual one: main has already moved on
    // to the next saved login (it sends the credentials change too), so the next
    // visit signs in by itself; the scan stays in the queue with a short
    // cooldown so it is not retried in a tight loop. Only with no saved login at
    // all does the login screen (the gate) come up.
    const hadLogin = credentialsReady();
    if (context.reason === "login-required" && !hadLogin) {
      credentialsState = { ...credentialsState, saved: false, rejected: false };
    } else {
      credentialsState = { ...credentialsState, rejected: context.reason === "login-failed" };
    }
    if (context.scanId) scanCooldowns.set(String(context.scanId), Date.now());
    if (credentialsReady()) {
      setState("error", kioskText("errorTitle"), kioskText("errorHint"),
        kioskText(context.reason === "login-failed" ? "loginFailedDetail" : "loginRequiredDetail"));
    } else {
      credentialsState.screenOpen = false;
      setState("login");
    }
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
        warnings: Array.isArray(context.warnings) ? context.warnings : [],
        nonTurk: context.nonTurk === true,
        paymentType: context.paymentType === "Card" ? "Card" : "Cash",
        errors: Array.isArray(context.errors) ? context.errors : [],
        issued: context.issued === true,
        // Marks the hand-off as the kiosk's: the auto-save form takes the next
        // blanc from the printer's stack only for this visit (a worker's own
        // walk-in never touches the stack - see docs/blanc-stack.md).
        autonomous: true,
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
    // The Done screen first says the documents are being printed; it becomes
    // the "insurance issued, thank you" screen when main reports both paper
    // copies settled (see handlePrintSettled), and the landing page follows a
    // few seconds later.
    doneVisitId = String(context.visitId || "");
    donePrinted = false;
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
  const ended = kioskText("visitEndedDetail").replace(
    "{reason}",
    String(context.reason || "?")
  );
  const details = kioskErrorDetails(context.errors);
  details.push(ended);
  setState("error", kioskText("errorTitle"), kioskText("errorHint"), details);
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
    const queued = Array.isArray(scans)
      ? scans.filter((scan) => scan && scan.id)
      : [];
    const next = queued.find((scan) => !scanCooldownActive(scan.id));
    if (!next) {
      // Nothing to start this moment. A scan that is still queued (waiting out
      // its retry cooldown) and a document the OCR is reading right now are both
      // a scan in hand: the waiting screen stays up and this poll picks it up
      // again, instead of falling back to "place your document on the scanner"
      // over a document that was just scanned.
      const waiting = queued.length > 0 || scanReading();
      if (waiting && Kiosk.dataset.state === "idle" && !visit && !busy) {
        // The scan screen would ask for a document that is already in the
        // queue: wait for it here instead (the poll starts it when the
        // cooldown is over).
        klog("queued scan is waiting out its retry cooldown; waiting screen on");
        setState("processing", kioskText("portalTitle"), kioskText("portalHint"));
        return;
      }
      if (
        !waiting &&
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
  const current = visit;
  if (!current) return;
  if (Date.now() - (current.startedAt || 0) < 5000) return;
  if (!window.bridge || typeof window.bridge.BulinsGetState !== "function") return;
  // The answer describes the visit that was open when the question was asked.
  // If that visit was cancelled (or another one started) while main was
  // answering, the answer must not touch the screen the next customer is on -
  // that turned a cancelled visit into the "ask an employee" screen.
  const epoch = flowEpoch;
  try {
    const state = await window.bridge.BulinsGetState();
    if (visit !== current || epoch !== flowEpoch) return;
    if (!state || state.open) return;
    klog("visit reconciled: main reports the portal view closed");
    visit = null;
    if (state.completed === true) {
      // The same Done screen as a reported close: it waits for the visit's
      // paper copies and then thanks the customer.
      doneVisitId = String(current.visitId || "");
      donePrinted = false;
      setState("done");
    } else {
      const details = kioskErrorDetails(
        state.errors,
        kioskText("visitEndedDetail").replace("{reason}", "portal-closed")
      );
      setState("error", kioskText("errorTitle"), kioskText("errorHint"), details);
    }
  } catch (err) {}
}

function initKiosk() {
  if (!Kiosk) return;
  // The kiosk is admin-only: with a non-admin account signed in on this
  // computer the page stays inert (main closes its window too).
  if (typeof getRole === "function" && getRole() !== "1") return;
  IdleTitle.textContent = kioskText("idleTitle");
  IdleHint.textContent = kioskText("idleHint");
  if (ScanStartButton) ScanStartButton.textContent = kioskText("scanStart");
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
  if (StartLangBg) {
    StartLangBg.addEventListener("click", () => chooseLandingLang("bg"));
  }
  if (StartCountrySearch) {
    // The list is ~200 rows with a flag each: redraw it once the typing pauses.
    let startCountrySearchTimer = null;
    StartCountrySearch.addEventListener("input", () => {
      if (startCountrySearchTimer) clearTimeout(startCountrySearchTimer);
      startCountrySearchTimer = setTimeout(() => {
        startCountrySearchTimer = null;
        renderStartCountries();
      }, 120);
    });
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
  // The kiosk's own scan button: the customer puts the document on the flatbed
  // and taps it; main scans one page at 200 dpi into Desktop\Scans, where the
  // scan watcher reads it like any other scan.
  if (ScanStartButton) {
    ScanStartButton.addEventListener("click", () => void startScanning());
  }
  // Cancel and start over: the corner button asks first, in the customer's
  // language, and only confirms when "Yes" is tapped.
  if (CancelButton) {
    CancelButton.addEventListener("click", () => {
      if (cancelAvailable()) openCancelConfirm();
    });
  }
  if (CancelKeep) {
    CancelKeep.addEventListener("click", () => closeCancelConfirm());
  }
  if (CancelYes) {
    CancelYes.addEventListener("click", () => void cancelWholeProcess());
  }
  if (CancelConfirm) {
    CancelConfirm.addEventListener("click", (event) => {
      if (event && event.target === CancelConfirm) closeCancelConfirm();
    });
  }

  const bridge = window.bridge || {};
  if (typeof bridge.OnScanProcessing === "function") {
    bridge.OnScanProcessing(() => {
      if (!visit && startChoice && Kiosk.dataset.state !== "login") {
        // The OCR is reading a document right now: it is a scan in hand until
        // its ScanCaptured answer comes back (see scanReading).
        scanReadingAt = Date.now();
        setState("processing");
      }
    });
  }
  if (typeof bridge.OnScanActivity === "function") {
    bridge.OnScanActivity((info) => applyScanActivity(info));
  }
  if (typeof bridge.OnScanCaptured === "function") {
    bridge.OnScanCaptured((scan) => {
      // The read is over (read, unreadable or failed): its answer is in hand.
      scanReadingAt = 0;
      // A capture is a document just read: the customer has put the paper on
      // the scanner (again). A wait a failed visit had set for this very scan
      // is over now, so the same paper scanned again is taken up at once
      // instead of sitting out the 90 s retry cooldown on the preparing screen.
      if (scan && scan.id) scanCooldowns.delete(String(scan.id));
      void handleScan(scan);
    });
  }
  if (typeof bridge.OnBulinsClosed === "function") {
    bridge.OnBulinsClosed((context) => handleBulinsClosed(context));
  }
  // The Done screen turns into the thank-you screen when main reports the
  // visit's two paper copies settled (printed, skipped or failed).
  if (typeof bridge.OnAutonomousPrintSettled === "function") {
    bridge.OnAutonomousPrintSettled((info) => handlePrintSettled(info));
  }
  // The kiosk's own Bulins logins: the login screen first, when none is saved;
  // the saved-logins screen lists the saved logins (tap one to choose it) and
  // saves a new user + password.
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
  if (LoginDone) {
    LoginDone.addEventListener("click", () => closeSavedLogins());
  }
  // The landing page's quiet corner button: the admin's way to the saved logins
  // (choose one or save a new one) without leaving the kiosk screen.
  if (StartLogins) {
    StartLogins.addEventListener("click", () => openSavedLogins());
  }
  if (typeof bridge.AutonomousCredentialsStatus === "function") {
    bridge
      .AutonomousCredentialsStatus()
      .then(applyCredentialsState)
      .catch(() => {});
  } else {
    // A build without the kiosk login: behave as if one was saved.
    credentialsState = {
      saved: true,
      username: "",
      accounts: [],
      rejected: false,
      screenOpen: false,
    };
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
    // A "scanning now" that was never ended (a lost activity message) must not
    // stay up for ever: fall back to the invitation.
    if (state === "idle" && scannerBusy && Date.now() - scannerBusyAt >= SCANNER_BUSY_TIMEOUT_MS) {
      scannerBusy = false;
      scannerBusyAt = 0;
      renderIdleScreen();
    }
    if (state === "idle" || state === "processing") void checkPendingScans();
  }, 4000);
}

initKiosk();
