"use strict";

// Node test for the broker-request cards' list/push race (WorkPage.js).
//
// Clicking a request card takes its lease; going Back gives it back with a
// DELETE that is not awaited, and the server announces the release as
// `request_updated` (unclaimed). A returning dashboard's GET /requests, asked
// for before the release was applied, answers with the card still claimed - the
// stale copy used to overwrite the push and park the released card again.
// Every request push now carries a sequence number and a list answer never
// overrides a push that is newer than the request it was asked at.
//
// This runs the REAL sequence helpers and loadBrokerRequests() in a vm.
//
// Run with:  node test/client/requestCardRefreshRace.test.cjs   (or: npm test)

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const SOURCE = fs
  .readFileSync(
    path.join(__dirname, "..", "..", "renderer", "WorkPage", "WorkPage.js"),
    "utf8"
  )
  .replace(/\r\n/g, "\n");

function blockFrom(marker, endMarker) {
  const start = SOURCE.indexOf(marker);
  const end = SOURCE.indexOf(endMarker, start);
  if (start < 0 || end < 0 || end <= start) {
    throw new Error(`WorkPage.js: block starting "${marker}" not found`);
  }
  return SOURCE.slice(start, end);
}

const STATE_BLOCK = blockFrom(
  "let requestPushSeq = 0;",
  "\nfunction requestStatusLabel("
);
if (!STATE_BLOCK.includes("function requestPushedSince(")) {
  throw new Error("WorkPage.js: request push helpers not found");
}
const LOAD_START = SOURCE.indexOf("async function loadBrokerRequests(");
const LOAD_END = SOURCE.indexOf("\n}", LOAD_START);
if (LOAD_START < 0 || LOAD_END < 0) {
  throw new Error("WorkPage.js: loadBrokerRequests not found");
}
const LOAD_BLOCK = SOURCE.slice(LOAD_START, LOAD_END + 2);

let passed = 0;
let failed = 0;
async function checkAsync(name, fn) {
  try {
    await fn();
    passed++;
    console.log("  PASS  " + name);
  } catch (err) {
    failed++;
    console.log("  FAIL  " + name);
    console.log("        " + ((err && err.message) || err));
  }
}
function ok(value, label) {
  if (!value) throw new Error(label || "expected a truthy value");
}
function eq(actual, expected, label) {
  if (actual !== expected) {
    throw new Error(
      (label || "values differ") + ` (got ${actual}, expected ${expected})`
    );
  }
}

function loadDashboard() {
  const state = { upserted: [], dropped: [], renders: 0 };
  let resolveApi = null;
  const ctx = {
    console,
    userRole: "2",
    requestCards: new Map(),
    requestCardState: () => "queue",
    REQUEST_CARD_EXPIRED: "expired",
    requestArchiveDayKey: () => "2026-12-15",
    upsertRequestCard: (request) => state.upserted.push(request),
    dropRequestCard: (id) => state.dropped.push(id),
    renderEmailCardsIfVisible: () => {
      state.renders += 1;
    },
    api: () =>
      new Promise((resolve) => {
        resolveApi = resolve;
      }),
  };
  vm.createContext(ctx);
  vm.runInContext(
    STATE_BLOCK +
      "\n" +
      LOAD_BLOCK +
      "\n;globalThis.__api = { noteRequestPush, requestPushedSince, loadBrokerRequests, requestPushState, requestPushSeq: () => requestPushSeq };\n",
    ctx,
    { filename: "WorkPage.js (request push/list race)" }
  );
  return {
    ctx,
    state,
    api: ctx.__api,
    answer: (requests) => {
      const done = resolveApi;
      if (!done) throw new Error("no list request in flight");
      resolveApi = null;
      done({ requests });
    },
  };
}

function request(overrides) {
  return {
    id: 7,
    status: "pending",
    subject: "Policy",
    claimedBy: null,
    claimExpiresAt: null,
    ...overrides,
  };
}

(async () => {
  console.log("Broker request cards vs list snapshots");

  await checkAsync("a stale list does not overwrite a lease a push just released", async () => {
    const page = loadDashboard();
    page.ctx.requestCards.set(7, { request: null, node: {} });
    const loading = page.api.loadBrokerRequests();
    // The server releases the lease and announces it while the GET is in flight.
    page.api.noteRequestPush(request({ id: 7 }));
    // The answer was built before the release: its copy is still claimed.
    page.answer([
      request({
        id: 7,
        claimedBy: "office",
        claimExpiresAt: new Date(Date.now() + 120000).toISOString(),
      }),
    ]);
    await loading;
    eq(page.state.upserted.length, 0, "the stale claimed copy was not applied");
    eq(page.state.dropped.length, 0, "the card was not dropped");
    eq(page.ctx.requestCards.has(7), true, "the card is still there");
  });

  await checkAsync("a fresh list still applies the server's copy as before", async () => {
    const page = loadDashboard();
    const loading = page.api.loadBrokerRequests();
    page.answer([
      request({
        id: 7,
        claimedBy: "office",
        claimExpiresAt: new Date(Date.now() + 120000).toISOString(),
      }),
    ]);
    await loading;
    eq(page.state.upserted.length, 1, "the answer is applied");
    eq(page.state.upserted[0].claimedBy, "office", "the lease state travels");
  });

  await checkAsync("a stale list does not drop a card a push just announced", async () => {
    const page = loadDashboard();
    page.ctx.requestCards.set(9, { request: null, node: {} });
    const loading = page.api.loadBrokerRequests();
    // A push arrives for a card the old snapshot did not know about.
    page.api.noteRequestPush(request({ id: 9 }));
    page.answer([]);
    await loading;
    eq(page.state.dropped.length, 0, "the pushed card was not dropped");
    eq(page.ctx.requestCards.has(9), true, "it stays on the dashboard");
  });

  await checkAsync("a fresh list still drops a card the server no longer has", async () => {
    const page = loadDashboard();
    page.ctx.requestCards.set(9, { request: null, node: {} });
    const loading = page.api.loadBrokerRequests();
    page.answer([]);
    await loading;
    eq(page.state.dropped.length, 1, "the unlisted card is dropped");
    eq(page.state.dropped[0], 9, "the right card");
  });

  await checkAsync("pushes an answer already knew about are forgotten", async () => {
    const page = loadDashboard();
    page.api.noteRequestPush(request({ id: 7 }));
    const loading = page.api.loadBrokerRequests();
    page.answer([request({ id: 7 })]);
    await loading;
    eq(page.api.requestPushState.size, 0, "the old push is pruned");
    ok(page.api.requestPushSeq() > 0, "the sequence keeps counting");
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
})();

