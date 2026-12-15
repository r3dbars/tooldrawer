import test from "node:test";
import assert from "node:assert/strict";
import { camera, tilePose, tilePoseInto, createDrawer } from "../src/ui/intro-drawer.js";
import { closePose, projectTargets, restingDrawer } from "../src/ui/drawer-layers.js";
import { syncBars } from "../src/ui/tour-clip.js";
import { pageTimeline } from "../src/ui/scroll-motion.js";
import { mountTabAudio } from "../src/ui/tab-audio.js";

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

test("tilePoseInto matches tilePose across all tiles and timestamps", () => {
  const { ca, sa, cp, sp, project } = camera(restingDrawer.angle);
  const sasp = sa * sp, casp = ca * sp;
  const out = { u: 0, v: 0, side: 0, lift: 0, tilt: 0 };
  for (const i of [-1, 0, 1]) {
    for (const time of [0, 455, 700, 1100, 1440, 1550, 1690, 1900, 2200]) {
      for (const pullZ of [-68, -34, 0]) {
        const expected = tilePose(i, time, pullZ, project);
        tilePoseInto(out, i, time, pullZ, ca, sa, cp, sasp, casp);
        assert.ok(Math.abs(out.u - expected.u) < 1e-12);
        assert.ok(Math.abs(out.v - expected.v) < 1e-12);
        assert.equal(out.side, expected.side);
        assert.equal(out.lift, expected.lift);
        assert.equal(out.tilt, expected.tilt);
      }
    }
  }
});

test("projectTargets matches canvas DOMMatrix target projection to floating-point precision", () => {
  const width = 260;
  const { ctx } = mockCanvasCtx(width);
  const pixels = Math.ceil(width * 2);
  ctx.canvas.width = ctx.canvas.height = pixels;
  ctx.setTransform(pixels / 840, 0, 0, pixels / 840, pixels / 2, pixels / 2);
  const pxScale = width / pixels;
  const { ca, sa, sp, cp, project } = camera(restingDrawer.angle);

  for (const progress of [0, 0.15, 0.3, 0.5, 0.75, 1]) {
    const { time, open } = closePose(progress);
    const z = -68 * open;
    const expected = new Map();
    const recordRef = (index, x, y, w, h) => {
      const m = ctx.getTransform();
      const pt = m.transformPoint({ x, y });
      expected.set(index, [
        pt.x * pxScale - 22,
        pt.y * pxScale - 22,
        Math.atan2(m.b, m.a),
        Math.max(1, w * Math.hypot(m.a, m.b) * pxScale / 44),
        Math.max(1, h * Math.hypot(m.c, m.d) * pxScale / 44),
      ]);
    };
    ctx.save();
    ctx.scale(restingDrawer.size, restingDrawer.size);
    for (const i of [-1, 1, 0]) {
      const { u, v, tilt, side, lift } = tilePose(i, time, z, project);
      if (lift <= 0.6) continue;
      ctx.save();
      ctx.translate(u, v);
      ctx.rotate(tilt);
      ctx.scale(side / 40, side / 40);
      recordRef(i + 1, 0, -19, 40, 38);
      ctx.restore();
    }
    const [hx, hy] = project(0, 19.35, z - 5);
    ctx.transform(ca, sa * sp, 0, cp, hx, hy);
    recordRef(3, 0, 0, 44, 17);
    ctx.restore();

    const actual = new Map();
    projectTargets(width, (idx, tx, ty, angle, sx, sy) => {
      actual.set(idx, [tx, ty, angle, sx, sy]);
    }, time, open);

    assert.deepEqual([...actual.keys()].sort(), [...expected.keys()].sort());
    for (const [idx, refVals] of expected) {
      const got = actual.get(idx);
      for (let k = 0; k < 5; k++) {
        assert.ok(Math.abs(got[k] - refVals[k]) < 1e-11, `prog=${progress} idx=${idx} dim=${k}: ${got[k]} vs ${refVals[k]}`);
      }
    }
  }
});

test("createDrawer reuses gradients and clips once per frame during resting animation", () => {
  const prevDpr = globalThis.devicePixelRatio;
  const prevPath = globalThis.Path2D;
  let path2dCount = 0;
  globalThis.devicePixelRatio = 2;
  globalThis.Path2D = class { constructor(d) { path2dCount++; this.d = d; } };
  try {
    const { ctx, stats } = mockCanvasCtx(260);
    const draw = createDrawer(ctx, 260, { fit: true });
    const effects = [{ lift: 1, pulse: 0.2 }, { lift: 0, pulse: 0 }, { lift: 2, pulse: 0.5 }, { lift: 0, pulse: 0 }];
    // Warm first frame populates flat/solid/wall caches
    draw({ ...restingDrawer, open: 1, time: 1440, effects });
    stats.gradients = 0;
    stats.clips = 0;
    for (let f = 0; f < 50; f++) {
      effects[0].pulse = f / 50;
      draw({ ...restingDrawer, open: 1, time: 1440, effects });
    }
    assert.equal(stats.gradients, 0, "Resting hover/tap frames must allocate zero new gradients");
    // 1 cabinet highlight clip + 1 shared tile clip + 1 photo tile sky clip = 3 clips/frame (down from 5)
    assert.equal(stats.clips, 50 * 3);

    // Flat final frames reuse cached Path2D instances
    path2dCount = 0;
    for (let f = 0; f < 20; f++) {
      draw({ size: 1, angle: 0, open: 0, stem: 1, flat: 1, time: 3600, waveTime: 3600, compact: 0 });
    }
    assert.equal(path2dCount, 2, "Flat pose should construct Path2D once for body and handle");
  } finally {
    globalThis.devicePixelRatio = prevDpr;
    globalThis.Path2D = prevPath;
  }
});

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
    const sfx = await import("../src/ui/sfx.js?test=" + Math.random());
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
