// What Edit Video reports about its models and its failures: the real
// analyze.js, loads.js, metrics.js and collector rules, with a stand-in worker.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { validEvent } from "../src/worker/observability.js";
import { MODEL_REV_LABELS } from "../src/telemetry/vocab.js";

const posts = [], window = new EventTarget(), realNow = performance.now.bind(performance);
let ahead = 0, script;
const globals = {
  self: { crossOriginIsolated: false }, window, innerWidth: 420,
  localStorage: { getItem: k => k === "td-metrics-v1" ? "on" : null, setItem() {}, removeItem() {} },
  sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  location: { search: "", origin: "https://tooldrawer.app", protocol: "https:" },
  navigator: { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    hardwareConcurrency: 8, maxTouchPoints: 0, onLine: true },
  performance: { now: () => realNow() + ahead },
  fetch: async (url, init) => {
    const body = JSON.parse(init.body);
    posts.push(...(Array.isArray(body) ? body : body.events));
    return new Response(null, { status: 202 });
  },
  Worker: class {
    postMessage() { queueMicrotask(() => script(this)); }
    terminate() {}
  },
};
const before = Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]);
for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
after(() => { for (const [key, old] of before) old ? Object.defineProperty(globalThis, key, old) : delete globalThis[key]; });

const metrics = await import("../src/ui/metrics.js");
const { analyze } = await import("../src/tools/edit-video/analyze.js");
metrics.startMetrics("app", false);
metrics.opened("edit-video", "route");

const REPORTED = Symbol.for("td.reported");
// Runs one job and returns what it reported. Two seconds pass between jobs, so
// the same error can be reported again.
async function job(messages, { post = () => {}, signal } = {}) {
  ahead += 5000;
  script = worker => { for (const m of messages) typeof m === "function" ? m(worker) : worker.onmessage({ data: m }); };
  const outcome = await analyze(new Float32Array(8), post, signal).catch(error => error);
  window.dispatchEvent(new Event("pagehide"));
  const sent = posts.splice(0);
  for (const e of sent) assert.equal(validEvent(structuredClone(e)), true, JSON.stringify(e));
  return { outcome, sent, loads: sent.filter(e => e.event === "model_load"), errors: sent.filter(e => e.event === "error") };
}
const load = (model, stage, more) => ({ load: { model, stage, ...more } });
const result = { result: { pieces: [], held: 0 } };
const words = { message: { type: "words", words: [{ text: "Private words", start: 0, end: 1 }], fraction: 0.5 } };
const speech = [load("speech", "fetch_start"), load("speech", "cache_miss"), load("speech", "fetch_done", { ms: 900 }),
  load("speech", "session_created", { ms: 80 }), load("speech", "ready")];
const failure = fields => ({ failure: { name: "Error", message: "Try again.", detail: "raw https://example.com", ...fields } });
const line = e => [e.model_id, e.action];

test("a job reports the transcriber's whole load, each sound check, and what ran", async () => {
  const { loads, errors, sent } = await job([...speech, words, words,
    load("silero", "start"), load("silero", "ready", { ms: 40, cache: true }), load("sounds", "start"), load("sounds", "ready", { ms: 30, cache: false }), result]);
  assert.deepEqual(loads.map(line), [
    ...["start", "fetch_start", "cache_miss", "fetch_done", "session_created", "ready", "first_infer"].map(s => ["cohere", s]),
    ["silero_vad", "start"], ["silero_vad", "ready"], ["ced", "start"], ["ced", "ready"]]);
  assert.equal(errors.length, 0);
  for (const e of loads) {
    assert.deepEqual([e.tool, e.backend], ["edit-video", "wasm"]);
    assert.ok(MODEL_REV_LABELS.includes(e.model_rev));
  }
  const [main, , vad] = [loads[0], 0, loads[7]];
  assert.deepEqual([main.model_rev, main.model_variant, main.runtime],
    ["cohere-transcribe-2-0-nano-onnx-772ddbc", "q4", "transformers-4-4-0-next-1"]);
  assert.deepEqual([vad.model_rev, vad.model_variant, vad.runtime], ["silero-vad-onnx-4eb4457", "fp32", "ort-1-31-1"]);
  assert.deepEqual([loads[5].fetch_ms, loads[5].session_ms, loads[5].cache], [900, 80, false]);
  assert.deepEqual([loads[8].ms, loads[8].cache], [40, true]);
  assert.equal(new Set(loads.map(e => e.load)).size, 3, "one load ID per model");
  assert.doesNotMatch(JSON.stringify(sent), /Private|example\.com/);
});

test("the run stays with the transcriber after the sound checks load", async () => {
  const { loads } = await job([...speech, load("fire", "start"), load("fire", "ready"), result]);
  metrics.metric("run_finished", "ready", { tool: "edit-video", run: crypto.randomUUID() });
  window.dispatchEvent(new Event("pagehide"));
  assert.equal(posts.splice(0).find(e => e.event === "run_finished").load, loads[0].load);
});

test("full storage is one warning per job, without the browser's message, and the job goes on", async () => {
  const full = model => ({ load: { model, warning: "model_cache", name: "QuotaExceededError", code: "quota_exceeded", msg: "secret" } });
  const { outcome, errors, loads } = await job([full("speech"), full("speech"), full("fire"),
    { load: { model: "fire", warning: "model_verify", name: "Error", code: "hash_mismatch" } }, ...speech, result]);
  assert.deepEqual(outcome, result.result);
  assert.deepEqual(errors.map(e => [e.action, e.err_code, e.model_id, e.fallback]),
    [["model_cache", "quota_exceeded", "cohere", true], ["model_verify", "hash_mismatch", "firered_vad", true]]);
  assert.ok(errors.every(e => !/secret/.test(JSON.stringify(e))));
  assert.ok(loads.some(e => e.action === "ready"));
});

test("a failure ends the right load with a fixed code, once", async () => {
  // The transcriber cannot start.
  let r = await job([load("speech", "fetch_start"), failure({ stage: "model_session", code: "session_failed", model: "speech" })]);
  assert.equal(r.outcome[REPORTED], true, "the drawer must not report it again");
  assert.deepEqual(r.loads.map(line), [["cohere", "start"], ["cohere", "fetch_start"], ["cohere", "failed"]]);
  assert.deepEqual(r.errors.map(e => [e.action, e.err_code, e.model_id, e.load]), [["model_session", "session_failed", "cohere", r.loads[0].load]]);
  // A sound check cannot download, so the transcriber's load is given up.
  r = await job([load("speech", "fetch_start"), failure({ stage: "model_fetch", code: "fetch_failed", status: 503, model: "fire" })]);
  assert.deepEqual(r.loads.map(line), [["cohere", "start"], ["cohere", "fetch_start"], ["firered_vad", "start"], ["firered_vad", "failed"], ["cohere", "cancelled"]]);
  assert.deepEqual(r.errors.map(e => [e.action, e.status, e.model_id]), [["model_fetch", 503, "firered_vad"]]);
  // Reading the words fails after a good load, with a code nobody listed.
  r = await job([...speech, failure({ stage: "model_infer", code: "ERR_SECRET", model: "speech" })]);
  assert.ok(!r.loads.some(e => e.action === "failed"));
  assert.deepEqual(r.errors.map(e => [e.action, e.err_code, e.model_id]), [["model_infer", "inference_failed", "cohere"]]);
  // The worker dies while the model loads.
  r = await job([load("speech", "fetch_start"), worker => worker.onerror({ preventDefault() {} })]);
  assert.equal(r.loads.at(-1).action, "failed");
  assert.deepEqual(r.errors.map(e => [e.action, e.err_code]), [["worker", "worker_crashed"]]);
});

test("cancelling reports no error, and a fault in the page is left for the page to report", async () => {
  const stop = new AbortController();
  let r = await job([load("speech", "fetch_start"), () => stop.abort(), load("speech", "ready")], { signal: stop.signal });
  assert.equal(r.outcome.name, "AbortError");
  assert.equal(r.errors.length, 0);
  assert.equal(r.loads.at(-1).action, "cancelled");
  r = await job([...speech, words], { post() { throw new Error("page"); } });
  assert.equal(r.outcome.message, "page");
  assert.equal(r.outcome[REPORTED], undefined);
  assert.equal(r.errors.length, 0);
});

test("a video that cannot be read or saved gets a fixed code and its own stage", async () => {
  const { failedAt } = await import("../src/tools/edit-video.js");
  const take = async (stage, site, error, signal = new AbortController().signal) => {
    ahead += 5000;
    assert.throws(() => failedAt(stage, site, signal)(error), thrown => thrown === error);
    window.dispatchEvent(new Event("pagehide"));
    return posts.splice(0).filter(e => e.event === "error").map(e => [e.action, e.err_code]);
  };
  const read = ["input_decode", { err_site: "video_read" }], saving = ["export", { err_site: "video_save" }];
  assert.deepEqual(await take(...read, new Error("Private clip.mp4 is odd")), [["input_decode", "decode_failed"]]);
  assert.deepEqual(await take(...read, Object.assign(new Error("No sound"), { code: "empty_input" })), [["input_decode", "empty_input"]]);
  assert.equal((await take(...read, new DOMException("gone", "NotReadableError")))[0][0], "input_read");
  assert.deepEqual(await take(...saving, new Error("odd")), [["export", "encode_failed"]]);
  const twice = new Error("odd");
  await take(...saving, twice);
  assert.deepEqual(await take(...saving, twice), []);
  assert.deepEqual(await take(...saving, new Error("odd"), AbortSignal.abort()), []);
});
