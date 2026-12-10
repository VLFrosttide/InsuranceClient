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
* **The sweep only lists the last hour** (`GMAIL_SWEEP_WINDOW_MS`, a day on the
  first sweep after a start). A card is marked read the moment it is stored, so
  `is:unread` only ever holds mail the app has not seen - there is nothing to gain
  from walking a whole inbox, and the catch-up window covers whatever arrived
  while the server was down.
* **The server keeps track of what it ingested** (`ProcessEmail.js`). Storing a
  card now also marks its Gmail message **read**, so the same message is never
  listed or read again; what is pending lives in the mail store and in the day's
  archive (`mailStore.restorePool()` puts those cards back after a restart, with
  the attachment ids they need to download their files). Releasing a card no
  longer marks the mail unread again - the pool, not the unread flag, is the source
  of truth. A card the app stops showing (broker cut off) *is* handed back to
  Gmail as unread so the mail is not lost.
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
| `GMAIL_SWEEP_WINDOW_MS` | `3600000` | How far back a sweep lists unread mail (1 hour). |
| `GMAIL_STARTUP_WINDOW_MS` | `86400000` | The window of the first sweep after a start (1 day). |
| `GMAIL_MAX_NEW_PER_SWEEP` | `12` | New messages read per poll (12 × 10 units = 120). |
| `GMAIL_MAX_UNREAD_IDS` | `1000` | Unread IDs a sweep considers (newest first). |
| `GMAIL_IGNORED_TTL_MS` | `86400000` | How long a "not a broker" message is remembered (1 day). |
| `GMAIL_THREAD_CACHE_MS` | `30000` | How long one conversation is reused. |

## What changed in the office's Gmail

A deal is "read" in Gmail as soon as it is on the dashboard, not when a worker
finishes it - the dashboard is where pending work is tracked now, and the card
survives a server restart because it is written to the day's archive.

* An email the app ingests shows as **read** in Gmail immediately.
* **Releasing** a card (a worker cancels the form) leaves it read: it is back on
  the dashboard for everybody.
* **Completing** or dismissing it keeps it read and takes it off the dashboard.
* A card the app stops showing - its broker was cut off or went over its balance -
  is marked **unread** again, so the mail is still visible in the office's inbox.
* An email from a sender that is not a broker (newsletters, invoices) is left
  untouched and simply ignored, at most once a day per message.

## Recovering a mailbox that is already out

1. Nothing has to be restarted: the cooldown and the budget clear themselves, and
   the paced sweep catches up within a few polls.
2. `Gmail sweep for "Account3" deferred: ... {"used":4500,"limit":4500,...}` on
   the console is the guard working, not an error - it names how long the wait is.
3. An email that could not be read for longer than the sweep window stays unread in
   Gmail: it is picked up by the next start (whose first sweep looks a day back) or
   straight away by raising `GMAIL_SWEEP_WINDOW_MS`.
4. A reply that was dropped *before* this fix is not in `email_outbox` (it was
   treated as permanent); it has to be re-sent by hand, as described in
   [insurance-save-and-reply-emails.md](insurance-save-and-reply-emails.md).

## Tests

`test/server/gmailQuota.test.cjs` (the guard and the two mail-store memories),
`test/server/mailIngest.test.cjs` (storing a card marks it read, an email we do
not serve is not touched) and `test/server/mailSweepQuota.test.cjs` (the sweep: a
one-hour window, a day on the first sweep, cap per poll, no second read of a
message that cannot become a card, stop on the first quota error, nothing at all
while cooling down, budget respected, a broken message does not stop the sweep).
`test/server/mailStoreArchive.test.cjs` covers the pool surviving a restart.

