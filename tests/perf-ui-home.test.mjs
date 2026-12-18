import test from "node:test";
import assert from "node:assert/strict";
import { syncBars } from "../src/ui/tour-clip.js";
import { pageTimeline } from "../src/ui/scroll-motion.js";
import { mountTabAudio } from "../src/ui/tab-audio.js";

// A fresh module instance per import, numbered so runs repeat exactly.
let freshImports = 0;

class Matrix2D {
  constructor(a = 1, b = 0, c = 0, d = 1, e = 0, f = 0) {
    this.a = a; this.b = b; this.c = c; this.d = d; this.e = e; this.f = f;
  }
  mul(a, b, c, d, e, f) {
    return new Matrix2D(
      this.a * a + this.c * b, this.b * a + this.d * b,
      this.a * c + this.c * d, this.b * c + this.d * d,
      this.a * e + this.c * f + this.e, this.b * e + this.d * f + this.f,
    );
  }
  transformPoint({ x, y }) {
    return { x: this.a * x + this.c * y + this.e, y: this.b * x + this.d * y + this.f };
  }
}

function mockCanvasCtx(width = 260) {
  let m = new Matrix2D();
  const stack = [];
  const stats = { gradients: 0, clips: 0, fills: 0 };
  const canvas = { width: 0, height: 0, style: {} };
  const ctx = {
    canvas,
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    globalAlpha: 1,
    setTransform(a, b, c, d, e, f) { m = new Matrix2D(a, b, c, d, e, f); },
    transform(a, b, c, d, e, f) { m = m.mul(a, b, c, d, e, f); },
    translate(x, y) { m = m.mul(1, 0, 0, 1, x, y); },
    scale(x, y) { m = m.mul(x, 0, 0, y, 0, 0); },
    rotate(a) { const c = Math.cos(a), s = Math.sin(a); m = m.mul(c, s, -s, c, 0, 0); },
    getTransform() { return new Matrix2D(m.a, m.b, m.c, m.d, m.e, m.f); },
    save() { stack.push([m, this.globalAlpha]); },
    restore() { const top = stack.pop(); if (top) { m = top[0]; this.globalAlpha = top[1]; } },
    clearRect() {},
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    arc() {},
    roundRect() {},
    fill() { stats.fills++; },
    stroke() {},
    clip() { stats.clips++; },
    createLinearGradient() { stats.gradients++; return { addColorStop() {} }; },
  };
  return { ctx, stats, width };
}

test("syncBars matches reference classList.toggle across monotonic, seek, and boundary percentages", () => {
  const makeBars = (n) => Array.from({ length: n }, () => {
    const set = new Set();
    let ops = 0;
    return {
      set,
      get ops() { return ops; },
      classList: {
        add(c) { ops++; set.add(c); },
        remove(c) { ops++; set.delete(c); },
        contains(c) { return set.has(c); },
      },
    };
  });

  for (const n of [38, 40]) {
    const bars = makeBars(n);
    let prev = 0;
    const sequence = [
      -0.1, 0, 0, 1e-9, 1 / n - 1e-9, 1 / n, 1 / n + 1e-9,
      ...Array.from({ length: n + 3 }, (_, k) => k / n),
      0.5, 0.25, 0.99999, 1, 1.2, 0, 0.725, 0.3, 0.7, 0.35, 0,
    ];
    for (const pct of sequence) {
      prev = syncBars(bars, prev, pct);
      for (let i = 0; i < n; i++) {
        assert.equal(bars[i].classList.contains("played"), i / n < pct, `n=${n} pct=${pct} bar=${i}`);
      }
    }
    // Verify steady playback within the same bar bucket triggers zero DOM mutations
    prev = syncBars(bars, prev, 0.505);
    const beforeOps = bars.reduce((s, b) => s + b.ops, 0);
    prev = syncBars(bars, prev, 0.506);
    const afterOps = bars.reduce((s, b) => s + b.ops, 0);
    assert.equal(afterOps, beforeOps);
  }
});

test("pageTimeline caches one ScrollTimeline per scrollingElement and handles removal", () => {
  const prevWin = globalThis.window;
  const prevDoc = globalThis.document;
  const prevAnim = globalThis.Animation;
  let constructed = 0;
  class FakeTimeline { constructor(opts) { constructed++; this.source = opts.source; } }
  function FakeAnimation() {}
  FakeAnimation.prototype.rangeStart = "0px";
  const scrollingElement = {};
  globalThis.window = { ScrollTimeline: FakeTimeline };
  globalThis.document = { scrollingElement };
  globalThis.Animation = FakeAnimation;
  try {
    const t1 = pageTimeline();
    const t2 = pageTimeline();
    assert.equal(t1, t2);
    assert.equal(constructed, 1);
    globalThis.window.ScrollTimeline = undefined;
    assert.equal(pageTimeline(), null);
  } finally {
    globalThis.window = prevWin;
    globalThis.document = prevDoc;
    globalThis.Animation = prevAnim;
  }
});

test("sfx keeps fresh noise per play and caches only the deterministic chime", async () => {
  const prevWin = globalThis.window;
  const prevDoc = globalThis.document;
  const prevNav = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const prevStorage = globalThis.localStorage;

  let buffersCreated = 0;
  const started = [];
  class FakeAudioContext {
    constructor() { this.sampleRate = 48000; this.currentTime = 0.5; this.state = "running"; this.destination = {}; }
    resume() { return Promise.resolve(); }
    createBuffer(ch, len, rate) {
      buffersCreated++;
      const data = new Float32Array(len);
      return { length: len, sampleRate: rate, duration: len / rate, getChannelData: () => data };
    }
    createBufferSource() {
      return { buffer: null, onended: null, connect(d) { return d; }, start() { started.push(this.buffer); }, stop() {} };
    }
    createBiquadFilter() { return { type: "", frequency: { value: 0 }, Q: { value: 0 }, connect(d) { return d; } }; }
    createGain() { return { gain: { value: 1, setValueAtTime() {}, exponentialRampToValueAtTime() {}, setTargetAtTime() {} }, connect(d) { return d; } }; }
    createOscillator() { return { type: "", frequency: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect(d) { return d; }, start() {}, stop() {} }; }
  }

  const root = { dataset: { sound: "on" } };
  let clickFn;
  const soundBtn = {
    setAttribute() {},
    addEventListener(type, fn) { if (type === "click") clickFn = fn; },
    title: "",
  };
  globalThis.window = { AudioContext: FakeAudioContext };
  globalThis.document = { documentElement: root, getElementById: id => (id === "sound" ? soundBtn : null) };
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { userActivation: { hasBeenActive: true } } });
  globalThis.localStorage = { getItem: () => "on", setItem() {} };

  try {
    const sfx = await import("../src/ui/sfx.js?test=" + ++freshImports);
    sfx.setupSound({ defaultOn: true });
    for (let i = 0; i < 20; i++) {
      sfx.cue("tick");
      sfx.cue("click");
      sfx.tick(false);
      sfx.keySound(0.85, false);
      sfx.keySound(0.85, true, true);
    }
    // Each play of a noisy sound synthesizes its own buffer: 1 tick + 2 click
    // parts + 1 tick() + 2 keySounds = 6 per round, as on every play before caching.
    assert.equal(buffersCreated, 120);
    assert.equal(started.length, 120);
    assert.equal(new Set(started).size, 120);
    // Consecutive plays of the same sound must not repeat the same noise.
    const ticks = started.filter((_, i) => i % 6 === 3).map(b => b.getChannelData(0));
    const keys = started.filter((_, i) => i % 6 === 4).map(b => b.getChannelData(0));
    for (const plays of [ticks, keys]) {
      assert.equal(plays[0].length, plays[1].length);
      assert.notDeepEqual(Array.from(plays[0]), Array.from(plays[1]));
    }

    // Toggle off and on repeatedly -> powerChime caches both directions (2 buffers)
    const beforeChimes = buffersCreated;
    for (let i = 0; i < 5; i++) { clickFn(); clickFn(); }
    assert.equal(buffersCreated - beforeChimes, 2);

    // Closing the context must synthesize cleanly for the replacement context
    sfx.getAudioContext().state = "closed";
    const beforeNewCtx = buffersCreated;
    sfx.cue("tick");
    assert.equal(buffersCreated - beforeNewCtx, 1);
  } finally {
    globalThis.window = prevWin;
    globalThis.document = prevDoc;
    if (prevNav) Object.defineProperty(globalThis, "navigator", prevNav);
    globalThis.localStorage = prevStorage;
  }
});

test("tab-audio trim matches reference audible slice on all edge cases", () => {
  const prevDoc = globalThis.document;
  const fakeEl = () => ({
    className: "",
    set innerHTML(_) {},
    after() {},
    querySelector() { return { disabled: false, hidden: false, open: false, removeAttribute() {} }; },
  });
  globalThis.document = { createElement: fakeEl };
  try {
    const tab = mountTabAudio({ form: {}, importer: fakeEl(), canStart: () => true, lock() {}, ready() {}, announce() {}, videoUrl: id => id });
    const refTrim = (samples, rate) => {
      const audible = x => Math.abs(x) > 0.0005;
      const first = samples.findIndex(audible);
      if (first === -1) return null;
      const last = samples.findLastIndex(audible);
      const pad = Math.round(0.12 * rate);
      return samples.subarray(Math.max(0, first - pad), last + pad + 1);
    };

    const cases = [
      new Float32Array(0),
      new Float32Array(1000),
      (() => { const a = new Float32Array(2000); a[500] = 0.001; return a; })(),
      (() => { const a = new Float32Array(5000); a[1200] = -0.002; a[3400] = 0.01; return a; })(),
      (() => { const a = new Float32Array(500); a[0] = 0.5; a[499] = -0.5; return a; })(),
    ];
    for (const pcm of cases) {
      const got = tab.trim(pcm, 16000);
      const exp = refTrim(pcm, 16000);
      if (exp === null) assert.equal(got, null);
      else assert.deepEqual([...got], [...exp]);
    }
  } finally {
    globalThis.document = prevDoc;
  }
});
