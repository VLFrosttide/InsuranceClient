"use strict";

// Node test for the daily document archive downloader (/src/documentArchive.js):
// after a shift is closed, the oldest documents are downloaded to a folder on
// the worker's PC, a manifest is written, and the server is told the run is
// complete; a failed download aborts the run so nothing is deleted.
//
// Runs the REAL module against a fake HTTP server and a real temp folder.
//
// Run with:  node test/client/documentArchive.test.cjs   (or: npm test)

const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { pathToFileURL } = require("url");

const ROOT = path.join(__dirname, "..", "..");

let passed = 0;
let failed = 0;
async function check(name, fn) {
  try {
    await fn();
    passed++;
    console.log("  PASS  " + name);
  } catch (err) {
    failed++;
    console.log("  FAIL  " + name + "  -> " + (err && err.message ? err.message : err));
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
function sha256(text) {
  return crypto.createHash("sha256").update(Buffer.from(text)).digest("hex");
}

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "insurance-archive-"));
}

function jsonRes(value) {
  return { ok: true, status: 200, text: async () => JSON.stringify(value) };
}

/** A fake archive API: one claimed batch, files served, complete/abort recorded. */
function fakeServer(files, options = {}) {
  const state = { claims: 0, completed: null, aborted: null, downloaded: [] };
  const fetchImpl = async (url, init = {}) => {
    const pathname = new URL(url).pathname;
    if (pathname.endsWith("/documents/archive/claim") && init.method === "POST") {
      state.claims += 1;
      if (state.claims > 1 || files.length === 0) {
        return jsonRes({ run: null, files: [], pending: false });
      }
      return jsonRes({
        run: { id: 7, claimedBy: "ivan", retentionDays: 7 },
        files: files.map(({ content, ...rest }) => rest),
        pending: false,
      });
    }
    let match = pathname.match(/\/documents\/archive\/(\d+)\/files\/(\d+)$/);
    if (match) {
      const id = Number(match[2]);
      const entry = files.find((file) => file.id === id);
      if (!entry || options.failId === id) {
        return { ok: false, status: options.failId === id ? 500 : 404, text: async () => "" };
      }
      state.downloaded.push(id);
      const bytes = Buffer.from(entry.content);
      return {
        ok: true,
        status: 200,
        arrayBuffer: async () =>
          bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
      };
    }
    match = pathname.match(/\/documents\/archive\/(\d+)\/complete$/);
    if (match) {
      const body = JSON.parse(init.body);
      state.completed = { runId: Number(match[1]), body };
      return jsonRes({
        ok: true,
        files: body.files.length,
        deleted: body.files.length,
        bytes: 0,
      });
    }
    match = pathname.match(/\/documents\/archive\/(\d+)\/abort$/);
    if (match) {
      state.aborted = Number(match[1]);
      return jsonRes({ ok: true });
    }
    return { ok: false, status: 404, text: async () => "" };
  };
  return { fetchImpl, state };
}

function fileEntry(id, relative, content) {
  const day = relative.split("/")[0];
  return {
    id,
    day,
    path: relative,
    filename: path.basename(relative).replace(/^\d+_/, ""),
    blancNumber: null,
    requestId: id,
    direction: "employee",
    mimeType: "application/pdf",
    bytes: Buffer.byteLength(content),
    page: 1,
    pages: 1,
    createdAt: `${day}T10:00:00.000Z`,
    content,
  };
}

console.log("document archive (client): download to the PC, manifest, completion, abort");

(async () => {
  const moduleUrl = pathToFileURL(path.join(ROOT, "src", "documentArchive.js")).href;
  const client = await import(moduleUrl);

  await check("the archive folder sits under Documents", () => {
    eq(
      client.defaultArchiveDir("C:/Users/ivan/Documents", "C:/fallback"),
      path.join("C:/Users/ivan/Documents", "Insurance Archives"),
      "documents folder"
    );
    eq(
      client.defaultArchiveDir("", "C:/fallback"),
      path.join("C:/fallback", "Insurance Archives"),
      "fallback folder"
    );
    eq(client.defaultArchiveDir("", ""), "", "nothing to use");
  });

  await check("without a session nothing is downloaded", async () => {
    const result = await client.runDocumentArchive({
      apiBase: "https://example.test",
      token: "",
      baseDir: tmpDir(),
    });
    eq(result.skipped, true, "skipped");
    eq(result.reason, "no-session", "reason");
  });

  await check("a batch is written to the PC, manifested and completed", async () => {
    const baseDir = tmpDir();
    const files = [
      fileEntry(1, "2026-12-17/204408/1_file-1.pdf", "one"),
      fileEntry(2, "2026-12-17/req-7/2_file-2.jpg", "two-two"),
    ];
    const { fetchImpl, state } = fakeServer(files);
    const result = await client.runDocumentArchive({
      apiBase: "https://example.test/",
      token: "t-123",
      baseDir,
      pcName: "OFFICE-PC",
      fetchImpl,
    });

    eq(result.files, 2, "two files");
    eq(result.bytes, 10, "their bytes");
    eq(result.folder, path.resolve(baseDir), "the folder is reported");
    eq(
      fs.readFileSync(path.join(baseDir, "2026-12-17", "204408", "1_file-1.pdf"), "utf8"),
      "one",
      "first file written"
    );
    eq(
      fs.readFileSync(path.join(baseDir, "2026-12-17", "req-7", "2_file-2.jpg"), "utf8"),
      "two-two",
      "second file written"
    );
    ok(!fs.existsSync(path.join(baseDir, "2026-12-17", "204408", "1_file-1.pdf.part")), "no .part left");

    const manifests = fs.readdirSync(path.join(baseDir, "manifests"));
    eq(manifests.length, 1, "one manifest");
    const manifest = JSON.parse(
      fs.readFileSync(path.join(baseDir, "manifests", manifests[0]), "utf8")
    );
    eq(manifest.runId, 7, "run id");
    eq(manifest.pc, "OFFICE-PC", "the PC is recorded");
    eq(manifest.files.length, 2, "every file is listed");
    eq(manifest.files[0].sha256, sha256("one"), "the hash of the bytes written");
    eq(manifest.files[1].sha256, sha256("two-two"), "second hash");

    ok(state.completed, "the run was completed");
    eq(state.completed.runId, 7, "completed run");
    eq(state.completed.body.location, path.resolve(baseDir), "location sent");
    eq(
      state.completed.body.files,
      [
        { id: 1, bytes: 3, sha256: sha256("one") },
        { id: 2, bytes: 7, sha256: sha256("two-two") },
      ],
      "the verification list"
    );
    eq(state.aborted, null, "nothing was aborted");
    eq(result.runs.length, 1, "one run in the summary");
  });

  await check("a failed download aborts the run and completes nothing", async () => {
    const baseDir = tmpDir();
    const files = [
      fileEntry(1, "2026-12-17/204408/1_file-1.pdf", "one"),
      fileEntry(2, "2026-12-17/204408/2_file-2.pdf", "two"),
    ];
    const { fetchImpl, state } = fakeServer(files, { failId: 2 });
    let error = null;
    try {
      await client.runDocumentArchive({
        apiBase: "https://example.test",
        token: "t-123",
        baseDir,
        fetchImpl,
      });
    } catch (err) {
      error = err;
    }
    ok(error, "the run failed");
    ok(/document 2/.test(error.message), "the failing document is named");
    eq(state.completed, null, "the server was never told it was complete");
    eq(state.aborted, 7, "the run was aborted instead");
  });

  await check("a manifest path that escapes the folder is refused", async () => {
    const root = tmpDir();
    const baseDir = path.join(root, "archive");
    const files = [fileEntry(1, "../../outside.txt", "nope")];
    // The path is used verbatim by the fake server; safeJoin must refuse it.
    files[0].path = "../outside.txt";
    const { fetchImpl, state } = fakeServer(files);
    let error = null;
    try {
      await client.runDocumentArchive({
        apiBase: "https://example.test",
        token: "t-123",
        baseDir,
        fetchImpl,
      });
    } catch (err) {
      error = err;
    }
    ok(error, "refused");
    ok(/escapes the folder/.test(error.message), "the reason is clear");
    ok(!fs.existsSync(path.join(root, "outside.txt")), "nothing was written outside");
    eq(state.aborted, 7, "the run was aborted");
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();

