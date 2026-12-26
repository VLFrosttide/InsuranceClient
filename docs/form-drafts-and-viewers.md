# Form drafts and attachment windows

Two client-side behaviours live entirely on the worker's PC:

- the AddInsurance **form draft** - what the worker typed survives leaving and
  reopening the form;
- the **attachment windows** - right-clicking an attachment opens it (and/or
  prints it) in its own window, with several open at once.

Neither writes anything to the server. The draft keys and the remembered Bulins
values are described here so a stale draft can be recognised and removed.

## The AddInsurance form draft

Every value in the form (`.FormInput`, including the starting date, duration,
vehicle type, currency, cash / non-Turk / card-fee ticks and the reply box) is
kept while the worker types.

| Where | What |
| --- | --- |
| `localStorage` key `addInsuranceDraft:walkin` | the walk-in form |
| `localStorage` key `addInsuranceDraft:email:<messageId>` | the form opened from one email card |
| `localStorage` key `addInsuranceDraft:request:<requestId>` | the form opened for one broker request |
| IndexedDB `insurance-form-drafts` / store `files` | the dropped / Desktop files of that same form (base64, capped at 25 MB) |

Rules:

- **The key names the policy**, so a draft can never move to another customer.
  Reopening a different email or request starts empty. A walk-in has no id of
  its own, so its draft is dropped by the dashboard whenever a NEW walk-in
  starts (the add button, an auto-save hand-off, a scanned walk-in or the PDF
  watcher hand-off, `clearWalkInDraft` in WorkPage.js) - a Back/reopen of the
  same form keeps it.
- **A draft beats the pre-fills.** The broker request, the scan, the portal's
  own result page and the PDF watcher only fill fields that are still empty;
  the restored draft is applied after them, so the worker's own earlier edit
  wins.
- **A restored number is still checked.** The policy / blank / car numbers must
  have the form's shape (a policy number is 8 digits, the blank 6); a restored
  value that does not fit is left out, and a restored number may still be
  corrected by the PDFs (it is not the worker's typing).
- **The restored values are sent to the portal again.** The draft is restored
  after the form's portal baseline is taken, so they are not mistaken for the
  form's starting values.
- **A newer portal result may replace a restored value** (it is the worker's
  latest action); a value typed on the current form is never replaced. The PDF
  reader still only corrects values it wrote itself.
- **Cleared** on a saved or queued policy (before the dashboard opens) and on
  the form's Clear button. **Kept** on Back, on a failed save and after a reply,
  so the worker can return to it.
- Drafts older than 7 days are pruned on load.

### Removing a draft by hand

In the dev version the profile is `%APPDATA%\Insurance (dev)`; the installed app
uses `%APPDATA%\Insurance`. The draft values are in the renderer's Local Storage
(DevTools -> Application -> Local Storage) and the files in
`IndexedDB -> insurance-form-drafts`. A corrupt or unwanted draft can be removed
there; opening the form again with no draft simply starts empty.

## Right-click on an attachment

Every attachment the form or the dashboard shows - email pictures and files,
broker-request documents and the files dropped on the form - has a right-click
menu:

| Item | What it does |
| --- | --- |
| **Open in a new window** | opens one independent window for this file |
| **Open in a new window & print** | the same window, plus a silent copy on the printer |
| **Open with the default app** | the OS application for that file, no window |

- Every open creates a **new** window, placed beside the app and cascaded, so
  several attachments of one policy can be read side by side. Leaving the form
  (Back, Save) closes them, like the certificate window.
- A **picture** uses the shared zoom/pan/rotate page: toolbar (−, 100 %, +,
  fit, ⟲, ⟳, print), wheel zoom around the pointer, drag to pan, `+` `-` `0`
  keys. Rotations are always drawn from the original picture, so repeated
  quarter turns never degrade it; the window refits the turned picture. The
  window's print button reprints the file without reopening it — and when the
  picture was rotated, it prints the turned picture the worker sees.
- A **PDF** in the attachment list is delivered to the card as its rendered
  first page, so it behaves exactly like a picture: click = the picture viewer,
  right-click = this menu on that picture, Print = that picture. (A PDF the
  card receives from the broker-facing endpoints is still a PDF and keeps
  Chromium's own viewer.) See `docs/attachment-downloads.md`.
- A file the in-app window cannot render (Word, Excel, ...) only offers
  **Open with the default app**.
- Text inputs keep the normal Copy/Paste menu; only attachment elements
  intercept the right click.
- **Copying from the pop-up windows.** The attachment windows, the certificate
  window, the flow-info window and the in-app modals (the `#Modal` dialogs and
  the confirmation dialogs) let the worker select text and copy it with
  **Ctrl+C**. The right-click menu of the picture / PDF windows offers **Copy**
  (the selected text of a PDF, enabled with a selection) and **Copy image** (the
  picture under the pointer), plus Paste for a field; the read-only info window
  keeps its Copy-only menu. `EnableCopyShortcut` in `src/main.js` wires Ctrl+C on
  every window the app opens (the application menu is removed, so the shortcut
  is not left to a menu accelerator).

## Remembered Bulins values

Values the worker types **straight into the Bulins portal** (not through our
form) are kept by the main process for the rest of the visit
(`BulinsController.rememberedInputs`, memory only) and typed back into the
matching empty controls on every later page. See `docs/bulins-flow.md`.

- Identity: the portal's stable input `name` first, then `id`, then the visible
  label.
- Only the **worker's own** events are captured (`event.isTrusted`), never the
  app's fill, the declaration tick or the country default.
- A **cleared** field is remembered as cleared: it stays empty even when our
  form still has an older value for it.
- On a **form -> portal** switch the form's values win for the fields it sends,
  until the worker edits that field in the portal. Portal-only values (client
  name, address, passport, ...) always come back.
- The memory is cleared when a new visit starts and when the policy is issued or
  completed; the remembered input *values* are never written to disk.

## Blank series (`Серия:`)

The portal's `border.Series` field is the blank sticker's series. A branch works
through one series for many policies, so the last used value is kept in
`bulins-series.json` (userData), **per branch**, and typed into the still-empty
field on every visit. A value the worker types always wins; changing or clearing
it replaces the stored one. Unlike the per-visit remembered values above, this
one survives the visit and an app restart.

## Other local Bulins files

These are separate from `rememberedInputs` and live in the app's `userData`
profile (nothing is uploaded to the server):

| File | What it holds | Lifetime |
| --- | --- | --- |
| `bulins-credentials.json` | The Bulins username/password, encrypted with Electron `safeStorage` | Starts at the **first manual login**; the encrypted pair is deleted at `firstLoginAt + 12h` (a non-secret window-start marker remains so a long-lived cookie cannot sign back in), at once when an automatic login is rejected, or when a **different desktop account** signs in on this PC |
| `bulins-owner.json` | The desktop app account the stored Bulins login belongs to (plain text - not a secret) | Updated at every app login; a different account clears `bulins-credentials.json` and the portal's cookies, so the same account keeps the 12-hour login and another account never inherits it |
| `bulins-suggestions.json` | Client names/addresses typed on the portal, newest first | Kept until the profile is deleted; capped and never uploaded |
| `bulins-errors.log` | One JSON line per Bulins error the app caught: the portal's own .NET `Object reference...` page/alert (`source` `page`/`console`), a page that did not load, a crash, a PDF that did not download, a refused auto-login, a number that did not fit its box, a policy saved without a policy number - with `at`, `kind`, `url`, `message`, `detail` | Append-only diagnosis file |
| `email-info-window.json` | The flow-info window's place and size | Restored on the next email or broker request |
| `bulins-scrapes/*.json` | The mapped fields of every visited page (no raw page, no price) | Bounded history |

The **flow-info window** (an email or a broker request while the portal covers
the form) is read-only and selectable. It shows the email/request text, the rows
being typed into the portal (✓ typed / • not), the non-Turk tick, and the
panel's **Fill again** / **Clear filled** buttons; main pushes the page's live
marks to it. It belongs to the visit: main opens it the moment the Bulins site
opens and closes it when the visit ends - the form never pops it up by itself.
Its right-click menu has one item, **Copy**, enabled only when text
is selected; it never copies the whole title/body for you. A walk-in has no such
window: the manual walk-in has a folded panel. A scanned walk-in instead shows
compact controls, markers by the fields and the certificate in its own window.
