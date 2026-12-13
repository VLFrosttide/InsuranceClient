"use strict";
// The Bulins login credentials are kept on this PC, encrypted with Electron's
// safeStorage (Windows DPAPI), so the portal can be opened again without the
// worker typing the password every time. The 12-hour window starts at the
// FIRST manual login; an automatic login never extends it, and when it ends
// the file is deleted and the worker has to enter the credentials anew.
//
// Free of Electron: the caller passes the seal/unseal functions (main.js wires
// them to safeStorage), so the store is tested with plain Node
// (test/client/bulinsCredentials.test.cjs).

import fs from "fs";

export const BULINS_CREDENTIALS_VERSION = 1;
export const BULINS_LOGIN_TTL_MS = 12 * 60 * 60 * 1000;
const MAX_USERNAME = 200;
const MAX_PASSWORD = 500;

function clean(value, max) {
  return String(value == null ? "" : value).trim().slice(0, max);
}

/** A usable pair, or null. Empty/oversized values are never stored. */
export function normalizeCredentials(username, password) {
  const user = clean(username, MAX_USERNAME);
  const pass = String(password == null ? "" : password).slice(0, MAX_PASSWORD);
  if (!user || !pass) return null;
  return { username: user, password: pass };
}

export function isCredentialWindowOpen(firstLoginAt, nowMs = Date.now()) {
  const first = Number(firstLoginAt);
  if (!Number.isFinite(first) || first <= 0) return false;
  return nowMs < first + BULINS_LOGIN_TTL_MS;
}

export function credentialWindowEnd(firstLoginAt) {
  const first = Number(firstLoginAt);
  return Number.isFinite(first) && first > 0 ? first + BULINS_LOGIN_TTL_MS : 0;
}

/**
 * The file stores only the start of the window in the clear; the username and
 * password live inside the sealed blob. A seal that throws (safeStorage not
 * available) means "do not store" - never plaintext.
 */
export class BulinsCredentialStore {
  constructor({ file, seal, unseal, now = () => Date.now() }) {
    this.file = file;
    this.seal = typeof seal === "function" ? seal : null;
    this.unseal = typeof unseal === "function" ? unseal : null;
    this.now = typeof now === "function" ? now : () => Date.now();
    this.record = null;
    this.loaded = false;
  }

  /**
   * Whether a stored-login file (or its non-secret expiry tombstone) exists.
   * Used when a different desktop account signs in: a file that no account can
   * be attributed to (written before the account was remembered) is cleared
   * rather than inherited.
   */
  exists() {
    try {
      return fs.existsSync(this.file);
    } catch (err) {
      return false;
    }
  }

  /** The start of the 12-hour window, read without decrypting the password. */
  firstLoginAt() {
    const raw = this.read();
    const first = Number(raw && raw.firstLoginAt);
    return Number.isFinite(first) && first > 0 ? first : 0;
  }

  read() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, "utf8"));
      if (!raw || typeof raw !== "object") return null;
      if (Number(raw.version) !== BULINS_CREDENTIALS_VERSION) return null;
      return raw;
    } catch (err) {
      // A half-written/corrupt file is not worth a console error: get() clears
      // it and the worker simply logs in again.
      if (err && err.code !== "ENOENT" && !(err instanceof SyntaxError)) {
        console.error("[BulinsCredentials] Could not read the stored login:", err);
      }
      return null;
    }
  }

  /** The decrypted record, or null when absent/expired/corrupt. */
  get() {
    if (this.record) {
      if (isCredentialWindowOpen(this.record.firstLoginAt, this.now())) {
        return this.record;
      }
      this.expire();
      return null;
    }
    if (this.loaded) return null;
    this.loaded = true;

    const raw = this.read();
    if (!raw) {
      // A file that exists but cannot be read/parsed is not trusted; remove it
      // so a corrupt profile does not keep failing on every start.
      try {
        if (fs.existsSync(this.file)) this.clear();
      } catch (err) {
        // Best effort.
      }
      return null;
    }
    const firstLoginAt = Number(raw.firstLoginAt);
    if (!isCredentialWindowOpen(firstLoginAt, this.now())) {
      this.expire();
      return null;
    }
    if (!this.unseal || !raw.payload) {
      // An expired tombstone has no payload and must stay: it tells the next
      // start that the 12-hour window is over, so a long-lived portal cookie
      // cannot quietly sign the worker back in.
      if (raw.expired === true) return null;
      this.clear();
      return null;
    }
    let parsed;
    try {
      parsed = JSON.parse(this.unseal(String(raw.payload)));
    } catch (err) {
      console.error("[BulinsCredentials] Could not decrypt the stored login:", err);
      this.clear();
      return null;
    }
    const pair = normalizeCredentials(parsed && parsed.username, parsed && parsed.password);
    if (!pair) {
      this.clear();
      return null;
    }
    this.record = { ...pair, firstLoginAt };
    return this.record;
  }

  /**
   * Store a new pair and start a new 12-hour window. Called only after a
   * successful manual login, never by the automatic one.
   */
  save(username, password) {
    const pair = normalizeCredentials(username, password);
    if (!pair || !this.seal) return false;
    const firstLoginAt = Number(this.now());
    let payload = "";
    try {
      payload = String(
        this.seal(JSON.stringify({ username: pair.username, password: pair.password }))
      );
    } catch (err) {
      console.error("[BulinsCredentials] Could not encrypt the login; it is not stored:", err);
      return false;
    }
    if (!payload) return false;
    try {
      fs.writeFileSync(
        this.file,
        JSON.stringify(
          {
            version: BULINS_CREDENTIALS_VERSION,
            firstLoginAt,
            payload,
          },
          null,
          2
        ),
        "utf8"
      );
    } catch (err) {
      console.error("[BulinsCredentials] Could not save the login:", err);
      return false;
    }
    this.record = { ...pair, firstLoginAt };
    this.loaded = true;
    return true;
  }

  /**
   * Remove the encrypted pair but KEEP the start of the window as a non-secret
   * tombstone. The next start can then tell "the 12 hours ended" from "this
   * profile never had a stored login" and refuse to revive a long-lived portal
   * cookie.
   */
  expire() {
    const raw = this.read();
    const first = Number(raw && raw.firstLoginAt);
    this.record = null;
    this.loaded = true;
    if (!Number.isFinite(first) || first <= 0) {
      this.clear();
      return;
    }
    try {
      fs.writeFileSync(
        this.file,
        JSON.stringify(
          {
            version: BULINS_CREDENTIALS_VERSION,
            firstLoginAt: first,
            payload: "",
            expired: true,
          },
          null,
          2
        ),
        "utf8"
      );
    } catch (err) {
      console.error("[BulinsCredentials] Could not write the expiry marker:", err);
    }
  }

  /** Forget the credentials at once (login failed, corrupt file, user reset). */
  clear() {
    this.record = null;
    this.loaded = true;
    try {
      fs.rmSync(this.file, { force: true });
    } catch (err) {
      console.error("[BulinsCredentials] Could not remove the stored login:", err);
    }
  }
}
