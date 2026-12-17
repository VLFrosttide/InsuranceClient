"use strict";

// Node test for resizable table columns (renderTable in
// renderer/WorkPage/WorkPage.js + the .col-resizable rules in app.css).
//
// What must hold:
//   1. every rendered table is marked resizable and starts with automatic
//      widths (no fixed layout, no inline widths);
//   2. grabbing the right edge of a header starts a drag, freezes every column
//      at its current width, moves the dragged boundary, clamps it to a sane
//      minimum and saves the whole layout to localStorage;
//   3. the next render applies the stored widths with table-layout: fixed, so
//      a reload / sort / rebuilt tab draws the table exactly as it was left;
//   4. the click that ends a drag must not toggle the column sort, while an
//      ordinary header click still sorts; a click away from the edge never
//      starts a resize;
//   5. options.tableId keeps two tables with the same columns apart, and a
//      damaged or blocked localStorage never breaks the table.
//
// renderTable() is cut out of the real file and run in a vm against a minimal
// DOM - like the other WorkPage tests do.
//
// Run with:  node test/client/tableColumnResize.test.cjs   (or: npm test)

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.join(__dirname, "..", "..");
const WORKPAGE_JS = path.join(ROOT, "renderer", "WorkPage", "WorkPage.js");
const APP_CSS = path.join(ROOT, "renderer", "app.css");
const src = fs.readFileSync(WORKPAGE_JS, "utf8");
const css = fs.readFileSync(APP_CSS, "utf8");

// One function, from its first line to the first "}" at column 0 (WorkPage.js
// uses CRLF, hence the \r?).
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

const block = cutFunction(
  "function renderTable(items, columns, actions, rowClass, onRowClick, options) {"
);

// --- fakes -------------------------------------------------------------------
function makeElement(tag) {
  const node = {
    tag: tag,
    tagName: String(tag || "").toUpperCase(),
    text: "",
    textContent: "",
    children: [],
    attrs: {},
    className: "",
    style: {},
    listeners: {},
    _width: 0,
    _left: 0,
    appendChild(child) {
      node.children.push(child);
      return child;
    },
    replaceChildren(...kids) {
      node.children = kids.filter(Boolean);
    },
    setAttribute(name, value) {
      node.attrs[name] = String(value);
      if (name === "class") node.className = String(value);
      if (name === "style") {
        String(value)
          .split(";")
          .forEach((part) => {
            const at = part.indexOf(":");
            if (at < 0) return;
            const key = part.slice(0, at).trim();
            const val = part.slice(at + 1).trim();
            if (key) node.style[key] = val;
          });
      }
    },
    getAttribute(name) {
      return node.attrs[name];
    },
    addEventListener(type, fn) {
      (node.listeners[type] = node.listeners[type] || []).push(fn);
    },
    removeEventListener(type, fn) {
      node.listeners[type] = (node.listeners[type] || []).filter(
        (f) => f !== fn
      );
    },
    dispatch(type, payload) {
      for (const fn of (node.listeners[type] || []).slice()) fn(payload || {});
    },
    getBoundingClientRect() {
      const width = node._width || 0;
      const left = node._left || 0;
      return { left, width, right: left + width, top: 0, height: 24, bottom: 24 };
    },
  };
  node.classList = {
    _tokens() {
      return node.className.split(/\s+/).filter(Boolean);
    },
    add(...names) {
      const set = new Set(node.classList._tokens());
      names.forEach((n) => set.add(n));
      node.className = Array.from(set).join(" ");
    },
    remove(...names) {
      const drop = new Set(names);
      node.className = node.classList
        ._tokens()
        .filter((n) => !drop.has(n))
        .join(" ");
    },
    contains(name) {
      return node.classList._tokens().includes(name);
    },
  };
  return node;
}

// el() as common.js defines it.
function el(tag, text, attrs) {
  const node = makeElement(tag);
  if (text !== undefined && text !== null) {
    node.text = String(text);
    node.textContent = String(text);
  }
  if (attrs) {
    for (const key in attrs) {
      if (key === "class") node.className = attrs[key];
      else if (key === "type") node.type = attrs[key];
      else node.setAttribute(key, attrs[key]);
    }
  }
  return node;
}

function makeEventTarget() {
  const listeners = {};
  return {
    listeners,
    addEventListener(type, fn) {
      (listeners[type] = listeners[type] || []).push(fn);
    },
    removeEventListener(type, fn) {
      listeners[type] = (listeners[type] || []).filter((f) => f !== fn);
    },
    dispatch(type, event) {
      for (const fn of (listeners[type] || []).slice()) fn(event || {});
    },
  };
}

function makeStorage() {
  const map = new Map();
  return {
    map,
    broken: false,
    getItem(key) {
      if (this.broken) throw new Error("storage blocked");
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      if (this.broken) throw new Error("storage blocked");
      map.set(key, String(value));
    },
    removeItem(key) {
      map.delete(key);
    },
    clear() {
      map.clear();
    },
  };
}

const STORAGE_KEY = "tableColumnWidths";
const CTX = {
  console,
  t: (key) => key,
  el,
  window: makeEventTarget(),
  document: { body: makeElement("body") },
  localStorage: makeStorage(),
  setTimeout,
};
vm.createContext(CTX);
vm.runInContext(block + "\nglobalThis.renderTable = renderTable;", CTX, {
  filename: "WorkPage.js#renderTable",
});
const { renderTable } = CTX;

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
  if (a !== b)
    throw new Error((msg || "values differ") + ` (got ${a}, want ${b})`);
}
function ok(value, msg) {
  if (!value) throw new Error(msg || "expected a truthy value");
}

const DEFAULT_COLUMNS = [
  { key: "A", label: "A" },
  { key: "B", label: "B" },
  { key: "C", label: "C" },
];

function render(columns, actions, options) {
  return renderTable(
    [{ id: 1 }],
    columns || DEFAULT_COLUMNS,
    actions,
    null,
    null,
    options
  );
}

function headers(table) {
  return table.children[0].children[0].children;
}

function setHeaderWidths(cells, widths) {
  let left = 0;
  cells.forEach((cell, i) => {
    cell._width = widths[i];
    cell._left = left;
    left += widths[i];
  });
}

function pointerDown(cell, clientX) {
  let prevented = false;
  let stopped = false;
  cell.dispatch("pointerdown", {
    button: 0,
    clientX,
    pointerId: 1,
    preventDefault() {
      prevented = true;
    },
    stopPropagation() {
      stopped = true;
    },
  });
  return { prevented, stopped };
}

function stored() {
  const raw = CTX.localStorage.getItem(STORAGE_KEY);
  return raw ? JSON.parse(raw) : null;
}

(async () => {
  console.log("Insurance — resizable table columns");

  await check("rendered tables are resizable and start with automatic widths", () => {
    CTX.localStorage.clear();
    const table = render();
    ok(table.classList.contains("col-resizable"), "table marked col-resizable");
    ok(
      !table.classList.contains("col-widths-fixed"),
      "no fixed layout without saved widths"
    );
    for (const th of headers(table)) {
      ok(!th.style.width, "no inline width on " + th.text);
    }
  });

  await check("dragging a column edge moves it and remembers every width", () => {
    CTX.localStorage.clear();
    const table = render();
    const cells = headers(table);
    setHeaderWidths(cells, [200, 120, 80]);
    const started = pointerDown(cells[0], 196);
    ok(started.prevented, "the drag takes over the gesture");
    ok(started.stopped, "the header click is not started");
    ok(
      table.classList.contains("col-widths-fixed"),
      "the fixed layout is switched on for the drag"
    );
    eq(
      cells.map((c) => c.style.width),
      ["200px", "120px", "80px"],
      "every column is frozen at its current width"
    );
    ok(
      CTX.document.body.classList.contains("col-resizing"),
      "the body carries the dragging cursor class"
    );

    CTX.window.dispatch("pointermove", { clientX: 246 });
    eq(cells[0].style.width, "250px", "the dragged column follows the pointer");
    eq(cells[1].style.width, "120px", "the neighbour stays put");
    eq(cells[2].style.width, "80px", "the last column stays put");

    CTX.window.dispatch("pointerup", { clientX: 246 });
    ok(
      !CTX.document.body.classList.contains("col-resizing"),
      "the dragging cursor class is removed"
    );
    eq(stored(), { "A|B|C": { A: 250, B: 120, C: 80 } }, "all widths stored");
    eq(
      CTX.window.listeners.pointermove,
      [],
      "the drag listeners are cleaned up"
    );
  });

  await check("the next render restores the stored widths", () => {
    CTX.localStorage.clear();
    CTX.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ "A|B|C": { A: 250, B: 120, C: 80 } })
    );
    const table = render();
    const cells = headers(table);
    eq(
      cells.map((c) => c.style.width),
      ["250px", "120px", "80px"],
      "widths applied on render"
    );
    ok(
      table.classList.contains("col-widths-fixed"),
      "fixed layout applied on render"
    );
  });

  await check("a column cannot be dragged below the minimum width", () => {
    CTX.localStorage.clear();
    const table = render();
    const cells = headers(table);
    setHeaderWidths(cells, [200, 120, 80]);
    pointerDown(cells[0], 196);
    CTX.window.dispatch("pointermove", { clientX: -400 });
    eq(cells[0].style.width, "40px", "clamped to the 40px floor");
    CTX.window.dispatch("pointerup", { clientX: -400 });
    eq(stored()["A|B|C"], { A: 40, B: 120, C: 80 }, "the floor is persisted");
  });

  await check("a click in the middle of a header never starts a resize", () => {
    CTX.localStorage.clear();
    let sorted = 0;
    const table = render([
      { key: "A", label: "A", onHeaderClick: () => sorted++ },
      { key: "B", label: "B", onHeaderClick: () => sorted++ },
    ]);
    const cells = headers(table);
    setHeaderWidths(cells, [200, 120]);
    const started = pointerDown(cells[0], 80);
    ok(!started.prevented, "the ordinary click is left alone");
    ok(
      !table.classList.contains("col-widths-fixed"),
      "no fixed layout was switched on"
    );
    cells[0].dispatch("click", {});
    eq(sorted, 1, "the header click sorted the column");
  });

  await check("the click that ends a drag does not sort the column", async () => {
    CTX.localStorage.clear();
    let sorted = 0;
    const table = render([
      { key: "A", label: "A", onHeaderClick: () => sorted++ },
      { key: "B", label: "B", onHeaderClick: () => sorted++ },
    ]);
    const cells = headers(table);
    setHeaderWidths(cells, [200, 120]);
    pointerDown(cells[0], 196);
    CTX.window.dispatch("pointermove", { clientX: 230 });
    CTX.window.dispatch("pointerup", { clientX: 230 });
    cells[0].dispatch("click", {});
    eq(sorted, 0, "the drag's click was swallowed");
    // Let the guard clear, then an ordinary click sorts again.
    await new Promise((resolve) => setTimeout(resolve, 5));
    cells[0].dispatch("click", {});
    eq(sorted, 1, "a later click sorts normally");
  });

  await check("the actions column is remembered as well", () => {
    CTX.localStorage.clear();
    CTX.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        "A|B|__actions": { A: 300, B: 100, __actions: 90 },
      })
    );
    const table = render(
      [
        { key: "A", label: "A" },
        { key: "B", label: "B" },
      ],
      [{ label: "Edit", onClick: () => {} }]
    );
    const cells = headers(table);
    eq(
      cells.map((c) => c.style.width),
      ["300px", "100px", "90px"],
      "the actions column keeps its own width"
    );
  });

  await check("explicit tableIds keep same-column tables apart", () => {
    CTX.localStorage.clear();
    CTX.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        left: { A: 310, B: 110, C: 90 },
        right: { A: 120, B: 220, C: 140 },
      })
    );
    const left = headers(render(undefined, undefined, { tableId: "left" }));
    const right = headers(render(undefined, undefined, { tableId: "right" }));
    eq(
      left.map((c) => c.style.width),
      ["310px", "110px", "90px"],
      "the left table uses its own widths"
    );
    eq(
      right.map((c) => c.style.width),
      ["120px", "220px", "140px"],
      "the right table uses its own widths"
    );
  });

  await check("a damaged stored value falls back to automatic widths", () => {
    CTX.localStorage.clear();
    CTX.localStorage.setItem(STORAGE_KEY, "{oops");
    let table = render();
    ok(!table.classList.contains("col-widths-fixed"), "broken JSON ignored");

    CTX.localStorage.setItem(STORAGE_KEY, "[]");
    table = render();
    ok(!table.classList.contains("col-widths-fixed"), "a JSON array ignored");

    CTX.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ "A|B|C": { A: "wide", B: -5, C: 10 } })
    );
    table = render();
    eq(
      headers(table).map((c) => c.style.width),
      [undefined, undefined, "40px"],
      "only a real number is used, and never below the floor"
    );
  });

  await check("a blocked storage neither throws nor loses the drag", () => {
    CTX.localStorage.clear();
    CTX.localStorage.broken = true;
    const table = render();
    const cells = headers(table);
    setHeaderWidths(cells, [200, 120, 80]);
    pointerDown(cells[0], 196);
    CTX.window.dispatch("pointermove", { clientX: 220 });
    CTX.window.dispatch("pointerup", { clientX: 220 });
    eq(cells[0].style.width, "224px", "the drag still moved the column");
    CTX.localStorage.broken = false;
    eq(CTX.localStorage.getItem(STORAGE_KEY), null, "nothing was written");
  });

  await check("the stylesheet ships the resize strip and fixed layout", () => {
    ok(css.includes(".col-resizable th::after"), "the grab strip exists");
    ok(
      /\.col-resizable th::after\s*\{[^}]*cursor:\s*col-resize/.test(css),
      "the strip shows the resize cursor"
    );
    ok(
      /\.col-resizable\.col-widths-fixed\s*\{[^}]*table-layout:\s*fixed/.test(
        css
      ),
      "stored widths use the fixed layout"
    );
    ok(
      /body\.col-resizing\s*\{|body\.col-resizing,\s*\nbody\.col-resizing \*/.test(
        css
      ),
      "the dragging cursor rule exists"
    );
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();



