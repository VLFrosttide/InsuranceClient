# Gmail quota: why the mailboxes ran out, and what keeps them inside

The server log filled with lines like this, from every feature at once:

```
Failed to load the email conversation: Error: Quota exceeded for quota metric
'Total Query Cost' and limit 'Units per minute per user' of service
'gmail.googleapis.com' for consumer 'project_number:147492728300'.
Failed to send reply email: Error: Reply email failed to send: Quota exceeded ...
Failed to mark claimed email as read / Failed to fetch attachment / ...
```

## The limit that was hit

The Gmail API is billed in **quota units per minute per user (per mailbox)**:
**6,000 units**. The calls this server makes cost:

| Call | Units |
| --- | --- |
| `users.getProfile` | 1 |
| `messages.list` (per page) | 5 |
| `messages.get` (metadata) | 5 |
| `messages.get` (`format: "full"`) | 10 |
| `messages.modify` | 5 |
| `messages.attachments.get` | 5 |
| `threads.get` | 10 |
| **`messages.send`** | **100** |

Over the limit Google answers **403** (`User rate limit exceeded`, or the
per-metric `Total Query Cost` message above). That is not a failure of one call:
the whole mailbox is unusable until the minute rolls over.

## Why the server blew it

`Mail/Mail.js` sweeps every unread message of a mailbox on every poll (45 s) and
reads each one in full unless it is already a card. A message from a sender the
office does not serve - a newsletter, an invoice, a broker that is cut off - is
never stored, so it **stays unread forever** and was read in full again on the
next sweep, and the next. The log shows the same message IDs coming back at
14:50, 14:52, 14:55, 14:57, 14:59.

Do the arithmetic on a border inbox with ~60 such messages: 60 × 10 = 600 units
per sweep, every 45 s ≈ **800 units a minute per mailbox just on messages that
produce nothing** - and the real broker mail, the conversations the workers open
(`threads.get`), the attachments and the replies (100 units each) then had to fit
in what was left. They did not, so the mailbox stayed over budget permanently:
one bad sweep turned into a wall of errors for everything.

## What it broke

* **Replies to brokers were lost.** `mailStore`/`SendReply` treated a 403 as a
  *permanent* failure, and only *retryable* failures are queued in
  `email_outbox`. So the reply - with the policy files the broker was waiting for
  - was dropped after a red toast, with no row anywhere. That is how policy
  blanc **202031 / 26199349 (59AJK357, 10.12.2026)** was saved and charged to the
  broker without the documents ever reaching them.
* Conversations (`threads.get`) answered 500, and the client retries a 5xx three
  times - three more calls against the account that was already out of budget.
* Attachments and the unread/read label changes failed with the same error.

## The fix

One new module, `Mail/quota.js`, is the only thing that decides whether a Gmail
call may be made. Everything that talks to Gmail now charges the call first and
reports what Google answered:

* **A minute budget per mailbox** (`take`). A sweep, a card opening its
  conversation, an attachment download and the reply queue all draw from the same
  4,500-unit allowance, so a burst is paced instead of walking into the limit. A
  reply that does not fit is *not* attempted - it stays queued and goes out a
  minute later, when it is the only thing asking for units.
* **A cooldown per mailbox** (`noteQuotaError`). The first quota error stops
  every call to that account for a minute (doubling to 15 minutes if it happens
  again) instead of collecting one identical failure per remaining message. The
  cooldown ends on the next successful call.
* **The sweep looks back as far as a skip is remembered** (`retryWindowMs()` in
  `Mail.js`: a day by default, and never less than `GMAIL_IGNORED_TTL_MS`). A card
  is marked read the moment it is stored, so `is:unread` only holds mail that is
  not a card - and the question a sweep asks is not "what is new" but "what is
  still waiting". One hour was too short for that: a message that arrived while
  the mailbox was cooling down, while the per-poll cap was spent on newer mail,
  or while its broker was blocked fell out of `after:` and was never listed
  again - unread, not a card, no log line - until the next server start. Listing
  is the cheap call (5 units a page, `GMAIL_MAX_UNREAD_IDS` caps the walk) and a
  message that cannot be a card is skipped in memory, so the wider window costs
  list pages, not reads. The first sweep after a start is at least a day too.

* **The server keeps track of what it ingested** (`ProcessEmail.js`). Storing a
  card now also marks its Gmail message **read**, so the same message is never
  listed or read again; what is pending lives in the mail store - a row in MySQL
  for every card (`db/mailCards.js`, see [mail-cards.md](mail-cards.md)) plus the
  day's archive file - and the unfinished cards are put back on the dashboards
  when the server starts (`mailStore.openStore()`). Releasing a card no longer
  marks the mail unread again - the pool, not the unread flag, is the source of
  truth. A card the app stops showing (broker cut off) *is* handed back to Gmail
  as unread so the mail is not lost.
* **The unread sweep is paced** (`Mail.js`): at most `GMAIL_MAX_NEW_PER_SWEEP`
  new messages per poll, one list call per poll, and the sweep **stops at the
  first quota error** instead of iterating on.
* **A message that can never be a card is not read twice.** `mailStore`
  remembers (`markIgnored`) that a sender is not a broker we show, for
  `GMAIL_IGNORED_TTL_MS` (a day); a broker the office re-enables comes back on its
  own when the mark expires. This is the change that removes the burn at its source.
* **Label changes are idempotent** (`mailStore.applyReadState`): a state Gmail has
  already confirmed is never sent twice - and an ingested card is already read, so
  claiming or completing it costs no call at all.
* **Conversations are cached and shared** (`threadHistory.js`): one
  `threads.get` per thread per `GMAIL_THREAD_CACHE_MS`, concurrent requests share
  one call, and when the mailbox is out of budget the endpoint answers with the
  conversation it already has (`incomplete: true`) instead of a 500 the client
  would retry three times.
* **A quota error is transient** (`SendReply.isRetryableError`). It is no longer
  confused with a permanent failure, so the reply is queued in `email_outbox`
  and retried - the documents reach the broker.

## Knobs (`.env`)

| Variable | Default | What it does |
| --- | --- | --- |
| `GMAIL_UNITS_PER_MINUTE` | `4500` | Units one mailbox may spend a minute (Google allows 6,000). |
| `GMAIL_COOLDOWN_MS` | `60000` | Wait after the first quota error. |
| `GMAIL_COOLDOWN_MAX_MS` | `900000` | Ceiling for the doubling cooldown. |
| `GMAIL_RETRY_WINDOW_MS` | `86400000` | How far back a poll lists unread mail: the retry horizon. Never shorter than `GMAIL_IGNORED_TTL_MS` or an hour. |
| `GMAIL_SWEEP_WINDOW_MS` | — | The old name of the same knob, still honoured when `GMAIL_RETRY_WINDOW_MS` is unset. |
| `GMAIL_STARTUP_WINDOW_MS` | `86400000` | The window of the first sweep after a start (never less than a day). |
| `MAIL_KEEP_BOUNCES_UNREAD` | off | Keep a delivery report unread in Gmail after it has been recorded (it is marked read by default, so it stops making the whole conversation look unread). |
| `GMAIL_MAX_NEW_PER_SWEEP` | `12` | New messages read per poll (12 × 10 units = 120). |
| `GMAIL_MAX_UNREAD_IDS` | `1000` | Unread IDs a sweep considers (newest first). |
| `GMAIL_IGNORED_TTL_MS` | `86400000` | How long a "not a broker" message is remembered (1 day). |
| `GMAIL_THREAD_CACHE_MS` | `30000` | How long one conversation is reused. |

## What changed in the office's Gmail

A deal is "read" in Gmail as soon as it is on the dashboard, not when a worker
finishes it - the dashboard is where pending work is tracked now, and the card
survives a server restart because it is a row in MySQL (see
[mail-cards.md](mail-cards.md); a JSON file next to the code is kept as a local
mirror of the same cards).

* An email the app ingests shows as **read** in Gmail immediately.
* **Releasing** a card (a worker cancels the form) leaves it read: it is back on
  the dashboard for everybody.
* **Completing** or dismissing it keeps it read and takes it off the dashboard -
  dismissing (the X) hides the card, it does not delete it: the email stays in
  the day's search, and only the card leaves the queue.
* A card the app stops showing - its broker was cut off or went over its balance -
  is marked **unread** again, so the mail is still visible in the office's inbox.
* An email from a sender that is not a broker (newsletters, invoices) is left
  untouched and simply ignored, at most once a day per message.

## Recovering a mailbox that is already out

1. Nothing has to be restarted: the cooldown and the budget clear themselves, and
   the paced sweep catches up within a few polls.
2. `Gmail sweep for "Account3" deferred: ... {"used":4500,"limit":4500,...}` on
   the console is the guard working, not an error - it names how long the wait is.
3. An email that could not be read stays unread in Gmail, and the sweep keeps
   looking for it for a day (`GMAIL_RETRY_WINDOW_MS`, at least
   `GMAIL_IGNORED_TTL_MS`), so it becomes a card on its own once the cause is
   gone - no restart needed.
4. A reply that was dropped *before* this fix is not in `email_outbox` (it was
   treated as permanent); it has to be re-sent by hand, as described in
   [insurance-save-and-reply-emails.md](insurance-save-and-reply-emails.md).

## When a reply bounces (the broker never got the files)

`messages.send` answering `200` only means *"Gmail took it"*. The recipient's
server decides later, and its refusal comes back as a separate message from
`mailer-daemon@googlemail.com` — usually threaded **into the conversation it
belongs to**, which is why that conversation keeps showing as unread in Gmail
even when the card is fine.

Until `Mail/bounces.js` existed, that report was read as "unknown sender" and
dropped with one console line (`[mail] Not a card: "Delivery Status
Notification (Failure)" ...`), the outbox row was deleted on the 200 (so the app
believed the reply was delivered), and every retry of the same reply produced
another bounce. One policy cost 7 bounces × 100 quota units and 7 unread messages
in the thread.

Now, for every incoming message:

1. `bounces.parseBounce()` recognises the report from the `message/delivery-status`
   part (RFC 3464: `Final-Recipient`, `Action`, `Status`, `Diagnostic-Code`), from
   `X-Failed-Recipients`, or — last resort — from the sender + subject.
   `Status: 5.x.x` is permanent (a retry can never work), `4.x.x` is a delay.
2. `emailOutbox.recordBounce()` parks every `pending` retry for that address as
   **failed** (with the reason), marks the newest `sent` row for the address as
   failed — the row `SendReply` now writes for every accepted reply — and pushes
   the existing `email_send_failed` / `email_reply_state` notifications. The
   policy wears the *"files not sent"* pill, the banner appears and the next
   worker sends it by hand to a working address.
3. The report is remembered (`markIgnored`) and marked **read**, so it stops
   making the conversation look unread. `MAIL_KEEP_BOUNCES_UNREAD=1` keeps it
   unread instead.

Log lines, one per report:

```
[mail] Reply bounced (policy 202069): yesilsigorta@borderinsurance.net:
       550 5.1.1 The email account that you tried to reach does not exist (Account3) - 1 queued retry(ies) stopped
[mail] A delivery failure report named no recipient: Reply bounced: 5.1.1 ...
```


## When an email does not become a card (diagnosing)

"It never arrived" is usually "it arrived and was refused". `ProcessEmail` only
ever answered yes/no, so every gate below looked identical from the outside:
nothing on the dashboard, the mail still **unread** in Gmail, and no line in the
log (`Mail/ProcessEmail.js`, `Mail/brokerSenders.js`).

The decision has four gates (plus the database-unreachable fallback), and each
one now says who it was:

| Gate | Reason (`explainBrokerEmail`) | What to do |
| --- | --- | --- |
| The address is not in `broker_emails` | `unknown-sender` | add it to the broker (Brokers tab), or the mail is a newsletter |
| `brokers.CutOff = 1` | `cut-off` | Re-enable the broker |
| An unpaid bill past its grace (`Requests/BrokerCutOff.js`) | `bill-cut-off` | pay the bill |
| `CashBalance < 0` while `broker_allow_negative_balance` is off (the default) | `negative-balance` | top up, or allow negative balances |
| The database could not be asked (falls back to `db/BrokerInfo.js`) | `lookup-failed` | a DB incident, not a mail problem |

### What the server now prints

```
[mail] Not a card: "FA174354 OT 14/12/2026 ZA 3 MESECA" from Ayşe Sezgin
       <ayse@balkantravel.com.tr> (Account1) - "ayse@balkantravel.com.tr" is not
       a registered broker address (broker_emails); the message is left unread in Gmail
[mail] Card hidden: "FA174354 ..." from ... (Account1) - Balkan Travel has a
       negative balance (-40) and negative balances are not allowed; it is handed
       back to Gmail as unread
```

### Ask the server directly (read-only)

```bash
node tools/check-sender.cjs "Ayşe Sezgin <ayse@balkantravel.com.tr>"
node tools/check-sender.cjs --broker Balkan
```

The first prints the verdict and the gate that produced it (broker id/name,
`CutOff`/`BillCutOff`/`Deleted`/`CashBalance`, and the negative-balance setting).
The second lists every address of matching brokers with their byte/char counts —
`bytes > chars` means an invisible character (a non-breaking space survives
`TRIM`) in an address that then never matches. Exit code: `0` allowed, `1`
skipped, `2` the check itself failed.

### One trap left after the cause is fixed

* The message is left **unread** in Gmail on purpose, so it can still be picked
  up — but it must *stay* unread: opening it in the office inbox makes
  `is:unread` skip it for ever.

(The second trap is gone: the sweep window now follows `GMAIL_IGNORED_TTL_MS`, so
an ignored message is re-examined the moment its mark expires — no restart.)


## Tests

`test/server/gmailQuota.test.cjs` (the guard and the two mail-store memories),
`test/server/brokerSenderReason.test.cjs` (the reason table of
`explainBrokerEmail`), `test/server/mailSkipLog.test.cjs` (every skipped email
prints exactly one line with the sender, the subject and the reason),
`test/server/mailIngest.test.cjs` (storing a card marks it read, an email we do
not serve is not touched, a bounced reply is recorded and never becomes a card),
`test/server/mailCardsDb.test.cjs` (a card is a row in MySQL before it is
announced, and a restart brings the unfinished ones back),
`test/server/mailBounce.test.cjs` (the report is recognised from the
`message/delivery-status` part or `X-Failed-Recipients`, `5.x.x` is permanent and
`4.x.x` is not, an ordinary email is not a report, and `recordBounce` stops the
retries for a dead address, parks the reply that "went out" as failed and tells
the office) and `test/server/mailSweepQuota.test.cjs` (the sweep: a retry horizon
that follows the skip memory, a day on the first sweep, cap per poll, no second
read of a message that cannot become a card, stop on the first quota error,
nothing at all while cooling down, budget respected, a broken message does not
stop the sweep). `test/server/mailStoreArchive.test.cjs` covers the JSON mirror.


