"use strict";

// Node test for the server-side attachment rendering
// (InsuranceServer/Mail/attachmentRender.js):
//   * page 1 of a PDF as a JPEG preview,
//   * the PDF / image compression used when an attachment is over 10 MB,
//   * the magic-byte detection (PDFs sent as application/octet-stream).
//
// The REAL server file is loaded (see test/serverPath.cjs); pdf-lib and the
// canvas come from the server's own node_modules to build the fixture files.
//
// Run with:  node test/server/pdfPreview.test.cjs   (or: npm test)

const { SERVER_DIR, serverFile } = require("../serverPath.cjs");

const render = require(serverFile("Mail", "attachmentRender.js"));
const pdfLib = require(require.resolve("pdf-lib", { paths: [SERVER_DIR] }));
const canvasLib = require(
  require.resolve("@napi-rs/canvas", { paths: [SERVER_DIR] })
);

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

/** A real PDF made with pdf-lib, entirely in memory. */
async function makePdf(pages = 1, text = "Certificate 12345") {
  const pdf = await pdfLib.PDFDocument.create();
  for (let i = 0; i < pages; i += 1) {
    const page = pdf.addPage([595, 842]);
    page.drawRectangle({
      x: 80,
      y: 600,
      width: 400,
      height: 160,
      color: pdfLib.rgb(0.2, 0.4, 0.8),
    });
    page.drawText(`${text} p${i + 1}`, { x: 80, y: 520, size: 26 });
  }
  return Buffer.from(await pdf.save());
}

function isJpeg(base64) {
  const bytes = Buffer.from(base64, "base64");
  ok(bytes.length > 1000, `jpeg too small: ${bytes.length}`);
  return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
}

console.log("attachment rendering: PDF preview, compression, magic bytes");

(async () => {
  await check("isPdfBuffer reads the magic bytes, not the mime type", () => {
    ok(render.isPdfBuffer(Buffer.from("%PDF-1.7\n...")), "plain header");
    ok(
      render.isPdfBuffer(Buffer.from("\ufeff\n%PDF-1.4\n...")),
      "header behind a preamble"
    );
    ok(!render.isPdfBuffer(Buffer.from("just text")), "text is not a PDF");
    ok(!render.isPdfBuffer(Buffer.alloc(0)), "empty is not a PDF");
  });

  await check("imageMimeOfBuffer recognises the common picture formats", () => {
    eq(
      render.imageMimeOfBuffer(
        Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0])
      ),
      "image/jpeg",
      "jpeg"
    );
    eq(
      render.imageMimeOfBuffer(
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])
      ),
      "image/png",
      "png"
    );
    eq(render.imageMimeOfBuffer(Buffer.from("plain text, no magic")), null, "text");
  });

  await check("page 1 of a PDF becomes a 200 DPI JPEG preview", async () => {
    const pdf = await makePdf(1);
    const preview = await render.renderPdfPreviewInProcess(pdf);
    ok(preview, "a preview is returned");
    eq(preview.mimeType, "image/jpeg", "mime type");
    eq(preview.pages, 1, "page count");
    ok(isJpeg(preview.base64), "JPEG magic bytes");
    // A4 = 595 x 842 pt at 200/72 = 1653 x 2339 px.
    ok(
      Math.abs(preview.width - 1653) <= 3 && Math.abs(preview.height - 2339) <= 3,
      `A4 at 200 DPI, got ${preview.width}x${preview.height}`
    );
  });

  await check("a multi-page PDF reports its page count and renders page 1", async () => {
    const pdf = await makePdf(3);
    const preview = await render.renderPdfPreviewInProcess(pdf);
    ok(preview, "a preview is returned");
    eq(preview.pages, 3, "page count");
    ok(isJpeg(preview.base64), "JPEG magic bytes");
  });

  await check("a lower dpi option renders a smaller picture", async () => {
    const pdf = await makePdf(1);
    const preview = await render.renderPdfPreviewInProcess(pdf, { dpi: 100 });
    ok(preview, "a preview is returned");
    ok(
      Math.abs(preview.width - 827) <= 3 && Math.abs(preview.height - 1170) <= 3,
      `A4 at 100 DPI, got ${preview.width}x${preview.height}`
    );
  });

  await check("not a PDF / corrupt PDF returns null instead of throwing", async () => {
    eq(await render.renderPdfPreviewInProcess(Buffer.from("hello")), null, "text");
    eq(
      await render.renderPdfPreviewInProcess(Buffer.from("%PDF-1.4\nnot really")),
      null,
      "corrupt"
    );
  });

  await check("a PDF is rebuilt from JPEG pages to fit the target", async () => {
    const pdf = await makePdf(1);
    const smaller = await render.compressPdfInProcess(pdf, {
      targetBytes: 200000,
    });
    ok(smaller, "a compressed PDF is returned");
    ok(smaller.slice(0, 5).toString() === "%PDF-", "still a PDF");
    ok(smaller.length < 200000, `under the target, got ${smaller.length}`);
    const reopened = await pdfLib.PDFDocument.load(smaller);
    eq(reopened.getPageCount(), 1, "page count kept");
  });

  await check("an unreachable target returns null (the caller sends the original)", async () => {
    const pdf = await makePdf(1);
    eq(
      await render.compressPdfInProcess(pdf, { targetBytes: 100 }),
      null,
      "too small a target"
    );
  });

  await check("compressAttachmentInProcess routes PDF and image bytes", async () => {
    const pdf = await makePdf(1);
    const byPdf = await render.compressAttachmentInProcess(pdf, {
      targetBytes: 200000,
    });
    ok(byPdf && byPdf.mimeType === "application/pdf", "PDF routed to the PDF path");
    ok(Buffer.isBuffer(byPdf.buffer), "bytes are a Buffer");

    // A real PNG picture, large in pixels.
    const canvas = canvasLib.createCanvas(2000, 1200);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, 2000, 1200);
    ctx.fillStyle = "#204080";
    ctx.fillRect(100, 100, 600, 400);
    const png = Buffer.from(await canvas.encode("png"));
    const byImage = await render.compressAttachmentInProcess(png, {
      targetBytes: 200000,
    });
    ok(byImage && byImage.mimeType === "image/jpeg", "image routed to the JPEG path");
    eq(byImage.buffer.slice(0, 3).toString("hex"), "ffd8ff", "JPEG magic bytes");
  });

  await check("plain text is not compressible here (null)", async () => {
    eq(
      await render.compressAttachmentInProcess(Buffer.from("a".repeat(2000)), {
        targetBytes: 100,
      }),
      null,
      "text"
    );
  });

  await check("the 0..1 quality knob is converted to the 0-100 canvas scale", () => {
    eq(render.jpegQualityPercent(0.8), 80, "0.8 -> 80");
    eq(render.jpegQualityPercent(0.42), 42, "0.42 -> 42");
    eq(render.jpegQualityPercent(0.01), 1, "0.01 -> 1 (the floor)");
    eq(render.jpegQualityPercent(1), 100, "1 -> 100");
    eq(render.jpegQualityPercent(2), 100, "out of range falls back to the best");
  });

  await check("a higher quality really produces a larger picture", async () => {
    // A 0..1 fraction passed straight to the canvas used to be clamped to 1 %,
    // so 0.42 and 0.9 produced the exact same bytes. They must differ now.
    const pdf = await makePdf(1);
    const low = await render.renderPdfPreviewInProcess(pdf, { quality: 0.42 });
    const high = await render.renderPdfPreviewInProcess(pdf, { quality: 0.9 });
    ok(low && high, "both previews rendered");
    const lowBytes = Buffer.from(low.base64, "base64").length;
    const highBytes = Buffer.from(high.base64, "base64").length;
    ok(
      highBytes > lowBytes,
      `quality 0.9 (${highBytes} B) must be larger than 0.42 (${lowBytes} B)`
    );
    ok(
      highBytes >= lowBytes * 1.15,
      `expected a clear difference, got ${lowBytes} B vs ${highBytes} B`
    );
  });

  await check("a stored picture is normalised: PNG becomes a capped JPEG, a phone JPEG is kept", async () => {
    const big = canvasLib.createCanvas(3000, 1200);
    const bctx = big.getContext("2d");
    bctx.fillStyle = "#ffffff";
    bctx.fillRect(0, 0, 3000, 1200);
    bctx.fillStyle = "#cc2222";
    bctx.fillRect(200, 200, 1500, 600);
    const png = Buffer.from(await big.encode("png"));
    const fromPng = await render.normalizePictureInProcess(png, { maxSide: 2400 });
    ok(fromPng, "a PNG is readable");
    eq(fromPng.mimeType, "image/jpeg", "PNG is stored as JPEG");
    eq(fromPng.changed, true, "the PNG was re-encoded");
    eq([fromPng.width, fromPng.height], [2400, 960], "longer side capped at 2400");
    eq(fromPng.buffer.slice(0, 3).toString("hex"), "ffd8ff", "JPEG magic bytes");

    const phone = canvasLib.createCanvas(1152, 2048);
    phone.getContext("2d").fillRect(0, 0, 50, 50);
    const phoneJpeg = Buffer.from(phone.toBuffer("image/jpeg", 80));
    const kept = await render.normalizePictureInProcess(phoneJpeg);
    ok(kept, "a phone JPEG is readable");
    eq(kept.changed, false, "kept as it arrived (no second lossy pass)");
    eq([kept.width, kept.height], [1152, 2048], "dimensions read");

    eq(
      await render.normalizePictureInProcess(Buffer.from("not a picture")),
      null,
      "text is not a picture"
    );
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();

