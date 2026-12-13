"use strict";

// Node test for src/bulinsSession.js - the 12-hour Bulins login session.
//
// Run with:  node test/client/bulinsSession.test.cjs   (or: npm test)

const path = require("path");
const { pathToFileURL } = require("url");

const ROOT = path.join(__dirname, "..", "..");
const HOUR = 60 * 60 * 1000;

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
function eq(actual, expected, label) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${label || "value"}: expected ${e}, got ${a}`);
}
function ok(cond, message) {
  if (!cond) throw new Error(message || "expected truthy");
}

(async () => {
  const {
    BULINS_SESSION_MS,
    isBulinsLoginUrl,
    isBulinsPageUrl,
    isBulinsAuthCookie,
    sessionExpiresAt,
    isSessionWindowOpen,
    sessionCookieSetDetails,
  } = await import(pathToFileURL(path.join(ROOT, "src", "bulinsSession.js")).href);

  const now = 1_800_000_000_000;

  await check("the session is exactly 12 hours", () => {
    eq(BULINS_SESSION_MS, 12 * HOUR);
  });

  await check("the login and portal URLs are recognised", () => {
    ok(isBulinsLoginUrl("https://online.bulins.bg/ims/login/index.isc?ReturnUrl=x"));
    ok(!isBulinsLoginUrl("https://online.bulins.bg/ims/home/index.isc"));
    ok(isBulinsPageUrl("https://online.bulins.bg/ims/tpl/VehicleStep.isc"));
    ok(!isBulinsPageUrl("https://example.com/ims/login"));
  });

  await check("the portal's auth cookie and session cookies are the ones kept", () => {
    ok(
      isBulinsAuthCookie({
        name: "IMSAuthCookie",
        domain: "online.bulins.bg",
        session: false,
      })
    );
    ok(
      isBulinsAuthCookie({
        name: "ASP.NET_SessionId",
        domain: ".bulins.bg",
        session: true,
      })
    );
    ok(
      isBulinsAuthCookie({
        name: "any",
        domain: "online.bulins.bg",
        session: true,
      })
    );
    ok(
      !isBulinsAuthCookie({
        name: "cf_clearance",
        domain: ".bulins.bg",
        session: false,
      }),
      "Cloudflare's cookie is left alone"
    );
    ok(
      !isBulinsAuthCookie({ name: "IMSAuthCookie", domain: "example.com" }),
      "another site's cookie is never touched"
    );
  });

  await check("the window ends 12 hours after the first login", () => {
    const first = now - 2 * HOUR;
    eq(sessionExpiresAt(first, now), first + 12 * HOUR);
    ok(isSessionWindowOpen(first, now));
    ok(!isSessionWindowOpen(first, first + 12 * HOUR), "exactly at the end");
    ok(!isSessionWindowOpen(first, first + 12 * HOUR + 1), "one ms after");
  });

  await check("an unknown first login falls back to 12 hours from now", () => {
    eq(sessionExpiresAt(0, now), now + 12 * HOUR);
    eq(sessionExpiresAt(null, now), now + 12 * HOUR);
  });

  await check("the auth cookie is re-written with the session expiry", () => {
    const cookie = {
      name: "IMSAuthCookie",
      value: "abc",
      domain: "online.bulins.bg",
      path: "/",
      secure: false,
      httpOnly: true,
      sameSite: "lax",
      session: false,
    };
    const end = now + 3 * HOUR;
    const details = sessionCookieSetDetails(cookie, end);
    eq(details.url, "https://online.bulins.bg/");
    eq(details.name, "IMSAuthCookie");
    eq(details.value, "abc");
    eq(details.path, "/");
    eq(details.httpOnly, true);
    eq(details.secure, false);
    eq(details.sameSite, "lax");
    eq(details.expirationDate, Math.floor(end / 1000));
    ok(!("domain" in details), "a host-only cookie stays host-only");
  });

  await check("a domain cookie keeps its domain", () => {
    const details = sessionCookieSetDetails(
      {
        name: "session",
        value: "v",
        domain: ".bulins.bg",
        path: "/ims/",
        secure: true,
        httpOnly: true,
        sameSite: "unspecified",
      },
      now
    );
    eq(details.domain, ".bulins.bg");
    eq(details.url, "https://bulins.bg/ims/");
    ok(!("sameSite" in details), "an unspecified policy is omitted");
  });

  await check("a __Host- cookie never gains a domain", () => {
    const details = sessionCookieSetDetails(
      {
        name: "__Host-token",
        value: "v",
        domain: ".bulins.bg",
        path: "/other",
        secure: false,
      },
      now
    );
    ok(!("domain" in details));
    eq(details.path, "/");
    eq(details.secure, true);
  });

  await check("a broken cookie is refused", () => {
    eq(sessionCookieSetDetails(null, now), null);
    eq(sessionCookieSetDetails({ name: "x", domain: "" }, now), null);
    eq(sessionCookieSetDetails({ name: "x", domain: "online.bulins.bg" }, NaN), null);
  });

  console.log(`\nbulinsSession: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
