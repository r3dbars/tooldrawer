import { readFileSync } from "node:fs";
import originModels from "./origin-models.json" with { type: "json" };
import clarityOrigin from "../shared/edit-video-clarity-origin.json" with { type: "json" };
import videoOrigins from "../shared/edit-video-origins.json" with { type: "json" };
import reframeOrigins from "../shared/reframe-origins.json" with { type: "json" };
import findMomentsOrigins from "../shared/find-moments-origins.json" with { type: "json" };
import identifySpeakersOrigins from "../shared/identify-speakers-origins.json" with { type: "json" };
import removeMusicOrigins from "../shared/remove-music-origins.json" with { type: "json" };
import manifestFiles from "../shared/model-files.json" with { type: "json" };
import upscaleModels from "../shared/upscale-model.json" with { type: "json" };

// Which pinned model file, weight variant and library a command ran, as the
// same fixed labels the website sends on td_model_load (docs/telemetry-reference.md,
// "Which model and runtime ran"). Facts about the package, never about input.
//
//   model_rev      <manifest key slug>-<first 7 hex of the pinned revision>,
//                  or of the file's SHA-256 when the entry has no revision
//   model_variant  q8 for quantized weights, compact for a decoded compact
//                  Kokoro download, bundled for RNNoise's weights compiled
//                  into its package, else fp32.
//                  Edit Video's transcriber is q4
//   runtime        <library>-<version> of the pinned inference package, or of
//                  the browser library in a video tool's page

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
  rnnoise: library("@shiguredo/rnnoise-wasm", "rnnoise"),
  // The two libraries in src/video-runtime/, which are not npm dependencies.
  // Keep equal to src/tools/edit-video/loads.js. tests/local-events.test.mjs checks.
  videoSpeech: "transformers-4-4-0-next-1",
  videoChecks: "ort-1-31-1",
});

// Edit Video's transcriber and Reframe Video's person detector are their
// largest files. Reframe can use the same verified weights in Chrome or
// in onnxruntime-node. The caller knows which one is running, even on fallback.
const videoModels = { ...reframeOrigins, ...videoOrigins, ...clarityOrigin };
const nativeOriginModels = { ...findMomentsOrigins, ...identifySpeakersOrigins, ...removeMusicOrigins };
const VIDEO_VARIANTS = { "cohere-transcribe-2.0-nano-ONNX": "q4", "ced-tiny": "q8" };
const videoLabels = (key, engine) => ({
  model_variant: VIDEO_VARIANTS[key] ?? "fp32",
  runtime: key === "cohere-transcribe-2.0-nano-ONNX" ? RUNTIMES.videoSpeech
    : engine === "node" ? RUNTIMES.onnx : RUNTIMES.videoChecks,
});

const entryFor = (key) => manifestFiles[key] ?? upscaleModels[key] ?? originModels[key] ?? nativeOriginModels[key] ?? videoModels[key];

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
export function modelIdentity(key, fileName, source, engine) {
  const entry = entryFor(key);
  const file = entry?.files?.[fileName];
  if (!file) return undefined;
  if (Object.hasOwn(videoModels, key)) return clean({ model_rev: revLabel(key), ...videoLabels(key, engine), bytes: Number(file.bytes) || 0 });
  const compact = source === "compact" || source === "compact-cache";
  // A converted file is named by its hash, so its key ends in -int8, -q4 or -fp16 instead.
  const model_variant = compact ? "compact" : /quantized/.test(fileName) || /-int8$/.test(key) ? "q8"
    : /_q4\./.test(fileName) || /-q4$/.test(key) ? "q4" : /-fp16$/.test(key) ? "fp16" : "fp32";
  // TinyCLIP can index in a browser or in Node. A cache hit alone tells us neither.
  const runtime = Object.hasOwn(findMomentsOrigins, key) ? undefined
    : Object.hasOwn(removeMusicOrigins, key) ? RUNTIMES.videoChecks : RUNTIMES.onnx;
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
  const revs = [manifestFiles, upscaleModels, originModels, nativeOriginModels, videoModels].flatMap(Object.keys).map(revLabel);
  return { model_revs: [...revs, bundledRnnoise().model_rev].filter(Boolean), runtimes: Object.values(RUNTIMES).filter(Boolean) };
}

function clean(out) {
  for (const k of Object.keys(out)) if (out[k] === undefined) delete out[k];
  return out;
}
