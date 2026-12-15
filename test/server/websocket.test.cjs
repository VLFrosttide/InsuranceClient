"use strict";

// Node test for WebSocket stability, reconnection, heartbeats, and slow-network
// resilience across Insurance (renderer/common.js) and InsuranceServer
// (Users/websocket.js, Mail/ProcessEmail.js).
//
// Run with:  node test/server/websocket.test.cjs

const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { EventEmitter } = require("events");
const { serverFile } = require("../serverPath.cjs");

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
  if (!cond) throw new Error(`${label}: expected truthy, got ${cond}`);
}

function createClientHarness() {
  let now = 1_000_000;
  let nextTimerId = 1;
  const timers = new Map();
  const sockets = [];
  const windowListeners = new Map();
  const docListeners = new Map();
  const storage = new Map([
    ["token", "tok-worker"],
    ["branch", "ГКПП Лесово"],
    ["username", "worker1"],
    ["role", "2"],
  ]);

  function setTimer(fn, ms, interval) {
    const id = nextTimerId++;
    const delay = Math.max(0, Number(ms) || 0);
    timers.set(id, { fn, at: now + delay, interval: interval ? delay : 0 });
    return id;
  }

  function clearTimer(id) {
    timers.delete(id);
  }

  function advance(ms) {
    const target = now + ms;
    while (true) {
      let earliestId = null;
      let earliest = null;
      for (const [id, t] of timers.entries()) {
        if (t.at <= target && (!earliest || t.at < earliest.at)) {
          earliest = t;
          earliestId = id;
        }
      }
      if (!earliest) break;
      now = earliest.at;
      if (earliest.interval > 0) {
        earliest.at = now + earliest.interval;
      } else {
        timers.delete(earliestId);
      }
      earliest.fn();
    }
    now = target;
  }

  class FakeWebSocket {
    constructor(url) {
      this.url = url;
      this.readyState = FakeWebSocket.CONNECTING;
      this.sent = [];
      this.listeners = new Map();
      this.closed = false;
      sockets.push(this);
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    emit(type, ev = {}) {
      for (const fn of this.listeners.get(type) || []) fn(ev);
    }
    send(data) {
      if (this.readyState !== FakeWebSocket.OPEN) {
        throw new Error("Socket not open");
      }
      this.sent.push(JSON.parse(data));
    }
    close() {
      if (this.closed) return;
      this.closed = true;
      this.readyState = FakeWebSocket.CLOSED;
      this.emit("close", { code: 1000, reason: "" });
    }
    serverOpen() {
      this.readyState = FakeWebSocket.OPEN;
      this.emit("open", {});
    }
    serverMessage(obj) {
      this.emit("message", { data: JSON.stringify(obj) });
    }
  }
  FakeWebSocket.CONNECTING = 0;
  FakeWebSocket.OPEN = 1;
  FakeWebSocket.CLOSING = 2;
  FakeWebSocket.CLOSED = 3;

  const localStorage = {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: (k) => storage.delete(k),
  };

  const dummyEl = () => ({
    className: "",
    textContent: "",
    title: "",
    style: {},
    classList: {
      toggle: () => {},
      add: () => {},
      remove: () => {},
      contains: () => true,
    },
    setAttribute: () => {},
    getAttribute: () => null,
    appendChild: () => {},
    replaceChildren: () => {},
    addEventListener: () => {},
    remove: () => {},
    childNodes: [],
  });

  const ctx = {
    console: { log: () => {}, warn: () => {}, error: () => {} },
    URL,
    URLSearchParams,
    Date: { now: () => now },
    Math,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Set,
    Map,
    Error,
    JSON,
    Promise,
    setTimeout: (fn, ms) => setTimer(fn, ms, false),
    clearTimeout: clearTimer,
    setInterval: (fn, ms) => setTimer(fn, ms, true),
    clearInterval: clearTimer,
    WebSocket: FakeWebSocket,
    localStorage,
    fetch: async () => ({ status: 200, ok: true, text: async () => "ok" }),
    location: { href: "" },
    window: {
      addEventListener: (name, fn) => {
        if (!windowListeners.has(name)) windowListeners.set(name, []);
        windowListeners.get(name).push(fn);
      },
      removeEventListener: (name, fn) => {
        const list = windowListeners.get(name) || [];
        const idx = list.indexOf(fn);
        if (idx !== -1) list.splice(idx, 1);
      },
      bridge: {
        LoadNewPage: () => {},
        WsHandshakeProbe: async () => null,
        // Same values renderer/preload.js exposes from config.js.
        ApiBase: "https://bulsig.online",
        WsUrl: "wss://bulsig.online/ws",
      },
    },
    document: {
      visibilityState: "visible",
      documentElement: { lang: "bg" },
      body: dummyEl(),
      querySelector: () => null,
      querySelectorAll: () => [],
      createElement: () => dummyEl(),
      addEventListener: (name, fn) => {
        if (!docListeners.has(name)) docListeners.set(name, []);
        docListeners.get(name).push(fn);
      },
      removeEventListener: (name, fn) => {
        const list = docListeners.get(name) || [];
        const idx = list.indexOf(fn);
        if (idx !== -1) list.splice(idx, 1);
      },
    },
  };
  ctx.window.document = ctx.document;

  const commonCode = fs.readFileSync(
    path.join(__dirname, "..", "..", "renderer", "common.js"),
    "utf8"
  );
  vm.createContext(ctx);
  vm.runInContext(
    commonCode +
      "\nthis.__exports = { UnreadEmailSocket, normalizeWsUrl, queueDurableEmailWsAction, clearDurableEmailWsAction, loadDurableEmailWsActions, API_BASE, WS_URL };",
    ctx,
    { filename: "renderer/common.js" }
  );

  return {
    ...ctx.__exports,
    sockets,
    advance,
    storage,
    emitWindow: (name) => {
      for (const fn of windowListeners.get(name) || []) fn();
    },
  };
}

function createServerWsHarness({ dbQuery } = {}) {
  let now = 2_000_000;
  let nextTimerId = 1;
  const timers = new Map();

  function setTimer(fn, ms, interval) {
    const id = nextTimerId++;
    const delay = Math.max(0, Number(ms) || 0);
    const handle = { id, unref: () => handle };
    timers.set(id, { fn, at: now + delay, interval: interval ? delay : 0 });
    return handle;
  }

  function clearTimer(handle) {
    if (!handle) return;
    timers.delete(typeof handle === "object" ? handle.id : handle);
  }

  async function advance(ms) {
    for (let i = 0; i < 5; i++) await Promise.resolve();
    const target = now + ms;
    while (true) {
      let earliestId = null;
      let earliest = null;
      for (const [id, t] of timers.entries()) {
        if (t.at <= target && (!earliest || t.at < earliest.at)) {
          earliest = t;
          earliestId = id;
        }
      }
      if (!earliest) break;
      now = earliest.at;
      if (earliest.interval > 0) {
        earliest.at = now + earliest.interval;
      } else {
        timers.delete(earliestId);
      }
      await earliest.fn();
      for (let i = 0; i < 5; i++) await Promise.resolve();
    }
    now = target;
    for (let i = 0; i < 5; i++) await Promise.resolve();
  }

  class FakeServerClient extends EventEmitter {
    constructor() {
      super();
      this.readyState = 1;
      this.bufferedAmount = 0;
      this.sent = [];
      this.pings = 0;
      this.terminated = false;
      this.closedWith = null;
    }
    send(data) {
      this.sent.push(JSON.parse(data));
    }
    ping() {
      this.pings++;
    }
    terminate() {
      this.terminated = true;
      this.readyState = 3;
      this.emit("close");
    }
    close(code, reason) {
      this.closedWith = { code, reason };
      this.readyState = 3;
      this.emit("close");
    }
  }

  class FakeWSS extends EventEmitter {
    constructor(opts) {
      super();
      this.opts = opts;
      this.clients = new Set();
    }
    handleUpgrade(req, socket, head, cb) {
      const ws = new FakeServerClient();
      this.clients.add(ws);
      ws.on("close", () => this.clients.delete(ws));
      cb(ws);
    }
  }

  const emails = new Map();
  const claims = new Map();
  // Every card the office hid, with the status it was hidden under (see
  // mailStore.remove): the X must hide, never delete.
  const removed = [];

  const fakeMailStore = {
    wasHandled: () => false,
    listGmail: () => [],
    get: (id) => emails.get(id) || null,
    listAll: () =>
      Array.from(emails.values()).filter((e) => !claims.has(e.messageId)),
    claim: (id, user) => {
      if (!emails.has(id)) return false;
      if (claims.has(id) && claims.get(id) !== user) return false;
      claims.set(id, user);
      return true;
    },
    unclaim: (id) => claims.delete(id),
    getClaimer: (id) => claims.get(id) || null,
    remove: (id, status) => {
      removed.push({ messageId: id, status: status || "completed" });
      emails.delete(id);
      claims.delete(id);
    },
    touchReleased: () => {},
    syncReadState: async () => {},
  };

  const stubs = {
    ws: {
      WebSocketServer: FakeWSS,
      WebSocket: { OPEN: 1, CLOSED: 3 },
    },
    "../Mail/mailStore.js": fakeMailStore,
    "../Mail/branchRouting.js": { canSeeEmail: () => true },
    "../Mail/ProcessEmail.js": {
      ProcessEmail: async () => null,
      getAttachment: async () => null,
    },
    "../db/branches.js": { isBranchEnabled: async () => true },
    "../Mail/brokerSenders.js": { isCutOffBrokerSender: async () => false },
  };

  const ctx = {
    module: { exports: {} },
    exports: {},
    require: (id) => {
      if (!Object.prototype.hasOwnProperty.call(stubs, id)) {
        throw new Error("Unexpected require: " + id);
      }
      return stubs[id];
    },
    process: { env: {} },
    console: { log: () => {}, warn: () => {}, error: () => {} },
    URL,
    Set,
    Map,
    Date: { now: () => now },
    setTimeout: (fn, ms) => setTimer(fn, ms, false),
    clearTimeout: clearTimer,
    setInterval: (fn, ms) => setTimer(fn, ms, true),
    clearInterval: clearTimer,
  };
  ctx.exports = ctx.module.exports;

  const wsServerCode = fs.readFileSync(
    serverFile("Users", "websocket.js"),
    "utf8"
  );
  vm.createContext(ctx);
  vm.runInContext(wsServerCode, ctx, { filename: "Users/websocket.js" });

  const serverEmitter = new EventEmitter();
  const db = {
    query:
      dbQuery ||
      (async (sql, [token]) => {
        if (token === "valid-worker-1") {
          return [[{ Username: "worker1", Role: 2 }]];
        }
        return [[]];
      }),
  };

  const wss = ctx.module.exports.initWsServer(serverEmitter, db);

  function connectClient() {
    let clientWs = null;
    wss.once("connection", (ws) => {
      clientWs = ws;
    });
    const fakeSocket = new EventEmitter();
    fakeSocket.write = () => {};
    fakeSocket.destroy = () => {};
    serverEmitter.emit("upgrade", { url: "/ws" }, fakeSocket, Buffer.alloc(0));
    return clientWs;
  }

  return { wss, connectClient, advance, emails, claims, removed, api: ctx.module.exports };
}

(async () => {
  console.log("WebSocket stability & slow-network resilience — tests");

  await check("handshake timeout aborts a socket wedged in CONNECTING", () => {
    const h = createClientHarness();
    const sock = new h.UnreadEmailSocket();
    sock.connect();
    eq(h.sockets.length, 1, "initial socket created");
    const ws1 = h.sockets[0];
    eq(ws1.readyState, 0, "still CONNECTING");

    h.advance(14000);
    ok(ws1.closed, "wedged CONNECTING socket was closed");
    eq(h.sockets.length, 2, "a fresh reconnect attempt was started");
    sock.close();
  });

  await check("auth timeout reconnects a socket that opens but never answers auth", () => {
    const h = createClientHarness();
    const sock = new h.UnreadEmailSocket();
    sock.connect();
    const ws1 = h.sockets[0];
    ws1.serverOpen();
    eq(ws1.sent.length, 1, "auth sent on open");
    eq(ws1.sent[0].type, "auth", "auth frame");

    h.advance(10500);
    ok(ws1.closed, "unauthenticated socket was closed on auth timeout");
    eq(h.sockets.length, 2, "reconnected immediately after auth timeout");
    sock.close();
  });

  await check("backoff is only reset after auth_ok, not on open alone", () => {
    const h = createClientHarness();
    const sock = new h.UnreadEmailSocket();
    sock.connect();
    h.sockets[0].serverOpen();
    h.sockets[0].close();
    ok(sock.reconnectDelay > 1000, "backoff increased when closed before auth_ok");

    h.advance(2500);
    eq(h.sockets.length, 2, "second attempt connected");
    h.sockets[1].serverOpen();
    h.sockets[1].serverMessage({ type: "auth_ok", username: "worker1" });
    eq(sock.reconnectDelay, 1000, "backoff reset to 1000ms once auth_ok arrives");
    sock.close();
  });

  await check("client heartbeat detects a half-open socket and reconnects", () => {
    const h = createClientHarness();
    const sock = new h.UnreadEmailSocket();
    sock.connect();
    const ws1 = h.sockets[0];
    ws1.serverOpen();
    ws1.serverMessage({ type: "auth_ok", username: "worker1" });

    h.advance(20000);
    const pings = ws1.sent.filter((m) => m.type === "ping");
    eq(pings.length, 1, "periodic ping sent at 20s");

    h.advance(3000);
    ws1.serverMessage({ type: "pong" });
    h.advance(8000);
    eq(h.sockets.length, 1, "socket kept open when pong received");

    h.advance(20000);
    eq(ws1.closed, true, "half-open socket closed after pong timeout");
    eq(h.sockets.length, 2, "fresh socket opened automatically");
    sock.close();
  });

  await check("incoming data messages satisfy the heartbeat even if pong is delayed", () => {
    const h = createClientHarness();
    const sock = new h.UnreadEmailSocket();
    sock.connect();
    const ws1 = h.sockets[0];
    ws1.serverOpen();
    ws1.serverMessage({ type: "auth_ok", username: "worker1" });

    h.advance(20000);
    h.advance(5000);
    ws1.serverMessage({ type: "new_email", data: { messageId: "m1" } });
    h.advance(6000);
    eq(ws1.closed, false, "socket kept open because data arrived after ping");
    eq(h.sockets.length, 1, "still on first socket");
    sock.close();
  });

  await check("a missed pong does not drop a socket waiting for one large reply", () => {
    const h = createClientHarness();
    const sock = new h.UnreadEmailSocket();
    sock.connect();
    const ws1 = h.sockets[0];
    ws1.serverOpen();
    ws1.serverMessage({ type: "auth_ok", username: "worker1" });

    // An attachment request whose reply is ONE huge WebSocket message: while
    // that frame is on the wire the server's pong is queued behind it.
    sock.beginLongReply();
    h.advance(20000);
    const pings = ws1.sent.filter((m) => m.type === "ping");
    eq(pings.length, 1, "ping sent at 20s");

    h.advance(10000);
    eq(ws1.closed, false, "socket kept alive while the big reply is in flight");

    h.advance(20000); // another ping cycle without a pong
    eq(ws1.closed, false, "still alive on the next missed pong");
    eq(h.sockets.length, 1, "no reconnect happened");

    // The reply has arrived (or timed out): the heartbeat judges again.
    sock.endLongReply();
    h.advance(20000);
    eq(ws1.closed, true, "a dead socket is detected again once the reply ended");
    eq(h.sockets.length, 2, "fresh socket opened");
    sock.close();
  });

  await check("a new connection forgets the long replies of the old one", () => {
    const h = createClientHarness();
    const sock = new h.UnreadEmailSocket();
    sock.connect();
    const ws1 = h.sockets[0];
    ws1.serverOpen();
    ws1.serverMessage({ type: "auth_ok", username: "worker1" });
    sock.beginLongReply();

    // The connection drops for real: the reply died with it.
    ws1.close();
    h.advance(3000);
    ok(h.sockets.length >= 2, "reconnected after the drop");
    const ws2 = h.sockets[h.sockets.length - 1];
    ws2.serverOpen();
    ws2.serverMessage({ type: "auth_ok", username: "worker1" });
    eq(sock.longReplies, 0, "the counter was reset by the new connection");

    h.advance(20000);
    h.advance(10000);
    eq(ws2.closed, true, "the new dead socket is detected again");
    sock.close();
  });

  await check("browser online event immediately reconnects or probes existing socket", () => {
    const h = createClientHarness();
    const sock = new h.UnreadEmailSocket();
    sock.connect();
    h.sockets[0].close();
    h.emitWindow("online");
    eq(h.sockets.length, 2, "reconnected immediately on online event");

    const ws2 = h.sockets[1];
    ws2.serverOpen();
    ws2.serverMessage({ type: "auth_ok", username: "worker1" });
    const sentBefore = ws2.sent.length;
    h.emitWindow("online");
    eq(ws2.sent.length, sentBefore + 1, "online event on open socket sends immediate liveness ping");
    eq(ws2.sent[ws2.sent.length - 1].type, "ping", "sent ping");
    sock.close();
  });

  await check("renderer API host comes from the preload bridge (config.js)", () => {
    const h = createClientHarness();
    eq(h.API_BASE, "https://bulsig.online", "api base from bridge");
    eq(h.WS_URL, "wss://bulsig.online/ws", "ws url from bridge");
  });

  await check("normalizeWsUrl converts https/http redirect Location headers to wss/ws", () => {
    const h = createClientHarness();
    eq(
      h.normalizeWsUrl(
        "https://bulsig.online/ws",
        "wss://bulsig.online/ws"
      ),
      "wss://bulsig.online/ws",
      "https -> wss"
    );
    const sock = new h.UnreadEmailSocket();
    sock.registerRedirect("https://bulsig.online/ws");
    eq(sock.redirectSeen, 0, "self-redirect to https:// of same URL ignored");
    sock.close();
  });

  await check("durable email WS actions survive page unload and flush on next auth_ok", () => {
    const h = createClientHarness();
    h.queueDurableEmailWsAction({ type: "release_email", messageId: "msg-99" });
    eq(h.loadDurableEmailWsActions().length, 1, "action stored in localStorage");

    const sock = new h.UnreadEmailSocket();
    sock.connect();
    const ws1 = h.sockets[0];
    ws1.serverOpen();
    ws1.serverMessage({ type: "auth_ok", username: "worker1" });

    const released = ws1.sent.find(
      (m) => m.type === "release_email" && m.messageId === "msg-99"
    );
    ok(released, "durable release_email flushed on auth_ok");
    eq(h.loadDurableEmailWsActions().length, 0, "durable queue cleared after flush");
    sock.close();
  });

  await check("server auth DB error closes with 1013 instead of sending auth_error", async () => {
    const srv = createServerWsHarness({
      dbQuery: async () => {
        throw new Error("ETIMEDOUT MySQL");
      },
    });
    const client = srv.connectClient();
    client.emit("message", JSON.stringify({ type: "auth", token: "valid-worker-1" }));
    await srv.advance(10);

    const authErrors = client.sent.filter((m) => m.type === "auth_error");
    eq(authErrors.length, 0, "no auth_error sent on DB failure");
    eq(client.closedWith && client.closedWith.code, 1013, "closed with 1013 Try Again Later");
  });

  await check("server heartbeat spares a slow client whose outgoing attachment buffer is draining", async () => {
    const srv = createServerWsHarness();
    const client = srv.connectClient();
    client.emit("message", JSON.stringify({ type: "auth", token: "valid-worker-1" }));
    await srv.advance(10);

    client.bufferedAmount = 5_000_000;
    await srv.advance(30000);
    eq(client.terminated, false, "alive after first heartbeat tick");

    client.bufferedAmount = 2_500_000;
    await srv.advance(30000);
    eq(client.terminated, false, "spared while outgoing buffer is draining");

    client.bufferedAmount = 0;
    client.emit("message", JSON.stringify({ type: "ping", ts: 123 }));
    await srv.advance(30000);
    eq(client.terminated, false, "incoming message marked client alive");
  });

  await check("server per-message release timer resets when re-claimed and dropped again", async () => {
    const srv = createServerWsHarness();
    srv.emails.set("msg-1", {
      account: "Account1",
      messageId: "msg-1",
      subject: "Policy",
    });

    const c1 = srv.connectClient();
    c1.emit("message", JSON.stringify({ type: "auth", token: "valid-worker-1" }));
    await srv.advance(10);
    c1.emit("message", JSON.stringify({ type: "claim_email", messageId: "msg-1" }));
    await srv.advance(10);
    eq(srv.claims.get("msg-1"), "worker1", "claimed on c1");

    c1.terminate();
    await srv.advance(10000);
    eq(srv.claims.get("msg-1"), "worker1", "still reserved after 10s (within 15s grace)");

    const c2 = srv.connectClient();
    c2.emit("message", JSON.stringify({ type: "auth", token: "valid-worker-1" }));
    await srv.advance(10);
    c2.emit("message", JSON.stringify({ type: "claim_email", messageId: "msg-1" }));
    await srv.advance(2000);
    c2.terminate();

    await srv.advance(4000);
    eq(
      srv.claims.get("msg-1"),
      "worker1",
      "c1's old timer did not prematurely release c2's claim"
    );

    await srv.advance(12000);
    eq(srv.claims.get("msg-1") || null, null, "released after c2's full grace period");
  });

  // -------------------------------------------------------------------------
  // What a broker account may receive: the office's presence board is none of
  // its business, and neither is another broker's balance movement.
  // -------------------------------------------------------------------------

  /** tokens of one office login and two broker logins (brokers 7 and 9). */
  const AUTH_TOKENS = {
    worker: "valid-worker-1",
    broker7: "valid-broker-7",
    broker9: "valid-broker-9",
  };
  const authQuery = async (sql, [token]) => {
    if (token === AUTH_TOKENS.worker) {
      return [[{ Username: "worker1", Role: 2, BrokerId: null }]];
    }
    if (token === AUTH_TOKENS.broker7) {
      return [[{ Username: "broker7", Role: 3, BrokerId: 7 }]];
    }
    if (token === AUTH_TOKENS.broker9) {
      return [[{ Username: "broker9", Role: 3, BrokerId: 9 }]];
    }
    return [[]];
  };

  async function signIn(srv, token) {
    const client = srv.connectClient();
    client.emit("message", JSON.stringify({ type: "auth", token }));
    await srv.advance(10);
    return client;
  }

  const framesOf = (client, type) => client.sent.filter((m) => m.type === type);

  await check("the presence board is answered for the office but never for a broker", async () => {
    const srv = createServerWsHarness({ dbQuery: authQuery });
    const office = await signIn(srv, AUTH_TOKENS.worker);
    const broker = await signIn(srv, AUTH_TOKENS.broker7);

    eq(framesOf(office, "auth_ok").length, 1, "office socket authenticated");
    eq(framesOf(broker, "auth_ok").length, 1, "broker socket authenticated");

    // Signing in already puts a worker on the board, and the board is broadcast
    // to the office: count only what the QUESTION adds.
    const officeBefore = framesOf(office, "presence_update").length;
    const brokerBefore = framesOf(broker, "presence_update").length;

    office.emit("message", JSON.stringify({ type: "list_presence" }));
    broker.emit("message", JSON.stringify({ type: "list_presence" }));
    await srv.advance(10);

    const officeBoards = framesOf(office, "presence_update").slice(officeBefore);
    eq(officeBoards.length, 1, "the office still gets the board");
    ok(
      (officeBoards[0].data || []).some((entry) => entry.username === "worker1"),
      "the board lists the online worker"
    );
    eq(
      framesOf(broker, "presence_update").length - brokerBefore,
      0,
      "a broker account never learns which employees are online"
    );
  });

  await check("a balance change is announced to the office and to its own broker only", async () => {
    const srv = createServerWsHarness({ dbQuery: authQuery });
    const office = await signIn(srv, AUTH_TOKENS.worker);
    const own = await signIn(srv, AUTH_TOKENS.broker7);
    const other = await signIn(srv, AUTH_TOKENS.broker9);

    const delivered = srv.api.notifyBrokerBalanceChanged([7]);

    eq(delivered, 2, "the office and the broker whose balance moved");
    eq(framesOf(office, "broker_balance_changed").length, 1, "office hears about every broker");
    eq(framesOf(own, "broker_balance_changed").length, 1, "the broker hears about its own balance");
    eq(
      framesOf(other, "broker_balance_changed").length,
      0,
      "another broker's balance is not its business"
    );
  });

  // -------------------------------------------------------------------------
  // The X on an email card: a worker may discard it, and discarding HIDES the
  // card (the store keeps it under "dismissed") - it never deletes the email.
  // -------------------------------------------------------------------------

  await check("a worker's X hides the card for every dashboard", async () => {
    const srv = createServerWsHarness({ dbQuery: authQuery });
    srv.emails.set("msg-1", {
      account: "Account1",
      messageId: "msg-1",
      subject: "Policy",
      from: "Broker <broker@example.com>",
    });

    const dismisser = await signIn(srv, AUTH_TOKENS.worker);
    const colleague = await signIn(srv, AUTH_TOKENS.worker);

    dismisser.emit(
      "message",
      JSON.stringify({ type: "mark_irrelevant", messageId: "msg-1" })
    );
    await srv.advance(10);

    eq(
      srv.removed,
      [{ messageId: "msg-1", status: "dismissed" }],
      "hidden as dismissed (the store keeps the email; nothing is deleted)"
    );
    eq(srv.emails.has("msg-1"), false, "off the shared pool");
    eq(
      framesOf(colleague, "email_irrelevant").length,
      1,
      "the colleague's card is taken off their dashboard"
    );
    eq(
      framesOf(dismisser, "email_irrelevant").length,
      1,
      "and so is the dismisser's"
    );
  });

  await check("a broker account cannot discard an office card", async () => {
    const srv = createServerWsHarness({ dbQuery: authQuery });
    srv.emails.set("msg-1", {
      account: "Account1",
      messageId: "msg-1",
      subject: "Policy",
    });

    const broker = await signIn(srv, AUTH_TOKENS.broker7);
    broker.emit(
      "message",
      JSON.stringify({ type: "mark_irrelevant", messageId: "msg-1" })
    );
    await srv.advance(10);

    eq(srv.removed.length, 0, "nothing was hidden");
    eq(srv.emails.has("msg-1"), true, "the card is still on the dashboard");
    eq(framesOf(broker, "email_irrelevant").length, 0, "and no frame was sent");
  });

  await check("a card someone has open is not hidden under their hands", async () => {
    const srv = createServerWsHarness({ dbQuery: authQuery });
    srv.emails.set("msg-1", {
      account: "Account1",
      messageId: "msg-1",
      subject: "Policy",
    });
    // A colleague is writing the policy on it.
    srv.claims.set("msg-1", "someone-else");

    const worker = await signIn(srv, AUTH_TOKENS.worker);
    worker.emit(
      "message",
      JSON.stringify({ type: "mark_irrelevant", messageId: "msg-1" })
    );
    await srv.advance(10);

    eq(srv.removed.length, 0, "the card was not hidden");
    eq(srv.emails.has("msg-1"), true, "it is still there for the colleague");
    eq(srv.claims.get("msg-1"), "someone-else", "and still claimed by them");
  });

  if (failed > 0) {
    console.error(`\n${passed} passed, ${failed} failed`);
    process.exit(1);
  }
  console.log(`\n${passed} passed, ${failed} failed`);
})();




