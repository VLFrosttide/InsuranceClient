"use strict";
// The read-only page shown in the flow-info window - an email or a broker
// request while the Bulins portal covers the form. The email title and latest
// description (or the broker's message) are shown as selectable text, together
// with the rows the portal is being filled with, the office's non-Turk tick and
// the panel's two buttons. The worker copies only what they select (the
// window's right-click menu offers Copy, never a whole-area copy). No email
// HTML is trusted: every value is escaped and the body is rendered inside a
// <pre>.
//
// Free of Electron, so the escaping and the rows are tested with plain Node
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

  // The rows the portal is filled with, the office's non-Turk tick and the two
  // actions the in-page panel used to carry. An email or a broker request
  // shows them here instead of on the portal page (see the flow-info window).
  const rows = Array.isArray(source.rows)
    ? source.rows.filter((row) => row && row.value != null && row.value !== "")
    : [];
  const nonTurk = source.nonTurk === true;
  // The form opens the window before the portal does, when there is no tick to
  // report yet: only a boolean means "show the row".
  const showNonTurk = typeof source.nonTurk === "boolean";
  const valuesTitle = label(
    "valuesTitle",
    lang === "en" ? "Values typed into the portal" : "Стойности, попълнени в портала"
  );
  const fillAgain = label(
    "fillAgain",
    lang === "en" ? "Fill again" : "Попълни пак"
  );
  const clearFilled = label(
    "clear",
    lang === "en" ? "Clear filled" : "Изчисти попълненото"
  );
  const nonTurkLabel = label(
    "nonTurk",
    lang === "en" ? "Non-Turk (+5 €)" : "Не-турчин (+5 €)"
  );

  const rowHtml = rows
    .map((row) => {
      const key = escapeEmailInfoHtml(row.key || "");
      const mark = row.filled ? "✓" : "•";
      const markClass = row.suspect
        ? "mark suspect"
        : row.filled
          ? "mark filled"
          : "mark";
      return `<div class="info-row" data-key="${key}">
  <span class="${markClass}">${mark}</span>
  <span class="info-row-body">
    <span class="info-row-label">${escapeEmailInfoHtml(row.label || "")}</span>
    <span class="info-row-value">${escapeEmailInfoHtml(row.value)}</span>
  </span>
</div>`;
    })
    .join("");

  // The ✓/• marks and the tick are updated by main as the portal fills the
  // page (the same state the panel used to mirror). Free of template literals
  // so it can live inside this one.
  const script = rows.length || showNonTurk
    ? `<script>
(function () {
  var bridge = window.infoBridge;
  if (!bridge) return;
  var rowNodes = {};
  Array.prototype.forEach.call(
    document.querySelectorAll("#InfoRows .info-row"),
    function (node) { rowNodes[node.getAttribute("data-key")] = node; }
  );
  var nonTurkValue = document.getElementById("InfoNonTurkValue");
  var setMark = function (node, filled, suspect) {
    if (!node) return;
    var mark = node.querySelector(".mark");
    if (!mark) return;
    mark.textContent = filled ? "✓" : "•";
    mark.className = suspect ? "mark suspect" : filled ? "mark filled" : "mark";
  };
  if (typeof bridge.onState === "function") {
    bridge.onState(function (state) {
      if (!state || !Array.isArray(state.rows)) return;
      state.rows.forEach(function (row) {
        setMark(rowNodes[row.key], row.filled === true, row.suspect === true);
      });
      if (nonTurkValue) {
        nonTurkValue.textContent = state.nonTurk === true ? "✓" : "—";
        nonTurkValue.className =
          state.nonTurk === true ? "flag-value on" : "flag-value";
      }
    });
  }
  var fillAgain = document.getElementById("InfoFillAgain");
  if (fillAgain) fillAgain.addEventListener("click", function () { bridge.runFill(); });
  var clear = document.getElementById("InfoClear");
  if (clear) clear.addEventListener("click", function () { bridge.clearFilled(); });
})();
</script>`
    : "";

  const meta = [];
  if (from) meta.push(`${label("from", lang === "en" ? "From" : "От")} ${escapeEmailInfoHtml(from)}`);
  if (date) meta.push(`${label("date", lang === "en" ? "Date" : "Дата")} ${escapeEmailInfoHtml(date)}`);

  return `<!DOCTYPE html><html lang="${lang}"><head><meta charset="utf-8" />
<title>${title}</title>
<style>
  /* Both palettes are drawn below; listing both schemes lets Chromium paint
     native scrollbars and the selection in the same scheme as the page. */
  :root { color-scheme: light dark; }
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
  h2 { margin: 18px 0 6px; font-size: 12px; text-transform: uppercase; color: #9aa3b2; }
  #InfoRows { border: 1px solid #3a4250; border-radius: 8px; overflow: hidden; }
  .info-row {
    display: flex; gap: 8px; align-items: flex-start;
    padding: 6px 10px; border-top: 1px solid #2a303a;
  }
  .info-row:first-child { border-top: 0; }
  .mark { width: 14px; flex: 0 0 14px; font-weight: 700; color: #8b949e; }
  .mark.filled { color: #3fb950; }
  .mark.suspect { color: #d29922; }
  .info-row-body { flex: 1; display: flex; flex-direction: column; gap: 2px; }
  .info-row-label { color: #9aa3b2; font-size: 11px; text-transform: uppercase; }
  .info-row-value { color: #e8ecf3; font-weight: 600; word-break: break-word; }
  .info-row .mark.suspect ~ .info-row-body .info-row-value { color: #e8b341; }
  .flag {
    display: flex; gap: 8px; align-items: center;
    margin-top: 8px; padding: 6px 10px; border: 1px solid #3a4250; border-radius: 8px;
  }
  .flag-label { flex: 1; color: #9aa3b2; font-size: 11px; text-transform: uppercase; }
  .flag-value { font-weight: 700; color: #8b949e; }
  .flag-value.on { color: #3fb950; }
  .actions { display: flex; gap: 8px; margin-top: 12px; }
  .actions button {
    flex: 1; padding: 7px 10px; background: #2f3642; color: #e8ecf3;
    border: 1px solid #3a4250; border-radius: 6px; font-size: 13px; cursor: pointer;
  }
  .actions button:hover { background: #3a4250; }
  @media (prefers-color-scheme: light) {
    html, body { background: #ffffff; color: #1f2328; }
    .meta, h2, .info-row-label, .flag-label { color: #59636e; }
    .empty { color: #6e7781; }
    /* Every text colour the dark palette sets above needs its own ink here.
       The portal rows carry the dark theme's near-white value colour (#e8ecf3):
       on the white surface a broker request's values were invisible until
       selected. All the light inks are at least 4.5:1 on white - see the
       palette check in test/client/emailInfoHtml.test.cjs. */
    .mark, .flag-value { color: #59636e; }
    .mark.filled, .flag-value.on { color: #1a7f37; }
    .mark.suspect { color: #9a6700; }
    .info-row-value { color: #1f2328; }
    .info-row .mark.suspect ~ .info-row-body .info-row-value { color: #9a6700; }
    #InfoRows, .flag, .actions button { border-color: #d0d7de; }
    .info-row { border-top-color: #eaeef2; }
    .actions button { background: #f6f8fa; color: #1f2328; }
    .actions button:hover { background: #eaeef2; }
  }
</style></head><body>
<h1>${title}</h1>
${meta.length ? `<div class="meta">${meta.map((line) => `<span>${line}</span>`).join("")}</div>` : ""}
<pre${body ? "" : ' class="empty"'}>${body ? escapeEmailInfoHtml(body) : empty}</pre>
${rows.length ? `<h2>${valuesTitle}</h2>\n<div id="InfoRows">${rowHtml}</div>` : ""}
${showNonTurk ? `<div class="flag">\n  <span class="flag-label">${nonTurkLabel}</span>\n  <span class="flag-value${nonTurk ? " on" : ""}" id="InfoNonTurkValue">${nonTurk ? "✓" : "—"}</span>\n</div>` : ""}
${rows.length ? `<div class="actions">\n  <button type="button" id="InfoFillAgain">${fillAgain}</button>\n  <button type="button" id="InfoClear">${clearFilled}</button>\n</div>` : ""}
${script}
</body></html>`;
}
