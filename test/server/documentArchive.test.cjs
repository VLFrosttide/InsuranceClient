"use strict";

// The daily document archive (InsuranceServer/db/documentArchive.js): the
// documents older than the 7-day window are claimed by the PC of the worker
// who ends a shift, downloaded, and only deleted when every file matches
// (and then the table is rebuilt so the file gives the space back).
//
// The REAL server file is loaded (see test/serverPath.cjs) against a small
// in-memory fake of the two tables it touches.
//
// Run with:  node test/server/documentArchive.test.cjs   (or: npm test)

const { serverFile } = require("../serverPath.cjs");

const archive = require(serverFile("db", "documentArchive.js"));
const { encodeDocumentData } = require(serverFile("db", "brokerRequests.js"));

let passed = 0;
let failed = 0;
async function check(name, fn) {
  try {
    await fn();
    passed++;
    console.log("  PASS  " + name);
  } catch (err) {
    failed++;
    console.log("  FAIL  " + name);
    console.log("        " + (err && err.message ? err.message : err));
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

const DAY = 24 * 60 * 60 * 1000;

/** A document row as the table stores it, `ageDays` old. */
function doc(id, overrides = {}) {
  const bytes = overrides.bytes || Buffer.from(`document-${id}-bytes`);
  const stored = encodeDocumentData(bytes);
  return {
    id,
    RequestId: overrides.RequestId === undefined ? 5 : overrides.RequestId,
    BlancNumber:
      overrides.BlancNumber === undefined ? "204408" : overrides.BlancNumber,
    Direction: overrides.Direction || "employee",
    Filename: overrides.Filename || `file-${id}.pdf`,
    SourceName: overrides.SourceName || `file-${id}.pdf`,
    MimeType: overrides.MimeType || "application/pdf",
    Size: bytes.length,
    Data: stored.data,
    Compressed: stored.compressed ? 1 : 0,
    Page: 1,
    Pages: 1,
    CreatedAt: new Date(Date.now() - (overrides.ageDays || 0) * DAY),
    ArchiveRunId: null,
    Deleted: 0,
  };
}

function fakeDb(seed = [], options = {}) {
  let nextRunId = 1;
  const docs = new Map();
  for (const row of seed) docs.set(Number(row.id), { ...row });
  const runs = new Map();
  /** How many table rebuilds the archive asked for. */
  const stats = { optimized: 0 };

  const cutoff = (offsetDays) => {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() - Number(offsetDays));
    return d.getTime();
  };
  const timeOf = (row) =>
    row.CreatedAt instanceof Date
      ? row.CreatedAt.getTime()
      : new Date(String(row.CreatedAt).replace(" ", "T")).getTime();

  function run(sql, params = []) {
    const text = String(sql).replace(/\s+/g, " ").trim();
    if (/^(CREATE|ALTER) TABLE/i.test(text)) return [{ affectedRows: 0 }, undefined];
    if (/information_schema\.COLUMNS/i.test(text)) {
      if (/broker_request_documents/i.test(text)) {
        return [
          [
            "RequestId",
            "Compressed",
            "BlancNumber",
            "SourceName",
            "Page",
            "Pages",
            "Width",
            "Height",
            "Dpi",
            "ArchiveRunId",
          ].map((name) => ({
            COLUMN_NAME: name,
            IS_NULLABLE: name === "RequestId" ? "YES" : "YES",
          })),
          undefined,
        ];
      }
      return [
        [
          "SeenByBrokerAt",
          "SeenByOfficeAt",
          "InsuranceBlancNumber",
          "HandledByName",
          "DeletedAt",
          "DeletedBy",
          "ClaimedSide",
          "ClaimedBy",
          "ClaimedAt",
          "ClaimExpiresAt",
          "FinishedAt",
          "FinishedBy",
          "ArchivedAt",
          "ArchiveLocation",
          "RequestType",
          "Source",
          "ApiKeyId",
          "OrderType",
          "ExpressData",
          "TargetBlancNumber",
          "ExpiresAt",
          "ExpiredAt",
          "RejectionCode",
          "RejectionFields",
        ].map((name) => ({ COLUMN_NAME: name })),
        undefined,
      ];
    }
    if (/^SHOW INDEX FROM broker_request_documents/i.test(text)) {
      return [[{ Key_name: "idx_broker_request_documents_blanc" }], undefined];
    }
    if (/^SHOW INDEX FROM broker_requests/i.test(text)) {
      return [
        [
          { Key_name: "idx_broker_requests_link" },
          { Key_name: "idx_broker_requests_finished" },
        ],
        undefined,
      ];
    }

    if (/^UPDATE document_archive_runs SET Status = 'abandoned'/i.test(text)) {
      const [ttlSeconds] = params;
      const limit = Date.now() - Number(ttlSeconds) * 1000;
      for (const row of runs.values()) {
        if (row.Status === "claimed" && row.ClaimedAt.getTime() < limit) {
          row.Status = "abandoned";
        }
      }
      return [{ affectedRows: 0 }, undefined];
    }
    if (/SET d\.ArchiveRunId = NULL/i.test(text)) {
      for (const row of docs.values()) {
        const owner = row.ArchiveRunId ? runs.get(row.ArchiveRunId) : null;
        if (row.ArchiveRunId && (!owner || owner.Status !== "claimed")) {
          row.ArchiveRunId = null;
        }
      }
      return [{ affectedRows: 0 }, undefined];
    }

    if (
      /^SELECT id, RequestId, BlancNumber, Direction/i.test(text) &&
      /ArchiveRunId IS NULL AND CreatedAt < DATE_SUB/i.test(text)
    ) {
      const [offset, limit] = params;
      const due = Array.from(docs.values())
        .filter(
          (row) =>
            row.Data !== null &&
            row.Data !== undefined &&
            (row.ArchiveRunId === null || row.ArchiveRunId === undefined) &&
            timeOf(row) < cutoff(offset)
        )
        .sort((a, b) => a.id - b.id)
        .slice(0, Number(limit));
      return [due, undefined];
    }

    if (/^INSERT INTO document_archive_runs/i.test(text)) {
      const [offset, claimedBy, claimedFrom, files, bytes] = params;
      const id = nextRunId++;
      runs.set(id, {
        id,
        Status: "claimed",
        Cutoff: cutoff(offset),
        ClaimedBy: claimedBy,
        ClaimedFrom: claimedFrom,
        Files: files,
        Bytes: bytes,
        ClaimedAt: new Date(),
      });
      return [{ insertId: id }, undefined];
    }

    if (/^UPDATE broker_request_documents SET ArchiveRunId = NULL WHERE ArchiveRunId = \?/i.test(text)) {
      const [runId] = params;
      for (const row of docs.values()) {
        if (Number(row.ArchiveRunId) === Number(runId)) row.ArchiveRunId = null;
      }
      return [{ affectedRows: 0 }, undefined];
    }

    if (/^UPDATE broker_request_documents SET ArchiveRunId = \? WHERE id IN/i.test(text)) {
      const [runId, ...ids] = params;
      for (const id of ids) {
        const row = docs.get(Number(id));
        if (row) row.ArchiveRunId = Number(runId);
      }
      return [{ affectedRows: ids.length }, undefined];
    }

    if (/^SELECT COUNT\(\*\) AS n FROM broker_request_documents/i.test(text)) {
      const [offset] = params;
      const n = Array.from(docs.values()).filter(
        (row) =>
          row.Data !== null &&
          row.Data !== undefined &&
          (row.ArchiveRunId === null || row.ArchiveRunId === undefined) &&
          timeOf(row) < cutoff(offset)
      ).length;
      return [[{ n }], undefined];
    }

    if (/^SELECT d\.id, d\.Filename, d\.MimeType, d\.Size, d\.Data, d\.Compressed/i.test(text)) {
      const [docId, runId] = params;
      const row = docs.get(Number(docId));
      const owner = row && row.ArchiveRunId ? runs.get(row.ArchiveRunId) : null;
      if (
        !row ||
        Number(row.ArchiveRunId) !== Number(runId) ||
        !owner ||
        owner.Status !== "claimed"
      ) {
        return [[], undefined];
      }
      return [[row], undefined];
    }

    if (/^SELECT id, Status, ClaimedBy, Files, Bytes FROM document_archive_runs/i.test(text)) {
      const [runId] = params;
      const row = runs.get(Number(runId));
      return [row ? [row] : [], undefined];
    }

    if (/^SELECT id, Status, ClaimedBy FROM document_archive_runs/i.test(text)) {
      const [runId] = params;
      const row = runs.get(Number(runId));
      return [row ? [row] : [], undefined];
    }

    if (/^SELECT id, Data, Compressed FROM broker_request_documents WHERE ArchiveRunId = \?/i.test(text)) {
      const [runId] = params;
      const rows = Array.from(docs.values())
        .filter((row) => Number(row.ArchiveRunId) === Number(runId))
        .map((row) => ({ id: row.id, Data: row.Data, Compressed: row.Compressed }));
      return [rows, undefined];
    }

    if (/^DELETE FROM broker_request_documents WHERE ArchiveRunId = \?/i.test(text)) {
      const [runId] = params;
      let dropped = 0;
      for (const [id, row] of docs) {
        if (Number(row.ArchiveRunId) === Number(runId)) {
          docs.delete(id);
          dropped += 1;
        }
      }
      return [{ affectedRows: dropped }, undefined];
    }

    if (/^OPTIMIZE TABLE broker_request_documents/i.test(text)) {
      if (options.failOptimize) {
        throw new Error("OPTIMIZE refused: no room for the rebuilt table");
      }
      stats.optimized += 1;
      return [
        [
          {
            Table: "broker_request_documents",
            Op: "optimize",
            Msg_type: "status",
            Msg_text: "OK",
          },
        ],
        undefined,
      ];
    }

    if (/^UPDATE document_archive_runs SET Status = 'completed'/i.test(text)) {
      const [user, location, files, bytes, runId] = params;
      const row = runs.get(Number(runId));
      if (row) {
        row.Status = "completed";
        row.CompletedBy = user;
        row.Location = location;
        row.Files = files;
        row.Bytes = bytes;
      }
      return [{ affectedRows: row ? 1 : 0 }, undefined];
    }

    if (/^UPDATE document_archive_runs SET Status = 'aborted'/i.test(text)) {
      const [user, runId] = params;
      const row = runs.get(Number(runId));
      if (row) {
        row.Status = "aborted";
        row.CompletedBy = user;
      }
      return [{ affectedRows: row ? 1 : 0 }, undefined];
    }

    if (/^SELECT COUNT\(\*\) AS files, COALESCE\(SUM\(Size\), 0\) AS bytes/i.test(text)) {
      const [offset] = params;
      const due = Array.from(docs.values()).filter(
        (row) =>
          row.Data !== null && row.Data !== undefined && timeOf(row) < cutoff(offset)
      );
      return [
        [
          {
            files: due.length,
            bytes: due.reduce((sum, row) => sum + Number(row.Size), 0),
            oldest: due.length ? due[0].CreatedAt : null,
          },
        ],
        undefined,
      ];
    }

    throw new Error("fakeDb: unhandled SQL: " + text);
  }

  return {
    docs,
    runs,
    stats,
    query: async (sql, params = []) => run(sql, params),
  };
}

console.log("document archive: claim, manifest, completion, abort");

(async () => {
  await check("the retention window is 7 days by default", () => {
    eq(archive.retentionDays(), 7, "default");
    eq(archive.retentionDays(0), 7, "unusable falls back");
    eq(archive.retentionDays(3), 3, "whole days");
  });

  await check("a file name becomes a Windows-safe path segment", () => {
    eq(archive.safeSegment("BG:02/evil?.pdf"), "BG_02_evil_.pdf", "reserved chars");
    eq(archive.safeSegment("  ...  "), "document", "empty falls back");
  });

  await check("nothing is claimed while every document is inside the 7 days", async () => {
    const db = fakeDb([doc(1, { ageDays: 1 }), doc(2, { ageDays: 6 })]);
    const claim = await archive.claimArchiveBatch(db, {
      username: "ivan",
      pcName: "PC-1",
    });
    eq(claim.run, null, "no run");
    eq(claim.files, [], "no files");
    eq(claim.pending, false, "nothing pending");
  });

  await check("documents on their 8th day are claimed with a download manifest", async () => {
    const db = fakeDb([
      doc(1, { ageDays: 10 }),
      doc(2, { ageDays: 9, Filename: "BG:02/evil?.pdf", BlancNumber: null, RequestId: 7 }),
      doc(3, { ageDays: 1 }),
    ]);
    const claim = await archive.claimArchiveBatch(db, {
      username: "ivan",
      pcName: "PC-1",
    });
    ok(claim.run, "a run");
    eq(claim.run.files, 2, "both expired documents");
    eq(claim.files.map((item) => item.id), [1, 2], "ids");
    eq(
      claim.files[0].path,
      `${claim.files[0].day}/204408/1_file-1.pdf`,
      "policy path"
    );
    eq(
      claim.files[1].path,
      `${claim.files[1].day}/req-7/2_BG_02_evil_.pdf`,
      "request path, safe name"
    );
    eq(claim.pending, false, "nothing else due");
    eq(db.docs.get(1).ArchiveRunId, claim.run.id, "row stamped with the run");
    eq(db.docs.get(3).ArchiveRunId, null, "fresh row untouched");

    const again = await archive.claimArchiveBatch(db, {
      username: "maria",
      pcName: "PC-2",
    });
    eq(again.run, null, "a second shift the same day gets nothing");
    eq(again.files, [], "no files");
  });

  await check("a batch is capped and says that more is waiting", async () => {
    const db = fakeDb([doc(1, { ageDays: 10 }), doc(2, { ageDays: 10 })]);
    const first = await archive.claimArchiveBatch(db, {
      username: "ivan",
      maxFiles: 1,
    });
    eq(first.files.length, 1, "one file");
    eq(first.pending, true, "the other one is still waiting");
    const second = await archive.claimArchiveBatch(db, {
      username: "ivan",
      maxFiles: 1,
    });
    eq(second.files.length, 1, "the second file");
    eq(second.pending, false, "nothing left");
  });

  await check("the bytes of a claimed file are served; another run gets nothing", async () => {
    const db = fakeDb([doc(1, { ageDays: 10, bytes: Buffer.from("hello-pdf") })]);
    const claim = await archive.claimArchiveBatch(db, { username: "ivan" });
    const file = await archive.getArchiveFile(db, {
      runId: claim.run.id,
      docId: 1,
    });
    ok(file, "served");
    eq(file.bytes.toString(), "hello-pdf", "the decoded original bytes");
    eq(file.mimeType, "application/pdf", "mime type");
    eq(
      await archive.getArchiveFile(db, { runId: claim.run.id + 1, docId: 1 }),
      null,
      "a run that does not own the row gets nothing"
    );
  });

  await check("a completion with a wrong hash deletes nothing", async () => {
    const db = fakeDb([doc(1, { ageDays: 10, bytes: Buffer.from("abc") })]);
    const claim = await archive.claimArchiveBatch(db, { username: "ivan" });
    const bad = await archive.completeArchiveRun(db, {
      runId: claim.run.id,
      username: "ivan",
      location: "C:/Archive",
      files: [{ id: 1, bytes: 3, sha256: "deadbeef" }],
    });
    eq(bad.ok, false, "refused");
    eq(bad.reason, "mismatch", "reason");
    eq(db.docs.size, 1, "nothing deleted");
    eq(db.runs.get(claim.run.id).Status, "claimed", "the run stays claimed");

    const empty = await archive.completeArchiveRun(db, {
      runId: claim.run.id,
      username: "ivan",
      files: [],
    });
    eq(empty.ok, false, "a completion that lists no files deletes nothing");
    eq(db.docs.size, 1, "still nothing deleted");
    eq(db.stats.optimized, 0, "and nothing is rebuilt");
  });

  await check("a verified completion deletes exactly the claimed rows", async () => {
    const db = fakeDb([
      doc(1, { ageDays: 10, bytes: Buffer.from("abc") }),
      doc(2, { ageDays: 10, bytes: Buffer.from("defg") }),
    ]);
    const claim = await archive.claimArchiveBatch(db, { username: "ivan" });
    const done = await archive.completeArchiveRun(db, {
      runId: claim.run.id,
      username: "ivan",
      location: "C:/Archive",
      files: [
        { id: 1, bytes: 3, sha256: archive.sha256(Buffer.from("abc")) },
        { id: 2, bytes: 4, sha256: archive.sha256(Buffer.from("defg")) },
      ],
    });
    eq(done.ok, true, "accepted");
    eq(done.deleted, 2, "two rows deleted");
    eq(done.bytes, 7, "the bytes are counted");
    eq(db.docs.size, 0, "both documents are gone from the database");
    eq(db.runs.get(claim.run.id).Status, "completed", "the run is completed");
    eq(db.runs.get(claim.run.id).Location, "C:/Archive", "location recorded");
  });

  await check("the deleted rows' space is handed back with a table rebuild", async () => {
    const db = fakeDb([doc(1, { ageDays: 10, bytes: Buffer.from("abc") })]);
    const claim = await archive.claimArchiveBatch(db, { username: "ivan" });
    const done = await archive.completeArchiveRun(db, {
      runId: claim.run.id,
      username: "ivan",
      files: [{ id: 1, bytes: 3, sha256: archive.sha256(Buffer.from("abc")) }],
    });
    eq(done.ok, true, "accepted");
    eq(done.deleted, 1, "the row is gone");
    eq(done.optimized, true, "the table is rebuilt");
    eq(db.stats.optimized, 1, "exactly one OPTIMIZE");
  });

  await check("the rebuild waits for the last batch of the shift", async () => {
    const db = fakeDb([
      doc(1, { ageDays: 10, bytes: Buffer.from("abc") }),
      doc(2, { ageDays: 10, bytes: Buffer.from("defg") }),
    ]);
    const first = await archive.claimArchiveBatch(db, {
      username: "ivan",
      maxFiles: 1,
    });
    const firstDone = await archive.completeArchiveRun(db, {
      runId: first.run.id,
      username: "ivan",
      files: [{ id: 1, bytes: 3, sha256: archive.sha256(Buffer.from("abc")) }],
    });
    eq(firstDone.ok, true, "the first batch is accepted");
    eq(firstDone.optimized, false, "nothing is rebuilt while more is due");
    eq(firstDone.optimizeSkipped, "more-due", "it says why");
    eq(db.stats.optimized, 0, "no OPTIMIZE yet");

    const second = await archive.claimArchiveBatch(db, { username: "ivan" });
    const secondDone = await archive.completeArchiveRun(db, {
      runId: second.run.id,
      username: "ivan",
      files: [{ id: 2, bytes: 4, sha256: archive.sha256(Buffer.from("defg")) }],
    });
    eq(secondDone.ok, true, "the last batch is accepted");
    eq(secondDone.optimized, true, "the last batch rebuilds the table");
    eq(db.stats.optimized, 1, "one rebuild for the whole shift");
  });

  await check("a refused rebuild never undoes the archive", async () => {
    const db = fakeDb([doc(1, { ageDays: 10, bytes: Buffer.from("abc") })], {
      failOptimize: true,
    });
    const claim = await archive.claimArchiveBatch(db, { username: "ivan" });
    const logged = [];
    const realError = console.error;
    console.error = (...args) => logged.push(args.map(String).join(" "));
    let done;
    try {
      done = await archive.completeArchiveRun(db, {
        runId: claim.run.id,
        username: "ivan",
        files: [{ id: 1, bytes: 3, sha256: archive.sha256(Buffer.from("abc")) }],
      });
    } finally {
      console.error = realError;
    }
    eq(done.ok, true, "the run is still complete");
    eq(done.deleted, 1, "the archived row stays deleted");
    eq(done.optimized, false, "but the table was not rebuilt");
    eq(done.optimizeSkipped, "failed", "and it says so");
    eq(db.docs.size, 0, "nothing came back");
    eq(db.runs.get(claim.run.id).Status, "completed", "the run stays closed");
    ok(
      logged.some((line) => /rebuild/i.test(line)),
      "the failure is logged"
    );
  });

  await check("the rebuild can be switched off", async () => {
    const db = fakeDb([doc(1, { ageDays: 10, bytes: Buffer.from("abc") })]);
    const claim = await archive.claimArchiveBatch(db, { username: "ivan" });
    const done = await archive.completeArchiveRun(db, {
      runId: claim.run.id,
      username: "ivan",
      optimize: false,
      files: [{ id: 1, bytes: 3, sha256: archive.sha256(Buffer.from("abc")) }],
    });
    eq(done.ok, true, "accepted");
    eq(done.optimized, false, "not rebuilt");
    eq(done.optimizeSkipped, "off", "switched off by the caller");
    eq(db.stats.optimized, 0, "no OPTIMIZE");

    const was = process.env.DOCUMENT_ARCHIVE_OPTIMIZE;
    process.env.DOCUMENT_ARCHIVE_OPTIMIZE = "0";
    try {
      const db2 = fakeDb([doc(1, { ageDays: 10, bytes: Buffer.from("abc") })]);
      const claim2 = await archive.claimArchiveBatch(db2, { username: "ivan" });
      const second = await archive.completeArchiveRun(db2, {
        runId: claim2.run.id,
        username: "ivan",
        files: [{ id: 1, bytes: 3, sha256: archive.sha256(Buffer.from("abc")) }],
      });
      eq(second.ok, true, "accepted");
      eq(second.optimizeSkipped, "off", "switched off in the environment");
      eq(db2.stats.optimized, 0, "no OPTIMIZE then either");
    } finally {
      if (was === undefined) delete process.env.DOCUMENT_ARCHIVE_OPTIMIZE;
      else process.env.DOCUMENT_ARCHIVE_OPTIMIZE = was;
    }
  });

  await check("another user cannot finish the run, and an abort frees the rows", async () => {
    const db = fakeDb([doc(1, { ageDays: 10, bytes: Buffer.from("abc") })]);
    const claim = await archive.claimArchiveBatch(db, { username: "ivan" });
    const other = await archive.completeArchiveRun(db, {
      runId: claim.run.id,
      username: "maria",
      files: [{ id: 1, bytes: 3, sha256: archive.sha256(Buffer.from("abc")) }],
    });
    eq(other.ok, false, "refused");
    eq(other.reason, "not_owner", "not the owner");

    const aborted = await archive.abortArchiveRun(db, {
      runId: claim.run.id,
      username: "ivan",
    });
    eq(aborted.ok, true, "aborted");
    eq(db.docs.get(1).ArchiveRunId, null, "the document is free again");
    const next = await archive.claimArchiveBatch(db, { username: "maria" });
    eq(next.files.length, 1, "the next shift gets the document");
  });

  await check("the pending status counts what is due", async () => {
    const db = fakeDb([
      doc(1, { ageDays: 10, bytes: Buffer.from("12345") }),
      doc(2, { ageDays: 2 }),
    ]);
    const stats = await archive.pendingArchiveStats(db);
    eq(stats.files, 1, "one document due");
    eq(stats.bytes, 5, "its bytes");
    ok(stats.oldest, "the oldest date is reported");
    eq(stats.retentionDays, 7, "retention");
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();

