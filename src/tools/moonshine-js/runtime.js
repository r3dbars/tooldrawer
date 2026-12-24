// Loads the pinned Moonshine Tiny files and transcribes 16 kHz mono audio
// with the plain JavaScript graph runner. Used where WebAssembly cannot
// compile (Grok Bot cards): in a blob Worker on desktop, in the card itself
// on iPhone. No audio or text leaves the device: only the model files are
// fetched, from the content-addressed mirror, checked against their SHA-256.
import { originUrlOf } from "../delivery-policy.js";
import lock from "../model-files.json" with { type: "json" };
import { cachedModel } from "../cached-model.js";
import { parseModel } from "../kokoro-js/model.js";
import { compressedModel, downloadModel, mirrorSpec, verifiedAsset } from "../kokoro-js/fetch.js";
import { isAbort, loadRecorder, recordError, setTelemetrySink, storageNote, tagError } from "../kokoro-js/telemetry.js";
import { prepareModels, readTokenizer, transcribe } from "./transcriber.js";

const MODEL = "moonshine-tiny-ONNX";
const files = lock[MODEL].files;
const ENCODER = "onnx/encoder_model_quantized.onnx";
const DECODER = "onnx/decoder_model_merged_quantized.onnx";
const TOKENIZER = "tokenizer.json";
const WEIGHTS_MB = (files[ENCODER].bytes + files[DECODER].bytes) / 1e6;
const utf8 = new TextDecoder();

// Same keys and bucket as the WebAssembly path, so either can reuse a copy.
async function fetchAsset(name, signal, onProgress, load) {
  const file = files[name], spec = mirrorSpec(file, originUrlOf(MODEL, lock[MODEL], name));
  const key = "https://huggingface.co/onnx-community/" + MODEL + "/resolve/main/" + name;
  let missed = false;
  load?.mark("fetch_start");
  try {
    const bytes = await cachedModel(key, spec.options.integrity, spec.bytes, signal, () => {
      missed = true;
      load?.mark("cache_miss");
      if (file.gzip) return compressedModel(spec, signal, onProgress, load, "moonshine");
      if (onProgress && signal && globalThis.crypto?.subtle) return downloadModel(spec, signal, onProgress, load);
      onProgress?.({ phase: "buffered-download" });
      return verifiedAsset(spec, signal, load);
    }, "transformers-cache", storageNote("moonshine", name === TOKENIZER ? "tokenizer" : "weights"));
    if (!missed) {
      load?.mark("cache_hit");
      load?.mark("fetch_done", { bytes_mb: spec.bytes / 1e6, cache: true });
    }
    return bytes;
  } catch (error) {
    throw tagError(error, "model_fetch", name === TOKENIZER ? "tokenizer" : "weights");
  }
}

// Runs a transcription generator. A worker runs it straight through. A card
// without a worker yields to the page about every 16 ms between graph nodes.
async function drive(steps, cooperative, signal) {
  if (!cooperative) {
    for (;;) {
      const step = steps.next();
      if (step.done) return step.value;
    }
  }
  let channel;
  try {
    for (;;) {
      signal?.throwIfAborted();
      const step = steps.next();
      if (step.done) return step.value;
      await new Promise(resolve => {
        if (typeof MessageChannel === "undefined") return setTimeout(resolve, 0);
        channel ??= new MessageChannel();
        channel.port1.onmessage = resolve;
        channel.port2.postMessage(null);
      });
    }
  } finally {
    channel?.port1.close();
    channel?.port2.close();
  }
}

// `inPage`: the card has no worker. `assets` (optional) keeps downloaded
// bytes for a replacement runtime after Cancel. `report` receives bounded
// telemetry records (see kokoro-js/telemetry.js). Input: a Float32Array of
// 16 kHz mono samples, or null / {prepare: true} to load only.
export function createSpeechRuntime(inPage, progress, signal, assets, report) {
  async function asset(name, onProgress, load) {
    if (assets?.has(name)) return assets.get(name);
    const bytes = await fetchAsset(name, signal, onProgress, load);
    signal?.throwIfAborted();
    assets?.set(name, bytes);
    return bytes;
  }
  let models, load, inferred = false;
  if (report) setTelemetrySink(report);

  async function prepare() {
    const started = performance.now();
    const timeline = load = loadRecorder("moonshine", { backend: "javascript" });
    // Both weight files download at once. Show their combined progress.
    const seen = new Map();
    const tally = name => event => {
      if (event?.mb == null) return progress(event);
      seen.set(name, event.mb);
      let mb = 0;
      for (const value of seen.values()) mb += value;
      progress({ mb });
    };
    let download_ms, init_ms;
    try {
      const [encoderBytes, decoderBytes, tokenizerBytes] = await Promise.all([
        asset(ENCODER, tally(ENCODER)),
        asset(DECODER, tally(DECODER), timeline),
        asset(TOKENIZER),
      ]);
      const loaded = performance.now();
      download_ms = Math.round(loaded - started);
      let parsed;
      try {
        parsed = { encoder: parseModel(encoderBytes, true), decoder: parseModel(decoderBytes, true) };
      } catch (error) {
        throw tagError(error, "model_decode", "weights");
      }
      try {
        parsed.tokenizer = readTokenizer(JSON.parse(utf8.decode(tokenizerBytes)));
      } catch (error) {
        throw tagError(error, "model_decode", "tokenizer");
      }
      const decoded = performance.now();
      timeline.mark("decode_done", {}, decoded - loaded);
      // Fold constants once, so the first chunk is not slower than the rest.
      prepareModels(parsed);
      timeline.mark("session_created", {}, performance.now() - decoded);
      init_ms = Math.round(performance.now() - loaded);
      models = parsed;
    } catch (error) {
      timeline.fail(error, signal);
      throw error;
    }
    progress({ phase: "ready", mb: WEIGHTS_MB, download_ms, init_ms, load_ms: Math.round(performance.now() - started) });
    timeline.mark("ready", { bytes_mb: WEIGHTS_MB });
  }

  return async function run(input) {
    if (!models) await prepare();
    if (!input || input.prepare) return {};
    const began = performance.now(), seconds = input.length / 16000;
    // Fraction of this chunk: the encoder, then tokens against a typical
    // three per second of speech. Throttled; it also keeps the stall timer alive.
    let shown = 0;
    const onStep = step => {
      const now = performance.now();
      if (now - shown < 250) return;
      shown = now;
      const fraction = step.phase === "encode" ? 0.4 : 0.4 + 0.6 * Math.min(0.95, step.tokens / Math.max(3, seconds * 3));
      progress({ phase: "infer", fraction });
    };
    try {
      const result = await drive(transcribe(models, input, inPage ? { slice: 16 } : null, onStep), inPage, signal);
      if (!inferred) {
        inferred = true;
        load?.mark("first_infer", {}, performance.now() - began);
      }
      return { text: result.text };
    } catch (error) {
      if (!isAbort(error, signal)) recordError("model_infer", error, "moonshine", { backend: "javascript" });
      throw error;
    }
  };
}
