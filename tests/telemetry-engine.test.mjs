import { DOWNLOADS_DOWN } from "../src/tools/check-text.js";
import test from "node:test";
import assert from "node:assert/strict";
import { createEngine, modelError, gpuVendor, failureCode } from "../src/tools/engine.js";
import { onDiagnostic, diagnosticSummary } from "../src/ui/metrics.js";
import { cachedModel } from "../src/tools/cached-model.js";

const voice = { text: "Hello.", voice: "af_heart" };

// Same fake Worker as tests/engine.test.mjs, plus a vendor on the adapter.
function harness(t, respond, device = {}, info = { vendor: "nvidia" }) {
  const workers = [], requests = [];
  const adapter = { features: new Set(), info };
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

function capture(t) {
  const entries = [];
  const stop = onDiagnostic(e => entries.push(e));
  t.after(stop);
  return {
    entries,
    loads: () => entries.filter(e => e.event === "model_load").map(e => e.action),
    errors: () => entries.filter(e => e.event === "error"),
  };
}

// The first engine without WebGPU on a page sends one extra "fallback" event. Send it here, so that a
// test sees the same events alone as after the others.
test.before(async () => {
  const cleanup = [];
  harness({ after: fn => cleanup.push(fn) }, w => w.reply({ result: "ok" }), { gpu: null });
  await createEngine("voice").run(voice);
  for (const fn of cleanup) fn();
});

test("only real network codes ask the person to check their connection", () => {
  const connection = /Check your connection/;
  assert.match(modelError(new TypeError("Failed to fetch")), connection);
  assert.match(modelError(new TypeError("Failed to fetch")), /\(Code: fetch_failed\)$/);
  // Our server failing is not the person's connection. A page never shows the code.
  for (const status of [500, 503, 521]) {
    const down = Object.assign(new Error("Model download failed with HTTP " + status), { status });
    assert.equal(modelError(down, true, "voice"), DOWNLOADS_DOWN);
    assert.match(modelError(down, "linked"), /few minutes\. \(Code: http_5/);
  }
  assert.match(modelError(new Error("Model download timed out")), connection);

  const refused = modelError(Object.assign(new Error("Model download failed with HTTP 403"), { status: 403 }));
  assert.doesNotMatch(refused, connection);
  assert.match(refused, /refused.*\(Code: http_403\)$/);
  // Wording that used to count as a connection problem.
  assert.doesNotMatch(modelError(new Error("Forbidden")), connection);
  assert.doesNotMatch(modelError(new TypeError("Importing a module script failed.")), connection);
  assert.match(modelError(new TypeError("Importing a module script failed.")), /model couldn’t load.*module_load_failed/);
  // A website page is already in the browser: never send the person there.
  for (const error of [new TypeError("Importing a module script failed."), new Error("Refused to load because it violates the Content Security Policy"), new Error("Something odd")])
    assert.doesNotMatch(modelError(error, true), /in your browser/i);
  // The website never shows a code, and names what did not arrive.
  assert.equal(modelError(new TypeError("Importing a module script failed."), true, "voice"),
    "The voice couldn’t download. Check your connection, then press Play again.");
  assert.doesNotMatch(modelError(Object.assign(new Error("Model download failed with HTTP 403"), { status: 403 }), true), /Code:|connection/);
  // A chat panel that appends its own browser link names the browser only once.
  for (const error of [new TypeError("Importing a module script failed."), new Error("Refused to load because it violates the Content Security Policy"), new Error("Something odd")])
    assert.doesNotMatch(modelError(error, "linked"), /in your browser|content blocker/i);
  assert.match(modelError(new Error("Refused to load because it violates the Content Security Policy"), "linked"), /^This chat blocked the model download\. \(Code: csp_blocked\)$/);
  assert.match(modelError(Object.assign(new Error("Corrupt model download: checksum mismatch"), { code: "hash_mismatch" })), /damaged/);
  assert.match(modelError(new Error("Refused to load because it violates the Content Security Policy")), /blocked.*csp_blocked/);
  assert.match(modelError(Object.assign(new Error("Write failed"), { name: "QuotaExceededError" })), /Free up space/);
  assert.equal(modelError(Object.assign(new Error("Voice frame did not respond"), { name: "VoiceFrameTimeout" })),
    "The model stopped. Try again, or open the tool in your browser.");
  // A frame's generic load error is not a network claim.
  assert.equal(failureCode(Object.assign(new Error("Could not run Kokoro in this chat."), { name: "VoiceLoadError" })), "unknown");
  // Only a fixed code is ever quoted, never the raw message.
  const raw = modelError(new Error("weird failure at /Users/someone/secret.onnx"));
  assert.doesNotMatch(raw, /someone|secret/);
  assert.match(modelError(new Error("Model loading stalled. Check your connection and try again.")), /^Model loading stalled/);
});

test("offline downloads explain how to retry on the website and in chat", t => {
  harness(t, () => {}, { onLine: false });
  const error = new TypeError("Failed to fetch https://example.com/model");
  assert.equal(modelError(error, true), "The model couldn’t download. Reconnect, then try again.");
  assert.equal(modelError(error, true, "voice"), "The voice couldn’t download. Reconnect, then press Play again.");
  assert.equal(modelError({ code: "offline" }, "linked"), "The model couldn’t download. Reconnect and try again. (Code: offline)");
  error.cacheRemoved = true;
  assert.equal(modelError(error, true), "The saved model was damaged. Reconnect, then try again.");
  assert.equal(modelError({ status: 503 }, true), DOWNLOADS_DOWN);
});

test("adapter vendors fall into fixed buckets", () => {
  assert.equal(gpuVendor({ vendor: "apple" }), "apple");
  assert.equal(gpuVendor({ vendor: "NVIDIA Corporation" }), "nvidia");
  assert.equal(gpuVendor({ vendor: "ati" }), "amd");
  assert.equal(gpuVendor({ vendor: "Qualcomm" }), "qualcomm");
  assert.equal(gpuVendor({ vendor: "" }), "other");
  assert.equal(gpuVendor(undefined), "other");
});

test("a cold load reports each runtime stage, then ready and first inference", async t => {
  const log = capture(t);
  harness(t, w => {
    w.reply({ type: "td", kind: "model_load", stage: "fetch_start" });
    w.reply({ type: "td", kind: "model_load", stage: "fetch_done", fields: { bytes_mb: 92 } });
    w.reply({ type: "td", kind: "model_load", stage: "cache_miss" });
    w.reply({ type: "td", kind: "model_load", stage: "session_created" });
    w.reply({ progress: { phase: "ready", gpu: true, transfer_kb: 9000 } });
    w.reply({ result: "ok" });
  });
  const engine = createEngine("voice");
  assert.equal(await engine.run(voice), "ok");
  assert.deepEqual(log.loads(), ["start", "fetch_start", "fetch_done", "cache_miss", "session_created", "ready", "first_infer"]);
  const ready = log.entries.find(e => e.event === "model_load" && e.action === "ready").fields;
  assert.equal(ready.model_id, "kokoro");
  assert.equal(ready.backend, "webgpu");
  assert.equal(ready.cache, false);
  assert.equal(ready.bytes_mb, undefined, "bytes ride only on the fetch_done mark");
  // Exactly which file and library: Kokoro FP32 on the GPU through kokoro-js.
  assert.deepEqual([ready.model_rev, ready.model_variant, ready.runtime], ["kokoro-82m-v1-0-onnx-1939ad2", "fp32", "kokoro-js-1-2-1"]);
  const ids = new Set(log.entries.filter(e => e.event === "model_load").map(e => e.fields.load));
  assert.equal(ids.size, 1, "every stage of the load shares one load ID");
  assert.match([...ids][0], /^[0-9a-f-]{36}$/);
  assert.equal(diagnosticSummary().backend, "webgpu");
  assert.equal(diagnosticSummary().gpu_vendor, "nvidia");
  // A warm engine does not start another timeline.
  assert.equal(await engine.run(voice), "ok");
  assert.equal(log.loads().length, 7);
});

// Text to Speech prepares its model before the person presses Play. The first
// real synthesis after that load compiles shaders and warms up: it is that
// load's first_infer, timed on its own, once.
test("prepare, then speak: the first real job after a prepared load is its first_infer, once", async t => {
  const log = capture(t);
  harness(t, (w, data) => {
    if (data.input?.prepare) {
      w.reply({ type: "td", kind: "model_load", stage: "fetch_start" });
      w.reply({ type: "td", kind: "model_load", stage: "fetch_done" });
      w.reply({ progress: { phase: "ready", gpu: true } });
      w.reply({ result: "prepared" });
    } else w.reply({ result: "ok" });
  });
  const engine = createEngine("voice");
  engine.preload();
  assert.equal(await engine.run(voice), "ok");
  assert.equal(await engine.run(voice), "ok");
  assert.deepEqual(log.loads(), ["start", "fetch_start", "fetch_done", "ready", "first_infer"]);
  const loads = log.entries.filter(e => e.event === "model_load");
  assert.equal(new Set(loads.map(e => e.fields.load)).size, 1, "first_infer names the prepared load");
  const first = loads.at(-1).fields;
  assert.equal(first.model_id, "kokoro");
  assert.equal(first.backend, "webgpu");
  assert.ok(Number.isInteger(first.first_infer_ms) && first.first_infer_ms >= 0);
  assert.equal(first.first_infer_ms, first.ms, "timed from the job's own start, not since ready");
});

test("cancelling at GPU fallback closes the load once and skips the CPU request", async t => {
  const log = capture(t);
  const engine = createEngine("voice");
  const { requests } = harness(t, (w, { gpu }) => w.reply(gpu
    ? { error: "GPU device lost", errorName: "InvalidStateError", errorStage: "model_session" }
    : { result: "cpu" }));
  await assert.rejects(engine.run(voice, ({ phase }) => {
    if (phase === "fallback") {
      engine.cancel();
      engine.cancel();
    }
  }), { name: "AbortError" });
  assert.equal(requests.length, 1);
  assert.deepEqual(log.loads(), ["start", "fallback", "cancelled"]);
  assert.deepEqual(log.errors().map(e => e.fields.fallback), [true]);
});

test("a GPU failure is reported with fallback before the CPU retry loads", async t => {
  const log = capture(t);
  harness(t, (w, { gpu }) => w.reply(gpu
    ? { error: "Invalid voice output after session start", errorName: "RangeError", errorStage: "model_session" }
    : { result: "cpu" }));
  const engine = createEngine("voice");
  assert.equal(await engine.run(voice), "cpu");
  const [gpuError] = log.errors();
  assert.equal(gpuError.action, "model_session");
  assert.equal(gpuError.fields.fallback, true);
  assert.equal(gpuError.fields.backend, "webgpu");
  assert.equal(gpuError.fields.attempt, 1);
  assert.equal(gpuError.fields.err_name, "RangeError");
  assert.deepEqual(log.loads(), ["start", "fallback", "ready", "first_infer"]);
  const fallback = log.entries.find(e => e.action === "fallback").fields;
  assert.equal(fallback.backend, "wasm");
  assert.equal(fallback.attempt, 2);
  // The CPU retry is the same load on the Q8 file.
  assert.equal(fallback.model_variant, "q8");
  const start = log.entries.find(e => e.event === "model_load" && e.action === "start").fields;
  assert.equal(start.model_variant, "fp32");
  assert.equal(fallback.load, start.load);
  assert.equal(gpuError.fields.load, start.load, "the GPU error names the load it broke");
  assert.equal(diagnosticSummary().backend, "wasm");
});

test("a refused download keeps its status and stage, and the message says so", async t => {
  const log = capture(t);
  harness(t, w => w.reply({ error: "Model download failed with HTTP 403", errorCode: "fetch_failed",
    errorStatus: 403, errorStage: "model_fetch" }), { gpu: null });
  const engine = createEngine("transcribe");
  await assert.rejects(engine.run(new Float32Array(4)), error => {
    assert.equal(error.stage, "model_fetch");
    assert.doesNotMatch(modelError(error), /connection/);
    return true;
  });
  assert.deepEqual(log.loads(), ["start", "failed"]);
  const failed = log.entries.find(e => e.action === "failed").fields;
  assert.equal(failed.err_code, "http_403");
  assert.equal(failed.status, 403);
  const [error] = log.errors();
  assert.equal(error.action, "model_fetch");
  assert.equal(error.fields.model_id, "moonshine");
  assert.equal(error.fields.err_code, "http_403");
});

test("a worker crash reports the worker event and tags the worded error", async t => {
  const log = capture(t);
  const { workers } = harness(t, w => {
    w.reply({ progress: { phase: "ready", gpu: false } });
    queueMicrotask(() => w.onerror({ message: "Uncaught RangeError: offset out of range", preventDefault() {} }));
  }, { gpu: null });
  const engine = createEngine("voice");
  await assert.rejects(engine.run(voice), error => {
    assert.match(modelError(error), /stopped partway.*Close other tabs/);
    assert.equal(error.stage, "worker");
    assert.equal(error.code, "worker_crashed");
    return true;
  });
  assert.equal(workers[0].stopped, true);
  const crash = log.errors().find(e => e.fields.err_code === "worker_crashed");
  assert.equal(crash.action, "worker");
  assert.equal(crash.fields.err_name, "ErrorEvent");
  assert.match(crash.fields.err_msg, /offset out of range/);
});

test("a cancelled load marks cancelled and reports no error", async t => {
  const log = capture(t);
  const engine = createEngine("voice");
  harness(t, () => engine.cancel(), { gpu: null });
  await assert.rejects(engine.run(voice), { name: "AbortError" });
  assert.deepEqual(log.loads(), ["start", "cancelled"]);
  assert.equal(log.errors().length, 0);
});

test("self-timed worker records go through unchanged and are not reported twice", async t => {
  const log = capture(t);
  const requests = [];
  harness(t, () => {}, { gpu: null });
  const frame = async () => {
    const port = {
      postMessage(data) {
        requests.push(data);
        port.onmessage({ data: { type: "td", kind: "error", model_id: "kokoro", stage: "model_decode",
          fields: { backend: "javascript" }, err: { name: "TypeError", code: "bad_format", msg: "Unexpected header" } } });
        port.onmessage({ data: { error: "Speech failed" } });
      },
      terminate() {},
    };
    setTimeout(() => port.onmessage({ data: { started: true } }), 0);
    return port;
  };
  await assert.rejects(createEngine("voice", { frame }).run(voice));
  assert.equal(requests[0].td, 1);
  const errors = log.errors();
  assert.equal(errors.length, 1);
  assert.equal(errors[0].action, "model_decode");
  assert.equal(errors[0].fields.model_id, "kokoro");
  assert.equal(errors[0].fields.err_code, "bad_format");
  assert.equal(log.loads().length, 0, "the outer engine drops its own timeline");
});

test("a relay frame sends bounded notes that the outer engine turns into one timeline", async t => {
  const notes = [];
  harness(t, w => {
    w.reply({ type: "td", kind: "model_load", stage: "fetch_start" });
    w.reply({ error: "Failed to fetch https://example.com/private/path", errorStage: "model_fetch" });
  }, { gpu: null });
  const inner = createEngine("voice", { relay: note => notes.push(note) });
  await assert.rejects(inner.run(voice));
  // A dropped download gets one retry inside the frame, so the first failure is a fallback.
  assert.deepEqual(notes.map(n => n.kind + ":" + n.stage), ["capability:backend", "model_load:start", "model_load:fetch_start",
    "error:model_fetch", "model_load:fallback", "model_load:fetch_start", "error:model_fetch"]);
  assert.equal(notes[3].fields.fallback, true);
  assert.deepEqual([notes[4].fields.attempt, notes[4].fields.fallback_reason], [2, "mirror_network"]);
  // The frame's backend choice says why it stayed on the CPU.
  const { gpu_vendor, ...choice } = notes[0].fields;
  assert.deepEqual(choice, { tool: "voice", model_id: "kokoro", backend: "wasm", cpu_reason: "no_webgpu" });
  const error = notes.at(-1);
  assert.equal(error.err.code, "fetch_failed");
  assert.doesNotMatch(JSON.stringify(notes), /example\.com|private/);

  // The outer engine forwards the same notes as its own model_load and error.
  const log = capture(t);
  const frame = async () => {
    const port = {
      postMessage() {
        for (const note of notes) port.onmessage({ data: note });
        port.onmessage({ data: { error: "Could not run Kokoro in this chat.", errorName: "VoiceLoadError" } });
      },
      terminate() {},
    };
    setTimeout(() => port.onmessage({ data: { started: true } }), 0);
    return port;
  };
  await assert.rejects(createEngine("voice", { frame }).run(voice), error => {
    assert.doesNotMatch(modelError(error), /connection/);
    return true;
  });
  // The outer page never retries a frame's load itself: one timeline, one retry.
  assert.deepEqual(log.loads(), ["start", "fetch_start", "fallback", "fetch_start", "failed"]);
  // The first error is the retried one, marked as a recovery. The final failure sends its own
  // error too: reportError dedupes a recovery and the failure after it separately.
  assert.deepEqual(log.errors().map(e => [e.fields.err_code, !!e.fields.fallback]), [["fetch_failed", true], ["fetch_failed", false]]);
  assert.equal(log.entries.find(e => e.action === "failed").fields.err_code, "fetch_failed");
});

test("cachedModel notes a miss, a damaged entry and a failed write without changing the result", async t => {
  const notes = [];
  const bytes = new Uint8Array([1, 2, 3]);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  const integrity = "sha256-" + btoa(String.fromCharCode(...hash));
  const store = new Map([["k", new Response(new Uint8Array([9, 9, 9]))]]);
  const cache = {
    match: async key => store.get(key)?.clone(),
    delete: async key => store.delete(key),
    put: async () => { throw new DOMException("Quota", "QuotaExceededError"); },
  };
  const old = Object.getOwnPropertyDescriptor(globalThis, "caches");
  Object.defineProperty(globalThis, "caches", { configurable: true, value: { open: async () => cache } });
  t.after(() => old ? Object.defineProperty(globalThis, "caches", old) : delete globalThis.caches);
  const out = await cachedModel("k", integrity, 3, undefined, async () => bytes, "test", n => notes.push(n));
  assert.deepEqual([...out], [1, 2, 3]);
  assert.deepEqual(notes.map(n => n.kind + ":" + n.stage + ":" + (n.err?.code ?? "")),
    ["error:model_verify:hash_mismatch", "model_load:cache_miss:", "error:model_cache:quota_exceeded"]);
});

test("a frame failure keeps its worker stage, carries the tool and is marked reported", async t => {
  const log = capture(t);
  harness(t, () => {}, { gpu: null });
  const frame = async () => {
    const port = { postMessage() {}, terminate() {} };
    const data = { error: "Voice frame unavailable", errorName: "FrameDenied" };
    Object.defineProperties(data, { errorCode: { value: "csp_blocked" }, errorStage: { value: "worker" } });
    setTimeout(() => port.onmessage({ data }), 0);
    return port;
  };
  await assert.rejects(createEngine("voice", { frame }).run(voice), error => {
    assert.equal(error.stage, "worker");
    assert.equal(error[Symbol.for("td.reported")], true);
    return true;
  });
  const errors = log.errors();
  assert.equal(errors.length, 1);
  assert.equal(errors[0].action, "worker");
  assert.equal(errors[0].fields.err_code, "csp_blocked");
  assert.equal(errors[0].fields.tool, "voice");
});

test("a tool option labels the engine's load timeline and errors", async t => {
  const log = capture(t);
  harness(t, w => w.reply({ error: "Model download failed with HTTP 403", errorStatus: 403, errorStage: "model_fetch" }), { gpu: null });
  await assert.rejects(createEngine("transcribe", { tool: "youtube" }).run(new Float32Array(4)));
  for (const e of log.entries.filter(e => e.event === "model_load" || e.event === "error")) assert.equal(e.fields.tool, "youtube", e.event + ":" + e.action);
  // Without the option a transcribe engine sends no tool.
  const before = log.entries.length;
  await assert.rejects(createEngine("transcribe").run(new Float32Array(4)));
  for (const e of log.entries.slice(before)) assert.equal(e.fields.tool, undefined);
});

test("an opaque card's refused module worker is a recorded fallback, not an error", async t => {
  for (const opaque of [true, false]) {
    const log = capture(t);
    const engine = createEngine("voice");
    const { workers } = harness(t, () => {}, { gpu: null });
    // The worker never starts: Chrome refuses module workers from an opaque origin.
    Object.defineProperty(globalThis, "Worker", { configurable: true, value: class {
      constructor() {
        workers.push(this);
        queueMicrotask(() => this.onerror({ message: "", preventDefault() {} }));
      }
      postMessage() {}
      terminate() {}
    } });
    const old = Object.getOwnPropertyDescriptor(globalThis, "origin");
    Object.defineProperty(globalThis, "origin", { value: opaque ? "null" : "https://tooldrawer.app", configurable: true });
    t.after(() => old ? Object.defineProperty(globalThis, "origin", old) : delete globalThis.origin);
    // Stop before the in-page runtime loads its library.
    const stop = onDiagnostic(e => ["fallback", "worker"].includes(e.action) && engine.cancel());
    await assert.rejects(engine.run(voice), { name: "AbortError" });
    stop();
    const fallback = log.entries.find(e => e.event === "model_load" && e.action === "fallback");
    const error = log.errors().find(e => e.action === "worker");
    if (opaque) {
      assert.equal(error, undefined);
      const start = log.entries.find(e => e.event === "model_load" && e.action === "start");
      for (const key of ["load", "model_rev", "model_variant", "runtime"]) {
        assert.ok(start.fields[key]);
        assert.equal(fallback.fields[key], start.fields[key]);
      }
      assert.deepEqual([fallback.fields.err_code, fallback.fields.err_name, fallback.fields.execution, fallback.fields.fallback],
        ["worker_failed", "ErrorEvent", "main", true]);
    } else {
      assert.equal(fallback, undefined);
      assert.equal(error.fields.err_code, "worker_failed");
      assert.equal(error.fields.fallback, true);
    }
  }
});

// The voice panel prepares its model on open with a script-free request, before anyone presses
// Play. That load must still end in ready with the full model identity, or a person who plays the
// recorded example first leaves no trace of how the model loaded.
test("a script-free prepare load reports start and ready with its labels, and no first inference", async t => {
  const log = capture(t);
  harness(t, w => {
    w.reply({ type: "td", kind: "model_load", stage: "fetch_start" });
    w.reply({ type: "td", kind: "model_load", stage: "fetch_done", fields: { bytes_mb: 92 } });
    w.reply({ progress: { phase: "ready", gpu: false } });
    w.reply({ result: "ok" });
  }, { gpu: null });
  const engine = createEngine("voice");
  await engine.run({ prepare: true });
  assert.ok(engine.ready);
  assert.deepEqual(log.loads(), ["start", "fetch_start", "fetch_done", "ready"]);
  const ready = log.entries.find(e => e.event === "model_load" && e.action === "ready").fields;
  assert.deepEqual([ready.model_id, ready.backend], ["kokoro", "wasm"]);
  assert.deepEqual([ready.model_rev, ready.model_variant, ready.runtime], ["kokoro-82m-v1-0-onnx-1939ad2", "q8", "kokoro-js-1-2-1"]);
  assert.match(ready.load, /^[0-9a-f-]{36}$/);
  assert.equal(typeof ready.load_ms, "number");
});
