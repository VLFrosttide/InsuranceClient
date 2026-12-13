"use strict";

// Node test for src/bulinsOwner.js - which desktop account the stored 12-hour
// Bulins login belongs to.
//
// Run with:  node test/client/bulinsOwner.test.cjs   (or: npm test)

const fs = require("fs");
const os = require("os");
const path = require("path");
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
    console.log("  FAIL  " + name + "  -> " + ((err && err.message) || err));
  }
}
function eq(actual, expected, label) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${label || "value"}: expected ${e}, got ${a}`);
}
function ok(cond, message) {
  if (!cond) throw new Error(message || "expected truthy");
}

function tempFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bulins-owner-"));
  const file = path.join(dir, "bulins-owner.json");
  return {
    file,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

(async () => {
  const { BULINS_OWNER_VERSION, normalizeOwner, BulinsOwnerStore } =
    await import(
      pathToFileURL(path.join(ROOT, "src", "bulinsOwner.js")).href
    );

  await check("an account name is trimmed and capped", () => {
    eq(normalizeOwner("  worker1  "), "worker1");
    eq(normalizeOwner(null), "");
    eq(normalizeOwner(undefined), "");
    eq(normalizeOwner("x".repeat(500)).length, 200);
  });

  await check("the first login adopts the account and writes no secret", () => {
    const { file, cleanup } = tempFile();
    try {
      const store = new BulinsOwnerStore({ file });
      eq(store.get(), null, "nothing remembered yet");
      const result = store.set("worker1");
      eq(result.changed, false, "a first login changes nothing");
      eq(result.owner, "worker1");
      eq(store.get(), "worker1");
      const raw = JSON.parse(fs.readFileSync(file, "utf8"));
      eq(raw.version, BULINS_OWNER_VERSION);
      eq(raw.user, "worker1");
    } finally {
      cleanup();
    }
  });

  await check("the same account keeps the stored login, whatever the case", () => {
    const { file, cleanup } = tempFile();
    try {
      const store = new BulinsOwnerStore({ file });
      store.set("Worker1");
      eq(store.set("worker1").changed, false, "same account, other case");
      eq(store.set(" WorkeR1 ").changed, false, "same account, spaced");
    } finally {
      cleanup();
    }
  });

  await check("a different account reports the change and its predecessor", () => {
    const { file, cleanup } = tempFile();
    try {
      const store = new BulinsOwnerStore({ file });
      store.set("worker1");
      const result = store.set("worker2");
      eq(result.changed, true, "a different account");
      eq(result.previous, "worker1");
      eq(store.get(), "worker2");

      // The remembered account survives a restart (a new store reads the file).
      const restarted = new BulinsOwnerStore({ file });
      eq(restarted.get(), "worker2");
      eq(restarted.set("worker1").changed, true, "and it can change back");
    } finally {
      cleanup();
    }
  });

  await check("an empty name never overwrites the remembered account", () => {
    const { file, cleanup } = tempFile();
    try {
      const store = new BulinsOwnerStore({ file });
      store.set("worker1");
      const result = store.set("   ");
      eq(result.changed, false);
      eq(store.get(), "worker1");
    } finally {
      cleanup();
    }
  });

  await check("a corrupt file means no account, never a crash", () => {
    const { file, cleanup } = tempFile();
    try {
      fs.writeFileSync(file, "{not json");
      const store = new BulinsOwnerStore({ file });
      eq(store.get(), null);
      eq(store.set("worker1").changed, false, "it adopts the account");
      eq(store.get(), "worker1");
    } finally {
      cleanup();
    }
  });

  await check("clear forgets the account", () => {
    const { file, cleanup } = tempFile();
    try {
      const store = new BulinsOwnerStore({ file });
      store.set("worker1");
      store.clear();
      ok(!fs.existsSync(file), "the file is gone");
      eq(store.get(), null);
    } finally {
      cleanup();
    }
  });

  console.log(`\nbulinsOwner: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
