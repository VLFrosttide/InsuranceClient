"use strict";

// The document lookup behind the admin Annulled tab. GET /admin/annulments
// carries the current annulment card's photos in RequestDocuments; the policy's
// whole dossier (the original broker photo, the office's final PDFs and their
// page pictures, and every annulment card for it) is read by listPolicyDocuments.
//
// Run with:  node test/server/annulmentPolicyDocuments.test.cjs   (or: npm test)

const { serverFile } = require("../serverPath.cjs");
const {
  listPolicyDocuments,
} = require(serverFile("db", "brokerRequests.js"));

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
function ok(value, msg) {
  if (!value) throw new Error(msg || "expected a truthy value");
}
function eq(actual, expected, msg) {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error((msg || "values differ") + ` (got ${a}, want ${b})`);
}

const DOCUMENT_COLUMNS = [
  "id",
  "RequestId",
  "BlancNumber",
  "Direction",
  "Filename",
  "SourceName",
  "MimeType",
  "Size",
  "Page",
  "Pages",
  "Width",
  "Height",
  "Dpi",
  "CreatedAt",
];

function dbRow(fields) {
  const row = {};
  for (const key of DOCUMENT_COLUMNS) row[key] = null;
  return Object.assign(row, { Page: 1, Pages: 1, Size: 100 }, fields);
}

function fakeDb(rows) {
  const calls = [];
  return {
    calls,
    query: async (sql, params) => {
      calls.push({ sql: String(sql), params: params || [] });
      return [rows];
    },
  };
}

(async () => {
  console.log("Annulment policy documents");

  await check("with no policies it asks the database nothing", async () => {
    const db = fakeDb([]);
    const grouped = await listPolicyDocuments(db, []);
    eq(grouped.size, 0);
    eq(db.calls.length, 0, "no query");
  });

  await check("one grouped query covers linked files and related requests", async () => {
    const db = fakeDb([]);
    await listPolicyDocuments(db, ["1234567", "7654321", "1234567", " "]);
    eq(db.calls.length, 1, "one query for every card");
    const { sql, params } = db.calls[0];
    ok(sql.includes("FROM broker_request_documents d"), "reads the document table");
    ok(sql.includes("LEFT JOIN broker_requests r ON r.id = d.RequestId"), "and its request");
    ok(sql.includes("d.Deleted = 0"), "deleted files are never listed");
    ok(sql.includes("d.BlancNumber IN (?,?)"), "linked policy files");
    ok(sql.includes("r.InsuranceBlancNumber IN (?,?)"), "files of the insurance request");
    ok(
      sql.includes("r.RequestType = 'annulment' AND r.TargetBlancNumber IN (?,?)"),
      "files of annulment cards for the policy"
    );
    eq(
      params,
      ["1234567", "7654321", "1234567", "7654321", "1234567", "7654321"],
      "the distinct policy keys are repeated for each branch"
    );
  });

  await check("all of a policy's files are grouped under its blanc number", async () => {
    const db = fakeDb([
      dbRow({
        id: 1,
        RequestId: 11,
        BlancNumber: "1234567",
        Direction: "client",
        Filename: "broker-original.jpg",
        SourceName: "broker-original.jpg",
        MimeType: "image/jpeg",
        PolicyBlancNumber: "1234567",
        CreatedAt: "2026-12-15T09:00:00.000Z",
      }),
      dbRow({
        id: 2,
        RequestId: 12,
        BlancNumber: null,
        Direction: "client",
        Filename: "legacy-broker.jpg",
        SourceName: "legacy-broker.jpg",
        MimeType: "image/jpeg",
        PolicyBlancNumber: "1234567",
        CreatedAt: "2026-12-15T09:05:00.000Z",
      }),
      dbRow({
        id: 3,
        RequestId: 42,
        BlancNumber: null,
        Direction: "client",
        Filename: "annulment-photo.jpg",
        SourceName: "annulment-photo.jpg",
        MimeType: "image/jpeg",
        PolicyBlancNumber: "1234567",
        CreatedAt: "2026-12-16T10:05:00.000Z",
      }),
      dbRow({
        id: 4,
        RequestId: null,
        BlancNumber: "7654321",
        Direction: "employee",
        Filename: "other-policy.pdf",
        SourceName: "other-policy.pdf",
        MimeType: "application/pdf",
        PolicyBlancNumber: "7654321",
        CreatedAt: "2026-12-16T10:00:00.000Z",
      }),
      dbRow({
        id: 5,
        BlancNumber: "9999999",
        Filename: "unrelated.jpg",
        MimeType: "image/jpeg",
        PolicyBlancNumber: "9999999",
      }),
    ]);
    const grouped = await listPolicyDocuments(db, ["1234567", "7654321"]);
    eq(grouped.size, 2, "one group per requested policy");
    eq(
      grouped.get("1234567").map((doc) => doc.filename),
      ["broker-original.jpg", "legacy-broker.jpg", "annulment-photo.jpg"],
      "the original photo, an unlinked old request photo and the annulment card photo"
    );
    eq(
      grouped.get("7654321").map((doc) => doc.filename),
      ["other-policy.pdf"],
      "each file appears only under its own policy"
    );
    ok(
      !grouped.get("1234567").some((doc) => "base64" in doc),
      "metadata only, never the bytes"
    );
    eq(grouped.get("1234567")[0].blancNumber, "1234567", "the public document shape");
    eq(grouped.get("1234567")[0].mimeType, "image/jpeg", "its MIME type");
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
