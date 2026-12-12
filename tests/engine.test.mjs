import test from "node:test";
import assert from "node:assert/strict";
import { createEngine, preferSmallVoice, modelError } from "../src/tools/engine.js";
import { splitSentences } from "../src/tools/voice.js";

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

test("a network error does not start a second model download", async t => {
  const { requests } = harness(t, w => w.reply({ error: "Failed to fetch" }));
  const engine = createEngine("voice");
  await assert.rejects(engine.run(voice), /fetch/);
  assert.equal(requests.length, 1);
  assert.equal(engine.backend, "WebGPU");
});

test("Moonshine receives the original PCM and stays on WASM", async t => {
  const { requests } = harness(t, (w, { input }) => w.reply({ result: input[1] }));
  assert.equal(await createEngine("transcribe").run(new Float32Array([0, .5])), .5);
  assert.equal(requests[0].gpu, false);
});

for (const device of [{ gpu: null }, { connection: { saveData: true } }, { userAgent: "Android" },
  { platform: "MacIntel", maxTouchPoints: 5 }, { deviceMemory: 4 }]) {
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

test("prefer cached weights or a smaller initial download unless explicitly overridden", async t => {
  harness(t, () => {}, { connection: { downlink: 2 } });
  const cache = (...files) => ({
    open: async () => ({ keys: async () => files.map(file => ({
      url: "https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main/onnx/" + file,
    })) }),
  });
  assert.equal(await preferSmallVoice(null, cache()), true);
  assert.equal(await preferSmallVoice(null, cache("model.onnx")), false);
  assert.equal(await preferSmallVoice("small", cache("model.onnx")), true);
  assert.equal(await preferSmallVoice("fast", cache()), false);
  navigator.connection.downlink = 10;
  assert.equal(await preferSmallVoice(null, cache()), true);
  assert.equal(await preferSmallVoice(null, cache("model_quantized.onnx")), true);
  assert.equal(await preferSmallVoice(null, cache("model_fp16.onnx")), true);
  assert.equal(await preferSmallVoice(null, { open() { throw new Error("blocked"); } }), true);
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
