import os from "node:os";
import * as ort from "onnxruntime-node";
import { step as stageStep } from "../core/stage.mjs";
import { fetchAsset } from "../core/assets.mjs";
import { decodeAudioToMono } from "../core/audio.mjs";
import { assertOutputPathAllowed, sha256, ensureReadableFile, writeOutputFile } from "../core/io.mjs";
import { inputError } from "../core/errors.mjs";
import { subtitles } from "../shared/formats.js";

const MODEL_KEY = "moonshine-tiny-ONNX";
const CONFIG_FILE = "config.json";
const TOKENIZER_FILE = "tokenizer.json";
const ENCODER_FILE = "onnx/encoder_model_quantized.onnx";
const DECODER_FILE = "onnx/decoder_model_merged_quantized.onnx";

const SAMPLE_RATE = 16000;
const DEFAULT_CHUNK_SEC = 25;
const MIN_CHUNK_SEC = 5;
const MAX_CHUNK_SEC = 30;
const BOUNDARY_SEARCH_RADIUS_SEC = 2;
const MIN_TAIL_SEC = 2;
const RMS_WINDOW_HALF_SEC = 0.1;
const RMS_STEP_SEC = 0.02;
const SILENCE_RMS_THRESHOLD = 1e-4;
const SILENCE_WINDOW_SAMPLES = Math.round(0.02 * SAMPLE_RATE);
const SILENCE_TRIM_TRIGGER_SAMPLES = Math.round(0.3 * SAMPLE_RATE);
const SILENCE_TRIM_PAD_SAMPLES = Math.round(0.15 * SAMPLE_RATE);
const MIN_ENCODER_SAMPLES = 1600;
const MAX_DECODE_TOKENS = 448;
const MAX_CONSECUTIVE_REPEATS = 8;
const VALID_FORMATS = new Set(["json", "text", "srt", "vtt"]);

const utf8Decoder = new TextDecoder("utf-8", { fatal: false });
const USE_CACHE_FALSE = new ort.Tensor("bool", [false], [1]);
const USE_CACHE_TRUE = new ort.Tensor("bool", [true], [1]);

let cachedRuntimeKey = null;
let cachedRuntimePromise = null;
let inferenceQueue = Promise.resolve();

function enqueueInference(fn) {
  const task = inferenceQueue.then(fn, fn);
  inferenceQueue = task.then(
    () => {},
    () => {},
  );
  return task;
}

function normalizeFormat(format = "json") {
  if (typeof format !== "string") {
    throw inputError(
      `Unsupported output format: ${String(format)}`,
      "Use one of: json, text, srt, vtt.",
      { format },
    );
  }
  const normalized = format.trim().toLowerCase();
  if (!VALID_FORMATS.has(normalized)) {
    throw inputError(
      `Unsupported output format: ${format}`,
      "Use one of: json, text, srt, vtt.",
      { format },
    );
  }
  return normalized;
}

function normalizeChunkSec(chunkSec = DEFAULT_CHUNK_SEC) {
  if (typeof chunkSec !== "number" || !Number.isFinite(chunkSec) || chunkSec <= 0) {
    throw inputError(
      `Invalid chunkSec: ${String(chunkSec)}`,
      `Provide a finite positive chunk duration (clamped to ${MIN_CHUNK_SEC}–${MAX_CHUNK_SEC} seconds).`,
      { chunkSec },
    );
  }
  return Math.min(MAX_CHUNK_SEC, Math.max(MIN_CHUNK_SEC, chunkSec));
}

function normalizeSamples(samples16k) {
  if (samples16k instanceof Float32Array) {
    return samples16k;
  }
  if (ArrayBuffer.isView(samples16k) || Array.isArray(samples16k)) {
    return Float32Array.from(samples16k);
  }
  throw inputError(
    "transcribeSamples requires a Float32Array of 16 kHz mono PCM samples.",
    "Decode audio to 16 kHz mono Float32Array first.",
  );
}

function computeRms(samples, start = 0, end = samples.length) {
  const length = end - start;
  if (length <= 0) return 0;
  let sumSq = 0;
  for (let i = start; i < end; i++) {
    const s = samples[i];
    if (Number.isFinite(s)) {
      sumSq += s * s;
    }
  }
  return Math.sqrt(sumSq / length);
}

// Moonshine-Tiny emits early EOS when a chunk starts with >= ~1s of dead air.
// Trim long leading/trailing dead silence down to a short consonant-safe pad.
function trimChunkSilence(samples, chunkStart, chunkEnd) {
  if (computeRms(samples, chunkStart, chunkEnd) < SILENCE_RMS_THRESHOLD) {
    return null;
  }

  let firstActive = -1;
  for (let pos = chunkStart; pos < chunkEnd; pos += SILENCE_WINDOW_SAMPLES) {
    const winEnd = Math.min(chunkEnd, pos + SILENCE_WINDOW_SAMPLES);
    if (computeRms(samples, pos, winEnd) >= SILENCE_RMS_THRESHOLD) {
      firstActive = pos;
      break;
    }
  }
  if (firstActive === -1) return null;

  let lastActive = chunkEnd;
  for (let winEnd = chunkEnd; winEnd > firstActive; winEnd -= SILENCE_WINDOW_SAMPLES) {
    const pos = Math.max(firstActive, winEnd - SILENCE_WINDOW_SAMPLES);
    if (computeRms(samples, pos, winEnd) >= SILENCE_RMS_THRESHOLD) {
      lastActive = winEnd;
      break;
    }
  }

  const start =
    firstActive - chunkStart >= SILENCE_TRIM_TRIGGER_SAMPLES
      ? Math.max(chunkStart, firstActive - SILENCE_TRIM_PAD_SAMPLES)
      : chunkStart;
  const end =
    chunkEnd - lastActive >= SILENCE_TRIM_TRIGGER_SAMPLES
      ? Math.min(chunkEnd, lastActive + SILENCE_TRIM_PAD_SAMPLES)
      : chunkEnd;

  return end > start ? { start, end } : null;
}

function splitAudioChunks(samples, targetChunkSec) {
  const total = samples.length;
  if (total === 0) return [];

  const targetSamples = Math.round(targetChunkSec * SAMPLE_RATE);
  const maxSamples = MAX_CHUNK_SEC * SAMPLE_RATE;
  const searchRadius = BOUNDARY_SEARCH_RADIUS_SEC * SAMPLE_RATE;
  const minTail = MIN_TAIL_SEC * SAMPLE_RATE;
  const halfWin = Math.round(RMS_WINDOW_HALF_SEC * SAMPLE_RATE);
  const step = Math.round(RMS_STEP_SEC * SAMPLE_RATE);
  const minChunk = Math.round(Math.min(3, targetChunkSec * 0.5) * SAMPLE_RATE);

  const chunks = [];
  let start = 0;

  while (start < total) {
    const remaining = total - start;
    if (remaining <= targetSamples) {
      chunks.push({ start, end: total });
      break;
    }

    const nominal = start + targetSamples;
    const lo = Math.max(start + minChunk, nominal - searchRadius);
    const hi = Math.min(start + maxSamples, nominal + searchRadius, total - minTail);

    if (lo > hi) {
      if (remaining <= maxSamples) {
        chunks.push({ start, end: total });
        break;
      }
      chunks.push({ start, end: nominal });
      start = nominal;
      continue;
    }

    let bestCut = Math.min(nominal, hi);
    let bestRms = Infinity;
    let bestDist = Infinity;

    for (let at = lo; at <= hi; at += step) {
      const wStart = Math.max(start, at - halfWin);
      const wEnd = Math.min(total, at + halfWin);
      const rms = computeRms(samples, wStart, wEnd);
      const dist = Math.abs(at - nominal);
      if (rms < bestRms - 1e-6 || (Math.abs(rms - bestRms) <= 1e-6 && dist < bestDist)) {
        bestRms = rms;
        bestCut = at;
        bestDist = dist;
      }
    }

    if (bestCut <= start) {
      bestCut = Math.min(total, nominal);
    }

    chunks.push({ start, end: bestCut });
    start = bestCut;
  }

  return chunks;
}

function buildTokenizer(tokenizerJson, config) {
  const idToToken = new Map();
  const vocab = tokenizerJson?.model?.vocab;
  if (Array.isArray(vocab)) {
    for (let i = 0; i < vocab.length; i++) {
      const entry = vocab[i];
      const piece = Array.isArray(entry) ? entry[0] : entry;
      if (typeof piece === "string") {
        idToToken.set(i, piece);
      }
    }
  } else if (vocab && typeof vocab === "object") {
    for (const [piece, id] of Object.entries(vocab)) {
      if (Number.isInteger(id)) {
        idToToken.set(id, piece);
      }
    }
  } else {
    throw new Error("Invalid Moonshine tokenizer.json: missing model.vocab.");
  }

  const specialIds = new Set();
  for (const id of [
    config?.bos_token_id,
    config?.eos_token_id,
    config?.decoder_start_token_id,
    config?.pad_token_id,
  ]) {
    if (Number.isInteger(id)) {
      specialIds.add(id);
    }
  }

  for (const added of tokenizerJson?.added_tokens ?? []) {
    if (!Number.isInteger(added?.id)) continue;
    if (typeof added.content === "string" && !idToToken.has(added.id)) {
      idToToken.set(added.id, added.content);
    }
    if (added.special) {
      specialIds.add(added.id);
    }
  }

  // Matches tokenizer.json decoder pipeline:
  // Replace("▁" -> " ") -> ByteFallback (<0xXX>) -> Fuse -> Strip(leading " ")
  function decode(tokenIds) {
    const parts = [];
    let pendingBytes = [];

    const flushBytes = () => {
      if (pendingBytes.length > 0) {
        parts.push(utf8Decoder.decode(new Uint8Array(pendingBytes)));
        pendingBytes = [];
      }
    };

    for (const id of tokenIds) {
      if (specialIds.has(id)) continue;
      const piece = idToToken.get(id);
      if (piece == null) continue;
      const byteMatch = /^<0x([0-9A-Fa-f]{2})>$/.exec(piece);
      if (byteMatch) {
        pendingBytes.push(parseInt(byteMatch[1], 16));
      } else {
        flushBytes();
        parts.push(piece.replaceAll("\u2581", " "));
      }
    }
    flushBytes();

    let text = parts.join("");
    if (text.startsWith(" ")) {
      text = text.slice(1);
    }
    return text.replace(/[ \t]+/g, " ").trim();
  }

  return { decode, specialIds };
}

function inspectRuntimeSpec(encoder, decoder, config) {
  const encoderInputName = encoder.inputNames.includes("input_values")
    ? "input_values"
    : encoder.inputNames[0];
  const encoderOutputName = encoder.outputNames.includes("last_hidden_state")
    ? "last_hidden_state"
    : encoder.outputNames[0];

  const inputIdsName = decoder.inputNames.includes("input_ids")
    ? "input_ids"
    : decoder.inputNames[0];
  const encoderHiddenName = decoder.inputNames.includes("encoder_hidden_states")
    ? "encoder_hidden_states"
    : decoder.inputNames.find((name) => name.includes("encoder_hidden")) ?? "encoder_hidden_states";
  const useCacheBranchName = decoder.inputNames.includes("use_cache_branch")
    ? "use_cache_branch"
    : decoder.inputNames.find((name) => name.includes("use_cache")) ?? null;
  const logitsName = decoder.outputNames.includes("logits")
    ? "logits"
    : decoder.outputNames[0];

  const inputMetaByName = new Map();
  for (const meta of decoder.inputMetadata ?? []) {
    if (meta?.name) inputMetaByName.set(meta.name, meta);
  }

  const outputNameSet = new Set(decoder.outputNames);
  const configHeads =
    config?.decoder_num_key_value_heads ??
    config?.decoder_num_attention_heads ??
    config?.num_attention_heads ??
    8;
  const configHeadDim = Math.floor((config?.hidden_size ?? 288) / configHeads);

  const decoderKvPairs = [];
  const encoderKvPairs = [];

  for (const inputName of decoder.inputNames) {
    const match = /^past_key_values\.(\d+)\.(decoder|encoder)\.(key|value)$/.exec(inputName);
    if (!match) continue;
    const [, layer, branch, kind] = match;
    const presentName = `present.${layer}.${branch}.${kind}`;
    if (!outputNameSet.has(presentName)) {
      throw new Error(
        `Moonshine decoder output ${presentName} not found for input ${inputName}.`,
      );
    }

    const shape = inputMetaByName.get(inputName)?.shape;
    const numHeads = typeof shape?.[1] === "number" && shape[1] > 0 ? shape[1] : configHeads;
    const headDim = typeof shape?.[3] === "number" && shape[3] > 0 ? shape[3] : configHeadDim;
    const emptyTensor = new ort.Tensor("float32", new Float32Array(0), [1, numHeads, 0, headDim]);
    const entry = { inputName, presentName, emptyTensor };

    if (branch === "decoder") {
      decoderKvPairs.push(entry);
    } else {
      encoderKvPairs.push(entry);
    }
  }

  const startTokenId = config?.decoder_start_token_id ?? config?.bos_token_id ?? 1;
  const eosTokenId = config?.eos_token_id ?? 2;
  const maxPositionEmbeddings = config?.max_position_embeddings ?? 512;

  return {
    encoderInputName,
    encoderOutputName,
    inputIdsName,
    encoderHiddenName,
    useCacheBranchName,
    logitsName,
    decoderKvPairs,
    encoderKvPairs,
    startTokenId,
    eosTokenId,
    maxPositionEmbeddings,
  };
}

async function loadMoonshine({ offline = false, signal, onProgress } = {}) {
  signal?.throwIfAborted();

  const assetOpts = {
    offline: Boolean(offline),
    signal,
    onProgress: typeof onProgress === "function" ? onProgress : undefined,
  };

  const [configAsset, tokenizerAsset, encoderAsset, decoderAsset] = await Promise.all([
    fetchAsset(MODEL_KEY, CONFIG_FILE, assetOpts),
    fetchAsset(MODEL_KEY, TOKENIZER_FILE, assetOpts),
    fetchAsset(MODEL_KEY, ENCODER_FILE, assetOpts),
    fetchAsset(MODEL_KEY, DECODER_FILE, assetOpts),
  ]);

  signal?.throwIfAborted();

  const key = [
    configAsset.sha256,
    tokenizerAsset.sha256,
    encoderAsset.path,
    encoderAsset.sha256,
    decoderAsset.path,
    decoderAsset.sha256,
  ].join("|");

  if (cachedRuntimeKey === key && cachedRuntimePromise) {
    return await cachedRuntimePromise;
  }

  const loadPromise = (async () => {
    const config = JSON.parse(utf8Decoder.decode(configAsset.bytes));
    const tokenizerJson = JSON.parse(utf8Decoder.decode(tokenizerAsset.bytes));
    const tokenizer = buildTokenizer(tokenizerJson, config);

    const threads = Math.min(4, Math.max(1, os.availableParallelism?.() ?? 2));
    const sessionOptions = {
      executionProviders: ["cpu"],
      intraOpNumThreads: threads,
      logSeverityLevel: 3,
    };

    const [encoder, decoder] = await stageStep("model_session", () => Promise.all([
      ort.InferenceSession.create(encoderAsset.path, sessionOptions),
      ort.InferenceSession.create(decoderAsset.path, sessionOptions),
    ]));

    const spec = inspectRuntimeSpec(encoder, decoder, config);
    return { encoder, decoder, config, tokenizer, spec };
  })().catch((err) => {
    if (cachedRuntimePromise === loadPromise) {
      cachedRuntimeKey = null;
      cachedRuntimePromise = null;
    }
    throw err;
  });

  cachedRuntimeKey = key;
  cachedRuntimePromise = loadPromise;
  const runtime = await loadPromise;
  signal?.throwIfAborted();
  return runtime;
}

async function decodeChunk(runtime, chunkSamples, { signal } = {}) {
  signal?.throwIfAborted();

  let inputPcm = chunkSamples;
  if (chunkSamples.length < MIN_ENCODER_SAMPLES) {
    inputPcm = new Float32Array(MIN_ENCODER_SAMPLES);
    inputPcm.set(chunkSamples);
  } else if (
    chunkSamples.byteOffset !== 0 ||
    chunkSamples.byteLength !== chunkSamples.buffer.byteLength
  ) {
    // Pass a standalone Float32Array slice so ONNX Runtime reads exact chunk bounds.
    inputPcm = chunkSamples.slice();
  }

  const { encoder, decoder, tokenizer, spec } = runtime;
  const encoderOutputs = await stageStep("model_infer", () => encoder.run({
    [spec.encoderInputName]: new ort.Tensor("float32", inputPcm, [1, inputPcm.length]),
  }));
  signal?.throwIfAborted();

  const encoderHiddenStates = encoderOutputs[spec.encoderOutputName];
  if (!encoderHiddenStates) {
    throw new Error(`Moonshine encoder did not return ${spec.encoderOutputName}.`);
  }

  const past = Object.create(null);
  for (const entry of spec.decoderKvPairs) {
    past[entry.inputName] = entry.emptyTensor;
  }
  for (const entry of spec.encoderKvPairs) {
    past[entry.inputName] = entry.emptyTensor;
  }

  const chunkDurationSec = chunkSamples.length / SAMPLE_RATE;
  const maxTokens = Math.min(
    MAX_DECODE_TOKENS,
    spec.maxPositionEmbeddings - 1,
    Math.max(16, Math.ceil(chunkDurationSec * 8)),
  );

  const generatedIds = [];
  let currentToken = spec.startTokenId;
  let lastToken = -1;
  let repeatCount = 0;

  for (let step = 0; step < maxTokens; step++) {
    signal?.throwIfAborted();

    const feeds = {
      [spec.inputIdsName]: new ort.Tensor("int64", BigInt64Array.from([BigInt(currentToken)]), [
        1, 1,
      ]),
      [spec.encoderHiddenName]: encoderHiddenStates,
      ...past,
    };
    if (spec.useCacheBranchName) {
      feeds[spec.useCacheBranchName] = step > 0 ? USE_CACHE_TRUE : USE_CACHE_FALSE;
    }

    const outputs = await stageStep("model_infer", () => decoder.run(feeds));
    const logitsTensor = outputs[spec.logitsName];
    const logits = logitsTensor.data;
    const vocabSize = logitsTensor.dims[logitsTensor.dims.length - 1];
    const offset = logits.length - vocabSize;

    let bestId = 0;
    let bestVal = -Infinity;
    for (let v = 0; v < vocabSize; v++) {
      const val = logits[offset + v];
      if (val > bestVal) {
        bestVal = val;
        bestId = v;
      }
    }

    if (bestId === spec.eosTokenId) {
      break;
    }

    if (bestId === lastToken) {
      repeatCount += 1;
      if (repeatCount > MAX_CONSECUTIVE_REPEATS) {
        break;
      }
    } else {
      lastToken = bestId;
      repeatCount = 1;
    }

    generatedIds.push(bestId);
    currentToken = bestId;

    // Merged decoder KV update:
    // Always update decoder self-attention KV, and ONLY save encoder cross-attention KV
    // from step 0 (when use_cache_branch=false), since step >= 1 emits dummy encoder KV.
    for (const entry of spec.decoderKvPairs) {
      past[entry.inputName] = outputs[entry.presentName];
    }
    if (step === 0) {
      for (const entry of spec.encoderKvPairs) {
        past[entry.inputName] = outputs[entry.presentName];
      }
    }
  }

  return tokenizer.decode(generatedIds);
}

function renderTranscript(format, { text, segments, durationSec, srt, vtt }) {
  switch (format) {
    case "text":
      return `${text}\n`;
    case "srt":
      return srt;
    case "vtt":
      return vtt;
    case "json":
      return `${JSON.stringify({ text, segments, durationSec }, null, 2)}\n`;
    default:
      throw inputError(`Unsupported output format: ${format}`, "Use one of: json, text, srt, vtt.");
  }
}

export async function transcribeSamples(
  samples16k,
  { chunkSec = DEFAULT_CHUNK_SEC, offline = false, signal, onProgress } = {},
) {
  signal?.throwIfAborted();
  const samples = normalizeSamples(samples16k);
  const clampedChunkSec = normalizeChunkSec(chunkSec);
  const durationSec = Number((samples.length / SAMPLE_RATE).toFixed(3));

  if (samples.length === 0) {
    return {
      model: MODEL_KEY,
      durationSec: 0,
      text: "",
      segments: [],
      srt: subtitles([], false),
      vtt: subtitles([], true),
    };
  }

  const chunks = splitAudioChunks(samples, clampedChunkSec);
  const activeChunks = [];
  for (const chunk of chunks) {
    const trimmed = trimChunkSilence(samples, chunk.start, chunk.end);
    if (trimmed) activeChunks.push(trimmed);
  }

  if (activeChunks.length === 0) {
    if (typeof onProgress === "function") {
      onProgress({
        stage: "done",
        message: "No speech detected in audio",
        progress: 1,
      });
    }
    return {
      model: MODEL_KEY,
      durationSec,
      text: "",
      segments: [],
      srt: subtitles([], false),
      vtt: subtitles([], true),
    };
  }

  const runtime = await loadMoonshine({ offline, signal, onProgress });
  signal?.throwIfAborted();

  const segments = await enqueueInference(async () => {
    const out = [];
    for (let i = 0; i < activeChunks.length; i++) {
      signal?.throwIfAborted();
      const chunk = activeChunks[i];
      if (typeof onProgress === "function") {
        onProgress({
          stage: "transcribe",
          message:
            activeChunks.length > 1
              ? `Transcribing chunk ${i + 1} of ${activeChunks.length}`
              : "Transcribing audio",
          progress: 0.25 + (i / activeChunks.length) * 0.7,
        });
      }

      const slice = samples.subarray(chunk.start, chunk.end);
      const chunkText = await decodeChunk(runtime, slice, { signal });
      if (chunkText) {
        out.push({
          start: Number((chunk.start / SAMPLE_RATE).toFixed(3)),
          end: Number((chunk.end / SAMPLE_RATE).toFixed(3)),
          text: chunkText,
        });
      }
    }
    return out;
  });

  const text = segments
    .map((segment) => segment.text.trim())
    .filter(Boolean)
    .join(" ");
  const srt = subtitles(segments, false);
  const vtt = subtitles(segments, true);

  if (typeof onProgress === "function") {
    onProgress({
      stage: "done",
      message: "Transcription complete",
      progress: 1,
    });
  }

  return {
    model: MODEL_KEY,
    durationSec,
    text,
    segments,
    srt,
    vtt,
  };
}

export async function transcribe({
  inputPath,
  outputPath,
  format = "json",
  chunkSec = DEFAULT_CHUNK_SEC,
  offline = false,
  overwrite = false,
  signal,
  onProgress,
} = {}) {
  signal?.throwIfAborted();

  const normalizedFormat = normalizeFormat(format);
  const clampedChunkSec = normalizeChunkSec(chunkSec);

  const hasOutputPath = outputPath !== undefined && outputPath !== null && outputPath !== "";
  if (hasOutputPath && (typeof outputPath !== "string" || !outputPath.trim())) {
    throw inputError(
      "outputPath must be a non-empty file path string.",
      "Pass a valid destination path or omit outputPath.",
    );
  }

  const absInput = await ensureReadableFile(inputPath);
  if (hasOutputPath) await assertOutputPathAllowed(outputPath, { overwrite, inputPaths: [absInput] });
  signal?.throwIfAborted();

  if (typeof onProgress === "function") {
    onProgress({
      stage: "decode",
      message: "Decoding audio to 16 kHz mono",
      progress: 0,
    });
  }

  const decoded = await decodeAudioToMono(absInput, SAMPLE_RATE, { signal });
  signal?.throwIfAborted();

  const result = await transcribeSamples(decoded.samples, {
    chunkSec: clampedChunkSec,
    offline,
    signal,
    onProgress:
      typeof onProgress === "function"
        ? (event) => {
            if (event && typeof event.modelKey === "string" && typeof event.fileName === "string") {
              onProgress(event);
              return;
            }
            if (event?.stage === "done") return;
            onProgress({
              stage: event.stage,
              message: event.message,
              progress: 0.1 + (event.progress ?? 0) * 0.85,
            });
          }
        : undefined,
  });

  let resolvedOut = null;
  let bytes = null;
  let digest = null;

  if (hasOutputPath) {
    signal?.throwIfAborted();
    if (typeof onProgress === "function") {
      onProgress({
        stage: "write",
        message: "Writing transcript output",
        progress: 0.96,
      });
    }
    const rendered = renderTranscript(normalizedFormat, result);
    const outBuf = Buffer.from(rendered, "utf8");
    resolvedOut = await writeOutputFile(outputPath, outBuf, { overwrite, inputPaths: [absInput] });
    bytes = outBuf.byteLength;
    digest = sha256(outBuf);
  }

  if (typeof onProgress === "function") {
    onProgress({
      stage: "done",
      message: "Transcription complete",
      progress: 1,
    });
  }

  return {
    tool: "transcribe",
    inputPath: absInput,
    outputPath: resolvedOut || null,
    model: MODEL_KEY,
    durationSec: result.durationSec,
    text: result.text,
    segments: result.segments,
    srt: result.srt,
    vtt: result.vtt,
    bytes,
    sha256: digest,
  };
}
