# Blanc ownership: our office's blancs vs another broker's

A blanc (blank policy form) inside the broker's own batches is always accepted.
When it is not, the owner decides what happens:

* **Our office** (the walk-in crossings Kap Andreevo and Lesovo) - the blanc may
  be used for **any** broker, but the client asks for a confirmation first. The
  three small brokers that hold no blanc batches of their own (codes `3.6`,
  `1.11`, `1.27`) skip that question: the office's blancs are simply theirs to
  sell.
* **Any other (ordinary) broker** - a hard error. The policy is not saved until
  the blanc number changes; confirming the office case never overrides it.

This lives in the server (`InsuranceServer/Requests/Brokers.js` and
`Requests/TierEndpoints.js`), not in the client and not in the environment, so
every deployment behaves the same.

## Who

| Broker | Broker list code | Own blanc batches | Office blancs |
| --- | --- | --- | --- |
| Varna | `3.6` | none | accepted silently |
| Beysim | `1.11` | none | accepted silently |
| Kadri | `1.27` | none | accepted silently |
| every other broker | - | any | asks for a confirmation, then accepted |

The silent list is `KAP_ANDREEVO_BLANC_BORROWER_CODES` in the server file. It is
matched on the broker's **code** (the "ID" column of the brokers list), tolerant
of the comma/dot the database and the list use (`3,6` / `3.6`), of spaces and of
case. The broker's name is never used for this list - names are private and are
not committed.

The lenders are the office's **walk-in crossings**, recognised by name or by
code, whichever the row carries (`findOfficeBlancOwners`):

| Office crossing | Code | Seeded name | Cyrillic name |
| --- | --- | --- | --- |
| Kap Andreevo | `2.10` | `KapAndreevo` | `ГКПП Капитан Андреево` |
| Lesovo | `4.2` | `Lesovo` | `ГКПП Лесово` |

Both crossings lend. See "Why both crossings" below.

## What is allowed, and what is not

A policy is accepted when:

* the blanc is inside one of **the broker's own** batches (the ordinary rule),
  **or**
* the blanc is inside an office crossing's batches and **every** owner of the
  blanc other than this broker is an office crossing. The three silent brokers
  are accepted at once; every other broker is asked to confirm
  (`BLANC_BELONGS_TO_OFFICE`, re-sent with `ConfirmOfficeBlanc`).

It is still **refused**, even with "create anyway" or the office confirmation,
when the blanc is inside a blanc batch of any other (non-office) broker. The
error names that broker (`BLANC_BELONGS_TO_ANOTHER_BROKER`).

A blanc that is in no batch at all is a different case: it offers "create
anyway" and, if confirmed, is added to the broker's batches as a one-number
batch (shown in pink).

Nothing about the borrower's balance, the price or the cash changes: the policy
is an ordinary broker policy.

## Why both crossings (the Bulins regression)

Before the Bulins integration the worker typed the blanc into our form and then
into the portal, so a lead always carried the office blanc the broker had been
given.

With Bulins the portal issues the blanc itself, from the **series of the
crossing the worker is logged in at** (the app also types that crossing's
remembered `Серия:` into the portal). The same lead can therefore be recorded at
Kap Andreevo (a Kap Andreevo blanc) or at Lesovo (a Lesovo blanc). Both are "our
office", so both lend. A blanc held by any other broker is still refused.

## Changing the exception

1. Add or remove a broker's code in
   `KAP_ANDREEVO_BLANC_BORROWER_CODES` (`InsuranceServer/Requests/Brokers.js`)
   to change who is accepted **without** the confirmation.
2. If a new crossing starts lending, add its name pattern and/or its code to
   `OFFICE_BLANC_LENDER_KEYS` / `OFFICE_BLANC_LENDER_CODES` in the same file.
3. Deploy the server. There is no `.env` setting (the old
   `KAP_ANDREEVO_BLANC_BORROWERS` variable is ignored on purpose: it was read
   before `.env` loaded, so packaged deployments silently had no exemption).
4. Run `node test/server/kapAndreevoBlanc.test.cjs` and
   `node test/server/adminInsuranceCreate.test.cjs` (or `npm test` from the
   client checkout, which loads the real server files).

## Diagnosing a refusal

The refusal names the owner: `This blanc number belongs to another broker's blanc
batches (NAME)`. To see which batch a number is in:

```sql
SELECT bb.BrokerId, b.Name, b.Code, bb.RangeStart, bb.RangeEnd
  FROM broker_blanc_batches bb
  LEFT JOIN brokers b ON b.id = bb.BrokerId
 WHERE bb.RangeStart <= ? AND bb.RangeEnd >= ?;
```

The server writes one line when it accepts a borrowed office blanc:

```
Blanc 175480 accepted for broker 35 from the office (KapAndreevo)
```

If the log line is missing for a save that is refused, the blanc is either in a
non-office broker's batch or the silent borrower's code in the brokers list no
longer matches the list above.

If the client never shows the confirmation for an office blanc, check that the
server sends `BLANC_BELONGS_TO_OFFICE` (not `BLANC_BELONGS_TO_ANOTHER_BROKER`):
a blanc held by the office **and** an ordinary broker is deliberately a hard
error.
