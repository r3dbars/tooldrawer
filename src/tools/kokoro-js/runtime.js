import { cachedKokoroQ8 } from "../kokoro-patch.js";
import { cachedModel } from "../cached-model.js";
import { progressiveGraph } from "./progressive.js";
import { parseModel } from "./model.js";
import { phonemes, groups } from "./english.js";
import { packVoice } from "../voice-pcm.js";
import { originUrlOf } from "../delivery-policy.js";
import lock from "../model-files.json" with { type: "json" };
import { isAbort, loadRecorder, recordError, setTelemetrySink, storageNote, tagError, withCode } from "./telemetry.js";
import { compressedModel, piecewiseModel, downloadModel, mirrorSpec, verifiedAsset } from "./fetch.js";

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
  if (!spec) assetSpecs.set(name, spec = mirrorSpec(files[name], originUrlOf("Kokoro-82M-v1.0-ONNX", lock["Kokoro-82M-v1.0-ONNX"], name)));
  return spec;
}

// Fixed asset labels for telemetry. Voice files are one label, never a name.
const assetLabel = name => name.startsWith("voices/") ? "voice" : name.startsWith("onnx/") ? "weights" : "tokenizer";

// Only the weights pass `load`: their fetch, cache and verify stages make the
// load timeline. Every asset tags its own failure with the asset label.
async function fetchAsset(name, signal, progress, load, parts) {
  const spec = assetSpec(name);
  const key = "https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main/" + name;
  let missed = false;
  load?.mark("fetch_start");
  try {
    const bytes = await cachedModel(key, spec.options.integrity, spec.bytes, signal,
      () => {
        missed = true;
        load?.mark("cache_miss");
        return loadAsset(name, spec, signal, progress, load, parts);
      },
      name.startsWith("voices/") ? "kokoro-voices" : "transformers-cache", storageNote("kokoro", assetLabel(name)));
    if (!missed) {
      load?.mark("cache_hit");
      load?.mark("fetch_done", {bytes_mb:spec.bytes / 1e6, cache:true});
    }
    return bytes;
  } catch (error) {
    throw tagError(error, "model_fetch", assetLabel(name));
  }
}

async function loadAsset(name, spec, signal, progress, load, parts) {
  if (name === "onnx/model_quantized.onnx") {
    const rebuilt = await cachedKokoroQ8(files[name].sha256, globalThis, signal);
    if (rebuilt) {
      // Rebuilt from the cached FP32 model and a small verified patch.
      load?.mark("fetch_done", {bytes_mb:rebuilt.length / 1e6, transfer:"cache"});
      return rebuilt;
    }
    if (parts && files[name].parts && "integrity" in Request.prototype)
      return piecewiseModel(spec, files[name].parts, signal, progress, load);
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
  }, undefined, storageNote("kokoro", "lexicon")).catch(error => { throw tagError(error, "model_fetch", "lexicon"); });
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
export function createVoiceRuntime(synthesize, progress, signal, assets, report, parts = false, early = false) {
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
    const value = name === "dictionary" ? await lexicon(signal) : await fetchAsset(name, signal, onProgress, load, parts);
    signal?.throwIfAborted();
    assets?.set(name, value);
    return value;
  }
  let graph, vocab, dictionary, load, loading, inferred = false;
  const voices = new Map();
  if (report) setTelemetrySink(report);
  return async function run(input) {
    const name = "onnx/model_quantized.onnx";
    const file = files[name];
    const key = file.compact?.decoded;
    if (early && !graph && !input.prepare && key && signal && globalThis.crypto?.subtle &&
        typeof DecompressionStream === "function" && !assets?.has(name)) {
      early = false;
      const start = performance.now();
      const cached = assets?.get(key);
      const compact = cached ? "cached" : "used";
      load = loadRecorder("kokoro", {backend:"javascript"});
      load.mark("fetch_start");
      load.mark(cached ? "cache_hit" : "cache_miss");
      let verified = false, trial, inferenceStart, weightWait = 0;
      const ready = (bytes, blocked = 0) => {
        weightWait = blocked;
        verified = true;
        assets?.set(key, bytes); // Never store lossy bytes under the original model key.
        const load_ms = Math.round(performance.now() - start);
        // Some generation already ran during the transfer. Exclude time
        // blocked on weight gates from both inference counters.
        const overlap_ms = inferenceStart ? Math.max(0, performance.now() - inferenceStart - weightWait) : 0;
        progress({phase:"ready", mb:file.bytes / 1e6, load_ms, compact, overlap_ms});
        load.mark("ready", {bytes_mb:file.bytes / 1e6, compact});
      };
      const weights = cached ? Promise.resolve().then(() => {
        const model = parseModel(cached);
        load.mark("fetch_done", {transfer:"cache", bytes_mb:file.bytes / 1e6});
        ready(cached);
        return {graph:model};
      }) : progressiveGraph(file, signal, progress, load, ready);
      const aux = Promise.all([asset("tokenizer.json"), asset("dictionary"), asset("voices/" + input.voice + ".bin")]);
      aux.catch(() => {});
      try {
        trial = await weights;
        const [tokens, dict, voice] = await aux;
        vocab = JSON.parse(utf8.decode(tokens)).model.vocab;
        dictionary = dict;
        graph = trial.graph;
        inferenceStart = performance.now();
        const result = await speak(input.text, input.voice, voice, inferenceStart, () => weightWait, compact);
        if (!verified) throw Error("Unverified progressive voice");
        return result;
      } catch (error) {
        trial?.cancel?.();
        graph = undefined;
        if (isAbort(error, signal)) {
          load.mark("cancelled");
          throw error;
        }
        if (verified) {
          recordError("model_infer", error, "kokoro", {backend:"javascript"});
          throw error;
        }
        // A missing voice or dictionary also prevents the original model
        // from running. Never redownload weights for those failures.
        await aux.catch(reason => { load.fail(reason, signal); throw reason; });
        signal.throwIfAborted();
        load.mark("fallback", {fallback:true});
        progress({phase:"fallback"});
        recordError("model_decode", error, "kokoro", {asset:"weights", fallback:true});
      }
    }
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

  async function speak(text, voice, voiceTask, began, weightWait, compact) {
    if (!voices.has(voice)) {
      const voiceBytes = await (voiceTask || asset("voices/" + voice + ".bin"));
      voices.set(voice, floats(voiceBytes));
    }
    const styles = voices.get(voice);
    const spelled = new Map();
    let parts;
    try {
      parts = groups(phonemes(text, dictionary, voice[0] === "b", spelled), vocab);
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
        if (!graph.weightGates && i % 100 === 0) progress({ phase: "synthesis", fraction: i / nodeCount });
      });
    } else {
      const audio = new Array(partCount);
      let total = 0;
      for (let index = 0; index < partCount; index++) {
        const ids = parts[index];
        const styleOffset = (ids.length - 2) * 256;
        const pcm = await synthesize(graph, ids, styles.subarray(styleOffset, styleOffset + 256), (i) => {
          if (!graph.weightGates && i % 100 === 0) progress({ phase: "synthesis", fraction: (index + i / nodeCount) / partCount });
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
    if (graph.weightGates) throw Error("Unverified progressive voice");
    if (!inferred) {
      inferred = true;
      load?.mark("first_infer", compact ? {compact} : {}, performance.now() - began - (weightWait?.() ?? 0));
    }
    const result = packVoice(samples, 24000);
    // Words read letter by letter, for the card to show beside the script.
    // They go to the card only, never into a telemetry record.
    if (spelled.size) result.spelled = [...spelled.values()];
    return result;
  }
}
