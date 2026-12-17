import { cachedKokoroQ8 } from "../kokoro-patch.js";
import { cachedModel } from "../cached-model.js";
import { parseModel } from "./model.js";
import { phonemes, groups } from "./english.js";
import { packVoice } from "../voice-pcm.js";
import lock from "../model-files.json" with { type: "json" };
import { isAbort, loadRecorder, recordError, setTelemetrySink, tagError, withCode } from "./telemetry.js";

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
// `load` is an optional loadRecorder for telemetry. It never changes the transfer.
export async function downloadModel(spec, signal, progress, load) {
  const response = await fetch(spec.url, {
    credentials:"omit", referrerPolicy:"no-referrer", signal, cache:spec.options.cache,
  });
  if (!response.ok || !response.body)
    throw withCode(Error("Model download failed"), response.ok ? "not_supported" : undefined, response.status);
  const reader = response.body.getReader();
  const bytes = new Uint8Array(spec.bytes);
  let offset = 0, reported = 0;
  for (;;) {
    const {value, done} = await reader.read();
    if (done) break;
    if (offset + value.length > bytes.length) {
      await reader.cancel();
      throw withCode(Error("Model download too large"), "size_mismatch");
    }
    bytes.set(value, offset);
    offset += value.length;
    if (offset - reported >= 500000 || offset === bytes.length) {
      progress({mb:offset / 1e6});
      reported = offset;
    }
  }
  if (offset !== bytes.length) throw withCode(Error("Model download incomplete"), "truncated");
  load?.mark("fetch_done", {bytes_mb:offset / 1e6, status:response.status, transfer:"stream"});
  const hashed = performance.now();
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  if ("sha256-" + btoa(String.fromCharCode(...hash)) !== spec.options.integrity)
    throw tagError(withCode(Error("Model download integrity mismatch"), "hash_mismatch"), "model_verify");
  load?.mark("verify_done", {}, performance.now() - hashed);
  return bytes;
}

// HTTP decoding precedes native integrity verification. Pin both representations
// to the same original ONNX bytes, even in cards without Web Crypto.
export async function compressedModel(spec, signal, progress, load) {
  const read = async url => {
    // The opaque card may have only the browser HTTP cache. The gzip URL
    // includes its digest and native SRI still verifies the decoded model.
    const cache = url !== spec.url ? "force-cache" : "no-store";
    const request = {...spec, url, options:{...spec.options, cache}};
    if (progress && signal && globalThis.crypto?.subtle) return downloadModel(request, signal, progress, load);
    progress?.({phase:"buffered-download", compressed:url !== spec.url});
    return verifiedAsset(request, signal, load);
  };
  try {
    return await read(spec.url + ".gz");
  } catch (error) {
    signal?.throwIfAborted();
    // The uncompressed copy still loads. Keep why the compressed one did not.
    recordError("model_fetch", error, "kokoro", {fallback:true, transfer:"gzip"});
    return read(spec.url);
  }
}

// Fixed asset labels for telemetry. Voice files are one label, never a name.
const assetLabel = name => name.startsWith("voices/") ? "voice" : name.startsWith("onnx/") ? "weights" : "tokenizer";

// Only the weights pass `load`: their fetch, cache and verify stages make the
// load timeline. Every asset tags its own failure with the asset label.
async function fetchAsset(name, signal, progress, load) {
  const spec = assetSpec(name);
  const key = "https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main/" + name;
  let missed = false;
  load?.mark("fetch_start");
  try {
    const bytes = await cachedModel(key, spec.options.integrity, spec.bytes, signal,
      () => {
        missed = true;
        load?.mark("cache_miss");
        return loadAsset(name, spec, signal, progress, load);
      },
      name.startsWith("voices/") ? "kokoro-voices" : "transformers-cache");
    if (!missed) {
      load?.mark("cache_hit");
      load?.mark("fetch_done", {bytes_mb:spec.bytes / 1e6, cache:true});
    }
    return bytes;
  } catch (error) {
    throw tagError(error, "model_fetch", assetLabel(name));
  }
}

async function loadAsset(name, spec, signal, progress, load) {
  if (name === "onnx/model_quantized.onnx") {
    const rebuilt = await cachedKokoroQ8(files[name].sha256, globalThis, signal);
    if (rebuilt) {
      // Rebuilt from the cached FP32 model and a small verified patch.
      load?.mark("fetch_done", {bytes_mb:rebuilt.length / 1e6, transfer:"cache"});
      return rebuilt;
    }
  }
  if (files[name].gzip) return compressedModel(spec, signal, progress, load);
  if (progress) {
    if (signal && globalThis.crypto?.subtle) return downloadModel(spec, signal, progress, load);
    progress({phase:"buffered-download"});
  }
  return verifiedAsset(spec, signal, load);
}

// Native fetch integrity verifies inside fetch, so there is no separate
// verify stage here. An integrity failure looks like a network error.
async function verifiedAsset(spec, signal, load) {
  const response = await fetch(spec.url, signal ? {...spec.options, signal, referrerPolicy:"no-referrer"} : spec.options);
  if (!response.ok) throw withCode(Error("Model download failed"), undefined, response.status);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length !== spec.bytes) throw withCode(Error("Model download incomplete"), "truncated");
  load?.mark("fetch_done", {bytes_mb:bytes.length / 1e6, status:response.status, transfer:"native"});
  return bytes;
}

// CMUdict data via cmu-pronouncing-dictionary (ISC). Read only the JSON object.
async function lexicon(signal) {
  const key = "https://" + LEXICON_HOSTS[0] + LEXICON_PATH;
  let status;
  const data = await cachedModel(key, LEXICON_OPTIONS.integrity, 4699401, signal, async () => {
    for (const host of LEXICON_HOSTS) {
      try {
        const res = await fetch("https://" + host + LEXICON_PATH, { ...LEXICON_OPTIONS, cache:"force-cache", signal, referrerPolicy:"no-referrer" });
        if (res.ok) return new Uint8Array(await res.arrayBuffer());
        status = res.status;
      } catch (error) {
        signal?.throwIfAborted();
        // The next mirror may still work. Keep why this one did not.
        recordError("model_fetch", error, "kokoro", {asset:"lexicon", fallback:true});
      }
    }
    throw withCode(Error("Dictionary download failed"), "fetch_failed", status);
  }).catch(error => { throw tagError(error, "model_fetch", "lexicon"); });
  const body = utf8.decode(data);
  const pos = body.indexOf(LEXICON_PREFIX);
  if (pos === -1) throw tagError(withCode(Error("Dictionary download failed"), "bad_format"), "model_decode", "lexicon");
  try {
    return JSON.parse(body.slice(pos + LEXICON_PREFIX.length));
  } catch (error) {
    throw tagError(error, "model_decode", "lexicon");
  }
}

// `report` is optional. When given, it receives bounded telemetry records
// (see telemetry.js) for the page to forward. It never changes the result.
export function createVoiceRuntime(synthesize, progress, signal, assets, report) {
  // Only the workerless card passes a retry map. Never retain a pending
  // promise (it belongs to the old signal), text, graph state or audio.
  async function asset(name, onProgress, load) {
    if (assets?.has(name)) {
      const kept = assets.get(name);
      if (load) {
        load.mark("fetch_start");
        load.mark("cache_hit");
        load.mark("fetch_done", {bytes_mb:(kept?.length || 0) / 1e6, cache:true, transfer:"cache"});
      }
      return kept;
    }
    const value = name === "dictionary" ? await lexicon(signal) : await fetchAsset(name, signal, onProgress, load);
    signal?.throwIfAborted();
    assets?.set(name, value);
    return value;
  }
  let graph, vocab, dictionary, load, inferred = false;
  const voices = new Map();
  if (report) setTelemetrySink(report);
  return async function run(input) {
    let voiceTask;
    if (!graph) {
      // Start the largest asset first. Parse as soon as its verified bytes
      // arrive, even if the dictionary is still waiting for its fallback CDN.
      const started = performance.now();
      let download_ms, init_ms, decoded;
      load = loadRecorder("kokoro", {backend:"javascript"});
      const timeline = load;
      const weights = asset("onnx/model_quantized.onnx", progress, timeline).then(bytes => {
        const loaded = performance.now();
        download_ms = Math.round(loaded - started);
        let parsed;
        try {
          parsed = parseModel(bytes);
        } catch (error) {
          throw tagError(error, "model_decode", "weights");
        }
        decoded = performance.now();
        init_ms = Math.round(decoded - loaded);
        timeline.mark("decode_done", {}, decoded - loaded);
        return parsed;
      });
      if (!input.prepare && input.voice && !voices.has(input.voice)) {
        voiceTask = asset("voices/" + input.voice + ".bin");
        voiceTask.catch(() => {});
      }
      try {
        const [model, tokens, dict] = await Promise.all([
          weights,
          asset("tokenizer.json"),
          asset("dictionary"),
        ]);
        try {
          vocab = JSON.parse(utf8.decode(tokens)).model.vocab;
        } catch (error) {
          throw tagError(error, "model_decode", "tokenizer");
        }
        dictionary = dict;
        graph = model;
      } catch (error) {
        timeline.fail(error, signal);
        throw error;
      }
      // There is no separate session in this engine. This stage is the wait
      // for the tokenizer and dictionary after the weights were parsed.
      timeline.mark("session_created", {}, performance.now() - (decoded ?? started));
      progress({ phase: "ready", mb:files["onnx/model_quantized.onnx"].bytes / 1e6,
        download_ms, init_ms, load_ms:Math.round(performance.now() - started) });
      timeline.mark("ready", {bytes_mb:files["onnx/model_quantized.onnx"].bytes / 1e6});
    }
    if (input.prepare) return {};
    const { text, voice } = input;
    const began = performance.now();
    try {
      return await speak(text, voice, voiceTask, began);
    } catch (error) {
      if (!isAbort(error, signal)) recordError("model_infer", error, "kokoro", {backend:"javascript"});
      throw error;
    }
  };

  async function speak(text, voice, voiceTask, began) {
    if (!voices.has(voice)) {
      const voiceBytes = await (voiceTask || asset("voices/" + voice + ".bin"));
      voices.set(voice, new Float32Array(voiceBytes.buffer));
    }
    const styles = voices.get(voice);
    let parts;
    try {
      parts = groups(phonemes(text, dictionary, voice[0] === "b"), vocab);
    } catch (error) {
      throw tagError(error, "run");
    }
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
    if (!inferred) {
      inferred = true;
      load?.mark("first_infer", {}, performance.now() - began);
    }
    return packVoice(samples, 24000);
  }
}
