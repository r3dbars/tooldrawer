import { cachedKokoroQ8 } from "../kokoro-patch.js";
import { cachedModel } from "../cached-model.js";
import { parseModel } from "./model.js";
import { phonemes, groups } from "./english.js";
import { packVoice } from "../voice-pcm.js";
import lock from "../model-files.json" with { type: "json" };
import { isAbort, loadRecorder, recordError, setTelemetrySink, tagError, withCode } from "./telemetry.js";
import { compressedModel, downloadModel, mirrorSpec, verifiedAsset } from "./fetch.js";

export { compressedModel, downloadModel };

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
  if (!spec) assetSpecs.set(name, spec = mirrorSpec(files[name]));
  return spec;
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

// A voice file may be a view into a larger or unaligned buffer. Read only its bytes.
export function floats(bytes) {
  const aligned = bytes.byteOffset % 4 === 0;
  return new Float32Array(aligned ? bytes.buffer : bytes.slice().buffer, aligned ? bytes.byteOffset : 0, bytes.byteLength >> 2);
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
  let graph, vocab, dictionary, load, loading, inferred = false;
  const voices = new Map();
  if (report) setTelemetrySink(report);
  return async function run(input) {
    let voiceTask;
    if (!graph) {
      // Requests that arrive during the load share it: one download, one parse.
      // A failed load is forgotten so the next request can retry.
      const loaded = loading ??= loadGraph().finally(() => { loading = null; });
      if (!input.prepare && input.voice && !voices.has(input.voice)) {
        voiceTask = asset("voices/" + input.voice + ".bin");
        voiceTask.catch(() => {});
      }
      await loaded;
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

  async function loadGraph() {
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

  async function speak(text, voice, voiceTask, began) {
    if (!voices.has(voice)) {
      const voiceBytes = await (voiceTask || asset("voices/" + voice + ".bin"));
      voices.set(voice, floats(voiceBytes));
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
