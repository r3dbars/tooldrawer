import test from "node:test";
import assert from "node:assert/strict";
// A fresh module instance per import, numbered so runs repeat exactly.
let freshImports = 0;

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
