import { cachedKokoroQ8 } from "../kokoro-patch.js";
import { cachedModel } from "../cached-model.js";
import { parseModel } from "./model.js";
import { phonemes, groups } from "./english.js";
import { packVoice } from "../voice-pcm.js";
import lock from "../model-files.json" with { type: "json" };

const files = lock["Kokoro-82M-v1.0-ONNX"].files;
const utf8 = new TextDecoder();
const assetSpecs = new Map();
const LEXICON_HOSTS = ["cdn.jsdelivr.net", "fastly.jsdelivr.net"];
const LEXICON_PATH = "/npm/cmu-pronouncing-dictionary@3.0.0/index.js";
const LEXICON_PREFIX = "export const dictionary = ";
const LEXICON_OPTIONS = {
  integrity: "sha256-74srl20uWAG3VB68x3FPU40f+g67KGRSWVNuJma9KUg=",
  credentials: "omit",
};

function assetSpec(name) {
  let spec = assetSpecs.get(name);
  if (spec) return spec;
  const file = files[name];
  const hex = file.sha256;
  let bin = "";
  for (let i = 0; i < hex.length; i += 2) {
    bin += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16));
  }
  spec = {
    url: "https://models.tooldrawer.app/v1/" + hex + ".bin",
    options: {
      integrity: "sha256-" + btoa(bin),
      credentials: "omit",
    },
    bytes: file.bytes,
  };
  assetSpecs.set(name, spec);
  return spec;
}

// Native fetch integrity also works in opaque workers with no SubtleCrypto.
// No script, voiceover text or audio is sent to the model or dictionary host.
// Native fetch integrity can buffer the entire response before exposing a
// reader. Where Web Crypto is available, verify before parsing instead.
export async function downloadModel(spec, signal, progress) {
  const response = await fetch(spec.url, {
    credentials:"omit", referrerPolicy:"no-referrer", signal, cache:spec.options.cache,
  });
  if (!response.ok || !response.body) throw Error("Model download failed");
  const reader = response.body.getReader();
  const bytes = new Uint8Array(spec.bytes);
  let offset = 0, reported = 0;
  for (;;) {
    const {value, done} = await reader.read();
    if (done) break;
    if (offset + value.length > bytes.length) {
      await reader.cancel();
      throw Error("Model download too large");
    }
    bytes.set(value, offset);
    offset += value.length;
    if (offset - reported >= 500000 || offset === bytes.length) {
      progress({mb:offset / 1e6});
      reported = offset;
    }
  }
  if (offset !== bytes.length) throw Error("Model download incomplete");
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  if ("sha256-" + btoa(String.fromCharCode(...hash)) !== spec.options.integrity)
    throw Error("Model download integrity mismatch");
  return bytes;
}

// HTTP decoding precedes native integrity verification. Pin both representations
// to the same original ONNX bytes, even in cards without Web Crypto.
export async function compressedModel(spec, signal, progress) {
  const read = async url => {
    // The opaque card may have only the browser HTTP cache. The gzip URL
    // includes its digest and native SRI still verifies the decoded model.
    const cache = url !== spec.url ? "force-cache" : "no-store";
    const request = {...spec, url, options:{...spec.options, cache}};
    if (progress && signal && globalThis.crypto?.subtle) return downloadModel(request, signal, progress);
    progress?.({phase:"buffered-download", compressed:url !== spec.url});
    return verifiedAsset(request, signal);
  };
  try {
    return await read(spec.url + ".gz");
  } catch {
    signal?.throwIfAborted();
    return read(spec.url);
  }
}

async function fetchAsset(name, signal, progress) {
  const spec = assetSpec(name);
  const key = "https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main/" + name;
  return cachedModel(key, spec.options.integrity, spec.bytes, signal,
    () => loadAsset(name, spec, signal, progress),
    name.startsWith("voices/") ? "kokoro-voices" : "transformers-cache");
}

async function loadAsset(name, spec, signal, progress) {
  if (name === "onnx/model_quantized.onnx") {
    const rebuilt = await cachedKokoroQ8(files[name].sha256, globalThis, signal);
    if (rebuilt) return rebuilt;
  }
  if (files[name].gzip) return compressedModel(spec, signal, progress);
  if (progress) {
    if (signal && globalThis.crypto?.subtle) return downloadModel(spec, signal, progress);
    progress({phase:"buffered-download"});
  }
  return verifiedAsset(spec, signal);
}

async function verifiedAsset(spec, signal) {
  const response = await fetch(spec.url, signal ? {...spec.options, signal, referrerPolicy:"no-referrer"} : spec.options);
  if (!response.ok) throw Error("Model download failed");
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length !== spec.bytes) throw Error("Model download incomplete");
  return bytes;
}

// CMUdict data via cmu-pronouncing-dictionary (ISC). Read only the JSON object.
async function lexicon(signal) {
  const key = "https://" + LEXICON_HOSTS[0] + LEXICON_PATH;
  const data = await cachedModel(key, LEXICON_OPTIONS.integrity, 4699401, signal, async () => {
    for (const host of LEXICON_HOSTS) {
      try {
        const res = await fetch("https://" + host + LEXICON_PATH, { ...LEXICON_OPTIONS, cache:"force-cache", signal, referrerPolicy:"no-referrer" });
        if (res.ok) return new Uint8Array(await res.arrayBuffer());
      } catch { signal?.throwIfAborted(); }
    }
    throw Error("Dictionary download failed");
  });
  const body = utf8.decode(data);
  const pos = body.indexOf(LEXICON_PREFIX);
  if (pos === -1) throw Error("Dictionary download failed");
  return JSON.parse(body.slice(pos + LEXICON_PREFIX.length));
}

export function createVoiceRuntime(synthesize, progress, signal, assets) {
  // Only the workerless card passes a retry map. Never retain a pending
  // promise (it belongs to the old signal), text, graph state or audio.
  async function asset(name, report) {
    if (assets?.has(name)) return assets.get(name);
    const value = name === "dictionary" ? await lexicon(signal) : await fetchAsset(name, signal, report);
    signal?.throwIfAborted();
    assets?.set(name, value);
    return value;
  }
  let graph, vocab, dictionary;
  const voices = new Map();
  return async function run(input) {
    let voiceTask;
    if (!graph) {
      // Start the largest asset first. Parse as soon as its verified bytes
      // arrive, even if the dictionary is still waiting for its fallback CDN.
      const started = performance.now();
      let download_ms, init_ms;
      const weights = asset("onnx/model_quantized.onnx", progress).then(bytes => {
        const loaded = performance.now();
        download_ms = Math.round(loaded - started);
        const parsed = parseModel(bytes);
        init_ms = Math.round(performance.now() - loaded);
        return parsed;
      });
      if (!input.prepare && input.voice && !voices.has(input.voice)) {
        voiceTask = asset("voices/" + input.voice + ".bin");
        voiceTask.catch(() => {});
      }
      const [model, tokens, dict] = await Promise.all([
        weights,
        asset("tokenizer.json"),
        asset("dictionary"),
      ]);
      vocab = JSON.parse(utf8.decode(tokens)).model.vocab;
      dictionary = dict;
      graph = model;
      progress({ phase: "ready", mb:files["onnx/model_quantized.onnx"].bytes / 1e6,
        download_ms, init_ms, load_ms:Math.round(performance.now() - started) });
    }
    if (input.prepare) return {};
    const { text, voice } = input;
    if (!voices.has(voice)) {
      const voiceBytes = await (voiceTask || asset("voices/" + voice + ".bin"));
      voices.set(voice, new Float32Array(voiceBytes.buffer));
    }
    const styles = voices.get(voice);
    const parts = groups(phonemes(text, dictionary, voice[0] === "b"), vocab);
    const partCount = parts.length;
    const nodeCount = graph.nodes.length;
    let samples;
    if (partCount === 1) {
      const ids = parts[0];
      const styleOffset = (ids.length - 2) * 256;
      samples = await synthesize(graph, ids, styles.subarray(styleOffset, styleOffset + 256), (i) => {
        if (i % 100 === 0) progress({ phase: "synthesis", fraction: i / nodeCount });
      });
    } else {
      const audio = new Array(partCount);
      let total = 0;
      for (let index = 0; index < partCount; index++) {
        const ids = parts[index];
        const styleOffset = (ids.length - 2) * 256;
        const pcm = await synthesize(graph, ids, styles.subarray(styleOffset, styleOffset + 256), (i) => {
          if (i % 100 === 0) progress({ phase: "synthesis", fraction: (index + i / nodeCount) / partCount });
        });
        audio[index] = pcm;
        total += pcm.length;
      }
      samples = new Float32Array(total);
      let offset = 0;
      for (let index = 0; index < partCount; index++) {
        const pcm = audio[index];
        samples.set(pcm, offset);
        offset += pcm.length;
      }
    }
    return packVoice(samples, 24000);
  };
}
