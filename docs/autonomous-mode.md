# Autonomous mode (kiosk on a second monitor)

Autonomous mode is an admin-only, per-computer switch (Settings tab) that lets
an ordinary walk-in insurance be completed **by the customer alone** at a touch
screen on a second monitor: a scan in `Desktop\Scans` shows a loading animation,
the Bulins portal opens over the kiosk window in a dark, touch-friendly wizard
filled from the OCR, the customer confirms or corrects the details and navigates
with big Back / Next / Issue buttons, and the policy is printed and saved with
no worker involved.

It reuses the whole existing walk-in pipeline (scans, the Bulins portal fill
pass, the saved-page downloads and print watch, the auto-save form); the only
new automation is that nothing waits for a worker any more.

## Turning it on (admins only)

The **Settings** tab shows an **Autonomous mode** card to admins only
(`userRole === "1"`):

* a **switch** - `AutonomousSetEnabled` to main;
* a **monitor picker** - *Automatic (second monitor)* plus every screen main
  reports (`AutonomousDisplays`); the choice goes through `AutonomousSetDisplay`.

Main owns the state: `userData/autonomous-settings.json` (`{ enabled,
displayId }`, read/written by `src/autonomous.js`). The renderer mirrors
`enabled` / `displayId` in `localStorage` (`autonomousMode`,
`autonomousDisplay`, `renderer/common.js`) because the dashboard and the kiosk
page check `isAutonomousModeEnabled()` synchronously. On every dashboard load
`syncAutonomousMode()` reads main's state, mirrors it - for admins only - and
calls `AutonomousEnsure` so a mode left on from the last run re-opens its kiosk
after login (the kiosk needs the logged-in session).

The kiosk is **gated to admin accounts** at every layer:

* `isAutonomousModeEnabled()` is false unless `getRole() === "1"`, so a worker's
  dashboard and the kiosk page never hand a scan to a kiosk.
* `syncAutonomousMode()` tells main the session's role via `AutonomousSetAdmin`
  (admin or not). Main keeps `autonomousAdmin` in memory, opens the kiosk only
  while it is true (`EnsureAutonomousWindow`), and refuses
  `AutonomousSetEnabled`, `AutonomousSetDisplay` and `AutonomousEnsure` for a
  non-admin session.
* A worker signing in closes an open kiosk at once (`AutonomousSetAdmin(false)`);
  signing out (`LoadPage` to the login page) also drops the admin flag and closes
  the kiosk. The per-computer `enabled` setting is kept, so the next admin
  sign-in re-opens the kiosk.

* **Automatic** picks the first non-primary display (the second monitor); it
  falls back to the primary one when only one screen is attached. A chosen
  screen wins while it is attached; when it disappears, Automatic applies
  again (`pickAutonomousDisplay` in `src/autonomous.js`).
* **Closing the kiosk window by hand** turns the mode off (`closed` handler in
  `EnsureAutonomousWindow`) and broadcasts `AutonomousSettingsChanged`, so the
  Settings switch follows. A visit the kiosk was hosting ends with the window
  too (`EndAutonomousVisit`, the same helper the mode-off switch uses): the
  portal view closes and the scan goes back to the waiting queue. Without it the
  stale visit kept `bulins.isOpen` true and its scan `active`, so the claim of
  every later scan was refused - the kiosk showed its "ask an employee" screen
  and returned to the landing page. Quitting the app does not count as closing
  by hand.

## The kiosk's Bulins login

The kiosk signs in to the Bulins site with its **own saved login**, separate
from the workers' 12-hour login (`docs/bulins-flow.md`):

* **First launch** (and any time the login is deleted in Settings or refused by
  the portal) the kiosk shows a **login screen**: username and password, with a
  bottom-half on-screen keyboard (letters, digits/symbols, Shift) for the touch
  screen - a physical keyboard works too. Nothing starts until it is saved: a
  scan that arrives meanwhile simply stays in main's queue.
* **It never expires.** `AutonomousCredentialStore` (`src/autonomousCredentials.js`)
  keeps the pair encrypted with `safeStorage` (Windows DPAPI) in
  `userData/autonomous-credentials.json`; no TTL, no 12-hour window. It persists
  across app restarts and machine starts until the admin deletes it.
* **Used for the portal.** For an `autonomous: true` visit `BulinsController`
  reads this pair instead of the worker's store (`isAutonomousVisit()`):
  auto-login on the portal's login page sends it, and the visit's portal cookies
  are kept far ahead (`keepAutonomousLoginCookies`, a year) so the portal stays
  signed in - the worker's 12-hour window is neither read nor touched. A manual
  portal login is never stored for an autonomous visit.
* **The form opens after the login.** The portal's login returns to its own menu
  (`…/ims/home/index.isc`), not to the border-insurance form the visit was opened
  for: a worker clicks the portal's menu entry, the kiosk customer has no portal
  chrome to click. So the moment an automatic login is accepted and the portal
  lands anywhere other than a form step (`/ims/tpl/…`), the visit opens the
  border form itself (`openAutonomousForm`, bounded so a refused login cannot
  loop). A worker's visit is untouched - the worker keeps the portal they know,
  menu included.
* **Refused login.** If Bulins returns to its login page after the automatic
  attempt the visit closes (`close("login-failed")`): the kiosk shows its login
  screen again with "Bulins refused the saved login" and the scan goes back to
  the waiting queue. The saved pair is **not** deleted by that - only the
  Settings button deletes it.
* **Delete in Settings** (admins only): the Autonomous card shows the saved
  username (`AutonomousCredentialsStatus`) and a **Delete saved login** button
  (`AutonomousCredentialsDelete`). Deleting also removes the portal's session
  cookies, so the kiosk's next visit really asks for the login again
  (`AutonomousCredentialsChanged` redraws the Settings card and puts the kiosk
  back on its login screen).

## The kiosk window

`EnsureAutonomousWindow()` in `src/main.js` creates the kiosk window as an
ordinary **framed** `BrowserWindow` that opens **full screen on the resolved
display** (the second monitor by default): it is placed on that display's
bounds first, shown, and only then made full screen, so it cannot land on the
primary monitor by mistake. It loads `renderer/Autonomous/Autonomous.html` with
the ordinary preload and API flags. A scan opened for the kiosk is drawn on this
window, not on the admin's app window (`BulinsHostWindow`).

**F12** toggles the kiosk between full screen and a normal framed window filling
the display's work area. Full screen hides the title bar, so the customer cannot
close the kiosk; in window mode the title bar is there so the admin can **drag
the kiosk to any monitor** (and resize or minimise it). Entering full screen
fills the monitor the window is on at that moment - wherever the admin dragged
it - and leaving it fills that monitor's work area. F12 is handled on the kiosk
page itself *and* on the embedded Bulins `WebContentsView` (`BulinsController`
calls `onToggleFullScreen` only on an autonomous visit), because the portal
covers the kiosk page. F12 never opens DevTools there and never turns the mode
off.

**The screen is remembered.** When the kiosk is dragged to another monitor in
window mode (its `moved` event, debounced), that display becomes the kiosk's
own: `displayId` is saved and `AutonomousSettingsChanged` updates the Settings
picker. "Automatic" stays automatic while the window sits on the screen
Automatic already means. Picking a screen in Settings always moves the kiosk
there at once, full screen or not.

**Monitors plugged in or out** (`display-added/removed/metrics-changed`): a
full-screen kiosk moves to the display it belongs on (leaving and re-entering
full screen only when it really is somewhere else, so display events do not
make it flicker); with "Automatic", a newly attached second monitor is used at
once; a windowed kiosk is only rescued when the monitor it was on is gone - the
admin's own placement is otherwise left alone.

## The customer's flow

`renderer/Autonomous/Autonomous.js` drives the screens around the portal view:

| State | What the customer sees |
| --- | --- |
| **login** | the kiosk's own Bulins login, asked the first time (and after it is deleted in Settings or refused by the portal) - see "The kiosk's Bulins login" |
| **start** | the landing page: the language (**Türkçe** / **English** / **Български**) and the country - the ISO list **without the EU member states and Kosovo**, with flags, **Turkey first and selected by default**, filterable by name (with its own X) - in the chosen language. **Continue** (`Devam` / `Continue` / `Продължи`) switches to the scan screen; nothing (and no queued scan) starts while the landing page is up |
| **idle** | "Place your document on the scanner" (in the chosen language) with an animated scanner |
| **scanning** | the same scan screen turns to "Scanning now" (in the chosen language) with a faster beam while the scanner is writing a new file (`onActivity` -> `ScanActivity`: a new or replaced file that has not settled yet); the invitation comes back if the file is removed and the **processing** screen takes over when the read starts |
| **processing** | "Reading your document…" with the reading animation - a sheet of paper with its printed lines, a reading beam sweeping down over it and the lines lighting up one after the other - shown the moment `ScanWatcher` starts reading (`onBegin` -> `ScanProcessing`) and while the scan is claimed (`ScansTouchPending`); once the document is read the screen says "Preparing your form…" (`portalTitle` / `portalHint`) while the portal is opened |
| **visit** | the Bulins portal, in the touch wizard (below) - it covers the kiosk page |
| **done / error** | "Done" (policy printed) or "ask an employee"; back to the landing page after a few seconds, so the next customer chooses their own language and country |

**Cancel & start over.** The customer can abandon the whole process and go back
to the landing page at any time - after confirming. On the kiosk page a quiet
corner button (shown on the scan screen, the reading screen and the error
screen) opens its own dark confirmation card ("Start over?" / "No, continue" /
"Yes, start over", in the chosen language); during a visit the portal view covers
the page, so the touch wizard's header carries the same cancel button and draws
the same confirmation inside its shadow root (it is hidden once the policy is
issued). Confirming calls `AutonomousCancel` (`src/main.js`): the portal view
closes with the `kiosk-cancelled` reason, the scan the kiosk was working on is
dismissed (the file stays in `Scans`, its dismissal marker keeps the watcher and
every queue from opening it again), a scan the watcher is reading right now is
dropped when its read finishes, every scan waiting for the kiosk is dismissed
with the process, and the kiosk page returns to its landing page (`start`). Work
already under way (a scan claim, the portal opening, the visit reconciler) is
abandoned by an epoch counter in the kiosk page, so it cannot land on the next
customer's screen: `reconcileVisit` remembers the visit it asked about (and the
epoch) before its `BulinsGetState` call and drops the answer when the visit was
cancelled meanwhile - that late "the portal view is closed" answer used to turn
a cancelled visit into the "ask an employee" error screen.

**The scanned certificate is printed silently.** The kiosk has no worker to
press the blue Print button in the scan window, so when the visit opens
(`BulinsOpen` with `autonomous: true`) `PrintAutonomousScan` prints the scan's
own paper copy for them: the picture `PrepareScanPicture` made with `ScanPreview`
- the page turned upright, the way up from the QR code (or the OCR vote), and
cropped to the certificate's blue outline (a picture with no outline found is
printed as it is) - sent to the printer silently through
`printImageDataUrl`. The print window is created hidden and never shown, so no
window pops up in front of the kiosk. One copy per scan: a visit retried after a
failed portal open does not print the paper again. No scan side window opens over
the admin's screen.

The landing page's language and country are kept for the visit and sent with
`BulinsOpen` (`autoLang`, `autoCountry`); the injected wizard goes straight to
the customer's form with them (see "The touch wizard over the portal" below).

A scan goes to the kiosk **only** while the kiosk window is open: `SetupScans`
in `src/main.js` sends `ScanProcessing` / `ScanCaptured` to the kiosk instead of
the dashboard, and the dashboard's own scan handlers return early when
`isAutonomousModeEnabled()` (so no second form is opened). The scanner writing a
file is sent too (`onActivity` -> `ScanActivity`, one signal when a new or
replaced file appears and one when it settles or is removed), so the kiosk's
scan screen shows "Scanning now" while the scanner works, before the read's
`ScanProcessing` takes over. The visit starts
exactly like the dashboard's scanned walk-in
(`WorkPage.startScannedWalkIn`): claim the scan via `ScansTouchPending`, clear
the hand-off keys, store `bulinsVisitId` / `desktopPdfWatchSinceMs`, then
`BulinsOpen({ mode: "walkin", source: "scan", scanId, fields, suspicious,
translations, conflicts, scanFile, labels, autonomous: true })`. The branch
walk-in pricing is loaded in the background for the saved-page banner
(`BulinsSetPricing`).

An unreadable scan or a portal that cannot open shows the error screen; the
scan stays queued in main for the normal worker flow.
## The touch wizard over the portal (A+)

The portal stays underneath, untouched: its own validation, postbacks and
issuing still run. When `PAYLOAD.autonomous` is true, the injected script
(`OVERLAY_SCRIPT` in `src/bulinsFields.js`) renders **our** wizard in the
overlay's shadow root instead of the worker's bars and arrows:

* **Dark touch shell** (`#autoShell`, app colour tokens): header with the step
  name (language / country / guessed portal step: client / vehicle / policy),
  a TR / EN / BG switch, a **Cancel** button (with its own confirmation card -
  see "Cancel & start over" above; hidden once the policy is issued), the field
  cards, and the Back / Next bar. The whole wizard is **one scrolling page**
  (`#autoScroll`, `.auto-scroll`): the header scrolls away with the cards and
  the step buttons are the last thing on the page - in normal flow, never a
  pinned (`sticky` / `fixed`) bar over the cards. Only the overlays - the
  spinner veil, the cancel confirmation, the picker and the calendar sheets -
  sit on the fixed shell itself, so they always cover the whole screen; a new
  screen of the wizard starts at the top of the page. Its scroll areas use the
  same thin rounded scrollbar pills as the employee app (`renderer/app.css`).
* **Language and country first, on the kiosk landing page**: the customer picks
  the country from the **ISO country list without the EU member states and
  Kosovo** (`START_COUNTRY_CODES` minus `START_COUNTRY_EXCLUDED`; the portal
  wizard's own list is untouched) - **Turkey is first and
  selected by default**, every other country follows alphabetically, every name
  is localized in the chosen language, each carries
  its flag, and an input on top filters the list by name (with its own X to
  clear) - and the language (**Türkçe**, **English** or **Български**) before the scan screen
  (see "The customer's flow"). The choice travels with the visit
  (`autoLang` / `autoCountry` in the payload): the wizard goes **straight to the
  form** in that language, the portal's own country option is matched and written
  into its select (the portal's country picker is not asked again in the field
  list), and unless the chosen country is Turkey the office's **non-Turk tax is
  applied automatically** - it is not shown as a customer toggle. Both choices
  are kept for the whole visit (sessionStorage) and the next portal page goes
  straight to the form.
* **The wizard's own language + country screens remain as a fallback**: a visit
  that arrives without the landing choice (a caller that does not send
  `autoLang` / `autoCountry`) still starts with the language choice - **Türkçe**,
  **English** or **Български** - then the same country list, with a TR / EN / BG
  switch in the header that changes the language at any time.
* **Proxied controls**: for each visible portal control the customer gets a big
  touch control - text/number inputs and textareas (`input.auto-input`),
  `<select>` as a large picker (`button.auto-pick` + bottom-sheet list cloned
  from the portal's own options), checkboxes as large toggle rows. The picker
  and the calendar sheets (`auto-pick-box`) sit **inside the shell** as
  `position: absolute` overlays of the fixed full-screen shell, with the panel
  capped at the box's own height (`max-height: 100%`) and a 16px margin on every
  side - never `position: fixed` / `vh` units of their own, which the portal
  page's own document (a zoom, a scroll) could push below the visible screen so
  the bottom of the list was cut off. The list scrolls (`flex: 1 1 auto;
  min-height: 0`) and opens scrolled to the option the portal already has. A
  **date field** (the contract's start/end, the first-registration date, the ДКН dates)
  also gets a 📅 calendar button beside the input: it opens the wizard's own
  dark calendar (Monday first, month arrows, Today / Clear) and writes the
  picked day into both the wizard's field and the portal's input in the
  portal's format (dd.mm.yyyy) - the portal's own calendar is hidden under the
  wizard shell. Pickers with
  more than 20 options get a filter input on top (with its own clear X); short
  lists stay scroll-only. A select whose options are filled in later by the
  portal (the Model list after Make changes) is re-read when its options or its
  element are replaced, and shows a "Choose make first" hint while it is still
  empty. The portal's Bulgarian field labels are replaced with Turkish / English /
  Bulgarian equivalents (by the control's stable portal name or the app's target key,
  including the declaration / GGO checkboxes). Every text input has a large **✕** on its left
  side (outside the field) that clears both the wizard input and the portal's
  input. Edits are written straight into the real portal input and dispatched
  as `input` / `change`, marked `data-insurance-worker-edited="1"` (so a later
  fill pass never overwrites them) and queued as the visit's remembered edits.
  Picking an option sets the portal's `selectedIndex` and fires its own change
  events.
* **The dropdown options are translated too**: the portal's option texts are
  Bulgarian (Turkish on some pages), so the customer would read `Бял` /
  `Черен - перла` / `Тонаж` / `--- изберете ---` whatever language the wizard
  speaks. `AUTO_OPTION_ROWS` (the exact options) and `AUTO_OPTION_WORDS` (the
  word table, numbers and units pass through) in the injected script translate
  the **whole list**, not just the chosen option: the picker list and the chosen
  option follow the language switch, an option built from known words is
  translated word by word (`ЧЕРЕН - ПЕРЛА` -> `Siyah İnci`, `Търговски цели` ->
  `Commercial use`, `Превоз на товари` -> `Freight transport`), and the vehicle
  type by volume / tonnage / seats bands are built from their class, numbers
  and unit (`Леки автомобили от 1201 см3 до 1500 см3` -> `Passenger cars from
  1201 to 1500 cm³`, `1201 - 1500 cm³ arası otomobil`; `Автобуси до 22 места` ->
  `Buses up to 22 seats`, `22 koltuğa kadar otobüs`). The make and model lists
  are proper names: a Cyrillic brand (`АУДИ`, `МЕРЦЕДЕС`) is shown in Latin
  when English or Turkish is chosen, and the portal's own `Друга марка` /
  `Друг модел` option is translated (`Other brand` / `Other model`). Anything
  the wizard does not know (an unknown wording, a model) stays exactly as the
  portal wrote it. The country list keeps its own ISO names. The payload
  (`Товароносимост = F.1 - G (кг)`) and the vehicle's `IsRightWheel` box are
  labelled by the wizard as well (`Товароносимост (F.1 - G, kg)` / `Payload
  capacity (F.1 - G, kg)`, `Дясно управление (волан отдясно)` / `Right-hand
  drive (steering wheel on the right)`), never by the portal's Bulgarian label
  or the bare control name.
* **Make and model default to "Another (I'll type it in myself)"**: their
  pickers carry that entry first (`AUTO_OTHER_KEYS`, `autoText("chooseOther")`)
  and show it while the portal's select is still on its `-` placeholder, so the
  customer types the make / model in the Other brand / Other model box instead
  of scrolling the portal's list (which stays one tap away). Picking the entry
  selects the portal's own "other" option when its list has one and otherwise
  leaves the list on its placeholder.
* **The alarm and the immobilizer are never asked**: their cards are not drawn
  (`autoSkipControl`) and both are kept at **Да** (`autoForceYes`) - the portal
  opens them on Да or on nothing, and a value the portal left as Не is put to Да.
  The number of remote controls (`Бр. дистанционни управления`) is hidden the
  same way and left exactly as the portal shows it. The key counts (`Бр.
  оригинални ключове` and `Бр. ключове дубликати`) are hidden too: the original
  keys are set to **2** and the duplicates are left **empty** - or **0** when
  the portal marks that field required, so its own validation passes
  (`autoForceKeys`). The worker's own overlay still fills and defaults these
  fields.
* **A missing required field is named instead of the portal's bare alert**: the
  portal's validation message `Полето е задължително.` says nothing about which
  field it means. The wizard checks the required fields the portal marks
  (`required` / `aria-required`, `data-val-required`, `validate="required"`, or
  its own validator next to the control) when **Next / Next step** is pressed,
  outlines their cards in red, scrolls the first one into view and shows a
  notice line above the step buttons naming them in the customer's language
  ("Declaration is required" / `Декларацията е задължително поле`, up to three
  names). The portal's own `window.alert` with a required message is caught the
  same way (no blocking native box), and a validator the portal leaves visible
  in the page is read on the next sync - the notice always names the field, and
  clears itself once the value is in.
* **Native typing**: there is no hand-made on-screen keyboard. The inputs stay
  real, native inputs (numeric/date-like fields ask for `inputmode="numeric"`),
  so the Windows touch keyboard types into them directly.
* **Modern page buttons**: big `← Back` / `Next →` buttons click the portal's
  own arrows (`activateNav`). On the page that carries the portal's save
  control (`findSaveTarget` - save words in Bulgarian/Turkish/English or a
  submit control, never the login button) a dark-blue **Next step** button
  replaces Next (it still clicks the portal's save control).
* **The overlay never flashes the portal**: the view's own unpainted
  background is dark for an autonomous visit (`WebContentsView.setBackgroundColor`),
  clicking portal Next/Next step puts a dark veil over the shell while the
  postback runs (a same-document step swap removes it once the new fields are
  drawn), and the view preload (`renderer/bulinsViewPreload.js`) asks
  main synchronously whether this visit is the kiosk's (`BulinsViewAutonomous`).
  If so it hides the portal's own scrollbars (`html, body { overflow: hidden }`
  inline + `scrollbar-width: none`), paints the page dark and puts a dark
  full-screen cover at the very first paint of every portal page. The overlay
  shell sits above that cover, so moving between portal pages never shows the
  real Bulins page or a white frame.
* **No flash between steps, and values before the cards**: every portal page is
  injected twice (dom-ready with `ready: false`, then did-finish-load with
  `ready: true`). While the page is not ready the shell keeps its dark veil and
  a spinner ("Preparing…", `#autoBusy`) up, so the empty cards of the first
  injection are never shown. The visit's values are typed into the portal BEFORE
  the step's cards are drawn (also on a same-document step swap), so the first
  paint of a step already holds them and the navigation veil comes off only when
  nothing is still waiting.
  - The document's own `document.readyState` is what makes a run the ready
    pass: a side pass that lands while the page is still building (the branch
    tariff right after the visit opened, a new error, the saved page) is forced
    back to the not-ready form, so it cannot lift the preparing veil or draw the
    half-built form.
  - Those side passes wait for the finished page altogether
    (`overlayRefreshAllowed` in `src/bulins.js`, `pageLoaded` from
    `did-finish-load` / `dom-ready` / `did-navigate` / `did-fail-load`): every
    one of them re-injects the whole wizard, and doing that mid-load tore the
    preparing screen down and rebuilt it a few times. The finished page's own
    injection carries the same fresh payload.
* **Smooth hand-over from the reading screen to the form**:
  - The portal view is put over the kiosk window only when its first page is
    ready to be drawn (`attachOnReady` in `src/bulins.js`, on `dom-ready`); the
    kiosk page keeps showing its own "Preparing your form…" screen while the
    portal answers (a view that is already showing this visit's own portal form
    step - a resumed visit - attaches at once; a reused view left on the
    previous visit's page is not shown, it waits for the new document's
    dom-ready; a 4 s fallback attaches it anyway and the load watchdog ends a
    visit that never loads).
  - Every portal page's very first paint is a dark preparing cover with a
    spinner and the same "Preparing…" words in the kiosk's language (the view
    preload asks main: `BulinsViewPreparing` -> `autonomousPreparingLabel()`),
    so the time before the wizard script can run is never an empty dark page.
  - A portal page with no controls at all - the menu / redirect hop after the
    automatic login, before the visit opens the border form - keeps the dark veil
    and spinner (`auto-waiting`, `state.noControlsSince`) instead of drawing an
    empty form; a page that stays control-less for 4 s falls back to the normal
    empty-page card, so a visit can never hide behind the spinner for ever.
  - The wizard's header (step name, language switches, Cancel) sits above the
    veil and the spinner (`.auto-top` z-index), so the header stays readable and
    Cancel always works while a page loads; the step buttons stay hidden until
    the page is ready.
* **An empty field that still needs a value pulses its border**: when the fill
  pass still has a value on its way (the model list loading after the make, a
  control the portal draws late) or when the field is empty and the portal marks
  it required / the visit holds a value for it that never arrived, the card
  carries `auto-awaiting` (and `aria-busy="true"`): the input's / picker's border
  pulses (`.auto-await-border`). Tapping into the field pauses the pulse
  (`auto-await-paused`, the accent border stays) and leaving it - or closing the
  picker / calendar - resumes the pulse while the value is still missing; a
  value typed in (or filled) stops it. The pulse never runs while the customer
  is inside the field.
* **The country list opens at once, with shipped flags**: the ~200 country names
  are looked up through `Intl.DisplayNames` once and cached (both in the wizard
  and on the kiosk landing page) and the flag pictures ship with the app
  (`renderer/flags/<cc>.png`, no network): the kiosk page (a local file) loads
  them as `../flags/<cc>.png`, while the wizard, injected into the remote Bulins
  page, asks for `flag://w80/<cc>.png` - a privileged, secure scheme that
  bypasses the page's CSP, served from the app folder by `ServeFlag` in
  `src/main.js` (only `<cc>.png` is served). Flags load lazily, and the landing
  page redraws its filtered list once the typing pauses.
* **Login page**: while the portal signs in automatically the wizard shows a
  "Preparing…" screen, never the login form.
* **Saved page**: the wizard hides the worker's "Mark as completed" banner and
  shows its own screen - "Policy saved", the live PDF count, the tariff price
  to collect and big **Cash / Card** buttons (`choosePayment`); once both PDFs
  are here it reads "Printing…".
* The worker's own chrome (← Insurance, Fill again / Clear, scan markers, the
  small fixed arrows) is hidden while the wizard is up.

Nothing in the wizard fires until `PAYLOAD.autonomous` is true: every other
flow keeps the overlay exactly as described in `docs/bulins-flow.md`.

## Finishing on its own

* **Downloads and printing are unchanged**: the saved page's two print links are
  requested automatically and the Desktop flow watch prints the policy and the
  invoice and deletes the files (`docs/bulins-flow.md`).
* **Auto-complete** (`BulinsController.maybeAutoComplete`): an autonomous visit
  has no worker to press "Mark as completed". Once the portal saved the policy,
  both PDFs are downloaded and **no unresolved error is left**, main calls
  `complete()` itself after a short beat (it re-checks everything when the timer
  fires). Unresolved errors or a missing PDF keep the visit open - the worker's
  normal recovery flow finishes it.
* **The auto-save hand-off** is the dashboard's hand-off, done by the kiosk
  page: on `BulinsClosed` with `completed: true` it writes `bulinsPrefill`
  (fields + portal record, errors, non-Turk, payment type), `pendingScanFile`,
  `desktopPdfWatchSinceMs` and `autoSaveInsurance = "1"`, then calls
  `AutonomousOpenAutoSave`. Main loads `renderer/AddInsurance/AddInsurance.html`
  in the app's own window; the form prices the policy from the tariff, saves
  it, returns to the dashboard and the scan file is cleaned up - exactly as for
  a worker's completed walk-in.
* The dashboard ignores the autonomous visit's close
  (`context.autonomous === true` returns early in `setupBulinsHandlers`), so
  only the kiosk hands it off.

## When something goes wrong

An autonomous visit can never leave the kiosk on a blank portal view or a stuck
spinner:

* **The portal page does not load** (a main-frame `did-fail-load`, a rejected
  `loadURL`, or 30 s without `did-finish-load`): the visit closes with
  `page-load` - the kiosk shows its "ask an employee" screen and the scan goes
  back to the waiting queue (it retries after a 90 s cooldown, or a worker can
  finish it in the normal flow).
* **The login page never moves on**: with no saved kiosk login the visit closes
  with `login-required` and the kiosk's login screen appears; if the automatic
  login was submitted but the portal is still on its login page after 20 s (or
  returns to it), the visit closes with `login-failed` and the login screen
  appears with "Bulins refused the saved login".
* **The wizard cannot draw the form** on a page: the failure is drawn in the
  wizard ("please ask an employee" plus the message) and reported to the visit's
  error list - it never dies silently into an empty screen. Every injection
  replaces the shell an earlier one drew (dom-ready, then did-finish-load, ...),
  so only the newest - with its field cards - is on screen.
* **A lost close message, or a spinner with no scan behind it**: the kiosk's 4 s
  poll reconciles an open visit with `BulinsGetState` and also runs under the
  processing screen; a processing screen with no queued scan behind it after
  12 s goes back to idle.
* **No worker's scan side window** opens for an autonomous visit, and no scan
  source badges float over the kiosk wizard.
* **Traceability**: main logs the scan -> kiosk routing, the visit opening and
  closing (with its reason) and the auto-save hand-off to
  `userData/logs/scans.log`; the kiosk page logs its own steps (`autonomous`
  channel) to `network.log`.

## Where the code lives

| File | Role |
| --- | --- |
| `src/autonomous.js` | Electron-free helpers: display picking, kiosk bounds, the settings file |
| `src/autonomousCredentials.js` | the kiosk's own Bulins login (safeStorage-encrypted, no expiry) |
| `src/main.js` | the settings and login IPC, the admin-session gate (`AutonomousSetAdmin`, `autonomousAdmin`), the kiosk window (+ F12, display changes, close = mode off), scan routing, `BulinsHostWindow`, the auto-save hand-off |
| `src/scans.js` | the `onActivity` hook (the scanner is writing a file) and the `onBegin` hook (the read is starting) |
| `src/bulins.js` | the host window per visit, the F12 callback, `maybeAutoComplete`, the kiosk's own login for autonomous visits |
| `src/bulinsFields.js` | `autonomous` in the payload and the injected touch wizard (shell, language and country screens, proxied fields, nav, saved screen) |
| `renderer/Autonomous/` | the kiosk page (login / start landing / idle / scanning / processing / done / error) and its walk-in start + hand-off |
| `renderer/bulinsViewPreload.js` | the view bridge and the kiosk's first-paint cover (no flash of the real portal between pages) |
| `renderer/common.js` | the setting helpers (`isAutonomousModeEnabled` - admin accounts only, display id) and the EN/BG strings |
| `renderer/WorkPage/WorkPage.js` | the admin-only Settings card (switch, monitor picker, saved kiosk login + delete), `syncAutonomousMode` (tells main the account role), the scan / Bulins handlers standing aside while the mode is on |
| `renderer/preload.js` | the bridge (`Autonomous*`, `AutonomousSetAdmin`, `AutonomousCancel`, `OnAutonomousSettings`, `OnAutonomousCredentialsChanged`, `OnScanProcessing`, `OnScanActivity`) |

## Tests

`test/client/autonomousMode.test.cjs` covers `src/autonomous.js`, the wiring
across main/scans/controller/dashboard/preload/kiosk, and runs the real
`OVERLAY_SCRIPT` in a small fake portal DOM with `autonomous: true` (the kiosk
landing page's language + country choice sent as `autoLang` / `autoCountry` and
the wizard opening straight on the form, plus the wizard's own fallback
language and country screens with flags/filter and persistence across
pages, proxied typing, the X clear buttons, picker, nav and Next step buttons,
the saved screen and payment choice, the login "preparing" screen) plus a
non-autonomous regression check.

The proxy mapping is data-driven and defensive, but the per-page field list is
worth one tuning pass against the live portal; a portal page that does not proxy
cleanly can fall back to the worker overlay's styling.

