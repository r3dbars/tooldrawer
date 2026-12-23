// Every model load says exactly which pinned file, weight variant and library
// version ran, with a random per-load ID that its stages and the tool's runs
// share. The backend belongs to a tool, not to the page. These tests drive the
// real src/ui/metrics.js in a fake website page and the real collector. No
// request leaves the process: fetch is a recorder.
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { collect } from "../src/worker/observability.js";
import { stripUnsafeFields, validEvent } from "../src/worker/event-schema.js";
import { BASIC_FIELD_SET } from "../src/telemetry/basic.js";
import { MODEL_REVS, SOURCE_REVS, RUNTIME_LABELS } from "../src/telemetry/model-labels.js";
import { MODEL_REV_LABELS, MODEL_VARIANTS, RUNTIMES, modelLabels } from "../src/telemetry/vocab.js";
import { render, revLabel, runtimeLabel, pinnedRuntimes, sourcePins, OUT } from "../scripts/model-labels.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SITE = "https://tooldrawer.app";
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15";
const LABEL = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const KOKORO = "Kokoro-82M-v1.0-ONNX";

// ---- Label derivation ----

test("model_rev labels come from the pinned revision, or the file hash when there is none", () => {
  assert.equal(revLabel("Example-Model-v2.0-ONNX", { revision: "ABCDEF0123456789abcdef0123456789abcdef01", files: {} }),
    "example-model-v2-0-onnx-abcdef0");
  assert.equal(revLabel("lang", { base: "https://example.com/data/", files: { "x.gz": { sha256: "9".repeat(64) } } }), "lang-9999999");
  // A long key is cut so the label stays a fixed telemetry label.
  const long = revLabel("a-very-long-model-repository-name-that-keeps-going-ONNX", { revision: "1234567" + "0".repeat(33), files: {} });
  assert.match(long, LABEL);
  assert.ok(long.endsWith("-1234567"));
  assert.throws(() => revLabel("nothing", { files: {} }), /no revision/);
});

test("source pins are read from Hugging Face commits, MediaPipe digests and packages with bundled weights", async t => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const root = mkdtempSync(path.join(tmpdir(), "pins-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(path.join(root, "src"));
  const rev = "abcdef0123456789abcdef0123456789abcdef01", sha = "1234567" + "0".repeat(57);
  writeFileSync(path.join(root, "src", "a.js"), [
    `const A = "https://huggingface.co/example-org/Example-Model/resolve/${rev}/model.onnx";`,
    `const B = ["example-org/other-model", "${rev}", "onnx/model_quantized.onnx"];`,
    `const C = { "example-org/third.model": "${rev}" };`,
    `fetch("https://huggingface.co/example-org/unpinned/resolve/main/x.onnx");`,
    `get("https://storage.googleapis.com/mediapipe-models/task/some_model/float16/1/some_model.tflite", "${sha}");`,
  ].join("\n"));
  assert.deepEqual(sourcePins(root, ["@shiguredo/rnnoise-wasm@2025.1.5", "onnxruntime-web@1.23.2"]), {
    "@shiguredo/rnnoise-wasm@2025.1.5": "rnnoise-weights-2025-1-5",
    "example-org/Example-Model": "example-model-abcdef0",
    "example-org/other-model": "other-model-abcdef0",
    "example-org/third.model": "third-model-abcdef0",
    "mediapipe-models/some_model": "some-model-1234567",
  });
  // One repo pinned at two commits is ambiguous.
  writeFileSync(path.join(root, "src", "b.js"), `const D = "example-org/Example-Model/resolve/${"9".repeat(40)}/";`);
  assert.throws(() => sourcePins(root, []), /pinned twice/);
});

test("runtime labels name the library and its pinned version", () => {
  assert.equal(runtimeLabel("onnxruntime-web@1.23.2"), "ort-1-23-2");
  assert.equal(runtimeLabel("@huggingface/transformers@4.3.2"), "transformers-4-3-2");
  assert.equal(runtimeLabel("@mediapipe/tasks-audio@0.10.21"), "mediapipe-audio-0-10-21");
  assert.throws(() => runtimeLabel("pdf-lib@1.17.1"), /not a known inference library/);
});

test("the generated labels match the manifest and the libraries pinned in src", () => {
  assert.equal(readFileSync(OUT, "utf8"), render(), "run: node scripts/model-labels.mjs");
  const manifest = JSON.parse(readFileSync(path.join(ROOT, "src/tools/model-files.json"), "utf8"));
  assert.deepEqual(Object.keys(MODEL_REVS).sort(), Object.keys(manifest).filter(k => !manifest[k].npm).sort(),
    "one model_rev per manifest entry, except runtime modules named by their package");
  for (const [key, label] of Object.entries(MODEL_REVS)) {
    assert.match(label, LABEL);
    if (manifest[key].revision) assert.ok(label.endsWith("-" + manifest[key].revision.slice(0, 7)), key);
  }
  assert.deepEqual(Object.keys(RUNTIME_LABELS), pinnedRuntimes());
  assert.deepEqual(SOURCE_REVS, sourcePins(), "one model_rev per model pinned in source");
  for (const label of [...MODEL_REV_LABELS, ...MODEL_VARIANTS, ...RUNTIMES]) assert.match(label, LABEL);
  assert.equal(new Set(MODEL_REV_LABELS).size, MODEL_REV_LABELS.length);
  // A source pin of a manifest file shares its label; every other label names one file.
  const manifestLabels = new Set(Object.values(MODEL_REVS));
  const own = Object.values(SOURCE_REVS).filter(l => !manifestLabels.has(l));
  assert.equal(new Set(own).size, own.length);
  assert.equal(new Set(RUNTIMES).size, RUNTIMES.length);
});

test("every modelLabels call in src names a pinned manifest entry and a pinned library", () => {
  const files = [];
  const walk = dir => {
    for (const d of readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, d.name);
      if (d.isDirectory()) walk(p);
      else if (p.endsWith(".js")) files.push(p);
    }
  };
  walk(path.join(ROOT, "src/"));
  let calls = 0;
  for (const file of files) {
    const src = readFileSync(file, "utf8");
    for (const m of src.matchAll(/modelLabels\(\s*("[^"]*"|null|[A-Z_a-z[\].]+)\s*,\s*("[^"]*"|null|[a-z ?:"0-9]+)\s*,\s*("[^"]*"|[A-Z_]+)\s*\)/g)) {
      calls++;
      const [, repo, , lib] = m;
      if (repo.startsWith('"')) assert.ok(MODEL_REVS[JSON.parse(repo)] || SOURCE_REVS[JSON.parse(repo)],
        `${path.relative(ROOT, file)}: ${repo} is not pinned in model-files.json or in source`);
      if (lib.startsWith('"')) {
        const spec = JSON.parse(lib);
        assert.ok(RUNTIME_LABELS[spec] || RUNTIMES.includes(spec), `${path.relative(ROOT, file)}: ${spec} is not a pinned library`);
      }
    }
    // Constants used as the library argument must be pinned too.
    for (const m of src.matchAll(/const (?:TRANSFORMERS|ORT) = "([^"]+)"/g)) assert.ok(RUNTIME_LABELS[m[1]], m[1]);
  }
  assert.ok(calls >= 10, `found ${calls} modelLabels calls`);
});

test("modelLabels keeps known labels only", () => {
  assert.deepEqual(modelLabels(KOKORO, "q8", "kokoro-js@1.2.1"),
    { model_rev: MODEL_REVS[KOKORO], model_variant: "q8", runtime: "kokoro-js-1-2-1" });
  assert.deepEqual(modelLabels("unpinned/repo", "int3", "left-pad@1.0.0"), {});
  assert.deepEqual(modelLabels(null, null, "tooldrawer-js"), { runtime: "tooldrawer-js" });
});

// ---- Collector ----

const event = extra => ({
  event: "model_load", action: "ready", tool: "voice", surface: "web", edition: "full",
  visit: randomUUID(), id: randomUUID(), model_id: "kokoro", ...extra,
});

test("the collector accepts known model labels and a load ID, on basic and detailed events", () => {
  const fields = { model_rev: MODEL_REVS[KOKORO], model_variant: "compact", runtime: "kokoro-js-1-2-1", load: randomUUID() };
  assert.equal(validEvent(event(fields)), true);
  const basic = stripUnsafeFields(event({ ...fields, basic: true }));
  assert.deepEqual(Object.keys(fields).filter(k => basic[k] === undefined), [], "basic keeps all four");
  assert.equal(validEvent(basic), true);
  for (const k of Object.keys(fields)) assert.ok(BASIC_FIELD_SET.has(k), k);
  // The tool's runs and first values carry the load ID too.
  assert.equal(validEvent({ ...event({ load: fields.load }), event: "run_finished", action: "ready", run: randomUUID() }), true);
  assert.equal(validEvent({ ...event({ load: fields.load }), event: "ttfv", action: "first_audio" }), true);
});

test("the collector rejects unknown model labels and malformed load IDs", () => {
  for (const bad of [
    { model_rev: "kokoro-82m-v1-0-onnx-0000000" },
    { model_rev: "Kokoro-82M-v1.0-ONNX" },
    { model_variant: "int3" },
    { model_variant: "control" },
    { runtime: "ort-9-9-9" },
    { runtime: "onnxruntime-web@1.23.2" },
    { load: "not-a-uuid" },
    { load: randomUUID().toUpperCase() },
    { load: 7 },
  ]) assert.equal(validEvent(event(bad)), false, JSON.stringify(bad));
  assert.equal(validEvent(event({ model_rev: "other", runtime: "other", model_variant: "other" })), true);
});

// ---- Client: per-load IDs and per-tool backend ----

const storage = () => {
  const data = new Map();
  return { data, getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, String(v)), removeItem: k => data.delete(k) };
};
let instance = 0;
async function page(t) {
  const posts = [];
  const window = new EventTarget();
  const globals = {
    self: { crossOriginIsolated: true, Worker() {} },
    window, innerWidth: 1280, localStorage: storage(), sessionStorage: storage(),
    location: { search: "", origin: SITE, protocol: "https:" },
    navigator: { userAgent: UA, hardwareConcurrency: 8, deviceMemory: 8, maxTouchPoints: 0, onLine: true, gpu: {} },
    fetch: async (url, init) => {
      const body = JSON.parse(init.body);
      posts.push(...(Array.isArray(body) ? body : body.events));
      return new Response(null, { status: 202 });
    },
  };
  for (const [key, value] of Object.entries(globals)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    t.after(() => (old ? Object.defineProperty(globalThis, key, old) : delete globalThis[key]));
  }
  const m = await import(`../src/ui/metrics.js?identity=${++instance}`);
  m.startMetrics("app", false);
  const events = () => { window.dispatchEvent(new Event("pagehide")); return posts.splice(0); };
  return { m, events };
}

async function forwarded(t, events) {
  const out = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (String(url).includes("posthog")) out.push(...JSON.parse(init.body).batch);
    return new Response();
  };
  t.after(() => { globalThis.fetch = realFetch; });
  const env = { APP_METRICS: "on", POSTHOG_PROJECT_TOKEN: "synthetic", POSTHOG_REGION: "us" };
  for (let i = 0; i < events.length; i += 8) {
    const jobs = [];
    const req = new Request(SITE + "/api/events", { method: "POST", headers: { origin: SITE, "content-type": "application/json" },
      body: JSON.stringify(events.slice(i, i + 8)) });
    const res = await collect(req, env, { waitUntil: p => jobs.push(p) });
    assert.equal(Number(res.headers.get("x-accepted-events")), Math.min(8, events.length - i), "every event accepted");
    await Promise.all(jobs);
  }
  globalThis.fetch = realFetch;
  return out;
}

test("one load's stages share a load ID and labels; the tool's run ending names that load", async t => {
  const { m, events } = await page(t);
  m.opened("voice", "route");
  const labels = modelLabels(KOKORO, "fp32", "kokoro-js@1.2.1");
  const timer = m.modelTimer("kokoro", { backend: "webgpu", attempt: 1, ...labels });
  assert.match(timer.load, UUID);
  timer.mark("start", { tool: "voice" });
  timer.mark("fetch_start", { tool: "voice" });
  // The GPU fails; the CPU retry is the same load with the Q8 file.
  timer.mark("fallback", { tool: "voice", backend: "wasm", attempt: 2, fallback: true, model_variant: "q8" });
  timer.done({ tool: "voice", compact: "used", model_variant: "compact" });
  const run = randomUUID();
  m.metric("run_finished", "ready", { tool: "voice", run, ms: 900 });
  // A second, separate load gets a new ID.
  const again = m.modelTimer("kokoro", { backend: "wasm", ...labels });
  again.mark("start", { tool: "voice" });
  const sent = events();
  const loads = sent.filter(e => e.event === "model_load");
  assert.deepEqual(loads.map(e => e.action), ["start", "fetch_start", "fallback", "ready", "start"]);
  for (const e of loads.slice(0, 4)) {
    assert.equal(e.basic, true);
    assert.equal(e.load, timer.load);
    assert.equal(e.model_rev, MODEL_REVS[KOKORO]);
    assert.equal(e.runtime, "kokoro-js-1-2-1");
  }
  assert.deepEqual(loads.slice(0, 4).map(e => [e.backend, e.model_variant]),
    [["webgpu", "fp32"], ["webgpu", "fp32"], ["wasm", "q8"], ["wasm", "compact"]]);
  assert.notEqual(loads[4].load, timer.load);
  const ended = sent.find(e => e.event === "run_finished");
  assert.equal(ended.load, timer.load, "the run joins the load that served it");
  assert.equal(ended.backend, "wasm");
  // The collector keeps all of it, by default (basic).
  const rows = await forwarded(t, sent);
  const ready = rows.find(r => r.event === "td_model_load" && r.properties.load === timer.load && r.properties.model_variant === "compact");
  assert.ok(ready, "the ready stage reaches PostHog with its labels");
  assert.equal(ready.properties.runtime, "kokoro-js-1-2-1");
  assert.equal(rows.find(r => r.event === "td_run_finished").properties.load, timer.load);
});

// forward.js passes worker records (JavaScript Kokoro, Kitten) to metric()
// with no load ID of their own. Its labels are checked in telemetry-kokoro.
test("worker records without a load ID get one per start, shared by the later stages", async t => {
  const { m, events } = await page(t);
  m.opened("voice", "route");
  for (const stage of ["start", "fetch_start", "ready", "first_infer"])
    m.metric("model_load", stage, { tool: "voice", model_id: "kitten", backend: "wasm", runtime: "ort-1-22-0" });
  m.metric("model_load", "start", { tool: "voice", model_id: "kitten", backend: "wasm" });
  const loads = events().filter(e => e.event === "model_load");
  assert.equal(loads.length, 5);
  assert.match(loads[0].load, UUID);
  assert.ok(loads.slice(0, 4).every(e => e.load === loads[0].load));
  assert.notEqual(loads[4].load, loads[0].load, "a new start is a new load");
});

test("the backend and load belong to each tool, never to the page", async t => {
  const { m, events } = await page(t);
  m.opened("clean-audio", "route");
  m.setBackend("webgpu", "apple", "voice");
  m.setBackend("wasm", undefined, "clean-audio");
  const voice = m.modelTimer("kokoro", { backend: "webgpu" });
  voice.mark("start", { tool: "voice" });
  const clean = m.modelTimer("denoise", { backend: "wasm", ...modelLabels("@shiguredo/rnnoise-wasm@2025.1.5", "bundled", "@shiguredo/rnnoise-wasm@2025.1.5") });
  clean.mark("start", { tool: "clean-audio" });
  for (const tool of ["voice", "clean-audio", "transcribe"]) m.metric("run_finished", "ready", { tool, run: randomUUID() });
  // An event with no tool belongs to the page's current tool (clean-audio).
  m.metric("export", "requested", { format: "text" });
  m.reportError("model_infer", new TypeError("synthetic"), { tool: "voice" });
  const sent = events();
  const ended = Object.fromEntries(sent.filter(e => e.event === "run_finished").map(e => [e.tool, e]));
  assert.equal(ended.voice.backend, "webgpu");
  assert.equal(ended.voice.load, voice.load);
  assert.equal(ended["clean-audio"].backend, "wasm");
  assert.equal(ended["clean-audio"].load, clean.load);
  assert.equal(ended.transcribe.backend, undefined, "a tool with no model of its own gets no other tool's backend");
  assert.equal(ended.transcribe.load, undefined);
  assert.equal(ended.transcribe.gpu_vendor, "apple", "the GPU vendor describes the device, so it stays page-wide");
  const exported = sent.find(e => e.event === "export");
  assert.equal(exported.backend, "wasm");
  assert.equal(exported.load, undefined, "only run endings, first values and model errors name a load");
  const error = sent.find(e => e.event === "error");
  assert.equal(error.backend, "webgpu");
  assert.equal(error.load, voice.load);
  assert.equal(error.model_rev, undefined, "errors join their load's labels through the load ID");
  assert.equal(m.diagnosticSummary().backend, "wasm", "the local summary shows the current tool's backend");
  await forwarded(t, sent);
});

test("a failed load's error names the load, and eight full detailed errors still fit 8 KiB", () => {
  const longMsg = ("Fetch <url> failed while loading the local model in a worker ").repeat(3).slice(0, 159) + "~";
  const full = () => event({ event: "error", action: "model_fetch", err_name: "TypeError", err_code: "fetch_failed",
    backend: "webgpu", attempt: 1, fallback: false, online: true, run: randomUUID(), load: randomUUID(), err_msg: longMsg,
    status: 503, host_app: "chatgpt_android", platform: "android", browser: "chrome", app_build: "0123456789ab", os_major: 15,
    gpu_vendor: "qualcomm", webview: true, debug: false, device_class: "android", cores: 8, ram: 8, session_ms: 1000,
    first_infer_ms: 500, fetch_ms: 2000, view_id: randomUUID(), seq: 12, elapsed_ms: 123456 });
  const eight = Array.from({ length: 8 }, full);
  assert.ok(eight.every(validEvent));
  assert.ok(JSON.stringify(eight).length < 8192);
});

test("unknown label strings are sent as other, never as typed", async t => {
  const { m, events } = await page(t);
  m.opened("voice", "route");
  const timer = m.modelTimer("kokoro", { model_rev: "Avery's model", model_variant: "int3", runtime: "left-pad@1.0.0", load: "not-a-uuid" });
  timer.mark("start", { tool: "voice" });
  const [e] = events().filter(x => x.event === "model_load");
  assert.equal(e.model_rev, "other");
  assert.equal(e.model_variant, "other");
  assert.equal(e.runtime, "other");
  assert.match(e.load, UUID);
});
