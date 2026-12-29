# The blancs loaded in the kiosk printer

The kiosk's printer is loaded with pre-numbered blank policy forms (blancs),
stacked in order - the lowest number on top. This feature keeps track of that
stack so the policy the kiosk issues gets its blanc number by itself, and the
stack moves to the next sheet after every policy the kiosk finishes.

**Kiosk mode only.** The stack belongs to autonomous mode
(`docs/autonomous-mode.md`): a worker's own walk-in, a dashboard-completed
walk-in, an email policy and a broker request never take a blanc from the stack
and never move it on.

## What the admin sets

The **Settings** tab has a **Blancs in the kiosk printer** card, next to
**Autonomous mode** and like it **admins only** - the kiosk only runs for an
admin session, and the stack is part of its setup:

| Field | Meaning |
| --- | --- |
| Starting number | the lowest number in the stack - the sheet on top |
| Ending number | the highest number in the stack |

**Save** stores the stack and **Clear** removes it. Under the two inputs the
card says what the kiosk's form will offer next (`Next blanc: 175973 - 27 of 100
left`), or that nothing is loaded, or that the loaded blancs are used up.

Loading a **new** range starts again at its lowest number. Saving the **same**
range keeps the pointer where it was, so pressing Save again never hands out a
blanc that was already used.

## How the kiosk's form uses it

The kiosk hands its completed visit to the auto-save form
(`renderer/Autonomous/Autonomous.js` writes `bulinsPrefill` with
`autonomous: true`). `renderer/AddInsurance/AddInsurance.js` reads that mark
once (`KioskVisit`) and `prefillBlancFromStack` then puts the next blanc - the
lowest number still in the stack - into `BlancNumberInput` the moment the form
loads. That is the blanc the kiosk's auto-save needs: without it the form waits
for a PDF to bring one and then reveals itself for an employee.

**Before the portal opens.** `Autonomous.js` reads the same next blanc
(`nextPrinterBlanc` -> `nextBlancNumber`) and sends it as `fields.BlancNumber`
to `BulinsOpen`, so the kiosk wizard fills the portal's blanc box with the sheet
on top of the printer. That box is `border.GFNumber`, printed **"Единен номер
на полица:"** immediately after **"Серия:"** (captured 17.11.2026). Its label
says "полица", but the whole phrase and the control name map it to
`BlancNumber`, not `PolicyNumber` - in the fill pass, the kiosk wizard and the
scrape. Without this the wizard showed that control empty and the policy was
issued under whatever blanc the portal chose, not the number entered in
Settings.

* **Only the kiosk's own visit.** `KioskVisit` is false for every other form -
  a worker's walk-in, a walk-in the dashboard completed on the portal, an email
  policy and a broker request all keep their own blanc.
* **The printer's stack wins over a portal prefill.** The visit marks
  `BlancNumber` as authoritative (`overwriteFields`), so a number Bulins may
  have prefilled in "Единен номер на полица:" is replaced by the sheet on top
  of the printer. A value the worker typed in that box is still never
  overwritten. Other flows keep the empty-box-only rule: a number the Bulins
  portal record, the policy PDFs or the scan already put there always stays.
* **Not a typed value.** It is written with `autoFillNumber`, so it is marked as
  the form's own: a number the portal or a PDF brings later still replaces it
  (the portal issues the blanc of the crossing the kiosk is logged in at - see
  `docs/blanc-borrowers.md`).
* **Used up.** When the pointer sits past the ending number the box stays empty
  and the visit behaves exactly as before the feature existed.
* `Clear` on the revealed form refreshes the box with the next blanc (the stack
  only moves when a policy is really saved, so it is the same number).

## When the pointer moves

**One finished kiosk policy = one blanc.** `markPrinterBlancUsed` runs inside
the save handler of the form, after the submission came back finished - either
the server acknowledged it, or the outbox holds it and will deliver it. A save
that was rejected (validation, duplicate number, a blanc of another broker)
never reaches it, so a policy that was not saved keeps its blanc. The kiosk's
policy is printed by the same visit (the downloaded policy PDF is printed by the
walk-in print watch, on the top blanc of the stack), and a re-print with the
Print button does not move the stack again - the paper is already used.

A worker's policy never moves the stack, from the form or from any other flow.

## Where the state lives

| Piece | Path |
| --- | --- |
| The stack and the pointer | `userData/blanc-stack.json` (`{ start, end, next }`), owned by the main process |
| The rules | `src/blancStack.js` (Electron-free: normalize, load, save, `setBlancStackRange`, `advanceBlancStack`, `nextBlancNumber`, `blancStackRemaining`) |
| IPC | `src/main.js`: `BlancStackGet`, `BlancStackSet`, `BlancStackAdvance`, broadcast `BlancStackChanged` |
| Bridge | `renderer/preload.js`: `BlancStackGet`, `BlancStackSet`, `BlancStackAdvance`, `OnBlancStack` |
| localStorage mirror | `renderer/common.js`: `getBlancStack`, `setBlancStack`, `nextBlancNumber` (key `blancStack`) |
| Settings card | `renderer/WorkPage/WorkPage.js`: `blancStackSettingsCard` (admins only, next to the kiosk card), `syncBlancStack` (run on every dashboard load) |
| The kiosk's mark | `renderer/Autonomous/Autonomous.js` writes `autonomous: true` into the `bulinsPrefill` hand-off; the form reads it as `KioskVisit` |

`next` is the next blanc to use; `end + 1` means the stack is used up. The
renderer mirrors main's answer in `localStorage` because the form page reads the
next blanc synchronously when it loads, before anything could be awaited. The
form moves the stack on through `BlancStackAdvance` and mirrors the answer main
returns, so the dashboard and the next kiosk visit always see the same number.

The file and the mirror are per computer: the blancs are physically in that
computer's printer.

## Checking it

```sql
-- is the blanc really a policy's key on the server?
SELECT BlancNumber, PolicyNumber, Author, CreationDate
  FROM insurances WHERE BlancNumber = ?;
```

The app writes one line per change to the console and to
`userData/logs/blanc-stack.log`:

```
2026-01-05T08:12:44.102Z loaded 175900-175999, next 175900.
2026-01-05T08:14:02.771Z blanc 175900 used; next 175901.
```

The form's own hand-off lines (`the blanc number 175900 came from the printer's
stack`) go to the shared numbers log (`userData/logs/network.log`), like every
other number fill.

`node test/client/blancStack.test.cjs` (or `npm test`) covers the module, the
IPC, the mirror, the Settings card and the form's fill/advance.
