"use strict";
// The Bulins login session: how long it lasts, which cookies carry it, and how
// one of them is re-written so the portal stays logged in for the 12-hour
// window that starts at the worker's first (manual) login.
//
// Free of Electron: the caller passes the cookie objects returned by
// session.cookies.get(), and this module only decides what to set. Tested with
// plain Node (test/client/bulinsSession.test.cjs).

export const BULINS_SESSION_MS = 12 * 60 * 60 * 1000;

// The portal names its login cookie IMSAuthCookie. The other words keep a
// future rename (ASP.NET_SessionId, a token, a ticket) covered.
const AUTH_COOKIE_NAME = /(auth|session|aspnet|login|token|ticket)/i;

export const BULINS_LOGIN_URL_PATTERN = /\/ims\/login\/index\.isc/i;
const BULINS_PAGE_URL_PATTERN = /^https?:\/\/(?:[a-z0-9-]+\.)*bulins\.bg\/ims\//i;

export function isBulinsLoginUrl(url) {
  return BULINS_LOGIN_URL_PATTERN.test(String(url || ""));
}

export function isBulinsPageUrl(url) {
  return BULINS_PAGE_URL_PATTERN.test(String(url || ""));
}

/**
 * True for the portal's own login cookie(s) and for session-only cookies on a
 * bulins.bg host. Cloudflare's cf_clearance is persistent and is left alone.
 */
export function isBulinsAuthCookie(cookie) {
  if (!cookie || !cookie.name) return false;
  const host = String(cookie.domain || "").toLowerCase().replace(/^\./, "");
  if (host !== "bulins.bg" && !host.endsWith(".bulins.bg")) return false;
  if (/^cf_clearance$/i.test(cookie.name)) return false;
  return cookie.session === true || AUTH_COOKIE_NAME.test(String(cookie.name));
}

/**
 * The 12-hour window that starts at the first manual login. A missing
 * firstLoginAt (an older profile, or a login that was never captured) falls
 * back to 12 hours from now so the session still works; an expired window
 * returns null and the caller clears the credentials instead.
 */
export function sessionExpiresAt(firstLoginAt, nowMs = Date.now()) {
  const first = Number(firstLoginAt);
  if (Number.isFinite(first) && first > 0) {
    const end = first + BULINS_SESSION_MS;
    return nowMs < end ? end : null;
  }
  return nowMs + BULINS_SESSION_MS;
}

export function isSessionWindowOpen(firstLoginAt, nowMs = Date.now()) {
  return sessionExpiresAt(firstLoginAt, nowMs) !== null;
}

/**
 * `cookies.set` details that keep a cookie's identity (value, flags, path,
 * host-only/domain place) and replace only its expiry with the session's end.
 * Returns null for a cookie that cannot be re-written safely.
 */
export function sessionCookieSetDetails(cookie, expiresAtMs) {
  if (!cookie || !cookie.name) return null;
  const rawDomain = String(cookie.domain || "").trim();
  const host = rawDomain.replace(/^\./, "");
  if (!host) return null;
  const path = String(cookie.path || "/") || "/";
  if (!path.startsWith("/")) return null;
  const url = `https://${host}${path}`;
  const expires = Number(expiresAtMs);
  if (!Number.isFinite(expires) || expires <= 0) return null;

  const details = {
    url,
    name: String(cookie.name),
    value: String(cookie.value == null ? "" : cookie.value),
    path,
    secure: cookie.secure === true,
    httpOnly: cookie.httpOnly === true,
    expirationDate: Math.floor(expires / 1000),
  };
  if (cookie.sameSite && cookie.sameSite !== "unspecified") {
    details.sameSite = cookie.sameSite;
  }
  // A domain cookie (".bulins.bg") must keep its domain; a host-only cookie
  // (online.bulins.bg) must not gain one. __Host- cookies may not have a
  // domain at all, and must stay secure on "/".
  if (/^__Host-/i.test(details.name)) {
    details.path = "/";
    details.secure = true;
  } else if (rawDomain.startsWith(".")) {
    details.domain = rawDomain;
  }
  return details;
}
