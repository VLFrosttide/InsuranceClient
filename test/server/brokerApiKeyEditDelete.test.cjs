"use strict";

// Node test for editing and deleting broker API keys.
//
// An issued key keeps its plaintext for good; what can change afterwards is
// what it grants (its scopes), its label, its expiry and whether it hides
// prices - PATCH /brokers/:id/api-keys/:keyId. A key that is no longer needed
// can be removed for good with DELETE ...?purge=1; a plain DELETE still only
// revokes it and keeps the row in the list. Both are admin-only.
//
// Runs against the REAL InsuranceServer code:
//   1. Requests/ApiKeys.js updateApiKey / deleteApiKey over a fake database;
//   2. the createBrokerApiKeysRouter routes over a real Express app and a fake
//      database whose session lookup answers with an admin (or a worker).
//
// Run with:  node test/server/brokerApiKeyEditDelete.test.cjs   (or: npm test)

const { SERVER_DIR, serverFile } = require("../serverPath.cjs");
const ApiKeys = require(serverFile("Requests", "ApiKeys.js"));
const {
  createBrokerApiKeysRouter,
} = require(serverFile("Requests", "BrokerApiKeys.js"));
const express = require(require.resolve("express", { paths: [SERVER_DIR] }));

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
function eq(actual, expected, msg) {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error((msg || "values differ") + ` (got ${a}, want ${b})`);
}
function ok(value, msg) {
  if (!value) throw new Error(msg || "expected a truthy value");
}

// ---------------------------------------------------------------------------
// 1) The ApiKeys module: updateApiKey / deleteApiKey
// ---------------------------------------------------------------------------
function keyRow(extra = {}) {
  return {
    id: 5,
    BrokerId: 7,
    Label: "Pilot",
    Scopes: "insurance-requests:read,insurance-requests:write,blancs:read",
    ExpiresAt: null,
    HidePrices: 0,
    RevokedAt: null,
    ...extra,
  };
}

function fakeDb(row, options = {}) {
  const calls = [];
  return {
    calls,
    query: async (sql, params) => {
      const text = String(sql).replace(/\s+/g, " ").trim();
      calls.push({ text, params });
      if (text.startsWith("SELECT id, BrokerId, Label, Scopes")) {
        return [row ? [{ ...row }] : [], {}];
      }
      if (text.startsWith("UPDATE broker_api_keys SET")) {
        return [{ affectedRows: 1 }, {}];
      }
      if (text.startsWith("DELETE FROM broker_api_keys")) {
        return [{ affectedRows: options.deleteRows ?? 1 }, {}];
      }
      if (text.startsWith("UPDATE broker_api_ips")) {
        return [{ affectedRows: 1 }, {}];
      }
      return [[], {}];
    },
  };
}

const updateOf = (db) =>
  db.calls.find((c) => c.text.startsWith("UPDATE broker_api_keys"));

async function main() {
  await check("narrowing the scopes rewrites only the Scopes column", async () => {
    const db = fakeDb(keyRow());
    const result = await ApiKeys.updateApiKey(db, {
      brokerId: 7,
      keyId: 5,
      scopes: ["insurance-requests:read"],
    });
    eq(result.status, 200);
    eq(result.apiKey.scopes, ["insurance-requests:read"], "returned scopes");
    const update = updateOf(db);
    ok(update, "an UPDATE was issued");
    ok(update.text.includes("Scopes = ?"), "Scopes is the only column set");
    ok(
      !/Label = \?|ExpiresAt = \?|HidePrices = \?/.test(update.text),
      "nothing else touched"
    );
    eq(
      update.params,
      ["insurance-requests:read", 5, 7],
      "new scopes + the key of this broker"
    );
  });

  await check("a key with no scope left is refused, never wiped", async () => {
    const db = fakeDb(keyRow());
    const result = await ApiKeys.updateApiKey(db, {
      brokerId: 7,
      keyId: 5,
      scopes: [],
    });
    eq(result.status, 400);
    eq(result.error, "At least one scope is required");
    ok(!updateOf(db), "no UPDATE was issued");
  });

  await check("an unknown scope is refused like on create", async () => {
    const db = fakeDb(keyRow());
    const result = await ApiKeys.updateApiKey(db, {
      brokerId: 7,
      keyId: 5,
      scopes: ["insurance-requests:read", "bogus:scope"],
    });
    eq(result.status, 400);
    ok(result.error.startsWith("Unknown scope: bogus:scope"), result.error);
    ok(!updateOf(db), "no UPDATE was issued");
  });

  await check("a revoked key cannot be edited", async () => {
    const db = fakeDb(keyRow({ RevokedAt: "2026-12-01 10:00:00" }));
    const result = await ApiKeys.updateApiKey(db, {
      brokerId: 7,
      keyId: 5,
      scopes: ["blancs:read"],
    });
    eq(result.status, 409);
    eq(result.error, "Revoked API key cannot be edited");
    ok(!updateOf(db), "no UPDATE was issued");
  });

  await check("a key of another broker (or a missing one) is not found", async () => {
    const db = fakeDb(null);
    const result = await ApiKeys.updateApiKey(db, {
      brokerId: 7,
      keyId: 5,
      scopes: ["blancs:read"],
    });
    eq(result.status, 404);
    eq(result.error, "API key not found for this broker");
  });

  await check("label, expiry and hidePrices can change without touching scopes", async () => {
    const db = fakeDb(keyRow());
    const result = await ApiKeys.updateApiKey(db, {
      brokerId: 7,
      keyId: 5,
      label: "  Renamed  ",
      expiresAt: "2027-03-31",
      hidePrices: true,
    });
    eq(result.status, 200);
    const update = updateOf(db);
    ok(!update.text.includes("Scopes = ?"), "scopes left alone");
    ok(update.text.includes("Label = ?"), "Label set");
    ok(update.text.includes("ExpiresAt = ?"), "ExpiresAt set");
    ok(update.text.includes("HidePrices = ?"), "HidePrices set");
    eq(update.params[0], "Renamed", "label trimmed");
    eq(update.params[1], "2027-03-31 23:59:59", "expiry stored at the end of the day");
    eq(update.params[2], 1, "hidePrices as 1/0");
    eq(
      result.apiKey.scopes,
      ["insurance-requests:read", "insurance-requests:write", "blancs:read"],
      "existing scopes kept"
    );
  });

  await check("an empty expiry clears it", async () => {
    const db = fakeDb(keyRow({ ExpiresAt: "2027-01-31 23:59:59" }));
    const result = await ApiKeys.updateApiKey(db, {
      brokerId: 7,
      keyId: 5,
      expiresAt: "",
    });
    eq(result.status, 200);
    eq(updateOf(db).params, [null, 5, 7], "ExpiresAt set to NULL");
    eq(result.apiKey.expiresAt, null);
  });

  await check("a bad expiry is refused and an empty body changes nothing", async () => {
    const badDb = fakeDb(keyRow());
    const bad = await ApiKeys.updateApiKey(badDb, {
      brokerId: 7,
      keyId: 5,
      expiresAt: "soon",
    });
    eq(bad.status, 400);
    eq(bad.error, "expiresAt must be a valid date");

    const emptyDb = fakeDb(keyRow());
    const empty = await ApiKeys.updateApiKey(emptyDb, { brokerId: 7, keyId: 5 });
    eq(empty.status, 400);
    eq(empty.error, "Nothing to update");
    ok(!updateOf(emptyDb), "no UPDATE was issued");
  });

  await check("deleting a key removes the row and revokes its own IP rows", async () => {
    const db = fakeDb(keyRow());
    const deleted = await ApiKeys.deleteApiKey(db, 7, 5, "admin1");
    eq(deleted, true);
    const remove = db.calls.find((c) =>
      c.text.startsWith("DELETE FROM broker_api_keys")
    );
    ok(remove, "the row is deleted, not flagged");
    eq(remove.params, [5, 7], "only this broker's key");
    const ips = db.calls.find((c) => c.text.startsWith("UPDATE broker_api_ips"));
    ok(ips, "the allowlist rows tied to the key are revoked");
    ok(ips.text.includes("ApiKeyId = ?"), "key-specific rows only");
    eq(ips.params, ["admin1", 7, 5], "revoked by the admin, for this key");
  });

  await check("a key that does not belong to the broker is not deleted", async () => {
    const db = fakeDb(keyRow(), { deleteRows: 0 });
    const deleted = await ApiKeys.deleteApiKey(db, 7, 5, "admin1");
    eq(deleted, false);
    ok(
      !db.calls.some((c) => c.text.startsWith("UPDATE broker_api_ips")),
      "nothing else was touched"
    );
  });


  // -------------------------------------------------------------------------
  // 2) The admin routes over a real Express app
  // -------------------------------------------------------------------------
  const state = {
    role: 1,
    key: keyRow(),
    queries: [],
    updates: [],
    deletes: [],
    ipUpdates: [],
  };

  function wireDb() {
    return {
      query: async (sql, params) => {
        const text = String(sql).replace(/\s+/g, " ").trim();
        state.queries.push({ text, params });
        if (text.startsWith("SELECT t.Username")) {
          return [
            [
              {
                Username: state.role === 1 ? "admin1" : "worker1",
                Role: state.role,
                Status: "active",
                BrokerId: null,
                Deleted: 0,
              },
            ],
            {},
          ];
        }
        if (text.startsWith("SELECT id, BrokerId, Label, Scopes")) {
          return [state.key ? [{ ...state.key }] : [], {}];
        }
        if (text.startsWith("UPDATE broker_api_keys SET RevokedAt")) {
          state.updates.push({ kind: "revoke", text, params });
          return [{ affectedRows: state.key ? 1 : 0 }, {}];
        }
        if (text.startsWith("UPDATE broker_api_keys SET")) {
          state.updates.push({ kind: "edit", text, params });
          return [{ affectedRows: 1 }, {}];
        }
        if (text.startsWith("DELETE FROM broker_api_keys")) {
          state.deletes.push({ text, params });
          return [{ affectedRows: state.key ? 1 : 0 }, {}];
        }
        if (text.startsWith("UPDATE broker_api_ips")) {
          state.ipUpdates.push({ text, params });
          return [{ affectedRows: 1 }, {}];
        }
        return [[], {}];
      },
    };
  }

  async function withApp(fn) {
    const app = express();
    app.use(express.json());
    app.use(createBrokerApiKeysRouter(wireDb()));
    const server = app.listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
      return await fn(base);
    } finally {
      if (typeof server.closeAllConnections === "function") {
        server.closeAllConnections();
      }
      await new Promise((resolve) => server.close(resolve));
    }
  }

  async function call(base, method, path, body) {
    const response = await fetch(base + path, {
      method,
      headers: {
        Authorization: "Bearer test-token",
        "Content-Type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    let data = null;
    try {
      data = await response.json();
    } catch {
      data = null;
    }
    return { status: response.status, body: data };
  }

  function reset(role = 1, key = keyRow()) {
    state.role = role;
    state.key = key;
    state.queries = [];
    state.updates = [];
    state.deletes = [];
    state.ipUpdates = [];
  }


  await check("PATCH /brokers/:id/api-keys/:keyId trims the scopes", async () => {
    reset();
    await withApp(async (base) => {
      const r = await call(base, "PATCH", "/brokers/7/api-keys/5", {
        scopes: ["insurance-requests:read", "order-types:read"],
        label: "Trimmed",
        hidePrices: false,
        expiresAt: "",
      });
      eq(r.status, 200);
      eq(
        r.body.apiKey.scopes,
        ["insurance-requests:read", "order-types:read"],
        "scopes in the answer"
      );
      const edit = state.updates.find((u) => u.kind === "edit");
      ok(edit, "an UPDATE was issued");
      ok(
        edit.params.includes("insurance-requests:read,order-types:read"),
        "stored as a comma list"
      );
      eq(state.deletes.length, 0, "nothing deleted");
    });
  });

  await check("PATCH refuses an empty scope list and a revoked key", async () => {
    reset();
    await withApp(async (base) => {
      const empty = await call(base, "PATCH", "/brokers/7/api-keys/5", {
        scopes: [],
      });
      eq(empty.status, 400);
      eq(empty.body.error, "At least one scope is required");
    });
    reset(1, keyRow({ RevokedAt: "2026-12-01 10:00:00" }));
    await withApp(async (base) => {
      const revoked = await call(base, "PATCH", "/brokers/7/api-keys/5", {
        scopes: ["blancs:read"],
      });
      eq(revoked.status, 409);
      eq(revoked.body.error, "Revoked API key cannot be edited");
    });
  });

  await check("DELETE ...?purge=1 deletes the key; a plain DELETE revokes it", async () => {
    reset();
    await withApp(async (base) => {
      const purged = await call(base, "DELETE", "/brokers/7/api-keys/5?purge=1");
      eq(purged.status, 200);
      eq(purged.body.message, "API key deleted");
      eq(state.deletes.length, 1, "the row is removed");
      eq(state.deletes[0].params, [5, 7], "this broker's key");
      eq(state.updates.length, 0, "not a revoke");
      eq(state.ipUpdates.length, 1, "its IP rows are revoked");
    });

    reset();
    await withApp(async (base) => {
      const revoked = await call(base, "DELETE", "/brokers/7/api-keys/5");
      eq(revoked.status, 200);
      eq(revoked.body.message, "API key revoked");
      eq(state.deletes.length, 0, "the row is kept");
      ok(
        state.updates.some((u) => u.kind === "revoke"),
        "the revoke UPDATE was issued"
      );
    });
  });

  await check("purge of a missing key is a 404, not a silent success", async () => {
    reset(1, null);
    await withApp(async (base) => {
      const r = await call(base, "DELETE", "/brokers/7/api-keys/5?purge=1");
      eq(r.status, 404);
      eq(r.body.error, "API key not found for this broker");
      eq(state.ipUpdates.length, 0, "no IP row was touched");
    });
  });

  await check("employees cannot PATCH or purge a key", async () => {
    reset(2);
    await withApp(async (base) => {
      const patch = await call(base, "PATCH", "/brokers/7/api-keys/5", {
        scopes: ["blancs:read"],
      });
      eq(patch.status, 403, "PATCH is admin-only");
      const purge = await call(base, "DELETE", "/brokers/7/api-keys/5?purge=1");
      eq(purge.status, 403, "purge is admin-only");
      eq(state.updates.length + state.deletes.length, 0, "nothing changed");
    });
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

