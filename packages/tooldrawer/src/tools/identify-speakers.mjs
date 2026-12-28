import { readFile } from "node:fs/promises";
import { extname } from "node:path";
import ort from "onnxruntime-node";
import { clock, openAudio, SampleQueue } from "../core/audio.mjs";
import { inputError } from "../core/errors.mjs";
import {
  assertOutputPathAllowed,
  ensureReadableFile,
  outputFilePath,
  resolveOutputPath,
  sha256,
  writeOutputFile,
} from "../core/io.mjs";
import {
  expandOriginModels,
  fetchOriginModel,
  originCacheStatus,
  prepareOriginModels,
  readOriginPins,
} from "../core/origin-assets.mjs";
import { step as stageStep } from "../core/stage.mjs";
import { TRANSCRIPT_ENCODING_ADVICE } from "../shared/formats.js";
import {
  HIDDEN_DIM,
  HISTORY_SAMPLES,
  HOP,
  LONG_PROFILE,
  N_MELS,
  NUM_SPEAKERS,
  SAMPLE_RATE,
  SUBSAMPLE_FACTOR,
  WIN_LEN,
  attachTranscript,
  createDiarizerState,
  extractTurns,
  formatSpeakers,
  parseTranscript,
  stepChunk,
} from "../shared/identify-speakers/core.js";

const FOLDER = "identify-speakers";
const TOOL_TITLE = "Identify Speakers";
const PINS_SHARED = "identify-speakers-origins.json";
const PINS_CHECKOUT = "../../../../src/tools/identify-speakers/origins.json";
const GRAPH_FILE = "onnx/model_q4.onnx";
const WEIGHTS_FILE = "onnx/model_q4.onnx_data";
const EXTERNAL_WEIGHTS_NAME = "model_q4.onnx_data";

const VALID_FORMATS = new Set(["json", "srt", "vtt", "txt"]);
const EXT_TO_FORMAT = { ".json": "json", ".srt": "srt", ".vtt": "vtt", ".txt": "txt" };

let cachedPinsPromise = null;
let cachedSessionKey = null;
let cachedSessionPromise = null;
let inferenceQueue = Promise.resolve();

function enqueueInference(fn) {
  const task = inferenceQueue.then(fn, fn);
  inferenceQueue = task.then(
    () => {},
    () => {},
  );
  return task;
}

async function getPins(origins) {
  if (origins) return origins;
  if (!cachedPinsPromise) {
    cachedPinsPromise = readOriginPins(PINS_SHARED, PINS_CHECKOUT).catch((error) => {
      cachedPinsPromise = null;
      throw error;
    });
  }
  return cachedPinsPromise;
}

export async function identifySpeakersModels(origins) {
  const pins = await getPins(origins);
  return expandOriginModels(pins);
}

export async function prepareIdentifySpeakersModels(options = {}) {
  const pins = await getPins(options.origins);
  return prepareOriginModels(FOLDER, TOOL_TITLE, pins, options);
}

export async function identifySpeakersCacheStatus(origins) {
  const pins = await getPins(origins);
  return originCacheStatus(FOLDER, pins);
}

function normalizeFormat(format, outputPath) {
  const rawFmt = format == null || format === "" ? null : String(format).trim().toLowerCase();
  const normalizedFmt = rawFmt === "text" ? "txt" : rawFmt;
  if (normalizedFmt && !VALID_FORMATS.has(normalizedFmt)) {
    throw inputError(
      `Unsupported output format: ${format}`,
      "Use one of: json, srt, vtt, txt (text is an alias for txt).",
      { format },
    );
  }
  const ext = outputPath == null ? "" : extname(outputFilePath(outputPath)).toLowerCase();
  const inferred = EXT_TO_FORMAT[ext] || null;
  if (normalizedFmt && inferred && normalizedFmt !== inferred) {
    throw inputError(
      `Output format (${normalizedFmt}) does not match file extension (${ext}).`,
      `Use a .${normalizedFmt} output path or omit --format.`,
      { format: normalizedFmt, outputPath },
    );
  }
  return normalizedFmt || inferred || "json";
}

function normalizeMaxSpeakers(maxSpeakers) {
  if (maxSpeakers === undefined || maxSpeakers === null) return NUM_SPEAKERS;
  if (typeof maxSpeakers !== "number" || !Number.isInteger(maxSpeakers) || maxSpeakers < 1 || maxSpeakers > NUM_SPEAKERS) {
    throw inputError(
      `Invalid maxSpeakers: ${String(maxSpeakers)}.`,
      `Provide an integer between 1 and ${NUM_SPEAKERS}.`,
      { maxSpeakers },
    );
  }
  return maxSpeakers;
}

function normalizeMinTurnSec(minTurnSec) {
  if (minTurnSec === undefined || minTurnSec === null) return 0.25;
  if (typeof minTurnSec !== "number" || !Number.isFinite(minTurnSec) || minTurnSec < 0.05 || minTurnSec > 30) {
    throw inputError(
      `Invalid minTurnSec: ${String(minTurnSec)}.`,
      "Provide a finite number from 0.05 to 30 seconds (default 0.25).",
      { minTurnSec },
    );
  }
  return minTurnSec;
}

function normalizeSpeakerNames(speakerNames) {
  if (speakerNames === undefined || speakerNames === null) return [];
  if (typeof speakerNames === "string") {
    return speakerNames
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  }
  if (Array.isArray(speakerNames)) {
    return speakerNames.map((s) => (typeof s === "string" ? s.trim() : ""));
  }
  throw inputError(
    "speakerNames must be an array of strings or a comma-separated string.",
    'For example: ["Host", "Guest"] or "Host,Guest".',
  );
}

async function loadDiarizerSession({ offline = false, signal, onProgress, origins } = {}) {
  const models = await identifySpeakersModels(origins);
  const graphModel = models.find((m) => m.file === GRAPH_FILE);
  const weightsModel = models.find((m) => m.file === WEIGHTS_FILE);
  if (!graphModel || !weightsModel) {
    throw inputError("Identify Speakers model pins are incomplete.");
  }

  const sessionKey = `${graphModel.sha256}:${weightsModel.sha256}`;
  if (cachedSessionPromise && cachedSessionKey === sessionKey) {
    return cachedSessionPromise;
  }

  const totalBytes = graphModel.bytes + weightsModel.bytes;
  let graphLoaded = 0;
  let weightsLoaded = 0;
  const emitDownload = () => {
    const loaded = graphLoaded + weightsLoaded;
    onProgress?.({
      stage: "download",
      message: "Downloading speaker diarization model",
      loaded,
      total: totalBytes,
      progress: Math.min(0.15, (loaded / totalBytes) * 0.15),
    });
  };

  const promise = (async () => {
    const graphAsset = await fetchOriginModel(FOLDER, TOOL_TITLE, graphModel, {
      offline,
      signal,
      onProgress: (ev) => {
        if (ev?.loaded != null) {
          graphLoaded = ev.loaded;
          emitDownload();
        } else if (ev?.stage === "wait") {
          onProgress?.(ev);
        }
      },
    });
    graphLoaded = graphModel.bytes;

    const weightsAsset = await fetchOriginModel(FOLDER, TOOL_TITLE, weightsModel, {
      offline,
      signal,
      onProgress: (ev) => {
        if (ev?.loaded != null) {
          weightsLoaded = ev.loaded;
          emitDownload();
        } else if (ev?.stage === "wait") {
          onProgress?.(ev);
        }
      },
    });
    weightsLoaded = weightsModel.bytes;
    signal?.throwIfAborted();

    onProgress?.({ stage: "session", message: "Loading speaker diarization model", progress: 0.16 });
    const session = await stageStep("model_session", () =>
      ort.InferenceSession.create(graphAsset.bytes, {
        executionProviders: ["cpu"],
        logSeverityLevel: 3,
        externalData: [{ path: EXTERNAL_WEIGHTS_NAME, data: weightsAsset.bytes }],
      }),
    );
    return {
      session,
      cachedModel: Boolean(graphAsset.cached && weightsAsset.cached),
    };
  })().catch((error) => {
    if (cachedSessionPromise === promise) {
      cachedSessionPromise = null;
      cachedSessionKey = null;
    }
    throw error;
  });

  cachedSessionKey = sessionKey;
  cachedSessionPromise = promise;
  return promise;
}

/**
 * Identify who speaks and when in an audio or video recording using Nemotron-3-Diarization ONNX Q4.
 */
export async function identifySpeakers({
  inputPath,
  outputPath,
  format,
  transcriptPath,
  speakerNames,
  maxSpeakers = NUM_SPEAKERS,
  minTurnSec = 0.25,
  overwrite = false,
  offline = false,
  full = false,
  signal,
  onProgress = () => {},
  origins,
} = {}) {
  signal?.throwIfAborted();

  const resolvedFormat = normalizeFormat(format, outputPath);
  const clampedMaxSpeakers = normalizeMaxSpeakers(maxSpeakers);
  const validatedMinTurnSec = normalizeMinTurnSec(minTurnSec);
  const names = normalizeSpeakerNames(speakerNames);

  const absInput = await ensureReadableFile(inputPath);
  const inputPaths = [absInput];

  let parsedTranscript = null;
  let absTranscript = null;
  if (transcriptPath !== undefined && transcriptPath !== null && String(transcriptPath).trim() !== "") {
    absTranscript = await ensureReadableFile(transcriptPath);
    inputPaths.push(absTranscript);
    parsedTranscript = await stageStep("input_read", async () => {
      try {
        return parseTranscript(await readFile(absTranscript, { signal }), absTranscript);
      } catch (error) {
        signal?.throwIfAborted();
        // Other parser messages can quote the transcript.
        throw inputError(
          "Could not read transcript file.",
          error?.message === TRANSCRIPT_ENCODING_ADVICE ? TRANSCRIPT_ENCODING_ADVICE
            : "Choose a JSON, SRT or VTT transcript with timestamps, or use just the recording.",
        );
      }
    });
  }

  const targetPath = resolveOutputPath(absInput, outputPath, resolvedFormat, "-speakers");
  const outPath = await assertOutputPathAllowed(targetPath, { overwrite, inputPaths });
  signal?.throwIfAborted();

  let maxProgress = 0;
  const emitProgress = (ev) => {
    if (ev && typeof ev.progress === "number" && Number.isFinite(ev.progress)) {
      const clamped = Math.max(maxProgress, Math.min(1, ev.progress));
      maxProgress = clamped;
      onProgress({ ...ev, progress: clamped });
    } else {
      onProgress(ev);
    }
  };

  emitProgress({ stage: "decode", message: "Decoding audio to 16 kHz mono", progress: 0 });
  const audio = await openAudio(absInput, SAMPLE_RATE, { signal });
  const queue = new SampleQueue(audio.blocks);

  const profile = LONG_PROFILE;
  const winFrames = (profile.chunk + profile.right) * SUBSAMPLE_FACTOR;
  const wSamp = (winFrames - 1) * HOP + (WIN_LEN >> 1);

  const { durationSec, flatProbs } = await enqueueInference(async () => {
    const state = createDiarizerState(profile);
    const probChunks = [];
    let totalFrames = 0;
    let totalSamples = 0;
    let prevTail = new Float32Array(0);
    let runtime = null;

    const runModel = async ({ inputFeatures, frames, cachedEmbeds, ctxLen, attentionMask, totalEnc }) => {
      signal?.throwIfAborted();
      runtime ??= await loadDiarizerSession({ offline, signal, onProgress: emitProgress, origins });
      signal?.throwIfAborted();
      const feeds = {
        input_features: new ort.Tensor("float32", inputFeatures, [1, frames, N_MELS]),
        cached_embeds: new ort.Tensor("float32", cachedEmbeds, [1, ctxLen, HIDDEN_DIM]),
        attention_mask: new ort.Tensor("int64", attentionMask, [1, totalEnc]),
      };
      let out;
      try {
        out = await stageStep("model_infer", () => runtime.session.run(feeds));
        return {
          logits: Float32Array.from(out.logits.data),
          chunkEmbeds: Float32Array.from(out.chunk_embeds.data),
          silenceEmbeds: Float32Array.from(out.silence_embeds.data),
        };
      } finally {
        for (const tensor of Object.values(feeds)) tensor?.dispose?.();
        if (out) {
          for (const tensor of Object.values(out)) tensor?.dispose?.();
        }
      }
    };

    try {
      for (;;) {
        signal?.throwIfAborted();
        await queue.fill(wSamp);
        if (!queue.length) break;

        // Ensure model download & ORT session load run before emitting diarize progress (0.18+)
        // so progress stays strictly monotonic.
        if (!runtime) {
          runtime = await loadDiarizerSession({ offline, signal, onProgress: emitProgress, origins });
          signal?.throwIfAborted();
        }

        const avail = Math.min(queue.length, wSamp);
        const peek = queue.peek(avail);
        const windowPcm = new Float32Array(prevTail.length + avail);
        if (prevTail.length) windowPcm.set(prevTail, 0);
        windowPcm.set(peek, prevTail.length);

        const doneSec = totalSamples / SAMPLE_RATE;
        emitProgress({
          stage: "diarize",
          message: audio.seconds
            ? `Identifying speakers: ${clock(doneSec)} of ${clock(audio.seconds)}`
            : `Identifying speakers: ${clock(doneSec)}`,
          ...(audio.seconds
            ? { progress: Math.min(0.94, 0.18 + 0.76 * (doneSec / audio.seconds)) }
            : { progress: 0.18 }),
        });

        const step = await stepChunk(state, windowPcm, prevTail.length, runModel);
        if (step.commit > 0) {
          probChunks.push(step.frameProbs);
          totalFrames += step.commit;
        }

        const consumed = step.done ? queue.length : Math.min(queue.length, step.commit * HOP);
        const taken = queue.take(consumed);
        totalSamples += taken.length;

        if (step.done || step.commit <= 0) break;

        if (taken.length >= HISTORY_SAMPLES) {
          prevTail = taken.slice(taken.length - HISTORY_SAMPLES);
        } else {
          const combined = new Float32Array(prevTail.length + taken.length);
          combined.set(prevTail, 0);
          combined.set(taken, prevTail.length);
          prevTail = combined.slice(Math.max(0, combined.length - HISTORY_SAMPLES));
        }
      }
    } finally {
      await queue.close();
    }

    const flat = new Float32Array(totalFrames * NUM_SPEAKERS);
    let write = 0;
    for (const chunk of probChunks) {
      flat.set(chunk, write);
      write += chunk.length;
    }
    return {
      durationSec: totalSamples / SAMPLE_RATE,
      flatProbs: flat,
    };
  });

  signal?.throwIfAborted();
  const baseResult = extractTurns(flatProbs, {
    durationSec,
    minOnSec: validatedMinTurnSec,
    minOffSec: validatedMinTurnSec,
    maxSpeakers: clampedMaxSpeakers,
    speakerNames: names,
  });

  const finalResult = parsedTranscript
    ? attachTranscript(baseResult, parsedTranscript)
    : { ...baseResult, transcriptAligned: false };

  const overlapCount = finalResult.turns.reduce((acc, t) => acc + (t.overlap ? 1 : 0), 0);
  const formatted = formatSpeakers(finalResult, resolvedFormat);
  const outBuf = Buffer.from(formatted, "utf8");

  emitProgress({ stage: "write", message: "Writing speaker timeline", progress: 0.96 });
  const writtenPath = await writeOutputFile(outPath, outBuf, { overwrite, inputPaths, signal });
  const digest = sha256(outBuf);

  emitProgress({
    stage: "done",
    message: finalResult.speakerCount
      ? `Found ${finalResult.speakerCount} speaker${finalResult.speakerCount === 1 ? "" : "s"}`
      : "No speech detected in audio",
    progress: 1,
  });

  return {
    tool: "identify-speakers",
    inputPath: absInput,
    path: writtenPath,
    outputPath: writtenPath,
    format: resolvedFormat,
    durationSec: finalResult.durationSec,
    speakerCount: finalResult.speakerCount,
    turnCount: finalResult.turns.length,
    overlapCount,
    speakers: finalResult.speakers,
    transcriptAligned: Boolean(finalResult.transcriptAligned),
    bytes: outBuf.byteLength,
    sha256: digest,
    turns: finalResult.turns,
  };
}
