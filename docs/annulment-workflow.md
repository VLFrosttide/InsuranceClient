# Annulments: the employee's request and the admin's decision

An insurance is annulled in two steps now. An employee may only **request** an
annulment; the annulment tax and who is at fault are the admin's decision, taken
in the dashboard's **Annulled** tab. Until that decision is made the policy keeps
counting as a normal one, because nothing has been refunded yet.

## Why a request is not an annulment

An annulment is a money movement: the price minus the tax is refunded through
the channel the policy was paid through (cash drawer, card balance, broker
balance). All of that depends on the tax and on the fault, which only an admin
may decide. So a request stores **no** tax, **no** fault and moves **no** money:

| Column | Meaning |
| --- | --- |
| `insurance.AnnulPending` | `1` while the request waits for a decision (default `0`, so every policy annulled before this feature is already decided) |
| `insurance.AnnulRequestedAt` | when the employee asked - also the day the tax will land on in the payroll |
| `insurance.AnnulRequestedBy` | which account asked |
| `insurance.AnnulMistakeId` | the payroll mistake a decision wrote, so a later tax correction updates that one instead of adding a second |

`Annulled` stays `0`, so reports, current cash, broker bills and the insurance
lists keep counting the policy at its price - the money is still held. The only
visible difference is the status ("Annulled · awaiting decision") and the amber
row tint (`tr.row-annul-pending`).

## Endpoints

| Route | Who | What |
| --- | --- | --- |
| `POST /insurances/:blancNumber/annul` | role 2 | flags `AnnulPending = 1`; the payer/tax in the body are ignored |
| `POST /insurances/:blancNumber/annul` | role 1 | unchanged: decides and refunds in one call |
| `GET /admin/annulments` | admin | the waiting policies, oldest first, with the 1/9 suggestion and the author's payroll card |
| `POST /admin/annulments/:blancNumber` | admin | decides `{ payer, fee }`: stores both, refunds, returns the broker's money, writes the payroll mistake |
| `DELETE /admin/annulments/:blancNumber` | admin | refuses the request (only the flag is cleared - nothing was refunded) |

The decision is validated server-side: it only runs while `AnnulPending = 1` and
`Annulled = 0`, the payer must be `broker` / `worker` / `none`, and the tax must
be a non-negative number.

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
(`insurance.Author`):

* the amount is the tax, the description (`Reason`) is the **blanc number**;
* the day is `AnnulRequestedAt`, so approving a few days later never moves the
  deduction into another salary month (a month runs 11th -> 10th);
* the payroll row is created on the spot when the payroll was never opened since
  the account was made (`Requests/Payroll.js` does the same);
* a test account, a suspended or deleted one, or a non-worker account is skipped
  - there is nobody to dock;
* correcting the tax or the fault afterwards through the insurance editor keeps
  that one mistake in step (or takes it back when the fault is no longer the
  employee's).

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
