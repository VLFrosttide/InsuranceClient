"use strict";

// Node test for renderer/requestMessages.js - the conversation, the unread mark
// and the file helpers of a broker request. Runs the REAL renderer files in a vm
// (requestInfo.js is loaded too, because the broker's opening message has to be
// cleaned of the [Broker info] block).
//
// Run with:  node test/client/requestMessages.test.cjs   (or: npm test)

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const RENDERER = path.join(__dirname, "..", "..", "renderer");
const CTX = { console };
vm.createContext(CTX);
for (const file of ["requestInfo.js", "requestMessages.js"]) {
  vm.runInContext(fs.readFileSync(path.join(RENDERER, file), "utf8"), CTX, {
    filename: file,
  });
}

const {
  requestMessageIsEmployee,
  requestMessageTime,
  requestOwnWords,
  requestConversationEntries,
  requestUnreadForOffice,
  requestBrokerMessageAt,
  requestBrokerMessageArrivedSince,
  requestNewestMessageAt,
  requestMessageSnippet,
  requestBrokerMessageText,
  requestClaimedByAnyone,
  requestDocumentIsImage,
  requestDocumentImageMime,
} = CTX;

let passed = 0;
let failed = 0;
function check(name, fn) {
  try {
    fn();
    passed++;
    console.log("  PASS  " + name);
  } catch (err) {
    failed++;
    console.log("  FAIL  " + name);
    console.log("        " + ((err && err.message) || err));
  }
}
function eq(actual, expected, label) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${label || "value"}: expected ${e}, got ${a}`);
}

const BODY = [
  "[Broker info]",
  "Client name: Иван Иванов",
  "Color: Черен",
  "",
  "Моля, издайте полицата.",
].join("\n");

check("only an employee message is the office's", () => {
  eq(requestMessageIsEmployee({ direction: "employee" }), true);
  eq(requestMessageIsEmployee({ direction: "client" }), false);
  eq(requestMessageIsEmployee({}), false);
  eq(requestMessageIsEmployee(null), false);
});

check("a timestamp is read as epoch ms, or 0", () => {

check("the opening message keeps only the broker's own words", () => {
  const opening = { direction: "client", text: BODY };
  eq(requestOwnWords(opening), "Моля, издайте полицата.");
  // A later message is already just what was typed.
  eq(
    requestOwnWords({ direction: "client", text: "Колата е сменена" }),
    "Колата е сменена"
  );
  // The office's text is never run through the broker's block parser.
  eq(
    requestOwnWords({ direction: "employee", text: "Client name: x" }),
    "Client name: x"
  );
});

check("the conversation is cleaned, ordered and skips empty messages", () => {
  const request = {
    messages: [
      { direction: "client", author: "broker1", at: "2026-12-06T09:00:00Z", text: BODY },
      { direction: "employee", author: "ivan", at: "2026-12-06T09:30:00Z", text: "Ще проверим." },
      { direction: "client", author: "broker1", at: "2026-12-06T10:00:00Z", text: "Благодаря!" },
      // A block with no words of its own is not a message.
      {
        direction: "client",
        author: "broker1",
        at: "2026-12-06T10:05:00Z",
        text: "[Broker info]\nColor: Бял",
      },
    ],
  };
  const entries = requestConversationEntries(request);
  eq(entries.map((entry) => entry.direction), ["client", "employee", "client"]);
  eq(entries.map((entry) => entry.text), [
    "Моля, издайте полицата.",
    "Ще проверим.",
    "Благодаря!",
  ]);
  eq(entries.map((entry) => entry.author), ["broker1", "ivan", "broker1"]);
  eq(requestConversationEntries({}), []);
  eq(requestConversationEntries(null), []);
});

check("only a message written after the request is unread", () => {
  // The request arrived at 09:00; the broker wrote again at 10:00.
  const brokerWrote = {
    createdAt: "2026-12-06T09:00:00Z",
    messages: [
      { direction: "client", at: "2026-12-06T09:00:00Z" },
      { direction: "client", at: "2026-12-06T10:00:00Z" },
    ],
    lastMessage: { direction: "client", at: "2026-12-06T10:00:00Z" },
    seenByOfficeAt: null,
  };
  eq(requestUnreadForOffice(brokerWrote), true, "a follow-up is announced");
  // Read after it arrived: nothing to announce.
  eq(
    requestUnreadForOffice({
      ...brokerWrote,
      seenByOfficeAt: "2026-12-06T10:05:00Z",
    }),
    false,
    "read after it arrived"
  );
  // Opened before the message arrived: still unread.
  eq(
    requestUnreadForOffice({
      ...brokerWrote,
      seenByOfficeAt: "2026-12-06T09:30:00Z",
    }),
    true,
    "opened before it arrived"
  );
  // The list endpoint may send no thread: the request's own timestamps decide.
  eq(
    requestUnreadForOffice({
      createdAt: "2026-12-06T09:00:00Z",
      lastMessage: { direction: "client", at: "2026-12-06T10:00:00Z" },
      seenByOfficeAt: null,
    }),
    true,
    "a follow-up timed against createdAt"
  );
  // A request that has just ARRIVED is not a new message: its own opening body
  // is the card, and the card keeps its plain request chip.
  eq(
    requestUnreadForOffice({
      createdAt: "2026-12-06T10:00:00Z",
      messages: [{ direction: "client", at: "2026-12-06T10:00:00Z" }],
      lastMessage: { direction: "client", at: "2026-12-06T10:00:00Z" },
      seenByOfficeAt: null,
    }),
    false,
    "a request that has just arrived"
  );
  // Same, when the list carries no thread at all.
  eq(
    requestUnreadForOffice({
      createdAt: "2026-12-06T10:00:00Z",
      lastMessage: { direction: "client", at: "2026-12-06T10:00:00Z" },
      seenByOfficeAt: null,
    }),
    false,
    "a request that has just arrived (no thread sent)"
  );
  // The office wrote last, so no broker message is waiting.
  eq(
    requestUnreadForOffice({
      createdAt: "2026-12-06T09:00:00Z",
      lastMessage: { direction: "employee", at: "2026-12-06T10:00:00Z" },
    }),
    false,
    "the office wrote last"
  );
  eq(requestUnreadForOffice({ lastMessage: null }), false);
  eq(requestUnreadForOffice(null), false);
});

  const at = "2026-12-06T10:00:00.000Z";
  eq(requestMessageTime(at), Date.parse(at));
  eq(requestMessageTime(1000), 1000);
  eq(requestMessageTime("not a date"), 0);
  eq(requestMessageTime(null), 0);

check("only the broker's newest words are timed as a message", () => {
  const office = {
    lastMessage: { direction: "employee", at: "2026-12-06T10:00:00Z" },
  };
  const broker = {
    lastMessage: { direction: "client", at: "2026-12-06T10:00:00Z" },
  };
  eq(requestBrokerMessageAt(broker), Date.parse("2026-12-06T10:00:00Z"));
  eq(requestBrokerMessageAt(office), 0);
  eq(requestBrokerMessageAt({ lastMessage: null }), 0);
});

check("a message is new only when the broker's words are newer", () => {
  const before = { lastMessage: { direction: "client", at: "2026-12-06T09:00:00Z" } };
  const after = { lastMessage: { direction: "client", at: "2026-12-06T10:00:00Z" } };
  eq(requestBrokerMessageArrivedSince(before, after), true);
  eq(requestBrokerMessageArrivedSince(after, after), false);
  eq(requestBrokerMessageArrivedSince(null, after), true);
  // The office's own answers are not announced: nobody needs telling.
  eq(
    requestBrokerMessageArrivedSince(
      { lastMessage: { direction: "employee", at: "2026-12-06T09:00:00Z" } },
      { lastMessage: { direction: "employee", at: "2026-12-06T10:00:00Z" } }
    ),
    false
  );
});

check("the newest message of the thread sets the clock", () => {
  eq(
    requestNewestMessageAt({
      messages: [
        { at: "2026-12-06T09:00:00Z" },
        { at: "2026-12-06T10:00:00Z" },
      ],
    }),
    Date.parse("2026-12-06T10:00:00Z")
  );
  // A payload without the thread falls back to its newest message.
  eq(
    requestNewestMessageAt({
      lastMessage: { direction: "client", at: "2026-12-06T10:00:00Z" },
    }),
    Date.parse("2026-12-06T10:00:00Z")
  );
  eq(requestNewestMessageAt({}), 0);
});

check("a preview is one short line", () => {
  eq(requestMessageSnippet("  Две \n\t думи  "), "Две думи");
  eq(requestMessageSnippet("", 10), "");
  eq(requestMessageSnippet(null), "");
  const long = "а".repeat(50);
  const cut = requestMessageSnippet(long, 20);
  eq(cut.length, 20);
  eq(cut.endsWith("…"), true);
  eq(requestMessageSnippet("кратко", 20), "кратко");
});

check("only the broker's newest words become a card note", () => {
  eq(
    requestBrokerMessageText({
      lastMessage: { direction: "client", text: "Има ли новини?" },
    }),
    "Има ли новини?"
  );
  eq(
    requestBrokerMessageText({
      lastMessage: { direction: "employee", text: "Готово е." },
    }),
    ""
  );
  eq(requestBrokerMessageText({ lastMessage: null }), "");
});

check("a request somebody is working on is parked, whoever holds it", () => {
  const now = Date.parse("2026-12-06T12:00:00Z");
  const live = { claimedBy: "office", claimExpiresAt: new Date(now + 60000).toISOString() };
  eq(requestClaimedByAnyone(live, now), true, "the office holds it");
  eq(
    requestClaimedByAnyone({ ...live, claimedBy: "broker" }, now),
    true,
    "the broker holds it"
  );
  // A lease that has run out is nobody: the card is queue work again.
  eq(
    requestClaimedByAnyone(
      { claimedBy: "office", claimExpiresAt: new Date(now - 1000).toISOString() },
      now
    ),
    false,
    "a lapsed lease"
  );
  eq(requestClaimedByAnyone({ claimedBy: null }, now), false, "nobody");
  eq(requestClaimedByAnyone({}, now), false, "no lease fields at all");
});

check("a picture is recognised by its type or by its name", () => {
  eq(requestDocumentIsImage({ mimeType: "image/png", filename: "a.png" }), true);
  // Some uploads arrive as octet-stream; the name is what is left to trust.
  eq(
    requestDocumentIsImage({
      mimeType: "application/octet-stream",
      filename: "SCAN.JPG",
    }),
    true
  );
  eq(
    requestDocumentIsImage({
      mimeType: "application/octet-stream",
      filename: "scan.jpeg",
    }),
    true
  );
  eq(
    requestDocumentIsImage({ mimeType: "application/pdf", filename: "p.pdf" }),
    false
  );
  eq(requestDocumentIsImage({ filename: "no-extension" }), false);
  eq(requestDocumentIsImage(null), false);
});

check("a picture's preview gets a usable mime type", () => {
  eq(requestDocumentImageMime({ mimeType: "image/webp" }), "image/webp");
  eq(
    requestDocumentImageMime({
      mimeType: "application/octet-stream",
      filename: "scan.JPEG",
    }),
    "image/jpeg"
  );
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exitCode = 1;

});
