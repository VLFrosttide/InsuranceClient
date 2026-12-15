# Saving a policy and delivering its files

Two different things can fail when a worker saves an insurance, and they are now
handled separately:

* **the policy** - the row, the cash/card movement and the broker charge. It is
  saved once, or not at all.
* **the return email** - the reply to the broker with the policy files. It is
  retried for a few hours (a fixed attempt budget), then a human takes over,
  and while it is missing the policy is marked as incomplete.

The only thing a worker may never be shown is *"that policy already exists"*
about a policy he created himself. Everything below exists to make that
impossible.

## Saving is confirmed

When the server answers that the policy was created, the form shows a one-button
dialog ("Insurance saved", with the policy number) before returning to the
dashboard; a return email that failed is reported in the same dialog. A policy
that could not reach the server waits in the outbox instead and keeps the
dashboard toast - it is not announced as saved until it really is.

A **walk-in the worker completed on the Bulins portal** skips the form: the app
saves it with the tariff price and cash, using the portal's own first day,
duration and vehicle type (and the non-Turk tick from the portal's client page),
then lands on the dashboard with a toast naming the policy. When any of those
facts cannot be read exactly, the pre-filled form is shown with the reason
instead - the price is never guessed. Email policies and broker requests keep
the form (and the dialog above), because the reply and the request approval are
human decisions.

## 1. The policy: one submission, one row

The desktop client does not POST directly. `renderer/AddInsurance/AddInsurance.js`
hands the policy to the **outbox** in the main process (`src/outbox.js`), which
writes it to disk before the first attempt and retries every 5 s across page
changes and app restarts.

### The numbers are checked before anything is sent

Both add-insurance forms ask `GET /insurances?blancNumber=` and
`GET /insurances?policyNumber=` before the policy leaves the PC
(`findUsedInsuranceNumbers` in `renderer/common.js`). The blank number is the
policy's key on the server, and a policy number is not unique in the database,
so an exact match on either stops the save with a message on that field ("Blank
number 149990 is already used by a saved insurance") instead of a 409 after the
fact. A hollow insurance checks only its blank, since that is all it sends.

The search matches those numbers partially, so only an exact match on the column
asked about counts as "in use" (a numeric value coming back from MySQL is
compared as a number). The check is best-effort on purpose: a failed or slow
lookup (4 s) counts as "free" - the policy then goes through the outbox as usual
and the server's unique `BlancNumber` stays the final judge. Being offline must
never stop a sale.

Both forms send the numbers through `normalizePolicyNumber`
(`renderer/common.js`, the same rule as `Requests/InsuranceKinds.js` on the
server): leading/trailing whitespace and invisible characters are stripped. A
zero-width space pasted out of a PDF survives `String.trim()`, and the server's
`utf8mb4_0900_ai_ci` collation is NO PAD - `'149990'` and `'149990 '` are two
different primary keys. That is how two rows with the "same" blanc could exist.
The server now normalizes every number before storing it, and
`db/check-duplicate-blancs.js` (server repo) reports the rows that already exist
without changing anything - the duplicates are cleaned up by hand.

Each submission carries a **`ClientRef`** - a uuid the form generates once
(`newClientRef()`) and the server stores in `insurance.ClientRef` under a unique
key. That is what separates the two situations a unique `BlancNumber` alone
cannot tell apart:

| What happened | ClientRef of the repeat | Server answers |
| --- | --- | --- |
| The same queued request arrived twice (its answer was lost) | the same | `201 { alreadyCreated: true }` - nothing is created, no money moves |
| Somebody else used that blanc number | different | `409 Insurance with this BlancNumber already exists` - a real error |

The lookup runs **before** any state check (branch disabled, broker cut off), so
a policy that is already saved is always reported as saved.

Two concurrent retries of the same submission both pass the lookup; the unique
key lets one insert and the loser is caught in the `ER_DUP_ENTRY` block, which
looks the row up by `ClientRef` and answers `201 alreadyCreated` as well.

### A deleted policy frees its blanc

`insurance.BlancNumber` is the table's PRIMARY KEY, and deleting a policy only
tags the row (`Deleted = 1`). Keeping the real number on that row meant the
number could never be written on again - the insert collided with the deleted
policy - even though every list, the blanc-batch availability and the money
already treated it as gone. The office must be able to re-enter a policy it
deleted, so:

* on delete the key is renamed to a unique tombstone, `DEL#<row id>#<number>`,
  and the real number moves to `OriginalBlancNumber`; the freed number is now
  free for a new policy immediately;
* the row still exists for audit and can still be **restored** (admins, Search
  tab → "Include deleted") - but only until the number is used again; after that
  the restore answers `409 BLANC_REUSED`;
* lists show the real number for a deleted row (its `id` travels with it, and
  the tombstone key as `DeletedKey`, so one exact deleted policy is restored
  when the same number was deleted more than once);
* the ledgers keep the real number in their `Reason` (the sale, `Annul`,
  `Delete`, `Restore`, `Edit` rows). The cash joins therefore match a policy row
  through either a live `BlancNumber` or a deleted row's `OriginalBlancNumber` -
  without that, a deleted sale would be counted a second time as a manual
  drawer increase on its day/shift;
* the broker balance's voided-row join and the broker history add
  `i.CreationDate <= m.CreatedAt`, so an old ledger row can never be attributed
  to a newer policy that reuses the number.

`db/setup.js` adds `insurance.id` and `insurance.OriginalBlancNumber` and renames
the keys of the policies deleted before this change on the next server start
(guarded and idempotent - a restart changes nothing). The same migration can be
run on its own with `db/free-deleted-blancs.js` (`--live` / `--apply`); run it
together with the server version that reads `OriginalBlancNumber` in the cash
and broker joins, or an already-deleted policy's past day can briefly count its
sale as a manual drawer increase.

### Without the key (older server)

The client keeps a fallback: after an attempt that got no answer it checks
`GET /insurances?blancNumber=&author=&carNumber=&policyNumber=` before
re-sending. A `409` is re-checked **at that moment** (`verifyConflict` in
`src/outbox.js`) - the blocking row is committed then, so a stale check can no
longer turn the worker's own policy into a duplicate error. The check compares
text case-insensitively: MySQL's `Author = ?` is case-insensitive, so a row
returned as `Ivan` must match a request made as `ivan`.

## 2. The return email: retried for a few hours, then a human decides

`Mail/SendReply.js` tries the Gmail send three times in-process. If it still
fails, the reply goes into `email_outbox` (MySQL) and
`Mail/emailOutbox.js` retries it in the background:

* **the delay cycles 1..60 minutes inside a fixed budget**: 1, 2, 4, 8, 16, 32,
  60 minutes, then 1 minute again (`backoffFor`), for at most
  `EMAIL_OUTBOX_MAX_ATTEMPTS` attempts - 20 by default, about five hours. A
  reply that cannot be sent (an inbox nobody re-authorized, an address that
  keeps refusing it) must not be tried forever: every attempt can spend a
  100-unit Gmail send call, and a job that cannot complete would sit in the
  panel for good. When the budget is spent the job is parked as `failed` with
  *retry limit reached after N attempt(s)* in its reason, and the office is
  told once. The **Retry** button in the panel gives it a fresh budget
  (`POST /email-replies/:id/retry` resets the counter).
* **a permanent error ends the job** (the original email no longer exists):
  retrying can never succeed, so the row is parked as `failed` - and kept, so
  nothing disappears silently. A **Gmail quota error is not one of those**: the
  mailbox is only over its per-minute budget, so it is retried like a transient
  failure (see [gmail-quota.md](gmail-quota.md)). It used to fall into this
  bucket and the reply - with the policy files - was dropped. Neither is an
  inbox that has **no Gmail client** in this process (its tokens were rejected
  at startup, so `Mail/Mail.js` skipped it, or it is missing from the deployed
  `.env`): the message is still there and sends as soon as the inbox is
  authorized again, so the reply is queued and retried. Its error names the
  inboxes that ARE connected, which is what points at the missing one. The
  reply also waits for the inboxes to finish authorizing after a restart even
  when the card was restored from the database - "the email is cached" is not
  proof that its inbox has a client yet.
* **a human can stop it**: `POST /email-replies/:id/cancel` sets `cancelled` and
  keeps the row. The confirmation says what that means - the insurance is saved,
  the files will have to be sent by hand. A stopped job can be restarted with
  `POST /email-replies/:id/retry`.

The server answers the save **before** the email is sent (a 3 s budget:
`REPLY_BUDGET_MS`). A fast failure - a permanent one - is still reported in that
answer (`replyError`); a slow send continues in the background. Waiting for Gmail
before answering is what used to make clients give up after 10 s.

## 3. Where the office sees an incomplete policy

All three are fed by `GET /email-replies` and kept live by the
`email_reply_state` WebSocket push:

| Where | What it shows |
| --- | --- |
| Banner (every page, bottom centre) | "N saved insurance(s) whose files were not sent to the broker" - opens the queue panel |
| Queue panel (the ⇅ badge) | one entry per job: recipient, blend number, attempts, next attempt in N min, and the **✕** that stops the retries (with the confirmation above); a stopped job (permanent error or budget spent) offers **Retry** |
| Policy row | a **Files not sent** pill (`appendReplyEmailPill`), yellow while retrying, red once stopped |

Nothing removes those markers except a successful send or a cancel - a restart
of the app or of the server does not.

## 4. Deploy order

Server first, then the client:

* new server + old client: the client behaves exactly as before (no key, the
  lookup finds nothing, `409` for a repeat);
* new client + old server: the unknown `ClientRef` field is ignored and the
  client's own re-check handles the duplicate.

`db/setup.js` adds `insurance.ClientRef`, `email_outbox.Author`,
`email_outbox.BlancNumber`, `email_outbox.NotifiedAt` and the `cancelled` status
on the next server start; every statement is guarded, so a restart is safe and
old rows simply keep `ClientRef = NULL`.
