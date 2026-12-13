"use strict";

// Node test for the always-visible header filters of the tables:
//
//   1. brokerNameMatches / rowMatchesHeaderFilter - the matching rules cut out
//      of renderer/WorkPage/WorkPage.js (script- and case-insensitive, so
//      "lesovo" finds "ГКПП Лесово"; an empty filter shows every row);
//   2. applyHeaderFilterToRows - matching rows stay visible and the rest are
//      hidden in place (rows are never removed, so the caret keeps its place);
//   3. tableHeaderFilter / brokerNameFilterHeader / userNameFilterHeader - the
//      REAL header component: a text input shown at all times whose placeholder
//      is the column's own label ("Name" for brokers, "Username" for users),
//      with a ✕ that clears it.
//
// The DOM-touching code is cut out of WorkPage.js (which cannot be loaded
// directly) and run in a vm with `el` / `t` stubbed, like the other WorkPage
// tests do.
//
// Run with:  node test/client/tableHeaderFilter.test.cjs   (or: npm test)

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const WORKPAGE_JS = path.join(
  __dirname,
  "..",
  "..",
  "renderer",
  "WorkPage",
  "WorkPage.js"
);
const source = fs.readFileSync(WORKPAGE_JS, "utf8");

function between(startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  if (start === -1) {
    console.error("Could not find in WorkPage.js: " + startMarker);
    process.exit(1);
  }
  const end = source.indexOf(endMarker, start + startMarker.length);
  if (end === -1) {
    console.error("Could not find the end of: " + startMarker);
    process.exit(1);
  }
  return source.slice(start, end);
}

// One function, from its first line to the first "}" at column 0 (CRLF file).
function cutFunction(marker) {
  const start = source.indexOf(marker);
  if (start === -1) {
    console.error("Could not find in WorkPage.js: " + marker);
    process.exit(1);
  }
  const tail = source.slice(start);
  const closing = /\r?\n}\r?\n/.exec(tail);
  if (!closing) {
    console.error("Could not find the end of " + marker);
    process.exit(1);
  }
  return tail.slice(0, closing.index + closing[0].length);
}

// The transliteration map, brokerNameMatches and rowMatchesHeaderFilter live
// together; cut that whole block. applyHeaderFilterToRows sits with the other
// table helpers, further down the file.
const matchingBlock =
  between("const BROKER_CYR_TO_LAT = {", "async function adminInsurancesByDate(") +
  "\n" +
  cutFunction("function applyHeaderFilterToRows(rows, query) {");

// --- fake DOM just rich enough for the header component ----------------------
function makeNode(tag, text, attrs) {
  const node = {
    tag,
    text: text === undefined || text === null ? "" : String(text),
    children: [],
    listeners: {},
    className: (attrs && attrs.class) || "",
    style: {},
    attrs: Object.assign({}, attrs),
    value: "",
    focused: false,
  };
  node.classList = {
    _tokens() {
      return node.className.split(/\s+/).filter(Boolean);
    },
    add(name) {
      if (!this._tokens().includes(name)) {
        node.className = this._tokens().concat(name).join(" ");
      }
    },
    remove(name) {
      node.className = this._tokens().filter((t) => t !== name).join(" ");
    },
    contains(name) {
      return this._tokens().includes(name);
    },
    toggle(name, on) {
      const want = on === undefined ? !this.contains(name) : Boolean(on);
      if (want) this.add(name);
      else this.remove(name);
      return want;
    },
  };
  node.appendChild = (child) => {
    node.children.push(child);
    return child;
  };
  node.setAttribute = (name, value) => {
    node.attrs[name] = value;
    if (name === "class") node.className = String(value);
  };
  node.addEventListener = (event, fn) => {
    (node.listeners[event] = node.listeners[event] || []).push(fn);
  };
  node.dispatch = (event, payload) => {
    for (const fn of node.listeners[event] || []) fn(payload || {});
  };
  node.focus = () => {
    node.focused = true;
  };
  node.blur = () => {
    node.focused = false;
    node.dispatch("blur");
  };
  return node;
}

const CTX = {
  console,
  el: makeNode,
  t: (key) => `T:${key}`,
};
vm.createContext(CTX);
vm.runInContext(
  [
    "let brokerNameFilter = '';",
    "let userUsernameFilter = '';",
    matchingBlock,
    cutFunction("function tableHeaderFilter(options) {"),
    cutFunction("function brokerNameFilterHeader(onChange) {"),
    cutFunction("function userNameFilterHeader(onChange) {"),
    "globalThis.__filterState = function () {",
    "  return { broker: brokerNameFilter, user: userUsernameFilter };",
    "};",
    "globalThis.__resetFilter = function () {",
    "  brokerNameFilter = '';",
    "  userUsernameFilter = '';",
    "};",
    "globalThis.__setBrokerQuery = function (value) {",
    "  brokerNameFilter = value;",
    "};",
  ].join("\n"),
  CTX,
  { filename: "WorkPage.js#headerFilters" }
);
const {
  brokerNameMatches,
  rowMatchesHeaderFilter,
  brokerCodeMatchesQuery,
  brokerNameFilterHeader,
  userNameFilterHeader,
} = CTX;
const applyHeaderFilterToRows = CTX.applyHeaderFilterToRows;
const state = CTX.__filterState;

let passed = 0;
let failed = 0;
function check(name, fn) {
  try {
    fn();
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
function ok(value, label) {
  if (!value) throw new Error(label || "expected a truthy value");
}

console.log("Table header filters (brokers Name / users Username)");

// --- matching rules ----------------------------------------------------------
check("names match regardless of script and case", () => {
  ok(brokerNameMatches("ГКПП Лесово", "Lesovo"), "Latin query, Cyrillic name");
  ok(brokerNameMatches("ГКПП Лесово", "lesovo"), "lower case");
  ok(brokerNameMatches("ГКПП Лесово", "Лесово"), "Cyrillic query");
  ok(brokerNameMatches("Lesovo", "Лесово"), "Cyrillic query, Latin name");
  ok(brokerNameMatches("Euroins", "euro"), "partial word");
  ok(brokerNameMatches("ГКПП Капитан Андреево", "kap andreevo"), "two words");
});

check("names that do not match are rejected", () => {
  ok(!brokerNameMatches("ГКПП Лесово", "Harmanli"), "other name");
  ok(!brokerNameMatches("", "Lesovo"), "empty name");
  ok(!brokerNameMatches("Euroins", "   "), "blank query");
  ok(!brokerNameMatches("Euroins", "euro x"), "one word missing");
});

check("an empty filter keeps every row", () => {
  eq(rowMatchesHeaderFilter("ГКПП Лесово", ""), true, "empty");
  eq(rowMatchesHeaderFilter("ГКПП Лесово", "   "), true, "spaces");
  eq(rowMatchesHeaderFilter("ГКПП Лесово", null), true, "null");
  eq(rowMatchesHeaderFilter("ГКПП Лесово", undefined), true, "undefined");
});

check("a typed filter narrows the rows by their own text", () => {
  eq(rowMatchesHeaderFilter("ГКПП Лесово", "lesovo"), true, "match");
  eq(rowMatchesHeaderFilter("ГКПП Лесово", " harmanli "), false, "no match");
  eq(rowMatchesHeaderFilter("", "a"), false, "empty value");
  eq(rowMatchesHeaderFilter("worker1", "WORK"), true, "usernames match too");
});

// The insurance lookup's Broker field accepts a typed broker ID too ("2.1"), so
// the same block handles a row whose resolved owner code matches.
check("a broker ID matches the Broker field", () => {
  eq(brokerCodeMatchesQuery("2.1", "2.1"), true, "full ID");
  eq(brokerCodeMatchesQuery("4.2", "4"), true, "partial ID");
  eq(brokerCodeMatchesQuery("1.9", "1.9"), true, "email broker ID");
  eq(brokerCodeMatchesQuery("2.1", "9"), false, "other ID");
  eq(brokerCodeMatchesQuery("", "2.1"), false, "row without an ID");
  eq(brokerCodeMatchesQuery(null, "2.1"), false, "null ID");
  eq(brokerCodeMatchesQuery("2.1", "  "), false, "blank query");
  eq(brokerCodeMatchesQuery("2.1", null), false, "null query");
});

// --- hiding and showing the rendered rows ------------------------------------
function filterEntry(name) {
  return { name, row: makeNode("tr") };
}

check("an empty filter leaves every row visible", () => {
  const rows = [filterEntry("ГКПП Лесово"), filterEntry("Euroins")];
  eq(applyHeaderFilterToRows(rows, ""), 2, "all shown");
  for (const entry of rows) {
    eq(entry.row.classList.contains("table-filtered-out"), false, "shown");
  }
});

check("a typed filter hides the rows that do not match", () => {
  const rows = [
    filterEntry("ГКПП Лесово"),
    filterEntry("Euroins"),
    filterEntry("ГКПП Капитан Андреево"),
  ];
  eq(applyHeaderFilterToRows(rows, "lesovo"), 1, "one match");
  eq(rows[0].row.classList.contains("table-filtered-out"), false, "match kept");
  eq(rows[1].row.classList.contains("table-filtered-out"), true, "hidden");
  eq(rows[2].row.classList.contains("table-filtered-out"), true, "hidden");
});

check("rows come back when the filter is widened or cleared", () => {
  const rows = [filterEntry("ГКПП Лесово"), filterEntry("Euroins")];
  applyHeaderFilterToRows(rows, "lesovo");
  eq(rows[1].row.classList.contains("table-filtered-out"), true, "hidden");
  eq(applyHeaderFilterToRows(rows, "euro"), 1, "other match");
  eq(rows[0].row.classList.contains("table-filtered-out"), true, "hidden now");
  eq(rows[1].row.classList.contains("table-filtered-out"), false, "shown now");
  eq(applyHeaderFilterToRows(rows, ""), 2, "all back");
  eq(rows[0].row.classList.contains("table-filtered-out"), false, "shown");
});

check("no matches is reported as zero while the rows stay in the table", () => {
  const rows = [filterEntry("Euroins")];
  eq(applyHeaderFilterToRows(rows, "zzz"), 0, "none shown");
  eq(rows.length, 1, "the row is only hidden, never removed");
});

check("malformed row lists are tolerated", () => {
  eq(applyHeaderFilterToRows(null, "x"), 0, "null");
  eq(applyHeaderFilterToRows([null, {}, { row: null }], "x"), 0, "bad entries");
});

// --- the header component ----------------------------------------------------
// Every header test starts from an empty filter, so the shared state cannot
// leak between checks.
function freshBrokerHeader(onChange) {
  CTX.__resetFilter();
  return brokerNameFilterHeader(onChange);
}
function freshUserHeader(onChange) {
  CTX.__resetFilter();
  return userNameFilterHeader(onChange);
}

function parts(header) {
  const field = header.children[0];
  const searchInput = field.children[0];
  const clearBtn = field.children[1];
  return { field, searchInput, clearBtn };
}

check("the brokers header is an input at all times, labelled Name", () => {
  const header = freshBrokerHeader(() => {});
  const { searchInput, clearBtn } = parts(header);
  eq(header.children.length, 1, "the input is the whole header (no label)");
  eq(header.className, "table-header-filter", "the filter holder");
  eq(searchInput.value, "", "empty input");
  eq(searchInput.attrs.placeholder, "T:name", "the column label is the preview");
  eq(searchInput.attrs["aria-label"], "T:name", "screen readers hear it too");
  eq(searchInput.attrs.title, "T:brokerNameFilterHint", "the hover hint explains it");
  eq(clearBtn.style.display, "none", "clear hidden while empty");
});

check("typing filters the brokers rows through onChange", () => {
  let calls = 0;
  const header = freshBrokerHeader(() => calls++);
  const { searchInput, clearBtn } = parts(header);
  searchInput.value = "les";
  searchInput.dispatch("input");
  eq(state().broker, "les", "query");
  eq(calls, 1, "onChange calls");
  eq(clearBtn.style.display, "", "clear shown");
});

check("the ✕ clears the brokers filter and keeps the input ready", () => {
  let calls = 0;
  const header = freshBrokerHeader(() => calls++);
  const { searchInput, clearBtn } = parts(header);
  searchInput.value = "les";
  searchInput.dispatch("input");
  clearBtn.dispatch("click");
  eq(state().broker, "", "query cleared");
  eq(calls, 2, "onChange calls");
  eq(searchInput.value, "", "input cleared");
  eq(clearBtn.style.display, "none", "clear hidden");
  ok(searchInput.focused, "input still focused");
});

check("Escape clears the brokers filter", () => {
  const header = freshBrokerHeader(() => {});
  const { searchInput } = parts(header);
  searchInput.value = "euro";
  searchInput.dispatch("input");
  let prevented = false;
  searchInput.dispatch("keydown", {
    key: "Escape",
    preventDefault: () => {
      prevented = true;
    },
  });
  eq(state().broker, "", "query cleared");
  ok(prevented, "default prevented");
  eq(searchInput.value, "", "input cleared");
});

check("other keys leave the brokers filter alone", () => {
  const header = freshBrokerHeader(() => {});
  const { searchInput } = parts(header);
  searchInput.value = "euro";
  searchInput.dispatch("input");
  searchInput.dispatch("keydown", { key: "Enter", preventDefault: () => {} });
  eq(state().broker, "euro", "query kept");
  eq(searchInput.value, "euro", "the input still shows it");
});

check("a rebuilt brokers header keeps the active query", () => {
  const first = freshBrokerHeader(() => {});
  const firstParts = parts(first);
  firstParts.searchInput.value = "euro";
  firstParts.searchInput.dispatch("input");

  const rebuilt = brokerNameFilterHeader(() => {});
  const rebuiltParts = parts(rebuilt);
  eq(rebuiltParts.searchInput.value, "euro", "query restored");
  eq(rebuiltParts.clearBtn.style.display, "", "clear shown");
});

check("the users header is an input at all times, labelled Username", () => {
  const header = freshUserHeader(() => {});
  const { searchInput, clearBtn } = parts(header);
  eq(header.children.length, 1, "the input is the whole header (no label)");
  eq(searchInput.attrs.placeholder, "T:username", "the column label is the preview");
  eq(searchInput.attrs["aria-label"], "T:username", "screen readers hear it too");
  eq(searchInput.attrs.title, "T:userNameFilterHint", "the hover hint explains it");
  eq(clearBtn.style.display, "none", "clear hidden while empty");
});

check("typing filters the users rows and leaves the brokers query alone", () => {
  CTX.__resetFilter();
  CTX.__setBrokerQuery("les");
  let calls = 0;
  const header = userNameFilterHeader(() => calls++);
  const { searchInput } = parts(header);
  searchInput.value = "worker";
  searchInput.dispatch("input");
  eq(state().user, "worker", "username query");
  eq(state().broker, "les", "the brokers query is untouched");
  eq(calls, 1, "onChange calls");
});

check("clicks inside the input do not reach the sortable header", () => {
  const header = freshUserHeader(() => {});
  const { searchInput, clearBtn } = parts(header);
  let stopped = 0;
  const event = { stopPropagation: () => stopped++ };
  searchInput.dispatch("click", event);
  clearBtn.dispatch("click", event);
  eq(stopped, 2, "the table header never re-sorts while the field is used");
});

// --- wiring ------------------------------------------------------------------
check("the users table puts the filter in its Username header", () => {
  const start = source.indexOf("async function adminUsers() {");
  const end = source.indexOf("\nfunction registerUserForm()", start);
  ok(start >= 0 && end > start, "adminUsers is present");
  const block = source.slice(start, end);
  ok(
    block.includes("headerRender: () => userNameFilterHeader(applyUsernameFilter)"),
    "the Username header is the filter input"
  );
  ok(
    block.includes("applyHeaderFilterToRows(userFilterRows, query)"),
    "the rows are filtered in place"
  );
  ok(
    block.includes("onRender: (sorted, holder) =>"),
    "a sort re-applies the filter to the rebuilt rows"
  );
  ok(block.includes("userFilterStatus"), "a no-match message is shown");
});

check("the brokers table puts the filter in its Name header", () => {
  const start = source.indexOf("async function brokersView() {");
  const end = source.indexOf(
    "\n// Movement types the server writes FROM a policy",
    start
  );
  ok(start >= 0 && end > start, "brokersView is present");
  const block = source.slice(start, end);
  ok(
    block.includes("headerRender: () => brokerNameFilterHeader(applyBrokerNameFilter)"),
    "the Name header is the filter input"
  );
  ok(
    block.includes("applyHeaderFilterToRows(filterRows, query)"),
    "the rows are filtered in place"
  );
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);

