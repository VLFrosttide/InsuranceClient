# Bills tab and handover credit

The client's **Bills** tab (admins and employees; there is **no Bills tab in
the broker client**) lists **every live broker**. A broker with at least one
active (`open`) bill is paid here: the employee picks one bill from the dropdown
and records its payment. A broker with **no open bill** is listed too (its
period / left to pay / status are dashes) with an **Add balance** action, so
money a broker leaves upfront (as credit) can be recorded for it from the Bills
tab - employees never need the Brokers tab for that and never see a balance.
**Every bill is paid on its own** - bills are never merged into one
running total: an unpaid bill of an earlier period stays open with its own
amount and is paid separately, and the payment goes to the one bill that was
picked (whatever method is used). One bill at a time is normal; the procedure is
simply repeated for the next bill.

## How the selected bill is calculated (same as the website)

The Bills tab shows the selected bill as a running account, calculated the same
way as the website's bills table (`InsuranceWebsite/dashboard.js` `billFigures`):

- **Period** — the bill's `periodStart – periodEnd`, shortened to
  `15–31.12.2026` / `01–14.01.2027` (the ending day carries the month and year;
  a range crossing a month keeps the starting month and one crossing a year
  keeps both years).
- **Prev. period** (`carried`) — the balance brought over from the previous
  period, from the period's opening/closing balance in the broker history
  (`GET /brokers/:id/history?since=<periodStart>&until=<day after periodEnd>&page=1&pageSize=1`):
  `carried = closing + paid − (charges − refund)`. Shown signed like a balance:
  owed is negative (warning colour), a credit positive (green). Without a
  ledger it falls back to the bill's stored `carriedOver` (0 for the server's
  period-end-debt bills, whose amount already nets everything).
- **Owed for period** — `total − carried` = `charges − refund`.
- **Total** — the two summed: `carried + (charges − refund)` (equals
  `closing + paid` when the ledger is present). Shown credit-positive /
  debt-negative: a positive figure (`+28.00`, very light green) is credit
  overflowing into the next bill, a negative figure (`-159.00`, red) is still
  owed, and `0.00` is settled (very light green).
- **Payments during the period** (`paid`) — the money counting for the bill: a
  payment **connected** to it (`BillId`) whatever its day, an **unconnected**
  one whose local `CreatedAt` day falls inside `[periodStart, periodEnd]`, a
  leftover of another payment that spilled onto it (the oldest bill still owing
  first), and, for a bill struck for the period-end debt, all of the period's
  own payments — those are already inside the bill's `amount`, so the allocator
  leaves them out (they can neither fill its need a second time nor spill onto
  another bill) and the figures add them back. Read from every page of
  `GET /brokers/:id/history`, **plus the handover credit applied to the bill**
  (`creditApplied`). A hand-over already counted in the period is not counted
  twice; the carried balance still uses only the period's own movements.
- **Left to pay** (`payable`) — closed bill: 0. Open, not adjusted:
  `max(0, total − paid)` where `paid` is the deduplicated payments figure
  above (the period's payments plus the handover credit applied, a hand-over
  never counted as both). Open, admin-adjusted: `max(0, amount − paid)` (or
  `amount − creditApplied` for a bill that already nets its period's
  payments). No ledger: `max(0, amount + carried − paid)`. A hand-over made
  inside the period is a payment of the period **and** the credit applied to
  the bill, so subtracting the two separately would show a bill that still owes
  money as covered.
- **Status** — `Paid`, `Included in a later bill`, `Check with the office`
  (amount above charges + stored carried), `Covered by credit`,
  `Covered by payments`, `Partly covered`, `Adjusted`, `Open` — the website's
  wording and order of precedence. An open bill with nothing left to pay
  (`payable` 0) whose figures show a credit (a negative carried balance or a
  credit total) is **Covered by credit**, not Open.

The period history reads run in the background after the table paints (per
view, at most 4 at a time, cached for the view); a failure falls back to the
bill's own figures exactly like the website. The **detail columns** (Prev.
period, Owed for period, Total, Payments during the period) are admins only:
the server sends an employee the final sum only (no charges, no credit and no
balance history), so they see Period, **Left to pay** (the bill's outstanding
amount), Status and the actions.

## Annulled policies on a bill

An annulled policy is charged its **annulment tax** (`AnnulFee`) only when the
**broker** was the one at fault (`AnnulReason = 'broker'`) - the case where the
refund kept the tax back. An **employee-fault** or **no-fault** annulment refunded
the broker the WHOLE price (the tax is docked from the employee's payroll, or is
not charged at all), so its bill line, `byType`/`byDuration` sum and the attached
Excel/email show **0**, exactly like the broker's balance
(`Requests/Brokers.js recalculateBrokerBalance`). The policy is still counted as
annulled (`AnnulledCount`, the breakdown's `annulled` count). A policy annulled
after its period was already billed is corrected the same way: the bill (or the
next one, as a credit) is lowered by the whole price for an employee-fault /
no-fault annulment, by `price - tax` for a broker-fault one
(`db/brokerBills.js reconcileAnnulments`).

The table has no Bill-count, 72-hour-window, Handover-credit or
Quick-breakdown column (the admin quick breakdown and the handover-credit
payment method remain in the Pay dialog). Handover credit shows in **Payments
during the period** as it is applied to the bill. The table is sortable by **ID**,
**Prev. period**, **Owed for period**, **Total**, **Payments during the period**,
**Left to pay** and **Status**; the **Name** header is a filter input with
"Name" as its placeholder. The broker **name** is colour-coded (never the whole
row, and no name pills): **light blue** — a bill's cut-off was skipped;
**reddish pink** — the broker is cut off or a bill's grace ends today / has
ended (`dueBy <= today`, or `cutOffFrom <= today` when `dueBy` is missing), so
it will be cut off; **light green** — grace time is still left, or the selected
bill's figures show nothing left to pay (`payable` 0: covered by credit /
payments). A bill with nothing left to pay never counts as a cut-off threat
(an actually latched cut-off, `row.cutOff`, still shows pink), and the name is
repainted when the bill's figures arrive or the bill is switched. Clicking the
broker's name opens its balance history (for users allowed to see the balance;
an employee's name stays plain text).

## Seeing bills that are already paid (Unpaid / Paid switch)

The unpaid list (`GET /brokers/bills/unpaid`) holds every live broker, so a
broker whose last bill is settled stays in the tab with no bills to pay. To find
an older, paid bill the admin switches the tab to **Paid**
(next to **Unpaid** at the top right of the tab): the switch reads the admin
bill list `GET /brokers/bills?status=paid` (newest period first) and shows one
row per settled bill — broker (its name still opens the balance history),
ID, period, total, status (**Paid**), when it was paid, who recorded the
payment and by which method (`Branch cash`, `Hand over to the owner`,
`Use handover credit`). The table is sortable and read-only. The switch is
offered to admins only: `GET /brokers/bills` is an admin endpoint, so an
employee keeps the unpaid table and its Pay / Add balance actions.

The same paid bill is also named on the broker's **balance history** page (the
**Bill** column of the payment row says `#12 · 15–31.12.2026`) and in the
**Connect to bill** picker, which reads `GET /brokers/:id/bills` and lists
every bill of that broker, paid ones included.

## Recording money a broker leaves upfront (paying more than the bill)

A broker may hand over more than the bill asks for (leaving money upfront as
credit). The **Pay** dialog of the Bills tab takes an **Amount received** field
that opens on the bill's **Left to pay** and may be larger; it is available for
`Branch cash` and `Hand over to the owner` (not for `Use handover credit`, which
moves no new money). An amount **below** the left to pay is refused by the
client and by the server (`amount is below what is left to pay`) — a bill is
paid in full or not at all. The selected bill is settled as usual and the
excess stays on the broker's balance as credit for the next bill:

- `increase` — the whole amount is recorded as an `increase` payment for the
  bill (`total` = the money received, `creditKept` = the excess); the balance
  goes positive and `reconcileBillCredit` settles any other open bill from it,
  while the period-end balance lowers the next bill.
- `handover` — the whole amount is recorded as a `handover` payment and as
  bill credit; the selected bill spends what it needs and the rest stays as
  available handover credit (`creditAvailable`) for the next bill.

The worker's success toast names the leftover (`Bill paid — {amount} kept as
credit`). Employees still have no Brokers tab and see no broker balance: the
money is entered on the bill itself, never by reading a balance. Only an admin
may backdate such a payment; a worker always records "now".

## A broker with no open bill - Add balance (money upfront)

Every live broker is listed, even with nothing to pay. Such a row has dashes
for the bill dropdown, period, left to pay and status, and its action is
**Add balance** (admins and employees). It records money the broker leaves
upfront straight on the broker's balance with the same two movements the
Brokers tab uses:

- `Branch cash` → `POST /brokers/:id/increase` (money taken at the worker's
  branch: Cash from Brokers; `reason` required, the dialog prefills
  `Upfront payment (credit)`);
- `Hand over to the owner` → `POST /brokers/:id/handover` (requires
  `Recipient`, no branch; also becomes handover credit and spends itself on the
  oldest open bill, if any).

The money stays on the broker's balance as credit and the next bill takes it
off (`reconcileBillCredit` / the period-end balance). Only an admin may pick an
earlier day/time; a worker always records "now". The admin KPI counts only the
brokers that actually have an open bill (`outstanding.brokers` is the same
count).

## Permissions (enforced by the server)

| Data | Admin (1) | Employee (2) |
| --- | --- | --- |
| Every live broker listed, totals, outstanding | ✅ | ✅ |
| Pay more than the bill (excess stays as credit) | ✅ | ✅ |
| Add balance upfront for a broker with no open bill | ✅ | ✅ |
| Quick breakdown (durations, annuls, credits, sub profit) | ✅ | ❌ stripped server-side |
| Pay by branch cash (`increase`) | ✅ | ✅ |
| Pay as a handover (`handover`) / spend credit (`credit`) | ✅ (may backdate) | ✅ (now only) |

The broker receives the breakdown in the **bill email and the attached Excel
file** (`Mail/brokerBillExcel.js`), which is sent to the billing addresses in
`broker_billing_emails` only (never the work addresses in `broker_emails`). A
sub-broker's bill goes to its main broker.

## Endpoints

- `GET /brokers/bills?status=open|paid|all` — admin. Every bill of every broker
  (newest period first) for the **Paid** mode of the Bills tab and the admin
  audit; `brokerName` and `brokerCode` travel with each row.
- `GET /brokers/bills/unpaid` — roles 1 & 2. **Every live broker**, ordered by
  urgency (oldest `cutOffFrom` first); brokers with nothing to pay follow, by
  name, with `bills: []`, `billCount: 0`, `oldestBillId: null`,
  `outstanding: 0`. `outstanding.brokers` counts the brokers with open bills.
  Admins get each bill's `breakdownInfo` (with `byDuration`); employees get
  `stripBillDetail` (total only).
- `POST /brokers/:id/bills/:billId/pay` — body `{ paymentType, amount?, branch?,
  Recipient?, CreatedAt?, TzOffset?, date?, time? }`. Pays **this one bill only**
  (there is no pay-all route); a bill that is no longer open is refused (400
  "This bill is no longer open for payment"). Every method pays the bill that
  was picked - handover and credit are not pushed onto the oldest bill:
  - `amount` (optional, `increase`/`handover` only) — the money received: at
    least the bill's **outstanding** (`Amount − CreditApplied − PaymentsApplied`),
    refused below it (400 "amount is below what is left to pay") and refused when
    not a positive number. Above the bill is a broker paying upfront: the excess
    stays on the balance as credit (`creditKept` in the response) and the next
    bill takes it off. Without it the payment is exactly the outstanding.
  - `increase` — branch cash for the selected bill; records an `increase`
    payment for `amount` (default: the **outstanding**).
  - `handover` — broker paid the owner directly: requires `Recipient`, carries
    no branch; records a `handover` payment of `amount` **and** adds it as bill
    credit, which is spent on the selected bill (one bill per operation); the
    rest stays as available handover credit.
  - `credit` — spends handover credit already on the broker on the selected
    bill (no new payment row; `amount` is ignored).
  - Only an admin may pass `date`/`time` (backdating, same rule as the manual
    hand-over/increase movements); a worker always records "now".
- `POST /brokers/:id/handover` (Brokers tab) also creates bill credit and spends
  it on the oldest open bill (it has no bill in mind), so a handover recorded
  anywhere settles the oldest bill automatically.
- `PUT /brokers/:id/payments/:paymentId/bill` (admin) — body `{ billId }`: the
  bill the payment settles, or `null`/empty to take it off the bill. The server
  stores `BillId` on the payment and its billing period follows that bill
  (`BillingPeriodStart/End`), so the Profits report counts the money in the
  bill's period whatever day it was paid on; disconnecting puts the period back
  to the payment's own day. The amount, the broker's balance and the bill's
  `Amount` never change. The connection **does** record the money on the bill:
  `reconcilePayments` (`db/brokerBills.js`) puts the broker's live payments on
  its open bills as `PaymentsApplied`, so a bill whose payment covers it shows
  nothing left to pay, leaves the unpaid list and cannot cut the broker off —
  and disconnecting gives the money back (a re-evaluation of the automatic
  cut-off runs right after the link). A payment of another broker or a
  soft-deleted one, or a bill of another broker, is 404.
  In the UI the **Bill** column of every list that shows a broker payment — the
  Brokers tab balance history, the Current cash day ledger and the Cash from
  brokers table — names the connected bill (`#12 · 15–31.12.2026`) or, for an
  admin, offers **Connect to bill**; clicking it opens the picker (or
  **No bill**). Everyone else only reads the label. In the Bills tab a payment
  connected to a bill counts for **that bill only**, whatever its day — never
  for another bill by its date. A payment from on or before the last day of a
  period-end-debt bill is already inside that bill's `Amount` (it is the balance
  of that day), so connecting it there is counted once, not twice — the server
  (`reconcilePayments`) and both clients skip it the same way. A payment bigger than the bill it is connected
  to leaves a leftover, and the leftover spills like handover credit: it covers
  the **oldest bill still owing** first, then the next one, until the money is
  used up (it may spill backwards to an older bill or forwards to a newer one).
  A bill's need is its amount less the handover credit already applied to it
  (`creditApplied`), so credit and leftover payments work together.
- `POST /brokers/:id/bills/:billId/skip-cutoff` — roles 1 & 2. Body
  `{ skip?: true|false }` (default true). Marks **this one bill** as `cutOffSkipped`
  and re-evaluates the broker's cut-off right away: the bill stays `open`, can
  still be paid later, and the automatic block is not latched for it. The flag
  lives on the bill only — the next bill is created with the flag off and blocks
  normally, so it has to be skipped again if wanted. A `paid`/`carried` bill
  cannot be skipped (400). In the Bills tab a bill with the flag shows a
  "cut-off skipped" tag (on the bill and on the broker) and its **Skip cutoff**
  button becomes **Turn on cutoff**, which sends `{ skip: false }` to restore
  the automatic cut-off. Both directions patch the one row in place — the tab
  is not re-rendered. The button is **admin-only**: an employee pays the bill
  but the Bills tab offers them no cutoff control.
- `POST /brokers/bills/send-negative` (admin) — one-off batch: creates the
  period bill for every live broker whose balance at the end of `asOf` was
  negative, and mails it (Excel list of the period's insurances) to billing
  addresses only. `send: true` actually sends; without it the call is a dry
  run. `resend: true` re-mails a bill that was already emailed.
- `GET /reports/bill-payments?from=&to=` (admin) — the **cash inflow of the
  billing periods** overlapping the range: every live broker payment (`increase`
  / `handover`) grouped per billing period, payment type and currency. The
  Profits tab reads it next to the profit of the selected period (see below).

## Payments and the billing period (Profits tab)

Every payment is tied to the billing period it was made for, stored on the
payment row (`broker_payments.BillId`, `BillingPeriodStart`, `BillingPeriodEnd`):

- a bill payment carries **the bill's own period** (so a bill paid late is still
  counted in its own period);
- a payment recorded outside a bill (a manual increase or hand-over on the
  Brokers tab) belongs to the period **of its own day**;
- an admin may connect any payment to one of the broker's bills
  (`PUT /brokers/:id/payments/:paymentId/bill`): it then carries that bill's
  period (`BillId` + `BillingPeriodStart/End`) until it is disconnected;
- payments written before this existed get the period of their day once
  (`fillPaymentPeriods`).

In the **Profits** tab the selected range is checked against those periods: a
billing period is included when it overlaps the range (picking 1–14 Dec shows
that bill's payments, picking the whole month shows both periods of it). The
section shows the total cash inflow, branch cash and handover to the owner, and
a row per billing period. Handover credit spent on a bill is the handover's own
money, so a credit payment adds no new cash and is not counted twice. The
figures are read next to the profit of the period and are never added to it.

## 72-hour payment window

The schedule (`Requests/PaymentSchedule.js`) gives exactly 72 hours from the
issue day: the 1–14 Dec bill is issued 15 Dec, is due through 17 Dec 23:59 and
the broker is blocked from 18 Dec 00:00 (no new email cards, broker requests or
broker-client requests). The Bills tab shows the due/cut-off dates and the mail
says "within 72 hours — by …".

The automatic block latches only for an open bill that still has something to
pay (`outstanding = Amount − CreditApplied − PaymentsApplied > 0`, not skipped,
not waived by a restore) **and** whose period ended with the broker in the red:
the balance at the end of the bill's `PeriodEnd` must be negative. A zero or
positive (credit) balance there means nothing was owed for that period - the
days after it are billed on the 1st/15th, not now - so even an old
charges-based bill that still shows an `Amount` never cuts such a broker off.
Payments recorded on the Brokers tab (`POST /brokers/:id/increase` /
`handover`), connected to a bill or dated inside its period, and the handover
credit all count; both payment routes re-evaluate the cut-off immediately, and
the 4-hourly sweep settles/releases the rest.

## Data model

- `broker_bill_credits` — one row per handover credit (`Amount`, `Remaining`,
  broker, reason, author, created time). No backfill for handovers recorded
  before this feature.
- `broker_bills.CreditApplied` — handover credit already applied to the bill.
  `broker_bills.PaymentsApplied` — money of the broker's payments recorded on
  the bill: a payment connected to it (`broker_payments.BillId`, whatever the
  day) or the leftover of a bigger payment that spilled onto it (oldest bill
  still owing first, then the next). A top-up dated inside a bill's period also
  counts, but only on a charges-based bill — a period-end-debt bill already
  nets the period's payments inside its `Amount`, so they are not taken off
  twice. `reconcilePayments` recomputes `PaymentsApplied` on every bills read
  (idempotent and reversible; it does not change `Status` itself — the pay route
  and the credit reconciliation below mark a bill `paid`). `outstanding =
  Amount − CreditApplied − PaymentsApplied`
  (never below 0) is what totals, the cut-off check and the UI use. A bill with
  nothing left to pay — by credit **or** by payments — is never owed and never
  latches the automatic cut-off (`Requests/BrokerCutOff.js`). The cut-off check
  reads that outstanding together with the broker's balance at the end of the
  bill's period, which must be negative: a broker at zero or in credit at that
  period end is never cut off, whatever the stored `Amount` says.
- **Credit reconciliation (`reconcileBillCredit`).** Credit is any positive
  balance the broker has (payments − charges > 0), whatever made it: a handover,
  a branch top-up (`increase`), an annulment refund, a deletion. An open bill is
  a snapshot of what was owed at its period end and is not lowered by money that
  arrived later, so `loadBills`, `createBill` and the cut-off check reconcile the
  credit against the open bills (idempotent, safe to repeat):
  - a handover credit row dated **after** a bill's period end was not inside
    that bill's `Amount`, so it is applied to the bill (`CreditApplied`, marked
    `paid` when it covers it), oldest bill first;
  - a credit row dated **on or before** a bill's period end is already inside
    the bill's `Amount` (the period-end balance nets it) → its `Remaining` is
    consumed (set to 0) and it is never applied a second time;
  - a **positive balance** settles every open bill from that credit
    (`CreditApplied` filled, bill marked `paid` with payment type `credit`) and
    consumes leftover handover credit rows too — that money is the balance itself
    and must not be claimed twice. The positive balance stays on the account and
    keeps lowering the next bill through the period-end balance. A broker in
    credit is therefore never listed with an open bill (nor cut off for one).
- `broker_bills.CutOffSkipped` — the one-time "Skip cutoff" flag for that bill
  only (`Requests/BrokerCutOff.js` ignores a bill with this flag when deciding
  the automatic block). New bills start at 0.
- **Carry-over.** A bill asks for the broker's whole debt at the end of its
  period (`Amount = max(0, −balance at the end of PeriodEnd)` — the balance
  already nets every payment the broker made). An earlier bill that is still
  open is therefore folded into the new one: it is marked `carried` and points
  at the new bill (`CarriedIntoBillId`), so the same debt can never be paid
  twice — a broker has one payable bill at a time. A `carried` bill is not owed
  and never blocks the cut-off; `CarriedOver` is the balance owed when the
  period started (information only).
- Spending credit settles at most **one bill** per call: the selected bill, or
  the oldest open one when no bill was named. A handover recorded on the
  Brokers tab (`POST /brokers/:id/handover`) keeps going: its credit is spent on
  the open bills oldest-first until it is used up, and the automatic cut-off is
  re-evaluated right away. Leftover credit with no open bill remains available
  for the next call/bill. If an annulment lowers a bill below its applied
  credit, the overflow returns to the credit pool.
- New bills store `Breakdown.byDuration` (`[{ duration, count, annulled, sum }]`)
  used by the quick breakdown and the email/Excel. Existing bills are not
  backfilled.

## Email draft

Bulgarian (default, variant `a`), with the English mirror in variant `c`:

```
Тема: Сметка за периода 01.12.2026 – 14.12.2026 — 1234.50 EUR

Здравейте, {BrokerName},

Изпращаме Ви сметката за периода {periodLabel} (№ {billId}, издадена на {issuedOn}).

Полици: {policyCount} (анулирани: {annulledCount})
Дължима сума: {amount} EUR
Краен срок за плащане: {dueBy}

Кратка разбивка:
  10 x 90 дни
  5 x 15 дни
  Анулирана: 9
  Кредит от предходен период: -120.00 EUR
  Неплатено от предходен период: 300.00 EUR
  ...

Обобщение по вид превозно средство:
  Automobile: 10 x 19.00 = 190.00 EUR
  ...
ОБЩО ЗА ПЕРИОДА (полици: 24): 1234.50 EUR

Подробният списък на всяка полица е в прикачения Excel файл.

Моля, уредете сумата в рамките на 72 часа — до {dueBy} 23:59 ч. От {cutOffFrom} 00:00 ч. не приемаме нови заявки и имейли до уреждане на сметката.

Поздрави,
Булсиг / Bulsig
```
