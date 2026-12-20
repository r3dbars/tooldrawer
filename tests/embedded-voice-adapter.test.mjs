// Bug C regression: an embedded card without a ?tab= hint mounts Voice as a
// placeholder before the host names the requested tool. Voice must defer its
// speculative WebGPU adapter probe until the host route settles so a transcribe
// visit never emits td_capability | adapter with tool: "voice", model_id: "kokoro".
import test from "node:test";
import assert from "node:assert/strict";
import { createVoiceTool } from "../src/tools/voice.js";
import { resetCapabilities, watchCapabilities, noteCapabilities } from "../src/telemetry/capabilities.js";
import { onDiagnostic } from "../src/ui/metrics.js";

class Node {
  constructor(type, text = "") { this.nodeType = type; this.textContent = text; this.parentNode = null; }
}
class El extends Node {
  constructor(tag) {
    super(1);
    this.tagName = tag.toUpperCase();
    this.childNodes = [];
    this.attrs = {};
    this.style = {};
    this.dataset = {};
    this.listeners = {};
    this.classes = new Set();
    this.hidden = false;
    this.disabled = false;
    this.open = false;
    this.value = "";
    this.clientWidth = 360;
    this.clientHeight = 80;
    this.classList = {
      add: (...c) => c.forEach(x => this.classes.add(x)),
      remove: (...c) => c.forEach(x => this.classes.delete(x)),
      toggle: (c, on) => (on === undefined ? (this.classes.has(c) ? (this.classes.delete(c), false) : (this.classes.add(c), true))
        : on ? (this.classes.add(c), true) : (this.classes.delete(c), false)),
      contains: c => this.classes.has(c),
    };
  }
  get parentElement() { return this.parentNode; }
  get children() { return this.childNodes.filter(n => n.nodeType === 1); }
  get firstChild() { return this.childNodes[0] || null; }
  get firstElementChild() { return this.children[0] || null; }
  remove() {
    if (!this.parentNode) return;
    const i = this.parentNode.childNodes.indexOf(this);
    if (i >= 0) this.parentNode.childNodes.splice(i, 1);
    this.parentNode = null;
  }
  contains(other) {
    let cur = other;
    while (cur) { if (cur === this) return true; cur = cur.parentNode; }
    return false;
  }
  get nextElementSibling() {
    if (!this.parentNode) return null;
    const kids = this.parentNode.children;
    return kids[kids.indexOf(this) + 1] || null;
  }
  get id() { return this.attrs.id || ""; }
  set id(v) { this.attrs.id = v; }
  get className() { return [...this.classes].join(" "); }
  set className(v) { this.classes = new Set(String(v).split(/\s+/).filter(Boolean)); }
  setAttribute(k, v) { this.attrs[k] = String(v); if (k === "class") this.className = v; }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  removeAttribute(k) { delete this.attrs[k]; }
  appendChild(n) {
    if (n.nodeType === 11) { for (const c of [...n.childNodes]) this.appendChild(c); n.childNodes = []; return n; }
    n.parentNode = this; this.childNodes.push(n); return n;
  }
  append(...ns) { for (const n of ns) this.appendChild(typeof n === "string" ? new Node(3, n) : n); }
  prepend(...ns) {
    for (let i = ns.length - 1; i >= 0; i--) {
      const n = typeof ns[i] === "string" ? new Node(3, ns[i]) : ns[i];
      n.parentNode = this; this.childNodes.unshift(n);
    }
  }
  replaceChildren(...ns) { this.childNodes = []; this.append(...ns); }
  replaceWith(n) {
    if (!this.parentNode) return;
    const i = this.parentNode.childNodes.indexOf(this);
    if (i >= 0) { n.parentNode = this.parentNode; this.parentNode.childNodes[i] = n; }
  }
  cloneNode() { const c = new El(this.tagName); c.attrs = { ...this.attrs }; c.classes = new Set(this.classes); return c; }
  insertAdjacentHTML(_pos, html) { this.prepend(parseMini(html)[0]); }
  set innerHTML(html) { this.childNodes = []; for (const n of parseMini(html)) this.appendChild(n); }
  get innerHTML() { return ""; }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  removeEventListener(type, fn) { this.listeners[type] = (this.listeners[type] || []).filter(f => f !== fn); }
  dispatchEvent(ev) { for (const fn of [...(this.listeners[ev.type] || [])]) fn(ev); return true; }
  focus() {}
  closest(sel) {
    let cur = this;
    while (cur) { if (matches(cur, sel)) return cur; cur = cur.parentNode; }
    return null;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  querySelectorAll(sel) {
    const parts = sel.split(",").map(s => s.trim()), out = [];
    const walk = n => {
      for (const c of n.childNodes) {
        if (c.nodeType !== 1) continue;
        if (parts.some(p => matches(c, p))) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }
  getContext() {
    return { setTransform() {}, clearRect() {}, fillRect() {}, fill() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {}, fillStyle: "", strokeStyle: "" };
  }
  getBoundingClientRect() { return { left: 0, top: 0, width: 360, height: 80 }; }
}
class Frag extends Node {
  constructor() { super(11); this.childNodes = []; }
  appendChild(n) { this.childNodes.push(n); return n; }
}
function matches(el, sel) {
  if (sel.includes(" ")) {
    const parts = sel.trim().split(/\s+/);
    if (!matches(el, parts.at(-1))) return false;
    let p = el.parentNode;
    for (let i = parts.length - 2; i >= 0; i--) {
      while (p && !matches(p, parts[i])) p = p.parentNode;
      if (!p) return false;
      p = p.parentNode;
    }
    return true;
  }
  if (sel.startsWith("#")) return el.id === sel.slice(1);
  if (sel.startsWith(".")) return el.classes.has(sel.slice(1));
  const attr = sel.match(/^\[([^=\]]+)="([^"]+)"\]$/);
  if (attr) return el.attrs[attr[1]] === attr[2];
  return el.tagName === sel.toUpperCase();
}
function parseMini(html) {
  const root = new El("div"), stack = [root];
  const re = /<!--[\s\S]*?-->|<\/([a-z0-9-]+)>|<([a-z0-9-]+)([^>]*?)(\/)?>|([^<]+)/gi;
  let m;
  const voids = new Set(["input", "br", "hr", "img", "meta", "link", "path", "rect", "circle", "line"]);
  while ((m = re.exec(html))) {
    if (m[0].startsWith("<!--")) continue;
    if (m[1]) { if (stack.length > 1) stack.pop(); continue; }
    if (m[5]) { if (m[5].trim()) stack.at(-1).appendChild(new Node(3, m[5])); continue; }
    const tag = m[2].toLowerCase(), el = new El(tag), attrs = m[3] || "";
    const ar = /([a-z0-9:-]+)(?:="([^"]*)")?/gi;
    let a;
    while ((a = ar.exec(attrs))) {
      if (a[1] === "hidden") el.hidden = true;
      else if (a[1] === "disabled") el.disabled = true;
      else el.setAttribute(a[1], a[2] ?? "");
    }
    stack.at(-1).appendChild(el);
    if (!m[4] && !voids.has(tag)) stack.push(el);
  }
  return root.childNodes;
}

function setupEnv(t, { embedded = true, search = "", tabGlobal = undefined } = {}) {
  resetCapabilities();
  t.after(resetCapabilities);
  const prev = new Map();
  const stub = (k, v) => {
    prev.set(k, Object.getOwnPropertyDescriptor(globalThis, k));
    Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  };
  let tool;
  const cleanup = () => {
    tool?.dispose();
    tool = null;
    for (const [k, d] of prev) d ? Object.defineProperty(globalThis, k, d) : delete globalThis[k];
    prev.clear();
  };
  t.after(cleanup);

  let adapterCalls = 0;
  const gpu = {
    requestAdapter: async () => {
      adapterCalls++;
      return { info: { vendor: "Apple" }, features: new Set(["shader-f16"]), limits: { maxBufferSize: 2 ** 31 } };
    },
  };
  const win = {
    devicePixelRatio: 1,
    location: { origin: "https://tooldrawer.app", pathname: "/", search, hash: "" },
    addEventListener() {}, removeEventListener() {},
    matchMedia: () => ({ matches: false }),
  };
  stub("window", win);
  stub("self", win);
  stub("top", embedded ? {} : win);
  stub("location", win.location);
  stub("__TD_TAB__", tabGlobal);
  stub("document", {
    hidden: false, documentElement: new El("html"), body: new El("body"),
    createElement: tag => new El(tag), createTextNode: s => new Node(3, s),
    createDocumentFragment: () => new Frag(),
    addEventListener() {}, removeEventListener() {}, querySelector: () => null,
  });
  stub("Audio", class { pause() {} load() {} hasAttribute() { return false; } removeAttribute() {} addEventListener() {} });
  stub("Path2D", class { roundRect() {} rect() {} });
  stub("matchMedia", win.matchMedia);
  stub("Worker", class { constructor() {} postMessage() {} terminate() {} });
  stub("navigator", {
    userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
    platform: "MacIntel",
    maxTouchPoints: 0,
    deviceMemory: 16,
    connection: { effectiveType: "4g" },
    gpu,
  });
  stub("requestAnimationFrame", () => 0);
  stub("cancelAnimationFrame", () => {});

  const entries = [];
  t.after(onDiagnostic(e => entries.push(e)));
  watchCapabilities();

  const container = new El("div");
  tool = createVoiceTool({
    container, appEl: new El("div"),
    isConnected: () => false, isStandalone: () => !embedded,
    browserLink: () => new El("a"), isChatGPT: () => embedded, canDownload: () => false,
  });
  return { container, tool, getAdapterCalls: () => adapterCalls, entries, cleanup };
}

const flush = async () => { for (let i = 0; i < 6; i++) await new Promise(r => setTimeout(r, 0)); };

test("embedded card without ?tab= defers Voice GPU adapter probe until host route settles", async (t) => {
  const { container, tool, getAdapterCalls, entries } = setupEnv(t, { embedded: true, search: "" });

  // Initial speculative boot on Voice (before host delivers transcribe_audio).
  tool.onActivate();
  await flush();
  assert.equal(getAdapterCalls(), 0, "must not probe WebGPU adapter before host route settles");
  assert.deepEqual(entries.filter(e => e.event === "capability" && e.action === "adapter"), []);

  // Host routes to transcribe: Voice deactivates and capabilities flush for the transcribe visit.
  tool.onDeactivate();
  await noteCapabilities({ requestIdleCallback: fn => fn(), navigator: {}, WebAssembly });
  await flush();
  assert.equal(getAdapterCalls(), 0);
  assert.deepEqual(entries.filter(e => e.event === "capability" && e.action === "adapter"), [],
    "transcribe visit must not receive a stale voice/kokoro adapter event");

  // Later, if the person switches back to Voice, Voice probes WebGPU normally.
  tool.onActivate();
  await flush();
  assert.equal(getAdapterCalls(), 1);
  const adapters = entries.filter(e => e.event === "capability" && e.action === "adapter");
  assert.equal(adapters.length, 1);
  assert.equal(adapters[0].fields.tool, "voice");
  assert.equal(adapters[0].fields.model_id, "kokoro");

  // Picker toggle on a fresh unhinted embedded Voice card also triggers prepareChoice cleanly.
  assert.ok(container.querySelector("details"));
});

test("embedded read_aloud (prepareOnOpen) and ?tab=voice still probe WebGPU immediately", async (t) => {
  // 1. Unhinted embedded card that receives read_aloud -> host-input calls prepareOnOpen().
  {
    const { tool, getAdapterCalls, cleanup } = setupEnv(t, { embedded: true, search: "" });
    try {
      tool.onActivate();
      await flush();
      assert.equal(getAdapterCalls(), 0);
      tool.prepareOnOpen();
      await flush();
      assert.equal(getAdapterCalls(), 1, "embedded read_aloud probes WebGPU via prepareOnOpen()");
    } finally { cleanup(); }
  }

  // 2. Embedded card with ?tab=voice probes immediately on onActivate().
  {
    const { tool, getAdapterCalls, cleanup } = setupEnv(t, { embedded: true, search: "?tab=voice" });
    try {
      tool.onActivate();
      await flush();
      assert.equal(getAdapterCalls(), 1, "explicit ?tab=voice probes WebGPU immediately");
    } finally { cleanup(); }
  }

  // 3. Standalone /voice probes immediately on onActivate().
  {
    const { tool, getAdapterCalls, cleanup } = setupEnv(t, { embedded: false, search: "" });
    try {
      tool.onActivate();
      await flush();
      assert.equal(getAdapterCalls(), 1, "standalone /voice probes WebGPU immediately");
    } finally { cleanup(); }
  }

  // 4. Opening the voice picker on an unhinted embedded card probes WebGPU so Advanced settings appears.
  {
    const { container, tool, getAdapterCalls, cleanup } = setupEnv(t, { embedded: true, search: "" });
    try {
      tool.onActivate();
      await flush();
      assert.equal(getAdapterCalls(), 0);
      const picker = container.querySelector("details");
      picker.open = true;
      picker.dispatchEvent({ type: "toggle" });
      await flush();
      assert.equal(getAdapterCalls(), 1, "opening Change voice resolves WebGPU availability");
    } finally { cleanup(); }
  }
});
