# Attachment downloads: PDF previews, retries and size limits

Everything the AddInsurance form does with an email attachment (and, the same
way, a broker request's file) between clicking a card and seeing the file.

## The bytes arrive as ONE WebSocket message

The card only carries attachment metadata (`{ id, filename, mimeType, size }`).
Opening the form asks the server for each file with a `get_attachment`
message; the reply is one JSON message whose `base64` field holds the whole
file. There is no byte stream to measure, so the progress bar is an estimate
(`renderer/attachmentProgress.js`) that stops at 90% until the reply really
arrives.

### Why the heartbeat must not judge the socket while a reply is on the wire

`UnreadEmailSocket` pings the server every 20 s and reconnects when no message
arrives 10 s after the ping (`WS_PING_INTERVAL_MS` / `WS_PONG_TIMEOUT_MS`).
While a multi-megabyte attachment frame is being received:

- the browser only reports a message once the **whole** frame arrived, and
- the server's `pong` is a data message queued **behind** that frame on the
  same connection.

So a missed pong during a download proves nothing. The form therefore calls
`emailSocket.beginLongReply()` when it sends `get_attachment` and
`emailSocket.endLongReply()` when the reply arrives (or the transfer times
out). While the counter is above 0 the pong timeout keeps the socket open; the
attachment's own transfer timeout (`attachmentTimeoutMs`) is the watchdog:

`30 s + size × 1.37 / 32 KB/s`, capped at 5 minutes.

A new connection (`connect()`, `close()`) resets the counter - everything that
was in flight died with the old socket.

## Attachments of a whole conversation (a secondary reply)

An attachment does not have to come with the first email. A broker often sends
the request first and the talon/policy as a **secondary reply in the same Gmail
thread**. The form therefore lists the files of every message of the
conversation, grouped by the email that carried them
(`emailConversationAttachmentGroups` in `renderer/emailConversation.js`):

- the dashboard card's own emails (`PendingEmail.threadEmails`, built in
  `WorkPage.openEmailInNewForm`);
- every message of the Gmail thread from `GET /worker/emails/:id/thread` -
  each message now carries its `attachments` metadata. A reply that is no
  longer a card of its own (another worker's claim, already finished, or a
  card restored without its attachment list) is merged in by
  `emailConversationMergeThreadEmails`, and the gallery is rebuilt with
  `renderEmailAttachmentsSection` so the file can be picked (certificate) and
  printed like any other;
- a reply that arrives **while the form is open**: its `new_email` WebSocket
  frame is folded in by `handleEmailCardReply` - the files are pinned to the
  gallery, its message id joins the set the form completes when the policy is
  saved (`threadMessageIds`), and its text joins the conversation history.

Every attachment keeps the `messageId` of the message that carries it, and the
`get_attachment` request is sent with that message id. Server side, the bytes
are resolved from the live card when it is still in `mailStore`, otherwise
from the message read for the conversation (or read once from Gmail, cached for
`GMAIL_THREAD_MESSAGE_CACHE_MS`); the branch must be able to see a card of that
conversation.

## Retries, give-ups and what the worker is told

| Situation | The card shows | What happens |
| --- | --- | --- |
| Transfer timeout (no reply in time) | `email.downloadRetrying` — „Връзката прекъсна — нов опит…“ | retried with backoff (1.5 s, doubling, max 30 s), up to 6 attempts per attachment |
| The socket really dropped (`close`) | the same label on anything mid-download | the reconnect (`auth_ok` → `retryPendingAttachments`) re-queues everything still missing |
| The server answered `ok:false` (Gmail quota cooldown, "Not found"…) | `email.downloadFailed` — „Изтеглянето не успя — нов опит…“ | logged, retried with the same budget |
| `tooLarge` (over the server's 30 MB hard limit) | the PDF's preview picture (when it is a PDF), a note with `email.downloadTooLarge`, Print disabled | never retried (`entry.permanent`) |
| 6 attempts used up | the filename placeholder / disabled tile | gives up for this card |

The retry budget (`attempts`) is kept across reconnects: a connection that
keeps dropping ends in the graceful fallback instead of looping forever.

## PDFs are delivered as pictures (the PDF itself is never sent)

The server renders page 1 of a PDF to a 200 DPI JPEG and delivers **only that
picture**: the reply's `base64` is the JPEG, `mimeType` is `image/jpeg`,
`rendered` is true (`Mail/attachmentDelivery.js` with `pdfAsImage`). The form
then:

- replaces the "PDF" tile with the same picture preview a photo gets (zoom /
  pan / rotate viewer, print, certificate picker);
- makes `entry.base64` the delivered picture, so the Print button, the
  right-click menu and the attachment window act on the picture too — opened
  or printed as `<name>.jpg` (`image/jpeg`), never as a `.pdf` holding JPEG
  bytes (`attachmentDeliveryName` / `attachmentDeliveredMime` in
  AddInsurance.js);
- shows a “Compressed copy” note when the server had to compress the file to
  send it (`compressed: true`).

If the server cannot render a PDF (broken or password-protected) the reply is
`ok:false, failed:true` and the tile is disabled at once - there is no PDF to
fall back on. An **older server** that still sends the PDF bytes plus a
`preview` keeps working: the picture is shown and the menu acts on the PDF.

Broker request files follow the same rule in the office card: the office
`GET /requests/:id/documents/:docId` endpoint delivers a PDF as its rendered
picture (`pdfAsImage: true`, `requestDocumentPreviews` in AddInsurance.js).
The broker-facing endpoints (`/client/requests/...`, `/api/broker/v1/...`)
still deliver the real PDF with the picture beside it as `preview` - a broker's
paperwork stays a proper PDF.

The Annulled tab also needs the real policy PDFs. Its card fetches policy files
through `GET /insurances/:blancNumber/documents/:docId?pdf=1`, which keeps a
stored final PDF as `application/pdf` for review, download and printing. Without
`?pdf=1` that endpoint still returns the rendered picture used for thumbnails.

## Size policy (server side)

- **Hard limit 30 MB**: nothing larger is accepted or delivered. A PDF over the
  limit still shows its first page (the picture only, as `preview`).
- **Soft target 10 MB**: a non-rendered file between 10 and 30 MB is first
  compressed (PDF: re-rendered pages rebuilt with `pdf-lib`; photo: scaled down
  JPEG); if that cannot get it under 10 MB the original is sent as it is.
  Rendered PDF pictures are far below the target by construction.
- The original bytes are never modified: email bytes stay cached from Gmail,
  request documents keep their row in `broker_request_documents`.

The server that runs the server-side tests lives in the sibling
`InsuranceServer` repository; its README has the full setting table.
