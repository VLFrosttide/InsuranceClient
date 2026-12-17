# Bills tab and handover credit

The client's **Bills** tab (admins and employees; there is **no Bills tab in
the broker client**) lists every broker with at least one active (`open`) bill.
For each broker the employee picks one bill from the dropdown and records its
payment. **Every bill is paid on its own** - bills are never merged into one
running total: an unpaid bill of an earlier period stays open with its own
amount and is paid separately, and the payment goes to the one bill that was
picked (whatever method is used). One bill at a time is normal; the procedure is
simply repeated for the next bill.

## How the selected bill is calculated (same as the website)

The Bills tab shows the selected bill as a running account, calculated the same
way as the website's bills table (`InsuranceWebsite/dashboard.js` `billFigures`):

- **Period** — the bill's `periodStart – periodEnd`.
- **Prev. period** (`carried`) — the balance brought over from the previous
  period, from the period's opening/closing balance in the broker history
  (`GET /brokers/:id/history?since=<periodStart>&until=<day after periodEnd>&page=1&pageSize=1`):
  `carried = closing + paid − (charges − refund)`. Shown signed like a balance:
  owed is negative (warning colour), a credit positive (green). Without a
  ledger it falls back to the bill's stored `carriedOver` (0 for the server's
  period-end-debt bills, whose amount already nets everything).
- **Owed for period** — `total − carried` = `charges − refund`.
- **Total** — the two summed: `carried + (charges − refund)` (equals
  `closing + paid` when the ledger is present).
- **Payments during the period** (`paid`) — movements of type `increase` or
  `handover` whose local `CreatedAt` day falls inside `[periodStart, periodEnd]`,
  read from every page of `GET /brokers/:id/history`.
- **Left to pay** (`payable`) — closed bill: 0. Open, not adjusted:
  `max(0, closing − creditApplied)`. Open, admin-adjusted:
  `max(0, amount − creditApplied − (nets ? 0 : paid))`. No ledger:
  `max(0, amount + carried − creditApplied − (nets ? 0 : paid))`.
- **Status** — `Paid`, `Included in a later bill`, `Check with the office`
  (amount above charges + stored carried), `Covered by credit`,
  `Covered by payments`, `Partly covered`, `Adjusted`, `Open` — the website's
  wording and order of precedence.

The period history reads run in the background after the table paints (per
view, at most 4 at a time, cached for the view); a failure falls back to the
bill's own figures exactly like the website. The **detail columns** (Prev.
period, Owed for period, Total, Payments during the period) are admins only:
the server sends an employee the final sum only (no charges, no credit and no
balance history), so an employee sees Period, **Left to pay** (the bill's
outstanding amount), Status, the 72-hour window and the actions.

## Permissions (enforced by the server)

| Data | Admin (1) | Employee (2) |
| --- | --- | --- |
| Brokers with unpaid bills, totals, outstanding | ✅ | ✅ |
| Quick breakdown (durations, annuls, credits, sub profit) | ✅ | ❌ stripped server-side |
| Pay by branch cash (`increase`) | ✅ | ✅ |
| Pay as a handover (`handover`) / spend credit (`credit`) | ✅ (may backdate) | ✅ (now only) |

The broker receives the breakdown in the **bill email and the attached Excel
file** (`Mail/brokerBillExcel.js`), which is sent to the billing addresses in
`broker_billing_emails` only (never the work addresses in `broker_emails`). A
sub-broker's bill goes to its main broker.

## Endpoints

- `GET /brokers/bills/unpaid` — roles 1 & 2. Every live broker with open bills,
  ordered by urgency (oldest `cutOffFrom` first). Admins get each bill's
  `breakdownInfo` (with `byDuration`); employees get `stripBillDetail` (total
  only).
- `POST /brokers/:id/bills/:billId/pay` — body `{ paymentType, branch?,
  Recipient?, CreatedAt?, TzOffset?, date?, time? }`. Pays **this one bill only**
  (there is no pay-all route); a bill that is no longer open is refused (400
  "This bill is no longer open for payment"). Every method pays the bill that
  was picked - handover and credit are not pushed onto the oldest bill:
  - `increase` — branch cash for the selected bill; records an `increase`
    payment for the **outstanding** (`Amount − CreditApplied`).
  - `handover` — broker paid the owner directly: requires `Recipient`, carries
    no branch; records a `handover` payment **and** adds it as bill credit, which
    is spent on the selected bill (one bill per operation).
  - `credit` — spends handover credit already on the broker on the selected
    bill (no new payment row).
  - Only an admin may pass `date`/`time` (backdating, same rule as the manual
    hand-over/increase movements); a worker always records "now".
- `POST /brokers/:id/handover` (Brokers tab) also creates bill credit and spends
  it on the oldest open bill (it has no bill in mind), so a handover recorded
  anywhere settles the oldest bill automatically.
- `POST /brokers/:id/bills/:billId/skip-cutoff` — roles 1 & 2. Body
  `{ skip?: true|false }` (default true). Marks **this one bill** as `cutOffSkipped`
  and re-evaluates the broker's cut-off right away: the bill stays `open`, can
  still be paid later, and the automatic block is not latched for it. The flag
  lives on the bill only — the next bill is created with the flag off and blocks
  normally, so it has to be skipped again if wanted. A `paid`/`carried` bill
  cannot be skipped (400).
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

## Data model

- `broker_bill_credits` — one row per handover credit (`Amount`, `Remaining`,
  broker, reason, author, created time). No backfill for handovers recorded
  before this feature.
- `broker_bills.CreditApplied` — handover credit already applied to the bill.
  `outstanding = Amount − CreditApplied` (never below 0) is what totals, the
  cut-off check and the UI use. A bill becomes `paid` only when its outstanding
  reaches 0.
- `broker_bills.CutOffSkipped` — the one-time "Skip cutoff" flag for that bill
  only (`Requests/BrokerCutOff.js` ignores a bill with this flag when deciding
  the automatic block). New bills start at 0.
- **No carry-over.** A new bill asks for its own period only
  (`Amount = Charges − Refund`); earlier open bills are **not** folded into it
  and stay `open` with their own amounts. `CarriedOver` / `CarriedIntoBillId`
  and the `carried` status only remain for bills written by the older model.
- Spending credit settles at most **one bill** per call: the selected bill, or
  the oldest open one when no bill was named (a handover on the Brokers tab).
  Leftover credit remains available for the next call/bill. If an annulment
  lowers a bill below its applied credit, the overflow returns to the credit
  pool.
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
