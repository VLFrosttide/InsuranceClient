"use strict";

// Node test for the UNDO of an admin's "Fix forgotten shift"
// (db/undo-shift-close.js in InsuranceServer).
//
// The as-of close (POST /currentcash/reset-asof) takes the money a branch held
// at the cutoff out of the live drawer, card balance and Cash from Brokers and
// records it as the closed shift. The undo must put every one of those back and
// remove the close itself - and must refuse when that is not safe.
//
// The test loads the REAL script against an in-memory fake MySQL.
//
// Run with:  node test/server/undoShiftClose.test.cjs   (or: npm test)

const { serverFile } = require("../serverPath.cjs");
const {
  findShiftCloses,
  listShiftCloses,
  planUndo,
  applyUndo,
} = require(serverFile("db", "undo-shift-close.js"));

const CUTOFF = "2026-11-13 23:59:59";
const CASH_REASON = "Current cash reset (shift end)";
const CARD_REASON = "Card balance reset (shift end)";
const ck = (branch, currency) => `${branch}|${currency}`;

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
    console.log("        " + (err && err.stack ? err.stack : err));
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

// The branch exactly as the as-of close leaves it: 100 of the 150 cash, 50 of
// the 80 card and 20 of the 25 broker cash are recorded as the closed shift.
function makeDb() {
  const db = {
    cashResets: [
      { id: 1, Branch: "Branch A", Username: "admin1", Currency: "EUR", KeptAmount: 100, CreatedAt: CUTOFF },
      { id: 2, Branch: "Branch A", Username: "admin1", Currency: "TRY", KeptAmount: 0, CreatedAt: CUTOFF },
    ],
    cardResets: [
      { id: 1, Branch: "Branch A", Username: "admin1", KeptAmount: 50, CreatedAt: CUTOFF },
    ],
    brokerResets: [
      { id: 1, Branch: "Branch A", Username: "admin1", Currency: "EUR", KeptAmount: 20, LastMovementId: 1, CreatedAt: CUTOFF },
    ],
    ledger: [
      { id: 1, Branch: "Branch A", Type: "reduce", Amount: 100, Currency: "EUR", Source: "Cash", Reason: CASH_REASON, CreatedAt: CUTOFF },
      { id: 2, Branch: "Branch A", Type: "reduce", Amount: 50, Currency: "EUR", Source: "Card", Reason: CARD_REASON, CreatedAt: CUTOFF },
    ],
    currentCash: new Map([
      [ck("Branch A", "EUR"), 50],
      [ck("Branch A", "TRY"), 0],
    ]),
    cardParts: new Map([
      [ck("Branch A", "EUR"), 30],
      [ck("Branch A", "TRY"), 0],
    ]),
    cardBalance: new Map([["Branch A", 30]]),
    deleted: [],
  };

  db.query = async (sql, params = []) => {
    const s = String(sql).replace(/\s+/g, " ").trim();
    const p = params || [];

    if (
      s.startsWith(
        "SELECT id, Branch, Username, Currency, KeptAmount, CreatedAt FROM cash_resets"
      )
    ) {
      return [db.cashResets.filter((r) => matches(r, p))];
    }
    if (
      s.startsWith(
        "SELECT id, Branch, Username, KeptAmount, CreatedAt FROM card_resets"
      )
    ) {
      return [db.cardResets.filter((r) => matches(r, p))];
    }
    if (
      s.startsWith(
        "SELECT id, Branch, Username, Currency, KeptAmount, LastMovementId, CreatedAt FROM broker_cash_resets"
      )
    ) {
      return [db.brokerResets.filter((r) => matches(r, p))];
    }

    // --list: the end-of-day closes, newest first.
    if (s.startsWith("SELECT r.Branch, r.CreatedAt")) {
      const branch = s.includes("AND r.Branch = ?") ? p[0] : null;
      const limit = Number(p[p.length - 1]) || 20;
      const groups = new Map();
      for (const r of db.cashResets) {
        if (String(r.CreatedAt).slice(11, 19) !== "23:59:59") continue;
        if (branch && r.Branch !== branch) continue;
        const key = `${r.Branch}|${r.CreatedAt}|${r.Username}`;
        groups.set(key, (groups.get(key) || 0) + Number(r.KeptAmount));
      }
      const rows = [...groups.entries()]
        .map(([key, cash]) => {
          const [b, at, who] = key.split("|");
          const card = db.cardResets.find(
            (c) => c.Branch === b && c.CreatedAt === at
          );
          return {
            Branch: b,
            CreatedAt: at,
            Username: who,
            CashKept: cash,
            CardKept: card ? card.KeptAmount : null,
          };
        })
        .sort((a, b) => String(b.CreatedAt).localeCompare(String(a.CreatedAt)));
      return [rows.slice(0, limit)];
    }

    // A later close check.
    if (s.startsWith("SELECT (SELECT MAX(CreatedAt) FROM cash_resets")) {
      const [branch, cut] = p;
      const latest = (rows) =>
        rows
          .filter(
            (r) => r.Branch === branch && String(r.CreatedAt) > String(cut)
          )
          .map((r) => r.CreatedAt)
          .sort()
          .pop() || null;
      return [
        [
          {
            CashAt: latest(db.cashResets),
            CardAt: latest(db.cardResets),
            BrokerAt: latest(db.brokerResets),
          },
        ],
      ];
    }

    if (
      s.startsWith(
        "SELECT id, Type, Amount, Currency, Source, Reason FROM total_cash_transactions"
      )
    ) {
      const [branch, at, reasonA, reasonB] = p;
      return [
        db.ledger.filter(
          (r) =>
            r.Branch === branch &&
            r.CreatedAt === at &&
            (r.Reason === reasonA || r.Reason === reasonB)
        ),
      ];
    }

    if (s.startsWith("SELECT Currency, CurrentCash FROM current_cash")) {
      const branch = p[1];
      return [
        ["EUR", "TRY"]
          .filter((c) => db.currentCash.has(ck(branch, c)))
          .map((c) => ({
            Currency: c,
            CurrentCash: db.currentCash.get(ck(branch, c)),
          })),
      ];
    }
    if (s.startsWith("SELECT Currency, CardPart FROM total_cash")) {
      const branch = p[1];
      return [
        ["EUR", "TRY"]
          .filter((c) => db.cardParts.has(ck(branch, c)))
          .map((c) => ({
            Currency: c,
            CardPart: db.cardParts.get(ck(branch, c)),
          })),
      ];
    }
    if (s.startsWith("SELECT CardBalance FROM branch_card_balance")) {
      const branch = p[0];
      return [
        db.cardBalance.has(branch)
          ? [{ CardBalance: db.cardBalance.get(branch) }]
          : [],
      ];
    }

    if (s.startsWith("UPDATE current_cash SET CurrentCash = CurrentCash + ?")) {
      const key = ck(p[2], p[3]);
      if (!db.currentCash.has(key)) return [{ affectedRows: 0 }];
      db.currentCash.set(key, Number(db.currentCash.get(key)) + Number(p[0]));
      return [{ affectedRows: 1 }];
    }
    if (s.startsWith("UPDATE total_cash SET CardPart = CardPart + ?")) {
      const key = ck(p[2], p[3]);
      if (!db.cardParts.has(key)) return [{ affectedRows: 0 }];
      db.cardParts.set(key, Number(db.cardParts.get(key)) + Number(p[0]));
      return [{ affectedRows: 1 }];
    }
    if (
      s.startsWith(
        "UPDATE branch_card_balance SET CardBalance = CardBalance + ?"
      )
    ) {
      if (!db.cardBalance.has(p[1])) return [{ affectedRows: 0 }];
      db.cardBalance.set(p[1], Number(db.cardBalance.get(p[1])) + Number(p[0]));
      return [{ affectedRows: 1 }];
    }

    const del = /^DELETE FROM (\w+) WHERE id IN \((.+)\)$/.exec(s);
    if (del) {
      const table = del[1];
      const ids = new Set(p.map(Number));
      const key =
        table === "broker_cash_resets"
          ? "brokerResets"
          : table === "total_cash_transactions"
            ? "ledger"
            : table === "cash_resets"
              ? "cashResets"
              : "cardResets";
      db[key] = db[key].filter((r) => !ids.has(Number(r.id)));
      db.deleted.push({ table, ids: [...ids] });
      return [{ affectedRows: ids.size }];
    }

    throw new Error("fake DB: unhandled SQL -> " + s);
  };

  // WHERE CreatedAt = ? [AND Branch = ?] [AND Username = ?]
  function matches(row, p) {
    if (row.CreatedAt !== p[0]) return false;
    if (p[1] !== undefined && row.Branch !== p[1]) return false;
    if (p[2] !== undefined && row.Username !== p[2]) return false;
    return true;
  }

  return db;
}


console.log("undo shift close: put back what the repair took away");

(async () => {
  await check("the close at a cutoff is found per branch", async () => {
    const db = makeDb();
    const closes = await findShiftCloses(db, { cutoff: CUTOFF });
    eq(closes.length, 1, "one branch");
    eq(closes[0].branch, "Branch A", "branch");
    eq(closes[0].cash.length, 2, "one cash reset row per currency");
    eq(closes[0].card.length, 1, "the card reset row");
    eq(closes[0].broker.length, 1, "the broker reset row");
    eq(closes[0].usernames, ["admin1"], "who closed it");
  });

  await check("another cutoff finds nothing", async () => {
    const db = makeDb();
    eq(
      (await findShiftCloses(db, { cutoff: "2026-11-12 23:59:59" })).length,
      0,
      "no rows"
    );
  });

  await check("--branch and --by narrow the rows", async () => {
    const db = makeDb();
    eq(
      (await findShiftCloses(db, { cutoff: CUTOFF, branch: "Branch B" })).length,
      0,
      "other branch"
    );
    eq(
      (await findShiftCloses(db, { cutoff: CUTOFF, by: "someone" })).length,
      0,
      "other admin"
    );
    eq(
      (
        await findShiftCloses(db, {
          cutoff: CUTOFF,
          branch: "Branch A",
          by: "admin1",
        })
      ).length,
      1,
      "exact match"
    );
  });

  await check("the plan puts the kept amounts back", async () => {
    const db = makeDb();
    const [close] = await findShiftCloses(db, { cutoff: CUTOFF });
    const plan = await planUndo(db, close);
    ok(!plan.error, plan.error);
    eq(
      plan.cash.map((r) => [r.currency, r.kept, r.before, r.after]),
      [
        ["EUR", 100, 50, 150],
        ["TRY", 0, 0, 0],
      ],
      "cash drawer"
    );
    eq(
      plan.cardParts.map((r) => [r.currency, r.delta, r.before, r.after]),
      [["EUR", 50, 30, 80]],
      "card parts"
    );
    eq(
      [plan.cardKept, plan.cardBefore, plan.cardAfter],
      [50, 30, 80],
      "card balance"
    );
    eq(
      plan.broker.map((r) => [r.Currency, r.KeptAmount]),
      [["EUR", 20]],
      "broker reset"
    );
    eq(plan.resetIds, { cash: [1, 2], card: [1], broker: [1] }, "reset rows");
    eq(plan.ledgerIds, [1, 2], "ledger rows");
    eq(db.cashResets.length, 2, "planning writes nothing");
    eq(db.ledger.length, 2, "no ledger row deleted");
  });

  await check("applying restores every balance and deletes the close", async () => {
    const db = makeDb();
    const [close] = await findShiftCloses(db, { cutoff: CUTOFF });
    await applyUndo(db, await planUndo(db, close));

    eq(db.currentCash.get(ck("Branch A", "EUR")), 150, "drawer back to 150");
    eq(db.currentCash.get(ck("Branch A", "TRY")), 0, "empty TRY drawer");
    eq(db.cardParts.get(ck("Branch A", "EUR")), 80, "card part back to 80");
    eq(db.cardBalance.get("Branch A"), 80, "card balance back to 80");
    eq(db.cashResets.length, 0, "cash reset rows gone");
    eq(db.cardResets.length, 0, "card reset row gone");
    eq(db.brokerResets.length, 0, "broker reset row gone");
    eq(db.ledger.length, 0, "the (shift end) ledger rows are gone");
  });

  await check("a second run finds nothing (idempotent)", async () => {
    const db = makeDb();
    const [close] = await findShiftCloses(db, { cutoff: CUTOFF });
    await applyUndo(db, await planUndo(db, close));
    eq(
      (await findShiftCloses(db, { cutoff: CUTOFF })).length,
      0,
      "nothing left to undo"
    );
  });


  await check("a later close is refused: the newest goes first", async () => {
    const db = makeDb();
    db.cardResets.push({
      id: 2,
      Branch: "Branch A",
      Username: "admin1",
      KeptAmount: 0,
      CreatedAt: "2026-11-14 23:59:59",
    });
    const [close] = await findShiftCloses(db, { cutoff: CUTOFF });
    const plan = await planUndo(db, close);
    ok(plan.error, "refused");
    ok(plan.error.includes("2026-11-14 23:59:59"), "names the later close");
    let threw = false;
    try {
      await applyUndo(db, plan);
    } catch (err) {
      threw = true;
    }
    ok(threw, "apply refuses a plan carrying an error");
    eq(db.currentCash.get(ck("Branch A", "EUR")), 50, "no money moved");
  });

  await check("a card split that does not add up is refused", async () => {
    const db = makeDb();
    db.cardResets[0].KeptAmount = 70; // the ledger rows still total 50
    const [close] = await findShiftCloses(db, { cutoff: CUTOFF });
    const plan = await planUndo(db, close);
    ok(plan.error && plan.error.includes("does not add up"), "refused");
    eq(db.cardBalance.get("Branch A"), 30, "nothing changed");
  });

  await check("a cash split that does not add up is refused", async () => {
    const db = makeDb();
    db.ledger[0].Amount = 90; // cash_resets says 100
    const [close] = await findShiftCloses(db, { cutoff: CUTOFF });
    const plan = await planUndo(db, close);
    ok(plan.error && plan.error.includes("cash split"), "refused");
  });

  await check("a missing drawer row is refused, never guessed", async () => {
    const db = makeDb();
    db.currentCash.delete(ck("Branch A", "EUR"));
    const [close] = await findShiftCloses(db, { cutoff: CUTOFF });
    const plan = await planUndo(db, close);
    ok(plan.error && plan.error.includes("no current_cash row"), "refused");
  });

  await check("--list shows the end-of-day closes, newest first", async () => {
    const db = makeDb();
    db.cashResets.push({
      id: 3,
      Branch: "Branch B",
      Username: "admin2",
      Currency: "EUR",
      KeptAmount: 5,
      CreatedAt: "2026-11-20 23:59:59",
    });
    // An employee's own "End shift" in the afternoon is not this button.
    db.cashResets.push({
      id: 4,
      Branch: "Branch B",
      Username: "worker1",
      Currency: "EUR",
      KeptAmount: 9,
      CreatedAt: "2026-11-20 18:00:00",
    });
    const rows = await listShiftCloses(db, {});
    eq(
      rows.map((r) => [r.CreatedAt, r.Branch, r.Username, r.CashKept]),
      [
        ["2026-11-20 23:59:59", "Branch B", "admin2", 5],
        [CUTOFF, "Branch A", "admin1", 100],
      ],
      "only the 23:59:59 closes, newest first"
    );
    eq(
      (await listShiftCloses(db, { branch: "Branch A" })).length,
      1,
      "one branch"
    );
  });

  console.log(`\nundoShiftClose: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();

