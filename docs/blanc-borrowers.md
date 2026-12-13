# Brokers who may use the office's blancs (the one exception)

Three small brokers sell policies written on **our own** blanc batches although
they hold no blanc batches of their own. For them the server accepts a blanc
that is inside one of the office crossings' batches; for every other broker the
rule stays the hard one - a blanc belongs to exactly one broker.

This is the only exception in the blanc ownership rules. It lives in the server
(`InsuranceServer/Requests/Brokers.js`), not in the client and not in the
environment, so every deployment behaves the same.

## Who

| Broker | Broker list code | Own blanc batches | May use |
| --- | --- | --- | --- |
| Varna | `3.6` | none | the office crossings' blancs |
| Beysim | `1.11` | none | the office crossings' blancs |
| Kadri | `1.27` | none | the office crossings' blancs |

The list is `KAP_ANDREEVO_BLANC_BORROWER_CODES` in the server file. It is matched
on the broker's **code** (the "ID" column of the brokers list), tolerant of the
comma/dot the database and the list use (`3,6` / `3.6`), of spaces and of case.
The broker's name is never used for this list - names are private and are not
committed.

The lenders are the office's **walk-in crossings**, recognised by name or by
code, whichever the row carries:

| Office crossing | Code | Seeded name | Cyrillic name |
| --- | --- | --- | --- |
| Kap Andreevo | `2.10` | `KapAndreevo` | `ГКПП Капитан Андреево` |
| Lesovo | `4.2` | `Lesovo` | `ГКПП Лесово` |

Both crossings lend. See "Why both crossings" below.

## What is allowed, and what is not

A policy for one of the three borrowers is accepted when:

* the blanc is inside one of **that broker's own** batches (the ordinary rule),
  **or**
* the blanc is inside an office crossing's batches and **every** owner of the
  blanc other than the borrower is an office crossing (Kap Andreevo or Lesovo).

It is still **refused**, even with "create anyway", when:

* the blanc is inside a blanc batch of any other (non-office) broker;
* the blanc is inside no batch at all (that case offers "create anyway" and,
  if confirmed, adds a one-number batch to the borrower);
* the blanc belongs to the office **and** another broker (a legacy overlap is
  never borrowed);
* the broker's code is not in the borrower list.

Nothing about the borrower's balance, the price or the cash changes: the policy
is an ordinary broker policy.

## Why both crossings (the Bulins regression)

Before the Bulins integration the worker typed the blanc into our form and then
into the portal, so a lead for Varna / Beysim / Kadri always carried the office
blanc the broker had been given.

With Bulins the portal issues the blanc itself, from the **series of the
crossing the worker is logged in at** (the app also types that crossing's
remembered `Серия:` into the portal). The same lead can therefore be recorded at
Kap Andreevo (a Kap Andreevo blanc) or at Lesovo (a Lesovo blanc). The server
used to recognise only Kap Andreevo as the lender, so the Lesovo case came back
as `This blanc number belongs to another broker's blanc batches (Lesovo)` - "our
office" from the worker's point of view - and the policy could not be saved.

The lender check now recognises both crossings (by name **and** by code, so a
renamed row still lends). The borrower list did not change.

## Changing the exception

1. Add or remove a broker's code in
   `KAP_ANDREEVO_BLANC_BORROWER_CODES` (`InsuranceServer/Requests/Brokers.js`).
2. If a new crossing starts lending, add its name pattern and/or its code to
   `OFFICE_BLANC_LENDER_KEYS` / `OFFICE_BLANC_LENDER_CODES` in the same file.
3. Deploy the server. There is no `.env` setting (the old
   `KAP_ANDREEVO_BLANC_BORROWERS` variable is ignored on purpose: it was read
   before `.env` loaded, so packaged deployments silently had no exemption).
4. Run `node test/server/kapAndreevoBlanc.test.cjs` (or `npm test` from the
   client checkout, which loads the real server file).

## Diagnosing a refusal

The refusal names the owner: `This blanc number belongs to another broker's blanc
batches (NAME)`. To see which batch a number is in:

```sql
SELECT bb.BrokerId, b.Name, b.Code, bb.RangeStart, bb.RangeEnd
  FROM broker_blanc_batches bb
  LEFT JOIN brokers b ON b.id = bb.BrokerId
 WHERE bb.RangeStart <= ? AND bb.RangeEnd >= ?;
```

The server also writes one line when it accepts a borrowed blanc:

```
Blanc 175480 accepted for broker 35 from the office (KapAndreevo)
```

If the log line is missing for a save that is refused, the blanc is either in a
non-office broker's batch or the borrower's code in the brokers list no longer
matches the list above.
