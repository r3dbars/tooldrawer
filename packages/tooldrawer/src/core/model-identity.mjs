import { readFileSync } from "node:fs";
import originModels from "./origin-models.json" with { type: "json" };
import manifest from "../shared/model-files.json" with { type: "json" };

// Which pinned model file, weight variant and library a command ran, as the
// same fixed labels the website sends on td_model_load (docs/telemetry.md,
// "Which model and runtime ran"). Facts about the package, never about input.
//
//   model_rev      <manifest key slug>-<first 7 hex of the pinned revision>,
//                  or of the file's SHA-256 when the entry has no revision
//   model_variant  q8 for quantized weights and Tesseract's integer file,
//                  compact for a decoded compact Kokoro download, bundled for
//                  RNNoise's weights compiled into its package, else fp32
//   runtime        <library>-<version> of the pinned inference package

const LABEL = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

const DEPENDENCIES = (() => {
  try {
    return JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")).dependencies ?? {};
  } catch {
    return {};
  }
})();
const pinned = (pkg) => String(DEPENDENCIES[pkg] ?? "").replace(/^[^\d]*/, "");
const label = (value) => (LABEL.test(value) ? value : undefined);
const library = (pkg, prefix) => (pinned(pkg) ? label(prefix + "-" + slug(pinned(pkg))) : undefined);

export const RUNTIMES = Object.freeze({
  onnx: library("onnxruntime-node", "ort-node"),
  tesseract: library("tesseract.js", "tesseract"),
  rnnoise: library("@shiguredo/rnnoise-wasm", "rnnoise"),
});

const entryFor = (key) => manifest[key] ?? originModels[key];

export function revLabel(key) {
  const entry = entryFor(key);
  // A runtime module pinned by npm version (RNNoise) is named by its package, not here.
  if (entry?.npm) return undefined;
  const hex = /^[0-9a-f]{7,}$/i.test(entry?.revision ?? "") ? entry.revision
    : Object.values(entry?.files ?? {}).map((f) => f?.sha256).find((h) => /^[0-9a-f]{64}$/i.test(h ?? ""));
  if (!hex) return undefined;
  return label(slug(key).slice(0, 32).replace(/-+$/, "") + "-" + hex.slice(0, 7).toLowerCase());
}

// The labels for one verified model file. `source` is where it came from
// (cache, compact-cache, compact or network). `bytes` lets a command that reads
// several files (weights, tokenizer, voice) name its largest one.
export function modelIdentity(key, fileName, source) {
  const entry = entryFor(key);
  const file = entry?.files?.[fileName];
  if (!file) return undefined;
  const compact = source === "compact" || source === "compact-cache";
  const model_variant = compact ? "compact" : key === "tesseract" || /quantized/.test(fileName) ? "q8" : "fp32";
  const runtime = key === "tesseract" ? RUNTIMES.tesseract : RUNTIMES.onnx;
  return clean({ model_rev: revLabel(key), model_variant, runtime, bytes: Number(file.bytes) || 0 });
}

// RNNoise ships its weights inside the pinned package, so the package version
// pins the weights too (the website names them the same way: rnnoise-weights-<version>, bundled).
export function bundledRnnoise() {
  const version = pinned("@shiguredo/rnnoise-wasm");
  return clean({ model_rev: version ? label("rnnoise-weights-" + slug(version)) : undefined, model_variant: "bundled",
    runtime: RUNTIMES.rnnoise, bytes: 0 });
}

// Every label this package can send, for the collector's test.
export function knownLabels() {
  const revs = [...Object.keys(manifest), ...Object.keys(originModels)].map(revLabel);
  return { model_revs: [...revs, bundledRnnoise().model_rev].filter(Boolean), runtimes: Object.values(RUNTIMES).filter(Boolean) };
}

function clean(out) {
  for (const k of Object.keys(out)) if (out[k] === undefined) delete out[k];
  return out;
}
