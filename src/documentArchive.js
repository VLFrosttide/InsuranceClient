"use strict";

// Daily document archive (main process): after a worker ends his shift the
// documents that have left the 7-day window are downloaded to THIS PC and only
// then removed from the database.
//
// The server side is Requests/DocumentArchive.js + db/documentArchive.js:
//
//   POST /documents/archive/claim                -> { run, files, pending }
//   GET  /documents/archive/:runId/files/:docId  -> the bytes of one file
//   POST /documents/archive/:runId/complete      -> { files:[{id,bytes,sha256}] }
//   POST /documents/archive/:runId/abort         -> give the batch back
//
// The files are written under `baseDir` in the layout the manifest gives
// (`<day>/<blanc|req-<id>|unlinked>/<docId>_<name>`), each one through a
// `.part` file, and a manifest of the run is written to `manifests/` before
// the server is told the batch is complete. If anything fails the run is
// ABORTED (nothing is deleted on the server; the next shift picks the
// documents up again). A claimed run whose completion is lost is picked up
// again after the server's claim TTL (6 h).
//
// No Electron dependency (folder, fetch and logger are injected), so the
// module is testable with plain Node (test/client/documentArchive.test.cjs).

import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";

/** Keep in step with the server's DOCUMENT_RETENTION_DAYS default. */
export const ARCHIVE_RETENTION_DAYS = 7;
/** Safety stop: one shift must not loop over the archive forever. */
const MAX_RUNS_PER_SHIFT = 50;

function safeJoin(baseDir, relative) {
  const parts = String(relative || "").replace(/\\/g, "/").split("/");
  if (parts.some((part) => part === "..")) {
    throw new Error(`archive path escapes the folder: ${relative}`);
  }
  const clean = parts.filter((part) => part && part !== ".");
  if (clean.length === 0) throw new Error("archive path is empty");
  const root = path.resolve(baseDir);
  const full = path.resolve(root, ...clean);
  if (full !== root && !full.startsWith(root + path.sep)) {
    throw new Error(`archive path escapes the folder: ${relative}`);
  }
  return full;
}

async function readJson(res) {
  const text = await res.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch (err) {
    return null;
  }
}

async function apiJson(fetchImpl, url, token, init = {}) {
  const res = await fetchImpl(url, {
    ...init,
    headers: {
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      Authorization: `Bearer ${token}`,
      ...(init.headers || {}),
    },
  });
  return { ok: res.ok, status: res.status, data: await readJson(res) };
}

async function writeFileAtomic(target, buffer) {
  await fsp.mkdir(path.dirname(target), { recursive: true });
  const part = `${target}.part`;
  await fsp.writeFile(part, buffer);
  await fsp.rm(target, { force: true });
  await fsp.rename(part, target);
}

function stamp(date) {
  const iso = (date instanceof Date ? date : new Date(date)).toISOString();
  return iso.slice(0, 19).replace(/[:T]/g, "-");
}

/** The folder the archive is written to on a Windows PC. */
export function defaultArchiveDir(documentsDir, fallbackDir) {
  const base = documentsDir || fallbackDir;
  if (!base) return "";
  return path.join(base, "Insurance Archives");
}

/** True when the folder already holds at least one archive run (for tests). */
export function archiveFolderExists(dir) {
  try {
    return fs.existsSync(path.join(dir, "manifests"));
  } catch (err) {
    return false;
  }
}

/**
 * Download and clear every archive batch that is due.
 *
 * @param {{apiBase:string, token:string, baseDir:string, pcName?:string,
 *   fetchImpl?:Function, log?:Function, onProgress?:Function,
 *   maxRuns?:number}} options
 * @returns {Promise<{runs: Array, files:number, bytes:number,
 *   folder:string}|{skipped:boolean, reason:string}>}
 */
export async function runDocumentArchive(options = {}) {
  const apiBase = String(options.apiBase || "").replace(/\/+$/, "");
  const token = String(options.token || "");
  const baseDir = options.baseDir ? path.resolve(options.baseDir) : "";
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const log = typeof options.log === "function" ? options.log : () => {};
  const onProgress =
    typeof options.onProgress === "function" ? options.onProgress : () => {};
  const pcName = String(options.pcName || "").slice(0, 190);
  const maxRuns = Math.max(
    1,
    Math.min(MAX_RUNS_PER_SHIFT, Number(options.maxRuns) || MAX_RUNS_PER_SHIFT)
  );

  if (!apiBase || !token) return { skipped: true, reason: "no-session" };
  if (!baseDir) return { skipped: true, reason: "no-folder" };
  if (typeof fetchImpl !== "function") {
    return { skipped: true, reason: "no-network" };
  }

  const summary = { runs: [], files: 0, bytes: 0, folder: baseDir };

  for (let attempt = 0; attempt < maxRuns; attempt += 1) {
    const claim = await apiJson(
      fetchImpl,
      `${apiBase}/documents/archive/claim`,
      token,
      { method: "POST", body: JSON.stringify({ pc: pcName }) }
    );
    if (!claim.ok || !claim.data) {
      throw new Error(
        `claim failed (${claim.status})` +
          (claim.data && claim.data.error ? `: ${claim.data.error}` : "")
      );
    }
    const batch = claim.data;
    const run = batch.run;
    const files = Array.isArray(batch.files) ? batch.files : [];
    if (!run || files.length === 0) break;

    const runId = Number(run.id);
    const written = [];
    let failed = null;
    try {
      for (const file of files) {
        const target = safeJoin(baseDir, file.path);
        const res = await fetchImpl(
          `${apiBase}/documents/archive/${runId}/files/${file.id}`,
          { headers: { Authorization: `Bearer ${token}` } }
        );
        if (!res.ok) {
          throw new Error(
            `download of document ${file.id} failed (${res.status})`
          );
        }
        const buffer = Buffer.from(await res.arrayBuffer());
        const sha256 = crypto.createHash("sha256").update(buffer).digest("hex");
        await writeFileAtomic(target, buffer);
        written.push({
          id: Number(file.id),
          path: file.path,
          filename: file.filename || "",
          mimeType: file.mimeType || "",
          blancNumber: file.blancNumber || null,
          requestId: file.requestId === undefined ? null : file.requestId,
          direction: file.direction || "",
          page: file.page || 1,
          pages: file.pages || 1,
          createdAt: file.createdAt || null,
          bytes: buffer.length,
          sha256,
        });
        summary.files += 1;
        summary.bytes += buffer.length;
        onProgress({
          runId,
          done: written.length,
          total: files.length,
          file: file.path,
          bytes: buffer.length,
        });
      }
    } catch (err) {
      failed = err;
    }

    if (!failed) {
      try {
        // The record of the run lives on the PC before the server deletes
        // anything: what was archived, from when, with the hash of every file.
        const manifestPath = path.join(
          baseDir,
          "manifests",
          `run-${runId}-${stamp(new Date())}.json`
        );
        await writeFileAtomic(
          manifestPath,
          Buffer.from(
            JSON.stringify(
              {
                runId,
                archivedAt: new Date().toISOString(),
                pc: pcName,
                claimedBy: run.claimedBy || "",
                retentionDays: run.retentionDays || ARCHIVE_RETENTION_DAYS,
                folder: baseDir,
                files: written,
              },
              null,
              2
            ),
            "utf8"
          )
        );

        const complete = await apiJson(
          fetchImpl,
          `${apiBase}/documents/archive/${runId}/complete`,
          token,
          {
            method: "POST",
            body: JSON.stringify({
              location: baseDir,
              files: written.map((item) => ({
                id: item.id,
                bytes: item.bytes,
                sha256: item.sha256,
              })),
            }),
          }
        );
        if (!complete.ok) {
          throw new Error(
            `completion of run ${runId} refused (${complete.status})` +
              (complete.data && complete.data.error
                ? `: ${complete.data.error}`
                : "")
          );
        }
        const removed = complete.data || {};
        log(
          `archived run ${runId}: ${written.length} file(s), ` +
            `${removed.deleted || written.length} removed from the database`
        );
        summary.runs.push({
          runId,
          files: written.length,
          bytes: written.reduce((sum, item) => sum + item.bytes, 0),
          deleted: Number(removed.deleted) || written.length,
          folder: baseDir,
          manifest: manifestPath,
        });
      } catch (err) {
        failed = err;
      }
    }

    if (failed) {
      // Nothing is deleted on the server for a run that did not finish; hand
      // the documents back so the next shift can try again.
      try {
        await apiJson(
          fetchImpl,
          `${apiBase}/documents/archive/${runId}/abort`,
          token,
          { method: "POST", body: "{}" }
        );
      } catch (abortErr) {
        log(`could not abort run ${runId}: ${abortErr && abortErr.message}`);
      }
      throw failed;
    }
    if (!batch.pending) break;
  }

  return summary;
}

