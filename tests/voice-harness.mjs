// The Text to Speech panel on a stand-in page and worker, for unit tests.
import { deviceSpeech } from "../src/tools/device-speech.js";
import { createVoiceTool } from "../src/tools/voice.js";
import { setHostSave } from "../src/tools/controls.js";
import { checkReports } from "./reports.mjs";

// One browser tab's storage. Pass the same one twice to reload the page.
export const tabStorage = () => { const kept = new Map(); return { kept, getItem: k => kept.get(k) ?? null, setItem: (k, v) => { kept.set(k, String(v)); }, removeItem: k => { kept.delete(k); } }; };

export function createVoiceHarness(t, { chat = false, search = "", workerBehavior, grokVoice, sent, accepts = true, canSave = true, storage = tabStorage(), trialVoices, onResult } = {}) {
  const restore = [];
  const stub = (name, value) => {
    const old = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
    restore.push(() => (old ? Object.defineProperty(globalThis, name, old) : delete globalThis[name]));
  };
  let tool, cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    tool?.dispose();
    setHostSave(undefined);
    for (const undo of restore.reverse()) undo();
  };
  t.after(cleanup);

  class CL {
    constructor() { this.s = new Set(); }
    add(...a) { for (const c of a) this.s.add(c); }
    remove(...a) { for (const c of a) this.s.delete(c); }
    toggle(c, f) { const on = f === undefined ? !this.s.has(c) : !!f; if (on) this.s.add(c); else this.s.delete(c); return on; }
    contains(c) { return this.s.has(c); }
  }
  class Node {
    constructor(type, text = "") { this.nodeType = type; this._t = text; this.childNodes = []; this.parentNode = null; }
  }
  class El extends Node {
    constructor(tag) {
      super(1);
      this.tagName = tag.toUpperCase();
      this.id = ""; this.dataset = {}; this._a = new Map(); this._l = new Map();
      this.classList = new CL(); this.hidden = false; this.disabled = false;
      this.tabIndex = 0; this.value = ""; this.title = "";
      this.style = { removeProperty(name) { delete this[name]; } };
      this.scrollTop = 0; this.scrollHeight = 120; this.clientHeight = 120; this.offsetHeight = 80; this.offsetWidth = 80;
      this.selectCalls = 0; this.selectionRanges = [];
    }
    set className(v) { this.classList.s = new Set(String(v).split(/\s+/).filter(Boolean)); }
    get textContent() {
      if (!this.childNodes.length) return this._t;
      return this.childNodes.map(c => c.nodeType === 3 ? c._t : c.textContent).join("");
    }
    set textContent(v) { this._t = String(v); this.childNodes.length = 0; }
    get children() { return this.childNodes.filter(n => n.nodeType === 1); }
    get firstChild() { return this.childNodes[0] || null; }
    get firstElementChild() { return this.children[0] || null; }
    get nextElementSibling() {
      const s = this.parentNode?.children || [];
      return s[s.indexOf(this) + 1] || null;
    }
    get parentElement() { return this.parentNode?.nodeType === 1 ? this.parentNode : null; }
    appendChild(n) {
      if (n.nodeType === 11) { for (const c of n.childNodes) { c.parentNode = this; this.childNodes.push(c); } n.childNodes.length = 0; return n; }
      n.parentNode = this; this.childNodes.push(n); return n;
    }
    append(...ns) { for (const n of ns) this.appendChild(typeof n === "string" ? new Node(3, n) : n); }
    prepend(...ns) { for (let i = ns.length - 1; i >= 0; i--) { ns[i].parentNode = this; this.childNodes.unshift(ns[i]); } }
    insertAdjacentHTML(_pos, html) {
      const tmp = new El("div");
      tmp.innerHTML = html;
      for (let i = tmp.childNodes.length - 1; i >= 0; i--) this.prepend(tmp.childNodes[i]);
    }
    cloneNode() { const c = new El(this.tagName); c.className = [...this.classList.s].join(" "); return c; }
    before(n) { n.remove?.(); const k = this.parentNode.childNodes; n.parentNode = this.parentNode; k.splice(k.indexOf(this), 0, n); }
    replaceChildren(...ns) { this.textContent = ""; this.append(...ns); }
    replaceWith(n) {
      if (!this.parentNode) return;
      const i = this.parentNode.childNodes.indexOf(this);
      if (i >= 0) { n.parentNode = this.parentNode; this.parentNode.childNodes[i] = n; }
    }
    remove() {
      if (!this.parentNode) return;
      const i = this.parentNode.childNodes.indexOf(this);
      if (i >= 0) this.parentNode.childNodes.splice(i, 1);
      this.parentNode = null;
    }
    contains(target) {
      let c = target;
      while (c) { if (c === this) return true; c = c.parentNode; }
      return false;
    }
    setAttribute(k, v) { this._a.set(k, String(v)); }
    getAttribute(k) { return this._a.has(k) ? this._a.get(k) : null; }
    hasAttribute(k) { return this._a.has(k); }
    removeAttribute(k) { this._a.delete(k); }
    toggleAttribute(k, f) { if (f) this._a.set(k, ""); else this._a.delete(k); }
    addEventListener(type, fn) { if (!this._l.has(type)) this._l.set(type, []); this._l.get(type).push(fn); }
    removeEventListener(type, fn) { const l = this._l.get(type); if (l) { const i = l.indexOf(fn); if (i >= 0) l.splice(i, 1); } }
    dispatchEvent(e) {
      if (!(e instanceof Event)) e.target ??= this;
      this["on" + e.type]?.(e);
      for (const fn of this._l.get(e.type) || []) fn(e);
    }
    click() { this.dispatchEvent({ type: "click" }); }
    focus() {}
    select() { this.selectCalls++; }
    setSelectionRange(a, b) { this.selectionRanges.push([a, b]); }
    setPointerCapture() {}
    getBoundingClientRect() { return { left: 0, top: 0, right: 320, bottom: 80, width: 320, height: 80 }; }
    getContext() { return { setTransform() {}, save() {}, restore() {}, beginPath() {}, rect() {}, clip() {}, clearRect() {}, fill() {}, fillRect() {}, fillStyle: "" }; }
    matches(s) { return s.startsWith(".") ? this.classList.contains(s.slice(1)) : s.startsWith("#") ? this.id === s.slice(1) : this.tagName === s.toUpperCase(); }
    closest(s) { let c = this; while (c && c.nodeType === 1) { if (c.matches(s)) return c; c = c.parentNode; } return null; }
    _all(out = []) { for (const c of this.childNodes) if (c.nodeType === 1) { out.push(c); c._all(out); } return out; }
    _m(el, sel) {
      if (sel.includes(" ")) { const [p, c] = sel.split(/\s+/); return this._m(el, c) && !!el.parentNode?.closest(p); }
      if (sel.startsWith("#")) return el.id === sel.slice(1);
      if (sel.startsWith(".")) {
        const m = sel.match(/^\.([a-zA-Z0-9_-]+)(?:\[data-([a-zA-Z0-9_-]+)\])?$/);
        return !!m && el.classList.contains(m[1]) && (!m[2] || m[2] in el.dataset);
      }
      if (sel.startsWith('[value="')) return el.value === sel.slice(8, -2);
      return el.tagName === sel.toUpperCase();
    }
    querySelector(s) { return this._all().find(e => this._m(e, s)) || null; }
    querySelectorAll(s) { return this._all().filter(e => this._m(e, s)); }
    set innerHTML(html) {
      this.childNodes.length = 0;
      const st = [this], re = /<(\/?)([a-zA-Z0-9-]+)([^>]*?)(\/?)>/g;
      let last = 0, m;
      while ((m = re.exec(html))) {
        if (m.index > last) st.at(-1).childNodes.push(new Node(3, html.slice(last, m.index)));
        last = m.index + m[0].length;
        if (m[1]) { if (st.length > 1) st.pop(); }
        else {
          const el = new El(m[2]);
          for (const am of m[3].matchAll(/([a-zA-Z0-9_-]+)(?:="([^"]*)")?/g)) {
            const [, k, v = ""] = am;
            if (k === "id") el.id = v; else if (k === "class") el.className = v;
            else if (k === "hidden") el.hidden = true; else if (k === "value") el.value = v;
            else if (k.startsWith("data-")) el.dataset[k.slice(5)] = v; else el._a.set(k, v);
          }
          st.at(-1).appendChild(el);
          if (!m[4] && !["input", "br", "hr", "img"].includes(m[2].toLowerCase())) st.push(el);
        }
      }
    }
  }
  class Frag extends Node {
    constructor() { super(11); }
    appendChild(n) { this.childNodes.push(n); return n; }
  }
  class StubAudio {
    constructor(src = "") { this.src = src; this.currentTime = 0; this.playbackRate = 1; this.paused = true; this.ended = false; this._l = new Map(); }
    addEventListener(t, f) { if (!this._l.has(t)) this._l.set(t, []); this._l.get(t).push(f); }
    hasAttribute(k) { return k === "src" && !!this.src; }
    removeAttribute(k) { if (k === "src") this.src = ""; }
    load() {} pause() { this.paused = true; } async play() { this.paused = false; }
  }
  let workerCalls = 0;
  class StubWorker {
    constructor() { queueMicrotask(() => this.onmessage({ data: { started: true } })); }
    postMessage(msg) {
      workerCalls++;
      queueMicrotask(() => {
        if (workerBehavior) return workerBehavior(this, msg, workerCalls);
        if (msg.input?.prepare) {
          this.onmessage({ data: { progress: { phase: "ready", gpu: false } } });
          this.onmessage({ data: { result: {} } });
        } else {
          this.onmessage({ data: { result: { audio: new Uint8Array(24000 * 2), peaks: new Float32Array(100).fill(0.4), sampling_rate: 24000 } } });
        }
      });
    }
    terminate() {}
  }

  const loc = { origin: "https://tooldrawer.app", pathname: "/voice", search, hash: "" };
  const win = {
    devicePixelRatio: 1,
    location: loc,
    addEventListener() {}, removeEventListener() {},
    matchMedia: () => ({ matches: false }),
  };
  stub("window", win);
  stub("sessionStorage", storage);
  stub("self", win);
  stub("top", chat ? {} : win);
  stub("location", loc);
  stub("document", {
    hidden: false, hasFocus: () => false, documentElement: new El("html"), body: new El("body"),
    createElement: tag => new El(tag), createTextNode: s => new Node(3, s),
    createDocumentFragment: () => new Frag(),
    addEventListener() {}, removeEventListener() {}, querySelector: () => null,
  });
  stub("Audio", StubAudio);
  stub("Path2D", class { roundRect() {} rect() {} });
  stub("matchMedia", win.matchMedia);
  stub("Worker", StubWorker);
  stub("navigator", { userAgent: "Mozilla/5.0", connection: { effectiveType: "4g" } });
  const frames = [];
  stub("requestAnimationFrame", frame => frames.push(frame));
  stub("cancelAnimationFrame", () => {});
  const origCreateUrl = URL.createObjectURL, origRevokeUrl = URL.revokeObjectURL;
  let seq = 0;
  URL.createObjectURL = () => `blob:ux-take-${++seq}`;
  URL.revokeObjectURL = () => {};
  t.after(() => { URL.createObjectURL = origCreateUrl; URL.revokeObjectURL = origRevokeUrl; });

  checkReports(t, "voice");
  const container = new El("div");
  const appEl = new El("div");
  const statuses = [];
  tool = createVoiceTool({
    container, appEl, deviceSpeech, trialVoices,
    onStatus: s => statuses.push(s),
    isConnected: () => chat,
    isStandalone: () => !chat,
    browserLink: () => { const a = new El("a"); a.textContent = "tooldrawer.app"; a.origin = loc.origin; return a; },
    isChatGPT: () => false,
    canDownload: () => canSave,
    grokVoice, onResult,
    voiceLinkOpener: () => () => {},
    onSendToHost: message => { sent?.push(message); return accepts; },
  });
  // Nothing draws until a test asks. By then, any wave still changing shape has settled.
  const draw = () => { for (const frame of frames.splice(0)) frame(performance.now() + 1000); };
  return { container, appEl, tool, statuses, cleanup, draw, getWorkerCalls: () => workerCalls };
}

export const flush = async (n = 40) => {
  for (let i = 0; i < n; i++) await new Promise(r => setImmediate(r));
};
