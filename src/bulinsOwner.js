"use strict";
// Which DESKTOP ACCOUNT the stored 12-hour Bulins login belongs to.
//
// The encrypted Bulins pair (./bulinsCredentials.js) and the portal's persistent
// cookies live in the PC's app profile, not in an account. When one worker logs
// out of the app and another logs in on the same PC, the second one must not
// inherit the first one's Bulins login: the controller clears the pair and the
// portal cookies (see BulinsController.bindClientUser).
//
// The account name is not a secret (it is already the app's own login name), so
// it is kept in the clear in userData/bulins-owner.json. It must survive an app
// restart: that is what lets the next start tell "the same worker came back"
// (keep the 12 hours) from "a different worker signed in" (clear it).
//
// Free of Electron, so it is tested with plain Node
// (test/client/bulinsOwner.test.cjs).

import fs from "fs";

export const BULINS_OWNER_VERSION = 1;
const MAX_OWNER = 200;

/** Trim and cap an account name; anything that is not usable becomes "". */
export function normalizeOwner(value) {
  return String(value == null ? "" : value).trim().slice(0, MAX_OWNER);
}

/**
 * The desktop account remembered in userData/bulins-owner.json, and the one
 * logging in now.
 *
 * Comparison ignores case (MySQL matches usernames case-insensitively, so
 * "Ivan" and "ivan" are the same account) and surrounding whitespace.
 */
export class BulinsOwnerStore {
  constructor({ file }) {
    this.file = file;
    this.cached = null;
    this.loaded = false;
  }

  /** The remembered account, or null when absent/unreadable. */
  read() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, "utf8"));
      if (!raw || typeof raw !== "object") return null;
      if (Number(raw.version) !== BULINS_OWNER_VERSION) return null;
      const owner = normalizeOwner(raw.user);
      return owner || null;
    } catch (err) {
      // A missing file is the normal first run; a corrupt one is treated as
      // "no account" (the controller then clears an unattributable login).
      if (err && err.code !== "ENOENT" && !(err instanceof SyntaxError)) {
        console.error("[BulinsOwner] Could not read the stored account:", err);
      }
      return null;
    }
  }

  get() {
    if (this.loaded) return this.cached;
    this.loaded = true;
    this.cached = this.read();
    return this.cached;
  }

  /**
   * Remember the desktop account now signed in.
   *
   * Returns { owner, previous, changed }. `changed` is true only when a
   * DIFFERENT account was remembered before; the first login (no account yet)
   * adopts the account and changes nothing.
   */
  set(username) {
    const owner = normalizeOwner(username);
    if (!owner) {
      return { owner: "", previous: this.get(), changed: false };
    }
    const previous = this.get();
    const changed =
      Boolean(previous) && previous.toLowerCase() !== owner.toLowerCase();
    if (owner !== previous) {
      this.cached = owner;
      this.loaded = true;
      try {
        fs.writeFileSync(
          this.file,
          JSON.stringify(
            { version: BULINS_OWNER_VERSION, user: owner },
            null,
            2
          ),
          "utf8"
        );
      } catch (err) {
        console.error("[BulinsOwner] Could not save the signed-in account:", err);
      }
    }
    return { owner, previous, changed };
  }

  /** Forget the remembered account (e.g. a corrupt profile was reset). */
  clear() {
    this.cached = null;
    this.loaded = true;
    try {
      fs.rmSync(this.file, { force: true });
    } catch (err) {
      console.error("[BulinsOwner] Could not remove the stored account:", err);
    }
  }
}
