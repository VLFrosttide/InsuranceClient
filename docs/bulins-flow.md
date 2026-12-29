# Bulins flow (walk-in, email and broker request)

The portal (`https://online.bulins.bg`) is opened in a `WebContentsView` layered
over the app, so the worker types the policy on the site they know. **The app
still saves it**: the insurance, the return email and the approval of a broker
request are created from our own form, which is filled from what the portal
produced.

```
email card        →  click the file → blue Print in the viewer  ─┐
"+ Add insurance" (walk-in) ──────────────────────────────────────┼→  Bulins site, in a view
broker request card → click the file → blue Print in the viewer  ─┘        │ worker types it
                                                                           ▼
                                the portal's own "Запиши" page: the policy is
                                issued and its two PDFs are offered
                                                       │
                          the app downloads both to the Desktop (through the
                          view's session manager, not the browser's download
                          folder); a walk-in's two copies print right there
                                                       │
                          "✓ Mark as completed", clickable only at PDFs 2/2
                                                       │
                       ┌───────────────────────────────┴───────────────┐
                 walk-in (button or scan)                     email / request
                       │                                              │
     the form finishes the policy itself:            the form under the view is
     tariff price + cash, the contract's own         filled from the portal, its
     dates/duration/vehicle type, the non-Turk       PDFs are attached, and the
     tick from the client page                       worker saves it as before
                       │                                              │
                       └────────────→ dashboard ←────────────────────┘
```

The end of the visit is the portal's own **"Запиши"** page
(`…/ims/tpl/BorderStatusStep-Save.isc`): it says the policy was saved and
offers two `ФАЙЛ ЗА ПРИНТИРАНЕ` links. The app recognises that page itself -
nothing has to be hunted in a corner:

* **Both PDFs are downloaded by the app**, through the view's session
  (`will-download`): the policy and the payment slip are written to the
  Desktop, whatever the machine's download folder is, and a second click on the
  same link is cancelled so nothing is printed twice. The Desktop is not an
  inbox: only completed print links registered to this visit can be claimed.
  A matching filename or recent timestamp is insufficient. A filename collision
  gets a numbered suffix, without changing how the original name is parsed.
* **A walk-in's paper comes out while the site is still open.** Main starts a
  flow watch on that page (before the links are clicked, so a preview PDF
  downloaded earlier is not mistaken for the issued policy) and prints the
  policy, then the invoice, deleting each Desktop file once its print settles.
  Email and broker-request policies only ever print the invoice (the payment
  slip), never the policy PDF ("BG_02_ FI…").
  When the form opens it attaches to the same watch - no second print - and
  receives the policy / blank / car numbers already read from the PDFs.
* **"Mark as completed" is the only way to finish the visit.** It sits on that
  page, starts disabled and turns clickable exactly when the policy and the
  payment slip are both here. Chromium registers the completed download and
  the watcher verifies its visit and file signature before processing it.
  The visit does not close by itself.
* **A walk-in's saved page shows what to charge.** The banner prices the policy
  from the branch's walk-in tariff (plus the non-Turk fee; +2 for a card, shown
  only), offers **В брой / С карта**, and remembers the choice for the saved
  policy. An email or a broker request shows neither the price nor the payment
  buttons. If the tariff cannot be read the banner shows a dash - never a
  guessed amount.
* **A completed walk-in saves itself.** The dashboard opens the form page with
  `autoSaveInsurance`; the page computes the tariff price, pays in cash and
  uses the portal's own first day, duration and vehicle type, then lands on the
  dashboard with a toast naming the policy. If any of those facts cannot be
  mapped exactly (an unsupported duration or vehicle type, a missing number, no
  tariff), the pre-filled form is shown with the reason instead - a price is
  never guessed. Email and broker-request policies keep the form (the reply and
  the request approval are human decisions).
* **The non-Turk tick lives on the portal's client page.** A checkbox with no
  `name` (so the portal never submits it) sits above the country field; its
  value travels through the bridge and is applied to the form before pricing
  (+5 € / +200 TRY). The walk-in's info panel and the flow-info window of an
  email or a broker request mirror it, so it can be checked on any page.

## Switching between the form and the portal

The form's header has a **"Bulins →"** button whenever the portal is available
(the bridge exposes `BulinsOpen` / `BulinsStart`) and the Settings tab's Bulins
switch is on. It opens the portal over the
form again, for the same email, broker request or walk-in it was opened for, so
the worker goes back and forth without returning to the dashboard and clicking
the card again - an email card cannot be clicked twice, it is already claimed.

* **What the form holds is typed into the portal.** The values already there
  (the scan, the request, the earlier result page) plus what the worker typed in
  the form go to the portal's empty fields, so the plate and the vehicle's
  details are not retyped. A select still on the form's starting choice is left
  to the portal: its options are in another language ("1 месец" there is "1 AY").
  The previous visit's **policy and blanc numbers are left out** of a walk-in or
  an email policy - the portal issues new ones - while a broker request keeps the
  numbers the broker sent (his blanc batch). The values remembered from the
  portal's fields for those two are dropped with them, so neither path types an
  earlier policy's number back in. A blanc the portal issues from one of the
  office crossings (Kap Andreevo or Lesovo) is accepted for the three brokers
  that work on the office's blancs - see `docs/blanc-borrowers.md`.
* **The portal's result wins over the fields this page filled in itself.** The
  numbers of a policy made in the new visit replace the earlier visit's numbers;
  a value the worker typed on the form is never overwritten. An empty field is
  filled as usual.
* **The certificate step is not repeated.** Once the form is up, the header
  button goes straight to the portal. The claim/lease stays with the page
  throughout. The picker is the attachment list itself: clicking a picture
  chooses it (accent outline) and opens its viewer. The **blue Print button that
  already exists in the viewer** prints the picture silently (the print window
  stays hidden, so nothing pops up in front of the app),
  marks it as the certificate (✓) and opens Bulins. The certificate step adds no
  other print button; the panel keeps only "Open without printing" and "Fill it
  in myself".
* **The certificate stays readable.** The moment the portal opens, the picture
  the worker printed is shown again in its own ordinary window beside the app -
  not parented and not always on top, and opened without taking the keyboard -
  so the vehicle's details can be read from it while they are typed into the
  portal. The picture has its own toolbar: zoom in/out, a percentage that
  resets to "fit", rotate left/right (turns always drawn from the original
  picture), and the mouse wheel zooms around the pointer while a zoomed
  picture is dragged with the mouse. One window is reused for the next
  certificate, it remembers the place and size the worker leaves it at (across
  restarts too), and it closes by itself when the form page is left (the policy
  saved, or the form cancelled). A PDF certificate is shown the same way when
  its bytes are already in hand.
* **Right-click an attachment for its own window.** Email pictures/files and a
  request's documents can be opened in a new window (one per file, so several
  can be compared) and printed from the same menu; see
  `docs/form-drafts-and-viewers.md`.
* **What the worker types into the portal is remembered for the visit.** The
  injected script reports the worker's own edits (never the app's fill) to the
  main process, keyed by the portal's input name/id. Every page load then types
  those values back into the matching empty controls, so moving forward, going
  back, or coming back from our form never shows an empty field for something
  already entered - a field the worker cleared stays empty. The memory lives
  only in the main process for the visit: a new visit starts clean and a saved
  policy clears it.
* **Closing reads the page once more.** "← Insurance" (and the dashboard's
  BulinsClose) scrapes the current page before the view closes, so a value
  typed after the page loaded (client name, address, a corrected number)
  reaches our form through `context.record`, not just the values that were
  there when the page loaded.
* **The Desktop watcher is started again** for the new visit, because it stops
  itself once it has the first policy/invoice PDFs (see `ScanDesktopPdfsOnce`).
  The new files are printed/attached exactly like the first visit's.
* **A new visit starts on the portal's first page; a resume returns to its
  page.** A new email, request or walk-in gets its own visit id and loads the
  start URL. "Bulins →" on the same form sends the same id, so the portal opens
  the page the worker left instead of starting a second server-side draft. A
  saved/completed policy ends the visit and the next one starts clean.

## Turning the Bulins form off

The **Settings** tab (admins and employees) carries the **Bulins form** switch.
It is a per-computer setting in `localStorage` (`bulinsWebForm`, kept by
`renderer/common.js`) and it is read at the moment a flow starts:

* **On (default)** - exactly the flow above: the portal opens, the worker types
  the policy there, and the form underneath only saves what it produced.
* **Off** - nothing is ever entered into Bulins: "+ Add insurance", a scan, an
  email card and a broker request all open the in-app form directly, the form's
  **"Bulins →"** button stays hidden, and the certificate step is skipped.
  Saving creates the insurance on our server (and answers the email / approves
  the request) with the values typed in the form.

The switch is read when the next policy starts, so it never pulls the rug from
under a portal visit that is already open. Turning it back on restores the
portal flow for the next form. The in-app form still asks for the policy and
blanc numbers exactly as before; those are whatever the office hands out when
the policy is not issued through Bulins.

## Skipping the printing steps (admins only)

The **Settings** tab shows a **Skip printing** card to admins only
(`userRole === "1"`). It is a per-computer switch, owned by the main process:
`userData/admin-settings.json` (`{ skipPrinting }`, read/written by
`src/adminSettings.js`). The renderer mirrors it in `localStorage`
(`skipPrinting`, `renderer/common.js`: `isSkipPrintingEnabled` /
`setSkipPrintingEnabled`) because the form page checks it synchronously when
the certificate step runs. `syncSkipPrinting()` (on every dashboard load, for
workers too - the switch is per computer, not per account) copies main's answer
into that mirror; the Settings switch goes through
`AdminSettingsSetSkipPrinting`, which main refuses to turn **on** for a
non-admin session (it uses the same `autonomousAdmin` flag the dashboard hands
over with `AutonomousSetAdmin`) and `AdminSettingsGet` / `AdminSettingsChanged`
keep every page in step.

While it is **on**, the printing steps the app does by itself are skipped:

* **The certificate step** (`renderer/AddInsurance`, `printViewerImage`): the
  blue Print button in the picture viewer no longer prints the certificate - it
  just accepts the tapped file as the certificate and opens Bulins (the dialog
  even says so, `pickCert.skipPrintHint`). No paper copy is required to go on.
* **The kiosk's scan print** (`PrintAutonomousScan` in `main.js`): the scanned
  certificate is not printed silently when the visit opens.
* **The downloaded PDFs** (the Desktop PDF print queue in `main.js`): the policy
  and invoice PDFs are still downloaded, read for their numbers, attached (a
  broker policy) or deleted/kept as before, but they are not sent to a printer -
  the queue settles them at once, so the watcher stops just like after a print.

While it is **off** (the default) everything prints exactly as before. The
manual Print buttons (attachments, the scan window, a request's documents) are
never affected: the switch only drops the prints the flow itself requires.
Turning it off again makes the next certificate step require its print again.

## The default printer and scanner (admins only)

The **Settings** tab shows a **Printer & scanner** card to admins only, next to
Skip printing. It stores two per-computer choices in the same
`userData/admin-settings.json` the switch lives in
(`{ skipPrinting, printer, scanner }`, `src/adminSettings.js`); both are
**empty by default**, which means automatic.

* **Printer** (`printer`, the OS device name, e.g. `Brother_QL_820NWB`). Every
  silent print goes to it: `PrintOptionsFor` in `src/main.js` - the one place
  that picks the printer for the certificate step, the kiosk's scan print, the
  downloaded policy / invoice PDFs and the manual Print buttons (they print
  silently too) - looks the chosen name up among the printers Windows lists and
  uses it **instead of** the Windows default. A chosen name that is no longer on
  the computer (printer removed, driver reinstalled) falls back to the Windows
  default and says so in the print log (`print.log`); automatic (`""`) is the
  old behaviour. The printers a computer offers come from
  `webContents.getPrintersAsync()` (`PrintersList`).
* **Scanner** (`scanner`, the scanner's device id). The kiosk's **Start
  scanning** button (`AutonomousScanNow` -> `scanFlatbedInto`) passes it to the
  scanner script as `SCAN_SCANNER_ID`; the script connects to that device when
  it is attached and otherwise falls back to the first flatbed scanner, and the
  scanner's name comes back in the answer and in `scans.log`. Automatic (`""`)
  is the first flatbed scanner. The scanners are listed with
  `Windows.Devices.Scanners.ImageScanner` (`ScannersList` -> `listScanners` in
  `src/scans.js`: `[{ id, name }]`), and next to them the built-in scanners that
  API does not list (see below).
* **The WIA fallback** (`WIA_SCAN_SCRIPT` in `src/scans.js`). `ImageScanner`
  only lists WIA devices whose device type is "scanner" (1): its selector
  carries `System.Devices.WiaDeviceType:=1`. A printer's built-in eSCL scanner
  (the in-box "Microsoft eSCL Class Driver", e.g. a Canon MF410 over USB) is a
  WIA device of type 65535, so the Windows scanner API sees nothing and the scan
  button says "No scanner was found on this computer." - although WIA itself
  has the device's `Scan` item. The fallback reaches it through WIA directly:
  the WIA device manager, the item's properties (nearest supported dpi, A4
  area, colour) and the stream-based banded transfer
  (`IWiaDataTransfer.idtGetBandedData`), with the interop C# compiled in memory
  by PowerShell 5.1 (no npm dependency). The picture comes back as a BMP (or
  the scanner's own JPEG/PNG/TIFF) and is turned into a JPEG in the temporary
  folder before it is moved into `Scans`. These scanners carry a `wia:` id
  prefix (`WIA_SCANNER_PREFIX`), so the Settings picker tells them apart and
  `scanFlatbedInto` asks the fallback script directly; when the chosen scanner
  is automatic (or a Windows scanner that is no longer attached) and the Windows
  scanner API answers "no flatbed scanner", the fallback answers instead. A
  scanner both paths see is listed once, under the Windows scanner API; when
  both a vendor WIA driver (type 1) and an eSCL class-driver device carry the
  same name, the vendor driver is preferred.

Both are read at the moment a print or a scan starts, so a change in Settings
takes effect on the next job - no restart. The setters
(`AdminSettingsSetPrinter`, `AdminSettingsSetScanner`) are answered for the app
window only, and choosing a device (anything but automatic) needs an admin
session - the same `autonomousAdmin` gate the Skip printing switch uses; the
card is drawn for admins only. A chosen device that is gone shows as Automatic
in the picker, which is what main falls back to.

## The 12-hour login, suggestions and vehicle defaults

* **The login is kept for 12 hours from the first manual login.** The login
  page's **"Запомни ме"** is ticked automatically. The credentials the worker
  submits are sent to the main process, kept in memory until the portal
  accepts them, then encrypted with Electron `safeStorage` in
  `%APPDATA%/…/bulins-credentials.json`. On the login page the stored pair is
  filled and submitted once. The portal's auth cookie (`IMSAuthCookie`, normally
  about an hour) and any session cookie are re-set to `firstLoginAt + 12h` on
  every page load and flushed to disk. An automatic login never extends the
  window. At 12 hours the encrypted pair is deleted (only the non-secret window
  start is kept, so a long-lived portal cookie cannot quietly sign the worker
  back in), the auth cookies are removed, auto-login is refused and the worker
  must enter the credentials again. A manual login within the window starts a
  new 12-hour window. Passwords are never written to the scrape files,
  diagnostics or logs.
* **The stored login belongs to one desktop account.** The app remembers which
  account stored the pair in `%APPDATA%/…/bulins-owner.json`. Signing out and
  back in as the **same** account keeps the 12-hour window (nothing is retyped).
  A **different** account signing in on the same PC clears the encrypted pair
  **and** the portal's persistent `persist:bulins` auth cookies, so the new
  account has to sign in to Bulins itself; it never inherits the previous
  worker's login. A credential file written before this marker existed is
  cleared on the next login for the same reason.
* **Client names and addresses are suggested from this PC's history.** A
  completed edit on `border.ClientFullName` / `border.ClientAddress` (and an
  owner name where one exists) is stored in
  `%APPDATA%/…/bulins-suggestions.json`, newest first, case-insensitively
  deduplicated and capped. The fields show a small dropdown once the worker
  starts typing (focusing or clicking the field alone shows nothing) and
  filter as more is typed; a saved policy also feeds the history. Login
  fields are excluded. Nothing is uploaded to the server.
* **The office's usual vehicle answers are filled in.** Купе defaults to
  Седан, Брой места to 5, Цвят to Бял, Предназначение to Лични нужди, Номер на
  свидетелство за регистрация на МПС to `0000000`, Вид МПС to `Лек автомобил
  до 120 Kw`, Брой врати to 5, Аларма and Имобилайзер to Да, and the ГГО Бонус
  box is ticked. Each is only filled while the portal still shows its untouched
  value (Купе's `- няма -`, an empty field, or a `--- изберете ---`/`- няма -`
  select); a worker, scan or request value always wins, and a field the worker
  cleared stays empty. The ГГО tick is remembered for the visit, so unticking
  it by hand is never undone. Seats stays a free text field and gets a 4–10
  dropdown on click; two digits are allowed so `10` can be typed.
* **The worker's own edits reach the form.** Page snapshots are taken when the
  document has loaded, before the plate/name/address are typed. The visit
  record therefore also folds in the remembered worker edits
  (`mergeRememberedInputs`), so a plate typed on VehicleStep is not lost when
  the worker finishes on the saved page. A completed field edit also triggers
  one extra page read, which captures values the portal filled in itself.
* **A portal error is recorded.** The portal's .NET
  `Object reference not set to an instance of an object` page/alert is written
  to `%APPDATA%/…/bulins-errors.log` with its URL, page title and a short
  excerpt. Our fill/defaults/navigation leave such a page untouched. Synthetic
  `blur` events are no longer sent by the fill pass, and the fixed page arrows
  are only shown when the document is ready and are debounced, so a partial
  postback is less likely. The 12-hour session removes the most likely cause:
  a postback after the portal's one-hour session has silently expired.
  It is now also **shown** (see "Errors" below).
* **Every Bulins error is caught and shown.** See "Errors" below.
* **The email or request has its own read-only window.** An email or a broker
  request opens its title, the latest description (or the broker's message) and
  the rows the portal is being filled with in an ordinary window beside the app
  (no parent, not always-on-top, shown without taking the keyboard), so it stays
  readable while the portal covers the form. The window opens **with the Bulins
  site** (see `OpenFlowInfoWindow` in `src/main.js`): the form never pops it up
  before the portal opens, nor after the visit ends. The window also shows the
  office's non-Turk tick and the panel's **Fill again** / **Clear filled**
  buttons; the ✓/• marks are pushed to it live. It remembers its place and size
  in `%APPDATA%/…/email-info-window.json`; its right-click menu offers **Copy of
  the selected text only** (disabled with no selection) and nothing that copies
  the whole area, and Ctrl+C copies the selection as well. The form header's **Email** button opens it on demand from the
  form. Nothing of it is attached to the portal page. It closes when the visit
  ends.

## Errors

Every Bulins failure is caught and shown, never left to the console:

| Where | What the worker sees |
| --- | --- |
| the portal page (the injected overlay) | a red **error box** at the bottom centre: the message, when it happened and its kind, `Details` (the excerpt / URL), `Copy` and `Dismiss`. It stays until dismissed and survives page loads (the list lives in the app) |
| the in-app form (`AddInsurance`) | the same list as a red **card above the Save button** (message, detail, kind + time, `Copy`, `Dismiss`), fed live by the main process and, once the visit closes, by the hand-off (`bulinsPrefill.errors`) |
| `%APPDATA%/…/bulins-errors.log` | one JSON line per error (`at`, `source`/`kind`, `url`, `message`, `detail`) |

What is caught (`BulinsController.noteError`, one entry per distinct unresolved
error, at most 40 per visit):

* the portal's own .NET `Object reference not set…` page/alert/console message
  (`portal-error`) and the portal's uncaught script errors (`page-script`);
* a page that failed to load (`did-fail-load` for the main frame, not an
  aborted/replaced navigation) or could not be opened (`page-load`);
* the renderer process crashing (`view-crash`);
* a policy PDF that failed to download after its one retry (`download`);
* the app failing to reach the page for its overlay/scrape/complete actions
  (`overlay`, `scrape`, `complete`);
* the saved 12-hour login being refused (`login`);
* a number left out because it does not fit its box (`number`) — from the
  portal record, the PDFs or the injected fill pass;
* a policy the Bulins site **saved without a policy number** (`policy-number`):
  the walk-in auto-save (at its deadline) and pressing Save without an 8-digit
  policy number both show "The Bulins site saved the policy, but no policy
  number came from it. Check the policy on the site and enter the number." The
  warning clears itself as soon as a valid policy number is in the field.
* a policy PDF whose **file name and printed number disagree**
  (`policy-number-mismatch`): the file name's number is kept (it is the default),
  and the worker is told — "The policy PDF "…" does not match its own number: the
  file name says X, the document prints Y. The file name's number (X) was kept -
  check the policy on the Bulins site." It stays until dismissed (or answered at
  Save), because the printed policy then carries a number other than the one being
  saved. The `_` / `/` spelling (`BG_02_ FI…` against `BG/02/FI…`) is the same
  number and never a mismatch.

**Saving with an unresolved error asks first.** Any unresolved error is a
question on every Save: "There is an unresolved Bulins error: … Are you sure
you want to save the policy with the error unresolved?" (`Cancel` keeps the
form and highlights the error, `Yes, save anyway` sends the policy and logs
the decision to `network.log`). The walk-in auto-save never answers that
question itself: with an unresolved error it reveals the pre-filled form with
the error instead of submitting. A `number` error resolves itself once the three
numbers are in the form in their own shapes; any other stays until dismissed.

The flow-info window (an email or a broker request) mirrors the visit's rows and
the non-Turk tick; errors are always in the portal page's error box and on the
form.

## The rules

* **The price is never read.** Our form always computes the tariff price, so a
  price on the portal is not stored, not shown and not saved. The scrape files
  in `%APPDATA%/…/bulins-scrapes` carry only the mapped fields and the page
  address - never the raw page. The auto-save uses the same tariff lookup; an
  unsupported duration/vehicle type or a missing tariff shows the form.
* **The facts come from the portal's own control names, the numbers from the
  PDFs.** `contract.ContractBegin`/`ContractEnd`, `border.ValidityMonths`,
  `vehicle.vehiclehp.id` ("Вид МПС") and `vehicle.dkn` (the plate) are matched
  by name, so a ДКН date can never land in the car number and the vehicle class
  by volume can never be taken for the vehicle type (see
  `src/bulinsScrape.js`). The period is also matched by its visible "Период:"
  label (and "Süre"/"Period"/"Срок") because its control name has varied, and
  its option text ("1 AY", "15 GÜN") is understood as well as a number of
  months. **The policy number is the one in the policy PDF's file name**
  (`BG_02_ FI<number>.pdf`) - that is the default value the office works with.
  The number printed inside the document (`BG/02/FI<number>`) is read as well and
  **confirms** it: the two are the same number written two ways (underscores in
  the file name, slashes on the page), so only the digits are compared. A
  document that prints another number keeps the file name's number and warns the
  worker (`policy-number-mismatch`, below); a file name with no usable number (a
  renamed PDF, `BG_02_ FI26192158 (1).pdf`, or an unreadable document) falls back
  to the printed value. The blank number comes from the sticker PDF; each field
  arrives as soon as its PDF has been downloaded. A broker request attaches its
  PDFs just like an email card.
* **The portal's report/list page is never read as the policy (the 27 series).**
  Bulins numbers a policy in the series of the year it starts in: `26 xxxxxx` for
  a policy starting in 2026, `27 000xxx` for one starting in 2027. The policy PDF
  prints that number (a 24.12.2026 sale for a 2027 start came down as
  `BG_02_FI27000435.pdf`, printing `BG/02/FI27000435`), but the visit also opens
  the portal's own **"Регистър на полиците" / "Списък на застраховки"**
  (`/ims/Reports/Insurances/index.isc`) - a search form with a "Номер на полица:"
  box that carries a *26-series* number (the number the portal is about to hand
  out), plus a plate and a date-range box. That page was scraped like the
  policy's own pages, so the box's number became the visit's `PolicyNumber` and
  then **replaced** the number the PDFs gave (`applyBulinsResult` for an email or
  a request, the pre-fill for a walk-in) - every advance sale in our database got
  a 26-series number Bulins' daily report does not have, and the Reconcile tab
  flagged them all. The report pages are now ignored: no scrape
  (`isPortalReportUrl` in `src/bulinsScrape.js`), no fill and no remembered edit
  (`reportPage` in `src/bulinsFields.js`), and a policy number that came out of
  a PDF is never replaced by a portal value (`policyNumberFromPdf` in
  `renderer/AddInsurance/AddInsurance.js`).
* **A number is accepted only in its own shape, and only once.** A policy number
  is 8 digits and the blank number 6 (the numbers this office issues), and one
  control may feed only one of them. The portal's real blanc box is
  `border.GFNumber`, printed "Единен номер на полица:" right after "Серия:"
  (captured 17.11.2026): its label contains "полица", but the whole phrase and
  the control name make it `BlancNumber` for the fill, the scrape and the kiosk
  wizard. The labels can also name both numbers at once ("Полица / Бланка №"),
  and its download has been seen naming the sticker / payment slip like the
  policy (`BG_02_ FI<number>.pdf`): the shape is
  what decides the field, so a 6-digit value never becomes a policy number and
  the two fields can never hold the same value. **A value in the wrong shape is
  not taken at all** - from the portal record (`extractInsuranceRecord`), from a
  remembered edit (`mergeRememberedInputs`), from the form's pre-fill
  (`bulinsPrefillValues`), from the PDFs (`pdfFields`) or into the portal's own
  fields (`runFill`) - and the worker is told instead of the value silently
  landing in the wrong box. A **VIN** (17 letters/digits) is never a number:
  `stickerNumberFromText` needs a 6-digit run to stand alone (so the last six
  digits of a VIN printed on the sheet are not a blank), a spaced VIN is removed
  before the plate is read, a shared "Полица / Бланка №" label yields no guessed
  target, and short keywords ("vin", "вид", "име", …) must match a whole word.
  A portal value that does not fit its field never replaces a good one; it is
  outlined (or left out) and written to `network.log`.
* **The broker's own files never come back to them.** The registration
  certificate is printed and viewed; the attachments are the policy/invoice PDFs
  the portal downloads to the Desktop. Both an email and a broker request use
  their own file list as the picker: no separate radio list repeats the files.
* **Every page load is filled.** Values are typed only into empty inputs, on
  every load of every page, so moving between the portal's pages - forward, back,
  or a page it redraws - never means retyping. A select still showing the
  portal's own `--- изберете ---` option counts as empty even though that option
  carries a value (`0` on the first page's country list, `-` on the vehicle
  make/model); a real choice such as `- няма -` is not empty. A value the worker
  has corrected is no longer empty, so it is never overwritten. "Clear filled"
  (the walk-in's panel, or the flow-info window of an email/request) puts the
  page back.
* **The vehicle form's own fields are filled too.** The VIN goes into the
  portal's `Рама:` field (the Bulgarian label is in the keyword list now), and
  the make, model, other make/model, vehicle type by volume, engine capacity,
  coupe, vehicle kind, seats, doors and alarm have their own targets. Exact
  option texts are preferred over a longer substring (`ЧЕРЕН` is not
  `ЧЕРЕН - ПЕРЛА`). The portal loads the model list after the make changes, so
  the fill pass is repeated a few times (never for ever) until the late fields
  exist. The alarm is the one select whose portal default `Да` may be replaced
  by a `Не` from the request.
* **A named control is that field's own box.** The portal names its controls
  (`vehicle.dkn`, `vehicle.RegistrationNumber`, `vehicle.rama`, …), so a control
  with a known name is filled before any control matched by printed label - and
  only by the field its name says. A printed cell holding several controls
  (a shared table cell or form row) gives none of them the neighbour's label:
  before this the Registration certificate no. (`Номер на свидетелство за
  регистрация на МПС:`) longer keyword claimed the VIN box (`Рама:`) whenever
  the shared cell came first, and the VIN showed the certificate number. A
  control whose cell is shared and that has no name is left empty instead of
  being guessed. The scan side has the same rule: a pure-digit run is never a
  VIN (`cleanVin` needs at least one letter).
* **A value that looks wrong is not thrown away.** A VIN that is not 17
  characters is still typed in (retyping it is the work this flow removes) and
  outlined in orange: an outline, never a filled background.
* **Nothing opens over the worker's work.** A scan that arrives while a form is
  open waits in the main process. The dashboard claims one scan at a time.
* **The page is kept usable.** The declaration and the ГГО Бонус box are ticked
  when their page opens, and the country defaults to Турция only while that
  field is still empty: a value from the scan, the request or the worker always
  wins, and unticking or rewriting either by hand is never undone. Fixed ←/→
  buttons at the bottom right click the portal's own arrows, so moving between
  pages never means scrolling to the bottom of the form. The arrows are created
  once and their sync is bound again on every injection (dom-ready carries
  `ready:false`, did-finish-load `ready:true`), so the first injection's
  `ready:false` never keeps them hidden on a finished page.
* **The portal's own date fields are used as they are.** No calendar is drawn
  into the employee's page: the portal's date inputs and its own calendar stay
  untouched. The kiosk wizard keeps its own calendar on its date cards (see
  `docs/autonomous-mode.md`).
* **The info panel is a walk-in's, and it folds.** A walk-in started with
  **"+ Add insurance"** keeps the panel in the page, folded - "Show info" opens
  it. A **scan** shows only compact fill, clear and certificate controls. Source
  markers sit beside fields, not in a floating OCR data panel. An email or a broker request draws no
  panel on the page at all: its rows, non-Turk tick and two buttons live in the
  flow-info window beside the app (see above).
* **Saving is confirmed, then the flow ends.** A walk-in completed on the
  portal shows its result as the dashboard toast; an email policy or a broker
  request shows the one-button dialog before the dashboard. Only a policy the
  server has acknowledged is announced as saved; a policy still waiting in the
  outbox keeps the dashboard toast and is delivered in the background. The
  portal view is closed before either, and the dashboard always opens on the
  email cards.

## Two walk-ins, one form

A walk-in starts either from **"+ Add insurance"** on the dashboard (the worker
types everything on the portal) or from a **scan** in `Desktop\Scans` (the OCR
values are typed into the portal, then merged into our form, and the scan image
is deleted only after the policy is saved). Both open the portal in the same
`walkin` mode and both end in the same form. When the portal cannot open, both
fall back to the in-app form; the scanned one hands its OCR values over instead
of losing them. The paper copies are the same two PDFs through the same flow
watch: they are printed as soon as the portal downloads them, while the worker
is still on the saved page, and the form that follows attaches to that watch
and receives the numbers it read.

## Broker requests

A request is leased to whoever opens it for three minutes. The dashboard takes
the lease and then opens the in-app form, exactly like an email card: the worker
sees the request's files, clicks the registration certificate, and presses the
blue button to print it and open Bulins. The form holds and renews the lease from
the moment it loads (it sits under the portal view, so it stays alive); a claim
whose form never loads simply lapses after three minutes.

The request's mode (**Експресна** / **Обикновена**) is written into its body as
`Mode: express|standard` and shown as a chip on the card and in the details
panel. An Express request carries the full set of vehicle facts the portal
needs; a Standard one carries only the policy details and the files, so the
employee has more to fill in.

Saving the policy sends `RequestId`; the server approves the request in the same
transaction and stores the attachments as the office's documents for the broker
(`broker_request_documents`).

## Scans (`Desktop\Scans`)

`src/scans.js` reads every picture/PDF dropped into `Desktop\Scans` with the
Windows OCR engine and turns the printed rows ("(A) PLAKA → 34CGR718") into the
values the portal's form wants - plate, VIN, engine number, make, model, year,
colour, registration date, vehicle class, fuel, engine size, owner name and
address. Those values are typed into the portal and merged into our form's
prefill; a long VIN never has to be retyped by hand.

A photograph is straightened and cropped before the engine reads it
(`src/scanOrient.js`, see `scan-orientation.md`): the blue outline made square,
the page turned upright by the QR code it prints bottom right - or, when that
cannot be read, by the OCR engine itself, which reads the certificate's printed
words in the right way up and only gibberish turned over - and cut to the
outline. The two 5x grayscale OCR panels stay in memory. The viewer uses a
temporary file removed on close or at the next clean startup. PDFs and TIFFs
are read as they are.

The folder is treated as something that can disappear: it is created on start,
re-created by a five-second heartbeat if it is deleted, and the listener is
re-attached when it dies (it does, silently, on some network folders). A scan is
read once its size stops changing; a file written in the last two minutes before
the app started is still picked up, older files are not. A failed OCR still opens
a blank walk-in form (the worker types it by hand). The image is deleted **only**
after the policy it produced was saved.

The OCR read itself is **kept in memory** (`ScanWatcher.reads` in `src/scans.js`):
the finished read of one file version - the fields, the mapped panel cells, the
straightened picture - is stored under that version's own signature
(`scanSignature`: size, mtime, birth, dev, ino) and handed over again as a copy
whenever the same picture is asked for a second time (a page of the visit
reopened, the wizard walked back and forth, the visit started again for the same
paper). The OCR engine is not run over the same photograph twice, so that is
instant; a newer write of the same name is a new version and is read afresh.

A new scan also opens **in its own window beside the app**, using the same
zoom/pan page as a broker attachment (PDFs use Chromium's viewer), and stays
open across page switches until closed or the scan ends. The window opens **when
the Bulins site opens for that scan** (or with the in-app form when the portal
is switched off or could not open) - a scan that merely waits in the queue
pops no window beside the app. The viewer shows the whole upright, trimmed colour
image, never the split grayscale OCR panels. The certificate icon reopens it.

**Отказ** abandons an unissued scan after confirmation; the form's Back button
offers the same choice. The original stays in Scans. A short-lived dismissal
marker outlasts the startup grace period so it cannot immediately reopen - it
only holds for the app's own **startup pass** (a file that was already in the
folder when the app started). A picture the scanner puts in Scans while the app
runs is read even when its identity is a dismissed one: the **same document
scanned again** is the identical file (same name, size and time), so the marker
matched it and the scan was dropped in silence - the kiosk showed "Scanning
now", nothing was read and the invitation to scan came back for ever. The
marker is dropped and the paper is read again (`ignore` in `SetupScans`,
`src/main.js`; the watcher marks the startup pass in `options.startup`,
`ScanWatcher.start` / `scan` in `src/scans.js`). An issued policy's record, or a
save still being cleaned up, is never read again however it lands: the same
paper must not be issued twice.
The cancellation control disappears on reaching the issued page, even at 0/2 PDFs.
Leaving an issued scan can instead defer the local save. The dashboard offers
**Довърши издадена полица** for the same worker and branch, never a new issuance.

`scan-state.json` stores recovery data and pending cleanup identities using
the outbox's local storage protection. Enqueueing stops automatic reopening but
never deletes the original. Only confirmed outbox delivery can delete the same
file version. A failed save keeps it. Cleanup retries on restart. Portal facts,
not the merged scan, supply the automatic tariff; conflicting PDF numbers require
manual review. The client does not export raw OCR to the Desktop.

## Autonomous mode (kiosk on a second monitor)

An admin can turn on **Autonomous mode** in the Settings tab: a kiosk window on
a second monitor runs a scanned walk-in by itself - the scan shows a reading
animation (a document with its lines lighting up under a reading beam), the
scan's own paper copy is printed silently (the upright picture cropped to the
certificate's blue outline), the portal opens in a dark touch wizard over the
kiosk window, filled from the OCR, the customer confirms the details with big
Back / Next / Issue buttons - or cancels the whole process and starts over, after
confirming - and the policy is downloaded, printed and saved with no worker (the
visit completes itself once both PDFs are here). The dashboard's own scan and
Bulins handling stands aside while the mode is on. See
`docs/autonomous-mode.md`.

## Where the code lives

| File | Role |
| --- | --- |
| `src/bulins.js` | the view: open/close, the saved page, downloads, completion, the injected bar and the fill pass, the visit's error list (`noteError`, the error log, the broadcast to the form) |
| `src/bulinsFields.js` | the keyword tables, the overlay (bar, walk-in panel, completion button, error box, non-Turk tick, suggestions/seats dropdowns, auto-login, error watcher) and the script typed into the portal |
| `src/bulinsScrape.js` | one page -> our fields by the portal's own control names, the remembered worker edits, and a visit's pages folded into one record |
| `src/bulinsPrice.js` | the walk-in charge shown on the saved-page banner (branch tariff + non-Turk) |
| `src/bulinsSeries.js` | the blank series ("Серия:") last used, per branch |
| `src/bulinsSession.js` | the 12-hour window and the auth-cookie re-write |
| `src/bulinsCredentials.js` | the encrypted, 12-hour login store |
| `src/bulinsOwner.js` | which desktop account the stored login belongs to (a different account clears it) |
| `src/bulinsSuggestions.js` | the local name/address history |
| `src/emailInfoHtml.js` | the flow-info window page (email/request text, portal rows, tick, buttons) |
| `renderer/infoWindowPreload.js` | that window's bridge: Fill again / Clear filled and the live marks |
| `src/scans.js` | the folder watcher, OCR, and what a scan gives the form |
| `src/scanOrient.js` | straightening and cropping a scan photograph (the outline, the tilt, the way up by the QR code, the crop) |
| `src/scanSplit.js` | splitting an upright certificate at the blue spine into its two panels; `panelCrops` cuts the outer border and drops the whole spine band for the panel reader (no spine = not split) |
| `src/scanPanels.js` | reading the certificate's two panels: printed grid rules/dividers, OCR words into cells, label dropping, shape cleaners/translations, the one-pass 5x greyscale read and the learned answers table |
| `src/main.js` | the IPC surface, the walk-in flow print watch and its attachment, the Desktop watcher, the scan queue and the guarded scan deletion, the certificate window |
| `renderer/portalPolicyFacts.js` | the portal's dates/period/vehicle type mapped onto the form's own values |
| `renderer/WorkPage/WorkPage.js` | who opens the portal, the request lease and its hand-off to the form, the scan prompt, the completed-walk-in hand-off, the Settings tab (the Bulins switch) |
| `renderer/AddInsurance/AddInsurance.js` | the certificate step, the switch back to the portal, the auto-save, the prefill and the save |
| `src/scanLifecycle.js` | scan identity, dismissal, issued-policy recovery and delivery state |
| `renderer/preload.js` | the bridge (`Bulins*`, `Scans*`); deletion is private to main |
| `renderer/bulinsViewPreload.js` | the view's bridge (`download`, `complete`, `payment`, `nonTurk`, `onDownloads`, `close`) |
| `renderer/common.js` | the strings (`pickCert.*`, `bulinsScan.*`, `bulinsField.*`, `scans.*`, `add.autoSave*`), the Bulins on/off setting (`isBulinsWebFormEnabled`) and its strings |
| `src/autonomous.js` | Autonomous mode: display picking, kiosk bounds, the settings file (`docs/autonomous-mode.md`) |
| `renderer/Autonomous/` | the autonomous kiosk page (idle / processing / done / error) and its walk-in start + auto-save hand-off |
