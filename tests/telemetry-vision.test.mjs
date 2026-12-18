import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { visualWorker } from "../src/tools/visual-model.js";
import { watchLoad, MODEL_OF } from "../src/tools/visual.js";
import { reportOnce, alreadyReported, fault, watchSlider, tag } from "../src/tools/local-vision.js";
import { diagnosticLog } from "../src/ui/metrics.js";
import { CONTROL_SET } from "../src/telemetry/controls/index.js";
import { MODEL_IDS } from "../src/telemetry/vocab.js";
import vision from "../src/telemetry/controls/vision.js";

// The local diagnostics log records model_load, error and control calls even
// while reporting is off, so the flows can be checked without a page.
const since = (n) => diagnosticLog().slice(n);
const fire = (target, type, props = {}) => target.dispatchEvent(Object.assign(new Event(type), props));
const message = (worker, data) => worker.dispatchEvent(new MessageEvent("message", { data }));

test("vision control IDs are valid, sorted, registered and cover every ID the code emits", () => {
  assert.deepEqual([...vision].sort(), vision);
  for (const id of vision) assert.ok(CONTROL_SET.has(id), id);
  const used = new Set();
  for (const file of ["local-vision.js", "visual.js", "visual-model.js"]) {
    const source = readFileSync(new URL("../src/tools/" + file, import.meta.url), "utf8");
    for (const [, id] of source.matchAll(/"((?:vision|board)\.[a-z0-9_]+)"/g)) used.add(id);
  }
  for (const id of used) assert.ok(CONTROL_SET.has(id), id + " is emitted but not registered");
  for (const id of vision) assert.ok(used.has(id), id + " is registered but never emitted");
});

test("every vision tool maps to a fixed model ID", () => {
  for (const id of Object.values(MODEL_OF)) assert.ok(MODEL_IDS.includes(id), id);
});

// Run the worker body in this process with synthetic cache, fetch and self.
async function runWorker({ cached = null, response, prepare = false, id = "charts", sha = "0".repeat(64) }) {
  const posted = [];
  const saved = { self: globalThis.self, caches: globalThis.caches, fetch: globalThis.fetch };
  globalThis.self = { postMessage: (m) => posted.push(m) };
  globalThis.caches = { open: async () => ({ match: async () => cached, delete: async () => {}, put: async () => {} }) };
  globalThis.fetch = async () => response;
  try {
    visualWorker();
    await self.onmessage({ data: { id, source: ["https://models.example.test/model.onnx", sha], prepare } });
  } finally {
    Object.assign(globalThis, saved);
  }
  return posted;
}

test("worker posts load stages and the HTTP status before its unchanged error text", async () => {
  const posted = await runWorker({ response: { ok: false, status: 404 } });
  assert.deepEqual(posted.filter((m) => m.load).map((m) => m.load), ["start", "cache_miss", "fetch_start"]);
  const fail = posted.find((m) => m.fail)?.fail;
  assert.equal(fail.stage, "model_fetch");
  assert.equal(fail.status, 404);
  assert.equal(posted.at(-1).error, "Model unavailable. Check your connection and retry.");
});

test("worker names a digest mismatch as verify failure with hash_mismatch", async () => {
  const bytes = new Uint8Array([1, 2, 3]);
  const posted = await runWorker({ response: { ok: true, status: 200, arrayBuffer: async () => bytes.buffer } });
  assert.deepEqual(posted.filter((m) => m.load).map((m) => m.load), ["start", "cache_miss", "fetch_start", "fetch_done"]);
  const fail = posted.find((m) => m.fail)?.fail;
  assert.equal(fail.stage, "model_verify");
  assert.equal(fail.code, "hash_mismatch");
  assert.equal(posted.at(-1).error, "Incomplete model download. Try again.");
});

test("a prepare that finds nothing cached posts nothing", async () => {
  const posted = await runWorker({ prepare: true, response: { ok: false, status: 500 } });
  assert.deepEqual(posted, []);
});

test("load stages become one timed model_load sequence with the tool's model ID", () => {
  const worker = new EventTarget();
  watchLoad(worker, "charts");
  const n = diagnosticLog().length;
  for (const load of ["start", "cache_miss", "fetch_start"]) message(worker, { load });
  message(worker, { load: "fetch_done", bytes_mb: 8 });
  for (const load of ["verify_done", "session_created", "ready", "first_infer"]) message(worker, { load });
  const loads = since(n).filter((e) => e.event === "model_load");
  assert.deepEqual(loads.map((e) => e.action), ["start", "cache_miss", "fetch_start", "fetch_done", "verify_done", "session_created", "ready", "first_infer"]);
  assert.ok(loads.every((e) => e.fields.model_id === "detect" && e.fields.backend === "wasm" && e.fields.tool === "charts"));
  const ready = loads.find((e) => e.action === "ready").fields;
  assert.equal(ready.cache, false);
  assert.equal(typeof ready.load_ms, "number");
  assert.equal(typeof ready.fetch_ms, "number");
  assert.equal(loads.find((e) => e.action === "fetch_done").fields.bytes_mb, 8);
});

test("a fetch failure in the worker reports the real error, not the generic message", () => {
  const worker = new EventTarget();
  watchLoad(worker, "grab");
  const n = diagnosticLog().length;
  for (const load of ["start", "cache_miss", "fetch_start"]) message(worker, { load });
  message(worker, { fail: { stage: "model_fetch", name: "TypeError", message: "Failed to fetch https://models.example.test/m.task" } });
  message(worker, { error: "Model unavailable. Check your connection and retry." });
  const entries = since(n);
  const failed = entries.find((e) => e.event === "model_load" && e.action === "failed").fields;
  assert.equal(failed.model_id, "segment");
  assert.equal(failed.err_code, "fetch_failed");
  const error = entries.find((e) => e.event === "error").fields;
  assert.equal(entries.find((e) => e.event === "error").action, "model_fetch");
  assert.equal(error.err_name, "TypeError");
  assert.ok(!error.err_msg.includes("example.test"), "the link is scrubbed");
});

test("an inference failure after loading reports model_infer without a second model_load", () => {
  const worker = new EventTarget();
  watchLoad(worker, "attention");
  for (const load of ["start", "cache_hit", "fetch_done", "verify_done", "session_created", "ready"]) message(worker, { load });
  const n = diagnosticLog().length;
  message(worker, { fail: { stage: "model_infer", name: "RuntimeError", message: "memory access out of bounds" } });
  const entries = since(n);
  assert.equal(entries.filter((e) => e.event === "model_load").length, 0);
  const error = entries.find((e) => e.event === "error");
  assert.equal(error.action, "model_infer");
  assert.equal(error.fields.model_id, "vision");
  assert.equal(error.fields.err_code, "out_of_memory");
});

test("a worker crash during loading fails the open load; cancelling a finished load does nothing", () => {
  const worker = new EventTarget();
  const state = watchLoad(worker, "whiteboard");
  for (const load of ["start", "cache_miss", "fetch_start", "fetch_done"]) message(worker, { load });
  const n = diagnosticLog().length;
  state.lost(Object.assign(new Event("error"), { message: "Uncaught SyntaxError: Unexpected token" }));
  state.cancel();
  const entries = since(n);
  assert.deepEqual(entries.filter((e) => e.event === "model_load").map((e) => e.action), ["failed"]);
  assert.equal(entries.find((e) => e.event === "error").action, "model_verify");
});

test("cancelling a job mid-load marks the load cancelled", () => {
  const worker = new EventTarget();
  const state = watchLoad(worker, "takes");
  message(worker, { load: "start" });
  const n = diagnosticLog().length;
  state.cancel();
  assert.deepEqual(since(n).filter((e) => e.event === "model_load").map((e) => e.action), ["cancelled"]);
});

test("reportOnce reports an error once and stays quiet for cancellation", () => {
  const n = diagnosticLog().length;
  const thrown = new Error("Image too large to export.");
  reportOnce("output", fault("encode_failed"), { tool: "attention" }, thrown);
  reportOnce("export", thrown, { tool: "attention" });
  reportOnce("input_read", new DOMException("The operation was aborted.", "AbortError"));
  const errors = since(n).filter((e) => e.event === "error");
  assert.equal(errors.length, 1);
  assert.equal(errors[0].action, "output");
  assert.equal(errors[0].fields.err_code, "encode_failed");
  assert.ok(alreadyReported(thrown));
  // The drawer and workflow runners read the shared mark and skip a second report.
  assert.equal(thrown[Symbol.for("td.reported")], true);
});

test("one slider drag is one control event; keyboard steps coalesce per focus visit", () => {
  const slider = Object.assign(new EventTarget(), { value: "0" });
  watchSlider(slider, "vision.cutout_compare", "cutout");
  const n = diagnosticLog().length;
  fire(slider, "pointerdown");
  slider.value = "40";
  fire(slider, "change");
  for (const v of ["41", "42", "43"]) {
    slider.value = v;
    fire(slider, "change");
  }
  fire(slider, "blur");
  fire(slider, "blur");
  const events = since(n).filter((e) => e.event === "control");
  assert.deepEqual(
    events.map((e) => [e.action, e.fields.index, e.fields.drag, e.fields.count]),
    [["vision.cutout_compare", 40, true, undefined], ["vision.cutout_compare", 43, false, 3]],
  );
  assert.equal(typeof events[0].fields.drag_ms, "number");
});

test("tag sets only a developer control label on the button", () => {
  const node = { dataset: {} };
  assert.equal(tag(node, "vision.grab_save"), node);
  assert.deepEqual(node.dataset, { tdControl: "vision.grab_save" });
});
