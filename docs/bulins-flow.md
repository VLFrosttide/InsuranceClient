# Bulins flow (walk-in, email and broker request)

The portal (`https://online.bulins.bg`) is opened in a `WebContentsView` layered
over the app, so the worker types the policy on the site they know. **The app
still saves it**: the insurance, the return email and the approval of a broker
request are all created by our own form, which opens filled in with what the
portal produced.

```
email card  →  pick + print the certificate  ─┐
"+ Add insurance" (walk-in) ──────────────────┼→  Bulins site, in a view
broker request card ──────────────────────────┘        │ worker types it
                                                       ▼
                                        "← Insurance" (top-left) closes the view
                                                       │
                       our form, filled from what the portal shows (and the
                       scan, when the walk-in started from one)
                                                       │
                                "Bulins →" (top-right) reopens the portal
                                over the form - and its result comes back
                                                       │
                                               worker presses Save
                                                       │
   insurance saved · portal closed · success confirmed · back to the email
   cards · certificate printed · email answered · request approved and its
   documents sent to the broker · cash and reports updated
```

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
  numbers the broker sent (his blanc batch).
* **The portal's result wins over the fields this page filled in itself.** The
  numbers of a policy made in the new visit replace the earlier visit's numbers;
  a value the worker typed on the form is never overwritten. An empty field is
  filled as usual.
* **The email's certificate step is not repeated.** The picker's own buttons
  print and open; once the form is up, the header button goes straight to the
  portal. The claim stays with the page throughout.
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
  address - never the raw page.
* **The numbers come from the policy PDFs, not from the page layout.** The
  Desktop watcher is started when the form opens, but its lower bound is the
  moment the flow STARTED (the card/button click, the scan), because the two
  PDFs were downloaded while the portal was still open - a later moment would
  make them look like older Desktop files and they would be ignored. A number
  the portal prints grouped (`26 170 121`) reaches the form as ONE value, exactly
  as the PDF reader stores it, so it passes the 8/6-character check instead of
  blocking Save. A broker request attaches its PDFs just like an email card.
* **The broker's own files never come back to them.** The registration
  certificate is printed and viewed; the attachments are the policy/invoice PDFs
  the portal downloads to the Desktop.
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
* **Saving is confirmed, then the flow ends.** Only a policy the server has
  acknowledged shows the success dialog (the return-email failure, if any, is in
  the same dialog); a policy still waiting in the outbox keeps the dashboard
  toast and is delivered in the background. The portal view is closed before the
  dialog, and the dashboard always opens on the email cards.

## Two walk-ins, one form

A walk-in starts either from **"+ Add insurance"** on the dashboard (the worker
types everything on the portal) or from a **scan** in `Desktop\Scans` (the OCR
values are typed into the portal, then merged into our form, and the scan image
is deleted only after the policy is saved). Both open the portal in the same
`walkin` mode and both end in the same form. When the portal cannot open, both
fall back to the in-app form; the scanned one hands its OCR values over instead
of losing them. The paper copies are the same two PDFs through the same watcher:
if the worker saves before the next one-second poll, one final scan queues what
is still on the Desktop, so a walk-in never comes out without its policy and
invoice.

## Broker requests

A request is leased to whoever opens it for three minutes. The form renews it
every minute, but the form is not loaded while the portal is over the dashboard,
so the dashboard renews it instead and stops (without giving it back) right
before loading the form, which renews it again immediately. A request whose
portal never opened is released at once, so the card is not stuck.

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
| `src/bulins.js` | the view: open/close, scraping, the injected bar and the fill pass |
| `src/bulinsFields.js` | the keyword tables, the declaration/country defaults and the script typed into the portal |
| `src/scans.js` | the folder watcher, OCR, and what a scan gives the form |
| `src/main.js` | the IPC surface, the scan queue and the guarded scan deletion |
| `renderer/WorkPage/WorkPage.js` | who opens the portal, the request lease, the scan prompt |
| `renderer/AddInsurance/AddInsurance.js` | the certificate step, the switch back to the portal, the prefill and the save |
| `renderer/preload.js` | the bridge (`Bulins*`, `Scans*`, `DeleteScanFile`) |
| `renderer/common.js` | the strings (`pickCert.*`, `bulinsScan.*`, `bulinsField.*`, `scans.*`) |
