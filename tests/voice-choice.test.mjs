import test from "node:test";
import assert from "node:assert/strict";
import { createEngine, preferSmallVoice, recordVoiceSpeed } from "../src/tools/engine.js";
import { KOKORO_VOICES } from "../src/tools/kokoro-voices.js";
import { readable, voiceParts } from "../src/tools/voice-sentences.js";

// Voice model choice: when the engine picks WebGPU or the CPU voice, and how
// the stored speed history and GPU-failure cooldown steer that choice.
const voice = { text: "Hello.", voice: "af_heart" };
const historyKey = "tooldrawer:voice-speed-v1";
const DAY = 86400000;
const flush = () => new Promise(setImmediate);

function stub(t, globals) {
  for (const [name, descriptor] of Object.entries(globals)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, ...descriptor });
    t.after(() => old ? Object.defineProperty(globalThis, name, old) : delete globalThis[name]);
  }
}

function devices(t, respond, { requestAdapter = async () => ({ info: {} }) } = {}) {
  const workers = [], requests = [];
  let probes = 0;
  const gpu = { requestAdapter: () => { probes++; return requestAdapter(); } };
  class Worker {
    constructor() {
      workers.push(this);
      queueMicrotask(() => this.reply({ started: true }));
    }
    reply(data) { this.onmessage({ data }); }
    postMessage(data) {
      requests.push(data);
      respond(this, structuredClone(data));
    }
    terminate() { this.stopped = true; }
  }
  stub(t, { navigator: { value: { gpu } }, Worker: { value: Worker } });
  return { workers, requests, get probes() { return probes; } };
}

function memoryStorage(t, raw = null) {
  const storage = {
    raw,
    getItem(key) { return key === historyKey ? this.raw : null; },
    setItem(key, value) { if (key === historyKey) this.raw = String(value); },
    get history() { return JSON.parse(this.raw); },
  };
  stub(t, { localStorage: { value: storage } });
  return storage;
}

for (const [name, requestAdapter] of Object.entries({
  "no adapter": async () => null,
  "a software fallback adapter": async () => ({ info: { isFallbackAdapter: true } }),
  "a fallback flag on the adapter itself": async () => ({ isFallbackAdapter: true, info: {} }),
  "a rejected adapter request": async () => { throw new Error("GPU process lost"); },
  "a synchronously blocked adapter request": () => { throw new TypeError("WebGPU blocked"); },
})) {
  test("voice uses the CPU model for " + name, async t => {
    const device = devices(t, (w, { gpu }) => w.reply({ result: gpu }), { requestAdapter });
    const engine = createEngine("voice");
    assert.equal(await engine.run(voice), false);
    assert.equal(engine.backend, "WASM");
    assert.equal(device.probes, 1);
  });
}

test("an adapter that answers after 1.5 seconds is ignored for the engine's lifetime", { timeout: 5000 }, async t => {
  let answer;
  const device = devices(t, (w, { gpu }) => w.reply({ result: gpu }),
    { requestAdapter: () => new Promise(resolve => { answer = resolve; }) });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const engine = createEngine("voice");
  let choice;
  const probe = engine.canAccelerate();
  probe.then(value => { choice = value; });
  t.mock.timers.tick(1499);
  await flush();
  assert.equal(choice, undefined);
  t.mock.timers.tick(1);
  assert.equal(await probe, false);
  answer({ info: {} });
  t.mock.timers.reset();
  assert.equal(await engine.run(voice), false);
  assert.equal(device.probes, 1);
});

test("a CPU choice skips the GPU probe until cleared, and each engine probes once", async t => {
  const device = devices(t, (w, { gpu }) => w.reply({ result: gpu }));
  const engine = createEngine("voice");
  engine.setSmallModel(true);
  assert.equal(await engine.run(voice), false);
  assert.equal(device.probes, 0);
  engine.setSmallModel(false);
  assert.equal(device.workers[0].stopped, true);
  assert.equal(await engine.run(voice), true);
  assert.equal(engine.backend, "WebGPU");
  engine.setSmallModel(false);
  assert.equal(await engine.run(voice), true);
  assert.equal(device.probes, 1);
  assert.deepEqual(device.requests.map(r => r.gpu), [false, true, true]);
  assert.equal(await createEngine("transcribe").run(new Float32Array(4)), false);
  assert.equal(device.probes, 1);
});

test("cancelling during the GPU probe starts no model and leaves the GPU choice intact", async t => {
  let answer;
  const device = devices(t, (w, { gpu }) => w.reply({ result: gpu }),
    { requestAdapter: () => new Promise(resolve => { answer = resolve; }) });
  const engine = createEngine("voice");
  const first = engine.run(voice);
  engine.cancel();
  answer({ info: {} });
  await assert.rejects(first, { name: "AbortError" });
  assert.equal(device.workers.length, 0);
  assert.equal(await engine.run(voice), true);
  assert.equal(device.probes, 1);
});

test("a GPU loading stall fails without downloading the CPU model", async t => {
  const device = devices(t, () => {});
  const engine = createEngine("voice", { stallMs: 20 });
  const phases = [];
  await assert.rejects(engine.run(voice, event => phases.push(event.phase)), /loading stalled/);
  assert.deepEqual(device.requests.map(r => r.gpu), [true]);
  assert.equal(device.workers[0].stopped, true);
  assert.equal(engine.backend, "WebGPU");
  assert.ok(!phases.includes("fallback"));
});

test("a GPU processing stall after loading retries once on the CPU model", async t => {
  const device = devices(t, (w, { gpu }) => w.reply(gpu ? { progress: { phase: "ready" } } : { result: "cpu" }));
  const engine = createEngine("voice", { inferenceMs: 20 });
  const events = [];
  assert.equal(await engine.run(voice, event => events.push(event)), "cpu");
  assert.deepEqual(device.requests.map(r => r.gpu), [true, false]);
  assert.equal(device.workers[0].stopped, true);
  assert.equal(engine.backend, "WASM");
  assert.deepEqual(events.filter(e => e.phase === "fallback"), [{ phase: "fallback", gpu: false }]);
});

test("a GPU failure prefers the CPU voice for exactly one day, then speed history decides", t => {
  const storage = memoryStorage(t);
  let now = 1_700_000_000_000;
  t.mock.method(Date, "now", () => now);
  recordVoiceSpeed("small", 900, 3);
  recordVoiceSpeed("fast", 600, 3);
  assert.equal(preferSmallVoice(null), false);
  recordVoiceSpeed("fallback");
  assert.deepEqual(storage.history, { small: 300, fast: 200, retryAfter: now + DAY });
  now += DAY - 1;
  assert.equal(preferSmallVoice(null), true);
  recordVoiceSpeed("fallback");
  assert.equal(storage.history.retryAfter, now + DAY);
  now += DAY;
  assert.equal(preferSmallVoice(null), false);
});

test("CPU timings and unusable samples keep the cooldown, and a GPU timing ends it", t => {
  const storage = memoryStorage(t);
  recordVoiceSpeed("fallback");
  const { retryAfter } = storage.history;
  recordVoiceSpeed("small", 500, 2);
  for (const [ms, seconds] of [[0, 3], [-5, 3], [NaN, 3], [100, 0.5], [100, undefined]])
    recordVoiceSpeed("fast", ms, seconds);
  assert.deepEqual(storage.history, { retryAfter, small: 250 });
  assert.equal(preferSmallVoice(null), true);
  assert.equal(preferSmallVoice("fast"), false);
  recordVoiceSpeed("fast", 200, 1);
  assert.deepEqual(storage.history, { small: 250, fast: 200 });
  assert.equal(preferSmallVoice(null), false);
});

test("the CPU voice must be more than 15% faster to replace the GPU voice", t => {
  const storage = memoryStorage(t, JSON.stringify({ fast: 100, small: 85 }));
  assert.equal(preferSmallVoice(null), false);
  storage.raw = JSON.stringify({ fast: 100, small: 84 });
  assert.equal(preferSmallVoice(null), true);
  storage.raw = JSON.stringify({ small: 1 });
  assert.equal(preferSmallVoice(null), false);
});

test("a corrupt speed history allows the GPU and is replaced by the next cooldown", t => {
  const storage = memoryStorage(t, "{not json");
  assert.equal(preferSmallVoice(null), false);
  recordVoiceSpeed("fallback");
  assert.ok(storage.history.retryAfter > Date.now());
  assert.equal(preferSmallVoice(null), true);
});

for (const [name, descriptor] of Object.entries({
  "blocked storage access": { get() { throw new DOMException("Denied", "SecurityError"); } },
  "throwing storage calls": { value: {
    getItem() { throw new DOMException("Denied", "SecurityError"); },
    setItem() { throw new DOMException("Full", "QuotaExceededError"); },
  } },
  "missing storage": { value: undefined },
})) {
  test(name + ": voice choice never throws and keeps no cooldown", t => {
    stub(t, { localStorage: descriptor });
    recordVoiceSpeed("small", 300, 2);
    recordVoiceSpeed("fallback");
    assert.equal(preferSmallVoice(null), false);
    assert.equal(preferSmallVoice("small"), true);
  });
}

// The embedded speech frame chooses its own model from the same history and cache.
let frames = 0;
async function frameRun(t, { history, cached = [], input = voice, hash = "#proof" }) {
  const device = devices(t, (w, { gpu }) => w.reply({ result: { gpu } }));
  if (history) memoryStorage(t, JSON.stringify(history));
  else memoryStorage(t);
  const root = "https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main/onnx/";
  const parent = {};
  let listener;
  stub(t, {
    self: { value: {} }, top: { value: {} }, parent: { value: parent }, location: { value: { hash } },
    addEventListener: { value: (type, handler) => { listener = handler; } },
    removeEventListener: { value: () => { listener = null; } },
    caches: { value: { open: async () => ({ keys: async () => cached.map(file => ({ url: root + file })) }) } },
  });
  await import("../src/ui/voice-engine.js?frame=" + ++frames);
  let done;
  const reply = new Promise(resolve => { done = resolve; });
  const port = { postMessage(message) { if ("result" in message || "error" in message) done(message); } };
  listener({ source: parent, data: "tooldrawer-voice-v1", ports: [port] });
  port.onmessage({ data: { kind: "voice", input } });
  return { device, reply: await reply };
}

test("the speech frame honors an active GPU cooldown without probing the GPU", async t => {
  const { device, reply } = await frameRun(t, { history: { fast: 100, retryAfter: Date.now() + DAY } });
  assert.deepEqual(reply, { result: { gpu: false } });
  assert.equal(device.probes, 0);
});

test("the speech frame reuses cached CPU weights instead of the GPU download", async t => {
  const { device, reply } = await frameRun(t, { cached: ["model_quantized.onnx"] });
  assert.deepEqual(reply, { result: { gpu: false } });
  assert.equal(device.probes, 0);
});

test("the speech frame returns to the GPU after the cooldown expires", async t => {
  const { device, reply } = await frameRun(t, {
    history: { retryAfter: Date.now() - 1 }, cached: ["model_quantized.onnx", "model.onnx"],
  });
  assert.deepEqual(reply, { result: { gpu: true } });
  assert.equal(device.probes, 1);
});

for (const [name, options, gpu] of [
  ["short draft in fresh opaque chat", {}, false],
  ["short draft with full weights cached", {cached:["model.onnx"]}, true],
  ["short draft in a regular frame", {hash:""}, true],
  ["long article in fresh opaque chat", {input:{prepare:true}}, true],
]) test("voice download choice for " + name, async t => {
  const {reply} = await frameRun(t, {input:{prepare:true, short:true}, ...options});
  assert.deepEqual(reply, {result:{gpu}});
});

test("the speech frame speaks every voice in the picker and answers for one it does not know", { timeout: 5000 }, async t => {
  for (const { id } of KOKORO_VOICES) {
    const { reply } = await frameRun(t, { input: { text: "Hello.", voice: id } });
    assert.ok(reply.result, id);
  }
  // Without an answer the person waits 90 seconds.
  const { device, reply } = await frameRun(t, { input: { text: "Hello.", voice: "af_river" } });
  assert.equal(reply.errorName, "VoiceSynthesisError");
  assert.equal(device.requests.length, 0);
});

test("the speech frame speaks a sentence that grew when its Greek letters became words", { timeout: 5000 }, async t => {
  const [sentence] = voiceParts("Say" + " ω".repeat(100));
  const { reply } = await frameRun(t, { input: { text: readable(sentence).text, voice: "af_heart" } });
  assert.ok(reply.result);
});

test("a buffered integrity download survives 60 seconds but still times out", async t => {
  t.mock.timers.enable({apis:["setTimeout"]});
  const device = devices(t, w => w.reply({progress:{phase:"buffered-download"}}));
  const engine = createEngine("voice");
  const failed = assert.rejects(engine.run({prepare:true}), /loading stalled/);
  await flush();
  t.mock.timers.tick(150000);
  assert.equal(device.workers.length, 1);
  assert.ok(!device.workers[0].stopped);
  t.mock.timers.tick(90000);
  await failed;
  assert.ok(device.workers[0].stopped);
});

test("in-card voice retries keep verified assets until clear, failure or idle expiry", async t => {
  t.mock.timers.enable({apis:["setTimeout"]});
  stub(t, {navigator:{value:{}}});
  const ports = [];
  const engine = createEngine("voice", {
    frame(signal, assets) {
      const port = {
        assets,
        postMessage() { assets.set("model", true); },
        terminate() { this.stopped = true; },
      };
      ports.push(port);
      return port;
    },
  });
  async function interrupt(reason = null) {
    const pending = assert.rejects(engine.run(voice), reason ? /bad model/ : {name:"AbortError"});
    await flush();
    const port = ports.at(-1);
    port.onmessage({data:{started:true}});
    if (reason) port.onmessage({data:{error:reason}});
    else engine.cancel();
    await pending;
    assert.ok(port.stopped);
    return port.assets;
  }
  const initial = await interrupt();
  t.mock.timers.tick(59999);
  assert.equal(await interrupt(), initial);
  t.mock.timers.tick(60000);
  const fresh = await interrupt();
  assert.notEqual(fresh, initial);
  engine.clear();
  const cleared = await interrupt("bad model");
  assert.notEqual(cleared, fresh);
  assert.notEqual(await interrupt(), cleared);
  engine.clear();
});

test("invalid saved timing fields cannot break voice selection or recording", t => {
  const storage = memoryStorage(t, JSON.stringify({
    small: 100, fast: { toString: null }, retryAfter: "9999999999999", extra: "canary",
  }));
  assert.equal(preferSmallVoice(null), false);
  recordVoiceSpeed("fast", 600, 3);
  assert.deepEqual(storage.history, { small: 100, fast: 200 });
  assert.equal(preferSmallVoice(null), true);
});
