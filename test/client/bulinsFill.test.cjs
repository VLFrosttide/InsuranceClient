"use strict";

// Node test for what gets typed into the Bulins form (src/bulinsFields.js): the
// keyword tables, the payload, and the injected script itself, run against a
// small fake DOM.
//
// The script runs inside a page we do not control, so these checks are about the
// promises the app makes there: a value is only typed into an EMPTY input, a
// value that looks wrong is outlined in orange (never filled with amber), and
// "Clear filled" gives the page back exactly what it had.
//
// Run with:  node test/client/bulinsFill.test.cjs   (or: npm test)

const path = require("path");
const vm = require("vm");
const { pathToFileURL } = require("url");

const ROOT = path.join(__dirname, "..", "..");

let passed = 0;
let failed = 0;
async function check(name, fn) {
  try {
    await fn();
    passed++;
    console.log("  PASS  " + name);
  } catch (err) {
    failed++;
    console.log("  FAIL  " + name + "  -> " + ((err && err.stack) || err));
  }
}
function eq(actual, expected, msg) {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error((msg || "values differ") + ` (got ${a}, want ${b})`);
}
function ok(cond, msg) {
  if (!cond) throw new Error(msg || "expected truthy");
}

// ---------------------------------------------------------------------------
// A very small DOM: only what the injected script touches.
// ---------------------------------------------------------------------------
function fakePage() {
  const registry = new Map();

  function makeNode(tag) {
    const node = {
      tagName: String(tag).toUpperCase(),
      style: {},
      children: [],
      attributes: {},
      _text: "",
      classList: {
        _set: new Set(),
        add(name) {
          this._set.add(name);
        },
        remove(name) {
          this._set.delete(name);
        },
        contains(name) {
          return this._set.has(name);
        },
      },
      appendChild(child) {
        this.children.push(child);
        child.parentNode = this;
        return child;
      },
      get firstChild() {
        return this.children[0] || null;
      },
      removeChild(child) {
        const index = this.children.indexOf(child);
        if (index >= 0) this.children.splice(index, 1);
        child.parentNode = null;
        return child;
      },
      insertBefore(child, before) {
        const index = before ? this.children.indexOf(before) : -1;
        if (index >= 0) this.children.splice(index, 0, child);
        else this.children.push(child);
        child.parentNode = this;
        return child;
      },
      append(...kids) {
        kids.forEach((kid) => this.appendChild(kid));
      },
      remove() {
        if (this.parentNode) {
          this.parentNode.children = this.parentNode.children.filter((c) => c !== this);
        }
      },
      setAttribute(name, value) {
        this.attributes[name] = String(value);
      },
      getAttribute(name) {
        return Object.prototype.hasOwnProperty.call(this.attributes, name)
          ? this.attributes[name]
          : null;
      },
      removeAttribute(name) {
        delete this.attributes[name];
      },
      handlers: {},
      addEventListener(type, fn) {
        const key = String(type);
        if (!this.handlers[key]) this.handlers[key] = [];
        this.handlers[key].push(fn);
      },
      removeEventListener() {},
      dispatchEvent(event) {
        (this.handlers[event && event.type] || []).forEach((fn) => fn(event));
        return true;
      },
      click() {
        this.clicked = true;
        if (String(this.type || "").toLowerCase() === "checkbox") {
          this.checked = !this.checked;
        }
        // A click in this fake page stands for the worker's own click.
        (this.handlers.click || []).forEach((fn) =>
          fn({ type: "click", target: this, isTrusted: true })
        );
      },
      select() {},
      attachShadow() {
        const shadow = makeNode("#shadow-root");
        shadow.host = node;
        node.shadowRoot = shadow;
        return shadow;
      },
      getElementById(wanted) {
        const find = (item) => {
          if (item.id === wanted) return item;
          for (const child of item.children) {
            const hit = find(child);
            if (hit) return hit;
          }
          return null;
        };
        return find(node);
      },
      closest(selector) {
        const name = String(selector);
        if (name.includes("label")) return null;
        if (name.includes("tr") && this.__tr) return this.__tr;
        return this.__cell || null;
      },
      getBoundingClientRect() {
        return this.__rect || { width: 10, height: 10, top: this.__top || 0, left: 0 };
      },
      querySelectorAll() {
        return [];
      },
    };
    let id = "";
    Object.defineProperty(node, "id", {
      get() {
        return id;
      },
      set(value) {
        id = String(value);
        registry.set(id, node);
      },
      configurable: true,
    });
    Object.defineProperty(node, "textContent", {
      get() {
        return node._text;
      },
      set(value) {
        node._text = String(value);
      },
      configurable: true,
    });
    Object.defineProperty(node, "innerText", {
      get() {
        return node._text;
      },
      set(value) {
        node._text = String(value);
      },
      configurable: true,
    });
    return node;
  }

  const head = makeNode("head");
  const body = makeNode("body");
  // The inputs the script finds, filled in by makeInput() below.
  const inputNodes = [];
  // The portal's own navigation controls, made by makeNav() below.
  const navNodes = [];
  const document = {
    head,
    body,
    documentElement: makeNode("html"),
    getElementById: (id) => registry.get(id) || null,
    createElement: (tag) => makeNode(tag),
    querySelector: () => null,
    querySelectorAll: (selector) =>
      String(selector).includes("input") ? inputNodes.concat(navNodes) : [],
    execCommand: () => true,
    // The injected script listens for the worker's own edits here (see the
    // remembered-value tests). The handlers are only run by the test.
    listeners: {},
    addEventListener(type, fn) {
      const key = String(type);
      if (!this.listeners[key]) this.listeners[key] = [];
      this.listeners[key].push(fn);
    },
    dispatch(type, target, isTrusted) {
      (this.listeners[String(type)] || []).forEach((fn) =>
        fn({ type, target, isTrusted })
      );
    },
  };
  const windowListeners = {};
  const remembered = [];
  // The page the script thinks it is on: the portal's report/list pages are
  // skipped (see reportPage in src/bulinsFields.js).
  const location = { pathname: "/ims/tpl/BorderStep.isc" };

  return {
    document,
    inputNodes,
    navNodes,
    remembered,
    location,
    sandbox: {
      document,
      location,
      window: {
        getComputedStyle: () => ({}),
        innerHeight: 800,
        addEventListener(type, fn) {
          const key = String(type);
          if (!windowListeners[key]) windowListeners[key] = [];
          windowListeners[key].push(fn);
        },
      },
      navigator: {},
      Event: class {
        constructor(type) {
          this.type = type;
        }
      },
      setTimeout,
      clearTimeout,
      console,
    },
    registry,
    // One fillable input, with the printed label it sits under.
    makeInput(label, { tag = "input", value = "", type = "text", options, maxLength = 0, checked = false, name = "" } = {}) {
      const node = makeNode(tag);
      node.type = type;
      node.value = value;
      node.name = name;
      node.maxLength = maxLength;
      node.disabled = false;
      node.readOnly = false;
      node.checked = Boolean(checked);
      node.options = options || [];
      node.__cell = { innerText: label, textContent: label };
      inputNodes.push(node);
      return node;
    },
    // One of the portal's own clickable controls (its green page arrows).
    makeNav({ tag = "button", text = "", name = "", type = "", src = "", top = 0 } = {}) {
      const node = makeNode(tag);
      node.type = type;
      node.__top = top;
      node.textContent = text;
      if (name) node.setAttribute("name", name);
      if (src) node.setAttribute("src", src);
      navNodes.push(node);
      return node;
    },
  };
}

(async () => {
  const { FILL_TARGETS, overlayPayload, OVERLAY_SCRIPT } = await import(
    pathToFileURL(path.join(ROOT, "src", "bulinsFields.js")).href
  );
  const runOverlay = (page, payload) => {
    const script = OVERLAY_SCRIPT.replace("__PAYLOAD__", JSON.stringify(payload));
    vm.runInNewContext(script, page.sandbox);
  };
  await check("no keyword belongs to two fields", async () => {
    const owner = new Map();
    for (const [key, keywords] of FILL_TARGETS) {
      for (const keyword of keywords) {
        const seen = owner.get(keyword);
        ok(!seen || seen === key, `"${keyword}" is used by ${seen} and ${key}`);
        owner.set(keyword, key);
      }
    }
  });

  await check("scan markers respect employee edits, dropdown conflicts, OCR and defaults", () => {
    const page = fakePage();
    const options = [{ text: "--- изберете ---", value: "0" }, { text: "Бял", value: "1" }];
    const colour = page.makeInput("Цвят", { tag: "select", value: "0", options });
    const fuel = page.makeInput("Гориво", { tag: "select", value: "0", options: [options[0], { text: "Дизел", value: "2" }] });
    const seats = page.makeInput("Брой места", { name: "vehicle.seats" });
    const plate = page.makeInput("ДКН", { name: "vehicle.dkn" });
    const serial = page.makeInput("Номер на свидетелство", { name: "vehicle.RegistrationNumber" });
    const source = (el) => el.getAttribute("data-insurance-source");
    const payload = overlayPayload({ mode: "walkin", source: "scan",
      fields: { CarNumber: "34ABC123", Fuel: "Дизел", RegistrationNumber: "20250101123456789" },
      conflicts: { Colour: "Бял (7), Бял перла (5)" }, translations: { Fuel: "DIZEL" },
    }, { ready: true, fill: true });
    runOverlay(page, payload);
    eq(source(fuel), "translated");
    eq(source(plate), "scanned");
    eq(serial.value, "20250101123456789", "a numeric registration serial is not a VIN");
    eq(source(seats), "office");
    eq(colour.value, "0", "no default for an ambiguous colour");
    eq(source(colour), "conflict");
    colour.value = "1";
    page.document.dispatch("change", colour, true);
    eq(source(colour), "employee");
    plate.value = "";
    page.document.dispatch("input", plate, true);
    seats.value = "";
    page.document.dispatch("input", seats, true);
    runOverlay(page, payload);
    eq(plate.value, "", "a deliberate clear beats OCR");
    eq(seats.value, "", "a deliberate clear beats defaults");
    eq(source(colour), "employee", "manual choice clears warning");
    page.inputNodes.splice(page.inputNodes.indexOf(plate), 1);
    plate.isConnected = false;
    const redrawn = page.makeInput("ДКН", { name: "vehicle.dkn" });
    runOverlay(page, payload);
    eq(redrawn.value, "", "a portal redraw does not undo a clear");
  });

  await check("the payload carries the values, the flags and the panel rows", async () => {
    const payload = overlayPayload(
      {
        mode: "request",
        fields: { CarNumber: "34TEST123" },
        suspicious: ["Vin"],
        hint: [{ label: "PLAKA", value: "34TEST123", key: "CarNumber" }],
        labels: { title: "От скана" },
      },
      { fill: true }
    );
    eq(payload.mode, "request", "the flow's mode travels along");
    eq(payload.fields, { CarNumber: "34TEST123" }, "fields");
    eq(payload.suspicious, ["Vin"], "suspicious");
    eq(payload.hint.length, 1, "hint rows");
    eq(payload.fill, true, "fill");
    eq(payload.targets, FILL_TARGETS, "the keyword tables are passed along");
    eq(payload.defaults.country, "Турция", "the country default travels along");
    eq(payload.ready, true, "the overlay waits for the finished document");
    eq(payload.labels.title, "От скана", "the worker's language wins");
    ok(payload.labels.fillAgain, "the other labels keep their fallback");
  });

  await check("an empty context is safe", async () => {
    const payload = overlayPayload();
    eq(payload.fields, {}, "no fields");
    eq(payload.suspicious, [], "nothing flagged");
    eq(payload.hint, [], "no rows");
    eq(payload.fill, false, "no fill");
  });

  await check("the office's usual vehicle answers travel with the payload", async () => {
    const defaults = overlayPayload().defaults;
    eq(defaults.colour, "Бял", "the colour default");
    eq(defaults.purpose, "Лични нужди", "the purpose default");
    eq(defaults.registrationNumber, "0000000", "the certificate number");
    eq(defaults.vehicleKind, "Лек автомобил до 120 Kw", "the vehicle kind");
    ok(
      defaults.vehicleKindAliases.includes("Леки автомобили до 120 Kw"),
      "the plural wording is accepted too"
    );
    eq(defaults.doors, "5", "the doors default");
    eq(defaults.alarm, "Да", "the alarm default");
    eq(defaults.immobilizer, "Да", "the immobilizer default");
  });

  await check("the injected script parses with a payload in place", async () => {
    const script = OVERLAY_SCRIPT.replace(
      "__PAYLOAD__",
      JSON.stringify(overlayPayload({ fields: { CarNumber: "34TEST123" } }, { fill: true }))
    );
    ok(!script.includes("__PAYLOAD__"), "the placeholder was replaced");
    new Function(script);
  });

  await check("the saved page offers a completion button, disabled at 0/2", async () => {
    const page = fakePage();
    // The real page has timers; the script uses one to keep asking the portal
    // for its two print links. A stub keeps the test process free of a live
    // interval.
    page.sandbox.setInterval = () => 1;
    page.sandbox.clearInterval = () => {};
    page.sandbox.window.bulinsBridge = {
      onDownloads: () => () => {},
      complete: () => {},
      download: () => {},
    };

    const script = OVERLAY_SCRIPT.replace(
      "__PAYLOAD__",
      JSON.stringify(
        overlayPayload(
          {},
          {
            fill: false,
            ready: true,
            issued: true,
            downloads: { policy: false, invoice: false },
          }
        )
      )
    );
    vm.runInNewContext(script, page.sandbox);

    const button = page.document.getElementById("completeButton");
    ok(button, "the completion button exists");
    eq(button.disabled, true, "it is disabled until both PDFs are here");
    const hint = page.document.getElementById("completeHint");
    ok(hint && String(hint.textContent).includes("0/2"), "the count starts at 0/2");
  });

  await check("the values are typed in, and only the odd one is outlined", async () => {
    const page = fakePage();
    const plate = page.makeInput("(A) PLAKA");
    const vin = page.makeInput("(E) ŞASİ NO");
    const owner = page.makeInput("ADI SOYADI");
    const existing = page.makeInput("MARKASI", { value: "TOYOTA" });

    const script = OVERLAY_SCRIPT.replace(
      "__PAYLOAD__",
      JSON.stringify(
        overlayPayload(
          {
            fields: {
              CarNumber: "34TEST123",
              Vin: "NMTKR123",
              OwnerName: "AHMET YILMAZ",
              Make: "HONDA",
            },
            suspicious: ["Vin"],
            hint: [
              { label: "PLAKA", value: "34TEST123", key: "CarNumber" },
              { label: "ŞASİ NO", value: "NMTKR123", key: "Vin" },
            ],
          },
          { fill: true }
        )
      )
    );
    vm.runInNewContext(script, page.sandbox);

    eq(plate.value, "34TEST123", "the plate is typed in");
    eq(vin.value, "NMTKR123", "the VIN is typed in even though it looks wrong");
    eq(owner.value, "AHMET YILMAZ", "the owner is typed in");
    eq(existing.value, "TOYOTA", "a value that is already there is never overwritten");
    ok(plate.classList.contains("insurance-scan-suspect") === false, "a good value is not outlined");
    ok(vin.classList.contains("insurance-scan-suspect"), "a value that looks wrong is outlined");
    ok(owner.classList.contains("insurance-scan-suspect") === false, "a name is never outlined");

    const style = page.registry.get("__insurance_scan_style__");
    ok(style, "the stylesheet was injected");
    ok(style.textContent.includes("outline:2px solid"), "the outline is what is painted");
    ok(!style.textContent.includes("background"), "no colour is filled behind the value");

    const host = page.registry.get("__insurance_overlay__");
    ok(host, "the bar was injected");
    ok(host.shadowRoot, "the bar lives in a shadow root");
  });

  await check("with fill off nothing is typed", async () => {
    const page = fakePage();
    const plate = page.makeInput("(A) PLAKA");
    const script = OVERLAY_SCRIPT.replace(
      "__PAYLOAD__",
      JSON.stringify(
        overlayPayload({ fields: { CarNumber: "34TEST123" } }, { fill: false })
      )
    );
    vm.runInNewContext(script, page.sandbox);
    eq(plate.value, "", "the field was left alone");
  });

  await check("a select only takes a value it really offers", async () => {
    const page = fakePage();
    const vehicle = page.makeInput("ARAÇ CİNSİ", {
      tag: "select",
      options: [
        { value: "", text: "" },
        { value: "A", text: "Otomobil" },
        { value: "M", text: "Motosiklet" },
      ],
    });
    const script = OVERLAY_SCRIPT.replace(
      "__PAYLOAD__",
      JSON.stringify(
        overlayPayload({ fields: { Otomobil: "Automobile" } }, { fill: true })
      )
    );
    vm.runInNewContext(script, page.sandbox);
    eq(vehicle.value, "", "an option the page does not have is not guessed");

    const second = fakePage();
    const vehicle2 = second.makeInput("ARAÇ CİNSİ", {
      tag: "select",
      options: [
        { value: "", text: "" },
        { value: "A", text: "Otomobil" },
      ],
    });
    const script2 = OVERLAY_SCRIPT.replace(
      "__PAYLOAD__",
      JSON.stringify(overlayPayload({ fields: { Otomobil: "Otomobil" } }, { fill: true }))
    );
    vm.runInNewContext(script2, second.sandbox);
    eq(vehicle2.value, "A", "the matching option is picked");
  });
  await check("the period select is found by 'Период:' and takes the portal's option", async () => {
    const durationTarget = FILL_TARGETS.find(([key]) => key === "Duration");
    ok(durationTarget, "the duration is in the target table");
    ok(durationTarget[1].includes("период"), "the portal's Bulgarian label is listed");
    ok(durationTarget[1].includes("validity"), "the portal's Validity name is listed");

    const page = fakePage();
    const period = page.makeInput("Период:", {
      tag: "select",
      options: [
        { value: "", text: "--- изберете ---" },
        { value: "1", text: "1 AY" },
        { value: "3", text: "3 AY" },
        { value: "15", text: "15 GÜN" },
      ],
    });
    runOverlay(
      page,
      overlayPayload({ fields: { Duration: "3 месеца" } }, { fill: true })
    );
    eq(period.value, "3", "the Turkish option is chosen");
  });

  await check("the start date is never typed into the starting hour or minute", async () => {
    // The policy page's three start controls can print the same words ("
    // Başlangıç Tarihi"); they sit in that order too. Only the date takes the
    // date - the hour and the minute are not the start date (see
    // startTimePart and the kiosk's startHour / startMinute keys).
    const page = fakePage();
    const hour = page.makeInput("Başlangıç Tarihi", { name: "contract.ContractBeginHour" });
    const minute = page.makeInput("Başlangıç Tarihi", { name: "contract.ContractBeginMinute" });
    const date = page.makeInput("Başlangıç Tarihi", { name: "contract.ContractBegin" });
    runOverlay(
      page,
      overlayPayload({ fields: { StartDate: "19.11.2026" } }, { fill: true })
    );
    eq(date.value, "19.11.2026", "the start date lands in the date field");
    eq(hour.value, "", "never in the starting hour");
    eq(minute.value, "", "never in the starting minute");
  });



  await check("the country select takes the Bulgarian name the broker sent", async () => {
    const countryTarget = FILL_TARGETS.find(([key]) => key === "Country");
    ok(countryTarget, "the country select is in the target table");
    ok(countryTarget[1].includes("ülke"), "it is found by the portal's own label");

    const page = fakePage();
    const country = page.makeInput("ÜLKE", {
      tag: "select",
      options: [
        { value: "", text: "" },
        { value: "България", text: "България" },
        { value: "Турция", text: "Турция" },
      ],
    });
    const script = OVERLAY_SCRIPT.replace(
      "__PAYLOAD__",
      JSON.stringify(overlayPayload({ fields: { Country: "Турция" } }, { fill: true }))
    );
    vm.runInNewContext(script, page.sandbox);
    eq(country.value, "Турция", "the Bulgarian option is picked");
  });
  await check("the non-Turk tick is inserted above the country row", async () => {
    const page = fakePage();
    const tbody = page.document.createElement("tbody");
    const row = page.document.createElement("tr");
    tbody.appendChild(row);
    const country = page.makeInput("ДЪРЖАВА:", {
      tag: "select",
      options: [{ value: "", text: "--- изберете ---" }],
    });
    country.id = "border_Country_ID";
    country.__tr = row;
    row.appendChild(country);

    runOverlay(page, overlayPayload({ mode: "walkin" }, { fill: false }));

    ok(tbody.children[0] !== row, "a new row comes first");
    ok(tbody.children[1] === row, "the country row follows it");
    ok(
      page.document.getElementById("__insurance_nonturk__"),
      "the checkbox is in the new row"
    );
  });



  await check("scans have only compact controls and no OCR panel", async () => {
    const labels = {
      hide: "Hide info",
      show: "Show info",
      title: "From the scan",
      requestTitle: "From the request",
      infoTitle: "Info",
    };
    const hint = [{ label: "PLAKA", value: "34TEST123", key: "CarNumber" }];

    // An email or a broker request has no panel attached to the portal page:
    // its rows, tick and buttons live in the flow-info window instead.
    for (const mode of ["request", "email"]) {
      const page = fakePage();
      runOverlay(page, overlayPayload({ mode, hint, labels }, { fill: false }));
      eq(page.document.getElementById("panel"), null, `${mode}: no panel on the page`);
      eq(page.document.getElementById("toggle"), null, `${mode}: no toggle on the page`);
      ok(page.document.getElementById("back"), `${mode}: the back button stays`);
    }

    // A walk-in started with the button opens folded: the rows take no space
    // until the worker asks for them.
    const button = fakePage();
    runOverlay(
      button,
      overlayPayload({ mode: "walkin", hint, labels }, { fill: false })
    );
    const buttonPanel = button.document.getElementById("panel");
    const buttonToggle = button.document.getElementById("toggle");
    eq(buttonPanel.style.display, "none", "the button walk-in panel starts folded");
    eq(buttonToggle.textContent, "Show info", "the toggle offers the info");
    eq(
      button.document.getElementById("panelTitle").textContent,
      "From the scan",
      "the scan title"
    );
    buttonToggle.click();
    eq(buttonPanel.style.display, "block", "the toggle opens the panel");
    buttonToggle.click();
    eq(buttonPanel.style.display, "none", "and folds it again");

    // A scan has no info panel, including when OCR found values.
    const scan = fakePage();
    runOverlay(
      scan,
      overlayPayload(
        { mode: "walkin", scanFile: "C:\\Scans\\a.pdf", hint, labels },
        { fill: false }
      )
    );
    eq(scan.document.getElementById("panel"), null, "no OCR panel");
    eq(scan.document.getElementById("toggle"), null, "no toggle");
    ok(scan.document.getElementById("fillAgain"), "fill");
    ok(scan.document.getElementById("clear"), "clear");
    const cancel = scan.document.getElementById("cancelScan");
    eq(cancel.textContent, "Отказ", "short button");
    let cancelled = 0;
    scan.sandbox.window.bulinsBridge = { cancelScan: () => cancelled++ };
    cancel.click();
    eq(cancelled, 1, "the employee can request cancellation");
    runOverlay(scan, overlayPayload({ mode: "walkin", source: "scan" }, { issued: true }));
    eq(cancel.hidden, true, "hidden at PDF 0/2");
    cancel.click();
    eq(cancelled, 1, "cannot cancel after issue");

    // Nothing to list: the neutral title.
    const empty = fakePage();
    runOverlay(empty, overlayPayload({ mode: "walkin", labels }, { fill: false }));
    eq(
      empty.document.getElementById("panelTitle").textContent,
      "Info",
      "nothing to list: the generic title"
    );
  });

  await check("the flow-info window can read the rows and run the two actions", async () => {
    const page = fakePage();
    const plate = page.makeInput("(A) PLAKA");
    runOverlay(
      page,
      overlayPayload(
        {
          mode: "email",
          fields: { CarNumber: "34TEST123" },
          suspicious: ["CarNumber"],
          hint: [{ label: "PLAKA", value: "34TEST123", key: "CarNumber" }],
        },
        { fill: true }
      )
    );
    const shadow = page.registry.get("__insurance_overlay__").shadowRoot;
    ok(typeof shadow.__insuranceRunFill === "function", "Fill again is reachable");
    ok(
      typeof shadow.__insuranceClearFilled === "function",
      "Clear filled is reachable"
    );
    const state = shadow.__insurancePanelState();
    eq(state.rows.length, 1, "the row is reported");
    eq(state.rows[0].filled, true, "a typed value is marked filled");
    eq(state.rows[0].suspect, true, "a suspicious value is marked");
    eq(state.nonTurk, false, "the tick starts off");
    shadow.__insuranceClearFilled();
    eq(plate.value, "", "Clear filled empties the field");
    eq(
      shadow.__insurancePanelState().rows[0].filled,
      false,
      "the row is no longer filled"
    );
  });

  await check("the way back sits top-left, like the app's own form", async () => {
    const page = fakePage();
    runOverlay(page, overlayPayload({ mode: "walkin" }));
    const back = page.document.getElementById("back");
    ok(back, "the button exists");
    ok(back.style.cssText.includes("top:10px"), "top edge");
    ok(back.style.cssText.includes("left:10px"), "left edge");
    ok(!back.style.cssText.includes("right:10px"), "not pinned right");
    eq(back.textContent, "← Insurance", "same label");
  });

  await check("the fixed arrows click the portal's own arrows", async () => {
    const page = fakePage();
    const prevTarget = page.makeNav({ tag: "a", text: "← Geri", top: 900 });
    // The portal's next arrow is an image button whose name carries the word
    // without a separator, as server-side forms often do.
    const nextTarget = page.makeNav({ tag: "input", type: "image", name: "btnNext", top: 900 });
    runOverlay(
      page,
      overlayPayload({
        mode: "walkin",
        labels: { prev: "Previous page", next: "Next page" },
      })
    );
    const prev = page.document.getElementById("prevPage");
    const next = page.document.getElementById("nextPage");
    ok(prev && next, "both arrows are drawn");
    eq(prev.title, "Previous page", "prev tooltip");
    eq(next.title, "Next page", "next tooltip");
    eq(
      page.document.getElementById("nav").style.display,
      "inline-flex",
      "the pill is shown"
    );
    next.click();
    eq(nextTarget.clicked, true, "next activates the portal's next control");
    // A second navigation click is ignored for a moment, so a double click
    // cannot send two postbacks. Wait for that lock to pass.
    await new Promise((resolve) => setTimeout(resolve, 1250));
    prev.click();
    eq(prevTarget.clicked, true, "prev activates the portal's previous control");
  });

  await check("no arrows on the page means no fixed arrows", async () => {
    const page = fakePage();
    runOverlay(page, overlayPayload({ mode: "walkin" }));
    eq(
      page.document.getElementById("nav").style.display,
      "none",
      "the pill stays hidden"
    );
  });

  await check("the fixed arrows appear once the page has finished loading", async () => {
    // A page is injected twice: dom-ready (the document is still building) and
    // did-finish-load. The arrows are created by the first injection, so the
    // sync that decides whether they show must follow the LAST payload - a sync
    // kept from dom-ready held ready:false for ever and the arrows never came.
    const page = fakePage();
    page.makeNav({ tag: "a", text: "← Geri", top: 900 });
    page.makeNav({ tag: "input", type: "image", name: "btnNext", top: 900 });
    runOverlay(page, overlayPayload({ mode: "walkin" }, { ready: false }));
    eq(
      page.document.getElementById("nav").style.display,
      "none",
      "hidden while the page is still building"
    );
    runOverlay(page, overlayPayload({ mode: "walkin" }, { ready: true }));
    eq(
      page.document.getElementById("nav").style.display,
      "inline-flex",
      "shown on the finished page"
    );
    eq(
      page.document.getElementById("prevPage").style.display,
      "inline-flex",
      "previous is shown"
    );
    eq(
      page.document.getElementById("nextPage").style.display,
      "inline-flex",
      "next is shown"
    );
  });

  await check("the portal's date fields keep the portal's own calendar", async () => {
    // The employee form uses the portal's own date picker: the overlay draws no
    // calendar button beside the fields, shows no popup of its own and never
    // marks or rewrites the inputs.
    const page = fakePage();
    const start = page.makeInput("Начална дата", {
      name: "contract.ContractBegin",
      value: "19.11.2026",
    });
    const registered = page.makeInput("Дата на първоначална регистрация", {
      name: "vehicle.FirstRegistration",
    });
    const plate = page.makeInput("Регистрационен номер (ДКН)", {
      name: "vehicle.dkn",
    });
    start.__rect = { left: 100, top: 100, width: 160, height: 24 };
    registered.__rect = { left: 100, top: 140, width: 160, height: 24 };
    plate.__rect = { left: 100, top: 180, width: 160, height: 24 };
    runOverlay(page, overlayPayload({ mode: "walkin" }, { ready: true }));
    ok(!page.document.getElementById("datePickerBtn1"), "no calendar button is drawn");
    ok(!page.document.getElementById("datePickerPopup"), "no calendar popup is drawn");
    eq(
      start.getAttribute("data-insurance-datepicker"),
      null,
      "the date field is not marked as ours"
    );
    eq(start.value, "19.11.2026", "the portal's own value is left alone");
    eq(registered.value, "", "an empty date field stays empty");
  });

  await check("the declaration is ticked by default, and only that one", async () => {
    const page = fakePage();
    const declaration = page.makeInput(
      "Декларирам, че нося отговорност за верността на събраните и предоставени данни за субекта и обекта по застрахователния договор.",
      { type: "checkbox" }
    );
    const other = page.makeInput("Не-турчин (+5 €)", { type: "checkbox" });
    runOverlay(page, overlayPayload({ mode: "walkin" }, { fill: false }));
    eq(declaration.checked, true, "the declaration is ticked");
    eq(other.checked, false, "an unrelated checkbox is left alone");

    // The worker unticks it themselves: a later injection must not undo that.
    declaration.checked = false;
    runOverlay(page, overlayPayload({ mode: "walkin" }, { fill: true }));
    eq(declaration.checked, false, "the worker's own choice is respected");
  });

  await check("the country defaults to Турция only while empty", async () => {
    const options = [
      { value: "", text: "" },
      { value: "TR", text: "Türkiye" },
      { value: "BG", text: "Bulgaristan" },
    ];

    const page = fakePage();
    const country = page.makeInput("ÜLKE", { tag: "select", options });
    runOverlay(page, overlayPayload({ mode: "walkin" }, { fill: false }));
    eq(country.value, "TR", "Turkey is picked while the field is empty");

    const provided = fakePage();
    const chosen = provided.makeInput("ÜLKE", { tag: "select", options });
    runOverlay(
      provided,
      overlayPayload(
        { mode: "walkin", fields: { Country: "Bulgaristan" } },
        { fill: true }
      )
    );
    eq(chosen.value, "BG", "a provided value wins over the default");

    const text = fakePage();
    const textCountry = text.makeInput("ДЪРЖАВА");
    runOverlay(text, overlayPayload({ mode: "email" }, { fill: false }));
    eq(textCountry.value, "Турция", "an empty text field takes the country name");

    const preset = fakePage();
    const kept = preset.makeInput("ÜLKE", { value: "Bulgaristan" });
    runOverlay(preset, overlayPayload({ mode: "walkin" }, { fill: false }));
    eq(kept.value, "Bulgaristan", "a value already there is never overwritten");
  });

  await check("the portal's '--- изберете ---' choice counts as empty", async () => {
    // The first Bulins page as it really is (BorderClientStep.isc): the country
    // select opens on value "0" with the text "--- изберете ---". A plain
    // "is the value non-empty" test therefore never touched it - the country
    // stayed on the placeholder and the default was never applied.
    const options = [
      { value: "0", text: "--- изберете ---" },
      { value: "59", text: "Турция" },
      { value: "8", text: "България" },
    ];

    const page = fakePage();
    const country = page.makeInput("ДЪРЖАВА:", {
      tag: "select",
      value: "0",
      options,
    });
    runOverlay(page, overlayPayload({ mode: "request" }, { fill: false }));
    eq(country.value, "59", "the default country replaces '--- изберете ---'");

    // A country the request carries is typed into the very same select.
    const requested = fakePage();
    const requestedCountry = requested.makeInput("ДЪРЖАВА:", {
      tag: "select",
      value: "0",
      options,
    });
    runOverlay(
      requested,
      overlayPayload(
        { mode: "request", fields: { Country: "България" } },
        { fill: true }
      )
    );
    eq(requestedCountry.value, "8", "the broker's country is typed in");

    // "Clear filled" puts the typed select back on the option it opened with
    // (the portal's "--- изберете ---"), not on a blank selection. The panel
    // draws it for a walk-in; an email/request runs the same helper from the
    // flow-info window (exposed on the shadow root).
    requested.registry
      .get("__insurance_overlay__")
      .shadowRoot.__insuranceClearFilled();
    eq(
      requestedCountry.selectedIndex,
      0,
      "the country select is back on its placeholder"
    );
    eq(
      requestedCountry.getAttribute("data-insurance-filled"),
      null,
      "and is no longer marked as ours"
    );

    // A country already chosen (the worker's or the portal's) is never
    // overwritten.
    const chosen = fakePage();
    const chosenCountry = chosen.makeInput("ДЪРЖАВА:", {
      tag: "select",
      value: "8",
      options,
    });
    runOverlay(
      chosen,
      overlayPayload(
        { mode: "request", fields: { Country: "Турция" } },
        { fill: true }
      )
    );
    eq(chosenCountry.value, "8", "a chosen country is left alone");

    // The vehicle form's selects use the same placeholder with value "-".
    const vehicle = fakePage();
    const colour = vehicle.makeInput("ЦВЯТ:", {
      tag: "select",
      value: "-",
      options: [
        { value: "-", text: "--- изберете ---" },
        { value: "3", text: "ЧЕРЕН" },
      ],
    });
    runOverlay(
      vehicle,
      overlayPayload(
        { mode: "request", fields: { Colour: "Черен" } },
        { fill: true }
      )
    );
    eq(colour.value, "3", "another portal select is filled through its placeholder");

    // "- няма -" is a real choice of "none", not a placeholder: a value we
    // hold must never replace it.
    const none = fakePage();
    const noneColour = none.makeInput("ЦВЯТ:", {
      tag: "select",
      value: "0",
      options: [
        { value: "0", text: "- няма -" },
        { value: "3", text: "ЧЕРЕН" },
      ],
    });
    runOverlay(
      none,
      overlayPayload(
        { mode: "request", fields: { Colour: "Черен" } },
        { fill: true }
      )
    );
    eq(noneColour.value, "0", "a real 'none' choice is never overwritten");
  });

  await check("the defaults wait for the finished document", async () => {
    const page = fakePage();
    const declaration = page.makeInput(
      "Декларирам, че нося отговорност за верността на данните.",
      { type: "checkbox" }
    );
    const country = page.makeInput("ÜLKE", {
      tag: "select",
      options: [
        { value: "", text: "" },
        { value: "TR", text: "Türkiye" },
      ],
    });

    runOverlay(page, overlayPayload({ mode: "walkin" }, { fill: false, ready: false }));
    eq(declaration.checked, false, "nothing is ticked before the page is ready");
    eq(country.value, "", "no country before the page is ready");

    runOverlay(page, overlayPayload({ mode: "walkin" }, { fill: false, ready: true }));
    eq(declaration.checked, true, "the declaration is ticked once ready");
    eq(country.value, "TR", "the country is set once ready");
  });

  await check("the VIN is typed into the portal's Рама field", async () => {
    const page = fakePage();
    const rama = page.makeInput("РАМА:");
    runOverlay(
      page,
      overlayPayload({ fields: { Vin: "WVWZZZ1JZ3W386752" } }, { fill: true })
    );
    eq(rama.value, "WVWZZZ1JZ3W386752", "the VIN found the label it never matched before");
  });

  await check("the VIN box never copies the registration certificate no.", async () => {
    // The portal's printed cell can hold both labels (a shared cell/row) and
    // the VIN box can come first in the page: the certificate number's longer
    // keyword ("номер на свидетелство …") used to claim the VIN box, so the VIN
    // showed the registration certificate no. Each control is pinned by its
    // own name now, and a shared cell gives no control its neighbour's label.
    const page = fakePage();
    const sharedCell = {
      innerText: "НОМЕР НА СВИДЕТЕЛСТВО ЗА РЕГИСТРАЦИЯ НА МПС: РАМА:",
      textContent: "НОМЕР НА СВИДЕТЕЛСТВО ЗА РЕГИСТРАЦИЯ НА МПС: РАМА:",
    };
    const rama = page.makeInput("", { name: "vehicle.rama" });
    rama.__cell = sharedCell;
    const serial = page.makeInput("", { name: "vehicle.RegistrationNumber" });
    serial.__cell = sharedCell;
    sharedCell.querySelectorAll = () => [rama, serial];
    runOverlay(
      page,
      overlayPayload(
        {
          fields: {
            Vin: "VF1KW98C5S4872176",
            RegistrationNumber: "201006071536465691",
          },
        },
        { fill: true, ready: true }
      )
    );
    eq(rama.value, "VF1KW98C5S4872176", "the VIN box holds the VIN");
    eq(serial.value, "201006071536465691", "the certificate number goes to its own box");
  });

  await check("a certificate number never lands in a VIN box in a shared cell", async () => {
    // A control without a name inside a shared cell: the cell names both
    // fields, so it cannot say which one this is - it is left empty instead of
    // being guessed as the VIN.
    const page = fakePage();
    const sharedCell = {
      innerText: "НОМЕР НА СВИДЕТЕЛСТВО ЗА РЕГИСТРАЦИЯ НА МПС: РАМА:",
      textContent: "НОМЕР НА СВИДЕТЕЛСТВО ЗА РЕГИСТРАЦИЯ НА МПС: РАМА:",
    };
    const nameless = page.makeInput("");
    nameless.__cell = sharedCell;
    const serial = page.makeInput("НОМЕР НА СВИДЕТЕЛСТВО ЗА РЕГИСТРАЦИЯ НА МПС:");
    sharedCell.querySelectorAll = () => [nameless, serial];
    runOverlay(
      page,
      overlayPayload(
        { fields: { RegistrationNumber: "201006071536465691" } },
        { fill: true, ready: true }
      )
    );
    eq(nameless.value, "", "the shared cell does not copy the certificate number into it");
    eq(serial.value, "201006071536465691", "the printed certificate number field still gets it");
  });

  await check("the new vehicle fields have their own targets", async () => {
    for (const key of [
      "OtherMark",
      "OtherModel",
      "VehicleTypeVolume",
      "Coupe",
      "VehicleKind",
      "Seats",
      "Doors",
      "Alarm",
    ]) {
      ok(
        FILL_TARGETS.some(([name]) => name === key),
        `${key} has no target`
      );
    }
    const page = fakePage();
    const engine = page.makeInput("НОМЕР НА ДВИГАТЕЛ:");
    const capacity = page.makeInput("ОБЕМ НА ДВИГАТЕЛЯ:");
    const volume = page.makeInput("ВИД МПС ПО ОБЕМ/ТОНАЖ/МЕСТА:", {
      tag: "select",
      options: [
        { value: "0", text: "--- изберете ---" },
        { value: "31", text: "Леки автомобили до 1200 см3" },
      ],
    });
    const kind = page.makeInput("ВИД МПС:", {
      tag: "select",
      options: [
        { value: "0", text: "--- изберете ---" },
        { value: "1", text: "Лек автомобил до 120 Kw" },
      ],
    });
    runOverlay(
      page,
      overlayPayload(
        {
          fields: {
            EngineNumber: "ABC123",
            EngineCapacity: "1598",
            VehicleTypeVolume: "Леки автомобили до 1200 см3",
            VehicleKind: "Лек автомобил до 120 Kw",
          },
        },
        { fill: true }
      )
    );
    eq(engine.value, "ABC123", "the engine number");
    eq(capacity.value, "1598", "the engine capacity, not stolen by 'двигател'");
    eq(volume.value, "31", "the vehicle type by volume");
    eq(kind.value, "1", "the vehicle kind");
  });

  await check("an exact colour wins over a longer partial match", async () => {
    const page = fakePage();
    const colour = page.makeInput("ЦВЯТ:", {
      tag: "select",
      value: "-",
      options: [
        { value: "-", text: "--- изберете ---" },
        { value: "115", text: "ЧЕРЕН - ПЕРЛА" },
        { value: "3", text: "ЧЕРЕН" },
      ],
    });
    runOverlay(
      page,
      overlayPayload({ fields: { Colour: "ЧЕРЕН" } }, { fill: true })
    );
    eq(colour.value, "3", "the exact option, not the first substring");
  });

  await check("the alarm's portal default can be overridden", async () => {
    const page = fakePage();
    const alarm = page.makeInput("АЛАРМА:", {
      tag: "select",
      value: "1",
      options: [
        { value: "0", text: "--- изберете ---" },
        { value: "1", text: "Да" },
        { value: "2", text: "Не" },
      ],
    });
    runOverlay(
      page,
      overlayPayload({ fields: { Alarm: "Не" } }, { fill: true })
    );
    eq(alarm.value, "2", "the request's Не replaces the portal's default Да");
  });

  await check("a model list the portal loads late is filled on a retry", async () => {
    const page = fakePage();
    runOverlay(
      page,
      overlayPayload({ fields: { Model: "X1" } }, { fill: true })
    );
    // The portal replaces the model select after the make is chosen; only now
    // does it offer the model.
    const model = page.makeInput("МОДЕЛ:", {
      tag: "select",
      options: [
        { value: "-", text: "--- изберете ---" },
        { value: "2624", text: "X1" },
      ],
    });
    await new Promise((resolve) => setTimeout(resolve, 900));
    eq(model.value, "2624", "the retry filled the model as soon as it appeared");
  });

  await check("the payload carries what the worker typed into the portal", async () => {
    const payload = overlayPayload(
      {},
      {
        remembered: [
          { key: "n:border.ClientAddress", value: "SOFIA 1" },
        ],
      }
    );
    eq(payload.remembered.length, 1, "the remembered values travel along");
    eq(payload.remembered[0].value, "SOFIA 1", "with their values");
    eq(overlayPayload({}).remembered, [], "and an empty list by default");
  });

  await check("a remembered value is typed back into an empty field only", async () => {
    const page = fakePage();
    const address = page.makeInput("ADRES", { name: "border.ClientAddress" });
    const existing = page.makeInput("İSİM", { name: "border.ClientFullName", value: "KEEP ME" });
    runOverlay(
      page,
      overlayPayload(
        {},
        {
          fill: false,
          ready: true,
          remembered: [
            {
              key: "n:border.ClientAddress",
              name: "border.ClientAddress",
              type: "text",
              value: "SOFIA 1",
            },
            {
              key: "n:border.ClientFullName",
              name: "border.ClientFullName",
              type: "text",
              value: "AHMET",
            },
          ],
        }
      )
    );
    eq(address.value, "SOFIA 1", "the empty field got the remembered value");
    eq(existing.value, "KEEP ME", "a value the page already shows is never overwritten");
  });

  await check("a field the worker cleared stays empty, even with a form value", async () => {
    const page = fakePage();
    const plate = page.makeInput("PLAKA", { name: "vehicle.dkn" });
    runOverlay(
      page,
      overlayPayload(
        { fields: { CarNumber: "34TEST123" } },
        {
          fill: true,
          ready: true,
          remembered: [
            {
              key: "n:vehicle.dkn",
              name: "vehicle.dkn",
              type: "text",
              value: "",
              cleared: true,
              target: "CarNumber",
            },
          ],
        }
      )
    );
    eq(plate.value, "", "the form's older value did not come back");
  });

  await check("the portal's report/list page is neither filled nor remembered", async () => {
    // "Регистър на полиците" is a search form: its "Номер на полица:" box holds
    // the portal's next 26-series number (not this policy's), so the app must
    // not type into it and must not take what the worker searched for as an
    // answer about the policy.
    const page = fakePage();
    page.location.pathname = "/ims/Reports/Insurances/index.isc";
    page.sandbox.window.bulinsBridge = {
      remember: (list) => page.remembered.push(...list),
    };
    const search = page.makeInput("Номер на полица:", { name: "policyNumber" });
    search.value = "26205614";
    runOverlay(
      page,
      overlayPayload(
        { fields: { PolicyNumber: "27000435", CarNumber: "34NYD925" } },
        { fill: true, ready: true }
      )
    );
    eq(search.value, "26205614", "the search box keeps what it had");

    const plateFilter = page.makeInput("Номер на автомобил:", { name: "vehicleDKN" });
    plateFilter.value = "34NYD925";
    page.document.dispatch("input", plateFilter, true); // the worker types in it
    await new Promise((resolve) => setTimeout(resolve, 220));
    eq(page.remembered.length, 0, "nothing from the report page is remembered");
  });

  await check("a search box on the report page is not filled from the form", async () => {
    const page = fakePage();
    page.location.pathname = "/ims/Reports/Insurances/index.isc";
    const empty = page.makeInput("Номер на полица:", { name: "policyNumber" });
    runOverlay(
      page,
      overlayPayload({ fields: { PolicyNumber: "27000435" } }, { fill: true, ready: true })
    );
    eq(empty.value, "", "the box stays empty");
  });

  await check("only the worker's own edits are reported, never our fill", async () => {
    const page = fakePage();
    page.sandbox.window.bulinsBridge = {
      remember: (list) => page.remembered.push(...list),
    };
    const plate = page.makeInput("PLAKA", { name: "vehicle.dkn" });
    const other = page.makeInput("AD SOYAD", { name: "border.ClientFullName" });
    runOverlay(page, overlayPayload({ fields: { CarNumber: "34FORM" } }, { fill: true, ready: true }));

    plate.value = "34WORKER";
    page.document.dispatch("input", plate, true);
    other.value = "SOMEONE";
    page.document.dispatch("input", other, false); // not the worker

    await new Promise((resolve) => setTimeout(resolve, 220));
    eq(page.remembered.length, 1, "only the trusted edit was reported");
    eq(page.remembered[0].key, "n:vehicle.dkn", "by the portal's own control name");
    eq(page.remembered[0].value, "34WORKER", "with what the worker typed");
    eq(page.remembered[0].target, "CarNumber", "and the form field it belongs to");
  });

  await check("a remembered checkbox state is restored", async () => {
    const page = fakePage();
    const alarm = page.makeInput("АЛАРМА", {
      type: "checkbox",
      name: "vehicle.alarm",
      value: "1",
      checked: false,
    });
    runOverlay(
      page,
      overlayPayload(
        {},
        {
          fill: false,
          ready: true,
          remembered: [
            {
              key: "n:vehicle.alarm=v:1",
              name: "vehicle.alarm",
              type: "checkbox",
              value: "1",
              checked: true,
            },
          ],
        }
      )
    );
    eq(alarm.checked, true, "the tick the worker made on the earlier page is back");
  });

  await check("Купе defaults to Седан, but a request/worker value wins", async () => {
    const page = fakePage();
    const coupe = page.makeInput("КУПЕ:", {
      tag: "select",
      name: "vehicle.coupe.id",
      value: "0",
      options: [
        { value: "0", text: "- няма -" },
        { value: "1", text: "Седан" },
        { value: "2", text: "Хечбек" },
      ],
    });
    runOverlay(page, overlayPayload({ mode: "walkin" }, { fill: false, ready: true }));
    eq(coupe.value, "1", "the neutral Купе select becomes Седан");

    const request = fakePage();
    const requestedCoupe = request.makeInput("КУПЕ:", {
      tag: "select",
      name: "vehicle.coupe.id",
      value: "0",
      options: [
        { value: "0", text: "- няма -" },
        { value: "1", text: "Седан" },
        { value: "2", text: "Хечбек" },
      ],
    });
    runOverlay(
      request,
      overlayPayload({ fields: { Coupe: "Хечбек" } }, { fill: true, ready: true })
    );
    eq(requestedCoupe.value, "2", "the request's Хечбек replaces the default");

    const remembered = fakePage();
    const rememberedCoupe = remembered.makeInput("КУПЕ:", {
      tag: "select",
      name: "vehicle.coupe.id",
      value: "0",
      options: [
        { value: "0", text: "- няма -" },
        { value: "1", text: "Седан" },
        { value: "2", text: "Хечбек" },
      ],
    });
    runOverlay(
      remembered,
      overlayPayload(
        {},
        {
          fill: false,
          ready: true,
          remembered: [
            {
              name: "vehicle.coupe.id",
              tag: "select",
              type: "select-one",
              value: "2",
              selectedText: "Хечбек",
              target: "Coupe",
            },
          ],
        }
      )
    );
    eq(rememberedCoupe.value, "2", "the worker's earlier choice is put back");
  });

  await check("seats default to 5 and the 4-10 dropdown is one click away", async () => {
    const page = fakePage();
    const seats = page.makeInput("БРОЙ МЕСТА:", {
      name: "vehicle.seats",
      maxLength: 1,
    });
    runOverlay(page, overlayPayload({ mode: "walkin" }, { fill: false, ready: true }));
    eq(seats.value, "5", "the default number of seats");
    eq(seats.maxLength, 2, "two digits are allowed so 10 can be typed");

    // A background sync re-attaches the picker; it must leave the list closed.
    const menu = page.document.getElementById("__insurance_picker_1__");
    ok(menu, "the seat dropdown exists");
    ok(!menu.__insuranceOpen, "the list stays closed until the worker clicks it");

    seats.click();
    eq(
      menu.children.map((child) => child.textContent),
      ["4", "5", "6", "7", "8", "9", "10"],
      "the choices are 4 to 10"
    );
    eq(menu.style.display, "block", "clicking the field opens it");

    const seven = menu.children.find((child) => child.textContent === "7");
    ok(seven, "the 7 option");
    seven.dispatchEvent({ type: "mousedown", target: seven });
    eq(seats.value, "7", "clicking 7 chooses it");

    // The input stays free: a number that is not in the list is kept.
    seats.value = "12";
    seats.dispatchEvent({ type: "input", target: seats, isTrusted: true });
    eq(seats.value, "12", "a typed number is never rewritten");
  });

  await check("a worker-cleared seats field stays empty", async () => {
    const page = fakePage();
    const seats = page.makeInput("БРОЙ МЕСТА:", { name: "vehicle.seats" });
    runOverlay(
      page,
      overlayPayload(
        {},
        {
          fill: false,
          ready: true,
          remembered: [
            {
              name: "vehicle.seats",
              tag: "input",
              type: "text",
              value: "",
              cleared: true,
              target: "Seats",
            },
          ],
        }
      )
    );
    eq(seats.value, "", "the 5 default does not come back");
  });

  await check("the office's usual vehicle answers fill an untouched form", async () => {
    const page = fakePage();
    const colour = page.makeInput("ЦВЯТ:", {
      tag: "select",
      value: "",
      options: [
        { value: "", text: "--- изберете ---" },
        { value: "3", text: "БЯЛ" },
        { value: "115", text: "ЧЕРЕН - ПЕРЛА" },
      ],
    });
    const purpose = page.makeInput("ПРЕДНАЗНАЧЕНИЕ:", {
      tag: "select",
      value: "0",
      options: [
        { value: "0", text: "--- изберете ---" },
        { value: "1", text: "Лични нужди" },
        { value: "2", text: "Търговски" },
      ],
    });
    const registration = page.makeInput(
      "НОМЕР НА СВИДЕТЕЛСТВО ЗА РЕГИСТРАЦИЯ НА МПС:",
      { name: "vehicle.RegistrationNumber" }
    );
    const kind = page.makeInput("ВИД МПС:", {
      tag: "select",
      name: "vehicle.vehiclehp.id",
      value: "0",
      options: [
        { value: "0", text: "--- изберете ---" },
        { value: "1", text: "Лек автомобил до 120 Kw" },
        { value: "2", text: "Лек автомобил над 120 Kw" },
      ],
    });
    const doors = page.makeInput("БРОЙ ВРАТИ:");
    const alarm = page.makeInput("АЛАРМА:", {
      tag: "select",
      value: "1",
      options: [
        { value: "0", text: "--- изберете ---" },
        { value: "1", text: "Да" },
        { value: "2", text: "Не" },
      ],
    });
    const immobilizer = page.makeInput("ИМОБИЛАЙЗЕР:", {
      tag: "select",
      value: "0",
      options: [
        { value: "0", text: "--- изберете ---" },
        { value: "1", text: "Да" },
        { value: "2", text: "Не" },
      ],
    });
    const ggo = page.makeInput("ГГО Бонус", { type: "checkbox" });

    runOverlay(page, overlayPayload({ mode: "walkin" }, { fill: false, ready: true }));

    eq(colour.value, "3", "the colour defaults to Бял");
    eq(purpose.value, "1", "the purpose defaults to Лични нужди");
    eq(registration.value, "0000000", "the certificate number gets its placeholder");
    eq(kind.value, "1", "the vehicle kind defaults to the 120 Kw car");
    eq(doors.value, "5", "the doors default to 5");
    eq(alarm.value, "1", "the portal's Да alarm is left as it is");
    eq(immobilizer.value, "1", "the immobilizer defaults to Да");
    eq(ggo.checked, true, "the ГГО Бонус box is ticked");
  });

  await check("a request's answers win over the office defaults", async () => {
    const page = fakePage();
    const colour = page.makeInput("ЦВЯТ:", {
      tag: "select",
      value: "",
      options: [
        { value: "", text: "--- изберете ---" },
        { value: "3", text: "БЯЛ" },
        { value: "115", text: "ЧЕРЕН" },
      ],
    });
    const kind = page.makeInput("ВИД МПС:", {
      tag: "select",
      name: "vehicle.vehiclehp.id",
      value: "0",
      options: [
        { value: "0", text: "--- изберете ---" },
        { value: "1", text: "Лек автомобил до 120 Kw" },
        { value: "2", text: "Лек автомобил над 120 Kw" },
      ],
    });
    const doors = page.makeInput("БРОЙ ВРАТИ:");
    const alarm = page.makeInput("АЛАРМА:", {
      tag: "select",
      value: "1",
      options: [
        { value: "0", text: "--- изберете ---" },
        { value: "1", text: "Да" },
        { value: "2", text: "Не" },
      ],
    });

    runOverlay(
      page,
      overlayPayload(
        {
          fields: {
            Colour: "ЧЕРЕН",
            VehicleKind: "Лек автомобил над 120 Kw",
            Doors: "2",
            Alarm: "Не",
          },
        },
        { fill: true, ready: true }
      )
    );

    eq(colour.value, "115", "the request's colour");
    eq(kind.value, "2", "the request's vehicle kind");
    eq(doors.value, "2", "the request's doors");
    eq(alarm.value, "2", "the request's Не replaces the default Да");
  });

  await check("a value already on the page is never defaulted over", async () => {
    const page = fakePage();
    const colour = page.makeInput("ЦВЯТ:", {
      tag: "select",
      value: "115",
      options: [
        { value: "", text: "--- изберете ---" },
        { value: "3", text: "БЯЛ" },
        { value: "115", text: "ЧЕРЕН" },
      ],
    });
    const doors = page.makeInput("БРОЙ ВРАТИ:", { value: "2" });
    const registration = page.makeInput(
      "НОМЕР НА СВИДЕТЕЛСТВО ЗА РЕГИСТРАЦИЯ НА МПС:",
      { name: "vehicle.RegistrationNumber", value: "SF123456" }
    );

    runOverlay(page, overlayPayload({}, { fill: false, ready: true }));

    eq(colour.value, "115", "the worker's colour");
    eq(doors.value, "2", "the worker's doors");
    eq(registration.value, "SF123456", "the worker's certificate number");
  });

  await check("a worker-cleared field does not get its default back", async () => {
    const page = fakePage();
    const kind = page.makeInput("ВИД МПС:", {
      tag: "select",
      name: "vehicle.vehiclehp.id",
      value: "0",
      options: [
        { value: "0", text: "--- изберете ---" },
        { value: "1", text: "Лек автомобил до 120 Kw" },
      ],
    });
    kind.setAttribute("data-insurance-worker-cleared", "1");

    runOverlay(page, overlayPayload({}, { fill: false, ready: true }));

    eq(kind.value, "0", "the worker cleared it deliberately");
  });

  await check("the ГГО Бонус tick is not forced back after a worker unticks it", async () => {
    const page = fakePage();
    const ggo = page.makeInput("ГГО Бонус", { type: "checkbox" });

    runOverlay(page, overlayPayload({}, { fill: false, ready: true }));
    eq(ggo.checked, true, "ticked on the first pass");

    ggo.checked = false;
    // The 500 ms pass must leave the worker's untick alone.
    await new Promise((resolve) => setTimeout(resolve, 700));
    eq(ggo.checked, false, "the worker's untick is kept");
  });

  await check("our fill never fakes a blur", async () => {
    const page = fakePage();
    const plate = page.makeInput("PLAKA", { name: "vehicle.dkn" });
    let blurs = 0;
    plate.addEventListener("blur", () => {
      blurs += 1;
    });
    runOverlay(
      page,
      overlayPayload({ fields: { CarNumber: "34TEST123" } }, { fill: true, ready: true })
    );
    eq(plate.value, "34TEST123", "the value is typed");
    eq(blurs, 0, "no synthetic blur is sent to the portal");
  });

  await check("the portal's .NET error is reported and leaves the page alone", async () => {
    const page = fakePage();
    const errors = [];
    page.sandbox.window.bulinsBridge = {
      pageError: (payload) => errors.push(payload),
    };
    page.document.body.textContent =
      "Server Error: Object reference not set to an instance of an object.";
    const plate = page.makeInput("PLAKA", { name: "vehicle.dkn" });
    runOverlay(
      page,
      overlayPayload({ fields: { CarNumber: "34TEST123" } }, { fill: true, ready: true })
    );
    eq(errors.length, 1, "the error is reported once");
    ok(String(errors[0].text).includes("Object reference"), "with its text");
    eq(plate.value, "", "a broken page is not filled");
  });

  await check("saved names and addresses appear only once the worker types", async () => {
    const page = fakePage();
    const name = page.makeInput("İSİM", { name: "border.ClientFullName" });
    const address = page.makeInput("ADRES", { name: "border.ClientAddress" });
    runOverlay(
      page,
      overlayPayload(
        {},
        {
          fill: false,
          ready: true,
          suggestions: {
            names: ["AHMET YILMAZ", "MEHMET"],
            addresses: ["İZMİT", "SOFIA 1"],
          },
        }
      )
    );

    // Focusing or clicking the field alone shows nothing.
    name.click();
    const nameMenu = page.document.getElementById("__insurance_picker_1__");
    ok(nameMenu, "the name dropdown exists");
    ok(!nameMenu.__insuranceOpen, "a click does not open the names");

    name.value = "M";
    name.dispatchEvent({ type: "input", target: name, isTrusted: true });
    ok(nameMenu.__insuranceOpen, "typing opens the names");
    eq(
      nameMenu.children.map((child) => child.textContent),
      ["AHMET YILMAZ", "MEHMET"],
      "the saved names"
    );
    name.value = "MEH";
    name.dispatchEvent({ type: "input", target: name, isTrusted: true });
    eq(
      nameMenu.children.map((child) => child.textContent),
      ["MEHMET"],
      "typing filters the names"
    );
    nameMenu.children[0].dispatchEvent({ type: "mousedown", target: nameMenu.children[0] });
    eq(name.value, "MEHMET", "clicking a suggestion fills the field");
    ok(!nameMenu.__insuranceOpen, "picking closes the list");

    // Clearing the field takes the history away again.
    name.value = "";
    name.dispatchEvent({ type: "input", target: name, isTrusted: true });
    ok(!nameMenu.__insuranceOpen, "an emptied field shows nothing");

    // The address works the same way: a click alone shows nothing.
    address.click();
    const addressMenu = page.document.getElementById("__insurance_picker_2__");
    ok(addressMenu, "the address dropdown exists");
    ok(!addressMenu.__insuranceOpen, "a click does not open the addresses");
    address.value = "SO";
    address.dispatchEvent({ type: "input", target: address, isTrusted: true });
    eq(
      addressMenu.children.map((child) => child.textContent),
      ["SOFIA 1"],
      "typing offers the matching saved addresses"
    );
  });

  await check("a background sync never opens a closed dropdown", async () => {
    const page = fakePage();
    page.makeInput("İSİM", { name: "border.ClientFullName" });
    page.makeInput("ADRES", { name: "border.ClientAddress" });
    page.makeInput("БРОЙ МЕСТА:", { name: "vehicle.seats" });
    runOverlay(
      page,
      overlayPayload(
        {},
        {
          fill: false,
          ready: true,
          suggestions: { names: ["AHMET YILMAZ"], addresses: ["İZMİT"] },
        }
      )
    );
    const host = page.document.getElementById("__insurance_overlay__");
    const shadow = host && host.shadowRoot;
    ok(shadow && typeof shadow.__insuranceSync === "function", "the sync pass exists");
    // The page load, the delayed passes and every portal repaint run this.
    shadow.__insuranceSync();
    shadow.__insuranceSync();
    // Seats is attached first, then the name and the address.
    for (const id of [
      "__insurance_picker_1__",
      "__insurance_picker_2__",
      "__insurance_picker_3__",
    ]) {
      const menu = page.document.getElementById(id);
      ok(menu, "the dropdown exists: " + id);
      ok(!menu.__insuranceOpen, "a sync leaves it closed: " + id);
    }
  });

  await check("the login page ticks Запомни ме", async () => {
    const page = fakePage();
    const remember = page.makeInput("Запомни ме", {
      type: "checkbox",
      name: "rememberMe",
      value: "true",
    });
    runOverlay(page, overlayPayload({ mode: "email" }, { fill: false, ready: true }));
    eq(remember.checked, true, "the portal's own remembered session is requested");
  });

  await check("auto-login fills the login form, submits once, and is not captured as manual", async () => {
    const page = fakePage();
    const calls = { started: 0, credentials: [] };
    page.sandbox.window.bulinsBridge = {
      credentials: (payload) => calls.credentials.push(payload),
      autoLoginStarted: () => {
        calls.started += 1;
      },
    };
    const user = page.makeInput("Потребителско име:", {
      name: "username",
      value: "",
    });
    const pass = page.makeInput("Парола:", {
      type: "password",
      name: "password",
      value: "",
    });
    const remember = page.makeInput("Запомни ме", {
      type: "checkbox",
      name: "rememberMe",
      value: "true",
    });
    const submit = page.makeInput("", {
      type: "submit",
      value: "Вход",
    });
    runOverlay(
      page,
      overlayPayload(
        {},
        { fill: false, ready: true, autoLogin: { username: "office", password: "secret" } }
      )
    );
    eq(user.value, "office", "the username is filled");
    eq(pass.value, "secret", "the password is filled");
    eq(remember.checked, true, "remember me is ticked");
    eq(calls.started, 1, "the attempt is reported to main");
    await new Promise((resolve) => setTimeout(resolve, 520));
    eq(submit.clicked, true, "the portal's own submit button is clicked");

    // The auto-filled pair is not a manual login.
    page.document.dispatch("submit", submit, true);
    eq(calls.credentials.length, 0, "auto-filled credentials are not captured again");
  });

  await check("a manual login submit is reported once", async () => {
    const page = fakePage();
    const calls = [];
    page.sandbox.window.bulinsBridge = {
      credentials: (payload) => calls.push(payload),
    };
    const user = page.makeInput("Потребителско име:", {
      name: "username",
      value: "office",
    });
    const pass = page.makeInput("Парола:", {
      type: "password",
      name: "password",
      value: "secret",
    });
    const submit = page.makeInput("", { type: "submit", value: "Вход" });
    runOverlay(page, overlayPayload({}, { fill: false, ready: true }));
    page.document.dispatch("submit", submit, true);
    page.document.dispatch("submit", submit, true);
    eq(calls.length, 1, "one pair, one report");
    eq(calls[0], { username: "office", password: "secret" });
  });

  await check("the saved walk-in page shows the charge and the payment choice", async () => {
    const page = fakePage();
    page.sandbox.setInterval = () => 1;
    page.sandbox.clearInterval = () => {};
    const payments = [];
    page.sandbox.window.bulinsBridge = {
      onDownloads: () => () => {},
      complete: () => {},
      download: () => {},
      payment: (value) => payments.push(value),
    };
    runOverlay(
      page,
      overlayPayload(
        { mode: "walkin" },
        {
          fill: false,
          ready: true,
          issued: true,
          downloads: { policy: true, invoice: true },
          charge: { known: true, amount: 45, currency: "EUR", cardFee: 2 },
          payment: "Cash",
        }
      )
    );

    const amount = page.document.getElementById("chargeAmount");
    const cash = page.document.getElementById("payCash");
    const card = page.document.getElementById("payCard");
    ok(amount && cash && card, "the charge row exists");
    eq(amount.textContent, "45.00 €", "the branch price");
    eq(cash.getAttribute("aria-checked"), "true", "cash is selected");
    eq(card.getAttribute("aria-checked"), "false", "card is not");

    card.click();
    eq(amount.textContent, "47.00 €", "the +2 is added for card");
    eq(card.getAttribute("aria-checked"), "true", "the choice moved to card");
    eq(cash.getAttribute("aria-checked"), "false", "cash is no longer selected");
    eq(payments, ["Card"], "the choice is reported to the app");
    eq(page.document.getElementById("chargeFee").textContent.includes("+2"), true, "the fee is named");
  });

  await check("an email/request saved page shows no price and no payment buttons", async () => {
    const page = fakePage();
    page.sandbox.setInterval = () => 1;
    page.sandbox.clearInterval = () => {};
    page.sandbox.window.bulinsBridge = {
      onDownloads: () => () => {},
      complete: () => {},
      download: () => {},
      payment: () => {},
    };
    runOverlay(
      page,
      overlayPayload(
        { mode: "email" },
        {
          fill: false,
          ready: true,
          issued: true,
          downloads: { policy: true, invoice: true },
          charge: { known: true, amount: 45, currency: "EUR", cardFee: 2 },
        }
      )
    );
    eq(page.document.getElementById("chargeBox"), null, "no charge row");
    eq(page.document.getElementById("payCash"), null, "no cash button");
    ok(page.document.getElementById("completeButton"), "the completion button still exists");
  });

  await check("the last blank series is typed into an empty Серия field", async () => {
    const page = fakePage();
    const series = page.makeInput("Серия:", { name: "border.Series" });
    runOverlay(page, overlayPayload({}, { fill: false, ready: true, series: "10" }));
    eq(series.value, "10", "the remembered series is typed in");

    const second = fakePage();
    const typed = second.makeInput("Серия:", { name: "border.Series", value: "7" });
    runOverlay(second, overlayPayload({}, { fill: false, ready: true, series: "10" }));
    eq(typed.value, "7", "a value the worker typed is never overwritten");
  });

  await check("the blanc number lands in the portal's 'Единен номер на полица:' box after Серия", async () => {
    // Captured Bulins form (17.11.2026): the control right after "Серия:" is
    // named border.GFNumber and printed "Единен номер на полица:". Its label
    // also contains "полица", so it used to be taken for the policy number;
    // the next blanc (fields.BlancNumber) never reached it.
    const page = fakePage();
    const series = page.makeInput("Серия:", { name: "border.Series" });
    const unified = page.makeInput("Единен номер на полица:", { name: "border.GFNumber" });
    const policy = page.makeInput("Номер на полица:", { name: "result.policy" });
    runOverlay(
      page,
      overlayPayload({ fields: { BlancNumber: "175973" } }, { fill: true, ready: true })
    );
    eq(unified.value, "175973", "the next blanc is typed into the unified policy number box");
    eq(series.value, "", "the series field is not the blanc box");
    eq(policy.value, "", "the policy number field never takes the blanc");

    // A page that drops the control's name is still identified by its label.
    const labelled = fakePage();
    const byLabel = labelled.makeInput("Единен номер на полица:");
    runOverlay(
      labelled,
      overlayPayload({ fields: { BlancNumber: "175973" } }, { fill: true, ready: true })
    );
    eq(byLabel.value, "175973", "the printed label alone is enough");

    // The value the portal already holds is never overwritten.
    const filled = fakePage();
    const existing = filled.makeInput("Единен номер на полица:", {
      name: "border.GFNumber",
      value: "171446",
    });
    runOverlay(
      filled,
      overlayPayload({ fields: { BlancNumber: "175973" } }, { fill: true, ready: true })
    );
    eq(existing.value, "171446", "an existing unified policy number always stays");

    // The kiosk marks its printer's blanc authoritative: it replaces a number
    // the portal prefilled in that box.
    const kiosk = fakePage();
    const prefilled = kiosk.makeInput("Единен номер на полица:", {
      name: "border.GFNumber",
      value: "171446",
    });
    runOverlay(
      kiosk,
      overlayPayload(
        { fields: { BlancNumber: "175973" }, overwriteFields: ["BlancNumber"] },
        { fill: true, ready: true }
      )
    );
    eq(prefilled.value, "175973", "the kiosk's next blanc replaces the portal's number");

    // An edit in that box is the blanc number, not the policy number.
    const edited = fakePage();
    edited.sandbox.window.bulinsBridge = {
      remember: (list) => edited.remembered.push(...list),
    };
    const editedGf = edited.makeInput("Единен номер на полица:", { name: "border.GFNumber" });
    runOverlay(edited, overlayPayload({}, { fill: false, ready: true }));
    editedGf.value = "175974";
    edited.document.dispatch("input", editedGf, true);
    await new Promise((resolve) => setTimeout(resolve, 220));
    eq(edited.remembered.length, 1, "the edit in the blanc box is reported");
    eq(edited.remembered[0].target, "BlancNumber", "report: the blanc, not the policy number");
  });

  await check("the visit's errors are drawn on the page and can be dismissed", async () => {
    const page = fakePage();
    const dismissed = [];
    page.sandbox.window.bulinsBridge = {
      dismissError: (id) => dismissed.push(id),
    };
    runOverlay(
      page,
      overlayPayload(
        {},
        {
          fill: false,
          ready: true,
          errors: [
            {
              id: "e1",
              at: "2026-12-15T10:00:00.000Z",
              kind: "portal-error",
              message: "The Bulins site showed an internal error.",
              detail: "Object reference not set to an instance of an object.",
            },
          ],
        }
      )
    );
    const box = page.document.getElementById("errorBox");
    ok(box, "the error box exists");
    eq(box.style.display, "block", "it is shown while an error is unresolved");
    const flatten = (node) =>
      [node.textContent || ""]
        .concat((node.children || []).map(flatten))
        .join(" ");
    const buttons = (node) => {
      const out = [];
      const walk = (item) => {
        if (item.tagName === "BUTTON") out.push(item);
        (item.children || []).forEach(walk);
      };
      walk(node);
      return out;
    };
    ok(flatten(box).includes("The Bulins site showed an internal error"), "the message is shown");
    ok(flatten(box).includes("portal-error"), "its kind is shown");
    const allButtons = buttons(box);
    const details = allButtons.find((b) => String(b.textContent).includes("Details"));
    ok(details, "there is a Details button");
    details.click();
    ok(flatten(box).includes("Object reference not set"), "Details opens the excerpt");
    const dismiss = allButtons.find((b) => String(b.textContent).includes("Dismiss"));
    ok(dismiss, "there is a Dismiss button");
    dismiss.click();
    eq(dismissed, ["e1"], "the dismissal reaches the app");
    eq(box.style.display, "none", "the box goes away");

    const resolved = fakePage();
    runOverlay(
      resolved,
      overlayPayload(
        {},
        {
          fill: false,
          ready: true,
          errors: [{ id: "e2", message: "already dismissed", resolved: true }],
        }
      )
    );
    eq(
      resolved.document.getElementById("errorBox").style.display,
      "none",
      "a dismissed error never comes back on the next page load"
    );
  });

  await check("a VIN is never typed into the policy or blank box", async () => {
    const page = fakePage();
    const reported = [];
    page.sandbox.window.bulinsBridge = {
      error: (payload) => reported.push(payload),
    };
    const shared = page.makeInput("Полица / Бланка №");
    const rama = page.makeInput("РАМА:");
    const vin = "WVWZZZ1JZ3W386752";
    runOverlay(
      page,
      overlayPayload(
        { fields: { PolicyNumber: vin, Vin: vin } },
        { fill: true, ready: true }
      )
    );
    eq(shared.value, "", "the VIN is not put into the number box");
    eq(rama.value, vin, "the VIN still goes into Рама");
    ok(
      reported.some((entry) => entry.kind === "number" && /VIN|policy number/.test(entry.message)),
      "and the worker is told"
    );
  });

  await check("a short keyword does not match inside another word", async () => {
    const page = fakePage();
    const vinc = page.makeInput("VİNÇ TİPİ");
    runOverlay(
      page,
      overlayPayload({ fields: { Vin: "WVWZZZ1JZ3W386752" } }, { fill: true, ready: true })
    );
    eq(vinc.value, "", "the VIN is not typed into a field that only contains the letters");
  });

  await check("a shared Полица / Бланка label never guesses one number for an edit", async () => {
    const page = fakePage();
    page.sandbox.window.bulinsBridge = {
      remember: (list) => page.remembered.push(...list),
    };
    const shared = page.makeInput("Полица / Бланка №");
    runOverlay(page, overlayPayload({}, { fill: false, ready: true }));
    shared.value = "26192158";
    page.document.dispatch("input", shared, true);
    await new Promise((resolve) => setTimeout(resolve, 220));
    eq(page.remembered.length, 1, "the edit was reported");
    eq(page.remembered[0].target, "", "no number is guessed from the shared label");
  });

  console.log(`\nbulinsFill: ${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);

})();
