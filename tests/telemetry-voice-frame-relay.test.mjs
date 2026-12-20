import test from "node:test";
import assert from "node:assert/strict";
import { createEngine } from "../src/tools/engine.js";
import { voiceFrame } from "../src/tools/voice-frame.js";
import { onDiagnostic } from "../src/ui/metrics.js";

// The speech frame (src/ui/voice-engine.js) bundles no reporting client. Its
// engine relays bounded notes over the frame's MessagePort, and the outer
// page's engine reports them. This wires the real frame entry, the real
// voiceFrame() bootstrap and two real engines through a real MessageChannel.
// Only the browser objects around them (iframe, document, Worker) are fakes.

const voice = { text: "Hello.", voice: "af_heart" };
let pages = 0;
const PRIVATE = /models\.example|private|kokoro-secret/;

function define(t, values) {
  for (const [name, value] of Object.entries(values)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
    t.after(() => old ? Object.defineProperty(globalThis, name, old) : delete globalThis[name]);
  }
}

// One page with a hidden speech frame. `respond(worker, request)` plays the
// frame's model worker.
async function page(t, respond, device = {}) {
  const parentWindow = {}, listeners = new Set(), workers = [];
  // Closing the outer port also closes the frame's end. Registered before the
  // globals so it runs while the fake document still exists.
  let outer;
  t.after(() => outer?.clear());
  class Worker {
    constructor() {
      workers.push(this);
      queueMicrotask(() => this.reply({ started: true }));
    }
    reply(data) { this.onmessage?.({ data }); }
    postMessage(data) { respond(this, data); }
    terminate() { this.stopped = true; }
  }
  const document = {
    createElement: () => ({}),
    addEventListener() {},
    removeEventListener() {},
    body: {
      // Loading the frame: deliver the bootstrap message to the frame entry.
      append(frame) {
        frame.remove = () => {};
        frame.contentWindow = {
          postMessage(data, origin, ports) {
            for (const listener of listeners) listener({ source: parentWindow, data, ports });
          },
        };
        setTimeout(() => frame.onload?.(), 0);
      },
    },
  };
  define(t, {
    navigator: { gpu: null, deviceMemory: 4, userAgent: "Mozilla/5.0", ...device },
    Worker, document, self: globalThis, top: {}, parent: parentWindow, location: { hash: "" },
    addEventListener: (type, fn) => { if (type === "message") listeners.add(fn); },
    removeEventListener: (type, fn) => { if (type === "message") listeners.delete(fn); },
  });
  // A fresh module instance per page, like a fresh frame document.
  await import("../src/ui/voice-engine.js?page=" + ++pages);
  outer = createEngine("voice", { frame: () => voiceFrame() });
  return { outer, workers };
}

function capture(t) {
  const entries = [];
  t.after(onDiagnostic(e => entries.push(e)));
  return {
    entries,
    loads: () => entries.filter(e => e.event === "model_load"),
    errors: () => entries.filter(e => e.event === "error"),
  };
}

test("a model download failure inside the speech frame reaches the outer page as one failed load and one error", async t => {
  const log = capture(t);
  const { outer } = await page(t, (worker, request) => {
    assert.equal(request.kind, "voice");
    worker.reply({ type: "td", kind: "model_load", stage: "fetch_start" });
    worker.reply({
      error: "Failed to fetch https://models.example/private/kokoro-secret.onnx (HTTP 503)",
      errorName: "TypeError", errorStage: "model_fetch", errorCode: "fetch_failed", errorStatus: 503, errorAsset: "weights",
    });
  });
  await assert.rejects(outer.run(voice), error => {
    assert.equal(error[Symbol.for("td.reported")], true);
    return true;
  });

  const loads = log.loads();
  assert.deepEqual(loads.map(e => e.action), ["start", "fetch_start", "failed"]);
  const failed = loads.at(-1).fields;
  assert.equal(failed.model_id, "kokoro");
  assert.equal(failed.tool, "voice");
  assert.equal(failed.backend, "wasm");
  assert.equal(failed.err_name, "TypeError");
  assert.equal(failed.err_code, "http_503");
  assert.equal(failed.status, 503);
  assert.equal(failed.asset, "weights");

  const errors = log.errors();
  assert.equal(errors.length, 1, "one failure is one error event");
  const [error] = errors;
  assert.equal(error.action, "model_fetch");
  assert.equal(error.fields.err_name, "TypeError");
  assert.equal(error.fields.err_code, "http_503");
  assert.equal(error.fields.status, 503);
  assert.equal(error.fields.asset, "weights");
  assert.equal(error.fields.model_id, "kokoro");
  assert.equal(error.fields.tool, "voice");
  assert.doesNotMatch(JSON.stringify(log.entries), PRIVATE);
});

test("the frame scrubs self-timed records and its missing WebGPU note never fails the load", async t => {
  const log = capture(t);
  // A desktop the voice policy would put on the GPU, but without WebGPU.
  const { outer } = await page(t, (worker) => {
    worker.reply({ type: "td", kind: "error", model_id: "kitten", stage: "script",
      fields: { backend: "wasm" }, err: { name: "TypeError", code: "module_load_failed", msg: "Failed to import https://models.example/private/x.js" } });
    worker.reply({ result: { audio: new Float32Array(4), peaks: new Float32Array(2), sampleRate: 24000 } });
  }, { deviceMemory: 16 });
  // In a browser the frame is its own page. Here both engines share one module,
  // so keep the outer engine off the once-per-page WebGPU check.
  outer.setSmallModel(true);
  await outer.run(voice);

  const errors = log.errors();
  assert.equal(errors.some(e => e.fields.err_code === "webgpu_unavailable"), false,
    "missing WebGPU is a capability fallback, not td_error");
  const webgpu = log.loads().find(e => e.action === "fallback" && e.fields.err_code === "webgpu_unavailable");
  assert.ok(webgpu, "the frame's WebGPU fallback note reaches the outer page");
  assert.equal(webgpu.fields.backend, "wasm");
  assert.equal(webgpu.fields.fallback, true);
  assert.equal(webgpu.fields.err_name, "NotSupportedError");
  const script = errors.find(e => e.action === "script");
  assert.ok(script, "a self-timed record from the frame is forwarded");
  assert.equal(script.fields.model_id, "kitten");
  assert.equal(script.fields.err_code, "module_load_failed");
  assert.equal(log.loads().some(e => e.action === "failed"), false);
  assert.doesNotMatch(JSON.stringify(log.entries), PRIVATE);
});

test("the frame's ready note tells the outer page which Kokoro file served the model", async t => {
  const log = capture(t);
  const { outer } = await page(t, (worker) => {
    worker.reply({ progress: { phase: "ready", gpu: false, transfer_kb: 32000, compact: "used" } });
    worker.reply({ result: { audio: new Float32Array(4), peaks: new Float32Array(2), sampleRate: 24000 } });
  });
  outer.setSmallModel(true);
  await outer.run(voice);

  const ready = log.loads().filter(e => e.action === "ready");
  assert.equal(ready.length, 1, "one ready per load");
  assert.equal(ready[0].fields.compact, "used");
  assert.equal(ready[0].fields.cache, false);
  // A later warm run takes the outcome from the engine.
  assert.equal(outer.compact, "used");
});

test("the outer page drops a compact value outside the fixed list", async t => {
  const log = capture(t);
  const { outer } = await page(t, (worker) => {
    worker.reply({ progress: { phase: "ready", gpu: false, compact: "https://models.example/private" } });
    worker.reply({ result: { audio: new Float32Array(4), peaks: new Float32Array(2), sampleRate: 24000 } });
  });
  outer.setSmallModel(true);
  await outer.run(voice);
  const ready = log.loads().find(e => e.action === "ready");
  assert.ok(ready);
  assert.equal(ready.fields.compact, undefined);
  assert.equal(outer.compact, undefined);
  assert.doesNotMatch(JSON.stringify(log.entries), PRIVATE);
});

test("a download host switch inside the speech frame reaches the outer ready mark with its reason", async t => {
  const log = capture(t);
  const { outer } = await page(t, (worker) => {
    worker.reply({ progress: { phase: "ready", gpu: false, transfer_kb: 900, mirror_fallback: true, fallback_reason: "mirror_http_5xx" } });
    worker.reply({ result: { audio: new Float32Array(4), peaks: new Float32Array(2), sampleRate: 24000 } });
  });
  outer.setSmallModel(true);
  await outer.run(voice);
  const ready = log.loads().find(e => e.action === "ready");
  assert.ok(ready, "the outer page records the frame's ready mark");
  assert.equal(ready.fields.mirror_fallback, true);
  assert.equal(ready.fields.fallback_reason, "mirror_http_5xx");
});
