import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { createEngine as makeEngine, onlySmallVoiceCached, preferSmallVoice, recordVoiceSpeed, modelError } from "../src/tools/engine.js";
import { splitSentences } from "../src/tools/voice.js";

// An engine waits a minute after its last run before it drops the model. Clear it, or this file lives that long.
const engines = [];
const createEngine = (...args) => { const engine = makeEngine(...args); engines.push(engine); return engine; };
afterEach(() => { for (const engine of engines.splice(0)) engine.clear(); });

const voice = { text: "Hello.", voice: "af_heart" };
function harness(t, respond, device = {}) {
  const workers = [], requests = [];
  const adapter = { features: new Set(["shader-f16"]), info: {} };
  const nav = { gpu: { requestAdapter: async () => adapter }, ...device };
  class Worker {
    constructor() {
      workers.push(this);
      queueMicrotask(() => this.reply({ started: true }));
    }
    reply(data) { this.onmessage({ data }); }
    postMessage(data, transfer) {
      requests.push(data);
      respond(this, structuredClone(data, { transfer }));
    }
    terminate() { this.stopped = true; }
  }
  for (const [name, value] of Object.entries({ navigator: nav, Worker })) {
    const old = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() => old ? Object.defineProperty(globalThis, name, old) : delete globalThis[name]);
  }
  return { workers, requests };
}

for (const ready of [false, true]) {
  test((ready ? "inference" : "model loading") + " timeout terminates the worker and permits a clean retry", async t => {
    const { workers } = harness(t, w => {
      if (workers.length > 1) w.reply({ result: { text: "ok" } });
      else if (ready) w.reply({ progress: { phase: "ready" } });
    });
    const engine = createEngine("transcribe", { stallMs: 20, inferenceMs: 20 });
    await assert.rejects(engine.run(new Float32Array(8)), ready ? /Processing stalled/ : /loading stalled/);
    assert.equal(workers[0].stopped, true);
    assert.equal(engine.ready, false);
    assert.deepEqual(await engine.run(new Float32Array(8)), { text: "ok" });
  });
}

test("cancel stops GPU work, ignores late answers and leaves retry on GPU", async t => {
  const engine = createEngine("voice");
  const { workers, requests } = harness(t, w => {
    if (workers.length === 1) engine.cancel();
    else {
      workers[0].reply({ result: "stale" });
      w.reply({ result: "fresh" });
    }
  });
  await assert.rejects(engine.run(voice), { name: "AbortError" });
  assert.equal(workers[0].stopped, true);
  assert.equal(await engine.run(voice), "fresh");
  assert.deepEqual(requests.map(r => r.gpu), [true, true]);
});

test("invalid GPU output retries once and keeps a working CPU model", async t => {
  const { requests, workers } = harness(t, (w, { gpu }) =>
    w.reply(gpu ? { error: "Invalid voice output" } : { result: "ok" }));
  const engine = createEngine("voice");
  assert.equal(await engine.run(voice), "ok");
  assert.equal(await engine.run(voice), "ok");
  assert.equal(workers.length, 2);
  assert.deepEqual(requests.map(r => r.gpu), [true, false, false]);
});

test("a network error retries the same download once and never starts a CPU download", async t => {
  const { requests } = harness(t, w => w.reply({ error: "Failed to fetch" }));
  const engine = createEngine("voice");
  await assert.rejects(engine.run(voice), /fetch/);
  assert.deepEqual(requests.map(r => r.gpu), [true, true]);
  assert.equal(engine.backend, "WebGPU");
});

// STAGE_BY_CODE decides the second try. The last cause reaches it as Phonon sends it.
for (const [cause, failure] of Object.entries({
  "a lost connection": { error: "Failed to fetch", errorName: "TypeError", errorStage: "model_fetch" },
  "a reset connection": { error: "The network connection was lost.", errorName: "TypeError", errorStage: "model_fetch" },
  "a file that ends early": { error: "Incomplete model download", errorCode: "truncated", errorStage: "model_verify" },
})) {
  test("a first download stopped by " + cause + " starts a second worker", async t => {
    const { workers } = harness(t, w => w.reply(workers.length === 1 ? failure : { result: "ok" }));
    assert.equal(await createEngine("voice").run(voice), "ok");
    assert.equal(workers.length, 2);
  });
}

// iPhone WebKit words a dropped download after the network error, such as
// "cancelled". It is still a TypeError, so it is a download failure, not a model
// that stopped, and one more try of the same file usually works.
for (const gpu of [false, true]) {
  test("an iPhone download TypeError " + (gpu ? "on WebGPU" : "on the CPU") + " retries the same file once", async t => {
    const { requests } = harness(t, w => requests.length === 1
      ? w.reply({ error: "cancelled", errorName: "TypeError", errorStage: "model_fetch", errorAsset: "weights" })
      : w.reply({ result: "ok" }), gpu ? {} : { gpu: null });
    const engine = createEngine("voice");
    assert.equal(await engine.run(voice), "ok");
    assert.deepEqual(requests.map(r => r.gpu), [gpu, gpu]);
  });
}

test("a download TypeError that keeps failing asks the person to check the connection", async t => {
  const { requests } = harness(t, w =>
    w.reply({ error: "Could not connect to the server.", errorName: "TypeError", errorStage: "model_fetch" }), { gpu: null });
  await assert.rejects(createEngine("voice").run(voice), error => {
    assert.match(modelError(error), /Check your connection.*\(Code: fetch_failed\)$/);
    return true;
  });
  assert.equal(requests.length, 2);
});

for (const [label, device, message] of [
  ["a bug in our own code", {}, "undefined is not an object (evaluating 'a.b')"],
  ["an offline phone", { onLine: false }, "cancelled"],
]) {
  test("a download TypeError from " + label + " is not retried", async t => {
    const { requests } = harness(t, w =>
      w.reply({ error: message, errorName: "TypeError", errorStage: "model_fetch" }), { gpu: null, ...device });
    await assert.rejects(createEngine("voice").run(voice));
    assert.equal(requests.length, 1);
  });
}

test("Moonshine receives the original PCM and stays on WASM", async t => {
  const { requests } = harness(t, (w, { input }) => w.reply({ result: input[1] }));
  assert.equal(await createEngine("transcribe").run(new Float32Array([0, .5])), .5);
  assert.equal(requests[0].gpu, false);
});

// A chosen file or a recording starts the model load before its audio is
// ready. The job then continues that load instead of starting another.
for (const early of [false, true]) {
  test("a preload " + (early ? "that finished first" : "still loading") + " hands its progress to the job", async t => {
    let loaded;
    const { workers, requests } = harness(t, (w, { input }) => {
      if (!input.prepare) return w.reply({ result: { text: "hello", heard: [...input] } });
      loaded = () => {
        w.reply({ progress: { phase: "download", mb: 12 } });
        w.reply({ progress: { phase: "ready", load_ms: 40 } });
        w.reply({ result: {} });
      };
      if (early) loaded();
    });
    const engine = createEngine("transcribe");
    engine.preload();
    engine.preload();
    if (early) await new Promise(r => setTimeout(r, 5));
    else await new Promise(r => setTimeout(r, 5)).then(() => setTimeout(loaded, 5));
    const events = [];
    const pcm = new Float32Array([0, .5]);
    assert.deepEqual(await engine.run(pcm, e => events.push(e)), { text: "hello", heard: [0, .5] });
    assert.equal(workers.length, 1);
    assert.deepEqual(requests.map(r => !!r.input.prepare), [true, false]);
    assert.deepEqual(events.filter(e => e.phase === "ready").map(e => e.load_ms), [40]);
    if (!early) assert.ok(events.some(e => e.phase === "download"));
  });
}

test("choosing a recording during a stalled download keeps the last byte count visible", async t => {
  const progress = { phase: "download", transfer: { loaded: 512, total: 1024 } };
  const { requests, workers } = harness(t, (w, { input }) => {
    if (input.prepare) w.reply({ progress });
    else w.reply({ result: { text: "hello" } });
  });
  const engine = createEngine("transcribe");
  await new Promise(resolve => engine.preload(true, resolve, { background: true }));
  engine.preload();
  const events = [];
  const job = engine.run(new Float32Array(4), e => events.push(e));
  const initial = events.slice();
  workers[0].reply({ progress: { phase: "ready" } });
  workers[0].reply({ result: {} });
  assert.deepEqual(await job, { text: "hello" });
  assert.deepEqual(initial, [progress]);
  assert.deepEqual(events.map(e => e.phase), ["download", "ready"]);
  assert.deepEqual(requests.map(r => !!r.input.prepare), [true, false]);
});

for (const joined of [false, true]) {
  test(`a background load failure is recoverable only before the file joins (joined=${joined})`, async t => {
    const reports = [];
    const { requests } = harness(t, w => w.reply({ error: "Failed to fetch" }));
    const engine = createEngine("transcribe", { relay: note => reports.push(note) });
    const preparation = engine.preload(true, undefined, { background: true });
    if (!joined) await preparation;
    engine.preload();
    await assert.rejects(engine.run(new Float32Array(4)), /fetch/);
    assert.equal(requests.length, joined ? 1 : 2);
    const errors = reports.filter(note => note.kind === "error");
    assert.deepEqual(errors.map(note => !!note.fields.fallback), joined ? [false] : [true, false]);
  });
}

test("a failed preload is the job's failure, without a second download", async t => {
  const { requests } = harness(t, w => w.reply({ error: "Failed to fetch" }));
  const engine = createEngine("transcribe");
  engine.preload();
  await assert.rejects(engine.run(new Float32Array(4)), /fetch/);
  assert.equal(requests.length, 1);
});

const damaged = { error: "Saved model was damaged", errorCode: "hash_mismatch", errorCacheRemoved: true };

test("a cold Moonshine repair preserves the original audio for the new worker", async t => {
  const { workers } = harness(t, (w, { input }) =>
    w.reply(workers.length === 1 ? damaged : { result: [...input] }));
  const engine = createEngine("transcribe");
  assert.deepEqual(await engine.run(new Float32Array([0, .5])), [0, .5]);
  assert.equal(workers.length, 2);
  assert.equal(workers[0].stopped, true);
});

test("cancelling as a repair starts never sends the recording to a second worker", async t => {
  const { requests } = harness(t, w => w.reply(damaged));
  const engine = createEngine("transcribe");
  let loads = 0;
  await assert.rejects(engine.run(new Float32Array(4), event => {
    if (event.phase === "loading" && ++loads === 2) engine.cancel();
  }), { name: "AbortError" });
  assert.equal(requests.length, 1);
});

for (const [reason, error, online, attempts] of [
  ["repeat damage", damaged, true, 2],
  ["fresh download mismatch", { ...damaged, errorCacheRemoved: false }, true, 1],
  ["offline", damaged, false, 1],
]) {
  test("Moonshine limits automatic preload repair: " + reason, async t => {
    const { requests } = harness(t, w => w.reply(error), { onLine: online });
    const engine = createEngine("transcribe");
    engine.preload();
    await assert.rejects(engine.run(new Float32Array(4)), e => {
      assert.match(modelError(e), online ? /damaged/ : /Reconnect/);
      return true;
    });
    assert.equal(requests.length, attempts);
  });
}

test("a saved-only warm-up can remove damage but cannot download a replacement", async t => {
  const { requests } = harness(t, w => w.reply(damaged));
  await savedModel(t, "moonshine-tiny-ONNX");
  const engine = createEngine("transcribe");
  assert.equal(await engine.warm(), false);
  assert.deepEqual(requests.map(r => r.input), [null]);
});

test("cancelling a preload stops its worker and the next job loads again", async t => {
  const { workers, requests } = harness(t, (w, { input }) => {
    if (workers.length > 1) w.reply({ result: { text: "fresh", samples: input.length } });
  });
  const engine = createEngine("transcribe");
  engine.preload();
  await new Promise(r => setTimeout(r, 5));
  engine.cancel();
  assert.equal(workers[0].stopped, true);
  assert.deepEqual(await engine.run(new Float32Array(4)), { text: "fresh", samples: 4 });
  assert.equal(requests.length, 2);
});

// Opening Speech to Text or Text to Speech reads a saved model into memory.
async function savedModel(t, name) {
  const { models } = await import("../src/tools/model-manifest.js"), before = globalThis.caches;
  const urls = Object.keys(models[name].files).map(file => ({ url: `https://huggingface.co/onnx-community/${name}/resolve/main/${file}` }));
  globalThis.caches = { open: async () => ({ keys: async () => urls }) };
  globalThis.document = { hidden: false };
  t.after(() => { globalThis.caches = before; delete globalThis.document; delete globalThis.__SITE_BUILD__; });
}
for (const site of [false, true]) {
  test("a saved model read on open " + (site ? "stays while a website tool is open" : "leaves a chat after a minute"), async t => {
    const { workers } = harness(t, w => w.reply({ result: {} }));
    await savedModel(t, "moonshine-tiny-ONNX");
    if (site) globalThis.__SITE_BUILD__ = true;
    const engine = createEngine("transcribe");
    t.mock.timers.enable({ apis: ["setTimeout"] });
    assert.equal(await engine.warm(), true);
    t.mock.timers.tick(61_000);
    assert.deepEqual([engine.ready, !!workers[0].stopped], [site, !site]);
    engine.clear();
  });
}

test("reading a saved model says whether it started, and says nothing when it did not try", async t => {
  harness(t, w => w.reply({ error: "Could not start", errorStage: "model_session" }));
  const engine = createEngine("transcribe");
  await savedModel(t, "moonshine-tiny-ONNX");
  assert.equal(await engine.warm(), false);
  navigator.connection = { saveData: true };
  assert.equal(await engine.warm(), undefined);
});

for (const device of [{ gpu: null }, { connection: { saveData: true } }, { userAgent: "Android" },
  { platform: "MacIntel", maxTouchPoints: 5 }, { deviceMemory: 4 },
  { platform: "Linux x86_64", userAgent: "Mozilla/5.0 (X11; Linux x86_64)" }, { platform: "Linux aarch64" }]) {
  test("smaller model for " + JSON.stringify(device), async t => {
    harness(t, (w, { gpu }) => w.reply({ result: gpu }), device);
    assert.equal(await createEngine("voice").run(voice), false);
  });
}

test("split long text without truncating words or splitting surrogate pairs", () => {
  const text = "This is a long line ".repeat(50).trim();
  const parts = splitSentences(text);
  assert.ok(parts.every(s => s.length <= 220));
  assert.equal(parts.join(" "), text);
  const token = "x".repeat(219) + "𐐀" + "a".repeat(400);
  assert.equal(splitSentences(token).join(""), token);
  assert.ok(splitSentences(token).every(s => s.isWellFormed()));
  assert.deepEqual(splitSentences("One. Two! Three?"), ["One.", "Two!", "Three?"]);
});

test("automatic voice selection learns from real-time rates and backs off after GPU failure", t => {
  const old = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  let value;
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: () => value, setItem: (_, data) => { value = data; },
  } });
  t.after(() => {
    if (old) Object.defineProperty(globalThis, "localStorage", old);
    else delete globalThis.localStorage;
  });
  assert.equal(preferSmallVoice(null), false);
  recordVoiceSpeed("small", 400, 2);
  assert.equal(preferSmallVoice(null), false);
  recordVoiceSpeed("fast", 1200, 3);
  assert.equal(preferSmallVoice(null), true);
  assert.equal(preferSmallVoice("fast"), false);
  recordVoiceSpeed("fast", 100, 4);
  recordVoiceSpeed("fast", 100, 4);
  assert.equal(preferSmallVoice(null), false);
  recordVoiceSpeed("fallback");
  assert.equal(preferSmallVoice(null), true);
  assert.equal(preferSmallVoice("fast"), false);
  recordVoiceSpeed("fast", 200, 4);
  assert.equal(preferSmallVoice(null), false);
  assert.equal(preferSmallVoice("small"), true);
  assert.deepEqual(Object.keys(JSON.parse(value)).sort(), ["fast", "small"]);
});

test("a voice file outage preserves a loaded model and never starts a CPU download", async t => {
  const { workers, requests } = harness(t, w => {
    if (requests.length === 1) {
      w.reply({ progress: { phase: "ready" } });
      w.reply({ error: "Service unavailable error occurred while trying to load file" });
    } else w.reply({ result: "ok" });
  });
  const engine = createEngine("voice");
  await assert.rejects(engine.run(voice), /unavailable/);
  assert.equal(engine.ready, true);
  assert.equal(await engine.run(voice), "ok");
  assert.equal(workers.length, 1);
  assert.deepEqual(requests.map(r => r.gpu), [true, true]);
});

test("spoken input preserves prices, links, abbreviations and quoted punctuation", () => {
  assert.deepEqual(splitSentences('It costs $3.50. Visit docs.example.com! "Hello?" Yes.'),
    ["It costs $3.50.", "Visit docs.example.com!", '"Hello?"', "Yes."]);
  assert.deepEqual(splitSentences("Mail a.b@example.org about v1.2.3."), ["Mail a.b@example.org about v1.2.3."]);
});

test("storage errors survive worker serialization without an unnecessary CPU retry", async t => {
  const { requests } = harness(t, worker => worker.reply({ errorName: "QuotaExceededError", error: "Write failed" }));
  const engine = createEngine("voice");
  await assert.rejects(engine.run(voice), error => {
    assert.equal(error.name, "QuotaExceededError");
    assert.match(modelError(error), /Free up space/);
    return true;
  });
  assert.equal(requests.length, 1);
});

test("automatic voice can reuse the CPU model without fetching the GPU version", async t => {
  const keys = [];
  const root = "https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main/onnx/";
  const previous = Object.getOwnPropertyDescriptor(globalThis, "caches");
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "caches", previous);
    else delete globalThis.caches;
  });
  Object.defineProperty(globalThis, "caches", { configurable: true, value: {
    open: async () => ({ keys: async () => keys }),
  } });
  assert.equal(await onlySmallVoiceCached(), false);
  keys.push({ url: root + "model_quantized.onnx" });
  assert.equal(await onlySmallVoiceCached(), true);
  keys.push({ url: root + "model.onnx" });
  assert.equal(await onlySmallVoiceCached(), false);
  Object.defineProperty(globalThis, "caches", { get() { throw Error("denied"); } });
  assert.equal(await onlySmallVoiceCached(), false);
});

test("iPhone voice trial requires opt-in and falls back to CPU after a failed GPU run", async t => {
  const { requests } = harness(t, (w, { gpu }) => w.reply(gpu ? { error: "Invalid voice output" } : { result: "cpu" }),
    { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X)" });
  assert.equal(await createEngine("voice").canAccelerate(), false);
  assert.equal(await createEngine("voice", { allowIPhoneGPU: true, frame: () => {} }).canAccelerate(), false);
  const engine = createEngine("voice", { allowIPhoneGPU: true });
  assert.equal(await engine.canAccelerate(), true);
  assert.equal(await engine.run(voice), "cpu");
  assert.equal(engine.backend, "WASM");
  assert.deepEqual(requests.map(r => r.gpu), [true, false]);
});

test("the iPhone trial respects memory and data limits and leaves Android unchanged", async t => {
  const nav = { userAgent: "iPhone", deviceMemory: 4 };
  harness(t, () => {}, nav);
  const probe = () => createEngine("voice", { allowIPhoneGPU: true }).canAccelerate();
  assert.equal(await probe(), false);
  delete navigator.deviceMemory;
  navigator.connection = { saveData: true };
  assert.equal(await probe(), false);
  navigator.connection = undefined;
  navigator.userAgent = "Android";
  assert.equal(await probe(), false);
});

test("leaving a tool drops or holds the warm model by whether the tab is hidden", async t => {
  const withDocument = (st, hidden) => {
    const previous = Object.getOwnPropertyDescriptor(globalThis, "document");
    Object.defineProperty(globalThis, "document", { configurable: true, value: { hidden } });
    st.after(() => previous ? Object.defineProperty(globalThis, "document", previous) : delete globalThis.document);
  };
  await t.test("a hidden tab drops the model at once", async t => {
    const { workers } = harness(t, w => w.reply({ result: "ok" }));
    withDocument(t, true);
    const engine = createEngine("voice");
    assert.equal(await engine.run(voice), "ok");
    assert.equal(!!workers[0].stopped, false);
    engine.deactivate();
    assert.equal(workers[0].stopped, true);
    assert.equal(engine.ready, false);
  });
  await t.test("a visible tool keeps the model until it is cleared", async t => {
    const { workers } = harness(t, w => w.reply({ result: "ok" }));
    withDocument(t, false);
    const engine = createEngine("voice");
    assert.equal(await engine.run(voice), "ok");
    engine.deactivate();
    assert.equal(!!workers[0].stopped, false);
    assert.equal(engine.ready, true);
  });
});
