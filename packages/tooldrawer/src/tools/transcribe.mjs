import os from "node:os";
import * as ort from "../core/ort.mjs";
import { step as stageStep } from "../core/stage.mjs";
import { fetchAsset } from "../core/assets.mjs";
import { clock, openAudio, SampleQueue } from "../core/audio.mjs";
import { assertOutputPathAllowed, sha256, ensureReadableFile, writeOutputFile } from "../core/io.mjs";
import { inputError } from "../core/errors.mjs";
import { finishedPieces } from "../core/finished.mjs";
import { SPEECH_CPU } from "../core/speech-cpu.mjs";
import { noSpeechWarning } from "../core/speech-warning.mjs";
import { transcriptFormat } from "../core/transcript-format.mjs";
import { subtitleMilliseconds, subtitles } from "../shared/formats.js";
import { speechCuts, speechSpan } from "../shared/speech-cuts.js";
import { captionLines, subtitleCues, timedSubtitleCues } from "../shared/subtitle-cues.js";

const MODEL_KEY = "moonshine-tiny-ONNX";
const CONFIG_FILE = "config.json";
const TOKENIZER_FILE = "tokenizer.json";
const ENCODER_FILE = "onnx/encoder_model_quantized.onnx";
const DECODER_FILE = "onnx/decoder_model_merged_quantized.onnx";

const SAMPLE_RATE = 16000;
const DEFAULT_CHUNK_SEC = 25;
const MIN_CHUNK_SEC = 5;
const MAX_CHUNK_SEC = 30;
// speechCuts keeps at least this much for the recording's last chunk.
const MIN_TAIL_SEC = 2;
const SILENCE_RMS_THRESHOLD = 1e-4;
const SILENCE_WINDOW_SAMPLES = Math.round(0.02 * SAMPLE_RATE);
const SILENCE_TRIM_TRIGGER_SAMPLES = Math.round(0.3 * SAMPLE_RATE);
const SILENCE_TRIM_PAD_SAMPLES = Math.round(0.15 * SAMPLE_RATE);
const MIN_ENCODER_SAMPLES = 1600;
const MAX_DECODE_TOKENS = 448;
const MAX_CONSECUTIVE_REPEATS = 8;

const utf8Decoder = new TextDecoder("utf-8", { fatal: false });
const USE_CACHE_FALSE = new ort.Tensor("bool", [false], [1]);
const USE_CACHE_TRUE = new ort.Tensor("bool", [true], [1]);

// Text already heard in this process, by a hash of the exact samples. A 12-hour
// recording is under 2 MB of text.
const heard = finishedPieces(8 * 1024 * 1024);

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

function normalizeChunkSec(chunkSec = DEFAULT_CHUNK_SEC) {
  if (typeof chunkSec !== "number" || !Number.isFinite(chunkSec) || chunkSec < MIN_CHUNK_SEC || chunkSec > MAX_CHUNK_SEC) {
    throw inputError(
      `Invalid chunkSec: ${String(chunkSec)}`,
      `Provide a finite chunk duration of ${MIN_CHUNK_SEC}–${MAX_CHUNK_SEC} seconds.`,
      { chunkSec },
    );
  }
  return chunkSec;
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
    onProgress,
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
      extra: SPEECH_CPU,
    };

    const [encoder, decoder] = await stageStep("model_session", () => Promise.all([
      ort.InferenceSession.create(encoderAsset.path ?? encoderAsset.bytes, sessionOptions),
      ort.InferenceSession.create(decoderAsset.path ?? decoderAsset.bytes, sessionOptions),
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

// Round on the sample clock. Decimal seconds can put a half-millisecond tie
// just below the boundary. A nonempty clip needs at least one millisecond.
function transcriptTime(samples) {
  return samples === 0 ? 0 : Math.max(1, Math.round(samples / (SAMPLE_RATE / 1000))) / 1000;
}

// A positive word interval can round to a single instant on the SRT and WebVTT clock.
function roundedSubtitleCues(captions, samples) {
  const collapsed = ({ start, end }) => start < end && subtitleMilliseconds(start) === subtitleMilliseconds(end);
  const durationMs = subtitleMilliseconds(transcriptTime(samples));
  if (!captions.length || !durationMs) return captions;
  const cues = durationMs === 1 || captions.some(collapsed) ? fitSubtitleCues(captions, durationMs) : captions;
  // Add Captions divides the cue evenly. Compare the last word's share with
  // the rounded overhang in samples, since a word cannot start at EOF.
  const last = cues.at(-1), perMs = SAMPLE_RATE / 1000;
  const end = subtitleMilliseconds(last.end) * perMs;
  if (durationMs > 1 && end > samples) {
    const words = last.text.trim().split(/\s+/).length;
    const span = end - subtitleMilliseconds(last.start) * perMs;
    if (span <= (end - samples) * words) return fitSubtitleCues(captions, durationMs - 1);
  }
  return cues;
}

function fitSubtitleCues(captions, durationMs) {
  const count = Math.min(captions.length, durationMs);
  const cues = [];
  let previousEnd = 0;
  for (let i = 0; i < count; i++) {
    const cue = captions[i];
    // Reserve one millisecond per remaining cue so the last one still fits.
    const latestEnd = durationMs - (count - i - 1);
    const start = Math.min(latestEnd - 1, Math.max(previousEnd, subtitleMilliseconds(cue.start)));
    // End an overlapping phrase when the next one starts.
    const until = Math.min(cue.end, captions[i + 1]?.start ?? cue.end);
    const end = Math.min(latestEnd, Math.max(start + 1, subtitleMilliseconds(until)));
    cues.push({ start: start / 1000, end: end / 1000, text: cue.text });
    previousEnd = end;
  }
  // More cues than milliseconds. Rewrap the remaining words as one cue.
  if (count < captions.length) {
    const tail = captions.slice(count - 1).map(cue => cue.text).join(" ");
    cues.at(-1).text = captionLines(tail.replaceAll("\n", " "));
  }
  return cues;
}

function renderTranscript(format, { text, segments, durationSec, srt, vtt, words }) {
  switch (format) {
    case "text":
      return `${text}\n`;
    case "srt":
      return srt;
    case "vtt":
      return vtt;
    case "json":
      return `${JSON.stringify({ text, segments, durationSec, ...(words && { version: 1, language: "en", words }) }, null, 2)}\n`;
    default:
      throw inputError(`Unsupported output format: ${format}`, "Use one of: json, text, srt, vtt.");
  }
}

// Read the recording chunk by chunk, so its length does not decide how much
// memory this needs. Yields each chunk that holds sound, and where it starts.
async function* speechChunks(queue, chunkSec) {
  for (let at = 0; ; ) {
    const window = Math.round(chunkSec * SAMPLE_RATE) + MIN_TAIL_SEC * SAMPLE_RATE;
    await queue.fill(window);
    if (!queue.length) return;
    // The next cut only depends on this window, so it is the cut the whole recording gives.
    const chunk = queue.take(speechCuts(queue.peek(window), SAMPLE_RATE, chunkSec)[1]);
    const heard = trimChunkSilence(chunk, 0, chunk.length);
    if (heard) yield { at: at + heard.start, samples: chunk.slice(heard.start, heard.end) };
    at += chunk.length;
  }
}

export async function transcribe({
  inputPath,
  outputPath,
  format,
  chunkSec = DEFAULT_CHUNK_SEC,
  captionScript,
  wordTimestamps = false,
  cache = true,
  offline = false,
  overwrite = false,
  signal,
  onProgress = () => {},
} = {}) {
  signal?.throwIfAborted();

  const savedFormat = transcriptFormat(format, outputPath);
  const clampedChunkSec = normalizeChunkSec(chunkSec);

  const hasOutputPath = outputPath != null;
  if (hasOutputPath && (typeof outputPath !== "string" || !outputPath.trim())) {
    throw inputError(
      "outputPath must be a non-empty file path string.",
      "Pass a valid destination path or omit outputPath.",
    );
  }

  const absInput = await ensureReadableFile(inputPath);
  if (hasOutputPath) outputPath = await assertOutputPathAllowed(outputPath, { overwrite, inputPaths: [absInput] });
  signal?.throwIfAborted();

  onProgress({ stage: "decode", message: "Decoding audio to 16 kHz mono", progress: 0 });
  const videoClock = /\.(mp4|m4v|mov|webm|mkv)$/i.test(absInput);
  const videoTiming = wordTimestamps && videoClock;
  const audio = videoTiming ? null : await openAudio(absInput, SAMPLE_RATE, { signal, videoClock });
  let samples = 0;
  const queue = new SampleQueue((async function* () {
    for await (const block of audio.blocks) {
      samples += block.length;
      yield block;
    }
  })());

  async function timedTranscript() {
    const { timedSpeech, videoPcm } = await import("../core/local-video.mjs");
    try {
      const limit = 1800 * SAMPLE_RATE;
      let pcm;
      if (videoTiming) {
        pcm = await videoPcm(absInput, signal);
        samples = pcm.length;
      } else {
        await queue.fill(limit + 1);
        if (queue.length > limit) throw inputError("Word timing supports up to 30 minutes of audio.");
        pcm = queue.take(queue.length);
      }
      if (!samples) throw inputError("Choose a recording with speech.");
      const { words, analysisCached } = await timedSpeech(pcm, samples / SAMPLE_RATE,
        { offline, signal, onProgress, cache });
      return { texts: words.map(w => w.text), segments: timedSubtitleCues(words), words, analysisCached };
    } finally {
      await queue.close();
    }
  }

  // A batch can supply the words it just narrated. Only use the whole
  // script if it fits one timing window. Never put script text in the
  // audio recognition cache, where another job could pick it up.
  const scripted = !wordTimestamps && captionScript && ["srt", "vtt"].includes(savedFormat) &&
    !/[<>]/.test(captionScript) && audio.seconds > 0 && audio.seconds < clampedChunkSec;
  async function chunkTranscript() {
    const texts = [], segments = [];
    let runtime;
    try {
      for await (const chunk of speechChunks(queue, clampedChunkSec)) {
        signal?.throwIfAborted();
        const done = chunk.at / SAMPLE_RATE;
        onProgress({
          stage: "transcribe",
          message: audio.seconds ? `Transcribing: ${clock(done)} of ${clock(audio.seconds)}` : `Transcribing: ${clock(done)}`,
          // A file that does not state its length has no percentage.
          ...(audio.seconds && { progress: Math.min(0.95, done / audio.seconds) }),
        });
        const key = sha256(new Uint8Array(chunk.samples.buffer, chunk.samples.byteOffset, chunk.samples.byteLength));
        let text = scripted ? captionScript.trim() : heard.get(key);
        if (text === undefined) {
          runtime ??= await loadMoonshine({ offline, signal, onProgress });
          text = await decodeChunk(runtime, chunk.samples, { signal });
          // Nothing was heard. Listen again to the part that stands out, a stricter part each time.
          for (let part = .35; part < 1 && !text; part += .25) {
            const span = speechSpan(chunk.samples, SAMPLE_RATE, part);
            if (span) text = await decodeChunk(runtime, chunk.samples.slice(...span), { signal });
          }
          heard.add(key, text, 2 * text.length + key.length);
        }
        if (!text) continue;
        texts.push(text);
        const cueTime = (seconds) => transcriptTime(chunk.at + Math.round(seconds * SAMPLE_RATE));
        for (const cue of subtitleCues(text, chunk.samples, SAMPLE_RATE)) {
          segments.push({ start: cueTime(cue.start), end: cueTime(cue.end), text: cue.text });
        }
      }
    } finally {
      await queue.close();
    }
    return { texts, segments };
  }

  const { texts, segments, words, analysisCached } = await enqueueInference(wordTimestamps ? timedTranscript : chunkTranscript);
  const captions = segments.map((segment) => ({ ...segment, text: captionLines(segment.text) }));
  const cues = words ? roundedSubtitleCues(captions, samples) : captions;
  const result = {
    durationSec: transcriptTime(samples),
    text: texts.join(" "),
    ...(words && { version: 1, language: "en", words, analysisCached }),
    segments,
    srt: subtitles(cues, false),
    vtt: subtitles(cues, true),
  };

  let resolvedOut = null;
  let bytes = null;
  let digest = null;

  if (hasOutputPath) {
    signal?.throwIfAborted();
    onProgress({ stage: "write", message: "Writing transcript output", progress: 0.96 });
    const outBuf = Buffer.from(renderTranscript(savedFormat, result), "utf8");
    resolvedOut = await writeOutputFile(outputPath, outBuf, { overwrite, inputPaths: [absInput], signal });
    bytes = outBuf.byteLength;
    digest = sha256(outBuf);
  }

  onProgress({
    stage: "done",
    message: segments.length ? "Transcription complete" : "No speech detected in audio",
    progress: 1,
  });

  return {
    tool: "transcribe", inputPath: absInput, outputPath: resolvedOut, model: wordTimestamps ? "cohere-transcribe-2.0-nano-ONNX" : MODEL_KEY, ...result, bytes, sha256: digest,
    ...(!segments.length && { warning: noSpeechWarning(hasOutputPath, savedFormat) }),
  };
}
