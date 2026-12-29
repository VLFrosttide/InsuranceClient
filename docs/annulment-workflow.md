# Annulments: the employee's request and the admin's decision

An insurance is annulled in two steps now. An employee may only **request** an
annulment; the annulment tax and who is at fault are the admin's decision, taken
in the dashboard's **Annulled** tab. Until that decision is made the policy keeps
counting as a normal one, because nothing has been refunded yet.

## Why a request is not an annulment

An annulment is a money movement: the price is refunded through the channel the
policy was paid through (cash drawer, card balance, broker balance), minus the
tax only when the party at fault is the one whose money the channel holds (see
"Who keeps the tax" below). All of that depends on the tax and on the fault,
which only an admin may decide. So a request stores **no** tax, **no** fault and
moves **no** money:

| Column | Meaning |
| --- | --- |
| `insurance.AnnulPending` | `1` while the request waits for a decision (default `0`, so every policy annulled before this feature is already decided) |
| `insurance.AnnulRequestedAt` | when the employee asked - **not** the day the tax lands on in the payroll (that is the day the annulment is decided, see below) |
| `insurance.AnnulRequestedBy` | which account asked |
| `insurance.AnnulMistakeId` | the payroll mistake a decision wrote, so a later tax correction updates that one instead of adding a second |

`Annulled` stays `0`, so reports, current cash, broker bills and the insurance
lists keep counting the policy at its price - the money is still held. The only
visible difference is the status ("Annulled · awaiting decision") and the amber
row tint (`tr.row-annul-pending`).

## Who keeps the tax

The tax is kept back from the money of the party AT FAULT, and the only party
whose money the policy's channel holds is the **broker**:

| Payer | Refund through the channel | Where the tax goes |
| --- | --- | --- |
| `broker` | price - tax | the broker's balance and the Broker part keep it |
| `worker` | the WHOLE price | the payroll of the policy's author (a mistake) |
| `none` | the WHOLE price | nowhere - a no-fault annulment is free |

So an employee-fault annulment - the one the payroll is docked for - never
raises the branch's cash: it is not counted in current cash, available cash, the
Daily report's "Balance from walk-ins cash" or the card/broker figures, because
the drawer/card/broker balance gave the customer the whole price back. The tax
is collected exactly once, out of the employee's salary. `annulmentRefund` and
`annulledChannelAmount` in `Requests/TierEndpoints.js` are the only place this
rule lives; the cash sums (`Requests/CurrentCash.js`, `Requests/Reports.js`) and
the client (`policyLedgerAmount`, the refund previews in `WorkPage.js`) mirror
it.

The broker's bill follows the same rule: an annulled policy is shown at its tax
(`AnnulFee`) only when the broker is at fault; an employee-fault or no-fault
annulment is **0** on the bill (line, breakdown, Excel and email) because the
broker was refunded the whole price - `db/brokerBills.js` (`policyAmount`,
`refundAmount`) mirrors the balance's `AnnulReason = 'broker'` rule, and a
policy annulled after its period was billed is corrected by the whole price for
an employee-fault / no-fault annulment.

## Endpoints

| Route | Who | What |
| --- | --- | --- |
| `POST /insurances/:blancNumber/annul` | role 2 | flags `AnnulPending = 1`; the payer/tax in the body are ignored |
| `POST /insurances/:blancNumber/annul` | role 1 | unchanged: decides and refunds in one call |
| `GET /admin/annulments` | admin | the waiting policies, oldest first, with the 1/9 suggestion and the author's payroll card |
| `POST /admin/annulments/:blancNumber` | admin | decides `{ payer, fee }`: stores both, refunds the whole price unless the broker pays the tax, returns the broker's money, writes the payroll mistake |
| `DELETE /admin/annulments/:blancNumber` | admin | refuses the request (only the flag is cleared - nothing was refunded) |

The decision is validated server-side: it only runs while `AnnulPending = 1` and
`Annulled = 0`, the payer must be `broker` / `worker` / `none`, and the tax must
be a non-negative number.

## The files on an annulment card

The admin decides with the policy's paperwork in view, so each waiting card
shows every file associated with the insurance:

* the broker's original photo from the insurance request that became the policy
  (`broker_request_documents.BlancNumber`, or the request's
  `InsuranceBlancNumber` for a photo saved before the back-link);
* the office's final files — the policy and invoice PDFs, plus their rendered
  page pictures;
* the photos attached to the current annulment card, and any earlier annulment
  card for the same policy (`broker_requests.TargetBlancNumber`).

`GET /admin/annulments` sends the current card's photos as `RequestDocuments`
and the rest of the dossier as `InsuranceDocuments`. Both are metadata only.
The office renders a final PDF's page picture when it needs a thumbnail and
fetches the stored file itself through
`GET /insurances/:blancNumber/documents/:docId?pdf=1`; without `?pdf=1` that
endpoint keeps returning the rendered picture. Clicking a tile opens the
attachment menu (new window, new window and print, or the default app), so an
admin can inspect the file and print/download it before submitting a decision.

The card hides a final PDF's rendered page pictures when the original PDF row
is present: they are the same document. A photo that only got a generated PDF
counterpart is not hidden — both the original picture and its PDF are shown.

## The tax box on the card

The 1 or 9 the server suggests is only a **pre-filled** figure. The admin types
the tax by hand, in a free field: any non-negative amount is accepted, decimals
included, written with a comma or a dot ("12,50" is 12.5). The box never snaps a
value back to the suggestion while typing, an emptied box keeps the suggestion,
and text that is not a number is refused with a toast before anything is sent -
so the decision always stores exactly what was typed. "No fault" locks the field
at 0, and the figure that was typed comes back if another payer is chosen again.

## The payroll mistake

When the employee is at fault (`payer = "worker"`) and the tax is above `0`, the
decision writes the tax as a **mistake** on the payroll of the policy's author
(`insurance.Author`) - and, because the tax is then not kept from the refund,
this is the ONLY place the money is collected:

* the amount is the tax, the description (`Reason`) is the **blanc number**;
* the day is the day the annulment is **decided** (`AnnulDate`), so a request that
  waited into another salary month is still paid from the month the annulment
  happened in, never from the month the policy was sold in or the month the
  employee asked in (a salary month is the calendar month: 1st -> its last day,
  `Requests/Payroll.js` owns the rule). Salaries are paid a **month back** - in
  December the November salary is paid - so a tax dated in December is docked
  from the December salary, which is paid in January;
* the payroll row is created on the spot when the payroll was never opened since
  the account was made (`Requests/Payroll.js` does the same);
* a test account, a suspended or deleted one, or a non-worker account is skipped
  - there is nobody to dock;
* correcting the tax or the fault afterwards through the insurance editor keeps
  that one mistake in step (or takes it back when the fault is no longer the
  employee's), and - because it already exists - it also keeps its day and its
  salary month, so a correction never moves a deduction into another month.

The tax then shows up under that person's card in the admin's **Employees** tab,
and in the worker's own month (below).

## The Employees tab for a worker

A role-2 account gets the Employees tab too, but `employeesView()` sends it to
`workerSalaryView()`, which reads `GET /payroll/me`: the signed-in worker's own
salary month (base salary, mistakes, what is left to pay) and nothing else. The
row is picked by the token's username, so a worker can never ask for somebody
else's salary; the whole payroll stays admin-only.

## Tests

* `test/server/annulmentDecision.test.cjs` - the request, the decision, the
  refund, the payroll mistake and the refusal, against the real server file.
* `test/server/payroll.test.cjs` - the salary month and `GET /payroll/me`.
* `test/client/annulledAndOwnSalary.test.cjs` - both new screens (cards,
  decision form, the worker's month) with a tiny DOM stub.
* `test/server/insuranceEditCash.test.cjs` - a worker's annul call only requests.
