import os from "node:os";
import * as ort from "onnxruntime-node";
import { step as stageStep } from "../core/stage.mjs";
import { dictionary } from "cmu-pronouncing-dictionary";
import { MAX_SPEECH_CHARS } from "../catalog.mjs";
import { fetchAsset } from "../core/assets.mjs";
import { noteFallbacks, noteModel } from "../core/diagnostics.mjs";
import { modelIdentity } from "../core/model-identity.mjs";
import { speechWarning } from "../core/speech-warning.mjs";
import { finishedPieces } from "../core/finished.mjs";
import { floatConvolutions } from "../core/kokoro-float.mjs";
import { faster } from "../core/tempo.mjs";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { assertOutputFolder, assertOutputPathAllowed, sha256, resolveOutputPath, writeOutputFile } from "../core/io.mjs";
import { inputError, ToolError } from "../core/errors.mjs";
import { phonemes, groups } from "../shared/english.js";
import { ENGLISH_ONLY, canRead, readable, splitSentences } from "../shared/voice-sentences.js";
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

// What floatConvolutions() must make of each verified download: SHA-256 in, SHA-256 out.
export const FLOAT_MODELS = {
  // The compact file, decoded.
  e938defc8ff756e4ceb59893b65e771a30c788c152620a817807398eeee1dc2e: "1618109c8d53cefaab89b66fbb6c4de41cf0d0618d5f8afad927d8ec66e86b2a",
  // The standard Q8 file.
  fbae9257e1e05ffc727e951ef9b9c98418e6d79f1c9b6b13bd59f5c9028a1478: "78bb28305dfdc36e95937b5a80913e2168be646ef9b7ff87d5f7608a370c6e4e",
};

const textDecoder = new TextDecoder();

// Speech already voiced in this process, by exactly what the model was given.
// 128 MB holds about 45 minutes, more than the longest script makes.
const voiced = finishedPieces(128 * 1024 * 1024);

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
  if (text.length > MAX_SPEECH_CHARS) {
    throw inputError(
      `Text exceeds maximum length of ${MAX_SPEECH_CHARS} characters (received ${text.length}).`,
      `Split the input into chunks of ${MAX_SPEECH_CHARS} characters or fewer.`,
      { length: text.length, maxLength: MAX_SPEECH_CHARS },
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

// The float version is about three times as fast on Apple silicon. Linux and
// Windows start with the quantized graph.
const FLOAT_IS_FASTER = process.platform === "darwin";
const SESSION_OPTIONS = { intraOpNumThreads: 4, logSeverityLevel: 3 };
const FLOAT_OPTIONS = {
  ...SESSION_OPTIONS,
  // Half the cores, so the rest of the computer stays responsive.
  intraOpNumThreads: Math.min(8, Math.max(4, os.availableParallelism() >> 1)),
  // Without this, onnxruntime dequantizes the weights again on every run.
  extra: { session: { disable_quant_qdq: "1" } },
};

// The float version of a verified file, or nothing if the rewrite is not
// exactly the one that was tested.
export function floatModel({ bytes, sha256: digest }) {
  try {
    const model = floatConvolutions(bytes);
    if (sha256(model) === FLOAT_MODELS[digest]) return model;
  } catch { /* Not the graph the rewrite knows. */ }
}

async function openGraph(asset, float, retry = false) {
  const model = float ? floatModel(asset) : asset.bytes;
  if (!model) throw new Error("Could not verify the voice model.");
  let options = float ? FLOAT_OPTIONS : SESSION_OPTIONS;
  // Some operations are quantized even with float convolutions. Let ORT
  // protect those multiplies on x64 CPUs susceptible to 16-bit saturation.
  if (retry && process.arch === "x64") {
    options = { ...options, extra: { session: { ...options.extra?.session, x64quantprecision: "1" } } };
  }
  const session = await stageStep("model_session", () => ort.InferenceSession.create(model, options));
  return { session, float };
}

async function loadSession({ compact, offline, onProgress, signal, voiceId }) {
  signal?.throwIfAborted();
  const assetOptions = { preferCompact: Boolean(compact), offline: Boolean(offline), onProgress, signal, voiceId };
  const [modelAsset, tokenizerAsset] = await Promise.all([
    fetchAsset(MODEL_KEY, MODEL_FILE, assetOptions),
    fetchAsset(MODEL_KEY, TOKENIZER_FILE, assetOptions),
  ]);
  signal?.throwIfAborted();

  const active = await openGraph(modelAsset, FLOAT_IS_FASTER).catch((error) => {
    if (!FLOAT_IS_FASTER) throw error;
    // The verified file itself still works, only slower.
    noteFallbacks([{ from: "other", to: "cpu", reason: "session_failed" }]);
    return openGraph(modelAsset, false);
  });

  const tokenizerData = JSON.parse(textDecoder.decode(tokenizerAsset.bytes));
  const vocab = tokenizerData?.model?.vocab;
  if (!vocab || typeof vocab !== "object") {
    throw new Error("Invalid Kokoro tokenizer.json: missing model.vocab");
  }

  return {
    // Queued jobs share this handle, even when the first job changes graphs.
    // Keep weight bytes only on computers where the cache could not be written.
    engine: { active, path: modelAsset.path, bytes: modelAsset.path ? null : modelAsset.bytes },
    vocab,
    modelHash: modelAsset.sha256,
    identity: modelIdentity(MODEL_KEY, MODEL_FILE, modelAsset.source),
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
      // A missing model's offline instructions depend on the requested voice.
      if (current.signal === opts.signal && current.offline === opts.offline &&
          (!opts.offline || current.voiceId === opts.voiceId)) return current.pending;
    }
    const entry = { compact, signal: opts.signal, offline: opts.offline, voiceId: opts.voiceId };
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
export function speechGroups(text, voiceId, vocab, spelled) {
  return splitSentences(text)
    .filter(canRead)
    .flatMap((sentence) => groups(phonemes(readable(sentence).text, dictionary, voiceId.startsWith("b"), spelled), vocab));
}

// Voice one group of tokens as 16-bit audio.
async function voiceGroup(session, ids, style, speed) {
  const styleIndex = Math.max(0, Math.min(ids.length - 2, Math.floor(style.length / STYLE_DIM) - 1));
  const offset = styleIndex * STYLE_DIM;
  const { waveform } = await stageStep("model_infer", () => session.run({
    input_ids: new ort.Tensor("int64", BigInt64Array.from(ids, BigInt), [1, ids.length]),
    style: new ort.Tensor("float32", style.subarray(offset, offset + STYLE_DIM), [1, STYLE_DIM]),
    // Told to hurry, the model leaves out short sounds. faster() makes up the rest.
    speed: new ort.Tensor("float32", Float32Array.of(Math.min(speed, 1)), [1]),
  }));
  try {
    // Check the same floor as packVoice before resampling or scaling.
    const pcm = waveform.data;
    let peak = 0;
    for (let i = 0; i < pcm.length; i++) peak = Math.max(peak, Math.abs(pcm[i]));
    if (!Number.isFinite(peak) || peak < 0.00001) return null;
    if (peak > PEAK_LIMIT) {
      const scale = PEAK_LIMIT / peak;
      for (let i = 0; i < pcm.length; i++) pcm[i] *= scale;
    }
    return packVoice(faster(pcm, SAMPLE_RATE, speed), SAMPLE_RATE).audio;
  } finally {
    waveform.dispose();
  }
}

function invalidSpeech() {
  return new ToolError("The voice model could not make usable audio.", {
    code: "inference_failed", hint: "Try a different voice.",
  });
}

// A CPU can produce a silent or non-finite waveform for just one sentence.
// Retry the entire take once, from the same verified weights and without a
// download. Keep the alternate only after every sentence has worked.
async function voiceScript(engine, modelHash, signal, render) {
  const chunks = await render(engine.active);
  if (chunks) return chunks;
  signal?.throwIfAborted();
  if (engine.active.float !== FLOAT_IS_FASTER) throw invalidSpeech();
  const alternate = await stageStep("model_session", async () => {
    const bytes = engine.bytes ?? await readFile(engine.path, { signal }).catch(() => {
      signal?.throwIfAborted();
      throw invalidSpeech();
    });
    if (sha256(bytes) !== modelHash) throw invalidSpeech();
    signal?.throwIfAborted();
    return openGraph({ bytes, sha256: modelHash }, !engine.active.float, true);
  });
  let discard = alternate;
  try {
    signal?.throwIfAborted();
    noteFallbacks([{ from: "other", to: "cpu", reason: "other" }]);
    const retry = await render(alternate);
    signal?.throwIfAborted();
    if (!retry) throw invalidSpeech();
    discard = engine.active;
    engine.active = alternate;
    return retry;
  } finally {
    await discard.session.release().catch(() => {});
  }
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

  const voiceId = validated.voiceId;
  const [{ engine, vocab, modelHash, identity, cachedModel }, voiceAsset] = await Promise.all([
    getSession({ compact, offline, onProgress, signal, voiceId }),
    fetchAsset(MODEL_KEY, `voices/${voiceId}.bin`, {
      offline: Boolean(offline), preferCompact: Boolean(compact), onProgress, signal, voiceId,
    }),
  ]);
  signal?.throwIfAborted();

  // A warm call can read only a voice file. Report the weights still in use.
  noteModel(identity);
  const style = toFloat32Style(voiceAsset.bytes);
  const spelled = new Map();
  let lines;
  try {
    lines = speechGroups(validated.text, validated.voiceId, vocab, spelled);
  } catch (err) {
    if (err?.code === "empty_input" || err?.code === "too_large") {
      throw inputError(err.message);
    }
    throw err;
  }

  const warning = speechWarning(validated.text, spelled);
  // Recovery voices the whole script again. Report each sentence only on
  // its first attempt so a retry cannot move progress backwards.
  let nextToReport = 0;
  const chunks = await enqueueInference(() => voiceScript(engine, modelHash, signal, async ({ session, float }) => {
    const encodedChunks = [];
    for (const [i, ids] of lines.entries()) {
      signal?.throwIfAborted();
      if (i === nextToReport) {
        nextToReport++;
        onProgress?.({ stage: "speech", message: `Preparing audio: ${i + 1} of ${lines.length}`, progress: i / lines.length });
        signal?.throwIfAborted();
      }
      const key = [modelHash, float, validated.voiceId, validated.speed, ...ids].join();
      let audio = voiced.get(key);
      if (!audio) {
        audio = await voiceGroup(session, ids, style, validated.speed);
        if (!audio) return null;
        voiced.add(key, audio, audio.byteLength);
      }
      encodedChunks.push(audio);
    }
    return encodedChunks;
  }));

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
    // Words to check before using the audio.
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
  const chosen = outputPath?.trim() ? resolveOutputPath(null, outputPath, "wav") : null;

  if (chosen) await assertOutputPathAllowed(chosen, { overwrite });
  else await assertOutputFolder(process.cwd());
  const result = await speakToBuffer(synthesisOpts);
  synthesisOpts.signal?.throwIfAborted();

  const outPath = chosen ?? resolve(`${result.voice.slice(3)}-${result.sha256.slice(0, 8)}.wav`);
  // Without a chosen path the name comes from the sound, so saying the same words
  // again finds the file already there.
  const saved = !chosen && await readFile(outPath).then(sha256, () => null) === result.sha256;
  if (!saved) await writeOutputFile(outPath, result.buffer, { overwrite, signal: synthesisOpts.signal });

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
