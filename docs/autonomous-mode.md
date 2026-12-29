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

## The kiosk's Bulins logins

The kiosk signs in to the Bulins site with its **own saved logins**, separate
from the workers' 12-hour login (`docs/bulins-flow.md`). Several logins (user +
password) can be saved; one of them is the **login the kiosk signs in with**:

* **Automatic sign-in.** While any login is saved the kiosk signs in by itself
  on every visit - the first visit of the day included, when the portal's own
  session has lapsed - and **never asks for a manual login**. The login screen
  is only the gate when no login is saved at all.
* **Saving a new login.** Two places save one (`AutonomousCredentialsSave`):
  the admin-only **Settings** card (username + password row, **Save new login**)
  and the kiosk's **saved-logins screen**. A username that is already saved has
  its password replaced and stays one entry. The login just saved becomes the
  one the kiosk signs in with.
* **Choosing the login.** The Settings card's picker
  (`AutonomousCredentialsSelect`) and the kiosk's saved-logins screen (tap a
  saved login; the one in use is marked) choose which saved login is used. The
  choice is kept across restarts. Changing it removes the portal's session
  cookies (`ForgetAutonomousPortalSession`), so the next visit really signs in
  with the newly chosen login instead of riding the old account's session.
* **Saved-logins screen on the kiosk.** When no login is saved it is the first
  screen (with a bottom-half on-screen keyboard - letters, digits/symbols,
  Shift - for the touch screen; a physical keyboard works too) and nothing
  starts until one is saved: a scan that arrives meanwhile simply stays in
  main's queue. Once a login is saved it is reached from the landing page's
  quiet corner button (**Bulins logins**): the saved logins are listed (tap one
  to use it), a new user + password can be saved, and **Done** returns to the
  landing page.
* **They never expire.** `AutonomousCredentialStore`
  (`src/autonomousCredentials.js`) keeps the list encrypted with `safeStorage`
  (Windows DPAPI) in `userData/autonomous-credentials.json` (`{ version: 2,
  payload }`; the payload holds `{ accounts, active }`); no TTL, no 12-hour
  window. It persists across app restarts and machine starts until the admin
  deletes it. A version 1 file (the single login of older builds) is read as a
  list of one.
* **Used for the portal.** For an `autonomous: true` visit `BulinsController`
  reads the chosen login (`AutonomousCredentialPair` -> `get()`) instead of the
  worker's store (`isAutonomousVisit()`): auto-login on the portal's login page
  sends it, and the visit's portal cookies are kept far ahead
  (`keepAutonomousLoginCookies`, a year) so the portal stays signed in - the
  worker's 12-hour window is neither read nor touched. A manual portal login is
  never stored for an autonomous visit.
* **The form opens after the login.** The portal's login returns to its own menu
  (`…/ims/home/index.isc`), not to the border-insurance form the visit was opened
  for: a worker clicks the portal's menu entry, the kiosk customer has no portal
  chrome to click. So the moment an automatic login is accepted and the portal
  lands anywhere other than a form step (`/ims/tpl/…`), the visit opens the
  border form itself (`openAutonomousForm`, bounded so a refused login cannot
  loop). A worker's visit is untouched - the worker keeps the portal they know,
  menu included.
* **Refused login.** If Bulins returns to its login page after the automatic
  attempt the visit closes (`close("login-failed")`) and the scan goes back to
  the waiting queue. Nobody is asked to type a password: `AutonomousNextCredential`
  moves the kiosk to the next saved login (the list wraps; with a single saved
  login it simply stays and is tried again on the next visit) and the kiosk
  shows its error screen (its login cooldown keeps the retry from looping). The
  saved logins are **not** deleted by that - only the Settings card does.
* **Delete in Settings** (admins only): the Autonomous card shows the login in
  use (`AutonomousCredentialsStatus`) and a **Delete this login** button
  (`AutonomousCredentialsDelete` with the chosen username). Deleting the last
  one removes the portal's session cookies too, so the kiosk's next visit asks
  for a login again (the login screen is the gate) -
  `AutonomousCredentialsChanged` redraws the Settings card and the kiosk's
  saved-logins screen follows.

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
| **login** | the kiosk's own Bulins logins: the gate when none is saved (username + password, on-screen keyboard), and the saved-logins screen opened from the landing page's **Bulins logins** button - the saved logins listed (tap one to use it), a new one saved - see "The kiosk's Bulins logins" |
| **start** | the landing page: the language (**Türkçe** / **English** / **Български**) and the country - the ISO list **without the EU member states and Kosovo**, with flags, **Turkey first and selected by default**, filterable by name (with its own X) - in the chosen language. **Continue** (`Devam` / `Continue` / `Продължи`) switches to the scan screen; nothing (and no queued scan) starts while the landing page is up |
| **idle** | "Place your document on the scanner" (in the chosen language) with an animated scanner and a big **Start scanning** button (`Taramayı başlat` / `Start scanning` / `Започни сканиране`) |
| **scanning** | the same scan screen turns to "Scanning now" (in the chosen language) with a faster beam while the scanner is writing a new file (`onActivity` -> `ScanActivity`: a new or replaced file that has not settled yet); the invitation comes back if the file is removed and the **processing** screen takes over when the read starts |
| **processing** | "Reading your document…" with the reading animation - a sheet of paper with its printed lines, a reading beam sweeping down over it and the lines lighting up one after the other - shown the moment `ScanWatcher` starts reading (`onBegin` -> `ScanProcessing`) and while the scan is claimed (`ScansTouchPending`); once the document is read the screen says "Preparing your form…" (`portalTitle` / `portalHint`) while the portal is opened |
| **visit** | the Bulins portal, in the touch wizard (below) - it covers the kiosk page |
| **done / error** | the **"insurance issued, thank you"** screen (✓, *Insurance issued* / `Полицата е издадена` / `Poliçeniz düzenlendi` + *Thank you! Your policy has been printed. Please take your documents.*) once the policy's two paper copies are out, or "ask an employee"; the Done screen lingers **4 s** and then returns to the landing page, so the next customer chooses their own language and country |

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

**The cancelled paper can be scanned again at once.** The dismissed scan keeps
its file in `Scans`, and the dismissal marker keeps the app's own startup pass
off that old file - but it does not swallow a picture the scanner has just put
there: the customer puts the same document on the scanner again and the
identical file arrives (same name, size and time, so the same scan identity),
the marker is dropped and the paper is read (`ignore` in `SetupScans`,
`src/main.js`; the watcher marks the startup pass as `options.startup`,
`ScanWatcher.start` / `scan` in `src/scans.js`). Before that the watcher
dropped the re-scanned picture in silence: `scans.log` showed "scanning
started" with no read after it, nothing reached the kiosk and the scan screen
came back with the invitation - a loop with no way out for three minutes (the
marker's lifetime). Work already issued (`issued`) or still being cleaned up is
never read again, however it lands: the same paper is never issued twice. The
kiosk page's own cooldowns are dropped for the same reason when the kiosk login
is entered again (`clearScanCooldowns`).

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

**The kiosk's "Start scanning" button scans the document at 200 dpi.** The
scanner's own button is not reachable from the touch screen, so the scan screen
carries a big **Start scanning** button (`Taramayı başlat` / `Start scanning` /
`Започни сканиране`, a per-language `SCREEN_TEXT` entry like the rest of the
kiosk). Tapping it calls `AutonomousScanNow` (`renderer/preload.js` ->
`src/main.js`, kiosk window and admin session only, one scan request at a time):
main acquires **one page from the flatbed scanner at 200 dpi**
(`scanFlatbedInto` / `SCAN_DPI` in `src/scans.js`, through the scanner API
built into Windows - `Windows.Devices.Scanners.ImageScanner` - over the same
PowerShell 5.1 + WinRT bridge the OCR uses, with no npm dependency) and drops the
finished picture into `Desktop\Scans` as a new file (`kiosk-<time>.jpg`). When
that API reports no flatbed scanner (a printer's built-in eSCL scanner is not a
WIA "scanner" device - see "The WIA fallback" in `docs/bulins-flow.md`), the WIA
fallback in the same file scans the page instead: a stream-based WIA transfer
of an A4 area at the scanner's nearest supported resolution, converted to a
JPEG. The
scanner used is the one picked in the Settings tab's **Printer & scanner** card
(`admin-settings.json`, `scanner`; `""` = the first flatbed scanner - see
"Default printer and scanner" in `docs/bulins-flow.md`). The
scan watcher then reads it **exactly like a scan the scanner's own button
wrote** - `ScanActivity` turns the screen to "Scanning now", `ScanProcessing`
opens the reading screen and `ScanCaptured` starts the visit - so nothing else
in the flow changes. The scanner writes into a fresh temporary folder first and
only the finished picture is moved into `Scans` (the scan API names its own
output and a failed or half-written scan must never appear in `Scans`), so an
aborted scan never appears there. While the scanner works the button is disabled and
reads "Starting the scanner…" (the screen shows the working animation); a
failure (no scanner attached, the scanner refused the job, no picture returned)
keeps the customer on the scan screen with "The document could not be scanned.
Please ask an employee at the desk." and the button ready for another try. If
the customer cancels while the scanner runs, the request is dropped like a scan
being read (`flowEpoch`), and the picture that lands after the cancel is not
read at all: `CancelAutonomousFlow` flags the running request
(`autonomousScanCancelled`), the handler remembers the landed file's scan
identity (`DropLandedKioskScan` -> `autonomousDroppedScans`) and the watcher's
`ignore` drops it, so the next customer is never handed the previous one's
document (the file stays in `Scans` like any other cancelled scan). The asked dpi is clamped to the scanner's own
min/max resolution, and the picture is asked as a colour JPEG (the format the
scanner reports it supports is kept otherwise).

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
scan stays queued in main for the normal worker flow. The error screen shows
the actual warning / Bulins error text (and the stop reason), not only the
generic "ask an employee" hint.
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
  the bottom of the list was cut off. The panel is **centred in that box**, so a
  short list sits in the middle of the screen instead of hugging the bottom of
  the page. The list scrolls (`flex: 1 1 auto;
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
  speaks. `AUTO_OPTION_EXACT` (the portal's own lists, translated entry by
  entry), `AUTO_OPTION_ROWS` (the exact options) and `AUTO_OPTION_WORDS` (the
  word table, numbers and units pass through) in the injected script translate
  the **whole list**, not just the chosen option: the picker list and the chosen
  option follow the language switch, an option built from known words is
  translated word by word (`ЧЕРЕН - ПЕРЛА` -> `Siyah İnci`, `Търговски цели` ->
  `Commercial use`, `Превоз на товари` -> `Freight transport`), and the vehicle
  type by volume / tonnage / seats bands are built from their class, numbers
  and unit (`Леки автомобили от 1201 см3 до 1300 см3` -> `Passenger cars from
  1201 to 1300 cm³`, `1201 - 1300 cm³ arası otomobil`; `Товарни автомобили с
  товароносимост от 1.5 т. до 2.5 т.` -> `Trucks with payload from 1.5 to 2.5
  t`, `1.5 - 2.5 ton arası taşıma kapasiteli kamyonet`). A compound class
  (`Мотоциклети, мотопеди до 350 куб.см` -> `Motorcycles, mopeds up to 350
  cm³`), a second bound (`Автобуси над 20 места до 40 места` -> `Buses over 20
  seats up to 40 seats`) and two bands in one option (`Леки автомобили над 7
  места и автобуси до 20 места` -> `Passenger cars over 7 seats and buses up to
  20 seats`) are read too, and the fixed entries (`Седлови влекачи без прикачни
  устройства`, `Ремаркета`, `Тролейбуси, трамвай`, `Строителна техника`) have
  their own rows.
  **`AUTO_OPTION_EXACT` holds the portal's real lists, taken from the app's own
  captures of the Bulins pages** (17.11.2026): the whole colour list (211 names:
  `ЧЕРЕН - ПЕРЛА` -> `Siyah İnci` / `Black Pearl`, `СВЕТЛО СИН МЕТАЛИК` ->
  `Açık Mavi Metalik` / `Light Blue Metallic`, `ОСН. БЕЖОВ, ДОП. СИН` ->
  `Ana Bej, Ek Mavi` / `Main Beige, Secondary Blue`), the purpose list
  (`Отдаване под наем`, `Куриерска дейност`), the fuel list (`БЕНЗИН/ВТЕЧНЕН
  НЕФТЕН ГАЗ` -> `Benzin/LPG`, `ВОДОРОДНО ГОРИВО` -> `Hydrogen fuel`), the body
  types (`Катафалка`, `Линейка`), the vehicle kinds (`Микробуси и ЛТ автомобили
  до 3.5 тона`, `Строителна и земеделска техн.`) and the periods. An option the
  exact table does not name still goes through the word table and the bands
  above, so a wording the portal has not printed yet is translated as well.
  **The live pages also print wordings the capture did not have** - the vehicle
  lists were reworded and grew entries: `Кемпери` -> `Campers` / `Karavanlar`,
  `Къмпинг и багажни ремаркета` -> `Camping and luggage trailers` /
  `Kamp ve bagaj römorkları`, `Строителна и земеделска техника` ->
  `Construction and agricultural equipment` / `İnşaat ve tarım ekipmanı`,
  `Мотоциклети, мотопеди, АТВ, триколки до 350 куб.` ->
  `Motorcycles, mopeds, ATVs, tricycles up to 350 cm³` /
  `350 cm³'e kadar motosiklet, moped, ATV, üç tekerli`. Those have exact rows
  **and** the vocabulary to build a new combination: the band classes now know
  `АТВ`, `триколки`, `кемпери`, the luggage / camping trailers and the
  construction-and-agricultural equipment, the band units read a bare `куб`
  (`350 куб.` -> `350 cm³`), and `AUTO_OPTION_WORDS` carries `кемпери`,
  `каравани`, `къмпинг`, `багажни`, `триколки`, `атв`, `земеделска`,
  `седлови`, `влекачи`, `прикачни`, `устройства` and `лт`. An all-caps class
  name keeps its case inside a list (`Motorcycles, mopeds, ATV`).
  `test/client/bulinsPortalOptions.json` is the captured fixture and
  `autonomousMode.test.cjs` walks every list in English and Turkish, failing on
  a single Bulgarian option left. The make and model lists
  are proper names: a Cyrillic brand (`АУДИ`, `МЕРЦЕДЕС`) is shown in Latin
  when English or Turkish is chosen, and the portal's own `Друга марка` /
  `Друг модел` option is translated (`Other brand` / `Other model`). Anything
  the wizard does not know (an unknown wording, a model) stays exactly as the
  portal wrote it. The country list keeps its own ISO names. The vehicle's
  `IsRightWheel` box is labelled by the wizard (`Дясно управление (волан
  отдясно)` / `Right-hand drive (steering wheel on the right)`), never by the
  portal's Bulgarian label or the bare control name; the payload
  (`Товароносимост = F.1 - G (кг)`, `vehicle.vehicleload`) is not asked at all
  (see below).
* **The payload is never asked.** `Товароносимост = F.1 - G (кг)`
  (`vehicle.vehicleload`) is an office figure the customer cannot read off the
  windscreen: its card is not drawn (`AUTO_SKIP_KEYS` `payload`) and the
  portal's field is left as it is. The worker's own overlay still has it.
* **Вид МПС по обем/тонаж/места is picked from the engine capacity.**
  `vehicle.type.id` (`typeVolume`) is the tariff band, and it is already decided
  by the number in "Обем на двигателя" (`EngineCapacity`, `engineCapacity`):
  1598 cm3 is `Леки автомобили от 1501 см3 до 1600 см3`. `autoApplyVehicleType`
  reads the bands off the portal's **own options** - the numbers and the
  `см3` / `куб.см` (or Turkish `cm³`) unit, never a table of its own - and
  selects the band that holds the number: the class the Вид МПС select names
  (`autoBandCategory`) picks the list, so a 1598 cm3 car never lands in the
  `МОТОЦИКЛЕТИ над 350 куб.см` band that also holds 1598, and the narrowest band
  wins (`до 350` for 300). Only a volume band is read - the tonnage (`т.`) and
  seats (`места`) bands are payloads and seats, not engine capacities, so a
  truck gets no guessed band at all. The capacity reads `1598`, `1 598`, `1.598`
  and litres (`1.6` -> 1600). It runs on every wizard refresh (after the fill
  pass, so the scan's capacity drives it) and when the customer leaves the
  capacity field (`autoPushValue` with `final`). A band the customer picks by
  hand stands while the capacity is unchanged (`autoTypeVolumeManual`), a new
  Вид МПС re-picks the band its class uses, and a non-volume choice (a tonnage
  band, a seats band, a trailer...) is never touched at all. The pick is marked
  `data-insurance-worker-edited`, so the fill pass never overwrites it, and the
  card shows the band at once.
* **Вид МПС picks the 120 kW split from Мощност (kW).** `vehicle.vehiclehp.id`
  (`vehicleKind`) splits the car kind at 120 kW (`Лек автомобил до 120 Kw` /
  `Лек автомобил над 120 Kw`), and the number in "Мощност (kW)" (`Power`,
  `power`) decides which one: `autoApplyVehicleKind` reads the kW band off the
  portal's own options (`autoPowerBand`: `до N Kw`, `над N Kw`, the Turkish
  `N kW'a kadar` / `N kW üzeri`, the English `up to / over N kW`) and selects
  the band that holds the power - 120 is the "до 120" band (the narrower one),
  120.5 the "над 120" one. This is the same split the scan's learned answers
  use (`low:` / `high:` keys) and the office default already respects (the
  default is skipped when a scan's `Power` is over 120), so the kiosk no longer
  leaves the customer on the wrong half. Only a power band is read: the list's
  other classes (a motorcycle, a truck, a bus, a trailer...) carry no kW and
  are never touched, an empty kind is filled from the power, and a kind the
  customer picks by hand stands while the power is unchanged
  (`autoVehicleKindManual`), while a new power re-picks it. It runs on every
  wizard refresh (after the volume band - and a kind it picks re-reads the
  volume band's class), when the customer leaves the power field and when they
  pick another Вид МПС.
* **The ГГО Бонус box is never asked, and is always ticked.**
  `border.IsBorderPromo` (`ГГО Бонус`) is sold with every policy: the card is
  not drawn (`AUTO_SKIP_KEYS` `ggoBonus`) and `applyGgoBonus` keeps the box
  ticked - the portal already prints `checked="checked"` and a box the portal
  left unticked is ticked when the page loads. The box is recognised by its
  caption and by its own control name (`isborderpromo`), and it is marked once
  handled, so a worker who unticks it is never fought on the next sync.
* **The declaration keeps its tick box and is translated in full.** The
  vehicle page's `vehicle.AgreeWithData` box carries the sentence `Декларирам,
  че нося отговорност за верността на събраните и предоставени данни за
  субекта и обекта по застрахователния договор.` in its own table cell (its
  `title` holds the portal's validation message, `Полето е задължително.`,
  which is never used as a caption). The box stays where it is, is ticked
  (`applyDeclaration`) and the customer reads the **whole sentence** in their
  language (`AUTO_CHECK_TEXT`: the Turkish `…beyan ederim.`, the English `I
  declare that I am responsible…`, the Bulgarian original); the short names in
  `AUTO_FIELD_TEXT` (`Declaration` / `Декларирам`) stay for the "… is
  required" notice.
* **The period list never offers the 2-month cover, and reads 15 days, 1 month,
  3 months.** The portal's `border.ValidityMonths` prints
  `1 месеца | 2 месеца | 3 месеца | 15 дни`: the office does not sell a two-month
  border policy, so that option is left out of the picker
  (`AUTO_DROPPED_PERIOD`) and a select the portal opens on it is moved to the
  first period the kiosk does offer - in the kiosk's own order, so **15 days**
  (`autoAvoidDroppedPeriod`, `AUTO_PERIOD_ORDER` / `autoPeriodRank`). The
  customer reads **`15 days` / `1 month` / `3 months`** (`15 Gün` / `1 Ay` /
  `3 Ay`, `15 дни` / `1 месец` / `3 месеца`) whatever order the portal prints
  them in: `autoSelectOptions` sorts the period list (and only that list) by
  `autoPeriodRank`, while each button keeps the portal's own option index so a
  tap still selects the right option of the real select. The period is **not a
  dropdown**: its card is a row of big choice buttons (`autoChoiceButtons`,
  `.auto-option-btn`), one tap each, the chosen one marked, and it sits **last
  on the page** (`autoOrderControls`).
* **Make and model default to "Another (I'll type it in myself)"**: their
  pickers carry that entry first (`AUTO_OTHER_KEYS`, `autoText("chooseOther")`)
  and show it while the portal's select is still on its `-` placeholder, so the
  customer types the make / model in the Other brand / Other model box instead
  of scrolling the portal's list (which stays one tap away). Picking the entry
  selects the portal's own "other" option when its list has one and otherwise
  leaves the list on its placeholder.
* **The starting date keeps its hour, and loses its minutes.** The policy page
  puts three controls together - the starting date, its hour and its minute -
  and all three carry the start words ("Başlangıç Tarihi", "Başlangıç Saati",
  "Başlangıç Dakikası"), so the wizard drew three cards labelled "Start date".
  The date is the date, the hour is asked as **Starting time (hours)**
  (`Başlangıç Saati (saat)` / `Начален час (часове)`) and the **minute is not
  asked at all** (`AUTO_SKIP_KEYS` `startMinute`): the portal keeps its own
  minute. The control's own name (`contract.ContractBeginHour` / `...Minute`,
  and the real page's `contract.startHour` / `contract.StartMinutes`) decides
  too when the printed label is the date's own words on every one of them, and
  the date value is never typed into the hour or the minute. The real page
  prints **one** label - `Начален час и минути:` - for both the hour and the
  minute, so the control's name is read **first**: without that the hour was
  read as the minutes and its card was dropped altogether. The hour card is
  drawn **right beside the date** (`autoOrderControls`): the portal prints the
  period between them, which used to separate the date from its hour - the
  hour is placed directly after the date and the period moved to the bottom.
* **The policy starts at the next whole hour.** The portal opens on its own
  moment (today, `00:xx`): the wizard sets the start hour to **now + 1 hour**
  (`autoApplyStartMoment`, only while the portal still holds its own value - a
  pick the customer made is never undone) and leaves the portal's minute alone.
  **When that hour falls on the next day the date rolls over with it**: an
  insurance made at 23:45 starts at 00 the next day, so the hour becomes `00`
  and the start date moves to tomorrow - otherwise the start would be in the
  past and the portal would refuse it. Changing the date afterwards is checked
  the same way (`autoNudgeStartMoment`, on the calendar, on a typed date and on
  an hour pick): a day or hour that would start in the past is moved to that
  next whole hour, and the date with it when the hour alone cannot save it
  (tapping "today" at 23:45 goes back to tomorrow `00`). A start that is
  already in the future - a later day, a later hour - is left exactly as the
  customer picked it.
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
  replaces Next (it still clicks the portal's save control). Its veil is held
  for the whole issuance (`AUTO_ISSUE_VEIL_MS`, 20 s): the portal answers a save
  with the saved page, and issuing the policy plus drawing its two PDFs takes it
  a while. The veil used to come off after three seconds, so the customer saw
  the policy step again with the button live, tapped it once more and the portal
  restarted the issuance - the wait after the last step felt endless. While the
  veil is up the button stays disabled (a tap does nothing), the spinner reads
  **"Issuing your policy…"** (`issuing`: `Издаване на полицата…` / `Poliçe
  düzenleniyor…`) and the Back / Next buttons stay hidden; the answer (a new
  document) runs
  the script afresh, so the hold never has to be ended by hand. A portal error
  on the save, or a save the portal simply ignored, releases it: the error is
  drawn at once and after the 20 s the customer can tap again.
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
  real Bulins page or a white frame; once the shell is up it hides the cover
  (`#__insurance_auto_cover__`), whose spinner would otherwise keep animating
  behind the wizard for the whole visit. The next portal page gets a fresh
  cover from the preload.
* **No flash between steps, and values before the cards**: every portal page is
  injected twice (dom-ready with `ready: false`, then did-finish-load with
  `ready: true`). While the page is not ready the shell keeps its dark veil and
  a spinner ("Preparing…", `#autoBusy`) up, and the not-ready pass draws no
  cards at all (see below), so the empty cards of the first injection are never
  built or shown. The visit's values are typed into the portal BEFORE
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
  - The not-ready pass draws **no cards at all**: the finished page injects the
    script again and rebuilds the shell, so a card build there was thrown away a
    moment later - and it ran while the portal's page was still loading. The
    timers of a run whose shell a later injection replaced do nothing either
    (`autoRefresh` bails out when its `#autoShell` has no parentNode): they used
    to read every control and rebuild the cards for a shell that was no longer
    on the page, at the very moment the customer was on the new one.
* **The form is handed over settled, not the instant the page loads**: the fill
  pass is still typing (and retrying for the lists the portal draws late), the
  portal's own scripts are still working and the wizard's own passes run right
  after the page became ready - all in the same second or two the customer
  starts scrolling the freshly drawn form, which is what kept that scroll
  stuttering. The dark veil and its spinner stay up instead (`auto-settling` on
  the shell, `autoSettling` in the injected script): at least `AUTO_SETTLE_MS`
  (1.8 s) after the page became ready and while the fill pass still has values
  to type, never longer than `AUTO_SETTLE_MAX_MS` (3.2 s), and it is re-checked
  every 250 ms so it always comes off. It says the same "Preparing…" words as
  the loading screen, so the customer sees one continuous loading screen from
  the portal page to the finished form. A control-less page (the menu after the
  login) keeps its `auto-waiting` veil as before.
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
    empty form; a page that stays control-less for `AUTO_NO_CONTROLS_MS` (4 s)
    falls back to the normal empty-page card, so a visit can never hide behind
    the spinner for ever. That window is timed: the portal draws nothing more on
    such a page and the fill pass has nothing to type there, so the wizard
    schedules its own re-check when the window ends (`autoWaitTimer` in
    `autoRefresh`) - nothing else would ever refresh it. Without that timer the
    veil stayed up for good, and the kiosk's last step never appeared: the
    portal's own confirm page (`BorderStatusStep.isc`) carries no fields at all,
    only its "Запиши" submit (a submit is not a field), and that button is what
    posts the policy to `BorderStatusStep-Save.isc`. The customer sat on
    "Подготовка…" with no Next step button and could not finish the policy. Now
    the veil comes off after the 4 s and the page's "Запиши" is offered as the
    wizard's Next step (as on every other step with a save control).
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
  is inside the field, and it **pauses while the wizard's page is scrolled**
  (`.auto-scrolling`, on the shell while the scroll area moves; it comes off a
  moment after the page is still). The pulse animates the border colour only -
  the soft ring it used to animate as well (`box-shadow`) had to be
  re-rasterized on every frame for every waiting card, and with dozens of them
  right after the form loaded that is what made the scroll stutter. The ring
  stays on the focused field (`auto-await-paused`), where it is painted once.
  The preload's first-paint cover is hidden once the wizard's shell is up for
  the same reason: its spinner was otherwise still animating behind the wizard
  for the whole visit. The wizard also reads the portal's controls once per
  refresh (`autoControlsNow`, handed to `autoRenderFields`) and compares the
  step signature against the same ordered list its cards are drawn from - the
  scan used to run three times per sync, and a step whose cards merely moved
  (the start hour beside its date, the period at the bottom) was read as a new
  step, restarting a fresh fill pass on every sync.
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
  (fields + portal record, errors, non-Turk, payment type, and `autonomous: true`
  which marks the hand-off as the kiosk's), `pendingScanFile`,
  `desktopPdfWatchSinceMs` and `autoSaveInsurance = "1"`, then calls
  `AutonomousOpenAutoSave`. Main loads `renderer/AddInsurance/AddInsurance.html`
  in the app's own window; the form prices the policy from the tariff, saves
  it, returns to the dashboard and the scan file is cleaned up - exactly as for
  a worker's completed walk-in.
* **The blancs in the kiosk's printer** (`docs/blanc-stack.md`): the admin types
  the starting and the ending number of the stack loaded in the kiosk's printer
  in the Settings tab (next to the Autonomous mode card). The kiosk's marked
  hand-off is the only form that takes the next blanc from that stack into its
  blanc-number box, and every finished kiosk policy moves the stack one number
  on - so the auto-save has the blanc it needs without an employee, and the
  paper the policy is printed on is the number recorded for it.
* **The thank-you screen waits for the paper** (`RESET_TIMEOUTS.done` = 4 s):
  when the visit closes with the policy issued, the kiosk's Done screen says the
  documents are being printed (*Your policy is being printed. Please take your
  documents.* / `Полицата ви се отпечатва…` / `Poliçeniz yazdırılıyor…`) and the
  4 s countdown does **not** start yet. Main reports the walk-in's two paper
  copies as settled from the print queue (`CountWalkInPrint` ->
  `NotifyAutonomousPrintSettled`, `AutonomousPrintSettled` to the kiosk window;
  "settled" means printed, skipped by the "Skip printing" switch, cancelled or
  failed), and the same screen then becomes the **thank-you** one - a log line
  says so. The two copies are usually out before the visit closes, so the kiosk
  also asks once when the screen opens (`AutonomousPrintState`); a print that
  never reports back releases the screen after `PRINT_SETTLE_TIMEOUT_MS` (25 s)
  instead of pinning the kiosk on it. The thank-you screen then lingers 4 s and
  the kiosk returns to its landing page (language and country) for the next
  customer. With **Skip printing** on there is no paper to wait for: the screen
  says *Your policy is ready.* (`doneHintNoPrint`) and counts down at once.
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
* **A scan that is waiting out its retry cooldown** (or a document the OCR is
  still reading) keeps the kiosk on its reading / "Preparing your form…" screen
  - the scan screen never comes back under the customer's paper. A cooled-down
  scan used to be dropped back to "place your document on the scanner", and the
  12 s "no scan waiting" fallback counted a queued scan in its cooldown (and a
  slow OCR read) as nothing: a document that was just scanned looked like the
  flow had started over and asked for a scan again. The 4 s poll starts the
  queued scan the moment the cooldown is over (`scanCooldownActive`,
  `scanReading` in `renderer/Autonomous/Autonomous.js`), and entering the kiosk
  login again drops the cooldowns a refused login had set
  (`clearScanCooldowns`), so a document already scanned continues at once
  instead of sitting out the 90 s wait. A document **captured again** drops its
  own scan's cooldown too (`scanCooldowns.delete` in the `ScanCaptured`
  handler): the customer has put the paper back on the scanner, so the wait a
  failed visit set for that scan is over.
* **The login page never moves on**: with no saved kiosk login the visit closes
  with `login-required` and the kiosk's login screen appears; if the automatic
  login was submitted but the portal is still on its login page after 20 s (or
  returns to it), the visit closes with `login-failed`. A saved login is never
  turned into a manual prompt: main switches to the next saved login
  (`AutonomousNextCredential`, when there is more than one) and the kiosk shows
  its error screen while the scan waits out its short cooldown. Saving or
  choosing a login (Settings tab or the kiosk's saved-logins screen) clears the
  scan cooldown, so the scan already in the queue is taken up again as soon as
  the landing page's Continue is tapped.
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
  channel) to `network.log`. Every portal page also logs its own timings into
  `network.log` (`logPageTiming` in `src/bulins.js`): `document began` at
  did-navigate, `page parsed` at dom-ready and `page complete` at
  did-finish-load, each with the time since the document began and since the
  previous page was complete. The kiosk's "Preparing…" screen covers exactly
  that time, so a long wait on one step - the policy page's save, where Bulins
  issues the policy and draws its two PDFs - can be told from a slow app.

## Where the code lives

| File | Role |
| --- | --- |
| `src/autonomous.js` | Electron-free helpers: display picking, kiosk bounds, the settings file |
| `src/autonomousCredentials.js` | the kiosk's own Bulins logins (several saved, one chosen, safeStorage-encrypted, no expiry) |
| `src/main.js` | the settings and login IPC (`AutonomousCredentialsStatus` / `Save` / `Select` / `Delete`, the failover to the next saved login, the portal session reset on a change), the admin-session gate (`AutonomousSetAdmin`, `autonomousAdmin`), the kiosk window (+ F12, display changes, close = mode off), scan routing, `BulinsHostWindow`, the auto-save hand-off |
| `src/scans.js` | the `onActivity` hook (the scanner is writing a file) and the `onBegin` hook (the read is starting); `scanFlatbedInto` / `SCAN_DPI` - the kiosk's "Start scanning" button (one page from the flatbed at 200 dpi through the Windows scanner API, or the WIA fallback `WIA_SCAN_SCRIPT` for a printer's built-in eSCL scanner the Windows API does not list) and `listScanners` (the Windows scanners plus the fallback's `wia:` ones) |
| `src/bulins.js` | the host window per visit, the F12 callback, `maybeAutoComplete`, the kiosk's own login for autonomous visits |
| `src/bulinsFields.js` | `autonomous` in the payload and the injected touch wizard (shell, language and country screens, proxied fields, nav, saved screen) |
| `renderer/Autonomous/` | the kiosk page (saved logins / start landing / idle / scanning / processing / done / error) and its walk-in start + hand-off |
| `renderer/bulinsViewPreload.js` | the view bridge and the kiosk's first-paint cover (no flash of the real portal between pages) |
| `renderer/common.js` | the setting helpers (`isAutonomousModeEnabled` - admin accounts only, display id) and the EN/BG strings |
| `renderer/WorkPage/WorkPage.js` | the admin-only Settings card (switch, monitor picker, saved kiosk logins: picker, new login, delete), `syncAutonomousMode` (tells main the account role), the scan / Bulins handlers standing aside while the mode is on |
| `renderer/preload.js` | the bridge (`Autonomous*`, `AutonomousSetAdmin`, `AutonomousCancel`, `AutonomousScanNow`, `OnAutonomousSettings`, `AutonomousCredentialsStatus` / `Save` / `Select` / `Delete`, `OnAutonomousCredentialsChanged`, `OnScanProcessing`, `OnScanActivity`) |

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
