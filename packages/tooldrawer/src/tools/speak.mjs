import * as ort from "onnxruntime-node";
import { step as stageStep } from "../core/stage.mjs";
import { dictionary } from "cmu-pronouncing-dictionary";
import { fetchAsset } from "../core/assets.mjs";
import { assertOutputPathAllowed, sha256, resolveOutputPath, writeOutputFile } from "../core/io.mjs";
import { inputError } from "../core/errors.mjs";
import { phonemes, groups } from "../shared/english.js";
import { ENGLISH_ONLY, canRead, readable, splitSentences, unreadableNote } from "../shared/voice-sentences.js";
import { encodeWav } from "../shared/encode-wav.js";
import { packVoice } from "../shared/voice-pcm.js";
import { VOICES, DEFAULT_VOICE, resolveVoice, getVoice } from "./voices.mjs";

export { VOICES, DEFAULT_VOICE, resolveVoice };

const MODEL_KEY = "Kokoro-82M-v1.0-ONNX";
const MODEL_FILE = "onnx/model_quantized.onnx";
const TOKENIZER_FILE = "tokenizer.json";
const SAMPLE_RATE = 24000;
const WAV_HEADER_BYTES = 44;
const BYTES_PER_SECOND = SAMPLE_RATE * 2;
const STYLE_DIM = 256;
const PEAK_LIMIT = 0.98;
const MIN_SPEED = 0.5;
const MAX_SPEED = 2.0;
const MAX_TEXT_LENGTH = 30_000;

const textDecoder = new TextDecoder();

const getSession = voiceSessionCache(loadSession);
let inferenceQueue = Promise.resolve();

function enqueueInference(fn) {
  const task = inferenceQueue.then(fn, fn);
  inferenceQueue = task.then(
    () => {},
    () => {},
  );
  return task;
}

function validateSpeakOptions({ text, voice, speed = 1.0 }) {
  if (typeof text !== "string" || !text.trim()) {
    throw inputError(
      "Text must be a non-empty string.",
      "Provide English text to synthesize.",
    );
  }
  if (text.length > MAX_TEXT_LENGTH) {
    throw inputError(
      `Text exceeds maximum length of ${MAX_TEXT_LENGTH} characters (received ${text.length}).`,
      `Split the input into chunks of ${MAX_TEXT_LENGTH} characters or fewer.`,
      { length: text.length, maxLength: MAX_TEXT_LENGTH },
    );
  }
  if (!canRead(text)) throw inputError(ENGLISH_ONLY, "Provide text with English words or numbers.");
  if (typeof speed !== "number" || !Number.isFinite(speed) || speed < MIN_SPEED || speed > MAX_SPEED) {
    throw inputError(
      `Speed must be a finite number between ${MIN_SPEED} and ${MAX_SPEED}.`,
      "Use 1.0 for normal speed, lower for slower speech, or higher for faster speech.",
      { speed, min: MIN_SPEED, max: MAX_SPEED },
    );
  }

  const voiceId = resolveVoice(voice);
  const voiceMeta = getVoice(voiceId);

  return {
    text,
    voiceId,
    voiceName: voiceMeta?.name ?? voiceId,
    speed,
  };
}

function toFloat32Style(bytes) {
  if (bytes.byteLength < STYLE_DIM * 4 || bytes.byteLength % 4 !== 0) {
    throw new Error(`Invalid Kokoro voice embedding size: ${bytes.byteLength} bytes`);
  }
  if (bytes.byteOffset % 4 === 0) {
    return new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
  }
  const aligned = new Uint8Array(bytes.byteLength);
  aligned.set(bytes);
  return new Float32Array(aligned.buffer);
}

async function loadSession({ compact, offline, onProgress, signal }) {
  signal?.throwIfAborted();
  const [modelAsset, tokenizerAsset] = await Promise.all([
    fetchAsset(MODEL_KEY, MODEL_FILE, {
      preferCompact: Boolean(compact),
      offline: Boolean(offline),
      onProgress,
      signal,
    }),
    fetchAsset(MODEL_KEY, TOKENIZER_FILE, {
      preferCompact: Boolean(compact),
      offline: Boolean(offline),
      onProgress,
      signal,
    }),
  ]);
  signal?.throwIfAborted();

  const session = await stageStep("model_session", () => ort.InferenceSession.create(modelAsset.bytes, {
    intraOpNumThreads: 4,
    logSeverityLevel: 3,
  }));

  const tokenizerData = JSON.parse(textDecoder.decode(tokenizerAsset.bytes));
  const vocab = tokenizerData?.model?.vocab;
  if (!vocab || typeof vocab !== "object") {
    throw new Error("Invalid Kokoro tokenizer.json: missing model.vocab");
  }

  return {
    session,
    vocab,
    initialCached: Boolean(modelAsset.cached),
  };
}

export function voiceSessionCache(load) {
  let activeSession;
  return async function getSession(opts) {
    // Retain a single model. A strict request must never use compact weights.
    // Only share a pending load with callers using the same cancellation policy.
    const compact = Boolean(opts.compact);
    const current = activeSession;
    if (current && current.compact === compact) {
      if (current.loaded) return { ...current.loaded, cachedModel: true };
      if (current.signal === opts.signal && current.offline === opts.offline) return current.pending;
    }
    const entry = { compact, signal: opts.signal, offline: opts.offline };
    activeSession = entry;
    entry.pending = load(opts).then(loaded => {
      entry.loaded = loaded;
      entry.signal = undefined;
      return { ...loaded, cachedModel: loaded.initialCached };
    }, error => {
      if (activeSession === entry) activeSession = undefined;
      throw error;
    });
    return entry.pending;
  };
}

// The token groups one script is voiced in. Each sentence is voiced on its own,
// as the website does, so no breath falls inside one. Words in a script the
// voice cannot read are passed over, and the result's `warning` names them.
export function speechGroups(text, voiceId, vocab) {
  return splitSentences(text)
    .filter(canRead)
    .flatMap((sentence) => groups(phonemes(readable(sentence).text, dictionary, voiceId.startsWith("b")), vocab));
}

export async function speakToBuffer(opts = {}) {
  if (!opts || typeof opts !== "object") {
    throw inputError("Options must be an object with a non-empty text field.");
  }

  const {
    text,
    voice,
    speed = 1.0,
    compact = true,
    offline = false,
    signal,
    onProgress,
  } = opts;

  signal?.throwIfAborted();
  const validated = validateSpeakOptions({ text, voice, speed });

  const [{ session, vocab, cachedModel }, voiceAsset] = await Promise.all([
    getSession({ compact, offline, onProgress, signal }),
    fetchAsset(MODEL_KEY, `voices/${validated.voiceId}.bin`, {
      offline: Boolean(offline),
      onProgress,
      signal,
    }),
  ]);
  signal?.throwIfAborted();

  const style = toFloat32Style(voiceAsset.bytes);
  let lines;
  try {
    lines = speechGroups(validated.text, validated.voiceId, vocab);
  } catch (err) {
    if (err?.code === "empty_input" || err?.code === "too_large") {
      throw inputError(err.message);
    }
    throw err;
  }

  const warning = unreadableNote(validated.text);
  const chunks = await enqueueInference(async () => {
    const encodedChunks = [];
    const maxStyleIndex = Math.floor(style.length / STYLE_DIM) - 1;
    const speedTensor = new ort.Tensor("float32", Float32Array.of(validated.speed), [1]);

    try {
      for (const ids of lines) {
        signal?.throwIfAborted();
        const styleIndex = Math.max(0, Math.min(ids.length - 2, maxStyleIndex));
        const offset = styleIndex * STYLE_DIM;
        const inputIdsTensor = new ort.Tensor("int64", BigInt64Array.from(ids, BigInt), [1, ids.length]);
        const styleTensor = new ort.Tensor(
          "float32",
          style.subarray(offset, offset + STYLE_DIM),
          [1, STYLE_DIM],
        );

        let waveform;
        try {
          ({ waveform } = await stageStep("model_infer", () => session.run({
            input_ids: inputIdsTensor,
            style: styleTensor,
            speed: speedTensor,
          })));
          // Keep occasional peaks above full scale from clipping during PCM conversion.
          const pcm = waveform.data;
          let peak = 0;
          for (let i = 0; i < pcm.length; i++) {
            peak = Math.max(peak, Math.abs(pcm[i]));
          }
          if (peak > PEAK_LIMIT) {
            const scale = PEAK_LIMIT / peak;
            for (let i = 0; i < pcm.length; i++) {
              pcm[i] *= scale;
            }
          }
          encodedChunks.push(packVoice(pcm, SAMPLE_RATE).audio);
        } finally {
          waveform?.dispose?.();
          inputIdsTensor.dispose?.();
          styleTensor.dispose?.();
        }
      }
    } finally {
      speedTensor.dispose?.();
    }

    return encodedChunks;
  });

  signal?.throwIfAborted();
  const wavBuf = Buffer.from(await encodeWav(chunks, SAMPLE_RATE).arrayBuffer());
  const wavHash = sha256(wavBuf);
  const durationSec = Number(((wavBuf.length - WAV_HEADER_BYTES) / BYTES_PER_SECOND).toFixed(3));

  return {
    buffer: wavBuf,
    wav: wavBuf,
    voice: validated.voiceId,
    voiceName: validated.voiceName,
    speed: validated.speed,
    durationSec,
    sampleRate: SAMPLE_RATE,
    bytes: wavBuf.length,
    sha256: wavHash,
    cachedModel,
    characters: validated.text.length,
    // Words the voice had to leave out, so nobody publishes audio with a gap unawares.
    ...(warning && { warning }),
  };
}

export async function speak(opts = {}) {
  if (!opts || typeof opts !== "object") {
    throw inputError("Options must be an object with a non-empty text field.");
  }

  const { outputPath, overwrite = false, ...synthesisOpts } = opts;
  if (outputPath !== undefined && outputPath !== null && typeof outputPath !== "string") {
    throw inputError("outputPath must be a string.", "Provide a file path such as ./speech.wav.");
  }
  const trimmedOutput = typeof outputPath === "string" ? outputPath.trim() : "";

  if (trimmedOutput) await assertOutputPathAllowed(trimmedOutput, { overwrite });
  const result = await speakToBuffer(synthesisOpts);
  synthesisOpts.signal?.throwIfAborted();

  const defaultName = `${result.voice.slice(3)}-${result.sha256.slice(0, 8)}.wav`;
  const outPath = resolveOutputPath(null, trimmedOutput || defaultName, "wav", "");
  await writeOutputFile(outPath, result.buffer, { overwrite });

  return {
    tool: "speak",
    path: outPath,
    voice: result.voice,
    voiceName: result.voiceName,
    speed: result.speed,
    durationSec: result.durationSec,
    sampleRate: result.sampleRate,
    bytes: result.bytes,
    sha256: result.sha256,
    cachedModel: result.cachedModel,
    characters: result.characters,
    ...(result.warning && { warning: result.warning }),
  };
}
