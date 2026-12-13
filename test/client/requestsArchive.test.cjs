"use strict";

// Node test for the day rule of the decided broker requests
// (renderer/requestsArchive.js): once a request is accepted or declined its card
// leaves the dashboard, stays hidden-but-searchable for the rest of its day and
// drops off the search list when the date changes - the same rule the handled
// email cards follow. Runs the REAL renderer file in a vm.
//
// Run with:  node test/client/requestsArchive.test.cjs   (or: npm test)

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const CTX = { console };
vm.createContext(CTX);
vm.runInContext(
  fs.readFileSync(
    path.join(__dirname, "..", "..", "renderer", "requestsArchive.js"),
    "utf8"
  ),
  CTX,
  { filename: "requestsArchive.js" }
);
const {
  requestArchiveDayKey,
  requestIsDecided,
  requestArchiveAt,
  requestCardState,
} = CTX;

let passed = 0;
let failed = 0;
function check(name, fn) {
  try {
    fn();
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
function ok(value, label) {
  if (!value) throw new Error(label || "expected a truthy value");
}

// Every instant is built in LOCAL time, like the office's clock, so the test does
// not depend on the machine's time zone.
const TODAY = new Date(2026, 11, 5, 9, 0, 0).getTime(); // 5 Dec 2026, 09:00
const NOW = new Date(2026, 11, 5, 14, 30, 0).getTime(); // later the same day
const LATE_TODAY = new Date(2026, 11, 5, 23, 59, 0).getTime();
const TOMORROW = new Date(2026, 11, 6, 0, 1, 0).getTime(); // the date changed
const YESTERDAY = new Date(2026, 11, 4, 9, 0, 0).getTime();

// The server sends ISO strings (UTC); this is what the client really receives.
function iso(ms) {
  return new Date(ms).toISOString();
}

// A request as GET /requests returns it, pending and untouched unless overridden.
function request(overrides) {
  return {
    id: 1,
    status: "pending",
    subject: "Policy for CA 1234 AB",
    body: "Please issue a policy.",
    createdAt: iso(YESTERDAY),
    statusChangedAt: null,
    updatedAt: iso(YESTERDAY),
    ...overrides,
  };
}

console.log("Decided broker requests");

check("the day key is the local calendar day", () => {
  eq(requestArchiveDayKey(NOW), "2026-12-05", "epoch ms");
  eq(requestArchiveDayKey(LATE_TODAY), "2026-12-05", "late the same day");
  eq(requestArchiveDayKey(TOMORROW), "2026-12-06", "next day");
  eq(requestArchiveDayKey(iso(NOW)), "2026-12-05", "ISO string in local time");
  eq(requestArchiveDayKey(new Date(NOW)), "2026-12-05", "Date object");
  eq(requestArchiveDayKey("2026-12-05"), "2026-12-05", "date-only string");
});

check("an unusable time falls back, and is empty without a fallback", () => {
  eq(requestArchiveDayKey(null, NOW), "2026-12-05", "null falls back to now");
  eq(requestArchiveDayKey("", NOW), "2026-12-05", "empty string");
  eq(requestArchiveDayKey("not a date", NOW), "2026-12-05", "garbage");
  eq(requestArchiveDayKey(undefined, NOW), "2026-12-05", "undefined");
  eq(requestArchiveDayKey(null), "", "no fallback");
});

check("a pending request is queue work, whenever it arrived", () => {
  eq(requestCardState(request(), { now: NOW }), "queue", "arrived yesterday");
  eq(
    requestCardState(request({ createdAt: iso(TODAY) }), { now: NOW }),
    "queue",
    "arrived today"
  );
  eq(requestCardState(request(), { now: TOMORROW }), "queue", "still waiting");
  // An older payload without a status must never hide a live card.
  eq(
    requestCardState(request({ status: undefined }), { now: NOW }),
    "queue",
    "no status"
  );
});

check("only pending counts as undecided", () => {
  eq(requestIsDecided(request()), false, "pending");
  eq(requestIsDecided(request({ status: " Pending " })), false, "spaced/cased");
  eq(requestIsDecided(request({ status: undefined })), false, "missing");
  eq(requestIsDecided(request({ status: "approved" })), true, "approved");
  eq(requestIsDecided(request({ status: "rejected" })), true, "rejected");
  eq(requestIsDecided(request({ status: "cancelled" })), true, "withdrawn");
});

check("a request decided the day it arrived stays hidden but searchable", () => {
  const approved = request({
    status: "approved",
    createdAt: iso(TODAY),
    statusChangedAt: iso(NOW),
    updatedAt: iso(NOW),
  });
  eq(requestCardState(approved, { now: NOW }), "archive", "approved today");
  const rejected = request({
    status: "rejected",
    createdAt: iso(TODAY),
    statusChangedAt: iso(NOW),
    updatedAt: iso(NOW),
  });
  eq(requestCardState(rejected, { now: NOW }), "archive", "rejected today");
  // The rest of the day does not change anything...
  eq(requestCardState(approved, { now: LATE_TODAY }), "archive", "late today");
  // ...but the next date does: it drops off the search list.
  eq(requestCardState(approved, { now: TOMORROW }), "expired", "after midnight");
  eq(
    requestCardState(rejected, { now: TOMORROW }),
    "expired",
    "rejected after midnight"
  );
});

check("a request that waited overnight is kept for the day it is decided", () => {
  const decidedToday = request({
    status: "approved",
    createdAt: iso(YESTERDAY),
    statusChangedAt: iso(TODAY),
    updatedAt: iso(TODAY),
  });
  eq(requestCardState(decidedToday, { now: NOW }), "archive", "decided today");
  eq(
    requestCardState(decidedToday, { now: TOMORROW }),
    "expired",
    "yesterday's decision is gone"
  );
});

check("a request decided on an earlier day is not on the dashboard at all", () => {
  const decidedYesterday = request({
    status: "rejected",
    createdAt: iso(YESTERDAY),
    statusChangedAt: iso(YESTERDAY),
    updatedAt: iso(YESTERDAY),
  });
  eq(
    requestCardState(decidedYesterday, { now: NOW }),
    "expired",
    "older decision"
  );
  // Without statusChangedAt the last change still dates the decision.
  const noStatusTime = request({
    status: "rejected",
    createdAt: iso(YESTERDAY),
    statusChangedAt: null,
    updatedAt: iso(YESTERDAY),
  });
  eq(requestCardState(noStatusTime, { now: NOW }), "expired", "updatedAt only");
});

check("a decision just after midnight keeps the card until the next date", () => {
  const overnight = request({
    status: "approved",
    createdAt: iso(new Date(2026, 11, 4, 23, 50, 0).getTime()),
    statusChangedAt: iso(new Date(2026, 11, 5, 0, 10, 0).getTime()),
    updatedAt: iso(new Date(2026, 11, 5, 0, 10, 0).getTime()),
  });
  eq(requestCardState(overnight, { now: TODAY }), "archive", "decided today");
  eq(requestCardState(overnight, { now: TOMORROW }), "expired", "next date");
});

check("a withdrawn request follows exactly the same rule", () => {
  const cancelled = request({
    status: "cancelled",
    createdAt: iso(TODAY),
    statusChangedAt: iso(NOW),
    updatedAt: iso(NOW),
  });
  eq(requestCardState(cancelled, { now: NOW }), "archive", "today");
  eq(requestCardState(cancelled, { now: TOMORROW }), "expired", "next date");
});

check("a decided request without usable times is hidden, never dropped", () => {
  const undated = request({
    status: "approved",
    createdAt: null,
    statusChangedAt: null,
    updatedAt: null,
  });
  // It cannot be proven to belong to an earlier day, so it is treated as
  // decided today: hidden from the queue, still searchable. (The server always
  // sends createdAt, so this only guards against a broken payload.)
  eq(requestCardState(undated, { now: NOW }), "archive", "today");
  eq(requestCardState(undated, { now: TOMORROW }), "archive", "undated");
});

check("the archive is ordered by when the request was decided", () => {
  const early = request({
    status: "approved",
    createdAt: iso(TODAY),
    statusChangedAt: iso(TODAY),
    updatedAt: iso(TODAY),
  });
  const late = request({
    status: "rejected",
    createdAt: iso(YESTERDAY),
    statusChangedAt: iso(NOW),
    updatedAt: iso(NOW),
  });
  const sorted = [early, late].sort(
    (a, b) => requestArchiveAt(b) - requestArchiveAt(a)
  );
  eq(sorted.map((item) => item.status), ["rejected", "approved"], "newest first");
});

check("the decision time is preferred, then the last change, then arrival", () => {
  eq(
    requestArchiveAt(
      request({
        createdAt: iso(YESTERDAY),
        updatedAt: iso(TODAY),
        statusChangedAt: iso(NOW),
      })
    ),
    NOW,
    "statusChangedAt"
  );
  eq(
    requestArchiveAt(request({ createdAt: iso(YESTERDAY), updatedAt: iso(TODAY) })),
    TODAY,
    "updatedAt"
  );
  eq(
    requestArchiveAt(request({ createdAt: iso(YESTERDAY), updatedAt: null })),
    YESTERDAY,
    "createdAt"
  );
  eq(
    requestArchiveAt(
      request({ createdAt: null, updatedAt: null, statusChangedAt: null })
    ),
    0,
    "nothing usable"
  );
  eq(requestArchiveAt(null), 0, "no request");
});

check("a missing request is treated as an empty pending card", () => {
  eq(requestCardState(null, { now: NOW }), "queue", "null");
  eq(requestCardState(undefined, { now: NOW }), "queue", "undefined");
});

// ---------------------------------------------------------------------------
// The dashboard wiring (WorkPage.js): the section that owns the request cards,
// run for real in a vm against a tiny DOM stub (like annulledAndOwnSalary.test.cjs
// does for the annulled tab). api() is a canned server, so the checks are about
// what the page does with the answer.
// ---------------------------------------------------------------------------

const WORKPAGE = fs.readFileSync(
  path.join(__dirname, "..", "..", "renderer", "WorkPage", "WorkPage.js"),
  "utf8"
);
const SECTION_START = WORKPAGE.indexOf("const requestCards = new Map();");
const SECTION_END = WORKPAGE.indexOf(
  "function requestCardMatchesQuery",
  SECTION_START
);
const SECTION = WORKPAGE.slice(SECTION_START, SECTION_END);
if (SECTION_START < 0 || SECTION_END < 0 || !SECTION) {
  // A renamed function or a moved section must fail loudly, not silently test
  // nothing at all.
  throw new Error("WorkPage.js: the broker-request section was not found");
}

function node(tag, text, attrs) {
  const n = {
    tag,
    text: text === undefined || text === null ? "" : String(text),
    attrs: attrs || {},
    // A real element has both; the request cards write their id into dataset.
    dataset: {},
    offsetWidth: 0,
    children: [],
    classes: [],
    style: {},
    removed: false,
    replacedWith: null,
    appendChild(child) {
      n.children.push(child);
      return child;
    },
    addEventListener() {},
    setAttribute() {},
    remove() {
      n.removed = true;
    },
    replaceWith(other) {
      n.removed = true;
      n.replacedWith = other;
    },
    classList: {
      toggle(name, on) {
        const has = n.classes.indexOf(name) !== -1;
        if (on === undefined ? !has : Boolean(on)) {
          if (!has) n.classes.push(name);
        } else if (has) {
          n.classes.splice(n.classes.indexOf(name), 1);
        }
      },
      add(...names) {
        for (const name of names) {
          if (n.classes.indexOf(name) === -1) n.classes.push(name);
        }
      },
      remove(...names) {
        for (const name of names) {
          const at = n.classes.indexOf(name);
          if (at !== -1) n.classes.splice(at, 1);
        }
      },
      contains(name) {
        return n.classes.indexOf(name) !== -1;
      },
    },
  };
  n.className = (attrs && attrs.class) || "";
  n.classes = n.className ? n.className.split(" ").filter(Boolean) : [];
  return n;
}

// A fresh page: the request section plus the two real helper scripts it uses.
function loadDashboard() {
  const ctx = {
    console,
    userRole: "2", // an office worker sees the same cards as an admin
    renders: 0,
    api: async () => ({ requests: [] }),
    toast() {},
    appConfirm: async () => false,
    formatDateTime: (value) => String(value || ""),
    formatEmailArrival: (ms) => String(ms || ""),
    emailWaitingLabel: (arrivalMs) => String(arrivalMs || ""),
    t: (key) => key,
    el: node,
    // The card builds the broker's note out of a text node, and the arrival
    // highlight is timed; neither needs the rest of a document.
    document: { createTextNode: (text) => node("#text", text) },
    setTimeout: () => 0,
    clearTimeout: () => {},
    renderEmailCardsIfVisible() {
      ctx.renders++;
    },
  };
  vm.createContext(ctx);
  const source =
    fs.readFileSync(
      path.join(__dirname, "..", "..", "renderer", "requestsArchive.js"),
      "utf8"
    ) +
    "\n" +
    fs.readFileSync(
      path.join(__dirname, "..", "..", "renderer", "requestsSearch.js"),
      "utf8"
    ) +
    "\n" +
    // The card reads the request's newest message through these (unread badge,
    // broker note), exactly as WorkPage.html loads them.
    fs.readFileSync(
      path.join(__dirname, "..", "..", "renderer", "requestMessages.js"),
      "utf8"
    ) +
    "\n" +
    // The request card reads its mode (and the panel reads every fact) through
    // the shared parser, exactly as WorkPage.html loads it.
    fs.readFileSync(
      path.join(__dirname, "..", "..", "renderer", "requestInfo.js"),
      "utf8"
    ) +
    "\n" +
    SECTION +
    "\n;globalThis.__dashboard = {" +
    " get cards() { return requestCards; }," +
    " upsertRequestCard, pruneRequestCards, loadBrokerRequests };\n";
  vm.runInContext(source, ctx, { filename: "WorkPage.js (requests)" });
  return ctx;
}

// Real-clock fixtures: the page decides with Date.now().
function minutesAgo(minutes) {
  return new Date(Date.now() - minutes * 60 * 1000).toISOString();
}
function yesterdayIso() {
  return minutesAgo(24 * 60);
}
// A request as GET /requests returns it.
function brokerRequest(overrides) {
  return {
    id: 7,
    status: "pending",
    subject: "Policy for CA 1234 AB",
    body: "Please issue a policy.",
    broker: { id: 3, name: "Broker One", code: "B12" },
    createdAt: minutesAgo(30),
    statusChangedAt: null,
    updatedAt: minutesAgo(30),
    ...overrides,
  };
}

async function checkAsync(name, fn) {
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

(async () => {
  console.log("\nThe dashboard's request cards");

  await checkAsync("an unread message from the broker is shown on the card", async () => {
    const page = loadDashboard();
    page.api = async () => ({
      requests: [
        brokerRequest({
          lastMessage: {
            direction: "client",
            author: "broker1",
            text: "Има ли новини?\nБлагодаря!",
            at: minutesAgo(2),
          },
          seenByOfficeAt: null,
        }),
      ],
    });
    await page.__dashboard.loadBrokerRequests();
    const entry = page.__dashboard.cards.get(7);
    ok(entry, "the card exists");
    ok(
      entry.node.classes.indexOf("email-card-request") !== -1,
      "the card wears the violet request mark"
    );
    ok(
      entry.node.classes.indexOf("email-card-reply") !== -1,
      "and the broker's follow-up adds the amber reply edge as well"
    );
    const text = textOf(entry.node);
    ok(text.indexOf("requests.unreadBrokerMessage") !== -1, "the badge says a message arrived");
    ok(
      text.indexOf("requests.cardChip") === -1,
      "one badge only: the request badge names the state"
    );
    ok(
      text.indexOf("requests.status.pending") === -1,
      "and no awaiting-approval pill"
    );
  });

  await checkAsync("a request that has just arrived wears its plain request chip", async () => {
    const arrivedAt = minutesAgo(30);
    const page = loadDashboard();
    page.api = async () => ({
      requests: [
        brokerRequest({
          // The request's own opening body: nothing has been written since.
          createdAt: arrivedAt,
          updatedAt: arrivedAt,
          lastMessage: {
            direction: "client",
            author: "broker1",
            text: "Моля, издайте полицата.",
            at: arrivedAt,
          },
          seenByOfficeAt: null,
        }),
      ],
    });
    await page.__dashboard.loadBrokerRequests();
    const entry = page.__dashboard.cards.get(7);
    ok(entry, "the card exists");
    const text = textOf(entry.node);
    ok(text.indexOf("requests.cardChip") !== -1, "the request chip names the card");
    ok(
      text.indexOf("requests.unreadBrokerMessage") === -1,
      "no new-message pill on the request's own arrival"
    );
    ok(
      entry.node.classes.indexOf("email-card-reply") === -1,
      "and no amber reply edge - the broker wrote nothing after sending it"
    );
    ok(
      entry.node.classes.indexOf("email-card-request") !== -1,
      "it is still a plain violet request card"
    );
  });

  await checkAsync("a message that arrives while the board is open never animates the card", async () => {
    const page = loadDashboard();
    page.api = async () => ({
      requests: [
        brokerRequest({
          lastMessage: { direction: "employee", text: "Готово е.", at: minutesAgo(20) },
        }),
      ],
    });
    await page.__dashboard.loadBrokerRequests();
    const before = page.__dashboard.cards.get(7).node;
    ok(
      before.classes.indexOf("email-card-request") !== -1,
      "a pending request is a violet request card"
    );
    eq(
      before.classes.indexOf("email-card-reply"),
      -1,
      "and the office wrote last, so no amber reply edge"
    );
    eq(
      before.classes.some((name) => /answer|revive|pulse/.test(name)),
      false,
      "and a card that was merely read never animates"
    );

    page.__dashboard.upsertRequestCard(
      brokerRequest({
        lastMessage: { direction: "client", text: "Има ли новини?", at: minutesAgo(1) },
        seenByOfficeAt: null,
      })
    );
    const node = page.__dashboard.cards.get(7).node;
    ok(
      node.classes.indexOf("email-card-request") !== -1,
      "the new message keeps the violet request mark"
    );
    ok(
      node.classes.indexOf("email-card-reply") !== -1,
      "and the broker's new message marks it amber as well"
    );
    eq(
      node.classes.some((name) => /answer|revive|pulse/.test(name)),
      false,
      "nothing is added to play an animation - the rebuild IS the announcement"
    );
  });

  await checkAsync("a request somebody is working on cannot be worked", async () => {
    const page = loadDashboard();
    page.api = async () => ({
      requests: [
        brokerRequest({
          claimedBy: "broker",
          claimExpiresAt: minutesAgo(-2),
        }),
      ],
    });
    await page.__dashboard.loadBrokerRequests();
    const entry = page.__dashboard.cards.get(7);
    ok(entry, "the card exists");
    ok(
      entry.node.classes.indexOf("email-card-request-claimed") !== -1,
      "the card says so"
    );
    ok(
      entry.node.classes.indexOf("email-card-low-priority") !== -1,
      "and is parked like a low-priority card"
    );
    const text = textOf(entry.node);
    ok(text.indexOf("requests.brokerEditing") !== -1, "the chip names the broker");
    eq(findByClass(entry.node, "request-decline").length, 0, "and it cannot be declined here");
  });

  await checkAsync("an employee's claim marks the card too", async () => {
    const page = loadDashboard();
    page.api = async () => ({
      requests: [
        brokerRequest({ claimedBy: "office", claimExpiresAt: minutesAgo(-2) }),
      ],
    });
    await page.__dashboard.loadBrokerRequests();
    const entry = page.__dashboard.cards.get(7);
    ok(entry, "the card exists");
    ok(
      entry.node.classes.indexOf("email-card-request-claimed") !== -1,
      "the card is marked as claimed"
    );
    ok(
      textOf(entry.node).indexOf("requests.claimed") !== -1,
      "and the badge says who has it"
    );
  });

  await checkAsync("a lapsed claim does not block the card", async () => {
    const page = loadDashboard();
    page.api = async () => ({
      requests: [
        brokerRequest({ claimedBy: "broker", claimExpiresAt: minutesAgo(5) }),
      ],
    });
    await page.__dashboard.loadBrokerRequests();
    eq(
      page.__dashboard.cards.get(7).node.classes.indexOf("email-card-request-claimed"),
      -1,
      "nobody is working on it any more, so it is work again"
    );
  });

  await checkAsync("a pending request keeps its card", async () => {
    const page = loadDashboard();
    page.api = async () => ({ requests: [brokerRequest()] });
    await page.__dashboard.loadBrokerRequests();
    eq(page.__dashboard.cards.size, 1, "one card");
    eq(page.renders > 0, true, "the dashboard is re-rendered");
    const card = page.__dashboard.cards.get(7).node;
    const text = textOf(card);
    ok(text.indexOf("requests.cardChip") !== -1, "one violet badge names the request");
    eq(text.indexOf("requests.status.pending"), -1, "no awaiting-approval pill");
    eq(findByClass(card, "email-card-badge").length, 1, "and no second chip");
    eq(findByClass(card, "request-card-note").length, 0, "and no note box");
  });

  await checkAsync("an accepted request keeps a hidden card for today", async () => {
    const page = loadDashboard();
    page.api = async () => ({
      requests: [
        brokerRequest({
          status: "approved",
          statusChangedAt: minutesAgo(5),
          updatedAt: minutesAgo(5),
        }),
      ],
    });
    await page.__dashboard.loadBrokerRequests();
    eq(page.__dashboard.cards.size, 1, "kept for the search");
  });

  await checkAsync("a request decided on an earlier day gets no card", async () => {
    const page = loadDashboard();
    page.api = async () => ({
      requests: [
        brokerRequest({
          status: "rejected",
          createdAt: yesterdayIso(),
          statusChangedAt: yesterdayIso(),
          updatedAt: yesterdayIso(),
        }),
      ],
    });
    await page.__dashboard.loadBrokerRequests();
    eq(page.__dashboard.cards.size, 0, "not on the dashboard");
  });

  await checkAsync("a card decided today stays, yesterday it goes", async () => {
    const page = loadDashboard();
    page.api = async () => ({ requests: [brokerRequest()] });
    await page.__dashboard.loadBrokerRequests();
    const first = page.__dashboard.cards.get(7);
    eq(Boolean(first), true, "pending card");
    // The map entry is reused, so the node of the pending card is held here.
    const firstNode = first.node;

    // The office declines it a moment later: the card is kept (hidden) and its
    // node is rebuilt, so the pending card's X disappears with it.
    page.api = async () => ({
      requests: [
        brokerRequest({ status: "rejected", statusChangedAt: minutesAgo(1) }),
      ],
    });
    await page.__dashboard.loadBrokerRequests();
    const second = page.__dashboard.cards.get(7);
    eq(Boolean(second), true, "still searchable today");
    eq(second.request.status, "rejected", "decided");
    eq(firstNode.removed, true, "the pending node is replaced");

    // The same request loaded as yesterday's decision (a later day): the card
    // is dropped for good.
    page.api = async () => ({
      requests: [
        brokerRequest({
          status: "rejected",
          createdAt: yesterdayIso(),
          statusChangedAt: yesterdayIso(),
          updatedAt: yesterdayIso(),
        }),
      ],
    });
    await page.__dashboard.loadBrokerRequests();
    eq(page.__dashboard.cards.size, 0, "the card is gone");
    eq(second.node.removed, true, "its node is taken off the screen");
  });

  await checkAsync("pruning at the date change drops the card", async () => {
    const page = loadDashboard();
    page.api = async () => ({
      requests: [
        brokerRequest({ status: "approved", statusChangedAt: minutesAgo(1) }),
      ],
    });
    await page.__dashboard.loadBrokerRequests();
    const entry = page.__dashboard.cards.get(7);
    eq(Boolean(entry), true, "hidden card today");
    // The ticker passes "now" = tomorrow: the day has changed.
    page.__dashboard.pruneRequestCards(Date.now() + 24 * 60 * 60 * 1000);
    eq(page.__dashboard.cards.size, 0, "gone after the date change");
    eq(entry.node.removed, true, "node removed");
  });

  await checkAsync("another PC's decision reaches this dashboard", async () => {
    const page = loadDashboard();
    page.api = async () => ({ requests: [brokerRequest()] });
    await page.__dashboard.loadBrokerRequests();
    // The socket pushes a decided request: upsert applies the same rule.
    page.__dashboard.upsertRequestCard(
      brokerRequest({ status: "approved", statusChangedAt: minutesAgo(1) })
    );
    eq(page.__dashboard.cards.size, 1, "kept and hidden");
    page.__dashboard.upsertRequestCard(
      brokerRequest({
        id: 8,
        status: "approved",
        createdAt: yesterdayIso(),
        statusChangedAt: yesterdayIso(),
        updatedAt: yesterdayIso(),
      })
    );
    eq(page.__dashboard.cards.size, 1, "yesterday's decision is ignored");
  });

  // The rendering checks below have their own loader. Function declarations are
  // hoisted, so the totals can stay the last thing this file prints.
  await runCardsViewChecks();

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
})();

// ---------------------------------------------------------------------------
// The grid itself: the same page section, this time rendering the dashboard, so
// the checks are about what a worker actually sees (emailCardsContainer). It runs
// from the block above, before the totals are printed.
// ---------------------------------------------------------------------------

const CARDS_START = WORKPAGE.indexOf('let emailSearchQuery = "";');
const CARDS_END = WORKPAGE.indexOf("\nfunction emailWaitingLabel(", CARDS_START);
const CARDS_SECTION = WORKPAGE.slice(CARDS_START, CARDS_END);
if (CARDS_START < 0 || CARDS_END < 0 || !CARDS_SECTION) {
  throw new Error("WorkPage.js: the email-card dashboard section was not found");
}

// Every text a node (and its children) carries, so a card can be recognised.
function textOf(n) {
  let out = n.text || "";
  for (const child of n.children || []) out += " " + textOf(child);
  return out;
}
// Every node in the tree that carries `className`.
function findByClass(n, className, found = []) {
  if (String(n.className || "").split(" ").indexOf(className) !== -1) {
    found.push(n);
  }
  for (const child of n.children || []) findByClass(child, className, found);
  return found;
}

// The dashboard with its cards: the real section plus the real helper scripts.
function loadCardsView() {
  const storage = { getItem: () => null, setItem() {}, removeItem() {} };
  const ctx = {
    console,
    el: node,
    t: (key) => key,
    userRole: "2",
    localStorage: storage,
    document: { getElementById: () => null },
    emailCards: new Map(),
    fetchUnreadEmails() {},
    outboxEmailIds: () => new Set(),
    api: async () => ({}),
    refreshEmailCardAges() {},
    isLowPriorityEmailHidden: () => false,
    compareEmailArrival: (a, b) => a - b,
    // createRequestCard writes the same arrival row an email card carries.
    formatEmailArrival: (ms) => String(ms || ""),
    emailWaitingLabel: () => "",
    formatDateTime: (value) => String(value || ""),
    toast() {},
    appConfirm: async () => false,
  };
  vm.createContext(ctx);
  const helpers = [
    "requestMessages.js",
    "requestInfo.js",
    "emailThread.js",
    "emailConversation.js",
    "emailAge.js",
    "emailSearch.js",
    "emailArchive.js",
    "requestsSearch.js",
    "requestsArchive.js",
  ].map((name) =>
    fs.readFileSync(path.join(__dirname, "..", "..", "renderer", name), "utf8")
  );
  const source =
    helpers.join("\n") +
    "\n" +
    CARDS_SECTION +
    "\n;globalThis.__cards = {" +
    " build() { return emailCardsContainer(); }," +
    " setQuery(value) { emailSearchQuery = value; }," +
    " upsertRequestCard," +
    " get requestCards() { return requestCards; } };\n";
  vm.runInContext(source, ctx, { filename: "WorkPage.js (dashboard cards)" });
  return ctx.__cards;
}

async function runCardsViewChecks() {
  console.log("\nWhat the dashboard shows");

  await checkAsync("a decided request is off the grid, a pending one stays", async () => {
    const page = loadCardsView();
    page.requestCards.set(1, {
      request: brokerRequest({ subject: "Pending policy" }),
      node: node("div", "pending-card"),
      parked: false,
    });
    page.requestCards.set(2, {
      request: brokerRequest({
        id: 2,
        status: "approved",
        subject: "Approved policy",
        statusChangedAt: minutesAgo(1),
      }),
      node: node("div", "approved-card"),
    });
    const container = page.build();
    const text = textOf(container);
    eq(text.includes("pending-card"), true, "pending card shown");
    eq(text.includes("approved-card"), false, "decided card hidden");
    eq(findByClass(container, "request-archive").length, 0, "no archive block");
  });

  await checkAsync("a claimed request is parked in the low-priority block", async () => {
    const page = loadCardsView();
    page.requestCards.set(1, {
      request: brokerRequest({
        subject: "Claimed policy",
        claimedBy: "office",
        claimExpiresAt: minutesAgo(-2),
      }),
      node: node("div", "claimed-card"),
      parked: true,
    });
    const container = page.build();
    const text = textOf(container);
    eq(text.includes("claimed-card"), true, "the card is shown");
    eq(
      findByClass(container, "email-cards-answered").length,
      1,
      "it sits in the low-priority block"
    );
    eq(text.includes("requests.lowPrioritySection"), true, "with its own heading");
  });

  await checkAsync("a lease that runs out frees the card without a reload", async () => {
    const page = loadCardsView();
    page.upsertRequestCard(
      brokerRequest({ claimedBy: "office", claimExpiresAt: minutesAgo(-2) })
    );
    const entry = page.requestCards.get(7);
    const blocked = findByClass(entry.node, "email-card-open")[0];
    eq(Boolean(blocked && blocked.disabled), true, "the live lease blocks the card");
    eq(entry.parked, true, "and it is parked");

    // The holder's PC died (or the portal was closed without a word): the lease
    // stops being renewed and no server message arrives. The next dashboard
    // render must free the card - the same node used to stay disabled until the
    // page was reloaded.
    entry.request.claimExpiresAt = minutesAgo(5);
    const container = page.build();
    const openBtn = findByClass(container, "email-card-open")[0];
    eq(Boolean(openBtn && openBtn.disabled), false, "the card is clickable again");
    eq(entry.parked, false, "and it is queue work again");
    eq(
      findByClass(container, "email-cards-answered").length,
      0,
      "it left the low-priority block"
    );
    eq(
      textOf(container).includes("requests.claimed"),
      false,
      "the badge no longer says Claimed"
    );
  });

  await checkAsync("a lease taken while the card is on screen parks it", async () => {
    const page = loadCardsView();
    page.upsertRequestCard(brokerRequest());
    const entry = page.requestCards.get(7);
    const open = findByClass(entry.node, "email-card-open")[0];
    eq(Boolean(open && open.disabled), false, "queue work at first");

    // The broker opens the request to correct it: no server message needed, the
    // next render must park the card and stop it from being opened.
    entry.request.claimedBy = "broker";
    entry.request.claimExpiresAt = minutesAgo(-2);
    const container = page.build();
    const openBtn = findByClass(container, "email-card-open")[0];
    eq(Boolean(openBtn && openBtn.disabled), true, "the card cannot be opened");
    eq(entry.parked, true, "and it is parked");
    eq(
      findByClass(container, "email-cards-answered").length,
      1,
      "it sits in the low-priority block"
    );
    eq(
      textOf(container).includes("requests.brokerEditing"),
      true,
      "the badge names the broker's edit"
    );
  });

  await checkAsync("searching finds today's decided request", async () => {
    const page = loadCardsView();
    page.requestCards.set(1, {
      request: brokerRequest({ subject: "Pending policy" }),
      node: node("div", "pending-card"),
      parked: false,
    });
    page.requestCards.set(2, {
      request: brokerRequest({
        id: 2,
        status: "rejected",
        subject: "Rejected policy",
        statusChangedAt: minutesAgo(1),
      }),
      node: node("div", "rejected-card"),
    });
    page.setQuery("Rejected policy");
    const container = page.build();
    const blocks = findByClass(container, "request-archive");
    eq(blocks.length, 1, "its own archive block");
    eq(textOf(blocks[0]).includes("rejected-card"), true, "card found");
    eq(textOf(container).includes("pending-card"), false, "queue filtered");
    // The block says what it is and how long the cards last.
    eq(textOf(blocks[0]).includes("requests.archiveSection"), true, "heading");
    eq(textOf(blocks[0]).includes("requests.archiveHint"), true, "hint");
  });

  await checkAsync("yesterday's decision is not searchable any more", async () => {
    const page = loadCardsView();
    page.requestCards.set(3, {
      request: brokerRequest({
        id: 3,
        status: "rejected",
        subject: "Old policy",
        createdAt: yesterdayIso(),
        statusChangedAt: yesterdayIso(),
        updatedAt: yesterdayIso(),
      }),
      node: node("div", "old-card"),
    });
    page.setQuery("Old policy");
    const container = page.build();
    const text = textOf(container);
    eq(text.includes("old-card"), false, "not found");
    eq(text.includes("email.searchNoResults"), true, "the search says so");
    eq(page.requestCards.size, 0, "the card is dropped, not just hidden");
  });
}






