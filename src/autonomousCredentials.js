"use strict";
// The autonomous (kiosk) mode's own Bulins login.
//
// Unlike the worker's 12-hour login (src/bulinsCredentials.js) this pair does
// NOT expire: the kiosk keeps signing in to the Bulins site with it across
// app restarts and machine starts until the admin deletes it in the Settings
// tab (or enters a new one on the kiosk's login screen when the portal refuses
// it). It is encrypted with Electron's safeStorage (Windows DPAPI); main.js
// passes the seal/unseal functions, so the store is tested with plain Node
// (test/client/autonomousMode.test.cjs).
import fs from "node:fs";

export const AUTONOMOUS_CREDENTIALS_FILE = "autonomous-credentials.json";
export const AUTONOMOUS_CREDENTIALS_VERSION = 1;
const MAX_USERNAME = 200;
const MAX_PASSWORD = 500;

function clean(value, max) {
  return String(value == null ? "" : value).trim().slice(0, max);
}

/** A usable pair, or null. Empty/oversized values are never stored. */
export function normalizeAutonomousCredentials(username, password) {
  const user = clean(username, MAX_USERNAME);
  const pass = String(password == null ? "" : password).slice(0, MAX_PASSWORD);
  if (!user || !pass) return null;
  return { username: user, password: pass };
}

export class AutonomousCredentialStore {
  constructor({ file, seal, unseal }) {
    this.file = file;
    this.seal = typeof seal === "function" ? seal : null;
    this.unseal = typeof unseal === "function" ? unseal : null;
    this.record = null;
    this.loaded = false;
  }

  exists() {
    try {
      return fs.existsSync(this.file);
    } catch (err) {
      return false;
    }
  }

  read() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, "utf8"));
      if (!raw || typeof raw !== "object") return null;
      if (Number(raw.version) !== AUTONOMOUS_CREDENTIALS_VERSION) return null;
      return raw;
    } catch (err) {
      if (err && err.code !== "ENOENT" && !(err instanceof SyntaxError)) {
        console.error("[AutonomousCredentials] Could not read the stored login:", err);
      }
      return null;
    }
  }

  /** The decrypted pair, or null when absent / corrupt / not decryptable. */
  get() {
    if (this.loaded) return this.record;
    this.loaded = true;
    const raw = this.read();
    if (!raw) {
      // A file that exists but cannot be read/parsed is not trusted: remove it
      // so a corrupt profile does not keep failing on every start.
      try {
        if (this.exists()) this.clear();
      } catch (err) {
        // Best effort.
      }
      return null;
    }
    if (!this.unseal || !raw.payload) {
      this.clear();
      return null;
    }
    let parsed;
    try {
      parsed = JSON.parse(this.unseal(String(raw.payload)));
    } catch (err) {
      console.error("[AutonomousCredentials] Could not decrypt the stored login:", err);
      this.clear();
      return null;
    }
    const pair = normalizeAutonomousCredentials(
      parsed && parsed.username,
      parsed && parsed.password
    );
    if (!pair) {
      this.clear();
      return null;
    }
    this.record = pair;
    return this.record;
  }

  /** Store a pair (no expiry). False when invalid or encryption is unavailable. */
  save(username, password) {
    const pair = normalizeAutonomousCredentials(username, password);
    if (!pair || !this.seal) return false;
    let payload = "";
    try {
      payload = String(
        this.seal(JSON.stringify({ username: pair.username, password: pair.password }))
      );
    } catch (err) {
      console.error(
        "[AutonomousCredentials] Could not encrypt the login; it is not stored:",
        err
      );
      return false;
    }
    if (!payload) return false;
    try {
      const tmp = `${this.file}.tmp`;
      fs.writeFileSync(
        tmp,
        JSON.stringify(
          { version: AUTONOMOUS_CREDENTIALS_VERSION, payload },
          null,
          2
        ),
        "utf8"
      );
      fs.renameSync(tmp, this.file);
    } catch (err) {
      console.error("[AutonomousCredentials] Could not save the login:", err);
      return false;
    }
    this.record = { ...pair };
    this.loaded = true;
    return true;
  }

  /** Forget the credentials at once (the Settings "delete" button). */
  clear() {
    this.record = null;
    this.loaded = true;
    try {
      fs.rmSync(this.file, { force: true });
    } catch (err) {
      console.error("[AutonomousCredentials] Could not remove the stored login:", err);
    }
  }
}
