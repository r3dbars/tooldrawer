// Every place src loads a model names exactly what ran: each load site is
// listed below with how its td_model_load timeline gets `model_rev`,
// `model_variant` and `runtime`. A new loader, a new modelTimer, a new pinned
// model or a new worker job type that is not labelled fails here, so CI catches
// a model added without labels. Source scans only; nothing is fetched.
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MODEL_REVS, SOURCE_REVS, RUNTIME_LABELS } from "../src/telemetry/model-labels.js";
import { MODEL_IDS, MODEL_VARIANTS, RUNTIMES, modelLabels } from "../src/telemetry/vocab.js";
import { validEvent } from "../src/worker/event-schema.js";
import { LABELS_OF as INFER_LABELS } from "../src/tools/inference.js";
import { LABELS_OF as VIDEO_LABELS, MODEL_OF as VIDEO_MODELS } from "../src/tools/edit-video/loads.js";
import { LABELS_OF as REFRAME_LABELS, MODEL_OF as REFRAME_MODELS } from "../src/tools/reframe-video/loads.js";
import { CHECKS as VIDEO_CHECKS } from "../src/tools/edit-video/precise.js";
import { LABELS as FORWARD_LABELS, KITTEN_LABELS } from "../src/tools/kokoro-js/forward.js";
import { RUNTIME_PIN } from "../scripts/model-labels.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = rel => readFileSync(path.join(ROOT, rel), "utf8");
const KEYS = ["model_rev", "model_variant", "runtime"];

function sourceFiles(dir = path.join(ROOT, "src/")) {
  const out = [];
  for (const d of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, d.name);
    if (d.isDirectory()) out.push(...sourceFiles(p));
    else if (/\.m?js$/.test(d.name) && !d.name.includes(".generated.")) out.push(p);
  }
  return out;
}
// Source without whole-line comments, so a comment that names a loader is not a load.
// Blank lines keep line numbers.
const code = src => src.split("\n").map(l => /^\s*(\/\/|\*|\/\*)/.test(l) ? "" : l).join("\n");

// Calls that create a model session or start an in-repo engine's load.
const LOADER = /InferenceSession\.create\(|\bpipeline\(|\.from_pretrained\(|createFromOptions\(|createFromModelBuffer\(|loadAndCompile\(|Rnnoise\.load\(|createWorker\(|loadRecorder\(/g;

// Each file that loads a model, how many loader calls it has, and where its
// labels come from. Adding a loader means adding or updating a row here.
const LOAD_SITES = {
  "src/tools/engine-runtime.js": { loaders: 2, labels: "engine.js labelsOf: Kokoro fp32/q8 kokoro-js, Moonshine q8 transformers" },
  "src/tools/kitten.js": { loaders: 1, labels: "worker records with `nano`; forward.js KITTEN_LABELS, engine.js labelsOf" },
  "src/tools/kokoro-js/runtime.js": { loaders: 2, labels: "forward.js LABELS.kokoro (q8, tooldrawer-js)" },
  "src/tools/kokoro-js/telemetry.js": { loaders: 1, labels: "the recorder itself; records go through forward.js LABELS" },
  "src/tools/moonshine-js/runtime.js": { loaders: 1, labels: "forward.js LABELS.moonshine (q8, tooldrawer-js)" },
  "src/tools/inference.js": { loaders: 2, labels: "LABELS_OF.cutout; IS-Net, the cutout's second opinion, LABELS_OF[\"cutout-second\"]" },
  "src/tools/cutout-gpu.js": { loaders: 2, labels: "inference.js LABELS_OF: cutout-gpu fp16, cutout-gpu32 fp32; IS-Net, LABELS_OF[\"cutout-second-gpu\"]" },
  "src/tools/compact-worker.js": { loaders: 1, labels: "inference.js LABELS_OF.upscale" },
  "src/tools/upscale-gpu.js": { loaders: 1, labels: "inference.js LABELS_OF[\"upscale-gpu\"]" },
  "src/tools/denoise-simd.js": { loaders: 2, labels: "sound.js DENOISE_LABELS: RNNoise weights bundled in the package" },
  "src/tools/edit-video/precise.js": { loaders: 2, labels: "loads.js LABELS_OF: the transcriber q4 transformers, each detector onnxruntime" },
  "src/tools/reframe-video/accelerate.js": { loaders: 2, labels: "loads.js LABELS_OF: dfine and lr-asd GPU/CPU wrapper" },
  "src/tools/reframe-video/asd.js": { loaders: 3, labels: "loads.js LABELS_OF: lr-asd (two halves of one model) and silero" },
  "src/tools/reframe-video/detectors.js": { loaders: 2, labels: "loads.js LABELS_OF: yunet and dfine" },
  "src/tools/reframe-video/shots.js": { loaders: 2, labels: "loads.js LABELS_OF: leanscene (two files of one model)" },
  "src/tools/find-moments/worker.js": { loaders: 1, labels: "find-moments/assets.js FIND_MOMENTS_MODEL_LABELS: TinyCLIP q8 onnxruntime-web" },
  "src/tools/identify-speakers/worker.js": { loaders: 1, labels: "identify-speakers/assets.js IDENTIFY_SPEAKERS_MODEL_LABELS: Nemotron-3 q4 onnxruntime-web" },
  "src/tools/remove-music/worker.js": { loaders: 1, labels: "remove-music/assets.js REMOVE_MUSIC_MODEL_LABELS: SCNet fp32 onnxruntime-web" },
};

// Every modelTimer call outside metrics.js, per file, and the labels it spreads.
const TIMERS = {
  "src/tools/edit-video/loads.js": 1,
  "src/tools/engine.js": 1,
  "src/tools/inference.js": 3,
  "src/tools/reframe-video/loads.js": 1,
  "src/tools/worker-load.js": 1,
  "src/tools/sound.js": 2,
};
const SPREADS = /\.\.\.(?:modelLabels\(|LABELS_OF[[.]|WORKFLOW_LABELS\[|DENOISE_LABELS\b|labels\b)/;

// The argument text of each `name(` call in src, up to its closing parenthesis.
function calls(src, name) {
  const out = [];
  const re = new RegExp(`(?<!\\w)${name}\\(`, "g");
  for (const m of src.matchAll(re)) {
    let depth = 1, i = m.index + m[0].length;
    const start = i;
    for (; i < src.length && depth; i++) {
      if (src[i] === "(") depth++;
      else if (src[i] === ")") depth--;
    }
    out.push({ args: src.slice(start, i - 1), at: src.slice(0, m.index).split("\n").length });
  }
  return out;
}
// Split call arguments at top-level commas.
function splitArgs(text) {
  const out = [];
  let depth = 0, cur = "", quote = null;
  for (const ch of text) {
    if (quote) { cur += ch; if (ch === quote) quote = null; continue; }
    if (ch === '"' || ch === "'" || ch === "`") quote = ch;
    else if ("([{".includes(ch)) depth++;
    else if (")]}".includes(ch)) depth--;
    if (ch === "," && depth === 0) { out.push(cur.trim()); cur = ""; } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}
// The values an argument can take: a string literal, a constant defined in the
// file, or each branch of a ternary of those. Null for anything else.
function options(arg, src) {
  const ternary = /^[^"]*?(?:"[^"]*"[^"?]*)*\s\?\s([\s\S]+)$/.exec(arg);
  const branches = ternary ? ternary[1].split(/\s:\s/) : [arg];
  const out = [];
  for (let b of branches) {
    b = b.trim();
    const literal = /^"([^"]*)"$/.exec(b);
    if (literal) { out.push(literal[1]); continue; }
    const constant = /^[A-Z_]+$/.test(b) && new RegExp(`\\b${b} = "([^"]+)"`).exec(src);
    if (constant) { out.push(constant[1]); continue; }
    return null;
  }
  return out;
}

const files = sourceFiles().map(p => ({ rel: path.relative(ROOT, p), src: readFileSync(p, "utf8") }));
const labelCalls = [];
for (const { rel, src } of files) {
  if (rel === "src/telemetry/vocab.js") continue;
  for (const c of calls(code(src), "modelLabels")) labelCalls.push({ rel, src, ...c });
}

test("every model loader in src is a listed load site", () => {
  const found = {};
  for (const { rel, src } of files) {
    const n = [...code(src).matchAll(LOADER)].length;
    if (n) found[rel] = n;
  }
  const expected = Object.fromEntries(Object.entries(LOAD_SITES).map(([f, s]) => [f, s.loaders]));
  assert.deepEqual(found, expected, "a model loader was added or removed: list it in LOAD_SITES with its labels");
});

test("every modelTimer call spreads model labels", () => {
  const found = {};
  for (const { rel, src } of files) {
    if (rel === "src/ui/metrics.js") continue;
    for (const c of calls(code(src), "modelTimer")) {
      found[rel] = (found[rel] ?? 0) + 1;
      assert.match(c.args, SPREADS, `${rel}:${c.at} modelTimer without model labels`);
    }
  }
  assert.deepEqual(found, TIMERS, "a load timer was added or removed: list it in TIMERS");
  // engine.js passes labels into its timer helper from labelsOf.
  assert.match(read("src/tools/engine.js"), /timer\(modelOf\(input\), backendOf\(gpu, input\), attemptNo, labelsOf\(input, gpu\)\)/);
});

test("every modelLabels call names a pinned file, a variant and a pinned library", () => {
  assert.ok(labelCalls.length >= 10, `found ${labelCalls.length} modelLabels calls`);
  for (const { rel, src, args, at } of labelCalls) {
    const where = `${rel}:${at}`;
    const parts = splitArgs(args);
    assert.equal(parts.length, 3, `${where}: modelLabels takes a file, a variant and a library`);
    const [repos, variants, libs] = parts.map(p => options(p, src));
    assert.ok(repos && variants && libs, `${where}: arguments must be literals or file constants: ${args}`);
    for (const repo of repos) assert.ok(Object.hasOwn(MODEL_REVS, repo) || Object.hasOwn(SOURCE_REVS, repo), `${where}: ${repo} is not pinned`);
    for (const v of variants) assert.ok(MODEL_VARIANTS.includes(v) && v !== "other", `${where}: variant ${v}`);
    for (const lib of libs) assert.ok(RUNTIME_LABELS[lib] || (RUNTIMES.includes(lib) && lib !== "other"), `${where}: ${lib} is not pinned`);
    for (const repo of repos) for (const v of variants) for (const lib of libs)
      assert.deepEqual(Object.keys(modelLabels(repo, v, lib)).sort(), [...KEYS].sort(), `${where}: ${repo} ${v} ${lib}`);
  }
});

test("reports name the library versions that really load", () => {
  // Workers are sent as text and cannot import a version, so each one is typed twice.
  // A label is the bare "package@version". An address has more around it.
  const labels = {}, loads = {};
  for (const { npm } of Object.values(JSON.parse(read("src/tools/model-files.json")))) if (npm) loads[npm] = "src/tools/model-files.json";
  for (const { rel, src } of files) {
    if (rel === "src/telemetry/model-labels.js") continue; // Made from both.
    const text = code(src);
    for (const { 0: pin, index } of text.matchAll(RUNTIME_PIN)) {
      const bare = text[index - 1] === '"' && text[index + pin.length] === '"';
      (bare ? labels : loads)[pin] = rel;
    }
  }
  // These two are built into public/edit-video-runtime/ for the video tools, from package.json
  // and from the commit in scripts/edit-video-runtime.mjs.
  const built = { "onnxruntime-web": "ort.wasm.min.mjs", "@huggingface/transformers": "transformers.min.js" };
  for (const [pin, rel] of Object.entries(labels)) {
    const at = pin.lastIndexOf("@"), file = built[pin.slice(0, at)];
    assert.ok(loads[pin] || (file && read("public/edit-video-runtime/" + file).includes(`"${pin.slice(at + 1)}"`)),
      `${rel} reports ${pin}, but nothing loads it. Name the version that loads now.`);
  }
  // kokoro-js 1.2.1 brings this copy itself, and its reports name kokoro-js.
  delete loads["@huggingface/transformers@3.5.1"];
  for (const [pin, rel] of Object.entries(loads)) assert.ok(labels[pin], `${rel} loads ${pin}, but no report names it`);
});

test("every pinned model file is named by a modelLabels call", () => {
  const named = new Set();
  for (const { src, args } of labelCalls)
    for (const repo of options(splitArgs(args)[0], src) ?? []) named.add(MODEL_REVS[repo] ?? SOURCE_REVS[repo]);
  const pinned = new Set([...Object.values(MODEL_REVS), ...Object.values(SOURCE_REVS)]);
  const missing = [...pinned].filter(l => !named.has(l));
  assert.deepEqual(missing, [], "pinned model files whose loads send no model_rev");
});

test("every infer() job type has labels", () => {
  assert.deepEqual(Object.keys(INFER_LABELS).sort(), ["cutout", "cutout-gpu", "cutout-gpu32", "cutout-second", "cutout-second-gpu", "upscale", "upscale-gpu"]);
  for (const [type, labels] of Object.entries(INFER_LABELS))
    assert.deepEqual(Object.keys(labels).sort(), [...KEYS].sort(), type);
});

test("every model the Edit Video worker starts has a model ID and labels", () => {
  const started = ["speech", ...VIDEO_CHECKS].sort();
  assert.deepEqual(Object.keys(VIDEO_LABELS).sort(), started);
  assert.deepEqual(Object.keys(VIDEO_MODELS).sort(), started);
  for (const name of started) {
    assert.deepEqual(Object.keys(VIDEO_LABELS[name]).sort(), [...KEYS].sort(), name);
    assert.ok(MODEL_IDS.includes(VIDEO_MODELS[name]) && VIDEO_MODELS[name] !== "other", name);
  }
  // The labels name the versions the worker is really built with.
  const runtime = read("src/tools/edit-video/loads.js");
  const ort = JSON.parse(read("node_modules/onnxruntime-web/package.json")).version;
  assert.ok(runtime.includes(`"onnxruntime-web@${ort}"`), `onnxruntime-web is ${ort}`);
});

test("every model the Reframe Video worker starts has a model ID and labels", () => {
  // The worker names each model in the notes it posts, and loads.js turns the names into reports.
  const pinned = Object.keys(JSON.parse(read("src/tools/reframe-video/origins.json")));
  assert.deepEqual(Object.keys(REFRAME_LABELS).sort(), Object.keys(REFRAME_MODELS).sort());
  assert.equal(Object.keys(REFRAME_MODELS).length, pinned.length, "one name for each pinned model");
  const worker = files.filter(f => /^src\/tools\/reframe-video\/(?!loads\.js|analyze\.js)/.test(f.rel)).map(f => code(f.src)).join("\n");
  for (const name of Object.keys(REFRAME_MODELS)) {
    assert.ok(worker.includes(`"${name}"`), `the worker never says ${name}`);
    assert.deepEqual(Object.keys(REFRAME_LABELS[name]).sort(), [...KEYS].sort(), name);
    assert.ok(MODEL_IDS.includes(REFRAME_MODELS[name]) && REFRAME_MODELS[name] !== "other", name);
  }
  const ort = JSON.parse(read("node_modules/onnxruntime-web/package.json")).version;
  assert.ok(read("src/tools/reframe-video/loads.js").includes(`"onnxruntime-web@${ort}"`), `onnxruntime-web is ${ort}`);
});

test("every forwarded worker record's model has labels", () => {
  const ids = new Set();
  for (const rel of ["src/tools/kitten.js", "src/tools/kokoro-js/runtime.js", "src/tools/kokoro-js/telemetry.js",
    "src/tools/kokoro-js/accelerator.js", "src/tools/moonshine-js/runtime.js"]) {
    const src = read(rel);
    for (const m of src.matchAll(/model_id: "([a-z_]+)"/g)) ids.add(m[1]);
    for (const m of src.matchAll(/loadRecorder\("([a-z_]+)"/g)) ids.add(m[1]);
    for (const m of src.matchAll(/model_id = "([a-z_]+)"/g)) ids.add(m[1]);
  }
  assert.deepEqual([...ids].sort(), ["kitten", "kokoro", "moonshine"]);
  for (const id of ids) assert.deepEqual(Object.keys(FORWARD_LABELS[id]).sort(), [...KEYS].sort(), id);
  // Kitten records name their file, and each file has its own labels.
  assert.match(read("src/tools/kitten.js"), /nano: nano08 \? "0\.8" : "0\.2"/);
  assert.notEqual(KITTEN_LABELS["0.8"].model_rev, KITTEN_LABELS["0.2"].model_rev);
});

test("every label set passes the collector, and the coverage table prints", () => {
  const rows = [];
  const add = (where, model_id, labels) => {
    const e = { event: "model_load", action: "ready", tool: "voice", surface: "web", edition: "full", visit: randomUUID(),
      id: randomUUID(), model_id, backend: "wasm", load: randomUUID(), basic: true, ...labels };
    assert.equal(validEvent(e), true, `${where} ${JSON.stringify(labels)}`);
    rows.push([where, model_id === "other" ? "-" : model_id, labels.model_rev, labels.model_variant, labels.runtime]);
  };
  const INFER_IDS = { cutout: "segment", "cutout-gpu": "segment", "cutout-gpu32": "segment", upscale: "upscale", "upscale-gpu": "upscale", "cutout-second": "segment", "cutout-second-gpu": "segment" };
  for (const [t, l] of Object.entries(INFER_LABELS)) add(`infer:${t}`, INFER_IDS[t], l);
  for (const [t, l] of Object.entries(FORWARD_LABELS)) add(`worker:${t}`, t, l);
  for (const [t, l] of Object.entries(VIDEO_LABELS)) add(`edit-video:${t}`, VIDEO_MODELS[t], l);
  for (const [t, l] of Object.entries(REFRAME_LABELS)) add(`reframe-video:${t}`, REFRAME_MODELS[t], l);
  add("worker:kitten:0.8", "kitten", KITTEN_LABELS["0.8"]);
  for (const { rel, src, args, at } of labelCalls) {
    const [repos, variants, libs] = splitArgs(args).map(p => options(p, src));
    for (const repo of repos) for (const v of variants) for (const lib of libs) add(`${rel.replace("src/tools/", "")}:${at}`, "other", modelLabels(repo, v, lib));
  }
  const unique = [...new Map(rows.map(r => [r.join("|"), r])).values()];
  console.log("\nModel load label coverage (site, model_id, model_rev, model_variant, runtime):");
  for (const r of unique) console.log("  " + r.join("  "));
  console.log(`  ${Object.keys(LOAD_SITES).length} loader files, ${Object.values(TIMERS).reduce((a, b) => a + b)} modelTimer calls, ${labelCalls.length} modelLabels calls, all labelled.`);
});
