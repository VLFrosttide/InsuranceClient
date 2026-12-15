"use strict";

// Node test for what an e-mail attachment's get_attachment reply carries
// (InsuranceServer/Mail/ProcessEmail.js getAttachment):
//
//   * the delivery policy's outcome is added: `preview` (PDF page 1 as a
//     picture), `compressed`, `sentSize`, `originalSize`;
//   * the prepared answer is cached on the attachment's `_src` (one render /
//     one compression per attachment);
//   * above the hard limit the reply is `ok:false, tooLarge:true` with the
//     preview kept (`base64:null`).
//
// The real ProcessEmail.js is loaded in a vm with the same stubs the other
// mail tests use; the delivery policy itself is faked so the reply shape is
// what is under test here (Mail/attachmentDelivery.js has its own test).
//
// Run with:  node test/server/attachmentPreview.test.cjs   (or: npm test)

const fs = require("fs");
const vm = require("vm");
const { serverFile } = require("../serverPath.cjs");

const PROCESS_JS = serverFile("Mail", "ProcessEmail.js");
const quota = require(serverFile("Mail", "quota.js"));

const PDF_BYTES = Buffer.concat([
  Buffer.from("%PDF-1.4\n"),
  Buffer.alloc(200, 0x20),
]);
const PREVIEW = {
  mimeType: "image/jpeg",
  base64: Buffer.from("jpeg-preview").toString("base64"),
  width: 1653,
  height: 2339,
  pages: 2,
};

const state = {
  deliveryCalls: [],
  deliveryResult: null,
  gmailData: PDF_BYTES,
};

const gmail = {
  users: {
    messages: {
      attachments: {
        get: async () => ({
          data: {
            data: state.gmailData
              .toString("base64")
              .replace(/\+/g, "-")
              .replace(/\//g, "_"),
          },
        }),
      },
    },
  },
};

const STUBS = {
  "node:path": require("path"),
  "./walkParts.js": {
    selectAttachments: () => [],
    messageAttachments: () => [],
  },
  "./messageText.js": {
    headerValue: () => "",
    readMessageBody: () => ({ body: "", bag: {} }),
  },
  "../Users/websocket.js": { notifyUnreadEmail: () => {} },
  "./mailStore.js": { getGmail: () => gmail },
  "./quota.js": quota,
  "./brokerSenders.js": { shouldShowBrokerEmail: async () => true },
  "./bounces.js": require(serverFile("Mail", "bounces.js")),
  "./emailOutbox.js": {
    recordBounce: async () => ({ stopped: [], failed: null }),
    recordSent: async () => null,
  },
  "./attachmentDelivery.js": {
    prepareAttachmentForClient: async (buffer, options) => {
      state.deliveryCalls.push({ length: buffer.length, options });
      return state.deliveryResult;
    },
  },
};

const mod = { exports: {} };
const CTX = { console, module: mod, exports: mod.exports, Buffer, process, Date };
CTX.require = (id) => {
  if (!Object.prototype.hasOwnProperty.call(STUBS, id)) {
    throw new Error("unexpected require in ProcessEmail.js: " + id);
  }
  return STUBS[id];
};
vm.createContext(CTX);
vm.runInContext(fs.readFileSync(PROCESS_JS, "utf8"), CTX, {
  filename: "Mail/ProcessEmail.js",
});
const { getAttachment } = mod.exports;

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

function makeEmail(id = "att-m1-0") {
  const card = {
    id,
    filename: "scan.pdf",
    mimeType: "application/pdf",
    size: PDF_BYTES.length,
  };
  Object.defineProperty(card, "_src", {
    value: { attachmentId: "gmail-att-1", inlineData: null, data: null },
    enumerable: false,
    writable: true,
  });
  return {
    email: { account: "office@example.com", messageId: "m1", attachments: [card] },
    card,
  };
}

console.log("email attachment replies: rendered PDF, compression, too-large");

(async () => {
  await check("a delivered PDF reply carries its rendered picture, not the PDF", async () => {
    const { email } = makeEmail();
    state.deliveryCalls = [];
    const picture = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
    state.deliveryResult = {
      ok: true,
      tooLarge: false,
      failed: false,
      rendered: true,
      compressed: false,
      size: picture.length,
      originalSize: PDF_BYTES.length,
      mimeType: "image/jpeg",
      buffer: picture,
      preview: null,
    };
    const result = await getAttachment(email, "att-m1-0");
    ok(result, "a result");
    eq(result.base64, picture.toString("base64"), "the rendered picture's bytes");
    eq(result.mimeType, "image/jpeg", "delivered as a picture");
    eq(result.rendered, true, "rendered flag");
    eq(result.sentSize, picture.length, "sent size");
    eq(result.size, PDF_BYTES.length, "original size");
    eq(result.originalSize, PDF_BYTES.length, "original size again");
    eq(result.preview, null, "no duplicate preview beside the picture");
    eq(state.deliveryCalls.length, 1, "the delivery policy ran once");
    eq(state.deliveryCalls[0].length, PDF_BYTES.length, "it saw the original bytes");
    eq(state.deliveryCalls[0].options.filename, "scan.pdf", "filename passed");
    eq(state.deliveryCalls[0].options.pdfAsImage, true, "PDFs are delivered as images");
  });

  await check("a PDF that could not be rendered is refused as permanent", async () => {
    const { email } = makeEmail();
    state.deliveryCalls = [];
    state.deliveryResult = {
      ok: false,
      tooLarge: false,
      failed: true,
      rendered: false,
      compressed: false,
      size: PDF_BYTES.length,
      originalSize: PDF_BYTES.length,
      mimeType: "application/pdf",
      buffer: null,
      preview: null,
      error: "Could not render the PDF",
    };
    const result = await getAttachment(email, "att-m1-0");
    ok(result, "a result");
    eq(result.ok, false, "not ok");
    eq(result.failed, true, "failed flag");
    eq(result.base64, null, "nothing to send");
    ok(/render/i.test(result.error || ""), "the reason");
  });

  await check("the prepared answer is cached per attachment", async () => {
    const { email } = makeEmail();
    state.deliveryCalls = [];
    const picture = Buffer.from([0xff, 0xd8, 0xff, 9, 9]);
    state.deliveryResult = {
      ok: true,
      tooLarge: false,
      failed: false,
      rendered: true,
      compressed: false,
      size: picture.length,
      originalSize: PDF_BYTES.length,
      mimeType: "image/jpeg",
      buffer: picture,
      preview: null,
    };
    const first = await getAttachment(email, "att-m1-0");
    const second = await getAttachment(email, "att-m1-0");
    eq(state.deliveryCalls.length, 1, "delivered once, not twice");
    eq(second.base64, first.base64, "same bytes");
  });

  await check("a too-large attachment is refused but keeps its preview", async () => {
    const { email } = makeEmail();
    state.deliveryCalls = [];
    state.deliveryResult = {
      ok: false,
      tooLarge: true,
      compressed: false,
      size: PDF_BYTES.length,
      originalSize: PDF_BYTES.length,
      mimeType: "application/pdf",
      buffer: null,
      preview: PREVIEW,
    };
    const result = await getAttachment(email, "att-m1-0");
    ok(result, "a result");
    eq(result.ok, false, "not ok");
    eq(result.tooLarge, true, "too large flag");
    eq(result.base64, null, "no bytes sent");
    eq(result.preview, PREVIEW, "the preview is still there");
    // How the websocket handler composes the reply: `ok: true` then the result.
    const wire = { type: "get_attachment", ok: true, ...result };
    eq(wire.ok, false, "the send overrides ok:true");
    eq(wire.tooLarge, true, "and carries the flag");
  });

  await check("an unknown attachment id returns null", async () => {
    const { email } = makeEmail();
    eq(await getAttachment(email, "att-nope"), null, "null");
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();

