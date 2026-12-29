import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { compactChat } from "../scripts/compact-chat.mjs";
import { continuesSentence } from "../src/tools/voice-boundary.js";
import { splitSentences, KOKORO_VOICES, encodeWav, createVoiceTool } from "../src/tools/voice.js";
import { localPreview } from "../src/tools/device-speech.js";
import { recordedSpeech } from "../src/tools/voice-samples.js";
import { kittenRuntime } from "../src/tools/kitten.js";
import corpus from "./fixtures/voice-corpus.json" with { type: "json" };

// Reference implementation matching original splitSentences semantics.
function referenceSplitSentences(text) {
  const clean = text.replace(/\s+/g, " ").trim(), groups = [];
  let start = 0;
  for (const m of clean.matchAll(/[.!?]+["'”’)\]]*(?= |$)/gu)) {
    if (m[0] === "." && continuesSentence(clean, m.index)) continue;
    const end = m.index + m[0].length;
    groups.push(clean.slice(start, end));
    start = end;
  }
  groups.push(clean.slice(start));
  return groups.flatMap(group => {
    const parts = [];
    let rest = group.trim();
    while (rest.length > 220) {
      let cut = rest.lastIndexOf(" ", 220);
      if (cut < 90) cut = /[\uD800-\uDBFF]/.test(rest[219]) ? 219 : 220;
      parts.push(rest.slice(0, cut).trim());
      rest = rest.slice(cut).trimStart();
    }
    return [...parts, rest].filter(s => /[\p{L}\p{N}]/u.test(s));
  });
}

test("KOKORO_VOICES preserves exact exported voice metadata and encodeWav stays exported", () => {
  assert.equal(typeof encodeWav, "function");
  assert.equal(KOKORO_VOICES.length, 8);
  assert.deepEqual(KOKORO_VOICES[0], {
    id: "af_heart", name: "Heart", reg: "US", tone: "Warm",
    seed: 11, base: 0.84, varr: 0.16, rough: 0.1, fall: 0.22, syl: 0.3, rate: 1.0, hz: 523.25, gain: 1.32,
  });
  assert.deepEqual(KOKORO_VOICES[7], {
    id: "bm_george", name: "George", reg: "UK", tone: "Classic",
    seed: 89, base: 0.9, varr: 0.14, rough: 0.07, fall: 0.32, syl: 0.26, rate: 0.95, hz: 440.0, gain: 1.19,
  });
});

test("splitSentences matches reference output bit-for-bit on corpus, abbreviations, Unicode and hard cuts", () => {
  const cases = [
    "",
    "   \t\n\u00a0\u3000  ",
    "... !!! ???",
    ". Leading dot. Trailing.",
    "Dr. J. R. R. Tolkien met Mrs. Okafor, Ms. Tran, Prof. Lee, and St. Jude vs. Goliath.",
    "Nobody was faster than I. Then we left. É. waited. 𐐀. continued.",
    "Fruit, e.g. apples (i.e. crisp ones), costs $3.50 in the U.S. economy.",
    "Mail a.b@example.org about v1.2.3! \"Hello?\" (Wait!) [Done.]",
    "Go " + "x".repeat(216) + "𐐀" + "y".repeat(250) + ".",
    "Go " + "x".repeat(217) + "𐐀" + "y".repeat(250) + ".",
    "word ".repeat(100) + "end.",
    "a\tb  c\u00a0d\u3000e  f.   Next\tline!",
    ...corpus.map(c => c.text),
  ];
  for (const input of cases) {
    assert.deepEqual(splitSentences(input), referenceSplitSentences(input), JSON.stringify(input.slice(0, 60)));
  }
});

test("localPreview picks a local voice, follows voiceschanged and restores the preview label after stop", t => {
  const prevWin = globalThis.window;
  const prevUtt = globalThis.SpeechSynthesisUtterance;
  let voices = [
    { name: "Cloud", lang: "en-US", localService: false, default: true },
    { name: "French", lang: "fr-FR", localService: true, default: false },
    { name: "Samantha", lang: "en-US", localService: true, default: true },
  ];
  const listeners = new Map();
  const synth = {
    getVoices() { return voices; },
    cancel() {},
    speak(say) { this.last = say; },
    addEventListener(type, fn) { listeners.set(type, fn); },
    removeEventListener(type) { listeners.delete(type); },
  };
  const winListeners = new Map();
  class MockUtterance { constructor(text) { this.text = text; } }
  globalThis.SpeechSynthesisUtterance = MockUtterance;
  globalThis.window = {
    speechSynthesis: synth,
    SpeechSynthesisUtterance: MockUtterance,
    addEventListener(type, fn) { winListeners.set(type, fn); },
    removeEventListener(type) { winListeners.delete(type); },
  };
  t.after(() => {
    if (prevWin === undefined) delete globalThis.window;
    else globalThis.window = prevWin;
    if (prevUtt === undefined) delete globalThis.SpeechSynthesisUtterance;
    else globalThis.SpeechSynthesisUtterance = prevUtt;
  });

  const preview = { hidden: true, disabled: false, textContent: "", onclick: null };
  const note = { textContent: "" };
  const panel = {
    hidden: false,
    querySelector: sel => (sel === ".preview" ? preview : note),
  };

  const player = localPreview(panel, () => "Hello world");
  player.refresh();
  assert.equal(preview.hidden, false);
  assert.equal(preview.textContent, "Listen with Samantha on this device");

  // Start and stop preview restores label accurately.
  preview.onclick();
  assert.equal(preview.textContent, "Stop preview");
  assert.equal(player.playing, true);
  player.stop();
  assert.equal(player.playing, false);
  assert.equal(preview.textContent, "Listen with Samantha on this device");

  // voiceschanged picks up the updated voice list.
  voices = [{ name: "Daniel", lang: "en-GB", localService: true, default: true }];
  listeners.get("voiceschanged")();
  assert.equal(preview.textContent, "Listen with Daniel on this device");
  player.dispose();
});

test("recordedSpeech splits recordings into sentences and skips decode when aborted", async t => {
  const prevOac = globalThis.OfflineAudioContext;
  t.after(() => {
    if (prevOac) globalThis.OfflineAudioContext = prevOac;
    else delete globalThis.OfflineAudioContext;
  });

  const pcm = Float32Array.from({ length: 155400 }, (_, i) => Math.sin(i / 13) * 0.5);
  let decodeCalls = 0;
  globalThis.OfflineAudioContext = class {
    async decodeAudioData() { decodeCalls++; return { getChannelData: () => pcm }; }
  };

  t.mock.method(globalThis, "fetch", async url => {
    if (String(url).includes("timing.json")) {
      return Response.json({ "af_heart-radio": [69000, 86400], "af_bella-radio": [69000, 86400] });
    }
    return new Response("mp3-stub");
  });

  const c1 = await recordedSpeech("af_heart", "radio", 2, new AbortController());
  const c2 = await recordedSpeech("af_bella", "radio", 2, new AbortController());
  assert.equal(c1.length, 2);
  assert.equal(c2.length, 2);
  assert.equal(decodeCalls, 2);

  // Pre-aborted right after fetch resolves skips decodeAudioData entirely.
  const ctrl = new AbortController();
  t.mock.method(globalThis, "fetch", async url => {
    if (String(url).includes("timing.json")) return Response.json({ "af_sky-radio": [69000, 86400] });
    ctrl.abort();
    return new Response("mp3-stub");
  });
  const beforeAbortDecodes = decodeCalls;
  const aborted = await recordedSpeech("af_sky", "radio", 2, ctrl);
  assert.equal(aborted, undefined);
  assert.equal(decodeCalls, beforeAbortDecodes);
});

test("kittenRuntime stays self-contained for worker serialization and keeps pinned assets", () => {
  assert.doesNotThrow(() => new vm.Script(`(${kittenRuntime.toString()})`));
  // The chat build moves repeated text into constants that a worker cannot reach.
  assert.equal(compactChat(kittenRuntime.toString()), kittenRuntime.toString(),
    "the chat build would break this worker: write the cache name tooldrawer-compact-v1 inside kittenRuntime");
  const { kittenAssets } = kittenRuntime(false);
  assert.deepEqual(kittenAssets(false), [
    [
      "https://huggingface.co/KittenML/kitten-tts-nano-0.2/resolve/9c81564aa56c6fb79f83780e87099357b88d6617/kitten_tts_nano_v0_2.onnx",
      "42fa8809db319cd7c4c83b3c501e2313bf90edf610235291cad605e4adcb242d",
    ],
    [
      "https://huggingface.co/KittenML/kitten-tts-nano-0.2/resolve/9c81564aa56c6fb79f83780e87099357b88d6617/voices.npz",
      "77258f1fa40dc0801ce69acda1e9d7461c4bcec5af28e73c1880f0fb4e91882e",
    ],
  ]);
  assert.deepEqual(kittenAssets(true), [
    [
      "https://huggingface.co/KittenML/kitten-tts-nano-0.8-int8/resolve/84781d74e29ee25217551556398b42f80593a813/kitten_tts_nano_v0_8.onnx",
      "f7b0afcbee92870b32b8e0276d855b954dc25470c9f051b376ac7eee537c76fc",
    ],
    [
      "https://huggingface.co/KittenML/kitten-tts-nano-0.8-int8/resolve/84781d74e29ee25217551556398b42f80593a813/voices.npz",
      "8aa7cee235abb0739cb51e6559685f65a4dacd95568833d05699b1633f519b3f",
    ],
  ]);
});

// The pinned voices.npz files are ZIP64: each local header stores 0xFFFFFFFF as
// its sizes. Every quick voice must resolve, not only the archive's first entry.
function zip64Npz(entries) {
  const enc = new TextEncoder(), parts = [];
  for (const [voice, value] of entries) {
    const name = enc.encode("expr-voice-" + voice + ".npy");
    const header = new DataView(new ArrayBuffer(30));
    header.setUint32(0, 0x04034b50, true);
    header.setUint16(4, 45, true);
    header.setUint32(18, 0xffffffff, true);
    header.setUint32(22, 0xffffffff, true);
    header.setUint16(26, name.length, true);
    header.setUint16(28, 20, true);
    const extra = new DataView(new ArrayBuffer(20));
    extra.setUint16(0, 1, true);
    extra.setUint16(2, 16, true);
    extra.setBigUint64(4, 128n + 1024n, true);
    extra.setBigUint64(12, 128n + 1024n, true);
    const data = new Float32Array(256).fill(value);
    parts.push(new Uint8Array(header.buffer), name, new Uint8Array(extra.buffer), new Uint8Array(128), new Uint8Array(data.buffer));
  }
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out.buffer;
}

// The serialized Kitten runtime with stub modules. `output(feeds)` is the model's audio.
async function stubKitten(nano08, output, Tensor = class { constructor(type, data, dims) { Object.assign(this, { type, data, dims }); } }) {
  const ort = {
    env: { wasm: {} },
    Tensor,
    InferenceSession: {
      create: async () => ({ outputNames: ["waveform"], run: async feeds => {
        const data = output(feeds);
        return { waveform: new Tensor("float32", data, [data.length]) };
      } }),
    },
  };
  const modules = { "ort.wasm": ort, "phonemizer": { phonemize: async () => ["hɛloʊ"] } };
  const stubImport = async url => modules[Object.keys(modules).find(key => url.includes(key))];
  const { kittenAssets } = kittenRuntime(false);
  const [[modelUrl, modelDigest], [voicesUrl, voicesDigest]] = kittenAssets(nano08);
  const files = new Map([
    [modelUrl, [new ArrayBuffer(8), modelDigest]],
    [voicesUrl, [zip64Npz([["2-m", 1], ["2-f", 2], ["3-f", 3], ["4-f", 4], ["3-m", 5]]), voicesDigest]],
  ]);
  const digests = new Map([...files.values()]);
  const stubFetch = async url => ({ ok: true, arrayBuffer: async () => files.get(url)[0] });
  const stubCrypto = {
    subtle: { digest: async (_, bytes) => Uint8Array.from(digests.get(bytes).match(/../g), h => parseInt(h, 16)).buffer },
  };
  const source = kittenRuntime.toString().replace(/\bimport\(/g, "__import(");
  const runtime = new Function("__import", "fetch", "crypto", `return (${source})`)(stubImport, stubFetch, stubCrypto);
  return runtime(false).kitten(nano08);
}

test("Kitten lets go of each take's tensors so a later sentence does not keep the last", async () => {
  let live = 0;
  class Tensor {
    constructor(type, data, dims) { live++; Object.assign(this, { type, data, dims }); }
    dispose() { if (!this.dropped) { this.dropped = true; live--; } }
  }
  const speak = await stubKitten(false, () => take(20000), Tensor);
  const afterLoad = live;
  assert.ok(afterLoad >= 1, "speed priors stay for reuse");
  await speak("Hello there.", "2-f");
  assert.equal(live, afterLoad);
  await speak("Another line to speak.", "4-f");
  assert.equal(live, afterLoad);
  await assert.rejects(speak("Hello there.", "9-x"), /Unexpected voice archive/);
  assert.equal(live, afterLoad, "a failed take still drops the tensors it made");
});

test("serialized kittenRuntime finds every voice in a ZIP64 voice archive", async () => {
  const runs = [];
  const speak = await stubKitten(false, feeds => { runs.push(feeds); return new Float32Array(20000).fill(0.1); });
  for (const [voice, value] of [["3-f", 3], ["4-f", 4], ["3-m", 5], ["2-m", 1], ["2-f", 2]]) {
    const pcm = await speak("Hello there.", voice);
    assert.ok(pcm.length > 0, voice);
    const style = runs.at(-1).style;
    assert.deepEqual(style.dims, [1, 256]);
    assert.ok(Array.from(style.data).every(x => x === value), voice + " reads its own style row");
  }
  await assert.rejects(speak("Hello there.", "9-x"), /Unexpected voice archive/);
});

// A take shaped like Nano 0.2's: a quiet lead, speech until 5 ms before the end, then a click.
// 0.5 is speech and 0.9 is the click, so a test can see which of them was kept.
const take = (length, lead = 5000, click = 120) =>
  new Float32Array(length).fill(0.5, lead, length - click).fill(0.9, length - click);

test("Rosie and Bruno keep the end of every sentence and drop only the closing click", async () => {
  const speak = await stubKitten(false, () => take(40000));
  for (const voice of ["4-f", "3-m"]) {
    const pcm = await speak("The train arrives on platform seven.", voice);
    assert.equal(pcm.length, 40000 - 5000 - 120, "only the lead and the click are removed");
    assert.ok(pcm.subarray(0, -240).every(v => v === 0.5), "speech is untouched up to the last 10 ms");
    const end = pcm.subarray(-240);
    assert.ok(end.every((v, i) => v <= 0.5 && (!i || v < end[i - 1])), "the end only gets quieter");
    assert.equal(end.at(-1), 0, "it stops on silence, so there is no pop");
  }
});

test("a sentence split for length keeps the end of each piece and joins on silence", async () => {
  const lengths = [];
  const speak = await stubKitten(false, () => { lengths.push(30000 + lengths.length * 1000); return take(lengths.at(-1)); });
  const pcm = await speak("Every quiet evening the old lamp glows beside the harbor wall. ".repeat(5).trim(), "4-f");
  assert.ok(lengths.length > 1, "the text needs more than one model run");
  assert.equal(pcm.length, lengths.reduce((n, length) => n + length - 5120, 0));
  let at = 0;
  for (const length of lengths) {
    at += length - 5120;
    assert.equal(pcm[at - 241], 0.5, "speech runs up to the fade");
    assert.equal(pcm[at - 1], 0, "each piece ends on silence");
  }
});

test("a one-word take keeps its speech, and Luna and Jasper keep their own trim", async () => {
  const rosie = await stubKitten(false, () => take(14000));
  assert.equal((await rosie("No.", "4-f")).length, 8880, "the old trim left nothing of a take this short");
  const audio = Float32Array.from({ length: 20000 }, (_, i) => i / 20000);
  const luna = await stubKitten(true, () => audio);
  assert.deepEqual(await luna("Hi", "3-f"), audio.slice(0, -5000));
});

test("voice-engine skips CacheStorage probe when preferSmallVoice cooldown is active", async t => {
  const restore = [];
  const stub = (name, desc) => {
    const old = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, ...desc });
    restore.push(() => (old ? Object.defineProperty(globalThis, name, old) : delete globalThis[name]));
  };
  t.after(() => { for (const undo of restore.reverse()) undo(); });

  let cacheOpens = 0;
  const parent = {};
  let listener;
  class StubWorker {
    constructor() { queueMicrotask(() => this.onmessage({ data: { started: true } })); }
    postMessage({ gpu }) { queueMicrotask(() => this.onmessage({ data: { result: { gpu } } })); }
    terminate() {}
  }
  stub("self", { value: {} });
  stub("top", { value: {} });
  stub("parent", { value: parent });
  stub("location", { value: { hash: "#proof" } });
  stub("addEventListener", { value: (_t, fn) => { listener = fn; } });
  stub("removeEventListener", { value: () => { listener = null; } });
  stub("navigator", { value: { gpu: { requestAdapter: async () => ({ info: {} }) } } });
  stub("Worker", { value: StubWorker });
  stub("localStorage", {
    value: {
      getItem: k => k === "tooldrawer:voice-speed-v1" ? JSON.stringify({ retryAfter: Date.now() + 86400000 }) : null,
      setItem() {},
    },
  });
  stub("caches", { value: { open: async () => { cacheOpens++; return { keys: async () => [] }; } } });

  await import("../src/ui/voice-engine.js?perf-test=1");
  let done;
  const reply = new Promise(r => { done = r; });
  const port = { postMessage(msg) { if ("result" in msg || "error" in msg) done(msg); } };
  listener({ source: parent, data: "tooldrawer-voice-v1", ports: [port] });
  port.onmessage({ data: { kind: "voice", input: { text: "Hello.", voice: "af_heart" } } });
  assert.deepEqual(await reply, { result: { gpu: false } });
  assert.equal(cacheOpens, 0);
});

test("createVoiceTool batches reader builds, incrementally updates word highlights, and cleans up on dispose", async t => {
  const restore = [];
  const stub = (name, value) => {
    const old = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
    restore.push(() => (old ? Object.defineProperty(globalThis, name, old) : delete globalThis[name]));
  };
  t.after(() => { for (const undo of restore.reverse()) undo(); });

  const counters = {
    liveReaderAppends: 0, childrenAccesses: 0, qsaCalls: 0,
    classListOps: 0, textReads: 0, attrReads: 0, rectCalls: 0,
    path2dCreates: 0, revoked: [],
  };
  class CL {
    constructor() { this.s = new Set(); }
    add(...a) { counters.classListOps += a.length; for (const c of a) this.s.add(c); }
    remove(...a) { counters.classListOps += a.length; for (const c of a) this.s.delete(c); }
    toggle(c, f) {
      counters.classListOps++;
      const on = f === undefined ? !this.s.has(c) : !!f;
      if (on) this.s.add(c); else this.s.delete(c);
      return on;
    }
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
      this.tabIndex = 0; this.value = ""; this.title = ""; this.style = {};
      this.scrollTop = 0; this.scrollHeight = 400; this.clientHeight = 400; this.offsetHeight = 80; this.offsetWidth = 80;
    }
    set className(v) { this.classList.s = new Set(String(v).split(/\s+/).filter(Boolean)); }
    get textContent() { counters.textReads++; return this._t; }
    set textContent(v) { this._t = String(v); if (!this._t) this.childNodes.length = 0; }
    get children() { counters.childrenAccesses++; return this.childNodes.filter(n => n.nodeType === 1); }
    get firstChild() { return this.childNodes[0] || null; }
    get nextElementSibling() {
      const s = this.parentNode?.childNodes.filter(n => n.nodeType === 1) || [];
      return s[s.indexOf(this) + 1] || null;
    }
    appendChild(n) {
      if (this.id === "v-reader") counters.liveReaderAppends++;
      if (n.nodeType === 11) { for (const c of n.childNodes) { c.parentNode = this; this.childNodes.push(c); } n.childNodes.length = 0; return n; }
      n.parentNode = this; this.childNodes.push(n); return n;
    }
    append(...ns) { for (const n of ns) this.appendChild(typeof n === "string" ? new Node(3, n) : n); }
    prepend(...ns) { for (let i = ns.length - 1; i >= 0; i--) { ns[i].parentNode = this; this.childNodes.unshift(ns[i]); } }
    setAttribute(k, v) { this._a.set(k, String(v)); }
    getAttribute(k) { counters.attrReads++; return this._a.has(k) ? this._a.get(k) : null; }
    hasAttribute(k) { return this._a.has(k); }
    removeAttribute(k) { this._a.delete(k); }
    toggleAttribute(k, f) { if (f) this._a.set(k, ""); else this._a.delete(k); }
    addEventListener(type, fn) { if (!this._l.has(type)) this._l.set(type, []); this._l.get(type).push(fn); }
    removeEventListener(type, fn) { const l = this._l.get(type); if (l) { const i = l.indexOf(fn); if (i >= 0) l.splice(i, 1); } }
    dispatchEvent(e) { for (const fn of this._l.get(e.type) || []) fn(e); }
    focus() {} select() {} setSelectionRange() {} setPointerCapture() {}
    getBoundingClientRect() { counters.rectCalls++; return { left: 10, top: 0, right: 410, bottom: 80, width: 400, height: 80 }; }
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
    querySelectorAll(s) { counters.qsaCalls++; return this._all().filter(e => this._m(e, s)); }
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
  let lastAudio, rafList = [], rafSeq = 0;
  class StubAudio {
    constructor() { lastAudio = this; this.src = ""; this.currentTime = 0; this.playbackRate = 1; this.paused = true; this.ended = false; this._l = new Map(); }
    addEventListener(t, f) { if (!this._l.has(t)) this._l.set(t, []); this._l.get(t).push(f); }
    dispatchEvent(e) { for (const f of this._l.get(e.type) || []) f(e); }
    hasAttribute(k) { return k === "src" && !!this.src; }
    removeAttribute(k) { if (k === "src") this.src = ""; }
    load() {} pause() { this.paused = true; } async play() { this.paused = false; }
  }
  class StubWorker {
    constructor() { queueMicrotask(() => this.onmessage({ data: { started: true } })); }
    postMessage({ input }) {
      queueMicrotask(() => {
        if (input?.prepare) {
          this.onmessage({ data: { progress: { phase: "ready", gpu: false } } });
          this.onmessage({ data: { result: {} } });
        } else {
          this.onmessage({ data: { result: { audio: new Uint8Array(24000 * 2), peaks: new Float32Array(100).fill(0.4), sampling_rate: 24000 } } });
        }
      });
    }
    terminate() {}
  }

  const win = {
    devicePixelRatio: 1,
    location: { origin: "https://tooldrawer.app", pathname: "/voice", search: "", hash: "" },
    addEventListener() {}, removeEventListener() {},
    matchMedia: () => ({ matches: false }),
  };
  stub("window", win); stub("self", win); stub("top", win);
  stub("document", {
    hidden: false, documentElement: new El("html"), body: new El("body"),
    createElement: tag => new El(tag), createTextNode: s => new Node(3, s),
    createDocumentFragment: () => new Frag(),
    addEventListener() {}, removeEventListener() {}, querySelector: () => null,
  });
  stub("Audio", StubAudio);
  stub("Path2D", class { constructor() { counters.path2dCreates++; } roundRect() {} rect() {} });
  stub("matchMedia", win.matchMedia);
  stub("Worker", StubWorker);
  stub("navigator", { userAgent: "Mozilla/5.0", connection: { effectiveType: "4g" } });
  stub("requestAnimationFrame", fn => { const id = ++rafSeq; rafList.push({ id, fn }); return id; });
  stub("cancelAnimationFrame", id => { rafList = rafList.filter(r => r.id !== id); });
  const origCreateUrl = URL.createObjectURL, origRevokeUrl = URL.revokeObjectURL;
  let urlSeq = 0;
  URL.createObjectURL = () => `blob:perf-take-${++urlSeq}`;
  URL.revokeObjectURL = u => counters.revoked.push(u);
  t.after(() => { URL.createObjectURL = origCreateUrl; URL.revokeObjectURL = origRevokeUrl; });

  const flushRaf = now => { const q = rafList; rafList = []; for (const r of q) r.fn(now); };

  const container = new El("div");
  const tool = createVoiceTool({
    container, appEl: new El("div"),
    isConnected: () => false, isStandalone: () => true,
    browserLink: () => new El("a"), isChatGPT: () => false, canDownload: () => true,
  });
  flushRaf(16);

  // Build reader for 20-sentence script via applyInput and verify single DocumentFragment append.
  counters.liveReaderAppends = counters.childrenAccesses = counters.classListOps = 0;
  const text = Array.from({ length: 20 }, (_, i) => `Sentence ${i + 1} has five simple words.`).join(" ");
  tool.applyInput({ text });
  assert.equal(counters.liveReaderAppends, 1);
  assert.equal(counters.childrenAccesses, 0);
  assert.ok(counters.classListOps <= 10, `expected minimal classListOps on fresh preview build, got ${counters.classListOps}`);

  // Synthesize take and play through 60 frames.
  container.querySelector("#v-playBtn").dispatchEvent({ type: "click" });
  for (let i = 0; i < 120; i++) await new Promise(r => setImmediate(r));
  lastAudio.paused = false;
  lastAudio.dispatchEvent({ type: "play" });
  flushRaf(32);

  counters.textReads = counters.attrReads = counters.path2dCreates = counters.classListOps = 0;
  for (let f = 0; f < 60; f++) {
    lastAudio.currentTime = f * 0.05; // 0..2.95s across sentences 0..2
    flushRaf(48 + f * 16);
  }
  assert.equal(counters.textReads, 0);
  assert.equal(counters.attrReads, 0);
  // Zero preview Path2D created when not hovering: <= 2 Path2D per frame (played + unplayed).
  assert.ok(counters.path2dCreates <= 120, `expected <= 120 Path2Ds across 60 frames, got ${counters.path2dCreates}`);
  // Verify exact active/past sentence classes at t = 2.95s (sentence 2 active, sentences 0 & 1 past).
  const reader = container.querySelector("#v-reader");
  const sents = reader.childNodes.filter(n => n.nodeType === 1);
  assert.equal(sents[0].classList.contains("past"), true);
  assert.equal(sents[1].classList.contains("past"), true);
  assert.equal(sents[2].classList.contains("active"), true);
  assert.equal(sents[3].classList.contains("active"), false);
  assert.equal(sents[2].childNodes.filter(n => n.nodeType === 1 && n.classList.contains("on")).length, 6);

  // Drag scrub: zero querySelectorAll and only 1 rect read at pointerdown.
  const deck = container.querySelector(".deck");
  counters.qsaCalls = counters.rectCalls = 0;
  deck.dispatchEvent({ type: "pointerdown", isPrimary: true, pointerId: 1, pointerType: "mouse", clientX: 50, timeStamp: 1000, target: deck });
  for (let i = 1; i <= 30; i++) {
    deck.dispatchEvent({ type: "pointermove", isPrimary: true, pointerId: 1, pointerType: "mouse", clientX: 50 + i * 5, timeStamp: 1000 + i * 8, target: deck });
  }
  deck.dispatchEvent({ type: "pointerup", isPrimary: true, pointerId: 1, pointerType: "mouse", clientX: 200, timeStamp: 1300, target: deck });
  assert.equal(counters.qsaCalls, 0);
  assert.equal(counters.rectCalls, 1);

  // Dispose revokes cached take blob URL and cancels pending rAF.
  tool.dispose();
  assert.ok(counters.revoked.includes("blob:perf-take-1"));
  assert.equal(rafList.length, 0);
});
