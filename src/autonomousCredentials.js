"use strict";
// The autonomous (kiosk) mode's own Bulins logins.
//
// The kiosk can keep SEVERAL Bulins logins (user + password), saved on this
// computer by the admin in the Settings tab or on the kiosk's own login screen.
// One of them is the ACTIVE login: the kiosk signs in to the Bulins site with
// it automatically on every visit - the first visit of the day included, when
// the portal's own session has lapsed - so nobody has to type a password at the
// kiosk while a login is saved.
//
// Unlike the worker's 12-hour login (src/bulinsCredentials.js) these pairs do
// NOT expire: they keep signing the kiosk in across app restarts and machine
// starts until the admin deletes them (or enters a new one on the kiosk's login
// screen when the portal refuses one). They are encrypted with Electron's
// safeStorage (Windows DPAPI); main.js passes the seal/unseal functions, so the
// store is tested with plain Node (test/client/autonomousMode.test.cjs).
//
// The file keeps only the sealed blob: { version: 2, payload }. The blob holds
// { accounts: [{ username, password }], active }. A version 1 file (the single
// login of older builds: { username, password } in the blob) is read as a list
// of one; the next save rewrites it as version 2.
import fs from "node:fs";

export const AUTONOMOUS_CREDENTIALS_FILE = "autonomous-credentials.json";
export const AUTONOMOUS_CREDENTIALS_VERSION = 2;
export const AUTONOMOUS_CREDENTIALS_VERSION_LEGACY = 1;
export const MAX_AUTONOMOUS_ACCOUNTS = 20;
const MAX_USERNAME = 200;
const MAX_PASSWORD = 500;

function clean(value, max) {
  return String(value == null ? "" : value).trim().slice(0, max);
}

// MySQL matches a username case-insensitively, so "Kiosk" and "kiosk" are one
// account here too.
function foldUser(value) {
  return clean(value, MAX_USERNAME).toLowerCase();
}

/** A usable pair, or null. Empty/oversized values are never stored. */
export function normalizeAutonomousCredentials(username, password) {
  const user = clean(username, MAX_USERNAME);
  const pass = String(password == null ? "" : password).slice(0, MAX_PASSWORD);
  if (!user || !pass) return null;
  return { username: user, password: pass };
}

/**
 * The stored list: usable pairs only, one entry per username (the first one
 * wins), capped, and an active name that is in the list (the first login
 * otherwise).
 */
export function normalizeAutonomousAccounts(accounts, active) {
  const list = [];
  const seen = new Set();
  for (const entry of Array.isArray(accounts) ? accounts : []) {
    if (list.length >= MAX_AUTONOMOUS_ACCOUNTS) break;
    const pair = normalizeAutonomousCredentials(
      entry && entry.username,
      entry && entry.password
    );
    if (!pair) continue;
    const key = foldUser(pair.username);
    if (seen.has(key)) continue;
    seen.add(key);
    list.push(pair);
  }
  const wanted = foldUser(active);
  const chosen =
    list.find((pair) => foldUser(pair.username) === wanted) || list[0] || null;
  return { accounts: list, active: chosen ? chosen.username : "" };
}

export class AutonomousCredentialStore {
  constructor({ file, seal, unseal }) {
    this.file = file;
    this.seal = typeof seal === "function" ? seal : null;
    this.unseal = typeof unseal === "function" ? unseal : null;
    this.accounts = [];
    this.active = "";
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
      const version = Number(raw.version);
      if (
        version !== AUTONOMOUS_CREDENTIALS_VERSION &&
        version !== AUTONOMOUS_CREDENTIALS_VERSION_LEGACY
      ) {
        return null;
      }
      return raw;
    } catch (err) {
      if (err && err.code !== "ENOENT" && !(err instanceof SyntaxError)) {
        console.error("[AutonomousCredentials] Could not read the stored login:", err);
      }
      return null;
    }
  }

  // Read and decrypt the file into memory once. A file that exists but cannot
  // be read, decrypted or understood is not trusted: it is removed so a corrupt
  // profile does not keep failing on every start.
  load() {
    if (this.loaded) return this.accounts.length > 0;
    this.loaded = true;
    this.accounts = [];
    this.active = "";
    const raw = this.read();
    if (!raw) {
      try {
        if (this.exists()) this.clear();
      } catch (err) {
        // Best effort.
      }
      return false;
    }
    if (!this.unseal || !raw.payload) {
      this.clear();
      return false;
    }
    let parsed;
    try {
      parsed = JSON.parse(this.unseal(String(raw.payload)));
    } catch (err) {
      console.error("[AutonomousCredentials] Could not decrypt the stored login:", err);
      this.clear();
      return false;
    }
    // Version 1 kept one pair in the blob; version 2 keeps the list.
    const legacy =
      Number(raw.version) === AUTONOMOUS_CREDENTIALS_VERSION_LEGACY ||
      !parsed ||
      !Array.isArray(parsed.accounts);
    const source = legacy
      ? { accounts: [parsed], active: parsed && parsed.username }
      : parsed;
    const next = normalizeAutonomousAccounts(
      source && source.accounts,
      source && source.active
    );
    if (!next.accounts.length) {
      this.clear();
      return false;
    }
    this.accounts = next.accounts;
    this.active = next.active;
    return true;
  }

  // Write the sealed list (temp + rename, like the other stores). False when
  // encryption is unavailable or the write fails - never plaintext.
  persist(accounts, active) {
    if (!this.seal) return false;
    let payload = "";
    try {
      payload = String(
        this.seal(
          JSON.stringify({
            accounts: accounts.map((pair) => ({
              username: pair.username,
              password: pair.password,
            })),
            active: String(active || ""),
          })
        )
      );
    } catch (err) {
      console.error(
        "[AutonomousCredentials] Could not encrypt the logins; they are not stored:",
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
    return true;
  }

  /** The saved usernames, in the order they were saved. */
  list() {
    this.load();
    return this.accounts.map((pair) => pair.username);
  }

  /** The username the kiosk signs in with ("" when nothing is saved). */
  activeUsername() {
    this.load();
    return this.active;
  }

  /**
   * The decrypted pair: the active login when no username is given, or the
   * named one. Null when absent / not decryptable.
   */
  get(username) {
    this.load();
    const wanted =
      username === undefined || username === null ? "" : foldUser(username);
    const pair = wanted
      ? this.accounts.find((entry) => foldUser(entry.username) === wanted)
      : this.accounts.find(
          (entry) => foldUser(entry.username) === foldUser(this.active)
        );
    return pair ? { username: pair.username, password: pair.password } : null;
  }

  /**
   * Store a pair (no expiry) and make it the active login. A username that is
   * already saved has its password replaced in place. `{ select: false }` keeps
   * the current active login.
   */
  save(username, password, options = {}) {
    const pair = normalizeAutonomousCredentials(username, password);
    if (!pair || !this.seal) return false;
    this.load();
    const accounts = this.accounts.map((entry) => ({ ...entry }));
    const index = accounts.findIndex(
      (entry) => foldUser(entry.username) === foldUser(pair.username)
    );
    if (index >= 0) {
      accounts[index] = pair;
    } else {
      if (accounts.length >= MAX_AUTONOMOUS_ACCOUNTS) return false;
      accounts.push(pair);
    }
    const keepActive = Boolean(options && options.select === false);
    const active = keepActive && this.active ? this.active : pair.username;
    if (!this.persist(accounts, active)) return false;
    this.accounts = accounts;
    this.active = active;
    this.loaded = true;
    return true;
  }

  /** Choose which saved login the kiosk signs in with. */
  select(username) {
    this.load();
    const wanted = foldUser(username);
    const pair = this.accounts.find((entry) => foldUser(entry.username) === wanted);
    if (!pair) return false;
    if (this.active === pair.username) return true;
    if (!this.persist(this.accounts, pair.username)) return false;
    this.active = pair.username;
    return true;
  }

  /**
   * Delete one saved login. When the active one is deleted the first remaining
   * login takes over; removing the last one removes the file.
   */
  remove(username) {
    this.load();
    const wanted = foldUser(username);
    const index = this.accounts.findIndex(
      (entry) => foldUser(entry.username) === wanted
    );
    if (index < 0) return false;
    const accounts = this.accounts
      .filter((_, i) => i !== index)
      .map((entry) => ({ ...entry }));
    if (!accounts.length) {
      this.clear();
      return true;
    }
    const active =
      foldUser(this.active) === wanted ? accounts[0].username : this.active;
    if (!this.persist(accounts, active)) return false;
    this.accounts = accounts;
    this.active = active;
    return true;
  }

  /** Forget every saved login at once. */
  clear() {
    this.accounts = [];
    this.active = "";
    this.loaded = true;
    try {
      fs.rmSync(this.file, { force: true });
    } catch (err) {
      console.error("[AutonomousCredentials] Could not remove the stored login:", err);
    }
  }
}
