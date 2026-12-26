"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const assert = require("node:assert/strict");
const { pathToFileURL } = require("node:url");

(async () => {
  const root = path.resolve(__dirname, "../../src");
  const { ScanLifecycle, scanIdentity, scanSignature } = await import(pathToFileURL(path.join(root, "scanLifecycle.js")));
  const { ScanWatcher } = await import(pathToFileURL(path.join(root, "scans.js")));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "scan-lifecycle-"));
  const file = path.join(dir, "scan.jpg");
  const state = path.join(dir, "state.json");
  const load = () => new ScanLifecycle(state, String, String);
  const identity = () => {
    const signature = scanSignature(fs.statSync(file));
    return { file, signature, id: scanIdentity(file, signature) };
  };
  const opened = [];
  const watcher = new ScanWatcher({
    dir, outFile: null, log: { log() {}, error() {} },
    ignore: (name, sig) => load().items.has(scanIdentity(name, sig)),
    recognize: async () => [{ texts: [{ text: "", lines: [] }] }],
    onScan: (entry) => opened.push(entry),
  });
  try {
    fs.writeFileSync(file, "original");
    const first = identity();
    load().remember(first, "dismissed");
    watcher.stopped = false;
    await watcher.process("scan.jpg");
    assert.equal(opened.length, 0);
    assert.equal(fs.readFileSync(file, "utf8"), "original");
    console.log("  PASS  cancelled file stays on disk and does not reopen after restart");
    fs.writeFileSync(file, "replacement");
    const second = identity();
    assert.notEqual(first.id, second.id);
    await watcher.process("scan.jpg", first.signature);
    assert.equal(opened.length, 0);
    await watcher.process("scan.jpg", second.signature);
    assert.equal(opened.length, 1);
    assert.equal(opened[0].unreadable, true);
    console.log("  PASS  stale OCR tasks cannot read a replacement as the original");
    load().remember(second, "issued", { username: "A", branch: "B", fields: { PolicyNumber: "12345678" } });
    assert.throws(() => load().remember(second, "dismissed"));
    assert.equal(load().recover("other", "B").length, 0);
    assert.equal(load().recover("A", "other").length, 0);
    assert.equal(load().recover("A", "B")[0].fields.PolicyNumber, "12345678");
    await watcher.process("scan.jpg");
    assert.equal(opened.length, 1);
    console.log("  PASS  issued work is recoverable only for its worker and branch, never reissued");
    load().remember(second, "queued");
    assert.equal(load().recover("A", "B").length, 0);
    load().remember(second, "cleanup");
    load().remember(second, "issued");
    assert.equal(load().items.get(second.id).state, "cleanup");
    console.log("  PASS  pending saves and cleanup are not offered as new work");
  } finally {
    watcher.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
})().catch((err) => { console.error(err); process.exitCode = 1; });