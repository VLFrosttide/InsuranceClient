"use strict";

// Not a scan inbox: only keep the short-lived dismissal markers, issued work
// that still needs recording, and the identity needed for deferred cleanup.
import fs from "node:fs";
import crypto from "node:crypto";

export function scanIdentity(file, signature) {
  return crypto.createHash("sha256").update(`${file.toLowerCase()}\n${signature}`).digest("hex");
}

export function scanSignature(stat) {
  return `${stat.size}:${stat.mtimeMs}:${stat.birthtimeMs}:${stat.dev}:${stat.ino}`;
}

export class ScanLifecycle {
  constructor(file, seal, unseal) {
    this.file = file;
    this.seal = seal;
    this.items = new Map();
    if (fs.existsSync(file)) {
      const rows = JSON.parse(unseal(fs.readFileSync(file, "utf8")));
      for (const row of rows) {
        if (row.state === "dismissed" && row.until < Date.now()) continue;
        this.items.set(row.id, row);
      }
    }
  }

  save() {
    const now = Date.now();
    for (const [id, row] of this.items) {
      if (row.state === "dismissed" && row.until < now) this.items.delete(id);
    }
    const tmp = this.file + ".tmp";
    fs.writeFileSync(tmp, this.seal(JSON.stringify([...this.items.values()])), "utf8");
    fs.renameSync(tmp, this.file);
  }

  remember(scan, state, details = {}) {
    const { id, file, signature } = scan;
    const previous = this.items.get(id);
    if (previous?.state === "cleanup" && state !== "cleanup") return;
    if (state === "dismissed" && previous) throw new Error("Cannot discard an issued scan");
    const next = state === "dismissed"
      ? { id, state, until: Math.max(Date.now(), Number(signature.split(":")[1])) + 180000 }
      : { ...previous, id, file, signature, state, previewPlan: scan.previewPlan, ...details };
    this.items.set(id, next);
    try { this.save(); } catch (error) {
      if (previous) this.items.set(id, previous);
      else this.items.delete(id);
      throw error;
    }
  }

  recover(username, branch) {
    return [...this.items.values()].filter((row) => row.state === "issued" &&
      row.username === username && row.branch === branch);
  }

  forget(id) {
    this.items.delete(id);
    this.save();
  }
}