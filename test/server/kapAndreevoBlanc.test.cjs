"use strict";

// Node test for the OFFICE BLANC BORROWING EXEMPTION.
//
// Three small brokers - codes 3,6 / 1,11 / 1,27 - keep no blanc batches of their
// own: the blancs they sell are the office's, handed out at the walk-in border
// crossings (Kap Andreevo and Lesovo). A policy for one of them may therefore
// carry a blanc from either crossing's batches even though it is in none of the
// broker's own (see canUseOfficeBlanc in the real
// InsuranceServer/Requests/Brokers.js, loaded here through test/serverPath.cjs).
//
// The three are named in that file, by CODE, in KAP_ANDREEVO_BLANC_BORROWER_CODES.
// They used to come from an environment variable that was read while the module
// loaded - before main.js loads `.env` - so on a server that was not started with
// `--env-file` the list was empty and the three brokers got the hard "belongs to
// another broker's blanc batches" error on every office blanc. There is no
// environment variable any more, and one test below pins that down.
//
// The Bulins portal issues the blanc from the account of the crossing the worker
// is logged in at, so the same lead can arrive with a Kap Andreevo blanc or a
// Lesovo one. Both crossings are "our office" and both must lend; a blanc held by
// any OTHER broker is still refused.
//
// Run with:  node test/server/kapAndreevoBlanc.test.cjs   (or: npm test)

const fs = require("fs");
const vm = require("vm");
const { serverFile } = require("../serverPath.cjs");

const BROKERS_JS = serverFile("Requests", "Brokers.js");

// --- the fixture: one office, three borrowers, one unrelated broker ----------
// The database stores a broker code with a comma ("3,6") while an admin reads and
// types it with a dot ("3.6"); both must be recognised.
function resetDb() {
  return {
    brokers: [
      { id: 8, Name: "Beysim", Code: "1,11" },
      { id: 22, Name: "Kadri", Code: "1,27" },
      { id: 35, Name: "Varna", Code: "3,6" },
      { id: 36, Name: "Lesovo", Code: "4,2" },
      { id: 37, Name: "KapAndreevo", Code: "2,10" },
      { id: 2, Name: "Ahmed", Code: "1,2" },
    ],
    // [BrokerId, RangeStart, RangeEnd]
    batches: [
      [37, 1000, 1099], // the office's blancs
      [37, 5000, 5099], // a second, later batch
      [2, 2000, 2099], // another broker's blancs
      [36, 3000, 3099], // Lesovo keeps its own
    ],
  };
}

let db = resetDb();

const flat = (s) => String(s).replace(/\s+/g, " ").trim();
const brokerById = (id) => db.brokers.find((b) => b.id === Number(id));

// The exemption only issues this one statement: every batch that contains the
// blanc, with the owner's name and the code of the broker the policy is written
// for.
async function query(sql, params = []) {
  const s = flat(sql);
  const p = params || [];

  if (s.startsWith("SELECT t.Code AS TargetCode, o.id AS OwnerId")) {
    if (!/ON bb\.RangeStart <= \? AND bb\.RangeEnd >= \?/.test(s)) {
      throw new Error("the exemption must filter the batches by the blanc: " + s);
    }
    const [numeric, , targetId] = p;
    const target = brokerById(targetId);
    if (!target) return [[]];
    return [
      db.batches
        .filter(([, start, end]) => start <= numeric && end >= numeric)
        .map(([brokerId]) => ({
          TargetCode: target.Code,
          OwnerId: brokerId,
          OwnerName: (brokerById(brokerId) || {}).Name ?? null,
          OwnerCode: (brokerById(brokerId) || {}).Code ?? null,
        })),
    ];
  }
  // blancInBrokerBatches
  if (
    s.startsWith(
      "SELECT id FROM broker_blanc_batches WHERE BrokerId = ? AND RangeStart <= ? AND RangeEnd >= ?"
    )
  ) {
    const [brokerId, numeric] = p;
    return [
      db.batches.filter(
        ([id, start, end]) =>
          id === Number(brokerId) && start <= numeric && end >= numeric
      ),
    ];
  }
  // findBlancOwners / findOtherBrokerWithBlanc: every owner with its code.
  if (s.startsWith("SELECT bb.BrokerId AS id, br.Name AS name, br.Code AS code")) {
    const [brokerId, numeric] = p;
    const rows = db.batches
      .filter(
        ([id, start, end]) =>
          id !== Number(brokerId) && start <= numeric && end >= numeric
      )
      .map(([id]) => ({
        id,
        name: (brokerById(id) || {}).Name ?? "",
        code: (brokerById(id) || {}).Code ?? null,
      }));
    return [rows];
  }
  throw new Error("unexpected SQL in test: " + s);
}

const fakeConn = { query };

// --- load the real server module --------------------------------------------
const STUBS = {
  "../db/legacy-upgrades.js": require("../serverStubs.cjs").legacyUpgradesStub(),
  // The server file is loaded for real; the modules it loads at start-up that
  // this test does not exercise get the shared harmless stub (test/serverStubs.cjs).
  "../db/brokerBillingEmails.js": require("../serverStubs.cjs").brokerBillingEmailsStub(),
  express: {
    Router: () => ({
      get() {},
      post() {},
      put() {},
      patch() {},
      delete() {},
      use() {},
    }),
  },
  "./Auth.js": {
    requireAuth: () => (req, res, next) => next(),
    requireRole: () => (req, res, next) => next(),
  },
  "../db/BrokerInfo.js": {
    EuroPricing: {},
    seedBrokerTariffsIfMissing: async () => 0,
    isSubBrokerName: () => false,
    SubBrokers: new Set(),
  },
  "./CurrentCash.js": {
    toDecimal: (v) => (Number.isFinite(Number(v)) ? Number(v) : null),
    recordCashMovement: async () => {},
    normalizeCurrency: (c) => c || "EUR",
    normalizeBranch: (b) => b || "",
    clientLocalDateTime: () => "2026-12-02 10:00:00",
    parseClientDateTime: (v) => v || null,
    resolvePickedTime: () => ({ time: "" }),
  },
  "./PaymentSchedule.js": { getSchedule: () => ({}) },
  "../db/brokerPayments.js": {
    ensureBrokerPaymentsTable: async () => {},
    recordBrokerPayment: async () => {},
    syncBrokerPaymentFromMovement: async () => {},
    sumBrokerPayments: async () => 0,
  },
};

// The exemption is fixed in the server file; it must not depend on any
// environment variable. Clear the old one so a leftover value in a shell cannot
// make these tests pass by accident.
delete process.env.KAP_ANDREEVO_BLANC_BORROWERS;

const mod = { exports: {} };
const CTX = { console, module: mod, exports: mod.exports, Buffer, process };
CTX.require = (id) => {
  if (!Object.prototype.hasOwnProperty.call(STUBS, id)) {
    throw new Error("unexpected require in Brokers.js: " + id);
  }
  return STUBS[id];
};
vm.createContext(CTX);
vm.runInContext(fs.readFileSync(BROKERS_JS, "utf8"), CTX, {
  filename: "Requests/Brokers.js",
});
const M = mod.exports;
if (typeof M.canUseKapAndreevoBlanc !== "function") {
  console.error("canUseKapAndreevoBlanc is not exported - server file changed?");
  process.exit(1);
}

// --- tiny assert helpers -----------------------------------------------------
let passed = 0;
let failed = 0;
async function check(name, fn) {
  db = resetDb();
  try {
    await fn();
    passed++;
    console.log("  PASS  " + name);
  } catch (err) {
    failed++;
    console.log("  FAIL  " + name + "  -> " + err.message);
  }
}
function eq(actual, expected, msg) {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error(`${msg}: expected ${b}, got ${a}`);
}
function ok(cond, msg) {
  if (!cond) throw new Error(msg);
}

const borrow = (brokerId, blanc) =>
  M.canUseKapAndreevoBlanc(fakeConn, brokerId, blanc);

(async () => {
  console.log("Office blanc borrowers (3.6 / 1.11 / 1.27)");

  await check("the three listed codes may use the office's blancs", async () => {
    // The fixture stores the codes the way the database does, with a comma.
    eq(await borrow(35, "1050"), true, "3,6");
    eq(await borrow(8, "1050"), true, "1,11");
    eq(await borrow(22, "1050"), true, "1,27");
    eq(await borrow(35, "5099"), true, "a blanc of the later batch");
  });

  await check("both office crossings lend their blancs", async () => {
    // Lesovo (4,2) owns its own batches too, and the Bulins portal can issue a
    // Lesovo blanc for the same lead when the worker is logged in there.
    eq(await borrow(35, "3050"), true, "3,6 on a Lesovo blanc");
    eq(await borrow(8, "3050"), true, "1,11 on a Lesovo blanc");
    eq(await borrow(22, "3050"), true, "1,27 on a Lesovo blanc");
    // Lesovo is not a borrower itself (its code is not in the list).
    eq(await borrow(36, "3050"), false, "Lesovo is not a borrower");
  });

  await check("a broker with another code is not exempt", async () => {
    eq(await borrow(36, "1050"), false, "Lesovo (4,2)");
    eq(await borrow(2, "1050"), false, "Ahmed (1,2)");
    // A code is the only thing that matters: renaming the broker keeps it.
    db.brokers.find((b) => b.id === 35).Name = "Renamed";
    eq(await borrow(35, "1050"), true, "the code still matches");
    // ... and changing the code turns the exemption off until the list follows.
    db.brokers.find((b) => b.id === 35).Code = "9,9";
    eq(await borrow(35, "1050"), false, "unknown code");
    db.brokers.find((b) => b.id === 36).Code = null;
    eq(await borrow(36, "1050"), false, "no code at all");
  });

  await check("no environment variable is involved", async () => {
    // The list is fixed in Brokers.js. Setting or clearing the old variable -
    // which the office does not deploy - must change nothing.
    process.env.KAP_ANDREEVO_BLANC_BORROWERS = "kadri,beysim,varna";
    eq(await borrow(35, "1050"), true, "still exempt");
    eq(await borrow(36, "1050"), false, "still refused");
    process.env.KAP_ANDREEVO_BLANC_BORROWERS = "";
    eq(await borrow(8, "1050"), true, "an empty variable does not disable it");
    delete process.env.KAP_ANDREEVO_BLANC_BORROWERS;
    eq(await borrow(22, "1050"), true, "and without it the three still borrow");
    eq(
      [...M.KAP_ANDREEVO_BLANC_BORROWERS].sort().join("|"),
      "1.11|1.27|3.6",
      "the three codes, hard-coded in the server file"
    );
  });

  await check("only the office lends: another broker's blanc is refused", async () => {
    eq(await borrow(8, "2050"), false, "Ahmed's blanc");
    eq(
      await M.findOtherBrokerWithBlanc(fakeConn, 8, "2050"),
      { id: 2, name: "Ahmed" },
      "the owner is still reported"
    );
    eq(await borrow(8, "150"), false, "a blanc in no batch at all");
    eq(await borrow(8, "abc"), false, "not a number");
    eq(await borrow(0, "1050"), false, "no broker");
  });

  await check("the office is recognised in Cyrillic too", async () => {
    db.brokers.find((b) => b.id === 37).Name = "ГКПП Капитан Андреево";
    eq(await borrow(8, "1050"), true, "renamed Kap Andreevo row");
    db.brokers.find((b) => b.id === 37).Name = "Kap Andreevo";
    eq(await borrow(8, "1050"), true, "spaced Latin name");
    db.brokers.find((b) => b.id === 36).Name = "ГКПП Лесово";
    eq(await borrow(8, "3050"), true, "Cyrillic Lesovo row");
  });

  await check("the office code identifies the lender even after a rename", async () => {
    // The code is the stable identifier an admin sees: renaming the row to
    // something none of the name patterns knows must not switch the exemption
    // off, because the blanc is still the office's.
    db.brokers.find((b) => b.id === 37).Name = "New office name";
    eq(await borrow(8, "1050"), true, "by code 2,10");
    db.brokers.find((b) => b.id === 36).Name = "Another office name";
    eq(await borrow(8, "3050"), true, "by code 4,2");
    // A row that is neither an office name nor an office code does not lend.
    db.brokers.find((b) => b.id === 2).Name = "Ahmed";
    eq(await borrow(8, "2050"), false, "a normal broker still refuses");
  });

  await check("a blanc the borrower already holds needs no borrowing", async () => {
    // The broker's own blanc, handed out inside the office range (legacy
    // overlap): the owner list ignores the borrower's own batches.
    db.batches.push([35, 1050, 1050]);
    eq(await borrow(35, "1050"), true, "own batch plus the office's");
    eq(await M.blancInBrokerBatches(fakeConn, 35, "1050"), true, "it holds it");
  });

  await check(
    "a blanc held by the office AND another broker is not borrowed",
    async () => {
      db.batches.push([2, 1050, 1050]); // Ahmed claims the same number
      eq(await borrow(8, "1050"), false, "two owners, one is not the office");
    }
  );

  await check("isKapAndreevoBlancBorrower matches the codes only", async () => {
    eq(M.isKapAndreevoBlancBorrower("3,6"), true, "as the database stores it");
    eq(M.isKapAndreevoBlancBorrower("3.6"), true, "as the list shows it");
    eq(M.isKapAndreevoBlancBorrower(" 1,11 "), true, "spaced");
    eq(M.isKapAndreevoBlancBorrower("4,2"), false, "Lesovo");
    eq(M.isKapAndreevoBlancBorrower(""), false, "empty");
    eq(M.isKapAndreevoBlancBorrower(null), false, "no code");
  });

  await check("isOfficeBlancLender names the office crossings only", async () => {
    eq(M.isOfficeBlancLender("KapAndreevo"), true, "seeded name");
    eq(M.isOfficeBlancLender(" Kap Andreevo "), true, "spaced");
    eq(M.isOfficeBlancLender("ГКПП Капитан Андреево"), true, "Cyrillic");
    eq(M.isOfficeBlancLender("Kap.andreevo"), true, "dotted Latin form");
    eq(M.isOfficeBlancLender("Kap. Andreevo"), true, "spaced dotted form");
    eq(M.isOfficeBlancLender("Lesovo"), true, "Lesovo");
    eq(M.isOfficeBlancLender("ГКПП Лесово"), true, "Cyrillic Lesovo");
    eq(M.isOfficeBlancLender("", "2,10"), true, "Kap Andreevo by code");
    eq(M.isOfficeBlancLender("", "4,2"), true, "Lesovo by code");
    eq(M.isOfficeBlancLender("Some other broker"), false, "a normal broker");
    eq(M.isOfficeBlancLender("Some other broker", "1,2"), false, "with a code");
    eq(M.isOfficeBlancLender(""), false, "empty");
  });

  await check("findBlancOwners lists every owner with its code", async () => {
    eq(
      await M.findBlancOwners(fakeConn, 8, "2050"),
      [{ id: 2, name: "Ahmed", code: "1,2" }],
      "one owner, with the code the exemption needs"
    );
    db.batches.push([36, 2000, 2099]);
    eq(
      (await M.findBlancOwners(fakeConn, 8, "2050")).map((row) => row.id),
      [2, 36],
      "two owners"
    );
    eq(await M.findBlancOwners(fakeConn, 8, "150"), [], "no batch");
    eq(await M.findBlancOwners(fakeConn, 8, "abc"), [], "not a number");
  });

  await check("findOfficeBlancOwners means 'our office only'", async () => {
    eq(
      (await M.findOfficeBlancOwners(fakeConn, 2, "1050")).map((row) => row.id),
      [37],
      "a Kap Andreevo blanc"
    );
    eq(
      (await M.findOfficeBlancOwners(fakeConn, 8, "3050")).map((row) => row.id),
      [36],
      "a Lesovo blanc"
    );
    eq(
      await M.findOfficeBlancOwners(fakeConn, 2, "2050"),
      null,
      "another broker's blanc is not the office's"
    );
    eq(
      await M.findOfficeBlancOwners(fakeConn, 2, "150"),
      null,
      "a blanc in no batch"
    );
    // The broker's own batch does not stop the office from lending it.
    db.batches.push([2, 1050, 1050]);
    eq(
      (await M.findOfficeBlancOwners(fakeConn, 2, "1050")).map((row) => row.id),
      [37],
      "own + office is still office-only"
    );
    // ... but a second, ordinary owner does.
    db.batches.push([8, 1050, 1050]);
    eq(
      await M.findOfficeBlancOwners(fakeConn, 2, "1050"),
      null,
      "office + another broker is never borrowed"
    );
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
// __END__
