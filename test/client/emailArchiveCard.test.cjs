"use strict";

// Node test for opening an archived email card (renderer/WorkPage/WorkPage.js):
// the card stays read-only queue history, but a click opens the WHOLE email in
// a read-only modal - sender, date, status, full body and attachment names.
// WorkPage.js touches the DOM the moment it is loaded, so - like
// emailCardDiscard.test.cjs - this test cuts the two functions it needs out of
// the REAL file and runs them in a vm with a tiny DOM and the helpers stubbed.
//
// Run with:  node test/client/emailArchiveCard.test.cjs   (or: npm test)

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.join(__dirname, "..", "..");
const WORKPAGE_JS = path.join(ROOT, "renderer", "WorkPage", "WorkPage.js");
const src = fs.readFileSync(WORKPAGE_JS, "utf8");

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

// One function, from its first line to the first "}" at column 0.
function cutFunction(marker) {
  const start = src.indexOf(marker);
  if (start < 0) {
    console.error(`Could not locate ${marker} in WorkPage.js (moved?)`);
    process.exit(1);
  }
  const tail = src.slice(start);
  const closing = /\r?\n\}\r?\n/.exec(tail);
  if (!closing) {
    console.error("Could not find the end of " + marker);
    process.exit(1);
  }
  return tail.slice(0, closing.index + closing[0].length);
}

// Just enough of the DOM for emailArchiveCard / openArchivedEmail: tagged nodes,
// class/text/attributes, children and click listeners.
class FakeNode {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase();
    this.children = [];
    this.attrs = {};
    this.listeners = {};
    this.textContent = null;
    this.className = "";
    this.type = "";
  }
  appendChild(child) {
    this.children.push(child);
    return child;
  }
  addEventListener(type, fn) {
    if (!this.listeners[type]) this.listeners[type] = [];
    this.listeners[type].push(fn);
  }
  setAttribute(key, value) {
    this.attrs[key] = String(value);
  }
  click() {
    for (const fn of this.listeners.click || []) fn({});
  }
  // The text a user would see (children joined), for assertions.
  text() {
    const own = this.textContent === null ? "" : String(this.textContent);
    return own + this.children.map((child) => child.text()).join("");
  }
  classes() {
    return String(this.className).split(/\s+/).filter(Boolean);
  }
  find(predicate) {
    if (predicate(this)) return this;
    for (const child of this.children) {
      const found = child.find(predicate);
      if (found) return found;
    }
    return null;
  }
}

// `el` as renderer/common.js defines it, over the fake document.
function makeEl(createElement) {
  return function el(tag, text, attrs) {
    const node = createElement(tag);
    if (text !== undefined && text !== null) node.textContent = text;
    if (attrs) {
      for (const key in attrs) {
        if (key === "class") node.className = attrs[key];
        else if (key === "type") node.type = attrs[key];
        else node.setAttribute(key, attrs[key]);
      }
    }
    return node;
  };
}

function makeHarness() {
  const openedModals = [];
  const createElement = (tag) => new FakeNode(tag);
  const ctx = {
    console,
    document: { createElement },
    t: (key) =>
      key === "email.archivedAt" ? "Handled {t}" : key,
    emailArchiveStatusKey: (status) => `status:${status || "read"}`,
    brokerCodeForEmail: (email) => String((email && email.brokerCode) || ""),
    emailTitle: (email) => email.subject || email.from || "email.noSubject",
    emailArchiveSnippet: (body, max) => {
      const limit = Number.isFinite(max) && max > 0 ? max : 180;
      const text = String(body === undefined || body === null ? "" : body)
        .replace(/\s+/g, " ")
        .trim();
      return text.length <= limit ? text : `${text.slice(0, limit)}…`;
    },
    formatEmailArrival: (ms) => `arrived:${ms}`,
    formatDateTime: (value) => (value ? `dt:${value}` : ""),
    openModal: (title, body) => openedModals.push({ title, body }),
  };
  ctx.el = makeEl(createElement);
  vm.createContext(ctx);
  vm.runInContext(cutFunction("function emailArchiveCard(item) {"), ctx, {
    filename: "WorkPage.js#emailArchiveCard",
  });
  vm.runInContext(cutFunction("function openArchivedEmail(item) {"), ctx, {
    filename: "WorkPage.js#openArchivedEmail",
  });
  return { ctx, openedModals };
}

function archivedItem(overrides) {
  return {
    messageId: "m1",
    status: "completed",
    archivedAt: 5000,
    email: {
      messageId: "m1",
      subject: "Policy for CA 1234 AB",
      from: "Broker One <broker@example.com>",
      date: "2026-12-05T09:30:00.000Z",
      body: "Please issue a policy.\nSecond line of the email.",
      brokerCode: "BR07",
      attachments: [{ id: "a1", filename: "registration.pdf" }],
      ...((overrides && overrides.email) || {}),
    },
    ...((overrides && overrides.entry) || {}),
  };
}


(async () => {
  console.log("Opening an archived email card");

  await check("the archive card is a button whose click opens the full email", () => {
    const { ctx } = makeHarness();
    const item = archivedItem();
    const card = ctx.emailArchiveCard(item);
    const button = card.find((node) =>
      node.classes().includes("email-card-archived-body")
    );
    ok(button, "the card has its clickable body");
    eq(button.tagName, "BUTTON", "the body is a real button");
    eq(button.type, "button", "type=button");
    ok(
      button.listeners.click && button.listeners.click.length === 1,
      "click handler wired"
    );
    // Clicking must open the read-only panel, not navigate or claim anything.
    let clickedWith = null;
    ctx.openArchivedEmail = (value) => {
      clickedWith = value;
    };
    button.click();
    eq(clickedWith, item, "the click passes the archive entry");
  });

  await check("the card still shows the snippet, sender and status", () => {
    const { ctx } = makeHarness();
    const card = ctx.emailArchiveCard(archivedItem());
    const text = card.text();
    ok(text.includes("status:completed"), "status");
    ok(text.includes("BR07"), "broker code");
    ok(text.includes("Policy for CA 1234 AB"), "subject");
    ok(text.includes("Broker One <broker@example.com>"), "sender");
    ok(text.includes("Please issue a policy."), "snippet");
    ok(text.includes("arrived:5000"), "handled time");
  });

  await check("opening the card shows the full email in a modal", () => {
    const { ctx, openedModals } = makeHarness();
    const item = archivedItem();
    ctx.openArchivedEmail(item);

    eq(openedModals.length, 1, "one modal opened");
    eq(openedModals[0].title, "Policy for CA 1234 AB", "modal title is the subject");
    const panel = openedModals[0].body;
    eq(panel.classes().includes("email-archive-panel"), true, "read-only archive panel");
    const text = panel.text();
    ok(text.includes("status:completed"), "status shown");
    ok(text.includes("BR07"), "broker code shown");
    ok(text.includes("broker@example.com"), "sender shown");
    ok(text.includes("dt:2026-12-05T09:30:00.000Z"), "email date shown");
    ok(text.includes("Handled dt:5000"), "handled time shown");
    const body = panel.find((node) => node.classes().includes("email-archive-body"));
    ok(body, "full body block");
    eq(
      body.textContent,
      "Please issue a policy.\nSecond line of the email.",
      "the whole body, newlines kept (not the 180-char snippet)"
    );
    ok(text.includes("email.attachments"), "attachments heading");
    ok(text.includes("registration.pdf"), "attachment name listed");
  });

  await check("a long body is shown whole, beyond the card snippet", () => {
    const { ctx, openedModals } = makeHarness();
    const longBody = `${"word ".repeat(80)}END-OF-THE-EMAIL`;
    ctx.openArchivedEmail(archivedItem({ email: { body: longBody } }));
    const body = openedModals[0].body.find((node) =>
      node.classes().includes("email-archive-body")
    );
    eq(body.textContent, longBody, "the whole body, not a cut preview");
    ok(body.textContent.includes("END-OF-THE-EMAIL"), "the tail is there");
  });

  await check("an email with no body or attachments still opens cleanly", () => {
    const { ctx, openedModals } = makeHarness();
    ctx.openArchivedEmail(
      archivedItem({ email: { body: "   ", attachments: [] } })
    );
    eq(openedModals.length, 1, "modal opened");
    const text = openedModals[0].body.text();
    ok(text.includes("email.emptyBody"), "empty body label");
    ok(!text.includes("email.attachments"), "no attachments heading");
  });

  await check("opening never claims, sends or navigates (read-only)", () => {
    const { ctx, openedModals } = makeHarness();
    let sideEffect = false;
    ctx.emailSocket = {
      send: () => (sideEffect = true),
      ensureConnected: () => (sideEffect = true),
    };
    ctx.window = { bridge: { LoadNewPage: () => (sideEffect = true) } };
    ctx.openArchivedEmail(archivedItem());
    eq(openedModals.length, 1, "only the modal was opened");
    eq(sideEffect, false, "no claim, no socket message, no page change");
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();

