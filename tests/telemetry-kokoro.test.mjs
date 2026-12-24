// Load-stage telemetry for the JavaScript Kokoro engine and the Kitten
// loader. Synthetic model bytes and a recording fetch only: nothing leaves
// the process and no real model is downloaded.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { classifyError } from "../src/telemetry/vocab.js";
import { setTelemetrySink } from "../src/tools/kokoro-js/telemetry.js";
import { kittenRuntime } from "../src/tools/kitten.js";
import { forwardTd } from "../src/tools/kokoro-js/forward.js";
import { diagnosticLog } from "../src/ui/metrics.js";
import { groups } from "../src/tools/kokoro-js/english.js";
import { parseModel } from "../src/tools/kokoro-js/model.js";

const root = path.resolve(import.meta.dirname, "..");
const files = JSON.parse(fs.readFileSync(path.join(root, "src/tools/model-files.json"), "utf8"))["Kokoro-82M-v1.0-ONNX"].files;
const enc = new TextEncoder();
const MODEL_STAGES = new Set(["start", "fetch_start", "fetch_done", "cache_hit", "cache_miss", "verify_done", "decode_done",
  "session_created", "first_infer", "ready", "failed", "fallback", "cancelled"]);

function varint(n) {
  const out = [];
  let v = n >>> 0;
  while (v >= 0x80) { out.push((v & 0x7f) | 0x80); v >>>= 7; }
  out.push(v);
  return Uint8Array.from(out);
}
const concat = parts => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};
const tagBytes = (num, bytes) => concat([varint((num << 3) | 2), varint(bytes.length), bytes]);
const tagStr = (num, s) => tagBytes(num, enc.encode(s));
const tagVarint = (num, v) => concat([varint(num << 3), varint(v)]);

// A one-node Add graph padded to the pinned weights' exact size.
function tinyModel() {
  const bias = new Float32Array(256).fill(0.25);
  const graph = tagBytes(7, concat([
    tagBytes(1, concat([tagStr(1, "style"), tagStr(1, "bias"), tagStr(2, "waveform"), tagStr(4, "Add")])),
    tagBytes(5, concat([tagVarint(1, 1), tagVarint(1, 256), tagVarint(2, 1), tagStr(8, "bias"), tagBytes(9, new Uint8Array(bias.buffer))])),
  ]));
  const target = files["onnx/model_quantized.onnx"].bytes;
  const padTag = varint((6 << 3) | 2);
  let padLen = target - graph.length - padTag.length - 4, padLenVar = varint(padLen);
  while (graph.length + padTag.length + padLenVar.length + padLen !== target) {
    padLen = target - graph.length - padTag.length - padLenVar.length;
    padLenVar = varint(padLen);
  }
  const bytes = new Uint8Array(target);
  bytes.set(graph, 0);
  bytes.set(padTag, graph.length);
  bytes.set(padLenVar, graph.length + padTag.length);
  return bytes;
}

function assets({ model }) {
  let tok = JSON.stringify({ model: { vocab: { " ": 1, ".": 2, ð: 3, ə: 4, ɹ: 5, ˈ: 6, ɛ: 7, d: 8, k: 9, I: 10, t: 11 } } });
  tok += " ".repeat(files["tokenizer.json"].bytes - enc.encode(tok).length);
  const voice = new Uint8Array(files["voices/af_heart.bin"].bytes);
  new Float32Array(voice.buffer).fill(0.15);
  const base = "https://models.tooldrawer.app/v1/";
  return {
    model,
    [base + files["tokenizer.json"].sha256 + ".bin"]: enc.encode(tok),
    [base + files["voices/af_heart.bin"].sha256 + ".bin.gz"]: voice,
    modelBase: base + files["onnx/model_quantized.onnx"].sha256 + ".bin",
    dict: enc.encode('export const dictionary = {"red":"R EH1 D","kite":"K AY1 T"}'.padEnd(4699401)),
  };
}

let workerCase = 0;
// A fake worker scope around a fresh copy of worker.js.
async function worker(t, respond) {
  const posts = [];
  const old = { self: Object.getOwnPropertyDescriptor(globalThis, "self"), fetch: globalThis.fetch };
  Object.defineProperty(globalThis, "self", { configurable: true, writable: true, value: { postMessage: m => posts.push(m), onmessage: null } });
  globalThis.fetch = respond;
  t.after(() => {
    old.self ? Object.defineProperty(globalThis, "self", old.self) : delete globalThis.self;
    globalThis.fetch = old.fetch;
  });
  await import(`../src/tools/kokoro-js/worker.js?telemetry=${++workerCase}`);
  const scope = globalThis.self;
  return { posts, send: data => scope.onmessage({ data }), records: () => posts.filter(m => m.type === "td") };
}

const ok = bytes => ({ ok: true, status: 200, arrayBuffer: async () => bytes.buffer.slice(0) });

function allBounded(records) {
  for (const r of records) {
    assert.equal(r.type, "td");
    assert.ok(r.kind === "model_load" ? MODEL_STAGES.has(r.stage) : r.kind === "error", JSON.stringify(r));
    for (const [k, v] of Object.entries(r.fields)) {
      assert.ok(typeof v === "number" || typeof v === "boolean" || /^[a-z0-9_]{1,24}$/.test(v), k + " is bounded");
    }
  }
}

test("a page that asks gets every Kokoro load stage with timings, and other pages see no change", async t => {
  const a = assets({ model: tinyModel() });
  const respond = async url => {
    if (url === a.modelBase + ".gz") return ok(a.model);
    if (a[url]) return ok(a[url]);
    // The first dictionary mirror fails: the second still works.
    if (url.startsWith("https://cdn.jsdelivr.net/")) throw new TypeError("Load failed");
    if (url.startsWith("https://fastly.jsdelivr.net/")) return ok(a.dict);
    throw Error("Unexpected URL " + url);
  };

  const quiet = await worker(t, respond);
  await quiet.send({ input: { text: "The red kite.", voice: "af_heart" } });
  assert.equal(quiet.records().length, 0, "no td: 1, no telemetry messages");
  assert.ok(quiet.posts.at(-1).result, "speech still arrives");

  const w = await worker(t, respond);
  await w.send({ td: 1, input: { text: "The red kite.", voice: "af_heart" } });
  assert.ok(w.posts.at(-1).result);
  const records = w.records();
  allBounded(records);
  const stages = records.filter(r => r.kind === "model_load").map(r => r.stage);
  assert.deepEqual(stages, ["start", "fetch_start", "cache_miss", "fetch_done", "decode_done", "session_created", "ready", "first_infer"]);
  const fetched = records.find(r => r.stage === "fetch_done");
  assert.equal(fetched.fields.status, 200);
  assert.equal(fetched.fields.transfer, "native");
  assert.equal(fetched.fields.bytes_mb, Math.round(files["onnx/model_quantized.onnx"].bytes / 1e5) / 10);
  const ready = records.find(r => r.stage === "ready");
  for (const k of ["fetch_ms", "decode_ms", "session_ms", "load_ms"]) assert.ok(ready.fields[k] >= 0, k);
  assert.equal(ready.fields.backend, "javascript");
  assert.equal(ready.fields.cache, false);
  assert.ok(records.find(r => r.stage === "first_infer").fields.first_infer_ms >= 0);
  const mirror = records.find(r => r.kind === "error");
  assert.deepEqual({ stage: mirror.stage, fields: mirror.fields, name: mirror.err.name },
    { stage: "model_fetch", fields: { asset: "lexicon", fallback: true }, name: "TypeError" });
  // The ready progress message keeps its exact shape.
  assert.deepEqual(Object.keys(w.posts.find(m => m.progress?.phase === "ready").progress).sort(),
    ["download_ms", "init_ms", "load_ms", "mb", "phase"]);
});

test("a failed weights download names the stage, asset and HTTP status behind the fixed message", async t => {
  const a = assets({ model: tinyModel() });
  const w = await worker(t, async url => {
    if (url.startsWith(a.modelBase) || url.startsWith("https://huggingface.co/")) return { ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0) };
    if (a[url]) return ok(a[url]);
    if (url.includes("jsdelivr")) return ok(a.dict);
    throw Error("Unexpected URL " + url);
  });
  await w.send({ td: 1, input: { text: "The red kite.", voice: "af_heart" } });
  assert.deepEqual(w.posts.at(-1), { error: "Download failed" }, "the page still gets the same message");
  const records = w.records();
  allBounded(records);
  const gz = records.find(r => r.kind === "error" && r.fields.transfer === "gzip");
  assert.equal(gz.err.status, 404);
  assert.equal(gz.fields.fallback, true);
  const failed = records.find(r => r.stage === "failed");
  assert.equal(failed.fields.asset, "weights");
  assert.equal(failed.err.status, 404);
  assert.ok(failed.fields.load_ms >= 0);
  const error = records.filter(r => r.kind === "error").at(-1);
  assert.equal(error.stage, "model_fetch");
  assert.equal(error.fields.asset, "weights");
  assert.equal(records.filter(r => r.stage === "failed").length, 1);
});

test("unreadable weights fail at decode with a bad_format reason", async t => {
  const a = assets({ model: new Uint8Array(files["onnx/model_quantized.onnx"].bytes) });
  const w = await worker(t, async url => {
    if (url === a.modelBase + ".gz") return ok(a.model);
    if (a[url]) return ok(a[url]);
    if (url.includes("jsdelivr")) return ok(a.dict);
    throw Error("Unexpected URL " + url);
  });
  await w.send({ td: 1, input: { prepare: true } });
  assert.deepEqual(w.posts.at(-1), { error: "Speech failed" });
  const records = w.records();
  const failed = records.find(r => r.stage === "failed");
  assert.deepEqual([failed.err.name, failed.err.code, failed.fields.asset], ["TypeError", "bad_format", "weights"]);
  assert.equal(records.filter(r => r.kind === "error").at(-1).stage, "model_decode");
});

test("thrown engine errors carry a stable reason the classifier reads", () => {
  const caught = fn => { try { fn(); } catch (e) { return e; } };
  const empty = caught(() => groups("123", {}));
  assert.equal(empty.message, "Missing English words", "the message the page matches is unchanged");
  assert.equal(classifyError(empty), "empty_input");
  const format = caught(() => parseModel(Uint8Array.of(0x0f)));
  assert.equal(format.code, "bad_format");
  assert.equal(classifyError(format), "bad_format");
});

test("the WebGL accelerator reports one fallback with its reason when it breaks", async t => {
  const got = [];
  setTelemetrySink(r => got.push(r));
  t.after(() => setTelemetrySink(null));
  const old = Object.getOwnPropertyDescriptor(globalThis, "OffscreenCanvas");
  globalThis.OffscreenCanvas = class { getContext() { throw new RangeError("Array buffer allocation failed"); } };
  t.after(() => (old ? Object.defineProperty(globalThis, "OffscreenCanvas", old) : delete globalThis.OffscreenCanvas));
  const { accelerated } = await import("../src/tools/kokoro-js/accelerator.js?fallback=1");
  const y = new Int32Array(200 * 200).fill(7);
  const args = [new Uint8Array(200 * 200), () => new Uint8Array(200 * 200), 0, 0, y, 200, 200, 200];
  assert.equal(accelerated(...args), false);
  assert.equal(accelerated(...args), false);
  assert.ok(y.every(v => v === 0), "the CPU path still gets a cleared output");
  assert.equal(got.length, 1, "one record per fallback");
  assert.deepEqual([got[0].kind, got[0].stage, got[0].err.code, got[0].err.name, got[0].fields.fallback],
    ["model_load", "fallback", "out_of_memory", "RangeError", true]);
});

// Run a serialized copy of kittenRuntime with stub modules, fetch and digest,
// as the worker does. Every stub digest is zero, so no pinned file verifies.
function kittenWith({ fetchFn, create }) {
  const ort = { env: { wasm: {} }, Tensor: class {}, InferenceSession: { create } };
  const modules = { "ort.wasm": ort, phonemizer: { phonemize: async () => [""] } };
  const stubImport = async url => modules[Object.keys(modules).find(key => url.includes(key))];
  const stubCrypto = { subtle: { digest: async () => new ArrayBuffer(32) } };
  const source = kittenRuntime.toString().replace(/\bimport\(/g, "__import(");
  return new Function("__import", "fetch", "crypto", `return (${source})`)(stubImport, fetchFn, stubCrypto);
}

test("a Kitten weights file that fails its digest is reported at verify", async () => {
  const fetchFn = async () => ({ ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(4096) });
  const got = [];
  const runtime = kittenWith({ fetchFn, create: async () => ({}) });
  await assert.rejects(runtime(false, r => got.push(r)).kitten(false), /Digest mismatch/);
  assert.deepEqual(got.filter(r => r.kind === "model_load").map(r => r.stage), ["start", "fetch_start", "fetch_done", "failed"]);
  const failed = got.find(r => r.stage === "failed");
  assert.equal(failed.model_id, "kitten");
  assert.equal(failed.fields.backend, "wasm");
  assert.equal(failed.err.code, "hash_mismatch");
  assert.equal(got.at(-1).kind, "error");
  assert.equal(got.at(-1).stage, "model_verify");
});

test("Kitten records the session stage when the weights verify", async () => {
  const { kittenAssets } = kittenRuntime(false);
  const [[modelUrl, d1], [voicesUrl, d2]] = kittenAssets(false);
  const body = new Map([[modelUrl, new Uint8Array(8)], [voicesUrl, new Uint8Array(4096)]]);
  const digestOf = new Map();
  const fetchFn = async url => ({ ok: true, status: 200, arrayBuffer: async () => {
    const buf = body.get(url).buffer.slice(0);
    digestOf.set(buf, url === modelUrl ? d1 : d2);
    return buf;
  } });
  const ort = {
    env: { wasm: {} },
    Tensor: class {},
    InferenceSession: { create: async () => { throw new Error("no available backend found"); } },
  };
  const modules = { "ort.wasm": ort, phonemizer: { phonemize: async () => [""] } };
  const stubImport = async url => modules[Object.keys(modules).find(key => url.includes(key))];
  const stubCrypto = { subtle: { digest: async (_, bytes) => Uint8Array.from(digestOf.get(bytes).match(/../g), h => parseInt(h, 16)).buffer } };
  const source = kittenRuntime.toString().replace(/\bimport\(/g, "__import(");
  const runtime = new Function("__import", "fetch", "crypto", `return (${source})`)(stubImport, fetchFn, stubCrypto);
  const got = [];
  await assert.rejects(runtime(false, r => got.push(r)).kitten(false), /no available backend/);
  const stages = got.filter(r => r.kind === "model_load").map(r => r.stage);
  assert.deepEqual(stages, ["start", "fetch_start", "fetch_done", "verify_done", "failed"]);
  const failed = got.find(r => r.stage === "failed");
  assert.ok(failed.fields.fetch_ms >= 0 && failed.fields.verify_ms >= 0);
  assert.equal(got.at(-1).stage, "model_session");
  assert.equal(classifyError(Object.assign(new Error(got.at(-1).err.msg), { name: got.at(-1).err.name })), "session_failed");
});

test("the page forwards records through metrics, drops unknown fields and scrubs messages", () => {
  const before = diagnosticLog().length;
  forwardTd([
    { type: "td", kind: "model_load", model_id: "kokoro", stage: "fetch_done", ms: 812.6,
      fields: { backend: "javascript", bytes_mb: 92.361, status: 200, cache: false, fetch_ms: 812, asset: "weights", text: "Avery Quill" } },
    { type: "td", kind: "model_load", model_id: "kokoro", stage: "failed", ms: 3,
      fields: { backend: "javascript", load_ms: 900 }, err: { name: "TypeError", msg: "Load failed", status: 403 } },
    { type: "td", kind: "error", model_id: "kokoro", stage: "model_fetch", fields: { asset: "weights", fallback: true },
      err: { name: "TypeError", msg: "Load failed for https://models.example.com/a.bin sent by avery@example.com" } },
    { type: "td", kind: "model_load", model_id: "kokoro", stage: "made_up", fields: {} },
    { type: "other" }, null, "junk",
  ], { tool: "voice", attempt: 2 });
  const added = diagnosticLog().slice(before);
  assert.deepEqual(added.map(e => [e.event, e.action]), [["model_load", "fetch_done"], ["model_load", "failed"], ["error", "model_fetch"]]);
  // Each forwarded load gets a random load ID at the page (telemetry-model-identity tests it).
  assert.match(added[0].fields.load, /^[0-9a-f-]{36}$/);
  delete added[0].fields.load;
  assert.deepEqual(added[0].fields, { tool: "voice", attempt: 2, ms: 813, fetch_ms: 812, bytes_mb: 92, cache: false, backend: "javascript", asset: "weights", model_id: "kokoro",
    model_rev: "kokoro-82m-v1-0-onnx-1939ad2", model_variant: "q8", runtime: "tooldrawer-js" });
  assert.equal(added[1].fields.err_code, "http_403");
  assert.equal(added[1].fields.status, 403);
  const error = added[2].fields;
  assert.equal(error.err_code, "fetch_failed");
  assert.equal(error.fallback, true);
  assert.equal(error.model_id, "kokoro");
  assert.equal(error.asset, "weights");
  assert.ok(!/example|avery/i.test(error.err_msg), "the message is scrubbed before it is kept");
  assert.doesNotThrow(() => forwardTd(undefined));
});

test("forwarded records keep backend, asset and transfer as fixed labels", () => {
  const before = diagnosticLog().length;
  forwardTd([
    { type: "td", kind: "model_load", model_id: "kokoro", stage: "fallback", ms: 4,
      fields: { backend: "javascript", fallback: true, asset: "runtime", transfer: "native" }, err: { name: "Error", code: "webgl_context_lost" } },
    // A different stage than the earlier test, so the 2 s error dedupe does not drop it.
    { type: "td", kind: "error", model_id: "kokoro", stage: "model_cache",
      fields: { asset: "avery-notes.txt", transfer: "gzip", bytes_mb: 12.3 }, err: { name: "TypeError", msg: "Load failed" } },
  ], { tool: "voice" });
  const [load, error] = diagnosticLog().slice(before);
  assert.deepEqual([load.fields.backend, load.fields.asset, load.fields.transfer, load.fields.err_code], ["javascript", "runtime", "native", "webgl_context_lost"]);
  assert.deepEqual([error.fields.asset, error.fields.transfer, error.fields.bytes_mb], ["other", "gzip", 12]);
});
