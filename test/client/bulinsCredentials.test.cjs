"use strict";

// Node test for src/bulinsCredentials.js - the encrypted Bulins login store.
// Electron's safeStorage is replaced by a reversible fake here; the store's
// expiry, clearing and corrupt-file rules are what matter.
//
// Run with:  node test/client/bulinsCredentials.test.cjs   (or: npm test)

const fs = require("fs");
const os = require("os");
const path = require("path");
const { pathToFileURL } = require("url");

const ROOT = path.join(__dirname, "..", "..");
const HOUR = 60 * 60 * 1000;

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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bulins-cred-"));
  const file = path.join(dir, "bulins-credentials.json");
  return {
    file,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

(async () => {
  const {
    BULINS_LOGIN_TTL_MS,
    normalizeCredentials,
    isCredentialWindowOpen,
    credentialWindowEnd,
    BulinsCredentialStore,
  } = await import(
    pathToFileURL(path.join(ROOT, "src", "bulinsCredentials.js")).href
  );

  const seal = (text) => Buffer.from(text, "utf8").toString("base64");
  const unseal = (payload) => Buffer.from(payload, "base64").toString("utf8");

  await check("the login window is 12 hours", () => {
    eq(BULINS_LOGIN_TTL_MS, 12 * HOUR);
    const first = 1_800_000_000_000;
    eq(credentialWindowEnd(first), first + 12 * HOUR);
    ok(isCredentialWindowOpen(first, first));
    ok(isCredentialWindowOpen(first, first + 12 * HOUR - 1));
    ok(!isCredentialWindowOpen(first, first + 12 * HOUR));
    ok(!isCredentialWindowOpen(0, first));
  });

  await check("an empty or oversized pair is refused", () => {
    eq(normalizeCredentials("", "x"), null);
    eq(normalizeCredentials("u", ""), null);
    eq(normalizeCredentials(null, null), null);
    eq(normalizeCredentials(" u ", " p ").username, "u");
    // A password is never trimmed: a leading/trailing space may be part of it.
    eq(normalizeCredentials(" u ", " p ").password, " p ");
  });

  await check("a saved pair is encrypted and loads back", () => {
    const { file, cleanup } = tempFile();
    try {
      const store = new BulinsCredentialStore({ file, seal, unseal, now: () => 1000 });
      ok(store.save("user", "secret"), "saved");
      const raw = fs.readFileSync(file, "utf8");
      ok(!raw.includes("secret"), "the password is not in the clear");
      ok(!raw.includes("user"), "the username is not in the clear");
      const loaded = store.get();
      eq(loaded.username, "user");
      eq(loaded.password, "secret");
      eq(loaded.firstLoginAt, 1000);
      eq(store.firstLoginAt(), 1000);
    } finally {
      cleanup();
    }
  });

  await check("the window is not extended by a later read", () => {
    const { file, cleanup } = tempFile();
    try {
      const store = new BulinsCredentialStore({
        file,
        seal,
        unseal,
        now: () => 1000,
      });
      store.save("user", "secret");
      const later = new BulinsCredentialStore({
        file,
        seal,
        unseal,
        now: () => 1000 + 11 * HOUR,
      });
      eq(later.get().firstLoginAt, 1000, "the first login is kept");
    } finally {
      cleanup();
    }
  });

  await check("after 12 hours the encrypted pair is gone but the window start is kept", () => {
    const { file, cleanup } = tempFile();
    try {
      const first = 1000;
      const store = new BulinsCredentialStore({
        file,
        seal,
        unseal,
        now: () => first,
      });
      store.save("user", "secret");
      ok(fs.existsSync(file));
      const expired = new BulinsCredentialStore({
        file,
        seal,
        unseal,
        now: () => first + 12 * HOUR,
      });
      eq(expired.get(), null);
      const raw = JSON.parse(fs.readFileSync(file, "utf8"));
      eq(raw.payload, "", "no encrypted credentials remain");
      eq(raw.firstLoginAt, first, "the window start is kept as a tombstone");
      eq(raw.expired, true);
      const later = new BulinsCredentialStore({
        file,
        seal,
        unseal,
        now: () => first + 14 * HOUR,
      });
      eq(later.get(), null);
      eq(later.firstLoginAt(), first, "a later start still knows the window ended");
    } finally {
      cleanup();
    }
  });

  await check("a corrupt file is cleared, never trusted", () => {
    const { file, cleanup } = tempFile();
    try {
      fs.writeFileSync(file, "{not json");
      const store = new BulinsCredentialStore({ file, seal, unseal, now: () => 1 });
      eq(store.get(), null);
      ok(!fs.existsSync(file));
    } finally {
      cleanup();
    }
  });

  await check("a seal failure means the password is not stored", () => {
    const { file, cleanup } = tempFile();
    try {
      const store = new BulinsCredentialStore({
        file,
        seal: () => {
          throw new Error("no safeStorage");
        },
        unseal,
        now: () => 1,
      });
      eq(store.save("user", "secret"), false);
      ok(!fs.existsSync(file));
    } finally {
      cleanup();
    }
  });

  await check("clear removes the file at once", () => {
    const { file, cleanup } = tempFile();
    try {
      const store = new BulinsCredentialStore({ file, seal, unseal, now: () => 1 });
      store.save("user", "secret");
      store.clear();
      ok(!fs.existsSync(file));
      eq(store.get(), null);
    } finally {
      cleanup();
    }
  });

  await check("exists tells whether a stored login (or tombstone) is present", () => {
    const { file, cleanup } = tempFile();
    try {
      const store = new BulinsCredentialStore({ file, seal, unseal, now: () => 1 });
      eq(store.exists(), false, "nothing stored yet");
      store.save("user", "secret");
      eq(store.exists(), true, "the pair is on disk");
      store.clear();
      eq(store.exists(), false, "cleared");
    } finally {
      cleanup();
    }
  });

  console.log(`\nbulinsCredentials: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
