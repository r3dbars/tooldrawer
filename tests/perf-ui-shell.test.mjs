import test from "node:test";
import assert from "node:assert/strict";
import { followWords, save, setHostSave } from "../src/tools/controls.js";
import { installHostDownloads } from "../src/ui/host-download.js";
import { connectHost } from "../src/ui/host-input.js";
import { cue, Scrubber } from "../src/ui/feedback.js";

test("followWords scrolls to a word that moved out of view", t => {
  t.mock.method(performance, "now", () => 0);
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

  let writes = 0, top = 0;
  const scroller = new EventTarget();
  scroller.nodeType = 1;
  Object.defineProperties(scroller, {
    clientHeight: { get() { return 100; } },
    scrollHeight: { get() { return 500; } },
    scrollTop: { get() { return top; }, set(v) { writes++; top = v; } },
    getBoundingClientRect: { value() { return { top: 0, bottom: 100 }; } },
  });

  const follow = followWords(scroller);
  let wordTop = 20;
  const word = { getBoundingClientRect() { return { top: wordTop, bottom: wordTop + 20 }; } };

  // A word in view does not scroll.
  follow(word);
  assert.equal(writes, 0);

  // After a resize the word is below the fold and the scroller follows it.
  wordTop = 140;
  for (const cb of resizeCallbacks) cb();
  follow(word);
  assert.equal(writes, 1);
  assert.ok(top > 0);
});

test("host-download saves large binaries in chunks and preserves UTF-8 BOM on repeated text saves", async t => {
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
  const readSizes = [];
  globalThis.FileReader = class {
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

  // 7 MiB binary -> 3 chunks.
  const raw = Buffer.alloc(7 * 1024 * 1024 + 5, Buffer.of(1, 2, 3, 254, 255));
  const p1 = save(new Blob([raw], { type: "application/octet-stream" }), "big.bin");
  await buttons.findLast(b => b.textContent === "Save via chat app").onclick();
  assert.equal(await p1, true);
  assert.equal(readSizes.length, 3);
  assert.equal(resources[0].blob, raw.toString("base64"));

  // Repeated text saves with UTF-8 BOM preserve the BOM.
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

test("host-input applies host theme and insets and handles legacy DOMStringList dragover", t => {
  globalThis.window = new EventTarget();
  let _theme = "";
  const props = new Map();
  globalThis.document = {
    querySelector: () => null,
    documentElement: {
      dataset: {
        get theme() { return _theme; },
        set theme(v) { _theme = v; },
      },
    },
    body: {
      style: {
        setProperty(k, v) { props.set(k, v); },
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

  app.onhostcontextchanged({ theme: "dark", safeAreaInsets: { top: 12, right: 0, bottom: 34, left: 0 } });
  assert.equal(_theme, "dark");
  assert.equal(props.get("--safe-top"), "12px");

  // Changed values apply.
  app.onhostcontextchanged({ theme: "light", safeAreaInsets: { top: 20, right: 0, bottom: 34, left: 0 } });
  assert.equal(_theme, "light");
  assert.equal(props.get("--safe-top"), "20px");

  // Legacy DOMStringList-like types (no .includes, iterable) still preventDefault on Files.
  const legacyTypes = { [Symbol.iterator]: function* () { yield "Files"; } };
  const ev = Object.assign(new Event("dragover", { cancelable: true }), { dataTransfer: { types: legacyTypes } });
  window.dispatchEvent(ev);
  assert.equal(ev.defaultPrevented, true);
});

test("feedback Scrubber Hann window matches sin^2", t => {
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

test("metrics flush sends one batch and still honors external localStorage opt-out", async t => {
  const makeStore = (init = []) => {
    const map = new Map(init);
    return { map, getItem: k => map.get(k) ?? null, setItem: (k, v) => map.set(k, String(v)), removeItem: k => map.delete(k) };
  };
  const ls = makeStore([["td-metrics-v1", "on"]]);
  const ss = makeStore();
  const posted = [];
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
    for (const undo of restore) undo();
  });

  const m = await import("../src/ui/metrics.js?perfTest");
  m.startMetrics("app", false);
  window.dispatchEvent(new Event("pagehide"));
  posted.length = 0;
  for (let i = 0; i < 8; i++) m.metric("action_taken", "test", { rank: i + 1 });
  assert.equal(posted.length, 1);
  assert.equal(posted[0].length, 8);

  // External localStorage mutation without storage event still blocks flush.
  ls.map.set("td-metrics-v1", "off");
  for (let i = 0; i < 8; i++) m.metric("action_taken", "blocked");
  assert.equal(posted.length, 1, "external localStorage opt-out must block flush");
});

test("library remembers recent tools, opens the first match, shows ready models and toggles favorites", async t => {
  const prevDoc = globalThis.document, prevLS = globalThis.localStorage;
  t.after(() => {
    if (prevDoc === undefined) delete globalThis.document; else globalThis.document = prevDoc;
    if (prevLS === undefined) delete globalThis.localStorage; else globalThis.localStorage = prevLS;
  });

  const matches = (n, sel) => sel.startsWith(".") ? n.className.split(" ").includes(sel.slice(1))
    : n.dataset.pin !== undefined && sel === `[data-pin="${n.dataset.pin}"]`;
  const makeEl = tag => {
    const node = Object.assign(new EventTarget(), {
      tagName: tag.toUpperCase(),
      children: [],
      dataset: {},
      attributes: new Map(),
      className: "",
      value: "",
      scrollTop: 0,
      textContent: "",
      append(...kids) { for (const k of kids) if (k != null) this.children.push(k); },
      replaceChildren(...kids) { this.children.length = 0; this.append(...kids); },
      setAttribute(k, v) { this.attributes.set(k, String(v)); },
      getAttribute(k) { return this.attributes.get(k) ?? null; },
      focus() { globalThis.document.activeElement = this; },
      click() { this.onclick?.({}); },
      querySelectorAll(sel) {
        const out = [];
        const walk = n => { for (const c of n.children) if (typeof c === "object") { if (matches(c, sel)) out.push(c); walk(c); } };
        walk(this);
        return out;
      },
      querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
    });
    return node;
  };
  globalThis.document = { activeElement: null, createElement: makeEl };
  const store = new Map();
  globalThis.localStorage = {
    getItem: k => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: k => store.delete(k),
  };

  const { library, remember } = await import("../src/ui/library.js?perfTest");
  remember("voice");
  remember("voice");
  remember("transcribe");
  assert.deepEqual(JSON.parse(store.get("tooldrawer:recent")), ["transcribe", "voice"]);

  const panel = makeEl("main");
  const chosen = [];
  let voiceReady = false;
  const lib = library(panel, id => chosen.push(id), async () => true, () => "diag", async () => "cleared", id => id === "voice" && voiceReady);
  lib.onActivate();
  const search = panel.querySelector(".lib-search").children.find(n => n.tagName === "INPUT");
  const results = panel.children.find(n => n.className === "lib-results");
  const voiceRow = () => results.querySelectorAll(".lib-row").find(r => r.children[1].dataset.pin === "voice");

  // Enter opens the first matching tool.
  search.value = "voice";
  search.oninput();
  assert.ok(voiceRow());
  search.onkeydown({ key: "Enter", isComposing: false });
  assert.deepEqual(chosen, ["voice"]);

  // A model that finished downloading shows as ready on the next draw.
  voiceReady = true;
  search.oninput();
  const sizeHint = voiceRow().children[0].children[1].children.find(c => c.className === "lib-size");
  assert.equal(sizeHint.textContent, "Model ready on this device");

  // Favorite toggle updates aria-pressed and keeps focus on the star button.
  assert.equal(voiceRow().children[1].getAttribute("aria-pressed"), "false");
  voiceRow().children[1].onclick();
  const star = voiceRow().children[1];
  assert.equal(star.getAttribute("aria-pressed"), "true");
  assert.equal(globalThis.document.activeElement, star);
});
