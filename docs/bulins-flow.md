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
  same link is cancelled so nothing is printed twice.
* **A walk-in's paper comes out while the site is still open.** Main starts a
  flow watch on that page (before the links are clicked, so a preview
  downloaded earlier is not mistaken for the issued policy) and prints the
  policy, then the invoice, deleting each Desktop file once its print settles.
  When the form opens it attaches to the same watch - no second print - and
  receives the policy / blank / car numbers already read from the PDFs.
* **"Mark as completed" is the only way to finish the visit.** It sits on that
  page, starts disabled and turns clickable exactly when the policy and the
  payment slip are both here. Chromium's downloads and the watcher feed the
  same count, so one source alone can never stall it (or light it too early).
  The visit does not close by itself.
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
  (+5 € / +200 TRY). The info panel mirrors it, so it can be checked on any
  page.

## Switching between the form and the portal

The form's header has a **"Bulins →"** button whenever the portal is available
(the bridge exposes `BulinsOpen` / `BulinsStart`). It opens the portal over the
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
  earlier policy's number back in.
* **The portal's result wins over the fields this page filled in itself.** The
  numbers of a policy made in the new visit replace the earlier visit's numbers;
  a value the worker typed on the form is never overwritten. An empty field is
  filled as usual.
* **The certificate step is not repeated.** Once the form is up, the header
  button goes straight to the portal. The claim/lease stays with the page
  throughout. The picker is the attachment list itself: clicking a picture
  chooses it (accent outline) and opens its viewer. The **blue Print button that
  already exists in the viewer** prints the picture (opening its print window),
  marks it as the certificate (✓) and opens Bulins. The certificate step adds no
  other print button; the panel keeps only "Open without printing" and "Fill it
  in myself".
* **The certificate stays readable.** The moment the portal opens, the picture
  the worker printed is shown again in its own ordinary window beside the app -
  not parented and not always on top, and opened without taking the keyboard -
  so the vehicle's details can be read from it while they are typed into the
  portal. The picture has its own toolbar: zoom in/out, a percentage that
  resets to "fit", and the mouse wheel zooms around the pointer while a zoomed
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
* **A visit starts on the portal's first page.** The controller loads the start
  URL on every open and keeps only the newest visit's record, so an abandoned
  visit cannot hand the form an older policy's numbers.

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
  months. The policy number comes from the policy PDF's file
  name and the blank number from the sticker PDF; each field arrives as soon as
  its PDF has been downloaded. A broker request attaches its PDFs just like an
  email card.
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
  has corrected is no longer empty, so it is never overwritten. "Clear filled" in
  the panel puts the page back.
* **The vehicle form's own fields are filled too.** The VIN goes into the
  portal's `Рама:` field (the Bulgarian label is in the keyword list now), and
  the make, model, other make/model, vehicle type by volume, engine capacity,
  coupe, vehicle kind, seats, doors and alarm have their own targets. Exact
  option texts are preferred over a longer substring (`ЧЕРЕН` is not
  `ЧЕРЕН - ПЕРЛА`). The portal loads the model list after the make changes, so
  the fill pass is repeated a few times (never for ever) until the late fields
  exist. The alarm is the one select whose portal default `Да` may be replaced
  by a `Не` from the request.
* **A value that looks wrong is not thrown away.** A VIN that is not 17
  characters is still typed in (retyping it is the work this flow removes) and
  outlined in orange: an outline, never a filled background.
* **Nothing opens over the worker's work.** A scan that arrives while a form is
  open waits in the main process and is offered afterwards with a question.
* **The page is kept usable.** The declaration is ticked when its page opens,
  and the country defaults to Турция only while that field is still empty: a
  value from the scan, the request or the worker always wins, and unticking or
  rewriting either by hand is never undone. Fixed ←/→ buttons at the bottom
  right click the portal's own arrows, so moving between pages never means
  scrolling to the bottom of the form.
* **The info panel stays out of the way.** A broker request opens with it
  collapsed (its values are already on the form); a scan walk-in and the email
  flow open with it on show. "Show info" / "Hide info" toggles it.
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

The folder is treated as something that can disappear: it is created on start,
re-created by a five-second heartbeat if it is deleted, and the listener is
re-attached when it dies (it does, silently, on some network folders). A scan is
read once its size stops changing, an old file that was already in the folder is
never a trigger, and a failed OCR opens nothing. The image is deleted **only**
after the policy it produced was saved.

## Where the code lives

| File | Role |
| --- | --- |
| `src/bulins.js` | the view: open/close, the saved page, downloads, completion, the injected bar and the fill pass |
| `src/bulinsFields.js` | the keyword tables, the overlay (bar, panel, completion button, non-Turk tick) and the script typed into the portal |
| `src/bulinsScrape.js` | one page -> our fields by the portal's own control names, and a visit's pages folded into one record |
| `src/scans.js` | the folder watcher, OCR, and what a scan gives the form |
| `src/main.js` | the IPC surface, the walk-in flow print watch and its attachment, the Desktop watcher, the scan queue and the guarded scan deletion, the certificate window |
| `renderer/portalPolicyFacts.js` | the portal's dates/period/vehicle type mapped onto the form's own values |
| `renderer/WorkPage/WorkPage.js` | who opens the portal, the request lease and its hand-off to the form, the scan prompt, the completed-walk-in hand-off |
| `renderer/AddInsurance/AddInsurance.js` | the certificate step, the switch back to the portal, the auto-save, the prefill and the save |
| `renderer/preload.js` | the bridge (`Bulins*`, `Scans*`, `DeleteScanFile`) |
| `renderer/bulinsViewPreload.js` | the view's bridge (`download`, `complete`, `nonTurk`, `onDownloads`, `close`) |
| `renderer/common.js` | the strings (`pickCert.*`, `bulinsScan.*`, `bulinsField.*`, `scans.*`, `add.autoSave*`) |
