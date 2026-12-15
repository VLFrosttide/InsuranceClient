# Email cards live in the database

A card is a broker's email waiting on the dashboard. It is **unfinished work**:
nobody has saved the policy yet, and nothing else knows the mail exists - Gmail
does not, because the message is marked **read** the moment the card is stored
(`Mail/ProcessEmail.js`), so `is:unread` never returns it again.

That is why a card must never be lost by a restart. Before this change the cards
lived in the server's memory and, later, in a JSON file next to the code
(`Mail/mail-archive.json`). A file is one wiped deployment folder, one full disk,
one "started from the wrong directory" or one restored backup away from taking
the whole day's mail with it - and the office only finds out when a broker asks
about a policy nobody ever saw.

So every card is now a row in MySQL (`db/mailCards.js`, table `mail_cards`), and
`Mail/mailStore.js` writes it as the card changes (`add`, `remove`, `evict`).

## The two stores

| Store | Role |
| --- | --- |
| `mail_cards` (MySQL) | The store of record. Written on every change of a card, read once at start-up. Survives a deploy, a crash, a wiped folder and a bad machine - it sits in the database the office already backs up. |
| `Mail/mail-archive.json` | The local mirror the server kept the cards in before the table existed. Still written (unless `MAIL_ARCHIVE_FILE` points elsewhere), still read, and it is the **only** store when no database is configured (the tests, and a process that started degraded). |

`Mail/mailStore.js` keeps the pool in memory because the dashboards read it for
every refresh (`listAll`, `claim`, `get`); the database is what makes it durable.

## A card's statuses

| Status | Meaning | Lifetime |
| --- | --- | --- |
| `waiting` | On the dashboard, nobody has finished it | **Never expires.** A long weekend, a bank holiday, a deploy or a week of downtime cannot take it away; it is restored however old it is |
| `completed` | A worker saved the policy (or the reply) | Cleared a day after it was finished |
| `dismissed` | A worker discarded it with the X (hidden, not deleted) | Cleared a day after it was finished |
| `read` | It was read outside the app, or its broker was cut off | Cleared a day after it was finished |

The **finished** rows are cleared a day after they were *finished* (`UpdatedAtMs`,
not the arrival time), so the table holds one day of the office's history and
never grows into a copy of the mailboxes. A card that waited for a week and was
discarded this morning is still searchable until tomorrow morning. A `waiting` row
is never cleared - not by the sweep, not by the archive reader, not by the
24-hour rule that used to apply to every entry.

## The X on a card: discard

Every email card carries an X in its corner (`.email-card-x`). A worker - and an
admin - clicks it, confirms, and the card leaves **every** dashboard.

What the X does **not** do is delete anything:

| Before | After the X |
| --- | --- |
| The card is in the pool (`waiting`) | Removed from the pool, so no dashboard shows it |
| The email is in the day's archive | Still there, with status `dismissed` and its content (sender, subject, body, attachments) |
| A `mail_cards` row exists | The same row, `dismissed` - **not** deleted; cleared with the other finished rows a day later |
| The Gmail message | Left exactly as it was (read). It is not moved, re-labelled or removed |

So a card that was discarded by mistake is still findable: the dashboard's search
reads the day's archive (`list_emails` → `archived`), where it is listed with its
status, and clicking the card opens the whole email in a read-only panel (no
claim, no form). The X is the office's own queue being tidied, not an email being
thrown away.

Three things a dismissal will not do:

* it will not take a card **another worker has open** (claimed) - the card is back
  on the dashboard if they release it;
* it will not touch a card of another branch (one warning line is logged);
* it will not work for a broker account (role 3) - only the office works this queue.

A worker who is offline when they click the X does not lose the click: the
client keeps it in its durable queue and sends it at the next login
(`renderer/common.js` `queueDurableEmailWsAction`).

## What is written, and when

| Call | Written |
| --- | --- |
| `mailStore.add(email)` | Upsert as `waiting` - before the card is broadcast and before the Gmail message is marked read |
| `mailStore.markAnswered(id, by, text, at)` | `AnsweredAtMs` / `AnsweredBy` on every email of the thread (it stays `waiting`, parked); a new broker email clears them again (`clearAnsweredForThread`) |
| `mailStore.remove(id, "completed" \| "dismissed")` | Status update (the X sends `dismissed`) |
| `mailStore.evict(id)` (broker cut off, mail already read elsewhere) | Status update to `read`; the mail is handed back to Gmail as unread, so it can come back through the inbox |

Writes run one after another through a single queue, so a card that is completed
a moment after it arrived can never be overwritten by its own `waiting` row. A
failing write is logged once per failure streak and never thrown: the dashboards
of the running process keep working, and the file mirror still has the card.

Only the attachment **metadata** is stored (`{ id, filename, mimeType, size,
attachmentId }`) - never the bytes. The `attachmentId` is what lets a restored
card download its files from Gmail on demand; it is kept separately because
`ProcessEmail` holds it on a non-enumerable `_src` that JSON (and SQL) cannot see.

The attachment list is built **before** `mailStore.add()` is called: `add()`
writes the card (MySQL row, day's archive copy, JSON mirror) from the object as
it is at that moment, so a list filled afterwards left every stored waiting card
with `attachments: []`. A restart then restored cards whose files were not shown
and could no longer be fetched. `add()` and the ProcessEmail attachment builder
share the same card shape (`Mail/walkParts.js` `messageAttachments`), so the ids
also match the ones the thread endpoint lists for the same message.

## Start-up: `mailStore.openStore()`

`Mail/Mail.js` calls it before the first Gmail sweep:

1. Create the table if it is missing, and count its rows.
2. Load every `waiting` row (any age) and every finished row inside the day's
   search window into the pool / the day's archive.
3. Put the unfinished cards back on the dashboards (`restorePool`). Their
   messages are already read in Gmail, so no label change is sent.
4. **Only on the very first start on a database** (the table is still empty) the
   cards the JSON file holds are written into the table. That is the upgrade path
   from the file-based store, and it runs once: on every later start a `waiting`
   entry the table does not have is a stale copy of a card that was finished here,
   so it is dropped instead. Bringing such a card back would mean saving the same
   policy twice.
5. Clear the finished rows that fell out of the day's window, then start the
   background cleanup (`startPruner`), so a server that stays up for weeks clears
   them by itself.

## Clearing the finished cards

`mailStore.pruneFinished()` runs at start-up and then every
`MAIL_CARD_PRUNE_INTERVAL_MS` (an hour by default, timer `unref()`ed):

```sql
DELETE FROM mail_cards
 WHERE Status <> 'waiting' AND UpdatedAtMs < <now - 24h>
```

* It clears the table **and** the in-memory/file archive (`pruneArchive`), so the
  dashboard's search loses the card at the same moment the row goes.
* A `waiting` card is never touched, however old it is.
* The clock starts when the card was finished: `UpdatedAtMs` is written by the
  completion, the X and the eviction alike.
* A table that already existed without the `(Status, UpdatedAtMs)` index gets it
  added on the next start (`ensureMailCardTables` → `ensureRequiredKeys`), so the
  delete never turns into a full scan.

Log lines: `Cleared N finished email card(s) from the database`,
`Could not clear the finished email cards: ...` (once per failure streak).

If the database cannot be read at start-up, the server logs one line and uses the
file - a lost card that can still be recovered beats an empty dashboard.

## The table

```
mail_cards
  Account, MessageId, ThreadId, Sender, Subject, SentAt, MessageIdHeader,
  Body, Attachments (JSON), Status, SeenAtMs, UpdatedAtMs,
  AnsweredAtMs, AnsweredBy
  UNIQUE (Account, MessageId)
```

`AnsweredAtMs` / `AnsweredBy` keep the "replied to, waiting for the broker"
state with the card. It used to live only in `Mail/mailStore.js`'s memory, so a
restart made every answered conversation look like new work to a client that
had not sent the reply itself (another PC, or the dev profile). The row now
carries it, a restart restores it, and a new broker email clears it.

A deployment that ran the older code can fill the two columns for the cards
already answered with `tools/backfill-answered-cards.cjs` (dry run by default;
`--apply` writes, `--live` targets the live database). It only sets the answer
state - it completes, dismisses or deletes nothing.

The sender is `Sender` and the policy date is `SentAt` because `From` and `Date`
are reserved words in MySQL. The two timestamps are **epoch milliseconds**, not
`DATETIME`: the age of a card is compared with `Date.now()` inside the server, and
a `DATETIME` travels through the connection's timezone (`dateStrings` in
`main.js`) - an hour of drift there is either a day of forgotten cards or a card
that expires early.

Reading what the store holds (read-only, safe on the live database):

```sql
SELECT Account, MessageId, Status,
       FROM_UNIXTIME(SeenAtMs / 1000)   AS Arrived,
       FROM_UNIXTIME(UpdatedAtMs / 1000) AS LastChange,
       Subject
  FROM mail_cards
 WHERE Status = 'waiting'
 ORDER BY SeenAtMs;
```

## When a card does not show up

1. `SELECT * FROM mail_cards WHERE MessageId = '<the id>'` - no row at all means
   the card was never stored, so the problem is upstream: the sender is not a
   known broker (see "When an email does not become a card" in
   [gmail-quota.md](gmail-quota.md)).
2. A row with `Status = 'read'` means the card was evicted (broker cut off, over
   its balance, address removed) - the mail is unread in Gmail again and comes
   back when the cause is fixed.
3. A row with `Status = 'dismissed'` was discarded with the X. It is not deleted:
   look for it in the dashboard's search (today only), or read the row itself.
4. A `waiting` row that is not on a dashboard is a client problem, not a store
   problem: the row is what `list_emails` is built from.
5. `Failed to store an email card in the database` on the console means the row
   could not be written (the database was down); the card is still in memory and
   in the file mirror for that run.

## Releasing a card while the dashboard refreshes

`list_emails` is a snapshot of the waiting pool taken when it is asked: an email
that is still claimed at that moment is not in it. A release is announced
separately (`email_released`). When that push lands on a dashboard whose list
answer is still on its way, the answer predates the release - letting it win
took the card the push had just restored off the screen again, and it stayed
gone until the next relist (a relog).

`renderer/WorkPage/WorkPage.js` numbers every card push (`new_email`,
`email_released`, `email_claimed`, `email_completed`, ...) and remembers the
number a list request was asked at. A list answer only overrides pushes OLDER
than that: a released card keeps its place, a just-claimed one is not rebuilt,
and an ask that came in meanwhile is answered by one more (fresh) request. The
same rule guards `GET /requests` - a lease released by `request_updated` while
the list is in flight is not parked again by the older copy.

`test/client/emailCardRefreshRace.test.cjs` and
`test/client/requestCardRefreshRace.test.cjs` run the real reconcile code for
both directions.

## Tests

`test/server/mailCardsDb.test.cjs` - the table and the write-through: a card is
written before it is announced, a completion right after an arrival wins, a
restart restores the waiting cards with their attachments, **the X hides a card
without deleting it**, an unfinished card never expires, a finished one is cleared
a day after it was *finished* (and not before), the cleanup also runs while the
server is up, the first start imports the old file, a stale file cannot resurrect
a finished card, and a missing or broken database falls back to the file and never
empties the dashboard.

`test/server/websocket.test.cjs` - a worker's X hides the card for every
dashboard, a card another worker has open is left alone, and a broker account
cannot discard an office card.

`test/client/emailCardDiscard.test.cjs` - the X exists on every card and is wired
to the discard action, cancelling keeps the card, the whole conversation is
discarded, an offline worker's click is queued, and a card is kept when the click
never reached the server.

`test/server/mailStoreArchive.test.cjs` covers the file store itself (still the
fallback), `test/server/mailStoreAnswered.test.cjs` the thread state,
`test/server/mailIngest.test.cjs` and `test/server/mailSweepQuota.test.cjs` how a
card is created and swept.
