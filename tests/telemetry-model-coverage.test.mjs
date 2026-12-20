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
import { MODEL_VARIANTS, RUNTIMES, modelLabels } from "../src/telemetry/vocab.js";
import { validEvent } from "../src/worker/observability.js";
import { LABELS_OF as INFER_LABELS, TIMED, UPSCALE_QUICK_LABELS } from "../src/tools/inference.js";
import { LABELS_OF as VISUAL_LABELS, FALLBACK_LABELS_OF, MODEL_OF as VISUAL_MODEL_OF } from "../src/tools/visual.js";
import { sources } from "../src/tools/visual-model.js";
import { WORKFLOW_LABELS, WORKFLOW_MODEL_IDS } from "../src/tools/workflow-models.js";
import { LABELS as FORWARD_LABELS, KITTEN_LABELS } from "../src/tools/kokoro-js/forward.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = rel => readFileSync(path.join(ROOT, rel), "utf8");
const KEYS = ["model_rev", "model_variant", "runtime"];

function sourceFiles(dir = path.join(ROOT, "src")) {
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
  "src/tools/inference.js": { loaders: 1, labels: "LABELS_OF.speech / LABELS_OF.cutout" },
  "src/tools/compact-worker.js": { loaders: 2, labels: "inference.js LABELS_OF per job type, UPSCALE_QUICK_LABELS for upscale's quick model; Erase variant from the worker's `compact` note" },
  "src/tools/workflow-models.js": { loaders: 3, labels: "WORKFLOW_LABELS per type, through timeModel" },
  "src/tools/visual-model.js": { loaders: 5, labels: "visual.js LABELS_OF per tool, FALLBACK_LABELS_OF on a Grab fallback" },
  "src/tools/local-vision.js": { loaders: 1, labels: "modelLabels(\"tesseract\", \"q8\", tesseract.js)" },
  "src/tools/sound.js": { loaders: 1, labels: "DENOISE_LABELS: RNNoise weights bundled in the package" },
  "src/tools/sticker.js": { loaders: 1, labels: "modelLabels Face Landmarker fp16" },
  "src/tools/workflow-audio.js": { loaders: 1, labels: "modelLabels YAMNet fp32" },
  "src/tools/workflow-images.js": { loaders: 1, labels: "modelLabels BlazeFace fp16" },
  "src/tools/depth-map.js": { loaders: 1, labels: "depth-pop.js modelLabels Depth Anything V2 Small q8" },
  "src/tools/split-song.js": { loaders: 1, labels: "modelLabels HTDemucs v4 fp16" },
};

// Every modelTimer call outside metrics.js, per file, and the labels it spreads.
const TIMERS = {
  "src/tools/engine.js": 1,
  "src/tools/inference.js": 3,
  "src/tools/visual.js": 1,
  "src/tools/workflow-models.js": 1,
  "src/tools/local-vision.js": 1,
  "src/tools/sound.js": 2,
  "src/tools/sticker.js": 1,
  "src/tools/workflow-audio.js": 1,
  "src/tools/workflow-images.js": 1,
  "src/tools/depth-pop.js": 1,
  "src/tools/split-song.js": 1,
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
  assert.ok(labelCalls.length >= 25, `found ${labelCalls.length} modelLabels calls`);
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

test("every pinned model file is named by a modelLabels call", () => {
  const named = new Set();
  for (const { src, args } of labelCalls)
    for (const repo of options(splitArgs(args)[0], src) ?? []) named.add(MODEL_REVS[repo] ?? SOURCE_REVS[repo]);
  const pinned = new Set([...Object.values(MODEL_REVS), ...Object.values(SOURCE_REVS)]);
  const missing = [...pinned].filter(l => !named.has(l));
  assert.deepEqual(missing, [], "pinned model files whose loads send no model_rev");
});

test("every infer() job type has labels and a load timer", () => {
  const compact = read("src/tools/compact-worker.js");
  const spec = [...compact.matchAll(/(?:"([\w-]+)"|(\w+)): \[\s*"[\w.-]+\/[\w.-]+",\s*"[0-9a-f]{40}"/g)].map(m => m[1] ?? m[2]);
  // private-copy runs the client-check model.
  assert.match(compact, /type === "private-copy" \? "client-check" : type/);
  // quick is upscale's fallback model, not a job type: UPSCALE_QUICK_LABELS.
  assert.ok(spec.includes("quick"), "upscale's quick model");
  assert.deepEqual(Object.keys(UPSCALE_QUICK_LABELS).sort(), [...KEYS].sort(), "quick labels");
  const types = [...spec.filter(t => t !== "quick"), "private-copy", "speech", "cutout"];
  assert.ok(types.length >= 10, types.join());
  for (const type of types) {
    assert.deepEqual(Object.keys(INFER_LABELS[type] ?? {}).sort(), [...KEYS].sort(), `${type} labels`);
    if (type !== "speech") assert.ok(TIMED.has(type), `${type}: infer() has no load timer for it`);
  }
  // What Changed?, Wrong Client Check, Fit This Thread and Private Copy.
  for (const type of ["compare", "client-check", "fit-thread", "private-copy"]) assert.ok(TIMED.has(type), type);
  // Speech is timed by speechLoad, workflow types by timeModel.
  assert.match(read("src/tools/inference.js"), /modelTimer\("whisper", \{ backend: "wasm", \.\.\.LABELS_OF\.speech \}\)/);
  const workflowTypes = /\["handwriting","translate-subtitles","speaker-turns"\]/.exec(read("src/tools/inference.js"));
  assert.ok(workflowTypes, "workflow worker types");
  for (const type of [...JSON.parse(workflowTypes[0]), "cutout"]) {
    assert.ok(WORKFLOW_MODEL_IDS[type], type);
    assert.deepEqual(Object.keys(WORKFLOW_LABELS[type] ?? {}).sort(), [...KEYS].sort(), `${type} workflow labels`);
  }
});

test("every visual worker model has labels, including the Grab fallback", () => {
  for (const id of Object.keys(sources)) {
    assert.ok(VISUAL_MODEL_OF[id], id);
    assert.deepEqual(Object.keys(VISUAL_LABELS[id] ?? {}).sort(), [...KEYS].sort(), id);
    if (!Array.isArray(sources[id])) assert.deepEqual(Object.keys(FALLBACK_LABELS_OF[id] ?? {}).sort(), [...KEYS].sort(), `${id} fallback`);
  }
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
  const INFER_IDS = { speech: "whisper", cutout: "segment", cluster: "embed", compare: "embed", "fit-thread": "embed",
    "client-check": "ner", "private-copy": "ner", upscale: "upscale", trace: "vision", erase: "vision" };
  for (const [t, l] of Object.entries(INFER_LABELS)) add(`infer:${t}`, INFER_IDS[t], l);
  add("infer:upscale:quick", "upscale", UPSCALE_QUICK_LABELS);
  for (const [t, l] of Object.entries(WORKFLOW_LABELS)) add(`workflow:${t}`, WORKFLOW_MODEL_IDS[t], l);
  for (const [t, l] of Object.entries(VISUAL_LABELS)) add(`visual:${t}`, VISUAL_MODEL_OF[t], l);
  for (const [t, l] of Object.entries(FALLBACK_LABELS_OF)) add(`visual:${t}:fallback`, VISUAL_MODEL_OF[t], l);
  for (const [t, l] of Object.entries(FORWARD_LABELS)) add(`worker:${t}`, t, l);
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
