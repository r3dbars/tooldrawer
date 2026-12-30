import os from "node:os";
import * as ort from "../core/ort.mjs";
import { step as stageStep } from "../core/stage.mjs";
import { dictionary } from "cmu-pronouncing-dictionary";
import { MAX_SPEECH_CHARS } from "../catalog.mjs";
import { fetchAsset } from "../core/assets.mjs";
import { noteFallbacks, noteModel } from "../core/diagnostics.mjs";
import { modelIdentity } from "../core/model-identity.mjs";
import { speechWarning } from "../core/speech-warning.mjs";
import { finishedPieces } from "../core/finished.mjs";
import { floatConvolutions } from "../core/kokoro-float.mjs";
import { SPEECH_CPU } from "../core/speech-cpu.mjs";
import { faster } from "../core/tempo.mjs";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { assertOutputFolder, assertOutputPathAllowed, sha256, resolveOutputPath, writeOutputFile } from "../core/io.mjs";
import { inputError, ToolError } from "../core/errors.mjs";
import { coded } from "../core/reasons.mjs";
import { phonemes, groups } from "../shared/english.js";
import { ENGLISH_ONLY, canRead, speechText, splitSentences } from "../shared/voice-sentences.js";
import { encodeWav } from "../shared/encode-wav.js";
import { KOKORO_VOICES } from "../shared/kokoro-voices.js";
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
const SESSION_OPTIONS = { intraOpNumThreads: 4, logSeverityLevel: 3, extra: SPEECH_CPU };
const FLOAT_OPTIONS = {
  ...SESSION_OPTIONS,
  // Half the cores, so the rest of the computer stays responsive.
  intraOpNumThreads: Math.min(8, Math.max(4, os.availableParallelism() >> 1)),
  // Without this, onnxruntime dequantizes the weights again on every run.
  extra: { ...SPEECH_CPU, session: { disable_quant_qdq: "1" } },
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
    options = { ...options, extra: { ...options.extra, session: { ...options.extra.session, x64quantprecision: "1" } } };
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
    signal?.throwIfAborted();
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

function elapsedMs(started) {
  return Math.max(0, Math.round(performance.now() - started));
}

async function waitForLoad(pending, signal, onAbort) {
  if (!signal) return pending;
  signal.throwIfAborted();
  let cancel;
  const aborted = new Promise((_, reject) => {
    cancel = () => {
      onAbort?.();
      reject(signal.reason);
    };
    signal.addEventListener("abort", cancel, { once: true });
  });
  try {
    return await Promise.race([pending, aborted]);
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}

// Offline misses name a prepare command. Shared loads keep one fetch, then each
// waiter gets the voice and weight flags it asked for.
function retargetOfflineHint(error, { compact, voiceId }) {
  if (error?.errCode !== "offline") return error;
  const voice = voiceId ? ` --voice ${voiceId}` : "";
  const full = compact === false ? " --no-compact" : "";
  const copy = new ToolError(error.message, {
    code: error.code ?? "network_error",
    hint: `While online, run \`tooldrawer cache prepare speak${voice}${full}\`, then try again offline.`,
    details: error.details,
    cause: error,
  });
  return coded(copy, error.errCode);
}

export function voiceSessionCache(load) {
  // Compact and standard graphs stay loaded together so switching weights does
  // not drop a live session. onnxruntime still does not return that RAM.
  const slots = new Map();

  function startSlot(opts) {
    const compact = Boolean(opts.compact);
    const controller = new AbortController();
    const { signal } = controller;
    const entry = { compact, offline: Boolean(opts.offline), joins: 0, controller };
    entry.pending = Promise.resolve().then(() => {
      signal.throwIfAborted();
      return load({ compact, offline: entry.offline, onProgress: opts.onProgress, voiceId: opts.voiceId, signal });
    }).then(async loaded => {
      // Native session creation can finish after the download was cancelled.
      if (signal.aborted) {
        await loaded.engine?.active.session.release().catch(() => {});
        signal.throwIfAborted();
      }
      entry.loaded = loaded;
      return loaded;
    }, error => {
      if (slots.get(compact) === entry) slots.delete(compact);
      throw error;
    });
    slots.set(compact, entry);
    return entry;
  }

  async function waitFor(entry, opts) {
    opts.signal?.throwIfAborted();
    entry.joins++;
    let held = true;
    const drop = () => {
      if (!held) return;
      held = false;
      entry.joins--;
      // Detach before aborting so an immediate retry starts a fresh load.
      if (!entry.joins && !entry.loaded && slots.get(entry.compact) === entry) {
        slots.delete(entry.compact);
        entry.controller.abort();
      }
    };
    try {
      const loaded = await waitForLoad(entry.pending, opts.signal, drop);
      opts.signal?.throwIfAborted();
      return { ...loaded, cachedModel: Boolean(loaded.initialCached), warmSession: false };
    } catch (error) {
      opts.signal?.throwIfAborted();
      throw retargetOfflineHint(error, opts);
    } finally {
      drop();
    }
  }

  async function getSession(opts = {}) {
    opts.signal?.throwIfAborted();
    const compact = Boolean(opts.compact);
    const offline = Boolean(opts.offline);
    let entry = slots.get(compact);
    if (entry?.loaded) {
      return { ...entry.loaded, cachedModel: true, warmSession: true };
    }
    if (entry?.pending && entry.offline !== offline) {
      // A different mode may retry a failed load. Only this caller's
      // cancellation should interrupt the wait for that decision.
      const settled = entry.pending.then(() => {}, () => {});
      await waitForLoad(settled, opts.signal);
      return getSession(opts);
    }
    if (!entry?.pending) entry = startSlot(opts);
    return waitFor(entry, opts);
  }

  getSession.inspect = () => [...slots].map(([compact, entry]) => ({
    compact,
    loaded: Boolean(entry.loaded),
    pending: Boolean(entry.pending && !entry.loaded),
    waiters: entry.joins ?? 0,
  }));
  return getSession;
}

// The token groups one script is voiced in. Each sentence is voiced on its own,
// as the website does, so no breath falls inside one. Words in a script the
// voice cannot read are passed over, and the result's `warning` names them.
export function speechGroups(text, voiceId, vocab, spelled) {
  return splitSentences(text)
    .filter(canRead)
    .flatMap((sentence) => groups(phonemes(speechText(sentence), dictionary, voiceId.startsWith("b"), spelled), vocab));
}

// Voice one group of tokens as 16-bit audio.
async function voiceGroup(session, ids, style, speed, gain) {
  const styleIndex = Math.max(0, Math.min(ids.length - 2, Math.floor(style.length / STYLE_DIM) - 1));
  const offset = styleIndex * STYLE_DIM;
  const { waveform } = await stageStep("model_infer", () => session.run({
    input_ids: new ort.Tensor("int64", BigInt64Array.from(ids, BigInt), [1, ids.length]),
    style: new ort.Tensor("float32", style.subarray(offset, offset + STYLE_DIM), [1, STYLE_DIM]),
    // Told to hurry, the model leaves out short sounds. faster() makes up the rest.
    speed: new ort.Tensor("float32", Float32Array.of(Math.min(speed, 1)), [1]),
  }));
  try {
    // Check the same floor as packVoice before resampling.
    const pcm = waveform.data;
    let peak = 0;
    for (let i = 0; i < pcm.length; i++) peak = Math.max(peak, Math.abs(pcm[i]));
    if (!Number.isFinite(peak) || peak < 0.00001) return null;
    // One fixed level for the voice, never one per sentence. packVoice also softens the peaks.
    return packVoice(faster(pcm, SAMPLE_RATE, speed), SAMPLE_RATE, gain).audio;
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
// download. Keep the alternate after every sentence has worked, and also after
// a cancel: the original graph already failed, and dropping the retry would
// rebuild it on the next script.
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
    if (retry) {
      discard = engine.active;
      engine.active = alternate;
    }
    signal?.throwIfAborted();
    if (!retry) throw invalidSpeech();
    return retry;
  } catch (error) {
    if (signal?.aborted && discard === alternate) {
      discard = engine.active;
      engine.active = alternate;
    }
    throw error;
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
  const started = performance.now();
  const validated = validateSpeakOptions({ text, voice, speed });

  const voiceId = validated.voiceId;
  const { gain } = KOKORO_VOICES.find(({ id }) => id === voiceId);
  const [{ engine, vocab, modelHash, identity, cachedModel, warmSession }, voiceAsset] = await Promise.all([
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
  let generatedGroups = 0;
  let reusedGroups = 0;
  let firstAudioMs;
  const chunks = await enqueueInference(() => voiceScript(engine, modelHash, signal, async ({ session, float }) => {
    const encodedChunks = [];
    let generated = 0;
    let reused = 0;
    let firstMs;
    for (const [i, ids] of lines.entries()) {
      signal?.throwIfAborted();
      if (i === nextToReport) {
        nextToReport++;
        onProgress?.({ stage: "speech", message: `Preparing audio: ${i + 1} of ${lines.length}`, progress: i / lines.length });
        signal?.throwIfAborted();
      }
      const key = [modelHash, float, validated.voiceId, validated.speed, ...ids].join();
      let audio = voiced.get(key);
      if (audio) {
        reused++;
      } else {
        audio = await voiceGroup(session, ids, style, validated.speed, gain);
        if (!audio) return null;
        voiced.add(key, audio, audio.byteLength);
        generated++;
      }
      encodedChunks.push(audio);
      if (firstMs === undefined) {
        firstMs = elapsedMs(started);
        onProgress?.({
          stage: "first_audio",
          message: "First sentence ready",
          progress: (i + 1) / lines.length,
          ms: firstMs,
        });
      }
    }
    generatedGroups = generated;
    reusedGroups = reused;
    firstAudioMs = firstMs;
    return encodedChunks;
  }));

  signal?.throwIfAborted();
  const wavBuf = Buffer.from(await encodeWav(chunks, SAMPLE_RATE).arrayBuffer());
  const wavHash = sha256(wavBuf);
  const durationSec = Number(((wavBuf.length - WAV_HEADER_BYTES) / BYTES_PER_SECOND).toFixed(3));
  const wavMs = elapsedMs(started);
  const replay = generatedGroups === 0;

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
    warmSession: Boolean(warmSession),
    replay,
    firstAudioMs: firstAudioMs ?? wavMs,
    wavMs,
    generatedGroups,
    reusedGroups,
    characters: validated.text.length,
    // Words to check before using the audio.
    ...(warning && { warning }),
  };
}

export async function speak(opts = {}) {
  if (!opts || typeof opts !== "object") {
    throw inputError("Options must be an object with a non-empty text field.");
  }

  const { outputPath, scriptPath, overwrite = false, ...synthesisOpts } = opts;
  if (outputPath !== undefined && outputPath !== null && typeof outputPath !== "string") {
    throw inputError("outputPath must be a string.", "Provide a file path such as ./speech.wav.");
  }
  const chosen = outputPath == null ? null : resolveOutputPath(null, outputPath, "wav");

  const save = { overwrite, inputPaths: [scriptPath], signal: synthesisOpts.signal };
  if (chosen) await assertOutputPathAllowed(chosen, save);
  else await assertOutputFolder(process.cwd());
  const result = await speakToBuffer(synthesisOpts);
  synthesisOpts.signal?.throwIfAborted();

  const outPath = chosen ?? resolve(`${result.voice.slice(3)}-${result.sha256.slice(0, 8)}.wav`);
  // Without a chosen path the name comes from the sound, so saying the same words
  // again finds the file already there.
  const saved = !chosen && await readFile(outPath).then(sha256, () => null) === result.sha256;
  if (!saved) await writeOutputFile(outPath, result.buffer, save);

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
    warmSession: result.warmSession,
    replay: result.replay,
    firstAudioMs: result.firstAudioMs,
    wavMs: result.wavMs,
    generatedGroups: result.generatedGroups,
    reusedGroups: result.reusedGroups,
    characters: result.characters,
    ...(result.warning && { warning: result.warning }),
  };
}
