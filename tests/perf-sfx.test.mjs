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
      sfx.tick(false);
      sfx.keySound(0.85, false);
      sfx.keySound(0.85, true, true);
    }
    // Each play of a noisy sound synthesizes its own buffer: a tick and 2 keys per round.
    assert.equal(buffersCreated, 60);
    assert.equal(started.length, 60);
    assert.equal(new Set(started).size, 60);
    // Consecutive plays of the same sound must not repeat the same noise.
    const ticks = started.filter((_, i) => i % 3 === 0).map(b => b.getChannelData(0));
    const keys = started.filter((_, i) => i % 3 === 1).map(b => b.getChannelData(0));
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
    sfx.tick();
    assert.equal(buffersCreated - beforeNewCtx, 1);
  } finally {
    globalThis.window = prevWin;
    globalThis.document = prevDoc;
    if (prevNav) Object.defineProperty(globalThis, "navigator", prevNav);
    globalThis.localStorage = prevStorage;
  }
});

test("a failed drawer output switch releases the silent context and falls back on the next gesture", async (t) => {
  const contexts = [];
  class Context {
    state = "running";
    constructor(options) {
      this.sinkId = options?.sinkId ?? "";
      contexts.push(this);
    }
    async setSinkId() { throw new Error("Output unavailable"); }
    async close() { this.state = "closed"; }
  }
  for (const [name, value] of Object.entries({
    window: { AudioContext: Context },
    navigator: { userActivation: { isActive: true } },
    document: { documentElement: { dataset: { sound: "on" } } },
  })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, name, original);
      else delete globalThis[name];
    });
  }
  const sfx = await import("../src/ui/sfx.js?test=" + ++freshImports);
  sfx.tick(true, () => true);
  assert.equal(sfx.getAudioContext(), null);
  assert.equal(contexts.length, 1);
  assert.equal(contexts[0].sinkId.type, "none");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(contexts[0].state, "closed");
  const next = sfx.getAudioContext(true);
  assert.equal(next.sinkId, "");
  assert.equal(sfx.getAudioContext(), next);
  assert.equal(contexts.length, 2);
});
