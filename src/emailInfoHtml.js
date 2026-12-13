"use strict";
// The read-only page shown in the email-info window. The email title and its
// latest description are shown as selectable text; the worker copies only what
// they select (the window's right-click menu offers Copy, never a whole-area
// copy). No email HTML is trusted: every value is escaped and the body is
// rendered inside a <pre>.
//
// Free of Electron, so the escaping is tested with plain Node
// (test/client/emailInfoHtml.test.cjs).

export function escapeEmailInfoHtml(value) {
  return String(value == null ? "" : value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function emailInfoWindowHtml(payload) {
  const source = payload && typeof payload === "object" ? payload : {};
  const labels =
    source.labels && typeof source.labels === "object" ? source.labels : {};
  const label = (key, fallback) =>
    escapeEmailInfoHtml(
      typeof labels[key] === "string" && labels[key] ? labels[key] : fallback
    );
  const lang = source.lang === "en" ? "en" : "bg";
  const title = escapeEmailInfoHtml(source.title || "Email");
  const from = String(source.from || "").trim();
  const date = String(source.date || "").trim();
  const body = String(source.body || "").trim();
  const empty = label("empty", lang === "en" ? "(No description)" : "(Без описание)");

  const meta = [];
  if (from) meta.push(`${label("from", lang === "en" ? "From" : "От")} ${escapeEmailInfoHtml(from)}`);
  if (date) meta.push(`${label("date", lang === "en" ? "Date" : "Дата")} ${escapeEmailInfoHtml(date)}`);

  return `<!DOCTYPE html><html lang="${lang}"><head><meta charset="utf-8" />
<title>${title}</title>
<style>
  :root { color-scheme: dark; }
  html, body { margin: 0; min-height: 100%; background: #24262b; color: #e8ecf3; }
  body {
    padding: 18px 22px 24px;
    font: 14px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif;
    user-select: text;
    cursor: text;
  }
  h1 { margin: 0 0 8px; font-size: 19px; line-height: 1.3; word-break: break-word; }
  .meta { color: #9aa3b2; font-size: 12px; margin: 0 0 16px; }
  .meta span { display: block; }
  pre {
    margin: 0; white-space: pre-wrap; word-break: break-word;
    font: 14px/1.55 system-ui, -apple-system, "Segoe UI", sans-serif;
  }
  .empty { color: #8b949e; font-style: italic; }
  @media (prefers-color-scheme: light) {
    html, body { background: #ffffff; color: #1f2328; }
    .meta { color: #59636e; }
    .empty { color: #6e7781; }
  }
</style></head><body>
<h1>${title}</h1>
${meta.length ? `<div class="meta">${meta.map((line) => `<span>${line}</span>`).join("")}</div>` : ""}
<pre${body ? "" : ' class="empty"'}>${body ? escapeEmailInfoHtml(body) : empty}</pre>
</body></html>`;
}
