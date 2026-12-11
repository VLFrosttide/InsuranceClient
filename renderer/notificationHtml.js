"use strict";

// The message of a broker notification, as this window may show it.
//
// The office writes the announcement in a rich-text box (bold, lists, links,
// paragraphs), and the server stores the formatted message next to the readable
// text. Both of those end up in a page - the compose box, the dashboard's
// detail window, the broker's card - so the markup is checked here as well as
// on the server: a client never puts markup it has not checked into the DOM,
// even when it trusts where the markup came from.
//
// This is the same allowlist the server uses (InsuranceServer/Mail/
// notificationHtml.js), with one deliberate difference: a LINK is kept as text
// with its address in a tooltip. Neither client can open a browser, and a
// click inside a card must never navigate the app away from itself, so an <a>
// without an href is exactly the right thing to render here.

const NOTIFICATION_HTML_TAGS = new Set([
  "p",
  "div",
  "br",
  "span",
  "b",
  "strong",
  "i",
  "em",
  "u",
  "s",
  "strike",
  "del",
  "sub",
  "sup",
  "ul",
  "ol",
  "li",
  "blockquote",
  "h1",
  "h2",
  "h3",
  "h4",
  "hr",
  "a",
  "code",
  "pre",
]);

const NOTIFICATION_HTML_VOID = new Set(["br", "hr"]);

// Elements dropped together with their content: that is code, not a message.
const NOTIFICATION_HTML_DROP = new Set([
  "script",
  "style",
  "iframe",
  "frame",
  "frameset",
  "object",
  "embed",
  "applet",
  "svg",
  "math",
  "template",
  "textarea",
  "select",
  "option",
  "title",
  "head",
  "noscript",
  "form",
  "input",
  "button",
  "link",
  "meta",
]);

const NOTIFICATION_HTML_SCHEME = /^(https?|mailto|tel):/i;

/**
 * Split HTML into text runs and tags, honouring quotes ("a > b" inside an
 * attribute does not end the tag) and treating an unterminated "<" as text.
 *
 * @param {string} html
 * @returns {Array<{type: "text"|"tag", value: string}>}
 */
function notificationHtmlTokens(html) {
  const tokens = [];
  let text = "";
  let index = 0;
  while (index < html.length) {
    const open = html.indexOf("<", index);
    if (open < 0) {
      text += html.slice(index);
      break;
    }
    text += html.slice(index, open);

    let end = open + 1;
    let quote = "";
    for (; end < html.length; end++) {
      const ch = html[end];
      if (quote) {
        if (ch === quote) quote = "";
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        continue;
      }
      if (ch === ">") break;
    }
    if (end >= html.length) {
      text += html.slice(open);
      break;
    }

    if (text) {
      tokens.push({ type: "text", value: text });
      text = "";
    }
    tokens.push({ type: "tag", value: html.slice(open, end + 1) });
    index = end + 1;
  }
  if (text) tokens.push({ type: "text", value: text });
  return tokens;
}

/**
 * Name, direction and attributes of one tag, or null when it is a comment,
 * a doctype or something unparsable.
 *
 * @param {string} raw
 * @returns {{name: string, closing: boolean, selfClosing: boolean,
 *   attributes: string}|null}
 */
function notificationHtmlParseTag(raw) {
  const inner = raw.slice(1, -1).trim();
  if (!inner || inner.startsWith("!") || inner.startsWith("?")) return null;
  const closing = inner.startsWith("/");
  const body = closing ? inner.slice(1).trim() : inner;
  const match = /^([a-zA-Z][a-zA-Z0-9-]*)/.exec(body);
  if (!match) return null;
  return {
    name: match[1].toLowerCase(),
    closing,
    selfClosing: /\/\s*$/.test(body),
    attributes: closing ? "" : body.slice(match[0].length),
  };
}

/** The value of one attribute, quoted or not. "" when it is absent. */
function notificationHtmlAttribute(source, name) {
  const pattern = new RegExp(
    `(?:^|[\\s"'])/?${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'\`=<>]+))`,
    "i"
  );
  const match = pattern.exec(String(source || ""));
  if (!match) return "";
  return match[1] || match[2] || match[3] || "";
}

/** Escape a value so it can be written inside a double-quoted attribute. */
function notificationEscapeAttribute(value) {
  return String(value == null ? "" : value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Escape text so it is shown as typed, never parsed. */
function notificationEscapeHtml(value) {
  return String(value == null ? "" : value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * A link this window may keep in the markup, or "" for anything else.
 *
 * The scheme is checked on the value AS IT ARRIVED: an entity-encoded
 * "&#106;avascript:" is refused instead of decoded, which is the whole point.
 *
 * @param {string} value
 * @returns {string}
 */
function notificationSafeHref(value) {
  const raw = String(value == null ? "" : value).trim();
  if (!raw || raw.length > 2000) return "";
  const compact = raw.replace(/[\u0000-\u0020\u007f]+/g, "");
  if (!NOTIFICATION_HTML_SCHEME.test(compact)) return "";
  if (/["'<>`\\]/.test(compact)) return "";
  return compact;
}

/**
 * The message as markup this window may put into the DOM.
 *
 * Tags outside the allowlist are removed and their text kept; elements that
 * can execute or restyle are dropped with everything inside them; every
 * attribute except a link's address is removed, so no `onclick`, `style` or
 * `src` survives.
 *
 * @param {string} html
 * @param {{keepLinks?: boolean}} [options]  `keepLinks` is for the COMPOSER:
 *   the office must see and edit the link it inserted. Everywhere else a link
 *   stays text, so a click cannot leave the page.
 * @returns {string}
 */
function notificationSanitizeHtml(html, options) {
  const opts = options || {};
  const source = String(html == null ? "" : html);
  if (!source.trim()) return "";

  const tokens = notificationHtmlTokens(source);
  // No tag at all means plain text - one line typed into the box, a message
  // from an older client. Its "<" and its line breaks are literal, so it is
  // decoded (it may already be escaped) and split into paragraphs.
  if (
    !tokens.some(
      (token) => token.type === "tag" && notificationHtmlParseTag(token.value)
    )
  ) {
    return notificationTextToHtml(notificationDecodeEntities(source));
  }

  const out = [];
  const dropping = [];
  for (const token of tokens) {
    if (token.type === "text") {
      if (dropping.length === 0) out.push(token.value);
      continue;
    }

    const tag = notificationHtmlParseTag(token.value);
    if (!tag) continue;

    if (NOTIFICATION_HTML_DROP.has(tag.name)) {
      if (tag.closing) {
        if (dropping[dropping.length - 1] === tag.name) dropping.pop();
      } else if (!tag.selfClosing) {
        dropping.push(tag.name);
      }
      continue;
    }
    if (dropping.length > 0) continue;
    if (!NOTIFICATION_HTML_TAGS.has(tag.name)) continue;

    if (tag.closing) {
      out.push(`</${tag.name}>`);
      continue;
    }
    if (NOTIFICATION_HTML_VOID.has(tag.name)) {
      out.push(`<${tag.name}>`);
      continue;
    }
    if (tag.name === "a") {
      const href = notificationSafeHref(
        notificationHtmlAttribute(tag.attributes, "href")
      );
      // The value arrives HTML-escaped ("?a=1&amp;b=2"): it is decoded once and
      // escaped again, so a link keeps its own "&" instead of growing another
      // "amp;" every time the message is opened. The scheme was checked above,
      // on the value as it arrived - before decoding could disguise it.
      const address = href ? notificationDecodeEntities(href) : "";
      if (address && opts.keepLinks) {
        out.push(
          `<a href="${notificationEscapeAttribute(address)}" rel="noopener noreferrer">`
        );
      } else if (address) {
        // The target, not a live link: a tooltip is all a card can offer
        // without a browser behind it.
        out.push(`<a title="${notificationEscapeAttribute(address)}">`);
      } else {
        out.push("<a>");
      }
      continue;
    }
    out.push(`<${tag.name}>`);
  }

  return out
    .join("")
    .replace(/<(p|div)>\s*(<br>)?\s*<\/\1>/gi, "")
    .trim();
}

/**
 * The readable text of a message: what the character counter counts, what the
 * form checks before sending, and what a plain-text card shows.
 *
 * @param {string} html
 * @returns {string}
 */
function notificationPlainText(html) {
  const text = String(html == null ? "" : html)
    .replace(/<\s*(script|style)[\s\S]*?<\s*\/\s*\1\s*>/gi, "")
    .replace(/<\s*li[^>]*>/gi, "• ")
    .replace(/<\s*(br|hr)[^>]*>/gi, "\n")
    .replace(/<\s*\/\s*(p|div|li|h[1-6]|blockquote|tr|ul|ol)\s*>/gi, "\n")
    .replace(/<[^>]+>/g, "");

  return notificationDecodeEntities(text)
    .split("\n")
    .map((line) => line.replace(/[ \t\f\v\r]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Decode the few entities a composer produces, "&amp;" last. */
function notificationDecodeEntities(text) {
  const fromCode = (_match, code) => {
    const point = Number(code);
    if (!Number.isInteger(point) || point < 1 || point > 0x10ffff) return "";
    try {
      return String.fromCodePoint(point);
    } catch (err) {
      return "";
    }
  };
  return String(text)
    .replace(/&nbsp;/gi, " ")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&apos;|&#0*39;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (match, hex) =>
      fromCode(match, parseInt(hex, 16))
    )
    .replace(/&#(\d+);/g, fromCode)
    .replace(/&amp;/gi, "&");
}

/**
 * Plain text as HTML - what a notification written before the rich composer
 * (or one a broker's client only has as text) looks like once it is rendered.
 *
 * @param {string} text
 * @returns {string}
 */
function notificationTextToHtml(text) {
  const escaped = notificationEscapeHtml(
    String(text == null ? "" : text).replace(/\r\n?/g, "\n")
  );
  return escaped
    .split(/\n{2,}/)
    .map((paragraph) => `<p>${paragraph.replace(/\n/g, "<br>")}</p>`)
    .join("");
}

/**
 * The markup of one notification, whichever shape the server sent it in.
 *
 * @param {{body?: string, bodyHtml?: string}} notification
 * @param {{keepLinks?: boolean}} [options]
 * @returns {string}
 */
function notificationBodyHtml(notification, options) {
  const item = notification || {};
  const html = String(item.bodyHtml || "");
  return html.trim()
    ? notificationSanitizeHtml(html, options)
    : notificationSanitizeHtml(notificationTextToHtml(item.body), options);
}

