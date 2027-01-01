"use strict";

const Content = document.getElementById("Content");
const Nav = document.getElementById("Nav");
const HeaderTitle = document.getElementById("HeaderTitle");
const HeaderSub = document.getElementById("HeaderSub");
const LogoutButton = document.getElementById("LogoutButton");
const LangButton = document.getElementById("LangButton");
const PresenceWidget = document.getElementById("PresenceWidget");
const ModalBackdrop = document.getElementById("ModalBackdrop");
const Modal = document.getElementById("Modal");
const ModalTitle = document.getElementById("ModalTitle");
const ModalBody = document.getElementById("ModalBody");
const ModalClose = document.getElementById("ModalClose");

const userRole = getRole();
const username = getUsername();

if (!requireLogin()) {
  throw new Error("Not logged in");
}

// ---------------------------------------------------------------------------
// Unread email cards (admins and workers)
// ---------------------------------------------------------------------------
const emailCards = new Map(); // thread key -> { emails, email (newest), node }
let emailSocket = null;
let pendingClaimEmail = null;

// Re-reads whichever broker view is on screen (the Brokers table or one broker's
// balance history). Set by those views, cleared by the marker element: a push
// from the server only refreshes when that view is still the visible one.
let refreshActiveBrokersView = null;

// What the worker typed into the search bar of the email card tab. Kept here
// (not in the DOM) so a re-render - a new email arriving, a card being
// completed - keeps the filter and the field's text.
let emailSearchQuery = "";

// The emails the server handled today (completed, dismissed or read outside the
// app). They are read-only and only shown while the worker searches: a lookup,
// not part of the queue (see emailArchive.js). Refreshed with every list_emails
// answer, and seeded from the copy this PC cached last time so the search
// answers the moment the app opens - before the socket has answered.
let archivedEmails = emailArchiveCacheLoad(localStorage);

// Typing in the search field asks the server for a fresh archive, but only once
// per short pause instead of once per keystroke.
let archiveRefreshTimer = null;
const ARCHIVE_REFRESH_DELAY_MS = 400;
function scheduleEmailListRefresh() {
  if (archiveRefreshTimer) return;
  archiveRefreshTimer = setTimeout(() => {
    archiveRefreshTimer = null;
    fetchUnreadEmails();
    // Today's decided broker requests are a lookup too: read them again, so a
    // request decided on another PC can be found by this search (see
    // requestsArchive.js).
    void loadBrokerRequests();
  }, ARCHIVE_REFRESH_DELAY_MS);
}

// Sender address -> broker code (the ID shown in the brokers table). The
// broker list endpoint includes every broker's Code and email addresses, and
// workers are allowed to read it, so the card can show the code without a new
// server field. Loaded once per dashboard; cards already on screen are
// refreshed when it arrives.
let brokerCodeByAddress = new Map();

function brokerCodeForEmail(email) {
  if (!email) return "";
  const direct = String(email.brokerCode ?? email.BrokerCode ?? "").trim();
  if (direct) return direct;
  const address = emailSenderAddress(email.from);
  return address ? brokerCodeByAddress.get(address) || "" : "";
}

async function loadBrokerCodes() {
  // Admins get the same email cards as workers, so they need the broker code
  // chip too. Both roles may read the broker list.
  if (userRole !== "1" && userRole !== "2") return;
  try {
    const data = await api("/brokers");
    const map = new Map();
    for (const broker of (data && data.brokers) || []) {
      const code = String(
        (broker && (broker.Code ?? broker.code)) || ""
      ).trim();
      if (!code) continue;
      for (const address of (broker && (broker.emails || broker.Emails)) || []) {
        const sender = emailSenderAddress(address);
        if (sender) map.set(sender, code);
      }
    }
    brokerCodeByAddress = map;
    // The cards may already be rendered (emails arrive before this request
    // answers): refresh their broker-code chips in place. Re-rendering also
    // gives the archive cards (rebuilt on every render) their chips.
    for (const entry of emailCards.values()) applyEmailCardLabels(entry);
    renderEmailCardsIfVisible();
  } catch (err) {
    console.warn("Failed to load broker codes:", err);
  }
}

// The Bulins border-insurance web form (see ../bulins.js and SetupBulins in
// main.js) replaces the in-app typing step: opening an email or pressing
// "+ Add insurance" shows the Bulins site in a WebContentsView over the
// dashboard, and the form underneath only *saves* what the portal produced (it
// is the save that creates the insurance, answers the email and approves a
// broker request). The Settings tab turns it off per computer (see
// settingsView; common.js keeps the setting in localStorage, so the
// form page reads the same answer). Off: every flow opens the in-app form
// directly and saving never enters anything into Bulins.
function bulinsWebFormEnabled() {
  return isBulinsWebFormEnabled();
}

// The admin's "Skip printing" switch (Settings tab, see skipPrintingSettingsCard
// and syncSkipPrinting below): while it is on the app skips the printing steps
// it normally does by itself. common.js mirrors main's answer in localStorage so
// the form page reads the same answer synchronously.
function skipPrintingEnabled() {
  return isSkipPrintingEnabled();
}

function emailTitle(email) {
  return email.subject || email.from || t("email.noSubject");
}

// A card is one conversation: the original request plus every reply to it.
// Only the newest email is shown (it normally quotes the earlier ones) and it
// is the message claimed when the card is opened; the card's badge counts the
// replies. The server sends Gmail's threadId with every email, so replies group
// reliably even when their subject was edited.
function findEmailCardByMessageId(messageId) {
  if (!messageId) return null;
  for (const entry of emailCards.values()) {
    if (entry.emails.some((email) => email.messageId === messageId)) {
      return entry;
    }
  }
  return null;
}

// The card an email belongs to. The thread id is preferred; the subject/sender
// key is only a fallback for emails restored without one. Two different Gmail
// threads that happen to share a subject must stay separate, so the fallback
// never pairs two emails that both carry a thread id.
function findEmailCardFor(email) {
  const direct = emailCards.get(emailThreadKey(email));
  if (direct) return direct;
  const subjectKey = emailSubjectKey(email);
  if (!subjectKey) return null;
  const threadId = String((email && email.threadId) || "").trim();
  for (const entry of emailCards.values()) {
    if (threadId && entry.threadId) continue;
    if (entry.subjectKey === subjectKey) return entry;
  }
  return null;
}

// When the email was sent, used to keep a conversation oldest -> newest.
// Falls back to when this PC first saw it when the date header is unusable.
function emailSentMs(email) {
  const parsed = Date.parse((email && email.date) || "");
  if (Number.isFinite(parsed)) return parsed;
  return emailFirstSeenMs(localStorage, email.messageId);
}

function emailThreadIdOf(emails) {
  for (const email of emails) {
    const threadId = String((email && email.threadId) || "").trim();
    if (threadId) return threadId;
  }
  return "";
}

function replyCountLabel(count) {
  return count === 1
    ? t("email.replyCountOne")
    : t("email.replyCount").replace("{n}", count);
}

// Badge text for the current language, built from the values cached on the
// entry so it can be re-translated without splitting an email body again.
function emailCardBadgeText(entry) {
  if (entry.answeredAt) {
    return entry.replyCount > 0
      ? `${t("email.answered")} · ${replyCountLabel(entry.replyCount)}`
      : t("email.answered");
  }
  if (entry.kind === "forward") {
    return entry.threadCount > 1
      ? `${t("email.forward")} · ${t("email.threadCount").replace(
          "{n}",
          entry.threadCount
        )}`
      : t("email.forward");
  }
  if (entry.replyCount > 0) {
    return `${t("email.reply")} · ${replyCountLabel(entry.replyCount)}`;
  }
  return "";
}

// Apply the reply / forward colour, badge, broker code and title. Cheap
// (cached values), so it also runs from refreshEmailCardAges to follow a
// language change.
function applyEmailCardLabels(entry) {
  const isForward = entry.kind === "forward";
  const answered = Boolean(entry.answeredAt);
  entry.node.classList.toggle(
    "email-card-reply",
    !isForward && !answered && entry.replyCount > 0
  );
  entry.node.classList.toggle("email-card-forward", isForward && !answered);
  entry.node.classList.toggle("email-card-answered", answered);
  // An answered card is low priority: the last reply was the employee's and
  // the conversation now waits for the client.
  entry.node.classList.toggle("email-card-low-priority", answered);

  // The broker code sits above the subject in its own accent chip, so it
  // stands out from the title instead of reading as part of it. Only the
  // number is shown; the "ID" label is redundant in the chip.
  const code = brokerCodeForEmail(entry.email);
  entry.brokerCode = code;
  if (entry.codeNode) {
    entry.codeNode.textContent = code;
    entry.codeNode.style.display = code ? "" : "none";
    entry.codeNode.title = code ? t("email.brokerCodeTitle") : "";
  }

  const badgeText = emailCardBadgeText(entry);
  entry.badgeNode.textContent = badgeText;
  entry.badgeNode.style.display = badgeText ? "" : "none";
  entry.badgeNode.classList.toggle("email-card-badge-answered", answered);
  entry.titleNode.textContent = emailTitle(entry.email);
}


// Keep the map key in step with the conversation: an email restored without a
// Gmail thread id may create the card under its subject key, and the thread id
// has to take over once one of its emails carries it. Without this, the next
// reply (which does have a thread id) would miss the card and be shown alone.
// The locally stored conversation / answered state is moved along, so nothing
// recorded under the old key is lost.
function syncEmailCardKey(entry) {
  const key = entry.threadId
    ? `thread:${entry.threadId}`
    : emailThreadKey(entry.email);
  if (key === entry.key) return;
  emailConversationReKey(localStorage, entry.key, key);
  emailAnsweredReKey(localStorage, entry.key, key);
  emailWaitSinceReKey(localStorage, entry.key, key);
  emailCards.delete(entry.key);
  entry.key = key;
  emailCards.set(key, entry);
}

// Store the emails visible in this conversation (the newest email plus the
// earlier ones it quotes) so the add-insurance form can show the history even
// when the Gmail thread is not available. Employee replies are added by the
// form itself when they are sent.
//
// Storage only begins once the conversation has a reply: either an employee
// answered the request, or the broker wrote back on their original email. A
// lone original email is the request itself (already shown on the card and in
// the form), not a conversation history.
function recordEmailConversation(entry) {
  if (!entry || !entry.email) return;
  if (!entry.answeredAt && entry.replyCount <= 0) return;
  for (const message of emailConversationMessagesFromThread(entry.email)) {
    emailConversationRecord(localStorage, entry.key, message);
  }
}

// A gentle highlight when an answered card becomes active again (the broker
// replied). The class is removed after the animation so it can play again on
// the next revival.
function markEmailRevived(entry) {
  const node = entry && entry.node;
  if (!node) return;
  node.classList.remove("email-card-revived");
  // Reading offsetWidth restarts the animation when the class was just removed.
  void node.offsetWidth;
  node.classList.add("email-card-revived");
  clearTimeout(entry.reviveTimer);
  entry.reviveTimer = setTimeout(() => {
    node.classList.remove("email-card-revived");
  }, 1600);
}


// Refresh a card after its conversation changed (a reply arrived, or an email
// was completed / dismissed elsewhere): newest email, reply colour + badge,
// answered state and the title, without rebuilding the card or losing its busy
// state.
function updateEmailCard(entry) {
  entry.emails.sort((a, b) => emailSentMs(a) - emailSentMs(b));
  const newest = entry.emails[entry.emails.length - 1];
  entry.email = newest;
  entry.threadId = emailThreadIdOf(entry.emails);
  entry.subjectKey = emailSubjectKey(newest);
  // When the conversation first reached this PC. A reply does not normally
  // reset the card's age (that would push it to the end of the dashboard), but
  // a low-priority card that the client answers starts counting again from
  // that answer - see the revival handling below.
  const firstSeenMs = entry.emails.reduce(
    (min, email) =>
      Math.min(min, emailFirstSeenMs(localStorage, email.messageId)),
    Number.POSITIVE_INFINITY
  );

  const thread = emailThreadInfo(newest);
  let replyCount = Math.max(entry.emails.length, thread.count) - 1;
  if (thread.kind === "reply" && replyCount < 1) replyCount = 1;

  entry.kind = thread.kind;
  entry.threadCount = thread.count;
  entry.replyCount = replyCount;

  // The key may change once a thread id becomes known; move the stored
  // conversation/answered records before reading them back below.
  syncEmailCardKey(entry);

  // Answered state. The server marks every email of a replied-to thread, so
  // the newest email is authoritative. A locally stored record (this PC sent
  // the reply) survives server restarts; it stops applying as soon as a newer
  // email arrives - the broker has answered and the card must come back.
  const messageIds = entry.emails.map((email) => email.messageId);
  const serverAnsweredAt = Number(newest.answeredAt) || 0;
  const localAnswered = emailAnsweredFor(localStorage, entry.key);
  const wasAnswered = Boolean(entry.answeredAt);
  let answeredAt = 0;
  let revived = false;
  if (serverAnsweredAt) {
    answeredAt = serverAnsweredAt;
    emailMarkAnswered(localStorage, entry.key, {
      at: serverAnsweredAt,
      by: newest.answeredBy || "",
      messageIds,
    });
  } else if (localAnswered && emailAnsweredApplies(localAnswered, messageIds)) {
    answeredAt = localAnswered.at;
  } else if (localAnswered) {
    // A new email arrived after the reply: the broker answered.
    emailClearAnswered(localStorage, entry.key);
    revived = true;
  }
  entry.answeredAt = answeredAt;
  entry.answeredBy =
    (newest.answeredBy || (localAnswered && localAnswered.by)) || "";

  // The last reply determines the card's priority:
  // - an employee reply leaves the card low priority (answered, awaiting the
  //   broker), parked out of the queue and hidden after two hours;
  // - a client answer after that reply brings it back as a normal card, with
  //   its waiting time counted from the answer itself - not from the first
  //   email that created the card.
  if (answeredAt) {
    emailClearWaitSince(localStorage, entry.key);
  } else if (wasAnswered || revived) {
    emailSetWaitSince(
      localStorage,
      entry.key,
      emailFirstSeenMs(localStorage, newest.messageId)
    );
    markEmailRevived(entry);
  }
  const waitSinceMs = emailWaitSinceFor(localStorage, entry.key);
  entry.waitSinceMs = waitSinceMs > firstSeenMs ? waitSinceMs : 0;
  entry.arrivalMs = entry.waitSinceMs || firstSeenMs;

  recordEmailConversation(entry);
  applyEmailCardLabels(entry);
  refreshEmailCardAges();
}


// ---------------------------------------------------------------------------
// Broker requests (BrokerClient)
//
// A broker who uses the BrokerClient does not email us: the request is stored on
// the server and appears on this same dashboard as a card, next to the email
// cards. It is deliberately the SAME card: same size, same search, same waiting
// time - only the outline and the "Broker request" chip make it recognisable.
//
// The card IS the decision: clicking a pending request opens the form straight
// away (saving the policy accepts the request), and the X on it declines the
// request after a confirmation. The form is pre-filled with the policy details
// the broker already typed and marks whatever it left out.
//
// A decided request (accepted or declined) leaves the queue like a handled
// email card: its card is hidden, stays searchable for the rest of its day and
// is gone - from the search too - once the date changes (requestsArchive.js).
// ---------------------------------------------------------------------------
const requestCards = new Map(); // request id -> { request, node }

// How GET /requests answers are kept from undoing a socket push.
//
// The list is a snapshot: a card whose lease was just released (the form that
// held it has closed) or a decision just taken may be missing from an answer
// that was asked for before the push. Every request_new / request_updated /
// request_deleted push carries a sequence number; a list answer remembers the
// sequence it was asked at and never overrides a newer push (it would park a
// released card again, or re-add a deleted one, until the next relist).
let requestPushSeq = 0;
const requestPushState = new Map(); // request id -> seq of its newest push
const REQUEST_PUSH_STATE_MAX = 300;

/** Remember that a socket push about this request has just been applied. */
function noteRequestPush(request) {
  const id = Number(request && request.id);
  if (!Number.isInteger(id) || id <= 0) return;
  requestPushSeq += 1;
  requestPushState.set(id, requestPushSeq);
  while (requestPushState.size > REQUEST_PUSH_STATE_MAX) {
    requestPushState.delete(requestPushState.keys().next().value);
  }
}

/** True when a push newer than the given list request knows this request. */
function requestPushedSince(id, seqBefore) {
  return (requestPushState.get(Number(id)) || 0) > seqBefore;
}


// The local date the cards were last rendered for. A decided request is only
// searchable for the rest of its day, so the date changing below has to take
// its card off the dashboard (see requestsArchive.js).
let requestArchiveRenderDay = requestArchiveDayKey(Date.now());

function requestStatusLabel(request) {
  return t(`requests.status.${request.status || "pending"}`);
}

function createRequestCard(request) {
  // How the broker sent it: Express carries the vehicle facts the office needs,
  // Standard asks only for the policy and the files. ONLY an express request
  // wears the violet request mark (see WorkPage.css); a standard one is a plain
  // email card, so the purple border alone tells an employee which cards still
  // need the vehicle work. The broker API and the BrokerClient both write the
  // same `Mode:` line into the body.
  const requestMode = parseBrokerInfo(request.body).mode;
  const express = requestMode === "express";
  const card = el("div", null, {
    class: express
      ? "email-card email-card-request email-card-request-express"
      : "email-card email-card-request",
  });
  // The id lets the dashboard find a card it has to update, and lets the lease
  // state be tested without reading the whole node.
  card.dataset.requestId = String(request.id);
  const openBtn = el("button", null, { class: "email-card-open", type: "button" });

  // A request is an email card in EVERY respect, so it carries exactly the same
  // pieces as one: one badge, the broker code, the title and the time row. The
  // badge says what the card is - and what just happened on it. An express card
  // keeps its own violet mark (see WorkPage.css) instead of borrowing the amber
  // reply edge, so a request that came through the server is never mistaken for
  // an email at a glance; a standard card is left a plain email card. A decided
  // one wears the answered card's green badge.
  //
  // "New message from the broker" is ONLY for a message written after the
  // request: on the day the request lands, its own opening body is already in,
  // so the card keeps the plain request chip (requestUnreadForOffice knows the
  // difference - see requestMessages.js).
  const decided = requestIsDecided(request);
  const claimSide = requestClaimSide(request);
  const unread = requestUnreadForOffice(request);
  let badgeText = t("requests.cardChip");
  if (decided) badgeText = requestStatusLabel(request);
  else if (claimSide === "broker") badgeText = t("requests.brokerEditing");
  else if (claimSide === "office") badgeText = t("requests.claimed");
  else if (unread) badgeText = t("requests.unreadBrokerMessage");
  openBtn.appendChild(el("span", badgeText, { class: "email-card-badge" }));

  // The mode chip explains why two requests with the same subject can need very
  // different work (the mode itself was read at the top of the card).
  if (requestMode === "express" || requestMode === "standard") {
    openBtn.appendChild(
      el(
        "span",
        t(
          requestMode === "standard"
            ? "requests.mode.standardShort"
            : "requests.mode.expressShort"
        ),
        {
          class: `email-card-mode is-${requestMode}`,
          title: t(
            requestMode === "standard"
              ? "requests.mode.standardHint"
              : "requests.mode.expressHint"
          ),
        }
      )
    );
  }

  // An express request's violet mark lives on the card from the start (the
  // email-card-request-express class above); it is deliberately NOT the amber
  // reply edge, which belongs to an email. A broker's follow-up (a reply or a
  // new message, after the request itself) adds that amber edge as well, so the
  // message is visible without the card stopping to look like a request. A
  // decided request adds the handled card's green dress below instead.
  if (!decided && requestHasBrokerReply(request)) {
    card.classList.add("email-card-reply");
  }

  // The broker code, exactly like an email card. A request carries its own
  // broker (and Code), so no sender-address lookup is involved.
  const code = request.broker && request.broker.code ? request.broker.code : "";
  const codeNode = el("span", code, {
    class: "email-card-broker",
    title: t("email.brokerCodeTitle"),
  });
  codeNode.style.display = code ? "" : "none";
  openBtn.appendChild(codeNode);

  openBtn.appendChild(
    el("span", request.subject || t("requests.cardTitle"), { class: "email-card-title" })
  );

  // Arrival time and how long the card has been waiting: the same two pieces an
  // email card shows, worded the same way. refreshEmailCardAges keeps them
  // current.
  const arrivalMs = Date.parse(String(request.createdAt || "")) || 0;
  const timeWrap = el("span", null, { class: "email-card-time" });
  const timeNode = el(
    "span",
    arrivalMs
      ? t("email.arrived").replace(
          "{t}",
          formatEmailArrival(arrivalMs, Date.now())
        )
      : formatDateTime(request.createdAt),
    { class: "email-card-arrived" }
  );
  timeWrap.appendChild(timeNode);
  const waitNode = el(
    "span",
    arrivalMs ? emailWaitingLabel(arrivalMs, Date.now()) : "",
    { class: "email-card-waiting" }
  );
  timeWrap.appendChild(waitNode);
  openBtn.appendChild(timeWrap);

  // A click IS the decision: a pending request goes straight to the form that
  // approves it (no panel in between). A request that is already decided has no
  // form left to open, so it keeps its read-only details instead.
  openBtn.addEventListener("click", () => void openRequestCard(request));

  card.appendChild(openBtn);

  // A claimed request is not work anybody may start: what the holder is editing
  // may change the details the form would show. It is parked in the dashboard's
  // low-priority block (see emailCardsContainer), dimmed and dashed like an
  // answered email card, and cannot be opened or declined here.
  if (claimSide) {
    card.classList.add("email-card-low-priority", "email-card-request-claimed");
    openBtn.disabled = true;
  }

  // A decided request only ever reaches the search archive, where it is handled:
  // it wears the handled email card's own dress (green edge, dimmed, dashed), so
  // "answered" looks the same on both kinds of card.
  if (decided) {
    card.classList.add("email-card-answered", "email-card-low-priority");
  }

  // Declining, right on the card: the X asks first and only then rejects, so a
  // misclick can never throw a broker's request away. A claimed request has no
  // X: its details are about to change, and declining it here would fight the
  // holder's own work.
  if (request.status === "pending" && !claimSide) {
    const declineBtn = el("button", "✕", {
      class: "email-card-x request-decline",
      type: "button",
      title: t("requests.reject"),
      "aria-label": t("requests.reject"),
    });
    declineBtn.addEventListener("click", (event) => {
      event.stopPropagation();
      void declineRequest(request, declineBtn);
    });
    card.appendChild(declineBtn);
  }
  // The waiting node travels with the card, so the age refresh can update the
  // duration without rebuilding it. `parked` records where the card was put, so
  // a lease that runs out can move it back to the queue without a server message.
  return {
    node: card,
    timeNode,
    waitNode,
    arrivalMs,
    parked: Boolean(claimSide),
  };
}

// Opening a request from the dashboard. A pending one is the form's business:
// the employee is taken straight into it, because saving the policy accepts the
// request (see AddInsurance.js). A decided one cannot be accepted again, so it
// shows what the office answered instead.
function openRequestCard(request) {
  if (request && request.status === "pending") return openRequestInForm(request);
  return openRequestPanel(request);
}

// Decline a request from its card. The confirmation makes the mistake
// impossible; the card disappears as soon as the server has the decision.
async function declineRequest(request, button) {
  const confirmed = await appConfirm(t("requests.rejectConfirm"), {
    danger: true,
    confirmLabel: t("requests.reject"),
  });
  if (!confirmed) return;
  if (button) button.disabled = true;
  try {
    await api(`/requests/${request.id}/reply`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "rejected" }),
    });
    toast(t("requests.rejected"), "success");
    await loadBrokerRequests();
  } catch (err) {
    if (button) button.disabled = false;
    toast((err && err.message) || t("serverError"), "error");
  }
}

function upsertRequestCard(request) {
  if (!request || !request.id) return;
  const id = Number(request.id);
  // A tombstone: the broker deleted the request, or the daily sweep removed an
  // expired one. There is no request to show, only an id to forget.
  if (request.deleted === true) {
    dropRequestCard(id);
    return;
  }
  // A decided request is no longer queue work: its card is hidden and only kept
  // (for the search) while its day is still today. Once the date has changed it
  // is gone for good, so no card is built for it - and a card left over from
  // yesterday is dropped here.
  if (requestCardState(request) === REQUEST_CARD_EXPIRED) {
    dropRequestCard(id);
    return;
  }
  const existing = requestCards.get(id);
  // The card is rebuilt from the request that just arrived, so a message the
  // broker has written on it shows up as the ordinary unread look - there is no
  // separate "it just arrived" animation to play (the rebuild IS the arrival).
  const built = createRequestCard(request);
  if (existing) {
    existing.node.replaceWith(built.node);
    existing.request = request;
    existing.node = built.node;
    existing.timeNode = built.timeNode;
    existing.waitNode = built.waitNode;
    existing.arrivalMs = built.arrivalMs;
    existing.parked = built.parked;
  } else {
    requestCards.set(id, {
      request,
      node: built.node,
      timeNode: built.timeNode,
      waitNode: built.waitNode,
      arrivalMs: built.arrivalMs,
      parked: built.parked,
    });
  }
}

/**
 * Opening a request is reading it. The server is told over the API; the card on
 * this PC stops looking unread at once, so going back to the dashboard cannot
 * show a badge for a message that was just read (the next list refresh agrees
 * with it anyway).
 *
 * `request` is the freshly read copy when the caller has one, so the badge is
 * cleared against the message that was actually seen.
 */
function markRequestCardSeen(id, request) {
  const entry = requestCards.get(Number(id));
  const current = request || (entry && entry.request);
  if (!entry || !current) return;
  const last = current.lastMessage;
  if (!last || !last.at) return;
  // Already read here: nothing to rebuild.
  if (!requestUnreadForOffice(current)) return;
  entry.request = Object.assign({}, current, { seenByOfficeAt: last.at });
  upsertRequestCard(entry.request);
}

// Take one card off the dashboard and forget it. The request stopped existing
// for this view: the broker deleted it, the daily sweep removed it, or the
// server no longer lists it (withdrawn, or decided on another PC).
function dropRequestCard(id) {
  const key = Number(id);
  if (!Number.isInteger(key) || key <= 0) return false;
  const entry = requestCards.get(key);
  if (!entry) return false;
  entry.node.remove();
  requestCards.delete(key);
  return true;
}

// Drop the cards of decided requests whose day has passed. They must not be on
// the dashboard at all any more (not even in the search), and their in-memory
// node would only keep a card alive that can no longer be shown. Cheap: only
// the (few) decided requests are looked at.
function pruneRequestCards(now = Date.now()) {
  for (const [id, entry] of Array.from(requestCards.entries())) {
    if (requestCardState(entry.request, { now }) !== REQUEST_CARD_EXPIRED) {
      continue;
    }
    entry.node.remove();
    requestCards.delete(id);
  }
}

// Read the requests from the server. The server is the source of truth: a
// request nobody has opened yet is still there after a restart or a crash,
// which is the whole point of storing it server-side first.
async function loadBrokerRequests() {
  if (userRole !== "1" && userRole !== "2") return;
  const seqBefore = requestPushSeq;
  try {
    const data = await api("/requests");
    const list = Array.isArray(data.requests) ? data.requests : [];
    const seen = new Set();
    for (const request of list) {
      // The server keeps every decision for the broker's history. Only the
      // requests that still belong on this dashboard are counted as seen, so a
      // card of an earlier day is removed by the cleanup below instead of
      // lingering (see requestsArchive.js).
      if (requestCardState(request) === REQUEST_CARD_EXPIRED) continue;
      const id = Number(request.id);
      // A socket push about this request arrived after the list was asked for:
      // the answer is older than that push, so its copy must not overwrite the
      // card (it would re-park a lease the server has just released).
      if (requestPushedSince(id, seqBefore)) continue;
      seen.add(id);
      upsertRequestCard(request);
    }
    // A request that is no longer listed (withdrawn by the broker, handled
    // elsewhere, deleted, or swept) must not keep a card on screen. One a push
    // announced while this answer was on its way is kept.
    for (const id of Array.from(requestCards.keys())) {
      if (seen.has(id) || requestPushedSince(id, seqBefore)) continue;
      dropRequestCard(id);
    }
    // Pushes this answer already knew about can never win over a later list.
    for (const [id, seq] of Array.from(requestPushState)) {
      if (seq <= seqBefore) requestPushState.delete(id);
    }
    renderEmailCardsIfVisible();
  } catch (err) {
    console.error("Failed to load the broker requests:", err);
  }
}

function requestCardMatchesQuery(entry) {
  if (requestsSearchTokens(emailSearchQuery).length === 0) return true;
  return requestMatchesSearch(entry.request, emailSearchQuery);
}

// Print one document of a request through the office client's attachment
// printer (the same silent path the email attachments use).
//
// The bytes are kept per document, so pressing Print again prints the copy
// already in hand instead of downloading the file from the server a second time
// (a big scan on a slow line made a second copy look like a dead button), and
// the RESULT is reported: PrintAttachment answers `{ ok: false, error }` instead
// of throwing, so a refused or failed print used to be completely silent - "the
// attachment does not print and nothing happens".
const requestDocumentFiles = new Map(); // `${requestId}:${documentId}` -> { filename, mimeType, base64 }
// Enough for a whole request (a broker sends a handful of files) without keeping
// a pile of big scans in memory; the oldest is dropped when a long session prints
// more, so a document that has gone quiet never pins its bytes twice.
const REQUEST_DOCUMENT_CACHE_MAX = 8;

async function loadRequestDocumentFile(requestId, document) {
  const key = `${requestId}:${document.id}`;
  let file = requestDocumentFiles.get(key) || null;
  if (file) return file;
  const data = await api(`/requests/${requestId}/documents/${document.id}`);
  const loaded = data && data.document;
  if (!loaded || !loaded.base64) throw new Error(t("serverError"));
  file = {
    filename: loaded.filename || document.filename,
    mimeType: loaded.mimeType || document.mimeType,
    base64: loaded.base64,
  };
  if (requestDocumentFiles.size >= REQUEST_DOCUMENT_CACHE_MAX) {
    const oldest = requestDocumentFiles.keys().next().value;
    if (oldest !== undefined) requestDocumentFiles.delete(oldest);
  }
  requestDocumentFiles.set(key, file);
  return file;
}

// The insurance's own files (the broker's photo, the final PDFs and their page
// pictures) use the per-policy endpoint instead of a request id. The optional
// `pdf` asks the server for the stored final PDF itself; without it the office
// receives a rendered picture, which is what a thumbnail needs.
const insuranceDocumentFiles = new Map(); // `${blanc}:${id}[:pdf]` -> file

async function loadInsuranceDocumentFile(blancNumber, document, options = {}) {
  const key = `${blancNumber}:${document.id}${options.pdf ? ":pdf" : ""}`;
  let file = insuranceDocumentFiles.get(key) || null;
  if (file) return file;
  const query = options.pdf ? "?pdf=1" : "";
  const data = await api(
    `/insurances/${encodeURIComponent(blancNumber)}/documents/${document.id}${query}`
  );
  const loaded = data && data.document;
  if (!loaded || !loaded.base64) throw new Error(t("serverError"));
  file = {
    filename: loaded.filename || document.filename,
    mimeType: loaded.mimeType || document.mimeType,
    base64: loaded.base64,
  };
  if (insuranceDocumentFiles.size >= REQUEST_DOCUMENT_CACHE_MAX) {
    const oldest = insuranceDocumentFiles.keys().next().value;
    if (oldest !== undefined) insuranceDocumentFiles.delete(oldest);
  }
  insuranceDocumentFiles.set(key, file);
  return file;
}

async function printRequestDocument(requestId, document) {
  const file = await loadRequestDocumentFile(requestId, document);

  if (!(window.bridge && typeof window.bridge.PrintAttachment === "function")) {
    if (window.bridge && typeof window.bridge.OpenAttachmentExternal === "function") {
      window.bridge.OpenAttachmentExternal(file);
    }
    return;
  }

  const result = await window.bridge.PrintAttachment(file);
  if (result && result.ok) {
    toast(t("add.printSuccess"), "success");
    return;
  }
  if (result && result.cancelled) {
    toast(t("email.printCancelled"), "info");
    return;
  }
  // Nothing came out: say so, and say what to do about it (the file itself can
  // still be opened and printed without downloading it again).
  const reason = (result && result.error) || "unknown error";
  console.error("PrintAttachment failed:", reason);
  toast(`${t("add.printFailed")} - ${t("add.printFailedHint")}`, "error");
}

// The client/vehicle facts the BrokerClient writes into the request's body
// (renderer/requestInfo.js): shown as a labelled list, so an employee reads
// facts instead of a block of text. Nothing is shown when the request carries
// none (an older request, or one sent without them).
function appendBrokerInfo(host, body) {
  const info = parseBrokerInfo(body);
  if (!hasBrokerInfo(info)) return;
  host.appendChild(el("h3", t("requests.infoTitle")));
  const list = el("dl", null, { class: "request-field-list" });
  for (const [key] of REQUEST_INFO_KEYS) {
    if (!info[key]) continue;
    list.appendChild(el("dt", t(`requests.fields.${key}`)));
    list.appendChild(
      el(
        "dd",
        key === "mode"
          ? t(`requests.mode.${info[key]}`)
          : info[key]
      )
    );
  }
  host.appendChild(list);
}

// The request panel: what the broker sent, its files and the conversation. It is
// only reached for a request that has already been decided - a pending one is
// opened straight in the form (openRequestCard) and decided on its card.
async function openRequestPanel(request) {
  let full = request;
  try {
    const data = await api(`/requests/${request.id}`);
    full = data.request || request;
    upsertRequestCard(full);
    api(`/requests/${full.id}/seen`, { method: "POST" }).catch(() => {});
    // Reading it clears the card's unread look at once (the server was just told;
    // the next list refresh would say the same).
    markRequestCardSeen(full.id, full);
  } catch (err) {
    console.warn("Failed to load the whole request:", err);
  }

  const body = el("div", null, { class: "request-panel" });

  const meta = [];
  if (full.broker && full.broker.name) meta.push(full.broker.name);
  if (full.broker && full.broker.code) meta.push(full.broker.code);
  meta.push(requestStatusLabel(full));
  meta.push(formatDateTime(full.createdAt));
  body.appendChild(el("p", meta.join(" · "), { class: "muted request-panel-meta" }));

  // Card pre-payment taken by the broker for this request. Only an admin sees
  // the amount: a worker never sees a broker's customer price anywhere else.
  const payment = requestPaymentInfo(full);
  const paymentKey = requestPaymentLabelKey(payment);
  if (paymentKey) {
    const paymentBox = el("div", null, {
      class: `request-payment-details is-${payment.status}`,
    });
    paymentBox.appendChild(el("h3", t("requests.payment.title")));
    const paymentText =
      payment.status === "paid" &&
      userRole === "1" &&
      payment.amount !== null &&
      Number.isFinite(payment.amount)
        ? fmt(t("requests.payment.paidAmount"), {
            amount: `${money(payment.amount)} ${payment.currency}`,
          })
        : t(paymentKey);
    paymentBox.appendChild(el("p", paymentText, { class: "request-payment-detail-state" }));
    if (payment.status === "paid") {
      const paidAt = payment.paidAt ? formatDateTime(payment.paidAt) : "";
      paymentBox.appendChild(
        el(
          "p",
          `${t("requests.payment.paidHint")}${paidAt ? ` · ${paidAt}` : ""}`,
          { class: "muted request-payment-detail-hint" }
        )
      );
    } else if (payment.status === "open") {
      paymentBox.appendChild(
        el("p", t("requests.payment.openHint"), {
          class: "muted request-payment-detail-hint",
        })
      );
    }
    body.appendChild(paymentBox);
  }

  // What the broker sent: the client/vehicle facts it wrote into the body, as a
  // readable list, then its own message.
  appendBrokerInfo(body, full.body);
  const brokerMessage = requestMessageText(full.body);
  if (brokerMessage) {
    body.appendChild(el("p", brokerMessage, { class: "request-panel-body" }));
  }

  // Policy details, with what the broker did not send marked in red.
  const fields = full.fields || {};
  const rows = [
    ["requests.fields.carNumber", fields.carNumber],
    ["requests.fields.policyNumber", fields.policyNumber],
    ["requests.fields.blancNumber", fields.blancNumber],
    ["requests.fields.duration", fields.duration],
    ["requests.fields.vehicleType", fields.vehicleType],
    ["requests.fields.startDate", fields.startDate],
    ["requests.fields.currency", fields.currency],
  ];
  body.appendChild(el("h3", t("requests.fields.title")));
  const fieldList = el("dl", null, { class: "request-field-list" });
  for (const [key, value] of rows) {
    fieldList.appendChild(el("dt", t(key)));
    const filled = value !== null && value !== undefined && value !== "";
    const dd = el("dd", filled ? String(value) : t("requests.notProvided"));
    if (!filled) dd.classList.add("missing");
    fieldList.appendChild(dd);
  }
  body.appendChild(fieldList);

  // The broker's files.
  if (Array.isArray(full.documents) && full.documents.length > 0) {
    body.appendChild(el("h3", t("requests.documents")));
    const files = el("ul", null, { class: "request-document-list" });
    for (const document of full.documents) {
      const item = el("li");
      item.appendChild(el("span", document.filename || "file"));
      // Right-click: open in its own window and/or print, like a form
      // attachment. The bytes are fetched once and reused by Print.
      item.addEventListener("contextmenu", async (event) => {
        event.preventDefault();
        try {
          const file = await loadRequestDocumentFile(full.id, document);
          void attachmentContextMenu(file);
        } catch (err) {
          toast((err && err.message) || t("serverError"), "error");
        }
      });
      const printBtn = el("button", t("requests.print"), {
        class: "secondary small",
        type: "button",
      });
      printBtn.addEventListener("click", async () => {
        printBtn.disabled = true;
        try {
          await printRequestDocument(full.id, document);
        } catch (err) {
          toast((err && err.message) || t("serverError"), "error");
        } finally {
          printBtn.disabled = false;
        }
      });
      item.appendChild(printBtn);
      files.appendChild(item);
    }
    body.appendChild(files);
  }

  // The conversation.
  const messages = Array.isArray(full.messages) ? full.messages : [];
  if (messages.length > 0) {
    body.appendChild(el("h3", t("requests.conversation")));
    const thread = el("ol", null, { class: "request-thread" });
    for (const message of messages) {
      // The broker's opening message repeats the client info block, which is
      // already shown above: only its own words belong in the conversation.
      const text =
        message.direction === "employee"
          ? message.text || ""
          : requestMessageText(message.text);
      if (!text) continue;
      const item = el("li", null, {
        class: message.direction === "employee" ? "is-employee" : "",
      });
      item.appendChild(
        el(
          "span",
          `${
            message.direction === "employee" ? t("requests.office") : t("requests.broker")
          }${message.author ? ` · ${message.author}` : ""} · ${formatDateTime(message.at)}`,
          { class: "meta muted" }
        )
      );
      item.appendChild(document.createTextNode(text));
      thread.appendChild(item);
    }
    body.appendChild(thread);
  }

  // Nothing to decide here: a pending request goes straight to the form, and a
  // decided one has already been answered. The panel only tells their story.
  openModal(full.subject || t("requests.cardTitle"), body);
}

// Hand the request to the add-insurance form: it shows the broker's files for
// the certificate step (printed before Bulins opens), pre-fills the policy
// details, marks what the broker left out, and saving the policy approves the
// request.
async function openRequestInForm(request) {
  try {
    const data = await api(`/requests/${request.id}`);
    let full = data.request || request;
    // Somebody may have decided it while its card sat on this dashboard: there
    // is no form left to open, so show what was answered instead.
    if (full.status !== "pending") {
      upsertRequestCard(full);
      await openRequestPanel(full);
      return;
    }
    // The broker is correcting it right now, so the details the form would be
    // pre-filled with are about to change. The card is not clickable while that
    // is true; this catches a card that was built before the claim arrived.
    if (requestClaimedByBroker(full)) {
      upsertRequestCard(full);
      toast(t("requests.brokerEditingHint"), "error");
      return;
    }
    // Two employees must not fill in the same request. The lease is taken HERE,
    // before the page changes, so the second click is refused immediately; the
    // form renews it while it stays open and gives it back when it closes
    // (AddInsurance.js). An older server has no such endpoint and answers 404 -
    // the warning is logged and the form opens exactly as it did before.
    try {
      const claimed = await api(`/requests/${full.id}/claim`, {
        method: "POST",
      });
      if (claimed && claimed.request) full = claimed.request;
    } catch (err) {
      if (err && err.status === 409) {
        toast(
          t(
            err.code === "claimed_by_office"
              ? "requests.alreadyClaimed"
              : "requests.brokerEditingHint"
          ),
          "error"
        );
        // Whatever happened (or whoever has it), the card is out of date.
        void loadBrokerRequests();
        return;
      }
      console.warn("Could not take the request's lease:", err);
    }
    // Opening it counts as reading it (the server keeps the office's side of
    // the unread marks).
    api(`/requests/${full.id}/seen`, { method: "POST" }).catch(() => {});
    // The card behind this page must stop looking unread now, not after the
    // next list refresh.
    markRequestCardSeen(full.id, full);
    localStorage.removeItem("pendingEmail");
    localStorage.removeItem("bulinsPrefill");
    localStorage.removeItem("pendingScanFile");
    localStorage.setItem("pendingRequest", JSON.stringify(full));
    // The form that will save this policy starts the Desktop watcher from this
    // moment, so the PDFs the portal downloads for it are the ones it picks up.
    try {
      localStorage.setItem("desktopPdfWatchSinceMs", String(Date.now()));
    } catch (err) {
      console.error("Failed to store the Desktop watch start time:", err);
    }
    closeModal();

    if (
      !bulinsWebFormEnabled() ||
      !window.bridge ||
      typeof window.bridge.BulinsOpen !== "function"
    ) {
      window.bridge.LoadNewPage("renderer/AddInsurance/AddInsurance.html");
      return;
    }

    // The request form opens first, exactly like an email card: the worker
    // reads the broker's files, chooses the registration certificate and
    // prints it, and only then does the portal open over the form. The form
    // holds the request's lease from the moment it loads (startRequestClaim in
    // AddInsurance.js) and renews it while it is open.
    try {
      const { fields } = requestBulinsValues(full);
      localStorage.setItem("bulinsPrefill", JSON.stringify({ fields }));
      localStorage.setItem("addInsuranceMode", "certificate");
    } catch (err) {
      console.error("Failed to store the request's certificate mode:", err);
    }
    window.bridge.LoadNewPage("renderer/AddInsurance/AddInsurance.html");
  } catch (err) {
    console.error("Failed to open the request in the form:", err);
    toast((err && err.message) || t("serverError"), "error");
  }
}

// The tab body: heading, search bar and the cards. Used by the tab loader and
// when the dashboard has to be built from scratch (e.g. an email arrives while
// another tab is open, then this tab is shown again).
function emailCardsDashboard() {
  return [el("h2", t("unreadEmails")), emailSearchBar(), emailCardsContainer()];
}

// Search bar of the email card tab. It filters the cards currently on the
// dashboard by their content; the query lives in emailSearchQuery so typing
// only rebuilds the cards, not the field itself. Escape or ✕ clears it.
function emailSearchBar() {
  const wrapper = el("div", null, { class: "email-search" });
  const field = el("div", null, { class: "email-search-field" });

  const searchInput = el("input", null, {
    type: "text",
    id: "EmailSearchInput",
    class: "email-search-input",
    placeholder: t("email.searchPlaceholder"),
    "aria-label": t("email.searchPlaceholder"),
    autocomplete: "off",
    spellcheck: "false",
  });
  searchInput.value = emailSearchQuery;

  const clearBtn = el("button", "✕", {
    class: "email-search-clear",
    type: "button",
    title: t("email.searchClear"),
    "aria-label": t("email.searchClear"),
  });
  clearBtn.style.display = emailSearchQuery ? "" : "none";

  function applyQuery(value) {
    emailSearchQuery = value;
    searchInput.value = value;
    clearBtn.style.display = value ? "" : "none";
    // The search also covers today's archive, so ask the server for the current
    // list when a search starts (an email handled a moment ago is already there).
    if (value.trim()) scheduleEmailListRefresh();
    refreshEmailCardsOnly();
  }

  searchInput.addEventListener("input", () => applyQuery(searchInput.value));
  searchInput.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !emailSearchQuery) return;
    event.preventDefault();
    applyQuery("");
  });
  clearBtn.addEventListener("click", () => {
    applyQuery("");
    searchInput.focus();
  });

  field.appendChild(searchInput);
  field.appendChild(clearBtn);
  wrapper.appendChild(field);
  return wrapper;
}

// Re-render only the cards, so a click in the search field keeps the caret
// where the worker left it instead of recreating the field.
function refreshEmailCardsOnly() {
  const cards = document.getElementById("EmailCards");
  if (cards) cards.replaceWith(emailCardsContainer());
}

// Whether one card matches what was typed. The locally stored conversation is
// searched too: replies typed by the employee live only there, not in the
// email bodies the card holds.
function emailCardMatchesQuery(entry) {
  // Nothing typed: skip the (per-card) storage reads entirely.
  if (emailSearchTokens(emailSearchQuery).length === 0) return true;
  const conversation = emailConversationFor(localStorage, entry.key).map(
    (message) =>
      [message && message.from, message && message.text].filter(Boolean).join(" ")
  );
  return emailCardMatchesSearch(entry, emailSearchQuery, conversation);
}

// The archived emails matching the search input. Empty unless the worker typed
// something: the archive never appears on the unfiltered dashboard.
function emailArchiveMatches(query) {
  if (emailSearchTokens(query).length === 0) return [];
  return archivedEmails.filter((item) =>
    emailCardMatchesSearch(
      { emails: [item.email], brokerCode: brokerCodeForEmail(item.email) },
      query
    )
  );
}

// One card of today's archive. The email is gone from the server's pool, so it
// cannot be claimed, but the card is clickable: it opens the full email in a
// read-only panel (openArchivedEmail), while the card itself keeps what it was,
// when it was handled and its status, staying searchable by its content.
function emailArchiveCard(item) {
  const email = (item && item.email) || {};
  const card = el("div", null, {
    class: "email-card email-card-archived",
    title: t("email.archiveHint"),
  });
  const body = el("button", null, {
    class: "email-card-open email-card-archived-body",
    type: "button",
  });
  body.addEventListener("click", () => openArchivedEmail(item));

  body.appendChild(
    el("span", t(emailArchiveStatusKey(item.status)), {
      class: "email-card-badge email-card-badge-archived",
    })
  );

  const code = brokerCodeForEmail(email);
  if (code) {
    body.appendChild(
      el("span", code, {
        class: "email-card-broker",
        title: t("email.brokerCodeTitle"),
      })
    );
  }

  body.appendChild(
    el("span", emailTitle(email), { class: "email-card-title" })
  );

  const sender = String(email.from || "").trim();
  if (sender) {
    body.appendChild(
      el("span", sender, { class: "email-card-archived-sender" })
    );
  }

  // A short preview of the body: the card stays compact, and the whole email is
  // one click away (openArchivedEmail).
  const snippet = emailArchiveSnippet(email.body);
  if (snippet) {
    body.appendChild(
      el("p", snippet, { class: "email-card-archived-snippet" })
    );
  }

  const timeWrap = el("span", null, { class: "email-card-time" });
  timeWrap.appendChild(
    el(
      "span",
      t("email.archivedAt").replace(
        "{t}",
        formatEmailArrival(item.archivedAt, Date.now())
      ),
      { class: "email-card-arrived" }
    )
  );
  body.appendChild(timeWrap);

  card.appendChild(body);
  return card;
}

// One archived email, opened from its card: the whole message in a read-only
// modal. The email is no longer in the server's pool, so there is nothing to
// claim or send - the panel only tells what was received (sender, date, status,
// full body and the names of any attachments), the way a decided request opens
// its own read-only panel (openRequestPanel).
function openArchivedEmail(item) {
  const email = (item && item.email) || {};
  const panel = el("div", null, { class: "email-archive-panel" });

  const meta = [
    t(emailArchiveStatusKey(item && item.status)),
  ];
  const code = brokerCodeForEmail(email);
  if (code) meta.push(code);
  const sender = String(email.from || "").trim();
  if (sender) meta.push(`${t("email.from")} ${sender}`);
  const sent = formatDateTime(email.date);
  if (sent) meta.push(`${t("email.date")} ${sent}`);
  const handled = formatDateTime(item && item.archivedAt);
  if (handled) meta.push(t("email.archivedAt").replace("{t}", handled));
  panel.appendChild(
    el("p", meta.join(" · "), { class: "muted email-archive-meta" })
  );

  // The full body, not the card's one-line preview: newlines are kept so the
  // email reads as the broker wrote it.
  const rawBody = email.body;
  const text = String(rawBody === undefined || rawBody === null ? "" : rawBody);
  panel.appendChild(
    el("p", text.trim() ? text : t("email.emptyBody"), {
      class: "email-archive-body",
    })
  );

  // The files that came with the email (the archive stores their metadata, not
  // their bytes): listed so the worker knows what the email carried.
  const attachments = Array.isArray(email.attachments) ? email.attachments : [];
  if (attachments.length) {
    panel.appendChild(el("h3", t("email.attachments")));
    const list = el("ul", null, { class: "email-archive-attachments" });
    for (const attachment of attachments) {
      list.appendChild(
        el("li", (attachment && attachment.filename) || t("email.attachment"))
      );
    }
    panel.appendChild(list);
  }

  openModal(emailTitle(email), panel);
}

function renderEmailCardsIfVisible() {
  if (!activeNav || activeNav.load !== emailCardsView) return;
  const cards = document.getElementById("EmailCards");
  if (cards) {
    cards.replaceWith(emailCardsContainer());
    return;
  }
  Content.replaceChildren(...emailCardsDashboard());
}

function emailCardsContainer() {
  const container = el("div", null, {
    id: "EmailCards",
    class: "email-cards-layout",
  });

  const now = Date.now();
  // A card whose last reply is the employee's is low priority: it leaves the
  // queue for the answered block. When the client has still not answered two
  // hours later the card is hidden entirely (the node is kept, not destroyed,
  // so a new email in the conversation brings it straight back).
  const visible = Array.from(emailCards.values()).filter((entry) => {
    const hidden =
      Boolean(entry.answeredAt) &&
      isLowPriorityEmailHidden(entry.answeredAt, now);
    entry.hiddenLowPriority = hidden;
    return !hidden;
  });
  const hiddenLowPriority = emailCards.size - visible.length;

  // Only the cards matching the search bar; a blank search matches every card.
  // Card nodes are never destroyed: an unmatched card is simply left out of the
  // grid, so it reappears as soon as the search is cleared or broadened.
  const searching = emailSearchTokens(emailSearchQuery).length > 0;
  const entries = searching ? visible.filter(emailCardMatchesQuery) : visible;
  // Today's archive is only consulted while searching: it is a lookup of emails
  // already handled today, never part of the queue.
  const archived = searching ? emailArchiveMatches(emailSearchQuery) : [];

  // Broker requests follow the same rule as the email cards. A pending one is
  // queue work and stays in the grid - unless somebody is working on it right
  // now (an employee in the form, or the broker correcting it): a claimed card
  // is parked in the low-priority block at the bottom right, exactly like an
  // answered email, and returns to the queue when the claim is given back. A
  // decided one (accepted or declined) is hidden like a handled email: only a
  // search can reach it, and only for the rest of its day - once the date changes
  // the card is dropped entirely (requestsArchive.js).
  pruneRequestCards(now);
  const liveRequests = [];
  const parkedRequests = [];
  const archivedRequests = [];
  for (const entry of requestCards.values()) {
    const state = requestCardState(entry.request, { now });
    if (state === REQUEST_CARD_ARCHIVED) {
      if (searching && requestCardMatchesQuery(entry)) {
        archivedRequests.push(entry);
      }
      continue;
    }
    // A lease can lapse (its holder's PC died, the portal was closed without a
    // word, or the app was quit mid-flow) or be taken while the card sits here,
    // and neither sends a server message. The card node was built for the state
    // it had back then, so a lapsed lease used to leave its button disabled and
    // its "Claimed" badge on it until the page was reloaded - the card was
    // moved out of the low-priority block but could still not be clicked.
    // Rebuild it from the request so the button, badge and classes follow the
    // lease as it is now.
    const claimed = requestClaimedByAnyone(entry.request, now);
    if (claimed !== Boolean(entry.parked)) {
      upsertRequestCard(entry.request);
    }
    if (searching && !requestCardMatchesQuery(entry)) continue;
    if (claimed) parkedRequests.push(entry);
    else liveRequests.push(entry);
  }
  // Oldest first: the card that has waited longest is the one to work next.
  parkedRequests.sort((a, b) =>
    compareEmailArrival(a.arrivalMs, b.arrivalMs)
  );
  // Newest decision first, like the email archive: the request handled a moment
  // ago is the one most likely to be looked up.
  archivedRequests.sort(
    (a, b) => requestArchiveAt(b.request) - requestArchiveAt(a.request)
  );

  if (
    searching &&
    entries.length === 0 &&
    liveRequests.length === 0 &&
    parkedRequests.length === 0 &&
    archived.length === 0 &&
    archivedRequests.length === 0
  ) {
    container.appendChild(
      el(
        "p",
        t("email.searchNoResults").replace("{q}", emailSearchQuery.trim()),
        { class: "muted" }
      )
    );
    return container;
  }

  // Oldest first: the card that has waited longest is the one to process next.
  // Low-priority cards stay in their own block at the bottom right until the
  // client answers (or they are hidden).
  const active = entries
    .filter((entry) => !entry.answeredAt)
    .sort((a, b) => compareEmailArrival(a.arrivalMs, b.arrivalMs));
  const answered = entries
    .filter((entry) => entry.answeredAt)
    .sort((a, b) => compareEmailArrival(a.arrivalMs, b.arrivalMs));

  const activeGrid = el("div", null, { class: "email-cards" });
  if (
    active.length === 0 &&
    liveRequests.length === 0 &&
    parkedRequests.length === 0 &&
    archived.length === 0 &&
    archivedRequests.length === 0
  ) {
    activeGrid.appendChild(
      el(
        "p",
        t(
          answered.length || hiddenLowPriority
            ? "email.allAnswered"
            : "noUnreadEmails"
        ),
        { class: "muted" }
      )
    );
  }
  // Broker requests (BrokerClient) share this grid: same card, same colours.
  // They are listed first because they are the newest way a broker reaches us.
  for (const entry of liveRequests) activeGrid.appendChild(entry.node);
  for (const entry of active) activeGrid.appendChild(entry.node);
  container.appendChild(activeGrid);

  // Claimed requests are low priority: parked at the bottom right, like answered
  // emails, until the claim is given back (the details are being changed).
  if (parkedRequests.length) {
    const block = el("div", null, { class: "email-answered" });
    block.appendChild(
      el("h3", t("requests.lowPrioritySection"), {
        class: "email-answered-heading",
      })
    );
    const grid = el("div", null, {
      class: "email-cards email-cards-answered",
    });
    for (const entry of parkedRequests) grid.appendChild(entry.node);
    block.appendChild(grid);
    container.appendChild(block);
  }

  if (answered.length) {
    const block = el("div", null, { class: "email-answered" });
    block.appendChild(
      el("h3", t("email.lowPrioritySection"), {
        class: "email-answered-heading",
      })
    );
    const grid = el("div", null, {
      class: "email-cards email-cards-answered",
    });
    for (const entry of answered) grid.appendChild(entry.node);
    block.appendChild(grid);
    container.appendChild(block);
  }

  if (hiddenLowPriority > 0) {
    container.appendChild(
      el(
        "p",
        t("email.lowPriorityHidden").replace("{n}", hiddenLowPriority),
        { class: "muted email-low-priority-hidden" }
      )
    );
  }

  // Emails handled earlier today, shown only because the search matched them.
  // Read-only: the server no longer holds them, so they cannot be claimed.
  if (archived.length) {
    const block = el("div", null, { class: "email-archive" });
    block.appendChild(
      el(
        "h3",
        t("email.archiveSection").replace("{n}", archived.length),
        { class: "email-answered-heading" }
      )
    );
    const grid = el("div", null, {
      class: "email-cards email-cards-archived",
    });
    for (const item of archived) grid.appendChild(emailArchiveCard(item));
    block.appendChild(grid);
    block.appendChild(
      el("p", t("email.archiveHint"), { class: "muted email-archive-hint" })
    );
    container.appendChild(block);
  }

  // Requests decided today, shown only because the search matched them: the
  // same "today's archive" as the emails above. The card stays clickable - a
  // decided request opens its read-only panel - but it can no longer be worked.
  if (archivedRequests.length) {
    const block = el("div", null, { class: "email-archive request-archive" });
    block.appendChild(
      el(
        "h3",
        t("requests.archiveSection").replace("{n}", archivedRequests.length),
        { class: "email-answered-heading" }
      )
    );
    const grid = el("div", null, {
      class: "email-cards email-cards-archived",
    });
    for (const entry of archivedRequests) grid.appendChild(entry.node);
    block.appendChild(grid);
    block.appendChild(
      el("p", t("requests.archiveHint"), {
        class: "muted email-archive-hint",
      })
    );
    container.appendChild(block);
  }

  refreshEmailCardAges();
  return container;
}


function emailWaitingLabel(arrivalMs, now) {
  const minutes = emailWaitingMinutes(arrivalMs, now);
  if (minutes < 1) return t("email.waitingNow");
  if (minutes < 60) return t("email.waitingMin").replace("{n}", minutes);
  return t("email.waitingHours")
    .replace("{h}", Math.floor(minutes / 60))
    .replace("{m}", minutes % 60);
}

// Update every card's arrival time / waiting label and overdue highlight.
// Also re-translates the labels, so it runs on every dashboard render.
function refreshEmailCardAges() {
  const now = Date.now();
  let lowPriorityVisibilityChanged = false;
  for (const entry of emailCards.values()) {
    // Re-translate the badge/title too: this runs on every dashboard render,
    // including the one after a language change.
    applyEmailCardLabels(entry);
    const answered = Boolean(entry.answeredAt);
    // An answered card is waiting for the broker, not for the worker, so it
    // must never turn red as overdue.
    const overdue = !answered && isEmailOverdue(entry.arrivalMs, now);
    entry.node.classList.toggle("email-card-overdue", overdue);

    // Hide a low-priority card once it has waited two hours for the client.
    // Only a change needs a re-render (the card must leave or rejoin the DOM).
    const hidden = answered && isLowPriorityEmailHidden(entry.answeredAt, now);
    if (hidden !== Boolean(entry.hiddenLowPriority)) {
      entry.hiddenLowPriority = hidden;
      lowPriorityVisibilityChanged = true;
    }

    if (answered) {
      entry.timeNode.textContent = t("email.answeredAt").replace(
        "{t}",
        formatEmailArrival(entry.answeredAt, now)
      );
      entry.waitNode.textContent = t("email.lowPriorityAwaiting");
      entry.timeWrap.title = entry.answeredBy
        ? `${t("email.answered")} · ${entry.answeredBy}`
        : t("email.answered");
    } else {
      entry.timeNode.textContent = t("email.arrived").replace(
        "{t}",
        formatEmailArrival(entry.arrivalMs, now)
      );
      entry.waitNode.textContent = emailWaitingLabel(entry.arrivalMs, now);
      entry.timeWrap.title = overdue ? t("email.overdue") : "";
    }
    if (entry.busyLabelNode) {
      entry.busyLabelNode.textContent = t("email.opening");
    }
  }
  // The request cards carry the same arrival + waiting row, so they age with the
  // email cards. A claimed request is not waiting for the office, so it never
  // turns red as overdue.
  let requestParkingChanged = false;
  for (const entry of requestCards.values()) {
    const pending = !requestIsDecided(entry.request);
    const claimed = requestClaimedByAnyone(entry.request, now);
    // A lease that ran out (the holder crashed) brings the card back to the
    // queue even though no server message arrived.
    if (pending && claimed !== Boolean(entry.parked)) requestParkingChanged = true;
    if (!entry.waitNode || !entry.arrivalMs) continue;
    const overdue = pending && !claimed && isEmailOverdue(entry.arrivalMs, now);
    entry.node.classList.toggle("email-card-overdue", overdue);
    if (entry.timeNode) {
      entry.timeNode.textContent = t("email.arrived").replace(
        "{t}",
        formatEmailArrival(entry.arrivalMs, now)
      );
    }
    entry.waitNode.textContent = emailWaitingLabel(entry.arrivalMs, now);
    const timeWrap = entry.waitNode.parentNode;
    if (timeWrap) timeWrap.title = overdue ? t("email.overdue") : "";
  }
  if (lowPriorityVisibilityChanged || requestParkingChanged) {
    renderEmailCardsIfVisible();
  }
}


// The calendar date is part of what the dashboard shows: a decided request is
// searchable only for the rest of its day, so when the date changes its cards
// have to leave the dashboard (and the search) even if nothing else happens.
// The ticker below calls this, so the dashboard is correct at midnight without a
// reload.
function refreshRequestArchiveDay(now = Date.now()) {
  const day = requestArchiveDayKey(now);
  if (day === requestArchiveRenderDay) return false;
  requestArchiveRenderDay = day;
  // The render prunes the expired cards (emailCardsContainer) and rebuilds the
  // grid, so yesterday's decisions disappear from the screen too.
  renderEmailCardsIfVisible();
  return true;
}

// Ages change while the dashboard sits open: refresh them periodically.
// Cheap (text/class updates only) and harmless when the dashboard is hidden.
const EMAIL_AGE_REFRESH_MS = 30 * 1000;
setInterval(() => {
  refreshEmailCardAges();
  refreshRequestArchiveDay();
}, EMAIL_AGE_REFRESH_MS);

function createEmailCard(key, email) {
  const card = el("div", null, { class: "email-card" });

  const openBtn = el("button", null, {
    class: "email-card-open",
    type: "button",
  });

  // Reply / forward badge. It is hidden for a fresh request and filled in by
  // updateEmailCard, which also sets the card's coloured edge.
  const badgeNode = el("span", null, { class: "email-card-badge" });
  badgeNode.style.display = "none";
  // Broker code chip: its own line above the subject, so the broker's number
  // stands out from the title. Hidden until a code is known for the sender.
  const codeNode = el("span", null, { class: "email-card-broker" });
  codeNode.style.display = "none";
  const titleNode = el("span", null, { class: "email-card-title" });
  openBtn.appendChild(badgeNode);
  openBtn.appendChild(codeNode);
  openBtn.appendChild(titleNode);


  // Arrival time (when this PC first saw the email) + how long the card has
  // been waiting (filled in and kept current by refreshEmailCardAges).
  const timeWrap = el("span", null, { class: "email-card-time" });
  const timeNode = el("span", null, { class: "email-card-arrived" });
  const waitNode = el("span", null, { class: "email-card-waiting" });
  timeWrap.appendChild(timeNode);
  timeWrap.appendChild(waitNode);
  openBtn.appendChild(timeWrap);

  // Busy indicator (spinner + "Opening…" label) revealed while a click on this
  // card is waiting for the server's claim confirmation.
  const busyNode = el("span", null, {
    class: "email-card-busy-indicator",
    "aria-hidden": "true",
  });
  const spinnerNode = el("span", null, { class: "email-card-spinner" });
  const busyLabelNode = el("span", t("email.opening"), {
    class: "email-card-busy-label",
  });
  busyNode.appendChild(spinnerNode);
  busyNode.appendChild(busyLabelNode);
  openBtn.appendChild(busyNode);

  const entry = {
    key,
    threadId: "",
    subjectKey: "",
    emails: [email],
    email,
    kind: null,
    threadCount: 0,
    replyCount: 0,
    answeredAt: 0,
    answeredBy: "",
    hiddenLowPriority: false,
    waitSinceMs: 0,
    brokerCode: "",
    reviveTimer: null,
    node: card,
    openBtn,
    xBtn: null,
    badgeNode,
    codeNode,
    titleNode,
    busyNode,
    busyLabelNode,
    arrivalMs: 0,
    timeWrap,
    timeNode,
    waitNode,
  };


  // Open through the entry rather than the email captured here: once a reply
  // updates the card, the newest email of the conversation is the one to show.
  openBtn.addEventListener("click", () => openEmailInNewForm(entry.email));

  const xBtn = el("button", "✕", {
    class: "email-card-x",
    type: "button",
    title: t("email.markIrrelevant"),
    "aria-label": t("email.markIrrelevant"),
  });
  xBtn.addEventListener("click", (event) => {
    event.stopPropagation();
    markEmailIrrelevant(entry);
  });
  entry.xBtn = xBtn;

  card.appendChild(openBtn);
  card.appendChild(xBtn);

  emailCards.set(key, entry);
  updateEmailCard(entry);
  return entry;
}

function addEmailCard(email) {
  if (!email || !email.messageId) return;
  // A card must come from a real email. `messageId` alone (the old release
  // fallback) would paint an empty card nobody can recognise or open: ask the
  // server for the current list instead of inventing one.
  if (!email.from && !email.subject && !email.date && !email.body) return;
  // Its policy is already queued in the outbox (saved offline, waiting to be
  // sent): the email is handled, so it must not be offered again.
  if (outboxEmailIds().has(email.messageId)) return;

  const existing = findEmailCardFor(email);
  if (existing) {
    const known = existing.emails.find(
      (item) => item.messageId === email.messageId
    );
    if (known) {
      // list_emails repeats every known email. The server may have changed the
      // thread's state (e.g. another worker replied), so refresh the stored
      // copy and let updateEmailCard re-evaluate the answered state.
      if (!Object.prototype.hasOwnProperty.call(email, "answeredAt")) {
        // The server clears these when the broker answers; merge only what
        // the server sent so a stale "answered" flag cannot stick.
        delete known.answeredAt;
        delete known.answeredBy;
      }
      Object.assign(known, email);
      updateEmailCard(existing);
      renderEmailCardsIfVisible();
      return;
    }
    // A reply to a conversation already on the dashboard: keep its one card
    // and refresh the reply colour / badge / title instead of adding a second.
    existing.emails.push(email);
    updateEmailCard(existing);
    renderEmailCardsIfVisible();
    return;
  }

  createEmailCard(emailThreadKey(email), email);
  renderEmailCardsIfVisible();
}

function removeEmailCard(id) {
  if (!id) return;
  const entry = emailCards.get(id) || findEmailCardByMessageId(id);
  if (!entry) return;
  // The card may come back (e.g. the other worker cancels), so the answered
  // marker is left in place; only an explicit dismissal/completion clears it.
  if (entry.reviveTimer) clearTimeout(entry.reviveTimer);
  emailCards.delete(entry.key);
  renderEmailCardsIfVisible();
}

// Drop one email (completed, dismissed or read outside the app) from its
// conversation. The card stays while another email of the thread is still
// unread and is rebuilt around the newest remaining one.
function removeEmailMessage(messageId) {
  const entry = findEmailCardByMessageId(messageId);
  if (!entry) return;
  entry.emails = entry.emails.filter(
    (email) => email.messageId !== messageId
  );
  if (entry.emails.length === 0) {
    emailClearAnswered(localStorage, entry.key);
    emailClearWaitSince(localStorage, entry.key);
    if (entry.reviveTimer) clearTimeout(entry.reviveTimer);
    emailCards.delete(entry.key);
  } else {
    updateEmailCard(entry);
  }
  renderEmailCardsIfVisible();
}


async function markEmailIrrelevant(entry) {
  const emails = entry && Array.isArray(entry.emails) ? entry.emails : [];
  if (emails.length === 0) return;
  const confirmed = await appConfirm(t("email.irrelevantConfirm"));
  if (!confirmed) return;

  // Dismiss on the server. The X HIDES the card, it does not delete it: the
  // server takes the email off the shared pool (so it disappears for every
  // worker), keeps it in the day's store so an active search can still find it,
  // and leaves the Gmail message read - nothing about the mail is destroyed, and
  // it never re-surfaces as a new card on a later poll or after a restart.
  // Every email of the conversation is dismissed - otherwise the older ones
  // would come back as a new card after the newest was removed.
  try {
    if (!emailSocket) throw new Error(t("emailConnUnavailable"));
    const ready = emailSocket.isReady();
    for (const email of emails) {
      if (!email.messageId) continue;
      if (ready) {
        emailSocket.send({ type: "mark_irrelevant", messageId: email.messageId });
      } else {
        queueDurableEmailWsAction({
          type: "mark_irrelevant",
          messageId: email.messageId,
        });
      }
    }
    if (!ready) emailSocket.ensureConnected();
  } catch (err) {
    // Keep the card: the server never received the dismissal.
    reportError("Failed to mark email as irrelevant", err, "emailSendFailed");
    return;
  }
  // Dismissed for good: the answered marker no longer applies. The
  // conversation history is kept (it is harmless and helps future context).
  emailClearAnswered(localStorage, entry.key);
  emailClearWaitSince(localStorage, entry.key);
  removeEmailCard(entry.key);
  // The server just moved this conversation into today's archive; refresh it so
  // an active search can already find the email again.
  fetchUnreadEmails();
  toast(t("email.irrelevantMarked"), "success");
}

// How long to wait for the server's claim_email answer before giving up. A
// half-open socket (readyState OPEN, network path dead) silently swallows the
// request, so without this the click would appear to do nothing at all.
const CLAIM_TIMEOUT_MS = 8000;
let claimTimer = null;
// performance.now() timestamp of when the pending claim was sent.
let claimSentAt = 0;
let pendingClaimSent = false;

// Claim round-trip times are kept in localStorage: a successful claim
// navigates to AddInsurance, which would wipe any in-memory history.
const CLAIM_TIMINGS_KEY = "claimResponseTimes";
const CLAIM_TIMINGS_MAX = 50;

function loadClaimTimings() {
  try {
    const parsed = JSON.parse(localStorage.getItem(CLAIM_TIMINGS_KEY) || "[]");
    return Array.isArray(parsed) ? parsed.filter(Number.isFinite) : [];
  } catch {
    return [];
  }
}

// Log one claim round trip plus a summary of recent ones.
function logClaimResponseTime(messageId, ok, ms) {
  const samples = loadClaimTimings();
  samples.push(ms);
  while (samples.length > CLAIM_TIMINGS_MAX) samples.shift();
  try {
    localStorage.setItem(CLAIM_TIMINGS_KEY, JSON.stringify(samples));
  } catch (err) {
    console.warn("Failed to store claim response time:", err);
  }

  const sorted = [...samples].sort((a, b) => a - b);
  const pick = (p) =>
    sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
  const avg = sorted.reduce((sum, v) => sum + v, 0) / sorted.length;
  console.log(
    `[claim_email] server responded in ${ms.toFixed(0)} ms ` +
      `(${ok ? "claimed" : "rejected"}, "${messageId}") | ` +
      `last ${sorted.length}: median ${pick(0.5).toFixed(0)} ms, ` +
      `avg ${avg.toFixed(0)} ms, p95 ${pick(0.95).toFixed(0)} ms, ` +
      `min ${sorted[0].toFixed(0)} ms, max ${sorted[sorted.length - 1].toFixed(0)} ms ` +
      `(timeout ${CLAIM_TIMEOUT_MS} ms)`
  );
}

function setCardBusy(messageId, busy) {
  const entry = findEmailCardByMessageId(messageId);
  if (entry) {
    entry.node.classList.toggle("email-card-busy", busy);
    entry.node.setAttribute("aria-busy", String(Boolean(busy)));
    if (entry.openBtn) entry.openBtn.disabled = Boolean(busy);
    if (entry.xBtn) entry.xBtn.disabled = Boolean(busy);
    if (entry.busyNode) {
      entry.busyNode.setAttribute("aria-hidden", String(!busy));
    }
  }
  document.body.classList.toggle("email-claim-pending", busy);
}

function clearPendingClaim() {
  clearTimeout(claimTimer);
  claimTimer = null;
  pendingClaimSent = false;
  if (pendingClaimEmail) setCardBusy(pendingClaimEmail.messageId, false);
  pendingClaimEmail = null;
}

function sendPendingClaimNow() {
  if (!pendingClaimEmail || pendingClaimSent) return;
  if (!emailSocket || !emailSocket.isReady()) return;
  try {
    clearDurableEmailWsAction(pendingClaimEmail.messageId);
    emailSocket.send({
      type: "claim_email",
      messageId: pendingClaimEmail.messageId,
    });
    pendingClaimSent = true;
  } catch (err) {
    clearPendingClaim();
    reportError("Failed to claim email", err, "emailSendFailed");
  }
}

function openEmailInNewForm(email) {
  if (!emailSocket) {
    console.error("Cannot open email: email WebSocket is not available");
    toast(t("emailConnUnavailable"), "error");
    return;
  }
  // A claim is already in flight; ignore repeated clicks until it resolves.
  if (pendingClaimEmail) return;

  // The card is a whole conversation, so remember every email of it: the form
  // completes them all when the policy is saved, otherwise the older emails
  // would come back as a card after the newest one is marked read.
  const entry = findEmailCardByMessageId(email && email.messageId);
  const claimEmail = entry
    ? {
        ...email,
        threadMessageIds: entry.emails.map((item) => item.messageId),
        // Every email of the conversation (metadata only) so the form can list
        // and print attachments that arrived with an earlier reply, not just
        // the files of the newest email.
        threadEmails: entry.emails.map((item) => ({
          messageId: item.messageId,
          from: item.from || "",
          date: item.date || "",
          attachments: Array.isArray(item.attachments) ? item.attachments : [],
        })),
        // The form stores the conversation under the same key and shows the
        // broker code the card already resolved.
        conversationKey: entry.key,
        brokerCode: entry.brokerCode || brokerCodeForEmail(email),
      }
    : email;


  // Only navigate once the server confirms this client won the claim. If
  // another worker clicked the same card first, we show an error instead.
  pendingClaimEmail = claimEmail;
  pendingClaimSent = false;
  setCardBusy(claimEmail.messageId, true);
  claimSentAt = performance.now();

  // Remember when this email card was clicked. The AddInsurance form uses it as
  // the lower bound for the Desktop PDF watcher: only PDFs downloaded after this
  // moment are auto-attached to the policy.
  try {
    localStorage.setItem("desktopPdfWatchSinceMs", String(Date.now()));
  } catch (err) {
    console.error("Failed to store the Desktop watch start time:", err);
  }

  if (emailSocket.isReady()) {
    sendPendingClaimNow();
  } else {
    // The socket is reconnecting or still authenticating: kick off an immediate
    // connection attempt and let auth_ok send the claim as soon as it is ready.
    emailSocket.ensureConnected();
  }

  claimTimer = setTimeout(() => {
    if (
      !pendingClaimEmail ||
      pendingClaimEmail.messageId !== claimEmail.messageId
    ) {
      return;
    }
    console.error(
      `No claim_email response for "${claimEmail.messageId}" within ` +
        `${CLAIM_TIMEOUT_MS} ms; the connection looks dead, reconnecting`
    );
    clearPendingClaim();
    toast(t("emailClaimTimeout"), "error");
    // The connection is most likely half-open: replace it. auth_ok then
    // re-syncs the card list with the server.
    emailSocket.reconnectNow();
  }, CLAIM_TIMEOUT_MS);
}

function openClaimedEmail(email) {
  // Pass the email to the new page (AddInsurance) so it can show the full
  // body and attached pictures beside the form. AddInsurance will either
  // complete (submit) or release (cancel/back) the claim.
  try {
    localStorage.setItem("pendingEmail", JSON.stringify(email || null));
  } catch (err) {
    console.error("Failed to store pending email:", err);
  }
  // This form is an EMAIL one: a broker request left in the hand-off (a form
  // that was closed, or an app that was killed while one was open) must not take
  // it over - AddInsurance prefers a request over an email, so the old request's
  // details would be filled in instead (see the "+ Add Insurance" button too).
  try {
    localStorage.removeItem("pendingRequest");
  } catch (err) {
    console.error("Failed to clear the pending request:", err);
  }

  // A different insurance: nothing from a scan or an earlier walk-in may leak
  // into this form.
  try {
    localStorage.removeItem("bulinsPrefill");
    localStorage.removeItem("pendingScanFile");
  } catch (err) {
    console.error("Failed to clear the previous flow's values:", err);
  }

  // The email flow keeps this page's form: it prints the chosen certificate and
  // opens the portal over itself, and comes back here to save. The picker is
  // switched on through localStorage so a plain open is never affected.
  if (
    bulinsWebFormEnabled() &&
    window.bridge &&
    typeof window.bridge.BulinsStart === "function"
  ) {
    try {
      localStorage.setItem("addInsuranceMode", "certificate");
    } catch (err) {
      console.error("Failed to store the form mode:", err);
    }
  }

  window.bridge.LoadNewPage("renderer/AddInsurance/AddInsurance.html");
}

// Subscribe to Bulins web-form events. When the worker closes the Bulins view
// (the floating "← Insurance" button), the flow that is under it takes over: a
// walk-in and a broker request go on to our own form (which saves the policy and
// approves the request), while an email form is already under the view and only
// needs the picker to give way.
function setupBulinsHandlers() {
  if (!window.bridge || typeof window.bridge.OnBulinsClosed !== "function") {
    return;
  }

  window.bridge.OnBulinsClosed((context = {}) => {
    const mode = context.mode || "walkin";
    console.log("[Bulins] web form closed:", mode);

    // An autonomous (kiosk) visit is owned by the kiosk window: it shows its own
    // Done / error screens and writes the auto-save hand-off itself.
    if (context.autonomous === true) return;

    // The email flow runs entirely in the form page under the view: it listens
    // for the same event and must not have its claim released here.
    if (mode === "email") return;

    if (mode === "walkin" && !bulinsOpenedWalkIn) return; // not our view
    bulinsOpenedWalkIn = false;
    if (context.cancelled) {
      for (const key of ["bulinsVisitId", "bulinsPrefill", "autoSaveInsurance", "pendingScanFile", "desktopPdfWatchSinceMs"]) {
        localStorage.removeItem(key);
      }
      clearWalkInDraft();
      return;
    }

    // A request's lease belongs to the form under the view (it renews it from
    // the moment it loads), so a dashboard-opened request view never gives it
    // back here - it only stops its own renewal.
    if (mode === "request") stopBulinsRequestClaim();

    // What the portal produced, on top of what the flow already knew (a scan):
    // the result page wins over the paper it was made from.
    const prefill = {
      fields: { ...(context.fields || {}), ...(context.record || {}) },
      portalRecord: context.record || {},
      scanFields: context.scanFields || context.fields,
      scanId: context.scanId,
      conflicts: context.conflicts,
      translations: context.translations,
      suspicious: Array.isArray(context.suspicious) ? context.suspicious : [],
      warnings: Array.isArray(context.warnings) ? context.warnings : [],
      // The office's own non-Turk tick from the portal's client page.
      nonTurk: context.nonTurk === true,
      // Cash or Card, chosen on the saved page.
      paymentType: context.paymentType === "Card" ? "Card" : "Cash",
      // The errors the visit ended with: the form lists them and asks before
      // saving a policy with one of them unresolved (see AddInsurance.js).
      errors: Array.isArray(context.errors) ? context.errors : [],
      // The portal confirmed the policy was saved (a completed walk-in).
      issued: context.issued === true,
    };
    try {
      localStorage.setItem("bulinsPrefill", JSON.stringify(prefill));
      if (context.scanFile) {
        localStorage.setItem("pendingScanFile", String(context.scanFile));
      }
      // A completed walk-in is finished by the form itself (tariff price, cash)
      // and lands on the dashboard; any other close opens the usual form.
      if (mode === "walkin" && context.completed === true) {
        localStorage.setItem("autoSaveInsurance", "1");
      } else {
        localStorage.removeItem("autoSaveInsurance");
      }
      // Preserve visit start time for diagnostics. Desktop downloads are
      // identified by visit and file signature, not by this timestamp.
      if (!localStorage.getItem("desktopPdfWatchSinceMs")) {
        localStorage.setItem("desktopPdfWatchSinceMs", String(Date.now()));
      }
      if (mode === "walkin") localStorage.removeItem("pendingRequest");
      localStorage.removeItem("pendingEmail");
    } catch (err) {
      console.error("[Bulins] Failed to hand the form its values:", err);
    }

    window.bridge.LoadNewPage("renderer/AddInsurance/AddInsurance.html");
  });

  if (typeof window.bridge.OnBulinsScraped === "function") {
    window.bridge.OnBulinsScraped((entry) => {
      console.log("[Bulins] scraped data captured:", entry && entry.url);
      try {
        localStorage.setItem(
          "lastBulinsScrape",
          JSON.stringify({
            capturedAt: entry && entry.capturedAt,
            url: entry && entry.url,
            record: entry && entry.record,
          })
        );
      } catch (err) {
        /* ignore */
      }
    });
  }
}

// ---------------------------------------------------------------------------
// Bulins: the lease a broker request needs while the portal is open
// ---------------------------------------------------------------------------
// A request's lease is normally held by the AddInsurance form, which sits under
// the portal view (see openRequestInForm). These helpers cover a dashboard that
// itself opens the portal for a request: it would keep the lease alive and stop
// (without giving it back) just before the form takes over.
const REQUEST_VIEW_RENEW_MS = 60000;
let bulinsRequestTimer = null;
let bulinsRequestId = null;
// Set while a walk-in view this dashboard opened is over it.
let bulinsOpenedWalkIn = false;
// One "open the scanned form?" question at a time.
let bulinsScanPromptBusy = false;

async function renewBulinsRequestClaim(id) {
  try {
    await api(`/requests/${id}/claim`, { method: "POST" });
  } catch (err) {
    // A lease that lapsed just means another worker may take the card; the form
    // reports that itself when it saves.
    console.warn("[Bulins] Could not renew the request lease:", err);
  }
}

function startBulinsRequestClaim(request) {
  if (!request || !request.id) return;
  bulinsRequestId = request.id;
  void renewBulinsRequestClaim(request.id);
  if (bulinsRequestTimer) clearInterval(bulinsRequestTimer);
  bulinsRequestTimer = setInterval(
    () => void renewBulinsRequestClaim(request.id),
    REQUEST_VIEW_RENEW_MS
  );
}

function stopBulinsRequestClaim() {
  if (bulinsRequestTimer) clearInterval(bulinsRequestTimer);
  bulinsRequestTimer = null;
  bulinsRequestId = null;
}

// The flow was dropped for good (the portal could not open): give the lease back
// instead of leaving the card blocked for three minutes.
function releaseBulinsRequestClaim() {
  const id = bulinsRequestId;
  stopBulinsRequestClaim();
  if (!id) return;
  api(`/requests/${id}/claim`, { method: "DELETE" }).catch(() => {});
}

// A plain walk-in: the portal opens over the dashboard and the form that saves
// the policy opens when it closes.
// The portal visit id of a dashboard-started walk-in. The form that opens after
// the portal reads it, so "Bulins →" returns to the same page instead of
// starting a second draft.
function newWalkInVisitId() {
  return `walkin:${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function storeWalkInVisitId() {
  const id = newWalkInVisitId();
  try {
    localStorage.setItem("bulinsVisitId", id);
  } catch (err) {
    console.error("[Bulins] Failed to store the walk-in visit id:", err);
  }
  return id;
}

// The in-app form keeps ONE draft for every walk-in (FormDraftKey in
// AddInsurance.js is "addInsuranceDraft:walkin"). A new walk-in must not greet
// the worker with the previous policy's numbers - and because a restored number
// counts as the worker's own, the PDFs' correct values could no longer replace
// them - so the draft is dropped with the rest of the hand-off. A Back/reopen of
// the SAME form keeps it, which is what the draft exists for.
const WALK_IN_DRAFT_KEY = "addInsuranceDraft:walkin";

function clearWalkInDraft() {
  try {
    localStorage.removeItem(WALK_IN_DRAFT_KEY);
  } catch (err) {
    console.error("[WalkIn] Failed to clear the form draft:", err);
  }
}

// The branch's walk-in tariff, for the saved-page banner. Same endpoint the Add
// Insurance form uses; the locally cached pricing is the offline fallback.
async function loadWalkInPricing() {
  const branch = localStorage.getItem("branch") || "";
  try {
    const data = await api(
      `/tariffs/policy-pricing?branch=${encodeURIComponent(branch)}`
    );
    return {
      pricing: (data && data.pricing) || {},
      tryPricing: (data && data.tryPricing) || {},
    };
  } catch (err) {
    console.warn("[Bulins] Could not load the walk-in pricing:", err);
    return { pricing: getPricingCache() || {}, tryPricing: {} };
  }
}

async function startWalkInBulins() {
  // The Settings tab can turn the portal off. The in-app form then
  // saves the policy itself, so nothing is typed into Bulins at all.
  if (!bulinsWebFormEnabled()) {
    window.bridge.LoadNewPage("renderer/AddInsurance/AddInsurance.html");
    return;
  }
  let started = null;
  // A new walk-in never inherits the previous one's draft (its numbers would be
  // typed back in and the PDFs could not correct them).
  clearWalkInDraft();
  // Set before the call: the view can be closed the moment it opens, and the
  // close event is what hands the flow to the form (setupBulinsHandlers).
  bulinsOpenedWalkIn = true;
  const visitId = storeWalkInVisitId();
  // The saved-page banner prices the customer from the branch tariff. It is
  // fetched in parallel; the portal must not wait for the network.
  const pricingPromise = loadWalkInPricing();
  try {
    started = await window.bridge.BulinsOpen({
      mode: "walkin",
      visitId,
      branch: localStorage.getItem("branch") || "",
      paymentType: "Cash",
      labels: bulinsLabels(),
    });
  } catch (err) {
    started = { ok: false, error: String((err && err.message) || err) };
  }
  if (started && started.ok) {
    pricingPromise.then((pricing) => {
      if (window.bridge && typeof window.bridge.BulinsSetPricing === "function") {
        window.bridge.BulinsSetPricing(pricing);
      }
    });
  }
  if (!started || !started.ok) {
    bulinsOpenedWalkIn = false;
    const message =
      translateError((started && started.error) || "") || t("serverError");
    toast(`${t("errorPrefix")}: ${message}`, "error");
    // The in-app form is still there: the worker can do it by hand.
    window.bridge.LoadNewPage("renderer/AddInsurance/AddInsurance.html");
    return;
  }
}

// The values a request already holds, in the portal's own keys (see
// src/bulinsFields.js), plus the rows the worker sees in the panel.
const REQUEST_BULINS_KEYS = [
  ["CarNumber", "carNumber"],
  ["PolicyNumber", "policyNumber"],
  ["BlancNumber", "blancNumber"],
  ["Duration", "duration"],
  ["Otomobil", "vehicleType"],
  ["StartDate", "startDate"],
  ["CurrencyType", "currency"],
  // The client/vehicle facts the broker wrote into the body (renderer/requestInfo.js).
  ["OwnerName", "clientName"],
  ["OwnerAddress", "address"],
  ["Vin", "chassisNumber"],
  ["Make", "carBrand"],
  ["Model", "carModel"],
  ["Country", "country"],
  ["Colour", "color"],
  // The vehicle form's own fields: the rest of what Bulins asks for.
  ["EngineNumber", "engineNumber"],
  ["OtherMark", "carBrandOther"],
  ["OtherModel", "carModelOther"],
  ["VehicleTypeVolume", "vehicleTypeVolume"],
  ["EngineCapacity", "engineCapacity"],
  ["Coupe", "coupe"],
  ["VehicleKind", "vehicleKind"],
  ["Seats", "seats"],
  ["Doors", "doors"],
  ["Alarm", "alarm"],
];

// The keys above that live in the body, not in the request's policy fields.
const REQUEST_BULINS_INFO_KEYS = new Set([
  "clientName",
  "address",
  "chassisNumber",
  "carBrand",
  "carModel",
  "country",
  "color",
  "engineNumber",
  "carBrandOther",
  "carModelOther",
  "vehicleTypeVolume",
  "engineCapacity",
  "coupe",
  "vehicleKind",
  "seats",
  "doors",
  "alarm",
]);

function requestBulinsValues(request) {
  const fields = {};
  const hint = [];
  if (!request) return { fields, hint };
  const source = request.fields || {};
  const info = parseBrokerInfo(request.body);
  for (const [key, field] of REQUEST_BULINS_KEYS) {
    const value =
      (REQUEST_BULINS_INFO_KEYS.has(field) ? info[field] : "") || source[field];
    const text = value == null ? "" : String(value).trim();
    if (!text) continue;
    fields[key] = text;
    hint.push({ label: t(`requests.fields.${field}`), value: text, key });
  }
  return { fields, hint };
}

// The injected panel's own words, in the worker's language.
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
    nonTurk: t("add.nonTurk"),
    payment: t("paymentType"),
    cash: t("payment.Cash"),
    card: t("payment.Card"),
    charge: t("bulinsScan.charge"),
    chargeUnavailable: t("bulinsScan.chargeUnavailable"),
    cardFee: t("bulinsScan.cardFee"),
    empty: t("email.emptyBody"),
    from: t("email.from"),
    date: t("email.date"),
  };
}

// ---------------------------------------------------------------------------
// Scans folder: a picture of a document starts a walk-in form
// ---------------------------------------------------------------------------
// The main process reads every scan with OCR and keeps it until this dashboard
// claims it. A scan that arrives while the worker is free opens by itself; one
// that arrives while a form is up waits until the dashboard is available.

async function bulinsViewIsOpen() {
  if (!window.bridge || typeof window.bridge.BulinsGetState !== "function") {
    return false;
  }
  try {
    const state = await window.bridge.BulinsGetState();
    return Boolean(state && state.open);
  } catch (err) {
    console.warn("[Bulins] Could not read the view state:", err);
    return false;
  }
}

// Hand the scan's values to the form page, for the builds that keep the web
// form switched off.
function openScannedFormWithoutBulins(scan) {
  // The scan's own window opens with this form: the portal never opens here,
  // so this is the scan's visit. Main shows it once per scan (a portal that
  // failed to open has already put it up beside the fallback form).
  if (window.bridge && typeof window.bridge.ScansShowWindow === "function") {
    window.bridge
      .ScansShowWindow({
        id: scan && scan.id ? scan.id : "",
        file: scan && scan.file ? scan.file : "",
      })
      .catch((err) => {
        console.warn("[Scans] Could not show the scan window:", err);
      });
  }
  try {
    localStorage.removeItem("pendingEmail");
    localStorage.removeItem("pendingRequest");
    clearWalkInDraft();
    localStorage.removeItem("autoSaveInsurance");
    localStorage.setItem(
      "bulinsPrefill",
      JSON.stringify({ fields: scan.fields || {}, suspicious: scan.suspicious || [], scanId: scan.id,
        translations: scan.translations, conflicts: scan.conflicts, issued: scan.state === "issued",
        nonTurk: scan.nonTurk, paymentType: scan.paymentType, recovery: scan.state === "issued",
        warnings: scanWarningList(scan) })
    );
    if (scan.file) localStorage.setItem("pendingScanFile", String(scan.file));
    localStorage.setItem("desktopPdfWatchSinceMs", String(Date.now()));
  } catch (err) {
    console.error("[Scans] Failed to store the scanned values:", err);
  }
  window.bridge.LoadNewPage("renderer/AddInsurance/AddInsurance.html");
}

// Start the walk-in flow for one scan. False when a portal form is already open:
// the scan then stays in the main process's queue.
async function startScannedWalkIn(scan) {
  if (!scan || !scan.file) return false;
  if (bulinsOpenedWalkIn || await bulinsViewIsOpen()) return false;
  const visitId = scan.visitId || newWalkInVisitId();
  if (!await touchPendingScan(scan, visitId)) return false;
  localStorage.setItem("bulinsVisitId", visitId);

  if (!bulinsWebFormEnabled() || scan.state === "issued") {
    openScannedFormWithoutBulins(scan);
    return true;
  }

  try {
    localStorage.removeItem("pendingEmail");
    localStorage.removeItem("pendingRequest");
    // A different insurance: nothing from an earlier scan or walk-in may leak
    // into this form.
    localStorage.removeItem("bulinsPrefill");
    localStorage.removeItem("pendingScanFile");
    localStorage.removeItem("autoSaveInsurance");
    clearWalkInDraft();
    localStorage.setItem("desktopPdfWatchSinceMs", String(Date.now()));
  } catch (err) {
    console.error("[Scans] Failed to clear the hand-off:", err);
  }

  // Set before the call: the view can be closed the moment it opens, and the
  // close event is what hands the flow to the form (setupBulinsHandlers).
  bulinsOpenedWalkIn = true;
  // Priced in the background for the saved-page banner.
  const pricingPromise = loadWalkInPricing();
  let started = null;
  try {
    started = await window.bridge.BulinsOpen({
      mode: "walkin",
      visitId,
      branch: localStorage.getItem("branch") || "",
      paymentType: "Cash",
      source: "scan",
      scanId: scan.id || "",
      fields: scan.fields || {},
      suspicious: scan.suspicious || [],
      translations: scan.translations,
      conflicts: scan.conflicts,
      warnings: scanWarningList(scan),
      scanFile: scan.file,
      labels: bulinsLabels(),
    });
  } catch (err) {
    started = { ok: false, error: String((err && err.message) || err) };
  }
  if (started && started.ok) {
    pricingPromise.then((pricing) => {
      if (window.bridge && typeof window.bridge.BulinsSetPricing === "function") {
        window.bridge.BulinsSetPricing(pricing);
      }
    });
  }
  if (!started || !started.ok) {
    bulinsOpenedWalkIn = false;
    const message =
      translateError((started && started.error) || "") || t("serverError");
    toast(`${t("errorPrefix")}: ${message}`, "error");
    // The portal is not available, but the scan already holds every value the
    // form needs: open the in-app form exactly like the button flow does. The
    // scan stays claimed until it is cancelled or handed off to the outbox.
    openScannedFormWithoutBulins(scan);
    return true;
  }
  return true;
}

async function touchPendingScan(scan, visitId) {
  if (!scan || !scan.id) return;
  try {
    if (typeof window.bridge.ScansTouchPending === "function") {
      const claim = await window.bridge.ScansTouchPending(scan.id, {
        visitId, username: getUsername(), branch: localStorage.getItem("branch") || "",
        recover: scan.state === "issued",
      });
      return claim && claim.ok;
    }
  } catch (err) {
    console.warn("[Scans] Could not mark the scan as being worked on:", err);
  }
}

// A scan that just arrived: straight to the form when nothing is open, otherwise
// a short note that it is waiting. The scan stays in the queue until its policy
// is saved, so an abandoned walk-in is not lost.
async function handleScanCaptured(scan) {
  if (!scan || !scan.file) return;
  // While the admin's Autonomous mode is on, the scan belongs to the kiosk
  // window (main sends it there instead): the dashboard must not open a form.
  if (isAutonomousModeEnabled()) return;
  if (bulinsScanPromptBusy) return;
  bulinsScanPromptBusy = true;
  try {
    const plate = scan.fields && scan.fields.CarNumber ? scan.fields.CarNumber : "";
    const warnings = scanWarningList(scan);
    if (await startScannedWalkIn(scan)) {
      const opened = t(scan.unreadable ? "scans.unreadableOpened" : "scans.opened");
      if (warnings.length) toast(`${opened} ${warnings.map((entry) => entry.text).join(" ")}`, "error");
      else toast(opened, scan.unreadable ? "info" : "success");
      return;
    }
    const queued = `${t("scans.queued")}${plate ? ` (${plate})` : ""}`;
    toast(warnings.length ? `${queued} ${warnings.map((entry) => entry.text).join(" ")}` : queued,
      warnings.length ? "error" : "info");
  } finally {
    bulinsScanPromptBusy = false;
  }
}

// Scans that were read while the dashboard was away open by themselves: the
// worker scanned the paper to start this flow, so no extra question is asked.
// A view that is already open is respected; the poller below retries once it is
// gone.
async function askPendingScans() {
  if (!window.bridge || typeof window.bridge.ScansListPending !== "function") return;
  if (isAutonomousModeEnabled()) return; // the kiosk takes the scans while the mode is on
  if (bulinsScanPromptBusy) return;

  let scans = [];
  try {
    scans = await window.bridge.ScansListPending();
  } catch (err) {
    console.warn("[Scans] Could not read the queued scans:", err);
    return;
  }
  if (!Array.isArray(scans) || scans.length === 0) return;
  if (await bulinsViewIsOpen() || bulinsScanPromptBusy) return; // retried by the scan poller

  const next = scans[0];
  const plate = next.fields && next.fields.CarNumber ? next.fields.CarNumber : "";
  const warnings = scanWarningList(next);
  bulinsScanPromptBusy = true;
  try {
    if (await startScannedWalkIn(next)) {
      const opened = t(next.unreadable ? "scans.unreadableOpened" : "scans.opened");
      if (warnings.length) toast(`${opened} ${warnings.map((entry) => entry.text).join(" ")}`, "error");
      else toast(opened, next.unreadable ? "info" : "success");
    } else {
      const queued = `${t("scans.queued")}${plate ? ` (${plate})` : ""}`;
      toast(warnings.length ? `${queued} ${warnings.map((entry) => entry.text).join(" ")}` : queued,
        warnings.length ? "error" : "info");
    }
  } finally {
    bulinsScanPromptBusy = false;
  }
}

// A scan queued behind an open portal is picked up as soon as that portal is
// gone. The loop is cheap (two IPC reads) and only runs on the dashboard.
let scanPollTimer = null;
function setupScanPoller() {
  if (scanPollTimer) return;
  scanPollTimer = setInterval(() => {
    if (document.hidden) return;
    void askPendingScans();
  }, 5000);
}

function setupScanHandlers() {
  window.bridge?.OnScanRecoveryChanged?.(() => renderHeader());
  if (!window.bridge) return;
  if (typeof window.bridge.OnScanCaptured === "function") {
    window.bridge.OnScanCaptured((scan) => {
      if (isAutonomousModeEnabled()) return;
      void handleScanCaptured(scan);
    });
  }
  if (typeof window.bridge.OnScanFailed === "function") {
    window.bridge.OnScanFailed(() => {
      toast(t("scans.unreadable"), "error");
    });
  }
}

// ---------------------------------------------------------------------------
// Keeping the email cards in step with the socket pushes
// ---------------------------------------------------------------------------
// list_emails answers are SNAPSHOTS of the server's waiting pool. An email that
// is still claimed when the snapshot is taken is not in it - and a card released
// a moment later is not in it either. The release reaches the dashboards as its
// own `email_released` push; when that push arrives AFTER the list was asked for,
// it is newer than the answer, and reconcileEmailCards() must not take off the
// card the push had just restored (the card then stayed gone until the next
// relist - a relog). A `new_email` arriving mid-refresh is the same story, and a
// stale answer that still lists an email a push has just claimed/completed must
// not bring it back.
//
// Every card push carries a sequence number (`live`: added/released, or gone:
// claimed/completed/discarded/read). The list request remembers the sequence it
// was asked at: only pushes OLDER than that may be overridden by the answer.
let emailListInFlight = false;
let emailListSeqBefore = 0;
let emailListAgain = false;
let emailPushSeq = 0;
const emailPushState = new Map(); // messageId -> { seq, live }
const EMAIL_PUSH_STATE_MAX = 500;

/** Remember the newest socket push about one email card. */
function noteEmailCardPush(messageId, live) {
  if (!messageId) return;
  emailPushSeq += 1;
  emailPushState.set(String(messageId), {
    seq: emailPushSeq,
    live: Boolean(live),
  });
  while (emailPushState.size > EMAIL_PUSH_STATE_MAX) {
    emailPushState.delete(emailPushState.keys().next().value);
  }
}

/** True when a push newer than the list request says the email is NOT waiting. */
function emailPushedGoneSince(messageId, seqBefore) {
  const state = emailPushState.get(String(messageId));
  return Boolean(state && state.live === false && state.seq > seqBefore);
}

/** True when a push newer than the list request says the email IS waiting. */
function emailPushedSince(messageId, seqBefore) {
  const state = emailPushState.get(String(messageId));
  return Boolean(state && state.live === true && state.seq > seqBefore);
}

// Ask the server for the waiting email cards. One request is kept in flight at
// a time so its answer can be matched with the push sequence it was asked at;
// an ask that comes in meanwhile is answered by one more request as soon as
// this one lands (the answer at hand may predate the push it came with).
function requestEmailList() {
  if ((userRole !== "1" && userRole !== "2") || !emailSocket) return;
  if (!emailSocket.isReady()) return;
  if (emailListInFlight) {
    emailListAgain = true;
    return;
  }
  emailListInFlight = true;
  emailListAgain = false;
  emailListSeqBefore = emailPushSeq;
  try {
    emailSocket.send({ type: "list_emails" });
  } catch (err) {
    emailListInFlight = false;
    reportError("Failed to request unread emails", err, "emailSendFailed");
  }
}

// A dropped connection will never answer the list request it carried.
function dropEmailListRequest() {
  emailListInFlight = false;
  emailListAgain = false;
}

function handleEmailListAnswer(serverEmails, archived) {
  const seqBefore = emailListInFlight ? emailListSeqBefore : emailPushSeq;
  emailListInFlight = false;
  const askedAgain = emailListAgain;
  emailListAgain = false;
  reconcileEmailCards(serverEmails, archived, seqBefore);
  if (askedAgain) fetchUnreadEmails();
}

function reconcileEmailCards(serverEmails, archived, seqBefore = emailPushSeq) {
  const seen = new Set();
  // Emails whose policy is already waiting in the outbox are handled: they
  // must not be offered again, and must not keep a card alive on their own.
  const handled = outboxEmailIds();
  for (const email of serverEmails || []) {
    if (!email || !email.messageId || handled.has(email.messageId)) continue;
    // A push newer than this answer has already claimed/completed/discarded
    // the email: the stale list must not rebuild its card.
    if (emailPushedGoneSince(email.messageId, seqBefore)) continue;
    seen.add(email.messageId);
    addEmailCard(email);
  }
  // Drop any email the server no longer lists (claimed/completed while this
  // client was disconnected). A card left behind here would otherwise become
  // unclickable: the server no longer has the email to claim it. A card whose
  // remaining emails are still unread stays, rebuilt around the newest one.
  // An email a push ADDED after this list was asked for (a released claim, a
  // new email) is not in the answer's snapshot yet - keeping it is what brings
  // the released card back instead of removing it until the next relist.
  for (const entry of Array.from(emailCards.values())) {
    const remaining = entry.emails.filter(
      (email) =>
        seen.has(email.messageId) ||
        emailPushedSince(email.messageId, seqBefore)
    );
    if (remaining.length === entry.emails.length) continue;
    if (remaining.length === 0) {
      emailCards.delete(entry.key);
    } else {
      entry.emails = remaining;
      updateEmailCard(entry);
    }
  }
  // Pushes this answer already knew about can never win over a later list.
  for (const [messageId, state] of Array.from(emailPushState)) {
    if (state.seq <= seqBefore) emailPushState.delete(messageId);
  }
  reconcileArchivedEmails(archived);
  renderEmailCardsIfVisible();
}

// Keep today's archive in step with the server. Emails that are live cards again
// are dropped (the server re-surfaced a released email), and so is anything
// waiting in the outbox: a policy saved offline is already handled and must not
// come back as a lookup result. The answer is also cached on this PC, so the
// search works from the first second of the next start (emailArchive.js).
function reconcileArchivedEmails(list) {
  const skip = new Set(outboxEmailIds());
  for (const entry of emailCards.values()) {
    for (const email of entry.emails) {
      if (email && email.messageId) skip.add(email.messageId);
    }
  }
  archivedEmails = emailArchiveEntries(list, { skipIds: skip });
  emailArchiveCacheSave(localStorage, list);
}

// The server rebuilds a broker's balance on every change (policy sold, edited,
// annulled, restored, deleted; a top-up, a hand-over, a paid bill) and pushes
// the affected broker ids. Refresh the broker view on screen so a colleague's
// change shows up here without a reload.
function handleBrokerBalanceChanged(msg) {
  const host = Content.querySelector("[data-brokers-view]");
  if (!host) return;
  if (host.dataset.brokersView === "history") {
    const ids = Array.isArray(msg && msg.data && msg.data.brokers)
      ? msg.data.brokers.map(Number)
      : [];
    const viewing = Number(host.dataset.brokerId);
    if (ids.length > 0 && !ids.includes(viewing)) return;
  }
  if (typeof refreshActiveBrokersView === "function") {
    // A failed refresh must not break the socket's message loop.
    Promise.resolve()
      .then(() => refreshActiveBrokersView())
      .catch((err) => console.error("Failed to refresh the broker view:", err));
  }
}

/** Re-read the Annulment tab when it is the view on screen. */
function refreshAnnulledViewIfVisible() {
  if (
    !Content.querySelector(".annulled-heading, .annulled-grid, .annulled-empty")
  ) {
    return;
  }
  Promise.resolve()
    .then(() => annulledView())
    .catch((err) =>
      console.error("Failed to refresh the annulment requests:", err)
    );
}

function setupEmailSocket() {
  // Admins receive the unread email cards as well, so they can work an email
  // themselves when no worker is available.
  if (userRole !== "1" && userRole !== "2") return;

  emailSocket = new UnreadEmailSocket({
    new_email: (msg) => {
      noteEmailCardPush(msg && msg.data && msg.data.messageId, true);
      addEmailCard(msg.data);
    },
    // Broker requests live on the server; the socket only says that one
    // changed, and the card is re-read from there.
    request_new: (msg) => {
      noteRequestPush(msg.data);
      upsertRequestCard(msg.data);
      renderEmailCardsIfVisible();
    },
    request_updated: (msg) => {
      noteRequestPush(msg.data);
      upsertRequestCard(msg.data);
      renderEmailCardsIfVisible();
    },
    // The broker deleted the request, or the daily sweep removed an expired one:
    // the card leaves this dashboard at once, exactly as it left the broker's
    // list. Without this it would linger until the next list refresh.
    request_deleted: (msg) => {
      noteRequestPush(msg.data);
      dropRequestCard(msg.data && msg.data.id);
      renderEmailCardsIfVisible();
    },
    // A broker asked for an annulment (or an admin decided one): the card is
    // not on this dashboard, it waits on the Annulment tab. Refresh that tab
    // when it is the one on screen, so it appears without a reload.
    annulment_new: () => {
      refreshAnnulledViewIfVisible();
    },
    annulment_updated: () => {
      refreshAnnulledViewIfVisible();
    },
    auth_ok: () => {
      // Requests are a REST resource: every (re)connect re-reads them, so
      // whatever happened while the connection was down is picked up here.
      void loadBrokerRequests();
      // After (re)connecting, re-sync cards with the server's source of truth.
      requestEmailList();
      // Keep emails of queued policies reserved; complete delivered ones.
      syncOutboxEmails(emailSocket);
      // Share this connection for the presence board so the page only opens one
      // WebSocket instead of two. Admins see the board but are not listed on it.
      try {
        if (userRole === "2") {
          sendPresence(presenceStatusFor("online", lastActivityAt));
        }
        emailSocket.send({ type: "list_presence" });
      } catch (err) {
        console.error("Failed to send presence request:", err);
      }
      // If the worker clicked an email card while the socket was reconnecting,
      // send the pending claim now.
      sendPendingClaimNow();
      // Catch up on broker balance changes pushed while the socket was down.
      handleBrokerBalanceChanged(null);
    },
    // The connection dropped: allow a reconnect within CLAIM_TIMEOUT_MS to
    // re-send any pending claim automatically.
    close: () => {
      // The server released this connection's claims: re-claim on reconnect.
      resetOutboxEmailClaims();
      // The list request this connection carried will never be answered.
      dropEmailListRequest();
      if (!pendingClaimEmail) return;
      pendingClaimSent = false;
    },
    list_emails: (msg) => handleEmailListAnswer(msg.data, msg.archived),
    presence_update: (msg) => {
      presenceWorkers = Array.isArray(msg.data) ? msg.data : [];
      renderPresence(presenceWorkers);
    },
    claim_email: (msg) => {
      if (!pendingClaimEmail || pendingClaimEmail.messageId !== msg.messageId) {
        return;
      }
      const email = pendingClaimEmail;
      logClaimResponseTime(
        email.messageId,
        Boolean(msg.ok),
        performance.now() - claimSentAt
      );
      clearPendingClaim();
      if (msg.ok) {
        openClaimedEmail(email);
      } else {
        // The server rejected the claim (email already claimed/completed
        // elsewhere or no longer present). Drop the stale card so it can't
        // be clicked again with no effect.
        removeEmailCard(msg.messageId || email.messageId);
        toast(t("emailClaimed"), "error");
      }
    },
    email_claimed: (msg) => {
      noteEmailCardPush(msg.messageId, false);
      removeEmailCard(msg.messageId);
    },
    email_completed: (msg) => {
      noteEmailCardPush(msg.messageId, false);
      removeEmailMessage(msg.messageId);
    },
    email_irrelevant: (msg) => {
      noteEmailCardPush(msg.messageId, false);
      removeEmailMessage(msg.messageId);
    },
    // The original Gmail message was read outside the app: drop it from its
    // card; a still-unread reply in the same conversation keeps the card alive.
    email_read: (msg) => {
      noteEmailCardPush(msg.messageId, false);
      removeEmailMessage(msg.messageId);
    },
    // The reply to the broker's email could not be sent immediately: show
    // whether it is being re-tried automatically or failed for good.
    email_send_failed: handleEmailSendFailed,
    // The retries of a reply email (the policy is saved, its files are not with
    // the broker yet) changed: refresh the banner, the panel and the pills.
    email_reply_state: handleEmailReplyState,
    email_released: (msg) => {
      const email = msg.data;
      if (email && email.messageId) {
        noteEmailCardPush(email.messageId, true);
        addEmailCard(email);
        return;
      }
      // No email payload: never build a card from the id alone (it would be a
      // blank card for a message nobody can see). The server's list is the
      // source of truth for what still waits.
      fetchUnreadEmails();
    },
    // A broker balance moved (by this client or another one): refresh the
    // Brokers tab / balance history if it is the view on screen.
    broker_balance_changed: handleBrokerBalanceChanged,
  });
  emailSocket.connect();

  // Queue changes: hide cards of newly queued email policies and complete the
  // emails of policies the outbox just delivered.
  onOutboxState(() => {
    for (const messageId of outboxEmailIds()) removeEmailMessage(messageId);
    syncOutboxEmails(emailSocket);
  });
}

function fetchUnreadEmails() {
  if (userRole !== "1" && userRole !== "2") return;
  requestEmailList();
}

// ---------------------------------------------------------------------------
// Worker presence board (who is online and their current status).
//   green  = online, on the PC
//   orange = busy working on a form
//   red    = online but away from keyboard
// ---------------------------------------------------------------------------
let presenceSocket = null;
let presenceWorkers = [];
let presenceStatus = null; // last status sent to the server
let lastActivityAt = Date.now();

const PRESENCE_STATUSES = ["online", "working", "afk"];

function renderPresence(workers) {
  if (!PresenceWidget) return;
  PresenceWidget.replaceChildren();

  const list = Array.isArray(workers) ? workers : [];
  if (list.length === 0) {
    PresenceWidget.appendChild(
      el("span", t("presence.none"), { class: "presence-none" })
    );
    return;
  }

  for (const w of list) {
    const status = PRESENCE_STATUSES.includes(w.status) ? w.status : "online";
    const statusLabel = t(`presence.${status}`);
    const chip = el("span", null, { class: "presence-chip" });
    chip.title = `${w.username} · ${statusLabel}`;
    chip.appendChild(el("span", null, { class: `presence-dot ${status}` }));
    chip.appendChild(el("span", w.username, { class: "presence-name" }));
    chip.appendChild(el("span", statusLabel, { class: "presence-status" }));
    PresenceWidget.appendChild(chip);
  }
}

function sendPresence(status) {
  // Remember the status this page wants the server to know even while the
  // socket is down: the next heartbeat re-sends it once the link is back.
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
  if (presenceStatus === "afk") sendPresence("online");
}

function setupPresenceSocket() {
  if (userRole !== "1" && userRole !== "2") return;
  if (emailSocket) {
    // Reuse the emailSocket so the dashboard maintains a single WebSocket
    // connection for both emails and presence (admins and workers).
    presenceSocket = emailSocket;
    if (userRole !== "2") return;
    trackUserActivity(markActivity);
    // Heartbeat: re-assert "online"/"afk" on every tick even when it did not
    // change. The server only re-broadcasts a real change, so this is cheap -
    // and it heals the board after a lost frame or a stray status from another
    // session of the same worker.
    setInterval(() => {
      sendPresence(presenceStatusFor("online", lastActivityAt));
    }, 15 * 1000);
    return;
  }
  presenceSocket = new UnreadEmailSocket({
    auth_ok: () => {
      try {
        if (userRole === "2") {
          sendPresence(presenceStatusFor("online", lastActivityAt));
        }
        presenceSocket.send({ type: "list_presence" });
      } catch (err) {
        console.error("Failed to send presence request:", err);
      }
      // After a reconnect, catch up on balance changes that were pushed while
      // the socket was down.
      handleBrokerBalanceChanged(null);
    },
    presence_update: (msg) => {
      presenceWorkers = Array.isArray(msg.data) ? msg.data : [];
      renderPresence(presenceWorkers);
    },
    broker_balance_changed: handleBrokerBalanceChanged,
  });
  presenceSocket.connect();

  if (userRole === "2") {
    trackUserActivity(markActivity);
    setInterval(() => {
      // Same heartbeat as above: a repeated status keeps the board correct
      // instead of relying on the single update sent when the page loaded.
      sendPresence(presenceStatusFor("online", lastActivityAt));
    }, 15 * 1000);
  }
}

// ---------------------------------------------------------------------------
// Fetch broker pricing on page load (for clients/brokers)
// ---------------------------------------------------------------------------
async function initializeBrokerPricing() {
  // Only workers (role "2") create insurances and need prices; admins have no
  // broker attached, so the server answers 404 "Broker not found" for them.
  if (userRole !== "2") return;
  try {
    await fetchBrokerPricing();
  } catch (err) {
    console.warn("Failed to initialize broker pricing:", err);
  }
}

function money(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n.toFixed(2) : "0.00";
}

// The amount a worker should charge the client for a policy. It is the stored
// Price plus the +2 card fee for walk-in (broker-less) policies paid by card.
// The +2 is a bank tax, so it is visible here and on the add form but is never
// stored in the database (the server keeps CardFee at 0 and Price excludes it).
// An annulled policy has already been refunded and its stored Price is the
// annulment tax now, so no card fee is added on top of it.
const CARD_FEE = 2;

function chargePrice(item) {
  const raw = Number(item && item.Price);
  if (!Number.isFinite(raw)) return raw;
  if (item && Boolean(Number(item.Annulled))) return raw;
  const isWalkIn =
    item.BrokerId === null ||
    item.BrokerId === undefined ||
    item.BrokerId === "";
  const isCard = String(item.PaymentType || "") === "Card";
  return isWalkIn && isCard ? Math.round((raw + CARD_FEE) * 100) / 100 : raw;
}

// The amount a policy contributes to the price column (table and Excel
// export). A normal policy contributes its charge price (stored price, plus the
// visual-only +2 card fee for walk-in card payments). An annulled policy's
// price IS the annulment tax now (the server keeps Price = AnnulFee and saves
// the sale price in OriginalPrice), so it contributes exactly that tax.
function insuranceExportPrice(item) {
  if (item && Boolean(Number(item.Annulled))) {
    const fee = Number(item.AnnulFee);
    return Number.isFinite(fee) ? fee : 0;
  }
  return chargePrice(item);
}

// Total of the shown policies, per currency. Each row contributes the amount
// its Price column shows (insuranceExportPrice): an active policy its price
// plus the visual-only +2 card fee of a walk-in card payment, and an annulled
// policy its annulment tax (the tax is the policy's price now), so the total
// includes what annulled policies kept. `canSee` is the same price-visibility
// predicate the table uses; a row whose price the user may not see contributes
// nothing, so a worker's total cannot reveal a broker (email) price. Deleted
// policies are counted when the admin asked to show them (they are shown rows
// then).
// Returns [{ currency, amount }] sorted by currency, so EUR and TRY stay
// apart instead of being added together.
function sumShownInsurancePrices(items, canSee) {
  const visible = typeof canSee === "function" ? canSee : () => true;
  const cents = new Map();
  for (const item of Array.isArray(items) ? items : []) {
    if (!item || !visible(item)) continue;
    const amount = Number(insuranceExportPrice(item));
    if (!Number.isFinite(amount)) continue;
    const currency = String(item.CurrencyType || "EUR").trim().toUpperCase();
    cents.set(currency, (cents.get(currency) || 0) + Math.round(amount * 100));
  }
  return Array.from(cents, ([currency, value]) => ({
    currency,
    amount: value / 100,
  })).sort((a, b) => a.currency.localeCompare(b.currency));
}

// Display label for a stored payment type (Cash / Card / Broker). Unknown
// values are shown as they are.
function paymentLabel(value) {
  if (value === undefined || value === null || value === "") return "";
  return t(`payment.${value}`, String(value));
}

function renderCashBalances(balances) {
  const entries = Object.entries(balances || {}).filter(
    ([, value]) => Number(value) !== 0
  );
  if (entries.length === 0) return money(0);
  return entries
    .map(([currency, value]) => `${money(value)} ${currency}`)
    .join(" · ");
}

// ---------------------------------------------------------------------------
// Cash ledger tinting
// ---------------------------------------------------------------------------
// A movement above the notable amount FOR ITS CURRENCY is worth a second look:
// its row is tinted one step stronger than the ordinary ones. The thresholds
// mirror the branch exchange rate (5 500 TRY = 100 EUR), so 100 EUR and 5 500
// TRY are the same limit and neither currency is flagged sooner than the other.
// Kept deliberately low-key - the tables still have to be easy to read.
const NOTABLE_AMOUNT = 100;
const NOTABLE_AMOUNT_TRY = 5500;

// The notable amount of a currency: 100 EUR, or 5 500 TRY (the same money).
// Anything else is treated as EUR, the drawer's own currency.
function notableAmount(currency) {
  return String(currency).toUpperCase() === "TRY"
    ? NOTABLE_AMOUNT_TRY
    : NOTABLE_AMOUNT;
}

// Is this movement big enough to stand out? Compared in its own currency.
function isNotableAmount(amount, currency) {
  return Math.abs(Number(amount) || 0) > notableAmount(currency);
}

// Fill a balance card with one big line per non-zero currency, the way the
// Balance and Cash from brokers cards are built. A card with nothing to show
// displays a plain zero instead of an empty body.
function fillBalanceCard(card, balances) {
  const nonZero = Object.entries(balances || {}).filter(
    ([, value]) => Number(value) !== 0
  );
  if (nonZero.length === 0) {
    card.appendChild(el("p", money(0), { class: "big" }));
    return;
  }
  const list = el("div");
  for (const [currency, value] of nonZero) {
    list.appendChild(el("p", `${money(value)} ${currency}`, { class: "big" }));
  }
  card.appendChild(list);
}

// Row tint for a cash-ledger movement: a soft green for money in, a soft red
// for money spent out of the drawer, a muted amber for money HANDED OVER to a
// person (out of the drawer, but not an expense), and a step stronger once the
// amount passes the currency's notable amount (100 EUR / 5 500 TRY).
function movementRowClass(type, amount, currency) {
  const big = isNotableAmount(amount, currency);
  const kind = String(type);
  if (kind === "increase") {
    return big ? "row-increase row-large-increase" : "row-increase";
  }
  if (kind === "reduce") {
    return big ? "row-reduce row-large-reduce" : "row-reduce";
  }
  if (kind === "handover") {
    return big ? "row-handover row-large-handover" : "row-handover";
  }
  // Money coming back from a hand-over fills the drawer again, so it carries
  // the same green hue as an increase.
  if (kind === "handover_return") {
    return big ? "row-increase row-large-increase" : "row-increase";
  }
  return "";
}

// A reason made only of digits and punctuation (a bare policy number such as
// "123456", or a total typed by hand) explains nothing, so its row is dimmed. A
// reason with words in it says why the money moved, so its row is nudged up
// slightly instead. An empty reason stays neutral.
function reasonRowClass(reason) {
  const text = String(reason ?? "").trim();
  if (text === "") return "";
  return /[A-Za-z\u0400-\u04FF]/.test(text)
    ? "row-text-reason"
    : "row-numeric-reason";
}

// The row class of a cash-ledger entry: its movement tint plus its reason tint.
function cashLedgerRowClass(type, amount, currency, reason) {
  return [movementRowClass(type, amount, currency), reasonRowClass(reason)]
    .filter(Boolean)
    .join(" ");
}

// Amount cell emphasis for the notable movements, so a big entry still stands
// out when the row tints are too subtle to notice at a glance.
function amountCellClass(item) {
  return isNotableAmount(item && item.Amount, item && item.Currency)
    ? "amount-notable"
    : "";
}

// The cash ledger's technical Type values, as the tables show them to a user:
// "increase" -> Increase, "reduce" -> Expense, "handover" -> Hand over,
// "handover_return" -> Returned hand over. An unknown value is shown as it is,
// so a new type is never hidden. (Broker movements have their own
// movementTypeLabel further down.)
function cashTypeLabel(type) {
  const kind = String(type ?? "");
  if (kind === "increase") return t("increase");
  if (kind === "reduce") return t("expense");
  if (kind === "handover") return t("handOver");
  if (kind === "handover_return") return t("handoverReturn");
  return kind;
}

// The money a policy row contributes to a cash ledger: its price while active,
// or - once annulled - only the annulment fee the channel actually kept. That
// fee is kept only when the BROKER paid it; an employee-fault tax is docked from
// the payroll and a no-fault annulment is free, so both refunded the whole price
// and left nothing behind (the server sums cash the same way, see
// annulledChannelAmount in the server's TierEndpoints.js). A walk-in policy
// writes no row to cash_transactions, so the combined Transactions table reads
// it from the policy itself.
function policyLedgerAmount(policy) {
  if (!policy) return 0;
  if (Number(policy.Annulled) !== 1) return Number(policy.Price) || 0;
  const payer = String(policy.AnnulReason || "").trim().toLowerCase();
  if (payer !== "broker") return 0;
  // A row from before the fee column has no stored tax: its price IS the tax
  // while it is annulled, so that is what the channel kept (same fallback as
  // annulledChannelAmount on the server).
  const raw = policy.AnnulFee;
  const fee =
    raw === null || raw === undefined || raw === "" ? NaN : Number(raw);
  return Number.isFinite(fee) ? fee : Number(policy.Price) || 0;
}

// One row of the combined Transactions table for an insurance policy.
function policyTransactionRow(policy, type) {
  const row = policy || {};
  return {
    ...row,
    Type: type,
    Source: "insurance",
    Amount: policyLedgerAmount(row),
    Currency: row.CurrencyType,
    Username: row.Author,
    CreatedAt: row.CreationDate,
    Reason: row.Reason,
  };
}

// The Transactions table is the day's full ledger: every walk-in policy (cash
// or card), every broker-funded policy, the broker payments (manual increases
// and hand-overs) and the drawer's own manual movements (increases, expenses
// and hand-overs). A policy's correction rows are still not listed - the
// policy is shown once, at its current price.
function combinedCashTransactions(data) {
  const source = data || {};
  const rows = [];
  for (const tx of source.transactions || []) {
    rows.push({ ...tx, Source: "cash" });
  }
  for (const policy of source.cashInsurances || []) {
    rows.push(policyTransactionRow(policy, "policy_cash"));
  }
  for (const policy of source.cardInsurances || []) {
    rows.push(policyTransactionRow(policy, "policy_card"));
  }
  for (const policy of source.brokerInsurances || []) {
    rows.push(policyTransactionRow(policy, "policy_broker"));
  }
  for (const tx of source.brokerCashTransactions || []) {
    // A top-up, a hand-over taken FROM Cash from Brokers (and its return), or an
    // expense paid out of that money (a salary). The row keeps the server's own
    // Type, so a hand-over or an expense is not mistaken for money in.
    const kind = String((tx && tx.Type) || "increase");
    rows.push({
      ...tx,
      Type:
        kind === "handover"
          ? "broker_cash_handover"
          : kind === "handover_return"
          ? "broker_cash_handover_return"
          : kind === "reduce"
          ? "broker_cash_expense"
          : "broker_increase",
      Source: "broker",
    });
  }
  for (const tx of source.brokerHandovers || []) {
    rows.push({ ...tx, Type: "broker_handover", Source: "broker" });
  }
  return rows.sort((a, b) => {
    const byDate = String(b.CreatedAt || "").localeCompare(
      String(a.CreatedAt || "")
    );
    if (byDate !== 0) return byDate;
    return (Number(b.id) || 0) - (Number(a.id) || 0);
  });
}

// The Type label of a combined Transactions row. Unknown values fall back to
// the cash ledger label so a new ledger type is never hidden.
function transactionTypeLabel(row) {
  const kind = String((row && row.Type) || "");
  if (kind === "policy_cash") return t("transactionPolicyCash");
  if (kind === "policy_card") return t("transactionPolicyCard");
  if (kind === "policy_broker") return t("transactionPolicyBroker");
  if (kind === "broker_increase") return t("increase");
  if (kind === "broker_handover") return t("handOver");
  if (kind === "broker_cash_handover") return t("handOver");
  if (kind === "broker_cash_handover_return") return t("handoverReturn");
  if (kind === "broker_cash_expense") return t("expense");
  return cashTypeLabel(kind);
}

// The Type cell: the label plus the broker's name for a broker-funded row.
function transactionTypeCell(row) {
  const wrap = el("span", null, { class: "movement-type" });
  wrap.appendChild(el("span", transactionTypeLabel(row)));
  if (row && row.BrokerName) {
    wrap.appendChild(el("span", ` — ${row.BrokerName}`, { class: "muted" }));
  }
  return wrap;
}

// Row tint of a combined row. Policy sales and broker payments are money in
// (green), an expense is money out (red), a hand-over is amber.
function transactionRowClass(row) {
  const kind = String((row && row.Type) || "");
  if (
    kind === "policy_cash" ||
    kind === "policy_card" ||
    kind === "policy_broker" ||
    kind === "broker_increase"
  ) {
    return cashLedgerRowClass(
      "increase",
      row && row.Amount,
      row && row.Currency,
      row && row.Reason
    );
  }
  if (kind === "broker_handover") {
    return cashLedgerRowClass(
      "handover",
      row && row.Amount,
      row && row.Currency,
      row && row.Reason
    );
  }
  if (kind === "broker_cash_handover") {
    return cashLedgerRowClass(
      "handover",
      row && row.Amount,
      row && row.Currency,
      row && row.Reason
    );
  }
  if (kind === "broker_cash_handover_return") {
    return cashLedgerRowClass(
      "handover_return",
      row && row.Amount,
      row && row.Currency,
      row && row.Reason
    );
  }
  if (kind === "broker_cash_expense") {
    return cashLedgerRowClass(
      "reduce",
      row && row.Amount,
      row && row.Currency,
      row && row.Reason
    );
  }
  return cashLedgerRowClass(
    kind,
    row && row.Amount,
    row && row.Currency,
    row && row.Reason
  );
}

// ---------------------------------------------------------------------------
// Per-type, per-price counts for the collapsible section headings
// ---------------------------------------------------------------------------
// Every collapsible ledger table shows what it holds in its heading, grouped by
// type and then by price tier - "Increase: 10× 40 EUR, 20× 25 EUR" - so the
// day's prices can be read without opening anything. The type order is fixed (a
// type the order does not name yet still appears, after the known ones) so the
// heading reads the same way every day.

// The type a cash-ledger row is counted under. An annulment is a policy
// movement, not ordinary money in or out of the drawer: its reason says
// "Annul <blanc>", so it is counted as its own type instead of swelling the
// Increase or Expense total next to it.
function cashLedgerCountKind(tx) {
  const reason = String((tx && tx.Reason) || "").trim();
  if (/^annul\b/i.test(reason)) return "annul";
  return String((tx && tx.Type) || "");
}

const CASH_LEDGER_COUNT_ORDER = [
  "increase",
  "reduce",
  "handover",
  "handover_return",
  "annul",
];

// Who paid the annulment fee, as the Status column names it: "broker",
// "worker" or "none" (no fault). Anything else is a legacy row without a payer.
const ANNUL_PAYER_KINDS = ["broker", "worker", "none"];

function annulPayerKey(value) {
  const payer = String(value || "").trim().toLowerCase();
  return ANNUL_PAYER_KINDS.includes(payer) ? payer : "";
}

// The parenthesised payer of an annulment (" (Broker)" ...), or "" when the row
// carries no known payer. The Status column and the heading counts share it, so
// the two can never word the payer differently.
function annulPayerSuffix(value) {
  const payer = annulPayerKey(value);
  return payer ? ` (${t(`annul.payer.${payer}`)})` : "";
}

// The type a card payment is counted under: a policy still standing is
// "active"; an annulled one is counted per who paid the fee, so the annulled
// types stay apart from each other and from the normal payments.
function cardPaymentStatusKind(item) {
  if (!item) return "";
  if (item.Deleted) return "deleted";
  if (!item.Annulled) return "active";
  const payer = annulPayerKey(item.AnnulReason);
  return payer ? `annulled-${payer}` : "annulled";
}

const CARD_PAYMENT_STATUS_ORDER = [
  "active",
  "annulled-worker",
  "annulled-broker",
  "annulled-none",
  "annulled",
  "deleted",
];

// Every row of a table grouped by type and then by its price tier (amount and
// currency): [{ kind, tiers: [{ amount, currency, count }] }]. Rows stored as a
// string ("40.00") and as a number (40) land in the same tier, and a currency
// keeps its own tiers together, biggest price first - exactly how the heading
// reads them.
function groupRowsByKindAndTier(items, kindOf, tierOf, order) {
  const groups = new Map();
  for (const item of items || []) {
    const kind = kindOf(item);
    if (!kind) continue;
    const tier = tierOf(item) || {};
    const amount = Number(tier.amount) || 0;
    const currency = String(tier.currency || "EUR").toUpperCase();
    if (!groups.has(kind)) groups.set(kind, new Map());
    const tiers = groups.get(kind);
    const key = `${currency}|${amount}`;
    const seen = tiers.get(key);
    if (seen) seen.count += 1;
    else tiers.set(key, { amount, currency, count: 1 });
  }
  const rank = (kind) => {
    const index = order.indexOf(kind);
    return index === -1 ? order.length : index;
  };
  // The sort is stable, so the unnamed types keep the order they first appear.
  return [...groups]
    .map(([kind, tiers]) => ({
      kind,
      tiers: [...tiers.values()].sort((a, b) =>
        a.currency === b.currency
          ? b.amount - a.amount
          : a.currency.localeCompare(b.currency)
      ),
    }))
    .sort((a, b) => rank(a.kind) - rank(b.kind));
}

// The Current cash ledger's rows grouped per type and price (the Amount column).
function cashLedgerTypeTiers(items) {
  return groupRowsByKindAndTier(
    items,
    cashLedgerCountKind,
    (tx) => ({ amount: tx && tx.Amount, currency: tx && tx.Currency }),
    CASH_LEDGER_COUNT_ORDER
  );
}

// The Card payments rows grouped per status and price (the Price column).adawdawd
function cardPaymentStatusTiers(items) {
  return groupRowsByKindAndTier(
    items,
    cardPaymentStatusKind,
    (item) => ({ amount: item && item.Price, currency: item && item.CurrencyType }),
    CARD_PAYMENT_STATUS_ORDER
  );
}

// A price as a heading shows it: "40", "25.5", "12.75". The tables keep the
// cents everywhere else (money()); a heading is a summary, so a whole amount is
// not padded with ".00".
function compactMoney(value) {
  const n = Number(value);
  return Number.isFinite(n) ? String(Math.round(n * 100) / 100) : "0";
}

// One type's price tiers as the heading words them:
// "Increase: 10× 40 EUR, 20× 25 EUR".
function formatTierGroup(group, labelOf) {
  const tiers = group.tiers
    .map(
      (tier) => `${tier.count}× ${compactMoney(tier.amount)} ${tier.currency}`
    )
    .join(", ");
  return `${labelOf(group.kind)}: ${tiers}`;
}

// The heading label of a cash-ledger count. An annulment keeps its own name so
// it is never read as an Increase or an Expense.
function cashLedgerCountLabel(kind) {
  return kind === "annul" ? t("annulments") : cashTypeLabel(kind);
}

// The heading label of a card-payment count, worded exactly like the table's
// Status column: "Annulled (Broker)", "Annulled (Worker)", "Annulled (No
// fault)", with "Active" for a payment that is still standing.
function cardPaymentStatusCountLabel(kind) {
  if (kind === "active") return t("active");
  if (kind === "deleted") return t("deleted");
  const payer = String(kind).startsWith("annulled-")
    ? String(kind).slice("annulled-".length)
    : "";
  return `${t("annulled")}${annulPayerSuffix(payer)}`;
}

function openModal(title, bodyNode) {
  ModalTitle.textContent = title;
  ModalBody.replaceChildren(bodyNode);
  ModalBackdrop.classList.remove("hidden");
  // Focus the first form control so the field is immediately targetable,
  // avoiding the "loses focus / cannot be clicked" symptom when a form opens.
  const focusTarget = ModalBody.querySelector("input, select, textarea");
  if (focusTarget) focusTarget.focus();
}
function closeModal() {
  ModalBackdrop.classList.add("hidden");
}
ModalClose.addEventListener("click", closeModal);
ModalBackdrop.addEventListener("click", (e) => {
  if (e.target === ModalBackdrop) closeModal();
});
// Escape hotkey: hide the open window (e.g. broker pricing editor).
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  if (ModalBackdrop.classList.contains("hidden")) return;
  e.preventDefault();
  closeModal();
});

// ---------------------------------------------------------------------------
// Form helpers
// ---------------------------------------------------------------------------
let fieldIdCounter = 0;
function field(labelText, inputNode) {
  const wrap = el("div", null, { class: "field" });
  // Link the label to its control so clicking the caption focuses (and thus
  // targets) the input. Without the `for`/`id` pairing a click on the label
  // does nothing, which made fields feel untargetable.
  // A control can be a wrapper around the real input (a password field carries
  // its eye button, see passwordField), so the label follows `focusTarget`.
  const focusable = inputNode.focusTarget || inputNode;
  const id = `fld-${++fieldIdCounter}-${Date.now()}`;
  const label = el("label", labelText);
  label.setAttribute("for", id);
  focusable.id = focusable.id || id;
  wrap.appendChild(label);
  wrap.appendChild(inputNode);
  return wrap;
}
function input(type, value, placeholder) {
  // A date field always reads dd/mm/yyyy, whatever locale the PC runs in (see
  // renderer/dateField.js). The wrapper behaves like the input it replaces:
  // `.value` is the ISO string, "change" events bubble and min/max pass through.
  if (
    (type === "date" || type === "datetime-local") &&
    typeof createDateField === "function"
  ) {
    return createDateField({
      mode: type === "datetime-local" ? "datetime" : "date",
      value: value === undefined || value === null ? "" : value,
    });
  }
  const node = el("input");
  node.type = type || "text";
  if (value !== undefined && value !== null) node.value = value;
  if (placeholder) node.placeholder = placeholder;
  return node;
}

// A checkbox presented as a pill toggle, matching the compare-field toggles on
// the reconcile daily report: the whole pill is the hit area and the round tick
// on the left says whether it is on. The native checkbox stays inside the
// <label>, so `.checked`, "change" events and disabled all keep working; the
// wrapper exposes it as `.input` to the callers that need to read or set it.
function checkboxToggle(labelText, checked, existingInput) {
  const box = existingInput || input("checkbox");
  if (!existingInput) box.checked = !!checked;
  const wrap = el("label", null, { class: "checkbox-toggle" });
  wrap.appendChild(box);
  wrap.appendChild(el("span", labelText || ""));
  wrap.input = box;
  return wrap;
}


// Password input plus its eye button, laid out by .password-row (app.css) so the
// eye sits inside the field's right edge. Returns the wrapper; `focusTarget`
// lets field() point the label at the input inside it, and buildForm() reads the
// value from the same node.
function passwordField(value, placeholder) {
  const wrap = el("div", null, { class: "password-row" });
  const pass = input("password", value, placeholder);
  const eye = el("button", null, { class: "pw-toggle", type: "button" });
  eye.innerHTML = PASSWORD_EYE_ICON_SVG;
  eye.setAttribute("aria-pressed", "false");
  wrap.appendChild(pass);
  wrap.appendChild(eye);
  wrap.focusTarget = pass;
  setupPasswordToggle(eye, pass);
  return wrap;
}
function select(options, value) {
  const node = el("select");
  for (const opt of options) {
    const o = el("option", opt.label, { value: opt.value });
    if (String(opt.value) === String(value)) o.selected = true;
    node.appendChild(o);
  }
  return node;
}
function textarea(value, placeholder) {
  const node = el("textarea");
  node.value = value || "";
  if (placeholder) node.placeholder = placeholder;
  return node;
}

// Editable list of emails: one input per address with a remove button, plus an
// "add" button. Call `.getValues()` on the returned node to read the result.
function emailListEditor(initial) {
  const wrap = el("div", null, { class: "email-list-editor" });
  const rows = el("div", null, { class: "email-list-rows" });
  wrap.appendChild(rows);

  function addRow(value, focus) {
    const row = el("div", null, { class: "email-list-row" });
    const inp = input("email", value || "", "name@example.com");
    const rm = el("button", "✕", {
      class: "small danger",
      type: "button",
      title: t("delete"),
    });
    rm.addEventListener("click", () => row.remove());
    row.appendChild(inp);
    row.appendChild(rm);
    rows.appendChild(row);
    if (focus) inp.focus();
  }

  (initial || []).forEach((e) => addRow(e));
  if (!initial || initial.length === 0) addRow("");

  const addBtn = el("button", "+ Add email", {
    class: "small secondary",
    type: "button",
  });
  addBtn.addEventListener("click", () => addRow("", true));
  wrap.appendChild(addBtn);

  wrap.getValues = () => {
    const seen = new Set();
    const out = [];
    rows.querySelectorAll("input").forEach((i) => {
      const v = i.value.trim();
      const key = v.toLowerCase();
      if (v && !seen.has(key)) {
        seen.add(key);
        out.push(v);
      }
    });
    return out;
  };
  return wrap;
}

// Editable list of blanc batches: one "start - end" row per batch, a remove
// button per row and an "add batch" button. `.getValues()` returns
// [{ RangeStart, RangeEnd }] for every row with at least one field filled in
// (the server validates the numbers and rejects overlapping ranges).
function batchListEditor(initial) {
  const wrap = el("div", null, { class: "batch-list-editor" });
  const rows = el("div", null, { class: "batch-list-rows" });
  wrap.appendChild(rows);

  function addRow(batch, focus) {
    const row = el("div", null, { class: "batch-list-row" });
    const start = input("number", batch ? batch.RangeStart : "", t("rangeStart"));
    const end = input("number", batch ? batch.RangeEnd : "", t("rangeEnd"));
    start.min = "0";
    end.min = "0";
    start.dataset.role = "start";
    end.dataset.role = "end";
    const rm = el("button", "✕", {
      class: "small danger",
      type: "button",
      title: t("delete"),
    });
    rm.addEventListener("click", () => row.remove());
    row.appendChild(start);
    row.appendChild(el("span", "–", { class: "muted" }));
    row.appendChild(end);
    row.appendChild(rm);
    rows.appendChild(row);
    if (focus) start.focus();
  }

  (initial || []).forEach((b) => addRow(b));
  if (!initial || initial.length === 0) addRow(null);

  const addBtn = el("button", t("addBatch"), {
    class: "small secondary",
    type: "button",
  });
  addBtn.addEventListener("click", () => addRow(null, true));
  wrap.appendChild(addBtn);

  wrap.getValues = () => {
    const out = [];
    rows.querySelectorAll(".batch-list-row").forEach((r) => {
      const s = r.querySelector('[data-role="start"]').value.trim();
      const e = r.querySelector('[data-role="end"]').value.trim();
      if (s || e) out.push({ RangeStart: s, RangeEnd: e });
    });
    return out;
  };
  return wrap;
}

function buildForm(spec, onSubmit, submitLabel) {
  const form = el("form");
  const values = {};
  const holders = {};
  for (const s of spec) {
    let control;
    if (s.type === "emails") control = emailListEditor(s.value);
    else if (s.type === "batches") control = batchListEditor(s.value);
    else if (s.type === "select") control = select(s.options, s.value);
    else if (s.type === "textarea") control = textarea(s.value, s.placeholder);
    else if (s.type === "password") control = passwordField(s.value, s.placeholder);
    else if (s.type === "checkbox") {
      control = input("checkbox");
      control.checked = !!s.value;
    } else control = input(s.type, s.value, s.placeholder);
    if (s.step !== undefined && s.step !== null) control.step = s.step;
    // A date field can be bounded: the broker top-up's date picker opens on
    // today and must not name a day that has not happened yet.
    if (s.min !== undefined && s.min !== null) control.min = s.min;
    if (s.max !== undefined && s.max !== null) control.max = s.max;
    if (s.readonly) control.readOnly = true;
    // A disabled control is shown but cannot be changed (e.g. the broker of an
    // annulled policy, which the server refuses to move). buildForm still reads
    // its value, so an unchanged field simply travels back as a no-op.
    if (s.disabled) control.disabled = true;
    control.dataset.key = s.key;
    values[s.key] = control;
    if (s.type === "checkbox") {
      // A checkbox is a pill toggle, like the reconcile compare toggles. The
      // .field holder keeps the modal's spacing.
      const holder = el("div", null, { class: "field" });
      holder.appendChild(checkboxToggle(s.label, null, control));
      holders[s.key] = holder;
      form.appendChild(holder);
    } else {
      const holder = field(s.label, control);
      holders[s.key] = holder;
      form.appendChild(holder);
    }
  }
  // A spec may say when it applies (visibleWhen). Its field stays in the form
  // but is hidden while the condition is false, and its value is left out of
  // the payload: a field the admin cannot see must never send a stale value.
  const isShown = (s) =>
    typeof s.visibleWhen !== "function" || Boolean(s.visibleWhen(values));
  const syncVisibility = () => {
    for (const s of spec) {
      if (typeof s.visibleWhen !== "function") continue;
      const holder = holders[s.key];
      const shown = isShown(s);
      if (holder.style) holder.style.display = shown ? "" : "none";
      else if (holder.classList) holder.classList.toggle("hidden", !shown);
    }
  };
  for (const s of spec) {
    if (
      typeof s.visibleWhen !== "function" &&
      typeof s.onChange !== "function"
    ) {
      continue;
    }
    const c = values[s.key];
    const node = c.focusTarget || c;
    if (!node || typeof node.addEventListener !== "function") continue;
    const handleChange = () => {
      if (typeof s.onChange === "function") s.onChange(values);
      syncVisibility();
    };
    node.addEventListener("change", handleChange);
    if (node.type !== "checkbox") node.addEventListener("input", handleChange);
  }
  syncVisibility();
  const submit = el("button", submitLabel || t("save"), { type: "submit" });
  form.appendChild(submit);

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    submit.disabled = true;
    const payload = {};
    for (const s of spec) {
      // A hidden field (visibleWhen false) is not part of the payload.
      if (typeof s.visibleWhen === "function" && !isShown(s)) continue;
      const c = values[s.key];
      // The password control is a wrapper (input + eye button): read the input.
      const node = c.focusTarget || c;
      if (s.type === "emails" || s.type === "batches") {
        payload[s.key] = c.getValues();
      } else if (node.type === "checkbox") payload[s.key] = node.checked;
      else if (s.type === "number") payload[s.key] = Number(node.value);
      else payload[s.key] = node.value;
    }
    try {
      await onSubmit(payload);
    } catch (err) {
      toast(err.message, "error");
    } finally {
      submit.disabled = false;
    }
  });

  return form;
}

// ---------------------------------------------------------------------------
// Table helper (with optional per-row action buttons)
//
// `actions` is an array (or a function returning one) of
//   { label, class, onClick, hover?, icon? }
// A normal action renders as a small button. One flagged `hover: true` renders
// as an icon button (default "×", or `icon` - the edit pencil "✎") that stays
// invisible until the row is hovered - see the row-hover-x rules in app.css.
//
// `options.revealActions` additionally hides ALL of the row's action buttons
// until the row is hovered or something inside it has the keyboard focus (the
// row-hover-actions rules in app.css). The lists that are read far more often
// than acted on - Brokers, Users and Branches - use it so their buttons never
// clutter the table.
// ---------------------------------------------------------------------------
// The blanc number a table row is about, when it is about a policy: the row's
// own BlancNumber column, or the blanc a cash-ledger reason points at
// ("<blanc>", "Edit <blanc>", "Annul <blanc>"). Used to mark a policy whose
// files never reached the broker.
function tableRowBlancNumber(item) {
  if (!item || typeof item !== "object") return "";
  const direct = String(item.BlancNumber ?? item.blancNumber ?? "").trim();
  if (direct) return direct;
  const reason = String(item.Reason ?? item.reason ?? "").trim();
  const match = /(\d{6})\s*$/.exec(reason);
  return match ? match[1] : "";
}

function renderTable(items, columns, actions, rowClass, onRowClick, options) {
  if (!items || items.length === 0) {
    return el("p", t("noData"), { class: "muted" });
  }
  const opts = options || {};
  // -------------------------------------------------------------------------
  // Column resizing
  //
  // Every header cell can be dragged at its right edge (the strip painted by
  // the .col-resizable rules in app.css). The chosen widths are kept in
  // localStorage under a stable table id - options.tableId when the caller
  // gives one, otherwise the column keys - so the next render (a sort, a
  // reload, a new day, a rebuilt tab) draws the table the same way. The grab
  // strip is a CSS pseudo-element, not a child node, so it never changes a
  // header's text or the filter input some headers carry.
  // -------------------------------------------------------------------------
  const TABLE_WIDTHS_STORAGE_KEY = "tableColumnWidths";
  const MIN_COLUMN_WIDTH = 40;
  const RESIZE_EDGE_PX = 8;
  const ACTIONS_COLUMN_ID = "__actions";
  const columnSlots = columns.map((c, i) =>
    String(c.key || c.sortKey || `col${i}`)
  );
  // Repeated keys (the users table has two BrokerId columns with different
  // sort keys) get their position appended so each keeps a width of its own.
  columnSlots.forEach((id, i) => {
    if (columnSlots.indexOf(id) !== columnSlots.lastIndexOf(id)) {
      columnSlots[i] = `${id}:${i}`;
    }
  });
  if (actions) columnSlots.push(ACTIONS_COLUMN_ID);
  const tableKey =
    (typeof opts.tableId === "string" && opts.tableId.trim()) ||
    columnSlots.join("|");

  const readColumnWidths = () => {
    if (typeof localStorage === "undefined" || !localStorage) return {};
    try {
      const raw = localStorage.getItem(TABLE_WIDTHS_STORAGE_KEY);
      if (!raw) return {};
      const all = JSON.parse(raw);
      const mine = all && typeof all === "object" ? all[tableKey] : null;
      return mine && typeof mine === "object" && !Array.isArray(mine)
        ? mine
        : {};
    } catch (err) {
      // Unreadable or blocked storage: start from the automatic widths.
      return {};
    }
  };

  const writeColumnWidths = (widths) => {
    if (typeof localStorage === "undefined" || !localStorage) return;
    try {
      let all = {};
      try {
        const raw = localStorage.getItem(TABLE_WIDTHS_STORAGE_KEY);
        const parsed = raw ? JSON.parse(raw) : null;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          all = parsed;
        }
      } catch (err) {
        all = {};
      }
      all[tableKey] = widths;
      localStorage.setItem(TABLE_WIDTHS_STORAGE_KEY, JSON.stringify(all));
    } catch (err) {
      // Storage blocked or full: the widths still hold for this render.
    }
  };

  const storedWidths = readColumnWidths();
  const storedWidth = (slot) => {
    const n = Number(storedWidths && storedWidths[slot]);
    return Number.isFinite(n) && n > 0
      ? Math.max(MIN_COLUMN_WIDTH, Math.round(n))
      : 0;
  };

  const table = el("table", null, { class: "col-resizable" });
  const thead = el("thead");
  const headRow = el("tr");
  // The header cells in column order with the storage slot of each, so a drag
  // can freeze every column and remember the whole layout.
  const headerCells = [];
  const headerSlots = [];
  let suppressSortClick = false;
  let resizingColumn = false;
  const measureColumn = (th) => {
    if (!th) return 0;
    try {
      if (typeof th.getBoundingClientRect === "function") {
        const rect = th.getBoundingClientRect();
        if (rect && Number.isFinite(rect.width) && rect.width > 0) {
          return rect.width;
        }
      }
    } catch (err) {
      // Fall through to offsetWidth below.
    }
    return Number.isFinite(th.offsetWidth) && th.offsetWidth > 0
      ? th.offsetWidth
      : 0;
  };

  const applyColumnWidth = (th, width) => {
    const value = `${Math.max(MIN_COLUMN_WIDTH, Math.round(width))}px`;
    try {
      if (th && th.style) th.style.width = value;
      else if (th && typeof th.setAttribute === "function") {
        th.setAttribute("style", `width: ${value}`);
      }
    } catch (err) {
      // A node without styling keeps its automatic width.
    }
  };

  const columnWidthOf = (th) => {
    if (!th) return 0;
    const inline =
      th.style && typeof th.style.width === "string"
        ? parseFloat(th.style.width)
        : NaN;
    if (Number.isFinite(inline) && inline > 0) return inline;
    return measureColumn(th);
  };

  const resizeListenTarget = () => {
    if (
      typeof window !== "undefined" &&
      window &&
      typeof window.addEventListener === "function"
    ) {
      return window;
    }
    if (
      typeof document !== "undefined" &&
      document &&
      typeof document.addEventListener === "function"
    ) {
      return document;
    }
    return null;
  };

  const setBodyResizing = (active) => {
    if (
      typeof document === "undefined" ||
      !document ||
      !document.body ||
      !document.body.classList
    ) {
      return;
    }
    if (active) document.body.classList.add("col-resizing");
    else document.body.classList.remove("col-resizing");
  };

  const startColumnResize = (downEvent, th) => {
    if (typeof downEvent.preventDefault === "function") {
      downEvent.preventDefault();
    }
    if (typeof downEvent.stopPropagation === "function") {
      downEvent.stopPropagation();
    }
    const cells = headerCells.slice();
    const slots = headerSlots.slice();
    // Freeze every column at its current width before switching to the fixed
    // layout, so only the dragged boundary moves.
    const startWidths = cells.map((cell) => measureColumn(cell));
    if (!cells.length || startWidths.some((w) => !(w > 0))) return;
    cells.forEach((cell, i) => applyColumnWidth(cell, startWidths[i]));
    table.classList.add("col-widths-fixed");
    table.classList.add("col-resizing");
    if (th.classList && typeof th.classList.add === "function") {
      th.classList.add("col-dragging");
    }
    setBodyResizing(true);
    resizingColumn = true;
    suppressSortClick = true;
    const draggedIndex = cells.indexOf(th);
    const startX = Number(downEvent.clientX) || 0;
    const startWidth =
      startWidths[draggedIndex] > 0
        ? startWidths[draggedIndex]
        : measureColumn(th);
    let currentWidth = Math.round(startWidth);
    let lastX = startX;

    const onPointerMove = (moveEvent) => {
      if (!moveEvent) return;
      const x = Number(moveEvent.clientX);
      if (Number.isFinite(x)) lastX = x;
      const next = Math.max(
        MIN_COLUMN_WIDTH,
        Math.round(startWidth + (lastX - startX))
      );
      if (next === currentWidth) return;
      currentWidth = next;
      applyColumnWidth(th, currentWidth);
      if (typeof moveEvent.preventDefault === "function") {
        try {
          moveEvent.preventDefault();
        } catch (err) {
          // A synthetic move event cannot always be cancelled.
        }
      }
    };

    const finish = () => {
      const target = resizeListenTarget();
      if (target && typeof target.removeEventListener === "function") {
        target.removeEventListener("pointermove", onPointerMove);
        target.removeEventListener("pointerup", finish);
        target.removeEventListener("pointercancel", finish);
      }
      table.classList.remove("col-resizing");
      if (th.classList && typeof th.classList.remove === "function") {
        th.classList.remove("col-dragging");
      }
      setBodyResizing(false);
      resizingColumn = false;
      // Remember every column's width, so the next render reproduces the
      // whole table exactly as it was left.
      const widths = {};
      cells.forEach((cell, i) => {
        const w = Math.round(columnWidthOf(cell));
        if (w >= MIN_COLUMN_WIDTH) widths[slots[i]] = w;
      });
      if (Object.keys(widths).length) writeColumnWidths(widths);
      // The click that follows a drag must not sort the column. If no click
      // arrives (the pointer left the header), the guard clears next turn.
      if (typeof setTimeout === "function") {
        setTimeout(() => {
          suppressSortClick = false;
        }, 0);
      } else {
        suppressSortClick = false;
      }
    };

    const target = resizeListenTarget();
    if (target && typeof target.addEventListener === "function") {
      target.addEventListener("pointermove", onPointerMove);
      target.addEventListener("pointerup", finish);
      target.addEventListener("pointercancel", finish);
    }
    // In the browser pointer capture keeps the moves coming when the pointer
    // leaves the header; the test fakes have no capture API.
    if (typeof th.setPointerCapture === "function") {
      try {
        if (downEvent.pointerId !== undefined) {
          th.setPointerCapture(downEvent.pointerId);
        }
      } catch (err) {
        // Ignore a pointer that is already gone.
      }
    }
  };

  const wireColumnResize = (th) => {
    if (typeof th.addEventListener !== "function") return;
    th.addEventListener("pointerdown", (event) => {
      if (!event) return;
      if (event.button !== undefined && event.button !== 0) return;
      if (resizingColumn) return;
      if (typeof th.getBoundingClientRect !== "function") return;
      let rect = null;
      try {
        rect = th.getBoundingClientRect();
      } catch (err) {
        return;
      }
      const x = Number(event.clientX);
      if (!rect || !Number.isFinite(x) || !Number.isFinite(rect.right)) return;
      const distance = rect.right - x;
      if (distance < -2 || distance > RESIZE_EDGE_PX) return;
      startColumnResize(event, th);
    });
  };

  columns.forEach((c, columnIndex) => {
    // A column may replace its plain label with a live node: the brokers
    // table's "Name" header (and the users table's "Username" header) is a
    // filter input. Everything else keeps the ordinary text label.
    const headerNode =
      typeof c.headerRender === "function" ? c.headerRender() : null;
    const th = el(
      "th",
      headerNode ? null : c.label + (c.headerSuffix ? ` ${c.headerSuffix}` : "")
    );
    if (headerNode) {
      th.appendChild(headerNode);
      // A filter header replaces the label, but the column can still sort: the
      // arrow stays next to the input so the current order is visible.
      if (c.headerSortSuffix) {
        th.appendChild(
          el("span", c.headerSortSuffix, { class: "table-header-sort-arrow" })
        );
      }
    }
    const slot = columnSlots[columnIndex];
    const saved = storedWidth(slot);
    if (saved > 0) {
      applyColumnWidth(th, saved);
      table.classList.add("col-widths-fixed");
    }
    headerCells.push(th);
    headerSlots.push(slot);
    wireColumnResize(th);
    if (typeof c.onHeaderClick === "function") {
      th.classList.add("sortable");
      th.addEventListener("click", () => {
        // A click that ends a column drag must not toggle the sort order.
        if (suppressSortClick) {
          suppressSortClick = false;
          return;
        }
        c.onHeaderClick();
      });
    }
    headRow.appendChild(th);
  });
  if (actions) {
    const actionHeader = el("th", t("actions"));
    const savedActionWidth = storedWidth(ACTIONS_COLUMN_ID);
    if (savedActionWidth > 0) {
      applyColumnWidth(actionHeader, savedActionWidth);
      table.classList.add("col-widths-fixed");
    }
    headerCells.push(actionHeader);
    headerSlots.push(ACTIONS_COLUMN_ID);
    wireColumnResize(actionHeader);
    headRow.appendChild(actionHeader);
  }
  thead.appendChild(headRow);
  table.appendChild(thead);

  const tbody = el("tbody");
  for (const item of items) {
    const extraClass = typeof rowClass === "function" ? rowClass(item) : "";
    const rowClasses = [extraClass].filter(Boolean);
    if (typeof onRowClick === "function") rowClasses.push("row-clickable");
    const row = el("tr", null, rowClasses.length ? { class: rowClasses.join(" ") } : null);
    if (typeof onRowClick === "function") {
      row.addEventListener("click", (event) => {
        // Row clicks open the row's own view, but buttons inside the row
        // (e.g. the broker name link and the action buttons) keep their action.
        if (event.target.closest("button")) return;
        onRowClick(item, event);
      });
    }
    columns.forEach((c) => {
      let value = item[c.key];
      if (c.format) value = c.format(value, item);
      if (typeof c.onClick === "function") {
        const link = el("button", value ?? "", {
          class: "link-button",
          type: "button",
        });
        link.addEventListener("click", () => c.onClick(item));
        const linkCell = el("td");
        linkCell.appendChild(link);
        row.appendChild(linkCell);
        return;
      }
      if (typeof c.render === "function") {
        const cell = el("td");
        const node = c.render(value, item);
        if (node) cell.appendChild(node);
        row.appendChild(cell);
        return;
      }
      const cellClass =
        typeof c.cellClass === "function" ? c.cellClass(item) : "";
      row.appendChild(
        el("td", value ?? "", cellClass ? { class: cellClass } : null)
      );
    });

    // A policy whose files never reached the broker is marked on its own row:
    // the insurance is saved, the documents are not. Rows carry the blanc either
    // as a column or inside a ledger reason ("<blanc>", "Edit <blanc>", ...).
    // The helpers are looked up defensively because the table is also cut out of
    // this file and run on its own by the UI tests.
    if (typeof tableRowBlancNumber === "function" && typeof appendReplyEmailPill === "function") {
      const rowBlanc = tableRowBlancNumber(item);
      if (rowBlanc) appendReplyEmailPill(row.firstChild, rowBlanc);
    }

    if (actions) {
      const rowActions =
        typeof actions === "function" ? actions(item) : actions;
      if (rowActions && rowActions.length) {
        const td = el("td");
        // See the renderTable comment: a table that only shows its buttons while
        // the row is hovered gets the extra wrapper class.
        const wrap = el("div", null, {
          class:
            options && options.revealActions
              ? "row actions row-hover-actions"
              : "row actions",
        });
        rowActions.forEach((a) => {
          // A hover action is an icon button (the delete "X") that only shows
          // while the row is hovered, so a long list stays readable and a
          // destructive click is never one stray click away. Its label becomes
          // the tooltip / accessible name, since the button shows the icon.
          if (a.hover) {
            const btn = el("button", a.icon || "×", {
              class: `row-hover-x ${a.class || "danger"}`,
              type: "button",
              title: a.label,
              "aria-label": a.label,
            });
            btn.addEventListener("click", () => a.onClick(item));
            wrap.appendChild(btn);
            return;
          }
          const actionAttrs = { class: `small ${a.class || "secondary"}` };
          if (a.title) actionAttrs.title = a.title;
          // Only the visible label is used for a normal action button, so the
          // title doubles as its tooltip (the cut-off action uses one).
          const btn = el("button", a.label, actionAttrs);
          if (a.title) btn.setAttribute("aria-label", a.label);
          // A row may keep a reference to its button so it can re-label it
          // without rebuilding the table (Bills tab: Skip cutoff / Turn on cutoff).
          if (typeof a.register === "function") a.register(btn);
          btn.addEventListener("click", () => a.onClick(item));
          wrap.appendChild(btn);
        });
        td.appendChild(wrap);
        row.appendChild(td);
      }
    }
    tbody.appendChild(row);
  }
  table.appendChild(tbody);
  return table;
}

// ---------------------------------------------------------------------------
// Sortable tables
//
// A thin wrapper around renderTable: every column with a key is sortable
// unless it sets `sortable: false`. The first click sorts descending (highest
// or newest first), the second click flips it. The sort state lives in the
// caller, so re-rendering a page (a new date, a refresh) keeps the chosen
// order. Columns may give `sortValue` when the displayed text is not what
// should be compared (e.g. a role label vs its number) and `sortType`
// ("text" | "number" | "date") when the value needs explicit handling.
// ---------------------------------------------------------------------------
function tableSortValue(row, column) {
  if (!row) return null;
  const value =
    typeof column.sortValue === "function"
      ? column.sortValue(row)
      : row[column.sortKey || column.key];
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.getTime();
  const text = String(value).trim();
  if (text === "") return null;
  if (column.sortType === "number") {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  if (column.sortType === "date") {
    const t = Date.parse(text.replace(" ", "T"));
    return Number.isNaN(t) ? null : t;
  }
  if (column.sortType === "text") return text;
  // No explicit type: numbers sort numerically, everything else as text.
  const n = Number(value);
  return Number.isFinite(n) ? n : text;
}

function sortTableRows(items, columns, sort) {
  const list = Array.isArray(items) ? [...items] : [];
  if (!sort || !sort.key) return list;
  const column = columns.find((c) => (c.sortKey || c.key) === sort.key);
  if (!column) return list;
  const sign = sort.dir === "asc" ? 1 : -1;
  return list.sort((a, b) => {
    const av = tableSortValue(a, column);
    const bv = tableSortValue(b, column);
    // Empty values sink to the bottom in both directions.
    if (av === null || bv === null) {
      return av === bv ? 0 : av === null ? 1 : -1;
    }
    if (typeof av === "number" && typeof bv === "number") {
      return sign * (av - bv);
    }
    return (
      sign *
      String(av).localeCompare(String(bv), undefined, {
        numeric: true,
        sensitivity: "base",
      })
    );
  });
}

function sortableTable(items, columns, actions, rowClass, onRowClick, options) {
  const opts = options || {};
  const state = opts.sort || { key: null, dir: "desc" };
  const holder = el("div", null, { class: "sortable-table" });
  const render = () => {
    const headerColumns = columns.map((c) => {
      const key = c.sortKey || c.key;
      if (!key || c.sortable === false) return c;
      const suffix =
        state.key !== key ? "" : state.dir === "desc" ? "▼" : "▲";
      return {
        ...c,
        headerSuffix: suffix,
        // A column whose header is a filter input shows the same arrow next to
        // the input instead of inside the label text (see renderTable).
        headerSortSuffix: suffix,
        onHeaderClick: () => {
          state.dir =
            state.key === key && state.dir === "desc" ? "asc" : "desc";
          state.key = key;
          render();
        },
      };
    });
    const sorted = sortTableRows(items, columns, state);
    holder.replaceChildren(
      renderTable(
        sorted,
        headerColumns,
        actions,
        rowClass,
        onRowClick,
        opts
      )
    );
    // Let a caller whose header input filters the rows hide/show them after
    // every (re)render: a sort click rebuilds the table, so the filter has to
    // be re-applied to the new rows.
    if (typeof opts.onRender === "function") opts.onRender(sorted, holder);
  };
  render();
  return holder;
}

// A collapsible table section: the heading stays visible - with the number of
// rows it holds and, when given, a per-type price breakdown such as
// "Increase: 10× 40 EUR, 20× 25 EUR" - and the body only opens when the heading
// is clicked, so a busy day does not bury the rest of the page. A render
// starts collapsed; only the Current cash tab re-opens the folds the user left
// open (see applyCashFoldState).
function collapsibleSection(title, count, nodes, breakdown, foldKey) {
  const details = el("details", null, { class: "collapsible-section" });
  // A stable key lets the Current cash view keep the open/closed state across a
  // rebuild (a new day or branch) instead of folding everything again.
  if (foldKey) details.setAttribute("data-cash-fold", foldKey);
  const summary = el("summary", `${title} (${count})`);
  if (breakdown && breakdown.length > 0) {
    summary.appendChild(
      el("span", `— ${breakdown.join(" · ")}`, { class: "collapsible-counts" })
    );
  }
  details.appendChild(summary);
  const body = el("div", null, { class: "collapsible-body" });
  for (const node of nodes) body.appendChild(node);
  details.appendChild(body);
  return details;
}

// A balance card that starts FOLDED. The heading is the summary; clicking it
// unfolds the figures. Used for the big Current cash reports so a busy day does
// not fill the screen before anything is asked for. options.foldKey lets the tab
// keep the card as the user left it across a day/branch change (see
// applyCashFoldState).
function foldedCard(title, options = {}) {
  const details = el("details", null, {
    class: `balance-card folded-card${options.className ? ` ${options.className}` : ""}`,
  });
  if (options.foldKey) details.setAttribute("data-cash-fold", options.foldKey);
  if (options.hint) details.title = options.hint;
  const summary = el("summary");
  summary.appendChild(el("h3", title));
  details.appendChild(summary);
  return details;
}

// ---------------------------------------------------------------------------
// Edit-insurance price recalculation
// ---------------------------------------------------------------------------
// Changing the duration, the vehicle type or the currency of a policy in the
// edit modal recalculates its price from the same tariffs the add-insurance
// form uses: the broker's tariffs for email (broker-linked) policies - falling
// back to the branch walk-in tariffs when the broker has none, like
// /tariffs/policy-pricing does - and the branch walk-in tariffs for walk-ins. A
// lira policy is priced from the branch's Turkish-lira grid, so switching the
// currency re-prices the policy instead of keeping the euro amount. The stored
// non-Turk fee (+5 EUR / +200 TRY) is added on top, like the add form (the +2
// card fee is visual-only and never added to the price or any balance).
const EDIT_DURATION_OPTIONS = [15, 30, 90];
const EDIT_VEHICLE_TYPES = ["Automobile", "Motor", "Bus", "Trailer"];
// Branch dropdown options for the edit form. Mirrors the login page's branch
// dropdown below, so the lists cannot drift apart.
let EDIT_BRANCHES = ["ГКПП Капитан Андреево", "ГКПП Лесово", "Офис Харманли"];
const EDIT_NON_TURK_FEE = 5;
const EDIT_NON_TURK_FEE_TRY = 200;

// The non-Turk fee is currency-specific: EUR 5, Turkish lira 200.
function editNonTurkFee(currency) {
  return String(currency).toUpperCase() === "TRY"
    ? EDIT_NON_TURK_FEE_TRY
    : EDIT_NON_TURK_FEE;
}

// The express fee recorded on a policy (folded into its Price at creation).
// A tariff recalculation adds it back so editing an express policy's duration
// or vehicle type never silently drops the fee from its price.
function editExpressFee(insurance) {
  if (!insurance) return 0;
  const fee = Number(String(insurance.ExpressFee ?? "").replace(",", "."));
  if (!Number.isFinite(fee) || fee <= 0) return 0;
  return fee;
}

// Stored Otomobil value -> tariff key ("Auto" / "Motor" / "Bus" / "Trailer").
// Accepts the values the add form stores as well as their Bulgarian labels.
function pricingVehicleKey(otomobil) {
  const v = String(otomobil ?? "").trim().toLowerCase();
  if (!v) return null;
  if (
    v === "automobile" ||
    v === "otomobil" ||
    v === "auto" ||
    v === "автомобил" ||
    v === "лек автомобил"
  )
    return "Auto";
  if (v === "motor" || v === "мотор") return "Motor";
  if (v === "bus" || v === "бус") return "Bus";
  if (v === "trailer" || v === "ремарке") return "Trailer";
  return null;
}

// MySQL flags arrive as 0/1 (number or string) or booleans.
function editFlag(value) {
  return value === true || value === 1 || value === "1";
}

// ---------------------------------------------------------------------------
// Kinds of insurance (border / medical / civil / hollow)
// ---------------------------------------------------------------------------
// The list and the rules live on the server (Requests/InsuranceKinds.js, served
// by GET /insurance-kinds). The fallback keeps the labels and the edit dropdown
// usable until that answer arrives; a kind the client does not know is shown
// with the server's own label.
const BORDER_KIND = "border";
const HOLLOW_KIND = "hollow";
const FALLBACK_INSURANCE_KINDS = [
  {
    value: "border",
    label: "Border insurance",
    labelBg: "Гранична застраховка",
    allowed: true,
  },
  {
    value: "medical",
    label: "Medical insurance",
    labelBg: "Медицинска застраховка",
    allowed: true,
  },
  {
    value: "civil",
    label: "Civil liability",
    labelBg: "Гражданска отговорност",
    allowed: true,
  },
  {
    value: "hollow",
    label: "Hollow insurance",
    labelBg: "Празна застраховка",
    allowed: false,
  },
];

let insuranceKinds = FALLBACK_INSURANCE_KINDS;
let insuranceKindsRequest = null;

// Fetch the list once per session; concurrent callers share the request. A
// failure is not fatal - the fallback list and the shared labels still work.
function loadInsuranceKinds() {
  if (insuranceKindsRequest) return insuranceKindsRequest;
  insuranceKindsRequest = api("/insurance-kinds")
    .then((data) => {
      const kinds = Array.isArray(data && data.kinds) ? data.kinds : [];
      if (kinds.length) insuranceKinds = kinds;
      return insuranceKinds;
    })
    .catch((err) => {
      console.warn("Failed to load insurance kinds:", err);
      return insuranceKinds;
    })
    .finally(() => {
      insuranceKindsRequest = null;
    });
  return insuranceKindsRequest;
}

// The stored value of a kind. A missing or blank value is a border insurance -
// the server's column default is the rule, so nothing is guessed here.
function normalizeKind(value) {
  return String(value || "").trim().toLowerCase() || BORDER_KIND;
}

// The stored kind of a policy row.
function policyKindOf(insurance) {
  return normalizeKind(insurance && insurance.Kind);
}

// The label of a stored kind, in the language on screen.
function policyKindLabel(value) {
  const stored = normalizeKind(value);
  const translated = t("kind." + stored, "");
  if (translated) return translated;
  const def = insuranceKinds.find((k) => k && String(k.value) === stored);
  if (!def) return stored;
  return getLang() === "bg" ? def.labelBg || def.label : def.label || def.labelBg;
}

// Border insurance is priced from the tariff grid. Medical insurance and civil
// liability have no tariff rows: their price is typed by hand (the add form and
// the edit form both stop recalculating it). A hollow insurance has no price at
// all (see isHollowPolicy).
function kindUsesTariffs(value) {
  return normalizeKind(value) === BORDER_KIND;
}

// A hollow insurance records a used blanc and nothing else: no price, no
// duration, no vehicle and no numbers. Its tables and its Excel export show those
// cells blank instead of 0.00 / 0, and it cannot be annulled (there is no money to
// refund) - see the row actions of the insurance lookup.
function isHollowPolicy(insurance) {
  return normalizeKind(insurance && insurance.Kind) === HOLLOW_KIND;
}

// Options of the edit form's kind dropdown: every kind the caller may use, plus
// the stored one, so merely opening a policy never changes its kind.
function editKindOptions(current) {
  const stored = normalizeKind(current);
  const options = insuranceKinds
    .filter((k) => k && k.value && k.allowed !== false)
    .map((k) => ({ label: policyKindLabel(k.value), value: String(k.value) }));
  if (!options.some((o) => o.value === stored)) {
    options.push({ label: policyKindLabel(stored), value: stored });
  }
  return options;
}

// Duration dropdown options (values in days). A stored duration that is not
// one of the standard ones is kept as an extra option, so opening the editor
// never changes it silently.
function editDurationOptions(current) {
  const options = EDIT_DURATION_OPTIONS.map((d) => ({
    label: t(`duration.${d}`, `${d} ${t("days")}`),
    value: d,
  }));
  const hasCurrent = current !== undefined && current !== null && current !== "";
  if (!hasCurrent) {
    options.unshift({ label: "", value: "" });
  } else if (!EDIT_DURATION_OPTIONS.some((d) => String(d) === String(current))) {
    options.push({ label: `${current} ${t("days")}`, value: current });
  }
  return options;
}

// Vehicle type dropdown options. Like the duration, an unknown stored value
// (e.g. a legacy free-text one) is kept as an extra option.
function editVehicleOptions(current) {
  const options = EDIT_VEHICLE_TYPES.map((v) => ({
    label: t(`vehicle.${v}`, v),
    value: v,
  }));
  const hasCurrent = current !== undefined && current !== null && current !== "";
  if (!hasCurrent) {
    options.unshift({ label: "", value: "" });
  } else if (!EDIT_VEHICLE_TYPES.includes(String(current))) {
    options.push({ label: String(current), value: current });
  }
  return options;
}

// Branch dropdown options for the edit form. Like the duration/vehicle
// dropdowns, an unknown stored value (a legacy or hand-typed branch) is kept as
// an extra option so opening the editor never silently reassigns the policy.
function editBranchOptions(current) {
  const options = EDIT_BRANCHES.map((name) => ({ label: name, value: name }));
  const hasCurrent = current !== undefined && current !== null && current !== "";
  if (!hasCurrent) {
    options.unshift({ label: "", value: "" });
  } else if (!EDIT_BRANCHES.includes(String(current))) {
    options.push({ label: String(current), value: current });
  }
  return options;
}

// Price for the given vehicle type + duration including the policy's fees, or
// null when the tariffs have no price for that combination.
function editedPolicyPrice(pricing, otomobil, duration, fees, currency) {
  const type = pricingVehicleKey(otomobil);
  const days = Number(duration);
  if (!type || !Number.isFinite(days) || days <= 0) return null;
  if (!pricing || !pricing[type]) return null;
  const raw = pricing[type][days];
  if (raw === undefined || raw === null || raw === "") return null;
  const base = Number(raw);
  if (!Number.isFinite(base)) return null;
  let total = base;
  if (fees && fees.nonTurk) total += editNonTurkFee(currency);
  return Math.round(total * 100) / 100;
}

// Tariffs that apply to the edited policy. Responses are kept in `cache` for
// as long as the modal is open, so each source is requested at most once.
// Both currency grids are returned: `pricing` is the euro price list and
// `tryPricing` the Turkish-lira one, so switching the policy's currency
// re-prices it from the grid of the currency it is sold in instead of leaving
// the other currency's amount on the row.
async function loadEditPricing(insurance, branch, cache) {
  const brokerId = insurance.BrokerId;
  if (brokerId !== null && brokerId !== undefined && brokerId !== "") {
    const key = `broker:${brokerId}`;
    if (!(key in cache)) {
      const data = await api(`/tariffs/broker/${encodeURIComponent(brokerId)}`);
      cache[key] = { pricing: (data && data.pricing) || {}, tryPricing: {} };
    }
    if (Object.keys(cache[key].pricing).length > 0) return cache[key];
  }
  if (!branch) return { pricing: {}, tryPricing: {} };
  const key = `branch:${branch}`;
  if (!(key in cache)) {
    const data = await api(`/tariffs/branch/${encodeURIComponent(branch)}`);
    cache[key] = {
      pricing: (data && data.pricing) || {},
      tryPricing: (data && data.tryPricing) || {},
    };
  }
  return cache[key];
}

// Hooks the duration / vehicle type / currency dropdowns of the edit form up to
// the price field. Tariffs are only fetched once one of them actually changes.
function wireEditPriceRecalc(form, insurance) {
  if (!form || typeof form.querySelector !== "function") return;
  const control = (key) => form.querySelector(`[data-key="${key}"]`);
  const priceInput = control("Price");
  const durationInput = control("Duration");
  const vehicleInput = control("Otomobil");
  if (!priceInput || !durationInput || !vehicleInput) return;
  // The kind decides whether the tariff grid applies at all. A medical or civil
  // liability policy has no tariff rows: its price is typed by hand and must
  // never be overwritten by a grid lookup (the Kind field exists on the dialog,
  // but a dialog built without it (worker) still means "whatever is stored").
  const kindInput = control("Kind");
  const usesTariffs = () =>
    kindInput ? kindUsesTariffs(kindInput.value) : kindUsesTariffs(insurance.Kind);
  const branchInput = control("Branch");
  // The broker picked in the form (admins only: the field exists for them). A
  // reassignment therefore recalculates from the NEW broker's tariffs instead
  // of the stored one's.
  const brokerInput = control("BrokerId");
  const pricingRow = () =>
    brokerInput
      ? {
          ...insurance,
          BrokerId:
            String(brokerInput.value ?? "").trim() === ""
              ? null
              : Number(brokerInput.value),
        }
      : insurance;
  // Non-Turk fee checkbox (only exists for walk-ins: email policies are
  // broker-paid and the non-Turk tax only applies to walk-ins).
  const nonTurkInput = control("NonTurk");
  // Card fee checkbox (also walk-in only). It is purely visual - it never
  // changes the price or any balance - and only applies while the policy is
  // paid by card, so it is locked (and cleared) when Cash is selected.
  const cardFeeInput = control("CardFee");
  const paymentInput = control("PaymentType");
  const currencyInput = control("CurrencyType");
  // Currency that decides the non-Turk fee: what is selected now, or stored.
  const currencyValue = () =>
    currencyInput && currencyInput.value
      ? currencyInput.value
      : insurance.CurrencyType || "EUR";

  // Fees currently selected in the form. A missing box (email policy) means
  // no fee. The card fee is deliberately NOT part of this: it is visual-only.
  function selectedFees() {
    return {
      nonTurk: !!nonTurkInput && !!nonTurkInput.checked,
    };
  }

  // Adds `delta` to the price field (never below 0). An empty price is left
  // alone - there is nothing to put the fee on top of.
  function shiftPrice(delta) {
    const raw = String(priceInput.value ?? "").trim().replace(",", ".");
    if (!raw) return;
    const current = Number(raw);
    if (!Number.isFinite(current)) return;
    const next = Math.max(0, Math.round((current + delta) * 100) / 100);
    priceInput.value = next.toFixed(2);
  }

  // Fees already included in the price shown in the field.
  let appliedFees = selectedFees();

  // The fee checkbox changed: add/remove that fee from the current price, so a
  // hand-corrected price is kept as well. The server moves current cash / the
  // card balance by the price difference.
  function onFeesChanged() {
    // A hand-priced policy (medical / civil) has no fees to shift.
    if (!usesTariffs()) {
      appliedFees = selectedFees();
      return;
    }
    const fees = selectedFees();
    let delta = 0;
    if (fees.nonTurk !== appliedFees.nonTurk) {
      const fee = editNonTurkFee(currencyValue());
      delta += fees.nonTurk ? fee : -fee;
    }
    appliedFees = fees;
    if (delta) shiftPrice(delta);
  }

  // The card fee only makes sense for card payments, so it is disabled (and
  // unticked) while Cash is selected - the same rule as on the add form.
  function applyCardFeeGating() {
    if (!cardFeeInput || !paymentInput) return;
    if (paymentInput.value === "Cash") {
      cardFeeInput.checked = false;
      cardFeeInput.disabled = true;
    } else {
      cardFeeInput.disabled = false;
    }
  }

  const cache = {};
  let latest = 0;

  async function recalc() {
    // Medical / civil liability policies are priced by hand: leave the typed
    // price alone whatever the vehicle type or duration says.
    if (!usesTariffs()) return;
    const request = ++latest;
    const branch = String(
      branchInput ? branchInput.value : insurance.Branch ?? ""
    ).trim();
    let tariffs;
    try {
      tariffs = await loadEditPricing(pricingRow(), branch, cache);
    } catch (err) {
      console.warn("Failed to load pricing for the edited policy:", err);
      if (request === latest) toast(t("edit.pricingLoadFailed"), "error");
      return;
    }
    // A newer change started while this one was loading; let it win.
    if (request !== latest) return;

    const fees = selectedFees();
    const currency = currencyValue();
    // Lira policies are priced from the lira grid, euro ones from the euro
    // grid: a currency switch must never leave the other currency's amount on
    // the row.
    const price = editedPolicyPrice(
      currency === "TRY" ? tariffs.tryPricing : tariffs.pricing,
      vehicleInput.value,
      durationInput.value,
      fees,
      currency
    );
    if (price === null) {
      // Keep the current price; the worker can still correct it by hand.
      toast(t("edit.priceUnavailable"), "error");
      return;
    }
    priceInput.value = (price + editExpressFee(insurance)).toFixed(2);
    // The recalculated price already contains exactly these fees.
    appliedFees = fees;
  }

  durationInput.addEventListener("change", recalc);
  vehicleInput.addEventListener("change", recalc);
  // Changing the currency re-prices the policy from that currency's tariff
  // grid (and re-applies the currency's own non-Turk fee: 5 EUR / 200 TRY).
  if (currencyInput) currencyInput.addEventListener("change", recalc);
  // Switching a policy back to border insurance prices it from the grid again;
  // switching it to medical / civil leaves the hand-typed price untouched.
  if (kindInput) kindInput.addEventListener("change", recalc);
  if (nonTurkInput) nonTurkInput.addEventListener("change", onFeesChanged);
  if (paymentInput) {
    paymentInput.addEventListener("change", applyCardFeeGating);
  }

  // Start with the card fee locked while the policy is paid in cash.
  applyCardFeeGating();
}

// ---------------------------------------------------------------------------
// Modal form for editing an insurance (admins + workers)
// ---------------------------------------------------------------------------

// Normalise a stored date to the "YYYY-MM-DD" string an <input type="date">
// needs in order to display it. The server may return the start date as a full
// "YYYY-MM-DD HH:MM:SS" datetime (or a Date object), which a date input rejects
// and leaves blank, so only the calendar-day part is kept. Empty or unparsable
// values become "" so the field is simply left unset rather than wrongly filled.
function dateInputValue(value) {
  if (value === undefined || value === null || value === "") return "";
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return "";
    const p = (n) => String(n).padStart(2, "0");
    return `${value.getFullYear()}-${p(value.getMonth() + 1)}-${p(
      value.getDate()
    )}`;
  }
  const m = String(value)
    .trim()
    .match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : "";
}

// ---------------------------------------------------------------------------
// Admin-only author / broker dropdowns of the edit form
// ---------------------------------------------------------------------------
// Admins can correct who authored a policy and which broker it belongs to.
// The two lists come from the server (the live staff accounts and the live
// brokers) and are cached for the session; the lookup tab refreshes them just
// before a row is opened, so only the first modal of a session waits for them.
let insuranceEditAuthors = [];
let insuranceEditBrokers = [];
let insuranceEditLookupsLoaded = false;
let insuranceEditLookupsRequest = null;

// Fetch the accounts and brokers used by the admin-only fields. Failures are
// thrown to the caller, which still opens the editor with the stored values;
// concurrent calls share one request.
function loadInsuranceEditLookups() {
  if (insuranceEditLookupsRequest) return insuranceEditLookupsRequest;
  insuranceEditLookupsRequest = (async () => {
    const [users, brokers] = await Promise.all([
      api("/admin/users"),
      api("/brokers"),
    ]);
    insuranceEditAuthors = Array.from(
      new Set(
        ((users && users.users) || [])
          .map((u) => String((u && u.Username) || "").trim())
          .filter(Boolean)
      )
    ).sort((a, b) => a.localeCompare(b));
    insuranceEditBrokers = ((brokers && brokers.brokers) || [])
      .map((b) => ({
        id: Number(b && b.id),
        name: String((b && b.Name) || "").trim(),
        code: String((b && b.Code) || "").trim(),
      }))
      .filter((b) => Number.isInteger(b.id) && b.id > 0 && b.name)
      .sort((a, b) => a.name.localeCompare(b.name));
    insuranceEditLookupsLoaded = true;
    return { authors: insuranceEditAuthors, brokers: insuranceEditBrokers };
  })().finally(() => {
    insuranceEditLookupsRequest = null;
  });
  return insuranceEditLookupsRequest;
}

// Options of the Author dropdown: every staff account, with the stored author
// kept selectable even when that account is gone (an unchanged value is never
// re-validated by the server, so opening the editor cannot silently reassign it).
function editAuthorOptions(current) {
  const stored = String(current ?? "").trim();
  let names = insuranceEditAuthors.filter((n) => n !== stored);
  // Before the lists arrive (or when they cannot be loaded) the signed-in admin
  // is still a sensible choice, and an empty stored author keeps an empty option
  // so the select never jumps to someone else.
  if (!names.length && typeof username === "string" && username) {
    names = [username];
  }
  return (stored ? [stored, ...names] : ["", ...names]).map((name) => ({
    label: name,
    value: name,
  }));
}

// Selectable value of the Broker dropdown: the linked broker's id, or "" for a
// walk-in (no broker).
function editBrokerValue(insurance) {
  const id = Number(insurance && insurance.BrokerId);
  return Number.isInteger(id) && id > 0 ? String(id) : "";
}

// Options of the Broker dropdown. "" means "no broker": the policy is a
// walk-in paid in cash or by card. A broker that is no longer in the list (e.g.
// a soft-deleted one) stays selectable so the stored assignment is preserved.
function editBrokerOptions(insurance) {
  const currentId = Number(insurance && insurance.BrokerId);
  const options = [{ label: t("addAdmin.brokerNone"), value: "" }];
  const list = insuranceEditBrokers.slice();
  if (
    Number.isInteger(currentId) &&
    currentId > 0 &&
    !list.some((b) => b.id === currentId)
  ) {
    list.push({
      id: currentId,
      name: String((insurance && insurance.Broker) || currentId),
      code: "",
    });
  }
  for (const b of list) {
    options.push({
      label: b.code ? `${b.name} (${b.code})` : b.name,
      value: String(b.id),
    });
  }
  return options;
}

// Opens the editor, first making sure the admin-only dropdown data is loaded.
// Only the first modal of a session waits for it; later ones open straight away
// and refresh the cache in the background. A failed lookup still opens the
// modal (with the stored values) instead of blocking the edit.
async function openInsuranceEditorFor(insurance, onDone) {
  if (userRole === "1") {
    if (insuranceEditLookupsLoaded) {
      loadInsuranceEditLookups().catch((err) => {
        console.warn("Failed to refresh the insurance edit lookups:", err);
      });
    } else {
      try {
        await loadInsuranceEditLookups();
      } catch (err) {
        console.warn("Failed to load the insurance edit lookups:", err);
      }
    }
  }
  return openInsuranceEditor(insurance, onDone);
}

// ---------------------------------------------------------------------------
// Editing the insurance behind a row of another tab
//
// The broker balance history, the Current cash ledger and the Reconcile
// results all list rows that belong to a policy. Their hover "Edit insurance"
// action corrects the POLICY (price, dates, payment type, …), never the ledger
// row: the server keeps a policy's rows in step with the insurance (a broker
// movement's amount is the policy's charge, a cash row's amount its price), so
// correcting the policy is what actually changes the money.
//
// A row may carry only a part of the policy - a broker movement has just its
// blanc number - so the stored insurance is re-read from the server before the
// editor opens. That also means the modal always starts from the CURRENT
// stored values: the editor posts every field it shows, so a stale copy could
// undo another user's correction.
// ---------------------------------------------------------------------------

// The stored policy a row names, looked up by its blanc number. The search
// matches blanc numbers partially, so the exact row is picked out of the answer.
async function insuranceByBlancNumber(blancNumber) {
  const wanted = String(blancNumber ?? "").trim();
  if (!wanted) return null;
  const data = await api(
    `/insurances?blancNumber=${encodeURIComponent(wanted)}`
  );
  const rows = (data && data.insurances) || [];
  return (
    rows.find(
      (row) => String((row && row.BlancNumber) ?? "").trim() === wanted
    ) || null
  );
}

// Does this row already hold a whole policy? The Current cash and Reconcile
// tables read their rows straight from the insurance table; this is the
// fallback used when the fresh lookup cannot be made.
function rowCarriesPolicy(row) {
  return Boolean(
    row &&
      row.BlancNumber &&
      (row.Kind !== undefined || row.Duration !== undefined)
  );
}

// Opens the editor of the insurance a row is tied to. `onDone` refreshes the
// calling view after a save - the same pattern the lookup's Edit follows.
async function openInsuranceEditorForRow(row, onDone) {
  const blancNumber = String((row && row.BlancNumber) ?? "").trim();
  let insurance = null;
  if (blancNumber) {
    try {
      insurance = await insuranceByBlancNumber(blancNumber);
    } catch (err) {
      console.warn("Failed to re-read the insurance being edited:", err);
      // A failed lookup still opens the row's own copy when it carries one,
      // instead of blocking the edit (the same forgiving rule the edit
      // dropdowns follow in openInsuranceEditorFor).
      insurance = rowCarriesPolicy(row) ? row : null;
      if (!insurance) {
        toast(
          `${t("errorPrefix")}: ${translateError(err && err.message)}`,
          "error"
        );
        return;
      }
    }
  }
  if (!insurance) {
    toast(t("err.insuranceNotFound"), "error");
    return;
  }
  return openInsuranceEditorFor(insurance, onDone);
}

// `onDone` (optional) runs after a successful save so the calling view can
// refresh itself — the same pattern openAnnulForm/deleteInsurance use. Editing
// the price, the payment type, the branch or the currency also moves the money
// behind the policy on the server (current cash / card balance), so the list has
// to be re-rendered for the change to be visible.
function openInsuranceEditor(insurance, onDone) {
  // Email (broker-linked) policies are paid ONLY from the broker's balance, so
  // their payment type cannot be edited at all. Walk-ins choose Cash or Card.
  const isEmailPolicy =
    insurance.BrokerId !== null &&
    insurance.BrokerId !== undefined &&
    insurance.BrokerId !== "";

  const spec = [
    // Which product the policy is (border / medical / civil). Only an admin may
    // change it - the server refuses a worker's change - so a worker sees the
    // stored value in a disabled select. A save that sends the unchanged kind is
    // a no-op on the server.
    {
      key: "Kind",
      label: t("add.kind"),
      type: "select",
      options: editKindOptions(insurance.Kind),
      value: normalizeKind(insurance.Kind),
      disabled: userRole !== "1",
    },
    {
      key: "PolicyNumber",
      label: t("add.policyNumber"),
      value: insurance.PolicyNumber,
    },
    // Plain text inputs (not "number"): buildForm would turn a number input
    // into Number(...), dropping leading zeros and turning "" into 0.
    {
      key: "BlancNumber",
      label: t("add.blancNumber"),
      value: insurance.BlancNumber,
    },
    {
      key: "CarNumber",
      label: t("add.carNumber"),
      value: insurance.CarNumber,
    },
    // Admins see and edit the price of any policy. Workers see it only for
    // walk-ins (the non-Turk / card-fee fees below apply to walk-ins and the
    // recalculated price has to stay visible to them) and can read but not type
    // it. Broker (email) prices stay hidden from workers.
    //
    // Once a policy is annulled its stored Price IS the annulment tax, so the
    // field is read-only for everyone: the tax is changed through the Fee field
    // below (the server keeps Price = AnnulFee).
    ...(userRole === "1" || !isEmailPolicy
      ? [
          {
            key: "Price",
            label: t("price"),
            type: "number",
            // Cents must be allowed: a number input without a step defaults to
            // whole numbers and the browser rejects "45.50" as invalid. Matches
            // the manual price field of the admin form (min 0, step 0.01).
            step: "0.01",
            min: "0",
            value: insurance.Price,
            readonly: userRole !== "1" || Boolean(Number(insurance.Annulled)),
          },
        ]
      : []),
    {
      key: "CurrencyType",
      label: t("currency"),
      type: "select",
      options: [
        { label: "EUR", value: "EUR" },
        { label: "TRY", value: "TRY" },
      ],
      value: insurance.CurrencyType || "EUR",
      // The currency is the employee's to choose on a walk-in only. An email
      // (broker-paid) policy carries its broker's currency, so a worker cannot
      // change it (an admin may still correct it).
      disabled: isEmailPolicy && userRole !== "1",
    },
    // Duration, vehicle type and currency are dropdowns: changing any of them
    // recalculates the price from the tariffs (see wireEditPriceRecalc), and
    // the currency also picks WHICH grid is used (euro or Turkish lira). A
    // hollow policy has no term, so its duration dropdown starts empty instead
    // of offering a "0 days" row.
    {
      key: "Duration",
      label: t("add.duration"),
      type: "select",
      options: editDurationOptions(
        isHollowPolicy(insurance) ? "" : insurance.Duration
      ),
      value: isHollowPolicy(insurance) ? "" : insurance.Duration,
    },
    {
      key: "Branch",
      label: t("add.branch"),
      type: "select",
      options: editBranchOptions(insurance.Branch),
      value: insurance.Branch,
    },
    {
      key: "Otomobil",
      label: t("add.vehicleType"),
      type: "select",
      options: editVehicleOptions(insurance.Otomobil),
      value: insurance.Otomobil,
    },
    {
      key: "StartDate",
      label: t("add.startDate"),
      type: "date",
      value: dateInputValue(insurance.StartDate),
    },
  ];
  // Admins may also correct who authored the policy and which broker it belongs
  // to. Assigning a broker turns the policy into a broker-paid one (the server
  // refunds the previous broker and charges the new one); "no broker" makes it a
  // walk-in again, paid in cash or by card.
  if (userRole === "1") {
    spec.push({
      key: "Author",
      label: t("author"),
      type: "select",
      options: editAuthorOptions(insurance.Author),
      value: String(insurance.Author ?? ""),
    });
    spec.push({
      key: "BrokerId",
      label: t("broker"),
      type: "select",
      options: editBrokerOptions(insurance),
      value: editBrokerValue(insurance),
      // An annulled policy was already refunded through its original broker, so
      // the server refuses to move it; do not offer the change.
      disabled: Boolean(Number(insurance.Annulled)),
    });
  }
  if (!isEmailPolicy) {
    spec.push({
      key: "PaymentType",
      label: t("paymentType"),
      type: "select",
      options: [
        { label: t("payment.Card"), value: "Card" },
        { label: t("payment.Cash"), value: "Cash" },
      ],
      value: insurance.PaymentType === "Cash" ? "Cash" : "Card",
    });
  }
  // The non-Turk option chosen when the policy was created. Toggling it adds
  // or removes its fee (+5 EUR / +200 TRY) from the price (see
  // wireEditPriceRecalc), and the
  // server moves current cash / the card balance by the difference. Only
  // applies to walk-ins: email policies are broker-paid and the non-Turk tax
  // is a walk-in charge.
  //
  // Admins can flag a policy as express or clear the flag. The server folds the
  // configured express fee into Price (or takes the recorded fee back out), so
  // the checkbox is hidden once the policy is annulled (its Price is the tax)
  // or hollow (it has no price at all).
  if (userRole === "1") {
    spec.push({
      key: "Express",
      label: t("add.expressFee"),
      type: "checkbox",
      value:
        String(insurance.OrderType || "").trim().toLowerCase() === "express",
      disabled:
        Boolean(Number(insurance.Annulled)) || isHollowPolicy(insurance),
    });
  }
  // Both fees are border-tariff extras: a medical or civil liability policy is
  // priced by hand, so it gets neither field (an admin may still switch such a
  // policy back to border, after which the price is typed again from the grid
  // on the next edit).
  if (!isEmailPolicy && kindUsesTariffs(insurance.Kind)) {
    spec.push({
      key: "NonTurk",
      label: t("add.nonTurk"),
      type: "checkbox",
      value: editFlag(insurance.NonTurk),
    });
    // The card payment fee (+2) is purely visual: it can be ticked or unticked
    // while the policy is paid by card (wireEditPriceRecalc locks it for cash),
    // but it never changes the price or any balance.
    spec.push({
      key: "CardFee",
      label: t("add.cardFee"),
      type: "checkbox",
      value: editFlag(insurance.CardFee),
    });
  }
  // Admins can change who is at fault and the fee for an already-annulled
  // insurance, and can un-annul (restore) it so it stands as a normal policy
  // again. The checkbox is ticked because the policy is annulled; unticking it
  // and saving sends Annulled: false and removes the annulment.
  if (userRole === "1" && editFlag(insurance.Annulled)) {
    spec.push({
      key: "Annulled",
      label: t("annulled"),
      type: "checkbox",
      value: true,
    });
    const storedReason = String(insurance.AnnulReason || "")
      .trim()
      .toLowerCase();
    spec.push({
      key: "AnnulReason",
      label: t("annulPayer"),
      type: "select",
      options: [
        { label: t("annul.payer.broker"), value: "broker" },
        { label: t("annul.payer.worker"), value: "worker" },
        { label: t("annul.payer.none"), value: "none" },
      ],
      value: ["broker", "worker", "none"].includes(storedReason)
        ? storedReason
        : "broker",
    });
    // A text input (not "number") so an empty field stays empty in the payload
    // instead of becoming 0: leaving it blank means "keep the stored fee", while
    // typing a value overrides it. Pre-filled with the stored fee when present.
    spec.push({
      key: "AnnulFee",
      label: t("annulFee"),
      value:
        insurance.AnnulFee !== undefined &&
        insurance.AnnulFee !== null &&
        insurance.AnnulFee !== ""
          ? insurance.AnnulFee
          : "",
      placeholder: "0.00",
    });
  }

  const form = buildForm(
    spec,
    async (payload) => {
      // Border insurance keeps its blanc and car numbers required, exactly like
      // the add form. A medical or civil liability policy is hand-priced and has
      // no border details, so those two may be left blank there; a blank blanc
      // keeps the stored key (BlancNumber is the policy's primary key and the
      // URL parameter, so it can never be cleared).
      const editedKind = "Kind" in payload ? payload.Kind : insurance.Kind;
      const needsPolicyDetails = kindUsesTariffs(editedKind);
      // Throwing keeps the modal open and buildForm toasts the message.
      if ("BlancNumber" in payload) {
        payload.BlancNumber = String(payload.BlancNumber ?? "").trim();
        if (!payload.BlancNumber) {
          if (needsPolicyDetails) throw new Error(t("add.blancNumberRequired"));
          delete payload.BlancNumber;
        }
      }
      if ("CarNumber" in payload) {
        payload.CarNumber = String(payload.CarNumber ?? "").trim();
        if (!payload.CarNumber && needsPolicyDetails) {
          throw new Error(t("add.carNumberRequired"));
        }
      }
      if ("PolicyNumber" in payload) {
        payload.PolicyNumber = String(payload.PolicyNumber ?? "").trim();
        // A hand-priced policy's blank policy number keeps the reference the
        // server made up for it, exactly like its blanc number above. A policy
        // with border details must keep one: clearing it used to send "" and the
        // server wrote an empty PolicyNumber onto the row.
        if (!payload.PolicyNumber && !needsPolicyDetails) {
          delete payload.PolicyNumber;
        } else if (!payload.PolicyNumber && needsPolicyDetails) {
          throw new Error(t("add.policyNumberRequired"));
        }
      }
      // The "Annulled" checkbox is only shown for annulled policies, so leaving
      // it ticked (true) means "keep it annulled" - a no-op that is not sent.
      // Unticking it (false) is the restore action and is sent to the server.
      if ("Annulled" in payload) {
        if (payload.Annulled) delete payload.Annulled;
      }
      // Only send the annulment fee when the admin actually changed it: an empty
      // field (or the stored value sent back unchanged) means "keep the stored
      // fee". The fee is a manual decision - the server never re-decides it (not
      // even after a start-date correction), so leaving it out is what preserves
      // a hand-set 0.
      if ("AnnulFee" in payload) {
        const raw = String(payload.AnnulFee ?? "").trim();
        if (raw === "") {
          delete payload.AnnulFee;
        } else {
          const entered = Number(raw.replace(",", "."));
          if (!Number.isFinite(entered) || entered < 0) {
            throw new Error(t("annulFeeInvalid"));
          }
          const hadFee =
            insurance.AnnulFee !== undefined &&
            insurance.AnnulFee !== null &&
            insurance.AnnulFee !== "";
          if (hadFee && entered === Number(insurance.AnnulFee)) {
            delete payload.AnnulFee;
          } else {
            payload.AnnulFee = entered;
          }
        }
      }
      // The URL always names the policy by its CURRENT (stored) blank number;
      // a new one travels in the body and is adopted below once saved.
      // Stamp the resulting ledger movements with the worker's local time (the
      // server stores CreatedAt as sent instead of its own UTC clock).
      payload.CreatedAt = localDateTimeNow();
      const data = await api(`/insurances/${insurance.BlancNumber}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      // Adopt the stored row (the server returns the policy as it is now,
      // including any normalisation it applied) so a view rendering from its
      // local rows immediately shows the new price/payment type.
      if (data && data.insurance) Object.assign(insurance, data.insurance);
      toast(t("insuranceUpdated"), "success");
      closeModal();
      if (onDone) onDone(data);
      return data;
    },
    t("saveChanges")
  );
  // An annulled policy's price is its fixed annulment tax, not a tariff price,
  // so the duration / vehicle type dropdowns must not recalculate it.
  if (!Boolean(Number(insurance.Annulled))) wireEditPriceRecalc(form, insurance);

  openModal(`${t("editInsurance")} ${insurance.BlancNumber}`, form);
}

// ---------------------------------------------------------------------------
// Annulment modal (admins + workers)
// ---------------------------------------------------------------------------
// The fee is decided by whether the policy is already in effect when it is
// annulled (now has reached its start date): 9 if it is, 1 if it has not
// started yet. Who pays it (broker or worker) is chosen in the form; "no
// fault" charges no fee at all. Admins can override the fee by hand; otherwise
// the server computes the same fee on its own.
const ANNUL_FEE_NOT_IN_EFFECT = 1;
const ANNUL_FEE_IN_EFFECT = 9;

// Local midnight of the policy's start date, or null when it has none. The
// MySQL zero date ("0000-00-00") means "no start date", so it parses to null
// exactly like the server does - it is never a real day in 1898.
function annulStartDate(value) {
  if (value === undefined || value === null || value === "") return null;
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    return new Date(value.getFullYear(), value.getMonth(), value.getDate());
  }
  const m = String(value)
    .trim()
    .match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (year === 0 || month === 0 || day === 0) return null;
  return new Date(year, month - 1, day);
}

// A policy without a start date is treated as in effect (the higher fee).
function isPolicyInEffect(insurance, now = new Date()) {
  const start = annulStartDate(insurance.StartDate);
  if (!start) return true;
  return now.getTime() >= start.getTime();
}

// A worker cannot decide the annulment tax or who is at fault, so their dialog
// only explains what is about to happen: the policy is sent to the admins (the
// "Annulled" tab) and nothing is refunded until they decide. The tax of an
// employee-fault annulment is then added to the payroll as a mistake, described
// by the blanc number.
function openAnnulRequestForm(insurance, onDone) {
  const form = el("form");
  const facts = el("dl", null, { class: "annul-request-facts" });
  const fact = (label, value) => {
    if (!value) return;
    const row = el("div", null, { class: "annul-request-fact" });
    row.appendChild(el("dt", label));
    row.appendChild(el("dd", String(value)));
    facts.appendChild(row);
  };
  fact(t("add.blancNumber"), insurance.BlancNumber);
  fact(t("add.policyNumber"), insurance.PolicyNumber);
  fact(t("add.carNumber"), insurance.CarNumber);
  fact(t("add.branch"), insurance.Branch);
  fact(t("author"), insurance.Author);
  form.appendChild(facts);
  form.appendChild(el("p", t("annulRequestHint"), { class: "annul-request-hint" }));

  const submit = el("button", t("annulRequestSubmit"), { class: "danger" });
  submit.type = "submit";
  form.appendChild(submit);

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    submit.disabled = true;
    try {
      // `pending` tells the server this is a request, not a decision. It refuses
      // a fault or a fee from a worker anyway - the role comes from the token.
      const data = await api(`/insurances/${insurance.BlancNumber}/annul`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          pending: true,
          CreatedAt: localDateTimeNow(),
        }),
      });
      if (data && data.insurance) Object.assign(insurance, data.insurance);
      toast(t("annulRequestSubmitted"), "success");
      closeModal();
      if (onDone) onDone(data);
    } catch (err) {
      toast(err.message, "error");
    } finally {
      submit.disabled = false;
    }
  });

  openModal(`${t("annulConfirmTitle")} ${insurance.BlancNumber}`, form);
}

function openAnnulForm(insurance, onDone) {
  // An admin decides the tax and the fault right here; a worker only sends the
  // request (see above).
  if (userRole !== "1") return openAnnulRequestForm(insurance, onDone);

  // While a policy is annulled its Price IS the annulment tax; the sale price a
  // refund is computed from is kept in OriginalPrice (older rows fall back to
  // Price). Re-annulling (e.g. to correct who pays the fee) must preview the
  // refund against the sale price, exactly like the server computes it.
  const originalPrice = insurance.OriginalPrice;
  const salePrice =
    Number(insurance.Annulled) === 1 &&
    originalPrice !== null &&
    originalPrice !== undefined &&
    originalPrice !== ""
      ? originalPrice
      : insurance.Price;
  const price = Number(salePrice) || 0;
  const currency = insurance.CurrencyType || "";

  // The suggested fee (1 before the start date, 9 once it is in effect). It only
  // PRE-FILLS the field below: the fee that gets stored is the one a person
  // leaves there (a worker or an admin), and nothing re-decides it later.
  const autoFee = () =>
    isPolicyInEffect(insurance) ? ANNUL_FEE_IN_EFFECT : ANNUL_FEE_NOT_IN_EFFECT;

  const feeInput = input("number", "0", "0");
  feeInput.min = "0";
  feeInput.step = "0.01";

  // What the field starts with: the fee the policy already has (a stored 0
  // included) when it is annulled, otherwise the suggestion. Re-annulling to
  // correct the fault therefore never changes the fee unless someone types it.
  const storedFeeRaw = insurance.AnnulFee;
  const storedFee =
    Number(insurance.Annulled) === 1 &&
    storedFeeRaw !== undefined &&
    storedFeeRaw !== null &&
    storedFeeRaw !== "" &&
    Number.isFinite(Number(storedFeeRaw))
      ? Number(storedFeeRaw)
      : null;

  const storedPayer = String(insurance.AnnulReason || "")
    .trim()
    .toLowerCase();
  const payerSelect = select(
    [
      { label: t("annul.payer.broker"), value: "broker" },
      { label: t("annul.payer.worker"), value: "worker" },
      { label: t("annul.payer.none"), value: "none" },
    ],
    ["broker", "worker", "none"].includes(storedPayer) ? storedPayer : "broker"
  );

  const statusLine = el("p", "", { class: "muted" });
  const feeLine = el("p", "", { class: "muted" });
  const refundLine = el("p", "", { class: "big" });

  // Keep the fee field in step with the suggestion: pre-filled with the stored
  // fee (an annulled policy) or the 1/9 suggestion (a fresh annulment), and
  // cleared and locked for a "no fault" annulment (which is always free).
  function syncFeeInput() {
    if (payerSelect.value === "none") {
      feeInput.disabled = true;
      feeInput.value = "";
    } else {
      feeInput.disabled = false;
      feeInput.value = String(storedFee === null ? autoFee() : storedFee);
    }
  }

  // The fee shown in the dialog: the typed value when it is valid, otherwise the
  // figure the field started with (and always 0 for no fault).
  function previewFee() {
    if (payerSelect.value === "none") return 0;
    const raw = String(feeInput.value ?? "").trim().replace(",", ".");
    if (raw === "") return storedFee === null ? autoFee() : storedFee;
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0
      ? n
      : storedFee === null
      ? autoFee()
      : storedFee;
  }

  function updatePreview() {
    const inEffect = isPolicyInEffect(insurance);
    // No fault is always free; otherwise the suggestion (or the typed fee).
    const noFault = payerSelect.value === "none";
    const fee = previewFee();
    // The fee is kept back from the refund ONLY when the broker pays it. An
    // employee-fault annulment docks the tax from the payer's salary instead (a
    // payroll mistake), and a no-fault one is free, so both give the whole price
    // back - the tax must never stay in the cash drawer / card balance as extra
    // cash. Mirrors annulmentRefund in the server's TierEndpoints.js.
    const refund =
      payerSelect.value === "broker"
        ? Math.max(0, Math.round((price - fee) * 100) / 100)
        : price;
    // The status line explains the SUGGESTION. A policy that already has a fee
    // keeps it, so the suggested 1/9 is only explained when the field starts
    // from it - otherwise the line would sit next to a different fee.
    statusLine.textContent = t(
      noFault
        ? "annulNoFault"
        : storedFee !== null
        ? "annulFeeKept"
        : inEffect
        ? "annulInEffect"
        : "annulNotInEffect"
    );
    // Show who pays next to the fee; a no-fault annulment has no payer.
    feeLine.textContent = noFault
      ? `${t("annulFee")}: ${money(fee)} ${currency}`
      : `${t("annulFee")}: ${money(fee)} ${currency} (${t(
          `annul.payer.${payerSelect.value}`
        )})`;
    refundLine.textContent = `${t("annulRefund")}: ${money(
      refund
    )} ${currency}`;
  }
  payerSelect.addEventListener("change", () => {
    syncFeeInput();
    updatePreview();
  });
  if (feeInput) feeInput.addEventListener("input", updatePreview);
  syncFeeInput();
  updatePreview();

  const form = el("form");
  form.appendChild(field(t("annulPayer"), payerSelect));
  form.appendChild(field(t("annulFee"), feeInput));
  form.appendChild(el("p", t("annulFeeSetNote"), { class: "muted" }));
  form.appendChild(el("p", t("annulFeeNote"), { class: "muted" }));
  form.appendChild(statusLine);
  form.appendChild(feeLine);
  form.appendChild(refundLine);

  const submit = el("button", t("annulSubmit"), { class: "danger" });
  submit.type = "submit";
  form.appendChild(submit);

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const noFault = payerSelect.value === "none";
    // The fee is a human decision: whatever the field shows is exactly what gets
    // stored (the typed amount, or the suggestion it was pre-filled with). The
    // server never re-decides or overrides a fee that was sent.
    const rawFee = String(feeInput.value ?? "").trim().replace(",", ".");
    if (!noFault && rawFee !== "") {
      const entered = Number(rawFee);
      if (!Number.isFinite(entered) || entered < 0) {
        toast(t("annulFeeInvalid"), "error");
        return;
      }
    }
    submit.disabled = true;
    try {
      const body = {
        payer: payerSelect.value,
        CreatedAt: localDateTimeNow(),
      };
      if (!noFault) body.fee = previewFee();
      const data = await api(`/insurances/${insurance.BlancNumber}/annul`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (data && data.insurance) Object.assign(insurance, data.insurance);
      toast(t("insuranceAnnulled"), "success");
      closeModal();
      if (onDone) onDone(data);
    } catch (err) {
      toast(err.message, "error");
    } finally {
      submit.disabled = false;
    }
  });

  openModal(`${t("annulConfirmTitle")} ${insurance.BlancNumber}`, form);
}

// ---------------------------------------------------------------------------
// Admin views
// ---------------------------------------------------------------------------

// Fetch the currently enabled branches so the edit form's branch dropdown
// always reflects newly created / disabled branches.
async function loadEnabledBranches() {
  try {
    const data = await api("/branches");
    const names = (data && data.branches ? data.branches : [])
      .map((b) => b.Name)
      .filter(Boolean);
    if (names.length > 0) {
      EDIT_BRANCHES = names;
    }
  } catch (err) {
    console.warn("Failed to load branches:", err);
  }
}

// Sort state of the users table. Kept outside the DOM so saving a user,
// restoring one or switching languages keeps the chosen order.
let userSort = { key: null, dir: "desc" };
let deletedUserSort = { key: null, dir: "desc" };
// Text typed into the users table's "Username" column header, which filters
// the rows below it (see userNameFilterHeader). Kept outside the DOM so a sort
// click or a refresh of the list keeps the filter.
let userUsernameFilter = "";

// The tags of an account, as small chips. Stored as the comma-separated value
// the server keeps in users.Tags, and only pre-made tags ever appear here (the
// server refuses anything else, see InsuranceServer/Requests/AccountTags.js).
function accountTagChips(stored) {
  const tags = String(stored === undefined || stored === null ? "" : stored)
    .split(",")
    .map((tag) => tag.trim().toLowerCase())
    .filter(Boolean);
  const wrap = el("span", null, { class: "tag-chips" });
  if (!tags.length) {
    wrap.appendChild(el("span", "—", { class: "muted tag-empty" }));
    return wrap;
  }
  for (const tag of tags) {
    wrap.appendChild(
      el("span", t(`tag.${tag}`, tag), { class: `tag-chip tag-chip-${tag}` })
    );
  }
  return wrap;
}

async function adminUsers() {
  // ?includeDeleted=1 also returns the soft-deleted accounts (data.deleted), so
  // the panel can offer Restore; the live list itself never contains them.
  const [data, brokerData] = await Promise.all([
    api("/admin/users?includeDeleted=1"),
    api("/brokers"),
  ]);
  const brokerList = (brokerData && brokerData.brokers) || [];
  // Soft-deleted accounts: shown in their own list at the bottom, greyed out,
  // each with a Restore button (the delete is reversible).
  const deletedUsers = (data && data.deleted) || [];
  const brokerById = new Map(brokerList.map((b) => [Number(b.id), b]));
  const brokerNameOf = (id) => {
    if (id === null || id === undefined || id === "") return "";
    const b = brokerById.get(Number(id));
    return b ? b.Name : "";
  };
  const mainBrokerOf = (u) => {
    const b = brokerById.get(Number(u.BrokerId));
    return b ? brokerNameOf(b.ParentBrokerId) : "";
  };
  const promoteRoleOptions = [
    { label: t("role.2"), value: 2 },
    { label: t("role.3"), value: 3 },
  ];
  // The tags an admin may put on an account. The server owns the list (only
  // pre-made tags exist), so the wording comes from the dictionary and the value
  // from what it sent.
  const tagOptions = Array.isArray(data && data.tags) && data.tags.length
    ? data.tags
    : ["test"];
  const tagsOf = (user) =>
    String((user && (user.Tags ?? user.tags)) || "")
      .split(",")
      .map((tag) => tag.trim().toLowerCase())
      .filter(Boolean);

  // The broker a self-registered account asked for, and whether it exists.
  // Approval can only LINK an existing broker, so "not found" is the admin's
  // next job: create that broker in the Brokers tab, then approve.
  const requestedBrokerLabel = (user) => {
    const typed = String((user && user.RequestedBrokerName) || "").trim();
    if (!typed) return "—";
    const match = user.RequestedBrokerMatch;
    if (match) {
      return `${match.name || typed}${match.code ? ` (${match.code})` : ""}`;
    }
    if (String(user.Status) === "pending") {
      return `${typed} — ${t("requestedBrokerNoMatch")}`;
    }
    return typed;
  };

  const toolbar = el("div", null, { class: "row" });
  const addUserBtn = el("button", t("newUser"));
  addUserBtn.addEventListener("click", () => registerUserForm());
  toolbar.appendChild(addUserBtn);

  // The Username header is a filter input: typing narrows the rows in place
  // (they are only hidden, never rebuilt), so the caret never jumps. Sorting
  // rebuilds the table, so the rows are remapped and the filter re-applied
  // after every render (see onRender below).
  let userFilterRows = [];
  const userFilterStatus = el("p", null, {
    class: "muted table-filter-status",
  });
  userFilterStatus.style.display = "none";
  const applyUsernameFilter = () => {
    const query = userUsernameFilter.trim();
    const shown = applyHeaderFilterToRows(userFilterRows, query);
    const noMatches =
      Boolean(query) && userFilterRows.length > 0 && shown === 0;
    userFilterStatus.textContent = noMatches
      ? t("userNameNoMatches").replace("{q}", query)
      : "";
    userFilterStatus.style.display = noMatches ? "" : "none";
  };

  const table = sortableTable(
    data.users,
    [
      {
        key: "Username",
        label: t("username"),
        sortType: "text",
        // The header itself is the username filter, exactly like the brokers
        // table's Name column.
        headerRender: () => userNameFilterHeader(applyUsernameFilter),
      },
      {
        key: "Role",
        label: t("role"),
        format: (v) => roleLabel(v),
        sortType: "number",
      },
      {
        key: "Balance",
        label: t("balance"),
        format: (v) => money(v),
        sortType: "number",
      },
      {
        key: "BrokerId",
        sortKey: "BrokerName",
        label: t("brokerName"),
        format: (v) => brokerNameOf(v) || "—",
        sortValue: (u) => brokerNameOf(u.BrokerId),
        sortType: "text",
      },
      {
        key: "BrokerId",
        sortKey: "MainBroker",
        label: t("mainBroker"),
        format: (_v, u) => mainBrokerOf(u) || "—",
        sortValue: (u) => mainBrokerOf(u),
        sortType: "text",
      },
      { key: "Status", label: t("status"), sortType: "text" },
      {
        // Account tags (pre-made only, see Requests/AccountTags.js). A "test"
        // account stays listed here - this is where the tag is set - but the
        // payroll leaves it out.
        key: "Tags",
        label: t("tags"),
        sortType: "text",
        sortValue: (u) => tagsOf(u).join(","),
        render: (value) => accountTagChips(value),
      },
      {
        // What a self-registered broker account typed as its broker. For a
        // pending account this is the first thing the admin checks.
        key: "RequestedBrokerName",
        label: t("requestedBroker"),
        sortType: "text",
        sortValue: (u) => String(u.RequestedBrokerName || ""),
        format: (_v, u) => requestedBrokerLabel(u),
      },
      {
        // An admin-managed tag: an owner account manages the broker's other
        // accounts (the broker client's Team tab). Several may carry it.
        key: "IsBrokerOwner",
        label: t("brokerOwner"),
        sortType: "number",
        format: (v) => (Number(v) === 1 ? "✔" : ""),
      },
    ],
    (u) => [
      // A self-registered account is unusable until it is approved, so the
      // action is offered only while it waits. Approving LINKS the broker the
      // account named - it never creates one: a name that matches nothing is
      // reported, and the broker is added in the Brokers tab first.
      ...(String(u.Status) === "pending"
        ? [
            {
              label: t("approveUser"),
              class: "",
              onClick: async (row) => {
                try {
                  const result = await api(
                    `/admin/users/${encodeURIComponent(row.Username)}/approve`,
                    {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({}),
                    }
                  );
                  toast(
                    fmt(t("userApproved"), {
                      broker: (result && result.brokerName) || row.RequestedBrokerName || "",
                    }),
                    "success"
                  );
                  adminUsers();
                } catch (err) {
                  // No broker with that name (or none chosen): the server's
                  // message says which, and nothing was approved.
                  toast(err.message, "error");
                }
              },
            },
          ]
        : []),
      {
        label: t("edit"),
        class: "",
        onClick: (u) => {
          const currentBrokerId = u.BrokerId == null ? null : Number(u.BrokerId);
          const currentBroker =
            currentBrokerId == null
              ? null
              : brokerList.find((b) => Number(b.id) === currentBrokerId);

          // A broker works as a sub-broker when the server flagged it (its
          // name is a known sub, it carries the flag, or it already has a main
          // broker). Only a sub-broker has a main broker to choose; a normal
          // broker is a main broker itself.
          const isSubBroker = (b) =>
            Boolean(b) &&
            (Number(b.IsSubBroker) === 1 ||
              (b.ParentBrokerId !== null &&
                b.ParentBrokerId !== undefined &&
                Number(b.ParentBrokerId) > 0));
          const parentIdOf = (b) =>
            b &&
            b.ParentBrokerId !== null &&
            b.ParentBrokerId !== undefined &&
            Number(b.ParentBrokerId) > 0
              ? Number(b.ParentBrokerId)
              : "";
          const brokerOptions = [
            { label: "—", value: "" },
            ...brokerList.map((b) => ({ label: b.Name, value: b.id })),
          ];
          // A broker cannot be its own main broker, so the selected sub-broker
          // is left out of its own list.
          const mainBrokerOptionsFor = (brokerId) => [
            { label: "—", value: "" },
            ...brokerList
              .filter((b) => Number(b.id) !== Number(brokerId))
              .map((b) => ({ label: b.Name, value: b.id })),
          ];
          const fillSelect = (node, options, value) => {
            if (!node) return;
            node.replaceChildren(
              ...options.map((opt) => {
                const o = el("option", opt.label, { value: opt.value });
                if (String(opt.value) === String(value)) o.selected = true;
                return o;
              })
            );
            node.value =
              value === undefined || value === null ? "" : String(value);
          };

          const spec = [
            {
              key: "broker",
              label: t("brokerName"),
              type: "select",
              options: brokerOptions,
              value: currentBrokerId == null ? "" : currentBrokerId,
              // The Main broker field follows the broker picked here: moving
              // to or from a sub-broker shows or hides it, and its options
              // follow the newly picked broker.
              onChange: (controls) => {
                const pickedId =
                  controls.broker && controls.broker.value !== ""
                    ? Number(controls.broker.value)
                    : null;
                const picked =
                  pickedId == null
                    ? null
                    : brokerList.find((b) => Number(b.id) === pickedId) ||
                      null;
                fillSelect(
                  controls.mainBroker,
                  mainBrokerOptionsFor(pickedId),
                  parentIdOf(picked)
                );
              },
            },
            {
              // What a self-registered account asked for
              // (users.RequestedBrokerName). Approval links the broker named
              // here, so an admin corrects a wrong or misspelled name before
              // pressing Approve.
              key: "requestedBroker",
              label: t("requestedBroker"),
              value: String(u.RequestedBrokerName || ""),
            },
          ];

          // The main broker is a property of a SUB-broker: it is offered only
          // while the broker linked to the account works as a sub-broker.
          spec.push({
            key: "mainBroker",
            label: t("mainBroker"),
            type: "select",
            options: mainBrokerOptionsFor(currentBrokerId),
            value: parentIdOf(currentBroker),
            visibleWhen: (controls) => {
              const pickedId =
                controls.broker && controls.broker.value !== ""
                  ? Number(controls.broker.value)
                  : null;
              if (pickedId == null) return false;
              return isSubBroker(
                brokerList.find((b) => Number(b.id) === pickedId)
              );
            },
          });

          // Admins cannot change their own (or another admin's) role.
          if (String(u.Role) !== "1") {
            spec.push({
              key: "role",
              label: t("role"),
              type: "select",
              options: promoteRoleOptions,
              value: u.Role,
            });
            // The owner tag: an admin-managed marker on the account. Only owner
            // accounts manage the broker's other accounts (the broker client's
            // Team tab) - any account of the broker may carry it, several may,
            // and it can be taken away again.
            spec.push({
              key: "brokerOwner",
              label: t("brokerOwner"),
              type: "checkbox",
              value: Number(u.IsBrokerOwner) === 1,
            });
          }

          spec.push({
            key: "balance",
            label: t("balance"),
            type: "number",
            value: u.Balance,
          });

          // One pill per pre-made tag: the only tags that can be applied are the
          // ones the server knows, so nothing is typed here.
          const currentTags = tagsOf(u);
          for (const tag of tagOptions) {
            spec.push({
              key: `tag.${tag}`,
              label: t(`tag.${tag}`, tag),
              type: "checkbox",
              value: currentTags.includes(tag),
            });
          }

          const form = buildForm(
            spec,
            async (payload) => {
              const brokerId =
                payload.broker === "" || payload.broker == null
                  ? null
                  : Number(payload.broker);

              const userPatch = { BrokerId: brokerId };
              // The requested broker is the name the account asked for; an
              // empty value clears it.
              if (payload.requestedBroker !== undefined) {
                userPatch.RequestedBrokerName = String(
                  payload.requestedBroker ?? ""
                ).trim();
              }
              if (payload.role !== undefined && payload.role !== "") {
                userPatch.role = Number(payload.role);
              }
              // Only sent when the dialog offered the tag (never for an admin).
              if (payload.brokerOwner !== undefined) {
                userPatch.isBrokerOwner = Boolean(payload.brokerOwner);
              }
              if (payload.balance !== undefined) {
                userPatch.balance = Number(payload.balance);
              }

              await api(`/admin/users/${u.Username}`, {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(userPatch),
              });

              // The tags are their own endpoint: only send them when they moved.
              const wantedTags = tagOptions.filter((tag) => payload[`tag.${tag}`]);
              if (wantedTags.join(",") !== currentTags.join(",")) {
                await api(`/admin/users/${u.Username}/tags`, {
                  method: "PUT",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ tags: wantedTags }),
                });
              }

              // The main broker is a property of a sub-broker. The hidden
              // field (not a sub-broker) leaves the payload, so nothing is
              // patched on a broker that is a main broker itself. When it was
              // offered, the patch goes to the broker the account is linked
              // to now.
              if (payload.mainBroker !== undefined) {
                const linkedBroker =
                  brokerId == null
                    ? null
                    : brokerList.find((b) => Number(b.id) === brokerId) ||
                      null;
                const parentId =
                  payload.mainBroker === "" || payload.mainBroker == null
                    ? null
                    : Number(payload.mainBroker);
                const currentParentId = parentIdOf(linkedBroker) === ""
                  ? null
                  : Number(parentIdOf(linkedBroker));
                if (linkedBroker && parentId !== currentParentId) {
                  await api(`/brokers/${brokerId}`, {
                    method: "PATCH",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ ParentBrokerId: parentId }),
                  });
                }
              }

              toast(t("userUpdated"), "success");
              closeModal();
              adminUsers();
            },
            t("save")
          );
          openModal(`${t("edit")} ${u.Username}`, form);
        },
      },
      {
        // An admin sets a new password for the account (e.g. a broker who
        // forgot theirs). It is stored as a bcrypt hash by the server and can
        // never be read back; the account's sessions are signed out.
        label: t("setPassword"),
        class: "secondary",
        onClick: (u) => setUserPasswordForm(u),
      },
      {
        label: t("suspend"),
        class: "secondary",
        onClick: async (u) => {
          try {
            await api(`/admin/users/${u.Username}/suspend`, { method: "POST" });
            toast(t("userSuspended"), "success");
            adminUsers();
          } catch (err) {
            toast(err.message, "error");
          }
        },
      },
      {
        label: t("delete"),
        class: "danger",
        hover: true,
        onClick: (u) => deleteUser(u, () => adminUsers()),
      },
    ],
    null,
    null,
    {
      revealActions: true,
      sort: userSort,
      tableId: "users",
      // Sorting rebuilds the table (and its header input), so the rows are
      // remapped and the username filter re-applied after every render.
      onRender: (sorted, holder) => {
        const tbody =
          holder && holder.querySelector
            ? holder.querySelector("tbody")
            : null;
        const rowNodes = tbody ? Array.from(tbody.rows) : [];
        userFilterRows = sorted
          .map((u, index) => ({ name: u.Username, row: rowNodes[index] }))
          .filter((entry) => entry.row);
        applyUsernameFilter();
      },
    }
  );
  // Live accounts first; the soft-deleted ones (if any) are listed separately so
  // they can be restored without cluttering the table above.
  const children = [el("h2", t("users")), toolbar, table, userFilterStatus];
  if (deletedUsers.length) {
    children.push(el("h3", t("deletedUsers")));
    children.push(
      sortableTable(
        deletedUsers,
        [
          { key: "Username", label: t("username"), sortType: "text" },
          {
            key: "Role",
            label: t("role"),
            format: (v) => roleLabel(v),
            sortType: "number",
          },
          {
            key: "DeletedAt",
            label: t("deleted"),
            format: (v) => formatDateTime(v),
            sortType: "date",
          },
          { key: "DeletedBy", label: t("deletedBy"), sortType: "text" },
        ],
        (u) => [
          {
            label: t("restore"),
            class: "secondary",
            onClick: (u) => restoreUser(u, () => adminUsers()),
          },
        ],
        () => "row-deleted",
        null,
        { revealActions: true, sort: deletedUserSort, tableId: "deletedUsers" }
      )
    );
  }
  Content.replaceChildren(...children);
}

function registerUserForm() {
  const form = buildForm(
    [
      { key: "username", label: t("username"), value: "" },
      { key: "password", label: t("password"), type: "password", value: "" },
      {
        key: "role",
        label: t("role"),
        type: "select",
        options: [
          { label: t("role.1"), value: 1 },
          { label: t("role.2"), value: 2 },
          { label: t("role.3"), value: 3 },
        ],
        value: 3,
      },
    ],
    async (payload) => {
      const res = await fetch(`${API_BASE}/userreg`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${getToken()}`,
        },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 401) {
        redirectToLogin("sessionExpired");
        throw new Error(data.error || t("sessionExpired"));
      }
      if (!res.ok) {
        throw new Error(data.error || t("registrationFailed"));
      }
      toast(t("userCreated").replace("{u}", data.username), "success");
      closeModal();
      adminUsers();
    },
    t("createUser")
  );
  openModal(t("newUser"), form);
}

// An admin sets a new password for an account (a broker who forgot theirs). The
// new password is typed by the admin and stored as a bcrypt hash by the server -
// it can never be read back; the account's sessions are signed out.
function setUserPasswordForm(user) {
  const form = buildForm(
    [
      { key: "password", label: t("newPassword"), type: "password", value: "" },
      {
        key: "confirm",
        label: t("confirmPassword"),
        type: "password",
        value: "",
      },
    ],
    async (payload) => {
      const password = String(payload.password || "");
      if (password.length < 6) throw new Error(t("err.passwordLength"));
      if (password !== String(payload.confirm || "")) {
        throw new Error(t("passwordMismatch"));
      }
      await api(`/admin/users/${encodeURIComponent(user.Username)}/password`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });
      toast(fmt(t("userPasswordSet"), { u: user.Username }), "success");
      closeModal();
      adminUsers();
    },
    t("save")
  );
  openModal(`${t("setPassword")} ${user.Username}`, form);
}

// Admin > Password requests: the password-change requests brokers sent from the
// broker client, waiting for the office to approve (the requested password is
// applied) or reject them. The requested password itself is a bcrypt hash on the
// server and never travels to this client - the admin only decides.
async function passwordRequestsView() {
  const data = await api("/admin/password-requests");
  const list = (data && data.requests) || [];

  const toolbar = el("div", null, { class: "row" });
  const refresh = el("button", t("refresh"), {
    class: "secondary small",
    type: "button",
  });
  refresh.addEventListener("click", () => {
    passwordRequestsView().catch((err) => toast(err.message, "error"));
  });
  toolbar.appendChild(refresh);

  const table = renderTable(
    list,
    [
      { key: "Username", label: t("username") },
      {
        key: "BrokerName",
        label: t("brokerName"),
        format: (v) => v || "—",
      },
      {
        key: "RequestedAt",
        label: t("passwordRequests.requested"),
        format: (v) => (v ? formatDateTime(v) : "—"),
      },
    ],
    (row) => [
      {
        label: t("passwordRequests.approve"),
        class: "",
        onClick: async (r) => {
          try {
            await api(`/admin/password-requests/${r.id}/approve`, {
              method: "POST",
            });
            toast(
              fmt(t("passwordRequests.approvedToast"), { u: r.Username }),
              "success"
            );
            passwordRequestsView();
          } catch (err) {
            toast(err.message, "error");
          }
        },
      },
      {
        label: t("passwordRequests.reject"),
        class: "danger",
        onClick: (r) => rejectPasswordRequest(r),
      },
    ],
    null,
    null,
    { tableId: "passwordRequests" }
  );

  const children = [el("h2", t("nav.passwordRequests")), toolbar];
  children.push(
    list.length
      ? el(
          "p",
          fmt(t("passwordRequests.hint"), { n: String(list.length) }),
          { class: "muted" }
        )
      : el("p", t("passwordRequests.empty"), { class: "muted" })
  );
  if (list.length) children.push(table);
  Content.replaceChildren(...children);
}

async function rejectPasswordRequest(row) {
  const confirmed = await appConfirm(
    fmt(t("passwordRequests.rejectConfirm"), { u: row.Username }),
    { danger: true, title: t("passwordRequests.reject") }
  );
  if (!confirmed) return;
  try {
    await api(`/admin/password-requests/${row.id}/reject`, { method: "POST" });
    toast(
      fmt(t("passwordRequests.rejectedToast"), { u: row.Username }),
      "success"
    );
    passwordRequestsView();
  } catch (err) {
    toast(err.message, "error");
  }
}

// ---------------------------------------------------------------------------
// Branch management (admin only)
// ---------------------------------------------------------------------------

// List every branch (enabled and disabled) and let the admin create a new
// branch, rename one, or toggle it on/off. A disabled branch disappears from
// the login dropdown and blocks new insurances through it (enforced server-
// side). The server owns the branch registry; the client only drives it.
async function adminBranches() {
  const data = await api("/admin/branches");
  const branches = (data && data.branches ? data.branches : []).slice();
  branches.sort((a, b) => String(a.Name).localeCompare(String(b.Name)));

  const toolbar = el("div", null, { class: "row" });
  const addBtn = el("button", t("newBranch"));
  addBtn.addEventListener("click", () => branchForm());
  toolbar.appendChild(addBtn);

  const table = renderTable(
    branches,
    [
      { key: "Name", label: t("branchName") },
      {
        key: "Enabled",
        label: t("status"),
        format: (enabled) =>
          enabled ? t("branchEnabled") : t("branchDisabled"),
        cellClass: (b) => (b.Enabled ? "" : "muted"),
      },
      {
        key: "CreatedAt",
        label: t("created"),
        format: (v) => formatDateTime(v),
      },
    ],
    (branch) => [
      {
        label: t("edit"),
        class: "secondary",
        onClick: (b) => branchForm(b),
      },
      {
        // The on/off toggle is the row's hovering "X" (a tick when it brings the
        // branch back), so it looks and behaves like the deletes elsewhere.
        label: branch.Enabled ? t("disable") : t("enable"),
        class: branch.Enabled ? "danger" : "secondary",
        hover: true,
        icon: branch.Enabled ? "×" : "✓",
        onClick: async (b) => {
          try {
            await api(`/admin/branches/${b.id}`, {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ enabled: !b.Enabled }),
            });
            toast(t("branchUpdated"), "success");
            adminBranches();
            loadEnabledBranches();
          } catch (err) {
            toast(err.message, "error");
          }
        },
      },
    ],
    null,
    null,
    { revealActions: true }
  );

  Content.replaceChildren(el("h2", t("branches")), toolbar, table);
}

// Create (no argument) or rename (branch argument) a branch. Branches cannot be
// deleted — only disabled — so renaming is the only way to change a name.
function branchForm(branch) {
  const isEdit = !!branch;
  const form = buildForm(
    [
      {
        key: "name",
        label: t("branchName"),
        value: branch ? branch.Name : "",
      },
    ],
    async (payload) => {
      const name = String(payload.name ?? "").trim();
      if (!name) throw new Error(t("err.branchNameRequired"));

      if (isEdit) {
        await api(`/admin/branches/${branch.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name }),
        });
        toast(t("branchUpdated"), "success");
      } else {
        await api("/admin/branches", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name }),
        });
        toast(t("branchCreated"), "success");
      }
      closeModal();
      adminBranches();
      loadEnabledBranches();
    },
    isEdit ? t("saveChanges") : t("createBranch")
  );
  openModal(isEdit ? t("editBranch") : t("newBranch"), form);
}


// Soft-delete an insurance from the admin panel. The row is kept in the
// database (tagged with Deleted/DeletedAt/DeletedBy by the server) so it is
// never lost, but it is removed from `data.insurances` here so it disappears
// from the list without a reload, and the server excludes it from every
// other list/search endpoint so it no longer gets parsed (e.g. in the daily
// reconcile report).
async function deleteInsurance(insurance, onDone) {
  const confirmed = await appConfirm(
    t("deleteInsuranceConfirm").replace("{b}", insurance.BlancNumber),
    { danger: true, confirmLabel: t("delete") }
  );
  if (!confirmed) {
    return;
  }
  try {
    await api(`/insurances/${insurance.BlancNumber}`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        CreatedAt: localDateTimeNow(),
      }),
    });
    toast(t("insuranceDeleted"), "success");
    if (onDone) onDone();
  } catch (err) {
    toast(err.message, "error");
  }
}

// Restore a previously deleted insurance from the admin panel. The server
// re-applies the money the deletion removed (re-charging the broker when the
// policy was broker-funded) and gives the policy its real blanc number back, so
// it reappears in lists and reports. A deleted policy's key is a tombstone so
// the real number is free for a new policy; the row id names the exact deleted
// policy (more than one can exist for the same number over time), and the
// server refuses with BLANC_REUSED if the number has been used again.
async function restoreInsurance(insurance, onDone) {
  const confirmed = await appConfirm(
    t("restoreInsuranceConfirm").replace("{b}", insurance.BlancNumber),
    { confirmLabel: t("restore") }
  );
  if (!confirmed) {
    return;
  }
  try {
    await api(`/insurances/${insurance.BlancNumber}/restore`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        CreatedAt: localDateTimeNow(),
        InsuranceId: insurance.id ?? insurance.InsuranceId ?? null,
        DeletedKey: insurance.DeletedKey || null,
      }),
    });
    toast(t("insuranceRestored"), "success");
    if (onDone) onDone();
  } catch (err) {
    toast(err.message, "error");
  }
}

// Soft-delete a user account from the Users panel (the row's hovering "X"). The
// account is kept in the database - the server tags it with
// Deleted/DeletedAt/DeletedBy and drops its sessions - so it can no longer sign
// in or appear in the users list, but an admin can bring it back with
// restoreUser.
async function deleteUser(user, onDone) {
  const confirmed = await appConfirm(
    t("deleteUserConfirm").replace("{u}", user.Username),
    { danger: true, confirmLabel: t("delete") }
  );
  if (!confirmed) {
    return;
  }
  try {
    await api(`/admin/users/${user.Username}/delete`, { method: "POST" });
    toast(t("userDeleted"), "success");
    if (onDone) onDone();
  } catch (err) {
    toast(err.message, "error");
  }
}

// Restore a soft-deleted account: the server clears the Deleted flags, so the
// account can sign in and shows up in the users list again. Nothing else is
// reapplied - the delete never touched the password, broker link or balance.
async function restoreUser(user, onDone) {
  const confirmed = await appConfirm(
    t("restoreUserConfirm").replace("{u}", user.Username),
    { confirmLabel: t("restore") }
  );
  if (!confirmed) {
    return;
  }
  try {
    await api(`/admin/users/${user.Username}/restore`, { method: "POST" });
    toast(t("userRestored"), "success");
    if (onDone) onDone();
  } catch (err) {
    toast(err.message, "error");
  }
}

// Soft-delete a broker (the row's hovering "X"). The broker's balance, blanc
// batches, emails, tariffs and policies stay untouched - the server only tags
// the row with Deleted/DeletedAt/DeletedBy - so the broker disappears from the
// lists and stops being recognised as an email sender, and an admin can bring it
// back with restoreBroker.
async function deleteBroker(broker, onDone) {
  const confirmed = await appConfirm(
    t("deleteBrokerConfirm").replace("{b}", broker.Name),
    { danger: true, confirmLabel: t("delete") }
  );
  if (!confirmed) {
    return;
  }
  try {
    await api(`/brokers/${broker.id}`, { method: "DELETE" });
    toast(t("brokerDeleted"), "success");
    if (onDone) onDone();
  } catch (err) {
    toast(err.message, "error");
  }
}

// Restore a soft-deleted broker: the server clears the Deleted flags, so the
// broker (with the balance and blancs it kept) reappears in the lists.
async function restoreBroker(broker, onDone) {
  const confirmed = await appConfirm(
    t("restoreBrokerConfirm").replace("{b}", broker.Name),
    { confirmLabel: t("restore") }
  );
  if (!confirmed) {
    return;
  }
  try {
    await api(`/brokers/${broker.id}/restore`, { method: "POST" });
    toast(t("brokerRestored"), "success");
    if (onDone) onDone();
  } catch (err) {
    toast(err.message, "error");
  }
}

// Soft-delete one entry of the Current cash ledger (admin only, the row's
// hovering "X"). The entry is kept in the database - tagged with
// Deleted/DeletedAt/DeletedBy by the server - but it disappears from the ledger
// (and from the day's expenses and totals), and the money it moved is reversed:
// an increase is taken back off the drawer, a reduction is put back in. The
// server rejects a reversal the drawer cannot fund (e.g. the money was already
// spent or reset), so the balance can never go negative here.
async function deleteCashTransaction(tx, onDone) {
  const text = t("deleteTransactionConfirm")
    .replace("{i}", tx.id)
    .replace("{t}", t(tx.Type))
    .replace("{a}", money(tx.Amount))
    .replace("{c}", tx.Currency)
    .replace("{r}", tx.Reason || "");
  const confirmed = await appConfirm(text, {
    danger: true,
    confirmLabel: t("delete"),
  });
  if (!confirmed) {
    return;
  }
  try {
    await api(`/currentcash/transactions/${tx.id}`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        CreatedAt: localDateTimeNow(),
      }),
    });
    toast(t("transactionDeleted"), "success");
    if (onDone) onDone();
  } catch (err) {
    toast(err.message, "error");
  }
}

// Local calendar day as "YYYY-MM-DD" (built from local components, not
// toISOString, so the day never shifts around midnight).
function localDateString(d = new Date()) {
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// Current local wall-clock time as "YYYY-MM-DD HH:MM:SS" (MySQL DATETIME).
// Sent as the transaction/reset creation time so the server stores the
// client's local time instead of the database server's (UTC) clock.
function localDateTimeNow(d = new Date()) {
  const p = (n) => String(n).padStart(2, "0");
  return (
    `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ` +
    `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
  );
}

// The CreatedAt of a broker movement recorded for a chosen day and time of day
// ("YYYY-MM-DDTHH:mm" from an admin's picker): both are kept, so a backdated
// payment can say when it really happened. A bare day ("YYYY-MM-DD") keeps the
// current time of day, so the row still sorts last within its day. An empty or
// malformed value means "now".
function brokerMovementCreatedAt(picked, now = new Date()) {
  const stamp = localDateTimeNow(now);
  const value = String(
    picked === undefined || picked === null ? "" : picked
  ).trim();
  const m = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}):(\d{2}))?$/.exec(value);
  if (!m) return stamp;
  return `${m[1]} ${
    m[2] === undefined ? stamp.slice(11) : `${m[2]}:${m[3]}:00`
  }`;
}

// The current local wall clock as an <input type="datetime-local"> value
// ("YYYY-MM-DDTHH:mm"), the default of the admin's day-and-time pickers.
function localDateTimeInputNow(d = new Date()) {
  return localDateTimeNow(d).slice(0, 16).replace(" ", "T");
}

// The datetime-local value ("YYYY-MM-DDTHH:mm") of a stored DATETIME, so a
// picker opens on the moment that is actually recorded.
function datetimeInputValue(value) {
  const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})/.exec(
    String(value === undefined || value === null ? "" : value).trim()
  );
  return m ? `${m[1]}T${m[2]}:${m[3]}` : "";
}

// "YYYY-MM-DD" one calendar day after the given local date string.
function nextLocalDate(dateString) {
  const [y, m, d] = dateString.split("-").map(Number);
  return localDateString(new Date(y, m - 1, d + 1));
}

// "YYYY-MM-DD" one calendar day before the given local date string.
function previousLocalDate(dateString) {
  const [y, m, d] = dateString.split("-").map(Number);
  return localDateString(new Date(y, m - 1, d - 1));
}

// Admin-only fix for a shift that was never ended (e.g. an employee forgot to
// finish last night's shift).
//
// POST /currentcash/reset-asof splits all three branch balances at the cutoff
// from their movement timestamps: the part held at midnight is recorded as
// kept, and everything created after midnight stays in the live balances. The
// card balance and Cash from Brokers are split exactly like the cash drawer.
// A dry run returns the split for the confirmation; the real call applies it
// atomically on the server.
function fixShiftCashLabel(amounts) {
  return ["EUR", "TRY"]
    .map((currency) => `${money(amounts[currency] || 0)} ${currency}`)
    .join(" · ");
}

// Ask the server for a dry-run split of the cash drawer, card balance and Cash
// from Brokers at the shift cutoff. Nothing is written.
async function previewForgottenShiftSplit(branch, cutoff) {
  return api("/currentcash/reset-asof", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ branch, Cutoff: cutoff, DryRun: true }),
  });
}

async function applyForgottenShiftSplit(branch, cutoff) {
  return api("/currentcash/reset-asof", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ branch, Cutoff: cutoff }),
  });
}

function openForgottenShiftFix(branch, defaultDate) {
  const info = el("div", null, { class: "fix-shift" });
  info.appendChild(el("p", t("fixShiftHint")));

  const form = buildForm(
    [
      {
        key: "date",
        label: t("fixShiftDate"),
        type: "date",
        value: defaultDate,
      },
    ],
    async (payload) => {
      const shiftDate = String(payload.date || "").trim();
      const cutoff = shiftEndOfDayTimestamp(shiftDate);
      if (!cutoff) throw new Error(t("fixShiftInvalid"));
      if (shiftCloseIsFuture(cutoff, new Date())) {
        throw new Error(t("fixShiftFuture"));
      }

      let preview;
      try {
        preview = await previewForgottenShiftSplit(branch, cutoff);
      } catch (err) {
        throw new Error(translateError(err.message) || err.message);
      }
      const confirmed = await appConfirm(
        fmt(t("fixShiftConfirm"), {
          date: formatDateOnly(shiftDate),
          cutoff: formatDateTime(cutoff),
          keptCash: fixShiftCashLabel(preview.kept.cash),
          keptCard: money(preview.kept.card),
          keptBroker: fixShiftCashLabel(preview.kept.brokerCash),
          remainCash: fixShiftCashLabel(preview.remaining.cash),
          remainCard: money(preview.remaining.card),
          remainBroker: fixShiftCashLabel(preview.remaining.brokerCash),
        })
      );
      if (!confirmed) return;

      let applied;
      try {
        applied = await applyForgottenShiftSplit(branch, cutoff);
      } catch (err) {
        throw new Error(translateError(err.message) || err.message);
      }
      toast(
        fmt(t("fixShiftDone"), {
          date: formatDateOnly(shiftDate),
          keptCash: fixShiftCashLabel(applied.kept.cash),
          keptCard: money(applied.kept.card),
          keptBroker: fixShiftCashLabel(applied.kept.brokerCash),
        }),
        "success"
      );
      closeModal();
      // Show the closed day, where the new End shift rows are listed.
      currentCashView(branch, shiftDate);
    },
    t("fixShiftSubmit")
  );
  info.appendChild(form);
  openModal(t("fixShiftTitle"), info);
}

// Monotonic counter used to drop out-of-order renders: switching branch/date
// starts a new load, and only the most recently started one may paint. Without
// this, a slower earlier request can finish last and overwrite the UI with a
// stale branch, mixing up the daily report.
let currentCashSeq = 0;

// The day picked in the Current cash tab, kept outside the DOM. Switching nav
// tabs throws the view away and rebuilds it on return, so without this the day
// jumped back to today every time - the user had to re-pick it. Null means no
// day has been picked yet, so the tab opens on today.
let currentCashDate = null;

// The currencies the drawer tracks. Every cash movement (including a hand-over)
// records one of these; a new movement defaults to EUR, while TRY can be picked
// explicitly and is deducted from the TRY balance.
const CASH_CURRENCY_OPTIONS = [
  { label: "EUR", value: "EUR" },
  { label: "TRY", value: "TRY" },
];

// Sort state of the four ledger tables in the Current cash tab. Kept outside
// the DOM so changing the day (which rebuilds the view) or sorting one table
// never loses the order the other tables were left in.
const cashTableSort = {
  transactions: { key: null, dir: "desc" },
  expenses: { key: null, dir: "desc" },
  brokerCash: { key: null, dir: "desc" },
  cardInsurances: { key: null, dir: "desc" },
  cashInsurances: { key: null, dir: "desc" },
  resets: { key: null, dir: "desc" },
  handovers: { key: null, dir: "desc" },
};

// True when a per-currency balance object holds anything besides zero.
function hasNonZeroCash(balances) {
  return Object.values(balances || {}).some((value) => Number(value) !== 0);
}

// Sum the per-branch money rows the daily endpoint returns (each row carries
// Branch, EUR and TRY) into one per-currency object.
function cashRowsTotal(rows) {
  const total = { EUR: 0, TRY: 0 };
  for (const row of rows || []) {
    total.EUR += Number(row && row.EUR) || 0;
    total.TRY += Number(row && row.TRY) || 0;
  }
  total.EUR = Math.round(total.EUR * 100) / 100;
  total.TRY = Math.round(total.TRY * 100) / 100;
  return total;
}

// The day's per-currency total of one cash-ledger type (e.g. "handover"). The
// rows are the server's `transactions` list of the picked branch and day, so the
// Hand-overs card and the list under it always show the same money. A type the
// list does not hold totals to zeros - the card never invents a figure.
function cashTransactionsTotal(rows, type) {
  const total = { EUR: 0, TRY: 0 };
  for (const row of rows || []) {
    if (!row || String(row.Type) !== type) continue;
    const currency = String(row.Currency || "EUR").toUpperCase();
    if (!(currency in total)) total[currency] = 0;
    const amount = (Number(total[currency]) || 0) + (Number(row.Amount) || 0);
    total[currency] = Math.round(amount * 100) / 100;
  }
  return total;
}

// Add two per-currency money objects (e.g. the undone cash and broker-balance
// hand-overs) into one. Currencies the ledger supports are always present.
function sumCashBalances(first, second) {
  const total = { EUR: 0, TRY: 0 };
  for (const currency of Object.keys(total)) {
    total[currency] =
      Math.round(
        ((Number(first && first[currency]) || 0) +
          (Number(second && second[currency]) || 0)) *
          100
      ) / 100;
  }
  return total;
}

// The cash hand-overs recorded on one day. The hand-over statistics are
// company-wide and always live (see getHandoverStats on the server), so the list
// under them would otherwise ignore the day picker. CreatedAt is the local
// wall-clock DATETIME ("YYYY-MM-DD HH:MM:SS") the entry was stored with, so its
// first ten characters are the day the money was handed over.
function handoversOnDay(handovers, date) {
  return (handovers || []).filter(
    (handover) =>
      String((handover && handover.CreatedAt) || "").slice(0, 10) === date
  );
}

// Make a Current cash balance card a shortcut to its table. Cards with a zero
// balance stay inert: there is nothing to look at in the ledger. The card is
// also keyboard reachable, since it now behaves like a button.
function activateCashCard(card, section, active) {
  if (!card || !section || !active) return;
  card.classList.add("clickable");
  card.tabIndex = 0;
  card.setAttribute("role", "button");
  const open = () => {
    section.open = true;
    if (typeof section.scrollIntoView === "function") {
      section.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  };
  card.addEventListener("click", open);
  card.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    open();
  });
}

// The folding sections and cards of the Current cash tab carry a stable
// data-cash-fold key. Picking another day (or branch, or saving a movement)
// rebuilds the whole view; without this every fold the user had opened closed
// itself again and the table being read was lost. cashOpenFolds() records what
// was open in the view about to be replaced, applyCashFoldState() re-opens it
// on the rebuilt nodes and - when the tab was already on screen - marks the
// reloaded figures with .cash-updated, whose short flash (WorkPage.css) says
// "the data inside changed" without moving anything.
function cashOpenFolds() {
  const open = new Set();
  if (!Content || typeof Content.querySelectorAll !== "function") return open;
  for (const details of Content.querySelectorAll("details[data-cash-fold]")) {
    if (details.open) open.add(details.getAttribute("data-cash-fold"));
  }
  return open;
}

// `roots` are the new top-level nodes of the view: the cards row and each
// ledger section. A root may be a folding element itself or contain the folded
// cards. Only folds that were open are re-opened, so a first visit still starts
// folded. `flash` is true only when this is a rebuild of a view already on
// screen: a fresh visit gets no animation.
function applyCashFoldState(roots, openFolds, flash) {
  for (const root of roots) {
    if (!root || typeof root.querySelectorAll !== "function") continue;
    const folds = [];
    if (root.matches && root.matches("details[data-cash-fold]")) {
      folds.push(root);
    }
    folds.push(...root.querySelectorAll("details[data-cash-fold]"));
    for (const details of folds) {
      if (openFolds.has(details.getAttribute("data-cash-fold"))) {
        details.open = true;
      }
    }
    if (!flash) continue;
    // Every reloaded figure flashes once: the folding sections and the balance
    // cards above them.
    const figures = new Set(folds);
    if (root.matches && root.matches(".balance-card")) figures.add(root);
    for (const card of root.querySelectorAll(".balance-card")) {
      figures.add(card);
    }
    for (const node of figures) node.classList.add("cash-updated");
  }
}

async function currentCashView(overrideBranch, overrideDate) {
  const seq = ++currentCashSeq;

  // The tab may already be on screen - the day picker, the one-day steps, a
  // branch switch or a save all rebuild it. Remember which folds the user had
  // opened before the old view is thrown away: changing the day must swap only
  // the figures inside them, never fold the table being read. A fresh visit
  // through runLoader finds nothing here and opens collapsed, as before.
  const refreshing =
    Content.querySelectorAll("details[data-cash-fold]").length > 0;
  const openFolds = cashOpenFolds();

  // Admins can inspect/manage any branch's cash (not just the branch they
  // logged in with); workers are always scoped to their own login branch.
  const isAdmin = userRole === "1";
  let branch = overrideBranch || getBranch();

  // The transaction/reset history is shown one day at a time. A day the caller
  // asks for wins, then the day this tab was last left on; the first visit (and
  // every visit after "today" was picked) opens on today.
  const now = new Date();
  const today = localDateString(now);
  const date = overrideDate || currentCashDate || today;
  if (overrideDate) {
    // Remember a picked day so changing tabs and coming back keeps it. "Today"
    // is deliberately not stored: that leaves the tab opening on the real today
    // even when the app stays open past midnight.
    currentCashDate = overrideDate === today ? null : overrideDate;
  }

  let allBranchNames = [];
  if (isAdmin) {
    // The list carries the same derived drawer balance as this screen, so the
    // dashboard and this tab cannot disagree. tzOffset lets the server work out
    // the same "today".
    const branchesData = await api(
      `/currentcash/branches?tzOffset=${-now.getTimezoneOffset()}`
    );
    allBranchNames = Object.keys(branchesData.branches || {}).sort();
    // If the admin's own login branch has no record yet, default to the
    // first known branch so the view is never blank.
    if (!branch && allBranchNames.length) branch = allBranchNames[0];
  }

  // tzOffset (minutes east of UTC) lets the server work out the same "today".
  const tzOffset = -now.getTimezoneOffset();
  const dailyQuery =
    `/currentcash/daily?date=${encodeURIComponent(date)}` +
    `&tzOffset=${tzOffset}`;
  const [data, daily, dailyAll] = await Promise.all([
    api(
      `/currentcash?branch=${encodeURIComponent(branch)}` +
        `&date=${encodeURIComponent(date)}` +
        `&tzOffset=${tzOffset}`
    ),
    // Branch-scoped daily figures: the Available cash card needs this branch's
    // available cash.
    api(`${dailyQuery}&branch=${encodeURIComponent(branch)}`),
    // Country-wide daily figures for the Daily report card. The counts were
    // always country-wide; this call makes the money statistic country-wide
    // too instead of showing the selected branch only.
    api(dailyQuery),
  ]);

  // A newer load (branch or date switch) started while this one was in flight;
  // drop this stale response so it cannot overwrite the fresh view.
  if (seq !== currentCashSeq) return;

  const heading = el("h2", t("currentCash"));

  // Always show which branch the cash balance belongs to — never display a
  // balance without saying which branch holds it.
  heading.appendChild(
    el("span", ` — ${t("branch")}: ${branch || t("unknownBranch")}`, {
      class: "muted",
    })
  );

  // Admins get a row of buttons to switch between branches without needing to
  // log out/in with a different branch selected. The active branch is
  // highlighted; clicking another branch reloads the view for it. The buttons
  // sit on the left of the header row that also holds the day picker (built
  // further down, once the shown day is known).
  const branchSelector = el("div", null, { class: "branch-selector" });
  if (isAdmin && allBranchNames.length > 1) {
    for (const name of allBranchNames) {
      const isActive = name === branch;
      const btn = el("button", name, {
        class: isActive ? "branch-btn active" : "branch-btn",
        "aria-pressed": isActive ? "true" : "false",
      });
      btn.addEventListener("click", () => {
        currentCashView(name, date).catch((err) => toast(err.message, "error"));
      });
      branchSelector.appendChild(btn);
    }
  }

  // Balance cards are shortcuts to the ledger below them. Every role gets the
  // Available cash, Card balance and Cash from brokers cards; the card titles
  // carry no branch name (the heading above the row already says which branch
  // is shown).
  //
  // The cards sit in fixed-width columns so folding one open or shut never
  // reflows the row: a card keeps its place whether it is open or closed.
  const cardsRow = el("div", null, { class: "cash-cards" });
  const leftCol = el("div", null, { class: "cash-cards-left" });
  // Expenses and Hand-overs share one column, so the Hand-overs card sits
  // directly under the Expenses one.
  const moneyCol = el("div", null, { class: "cash-cards-stack" });
  // Kept in variables (rather than only inside the blocks below) so each card
  // can be wired to its ledger section once the sections exist.
  let balanceCard = null;
  let cardCard = null;

  // The branch's cash drawer, derived from its cash policies and manual
  // movements for the picked day (the day picker below switches it).
  balanceCard = el("div", null, { class: "balance-card" });
  balanceCard.appendChild(el("h3", t("availableCash")));
  fillBalanceCard(balanceCard, daily.availableCash || {});
  leftCol.appendChild(balanceCard);

  // The picked day's walk-in card money of this branch: the prices of the
  // walk-in card policies CREATED that day, added together - exactly the figure
  // the Daily report shows as "Balance from walk-ins card" (same server rows,
  // summed with the same helper) and exactly the list the card opens. It follows
  // the day picker like every other card of this column, so walking the dates
  // back shows what each day collected by card instead of one running balance.
  //
  // An annulled card policy still counts at the price it was sold for: the
  // server sends the walk-in card rows at their full price, so the card, the
  // heading of the list and the Daily report line can never disagree.
  const dayWalkInCard = cashRowsTotal(daily.cardPayments);
  cardCard = el("div", null, {
    class: "balance-card",
    title: t("cardBalanceHint"),
  });
  cardCard.appendChild(el("h3", t("cardBalance")));
  fillBalanceCard(cardCard, dayWalkInCard);
  leftCol.appendChild(cardCard);

  // Cash from brokers: the money brokers handed over at this branch on the
  // picked day. A top-up counts on the date and time entered when it was
  // recorded, so a historical correction stays on its own day instead of
  // raising today's figure. It is kept apart from the cash drawer above (a
  // broker top-up no longer increases Available cash) and is shown to everyone,
  // admins included. It is the LAST card of the column, right under the card
  // balance.
  const brokerCashCard = el("div", null, { class: "balance-card" });
  brokerCashCard.appendChild(el("h3", t("cashFromBrokers")));
  fillBalanceCard(brokerCashCard, data.brokerCash);
  leftCol.appendChild(brokerCashCard);
  cardsRow.appendChild(leftCol);

  // Expenses: the money this branch spent out of its drawer on the picked day
  // (the "Expense" entries). A card so the day's total can be read at a glance;
  // the individual entries stay in the collapsible list below. Hand-overs are
  // not spends and are never part of this figure.
  // Note: the server still spells its payload fields `totalExpences` /
  // `expences`, so those keep the old spelling here - only the UI text is
  // corrected.
  const expensesCard = el("div", null, {
    class: "balance-card expenses-card",
    title: t("expensesHint"),
  });
  expensesCard.appendChild(el("h3", t("expenses")));
  fillBalanceCard(expensesCard, data.totalExpences);
  moneyCol.appendChild(expensesCard);

  // Hand-overs: the money given to a person out of this branch's drawer on the
  // picked day. It is neither a sale nor an expense, so it has its own card
  // directly under the Expenses one; the individual entries stay in the
  // collapsible Handed over cash list below. Only the hand-overs GIVEN that day
  // are summed (a returned one is a different ledger row and is not netted
  // here), and the figure follows the day picker like every other card.
  const dayHandovers = cashTransactionsTotal(data.transactions, "handover");
  const handoversCard = el("div", null, {
    class: "balance-card handovers-card",
    title: t("dayHandoversHint"),
  });
  handoversCard.appendChild(el("h3", t("dayHandovers")));
  fillBalanceCard(handoversCard, dayHandovers);
  moneyCol.appendChild(handoversCard);
  cardsRow.appendChild(moneyCol);

  // A row inside a report card. `extraClass` lets a sub-figure be indented
  // under the total it belongs to.
  const dailyStat = (label, value, hint, extraClass) => {
    const attrs = {
      class: extraClass
        ? `daily-report-row ${extraClass}`
        : "daily-report-row",
    };
    if (hint) attrs.title = hint;
    const row = el("div", null, attrs);
    row.appendChild(el("span", label, { class: "muted" }));
    row.appendChild(el("span", value));
    return row;
  };
  // The two halves of the Daily report card.
  const dailyGroup = (label) =>
    el("h4", label, { class: "daily-report-group" });
  // The country-wide figure is the distance between the day's lowest and
  // highest policy number, so name the two policies that set those ends: a
  // single mistyped or out-of-series number is what makes the figure jump, and
  // showing the two policy numbers makes that visible straight away.
  const dailyRangeStat = (label, value, range, hint) => {
    const attrs = { class: "daily-report-row" };
    if (hint) attrs.title = hint;
    const row = el("div", null, attrs);
    row.appendChild(el("span", label, { class: "muted" }));
    const box = el("div", null, { class: "daily-report-range" });
    box.appendChild(
      el("span", String(value ?? 0), { class: "daily-report-range-value" })
    );
    const first = range && range.first;
    const last = range && range.last;
    const entries = [];
    if (
      first &&
      last &&
      first.BlancNumber &&
      first.BlancNumber === last.BlancNumber
    ) {
      // One numbered policy that day: it sets both ends of the range.
      entries.push(["countryWideSinglePolicy", first]);
    } else {
      if (first) entries.push(["countryWideFromPolicy", first]);
      if (last) entries.push(["countryWideToPolicy", last]);
    }
    for (const [labelKey, policy] of entries) {
      // Only the policy number is shown for these two rows. The rest of the
      // record (blank number, branch, author, date) made the line long enough
      // to run out of the card, so it stays in the API payload and is not
      // rendered here.
      // The whole line is a button: clicking the label or the number copies the
      // policy number (both ends of the range, and the single policy when there
      // is only one), so it can be pasted straight into the lookup or checked
      // elsewhere.
      const line = el("button", null, {
        type: "button",
        class: "daily-report-policy",
        title: t("countryWideCopyPolicyHint"),
      });
      line.addEventListener("click", () =>
        copyPolicyNumber(policy.PolicyNumber)
      );
      line.appendChild(el("span", t(labelKey), { class: "muted" }));
      line.appendChild(
        el("span", policy.PolicyNumber, { class: "daily-report-policy-number" })
      );
      box.appendChild(line);
    }
    row.appendChild(box);
    return row;
  };

  // Hand-over statistics (admin only): how much money left the company because
  // it was handed to a person - from a branch drawer or from a broker's balance
  // - and how much of it has come back. The figures cover every branch and
  // every broker, so they do not change with the branch selector above; the
  // outstanding hand-overs are listed further down with their branch.
  if (isAdmin && data.handoverStats) {
    const stats = data.handoverStats;
    const handoverCard = foldedCard(t("handoverStats"), {
      foldKey: "handoverStats",
      className: "handover-card",
      hint: t("handoverStatsHint"),
    });

    handoverCard.appendChild(dailyGroup(t("handoverGroupHandedOver")));
    handoverCard.appendChild(
      dailyStat(
        t("handedOverFromDrawer"),
        renderCashBalances(
          stats.cash &&
            (stats.cash.handedOverFromDrawer || stats.cash.handedOver)
        ),
        t("handedOverFromDrawerHint")
      )
    );
    handoverCard.appendChild(
      dailyStat(
        t("handedOverFromBrokerCash"),
        renderCashBalances(stats.cash && stats.cash.handedOverFromBrokerCash),
        t("handedOverFromBrokerCashHint")
      )
    );
    handoverCard.appendChild(
      dailyStat(
        t("handedOverFromBrokerBalance"),
        renderCashBalances(stats.balance && stats.balance.handedOver),
        t("handedOverFromBrokerBalanceHint")
      )
    );

    handoverCard.appendChild(dailyGroup(t("handoverGroupReturns")));
    handoverCard.appendChild(
      dailyStat(
        t("returnedToDrawer"),
        renderCashBalances(stats.cash && stats.cash.returnedToDrawer),
        t("returnedToDrawerHint")
      )
    );
    handoverCard.appendChild(
      dailyStat(
        t("returnedToBrokerCash"),
        renderCashBalances(stats.cash && stats.cash.returnedToBrokerCash),
        t("returnedToBrokerCashHint")
      )
    );
    handoverCard.appendChild(
      dailyStat(
        t("returnedToBank"),
        renderCashBalances(stats.cash && stats.cash.returnedToBank),
        t("returnedToBankHint")
      )
    );
    handoverCard.appendChild(
      dailyStat(
        t("handoverUndone"),
        renderCashBalances(
          sumCashBalances(
            stats.cash && stats.cash.undone,
            stats.balance && stats.balance.undone
          )
        ),
        t("handoverUndoneHint")
      )
    );

    handoverCard.appendChild(dailyGroup(t("handoverGroupOutstanding")));
    handoverCard.appendChild(
      dailyStat(
        t("handoverCashOutstanding"),
        renderCashBalances(
          stats.cash &&
            (stats.cash.drawerOutstanding || stats.cash.outstanding)
        ),
        t("handoverCashOutstandingHint")
      )
    );
    handoverCard.appendChild(
      dailyStat(
        t("handoverBrokerCashOutstanding"),
        renderCashBalances(stats.cash && stats.cash.brokerCashOutstanding),
        t("handoverBrokerCashOutstandingHint")
      )
    );
    handoverCard.appendChild(
      dailyStat(
        t("handoverBalanceOutstanding"),
        renderCashBalances(stats.balance && stats.balance.outstanding),
        t("handoverBalanceOutstandingHint")
      )
    );
    cardsRow.appendChild(handoverCard);
  }

  // Daily report: country-wide insurance statistics for the picked day. It is
  // independent of the branch selector above - insurances and money are
  // counted across ALL branches. The two halves are the number of insurances
  // and the money they brought in.
  //
  // Every money line is the price of the policies created on that day, split by
  // payment channel: walk-in cash, walk-in card and broker-funded. The walk-in
  // card line is the plain sum of the prices of the day's walk-in card
  // insurances (the server sends them at their full price), so it is exactly
  // that: all walk-in card insurance prices added together.
  //
  // The total is the sum of those three lines, so the figures on the card always
  // add up to the total shown above them.
  const walkInCash = cashRowsTotal(dailyAll.cashPayments);
  const walkInCard = cashRowsTotal(dailyAll.cardPayments);
  const brokerInsuranceMoney = cashRowsTotal(dailyAll.brokerBalance);
  const totalDailyBalance = sumCashBalances(
    sumCashBalances(walkInCash, walkInCard),
    brokerInsuranceMoney
  );

  const dailyCard = foldedCard(t("dailyReport"), {
    foldKey: "dailyReport",
    className: "daily-report",
  });

  // Insurance number statistics.
  dailyCard.appendChild(dailyGroup(t("insuranceNumberStatistics")));
  dailyCard.appendChild(
    dailyStat(t("totalInsurances"), String(dailyAll.totalInsurances ?? 0))
  );
  dailyCard.appendChild(
    dailyStat(
      t("brokerInsurances"),
      String(dailyAll.brokerInsurances ?? 0),
      undefined,
      "daily-report-sub"
    )
  );
  dailyCard.appendChild(
    dailyStat(
      t("walkInInsurances"),
      String(dailyAll.walkInInsurances ?? 0),
      undefined,
      "daily-report-sub"
    )
  );
  dailyCard.appendChild(
    dailyRangeStat(
      t("countryWideInsurances"),
      dailyAll.countryWideInsurances ?? 0,
      dailyAll.countryWideRange,
      t("countryWideInsurancesHint")
    )
  );

  // Insurance money statistics: the day's total, split by where the money came
  // from.
  dailyCard.appendChild(dailyGroup(t("insuranceMoneyStatistics")));
  dailyCard.appendChild(
    dailyStat(
      t("totalDailyBalance"),
      renderCashBalances(totalDailyBalance),
      t("totalDailyBalanceHint")
    )
  );
  dailyCard.appendChild(
    dailyStat(
      t("balanceFromBrokerInsurances"),
      renderCashBalances(brokerInsuranceMoney),
      t("balanceFromBrokerInsurancesHint"),
      "daily-report-sub"
    )
  );
  dailyCard.appendChild(
    dailyStat(
      t("balanceFromWalkInsCash"),
      renderCashBalances(walkInCash),
      t("balanceFromWalkInsCashHint"),
      "daily-report-sub"
    )
  );
  dailyCard.appendChild(
    dailyStat(
      t("balanceFromWalkInsCard"),
      renderCashBalances(walkInCard),
      t("balanceFromWalkInsCardHint"),
      "daily-report-sub"
    )
  );

  cardsRow.appendChild(dailyCard);

  const actions = el("div", null, { class: "row" });
  const incBtn = el("button", t("increase"));
  // "Expense": money the branch spent - it leaves the drawer AND counts as an
  // expense (the server records it as Type "reduce"). The day's Total daily
  // balance is insurance money only, so an expense never changes it.
  const expenseBtn = el("button", t("expense"), { class: "secondary" });
  // "Hand over": money given to a person. The popup asks which pool it comes
  // from - the drawer (Available cash) or the branch's Cash from brokers - and
  // it is recorded with the person who took it. Either way it is not a sale and
  // not an expense, so the Total daily balance and the expenses stay untouched.
  const handOverBtn = el("button", t("handOver"), { class: "secondary" });
  const resetBtn = el("button", t("resetTo0"), { class: "danger" });
  actions.appendChild(incBtn);
  actions.appendChild(expenseBtn);
  actions.appendChild(handOverBtn);
  // Admins have no shifts: "End shift" closes a worker's day (it zeroes the
  // branch's drawer, card balance and cash from brokers), so it is a worker
  // action. An admin repairs a forgotten shift with the button below instead.
  if (!isAdmin) {
    actions.appendChild(resetBtn);
  }

  // Admin-only repair for a shift that was never ended. The reset is recorded
  // at the chosen time, so the forgotten night's report is corrected while the
  // current balances are cleared now.
  if (isAdmin) {
    const fixBtn = el("button", t("fixShift"), { class: "secondary" });
    fixBtn.addEventListener("click", () => {
      // The common case is last night's shift; another past day can still be
      // picked in the modal.
      openForgottenShiftFix(branch, previousLocalDate(localDateString()));
    });
    actions.appendChild(fixBtn);
  }

  // The move-cash form shared by the three buttons. `kind` is the API path
  // segment AND the ledger type the server records: "increase", "reduce" (the
  // "Expense" button) or "handover". A hand-over additionally asks WHICH money
  // is given away - the branch's current cash (the drawer) or its Cash from
  // Brokers, which is kept apart from the drawer - and who received it.
  function cashForm(kind, title) {
    const spec = [];
    // A hand-over may take the money from either pool. The drawer is the
    // default, exactly as before; "Cash from brokers" never touches the
    // drawer and is limited to what the brokers actually handed over.
    if (kind === "handover") {
      spec.push({
        key: "Pool",
        label: t("handoverPool"),
        type: "select",
        options: [
          { label: t("handoverPoolDrawer"), value: "drawer" },
          { label: t("handoverPoolBroker"), value: "broker" },
        ],
        value: "drawer",
      });
    }
    spec.push(
      {
        key: "amount",
        label: t("amount"),
        type: "number",
        // Cents must be allowed: a number input without a step defaults to
        // whole numbers and the browser refuses "12.50" as invalid, so a
        // hand-over (and an increase / expense) could not carry decimals.
        step: "0.01",
        value: "",
      },
      {
        key: "currency",
        label: t("currency"),
        type: "select",
        options: CASH_CURRENCY_OPTIONS,
        // A new movement (hand-over included) defaults to euros.
        value: "EUR",
      },
      { key: "reason", label: t("reason"), value: "" }
    );
    if (kind === "handover") {
      spec.push({
        key: "Recipient",
        label: t("handedTo"),
        value: "",
        placeholder: t("handedToPlaceholder"),
      });
    }
    // An admin may record ANY of these movements on an earlier day and at an
    // earlier time (money that moved before anyone could enter it): the picker
    // carries a 24-hour clock and cannot name a day that has not happened yet.
    // A worker always records "now".
    if (isAdmin) {
      spec.push({
        key: "date",
        label:
          kind === "handover"
            ? t("handoverDate")
            : kind === "increase"
            ? t("increaseDate")
            : t("expenseDate"),
        type: "datetime-local",
        value: localDateTimeInputNow(),
        max: localDateString(),
      });
    }
    const submitLabel =
      kind === "increase"
        ? t("increase")
        : kind === "handover"
        ? t("handOver")
        : t("expense");
    const form = buildForm(
      spec,
      async (payload) => {
        // Attach the branch and the client's local creation time before sending.
        // The server stores CreatedAt as sent, instead of stamping it with the
        // database server's (UTC) clock. An admin's picker carries the day AND
        // the 24-hour clock: they travel as `date` (the calendar day the server
        // validates) and `time`, and CreatedAt takes both. A worker's movement is
        // simply "now".
        payload.branch = branch;
        const picked = isAdmin ? payload.date : "";
        payload.CreatedAt = brokerMovementCreatedAt(picked);
        if (picked) {
          const parts = dateFieldParseDateTime(picked);
          payload.date = parts.iso;
          payload.time = parts.time;
        }
        payload.TzOffset = -new Date().getTimezoneOffset();
        await api(`/currentcash/${kind}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        toast(
          kind === "increase"
            ? t("currentCashIncreased")
            : kind === "handover"
            ? t("cashHandedOver")
            : t("expenseRecorded"),
          "success"
        );
        closeModal();
        currentCashView(branch, date);
      },
      submitLabel
    );
    openModal(title, form);
  }
  incBtn.addEventListener("click", () =>
    cashForm("increase", t("currentCashIncreased"))
  );
  expenseBtn.addEventListener("click", () =>
    cashForm("reduce", t("recordExpense"))
  );
  handOverBtn.addEventListener("click", () =>
    cashForm("handover", t("handOverCash"))
  );
  // After a shift is closed the documents that have left the 7-day window are
  // downloaded to this PC and only then removed from the database
  // (src/documentArchive.js, one batch per shift at most). Runs in the main
  // process so a few hundred MB never cross the renderer and the dashboard
  // keeps working while the files arrive.
  function archiveExpiredDocuments() {
    if (!window.bridge || typeof window.bridge.DocumentArchive !== "function") {
      return;
    }
    const token = typeof getToken === "function" ? getToken() : "";
    if (!token) return;
    window.bridge
      .DocumentArchive({ token })
      .then((result) => {
        if (!result || result.error || !result.files) return;
        toast(
          fmt(t("documentArchiveDone"), {
            files: result.files,
            folder: result.folder,
          }),
          "success"
        );
      })
      .catch((err) => console.warn("Document archive failed:", err));
  }

  resetBtn.addEventListener("click", async () => {
    const confirmed = await appConfirm(t("resetConfirm"), { danger: true });
    if (!confirmed) return;
    try {
      // "Reset to 0" also clears the branch's cash from brokers, recording what
      // was kept.
      await api("/currentcash/reset", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          branch,
          CreatedAt: localDateTimeNow(),
          TzOffset: -new Date().getTimezoneOffset(),
        }),
      });
      toast(t("currentCashReset"), "success");
      currentCashView(branch, date);
      archiveExpiredDocuments();
    } catch (err) {
      toast(err.message, "error");
    }
  });

  function openTransactionEditor(tx) {
    // A hand-over keeps its own type: it may be corrected (amount, currency,
    // reason, who took the money), but it cannot be turned into an expense or an
    // increase - that would move money between Total daily cash and the expenses
    // without any matching ledger row. So its type select is left out and the
    // server keeps 'handover' (see PATCH /currentcash/transactions/:id).
    const isHandover = String(tx.Type || "") === "handover";
    const spec = [];
    if (!isHandover) {
      spec.push({
        key: "type",
        label: t("type"),
        type: "select",
        options: [
          { label: t("increase"), value: "increase" },
          { label: t("expense"), value: "reduce" },
        ],
        value: tx.Type,
      });
    }
    spec.push(
      {
        key: "amount",
        label: t("amount"),
        type: "number",
        // Cents must be allowed, exactly as in cashForm: without a step the
        // browser refuses a decimal amount, so a corrected hand-over could not
        // keep the cents it was recorded with.
        step: "0.01",
        value: tx.Amount,
      },
      {
        key: "currency",
        label: t("currency"),
        type: "select",
        options: CASH_CURRENCY_OPTIONS,
        value: tx.Currency || "EUR",
      },
      { key: "reason", label: t("reason"), value: tx.Reason }
    );
    if (isHandover) {
      spec.push({
        key: "Recipient",
        label: t("handedTo"),
        value: tx.Recipient || "",
        placeholder: t("handedToPlaceholder"),
      });
      // An admin can correct which day AND which time (24-hour clock) the
      // hand-over belongs to. The picker cannot name a future day.
      if (isAdmin) {
        spec.push({
          key: "date",
          label: t("handoverDate"),
          type: "datetime-local",
          value: datetimeInputValue(tx.CreatedAt),
          max: localDateString(),
        });
      }
    }
    const form = buildForm(
      spec,
      async (payload) => {
        // Stamp the correction's own ledger entries with the worker's local
        // time (the original transaction keeps its CreatedAt unless the admin
        // moved the picker). A picked day and 24-hour clock are sent as `date`
        // and `time`, which the server accepts from an admin only.
        payload.CreatedAt = localDateTimeNow();
        if (isHandover && isAdmin && payload.date) {
          const parts = dateFieldParseDateTime(payload.date);
          payload.date = parts.iso;
          payload.time = parts.time;
        }
        payload.TzOffset = -new Date().getTimezoneOffset();
        await api(`/currentcash/transactions/${tx.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        toast(t("transactionUpdated"), "success");
        closeModal();
        currentCashView(branch, date);
      },
      t("saveChanges")
    );
    if (isHandover) {
      // A hand-over keeps the pool it came from (the server refuses to move the
      // money between current cash and Cash from Brokers), so the pool is shown
      // as a note instead of an editable field.
      const body = el("div");
      body.appendChild(
        el(
          "p",
          `${t("handoverPool")}: ${
            String(tx.Pool || "drawer") === "broker"
              ? t("handoverPoolBroker")
              : t("handoverPoolDrawer")
          }`,
          { class: "muted" }
        )
      );
      body.appendChild(form);
      openModal(`${t("editTransaction")} #${tx.id}`, body);
      return;
    }
    openModal(`${t("editTransaction")} #${tx.id}`, form);
  }

  // Undo a hand-over: ask how much came back and where it went. "Office
  // drawer" puts it back into available cash (a 'handover_return' ledger row);
  // a hand-over taken from Cash from Brokers goes back into THAT pool instead
  // (its option says so; the destination is still "drawer" - the money stays in
  // the branch). "Company bank account" touches neither and only lowers the
  // handed-over total. The server refuses more than is still out.
  function openUndoHandover(handover) {
    const fromBrokerCash =
      String((handover && handover.Pool) || "drawer") === "broker";
    const spec = [
      {
        key: "Amount",
        label: t("amount"),
        type: "number",
        step: "0.01",
        value: handover.Remaining,
      },
      {
        key: "Destination",
        label: t("undoHandoverDestination"),
        type: "select",
        options: [
          {
            label: fromBrokerCash
              ? t("undoHandoverBrokerCash")
              : t("undoHandoverDrawer"),
            value: "drawer",
          },
          { label: t("undoHandoverBank"), value: "bank" },
        ],
        value: "drawer",
      },
      { key: "Reason", label: t("undoHandoverReason"), value: "" },
    ];
    const form = buildForm(
      spec,
      async (payload) => {
        payload.CreatedAt = localDateTimeNow();
        payload.TzOffset = -new Date().getTimezoneOffset();
        await api(`/currentcash/handover/${handover.id}/undo`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        toast(
          payload.Destination === "bank"
            ? t("handoverReturnedToBank")
            : fromBrokerCash
            ? t("handoverReturnedToBrokerCash")
            : t("handoverReturnedToDrawer"),
          "success"
        );
        closeModal();
        currentCashView(branch, date);
      },
      t("undoHandoverSubmit")
    );
    openModal(fmt(t("undoHandoverTitle"), { i: handover.id }), form);
  }

  // The hover "Edit insurance" of every policy row on this screen. The row IS
  // the policy (the tables are read straight from the insurance table), so
  // openInsuranceEditorForRow re-reads it and opens the editor for it. Saving
  // rebuilds the whole screen: a price, payment type or annulment moves the
  // cards and the other ledgers as well.
  const policyRowActions = (policy) => [
    {
      label: t("editInsurance"),
      class: "edit",
      hover: true,
      icon: "✎",
      onClick: () =>
        openInsuranceEditorForRow(policy, () => currentCashView(branch, date)),
    },
  ];

  // The day's full ledger. Policies write no cash_transactions row, so the
  // combined list adds the walk-in (cash and card) and broker-funded policies
  // to the drawer movements and the broker's manual payments.
  const combinedTransactions = combinedCashTransactions(data);
  const txTable = sortableTable(
    combinedTransactions,
    [
      {
        key: "Type",
        label: t("type"),
        render: (_v, tx) => transactionTypeCell(tx),
        sortValue: (tx) => transactionTypeLabel(tx),
        sortType: "text",
      },
      { key: "BlancNumber", label: t("blankNo"), format: (v) => v || "—", sortType: "text" },
      { key: "PolicyNumber", label: t("policyNumber"), format: (v) => v || "—", sortType: "text" },
      {
        key: "Amount",
        label: t("amount"),
        format: (v) => money(v),
        cellClass: amountCellClass,
        sortType: "number",
      },
      { key: "Currency", label: t("currency"), sortType: "text" },
      { key: "Username", label: t("user"), sortType: "text" },
      { key: "Reason", label: t("reason"), sortType: "text" },
      // Only a hand-over carries it, but the column is shown for every row so
      // the ledger reads as one table: it says who walked away with the money.
      {
        key: "Recipient",
        label: t("handedTo"),
        format: (v) => v || "",
        sortType: "text",
      },
      // The bill a broker payment (a top-up or a hand-over) is connected to; an
      // admin clicks it to connect the payment to a bill or take it off one.
      // Every other row simply shows a dash.
      {
        key: "BillId",
        label: t("bills.colBill"),
        render: (_v, tx) =>
          brokerPaymentBillCell(
            { id: tx && tx.BrokerId, Name: tx && tx.BrokerName },
            tx,
            () => currentCashView(branch, date)
          ),
        sortValue: (tx) => brokerPaymentBillLabel(tx),
        sortType: "text",
      },
      {
        key: "CreatedAt",
        label: t("created"),
        format: (v) => formatDateTime(v),
        sortType: "date",
      },
    ],
    // A policy row (walk-in or broker-funded) is corrected through its
    // insurance: the row's amount IS the policy's price, so the hover "Edit
    // insurance" opens that policy. Only a row of the drawer ledger can be
    // edited here; a broker payment is corrected through the broker's history,
    // and a hand-over RETURN is a locked bookkeeping row (it is undone through
    // the hand-over itself).
    (tx) => {
      const rowActions = [];
      if (tx.Source === "insurance" && String(tx.BlancNumber ?? "").trim()) {
        rowActions.push(...policyRowActions(tx));
      }
      if (tx.Source !== "cash") return rowActions;
      if (String(tx.Type || "") === "handover_return") return rowActions;
      // The author edits it; an admin may also correct any hand-over (for
      // example its date), whoever recorded it.
      const canEdit =
        String(tx.Username) === String(username) ||
        (isAdmin && String(tx.Type || "") === "handover");
      if (canEdit) {
        rowActions.push({
          label: t("edit"),
          class: "",
          onClick: () => openTransactionEditor(tx),
        });
      }
      if (isAdmin) {
        rowActions.push({
          label: t("deleteTransaction"),
          class: "danger",
          hover: true,
          onClick: () =>
            deleteCashTransaction(tx, () => currentCashView(branch, date)),
        });
      }
      return rowActions;
    },
    // Soft green for money in, soft red for money spent, muted amber for money
    // handed over to a person; an amount above the currency's notable amount
    // (100 EUR / 5 500 TRY) is tinted a step stronger.
    (tx) => transactionRowClass(tx),
    undefined,
    { sort: cashTableSort.transactions }
  );
  // Handed-over cash that has not come back yet (admin only). Like every other
  // ledger on this screen it follows the day picker: only the hand-overs
  // recorded on the picked day are listed, so an older one is reached by picking
  // its day. The statistics card above stays company-wide - "still handed over"
  // is a live total, not a figure of one day.
  let handoverSection = null;
  if (isAdmin && data.handoverStats) {
    const outstandingHandovers = handoversOnDay(
      data.handoverStats.handovers,
      date
    ).filter((h) => Number(h.Remaining) > 0);
    const handoversTable = sortableTable(
      outstandingHandovers,
      [
        { key: "Branch", label: t("branch"), sortType: "text" },
        {
          key: "Pool",
          label: t("handoverPool"),
          format: (_v, h) =>
            String((h && h.Pool) || "drawer") === "broker"
              ? t("handoverPoolBrokerShort")
              : t("handoverPoolDrawerShort"),
          sortValue: (h) =>
            String((h && h.Pool) || "drawer") === "broker"
              ? t("handoverPoolBrokerShort")
              : t("handoverPoolDrawerShort"),
          sortType: "text",
        },
        { key: "Recipient", label: t("handedTo"), sortType: "text" },
        {
          // Who recorded the hand-over (the signed-in user who pressed "Hand
          // over"). Read from the hand-over's `Username`; an older row recorded
          // before it was kept shows a dash.
          key: "Username",
          label: t("author"),
          format: (v) => v || "—",
          sortType: "text",
        },
        {
          key: "Amount",
          label: t("amount"),
          format: (v) => money(v),
          cellClass: amountCellClass,
          sortType: "number",
        },
        { key: "Currency", label: t("currency"), sortType: "text" },
        {
          key: "Returned",
          label: t("handoverReturnedAmount"),
          format: (v) => money(v),
          sortType: "number",
        },
        {
          key: "Remaining",
          label: t("handoverRemaining"),
          format: (v) => money(v),
          sortType: "number",
        },
        { key: "Reason", label: t("reason"), sortType: "text" },
        {
          key: "CreatedAt",
          label: t("created"),
          format: (v) => formatDateTime(v),
          sortType: "date",
        },
      ],
      (h) => [
        {
          // The admin may correct a hand-over (amount, recipient, day) from
          // here as well - including one taken from Cash from brokers, which is
          // not listed in the drawer's own transactions table.
          label: t("edit"),
          class: "",
          onClick: () =>
            openTransactionEditor({ ...h, Type: "handover", Source: "cash" }),
        },
        {
          label: t("undoHandover"),
          class: "danger",
          onClick: () => openUndoHandover(h),
        },
      ],
      (h) => cashLedgerRowClass("handover", h.Amount, h.Currency, h.Reason),
      undefined,
      { sort: cashTableSort.handovers }
    );
    handoverSection = collapsibleSection(
      t("handedOverCashSection"),
      outstandingHandovers.length,
      [el("p", t("handedOverCashDayHint"), { class: "muted" }), handoversTable],
      undefined,
      "handovers"
    );
  }
  // Expenses: the money that LEFT this branch's drawer as a spend on the picked
  // day. The server lists only the manual reductions ("Expense" entries) - the
  // refunds of annulled or deleted insurances reduce the drawer as well, but
  // they are policy movements, not money the branch spent, so they are not
  // expenses and stay out of both the list and the total. Hand-overs are a
  // separate ledger type and are left out too.
  const expensesTotal = el(
    "p",
    `${t("totalExpenses")}: ${renderCashBalances(data.totalExpences || {})}`
  );
  const expensesTable = sortableTable(
    data.expences,
    [
      {
        key: "Amount",
        label: t("amount"),
        format: (v) => money(v),
        cellClass: amountCellClass,
        sortType: "number",
      },
      { key: "Currency", label: t("currency"), sortType: "text" },
      { key: "Reason", label: t("reason"), sortType: "text" },
      { key: "Username", label: t("user"), sortType: "text" },
      {
        key: "CreatedAt",
        label: t("created"),
        format: (v) => formatDateTime(v),
        sortType: "date",
      },
    ],
    null,
    // Every expense is a reduction, so the red hue always applies; one above the
    // currency's notable amount (100 EUR / 5 500 TRY) is tinted a step stronger.
    (tx) => cashLedgerRowClass("reduce", tx.Amount, tx.Currency, tx.Reason),
    undefined,
    { sort: cashTableSort.expenses }
  );

  // Every top-up a broker made at this branch on the picked day, in the order
  // it was received. Top-ups recorded before broker money was separated from
  // current cash were given a branch by the server's one-time migration, so they
  // are listed here too; a top-up the migration could not match stays out.
  //
  // The list and the Cash from brokers card above are the SAME money: the server
  // sums the top-ups whose own date and time fall on the picked day, so a
  // historical correction entered later with an earlier date appears on that
  // earlier day (never today) and the two figures always agree.
  const brokerCashTable = sortableTable(
    data.brokerCashTransactions,
    [
      {
        key: "Type",
        label: t("type"),
        // A top-up (increase), a hand-over taken FROM the pool, money returned
        // to it, or an expense paid out of it (a salary). The server names the
        // type of each row.
        format: (_v, tx) => cashTypeLabel((tx && tx.Type) || "increase"),
        sortValue: (tx) => cashTypeLabel((tx && tx.Type) || "increase"),
        sortType: "text",
      },
      { key: "BrokerName", label: t("broker"), sortType: "text" },
      {
        key: "Amount",
        label: t("amount"),
        format: (v) => money(v),
        cellClass: amountCellClass,
        sortType: "number",
      },
      { key: "Currency", label: t("currency"), sortType: "text" },
      { key: "Username", label: t("user"), sortType: "text" },
      { key: "Reason", label: t("reason"), sortType: "text" },
      // A top-up is a broker payment, so it can be connected to one of the
      // broker's bills; an admin clicks the cell to pick the bill. A hand-over
      // taken from the pool is not a broker payment and shows a dash.
      {
        key: "BillId",
        label: t("bills.colBill"),
        render: (_v, tx) =>
          brokerPaymentBillCell(
            { id: tx && tx.BrokerId, Name: tx && tx.BrokerName },
            tx,
            () => currentCashView(branch, date)
          ),
        sortValue: (tx) => brokerPaymentBillLabel(tx),
        sortType: "text",
      },
      {
        key: "CreatedAt",
        label: t("created"),
        format: (v) => formatDateTime(v),
        sortType: "date",
      },
    ],
    null,
    // A top-up is money in (green); a hand-over taken from the pool carries the
    // amber hand-over hue, like the drawer's hand-overs; an expense paid out of
    // the pool (a salary) is money out (red).
    (tx) =>
      cashLedgerRowClass(
        String((tx && tx.Type) || "increase") === "handover"
          ? "handover"
          : String((tx && tx.Type) || "") === "reduce"
          ? "reduce"
          : "increase",
        tx.Amount,
        tx.Currency,
        tx.Reason
      ),
    undefined,
    { sort: cashTableSort.brokerCash }
  );

  // Walk-in policies paid by card on the picked day. This is the list behind
  // the branch's Card balance: the server returns exactly the policies whose
  // stored price made up that balance (no broker-funded policies, no other
  // day). A soft-deleted policy is left out, like everywhere else.
  const cardInsurancesTable = sortableTable(
    data.cardInsurances,
    [
      { key: "BlancNumber", label: t("blankNo"), sortType: "text" },
      { key: "PolicyNumber", label: t("policyNumber"), sortType: "text" },
      { key: "CarNumber", label: t("carNumber"), sortType: "text" },
      {
        key: "Price",
        label: t("price"),
        // The stored price, not the displayed +2 card fee: these rows explain
        // the card balance, which is built from the stored price.
        format: (_v, item) => money(item.Price),
        sortType: "number",
      },
      { key: "CurrencyType", label: t("currency"), sortType: "text" },
      { key: "Author", label: t("author"), sortType: "text" },
      {
        key: "CreationDate",
        label: t("created"),
        format: (v) => formatDateTime(v),
        sortType: "date",
      },
      {
        key: "Annulled",
        label: t("status"),
        format: (_v, item) => insuranceStatusLabel(item),
        sortValue: (item) => insuranceStatusLabel(item),
        sortType: "text",
      },
    ],
    // Hover "Edit insurance": these rows are the policies behind the branch's
    // Card balance, so they are corrected here as well.
    policyRowActions,
    (item) => annulledRowClass(item),
    undefined,
    { sort: cashTableSort.cardInsurances, tableId: "cardInsurances" }
  );

  // Walk-in policies paid in CASH on the picked day. This is the list behind the
  // Available cash card: a walk-in sale writes no cash_transactions row, so its
  // money is read live from the policy and shown here.
  const cashInsurancesTable = sortableTable(
    data.cashInsurances,
    [
      { key: "BlancNumber", label: t("blankNo"), sortType: "text" },
      { key: "PolicyNumber", label: t("policyNumber"), sortType: "text" },
      { key: "CarNumber", label: t("carNumber"), sortType: "text" },
      {
        key: "Price",
        label: t("price"),
        format: (_v, item) => money(policyLedgerAmount(item)),
        sortType: "number",
      },
      { key: "CurrencyType", label: t("currency"), sortType: "text" },
      { key: "Author", label: t("author"), sortType: "text" },
      {
        key: "CreationDate",
        label: t("created"),
        format: (v) => formatDateTime(v),
        sortType: "date",
      },
      {
        key: "Annulled",
        label: t("status"),
        format: (_v, item) => insuranceStatusLabel(item),
        sortValue: (item) => insuranceStatusLabel(item),
        sortType: "text",
      },
    ],
    // Hover "Edit insurance": these rows are the walk-in cash policies behind
    // the Available cash card.
    policyRowActions,
    (item) => annulledRowClass(item),
    undefined,
    { sort: cashTableSort.cashInsurances, tableId: "cashInsurances" }
  );

  // A "Reset to 0" clears the cash drawer (one `cash_resets` row per currency)
  // AND the branch's card balance (one `card_resets` row) AND its cash from
  // brokers (one `broker_cash_resets` row per currency with something kept).
  // Merge all three so the Resets table shows every amount kept, tagged with
  // what it was.
  const cardResets = (data.cardResets || []).map((r) => ({
    ...r,
    Currency: t("cardPayments"),
  }));
  const brokerCashResets = (data.brokerCashResets || []).map((r) => ({
    ...r,
    Currency: t("cashFromBrokers"),
  }));
  const resetTable = sortableTable(
    [...(data.resets || []), ...cardResets, ...brokerCashResets].sort((a, b) =>
      String(b.CreatedAt || "").localeCompare(String(a.CreatedAt || ""))
    ),
    [
      { key: "Username", label: t("user"), sortType: "text" },
      { key: "Currency", label: t("currency"), sortType: "text" },
      {
        key: "KeptAmount",
        label: t("kept"),
        format: (v) => money(v),
        sortType: "number",
      },
      {
        key: "CreatedAt",
        label: t("created"),
        format: (v) => formatDateTime(v),
        sortType: "date",
      },
    ],
    undefined,
    undefined,
    undefined,
    { sort: cashTableSort.resets }
  );

  // Day picker for the history below; changing it reloads the transactions
  // and resets of that day. Clearing it falls back to the shown day.
  const dateInput = input("date", date);
  dateInput.addEventListener("change", () => {
    const picked = dateInput.value;
    if (!picked) {
      dateInput.value = date;
      return;
    }
    currentCashView(branch, picked).catch((err) =>
      toast(err.message, "error")
    );
  });

  // One-day steps on both sides of the picker, so walking the history does not
  // need the calendar popup. A step reloads exactly like a picked day, which
  // also remembers it for the next visit. The date is read from the field, so a
  // step follows a date that was typed but not committed yet.
  const stepToDay = (picked) =>
    currentCashView(branch, picked).catch((err) => toast(err.message, "error"));
  const previousDayBtn = el("button", "‹", {
    type: "button",
    class: "secondary date-step",
    title: fmt(t("previousDay"), {
      date: formatDateOnly(previousLocalDate(dateInput.value || date)),
    }),
  });
  previousDayBtn.setAttribute("aria-label", previousDayBtn.title);
  previousDayBtn.addEventListener("click", () =>
    stepToDay(previousLocalDate(dateInput.value || date))
  );
  const nextDayBtn = el("button", "›", {
    type: "button",
    class: "secondary date-step",
    title: fmt(t("nextDay"), {
      date: formatDateOnly(nextLocalDate(dateInput.value || date)),
    }),
  });
  nextDayBtn.setAttribute("aria-label", nextDayBtn.title);
  nextDayBtn.addEventListener("click", () =>
    stepToDay(nextLocalDate(dateInput.value || date))
  );

  const dateNav = el("div", null, { class: "date-nav" });
  dateNav.appendChild(previousDayBtn);
  dateNav.appendChild(dateInput);
  dateNav.appendChild(nextDayBtn);
  // field() points its label at the control; the wrapper itself is not
  // focusable, so the label follows the input inside it (like passwordField).
  dateNav.focusTarget = dateInput.focusTarget || dateInput;

  // The branch buttons and the day picker share one line under the heading: the
  // branches stay on the left and the picked day (with its one-day steps) sits
  // on the right. The picker is still rendered before every ledger list below,
  // so it governs all of them (the handed-over cash included).
  const dateRow = el("div", null, {
    class: "row filter-row cash-header-row",
  });
  if (branchSelector.children.length > 0) dateRow.appendChild(branchSelector);
  dateRow.appendChild(field(t("date"), dateNav));

  const topNodes = [heading];

  // Proactive check for last night: if yesterday had cash/card/broker activity
  // but no End shift was recorded, the day is still open. This is exactly the
  // "an employee forgot to finish his shift" case, so the admin gets a warning
  // with a pre-filled fix.
  if (isAdmin && date === previousLocalDate(localDateString())) {
    const resetsOnDay =
      (data.resets || []).length +
      (data.cardResets || []).length +
      (data.brokerCashResets || []).length;
    const hadActivity =
      (data.transactions || []).length > 0 ||
      (data.expences || []).length > 0 ||
      (data.brokerCashTransactions || []).length > 0 ||
      // A policy's own ledger rows are not transactions, so a day with nothing
      // but insurance sales would look empty: its money counts as activity too.
      hasNonZeroCash(daily.totalDailyBalance) ||
      hasNonZeroCash(daily.availableCash);
    if (hadActivity && resetsOnDay === 0) {
      const warning = el("div", null, { class: "banner shift-missed" });
      warning.appendChild(
        el("p", fmt(t("shiftMissedWarning"), { date: formatDateOnly(date) }), {
          class: "shift-missed-text",
        })
      );
      const closeBtn = el("button", t("fixShift"), { class: "small" });
      closeBtn.addEventListener("click", () =>
        openForgottenShiftFix(branch, date)
      );
      warning.appendChild(closeBtn);
      topNodes.push(warning);
    }
  }

  // One section per ledger table, kept in variables so the balance cards above
  // can open and scroll to them. The Transactions list is the day's FULL
  // ledger: every walk-in sale (cash and card), every broker-funded policy,
  // the broker's manual payments (increases and hand-overs) and the drawer's
  // own movements (manual increases, expenses and hand-overs). A policy's
  // correction rows are still not repeated there - the policy is shown once.
  const transactionsSection = collapsibleSection(
    t("transactions"),
    combinedTransactions.length,
    [txTable],
    // The heading lists the day's prices per type, with the annulments kept
    // apart (and their own prices) instead of inside the increases and expenses.
    cashLedgerTypeTiers(data.transactions).map((group) =>
      formatTierGroup(group, cashLedgerCountLabel)
    ),
    "transactions"
  );
  const cashInsurancesSection = collapsibleSection(
    t("cashInsurances"),
    (data.cashInsurances || []).length,
    [el("p", t("cashInsurancesHint"), { class: "muted" }), cashInsurancesTable],
    // The heading lists the day's cash prices per status, like the card list.
    // An annulled policy is shown at the fee it actually contributed.
    cardPaymentStatusTiers(
      (data.cashInsurances || []).map((p) => ({
        ...p,
        Price: policyLedgerAmount(p),
      }))
    ).map((group) => formatTierGroup(group, cardPaymentStatusCountLabel)),
    "cashInsurances"
  );
  const expensesSection = collapsibleSection(
    t("expenses"),
    (data.expences || []).length,
    [
      expensesTotal,
      el("p", t("expensesHint"), { class: "muted" }),
      expensesTable,
    ],
    undefined,
    "expenses"
  );
  const brokerCashSection = collapsibleSection(
    t("transactionsCashFromBrokers"),
    (data.brokerCashTransactions || []).length,
    [
      el("p", t("brokerCashTransactionsHint"), { class: "muted" }),
      brokerCashTable,
    ],
    undefined,
    "brokerCash"
  );
  const cardInsurancesSection = collapsibleSection(
    t("cardInsurances"),
    (data.cardInsurances || []).length,
    [cardInsurancesTable],
    // The heading lists the day's card prices per status, so the annulled ones
    // (who paid the fee, and at which price) are visible without opening it.
    cardPaymentStatusTiers(data.cardInsurances).map((group) =>
      formatTierGroup(group, cardPaymentStatusCountLabel)
    ),
    "cardInsurances"
  );
  const resetsSection = collapsibleSection(
    t("resets"),
    (data.resets || []).length +
      cardResets.length +
      brokerCashResets.length,
    [resetTable],
    undefined,
    "resets"
  );

  // A card is a shortcut to its table, but only when it has something to show:
  // a zero balance leaves the card inert.
  activateCashCard(
    balanceCard,
    // Available cash opens the walk-in CASH policies of the day - the sales
    // that put money in the drawer. A policy writes no cash_transactions row,
    // so this list is read from the policies themselves.
    cashInsurancesSection,
    hasNonZeroCash(daily.availableCash) ||
      (data.cashInsurances || []).length > 0
  );
  activateCashCard(
    brokerCashCard,
    brokerCashSection,
    hasNonZeroCash(data.brokerCash)
  );
  activateCashCard(
    cardCard,
    // The Card balance card is the sum of the walk-in card policies of the
    // picked day, so the card opens exactly that list - and it stays clickable
    // whenever the list has rows, even if their prices add up to zero.
    cardInsurancesSection,
    hasNonZeroCash(dayWalkInCard) || (data.cardInsurances || []).length > 0
  );
  activateCashCard(
    expensesCard,
    expensesSection,
    hasNonZeroCash(data.totalExpences)
  );
  // The Hand-overs card opens the Handed over cash list, which only exists for
  // admins (it is where a hand-over is undone). For everybody else the card
  // stays a plain figure.
  activateCashCard(
    handoversCard,
    handoverSection,
    hasNonZeroCash(dayHandovers)
  );

  // Everything is built. Re-open the folds that were open before the rebuild
  // and let the reloaded figures flash once: only the figures change - the page
  // never folds itself shut under the user.
  applyCashFoldState(
    [
      cardsRow,
      transactionsSection,
      cashInsurancesSection,
      cardInsurancesSection,
      brokerCashSection,
      expensesSection,
      handoverSection,
      resetsSection,
    ],
    openFolds,
    refreshing
  );

  Content.replaceChildren(
    ...topNodes,
    // The branch buttons and the day picker share the row under the heading;
    // every ledger list below still follows the picked day.
    dateRow,
    cardsRow,
    el("p", t("currentCashHint"), { class: "muted" }),
    actions,
    // The combined Transactions table is the FIRST table on the page: it is
    // the day's full money ledger (walk-ins, broker payments and the drawer).
    transactionsSection,
    cashInsurancesSection,
    cardInsurancesSection,
    brokerCashSection,
    expensesSection,
    ...(handoverSection ? [handoverSection] : []),
    resetsSection
  );
}

// Sort state for the brokers table: key is null (server order), "CashBalance",
// "InactivePolicies" or "Code" (the broker ID shown in the ID column); dir is
// "desc" (highest first) or "asc" (lowest first).
let brokerSort = { key: null, dir: "desc" };

// Text typed into the brokers table's "Name" column header, which doubles as a
// name filter (see brokerNameFilterHeader). Kept outside the DOM so sorting the
// table or refreshing it (an edited balance, a new broker) keeps the filter.
let brokerNameFilter = "";

// Broker IDs (the Code shown in the ID column) are decimal-looking codes such
// as "1.9" or "1,12" (the comma is the local decimal separator). They have to
// sort by their numeric value, so 1.12 comes before 1.9 - a plain text
// comparison would put "1,12" after "1,9". Values that are not such a number
// (e.g. "1.2.3" or "A1") fall back to the text comparison below.
function brokerIdSortValue(value) {
  const text = String(value).trim();
  if (!/^\d+(?:[.,]\d+)?$/.test(text)) return null;
  const n = Number(text.replace(",", "."));
  return Number.isFinite(n) ? n : null;
}

// Comparable value of one broker cell. Numbers stay numbers; broker IDs are
// compared by their decimal value ("1.12" before "1.9", whether the separator
// is a dot or a comma); any other text sorts alphabetically. Empty values
// become null so they sink to the bottom of the list.
function brokerSortValue(value, key) {
  if (value === undefined || value === null || String(value).trim() === "") {
    return null;
  }
  if (key === "Code") {
    const id = brokerIdSortValue(value);
    if (id !== null) return id;
  }
  const n = Number(value);
  return Number.isFinite(n) ? n : String(value);
}

// Sorted copy of the broker rows. Numbers sort numerically, broker IDs sort by
// their decimal value ("1.12" before "1.9"), and brokers without a value sink
// to the bottom in both directions. Array.prototype.sort is stable, so equal
// values keep the server order.
function sortBrokerRows(rows, key, dir) {
  const list = Array.isArray(rows) ? [...rows] : [];
  if (!key) return list;
  const sign = dir === "desc" ? -1 : 1;
  return list.sort((a, b) => {
    const av = brokerSortValue(a ? a[key] : null, key);
    const bv = brokerSortValue(b ? b[key] : null, key);
    // Empty values (e.g. a broker without an ID) stay at the bottom.
    if (av === null || bv === null) {
      return av === bv ? 0 : av === null ? 1 : -1;
    }
    if (typeof av === "number" && typeof bv === "number") {
      return sign * (av - bv);
    }
    // Remaining text sorts alphabetically, with numbers in numeric order
    // ("2" before "10") and case ignored.
    return sign * String(av).localeCompare(String(bv), undefined, {
      numeric: true,
      sensitivity: "base",
    });
  });
}

// Our own branches are brokers in this list as well: a walk-in policy sold at
// Lesovo or Kap Andreevo is stored under the branch's broker row, so those two
// can never have an email address of their own (their broker_emails stay
// empty). They must not be tagged "No email": that tag warns about a real
// broker whose requests cannot arrive until an address is added. The name
// match is the same as the border-crossing check on the walk-in form (both
// scripts, uppercase ignored).
function brokerIsOwnBranch(b) {
  const name = String(b && b.Name != null ? b.Name : "").toLowerCase();
  return (
    name.includes("lesovo") ||
    name.includes("лесово") ||
    name.includes("andreevo") ||
    name.includes("андреево")
  );
}

// The whole row is flagged when the broker has no email.
function brokerHasNoEmail(b) {
  // A branch broker cannot have an email, so it is never missing one.
  if (brokerIsOwnBranch(b)) return false;
  const emails = Array.isArray(b.emails)
    ? b.emails.filter((e) => String(e || "").trim() !== "")
    : [];
  return emails.length === 0;
}

// The "cut off" action shown in the brokers table's Actions column. It is an
// admin action: the whole action list is built only for admins, so a broker can
// be cut off (or re-enabled) at any time.
function brokerCutOffAction(b) {
  const cutOff = Boolean(b.cutOff);
  return {
    label: cutOff ? t("brokerCutOffRestore") : t("brokerCutOff"),
    class: cutOff ? "danger" : "secondary",
    title: t("brokerCutOffHint"),
    onClick: (broker) => toggleBrokerCutOff(broker),
  };
}

// The last payment a broker made (the newest manual top-up), as a calm
// two-line cell: the amount (with its currency) over the date. A broker without
// a top-up shows a quiet dash. A top-up is a balance movement, so the whole
// column belongs to the users who may see a broker's money (see
// canSeeBrokerBalance) - an employee never gets it.
function brokerLastPaymentCell(b) {
  const wrap = el("span", null, { class: "broker-last-payment" });
  if (!b || !b.LastPaymentAt) {
    wrap.classList.add("is-empty");
    wrap.textContent = "—";
    return wrap;
  }
  const currency = b.LastPaymentCurrency ? ` ${b.LastPaymentCurrency}` : "";
  wrap.appendChild(
    el("span", `${money(b.LastPaymentAmount)}${currency}`, {
      class: "broker-last-payment-amount",
    })
  );
  wrap.appendChild(
    el("span", formatDateTime(b.LastPaymentAt), {
      class: "broker-last-payment-date",
    })
  );
  return wrap;
}

// The broker's ID as a compact monospace chip - the same idea as the broker
// code on an email card, so the number reads as an identifier and not as part
// of the name. A broker without an ID keeps a quiet dash.
function brokerCodeChip(b) {
  const code = String(b && b.Code != null ? b.Code : "").trim();
  return el("span", code || "—", {
    class: code ? "broker-code" : "broker-code is-empty",
  });
}

// The unused-blanc counter as a pill: quiet while the broker still has blancs,
// amber-red once fewer than 30 are left (the same threshold the old red cell
// used), so the brokers that need new blancs stand out without a heavy cell.
function brokerInactiveChip(b) {
  const value = Number(b && b.InactivePolicies);
  const low = Number.isFinite(value) && value < 30;
  const chip = el("span", Number.isFinite(value) ? String(value) : "—", {
    class: low ? "broker-inactive is-low" : "broker-inactive",
  });
  if (low) chip.title = t("brokerInactiveLowHint");
  return chip;
}

// Whether the signed-in user may see how much money a broker holds. Employees
// (role 2) work the tab - they record top-ups and hand-overs, hand out blancs
// and read the payment history - but the balance itself is the owner's
// business, so for them the balance column, the last-payment column (a balance
// movement), the totals strip and the balance history are left out. The server
// does the same (it answers CashBalance and LastPayment* = null for a worker),
// so the figures are not even on the wire. Admins see every balance and a
// broker client (role 3) sees its own.
function canSeeBrokerBalance() {
  return userRole !== "2";
}

// The broker's name plus the two states worth seeing at a glance: a cut-off
// broker and one without an email address. Clicking the name keeps its old
// meaning - an admin opens the pricing editor, a worker the balance history
// (the row itself opens the history as well). An employee may not open the
// history (see canSeeBrokerBalance), so for them the name is plain text.
function brokerNameCell(b, isAdmin, showBalance = true) {
  const wrap = el("span", null, { class: "broker-name-cell" });
  if (!showBalance) {
    wrap.appendChild(
      el("span", String(b.Name ?? ""), { class: "broker-name-text" })
    );
  } else {
    const name = el("button", String(b.Name ?? ""), {
      class: "broker-name-link",
      type: "button",
    });
    name.addEventListener("click", () => {
      if (isAdmin) brokerPricingEditor(b);
      else brokerHistoryView(b);
    });
    wrap.appendChild(name);
  }
  if (b.cutOff) {
    wrap.appendChild(
      el("span", t("brokerStatusCutOff"), {
        class: "broker-tag is-cutoff",
        title: t("brokerCutOffHint"),
      })
    );
  }
  if (brokerHasNoEmail(b)) {
    wrap.appendChild(
      el("span", t("brokerStatusNoEmail"), {
        class: "broker-tag is-noemail",
        title: t("brokerNoEmailHint"),
      })
    );
  }
  return wrap;
}

// Compact summary above the brokers table: how many brokers there are and how
// their balances split - everything held together, the positive (prepaid)
// balances and the negative ones. It is computed from the same rows the table
// shows, so the figures can never disagree with it. Money is summed in cents,
// so rounding never drifts away from the individual balances. A user who may
// not see the balances (an employee, see canSeeBrokerBalance) gets the count
// only: the money cards are left out instead of showing a dash.
function brokerStatsStrip(brokers, showBalance = true) {
  const list = (Array.isArray(brokers) ? brokers : []).filter(Boolean);
  let totalCents = 0;
  let prepaidCents = 0;
  let negativeCents = 0;
  // A balance the signed-in user may not see (broker pricing hidden) is null.
  // Such a figure is left out of the totals and they become a dash, so the
  // summary never suggests it covers money it cannot see.
  let hiddenBalance = false;
  for (const b of list) {
    if (b.CashBalance === null || b.CashBalance === undefined) {
      hiddenBalance = true;
      continue;
    }
    const balance = Number(b.CashBalance);
    if (!Number.isFinite(balance)) continue;
    const cents = Math.round(balance * 100);
    totalCents += cents;
    if (cents > 0) prepaidCents += cents;
    else if (cents < 0) negativeCents += cents;
  }

  const stat = (label, value, alert) => {
    const card = el("div", null, {
      class: alert ? "brokers-kpi is-warn" : "brokers-kpi",
    });
    card.appendChild(el("span", label, { class: "brokers-kpi-label" }));
    card.appendChild(el("span", value, { class: "brokers-kpi-value" }));
    return card;
  };

  const moneyStat = (cents) => (hiddenBalance ? "—" : money(cents / 100));

  const strip = el("div", null, { class: "brokers-kpis" });
  strip.appendChild(stat(t("brokersStatCount"), String(list.length), false));
  if (!showBalance) return strip;
  strip.appendChild(
    stat(t("brokersStatBalance"), moneyStat(totalCents), false)
  );
  strip.appendChild(
    stat(t("brokersStatPrepaid"), moneyStat(prepaidCents), false)
  );
  strip.appendChild(
    stat(
      t("brokersStatNegativeTotal"),
      moneyStat(negativeCents),
      negativeCents < 0
    )
  );
  return strip;
}

// The primary action of the tab, shared by the header and the empty state.
function brokerAddButton() {
  const btn = el("button", null, { class: "brokers-add", type: "button" });
  btn.appendChild(
    el("span", "+", { class: "brokers-add-icon", "aria-hidden": "true" })
  );
  btn.appendChild(el("span", t("newBroker")));
  btn.addEventListener("click", () => brokerCreateForm());
  return btn;
}

// The list is genuinely empty (not just filtered): a calm placeholder that
// explains what brokers are for and, for an admin, offers the first one.
function brokersEmptyState(isAdmin) {
  const box = el("div", null, { class: "brokers-empty" });
  box.appendChild(
    el("p", t("brokersEmptyTitle"), { class: "brokers-empty-title" })
  );
  box.appendChild(el("p", t("brokersEmptyHint"), { class: "muted small" }));
  if (isAdmin) box.appendChild(brokerAddButton());
  return box;
}

async function toggleBrokerCutOff(b) {
  const target = !Boolean(b.cutOff);
  try {
    await api(`/brokers/${b.id}/cutoff`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cutOff: target }),
    });
    toast(
      target ? t("brokerCutOffSet") : t("brokerCutOffRestored"),
      "success"
    );
  } catch (err) {
    toast(err.message, "error");
    return;
  }
  brokersView();
}

// A table column's header as a text input that is shown at all times: what is
// typed there narrows the rows below it. Used by the brokers table's "Name"
// column and the users table's "Username" column. The input is only rebuilt
// when the table itself is rebuilt (a sort or a refresh), so the query lives in
// module state and the matching rows are hidden in place - the caret never
// jumps while typing.
//   - `placeholder` is the text inside the empty input (the column's label),
//   - `hint` explains the field on hover,
//   - `clearLabel` names the ✕ button,
//   - `value` is the current query,
//   - `onChange(value)` runs on every keystroke and on the ✕.
function tableHeaderFilter(options) {
  const opts = options || {};
  const holder = el("span", null, { class: "table-header-filter" });
  const field = el("span", null, { class: "table-header-filter-field" });
  const attrs = {
    type: "text",
    class: "table-header-filter-input",
    placeholder: opts.placeholder || "",
    "aria-label": opts.placeholder || "",
    title: opts.hint || opts.placeholder || "",
    autocomplete: "off",
    spellcheck: "false",
  };
  if (opts.id) attrs.id = opts.id;
  const searchInput = el("input", null, attrs);
  searchInput.value = opts.value || "";

  const clearBtn = el("button", "✕", {
    class: "table-header-filter-clear",
    type: "button",
    title: opts.clearLabel || "",
    "aria-label": opts.clearLabel || "",
  });
  clearBtn.style.display = searchInput.value ? "" : "none";

  function apply(value) {
    searchInput.value = value;
    clearBtn.style.display = value ? "" : "none";
    if (typeof opts.onChange === "function") opts.onChange(value);
  }

  // A header is also a sort button: clicks inside the field must not sort the
  // column, which would rebuild the table and take the focus away.
  const keepClick = (event) => {
    if (event && typeof event.stopPropagation === "function") {
      event.stopPropagation();
    }
  };
  searchInput.addEventListener("click", keepClick);
  searchInput.addEventListener("input", () => apply(searchInput.value));
  searchInput.addEventListener("keydown", (event) => {
    if (!event || event.key !== "Escape") return;
    event.preventDefault();
    apply("");
  });
  clearBtn.addEventListener("click", (event) => {
    keepClick(event);
    apply("");
    searchInput.focus();
  });

  field.appendChild(searchInput);
  field.appendChild(clearBtn);
  holder.appendChild(field);
  return holder;
}

// The brokers table's "Name" header: an always-visible input that filters the
// rows by name (see brokerNameMatches - case- and Cyrillic/Latin-insensitive,
// so "lesovo" finds "ГКПП Лесово"). The query is kept in `brokerNameFilter`, so
// a sort or a refresh rebuilds the same filter instead of clearing it.
function brokerNameFilterHeader(onChange) {
  return tableHeaderFilter({
    id: "BrokerNameFilterInput",
    placeholder: t("name"),
    hint: t("brokerNameFilterHint"),
    clearLabel: t("brokerNameFilterClear"),
    value: brokerNameFilter,
    onChange: (value) => {
      brokerNameFilter = value;
      if (typeof onChange === "function") onChange();
    },
  });
}

// The users table's "Username" header, with the same always-visible input.
function userNameFilterHeader(onChange) {
  return tableHeaderFilter({
    id: "UserNameFilterInput",
    placeholder: t("username"),
    hint: t("userNameFilterHint"),
    clearLabel: t("userNameFilterClear"),
    value: userUsernameFilter,
    onChange: (value) => {
      userUsernameFilter = value;
      if (typeof onChange === "function") onChange();
    },
  });
}

// The day the brokers tab reads the balances OF (see brokersView): "" is today's
// stored figure, a day means "the balance at the END of that day", which the
// server walks out of the broker's ledger (?asOf=). Kept outside the DOM, so
// sorting the table, a live push from another client or an edited broker keeps
// the picked day.
let brokerAsOfDate = "";

// The figure a row shows in the Balance column: today's stored balance, or - while
// a day is picked - the balance at the end of that day (CashBalanceAt, worked out
// by the server). A row the server could not answer for (a sub-broker read by its
// own account, whose balance is a display price) stays a dash: falling back to
// today's number would show the wrong day without saying so.
function brokerBalanceShown(b, asOf) {
  const row = b || {};
  return asOf ? row.CashBalanceAt : row.CashBalance;
}

// The request behind the list: an admin also asks for the soft-deleted brokers
// (the Restore panel), and a picked day travels as ?asOf= so the same read
// answers that day's balances instead of today's.
function brokerListUrl(isAdmin, asOf) {
  const params = new URLSearchParams();
  if (isAdmin) params.set("includeDeleted", "1");
  if (asOf) params.set("asOf", asOf);
  const query = params.toString();
  return query ? `/brokers?${query}` : "/brokers";
}

// The day picker above the brokers list. Picking a day turns every balance on
// the tab (the column and the figures above it) into the balance at the END of
// that day; the field's own ✕ - or emptying it - goes back to today's stored
// figures. The same day is re-read from the server on every change, so the
// numbers on screen always belong to the day the field shows.
function brokerAsOfRow(asOf) {
  const row = el("div", null, { class: "row filter-row brokers-asof-row" });
  const dateInput = input("date", asOf);
  // There is no balance at the end of a day that has not happened yet.
  dateInput.max = localDateString();
  dateInput.title = t("balanceAsOfHint");
  dateInput.addEventListener("change", () => {
    // A half-typed or impossible day (31/02) was refused by the field: the last
    // good value is still in it, so acting on it would re-read the wrong day.
    if (dateInput.rejected) return;
    const picked = dateInput.value || "";
    if (picked === brokerAsOfDate) return;
    brokerAsOfDate = picked;
    // The balance sort follows the column: it must not keep pointing at the
    // figure that just left the table.
    if (brokerSort.key === "CashBalance" || brokerSort.key === "CashBalanceAt") {
      brokerSort = {
        key: picked ? "CashBalanceAt" : "CashBalance",
        dir: brokerSort.dir,
      };
    }
    brokersView().catch((err) => toast(err.message, "error"));
  });
  row.appendChild(field(t("balanceAsOfDate"), dateInput));
  row.appendChild(
    el(
      "p",
      asOf
        ? fmt(t("balanceAsOfShowing"), { date: formatDateOnly(asOf) })
        : t("balanceAsOfHint"),
      { class: "muted small brokers-asof-hint" }
    )
  );
  return row;
}

async function brokersView() {
  const isAdmin = userRole === "1";
  // Employees never see a broker's balance (see canSeeBrokerBalance): the
  // column, the money totals, the balance history and the clickable rows are
  // all left out for them.
  const showBalance = canSeeBrokerBalance();
  // The day the balances are read for ("" = today). Admins also ask for the
  // soft-deleted brokers (data.deleted) so the panel can offer Restore; the live
  // list itself never contains them.
  const requestedAsOf = brokerAsOfDate;
  const data = await api(brokerListUrl(isAdmin, requestedAsOf));
  // The server echoes the day it applied. A server without the parameter ignores
  // it and answers today's figures with no echo - the tab then goes back to
  // today instead of labelling today's money with a past date.
  const appliedAsOf = data && data.asOf ? String(data.asOf) : "";
  const asOf =
    requestedAsOf && appliedAsOf === requestedAsOf ? requestedAsOf : "";
  if (requestedAsOf && !asOf) {
    brokerAsOfDate = "";
    toast(t("brokerBalanceAsOfUnsupported"), "error");
  }
  const deletedBrokers = (data && data.deleted) || [];
  const brokerRows = (data && data.brokers) || [];

  // Another client can move a balance at any time (a policy sold/annulled, a
  // top-up, a bill paid). The server pushes that over the WebSocket; re-read
  // this list so the figure on screen is always the stored one.
  refreshActiveBrokersView = () => brokersView();

  // The tab opens on a calm header: what this list is for and the actions that
  // belong to it (both admin-only). The old Export JSON / Export CSV buttons
  // were removed - the list is read on screen - but nothing else changed about
  // how the data is produced.
  const hero = el("header", null, { class: "brokers-hero" });
  const heroText = el("div", null, { class: "brokers-hero-text" });
  // The title explains the row and cell colours on hover: the highlights are
  // easy to see but their meaning is not obvious from the table alone.
  heroText.appendChild(
    el("h2", t("brokers"), {
      class: "brokers-title",
      title: t("brokersHint"),
    })
  );
  heroText.appendChild(
    el(
      "p",
      showBalance ? t("brokersSubtitle") : t("brokersSubtitleNoBalance"),
      { class: "brokers-subtitle" }
    )
  );
  hero.appendChild(heroText);

  const heroActions = el("div", null, { class: "brokers-hero-actions" });
  if (isAdmin) {
    heroActions.appendChild(brokerAddButton());
    // Admin-only toggle: accept broker requests that would push the broker
    // balance below zero. When off, such requests are rejected by the server.
    const toggle = checkboxToggle(
      t("brokerAllowNegative"),
      data.allowNegativeBalance !== false
    );
    toggle.classList.add("broker-toggle");
    const toggleInput = toggle.input;
    toggle.title = t("brokerAllowNegativeHint");
    toggleInput.addEventListener("change", async () => {
      toggleInput.disabled = true;
      try {
        await api("/brokers/settings", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ allowNegativeBalance: toggleInput.checked }),
        });
        toast(t("settingSaved"), "success");
      } catch (err) {
        toggleInput.checked = !toggleInput.checked;
        toast(err.message, "error");
      } finally {
        toggleInput.disabled = false;
      }
    });
    heroActions.appendChild(toggle);
    hero.appendChild(heroActions);
  }

  // At-a-glance figures: how many brokers, what they hold together and how many
  // need a look (a negative balance or no email address). They are summed from
  // the same rows the table shows, so with a day picked they are that day's
  // balances too (a row without one is a dash, exactly like its cell).
  const stats = brokerStatsStrip(
    asOf
      ? brokerRows.map((b) => ({ ...b, CashBalance: brokerBalanceShown(b, asOf) }))
      : brokerRows,
    showBalance
  );

  const tableHolder = el("div");
  // Marks this view for the live-refresh handler (broker balance push).
  tableHolder.dataset.brokersView = "list";
  // Shown under the table when the Name filter matches no broker. It lives
  // outside the table, so the header input survives an empty result.
  const filterStatus = el("p", null, {
    class: "muted table-filter-status",
  });
  filterStatus.style.display = "none";

  // The table (and any filter message) sit in one rounded card, so the list
  // reads as a single object instead of a bare table on the page background.
  // The status line is moved into `tableHolder` by renderTableArea.
  const tableCard = el("div", null, { class: "brokers-table-card" });
  tableCard.appendChild(tableHolder);

  // One entry per rendered broker row, in table order (renderTable appends one
  // row per item), so the name filter can hide and show rows in place instead of
  // rebuilding the table - which would recreate the header input.
  let filterRows = [];

  const applyBrokerNameFilter = () => {
    const query = brokerNameFilter.trim();
    const shown = applyHeaderFilterToRows(filterRows, query);
    const noMatches = Boolean(query) && filterRows.length > 0 && shown === 0;
    filterStatus.textContent = noMatches
      ? t("brokerNameNoMatches").replace("{q}", query)
      : "";
    filterStatus.style.display = noMatches ? "" : "none";
  };

  const buildTable = () => {
    // A genuinely empty list (a name filter alone can never get here) gets a
    // calm placeholder instead of the bare "no data" line.
    if (brokerRows.length === 0) {
      filterRows = [];
      return brokersEmptyState(isAdmin);
    }
    const sortedBrokers = brokerSort.key
      ? sortBrokerRows(brokerRows, brokerSort.key, brokerSort.dir)
      : brokerRows;
    const sortHeader = (key) => ({
      headerSuffix:
        brokerSort.key !== key ? "" : brokerSort.dir === "desc" ? "▼" : "▲",
      onHeaderClick: () => {
        brokerSort = {
          key,
          dir:
            brokerSort.key === key && brokerSort.dir === "desc"
              ? "asc"
              : "desc",
        };
        renderTableArea();
      },
    });
    const table = renderTable(
      sortedBrokers,
      [
        {
          key: "Name",
          label: t("name"),
          // The header itself is the broker-name filter: an input shown at all
          // times that narrows the table as it is typed.
          headerRender: () => brokerNameFilterHeader(applyBrokerNameFilter),
          // The name is the row's entry point (admin: pricing, worker: balance
          // history) and carries the cut-off / missing-email tags. Only a user
          // who may see the balance can open the history.
          render: (_v, b) => brokerNameCell(b, isAdmin, showBalance),
        },
        {
          key: "Code",
          label: t("brokerId"),
          render: (_v, b) => brokerCodeChip(b),
          ...sortHeader("Code"),
        },
        // The money columns exist only for the users allowed to see it: the
        // balance and the broker's newest manual top-up, which is a balance
        // movement. An employee's list therefore runs Name, ID, blancs,
        // inactive - the money is left out entirely rather than shown as a dash.
        ...(showBalance
          ? [
              {
                // With a day picked the column carries the balance at the END of
                // that day (CashBalanceAt: the server walks the ledger), not
                // today's stored figure; the header says which day it is.
                key: asOf ? "CashBalanceAt" : "CashBalance",
                label: asOf
                  ? fmt(t("balanceAtDate"), { date: formatDateOnly(asOf) })
                  : t("balance"),
                // A hidden balance (broker pricing not visible to this user) is
                // a dash, not a misleading 0.00.
                format: (v) => (v === null || v === undefined ? "—" : money(v)),
                // A negative balance colours only this cell (light pink) so the
                // number stands out without tinting the whole row; tabular
                // figures keep the column aligned.
                cellClass: (b) => {
                  const classes = ["broker-balance"];
                  if (Number(brokerBalanceShown(b, asOf)) < 0) {
                    classes.push("cell-broker-negative");
                  }
                  return classes.join(" ");
                },
                ...sortHeader(asOf ? "CashBalanceAt" : "CashBalance"),
              },
              {
                // The newest manual top-up of the broker's balance (amount +
                // date), so a broker who has not paid for a long time is
                // obvious at a glance. Money the broker paid, so it is a
                // balance movement and an employee never sees it.
                key: "LastPaymentAt",
                label: t("lastPayment"),
                render: (_v, b) => brokerLastPaymentCell(b),
                ...sortHeader("LastPaymentAt"),
              },
            ]
          : []),
        {
          key: "batches",
          label: t("blancBatches"),
          // Batches the server added by itself (a blanc forced in outside the
          // handed-out ranges) are pink, so they stand out from the rest.
          render: (_v, b) => blancBatchesLabel(b.batches),
        },
        {
          // Calculated by the server from ALL of the broker's batch ranges.
          key: "InactivePolicies",
          label: t("inactive"),
          // A pill that stays quiet until fewer than 30 blancs are left.
          render: (_v, b) => brokerInactiveChip(b),
          ...sortHeader("InactivePolicies"),
        },
      ],
      (b) => [
        {
          label: t("increase"),
          class: "broker-adjust",
          onClick: (broker) => brokerAdjust(broker, "increase"),
        },
        // A broker may pay the owner directly: that is a payment on their
        // balance as well, but the money never reaches a branch, so it is
        // recorded as a hand-over (no branch, no Cash from Brokers).
        {
          label: t("handOver"),
          class: "broker-adjust secondary",
          onClick: (broker) => brokerAdjust(broker, "handover"),
        },
        // There is no "Reduce" action: a balance may only grow through money the
        // broker actually paid (a top-up or a hand-over). It falls by itself as
        // policies are created, and it is recalculated from the starting balance
        // and the policies, so a hand-typed reduction is not possible any more.
        // The historical "reduce" rows are kept and still show in the history.
        ...(isAdmin
          ? [
              brokerCutOffAction(b),
              {
                label: t("edit"),
                class: "secondary",
                onClick: (broker) => brokerEditForm(broker),
              },
              {
                label: t("blancBatches"),
                class: "secondary",
                onClick: (broker) => brokerBatchesView(broker),
              },
              {
                label: t("brokerApiKeys"),
                class: "secondary",
                onClick: (broker) => brokerApiView(broker),
              },
              {
                label: t("delete"),
                class: "danger",
                hover: true,
                onClick: (broker) => deleteBroker(broker, () => brokersView()),
              },
            ]
          : []),
      ],
      (b) => {
        const classes = [];
        if (brokerHasNoEmail(b)) classes.push("row-broker-alert");
        return classes.join(" ");
      },
      // The row opens the balance history for the users allowed to see it; for
      // an employee the rows stay inert (the name is plain text as well). A
      // picked day travels along, so the history opens on the day the figure in
      // the row belongs to - and its day pager walks on from there.
      showBalance
        ? (b) => brokerHistoryView(b, 1, brokerAsOfDate)
        : null,
      { revealActions: true, tableId: "brokers" }
    );

    // Remember each rendered row with the broker name it shows, so the header
    // filter can hide and show rows without rebuilding the table.
    filterRows = [];
    if (table && table.tagName === "TABLE") {
      const rows = Array.from(table.querySelectorAll("tbody tr"));
      rows.forEach((row, index) => {
        const broker = sortedBrokers[index] || {};
        filterRows.push({ name: String(broker.Name || ""), row });
      });
    }
    return table;
  };

  const renderTableArea = () => {
    tableHolder.replaceChildren(buildTable(), filterStatus);
    applyBrokerNameFilter();
  };

  renderTableArea();

  // The day picker sits between the header and the figures: it applies to the
  // whole tab (the column below and the totals above), and only a user who may
  // see the balances gets it.
  const asOfRow = showBalance ? brokerAsOfRow(asOf) : null;

  const view = el("section", null, { class: "brokers-view" });
  view.appendChild(hero);
  if (asOfRow) view.appendChild(asOfRow);
  view.appendChild(stats);
  view.appendChild(tableCard);

  // Soft-deleted brokers (admin only): kept apart from the live list, greyed out,
  // each with a Restore button - the delete is reversible.
  if (isAdmin && deletedBrokers.length) {
    const deletedHolder = el("section", null, {
      class: "brokers-deleted brokers-table-card",
    });
    deletedHolder.appendChild(el("h3", t("deletedBrokers")));
    deletedHolder.appendChild(
      renderTable(
        deletedBrokers,
        [
          { key: "Name", label: t("name") },
          { key: "Code", label: t("brokerId") },
          { key: "CashBalance", label: t("balance"), format: (v) => money(v) },
          {
            key: "DeletedAt",
            label: t("deleted"),
            format: (v) => formatDateTime(v),
          },
          { key: "DeletedBy", label: t("deletedBy") },
        ],
        (b) => [
          {
            label: t("restore"),
            class: "secondary",
            onClick: (b) => restoreBroker(b, () => brokersView()),
          },
        ],
        () => "row-deleted",
        null,
        { revealActions: true, tableId: "deletedBrokers" }
      )
    );
    view.appendChild(deletedHolder);
  }

  Content.replaceChildren(view);
}

// Movement types the server writes FROM a policy (the sale, a price
// correction, the annulment refund and the deletion refund). Mirrors
// POLICY_MOVEMENT_TYPES in InsuranceServer/Requests/Brokers.js.
const POLICY_MOVEMENT_TYPES = new Set([
  "policy",
  "price_change",
  "annulment",
  "deletion",
]);

// Is this broker movement the history of an insurance? Those rows are the ones
// the hover "Edit insurance" action can correct: the server derives their
// amount from the policy, so editing the ledger row is either refused or
// leaves the money untouched. `PolicyBrokerId` is filled by the server from the
// live insurance the row belongs to; a policy-derived type keeps working when
// the join could not resolve it.
function movementHasInsurance(movement) {
  if (!movement) return false;
  const blanc = String(movement.BlancNumber ?? "").trim();
  if (!blanc) return false;
  if (
    movement.PolicyBrokerId !== null &&
    movement.PolicyBrokerId !== undefined
  ) {
    return true;
  }
  return POLICY_MOVEMENT_TYPES.has(
    String(movement.Type ?? "").trim().toLowerCase()
  );
}

// Movement types a person types in by hand: the money the broker actually paid
// (a balance top-up - "increase" - or a hand-over to the owner). No policy
// stands behind those rows, so the row IS the record and correcting it means
// editing the row itself - unlike a policy-derived row (corrected on the
// insurance, see movementHasInsurance above) or a retired reduce/adjust row
// (legacy history that never moves the balance). Mirrors the manual payments of
// InsuranceServer/Requests/Brokers.js.
const MANUAL_MOVEMENT_TYPES = new Set(["increase", "handover"]);

function movementIsManualPayment(movement) {
  if (!movement) return false;
  return MANUAL_MOVEMENT_TYPES.has(
    String(movement.Type ?? "").trim().toLowerCase()
  );
}

// Label for a broker balance movement type (policy, annulment, deletion,
// price_change, increase, reduce, adjust). Unknown types are shown as they are.
function movementTypeLabel(type) {
  return t(`movement.${type}`, type || "");
}

// The Type cell of a broker movement. A retired row (reduce/adjust) gets a tag
// next to its label, so it stands out and can be reviewed or soft-deleted; the
// tooltip explains that the balance rule ignores it.
function movementTypeCell(value, movement) {
  const wrap = el("span", null, { class: "movement-type" });
  wrap.appendChild(el("span", movementTypeLabel(value)));
  if (movement && movement.Retired) {
    wrap.appendChild(
      el("span", t("retiredTag"), {
        class: "movement-retired-tag",
        title: t("retiredTagHint"),
      })
    );
  }
  return wrap;
}

// Signed, currency-precise amount (e.g. "+25.00" / "-10.00").
function signedMoney(value) {
  const n = Number(value);
  const abs = money(Math.abs(Number.isFinite(n) ? n : 0));
  return `${n >= 0 ? "+" : "-"}${abs}`;
}

// Total of the Amount column of the broker movements shown on THIS page, so the
// figure always matches the rows under it: it stays meaningful without a date
// (the whole history is paged, 40 rows at a time) and changes with the page.
// Retired reduce/adjust rows are listed but never move the balance (see
// retiredMovementNote), so they stay out of the total.
function sumDisplayedBrokerAmounts(movements) {
  let cents = 0;
  for (const m of Array.isArray(movements) ? movements : []) {
    if (!m || m.Retired) continue;
    const amount = Number(m.Amount);
    if (!Number.isFinite(amount)) continue;
    cents += Math.round(amount * 100);
  }
  return cents / 100;
}

// Pagination controls (Prev / "Page x of y" / Next).
function pagerControls(totalPages, page, onPage) {
  const wrap = el("div", null, { class: "row pagination" });
  const info = el(
    "span",
    t("pageOf").replace("{page}", page).replace("{total}", totalPages),
    { class: "muted" }
  );
  const prev = el("button", t("previous"), {
    class: "secondary small",
    type: "button",
  });
  prev.disabled = page <= 1;
  prev.addEventListener("click", () => onPage(page - 1));
  const next = el("button", t("next"), {
    class: "secondary small",
    type: "button",
  });
  next.disabled = page >= totalPages;
  next.addEventListener("click", () => onPage(page + 1));
  wrap.appendChild(prev);
  wrap.appendChild(info);
  wrap.appendChild(next);
  return wrap;
}

// Day navigation for a single-day history. Once a date is picked the history is
// exactly one page, so the pager's Previous / Next must NOT sit disabled: they
// step one calendar day at a time (the picked day is shown between them). There
// is no history after today, so the walk stops there.
function dayPagerControls(date, onDate) {
  const wrap = el("div", null, { class: "row pagination" });
  const prev = el("button", t("previous"), {
    class: "secondary small",
    type: "button",
    title: fmt(t("previousDay"), {
      date: formatDateOnly(previousLocalDate(date)),
    }),
  });
  prev.addEventListener("click", () => onDate(previousLocalDate(date)));
  const next = el("button", t("next"), {
    class: "secondary small",
    type: "button",
    title: fmt(t("nextDay"), { date: formatDateOnly(nextLocalDate(date)) }),
  });
  next.disabled = date >= localDateString();
  next.addEventListener("click", () => {
    if (next.disabled) return;
    onDate(nextLocalDate(date));
  });
  wrap.appendChild(prev);
  wrap.appendChild(el("span", formatDateOnly(date), { class: "muted" }));
  wrap.appendChild(next);
  return wrap;
}

// True while #Content shows THIS broker's balance history. Re-reading it must
// keep the rows on screen until the fresh figures arrive: clearing the page for
// the loading line first blanked the window and threw the scroll position away,
// which read like a page refresh on every delete, edit and socket push.
function brokerHistoryOnScreen(broker) {
  const host = Content.querySelector('[data-brokers-view="history"]');
  return !!host && Number(host.dataset.brokerId) === Number(broker.id);
}

// Every re-read takes a ticket; only the newest one may paint. The server pushes
// the balance change for a deleted movement while the delete's own re-read is
// still in flight, so an older answer must not repaint over the newer page.
let brokerHistoryRequestId = 0;

// Movements per page of the broker balance history. It is also the step of the
// table's "No." column: the numbering runs on across pages (the first row of
// page 2 is 41), because the rows are one numbered history, not separate lists.
const BROKER_HISTORY_PAGE_SIZE = 40;

// ---------------------------------------------------------------------------
// Connecting a broker payment to a bill
//
// A payment the broker made (a top-up / "increase" or a hand-over / "handover")
// can be connected to one of the broker's bills: PUT
// /brokers/:id/payments/:paymentId/bill { billId } (admin only). The server
// stores the bill on the payment and moves it into that bill's period, so the
// Profits report counts the money with the bill it settles; billId: null takes
// it off the bill again (the payment returns to the period of its own day).
// These helpers are shared by every list that shows a broker payment.
// ---------------------------------------------------------------------------

// "#12 · 15–31.12.2026" - the bill a payment is connected to, or "—" when it
// has none (or the row is not a payment at all).
function brokerPaymentBillLabel(row) {
  const id = Number(row && (row.BillId ?? row.billId)) || 0;
  if (!id) return "—";
  const period = billPeriodLabel({
    periodStart: row.BillPeriodStart || row.billPeriodStart || "",
    periodEnd: row.BillPeriodEnd || row.billPeriodEnd || "",
  });
  return period ? `#${id} · ${period}` : `#${id}`;
}

// The bill a picker option names: "#12 · 15–31.12.2026 · 159.00 EUR · Open".
function brokerPaymentBillOptionLabel(bill) {
  const due =
    bill && bill.outstanding !== undefined && bill.outstanding !== null
      ? bill.outstanding
      : bill && bill.amount;
  const status = String((bill && bill.status) || "open")
    .trim()
    .toLowerCase();
  const statusKey =
    status === "paid"
      ? "bills.statusPaid"
      : status === "carried"
      ? "bills.statusCarried"
      : "bills.statusOpen";
  return `#${bill.id} · ${billPeriodLabel(bill)} · ${money(due)} ${
    (bill && bill.currency) || "EUR"
  } · ${t(statusKey)}`;
}

// The "Bill" cell of a broker payment row: the bill the payment is connected
// to ("#12 · 15–31.12.2026"), or "—" when none. An admin gets a button: a
// connected payment shows its bill, an unconnected one says "Connect to bill"
// (a bare dash would not read as a control). The click opens the bill picker
// (brokerPaymentBillForm), so the payment is connected or disconnected right
// from the list; everyone else just reads the label.
function brokerPaymentBillCell(broker, payment, onDone) {
  const label = brokerPaymentBillLabel(payment);
  const canPick =
    userRole === "1" &&
    payment &&
    Number(payment.PaymentId) > 0 &&
    broker &&
    Number(broker.id) > 0;
  if (!canPick) return el("span", label, { class: label === "—" ? "muted" : "" });
  const linked = label !== "—";
  const btn = el("button", linked ? label : t("bills.connectPayment"), {
    class: "link-button",
    type: "button",
    title: t("bills.connectPaymentHint"),
  });
  btn.addEventListener("click", () =>
    brokerPaymentBillForm(broker, payment, onDone)
  );
  return btn;
}

// Pick the bill a broker payment belongs to (or "No bill"), and save it. The
// broker's bills are read live (GET /brokers/:id/bills) so paid bills can be
// reconnected too, not only the open ones.
async function brokerPaymentBillForm(broker, payment, onDone) {
  const brokerId = Number(broker && broker.id);
  const paymentId = Number(payment && payment.PaymentId);
  if (!Number.isInteger(brokerId) || brokerId <= 0) return;
  if (!Number.isInteger(paymentId) || paymentId <= 0) return;
  let bills = [];
  try {
    const data = await api(`/brokers/${brokerId}/bills`);
    bills = (data && data.bills) || [];
  } catch (err) {
    toast(err.message, "error");
    return;
  }
  const options = [{ label: t("bills.connectPaymentNone"), value: "" }].concat(
    bills.map((bill) => ({
      label: brokerPaymentBillOptionLabel(bill),
      value: String(bill.id),
    }))
  );
  const current = Number(payment.BillId) || 0;
  const form = buildForm(
    [
      {
        key: "billId",
        label: t("bills.colBill"),
        type: "select",
        options,
        value: current && bills.some((b) => Number(b.id) === current)
          ? String(current)
          : "",
      },
    ],
    async (payload) => {
      const chosen = String(payload.billId || "").trim();
      const res = await api(`/brokers/${brokerId}/payments/${paymentId}/bill`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ billId: chosen ? Number(chosen) : null }),
      });
      const linked =
        res && res.payment ? res.payment.billId : chosen ? Number(chosen) : null;
      toast(
        t(linked ? "bills.connectPaymentSaved" : "bills.connectPaymentCleared"),
        "success"
      );
      closeModal();
      if (typeof onDone === "function") onDone(res);
    },
    t("save")
  );
  const body = el("div");
  body.appendChild(
    el(
      "p",
      fmt(t("bills.connectPaymentInfo"), {
        amount: `${money(payment.Amount)} ${payment.Currency || "EUR"}`,
        date: formatDateTime(payment.CreatedAt),
      }),
      { class: "muted" }
    )
  );
  body.appendChild(form);
  openModal(
    `${t("bills.connectPayment")} — ${(broker && broker.Name) || ""}`,
    body
  );
}

// The broker balance history "page": every balance movement of the broker,
// newest first, with a back button to the list. It goes all the way back to the
// broker's first movement, and a calendar picker scopes it to a single day.
// A policy's price edits and (once annulled) its refund are folded into the
// original sale row by the server, so that row simply shows the policy's current
// price - its annulment tax once annulled - and is tinted like its row in
// "Insurances by date". A policy that was moved to another broker disappears
// from this broker's history entirely. Retired reduce/adjust rows stay listed
// with a tag, never move the balance and can be soft-deleted from their row.
async function brokerHistoryView(broker, page = 1, date = "", includeDeleted = false) {
  // The whole page is the broker's money, so only a user allowed to see the
  // balance may open it (see canSeeBrokerBalance). Nothing in the employee's
  // UI links here - the names and rows are inert - but a stale handler must not
  // be able to paint it either.
  if (!canSeeBrokerBalance()) {
    brokerHistoryRequestId += 1;
    Content.replaceChildren(
      el("p", t("accessDenied"), { class: "muted" })
    );
    return;
  }
  // Opening the history is a step of its own in the page walk; paging or
  // picking a day inside it keeps that same step (see recordBrokerHistoryStep).
  recordBrokerHistoryStep(broker, page, date, includeDeleted);
  const onScreen = brokerHistoryOnScreen(broker);
  const requestId = ++brokerHistoryRequestId;
  if (!onScreen) {
    Content.replaceChildren(el("p", t("loading"), { class: "muted" }));
  }
  try {
    const pageSize = BROKER_HISTORY_PAGE_SIZE;
    const params = new URLSearchParams({
      page: String(page),
      pageSize: String(pageSize),
      // Lets the server resolve the default upper bound ("now") in the
      // worker's local time, matching the client-stamped movement times.
      tzOffset: String(-new Date().getTimezoneOffset()),
    });
    if (date) {
      params.set("since", date);
      params.set("until", nextLocalDate(date));
    }
    if (includeDeleted) params.set("includeDeleted", "1");
    const data = await api(`/brokers/${broker.id}/history?${params.toString()}`);
    if (requestId !== brokerHistoryRequestId) return;
    renderBrokerHistory(broker, data, page, date, includeDeleted);
  } catch (err) {
    if (requestId !== brokerHistoryRequestId) return;
    const message = translateError(err && err.message ? err.message : "");
    // A failed re-read keeps the page the user is already looking at intact;
    // only a page that had nothing on it yet gives way to the error line.
    if (onScreen) {
      toast(`${t("errorPrefix")}: ${message}`, "error");
      return;
    }
    Content.replaceChildren(
      el("p", `${t("errorPrefix")}: ${message}`, { class: "muted" })
    );
  }
}

function renderBrokerHistory(broker, data, page, date = "", includeDeleted = false) {
  // A change made by another client (a policy annulled, a top-up, the starting
  // balance corrected) arrives over the WebSocket; re-read this page instead of
  // showing a stale figure.
  refreshActiveBrokersView = () =>
    brokerHistoryView(broker, page, date, includeDeleted);

  const backBtn = el("button", t("back"), { class: "secondary", type: "button" });
  // Back walks the page walk one step, just like the mouse side button: the
  // list the history was opened from (Brokers or Bills) comes back.
  backBtn.addEventListener("click", () => {
    if (pageWalk.index > 0) walkPagesBack();
    else brokersView();
  });

  const heading = el("h2", `${t("brokerHistory")}: ${broker.Name}`);
  // Marks this view for the live-refresh handler (broker balance push).
  heading.dataset.brokersView = "history";
  heading.dataset.brokerId = String(broker.id);
  const range = `${formatDateTime(data.since)} – ${formatDateTime(data.until)}`;
  // The balance of the scoped range's END (what the broker owed then), not the
  // current balance: walking the date back has to change the figure instead of
  // repeating today's balance on every day.
  const balanceAtEnd =
    data.balanceAtEnd === undefined || data.balanceAtEnd === null
      ? data.broker.CashBalance
      : data.balanceAtEnd;
  const summary = el(
    "p",
    `${t("balance")}: ${money(balanceAtEnd)} · ${t("netChange")}: ${signedMoney(data.netChange)} · ${range}`,
    { class: "muted", title: t("brokerHistoryBalanceHint") }
  );

  // The balance the broker had BEFORE its first insurance was created. An admin
  // clicks the value to set or correct it (brokerStartingBalanceForm); saving it
  // makes the server recalculate the broker's balance from the insurances and
  // the manual payments. A broker without one says so instead of pretending it
  // started at zero.
  const starting = data.startingBalance || null;
  const startingRow = el("p", null, {
    class: "muted history-starting-balance",
  });
  startingRow.appendChild(el("span", `${t("startingBalance")}: `));
  if (userRole === "1") {
    const startingBtn = el(
      "button",
      starting ? money(starting.amount) : t("startingBalanceNotSet"),
      { class: "link-button", type: "button", title: t("startingBalanceHint") }
    );
    startingBtn.addEventListener("click", () =>
      brokerStartingBalanceForm(broker, starting, date, includeDeleted)
    );
    startingRow.appendChild(startingBtn);
  } else {
    startingRow.appendChild(
      el("span", starting ? money(starting.amount) : t("startingBalanceNotSet"))
    );
  }
  if (starting && starting.date) {
    startingRow.appendChild(
      // A calendar day only, so it is shown as dd-mm-yyyy (no time of day).
      el(
        "span",
        ` · ${t("startingBalanceDate")}: ${formatDateOnly(starting.date)}`
      )
    );
  }

  // Calendar picker scopes the history to a single day; clearing it falls back
  // to the whole history.
  const dateInput = input("date", date || "");

  // Admins can also list the soft-deleted movements and restore them. The flag
  // is re-read on every change so the deleted list tracks the current scope.
  const includeDeletedInput = userRole === "1" ? input("checkbox") : null;
  if (includeDeletedInput) {
    includeDeletedInput.checked = !!includeDeleted;
    includeDeletedInput.addEventListener("change", () =>
      brokerHistoryView(broker, 1, dateInput.value, includeDeletedInput.checked).catch((err) =>
        toast(err.message, "error")
      )
    );
  }

  dateInput.addEventListener("change", () => {
    brokerHistoryView(
      broker,
      1,
      dateInput.value,
      includeDeletedInput ? includeDeletedInput.checked : false
    ).catch((err) => toast(err.message, "error"));
  });

  const dateRow = el("div", null, { class: "row filter-row" });
  dateRow.appendChild(field(t("date"), dateInput));
  if (includeDeletedInput) {
    // Same pill toggle as everywhere else: the caption belongs inside the pill,
    // not above a bare checkbox.
    dateRow.appendChild(
      checkboxToggle(t("includeDeleted"), null, includeDeletedInput)
    );
  }

  // Total of the Amount column of the movements on THIS page, right-aligned
  // above the table. It is read off the rows the table shows (not the server's
  // netChange, which covers the whole scoped range), so it is the same figure
  // whether or not a date is picked and it changes with the page. Next to it
  // stands the broker's balance when the shown day ended: the total says what
  // moved on the page, the balance says where the broker stood once it was over.
  const pageTotal = sumDisplayedBrokerAmounts(data.movements);
  const totalRow = el("div", null, { class: "row history-total-row" });
  totalRow.appendChild(
    el("span", `${t("total")}: ${signedMoney(pageTotal)}`, { class: "muted" })
  );
  totalRow.appendChild(
    el("span", `${t("balanceAtDayEnd")}: ${money(balanceAtEnd)}`, {
      class: "muted",
      title: t("balanceAtDayEndHint"),
    })
  );

  // Admins can remove a single movement; workers and broker clients only read
  // the history, so the action column stays hidden for them - except for the
  // hover pencils above: a movement that belongs to a policy is corrected on
  // the INSURANCE, which is what the money actually follows (see
  // openInsuranceEditorForRow), and a top-up or a hand-over - money the broker
  // paid by hand, with no policy behind it - is corrected on its own row (see
  // brokerHistoryEditForm). Neither is an always-visible "Edit": the pencil only
  // appears on hover, so a row cannot be opened by a stray click.
  const refreshHistory = () =>
    brokerHistoryView(broker, page, date, includeDeleted);
  const historyActions = (m) => {
    const rowActions = [];
    // A policy-derived row (the sale of a policy, or a manual row an admin gave
    // a blanc number) edits the policy itself. PolicyBrokerId is set by the
    // server from the live insurance the row belongs to.
    if (movementHasInsurance(m)) {
      rowActions.push({
        label: t("editInsurance"),
        class: "edit",
        hover: true,
        icon: "✎",
        onClick: () => openInsuranceEditorForRow(m, refreshHistory),
      });
    } else if (movementIsManualPayment(m) && userRole === "1") {
      // Money the broker paid on its own (a top-up or a hand-over) has no policy
      // behind it: the row itself is the record, so the same hover pencil
      // corrects THAT row - the amount, the reason, the author and, on a
      // hand-over, who received it and which day and clock it belongs to. Only
      // an admin may correct a movement (PATCH /brokers/:id/history/:movementId
      // requires it); anything else needs the row deleted and recorded again.
      rowActions.push({
        label: t("editMovement"),
        class: "edit",
        hover: true,
        icon: "✎",
        onClick: () =>
          brokerHistoryEditForm(broker, m, page, date, includeDeleted),
      });
    }
    if (userRole !== "1") return rowActions;
    rowActions.push(
      {
        // The delete "X": hidden until the row is hovered.
        label: t("deleteMovement"),
        class: "danger",
        hover: true,
        onClick: async (m) => {
          const confirmed = await appConfirm(
            t(m.Retired ? "deleteRetiredMovementConfirm" : "deleteMovementConfirm"),
            { danger: true, confirmLabel: t("delete") }
          );
          if (!confirmed) return;
          try {
            await api(`/brokers/${broker.id}/history/${m.id}`, {
              method: "DELETE",
            });
            toast(t("movementDeleted"), "success");
            brokerHistoryView(broker, page, date, includeDeleted);
          } catch (err) {
            toast(err.message, "error");
          }
        },
      }
    );
    return rowActions;
  };

  // "No." column: renderTable hands a column the row itself, not its position,
  // so the numbers are looked up per row. They follow the order the table shows
  // (newest first) and carry on from the previous page: with 40 rows a page,
  // page 2 starts at 41. Numbering the rows makes a movement easy to point at
  // ("row 17") without relying on its date or amount.
  const firstRowNumber = (page - 1) * BROKER_HISTORY_PAGE_SIZE + 1;
  const rowNumbers = new Map(
    (data.movements || []).map((m, idx) => [m, firstRowNumber + idx])
  );

  const table = renderTable(
    data.movements || [],
    [
      {
        key: "__rowNo",
        label: t("rowNo"),
        format: (_v, m) => rowNumbers.get(m),
        cellClass: () => "row-number",
      },
      { key: "CreatedAt", label: t("date"), format: (v) => formatDateTime(v) },
      {
        key: "Type",
        label: t("type"),
        render: (v, m) => movementTypeCell(v, m),
      },
      { key: "BlancNumber", label: t("blankNo"), format: (v) => v || "—" },
      { key: "Reason", label: t("reason") },
      // The bill a payment (a top-up or a hand-over) is connected to. An admin
      // clicks it to connect the payment to a bill or take it off one.
      {
        key: "BillId",
        label: t("bills.colBill"),
        render: (_v, m) => brokerPaymentBillCell(broker, m, refreshHistory),
        sortValue: (m) => brokerPaymentBillLabel(m),
      },
      // Only a hand-over carries it, but the column is shown for every row so
      // the history reads as one table: it says who received the money.
      {
        key: "Recipient",
        label: t("handedTo"),
        format: (v) => v || "—",
      },
      { key: "Author", label: t("author"), format: (v) => v || "—" },
      {
        key: "Amount",
        label: t("amount"),
        format: (v) => signedMoney(v),
        cellClass: (m) => (Number(m.Amount) >= 0 ? "num-pos" : "num-neg"),
      },
      {
        key: "BalanceAfter",
        label: t("balanceAfter"),
        format: (v) => money(v),
        cellClass: (m) => (Number(m.BalanceAfter) < 0 ? "num-neg" : ""),
      },
    ],
    historyActions,
    // A policy's price edits and (once annulled) its refund are folded into its
    // sale row, so the Amount already shows the current price or tax. Tint an
    // annulled policy exactly like its row in the insurance tabs, so who paid
    // the tax is readable at a glance.
    (m) => {
      const classes = [];
      const annulled = annulledRowClass({
        Annulled: m.PolicyAnnulled,
        AnnulReason: m.PolicyAnnulReason,
      });
      if (annulled) classes.push(annulled);
      if (m.Retired) classes.push("row-broker-retired");
      return classes.join(" ");
    }
  );

  // With a date picked the history is a single day, so its Previous / Next walk
  // the calendar instead of sitting disabled (see dayPagerControls). A day with
  // more movements than one page keeps the ordinary pager too. The controls are
  // rendered above and below the table.
  const buildPagers = (extraClass = "") => {
    const pagers = [];
    if (date) {
      pagers.push(
        dayPagerControls(date, (d) =>
          brokerHistoryView(broker, 1, d, includeDeleted)
        )
      );
      if (data.totalPages > 1) {
        pagers.push(
          pagerControls(data.totalPages, page, (p) =>
            brokerHistoryView(broker, p, date, includeDeleted)
          )
        );
      }
    } else {
      pagers.push(
        pagerControls(data.totalPages, page, (p) =>
          brokerHistoryView(broker, p, date, includeDeleted)
        )
      );
    }
    if (extraClass) pagers.forEach((p) => p.classList.add(extraClass));
    return pagers;
  };

  // A retired reduce/adjust row is history only: it is listed (and can be
  // soft-deleted) but never moves the balance. Explain the tag when one is on
  // the shown page.
  const retiredNote = (data.movements || []).some((m) => m.Retired)
    ? el("p", t("retiredMovementNote"), {
        class: "muted history-retired-note",
      })
    : null;

  const children = [
    backBtn,
    heading,
    summary,
    startingRow,
    dateRow,
    totalRow,
    ...(retiredNote ? [retiredNote] : []),
    ...buildPagers("pagination-top"),
    table,
    ...buildPagers(),
  ];

  // Soft-deleted movements are kept in the database and only shown when the
  // admin asks for them (Include deleted). Each one can be brought straight back.
  if (userRole === "1" && Array.isArray(data.deleted) && data.deleted.length) {
    children.push(el("h3", t("deletedMovements")));
    children.push(
      renderTable(
        data.deleted,
        [
          { key: "CreatedAt", label: t("date"), format: (v) => formatDateTime(v) },
          {
            key: "Type",
            label: t("type"),
            render: (v, m) => movementTypeCell(v, m),
          },
          { key: "BlancNumber", label: t("blankNo"), format: (v) => v || "—" },
          {
            key: "Reason",
            label: t("reason"),
            format: (v, m) => `${v || ""}${m.DeletedBy ? ` (${m.DeletedBy})` : ""}`,
          },
          { key: "Author", label: t("author"), format: (v) => v || "—" },
          {
            key: "Amount",
            label: t("amount"),
            format: (v) => signedMoney(v),
            cellClass: (m) => (Number(m.Amount) >= 0 ? "num-pos" : "num-neg"),
          },
        ],
        [
          {
            label: t("restore"),
            class: "",
            onClick: (m) => restoreBrokerMovement(broker, m, page, date),
          },
        ],
        (m) => (m.Retired ? "row-deleted row-broker-retired" : "row-deleted")
      )
    );
  }

  Content.replaceChildren(...children);
}

// Restore a previously soft-deleted broker movement. The server re-applies the
// movement's amount to the broker's balance and clears the Deleted flag, putting
// the row back exactly where it was.
async function restoreBrokerMovement(broker, movement, page, date) {
  const confirmed = await appConfirm(
    t(
      movement && movement.Retired
        ? "restoreRetiredMovementConfirm"
        : "restoreMovementConfirm"
    ),
    { confirmLabel: t("restore") }
  );
  if (!confirmed) return;
  try {
    await api(`/brokers/${broker.id}/history/${movement.id}/restore`, {
      method: "POST",
    });
    toast(t("movementRestored"), "success");
    brokerHistoryView(broker, page, date, true);
  } catch (err) {
    toast(err.message, "error");
  }
}

// Admin-only modal to correct a single broker balance movement. The amount is
// shown signed (positive = increase, negative = decrease); changing it shifts
// the broker balance by the difference - except for a retired row
// (reduce/adjust), which never counts towards the balance. Type, blank number,
// reason and author are stored as entered; changing a row in or out of a
// retired type moves the balance by the contribution it gains or loses.
function brokerHistoryEditForm(broker, movement, page, date, includeDeleted = false) {
  // A hand-over keeps its own type: it is a payment the owner took directly, so
  // it never carried a branch. Turning it into a branch top-up (or the other
  // way round) would move the money between the broker's balance and Cash from
  // Brokers, so the server rejects that correction (PATCH
  // /brokers/:id/history/:movementId). Its type select is left out here for
  // the same reason, and the other movements do not offer "handover".
  const isHandover = String(movement.Type || "") === "handover";
  const typeOptions = [
    "policy",
    "annulment",
    "deletion",
    "price_change",
    "increase",
    "reduce",
    "adjust",
  ].map((value) => ({ label: movementTypeLabel(value), value }));
  const spec = [
    {
      key: "amount",
      label: t("amount"),
      type: "number",
      step: "0.01",
      value: movement.Amount,
    },
  ];
  if (!isHandover) {
    spec.push({
      key: "type",
      label: t("type"),
      type: "select",
      options: typeOptions,
      value: movement.Type,
    });
  }
  spec.push(
    {
      key: "blancNumber",
      label: t("blankNo"),
      value: movement.BlancNumber || "",
    },
    { key: "reason", label: t("reason"), value: movement.Reason || "" },
    { key: "author", label: t("author"), value: movement.Author || "" }
  );
  if (isHandover) {
    // Who received the money. The server requires it, just like it does for a
    // cash hand-over.
    spec.push({
      key: "Recipient",
      label: t("handedTo"),
      value: movement.Recipient || "",
      placeholder: t("handedToPlaceholder"),
    });
  }
  // Every payment the broker made - a top-up ("increase") or a hand-over - can
  // be re-dated: the day AND the time (24-hour clock) it belongs to are
  // corrected here, so that day's reports and the branch's Cash from Brokers
  // count it on the moment it really happened. The server keeps the stored
  // moment when the picker is cleared (and refuses anything that is not a
  // payment - a policy's charge takes its date from the insurance).
  spec.push({
    key: "date",
    label: isHandover ? t("handoverDate") : t("increaseDate"),
    type: "datetime-local",
    value: datetimeInputValue(movement.CreatedAt),
    max: localDateString(),
  });
  const form = buildForm(
    spec,
    async (payload) => {
      if (payload.date) {
        const parts = dateFieldParseDateTime(payload.date);
        payload.date = parts.iso;
        payload.time = parts.time;
      }
      payload.TzOffset = -new Date().getTimezoneOffset();
      await api(`/brokers/${broker.id}/history/${movement.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      toast(t("movementUpdated"), "success");
      closeModal();
      brokerHistoryView(broker, page, date, includeDeleted);
    },
    t("save")
  );
  openModal(`${t("editMovement")} — ${broker.Name}`, form);
}

// Admin-only modal that sets the broker's starting balance: the balance it had
// BEFORE its first insurance was created, plus the date that balance belongs
// to. Saving it (PUT /brokers/:id/starting-balance) recalculates the broker's
// balance on the server from all of its insurances (an annulled one at its
// annulment tax only when the broker paid it) and its payments (top-ups and
// hand-overs), then re-opens the history so the corrected figures - and the
// recalculated running balances - are shown straight away.
function brokerStartingBalanceForm(
  broker,
  starting,
  date,
  includeDeleted = false
) {
  const form = buildForm(
    [
      {
        key: "amount",
        label: t("startingBalance"),
        type: "number",
        step: "0.01",
        value: starting ? starting.amount : 0,
      },
      {
        key: "date",
        label: t("startingBalanceDate"),
        type: "date",
        // A new starting balance belongs to today until the admin says
        // otherwise; an existing one keeps the day it was recorded for.
        value: starting && starting.date ? starting.date : localDateString(),
      },
    ],
    async (payload) => {
      await api(`/brokers/${broker.id}/starting-balance`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          amount: payload.amount,
          date: payload.date || localDateString(),
        }),
      });
      toast(t("startingBalanceSaved"), "success");
      closeModal();
      // The recalculated balance reorders nothing on this page, but a page past
      // the first would show a stale slice: start again at page 1.
      brokerHistoryView(broker, 1, date, includeDeleted);
    },
    t("save")
  );

  const body = el("div");
  body.appendChild(el("p", t("startingBalanceHint"), { class: "muted" }));
  body.appendChild(form);
  openModal(`${t("startingBalance")} — ${broker.Name}`, body);
}

// Money the broker paid: a top-up ("increase", the branch takes it as Cash from
// Brokers) or a hand-over to the owner ("handover", no branch). There is no
// "reduce" any more - a balance may not be lowered by hand; it falls as policies
// are created and is recalculated from the starting balance and the policies.
function brokerAdjust(broker, kind) {
  const titles = {
    increase: t("increase"),
    handover: t("handOver"),
  };
  const confirmations = {
    increase: t("brokerBalanceIncreased"),
    handover: t("brokerHandoverRecorded"),
  };
  // Admins may record a payment on an earlier day AND at an earlier time: money
  // the broker handed over before anyone could enter it still belongs to that
  // day's reports (and, for a top-up, to the branch's Cash from Brokers). The
  // picker opens on now, carries a 24-hour clock, and cannot name a day that has
  // not happened yet; a worker always records "now".
  const canBackdate =
    (kind === "increase" || kind === "handover") && userRole === "1";
  const spec = [
    {
      key: "amount",
      label: t("amount"),
      type: "number",
      // Cents must be allowed: a number input without a step defaults to whole
      // numbers and the browser refuses "12.50" as invalid, so a hand-over to
      // the owner (and a top-up) could not carry decimals.
      step: "0.01",
      value: "",
    },
    {
      key: "currency",
      label: t("currency"),
      type: "select",
      options: [
        { label: "EUR", value: "EUR" },
        { label: "TRY", value: "TRY" },
      ],
      value: "EUR",
    },
    { key: "reason", label: t("reason"), value: "" },
  ];
  // A hand-over records who in the office received the money from the broker.
  // The server requires it, just like it does for a cash hand-over.
  if (kind === "handover") {
    spec.push({
      key: "Recipient",
      label: t("handedTo"),
      value: "",
      placeholder: t("handedToPlaceholder"),
    });
  }
  if (canBackdate) {
    spec.push({
      key: "date",
      label: kind === "handover" ? t("handoverDate") : t("increaseDate"),
      type: "datetime-local",
      value: localDateTimeInputNow(),
      max: localDateString(),
    });
  }
  const form = buildForm(
    spec,
    async (payload) => {
      // The resulting broker movement is stamped with the picked day AND the
      // picked 24-hour clock; without a pick it is the worker's local time. A
      // backdated movement therefore carries the moment it really happened, not
      // the moment it was typed in. `date` and `time` are what tell the server
      // the moment was chosen, so it can insist on an admin.
      const picked = canBackdate ? payload.date : "";
      payload.CreatedAt = brokerMovementCreatedAt(picked);
      if (picked) {
        const parts = dateFieldParseDateTime(picked);
        payload.date = parts.iso;
        payload.time = parts.time;
      }
      payload.TzOffset = -new Date().getTimezoneOffset();
      // Money handed over by the broker is kept apart from current cash as the
      // branch's Cash from Brokers, so an increase must name the branch that
      // took the money (the logged-in user's branch). A hand-over went straight
      // to the owner, so it gets no branch - which is exactly what keeps it out
      // of Cash from Brokers.
      if (kind === "increase") payload.branch = getBranch();
      await api(`/brokers/${broker.id}/${kind}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      toast(confirmations[kind] || titles[kind] || kind, "success");
      closeModal();
      brokersView();
    },
    titles[kind] || kind
  );
  if (!canBackdate) {
    openModal(`${titles[kind] || kind} ${broker.Name}`, form);
    return;
  }
  const body = el("div");
  body.appendChild(
    el(
      "p",
      kind === "handover" ? t("handoverDateHint") : t("increaseDateHint"),
      { class: "muted" }
    )
  );
  body.appendChild(form);
  openModal(`${titles[kind] || kind} ${broker.Name}`, body);
}

function brokerCreateForm() {
  const form = buildForm(
    [
      { key: "Name", label: t("name"), value: "" },
      { key: "Code", label: t("brokerId"), value: "" },
      // A broker starts with the balance it is created with: the server stores
      // it as the broker's starting balance (dated today), which is the base of
      // every later recalculation.
      {
        key: "CashBalance",
        label: t("startingBalance"),
        type: "number",
        value: 0,
      },
      // Inactive blancs are not entered: they are calculated from the batches.
      {
        key: "batches",
        label: t("blancBatches"),
        type: "batches",
        value: [],
      },
      { key: "emails", label: "Emails", type: "emails", value: [] },
    ],
    async (payload) => {
      await api("/brokers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      toast(t("brokerCreated"), "success");
      closeModal();
      brokersView();
    },
    t("createUser")
  );
  openModal(t("newBroker"), form);
}

async function brokerEditForm(broker) {
  // The list endpoint may not include emails; fall back to the single-broker
  // endpoint so the emails already in use are always shown.
  // Normalise any plausible shape (array of strings/objects, a delimited
  // string, different key casing) into a flat list of address strings.
  const EMAIL_KEYS = ["emails", "Emails", "brokerEmails", "BrokerEmails"];
  const extractEmails = (src) => {
    if (!src || typeof src !== "object") return [];
    let raw;
    for (const k of EMAIL_KEYS) {
      if (src[k] !== undefined && src[k] !== null) {
        raw = src[k];
        break;
      }
    }
    if (raw === undefined) return [];
    if (typeof raw === "string") {
      try {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) raw = parsed;
      } catch {
        // not JSON: treat as delimited text
      }
    }
    if (typeof raw === "string") raw = raw.split(/[,;\s]+/);
    if (!Array.isArray(raw)) return [];
    return raw
      .map((e) =>
        typeof e === "string"
          ? e
          : e && (e.Email || e.email || e.Address || e.address)
      )
      .map((e) => (typeof e === "string" ? e.trim() : ""))
      .filter(Boolean);
  };

  let emails = extractEmails(broker);
  // Always consult the single-broker endpoint too: the list endpoint may omit
  // emails or return them empty.
  try {
    const d = await api(`/brokers/${broker.id}`);
    const detail = [...extractEmails(d && d.broker), ...extractEmails(d)];
    emails = Array.from(new Set([...emails, ...detail]));
  } catch (err) {
    console.warn("Failed to load broker emails:", err);
  }

  const form = buildForm(
    [
      { key: "Name", label: t("name"), value: broker.Name },
      { key: "Code", label: t("brokerId"), value: broker.Code || "" },
      // The balance is NOT edited here: it is calculated from the broker's
      // starting balance, its policies and its payments, so a typed figure
      // would only last until the next recalculation (and used to leave an
      // "adjust" row behind). It is set on the balance history page instead.
      // Blanc ranges are managed per batch (the "Blanc batches" button), and
      // inactive blancs are calculated from them, so neither is edited here.
      {
        key: "emails",
        label: "Emails",
        type: "emails",
        value: emails,
      },
    ],
    async (payload) => {
      await api(`/brokers/${broker.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      toast(t("brokerUpdated"), "success");
      closeModal();
      brokersView();
    },
    t("save")
  );
  openModal(`${t("edit")} ${broker.Name}`, form);
}

// Compact "start–end, start–end" label for the brokers table. A batch that the
// server added by itself (a policy was force-created with a blanc outside every
// handed-out range) is painted pink, so it stands out from the batches an admin
// actually gave the broker.
function blancBatchesLabel(batches) {
  const holder = el("span");
  const list = Array.isArray(batches) ? batches : [];
  if (list.length === 0) {
    holder.textContent = "-";
    return holder;
  }
  list.forEach((b, index) => {
    if (index > 0) holder.appendChild(el("span", ", "));
    const range = `${b.RangeStart}–${b.RangeEnd}`;
    holder.appendChild(
      el(
        "span",
        range,
        b.AutoAdded
          ? { class: "batch-auto", title: t("autoBatchHint") }
          : null
      )
    );
  });
  return holder;
}

// Modal listing a broker's blanc batches with the per-batch and total
// used / inactive counts calculated by the server. Admins can add a new batch
// (start + end number), correct a batch's range or remove a batch; every
// change answers with the refreshed broker, which is re-rendered here.
async function brokerBatchesView(broker) {
  const isAdmin = userRole === "1";
  let current;
  try {
    current = (await api(`/brokers/${broker.id}`)).broker || broker;
  } catch (err) {
    toast(err.message, "error");
    return;
  }

  const holder = el("div", null, { class: "batch-manager" });
  const title = `${t("blancBatches")} - ${broker.Name}`;
  const send = async (path, method, body) => {
    const data = await api(`/brokers/${broker.id}/batches${path}`, {
      method,
      headers: { "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (data && data.broker) current = data.broker;
    render();
    brokersView();
  };

  function render() {
    const batches = Array.isArray(current.batches) ? current.batches : [];
    const summary = el("p", null, { class: "muted" });
    summary.textContent = t("blancSummary")
      .replace("{t}", Number(current.BlancTotal) || 0)
      .replace("{u}", Number(current.BlancUsed) || 0)
      .replace("{i}", Number(current.InactivePolicies) || 0);

    const table = renderTable(
      batches,
      [
        { key: "RangeStart", label: t("rangeStart") },
        { key: "RangeEnd", label: t("rangeEnd") },
        { key: "Total", label: t("blancCount") },
        { key: "Used", label: t("blancUsed") },
        { key: "Inactive", label: t("inactive") },
        {
          key: "CreatedAt",
          label: t("created"),
          format: (v) => formatDateTime(v),
        },
      ],
      isAdmin
        ? [
            {
              label: t("edit"),
              class: "secondary",
              onClick: (b) => editBatch(b),
            },
            {
              label: t("delete"),
              class: "danger",
              onClick: async (b) => {
                const msg = t("deleteBatchConfirm")
                  .replace("{s}", b.RangeStart)
                  .replace("{e}", b.RangeEnd);
                const confirmed = await appConfirm(msg, {
                  danger: true,
                  confirmLabel: t("delete"),
                });
                if (!confirmed) return;
                try {
                  await send(`/${b.id}`, "DELETE");
                  toast(t("batchDeleted"), "success");
                } catch (err) {
                  toast(err.message, "error");
                }
              },
            },
          ]
        : null,
      // A batch the server added by itself (a forced blanc outside the
      // handed-out ranges) is tinted pink, so it stands out in the list.
      (b) => (b.AutoAdded ? "batch-auto-row" : "")
    );

    const children = [summary, table];
    if (isAdmin) {
      children.push(el("h3", t("addBatch")));
      children.push(
        buildForm(
          [
            { key: "RangeStart", label: t("rangeStart"), value: "" },
            { key: "RangeEnd", label: t("rangeEnd"), value: "" },
          ],
          async (payload) => {
            await send("", "POST", payload);
            toast(t("batchAdded"), "success");
          },
          t("addBatch")
        )
      );
    }
    holder.replaceChildren(...children);
  }

  function editBatch(batch) {
    const form = buildForm(
      [
        { key: "RangeStart", label: t("rangeStart"), value: batch.RangeStart },
        { key: "RangeEnd", label: t("rangeEnd"), value: batch.RangeEnd },
      ],
      async (payload) => {
        await send(`/${batch.id}`, "PATCH", payload);
        toast(t("batchUpdated"), "success");
        // Return to the batch list (now refreshed) in the same modal.
        openModal(title, holder);
      },
      t("save")
    );
    openModal(`${t("edit")} ${batch.RangeStart}–${batch.RangeEnd}`, form);
  }

  render();
  openModal(title, holder);
}

// ---------------------------------------------------------------------------
// Broker API credentials (admin-only)
//
// A broker's own client talks to the machine API (docs/broker-api-v1.md in
// InsuranceServer) with X-Api-Key: brapi_... - never with an office session -
// and only from an IP address registered for the broker. The server stores just
// the key's SHA-256 hash: the plaintext comes back once, in the POST response,
// so this modal shows it right after issuing (with a Copy button) and can never
// show it again - after closing, the key can only be revoked and re-issued.
//
// Every route is admin-only (Requests/BrokerApiKeys.js on the server), which is
// why the row action lives with the other admin actions in brokersView.
// ---------------------------------------------------------------------------

// The scopes a key may carry, and the set a new key starts with. Mirrors
// ALLOWED_SCOPES / DEFAULT_SCOPES in InsuranceServer/Requests/ApiKeys.js.
const BROKER_API_SCOPES = [
  "insurance-requests:read",
  "insurance-requests:write",
  "insurance-requests:express",
  "annulment-requests:read",
  "annulment-requests:write",
  "blancs:read",
  "order-types:read",
  "balance:read",
];
const BROKER_API_DEFAULT_SCOPES = [
  "insurance-requests:read",
  "insurance-requests:write",
  "blancs:read",
  "order-types:read",
];

// Where a key (or a registered IP) stands: revoked wins, then an expiry that has
// passed. The list endpoint sends both the raw column (RevokedAt / ExpiresAt)
// and the `revoked` flag; a plaintext key never comes back at all.
function brokerApiStatus(entry, now = Date.now()) {
  const e = entry || {};
  if (e.revoked || e.RevokedAt) return "revoked";
  if (e.ExpiresAt) {
    const at = new Date(e.ExpiresAt).getTime();
    if (Number.isFinite(at) && at <= now) return "expired";
  }
  return "active";
}

// The scopes of a key as a list. The list endpoint sends them as the stored
// comma-separated column; a freshly created key carries the array shape.
function brokerApiScopes(key) {
  const k = key || {};
  if (Array.isArray(k.scopes)) return k.scopes.slice();
  if (Array.isArray(k.Scopes)) return k.Scopes.slice();
  return String(k.Scopes || k.scopes || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function brokerApiScopesText(key) {
  const scopes = brokerApiScopes(key);
  return scopes.length ? scopes.join(", ") : "—";
}

// The body POST /brokers/:id/api-keys expects. Unknown scopes are dropped here
// too (the server refuses them with 400); an empty expiry is left out, and with
// no scopes at all the server applies its own default set.
function brokerApiKeyPayload(options) {
  const o = options || {};
  const scopes = (Array.isArray(o.scopes) ? o.scopes : [])
    .map((s) => String(s).trim())
    .filter((s) => BROKER_API_SCOPES.includes(s));
  const payload = {
    label: String(o.label || "").trim(),
    hidePrices: Boolean(o.hidePrices),
  };
  if (scopes.length) payload.scopes = scopes;
  if (o.expiresAt) payload.expiresAt = String(o.expiresAt);
  return payload;
}

// The body POST /brokers/:id/api-ips expects. The key id is optional: without
// it the address is allowed for every key of the broker.
function brokerApiIpPayload(options) {
  const o = options || {};
  const payload = {
    cidr: String(o.cidr || "").trim(),
    label: String(o.label || "").trim(),
  };
  const id = Number(o.apiKeyId);
  if (Number.isInteger(id) && id > 0) payload.apiKeyId = id;
  return payload;
}

function brokerApiKeyLabel(key) {
  const k = key || {};
  return String(k.Label || "").trim() || k.KeyPrefix || `#${k.id}`;
}

// The day ("YYYY-MM-DD") of a stored expiry, for a date field. A string keeps
// its own leading day (the server stores local wall-clock and JSON turns a
// Date into an ISO string); a Date is read in local time so the day never
// shifts around midnight.
function brokerApiExpiryDate(value) {
  if (value === undefined || value === null || value === "") return "";
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return "";
    const p = (n) => String(n).padStart(2, "0");
    return `${value.getFullYear()}-${p(value.getMonth() + 1)}-${p(
      value.getDate()
    )}`;
  }
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(String(value).trim());
  return m ? m[1] : "";
}

// The body PATCH /brokers/:id/api-keys/:keyId expects. Unlike the create
// payload the expiry is always sent - an empty string clears it - and the
// scopes are the full list the admin ticked. Unknown scopes are dropped here
// (the server refuses them with 400); an empty list is left out so a bug can
// never wipe a key's permissions.
function brokerApiKeyEditPayload(options) {
  const o = options || {};
  const scopes = (Array.isArray(o.scopes) ? o.scopes : [])
    .map((s) => String(s).trim())
    .filter((s) => BROKER_API_SCOPES.includes(s));
  const payload = {
    label: String(o.label || "").trim(),
    hidePrices: Boolean(o.hidePrices),
    expiresAt: String(o.expiresAt || "").trim(),
  };
  if (scopes.length) payload.scopes = scopes;
  return payload;
}

// The status pill plus the supporting line (who revoked it, or when it
// expires). Shared by the keys table and the IP list.
function brokerApiStatusNode(entry) {
  const e = entry || {};
  const status = brokerApiStatus(e);
  const wrap = el("span", null, { class: "api-status-cell" });
  const text =
    status === "revoked"
      ? t("brokerApiRevoked")
      : status === "expired"
        ? t("brokerApiExpired")
        : t("brokerApiActive");
  wrap.appendChild(el("span", text, { class: `api-status is-${status}` }));
  if (status === "revoked" && e.RevokedAt) {
    wrap.appendChild(
      el(
        "span",
        fmt(t("brokerApiKeyRevokedOn"), {
          date: formatDateTime(e.RevokedAt),
          user: e.RevokedBy || "—",
        }),
        { class: "api-status-detail" }
      )
    );
  } else if (status === "active" && e.ExpiresAt) {
    wrap.appendChild(
      el(
        "span",
        fmt(t("brokerApiKeyExpiresOn"), { date: formatDateOnly(e.ExpiresAt) }),
        { class: "api-status-detail" }
      )
    );
  }
  return wrap;
}

// Copy text to the clipboard. file:// pages are not always a secure context, so
// when navigator.clipboard is missing the old copy command is the fallback.
function copyBrokerApiKey(text) {
  const done = () => toast(t("brokerApiCopied"), "success");
  const failed = () => toast(t("brokerApiCopyFailed"), "error");
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(done, failed);
    return;
  }
  try {
    const area = el("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    const copied = document.execCommand("copy");
    area.remove();
    if (copied) done();
    else failed();
  } catch (err) {
    failed();
  }
}

// Copy a policy number from the Daily report (an end of the country-wide
// range) to the clipboard. Same fallback as copyBrokerApiKey: file:// pages
// are not always a secure context, so when navigator.clipboard is missing the
// old copy command is used.
function copyPolicyNumber(text) {
  const value = String(text ?? "").trim();
  if (!value) return;
  const done = () => toast(t("countryWidePolicyCopied"), "success");
  const failed = () => toast(t("countryWidePolicyCopyFailed"), "error");
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(value).then(done, failed);
    return;
  }
  try {
    const area = el("textarea");
    area.value = value;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    const copied = document.execCommand("copy");
    area.remove();
    if (copied) done();
    else failed();
  } catch (err) {
    failed();
  }
}

// The once-only plaintext box. It lives at the top of the modal until the admin
// says they have copied the key; closing the modal discards it for good.
function brokerApiRevealNode(revealed, onDismiss) {
  if (!revealed || !revealed.key) return null;
  const box = el("div", null, { class: "api-key-reveal", role: "status" });
  box.appendChild(el("h3", t("brokerApiRevealTitle")));
  box.appendChild(el("p", t("brokerApiRevealHint"), { class: "muted small" }));
  if (revealed.label) {
    box.appendChild(
      el("p", revealed.label, { class: "api-key-reveal-label" })
    );
  }
  const row = el("div", null, { class: "api-key-reveal-row" });
  row.appendChild(el("code", revealed.key, { class: "api-key-plaintext" }));
  const copy = el("button", t("brokerApiCopy"), {
    type: "button",
    class: "small",
  });
  copy.addEventListener("click", () => copyBrokerApiKey(revealed.key));
  row.appendChild(copy);
  const dismiss = el("button", t("brokerApiRevealDismiss"), {
    type: "button",
    class: "small secondary",
  });
  dismiss.addEventListener("click", () => {
    if (typeof onDismiss === "function") onDismiss();
  });
  row.appendChild(dismiss);
  box.appendChild(row);
  return box;
}

// The broker's keys: label + display prefix, scopes, status, last use, creation.
// A key that is not revoked can be edited (what it grants, its label, expiry
// and price visibility) and revoked; the expired one included, so it stops
// showing up as a live row. Any key - a revoked one too - can be deleted for
// good, so rows that are no longer needed do not stay in the list forever.
function brokerApiKeysTable(keys, handlers) {
  const act = handlers || {};
  return renderTable(
    keys,
    [
      {
        key: "Label",
        label: t("brokerApiKeyLabel"),
        render: (_v, k) => {
          const cell = el("span", null, { class: "api-key-name" });
          cell.appendChild(
            el("span", brokerApiKeyLabel(k), { class: "api-key-label" })
          );
          if (k.KeyPrefix) {
            cell.appendChild(
              el("code", k.KeyPrefix, { class: "api-key-prefix" })
            );
          }
          return cell;
        },
      },
      {
        key: "Scopes",
        label: t("brokerApiKeyScopes"),
        render: (_v, k) =>
          el("span", brokerApiScopesText(k), { class: "api-scopes" }),
      },
      {
        key: "Status",
        label: t("brokerApiStatus"),
        render: (_v, k) => brokerApiStatusNode(k),
      },
      {
        key: "LastUsedAt",
        label: t("brokerApiKeyLastUsed"),
        render: (_v, k) => {
          if (!k.LastUsedAt) {
            return el("span", t("brokerApiKeyNeverUsed"), { class: "muted" });
          }
          const when = formatDateTime(k.LastUsedAt);
          return el("span", k.LastUsedIp ? `${when} · ${k.LastUsedIp}` : when);
        },
      },
      {
        key: "CreatedAt",
        label: t("brokerApiKeyCreated"),
        render: (_v, k) => {
          const when = formatDateTime(k.CreatedAt);
          return el("span", k.CreatedBy ? `${when} · ${k.CreatedBy}` : when);
        },
      },
    ],
    (k) => {
      const erase = {
        label: t("brokerApiDelete"),
        class: "danger",
        onClick: (key) => {
          if (typeof act.onDelete === "function") act.onDelete(key);
        },
      };
      if (brokerApiStatus(k) === "revoked") return [erase];
      return [
        {
          label: t("brokerApiEdit"),
          onClick: (key) => {
            if (typeof act.onEdit === "function") act.onEdit(key);
          },
        },
        {
          label: t("brokerApiRevoke"),
          class: "danger",
          onClick: (key) => {
            if (typeof act.onRevoke === "function") act.onRevoke(key);
          },
        },
        erase,
      ];
    }
  );
}

// The allowlist: CIDR, comment, which key it is tied to ("all keys" when the
// server stored no ApiKeyId), when it was added and whether it is still live.
function brokerApiIpsTable(ips, keys, onRevoke) {
  const keyName = (apiKeyId) => {
    if (apiKeyId === null || apiKeyId === undefined || apiKeyId === "") {
      return t("brokerApiIpKeyAll");
    }
    const key = (keys || []).find((k) => Number(k.id) === Number(apiKeyId));
    if (!key) return `#${apiKeyId}`;
    return `${brokerApiKeyLabel(key)} (${key.KeyPrefix || key.id})`;
  };
  return renderTable(
    ips,
    [
      {
        key: "Cidr",
        label: t("brokerApiIpCidr"),
        render: (_v, ip) => el("code", ip.Cidr || "", { class: "api-ip-cidr" }),
      },
      { key: "Label", label: t("brokerApiIpLabel") },
      {
        key: "ApiKeyId",
        label: t("brokerApiIpKey"),
        render: (_v, ip) => el("span", keyName(ip.ApiKeyId)),
      },
      {
        key: "CreatedAt",
        label: t("brokerApiIpAddedAt"),
        render: (_v, ip) => {
          const when = formatDateTime(ip.CreatedAt);
          return el("span", ip.CreatedBy ? `${when} · ${ip.CreatedBy}` : when);
        },
      },
      {
        key: "Status",
        label: t("brokerApiStatus"),
        render: (_v, ip) => brokerApiStatusNode(ip),
      },
    ],
    (ip) =>
      brokerApiStatus(ip) === "revoked"
        ? []
        : [
            {
              label: t("brokerApiRevoke"),
              class: "danger",
              onClick: (row) => {
                if (typeof onRevoke === "function") onRevoke(row);
              },
            },
          ]
  );
}

// The "issue a new key" form. Scopes are pill toggles: the server's default set
// starts ticked, express and annulment writes are opt-in. The expiry is
// optional (empty = no expiry). The POST response carries the plaintext key
// once - it is handed straight to `onIssued`.
function brokerApiKeyForm(brokerId, onIssued) {
  const form = el("form", null, { class: "api-key-form" });
  const labelInput = input("text", "", t("brokerApiKeyLabelPlaceholder"));
  form.appendChild(field(t("brokerApiKeyLabel"), labelInput));

  const scopeField = el("div", null, { class: "field" });
  scopeField.appendChild(el("label", t("brokerApiKeyScopes")));
  const scopeList = el("div", null, { class: "api-scope-list" });
  const scopeToggles = BROKER_API_SCOPES.map((scope) => {
    const toggle = checkboxToggle(
      scope,
      BROKER_API_DEFAULT_SCOPES.includes(scope)
    );
    toggle.classList.add("api-scope");
    scopeList.appendChild(toggle);
    return { scope, input: toggle.input };
  });
  scopeField.appendChild(scopeList);
  scopeField.appendChild(
    el("p", t("brokerApiScopesHint"), { class: "muted small" })
  );
  form.appendChild(scopeField);

  const expiresInput = input("date", "");
  expiresInput.min = localDateString();
  form.appendChild(field(t("brokerApiExpiresAt"), expiresInput));
  form.appendChild(
    el("p", t("brokerApiExpiresHint"), { class: "muted small" })
  );

  const hideToggle = checkboxToggle(t("brokerApiHidePrices"), false);
  hideToggle.title = t("brokerApiHidePricesHint");
  const hideField = el("div", null, { class: "field" });
  hideField.appendChild(hideToggle);
  form.appendChild(hideField);

  const submit = el("button", t("brokerApiIssue"), { type: "submit" });
  form.appendChild(submit);

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    submit.disabled = true;
    try {
      const scopes = scopeToggles
        .filter((s) => s.input.checked)
        .map((s) => s.scope);
      const data = await api(`/brokers/${brokerId}/api-keys`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          brokerApiKeyPayload({
            label: labelInput.value,
            scopes,
            expiresAt: expiresInput.rejected ? "" : expiresInput.value,
            hidePrices: hideToggle.input.checked,
          })
        ),
      });
      if (typeof onIssued === "function") {
        await onIssued((data && data.apiKey) || null);
      }
    } catch (err) {
      toast(err.message, "error");
    } finally {
      submit.disabled = false;
    }
  });
  return form;
}

// The "edit this key" form. The plaintext never changes - an existing key
// keeps working - what can change is what it grants (its scopes), its label,
// its expiry and whether it sees prices. The scopes start ticked exactly as the
// key has them now; unticking one takes that permission away on the very next
// request. A key with no permission left is refused here: it should be revoked
// or deleted instead.
function brokerApiKeyEditForm(brokerId, key, onSaved, onCancel) {
  const current = brokerApiScopes(key);
  const form = el("form", null, { class: "api-key-form api-key-edit" });
  const labelInput = input(
    "text",
    key.Label || "",
    t("brokerApiKeyLabelPlaceholder")
  );
  form.appendChild(field(t("brokerApiKeyLabel"), labelInput));

  const scopeField = el("div", null, { class: "field" });
  scopeField.appendChild(el("label", t("brokerApiKeyScopes")));
  const scopeList = el("div", null, { class: "api-scope-list" });
  const scopeToggles = BROKER_API_SCOPES.map((scope) => {
    const toggle = checkboxToggle(scope, current.includes(scope));
    toggle.classList.add("api-scope");
    scopeList.appendChild(toggle);
    return { scope, input: toggle.input };
  });
  scopeField.appendChild(scopeList);
  scopeField.appendChild(
    el("p", t("brokerApiEditScopesHint"), { class: "muted small" })
  );
  form.appendChild(scopeField);

  const expiresInput = input("date", brokerApiExpiryDate(key.ExpiresAt));
  form.appendChild(field(t("brokerApiExpiresAt"), expiresInput));
  form.appendChild(
    el("p", t("brokerApiExpiresHint"), { class: "muted small" })
  );

  const hideToggle = checkboxToggle(
    t("brokerApiHidePrices"),
    Boolean(key.hidePrices || key.HidePrices)
  );
  hideToggle.title = t("brokerApiHidePricesHint");
  const hideField = el("div", null, { class: "field" });
  hideField.appendChild(hideToggle);
  form.appendChild(hideField);

  const actions = el("div", null, { class: "api-key-edit-actions" });
  const submit = el("button", t("brokerApiSave"), { type: "submit" });
  const cancel = el("button", t("confirmCancel"), {
    type: "button",
    class: "secondary",
  });
  cancel.addEventListener("click", () => {
    if (typeof onCancel === "function") onCancel();
  });
  actions.appendChild(submit);
  actions.appendChild(cancel);
  form.appendChild(actions);

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const scopes = scopeToggles
      .filter((s) => s.input.checked)
      .map((s) => s.scope);
    if (scopes.length === 0) {
      toast(t("brokerApiNoScopes"), "error");
      return;
    }
    // An unreadable date is refused instead of clearing the expiry silently.
    if (expiresInput.rejected) {
      toast(t("err.brokerApiExpires"), "error");
      return;
    }
    submit.disabled = true;
    try {
      const data = await api(`/brokers/${brokerId}/api-keys/${key.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          brokerApiKeyEditPayload({
            label: labelInput.value,
            scopes,
            expiresAt: expiresInput.value,
            hidePrices: hideToggle.input.checked,
          })
        ),
      });
      if (typeof onSaved === "function") {
        await onSaved((data && data.apiKey) || null);
      }
    } catch (err) {
      toast(err.message, "error");
    } finally {
      submit.disabled = false;
    }
  });
  return form;
}

// The "register an IP" form: address/CIDR, comment and - optionally - the one
// key the address is tied to ("all keys of this broker" leaves it out).
function brokerApiIpForm(brokerId, keys, onAdded) {
  const form = el("form", null, { class: "api-ip-form" });
  const cidrInput = input("text", "", "203.0.113.10/32");
  form.appendChild(field(t("brokerApiIpCidr"), cidrInput));
  const labelInput = input("text", "", t("brokerApiIpLabelPlaceholder"));
  form.appendChild(field(t("brokerApiIpLabel"), labelInput));

  const options = [{ label: t("brokerApiIpKeyAll"), value: "" }];
  for (const key of keys || []) {
    if (brokerApiStatus(key) !== "active") continue;
    options.push({
      label: `${brokerApiKeyLabel(key)} (${key.KeyPrefix || key.id})`,
      value: String(key.id),
    });
  }
  const keySelect = select(options, "");
  form.appendChild(field(t("brokerApiIpKey"), keySelect));

  const submit = el("button", t("brokerApiIpAdd"), { type: "submit" });
  form.appendChild(submit);

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    submit.disabled = true;
    try {
      await api(`/brokers/${brokerId}/api-ips`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          brokerApiIpPayload({
            cidr: cidrInput.value,
            label: labelInput.value,
            apiKeyId: keySelect.value,
          })
        ),
      });
      if (typeof onAdded === "function") await onAdded();
    } catch (err) {
      toast(err.message, "error");
    } finally {
      submit.disabled = false;
    }
  });
  return form;
}

// The audit trail (newest 100 requests and refusals), collapsed: it is for
// support, not for the everyday task.
function brokerApiEventsNode(events, eventsError) {
  const details = el("details", null, { class: "api-events" });
  details.appendChild(el("summary", t("brokerApiActivity")));
  details.appendChild(
    el("p", t("brokerApiActivityHint"), { class: "muted small" })
  );
  if (eventsError) {
    details.appendChild(el("p", eventsError, { class: "muted" }));
    return details;
  }
  if (!events || !events.length) {
    details.appendChild(
      el("p", t("brokerApiActivityEmpty"), { class: "muted" })
    );
    return details;
  }
  details.appendChild(
    renderTable(events, [
      {
        key: "CreatedAt",
        label: t("created"),
        format: (v) => formatDateTime(v),
      },
      { key: "EventType", label: t("brokerApiEvent") },
      {
        key: "Method",
        label: t("brokerApiRequest"),
        render: (_v, e) =>
          el("span", [e.Method, e.Path].filter(Boolean).join(" ") || "—"),
      },
      {
        key: "StatusCode",
        label: t("brokerApiStatus"),
        render: (_v, e) =>
          el(
            "span",
            e.StatusCode === null || e.StatusCode === undefined
              ? "—"
              : String(e.StatusCode)
          ),
      },
      { key: "Ip", label: t("brokerApiIp"), format: (v) => v || "—" },
      { key: "Detail", label: t("brokerApiDetail"), format: (v) => v || "—" },
    ])
  );
  return details;
}

// Modal for one broker's API access: its keys, the IP allowlist, the forms that
// add to either, and the recent audit trail. Admin-only, like the server routes
// it calls (Requests/BrokerApiKeys.js). The plaintext of a key exists only in
// this closure, right after the POST that created it.
async function brokerApiView(broker) {
  if (userRole !== "1") return;
  const brokerId = broker.id;
  const title = fmt(t("brokerApiTitle"), { name: broker.Name });
  const holder = el("div", null, { class: "api-manager" });

  let keys = [];
  let ips = [];
  let events = [];
  let eventsError = "";
  let loadError = "";
  // { key, label } of the key just issued, until the admin dismisses the box or
  // closes the modal. Never filled from the list endpoint: it only has hashes.
  let revealedKey = null;
  // The key whose edit form is open, or null. It is one of the list rows, so a
  // refresh keeps it in step (load() drops it when the key is gone or revoked).
  let editingKey = null;

  async function load() {
    loadError = "";
    eventsError = "";
    try {
      const data = await Promise.all([
        api(`/brokers/${brokerId}/api-keys`),
        api(`/brokers/${brokerId}/api-ips`),
        api(`/brokers/${brokerId}/api-events?limit=100`).catch((err) => {
          eventsError = err.message;
          return null;
        }),
      ]);
      keys = (data[0] && data[0].apiKeys) || [];
      ips = (data[1] && data[1].ips) || [];
      events = (data[2] && data[2].events) || [];
      // A key that was revoked or removed (here or in another window) can no
      // longer be edited, so its form closes with it; a live one is refreshed
      // to the row just loaded.
      if (editingKey) {
        const still = keys.find((k) => Number(k.id) === Number(editingKey.id));
        editingKey =
          still && brokerApiStatus(still) !== "revoked" ? still : null;
      }
    } catch (err) {
      loadError = err.message;
      keys = [];
      ips = [];
      events = [];
    }
  }

  async function refresh() {
    await load();
    render();
  }

  async function revokeKey(key) {
    const confirmed = await appConfirm(
      fmt(t("brokerApiRevokeKeyConfirm"), { key: brokerApiKeyLabel(key) }),
      { danger: true, confirmLabel: t("brokerApiRevoke") }
    );
    if (!confirmed) return;
    try {
      await api(`/brokers/${brokerId}/api-keys/${key.id}`, {
        method: "DELETE",
      });
      toast(t("brokerApiRevokedToast"), "success");
      await refresh();
    } catch (err) {
      toast(err.message, "error");
    }
  }

  // Delete a key for good (purge=1): the row is gone, so a revoked key does not
  // sit in the list forever. The key is refused at once, exactly like a revoke.
  async function deleteKey(key) {
    const confirmed = await appConfirm(
      fmt(t("brokerApiDeleteKeyConfirm"), { key: brokerApiKeyLabel(key) }),
      { danger: true, confirmLabel: t("brokerApiDelete") }
    );
    if (!confirmed) return;
    try {
      await api(`/brokers/${brokerId}/api-keys/${key.id}?purge=1`, {
        method: "DELETE",
      });
      toast(t("brokerApiDeletedToast"), "success");
      await refresh();
    } catch (err) {
      toast(err.message, "error");
    }
  }

  function editKey(key) {
    editingKey = key;
    render();
  }

  async function revokeIp(ip) {
    const confirmed = await appConfirm(
      fmt(t("brokerApiIpRevokeConfirm"), { cidr: ip.Cidr || "" }),
      { danger: true, confirmLabel: t("brokerApiRevoke") }
    );
    if (!confirmed) return;
    try {
      await api(`/brokers/${brokerId}/api-ips/${ip.id}`, {
        method: "DELETE",
      });
      toast(t("brokerApiIpRevokedToast"), "success");
      await refresh();
    } catch (err) {
      toast(err.message, "error");
    }
  }

  function render() {
    const children = [];

    const reveal = brokerApiRevealNode(revealedKey, () => {
      revealedKey = null;
      render();
    });
    if (reveal) children.push(reveal);

    children.push(
      el("p", t("brokerApiHint"), { class: "muted small api-hint" })
    );

    if (loadError) {
      const box = el("div", null, { class: "api-load-error" });
      box.appendChild(el("p", loadError, { class: "muted" }));
      const retry = el("button", t("brokerApiRetry"), {
        type: "button",
        class: "small secondary",
      });
      retry.addEventListener("click", () => {
        refresh().catch((err) => toast(err.message, "error"));
      });
      box.appendChild(retry);
      children.push(box);
      holder.replaceChildren(...children);
      return;
    }

    children.push(el("h3", `${t("brokerApiKeysList")} (${keys.length})`));
    children.push(
      keys.length
        ? brokerApiKeysTable(keys, {
            onEdit: editKey,
            onRevoke: revokeKey,
            onDelete: deleteKey,
          })
        : el("p", t("brokerApiNoKeys"), { class: "muted" })
    );

    // The edit form sits right under the keys table, between it and the issue
    // form, so it is obvious which key is being changed.
    let editBox = null;
    if (editingKey) {
      editBox = el("div", null, { class: "api-key-edit-box" });
      editBox.appendChild(
        el("h4", `${t("brokerApiEditTitle")} — ${brokerApiKeyLabel(editingKey)}`)
      );
      editBox.appendChild(
        el("p", t("brokerApiEditHint"), { class: "muted small api-hint" })
      );
      editBox.appendChild(
        brokerApiKeyEditForm(
          brokerId,
          editingKey,
          async () => {
            editingKey = null;
            toast(t("brokerApiEditSavedToast"), "success");
            await refresh();
          },
          () => {
            editingKey = null;
            render();
          }
        )
      );
      children.push(editBox);
    }

    children.push(el("h4", t("brokerApiNewKey")));
    children.push(
      brokerApiKeyForm(brokerId, async (created) => {
        if (created && created.key) {
          revealedKey = { key: created.key, label: created.label || "" };
        }
        toast(t("brokerApiKeyCreatedToast"), "success");
        await refresh();
        // The reveal box sits at the top of the modal, where the form was not.
        if (revealedKey) Modal.scrollTop = 0;
      })
    );

    children.push(el("h3", t("brokerApiIps")));
    children.push(
      el("p", t("brokerApiIpsHint"), { class: "muted small api-hint" })
    );
    children.push(
      ips.length
        ? brokerApiIpsTable(ips, keys, revokeIp)
        : el("p", t("brokerApiIpsEmpty"), { class: "muted" })
    );

    children.push(el("h4", t("brokerApiIpAdd")));
    children.push(
      brokerApiIpForm(brokerId, keys, async () => {
        toast(t("brokerApiIpAdded"), "success");
        await refresh();
      })
    );

    children.push(brokerApiEventsNode(events, eventsError));

    holder.replaceChildren(...children);
    if (editBox && typeof editBox.scrollIntoView === "function") {
      editBox.scrollIntoView({ block: "nearest" });
    }
  }

  await load();
  render();
  openModal(title, holder);
}

// ---------------------------------------------------------------------------
// Broker pricing sheet
// ---------------------------------------------------------------------------
// Every broker prices the same vehicle types in 15, 30 or 90 day terms (the
// same ones the add/edit policy forms price). The editor always shows that
// whole sheet: a broker with no saved prices yet - a newly added broker, or a
// sub-broker whose main broker has no list - still gets the grid so the admin
// can set the broker's actual prices, instead of the editor ending at "No data.".
const PRICING_VEHICLE_TYPES = ["Auto", "Motor", "Bus", "Trailer"];
const PRICING_DURATIONS = [15, 30, 90];

// Rows and columns of the pricing sheet for a broker: the standard vehicle
// types and terms plus any extra type or duration already saved for it, so an
// unusual legacy row is never hidden or dropped on save.
function brokerPricingGrid(pricing) {
  const saved = pricing && typeof pricing === "object" ? pricing : {};
  const types = new Set(PRICING_VEHICLE_TYPES);
  const durations = new Set(PRICING_DURATIONS);
  for (const type of Object.keys(saved)) {
    types.add(type);
    const row = saved[type];
    if (!row || typeof row !== "object") continue;
    for (const raw of Object.keys(row)) {
      const days = Number(raw);
      if (Number.isFinite(days) && days > 0) durations.add(days);
    }
  }
  return {
    types: Array.from(types).sort(),
    durations: Array.from(durations).sort((a, b) => a - b),
  };
}

async function brokerPricingEditor(broker) {
  // Only admins may view/edit a broker's pricing; workers have no access.
  if (userRole !== "1") return;
  try {
    // Fetch broker pricing from the server
    const data = await api(`/brokers/${broker.id}/pricing`);
    const pricing = data.pricing || {};
    const canEdit = userRole === "1";
    const modalTitle = `${t("pricing")} - ${broker.Name}`;

    // Build a table-like display for editing prices
    const container = el("div", null, { class: "pricing-editor" });

    // The whole sheet, even when the broker has no saved prices yet
    const { types: vehicleTypes, durations: durationArray } =
      brokerPricingGrid(pricing);

    // Create a form with input fields for each price
    const form = el("form");
    const priceInputs = {}; // Store references to price inputs

    // Create table header
    const table = el("table", null, { class: "pricing-table" });
    const thead = el("thead");
    const headerRow = el("tr");
    headerRow.appendChild(el("th", t("vehicleType")));
    durationArray.forEach((d) => {
      headerRow.appendChild(
        el("th", `${d} ${t("days")}`, { class: "text-center" })
      );
    });
    thead.appendChild(headerRow);
    table.appendChild(thead);

    const tbody = el("tbody");
    vehicleTypes.forEach((vehicleType) => {
      const row = el("tr");
      const typeCell = el("td", vehicleType);
      row.appendChild(typeCell);

      durationArray.forEach((duration) => {
        const rawPrice = (pricing[vehicleType] || {})[duration];
        const cell = el("td", null, { class: "text-center" });
        if (canEdit) {
          // A cell without a saved price stays empty (not 0) so a new broker's
          // sheet is filled in by hand instead of looking like a list of free
          // policies; a blank cell is not saved (see the submit handler).
          const hasPrice =
            rawPrice !== undefined && rawPrice !== null && rawPrice !== "";
          const inputField = input("number", hasPrice ? rawPrice : "", "0.00");
          inputField.step = "0.01";
          inputField.min = "0";
          priceInputs[`${vehicleType}_${duration}`] = inputField;
          cell.appendChild(inputField);
        } else {
          cell.textContent = rawPrice === undefined ? "-" : money(rawPrice);
        }
        row.appendChild(cell);
      });

      tbody.appendChild(row);
    });
    table.appendChild(tbody);
    form.appendChild(table);

    // Submit button
    const submitBtn = el("button", t("save"), { type: "submit" });
    if (canEdit) form.appendChild(submitBtn);

    // Handle form submission
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      submitBtn.disabled = true;

      try {
        // Collect the prices that were actually filled in. A blank cell means
        // "not offered" and is skipped, so saving a new broker's sheet never
        // writes a row of zeros for every type the broker does not sell.
        const updatedPricing = {};
        for (const vehicleType of vehicleTypes) {
          const prices = {};
          durationArray.forEach((duration) => {
            const key = `${vehicleType}_${duration}`;
            const text = String(priceInputs[key].value ?? "").trim();
            if (text === "") return;
            const price = Number(text);
            if (!Number.isFinite(price) || price < 0) return;
            prices[duration] = price;
          });
          if (Object.keys(prices).length > 0) {
            updatedPricing[vehicleType] = prices;
          }
        }

        // Send to server
        await api(`/brokers/${broker.id}/pricing`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ pricing: updatedPricing }),
        });

        toast(t("pricingUpdated"), "success");
        closeModal();
        brokersView();
      } catch (err) {
        toast(err.message, "error");
      } finally {
        submitBtn.disabled = false;
      }
    });

    container.appendChild(form);
    openModal(modalTitle, container);
  } catch (err) {
    toast(err.message, "error");
  }
}

// ---------------------------------------------------------------------------
// Insurance lookup result sorting
//
// The lookup table ("My insurances" for workers, "Insurances by date" for
// admins) is sorted in the browser: the whole result set is already loaded by
// the search, so clicking a column header re-orders it locally instead of
// querying the server again. The helpers below are pure (no DOM) so they can be
// exercised in Node.
// ---------------------------------------------------------------------------

// Sort state for the insurance lookup table: key is null (server order, newest
// first) or one of INSURANCE_SORT_KEYS; dir is "desc" (highest/newest first) or
// "asc" (lowest/oldest first).
let insuranceSort = { key: null, dir: "desc" };

// The columns of the lookup table that can be sorted by clicking their header.
const INSURANCE_SORT_KEYS = [
  "Price",
  "CreationDate",
  "Broker",
  "BrokerCode",
  "Author",
  "Annulled",
  "PaymentType",
  "Duration",
];

// Last search of each lookup tab (admins: "Insurances by date", workers:
// "Insurances"), keyed by the tab's title key. Switching tabs destroys the
// view, so the filters, results and sort are kept here and re-rendered when the
// tab is opened again - the user does not have to retype or re-run the search.
const insuranceSearchStates = new Map();

// Autocomplete data for the lookup filters (authors and broker names/codes).
// The dedicated /insurances/suggestions endpoint is preferred, but the lists
// must still work against an older server (or while it is unreachable), so the
// loader falls back to endpoints that already exist:
//   - /brokers          -> broker names + their IDs (roles 1 and 2),
//   - /admin/users      -> author usernames (admins only),
//   - the signed-in user and every search's own rows are merged in as well, so
//     workers gradually get their colleagues' names from the policies they see.
// The pool is shared by every lookup tab and one failed load is not cached, so
// opening the tab again retries the primary source.
const insuranceSuggestionAuthors = new Set();
const insuranceSuggestionBrokers = new Map(); // broker name -> code
let insuranceFilterSuggestionsRequest = null;
let insuranceFilterSuggestionsLoaded = false;

// Add authors/brokers to the shared pool. Returns true when anything new was
// learned, so the caller can refresh its dropdowns only when needed.
function mergeInsuranceSuggestions(authors, brokers) {
  let changed = false;
  for (const raw of Array.isArray(authors) ? authors : []) {
    const name = String(raw ?? "").trim();
    if (name && !insuranceSuggestionAuthors.has(name)) {
      insuranceSuggestionAuthors.add(name);
      changed = true;
    }
  }
  for (const raw of Array.isArray(brokers) ? brokers : []) {
    const name = String((raw && raw.Name) || "").trim();
    if (!name) continue;
    const code = String((raw && raw.Code) || "").trim();
    const previous = insuranceSuggestionBrokers.get(name);
    if (previous === undefined) {
      insuranceSuggestionBrokers.set(name, code);
      changed = true;
    } else if (!previous && code) {
      // The brokers table knows the ID of a name first seen on an old policy.
      insuranceSuggestionBrokers.set(name, code);
      changed = true;
    }
  }
  return changed;
}

// The current pool in the order the dropdowns show it.
function currentInsuranceSuggestions() {
  return {
    authors: Array.from(insuranceSuggestionAuthors).sort((a, b) =>
      a.localeCompare(b)
    ),
    brokers: Array.from(
      insuranceSuggestionBrokers,
      ([Name, Code]) => ({ Name, Code })
    ).sort((a, b) => a.Name.localeCompare(b.Name)),
  };
}

// Learn from the rows of a search the user just ran. This is what gives a
// worker author suggestions without an admin-only users endpoint.
function rememberInsuranceSuggestionsFromRows(rows) {
  const list = Array.isArray(rows) ? rows : [];
  return mergeInsuranceSuggestions(
    list.map((r) => r && r.Author),
    list.map((r) => ({ Name: r && r.Broker, Code: r && r.BrokerCode }))
  );
}

function loadInsuranceFilterSuggestions() {
  if (insuranceFilterSuggestionsLoaded) {
    return Promise.resolve(currentInsuranceSuggestions());
  }
  if (!insuranceFilterSuggestionsRequest) {
    insuranceFilterSuggestionsRequest = (async () => {
      let primaryLoaded = false;
      let fallbackLoaded = false;
      // Preferred source: the dedicated endpoint (authors + brokers, including
      // broker names that only survive on old policies).
      try {
        const data = await api("/insurances/suggestions");
        mergeInsuranceSuggestions(data && data.authors, data && data.brokers);
        primaryLoaded = true;
      } catch (err) {
        console.warn("Failed to load insurance filter suggestions:", err);
      }
      // Older server: brokers are available to both admins and workers.
      if (!primaryLoaded) {
        try {
          const data = await api("/brokers");
          mergeInsuranceSuggestions([], data && data.brokers);
          fallbackLoaded = true;
        } catch (err) {
          console.warn("Failed to load broker suggestions:", err);
        }
      }
      // Author names for admins, who may list every account (including the
      // soft-deleted ones whose policies still exist).
      if (!primaryLoaded && userRole === "1") {
        try {
          const data = await api("/admin/users?includeDeleted=1");
          mergeInsuranceSuggestions(
            [
              ...((data && data.users) || []).map((u) => u && u.Username),
              ...((data && data.deleted) || []).map((u) => u && u.Username),
            ],
            []
          );
          fallbackLoaded = true;
        } catch (err) {
          console.warn("Failed to load author suggestions:", err);
        }
      }
      // The signed-in user is always a valid author.
      if (typeof username === "string" && username) {
        mergeInsuranceSuggestions([username], []);
      }
      insuranceFilterSuggestionsLoaded = primaryLoaded || fallbackLoaded;
      return currentInsuranceSuggestions();
    })().finally(() => {
      insuranceFilterSuggestionsRequest = null;
    });
  }
  return insuranceFilterSuggestionsRequest;
}

// Unique id source for the visible autocomplete dropdowns.
let suggestionListSeq = 0;

// Comparable value of one cell: a number for price/status/duration, a timestamp
// for the creation date (parsed exactly like formatDateTime, so the order
// matches what is displayed) and text for broker/author/payment type. Empty or
// unparsable values become null and always sink to the bottom of the list.
function insuranceSortValue(item, key) {
  const raw = item ? item[key] : null;
  if (raw === undefined || raw === null || String(raw).trim() === "") {
    return null;
  }
  if (key === "Price" || key === "Annulled" || key === "Duration") {
    const n = Number(raw);
    return Number.isFinite(n) ? n : null;
  }
  if (key === "CreationDate") {
    let d;
    if (raw instanceof Date) {
      d = raw;
    } else {
      const s = String(raw).trim();
      const m = s.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})/);
      d = m
        ? new Date(
            Number(m[1]),
            Number(m[2]) - 1,
            Number(m[3]),
            Number(m[4]),
            Number(m[5])
          )
        : new Date(s);
    }
    const ms = d ? d.getTime() : NaN;
    return Number.isFinite(ms) ? ms : null;
  }
  return String(raw);
}

// Order two extracted values: numbers numerically, text alphabetically
// (case-insensitive, and "2" before "10" thanks to the numeric option).
function compareInsuranceValues(a, b) {
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (typeof a === "string" && typeof b === "string") {
    return a.localeCompare(b, undefined, {
      numeric: true,
      sensitivity: "base",
    });
  }
  return a < b ? -1 : a > b ? 1 : 0;
}

// Sorted copy of `rows`. They are returned untouched (in the fetched order)
// when no sort key is active. Array.prototype.sort is stable, so equal values
// keep the server order (newest first).
function sortInsuranceRows(rows, key, dir) {
  const list = Array.isArray(rows) ? [...rows] : [];
  if (!INSURANCE_SORT_KEYS.includes(key)) return list;
  const d = dir === "asc" ? 1 : -1;
  return list.sort((a, b) => {
    const va = insuranceSortValue(a, key);
    const vb = insuranceSortValue(b, key);
    // Blank cells stay at the bottom in both directions.
    if (va === null || vb === null) {
      if (va === null && vb === null) return 0;
      return va === null ? 1 : -1;
    }
    return d * compareInsuranceValues(va, vb);
  });
}

// Status shown for a policy in the lookup table / export. A deleted policy
// (only visible to admins searching with "Include deleted") says so, along
// with who deleted it when the server recorded that.
function insuranceStatusLabel(item) {
  if (!item) return "";
  if (item.Deleted) {
    const by = item.DeletedBy ? ` (${item.DeletedBy})` : "";
    return `${t("deleted")}${by}`;
  }
  if (!item.Annulled) {
    // An employee's annulment is only a REQUEST: the policy stays active until
    // an admin decides its tax and fault in the Annulled tab.
    return Number(item.AnnulPending) === 1
      ? `${t("annulled")} · ${t("annulled.pendingShort")}`
      : "";
  }
  return `${t("annulled")}${annulPayerSuffix(item.AnnulReason)}`;
}

// Row tint for a policy in a table. Annulled rows are tinted by who was at
// fault (worker / broker / no fault); unknown/legacy reasons fall back to a
// plain annulled tint. A policy whose annulment still waits for the admin's
// decision gets its own (amber) tint: it is not annulled yet.
function annulledRowClass(item) {
  if (!item) return "";
  if (!item.Annulled) {
    return Number(item.AnnulPending) === 1 ? "row-annul-pending" : "";
  }
  const payer = annulPayerKey(item.AnnulReason);
  return payer ? `row-annulled-${payer}` : "row-annulled";
}

// ---------------------------------------------------------------------------
// Broker name matching (script-insensitive)
// ---------------------------------------------------------------------------

// Bulgarian Cyrillic → Latin transliteration so the broker lookup is insensitive
// to the Cyrillic/Latin script difference: "Lesovo" finds the walk-in policies
// stored under "ГКПП Лесово", and "kap andreevo" finds "ГКПП Капитан Андреево".
// Mirrors the server-side match in InsuranceServer/Requests/TierEndpoints.js.
const BROKER_CYR_TO_LAT = {
  а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ж: "zh", з: "z",
  и: "i", й: "y", к: "k", л: "l", м: "m", н: "n", о: "o", п: "p",
  р: "r", с: "s", т: "t", у: "u", ф: "f", х: "h", ц: "ts", ч: "ch",
  ш: "sh", щ: "sht", ъ: "a", ь: "y", ю: "yu", я: "ya",
};
function transliterateBrokerName(value) {
  return String(value == null ? "" : value)
    .toLowerCase()
    .replace(/[а-я]/g, (ch) => BROKER_CYR_TO_LAT[ch] || ch);
}
function brokerNameMatches(storedBroker, query) {
  const haystack = transliterateBrokerName(storedBroker);
  const words = transliterateBrokerName(query).split(/\s+/).filter(Boolean);
  if (!words.length) return false;
  let from = 0;
  for (const word of words) {
    const idx = haystack.indexOf(word, from);
    if (idx === -1) return false;
    from = idx + word.length;
  }
  return true;
}

// Whether a row stays visible for a header filter (the brokers table's Name
// column, the users table's Username column). An empty filter shows every row;
// otherwise every typed word must match the row's own text (script- and
// case-insensitive, see brokerNameMatches).
function rowMatchesHeaderFilter(value, query) {
  const text = String(query === undefined || query === null ? "" : query).trim();
  if (!text) return true;
  return brokerNameMatches(value, text);
}

// The lookup's Broker field accepts the broker's ID ("2.1") as well, so the ID
// shown next to a name in the suggestions can be typed directly. Codes are
// compared as case-insensitive substrings, exactly like the server matches
// them, and an empty query matches nothing (the name match already handled the
// empty-filter case).
function brokerCodeMatchesQuery(code, query) {
  const text = String(query === undefined || query === null ? "" : query)
    .trim()
    .toLowerCase();
  if (!text) return false;
  return String(code === undefined || code === null ? "" : code)
    .toLowerCase()
    .includes(text);
}

// A small visible autocomplete dropdown for a text input. Native <datalist>
// suggestions are easy to miss (they only appear while typing and cannot be
// opened programmatically), so the lookup filters use this instead:
//   - clicking or focusing the field shows the current suggestions at once,
//   - typing filters them (the caller decides how),
//   - clicking or Enter selects one, ArrowUp/Down move, Escape closes.
// `getItems` returns [{ value, hint? }] from the current suggestion pool, so
// names learned later (a search, the async loader) are used automatically.
function attachAutocomplete(inputNode, getItems, matches) {
  const fieldWrap = inputNode.closest(".field") || inputNode.parentNode;
  if (!fieldWrap) return { refresh() {} };
  fieldWrap.classList.add("autocomplete-field");
  const listId = `autocomplete-list-${++suggestionListSeq}`;
  const list = el("div", null, {
    class: "autocomplete-list hidden",
    id: listId,
    role: "listbox",
  });
  fieldWrap.appendChild(list);
  inputNode.setAttribute("autocomplete", "off");
  inputNode.setAttribute("aria-autocomplete", "list");
  inputNode.setAttribute("aria-controls", listId);
  inputNode.setAttribute("aria-expanded", "false");

  let items = [];
  let active = -1;

  function close() {
    list.classList.add("hidden");
    inputNode.setAttribute("aria-expanded", "false");
    inputNode.removeAttribute("aria-activedescendant");
    active = -1;
  }

  function open() {
    const query = String(inputNode.value || "").trim();
    items = (getItems() || [])
      .filter((item) => item && matches(item, query))
      .slice(0, 12);
    if (!items.length) {
      close();
      return;
    }
    active = -1;
    list.replaceChildren(
      ...items.map((item, index) => {
        const option = el("div", null, {
          class: "autocomplete-option",
          role: "option",
          id: `${listId}-${index}`,
        });
        option.appendChild(
          el("span", item.value, { class: "autocomplete-value" })
        );
        if (item.hint) {
          option.appendChild(
            el("span", item.hint, { class: "autocomplete-hint" })
          );
        }
        option.addEventListener("mousedown", (e) => {
          // Keep the focus in the input; a click would blur it first and the
          // blur timer would close the list before the selection was handled.
          e.preventDefault();
          pick(index);
        });
        return option;
      })
    );
    list.classList.remove("hidden");
    inputNode.setAttribute("aria-expanded", "true");
  }

  function pick(index) {
    const item = items[index];
    if (!item) return;
    inputNode.value = item.value;
    // Tell the rest of the view (persistence, filters) that the value changed.
    inputNode.dispatchEvent(new Event("input", { bubbles: true }));
    close();
  }

  function highlight(index) {
    if (!items.length) return;
    active = (index + items.length) % items.length;
    Array.from(list.children).forEach((node, i) =>
      node.classList.toggle("active", i === active)
    );
    inputNode.setAttribute(
      "aria-activedescendant",
      `${listId}-${active}`
    );
  }

  inputNode.addEventListener("focus", open);
  inputNode.addEventListener("click", open);
  inputNode.addEventListener("input", open);
  inputNode.addEventListener("blur", () => setTimeout(close, 120));
  inputNode.addEventListener("keydown", (e) => {
    if (list.classList.contains("hidden")) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      highlight(active + 1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      highlight(active - 1);
    } else if (e.key === "Enter" && active >= 0) {
      // Select the highlighted suggestion instead of running the search.
      e.preventDefault();
      e.stopImmediatePropagation();
      pick(active);
    } else if (e.key === "Escape") {
      e.preventDefault();
      close();
    }
  });

  return {
    refresh() {
      // Re-open (or fill while the input is focused) when names arrive later,
      // e.g. from the async loader or from a search the user just ran.
      if (
        !list.classList.contains("hidden") ||
        document.activeElement === inputNode
      ) {
        open();
      }
    },
    close,
  };
}

// Hide/show already-rendered table rows for a header filter. `rows` holds
// { name, row } entries in table order; returns how many rows stay visible. The
// rows are toggled in place (never rebuilt), so the header input keeps its
// value and the caret stays where the worker left it.
function applyHeaderFilterToRows(rows, query) {
  const list = Array.isArray(rows) ? rows : [];
  const text = String(query === undefined || query === null ? "" : query).trim();
  let shown = 0;
  for (const entry of list) {
    if (!entry || !entry.row) continue;
    const match = rowMatchesHeaderFilter(entry.name, text);
    entry.row.classList.toggle("table-filtered-out", !match);
    if (match) shown++;
  }
  return shown;
}


// The date filters of the insurance search, as [key, value] query parameters.
// The screen has two date pickers: with both filled they scope a period, with
// only the first they keep the old single-day search, and with only the second
// they mean "everything up to that day". Kept here so the rule can be tested
// without a DOM (see test/client/insuranceDateRange.test.cjs).
function insuranceDateFilterParams(date, dateTo) {
  const from = String(date || "").trim();
  const to = String(dateTo || "").trim();
  if (from && to) {
    return [
      ["dateFrom", from],
      ["dateTo", to],
    ];
  }
  if (from) return [["date", from]];
  if (to) return [["dateTo", to]];
  return [];
}

async function adminInsurancesByDate(defaultAuthor = "", titleKey = "nav.insurancesByDate") {
  // Admin/worker filtered list: GET /insurances?author=&date=&dateTo=&policyNumber=&blancNumber=&carNumber=&broker=&kind=&annulled=&payment=
  // All fields are optional, but at least one must be filled in to search. Any
  // single criteria (or any combination of them) can be used.
  // The date filters scope a period: a date on its own still means exactly that
  // day (as it always did), while filling in the second date ("To") searches the
  // whole inclusive period between the two. A "To" without a date means
  // everything up to that day.
  // The author field is intentionally empty by default so a search by, e.g.,
  // only a car number is not silently narrowed to the current user's own
  // records. Workers reach this view through the "Insurances" tab, which also
  // leaves the author field empty so they can find and edit any policy.
  // PolicyNumber/BlancNumber/CarNumber/Broker match partially (substring) on
  // the server, so a worker can search by a fragment of the number or a partly
  // typed broker name ("Euro" finds the "Euroins" policies). The broker field
  // also accepts the broker's ID ("2.1"): the suggestions show it next to the
  // name and the match covers it, so there is no separate ID input. Author and
  // Broker have autocomplete from the values already in the database.
  // The result table also lists the broker, its ID and the author of every
  // policy and can be sorted by price, creation date, broker, broker ID, author,
  // status and payment type by clicking the column headers (see the sorting
  // helpers above).
  //
  // The tab remembers its last search: switching to another tab and back
  // restores the filters, the results and the chosen sort (see
  // insuranceSearchStates). Clearing the form forgets it.
  const savedSearch = insuranceSearchStates.get(titleKey) || null;
  // Restore the sort the tab was left with.
  if (savedSearch && savedSearch.sort) {
    insuranceSort = { ...savedSearch.sort };
  }
  const initial = (key, fallback = "") =>
    savedSearch && savedSearch[key] !== undefined ? savedSearch[key] : fallback;

  const authorInput = input("text", initial("author", defaultAuthor));
  const brokerInput = input("text", initial("broker"));
  const dateInput = input("date", initial("date"));
  // The second end of the period. Left empty, the date above keeps its old
  // meaning (exactly that day); filled in, the two scope a whole period.
  const dateToInput = input("date", initial("dateTo"));
  const policyNumberInput = input("text", initial("policyNumber"));
  const blancNumberInput = input("text", initial("blancNumber"));
  const carNumberInput = input("text", initial("carNumber"));
  const paymentInput = select(
    [
      { label: "", value: "" },
      { label: t("payment.Cash"), value: "Cash" },
      { label: t("payment.Card"), value: "Card" },
      // Both walk-in channels at once (the server accepts the combination).
      { label: t("payment.cardCash"), value: "cash+card" },
      { label: t("payment.Broker"), value: "Broker" },
    ],
    initial("payment")
  );
  const annulledInput = input("checkbox");
  annulledInput.checked = Boolean(savedSearch && savedSearch.annulled);
  // Kind of policy (border insurance / medical insurance / civil liability).
  // The server filters on `?kind=`; an empty value means "any kind".
  const kindInput = select(
    [
      { label: "", value: "" },
      ...insuranceKinds.map((k) => ({
        label: policyKindLabel(k.value),
        value: String(k.value),
      })),
    ],
    initial("kind")
  );

  // Autocomplete for the free-text filters is attached after the inputs are
  // wrapped in their .field containers (see below): the dropdown is positioned
  // relative to that wrapper, which only exists once the form is built.

  const apply = el("button", t("load"));
  const clearBtn = el("button", t("clear"), {
    class: "secondary",
    type: "button",
  });
  const form = el("div", null, { class: "row filter-row" });
  form.appendChild(field(t("author"), authorInput));
  form.appendChild(field(t("broker"), brokerInput));
  form.appendChild(field(t("date"), dateInput));
  form.appendChild(field(t("dateTo"), dateToInput));
  form.appendChild(field(t("policyNumber"), policyNumberInput));
  form.appendChild(field(t("blankNo"), blancNumberInput));
  form.appendChild(field(t("carNumber"), carNumberInput));
  form.appendChild(field(t("add.kind"), kindInput));
  form.appendChild(field(t("payment"), paymentInput));
  // Checkboxes are the shared pill toggle (see checkboxToggle), so the caption
  // sits INSIDE the outlined pill like every other checkbox in the app instead
  // of above a bare round tick.
  form.appendChild(checkboxToggle(t("annulledFilter"), null, annulledInput));
  // Admins can also look up soft-deleted insurances (e.g. to check who deleted
  // a policy and when). Workers never get the option - the server ignores the
  // flag for them anyway.
  const isAdminSearch = userRole === "1";
  const includeDeletedInput = isAdminSearch ? input("checkbox") : null;
  if (includeDeletedInput) {
    includeDeletedInput.checked = Boolean(
      savedSearch && savedSearch.includeDeleted
    );
    form.appendChild(
      checkboxToggle(t("includeDeleted"), null, includeDeletedInput)
    );
  }
  // Attach the visible autocomplete dropdowns now that the inputs are inside
  // their .field wrappers.
  const authorAutocomplete = attachAutocomplete(
    authorInput,
    () =>
      currentInsuranceSuggestions().authors.map((name) => ({ value: name })),
    (item, query) =>
      !query || item.value.toLowerCase().includes(query.toLowerCase())
  );
  const brokerAutocomplete = attachAutocomplete(
    brokerInput,
    () =>
      currentInsuranceSuggestions().brokers.map((b) => ({
        value: b.Name,
        hint: b.Code ? `${t("brokerIdFilter")} ${b.Code}` : "",
      })),
    (item, query) =>
      rowMatchesHeaderFilter(item.value, query) ||
      !query ||
      String(item.hint || "")
        .toLowerCase()
        .includes(query.toLowerCase())
  );
  function refreshAutocompletes() {
    authorAutocomplete.refresh();
    brokerAutocomplete.refresh();
  }
  function closeAutocompletes() {
    authorAutocomplete.close();
    brokerAutocomplete.close();
  }
  loadInsuranceFilterSuggestions().then(refreshAutocompletes);
  // Exports exactly what the table shows (same rows, same order, same row
  // numbers) as an .xlsx file. Disabled until a search returns rows. Workers
  // get the same button; the broker prices they cannot see stay blank.
  const exportBtn = el("button", t("exportExcel"), {
    class: "secondary",
    type: "button",
  });
  exportBtn.disabled = true;
  form.appendChild(apply);
  form.appendChild(clearBtn);
  form.appendChild(el("div", null, { class: "spacer" }));
  form.appendChild(exportBtn);

  const result = el("div");

  // Live search feedback. The spinner makes a request visible even when it
  // finishes in milliseconds; the text then says whether anything came back or
  // whether the result is the same as the previous search. `aria-live` lets a
  // screen reader announce it as well.
  const searchStatus = el("div", null, {
    class: "search-status hidden",
    "aria-live": "polite",
  });
  const searchSpinner = el("span", null, {
    class: "search-spinner",
    "aria-hidden": "true",
  });
  const searchStatusText = el("span", null, { class: "search-status-text" });
  searchSpinner.hidden = true;
  searchStatus.appendChild(searchSpinner);
  searchStatus.appendChild(searchStatusText);

  function setSearchStatus(state, text) {
    searchStatus.classList.remove(
      "hidden",
      "is-searching",
      "is-done",
      "is-empty"
    );
    if (!state) {
      searchStatus.classList.add("hidden");
      searchSpinner.hidden = true;
      searchStatusText.textContent = "";
      return;
    }
    searchStatus.classList.add(`is-${state}`);
    searchSpinner.hidden = state !== "searching";
    searchStatusText.textContent = text || "";
    // Restart the short slide-in even when the line was already visible (a
    // second search), so every completed lookup is visibly acknowledged.
    if (text) {
      searchStatusText.classList.remove("search-status-text");
      void searchStatusText.offsetWidth;
      searchStatusText.classList.add("search-status-text");
    }
  }

  // Same idea for the results themselves: a brief fade/slide on every completed
  // search, including one that leaves the rows exactly as they were.
  function flashSearchResults() {
    result.classList.remove("search-result-flash");
    void result.offsetWidth;
    result.classList.add("search-result-flash");
  }

  // Rows of the last successful search, kept so clicking a column header can
  // re-sort and re-render them without asking the server again. They (and the
  // fact that a search was run) are restored when the tab is reopened.
  let lastRows =
    savedSearch && Array.isArray(savedSearch.rows) ? savedSearch.rows : [];
  let hasSearched = Boolean(
    savedSearch &&
      (savedSearch.searched ||
        (Array.isArray(savedSearch.rows) && savedSearch.rows.length > 0))
  );
  // True while a request is in flight: blocks a second search and keeps the
  // Load button disabled until the answer arrives.
  let searching = false;
  // Incremented by Clear so a reply that arrives after clearing is ignored
  // instead of re-filling the results the user just removed.
  let searchSeq = 0;

  // Snapshot of everything the tab should remember when it is left.
  function rememberSearch() {
    insuranceSearchStates.set(titleKey, {
      author: authorInput.value,
      broker: brokerInput.value,
      date: dateInput.value,
      dateTo: dateToInput.value,
      policyNumber: policyNumberInput.value,
      blancNumber: blancNumberInput.value,
      carNumber: carNumberInput.value,
      payment: paymentInput.value,
      kind: kindInput.value,
      annulled: annulledInput.checked,
      includeDeleted: Boolean(
        includeDeletedInput && includeDeletedInput.checked
      ),
      rows: lastRows,
      sort: { ...insuranceSort },
      searched: hasSearched,
    });
  }

  // Header extras for a sortable column: an arrow on the currently sorted
  // column plus the click handler. The first click on a column sorts
  // descending (highest/newest first), a second click on the same column flips
  // it to ascending — the same behaviour as the brokers table.
  const sortHeader = (key) => ({
    headerSuffix:
      insuranceSort.key !== key ? "" : insuranceSort.dir === "desc" ? "▼" : "▲",
    onHeaderClick: () => {
      insuranceSort = {
        key,
        dir:
          insuranceSort.key === key && insuranceSort.dir === "desc"
            ? "asc"
            : "desc",
      };
      renderResults();
    },
  });

  // Whether the current user may see the price of `item`. Admins always can;
  // workers see every walk-in (broker-less) price — the non-Turk / card-fee
  // fees apply to those and must stay visible — but never a broker (email)
  // price.
  function canSeePrice(item) {
    if (userRole === "1") return true;
    if (!item) return false;
    return (
      item.BrokerId === null ||
      item.BrokerId === undefined ||
      item.BrokerId === ""
    );
  }

  // Renders the current rows with the active sort applied. Sorting is done in
  // the browser (see sortInsuranceRows), so switching the order never re-runs
  // the search.
  function renderResults() {
    const sorted = sortInsuranceRows(
      lastRows,
      insuranceSort.key,
      insuranceSort.dir
    );
    // Row numbers follow the displayed (sorted) order: 1, 2, 3, …
    const rowNumbers = new Map(sorted.map((row, idx) => [row, idx + 1]));
    exportBtn.disabled = sorted.length === 0;
    result.replaceChildren(
      renderTable(
        sorted,
        [
          {
            key: "__rowNo",
            label: t("rowNo"),
            format: (_v, item) => rowNumbers.get(item),
          },
          { key: "BlancNumber", label: t("blankNo") },
          { key: "PolicyNumber", label: t("policyNumber") },
          { key: "CarNumber", label: t("carNumber") },
          // The product the policy is (border / medical / civil). A row written
          // before the Kind column existed is a border insurance (see
          // policyKindOf).
          {
            key: "Kind",
            label: t("add.kind"),
            format: (_v, item) => policyKindLabel(policyKindOf(item)),
            ...sortHeader("Kind"),
          },
          // The policy's term, in the same shift-log shorthand the Excel export
          // uses (15D / 1M / 3M), so a row and its exported sheet always agree.
          // A hollow insurance has no term at all, so its cell stays blank.
          {
            key: "Duration",
            label: t("add.duration"),
            format: (v, item) =>
              isHollowPolicy(item) ? "" : insuranceDurationLabel(v),
            ...sortHeader("Duration"),
          },
          {
            key: "Price",
            label: t("price"),
            // Admins always see the price. Workers see walk-in (broker-less)
            // prices but never a broker (email) price. For an active walk-in
            // card payment the +2 bank fee is shown on top so the worker knows
            // the total to charge (it is never stored). An annulled policy
            // shows the annulment tax (see insuranceExportPrice), never the
            // original sale price. A hollow insurance has no price: blank.
            format: (_v, item) =>
              isHollowPolicy(item)
                ? ""
                : canSeePrice(item)
                ? money(insuranceExportPrice(item))
                : "",
            ...sortHeader("Price"),
          },
          { key: "CurrencyType", label: t("currency") },
          {
            key: "PaymentType",
            label: t("payment"),
            format: paymentLabel,
            ...sortHeader("PaymentType"),
          },
          { key: "Broker", label: t("broker"), ...sortHeader("Broker") },
          // The broker's human-readable ID ("2.1"). A walk-in policy has no
          // BrokerId of its own, but the server still fills its ID from the
          // branch's broker record - the border crossings are registered as
          // brokers - so a policy issued at ГКПП Капитан Андреево shows 2.1 and
          // one from ГКПП Лесово shows 4.2. Branches that are not brokers (the
          // Harmanli office) have no ID and stay blank.
          { key: "BrokerCode", label: t("brokerIdFilter"), ...sortHeader("BrokerCode") },
          { key: "Author", label: t("author"), ...sortHeader("Author") },
          {
            key: "CreationDate",
            label: t("created"),
            format: (v) => formatDateTime(v),
            ...sortHeader("CreationDate"),
          },
          {
            key: "Annulled",
            label: t("status"),
            format: (_v, item) => insuranceStatusLabel(item),
            ...sortHeader("Annulled"),
          },
        ],
        // A deleted policy can no longer be edited, annulled or deleted (the
        // server rejects all three). Admin users get a "Restore" action instead
        // to bring it back; anyone else sees it read-only.
        (i) =>
          i.Deleted
            ? userRole === "1"
              ? [
                  {
                    label: t("restore"),
                    class: "",
                    onClick: () => restoreInsurance(i, () => runSearch()),
                  },
                ]
              : []
            : [
                {
                  label: t("edit"),
                  class: "",
                  // Re-run the search after a save (like annul/delete do here) so
                  // the corrected fields are re-read from the server. Admins get
                  // the author / broker dropdowns, whose lists are refreshed
                  // first (see openInsuranceEditorFor).
                  onClick: () => openInsuranceEditorFor(i, () => runSearch()),
                },
                ...(!i.Annulled && !Number(i.AnnulPending) && !isHollowPolicy(i)
                  ? [
                      {
                        label: t("annul"),
                        class: "danger",
                        onClick: () =>
                          openAnnulForm(i, (data) => {
                            // A worker only SENT the request, so the policy is
                            // not annulled yet - it waits in the admins' tab.
                            if (data && data.pending) i.AnnulPending = 1;
                            else i.Annulled = 1;
                            runSearch();
                          }),
                      },
                    ]
                  : []),
                // Deleting is an admin-only action (enforced server-side too). It
                // is the row's "X": it only appears while the row is hovered, so
                // it cannot be hit by accident.
                ...(userRole === "1"
                  ? [
                      {
                        label: t("deleteInsurance"),
                        class: "danger",
                        hover: true,
                        onClick: () => deleteInsurance(i, () => runSearch()),
                      },
                    ]
                  : []),
              ],
        (i) => (i.Deleted ? "row-deleted" : annulledRowClass(i)),
        // Edit and Annul stay invisible until the row is hovered (or one of its
        // buttons is reached with the keyboard), so a list that is read far more
        // often than it is acted on stays calm - see .row-hover-actions in
        // app.css. The delete "X" keeps its own, stricter hover-only rule.
        null,
        { revealActions: true }
      )
    );
    // The sum of the shown policies, right-aligned under the table and split
    // per currency (the rows can mix EUR and TRY). Each row contributes what
    // its Price cell shows: an active policy its price, an annulled policy its
    // annulment tax, so the total includes the tax kept from annulled rows. A
    // row whose price this user may not see contributes nothing, exactly like
    // its blank Price cell - a worker's total never reveals a broker (email)
    // price.
    if (sorted.length) {
      const totals = sumShownInsurancePrices(sorted, canSeePrice);
      const totalText = totals.length
        ? totals
            .map(({ currency, amount }) => `${money(amount)} ${currency}`)
            .join(" · ")
        : money(0);
      const totalRow = el("div", null, { class: "row insurance-total-row" });
      totalRow.appendChild(
        el("span", `${t("totalIncludingAnnulled")}: ${totalText}`, {
          class: "muted",
        })
      );
      result.appendChild(totalRow);
    }
    // Keep the tab's search state current for the next visit (also when a
    // header click changed only the sort).
    rememberSearch();
  }

  async function runSearch() {
    if (searching) return;
    const author = authorInput.value.trim();
    const broker = brokerInput.value.trim();
    const date = dateInput.value;
    const dateTo = dateToInput.value;
    const policyNumber = policyNumberInput.value.trim();
    const blancNumber = blancNumberInput.value.trim();
    const carNumber = carNumberInput.value.trim();
    const payment = paymentInput.value;
    const kind = String(kindInput.value || "").trim();
    const annulled = annulledInput.checked;

    if (
      !author &&
      !broker &&
      !date &&
      !dateTo &&
      !policyNumber &&
      !blancNumber &&
      !carNumber &&
      !payment &&
      !kind &&
      !annulled
    ) {
      toast(t("searchCriteriaRequired"), "error");
      return;
    }

    // A period that ends before it starts is a typo: say so instead of asking
    // the server for nothing.
    if (date && dateTo && dateTo < date) {
      toast(t("dateRangeOrder"), "error");
      return;
    }

    searching = true;
    const requestId = ++searchSeq;
    apply.disabled = true;
    const previousRows = lastRows;
    const wasSearched = hasSearched;
    const startedAt = Date.now();
    closeAutocompletes();
    setSearchStatus("searching", t("searching"));

    const params = new URLSearchParams();
    if (author) params.set("author", author);
    if (broker) params.set("broker", broker);
    // Two filled dates scope a period; a single one keeps the old behaviour
    // (?date= is exactly that day, ?dateTo= alone is "up to then").
    for (const [key, value] of insuranceDateFilterParams(date, dateTo)) {
      params.set(key, value);
    }
    if (policyNumber) params.set("policyNumber", policyNumber);
    if (blancNumber) params.set("blancNumber", blancNumber);
    if (carNumber) params.set("carNumber", carNumber);
    if (payment) params.set("payment", payment);
    if (kind) params.set("kind", kind);
    if (annulled) params.set("annulled", "1");
    if (includeDeletedInput && includeDeletedInput.checked) {
      params.set("includeDeleted", "1");
    }

    try {
      const data = await api(`/insurances?${params.toString()}`);
      // Keep the spinner on screen long enough to register even when the server
      // answers in a few milliseconds. The result flash then confirms that the
      // lookup finished.
      const remaining = 260 - (Date.now() - startedAt);
      if (remaining > 0) {
        await new Promise((resolve) => setTimeout(resolve, remaining));
      }
      // The user cleared the form while the request was running: drop this
      // answer so it cannot bring the results back.
      if (requestId !== searchSeq) return;
      let rows = data.insurances || [];
      // The server matches the broker name (and its ID) itself, script-
      // insensitively. This extra pass only matters while the deployed server
      // still predates that, so the Broker field keeps working right after a
      // client update; once the server filters too, every returned row already
      // matches and the pass is a no-op. It uses the same transliteration-aware
      // name match and the same case-insensitive ID substring.
      if (broker) {
        rows = rows.filter(
          (r) =>
            brokerNameMatches(r.Broker, broker) ||
            brokerCodeMatchesQuery(r.BrokerCode, broker)
        );
      }
      // The rows themselves are the best autocomplete source: every author and
      // broker the user can see is added to the shared pool (this is how a
      // worker gets colleagues' names without the admin-only users endpoint).
      rememberInsuranceSuggestionsFromRows(rows);
      refreshAutocompletes();
      // Keep the rows so the column headers can re-sort them locally.
      const unchanged =
        wasSearched && JSON.stringify(previousRows) === JSON.stringify(rows);
      lastRows = rows;
      hasSearched = true;
      renderResults();
      // A short fade/slide confirms the search even when the rows match the
      // previous ones; the status line says which of the three cases happened.
      flashSearchResults();
      if (!rows.length) {
        setSearchStatus("empty", t("searchNoResults"));
      } else if (unchanged) {
        setSearchStatus("done", t("searchUnchanged"));
      } else {
        setSearchStatus("done", fmt(t("searchFound"), { n: rows.length }));
      }
    } catch (err) {
      toast(err.message, "error");
      setSearchStatus(null);
    } finally {
      searching = false;
      apply.disabled = false;
    }
  }

  apply.addEventListener("click", runSearch);
  // Pressing Enter in any filter field triggers the search too.
  [
    authorInput,
    brokerInput,
    dateInput,
    policyNumberInput,
    blancNumberInput,
    carNumberInput,
  ].forEach((inp) => {
    inp.addEventListener("keydown", (e) => {
      if (e.defaultPrevented) return;
      if (e.key === "Enter") {
        e.preventDefault();
        runSearch();
      }
    });
  });
  // Keep the form's current values even when the user leaves without pressing
  // Load, so returning to the tab shows exactly what was being typed.
  [
    authorInput,
    brokerInput,
    dateInput,
    dateToInput,
    policyNumberInput,
    blancNumberInput,
    carNumberInput,
  ].forEach((inp) => inp.addEventListener("input", rememberSearch));
  paymentInput.addEventListener("change", rememberSearch);
  kindInput.addEventListener("change", rememberSearch);
  annulledInput.addEventListener("change", rememberSearch);
  if (includeDeletedInput) {
    includeDeletedInput.addEventListener("change", rememberSearch);
  }
  clearBtn.addEventListener("click", () => {
    authorInput.value = "";
    brokerInput.value = "";
    dateInput.value = "";
    dateToInput.value = "";
    policyNumberInput.value = "";
    blancNumberInput.value = "";
    carNumberInput.value = "";
    paymentInput.value = "";
    kindInput.value = "";
    annulledInput.checked = false;
    if (includeDeletedInput) includeDeletedInput.checked = false;
    // Clearing drops the results, so the sort order is reset with them: the
    // next search starts in the default (server) order again. The tab is
    // forgotten too, so returning to it later shows a fresh form.
    lastRows = [];
    hasSearched = false;
    searchSeq++;
    insuranceSort = { key: null, dir: "desc" };
    insuranceSearchStates.delete(titleKey);
    exportBtn.disabled = true;
    setSearchStatus(null);
    closeAutocompletes();
    result.replaceChildren();
  });
  exportBtn.addEventListener("click", () => {
    const sorted = sortInsuranceRows(
      lastRows,
      insuranceSort.key,
      insuranceSort.dir
    );
    if (!sorted.length) {
      toast(t("noData"), "error");
      return;
    }
    try {
      // The file is named after the period that was searched.
      const stamp =
        dateInput.value && dateToInput.value
          ? `${dateInput.value}_${dateToInput.value}`
          : dateInput.value || dateToInput.value;
      downloadInsurancesXlsx(sorted, stamp, canSeePrice);
    } catch (err) {
      toast(`${t("exportFailed")}: ${err.message}`, "error");
    }
  });

  Content.replaceChildren(
    el("h2", t(titleKey)),
    form,
    searchStatus,
    result
  );
  // Re-render the search the tab was left with (filters are already in the
  // form): its rows, order and total come back without another request.
  if (hasSearched) renderResults();
}

// Shorthand for a stored duration (in days) used in the Excel export:
// 15 -> "15D", 30 -> "1M", 90 -> "3M". Any other value (e.g. a legacy 365)
// is exported as-is so no information is dropped; empty becomes a blank cell.
function insuranceDurationLabel(duration) {
  if (duration === undefined || duration === null || duration === "") return "";
  const days = Number(duration);
  if (Number.isFinite(days)) {
    if (days === 15) return "15D";
    if (days === 30) return "1M";
    if (days === 90) return "3M";
  }
  return String(duration);
}

// ---------------------------------------------------------------------------
// Insurance lookup -> Excel export
//
// Columns mirror the result table (row number included). Prices are written
// as real numbers (0.00 format) and creation dates as real Excel date/times,
// so the sheet can be summed, filtered and sorted in Excel.
//
// `canSeePrice` (optional) is the caller's price-visibility predicate: admins
// omit it and export every price, workers pass the same predicate the table
// uses so broker (email) prices they must not see become blank cells.
// ---------------------------------------------------------------------------
function insuranceExportSheet(rows, canSeePrice) {
  const columns = [
    { label: t("rowNo"), width: 6 },
    { label: t("blankNo"), width: 14 },
    { label: t("policyNumber"), width: 18 },
    { label: t("carNumber"), width: 14 },
    { label: t("add.kind"), width: 22 },
    { label: t("add.duration"), width: 9 },
    { label: t("price"), width: 10 },
    { label: t("currency"), width: 9 },
    { label: t("payment"), width: 14 },
    { label: t("broker"), width: 20 },
    { label: t("brokerIdFilter"), width: 8 },
    { label: t("author"), width: 14 },
    { label: t("created"), width: 17 },
    { label: t("status"), width: 12 },
  ];
  const text = (v) => (v === undefined || v === null ? "" : String(v));
  const body = (rows || []).map((r, idx) => {
    const price = insuranceExportPrice(r);
    const showPrice = !canSeePrice || canSeePrice(r);
    // Same parsing as the display/sort (local wall-clock time).
    const ms = insuranceSortValue(r, "CreationDate");
    const serial = ms === null ? null : xlsxDateSerial(new Date(ms));
    return [
      idx + 1,
      text(r.BlancNumber),
      text(r.PolicyNumber),
      text(r.CarNumber),
      policyKindLabel(policyKindOf(r)),
      // A hollow insurance has no term and no price: those cells stay blank, as
      // they are in the table.
      isHollowPolicy(r) ? "" : insuranceDurationLabel(r.Duration),
      showPrice && !isHollowPolicy(r) && Number.isFinite(price)
        ? { value: price, style: "money" }
        : "",
      text(r.CurrencyType),
      paymentLabel(r.PaymentType),
      text(r.Broker),
      text(r.BrokerCode),
      text(r.Author),
      serial !== null
        ? { value: serial, style: "date" }
        : text(r.CreationDate),
      insuranceStatusLabel(r),
    ];
  });
  return { columns, rows: body };
}

function downloadInsurancesXlsx(rows, date, canSeePrice) {
  const sheet = insuranceExportSheet(rows, canSeePrice);
  const bytes = buildXlsxFile({
    sheetName: t("nav.insurances"),
    columns: sheet.columns,
    rows: sheet.rows,
  });
  const now = new Date();
  const p = (n) => String(n).padStart(2, "0");
  const stamp =
    date ||
    `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
  const blob = new Blob([bytes], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  const url = URL.createObjectURL(blob);
  const a = el("a", "download");
  a.href = url;
  a.download = `insurances_${stamp}.xlsx`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

// ---------------------------------------------------------------------------
// Reconcile daily report (admin)
//
// Reads an Excel (.xlsx/.xlsm/...) daily report and compares each row with the insurance table:
//   [НОМЕР НА ПОЛИЦА] / [№ ПОЛИЦА] / [Policy number] -> PolicyNumber
//   [НОМЕР НА СТИКЕР] / [№ БЛАНКА] / [Blanc Number]  -> BlancNumber
//   [ВАЛИДЕН ОТ] / [ДАТА]                           -> StartDate
//   [ВАЛИДЕН ДО] / [СРОК]                           -> StartDate + Duration (days)
//   [ДКН] / [Car number] / [Plate number]           -> CarNumber
//   [GF_VEHICLE_TYPE] / [Vehicle type]              -> Otomobil (A = automobile, B = motor, C = bus / truck)
//   [СРОК] / [SROK] / [Duration]                    -> Duration (15D = 15 days, 3M = 3 months)
//   [ЦЕНА] / [Price] / [ТАРИФА] / [Tarifa] / [ЗАСТРАХОВАТЕЛНА ПРЕМИЯ]
//                                                    -> Price (amount only - the currency type is not compared)
// (English is accepted for the policy / sticker / car / duration / price
// columns; see the full list in RECON_COLUMNS, reconcile-core.js. The broker
// portal's "Export Excel" file - a real .xlsx with the same columns in en/bg/tr
// and its StartDate under "Valid from" - is read the same way, and the total /
// per-price breakdown it prints below the list are skipped as summary rows.)
//
// Two report layouts are supported, since daily reports in the field use a
// shorter header set than the one originally designed here:
//   - Full layout: explicit "ВАЛИДЕН ОТ" / "ВАЛИДЕН ДО" date columns.
//   - Shift-log layout (e.g. "FINANSOV OTCHET" files): a single "ДАТА" column
//     plus a "СРОК" (term) column holding a shorthand like "15D"/"1M"/"3M",
//     from which the valid-until date is derived.
//
// Duration, price and vehicle type are compared when the report has their
// column; a file without them still reconciles the rest (the missing field is
// reported as not compared instead of flagging every row). A missing term column is the one
// exception: while the duration field is ticked, its value is read from the days
// between ВАЛИДЕН ОТ and ВАЛИДЕН ДО (reconRowTermDays), so the portal's full
// layout - which prints no СРОК column at all - still has its terms checked. One
// day either way is the same term, because the reports print the last valid day.
//
// The columns the file must contain follow the compare buttons: only a field
// whose button is ticked is required, so unticking a field lets a report that
// does not print its column reconcile the remaining ones (reconRequiredColumns
// in reconcile-core.js).
//
// The report is checked against one day or a range of days (two date inputs)
// and, when a broker name is typed, only against that broker's insurances; an
// empty broker checks every insurer.
//
// The pure helpers used here (RECON_COLUMNS, RECON_TERM_COLUMN,
// reconFindColumns, reconParseFileRows, reconCompareRow, reconDbValues, and the
// recon* normalisation/date helpers) live in reconcile-core.js, loaded before
// this file so they can be unit-tested in Node without the DOM.
//
// `options`:
//   creationFrom / creationTo - the day (or range of days) the report covers.
//     Insurances created in it that no file row matched are listed as missing
//     from the file. The row's creation date is what the range is checked
//     against (see reconInsuranceDay in reconcile-core.js), so a policy whose
//     validity starts in a later month still belongs to the period it was
//     entered in. Clearing both dates switches that check off.
//   broker - only the policies of this broker are checked. The name is matched
//     like the lookup's Broker field: partially and insensitive to the
//     Cyrillic/Latin script of the stored name (brokerNameMatches). Empty
//     means every broker.
//   compareFields - which columns are compared (see RECON_COMPARE_FIELDS).
//     Only the ticked fields are required in the file; an unticked one may be
//     missing from the report entirely.
// ---------------------------------------------------------------------------

async function reconcileReport(rows, options) {
  const { creationFrom, creationTo, broker, compareFields } = options || {};
  const cols = reconFindColumns(rows, compareFields);
  if (cols.missing.length) {
    throw new Error(
      `${t("reconcile.columnsNotFound")}: ${cols.missing
        .map((c) => `[${c.header}]`)
        .join(", ")}`
    );
  }
  const fileRows = reconParseFileRows(rows, cols.headerRow, cols.index);
  // The columns this file actually has. The optional ones (duration, price)
  // are not compared when the report does not print them - except the duration,
  // which is read from the two date columns when the report has no term column
  // (reconFileFields / reconRowTermDays).
  const fileFields = reconFileFields(cols.index);

  // Which fields the user wants checked. Everything is compared unless some
  // fields were switched off in the toggle row (the choice is stored in
  // localStorage).
  const compared = reconParseCompareFields(compareFields);

  const data = await api("/admin/insurances");
  let insurances = data.insurances || [];

  // A typed broker narrows the whole reconciliation - both the rows the file
  // is matched against and the "missing from file" list - to that broker's
  // policies. The server stores the broker's name on each policy, including
  // the walk-in (branch) ones, so the same name match as the lookup is enough.
  const brokerQuery = String(broker ?? "").trim();
  if (brokerQuery) {
    insurances = insurances.filter((ins) =>
      brokerNameMatches(ins.Broker, brokerQuery)
    );
  }

  const byPolicy = new Map();
  const byBlank = new Map();
  const addTo = (map, key, ins) => {
    if (!key) return;
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(ins);
  };
  for (const ins of insurances) {
    addTo(byPolicy, reconNormPolicy(ins.PolicyNumber), ins);
    addTo(byBlank, reconNormId(ins.BlancNumber), ins);
  }

  const matchedInsurances = new Set();
  const missingFromDb = [];
  const mismatches = [];
  let matched = 0;

  for (const fileRow of fileRows) {
    const candidates = new Set([
      ...(byPolicy.get(reconNormPolicy(fileRow.policy)) || []),
      ...(byBlank.get(reconNormId(fileRow.blank)) || []),
    ]);

    if (candidates.size === 0) {
      missingFromDb.push(fileRow);
      continue;
    }

    let best = null;
    for (const ins of candidates) {
      const cmp = reconCompareRow(fileRow, ins, compared, fileFields);
      if (!best || cmp.count < best.cmp.count) best = { ins, cmp };
    }
    matchedInsurances.add(best.ins);
    if (best.cmp.count === 0) matched++;
    // The matched policy travels with the mismatch, so the results screen can
    // offer its hover "Edit insurance": correcting the policy is what makes the
    // next run of the report agree (the file is not editable).
    else mismatches.push({ rowNo: fileRow.rowNo, ...best.cmp.fields, insurance: best.ins });
  }

  // Insurances that should have appeared in the report but did not: created in
  // the chosen day/range and never matched by a file row. The range follows the
  // row's CREATION date only - the policy's "ВАЛИДЕН ОТ" is not used, so an
  // advance sale (entered now, valid from a later month) is part of this period.
  // An empty range matches nothing, so the list stays empty and the check is
  // skipped.
  const range = reconDateRange(creationFrom, creationTo);
  const missingFromFile = insurances.filter(
    (ins) => !matchedInsurances.has(ins) && reconInsuranceInRange(ins, range)
  );

  return {
    fileRowCount: fileRows.length,
    matched,
    missingFromDb,
    missingFromFile,
    mismatches,
    // The range and broker actually used (a reversed pair is reported in the
    // order it was applied), so the tab can put them back into its fields.
    creationFrom: range.from,
    creationTo: range.to,
    broker: brokerQuery,
    // Kept with the result so the screen can say what was not checked (and
    // dim those columns) even when the report is restored from the cache.
    compareFields: compared,
    // Same, for the columns the file did not have at all.
    fileFields,
  };
}

// ---------------------------------------------------------------------------
// Sorting the reconcile result tables
//
// Only four columns are sortable - the duration, the starting (valid-from)
// date, the blanc and the policy number - the fields an operator scans by eye.
// The file row number, valid-until, car and price keep the report's own order.
//
// The sort state lives outside the render, so switching to another tab and
// back (the report is restored from the cache and its tables rebuilt) keeps
// the order the user left, the same way the Current cash tables do
// (cashTableSort).
const reconTableSort = {
  missingDb: { key: null, dir: "desc" },
  missingFile: { key: null, dir: "desc" },
  mismatches: { key: null, dir: "desc" },
};
const RECON_SORTABLE_FIELDS = ["policy", "blank", "from", "duration"];

// The value a result column sorts by. What is on screen is not always what
// should be compared: dates are shown dd-mm-yyyy and terms as "3M"/"15D", so
// the ISO date and the day count behind them are used instead - otherwise
// "15D" would sort after "3M" and 05-10-2026 before 03-01-2027.
function reconSortValue(key, value) {
  if (key === "from") return reconFileDate(value);
  if (key === "duration") return reconTermDays(value);
  return value;
}

// One column of a result table. The four sortable fields get a sort value and
// a clickable header; every other column is marked `sortable: false` so its
// header stays plain. `read` pulls the displayed value out of a row (a mismatch
// row keeps each field as a { file, db, mismatch } cell, the two "missing"
// tables hold plain values) and `extra` adds what a table needs (format, …).
function reconResultColumn(col, read, extra) {
  const column = {
    key: col.key,
    label: t(col.label),
    ...extra,
    sortable: RECON_SORTABLE_FIELDS.includes(col.key),
  };
  if (!column.sortable) return column;
  column.sortValue = (item) => reconSortValue(col.key, read(item));
  // Dates compare as their ISO text; a duration sorts as a day count and the
  // policy/blanc numbers keep the helper's numeric-or-text handling.
  if (col.key === "from") column.sortType = "text";
  return column;
}

// The columns of the two "missing" tables, in RECON_COLUMNS order.
function reconResultColumns() {
  return RECON_COLUMNS.map((col) =>
    reconResultColumn(col, (row) => row[col.key])
  );
}

// What the report really checked, in one line: the creation-date range the
// "Missing from file" table is filtered by (and the broker, when one was typed).
//
// The dates are taken from the report itself - the range it was actually run
// with, after a reversed pair was put in order (see reconDateRange) - never from
// the date fields. The screen therefore always says which days its rows belong
// to, so a report that is still on screen while the bar above is being edited
// can never look like it covers the new period. An empty side means that end was
// left open (the wording says so); both empty means the creation-date check was
// switched off and no insurance is flagged for missing from the file.
function reconRangeText(result) {
  if (!result) return "";
  const from = reconShowDate(result.creationFrom);
  const to = reconShowDate(result.creationTo);
  let text;
  if (from && to) text = `${t("reconcile.checkedRange")} ${from} – ${to}`;
  else if (from) text = `${t("reconcile.checkedRangeFrom")} ${from}`;
  else if (to) text = `${t("reconcile.checkedRangeTo")} ${to}`;
  else text = t("reconcile.checkedRangeOff");
  const broker = String(result.broker ?? "").trim();
  return broker ? `${text} · ${t("reconcile.checkedBroker")}: ${broker}` : text;
}

function reconRenderResults(result, onInsuranceEdited) {
  const wrap = el("div", null, { class: "recon-results" });

  // The hover "Edit insurance" of a result row. Only rows that name a policy of
  // the database get one: a row missing from the database has nothing to edit,
  // while a policy missing from the file (or a mismatching one) is corrected on
  // the insurance itself - which is exactly what makes the next run agree.
  // Every row of the two right-hand tables carries the matched policy in
  // `insurance` (see reconcileReport and the mapping below); a row without it
  // stays read-only.
  const resultActions = (item) =>
    item && item.insurance
      ? [
          {
            label: t("editInsurance"),
            class: "edit",
            hover: true,
            icon: "✎",
            onClick: () =>
              openInsuranceEditorForRow(item.insurance, onInsuranceEdited),
          },
        ]
      : [];
  // A table whose rows name no policy (an old cached report, a file-only list)
  // gets no Actions column at all instead of an empty one.
  const actionsFor = (rows) =>
    rows.some((row) => row && row.insurance) ? resultActions : null;

  // One scroll target per summary card. Each table lives in its own section so
  // the card can jump straight to the rows it counts; the sticky page header
  // would otherwise cover the heading (see .recon-section in WorkPage.css).
  const missingDbSection = el("div", null, {
    class: "recon-section",
    id: "recon-missing-db",
  });
  const missingFileSection = el("div", null, {
    class: "recon-section",
    id: "recon-missing-file",
  });
  const mismatchSection = el("div", null, {
    class: "recon-section",
    id: "recon-mismatches",
  });

  const scrollTo = (target) => {
    if (target && typeof target.scrollIntoView === "function") {
      target.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  };

  const stats = el("div", null, { class: "stat-grid" });
  const addStat = (label, value, cls, target) => {
    const card = el("div", null, { class: `stat-card ${cls || ""}`.trim() });
    card.appendChild(el("h3", label));
    card.appendChild(el("p", String(value), { class: "big" }));
    if (target) {
      // Cards with a table are navigation, exactly like the Current cash
      // balance cards: click or Enter/Space jumps to that table.
      card.classList.add("clickable");
      card.tabIndex = 0;
      card.setAttribute("role", "button");
      card.title = t("reconcile.cardHint");
      card.addEventListener("click", () => scrollTo(target));
      card.addEventListener("keydown", (event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        scrollTo(target);
      });
    }
    stats.appendChild(card);
  };
  addStat(t("reconcile.fileRows"), result.fileRowCount);
  addStat(
    t("reconcile.matched"),
    result.matched,
    result.matched ? "recon-good" : ""
  );
  addStat(
    t("reconcile.missingFromDb"),
    result.missingFromDb.length,
    result.missingFromDb.length ? "recon-bad" : "",
    missingDbSection
  );
  addStat(
    t("reconcile.missingFromFile"),
    result.missingFromFile.length,
    result.missingFromFile.length ? "recon-bad" : "",
    missingFileSection
  );
  addStat(
    t("reconcile.mismatches"),
    result.mismatches.length,
    result.mismatches.length ? "recon-warn" : "",
    mismatchSection
  );
  wrap.appendChild(stats);

  // The days (and the broker) the tables below describe. Only the "Missing from
  // file" table is filtered by the creation-date range, and the bar above can be
  // edited after a run, so the screen states the period it was really computed
  // for instead of leaving that to the date fields.
  const rangeText = reconRangeText(result);
  if (rangeText) {
    wrap.appendChild(el("p", rangeText, { class: "muted recon-range" }));
  }

  // A green "everything matches" must not hide the fact that some fields were
  // switched off (or are not in the file), so the ignored ones are named right
  // under the summary.
  const ignoredLabels = RECON_COLUMNS.filter(
    (c) =>
      !reconIsCompareFieldChecked(
        result.compareFields,
        result.fileFields,
        c.key
      )
  ).map((c) => t(c.label));
  if (ignoredLabels.length > 0) {
    wrap.appendChild(
      el("p", `${t("reconcile.notCompared")}: ${ignoredLabels.join(", ")}`, {
        class: "muted recon-ignored",
      })
    );
  }

  const buildSection = (
    section,
    title,
    items,
    columns,
    rowClass,
    sort,
    actions,
    tableId
  ) => {
    section.appendChild(el("h3", `${title} (${items.length})`));
    // A sortable table: only the four columns reconResultColumn marks sortable
    // react to a header click, and the chosen order is kept in reconTableSort
    // so a rebuilt screen (back from another tab) shows the same order.
    section.appendChild(
      sortableTable(items, columns, actions || null, rowClass, undefined, {
        sort,
        tableId,
      })
    );
  };

  // --- Policies in the file that the database does not have ---------------
  const missingDbRows = result.missingFromDb.map((r) => ({
    rowNo: r.rowNo,
    policy: r.policy,
    blank: r.blank,
    from: r.fromKey ? reconShowDate(r.fromKey) : r.fromRaw,
    to: r.toKey ? reconShowDate(r.toKey) : r.toRaw,
    car: r.car,
    // The report's letter code (A / B / C) mapped onto the stored vehicle type,
    // so the table shows "Automobile" instead of an unexplained "A".
    vehicle: reconShowVehicle(r.vehicleRaw),
    // The term as the file writes it, or - when the report has no term column -
    // the days between its two dates (reconRowTermDays), so a row is never left
    // blank when its term can be read.
    duration: r.durationRaw || reconShowDuration(reconRowTermDays(r)),
    price: reconShowPrice(r.priceRaw),
  }));
  buildSection(
    missingDbSection,
    t("reconcile.missingFromDb"),
    missingDbRows,
    [
      { key: "rowNo", label: t("reconcile.row"), sortable: false },
      ...reconResultColumns(),
    ],
    () => "row-missing",
    reconTableSort.missingDb,
    undefined,
    "reconMissingDb"
  );

  // --- Insurances in the database that the file does not list -------------
  // The day each flagged insurance was created leads the table. This is the only
  // table the report's date range acts on, and the creation date is exactly the
  // field the range is checked against (reconInsuranceDay), so seeing it next to
  // every row makes it verifiable that the row really was entered in the chosen
  // period - a row dated outside the line above would stand out at once.
  const createdColumn = {
    key: "created",
    label: t("created"),
    sortable: true,
    sortType: "text",
    // Stored as the sortable timestamp (that is what sorts); shown the way the
    // app shows a creation date everywhere else - dd-mm-yyyy HH:mm.
    format: (v) => reconShowCreatedAt(v),
  };
  // Who entered the policy and how it was created (a broker's e-mail, a broker
  // request, the broker's API, or a walk-in at the desk): the two database
  // fields an operator asks for next to the creation date when a row has to be
  // explained or corrected. Only the tables listing DATABASE insurances can
  // show them - a file row that is missing from the database has no author and
  // no creation date of ours.
  const authorColumn = {
    key: "author",
    label: t("reconcile.col.author"),
    sortable: false,
    format: (v) => v || "—",
  };
  const viaColumn = {
    key: "via",
    label: t("reconcile.col.via"),
    sortable: false,
    format: (v) => v || "—",
  };
  const viaLabel = (ins) => {
    const via = reconCreatedVia(ins);
    return via ? t(reconCreatedViaLabel(via)) : "";
  };
  const missingFileRows = result.missingFromFile.map((ins) => {
    const db = reconDbValues(ins);
    return {
      // The policy itself travels with the row, so its hover Edit opens THIS
      // insurance (see resultActions).
      insurance: ins,
      created: reconCreatedAtKey(ins.CreationDate),
      author: reconCellText(ins.Author),
      via: viaLabel(ins),
      policy: db.policy,
      blank: db.blank,
      from: reconShowDate(db.fromKey),
      to: reconShowDate(db.toKey),
      car: db.car,
      vehicle: db.vehicle,
      duration: reconShowDuration(db.durationDays),
      price: reconShowPrice(db.price),
    };
  });
  buildSection(
    missingFileSection,
    t("reconcile.missingFromFile"),
    missingFileRows,
    [createdColumn, authorColumn, viaColumn, ...reconResultColumns()],
    () => "row-missing",
    reconTableSort.missingFile,
    actionsFor(missingFileRows),
    "reconMissingFile"
  );

  // --- Partial data mismatches (mismatching cells in dark red) ------------
  // A field switched off in the compare toggles - or whose column the file does
  // not have - is shown for reference but never highlighted and never annotated
  // as a difference, even when the report on screen was computed while the
  // field was still compared.
  const mismatchCol = (col) => {
    const off = !reconIsCompareFieldChecked(
      result.compareFields,
      result.fileFields,
      col.key
    );
    return reconResultColumn(
      col,
      // A mismatch row keeps each field as a { file, db, mismatch } cell; the
      // sort follows the file's value, which is what the table leads with.
      (item) => (item[col.key] || {}).file,
      {
        format: (v) => {
          const cell = v || {};
          return cell.mismatch && !off
            ? `${t("reconcile.fileValue")}: ${cell.file || "—"}\n${t(
                "reconcile.dbValue"
              )}: ${cell.db || "—"}`
            : cell.file;
        },
        cellClass: (item) => {
          const cell = item[col.key] || {};
          if (off || cell.ignored) return "cell-ignored";
          return cell.mismatch ? "cell-mismatch" : "";
        },
      }
    );
  };
  buildSection(
    mismatchSection,
    t("reconcile.mismatches"),
    // Each mismatch already carries the matched policy in `insurance` (see
    // reconcileReport), so its creation date, author and channel come straight
    // off it - the same three columns the "Missing from file" table shows.
    result.mismatches.map((m) => ({
      ...m,
      created: reconCreatedAtKey(m.insurance && m.insurance.CreationDate),
      author: reconCellText(m.insurance && m.insurance.Author),
      via: viaLabel(m.insurance),
    })),
    [
      { key: "rowNo", label: t("reconcile.row"), sortable: false },
      createdColumn,
      authorColumn,
      viaColumn,
      ...RECON_COLUMNS.map(mismatchCol),
    ],
    undefined,
    reconTableSort.mismatches,
    actionsFor(result.mismatches),
    "reconMismatches"
  );

  wrap.appendChild(missingDbSection);
  wrap.appendChild(missingFileSection);
  wrap.appendChild(mismatchSection);

  if (
    !missingDbRows.length &&
    !missingFileRows.length &&
    !result.mismatches.length &&
    result.fileRowCount > 0
  ) {
    wrap.appendChild(
      el("p", t("reconcile.allGood"), { class: "recon-good-text" })
    );
  }
  return wrap;
}

// The last reconciled report, kept in memory. The Reconcile tab is rebuilt on
// every nav switch; without this the spreadsheet would be parsed and the whole
// insurance list fetched again just to show the same result. The chosen File is
// kept too, so Run still works after coming back. Nothing is written to disk:
// the cache lives only as long as this dashboard window, and a newly chosen
// file invalidates it until Run is pressed again.
let reconcileCache = null;

// The compare-field choice lives in localStorage, so it is asked once: the next
// time the dashboard opens (a restart, a logout/login on the same machine) the
// same fields are already ticked. An unreadable value means "compare
// everything" - see reconParseCompareFields.
function loadReconcileCompareFields() {
  let raw = null;
  try {
    raw = localStorage.getItem(RECON_COMPARE_STORAGE_KEY);
  } catch (err) {
    console.warn("Failed to read the reconcile compare fields:", err);
  }
  return reconParseCompareFields(raw);
}

function saveReconcileCompareFields(fields) {
  try {
    localStorage.setItem(RECON_COMPARE_STORAGE_KEY, JSON.stringify(fields));
  } catch (err) {
    console.warn("Failed to store the reconcile compare fields:", err);
  }
}

// "Columns the daily report must have": a collapsed help block on the tab, so
// the rules are readable in the client instead of living in a code comment.
// The rows come from reconHintRows(), i.e. from the same constants the parser
// uses, and the prose comes from the translations.
function reconColumnHint() {
  const details = el("details", null, {
    class: "collapsible-section recon-hint",
  });
  details.appendChild(el("summary", t("reconcile.hintTitle")));

  const body = el("div", null, { class: "collapsible-body" });
  body.appendChild(el("p", t("reconcile.hintIntro"), { class: "muted" }));
  body.appendChild(el("p", t("reconcile.hintRequired"), { class: "muted" }));

  const table = el("table", null, { class: "recon-hint-table" });
  const thead = el("thead");
  const headRow = el("tr");
  headRow.appendChild(el("th", t("reconcile.hintField")));
  headRow.appendChild(el("th", t("reconcile.hintHeaders")));
  headRow.appendChild(el("th", t("reconcile.hintComparedWith")));
  thead.appendChild(headRow);
  table.appendChild(thead);

  const tbody = el("tbody");
  for (const row of reconHintRows()) {
    const tr = el("tr");
    tr.appendChild(el("td", t(row.label)));
    tr.appendChild(el("td", row.headers.join(", ")));
    tr.appendChild(el("td", row.source, { class: "muted" }));
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  body.appendChild(table);

  body.appendChild(el("p", t("reconcile.hintLayouts"), { class: "muted" }));
  body.appendChild(el("p", t("reconcile.hintTerms"), { class: "muted" }));
  body.appendChild(el("p", t("reconcile.hintDates"), { class: "muted" }));
  details.appendChild(body);
  return details;
}

// A small "thinking" indicator shown instead of the results while the report
// is parsed and compared: a big spreadsheet takes a moment, and a frozen
// screen would look like a failed run. Three dots bounce in turn next to the
// loading text, which is announced through the live region.
function reconLoadingIndicator() {
  const wrap = el("div", null, { class: "recon-loading", role: "status" });
  wrap.setAttribute("aria-live", "polite");
  const dots = el("span", null, { class: "recon-loading-dots" });
  dots.setAttribute("aria-hidden", "true");
  for (let i = 0; i < 3; i++) dots.appendChild(el("span"));
  wrap.appendChild(dots);
  wrap.appendChild(el("span", t("loading"), { class: "recon-loading-text" }));
  return wrap;
}

// One toggle button per compared field. Switching a field off only stops its
// differences from counting - the rows are still matched by policy / blank
// number exactly as before.
//
// These are real <button> elements, not checkboxes: the whole pill is the hit
// area and the on/off state is carried by aria-pressed (so screen readers and
// the keyboard get a toggle button) plus the .is-on class the stylesheet
// animates. Clicking one pops the pill briefly and cross-fades the tick, so the
// click is acknowledged even when the recomputed report looks the same.
function reconCompareToggles(compareFields, onChange) {
  const wrap = el("div", null, { class: "recon-toggles" });
  wrap.appendChild(
    el("span", t("reconcile.compareFields"), { class: "recon-toggles-label" })
  );
  // The current choice is tracked here too, so flipping one button after another
  // builds on the previous flip instead of on the set the row started with.
  let current = reconParseCompareFields(compareFields);
  const buttons = new Map();

  // Paints the on/off state without animating, so restoring a stored choice
  // (syncFields) cannot look like a click.
  const paint = (btn, on) => {
    btn.setAttribute("aria-pressed", on ? "true" : "false");
    btn.classList.toggle("is-on", on);
  };

  // Restarts the pop keyframe (WorkPage.css) on every click. Removing the class
  // and reading offsetWidth forces a reflow; without it a second click during
  // the 260ms animation would not replay it.
  const pulse = (btn) => {
    btn.classList.remove("is-clicked");
    void btn.offsetWidth;
    btn.classList.add("is-clicked");
  };

  for (const col of RECON_COLUMNS) {
    const btn = el("button", null, { class: "recon-toggle", type: "button" });
    btn.setAttribute("data-field", col.key);
    btn.title = t("reconcile.compareToggleHint");
    // Decorative only: the text next to it already names the field and
    // aria-pressed already says whether it is on.
    const tick = el("span", "\u2713", { class: "recon-toggle-tick" });
    tick.setAttribute("aria-hidden", "true");
    btn.appendChild(tick);
    btn.appendChild(el("span", t(col.label), { class: "recon-toggle-text" }));
    paint(btn, current.includes(col.key));
    btn.addEventListener("click", () => {
      // Clicking flips the state: the button is its own indicator, so the new
      // value cannot be read off a stale box.
      const on = !current.includes(col.key);
      current = reconToggleCompareField(current, col.key, on);
      paint(btn, on);
      pulse(btn);
      onChange(current);
    });
    buttons.set(col.key, btn);
    wrap.appendChild(btn);
  }
  // Lets the view put the buttons back in step with the stored choice.
  wrap.syncFields = (fields) => {
    current = reconParseCompareFields(fields);
    for (const [key, btn] of buttons) paint(btn, current.includes(key));
  };
  return wrap;
}

async function reconcileView() {
  let selectedFile = reconcileCache ? reconcileCache.file : null;
  // Remembered across sessions (see loadReconcileCompareFields).
  let compareFields = loadReconcileCompareFields();

  const fileInput = el("input", null, { type: "file" });
  fileInput.accept =
    ".xlsx,.xlsm,.xltx,.xltm,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel.sheet.macroEnabled.12,application/vnd.openxmlformats-officedocument.spreadsheetml.template,application/vnd.ms-excel.template.macroEnabled.12";
  fileInput.classList.add("hidden");

  const dropZone = el("div", null, { class: "drop-zone", tabindex: "0" });
  dropZone.appendChild(el("strong", t("reconcile.dropHint")));
  dropZone.appendChild(
    el("span", t("reconcile.dropHint2"), { class: "muted" })
  );
  const fileName = el(
    "span",
    reconcileCache ? reconcileCache.fileName : t("reconcile.noFile"),
    { class: "muted" }
  );
  dropZone.appendChild(fileName);
  if (reconcileCache) dropZone.classList.add("has-file");

  // A successful pick flashes the drag-and-drop field itself, so the upload is
  // noticed even before the new file name is read. Only a valid file triggers
  // it (essentially the drop zone's own confirmation). The class is removed
  // once the animation has played so the next upload replays it.
  let dropNoticeTimer = 0;
  function noticeDropZone() {
    dropZone.classList.remove("drop-accepted");
    // Reading offsetWidth restarts the animation when the class was just
    // removed, the same trick markEmailRevived uses.
    void dropZone.offsetWidth;
    dropZone.classList.add("drop-accepted");
    clearTimeout(dropNoticeTimer);
    dropNoticeTimer = setTimeout(() => {
      dropZone.classList.remove("drop-accepted");
    }, 800);
  }

  const setFile = (file) => {
    if (!file) return;
    if (!/\.(xlsx|xlsm|xltx|xltm)$/i.test(file.name)) {
      toast(t("reconcile.invalidFile"), "error");
      return;
    }
    // A different file has not been reconciled yet: drop the old result so it
    // is never mistaken for this file's report.
    if (!reconcileCache || reconcileCache.file !== file) {
      reconcileCache = null;
      result.replaceChildren();
    }
    selectedFile = file;
    fileName.textContent = file.name;
    dropZone.classList.add("has-file");
    noticeDropZone();
  };

  dropZone.addEventListener("click", () => fileInput.click());
  dropZone.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      fileInput.click();
    }
  });
  fileInput.addEventListener("change", () => setFile(fileInput.files[0]));
  ["dragenter", "dragover"].forEach((evt) =>
    dropZone.addEventListener(evt, (e) => {
      e.preventDefault();
      dropZone.classList.add("drag-over");
    })
  );
  ["dragleave", "drop"].forEach((evt) =>
    dropZone.addEventListener(evt, (e) => {
      e.preventDefault();
      dropZone.classList.remove("drag-over");
    })
  );
  dropZone.addEventListener("drop", (e) => {
    setFile(e.dataTransfer && e.dataTransfer.files[0]);
  });

  const today = new Date();
  const todayString = `${today.getFullYear()}-${reconPad(
    today.getMonth() + 1
  )}-${reconPad(today.getDate())}`;
  // Restore the date range and broker the cached report was run for, so the
  // fields and the report on screen always agree. Both dates default to today
  // (a one-day report); widening the range is just changing the first date.
  const fromInput = input(
    "date",
    reconcileCache ? reconcileCache.creationFrom : todayString
  );
  const toInput = input(
    "date",
    reconcileCache ? reconcileCache.creationTo : todayString
  );
  const brokerInput = input(
    "text",
    reconcileCache ? reconcileCache.broker : ""
  );

  const runBtn = el("button", t("reconcile.run"), { type: "button" });
  const controls = el("div", null, { class: "row filter-row" });
  controls.appendChild(field(t("reconcile.dbDate"), fromInput));
  controls.appendChild(field(t("reconcile.dbDateTo"), toInput));
  controls.appendChild(field(t("broker"), brokerInput));
  controls.appendChild(runBtn);

  // The Broker field suggests the same names as the lookup's Broker field (see
  // adminInsurancesByDate), including the ones that only survive on old
  // policies, and matches them the same way. Attached after the input sits in
  // its .field wrapper, which the dropdown is positioned against.
  const brokerAutocomplete = attachAutocomplete(
    brokerInput,
    () =>
      currentInsuranceSuggestions().brokers.map((b) => ({
        value: b.Name,
        hint: b.Code ? `${t("brokerIdFilter")} ${b.Code}` : "",
      })),
    (item, query) =>
      rowMatchesHeaderFilter(item.value, query) ||
      !query ||
      String(item.hint || "")
        .toLowerCase()
        .includes(query.toLowerCase())
  );
  loadInsuranceFilterSuggestions().then(() => brokerAutocomplete.refresh());

  const result = el("div");
  // An insurance corrected from a result row is re-checked against the same
  // file, so the cells show the stored values again (and a fixed mismatch
  // disappears): the report on screen is never left disagreeing with the
  // database.
  const refreshReport = () => {
    const cached = reconcileCache;
    if (cached && cached.file) return runReconcile(cached.file, runBtn);
    return null;
  };
  // Coming back to the tab shows the previous report immediately, without
  // reading the file again or fetching the insurance list.
  if (reconcileCache && reconcileCache.report) {
    result.appendChild(reconRenderResults(reconcileCache.report, refreshReport));
  }

  // Runs the selected file through the full pipeline: parse the first sheet,
  // reconcile against the database and render the comparison.
  //
  // One run at a time: editing a date and clicking Reconcile right away would
  // otherwise read the file and fetch the insurance list twice (the date field
  // emits "change" on the blur that precedes the click). A change made while a
  // run is in flight - the other date, the broker, a compare toggle - is queued
  // and applied once that run finishes, so the screen ends up showing the fields
  // as they are, never a period that has since been edited.
  let reconciling = false;
  let rerunPending = false;
  const runReconcile = async (file, btn) => {
    // A date the field could not read (an incomplete "08.10", 30/02) was put
    // back to the day the field already held - today's date on a fresh tab -
    // so running now would reconcile a different period without a word. Stop
    // and ask for the full date instead (see setRejected in dateField.js).
    if (fromInput.rejected || toInput.rejected) {
      toast(t("reconcile.badDate"), "error");
      return;
    }
    if (reconciling) {
      rerunPending = true;
      return;
    }
    reconciling = true;
    btn.disabled = true;
    btn.setAttribute("aria-busy", "true");
    result.replaceChildren(reconLoadingIndicator());
    try {
      const sheetRows = await readXlsxFirstSheet(await file.arrayBuffer());
      const report = await reconcileReport(sheetRows, {
        creationFrom: fromInput.value,
        creationTo: toInput.value,
        broker: brokerInput.value.trim(),
        compareFields,
      });
      // Keep the successful result (and the File that produced it) so a tab
      // switch can restore it without reading the spreadsheet again.
      reconcileCache = {
        file,
        fileName: file.name,
        creationFrom: fromInput.value,
        creationTo: toInput.value,
        broker: brokerInput.value.trim(),
        report,
      };
      result.replaceChildren(reconRenderResults(report, refreshReport));
    } catch (err) {
      result.replaceChildren();
      toast(err.message, "error");
    } finally {
      reconciling = false;
      btn.disabled = false;
      btn.removeAttribute("aria-busy");
      if (rerunPending) {
        rerunPending = false;
        // The queued run reads the bar as it is now - that is the point of
        // queueing it. It runs over the file currently selected, so a file
        // dropped while this one was being read is reconciled instead.
        const next = selectedFile || file;
        if (next) runReconcile(next, btn);
      }
    }
  };

  // Changing a date or the broker changes which insurances belong to the report,
  // so a report already on screen is recomputed with them - exactly like
  // flipping a compare toggle. Without this the tables would keep describing the
  // old period while the bar above shows the new one, which is how a policy
  // entered today can end up looking flagged in a report that ends yesterday.
  // A date the field refused never reaches a run (see runReconcile above).
  const refreshOnScopeChange = () => {
    if (selectedFile && reconcileCache && reconcileCache.report) {
      runReconcile(selectedFile, runBtn);
    }
  };
  [fromInput, toInput, brokerInput].forEach((node) =>
    node.addEventListener("change", refreshOnScopeChange)
  );

  runBtn.addEventListener("click", async () => {
    brokerAutocomplete.close();
    if (!selectedFile) {
      toast(t("reconcile.noFile"), "error");
      return;
    }
    await runReconcile(selectedFile, runBtn);
  });

  // The compare toggle buttons, restored from localStorage. Flipping one is
  // saved immediately; if a report is already on screen it is recomputed, so the
  // figures and the highlights never disagree with the toggles.
  const compareToggles = reconCompareToggles(compareFields, (next) => {
    compareFields = next;
    saveReconcileCompareFields(compareFields);
    compareToggles.syncFields(compareFields);
    if (selectedFile && reconcileCache) runReconcile(selectedFile, runBtn);
  });

  Content.replaceChildren(
    el("h2", t("reconcile.title")),
    reconColumnHint(),
    dropZone,
    fileInput,
    controls,
    compareToggles,
    el(
      "p",
      `${t("reconcile.dbDateHint")} ${t("reconcile.brokerHint")} ${t(
        "reconcile.endNote"
      )}`,
      { class: "muted" }
    ),
    result
  );
}

// ---------------------------------------------------------------------------
// Worker views
// ---------------------------------------------------------------------------
// The dashboard view shared by admins and workers: the unread email cards they
// can claim and work. Admins used to get a branch overview here, but it held no
// useful data, so they now get the same cards and can step in when needed.
async function emailCardsView() {
  Content.replaceChildren(...emailCardsDashboard());
  // The request cards come from the server, not from the email socket: read them
  // on every visit to the tab so a request that arrived while another tab was
  // open is on screen immediately.
  void loadBrokerRequests();
}

async function workerClients() {
  const data = await api("/worker/clients");
  const table = renderTable(
    data.clients,
    [
      { key: "Username", label: t("username") },
      { key: "Balance", label: t("balance"), format: (v) => money(v) },
    ],
    [
      {
        label: t("setBalance"),
        class: "",
        onClick: (c) => {
          const form = buildForm(
            [
              {
                key: "balance",
                label: t("balance"),
                type: "number",
                value: c.Balance,
              },
            ],
            async (payload) => {
              await api("/worker/clients/balance", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  username: c.Username,
                  balance: payload.balance,
                }),
              });
              toast(t("balanceUpdated"), "success");
              closeModal();
              workerClients();
            },
            t("save")
          );
          openModal(`${t("setBalanceFor")} ${c.Username}`, form);
        },
      },
    ]
  );
  Content.replaceChildren(el("h2", t("clients")), table);
}

async function workerInsurances() {
  // Workers can view and modify every policy (not just their own), so the
  // author filter is left empty exactly like in the admin view.
  await adminInsurancesByDate("", "nav.insurances");
}

// ---------------------------------------------------------------------------
// Client views
// ---------------------------------------------------------------------------
async function clientProfile() {
  const data = await api("/client/profile");
  const p = data.profile || {};
  const card = el("div", null, { class: "stat-grid" });
  const c1 = el("div", null, { class: "stat-card" });
  c1.appendChild(el("h3", t("username")));
  c1.appendChild(el("p", p.Username || username, { class: "big" }));
  const c2 = el("div", null, { class: "stat-card" });
  c2.appendChild(el("h3", t("balance")));
  c2.appendChild(el("p", money(p.Balance), { class: "big" }));
  card.appendChild(c1);
  card.appendChild(c2);
  Content.replaceChildren(el("h2", t("myProfile")), card);
}

async function clientInsurances() {
  const data = await api("/client/insurances");
  const table = renderTable(
    data.insurances,
    [
      { key: "BlancNumber", label: t("blankNo") },
      { key: "PolicyNumber", label: t("policyNumber") },
      { key: "CurrencyType", label: t("currency") },
      { key: "PaymentType", label: t("payment"), format: paymentLabel },
      {
        key: "CreationDate",
        label: t("created"),
        format: (v) => formatDateTime(v),
      },
      {
        key: "Annulled",
        label: t("status"),
        format: (v) => (v ? t("annulled") : ""),
      },
    ],
    null,
    (i) => annulledRowClass(i)
  );
  Content.replaceChildren(el("h2", t("myInsurances")), table);
}

// ---------------------------------------------------------------------------
// Admin: client diagnostics
//
// Every PC records the failed requests it sees (403 first) plus the first
// successful request after a 403, and uploads them to the server when it can
// reach it again. This view lists what the server has stored (nothing is
// pruned; Delete all is the explicit cleanup), shows one report in full, and
// pairs it with the server's own view of a request (IP resolution,
// X-Forwarded-For, auth/CORS policy, busiest paths) so "blocked before the
// server" can be told apart from "rejected by the app".
// ---------------------------------------------------------------------------
let diagStatusFilter = "";

function diagClientLabel(report) {
  const env = (report && report.Env) || {};
  const host = env.hostname || "";
  const user =
    report.Username || (env.renderer && env.renderer.username) || "";
  const id = String(report.ClientId || env.clientId || "").slice(0, 8);
  const parts = [host || (id ? `#${id}` : "")];
  if (user && user !== host) parts.push(user);
  return parts.filter(Boolean).join(" · ") || "—";
}

function diagDetailsNode(report) {
  const wrap = el("div");
  const summary = el("div", null, { class: "stat-grid" });
  const card = (label, value) => {
    const box = el("div", null, { class: "stat-card" });
    box.appendChild(el("h3", label));
    box.appendChild(
      el(
        "p",
        value === null || value === undefined || value === "" ? "—" : String(value)
      )
    );
    summary.appendChild(box);
  };
  card(t("diag.status"), report.Status);
  card(t("diag.kind"), report.Kind);
  card(t("diag.requestId"), report.RequestId || "—");
  card(t("diag.uploadIp"), report.UploadIp || "—");
  wrap.appendChild(summary);

  if (report.PairId) {
    wrap.appendChild(
      el(
        "p",
        `${t("diag.paired")}: ${report.PairId}` +
          (report.SamePath ? "" : " (different path)"),
        { class: "muted" }
      )
    );
  }
  wrap.appendChild(
    el("p", `${report.Method || ""} ${report.Url || ""}`, { class: "muted" })
  );
  wrap.appendChild(
    el(
      "p",
      `${t("diag.captured")}: ${formatDateTime(
        report.CapturedAtText || report.CapturedAt
      )}` +
        (report.DurationMs !== null && report.DurationMs !== undefined
          ? ` · ${report.DurationMs} ms`
          : "") +
        (report.RepeatCount > 1 ? ` · ×${report.RepeatCount}` : ""),
      { class: "muted" }
    )
  );

  const pre = el("pre", JSON.stringify(report, null, 2), { class: "diag-json" });
  wrap.appendChild(pre);

  const copy = el("button", t("diag.copy"), {
    class: "secondary small",
    type: "button",
  });
  copy.addEventListener("click", () => {
    const text = JSON.stringify(report, null, 2);
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(
        () => toast(t("diag.copied"), "success"),
        () => toast(t("diag.copied"), "error")
      );
    }
  });
  wrap.appendChild(copy);
  return wrap;
}


async function adminDiagnostics() {
  const title = el("h2", t("diag.title"));
  const hint = el("p", t("diag.hint"), { class: "muted" });
  const controls = el("div", null, { class: "row" });
  const summary = el("div", null, { class: "stat-grid" });
  const contextHost = el("div");
  const tableHost = el("div");
  const localHost = el("div");

  // The collection switch. It lives here, in the tab itself, and it is the one
  // control that stops the whole company's clients from being recorded: while it
  // is off the server answers every upload with "nothing stored", so the PCs
  // stop sending instead of retrying forever. Reports already stored stay
  // readable, and the switch is always reachable to turn gathering back on.
  const collectCard = el("div", null, { class: "balance-card diag-collect" });
  collectCard.appendChild(el("h3", t("diag.collect")));
  collectCard.appendChild(el("p", t("diag.collectHint"), { class: "muted" }));
  const collectToggleWrap = checkboxToggle(
    t("diag.collectToggle"),
    diagnosticsEnabled
  );
  const collectToggle = collectToggleWrap.input;
  const collectState = el("span", "", { class: "muted" });
  const syncCollectState = () => {
    collectState.textContent = collectToggle.checked
      ? t("diag.collectingOn")
      : t("diag.collectingOff");
  };
  syncCollectState();
  collectToggle.addEventListener("change", async () => {
    const wanted = collectToggle.checked;
    collectToggle.disabled = true;
    try {
      const data = await api("/admin/diagnostics/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: wanted }),
      });
      diagnosticsEnabled = !data || data.enabled !== false;
      collectToggle.checked = diagnosticsEnabled;
      toast(t("settingsSaved"), "success");
      // What has been gathered does not change by flipping the switch, so only
      // this PC's queue line may need a redraw.
      renderLocalQueue();
    } catch (err) {
      // Put the switch back where it was: nothing was saved.
      collectToggle.checked = !wanted;
      toast(err.message, "error");
    } finally {
      collectToggle.disabled = false;
      syncCollectState();
    }
  });
  const collectRow = el("div", null, { class: "row" });
  collectToggleWrap.title = t("diag.collectHint");
  collectRow.appendChild(collectToggleWrap);
  collectRow.appendChild(collectState);
  collectCard.appendChild(collectRow);
  // Show what the server is actually doing, not what this screen assumed: a
  // failed read leaves the default (gathering on).
  try {
    const settings = await api("/admin/diagnostics/settings");
    diagnosticsEnabled = !settings || settings.enabled !== false;
    collectToggle.checked = diagnosticsEnabled;
    syncCollectState();
  } catch (err) {
    // Keep the default; the switch still works when saving.
  }

  const statusSelect = select(
    [
      { value: "", label: t("diag.all") },
      { value: "403", label: t("diag.only403") },
      { value: "401", label: "401" },
      { value: "429", label: "429" },
      { value: "500", label: "500" },
    ],
    diagStatusFilter
  );
  statusSelect.addEventListener("change", () => {
    diagStatusFilter = statusSelect.value;
    load();
  });

  let latest = { reports: [], summary: {}, stored: 0 };
  let latestContext = null;

  const refreshButton = el("button", t("diag.refresh"), {
    class: "secondary",
    type: "button",
  });
  refreshButton.addEventListener("click", () => load());

  const downloadButton = el("button", t("diag.download"), {
    class: "secondary",
    type: "button",
  });
  downloadButton.addEventListener("click", () => {
    const payload = {
      exportedAt: new Date().toISOString(),
      summary: latest.summary,
      serverContext: latestContext,
      reports: latest.reports,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download =
      `client-diagnostics-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  });

  const clearButton = el("button", t("diag.clear"), {
    class: "danger",
    type: "button",
  });
  clearButton.addEventListener("click", async () => {
    const confirmed = await appConfirm(t("diag.clearConfirm"), {
      danger: true,
      confirmLabel: t("delete"),
    });
    if (!confirmed) return;
    try {
      const result = await api("/admin/diagnostics", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ all: true }),
      });
      toast(
        t("diag.deleted").replace("{n}", String(result.deleted || 0)),
        "success"
      );
      load();
    } catch (err) {
      reportError("Failed to delete diagnostics", err);
    }
  });

  controls.appendChild(statusSelect);
  controls.appendChild(refreshButton);
  controls.appendChild(downloadButton);
  controls.appendChild(clearButton);

  async function renderLocalQueue() {
    localHost.replaceChildren();
    let info = null;
    try {
      if (window.Diag && typeof window.Diag.info === "function") {
        info = await window.Diag.info();
      }
    } catch {
      info = null;
    }
    const card = el("div", null, { class: "stat-card" });
    card.appendChild(el("h3", t("diag.localQueue")));
    if (!info) {
      card.appendChild(el("p", t("diag.noContext"), { class: "muted" }));
      localHost.appendChild(card);
      return;
    }
    card.appendChild(
      el(
        "p",
        `${info.queueLength}` +
          (info.clientId ? ` · #${String(info.clientId).slice(0, 8)}` : "") +
          (info.lastFlushError ? ` · ${info.lastFlushError}` : "") +
          // The server refuses to store anything while gathering is off; say so
          // here instead of leaving the admin wondering why uploads "succeed"
          // without adding rows.
          (info.collectionDisabled ? ` · ${t("diag.collectingOff")}` : "")
      )
    );
    if (info.queueLength) {
      const flush = el("button", t("diag.flushNow"), {
        class: "secondary small",
        type: "button",
      });
      flush.addEventListener("click", async () => {
        const result = await window.Diag.flush();
        toast(
          t("diag.flushed").replace("{n}", String(result.uploaded || 0)),
          result.skipped ? "info" : "success"
        );
        renderLocalQueue();
        load();
      });
      card.appendChild(flush);
    }
    localHost.appendChild(card);
  }


  function renderContext(context) {
    contextHost.replaceChildren();
    if (!context) {
      contextHost.appendChild(el("p", t("diag.noContext"), { class: "muted" }));
      return;
    }
    contextHost.appendChild(el("h3", t("diag.serverContext")));
    const grid = el("div", null, { class: "stat-grid" });

    const requestCard = el("div", null, { class: "stat-card" });
    requestCard.appendChild(el("h3", "Request"));
    requestCard.appendChild(
      el("div", `${t("diag.observedIp")}: ${context.request.ip || "—"}`, {
        class: "muted",
      })
    );
    requestCard.appendChild(
      el(
        "div",
        `${t("diag.forwardedFor")}: ${context.request.forwardedFor || "—"}`,
        { class: "muted" }
      )
    );
    requestCard.appendChild(
      el("div", `${t("diag.realIp")}: ${context.request.xRealIp || "—"}`, {
        class: "muted",
      })
    );
    requestCard.appendChild(
      el("div", `Origin: ${context.request.origin || "—"}`, { class: "muted" })
    );
    requestCard.appendChild(
      el("div", `Socket: ${context.request.socketRemoteAddress || "—"}`, {
        class: "muted",
      })
    );
    grid.appendChild(requestCard);

    const ac = context.accessControl || {};
    const policyCard = el("div", null, { class: "stat-card" });
    policyCard.appendChild(el("h3", "Access control"));
    policyCard.appendChild(
      el("div", `${t("diag.proxy")}: ${String(ac.trustProxy ?? "—")}`, {
        class: "muted",
      })
    );
    policyCard.appendChild(
      el("div", `${t("diag.ipAllowList")}: ${ac.ipAllowList || "—"}`, {
        class: "muted",
      })
    );
    policyCard.appendChild(
      el("div", `${t("diag.authPolicy")}: ${ac.authentication || "—"}`, {
        class: "muted",
      })
    );
    policyCard.appendChild(
      el("div", `${t("diag.rateLimits")}: ${JSON.stringify(ac.rateLimits || {})}`, {
        class: "muted",
      })
    );
    policyCard.appendChild(
      el("div", `CORS: ${JSON.stringify(ac.cors || {})}`, { class: "muted" })
    );
    grid.appendChild(policyCard);
    contextHost.appendChild(grid);

    const polling = (context.recent && context.recent.polling) || [];
    contextHost.appendChild(el("h3", t("diag.polling")));
    if (!polling.length) {
      contextHost.appendChild(el("p", t("noData"), { class: "muted" }));
    } else {
      contextHost.appendChild(
        renderTable(
          polling,
          [
            { key: "ip", label: t("diag.uploadIp") },
            { key: "method", label: "Method" },
            { key: "path", label: "Path" },
            { key: "requestsPerMinute", label: "/min" },
            { key: "lastStatus", label: t("diag.status") },
          ],
          null,
          (row) => (Number(row.requestsPerMinute) >= 30 ? "warn-row" : "")
        )
      );
    }

    const failures = (context.recent && context.recent.failures) || [];
    contextHost.appendChild(el("h3", t("diag.recentFailures")));
    if (!failures.length) {
      contextHost.appendChild(el("p", t("noData"), { class: "muted" }));
    } else {
      contextHost.appendChild(
        renderTable(
          failures.slice(-30).reverse(),
          [
            {
              key: "at",
              label: t("diag.captured"),
              format: (v) => formatDateTime(v),
            },
            { key: "method", label: "Method" },
            { key: "path", label: "Path" },
            { key: "status", label: t("diag.status") },
            { key: "ip", label: t("diag.uploadIp") },
            { key: "user", label: t("username") },
          ],
          null,
          () => ""
        )
      );
    }
  }


  function renderReports() {
    const reports = latest.reports || [];
    summary.replaceChildren();
    const stats = latest.summary || {};
    const card = (label, value) => {
      const box = el("div", null, { class: "stat-card" });
      box.appendChild(el("h3", label));
      box.appendChild(
        el("p", String(value === undefined || value === null ? 0 : value))
      );
      summary.appendChild(box);
    };
    card(t("diag.total"), stats.total || 0);
    card(t("diag.forbidden"), stats.forbidden || 0);
    card(t("diag.recoveries"), stats.recoveries || 0);
    card(t("diag.withRequestId"), stats.withRequestId || 0);
    card(t("diag.clients"), stats.clients || 0);

    tableHost.replaceChildren();
    if (!reports.length) {
      tableHost.appendChild(el("p", t("diag.empty"), { class: "muted" }));
      return;
    }
    tableHost.appendChild(
      renderTable(
        reports,
        [
          {
            key: "CapturedAtText",
            label: t("diag.captured"),
            format: (v, row) => v || row.CapturedAt || row.ReceivedAt || "",
          },
          {
            key: "ClientId",
            label: t("diag.client"),
            format: (v, row) => diagClientLabel(row),
          },
          { key: "Kind", label: t("diag.kind") },
          { key: "Status", label: t("diag.status") },
          {
            key: "Path",
            label: "Request",
            format: (v, row) => `${row.Method || ""} ${v || ""}`,
          },
          {
            key: "RequestId",
            label: t("diag.requestId"),
            format: (v) => (v ? String(v).slice(0, 12) : "—"),
          },
          { key: "UploadIp", label: t("diag.uploadIp") },
          { key: "RepeatCount", label: "×" },
        ],
        null,
        (row) => (Number(row.Status) === 403 ? "warn-row" : ""),
        (row) => openModal(t("diag.details"), diagDetailsNode(row))
      )
    );
  }

  async function load() {
    tableHost.replaceChildren(el("p", t("loading"), { class: "muted" }));
    try {
      const query =
        "/admin/diagnostics?limit=100" +
        (diagStatusFilter
          ? `&status=${encodeURIComponent(diagStatusFilter)}`
          : "");
      const [data, context] = await Promise.all([
        api(query),
        api("/admin/diagnostics/context").catch(() => null),
      ]);
      latest = data || { reports: [], summary: {} };
      latestContext = context;
      renderReports();
      renderContext(context);
    } catch (err) {
      tableHost.replaceChildren(
        el(
          "p",
          `${t("errorPrefix")}: ${translateError(
            err && err.message ? err.message : ""
          )}`,
          { class: "muted" }
        )
      );
    }
    renderLocalQueue();
  }

  Content.replaceChildren(
    title,
    hint,
    collectCard,
    summary,
    controls,
    tableHost,
    localHost,
    contextHost
  );
  await load();
}

// __DIAG_UI_END__
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// Profits (admin)
//
// The Bulins prices and the per-policy small profits are typed by an admin and
// kept ONLY on this computer (localStorage). Nothing here is ever sent to the
// server: the report is computed from the insurance rows the app already reads
// (/admin/insurances) plus these local inputs.
//
// Per counted policy (annulled and soft-deleted ones are left out):
//   Income         = price
//   Bulins payment = Bulins price (type + duration) - small profit (type + duration)
//   Clean profit   = price - Bulins price + small profit (type + duration)
// The report sums each line over the policies of the period, so Income is the
// total price of the counted insurances and the other two lines add up to it:
// income = Bulins payment + clean profit. The Bulins price is the policy's
// tariff and the small profit is our part of it, so what is actually paid to
// Bulins is the tariff minus that small profit.
//
// What counts: every border policy of the period. A policy sold in liras is
// counted in euros at the walk-in tariff of its branch for the same type and
// duration (the same policy, the same money), next to the euro ones. A deleted
// policy never counts; an annulled one counts only when the broker pays for it
// (broker fault) - then the fee that was kept is the income and nothing is paid
// to Bulins for it. Medical and civil liability policies are priced by hand and
// are never part of these figures.
// The price is the walk-in price for a walk-in policy and the broker price for a
// policy a broker paid for, so the two channels are reported the same way but
// kept apart in the statistics.
//
// An express policy's flat fee is folded into its Price at creation. Because
// the Bulins cost stays the tariff-grid value, that fee is pure clean profit.
// A lira sale converted to euros from the branch tariff has no fee in the
// converted tariff, so the recorded EUR ExpressFee is added there explicitly.
//
// Only border-tariff policies with a Bulins price are counted. Medical and civil
// liability policies (priced by hand), policies with no Bulins price, policies in
// another currency and cash expenses are never part of any figure.
// ---------------------------------------------------------------------------
const PROFIT_SETTINGS_KEY = "profitSettings.v1";
// The report's vehicle types. "Other" collects every stored value the tariffs
// do not know (a legacy free-text type), and the "other" duration does the same
// for any duration that is not one of the three standard ones.
const PROFIT_TYPES = ["Auto", "Motor", "Bus", "Trailer", "Other"];
const PROFIT_DURATION_KEYS = ["15", "30", "90", "other"];

// The insurance rows are read once and reused while the tab is open; the
// Refresh button drops the cache so a policy sold in another window shows up.
const PROFIT_INSURANCE_TTL_MS = 2 * 60 * 1000;
let profitInsurancesCache = null;
let profitInsurancesCacheAt = 0;

// The local inputs and the period are kept outside the DOM, so switching tabs
// and coming back restores both.
let profitSettingsCache = null;
let profitPeriodState = null;
let profitSettingsOpen = null;
// Whether the daily table is folded open. The report is rebuilt on every period
// change (and on Calculate), so the choice cannot live on the <details> node.
let profitDailyOpen = null;
// True while the grids hold values the admin has not saved yet: typing only
// changes the working copy, Calculate is what saves it (and refreshes the
// report).
let profitSettingsDirty = false;

// Empty grid: one cell per vehicle type and duration. The values are the
// strings exactly as typed (an empty cell means "not filled in yet").
function profitEmptyGrid() {
  const grid = {};
  for (const type of PROFIT_TYPES) {
    grid[type] = {};
    for (const key of PROFIT_DURATION_KEYS) grid[type][key] = "";
  }
  return grid;
}

function profitDefaultSettings() {
  return {
    currency: "EUR",
    bulins: profitEmptyGrid(),
    profit: profitEmptyGrid(),
  };
}

// A number typed into a small-profit input, or a stored decimal price. Accepts a
// comma as the decimal separator and ignores spaces and a currency sign, so
// " 40,50 € " reads as 40.5. An empty or unreadable value is NaN, which is how
// "this cell was never filled in" is told apart from a real 0.
function profitNumber(value) {
  if (value === undefined || value === null) return NaN;
  const text = String(value).trim().replace(/[€\s]/g, "").replace(",", ".");
  if (!text) return NaN;
  const n = Number(text);
  return Number.isFinite(n) ? n : NaN;
}

function profitRound(value) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
}

// The report is read, not recomputed, so its figures group their thousands:
// 1 234 567.89 can be sized up at a glance, where 1234567.89 is a wall of
// digits. The separator is a hard space - the figure can never wrap between
// groups, and it does not clash with the decimal point the rest of the app
// prints.
function profitGroupDigits(text) {
  const [whole, fraction] = String(text).split(".");
  const sign = whole.startsWith("-") ? "-" : "";
  const digits = sign ? whole.slice(1) : whole;
  const grouped = digits.replace(/\B(?=(\d{3})+(?!\d))/g, "\u00A0");
  return `${sign}${grouped}${fraction === undefined ? "" : `.${fraction}`}`;
}

// Money of the report, with its thousands grouped: 1 234 567.89 EUR.
function profitMoney(value) {
  return profitGroupDigits(money(value));
}

// A number of policies, grouped the same way: 1 234.
function profitCount(value) {
  const n = Number(value);
  return Number.isFinite(n) ? profitGroupDigits(String(Math.round(n))) : "0";
}

function profitTypeLabel(type) {
  const key = {
    Auto: "vehicle.Automobile",
    Motor: "vehicle.Motor",
    Bus: "vehicle.Bus",
    Trailer: "vehicle.Trailer",
  }[type];
  return t(key || "profits.otherType");
}

function profitDurationLabel(key) {
  return key === "15" || key === "30" || key === "90"
    ? t(`duration.${key}`)
    : t("profits.otherDuration");
}

// Stored Otomobil value -> one of PROFIT_TYPES. Reuses the tariff mapping, so
// "Automobile", "Otomobil", "автомобил" and "Auto" all mean the same type.
function profitPolicyType(otomobil) {
  const key = pricingVehicleKey(otomobil);
  return key && PROFIT_TYPES.includes(key) ? key : "Other";
}

// Stored duration (days) -> grid column.
function profitDurationKey(duration) {
  const days = Number(duration);
  if (days === 15 || days === 30 || days === 90) return String(days);
  return "other";
}

// Whether a policy was paid from a broker's balance (an email policy, or a
// back-dated one an admin assigned to a broker). Its stored Price is then the
// broker price; every other policy is a walk-in with the walk-in price.
function profitPolicyIsBroker(policy) {
  if (!policy) return false;
  const brokerId = policy.BrokerId;
  if (
    brokerId !== null &&
    brokerId !== undefined &&
    String(brokerId).trim() !== "" &&
    Number(brokerId) !== 0
  ) {
    return true;
  }
  return String(policy.PaymentType || "").trim() === "Broker";
}

// The calendar day of a stored DATETIME ("YYYY-MM-DD HH:mm:ss"), an ISO string
// or a Date. The day is read as it was written (the client's wall clock), like
// every other date in the app.
function profitDayOf(value) {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? "" : localDateString(value);
  }
  const match = String(value === undefined || value === null ? "" : value)
    .trim()
    .match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : "";
}

function profitLoadSettings() {
  const settings = profitDefaultSettings();
  let raw = null;
  try {
    raw = localStorage.getItem(PROFIT_SETTINGS_KEY);
  } catch {
    return settings;
  }
  if (!raw) return settings;
  let parsed = null;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return settings;
  }
  if (!parsed || typeof parsed !== "object") return settings;
  const currency = String(parsed.currency || "").toUpperCase();
  if (currency === "EUR" || currency === "TRY") settings.currency = currency;
  for (const table of ["bulins", "profit"]) {
    const source = parsed[table];
    if (!source || typeof source !== "object") continue;
    for (const type of PROFIT_TYPES) {
      const row = source[type];
      if (!row || typeof row !== "object") continue;
      for (const key of PROFIT_DURATION_KEYS) {
        if (row[key] === undefined || row[key] === null) continue;
        // Keep the typed text, so a comma typed by the admin stays visible.
        settings[table][type][key] = String(row[key]);
      }
    }
  }
  return settings;
}

// Store the inputs on this computer. They are never uploaded anywhere.
function profitSaveSettings(settings) {
  try {
    localStorage.setItem(PROFIT_SETTINGS_KEY, JSON.stringify(settings));
    return true;
  } catch (err) {
    console.error("Failed to save the profit inputs:", err);
    return false;
  }
}

function profitSettingsHasValues(settings) {
  if (!settings) return false;
  for (const table of ["bulins", "profit"]) {
    const grid = settings[table];
    if (!grid) continue;
    for (const type of PROFIT_TYPES) {
      const row = grid[type];
      if (!row) continue;
      for (const key of PROFIT_DURATION_KEYS) {
        if (String(row[key] === undefined ? "" : row[key]).trim() !== "") {
          return true;
        }
      }
    }
  }
  return false;
}

// Whether an annulled policy still brought money in: the broker pays for it
// (the fault is the broker's), so the fee that was kept is income. The payer is
// stored in AnnulReason ("broker" / "worker" / "none"); a cancellation with no
// fault, or with the worker at fault, refunds the price and is left out.
function profitAnnulmentIsBrokerFault(policy) {
  return (
    Number(policy && policy.Annulled) === 1 &&
    String((policy && policy.AnnulReason) || "").trim().toLowerCase() === "broker"
  );
}

// The express fee recorded on a policy. ExpressFee is only written for express
// orders; OrderType is the flag and the amount is kept as the recorded fee
// component (folded into Price at creation).
function profitExpressFee(policy) {
  if (!policy) return 0;
  const fee = profitNumber(policy.ExpressFee);
  if (!Number.isFinite(fee) || fee <= 0) return 0;
  const flagged =
    String((policy.OrderType || "")).trim().toLowerCase() === "express";
  return flagged || fee > 0 ? fee : 0;
}

// The euro price of a lira policy: the walk-in tariff of its branch for the
// same vehicle type and duration, i.e. what the very same policy costs in
// euros. A branch or a type/duration with no tariff row has no euro price, so
// the policy cannot be measured and is only counted for the "not included"
// note.
function profitEuroPrice(policy, tariffs) {
  const branch = String((policy && policy.Branch) || "").trim();
  const table = tariffs && branch ? tariffs[branch] : null;
  if (!table) return NaN;
  const row = table[profitPolicyType(policy ? policy.Otomobil : "")];
  const value = row ? profitNumber(row[profitDurationKey(policy ? policy.Duration : "")]) : NaN;
  return Number.isFinite(value) ? value : NaN;
}

// One policy's contribution to the report. `options.income` replaces the
// recorded price (a lira policy reported in euros) and `options.annulled` marks
// the annulled policy the broker paid for.
function profitPolicyAmounts(policy, settings, options = {}) {
  const price = profitNumber(policy ? policy.Price : "");
  const expressFee = profitExpressFee(policy);
  const type = profitPolicyType(policy ? policy.Otomobil : "");
  const durationKey = profitDurationKey(policy ? policy.Duration : "");
  const annulled =
    options.annulled === true || Number(policy && policy.Annulled) === 1;
  // Income is the recorded price of the policy, unless the caller hands over
  // the euro price of a lira sale. A normal EUR express policy's Price already
  // includes the fee; the converted lira tariff does not, so the recorded EUR
  // fee is added there explicitly. The Bulins cost stays the tariff grid, so
  // the whole express fee lands in clean profit.
  const converted = Number.isFinite(options.income);
  const baseIncome = converted
    ? options.income
    : Number.isFinite(price)
      ? price
      : 0;
  const income = baseIncome + (converted ? expressFee : 0);
  const broker = profitPolicyIsBroker(policy);
  // An annulled policy never flew: what is left on the row is the fee the
  // company kept, that fee is the income, and nothing is paid to Bulins for it.
  if (annulled) {
    return {
      type,
      durationKey,
      broker,
      annulled: true,
      priced: true,
      income,
      bulins: 0,
      profit: income,
    };
  }
  const cell = (table) => {
    const grid = settings ? settings[table] : null;
    const row = grid ? grid[type] : null;
    return row ? row[durationKey] : "";
  };
  const bulinsPrice = profitNumber(cell("bulins"));
  const smallProfit = profitNumber(cell("profit"));
  const priced = Number.isFinite(bulinsPrice);
  const small = Number.isFinite(smallProfit) ? smallProfit : 0;
  // The three lines of the report, per policy - each computed as it is written:
  //   Income         = price
  //   Bulins payment = Bulins price - small profit
  //   Clean profit   = price - Bulins price + small profit
  // Income is the policy's own price (the report sums it over the period), so it
  // never depends on the two lines below it. The small profit is the per-policy
  // value of the table (the stored key stays "profit") and it is our part of the
  // Bulins price; a blank cell means nothing is kept back, so the whole Bulins
  // price is paid. Because the small profit is subtracted once and added once,
  // Bulins payment + clean profit = price = income. A policy with no Bulins price
  // for its type and duration cannot be measured against the tariff, so it is
  // left out of every figure and only counted for the "not included" note.
  const bulins = priced ? bulinsPrice - small : 0;
  const profit = priced ? income - bulinsPrice + small : 0;
  return {
    type,
    durationKey,
    broker,
    annulled: false,
    priced,
    income,
    bulins,
    profit,
  };
}

function profitEmptyTotals() {
  return { policies: 0, income: 0, bulins: 0, profit: 0 };
}

function profitAddTotals(totals, amounts) {
  totals.policies += 1;
  totals.income += amounts.income;
  totals.bulins += amounts.bulins;
  totals.profit += amounts.profit;
  return totals;
}

function profitFinalTotals(totals) {
  return {
    policies: totals.policies,
    income: profitRound(totals.income),
    bulins: profitRound(totals.bulins),
    profit: profitRound(totals.profit),
  };
}

// Bucket helper: one totals row per key (a day, a month, a type, a duration).
function profitBucket(map, key, amounts) {
  let bucket = map.get(key);
  if (!bucket) {
    bucket = profitEmptyTotals();
    map.set(key, bucket);
  }
  profitAddTotals(bucket, amounts);
  return bucket;
}

function profitBest(rows, key) {
  let best = null;
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!best || Number(row[key]) > Number(best[key])) best = row;
  }
  return best;
}

function profitMargin(profit, income) {
  const total = Number(income);
  if (!Number.isFinite(total) || total === 0) return "";
  const value = Math.round((Number(profit) / total) * 1000) / 10;
  return Number.isFinite(value) ? `${value}%` : "";
}

// The expenses and the hand-overs of the period, in the report's own currency.
// The report sums one currency (see the settings card) while the drawer's
// ledger holds EUR and TRY; an expense has no branch tariff to price it in the
// other currency the way a lira policy does, so the other currency is counted
// and mentioned - never converted and never guessed.
// `cashFlow` is the server's payload, `{ error }` when the read failed, or null
// before anything was read (then the section is left out entirely).
function profitCashStats(cashFlow, currency) {
  if (cashFlow === null || cashFlow === undefined) return null;
  if (cashFlow.error) return { error: String(cashFlow.error) };

  const other = currency === "TRY" ? "EUR" : "TRY";
  const amountOf = (bucket) => {
    const value = Number(bucket && bucket[currency]);
    return Number.isFinite(value) ? value : 0;
  };
  // Rows of the report's own currency, and rows of the other one (which the
  // figures leave out).
  const countOf = (bucket) => {
    const value = Number(bucket && bucket[currency]);
    return Number.isFinite(value) ? value : 0;
  };
  const otherCountOf = (bucket) => {
    const value = Number(bucket && bucket[other]);
    return Number.isFinite(value) ? value : 0;
  };

  const expenses = cashFlow.expenses || {};
  const handovers = cashFlow.handovers || {};
  const broker = cashFlow.brokerHandovers || {};
  const branches = (Array.isArray(cashFlow.byBranch) ? cashFlow.byBranch : [])
    .map((row) => ({
      branch: String((row && row.branch) || ""),
      expenses: amountOf(row && row.expenses),
      handedOver: amountOf(row && row.handedOver),
      returned: amountOf(row && row.returned),
      outstanding: amountOf(row && row.outstanding),
    }))
    .filter(
      (row) => row.expenses || row.handedOver || row.returned || row.outstanding
    )
    .sort((a, b) => String(a.branch).localeCompare(String(b.branch)));

  return {
    error: "",
    currency,
    // Every row of the section that is in the other currency. They are left out
    // of the figures, so the view can say how many there were.
    otherCurrencyRows:
      otherCountOf(expenses.counts) +
      otherCountOf(handovers.counts) +
      otherCountOf(handovers.returnedCounts) +
      otherCountOf(broker.counts),
    expenses: {
      amount: amountOf(expenses.total),
      count: countOf(expenses.counts),
    },
    handedOver: {
      amount: amountOf(handovers.handedOver),
      count: countOf(handovers.counts),
      fromDrawer: amountOf(handovers.handedOverDrawer),
      fromBrokerCash: amountOf(handovers.handedOverBrokerCash),
    },
    returned: {
      amount: amountOf(handovers.returned),
      count: countOf(handovers.returnedCounts),
      toBank: amountOf(handovers.returnedToBank),
    },
    outstanding: { amount: amountOf(handovers.outstanding) },
    undone: {
      amount: amountOf(handovers.undone),
      count: countOf(handovers.undoneCounts),
    },
    broker: {
      amount: amountOf(broker.handedOver),
      count: countOf(broker.counts),
    },
    branches,
  };
}

// The money that came in from brokers, tied to the billing period it was paid
// for (`GET /reports/bill-payments`). The payload's money figures are
// { EUR, TRY } buckets: the report's own currency is summed and the other one
// is only counted, exactly like the cash-outflow figures above.
function profitInflowStats(payload, currency) {
  if (payload === null || payload === undefined) return null;
  if (payload.error) return { error: String(payload.error) };

  const other = currency === "TRY" ? "EUR" : "TRY";
  const amountOf = (bucket) => {
    const value = Number(bucket && bucket[currency]);
    return Number.isFinite(value) ? value : 0;
  };
  const countOf = (bucket) => {
    const value = Number(bucket && bucket[currency]);
    return Number.isFinite(value) ? value : 0;
  };
  const otherCountOf = (bucket) => {
    const value = Number(bucket && bucket[other]);
    return Number.isFinite(value) ? value : 0;
  };
  const byType = payload.byType || {};
  const typeCounts = payload.typeCounts || {};
  const periods = (Array.isArray(payload.periods) ? payload.periods : [])
    .map((row) => ({
      periodStart: String((row && row.periodStart) || ""),
      periodEnd: String((row && row.periodEnd) || ""),
      amount: amountOf(row && row.total),
      count: countOf(row && row.counts),
      cash: amountOf(row && row.byType && row.byType.increase),
      handover: amountOf(row && row.byType && row.byType.handover),
    }))
    .filter((row) => row.amount || row.count);

  return {
    error: "",
    currency,
    otherCurrencyRows: otherCountOf(payload.counts),
    total: {
      amount: amountOf(payload.total),
      count: countOf(payload.counts),
    },
    cash: {
      amount: amountOf(byType.increase),
      count: countOf(typeCounts.increase),
    },
    handover: {
      amount: amountOf(byType.handover),
      count: countOf(typeCounts.handover),
    },
    periods,
  };
}

// The whole report for one period, computed in the browser from the insurance
// rows, the local inputs and the branch tariffs (used to price a lira policy in
// euros). Nothing is written back to the server. `cashFlow` is the period's cash
// outflow payload (expenses and hand-overs) and `inflow` the broker payments
// tied to the billing periods of the selection (GET /reports/bill-payments);
// both are reported beside the profit figures, never netted into them, and a
// failed read only costs its own section.
function profitReport(insurances, settings, from, to, tariffs, cashFlow, inflow) {
  const currency = String(
    settings && settings.currency ? settings.currency : "EUR"
  ).toUpperCase();
  const fromDay = profitDayOf(from);
  const toDay = profitDayOf(to) || fromDay;
  // The pickers always send From <= To, but a reversed pair is still read in
  // the order that describes a real period.
  const start = fromDay && toDay && fromDay > toDay ? toDay : fromDay;
  const end = fromDay && toDay && fromDay > toDay ? fromDay : toDay;

  const report = {
    currency,
    from: start,
    to: end,
    totals: profitEmptyTotals(),
    // Walk-in and broker policies share the same formula, but their prices come
    // from different lists, so their clean profit is also reported apart.
    walkIn: profitEmptyTotals(),
    broker: profitEmptyTotals(),
    days: [],
    months: [],
    types: [],
    durations: [],
    bestDay: null,
    bestMonth: null,
    // Policies of the period in another currency with no euro price of their
    // own: they are left out of every figure above, so the view can say how
    // many there are.
    otherCurrency: 0,
    // Policies of the period with no Bulins price for their type and duration.
    // They are left out of every figure (not guessed) and only counted here.
    unpriced: 0,
    // Annulled policies of the period that were refunded in full (no fault, or
    // the worker at fault). Only an annulment the broker pays for keeps money in
    // the company, so those are the ones that count.
    refunded: 0,
    // Medical insurance and civil liability policies of the period. This report
    // is the border tariff's margin (the Bulins price list is per vehicle type
    // and duration), and those products have no tariff rows - their price is
    // typed by hand - so they are counted here and left out of the figures
    // rather than being measured against a border price.
    otherKind: 0,
  };

  const dayBuckets = new Map();
  const monthBuckets = new Map();
  const typeBuckets = new Map();
  const durationBuckets = new Map();

  for (const policy of Array.isArray(insurances) ? insurances : []) {
    if (!policy) continue;
    // A deleted policy is undone: no money, no blanc.
    if (Number(policy.Deleted) === 1) continue;
    const day = profitDayOf(policy.CreationDate);
    if (!day) continue;
    if (start && day < start) continue;
    if (end && day > end) continue;
    // Only the tariff-priced product belongs in this report (see otherKind).
    if (!kindUsesTariffs(policy.Kind)) {
      report.otherKind += 1;
      continue;
    }
    const annulled = Number(policy.Annulled) === 1;
    // An annulled policy counts only when the broker pays for it (broker
    // fault): the fee that was kept is income and nothing is paid to Bulins for
    // a policy that never flew. A refunded annulment is not money the company
    // kept, so it is left out and only counted for the note.
    if (annulled && !profitAnnulmentIsBrokerFault(policy)) {
      report.refunded += 1;
      continue;
    }
    const policyCurrency = String(policy.CurrencyType || "EUR").toUpperCase();
    let euroIncome = NaN;
    if (policyCurrency !== currency) {
      // A lira sale is reported in euros at the branch tariff of its type and
      // duration - the same policy, the same money - so it is never dropped from
      // a euro report. Any other currency, and a fee kept in another currency,
      // has no euro price here.
      euroIncome =
        !annulled && currency === "EUR" && policyCurrency === "TRY"
          ? profitEuroPrice(policy, tariffs)
          : NaN;
      if (!Number.isFinite(euroIncome)) {
        report.otherCurrency += 1;
        continue;
      }
    }

    const amounts = profitPolicyAmounts(policy, settings, {
      annulled,
      income: euroIncome,
    });
    // No Bulins price for this type and duration: the policy cannot be priced
    // against the tariff, so it is left out of every figure instead of being
    // guessed (counted for the "not included" note).
    if (!amounts.priced) {
      report.unpriced += 1;
      continue;
    }
    profitAddTotals(report.totals, amounts);
    profitAddTotals(amounts.broker ? report.broker : report.walkIn, amounts);
    profitBucket(dayBuckets, day, amounts);
    profitBucket(monthBuckets, day.slice(0, 7), amounts);
    profitBucket(typeBuckets, amounts.type, amounts);
    profitBucket(durationBuckets, amounts.durationKey, amounts);
  }

  report.totals = profitFinalTotals(report.totals);
  report.walkIn = profitFinalTotals(report.walkIn);
  report.broker = profitFinalTotals(report.broker);
  report.days = Array.from(dayBuckets.keys())
    .sort()
    .map((date) => ({ date, ...profitFinalTotals(dayBuckets.get(date)) }));
  report.months = Array.from(monthBuckets.keys())
    .sort()
    .map((month) => ({ month, ...profitFinalTotals(monthBuckets.get(month)) }));
  report.types = PROFIT_TYPES.filter((type) => typeBuckets.has(type)).map(
    (type) => ({ type, ...profitFinalTotals(typeBuckets.get(type)) })
  );
  report.durations = PROFIT_DURATION_KEYS.filter((key) =>
    durationBuckets.has(key)
  ).map((key) => ({
    duration: key,
    ...profitFinalTotals(durationBuckets.get(key)),
  }));
  report.bestDay = profitBest(report.days, "profit");
  report.bestMonth = profitBest(report.months, "profit");
  // The money that left the branches in the same period, in the report's own
  // currency. It stays out of every figure above: an expense is money spent, a
  // hand-over is money resting with a person, and neither is a policy's margin.
  report.cash = profitCashStats(cashFlow, currency);
  // The money that came in from brokers for the billing period(s) of the
  // selection, read next to the profit and never added to it.
  report.inflow = profitInflowStats(inflow, currency);
  return report;
}

// ---------------------------------------------------------------------------
// Profits: period helpers
// ---------------------------------------------------------------------------
function profitMonthStart(iso) {
  const day = profitDayOf(iso);
  return day ? `${day.slice(0, 7)}-01` : "";
}

function profitMonthEnd(iso) {
  const day = profitDayOf(iso);
  if (!day) return "";
  // Day 0 of the NEXT month is the last day of this one.
  return localDateString(
    new Date(Number(day.slice(0, 4)), Number(day.slice(5, 7)), 0)
  );
}

function profitShiftDays(iso, days) {
  const day = profitDayOf(iso);
  if (!day) return localDateString();
  const [y, m, d] = day.split("-").map(Number);
  return localDateString(new Date(y, m - 1, d + Number(days || 0)));
}

// Calendar days in [from, to], at least 1.
function profitDaysBetween(fromIso, toIso) {
  const from = profitDayOf(fromIso);
  const to = profitDayOf(toIso);
  if (!from || !to) return 1;
  const a = new Date(
    Number(from.slice(0, 4)),
    Number(from.slice(5, 7)) - 1,
    Number(from.slice(8, 10))
  );
  const b = new Date(
    Number(to.slice(0, 4)),
    Number(to.slice(5, 7)) - 1,
    Number(to.slice(8, 10))
  );
  return Math.max(
    1,
    Math.round((b.getTime() - a.getTime()) / 86400000) + 1
  );
}

function profitShiftMonth(iso, delta) {
  const day = profitMonthStart(iso) || profitMonthStart(localDateString());
  const months =
    Number(day.slice(0, 4)) * 12 + Number(day.slice(5, 7)) - 1 + Number(delta || 0);
  const year = Math.floor(months / 12);
  const month = ((months % 12) + 12) % 12;
  return `${year}-${String(month + 1).padStart(2, "0")}-01`;
}

// Whether a period is one day, one whole calendar month or something else.
function profitRangeMode(fromIso, toIso) {
  const from = profitDayOf(fromIso);
  const to = profitDayOf(toIso) || from;
  if (!from) return "custom";
  if (from === to) return "day";
  if (from === profitMonthStart(from) && to === profitMonthEnd(from)) {
    return "month";
  }
  return "custom";
}

// The period a step button moves to: a day by one day, a whole month by one
// month, any other period by its own length (so paging keeps the range size).
function profitShiftRange(fromIso, toIso, direction) {
  const step = direction < 0 ? -1 : 1;
  const from = profitDayOf(fromIso) || localDateString();
  const to = profitDayOf(toIso) || from;
  if (from === to) {
    const day = step < 0 ? previousLocalDate(from) : nextLocalDate(from);
    return { from: day, to: day };
  }
  if (profitRangeMode(from, to) === "month") {
    const month = profitShiftMonth(from, step);
    return { from: month, to: profitMonthEnd(month) };
  }
  const span = profitDaysBetween(from, to) * step;
  return { from: profitShiftDays(from, span), to: profitShiftDays(to, span) };
}

// The period a date picker asks for. `which` is "from" or "to" and `period` is
// the period on screen: the other end follows only while the report is on a
// single day, so widening a range never happens by accident, and a reversed
// pair is read as the period it describes instead of an empty one. A field the
// admin has not finished typing (no readable day) keeps the period as it is.
function profitPickedPeriod(which, value, period) {
  const day = profitDayOf(value);
  const from = profitDayOf(period && period.from);
  const to = profitDayOf(period && period.to) || from;
  if (!day) return { from, to };
  if (which === "to") {
    return { from: from && day < from ? day : from, to: day };
  }
  const single = !to || from === to;
  const nextTo = single ? day : to;
  return { from: day, to: nextTo && nextTo < day ? day : nextTo };
}

// A fresh-enough copy of every live insurance. The endpoint is admin-only and
// the Profits tab is part of the admin navigation.
async function profitInsuranceRows(force) {
  const now = Date.now();
  if (
    !force &&
    profitInsurancesCache &&
    now - profitInsurancesCacheAt < PROFIT_INSURANCE_TTL_MS
  ) {
    return profitInsurancesCache;
  }
  const data = await api("/admin/insurances");
  const rows = Array.isArray(data && data.insurances) ? data.insurances : [];
  profitInsurancesCache = rows;
  profitInsurancesCacheAt = Date.now();
  return rows;
}

// The walk-in tariff of every branch a lira policy was sold at, so a lira sale
// can be reported in euros. Read once and kept until Refresh; a branch that
// cannot be read stays unknown, and its lira policies are only counted for the
// "not included" note - never guessed.
let profitTariffsCache = null;
async function profitBranchTariffs(insurances, force) {
  if (force || !profitTariffsCache) profitTariffsCache = {};
  const tariffs = profitTariffsCache;
  const branches = new Set();
  for (const policy of Array.isArray(insurances) ? insurances : []) {
    if (!policy) continue;
    if (String(policy.CurrencyType || "EUR").toUpperCase() !== "TRY") continue;
    const branch = String(policy.Branch || "").trim();
    if (branch) branches.add(branch);
  }
  for (const branch of branches) {
    if (branch in tariffs) continue;
    try {
      const data = await api(`/tariffs/branch/${encodeURIComponent(branch)}`);
      tariffs[branch] = (data && data.pricing) || {};
    } catch (err) {
      console.warn("Failed to read the branch tariff:", err);
      tariffs[branch] = {};
    }
  }
  return tariffs;
}

// The expenses and the hand-overs of a period come from GET
// /reports/cash-outflow (Requests/Reports.js in the server), which works them
// out from the drawer's ledger. The payload is kept per period while the tab is
// open, so walking back and forth between two periods does not ask again;
// Refresh drops the cache. Only the last few periods are kept: a window that is
// left open for days must not grow forever.
const PROFIT_CASH_FLOW_CACHE_MAX = 12;
let profitCashFlowCache = new Map();

async function profitCashFlow(from, to) {
  const start = profitDayOf(from);
  if (!start) return null;
  const end = profitDayOf(to) || start;
  // The pickers always send From <= To, but a reversed pair still describes a
  // real period - the same way profitReport reads it.
  const range =
    start > end
      ? { from: end, to: start }
      : { from: start, to: end };
  const key = `${range.from}|${range.to}`;
  if (profitCashFlowCache.has(key)) return profitCashFlowCache.get(key);
  const payload = await api(
    `/reports/cash-outflow?from=${encodeURIComponent(
      range.from
    )}&to=${encodeURIComponent(range.to)}`
  );
  profitCashFlowCache.set(key, payload);
  // A Map keeps insertion order, so the oldest period is the first key.
  while (profitCashFlowCache.size > PROFIT_CASH_FLOW_CACHE_MAX) {
    profitCashFlowCache.delete(profitCashFlowCache.keys().next().value);
  }
  return payload;
}

// The cash that came in from brokers, tied to the BILLING PERIOD each payment
// was made for, comes from GET /reports/bill-payments (Requests/Reports.js in
// the server). A period is included when it overlaps the selected range, so
// picking 1..14 Dec shows that bill's payments and the whole month shows both
// periods of it. Cached per period like the cash flow; Refresh drops the cache.
const PROFIT_BILL_PAYMENTS_CACHE_MAX = 12;
let profitBillPaymentsCache = new Map();

async function profitBillPayments(from, to) {
  const start = profitDayOf(from);
  if (!start) return null;
  const end = profitDayOf(to) || start;
  const range =
    start > end ? { from: end, to: start } : { from: start, to: end };
  const key = `${range.from}|${range.to}`;
  if (profitBillPaymentsCache.has(key)) return profitBillPaymentsCache.get(key);
  const payload = await api(
    `/reports/bill-payments?from=${encodeURIComponent(
      range.from
    )}&to=${encodeURIComponent(range.to)}`
  );
  profitBillPaymentsCache.set(key, payload);
  while (profitBillPaymentsCache.size > PROFIT_BILL_PAYMENTS_CACHE_MAX) {
    profitBillPaymentsCache.delete(profitBillPaymentsCache.keys().next().value);
  }
  return payload;
}

// One editable grid (the Bulins prices or the small profits). `onValue(type,
// duration, text)` runs on every keystroke and only stores the text; `onEnter`
// runs the calculation when Enter is pressed in a cell.
function profitSettingsTable(title, grid, onValue, onEnter) {
  const block = el("div", null, { class: "profit-settings-block" });
  block.appendChild(el("h4", title));

  const table = el("table", null, { class: "profit-input-table" });
  const thead = el("thead");
  const head = el("tr");
  head.appendChild(el("th", t("profits.type")));
  for (const key of PROFIT_DURATION_KEYS) {
    head.appendChild(el("th", profitDurationLabel(key)));
  }
  thead.appendChild(head);
  table.appendChild(thead);

  const tbody = el("tbody");
  for (const type of PROFIT_TYPES) {
    const row = el("tr");
    row.appendChild(el("th", profitTypeLabel(type), { scope: "row" }));
    for (const key of PROFIT_DURATION_KEYS) {
      const value = grid && grid[type] ? grid[type][key] : "";
      const cellInput = input("text", value === undefined ? "" : value);
      cellInput.className = "profit-input";
      cellInput.inputMode = "decimal";
      cellInput.autocomplete = "off";
      cellInput.setAttribute(
        "aria-label",
        `${profitTypeLabel(type)} · ${profitDurationLabel(key)}`
      );
      cellInput.addEventListener("input", () =>
        onValue(type, key, cellInput.value)
      );
      // Enter runs the calculation without leaving the cell.
      cellInput.addEventListener("keydown", (event) => {
        if (event.key !== "Enter") return;
        event.preventDefault();
        if (typeof onEnter === "function") onEnter();
      });
      const cell = el("td");
      cell.appendChild(cellInput);
      row.appendChild(cell);
    }
    tbody.appendChild(row);
  }
  table.appendChild(tbody);
  block.appendChild(table);
  return block;
}

// The six columns every breakdown table shares: the row's own name, the counted
// policies, the money they brought in, the Bulins payment, the clean profit and
// the margin that is left of the income.
function profitBreakdownColumns(currency, labelKey) {
  const moneyColumn = (key, label) => ({
    key,
    label: `${label} (${currency})`,
    format: (value) => profitMoney(value),
  });
  return [
    { key: "label", label: t(labelKey) },
    {
      key: "policies",
      label: t("profits.policies"),
      format: (value) => profitCount(value),
    },
    moneyColumn("income", t("profits.totalIncome")),
    moneyColumn("bulins", t("profits.bulinsPayment")),
    moneyColumn("profit", t("profits.profit")),
    { key: "margin", label: t("profits.margin") },
  ];
}

// A breakdown row carries no margin of its own: it is worked out from the row's
// own clean profit and income.
function profitWithMargin(rows) {
  return rows.map((row) => ({
    ...row,
    margin: profitMargin(row.profit, row.income),
  }));
}

// The "By payment channel" card. Walk-in and broker policies share the formula
// but not the price, so their figures are read side by side - in the row of
// totals at the top of the report, not in a table at its very bottom.
function profitChannelCard(report) {
  const card = el("div", null, { class: "stat-card profit-channel-card" });
  card.appendChild(el("h3", t("profits.byChannel")));
  card.appendChild(
    renderTable(
      profitWithMargin([
        { ...report.walkIn, label: t("profits.walkIn") },
        { ...report.broker, label: t("profits.broker") },
      ]),
      profitBreakdownColumns(report.currency, "profits.channel"),
      null,
      null,
      null,
      { tableId: "profitsByChannel" }
    )
  );
  return card;
}

// The daily table folds into its heading, exactly like the Current cash ledger
// sections: a month of selling days is the longest table of the tab, while the
// cards above it already carry the totals. The heading keeps the number of
// selling days in view, and the fold stays as the admin left it when the period
// changes (the report nodes are rebuilt on every change).
function profitDailySection(report, table) {
  const details = el("details", null, {
    class: "collapsible-section",
  });
  details.open = profitDailyOpen === true;
  details.addEventListener("toggle", () => {
    profitDailyOpen = details.open;
  });
  const summary = el("summary", t("profits.dailyReport"));
  summary.appendChild(
    el("span", ` — ${report.days.length} ${t("profits.days")}`, {
      class: "collapsible-counts",
    })
  );
  details.appendChild(summary);
  const body = el("div", null, { class: "collapsible-body" });
  body.appendChild(table);
  details.appendChild(body);
  return details;
}

// The statistics half of the report: the best day and month, the averages and
// the two breakdown tables (by vehicle type and by duration). The payment
// channels are not repeated here - they have their own card at the top.
function profitStatisticsNodes(report) {
  const currency = report.currency;
  const nodes = [];
  const days = profitDaysBetween(report.from, report.to);
  const amount = (value) => `${profitMoney(value)} ${currency}`;

  nodes.push(el("h3", t("profits.statistics")));
  const stats = el("div", null, { class: "stat-grid" });
  const stat = (label, value, hint) => {
    const attrs = { class: "stat-card" };
    if (hint) attrs.title = hint;
    const box = el("div", null, attrs);
    box.appendChild(el("h3", label));
    box.appendChild(el("p", value));
    stats.appendChild(box);
  };
  stat(
    t("profits.bestDay"),
    report.bestDay
      ? `${formatDateOnly(report.bestDay.date)} · ${amount(report.bestDay.profit)}`
      : t("noData")
  );
  stat(
    t("profits.bestMonth"),
    report.bestMonth
      ? `${dateFieldMonthLabel(`${report.bestMonth.month}-01`)} · ${amount(
          report.bestMonth.profit
        )}`
      : t("noData")
  );
  stat(t("profits.sellingDays"), `${report.days.length} / ${days}`);
  stat(
    t("profits.avgProfitPerPolicy"),
    amount(
      report.totals.policies
        ? profitRound(report.totals.profit / report.totals.policies)
        : 0
    )
  );
  stat(
    t("profits.avgIncomePerPolicy"),
    amount(
      report.totals.policies
        ? profitRound(report.totals.income / report.totals.policies)
        : 0
    )
  );
  stat(
    t("profits.avgProfitPerDay"),
    amount(
      report.days.length
        ? profitRound(report.totals.profit / report.days.length)
        : 0
    )
  );
  nodes.push(stats);

  nodes.push(el("h3", t("profits.byType")));
  nodes.push(
    renderTable(
      profitWithMargin(
        report.types.map((row) => ({
          ...row,
          label: profitTypeLabel(row.type),
        }))
      ),
      profitBreakdownColumns(currency, "profits.type"),
      null,
      null,
      null,
      { tableId: "profitsByType" }
    )
  );

  nodes.push(el("h3", t("profits.byDuration")));
  nodes.push(
    renderTable(
      profitWithMargin(
        report.durations.map((row) => ({
          ...row,
          label: profitDurationLabel(row.duration),
        }))
      ),
      profitBreakdownColumns(currency, "profits.byDuration"),
      null,
      null,
      null,
      { tableId: "profitsByDuration" }
    )
  );

  return nodes;
}

// The cash that came in from brokers for the billing period(s) of the
// selection, in its own section: it is read next to the profit the period made
// - never added to or subtracted from it. The cards give the total and its two
// sources (branch cash, handover to the owner); the table names each billing
// period the selected range overlaps, so the money can be tied to its period.
function profitInflowNodes(report) {
  const inflow = report.inflow;
  if (!inflow) return [];
  const currency = report.currency;
  const nodes = [];
  nodes.push(el("h3", t("profits.inflowSection")));
  nodes.push(el("p", t("profits.inflowHint"), { class: "muted profit-period-line" }));

  if (inflow.error) {
    nodes.push(
      el(
        "p",
        `${t("errorPrefix")}: ${translateError(inflow.error)}`,
        { class: "profit-warning" }
      )
    );
    return nodes;
  }

  const amount = (value) => `${profitMoney(value)} ${currency}`;
  const grid = el("div", null, { class: "stat-grid" });
  const card = (label, value, hint) => {
    const attrs = { class: "stat-card" };
    if (hint) attrs.title = hint;
    const box = el("div", null, attrs);
    box.appendChild(el("h3", label));
    box.appendChild(el("p", value, { class: "big" }));
    grid.appendChild(box);
  };
  card(
    t("profits.inflowTotal"),
    amount(inflow.total.amount),
    fmt(t("profits.inflowTotalHint"), {
      n: profitCount(inflow.total.count),
    })
  );
  card(
    t("profits.inflowCash"),
    amount(inflow.cash.amount),
    fmt(t("profits.inflowCashHint"), { n: profitCount(inflow.cash.count) })
  );
  card(
    t("profits.inflowHandover"),
    amount(inflow.handover.amount),
    fmt(t("profits.inflowHandoverHint"), {
      n: profitCount(inflow.handover.count),
    })
  );
  nodes.push(grid);

  const moneyColumn = (key, label) => ({
    key,
    label: `${label} (${currency})`,
    format: (value) => profitMoney(value),
  });
  nodes.push(el("h3", t("profits.inflowByPeriod")));
  if (!inflow.periods.length) {
    nodes.push(
      el("p", t("profits.inflowEmpty"), { class: "muted profit-period-line" })
    );
  } else {
    nodes.push(
      renderTable(
        inflow.periods.map((row) => ({
          ...row,
          label: `${formatDateOnly(row.periodStart)} – ${formatDateOnly(
            row.periodEnd
          )}`,
        })),
        [
          { key: "label", label: t("profits.inflowPeriod") },
          {
            key: "count",
            label: t("profits.inflowPayments"),
            format: (value) => profitCount(value),
          },
          moneyColumn("amount", t("profits.inflowTotal")),
          moneyColumn("cash", t("profits.inflowCash")),
          moneyColumn("handover", t("profits.inflowHandover")),
        ]
      )
    );
  }
  if (inflow.otherCurrencyRows > 0) {
    nodes.push(
      el(
        "p",
        fmt(t("profits.inflowOtherCurrency"), {
          n: profitCount(inflow.otherCurrencyRows),
        }),
        { class: "muted profit-period-line" }
      )
    );
  }
  return nodes;
}

// The expenses and the hand-overs of the period, in their own section: they are
// what left the branches next to the profit the policies made, so they are read
// side by side with it - never added to or subtracted from it. Every figure is
// in the report's currency; the rows of the other currency are counted in a note
// instead of being converted at a rate nobody typed in.
function profitCashNodes(report) {
  const cash = report.cash;
  if (!cash) return [];
  const currency = report.currency;
  const nodes = [];
  nodes.push(el("h3", t("profits.cashSection")));
  nodes.push(el("p", t("profits.cashHint"), { class: "muted profit-period-line" }));

  if (cash.error) {
    nodes.push(
      el(
        "p",
        `${t("errorPrefix")}: ${translateError(cash.error)}`,
        { class: "profit-warning" }
      )
    );
    return nodes;
  }

  const amount = (value) => `${profitMoney(value)} ${currency}`;
  const grid = el("div", null, { class: "stat-grid" });
  const card = (label, value, hint) => {
    const attrs = { class: "stat-card" };
    if (hint) attrs.title = hint;
    const box = el("div", null, attrs);
    box.appendChild(el("h3", label));
    box.appendChild(el("p", value, { class: "big" }));
    grid.appendChild(box);
  };
  card(
    t("profits.expenses"),
    amount(cash.expenses.amount),
    fmt(t("profits.expensesHint"), { n: profitCount(cash.expenses.count) })
  );
  card(
    t("profits.handedOverCash"),
    amount(cash.handedOver.amount),
    fmt(t("profits.handedOverCashHint"), {
      n: profitCount(cash.handedOver.count),
    })
  );
  card(
    t("profits.cashReturned"),
    amount(cash.returned.amount),
    fmt(t("profits.cashReturnedHint"), { n: profitCount(cash.returned.count) })
  );
  card(
    t("profits.stillHandedOver"),
    amount(cash.outstanding.amount),
    t("profits.stillHandedOverHint")
  );
  // A broker hand-over is money a broker paid the owner: it never left a branch
  // drawer, so it gets a card of its own instead of being mixed into the above.
  card(
    t("profits.brokerHandovers"),
    amount(cash.broker.amount),
    fmt(t("profits.brokerHandoversHint"), { n: profitCount(cash.broker.count) })
  );
  nodes.push(grid);

  const moneyColumn = (key, label) => ({
    key,
    label: `${label} (${currency})`,
    format: (value) => profitMoney(value),
  });
  nodes.push(el("h3", t("profits.cashByBranch")));
  if (!cash.branches.length) {
    nodes.push(el("p", t("profits.cashEmpty"), { class: "muted profit-period-line" }));
  } else {
    nodes.push(
      renderTable(
        cash.branches.map((row) => ({
          ...row,
          label: row.branch || t("profits.cashNoBranch"),
        })),
        [
          { key: "label", label: t("branch") },
          moneyColumn("expenses", t("profits.expenses")),
          moneyColumn("handedOver", t("profits.handedOverCash")),
          moneyColumn("returned", t("profits.cashReturned")),
          moneyColumn("outstanding", t("profits.stillHandedOver")),
        ]
      )
    );
  }
  // A hand-over deleted instead of returned brought its money back in full, so
  // it is explained rather than left as a mystery in the difference.
  if (cash.undone.count > 0) {
    nodes.push(
      el(
        "p",
        fmt(t("profits.cashUndone"), {
          n: profitCount(cash.undone.count),
          amount: amount(cash.undone.amount),
        }),
        { class: "muted profit-period-line" }
      )
    );
  }
  if (cash.otherCurrencyRows > 0) {
    nodes.push(
      el(
        "p",
        fmt(t("profits.cashOtherCurrency"), {
          n: profitCount(cash.otherCurrencyRows),
        }),
        { class: "muted profit-period-line" }
      )
    );
  }
  return nodes;
}

// The report itself: summary cards, the daily and monthly tables and the
// statistics. Every figure comes from the local inputs + the fetched policies.
function profitReportNodes(report) {
  const currency = report.currency;
  const amount = (value) => `${profitMoney(value)} ${currency}`;
  const nodes = [];

  const cards = el("div", null, { class: "stat-grid" });
  const card = (label, value, hint) => {
    const attrs = { class: "stat-card" };
    if (hint) attrs.title = hint;
    const box = el("div", null, attrs);
    box.appendChild(el("h3", label));
    box.appendChild(el("p", value, { class: "big" }));
    cards.appendChild(box);
  };
  card(
    t("profits.totalIncome"),
    amount(report.totals.income),
    t("profits.totalIncomeHint")
  );
  card(
    t("profits.bulinsPayment"),
    amount(report.totals.bulins),
    t("profits.bulinsPaymentHint")
  );
  card(t("profits.profit"), amount(report.totals.profit), t("profits.profitHint"));
  card(
    t("profits.policies"),
    profitCount(report.totals.policies),
    t("profits.policiesHint")
  );
  // The payment channels share the row with the totals: the split is read with
  // the figures it splits, not at the bottom of the report.
  cards.appendChild(profitChannelCard(report));
  nodes.push(cards);

  const days = profitDaysBetween(report.from, report.to);
  const range =
    `${formatDateOnly(report.from)} – ${formatDateOnly(report.to)}` +
    ` · ${days} ${t("profits.days")}`;
  nodes.push(
    el("p", `${t("profits.period")}: ${range}`, {
      class: "muted profit-period-line",
    })
  );
  // The formula in plain words, right under the figures it produced: a walk-in
  // and a broker policy are both price - Bulins price + small profit, only the
  // price comes from a different place.
  nodes.push(
    el("p", t("profits.calcHint"), {
      class: "muted profit-period-line profit-calc-hint",
    })
  );
  // What the report does and does not count, so nobody expects expenses or
  // hand-priced products in it.
  nodes.push(
    el("p", t("profits.scopeHint"), { class: "muted profit-period-line" })
  );
  if (report.refunded > 0) {
    nodes.push(
      el("p", fmt(t("profits.refunded"), { n: report.refunded }), {
        class: "muted profit-period-line",
      })
    );
  }
  if (report.unpriced > 0) {
    nodes.push(
      el("p", fmt(t("profits.unpriced"), { n: report.unpriced }), {
        class: "profit-warning",
      })
    );
  }
  if (report.otherCurrency > 0) {
    nodes.push(
      el("p", fmt(t("profits.otherCurrency"), { n: report.otherCurrency }), {
        class: "muted profit-period-line",
      })
    );
  }
  if (report.otherKind > 0) {
    nodes.push(
      el("p", fmt(t("profits.otherKind"), { n: report.otherKind }), {
        class: "muted profit-period-line",
      })
    );
  }

  const moneyColumn = (key, label) => ({
    key,
    label: `${label} (${currency})`,
    format: (value) => profitMoney(value),
  });

  // The daily table is the long one, so it folds into its heading; the monthly
  // table stays out in the open, it has one row per month of the period.
  nodes.push(
    profitDailySection(
      report,
      renderTable(report.days, [
        {
          key: "date",
          label: t("date"),
          format: (value) => formatDateOnly(value),
        },
        {
          key: "policies",
          label: t("profits.policies"),
          format: (value) => profitCount(value),
        },
        moneyColumn("income", t("profits.totalIncome")),
        moneyColumn("bulins", t("profits.bulinsPayment")),
        moneyColumn("profit", t("profits.profit")),
      ])
    )
  );

  nodes.push(el("h3", t("profits.monthlyReport")));
  nodes.push(
    renderTable(
      report.months,
      [
        {
          key: "month",
          label: t("profits.month"),
          format: (value) => dateFieldMonthLabel(`${value}-01`),
        },
        {
          key: "policies",
          label: t("profits.policies"),
          format: (value) => profitCount(value),
        },
        moneyColumn("income", t("profits.totalIncome")),
        moneyColumn("bulins", t("profits.bulinsPayment")),
        moneyColumn("profit", t("profits.profit")),
      ]
    )
  );

  nodes.push(...profitStatisticsNodes(report));
  // The money that came in (by billing period) and the money that left the
  // branches close the report: they are read next to - never inside - the
  // profit above.
  nodes.push(...profitInflowNodes(report));
  nodes.push(...profitCashNodes(report));
  return nodes;
}

// The Profits tab. Everything is computed here, in this window: the server only
// supplies the insurance rows it always supplies, and the Bulins prices and
// small profits never leave localStorage.
async function profitsView() {
  const today = localDateString();
  const settings =
    profitSettingsCache || (profitSettingsCache = profitLoadSettings());
  if (!profitPeriodState) {
    profitPeriodState = { from: today, to: today };
  }
  const period = profitPeriodState;

  // ---- header: title + the period controls on the top right
  const titleBox = el("div", null, { class: "profit-heading-title" });
  titleBox.appendChild(el("h2", t("nav.profits")));
  titleBox.appendChild(el("p", t("profits.localOnly"), { class: "muted" }));

  const periodBox = el("div", null, { class: "profit-period" });
  const fromInput = input("date", period.from);
  const toInput = input("date", period.to);

  // ---- the period, and the report that follows it
  // Picking a date recalculates the report at once: the period is written into
  // one state object and only the report is re-rendered, so the tab is never
  // thrown away under the admin's hands - the pickers keep their focus while a
  // date is typed, the prices stay open and the fold of the daily table stays
  // as it was. (Calculate is about the prices, never about the period.)
  const modeButtons = [];
  function setActiveMode() {
    const mode = profitRangeMode(period.from, period.to);
    for (const item of modeButtons) {
      const active = item.mode === mode;
      item.button.className = active ? "branch-btn active" : "branch-btn";
      item.button.setAttribute("aria-pressed", active ? "true" : "false");
    }
  }
  function applyPeriod(next) {
    const from = profitDayOf(next.from) || period.from;
    const to = profitDayOf(next.to) || from;
    // Half-typed dates and re-clicks land on the period already on screen: no
    // figures change, so nothing is redrawn.
    if (from === period.from && to === period.to) return;
    period.from = from;
    period.to = to;
    fromInput.value = from;
    toInput.value = to;
    setActiveMode();
    renderReport().catch(showReportError);
  }

  // "input" fires on every completed pick (the calendar, the spin buttons, a
  // typed day), "change" once the field is left; both mean the same thing here,
  // and applyPeriod ignores a pick that did not change the period.
  fromInput.addEventListener("input", () =>
    applyPeriod(profitPickedPeriod("from", fromInput.value, period))
  );
  fromInput.addEventListener("change", () =>
    applyPeriod(profitPickedPeriod("from", fromInput.value, period))
  );
  toInput.addEventListener("input", () =>
    applyPeriod(profitPickedPeriod("to", toInput.value, period))
  );
  toInput.addEventListener("change", () =>
    applyPeriod(profitPickedPeriod("to", toInput.value, period))
  );

  // One step button on each side of the two pickers: a day period moves one
  // day, a whole month moves one month, any other period keeps its length.
  const step = (direction) => {
    applyPeriod(
      profitShiftRange(
        fromInput.value || period.from,
        toInput.value || period.to,
        direction
      )
    );
  };
  const previousBtn = el("button", "‹", {
    type: "button",
    class: "secondary date-step",
    title: t("profits.previousPeriod"),
  });
  previousBtn.setAttribute("aria-label", previousBtn.title);
  previousBtn.addEventListener("click", () => step(-1));
  const nextBtn = el("button", "›", {
    type: "button",
    class: "secondary date-step",
    title: t("profits.nextPeriod"),
  });
  nextBtn.setAttribute("aria-label", nextBtn.title);
  nextBtn.addEventListener("click", () => step(1));

  const dateNav = el("div", null, { class: "profit-date-nav" });
  dateNav.appendChild(previousBtn);
  dateNav.appendChild(field(t("profits.from"), fromInput));
  dateNav.appendChild(field(t("profits.to"), toInput));
  dateNav.appendChild(nextBtn);

  const activeMode = profitRangeMode(period.from, period.to);
  const modeRow = el("div", null, { class: "profit-period-modes" });
  for (const def of [
    { mode: "day", label: t("profits.day") },
    { mode: "month", label: t("profits.month") },
    { mode: "custom", label: t("profits.custom") },
  ]) {
    const isActive = def.mode === activeMode;
    const btn = el("button", def.label, {
      type: "button",
      class: isActive ? "branch-btn active" : "branch-btn",
      "aria-pressed": isActive ? "true" : "false",
    });
    btn.addEventListener("click", () => {
      const ref = fromInput.value || period.from || today;
      if (def.mode === "day") return applyPeriod({ from: ref, to: ref });
      if (def.mode === "month") {
        return applyPeriod({
          from: profitMonthStart(ref),
          to: profitMonthEnd(ref),
        });
      }
      applyPeriod({
        from: fromInput.value || ref,
        to: toInput.value || fromInput.value || ref,
      });
    });
    modeRow.appendChild(btn);
    // The active button follows the period, so a picked date that turns a day
    // into a range (or the other way round) is shown on the buttons as well.
    modeButtons.push({ mode: def.mode, button: btn });
  }

  const todayBtn = el("button", t("profits.today"), {
    type: "button",
    class: "secondary small",
  });
  todayBtn.addEventListener("click", () => applyPeriod({ from: today, to: today }));
  const monthBtn = el("button", t("profits.thisMonth"), {
    type: "button",
    class: "secondary small",
  });
  monthBtn.addEventListener("click", () =>
    applyPeriod({ from: profitMonthStart(today), to: profitMonthEnd(today) })
  );
  const refreshBtn = el("button", t("profits.refresh"), {
    type: "button",
    class: "secondary small",
  });
  // Refresh reads the policies again and redraws the report in place: the one
  // thing that needs a round trip must not cost the admin the tab they are on.
  refreshBtn.addEventListener("click", () => void reloadPolicies());
  async function reloadPolicies() {
    profitInsurancesCache = null;
    profitInsurancesCacheAt = 0;
    profitTariffsCache = null;
    // The period's expenses and hand-overs are read again too: the ledger may
    // have moved since the tab was opened.
    profitCashFlowCache.clear();
    profitBillPaymentsCache.clear();
    try {
      insurances = await profitInsuranceRows(true);
      loadError = null;
      tariffs = await profitBranchTariffs(insurances, true);
    } catch (err) {
      loadError = err;
    }
    renderReport().catch(showReportError);
  }

  const presets = el("div", null, { class: "profit-period-presets" });
  presets.appendChild(todayBtn);
  presets.appendChild(monthBtn);
  presets.appendChild(refreshBtn);

  periodBox.appendChild(modeRow);
  periodBox.appendChild(dateNav);
  periodBox.appendChild(presets);

  const headingRow = el("div", null, { class: "profit-heading-row" });
  headingRow.appendChild(titleBox);
  headingRow.appendChild(periodBox);

  // ---- the policies the report is computed from. A failed read must not hide
  // the local inputs: the admin can still fill them in and retry with Refresh.
  let insurances = null;
  let loadError = null;
  try {
    insurances = await profitInsuranceRows();
  } catch (err) {
    loadError = err;
  }
  // The branch tariffs are only needed to price a lira policy in euros, and they
  // are read after the policies: a failure there leaves those few policies in
  // the "not included" note instead of hiding the report.
  let tariffs = {};
  if (insurances) {
    try {
      tariffs = await profitBranchTariffs(insurances);
    } catch (err) {
      console.warn("Failed to read the branch tariffs:", err);
    }
  }

  // ---- the report. Redrawn on every period change, on Calculate and after
  // Refresh; it always reads the period on screen and the working copy of the
  // prices, so what is shown is never a leftover of another period. The expenses
  // and hand-overs of the period are a second read: the report is drawn at once
  // from the policies already in hand, then their section fills in when the
  // server answers. A failed read costs only that section.
  const reportHost = el("div", null, { class: "profit-report" });
  // Which render is the current one: a period picked while the cash flow of the
  // previous one is still loading must not be overwritten by that late answer.
  let renderSeq = 0;
  const showReportError = (err) =>
    toast(err && err.message ? err.message : String(err), "error");
  function drawReport(from, to, cashFlow, inflow) {
    reportHost.replaceChildren(
      ...profitReportNodes(
        profitReport(insurances, settings, from, to, tariffs, cashFlow, inflow)
      )
    );
  }
  async function renderReport() {
    const seq = ++renderSeq;
    if (!insurances) {
      reportHost.replaceChildren(
        el(
          "p",
          `${t("errorPrefix")}: ${translateError(
            loadError && loadError.message ? loadError.message : ""
          )}`,
          { class: "muted" }
        )
      );
      return;
    }
    const from = fromInput.value || period.from;
    const to = toInput.value || from;
    drawReport(from, to, null, null);
    // The expenses/hand-overs and the bill payments of the period are two
    // separate reads: a failed one only costs its own section.
    const [cashFlow, inflow] = await Promise.all([
      profitCashFlow(from, to).catch((err) => ({
        error: err && err.message ? err.message : "",
      })),
      profitBillPayments(from, to).catch((err) => ({
        error: err && err.message ? err.message : "",
      })),
    ]);
    if (seq !== renderSeq) return;
    drawReport(from, to, cashFlow, inflow);
  }

  // ---- the local inputs (never uploaded)
  const settingsCard = el("details", null, { class: "profit-settings-card" });
  settingsCard.open =
    profitSettingsOpen === null
      ? !profitSettingsHasValues(settings)
      : profitSettingsOpen;
  settingsCard.addEventListener("toggle", () => {
    profitSettingsOpen = settingsCard.open;
  });
  const settingsSummary = el("summary");
  settingsSummary.appendChild(el("h3", t("profits.settings")));
  settingsCard.appendChild(settingsSummary);

  const settingsBody = el("div", null, { class: "profit-settings-body" });
  settingsBody.appendChild(el("p", t("profits.settingsHint"), { class: "muted" }));

  const toolbar = el("div", null, { class: "profit-settings-toolbar" });
  const currencySelect = select(
    [
      { label: "EUR", value: "EUR" },
      { label: "TRY", value: "TRY" },
    ],
    settings.currency
  );
  currencySelect.addEventListener("change", () => {
    settings.currency = currencySelect.value;
    markDirty();
  });
  toolbar.appendChild(field(t("currency"), currencySelect));
  const saveStatus = el(
    "span",
    t(profitSettingsDirty ? "profits.unsaved" : "profits.saved"),
    { class: "muted profit-save-status" }
  );
  toolbar.appendChild(saveStatus);
  toolbar.appendChild(el("div", null, { class: "spacer" }));

  const calculateBtn = el("button", t("profits.calculate"), { type: "button" });
  calculateBtn.addEventListener("click", runCalculation);
  toolbar.appendChild(calculateBtn);
  settingsBody.appendChild(toolbar);

  // Typing a price only changes the working copy. Nothing is written to
  // localStorage until Calculate (or Enter in a cell) runs - and that is also
  // when the new prices are applied to the report. The period is the other way
  // round: it recalculates the report the moment a date is picked.
  function markDirty() {
    profitSettingsDirty = true;
    saveStatus.textContent = t("profits.unsaved");
  }
  function runCalculation() {
    const saved = profitSaveSettings(settings);
    profitSettingsDirty = !saved;
    saveStatus.textContent = t(saved ? "profits.saved" : "profits.unsaved");
    renderReport().catch(showReportError);
  }
  function storeValue(table, type, key, value) {
    settings[table][type][key] = value;
    markDirty();
  }

  const settingsTables = el("div", null, { class: "profit-settings-tables" });
  settingsTables.appendChild(
    profitSettingsTable(
      t("profits.bulinsTable"),
      settings.bulins,
      (type, key, value) => storeValue("bulins", type, key, value),
      runCalculation
    )
  );
  settingsTables.appendChild(
    profitSettingsTable(
      t("profits.profitTable"),
      settings.profit,
      (type, key, value) => storeValue("profit", type, key, value),
      runCalculation
    )
  );
  settingsBody.appendChild(settingsTables);
  settingsBody.appendChild(el("p", t("profits.emptyHint"), { class: "muted" }));
  settingsCard.appendChild(settingsBody);

  Content.replaceChildren(headingRow, settingsCard, reportHost);
  renderReport().catch(showReportError);
}

// ---------------------------------------------------------------------------
// Admin > Employee statistics
//
// How many insurances every employee wrote during each shift of a period, with
// the day and the night shift kept apart and the averages for each. The figures
// come from GET /reports/shifts (Requests/Reports.js in the server), which works
// them out from the policies' creation time, so every PC shows the same numbers
// and this tab cannot drift from the report the admins already trust.
//
// The shift window is the admin's choice (employeeStats-core.js): the day shift
// runs from the "day start" hour up to the "night start" hour and the night
// shift is the rest of the day, so it spans midnight. A policy written after
// midnight counts in the night shift of the day it started - the same rule the
// server applies, which is why the day/night split always adds up to the total.
// ---------------------------------------------------------------------------
let employeeStatsState = null;
let employeeStatsHoursOpen = null;
// Sort state of the three tables. Kept outside the render, so changing the
// period or leaving the tab and coming back keeps the chosen order.
const employeeStatsSort = {
  rows: { key: "date", dir: "asc" },
  employees: { key: "total", dir: "desc" },
  days: { key: "date", dir: "asc" },
};

// The period the tab opens on: the last 7 complete days, 07:30-19:30, and a
// shift ends after 6 hours without a new insurance.
function employeeStatsDefaults(today) {
  const period = employeeStatsDefaultPeriod(today);
  return {
    from: period.from,
    to: period.to,
    dayStart: EMPLOYEE_STATS_DEFAULT_DAY_START,
    nightStart: EMPLOYEE_STATS_DEFAULT_NIGHT_START,
    gap: EMPLOYEE_STATS_DEFAULT_GAP_MINUTES,
  };
}

// The role of the author as a word (Admin / Worker / Client). An author whose
// account no longer exists keeps a dash instead of a made-up role.
function employeeStatsRoleLabel(role) {
  if (role === null || role === undefined || role === "") return "—";
  const label = t(`role.${role}`, "");
  return label || String(role);
}

async function employeeStatisticsView() {
  const today = localDateString();
  const state =
    employeeStatsState || (employeeStatsState = employeeStatsDefaults(today));

  // Every control rebuilds the view from one state, exactly like the Profits
  // tab: the date pickers, the presets and the shift hours can never leave two
  // different periods on screen.
  const reload = (next) => {
    employeeStatsState = next;
    return employeeStatisticsView().catch((err) => toast(err.message, "error"));
  };

  // The report sits inside the Employees tab, so the back button returns to the
  // salary cards (a page-walk step back, like the mouse back button).
  const backBtn = el("button", `‹ ${t("employeeStats.back")}`, {
    type: "button",
    class: "secondary small",
  });
  backBtn.addEventListener("click", () => {
    const step = currentPageStep();
    if (step && step.kind === "employeeStats" && pageWalk.index > 0) {
      walkPagesBack();
    } else {
      runLoader(employeesView);
    }
  });
  const backRow = el("div", null, { class: "employee-stats-back" });
  backRow.appendChild(backBtn);

  const titleBox = el("div", null, { class: "profit-heading-title" });
  titleBox.appendChild(el("h2", t("nav.employeeStatistics")));
  titleBox.appendChild(el("p", t("employeeStats.hint"), { class: "muted" }));

  const fromInput = input("date", state.from);
  const toInput = input("date", state.to);
  const go = (from, to) => reload({ ...state, from, to });

  fromInput.addEventListener("change", () => {
    const from = fromInput.value || state.from;
    let to = toInput.value || state.to;
    if (from && to && to < from) to = from;
    go(from, to);
  });
  toInput.addEventListener("change", () => {
    let from = fromInput.value || state.from;
    const to = toInput.value || state.to;
    if (from && to && from > to) from = to;
    go(from, to);
  });

  // The step buttons move the whole period by its own length, so walking back
  // through the weeks (or days) needs one click per period.
  const step = (direction) => {
    const next = employeeStatsShiftPeriod(
      fromInput.value || state.from,
      toInput.value || state.to,
      direction
    );
    go(next.from, next.to);
  };
  const previousBtn = el("button", "‹", {
    type: "button",
    class: "secondary date-step",
    title: t("employeeStats.previousPeriod"),
  });
  previousBtn.setAttribute("aria-label", previousBtn.title);
  previousBtn.addEventListener("click", () => step(-1));
  const nextBtn = el("button", "›", {
    type: "button",
    class: "secondary date-step",
    title: t("employeeStats.nextPeriod"),
  });
  nextBtn.setAttribute("aria-label", nextBtn.title);
  nextBtn.addEventListener("click", () => step(1));

  const dateNav = el("div", null, { class: "profit-date-nav" });
  dateNav.appendChild(previousBtn);
  dateNav.appendChild(field(t("employeeStats.from"), fromInput));
  dateNav.appendChild(field(t("employeeStats.to"), toInput));
  dateNav.appendChild(nextBtn);

  const presetRow = el("div", null, { class: "profit-period-presets" });
  const addPreset = (label, preset) => {
    const btn = el("button", label, { type: "button", class: "secondary small" });
    btn.addEventListener("click", () => {
      const period = employeeStatsPeriodPreset(preset, localDateString());
      go(period.from, period.to);
    });
    presetRow.appendChild(btn);
  };
  addPreset(t("employeeStats.last7"), "last7");
  addPreset(t("employeeStats.yesterday"), "yesterday");
  addPreset(t("employeeStats.thisMonth"), "month");
  const refreshBtn = el("button", t("employeeStats.refresh"), {
    type: "button",
    class: "secondary small",
  });
  refreshBtn.addEventListener("click", () => reload({ ...state }));
  presetRow.appendChild(refreshBtn);

  const periodBox = el("div", null, { class: "profit-period" });
  periodBox.appendChild(presetRow);
  periodBox.appendChild(dateNav);

  const headingRow = el("div", null, { class: "profit-heading-row" });
  headingRow.appendChild(titleBox);
  headingRow.appendChild(periodBox);

  // ---- the shift window. Folded by default: 08:00-20:00 is what the crossings
  // work, and the two hour fields are not worth a permanent row. A saved
  // non-default window opens the card so it cannot be silently forgotten.
  const hoursCard = el("details", null, { class: "profit-settings-card" });
  hoursCard.open =
    employeeStatsHoursOpen === null
      ? state.dayStart !== EMPLOYEE_STATS_DEFAULT_DAY_START ||
        state.nightStart !== EMPLOYEE_STATS_DEFAULT_NIGHT_START ||
        Number(state.gap) !== EMPLOYEE_STATS_DEFAULT_GAP_MINUTES
      : employeeStatsHoursOpen;
  hoursCard.addEventListener("toggle", () => {
    employeeStatsHoursOpen = hoursCard.open;
  });
  const hoursSummary = el("summary");
  hoursSummary.appendChild(el("h3", t("employeeStats.shiftHours")));
  hoursCard.appendChild(hoursSummary);
  const hoursBody = el("div", null, { class: "profit-settings-body" });
  hoursBody.appendChild(
    el("p", t("employeeStats.shiftHoursHint"), { class: "muted" })
  );
  const hoursFields = el("div", null, { class: "profit-date-nav" });
  const dayStartInput = input("time", state.dayStart);
  const nightStartInput = input("time", state.nightStart);
  const gapInput = input("number", String(state.gap));
  gapInput.min = String(EMPLOYEE_STATS_MIN_GAP_MINUTES);
  gapInput.max = String(EMPLOYEE_STATS_MAX_GAP_MINUTES);
  gapInput.step = "15";
  hoursFields.appendChild(field(t("employeeStats.dayStart"), dayStartInput));
  hoursFields.appendChild(field(t("employeeStats.nightStart"), nightStartInput));
  hoursFields.appendChild(field(t("employeeStats.gap"), gapInput));
  hoursBody.appendChild(hoursFields);
  hoursCard.appendChild(hoursBody);

  // A bad time or pause is refused here, before a request is made: the report
  // would otherwise come back as a 400 the admin has to decode.
  const applyWindow = () => {
    const window = employeeStatsResolveWindow(
      dayStartInput.value,
      nightStartInput.value,
      gapInput.value
    );
    if (window.errorKey) {
      toast(t(window.errorKey), "error");
      dayStartInput.value = state.dayStart;
      nightStartInput.value = state.nightStart;
      gapInput.value = String(state.gap);
      return;
    }
    reload({
      ...state,
      dayStart: window.dayStart,
      nightStart: window.nightStart,
      gap: window.gapMinutes,
    });
  };
  dayStartInput.addEventListener("change", applyWindow);
  nightStartInput.addEventListener("change", applyWindow);
  gapInput.addEventListener("change", applyWindow);

  // ---- the report. A failed read leaves the controls on screen (pick another
  // period and try again) and says what the server answered.
  const reportHost = el("div", null, { class: "employee-report" });
  try {
    const report = await api(`/reports/shifts?${employeeStatsQuery(state)}`);
    reportHost.replaceChildren(...employeeStatisticsNodes(report, state));
  } catch (err) {
    reportHost.appendChild(
      el(
        "p",
        `${t("errorPrefix")}: ${translateError(
          err && err.message ? err.message : ""
        )}`,
        { class: "muted" }
      )
    );
  }

  Content.replaceChildren(backRow, headingRow, hoursCard, reportHost);
}

// The report body: totals and averages for each shift, the per-shift tables,
// the per-employee split and the per-day totals. Every figure is the server's
// (GET /reports/shifts), so nothing here recomputes a count and the screen can
// never disagree with the API.
function employeeStatisticsNodes(report, state) {
  const nodes = [];
  const schedule = report.schedule || {};
  const dayWindow =
    (schedule.day && schedule.day.window) ||
    employeeStatsWindow(state.dayStart, state.nightStart);
  const nightWindow =
    (schedule.night && schedule.night.window) ||
    employeeStatsWindow(state.nightStart, state.dayStart);
  const summary = report.summary || { day: {}, night: {}, overall: {} };
  const average = (value) => employeeStatsAverage(value);

  nodes.push(
    el(
      "p",
      `${formatDateOnly(report.from)} – ${formatDateOnly(report.to)} · ` +
        `${report.days} ${t("days")}`,
      { class: "muted profit-period-line" }
    )
  );

  // The averages of one bucket (a shift, or both). "per employee-day" is only
  // meaningful for the combined section, so it is added there.
  const statCards = (bucket, withWorkerDay) => {
    const grid = el("div", null, { class: "stat-grid" });
    const card = (label, value, hint) => {
      const attrs = { class: "stat-card" };
      if (hint) attrs.title = hint;
      const box = el("div", null, attrs);
      box.appendChild(el("h3", label));
      box.appendChild(el("p", value, { class: "big" }));
      grid.appendChild(box);
    };
    card(
      t("employeeStats.policies"),
      String(bucket.policies || 0),
      t("employeeStats.policiesHint")
    );
    card(t("employeeStats.employees"), String(bucket.workers || 0));
    card(
      t("employeeStats.shifts"),
      String(bucket.shifts || 0),
      t("employeeStats.shiftsHint")
    );
    card(
      t("employeeStats.avgPerShift"),
      average(bucket.avgPoliciesPerShift),
      t("employeeStats.avgPerShiftHint")
    );
    card(t("employeeStats.avgPerWorker"), average(bucket.avgPoliciesPerWorker));
    card(t("employeeStats.avgPerDay"), average(bucket.avgPoliciesPerDay));
    if (withWorkerDay) {
      card(
        t("employeeStats.avgPerWorkerDay"),
        average(bucket.avgPoliciesPerWorkerDay),
        t("employeeStats.avgPerWorkerDayHint")
      );
    }
    return grid;
  };

  const shiftColumns = [
    {
      key: "date",
      label: t("date"),
      sortType: "date",
      format: (value) => formatDateOnly(value),
    },
    { key: "worker", label: t("employeeStats.employee") },
    {
      key: "role",
      label: t("role"),
      sortable: false,
      format: (value) => employeeStatsRoleLabel(value),
    },
    {
      // The detected shift: first insurance to last insurance (the shift ends
      // there). Two streaks of the same day show as two rows, which is exactly
      // what they are.
      key: "span",
      label: t("employeeStats.shiftSpan"),
      sortValue: (row) => row.startedAt,
      sortType: "text",
      format: (value, row) =>
        employeeStatsShiftSpan(row.startedAt, row.endedAt),
    },
    { key: "policies", label: t("employeeStats.policies"), sortType: "number" },
  ];

  const shiftSection = (title, shift) => {
    nodes.push(el("h3", title));
    nodes.push(statCards(summary[shift] || {}, false));
    const rows = (report.rows || []).filter((row) => row.shift === shift);
    if (rows.length) {
      nodes.push(
        sortableTable(rows, shiftColumns, null, null, null, {
          sort: employeeStatsSort.rows,
        })
      );
    }
  };

  shiftSection(fmt(t("employeeStats.dayShift"), { window: dayWindow }), "day");
  shiftSection(
    fmt(t("employeeStats.nightShift"), { window: nightWindow }),
    "night"
  );

  nodes.push(el("h3", t("employeeStats.bothShifts")));
  nodes.push(statCards(summary.overall || {}, true));

  if (!summary.overall || Number(summary.overall.policies) === 0) {
    nodes.push(el("p", t("employeeStats.empty"), { class: "muted" }));
  } else {
    nodes.push(...employeeStatisticsTableNodes(report, average));
  }

  nodes.push(
    el("p", t("employeeStats.footnote"), { class: "muted profit-period-line" })
  );
  return nodes;
}
// The two tables of the combined section: every employee's day/night split and
// the per-day totals (quiet days included, so a chart has no gaps).
function employeeStatisticsTableNodes(report, average) {
  const employeeColumns = [
    { key: "worker", label: t("employeeStats.employee") },
    {
      key: "role",
      label: t("role"),
      sortable: false,
      format: (value) => employeeStatsRoleLabel(value),
    },
    {
      key: "day",
      label: t("employeeStats.day"),
      sortType: "number",
      sortValue: (row) => row.day.policies,
      format: (value) => String((value && value.policies) || 0),
    },
    {
      key: "night",
      label: t("employeeStats.night"),
      sortType: "number",
      sortValue: (row) => row.night.policies,
      format: (value) => String((value && value.policies) || 0),
    },
    {
      key: "total",
      label: t("total"),
      sortType: "number",
      sortValue: (row) => row.total.policies,
      format: (value) => String((value && value.policies) || 0),
    },
    {
      key: "avgShift",
      label: t("employeeStats.avgShiftColumn"),
      sortType: "number",
      sortValue: (row) => row.total.avgPoliciesPerShift,
      format: (value, row) => average(row.total.avgPoliciesPerShift),
    },
    {
      key: "avgDay",
      label: t("employeeStats.avgDayColumn"),
      sortType: "number",
      sortValue: (row) => row.total.avgPoliciesPerDay,
      format: (value, row) => average(row.total.avgPoliciesPerDay),
    },
  ];

  const dayColumns = [
    {
      key: "date",
      label: t("date"),
      sortType: "date",
      format: (value) => formatDateOnly(value),
    },
    { key: "day", label: t("employeeStats.day"), sortType: "number" },
    { key: "night", label: t("employeeStats.night"), sortType: "number" },
    { key: "total", label: t("total"), sortType: "number" },
  ];

  return [
    el("h3", t("employeeStats.perEmployee")),
    sortableTable(report.workers || [], employeeColumns, null, null, null, {
      sort: employeeStatsSort.employees,
    }),
    el("h3", t("employeeStats.perDay")),
    sortableTable(report.perDay || [], dayColumns, null, null, null, {
      sort: employeeStatsSort.days,
    }),
  ];
}

// ---------------------------------------------------------------------------
// Employees (admin): the monthly payroll
//
// The tab lists everybody the branch pays: its workers (role-2 accounts; the
// payroll row follows the account) and the people employed outside it - drivers,
// cleaners and so on - who have no account at all. Each person has a base salary
// (1700 until an admin changes it) and the mistakes recorded against them; a
// mistake is an amount the salary is reduced by.
//
// A salary month is the calendar month (so "2026-11" covers 01.11.2026 -
// 30.11.2026) and the mistakes start from zero on the 1st. SALARIES ARE PAID A
// MONTH BACK: in December the November salary is paid, so the tab opens on the
// month being paid now (salaryPaidPeriodKey) with that month's mistakes. The
// calendar month running now is the month a base-salary change applies to.
// The figures live on the server (Requests/Payroll.js): every admin PC shows the
// same money, and nothing is kept in this window.
//
// One card per person, and the whole card is a target:
//   * the "to pay" amount -> edit the base salary
//   * the mistakes row    -> the month-by-month history
//   * anywhere else       -> record a new mistake
// ---------------------------------------------------------------------------
let salaryPeriodState = null; // the salary month on screen ("YYYY-MM")
// Whether the month on screen was the one being paid when it was picked: in a
// new month a window left open overnight follows the new payable month instead
// of leaving the admin on a month that is already settled.
let salaryPeriodCurrent = true;
// The salary month being paid now, as the server names it, refreshed with every
// load (one month back: in December the November salary).
let salaryCurrentPeriod = null;

function salaryCurrency() {
  const settings =
    profitSettingsCache || (profitSettingsCache = profitLoadSettings());
  return settings.currency || "EUR";
}

// "1 700.00 EUR" - the same grouping the Profits report uses.
function salaryAmount(value) {
  return `${profitMoney(value)} ${salaryCurrency()}`;
}

function salaryPeriodText(periodKey) {
  const range = salaryPeriodRange(periodKey);
  return `${formatDateOnly(range.from)} – ${formatDateOnly(range.to)}`;
}

function salaryName(employee) {
  return String(
    (employee && (employee.name || employee.username)) || ""
  ).trim();
}

// The payments a salary month already has. A month may be paid in PARTS, so
// the server sends every payment in `payments`; `payment` (the last one) is
// still read as a fallback, for an answer that predates partial payments.
function salaryPaymentsOf(employee) {
  if (!employee) return [];
  if (Array.isArray(employee.payments)) return employee.payments;
  return employee.payment ? [employee.payment] : [];
}

// What has been paid of the month so far: the server's own figure when it sent
// one, otherwise the payments added up.
function salaryPaidOf(employee, payments) {
  const list = Array.isArray(payments) ? payments : salaryPaymentsOf(employee);
  if (employee && Number.isFinite(Number(employee.paid)) && employee.paid !== undefined && employee.paid !== null) {
    return Number(employee.paid);
  }
  return list.reduce((sum, payment) => sum + (Number(payment && payment.amount) || 0), 0);
}

// What is still owed for the month: the server's own figure when it sent one,
// otherwise the month's net minus what was paid (never below zero).
function salaryRemainingOf(employee, net, paid) {
  if (employee && Number.isFinite(Number(employee.remaining)) && employee.remaining !== undefined && employee.remaining !== null) {
    return Number(employee.remaining);
  }
  return Math.max(0, salaryRound((Number(net) || 0) - (Number(paid) || 0)));
}

// Where a salary payment comes from: the branch's office cash drawer, its Cash
// from Brokers (kept apart from the drawer) or the bank account (no cash pool is
// touched, the money is still an expense). Mirrors the server's payment method.
function salaryMethodOf(value) {
  const s = String(value || "").trim().toLowerCase();
  if (s === "bank") return "bank";
  if (s === "broker") return "broker";
  return "cash";
}

// The warning under the form that says what the picked source does to the
// money: the office drawer is the plain one, Cash from Brokers and the bank
// account each say that no drawer is touched.
function salaryPayHintKey(method) {
  const m = salaryMethodOf(method);
  if (m === "bank") return "salary.payBankHint";
  if (m === "broker") return "salary.payBrokerHint";
  return "salary.payExpenseHint";
}

// The toast after a payment is confirmed, worded for where the money came from.
function salaryRecordedKey(method) {
  const m = salaryMethodOf(method);
  if (m === "bank") return "salary.paymentRecordedBank";
  if (m === "broker") return "salary.paymentRecordedBroker";
  return "salary.paymentRecorded";
}

// The line one paid part of the month reads as on the card: the office drawer is
// the plain one, Cash from Brokers and the bank say where the money came from.
function salaryPaidSummaryKey(method) {
  const m = salaryMethodOf(method);
  if (m === "bank") return "salary.paidSummaryBank";
  if (m === "broker") return "salary.paidSummaryBroker";
  return "salary.paidSummary";
}

function refreshEmployeesView() {
  employeesView().catch((err) => toast(err.message, "error"));
}

// Open the Employee statistics report from the button in the Employees tab's
// heading. The report is a page on top of the salary cards (a page-walk step,
// like the broker balance history), so the Employees nav entry stays lit and
// the back button / mouse back button returns to the cards.
function openEmployeeStatistics() {
  pushPageStep({ kind: "employeeStats" });
  runLoader(employeeStatisticsView);
}

// Open another salary month (the arrows, "this month", or a form's aftermath).
function salaryGo(periodKey) {
  if (!periodKey) return;
  salaryPeriodState = periodKey;
  salaryPeriodCurrent =
    periodKey === (salaryCurrentPeriod || salaryPaidPeriodKey(localDateString()));
  refreshEmployeesView();
}

// The four totals above the cards. They add up the figures the server sent, so
// the strip can never disagree with the cards under it: the "to pay" total is
// what the cards still owe, i.e. every month's net less the parts already paid.
function salarySummaryNodes(employees) {
  let base = 0;
  let total = 0;
  let toPay = 0;
  for (const employee of employees || []) {
    base += Number(employee.base) || 0;
    total += Number(employee.total) || 0;
    const net =
      employee &&
      employee.net !== undefined &&
      employee.net !== null &&
      Number.isFinite(Number(employee.net))
        ? Number(employee.net)
        : salaryRound(
            (Number(employee && employee.base) || 0) -
              (Number(employee && employee.total) || 0)
          );
    toPay += salaryRemainingOf(employee, net, salaryPaidOf(employee));
  }
  const grid = el("div", null, { class: "stat-grid salary-summary" });
  const card = (label, value, hint, modifier) => {
    const node = el("div", null, {
      class: `stat-card salary-stat ${modifier || ""}`.trim(),
    });
    node.appendChild(el("h3", label));
    node.appendChild(el("p", value, { class: "big" }));
    node.appendChild(el("p", hint, { class: "muted salary-stat-hint" }));
    grid.appendChild(node);
  };
  card(
    t("salary.employeesCount"),
    String((employees || []).length),
    t("salary.employeesCountHint")
  );
  card(t("salary.basePayroll"), salaryAmount(base), t("salary.basePayrollHint"));
  card(
    t("salary.mistakeTotal"),
    `− ${salaryAmount(total)}`,
    t("salary.mistakeTotalHint"),
    total > 0 ? "salary-stat-docked" : ""
  );
  card(
    t("salary.toPay"),
    salaryAmount(salaryRound(toPay)),
    t("salary.toPayHint"),
    "salary-stat-net"
  );
  return grid;
}

// The heading: what the tab is, the salary month on the right, and the button
// that adds a person without an account.
function salaryHeadingNodes(periodKey, currentPeriodKey) {
  const titleBox = el("div", null, { class: "salary-heading-title" });
  titleBox.appendChild(el("h2", t("nav.employees")));
  titleBox.appendChild(el("p", t("salary.hint"), { class: "muted" }));

  const previousBtn = el("button", "‹", {
    class: "secondary date-step",
    type: "button",
    title: t("salary.previousPeriod"),
  });
  previousBtn.setAttribute("aria-label", previousBtn.title);
  previousBtn.addEventListener("click", () =>
    salaryGo(salaryMonthShift(periodKey, -1))
  );
  const nextBtn = el("button", "›", {
    class: "secondary date-step",
    type: "button",
    title: t("salary.nextPeriod"),
  });
  nextBtn.setAttribute("aria-label", nextBtn.title);
  nextBtn.addEventListener("click", () => salaryGo(salaryMonthShift(periodKey, 1)));

  const periodBox = el("div", null, { class: "salary-period" });
  periodBox.appendChild(previousBtn);
  const periodLabel = el("span", salaryPeriodText(periodKey), {
    class: "salary-period-label",
  });
  if (periodKey === currentPeriodKey) periodLabel.classList.add("current");
  periodBox.appendChild(periodLabel);
  periodBox.appendChild(nextBtn);
  const currentBtn = el("button", t("salary.currentPeriod"), {
    class: "secondary small",
    type: "button",
  });
  currentBtn.disabled = periodKey === currentPeriodKey;
  currentBtn.addEventListener("click", () => salaryGo(currentPeriodKey));
  periodBox.appendChild(currentBtn);
  // Employee statistics is no longer a tab of its own: the report lives behind
  // this button, inside the Employees tab (see openEmployeeStatistics).
  const statsBtn = el("button", t("nav.employeeStatistics"), {
    class: "secondary",
    type: "button",
  });
  statsBtn.addEventListener("click", () => openEmployeeStatistics());
  periodBox.appendChild(statsBtn);
  const addBtn = el("button", t("salary.addEmployee"), { type: "button" });
  addBtn.addEventListener("click", () => salaryEmployeeForm());
  periodBox.appendChild(addBtn);

  const heading = el("div", null, { class: "salary-heading-row" });
  heading.appendChild(titleBox);
  heading.appendChild(periodBox);
  return heading;
}

// One person's card for one salary month. The card itself records a mistake; the
// "to pay" amount and the mistakes row are buttons of their own, so their click
// never reaches the card.
function salaryCardNode(employee, periodKey, handlers, index) {
  const name = salaryName(employee);
  const actions = handlers || {};
  const card = el("article", null, {
    class: "salary-card",
    tabindex: "0",
    title: t("salary.cardHint"),
  });
  // The tint of the card comes from the employee's name, so the same person is
  // always the same colour - and the list never has to be memorised.
  card.style.setProperty("--salary-hue", String(salaryHue(name)));
  // A short stagger, so the grid settles in instead of snapping in at once.
  card.style.animationDelay = `${Math.min(index || 0, 11) * 45}ms`;
  const docked = Number(employee.total) > 0;
  card.classList.add(docked ? "salary-card-docked" : "salary-card-clean");
  if (Number(employee.net) <= 0 && Number(employee.base) > 0) {
    card.classList.add("salary-card-heavy");
  }

  const openMistake = () => {
    if (actions.onAddMistake) actions.onAddMistake(employee);
  };
  card.addEventListener("click", openMistake);
  card.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    openMistake();
  });

  // ---- who
  const head = el("div", null, { class: "salary-card-head" });
  head.appendChild(
    el("span", salaryInitials(name), { class: "salary-avatar", "aria-hidden": "true" })
  );
  const ident = el("div", null, { class: "salary-ident" });
  ident.appendChild(el("h3", name));
  // The position says what the person does (a driver, a cleaner, ...). A
  // worker whose account is on the payroll may have none, so the kind of
  // person is shown instead - the card never leaves that line empty.
  const position = String((employee && employee.position) || "").trim();
  ident.appendChild(
    el(
      "p",
      position ||
        (employee.kind === "employee"
          ? t("salary.kindEmployee")
          : t("salary.kindWorker")),
      { class: "muted salary-ident-meta" }
    )
  );
  head.appendChild(ident);
  head.appendChild(
    el(
      "span",
      docked
        ? fmt(t(employee.count === 1 ? "salary.mistakeOne" : "salary.mistakeMany"), {
            n: employee.count,
          })
        : t("salary.noMistakes"),
      {
        class: docked
          ? "salary-chip salary-chip-docked"
          : "salary-chip salary-chip-clean",
      }
    )
  );
  // Taking the person off the payroll is its own small button, so it never
  // collides with the card's own click (a mistake). A worker's account is left
  // alone: only the salary tracking stops (see salaryEmployeeRemoveAsk).
  const removeBtn = el("button", "×", {
    class: "salary-card-remove",
    type: "button",
    title: t("salary.removeFromPayroll"),
    "aria-label": t("salary.removeFromPayroll"),
  });
  removeBtn.addEventListener("click", (event) => {
    event.stopPropagation();
    if (actions.onRemove) actions.onRemove(employee);
  });
  // The card records a mistake on Enter/Space; this button must not trigger it.
  removeBtn.addEventListener("keydown", (event) => {
    event.stopPropagation();
  });
  head.appendChild(removeBtn);
  card.appendChild(head);

  // What is still owed for the month: the month's net (base salary minus its
  // mistakes) less every part that was already paid. A month may be paid in
  // PARTS, so the "to pay" figure drops as the money is handed over
  // (salaryRemainingOf reads the server's own `remaining` when it sent one).
  const payments = salaryPaymentsOf(employee);
  const monthNet = Number(employee.net) || 0;
  const monthPaid = salaryPaidOf(employee, payments);
  const monthRemaining = salaryRemainingOf(employee, monthNet, monthPaid);

  // ---- what is left to pay. Clicking it edits the base salary.
  const net = el("div", null, { class: "salary-net" });
  const netButton = el("button", null, {
    class: "salary-net-button",
    type: "button",
    title: t("salary.editBaseHint"),
  });
  netButton.appendChild(el("span", t("salary.toPay"), { class: "salary-net-label" }));
  netButton.appendChild(
    el("strong", salaryAmount(monthRemaining), { class: "salary-net-value" })
  );
  netButton.addEventListener("click", (event) => {
    // The card would record a mistake; this button edits the salary instead.
    event.stopPropagation();
    if (actions.onEditBase) actions.onEditBase(employee);
  });
  net.appendChild(netButton);
  card.appendChild(net);

  const share =
    Number(employee.base) > 0
      ? Math.max(
          0,
          Math.min(100, (monthRemaining / Number(employee.base)) * 100)
        )
      : 0;
  const bar = el("div", null, {
    class: "salary-bar",
    title: fmt(t("salary.barTitle"), {
      net: salaryAmount(monthRemaining),
      base: salaryAmount(employee.base),
    }),
  });
  const fill = el("span", null, { class: "salary-bar-fill" });
  fill.style.width = `${share.toFixed(1)}%`;
  bar.appendChild(fill);
  card.appendChild(bar);

  // ---- the payments: every part of the month that was paid, in the order it
  // was paid - out of the branch's office cash drawer, out of its Cash from
  // Brokers or from the bank account (no drawer is touched then, the money is
  // still an expense; see salaryPaymentForm). Its own buttons, so a click never
  // reaches the card's mistake handler. A month may be paid in parts, so the
  // card can still have something left to pay while it already shows what was
  // paid.
  const paymentBox = el("div", null, { class: "salary-payment" });
  if (payments.length) {
    card.classList.add(monthRemaining > 0 ? "salary-card-partly" : "salary-card-paid");
    for (const payment of payments) {
      const paidRow = el("div", null, { class: "salary-paid" });
      paidRow.appendChild(
        el("span", "✓", { class: "salary-paid-check", "aria-hidden": "true" })
      );
      paidRow.appendChild(
        el(
          "span",
          fmt(
            t(salaryPaidSummaryKey(payment && payment.method)),
            {
              amount: salaryAmount(payment && payment.amount),
              d: formatDateOnly(payment && payment.paidAt),
              u: (payment && payment.paidBy) || "—",
            }
          ),
          { class: "salary-paid-summary" }
        )
      );
      const undoBtn = el("button", t("salary.undoPayment"), {
        class: "salary-paid-undo",
        type: "button",
        title: t("salary.undoPayment"),
      });
      undoBtn.addEventListener("click", (event) => {
        event.stopPropagation();
        if (actions.onUndoPayment) actions.onUndoPayment(employee, payment);
      });
      undoBtn.addEventListener("keydown", (event) => event.stopPropagation());
      paidRow.appendChild(undoBtn);
      paymentBox.appendChild(paidRow);
    }
    // Partly paid: say what is still owed, so the "pay the rest" button has
    // its figure next to it.
    if (monthRemaining > 0) {
      paymentBox.appendChild(
        el(
          "p",
          fmt(t("salary.paidSoFar"), {
            paid: salaryAmount(monthPaid),
            remaining: salaryAmount(monthRemaining),
          }),
          { class: "salary-paid-sofar" }
        )
      );
    }
  }
  if (monthRemaining > 0 || !payments.length) {
    const payBtn = el(
      "button",
      t(payments.length ? "salary.payRest" : "salary.confirmPayment"),
      {
        class: "salary-pay-button",
        type: "button",
        title: t("salary.confirmPaymentHint"),
      }
    );
    // Nothing left to pay (the mistakes ate the salary): there is no expense to
    // record, and the server refuses it too.
    if (!(monthRemaining > 0)) payBtn.disabled = true;
    payBtn.addEventListener("click", (event) => {
      event.stopPropagation();
      if (actions.onPay) actions.onPay(employee);
    });
    payBtn.addEventListener("keydown", (event) => event.stopPropagation());
    paymentBox.appendChild(payBtn);
  }
  card.appendChild(paymentBox);

  // ---- the mistakes: the total, and the last one as a reminder. The whole
  // block opens the month-by-month history.
  const history = el("button", null, {
    class: "salary-history-button",
    type: "button",
    title: t("salary.historyHint"),
  });
  const figures = el("dl", null, { class: "salary-figures" });
  const row = el("div", null, { class: "salary-figure" });
  row.appendChild(el("dt", t("salary.mistakes")));
  const dd = el("dd");
  dd.appendChild(
    docked
      ? el("span", `− ${salaryAmount(employee.total)}`, {
          class: "salary-figure-negative",
        })
      : el("span", "—", { class: "salary-figure-empty" })
  );
  row.appendChild(dd);
  figures.appendChild(row);
  history.appendChild(figures);

  const list = Array.isArray(employee.mistakes) ? employee.mistakes : [];
  const last = list.length ? list[list.length - 1] : null;
  if (last) {
    const note = el("p", null, { class: "salary-last-mistake" });
    note.appendChild(el("span", t("salary.lastMistake"), { class: "salary-last-label" }));
    note.appendChild(el("span", formatDateOnly(last.date), { class: "salary-last-date" }));
    note.appendChild(
      el("span", last.reason || t("salary.noReason"), {
        class: "salary-last-reason",
      })
    );
    note.appendChild(
      el("span", `− ${salaryAmount(last.amount)}`, { class: "salary-last-amount" })
    );
    history.appendChild(note);
  }
  history.addEventListener("click", (event) => {
    event.stopPropagation();
    if (actions.onHistory) actions.onHistory(employee);
  });
  card.appendChild(history);

  return card;
}


// Edit one person's base salary. The open month takes the new figure at once;
// the months that are already over keep the salary they were worked at.
function salaryBaseForm(employee) {
  const name = salaryName(employee);
  const form = buildForm(
    [
      {
        key: "base",
        label: t("salary.baseSalary"),
        type: "number",
        step: "0.01",
        min: "0",
        value: employee.base,
      },
    ],
    async (payload) => {
      const base = Number(payload.base);
      if (!Number.isFinite(base) || base < 0) {
        toast(t("salary.errBase"), "error");
        return;
      }
      await api(`/admin/payroll/employees/${employee.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ baseSalary: base }),
      });
      toast(fmt(t("salary.baseSaved"), { u: name, v: salaryAmount(base) }), "success");
      closeModal();
      refreshEmployeesView();
    },
    t("save")
  );
  openModal(`${t("salary.baseSalary")} · ${name}`, form);
}

// Record a mistake in the salary month on screen. The day defaults to today,
// kept inside that month: on the month being paid (a month back - November while
// it is December) today falls outside it, so the mistake lands on the month's
// last day and is docked from that month's salary. The reason is free text.
function salaryMistakeForm(employee, periodKey) {
  const name = salaryName(employee);
  const range = salaryPeriodRange(periodKey);
  const form = buildForm(
    [
      {
        key: "amount",
        label: t("salary.mistakeAmount"),
        type: "number",
        step: "0.01",
        min: "0.01",
        value: "",
      },
      {
        key: "reason",
        label: t("salary.mistakeReason"),
        type: "text",
        placeholder: t("salary.mistakeReasonHint"),
        value: "",
      },
      {
        key: "date",
        label: t("salary.mistakeDate"),
        type: "date",
        value: salaryClampDate(localDateString(), range.from, range.to),
        min: range.from,
        max: range.to,
      },
    ],
    async (payload) => {
      const amount = Number(payload.amount);
      if (!Number.isFinite(amount) || amount <= 0) {
        toast(t("salary.errAmount"), "error");
        return;
      }
      await api(`/admin/payroll/employees/${employee.id}/mistakes`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          amount,
          reason: payload.reason,
          date: payload.date,
        }),
      });
      toast(
        fmt(t("salary.mistakeSaved"), { v: salaryAmount(amount), u: name }),
        "success"
      );
      closeModal();
      refreshEmployeesView();
    },
    t("salary.addMistake")
  );
  openModal(`${t("salary.addMistake")} · ${name}`, form);
}

// Take a mistake back (it was recorded twice, or by accident). Resolves true
// when one was removed, so the history window can repaint itself.
async function salaryRemoveMistakeAsk(employee, mistake) {
  const name = salaryName(employee);
  const confirmed = await appConfirm(
    fmt(t("salary.removeConfirm"), {
      v: salaryAmount(mistake.amount),
      u: name,
    }),
    { danger: true, confirmLabel: t("delete") }
  );
  if (!confirmed) return false;
  await api(`/admin/payroll/employees/${employee.id}/mistakes/${mistake.id}`, {
    method: "DELETE",
  });
  toast(t("salary.mistakeRemoved"), "success");
  refreshEmployeesView();
  return true;
}


// Every salary month of one person, newest first. Each month folds open to the
// mistakes behind its total, and one can be taken back right there.
function salaryHistoryModal(employee) {
  const name = salaryName(employee);
  const body = el("div", null, { class: "salary-history" });
  body.appendChild(el("p", t("salary.historyHint"), { class: "muted" }));
  const host = el("div", null, { class: "salary-months" });
  body.appendChild(host);
  // The way out of the payroll for ANY person. An outside employee's row is
  // removed; a worker is only taken off the payroll tracking, so the role-2
  // account stays active and keeps working (see salaryEmployeeRemoveAsk).
  const footer = el("div", null, { class: "salary-history-actions" });
  const removeBtn = el("button", t("salary.removeFromPayroll"), {
    class: "danger small",
    type: "button",
  });
  removeBtn.addEventListener("click", () => {
    closeModal();
    salaryEmployeeRemoveAsk(employee).catch((err) => toast(err.message, "error"));
  });
  footer.appendChild(removeBtn);
  body.appendChild(footer);

  openModal(`${t("salary.history")} · ${name}`, body);

  function paint() {
    return api(`/admin/payroll/employees/${employee.id}/history`).then((data) => {
      const months = (data && data.months) || [];
      // The month blocks are <details> elements, so the array has to be spread:
      // passing it as one argument to replaceChildren() turns it into a text
      // node ("[object HTMLDetailsElement]") instead of drawing the months.
      host.replaceChildren(...months.map(salaryMonthNode));
      // A person hired now has no finished month yet: say so instead of leaving
      // an empty window.
      if (!months.length) {
        host.appendChild(
          el("p", t("salary.historyEmpty"), { class: "muted salary-empty" })
        );
      }
      // The card behind the window shows the same month: keep it in step.
      refreshEmployeesView();
    });
  }

  function salaryMonthNode(month, index) {
    const block = el("details", null, { class: "salary-month" });
    // The month that is running (or the newest one) is open already.
    block.open = Boolean(month.current) || index === 0;
    const summary = el("summary", null, { class: "salary-month-summary" });
    summary.appendChild(
      el("span", `${formatDateOnly(month.range.from)} – ${formatDateOnly(month.range.to)}`, {
        class: "salary-month-range",
      })
    );
    if (month.current) {
      summary.appendChild(el("span", t("salary.currentShort"), {
        class: "salary-month-current",
      }));
    }
    if (month.payment) {
      // A month paid in parts says so; one paid in full names the day its last
      // payment was made.
      const left = month.remaining === undefined ? 0 : Number(month.remaining);
      summary.appendChild(
        el(
          "span",
          left > 0
            ? t("salary.partlyPaid")
            : fmt(t("salary.paidOn"), {
                d: formatDateOnly(month.payment.paidAt),
              }),
          { class: "salary-month-paid" }
        )
      );
    }
    summary.appendChild(
      el("span", `− ${salaryAmount(month.total)}`, { class: "salary-month-total" })
    );
    summary.appendChild(el("span", salaryAmount(month.net), { class: "salary-month-net" }));
    block.appendChild(summary);

    const list = el("ul", null, { class: "salary-month-mistakes" });
    const mistakes = Array.isArray(month.mistakes) ? month.mistakes : [];
    if (!mistakes.length) {
      list.appendChild(el("li", t("salary.noMistakes"), { class: "muted salary-empty" }));
    }
    for (const mistake of mistakes) {
      const item = el("li", null, { class: "salary-mistake" });
      item.appendChild(
        el("span", formatDateOnly(mistake.date), { class: "salary-mistake-date" })
      );
      item.appendChild(
        el("span", mistake.reason || t("salary.noReason"), {
          class: "salary-mistake-reason",
        })
      );
      item.appendChild(
        el("span", `− ${salaryAmount(mistake.amount)}`, {
          class: "salary-mistake-amount",
        })
      );
      const remove = el("button", "×", {
        class: "salary-mistake-remove",
        type: "button",
        title: t("salary.removeMistake"),
        "aria-label": t("salary.removeMistake"),
      });
      remove.addEventListener("click", () => {
        salaryRemoveMistakeAsk(employee, mistake)
          .then((removed) => {
            if (removed) return paint();
            return null;
          })
          .catch((err) => toast(err.message, "error"));
      });
      item.appendChild(remove);
      list.appendChild(item);
    }
    block.appendChild(list);
    return block;
  }

  return paint();
}

// Add somebody who is paid but has no account (a driver, a cleaner, ...). Every
// person has a name, the position they work in and a base salary.
function salaryEmployeeForm() {
  const form = buildForm(
    [
      {
        key: "name",
        label: t("salary.employeeName"),
        type: "text",
        placeholder: t("salary.employeeNameHint"),
        value: "",
      },
      {
        key: "position",
        label: t("salary.position"),
        type: "text",
        placeholder: t("salary.positionHint"),
        value: "",
      },
      {
        key: "base",
        label: t("salary.baseSalary"),
        type: "number",
        step: "0.01",
        min: "0",
        value: 1700,
      },
    ],
    async (payload) => {
      const name = String(payload.name || "").trim();
      if (!name) {
        toast(t("salary.errName"), "error");
        return;
      }
      const position = String(payload.position || "").trim();
      if (!position) {
        toast(t("salary.errPosition"), "error");
        return;
      }
      await api("/admin/payroll/employees", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name,
          position,
          baseSalary: Number(payload.base),
        }),
      });
      toast(fmt(t("salary.employeeAdded"), { n: name }), "success");
      closeModal();
      refreshEmployeesView();
    },
    t("salary.addEmployee")
  );
  openModal(t("salary.addEmployee"), form);
}

// Take a person off the payroll. An outside employee (no account) is removed
// from the payroll altogether; a worker is only untracked - the server switches
// the payroll row off (Active = 0) and the role-2 account is not suspended,
// changed or deleted, so the person keeps working and keeps their login.
async function salaryEmployeeRemoveAsk(employee) {
  const name = salaryName(employee);
  const worker = employee.kind === "worker";
  const confirmed = await appConfirm(
    fmt(t(worker ? "salary.untrackWorkerConfirm" : "salary.removeEmployeeConfirm"), {
      n: name,
    }),
    { danger: true, confirmLabel: t("delete") }
  );
  if (!confirmed) return;
  await api(`/admin/payroll/employees/${employee.id}`, { method: "DELETE" });
  toast(fmt(t("salary.employeeRemoved"), { n: name }), "success");
  refreshEmployeesView();
}

// The body of a salary payment confirmation. The period and the branch say
// which salary month and which branch; `method` says where the money comes from
// (the office drawer, Cash from Brokers, or the bank account) and `amount` is
// only sent when the admin pays LESS than the whole rest of the month - without
// it the server pays everything that is still owed. The month's own figure stays
// the server's, so a tampered request can never book a different expense. An
// admin's picked day and time travel as `date` and `time` next to CreatedAt, so
// the expense is booked at the moment the money really changed hands.
function salaryPaymentPayload(options) {
  const o = options || {};
  const payload = {
    period: String(o.period || ""),
    branch: String(o.branch || ""),
    currency:
      String(o.currency || "EUR").toUpperCase() === "TRY" ? "TRY" : "EUR",
    method: salaryMethodOf(o.method),
    CreatedAt: o.createdAt || "",
    TzOffset: Number.isFinite(Number(o.tzOffset))
      ? Number(o.tzOffset)
      : -new Date().getTimezoneOffset(),
  };
  // A part of the month: only a real positive figure travels.
  if (o.amount !== undefined && o.amount !== null && o.amount !== "") {
    const amount = Number(o.amount);
    if (Number.isFinite(amount) && amount > 0) payload.amount = amount;
  }
  if (o.date) {
    payload.date = String(o.date);
    if (o.time) payload.time = String(o.time);
  }
  return payload;
}

// Confirm that a salary month was PAID - in full or in part, from the branch's
// office cash drawer, from its Cash from Brokers or from the bank account. Either
// way the money is counted as an expense: from the office drawer the money
// leaves it (and the Total cash ledger), from Cash from Brokers the money leaves
// that pool (no drawer is touched), from the bank account no drawer is touched
// either but the expense of the day still grows. A month may be paid in parts,
// so the form starts at what is still owed and the admin can lower it. The
// currency and the moment are picked here too.
function salaryPaymentForm(employee, periodKey) {
  const name = salaryName(employee);
  const branch = typeof getBranch === "function" ? getBranch() : "";
  const payments = salaryPaymentsOf(employee);
  const monthNet = Number(employee.net) || 0;
  const monthPaid = salaryPaidOf(employee, payments);
  const remaining = salaryRemainingOf(employee, monthNet, monthPaid);
  const body = el("div", null, { class: "salary-pay-body" });
  body.appendChild(
    el(
      "p",
      fmt(t("salary.payInfo"), {
        name,
        period: salaryPeriodText(periodKey),
        amount: salaryAmount(remaining),
      }),
      { class: "salary-pay-info" }
    )
  );
  // What the payment does to the money, said for the source that is picked.
  const hintFor = (method) =>
    fmt(t(salaryPayHintKey(method)), { branch: branch || "—" });
  const hint = el("p", hintFor("cash"), {
    class: "muted salary-pay-hint",
  });
  body.appendChild(hint);
  // The three places a salary can be paid from, named in the office's
  // language: the office drawer, the branch's Cash from Brokers (kept apart from
  // the drawer) and the bank account.
  const methodOptions = [
    { label: t("salary.methodCash"), value: "cash" },
    { label: t("salary.methodBroker"), value: "broker" },
    { label: t("salary.methodBank"), value: "bank" },
  ];
  const form = buildForm(
    [
      {
        key: "amount",
        label: t("salary.payAmount"),
        type: "number",
        step: "0.01",
        min: "0.01",
        max: String(remaining),
        value: remaining,
      },
      {
        key: "method",
        label: t("salary.payMethod"),
        type: "select",
        options: methodOptions,
        value: "cash",
        onChange: (values) => {
          // The hint follows the picked source: the office drawer, Cash from
          // Brokers, or the bank account (no drawer is touched by the last two,
          // the money is still an expense).
          hint.textContent = hintFor(
            values && values.method ? values.method.value : "cash"
          );
        },
      },
      {
        key: "currency",
        label: t("currency"),
        type: "select",
        options: CASH_CURRENCY_OPTIONS,
        value: salaryCurrency(),
      },
      {
        key: "date",
        label: t("salary.payDate"),
        type: "datetime-local",
        value: localDateTimeInputNow(),
        max: localDateString(),
      },
    ],
    async (payload) => {
      const typed = Number(payload.amount);
      // The whole rest (or nothing typed) travels without an amount: the server
      // pays what is still owed itself.
      const whole =
        !Number.isFinite(typed) || Math.abs(typed - remaining) < 0.005;
      const picked = payload.date || "";
      const parts = picked ? dateFieldParseDateTime(picked) : null;
      const request = salaryPaymentPayload({
        period: periodKey,
        branch: getBranch(),
        currency: payload.currency,
        method: payload.method,
        amount: whole ? undefined : typed,
        createdAt: brokerMovementCreatedAt(picked),
        date: parts ? parts.iso : "",
        time: parts ? parts.time : "",
        tzOffset: -new Date().getTimezoneOffset(),
      });
      await api(`/admin/payroll/employees/${employee.id}/payments`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(request),
      });
      const paidNow = whole ? remaining : typed;
      toast(
        fmt(t(salaryRecordedKey(payload.method)), {
          name,
          amount: salaryAmount(paidNow),
        }),
        "success"
      );
      closeModal();
      refreshEmployeesView();
    },
    t("salary.confirmPayment")
  );
  body.appendChild(form);
  openModal(`${t("salary.payTitle")} - ${name}`, body);
}

// Take one confirmed payment back. The server reverses its expense and marks
// that part of the month unpaid, so the card can be paid again - in full or in
// part. A month may have several payments, so the one clicked travels along; the
// month's last payment is undone when none is named.
async function salaryPaymentUndoAsk(employee, periodKey, payment) {
  const target = payment || (employee && employee.payment);
  if (!target) return;
  const name = salaryName(employee);
  const confirmed = await appConfirm(
    fmt(t("salary.undoPaymentConfirm"), {
      name,
      period: salaryPeriodText(periodKey),
      amount: salaryAmount(target.amount),
    }),
    { danger: true, confirmLabel: t("salary.undoPayment") }
  );
  if (!confirmed) return;
  await api(`/admin/payroll/employees/${employee.id}/payments/${target.id}`, {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ CreatedAt: localDateTimeNow() }),
  });
  toast(fmt(t("salary.paymentRemoved"), { n: name }), "success");
  refreshEmployeesView();
}


// The Employees tab: one card per person the branch pays, for the salary month
// on screen. Everything comes from GET /admin/payroll - except for a WORKER,
// who sees only their own balance for the month (GET /payroll/me).
async function employeesView() {
  if (salaryIsWorkerAccount()) return workerSalaryView();

  const today = localDateString();
  if (!salaryPeriodState) {
    // Salaries are paid a month back: the tab opens on the month being paid now.
    salaryPeriodState = salaryPaidPeriodKey(today);
    salaryPeriodCurrent = true;
  }
  const periodKey = salaryPeriodState;

  let data = null;
  let loadError = null;
  try {
    data = await api(`/admin/payroll?period=${encodeURIComponent(periodKey)}`);
  } catch (err) {
    loadError = err;
  }

  // The server owns the clock: the month it says is being paid decides whether
  // the month on screen has just ended and a new one took over.
  const serverCurrent = String(
    (data && data.currentPeriod) || salaryPaidPeriodKey(today)
  );
  salaryCurrentPeriod = serverCurrent;
  if (!loadError && salaryPeriodCurrent && periodKey !== serverCurrent) {
    salaryPeriodState = serverCurrent;
    return employeesView();
  }

  const heading = salaryHeadingNodes(periodKey, serverCurrent);
  const hint = el("p", t("salary.cycleHint"), { class: "muted salary-cycle-hint" });

  if (loadError) {
    Content.replaceChildren(
      heading,
      hint,
      el(
        "p",
        `${t("errorPrefix")}: ${translateError(
          loadError && loadError.message ? loadError.message : ""
        )}`,
        { class: "muted" }
      )
    );
    return;
  }

  const employees = (data && data.employees) || [];
  if (!employees.length) {
    Content.replaceChildren(
      heading,
      hint,
      el("p", t("salary.noEmployees"), { class: "muted" })
    );
    return;
  }

  const handlers = {
    onEditBase: (employee) => salaryBaseForm(employee),
    onAddMistake: (employee) => salaryMistakeForm(employee, periodKey),
    onPay: (employee) => salaryPaymentForm(employee, periodKey),
    onUndoPayment: (employee, payment) => {
      salaryPaymentUndoAsk(employee, periodKey, payment).catch((err) =>
        toast(err.message, "error")
      );
    },
    onRemove: (employee) => {
      salaryEmployeeRemoveAsk(employee).catch((err) => toast(err.message, "error"));
    },
    onRemoveMistake: (employee, mistake) => {
      salaryRemoveMistakeAsk(employee, mistake).catch((err) =>
        toast(err.message, "error")
      );
    },
    onHistory: (employee) => {
      salaryHistoryModal(employee).catch((err) => toast(err.message, "error"));
    },
  };
  const grid = el("div", null, { class: "salary-grid" });
  employees.forEach((employee, index) => {
    grid.appendChild(salaryCardNode(employee, periodKey, handlers, index));
  });

  Content.replaceChildren(heading, hint, salarySummaryNodes(employees), grid);
}

// The Employees tab as a WORKER sees it: only their own balance for the salary
// month. GET /payroll/me answers with that one person and nothing else, so this
// screen can never even ask for somebody else's salary.
//
// `typeof userRole` is checked because this file's salary section is also run
// in a Node test harness that has no dashboard globals at all.
function salaryIsWorkerAccount() {
  return typeof userRole !== "undefined" && String(userRole) === "2";
}

async function workerSalaryView() {
  const data = await api("/payroll/me");
  const employee = data && data.employee;
  const periodKey = String(
    (data && data.period) || salaryPaidPeriodKey(localDateString())
  );
  const currentPeriod = String((data && data.currentPeriod) || periodKey);

  const heading = el("div", null, { class: "salary-own-heading" });
  heading.appendChild(salaryOwnTitleNode());
  heading.appendChild(salaryOwnPeriodNode(periodKey, currentPeriod));

  if (!employee) {
    const empty = el("div", null, { class: "salary-own-empty" });
    empty.appendChild(el("h3", t("salary.ownEmptyTitle")));
    empty.appendChild(el("p", t("salary.ownEmptyHint"), { class: "muted" }));
    Content.replaceChildren(heading, empty);
    return;
  }

  Content.replaceChildren(
    heading,
    salaryOwnCardNode(employee, periodKey),
    salaryOwnMistakesNode(employee)
  );
}

function salaryOwnTitleNode() {
  const box = el("div", null, { class: "salary-heading-title" });
  box.appendChild(el("h2", t("nav.employees")));
  box.appendChild(el("p", t("salary.ownHint"), { class: "muted" }));
  return box;
}

// The salary month on the right, said in days (01.11 - 30.11) so the worker
// knows which month the balance belongs to.
function salaryOwnPeriodNode(periodKey, currentPeriod) {
  const box = el("div", null, { class: "salary-period salary-own-period" });
  const label = el("span", salaryPeriodText(periodKey), {
    class: "salary-period-label",
  });
  if (periodKey === currentPeriod) label.classList.add("current");
  box.appendChild(
    el("span", t("salary.ownPeriod"), { class: "salary-own-period-label" })
  );
  box.appendChild(label);
  return box;
}

// The one card of the worker: who they are, what the month comes to, and the
// three figures behind it.
function salaryOwnCardNode(employee, periodKey) {
  const name =
    salaryName(employee) || (typeof username === "string" ? username : "");
  const card = el("article", null, { class: "salary-own-card" });
  card.style.setProperty("--salary-hue", String(salaryHue(name)));
  const docked = Number(employee.total) > 0;
  card.classList.add(docked ? "salary-card-docked" : "salary-card-clean");

  const head = el("div", null, { class: "salary-own-head" });
  head.appendChild(
    el("span", salaryInitials(name), {
      class: "salary-avatar",
      "aria-hidden": "true",
    })
  );
  const ident = el("div", null, { class: "salary-ident" });
  ident.appendChild(el("h3", name));
  ident.appendChild(
    el(
      "p",
      String(employee.position || "").trim() || t("salary.kindWorker"),
      { class: "muted salary-ident-meta" }
    )
  );
  head.appendChild(ident);
  head.appendChild(
    el(
      "span",
      docked
        ? fmt(
            t(employee.count === 1 ? "salary.mistakeOne" : "salary.mistakeMany"),
            { n: employee.count }
          )
        : t("salary.noMistakes"),
      {
        class: docked
          ? "salary-chip salary-chip-docked"
          : "salary-chip salary-chip-clean",
      }
    )
  );
  card.appendChild(head);

  // What is still owed for the month: the month's net less the parts already
  // paid (the worker sees the same figure as the admin's card).
  const payments = salaryPaymentsOf(employee);
  const monthNet = Number(employee.net) || 0;
  const monthPaid = salaryPaidOf(employee, payments);
  const monthRemaining = salaryRemainingOf(employee, monthNet, monthPaid);

  const net = el("div", null, { class: "salary-own-net" });
  net.appendChild(
    el("span", t("salary.ownBalance"), { class: "salary-net-label" })
  );
  net.appendChild(
    el("strong", salaryAmount(monthRemaining), { class: "salary-net-value" })
  );
  net.appendChild(
    el("span", t("salary.ownNetHint"), { class: "salary-own-net-hint" })
  );
  card.appendChild(net);

  const share =
    Number(employee.base) > 0
      ? Math.max(
          0,
          Math.min(100, (monthRemaining / Number(employee.base)) * 100)
        )
      : 0;
  const bar = el("div", null, {
    class: "salary-bar",
    title: fmt(t("salary.barTitle"), {
      net: salaryAmount(monthRemaining),
      base: salaryAmount(employee.base),
    }),
  });
  const fill = el("span", null, { class: "salary-bar-fill" });
  fill.style.width = `${share.toFixed(1)}%`;
  bar.appendChild(fill);
  card.appendChild(bar);

  const figures = el("dl", null, { class: "salary-own-figures" });
  const figure = (label, value, modifier) => {
    const row = el("div", null, {
      class: `salary-figure ${modifier || ""}`.trim(),
    });
    row.appendChild(el("dt", label));
    row.appendChild(el("dd", value));
    figures.appendChild(row);
  };
  figure(t("salary.ownBase"), salaryAmount(employee.base));
  figure(
    t("salary.ownMistakes"),
    docked ? `− ${salaryAmount(employee.total)}` : "—",
    docked ? "salary-figure-negative" : ""
  );
  figure(t("salary.toPay"), salaryAmount(monthRemaining), "salary-figure-net");
  card.appendChild(figures);
  // A confirmed payment is the worker's own good news too: say since when, and
  // how much of the month has been paid when it was paid in parts.
  if (employee.payment) {
    card.appendChild(
      el(
        "p",
        monthRemaining > 0
          ? fmt(t("salary.ownPaidPartly"), {
              paid: salaryAmount(monthPaid),
              net: salaryAmount(employee.net),
            })
          : fmt(t("salary.ownPaid"), {
              d: formatDateOnly(employee.payment.paidAt),
            }),
        { class: "salary-own-paid" }
      )
    );
  }
  card.appendChild(
    el("p", salaryPeriodText(periodKey), { class: "salary-own-range muted" })
  );
  return card;
}

// The mistakes of the month, each with the blanc number of the annulment that
// caused it (the reason the server stored).
function salaryOwnMistakesNode(employee) {
  const block = el("section", null, { class: "salary-own-mistakes" });
  block.appendChild(el("h3", t("salary.ownList")));
  const list = Array.isArray(employee.mistakes) ? employee.mistakes : [];
  if (!list.length) {
    block.appendChild(
      el("p", t("salary.ownNoMistakes"), {
        class: "muted salary-own-empty-line",
      })
    );
    return block;
  }
  const rows = el("ul", null, { class: "salary-own-mistake-list" });
  for (const mistake of list) {
    const item = el("li", null, { class: "salary-own-mistake" });
    item.appendChild(
      el("span", formatDateOnly(mistake.date), { class: "salary-mistake-date" })
    );
    item.appendChild(
      el("span", mistake.reason || t("salary.noReason"), {
        class: "salary-mistake-reason",
      })
    );
    item.appendChild(
      el("span", `− ${salaryAmount(mistake.amount)}`, {
        class: "salary-mistake-amount",
      })
    );
    rows.appendChild(item);
  }
  block.appendChild(rows);
  return block;
}

// ---------------------------------------------------------------------------
// Notifications (admins): one message to the broker accounts
//
// This tab sends an announcement, it does not write broker data. The admin
// picks WHERE it goes (the broker client, email, or both), WHO receives it
// (every account, only the accounts whose broker sees prices, or only the
// owners) and can narrow that to some brokers - with cut-off brokers and
// sub-brokers optionally left out.
//
// The server owns the recipient resolution: POST /office/notifications/preview
// answers with the very numbers the send will use, so the reach shown under the
// form can never disagree with what goes out, and the account list is never
// taken from this screen (a hand-edited request cannot address anybody the
// admin did not pick).
//
// The delivery itself is a database row per account and per address, written in
// one transaction before anything is pushed or mailed (see
// InsuranceServer/db/brokerNotifications.js). This tab is therefore a writer,
// not a queue: if the window closes halfway, the notification is either fully
// sent or not sent at all.
//
// The history below the form is the office's record: how many accounts it
// reached, how many have read it, and how the emails are doing (a failed
// address keeps its error and can be retried).
// ---------------------------------------------------------------------------

// What the admin has typed so far. Kept outside the view so switching tabs and
// coming back does not throw away a half-written announcement.
let notificationDraft = null;

// The last answer from the preview endpoint, so the confirmation can quote the
// same numbers the form shows.
let notificationReach = null;

// One timer for the debounced preview request.
let notificationPreviewTimer = null;

function notificationDraftState() {
  if (!notificationDraft) {
    notificationDraft = {
      title: "",
      body: "",
      inapp: true,
      email: false,
      category: "all",
      selection: "all",
      brokerIds: [],
      brokerFilter: "",
      excludeCutOff: false,
      includeSubBrokers: false,
      includeSuspended: false,
      priority: "normal",
      expiresAt: "",
    };
  }
  return notificationDraft;
}

/**
 * The request body for both the preview and the send.
 *
 * `body` is HTML: the office writes the message in a rich-text box, the same
 * way a Gmail compose window works (see notificationEditorNode). The server
 * sanitizes it before storing, mailing or handing it back, so what this sends
 * is a draft, never a trusted document.
 *
 * `brokerIds: null` means "every broker"; an empty list means "the admin chose
 * selected brokers and ticked none", which the server sends to nobody instead
 * of everybody.
 */
function notificationPayload(draft) {
  const channels = [];
  if (draft.inapp) channels.push("inapp");
  if (draft.email) channels.push("email");
  return {
    title: String(draft.title || "").trim(),
    body: String(draft.body || "").trim(),
    channels,
    category: draft.category,
    priority: draft.priority,
    brokerIds: draft.selection === "selected" ? draft.brokerIds.slice() : null,
    excludeCutOff: Boolean(draft.excludeCutOff),
    includeSubBrokers: Boolean(draft.includeSubBrokers),
    includeSuspended: Boolean(draft.includeSuspended),
    expiresAt: draft.expiresAt || null,
  };
}

/** The first thing that is missing, as a translation key ("" when complete). */
function notificationProblem(payload) {
  if (!payload.title) return "notif.titleRequired";
  // Empty markup is not a message: "<p><br></p>" is what an untouched editor
  // leaves behind, and a notification that says nothing is refused.
  if (!notificationPlainText(payload.body)) return "notif.bodyRequired";
  if (payload.channels.length === 0) return "notif.channelRequired";
  if (payload.brokerIds && payload.brokerIds.length === 0) return "notif.brokerRequired";
  return "";
}

async function notificationsView() {
  const draft = notificationDraftState();

  // The broker list feeds the picker (name, code, addresses, cut-off and
  // sub-broker tags). Admins may read it; workers cannot, which is why this tab
  // is admin-only.
  const [brokersData, historyData] = await Promise.all([
    api("/brokers"),
    api("/office/notifications"),
  ]);
  const brokers = ((brokersData && brokersData.brokers) || []).slice();
  const sent = (historyData && historyData.notifications) || [];

  const hero = el("header", null, { class: "notif-hero" });
  const heroText = el("div", null, { class: "notif-hero-text" });
  heroText.appendChild(el("h2", t("notif.title"), { class: "notif-title" }));
  heroText.appendChild(el("p", t("notif.subtitle"), { class: "notif-subtitle" }));
  hero.appendChild(heroText);
  const refresh = el("button", t("refresh"), {
    class: "secondary small",
    type: "button",
  });
  refresh.addEventListener("click", () => {
    notificationPreviewTimer = null;
    runLoader(() => notificationsView());
  });
  hero.appendChild(refresh);

  // The history block is rebuilt on its own after a retry or a delete, so the
  // form (and the cursor in it) is left alone.
  const historyHolder = el("div", null, { class: "notif-history" });
  const renderHistory = (list) => {
    historyHolder.replaceChildren(notificationHistoryNode(list, refreshHistory));
  };
  const refreshHistory = async () => {
    try {
      const fresh = await api("/office/notifications");
      renderHistory((fresh && fresh.notifications) || []);
    } catch (err) {
      toast(err.message, "error");
    }
  };
  renderHistory(sent);

  Content.replaceChildren(
    hero,
    notificationComposeNode(draft, brokers, {
      onSent: () => {
        // A sent announcement starts from a clean sheet; the tab stays open so
        // the history it just added to is on screen.
        notificationDraft = null;
        notificationReach = null;
        runLoader(() => notificationsView());
      },
      onPreview: (reach) => {
        notificationReach = reach;
      },
    }),
    notificationHistoryHeadingNode(),
    historyHolder
  );
}

/**
 * Ask the server who the current options reach, after the admin stops fiddling.
 *
 * Debounced, because every toggle and every typed digit changes the answer and
 * a request per keystroke would be noise. The answer is what the form shows and
 * what the confirmation repeats - never a number computed here.
 *
 * @param {object} draft
 * @param {HTMLElement} line  Where the "N accounts · M brokers · K emails" goes.
 * @param {(reach: object|null) => void} [onResult]
 */
function refreshNotificationReach(draft, line, onResult) {
  if (notificationPreviewTimer) clearTimeout(notificationPreviewTimer);

  const paint = (reach) => {
    line.replaceChildren();
    line.classList.remove("notif-reach-empty", "notif-reach-warn");
    // Whatever happens, the confirmation must not quote a previous answer: a
    // reach that could not be worked out (or that is empty) clears it.
    if (typeof onResult === "function") onResult(reach || null);
    if (!reach) {
      line.appendChild(el("span", t("notif.reachUnknown"), { class: "muted" }));
      return;
    }
    const counts = reach.counts || { accounts: 0, brokers: 0, emails: 0 };
    // A broker can be reached by email without having a login at all, so the
    // only empty reach is "no account AND no address".
    if (counts.accounts === 0 && counts.emails === 0) {
      line.classList.add("notif-reach-warn");
      line.appendChild(el("span", t("notif.reachNone")));
      return;
    }
    line.appendChild(
      el(
        "span",
        fmt(t("notif.reach"), {
          accounts: counts.accounts,
          brokers: counts.brokers,
          emails: counts.emails,
        })
      )
    );
    if (counts.accounts === 0) {
      // Email only: nobody has a login to show the card to, and the admin
      // should know that before sending.
      line.classList.add("notif-reach-warn");
      line.appendChild(
        el("span", t("notif.reachEmailOnly"), { class: "notif-reach-hint" })
      );
    } else if (reach.emailReady === false) {
      line.classList.add("notif-reach-warn");
      line.appendChild(el("span", t("notif.reachNoEmail"), { class: "notif-reach-hint" }));
    }
  };

  notificationPreviewTimer = setTimeout(async () => {
    notificationPreviewTimer = null;
    try {
      const reach = await api("/office/notifications/preview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(notificationPayload(draft)),
      });
      paint(reach);
    } catch (err) {
      console.error("Failed to preview the notification recipients:", err);
      paint(null);
    }
  }, 250);
}

/** One labelled block of the compose grid. */
function notifField(labelText, node, extraClass) {
  const wrap = el("div", null, {
    class: `notif-field ${extraClass || ""}`.trim(),
  });
  wrap.appendChild(el("span", labelText, { class: "notif-label" }));
  wrap.appendChild(node);
  return wrap;
}

// The most a message may say, in READABLE characters (the markup around them
// is the server's business). The same number as MAX_BODY_LENGTH on the server.
const NOTIFICATION_BODY_LIMIT = 10000;

// The formatting a Gmail-style composer offers. Each button runs one editing
// command on the current selection; `label` is both the tooltip and the
// screen-reader name, `glyph` is what the office clicks.
const NOTIFICATION_FORMAT_BUTTONS = [
  { command: "bold", label: "notif.fmtBold", glyph: "B", className: "notif-tool-bold" },
  { command: "italic", label: "notif.fmtItalic", glyph: "I", className: "notif-tool-italic" },
  {
    command: "underline",
    label: "notif.fmtUnderline",
    glyph: "U",
    className: "notif-tool-underline",
  },
  {
    command: "strikeThrough",
    label: "notif.fmtStrike",
    glyph: "S",
    className: "notif-tool-strike",
  },
  {
    command: "insertUnorderedList",
    label: "notif.fmtBullets",
    glyph: "•",
    className: "notif-tool-list",
  },
  {
    command: "insertOrderedList",
    label: "notif.fmtNumbers",
    glyph: "1.",
    className: "notif-tool-list",
  },
  { command: "createLink", label: "notif.fmtLink", glyph: "🔗", className: "" },
  { command: "removeFormat", label: "notif.fmtClear", glyph: "T✕", className: "" },
];

// The commands whose state the toolbar shows as pressed while the caret is
// inside one (the same six Gmail highlights).
const NOTIFICATION_TOGGLE_COMMANDS = [
  "bold",
  "italic",
  "underline",
  "strikeThrough",
  "insertUnorderedList",
  "insertOrderedList",
];

/**
 * Run one formatting command on the editor's selection.
 *
 * The command is only asked for; what it produced is read back from the editor
 * itself. `document.execCommand` is deprecated but it is still the only thing a
 * page without an editor library has, and Chromium - the one engine this app
 * runs on - implements all of these.
 *
 * @param {HTMLElement} editor
 * @param {string} command
 * @param {string} [value]
 * @returns {boolean}
 */
function notificationApplyFormat(editor, command, value) {
  try {
    return document.execCommand(command, false, value === undefined ? null : value);
  } catch (err) {
    console.error(`Formatting command "${command}" failed:`, err);
    return false;
  }
}

/**
 * The message box: a rich-text editor with a formatting toolbar, because a
 * wall of text is a bad way to tell somebody about new prices or a holiday.
 *
 * What is edited is HTML; what the draft keeps is that HTML. Everything else -
 * the character counter, "is the message empty", the preview - asks
 * notificationPlainText() for the readable words, so an empty paragraph can
 * never pass for a message.
 *
 * @param {object} draft  The message outlives this view (draft.body).
 * @param {Function} onChange  Called after every edit and every command.
 * @returns {HTMLElement}
 */
function notificationEditorNode(draft, onChange) {
  const box = el("div", null, { class: "notif-editor-box" });
  const editor = el("div", null, {
    class: "notif-editor",
    contenteditable: "true",
    role: "textbox",
    "aria-multiline": "true",
    "aria-label": t("notif.fieldBody"),
    "data-placeholder": t("notif.bodyPlaceholder"),
    spellcheck: "true",
  });

  // What the draft already holds: leaving the tab and coming back must not
  // throw away a half-written announcement.
  const initial = notificationSanitizeHtml(draft.body || "", { keepLinks: true });
  if (initial) editor.innerHTML = initial;

  // The selection is lost when a dialog takes the focus, so it is remembered
  // while the office is writing and put back before the link is created.
  //
  // It is only remembered while the box is the control being edited. Focus
  // leaving is exactly the moment the browser empties the selection and leaves
  // a collapsed caret behind, and saving THAT is what made the link dialog drop
  // the address at the start of the message instead of linking the chosen words.
  let savedRange = null;
  const rememberRange = () => {
    if (document.activeElement !== editor) return;
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) return;
    const range = selection.getRangeAt(0);
    if (editor.contains(range.commonAncestorContainer)) {
      savedRange = range.cloneRange();
    }
  };
  const restoreRange = () => {
    if (!savedRange) return;
    const selection = window.getSelection();
    if (!selection) return;
    selection.removeAllRanges();
    selection.addRange(savedRange);
  };

  const syncDraft = () => {
    draft.body = editor.innerHTML;
    editor.classList.toggle("is-empty", !notificationPlainText(draft.body));
    if (typeof onChange === "function") onChange();
  };

  const toolbar = el("div", null, {
    class: "notif-toolbar",
    role: "toolbar",
    "aria-label": t("notif.formatHint"),
  });

  for (const entry of NOTIFICATION_FORMAT_BUTTONS) {
    const button = el("button", entry.glyph, {
      class: `notif-tool ${entry.className || ""}`.trim(),
      type: "button",
      title: t(entry.label),
      "aria-label": t(entry.label),
      "aria-pressed": "false",
      "data-command": entry.command,
    });
    // mousedown, not click: the editor must keep the selection the button is
    // about to format.
    button.addEventListener("mousedown", (event) => event.preventDefault());
    button.addEventListener("click", () => {
      if (entry.command === "createLink") {
        openNotificationLinkDialog(editor, rememberRange, restoreRange, syncDraft);
        return;
      }
      editor.focus();
      restoreRange();
      notificationApplyFormat(editor, entry.command);
      rememberRange();
      syncDraft();
    });
    toolbar.appendChild(button);
  }

  // The pressed state of the toolbar follows the caret: it is read after every
  // edit and every command, and only while this editor is the one being used.
  const paintToolbar = () => {
    for (const button of toolbar.querySelectorAll(".notif-tool")) {
      const command = button.getAttribute("data-command");
      if (!NOTIFICATION_TOGGLE_COMMANDS.includes(command)) continue;
      let pressed = false;
      try {
        pressed = document.queryCommandState(command);
      } catch (err) {
        pressed = false;
      }
      button.setAttribute("aria-pressed", pressed ? "true" : "false");
    }
  };

  editor.addEventListener("input", () => {
    syncDraft();
    paintToolbar();
  });
  // Typing and a keyboard selection (shift+arrows) are remembered here too, so
  // the words chosen for a link are known even when the toolbar is reached with
  // Tab instead of the mouse.
  editor.addEventListener("keyup", () => {
    rememberRange();
    paintToolbar();
  });
  editor.addEventListener("mouseup", () => {
    rememberRange();
    paintToolbar();
  });
  // Deliberately no "blur"/"focus" listener on the box: by the time it is
  // blurred the browser has already emptied the selection, so saving it there
  // would throw away the words the office picked for the link.

  // A paste brings whatever the source had - a table, a script, a style. It is
  // put through the same allowlist as everything else, and falls back to plain
  // text when that leaves nothing worth keeping.
  editor.addEventListener("paste", (event) => {
    const data = event.clipboardData;
    if (!data) return;
    event.preventDefault();
    const html = data.getData("text/html");
    const text = data.getData("text/plain");
    const clean = html ? notificationSanitizeHtml(html, { keepLinks: true }) : "";
    if (clean && notificationPlainText(clean)) {
      notificationApplyFormat(editor, "insertHTML", clean);
    } else if (text) {
      notificationApplyFormat(editor, "insertText", text);
    }
    syncDraft();
    paintToolbar();
  });

  box.appendChild(toolbar);
  box.appendChild(editor);
  box.appendChild(el("p", t("notif.formatHint"), { class: "muted notif-format-hint" }));

  // The first state is written into the draft silently: the compose card is
  // still being built around this box, so nothing may ask for a preview yet.
  // The card asks for the first reach once everything is on the page.
  draft.body = editor.innerHTML;
  editor.classList.toggle("is-empty", !notificationPlainText(draft.body));

  box.focusTarget = editor;
  return box;
}

/**
 * Ask for the address of a link, then make it one.
 *
 * The dialog is the app's own modal (there is no window.prompt in Electron),
 * and the editor's selection is put back before the link is created, so the
 * words the office selected are what becomes clickable.
 *
 * @param {HTMLElement} editor
 * @param {Function} rememberRange
 * @param {Function} restoreRange
 * @param {Function} onChange
 */
function openNotificationLinkDialog(editor, rememberRange, restoreRange, onChange) {
  rememberRange();
  const form = el("div", null, { class: "notif-link-dialog" });
  form.appendChild(el("p", t("notif.linkHint"), { class: "muted" }));
  const url = input("url", "", "https://...");
  form.appendChild(url);

  const actions = el("div", null, { class: "notif-link-actions" });
  const insert = el("button", t("notif.linkInsert"), { type: "button" });
  const cancel = el("button", t("confirmCancel"), {
    class: "secondary",
    type: "button",
  });
  // Cancelling must hand the caret back to the message: the dialog took the
  // focus, and leaving it on a button that is now hidden would swallow the
  // office's next keystrokes.
  cancel.addEventListener("click", () => {
    closeModal();
    editor.focus();
  });
  insert.addEventListener("click", () => {
    // "example.com/prices" is what a person types; the scheme is what makes it
    // a link. Anything that still does not look like a link is refused instead
    // of stored.
    const typed = String(url.value || "").trim();
    const candidate =
      typed && !/^[a-z][a-z0-9+.-]*:/i.test(typed) ? `https://${typed}` : typed;
    const href = notificationSafeHref(candidate);
    if (!href) {
      toast(t("notif.linkInvalid"), "error");
      url.focus();
      return;
    }
    closeModal();
    editor.focus();
    restoreRange();
    const selection = window.getSelection();
    const selected = selection ? String(selection) : "";
    if (selected) {
      notificationApplyFormat(editor, "createLink", href);
    } else {
      // Nothing selected: the address becomes the text of the link, which is
      // what a person expects when they only typed an address.
      notificationApplyFormat(
        editor,
        "insertHTML",
        `<a href="${notificationEscapeAttribute(href)}" rel="noopener noreferrer">` +
          `${notificationEscapeHtml(href)}</a>`
      );
    }
    rememberRange();
    if (typeof onChange === "function") onChange();
  });
  actions.appendChild(cancel);
  actions.appendChild(insert);
  form.appendChild(actions);

  openModal(t("notif.linkTitle"), form);
  url.addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    insert.click();
  });
}


/**
 * The compose form.
 *
 * Every control writes straight into the draft (which outlives this view) and
 * then asks for a fresh reach, so the numbers under the form always describe
 * the options currently on screen.
 *
 * @param {object} draft
 * @param {object[]} brokers  GET /brokers rows (name, code, emails, tags).
 * @param {{onSent?: Function, onPreview?: Function}} handlers
 */
function notificationComposeNode(draft, brokers, handlers) {
  const options = handlers || {};
  const card = el("section", null, { class: "notif-compose" });

  const head = el("div", null, { class: "notif-compose-head" });
  head.appendChild(el("h3", t("notif.compose")));
  head.appendChild(el("p", t("notif.composeHint"), { class: "muted" }));
  card.appendChild(head);

  const grid = el("div", null, { class: "notif-grid" });

  // ---- title
  const titleInput = input("text", draft.title, t("notif.titlePlaceholder"));
  titleInput.maxLength = 200;
  titleInput.addEventListener("input", () => {
    draft.title = titleInput.value;
    schedulePreview();
  });
  grid.appendChild(notifField(t("notif.fieldTitle"), titleInput, "notif-field-wide"));

  // ---- message
  // A rich-text box, not a textarea: the office writes the announcement the way
  // it would in Gmail, and the email goes out looking like that (the server
  // stores the formatted message and mails it as text/html too).
  const counter = el("span", "", { class: "muted notif-counter" });
  const paintCounter = () => {
    counter.textContent = fmt(t("notif.counter"), {
      n: notificationPlainText(draft.body).length,
      max: NOTIFICATION_BODY_LIMIT,
    });
  };
  paintCounter();
  const bodyEditor = notificationEditorNode(draft, () => {
    paintCounter();
    schedulePreview();
  });
  const bodyField = notifField(t("notif.fieldBody"), bodyEditor, "notif-field-wide");
  bodyField.appendChild(counter);
  grid.appendChild(bodyField);

  // ---- where it goes
  const channels = el("div", null, { class: "notif-toggles" });
  const inappToggle = checkboxToggle(t("notif.channelInapp"), draft.inapp);
  inappToggle.input.addEventListener("change", () => {
    draft.inapp = inappToggle.input.checked;
    schedulePreview();
  });
  const emailToggle = checkboxToggle(t("notif.channelEmail"), draft.email);
  emailToggle.input.addEventListener("change", () => {
    draft.email = emailToggle.input.checked;
    schedulePreview();
  });
  channels.appendChild(inappToggle);
  channels.appendChild(emailToggle);
  grid.appendChild(
    notifField(t("notif.fieldChannels"), channels, "notif-field-wide")
  );

  // ---- who receives it
  const categoryBox = el("div", null, { class: "notif-radios" });
  for (const entry of [
    ["all", "notif.categoryAll", "notif.categoryAllHint"],
    ["priced", "notif.categoryPriced", "notif.categoryPricedHint"],
    ["owners", "notif.categoryOwners", "notif.categoryOwnersHint"],
  ]) {
    const [value, labelKey, hintKey] = entry;
    const row = el("label", null, { class: "notif-radio" });
    const radio = input("radio");
    radio.name = "notifCategory";
    radio.value = value;
    radio.checked = draft.category === value;
    radio.addEventListener("change", () => {
      if (!radio.checked) return;
      draft.category = value;
      schedulePreview();
    });
    row.appendChild(radio);
    const text = el("span", null, { class: "notif-radio-text" });
    text.appendChild(el("strong", t(labelKey)));
    text.appendChild(el("span", t(hintKey), { class: "muted notif-radio-hint" }));
    row.appendChild(text);
    categoryBox.appendChild(row);
  }
  grid.appendChild(
    notifField(t("notif.fieldRecipients"), categoryBox, "notif-field-wide")
  );

  // ---- some brokers only
  const scopeBox = el("div", null, { class: "notif-scope" });
  const pickerWrap = el("div", null, { class: "notif-picker" });
  const syncSelectionUi = () => {
    pickerWrap.style.display = draft.selection === "selected" ? "" : "none";
  };
  for (const entry of [
    ["all", "notif.scopeAll"],
    ["selected", "notif.scopeSelected"],
  ]) {
    const [value, labelKey] = entry;
    const row = el("label", null, { class: "notif-radio" });
    const radio = input("radio");
    radio.name = "notifScope";
    radio.value = value;
    radio.checked = draft.selection === value;
    radio.addEventListener("change", () => {
      if (!radio.checked) return;
      draft.selection = value;
      syncSelectionUi();
      schedulePreview();
    });
    row.appendChild(radio);
    row.appendChild(el("span", t(labelKey), { class: "notif-radio-text" }));
    scopeBox.appendChild(row);
  }
  pickerWrap.appendChild(notificationBrokerPicker(draft, brokers, schedulePreview));
  syncSelectionUi();
  scopeBox.appendChild(pickerWrap);
  grid.appendChild(notifField(t("notif.fieldBrokers"), scopeBox, "notif-field-wide"));

  // ---- the remaining recipient filters
  const extras = el("div", null, { class: "notif-toggles" });
  for (const entry of [
    ["excludeCutOff", "notif.skipCutOff"],
    ["includeSubBrokers", "notif.includeSubs"],
    ["includeSuspended", "notif.includeSuspended"],
  ]) {
    const [prop, labelKey] = entry;
    const toggle = checkboxToggle(t(labelKey), draft[prop]);
    toggle.input.addEventListener("change", () => {
      draft[prop] = toggle.input.checked;
      schedulePreview();
    });
    extras.appendChild(toggle);
  }
  grid.appendChild(notifField(t("notif.fieldOptions"), extras, "notif-field-wide"));

  // ---- priority and expiry
  const prioritySelect = select(
    [
      { label: t("notif.priorityNormal"), value: "normal" },
      { label: t("notif.priorityImportant"), value: "important" },
    ],
    draft.priority
  );
  prioritySelect.addEventListener("change", () => {
    draft.priority = prioritySelect.value;
  });
  grid.appendChild(notifField(t("notif.fieldPriority"), prioritySelect));

  const expiry = input("date", draft.expiresAt);
  expiry.addEventListener("change", () => {
    draft.expiresAt = expiry.value;
  });
  grid.appendChild(notifField(t("notif.fieldExpires"), expiry));

  card.appendChild(grid);

  // ---- reach + send
  const foot = el("footer", null, { class: "notif-actions" });
  const reachLine = el("div", null, { class: "notif-reach notif-reach-empty" });
  reachLine.appendChild(el("span", t("notif.reachUnknown"), { class: "muted" }));
  foot.appendChild(reachLine);
  foot.appendChild(el("div", null, { class: "spacer" }));
  const sendBtn = el("button", t("notif.send"), {
    type: "button",
    class: "notif-send",
  });
  sendBtn.addEventListener("click", () => void sendNotification(draft, options));
  foot.appendChild(sendBtn);
  card.appendChild(foot);

  // Declared after the controls that call it, which hoisting makes safe.
  function schedulePreview() {
    refreshNotificationReach(draft, reachLine, options.onPreview);
  }
  // The first answer is asked for at once, so the form opens with real numbers.
  schedulePreview();

  return card;
}

/**
 * The "selected brokers" picker: a searchable list of every broker with its
 * code, how many addresses it has, and its cut-off / sub-broker tags.
 *
 * It only records WHICH brokers the admin ticked. Who inside those brokers
 * receives the notification is still the category's decision, taken on the
 * server - this list never names an account.
 *
 * @param {object} draft
 * @param {object[]} brokers
 * @param {Function} onChange  Called after a tick (asks for a fresh reach).
 */
function notificationBrokerPicker(draft, brokers, onChange) {
  const wrap = el("div", null, { class: "notif-picker-box" });

  const search = input("search", draft.brokerFilter, t("notif.searchBrokers"));
  search.addEventListener("input", () => {
    draft.brokerFilter = search.value;
    renderList();
  });
  wrap.appendChild(search);

  const count = el("p", "", { class: "muted notif-picker-count" });
  wrap.appendChild(count);

  const list = el("div", null, { class: "notif-picker-list" });
  wrap.appendChild(list);

  const empty = el("p", t("notif.noBrokers"), {
    class: "muted notif-picker-empty",
  });
  empty.style.display = "none";
  wrap.appendChild(empty);

  function renderList() {
    const query = String(draft.brokerFilter || "").trim().toLowerCase();
    list.replaceChildren();
    let shown = 0;
    for (const broker of brokers) {
      const id = Number(broker.id);
      const name = String(broker.Name || "");
      const code = String(broker.Code || "");
      if (
        query &&
        !name.toLowerCase().includes(query) &&
        !code.toLowerCase().includes(query)
      ) {
        continue;
      }
      shown++;
      const row = el("label", null, { class: "notif-picker-row" });
      const box = input("checkbox");
      box.checked = draft.brokerIds.includes(id);
      box.addEventListener("change", () => {
        if (box.checked) {
          if (!draft.brokerIds.includes(id)) draft.brokerIds.push(id);
        } else {
          draft.brokerIds = draft.brokerIds.filter((value) => value !== id);
        }
        paintCount();
        onChange();
      });
      row.appendChild(box);

      const text = el("span", null, { class: "notif-picker-text" });
      text.appendChild(el("span", name, { class: "notif-picker-name" }));
      if (code) text.appendChild(el("span", code, { class: "notif-picker-code" }));
      const emails = (broker.emails || []).filter(Boolean).length;
      text.appendChild(
        el("span", fmt(t("notif.brokerMeta"), { emails }), {
          class: "muted notif-picker-meta",
        })
      );
      if (Number(broker.CutOff) === 1) {
        text.appendChild(el("span", t("notif.brokerCutOff"), { class: "notif-tag" }));
      }
      if (Number(broker.IsSubBroker) === 1) {
        text.appendChild(el("span", t("notif.brokerSub"), { class: "notif-tag" }));
      }
      row.appendChild(text);
      list.appendChild(row);
    }
    empty.style.display = shown === 0 ? "" : "none";
    paintCount();
  }

  function paintCount() {
    count.textContent = fmt(t("notif.selectedCount"), {
      n: draft.brokerIds.length,
    });
  }

  renderList();
  return wrap;
}

/**
 * Ask once more, then send.
 *
 * The confirmation repeats the numbers the form shows (the last preview), so the
 * admin confirms exactly who will be reached. Nothing is sent before that
 * answer: an announcement cannot be taken back.
 *
 * @param {object} draft
 * @param {{onSent?: Function}} handlers
 */
async function sendNotification(draft, handlers) {
  const options = handlers || {};
  const payload = notificationPayload(draft);
  const problem = notificationProblem(payload);
  if (problem) {
    toast(t(problem), "error");
    return;
  }

  const reach = notificationReach && notificationReach.counts
    ? notificationReach.counts
    : null;
  // An email-only reach (a broker with an address but no login yet) has no
  // account to name, so the question says what will actually happen.
  const emails = payload.channels.includes("email") && reach ? reach.emails : 0;
  const confirmed = await appConfirm(
    reach
      ? reach.accounts > 0
        ? fmt(t("notif.confirm"), {
            accounts: reach.accounts,
            brokers: reach.brokers,
            emails,
          })
        : fmt(t("notif.confirmEmailOnly"), {
            brokers: reach.brokers,
            emails,
          })
      : t("notif.confirmNoReach"),
    {
      title: t("notif.confirmTitle"),
      confirmLabel: t("notif.send"),
      danger: true,
    }
  );
  if (!confirmed) return;

  try {
    const result = await api("/office/notifications", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const counts = (result && result.counts) || { accounts: 0, emails: 0 };
    toast(
      counts.accounts > 0
        ? fmt(t("notif.sent"), {
            accounts: counts.accounts,
            emails: counts.emails,
          })
        : fmt(t("notif.sentEmailOnly"), { emails: counts.emails }),
      "success"
    );
    if (typeof options.onSent === "function") options.onSent(result);
  } catch (err) {
    // The two refusals the admin can act on are named, not shown as raw text.
    if (err && err.code === "no_recipients") {
      toast(t("notif.reachNone"), "error");
      return;
    }
    if (err && err.code === "no_email_addresses") {
      toast(t("notif.reachNoEmail"), "error");
      return;
    }
    toast((err && err.message) || t("serverError"), "error");
  }
}

/** The heading above the history table. */
function notificationHistoryHeadingNode() {
  const box = el("div", null, { class: "notif-history-head" });
  box.appendChild(el("h2", t("notif.history")));
  box.appendChild(el("p", t("notif.historyHint"), { class: "muted" }));
  return box;
}

/** The channel chips of one history row ("In the app", "Email"). */
function notificationChannelChips(channels) {
  const box = el("span", null, { class: "notif-channels" });
  const list = Array.isArray(channels) ? channels : [];
  if (list.includes("inapp")) {
    box.appendChild(el("span", t("notif.channelInappShort"), { class: "notif-channel" }));
  }
  if (list.includes("email")) {
    box.appendChild(el("span", t("notif.channelEmailShort"), { class: "notif-channel" }));
  }
  return box;
}

/**
 * How far the emails of one notification got: sent out of queued, with the
 * failed ones marked. A queued-but-not-yet-sent mail is normal (the queue
 * drains in the background), a failed one needs a human.
 */
function notificationEmailCell(notification) {
  const stats = (notification.stats && notification.stats.emails) || {};
  const total = Number(stats.total) || 0;
  if (total === 0) return el("span", "—", { class: "muted" });
  const box = el("span", null, { class: "notif-emails" });
  box.appendChild(
    el("span", `${Number(stats.sent) || 0}/${total}`, {
      class: "notif-email-count",
    })
  );
  if (Number(stats.failed) > 0) {
    box.appendChild(
      el("span", fmt(t("notif.emailFailed"), { n: Number(stats.failed) }), {
        class: "notif-email-failed",
      })
    );
  } else if (Number(stats.pending) > 0) {
    box.appendChild(
      el("span", fmt(t("notif.emailPending"), { n: Number(stats.pending) }), {
        class: "notif-email-pending",
      })
    );
  }
  return box;
}

/**
 * The history: one row per sent notification, newest first.
 *
 * A row opens the detail (every account and every address); the actions are the
 * two things an admin does afterwards - retry the addresses that were given up
 * on, or take the notification off the brokers' lists.
 *
 * @param {object[]} list
 * @param {Function} refresh  Re-reads the list after an action.
 */
function notificationHistoryNode(list, refresh) {
  if (!list || list.length === 0) {
    const empty = el("div", null, { class: "notif-history-empty" });
    empty.appendChild(el("h3", t("notif.historyEmptyTitle")));
    empty.appendChild(el("p", t("notif.historyEmptyHint"), { class: "muted" }));
    return empty;
  }

  return renderTable(
    list,
    [
      {
        key: "createdAt",
        label: t("notif.colWhen"),
        render: (_value, row) => el("span", formatDateTime(row.createdAt)),
      },
      {
        key: "title",
        label: t("notif.colTitle"),
        render: (_value, row) => {
          const box = el("div", null, { class: "notif-title-cell" });
          box.appendChild(el("strong", row.title || "—"));
          if (row.priority === "important") {
            box.appendChild(el("span", t("notif.important"), { class: "notif-tag important" }));
          }
          return box;
        },
      },
      { key: "author", label: t("author") },
      {
        key: "channels",
        label: t("notif.colChannels"),
        render: (_value, row) => notificationChannelChips(row.channels),
      },
      {
        key: "stats",
        label: t("notif.colRead"),
        render: (_value, row) => {
          const stats = row.stats || {};
          const recipients = Number(stats.recipients) || 0;
          const seen = Number(stats.seen) || 0;
          return el("span", `${seen} / ${recipients}`, {
            class: "notif-read-count",
            title: t("notif.colReadHint"),
          });
        },
      },
      {
        key: "emails",
        label: t("notif.colEmails"),
        render: (_value, row) => notificationEmailCell(row),
      },
    ],
    (row) => {
      const stats = (row.stats && row.stats.emails) || {};
      const actions = [];
      if (Number(stats.failed) > 0) {
        actions.push({
          label: t("notif.retryEmails"),
          class: "secondary",
          title: t("notif.retryEmailsHint"),
          onClick: () => void retryNotificationEmailsAction(row, refresh),
        });
      }
      actions.push({
        label: t("delete"),
        class: "danger",
        onClick: () => void deleteNotificationAction(row, refresh),
      });
      return actions;
    },
    null,
    (row) => void showNotificationDetail(row)
  );
}

/**
 * Requeue the addresses that were given up on and let the server start sending
 * them again at once (it drains the queue in the background).
 */
async function retryNotificationEmailsAction(notification, refresh) {
  try {
    const result = await api(
      `/office/notifications/${notification.id}/retry-emails`,
      { method: "POST" }
    );
    const requeued = Number(result && result.requeued) || 0;
    if (requeued === 0) {
      toast(t("notif.nothingToRetry"), "error");
      return;
    }
    toast(fmt(t("notif.retryStarted"), { n: requeued }), "success");
    if (typeof refresh === "function") await refresh();
  } catch (err) {
    toast(err.message, "error");
  }
}

/** Take a notification off the brokers' lists. The record of it is kept. */
async function deleteNotificationAction(notification, refresh) {
  const confirmed = await appConfirm(
    fmt(t("notif.deleteConfirm"), { title: notification.title || "" }),
    { title: t("notif.deleteTitle"), confirmLabel: t("delete"), danger: true }
  );
  if (!confirmed) return;
  try {
    await api(`/office/notifications/${notification.id}`, { method: "DELETE" });
    toast(t("notif.deleted"), "success");
    if (typeof refresh === "function") await refresh();
  } catch (err) {
    toast(err.message, "error");
  }
}

/**
 * Everything the office knows about one notification: every account it was
 * addressed to (and whether that account has read it) and every address in the
 * mail queue (with its last error, so a broken address can be fixed and
 * retried).
 */
async function showNotificationDetail(notification) {
  let detail = null;
  try {
    detail = await api(`/office/notifications/${notification.id}`);
  } catch (err) {
    toast(err.message, "error");
    return;
  }
  if (!detail) return;

  const body = el("div", null, { class: "notif-detail" });
  const item = detail.notification || {};

  const summary = el("div", null, { class: "notif-detail-summary" });
  const summaryRow = (label, value) => {
    const row = el("div", null, { class: "notif-detail-row" });
    row.appendChild(el("span", label, { class: "notif-detail-label" }));
    row.appendChild(el("span", value, { class: "notif-detail-value" }));
    summary.appendChild(row);
  };
  summaryRow(t("notif.colWhen"), formatDateTime(item.createdAt));
  summaryRow(t("author"), item.author || "—");
  summaryRow(t("notif.colChannels"), (item.channels || [])
    .map((channel) =>
      t(channel === "email" ? "notif.channelEmailShort" : "notif.channelInappShort")
    )
    .join(" · "));
  summaryRow(
    t("notif.colRead"),
    `${Number(item.stats && item.stats.seen) || 0} / ${
      Number(item.stats && item.stats.recipients) || 0
    }`
  );
  if (item.expiresAt) {
    summaryRow(t("notif.fieldExpires"), formatDateTime(item.expiresAt));
  }
  body.appendChild(summary);

  const message = el("div", null, { class: "notif-detail-message" });
  message.appendChild(el("h3", item.title || "—"));
  // The office sees exactly what the broker sees: the formatted message (an
  // older, text-only row is turned into paragraphs first). The markup is
  // sanitized here as well as on the server - a client never trusts one.
  const messageBody = el("div", null, { class: "notif-detail-body" });
  messageBody.innerHTML = notificationBodyHtml(item);
  message.appendChild(messageBody);
  body.appendChild(message);

  const accountsTitle = el("h3", t("notif.detailAccounts"), {
    class: "notif-detail-heading",
  });
  body.appendChild(accountsTitle);
  body.appendChild(
    renderTable(
      detail.accounts || [],
      [
        { key: "username", label: t("notif.detailAccount") },
        {
          key: "brokerName",
          label: t("brokers"),
          render: (_value, row) =>
            [row.brokerName, row.brokerCode].filter(Boolean).join(" · "),
        },
        {
          key: "seenAt",
          label: t("notif.detailSeen"),
          render: (_value, row) =>
            row.seenAt ? formatDateTime(row.seenAt) : el("span", t("notif.detailUnread"), {
              class: "notif-unread",
            }),
        },
      ],
      null,
      null,
      null
    )
  );

  const emails = detail.emails || [];
  if (emails.length > 0) {
    body.appendChild(
      el("h3", t("notif.detailEmails"), { class: "notif-detail-heading" })
    );
    body.appendChild(
      renderTable(
        emails,
        [
          { key: "email", label: t("notif.detailAddress") },
          {
            key: "status",
            label: t("notif.detailStatus"),
            render: (_value, row) => {
              const key =
                row.status === "sent"
                  ? "notif.detailSent"
                  : row.status === "failed"
                  ? "notif.detailFailed"
                  : "notif.detailQueued";
              return el("span", t(key), { class: `notif-mail-state ${row.status}` });
            },
          },
          { key: "attempts", label: t("notif.detailAttempts") },
          {
            key: "lastError",
            label: t("notif.detailError"),
            render: (_value, row) =>
              row.lastError
                ? el("span", row.lastError, { class: "notif-mail-error" })
                : el("span", "—", { class: "muted" }),
          },
        ],
        null,
        null,
        null
      )
    );
  }

  openModal(t("notif.detailTitle"), body);
}


// ---------------------------------------------------------------------------
// Bills (admins and employees)
// ---------------------------------------------------------------------------
// A tab listing every broker with at least one active (unpaid) bill. The
// employee picks a bill from the broker's list and records the payment; the
// admin additionally sees the quick breakdown. The server strips the breakdown
// for role 2, so an employee never receives it (and this view renders none for
// them). Every bill is separate and paid on its own; a handover becomes credit
// spent on the bill being paid, and existing credit pays that bill directly.

// "15–31.12.2026" / "01–14.01.2027" (what the client shows for the period).
// Both days sit in the same month, so the ending day carries the month and
// year; a range crossing a month keeps the starting month, and one crossing a
// year keeps both years.
function billPeriodLabel(bill) {
  const part = (value) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value || "").trim());
    return m ? { y: m[1], m: m[2], d: m[3] } : null;
  };
  const from = part(bill && bill.periodStart);
  const to = part(bill && bill.periodEnd);
  if (from && to) {
    if (from.y === to.y && from.m === to.m) {
      return `${from.d}–${to.d}.${to.m}.${to.y}`;
    }
    if (from.y === to.y) {
      return `${from.d}.${from.m}–${to.d}.${to.m}.${to.y}`;
    }
    return `${from.d}.${from.m}.${from.y}–${to.d}.${to.m}.${to.y}`;
  }
  if (from) return `${from.d}.${from.m}.${from.y}`;
  if (to) return `${to.d}.${to.m}.${to.y}`;
  return "";
}

// The 72-hour window: due date and the first day the broker is blocked.
function billsDueText(bill) {
  const due = bill && bill.dueBy ? formatDateOnly(bill.dueBy) : "";
  const cut = bill && bill.cutOffFrom ? formatDateOnly(bill.cutOffFrom) : "";
  if (!due && !cut) return "—";
  if (due && cut) return fmt(t("bills.dueWithCut"), { due, cut });
  return due ? fmt(t("bills.dueBy"), { due }) : fmt(t("bills.cutFrom"), { cut });
}

// The oldest open bill of a broker row (the server also names it explicitly).
function billsOldestBill(row) {
  const list = (row && row.bills) || [];
  const id = Number(row && row.oldestBillId);
  return list.find((b) => Number(b.id) === id) || list[0] || null;
}

function billByIdOf(row, id) {
  const list = (row && row.bills) || [];
  return list.find((b) => Number(b.id) === Number(id)) || billsOldestBill(row);
}

// The label of a bill in the Bills tab dropdown: its period, what is still due
// and the cut-off-skipped marker.
function billsBillOptionLabel(bill) {
  const due =
    bill.outstanding !== undefined && bill.outstanding !== null
      ? bill.outstanding
      : bill.amount;
  return `${billPeriodLabel(bill)} — ${money(due)}${
    bill.cutOffSkipped ? ` · ${t("bills.cutOffSkippedTag")}` : ""
  }`;
}

// A broker counts as "cut-off skipped" while any of its open bills carries the
// one-time skip flag (the flag lives on the bill, not on the broker).
function billsHasSkippedCutOff(row) {
  return ((row && row.bills) || []).some((b) => Boolean(b && b.cutOffSkipped));
}

// The colour state of a broker's name in the Bills table (the colour is on the
// name, never on the whole row):
//   skipped  a bill's cut-off was skipped (light blue);
//   cutoff   the broker is cut off, or a bill's grace ends today / has ended
//            (dueBy <= today, or cutOffFrom <= today when dueBy is missing) -
//            it will be cut off, so the name is pink;
//   safe     there is still grace time left (light green), or nothing is left
//            to pay on the bill.
// A skipped bill never threatens the cut-off by itself, exactly like the
// server's automatic check, and neither does a bill the row's figures show with
// nothing left to pay (`isSettled(bill)`): a broker whose bill is covered by
// credit / payments is not cut off for it.
function billsRowState(row, today, isSettled) {
  const day = String(today || "").slice(0, 10);
  const dayOk = /^\d{4}-\d{2}-\d{2}$/.test(day);
  const settled = typeof isSettled === "function" ? isSettled : null;
  const bills = (row && row.bills) || [];
  const threat =
    Boolean(row && row.cutOff) ||
    bills.some((b) => {
      if (!b || b.cutOffSkipped) return false;
      if (settled && settled(b)) return false;
      const graceEnd = String(b.dueBy || b.cutOffFrom || "").slice(0, 10);
      return dayOk && /^\d{4}-\d{2}-\d{2}$/.test(graceEnd) && graceEnd <= day;
    });
  if (threat) return "cutoff";
  if (billsHasSkippedCutOff(row)) return "skipped";
  return "safe";
}

// The CSS class of a broker's name for its colour state.
function billsNameClass(row, today, isSettled) {
  const state = billsRowState(row, today, isSettled);
  if (state === "cutoff") return "bills-name-cutoff";
  if (state === "skipped") return "bills-name-skipped";
  return "bills-name-safe";
}

// Sort state of the Bills table. Kept outside the DOM so a sort, a refresh or
// switching back to the tab keeps the chosen order. Keys are the columns the
// table sorts by: code (ID), billCarried, billPeriodOwed, billTotal,
// billPaidInPeriod, billPayable and billStatus.
let billsSort = { key: null, dir: "desc" };

// Text typed into the Bills table's "Name" column header (filters the rows).
let billsNameFilter = "";

// The Bills table's "Name" header: an always-visible input that narrows the
// rows by name (same matching as the brokers table).
function billsNameFilterHeader(onChange) {
  return tableHeaderFilter({
    id: "BillsNameFilterInput",
    placeholder: t("name"),
    hint: t("brokerNameFilterHint"),
    clearLabel: t("brokerNameFilterClear"),
    value: billsNameFilter,
    onChange: (value) => {
      billsNameFilter = value;
      if (typeof onChange === "function") onChange();
    },
  });
}

// Everything about a broker row except its cut-off state. The live refresh uses
// it to tell "only the cut-off moved" (a Skip cutoff click) from a real change
// (a paid bill, a new bill) that needs the whole tab recalculated.
function billsRowSignature(row) {
  const list = (row && row.bills) || [];
  return JSON.stringify([
    Number(row && row.brokerId) || 0,
    String((row && row.name) || ""),
    String((row && row.code) || ""),
    Boolean(row && row.isSub),
    Number(row && row.parentBrokerId) || 0,
    Number(row && row.creditAvailable) || 0,
    Number(row && row.outstanding) || 0,
    Number(row && row.billCount) || 0,
    Number(row && row.oldestBillId) || 0,
    list.map((b) => [
      Number(b.id) || 0,
      String(b.periodStart || ""),
      String(b.periodEnd || ""),
      String(b.dueBy || ""),
      String(b.cutOffFrom || ""),
      String(b.status || ""),
      Number(b.amount) || 0,
      Number(b.creditApplied) || 0,
      Number(b.outstanding) || 0,
    ]),
  ]);
}

// The selected bill's running account, calculated the way the website's bills
// page does it (InsuranceWebsite/dashboard.js billFigures): the balance brought
// over from the previous period, the period's own charges, the two summed, what
// was paid during the period and what is still to pay. The period's payments
// and the period's opening/closing balances come from the broker's balance
// history (GET /brokers/:id/history), exactly like the website reads them.

// Money rounded to cents (float dust is not money).
function billsRound(value) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
}

// The handover credit already spent on a bill (`creditApplied`, never more
// than the bill itself). A server that does not send it has none applied.
function billCreditApplied(bill) {
  const amount = Number(bill && bill.amount) || 0;
  const applied = Number(bill && bill.creditApplied) || 0;
  return Math.max(0, Math.min(amount, billsRound(applied)));
}

// Whether a bill's amount already has the period's payments netted into it.
// A bill struck after the server's period-end-debt rule asks for the debt at
// the end of the period - the balance already nets every payment made inside
// it - so subtracting the period's payments again would understate the bill.
// Older bills ask for the period's own total (`charges - refund + carried`),
// which leaves the payments made inside the period to be taken off here. An
// admin adjustment keeps the same split.
function billNetsPeriodPayments(bill) {
  if (!bill) return false;
  const charges = Number(bill.charges);
  if (!Number.isFinite(charges)) return false;
  const refund = Number(bill.refund) || 0;
  const carried = Number(bill.carriedOver) || 0;
  const own = billsRound(Math.max(0, charges - refund + carried));
  const amount = Number(bill.amount) || 0;
  if (amount >= own - 0.005) return false;
  if (bill.originalAmount !== null && bill.originalAmount !== undefined) {
    const original = Number(bill.originalAmount);
    if (Number.isFinite(original) && original >= own - 0.005) return false;
  }
  return true;
}

// The broker's payments dated inside a bill's period (both days included): the
// money the period's own ledger balance saw, WHATEVER bill a payment is
// connected to. The carried balance is derived from these, because the broker's
// balance (the ledger) always moves with the payment's own day.
// `types` narrows the movement types (default: both payment types).
function billsDatePayments(payments, bill, types) {
  const rows = Array.isArray(payments) ? payments : [];
  if (!rows.length) return 0;
  const start = String((bill && bill.periodStart) || "").slice(0, 10);
  const end = String((bill && bill.periodEnd) || "").slice(0, 10);
  if (!start || !end) return 0;
  const allowed =
    Array.isArray(types) && types.length ? types : ["increase", "handover"];
  let total = 0;
  for (const m of rows) {
    if (!m) continue;
    const type = String(m.Type || "").trim();
    if (!allowed.includes(type)) continue;
    const day = String(m.CreatedAt || "").slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
    if (day >= start && day <= end) total += Number(m.Amount) || 0;
  }
  return billsRound(total);
}

// The payments that count for a bill: a branch top-up ("increase") or a
// hand-over ("handover") that belongs to it, and any leftover of the broker's
// other payments that spilled over onto it.
//
// Every payment belongs to ONE bill:
//   - the bill it is connected to (`BillId`), whatever its day - so a payment
//     outside the bill's period still pays the bill it was linked to
//     (PUT /brokers/:id/payments/:paymentId/bill);
//   - a payment with no bill belongs to the bill whose period contains its day.
// A bill struck for the period-end debt already has every payment made up to
// its last day inside its amount (that is the balance it was struck for), so a
// payment from those days - connected to it or not - is never new money for it:
// the bill's figures add its own period back instead, and it can never spill
// onto another bill. The server skips them the same way
// (InsuranceServer/db/brokerBills.js - reconcilePayments).
// A bill keeps what it still needs (its amount less the handover credit already
// applied to it); whatever is left over of a payment whose bill is covered is
// pooled. The pool covers the OLDEST bill still owing first, then the next one,
// and so on until the money is used up - it may spill backwards to an older
// bill or forwards to a newer one, as long as it is big enough (`bills` is the
// broker's bills; without it nothing spills).
//
// `types` narrows the movement types (default: both payment types).
function billsPeriodPayments(payments, bill, types, bills) {
  const rows = Array.isArray(payments) ? payments : [];
  const targetId = Number(bill && bill.id) || 0;
  if (!rows.length || !targetId) return 0;
  const allowed =
    Array.isArray(types) && types.length ? types : ["increase", "handover"];

  // Every bill the money can cover, oldest first. The bill asked about is
  // always one of them; the others are the broker's bills the tab lists.
  const order = [];
  const byId = new Map();
  const addBill = (b) => {
    const id = Number(b && b.id) || 0;
    if (!id || byId.has(id)) return;
    const need = Math.max(
      0,
      billsRound(billsRound(b.amount) - billCreditApplied(b))
    );
    const entry = {
      id,
      // A bill struck for the period-end debt already has every payment made up
      // to its last day inside its amount (it asks for the balance of that
      // day), so such a payment is never new money for it - the server skips it
      // the same way (InsuranceServer/db/brokerBills.js - reconcilePayments).
      nets: billNetsPeriodPayments(b),
      periodStart: String((b && b.periodStart) || "").slice(0, 10),
      periodEnd: String((b && b.periodEnd) || "").slice(0, 10),
      need,
      direct: 0,
      covered: 0,
    };
    byId.set(id, entry);
    order.push(entry);
  };
  addBill(bill);
  for (const b of Array.isArray(bills) ? bills : []) addBill(b);
  order.sort(
    (a, b) =>
      String(a.periodStart).localeCompare(String(b.periodStart)) || a.id - b.id
  );

  // 1) Every payment goes to its own bill.
  for (const m of rows) {
    if (!m) continue;
    const type = String(m.Type || "").trim();
    if (!allowed.includes(type)) continue;
    const amount = Number(m.Amount) || 0;
    if (amount <= 0) continue;
    const linked = Number(m.BillId) || 0;
    const day = String(m.CreatedAt || "").slice(0, 10);
    const dated = /^\d{4}-\d{2}-\d{2}$/.test(day);
    let target = linked ? byId.get(linked) || null : null;
    if (linked) {
      // Connected to a bill: it settles that bill whatever its day - unless
      // the bill already nets its period-end debt, where money paid on or
      // before the period's last day is already inside its amount.
      if (target && target.nets && dated && day <= target.periodEnd) continue;
    } else {
      if (!dated) continue;
      target =
        order.find(
          (b) =>
            b.periodStart &&
            b.periodEnd &&
            day >= b.periodStart &&
            day <= b.periodEnd
        ) || null;
      // An unconnected payment belongs to the bill of its own day; a bill that
      // already nets the period's payments does not take it a second time.
      if (target && target.nets) continue;
    }
    if (target) target.direct = billsRound(target.direct + amount);
  }

  // 2) Each bill keeps what it needs; the rest is leftover.
  let pool = 0;
  for (const b of order) {
    const keep = Math.min(b.direct, b.need);
    b.covered = billsRound(keep);
    pool = billsRound(pool + (b.direct - keep));
  }
  // 3) The leftover covers the oldest bill still owing, then the next one,
  // until the money is used up.
  for (const b of order) {
    if (pool <= 0.005) break;
    const still = billsRound(b.need - b.covered);
    if (still <= 0.005) continue;
    const take = Math.min(pool, still);
    b.covered = billsRound(b.covered + take);
    pool = billsRound(pool - take);
  }
  const target = byId.get(targetId);
  return target ? target.covered : 0;
}

// The hand-over part of the payments counting for a bill (the part that can
// also appear as the handover credit applied to it).
function billsPeriodHandoverPayments(payments, bill, bills) {
  return billsPeriodPayments(payments, bill, ["handover"], bills);
}

// What a bill adds up to, period by period:
//   paid     the payments counting for this bill (its own, plus what spilled
//            over from other payments - see billsPeriodPayments), PLUS the
//            handover credit applied to the bill; a hand-over already counted
//            is never counted twice;
//   carried  what of the previous period's balance this bill carries - owed
//            when positive (added to the bill), a credit when negative;
//   total    carried + the period's charges - the bill's total before what was
//            paid or covered by credit is taken off;
//   payable  what is still to pay on the bill;
//   covered  handover credit already spent on it (`creditApplied`);
//   excess   a bill asking more than its own charges plus the balance it
//            carried from before (an admin raised it: the office corrects it).
// `context.ledger` is the period's { opening, closing } balance (owed positive),
// `context.payments` the broker's payment movements and `context.bills` the
// broker's bills (the left-over of one payment spills onto the others: the
// oldest still owing first). Without a ledger (an employee account) the bill's
// own figures are all there is.
function billsFigures(bill, context) {
  const ctx = context || {};
  const amount = Number(bill && bill.amount) || 0;
  const charges = Number(bill && bill.charges);
  const hasCharges = Number.isFinite(charges);
  const refund = Number(bill && bill.refund) || 0;
  const applied = billCreditApplied(bill);
  const status = String((bill && bill.status) || "open");
  const open = status === "open";
  // Whether the bill's amount already nets the payments of its own period (the
  // server's period-end-debt bill: amount = the balance of the period's last
  // day, every payment made up to then included).
  const nets = billNetsPeriodPayments(bill);
  // Payments dated inside the period (whatever bill they belong to) are the
  // money the period's ledger balance saw: the carried balance is derived from
  // them.
  const walkPaid = billsDatePayments(ctx.payments, bill);
  const walkHandover = billsDatePayments(ctx.payments, bill, ["handover"]);
  // The money counting for THIS bill beyond what its own amount already nets:
  // the payments connected to it from outside the period's ledger, plus the
  // leftover of other payments that spilled over onto it (the oldest bill still
  // owing first, until the money is used up). A hand-over paid inside the
  // period and its credit applied to the bill are the same money.
  const coveredPaid = billsPeriodPayments(
    ctx.payments,
    bill,
    undefined,
    ctx.bills
  );
  const coveredHandover = billsPeriodHandoverPayments(
    ctx.payments,
    bill,
    ctx.bills
  );
  // A bill struck for the period-end debt already has the period's own payments
  // inside its amount, and the total shows them (grossed up): the allocator
  // leaves them out - so they can neither fill the bill's need a second time
  // nor spill onto the other bills - and they are added back here.
  const periodPaid = billsRound(coveredPaid + (nets ? walkPaid : 0));
  const handoverPaid = billsRound(
    coveredHandover + (nets ? walkHandover : 0)
  );
  const paid = billsRound(periodPaid + Math.max(0, applied - handoverPaid));
  const ledger = ctx.ledger || null;
  const adjusted =
    Boolean(bill) &&
    bill.originalAmount !== null &&
    bill.originalAmount !== undefined;

  let carried = 0;
  let total = amount;
  let payable = 0;
  if (ledger && hasCharges) {
    const closing = billsRound(Number(ledger.closing) || 0);
    const chargesNet = billsRound(charges - refund);
    // The period's charges and its payments explain all of the balance change
    // but the brought-forward balance, which is the remainder.
    carried = billsRound(closing + walkPaid - chargesNet);
    total = billsRound(carried + chargesNet);
    // A hand-adjusted bill keeps the office's figure; every other bill is what
    // its total still owes after the payments counting for it and the credit
    // applied to it. `paid` already takes the credit and the period's payments
    // off ONCE (a hand-over paid inside the period is both), so it is what is
    // taken off here - subtracting `applied` and `periodPaid` separately would
    // count that hand-over twice and show a bill that still owes money as
    // covered.
    payable = !open
      ? 0
      : adjusted
      ? Math.max(0, billsRound(amount - (nets ? applied : paid)))
      : Math.max(0, billsRound(total - paid));
  } else {
    // No ledger: a bill whose amount already nets everything carries its
    // balance inside `amount`; an older charges-based bill is raised by the
    // balance it stores as carried.
    carried = nets ? 0 : Number(bill && bill.carriedOver) || 0;
    total = billsRound(amount + carried);
    payable = !open
      ? 0
      : Math.max(
          0,
          billsRound(amount + carried - (nets ? applied : paid))
        );
  }

  const storedCarried = Number(bill && bill.carriedOver) || 0;
  const legit = hasCharges
    ? billsRound(Math.max(0, charges - refund + storedCarried))
    : amount;
  const excess = open ? Math.max(0, billsRound(amount - legit)) : 0;
  // An open bill with nothing left to pay is covered: by payments/handover
  // credit when `paid` is positive, or by credit carried in (a negative carried
  // balance, a credit total, or the bill's own credit) when no payment is shown
  // yet. Without the second case a bill the broker's credit covers would still
  // read "Open".
  const creditCarried =
    billsRound(carried) < -0.005 ||
    billsRound(total) < -0.005 ||
    Number(bill && bill.credit) > 0.005 ||
    applied > 0.005;
  const coveredByCredit = open && payable <= 0.005 && creditCarried;
  const state = !open
    ? "none"
    : coveredByCredit
    ? "full"
    : paid <= 0.005
    ? "none"
    : payable <= 0.005
    ? "full"
    : "partial";

  return {
    paid,
    covered: applied,
    carried: billsRound(carried),
    periodOwed: billsRound(total - carried),
    total,
    payable: billsRound(payable),
    excess,
    state,
    creditCovered: coveredByCredit,
    ledger: Boolean(ledger),
  };
}

// The status chip of a bill: the payment state, or how much of it the period's
// payments and handover credit already cover.
function billStatusChip(bill, coverage) {
  const status = String((bill && bill.status) || "open");
  if (status === "paid") return { key: "bills.statusPaid", cls: "is-paid" };
  if (status === "carried") {
    return { key: "bills.statusCarried", cls: "is-carried" };
  }
  if (status === "open") {
    if (coverage && coverage.excess > 0.005) {
      return { key: "bills.statusAnomaly", cls: "is-anomaly" };
    }
    if (coverage && coverage.state === "full") {
      return coverage.covered > 0.005 || coverage.creditCovered
        ? { key: "bills.statusCredit", cls: "is-credit" }
        : { key: "bills.statusPaidInPeriod", cls: "is-credit" };
    }
    if (coverage && coverage.state === "partial") {
      return { key: "bills.statusPartial", cls: "is-partial" };
    }
    const adjusted =
      bill &&
      bill.originalAmount !== null &&
      bill.originalAmount !== undefined;
    if (adjusted) return { key: "bills.statusAdjusted", cls: "is-open" };
  }
  return { key: "bills.statusOpen", cls: "is-open" };
}

// Rank of a bill's status chip for the Bills table's status sort: statuses are
// grouped in the chip order listed below while sorting (the arrow picks the
// direction).
function billStatusSortRank(bill, figs) {
  const key = billStatusChip(bill, figs).key;
  const order = [
    "bills.statusOpen",
    "bills.statusPaidInPeriod",
    "bills.statusCredit",
    "bills.statusPartial",
    "bills.statusAdjusted",
    "bills.statusAnomaly",
    "bills.statusCarried",
    "bills.statusPaid",
  ];
  const idx = order.indexOf(key);
  return idx === -1 ? order.length : idx;
}

// The balance brought over from the previous period, signed the way a balance
// is read: owed is a negative figure (warning colour), a credit on the account
// a positive one (green). "—" when nothing was carried.
function billsCarriedCell(figs) {
  const carried = billsRound(figs && figs.carried);
  if (carried > 0.005) {
    return {
      text: `-${money(carried)}`,
      cls: "bills-carried-owed",
      hintKey: "bills.carriedOwedHint",
    };
  }
  if (carried < -0.005) {
    return {
      text: `+${money(Math.abs(carried))}`,
      cls: "bills-carried-credit",
      hintKey: "bills.carriedCreditHint",
    };
  }
  return { text: "—", cls: "", hintKey: "" };
}

// The Total cell: the period's charges plus the balance brought over, shown
// credit-positive / debt-negative. A positive figure is credit overflowing
// into the next bill (very light green), a negative figure is still owed (red)
// and 0 is settled (very light green).
function billsTotalCell(figs) {
  const net = billsRound(figs && figs.total);
  if (net < -0.005) {
    return {
      text: `+${money(Math.abs(net))}`,
      cls: "bills-total-credit",
    };
  }
  if (net > 0.005) {
    return {
      text: `-${money(net)}`,
      cls: "bills-total-debt",
    };
  }
  return { text: money(0), cls: "bills-total-zero" };
}

// The quick breakdown an admin sees, as plain lines ("10 × 90 days",
// "Annulled policies: 9", credit from previous period, ...). Never called for
// an employee: their payload has no breakdownInfo at all.
function billsBreakdownLines(breakdown) {
  const b = breakdown || {};
  const lines = [];
  for (const d of b.byDuration || []) {
    if (!d || !Number(d.count)) continue;
    const annulled = Number(d.annulled)
      ? fmt(t("bills.breakdownDurationAnnulled"), { n: Number(d.annulled) })
      : "";
    lines.push(
      fmt(t("bills.breakdownDuration"), {
        count: Number(d.count),
        duration: Number(d.duration) || 0,
        annulled,
      })
    );
  }
  if (Number(b.annulled)) {
    lines.push(fmt(t("bills.breakdownAnnulled"), { count: Number(b.annulled) }));
  }
  if (Number(b.carriedOver)) {
    lines.push(
      fmt(t("bills.breakdownCarriedOver"), { amount: money(b.carriedOver) })
    );
  }
  if (Number(b.refund)) {
    lines.push(fmt(t("bills.breakdownCreditPrev"), { amount: money(b.refund) }));
  }
  for (const r of b.revivals || []) {
    lines.push(
      fmt(t("bills.breakdownRevival"), {
        policy: r.policyNumber || "",
        amount: money(r.amount),
      })
    );
  }
  if (Number(b.credit)) {
    lines.push(fmt(t("bills.breakdownCreditNext"), { amount: money(b.credit) }));
  }
  if (Number(b.creditApplied)) {
    lines.push(
      fmt(t("bills.breakdownCreditApplied"), { amount: money(b.creditApplied) })
    );
  }
  if (b.adjustment) {
    lines.push(
      fmt(t("bills.breakdownAdjusted"), {
        was: money(b.adjustment.originalAmount),
        now: money(b.adjustment.amount),
        reason: b.adjustment.reason || "",
      })
    );
  }
  if (b.sub) {
    lines.push(
      fmt(t("bills.breakdownSub"), {
        charged: money(b.sub.charged),
        cost: money(b.costToUs),
        profit: money(b.profit),
      })
    );
  }
  return lines;
}

function billsBreakdownText(breakdown) {
  return billsBreakdownLines(breakdown).join(" · ");
}

// The JSON body of a bill payment. Cash needs the branch; a handover needs the
// recipient and never carries a branch; credit carries neither (the money was
// recorded when the handover was taken). Only an admin's picked day/time is
// sent (the server refuses it for a worker). `amount` is the money received:
// at least the bill's outstanding, anything above it stays as broker credit
// (never sent for a credit payment, which moves no new money).
function billsPayPayload(options) {
  const o = options || {};
  const method =
    o.method === "handover"
      ? "handover"
      : o.method === "credit"
      ? "credit"
      : "increase";
  const payload = {
    paymentType: method,
    CreatedAt: o.createdAt || "",
    TzOffset: Number.isFinite(Number(o.tzOffset))
      ? Number(o.tzOffset)
      : -new Date().getTimezoneOffset(),
  };
  if (method === "increase") payload.branch = String(o.branch || "");
  if (method === "handover") payload.Recipient = String(o.recipient || "").trim();
  if (method !== "credit" && o.amount !== undefined && o.amount !== null) {
    const amount = Number(o.amount);
    if (Number.isFinite(amount) && amount > 0) payload.amount = amount;
  }
  if (method !== "credit" && o.date) {
    payload.date = o.date;
    if (o.time) payload.time = o.time;
  }
  return payload;
}

// The broker's payment movements (all pages of GET /brokers/:id/history, kept
// to "increase" / "handover") and the opening/closing balance of one bill's
// period, read the way the website's bills page reads them. Cached per view;
// a failure is not fatal - the figures fall back to the bill's own amounts.
const BILLS_PAYMENT_PAGE_SIZE = 100;
const BILLS_HISTORY_CONCURRENCY = 4;
let billsHistoryActive = 0;
const billsHistoryQueue = [];

function drainBillsHistoryQueue() {
  while (
    billsHistoryActive < BILLS_HISTORY_CONCURRENCY &&
    billsHistoryQueue.length
  ) {
    const item = billsHistoryQueue.shift();
    billsHistoryActive += 1;
    Promise.resolve()
      .then(item.task)
      .then(
        (value) => {
          billsHistoryActive -= 1;
          item.resolve(value);
          drainBillsHistoryQueue();
        },
        (err) => {
          billsHistoryActive -= 1;
          item.reject(err);
          drainBillsHistoryQueue();
        }
      );
  }
}

function billsHistoryRequest(url) {
  return new Promise((resolve, reject) => {
    billsHistoryQueue.push({ task: () => api(url), resolve, reject });
    drainBillsHistoryQueue();
  });
}

function billsPaymentsFor(cache, brokerId) {
  const id = Number(brokerId);
  if (cache.has(id)) return cache.get(id);
  const pending = (async () => {
    const collected = [];
    const seen = new Set();
    let page = 1;
    let totalPages = 1;
    do {
      const data = await billsHistoryRequest(
        `/brokers/${id}/history?page=${page}&pageSize=${BILLS_PAYMENT_PAGE_SIZE}&tzOffset=${-new Date().getTimezoneOffset()}`
      );
      for (const m of (data && data.movements) || []) {
        if (!m) continue;
        const type = String(m.Type || "").trim();
        if (type !== "increase" && type !== "handover") continue;
        const key = m.id === undefined || m.id === null ? null : String(m.id);
        if (key !== null) {
          if (seen.has(key)) continue;
          seen.add(key);
        }
        collected.push(m);
      }
      totalPages = Number(data && data.totalPages) || 1;
      page += 1;
    } while (page <= totalPages);
    return collected;
  })().catch(() => null);
  cache.set(id, pending);
  return pending;
}

function billsLedgerFor(cache, brokerId, bill) {
  const id = Number(brokerId);
  const billId = Number(bill && bill.id);
  const key = `${id}:${billId}`;
  if (cache.has(key)) return cache.get(key);
  const pending = (async () => {
    const start = String((bill && bill.periodStart) || "").slice(0, 10);
    const end = String((bill && bill.periodEnd) || "").slice(0, 10);
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(start) ||
      !/^\d{4}-\d{2}-\d{2}$/.test(end)
    ) {
      return null;
    }
    const qs =
      `since=${encodeURIComponent(start)}` +
      `&until=${encodeURIComponent(nextLocalDate(end))}` +
      `&page=1&pageSize=1&tzOffset=${-new Date().getTimezoneOffset()}`;
    const data = await billsHistoryRequest(`/brokers/${id}/history?${qs}`);
    const raw = (v) =>
      v === null || v === undefined || String(v).trim() === ""
        ? NaN
        : Number(v);
    const opening = raw(data && data.balanceAtStart);
    const closing = raw(data && data.balanceAtEnd);
    if (!Number.isFinite(opening) || !Number.isFinite(closing)) return null;
    return { opening: billsRound(-opening), closing: billsRound(-closing) };
  })().catch(() => null);
  cache.set(key, pending);
  return pending;
}

// Bumped on every render of the Bills tab so a slow history read from an older
// render can never paint into the table that replaced it.
let billsViewToken = 0;

// The Unpaid / Paid switch of the Bills tab. The unpaid list
// (GET /brokers/bills/unpaid) holds only brokers with an open bill, so a
// broker leaves the tab the moment its last bill is settled. The settled bills
// stay reachable through the admin bill list (GET /brokers/bills?status=paid)
// in their own view; only an admin sees the switch because that list is an
// admin endpoint (an employee keeps the unpaid table only).
function billsModeSwitch(activeMode) {
  if (userRole !== "1") return null;
  const row = el("div", null, { class: "profit-period-modes bills-mode-switch" });
  const modes = [
    { mode: "open", label: t("bills.modeOpen"), open: () => billsView() },
    { mode: "paid", label: t("bills.modePaid"), open: () => paidBillsView() },
  ];
  for (const def of modes) {
    const active = def.mode === activeMode;
    const btn = el("button", def.label, {
      type: "button",
      class: active ? "branch-btn active" : "branch-btn",
      "aria-pressed": active ? "true" : "false",
    });
    btn.addEventListener("click", () => {
      if (!active) def.open();
    });
    row.appendChild(btn);
  }
  return row;
}

// How a settled bill was paid, in the pay dialog's own wording.
function billsPaymentMethodLabel(paymentType) {
  const type = String(paymentType || "").trim().toLowerCase();
  if (type === "handover") return t("bills.methodHandover");
  if (type === "credit") return t("bills.methodCredit");
  return t("bills.methodCash");
}

// The Bills tab's Paid mode: the bills that are already settled, newest period
// first (GET /brokers/bills?status=paid, admin only). The unpaid view drops a
// broker as soon as nothing is owed, so this is where an older, paid bill is
// found again; a broker's name opens its balance history, where the payment
// itself is listed with its bill too.
async function paidBillsView() {
  if (userRole !== "1") return billsView();
  const viewToken = ++billsViewToken;
  let data = null;
  try {
    data = await api("/brokers/bills?status=paid");
  } catch (err) {
    toast(err.message, "error");
    return billsView();
  }
  if (viewToken !== billsViewToken) return;
  refreshActiveBrokersView = () => paidBillsView();
  const canOpenHistory = canSeeBrokerBalance();
  const rows = (data && data.bills) || [];

  const view = el("section", null, { class: "bills-view" });
  // Marks this view for the live-refresh handler (broker_balance_changed).
  view.dataset.brokersView = "paid";

  const hero = el("header", null, { class: "brokers-hero" });
  const heroText = el("div", null, { class: "brokers-hero-text" });
  heroText.appendChild(el("h2", t("nav.bills"), { class: "brokers-title" }));
  heroText.appendChild(
    el("p", t("bills.paidSubtitle"), { class: "brokers-subtitle" })
  );
  hero.appendChild(heroText);
  const heroActions = el("div", null, { class: "brokers-hero-actions" });
  heroActions.appendChild(billsModeSwitch("paid"));
  hero.appendChild(heroActions);
  view.appendChild(hero);

  if (!rows.length) {
    view.appendChild(el("p", t("bills.paidEmpty"), { class: "muted bills-empty" }));
    Content.replaceChildren(view);
    return;
  }

  const columns = [
    {
      key: "brokerName",
      label: t("name"),
      sortType: "text",
      render: (_v, bill) => {
        const name = String(bill.brokerName || "—");
        const brokerId = Number(bill.brokerId);
        if (!canOpenHistory || !Number.isInteger(brokerId) || brokerId <= 0) {
          return el("span", name, { class: "broker-name-text" });
        }
        const btn = el("button", name, {
          class: "broker-name-link",
          type: "button",
        });
        btn.addEventListener("click", () =>
          brokerHistoryView({ id: brokerId, Name: String(bill.brokerName || "") })
        );
        return btn;
      },
    },
    {
      key: "brokerCode",
      label: t("brokerId"),
      sortType: "text",
      render: (_v, bill) =>
        el("span", bill.brokerCode || "—", {
          class: bill.brokerCode ? "broker-code" : "broker-code is-empty",
        }),
    },
    {
      key: "period",
      label: t("bills.colPeriod"),
      sortValue: (bill) => String(bill.periodStart || "") || null,
      render: (_v, bill) => el("span", billPeriodLabel(bill)),
    },
    {
      key: "amount",
      label: t("bills.colTotal"),
      sortType: "number",
      format: (v) => money(v),
      cellClass: () => "broker-balance",
    },
    {
      key: "status",
      label: t("bills.colStatus"),
      sortable: false,
      render: () => {
        const wrap = el("span", null, { class: "bills-status-cell" });
        wrap.appendChild(
          el("span", t("bills.statusPaid"), { class: "bills-status is-paid" })
        );
        return wrap;
      },
    },
    {
      key: "paidAt",
      label: t("bills.paidAt"),
      sortType: "date",
      format: (v) => (v ? formatDateTime(v) : "—"),
    },
    {
      key: "paidBy",
      label: t("bills.paidBy"),
      sortType: "text",
      format: (v) => v || "—",
    },
    {
      key: "paymentType",
      label: t("bills.method"),
      sortType: "text",
      render: (_v, bill) =>
        el("span", billsPaymentMethodLabel(bill.paymentType)),
    },
  ];

  const tableCard = el("div", null, { class: "brokers-table-card" });
  tableCard.appendChild(
    sortableTable(rows, columns, null, null, null, { tableId: "paid-bills" })
  );
  view.appendChild(tableCard);
  Content.replaceChildren(view);
}

async function billsView() {
  const data = await api("/brokers/bills/unpaid");
  const isAdmin = userRole === "1";
  // The broker name opens its balance history (the same page the Brokers tab
  // opens). An employee may not see a broker's money, so their name stays inert.
  const canOpenHistory = canSeeBrokerBalance();
  refreshActiveBrokersView = () => refreshBillsRows();
  const viewToken = ++billsViewToken;
  const rows = (data && data.brokers) || [];
  const billingEnabled = data && data.billingEnabled !== false;
  const selectedBill = new Map();
  const figureNodes = new Map();
  const figureState = new Map();
  const rowRefs = new Map();
  let filterRows = [];
  let resortTimer = null;
  const paymentCache = new Map();
  const ledgerCache = new Map();

  const view = el("section", null, { class: "bills-view" });
  // Marks this view for the live-refresh handler (broker_balance_changed).
  view.dataset.brokersView = "bills";

  const hero = el("header", null, { class: "brokers-hero" });
  const heroText = el("div", null, { class: "brokers-hero-text" });
  heroText.appendChild(
    el("h2", t("nav.bills"), { class: "brokers-title", title: t("bills.hint") })
  );
  heroText.appendChild(
    el("p", isAdmin ? t("bills.subtitleAdmin") : t("bills.subtitleEmployee"), {
      class: "brokers-subtitle",
    })
  );
  hero.appendChild(heroText);
  // Unpaid / Paid switch (admins only - the paid list is an admin endpoint).
  const billsSwitch = billsModeSwitch("open");
  if (billsSwitch) {
    const heroActions = el("div", null, { class: "brokers-hero-actions" });
    heroActions.appendChild(billsSwitch);
    hero.appendChild(heroActions);
  }
  view.appendChild(hero);

  if (!billingEnabled) {
    view.appendChild(el("p", t("bills.billingOff"), { class: "muted bills-note" }));
  }

  // The KPI strip (brokers with unpaid bills / total outstanding) is the
  // admin's overview: an employee opens the tab to find one broker's bill and
  // pay it, so the strip is not shown to them. The list holds every live
  // broker, so the count is the ones that actually have an open bill.
  if (isAdmin) {
    const total = Number(data && data.outstanding && data.outstanding.total) || 0;
    const owedBrokers = rows.filter((r) => Number(r.billCount) > 0).length;
    const strip = el("div", null, { class: "brokers-kpis" });
    const kpi = (label, value) => {
      const card = el("div", null, { class: "brokers-kpi" });
      card.appendChild(el("span", label, { class: "brokers-kpi-label" }));
      card.appendChild(el("span", value, { class: "brokers-kpi-value" }));
      return card;
    };
    strip.appendChild(kpi(t("bills.statBrokers"), String(owedBrokers)));
    strip.appendChild(kpi(t("bills.statTotal"), money(total)));
    view.appendChild(strip);
  }

  if (!rows.length) {
    view.appendChild(el("p", t("bills.empty"), { class: "muted bills-empty" }));
    Content.replaceChildren(view);
    return;
  }

  const rowRefsOf = (row) => {
    const id = Number(row.brokerId);
    let refs = rowRefs.get(id);
    if (!refs) {
      refs = {};
      rowRefs.set(id, refs);
    }
    return refs;
  };

  // Whether a bill has nothing left to pay, from the figures the row already
  // shows: the selected bill's period history answers first (its payable is
  // what "Left to pay" prints), before that - and for an employee, whose
  // figures are the server's outstanding amount - the bill's own outstanding.
  // A bill with 0 left to pay does not threaten the cut-off, so the name stays
  // green when its grace runs out (an actually latched cut-off, `row.cutOff`,
  // still shows pink).
  const billSettled = (row, bill) => {
    const billId = Number(bill && bill.id);
    if (!billId) return false;
    const state = figureState.get(Number(row.brokerId));
    if (state && Number(state.billId) === billId) {
      return Boolean(state.figs) && state.figs.payable <= 0.005;
    }
    const outstanding = Number(
      bill.outstanding !== undefined && bill.outstanding !== null
        ? bill.outstanding
        : bill.amount
    );
    return Number.isFinite(outstanding) && outstanding <= 0.005;
  };

  // The broker's name colour (light blue: cut-off skipped, light green: grace
  // still running or nothing left to pay, reddish pink: will be / already is
  // cut off). Painted on the name cell itself, so toggling a skip (or a bill's
  // figures arriving) patches the one name without rebuilding.
  const paintNameColour = (row) => {
    const refs = rowRefs.get(Number(row.brokerId));
    if (!refs || !refs.nameCell) return;
    const cell = refs.nameCell;
    cell.classList.remove(
      "bills-name-safe",
      "bills-name-skipped",
      "bills-name-cutoff"
    );
    cell.classList.add(
      billsNameClass(row, localDateString(), (bill) => billSettled(row, bill))
    );
  };

  // Update the bill dropdown labels in place (the "· cut-off skipped" marker).
  const paintBillSelect = (row) => {
    const refs = rowRefs.get(Number(row.brokerId));
    if (!refs || !refs.select) return;
    const byId = new Map((row.bills || []).map((b) => [Number(b.id), b]));
    for (const opt of Array.from(refs.select.options)) {
      const bill = byId.get(Number(opt.value));
      if (bill) opt.textContent = billsBillOptionLabel(bill);
    }
  };

  // The action button flips between "Skip cutoff" and "Turn on cutoff" with
  // the selected bill.
  const paintSkipAction = (row) => {
    const refs = rowRefs.get(Number(row.brokerId));
    const btn = refs && refs.skipButton;
    if (!btn) return;
    const bill = selectedFigureBill(row);
    const skipped = Boolean(bill && bill.cutOffSkipped);
    const label = t(skipped ? "bills.turnOnCutoff" : "bills.skipCutoff");
    btn.textContent = label;
    btn.title = t(skipped ? "bills.turnOnCutoffHint" : "bills.skipCutoffHint");
    btn.setAttribute("aria-label", label);
  };

  const figureNodeOf = (row) => {
    const id = Number(row.brokerId);
    let nodes = figureNodes.get(id);
    if (!nodes) {
      nodes = {};
      figureNodes.set(id, nodes);
    }
    return nodes;
  };

  const selectedFigureBill = (broker) =>
    billByIdOf(broker, selectedBill.get(Number(broker.brokerId)));

  // The figures of the selected bill (see billsFigures). An employee gets the
  // final sum only: the server sends no charges, no credit and no period
  // history, so the figures fall back to the bill's own amount - left to pay.
  // An admin's row stays empty ("…") until the period history read answers.
  const figuresOf = (broker) => {
    const bill = selectedFigureBill(broker);
    if (!bill) return null;
    const state = figureState.get(Number(broker.brokerId));
    if (state && Number(state.billId) === Number(bill.id)) return state.figs;
    if (isAdmin) return null;
    return billsFigures(bill, {});
  };

  // The figures a sort compares. While an admin's period history is still
  // loading the bill's own fallback figures are used; once the read answers the
  // table re-sorts with the real ones (see scheduleBillsResort).
  const sortFiguresOf = (broker) => {
    const figs = figuresOf(broker);
    if (figs) return figs;
    const bill = selectedFigureBill(broker);
    return bill ? billsFigures(bill, {}) : null;
  };

  const paintFigures = (broker) => {
    const brokerId = Number(broker.brokerId);
    // The name colour follows the bill's left to pay: a bill the figures show
    // with nothing left to pay no longer threatens the cut-off.
    paintNameColour(broker);
    const nodes = figureNodes.get(brokerId);
    if (!nodes) return;
    const bill = selectedFigureBill(broker);
    // A broker with no open bill has nothing to calculate: every figure stays
    // a quiet dash instead of "…" (there is no read coming).
    if (nodes.period) {
      nodes.period.textContent = bill ? billPeriodLabel(bill) : "—";
    }
    const figs = figuresOf(broker);
    if (nodes.status) {
      if (!bill) {
        nodes.status.textContent = "—";
        nodes.status.className = "bills-status";
        nodes.status.title = "";
      } else if (!figs) {
        nodes.status.textContent = "…";
        nodes.status.className = "bills-status";
        nodes.status.title = "";
      } else {
        const chip = billStatusChip(bill, figs);
        nodes.status.textContent = t(chip.key);
        nodes.status.className = `bills-status ${chip.cls}`;
        nodes.status.title =
          figs.excess > 0.005
            ? fmt(t("bills.exceedsPolicies"), { amount: money(figs.excess) })
            : "";
      }
    }
    if (nodes.left) {
      nodes.left.textContent = !bill ? "—" : figs ? money(figs.payable) : "…";
      nodes.left.className =
        "bills-payable" +
        (!bill || !figs ? "" : figs.payable > 0.005 ? " neg" : " pos");
      nodes.left.title = bill ? t("bills.payableHint") : "";
    }
    if (!nodes.carried) return; // an employee has no detail columns
    if (!bill || !figs) {
      for (const key of ["carried", "owed", "total", "paid"]) {
        if (!nodes[key]) continue;
        nodes[key].textContent = bill ? "…" : "—";
        nodes[key].title = "";
      }
      nodes.carried.className = "bills-carried-col";
      return;
    }
    const carried = billsCarriedCell(figs);
    nodes.carried.textContent = carried.text;
    nodes.carried.className =
      "bills-carried-col" + (carried.cls ? ` ${carried.cls}` : "");
    nodes.carried.title = carried.hintKey ? t(carried.hintKey) : "";
    nodes.owed.textContent = money(figs.periodOwed);
    nodes.owed.title = t("bills.periodOwedHint");
    const totalCell = billsTotalCell(figs);
    nodes.total.textContent = totalCell.text;
    nodes.total.className = `bill-total ${totalCell.cls}`;
    nodes.total.title = t("bills.periodTotalHint");
    nodes.paid.textContent = figs.paid > 0.005 ? money(figs.paid) : "—";
    nodes.paid.title = t("bills.paidInPeriodHint");
  };

  // A sort by a figure column may have run before the admin's period history
  // answered. Once a row gets its real figures the table re-sorts once (a short
  // debounce batches the rows that answer together).
  const scheduleBillsResort = () => {
    if (!billsSort.key || resortTimer) return;
    resortTimer = setTimeout(() => {
      resortTimer = null;
      if (viewToken !== billsViewToken) return;
      renderTableArea();
    }, 30);
  };

  // Load the period history of the selected bill (payments made inside the
  // period + the period's closing balance), then paint the website's figures.
  const loadFigures = async (broker) => {
    if (!isAdmin) return;
    const brokerId = Number(broker.brokerId);
    const bill = selectedFigureBill(broker);
    if (!bill) return;
    const billId = Number(bill.id);
    const known = figureState.get(brokerId);
    if (known && Number(known.billId) === billId) {
      paintFigures(broker);
      return;
    }
    const [payments, ledger] = await Promise.all([
      billsPaymentsFor(paymentCache, brokerId),
      billsLedgerFor(ledgerCache, brokerId, bill),
    ]);
    if (viewToken !== billsViewToken) return;
    const current = selectedFigureBill(broker);
    if (!current || Number(current.id) !== billId) return;
    figureState.set(brokerId, {
      billId,
      figs: billsFigures(bill, {
        payments: payments || [],
        ledger,
        bills: broker.bills || [],
      }),
    });
    paintFigures(broker);
    scheduleBillsResort();
  };

  // Apply the answer of a Skip cutoff / Turn on cutoff click to the one row
  // that changed. Nothing else is rebuilt: the dropdown option text, the row
  // colour and the action button are patched in place.
  const applyCutOffChange = (row, bill, data, skipped) => {
    if (data && data.bill) Object.assign(bill, data.bill);
    bill.cutOffSkipped =
      data && data.bill && data.bill.cutOffSkipped !== undefined
        ? Boolean(data.bill.cutOffSkipped)
        : Boolean(skipped);
    const cut = data && data.cutOff;
    if (cut) {
      row.cutOff = Boolean(cut.cutOff);
      row.billCutOff = Boolean(cut.cutOff) && !cut.manual;
    }
    paintBillSelect(row);
    paintNameColour(row);
    paintSkipAction(row);
  };

  // The live push (broker_balance_changed) asks the Bills tab to re-read the
  // server. When the only thing that moved is the cut-off state (a Skip cutoff
  // click from this or another client) the rows are patched in place instead of
  // replacing the whole table. A real change (a paid bill, a new bill) still
  // rebuilds the view so every figure is recalculated.
  async function refreshBillsRows() {
    let fresh = null;
    try {
      fresh = await api("/brokers/bills/unpaid");
    } catch (err) {
      return;
    }
    if (viewToken !== billsViewToken) return;
    const nextRows = (fresh && fresh.brokers) || [];
    const sameShape =
      nextRows.length === rows.length &&
      nextRows.every(
        (row, idx) => Number(row.brokerId) === Number(rows[idx].brokerId)
      );
    if (!sameShape) return billsView();
    if (
      rows.some(
        (row, idx) => billsRowSignature(row) !== billsRowSignature(nextRows[idx])
      )
    ) {
      return billsView();
    }
    nextRows.forEach((freshRow, idx) => {
      const row = rows[idx];
      row.cutOff = Boolean(freshRow.cutOff);
      row.billCutOff = Boolean(freshRow.billCutOff);
      const freshBills = new Map(
        (freshRow.bills || []).map((b) => [Number(b.id), b])
      );
      for (const bill of row.bills || []) {
        const match = freshBills.get(Number(bill.id));
        if (match) bill.cutOffSkipped = Boolean(match.cutOffSkipped);
      }
      paintBillSelect(row);
      paintNameColour(row);
      paintSkipAction(row);
    });
  }

  const selectBill = (broker, billId) => {
    const brokerId = Number(broker.brokerId);
    const next = Number(billId);
    const before = selectedBill.get(brokerId);
    selectedBill.set(brokerId, next);
    if (Number(before) !== next) {
      const state = figureState.get(brokerId);
      if (state && Number(state.billId) !== next) figureState.delete(brokerId);
    }
    paintFigures(broker);
    paintSkipAction(broker);
    loadFigures(broker);
  };

  // "Name" header filter: typing narrows the rows in place (they are hidden,
  // never rebuilt, so the caret never jumps). Sorting rebuilds the table, so
  // onRender remaps the rows and re-applies the filter afterwards.
  const filterStatus = el("p", null, { class: "muted table-filter-status" });
  filterStatus.style.display = "none";
  const applyBillsNameFilter = () => {
    const query = billsNameFilter.trim();
    const shown = applyHeaderFilterToRows(filterRows, query);
    const noMatches = Boolean(query) && filterRows.length > 0 && shown === 0;
    filterStatus.textContent = noMatches
      ? t("brokerNameNoMatches").replace("{q}", query)
      : "";
    filterStatus.style.display = noMatches ? "" : "none";
  };

  const columns = [
    {
      key: "name",
      label: t("name"),
      sortable: false,
      // The header itself is the name filter: an input with "Name" as its
      // placeholder, narrowing the table as it is typed.
      headerRender: () => billsNameFilterHeader(applyBillsNameFilter),
      render: (_v, row) => {
        const wrap = el("span", null, {
          class: "broker-name-cell bills-name-cell",
        });
        const name = canOpenHistory
          ? el("button", String(row.name || ""), {
              class: "broker-name-link",
              type: "button",
            })
          : el("span", String(row.name || ""), { class: "broker-name-text" });
        if (canOpenHistory) {
          name.addEventListener("click", () => {
            brokerHistoryView({ id: row.brokerId, Name: row.name || "" });
          });
        }
        wrap.appendChild(name);
        rowRefsOf(row).nameCell = wrap;
        paintNameColour(row);
        return wrap;
      },
    },
    {
      key: "code",
      label: t("brokerId"),
      sortValue: (row) => brokerSortValue(row.code, "Code"),
      render: (_v, row) =>
        el("span", row.code || "—", {
          class: row.code ? "broker-code" : "broker-code is-empty",
        }),
    },
    {
      key: "outstanding",
      label: t("bills.colTotal"),
      sortable: false,
      format: (v) => money(v),
      cellClass: () => "broker-balance",
    },
    {
      key: "bills",
      label: t("bills.billSelect"),
      sortable: false,
      render: (_v, row) => {
        // A broker with no open bill has nothing to pick: the row is still
        // listed (money may be left upfront for it - see Add balance).
        if (!(row.bills || []).length) {
          return el("span", "—", { class: "muted bills-no-bill" });
        }
        const sel = el("select", null, {
          class: "bills-bill-select",
          "aria-label": t("bills.billSelect"),
        });
        const chosen = billByIdOf(
          row,
          selectedBill.get(Number(row.brokerId))
        );
        for (const bill of row.bills || []) {
          const opt = el("option", billsBillOptionLabel(bill), {
            value: String(bill.id),
          });
          if (chosen && Number(bill.id) === Number(chosen.id)) opt.selected = true;
          sel.appendChild(opt);
        }
        sel.value = String(chosen ? chosen.id : "");
        selectedBill.set(Number(row.brokerId), Number(sel.value));
        rowRefsOf(row).select = sel;
        sel.addEventListener("change", () => {
          selectBill(row, sel.value);
        });
        return sel;
      },
    },
  ];

  // The selected bill's running account, calculated like the website's bills
  // page: the period, what it carries over from the previous period, the
  // period's own charges, the two summed, what was paid during the period,
  // what is left to pay and the status at the end. The detail columns (prev.
  // period, owed for period, total, payments during the period) are ADMIN ONLY:
  // the server sends an employee the final sum only (no charges, no history),
  // so they see the period, left to pay and the status.
  columns.push({
    key: "billPeriod",
    label: t("bills.colPeriod"),
    sortable: false,
    render: (_v, row) => {
      const span = el("span", "—");
      figureNodeOf(row).period = span;
      return span;
    },
  });
  if (isAdmin) {
    columns.push(
      {
        key: "billCarried",
        label: t("bills.colCarried"),
        sortValue: (row) => {
          const figs = sortFiguresOf(row);
          return figs ? figs.carried : null;
        },
        render: (_v, row) => {
          const span = el("span", "…", { class: "bills-carried-col" });
          figureNodeOf(row).carried = span;
          return span;
        },
      },
      {
        key: "billPeriodOwed",
        label: t("bills.colPeriodOwed"),
        sortValue: (row) => {
          const figs = sortFiguresOf(row);
          return figs ? figs.periodOwed : null;
        },
        render: (_v, row) => {
          const span = el("span", "…");
          figureNodeOf(row).owed = span;
          return span;
        },
      },
      {
        key: "billTotal",
        label: t("bills.colPeriodTotal"),
        sortValue: (row) => {
          const figs = sortFiguresOf(row);
          return figs ? -figs.total : null;
        },
        render: (_v, row) => {
          const span = el("span", "…", { class: "bill-total" });
          figureNodeOf(row).total = span;
          return span;
        },
      },
      {
        key: "billPaidInPeriod",
        label: t("bills.colPaidInPeriod"),
        sortValue: (row) => {
          const figs = sortFiguresOf(row);
          return figs ? figs.paid : null;
        },
        render: (_v, row) => {
          const span = el("span", "…");
          figureNodeOf(row).paid = span;
          return span;
        },
      }
    );
  }
  columns.push(
    {
      key: "billPayable",
      label: t("bills.colPayable"),
      sortValue: (row) => {
        const figs = sortFiguresOf(row);
        return figs ? figs.payable : null;
      },
      render: (_v, row) => {
        const span = el("span", "…", { class: "bills-payable" });
        figureNodeOf(row).left = span;
        return span;
      },
    },
    {
      key: "billStatus",
      label: t("bills.colStatus"),
      sortValue: (row) => {
        const bill = selectedFigureBill(row);
        if (!bill) return null;
        return billStatusSortRank(bill, sortFiguresOf(row));
      },
      render: (_v, row) => {
        // The pill itself is centred in the cell (see .bills-status-cell): the
        // chip text was centred, but a short pill still sat at the left edge.
        const wrap = el("span", null, { class: "bills-status-cell" });
        const span = el("span", "…", { class: "bills-status" });
        wrap.appendChild(span);
        figureNodeOf(row).status = span;
        return wrap;
      },
    }
  );

  // Pay (when billing is on) for a broker with an open bill, Add balance for a
  // broker with NO open bill (money left upfront, as credit), and - for an
  // ADMIN - the one-time Skip cutoff for the selected bill. Skipping applies to
  // that bill only; the next bill blocks normally. When that bill's cut-off is
  // already skipped the button turns it back on. An employee pays the bill but
  // does not waive its automatic cut-off, so the button is not offered to them.
  const rowActions = (row) => {
    const actions = [];
    const hasBill = (row.bills || []).length > 0;
    if (!hasBill) {
      // Nothing to pay yet: the money the broker leaves upfront is recorded
      // straight on its balance (Increase / Hand over) and stays as credit.
      actions.push({
        label: t("bills.addBalance"),
        class: "",
        title: t("bills.addBalanceHint"),
        onClick: (broker) => billsAddBalanceForm(broker),
      });
    } else if (billingEnabled) {
      actions.push({
        label: t("bills.pay"),
        class: "",
        onClick: (broker) => {
          const bill = billByIdOf(
            broker,
            selectedBill.get(Number(broker.brokerId))
          );
          if (bill) billsPayForm(broker, bill);
        },
      });
    }
    if (isAdmin && hasBill) {
      const selected = billByIdOf(row, selectedBill.get(Number(row.brokerId)));
      const skipped = Boolean(selected && selected.cutOffSkipped);
      actions.push({
        label: t(skipped ? "bills.turnOnCutoff" : "bills.skipCutoff"),
        class: "secondary",
        title: t(skipped ? "bills.turnOnCutoffHint" : "bills.skipCutoffHint"),
        register: (btn) => {
          rowRefsOf(row).skipButton = btn;
        },
        onClick: (broker) => {
          const bill = billByIdOf(
            broker,
            selectedBill.get(Number(broker.brokerId))
          );
          if (!bill) return;
          skipBillCutOff(broker, bill, (data, nextSkipped) =>
            applyCutOffChange(broker, bill, data, nextSkipped)
          );
        },
      });
    }
    return actions;
  };

  const tableHolder = el("div");
  const tableCard = el("div", null, { class: "brokers-table-card" });
  tableCard.appendChild(tableHolder);
  view.appendChild(tableCard);

  // The table is rebuilt by sortableTable on a header click. onRender remaps
  // the row elements (for the in-place row colour / filter), repaints the
  // figures and reads the selected bills' period history again (cached).
  const renderTableArea = () => {
    const table = sortableTable(rows, columns, rowActions, null, null, {
      revealActions: true,
      sort: billsSort,
      onRender: (sorted, holder) => {
        filterRows = [];
        const tbody =
          holder && holder.querySelector
            ? holder.querySelector("tbody")
            : null;
        const rowNodes = tbody ? Array.from(tbody.rows) : [];
        sorted.forEach((row, index) => {
          const tr = rowNodes[index];
          if (!tr) return;
          filterRows.push({ name: String(row.name || ""), row: tr });
        });
        applyBillsNameFilter();
        sorted.forEach((row) => paintFigures(row));
        sorted.forEach((row) => loadFigures(row));
      },
    });
    tableHolder.replaceChildren(table, filterStatus);
    applyBillsNameFilter();
  };

  renderTableArea();
  Content.replaceChildren(view);
}

// One-time per-bill waiver of the automatic cut-off ("Skip cutoff"). It only
// covers the selected bill: the bill stays open and can be paid later, and the
// next bill has its own flag and blocks normally. On a bill whose cut-off is
// already skipped the same button turns the automatic cut-off back on
// ({ skip: false }). The caller patches its own row from the answer (onSaved),
// so clicking it does not re-render the whole tab. No confirmation dialog: the
// click applies right away.
async function skipBillCutOff(row, bill, onSaved) {
  if (!row || !bill) return;
  const turnOn = Boolean(bill.cutOffSkipped);
  try {
    const data = await api(`/brokers/${row.brokerId}/bills/${bill.id}/skip-cutoff`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ skip: !turnOn }),
    });
    toast(
      t(turnOn ? "bills.cutOffRestoredSaved" : "bills.cutOffSkippedSaved"),
      "success"
    );
    if (typeof onSaved === "function") onSaved(data || {}, !turnOn);
  } catch (err) {
    toast(err.message, "error");
  }
}

// Pay one selected bill of one broker. The total is shown (employees see only
// that); the admin also gets the quick breakdown. Every bill is paid on its
// own - branch cash, a handover to the owner or handover credit already on the
// broker all go to the bill that was picked, never to the oldest one behind the
// worker's back.
function billsPayForm(row, bill) {
  if (!row || !bill) return;
  const isAdmin = userRole === "1";
  // What the bill still asks for: the starting point of the amount received
  // and its minimum. A bill is paid in full; anything above it stays on the
  // broker's balance as credit for the next bill (a broker paying upfront).
  const due =
    Number(
      bill.outstanding !== undefined && bill.outstanding !== null
        ? bill.outstanding
        : bill.amount
    ) || 0;
  const methods = [
    { label: t("bills.methodCash"), value: "increase" },
    { label: t("bills.methodHandover"), value: "handover" },
  ];
  if (Number(row.creditAvailable) > 0) {
    methods.push({ label: t("bills.methodCredit"), value: "credit" });
  }
  const defaultMethod = Number(row.creditAvailable) > 0 ? "credit" : "increase";

  const body = el("div", null, { class: "bills-pay-body" });
  body.appendChild(
    el(
      "p",
      fmt(t("bills.payInfo"), {
        broker: row.name || "",
        period: billPeriodLabel(bill),
        amount: `${money(due)} ${bill.currency || "EUR"}`,
      }),
      { class: "bills-pay-info" }
    )
  );
  body.appendChild(el("p", billsDueText(bill), { class: "muted bills-pay-due" }));
  body.appendChild(
    el("p", fmt(t("bills.amountHint"), { amount: money(due) }), {
      class: "muted bills-pay-hint",
    })
  );

  // Admin-only quick breakdown (never rendered for an employee).
  if (isAdmin && bill.breakdownInfo) {
    const box = el("div", null, { class: "bills-breakdown" });
    box.appendChild(el("h4", t("bills.breakdownTitle")));
    const lines = billsBreakdownLines(bill.breakdownInfo);
    if (!lines.length) {
      box.appendChild(el("p", "—", { class: "muted" }));
    } else {
      const list = el("ul");
      lines.forEach((line) => list.appendChild(el("li", line)));
      box.appendChild(list);
    }
    body.appendChild(box);
  }

  const hasHandover = methods.some((m) => m.value === "handover");
  const spec = [
    {
      key: "method",
      label: t("bills.method"),
      type: "select",
      options: methods,
      value: defaultMethod,
    },
    // The money the broker handed over. It opens on the bill's outstanding and
    // may be larger: the excess is kept as credit (ignored by "Use handover
    // credit", which moves no new money).
    {
      key: "amount",
      label: t("bills.amountReceived"),
      type: "number",
      step: "0.01",
      min: due,
      value: due,
    },
  ];
  if (hasHandover) {
    spec.push({
      key: "Recipient",
      label: t("bills.recipient"),
      value: "",
      placeholder: t("bills.recipientPlaceholder"),
    });
  }
  if (isAdmin && hasHandover) {
    spec.push({
      key: "date",
      label: t("handoverDate"),
      type: "datetime-local",
      value: localDateTimeInputNow(),
      max: localDateString(),
    });
  }

  const form = buildForm(
    spec,
    async (payload) => {
      const method = String(payload.method || "increase");
      if (method === "handover" && !String(payload.Recipient || "").trim()) {
        toast(t("err.recipientRequired"), "error");
        return;
      }
      // The money received: at least what the bill still asks for. Anything
      // above it stays on the broker's balance as credit for the next bill; the
      // server enforces the same minimum.
      const amount = Number(payload.amount);
      if (
        method !== "credit" &&
        !(Number.isFinite(amount) && amount >= due - 0.005)
      ) {
        toast(
          fmt(t("bills.amountTooLow"), {
            amount: `${money(due)} ${bill.currency || "EUR"}`,
          }),
          "error"
        );
        return;
      }
      const picked = method === "handover" && isAdmin ? payload.date || "" : "";
      const parts = picked ? dateFieldParseDateTime(picked) : null;
      const requestBody = billsPayPayload({
        method,
        branch: getBranch(),
        recipient: payload.Recipient,
        amount: method === "credit" ? undefined : amount,
        createdAt: brokerMovementCreatedAt(picked),
        date: parts ? parts.iso : "",
        time: parts ? parts.time : "",
        tzOffset: -new Date().getTimezoneOffset(),
      });
      await api(`/brokers/${row.brokerId}/bills/${bill.id}/pay`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(requestBody),
      });
      const extra = method === "credit" ? 0 : Math.max(0, amount - due);
      toast(
        method === "credit"
          ? t("bills.creditUsed")
          : extra > 0.005
          ? fmt(t("bills.paidWithCredit"), {
              amount: `${money(extra)} ${bill.currency || "EUR"}`,
            })
          : t("bills.paid"),
        "success"
      );
      closeModal();
      billsView();
    },
    t("bills.pay")
  );
  body.appendChild(form);
  openModal(`${t("bills.payTitle")} — ${row.name || ""}`, body);
}

// Money a broker leaves UPFRONT (as credit) when it has no open bill: there is
// no bill to pay, so the payment is recorded straight on the broker's balance -
// the same two movements the Brokers tab records: `increase` (taken at the
// branch: Cash from Brokers) or `handover` (paid the owner directly, which also
// becomes handover credit). The money stays on the broker's balance as credit
// and the next bill takes it off (the server's reconcileBillCredit).
// The dialog is offered to admins and employees alike: the broker list lives in
// the Bills tab, so an employee never needs the Brokers tab to leave money
// upfront, and no broker balance is ever shown.
function billsAddBalanceForm(row) {
  if (!row) return;
  const isAdmin = userRole === "1";
  const methods = [
    { label: t("bills.methodCash"), value: "increase" },
    { label: t("bills.methodHandover"), value: "handover" },
  ];
  const body = el("div", null, { class: "bills-pay-body" });
  body.appendChild(
    el("p", fmt(t("bills.addBalanceInfo"), { broker: row.name || "" }), {
      class: "bills-pay-info",
    })
  );
  body.appendChild(
    el("p", t("bills.addBalanceHint"), { class: "muted bills-pay-hint" })
  );
  const spec = [
    {
      key: "method",
      label: t("bills.method"),
      type: "select",
      options: methods,
      value: "increase",
    },
    {
      key: "amount",
      label: t("bills.amountReceived"),
      type: "number",
      step: "0.01",
      min: "0.01",
      value: "",
    },
    { key: "reason", label: t("reason"), value: t("bills.upfrontReason") },
    {
      key: "Recipient",
      label: t("bills.recipient"),
      value: "",
      placeholder: t("bills.recipientPlaceholder"),
    },
  ];
  if (isAdmin) {
    spec.push({
      key: "date",
      label: t("date"),
      type: "datetime-local",
      value: localDateTimeInputNow(),
      max: localDateString(),
    });
  }

  const form = buildForm(
    spec,
    async (payload) => {
      const method =
        String(payload.method || "increase") === "handover"
          ? "handover"
          : "increase";
      const amount = Number(payload.amount);
      if (!(Number.isFinite(amount) && amount > 0)) {
        toast(t("err.amountPositive"), "error");
        return;
      }
      const recipient = String(payload.Recipient || "").trim();
      if (method === "handover" && !recipient) {
        toast(t("err.recipientRequired"), "error");
        return;
      }
      const picked = isAdmin ? payload.date || "" : "";
      const parts = picked ? dateFieldParseDateTime(picked) : null;
      const requestBody = {
        amount,
        currency: "EUR",
        reason:
          String(payload.reason || "").trim() || t("bills.upfrontReason"),
        CreatedAt: brokerMovementCreatedAt(picked),
        TzOffset: -new Date().getTimezoneOffset(),
      };
      if (parts) {
        requestBody.date = parts.iso;
        requestBody.time = parts.time;
      }
      if (method === "handover") requestBody.Recipient = recipient;
      else requestBody.branch = getBranch();
      await api(`/brokers/${row.brokerId}/${method}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(requestBody),
      });
      toast(t("bills.balanceAdded"), "success");
      closeModal();
      billsView();
    },
    t("bills.addBalance")
  );
  body.appendChild(form);
  openModal(`${t("bills.addBalance")} — ${row.name || ""}`, body);
}

// ---------------------------------------------------------------------------
// The page walk (mouse side buttons, Alt+← / Alt+→)
//
// The dashboard is the root: every tab, and the broker balance history opened
// from a tab, is a step on top of it. A back click closes an open window first
// (the modal, the confirmation dialog, an open calendar); with nothing left in
// front of the page it walks back one step at a time - broker history → the tab
// it was opened from → the dashboard - and never steps out of the page. The
// browser's own history still holds the login page this window started on, so
// letting it run backwards (the old behaviour) logged the worker out.
// ---------------------------------------------------------------------------
const pageWalk = { steps: [], index: -1 };
// True while a back/forward click is restoring a step: the view it renders must
// not push itself again as a new step.
let pageWalkRestoring = false;

function currentPageStep() {
  return pageWalk.index >= 0 ? pageWalk.steps[pageWalk.index] : null;
}

function samePageStep(a, b) {
  if (!a || !b || a.kind !== b.kind) return false;
  if (a.kind === "tab") return a.load === b.load;
  // The Employee statistics report has no parameters of its own: every such
  // step is the same page (the report keeps its period in its own state).
  if (a.kind === "employeeStats") return true;
  if (a.kind === "brokerHistory") {
    return (
      Number(a.broker && a.broker.id) === Number(b.broker && b.broker.id) &&
      Number(a.page) === Number(b.page) &&
      String(a.date || "") === String(b.date || "") &&
      Boolean(a.includeDeleted) === Boolean(b.includeDeleted)
    );
  }
  return false;
}

// Start the walk at the role's first tab - the dashboard (a broker client's
// profile) - which is as far back as a click can ever go.
function resetPageWalk(homeStep) {
  pageWalk.steps = homeStep ? [homeStep] : [];
  pageWalk.index = homeStep ? 0 : -1;
}

// A new step: the view on screen is a different page than the one the walk is
// standing on. Going back and then somewhere new drops the steps ahead, exactly
// like a browser history. Re-rendering the same page (a bill paid, a cut-off
// skipped, the tab clicked again) is not a step at all.
function pushPageStep(step) {
  if (pageWalkRestoring) return;
  if (samePageStep(currentPageStep(), step)) return;
  pageWalk.steps = pageWalk.steps.slice(0, pageWalk.index + 1);
  pageWalk.steps.push(step);
  pageWalk.index = pageWalk.steps.length - 1;
}

// Show a step again without recording it: the nav highlight follows the tab,
// and the broker history is reopened on the exact page / day / filter it was
// left on.
function showPageStep(step) {
  if (!step) return;
  pageWalkRestoring = true;
  try {
    if (step.kind === "employeeStats") {
      // The Employee statistics report is a page inside the Employees tab;
      // keep the Employees nav entry lit.
      activateNav(employeesView);
      runLoader(employeeStatisticsView);
      return;
    }
    if (step.kind === "brokerHistory") {
      // The history page lives on the Brokers tab; keep its nav entry lit.
      activateNav(brokersView);
      brokerHistoryView(
        step.broker,
        step.page,
        step.date,
        step.includeDeleted
      ).catch((err) => toast(err.message, "error"));
      return;
    }
    if (activateNav(step.load)) runLoader(step.load);
  } finally {
    pageWalkRestoring = false;
  }
}

// The broker balance history is a page, not a tab: opening it from the Brokers
// or Bills list pushes a step over the tab that opened it. Paging, changing the
// day or ticking "include deleted" inside the same history rewrites the step on
// screen, so back still returns to the list the history was opened from.
function recordBrokerHistoryStep(broker, page, date, includeDeleted) {
  if (pageWalkRestoring) return;
  const step = {
    kind: "brokerHistory",
    broker: { id: broker && broker.id, Name: (broker && broker.Name) || "" },
    page: Number(page) || 1,
    date: String(date || ""),
    includeDeleted: Boolean(includeDeleted),
  };
  const current = currentPageStep();
  if (
    current &&
    current.kind === "brokerHistory" &&
    Number(current.broker && current.broker.id) === Number(step.broker.id)
  ) {
    current.page = step.page;
    current.date = step.date;
    current.includeDeleted = step.includeDeleted;
    if (step.broker.Name) current.broker.Name = step.broker.Name;
    return;
  }
  pushPageStep(step);
}

// Close the topmost thing drawn over the page: the confirmation dialog (it can
// sit over the modal), else the modal window. Returns true when one was closed,
// so the same click never walks the page behind it too.
function closePageOverlay() {
  if (typeof closeOpenConfirmDialog === "function" && closeOpenConfirmDialog()) {
    return true;
  }
  if (ModalBackdrop && !ModalBackdrop.classList.contains("hidden")) {
    closeModal();
    return true;
  }
  return false;
}

function walkPagesBack() {
  if (pageWalk.index <= 0) return;
  pageWalk.index -= 1;
  showPageStep(currentPageStep());
}

function walkPagesForward() {
  if (pageWalk.index >= pageWalk.steps.length - 1) return;
  pageWalk.index += 1;
  showPageStep(currentPageStep());
}

// Which way a mouse side button walks: X1 (button 3) is back, X2 (button 4)
// is forward.
function historyButtonDirection(button) {
  if (button === 3) return "back";
  if (button === 4) return "forward";
  return "";
}

// One physical press can reach the app twice on Windows: as the button's
// mouseup in the page, and as the window's AppCommand (some mice only send
// that). Both name the same direction within a few milliseconds, so a second
// one right after a handled click is not a second click.
let lastHistoryWalk = { direction: "", at: 0 };

function handleHistoryWalk(direction) {
  if (direction !== "back" && direction !== "forward") return;
  const now = Date.now();
  if (lastHistoryWalk.direction === direction && now - lastHistoryWalk.at < 60) {
    return;
  }
  lastHistoryWalk = { direction, at: now };
  if (closePageOverlay()) return;
  if (direction === "back") walkPagesBack();
  else walkPagesForward();
}

// ---------------------------------------------------------------------------
// Navigation setup
// ---------------------------------------------------------------------------
// The Diagnostics tab is switched off for now: the panel (adminDiagnostics), its
// endpoints, the diag.js uploads and the collection switch inside it all stay in
// place - only the nav entry is dropped. Set this to true to bring the tab back.
const SHOW_DIAGNOSTICS_TAB = false;

const NAV_DEFS = {
  1: [
    // The Dashboard tab shows the unread email cards, so an admin can work an
    // email when no worker is available (the old overview was removed).
    { key: "nav.dashboard", load: emailCardsView },
    { key: "nav.users", load: adminUsers },
    // Password requests: brokers ask the office to change their password (see
    // Requests/PasswordRequests.js); the admin approves or rejects each one.
    { key: "nav.passwordRequests", load: passwordRequestsView },
    // Employees: the monthly salaries (base salary, mistakes, what is left).
    // The figures live on the server (Requests/Payroll.js); see employeesView.
    { key: "nav.employees", load: employeesView },
    { key: "nav.branches", load: adminBranches },
    { key: "nav.insurancesByDate", load: adminInsurancesByDate },
    // Annulled: the annulments employees sent, waiting for the tax and the fault
    // to be decided; a decision writes the tax as a payroll mistake.
    { key: "nav.annulled", load: annulledView },
    { key: "nav.currentCash", load: currentCashView },
    // Profits: the Bulins prices/profits are typed by the admin and kept on
    // this computer only (see profitsView); the tab is admin-only because it
    // reads /admin/insurances.
    { key: "nav.profits", load: profitsView },
    // Employee statistics is not a tab of its own: the per-shift, per-employee
    // report of GET /reports/shifts opens from the button in the Employees
    // tab's heading (openEmployeeStatistics). Admin-only, like Profits.
    // No separate Card tab: the branch's card balance, its reset history and
    // the walk-in card insurances behind it are all on the Current cash screen.
    { key: "nav.brokers", load: brokersView },
    // Bills: every broker with an unpaid bill; select a bill and pay it.
    // Employees see the total only; admins also see the quick breakdown.
    { key: "nav.bills", load: billsView },
    // Notifications: an announcement to the broker accounts (in the broker
    // client and/or by email). Admin-only: it reads /brokers and writes to
    // every broker, which is not a worker's call (see notificationsView).
    { key: "nav.notifications", load: notificationsView },
    { key: "nav.reconcile", load: reconcileView },
    // Hidden for now (SHOW_DIAGNOSTICS_TAB): the tab is defined, but navDefs()
    // leaves it out of the bar.
    { key: "nav.diagnostics", load: adminDiagnostics },
    // Per-computer preferences (the Bulins portal switch); see settingsView.
    { key: "nav.settings", load: settingsView },
  ],
  2: [
    { key: "nav.dashboard", load: emailCardsView },
    { key: "nav.insurances", load: workerInsurances },
    // Employees: a worker sees only their OWN balance for the salary month
    // (employeesView branches to workerSalaryView for role 2).
    { key: "nav.employees", load: employeesView },
    // No Card tab: workers see only their own branch's card balance, shown
    // on the Current cash screen.
    { key: "nav.currentCash", load: currentCashView },
    // No Brokers tab for employees: the broker list and the balance history
    // are the admin's (the server sends a worker no broker money at all).
    // The Bills tab lists EVERY live broker instead: a broker with an unpaid
    // bill is paid there (the amount received may be more than the bill, the
    // excess stays as credit), and a broker with no bill can be given balance
    // upfront ("Add balance"). Employees see the total only (no breakdown - the
    // server strips it from their response).
    { key: "nav.bills", load: billsView },
    // Per-computer preferences (the Bulins portal switch); see settingsView.
    { key: "nav.settings", load: settingsView },
  ],
  3: [
    { key: "nav.profile", load: clientProfile },
    { key: "nav.myInsurances", load: clientInsurances },
  ],
};

// Admin switch: whether client diagnostics are being gathered. It is a
// server-side setting (see Requests/Diagnostics.js) shown inside the Diagnostics
// panel itself - the panel stays in place even while the tab is hidden from the
// navigation (see SHOW_DIAGNOSTICS_TAB).
let diagnosticsEnabled = true;

// The nav entries of the current role. Kept as a function because several
// places (rendering, highlighting, init) must see exactly the same list.
function navDefs() {
  const defs = NAV_DEFS[userRole] || [];
  // The Diagnostics tab is off for now: the panel and its endpoint stay in
  // place, the tab is simply not offered.
  if (SHOW_DIAGNOSTICS_TAB) return defs;
  return defs.filter((def) => def.key !== "nav.diagnostics");
}

let activeNav = null;

// Highlight and remember the nav entry whose loader is `load`. Used by links
// inside views (e.g. a branch card's Manage button) and by the end-of-shift
// reminder, so all of them behave exactly like a click on the nav button.
function activateNav(load) {
  const defs = navDefs();
  const idx = defs.findIndex((d) => d.load === load);
  if (idx === -1) return false;
  activeNav = defs[idx];
  Array.from(Nav.children).forEach((btn, i) => {
    btn.classList.toggle("active", i === idx);
  });
  return true;
}

// The shared shift reminder (common.js) runs on every page. On the dashboard
// it calls this hook directly instead of reloading the page.
window.__openCurrentCash = function openCurrentCashFromReminder() {
  if (!activateNav(currentCashView)) return false;
  // The reminder is about the shift that is running now, so open today even if
  // the tab was last left on another day.
  currentCashDate = null;
  pushPageStep({ kind: "tab", load: currentCashView });
  runLoader(() => currentCashView());
  return true;
};

// ---------------------------------------------------------------------------
// Settings (admins and employees)
// ---------------------------------------------------------------------------
// Per-computer preferences, starting with the Bulins portal step. The choice is
// kept in localStorage (common.js), so the AddInsurance page reads exactly the
// same answer; the form then hides its "Bulins →" button and skips the
// certificate step. Off means every flow opens the in-app form and the policy is
// saved without anything being entered into Bulins.
function settingsView() {
  const heading = el("div", null, { class: "settings-heading" });
  heading.appendChild(el("h2", t("nav.settings")));
  heading.appendChild(el("p", t("settings.intro"), { class: "muted" }));

  const card = el("section", null, { class: "settings-card" });
  const row = el("div", null, { class: "settings-row" });
  const toggle = checkboxToggle(t("settings.bulins"), bulinsWebFormEnabled());
  toggle.classList.add("settings-toggle");
  toggle.title = t("bulinsToggle.hint");
  const state = el("span", "", { class: "settings-state" });
  const syncState = () => {
    const on = isBulinsWebFormEnabled();
    toggle.input.checked = on;
    state.textContent = t(on ? "bulinsToggle.on" : "bulinsToggle.off");
    state.classList.toggle("is-off", !on);
  };
  syncState();
  toggle.input.addEventListener("change", () => {
    setBulinsWebFormEnabled(toggle.input.checked);
    syncState();
    toast(
      t(toggle.input.checked ? "bulinsToggle.savedOn" : "bulinsToggle.savedOff"),
      "success"
    );
  });
  row.append(toggle, state);
  card.appendChild(row);
  card.appendChild(el("p", t("settings.bulinsHint"), { class: "muted" }));

  // Own password (self-service): the server checks the current one and signs
  // every OTHER session out; this one stays signed in.
  const passwordCard = el("section", null, { class: "settings-card" });
  passwordCard.appendChild(el("h3", t("settings.passwordTitle")));
  passwordCard.appendChild(el("p", t("settings.passwordHint"), { class: "muted" }));
  const passwordForm = buildForm(
    [
      {
        key: "current",
        label: t("settings.currentPassword"),
        type: "password",
        value: "",
      },
      { key: "next", label: t("newPassword"), type: "password", value: "" },
      { key: "confirm", label: t("confirmPassword"), type: "password", value: "" },
    ],
    async (payload) => {
      const currentPassword = String(payload.current || "");
      const newPassword = String(payload.next || "");
      if (!currentPassword || !newPassword) {
        throw new Error(t("settings.passwordRequired"));
      }
      if (newPassword.length < 6) throw new Error(t("err.passwordLength"));
      if (newPassword !== String(payload.confirm || "")) {
        throw new Error(t("passwordMismatch"));
      }
      await api("/account/password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      toast(t("settings.passwordChanged"), "success");
      settingsView();
    },
    t("settings.changePassword")
  );
  passwordCard.appendChild(passwordForm);

  // Autonomous mode: admins only. The kiosk that runs a walk-in insurance on a
  // second monitor by itself (see docs/autonomous-mode.md).
  const cards = [card, passwordCard];
  if (userRole === "1") cards.push(skipPrintingSettingsCard());
  // The printer every silent print goes to and the scanner the kiosk's "Start
  // scanning" button scans on: per-computer defaults, admins only.
  if (userRole === "1") cards.push(printerScannerSettingsCard());
  if (userRole === "1") cards.push(autonomousSettingsCard());
  // The blancs in the kiosk's printer (docs/blanc-stack.md): the kiosk's own
  // numbering, set up with the kiosk - admins only, like the card above.
  if (userRole === "1") cards.push(blancStackSettingsCard());

  Content.replaceChildren(heading, ...cards);
}

// The admin-only Autonomous mode card: the switch and the monitor picker. The
// main process owns the real state (userData/autonomous-settings.json) and the
// kiosk window; changing either here reaches it over IPC, and the localStorage
// copy (common.js) mirrors it for the scan routing.
function autonomousSettingsCard() {
  const card = el("section", null, { class: "settings-card" });
  card.appendChild(el("h3", t("settings.autonomous")));

  const row = el("div", null, { class: "settings-row" });
  const toggle = checkboxToggle(t("autonomous.toggle"), isAutonomousModeEnabled());
  toggle.classList.add("settings-toggle");
  toggle.title = t("autonomous.toggleHint");
  const state = el("span", "", { class: "settings-state" });
  const syncState = () => {
    const on = isAutonomousModeEnabled();
    toggle.input.checked = on;
    state.textContent = t(on ? "autonomous.on" : "autonomous.off");
    state.classList.toggle("is-off", !on);
  };
  syncState();
  toggle.input.addEventListener("change", async () => {
    const on = toggle.input.checked;
    setAutonomousModeEnabled(on);
    syncState();
    try {
      if (window.bridge && typeof window.bridge.AutonomousSetEnabled === "function") {
        await window.bridge.AutonomousSetEnabled(on);
      }
    } catch (err) {
      console.warn("[Autonomous] Could not change the mode:", err);
    }
    toast(t(on ? "autonomous.savedOn" : "autonomous.savedOff"), "success");
  });
  row.append(toggle, state);
  card.appendChild(row);
  card.appendChild(el("p", t("settings.autonomousHint"), { class: "muted" }));

  // The monitor picker: "Automatic" plus every screen the main process lists.
  const wantedDisplay = getAutonomousDisplayId() || "";
  const pickRow = el("div", null, { class: "settings-row settings-autonomous-display" });
  const pick = el("select", null, { class: "settings-select" });
  pick.setAttribute("aria-label", t("settings.autonomousDisplay"));
  pick.appendChild(
    el("option", t("settings.autonomousDisplayAuto"), { value: "" })
  );
  pick.value = wantedDisplay;
  pickRow.appendChild(
    el("label", t("settings.autonomousDisplay"), { class: "settings-label" })
  );
  pickRow.appendChild(pick);
  card.appendChild(pickRow);
  card.appendChild(el("p", t("settings.autonomousDisplayHint"), { class: "muted" }));

  pick.addEventListener("change", async () => {
    const value = pick.value || "";
    setAutonomousDisplayId(value);
    try {
      if (window.bridge && typeof window.bridge.AutonomousSetDisplay === "function") {
        await window.bridge.AutonomousSetDisplay(value);
      }
    } catch (err) {
      console.warn("[Autonomous] Could not change the screen:", err);
    }
    toast(t("settings.autonomousDisplaySaved"), "success");
  });

  if (window.bridge && typeof window.bridge.AutonomousDisplays === "function") {
    window.bridge
      .AutonomousDisplays()
      .then((displays) => {
        if (!Array.isArray(displays)) return;
        for (const display of displays) {
          if (!display || display.id == null) continue;
          pick.appendChild(
            el("option", String(display.label || display.id), {
              value: String(display.id),
            })
          );
        }
        // The chosen screen may be gone: the picker then shows Automatic,
        // which is what the main process falls back to as well.
        const has = Array.from(pick.options || []).some((o) => o.value === wantedDisplay);
        pick.value = wantedDisplay && has ? wantedDisplay : "";
      })
      .catch((err) => console.warn("[Autonomous] Could not list the screens:", err));
  }

  // The kiosk's own Bulins logins: several can be saved here (user + password),
  // one of them is chosen as the login the kiosk signs in with, and any of them
  // can be deleted. While one is saved the kiosk signs in by itself - nobody
  // types a login at the kiosk, the first visit of the day included. The kiosk's
  // own screen also saves and chooses logins on the touch screen.
  card.appendChild(el("h3", t("settings.autonomousCredentials")));
  const credRow = el("div", null, { class: "settings-row settings-autonomous-creds" });
  const credState = el("span", "settings-state", "");
  credRow.appendChild(credState);
  card.appendChild(credRow);

  // Which saved login the kiosk signs in with (plus the delete button for it).
  const credPickRow = el("div", null, {
    class: "settings-row settings-autonomous-login",
  });
  const credPickLabel = el("label", t("settings.autonomousLogin"), {
    class: "settings-label",
  });
  const credPick = el("select", null, { class: "settings-select" });
  credPick.setAttribute("aria-label", t("settings.autonomousLogin"));
  credPick.id = "AutonomousLoginSelect";
  credPickLabel.setAttribute("for", credPick.id);
  const deleteCred = el("button", t("autonomous.credentialsDelete"), {
    class: "secondary small",
    type: "button",
  });
  credPickRow.append(credPickLabel, credPick, deleteCred);
  card.appendChild(credPickRow);

  // Save a new login: a username and a password; a username already saved has
  // its password replaced and stays one account.
  const addRow = el("div", null, {
    class: "settings-row settings-autonomous-login-add",
  });
  const addUser = input("text", "", t("autonomous.credentialsUser"));
  addUser.classList.add("settings-input");
  addUser.id = "AutonomousLoginUser";
  addUser.autocomplete = "off";
  addUser.spellcheck = false;
  const addPass = input("password", "", t("autonomous.credentialsPass"));
  addPass.classList.add("settings-input");
  addPass.id = "AutonomousLoginPass";
  addPass.autocomplete = "off";
  const addCred = el("button", t("autonomous.credentialsAdd"), {
    class: "secondary small",
    type: "button",
  });
  addRow.append(addUser, addPass, addCred);
  card.appendChild(addRow);
  card.appendChild(
    el("p", t("settings.autonomousCredentialsHint"), { class: "muted" })
  );

  const applyCredStatus = (status) => {
    const source = status && typeof status === "object" ? status : {};
    const accounts = Array.isArray(source.accounts)
      ? source.accounts.map((name) => String(name || "")).filter(Boolean)
      : [];
    const active = String(source.active || source.username || "");
    const saved = accounts.length > 0 || source.saved === true;
    if (saved && !accounts.length && active) accounts.push(active);
    const shown = accounts.includes(active) ? active : accounts[0] || "";
    credState.textContent = saved
      ? t("autonomous.credentialsSaved").replace("{user}", shown)
      : t("autonomous.credentialsNone");
    credState.classList.toggle("is-off", !saved);
    credPick.replaceChildren();
    for (const name of accounts) {
      const option = el("option", name, { value: name });
      if (name === shown) option.selected = true;
      credPick.appendChild(option);
    }
    credPick.value = shown;
    credPick.disabled = !accounts.length;
    deleteCred.hidden = !saved;
    deleteCred.disabled = !saved;
  };
  const refreshCredState = async () => {
    if (
      !window.bridge ||
      typeof window.bridge.AutonomousCredentialsStatus !== "function"
    ) {
      applyCredStatus({ saved: false });
      addCred.disabled = true;
      return;
    }
    try {
      const status = await window.bridge.AutonomousCredentialsStatus();
      applyCredStatus(status);
    } catch (err) {
      console.warn("[Autonomous] Could not read the kiosk login:", err);
    }
  };
  void refreshCredState();

  // Choosing a saved login makes it the one the kiosk signs in with.
  credPick.addEventListener("change", async () => {
    const value = credPick.value || "";
    if (!value) return;
    try {
      let result = { ok: true };
      if (
        window.bridge &&
        typeof window.bridge.AutonomousCredentialsSelect === "function"
      ) {
        result = await window.bridge.AutonomousCredentialsSelect(value);
      }
      if (!result || result.ok !== false) {
        toast(
          t("autonomous.credentialsSwitched").replace("{user}", value),
          "success"
        );
      }
    } catch (err) {
      console.warn("[Autonomous] Could not choose the kiosk login:", err);
    }
    await refreshCredState();
  });

  const saveNewCred = async () => {
    const username = String(addUser.value || "").trim();
    const password = String(addPass.value || "");
    if (!username || !password) {
      toast(t("autonomous.credentialsAddMissing"), "error");
      return;
    }
    addCred.disabled = true;
    try {
      if (
        !window.bridge ||
        typeof window.bridge.AutonomousCredentialsSave !== "function"
      ) {
        throw new Error("unavailable");
      }
      const result = await window.bridge.AutonomousCredentialsSave(
        username,
        password
      );
      if (result && result.ok) {
        addUser.value = "";
        addPass.value = "";
        toast(
          t("autonomous.credentialsAdded").replace("{user}", username),
          "success"
        );
      } else {
        toast(
          String((result && result.error) || "") ||
            t("autonomous.credentialsAddFailed"),
          "error"
        );
      }
    } catch (err) {
      console.warn("[Autonomous] Could not save the kiosk login:", err);
      toast(t("autonomous.credentialsAddFailed"), "error");
    } finally {
      addCred.disabled = false;
    }
    await refreshCredState();
  };
  addCred.addEventListener("click", () => void saveNewCred());
  const onAddKey = (event) => {
    if (event && (event.key === "Enter" || event.keyCode === 13)) {
      event.preventDefault();
      void saveNewCred();
    }
  };
  addUser.addEventListener("keydown", onAddKey);
  addPass.addEventListener("keydown", onAddKey);

  // Delete the chosen saved login (the kiosk only asks for a login again when
  // the last one is gone).
  deleteCred.addEventListener("click", async () => {
    const wanted = credPick.value || "";
    try {
      if (
        window.bridge &&
        typeof window.bridge.AutonomousCredentialsDelete === "function"
      ) {
        await window.bridge.AutonomousCredentialsDelete(wanted);
      }
      toast(t("autonomous.credentialsDeleted"), "success");
    } catch (err) {
      console.warn("[Autonomous] Could not delete the kiosk login:", err);
    }
    await refreshCredState();
  });
  return card;
}

// Keep the localStorage mirror of the admin's Autonomous mode in step with the
// main process (which owns the kiosk window and its settings file) and re-open
// the kiosk when the mode was left on from the last run. Closing the kiosk
// turns the mode off in main, which pushes AutonomousSettingsChanged here so
// the Settings switch follows. Only an admin account runs the kiosk: main is
// told the role first, so a worker's dashboard closes any kiosk left open.
async function syncAutonomousMode() {
  if (userRole !== "1") {
    // Autonomous mode is the admin's: a worker's dashboard never hands scans to
    // a kiosk, whatever the computer's settings file says. The Settings tab
    // hides the card for workers (see settingsView).
    setAutonomousModeEnabled(false);
    if (
      window.bridge &&
      typeof window.bridge.AutonomousSetAdmin === "function"
    ) {
      try {
        await window.bridge.AutonomousSetAdmin(false);
      } catch (err) {
        console.warn("[Autonomous] Could not tell main the account role:", err);
      }
    }
    return;
  }
  if (!window.bridge || typeof window.bridge.AutonomousGetSettings !== "function") {
    return;
  }
  // Tell main this is an admin session before the kiosk is re-opened below.
  if (
    window.bridge &&
    typeof window.bridge.AutonomousSetAdmin === "function"
  ) {
    try {
      await window.bridge.AutonomousSetAdmin(true);
    } catch (err) {
      console.warn("[Autonomous] Could not tell main the account role:", err);
    }
  }
  try {
    const state = await window.bridge.AutonomousGetSettings();
    if (state && typeof state === "object") {
      setAutonomousModeEnabled(state.enabled === true);
      setAutonomousDisplayId(state.displayId || "");
      if (
        state.enabled === true &&
        typeof window.bridge.AutonomousEnsure === "function"
      ) {
        await window.bridge.AutonomousEnsure();
      }
    }
  } catch (err) {
    console.warn("[Autonomous] Could not read the mode's state:", err);
  }
  if (typeof window.bridge.OnAutonomousSettings === "function") {
    window.bridge.OnAutonomousSettings((next) => {
      if (!next || typeof next !== "object") return;
      setAutonomousModeEnabled(next.enabled === true);
      setAutonomousDisplayId(next.displayId || "");
      if (activeNav && activeNav.load === settingsView) settingsView();
    });
  }
  // The kiosk's login state (saved on the kiosk screen, deleted here) also
  // redraws the Settings tab while it is on screen.
  if (typeof window.bridge.OnAutonomousCredentialsChanged === "function") {
    window.bridge.OnAutonomousCredentialsChanged((next) => {
      if (!next || typeof next !== "object") return;
      if (activeNav && activeNav.load === settingsView) settingsView();
    });
  }
}

// ---------------------------------------------------------------------------
// Skip printing (admin only, Settings tab)
// ---------------------------------------------------------------------------
// The admin-only card with the "Skip printing" switch. While it is on the app
// skips the printing steps it normally does by itself: the certificate print
// before Bulins opens (the form page), the kiosk's silent scan print and the
// automatic printing of the downloaded policy / invoice PDFs (main). The main
// process owns the real state (userData/admin-settings.json) and refuses to turn
// it on for a non-admin session; the localStorage mirror (common.js) is what the
// form page and the kiosk page read synchronously.
function skipPrintingSettingsCard() {
  const card = el("section", null, { class: "settings-card" });
  card.appendChild(el("h3", t("settings.skipPrinting")));

  const row = el("div", null, { class: "settings-row" });
  const toggle = checkboxToggle(t("skipPrinting.toggle"), skipPrintingEnabled());
  toggle.classList.add("settings-toggle");
  toggle.title = t("skipPrinting.toggleHint");
  const state = el("span", "", { class: "settings-state" });
  const syncState = () => {
    const on = skipPrintingEnabled();
    toggle.input.checked = on;
    state.textContent = t(on ? "skipPrinting.on" : "skipPrinting.off");
    state.classList.toggle("is-off", !on);
  };
  syncState();
  toggle.input.addEventListener("change", async () => {
    const on = toggle.input.checked;
    setSkipPrintingEnabled(on);
    syncState();
    try {
      if (
        window.bridge &&
        typeof window.bridge.AdminSettingsSetSkipPrinting === "function"
      ) {
        const result = await window.bridge.AdminSettingsSetSkipPrinting(on);
        if (result && result.ok === false) {
          // Main refused (not an admin session): mirror what main kept.
          setSkipPrintingEnabled(result.skipPrinting === true);
          syncState();
          toast(String(result.error || t("serverError")), "error");
          return;
        }
        if (result && typeof result.skipPrinting === "boolean") {
          setSkipPrintingEnabled(result.skipPrinting);
          syncState();
        }
      }
    } catch (err) {
      console.warn("[SkipPrinting] Could not change the setting:", err);
    }
    toast(
      t(toggle.input.checked ? "skipPrinting.savedOn" : "skipPrinting.savedOff"),
      "success"
    );
  });
  row.append(toggle, state);
  card.appendChild(row);
  card.appendChild(el("p", t("settings.skipPrintingHint"), { class: "muted" }));
  return card;
}

// ---------------------------------------------------------------------------
// Default printer and scanner (admin only, Settings tab)
// ---------------------------------------------------------------------------
// The printer every silent print goes to and the scanner the kiosk's "Start
// scanning" button takes the document from. Both are per computer and owned by
// the main process (userData/admin-settings.json: { printer, scanner }); main
// reads them the moment a print or a scan starts, so a change here needs no
// restart. "" is automatic - the Windows default printer / the first flatbed
// scanner. A printer is stored under its OS device name (what print() is
// given); a scanner under its device id.
function printerScannerSettingsCard() {
  const card = el("section", null, { class: "settings-card" });
  card.appendChild(el("h3", t("settings.devices")));
  card.appendChild(el("p", t("settings.devicesHint"), { class: "muted" }));

  const makePicker = (labelKey, autoKey) => {
    const row = el("div", null, { class: "settings-row settings-device-row" });
    const pick = el("select", null, { class: "settings-select" });
    pick.setAttribute("aria-label", t(labelKey));
    pick.appendChild(el("option", t(autoKey), { value: "" }));
    row.appendChild(el("label", t(labelKey), { class: "settings-label" }));
    row.appendChild(pick);
    card.appendChild(row);
    return pick;
  };

  const printerPick = makePicker("settings.defaultPrinter", "printer.auto");
  card.appendChild(el("p", t("settings.defaultPrinterHint"), { class: "muted" }));
  const scannerPick = makePicker("settings.defaultScanner", "scanner.auto");
  card.appendChild(el("p", t("settings.defaultScannerHint"), { class: "muted" }));

  // The choices as main has them. A chosen device that is no longer on this
  // computer shows as Automatic, which is what main falls back to as well.
  const chosen = { printer: "", scanner: "" };
  const showChosen = () => {
    const hasPrinter = Array.from(printerPick.options || []).some(
      (option) => option.value === chosen.printer
    );
    printerPick.value = chosen.printer && hasPrinter ? chosen.printer : "";
    const hasScanner = Array.from(scannerPick.options || []).some(
      (option) => option.value === chosen.scanner
    );
    scannerPick.value = chosen.scanner && hasScanner ? chosen.scanner : "";
  };

  // One picker's change: main stores it, the answer is what the card shows (a
  // refusal - a worker's session - puts the picker back), and a toast confirms.
  const saveChoice = async (pick, key, setter, savedKey) => {
    const wanted = String(pick.value || "");
    if (!window.bridge || typeof window.bridge[setter] !== "function") {
      toast(t("serverError"), "error");
      showChosen();
      return;
    }
    let result = null;
    try {
      result = await window.bridge[setter](wanted);
    } catch (err) {
      console.warn(`[Devices] Could not save the ${key}:`, err);
      toast(t("serverError"), "error");
      showChosen();
      return;
    }
    if (!result || result.ok === false) {
      toast(String((result && result.error) || "") || t("serverError"), "error");
      showChosen();
      return;
    }
    chosen[key] = String(result[key] || "");
    showChosen();
    toast(t(savedKey), "success");
  };

  printerPick.addEventListener("change", () => {
    void saveChoice(printerPick, "printer", "AdminSettingsSetPrinter", "printer.saved");
  });
  scannerPick.addEventListener("change", () => {
    void saveChoice(scannerPick, "scanner", "AdminSettingsSetScanner", "scanner.saved");
  });

  if (window.bridge && typeof window.bridge.AdminSettingsGet === "function") {
    window.bridge
      .AdminSettingsGet()
      .then((state) => {
        if (!state || typeof state !== "object") return;
        chosen.printer = String(state.printer || "");
        chosen.scanner = String(state.scanner || "");
        showChosen();
      })
      .catch(() => {});
  }
  if (window.bridge && typeof window.bridge.PrintersList === "function") {
    window.bridge
      .PrintersList()
      .then((printers) => {
        if (!Array.isArray(printers)) return;
        for (const printer of printers) {
          if (!printer || !printer.name) continue;
          printerPick.appendChild(
            el("option", String(printer.displayName || printer.name), {
              value: String(printer.name),
            })
          );
        }
        showChosen();
      })
      .catch((err) => console.warn("[Devices] Could not list the printers:", err));
  }
  if (window.bridge && typeof window.bridge.ScannersList === "function") {
    window.bridge
      .ScannersList()
      .then((answer) => {
        const scanners =
          answer && Array.isArray(answer.scanners) ? answer.scanners : [];
        for (const scanner of scanners) {
          const id = String((scanner && scanner.id) || "");
          if (!id) continue;
          scannerPick.appendChild(
            el("option", String((scanner && scanner.name) || id), { value: id })
          );
        }
        // Nothing to pick from: say so under the picker (Automatic stays).
        if (scanners.length === 0) {
          card.appendChild(el("p", t("scanner.none"), { class: "muted" }));
        }
        showChosen();
      })
      .catch((err) => console.warn("[Devices] Could not list the scanners:", err));
  }
  return card;
}

// Keep the localStorage copy of "Skip printing" in step with the main process
// (which owns the settings file and does the kiosk's and the Desktop PDFs'
// printing): the form page and the kiosk page read the copy, so it is mirrored
// on every dashboard load, for workers too - the switch is per computer.
async function syncSkipPrinting() {
  if (!window.bridge || typeof window.bridge.AdminSettingsGet !== "function") {
    return;
  }
  try {
    const state = await window.bridge.AdminSettingsGet();
    if (state && typeof state === "object") {
      setSkipPrintingEnabled(state.skipPrinting === true);
    }
  } catch (err) {
    console.warn("[SkipPrinting] Could not read the setting:", err);
  }
  if (typeof window.bridge.OnAdminSettings === "function") {
    window.bridge.OnAdminSettings((next) => {
      if (!next || typeof next !== "object") return;
      setSkipPrintingEnabled(next.skipPrinting === true);
      if (activeNav && activeNav.load === settingsView) settingsView();
    });
  }
}

// ---------------------------------------------------------------------------
// The blancs loaded in the kiosk's printer (Settings tab, admins only)
// ---------------------------------------------------------------------------
// The kiosk's printer is loaded with pre-numbered blank policy forms (blancs).
// The starting and the ending number of that stack are typed here; the kiosk's
// own visit then gets the next blanc (the lowest one still in the stack) in its
// blanc-number box by itself, and every saved kiosk policy moves the stack one
// number forward (see src/blancStack.js and docs/blanc-stack.md). A worker's
// walk-in never touches the stack. The main process owns the real state
// (userData/blanc-stack.json); the localStorage mirror (common.js, getBlancStack)
// is what the form page reads synchronously when it loads.
function blancStackSettingsCard() {
  const card = el("section", null, { class: "settings-card" });
  card.appendChild(el("h3", t("settings.blancStack")));

  const stack = getBlancStack();
  const row = el("div", null, { class: "settings-row settings-blanc-row" });

  const startLabel = el("label", t("settings.blancStart"), {
    class: "settings-label",
  });
  const startInput = input("number", stack.start || "");
  startInput.classList.add("settings-input");
  startInput.min = "1";
  startInput.step = "1";
  startInput.id = "BlancStackStartInput";
  startLabel.setAttribute("for", startInput.id);

  const endLabel = el("label", t("settings.blancEnd"), {
    class: "settings-label",
  });
  const endInput = input("number", stack.end || "");
  endInput.classList.add("settings-input");
  endInput.min = "1";
  endInput.step = "1";
  endInput.id = "BlancStackEndInput";
  endLabel.setAttribute("for", endInput.id);

  const saveButton = el("button", t("save"), {
    class: "secondary small",
    type: "button",
  });
  const clearButton = el("button", t("clear"), {
    class: "secondary small",
    type: "button",
  });
  row.append(startLabel, startInput, endLabel, endInput, saveButton, clearButton);
  card.appendChild(row);

  const stateRow = el("div", null, { class: "settings-row settings-blanc-state" });
  const state = el("span", null, { class: "settings-state" });
  stateRow.appendChild(state);
  card.appendChild(stateRow);

  // What the form will offer next: the lowest number still in the stack, or a
  // clear "nothing loaded" / "used up" line so the worker knows to load a new
  // ream and type its numbers.
  const syncState = () => {
    const current = getBlancStack();
    const next = nextBlancNumber();
    if (!current.start || !current.end) {
      state.textContent = t("blancStack.none");
      state.classList.add("is-off");
      return;
    }
    if (!next) {
      state.textContent = fmt(t("blancStack.finished"), { e: String(current.end) });
      state.classList.add("is-off");
      return;
    }
    state.classList.remove("is-off");
    state.textContent = fmt(t("blancStack.next"), {
      n: String(next),
      left: String(current.end - next + 1),
      total: String(current.end - current.start + 1),
    });
  };
  syncState();

  // Save (or clear) the stack in the main process, then mirror its answer: main
  // normalizes the range and owns the pointer, so the card shows what main kept.
  const applyStack = async (start, end) => {
    if (!window.bridge || typeof window.bridge.BlancStackSet !== "function") {
      toast(t("blancStack.unavailable"), "error");
      return false;
    }
    let result = null;
    try {
      result = await window.bridge.BlancStackSet(start, end);
    } catch (err) {
      console.warn("[BlancStack] Could not save the blancs:", err);
      toast(t("serverError"), "error");
      return false;
    }
    if (!result || result.ok === false) {
      toast(
        String((result && result.error) || "") || t("blancStack.invalid"),
        "error"
      );
      return false;
    }
    setBlancStack(result);
    startInput.value = result.start || "";
    endInput.value = result.end || "";
    syncState();
    toast(
      t(start || end ? "blancStack.saved" : "blancStack.cleared"),
      "success"
    );
    return true;
  };

  saveButton.addEventListener("click", () => {
    void applyStack(Number(startInput.value), Number(endInput.value));
  });
  clearButton.addEventListener("click", () => {
    void applyStack(0, 0);
  });

  card.appendChild(el("p", t("settings.blancStackHint"), { class: "muted" }));
  return card;
}

// Keep the localStorage copy of the blanc stack in step with the main process
// (which owns the file and the pointer the kiosk's form advances): the form page
// reads the copy, so it is mirrored on every dashboard load - the stack belongs
// to the computer and its printer, not to an account, and the kiosk's visit is
// saved by an admin session's window.
async function syncBlancStack() {
  if (!window.bridge || typeof window.bridge.BlancStackGet !== "function") {
    return;
  }
  try {
    const state = await window.bridge.BlancStackGet();
    if (state && typeof state === "object") setBlancStack(state);
  } catch (err) {
    console.warn("[BlancStack] Could not read the blancs:", err);
  }
  if (typeof window.bridge.OnBlancStack === "function") {
    window.bridge.OnBlancStack((next) => {
      if (!next || typeof next !== "object") return;
      setBlancStack(next);
      if (activeNav && activeNav.load === settingsView) settingsView();
    });
  }
}

function renderHeader() {
  HeaderTitle.textContent = t("nav.dashboard");
  HeaderSub.textContent = `${username} · ${roleLabel(userRole)}`;
  Nav.replaceChildren();

  const defs = navDefs();
  defs.forEach((d) => {
    const btn = el("button", t(d.key), { class: "secondary nav-btn" });
    btn.addEventListener("click", () => {
      activeNav = d;
      btn.classList.add("active");
      Array.from(Nav.children).forEach((c) => {
        if (c !== btn) c.classList.remove("active");
      });
      pushPageStep({ kind: "tab", load: d.load });
      runLoader(d.load);
    });
    Nav.appendChild(btn);
  });
  // Keep the open view highlighted when only the navigation is redrawn (e.g.
  // after an admin flips the Diagnostics switch).
  if (activeNav) {
    const idx = defs.findIndex((d) => d.load === activeNav.load);
    if (idx !== -1 && Nav.children[idx]) {
      Nav.children[idx].classList.add("active");
    }
  }

  if (userRole === "1" || userRole === "2") {
    const addBtn = el("button", t("addInsurance"));
    addBtn.addEventListener("click", () => {
      if (bulinsScanPromptBusy || bulinsOpenedWalkIn) return;
      localStorage.removeItem("pendingScanFile");
      localStorage.removeItem("bulinsPrefill");
      localStorage.removeItem("bulinsVisitId");
      // This is a walk-in (or admin back-fill) insurance, not a
      // broker-requested one: make sure no leftover "pendingEmail" makes it
      // look like an email-sourced insurance.
      localStorage.removeItem("pendingEmail");
      // An auto-save left behind by a form that was closed (or an app that was
      // killed) belongs to the policy it was meant for, never to this one.
      localStorage.removeItem("autoSaveInsurance");
      // Same for a broker REQUEST left behind by a form that was closed, or by
      // the app being killed while one was open. AddInsurance gives a request
      // precedence over everything else, so a stale one would fill this form
      // with ANOTHER broker's details, price it at that broker's tariffs and
      // approve their request with this customer's policy.
      localStorage.removeItem("pendingRequest");
      // A new walk-in never inherits the previous walk-in's form draft.
      clearWalkInDraft();

      // Admins keep the in-app back-fill form. A worker gets the Bulins site in a
      // view over the dashboard, and the form that saves the policy opens when
      // that view closes.
      if (userRole === "1") {
        window.bridge.LoadNewPage("renderer/AdminInsurance/AdminInsurance.html");
        return;
      }

      if (
        bulinsWebFormEnabled() &&
        window.bridge &&
        typeof window.bridge.BulinsOpen === "function"
      ) {
        localStorage.removeItem("bulinsPrefill");
        localStorage.removeItem("pendingScanFile");
        // The walk-in form starts the Desktop PDF watcher when it loads, and it
        // loads after the portal closes: the moment is this click.
        try {
          localStorage.setItem("desktopPdfWatchSinceMs", String(Date.now()));
        } catch (err) {
          console.error("Failed to store the Desktop watch start time:", err);
        }
        void startWalkInBulins();
        return;
      }

      // The walk-in form starts the Desktop PDF watcher when it loads. This is
      // the moment the button was clicked, so PDFs downloaded right after the
      // click are picked up (and printed) by the watcher.
      try {
        localStorage.setItem("desktopPdfWatchSinceMs", String(Date.now()));
      } catch (err) {
        console.error("Failed to store the Desktop watch start time:", err);
      }

      window.bridge.LoadNewPage("renderer/AddInsurance/AddInsurance.html");
    });
    Nav.appendChild(addBtn);
    if (window.bridge?.ScansRecover) {
      window.bridge.ScansRecover(getUsername(), localStorage.getItem("branch") || "").then((records) => {
        if (!addBtn.isConnected) return;
        for (const scan of records) {
          const button = el("button", `${t("scans.recover")} ${scan.fields.PolicyNumber || scan.fields.CarNumber || ""}`);
          button.addEventListener("click", async () => {
            if (bulinsScanPromptBusy) return;
            bulinsScanPromptBusy = true;
            try { if (!await startScannedWalkIn(scan)) toast(t("scans.failed"), "error"); }
            finally { bulinsScanPromptBusy = false; }
          });
          Nav.appendChild(button);
        }
      }).catch((err) => console.warn("[Scans] Recovery unavailable:", err));
    }
  }
}

async function runLoader(load) {
  Content.replaceChildren(el("p", t("loading"), { class: "muted" }));
  try {
    await load();
  } catch (err) {
    const message = translateError(err && err.message ? err.message : "");
    Content.replaceChildren(
      el("p", `${t("errorPrefix")}: ${message}`, { class: "muted" })
    );
  }
}

// ---------------------------------------------------------------------------
// Annulled (admins): the annulments employees sent, waiting for a decision
//
// A worker's annulment is only a REQUEST (POST /insurances/:blanc/annul from a
// role-2 account): no tax and no fault are stored and nothing is refunded, so
// the policy keeps counting as a normal one. This tab gathers every such request
// until an admin decides, one card per insurance. The admin picks the tax and
// who is at fault and submits it; the server then stores both, refunds the
// price minus the tax through the policy's own channel, and - when the employee
// is at fault - writes the tax as a mistake on that employee's payroll (the
// Employees tab shows it under their card, described by the blanc number).
// ---------------------------------------------------------------------------
async function annulledView() {
  const [data, refundData] = await Promise.all([
    api("/admin/annulments"),
    api("/admin/refunds").catch(() => ({ refunds: [] })),
  ]);
  const list = (data && data.annulments) || [];
  const refunds = ((refundData && refundData.refunds) || []).filter((row) =>
    ["pending", "processing", "failed"].includes(String(row.status || "").toLowerCase())
  );
  const heading = annulledHeadingNode(list);

  if (!list.length && !refunds.length) {
    const empty = el("div", null, { class: "annulled-empty" });
    empty.appendChild(
      el("span", "✓", { class: "annulled-empty-icon", "aria-hidden": "true" })
    );
    empty.appendChild(el("h3", t("annulled.emptyTitle")));
    empty.appendChild(el("p", t("annulled.emptyHint"), { class: "muted" }));
    Content.replaceChildren(heading, empty);
    return;
  }

  const grid = el("div", null, { class: "annulled-grid" });
  list.forEach((row, index) => grid.appendChild(annulledCardNode(row, index)));
  const nodes = [heading];
  if (refunds.length) nodes.push(requestRefundsNodes(refunds));
  if (list.length) nodes.push(annulledStatNodes(list), grid);
  Content.replaceChildren(...nodes);
}

function annulledHeadingNode(list) {
  const box = el("div", null, { class: "annulled-heading" });
  const title = el("div", null, { class: "annulled-heading-title" });
  title.appendChild(el("h2", t("nav.annulled")));
  title.appendChild(el("p", t("annulled.hint"), { class: "muted" }));
  box.appendChild(title);

  const refresh = el("button", t("refresh"), {
    class: "secondary small",
    type: "button",
  });
  refresh.addEventListener("click", () => {
    annulledView().catch((err) => toast(err.message, "error"));
  });
  box.appendChild(refresh);

  if (list.length) {
    box.appendChild(
      el("span", String(list.length), {
        class: "annulled-heading-count",
        title: t("annulled.countHint"),
      })
    );
  }
  return box;
}

// The strip above the cards: how many requests wait and what they were sold
// for (per currency, like the insurance tables' total).
function annulledStatNodes(list) {
  const grid = el("div", null, { class: "stat-grid annulled-summary" });
  const card = (label, value, hint, modifier) => {
    const node = el("div", null, {
      class: `stat-card annulled-stat ${modifier || ""}`.trim(),
    });
    node.appendChild(el("h3", label));
    node.appendChild(el("p", value, { class: "big" }));
    node.appendChild(el("p", hint, { class: "muted annulled-stat-hint" }));
    grid.appendChild(node);
  };
  card(
    t("annulled.count"),
    String(list.length),
    t("annulled.countHint"),
    "annulled-stat-count"
  );

  const totals = new Map();
  for (const row of list) {
    const currency = String(row.CurrencyType || "EUR");
    totals.set(currency, (totals.get(currency) || 0) + Number(row.SalePrice || 0));
  }
  const priceText =
    Array.from(
      totals,
      ([currency, amount]) => `${money(amount)} ${currency}`
    ).join(" · ") || money(0);
  card(t("annulled.prices"), priceText, t("annulled.pricesHint"), "");
  return grid;
}

/**
 * Card-paid requests that have no insurance yet. This is deliberately a
 * separate block from policy annulments: approving here issues a FULL Stripe
 * refund to the customer and rewrites the broker's original payment to the
 * unreturned Stripe fee. It never touches a policy.
 */
function requestRefundsNodes(refunds) {
  const section = el("section", null, { class: "request-refunds" });
  const title = el("div", null, { class: "request-refunds-head" });
  title.appendChild(el("h3", t("refunds.heading")));
  title.appendChild(el("p", t("refunds.hint"), { class: "muted" }));
  section.appendChild(title);
  for (const row of refunds) {
    const status = String(row.status || "").toLowerCase();
    const card = el("article", null, {
      class: `request-refund-card is-${status}`,
    });
    card.appendChild(el("span", t("refunds.kind"), { class: "request-refund-kind" }));
    const amount = money(Number(row.payment && row.payment.amount) || 0);
    card.appendChild(
      el(
        "h4",
        fmt(t("refunds.request"), {
          id: String(row.requestId),
          amount,
          currency: String((row.payment && row.payment.currency) || "EUR"),
          broker: String(row.brokerName || ""),
        })
      )
    );
    const shortTime = (value) =>
      value ? String(value).slice(0, 16).replace("T", " ") : "-";
    card.appendChild(
      el(
        "p",
        fmt(t("refunds.dates"), {
          paid: shortTime(row.payment && row.payment.paidAt),
          asked: shortTime(row.requestedAt),
          by: String(row.requestedBy || ""),
        }),
        { class: "muted" }
      )
    );
    const reasonBox = el("div", null, { class: "request-refund-reason" });
    reasonBox.appendChild(el("strong", t("refunds.reason")));
    reasonBox.appendChild(el("p", String(row.reason || "")));
    card.appendChild(reasonBox);
    const faultDecision = select(
      [
        { label: t("annul.payer.worker"), value: "worker" },
        { label: t("annul.payer.broker"), value: "broker" },
        { label: t("annul.payer.client"), value: "client" },
        { label: t("annul.payer.none"), value: "none" },
      ],
      ["broker", "worker", "client", "none"].includes(
        String(row.proposedFault || row.decidedFault || "")
      )
        ? String(row.decidedFault || row.proposedFault)
        : "none"
    );
    const faultField = el("div", null, { class: "request-refund-fault" });
    faultField.appendChild(el("strong", t("annulled.fault")));
    faultField.appendChild(faultDecision);
    card.appendChild(faultField);
    if (status === "processing") {
      card.appendChild(el("p", t("refunds.processing"), { class: "request-refund-state" }));
    } else if (status === "failed") {
      card.appendChild(
        el(
          "p",
          fmt(t("refunds.failed"), { message: String(row.failure || "") }),
          { class: "request-refund-state is-error" }
        )
      );
    } else if (status === "pending") {
      const actions = el("div", null, { class: "request-refund-actions" });
      const reject = el("button", t("refunds.reject"), {
        class: "secondary small",
        type: "button",
      });
      const approve = el("button", t("refunds.approve"), {
        class: "danger small",
        type: "button",
      });
      const decide = async (action) => {
        approve.disabled = true;
        reject.disabled = true;
        try {
          await api(`/admin/refunds/${Number(row.requestId)}/${action}`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ fault: faultDecision.value || "none" }),
          });
          toast(
            t(action === "approve" ? "refunds.approved" : "refunds.rejected"),
            "success"
          );
          await annulledView();
        } catch (err) {
          console.error("Request refund decision failed:", err);
          approve.disabled = false;
          reject.disabled = false;
          toast((err && err.message) || t("refunds.failedToast"), "error");
        }
      };
      reject.addEventListener("click", () => void decide("reject"));
      approve.addEventListener("click", () => void decide("approve"));
      actions.appendChild(reject);
      actions.appendChild(approve);
      card.appendChild(actions);
    }
    section.appendChild(card);
  }
  return section;
}

// One policy waiting for a decision. The card carries its own form (who is at
// fault, the tax) so the admin decides without leaving the tab.
function annulledCardNode(row, index) {
  const card = el("article", null, { class: "annulled-card" });
  // A short stagger, so the grid settles in instead of snapping in at once.
  card.style.animationDelay = `${Math.min(index || 0, 11) * 45}ms`;
  const currency = String(row.CurrencyType || "EUR");
  const price = Number(row.SalePrice) || 0;

  // ---- who / which policy
  const head = el("div", null, { class: "annulled-card-head" });
  const blancBox = el("div", null, { class: "annulled-card-blanc-box" });
  blancBox.appendChild(
    el("span", t("add.blancNumber"), { class: "annulled-card-label" })
  );
  blancBox.appendChild(
    el("span", String(row.BlancNumber ?? ""), { class: "annulled-card-blanc" })
  );
  head.appendChild(blancBox);

  const ident = el("div", null, { class: "annulled-card-ident" });
  ident.appendChild(
    el("strong", String(row.Author || "—"), { class: "annulled-card-author" })
  );
  ident.appendChild(
    el(
      "span",
      [row.Branch, policyKindLabel(policyKindOf(row))].filter(Boolean).join(" · "),
      { class: "muted annulled-card-meta" }
    )
  );
  head.appendChild(ident);

  const sent = el(
    "span",
    `${formatDateOnly(row.AnnulRequestedAt)} · ${String(
      row.AnnulRequestedBy || "—"
    )}`,
    {
      class: "annulled-card-sent",
      title: t("annulled.requestedBy"),
    }
  );
  head.appendChild(sent);
  card.appendChild(head);

  // ---- the policy itself
  const facts = el("dl", null, { class: "annulled-facts" });
  const fact = (label, value) => {
    const pair = el("div", null, { class: "annulled-fact" });
    pair.appendChild(el("dt", label));
    pair.appendChild(el("dd", value === 0 || value ? String(value) : "—"));
    facts.appendChild(pair);
  };
  fact(t("add.policyNumber"), row.PolicyNumber);
  fact(t("add.carNumber"), row.CarNumber);
  fact(t("price"), `${money(price)} ${currency}`);
  fact(t("payment"), paymentLabel(row.PaymentType));
  fact(t("broker"), row.Broker || "");
  fact(
    t("add.duration"),
    isHollowPolicy(row) ? "" : insuranceDurationLabel(row.Duration)
  );
  fact(t("add.startDate"), formatDateOnly(row.StartDate));
  fact(t("created"), formatDateTime(row.CreationDate));
  card.appendChild(facts);

  // Why the annulment was asked for: the opening message of the broker's
  // card (GET /admin/annulments sends it as RequestReason). A request made
  // by an employee has no card, so there is nothing to print.
  const requestReason = String(row.RequestReason || "").trim();
  if (requestReason) {
    const reasonBox = el("div", null, { class: "annulled-reason" });
    reasonBox.appendChild(
      el("span", t("annulled.reason"), { class: "annulled-field-label" })
    );
    reasonBox.appendChild(el("p", requestReason, { class: "annulled-reason-text" }));
    if (row.RequestFault) {
      reasonBox.appendChild(
        el("p", `${t("annulled.fault")}: ${t(`annul.payer.${row.RequestFault}`)}`, {
          class: "annulled-reason-text annulled-proposed-fault",
        })
      );
    }
    card.appendChild(reasonBox);
  }

  // Every file associated with the policy: its original broker request photo,
  // the office's final PDFs, and the photos on any annulment card for it.
  const attachments = annulledAttachmentsNode(row);
  if (attachments) card.appendChild(attachments);

  card.appendChild(annulledDecisionNode(row, { price, currency }));
  return card;
}

// The policy's whole dossier on the card. GET /admin/annulments sends the
// current annulment card's photos as RequestDocuments and everything else
// associated with the insurance as InsuranceDocuments (the broker's photo from
// the original request, the office's final PDFs, their page pictures, and
// earlier/current annulment cards). Only metadata travels in the list; each
// file is downloaded when its thumbnail is drawn or when it is opened.
function annulledAttachmentsNode(row) {
  const documents = annulledDocumentsForCard(row);
  if (documents.length === 0) return null;

  const box = el("div", null, { class: "annulled-attachments" });
  box.appendChild(
    el("span", t("annulled.attachments"), { class: "annulled-field-label" })
  );
  box.appendChild(
    el("p", t("annulled.attachmentsHint"), {
      class: "annulled-attachments-hint muted",
    })
  );
  const grid = el("div", null, { class: "annulled-attachment-grid" });
  for (const document of documents) {
    grid.appendChild(annulledAttachmentNode(row, document));
  }
  box.appendChild(grid);
  return box;
}

// True for a stored PDF or its PDF counterpart. Both the MIME type and the
// delivered name are checked: older rows occasionally carry only the name.
function annulledIsPdfDocument(document) {
  const mime = String((document && document.mimeType) || "")
    .split(";")[0]
    .trim()
    .toLowerCase();
  return (
    mime === "application/pdf" ||
    /\.pdf$/i.test(String((document && document.filename) || "").trim())
  );
}

// The request/policy pair the files of one card come from. A document linked
// to the policy is read through the insurance endpoint; a document that only
// hangs off a broker request (an annulment card's photo, or an older insurance
// request whose photo was never back-linked) keeps using the request endpoint.
function annulledDocumentSource(row, document) {
  const policyBlanc = String((row && row.BlancNumber) ?? "").trim();
  const docBlanc = String(
    (document && (document.blancNumber ?? document.BlancNumber)) ?? ""
  ).trim();
  if (policyBlanc && docBlanc === policyBlanc) {
    return { kind: "insurance", blancNumber: policyBlanc };
  }
  const documentRequestId = Number(
    document && (document.requestId ?? document.RequestId)
  );
  if (Number.isInteger(documentRequestId) && documentRequestId > 0) {
    return { kind: "request", requestId: documentRequestId };
  }
  if (docBlanc) return { kind: "insurance", blancNumber: docBlanc };
  return null;
}

// The visible files of one card: the policy's dossier plus the current
// annulment card's photos, de-duplicated by document id. The server stores a
// final PDF both as the original file and as its rendered page pictures; when
// the original PDF is present its page renders are the same document, so the
// card shows the downloadable PDF instead of duplicate pictures. A picture
// that got a generated PDF counterpart is not hidden - the original photo and
// its PDF are both kept, so the admin can see exactly what was uploaded.
function annulledDocumentsForCard(row) {
  const documents = [];
  const seen = new Set();
  const add = (list) => {
    if (!Array.isArray(list)) return;
    for (const document of list) {
      if (!document) continue;
      const id = Number(document.id);
      if (Number.isInteger(id) && id > 0) {
        if (seen.has(id)) continue;
        seen.add(id);
      }
      documents.push(document);
    }
  };
  add(row && row.InsuranceDocuments);
  add(row && row.RequestDocuments);

  const originalPdfSources = new Set();
  for (const document of documents) {
    const direction = String((document && document.direction) || "").toLowerCase();
    if (direction !== "employee" || !annulledIsPdfDocument(document)) continue;
    const source = String(
      (document && (document.sourceName || document.filename)) || ""
    )
      .trim()
      .toLowerCase();
    if (source.endsWith(".pdf")) originalPdfSources.add(source);
  }
  return documents.filter((document) => {
    const direction = String((document && document.direction) || "").toLowerCase();
    if (direction !== "employee" || annulledIsPdfDocument(document)) return true;
    const source = String(
      (document && (document.sourceName || document.filename)) || ""
    )
      .trim()
      .toLowerCase();
    return !originalPdfSources.has(source);
  });
}

function annulledAttachmentNode(row, document) {
  const filename = String((document && document.filename) || "file");
  const isPdf = annulledIsPdfDocument(document);
  const source = annulledDocumentSource(row, document);
  const button = el("button", null, {
    class: `annulled-attachment${isPdf ? " is-pdf" : ""}`,
    type: "button",
    title: filename,
    "aria-label": `${t("annulled.attachmentOpen")}: ${filename}`,
  });
  const preview = el("span", null, { class: "annulled-attachment-preview" });
  button.appendChild(preview);
  button.appendChild(el("span", filename, { class: "annulled-attachment-name" }));

  // One copy of the bytes per attachment: opening it after the thumbnail was
  // drawn must not download the picture a second time.
  let file = null;
  const load = async (rawPdf) => {
    if (!source) throw new Error(t("serverError"));
    if (source.kind === "insurance") {
      return loadInsuranceDocumentFile(source.blancNumber, document, {
        pdf: rawPdf === true,
      });
    }
    return loadRequestDocumentFile(source.requestId, document);
  };
  const open = async () => {
    try {
      // A policy PDF is fetched as the real PDF (not its page picture) so the
      // admin can read every page, print it, or save/download the original.
      const loaded =
        file ||
        (await load(
          isPdf && source && source.kind === "insurance"
        ));
      file = loaded;
      await attachmentContextMenu(loaded);
    } catch (err) {
      toast((err && err.message) || t("serverError"), "error");
    }
  };
  button.addEventListener("click", () => void open());
  button.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    void open();
  });

  const mimeType = String((document && document.mimeType) || "").toLowerCase();
  if (mimeType.startsWith("image/")) {
    load(false)
      .then((loaded) => {
        file = loaded;
        preview.replaceChildren(
          el("img", null, {
            class: "annulled-attachment-image",
            alt: filename,
            src: `data:${loaded.mimeType || "image/jpeg"};base64,${loaded.base64}`,
          })
        );
      })
      .catch((err) => {
        // The file row keeps its name and still opens: a picture that could not
        // be drawn is not a reason to hide the attachment.
        console.error("Failed to load an annulment attachment:", err);
        button.classList.add("is-failed");
        preview.replaceChildren(
          el("span", t("annulled.attachmentFile"), {
            class: "annulled-attachment-file",
          })
        );
      });
  } else {
    preview.appendChild(
      el("span", isPdf ? "PDF" : t("annulled.attachmentFile"), {
        class: "annulled-attachment-file",
      })
    );
  }
  return button;
}

// The decision form of one card: who is at fault, the tax, what that means for
// the refund and the payroll, and the two actions (submit / refuse).
function annulledDecisionNode(row, info) {
  const wrap = el("div", null, { class: "annulled-decision" });
  const fields = el("div", null, { class: "annulled-decision-fields" });

  // Default fault: a broker policy was written by the broker, a walk-in by the
  // employee. Either can be changed (and "no fault" charges nothing).
  const faultChoices = [
    { label: t("annul.payer.worker"), value: "worker" },
    { label: t("annul.payer.broker"), value: "broker" },
    { label: t("annul.payer.none"), value: "none" },
  ];
  if (Number(row.CardFunded) === 1) {
    faultChoices.splice(2, 0, { label: t("annul.payer.client"), value: "client" });
  }
  const proposedFault = ["broker", "worker", "client", "none"].includes(
    String(row.RequestFault || "").toLowerCase()
  )
    ? String(row.RequestFault).toLowerCase()
    : "";
  const allowedDefault =
    proposedFault === "client" && Number(row.CardFunded) !== 1 ? "" : proposedFault;
  const fault = select(
    faultChoices,
    allowedDefault || (row.BrokerId ? "broker" : "worker")
  );
  const faultField = el("div", null, { class: "annulled-field" });
  faultField.appendChild(
    el("span", t("annulled.fault"), { class: "annulled-field-label" })
  );
  faultField.appendChild(fault);
  fields.appendChild(faultField);

  // The tax starts from the server's suggestion (1 not started yet / 9 in
  // effect) - the figure the annulment dialog pre-fills - but the box itself is
  // FREE: the admin types any non-negative amount, decimals included, with a
  // comma or a dot. A `type="number"` with min/step would refuse the decimal
  // comma of a Bulgarian keyboard and snap the typed digits to the step, so the
  // field is plain text with a decimal keypad hint and the typed figure is
  // checked when the decision is submitted (see parseFee).
  const tax = input("text", String(Number(row.SuggestedFee ?? 0)), "0.00");
  tax.inputMode = "decimal";
  tax.autocomplete = "off";
  tax.spellcheck = false;
  const taxField = el("div", null, {
    class: "annulled-field annulled-field-tax",
  });
  taxField.appendChild(
    el("span", t("annulled.tax"), { class: "annulled-field-label" })
  );
  const taxBox = el("div", null, { class: "annulled-tax-box" });
  taxBox.appendChild(tax);
  taxBox.appendChild(
    el("span", info.currency, { class: "annulled-tax-currency" })
  );
  taxField.appendChild(taxBox);
  taxField.appendChild(
    el("span", t("annulled.taxHint"), { class: "annulled-field-hint" })
  );
  fields.appendChild(taxField);
  wrap.appendChild(fields);

  const note = el("p", null, { class: "annulled-decision-note" });
  wrap.appendChild(note);

  const actions = el("div", null, { class: "annulled-actions" });
  const submitBtn = el("button", t("annulled.submit"), { type: "button" });
  const cancelBtn = el("button", t("annulled.cancel"), {
    class: "secondary",
    type: "button",
  });
  actions.appendChild(submitBtn);
  actions.appendChild(cancelBtn);
  wrap.appendChild(actions);

  // The tax the admin typed, as a number. An EMPTY box means "keep the
  // suggested tax" (clearing the field never stores 0 by accident), and text
  // that is not a non-negative number is reported instead of being silently
  // replaced - the box is free, so the check happens here. A trailing separator
  // ("12,") and a leading one (",5") are accepted, so a half-typed figure that
  // is already unambiguous is not refused.
  function parseFee(text) {
    const raw = String(text ?? "").trim().replace(",", ".");
    if (raw === "") return { fee: Number(row.SuggestedFee ?? 0) };
    if (!/^(\d+(\.\d*)?|\.\d+)$/.test(raw)) {
      return { error: t("annulFeeInvalid") };
    }
    const fee = Number(raw);
    if (!Number.isFinite(fee) || fee < 0) {
      return { error: t("annulFeeInvalid") };
    }
    return { fee };
  }

  // What the preview counts with: a no-fault annulment is always free, and a
  // half-typed / invalid figure falls back to the suggestion.
  function currentFee() {
    if (fault.value === "none") return 0;
    const parsed = parseFee(tax.value);
    return parsed.error ? Number(row.SuggestedFee ?? 0) : parsed.fee;
  }

  function refreshNote() {
    const fee = currentFee();
    // Only a broker-fault annulment keeps the tax back from the refund; an
    // employee-fault one docks it from the payroll and a no-fault one is free,
    // so both give the whole price back - the drawer/card balance never keeps
    // the tax. Mirrors annulmentRefund in the server's TierEndpoints.js.
    const refund =
      fault.value === "broker"
        ? Math.max(0, Math.round((info.price - fee) * 100) / 100)
        : info.price;
    const parts = [
      fmt(t("annulled.suggested"), {
        fee: `${money(Number(row.SuggestedFee ?? 0))} ${info.currency}`,
        state: row.InEffect ? t("annulled.inEffect") : t("annulled.notInEffect"),
      }),
      `${t("annulled.refund")}: ${money(refund)} ${info.currency}`,
    ];
    // Where the tax lands when the employee is at fault.
    if (fault.value === "worker") {
      const name = String(row.PayrollName || row.Author || "").trim();
      parts.push(
        row.PayrollEmployeeId
          ? fmt(t("annulled.mistakeNote"), { n: name })
          : fmt(t("annulled.mistakeNoPayroll"), { n: name || "—" })
      );
    }
    note.textContent = parts.join("  ·  ");
  }

  // A no-fault annulment is always free, so the box is locked and shows 0; the
  // figure the admin had typed is kept aside and comes back when another payer
  // is chosen. Nothing here rewrites what is being typed, so the field stays a
  // free number.
  let typedFee = String(tax.value ?? "");
  fault.addEventListener("change", () => {
    if (fault.value === "none") {
      typedFee = String(tax.value ?? "");
      tax.disabled = true;
      tax.value = "0";
    } else {
      tax.disabled = false;
      tax.value =
        typedFee === "" ? String(Number(row.SuggestedFee ?? 0)) : typedFee;
    }
    refreshNote();
  });
  tax.addEventListener("input", () => {
    typedFee = String(tax.value ?? "");
    refreshNote();
  });
  refreshNote();

  submitBtn.addEventListener("click", () => {
    const parsed = parseFee(fault.value === "none" ? "0" : tax.value);
    if (parsed.error) {
      toast(parsed.error, "error");
      return;
    }
    annulledDecide(row, {
      payer: fault.value,
      fee: parsed.fee,
      button: submitBtn,
    }).catch((err) => toast(err.message, "error"));
  });
  cancelBtn.addEventListener("click", () => {
    annulledRefuse(row).catch((err) => toast(err.message, "error"));
  });

  return wrap;
}

// Submit a decision: the server stores the tax and the fault, refunds the price
// minus the tax and writes the payroll mistake of an employee-fault annulment.
async function annulledDecide(row, decision) {
  const button = decision.button;
  const fee = Number(decision.fee);
  if (!Number.isFinite(fee) || fee < 0) {
    toast(t("annulFeeInvalid"), "error");
    return;
  }
  if (button) {
    button.disabled = true;
    button.textContent = t("annulled.submitting");
  }
  try {
    const data = await api(
      `/admin/annulments/${encodeURIComponent(row.BlancNumber)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          payer: decision.payer,
          fee,
          CreatedAt: localDateTimeNow(),
        }),
      }
    );
    const currency = String(row.CurrencyType || "EUR");
    // The answer names the payroll mistake the decision wrote, so the admin sees
    // where the tax went instead of having to open the Employees tab.
    if (data && data.mistake) {
      toast(
        fmt(t("annulled.decidedMistake"), {
          v: `${money(data.mistake.amount)} ${currency}`,
          n: String(row.PayrollName || row.Author || ""),
        }),
        "success"
      );
    } else {
      toast(t("annulled.decided"), "success");
    }
    await annulledView();
  } catch (err) {
    toast(err.message, "error");
    if (button) {
      button.disabled = false;
      button.textContent = t("annulled.submit");
    }
  }
}

// Refuse a request: nothing was refunded and no tax was stored, so the policy
// simply carries on.
async function annulledRefuse(row) {
  const confirmed = await appConfirm(
    fmt(t("annulled.cancelConfirm"), { b: String(row.BlancNumber ?? "") }),
    { danger: true, confirmLabel: t("annulled.cancel") }
  );
  if (!confirmed) return;
  await api(`/admin/annulments/${encodeURIComponent(row.BlancNumber)}`, {
    method: "DELETE",
  });
  toast(t("annulled.cancelled"), "success");
  await annulledView();
}

function syncLangButton() {
  if (!LangButton) return;
  LangButton.textContent = getLang() === "bg" ? "EN" : "BG";
}

// Show a one-time toast handed over by the previous page (e.g. AddInsurance
// after saving an email policy and redirecting back to the dashboard).
function showFlashToast() {
  let flash = null;
  try {
    const raw = localStorage.getItem("flashToast");
    localStorage.removeItem("flashToast");
    if (raw) flash = JSON.parse(raw);
  } catch {
    flash = null;
  }
  if (flash && flash.text) toast(flash.text, flash.type || "info");
}

async function init() {
  renderHeader();
  showFlashToast();
  setupEmailSocket();
  setupBulinsHandlers();
  setupScanHandlers();
  setupScanPoller();
  syncAutonomousMode();
  syncSkipPrinting();
  syncBlancStack();
  setupPresenceSocket();
  fetchUnreadEmails();
  initializeBrokerPricing();
  loadBrokerCodes();
  // The kinds (border / medical / civil) label the policy tables and the edit
  // dropdown; the fallback list covers the moment before the answer arrives.
  loadInsuranceKinds();
  loadEnabledBranches();

  // The dashboard (the role's first tab) is the root of the page walk: no back
  // click can go further back than it.
  const defs = navDefs();
  if (defs.length) resetPageWalk({ kind: "tab", load: defs[0].load });

  // The shift reminder's "Finish shift" button on the insurance form stores a
  // request to open Current cash and loads this page. Honor it instead of the
  // default first tab, then let the reminder add its dashboard-only shortcut.
  if (
    typeof consumeShiftReminderPendingView === "function" &&
    consumeShiftReminderPendingView() &&
    window.__openCurrentCash()
  ) {
    if (typeof refreshShiftReminder === "function") refreshShiftReminder();
    return;
  }

  if (defs.length) {
    activeNav = defs[0];
    const first = Nav.children[0];
    if (first) first.classList.add("active");
    await runLoader(defs[0].load);
  }
  // If the reminder is already on screen, re-render it now that the dashboard
  // hook exists so it offers the one-click "Finish shift" action.
  if (typeof refreshShiftReminder === "function") refreshShiftReminder();

  // A scan that was read while another form was open waits for this moment: the
  // worker is asked, never pulled into a form they did not ask for.
  void askPendingScans();
}

LogoutButton.addEventListener("click", () => {
  clearSession();
  window.bridge.LoadNewPage("renderer/LoginPage/index.html");
});

// Language toggle re-renders header + current view labels.
if (LangButton) {
  LangButton.addEventListener("click", () => {
    toggleLang();
    syncLangButton();
    renderHeader();
    renderPresence(presenceWorkers);
    if (activeNav) runLoader(activeNav.load);
  });
}
syncLangButton();

// Mouse side buttons (back / forward) drive the page walk above. In the page the
// buttons arrive as mouse events (button 3 = back, 4 = forward); the main
// process forwards the AppCommand flavour (and Alt+← / Alt+→) over the bridge.
// While this page owns the buttons the window stops Chromium's own history
// navigation - that one heads back to the login page.
let historyPressClosedCalendar = false;

function setupHistoryWalkButtons() {
  if (
    window.bridge &&
    typeof window.bridge.ClaimHistoryNavigation === "function"
  ) {
    window.bridge.ClaimHistoryNavigation(true);
  }
  if (window.bridge && typeof window.bridge.OnNavigateHistory === "function") {
    window.bridge.OnNavigateHistory((direction) => handleHistoryWalk(direction));
  }
  // A date picker calendar open over the page is a window to close first: the
  // press itself already dismisses it (dateField closes on an outside press),
  // so the release must not walk the page behind it back at the same time.
  window.addEventListener(
    "mousedown",
    (event) => {
      if (!historyButtonDirection(event.button)) return;
      // Chromium decides the history navigation on the release, but keeping the
      // press itself inert keeps the page under a side button click untouched.
      event.preventDefault();
      historyPressClosedCalendar =
        typeof document !== "undefined" &&
        Boolean(document.querySelector(".date-field-popup:not([hidden])"));
    },
    true
  );
  window.addEventListener(
    "mouseup",
    (event) => {
      const direction = historyButtonDirection(event.button);
      if (!direction) return;
      // Keeps Chromium from navigating its own history on the release.
      event.preventDefault();
      const closedCalendar = historyPressClosedCalendar;
      historyPressClosedCalendar = false;
      if (closedCalendar) return;
      handleHistoryWalk(direction);
    },
    true
  );
  // The click that follows the release must not be read as a page click (e.g.
  // activating whatever button the pointer happens to be over).
  window.addEventListener(
    "auxclick",
    (event) => {
      if (!historyButtonDirection(event.button)) return;
      event.preventDefault();
    },
    true
  );
}
setupHistoryWalkButtons();

init();
