"use strict";

// Pure, DOM-free helpers for the admin's "Employees" tab (the payroll). Kept in a
// separate file so the exact same code runs in the dashboard (as a classic
// <script>, before WorkPage.js) and in a Node test harness (via vm). See
// test/client/employeeSalaries.test.cjs.
//
// The money itself lives on the server (InsuranceServer/Requests/Payroll.js):
// the base salary, the mistakes and the month-by-month history all come from
// /admin/payroll, so every admin PC shows the same figures. What is left here is
// only the salary-month arithmetic the screen needs to name a month and to date
// a mistake - it mirrors the server's rule exactly - plus the two display helpers
// of a card.
//
// A salary month is the CALENDAR month: it runs from the 1st to the last day of
// the month and is named after it. That is why the mistakes of a salary month
// "reset" on the 1st - on that day the key moves on and the new month simply
// starts with an empty list. The key is "YYYY-MM" (e.g. "2026-11" covers
// 01.11.2026 - 30.11.2026).
//
// SALARIES ARE PAID A MONTH BACK: in December the November salary is paid, in
// January the December one. salaryPaidPeriodKey() is the month paid on a day;
// the server owns the rule (Requests/Payroll.js), this mirrors it so the screen
// opens on the month being paid at once.
//
// Dates are plain "YYYY-MM-DD" strings, stepped with UTC arithmetic so a
// daylight-saving change can never move a day or a month.

// The day the salary month starts (and the mistakes of the previous one stop
// counting). 1 = the calendar month.
const SALARY_PERIOD_START_DAY = 1;

const SALARY_PERIOD_RE = /^(\d{4})-(\d{2})$/;
const SALARY_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function salaryPad(n) {
  return String(n).padStart(2, "0");
}

// Parse "YYYY-MM-DD" into { y, m, d } (month 1-12), or null when it is not a
// real calendar date. A string that parses is re-checked through Date.UTC, so
// "2026-02-31" is rejected instead of silently becoming 3 March.
function salaryParseDate(value) {
  const text = String(value === undefined || value === null ? "" : value).trim();
  const m = SALARY_DATE_RE.exec(text);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const stamp = new Date(Date.UTC(y, mo - 1, d));
  if (
    stamp.getUTCFullYear() !== y ||
    stamp.getUTCMonth() !== mo - 1 ||
    stamp.getUTCDate() !== d
  ) {
    return null;
  }
  return { y, m: mo, d };
}

// The salary month a calendar day belongs to: the 1st starts a new one, so a day
// always belongs to its own calendar month. The branch stays generic, so moving
// the start day again is a one-line change (it mirrors the server's rule).
function salaryPeriodKey(dateString) {
  const parsed = salaryParseDate(dateString);
  if (!parsed) return "";
  if (parsed.d >= SALARY_PERIOD_START_DAY) {
    return `${parsed.y}-${salaryPad(parsed.m)}`;
  }
  return salaryMonthShift(`${parsed.y}-${salaryPad(parsed.m)}`, -1);
}

// "YYYY-MM" stepped by a whole number of months; "" when the key is not one.
function salaryMonthShift(periodKey, direction) {
  const m = SALARY_PERIOD_RE.exec(
    String(periodKey === undefined || periodKey === null ? "" : periodKey).trim()
  );
  if (!m) return "";
  const stamp = new Date(
    Date.UTC(Number(m[1]), Number(m[2]) - 1 + (Number(direction) < 0 ? -1 : 1), 1)
  );
  return `${stamp.getUTCFullYear()}-${salaryPad(stamp.getUTCMonth() + 1)}`;
}

// The salary month that is PAID on a given day: salaries are paid a month back,
// so in December the November salary is paid (and in January the December one).
// The month a mistake belongs to is still its own calendar month.
function salaryPaidPeriodKey(dateString) {
  const key = salaryPeriodKey(dateString);
  return key ? salaryMonthShift(key, -1) : "";
}

// The first and the last day a salary month covers:
// "2026-11" -> { from: "2026-11-01", to: "2026-11-30" }.
function salaryPeriodRange(periodKey) {
  const m = SALARY_PERIOD_RE.exec(
    String(periodKey === undefined || periodKey === null ? "" : periodKey).trim()
  );
  if (!m) return { from: "", to: "" };
  const year = Number(m[1]);
  const month = Number(m[2]);
  // Day 0 of the next month is the last day of this one, so February (and a
  // leap year) needs no special case.
  const start = new Date(Date.UTC(year, month - 1, 1));
  const end = new Date(Date.UTC(year, month, 0));
  const iso = (day) =>
    `${day.getUTCFullYear()}-${salaryPad(day.getUTCMonth() + 1)}-${salaryPad(
      day.getUTCDate()
    )}`;
  return { from: iso(start), to: iso(end) };
}

// A day kept inside [from, to], so a mistake is always dated inside the salary
// month it belongs to (an empty/invalid day falls back to the period's start).
function salaryClampDate(dateString, from, to) {
  if (!salaryParseDate(from) || !salaryParseDate(to)) return "";
  const day = salaryParseDate(dateString);
  if (!day) return from;
  const text = `${day.y}-${salaryPad(day.m)}-${salaryPad(day.d)}`;
  if (text < from) return from;
  if (text > to) return to;
  return text;
}

function salaryRound(value) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
}

// A colour for the card of an employee, derived from the name so the same person
// always gets the same one. Only the hue is chosen here; the stylesheet decides
// how quiet the tint is. The band is deliberately cool (teal -> violet): red,
// amber and green already mean a deduction, a heavy month and a clean one, so
// they must not turn up as somebody's personal colour.
function salaryHue(name) {
  const text = String(name === undefined || name === null ? "" : name);
  let hash = 0;
  for (let i = 0; i < text.length; i++) {
    hash = (hash * 31 + text.charCodeAt(i)) % 360000;
  }
  return 150 + (hash % 171);
}

// The two letters in the card's avatar.
function salaryInitials(name) {
  const text = String(name === undefined || name === null ? "" : name).trim();
  return (text.slice(0, 2) || "?").toUpperCase();
}
