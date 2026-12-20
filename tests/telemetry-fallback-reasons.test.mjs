// Every fallback says why: a download host switch, a GPU-to-CPU retry and a
// lighter model session each carry a fixed `fallback_reason`, classified from
// codes and statuses, never from a message.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  FALLBACK_REASONS, FALLBACK_SOURCES, mirrorReason, gpuReason, sessionReason, fallbackReason,
  classifyError, ERROR_CODES,
} from "../src/telemetry/vocab.js";
import { BASIC_DATA, BASIC_FIELD_SET } from "../src/telemetry/basic.js";
import { eventSchema, validEvent, stripUnsafeFields } from "../src/worker/observability.js";
import { validLocalEvent } from "../src/worker/local-events.js";
import { createEngine } from "../src/tools/engine.js";
import { watchLoad } from "../src/tools/visual.js";
import { infer, fallbackFields } from "../src/tools/inference.js";
import { claim, keep, prepare } from "../src/tools/warm.js";
import { onDiagnostic, diagnosticLog } from "../src/ui/metrics.js";
import { CLI_ERROR_CODES, httpCode, nodeErrorCode, errorCode } from "../packages/tooldrawer/src/core/reasons.mjs";

const LABEL = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const withStatus = (message, status) => Object.assign(new Error(message), { status });
const tick = () => new Promise((r) => setTimeout(r, 0));

test("the reason vocabulary is a short list of fixed labels in the collector and basic contract", () => {
  for (const list of [FALLBACK_REASONS, FALLBACK_SOURCES]) {
    assert.equal(new Set(list).size, list.length);
    for (const v of list) assert.match(v, LABEL);
  }
  assert.deepEqual(eventSchema.options.fallback_reason, FALLBACK_REASONS);
  assert.ok(eventSchema.binary.has("mirror_fallback"));
  assert.ok(BASIC_DATA.includes("fallback_reason") && BASIC_DATA.includes("mirror_fallback"));
  assert.equal(fallbackReason("mirror_http_4xx"), "mirror_http_4xx");
  assert.equal(fallbackReason("Failed to fetch https://example.com"), "other");
});

test("host failures map to mirror reasons from status and code", () => {
  const cases = [
    [withStatus("Model download failed with HTTP 404", 404), "mirror_http_4xx"],
    [withStatus("Model download failed with HTTP 403", 403), "mirror_http_4xx"],
    [withStatus("Model download failed with HTTP 418", 418), "mirror_http_4xx"],
    [withStatus("Model download failed with HTTP 503", 503), "mirror_http_5xx"],
    [new TypeError("Failed to fetch"), "mirror_network"],
    [new Error("net::ERR_NAME_NOT_RESOLVED"), "mirror_network"],
    [new Error("net::ERR_CONNECTION_RESET"), "mirror_network"],
    [Object.assign(new Error("Model download timed out"), { code: "timeout" }), "mirror_timeout"],
    [new DOMException("signal timed out", "TimeoutError"), "mirror_timeout"],
    [new Error("Refused to connect because it violates the Content Security Policy"), "mirror_blocked"],
    [Object.assign(new Error("Corrupt model download: checksum mismatch"), { code: "hash_mismatch" }), "hash_mismatch"],
    [Object.assign(new Error("Unexpected model download size: size mismatch"), { code: "size_mismatch" }), "size_mismatch"],
    [Object.assign(new Error("Incomplete model download"), { code: "truncated" }), "truncated"],
    [new Error("Something odd at /Users/someone/model.onnx"), "other"],
  ];
  for (const [error, reason] of cases) {
    assert.equal(mirrorReason(classifyError(error), error.status), reason, error.message);
  }
  // Every reachable answer is in the vocabulary.
  for (const code of ERROR_CODES) for (const status of [undefined, 200, 404, 503]) {
    assert.ok(FALLBACK_REASONS.includes(mirrorReason(code, status)), code);
    assert.ok(FALLBACK_REASONS.includes(gpuReason(code)), code);
    assert.ok(FALLBACK_REASONS.includes(gpuReason(code, true)), code);
    assert.ok(FALLBACK_REASONS.includes(sessionReason(code)), code);
  }
});

test("GPU failures map to init, memory, lost or runtime reasons", () => {
  const oom = Object.assign(new Error("x"), { name: "GPUOutOfMemoryError" });
  assert.equal(gpuReason(classifyError(oom)), "gpu_oom");
  assert.equal(gpuReason(classifyError(new Error("GPU device was lost"))), "gpu_lost");
  assert.equal(gpuReason(classifyError(new Error("WebGPU is not supported"))), "gpu_init_failed");
  assert.equal(gpuReason(classifyError(new Error("Failed to compile shader module"))), "gpu_init_failed");
  assert.equal(gpuReason(classifyError(new Error("odd")), false), "gpu_init_failed");
  assert.equal(gpuReason(classifyError(new Error("odd")), true), "gpu_runtime_error");
  assert.equal(gpuReason(classifyError(new Error("Invalid voice output")), true), "gpu_runtime_error");
  assert.equal(sessionReason(classifyError(new RangeError("Array buffer allocation failed"))), "out_of_memory");
  assert.equal(sessionReason(classifyError(new Error("Can't create a session"))), "session_failed");
});

test("the collector keeps the reason on basic model_load events and rejects free text", () => {
  const base = {
    event: "model_load", action: "ready", tool: "voice", surface: "web", edition: "full", basic: true,
    visit: crypto.randomUUID(), id: crypto.randomUUID(), model_id: "kokoro", backend: "wasm",
  };
  const ok = stripUnsafeFields({ ...base, mirror_fallback: true, fallback_reason: "mirror_http_5xx" });
  assert.equal(ok.fallback_reason, "mirror_http_5xx");
  assert.ok(validEvent(ok));
  assert.ok(validEvent({ ...base, action: "fallback", fallback: true, fallback_reason: "gpu_oom" }));
  assert.equal(validEvent({ ...base, fallback_reason: "mirror http 5xx at example.com" }), false);
  assert.equal(validEvent({ ...base, fallback_reason: "made_up" }), false);
  assert.ok(BASIC_FIELD_SET.has("fallback_reason"));
});

// The fake Worker from tests/telemetry-engine.test.mjs.
function harness(t, respond) {
  const adapter = { features: new Set(), info: { vendor: "nvidia" } };
  const nav = { gpu: { requestAdapter: async () => adapter } };
  class Worker {
    constructor() { queueMicrotask(() => this.reply({ started: true })); }
    reply(data) { this.onmessage({ data }); }
    postMessage(data, transfer) { respond(this, structuredClone(data, { transfer })); }
    terminate() {}
  }
  for (const [name, value] of Object.entries({ navigator: nav, Worker })) {
    const old = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() => old ? Object.defineProperty(globalThis, name, old) : delete globalThis[name]);
  }
}
function capture(t) {
  const entries = [];
  t.after(onDiagnostic(e => entries.push(e)));
  return { entries, load: action => entries.find(e => e.event === "model_load" && e.action === action)?.fields };
}
const voice = { text: "Hello.", voice: "af_heart" };

for (const [label, failure, reason] of [
  ["a session that cannot start", { error: "Invalid voice output after session start", errorName: "RangeError", errorStage: "model_session" }, "gpu_init_failed"],
  ["GPU memory", { error: "Out of memory", errorName: "GPUOutOfMemoryError", errorStage: "model_session" }, "gpu_oom"],
  ["a lost device", { error: "GPU device was lost", errorName: "Error", errorStage: "model_infer" }, "gpu_lost"],
  ["an inference error", { error: "Kernel failed", errorName: "Error", errorStage: "model_infer" }, "gpu_runtime_error"],
]) {
  test(`the CPU retry after ${label} says ${reason}`, async t => {
    const log = capture(t);
    harness(t, (w, { gpu }) => w.reply(gpu ? failure : { result: "cpu" }));
    const engine = createEngine("voice");
    assert.equal(await engine.run(voice), "cpu");
    const fallback = log.load("fallback");
    assert.equal(fallback.backend, "wasm");
    assert.equal(fallback.fallback, true);
    assert.equal(fallback.fallback_reason, reason);
  });
}

test("a load whose download switched hosts says why on ready", async t => {
  const log = capture(t);
  harness(t, w => {
    w.reply({ progress: { phase: "ready", gpu: false, transfer_kb: 9000, mirror_fallback: true, fallback_reason: "mirror_http_5xx" } });
    w.reply({ result: "ok" });
  });
  assert.equal(await createEngine("voice").run(voice), "ok");
  const ready = log.load("ready");
  assert.equal(ready.mirror_fallback, true);
  assert.equal(ready.fallback_reason, "mirror_http_5xx");
});

test("an unknown host reason from a worker becomes other, and a clean load carries none", async t => {
  const log = capture(t);
  harness(t, w => {
    w.reply({ progress: { phase: "ready", gpu: false, mirror_fallback: true, fallback_reason: "see https://example.com" } });
    w.reply({ result: "ok" });
  });
  assert.equal(await createEngine("voice").run(voice), "ok");
  assert.equal(log.load("ready").fallback_reason, "other");

  const clean = capture(t);
  harness(t, w => {
    w.reply({ progress: { phase: "ready", gpu: false } });
    w.reply({ result: "ok" });
  });
  assert.equal(await createEngine("voice").run(voice), "ok");
  assert.equal(clean.load("ready").fallback_reason, undefined);
  assert.equal(clean.load("ready").mirror_fallback, undefined);
});

test("Grab's lighter segmenter fallback names why the preferred session failed", () => {
  const worker = new EventTarget();
  watchLoad(worker, "grab");
  const n = diagnosticLog().length;
  const message = data => worker.dispatchEvent(new MessageEvent("message", { data }));
  for (const load of ["start", "cache_miss", "fetch_start", "fetch_done", "verify_done"]) message({ load });
  message({ load: "fallback", cause: { name: "RangeError", message: "Array buffer allocation failed at /Users/someone" } });
  const fallback = diagnosticLog().slice(n).find(e => e.event === "model_load" && e.action === "fallback").fields;
  assert.equal(fallback.fallback, true);
  assert.equal(fallback.fallback_reason, "out_of_memory");
  assert.doesNotMatch(JSON.stringify(fallback), /someone|allocation/);
});

test("the visual worker sends the session failure's cause with its fallback mark", () => {
  const source = readFileSync(new URL("../src/tools/visual-model.js", import.meta.url), "utf8");
  assert.match(source, /mark\("fallback", \{ cause: \{ name: e\?\.name, message: e\?\.message, code: e\?\.code \} \}\)/);
});

test("an image worker's host switch reaches its ready mark", async () => {
  class MockWorker {
    constructor() { this.sent = []; }
    postMessage(message) { this.sent.push(message); }
    terminate() {}
  }
  const worker = new MockWorker();
  prepare("upscale", () => worker, { prepare: true });
  await tick();
  const n = diagnosticLog().length;
  const ctx = { signal: new AbortController().signal, status() {}, tool: { id: "upscale" } };
  const job = infer(ctx, "upscale", new Uint8Array(4));
  await tick();
  worker.onmessage({ data: { status: "Loading the local model…" } });
  worker.onmessage({ data: { loaded: true, cache: false, fallback_reason: "mirror_timeout" } });
  worker.onmessage({ data: { result: "upscaled" } });
  assert.equal(await job, "upscaled");
  const ready = diagnosticLog().slice(n).find(e => e.event === "model_load" && e.action === "ready").fields;
  assert.equal(ready.mirror_fallback, true);
  assert.equal(ready.fallback_reason, "mirror_timeout");
  assert.deepEqual(fallbackFields(undefined), {});
  assert.deepEqual(fallbackFields("a sentence"), { mirror_fallback: true, fallback_reason: "other" });
});

// Which file ran: the labels of each load, with Erase's compact note, a new
// What Changed? load timer, and a Grab fallback switching to MagicTouch.
test("image, text and visual loads carry the labels of the file that ran", async () => {
  class MockWorker {
    constructor() { this.sent = []; }
    postMessage(message) { this.sent.push(message); }
    terminate() {}
  }
  // A finished job keeps its worker, and the next job of that type claims it.
  const kept = {};
  for (const [type, tool, compact, variant] of [["erase", "erase", true, "compact"], ["erase", "erase", false, "fp32"], ["compare", "compare", undefined, "q8"]]) {
    const worker = kept[type] ??= new MockWorker();
    if (worker.sent.length === 0) prepare(type, () => worker, { prepare: true });
    await tick();
    const n = diagnosticLog().length;
    const ctx = { signal: new AbortController().signal, status() {}, tool: { id: tool } };
    const job = infer(ctx, type, type === "compare" ? ["a", "b"] : new Uint8Array(4));
    await tick();
    worker.onmessage({ data: { status: "Loading the local model…" } });
    worker.onmessage({ data: { loaded: true, cache: false, ...(compact !== undefined && { compact }) } });
    worker.onmessage({ data: { result: "done" } });
    assert.equal(await job, "done");
    const ready = diagnosticLog().slice(n).find(e => e.event === "model_load" && e.action === "ready").fields;
    assert.equal(ready.model_variant, variant, `${type} ${compact}`);
    assert.match(ready.model_rev, type === "erase" ? /^migan-406830d$/ : /^all-minilm-l6-v2-751bff3$/);
    assert.equal(ready.runtime, "ort-1-23-2");
    assert.ok(diagnosticLog().slice(n).some(e => e.event === "model_load" && e.action === "first_infer"), "the job's first result is timed");
  }
  const worker = new EventTarget();
  watchLoad(worker, "grab");
  const n = diagnosticLog().length;
  const message = data => worker.dispatchEvent(new MessageEvent("message", { data }));
  for (const load of ["start", "cache_miss", "fetch_start", "fetch_done", "verify_done"]) message({ load });
  message({ load: "fallback", cause: { name: "Error", message: "session" } });
  for (const load of ["session_created", "ready"]) message({ load });
  const marks = diagnosticLog().slice(n).filter(e => e.event === "model_load").map(e => e.fields);
  assert.deepEqual(marks.map(f => [f.model_rev, f.model_variant, f.runtime])[0], ["edgetam-onnx-9c77c7b", "mixed", "ort-1-23-2"]);
  assert.deepEqual(marks.map(f => [f.model_rev, f.model_variant, f.runtime]).at(-1),
    ["mediapipe-interactivesegmenter-m-61de3ef", "q8", "mediapipe-vision-1-4-0"]);
  assert.equal(new Set(marks.map(f => f.load)).size, 1, "one load ID across the fallback");
});

// Image Upscaler: the compact model's fp32 file on the CPU, its fp16 file on
// WebGPU, and the quick model for large images on the CPU.
test("upscale loads name the compact model's file or the quick model", async () => {
  class MockWorker {
    constructor() { this.sent = []; }
    postMessage(message) { this.sent.push(message); }
    terminate() {}
  }
  const worker = new MockWorker();
  // Replace an earlier test's idle upscale worker with this one.
  claim("upscale");
  if (!keep("upscale", worker)) prepare("upscale", () => worker, { prepare: true });
  for (const [input, backend, rev, variant] of [
    [{ gpu: false }, "wasm", "realesr-general-x4v3-0e95d93", "fp32"],
    [{ gpu: true }, "webgpu", "realesr-general-x4v3-0e95d93", "fp16"],
    [{ gpu: false, quick: true }, "wasm", "super-resolution-10-395472c", "fp32"],
  ]) {
    await tick();
    const n = diagnosticLog().length;
    const ctx = { signal: new AbortController().signal, status() {}, tool: { id: "upscale" } };
    const job = infer(ctx, "upscale", { width: 1, height: 1, rgb: new Uint8Array(4), ...input });
    await tick();
    worker.onmessage({ data: { status: "Loading the local model…" } });
    worker.onmessage({ data: { loaded: true, cache: false } });
    worker.onmessage({ data: { result: "done" } });
    assert.equal(await job, "done");
    const ready = diagnosticLog().slice(n).find(e => e.event === "model_load" && e.action === "ready").fields;
    assert.deepEqual([ready.backend, ready.model_rev, ready.model_variant, ready.runtime], [backend, rev, variant, "ort-1-23-2"],
      JSON.stringify(input));
  }
});

test("delivery workers post the reason with their loaded note", () => {
  for (const file of ["inference.js", "compact-worker.js", "workflow-models.js"]) {
    const source = readFileSync(new URL("../src/tools/" + file, import.meta.url), "utf8");
    assert.match(source, /fallback_reason: net\.fallback_reason \|\| "other"/, file);
    assert.match(source, /self\.tdDelivery = \{\}|self\.tdDelivery;/, file);
  }
});

test("the local package's codes come from the same vocabulary", () => {
  for (const code of CLI_ERROR_CODES) assert.ok(ERROR_CODES.includes(code), code);
  for (let status = 400; status < 600; status++) assert.ok(ERROR_CODES.includes(httpCode(status)), String(status));
  assert.equal(httpCode(200), undefined);
  const cause = code => Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("x"), { code }) });
  assert.equal(nodeErrorCode(cause("ENOTFOUND")), "dns_failed");
  assert.equal(nodeErrorCode(cause("ECONNRESET")), "connection_reset");
  assert.equal(nodeErrorCode(cause("UND_ERR_CONNECT_TIMEOUT")), "timeout");
  assert.equal(nodeErrorCode(cause("CERT_HAS_EXPIRED")), "tls_failed");
  assert.equal(nodeErrorCode(new TypeError("fetch failed")), "fetch_failed");
  assert.equal(errorCode(Object.assign(new Error("Bad"), { code: "invalid_input" })), "invalid_input");
  assert.equal(errorCode(Object.assign(new Error("x"), { name: "AbortError" })), "cancelled");
  assert.equal(errorCode(new Error("plain")), "unknown");
  // A cache folder that is a file (or a file where a folder belongs) used to read as unknown.
  for (const code of ["ENOTDIR", "EISDIR", "EEXIST"]) {
    assert.equal(nodeErrorCode(Object.assign(new Error("x"), { code })), "cache_unavailable", code);
    assert.equal(errorCode(Object.assign(new Error("x"), { code })), "cache_unavailable", code);
  }
});

test("the local run collector accepts a fixed err_code only on failures, and a known fallback reason", () => {
  const row = { tool: "speak", version: "0.6.0", surface: "cli", agent: "terminal", os: "darwin",
    hits: 0, attempts: 1, bytes: 10, download_ms: 5, ok: false, ms: 20, return_band: "first" };
  assert.ok(validLocalEvent(row));
  assert.ok(validLocalEvent({ ...row, err_code: "http_503" }));
  assert.ok(validLocalEvent({ ...row, err_code: "invalid_input", fallback_reason: "mirror_http_5xx" }));
  assert.ok(validLocalEvent({ ...row, ok: true, fallback_reason: "hash_mismatch" }));
  assert.equal(validLocalEvent({ ...row, ok: true, err_code: "http_503" }), false);
  assert.equal(validLocalEvent({ ...row, err_code: "Download failed with HTTP 503" }), false);
  assert.equal(validLocalEvent({ ...row, fallback_reason: "made_up" }), false);
  assert.equal(validLocalEvent({ ...row, extra: 1 }), false);
  const { return_band, ...legacy } = row;
  assert.ok(validLocalEvent(legacy), "packages up to 0.5.2 keep working");
});
