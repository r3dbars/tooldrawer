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
  setGlobals(t, {
    window: { AudioContext: Context },
    navigator: { userActivation: { isActive: true } },
    document: { documentElement: { dataset: { sound: "on" } } },
  });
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

function setGlobals(t, globals) {
  for (const [name, value] of Object.entries(globals)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, name, original);
      else delete globalThis[name];
    });
  }
}

function soundPage(t, { site = true } = {}) {
  const handlers = {}, attributes = {}, dataset = {};
  const button = {
    setAttribute(name, value) { attributes[name] = value; },
    addEventListener(type, fn) { handlers[type] = fn; },
  };
  const page = { saved: "on", handlers, attributes, dataset, button, contexts: 0 };
  const listen = (type, fn) => { handlers[type] = fn; };
  setGlobals(t, {
    __SITE_BUILD__: site ? true : undefined,
    window: { addEventListener: listen, AudioContext: class {
      constructor() { page.contexts++; throw Error("No audio output"); }
    } },
    document: {
      documentElement: { dataset }, getElementById: () => button, addEventListener: listen,
      querySelector: selector => selector === ".app.recording" && page.recording,
    },
    addEventListener: listen,
    localStorage: {
      getItem() { if (page.unreadable) throw Error("Blocked"); return page.saved; },
      setItem(_, value) { if (page.readOnly) throw Error("Full"); page.saved = value; },
    },
  });
  return page;
}

test("a session mute survives back navigation with read-only storage, then follows another tab silently", async t => {
  const page = soundPage(t);
  page.readOnly = true;
  const sfx = await import("../src/ui/sfx.js?test=" + ++freshImports);
  sfx.setupSound({ defaultOn: true });
  page.handlers.click();
  assert.equal(page.saved, "on");
  page.handlers.pageshow({ persisted: true });
  assert.equal(page.dataset.sound, "off");
  assert.equal(page.attributes["aria-pressed"], "false");
  assert.equal(page.button.title, "Turn on sound effects");
  const before = page.contexts;
  sfx.tick();
  sfx.keySound();
  page.handlers.storage({ key: "unrelated" });
  assert.equal(page.dataset.sound, "off");
  page.saved = "1";
  page.handlers.storage({ key: "td-sound" });
  assert.equal(page.dataset.sound, "on");
  page.saved = "0";
  page.handlers.pageshow({ persisted: true });
  page.unreadable = true;
  page.handlers.pageshow({ persisted: true });
  assert.equal(page.dataset.sound, "off");
  assert.equal(page.contexts, before);
});

test("the embedded speaker and drawer stay quiet during a microphone take", async t => {
  const page = soundPage(t, { site: false });
  const sfx = await import("../src/ui/sfx.js?test=" + ++freshImports);
  sfx.setupSound();
  page.recording = true;
  sfx.tick();
  page.handlers.click();
  assert.equal(page.saved, "off");
  page.handlers.click();
  assert.equal(page.saved, "on");
  assert.equal(page.contexts, 0);
  page.recording = false;
  document.hidden = true;
  sfx.tick();
  assert.equal(page.contexts, 0);
  document.hidden = false;
  sfx.tick();
  assert.equal(page.contexts, 1);
});

test("Record cannot leave a key sound playing into a fast microphone start", async t => {
  const page = soundPage(t);
  const { setupTapeKeys } = await import("../src/ui/tape-keys.js");
  page.dataset.sound = "on";
  setupTapeKeys();
  const target = {
    dataset: { key: "record" }, hasAttribute: name => name === "data-key",
    closest: selector => selector === ".recording" ? null : target,
    setAttribute() {}, removeAttribute() {}, contains: node => node === target,
  };
  document.elementFromPoint = () => target;
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const pointerType of ["mouse", "touch"]) {
    page.handlers.pointerdown({ button: 0, pointerType, pointerId: 1, target });
    page.handlers.pointerup({ pointerId: 1 });
    t.mock.timers.tick(200);
  }
  assert.equal(page.contexts, 0);
  target.dataset.key = "file";
  page.handlers.pointerdown({ button: 0, pointerId: 2, target });
  page.handlers.pointercancel({ pointerId: 2 });
  assert.equal(page.contexts, 1);
});

test("a failed confirmation sound cannot block the speaker switch", async t => {
  const page = soundPage(t);
  window.AudioContext = class {
    state = "running";
    sampleRate = 48000;
    createBuffer() { throw Error("No buffer available"); }
  };
  const sfx = await import("../src/ui/sfx.js?test=" + ++freshImports);
  sfx.setupSound();
  for (const state of ["off", "on"]) {
    page.handlers.click();
    assert.equal(page.dataset.sound, state);
    assert.equal(page.saved, state);
  }
});

test("muting in another tab fades a playing key without starting a confirmation", async t => {
  const page = soundPage(t);
  const events = [];
  window.AudioContext = class {
    state = "running";
    currentTime = 1;
    sampleRate = 8000;
    createBuffer(_, size) { return { getChannelData: () => new Float32Array(size) }; }
    createGain() { return { connect() {}, gain: { setTargetAtTime(value) { events.push(["gain", value]); } } }; }
    createBufferSource() {
      return {
        connect: target => target,
        start() { events.push("start"); },
        stop() { events.push("stop"); },
      };
    }
  };
  const sfx = await import("../src/ui/sfx.js?test=" + ++freshImports);
  sfx.setupSound();
  sfx.keySound();
  page.saved = "off";
  page.handlers.storage({ key: "td-sound" });
  sfx.keySound();
  assert.deepEqual(events, ["start", ["gain", 0], "stop"]);
});
