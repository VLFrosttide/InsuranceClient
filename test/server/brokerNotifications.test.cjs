"use strict";

// Node test for broker notifications (InsuranceServer/db/brokerNotifications.js).
//
// What is being pinned down here:
//
//   - the three recipient categories the office offers: every account, only the
//     accounts that see prices, and only the owner accounts;
//   - the "selected brokers" filter, cut-off brokers and sub-brokers;
//   - the send is one unit: one delivery row per ACCOUNT, one email row per
//     ADDRESS (deduped), written in a transaction;
//   - a broker reads and marks read only its OWN rows;
//   - the email queue stores failures with a next attempt instead of dropping
//     them.
//
// The real server file is loaded in a vm (see test/serverPath.cjs); the only
// stubbed dependency is Requests/Brokers.js's attachSubBrokerStatus, which is
// the shared rule for "this broker's client sees prices".
//
// Run with:  node test/server/brokerNotifications.test.cjs   (or: npm test)

const fs = require("fs");
const vm = require("vm");
const { serverFile } = require("../serverPath.cjs");

// broker id -> whether its client sees prices (the stubbed shared rule).
const priceVisibility = { 1: true, 2: false, 3: true, 4: false };

// The accounts the fake users table holds. The owner flag is what one of the
// categories is about.
const ACCOUNTS = [
  { Username: "alpha_owner", BrokerId: 1, IsBrokerOwner: 1, Status: "active" },
  { Username: "alpha_worker", BrokerId: 1, IsBrokerOwner: 0, Status: "active" },
  { Username: "beta_owner", BrokerId: 2, IsBrokerOwner: 1, Status: "active" },
  { Username: "gamma_owner", BrokerId: 3, IsBrokerOwner: 1, Status: "active" },
  { Username: "sub_owner", BrokerId: 4, IsBrokerOwner: 1, Status: "active" },
];

const BROKERS = {
  1: { Name: "Alpha", Code: "A1", IsSubBroker: 0, HidePrices: 0, ParentBrokerId: null, CutOff: 0 },
  2: { Name: "Beta", Code: "B2", IsSubBroker: 0, HidePrices: 1, ParentBrokerId: null, CutOff: 0 },
  3: { Name: "Gamma", Code: "G3", IsSubBroker: 0, HidePrices: 0, ParentBrokerId: null, CutOff: 1 },
  4: { Name: "Delta Sub", Code: "D4", IsSubBroker: 1, HidePrices: 0, ParentBrokerId: 1, CutOff: 0 },
};

// Broker id -> registered addresses. 1 and 4 share one, to prove the dedupe.
const EMAILS = [
  { BrokerId: 1, Email: "accounts@alpha.example" },
  { BrokerId: 1, Email: "Shared@broker.example" },
  { BrokerId: 2, Email: "beta@broker.example" },
  { BrokerId: 3, Email: "gamma@broker.example" },
  { BrokerId: 4, Email: "shared@broker.example" },
];

const queries = [];

/**
 * A fake MySQL handle.
 *
 * `failOn` makes the query containing that text throw, so the rollback path can
 * be tested.
 */
function makeDb(options = {}) {
  const failOn = options.failOn || "";
  return {
    query: async (sql, params) => {
      const s = String(sql);
      queries.push({ sql: s, params });
      if (failOn && s.includes(failOn)) throw new Error("insert failed");

      if (s.includes("FROM users u") && s.includes("JOIN brokers b")) {
        const wanted = Array.isArray(params) && params.length > 0 ? params : null;
        let rows = ACCOUNTS.filter((a) => !wanted || wanted.includes(a.BrokerId)).map(
          (a) => ({
            ...a,
            BrokerName: BROKERS[a.BrokerId].Name,
            BrokerCode: BROKERS[a.BrokerId].Code,
            IsSubBroker: BROKERS[a.BrokerId].IsSubBroker,
            HidePrices: BROKERS[a.BrokerId].HidePrices,
            ParentBrokerId: BROKERS[a.BrokerId].ParentBrokerId,
            CutOff: BROKERS[a.BrokerId].CutOff,
          })
        );
        // The fake honours the filters the SQL asks for, so the query itself is
        // tested and not only the filtering that happens in JavaScript.
        if (/u\.IsBrokerOwner = 1/.test(s)) {
          rows = rows.filter((a) => a.IsBrokerOwner === 1);
        }
        if (/b\.CutOff = 0/.test(s)) {
          rows = rows.filter((a) => a.CutOff === 0);
        }
        if (/u\.Status = 'active'/.test(s)) {
          rows = rows.filter((a) => a.Status === "active");
        }
        return [rows];
      }
      if (s.includes("FROM broker_emails")) {
        const wanted = Array.isArray(params) ? params : [];
        return [EMAILS.filter((e) => wanted.includes(e.BrokerId))];
      }
      if (s.startsWith("INSERT INTO broker_notifications")) {
        return [{ insertId: 42, affectedRows: 1 }];
      }
      if (s.includes("INSERT INTO broker_notification_deliveries")) {
        return [{ affectedRows: params.length / 3 }];
      }
      if (s.includes("INSERT INTO broker_notification_emails")) {
        return [{ affectedRows: params.length / 3 }];
      }
      if (s.includes("COUNT(*) AS n") && s.includes("d.SeenAt IS NULL")) {
        return [[{ n: 3 }]];
      }
      if (s.includes("SELECT SeenAt")) {
        return [[{ SeenAt: options.alreadySeen ? "2026-12-01 10:00:00" : null }]];
      }
      if (s.includes("FROM broker_notification_deliveries d")) {
        if (s.includes("d.PushedAt")) {
          return [[{
            Username: "alpha_owner",
            BrokerId: 1,
            BrokerName: "Alpha",
            BrokerCode: "A1",
            PushedAt: null,
            SeenAt: null,
            Status: "active",
          }]];
        }
        return [[{
          id: 42,
          Title: "T",
          Body: "B",
          Priority: "normal",
          Channels: "inapp",
          Author: "admin",
          SeenAt: null,
        }]];
      }
      if (s.includes("FROM broker_notification_emails")) {
        if (s.includes("SELECT id, BrokerId, Email")) {
          return [[{
            id: 7,
            BrokerId: 1,
            Email: "accounts@alpha.example",
            Status: "sent",
            Attempts: 1,
            SentAt: null,
            LastError: null,
          }]];
        }
        return [[{
          id: 9,
          NotificationId: 42,
          BrokerId: 1,
          Email: "accounts@alpha.example",
          Attempts: 0,
          Title: "T",
          Body: "B",
          Priority: "normal",
        }]];
      }
      if (s.startsWith("SELECT n.id") && s.includes("FROM broker_notifications n")) {
        return [[{
          id: 42,
          Title: "T",
          Body: "B",
          Priority: "normal",
          Channels: "inapp,email",
          Author: "admin",
          Recipients: 5,
          Seen: 2,
          EmailTotal: 3,
          EmailSent: 1,
          EmailFailed: 1,
          EmailPending: 1,
        }]];
      }
      // Every UPDATE / DELETE answers with a row count.
      return [{ affectedRows: 1 }];
    },
  };
}

const STUBS = {
  "../Requests/Brokers.js": {
    // The real helper's rule, reduced to the fixture: a broker sees prices
    // unless priceVisibility says otherwise.
    attachSubBrokerStatus: async (_conn, rows) => {
      for (const row of rows || []) {
        row.hidePricing = priceVisibility[row.id] === false;
      }
      return rows;
    },
  },
};

const mod = { exports: {} };
const CTX = { console, module: mod, exports: mod.exports, Buffer, process, Date };
CTX.require = (id) => {
  if (!Object.prototype.hasOwnProperty.call(STUBS, id)) {
    throw new Error("unexpected require in brokerNotifications.js: " + id);
  }
  return STUBS[id];
};
vm.createContext(CTX);
vm.runInContext(
  fs.readFileSync(serverFile("db", "brokerNotifications.js"), "utf8"),
  CTX,
  { filename: "db/brokerNotifications.js" }
);
const N = mod.exports;

// --- tiny assert helpers -----------------------------------------------------
let passed = 0;
let failed = 0;
async function check(name, fn) {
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
  if (a !== b) throw new Error((msg || "values differ") + ` (got ${a}, want ${b})`);
}
function ok(value, msg) {
  if (!value) throw new Error(msg || "expected a truthy value");
}
function usernames(result) {
  return result.accounts.map((account) => account.username).sort();
}

(async () => {
  console.log("Broker notifications");

  // -------------------------------------------------------------------------
  // What the office may send
  // -------------------------------------------------------------------------

  await check("a notification needs a title, a message and a channel", () => {
    ok(N.normalizeNotificationInput({}).error, "empty is refused");
    ok(
      N.normalizeNotificationInput({ title: "T", body: "B" }).error,
      "no channel is refused"
    );
    ok(
      N.normalizeNotificationInput({ title: "T", body: "B", channels: [] }).error,
      "an empty channel list is refused"
    );
    ok(
      N.normalizeNotificationInput({ body: "B", channels: ["inapp"] }).error,
      "no title is refused"
    );
    ok(
      N.normalizeNotificationInput({ title: "T", channels: ["inapp"] }).error,
      "no message is refused"
    );
    ok(
      N.normalizeNotificationInput({
        title: "T",
        body: "B",
        channels: ["pigeon"],
      }).error,
      "an unknown channel is refused"
    );
  });

  await check("the defaults are all accounts, normal priority, no expiry", () => {
    const { value } = N.normalizeNotificationInput({
      title: "  Заглавие  ",
      body: "  Текст  ",
      channels: ["inapp"],
    });
    eq(value.title, "Заглавие", "the title is trimmed");
    eq(value.body, "Текст", "the message is trimmed");
    eq(value.category, "all", "category");
    eq(value.priority, "normal", "priority");
    eq(value.brokerIds, null, "every broker");
    eq(value.expiresAt, null, "never expires");
    eq(value.activeOnly, true, "suspended logins are skipped by default");
    eq(value.excludeCutOff, false, "cut-off brokers are included by default");
    eq(value.includeSubBrokers, false, "sub-brokers are left out by default");
  });

  await check("channels may arrive as a list or a comma-separated string", () => {
    eq(N.normalizeChannels(["inapp", "email"]).channels, ["inapp", "email"], "list");
    eq(N.normalizeChannels("inapp,email").channels, ["inapp", "email"], "string");
    eq(N.normalizeChannels(" email ").channels, ["email"], "spaces");
    eq(N.normalizeChannels(["email", "email"]).channels, ["email"], "no repeats");
  });

  await check("an expiry day means the end of that day", () => {
    const { expiresAt } = N.normalizeExpiresAt("2026-12-31");
    eq(expiresAt.getFullYear(), 2026, "year");
    eq(expiresAt.getMonth(), 11, "month");
    eq(expiresAt.getDate(), 31, "day");
    eq(expiresAt.getHours(), 23, "still visible all day");
    eq(N.normalizeExpiresAt("").expiresAt, null, "empty means never");
    ok(N.normalizeExpiresAt("tomorrow").error, "nonsense is refused");
  });

  await check("broker ids: absent means all, empty means nobody", () => {
    eq(N.normalizeBrokerIds(undefined).brokerIds, null, "absent");
    eq(N.normalizeBrokerIds([]).brokerIds, [], "empty");
    eq(N.normalizeBrokerIds([3, 3, 5]).brokerIds, [3, 5], "deduped");
    ok(N.normalizeBrokerIds([0]).error, "zero is not an id");
    ok(N.normalizeBrokerIds(["x"]).error, "text is not an id");
  });

  await check("a preview needs no title, only the recipient options", () => {
    const { value } = N.normalizeRecipientOptions({
      channels: ["email"],
      category: "owners",
      brokerIds: [1],
      excludeCutOff: true,
      includeSubBrokers: true,
    });
    eq(value.channels, ["email"], "channels");
    eq(value.category, "owners", "category");
    eq(value.brokerIds, [1], "the selection");
    eq(value.excludeCutOff, true, "cut-off brokers left out");
    eq(value.includeSubBrokers, true, "sub-brokers included");
    eq(value.activeOnly, true, "active accounts by default");

    // Nothing picked yet: the form shows the in-app reach until Email is ticked.
    eq(N.normalizeRecipientOptions({}).value.channels, ["inapp"], "default channel");
    ok(N.normalizeRecipientOptions({ brokerIds: ["x"] }).error, "a broken id is refused");
  });

  // -------------------------------------------------------------------------
  // Who receives it
  // -------------------------------------------------------------------------

  await check("'all accounts' is every broker login (sub-brokers apart)", async () => {
    const result = await N.resolveRecipients(makeDb(), { category: "all" });
    eq(usernames(result), [
      "alpha_owner",
      "alpha_worker",
      "beta_owner",
      "gamma_owner",
    ]);
    eq(result.counts.accounts, 4, "four accounts, the sub-broker is its own option");
    const withSubs = await N.resolveRecipients(makeDb(), {
      category: "all",
      includeSubBrokers: true,
    });
    eq(withSubs.counts.accounts, 5, "five with the sub-broker");
  });

  await check("'owner accounts' is only the owner tag", async () => {
    const result = await N.resolveRecipients(makeDb(), {
      category: "owners",
      includeSubBrokers: true,
    });
    eq(usernames(result), [
      "alpha_owner",
      "beta_owner",
      "gamma_owner",
      "sub_owner",
    ]);
    ok(
      !usernames(result).includes("alpha_worker"),
      "a plain account of the broker is left out"
    );
    const sql = queries[queries.length - 2].sql;
    ok(/u\.IsBrokerOwner = 1/.test(sql), "the filter is in the query");
  });

  await check("'accounts that see prices' drops the hidden ones", async () => {
    const result = await N.resolveRecipients(makeDb(), { category: "priced" });
    const names = usernames(result);
    ok(names.includes("alpha_owner"), "a broker that sees prices is kept");
    ok(names.includes("gamma_owner"), "another one is kept");
    ok(!names.includes("beta_owner"), "a broker without prices is dropped");
    eq(result.accounts.find((a) => a.username === "alpha_owner").hasPrices, true, "flagged");
  });

  await check("sub-brokers are only included when asked for", async () => {
    const without = await N.resolveRecipients(makeDb(), {});
    ok(!usernames(without).includes("sub_owner"), "left out by default");
    const withSubs = await N.resolveRecipients(makeDb(), {
      includeSubBrokers: true,
    });
    ok(usernames(withSubs).includes("sub_owner"), "included on request");
  });

  await check("the broker selection narrows the accounts", async () => {
    const one = await N.resolveRecipients(makeDb(), { brokerIds: [2] });
    eq(usernames(one), ["beta_owner"], "only that broker");
    const none = await N.resolveRecipients(makeDb(), { brokerIds: [] });
    eq(none.counts, { accounts: 0, brokers: 0, emails: 0 }, "nothing ticked");
  });

  await check("cut-off brokers can be left out", async () => {
    const result = await N.resolveRecipients(makeDb(), { excludeCutOff: true });
    ok(!usernames(result).includes("gamma_owner"), "the cut-off broker is gone");
    const sql = queries[queries.length - 2].sql;
    ok(/b\.CutOff = 0/.test(sql), "the filter is in the query");
  });

  await check("emails are one per address, across brokers", async () => {
    // Broker 1 and its sub-broker 4 both registered the same address, in two
    // spellings: it must be mailed once, not twice.
    const result = await N.resolveRecipients(makeDb(), {
      brokerIds: [1, 4],
      includeSubBrokers: true,
    });
    const addresses = result.emails.map((entry) => entry.email);
    eq(addresses, ["accounts@alpha.example", "Shared@broker.example"], "two addresses");
    eq(result.counts.emails, 2, "the duplicate is dropped");
  });

  await check("no account means no email and no broker summary", async () => {
    const result = await N.resolveRecipients(makeDb(), { brokerIds: [99] });
    eq(result.counts, { accounts: 0, brokers: 0, emails: 0 }, "nothing");
    eq(result.emails, [], "no addresses are looked up");
  });

  // -------------------------------------------------------------------------
  // Sending
  // -------------------------------------------------------------------------

  await check("a send writes the header, one delivery per account and one mail per address", async () => {
    queries.length = 0;
    const db = makeDb();
    const result = await N.createNotification(db, {
      title: "Ново работно време",
      body: "От понеделник работим до 18:00.",
      channels: ["inapp", "email"],
      category: "all",
      author: "admin",
    });

    ok(!result.error, "no error");
    eq(result.notification.id, 42, "the stored id");
    eq(result.counts.accounts, 4, "four accounts");
    eq(result.counts.emails, 4, "four distinct addresses");

    const inserts = queries.filter((q) => q.sql.startsWith("INSERT"));
    eq(inserts.length, 3, "header + deliveries + emails");
    ok(inserts[0].sql.includes("INSERT INTO broker_notifications"), "header first");
    eq(
      inserts[0].params,
      ["Ново работно време", "От понеделник работим до 18:00.", "normal", "inapp,email", "admin", null],
      "the header carries the channels and the author"
    );
    ok(
      inserts[1].sql.includes("INSERT INTO broker_notification_deliveries"),
      "deliveries second"
    );
    eq(inserts[1].params.length, 12, "4 accounts x (id, username, broker id)");
    eq(inserts[1].params.slice(0, 3), [42, "alpha_owner", 1], "the first account");
    ok(
      inserts[2].sql.includes("INSERT INTO broker_notification_emails"),
      "emails last"
    );
    eq(inserts[2].params.length, 12, "4 addresses x (id, broker id, address)");
  });

  await check("an in-app-only send queues no mail", async () => {
    queries.length = 0;
    const result = await N.createNotification(makeDb(), {
      title: "T",
      body: "B",
      channels: ["inapp"],
    });
    ok(!result.error, "no error");
    eq(result.counts.emails, 0, "no addresses");
    ok(
      !queries.some((q) => q.sql.includes("broker_notification_emails")),
      "nothing was queued for mail"
    );
  });

  await check("an email-only send still records who it was for", async () => {
    queries.length = 0;
    const result = await N.createNotification(makeDb(), {
      title: "T",
      body: "B",
      channels: ["email"],
    });
    ok(!result.error, "no error");
    const delivery = queries.find((q) =>
      q.sql.includes("INSERT INTO broker_notification_deliveries")
    );
    ok(delivery, "the accounts are still stamped");
    eq(delivery.params.length, 12, "all four accounts");
  });

  await check("a send that matches nobody is refused", async () => {
    const result = await N.createNotification(makeDb(), {
      title: "T",
      body: "B",
      channels: ["inapp"],
      brokerIds: [],
    });
    eq(result.code, "no_recipients", "a clear code for the client");
  });

  await check("email with no registered address is refused, not silently skipped", async () => {
    const result = await N.createNotification(makeDb(), {
      title: "T",
      body: "B",
      channels: ["email"],
      brokerIds: [99],
    });
    eq(result.code, "no_recipients", "nobody at all");

    // A broker whose address list is empty cannot be mailed: the send is
    // refused with its own code instead of claiming the mail went out.
    const saved = EMAILS.splice(0, EMAILS.length);
    EMAILS.push({ BrokerId: 1, Email: "accounts@alpha.example" });
    try {
      const noAddress = await N.createNotification(makeDb(), {
        title: "T",
        body: "B",
        channels: ["email"],
        brokerIds: [2],
      });
      eq(noAddress.code, "no_email_addresses", "a clear code for the client");
      const withAddress = await N.createNotification(makeDb(), {
        title: "T",
        body: "B",
        channels: ["email"],
        brokerIds: [1],
      });
      ok(!withAddress.error, "a broker with an address still goes out");
    } finally {
      EMAILS.splice(0, EMAILS.length, ...saved);
    }
  });

  await check("a failed insert rolls the whole send back", async () => {
    let rolledBack = false;
    let committed = false;
    const handle = {
      query: async (sql, params) => {
        const s = String(sql);
        if (s.startsWith("INSERT INTO broker_notification_deliveries")) {
          throw new Error("insert failed");
        }
        if (s.startsWith("INSERT INTO broker_notifications")) {
          return [{ insertId: 77 }];
        }
        return [{ affectedRows: 1 }];
      },
      beginTransaction: async () => {},
      commit: async () => {
        committed = true;
      },
      rollback: async () => {
        rolledBack = true;
      },
      release: () => {},
    };
    const pool = { ...makeDb(), getConnection: async () => handle };

    let threw = false;
    try {
      await N.createNotification(pool, {
        title: "T",
        body: "B",
        channels: ["inapp"],
      });
    } catch {
      threw = true;
    }
    ok(threw, "the caller sees the failure");
    ok(rolledBack, "the transaction was rolled back");
    ok(!committed, "nothing was committed");
  });

  // -------------------------------------------------------------------------
  // What a broker sees
  // -------------------------------------------------------------------------

  await check("the broker list is scoped to the signed-in account", async () => {
    queries.length = 0;
    const result = await N.listBrokerNotifications(makeDb(), {
      username: "alpha_owner",
    });
    eq(result.unreadCount, 3, "the unread count comes from the server");
    eq(result.notifications.length, 1, "one card");
    eq(result.notifications[0].channels, ["inapp"], "channels are a list");
    const listQuery = queries[0];
    eq(listQuery.params[0], "alpha_owner", "the username is the scope");
    ok(/d\.Username = \?/.test(listQuery.sql), "paired with the delivery row");
    ok(/Channels LIKE '%inapp%'/.test(listQuery.sql), "email-only cards are left out");
    ok(/ExpiresAt IS NULL OR n\.ExpiresAt >= NOW\(\)/.test(listQuery.sql), "expired ones go");
    ok(/n\.Deleted = 0/.test(listQuery.sql), "a deleted notification is gone");
  });

  await check("no username lists nothing", async () => {
    const result = await N.listBrokerNotifications(makeDb(), { username: "" });
    eq(result, { notifications: [], unreadCount: 0 }, "empty");
  });

  await check("marking read touches only the account's own row", async () => {
    queries.length = 0;
    const result = await N.markNotificationSeen(makeDb(), {
      notificationId: 42,
      username: "alpha_owner",
    });
    eq(result, { found: true, seen: true }, "it was unread, now it is read");
    const update = queries.find((q) => q.sql.startsWith("UPDATE"));
    eq(update.params, [42, "alpha_owner"], "the same account in both clauses");
  });

  await check("a second read is not an error", async () => {
    const result = await N.markNotificationSeen(makeDb({ alreadySeen: true }), {
      notificationId: 42,
      username: "alpha_owner",
    });
    eq(result, { found: true, seen: false }, "already read, nothing changed");
  });

  await check("a notification addressed to somebody else is not found", async () => {
    // The fake table knows no delivery row for this pair.
    const db = makeDb();
    const original = db.query;
    db.query = async (sql, params) => {
      if (String(sql).includes("SELECT SeenAt")) return [[]];
      return original(sql, params);
    };
    const result = await N.markNotificationSeen(db, {
      notificationId: 42,
      username: "intruder",
    });
    eq(result, { found: false, seen: false }, "404 for the caller");
  });

  await check("the pushed stamp only fills rows that have none", async () => {
    queries.length = 0;
    const count = await N.markNotificationPushed(makeDb(), {
      notificationId: 42,
      usernames: ["alpha_owner", "alpha_worker"],
    });
    eq(count, 1, "the fake update reports one row");
    const update = queries[0];
    ok(/PushedAt IS NULL/.test(update.sql), "an existing stamp is kept");
    eq(update.params, [42, "alpha_owner", "alpha_worker"], "one statement for all");
  });

  await check("deleting hides it from brokers but keeps the record", async () => {
    queries.length = 0;
    ok(await N.deleteNotification(makeDb(), 42), "removed");
    const update = queries[0];
    ok(/UPDATE broker_notifications SET Deleted = 1/.test(update.sql), "soft delete");
  });

  // -------------------------------------------------------------------------
  // The email queue
  // -------------------------------------------------------------------------

  await check("a due mail is read with the text it carries", async () => {
    queries.length = 0;
    const due = await N.loadDueNotificationEmails(makeDb(), { limit: 10 });
    eq(due.length, 1, "one row");
    eq(due[0].email, "accounts@alpha.example", "the address");
    eq(due[0].title, "T", "the subject");
    const sql = queries[0].sql;
    ok(/Status = 'pending'/.test(sql), "only pending rows");
    ok(/NextAttemptAt <= \?/.test(sql), "only due ones");
    eq(queries[0].params[0] instanceof Date, true, "now is a date");
  });

  await check("a retry goes back to pending with its next attempt", async () => {
    queries.length = 0;
    const next = new Date(Date.now() + 60000);
    await N.markNotificationEmailFailed(makeDb(), {
      id: 9,
      error: "Internal error",
      attempts: 2,
      nextAttemptAt: next,
    });
    eq(queries[0].params, ["pending", 2, next, "Internal error", 9], "still queued");
  });

  await check("a permanent failure is parked for a human", async () => {
    queries.length = 0;
    await N.markNotificationEmailFailed(makeDb(), {
      id: 9,
      error: "Invalid To header",
      attempts: 1,
      permanent: true,
    });
    eq(queries[0].params[0], "failed", "given up on");
  });

  await check("retry puts the given-up addresses back in the queue", async () => {
    queries.length = 0;
    const count = await N.retryNotificationEmails(makeDb(), 42);
    eq(count, 1, "one row requeued");
    const sql = queries[0].sql;
    ok(/Status = 'pending'/.test(sql), "back in the queue");
    ok(/AND Status = 'failed'/.test(sql), "only the given-up ones");
  });

  await check("a sent mail is stamped, never retried", async () => {
    queries.length = 0;
    ok(await N.markNotificationEmailSent(makeDb(), 9), "stamped");
    ok(/Status = 'sent'/.test(queries[0].sql), "status");
    ok(/SentAt = NOW\(\)/.test(queries[0].sql), "when");
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
