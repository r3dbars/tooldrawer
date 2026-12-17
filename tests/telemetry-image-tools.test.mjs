import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import imageTools from "../src/telemetry/controls/image_tools.js";
import { CONTROL_SET, INVALID_CONTROLS } from "../src/telemetry/controls/index.js";
import { onDiagnostic } from "../src/ui/metrics.js";
import { timeModel, workflowModels, WORKFLOW_MODEL_IDS } from "../src/tools/workflow-models.js";
import { MODEL_IDS } from "../src/telemetry/vocab.js";

const REPORTED = Symbol.for("td.reported");
const source = readFileSync(new URL("../src/tools/workflow-images.js", import.meta.url), "utf8");

test("image_tools controls are valid, sorted and exactly the labels the drawers emit", () => {
  assert.deepEqual(INVALID_CONTROLS.filter((x) => x.startsWith("image_tools:")), []);
  assert.deepEqual([...imageTools].sort(), imageTools);
  for (const id of imageTools) assert.ok(CONTROL_SET.has(id), id);
  const used = new Set(source.match(/"image_tools\.[a-z0-9_.]+"/g).map((s) => s.slice(1, -1)));
  assert.deepEqual([...used].sort(), imageTools);
});

test("workflow model labels are known model IDs", () => {
  for (const id of Object.values(WORKFLOW_MODEL_IDS)) assert.ok(MODEL_IDS.includes(id), id);
});

// Collect model_load and error entries from the local diagnostics log.
function capture() {
  const seen = [];
  const stop = onDiagnostic((e) => {
    if (e.event === "model_load" || e.event === "error") seen.push(e);
  });
  return { seen, stop };
}
const job = (aborted = false) => {
  const shown = [];
  const ctx = { tool: { id: "handwriting" }, signal: { aborted }, status(m, f) { shown.push([m, f, this]); } };
  return { ctx, shown, original: ctx.status };
};

test("timeModel marks download, session, ready and first inference from worker statuses", async () => {
  const { seen, stop } = capture();
  const { ctx, shown, original } = job();
  const result = await timeModel(ctx, "handwriting", async (c) => {
    c.status("Loading local model…", 0.4);
    c.status("Loading local model…", 1);
    c.status("Reading line…");
    return "text";
  });
  stop();
  assert.equal(result, "text");
  assert.equal(ctx.status, original, "status is restored");
  assert.deepEqual(shown.map(([m, f, self]) => [m, f, self === ctx]), [
    ["Loading local model…", 0.4, true],
    ["Loading local model…", 1, true],
    ["Reading line…", undefined, true],
  ]);
  assert.deepEqual(seen.map((e) => e.action),
    ["start", "fetch_start", "fetch_done", "session_created", "ready", "first_infer"]);
  for (const e of seen) {
    assert.equal(e.fields.model_id, "ocr");
    assert.equal(e.fields.backend, "wasm");
    assert.equal(e.fields.tool, "handwriting");
  }
  assert.equal(typeof seen.at(-1).fields.first_infer_ms, "number");
});

test("a warm worker without loading statuses still reaches ready", async () => {
  const { seen, stop } = capture();
  const { ctx } = job();
  await timeModel(ctx, "cutout", async () => new Uint8Array(1));
  stop();
  assert.deepEqual(seen.map((e) => e.action), ["start", "session_created", "ready", "first_infer"]);
  assert.equal(seen[0].fields.model_id, "segment");
});

test("timeModel reports a load failure once with its stage and rethrows the same error", async () => {
  const { seen, stop } = capture();
  const { ctx, original } = job();
  const err = Object.assign(new TypeError("Failed to fetch"), {});
  await assert.rejects(timeModel(ctx, "handwriting", async (c) => {
    c.status("Loading local model…", 0.2);
    throw err;
  }), (e) => e === err);
  stop();
  assert.equal(ctx.status, original);
  assert.equal(err[REPORTED], true, "the step runner skips a second report");
  const failed = seen.find((e) => e.action === "failed");
  assert.equal(failed.fields.err_name, "TypeError");
  assert.equal(failed.fields.err_code, "fetch_failed");
  const error = seen.find((e) => e.event === "error");
  assert.equal(error.action, "model_fetch");
  assert.equal(error.fields.model_id, "ocr");
});

test("failures after the download finished or after ready get session and infer stages", async () => {
  const { seen, stop } = capture();
  await assert.rejects(timeModel(job().ctx, "handwriting", async (c) => {
    c.status("Loading local model…", 1);
    throw new RangeError("Out of memory session");
  }));
  await assert.rejects(timeModel(job().ctx, "cutout", async (c) => {
    c.status("Separating subject…");
    throw new Error("The local model stopped.");
  }));
  // A stage forwarded from the worker wins over the status heuristic.
  await assert.rejects(timeModel(job().ctx, "handwriting", async () => {
    throw Object.assign(new SyntaxError("Unexpected token"), { stage: "model_infer" });
  }));
  stop();
  assert.deepEqual(seen.filter((e) => e.event === "error").map((e) => e.action),
    ["model_session", "model_infer", "model_infer"]);
});

test("a cancelled job marks cancelled and reports no error", async () => {
  const { seen, stop } = capture();
  const err = new DOMException("Cancelled", "AbortError");
  await assert.rejects(timeModel(job(true).ctx, "handwriting", async () => { throw err; }), (e) => e === err);
  stop();
  assert.deepEqual(seen.map((e) => e.action), ["start", "cancelled"]);
  assert.equal(err[REPORTED], undefined);
});

test("timeModel never changes the job when the context has no status", async () => {
  const ctx = { tool: { id: "handwriting" }, signal: {} };
  assert.equal(await timeModel(ctx, "handwriting", async () => 5), 5);
  assert.equal("status" in ctx, false);
});

// Run the serialized worker with a mocked library.
function worker(lib) {
  const posted = [], self = { fetch: async () => new Response("") };
  self.postMessage = (m) => posted.push(m);
  const src = workflowModels.toString().replace(/await import\([^)]+\)/g, "await __imports()");
  new Function("__imports", "self", "return (" + src + ")()")(async () => lib, self);
  return { self, posted };
}

test("the workflow worker sends the real error name and the stage that failed", async () => {
  const loadFail = worker({
    env: { backends: { onnx: { wasm: {} } } },
    pipeline: async () => { throw new TypeError("Failed to fetch"); },
  });
  await loadFail.self.onmessage({ data: { type: "translate-subtitles", input: ["hola"] } });
  assert.deepEqual(loadFail.posted, [{ error: "Failed to fetch", errorName: "TypeError", stage: "model_fetch" }]);

  const runFail = worker({
    env: { backends: { onnx: { wasm: {} } } },
    pipeline: async () => async () => { throw new RangeError("bad shape"); },
  });
  await runFail.self.onmessage({ data: { type: "translate-subtitles", input: ["hola"] } });
  assert.deepEqual(runFail.posted.at(-1), { error: "bad shape", errorName: "RangeError", stage: "model_infer" });

  // A prepare message stays silent, as before.
  const prep = worker({ env: { backends: { onnx: { wasm: {} } } }, pipeline: async () => { throw Error("Not cached"); } });
  await prep.self.onmessage({ data: { type: "handwriting", prepare: true } });
  assert.deepEqual(prep.posted, []);
});

test("cachedModel tells a caller whether the model came from the cache, without changing the bytes", async (t) => {
  const { cachedModel } = await import("../src/tools/cached-model.js");
  const bytes = new Uint8Array([4, 5, 6]);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  const integrity = "sha256-" + btoa(String.fromCharCode(...hash));
  const store = new Map();
  const cache = { match: async (k) => store.get(k)?.clone(), delete: async (k) => store.delete(k), put: async (k, r) => void store.set(k, r) };
  const old = Object.getOwnPropertyDescriptor(globalThis, "caches");
  t.after(() => (old ? Object.defineProperty(globalThis, "caches", old) : delete globalThis.caches));
  const learn = async () => {
    let cached;
    const note = (n) => n.kind === "model_load" && "cache" in n.fields && (cached = n.fields.cache);
    const out = await cachedModel("k", integrity, 3, undefined, async () => bytes, "test", note);
    assert.deepEqual([...out], [4, 5, 6]);
    return cached;
  };
  Object.defineProperty(globalThis, "caches", { configurable: true, value: { open: async () => cache } });
  assert.equal(await learn(), false);
  assert.equal(await learn(), true);
  // No Cache API: the bytes still load and count as a miss.
  Object.defineProperty(globalThis, "caches", { configurable: true, value: undefined });
  assert.equal(await learn(), false);
});
