"use strict";

if (!requireLogin()) {
  throw new Error("Not logged in");
}

const DurationOptions = ["15 дена", "1 месец", "3 месеца"];
const DurationInput = document.getElementById("DurationInput");
const StartDateInput = document.getElementById("StartDateInput");
const InsuranceForm = document.getElementById("InsuranceForm");
const SubmitFormButton = document.getElementById("SubmitFormButton");
const ClearButton = document.getElementById("ClearButton");
const BackButton = document.getElementById("BackButton");
const LangButton = document.getElementById("LangButton");
const BulinsButton = document.getElementById("BulinsButton");
const EmailInfoButton = document.getElementById("EmailInfoButton");
const DisplayMsg = document.getElementById("DisplayMsg");
const EmailSide = document.getElementById("EmailSide");
const EmailSideTitle = document.getElementById("EmailSideTitle");
const EmailSideBody = document.getElementById("EmailSideBody");
const ReplySection = document.getElementById("ReplySection");
const ReplyInput = document.getElementById("ReplyInput");
const ReplyButton = document.getElementById("ReplyButton");
const ConversationSection = document.getElementById("ConversationSection");
const ConversationStatus = document.getElementById("ConversationStatus");
const ConversationHistory = document.getElementById("ConversationHistory");

// File drop area
const DropArea = document.getElementById("DropArea");
const FileInput = document.getElementById("FileInput");
const DroppedFiles = document.getElementById("DroppedFiles");

// Image viewer
const ImageViewer = document.getElementById("ImageViewer");
const ViewerStage = document.getElementById("ViewerStage");
const ViewerCanvas = document.getElementById("ViewerCanvas");
const ViewerImage = document.getElementById("ViewerImage");
const ViewerZoomIn = document.getElementById("ViewerZoomIn");
const ViewerZoomOut = document.getElementById("ViewerZoomOut");
const ViewerResetZoom = document.getElementById("ViewerResetZoom");
const ViewerRotateLeft = document.getElementById("ViewerRotateLeft");
const ViewerRotateRight = document.getElementById("ViewerRotateRight");
const ViewerPrint = document.getElementById("ViewerPrint");
const ViewerClose = document.getElementById("ViewerClose");

const FormInputArray = Array.from(document.getElementsByClassName("FormInput"));
const ClearFormArray = Array.from(document.getElementsByClassName("ClearForm"));

let droppedFiles = []; // { filename, mimeType, size, base64 }
let viewerScale = 1;
let viewerRotation = 0; // degrees, always one of 0 / 90 / 180 / 270
// The picture's own pixel size and the scale that shows all of it in the stage.
// Zoom (viewerScale) is a multiplier on that fit size, so "100%" is the whole
// picture in view and a zoomed picture gets real scrollable area.
let viewerNaturalWidth = 0;
let viewerNaturalHeight = 0;
let viewerFitScale = 1;

// Scroll-to-cycle for dropdowns. Works while the mouse hovers the select (no
// focus needed). A "change" event is dispatched so the price auto-calculates
// like a normal selection.
function enableWheelSelect(select) {
  if (!select) return;
  select.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const count = select.options.length;
      if (!count) return;
      const step = e.deltaY > 0 ? 1 : -1;
      select.selectedIndex = (select.selectedIndex + step + count) % count;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    },
    { passive: false }
  );
}

enableWheelSelect(DurationInput);
enableWheelSelect(document.getElementById("AutoTypeInput"));

// Make the whole date field open the calendar on click, not just the small
// icon on the right. Clicking the input (or its label) triggers the native
// date picker if the browser supports showPicker(); otherwise a normal focus
// still lets the user type a date.
function openDatePicker(input) {
  if (!input) input = StartDateInput;
  if (!input) return;
  try {
    if (typeof input.showPicker === "function") input.showPicker();
    else input.focus();
  } catch {
    input.focus();
  }
}

if (StartDateInput) {
  StartDateInput.addEventListener("click", () =>
    openDatePicker(StartDateInput)
  );
  const startLabel = document.querySelector('label[for="StartDateInput"]');
  if (startLabel) {
    startLabel.addEventListener("click", (e) => {
      e.preventDefault();
      openDatePicker(StartDateInput);
    });
  }
}
// Seed sensible defaults.
DurationInput.value = DurationOptions[1];

// Language toggle.
function syncLangButton() {
  if (!LangButton) return;
  LangButton.textContent = getLang() === "bg" ? "EN" : "BG";
}
LangButton.addEventListener("click", () => {
  toggleLang();
  syncLangButton();
  // Re-render the dynamic email panel and dropped-file list so their labels
  // follow the newly selected language too (static labels are handled by
  // translatePage, invoked inside toggleLang).
  renderEmailSide();
  renderDroppedFiles();
  requestEmailAttachments();
});
syncLangButton();

// ---------------------------------------------------------------------------
// Pending unread email (set by the dashboard before navigating here)
// ---------------------------------------------------------------------------
let PendingEmail = null;
try {
  const raw = localStorage.getItem("pendingEmail");
  if (raw) PendingEmail = JSON.parse(raw);
} catch {
  PendingEmail = null;
}

// A broker REQUEST (sent from the BrokerClient) is handled by this same form:
// it carries the policy details the broker typed, its files and the
// conversation, and saving the policy approves the request (the server sends the
// documents through the request channel instead of a reply email).
let PendingRequest = null;
try {
  const raw = localStorage.getItem("pendingRequest");
  if (raw) PendingRequest = JSON.parse(raw);
} catch {
  PendingRequest = null;
}
// One source at a time: a form opened for a request is never an email form.
if (PendingRequest) PendingEmail = null;

// Whether this form was opened from an email card (true) or from the
// "+ Add Insurance" button (walk-in, false). Captured once at load: the
// PendingEmail object itself is cleared after a successful save, but the
// page keeps the date rules of the mode it was opened in.
const OpenedFromEmail = !!PendingEmail;
// Same for a broker request (BrokerClient).
const OpenedFromRequest = !!PendingRequest;

// The portal visit this form belongs to. Returning to Bulins with the same id
// reopens the page the worker left, instead of starting a second server-side
// draft; a different email/request/walk-in is a different visit. A dashboard
// walk-in/scan stores its id before opening the portal; the form takes it here
// (and removes it so a later insurance never reuses it).
const WalkInVisitId = (() => {
  try {
    const raw = localStorage.getItem("bulinsVisitId");
    localStorage.removeItem("bulinsVisitId");
    return raw || "";
  } catch (err) {
    return "";
  }
})();
const BulinsVisitId = OpenedFromRequest
  ? `request:${PendingRequest && PendingRequest.id != null ? PendingRequest.id : "request"}`
  : OpenedFromEmail
    ? `email:${PendingEmail && PendingEmail.messageId ? PendingEmail.messageId : "email"}`
    : WalkInVisitId ||
      `walkin:${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

// The walk-in auto-save: set by the dashboard when the worker pressed "Mark as
// completed" on the portal's saved page with both PDFs downloaded. This page
// then saves the policy with the tariff price and cash (see setupAutoSave) and
// lands on the dashboard; anything it cannot determine exactly shows the
// pre-filled form instead, never a guessed price.
const AUTO_SAVE = (() => {
  try {
    const wanted = localStorage.getItem("autoSaveInsurance") === "1";
    localStorage.removeItem("autoSaveInsurance");
    return wanted;
  } catch (err) {
    return false;
  }
})();

// ---------------------------------------------------------------------------
// The request while the form is open
// ---------------------------------------------------------------------------
// A request lives on the server, so the broker can write on it while the
// employee is filling the policy in ("please hurry", a corrected number). The
// socket (see setupEmailSocket) only says that this one changed; the form then
// re-reads it, so the side panel and the conversation always show the server's
// copy - never the snapshot the page was opened with. The form's inputs are
// never touched, so nothing typed is lost.
let lastBrokerMessageSeenAt = newestBrokerMessageAt(PendingRequest);

/** Epoch ms of the broker's newest message of a full request; 0 when none. */
function newestBrokerMessageAt(request) {
  const messages = Array.isArray(request && request.messages)
    ? request.messages
    : [];
  let newest = 0;
  for (const message of messages) {
    if (!message || message.direction === "employee") continue;
    const at = requestMessageTime(message.at);
    if (at > newest) newest = at;
  }
  return newest;
}

/**
 * Apply a fresh copy of the request: the side panel, the conversation and the
 * hand-off in localStorage all follow it.
 */
function applyPendingRequest(request) {
  if (!request || !request.id) return;
  const refundStatus = String((request.refund && request.refund.status) || "").toLowerCase();
  if (
    OpenedFromRequest &&
    (["pending", "processing"].includes(refundStatus) ||
      String((request.payment && request.payment.status) || "").toLowerCase() === "refunded")
  ) {
    // The broker asked for a refund while this form was open (or the admin
    // already approved it). Stop the employee from creating a policy on it and
    // release the office claim so the refund can be decided.
    setMessage(t("requests.refundWhileWorking"), true);
    requestClaimReleased = true;
    stopRequestClaim();
    if (SubmitFormButton) SubmitFormButton.disabled = true;
  }
  PendingRequest = request;
  try {
    localStorage.setItem("pendingRequest", JSON.stringify(request));
  } catch (err) {
    // storage blocked: the page still works with what it holds in memory
  }
  renderEmailSide();
  const newest = newestBrokerMessageAt(request);
  if (newest > lastBrokerMessageSeenAt) {
    lastBrokerMessageSeenAt = newest;
    // The employee is looking at it now: tell the server it was read, and let
    // the conversation say a new message just landed.
    api(`/requests/${request.id}/seen`, { method: "POST" }).catch(() => {});
    pulseRequestConversation();
  }
}

/** Re-read the request from the server (a socket message, or a reconnect). */
async function refreshPendingRequest() {
  if (!OpenedFromRequest || !PendingRequest) return;
  try {
    const data = await api(`/requests/${PendingRequest.id}`);
    if (data && data.request) applyPendingRequest(data.request);
  } catch (err) {
    console.warn("Failed to refresh the request:", err);
  }
}

/** The socket's request_updated: the payload already carries the whole request. */
function handleRequestUpdated(msg) {
  if (!OpenedFromRequest || !PendingRequest) return;
  const data = msg && msg.data;
  if (!data || Number(data.id) !== Number(PendingRequest.id)) return;
  if (Array.isArray(data.messages)) {
    applyPendingRequest(data);
    return;
  }
  void refreshPendingRequest();
}

/** The broker withdrew the request (or the daily sweep removed it). */
function handleRequestDeleted(msg) {
  if (!OpenedFromRequest || !PendingRequest) return;
  const data = msg && msg.data;
  if (!data || Number(data.id) !== Number(PendingRequest.id)) return;
  // Nothing typed is lost, but the policy can no longer be accepted: the request
  // it answers no longer exists (the broker deleted it, or the daily sweep took
  // it). Say so plainly and stop the Save button - from here on it could only
  // ever fail, and typing on would waste the employee's time.
  setMessage(t("requests.deletedWhileWorking"), true);
  requestClaimReleased = true;
  stopRequestClaim();
  if (SubmitFormButton) SubmitFormButton.disabled = true;
}

// ---------------------------------------------------------------------------
// The lease on the request while the form is open
// ---------------------------------------------------------------------------
// A pending request is leased to whoever is changing it (see the server's
// db/brokerRequests.js). This form takes the lease when it opens, renews it
// while it stays open and gives it back when it closes - so the broker cannot
// rewrite the details the employee is filling in, and the dashboard can show the
// card as "being worked on" instead of offering it to everybody.
//
// The lease is short on purpose: a PC that dies, or a page that is closed without
// a word, must not keep a request blocked. It simply runs out.
const REQUEST_CLAIM_RENEW_MS = 60000;
let requestClaimTimer = null;
let requestClaimReleased = false;

/** Take the lease, or renew it. One the broker took meanwhile is reported. */
async function claimPendingRequest() {
  if (!OpenedFromRequest || !PendingRequest || requestClaimReleased) return;
  try {
    await api(`/requests/${PendingRequest.id}/claim`, { method: "POST" });
  } catch (err) {
    if (err && err.status === 409) {
      // Somebody else is on it: an employee filling in the policy (this form's
      // lease ran out while the PC was offline, say), or another employee. What
      // is on screen may already be out of date.
      setMessage(
        t(
          err.code === "claimed_by_office"
            ? "requests.alreadyClaimed"
            : "requests.brokerEditingHint"
        ),
        true
      );
      return;
    }
    // 404 is a request that is gone (or an older server without the endpoint):
    // the save and the deletion message answer that; there is nothing to renew.
    if (!err || err.status !== 404) {
      console.warn("Could not take the request's lease:", err);
    }
  }
}

/** Keep the lease alive for as long as the form is open. */
function startRequestClaim() {
  if (!OpenedFromRequest || !PendingRequest) return;
  void claimPendingRequest();
  if (requestClaimTimer) clearInterval(requestClaimTimer);
  requestClaimTimer = setInterval(
    () => void claimPendingRequest(),
    REQUEST_CLAIM_RENEW_MS
  );
}

/** Stop renewing without telling the server (the request itself is gone). */
function stopRequestClaim() {
  if (requestClaimTimer) {
    clearInterval(requestClaimTimer);
    requestClaimTimer = null;
  }
}

/** Give the lease back: the form is closing, or the policy is saved. */
function releaseRequestClaim() {
  if (!OpenedFromRequest || !PendingRequest || requestClaimReleased) return;
  requestClaimReleased = true;
  stopRequestClaim();
  api(`/requests/${PendingRequest.id}/claim`, { method: "DELETE" }).catch(() => {});
}

/** One calm highlight on the conversation when a new message lands while open. */
let requestConversationPulseTimer = null;
function pulseRequestConversation() {
  if (!ConversationHistory) return;
  ConversationHistory.classList.remove("has-new-message");
  void ConversationHistory.offsetWidth;
  ConversationHistory.classList.add("has-new-message");
  clearTimeout(requestConversationPulseTimer);
  requestConversationPulseTimer = setTimeout(() => {
    ConversationHistory.classList.remove("has-new-message");
  }, 1800);
}

// ---------------------------------------------------------------------------
// Certificate mode (Bulins)
// ---------------------------------------------------------------------------
// The dashboard opens this same page - the email, its attachments and the reply
// box - with the inputs hidden: the worker looks at every file, replies to the
// broker if something is wrong, picks the registration certificate and
// continues to Bulins. The mode is set by the dashboard in localStorage and
// removed here, so a normal open is never affected.
const CERTIFICATE_MODE = (() => {
  let wanted = false;
  try {
    wanted = localStorage.getItem("addInsuranceMode") === "certificate";
    localStorage.removeItem("addInsuranceMode");
  } catch (err) {
    wanted = false;
  }
  // A broker request needs the same first step as an email: the worker reads
  // the broker's files, picks the registration certificate and prints it before
  // the portal is opened (see openRequestInForm in WorkPage.js). While the
  // Settings tab's Bulins switch is off the picker is skipped too: the form
  // saves the policy itself and nothing is entered into the portal.
  return (
    wanted &&
    isBulinsWebFormEnabled() &&
    !!(PendingEmail || PendingRequest)
  );
})();

// True while the attachments are the certificate picker. It is switched off
// when the picker gives way to the form (see leaveCertificateMode), so the same
// attachments go back to being ordinary files with an ordinary Print button.
let certificatePicking = CERTIFICATE_MODE;

// Set while the Bulins view is over this page, so its close event is acted on
// only by the flow that opened it.
let certificateOpened = false;
// The same for the header's "Bulins →" button: the worker went back to the
// portal from this form and its result belongs to the fields here (see
// setupBulinsSwitch and setupBulinsCloseWatcher).
let bulinsSwitchOpened = false;
// The file the worker clicked as the certificate. It is kept by kind + id, not
// by element, so a re-render of the gallery (a language change) can put the
// marks back on the new nodes. `certificateConfirmedKey` is the file the blue
// button has already accepted (it carries the ✓ badge).
let certificateChoice = null; // { kind: "email"|"request", id, filename, mimeType }
let certificateConfirmedKey = null;
// The picture the viewer's blue button printed, kept so the certificate window
// can show exactly what the worker saw (its rotation included).
let certificatePicture = "";
// Set by setupCertificateMode: keeps its status line and blue button in step
// with the selection, and runs the print + open flow.
let certificatePanelUpdate = null;
let certificateOpenHandler = null;

/** A stable DOM key for one candidate: "email:12" / "request:3". */
function certificateKey(kind, id) {
  return `${kind}:${id}`;
}

/**
 * Put the selection marks on every attachment currently on the page. The
 * candidates are the real attachments (the email gallery and a request's file
 * list), so nothing has to be repeated in a separate picker list.
 */
function applyCertificateMarks() {
  const selectedKey = certificateChoice
    ? certificateKey(certificateChoice.kind, certificateChoice.id)
    : "";
  for (const node of document.querySelectorAll("[data-certificate-key]")) {
    const key = node.dataset.certificateKey || "";
    const selected = key !== "" && key === selectedKey;
    const chosen = key !== "" && key === certificateConfirmedKey;
    node.classList.toggle("certificate-selected", selected);
    node.classList.toggle("certificate-chosen", chosen);
    const badge = node.querySelector(".certificate-badge");
    if (chosen && !badge) {
      node.appendChild(
        el("span", t("pickCert.chosen"), { class: "certificate-badge" })
      );
    } else if (!chosen && badge) {
      badge.remove();
    }
  }
}

/** The worker clicked this attachment: it is the certificate being considered. */
function selectCertificate(kind, item) {
  if (!certificatePicking || !item) return;
  // An email attachment's id is the server's own id and may be a string
  // ("att-m1-0"), while a request document's is a number. Both are valid; only
  // an empty id (a nameless placeholder) cannot be chosen.
  const rawId = item.id;
  const id =
    typeof rawId === "number" ? rawId : String(rawId == null ? "" : rawId).trim();
  if (id === "") return;
  certificateChoice = {
    kind,
    id,
    filename: item.filename || "",
    mimeType: item.mimeType || "",
  };
  // A new choice invalidates the file the blue button accepted before.
  certificateConfirmedKey = null;
  // A picture kept for the previous choice must never show for this one.
  certificatePicture = "";
  applyCertificateMarks();
  if (typeof certificatePanelUpdate === "function") certificatePanelUpdate();
}

// The scan this walk-in came from: its image is deleted once the policy is
// saved. A cancelled form keeps the file (nothing is deleted without a save).
const ScanFile = (() => {
  try {
    const raw = localStorage.getItem("pendingScanFile");
    localStorage.removeItem("pendingScanFile");
    return raw || null;
  } catch (err) {
    return null;
  }
})();

// What the step before this form already knows - a scan, or the portal's own
// result page. Read once and removed, so a stale set can never reach a later
// form. The form's own prefill (a broker request) still runs on top of it.
const BulinsPrefill = (() => {
  try {
    const raw = localStorage.getItem("bulinsPrefill");
    localStorage.removeItem("bulinsPrefill");
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch (err) {
    return null;
  }
})();

const ScanId = !OpenedFromEmail && !OpenedFromRequest && ScanFile && BulinsPrefill?.scanId;
let pdfWatchReady = false;
let pdfConflict = false;
let confirmedPlate = Boolean(BulinsPrefill?.portalRecord?.CarNumber);

// Warnings the scan carried (the image could not be decoded, or the OCR plate
// disagrees with the certificate's QR code). The same list is handed to the
// Bulins overlay when the portal opens from this form.
const ScanWarnings = BulinsPrefill && Array.isArray(BulinsPrefill.warnings)
  ? scanWarningList({ warnings: BulinsPrefill.warnings })
  : [];
(function renderScanWarnings() {
  const box = document.getElementById("ScanWarningBanner");
  if (!box || ScanWarnings.length === 0) return;
  const title = document.createElement("strong");
  title.textContent = t("scans.warningTitle");
  const list = document.createElement("ul");
  for (const warning of ScanWarnings) {
    const item = document.createElement("li");
    item.textContent = warning.text;
    list.appendChild(item);
  }
  box.replaceChildren(title, list);
  box.hidden = false;
})();

// The hand-off the autonomous kiosk writes (renderer/Autonomous/Autonomous.js
// marks it `autonomous: true`): this page is saving the policy the kiosk just
// issued. Only that policy uses the blancs loaded in the printer's stack (see
// docs/blanc-stack.md) - a worker's own walk-in, a dashboard-completed walk-in,
// an email policy and a broker request never touch the stack.
const KioskVisit = Boolean(BulinsPrefill && BulinsPrefill.autonomous === true);

// Today's date as YYYY-MM-DD in local time — the value format expected by
// <input type="date">. Built from local components (not toISOString) so the
// day never shifts around midnight.
function todayLocalDate() {
  const now = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

// The current local date and time as "YYYY-MM-DD HH:MM:SS" (MySQL DATETIME).
// Sent as the insurance's creation time, which the server stores as is.
function localDateTimeNow() {
  const now = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return (
    `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())} ` +
    `${p(now.getHours())}:${p(now.getMinutes())}:${p(now.getSeconds())}`
  );
}

// Walk-in insurances start with today's date pre-filled. Email insurances
// keep the date unselected on purpose: the worker must choose it, and the
// submit is rejected with an error while it is still empty.
if (!OpenedFromEmail && StartDateInput) {
  StartDateInput.value = todayLocalDate();
}

let emailSocket = null;

// The server sends email attachments as metadata only ({ id, filename,
// mimeType, size }). The bytes of EVERY attachment (images, PDFs, documents…)
// are fetched lazily over the WebSocket via a "get_attachment" message. This
// maps an attachment id to its on-screen element so the get_attachment reply
// can fill it in once the bytes arrive: images get an <img> preview, any other
// file gets a clickable tile that opens it with the system's default app.
const emailAttachmentEntries = new Map(); // id -> { img|tile, att, wrap, requested, attempts, gaveUp, base64 }

function isImageAttachment(att) {
  return typeof att.mimeType === "string" && att.mimeType.startsWith("image/");
}

// A PDF is a document, but the server renders its first page to a picture and
// sends ONLY that picture (see getAttachment in the server's
// Mail/ProcessEmail.js): what the form shows, prints and opens for a PDF
// attachment is the generated image, never the PDF itself.
function isPdfAttachment(att) {
  if (!att) return false;
  const mime = typeof att.mimeType === "string" ? att.mimeType.toLowerCase() : "";
  if (mime === "application/pdf") return true;
  return (
    typeof att.filename === "string" &&
    att.filename.toLowerCase().endsWith(".pdf")
  );
}

// The mime type of the bytes that were actually DELIVERED for an entry (a PDF
// comes back as image/jpeg), falling back to the card's own metadata.
function attachmentDeliveredMime(entry) {
  const delivered = entry && entry.deliveredMime;
  if (typeof delivered === "string" && delivered) return delivered;
  return (
    (entry && entry.att && entry.att.mimeType) || "application/octet-stream"
  );
}

// The name the delivered bytes really are: a PDF rendered to a picture is
// printed/opened as "scan.jpg", not as a ".pdf" holding JPEG bytes.
function attachmentDeliveryName(filename, mimeType) {
  const name = String(filename || "attachment");
  const mime = String(mimeType || "").toLowerCase();
  if (!mime.startsWith("image/")) return name;
  if (/\.(jpe?g|png|gif|webp|bmp|heic|heif|tiff?)$/i.test(name)) return name;
  const ext =
    mime === "image/png" ? "png" : mime === "image/webp" ? "webp" : "jpg";
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  return `${stem}.${ext}`;
}

// --- Attachment loading resilience -------------------------------------------
// Attachment bytes are fetched lazily over the WebSocket. A slow or unstable
// connection can lose either the request or its reply (a half-open socket
// swallows the send silently even though its readyState is still OPEN), which
// previously left pictures stuck in the "loading" state forever. These bounds
// retry automatically with backoff, give up gracefully only after several
// failures, and re-request anything still missing whenever the socket
// reconnects.
const ATTACHMENT_TIMEOUT_BASE_MS = 30000; // grace period before assuming the request was lost
const ATTACHMENT_TIMEOUT_MAX_MS = 5 * 60 * 1000; // hard cap for very large files
const ATTACHMENT_SLOW_BYTES_PER_SEC = 32 * 1024; // floor for a genuinely slow link
const ATTACHMENT_MAX_ATTEMPTS = 6; // requests per attachment, kept across reconnects
const ATTACHMENT_RETRY_BASE_MS = 1500; // first retry delay (doubles each time)
const ATTACHMENT_CONCURRENCY = 2; // max concurrent attachment downloads over the socket

// A request is only "done" once the bytes have actually arrived.
function isAttachmentLoaded(entry) {
  return Boolean(entry && ((entry.img && entry.img.src) || entry.base64));
}

// Timeout for one request: a fixed grace period plus the time the bytes need at
// the slowest speed we still want to support, so a big photo on a bad
// connection is not aborted mid-transfer.
function attachmentTimeoutMs(entry) {
  const size = (entry.att && entry.att.size) || 0;
  const transferMs = (size * 1.37 * 1000) / ATTACHMENT_SLOW_BYTES_PER_SEC;
  return Math.min(ATTACHMENT_TIMEOUT_BASE_MS + transferMs, ATTACHMENT_TIMEOUT_MAX_MS);
}

function clearAttachmentTimers(entry) {
  if (entry.timer) {
    clearTimeout(entry.timer);
    entry.timer = null;
  }
  if (entry.retryTimer) {
    clearTimeout(entry.retryTimer);
    entry.retryTimer = null;
  }
  if (entry.progressTimer) {
    clearInterval(entry.progressTimer);
    entry.progressTimer = null;
  }
  if (entry.progressHideTimer) {
    clearTimeout(entry.progressHideTimer);
    entry.progressHideTimer = null;
  }
  // Whatever ended the request (reply, timeout, give-up, re-render, reconnect)
  // the socket is no longer waiting for a big reply for this attachment.
  setAttachmentBusy(entry, false);
}

// --- Long replies and the WebSocket heartbeat -------------------------------
// An attachment's bytes arrive as ONE WebSocket message. While that frame is
// on the wire the server's heartbeat pong is queued behind it on the same
// connection, so the socket's own pong timeout must not judge the connection
// during that time (see UnreadEmailSocket.sendPing). Tell the socket that a
// large reply is outstanding for as long as the request is in flight; the
// attachment's own transfer timeout below stays the watchdog.
function setAttachmentBusy(entry, busy) {
  if (!entry) return;
  const on = Boolean(busy);
  if (Boolean(entry.longReply) === on) return;
  entry.longReply = on;
  if (!emailSocket) return;
  if (on) {
    if (typeof emailSocket.beginLongReply === "function") {
      emailSocket.beginLongReply();
    }
  } else if (typeof emailSocket.endLongReply === "function") {
    emailSocket.endLongReply();
  }
}

// --- Attachment download progress UI ----------------------------------------
// The bytes are delivered in one WebSocket message, so there is no byte stream
// to measure. attachmentProgress.js turns the attachment's size and the time
// the request has been running into a conservative percentage that stops at
// 90% until the reply really arrives. Until then a spinner and the moving bar
// make it obvious that the picture is still being downloaded, instead of a
// thumbnail that looks frozen.
function stopAttachmentProgress(entry) {
  if (entry && entry.progressTimer) {
    clearInterval(entry.progressTimer);
    entry.progressTimer = null;
  }
}

function paintAttachmentProgress(entry) {
  if (!entry || !entry.progress) return;
  const done = isAttachmentLoaded(entry);
  const percent = attachmentProgressPercent(
    entry.att && entry.att.size,
    Date.now() - (entry.progressStartedAt || Date.now()),
    done
  );
  const overlay = entry.progress.el;
  const fill = entry.progress.fill;
  const label = entry.progress.label;
  overlay.classList.add("active");
  overlay.classList.toggle("indeterminate", percent === null);
  overlay.classList.toggle("complete", done);
  if (percent === null) {
    // No size from the server: an animated bar is the honest option.
    fill.style.width = "";
    label.textContent = t("email.downloadingUnknown");
  } else {
    fill.style.width = `${percent}%`;
    label.textContent = done
      ? t("email.downloaded")
      : fmt(t("email.downloading"), { percent });
  }
  if (done) stopAttachmentProgress(entry);
}

// Begin (or restart, after a retry) the moving progress bar for one image.
function startAttachmentProgress(entry) {
  if (!entry || !entry.progress) return;
  entry.progressStartedAt = Date.now();
  stopAttachmentProgress(entry);
  clearTimeout(entry.progressHideTimer);
  entry.progressHideTimer = null;
  paintAttachmentProgress(entry);
  entry.progressTimer = setInterval(() => paintAttachmentProgress(entry), 250);
}

// The picture is queued behind the concurrency limit (or waiting for a retry):
// show the spinner straight away so it never looks frozen before its request
// is actually sent.
function showQueuedAttachmentProgress(entry) {
  if (!entry || !entry.progress) return;
  stopAttachmentProgress(entry);
  const overlay = entry.progress.el;
  overlay.classList.add("active", "indeterminate");
  overlay.classList.remove("complete");
  entry.progress.fill.style.width = "";
  entry.progress.label.textContent = t("email.downloadingUnknown");
}

// The connection dropped (or the server reported a problem): keep the overlay
// visible, but say what is happening instead of leaving a bar frozen at its
// last value. `labelKey` picks the words: "connection lost" for a timeout or a
// dropped socket, "download failed" when the server itself answered with an
// error (a Gmail rate limit, a missing file…).
function pauseAttachmentProgress(entry, labelKey = "email.downloadRetrying") {
  if (!entry || !entry.progress) return;
  stopAttachmentProgress(entry);
  const overlay = entry.progress.el;
  overlay.classList.add("active", "indeterminate");
  overlay.classList.remove("complete");
  entry.progress.fill.style.width = "";
  entry.progress.label.textContent = t(labelKey);
}

// The bytes are here: show 100% for a moment, then fade the overlay out so it
// does not cover the picture.
function finishAttachmentProgress(entry) {
  if (!entry || !entry.progress) return;
  stopAttachmentProgress(entry);
  const overlay = entry.progress.el;
  overlay.classList.add("active", "complete");
  overlay.classList.remove("indeterminate");
  entry.progress.fill.style.width = "100%";
  entry.progress.label.textContent = t("email.downloaded");
  clearTimeout(entry.progressHideTimer);
  entry.progressHideTimer = setTimeout(() => {
    entry.progressHideTimer = null;
    overlay.classList.remove("active");
  }, 450);
}

function hideAttachmentProgress(entry) {
  if (!entry || !entry.progress) return;
  stopAttachmentProgress(entry);
  clearTimeout(entry.progressHideTimer);
  entry.progressHideTimer = null;
  entry.progress.el.classList.remove("active", "indeterminate", "complete");
}

// The server answered but could not deliver the bytes (fetch failed, a Gmail
// quota cooldown…). Retry a few times in case it was transient, then fall back
// to the filename placeholder / a disabled tile.
function onAttachmentFailed(entry, labelKey = "email.downloadRetrying") {
  if (entry.gaveUp || entry.permanent) return;
  if (entry.attempts >= ATTACHMENT_MAX_ATTEMPTS) {
    giveUpOnAttachment(entry, "failed");
  } else {
    scheduleAttachmentRetry(entry, labelKey);
  }
}

function scheduleAttachmentRetry(entry, labelKey = "email.downloadRetrying") {
  if (entry.gaveUp || entry.permanent || isAttachmentLoaded(entry)) return;
  clearTimeout(entry.retryTimer);
  const delay = Math.min(
    ATTACHMENT_RETRY_BASE_MS * Math.pow(2, Math.max(0, entry.attempts - 1)),
    30000
  );
  entry.retryTimer = setTimeout(() => {
    entry.retryTimer = null;
    entry.requested = true;
    if (emailSocket && emailSocket.isReady()) {
      showQueuedAttachmentProgress(entry);
      pumpAttachmentQueue();
    } else if (entry.progress) {
      // Still offline: keep saying what is happening; the reconnect re-queues
      // everything (retryPendingAttachments).
      pauseAttachmentProgress(entry, labelKey);
    }
  }, delay);
}

// Permanent fallback: show the filename instead of a broken preview.
// `reason` is "tooLarge" (the server has the bytes but will not send them) or
// "failed" (retries exhausted); both are final for this card.
function giveUpOnAttachment(entry, reason = "") {
  if (entry.gaveUp) return;
  entry.gaveUp = true;
  entry.inFlight = false;
  entry.requested = false;
  entry.giveUpReason = reason || "";
  if (reason === "tooLarge") entry.permanent = true;
  clearAttachmentTimers(entry);
  hideAttachmentProgress(entry);
  const name = entry.att.filename || t("email.attachment");
  const label = reason === "tooLarge" ? `${name} — ${t("email.downloadTooLarge")}` : name;
  if (entry.tile) {
    entry.tile.classList.remove("attachment-loading");
    entry.tile.classList.add("attachment-unavailable");
    entry.tile.disabled = true;
    if (reason === "tooLarge") entry.tile.title = label;
  } else if (entry.img && entry.preview) {
    // Keep the preview shell (and its overlay) in place; hide the empty image
    // and show the filename instead, so a later successful retry can simply
    // swap the picture back in.
    entry.img.classList.add("attachment-hidden");
    if (!entry.fallback) {
      entry.fallback = el("span", label, {
        class: "muted attachment-fallback",
      });
      entry.preview.appendChild(entry.fallback);
    } else {
      entry.fallback.textContent = label;
    }
  } else if (entry.img && entry.img.parentNode) {
    entry.img.replaceWith(el("span", label, { class: "muted" }));
  }
}

// A small line under the attachment (e.g. "Compressed copy" or the reason the
// file cannot be opened here). Idempotent: the same node is reused.
function addAttachmentNote(entry, text) {
  if (!entry || !entry.wrap || !text) return;
  if (!entry.note) {
    entry.note = el("div", text, { class: "muted small attachment-note" });
    entry.wrap.appendChild(entry.note);
  } else {
    entry.note.textContent = text;
  }
}

// The server has the bytes but refuses to send them (larger than its hard
// limit): retrying can never succeed. A PDF's first page still arrives as a
// picture, so the worker can read the document even though the file itself
// cannot be opened or printed from the app.
function markAttachmentTooLarge(entry, preview) {
  if (!entry || entry.permanent) return;
  if (!entry.tile) {
    // A picture: the same filename placeholder as any other failure, kept
    // permanent.
    giveUpOnAttachment(entry, "tooLarge");
    return;
  }
  entry.tooLarge = true;
  entry.permanent = true;
  entry.inFlight = false;
  entry.requested = false;
  clearAttachmentTimers(entry);
  hideAttachmentProgress(entry);
  entry.tile.classList.remove("attachment-loading");
  if (preview && preview.base64) {
    showAttachmentImage(entry, preview.mimeType, preview.base64);
  } else {
    entry.tile.classList.add("attachment-unavailable");
    entry.tile.disabled = true;
  }
  if (entry.printBtn) {
    entry.printBtn.disabled = true;
    entry.printBtn.title = t("email.downloadTooLarge");
  }
  addAttachmentNote(entry, t("email.downloadTooLarge"));
  // A right-click that was waiting for the bytes gets its menu now (on the
  // preview picture, or a message when there is none).
  if (entry.menuWhenLoaded) {
    entry.menuWhenLoaded = false;
    openEmailAttachmentMenu(entry);
  }
}

// A tile entry whose reply is a picture (a PDF rendered by the server, or any
// other file delivered as an image) becomes the same picture preview a photo
// gets - zoom/pan viewer, certificate pick, right-click menu. The delivered
// picture is `entry.base64` too, so Print and the menu act on exactly it.
function showAttachmentImage(entry, mimeType, base64) {
  if (!entry || !entry.wrap || !base64) return false;
  const src = `data:${mimeType || "image/jpeg"};base64,${base64}`;
  if (!entry.preview) {
    const previewBox = el("div", null, { class: "attachment-preview" });
    const img = el("img", null, {
      alt: entry.att.filename || t("email.attachment"),
    });
    previewBox.appendChild(img);
    entry.preview = previewBox;
    entry.img = img;
    // The menu acts on the delivered file (a PDF's menu acts on the rendered
    // picture, since that is the attachment the worker was given).
    wireAttachmentImage(
      img,
      entry.att.filename,
      { kind: "email", item: entry.att },
      () => emailAttachmentMenuFile(entry)
    );
    trackCtrlCursor(img);
    if (entry.tile && entry.tile.parentNode) {
      entry.tile.replaceWith(previewBox);
    } else if (entry.wrap.firstChild) {
      entry.wrap.insertBefore(previewBox, entry.wrap.firstChild);
    } else {
      entry.wrap.appendChild(previewBox);
    }
    entry.tile = null;
  }
  entry.img.classList.remove("attachment-hidden");
  entry.img.src = src;
  applyCertificateMarks();
  return true;
}

function sendAttachmentRequest(entry) {
  if (!emailSocket || !emailSocket.isReady() || !PendingEmail) {
    return false;
  }
  // A file may belong to an earlier reply rather than the newest email: ask
  // the server for it by the message that actually carries it.
  const messageId = entry.messageId || PendingEmail.messageId;
  if (!messageId) return false;
  if (
    entry.inFlight ||
    entry.gaveUp ||
    entry.permanent ||
    isAttachmentLoaded(entry)
  ) {
    return false;
  }
  if (entry.attempts >= ATTACHMENT_MAX_ATTEMPTS) {
    giveUpOnAttachment(entry, "failed");
    return false;
  }
  entry.requested = true;
  entry.inFlight = true;
  entry.attempts += 1;
  try {
    emailSocket.send({
      type: "get_attachment",
      messageId,
      id: entry.att.id,
    });
  } catch (err) {
    entry.inFlight = false;
    entry.requested = false;
    pauseAttachmentProgress(entry);
    reportError("Failed to request email attachment", err, "emailSendFailed");
    scheduleAttachmentRetry(entry);
    return false;
  }
  // The reply may be one huge message: the socket must not let its heartbeat
  // tear the connection down while it is on the wire (see setAttachmentBusy).
  setAttachmentBusy(entry, true);
  startAttachmentProgress(entry);
  // Start the transfer timeout only once the request is actually sent on the
  // wire (not while waiting behind earlier attachments in the queue).
  clearTimeout(entry.timer);
  entry.timer = setTimeout(() => {
    entry.timer = null;
    if (entry.inFlight && !isAttachmentLoaded(entry)) {
      entry.inFlight = false;
      entry.requested = false;
      setAttachmentBusy(entry, false);
      pauseAttachmentProgress(entry, "email.downloadRetrying");
      scheduleAttachmentRetry(entry, "email.downloadRetrying");
      pumpAttachmentQueue();
    }
  }, attachmentTimeoutMs(entry));
  return true;
}

// Send up to ATTACHMENT_CONCURRENCY attachment requests at a time, smallest
// files first, so small PDFs/thumbnails appear quickly and large photos do not
// cause later attachments to time out while waiting in line on a slow link.
function pumpAttachmentQueue() {
  if (!emailSocket || !emailSocket.isReady() || !PendingEmail || !PendingEmail.messageId) {
    return;
  }
  let inFlightCount = 0;
  const candidates = [];
  for (const entry of emailAttachmentEntries.values()) {
    if (entry.inFlight) {
      inFlightCount += 1;
    } else if (
      entry.requested &&
      !entry.gaveUp &&
      !entry.permanent &&
      !entry.retryTimer &&
      !isAttachmentLoaded(entry)
    ) {
      candidates.push(entry);
    }
  }
  if (inFlightCount >= ATTACHMENT_CONCURRENCY || candidates.length === 0) {
    return;
  }
  candidates.sort(
    (a, b) => ((a.att && a.att.size) || 0) - ((b.att && b.att.size) || 0)
  );
  for (const entry of candidates) {
    if (inFlightCount >= ATTACHMENT_CONCURRENCY) break;
    if (sendAttachmentRequest(entry)) {
      inFlightCount += 1;
    }
  }
}

// Ask the server for one attachment's bytes, guarding against a lost request so
// a picture is never left spinning forever on a bad connection.
function requestAttachment(entry) {
  if (!emailSocket || !PendingEmail || !PendingEmail.messageId) return;
  if (
    entry.inFlight ||
    entry.gaveUp ||
    entry.permanent ||
    isAttachmentLoaded(entry)
  ) {
    return;
  }
  if (entry.attempts >= ATTACHMENT_MAX_ATTEMPTS) {
    giveUpOnAttachment(entry, "failed");
    return;
  }
  entry.requested = true;
  showQueuedAttachmentProgress(entry);
  pumpAttachmentQueue();
}
// Shared click behaviour for an <img> preview: open the picture in the viewer,
// or externally (Ctrl/Cmd-click). `certificateItem` is the attachment behind the
// picture: a plain click also chooses it as the certificate, BEFORE the viewer
// opens, so the viewer's blue Print button always knows what to accept.
// `menuFile` optionally supplies the file the right-click menu acts on (a PDF
// preview's menu acts on the PDF, not on its rendered picture).
function wireAttachmentImage(
  img,
  filename,
  certificateItem = null,
  menuFile = null,
  onContextMenu = null
) {
  img.addEventListener("click", (e) => {
    if (!img.src) return;
    if (e.ctrlKey || e.metaKey) {
      openImageExternal(img.src);
    } else {
      if (certificatePicking && certificateItem) {
        selectCertificate(certificateItem.kind, certificateItem.item);
      }
      openImageViewer(img.src, filename || "", certificateItem);
    }
  });
  // A right-click offers the attachment window (and its print) without leaving
  // the form or closing this viewer. A picture that has not loaded yet lets the
  // row around it handle the click (a request row fetches the bytes itself).
  img.addEventListener("contextmenu", (e) => {
    if (typeof onContextMenu === "function") {
      onContextMenu(e);
      return;
    }
    if (!img.src) return;
    e.preventDefault();
    e.stopPropagation();
    const provider =
      typeof menuFile === "function" ? menuFile() : menuFile || null;
    const file = (provider && provider.base64 ? provider : null) || dataUrlAttachment(img.src);
    if (!file) return;
    void attachmentContextMenu({
      filename: filename || img.alt || "attachment",
      mimeType: file.mimeType,
      base64: file.base64,
    });
  });
}

// Short type label for a non-image attachment tile, e.g. "PDF" or "DOCX".
function attachmentTypeLabel(att) {
  const name = String(att.filename || "");
  const dot = name.lastIndexOf(".");
  if (dot > 0 && dot < name.length - 1) {
    return name.slice(dot + 1).slice(0, 5).toUpperCase();
  }
  const sub = String(att.mimeType || "").split("/")[1] || "";
  return (sub.split(/[.+-]/).pop() || "FILE").slice(0, 5).toUpperCase();
}

// Open a fetched (non-image) attachment with the OS default application. The
// delivered bytes are what opens - a PDF arrives as its rendered picture, so
// the file is handed over as the image it really is.
function openAttachmentExternal(entry) {
  if (!entry) return;
  if (!entry.base64) {
    if (entry.tooLarge) toast(t("email.downloadTooLarge"), "info");
    return;
  }
  const mimeType = attachmentDeliveredMime(entry);
  const filename = attachmentDeliveryName(
    entry.att.filename || "attachment",
    mimeType
  );
  if (
    window.bridge &&
    typeof window.bridge.OpenAttachmentExternal === "function"
  ) {
    window.bridge.OpenAttachmentExternal({
      filename,
      mimeType,
      base64: entry.base64,
    });
    return;
  }
  // Plain browser fallback (no Electron bridge): download/open via data URL.
  const a = document.createElement("a");
  a.href = `data:${mimeType};base64,${entry.base64}`;
  a.download = filename;
  a.click();
}

// The bytes an email attachment already holds, as the attachment window and
// the right-click menu expect them. Null while the bytes are still on their
// way (the menu then waits for them, see maybeOpenEmailAttachmentMenu).
function emailAttachmentMenuFile(entry) {
  if (!entry || !entry.att || !entry.base64) return null;
  const mimeType = attachmentDeliveredMime(entry);
  return {
    filename: attachmentDeliveryName(
      entry.att.filename || "attachment",
      mimeType
    ),
    mimeType,
    base64: entry.base64,
  };
}

// A right-click on an email attachment: show the menu now when its bytes are
// here, otherwise fetch them and show the menu as soon as they arrive.
function openEmailAttachmentMenu(entry) {
  if (!entry) return;
  const file = emailAttachmentMenuFile(entry);
  if (file) {
    void attachmentContextMenu(file);
    return;
  }
  // The file itself will never be fetched (larger than the server sends): the
  // menu still acts on the preview picture when one is on screen.
  if (entry.tooLarge || entry.permanent) {
    const preview =
      entry.img && entry.img.src ? dataUrlAttachment(entry.img.src) : null;
    if (preview) {
      void attachmentContextMenu({
        filename: entry.att.filename || entry.img.alt || "attachment",
        mimeType: preview.mimeType,
        base64: preview.base64,
      });
    } else {
      toast(t("email.downloadTooLarge"), "info");
    }
    return;
  }
  entry.menuWhenLoaded = true;
  requestAttachment(entry);
}

function maybeOpenEmailAttachmentMenu(entry) {
  if (!entry || !entry.menuWhenLoaded) return;
  const file = emailAttachmentMenuFile(entry);
  if (!file) return;
  entry.menuWhenLoaded = false;
  void attachmentContextMenu(file);
}

function emailSubject(email) {
  return email.subject || email.from || t("email.noSubject");
}

// The email's own window: its title and the latest description, readable while
// the Bulins view covers this page. One window is reused and remembers where
// the worker placed it (see ShowEmailInfoWindow in main.js).
function emailInfoPayload() {
  if (!PendingEmail) return null;
  let latest = null;
  try {
    const thread = emailThreadInfo(PendingEmail);
    latest = thread && thread.segments ? thread.segments[0] : null;
  } catch (err) {
    latest = null;
  }
  const body =
    (latest && latest.text) || PendingEmail.body || "";
  return {
    title: emailSubject(PendingEmail),
    from: PendingEmail.from || (latest && latest.from) || "",
    date: formatConversationDate(PendingEmail.date || (latest && latest.date) || ""),
    body,
    lang: getLang(),
    // The labels for the whole flow-info window (its rows section, the tick
    // and the two buttons); rows and the tick come with the visit once the
    // portal opens (see OpenFlowInfoWindow in src/main.js).
    labels: {
      from: t("email.from"),
      date: t("email.date"),
      empty: t("email.emptyBody"),
      ...bulinsLabels(),
    },
  };
}

function showEmailInfoWindow() {
  if (!OpenedFromEmail || !PendingEmail) return;
  if (!window.bridge || typeof window.bridge.ShowEmailInfoWindow !== "function") {
    return;
  }
  const payload = emailInfoPayload();
  if (!payload) return;
  window.bridge.ShowEmailInfoWindow(payload).catch((err) => {
    console.warn("Could not open the email info window:", err);
  });
}

function setupEmailInfoButton() {
  if (!EmailInfoButton) return;
  if (!OpenedFromEmail || !PendingEmail) {
    EmailInfoButton.hidden = true;
    return;
  }
  EmailInfoButton.hidden = false;
  // Assignment, not addEventListener: the side panel re-renders on a language
  // change and must not stack a second click handler.
  EmailInfoButton.onclick = () => showEmailInfoWindow();
}

function clearPendingEmail() {
  PendingEmail = null;
  PendingRequest = null;
  localStorage.removeItem("pendingEmail");
  // The request form is a one-shot handoff like the email one: once the policy is
  // saved (or the form is left), the dashboard must not open it again.
  localStorage.removeItem("pendingRequest");
}

// ---------------------------------------------------------------------------
// The form draft: what the worker typed survives a Back / reopen
// ---------------------------------------------------------------------------
// Going back to the dashboard destroys this page, so a half-filled form used to
// start empty when the worker returned to it. Every input (and the reply box)
// is kept under a key that names the policy it belongs to - a walk-in, one
// email, one broker request - and put back when the same form opens again. The
// attached files are kept separately in IndexedDB, where a few MB of PDF do
// not fill the small localStorage quota. A saved policy or the Clear button
// removes the draft.
const FORM_DRAFT_PREFIX = "addInsuranceDraft:";
const FORM_DRAFT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const FormDraftKey = (() => {
  if (AUTO_SAVE) return null;
  if (PendingRequest && PendingRequest.id != null) {
    return `${FORM_DRAFT_PREFIX}request:${PendingRequest.id}`;
  }
  if (PendingEmail && PendingEmail.messageId) {
    return `${FORM_DRAFT_PREFIX}email:${PendingEmail.messageId}`;
  }
  return `${FORM_DRAFT_PREFIX}walkin`;
})();

// Only after the draft has been restored may an edit overwrite it: a save that
// ran while the page was still being set up would otherwise replace the stored
// draft with the empty starting form.
let draftReady = false;
let draftSaveTimer = null;
let draftFilesSignature = null;
// Set when the policy exists: the page is leaving and must never write its
// draft back (the saved policy is not something to refill).
let draftSuppressed = false;

/** { fields: { inputId: value }, reply } for the form as it is now. */
function collectFormDraft() {
  const fields = {};
  for (const input of FormInputArray) {
    if (!input || !input.id || !input.isConnected) continue;
    fields[input.id] =
      input.type === "checkbox" ? input.checked === true : String(input.value || "");
  }
  return {
    version: 1,
    savedAt: Date.now(),
    fields,
    reply: ReplyInput ? String(ReplyInput.value || "") : "",
  };
}

/** Write the small part of the draft (fields + reply) to localStorage. */
function persistFormDraft() {
  if (!draftReady || !FormDraftKey || draftSuppressed) return;
  try {
    localStorage.setItem(FormDraftKey, JSON.stringify(collectFormDraft()));
  } catch (err) {
    console.warn("Could not save the form draft:", err);
  }
}

/** Debounce keystrokes into one write; also used after a portal/PDF fill. */
function scheduleDraftSave() {
  if (!draftReady || !FormDraftKey || draftSuppressed) return;
  clearTimeout(draftSaveTimer);
  draftSaveTimer = setTimeout(() => {
    draftSaveTimer = null;
    persistFormDraft();
  }, 300);
}

/** A fingerprint of the attached files, so unchanged files are not rewritten. */
function draftFilesKey(files) {
  return (files || [])
    .map((file) => `${file.filename}:${file.size}:${(file.base64 || "").length}`)
    .join("|");
}

/** Store the attached files (IndexedDB) only when the set really changed. */
function scheduleDraftFilesSave() {
  if (!draftReady || !FormDraftKey || draftSuppressed) return;
  const signature = draftFilesKey(droppedFiles);
  if (signature === draftFilesSignature) return;
  draftFilesSignature = signature;
  saveFormDraftFiles(FormDraftKey, droppedFiles).catch((err) => {
    console.warn("Could not save the draft files:", err);
  });
}

/** Remove drafts that no policy has come back for in a week. */
function pruneFormDrafts() {
  try {
    const now = Date.now();
    const stale = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (!key || !key.startsWith(FORM_DRAFT_PREFIX) || key === FormDraftKey) {
        continue;
      }
      let draft = null;
      try {
        draft = JSON.parse(localStorage.getItem(key) || "null");
      } catch (err) {
        draft = null;
      }
      if (!draft || !draft.savedAt || now - draft.savedAt > FORM_DRAFT_MAX_AGE_MS) {
        stale.push(key);
      }
    }
    for (const key of stale) {
      localStorage.removeItem(key);
      // The attached files of a pruned draft go with it.
      clearFormDraftFiles(key);
    }
  } catch (err) {
    // Storage blocked: nothing to prune.
  }
}

/** Forget the draft of this form (a saved policy, or Clear). */
function clearFormDraft(suppress = false) {
  if (!FormDraftKey) return;
  if (suppress) draftSuppressed = true;
  clearTimeout(draftSaveTimer);
  draftSaveTimer = null;
  try {
    localStorage.removeItem(FormDraftKey);
  } catch (err) {
    console.warn("Could not remove the form draft:", err);
  }
  draftFilesSignature = "";
  clearFormDraftFiles(FormDraftKey);
}

// The files of a draft live in IndexedDB: a couple of policy PDFs are a few MB,
// more than localStorage should hold. A failure here never breaks the form -
// the typed values are still saved in localStorage.
const FORM_DRAFT_DB = "insurance-form-drafts";
const FORM_DRAFT_STORE = "files";
const FORM_DRAFT_FILES_MAX_BYTES = 25 * 1024 * 1024;

function formDraftDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB is not available."));
      return;
    }
    const request = indexedDB.open(FORM_DRAFT_DB, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(FORM_DRAFT_STORE)) {
        db.createObjectStore(FORM_DRAFT_STORE, { keyPath: "key" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error || new Error("Could not open the draft storage."));
  });
}

async function formDraftDbRequest(mode, run) {
  const db = await formDraftDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(FORM_DRAFT_STORE, mode);
    const request = run(tx.objectStore(FORM_DRAFT_STORE));
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error || new Error("The draft storage failed."));
  });
}

async function saveFormDraftFiles(key, files) {
  const stored = (files || [])
    .filter((file) => file && typeof file.base64 === "string" && file.base64)
    .map((file) => ({
      filename: file.filename || "attachment",
      mimeType: file.mimeType || "application/octet-stream",
      size: Number(file.size) || 0,
      base64: file.base64,
    }));
  if (!stored.length) {
    await formDraftDbRequest("readwrite", (store) => store.delete(key));
    return;
  }
  const bytes = stored.reduce(
    (total, file) => total + Math.round((file.base64.length * 3) / 4),
    0
  );
  if (bytes > FORM_DRAFT_FILES_MAX_BYTES) {
    console.warn(
      `The draft files are ${Math.round(bytes / 1024 / 1024)} MB; too big to keep.`
    );
    return;
  }
  await formDraftDbRequest("readwrite", (store) =>
    store.put({ key, savedAt: Date.now(), files: stored })
  );
}

async function loadFormDraftFiles(key) {
  const record = await formDraftDbRequest("readonly", (store) => store.get(key));
  return record && Array.isArray(record.files) ? record.files : [];
}

function clearFormDraftFiles(key) {
  formDraftDbRequest("readwrite", (store) => store.delete(key)).catch(() => {});
}

/** Put the stored field values back. Returns true when anything was restored. */
function restoreFormDraftFields() {
  if (!FormDraftKey) return false;
  let draft = null;
  try {
    draft = JSON.parse(localStorage.getItem(FormDraftKey) || "null");
  } catch (err) {
    draft = null;
  }
  if (!draft || draft.version !== 1 || !draft.fields) return false;

  let restored = false;
  for (const [id, value] of Object.entries(draft.fields)) {
    const input = document.getElementById(id);
    if (!input || !input.isConnected) continue;
    // The currency is the employee's to choose on a walk-in only: a broker
    // policy keeps the currency from its request / the portal.
    if (id === "CurrencyInput" && !isWalkInForm()) continue;
    // A draft keeps what THIS form held. A number that does not fit its field
    // (a draft made before the numbers were read correctly, or another
    // walk-in's) must not come back and block the PDFs' values.
    if (BULINS_NUMBER_INPUTS.has(id) && !numberValueFitsInput(id, value)) {
      logNumbers(`draft ${id} "${value}" does not fit the field; not restored`);
      continue;
    }
    if (input.tagName === "SELECT") {
      const option = Array.from(input.options || []).find(
        (item) => String(item.value) === String(value)
      );
      if (!option) continue;
      input.value = option.value;
    } else if (input.type === "checkbox") {
      input.checked = value === true;
    } else {
      input.value = value == null ? "" : String(value);
    }
    // A restored number is still not the worker's own typing: the PDFs are the
    // authority for the policy / blank / car numbers, so a value read a moment
    // later may correct it (autoFillNumber only overwrites what it wrote).
    if (BULINS_NUMBER_INPUTS.has(id)) {
      autoFilledNumbers.set(id, stripWhitespace(input.value));
    }
    restored = true;
  }
  if (ReplyInput && typeof draft.reply === "string") {
    ReplyInput.value = draft.reply;
    restored = true;
  }
  return restored;
}

/** Put the stored attached files back, next to what the page already holds. */
async function restoreFormDraftFiles() {
  if (!FormDraftKey) return;
  let files = [];
  try {
    files = await loadFormDraftFiles(FormDraftKey);
  } catch (err) {
    console.warn("Could not read the draft files:", err);
    return;
  }
  if (!Array.isArray(files) || !files.length) return;

  const seen = new Set(droppedFiles.map((file) => `${file.filename}:${file.size}`));
  let added = 0;
  for (const file of files) {
    if (!file || typeof file.base64 !== "string" || !file.base64) continue;
    const identity = `${file.filename}:${Number(file.size) || 0}`;
    if (seen.has(identity)) continue;
    seen.add(identity);
    droppedFiles.push({
      filename: file.filename || "attachment",
      mimeType: file.mimeType || "application/octet-stream",
      size: Number(file.size) || 0,
      base64: file.base64,
    });
    added += 1;
  }
  if (!added) return;
  // The files just came from the draft: do not write them straight back.
  draftFilesSignature = draftFilesKey(droppedFiles);
  renderDroppedFiles();
}

/** Restore both halves of the draft. Called once the page has been set up. */
function restoreFormDraft() {
  if (!FormDraftKey) {
    draftReady = true;
    return;
  }
  const restored = restoreFormDraftFields();
  draftReady = true;
  if (restored) {
    syncReplyButton();
    syncCurrencyOptions();
    syncCardFeeState();
    autofillPrice();
  }
  void restoreFormDraftFiles();
}

// ---------------------------------------------------------------------------
// Number-field autofill & paste trimming
// ---------------------------------------------------------------------------
// The number fields are filled from the policy PDFs only: the values the main
// process reads out of each PDF's file name and contents (see pdfFields.js and
// applyPdfFields below). Nothing is read out of the broker's email any more -
// its subject and body are free-form prose, so the numbers taken from them were
// easy to get wrong, and the PDFs carry the same numbers in full.

// Values the form wrote into a number field by itself - from a PDF's file name
// or a PDF's contents - per input id. A later, better source (the policy PDFs,
// which arrive after the page has loaded) may replace an automatic value, while
// anything the worker has typed is never overwritten.
const autoFilledNumbers = new Map();

// Set once the policy number came out of the issued policy PDFs. That number is
// what Bulins registered the policy under, so a value scraped off a portal page
// is never allowed to replace it (the portal's own "Номер на полица" box on the
// reports/list page is a search filter - see isPortalReportUrl in
// src/bulinsScrape.js).
let policyNumberFromPdf = false;

// Write one number into a field unless the field already holds something the
// worker typed. The whole value is written: only whitespace is removed, never
// part of the number ("54 ZS 584" lands as "54ZS584"). Returns true when the
// value is now in the field.
function autoFillNumber(id, value) {
  const text = stripWhitespace(value);
  if (!text) return false;
  const input = document.getElementById(id);
  if (!input) return false;
  const current = stripWhitespace(input.value);
  if (current && current !== autoFilledNumbers.get(id)) return false;
  if (input.value !== text) input.value = text;
  autoFilledNumbers.set(id, text);
  return true;
}

// One persisted line per number hand-off (userData/logs/network.log), so a
// report of "the numbers were wrong" can be answered from the field itself.
function logNumbers(message) {
  try {
    if (typeof logEvent === "function") logEvent("numbers", String(message || ""));
  } catch (err) {
    // Logging must never break the form.
  }
}

// Write a number only when it fits its field; a value that fits neither number
// is left out (the worker types it) instead of sitting in the wrong box.
function autoFillNumberIfFits(id, value) {
  if (!value) return false;
  if (!numberValueFitsInput(id, value)) {
    logNumbers(`${id} "${stripWhitespace(value)}" does not fit the field`);
    return false;
  }
  return autoFillNumber(id, value);
}

// ---------------------------------------------------------------------------
// The blancs loaded in the kiosk's printer (Settings tab)
// ---------------------------------------------------------------------------
// The kiosk's printer is loaded with pre-numbered blank policy forms (blancs),
// lowest number on top. The admin types the starting and the ending number in
// the Settings tab; common.js mirrors the stack (and the next number to use) in
// localStorage, so the next blanc goes into the blanc-number box the moment this
// form loads - the kiosk's policy is saved without a worker to type it. Only the
// kiosk's own visit takes it (`KioskVisit`): a worker's walk-in, an email policy
// and a broker request carry their own blanc and never touch the stack. Only an
// empty box is filled (the portal's or a PDF's number always stays), and the
// value counts as the form's own so a number the portal or a PDF brings later
// still replaces it (autoFillNumber).
function prefillBlancFromStack() {
  if (!KioskVisit) return false;
  const input = document.getElementById("BlancNumberInput");
  if (!input) return false;
  if (String(input.value || "").trim()) return false;
  if (typeof nextBlancNumber !== "function") return false;
  const next = nextBlancNumber();
  if (!next) return false;
  if (!autoFillNumber("BlancNumberInput", String(next))) return false;
  logNumbers(`the blanc number ${next} came from the printer's stack`);
  if (!blankNumberLooksRight(String(next))) {
    // The stack is typed in the Settings tab as plain numbers; a number that is
    // not a six-digit blanc will be refused on save, so it is written down.
    logNumbers(`the printer's blanc ${next} does not look like a blanc number`);
  }
  scheduleDraftSave();
  return true;
}

// One blanc is used up: the kiosk's policy is finished (the save reached the
// server, or the outbox holds it and will deliver it), so the printer's stack
// moves one number forward - the next sheet on top. A rejected save never gets
// here, so a policy that was not saved keeps its blanc. The main process owns
// the stack and the mirror the next form reads; a failure is logged and never
// stops the save.
async function markPrinterBlancUsed() {
  if (!KioskVisit) return;
  if (!window.bridge || typeof window.bridge.BlancStackAdvance !== "function") {
    return;
  }
  try {
    const state = await window.bridge.BlancStackAdvance();
    if (state && typeof state === "object") setBlancStack(state);
  } catch (err) {
    console.warn("[BlancStack] Could not move the blanc stack on:", err);
  }
}

// Trim all whitespace the moment a value is pasted into the car / policy /
// blank-number fields. The clipboard text is inserted by the browser's default
// action AFTER the paste event handlers run, so trim on the next tick. Typing
// is left alone; the save handler still trims leading/trailing space as a
// backstop.
function trimOnPaste(input) {
  if (!input) return;
  input.addEventListener("paste", () => {
    setTimeout(() => {
      input.value = stripWhitespace(input.value);
    }, 0);
  });
}

// Walk-in insurances are created directly from the "+ Нова застраховка" button
// and have no associated broker email. There is no return email to send and no
// files to attach, so the file drop area is hidden for them. The native file
// input always stays hidden: it is only opened programmatically by clicking
// the drop area, so the drop area is the single file selector on the page.
function configureWalkInMode() {
  // A broker request needs its documents just like an email policy, so it is
  // NOT a walk-in even though it has no pending email.
  const isWalkIn = !PendingEmail && !PendingRequest;
  if (DropArea) DropArea.classList.toggle("hidden", isWalkIn);
  if (FileInput) FileInput.hidden = true;
  removeEmailPaymentOptions();
}

// Email policies are paid ONLY from the broker's balance - never in cash and
// never by card. The "In cash" and card-fee checkboxes do not apply to them,
// and neither does the non-Turk tax (a walk-in-only charge the server rejects
// for email policies), so all three are removed from the form entirely (not
// just hidden/disabled) and a note in their place says how the policy is
// paid. Walk-ins keep all options.
// Safe to call repeatedly: once removed, the checkboxes are no longer found.
function removeEmailPaymentOptions() {
  if (!OpenedFromEmail && !OpenedFromRequest) return;

  const cashInput = document.getElementById("CashInput");
  const cashField = cashInput ? cashInput.closest(".field") : null;
  if (cashField && !document.getElementById("BrokerPaymentNote")) {
    const note = document.createElement("div");
    note.id = "BrokerPaymentNote";
    note.className = "field muted";
    note.setAttribute("data-i18n", "add.paidFromBroker");
    note.textContent = t("add.paidFromBroker");
    cashField.parentNode.insertBefore(note, cashField);
  }

  for (const id of ["CashInput", "CardFeeInput", "NonTurkInput"]) {
    const input = document.getElementById(id);
    if (!input) continue;
    // Untick first: the fee helpers keep a reference to these inputs, and an
    // unticked detached checkbox never adds a fee to the price.
    input.checked = false;
    const fieldEl = input.closest(".field");
    if (fieldEl) fieldEl.remove();
    else input.remove();
  }
}

// One email of a (possibly single-email) thread: label, sender/date, body.
// The first segment is the email that was actually received; the following
// ones are the earlier emails it quotes.
function renderEmailSegment(segment, index, thread) {
  const isLatest = index === 0;
  const box = el("section", null, {
    class: `email-message ${isLatest ? "email-message-latest" : "email-message-quoted"}`,
  });

  if (thread.count > 1) {
    const label = isLatest
      ? t("email.latestMessage")
      : t("email.earlierMessage").replace("{n}", index);
    box.appendChild(el("div", label, { class: "email-message-label" }));
  }

  // The received email shows the real message headers; earlier ones show
  // what could be read from their quote header.
  const from = isLatest ? PendingEmail.from : segment.from;
  const date = isLatest ? PendingEmail.date : segment.date;
  const meta = el("div", null, { class: "email-meta" });
  if (isLatest || from) {
    meta.appendChild(el("div", `${t("email.from")} ${from || "?"}`));
  }
  if (isLatest || date) {
    // A date is always shown as dd-mm-yyyy HH:mm, like every other date.
    const when = formatConversationDate(date);
    meta.appendChild(el("div", `${t("email.date")} ${when || "?"}`));
  }
  if (!isLatest && !from && !date && segment.attribution) {
    meta.appendChild(el("div", segment.attribution));
  }
  if (meta.childNodes.length) box.appendChild(meta);

  box.appendChild(
    el("pre", segment.text || t("email.emptyBody"), { class: "email-body" })
  );
  return box;
}

// ---------------------------------------------------------------------------
// Conversation history (above the reply form)
// ---------------------------------------------------------------------------
// The history combines three sources, de-duplicated by content:
//   - the emails quoted inside the newest email (works fully offline),
//   - the server's Gmail thread endpoint (exact client + employee messages),
//   - the replies sent from this form, stored locally when they are sent.
// It only starts once the conversation has a reply (an employee answer or the
// broker writing back on their original email); the original email alone is
// the request itself, already shown next to the history.
let conversationRequested = false;

function conversationKey() {
  if (!PendingEmail) return "";
  return PendingEmail.conversationKey || emailConversationKey(PendingEmail);
}

// "12-11-2026 14:05" from a Gmail date header or an epoch-ms value. A value
// that is not a date (a header the client cannot parse) is shown as it came.
function formatConversationDate(value) {
  if (value === undefined || value === null || value === "") return "";
  const parsed = typeof value === "number" ? value : Date.parse(value);
  if (!Number.isFinite(parsed)) return String(value);
  const d = new Date(parsed);
  const p = (n) => String(n).padStart(2, "0");
  return `${p(d.getDate())}-${p(d.getMonth() + 1)}-${d.getFullYear()} ${p(
    d.getHours()
  )}:${p(d.getMinutes())}`;
}

// One display text per message: the server sends the full Gmail body, which
// quotes the earlier emails; keep only the new part so it matches the locally
// split segments and the same message is not shown twice.
function conversationMessageText(message) {
  const text = String((message && message.text) || "");
  if (
    message &&
    message.source === "gmail" &&
    typeof splitEmailThread === "function"
  ) {
    const segments = splitEmailThread(text);
    if (segments.length && segments[0].text) return segments[0].text;
  }
  return text;
}

function conversationMessages() {
  const key = conversationKey();
  const stored = key ? emailConversationFor(localStorage, key) : [];
  const quoted = emailConversationMessagesFromThread(PendingEmail);

  // Later sources win ties: the Gmail thread has the real sender/date, then
  // the quoted emails, then a reply typed on this PC.
  const rank = { employee: 0, thread: 1, gmail: 2 };
  const byContent = new Map();
  const add = (message) => {
    const text = conversationMessageText(message).trim();
    if (!text) return;
    const direction = message.direction === "employee" ? "employee" : "client";
    const signature = `${direction}|${text.replace(/\s+/g, " ").toLowerCase()}`;
    const candidate = { ...message, direction, text };
    const current = byContent.get(signature);
    if (
      !current ||
      (rank[candidate.source] || 0) >= (rank[current.source] || 0)
    ) {
      byContent.set(signature, candidate);
    }
  };
  for (const message of quoted) add(message);
  for (const message of stored) add(message);

  const messages = Array.from(byContent.values()).sort(
    (a, b) => Number(a.at || 0) - Number(b.at || 0)
  );

  // The history begins with the first reply. Until then the form is showing
  // only the original request, which is already displayed next to it.
  return emailConversationHasReplies(messages) ? messages : [];
}

function renderConversationHistory() {
  if (!ConversationSection || !ConversationHistory) return;
  // Both sources keep their conversation in this section: an email's comes from
  // Gmail plus what this PC remembers, a request's from the thread the server
  // sends with it (see requestMessages.js). A form opened for a request has no
  // PendingEmail at all, which used to leave the section empty and hidden.
  const requestMode = Boolean(OpenedFromRequest && PendingRequest);
  if (!requestMode && !PendingEmail) return;
  ConversationSection.classList.remove("hidden");
  ConversationHistory.replaceChildren();

  // A request's entries carry the author, not an email address: `from` is what
  // the shared loop below reads, so both sources arrive in the same shape.
  const messages = requestMode
    ? requestConversationEntries(PendingRequest).map((entry) => ({
        direction: entry.direction,
        from: entry.author,
        at: entry.at,
        text: entry.text,
      }))
    : conversationMessages();
  if (messages.length === 0) {
    if (ConversationStatus) {
      ConversationStatus.textContent = t("add.conversationEmpty");
    }
    return;
  }
  if (ConversationStatus) ConversationStatus.textContent = "";

  for (const message of messages) {
    const employee = message.direction === "employee";
    const item = el("li", null, {
      class: `conversation-message ${
        employee
          ? "conversation-message-employee"
          : "conversation-message-client"
      }`,
    });

    const meta = el("div", null, { class: "conversation-meta" });
    // "Client" is right for an email; on a request those words come from the
    // BROKER, so the label says so (both are already translated).
    const whoKey = requestMode
      ? employee
        ? "requests.office"
        : "requests.broker"
      : employee
        ? "add.messageFromEmployee"
        : "add.messageFromBroker";
    meta.appendChild(el("span", t(whoKey), { class: "conversation-who" }));
    if (message.from) meta.appendChild(el("span", message.from));
    const when = formatConversationDate(message.date || message.at);
    if (when) meta.appendChild(el("span", when));
    item.appendChild(meta);
    item.appendChild(
      el("pre", message.text || t("email.emptyBody"), {
        class: "conversation-text",
      })
    );
    ConversationHistory.appendChild(item);
  }

  // Oldest first; start at the newest message, like a chat log.
  ConversationHistory.scrollTop = ConversationHistory.scrollHeight;
}

// Ask the server for the real Gmail thread. Older servers do not have the
// endpoint: the quoted emails and the locally stored replies are still shown,
// so the history never blocks the worker.
async function loadConversationHistory() {
  if (!PendingEmail || !PendingEmail.messageId) return;
  if (ConversationStatus) {
    ConversationStatus.textContent = t("add.conversationLoading");
  }
  try {
    const data = await api(
      `/worker/emails/${encodeURIComponent(PendingEmail.messageId)}/thread`
    );
    const messages =
      data && Array.isArray(data.messages) ? data.messages : [];
    // The conversation knows the files of every message, including a
    // secondary reply that is not a card of its own. Pin them to the
    // attachment gallery before the history is drawn.
    const addedAttachments = mergePendingThreadEmails(messages);
    const key = conversationKey();
    const stored = key ? emailConversationFor(localStorage, key) : [];
    // The stored history starts with the first reply (an employee answer or
    // the broker writing back). A thread that only holds the original email
    // must not create one, so opening the card leaves nothing behind.
    if (
      !emailConversationHasReplies(messages) &&
      !emailConversationHasReplies(stored)
    ) {
      renderConversationHistory();
      if (addedAttachments.length) {
        renderEmailAttachmentsSection();
        requestEmailAttachments();
      }
      return;
    }
    for (const message of messages) {
      const dateMs = Date.parse(message.date);
      const at =
        Number(message.at) || (Number.isFinite(dateMs) ? dateMs : Date.now());
      emailConversationRecord(localStorage, key, {
        id: `gmail:${message.id || at}`,
        direction: message.direction === "employee" ? "employee" : "client",
        from: message.from || "",
        text: message.text || "",
        at,
        source: "gmail",
      });
    }
    renderConversationHistory();
    if (addedAttachments.length) {
      renderEmailAttachmentsSection();
      requestEmailAttachments();
    }
  } catch (err) {
    console.warn("Failed to load the email conversation:", err);
    renderConversationHistory();
    if (ConversationStatus && ConversationHistory.childElementCount === 0) {
      ConversationStatus.textContent = t("add.conversationUnavailable");
    }
  }
}

// All attachments of the conversation, grouped by the email that carried them
// (newest first). A file sent with a reply is just as usable as one from the
// newest email: every attachment carries its messageId, so the bytes are
// fetched from the right Gmail message.
function emailAttachmentGroups() {
  if (!PendingEmail) return [];
  if (typeof emailConversationAttachmentGroups === "function") {
    return emailConversationAttachmentGroups(
      PendingEmail,
      PendingEmail.threadEmails
    );
  }
  // Fallback for an older emailConversation.js: newest email only.
  const attachments = PendingEmail.attachments || [];
  return attachments.length
    ? [
        {
          messageId: PendingEmail.messageId || "",
          from: PendingEmail.from || "",
          date: PendingEmail.date || "",
          index: 0,
          isLatest: true,
          attachments,
        },
      ]
    : [];
}

// Fold the messages of the Gmail conversation into PendingEmail.threadEmails:
// their attachment metadata (the same ids the card lists), and any message the
// dashboard card did not carry - a secondary reply whose card was already
// finished, is held by another worker, or arrived while this form was open.
// Returns the attachments that were not listed before.
function mergePendingThreadEmails(messages) {
  if (!PendingEmail) return [];
  const before = Array.isArray(PendingEmail.threadEmails)
    ? PendingEmail.threadEmails
    : [];
  const known = new Set();
  for (const email of before) {
    for (const att of (email && email.attachments) || []) {
      if (att && att.id) known.add(String(att.id));
    }
  }
  for (const att of Array.isArray(PendingEmail.attachments)
    ? PendingEmail.attachments
    : []) {
    if (att && att.id) known.add(String(att.id));
  }
  const merged =
    typeof emailConversationMergeThreadEmails === "function"
      ? emailConversationMergeThreadEmails(before, messages)
      : before;
  PendingEmail.threadEmails = merged;
  const added = [];
  for (const email of merged) {
    for (const att of (email && email.attachments) || []) {
      if (!att || !att.id || known.has(String(att.id))) continue;
      known.add(String(att.id));
      added.push(att);
    }
  }
  return added;
}

// One attachment of an email: the image preview or the file tile, its name and
// size, and a Print button (enabled once the bytes have been fetched).
function renderEmailAttachment(att, messageId) {
  const wrap = el("div", null, { class: "email-attachment" });
  const isImage = isImageAttachment(att);
  let entry = null;

  if (isImage && att.id != null) {
    // The card only carries attachment metadata; the image bytes are
    // fetched lazily via get_attachment and filled in on its reply.
    const img = el("img");
    img.alt = att.filename || t("email.attachment");
    img.classList.add("attachment-loading");

    // The preview shell holds the picture plus the download overlay
    // (spinner, percentage and progress bar). The overlay covers the empty
    // thumbnail while the bytes are in flight and fades out once they
    // arrive.
    const preview = el("div", null, { class: "attachment-preview" });
    const progress = el("div", null, {
      class: "attachment-progress",
      "aria-hidden": "true",
    });
    const spinner = el("span", null, { class: "attachment-spinner" });
    const progressLabel = el("span", t("email.downloadingUnknown"), {
      class: "attachment-progress-label",
    });
    const progressTrack = el("div", null, {
      class: "attachment-progress-track",
    });
    const progressFill = el("div", null, {
      class: "attachment-progress-fill",
    });
    progressTrack.appendChild(progressFill);
    progress.appendChild(spinner);
    progress.appendChild(progressLabel);
    progress.appendChild(progressTrack);
    preview.appendChild(img);
    preview.appendChild(progress);

    entry = {
      img,
      att,
      messageId,
      wrap,
      preview,
      progress: {
        el: progress,
        label: progressLabel,
        fill: progressFill,
      },
      fallback: null,
      requested: false,
      attempts: 0,
      gaveUp: false,
      timer: null,
      retryTimer: null,
      progressTimer: null,
      progressHideTimer: null,
      progressStartedAt: 0,
      base64: null,
      printBtn: null,
      deliveredMime: null,
      longReply: false,
      permanent: false,
      tooLarge: false,
      note: null,
    };
    emailAttachmentEntries.set(att.id, entry);
    wireAttachmentImage(img, att.filename, { kind: "email", item: att });
    if (certificatePicking) {
      wrap.dataset.certificateKey = certificateKey("email", att.id);
      wrap.classList.add("certificate-candidate");
    }
    wrap.appendChild(preview);
    // The card around a picture offers the menu too (its name, the space next
    // to it), and covers a picture whose bytes have not arrived yet. Once the
    // picture has a source, its own handler stops the event before it reaches
    // this one, so the menu is never opened twice.
    wrap.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      openEmailAttachmentMenu(entry);
    });
  } else if (att.id != null) {
    // PDFs and any other file type: a tile that opens the file with the
    // system's default application once its bytes have been fetched.
    const tile = el("button", attachmentTypeLabel(att), {
      class: "attachment-file attachment-loading",
      type: "button",
      title: att.filename || t("email.attachment"),
    });
    entry = {
      tile,
      att,
      messageId,
      wrap,
      // Filled in when the reply delivers a picture (a PDF rendered by the
      // server): the tile then gives way to the preview.
      preview: null,
      img: null,
      requested: false,
      attempts: 0,
      gaveUp: false,
      timer: null,
      retryTimer: null,
      base64: null,
      printBtn: null,
      deliveredMime: null,
      longReply: false,
      permanent: false,
      tooLarge: false,
      note: null,
    };
    emailAttachmentEntries.set(att.id, entry);
    tile.addEventListener("click", () => openAttachmentExternal(entry));
    tile.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      openEmailAttachmentMenu(entry);
    });
    if (certificatePicking) {
      wrap.dataset.certificateKey = certificateKey("email", att.id);
      wrap.classList.add("certificate-candidate");
      // A non-picture can be the registration certificate too (a PDF scan):
      // clicking its tile chooses it for the panel's blue button.
      tile.addEventListener("click", () => selectCertificate("email", att));
    }
    wrap.appendChild(tile);
  } else {
    wrap.appendChild(
      el("span", att.filename || t("email.attachment"), { class: "muted" })
    );
  }

  if (att.filename)
    wrap.appendChild(el("div", att.filename, { class: "muted small" }));
  if (att.size)
    wrap.appendChild(
      el("div", fileSizeLabel(att.size), { class: "muted small" })
    );

  // Print the attachment, whether it is a picture or a PDF/document. It stays
  // disabled until the bytes have actually arrived. Only files with an id can
  // be fetched from the server, so a nameless placeholder gets no button.
  // A picture in certificate mode gets NO button here: the blue Print that
  // already exists in its viewer is the one that prints/marks/opens Bulins.
  if (entry && (!certificatePicking || !isImageAttachment(att))) {
    const printBtn = el("button", t("add.printFile"), {
      class: "secondary small attachment-print",
      type: "button",
      title: t("add.printFile"),
    });
    printBtn.disabled = true;
    printBtn.addEventListener("click", () => {
      if (!entry.base64) return;
      const mimeType = attachmentDeliveredMime(entry);
      printAttachment({
        filename: attachmentDeliveryName(
          entry.att.filename || "attachment",
          mimeType
        ),
        mimeType,
        base64: entry.base64,
      });
    });
    entry.printBtn = printBtn;
    wrap.appendChild(printBtn);
  }

  return wrap;
}

// The side panel of a form opened for a broker REQUEST: who sent it, what it
// says, the policy details the broker reported (missing ones marked) and the
// files it carries. Every file can be printed here, like an email attachment.
async function printRequestDocument(requestId, document) {
  try {
    const data = await api(`/requests/${requestId}/documents/${document.id}`);
    const file = data && data.document;
    if (!file || !file.base64) throw new Error(t("serverError"));
    // The office endpoint delivers a PDF as its rendered picture: print what
    // was delivered, under the name that matches those bytes.
    const mimeType = file.mimeType || document.mimeType || "application/octet-stream";
    await printAttachment({
      filename: attachmentDeliveryName(
        file.filename || document.filename || "attachment",
        mimeType
      ),
      mimeType,
      base64: file.base64,
    });
  } catch (err) {
    console.error("Failed to print a request document:", err);
    toast((err && err.message) || t("serverError"), "error");
  }
}

// The right-click menu of a request document. The bytes stay in the same cache
// the picture preview uses, so a second menu (or the certificate step) does
// not ask the server again.
async function openRequestDocumentMenu(requestId, document) {
  const id = Number(document && document.id);
  if (!Number.isInteger(id) || id <= 0) return;
  const cached = requestDocumentBytes.get(id);
  if (cached) {
    void attachmentContextMenu({
      filename: document.filename || "attachment",
      mimeType: document.mimeType || "application/octet-stream",
      base64: cached,
    });
    return;
  }
  try {
    const data = await api(`/requests/${requestId}/documents/${id}`);
    const file = data && data.document;
    if (!file || !file.base64) throw new Error(t("serverError"));
    requestDocumentBytes.set(id, file.base64);
    const mimeType =
      file.mimeType || document.mimeType || "application/octet-stream";
    void attachmentContextMenu({
      filename: attachmentDeliveryName(
        file.filename || document.filename || "attachment",
        mimeType
      ),
      mimeType,
      base64: file.base64,
    });
  } catch (err) {
    console.error("Failed to open a request document:", err);
    toast((err && err.message) || t("serverError"), "error");
  }
}

// ---------------------------------------------------------------------------
// The files of a request
// ---------------------------------------------------------------------------
// The payload carries a document's name, type and size only; its BYTES come from
// GET /requests/:id/documents/:docId - the endpoint the Print button already
// uses. A picture is therefore fetched when the panel is drawn and cached by
// document id, so a language change re-renders the panel without downloading it
// again. A PDF is fetched the same way: the office endpoint delivers it as its
// rendered first page (a picture), never as PDF bytes.
const requestDocumentBytes = new Map(); // document id -> base64
const requestDocumentPreviews = new Map(); // document id -> { mimeType, base64, … }

/** The files a broker attached, with a preview for every picture. */
function requestDocumentsList(request) {
  const files = el("ul", null, { class: "request-side-files" });
  for (const document of request.documents || []) {
    files.appendChild(requestDocumentRow(request, document));
  }
  return files;
}

/** One attached file: a picture preview, or a tile with the file's type. */
function requestDocumentRow(request, document) {
  const isImage = requestDocumentIsImage(document);
  // A PDF shows a picture too when the server rendered its first page for it
  // (it arrives with the document's own fetch, see loadRequestDocumentBytes);
  // until/unless it does, the row falls back to the file's type tile.
  const isPdf = requestDocumentIsPdf(document);
  const item = el("li", null, isImage || isPdf ? { class: "is-image" } : null);
  item.dataset.documentId = String(document.id);
  item.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    void openRequestDocumentMenu(request.id, document);
  });
  if (certificatePicking) {
    // A request's files are the certificate picker, exactly like an email's.
    item.dataset.certificateKey = certificateKey("request", document.id);
    item.classList.add("certificate-candidate");
  }

  if (isImage || isPdf) {
    const img = el("img", null, {
      class: "request-side-thumb attachment-loading",
      alt: document.filename || t("email.attachment"),
    });
    img.addEventListener("load", () => img.classList.remove("attachment-loading"));
    img.addEventListener("error", () => {
      img.classList.remove("attachment-loading");
      img.classList.add("attachment-unavailable");
    });
    wireAttachmentImage(
      img,
      document.filename,
      { kind: "request", item: document },
      null,
      // The menu of a request file acts on what the office endpoint delivers
      // (a PDF comes back rendered as a picture), fetched on demand.
      () => void openRequestDocumentMenu(request.id, document)
    );
    trackCtrlCursor(img);
    item.appendChild(img);
  } else {
    item.appendChild(
      el("span", attachmentTypeLabel(document), { class: "request-side-kind" })
    );
  }

  const name = el("span", document.filename || "file", { class: "name" });
  if (certificatePicking) {
    // A PDF or another document can be the certificate too: its name chooses it.
    name.addEventListener("click", () => selectCertificate("request", document));
  }
  item.appendChild(name);

  // The request's file keeps its ordinary Print button, except a picture in
  // certificate mode: its viewer's existing blue Print is the one that prints,
  // marks and opens Bulins.
  if (!certificatePicking || !isImage) {
    const printBtn = el("button", t("requests.print"), {
      class: "secondary small",
      type: "button",
    });
    printBtn.addEventListener("click", () => {
      void printRequestDocument(request.id, document);
    });
    item.appendChild(printBtn);
  }

  loadRequestDocumentBytes(request.id, document, item);
  return item;
}

/**
 * Fill the thumbnail in, fetching the document once. A picture comes back as
 * its bytes; a PDF comes back as its rendered first page (the office endpoint
 * sends the picture, not the PDF). A document without a rendered page falls
 * back to its type tile. A failure leaves the file's name in place with the
 * thumbnail marked unavailable: the Print button still works, and the next
 * render tries again.
 */
function loadRequestDocumentBytes(requestId, document, item) {
  const id = Number(document && document.id);
  if (!Number.isInteger(id) || id <= 0) return;
  const isImage = requestDocumentIsImage(document);
  const isPdf = requestDocumentIsPdf(document);
  if (!isImage && !isPdf) return;

  const showImage = (base64) => {
    const img = item.querySelector("img.request-side-thumb");
    if (!img || !base64) return;
    img.src = `data:${requestDocumentImageMime(document)};base64,${base64}`;
    img.classList.remove("attachment-unavailable");
  };
  const showPreview = (preview) => {
    const img = item.querySelector("img.request-side-thumb");
    if (!img || !preview || !preview.base64) return false;
    img.src = `data:${preview.mimeType || "image/jpeg"};base64,${preview.base64}`;
    img.classList.remove("attachment-unavailable");
    return true;
  };
  // A PDF without a rendered page is the plain file row it used to be.
  const showKindTile = () => {
    const img = item.querySelector("img.request-side-thumb");
    if (!img || !img.parentNode) return;
    item.classList.remove("is-image");
    item.replaceChild(
      el("span", attachmentTypeLabel(document), { class: "request-side-kind" }),
      img
    );
  };

  if (isImage && requestDocumentBytes.has(id)) {
    showImage(requestDocumentBytes.get(id));
    return;
  }
  if (isPdf && requestDocumentPreviews.has(id)) {
    if (!showPreview(requestDocumentPreviews.get(id))) showKindTile();
    return;
  }
  api(`/requests/${requestId}/documents/${id}`)
    .then((data) => {
      const file = data && data.document;
      if (!file) throw new Error(t("serverError"));
      if (isImage) {
        if (!file.base64) throw new Error(t("serverError"));
        requestDocumentBytes.set(id, file.base64);
        showImage(file.base64);
        return;
      }
      // A PDF is delivered as its rendered picture (image/*) by the office
      // endpoint; an older server sends the PDF bytes plus `preview`.
      const rendered =
        file.base64 &&
        typeof file.mimeType === "string" &&
        file.mimeType.startsWith("image/")
          ? { mimeType: file.mimeType, base64: file.base64 }
          : null;
      const preview =
        rendered || (file.preview && file.preview.base64 ? file.preview : null);
      if (preview) {
        requestDocumentPreviews.set(id, preview);
        showPreview(preview);
      } else {
        // No rendered page (an older server, a broken PDF): keep the bytes the
        // row's menu and print will need and show the plain file tile.
        if (file.base64) requestDocumentBytes.set(id, file.base64);
        showKindTile();
      }
    })
    .catch((err) => {
      console.warn("Failed to load a request document:", err);
      const img = item.querySelector("img.request-side-thumb");
      if (img) {
        img.classList.remove("attachment-loading");
        img.classList.add("attachment-unavailable");
      }
    });
}


function renderRequestSide() {
  if (!PendingRequest || !EmailSide || !EmailSideBody || !EmailSideTitle) return;
  const request = PendingRequest;

  EmailSideTitle.textContent = request.subject || t("requests.cardTitle");
  EmailSideBody.replaceChildren();
  EmailSide.classList.remove("email-side-thread");
  EmailSide.classList.remove("hidden");
  if (ReplySection) ReplySection.classList.remove("hidden");

  // Who and when.
  const meta = el("p", null, { class: "request-side-meta muted" });
  const brokerLabel = request.broker
    ? `${request.broker.name || ""}${request.broker.code ? ` · ${request.broker.code}` : ""}`
    : "";
  meta.textContent = [brokerLabel, formatDateOnly(request.createdAt)]
    .filter(Boolean)
    .join(" · ");
  EmailSideBody.appendChild(meta);

  // The form and the request cannot disagree: saving the policy is what accepts
  // the request on the server, so say it where the employee cannot miss it.
  EmailSideBody.appendChild(
    el("p", t("requests.saveAccepts"), { class: "request-side-hint" })
  );

  // What the broker wrote: the client/vehicle facts it put in the body (see
  // renderer/requestInfo.js), then its own words.
  const brokerInfo = parseBrokerInfo(request.body);
  if (hasBrokerInfo(brokerInfo)) {
    EmailSideBody.appendChild(el("h3", t("requests.infoTitle")));
    const infoList = el("dl", null, { class: "request-side-fields" });
    for (const [key] of REQUEST_INFO_KEYS) {
      if (!brokerInfo[key]) continue;
      infoList.appendChild(el("dt", t(`requests.fields.${key}`)));
      infoList.appendChild(
        el(
          "dd",
          key === "mode"
            ? t(`requests.mode.${brokerInfo[key]}`)
            : brokerInfo[key]
        )
      );
    }
    EmailSideBody.appendChild(infoList);
  }
  const brokerMessage = requestMessageText(request.body);
  if (brokerMessage) {
    EmailSideBody.appendChild(el("p", brokerMessage, { class: "request-side-body" }));
  }

  // The policy details it reported. A value it did not send is marked in red -
  // the employee still has to fill it in, and the form marks the same fields.
  // The currency is the exception: every request is priced in euro unless the
  // broker said otherwise, exactly like the form's own default.
  const fields = request.fields || {};
  const rows = [
    ["requests.fields.carNumber", fields.carNumber],
    ["requests.fields.policyNumber", fields.policyNumber],
    ["requests.fields.blancNumber", fields.blancNumber],
    ["requests.fields.duration", fields.duration],
    ["requests.fields.vehicleType", fields.vehicleType],
    ["requests.fields.startDate", fields.startDate],
    ["requests.fields.currency", fields.currency || "EUR"],
  ];
  EmailSideBody.appendChild(el("h3", t("requests.fields.title")));
  const list = el("dl", null, { class: "request-side-fields" });
  for (const [key, value] of rows) {
    list.appendChild(el("dt", t(key)));
    const filled = value !== null && value !== undefined && value !== "";
    const dd = el("dd", filled ? String(value) : t("requests.notProvided"));
    if (!filled) dd.classList.add("missing");
    list.appendChild(dd);
  }
  EmailSideBody.appendChild(list);

  // Files the broker attached: a picture is PREVIEWED - the employee has to read
  // the document, not its name - and anything else stays a named row that
  // prints (see requestDocumentsList).
  if (Array.isArray(request.documents) && request.documents.length > 0) {
    EmailSideBody.appendChild(el("h3", t("requests.documents")));
    EmailSideBody.appendChild(requestDocumentsList(request));
  }

  // The conversation is NOT repeated here: the same form already shows the whole
  // thread underneath itself (renderConversationHistory), oldest first, with a
  // highlight when a new message lands. A second copy in this panel only put the
  // same words twice on one screen.

  // A language change re-renders this panel: put the worker's certificate
  // choice back on the new file rows.
  applyCertificateMarks();
}

// The attachment gallery of the email side panel: every file of the whole
// conversation, grouped by the email that carried it (newest first). Rebuilt
// on its own when a later load (the Gmail thread, a reply arriving while the
// form is open) pins files the first render did not know about.
function renderEmailAttachmentsSection() {
  if (!EmailSideBody) return;
  // Re-rendering replaces every attachment element, so clear any pending
  // timeout/retry timers on the old entries first. Otherwise an orphaned timer
  // would keep re-sending get_attachment for a detached image forever.
  for (const old of emailAttachmentEntries.values()) clearAttachmentTimers(old);
  emailAttachmentEntries.clear();
  const previous = EmailSideBody.querySelector(".email-attachments-section");
  if (previous) previous.remove();
  const section = el("div", null, { class: "email-attachments-section" });

  const attachmentGroups = emailAttachmentGroups();
  if (attachmentGroups.length) {
    section.appendChild(el("h3", t("email.attachments")));
    const multiple = attachmentGroups.length > 1;
    // Label the pieces when they come from more than one email, and also when
    // the only files arrived with an earlier reply (so it is clear they are
    // not part of the newest message).
    const showLabels = multiple || !attachmentGroups[0].isLatest;
    for (const group of attachmentGroups) {
      if (showLabels) {
        const label = group.isLatest
          ? t("email.latestMessage")
          : t("email.earlierMessage").replace("{n}", group.index);
        section.appendChild(
          el("div", group.from ? `${label} · ${group.from}` : label, {
            class: "email-message-label attachment-group-label",
          })
        );
      }
      const gallery = el("div", null, { class: "email-attachments" });
      for (const att of group.attachments) {
        gallery.appendChild(renderEmailAttachment(att, group.messageId));
      }
      section.appendChild(gallery);
    }
  } else {
    section.appendChild(
      el("p", t("email.noAttachments"), { class: "muted" })
    );
  }
  EmailSideBody.appendChild(section);
  // The gallery was just rebuilt (a language change, or new files pinned):
  // restore the certificate marks from the stored choice.
  applyCertificateMarks();
}

function renderEmailSide() {
  // A broker request has no email to show: the same panel carries the request's
  // details and its files - the conversation itself is under the form.
  if (OpenedFromRequest) {
    renderRequestSide();
    // The conversation under the form is fed from the same thread, so a message
    // the broker sends after the request was opened shows up where an email's
    // replies would.
    renderConversationHistory();
    setupEmailInfoButton();
    return;
  }
  if (!PendingEmail || !EmailSide || !EmailSideBody || !EmailSideTitle) {
    setupEmailInfoButton();
    return;
  }

  // Re-rendering replaces every attachment element, so clear any pending
  // timeout/retry timers on the old entries first. Otherwise an orphaned timer
  // would keep re-sending get_attachment for a detached image forever.
  for (const old of emailAttachmentEntries.values()) clearAttachmentTimers(old);
  emailAttachmentEntries.clear();

  // The reply UI only makes sense when the form was opened from an email card.
  if (ReplySection) ReplySection.classList.remove("hidden");

  // Conversation history sits directly above the reply form.
  renderConversationHistory();
  if (!conversationRequested) {
    conversationRequested = true;
    loadConversationHistory();
  }

  EmailSideTitle.textContent = emailSubject(PendingEmail);
  EmailSideBody.replaceChildren();

  // A reply carries the earlier email(s) quoted inside its body. Show every
  // email in its own box (newest first) so it is clear where one ends and the
  // next starts, instead of one combined block of text.
  const thread = emailThreadInfo(PendingEmail);
  EmailSide.classList.toggle("email-side-thread", thread.count > 1);
  const threadNode = el("div", null, { class: "email-thread" });
  thread.segments.forEach((segment, index) => {
    threadNode.appendChild(renderEmailSegment(segment, index, thread));
  });
  EmailSideBody.appendChild(threadNode);

  // Every attachment of the whole conversation, grouped by the email that
  // carried it (newest first). A file sent with an earlier reply - or with a
  // reply that arrived while this form was open - stays listed and printable
  // instead of being lost when a newer email arrives.
  renderEmailAttachmentsSection();

  EmailSide.classList.remove("hidden");

  // The email's own window is not popped up from here: it belongs to the
  // Bulins visit, which main opens the moment the site opens and closes when
  // the visit ends (see OpenFlowInfoWindow / CloseEmailInfoWindow in
  // src/main.js). The header's Email button still opens it on demand.
  setupEmailInfoButton();
}

function requestEmailAttachments() {
  if (!emailSocket || !PendingEmail) return;
  // Every attachment tile/preview of the conversation was just rendered; ask
  // for the bytes of each. Each entry carries its own messageId.
  for (const entry of emailAttachmentEntries.values()) {
    requestAttachment(entry);
  }
}

// The socket reconnected (auth_ok): any in-flight request died with the old
// socket, so allow still-missing attachments to be requested again on the
// fresh connection. This is the key recovery for an unstable connection that
// drops in the middle of loading a picture.
//
// The retry budget (`attempts`) is deliberately NOT reset here: a connection
// that keeps dropping must end in the graceful fallback instead of looping
// forever, and a card the server refused (too large) is never asked again.
function retryPendingAttachments() {
  for (const entry of emailAttachmentEntries.values()) {
    if (isAttachmentLoaded(entry) || entry.permanent) continue;
    entry.inFlight = false;
    entry.requested = true;
    entry.gaveUp = false;
    clearAttachmentTimers(entry);
    showQueuedAttachmentProgress(entry);
  }
  pumpAttachmentQueue();
}

// The connection dropped: every attachment that was mid-download says so on
// its overlay instead of showing a frozen percentage. The reconnect re-queues
// them (retryPendingAttachments).
function pauseInFlightAttachments() {
  for (const entry of emailAttachmentEntries.values()) {
    if (!entry || !entry.inFlight) continue;
    pauseAttachmentProgress(entry, "email.downloadRetrying");
  }
}

// Set once the worker completes (saves) or cancels the email. From then on a
// reconnect must not claim the email again.
let leavingEmail = false;

// One get_attachment reply: fill the entry in, or record why it did not come.
// Top-level so the whole attachment lifecycle can be driven by tests
// (test/client/attachmentPreview.test.cjs).
function handleAttachmentReply(msg) {
  const entry = emailAttachmentEntries.get(msg.id);
  if (!entry) return;
  // A reply arrived, so cancel the "request was lost" timeout.
  clearTimeout(entry.timer);
  entry.timer = null;
  entry.inFlight = false;
  entry.requested = false;
  setAttachmentBusy(entry, false);

  const preview =
    msg.preview && typeof msg.preview.base64 === "string" && msg.preview.base64
      ? msg.preview
      : null;

  // A PDF the server could not render: there is no PDF to fall back on any
  // more (the card only ever receives the picture), so retrying is pointless.
  if (msg.failed || msg.permanent) {
    console.error(
      `Email attachment "${entry.att.filename || entry.att.id}" could not be delivered:`,
      msg.error || "unknown error"
    );
    entry.permanent = true;
    giveUpOnAttachment(entry, "failed");
    pumpAttachmentQueue();
    return;
  }

  // The server has the bytes but will not send them (above its hard
  // limit, or an older server's "too large" answer): retrying can never
  // help. A PDF's first page still arrives as a picture, so the worker can
  // read the document even though the file cannot be opened here.
  if (msg.tooLarge || (msg.ok && !msg.base64)) {
    markAttachmentTooLarge(entry, preview);
    pumpAttachmentQueue();
    return;
  }

  if (entry.tile) {
    // Non-image attachment (PDF, document…). A PDF comes back as its rendered
    // page 1 (mimeType image/*): the tile gives way to the picture, and that
    // delivered picture is the attachment from then on (Print / menu / open).
    // Anything else stays the file tile.
    if (msg.ok) {
      if (msg.base64) {
        entry.base64 = msg.base64;
        // Re-enable a tile that was previously marked unavailable after a
        // transient failure (e.g. the connection recovered on a reconnect).
        entry.tile.classList.remove("attachment-unavailable");
        entry.tile.disabled = false;
        if (entry.printBtn) entry.printBtn.disabled = false;
      }
      entry.tile.classList.remove("attachment-loading");
      const deliveredMime =
        typeof msg.mimeType === "string" ? msg.mimeType : "";
      if (msg.base64 && deliveredMime.startsWith("image/")) {
        entry.deliveredMime = deliveredMime;
        showAttachmentImage(entry, deliveredMime, msg.base64);
      } else if (preview) {
        // An older server sent the PDF bytes plus a preview: show the picture,
        // but the PDF remains the delivered file.
        showAttachmentImage(entry, preview.mimeType, preview.base64);
      }
      if (msg.compressed) {
        addAttachmentNote(entry, t("email.downloadCompressed"));
      }
      maybeOpenEmailAttachmentMenu(entry);
    } else {
      console.error(
        `Email attachment "${entry.att.filename || entry.att.id}" was not delivered:`,
        msg.error || "unknown error"
      );
      pauseAttachmentProgress(entry, "email.downloadFailed");
      onAttachmentFailed(entry, "email.downloadFailed");
    }
    pumpAttachmentQueue();
    return;
  }
  if (!entry.img) {
    pumpAttachmentQueue();
    return;
  }
  if (
    msg.ok &&
    msg.base64 &&
    typeof msg.mimeType === "string" &&
    msg.mimeType.startsWith("image/")
  ) {
    const src = `data:${msg.mimeType};base64,${msg.base64}`;
    // Keep the bytes as well, so the Print button can print the picture
    // exactly like a dropped file.
    entry.base64 = msg.base64;
    entry.deliveredMime = msg.mimeType;
    if (entry.printBtn) entry.printBtn.disabled = false;
    if (msg.compressed) {
      addAttachmentNote(entry, t("email.downloadCompressed"));
    }
    // A give-up leaves the filename placeholder in the preview; the bytes
    // just arrived, so drop it and show the picture again.
    if (entry.fallback) {
      entry.fallback.remove();
      entry.fallback = null;
    }
    entry.img.classList.remove("attachment-hidden");
    if (entry.img.parentNode) {
      entry.img.src = src;
      entry.img.classList.remove("attachment-loading");
      trackCtrlCursor(entry.img);
    } else {
      // The preview was replaced with a filename placeholder after an
      // earlier give-up; rebuild it now that the bytes have arrived.
      const img = el("img");
      img.alt = entry.att.filename || t("email.attachment");
      img.src = src;
      wireAttachmentImage(img, entry.att.filename, {
        kind: "email",
        item: entry.att,
      });
      trackCtrlCursor(img);
      const placeholder = entry.wrap
        ? entry.wrap.querySelector("span.muted")
        : null;
      if (placeholder) placeholder.replaceWith(img);
      else if (entry.wrap) entry.wrap.appendChild(img);
      entry.img = img;
    }
    maybeOpenEmailAttachmentMenu(entry);
    finishAttachmentProgress(entry);
  } else if (!msg.ok) {
    // The server answered with an error (a Gmail quota cooldown, a file
    // that is gone…): that is not "connection lost", and the log says so.
    console.error(
      `Email attachment "${entry.att.filename || entry.att.id}" was not delivered:`,
      msg.error || "unknown error"
    );
    pauseAttachmentProgress(entry, "email.downloadFailed");
    onAttachmentFailed(entry, "email.downloadFailed");
  } else {
    pauseAttachmentProgress(entry, "email.downloadRetrying");
    onAttachmentFailed(entry, "email.downloadRetrying");
  }
  pumpAttachmentQueue();
}

// The broker wrote again while this form is open. The reply belongs to the
// same conversation: its files are pinned to the attachment gallery (a file the
// first email did not carry), it joins the conversation history, and its
// message id joins the set this form completes when the policy is saved - so a
// reply that arrived after the card was opened is not left behind as new work.
function handleEmailCardReply(msg) {
  if (leavingEmail) return;
  const email = msg && msg.data;
  if (!email || !email.messageId || !PendingEmail) return;
  const threadId = String(PendingEmail.threadId || "").trim();
  const sameThread =
    (threadId && String(email.threadId || "").trim() === threadId) ||
    conversationMessageIds().includes(email.messageId);
  if (!sameThread) return;
  if (!conversationMessageIds().includes(email.messageId)) {
    PendingEmail.threadMessageIds = conversationMessageIds().concat(
      email.messageId
    );
  }
  const addedAttachments = mergePendingThreadEmails([
    {
      messageId: email.messageId,
      from: email.from || "",
      date: email.date || "",
      attachments: Array.isArray(email.attachments) ? email.attachments : [],
    },
  ]);
  const key = conversationKey();
  if (key && email.body) {
    const dateMs = Date.parse(email.date);
    emailConversationRecord(localStorage, key, {
      id: `gmail:${email.messageId}`,
      direction: "client",
      from: email.from || "",
      text: email.body,
      at: Number.isFinite(dateMs) ? dateMs : Date.now(),
      source: "gmail",
    });
    renderConversationHistory();
  }
  if (addedAttachments.length) {
    renderEmailAttachmentsSection();
    requestEmailAttachments();
  }
}

function setupEmailSocket() {
  if (!PendingEmail || !PendingEmail.messageId) {
    // Walk-in form: no email of its own. Connect a single shared socket for
    // worker presence ("working" / "afk") and outbox email reservations - and,
    // for a form opened from a broker REQUEST, for the broker's later messages:
    // the request lives on the server, so it can change while this page is open.
    const followsRequest = Boolean(OpenedFromRequest && PendingRequest);
    if (getRole() === "2" || followsRequest) {
      emailSocket = new UnreadEmailSocket({
        close: () => resetOutboxEmailClaims(),
        auth_ok: () => {
          if (getRole() === "2") {
            sendPresence(presenceStatusFor("working", lastActivityAt));
          }
          syncOutboxEmails(emailSocket);
          // Anything written while the page was disconnected is in the request:
          // read it now instead of waiting for the next socket message.
          if (followsRequest) void refreshPendingRequest();
        },
        // Wrapped so the page's own request handling is resolved when a message
        // actually arrives, not while the socket is being built.
        request_updated: (msg) => handleRequestUpdated(msg),
        request_deleted: (msg) => handleRequestDeleted(msg),
      });
      emailSocket.connect();
      onOutboxState(() => syncOutboxEmails(emailSocket));
      return;
    }
    onOutboxState((state) => {
      if (emailSocket || outboxEmailIds(state).size === 0) return;
      emailSocket = new UnreadEmailSocket({
        close: () => resetOutboxEmailClaims(),
        auth_ok: () => syncOutboxEmails(emailSocket),
      });
      emailSocket.connect();
    });
    onOutboxState(() => syncOutboxEmails(emailSocket));
    return;
  }

  emailSocket = new UnreadEmailSocket({
    // The server released this connection's claims: re-claim on reconnect.
    // Anything mid-download is told the connection broke, not left frozen.
    close: () => {
      resetOutboxEmailClaims();
      pauseInFlightAttachments();
    },
    auth_ok: () => {
      if (getRole() === "2") {
        sendPresence(presenceStatusFor("working", lastActivityAt));
      }
      // Emails of policies queued earlier stay reserved on this connection
      // too (the dashboard's connection, which held them, is gone), and get
      // completed here if the outbox delivers them while this form is open.
      syncOutboxEmails(emailSocket, ownEmailId());
      // The email is being completed or released while this page unloads (or
      // was already completed): do not claim it again.
      if (leavingEmail || !PendingEmail || !PendingEmail.messageId) return;
      // Claim the email on this page's own connection. The server broadcasts
      // "email_claimed" to every other worker, removing their card, and marks
      // the Gmail message read. auth_ok also fires after every reconnect: when
      // the connection dropped, the server returned the email to the pool
      // (marked unread), so claiming it again here takes it back and marks it
      // read once more. `restore` lets the server reload the email from Gmail
      // if it no longer holds it (e.g. it restarted while we were away).
      try {
        clearDurableEmailWsAction(PendingEmail.messageId);
        emailSocket.send({
          type: "claim_email",
          messageId: PendingEmail.messageId,
          restore: true,
        });
      } catch (err) {
        reportError("Failed to claim email", err, "emailSendFailed");
      }
      // Attachment bytes are not included on the card; fetch each one lazily.
      // On a reconnect this also re-requests any attachment whose earlier
      // request/reply was lost to the dropped connection.
      retryPendingAttachments();
    },
    claim_email: (msg) => {
      if (leavingEmail) return;
      if (!PendingEmail || msg.messageId !== PendingEmail.messageId) return;
      if (msg.ok) return;
      // Another worker took the email (or it was completed/dismissed) while
      // this page was disconnected. Keep the form so nothing typed is lost,
      // but warn the worker that it is no longer reserved for them.
      const message = t("add.emailLost");
      console.error(
        `Email "${msg.messageId}" could not be claimed again: ${msg.error || "taken"}`
      );
      setMessage(message, true);
      toast(message, "error");
    },
    get_attachment: (msg) => handleAttachmentReply(msg),
    // A reply in this conversation arrived while the form is open: its files
    // belong to this policy's attachments too.
    new_email: (msg) => handleEmailCardReply(msg),
    email_send_failed: handleEmailSendFailed,
    // The server keeps retrying a reply email (the policy is saved, its files
    // have not reached the broker yet) or stopped: keep the banner current.
    email_reply_state: handleEmailReplyState,
  });
  emailSocket.connect();
  onOutboxState(() => syncOutboxEmails(emailSocket, ownEmailId()));
}

// The email this form was opened for (claimed and released by this page).
// Kept even after a save so a late queue update cannot release it.
const OwnEmailId = PendingEmail && PendingEmail.messageId ? PendingEmail.messageId : null;
function ownEmailId() {
  return OwnEmailId;
}

function releaseEmail() {
  leavingEmail = true;
  if (PendingEmail && PendingEmail.messageId) {
    if (emailSocket && emailSocket.isReady()) {
      try {
        emailSocket.send({
          type: "release_email",
          messageId: PendingEmail.messageId,
        });
        clearDurableEmailWsAction(PendingEmail.messageId);
        return;
      } catch (err) {
        reportError("Failed to release email", err, "emailSendFailed");
      }
    }
    queueDurableEmailWsAction({
      type: "release_email",
      messageId: PendingEmail.messageId,
    });
  }
}

async function waitForSocketAuth(timeoutMs = 800) {
  if (!emailSocket) return;
  if (emailSocket.authed) return;
  emailSocket.ensureConnected();
  const started = Date.now();
  while (!emailSocket.authed && Date.now() - started < timeoutMs) {
    await new Promise((r) => setTimeout(r, 50));
  }
}

// Every Gmail message of the conversation the form was opened for. The card on
// the dashboard groups the original email and its replies, so completing only
// the newest one would bring the older ones back as a new card.
function conversationMessageIds() {
  if (!PendingEmail || !PendingEmail.messageId) return [];
  const ids = Array.isArray(PendingEmail.threadMessageIds)
    ? PendingEmail.threadMessageIds.filter(
        (id) => typeof id === "string" && id
      )
    : [];
  if (!ids.includes(PendingEmail.messageId)) ids.push(PendingEmail.messageId);
  return ids;
}

function completeEmail() {
  leavingEmail = true;
  const ids = conversationMessageIds();
  if (ids.length === 0) return false;
  if (emailSocket && emailSocket.isReady()) {
    try {
      for (const messageId of ids) {
        emailSocket.send({ type: "complete_email", messageId });
        clearDurableEmailWsAction(messageId);
      }
      return true;
    } catch (err) {
      reportError("Failed to complete email", err, "emailSendFailed");
    }
  }
  for (const messageId of ids) {
    queueDurableEmailWsAction({ type: "complete_email", messageId });
  }
  return false;
}

// Whether saving this form answers the broker: a return email for a policy that
// came from an email card, or the documents of an approval for a request. Both
// need at least one attached file.
function returnEmailEnabled() {
  if (OpenedFromRequest) return true;
  return OpenedFromEmail && !!PendingEmail && !!PendingEmail.messageId;
}

// The Gmail message this form answers, or null when there is none: a walk-in
// has no email, and a broker request carries its documents on the request
// itself (saving the policy approves it) - neither may reserve an email.
function pendingEmailMessageId() {
  return PendingEmail && PendingEmail.messageId ? PendingEmail.messageId : null;
}

// ---------------------------------------------------------------------------
// Pre-filling the form from a broker request
//
// The broker sends what it knows (car number, blanc number, duration, vehicle
// type, start date, currency - the policy number is usually assigned by the
// office). Every field it did NOT send is marked with a slight red outline and a
// caption, so the employee sees at a glance what still has to be typed. The mark
// disappears as soon as a value is entered.
// ---------------------------------------------------------------------------
const REQUEST_FIELD_INPUTS = [
  ["CarNumberInput", "carNumber"],
  ["PolicyNumberInput", "policyNumber"],
  ["BlancNumberInput", "blancNumber"],
  ["DurationInput", "duration"],
  ["AutoTypeInput", "vehicleType"],
  ["StartDateInput", "startDate"],
  ["CurrencyInput", "currency"],
];

function markMissingFromRequest(input, missing) {
  const field = input.closest ? input.closest(".field") : null;
  if (!field) return;
  field.classList.toggle("prefill-missing", missing);
  let hint = field.querySelector(".field-missing-hint");
  if (missing) {
    if (!hint) {
      hint = el("span", t("add.notProvidedByBroker"), {
        class: "field-missing-hint",
      });
      field.appendChild(hint);
    }
  } else if (hint) {
    hint.remove();
  }
}

function prefillFromRequest() {
  if (!OpenedFromRequest || !PendingRequest) return;
  const fields = PendingRequest.fields || {};

  for (const [id, key] of REQUEST_FIELD_INPUTS) {
    const input = document.getElementById(id);
    if (!input) continue;
    const raw = fields[key];
    const given = raw !== null && raw !== undefined && String(raw).trim() !== "";
    // Every request is priced in euro unless it says otherwise: the broker's
    // form does not ask for a currency, so the office form must not greet the
    // employee with an empty "not provided" currency on every single request.
    const value = given ? String(raw) : key === "currency" ? "EUR" : "";
    const provided = Boolean(value);
    if (provided && input.tagName === "SELECT") {
      // Only take the value when this form still offers it; otherwise the
      // select would silently point at a different option.
      const option = Array.from(input.options).find((o) => o.value === value);
      if (option) input.value = value;
    } else if (provided) {
      input.value = value;
    }
    markMissingFromRequest(input, !provided);
    const clearMark = () => markMissingFromRequest(input, false);
    input.addEventListener("input", clearMark);
    input.addEventListener("change", clearMark);
  }

  // The price depends on the vehicle type and duration, which may just have
  // changed; recalculate with the pricing for this broker.
  if (typeof autofillPrice === "function") autofillPrice();
}

// ---------------------------------------------------------------------------
// File drop area
// ---------------------------------------------------------------------------
function fileSizeLabel(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function renderDroppedFiles() {
  if (!DroppedFiles) return;
  DroppedFiles.replaceChildren();
  // A file has been attached: clear the "attachments required" highlight.
  if (DropArea && droppedFiles.length) DropArea.classList.remove("drop-error");

  for (let i = 0; i < droppedFiles.length; i++) {
    const f = droppedFiles[i];
    const li = el("li");
    // Right-click: the attachment window and/or print, without the file drop
    // list losing anything.
    li.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      if (!f.base64) return;
      void attachmentContextMenu({
        filename: f.filename || "attachment",
        mimeType: f.mimeType || "application/octet-stream",
        base64: f.base64,
      });
    });

    const isImage =
      typeof f.mimeType === "string" &&
      f.mimeType.startsWith("image/") &&
      f.base64;

    if (isImage) {
      const src = `data:${f.mimeType};base64,${f.base64}`;
      const thumb = el("img", null, { class: "file-thumb" });
      thumb.alt = f.filename;
      thumb.src = src;
      trackCtrlCursor(thumb);
      thumb.addEventListener("click", (e) => {
        if (e.ctrlKey || e.metaKey) {
          openImageExternal(src);
        } else {
          openImageViewer(src, f.filename);
        }
      });
      li.appendChild(thumb);
    }

    li.appendChild(el("span", f.filename, { class: "file-name" }));
    li.appendChild(el("span", fileSizeLabel(f.size), { class: "file-size" }));

    // Manual print button: prints this one file again (silently, see
    // PrintOptionsFor in main.js) so the worker can ask for another paper copy
    // without touching the form.
    const printBtn = el("button", t("add.printFile"), {
      class: "secondary",
      type: "button",
      title: t("add.printFile"),
    });
    printBtn.addEventListener("click", () => printAttachment(f));
    li.appendChild(printBtn);

    const removeBtn = el("button", t("add.removeFile"), {
      class: "secondary",
      type: "button",
    });
    removeBtn.addEventListener("click", () => {
      droppedFiles.splice(i, 1);
      renderDroppedFiles();
    });
    li.appendChild(removeBtn);

    DroppedFiles.appendChild(li);
  }
  // The attached files are part of the draft: keep them across a Back/reopen.
  scheduleDraftFilesSave();
}

// Print a single attached file again, in case its paper copy did not come out.
// The print itself is silent (no dialog); the worker only clicks the button.
async function printAttachment(file) {
  return printAttachmentFile(file);
}

function readFileAsBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result || "";
      const comma = result.indexOf(",");
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(reader.error || new Error("Read failed"));
    reader.readAsDataURL(file);
  });
}

async function addFiles(fileList) {
  const files = Array.from(fileList || []);
  for (const file of files) {
    try {
      const base64 = await readFileAsBase64(file);
      droppedFiles.push({
        filename: file.name,
        mimeType: file.type || "application/octet-stream",
        size: file.size,
        base64,
      });
      prefillNumbersFromFilename(file.name);
    } catch (err) {
      console.error("Failed to read dropped file:", err);
    }
  }
  renderDroppedFiles();
}

if (DropArea && FileInput) {
  DropArea.addEventListener("click", () => FileInput.click());
  DropArea.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      FileInput.click();
    }
  });

  FileInput.addEventListener("change", () => {
    addFiles(FileInput.files);
    FileInput.value = "";
  });

  ["dragenter", "dragover"].forEach((type) => {
    DropArea.addEventListener(type, (e) => {
      e.preventDefault();
      e.stopPropagation();
      DropArea.classList.add("dragover");
    });
  });
  ["dragleave", "drop"].forEach((type) => {
    DropArea.addEventListener(type, (e) => {
      e.preventDefault();
      e.stopPropagation();
      DropArea.classList.remove("dragover");
    });
  });
  DropArea.addEventListener("drop", (e) => {
    addFiles(e.dataTransfer ? e.dataTransfer.files : []);
  });
}

// ---------------------------------------------------------------------------
// Desktop PDF watcher
// ---------------------------------------------------------------------------
// While a policy is being processed, the worker's tools download the two policy
// PDFs to the Desktop. Email policies attach them to the form; walk-in
// insurances only get a paper copy of both. The main process performs the
// actual polling, printing and cleanup.
const DesktopWatchStorageKey = "desktopPdfWatchSinceMs";

function desktopWatchAvailable() {
  return (
    window.bridge &&
    typeof window.bridge.StartDesktopPdfWatch === "function" &&
    typeof window.bridge.StopDesktopPdfWatch === "function" &&
    typeof window.bridge.OnDesktopPdfFound === "function"
  );
}

function stopDesktopPdfWatch() {
  if (!desktopWatchAvailable()) return;
  window.bridge.StopDesktopPdfWatch(BulinsVisitId).catch((err) => {
    console.error("[DesktopPdfWatch] Failed to stop watching the Desktop:", err);
  });
}

// Pre-fill a number from a PDF's file name. The insurer names the policy PDF
// "BG_02_ FI<policy>.pdf", so the policy number can be read straight out of the
// name (the "FI" marker is stripped - see extractPolicyNumber in
// numberField.js). The portal has also been seen saving the sticker / payment
// slip under the policy's name: a 6-digit value there is the BLANK number, not
// a policy number, so the shape decides which field it goes to. Only fills a
// field when a number is actually found and leaves a typed value untouched.
function prefillNumbersFromFilename(filename) {
  const number = extractPolicyNumber(filename);
  if (!number) return;
  if (policyNumberLooksRight(number)) {
    autoFillNumber("PolicyNumberInput", number);
    return;
  }
  if (blankNumberLooksRight(number)) {
    autoFillNumber("BlancNumberInput", number);
    logNumbers(`"${filename}" carried the blank number ${number} under a policy name`);
    return;
  }
  logNumbers(`"${filename}" carried "${number}", which fits neither number field`);
}

// Fill the form from the values the main process read out of the two policy
// PDFs (see pdfFields.js): the policy number printed on the policy document (its
// file name is the fallback), the car number from whichever PDF prints it, and
// the blank number from the sticker PDF. Each field arrives as soon as its PDF
// has been downloaded, in email and walk-in mode alike. A value that does not
// fit its field is not written at all: the worker types it instead of saving it
// in the wrong box.
function applyPdfFields(fields) {
  if (!fields) return;
  if (fields.readBoth) pdfWatchReady = true;
  if (ScanId && issuedNumbersConflict(BulinsPrefill?.portalRecord, fields)) {
    pdfConflict = true;
    setMessage(t("scans.mismatch"), true);
    return;
  }
  if (fields.carNumber) confirmedPlate = true;
  if (autoFillNumberIfFits("PolicyNumberInput", fields.policyNumber)) {
    policyNumberFromPdf = true;
  }
  autoFillNumber("CarNumberInput", fields.carNumber);
  autoFillNumberIfFits("BlancNumberInput", fields.blancNumber);
  scheduleDraftSave();
}

// Files discovered on the Desktop, ready to be attached to the policy.
// Deduplicates by filename as a safety net (the main process already avoids
// re-sending the same file).
function attachDesktopPdf(files) {
  const seen = new Set(droppedFiles.map((f) => f.filename));
  let added = 0;
  for (const file of files || []) {
    if (!file || typeof file.base64 !== "string" || !file.base64) continue;
    if (seen.has(file.filename)) continue;
    seen.add(file.filename);
    droppedFiles.push({
      filename: file.filename,
      mimeType: file.mimeType || "application/pdf",
      size: Number(file.size) || 0,
      base64: file.base64,
    });
    prefillNumbersFromFilename(file.filename);
    added += 1;
  }
  if (added) {
    renderDroppedFiles();
    toast(t("add.desktopPdfAttached"), "info");
  }
}

function startDesktopPdfWatch() {
  if (!desktopWatchAvailable()) return;

  // The moment the email card or the walk-in insurance button was clicked,
  // stored by the dashboard. It is the lower bound for which Desktop PDFs
  // count as "new" for this policy.
  let sinceMs = Date.now();
  try {
    const raw = localStorage.getItem(DesktopWatchStorageKey);
    if (raw) {
      const parsed = Number(raw);
      if (Number.isFinite(parsed) && parsed > 0) sinceMs = parsed;
    }
    localStorage.removeItem(DesktopWatchStorageKey);
  } catch (err) {
    console.error("[DesktopPdfWatch] Failed to read the start time:", err);
  }

  // A broker policy - an email card AND a broker request - attaches the
  // downloaded PDFs to the form and prints only the invoice (never the policy
  // file); the server refuses to save it without at least one attachment, so a
  // request whose PDFs never reached the form could not be saved at all.
  // Walk-in insurances have no return email or attachment area: the main process
  // simply prints both files - the policy first, then the invoice - and deletes
  // each one once its print has finished.
  if (OpenedFromEmail || OpenedFromRequest) {
    window.bridge.OnDesktopPdfFound((file) => attachDesktopPdf([file]));
  }

  // Both modes fill the policy, car and blank numbers from the PDFs the moment
  // each one is downloaded - a walk-in form has no attachments but the same
  // two PDFs, so the same values are there to be read.
  if (typeof window.bridge.OnDesktopPdfFields === "function") {
    window.bridge.OnDesktopPdfFields((fields) => applyPdfFields(fields));
  }

  window.bridge
    .StartDesktopPdfWatch(sinceMs, {
      visitId: BulinsVisitId,
      // A broker request is its own mode (not "walkin"): like an email policy it
      // attaches both PDFs and prints only the invoice, and the two can drift
      // apart later without one changing the other.
      mode: OpenedFromRequest ? "request" : OpenedFromEmail ? "email" : "walkin",
    })
    .then((result) => {
      // A walk-in's PDFs are read while the worker is still on the portal (the
      // flow watch); attaching to it hands over the values it already found.
      if (result && result.fields) applyPdfFields(result.fields);
      if (result?.ok && result.attached && result.readBoth) pdfWatchReady = true;
    })
    .catch((err) => {
      console.error("[DesktopPdfWatch] Failed to start watching the Desktop:", err);
    });
}

// The worker went back to the portal from this form: the visit downloads a fresh
// set of policy PDFs, and the watcher has stopped itself once it had the first
// set (see ScanDesktopPdfsOnce). Start it again for this visit, with the same
// mode. The listeners above are already in place, so nothing is attached twice.
function restartDesktopPdfWatch() {
  if (!desktopWatchAvailable()) return;
  window.bridge
    .StartDesktopPdfWatch(Date.now(), {
      visitId: BulinsVisitId,
      mode: OpenedFromRequest ? "request" : OpenedFromEmail ? "email" : "walkin",
    })
    .catch((err) => {
      console.error("[DesktopPdfWatch] Failed to watch the Desktop again:", err);
    });
}

// ---------------------------------------------------------------------------
// Zoomable / printable picture viewer
// ---------------------------------------------------------------------------
// Open an image with the OS default viewer (outside Electron) via the preload
// bridge. Falls back to a new browser tab when the bridge is unavailable.
function openImageExternal(src) {
  if (!src) return;
  if (window.bridge && typeof window.bridge.OpenImageExternal === "function") {
    window.bridge.OpenImageExternal(src);
    return;
  }
  const w = window.open("", "_blank");
  if (!w) {
    toast(t("email.print"), "info");
    return;
  }
  const html = `<html><head><title></title></head>
    <body style="margin:0;display:flex;align-items:center;justify-content:center;">
      <img src="${src}" style="max-width:100%;max-height:100%;" />
    </body></html>`;
  w.document.write(html);
  w.document.close();
}

// ---------------------------------------------------------------------------
// The certificate's own window
// ---------------------------------------------------------------------------
// Bulins covers this whole page with its view, so the picture the worker just
// printed is no longer on screen while its details are typed into the portal.
// Main opens it in its own window beside the app (remembering where the worker
// last put it); this page only hands the bytes over.
function dataUrlAttachment(dataUrl) {
  if (typeof dataUrl !== "string") return null;
  const match = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(dataUrl);
  if (!match || !match[2]) return null;
  return {
    mimeType: match[1] || "application/octet-stream",
    base64: match[3],
  };
}

// The bytes of the chosen certificate this page already holds: an email
// attachment is fetched lazily and kept on its entry, a request file on its
// own cache. A file whose bytes are not here yet gets no window - its tile
// already opens it outside the app.
function certificateChoiceBytes(choice) {
  if (!choice) return null;
  if (choice.kind === "request") {
    const id = Number(choice.id);
    const base64 = requestDocumentBytes.get(id);
    if (base64) {
      return {
        filename: attachmentDeliveryName(choice.filename, choice.mimeType),
        mimeType: choice.mimeType,
        base64,
      };
    }
    // A request PDF is delivered as its rendered picture (the office endpoint
    // sends the picture, not the PDF): that picture is the certificate.
    const preview = requestDocumentPreviews.get(id);
    if (preview && preview.base64) {
      const mimeType = preview.mimeType || "image/jpeg";
      return {
        filename: attachmentDeliveryName(choice.filename, mimeType),
        mimeType,
        base64: preview.base64,
      };
    }
    return null;
  }
  const entry = emailAttachmentEntries.get(choice.id);
  if (!entry || !entry.base64) return null;
  const mimeType = attachmentDeliveredMime(entry);
  return {
    filename: attachmentDeliveryName(
      entry.att.filename || choice.filename,
      mimeType
    ),
    mimeType,
    base64: entry.base64,
  };
}

// What the window shows: the picture exactly as the viewer printed it, or the
// chosen file's bytes (a PDF certificate). Null when there is nothing to show.
function certificateWindowPayload(choice, printedDataUrl) {
  if (!choice) return null;
  const picture = dataUrlAttachment(printedDataUrl);
  const source = picture
    ? {
        filename: choice.filename,
        mimeType: picture.mimeType || choice.mimeType,
        base64: picture.base64,
      }
    : certificateChoiceBytes(choice);
  if (!source || !source.base64) return null;
  return {
    filename: source.filename || choice.filename || "certificate",
    mimeType: source.mimeType || choice.mimeType || "image/png",
    base64: source.base64,
    title: t("pickCert.windowTitle"),
    labels: attachmentViewerLabels(),
  };
}

// Fire and forget: the reading aid must never hold up or fail the policy.
function showCertificateWindow(payload) {
  if (!payload) return;
  if (
    !window.bridge ||
    typeof window.bridge.ShowCertificateWindow !== "function"
  ) {
    return;
  }
  window.bridge.ShowCertificateWindow(payload).catch((err) => {
    console.error("[CertificateWindow] Failed to open the certificate:", err);
  });
}

// Unrotated source of the picture currently shown in the viewer. Rotations are
// always rendered from this original so repeated turns never degrade quality.
let viewerOriginalSrc = "";
// Bumped on every open/close/rotate so a slow, stale rotation never overwrites
// a newer one (e.g. when the rotate button is clicked rapidly).
let viewerRotateToken = 0;
// The attachment this picture was opened from, while the certificate picker is
// active: the viewer's blue Print button then accepts it as the certificate.
let viewerCertificateItem = null;

function openImageViewer(src, title, certificateItem = null) {
  if (!ViewerImage || !ImageViewer) return;
  viewerCertificateItem = certificatePicking ? certificateItem : null;
  viewerScale = 1;
  viewerRotation = 0;
  // The natural size arrives with the image's load event; until then no
  // explicit size is set and the picture keeps its own.
  viewerNaturalWidth = 0;
  viewerNaturalHeight = 0;
  viewerFitScale = 1;
  viewerRotateToken++;
  viewerOriginalSrc = src;
  ViewerImage.style.width = "";
  ViewerImage.style.height = "";
  ViewerImage.src = src;
  ViewerImage.alt = title || "";
  updateViewerPercent();
  ImageViewer.classList.remove("hidden");
  if (ViewerStage) {
    ViewerStage.scrollLeft = 0;
    ViewerStage.scrollTop = 0;
    ViewerStage.classList.remove("scrollable", "dragging");
  }
  // A picture that is already decoded (cache / data URL) can be complete before
  // the load listener runs, so measure it here as well.
  if (ViewerImage.complete && ViewerImage.naturalWidth) {
    viewerNaturalWidth = ViewerImage.naturalWidth;
    viewerNaturalHeight = ViewerImage.naturalHeight;
    viewerFitScale = computeViewerFitScale();
    applyViewerScale();
  }
}

function closeImageViewer() {
  if (!ImageViewer) return;
  ImageViewer.classList.add("hidden");
  ViewerImage.src = "";
  viewerOriginalSrc = "";
  viewerRotation = 0;
  viewerRotateToken++;
  viewerDrag = null;
  viewerCertificateItem = null;
  if (ViewerStage) ViewerStage.classList.remove("scrollable", "dragging");
}

// Load an image source into a detached <img> so it can be drawn to a canvas.
function loadImageElement(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Failed to load image for rotation."));
    img.src = src;
  });
}

// Produce a data URL of `src` rotated clockwise by `degrees` (0/90/180/270).
// Keeps JPEG/WebP formats (high quality) to avoid huge PNG re-encodes of
// photos; everything else is rendered as PNG.
async function rotateImageSource(src, degrees) {
  const img = await loadImageElement(src);
  const w = img.naturalWidth;
  const h = img.naturalHeight;
  const quarterTurn = degrees === 90 || degrees === 270;

  const canvas = document.createElement("canvas");
  canvas.width = quarterTurn ? h : w;
  canvas.height = quarterTurn ? w : h;
  const ctx = canvas.getContext("2d");
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate((degrees * Math.PI) / 180);
  ctx.drawImage(img, -w / 2, -h / 2);

  const mimeMatch = /^data:([^;,]+)/.exec(src);
  const mime = mimeMatch ? mimeMatch[1].toLowerCase() : "";
  if (mime === "image/jpeg" || mime === "image/jpg") {
    return canvas.toDataURL("image/jpeg", 0.95);
  }
  if (mime === "image/webp") {
    return canvas.toDataURL("image/webp", 0.95);
  }
  return canvas.toDataURL("image/png");
}

// Rotate the viewer picture by `delta` degrees (+90 = right, -90 = left).
// The rotated picture replaces the displayed source, so printing and
// "open externally" use exactly what the worker sees.
async function rotateViewer(delta) {
  if (!ViewerImage || !viewerOriginalSrc) return;
  viewerRotation = (((viewerRotation + delta) % 360) + 360) % 360;
  const token = ++viewerRotateToken;
  const original = viewerOriginalSrc;

  if (viewerRotation === 0) {
    ViewerImage.src = original;
    return;
  }

  try {
    const rotated = await rotateImageSource(original, viewerRotation);
    // Ignore results from an outdated click or a closed/replaced picture.
    if (token !== viewerRotateToken || original !== viewerOriginalSrc) return;
    ViewerImage.src = rotated;
  } catch (err) {
    console.error("Image rotation failed:", err);
  }
}

// The stage's content box, without its padding.
function viewerStageBox() {
  if (!ViewerStage) return { width: 0, height: 0 };
  const style = window.getComputedStyle(ViewerStage);
  const padX =
    (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
  const padY =
    (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0);
  return {
    width: Math.max(0, ViewerStage.clientWidth - padX),
    height: Math.max(0, ViewerStage.clientHeight - padY),
  };
}

// Scale that shows the whole picture in the stage. A small picture is never
// enlarged: 1 means "its own pixel size".
function computeViewerFitScale() {
  if (!viewerNaturalWidth || !viewerNaturalHeight) return 1;
  const box = viewerStageBox();
  if (!box.width || !box.height) return 1;
  const fit = Math.min(
    box.width / viewerNaturalWidth,
    box.height / viewerNaturalHeight,
    1
  );
  return fit > 0 ? fit : 1;
}

function updateViewerPercent() {
  if (!ViewerResetZoom) return;
  const percent = Math.round(viewerFitScale * viewerScale * 100);
  ViewerResetZoom.textContent = `${percent}%`;
}

// Size the picture in pixels instead of scaling it with a transform: only a
// real size gives the stage scrollbars and reachable area outside the window.
// `anchor` is a point in the stage's viewport; the picture stays put under it
// while it grows or shrinks.
function applyViewerScale(anchor) {
  if (!ViewerImage) return;
  const oldWidth = ViewerImage.offsetWidth;
  const oldHeight = ViewerImage.offsetHeight;
  if (viewerNaturalWidth && viewerNaturalHeight) {
    const width = Math.max(
      1,
      Math.round(viewerNaturalWidth * viewerFitScale * viewerScale)
    );
    const height = Math.max(
      1,
      Math.round(viewerNaturalHeight * viewerFitScale * viewerScale)
    );
    ViewerImage.style.width = `${width}px`;
    ViewerImage.style.height = `${height}px`;
  }
  updateViewerPercent();
  if (!ViewerStage) return;
  const newWidth = ViewerImage.offsetWidth;
  const newHeight = ViewerImage.offsetHeight;
  if (anchor && oldWidth && oldHeight && newWidth && newHeight) {
    ViewerStage.scrollLeft =
      (ViewerStage.scrollLeft + anchor.x) * (newWidth / oldWidth) - anchor.x;
    ViewerStage.scrollTop =
      (ViewerStage.scrollTop + anchor.y) * (newHeight / oldHeight) - anchor.y;
  }
  // The grab cursor is only shown when there is something to drag. Ask the
  // stage itself: its padding and the canvas count, and a picture only a few
  // pixels larger than the visible area must still be draggable.
  ViewerStage.classList.toggle(
    "scrollable",
    ViewerStage.scrollWidth > ViewerStage.clientWidth ||
      ViewerStage.scrollHeight > ViewerStage.clientHeight
  );
}

function viewerCenter() {
  if (!ViewerStage) return null;
  return { x: ViewerStage.clientWidth / 2, y: ViewerStage.clientHeight / 2 };
}

function zoomViewer(delta, anchor) {
  viewerScale = Math.max(
    0.1,
    Math.min(8, Math.round((viewerScale + delta) * 100) / 100)
  );
  applyViewerScale(anchor);
}

// Guard against rapid/duplicate clicks: printing takes a moment (~0.5s render
// delay + file load), so an impatient second click used to open a second print
// window stacked on top of the first.
let viewerPrinting = false;

async function printViewerImage() {
  if (!ViewerImage || !ViewerImage.src) return;
  if (viewerPrinting) return;
  viewerPrinting = true;
  try {
    // Certificate mode: this viewer's blue Print button is THE way to accept
    // the picture as the registration certificate, print it and open Bulins.
    // The clicked picture (viewerCertificateItem) wins; if that was lost on an
    // older preview path, the attachment chosen by the last click is used.
    if (certificatePicking) {
      const choice = viewerCertificateItem || certificateChoice;
      const item = choice && choice.item;
      const hasId =
        item && item.id != null && String(item.id).trim() !== "";
      if (!choice || !hasId) {
        toast(t("pickCert.pickFirst"), "info");
        return;
      }
      if (typeof certificateOpenHandler !== "function") {
        toast(t("serverError"), "error");
        return;
      }
      // The admin's "Skip printing" switch (Settings tab): no paper copy is
      // required to go on. The file is accepted as the certificate and Bulins
      // opens at once - the same path as a successful print, minus the print.
      if (typeof isSkipPrintingEnabled === "function" && isSkipPrintingEnabled()) {
        selectCertificate(choice.kind, choice.item);
        certificateConfirmedKey = certificateKey(choice.kind, choice.item.id);
        applyCertificateMarks();
        // The certificate window shows the picture the worker saw.
        certificatePicture = ViewerImage.src;
        closeImageViewer();
        await certificateOpenHandler();
        return;
      }
      if (!(window.bridge && typeof window.bridge.PrintImage === "function")) {
        toast(t("email.printFailed"), "error");
        return;
      }
      // The EXISTING print path of this viewer: it opens the print window with
      // the picture (rotated as it is shown) and sends it to the printer. The
      // certificate step must not add another print button or a second print.
      const result = await window.bridge.PrintImage(ViewerImage.src);
      if (!result || !result.ok) {
        if (result && result.cancelled) {
          toast(t("email.printCancelled"), "info");
        } else {
          const reason = (result && result.error) || "unknown error";
          console.error("PrintImage failed:", reason);
          toast(t("email.printFailed"), "error");
        }
        // Keep the viewer open: the worker can try the same button again.
        return;
      }

      // Only a copy that really came out accepts the file as the certificate.
      selectCertificate(choice.kind, choice.item);
      certificateConfirmedKey = certificateKey(choice.kind, choice.item.id);
      applyCertificateMarks();
      // This is the picture that was printed - captured before the viewer
      // closes, so the certificate window shows exactly what the worker saw.
      certificatePicture = ViewerImage.src;
      closeImageViewer();
      // Bulins opens without printing again - the print above is the copy.
      await certificateOpenHandler();
      return;
    }
    if (window.bridge && typeof window.bridge.PrintImage === "function") {
      const result = await window.bridge.PrintImage(ViewerImage.src);
      if (result && result.ok) {
        toast(t("email.printSuccess"), "success");
      } else if (result && result.cancelled) {
        toast(t("email.printCancelled"), "info");
      } else {
        const reason = (result && result.error) || "unknown error";
        console.error("PrintImage failed:", reason);
        toast(t("email.printFailed"), "error");
      }
    } else {
      // Fallback for a plain browser context (no Electron bridge).
      const w = window.open("", "_blank");
      if (!w) {
        toast(t("email.print"), "info");
        return;
      }
      const html = `<html><head><title>${ViewerImage.alt || ""}</title></head>
        <body style="margin:0;display:flex;align-items:center;justify-content:center;">
          <img src="${ViewerImage.src}" style="max-width:100%;max-height:100%;" />
        </body></html>`;
      w.document.write(html);
      w.document.close();
    }
  } catch (err) {
    console.error("PrintImage failed:", err);
    toast(t("email.printFailed"), "error");
  } finally {
    viewerPrinting = false;
  }
}

if (ViewerZoomIn)
  ViewerZoomIn.addEventListener("click", () => zoomViewer(0.25, viewerCenter()));
if (ViewerZoomOut)
  ViewerZoomOut.addEventListener("click", () =>
    zoomViewer(-0.25, viewerCenter())
  );
if (ViewerResetZoom)
  ViewerResetZoom.addEventListener("click", () => {
    viewerScale = 1;
    applyViewerScale(viewerCenter());
  });
if (ViewerRotateLeft)
  ViewerRotateLeft.addEventListener("click", () => rotateViewer(-90));
if (ViewerRotateRight)
  ViewerRotateRight.addEventListener("click", () => rotateViewer(90));
if (ViewerPrint) ViewerPrint.addEventListener("click", printViewerImage);
if (ViewerClose) ViewerClose.addEventListener("click", closeImageViewer);
if (ImageViewer) {
  ImageViewer.addEventListener("click", (e) => {
    if (e.target === ImageViewer) closeImageViewer();
  });
}

// Dragging the picture with the mouse (the scroll bars work as well). The
// pointer is captured on the stage so a fast drag keeps panning outside it.
let viewerDrag = null;
if (ViewerStage) {
  ViewerStage.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    // Nothing to drag while the whole picture fits, and a click on the scroll
    // bar must keep scrolling it (the stage itself is the scroll bar's target).
    if (!ViewerStage.classList.contains("scrollable")) return;
    if (!ViewerCanvas || !ViewerCanvas.contains(e.target)) return;
    viewerDrag = {
      id: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      left: ViewerStage.scrollLeft,
      top: ViewerStage.scrollTop,
    };
    ViewerStage.setPointerCapture(e.pointerId);
    ViewerStage.classList.add("dragging");
    e.preventDefault();
  });
  ViewerStage.addEventListener("pointermove", (e) => {
    if (!viewerDrag || viewerDrag.id !== e.pointerId) return;
    ViewerStage.scrollLeft = viewerDrag.left - (e.clientX - viewerDrag.x);
    ViewerStage.scrollTop = viewerDrag.top - (e.clientY - viewerDrag.y);
  });
  const endViewerDrag = (e) => {
    if (!viewerDrag || viewerDrag.id !== e.pointerId) return;
    if (ViewerStage.hasPointerCapture(e.pointerId)) {
      ViewerStage.releasePointerCapture(e.pointerId);
    }
    viewerDrag = null;
    ViewerStage.classList.remove("dragging");
  };
  ViewerStage.addEventListener("pointerup", endViewerDrag);
  ViewerStage.addEventListener("pointercancel", endViewerDrag);
  // Wheel zooms around the mouse pointer, like the toolbars of picture viewers.
  ViewerStage.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const rect = ViewerStage.getBoundingClientRect();
      zoomViewer(e.deltaY < 0 ? 0.25 : -0.25, {
        x: e.clientX - rect.left,
        y: e.clientY - rect.top,
      });
    },
    { passive: false }
  );
}

if (ViewerImage) {
  // Every source change (open, rotate) re-measures the picture: the fit size
  // depends on its orientation, and the new size is applied right away.
  ViewerImage.addEventListener("load", () => {
    viewerNaturalWidth = ViewerImage.naturalWidth || 0;
    viewerNaturalHeight = ViewerImage.naturalHeight || 0;
    viewerFitScale = computeViewerFitScale();
    applyViewerScale();
  });
  // The big picture can go to its own window (and be printed) without closing
  // this viewer.
  ViewerImage.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    if (!ViewerImage.src) return;
    const file = dataUrlAttachment(ViewerImage.src);
    if (!file) return;
    void attachmentContextMenu({
      filename: ViewerImage.alt || "attachment",
      mimeType: file.mimeType,
      base64: file.base64,
    });
  });
}

// Keep the picture fitted when the window changes size while the viewer is open.
window.addEventListener("resize", () => {
  if (!ImageViewer || ImageViewer.classList.contains("hidden")) return;
  viewerFitScale = computeViewerFitScale();
  applyViewerScale();
});

// ---------------------------------------------------------------------------
// Ctrl-hover cursor helpers
// ---------------------------------------------------------------------------
// Images that open externally when Ctrl/Cmd is held show a pointer cursor while
// the key is down; otherwise they keep their zoom-in cursor.
const CtrlCursorImages = new Set();
let CtrlHeld = false;

function refreshCtrlCursors() {
  for (const img of CtrlCursorImages) {
    img.style.cursor = CtrlHeld ? "pointer" : "zoom-in";
  }
}

function trackCtrlCursor(img) {
  CtrlCursorImages.add(img);
  img.addEventListener("mouseenter", (e) => {
    CtrlHeld = e.ctrlKey || e.metaKey;
    img.style.cursor = CtrlHeld ? "pointer" : "zoom-in";
  });
  img.addEventListener("mouseleave", () => {
    img.style.cursor = "zoom-in";
  });
}

// Escape hotkey: hide the image viewer window if it is open.
window.addEventListener("keydown", (e) => {
  if (
    e.key === "Escape" &&
    ImageViewer &&
    !ImageViewer.classList.contains("hidden")
  ) {
    e.preventDefault();
    closeImageViewer();
  }
});

window.addEventListener("keydown", (e) => {
  if (e.key === "Control" || e.key === "Meta") {
    CtrlHeld = true;
    refreshCtrlCursors();
  }
});
window.addEventListener("keyup", (e) => {
  if (e.key === "Control" || e.key === "Meta") {
    CtrlHeld = false;
    refreshCtrlCursors();
  }
});
window.addEventListener("blur", () => {
  CtrlHeld = false;
  refreshCtrlCursors();
});

// ---------------------------------------------------------------------------
// Auto-fill price based on insurance type and duration
// ---------------------------------------------------------------------------
// Extra fees added on top of the base price. The non-Turk fee is
// currency-specific: EUR 5, Turkish lira 200.
const NON_TURK_FEE = 5;
const NON_TURK_FEE_TRY = 200;
const CARD_FEE = 2;

const NonTurkInput = document.getElementById("NonTurkInput");
const CardFeeInput = document.getElementById("CardFeeInput");
const CashInput = document.getElementById("CashInput");
// Read-only price shown on the form. The price can NOT be typed: it is always
// the tariff price for the selected vehicle type + duration plus the selected
// fees, and that calculated value is what gets saved.
const TotalPriceDisplay = document.getElementById("TotalPriceDisplay");

// A policy that came in on a broker email or a broker request is paid from the
// broker's balance and its price is the broker's own - the employee must not
// read it, exactly like the insurance lists, where a worker never sees a broker
// (email) price (see canSeePrice in WorkPage.js). Only a walk-in keeps its
// price on the form, because the worker has to charge exactly that amount.
// The value itself is still calculated and sent with the policy (see the submit
// handler), so saving is unchanged - only the read-only field is taken away
// (see hidePriceFromEmployee below).
// `typeof` guards keep the block runnable on its own in the Node test harness
// (test/client/addInsurancePrice.test.cjs), which does not define the flags.
const HidePrice = Boolean(
  (typeof OpenedFromEmail !== "undefined" && OpenedFromEmail) ||
    (typeof OpenedFromRequest !== "undefined" && OpenedFromRequest)
);

// The tariff price without the optional fees, or null while there is none -
// either the tariffs are still loading, or the selected vehicle type +
// duration has no price ("n/a"). A policy cannot be saved without a price.
let basePrice = null;
// True while the tariffs are being (re)loaded, so "…" is shown, not "n/a".
let pricingLoading = true;

function round2(n) {
  return Math.round(n * 100) / 100;
}

// Currency selected on the creation form (EUR unless TRY is picked).
function selectedCurrency() {
  const input = document.getElementById("CurrencyInput");
  return input && input.value === "TRY" ? "TRY" : "EUR";
}

function currentFees() {
  let fees = 0;
  if (NonTurkInput && NonTurkInput.checked) {
    fees += selectedCurrency() === "TRY" ? NON_TURK_FEE_TRY : NON_TURK_FEE;
  }
  return fees;
}

// The price that will be saved: tariff price + saved fees (+5/+200 non-Turk),
// or null when there is no tariff price. The +2 card tax goes to the bank and
// is visual-only while creating the insurance, so it is never included here.
function currentTotalPrice() {
  if (basePrice === null) return null;
  return round2(basePrice + currentFees());
}

// The price shown on the creation form (includes the visual-only +2 card tax).
function currentDisplayPrice() {
  const total = currentTotalPrice();
  if (total === null) return null;
  const cardFee = CardFeeInput && CardFeeInput.checked ? CARD_FEE : 0;
  return round2(total + cardFee);
}

// Shows the calculated total in the read-only price field. A broker policy
// (email / request) has no price field on the form at all (see HidePrice), so
// nothing is ever written into it - not even the loading "…".
function renderTotalPrice() {
  if (!TotalPriceDisplay || HidePrice) return;
  const total = currentDisplayPrice();
  const unavailable = total === null;
  TotalPriceDisplay.classList.toggle("price-unavailable", unavailable);
  TotalPriceDisplay.textContent = unavailable
    ? pricingLoading
      ? "…"
      : "n/a"
    : total.toFixed(2);
}

// Takes the price field off the form entirely when the policy came in on a
// broker email or a broker request: the employee must not be able to read the
// price anywhere on the screen, and a hidden-but-present node would still hold
// it. Only the field is removed - the value is still calculated and sent with
// the policy, so the save flow is untouched.
function hidePriceFromEmployee() {
  if (!HidePrice || !TotalPriceDisplay) return;
  const field =
    typeof TotalPriceDisplay.closest === "function"
      ? TotalPriceDisplay.closest(".field")
      : null;
  if (field && typeof field.remove === "function") field.remove();
  else if (typeof TotalPriceDisplay.remove === "function")
    TotalPriceDisplay.remove();
}

hidePriceFromEmployee();

// The card fee is only allowed when the payment is NOT cash. Switching to card
// auto-applies the +2 bank tax so the worker immediately sees the total to
// charge; they can still untick it afterwards to waive the fee.
function syncCardFeeState() {
  if (!CardFeeInput || !CashInput) return;
  if (CashInput.checked) {
    CardFeeInput.checked = false;
    CardFeeInput.disabled = true;
  } else {
    if (CardFeeInput.disabled) CardFeeInput.checked = true;
    CardFeeInput.disabled = false;
  }
}

function onFeeChange() {
  syncCardFeeState();
  renderTotalPrice();
}

if (NonTurkInput) NonTurkInput.addEventListener("change", onFeeChange);
if (CashInput) CashInput.addEventListener("change", onFeeChange);
if (CardFeeInput) CardFeeInput.addEventListener("change", onFeeChange);

syncCardFeeState();
renderTotalPrice();

// Pricing used for this form. Insurances created from an email card use the
// broker's pricing (resolved from the sender address); walk-ins use the
// branch pricing. Loaded from the server, with the locally cached pricing as
// a fallback when the request fails.
let policyPricing = null;
let tryPricing = null;

function lookupPrice(insuranceType, duration, currency) {
  const source = currency === "TRY" ? tryPricing : policyPricing;
  if (
    source &&
    source[insuranceType] &&
    source[insuranceType][duration] !== undefined
  ) {
    return source[insuranceType][duration];
  }
  return null;
}

async function loadPolicyPricing() {
  pricingLoading = true;
  renderTotalPrice();
  const params = new URLSearchParams();
  // A broker request has no sender address; the broker is known by id, and the
  // server prices the policy from that broker's tariffs.
  if (OpenedFromRequest && PendingRequest && PendingRequest.brokerId) {
    params.set("brokerId", String(PendingRequest.brokerId));
  }
  const from = PendingEmail && PendingEmail.from ? PendingEmail.from : "";
  if (from) params.set("from", from);
  const branch = localStorage.getItem("branch") || "";
  if (branch) params.set("branch", branch);
  try {
    const data = await api(`/tariffs/policy-pricing?${params.toString()}`);
    policyPricing = (data && data.pricing) || {};
    tryPricing = (data && data.tryPricing) || {};
  } catch (err) {
    console.warn("Failed to load policy pricing:", err);
    policyPricing = getPricingCache() || {};
    tryPricing = {};
  }
  pricingLoading = false;
  autofillPrice();
}

function autofillPrice() {
  const autoTypeInput = document.getElementById("AutoTypeInput");
  const durationInput = document.getElementById("DurationInput");

  if (!autoTypeInput || !durationInput) return;

  const insuranceType = autoTypeInput.value;
  const durationText = durationInput.value;

  // Map duration text to days: "15 дена" -> 15, "1 месец" -> 30, "3 месеца" -> 90
  let duration = null;
  if (durationText.includes("15")) duration = 15;
  else if (durationText.includes("месеца")) duration = 90;
  else if (durationText.includes("месец")) duration = 30;

  // Map insurance type: "Otomobil" -> "Auto", etc.
  let mappedType = null;
  if (insuranceType === "Otomobil" || insuranceType === "Automobile")
    mappedType = "Auto";
  else if (insuranceType === "Motor") mappedType = "Motor";
  else if (insuranceType === "Bus") mappedType = "Bus";
  else if (insuranceType === "Trailer") mappedType = "Trailer";

  // Look up the price. When there is none, "n/a" is shown instead of keeping
  // the previous value, and the policy cannot be saved.
  const currencyInput = document.getElementById("CurrencyInput");
  const currency = currencyInput ? currencyInput.value : "EUR";
  const price =
    mappedType && duration ? lookupPrice(mappedType, duration, currency) : null;
  const numeric = price === null || price === "" ? NaN : Number(price);
  basePrice = Number.isFinite(numeric) ? numeric : null;
  renderTotalPrice();
}

// Attach auto-fill listeners to duration and vehicle type inputs
if (DurationInput) {
  DurationInput.addEventListener("change", autofillPrice);
}

const AutoTypeInput = document.getElementById("AutoTypeInput");
if (AutoTypeInput) {
  AutoTypeInput.addEventListener("change", () => {
    autofillPrice();
    syncCurrencyOptions();
  });
}

// The employee chooses the currency on a WALK-IN only. An email policy or a
// broker request gets its currency from the broker (the request's fields or the
// portal's record), so its select is locked while the value is still filled and
// sent. Turkish lira is only allowed for Auto policies at the Lesovo / Kap
// Andreevo border crossings. Everywhere else a walk-in is EUR only, so the TRY
// option is disabled and any TRY selection is reset to EUR while it does not
// apply.
const CurrencyInput = document.getElementById("CurrencyInput");

// A walk-in form is one opened neither from an email card nor from a broker
// request. `typeof` guards keep the block runnable on its own in the Node price
// tests, which do not always define the flags.
function isWalkInForm() {
  const fromEmail = typeof OpenedFromEmail !== "undefined" && OpenedFromEmail;
  const fromRequest =
    typeof OpenedFromRequest !== "undefined" && OpenedFromRequest;
  return !fromEmail && !fromRequest;
}

function tryCurrencyAllowed() {
  const branch = localStorage.getItem("branch") || "";
  const vehicle = AutoTypeInput ? AutoTypeInput.value : "";
  const isBorderCrossing =
    branch.includes("Лесово") || branch.includes("Андреево") ||
    branch.includes("Lesovo") || branch.includes("Andreevo");
  const isAuto = vehicle === "Automobile" || vehicle === "Otomobil";
  return isBorderCrossing && isAuto;
}

function syncCurrencyOptions() {
  if (!CurrencyInput) return;
  const walkIn = isWalkInForm();
  // Only a walk-in's currency is the employee's to choose.
  CurrencyInput.disabled = !walkIn;
  const tryOption = Array.from(CurrencyInput.options).find((o) => o.value === "TRY");
  // A broker policy keeps whatever currency it came with (a request can be in
  // TRY), so its options stay offered - the locked select is what prevents a
  // change. A walk-in only gets TRY where it applies.
  const allowed = !walkIn || tryCurrencyAllowed();
  if (tryOption) tryOption.disabled = !allowed;
  if (walkIn && !allowed && CurrencyInput.value === "TRY") {
    CurrencyInput.value = "EUR";
  }
}

if (CurrencyInput) {
  CurrencyInput.addEventListener("change", () => {
    syncCurrencyOptions();
    autofillPrice();
  });
  syncCurrencyOptions();
}

// Initial calculation once pricing is loaded (duration + vehicle type already
// have default selections).
loadPolicyPricing();

// A broker request fills the form with what the broker already typed and marks
// whatever it left out, so the employee only types the rest.
prefillFromRequest();

// ---------------------------------------------------------------------------
// Values from a scan or from the Bulins result page
// ---------------------------------------------------------------------------
// The same keys the portal's form is filled with (see src/bulinsFields.js).
// The price is deliberately absent: it is always our own tariff price.
const BULINS_PREFILL_INPUTS = [
  ["CarNumberInput", "CarNumber"],
  ["PolicyNumberInput", "PolicyNumber"],
  ["BlancNumberInput", "BlancNumber"],
  ["DurationInput", "Duration"],
  ["AutoTypeInput", "Otomobil"],
  ["StartDateInput", "StartDate"],
  ["CurrencyInput", "CurrencyType"],
];
const BULINS_PREFILL_KEYS = Object.fromEntries(
  BULINS_PREFILL_INPUTS.map(([id, key]) => [id, key])
);

// The number fields: their value is also read out of the policy PDFs, so a PDF
// that arrives later may correct what the portal record typed in (autoFillNumber
// does that only for values it wrote itself, see applyBulinsResult).
const BULINS_NUMBER_INPUTS = new Set([
  "PolicyNumberInput",
  "CarNumberInput",
  "BlancNumberInput",
]);

// Whether a value has the shape of the field it is meant for. A policy number
// is 8 digits and the blank number 6 digits (the numbers this office issues;
// see numberField.js), so a value read from the wrong place - a sticker/slip
// saved under the policy's name, a portal record that named both numbers the
// same, a VIN under a shared "Полица / Бланка №" label - can never land in
// either number box. (Defined inside the number block so the number tests can
// run the exact same rule.)
function numberValueFitsInput(id, value) {
  if (id === "PolicyNumberInput") return policyNumberLooksRight(value);
  if (id === "BlancNumberInput") return blankNumberLooksRight(value);
  return true;
}

// Every field the worker has typed in since this page loaded. A result from the
// portal replaces what this page wrote into a field itself, never the worker's
// own value. A programmatic write fires no event, so it is never mistaken for
// typing.
const workerTypedInputs = new Set();
for (const input of FormInputArray) {
  if (!input || !input.id) continue;
  const markTyped = () => workerTypedInputs.add(input.id);
  input.addEventListener("input", markTyped);
  input.addEventListener("change", markTyped);
}

/** { inputId: value } for every value we hold - never a price. */
function bulinsPrefillValues(record) {
  const values = {};
  if (!record || typeof record !== "object") return values;
  for (const [id, key] of BULINS_PREFILL_INPUTS) {
    const raw = record[key];
    let text = raw == null ? "" : String(raw).trim();
    // The portal prints a number the way its own layout groups it
    // ("26 170 121", "34 CGR 718"). This form keeps numbers without any
    // whitespace - the PDF reader (extractPolicyNumber/autoFillNumber) strips
    // it too - and refuses to save a policy number that is not exactly 8
    // characters, so a spaced one would look wrong and block Save.
    if (text && BULINS_NUMBER_INPUTS.has(id)) text = stripWhitespace(text);
    if (text) values[id] = text;
  }
  // The same number can never be both. The portal's labels name both numbers at
  // once ("Полица / Бланка №"), so its record could carry one value under both
  // keys - which is how a walk-in form showed the same number in both fields and
  // could then never auto-save. The shape decides which field keeps it: an
  // 8-digit value is the policy, a 6-digit one the blank; the other field stays
  // empty for the worker (or the PDFs) to fill.
  const policy = values.PolicyNumberInput;
  const blanc = values.BlancNumberInput;
  if (policy && blanc && policy === blanc) {
    const policyFits = policyNumberLooksRight(policy);
    const blancFits = blankNumberLooksRight(blanc);
    if (blancFits && !policyFits) {
      delete values.PolicyNumberInput;
    } else {
      delete values.BlancNumberInput;
    }
    logNumbers(
      `portal record gave the same number (${policy}) for the policy and the ` +
        `blank; kept it as ${values.PolicyNumberInput ? "the policy number" : "the blank number"}`
    );
  }
  // A number that does not have the shape of its field is not written at all:
  // the portal record can carry a VIN (17 characters) under a number key when a
  // shared label named both numbers, and it must never reach the form's box.
  for (const [id, value] of Object.entries(values)) {
    if (!BULINS_NUMBER_INPUTS.has(id)) continue;
    if (numberValueFitsInput(id, value)) continue;
    logNumbers(
      `${id} "${stripWhitespace(value)}" from the portal does not fit the field; not prefilled`
    );
    delete values[id];
  }
  return values;
}

// The numbers a portal record carried that were left out because they do not
// fit their box (a VIN under a shared "Полица / Бланка №" label, the other
// number's value). Reported to the worker, never silently dropped.
function bulinsRejectedNumbers(record) {
  const out = [];
  if (!record || typeof record !== "object") return out;
  for (const [id, key] of BULINS_PREFILL_INPUTS) {
    if (!BULINS_NUMBER_INPUTS.has(id)) continue;
    const raw = record[key];
    const text = stripWhitespace(raw == null ? "" : String(raw).trim());
    if (!text) continue;
    if (numberValueFitsInput(id, text)) continue;
    out.push({ id, value: text });
  }
  return out;
}

// Write one value the way the portal writes into its own form: a <select> only
// takes a value when it really offers it, and a date field only takes
// YYYY-MM-DD, so a portal date written as dd.mm.yyyy is converted (never left to
// empty the field). True when the value is now in the field.
function writeBulinsValue(input, value) {
  if (!input) return false;
  if (input.tagName === "SELECT") {
    const option = Array.from(input.options).find(
      (item) => item.value.toLowerCase() === String(value).toLowerCase()
    );
    if (!option) return false; // the form does not offer it: nothing to type
    input.value = option.value;
    return true;
  }
  if (input.type === "date") {
    const text = String(value || "").trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
      input.value = text;
      return true;
    }
    const parts = text.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/);
    if (!parts) return false;
    const pad = (n) => String(n).padStart(2, "0");
    input.value = `${parts[3]}-${pad(parts[2])}-${pad(parts[1])}`;
    return true;
  }
  if (input.type === "number") {
    // A number field refuses anything but digits: spaces in a portal value would
    // empty it, so they are removed first.
    const digits = stripWhitespace(value);
    if (!digits) return false;
    input.value = digits;
    return true;
  }
  input.value = value;
  return true;
}

// Type what we already know into the form. Only a field that is still empty is
// filled, so whatever the worker typed (or the broker sent) always wins. A value
// that does not look like its field is outlined in orange, exactly as on the
// portal, and the outline goes away with the first keystroke.
function applyBulinsPrefill(record, suspicious = []) {
  const values = bulinsPrefillValues(record);
  reportRejectedBulinsNumbers(record);
  for (const [id, value] of Object.entries(values)) {
    const input = document.getElementById(id);
    if (!input) continue;
    if (String(input.value || "").trim()) continue;
    if (!writeBulinsValue(input, value)) continue;
    if (suspicious.includes(BULINS_PREFILL_KEYS[id])) markScanSuspect(input);
    // The numbers the policy was printed with also sit in the two PDFs, and
    // those are authoritative: mark a prefilled number as "ours" so a PDF value
    // read a moment later may correct it (autoFillNumber only overwrites what
    // it wrote itself).
    if (BULINS_NUMBER_INPUTS.has(id)) {
      autoFilledNumbers.set(id, stripWhitespace(input.value));
      markNumberIfItDoesNotFit(input, id);
    }
  }
  if (typeof autofillPrice === "function") autofillPrice();
  scheduleDraftSave();
}

// What the portal produced during a visit that was started FROM this form (the
// header's "Bulins →" button, or the email picker). It is the result of the
// policy that is being printed right now, so it replaces a value this page put
// there itself - the first visit's numbers included - while anything the worker
// typed on this page is kept.
function applyBulinsResult(record) {
  const values = bulinsPrefillValues(record);
  reportRejectedBulinsNumbers(record);
  for (const [id, value] of Object.entries(values)) {
    const input = document.getElementById(id);
    if (!input) continue;
    if (workerTypedInputs.has(id)) continue; // the worker's own value stays
    // The policy number printed on the issued policy PDF is the one Bulins
    // registered the policy under. A number read off a portal page is never
    // better than it - the portal's "Номер на полица" box on its reports/list
    // page is a search filter and has carried the next 26-series number for a
    // policy registered in the 27 series - so a PDF's number is kept.
    if (id === "PolicyNumberInput" && policyNumberFromPdf) {
      logNumbers(
        `${id} "${stripWhitespace(value)}" from the portal was not used; ` +
          "the policy PDF's number stays"
      );
      continue;
    }
    // A portal number that does not fit its field is a mis-read label, not a
    // correction: the value already there (a PDF's, or the worker's) is kept and
    // the mismatch is written to the log.
    if (BULINS_NUMBER_INPUTS.has(id) && !numberValueFitsInput(id, value)) {
      logNumbers(
        `${id} "${stripWhitespace(value)}" from the portal does not fit the field; ` +
          "kept the form's value"
      );
      continue;
    }
    if (!writeBulinsValue(input, value)) continue;
    // The value was just replaced: an outline left by an earlier (wrong) value
    // no longer describes it.
    const field = input.closest ? input.closest(".field") : null;
    if (field) field.classList.remove("scan-suspect");
    // The numbers a policy was printed with are also in the policy PDFs: a value
    // read out of a PDF may correct this one, as it may correct its own.
    if (BULINS_NUMBER_INPUTS.has(id)) {
      autoFilledNumbers.set(id, stripWhitespace(input.value));
    }
  }
  if (typeof autofillPrice === "function") autofillPrice();
  scheduleDraftSave();
}

// An orange outline on one field: "check this value". Not a filled background,
// and never on a value that looks right.
function markScanSuspect(input) {
  const field = input.closest ? input.closest(".field") : null;
  if (!field) return;
  if (field.classList.contains("scan-suspect")) return;
  field.classList.add("scan-suspect");
  const clear = () => field.classList.remove("scan-suspect");
  input.addEventListener("input", clear);
  input.addEventListener("change", clear);
}

// A number that came from the portal but does not fit its field (a 6-digit
// policy, a blank of 8 characters) is kept - so the worker sees what the portal
// produced - and outlined like any other value that needs checking.
function markNumberIfItDoesNotFit(input, id) {
  if (!BULINS_NUMBER_INPUTS.has(id)) return;
  if (numberValueFitsInput(id, input.value)) return;
  const key = BULINS_PREFILL_KEYS[id];
  if (key && !bulinsSuspectKeys.includes(key)) bulinsSuspectKeys.push(key);
  markScanSuspect(input);
  logNumbers(
    `${id} "${stripWhitespace(input.value)}" from the portal does not fit the field`
  );
}

// ---------------------------------------------------------------------------
// The Bulins visit's errors
// ---------------------------------------------------------------------------
// Every Bulins error the main process caught (the portal's own .NET page, a
// page that did not load, a PDF that did not download, a number that did not
// fit its box, a policy the portal saved without a policy number) reaches this
// page: the portal covers the form, so the same list is shown here (above the
// Save button) and saving a policy with one of them unresolved asks for
// confirmation first. The list lives in the main process for the visit and in
// the hand-off (`bulinsPrefill.errors`) once it closes.
const bulinsErrors = new Map();
// Set when the Bulins site confirmed the policy was saved: a save without a
// policy number then means the site gave none (see reportMissingPolicyNumberIfIssued).
let bulinsIssuedSeen = false;

function bulinsErrorKey(entry) {
  if (entry && entry.id) return String(entry.id);
  return `${(entry && entry.kind) || "error"}|${(entry && entry.message) || ""}`;
}

/** Add or update one error from the main process / the visit's hand-off. */
function rememberBulinsError(entry) {
  if (!entry || typeof entry !== "object") return false;
  const message = String(entry.message == null ? "" : entry.message).trim();
  if (!message) return false;
  const id = bulinsErrorKey(entry);
  const previous = bulinsErrors.get(id) || null;
  bulinsErrors.set(id, {
    id,
    at: String(entry.at || (previous && previous.at) || ""),
    kind: String(entry.kind || (previous && previous.kind) || "error"),
    message,
    detail: String(entry.detail || (previous && previous.detail) || ""),
    // A dismissal is final for that error: the main process keeps sending its
    // list without a local dismissal, so it must not bring the error back.
    resolved: entry.resolved === true || Boolean(previous && previous.resolved),
  });
  return true;
}

/** Replace the visit's list with the one the main process just sent. */
function applyBulinsErrorList(list) {
  if (!Array.isArray(list)) return;
  let changed = false;
  for (const entry of list) {
    if (rememberBulinsError(entry)) changed = true;
  }
  if (!changed) return;
  renderBulinsErrorPanel();
  maybeResolveBulinsNumberErrors();
}

/** The errors still unresolved: the save confirmation asks about these. */
function unresolvedBulinsErrors() {
  return [...bulinsErrors.values()].filter((entry) => !entry.resolved);
}

function dismissBulinsError(id) {
  const entry = bulinsErrors.get(String(id || ""));
  if (!entry) return;
  entry.resolved = true;
  renderBulinsErrorPanel();
}

// An error this form caught itself about the visit (the saved policy has no
// policy number): kept locally and reported to the main process so the portal
// page's error box shows it too while the portal is open.
function reportBulinsError(kind, message, detail = "") {
  const kindText = String(kind || "error");
  const text = String(message || "").trim();
  if (!text) return null;
  // The same error reported again (a re-close, a re-render) keeps its entry.
  const existing = [...bulinsErrors.values()].find(
    (item) => item.kind === kindText && item.message === text
  );
  if (existing) {
    if (detail && !existing.detail) existing.detail = String(detail);
    renderBulinsErrorPanel();
    return existing;
  }
  const entry = {
    id: `form-${kindText}-${Date.now()}`,
    at: new Date().toISOString(),
    kind: kindText,
    message: text,
    detail: String(detail || ""),
    resolved: false,
  };
  rememberBulinsError(entry);
  renderBulinsErrorPanel();
  try {
    if (window.bridge && typeof window.bridge.BulinsReportError === "function") {
      window.bridge.BulinsReportError({
        kind: entry.kind,
        message: entry.message,
        detail: entry.detail,
      });
    }
  } catch (err) {
    // The list on this page already has it.
  }
  return entry;
}

// The portal record carried a number that does not fit its field (a VIN under a
// shared "Полица / Бланка №" label, a blanc in the policy box): it was not
// prefilled, and the worker is told so they type it instead of saving it in
// the wrong box.
function reportRejectedBulinsNumbers(record) {
  for (const { id, value } of bulinsRejectedNumbers(record)) {
    const isPolicy = id === "PolicyNumberInput";
    const what = isPolicy ? "the policy number" : "the blank number";
    const shown = String(value).slice(0, 40);
    const looksLikeVin = /^[A-HJ-NPR-Z0-9]{17}$/i.test(
      String(value).replace(/[\s-]+/g, "")
    );
    const message = looksLikeVin
      ? `The value "${shown}" looks like a VIN and was not put into ${what}.`
      : `${isPolicy ? "The policy number" : "The blank number"} "${shown}" does not look like a ${
          isPolicy ? "policy number (8 digits)" : "blank number (6 digits)"
        } and was not put into the form.`;
    reportBulinsError(
      "number",
      message,
      `${id}=${value}${record && record.CarNumber ? ` · car=${record.CarNumber}` : ""}`
    );
  }
}

function bulinsErrorPanelNode() {
  if (!InsuranceForm) return null;
  let panel = document.getElementById("BulinsErrorPanel");
  if (panel) return panel;
  panel = el("section", null, {
    id: "BulinsErrorPanel",
    class: "bulins-errors hidden",
  });
  if (DisplayMsg && DisplayMsg.parentNode === InsuranceForm) {
    InsuranceForm.insertBefore(panel, DisplayMsg.nextSibling);
  } else {
    InsuranceForm.appendChild(panel);
  }
  return panel;
}

function renderBulinsErrorPanel() {
  const panel = bulinsErrorPanelNode();
  if (!panel) return;
  const list = unresolvedBulinsErrors();
  panel.classList.toggle("hidden", list.length === 0);
  if (!list.length) {
    panel.replaceChildren();
    delete panel.dataset.signature;
    return;
  }
  const signature = list.map((entry) => entry.id).join("|");
  if (panel.dataset.signature === signature) return;
  panel.dataset.signature = signature;
  panel.replaceChildren();
  panel.appendChild(el("h3", t("bulins.errorsTitle")));
  panel.appendChild(el("p", t("bulins.errorHint"), { class: "muted" }));
  for (const entry of list) {
    const row = el("div", null, { class: "bulins-error-row", role: "alert" });
    const text = el("div", null, { class: "bulins-error-text" });
    text.appendChild(el("span", entry.message));
    if (entry.detail) {
      text.appendChild(el("div", entry.detail, { class: "bulins-error-detail" }));
    }
    const when = entry.at ? ` · ${formatDateTime(entry.at)}` : "";
    text.appendChild(
      el("div", `${entry.kind}${when}`, { class: "bulins-error-meta" })
    );
    row.appendChild(text);
    const actions = el("div", null, { class: "bulins-error-actions" });
    const copyBtn = el("button", t("bulins.errorCopy"), {
      type: "button",
      class: "secondary small",
    });
    copyBtn.addEventListener("click", () => {
      const payload = [entry.message, entry.detail, entry.kind, entry.at]
        .filter(Boolean)
        .join("\n");
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(payload).then(
          () => {
            copyBtn.textContent = t("bulins.errorCopied");
            setTimeout(() => {
              copyBtn.textContent = t("bulins.errorCopy");
            }, 1200);
          },
          () => {}
        );
      }
    });
    const dismissBtn = el("button", t("bulins.errorDismiss"), {
      type: "button",
      class: "secondary small",
    });
    dismissBtn.addEventListener("click", () => dismissBulinsError(entry.id));
    actions.appendChild(copyBtn);
    actions.appendChild(dismissBtn);
    row.appendChild(actions);
    panel.appendChild(row);
  }
}

// A number error goes away by itself once the three numbers are in the form in
// their own shapes: the cause the worker was warned about is fixed.
function maybeResolveBulinsNumberErrors() {
  const errors = [...bulinsErrors.values()].filter(
    (entry) =>
      !entry.resolved && (entry.kind === "number" || entry.kind === "policy-number")
  );
  if (!errors.length) return;
  const policy = document.getElementById("PolicyNumberInput");
  const blanc = document.getElementById("BlancNumberInput");
  const car = document.getElementById("CarNumberInput");
  const policyOk = policyNumberLooksRight(policy ? policy.value : "");
  const numbersOk =
    policyOk &&
    Boolean(car && String(car.value || "").trim()) &&
    blankNumberLooksRight(blanc ? blanc.value : "");
  let changed = false;
  for (const entry of errors) {
    if (entry.kind === "policy-number") {
      if (!policyOk) continue;
      entry.resolved = true;
      changed = true;
      continue;
    }
    if (!numbersOk) continue;
    entry.resolved = true;
    changed = true;
  }
  if (changed) renderBulinsErrorPanel();
}

// ---------------------------------------------------------------------------
// Switching back to Bulins
// ---------------------------------------------------------------------------
// The dashboard loads this form after the portal closes, with what the portal
// produced. Going on with the portal then meant leaving the form, going back to
// the dashboard and clicking the card again - and an email card cannot be
// clicked twice, it is already claimed. The header's "Bulins →" button opens the
// portal again over this page, for the same email, request or walk-in, with the
// values the form holds typed into the portal's empty fields, so the two can be
// used in turn.

// What the portal already knows from the steps before this form (a scan, a
// broker request, its own result page of an earlier visit), kept up to date with
// every visit. The form's own values are laid on top when it opens again.
let bulinsKnownFields = {};
if (BulinsPrefill) {
  const source = BulinsPrefill.fields || BulinsPrefill;
  if (source && typeof source === "object") bulinsKnownFields = { ...source };
}

// Keys whose value does not look like what its field expects: outlined in
// orange on the portal, exactly as the scan had them.
let bulinsSuspectKeys = Array.isArray(BulinsPrefill && BulinsPrefill.suspicious)
  ? [...BulinsPrefill.suspicious]
  : [];

// The panel's rows, in the worker's language. The keys are the portal's own
// (see src/bulinsFields.js); the labels are the ones the request form uses.
const BULINS_HINT_LABELS = {
  CarNumber: "requests.fields.carNumber",
  PolicyNumber: "requests.fields.policyNumber",
  BlancNumber: "requests.fields.blancNumber",
  Duration: "requests.fields.duration",
  Otomobil: "requests.fields.vehicleType",
  StartDate: "requests.fields.startDate",
  CurrencyType: "requests.fields.currency",
  OwnerName: "requests.fields.clientName",
  OwnerAddress: "requests.fields.address",
  Vin: "requests.fields.chassisNumber",
  Make: "requests.fields.carBrand",
  OtherMark: "requests.fields.carBrandOther",
  Model: "requests.fields.carModel",
  OtherModel: "requests.fields.carModelOther",
  Country: "requests.fields.country",
  Colour: "requests.fields.color",
  EngineNumber: "bulinsField.engineNumber",
  ModelYear: "bulinsField.modelYear",
  RegistrationDate: "bulinsField.registrationDate",
  RegistrationNumber: "bulinsField.registrationNumber",
  VehicleClass: "bulinsField.vehicleClass",
  Fuel: "bulinsField.fuel",
  Purpose: "bulinsField.purpose",
  EngineCapacity: "bulinsField.engineCapacity",
  Power: "bulinsField.power",
  VehicleTypeVolume: "requests.fields.vehicleTypeVolume",
  Coupe: "requests.fields.coupe",
  VehicleKind: "requests.fields.vehicleKind",
  Seats: "requests.fields.seats",
  Doors: "requests.fields.doors",
  Alarm: "requests.fields.alarm",
  Mode: "requests.fields.mode",
};

// What this page held when it was set up: a select still on its starting choice
// is not typed into the portal over what the portal already knows (its options
// are written in another language, so "1 месец" never matches "1 AY").
let bulinsBaseline = null;
let bulinsSwitchReady = false;
let bulinsSwitchBusy = false;

// Keep the newest values a visit produced, so the next visit starts from them.
function bulinsRememberRecord(record) {
  if (!record || typeof record !== "object") return;
  for (const [key, value] of Object.entries(record)) {
    const text = value == null ? "" : String(value).trim();
    if (text) bulinsKnownFields[key] = text;
  }
}

/** { portalKey: value } for what the form holds right now. */
function bulinsFormValues() {
  const values = {};
  for (const [id, key] of BULINS_PREFILL_INPUTS) {
    const input = document.getElementById(id);
    if (!input) continue;
    const text = String(input.value || "").trim();
    if (text) values[key] = text;
  }
  return values;
}

// The values the portal's form is filled with on the next visit: everything the
// flow knows, plus what the worker has typed here since the form was set up.
function bulinsSwitchFields() {
  const fields = { ...bulinsKnownFields };
  for (const [key, value] of Object.entries(bulinsFormValues())) {
    if (bulinsBaseline && bulinsBaseline[key] === value) continue;
    fields[key] = value;
  }
  return fields;
}

// The rows of the portal's info panel: the values that will be typed there.
function bulinsHintRows(fields) {
  const rows = [];
  for (const [key, value] of Object.entries(fields)) {
    if (!value) continue;
    const labelKey = BULINS_HINT_LABELS[key];
    rows.push({
      label: labelKey ? t(labelKey) : key,
      value: String(value),
      key,
    });
  }
  return rows;
}

function bulinsSwitchAvailable() {
  // The Settings tab's Bulins switch turns the portal off for this computer; the
  // form then shows no way into it and a save never touches Bulins.
  if (!isBulinsWebFormEnabled()) return false;
  return Boolean(
    window.bridge &&
      (typeof window.bridge.BulinsOpen === "function" ||
        typeof window.bridge.BulinsStart === "function")
  );
}

// Make sure no part of the portal is left over the app. The worker normally
// closes the view before this form can be used, but a view that somehow stayed
// attached must never end up over the dashboard after a save. Closing an
// already-closed controller is a no-op (see BulinsController.close).
async function closeBulinsPortal() {
  if (!window.bridge || typeof window.bridge.BulinsClose !== "function") return;
  try {
    await window.bridge.BulinsClose();
  } catch (err) {
    console.warn("Could not close the Bulins view:", err);
  }
}

// The flow this form belongs to, as the portal needs it. The request id (and
// broker code) keep the lease and the approval on saving; the email keeps the
// claim; a walk-in carries the scan file whose image is deleted on save.
function bulinsSwitchContext() {
  const mode = OpenedFromRequest ? "request" : OpenedFromEmail ? "email" : "walkin";
  const fields = bulinsSwitchFields();
  // A walk-in and an email policy go back to make a NEW policy, so the policy
  // and blanc numbers of the previous visit are not typed into the portal: it
  // issues its own for this one (the server refuses duplicates anyway). A broker
  // request keeps the broker's numbers - they belong to his blanc batch.
  if (mode !== "request") {
    delete fields.PolicyNumber;
    delete fields.BlancNumber;
  }
  const context = {
    mode,
    fields,
    // The flow-info window's own language (it has fallback labels of its own).
    lang: getLang(),
    // Which form/insurance this portal visit belongs to. The same id reopens
    // the page the worker left; a different one starts at the first page.
    visitId: BulinsVisitId,
    // The office's own non-Turk tick survives going back to the portal.
    nonTurk: Boolean(NonTurkInput && NonTurkInput.checked),
    // Cash or Card already chosen in the form, so the saved-page banner starts
    // with the same answer.
    paymentType: CashInput && !CashInput.checked ? "Card" : "Cash",
    // The branch whose tariff the banner prices from.
    branch: localStorage.getItem("branch") || "",
    // A walk-in is priced from the branch grid the form already loaded; an
    // email/request price must never travel to the page.
    pricing:
      mode === "walkin" && policyPricing ? policyPricing : undefined,
    tryPricing:
      mode === "walkin" && tryPricing ? tryPricing : undefined,
    // The same visit continues: the portal values the worker typed before (and
    // the ones only the portal knows) stay usable when this form comes back
    // (see BulinsController.rememberInputs).
    resume: true,
    // A walk-in or an email policy goes back to make a NEW policy, so the
    // previous visit's policy/blanc numbers are not typed back in either (the
    // portal issues its own); a request keeps the broker's numbers.
    suppressRemembered:
      mode === "request" ? [] : ["PolicyNumber", "BlancNumber"],
    suspicious: bulinsSuspectKeys.slice(),
    hint: bulinsHintRows(fields),
    // The panel lists what the form and the earlier steps know, so its title is
    // the neutral one (a broker request keeps its own heading regardless).
    labels: { ...bulinsLabels(), title: t("bulinsScan.infoTitle") },
  };
  if (mode === "request" && PendingRequest && PendingRequest.id != null) {
    context.request = {
      id: PendingRequest.id,
      brokerCode:
        PendingRequest.broker && PendingRequest.broker.code
          ? PendingRequest.broker.code
          : "",
      // The flow-info window's own header/body: the portal covers this form,
      // so the broker's request must stay readable beside the app (see
      // OpenFlowInfoWindow in src/main.js). The rows travel as `hint` above.
      subject: PendingRequest.subject || "",
      brokerName:
        (PendingRequest.broker && PendingRequest.broker.name) || "",
      createdAt: PendingRequest.createdAt
        ? formatDateOnly(PendingRequest.createdAt)
        : "",
      body: requestMessageText(PendingRequest.body) || "",
    };
  }
  if (ScanId) {
    context.scanFile = ScanFile;
    context.scanId = ScanId;
    context.scanFields = BulinsPrefill.scanFields || BulinsPrefill.fields;
    context.translations = BulinsPrefill.translations;
    context.conflicts = BulinsPrefill.conflicts;
    context.warnings = ScanWarnings;
    context.workerFields = [...workerTypedInputs].map((id) => BULINS_PREFILL_KEYS[id]).filter(Boolean);
    for (const id of workerTypedInputs) {
      const key = BULINS_PREFILL_KEYS[id];
      if (key && !document.getElementById(id)?.value) delete context.fields[key];
    }
    context.hint = [];
  }
  if (mode === "email" && PendingEmail) {
    // The same title/latest description the email window shows (the raw body
    // can carry the whole quoted thread).
    const info = emailInfoPayload() || {};
    context.email = {
      messageId: PendingEmail.messageId || null,
      subject: info.title || "",
      from: info.from || "",
      date: info.date || "",
      body: info.body || "",
    };
  }
  return context;
}

// Open the portal again from this page. The view sits over the form, the worker
// types the policy as usual, and "← Insurance" brings the form back with the
// result (see setupBulinsCloseWatcher) - no dashboard in between.
async function openBulinsFromForm() {
  if (ScanId && bulinsIssuedSeen) return;
  if (bulinsSwitchBusy || !bulinsSwitchAvailable()) return;
  bulinsSwitchBusy = true;
  if (BulinsButton) BulinsButton.disabled = true;

  const mode = OpenedFromRequest ? "request" : OpenedFromEmail ? "email" : "walkin";
  const context = bulinsSwitchContext();

  // The visit downloads a fresh set of policy PDFs, and the Desktop watcher has
  // stopped itself once it had the first set (see ScanDesktopPdfsOnce). Start it
  // again for this visit; the form's listeners are already in place.
  restartDesktopPdfWatch();

  // Set before the call: the view can be closed the moment it opens.
  bulinsSwitchOpened = true;
  let started = null;
  try {
    started =
      mode === "email" && PendingEmail
        ? await window.bridge.BulinsStart(context)
        : await window.bridge.BulinsOpen(context);
  } catch (err) {
    started = { ok: false, error: String((err && err.message) || err) };
  }
  bulinsSwitchBusy = false;
  if (BulinsButton) BulinsButton.disabled = false;
  if (!started || !started.ok) {
    bulinsSwitchOpened = false;
    const message =
      translateError((started && started.error) || "") || t("serverError");
    toast(`${t("errorPrefix")}: ${message}`, "error");
  }
}

// Put the button in the header, once. The certificate picker has its own way to
// the portal and hides the form, so the button appears when the form does.
function setupBulinsSwitch() {
  if (!BulinsButton || bulinsSwitchReady || !bulinsSwitchAvailable()) return;
  if (CERTIFICATE_MODE && document.getElementById("CertificatePanel")) return;
  bulinsSwitchReady = true;
  bulinsBaseline = bulinsFormValues();
  BulinsButton.hidden = false;
  BulinsButton.addEventListener("click", () => void openBulinsFromForm());
}

// The Bulins view was opened over this page by the certificate step or by the
// header's "Bulins →" button: when it closes, the picker gives way to the form,
// filled with what the portal produced.
function setupBulinsCloseWatcher() {
  if (!window.bridge || typeof window.bridge.OnBulinsClosed !== "function") return;
  window.bridge.OnBulinsClosed((context = {}) => {
    // The policy is already saved and the page is leaving: the broadcast of our
    // own defensive BulinsClose() must not touch the fields again.
    if (savedAndLeaving) return;
    if (ScanId && context.scanId !== ScanId) return;
    if (ScanId && context.cancelled) {
      clearFormDraft(true);
      window.bridge.LoadNewPage("renderer/WorkPage/WorkPage.html");
      return;
    }
    const fromCertificate = certificateOpened;
    if (!certificateOpened && !bulinsSwitchOpened) return; // another page opened it
    certificateOpened = false;
    bulinsSwitchOpened = false;

    if (fromCertificate) leaveCertificateMode();

    // The result of THIS visit replaces what this page wrote into the fields
    // itself (the earlier visit's numbers included); a value the worker typed
    // stays. It is also kept for the next switch.
    if (ScanId) BulinsPrefill.portalRecord = context.record || {};
    bulinsRememberRecord(context.record || {});
    if (Array.isArray(context.suspicious) && context.suspicious.length) {
      bulinsSuspectKeys = [
        ...new Set([...bulinsSuspectKeys, ...context.suspicious]),
      ];
    }
    applyBulinsResult(context.record || {});
    // The errors the visit ended with travel with the context: listed on the
    // form, and saving asks about the unresolved ones.
    if (Array.isArray(context.errors) && context.errors.length) {
      applyBulinsErrorList(context.errors);
    }
    // The portal said the policy is saved. Whether it gave a policy number is
    // checked when one is needed (the auto-save deadline, or pressing Save): the
    // PDFs may still be on their way here.
    if (context.issued === true) {
      bulinsIssuedSeen = true;
      if (ScanId && BulinsButton) BulinsButton.hidden = true;
    }
    // The worker may have chosen Cash / Card on the portal's saved page. Carry
    // that choice into this form (only a walk-in has the two controls).
    if (
      !OpenedFromEmail &&
      !OpenedFromRequest &&
      (context.paymentType === "Card" || context.paymentType === "Cash")
    ) {
      const card = context.paymentType === "Card";
      if (CashInput) CashInput.checked = !card;
      if (CardFeeInput) CardFeeInput.checked = card;
      onFeeChange();
    }
    // What the portal produced is the worker's input now: keep it across a
    // Back / reopen of this form (see the form draft).
    scheduleDraftSave();

    // Back on the form: it can go to the portal again (the picker has just gone,
    // so the button is set up here).
    setupBulinsSwitch();
  });
}

// The portal confirmed the save, but no 8-digit policy number reached the form:
// the Bulins site does not always give one (the PDF's name can carry no number,
// the result page can be empty). The policy cannot be saved without one, so the
// worker is told exactly that instead of a generic "check the numbers".
function reportMissingPolicyNumberIfIssued(issued) {
  if (!issued) return false;
  const input = document.getElementById("PolicyNumberInput");
  const value = normalizePolicyNumber(input ? input.value : "");
  if (policyNumberLooksRight(value)) return false;
  const already = unresolvedBulinsErrors().some(
    (entry) => entry.kind === "policy-number"
  );
  if (already) return true;
  reportBulinsError("policy-number", t("bulins.noPolicyNumber"), `policy="${value}"`);
  return true;
}

// The visit's error list, live from the main process, plus the errors of the
// hand-off this page opened with. The form's own number boxes clear a number
// error the moment the three numbers are in their shapes.
function setupBulinsErrorWatch() {
  if (Array.isArray(BulinsPrefill && BulinsPrefill.errors)) {
    applyBulinsErrorList(BulinsPrefill.errors);
  }
  if (window.bridge && typeof window.bridge.OnBulinsErrors === "function") {
    window.bridge.OnBulinsErrors((list) => applyBulinsErrorList(list));
  }
  for (const id of ["PolicyNumberInput", "BlancNumberInput", "CarNumberInput"]) {
    const input = document.getElementById(id);
    if (!input) continue;
    input.addEventListener("input", maybeResolveBulinsNumberErrors);
    input.addEventListener("change", maybeResolveBulinsNumberErrors);
  }
  renderBulinsErrorPanel();
}

// ---------------------------------------------------------------------------
// Form helpers
// ---------------------------------------------------------------------------
// The walk-in auto-save hides the form while it works (see setupAutoSave). Every
// validation error goes through setMessage, so that is where a hidden form is
// brought back with the reason the save stopped.
let autoSaveReveal = null;

function revealAutoSaveForm(messageKey) {
  if (typeof autoSaveReveal === "function") autoSaveReveal(messageKey);
}

function setMessage(text, isError) {
  if (!DisplayMsg) return;
  DisplayMsg.textContent = text;
  DisplayMsg.className = isError ? "error" : "success";
  DisplayMsg.style.color = "";
  if (isError) revealAutoSaveForm();
}

function clearForm() {
  for (const el of ClearFormArray) {
    el.value = "";
  }
  DurationInput.value = DurationOptions[1];
  // Walk-ins go back to today's pre-filled date; email forms stay empty
  // (there the date must always be chosen deliberately).
  if (StartDateInput)
    StartDateInput.value = OpenedFromEmail ? "" : todayLocalDate();
  droppedFiles = [];
  renderDroppedFiles();
  if (NonTurkInput) NonTurkInput.checked = false;
  if (CardFeeInput) CardFeeInput.checked = false;
  // No price until the tariffs below are reloaded and recalculated.
  basePrice = null;
  syncCardFeeState();
  removeEmailPaymentOptions();
  setMessage("", false);
  // The email (if any) may have just been completed; reload the matching
  // pricing and recalculate the default price.
  loadPolicyPricing();
  // A cleared kiosk form starts with the next blanc from the printer's stack
  // again (the stack only moves when a policy is really saved).
  prefillBlancFromStack();
}

async function goBack() {
  if (ScanId) {
    if (redirecting || SubmitFormButton.disabled) return;
    if (AUTO_SAVE) revealAutoSaveForm();
    const confirmed = await appConfirm(t(bulinsIssuedSeen ? "scans.issuedPrompt" : "scans.cancelPrompt"), {
      confirmLabel: t(bulinsIssuedSeen ? "add.back" : "scans.cancel"),
      cancelLabel: t("scans.continue"), danger: !bulinsIssuedSeen,
    });
    if (!confirmed || redirecting || SubmitFormButton.disabled) return;
    try {
      const result = bulinsIssuedSeen
        ? await window.bridge.ScansDeferIssued(ScanId, { fields: bulinsFormValues(),
            paymentType: CashInput.checked ? "Cash" : "Card", nonTurk: Boolean(NonTurkInput?.checked) })
        : await window.bridge.ScansDismissPending(ScanId);
      if (!result?.ok) throw new Error("Scan cannot be dismissed");
    } catch (err) {
      setMessage(t("scans.failed"), true);
      return;
    }
    redirecting = true;
    clearFormDraft(true);
    stopDesktopPdfWatch();
    window.bridge.LoadNewPage("renderer/WorkPage/WorkPage.html");
    return;
  }
  // Cancel: return the unread email as a card to every client. Wait for the
  // socket to authenticate, then flush the release frame before navigating.
  await waitForSocketAuth();
  releaseEmail();
  // The request is not being worked on any more: its lease goes back, so the
  // dashboard (and the broker) may offer it again.
  releaseRequestClaim();
  stopDesktopPdfWatch();
  // No portal may be left over the dashboard on the way back either.
  await closeBulinsPortal();
  await new Promise((r) => setTimeout(r, 120));
  clearPendingEmail();
  window.bridge.LoadNewPage("renderer/WorkPage/WorkPage.html");
}

// After a reply the form closes and the worker is taken back to the email
// cards. The email is released (not completed): it stays on the dashboard,
// parked and dimmed as "answered" until the broker's answer arrives as a new
// email, which revives and re-queues the card.
async function closeFormAfterReply() {
  await waitForSocketAuth();
  releaseEmail();
  releaseRequestClaim();
  stopDesktopPdfWatch();
  await new Promise((r) => setTimeout(r, 120));
  clearPendingEmail();
  try {
    localStorage.setItem(
      "flashToast",
      JSON.stringify({ text: t("add.replySent"), type: "success" })
    );
  } catch (err) {
    console.error("Failed to store flash toast:", err);
  }
  window.bridge.LoadNewPage("renderer/WorkPage/WorkPage.html");
}

BackButton.addEventListener("click", goBack);

// Clearing wipes every entered value and attached file, so ask first.
ClearButton.addEventListener("click", async () => {
  const confirmed = await appConfirm(t("add.clearConfirm"), {
    danger: true,
    confirmLabel: t("clear"),
  });
  if (!confirmed) return;
  clearForm();
  // Clear means "forget this form", the draft included.
  clearFormDraft();
});

// Set once a successful save starts navigating back to the dashboard.
let redirecting = false;
// Set when an auto-save's submit handler really starts: a stuck native
// validation (which never fires "submit") must reveal the form instead of
// leaving the panel up for ever.
let autoSaveSubmitStarted = false;
// Set with `redirecting`: a BulinsClosed event (our own defensive close
// included) must not re-apply a portal result over a policy that is saved and
// whose page is on its way out.
let savedAndLeaving = false;

// Random id identifying ONE submission from end to end (the server keeps it in
// insurance.ClientRef). A queued request that is re-sent carries the same value,
// so the server recognises it and answers "already created" instead of reporting
// the worker's own policy as a duplicate blank number.
function newClientRef() {
  try {
    if (window.crypto && typeof window.crypto.randomUUID === "function") {
      return window.crypto.randomUUID();
    }
  } catch {
    // Fall through to the manual form.
  }
  const hex = () => Math.floor(Math.random() * 0x100000000).toString(16);
  return `${hex()}-${hex()}-${hex()}`;
}

// How long Save waits for the server before the policy is left in the outbox
// and the worker is sent on to the next one. The outbox returns earlier as soon
// as an attempt fails outright (no network, server down), so this only bounds
// the wait on a working-but-slow line - the server can legitimately take a
// while (it sends the return email before answering an email policy).
const OUTBOX_WAIT_MS = 20000;

InsuranceForm.addEventListener("submit", async function (e) {
  e.preventDefault();
  if (redirecting) return;
  autoSaveSubmitStarted = true;

  const FormObject = {};
  for (const el of FormInputArray) {
    // Skip inputs removed from the form (the cash / card-fee checkboxes on
    // email policies) — FormInputArray was captured before they were removed.
    if (!el.id || !el.isConnected) continue;
    if (el.type === "checkbox") FormObject[el.id] = el.checked;
    else FormObject[el.id] = el.value;
  }

  // Car number, policy number and blank number are required for every policy
  // - walk-ins and email cards alike. Whitespace alone does not count. The
  // first empty one (in form order) is reported and focused.
  const requiredNumbers = [
    ["CarNumberInput", "add.carNumberRequired"],
    ["PolicyNumberInput", "add.policyNumberRequired"],
    ["BlancNumberInput", "add.blancNumberRequired"],
  ];
  const trimmed = {};
  for (const [id, messageKey] of requiredNumbers) {
    trimmed[id] = FormObject[id] ? String(FormObject[id]).trim() : "";
    if (!trimmed[id]) {
      // The Bulins site said it saved the policy, yet no policy number is here:
      // name that, instead of a bare "required" the worker cannot explain.
      if (id === "PolicyNumberInput" && bulinsIssuedSeen) {
        reportMissingPolicyNumberIfIssued(true);
      }
      setMessage(t(messageKey), true);
      const inputEl = document.getElementById(id);
      if (inputEl) inputEl.focus();
      return;
    }
  }
  const carNumber = trimmed.CarNumberInput;
  // Both numbers are normalized exactly as the server will store them: a
  // trailing space or a zero-width space pasted from an email/PDF would
  // otherwise be sent as a different number (and become a second row).
  const policyNumber = normalizePolicyNumber(trimmed.PolicyNumberInput);
  const blancNumber = normalizePolicyNumber(trimmed.BlancNumberInput);

  // The policy number must be exactly 8 characters and the blank number
  // exactly 6, counted after trimming leading/trailing whitespace. Anything
  // else is reported, the field is focused and the policy is not posted.
  const exactLengths = [
    ["PolicyNumberInput", policyNumber, 8, "add.policyNumberLength"],
    ["BlancNumberInput", blancNumber, 6, "add.blancNumberLength"],
  ];
  for (const [id, value, length, messageKey] of exactLengths) {
    if (String(value).trim().length !== length) {
      if (id === "PolicyNumberInput" && bulinsIssuedSeen) {
        reportMissingPolicyNumberIfIssued(true);
      }
      setMessage(t(messageKey), true);
      const inputEl = document.getElementById(id);
      if (inputEl) inputEl.focus();
      return;
    }
  }

  // Email insurances must have an explicit starting date (walk-ins come
  // pre-filled with today). Show the error and open the calendar so the
  // worker can pick the date right away.
  const startDate = FormObject.StartDateInput
    ? String(FormObject.StartDateInput).trim()
    : "";
  if (OpenedFromEmail && !startDate) {
    setMessage(t("add.startDateRequired"), true);
    if (StartDateInput) {
      StartDateInput.focus();
      openDatePicker(StartDateInput);
    }
    return;
  }

  // The price is never typed - it is the calculated tariff price + fees. While
  // there is none (tariffs still loading, or no tariff for this vehicle type +
  // duration) the policy cannot be saved.
  const totalPrice = currentTotalPrice();
  if (totalPrice === null) {
    setMessage(
      t(pricingLoading ? "add.priceLoading" : "add.priceUnavailable"),
      true
    );
    return;
  }

  // Email card policies are answered with a return email carrying the policy
  // files, so they must not be saved without at least one attached file.
  if (returnEmailEnabled() && droppedFiles.length === 0) {
    const message = t("add.attachmentsRequired");
    console.error("Email policy submit blocked: no attached files");
    setMessage(message, true);
    toast(message, "error");
    if (DropArea) {
      DropArea.classList.add("drop-error");
      DropArea.scrollIntoView({ behavior: "smooth", block: "center" });
      DropArea.focus();
    }
    return;
  }

  // An unresolved Bulins error (the portal's own .NET page, a PDF that did not
  // download, a number the portal gave in the wrong shape, a policy the site
  // saved without a policy number): the worker is asked before saving like
  // this, every time - the question is never answered for them.
  const openBulinsErrors = unresolvedBulinsErrors();
  if (openBulinsErrors.length) {
    const confirmed = await appConfirm(
      fmt(t("bulins.errorConfirm"), { e: openBulinsErrors[0].message }),
      {
        title: t("bulins.errorConfirmTitle"),
        tone: "error",
        confirmLabel: t("bulins.errorSaveAnyway"),
      }
    );
    if (!confirmed) {
      setMessage(openBulinsErrors[0].message, true);
      renderBulinsErrorPanel();
      return;
    }
    logNumbers(
      `saving with ${openBulinsErrors.length} unresolved Bulins error(s): ${openBulinsErrors[0].message}`
    );
  }

  // Nothing is sent until the numbers are known to be free: the blank number is
  // the policy's key on the server, and a policy number already in the list
  // means this sale was recorded once already (or a number was mistyped). The
  // check is best-effort - a server that cannot be asked does not stop the save,
  // because the durable outbox below exists for exactly that case.
  SubmitFormButton.disabled = true;
  let usedNumbers;
  try {
    usedNumbers = await findUsedInsuranceNumbers({ blancNumber, policyNumber });
  } finally {
    SubmitFormButton.disabled = false;
  }
  if (usedNumbers.blanc || usedNumbers.policy) {
    const blancTaken = Boolean(usedNumbers.blanc);
    const message = fmt(
      t(blancTaken ? "add.blancNumberInUse" : "add.policyNumberInUse"),
      { n: blancTaken ? blancNumber : policyNumber }
    );
    setMessage(message, true);
    const inputEl = document.getElementById(
      blancTaken ? "BlancNumberInput" : "PolicyNumberInput"
    );
    if (inputEl) inputEl.focus();
    return;
  }

  // One id for this whole submission: the "create anyway" re-send below keeps
  // the same value, so the server never creates the policy twice.
  const clientRef = newClientRef();

  const payload = {
    // Idempotency key (see newClientRef above).
    ClientRef: clientRef,
    PolicyNumber: policyNumber,
    BlancNumber: blancNumber,
    CarNumber: carNumber,
    Duration: FormObject.DurationInput,
    // The branch is no longer typed on this form. It is selected at login and
    // stored in localStorage, so it is sent along with every created policy.
    Branch: localStorage.getItem("branch") || "",
    Otomobil: FormObject.AutoTypeInput,
    StartDate: FormObject.StartDateInput || "",
    // Calculated, read-only price (tariff + selected fees).
    Price: totalPrice.toFixed(2),
    CurrencyType: FormObject.CurrencyInput,
    // Email policies are paid only from the broker's balance; walk-ins are
    // paid in cash or by card.
    PaymentType: OpenedFromEmail || OpenedFromRequest
      ? "Broker"
      : FormObject.CashInput === true
      ? "Cash"
      : "Card",
    // Informational flag; the non-Turk fee (+5 EUR / +200 TRY) is already
    // included in Price. The non-Turk tax only applies to walk-ins. The card
    // fee (+2) is a bank tax shown only visually during creation and never
    // stored.
    NonTurk:
      !OpenedFromEmail && !OpenedFromRequest && FormObject.NonTurkInput === true,
    CardFee: false,

    // Broker is not typed on this form. When the form was opened from an unread
    // email, the sender's address is sent so the server can resolve the broker.
    EmailFrom: PendingEmail ? PendingEmail.from || "" : "",

    // A broker request is approved by creating its policy: the server marks the
    // request approved in the same transaction and stores the documents below.
    RequestId: PendingRequest ? PendingRequest.id : null,

    // Return-email handling: the original Gmail message ID (when this form was
    // opened from an unread email) and the files dropped by the worker.
    MessageId: PendingEmail ? PendingEmail.messageId || null : null,
    // A walk-in insurance has no broker email to reply to, so the return email
    // must never be sent for it. Email policies always send it.
    DisableReturnEmail: !PendingEmail,
    // Creation time, computed here on the worker's PC in local time and stored
    // by the server as sent.
    CreationDate: localDateTimeNow(),
    // The worker's UTC offset in minutes (east positive, e.g. 180 for UTC+3).
    // Only used by servers that do not read CreationDate yet.
    TzOffset: -new Date().getTimezoneOffset(),
    Attachments: droppedFiles.map((f) => ({
      filename: f.filename,
      mimeType: f.mimeType,
      base64: f.base64,
    })),
  };

  // A broker-linked insurance whose blanc number falls outside the broker's
  // blanc batches is rejected once with a distinct error; the worker is then
  // asked whether to create the policy anyway before it is re-sent with a
  // force flag.
  let forceOutsideBlancBatch = false;
  // A blanc from one of OUR office's batches is not a hard error: it may be used
  // for any broker once the worker confirms it (the server answers
  // BLANC_BELONGS_TO_OFFICE). Another broker's blanc is never confirmable.
  let confirmOfficeBlanc = false;

  for (let attempt = 0; attempt < 3; attempt++) {
    const outbound = { ...payload };
    if (forceOutsideBlancBatch) outbound.ForceOutsideBlancBatch = true;
    if (confirmOfficeBlanc) outbound.ConfirmOfficeBlanc = true;

    SubmitFormButton.disabled = true;
    try {
      // Sent through the durable outbox: with a working connection this waits
      // for the server like a normal request; when the server cannot be reached
      // the policy (with its files) is stored on disk and retried every 5 s in
      // the background, and the worker moves on to the next policy.
      const outcome = await submitWithOutbox(
        {
          path: "/worker/insurances",
          scanId: ScanId || undefined,
          body: JSON.stringify(outbound),
          kind: "insurance",
          label: [outbound.BlancNumber, outbound.CarNumber]
            .filter(Boolean)
            .join(" · "),
          // Only an email policy reserves its Gmail message while its save waits
          // in the outbox; a broker request has no email to reserve.
          messageId: pendingEmailMessageId(),
          // After an attempt that got no answer, the outbox checks whether this
          // policy already exists before re-sending it (no duplicates). The
          // check looks for THIS submission - blank, author, car and policy
          // number - so an older policy of the same worker with the same blank
          // is never mistaken for it, and a number that really belongs to
          // somebody else is still reported as a conflict.
          verify: {
            path: `/insurances?${new URLSearchParams({
              blancNumber: String(outbound.BlancNumber),
              author: getUsername(),
              carNumber: String(outbound.CarNumber),
              policyNumber: String(outbound.PolicyNumber),
            }).toString()}`,
            listKey: "insurances",
            match: {
              BlancNumber: String(outbound.BlancNumber),
              Author: getUsername(),
              CarNumber: String(outbound.CarNumber),
              PolicyNumber: String(outbound.PolicyNumber),
            },
          },
        },
        OUTBOX_WAIT_MS
      );

      if (outcome.status === "failed") {
        // The server answered and rejected it (validation, duplicate, ...):
        // keep the form so the worker can fix it.
        const error = new Error(outcome.error || t("serverError"));
        error.status = outcome.httpStatus;
        error.code = outcome.errorCode || null;
        throw error;
      }

      const queued = outcome.status !== "sent";
      // Only a policy the server has acknowledged may be announced as saved.
      const savedNow = !queued;
      const result = outcome.result || {};

      // The policy is finished - saved, or queued in the outbox and delivered
      // later. The kiosk's policy was printed on one blanc of the stack, so the
      // stack moves one number forward for the next customer; a save that was
      // rejected threw above and never gets here, so its blanc stays next. A
      // worker's own policy carries its own blanc and leaves the stack alone.
      await markPrinterBlancUsed();

      // The insurance is saved even when the return email fails (the server
      // sends it after committing), so report that failure separately.
      const replyError = !queued && result && result.replyError;
      let flash;
      if (queued) {
        console.warn(
          "Insurance queued in the outbox (server unreachable):",
          outcome.error || outcome.status
        );
        // The request is still being sent right now (a slow server, e.g. while
        // it sends the return email): the connection is fine, so do not claim
        // there is none - the worker would re-enter the same policy and get a
        // duplicate error for the one he just created.
        flash = outcome.sending
          ? { text: t("add.stillSaving"), type: "info" }
          : { text: t("outbox.queuedToast"), type: "info" };
      } else if (replyError) {
        console.error("Return email failed after saving insurance:", replyError);
        flash = { text: t("add.replyFailed").replace("{e}", replyError), type: "error" };
      } else {
        flash = { text: t("add.saved"), type: "success" };
      }
      if (!savedNow) toast(flash.text, flash.type);

      // Main retires a queued scan; only acknowledged delivery removes its file.

      // The form is complete (email policy or walk-in): return the worker to the
      // dashboard with the unread email cards. The toast is handed over through
      // localStorage because it would otherwise be lost on navigation; WorkPage
      // shows it once loaded.
      if (OpenedFromEmail) {
        // Delivered: mark the email handled, removing its card everywhere.
        // Queued: keep it reserved; the dashboard keeps the claim alive and
        // completes the email once the outbox delivers the policy.
        leavingEmail = true;
        await waitForSocketAuth();
        if (!queued) {
          const sentNow = completeEmail();
          if (sentNow && outcome.id && outboxAvailable()) {
            window.bridge.OutboxAcknowledge(outcome.id).catch(() => {});
          }
        }
        // Give the socket a moment to flush the "complete_email" frame before
        // the page is unloaded (same approach as goBack()).
        await new Promise((r) => setTimeout(r, 120));
      }
      // The policy IS the answer to the request: its lease is over (the server
      // clears it with the approval too, this just saves the round trip).
      releaseRequestClaim();
      clearPendingEmail();
      // The policy exists (saved or queued): this draft must not come back on
      // another policy. A rejected save keeps it, so the worker can fix it.
      clearFormDraft(true);
      // A saved policy is the end of the flow: it gets the confirmation dialog
      // the worker acknowledges before leaving. A queued one keeps the old
      // hand-over toast for the dashboard (it is not saved yet).
      try {
        if (savedNow && AUTO_SAVE) {
          // The worker completed a walk-in on the portal and asked for the
          // dashboard: the confirmation is the toast the dashboard shows when
          // it loads (no extra click on the way).
          localStorage.setItem(
            "flashToast",
            JSON.stringify({
              text: fmt(t("add.autoSaved"), { n: blancNumber }),
              type: "success",
            })
          );
        } else if (savedNow) {
          localStorage.removeItem("flashToast");
        } else {
          localStorage.setItem("flashToast", JSON.stringify(flash));
        }
      } catch (err) {
        console.error("Failed to store flash toast:", err);
      }

      // Keep Save disabled while the page unloads so it can't be submitted
      // twice, and make sure no portal view survives the save.
      stopDesktopPdfWatch();
      redirecting = true;
      savedAndLeaving = true;
      await closeBulinsPortal();

      if (outcome.status === "auth") {
        // Session expired (401). The policy is safe in the outbox and is sent
        // with the new token right after the worker logs in again.
        toast(t("outbox.authToast"), "error");
        redirectToLogin("sessionExpired");
        return;
      }

      if (savedNow && !AUTO_SAVE) {
        // The server has the row: confirm it before the dashboard appears. A
        // return email that failed is reported in the same dialog - the policy
        // itself IS saved. A dialog that cannot be shown must never keep the
        // worker on a page whose policy is already saved.
        try {
          await appAlert(
            replyError
              ? flash.text
              : fmt(t("add.savedBody"), { n: blancNumber }),
            {
              title: t("add.savedTitle"),
              tone: replyError ? "error" : "success",
            }
          );
        } catch (err) {
          console.error("Could not show the saved dialog:", err);
        }
      }

      window.bridge.LoadNewPage("renderer/WorkPage/WorkPage.html");
      return;
    } catch (error) {
      console.error("Error saving insurance:", error);
      const message =
        translateError(error && error.message ? error.message : "") ||
        t("serverError");

      // The blanc belongs to one of our office's batches (Kap Andreevo /
      // Lesovo). It is not a hard block: ask, then re-send with the office
      // confirmation. A blanc held by another broker never gets here.
      if (
        !confirmOfficeBlanc &&
        error &&
        error.code === BLANC_BELONGS_TO_OFFICE_CODE
      ) {
        setMessage(message, true);
        toast(message, "error");
        const confirmed = await appConfirm(t("add.blancOfficeConfirm"));
        if (!confirmed) {
          return;
        }
        confirmOfficeBlanc = true;
        continue;
      }

      // The blanc number is outside the broker's blanc batches: show the
      // error and ask whether to create the policy anyway.
      if (
        !forceOutsideBlancBatch &&
        error &&
        error.code === BLANC_OUTSIDE_BROKER_BATCHES_CODE
      ) {
        setMessage(message, true);
        toast(message, "error");
        const confirmed = await appConfirm(t("add.blancOutsideBatchesConfirm"));
        if (!confirmed) {
          return;
        }
        forceOutsideBlancBatch = true;
        continue;
      }

      setMessage(message, true);
      toast(message, "error");
      return;
    } finally {
      if (!redirecting) SubmitFormButton.disabled = false;
    }
  }
});

// True while a reply request is in flight (the button stays disabled even if
// the worker keeps typing).
let replySending = false;

// The reply button is only clickable once something has been typed in the
// reply input. Whitespace alone does not count: sendReply rejects it anyway.
// The empty state gets its own class (faded to 0.2 in the CSS) so it looks
// different from the normal disabled "sending" state.
function syncReplyButton() {
  if (!ReplyButton) return;
  const isEmpty = !ReplyInput || !ReplyInput.value.trim();
  ReplyButton.classList.toggle("reply-empty", isEmpty);
  ReplyButton.disabled = isEmpty || replySending;
}

async function sendReply() {
  // A broker request has no message to reply to: the answer goes through the
  // request itself, so the broker sees it on the same card (and it does not
  // depend on any mailbox).
  if (OpenedFromRequest && PendingRequest) {
    const requestText = ReplyInput ? ReplyInput.value.trim() : "";
    if (!requestText) {
      toast(t("add.replyEmpty"), "error");
      return;
    }
    // No confirmation dialog here: answering a request is the ordinary way to
    // work a card (the broker sees it on the same request), unlike an email
    // reply, which leaves the app and is confirmed before it is sent.
    replySending = true;
    syncReplyButton();
    try {
      await api(`/requests/${PendingRequest.id}/reply`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: requestText }),
      });
      toast(t("add.replySent"), "success");
      if (ReplyInput) ReplyInput.value = "";
      // The message is the whole point of the card: go back to the dashboard,
      // exactly like an email reply does, instead of leaving the form open.
      await closeFormAfterReply();
    } catch (err) {
      console.error("Failed to answer the request:", err);
      toast(
        (err && err.message) || t("serverError"),
        "error"
      );
    } finally {
      replySending = false;
      syncReplyButton();
    }
    return;
  }

  try {
    if (!PendingEmail || !PendingEmail.messageId) {
      console.error("Cannot send reply: no pending email");
      toast(t("emailConnUnavailable"), "error");
      return;
    }

    const text = ReplyInput ? ReplyInput.value.trim() : "";
    if (!text) {
      toast(t("add.replyEmpty"), "error");
      return;
    }

    const confirmed = await appConfirm(t("add.replyConfirm"), {
      confirmLabel: t("add.replyButton"),
    });
    if (!confirmed) return;

    replySending = true;
    syncReplyButton();
    await api("/worker/insurances/reply", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        messageId: PendingEmail.messageId,
        bodyText: text,
      }),
    });
    toast(t("add.replySent"), "success");
    if (ReplyInput) ReplyInput.value = "";

    // Remember the employee's answer and mark the conversation as answered.
    // The dashboard reads both after the navigation: the card is dimmed and
    // parked at the bottom right until the broker's answer arrives.
    const key = conversationKey();
    const now = Date.now();
    emailConversationRecord(localStorage, key, {
      id: `employee:${PendingEmail.messageId}:${now}`,
      direction: "employee",
      from: getUsername() || "",
      text,
      at: now,
      source: "employee",
    });
    emailMarkAnswered(localStorage, key, {
      at: now,
      by: getUsername() || "",
      messageIds: conversationMessageIds(),
    });

    // The reply is done: close the form and return to the email cards.
    await closeFormAfterReply();
  } catch (error) {
    reportError("Error sending reply", error, "emailSendFailed");
  } finally {
    replySending = false;
    // Re-evaluates the input: after a successful send it was cleared, so the
    // button goes back to its faded, unclickable state.
    syncReplyButton();
  }
}

if (ReplyButton) ReplyButton.addEventListener("click", sendReply);
if (ReplyInput) ReplyInput.addEventListener("input", syncReplyButton);
syncReplyButton();

// ---------------------------------------------------------------------------
// Worker presence: the form is open, so the base status is "working" (orange).
// Once the worker stops interacting (mouse/keyboard/input) for more than the
// afk threshold, they flip to "afk" (red).
// ---------------------------------------------------------------------------
const PRESENCE_CHECK_MS = 15 * 1000;
let presenceSocket = null;
let presenceStatus = null; // last status sent to the server
let lastActivityAt = Date.now();

function sendPresence(status) {
  // Remember what this page wants the server to know even while the socket is
  // down: the next heartbeat re-sends it as soon as the connection is back.
  presenceStatus = status;
  if (!presenceSocket) return;
  if (typeof presenceSocket.isReady === "function" && !presenceSocket.isReady()) {
    return;
  }
  try {
    presenceSocket.send({ type: "presence", status });
  } catch (err) {
    console.error("Failed to send presence status:", err);
  }
}

function markActivity() {
  lastActivityAt = Date.now();
  if (presenceStatus === "afk") sendPresence("working");
}

function setupPresenceSocket() {
  if (getRole() !== "2") return;
  if (emailSocket) {
    // Reuse emailSocket so the form page maintains a single WebSocket
    // connection for emails, attachments, outbox sync and presence.
    presenceSocket = emailSocket;
  } else {
    presenceSocket = new UnreadEmailSocket({
      auth_ok: () => sendPresence(presenceStatusFor("working", lastActivityAt)),
    });
    presenceSocket.connect();
  }

  trackUserActivity(markActivity);
  if (InsuranceForm) {
    InsuranceForm.addEventListener("input", markActivity);
    InsuranceForm.addEventListener("change", markActivity);
  }
  // Re-send the status on every tick, not only when it changes. The server
  // treats a repeated status as a heartbeat (it only re-broadcasts a real
  // change), so this costs one tiny frame - and it keeps the worker shown as
  // "working" (orange) on the board even when a single update was lost or when
  // an "online" reported by another session of the same worker (a dashboard
  // page, a second PC) arrived after it. Sending only on change left the
  // worker stuck on "online" for the whole time the form was open.
  setInterval(() => {
    sendPresence(presenceStatusFor("working", lastActivityAt));
  }, PRESENCE_CHECK_MS);
}

// ---------------------------------------------------------------------------
// Certificate mode: pick the file, print it, open Bulins
// ---------------------------------------------------------------------------
// The rest of the page - the email, every attachment with its viewer, the reply
// box, a request's file list - is untouched. The attachments THEMSELVES are the
// picker: clicking one selects it (see selectCertificate), and the blue Print
// button that ALREADY lives in the picture viewer prints it, marks it as the
// certificate and opens Bulins. The picker adds no print button of its own.

function setupCertificateMode() {
  if (!CERTIFICATE_MODE) return;
  const layout = document.getElementById("AddInsuranceLayout");
  const form = document.getElementById("InsuranceForm");
  if (!layout || !form) return;

  form.style.display = "none";

  const panel = el("section", null, { id: "CertificatePanel" });
  panel.appendChild(el("h2", t("pickCert.title")));
  panel.appendChild(el("p", t("pickCert.hint"), { class: "muted" }));
  panel.appendChild(el("p", t("pickCert.zoomHint"), { class: "muted" }));
  // While the admin's "Skip printing" switch is on, the blue button does not
  // print: it only opens Bulins with the tapped file as the certificate.
  if (typeof isSkipPrintingEnabled === "function" && isSkipPrintingEnabled()) {
    panel.appendChild(el("p", t("pickCert.skipPrintHint"), { class: "muted" }));
  }

  const actions = el("div", null, { class: "cert-panel-actions" });
  const status = el("p", "", { class: "cert-panel-status muted" });
  // The printer can be out of paper, offline or out of toner: the worker must be
  // able to get on with the policy. The paper copy is then printed by hand.
  const skipBtn = el("button", t("pickCert.openWithoutPrint"), {
    type: "button",
    class: "secondary small",
  });
  // Nothing about Bulins is reachable (no network, the portal is down): the
  // form itself is still there, so the worker can fill it in by hand.
  const fillBtn = el("button", t("pickCert.fillMyself"), {
    type: "button",
    class: "secondary small",
  });
  actions.append(skipBtn, fillBtn);

  // The attachments themselves carry the choice (see selectCertificate); this
  // keeps the panel's status line in step with it. There is deliberately NO
  // print button here: the picture viewer's existing blue Print button is the
  // one that prints, marks the certificate and opens Bulins.
  certificatePanelUpdate = () => {
    status.textContent = certificateChoice
      ? fmt(t("pickCert.selected"), {
          name: certificateChoice.filename || t("email.attachment"),
        })
      : "";
  };

  // Opening Bulins is all this handler does now. Printing already happened in
  // the picture viewer through the blue Print button that was already there
  // (with its print window); printing again here would just be a second print
  // button by another name.
  certificateOpenHandler = async () => {
    status.textContent = t("pickCert.opening");
    let started = null;
    // Set before the call: the view can be closed the moment it opens.
    certificateOpened = true;
    try {
      if (OpenedFromRequest) {
        // A broker request goes back to the portal with the lease and the
        // values this form already holds (see bulinsSwitchContext).
        started = await window.bridge.BulinsOpen(bulinsSwitchContext());
      } else {
        // The certificate itself is never attached: the broker's own paper must
        // not come back to them (only the policy/invoice PDFs do).
        const info = emailInfoPayload() || {};
        started = await window.bridge.BulinsStart({
          mode: "email",
          visitId: BulinsVisitId,
          lang: getLang(),
          nonTurk: Boolean(NonTurkInput && NonTurkInput.checked),
          // The certificate step starts the visit over this same form page;
          // what was typed in the portal before stays usable.
          resume: true,
          // This visit issues a new policy: never type the earlier policy's
          // numbers back into the portal.
          suppressRemembered: ["PolicyNumber", "BlancNumber"],
          email: {
            messageId: PendingEmail.messageId || null,
            subject: info.title || "",
            from: info.from || "",
            date: info.date || "",
            body: info.body || "",
          },
          labels: bulinsLabels(),
        });
      }
    } catch (err) {
      started = { ok: false, error: String((err && err.message) || err) };
    }
    if (!started || !started.ok) {
      certificateOpened = false;
      status.textContent = (started && started.error) || t("serverError");
      return;
    }

    // The view is over this page; closing it brings the form back with what the
    // portal produced (see setupBulinsCloseWatcher). The claim/lease stays.
    status.textContent = "";
    // The certificate stays readable while the portal covers this page: its
    // details are typed into the site from it. Opened only after the portal
    // really opened, so a failed visit leaves no stray window behind.
    const picture = certificatePicture;
    certificatePicture = "";
    showCertificateWindow(certificateWindowPayload(certificateChoice, picture));
  };

  skipBtn.addEventListener("click", () => {
    if (certificateOpenHandler) void certificateOpenHandler();
  });
  fillBtn.addEventListener("click", () => {
    leaveCertificateMode();
    // The form is what the worker fills in now; the header button is still the
    // way back to the portal if it starts working.
    setupBulinsSwitch();
  });

  panel.append(actions, status);
  layout.insertBefore(panel, form);
  // A choice made before the panel was built, or restored after a re-render,
  // is already on the attachments.
  applyCertificateMarks();
  certificatePanelUpdate();
}

// The certificate picker gives way to the form: the worker fills it in (the
// portal could not be opened, or it has just been closed).
function leaveCertificateMode() {
  const wasPicking = certificatePicking;
  // From now on the same attachments behave as ordinary files again (their own
  // Print button, no certificate marks). The panel goes away and the side panel
  // is rebuilt, so the buttons match the new mode.
  certificatePicking = false;
  certificateChoice = null;
  certificateConfirmedKey = null;
  certificatePanelUpdate = null;
  certificateOpenHandler = null;
  const panel = document.getElementById("CertificatePanel");
  if (panel) panel.remove();
  const form = document.getElementById("InsuranceForm");
  if (form) form.style.display = "";
  if (wasPicking) {
    renderEmailSide();
    requestEmailAttachments();
  }
}

// The injected panel's own words, in the worker's language.
// ---------------------------------------------------------------------------
// Walk-in auto-save
// ---------------------------------------------------------------------------
// The portal's saved page has one explicit exit: "Mark as completed", enabled
// only once both PDFs are downloaded. The dashboard then opens this page with
// AUTO_SAVE set, and the policy is saved here with the tariff price and cash -
// no form for the worker to fill in.
//
// The save only runs when everything it needs is KNOWN: the two numbers out of
// the PDFs, the contract's start day, duration and vehicle type out of the
// portal, and a tariff for them. If any of that is missing, the pre-filled
// form is shown with the reason instead - never a guessed price.
function setupAutoSave() {
  if (!AUTO_SAVE || OpenedFromEmail || OpenedFromRequest) return;
  const layout = document.getElementById("AddInsuranceLayout");
  const form = document.getElementById("InsuranceForm");
  if (!layout || !form) return;

  form.style.display = "none";

  const panel = el("section", null, {
    id: "AutoSavePanel",
    class: "auto-save-panel",
  });
  panel.appendChild(el("h2", t("add.autoSaveTitle")));
  const status = el("p", t("add.autoSaveWaitingPdf"), {
    class: "muted auto-save-status",
  });
  panel.appendChild(status);
  const actions = el("div", null, { class: "auto-save-actions" });
  const manual = el("button", t("add.autoSaveManual"), {
    type: "button",
    class: "secondary small",
  });
  actions.appendChild(manual);
  panel.appendChild(actions);
  layout.insertBefore(panel, form);

  let revealed = false;
  autoSaveReveal = (messageKey) => {
    if (revealed) return;
    revealed = true;
    if (panel.parentNode) panel.parentNode.removeChild(panel);
    form.style.display = "";
    // Save was disabled for the auto-submit; a native validation that stopped
    // the submit (or any other reason) must leave the worker a working button.
    if (SubmitFormButton) SubmitFormButton.disabled = false;
    if (messageKey) setMessage(t(messageKey), true);
  };
  // The worker can always stop waiting and finish the policy by hand.
  manual.addEventListener("click", () => revealAutoSaveForm());

  const facts = portalPolicyFacts(BulinsPrefill?.portalRecord || {});
  const deadline = Date.now() + 25000;

  // Put a value into one of the form's own selects. The facts were validated
  // against the same option values, so a missing option means the form changed
  // and the worker should check it.
  const applyOption = (input, value) => {
    if (!input || !value) return false;
    const option = Array.from(input.options || []).find(
      (item) => String(item.value) === String(value)
    );
    if (!option) return false;
    input.value = option.value;
    input.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  };

  const tick = () => {
    if (revealed || redirecting) return;
    if (pdfConflict) { revealAutoSaveForm("scans.mismatch"); return; }
    if (!facts.ok) {
      revealAutoSaveForm("add.autoSaveNoFacts");
      return;
    }

    const policyInput = document.getElementById("PolicyNumberInput");
    const blancInput = document.getElementById("BlancNumberInput");
    const carInput = document.getElementById("CarNumberInput");
    const policyNumber = normalizePolicyNumber(policyInput ? policyInput.value : "");
    const blancNumber = normalizePolicyNumber(blancInput ? blancInput.value : "");
    const carNumber = String(carInput ? carInput.value : "").trim();

    if (policyNumber.length !== 8 || blancNumber.length !== 6 || !carNumber || (ScanId && (!pdfWatchReady || !confirmedPlate))) {
      status.textContent = t("add.autoSaveWaitingPdf");
      if (Date.now() > deadline) {
        // A missing POLICY NUMBER is not "the PDF did not arrive": the Bulins
        // site saved the policy without giving a number. Say exactly that.
        if (!policyNumberLooksRight(policyNumber)) {
          const message = t("bulins.noPolicyNumber");
          reportBulinsError(
            "policy-number",
            message,
            `policy="${policyNumber}" blanc="${blancNumber}" car="${carNumber}"`
          );
          setMessage(message, true);
          return;
        }
        revealAutoSaveForm("add.autoSaveTimeout");
        return;
      }
      setTimeout(tick, 250);
      return;
    }
    if (pricingLoading) {
      status.textContent = t("add.autoSaveWaitingPrice");
      if (Date.now() > deadline) {
        revealAutoSaveForm("add.autoSaveTimeout");
        return;
      }
      setTimeout(tick, 250);
      return;
    }

    // The issued policy's own facts, in the form's values: its first day, its
    // duration and its vehicle type. Cash is the worker's standing default for
    // a walk-in (the form opens with it ticked); the non-Turk tax comes from
    // the tick the worker put on the portal's client page.
    const durationOk = applyOption(DurationInput, facts.durationOption);
    const typeOk = applyOption(AutoTypeInput, facts.autoType);
    applyOption(CurrencyInput, facts.currency);
    if (StartDateInput) StartDateInput.value = facts.startDate;
    // The payment chosen on the portal's saved page, not always cash: the
    // worker may have picked Card there (see the completion banner).
    const paymentType =
      BulinsPrefill && BulinsPrefill.paymentType === "Card" ? "Card" : "Cash";
    if (CashInput) CashInput.checked = paymentType !== "Card";
    if (CardFeeInput) CardFeeInput.checked = paymentType === "Card";
    if (NonTurkInput) {
      NonTurkInput.checked = Boolean(BulinsPrefill && BulinsPrefill.nonTurk === true);
    }
    syncCardFeeState();
    autofillPrice();

    if (!durationOk || !typeOk || currentTotalPrice() === null) {
      revealAutoSaveForm("add.autoSaveNoPrice");
      return;
    }

    // A still-unresolved Bulins error: the "save anyway" question needs the
    // worker's answer, so the auto-save stops and shows the form with the error.
    const openErrors = unresolvedBulinsErrors();
    if (openErrors.length) {
      setMessage(openErrors[0].message, true);
      return;
    }

    status.textContent = t("add.autoSaveSaving");
    SubmitFormButton.disabled = true;
    InsuranceForm.requestSubmit();
    // A native constraint that never fires "submit" (an unexpected required
    // field) leaves the flag false: show the form rather than wait for ever.
    setTimeout(() => {
      if (!revealed && !autoSaveSubmitStarted) {
        revealAutoSaveForm("add.autoSaveTimeout");
      }
    }, 4000);
    // The submit handler navigates on success and calls setMessage (which
    // reveals this form) on every failure. This only catches a save that never
    // reaches either.
    setTimeout(() => {
      if (!revealed && !savedAndLeaving) {
        revealAutoSaveForm("add.autoSaveTimeout");
      }
    }, 30000);
  };
  tick();
}

function bulinsLabels() {
  return {
    ...scanControlLabels(),
    title: t("bulinsScan.title"),
    requestTitle: t("bulinsScan.requestTitle"),
    infoTitle: t("bulinsScan.infoTitle"),
    valuesTitle: t("bulinsScan.valuesTitle"),
    fillAgain: t("bulinsScan.fillAgain"),
    clear: t("bulinsScan.clear"),
    hide: t("bulinsScan.hide"),
    show: t("bulinsScan.show"),
    prev: t("bulinsScan.prev"),
    next: t("bulinsScan.next"),
    saved: t("bulinsScan.saved"),
    complete: t("bulinsScan.complete"),
    completeHint: t("bulinsScan.completeHint"),
    completeReady: t("bulinsScan.completeReady"),
    completeWaiting: t("bulinsScan.completeWaiting"),
    payment: t("paymentType"),
    cash: t("payment.Cash"),
    card: t("payment.Card"),
    charge: t("bulinsScan.charge"),
    chargeUnavailable: t("bulinsScan.chargeUnavailable"),
    cardFee: t("bulinsScan.cardFee"),
    nonTurk: t("add.nonTurk"),
    empty: t("email.emptyBody"),
    from: t("email.from"),
    date: t("email.date"),
  };
}

trimOnPaste(document.getElementById("PolicyNumberInput"));
trimOnPaste(document.getElementById("CarNumberInput"));
trimOnPaste(document.getElementById("BlancNumberInput"));

configureWalkInMode();
renderEmailSide();
// A form opened from a request holds that request's lease for as long as it is
// open: the broker must not rewrite the details under the employee, and the
// dashboard shows the card as being worked on (see startRequestClaim).
startRequestClaim();
setupCertificateMode();
setupBulinsCloseWatcher();
// What the step before this form already knows (a scan, or the portal's own
// result page) goes in only where the field is still empty, so a broker
// request's values always win over it. An email policy never takes it: those
// values belong to another insurance.
if (BulinsPrefill && !OpenedFromEmail) {
  applyBulinsPrefill(
    BulinsPrefill.fields || BulinsPrefill,
    Array.isArray(BulinsPrefill.suspicious) ? BulinsPrefill.suspicious : []
  );
  // The office's non-Turk tick from the portal's client page. It changes the
  // price (+5 € / +200 TRY), so the total is recalculated.
  if (!OpenedFromRequest && BulinsPrefill.nonTurk === true && NonTurkInput) {
    NonTurkInput.checked = true;
    onFeeChange();
  }
  // Cash or Card, as chosen on the portal's saved page.
  if (!OpenedFromRequest && BulinsPrefill.paymentType) {
    const card = BulinsPrefill.paymentType === "Card";
    if (CashInput) CashInput.checked = !card;
    if (CardFeeInput) CardFeeInput.checked = card;
    onFeeChange();
  }
}
// With the form filled in, its values are the base of the next portal visit, and
// the header gets the way back to the portal (see setupBulinsSwitch).
setupBulinsSwitch();
// The portal said the policy was saved: remember it, so a save without a policy
// number is reported as the site's own failure.
if (BulinsPrefill && BulinsPrefill.issued === true) bulinsIssuedSeen = true;
if (ScanId) {
  if (bulinsIssuedSeen && BulinsButton) BulinsButton.hidden = true;
  const showScan = el("button", t("scans.show"), { type: "button", class: "secondary small" });
  showScan.addEventListener("click", () => window.bridge.ScansShowWindow({ id: ScanId }));
  BackButton.parentNode.appendChild(showScan);
  if (BulinsPrefill.recovery || bulinsIssuedSeen) {
    const fields = BulinsPrefill.recovery ? BulinsPrefill.fields : BulinsPrefill.portalRecord || {};
    const facts = portalPolicyFacts(fields);
    applyBulinsResult({ ...fields, StartDate: facts.startDate || fields.StartDate,
      Duration: facts.durationOption || fields.Duration, Otomobil: facts.autoType || fields.Otomobil });
  }
}
// The worker's own draft comes back on top of the pre-fills: a value typed
// before a Back/reopen wins over the scan, the portal or the broker's original
// values. It is restored after the baseline above, so a restored field is sent
// to the portal again instead of being taken for the form's starting value.
restoreFormDraft();
pruneFormDrafts();
// The blancs loaded in the kiosk's printer (Settings tab): the next one goes
// into the still-empty blanc-number box of the kiosk's own visit, so its
// auto-save has the blanc without a worker to type it. A portal or PDF number
// that is already there stays, and a worker's policy never takes one.
prefillBlancFromStack();
if (FormDraftKey) {
  InsuranceForm.addEventListener("input", scheduleDraftSave);
  InsuranceForm.addEventListener("change", scheduleDraftSave);
  if (ReplyInput) ReplyInput.addEventListener("input", scheduleDraftSave);
}
setupEmailSocket();
setupPresenceSocket();
startDesktopPdfWatch();
// The Bulins visit's errors: listed on the form, and saving asks about the
// unresolved ones (see setupBulinsErrorWatch).
setupBulinsErrorWatch();
// A walk-in the worker completed on the portal saves itself from this page (no
// form), then goes back to the dashboard.
setupAutoSave();

// A page unload (back button, save, or any other navigation away from the
// form) must never leave the Desktop watcher running in the main process, and
// must give a request's lease back before the page is gone. A browser that drops
// the request anyway is harmless: the lease simply runs out.
window.addEventListener("pagehide", () => {
  // A keystroke still waiting for its debounce must not be lost on the way out.
  if (draftSaveTimer) {
    clearTimeout(draftSaveTimer);
    draftSaveTimer = null;
  }
  persistFormDraft();
  stopDesktopPdfWatch();
  releaseRequestClaim();
  // A page that goes away must not leave the portal over the next one.
  void closeBulinsPortal();
});
