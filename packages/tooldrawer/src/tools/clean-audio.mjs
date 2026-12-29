import { mkdtemp, open, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Rnnoise } from "@shiguredo/rnnoise-wasm";
import { noteInference } from "../core/stage.mjs";
import { noteModel } from "../core/diagnostics.mjs";
import { bundledRnnoise } from "../core/model-identity.mjs";
import { clock, openAudio, SampleQueue, toPcm16, writeMonoWav } from "../core/audio.mjs";
import { assertOutputPathAllowed, ensureReadableFile, resolveOutputPath } from "../core/io.mjs";
import { inputError } from "../core/errors.mjs";
import { loadDenoiser } from "../shared/denoise-simd.js";
import { joinPiece, pauseMeter } from "../shared/pauses.js";
import { keepVoice } from "../shared/voice-mix.js";

const SAMPLE_RATE = 48000;
const FRAME_SIZE = 480;
// Pinned @shiguredo/rnnoise-wasm@2025.1.5 delays output by two 10 ms frames (960 samples at 48 kHz).
const DELAY_SAMPLES = 960;
const YIELD_FRAME_INTERVAL = 500;
const SILENCE_FLOOR_DBFS = -120;
// Like the website (CLEAN_MAX_SECONDS in src/tools/sound.js, SECONDS in long-clean.js): up to
// 10 minutes are cleaned whole in memory, and a longer recording 20 seconds at a time.
const WHOLE_SAMPLES = 600 * SAMPLE_RATE;
const BLOCK_SAMPLES = 20 * SAMPLE_RATE;

let rnnoiseModelPromise = null;

// @shiguredo/rnnoise-wasm@2025.1.5 is compiled with Emscripten -sENVIRONMENT=web,worker
// and checks for `window` or `WorkerGlobalScope` synchronously on startup, even though
// its WASM binary is base64-inlined and requires no browser APIs or network fetches.
function startRnnoise() {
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

  try {
    return Rnnoise.load();
  } finally {
    if (needsGlobalShim) {
      if (hadOwnWorkerGlobalScope && previousDescriptor) {
        Object.defineProperty(globalThis, "WorkerGlobalScope", previousDescriptor);
      } else {
        delete globalThis.WorkerGlobalScope;
      }
    }
  }
}

async function loadRnnoiseModel() {
  if (!rnnoiseModelPromise) {
    rnnoiseModelPromise = (async () => {
      // Same samples as the package alone, sooner. Each start gets the shim, a second try too.
      const model = await loadDenoiser({ load: startRnnoise });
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

// The RMS level of a recording, measured block by block.
function levelMeter() {
  let sumSq = 0, count = 0;
  return {
    push(samples) {
      for (let i = 0; i < samples.length; i++) {
        if (Number.isFinite(samples[i])) sumSq += samples[i] * samples[i];
      }
      count += samples.length;
    },
    dbfs() {
      const rms = count ? Math.sqrt(sumSq / count) : 0;
      return rms > 1e-6 ? Number((20 * Math.log10(rms)).toFixed(2)) : SILENCE_FLOOR_DBFS;
    },
  };
}

function yieldToEventLoop() {
  return new Promise((resolve) => setImmediate(resolve));
}

// Denoise a recording handed over in blocks. Every block but the last holds
// whole 10 ms frames. RNNoise answers two frames late, so each block's last
// 20 ms come back with the next one, and the last call flushes them.
export async function createDenoiser(signal) {
  const model = await loadRnnoiseModel();
  signal?.throwIfAborted();
  const state = model.createDenoiseState();
  const frame = new Float32Array(FRAME_SIZE);
  const mix = {};
  let tail = new Float32Array(0);
  let framesProcessed = 0;
  return {
    async clean(block, last) {
      const source = new Float32Array(tail.length + block.length);
      source.set(tail);
      source.set(block, tail.length);
      const length = last ? source.length : Math.max(0, source.length - DELAY_SAMPLES);
      const output = new Float32Array(length);
      const voice = new Float32Array(Math.ceil(length / FRAME_SIZE));
      for (let i = 0; i < block.length + (last ? DELAY_SAMPLES : 0); i += FRAME_SIZE) {
        if (framesProcessed++ % YIELD_FRAME_INTERVAL === 0) {
          await yieldToEventLoop();
          signal?.throwIfAborted();
        }
        for (let j = 0; j < FRAME_SIZE; j++) {
          const sample = block[i + j];
          frame[j] = (Number.isFinite(sample) ? sample : 0) * 32768;
        }
        if (framesProcessed === 1) noteInference();
        const heard = state.processFrame(frame);
        const at = i + tail.length - DELAY_SAMPLES;
        if (at < 0 || at >= length) continue;
        voice[at / FRAME_SIZE] = Number.isFinite(heard) ? heard : 0;
        for (let j = 0; j < FRAME_SIZE && at + j < length; j++) {
          const cleaned = frame[j] / 32768;
          output[at + j] = Number.isFinite(cleaned) ? cleaned : 0;
        }
      }
      tail = source.slice(length);
      // Same as the website: keep a little of the original where RNNoise hears a voice.
      return keepVoice(output, source.subarray(0, length), voice, FRAME_SIZE, mix);
    },
    close: () => state.destroy(),
  };
}

export async function denoiseSamples48k(samples, { signal } = {}) {
  const denoiser = await createDenoiser(signal);
  try {
    return await denoiser.clean(samples, true);
  } finally {
    denoiser.close();
  }
}

// The cleaned recording on its way to the WAV: in memory when it is one block,
// otherwise as 16-bit samples in a temporary file.
export async function openTake(long) {
  if (!long) {
    let pcm;
    return {
      async write(block) { pcm = block; },
      async read(from, to) { return pcm.subarray(from, to); },
      async close() {},
    };
  }
  const dir = await mkdtemp(join(tmpdir(), "tooldrawer-clean-"));
  const file = await open(join(dir, "take.pcm"), "wx+", 0o600);
  // Take its name away at once: the open file still works, and the disk space
  // comes back however this process ends. close() covers a system that refuses.
  const remove = () => rm(dir, { recursive: true, force: true }).catch(() => {});
  await remove();
  return {
    async write(block) {
      await file.writeFile(toPcm16(block));
    },
    async read(from, to) {
      const pcm = new Int16Array(to - from);
      await file.read(pcm, 0, pcm.byteLength, from * 2);
      const samples = new Float32Array(pcm.length);
      for (let i = 0; i < pcm.length; i++) samples[i] = pcm[i] / 0x7fff;
      return samples;
    },
    async close() {
      await file.close();
      await remove();
    },
  };
}

export async function cleanAudio({
  inputPath,
  outputPath,
  shortenPauses: doShorten = false,
  keepPauseMs = 450,
  minPauseMs = 900,
  overwrite = false,
  signal,
  onProgress = () => {},
} = {}) {
  signal?.throwIfAborted();

  if (typeof keepPauseMs !== "number" || !Number.isFinite(keepPauseMs) || keepPauseMs < 0 || keepPauseMs > 10000) {
    throw inputError("keepPauseMs must be between 0 and 10000.", "Pass a duration in milliseconds (default 450).");
  }
  if (typeof minPauseMs !== "number" || !Number.isFinite(minPauseMs) || minPauseMs < 50 || minPauseMs > 30000) {
    throw inputError("minPauseMs must be between 50 and 30000.", "Pass a duration in milliseconds (default 900).");
  }

  const absInput = await ensureReadableFile(inputPath);
  const outPath = await assertOutputPathAllowed(resolveOutputPath(absInput, outputPath, "wav", "-clean"), {
    overwrite,
    inputPaths: [absInput],
  });

  onProgress({ stage: "decode", message: "Decoding audio to 48 kHz mono", progress: 0 });
  const audio = await openAudio(absInput, SAMPLE_RATE, { signal, recoverInverted: true });
  const queue = new SampleQueue(audio.blocks);
  let denoiser, take;
  try {
    await queue.fill(WHOLE_SAMPLES + 1);
    const long = queue.length > WHOLE_SAMPLES;
    const size = long ? BLOCK_SAMPLES : WHOLE_SAMPLES;
    denoiser = await createDenoiser(signal);
    take = await openTake(long);
    const pauses = pauseMeter(SAMPLE_RATE), before = levelMeter(), after = levelMeter();
    let read = 0;
    for (let last = false; !last; ) {
      await queue.fill(size);
      const block = queue.take(size);
      // A short recording is one block. A long one ends with a shorter block, which
      // can be empty and only flush the denoiser.
      last = !long || block.length < size;
      onProgress({
        stage: "denoise",
        message: `Quieting background noise: ${clock(read / SAMPLE_RATE)}${audio.seconds ? ` of ${clock(audio.seconds)}` : ""}`,
        // A file that does not state its length has no percentage.
        ...(audio.seconds && { progress: Math.min(0.85, 0.1 + 0.75 * read / SAMPLE_RATE / audio.seconds) }),
      });
      before.push(block);
      const cleaned = await denoiser.clean(block, last);
      if (doShorten) pauses.push(cleaned);
      await take.write(cleaned);
      read += block.length;
    }

    let edit = { pieces: [{ from: 0, to: read }], length: read, cuts: 0 };
    if (doShorten) {
      onProgress({ stage: "shorten-pauses", message: "Shortening long pauses", progress: 0.88 });
      edit = pauses.plan({ keepMs: keepPauseMs, minMs: minPauseMs });
    }
    const pieces = async function* () {
      for (const piece of edit.pieces) {
        for (let from = piece.from; from < piece.to; from += BLOCK_SAMPLES) {
          signal?.throwIfAborted();
          const to = Math.min(piece.to, from + BLOCK_SAMPLES);
          const samples = joinPiece(piece, await take.read(from, to),
            piece.into && await take.read(piece.into, piece.into + to - from));
          after.push(samples);
          yield samples;
        }
      }
    };

    onProgress({ stage: "encode", message: "Writing cleaned WAV", progress: 0.94 });
    const wavInfo = await writeMonoWav(outPath, pieces(), edit.length, SAMPLE_RATE, { overwrite, inputPaths: [absInput], signal });
    onProgress({ stage: "done", message: "Cleaned audio written", progress: 1 });

    return {
      tool: "clean-audio",
      inputPath: absInput,
      path: wavInfo.path,
      sampleRate: SAMPLE_RATE,
      originalDurationSec: Number((read / SAMPLE_RATE).toFixed(3)),
      durationSec: Number(wavInfo.durationSec.toFixed(3)),
      shortenedPauses: Boolean(doShorten),
      pauseCuts: edit.cuts,
      removedSec: Number(((read - edit.length) / SAMPLE_RATE).toFixed(3)),
      inputRmsDb: before.dbfs(),
      outputRmsDb: after.dbfs(),
      bytes: wavInfo.bytes,
      sha256: wavInfo.sha256,
    };
  } finally {
    denoiser?.close();
    await take?.close();
    await queue.close();
  }
}
