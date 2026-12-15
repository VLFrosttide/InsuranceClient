"use strict";

// Node test for the email card's Gmail conversation reader
// (InsuranceServer/Mail/threadHistory.js): every message is labelled as the
// client's or the employee's and ordered oldest first.
//
// Run with:  node test/server/emailThreadHistory.test.cjs   (or: npm test)

const { serverFile } = require("../serverPath.cjs");
const mailStore = require(serverFile("Mail", "mailStore.js"));
const {
  parseThreadMessages,
  loadAttachmentMessage,
} = require(serverFile("Mail", "threadHistory.js"));

let passed = 0;
let failed = 0;
async function check(name, fn) {
  try {
    await fn();
    passed++;
    console.log("  PASS  " + name);
  } catch (err) {
    failed++;
    console.log("  FAIL  " + name);
    console.log("        " + (err && err.message ? err.message : err));
  }
}
function eq(actual, expected, label) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${label}: expected ${e}, got ${a}`);
}
function ok(cond, label) {
  if (!cond) throw new Error(label || "expected truthy");
}

function b64url(text) {
  return Buffer.from(text, "utf8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

function gmailMessage(id, from, date, text, internalDate) {
  return {
    id,
    internalDate,
    payload: {
      mimeType: "text/plain",
      headers: [
        { name: "From", value: from },
        { name: "Date", value: date },
        { name: "Subject", value: "Re: Policy" },
      ],
      body: { data: b64url(text) },
    },
  };
}

console.log("Email conversation history (Gmail thread)");

function attachmentPart(filename, mimeType, size, attachmentId) {
  return {
    mimeType,
    filename,
    headers: [
      {
        name: "Content-Disposition",
        value: `attachment; filename="${filename}"`,
      },
    ],
    body: { attachmentId, size },
  };
}

function messageWithAttachment(id, attachment) {
  return {
    id,
    internalDate: 2000,
    payload: {
      mimeType: "multipart/mixed",
      headers: [
        { name: "From", value: "Broker <broker@example.com>" },
        { name: "Date", value: "Mon, 10 Nov 2026 10:00:00 +0200" },
        { name: "Subject", value: "Re: Policy" },
      ],
      parts: [
        {
          mimeType: "text/plain",
          filename: "",
          headers: [],
          body: { data: b64url("The talon is attached.") },
        },
        attachment,
      ],
    },
  };
}

(async () => {
  await check("client and employee messages are labelled and ordered", () => {
    const messages = parseThreadMessages(
      [
        gmailMessage(
          "m2",
          "Insurance Office <office@example.com>",
          "Mon, 10 Nov 2026 10:00:00 +0200",
          "Attached, thank you.",
          1762761600000
        ),
        gmailMessage(
          "m1",
          "Broker <broker@example.com>",
          "Mon, 10 Nov 2026 09:00:00 +0200",
          "Please issue the policy.",
          1762758000000
        ),
        gmailMessage(
          "m3",
          "Broker <broker@example.com>",
          "Mon, 10 Nov 2026 12:00:00 +0200",
          "Thanks, received.",
          1762768800000
        ),
      ],
      "Broker <broker@example.com>"
    );
    eq(
      messages.map((m) => m.id),
      ["m1", "m2", "m3"],
      "oldest first"
    );
    eq(
      messages.map((m) => m.direction),
      ["client", "employee", "client"],
      "directions"
    );
    eq(messages[0].text, "Please issue the policy.", "body text");
  });

  await check("the sender address is matched without the display name", () => {
    const messages = parseThreadMessages(
      [
        gmailMessage(
          "m1",
          "BROKER@example.com",
          "Mon, 10 Nov 2026 09:00:00 +0200",
          "Hi",
          1
        ),
      ],
      "Broker <broker@example.com>"
    );
    eq(messages[0].direction, "client", "case-insensitive address");
  });

  await check("a thread without messages yields an empty list", () => {
    eq(parseThreadMessages(undefined, "b@example.com"), [], "empty");
  });

  await check("attachments of a reply are listed with that message", () => {
    const messages = parseThreadMessages(
      [
        messageWithAttachment(
          "m2",
          attachmentPart("talon.pdf", "application/pdf", 2048, "gmail-att-1")
        ),
      ],
      "Broker <broker@example.com>"
    );
    eq(
      messages[0].attachments,
      [
        {
          id: "att-m2-0",
          filename: "talon.pdf",
          mimeType: "application/pdf",
          size: 2048,
        },
      ],
      "the file is pinned to the message carrying it"
    );
    ok(
      !Object.keys(messages[0].attachments[0]).includes("_src"),
      "the Gmail fetch id never goes to the client"
    );
    ok(
      messages[0]._attachmentCards[0]._src.attachmentId === "gmail-att-1",
      "the fetch id is kept server-side"
    );
    ok(
      !Object.keys(messages[0]).includes("_attachmentCards"),
      "the fetch cards are not serialized"
    );
  });

  await check("a message outside the store is read once from the right inbox", async () => {
    const payload = messageWithAttachment(
      "m9",
      attachmentPart("talon.pdf", "application/pdf", 4096, "gmail-att-9")
    ).payload;
    let calls = 0;
    const notFound = () => {
      calls += 1;
      const err = new Error("Not found");
      err.code = 404;
      throw err;
    };
    const gmailFor = (found) => ({
      users: {
        messages: {
          get: async ({ id }) => {
            if (!found || id !== "m9") return notFound();
            calls += 1;
            return { data: { threadId: "t9", payload } };
          },
        },
      },
    });
    mailStore.setGmail("Account2", gmailFor(false));
    mailStore.setGmail("Account3", gmailFor(true));

    const source = await loadAttachmentMessage("m9");
    ok(source, "the message was found");
    eq(source.account, "Account3", "in the inbox that holds it");
    eq(source.threadId, "t9", "the conversation it belongs to");
    eq(
      source.attachments.map((a) => a.id),
      ["att-m9-0"],
      "the same attachment id the conversation listed"
    );
    ok(
      source.attachments[0]._src.attachmentId === "gmail-att-9",
      "with its Gmail fetch info"
    );
    const afterFirst = calls;
    const again = await loadAttachmentMessage("m9");
    eq(again.attachments.map((a) => a.id), ["att-m9-0"], "cached");
    eq(calls, afterFirst, "no second Gmail read");
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
