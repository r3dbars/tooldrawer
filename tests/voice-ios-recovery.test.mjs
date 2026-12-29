import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { SpeechQueue } from "../src/tools/voice-stream.mjs";
import { diagnosticLog, onDiagnostic } from "../src/ui/metrics.js";
import { validEvent } from "../src/worker/event-schema.js";
import { modelLabels } from "../src/telemetry/vocab.js";

const voice = { text: "Hello.", voice: "af_heart" };
const errorsSince = n => diagnosticLog().slice(n).filter(e => e.event === "error");
const mark = () => diagnosticLog().length;

function swap(t, name, value) {
  const had = Object.prototype.hasOwnProperty.call(globalThis, name);
  const old = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  t.after(() => {
    if (had && old) Object.defineProperty(globalThis, name, old);
    else delete globalThis[name];
  });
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

function fakeWorker(t, reply) {
  class Worker {
    constructor() { queueMicrotask(() => this.onmessage?.({ data: { started: true } })); }
    postMessage(data) { reply(this, data); }
    terminate() {}
  }
  swap(t, "Worker", Worker);
}

test("SpeechQueue handles iOS interrupted state, rejected resume timer cleanup, closed context recreation, and webkitAudioContext", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let clock = 10_000;
  t.mock.method(performance, "now", () => clock);

  // 1. iOS WebKit "interrupted" AudioContext state reports autoplay_blocked once on timeout and recovers on next tap.
  let allow = false;
  swap(t, "AudioContext", function () {
    this.state = "interrupted";
    this.resumes = 0;
    this.resume = () => {
      this.resumes++;
      return allow ? Promise.resolve().then(() => { this.state = "running"; }) : new Promise(() => {});
    };
  });
  let n = mark();
  const q = new SpeechQueue(() => {});
  const pending = q.unlock();
  clock += 1000;
  t.mock.timers.tick(1000);
  await pending;
  assert.equal(q.unlockReported, true);
  let errs = errorsSince(n);
  assert.equal(errs.length, 1);
  assert.equal(errs[0].fields.err_code, "autoplay_blocked");
  assert.equal(errs[0].fields.err_name, "NotAllowedError");

  allow = true;
  clock += 3000;
  n = mark();
  await q.unlock();
  assert.equal(q.ctx.state, "running");
  assert.equal(q.unlockReported, false);
  assert.equal(errorsSince(n).length, 0);

  // 2. Rejected NotAllowedError reports autoplay_blocked (not permission_denied) and clears the 1s timer so no duplicate fires even past the 2s dedup window.
  swap(t, "AudioContext", function () {
    this.state = "suspended";
    this.resume = () => Promise.reject(new DOMException(
      "The request is not allowed by the user agent or the platform in the current context.",
      "NotAllowedError",
    ));
  });
  clock += 3000;
  n = mark();
  const q2 = new SpeechQueue(() => {});
  await q2.unlock();
  clock += 3000;
  t.mock.timers.tick(1500);
  errs = errorsSince(n);
  assert.equal(q2.unlockReported, true);
  assert.equal(errs.length, 1, "cleared timeout must not emit a duplicate error");
  assert.equal(errs[0].fields.err_code, "autoplay_blocked");
  assert.equal(errs[0].fields.err_name, "NotAllowedError");

  // 3. Closed AudioContext is recreated on the next unlock gesture.
  let created = 0;
  swap(t, "AudioContext", function () {
    created++;
    this.state = "running";
    this.resume = () => Promise.resolve();
  });
  const q3 = new SpeechQueue(() => {});
  q3.unlock();
  assert.equal(created, 1);
  q3.ctx.state = "closed";
  q3.unlock();
  assert.equal(created, 2);
  assert.equal(q3.ctx.state, "running");

  // 4. Falls back to webkitAudioContext when AudioContext is absent.
  swap(t, "AudioContext", undefined);
  swap(t, "webkitAudioContext", function () {
    this.state = "running";
    this.resume = () => Promise.resolve();
  });
  const q4 = new SpeechQueue(() => {});
  assert.equal(q4.unlock(), undefined);
  assert.equal(q4.ctx.state, "running");
});

test("SpeechQueue.start cleans up playing state and marks thrown error as reported", t => {
  const n = mark();
  const q = new SpeechQueue(() => {});
  q.ctx = {
    currentTime: 0,
    destination: {},
    createBuffer() { throw new Error("audio graph failure"); },
  };
  let caught;
  try {
    q.start([{ start: 0, end: 1, bytes: new Uint8Array(48000) }], 1);
  } catch (err) {
    caught = err;
  }
  assert.ok(caught);
  assert.equal(caught[Symbol.for("td.reported")], true);
  assert.equal(q.playing, false);
  assert.equal(q.sources.size, 0);
  assert.equal(errorsSince(n).length, 1);
});

for (const [label, nav, expectedCode, expectedVendor] of [
  ["null adapter", { gpu: { requestAdapter: async () => null }, deviceMemory: 16, userAgent: "Mozilla/5.0 (Macintosh)" }, "webgpu_no_adapter", undefined],
  ["software fallback adapter", { gpu: { requestAdapter: async () => ({ info: { isFallbackAdapter: true, vendor: "Google SwiftShader" } }) }, deviceMemory: 16, userAgent: "Mozilla/5.0 (Macintosh)" }, "webgpu_no_adapter", "google"],
  ["requestAdapter rejection", { gpu: { requestAdapter: async () => { throw new DOMException("No suitable GPU adapter", "NotSupportedError"); } }, deviceMemory: 16, userAgent: "Mozilla/5.0 (Macintosh)" }, "webgpu_no_adapter", undefined],
  ["missing navigator.gpu", { gpu: null, deviceMemory: 16, userAgent: "Mozilla/5.0 (Macintosh)" }, "webgpu_unavailable", "none"],
]) {
  test(`WebGPU capability fallback (${label}) logs model_load:fallback instead of td_error`, async t => {
    const log = capture(t);
    swap(t, "navigator", nav);
    fakeWorker(t, w => w.onmessage({ data: { result: "cpu-ok" } }));

    // Fresh module instance so the once-per-page WebGPU probe runs independently.
    const { createEngine } = await import("../src/tools/engine.js?case=" + encodeURIComponent(label) + "-" + Math.random());
    const engine = createEngine("voice");
    assert.equal(await engine.canAccelerate(), false);
    assert.deepEqual(log.loads(), [], "probing the adapter alone does not load a model");
    engine.setSmallModel(true);
    assert.equal(await engine.run(voice), "cpu-ok");
    assert.equal(engine.backend, "WASM");

    assert.equal(log.errors().length, 0, "expected WebGPU capability fallback must never emit td_error");
    const fallback = log.loads().find(e => e.action === "fallback");
    assert.ok(fallback, "model_load fallback event must be emitted for observability");
    assert.deepEqual(log.loads().map(e => e.action), ["start", "fallback", "ready", "first_infer"]);
    const labels = modelLabels("Kokoro-82M-v1.0-ONNX", "q8", "kokoro-js@1.2.1");
    for (const { fields } of log.loads()) {
      assert.ok(fields.load);
      assert.equal(fields.load, fallback.fields.load);
      for (const [key, value] of Object.entries(labels)) assert.equal(fields[key], value);
    }
    assert.equal(fallback.fields.tool, "voice");
    assert.equal(fallback.fields.model_id, "kokoro");
    assert.equal(fallback.fields.backend, "wasm");
    assert.equal(fallback.fields.fallback, true);
    assert.equal(fallback.fields.err_name, "NotSupportedError");
    assert.equal(fallback.fields.err_code, expectedCode);
    if (expectedVendor) assert.equal(fallback.fields.gpu_vendor, expectedVendor);

    // Verify both detailed and basic schemas accept the fallback payload.
    const envelope = {
      event: "model_load", action: "fallback", surface: "web", edition: "full",
      visit: randomUUID(), id: randomUUID(), ...fallback.fields,
    };
    assert.equal(validEvent(envelope), true, "detailed schema accepts fallback event");
    assert.equal(validEvent({ ...envelope, basic: true }), true, "basic schema accepts fallback event");
    engine.clear();
    await engine.run(voice);
    assert.equal(log.loads().filter(e => e.action === "fallback").length, 1, "once per page");
    assert.notEqual(log.loads().at(-1).fields.load, fallback.fields.load);
  });
}

test("Voice with a working adapter keeps its GPU load free of fallback notes", async t => {
  const log = capture(t);
  swap(t, "navigator", { deviceMemory: 16, gpu: { requestAdapter: async () => ({ info: { vendor: "Apple" } }) } });
  fakeWorker(t, (w, request) => w.onmessage({ data: { result: request.gpu } }));
  const { createEngine } = await import("../src/tools/engine.js?working-adapter");
  const engine = createEngine("voice");
  assert.equal(await engine.run(voice), true);
  assert.deepEqual(log.loads().map(e => e.action), ["start", "ready", "first_infer"]);
  const labels = modelLabels("Kokoro-82M-v1.0-ONNX", "fp32", "kokoro-js@1.2.1");
  for (const { fields } of log.loads()) {
    assert.equal(fields.backend, "webgpu");
    for (const [key, value] of Object.entries(labels)) assert.equal(fields[key], value);
  }
  assert.equal(log.errors().length, 0);
});

test("Voice relays a bounded CPU fallback on the outer card's load", async t => {
  const log = capture(t), notes = [];
  swap(t, "navigator", { deviceMemory: 16, gpu: null });
  fakeWorker(t, w => w.onmessage({ data: { result: "ok" } }));
  const { createEngine } = await import("../src/tools/engine.js?adapter-relay");
  const inner = createEngine("voice", { relay: note => notes.push(note) });
  await inner.run(voice);
  assert.deepEqual(log.loads(), []);
  const frame = async () => {
    const port = {
      postMessage() {
        for (const note of notes) port.onmessage({ data: note });
        port.onmessage({ data: { result: "ok" } });
      },
      terminate() {},
    };
    setTimeout(() => port.onmessage({ data: { started: true } }), 0);
    return port;
  };
  const outer = createEngine("voice", { frame });
  outer.setSmallModel(true);
  assert.equal(await outer.run(voice), "ok");
  assert.deepEqual(log.loads().map(e => e.action), ["start", "fallback", "ready", "first_infer"]);
  const [start, fallback] = log.loads();
  assert.equal(fallback.fields.err_code, "webgpu_unavailable");
  assert.equal(fallback.fields.backend, "wasm");
  for (const key of ["load", "model_rev", "model_variant", "runtime"]) {
    assert.ok(start.fields[key]);
    assert.equal(fallback.fields[key], start.fields[key]);
  }
  assert.equal(log.errors().length, 0);
});
