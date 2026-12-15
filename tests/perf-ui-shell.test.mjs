import test from "node:test";
import assert from "node:assert/strict";
import { followWords, save, setHostSave } from "../src/tools/controls.js";
import { installHostDownloads } from "../src/ui/host-download.js";
import { connectHost } from "../src/ui/host-input.js";
import { watchPressure } from "../src/ui/pressure.js";
import { cue, Scrubber } from "../src/ui/feedback.js";

test("followWords caches in-view words and invalidates on scroll, hold, and resize", t => {
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const resizeCallbacks = [];
  const prevRO = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class {
    constructor(cb) { this.cb = cb; resizeCallbacks.push(cb); }
    observe() {}
    disconnect() {}
  };
  t.after(() => {
    if (prevRO === undefined) delete globalThis.ResizeObserver;
    else globalThis.ResizeObserver = prevRO;
  });

  let reads = 0, writes = 0, top = 0;
  const scroller = new EventTarget();
  scroller.nodeType = 1;
  Object.defineProperties(scroller, {
    clientHeight: { get() { reads++; return 100; } },
    scrollHeight: { get() { reads++; return 500; } },
    scrollTop: { get() { reads++; return top; }, set(v) { writes++; top = v; } },
    getBoundingClientRect: { value() { reads++; return { top: 0, bottom: 100 }; } },
  });

  const follow = followWords(scroller);
  let wordTop = 20;
  const word = { getBoundingClientRect() { reads++; return { top: wordTop, bottom: wordTop + 20 }; } };

  // First call measures layout and marks word in-view.
  follow(word);
  assert.equal(reads, 4);
  assert.equal(writes, 0);

  // Repeated calls for the same in-view word do zero layout reads.
  for (let i = 0; i < 20; i++) follow(word);
  assert.equal(reads, 4);

  // ResizeObserver invalidates the in-view cache.
  wordTop = 140;
  assert.equal(resizeCallbacks.length, 1);
  resizeCallbacks[0]();
  follow(word);
  assert.equal(writes, 1);
  assert.ok(top > 0);

  // Clamped at bottom (next === cur) does not perform redundant write or leave stale following.
  top = 400;
  scroller.dispatchEvent(new Event("scroll"));
  now += 3000;
  const writesBefore = writes;
  follow(word);
  assert.equal(writes, writesBefore);
});

test("host-download reuses one FileReader across chunks and preserves UTF-8 BOM on repeated text saves", async t => {
  const buttons = [];
  const doc = {
    body: { append() {} },
    getElementById: () => ({ textContent: "" }),
    querySelector: () => ({ dataset: { panel: "voice" } }),
    createElement(tag) {
      const node = Object.assign(new EventTarget(), {
        append() {}, insertBefore() {}, replaceChildren() {}, setAttribute() {}, remove() {}, focus() {},
        showModal() { this.open = true; },
        close(value = "") { this.open = false; this.returnValue = value; this.dispatchEvent(new Event("close")); },
      });
      if (tag === "button") buttons.push(node);
      return node;
    },
  };
  globalThis.document = doc;
  let frInstances = 0;
  const readSizes = [];
  globalThis.FileReader = class {
    constructor() { frInstances++; }
    async readAsDataURL(part) {
      readSizes.push(part.size);
      this.result = "data:;base64," + Buffer.from(await part.arrayBuffer()).toString("base64");
      this.onload();
    }
    abort() { this.onabort?.(); }
  };
  const resources = [];
  installHostDownloads({
    getHostCapabilities: () => ({ downloadFile: {} }),
    async downloadFile({ contents }) {
      resources.push(contents[0].resource);
      return { isError: false };
    },
  });
  t.after(() => {
    setHostSave(undefined);
    delete globalThis.document;
    delete globalThis.FileReader;
  });

  // 7 MiB binary -> 3 chunks, 1 FileReader instance.
  const raw = Buffer.alloc(7 * 1024 * 1024 + 5, Buffer.of(1, 2, 3, 254, 255));
  const p1 = save(new Blob([raw], { type: "application/octet-stream" }), "big.bin");
  await buttons.findLast(b => b.textContent === "Save via chat app").onclick();
  assert.equal(await p1, true);
  assert.equal(frInstances, 1, "expected single reused FileReader");
  assert.equal(readSizes.length, 3);
  assert.equal(resources[0].blob, raw.toString("base64"));

  // Repeated text saves with UTF-8 BOM preserve BOM via shared TextDecoder.
  const bomCsv = "\uFEFFName,Total\r\nCup,4.00";
  for (let i = 0; i < 2; i++) {
    const p = save(new Blob([bomCsv], { type: "text/csv;charset=utf-8" }), "a.csv");
    await buttons.findLast(b => b.textContent === "Save via chat app").onclick();
    assert.equal(await p, true);
  }
  assert.equal(resources[1].text, bomCsv);
  assert.equal(resources[2].text, bomCsv);
  assert.equal(resources[1].mimeType, "text/csv");
});

test("host-input skips redundant theme/inset writes and handles legacy DOMStringList dragover", t => {
  globalThis.window = new EventTarget();
  let themeSets = 0, propSets = 0;
  let _theme = "";
  const props = new Map();
  globalThis.document = {
    querySelector: () => null,
    documentElement: {
      dataset: {
        get theme() { return _theme; },
        set theme(v) { themeSets++; _theme = v; },
      },
    },
    body: {
      style: {
        setProperty(k, v) { propSets++; props.set(k, v); },
      },
    },
  };
  const app = Object.assign(new EventTarget(), {
    connect: () => new Promise(() => {}),
    getHostContext: () => ({}),
  });
  const state = { mountedTools: new Map(), activeTab: "voice" };
  connectHost(app, { state, setActiveTab() {}, closeDrawer() {}, stopActiveTool() {}, hostNotice() {} });
  t.after(() => {
    app.onteardown();
    delete globalThis.window;
    delete globalThis.document;
  });

  // Identical context replays write DOM once.
  const ctx = { theme: "dark", safeAreaInsets: { top: 12, right: 0, bottom: 34, left: 0 } };
  app.onhostcontextchanged(ctx);
  app.onhostcontextchanged(ctx);
  app.onhostcontextchanged(ctx);
  assert.equal(themeSets, 1);
  assert.equal(propSets, 4);

  // Changed values still apply.
  app.onhostcontextchanged({ theme: "light", safeAreaInsets: { top: 20, right: 0, bottom: 34, left: 0 } });
  assert.equal(themeSets, 2);
  assert.equal(propSets, 5);
  assert.equal(props.get("--safe-top"), "20px");

  // Legacy DOMStringList-like types (no .includes, iterable) still preventDefault on Files.
  const legacyTypes = { [Symbol.iterator]: function* () { yield "Files"; } };
  const ev = Object.assign(new Event("dragover", { cancelable: true }), { dataTransfer: { types: legacyTypes } });
  window.dispatchEvent(ev);
  assert.equal(ev.defaultPrevented, true);
});

test("feedback cue caches buffers per AudioContext and Scrubber Hann window matches sin^2", t => {
  const prevWin = globalThis.window, prevDoc = globalThis.document;
  t.after(() => {
    if (prevWin === undefined) delete globalThis.window; else globalThis.window = prevWin;
    if (prevDoc === undefined) delete globalThis.document; else globalThis.document = prevDoc;
  });

  let created = 0, lastBuf = null;
  class MockCtx {
    constructor(sr = 48000) { this.sampleRate = sr; this.state = "running"; this.destination = {}; }
    createBuffer(ch, len, sr) {
      created++;
      const data = new Float32Array(len);
      const buf = { length: len, sampleRate: sr, getChannelData: () => data };
      lastBuf = buf;
      return buf;
    }
    createBufferSource() { return { buffer: null, playbackRate: { value: 1 }, connect() {}, start() {} }; }
  }
  globalThis.document = { documentElement: { dataset: { sound: "on" } } };
  globalThis.window = { AudioContext: MockCtx };

  cue("pick");
  cue("pick");
  cue("pick");
  assert.equal(created, 1, "cue should synthesize AudioBuffer once per context+name");

  // Verify Scrubber Hann window accuracy against Math.sin(Math.PI * i / N) ** 2 at max rate (12x -> 15552 samples)
  const scrubber = new Scrubber();
  scrubber.begin(0, 0, true);
  created = 0;
  scrubber.move(1.0, 25, () => 1.0); // velocity = 40 -> clamped rate = 12 -> length = 15552
  assert.equal(created, 1);
  const actual = lastBuf.getChannelData(0);
  const n = actual.length;
  assert.equal(n, Math.ceil(0.054 * 12 * 24000));
  let maxErr = 0;
  for (let i = 0; i < n; i++) {
    const expected = (Math.sin(Math.PI * i / n) ** 2) * 0.63;
    const err = Math.abs(actual[i] - expected);
    if (err > maxErr) maxErr = err;
  }
  assert.ok(maxErr < 1e-6, `Hann recurrence max error too large: ${maxErr}`);
});

test("pressure caches supportedEntryTypes per constructor and detaches hidden visibility listener early", () => {
  let supportedReads = 0;
  const listeners = new Set();
  class Obs {
    static get supportedEntryTypes() { supportedReads++; return ["longtask"]; }
    constructor(cb) { this.cb = cb; }
    observe() {}
    disconnect() {}
  }
  const doc = {
    visibilityState: "visible",
    addEventListener: (_, fn) => listeners.add(fn),
    removeEventListener: (_, fn) => listeners.delete(fn),
  };
  const env = { PerformanceObserver: Obs, document: doc, performance: {} };
  for (let i = 0; i < 10; i++) watchPressure(env)();
  assert.equal(supportedReads, 1, "supportedEntryTypes should be read once per constructor");

  // Early detach when visibility transitions to hidden
  const stop = watchPressure(env);
  assert.equal(listeners.size, 1);
  doc.visibilityState = "hidden";
  for (const fn of [...listeners]) fn();
  assert.equal(listeners.size, 0, "listener should detach immediately upon becoming hidden");
  assert.deepEqual(stop(), { long_tasks: 0, blocked_ms: 0, hidden: true });

  // Already hidden at start -> never registers listener
  const stop2 = watchPressure(env);
  assert.equal(listeners.size, 0);
  assert.deepEqual(stop2(), { long_tasks: 0, blocked_ms: 0, hidden: true });
});

test("metrics flush serializes once per batch and still honors external localStorage opt-out", async t => {
  const makeStore = (init = []) => {
    const map = new Map(init);
    return { map, getItem: k => map.get(k) ?? null, setItem: (k, v) => map.set(k, String(v)), removeItem: k => map.delete(k) };
  };
  const ls = makeStore([["td-metrics-v1", "on"]]);
  const ss = makeStore();
  const posted = [];
  let stringifyCount = 0;
  const origStringify = JSON.stringify;
  JSON.stringify = function(...args) { stringifyCount++; return origStringify.apply(this, args); };
  const restore = [];
  for (const [k, v] of Object.entries({
    self: globalThis, window: new EventTarget(), innerWidth: 800,
    localStorage: ls, sessionStorage: ss,
    fetch: async (_, init) => { posted.push(JSON.parse(init.body)); return new Response(null, { status: 202 }); },
  })) {
    const old = Object.getOwnPropertyDescriptor(globalThis, k);
    Object.defineProperty(globalThis, k, { configurable: true, writable: true, value: v });
    restore.push(() => old ? Object.defineProperty(globalThis, k, old) : delete globalThis[k]);
  }
  t.after(() => {
    JSON.stringify = origStringify;
    for (const undo of restore) undo();
  });

  const m = await import("../src/ui/metrics.js?perfTest");
  m.startMetrics("app", false);
  window.dispatchEvent(new Event("pagehide"));
  posted.length = 0;
  stringifyCount = 0;
  for (let i = 0; i < 8; i++) m.metric("action_taken", "test", { rank: i + 1 });
  assert.equal(posted.length, 1);
  assert.equal(posted[0].length, 8);
  assert.equal(stringifyCount, 1, "flush should JSON.stringify each batch only once");

  // External localStorage mutation without storage event still blocks flush.
  ls.map.set("td-metrics-v1", "off");
  for (let i = 0; i < 8; i++) m.metric("action_taken", "blocked");
  assert.equal(posted.length, 1, "external localStorage opt-out must block flush");
});

test("library reuses row nodes, updates modelReady hints dynamically, and skips redundant remember writes", async t => {
  const prevDoc = globalThis.document, prevLS = globalThis.localStorage;
  t.after(() => {
    if (prevDoc === undefined) delete globalThis.document; else globalThis.document = prevDoc;
    if (prevLS === undefined) delete globalThis.localStorage; else globalThis.localStorage = prevLS;
  });

  const makeEl = tag => {
    const node = Object.assign(new EventTarget(), {
      tagName: tag.toUpperCase(),
      children: [],
      childNodes: [],
      dataset: {},
      attributes: new Map(),
      className: "",
      value: "",
      scrollTop: 0,
      textContent: "",
      append(...kids) {
        for (const k of kids) {
          if (k?.nodeType === 11) { this.children.push(...k.children); k.children.length = 0; }
          else if (k != null) this.children.push(k);
        }
      },
      replaceChildren(...kids) { this.children.length = 0; this.append(...kids); },
      remove() {},
      setAttribute(k, v) { this.attributes.set(k, String(v)); },
      getAttribute(k) { return this.attributes.get(k) ?? null; },
      focus() { globalThis.document.activeElement = this; },
      click() { this.onclick?.({}); },
    });
    node.childNodes = node.children;
    if (tag === "#fragment") node.nodeType = 11;
    return node;
  };

  let created = 0;
  globalThis.document = {
    activeElement: null,
    createElement(tag) { created++; return makeEl(tag); },
    createDocumentFragment() { return makeEl("#fragment"); },
  };
  let setCalls = 0;
  const store = new Map();
  globalThis.localStorage = {
    getItem: k => store.get(k) ?? null,
    setItem: (k, v) => { setCalls++; store.set(k, String(v)); },
    removeItem: k => store.delete(k),
  };

  const { library, remember } = await import("../src/ui/library.js?perfTest");
  remember("voice");
  const afterFirst = setCalls;
  remember("voice");
  remember("voice");
  assert.equal(setCalls, afterFirst, "remembering the same most-recent tool skips localStorage.setItem");
  remember("transcribe");
  assert.equal(setCalls, afterFirst + 1);
  assert.deepEqual(JSON.parse(store.get("tooldrawer:recent")), ["transcribe", "voice"]);

  const panel = makeEl("main");
  const chosen = [];
  let voiceReady = false;
  const lib = library(panel, id => chosen.push(id), async () => true, () => "diag", async () => "cleared", id => id === "voice" && voiceReady);
  lib.onActivate();
  const createdAfterInit = created;

  const search = panel.children.find(n => n.tagName === "INPUT");
  const results = panel.children.find(n => n.className === "lib-results");
  const firstRowBefore = results.children.find(n => n.className === "lib-row");
  assert.ok(firstRowBefore);

  // Searching and clearing reuses cached rows without calling createElement.
  search.value = "voice";
  search.oninput();
  assert.equal(created, createdAfterInit, "search should reuse cached row nodes");
  const voiceRow = results.children.find(n => n.className === "lib-row");
  assert.equal(voiceRow, firstRowBefore);

  // Enter opens first matching tool.
  search.onkeydown({ key: "Enter", isComposing: false });
  assert.deepEqual(chosen, ["voice"]);

  // Dynamic modelReady transition updates hint text in place.
  voiceReady = true;
  search.value = "voice";
  search.oninput();
  const labelSpan = voiceRow.children[0].children[1];
  const sizeHint = labelSpan.children.find(c => c.className === "lib-size");
  assert.equal(sizeHint.textContent, "Model ready on this device");

  // Favorite toggle updates aria-pressed and keeps focus on the star button.
  const starBtn = voiceRow.children[1];
  assert.equal(starBtn.getAttribute("aria-pressed"), "false");
  starBtn.onclick();
  assert.equal(starBtn.getAttribute("aria-pressed"), "true");
  assert.equal(globalThis.document.activeElement, starBtn);
});

test("app drawer search, keyboard selection, panel switching, and dialog checks preserve DOM invariants", async t => {
  const idMap = new Map();
  const dialogs = [];
  class CList {
    constructor(el) { this.el = el; this.s = new Set(); }
    add(...xs) { for (const x of xs) if (x) this.s.add(x); this.el._cls = [...this.s].join(" "); }
    remove(...xs) { for (const x of xs) this.s.delete(x); this.el._cls = [...this.s].join(" "); }
    toggle(x, f) { const on = f === undefined ? !this.s.has(x) : !!f; on ? this.s.add(x) : this.s.delete(x); this.el._cls = [...this.s].join(" "); return on; }
    contains(x) { return this.s.has(x); }
  }
  class Node extends EventTarget {
    constructor(tag) {
      super();
      this.tagName = tag.toUpperCase();
      this.nodeType = tag === "#fragment" ? 11 : 1;
      this.children = [];
      this.childNodes = this.children;
      this.parentNode = this.parentElement = null;
      this.attributes = new Map();
      this._cls = "";
      this.classList = new CList(this);
      this.dataset = new Proxy({}, {
        get: (_, k) => this.attributes.get("data-" + String(k).replace(/[A-Z]/g, m => "-" + m.toLowerCase())),
        set: (_, k, v) => (this.attributes.set("data-" + String(k).replace(/[A-Z]/g, m => "-" + m.toLowerCase()), String(v)), true),
      });
      this.style = { setProperty() {}, removeProperty() {} };
      this.hidden = false; this.inert = false; this.disabled = false; this.open = false; this.tabIndex = 0; this.scrollTop = 0; this.value = ""; this._txt = "";
    }
    get id() { return this.attributes.get("id") || ""; }
    set id(v) { this.attributes.set("id", String(v)); if (v) idMap.set(String(v), this); }
    get className() { return this._cls; }
    set className(v) { this._cls = String(v); this.classList.s = new Set(String(v).split(/\s+/).filter(Boolean)); }
    get textContent() { return this.children.length ? this.children.map(c => typeof c === "string" ? c : c.textContent).join("") : this._txt; }
    set textContent(v) { this.children.length = 0; this._txt = String(v); }
    get isConnected() { return true; }
    _adopt(n) {
      if (typeof n === "string") return n;
      if (n.nodeType === 11) { const a = n.children.slice(); n.children.length = 0; return a.map(x => this._adopt(x)); }
      if (n.parentNode) n.remove();
      n.parentNode = this; n.parentElement = this.nodeType === 1 ? this : null;
      return n;
    }
    append(...xs) { for (const x of xs) { if (x == null) continue; const a = this._adopt(x); if (Array.isArray(a)) this.children.push(...a); else this.children.push(a); } }
    appendChild(x) { this.append(x); return x; }
    prepend(...xs) { const f = []; for (const x of xs) { const a = this._adopt(x); if (Array.isArray(a)) f.push(...a); else f.push(a); } this.children.unshift(...f); }
    before(...xs) { const i = this.parentNode.children.indexOf(this); for (const x of xs) this.parentNode.children.splice(i, 0, this.parentNode._adopt(x)); }
    replaceChildren(...xs) { for (const c of this.children) if (typeof c === "object") c.parentNode = c.parentElement = null; this.children.length = 0; this._txt = ""; this.append(...xs); }
    remove() { if (!this.parentNode) return; const i = this.parentNode.children.indexOf(this); if (i >= 0) this.parentNode.children.splice(i, 1); this.parentNode = this.parentElement = null; }
    setAttribute(k, v) { this.attributes.set(k, String(v)); if (k === "id") idMap.set(String(v), this); }
    getAttribute(k) { return this.attributes.get(k) ?? null; }
    removeAttribute(k) { this.attributes.delete(k); }
    focus() { doc.activeElement = this; }
    click() { this.onclick?.({}); this.dispatchEvent(new Event("click")); }
    close() { this.open = false; }
    contains(o) { for (let c = o; c; c = c.parentNode) if (c === this) return true; return false; }
    getBoundingClientRect() { return { top: 0, bottom: 100 }; }
    matches(s) {
      if (s === ".hd") return this.classList.contains("hd");
      if (s === ".tool-info") return this.classList.contains("tool-info");
      if (s === "h1" || s === "p" || s === "h3") return this.tagName === s.toUpperCase();
      if (s === "button[data-tool]" || s === "button.dr-item[data-tool]") return this.tagName === "BUTTON" && this.attributes.has("data-tool");
      if (s === "button[data-cat]") return this.tagName === "BUTTON" && this.attributes.has("data-cat");
      if (s === "[data-drawer-reset]") return this.attributes.has("data-drawer-reset");
      if (s === "[data-close-drawer]") return this.attributes.has("data-close-drawer");
      return false;
    }
    closest(s) { for (let c = this; c && c.nodeType === 1; c = c.parentElement) if (c.matches(s)) return c; return null; }
    querySelector(s) {
      for (const c of this.children) {
        if (typeof c !== "object") continue;
        if (c.matches(s)) return c;
        const r = c.querySelector(s);
        if (r) return r;
      }
      return null;
    }
    querySelectorAll(s) {
      const out = [];
      const walk = n => { for (const c of n.children) { if (typeof c !== "object") continue; if (c.matches(s)) out.push(c); walk(c); } };
      walk(this);
      return out;
    }
  }

  const doc = Object.assign(new EventTarget(), {
    documentElement: new Node("html"),
    body: new Node("body"),
    activeElement: null,
    title: "",
    createElement(tag) {
      const n = new Node(tag);
      if (n.tagName === "DIALOG") dialogs.push(n);
      return n;
    },
    createDocumentFragment: () => new Node("#fragment"),
    getElementById: id => idMap.get(id) || null,
    getElementsByTagName: tag => (tag.toUpperCase() === "DIALOG" ? dialogs : []),
    querySelector: sel => doc.documentElement.querySelector(sel),
    querySelectorAll: sel => doc.documentElement.querySelectorAll(sel),
  });
  doc.documentElement.append(doc.body);
  const win = Object.assign(new EventTarget(), {
    location: { protocol: "https:", pathname: "/voice", search: "", hash: "", href: "https://tooldrawer.app/voice", origin: "https://tooldrawer.app" },
    history: { pushState() {}, replaceState() {}, state: null },
    innerWidth: 1024, innerHeight: 800,
    matchMedia: () => ({ matches: true }),
    requestAnimationFrame: cb => (cb(), 1),
    cancelAnimationFrame() {},
    getComputedStyle: () => ({ overflowY: "auto" }),
  });
  win.self = win; win.top = win;
  const store = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) }; };
  const restore = [];
  for (const [k, v] of Object.entries({
    document: doc, window: win, self: win, location: win.location, history: win.history,
    localStorage: store(), sessionStorage: store(),
    requestAnimationFrame: win.requestAnimationFrame, cancelAnimationFrame: win.cancelAnimationFrame,
    getComputedStyle: win.getComputedStyle, HTMLImageElement: class {},
  })) {
    const old = Object.getOwnPropertyDescriptor(globalThis, k);
    Object.defineProperty(globalThis, k, { configurable: true, writable: true, value: v });
    restore.push(() => (old ? Object.defineProperty(globalThis, k, old) : delete globalThis[k]));
  }

  const mk = (tag, id, cls) => { const n = doc.createElement(tag); if (id) n.id = id; if (cls) n.className = cls; return n; };
  const topbar = mk("nav", "topbar", "topbar"); topbar.hidden = true;
  const intro = mk("div", "intro", "intro"); intro.hidden = true;
  intro.append(mk("a", "allToolsLink"), mk("h1"), mk("p"));
  const appEl = mk("div", "app", "app");
  const hd = mk("header", null, "hd");
  const switchBtn = mk("button", "toolSwitch", "switcher");
  const switchIcon = mk("span", "toolSwitchIcon", "sw-ico");
  switchBtn.append(switchIcon, mk("span", "toolSwitchName", "sw-name"), mk("span", "toolSwitchKbd", "kbd sw-kbd"));
  hd.append(mk("div", null, "brand"), switchBtn);
  const voiceModes = mk("div", "voiceModes"); voiceModes.hidden = true;
  const vm1 = mk("button"); vm1.dataset.voiceMode = "voice";
  const vm2 = mk("button"); vm2.dataset.voiceMode = "audiobook";
  voiceModes.append(vm1, vm2);
  const panelsEl = mk("div", "tool-panels");
  const toolInfo = mk("div", null, "tool-info");
  toolInfo.append(mk("span", "statusText"), mk("button", "sound"));
  appEl.append(hd, mk("div", "hostStatus", "sr-only"), voiceModes, panelsEl, toolInfo);
  const standaloneBar = mk("footer", "standaloneBar", "standalone-bar"); standaloneBar.hidden = true;
  standaloneBar.append(mk("span", "cacheInfo"), mk("button", "clearCacheBtn"));
  const dropzone = mk("div", "dropzone", "dropzone"); dropzone.append(mk("h3"));
  const drawerEl = mk("div", "toolDrawer", "drawer"); drawerEl.hidden = true;
  const drawerSheet = mk("div", "drawerSheet", "dr-sheet");
  const drawerSearchBox = mk("div", "drawerSearchBox", "dr-search");
  const drawerSearch = mk("input", "drawerSearch");
  drawerSearchBox.append(drawerSearch);
  const drawerCats = mk("div", "drawerCats", "dr-cats");
  const drawerCount = mk("span", "drawerCount", "sr-only");
  const drawerList = mk("div", "drawerList", "dr-body");
  drawerSheet.append(drawerSearchBox, drawerCats, drawerCount, drawerList, mk("a", "drawerBrowse"));
  drawerEl.append(drawerSheet);
  doc.body.append(topbar, intro, appEl, standaloneBar, dropzone, drawerEl);

  const { TOOL_REGISTRY } = await import("../src/tools/registry.js");
  const origMounts = TOOL_REGISTRY.map(tool => tool.mount);
  for (const tool of TOOL_REGISTRY) tool.mount = () => ({ onActivate() {}, onDeactivate() {}, onResize() {} });
  t.after(() => {
    for (let i = 0; i < TOOL_REGISTRY.length; i++) TOOL_REGISTRY[i].mount = origMounts[i];
    for (const undo of restore) undo();
  });

  const { boot } = await import("../src/ui/app.js?perfTest");
  await boot(null, {});

  // Category chips are lazily deferred until first drawer open.
  assert.equal(drawerCats.children.length, 0);
  const initialImg = switchIcon.children[0];
  assert.ok(initialImg && initialImg.tagName === "IMG");

  // Open drawer -> builds categories + rows, maintains exactly one .kb item with tabIndex=0.
  switchBtn.click();
  assert.ok(drawerCats.children.length >= 4);
  const allBtns = drawerList.querySelectorAll("button.dr-item[data-tool]");
  assert.equal(allBtns.length, TOOL_REGISTRY.length);
  assert.equal(allBtns.filter(b => b.classList.contains("kb")).length, 1);
  assert.equal(allBtns.filter(b => b.tabIndex === 0).length, 1);

  // ArrowDown moves .kb + tabIndex in O(1) while preserving single-tab-stop invariant.
  const arrowDown = Object.assign(new Event("keydown", { cancelable: true }), { key: "ArrowDown" });
  Object.defineProperty(arrowDown, "target", { value: drawerSearch });
  doc.dispatchEvent(arrowDown);
  assert.equal(allBtns.filter(b => b.classList.contains("kb")).length, 1);
  assert.equal(allBtns[1].classList.contains("kb"), true);
  assert.equal(allBtns[1].tabIndex, 0);
  assert.equal(allBtns[0].tabIndex, -1);

  // Search filtering reuses exact row button instance.
  drawerSearch.value = "transcribe";
  drawerSearch.dispatchEvent(new Event("input"));
  const txBtns = drawerList.querySelectorAll("button.dr-item[data-tool]");
  assert.equal(txBtns.length, 1);
  assert.equal(txBtns[0].dataset.tool, "transcribe");
  assert.equal(txBtns[0], allBtns.find(b => b.dataset.tool === "transcribe"));

  // Switching tab reuses switchImg, hides previous panel, and closes any open host-save dialog.
  const saveDialog = doc.createElement("dialog");
  saveDialog.className = "host-save";
  saveDialog.open = true;
  doc.body.append(saveDialog);
  win.location.pathname = "/transcribe";
  win.dispatchEvent(new Event("popstate"));
  assert.equal(saveDialog.open, false, "switching tab closes open host-save dialog");
  assert.equal(switchIcon.children[0], initialImg, "switch icon img element is reused");
  assert.equal(panelsEl.children.filter(p => !p.hidden).length, 1);
  assert.equal(panelsEl.children.find(p => !p.hidden).dataset.panel, "transcribe");

  // Open dialog blocks Cmd+K from opening drawer.
  saveDialog.open = true;
  const cmdK = Object.assign(new Event("keydown", { cancelable: true }), { key: "k", metaKey: true });
  Object.defineProperty(cmdK, "target", { value: doc.body });
  doc.dispatchEvent(cmdK);
  assert.equal(drawerEl.hidden, true, "open dialog blocks Cmd+K drawer open");
});
