import { Rnnoise } from "@shiguredo/rnnoise-wasm";
import { noteModel } from "../core/diagnostics.mjs";
import { bundledRnnoise } from "../core/model-identity.mjs";
import { decodeAudioToMono, writeMonoWav } from "../core/audio.mjs";
import { assertOutputPathAllowed, ensureReadableFile, resolveOutputPath } from "../core/io.mjs";
import { inputError } from "../core/errors.mjs";
import { shortenPauses } from "../shared/pauses.js";
import { keepVoice } from "../shared/voice-mix.js";

const SAMPLE_RATE = 48000;
const FRAME_SIZE = 480;
// Pinned @shiguredo/rnnoise-wasm@2025.1.5 delays output by two 10 ms frames (960 samples at 48 kHz).
const DELAY_SAMPLES = 960;
const PROGRESS_FRAME_INTERVAL = 200;
const YIELD_FRAME_INTERVAL = 500;
const SILENCE_FLOOR_DBFS = -120;

let rnnoiseModelPromise = null;

async function loadRnnoiseModel() {
  if (!rnnoiseModelPromise) {
    rnnoiseModelPromise = (async () => {
      // @shiguredo/rnnoise-wasm@2025.1.5 is compiled with Emscripten -sENVIRONMENT=web,worker
      // and checks for `window` or `WorkerGlobalScope` synchronously on startup, even though
      // its WASM binary is base64-inlined and requires no browser APIs or network fetches.
      const needsGlobalShim =
        typeof globalThis.window !== "object" &&
        typeof globalThis.WorkerGlobalScope === "undefined";
      const hadOwnWorkerGlobalScope =
        needsGlobalShim && Object.prototype.hasOwnProperty.call(globalThis, "WorkerGlobalScope");
      const previousDescriptor = hadOwnWorkerGlobalScope
        ? Object.getOwnPropertyDescriptor(globalThis, "WorkerGlobalScope")
        : undefined;

      if (needsGlobalShim) {
        globalThis.WorkerGlobalScope = class WorkerGlobalScope {};
      }

      let loadPromise;
      try {
        loadPromise = Rnnoise.load();
      } finally {
        if (needsGlobalShim) {
          if (hadOwnWorkerGlobalScope && previousDescriptor) {
            Object.defineProperty(globalThis, "WorkerGlobalScope", previousDescriptor);
          } else {
            delete globalThis.WorkerGlobalScope;
          }
        }
      }

      const model = await loadPromise;
      if (model.frameSize !== FRAME_SIZE) {
        throw new Error(
          `Unexpected RNNoise frame size: expected ${FRAME_SIZE}, got ${model.frameSize}`,
        );
      }
      return model;
    })().catch((error) => {
      rnnoiseModelPromise = null;
      throw error;
    });
  }
  // Name the bundled model on this command's diagnostics row, warm or cold.
  noteModel(bundledRnnoise());
  return rnnoiseModelPromise;
}

function rmsDbfs(samples) {
  if (!samples || samples.length === 0) return SILENCE_FLOOR_DBFS;
  let sumSq = 0;
  for (let i = 0; i < samples.length; i++) {
    const sample = samples[i];
    if (Number.isFinite(sample)) {
      sumSq += sample * sample;
    }
  }
  const rms = Math.sqrt(sumSq / samples.length);
  if (!(rms > 1e-6)) return SILENCE_FLOOR_DBFS;
  return Number((20 * Math.log10(rms)).toFixed(2));
}

function yieldToEventLoop() {
  return new Promise((resolve) => setImmediate(resolve));
}

export async function denoiseSamples48k(inputFloat32, { signal, onProgress } = {}) {
  signal?.throwIfAborted();

  let input = inputFloat32;
  if (!(input instanceof Float32Array)) {
    if (ArrayBuffer.isView(input) || Array.isArray(input)) {
      input = Float32Array.from(input);
    } else {
      throw inputError("denoiseSamples48k requires a Float32Array of 48 kHz mono samples.");
    }
  }

  if (input.length === 0) {
    return new Float32Array(0);
  }

  const model = await loadRnnoiseModel();
  signal?.throwIfAborted();

  const output = new Float32Array(input.length);
  const voice = new Float32Array(Math.ceil(input.length / FRAME_SIZE));
  const frame = new Float32Array(FRAME_SIZE);
  const state = model.createDenoiseState();
  const totalEnd = input.length + DELAY_SAMPLES;
  let framesProcessed = 0;

  try {
    for (let i = 0; i < totalEnd; i += FRAME_SIZE) {
      if (framesProcessed > 0 && framesProcessed % YIELD_FRAME_INTERVAL === 0) {
        await yieldToEventLoop();
        signal?.throwIfAborted();
      } else if (framesProcessed % PROGRESS_FRAME_INTERVAL === 0) {
        signal?.throwIfAborted();
      }

      if (typeof onProgress === "function" && framesProcessed % PROGRESS_FRAME_INTERVAL === 0) {
        onProgress({
          stage: "denoise",
          message: "Quieting background noise",
          progress: Math.min(1, i / totalEnd),
        });
      }

      const read = Math.min(FRAME_SIZE, input.length - i);
      for (let j = 0; j < read; j++) {
        const sample = input[i + j];
        frame[j] = (Number.isFinite(sample) ? sample : 0) * 32768;
      }
      if (read < FRAME_SIZE) {
        frame.fill(0, Math.max(0, read));
      }

      const heard = state.processFrame(frame);

      if (i >= DELAY_SAMPLES) {
        const outOffset = i - DELAY_SAMPLES;
        if (outOffset / FRAME_SIZE < voice.length) voice[outOffset / FRAME_SIZE] = Number.isFinite(heard) ? heard : 0;
        const write = Math.min(FRAME_SIZE, input.length - outOffset);
        for (let j = 0; j < write; j++) {
          const cleaned = frame[j] / 32768;
          output[outOffset + j] = Number.isFinite(cleaned) ? cleaned : 0;
        }
      }

      framesProcessed++;
    }
  } finally {
    state.destroy();
  }

  signal?.throwIfAborted();
  // Same as the website: keep a little of the original where RNNoise hears a voice.
  return keepVoice(output, input, voice, FRAME_SIZE);
}

export async function cleanAudio({
  inputPath,
  outputPath,
  shortenPauses: doShorten = false,
  keepPauseMs = 450,
  minPauseMs = 900,
  overwrite = false,
  signal,
  onProgress,
} = {}) {
  signal?.throwIfAborted();

  if (typeof keepPauseMs !== "number" || !Number.isFinite(keepPauseMs) || keepPauseMs < 0) {
    throw inputError("keepPauseMs must be a finite number >= 0.", "Pass a non-negative duration in milliseconds (default 450).");
  }
  if (typeof minPauseMs !== "number" || !Number.isFinite(minPauseMs) || minPauseMs <= 0) {
    throw inputError("minPauseMs must be a finite number > 0.", "Pass a positive duration in milliseconds (default 900).");
  }

  const absInput = await ensureReadableFile(inputPath);
  const outPath = await assertOutputPathAllowed(resolveOutputPath(absInput, outputPath, "wav", "-clean"), {
    overwrite,
    inputPaths: [absInput],
  });

  if (typeof onProgress === "function") {
    onProgress({
      stage: "decode",
      message: "Decoding audio to 48 kHz mono",
      progress: 0,
    });
  }

  const decoded = await decodeAudioToMono(absInput, SAMPLE_RATE, { signal });
  signal?.throwIfAborted();

  if (!decoded?.samples || decoded.samples.length === 0) {
    throw inputError("Input audio contains no readable samples.", "Check that the file contains a non-empty audio track.");
  }

  const inputRmsDb = rmsDbfs(decoded.samples);
  const cleaned = await denoiseSamples48k(decoded.samples, {
    signal,
    onProgress:
      typeof onProgress === "function"
        ? (event) =>
            onProgress({
              stage: "denoise",
              message: event.message,
              progress: 0.1 + event.progress * 0.75,
            })
        : undefined,
  });

  let finalSamples = cleaned;
  let pauseCuts = 0;
  let removedSec = 0;

  if (doShorten) {
    signal?.throwIfAborted();
    if (typeof onProgress === "function") {
      onProgress({
        stage: "shorten-pauses",
        message: "Shortening long pauses",
        progress: 0.88,
      });
    }
    const edited = shortenPauses(cleaned, SAMPLE_RATE, {
      keepMs: keepPauseMs,
      minMs: minPauseMs,
    });
    finalSamples = edited.audio;
    pauseCuts = edited.cuts;
    removedSec = edited.removedSeconds;
  }

  const outputRmsDb = rmsDbfs(finalSamples);

  if (typeof onProgress === "function") {
    onProgress({
      stage: "encode",
      message: "Writing cleaned WAV",
      progress: 0.94,
    });
  }

  const wavInfo = await writeMonoWav(outPath, finalSamples, SAMPLE_RATE, { overwrite, inputPaths: [absInput] });

  if (typeof onProgress === "function") {
    onProgress({
      stage: "done",
      message: "Cleaned audio written",
      progress: 1,
    });
  }

  const originalDurationSec = Number(
    (decoded.durationSec ?? decoded.samples.length / SAMPLE_RATE).toFixed(3),
  );
  const durationSec = Number(
    (wavInfo.durationSec ?? finalSamples.length / SAMPLE_RATE).toFixed(3),
  );

  return {
    tool: "clean-audio",
    inputPath: absInput,
    path: wavInfo.path,
    sampleRate: SAMPLE_RATE,
    originalDurationSec,
    durationSec,
    shortenedPauses: Boolean(doShorten),
    pauseCuts,
    removedSec: Number(removedSec.toFixed(3)),
    inputRmsDb,
    outputRmsDb,
    bytes: wavInfo.bytes,
    sha256: wavInfo.sha256,
  };
}
