"use strict";

// Node test for the line the server prints when it refuses an email
// (InsuranceServer/Mail/ProcessEmail.js).
//
// A skipped email leaves no card anywhere, and the message is left unread in
// Gmail, so before this the office could not tell "the sender is not registered"
// from "the mail never arrived" - the exact question that started this. Every
// skip now names the address, the subject and the reason.
//
// Run with:  node test/server/mailSkipLog.test.cjs   (or: npm test)

const fs = require("fs");
const vm = require("vm");
const { serverFile } = require("../serverPath.cjs");

const PROCESS_JS = serverFile("Mail", "ProcessEmail.js");
const quota = require(serverFile("Mail", "quota.js"));

const FROM = "Ayşe Sezgin <ayse@balkantravel.com.tr>";
const SUBJECT = "FA174354 OT 14/12/2026 ZA 3 MESECA";

// What the sender check answers, shared by every module instance below.
const verdict = {
  showable: true,
  reason: null,
  text: "",
};

/**
 * Load Mail/ProcessEmail.js with `brokerModule` standing in for
 * Mail/brokerSenders.js, and capture everything it writes.
 *
 * Two shapes are exercised: the current one (explainBrokerEmail + the plain
 * yes/no) and the older one (only shouldShowBrokerEmail, as other harnesses in
 * this folder stub it) - the skip must still work, with a generic reason.
 */
function loadProcessEmail(brokerModule) {
  const local = {
    warns: [],
    errors: [],
    added: [],
    ignored: [],
    pushed: [],
    readMarks: 0,
    stored: new Set(),
  };

  const store = {
    has: (account, id) => local.stored.has(id),
    // No card in this test is ever in a finished state (see Mail/mailStore.js).
    isFinished: () => false,
    isIgnored: () => false,
    markIgnored: (account, id) => local.ignored.push(id),
    add: (email) => {
      local.added.push(email);
      local.stored.add(email.messageId);
    },
    clearAnsweredForThread: () => {},
    touchReleased: () => {},
    markRead: async () => {
      local.readMarks += 1;
    },
  };

  const stubs = {
    "node:path": require("path"),
    "./walkParts.js": {
      selectAttachments: () => [],
      messageAttachments: () => [],
    },
    "./messageText.js": {
      headerValue: (headers, name) => {
        const found = (headers || []).find(
          (h) => String(h.name).toLowerCase() === String(name).toLowerCase()
        );
        return found ? found.value : "";
      },
      readMessageBody: () => ({ body: "Please issue the policy.", bag: {} }),
    },
    "../Users/websocket.js": {
      notifyUnreadEmail: (email) => local.pushed.push(email),
    },
    "./mailStore.js": store,
    "./quota.js": quota,
    "./brokerSenders.js": brokerModule,
    // The delivery policy (preview / size limits) is not under test here:
    // every attachment goes out unchanged.
    "./attachmentDelivery.js": {
      prepareAttachmentForClient: async (buffer, opts = {}) => ({
        ok: true,
        tooLarge: false,
        compressed: false,
        size: buffer.length,
        originalSize: buffer.length,
        mimeType: (opts && opts.mimeType) || "",
        buffer,
        preview: null,
      }),
    },
    // Mail/bounces.js is dependency-free, so the real one is used; a delivery
    // report would be handled before the broker gate, and the outbox is faked.
    "./bounces.js": require(serverFile("Mail", "bounces.js")),
    "./emailOutbox.js": {
      recordBounce: async () => ({ stopped: [], failed: null }),
      recordSent: async () => null,
    },
  };

  const mod = { exports: {} };
  const CTX = {
    console: {
      log: () => {},
      warn: (message) => local.warns.push(String(message)),
      error: (message) => local.errors.push(String(message)),
    },
    module: mod,
    exports: mod.exports,
    Buffer,
    process,
    Date,
  };
  CTX.require = (id) => {
    if (!Object.prototype.hasOwnProperty.call(stubs, id)) {
      throw new Error("unexpected require in ProcessEmail.js: " + id);
    }
    return stubs[id];
  };
  vm.createContext(CTX);
  vm.runInContext(fs.readFileSync(PROCESS_JS, "utf8"), CTX, {
    filename: "Mail/ProcessEmail.js",
  });
  return { ProcessEmail: mod.exports.ProcessEmail, local };
}

function fakeGmail(from) {
  return {
    users: {
      messages: {
        get: async () => ({
          data: {
            threadId: "thread-1",
            snippet: "",
            payload: {
              mimeType: "text/plain",
              headers: [
                { name: "From", value: from },
                { name: "Subject", value: SUBJECT },
              ],
            },
          },
        }),
      },
    },
  };
}

// --- tiny assert helpers -----------------------------------------------------
let passed = 0;
let failed = 0;
async function check(name, fn) {
  try {
    await fn();
    passed++;
    console.log("  PASS  " + name);
  } catch (err) {
    failed++;
    console.log("  FAIL  " + name + "  -> " + err.message);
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

function reset() {
  verdict.showable = true;
  verdict.reason = null;
  verdict.text = "";
  quota.reset();
  // Each check starts from an empty dashboard: the module instances keep their
  // own store and log between calls.
  for (const instance of [CURRENT, LEGACY]) {
    instance.local.warns.length = 0;
    instance.local.errors.length = 0;
    instance.local.added.length = 0;
    instance.local.ignored.length = 0;
    instance.local.pushed.length = 0;
    instance.local.readMarks = 0;
    instance.local.stored.clear();
  }
}

const CURRENT = loadProcessEmail({
  explainBrokerEmail: async () => ({ ...verdict }),
  shouldShowBrokerEmail: async () => verdict.showable,
});
const LEGACY = loadProcessEmail({
  // The older stub shape: no explainBrokerEmail at all.
  shouldShowBrokerEmail: async () => verdict.showable,
});

(async () => {
  console.log("a refused email is no longer silent");

  await check("a refused mail is not stored, not read-marked and logged", async () => {
    reset();
    verdict.showable = false;
    verdict.reason = "unknown-sender";
    verdict.text = `"ayse@balkantravel.com.tr" is not a registered broker address (broker_emails)`;

    const result = await CURRENT.ProcessEmail(fakeGmail(FROM), "m-skip", "Account1");

    eq(result, null, "no card");
    eq(CURRENT.local.added, [], "nothing stored");
    eq(CURRENT.local.pushed, [], "nothing broadcast");
    eq(CURRENT.local.readMarks, 0, "the office's mail is not marked read");
    eq(CURRENT.local.ignored, ["m-skip"], "remembered for the next sweep");
    eq(CURRENT.local.warns.length, 1, "exactly one line");

    const line = CURRENT.local.warns[0];
    ok(line.includes("ayse@balkantravel.com.tr"), "names the sender: " + line);
    ok(line.includes(SUBJECT), "names the subject: " + line);
    ok(line.includes("not a registered broker address"), "carries the reason: " + line);
    ok(line.includes("unread"), "says the mail was left unread: " + line);
  });

  await check("an allowed mail is stored as before and prints nothing", async () => {
    reset();
    verdict.showable = true;
    verdict.text = "Balkan Travel is allowed";

    const email = await CURRENT.ProcessEmail(fakeGmail(FROM), "m-ok", "Account1");

    ok(email, "the card is returned");
    eq(CURRENT.local.added.map((e) => e.messageId), ["m-ok"], "stored");
    eq(CURRENT.local.pushed.map((e) => e.messageId), ["m-ok"], "broadcast");
    eq(CURRENT.local.readMarks, 1, "and marked read");
    eq(CURRENT.local.warns, [], "no warning");
    eq(CURRENT.local.ignored, [], "not ignored");
  });

  await check("a legacy sender stub still skips, with a generic reason", async () => {
    reset();
    verdict.showable = false;

    const result = await LEGACY.ProcessEmail(fakeGmail(FROM), "m-legacy", "Account1");

    eq(result, null, "no card");
    eq(LEGACY.local.added, [], "nothing stored");
    eq(LEGACY.local.ignored, ["m-legacy"], "remembered");
    eq(LEGACY.local.warns.length, 1, "still one line");
    ok(
      LEGACY.local.warns[0].includes("no reason available"),
      "says the reason is unavailable: " + LEGACY.local.warns[0]
    );
  });

  await check("a legacy sender stub still stores an allowed mail", async () => {
    reset();
    verdict.showable = true;

    const email = await LEGACY.ProcessEmail(fakeGmail(FROM), "m-legacy-ok", "Account1");

    ok(email, "the card is returned");
    eq(LEGACY.local.added.map((e) => e.messageId), ["m-legacy-ok"], "stored");
    eq(LEGACY.local.warns, [], "no warning");
  });

  await check("two different skips produce two different lines", async () => {
    reset();
    verdict.showable = false;
    verdict.reason = "negative-balance";
    verdict.text = "Balkan Travel has a negative balance (-40) and negative balances are not allowed";
    await CURRENT.ProcessEmail(fakeGmail(FROM), "m-neg", "Account1");

    verdict.reason = "cut-off";
    verdict.text = "Balkan Travel is cut off";
    await CURRENT.ProcessEmail(fakeGmail("Other <other@broker.test>"), "m-cut", "Account1");

    eq(CURRENT.local.warns.length, 2, "one per message");
    ok(CURRENT.local.warns[0].includes("-40"), "the first names the balance");
    ok(CURRENT.local.warns[1].includes("cut off"), "the second names the cut-off");
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});

