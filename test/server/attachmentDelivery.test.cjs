"use strict";

// Node test for the attachment delivery policy
// (InsuranceServer/Mail/attachmentDelivery.js):
//
//   * up to the soft target (10 MB) a file goes out unchanged;
//   * between the soft target and the hard limit (30 MB) it is first compressed,
//     and the original goes if compression cannot get it under the target;
//   * above the hard limit the bytes are never sent (`ok:false, tooLarge:true`);
//   * a PDF also gets its first page as a JPEG preview, whatever its size.
//
// The limits are read from the environment when the module is loaded, so this
// test shrinks them to a few KB to exercise the same branches without
// allocating tens of megabytes.
//
// Run with:  node test/server/attachmentDelivery.test.cjs   (or: npm test)

const { SERVER_DIR, serverFile } = require("../serverPath.cjs");

const SOFT = 1024;
const HARD = 4096;
process.env.ATTACHMENT_SOFT_TARGET_BYTES = String(SOFT);
process.env.ATTACHMENT_HARD_LIMIT_BYTES = String(HARD);

const delivery = require(serverFile("Mail", "attachmentDelivery.js"));
const pdfLib = require(require.resolve("pdf-lib", { paths: [SERVER_DIR] }));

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

const PREVIEW = {
  mimeType: "image/jpeg",
  base64: Buffer.from("preview").toString("base64"),
  width: 1653,
  height: 2339,
  pages: 1,
};

console.log("attachment delivery: 10 MB soft target, 30 MB hard limit, PDF preview");

(async () => {
  await check("the limits come from the environment", () => {
    eq(delivery.SOFT_TARGET_BYTES, SOFT, "soft target");
    eq(delivery.HARD_LIMIT_BYTES, HARD, "hard limit");
  });

  await check("a file under the soft target goes out unchanged", async () => {
    const buffer = Buffer.alloc(300, 1);
    let compressCalls = 0;
    let previewCalls = 0;
    const result = await delivery.prepareAttachmentForClient(buffer, {
      mimeType: "application/pdf", // not actually a PDF: no %PDF- header
      compress: async () => {
        compressCalls += 1;
        return null;
      },
      renderPreview: async () => {
        previewCalls += 1;
        return PREVIEW;
      },
    });
    eq(result.ok, true, "ok");
    eq(result.compressed, false, "not compressed");
    eq(result.size, 300, "size");
    eq(result.originalSize, 300, "original size");
    eq(result.buffer, buffer, "same bytes");
    eq(result.preview, null, "no preview for non-PDF bytes");
    eq(compressCalls, 0, "compress not called");
    eq(previewCalls, 0, "preview not called");
  });

  await check("between soft target and hard limit: the smaller copy is sent", async () => {
    const buffer = Buffer.alloc(2048, 2);
    let seenTarget = 0;
    const smaller = Buffer.alloc(500, 9);
    const result = await delivery.prepareAttachmentForClient(buffer, {
      compress: async (_data, options) => {
        seenTarget = options.targetBytes;
        return { buffer: smaller, mimeType: "image/jpeg" };
      },
    });
    eq(seenTarget, SOFT, "compressed towards the soft target");
    eq(result.ok, true, "ok");
    eq(result.compressed, true, "compressed");
    eq(result.size, 500, "sent size");
    eq(result.originalSize, 2048, "original size");
    eq(result.mimeType, "image/jpeg", "compressed mime type");
    eq(result.buffer[0], 9, "the smaller copy's bytes");
  });

  await check("compression that reaches nothing keeps the original", async () => {
    const buffer = Buffer.alloc(2048, 3);
    const result = await delivery.prepareAttachmentForClient(buffer, {
      compress: async () => null,
    });
    eq(result.ok, true, "ok");
    eq(result.compressed, false, "not compressed");
    eq(result.size, 2048, "original size sent");
    eq(result.buffer, buffer, "original bytes");
  });

  await check("a 'compressed' copy that is not smaller is ignored", async () => {
    const buffer = Buffer.alloc(2048, 4);
    const result = await delivery.prepareAttachmentForClient(buffer, {
      compress: async () => ({ buffer: Buffer.alloc(3000, 5) }),
    });
    eq(result.compressed, false, "not compressed");
    eq(result.buffer, buffer, "original bytes");
  });

  await check("above the hard limit the bytes are never sent", async () => {
    const buffer = Buffer.alloc(HARD + 1, 6);
    let compressCalls = 0;
    const result = await delivery.prepareAttachmentForClient(buffer, {
      compress: async () => {
        compressCalls += 1;
        return { buffer: Buffer.alloc(10, 7) };
      },
    });
    eq(result.ok, false, "not ok");
    eq(result.tooLarge, true, "too large");
    eq(result.buffer, null, "no bytes");
    eq(result.originalSize, HARD + 1, "original size");
    eq(compressCalls, 0, "nothing is compressed above the limit");
  });

  await check("a PDF gets its preview, and a too-large PDF keeps it", async () => {
    const smallPdf = Buffer.concat([
      Buffer.from("%PDF-1.4\n"),
      Buffer.alloc(300, 0x20),
    ]);
    const small = await delivery.prepareAttachmentForClient(smallPdf, {
      mimeType: "application/pdf",
      renderPreview: async () => PREVIEW,
    });
    eq(small.ok, true, "small pdf ok");
    eq(small.preview, PREVIEW, "preview included");

    const bigPdf = Buffer.concat([
      Buffer.from("%PDF-1.4\n"),
      Buffer.alloc(HARD, 0x20),
    ]);
    const tooLarge = await delivery.prepareAttachmentForClient(bigPdf, {
      mimeType: "application/pdf",
      renderPreview: async () => PREVIEW,
    });
    eq(tooLarge.ok, false, "too large");
    eq(tooLarge.tooLarge, true, "flagged");
    eq(tooLarge.buffer, null, "no bytes");
    eq(tooLarge.preview, PREVIEW, "the preview is still there");
  });

  await check("a failing preview render never fails the attachment", async () => {
    const pdfBytes = Buffer.concat([
      Buffer.from("%PDF-1.4\n"),
      Buffer.alloc(200, 0x20),
    ]);
    const result = await delivery.prepareAttachmentForClient(pdfBytes, {
      renderPreview: async () => {
        throw new Error("boom");
      },
    });
    eq(result.ok, true, "ok");
    eq(result.preview, null, "no preview");
  });

  await check("prepareDocumentForClient adds the outcome and caches it", async () => {
    const document = {
      id: 4242,
      filename: "note.txt",
      mimeType: "text/plain",
      size: 5,
      base64: Buffer.from("hello").toString("base64"),
    };
    delivery.clearDocumentCache();
    const prepared = await delivery.prepareDocumentForClient(document);
    eq(prepared.ok, true, "ok");
    eq(prepared.compressed, false, "not compressed");
    eq(prepared.preview, null, "no preview");
    eq(prepared.base64, document.base64, "same bytes");
    eq(prepared.filename, "note.txt", "document fields kept");
    const again = await delivery.prepareDocumentForClient(document);
    eq(again.base64, prepared.base64, "cached answer");
  });

  await check("the worker thread renders a real PDF's preview", async () => {
    const pdf = await pdfLib.PDFDocument.create();
    const page = pdf.addPage([595, 842]);
    page.drawText("Worker preview", { x: 60, y: 700, size: 24 });
    const bytes = Buffer.from(await pdf.save());
    const preview = await delivery.renderPdfPreview(bytes);
    ok(preview, "a preview came back from the worker");
    eq(preview.mimeType, "image/jpeg", "mime type");
    ok(preview.width > 1000 && preview.height > 1000, "rendered at 200 DPI");
    eq(preview.pages, 1, "page count");
  });

  await check("pdfAsImage delivers the rendered page, never the PDF bytes", async () => {
    const pdfBytes = Buffer.concat([
      Buffer.from("%PDF-1.4\n"),
      Buffer.alloc(200, 0x20),
    ]);
    const picture = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
    const preview = { mimeType: "image/jpeg", base64: picture.toString("base64"), pages: 2 };
    const result = await delivery.prepareAttachmentForClient(pdfBytes, {
      mimeType: "application/pdf",
      pdfAsImage: true,
      renderPreview: async () => preview,
    });
    eq(result.ok, true, "ok");
    eq(result.rendered, true, "rendered flag");
    eq(result.mimeType, "image/jpeg", "delivered mime type");
    eq(result.size, picture.length, "sent size = the picture's size");
    eq(result.originalSize, pdfBytes.length, "original size kept");
    eq(result.buffer, picture, "the delivered bytes are the picture");
    eq(result.preview, null, "no duplicate preview beside the picture");
  });

  await check("a PDF that cannot be rendered fails (nothing else to send)", async () => {
    const pdfBytes = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(100, 0x20)]);
    const result = await delivery.prepareAttachmentForClient(pdfBytes, {
      mimeType: "application/pdf",
      pdfAsImage: true,
      renderPreview: async () => null,
    });
    eq(result.ok, false, "not ok");
    eq(result.failed, true, "failed flag");
    eq(result.buffer, null, "nothing to send");
    eq(result.rendered, false, "not rendered");
    ok(/render/i.test(result.error || ""), "an error message");
  });

  await check("a too-large PDF still shows its first page under pdfAsImage", async () => {
    const bigPdf = Buffer.concat([
      Buffer.from("%PDF-1.4\n"),
      Buffer.alloc(HARD, 0x20),
    ]);
    const preview = {
      mimeType: "image/jpeg",
      base64: Buffer.from([0xff, 0xd8, 0xff, 1]).toString("base64"),
      pages: 1,
    };
    const result = await delivery.prepareAttachmentForClient(bigPdf, {
      mimeType: "application/pdf",
      pdfAsImage: true,
      renderPreview: async () => preview,
    });
    eq(result.ok, false, "too large");
    eq(result.tooLarge, true, "flagged");
    eq(result.buffer, null, "no bytes");
    eq(result.preview, preview, "page 1 still shown");
  });

  await check("the office document endpoint delivers a PDF as its rendered picture", async () => {
    const pdf = await pdfLib.PDFDocument.create();
    const page = pdf.addPage([595, 842]);
    page.drawText("Rendered document", { x: 60, y: 700, size: 24 });
    const bytes = Buffer.from(await pdf.save());
    const document = {
      id: 777,
      filename: "scan.pdf",
      mimeType: "application/pdf",
      size: bytes.length,
      base64: bytes.toString("base64"),
    };
    delivery.clearDocumentCache();
    const prepared = await delivery.prepareDocumentForClient(document, {
      pdfAsImage: true,
    });
    eq(prepared.ok, true, "ok");
    eq(prepared.rendered, true, "rendered flag");
    eq(prepared.mimeType, "image/jpeg", "delivered as a picture");
    eq(prepared.preview, null, "no duplicate preview");
    const sent = Buffer.from(prepared.base64, "base64");
    eq(sent.slice(0, 3).toString("hex"), "ffd8ff", "JPEG magic bytes");
    ok(sent.slice(0, 5).toString() !== "%PDF-", "no PDF bytes sent");
    eq(prepared.filename, "scan.pdf", "the card keeps its own file name");

    // The broker-facing mode is unchanged: the PDF itself plus a preview.
    const forBroker = await delivery.prepareDocumentForClient(document);
    eq(forBroker.mimeType, "application/pdf", "broker gets the PDF");
    eq(forBroker.base64, document.base64, "the PDF bytes");
    ok(forBroker.preview && forBroker.preview.base64, "with its page-1 preview");
  });

  await check("a stored picture upload is normalised: a big PNG becomes a capped JPEG", async () => {
    const canvasLib = require(
      require.resolve("@napi-rs/canvas", { paths: [SERVER_DIR] })
    );
    const canvas = canvasLib.createCanvas(3000, 1200);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, 3000, 1200);
    ctx.fillStyle = "#123456";
    ctx.fillRect(100, 100, 800, 400);
    const png = Buffer.from(await canvas.encode("png"));

    const prepared = await delivery.prepareDocumentPictures([
      { filename: "scan.png", mimeType: "image/png", data: png },
    ]);
    eq(prepared.error, null, "no error");
    eq(prepared.documents.length, 1, "one stored document");
    const stored = prepared.documents[0];
    eq(stored.mimeType, "image/jpeg", "stored as JPEG");
    eq([stored.width, stored.height], [2400, 960], "longer side capped at 2400");
    ok(stored.data.length < png.length, "smaller than the PNG it arrived as");
    eq(stored.data.slice(0, 3).toString("hex"), "ffd8ff", "JPEG magic bytes");
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();

