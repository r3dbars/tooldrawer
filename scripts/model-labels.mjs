#!/usr/bin/env node
// Writes src/telemetry/model-labels.js: fixed telemetry labels for the model
// files pinned in src/tools/model-files.json and in source (`model_rev`) and
// the inference library versions pinned in src (`runtime`). The collector
// accepts only these labels, so a new pin or a version bump must regenerate
// this file.
//
//   node scripts/model-labels.mjs          write the module
//   node scripts/model-labels.mjs --check  exit 1 if it is out of date
//
// `npm run add-model` runs this after it changes the manifest. The model
// identity test runs --check, so a source pin or version bump that was not
// regenerated fails CI.
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isMain, readArgs } from "./args.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const OUT = path.join(ROOT, "src/telemetry/model-labels.js");
const MANIFEST = path.join(ROOT, "src/tools/model-files.json");

// Inference libraries worth naming, with the short prefix each label uses.
// Other pinned packages (PDF, zip, GIF helpers) never run a model.
export const RUNTIME_PACKAGES = {
  "onnxruntime-web": "ort",
  "@huggingface/transformers": "transformers",
  "kokoro-js": "kokoro-js",
  "phonon-tts": "phonon",
  "@mediapipe/tasks-vision": "mediapipe-vision",
  "@mediapipe/tasks-audio": "mediapipe-audio",
  "@shiguredo/rnnoise-wasm": "rnnoise",
  "@litertjs/core": "litert",
};

// Runtime packages whose model weights are compiled into the package itself,
// so the package version pins the weights: `<prefix>-<version>`.
export const BUNDLED_WEIGHTS = { "@shiguredo/rnnoise-wasm": "rnnoise-weights" };

const LABEL = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const slug = s => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

// `<repo slug>-<first 7 hex of the pinned revision>`. An entry pinned by a
// base URL instead of a revision uses its first file's SHA-256.
export function revLabel(key, entry) {
  const hex = /^[0-9a-f]{7,}$/i.test(entry?.revision ?? "") ? entry.revision
    : Object.values(entry?.files ?? {}).map(f => f?.sha256).find(h => /^[0-9a-f]{64}$/i.test(h ?? ""));
  if (!hex) throw new Error(`${key}: no revision or file SHA-256 to label`);
  return pinLabel(key, key, hex);
}

// A label from a name and a hex pin: `<name slug>-<first 7 hex>`.
function pinLabel(key, name, hex) {
  const label = slug(name).slice(0, 32).replace(/-+$/, "") + "-" + hex.slice(0, 7).toLowerCase();
  if (!LABEL.test(label)) throw new Error(`${key}: label ${label} is not a fixed telemetry label`);
  return label;
}

export function runtimeLabel(spec) {
  const at = spec.lastIndexOf("@");
  const prefix = RUNTIME_PACKAGES[spec.slice(0, at)];
  if (!prefix || at <= 0) throw new Error(`${spec}: not a known inference library`);
  const label = prefix + "-" + slug(spec.slice(at + 1));
  if (!LABEL.test(label)) throw new Error(`${spec}: label ${label} is not a fixed telemetry label`);
  return label;
}

function sourceFiles(dir) {
  const out = [];
  for (const d of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, d.name);
    if (d.isDirectory()) out.push(...sourceFiles(p));
    // Build output (*.generated.js) repeats src and can be stale.
    else if (/\.(m?js|html)$/.test(d.name) && !d.name.includes(".generated.") && p !== OUT) out.push(p);
  }
  return out;
}

// `<package>@<x.y.z>` (or a prerelease, `x.y.z-next.1`) of a known inference library.
const names = Object.keys(RUNTIME_PACKAGES).map(n => n.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")).join("|");
export const RUNTIME_PIN = new RegExp(`(?<![\\w.-])(?:${names})@\\d+\\.\\d+\\.\\d+(?:-[a-z]+\\.\\d+)?(?![\\w])`, "g");

// Every version of them pinned in src.
export function pinnedRuntimes(root = ROOT) {
  const found = new Set();
  for (const file of sourceFiles(path.join(root, "src")))
    for (const [pin] of readFileSync(file, "utf8").matchAll(RUNTIME_PIN)) found.add(pin);
  return [...found].sort();
}

// Model files pinned in source outside the manifest, each under a key that
// modelLabels() takes:
// - a Hugging Face repo at a full commit, written `owner/repo/resolve/<sha>/`
//   or as a `"owner/repo", "<sha>"` (or `"owner/repo": "<sha>"`) pair. Key
//   `owner/repo`, label `<repo slug>-<sha prefix>`.
// - a MediaPipe file pinned by URL and SHA-256
//   (`storage.googleapis.com/mediapipe-models/<task>/<model>/...`, then the
//   digest). Key `mediapipe-models/<model>`, label `<model slug>-<sha prefix>`.
// - the video tools' files, pinned in their own manifests (VIDEO_PINS). Key
//   `owner/repo`, or the entry's own key when a base URL pins it.
// - weights compiled into a pinned runtime package (BUNDLED_WEIGHTS). Key the
//   `package@version` pin, label `<prefix>-<version>`.
// A key pinned at two revisions is an error: give each its own key.
const HF_PIN = /(?<![\w.-])([A-Za-z0-9][\w.-]*\/[\w.-]+)\/resolve\/([0-9a-f]{40})\//g;
const HF_PAIR = /"([A-Za-z0-9][\w.-]*\/[\w.-]+)"\s*[:,]\s*"([0-9a-f]{40})"/g;
const VIDEO_PINS = [
  "src/tools/edit-video/origins.json",
  "src/tools/edit-video/clarity-origin.json",
  "src/tools/reframe-video/origins.json",
  "src/tools/find-moments/origins.json",
  "src/tools/identify-speakers/origins.json",
  "src/tools/remove-music/origins.json",
];
const MP_PIN = /storage\.googleapis\.com\/mediapipe-models\/[\w-]+\/([\w-]+)\/[\w-]+\/\d+\/[\w.-]+"\s*,\s*"([0-9a-f]{64})"/g;

export function sourcePins(root = ROOT, runtimes = pinnedRuntimes(root)) {
  const pins = new Map();
  const add = (key, label, where) => {
    const had = pins.get(key);
    if (had && had.label !== label) throw new Error(`${key} is pinned twice: ${had.where} and ${where}`);
    pins.set(key, { label, where });
  };
  for (const file of sourceFiles(path.join(root, "src"))) {
    const src = readFileSync(file, "utf8"), where = path.relative(root, file);
    for (const re of [HF_PIN, HF_PAIR])
      for (const [, key, rev] of src.matchAll(re)) add(key, pinLabel(key, key.split("/")[1], rev), where);
    for (const [, model, sha] of src.matchAll(MP_PIN)) add("mediapipe-models/" + model, pinLabel(model, model, sha), where);
  }
  const webPin = path.join(root, "src/tools/upscale-model.json");
  const webModels = existsSync(webPin) ? JSON.parse(readFileSync(webPin, "utf8")) : {};
  for (const [key, { repo, revision }] of Object.entries(webModels))
    add(repo, pinLabel(repo, key, revision), "src/tools/upscale-model.json");
  for (const where of VIDEO_PINS) {
    if (!existsSync(path.join(root, where))) continue;
    for (const [key, entry] of Object.entries(JSON.parse(readFileSync(path.join(root, where), "utf8"))))
      add(entry.base ? key : entry.repo ?? "onnx-community/" + key, revLabel(key, entry), where);
  }
  for (const spec of runtimes) {
    const at = spec.lastIndexOf("@"), prefix = BUNDLED_WEIGHTS[spec.slice(0, at)];
    if (!prefix) continue;
    const label = prefix + "-" + slug(spec.slice(at + 1));
    if (!LABEL.test(label)) throw new Error(`${spec}: label ${label} is not a fixed telemetry label`);
    add(spec, label, "package");
  }
  return Object.fromEntries([...pins].sort(([a], [b]) => a < b ? -1 : 1).map(([k, v]) => [k, v.label]));
}

export function render(manifest = JSON.parse(readFileSync(MANIFEST, "utf8")), runtimes = pinnedRuntimes(), pins = sourcePins(ROOT, runtimes)) {
  // A runtime module pinned by npm version (RNNoise) is named by its package:
  // RUNTIME_LABELS, and SOURCE_REVS for weights compiled into it. It gets no
  // manifest label of its own.
  const revs = Object.keys(manifest).filter(k => !manifest[k].npm).sort().map(k => [k, revLabel(k, manifest[k])]);
  const libs = runtimes.map(s => [s, runtimeLabel(s)]);
  const sources = Object.entries(pins);
  const seen = new Set();
  for (const [, l] of [...revs, ...libs]) {
    if (seen.has(l)) throw new Error(`duplicate label ${l}`);
    seen.add(l);
  }
  // A source pin of a manifest file (same repo and revision) shares its
  // label. Any other repeat names two different files.
  const manifestLabels = new Set(revs.map(([, l]) => l)), own = new Set();
  for (const [key, l] of sources) {
    if (manifestLabels.has(l)) continue;
    if (seen.has(l) || own.has(l)) throw new Error(`duplicate label ${l} (${key})`);
    own.add(l);
  }
  const obj = pairs => "/* @__PURE__ */ Object.freeze({\n" + pairs.map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)},\n`).join("") + "})";
  return `// Generated by scripts/model-labels.mjs. Do not edit: run
// \`node scripts/model-labels.mjs\` after changing src/tools/model-files.json,
// a model pinned in source or a pinned inference library version.

// Manifest key -> \`model_rev\` label (repo slug and pinned revision prefix).
export const MODEL_REVS = ${obj(revs)};

// Model pinned in src outside the manifest -> \`model_rev\` label. Keys are
// \`owner/repo\` at a commit, \`mediapipe-models/<model>\` pinned by digest, or
// the \`package@version\` whose package carries its own weights.
export const SOURCE_REVS = ${obj(sources)};

// Pinned \`package@version\` -> \`runtime\` label.
export const RUNTIME_LABELS = ${obj(libs)};
`;
}

if (isMain(import.meta)) {
  const { check } = readArgs(null, import.meta, { check: { type: "boolean" } });
  const next = render();
  let current = "";
  try { current = readFileSync(OUT, "utf8"); } catch {}
  if (check) {
    if (current !== next) {
      console.error("src/telemetry/model-labels.js is out of date. Run: node scripts/model-labels.mjs");
      process.exit(1);
    }
    console.log("Model telemetry labels are up to date.");
  } else if (current === next) console.log("Model telemetry labels already up to date.");
  else {
    writeFileSync(OUT, next);
    console.log("Wrote src/telemetry/model-labels.js.");
  }
}
