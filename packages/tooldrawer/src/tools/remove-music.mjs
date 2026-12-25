// Native Node CLI & local MCP implementation for Remove Background Music.
// Separates voice and background music at 44.1 kHz stereo with SCNet via
// the bundled ONNX Runtime Web, streaming decode -> overlap-add -> incremental WAV output
// in bounded memory (supporting multi-hour VODs), with lossless video
// stream-copy remux for MP4/MOV/MKV/WebM via ffmpeg.
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { availableParallelism, tmpdir } from "node:os";
import { extname, join } from "node:path";
import { Worker } from "node:worker_threads";
import { inputError } from "../core/errors.mjs";
import { assertOutputPathAllowed, ensureReadableFile, hashFile } from "../core/io.mjs";
import {
  expandOriginModels,
  fetchOriginModel,
  originCacheStatus,
  prepareOriginModels,
  readOriginPins,
} from "../core/origin-assets.mjs";
import { step as stageStep } from "../core/stage.mjs";
import {
  createOverlapAddState,
  finalizeSeparationMetrics,
  istftScnet,
  packScnetInput,
  padForEvenFrames,
  SCNET_DEFAULT_CHUNK_SEC,
  SCNET_OVERLAP_RATIO,
  SCNET_SAMPLE_RATE,
  scnetChunkLayout,
  stftScnet,
  unpackScnetVocals,
} from "../shared/remove-music/core.js";
import {
  createStreamingWavWriter,
  openStereo44kStream,
  planOutputPaths,
  probeMediaStreams,
  remuxVideoWithAudio,
  StereoSampleQueue,
  VIDEO_EXTS,
} from "./remove-music-io.mjs";

const TOOL_ID = "remove-music";
const TOOL_TITLE = "Remove Background Music";
const ORIGIN_SHARED_NAME = "remove-music-origins.json";
const ORIGIN_CHECKOUT_REL = "../../../../src/tools/remove-music/origins.json";
const DEFAULT_NODE_CHUNK_SEC = SCNET_DEFAULT_CHUNK_SEC;
const VALID_STEMS = new Set(["voice", "music", "both"]);

let pinsPromise = null;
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

function loadPins() {
  pinsPromise ??= readOriginPins(ORIGIN_SHARED_NAME, ORIGIN_CHECKOUT_REL).catch((err) => {
    pinsPromise = null;
    throw err;
  });
  return pinsPromise;
}

export async function removeMusicModels() {
  return expandOriginModels(await loadPins());
}

export async function prepareRemoveMusicModels(options = {}) {
  return prepareOriginModels(TOOL_ID, TOOL_TITLE, await loadPins(), options);
}

export async function removeMusicCacheStatus() {
  return originCacheStatus(TOOL_ID, await loadPins());
}

// The same count as the website's worker on this computer (threadsFor in
// src/tools/remove-music/worker.js), because it can decide the last bit: a full chunk is
// the same on one to four threads, but in a short last chunk a few samples round differently.
export function musicThreads(cores = availableParallelism()) {
  return Math.min(4, Math.max(1, cores));
}

// Node's permission model or a process limit can refuse worker threads. The runtime cannot
// recover once it fails to start, so try the extra threads first and use one if any is refused.
export async function startableThreads(count, WorkerClass = Worker) {
  const trials = [];
  try {
    await Promise.all(Array.from({ length: count - 1 }, () => new Promise((resolve, reject) => {
      const worker = new WorkerClass("setInterval(() => {}, 1000)", { eval: true });
      trials.push(worker);
      worker.once("online", resolve).on("error", reject);
    })));
    return count;
  } catch {
    return 1;
  } finally {
    await Promise.allSettled(trials.map((worker) => worker.terminate()));
  }
}

async function loadScnetSession({ offline = false, signal, onProgress } = {}) {
  const models = await removeMusicModels();
  const scnetModel = models.find((m) => m.file === "scnet.onnx") || models[0];
  if (!scnetModel) {
    throw inputError("Remove Background Music model pins are incomplete.");
  }

  const sessionKey = scnetModel.sha256;
  if (cachedSessionPromise && cachedSessionKey === sessionKey) {
    return cachedSessionPromise;
  }

  const promise = (async () => {
    const asset = await fetchOriginModel(TOOL_ID, TOOL_TITLE, scnetModel, {
      offline,
      signal,
      onProgress: (ev) => {
        if (ev?.total) {
          onProgress?.({
            stage: "download",
            message: `Downloading ${scnetModel.file}`,
            loaded: ev.loaded,
            total: ev.total,
            progress: 0.05 + 0.1 * (ev.loaded / ev.total),
          });
        }
      },
    });
    signal?.throwIfAborted();
    // Native CPU kernels round SCNet differently enough to change PCM16 samples.
    // Use the browser worker's bundled WASM kernels, with no extra download.
    const ort = await import("../video-runtime/ort.wasm.min.mjs");
    // With more than one thread, the runtime loads its script through a blob URL, which Node
    // cannot import. A relative prefix makes it import the file beside it instead, and
    // then the WASM has to be handed over, because Node would look for it in the cwd.
    Object.assign(ort.env.wasm, {
      numThreads: await startableThreads(musicThreads()),
      wasmPaths: "./",
      wasmBinary: await readFile(new URL("../video-runtime/ort-wasm-simd-threaded.wasm", import.meta.url)),
    });
    const session = await stageStep("model_session", () =>
      ort.InferenceSession.create(asset.bytes, {
        executionProviders: ["wasm"],
        logSeverityLevel: 3,
      }),
    );
    return { ort, session, sha256: sessionKey };
  })().catch((err) => {
    if (cachedSessionPromise === promise) {
      cachedSessionPromise = null;
      cachedSessionKey = null;
    }
    throw err;
  });

  cachedSessionKey = sessionKey;
  cachedSessionPromise = promise;
  return promise;
}

export async function removeMusic({
  inputPath,
  outputPath,
  stem = "voice",
  musicOutputPath,
  keepVideo,
  overwrite = false,
  offline = false,
  full = false,
  chunkSec = DEFAULT_NODE_CHUNK_SEC,
  onProgress = () => {},
  signal,
} = {}) {
  signal?.throwIfAborted();
  void full;

  if (!VALID_STEMS.has(stem)) {
    throw inputError(
      `Invalid stem: "${stem}". Expected "voice", "music", or "both".`,
      'Use stem: "voice", "music", or "both".',
    );
  }
  if (typeof chunkSec !== "number" || !Number.isFinite(chunkSec) || chunkSec <= 0) {
    throw inputError("chunkSec must be a positive finite number.");
  }

  const absInput = await ensureReadableFile(inputPath);
  const inputExt = extname(absInput).toLowerCase();
  const shouldProbe = VIDEO_EXTS.has(inputExt) || keepVideo === true;
  const probeInfo = shouldProbe ? await probeMediaStreams(absInput, signal) : null;
  signal?.throwIfAborted();

  const { primaryTarget, musicTarget, copyVideo } = planOutputPaths({
    absInput,
    outputPath,
    musicOutputPath,
    stem,
    keepVideo,
    hasVideoStream: probeInfo ? probeInfo.hasVideo : undefined,
  });

  const primaryPath = await assertOutputPathAllowed(primaryTarget, {
    overwrite,
    inputPaths: [absInput],
  });
  const musicPath = musicTarget
    ? await assertOutputPathAllowed(musicTarget, { overwrite, inputPaths: [absInput] })
    : null;

  onProgress({ stage: "decode", message: "Opening 44.1 kHz stereo audio stream", progress: 0 });
  const audioStream = await stageStep("input_decode", () =>
    openStereo44kStream(absInput, probeInfo, signal),
  );
  signal?.throwIfAborted();

  onProgress({ stage: "model", message: "Loading SCNet music separation model", progress: 0.05 });
  const { ort, session } = await loadScnetSession({ offline, signal, onProgress });
  signal?.throwIfAborted();

  const sampleRate = SCNET_SAMPLE_RATE;
  const primaryUsesMusic = stem === "music";
  const { segSamples, overlap, stride } = scnetChunkLayout(chunkSec, SCNET_OVERLAP_RATIO, sampleRate);

  const runModelChunk = (specData, dims) =>
    enqueueInference(async () => {
      signal?.throwIfAborted();
      let inputTensor = null;
      let outputs = null;
      try {
        inputTensor = new ort.Tensor("float32", specData, dims);
        outputs = await session.run({ spec: inputTensor });
        const outKey = outputs.y ? "y" : Object.keys(outputs)[0];
        const outTensor = outputs[outKey];
        return new Float32Array(outTensor.data);
      } finally {
        if (outputs && typeof outputs === "object") {
          for (const t of Object.values(outputs)) {
            t?.dispose?.();
          }
        }
        inputTensor?.dispose?.();
      }
    });

  let remuxTmpDir = null;
  let primaryWavWriter = null;
  let musicWavWriter = null;
  const queue = new StereoSampleQueue(audioStream.blocks);

  let totalFrames = 0;
  let mixEnergy = 0;
  let voiceEnergy = 0;
  let voicePeak = 0;
  let finalPrimaryPath = null;
  let primaryBytes = 0;
  let primarySha256 = null;
  let outSampleRate = sampleRate;
  let savedMusicPath = null;
  let musicInfo = null;

  try {
    let remuxTmpWavPath = null;
    if (copyVideo) {
      remuxTmpDir = await mkdtemp(join(tmpdir(), "tooldrawer-remove-music-"));
      remuxTmpWavPath = join(remuxTmpDir, "separated.wav");
      primaryWavWriter = await createStreamingWavWriter(remuxTmpWavPath, {
        sampleRate,
        tempOnly: true,
        signal,
      });
    } else {
      primaryWavWriter = await stageStep("output", () =>
        createStreamingWavWriter(primaryPath, {
          sampleRate,
          overwrite,
          inputPaths: [absInput],
          signal,
        }),
      );
    }

    if (musicPath) {
      musicWavWriter = await stageStep("output", () =>
        createStreamingWavWriter(musicPath, {
          sampleRate,
          overwrite,
          inputPaths: [absInput],
          signal,
        }),
      );
    }

    const blender = createOverlapAddState(overlap);
    let chunkIdx = 0;

    const estTotalFrames = audioStream.durationSec
      ? Math.max(1, Math.round(audioStream.durationSec * sampleRate))
      : null;

    onProgress({
      stage: "separate",
      message: "Separating voice from background music",
      progress: 0.15,
    });

    for (;;) {
      signal?.throwIfAborted();
      await stageStep("input_decode", () => queue.fill(segSamples + 1));
      if (queue.length === 0) {
        if (chunkIdx === 0) {
          throw inputError("Input audio contains no readable samples.");
        }
        break;
      }

      const actualLen = Math.min(queue.length, segSamples);
      const isLast = queue.length <= segSamples;
      const { left: chunkMixL, right: chunkMixR } = queue.peek(actualLen);

      const pad = padForEvenFrames(actualLen);
      const padLen = actualLen + pad;
      const cL = new Float32Array(padLen);
      const cR = new Float32Array(padLen);
      cL.set(chunkMixL, 0);
      cR.set(chunkMixR, 0);

      const sL = stftScnet(cL);
      const sR = stftScnet(cR);
      const { data: specData, dims } = packScnetInput(sL, sR);

      const y = await stageStep("model_infer", () => runModelChunk(specData, dims));
      signal?.throwIfAborted();

      const { reL, imL, reR, imR } = unpackScnetVocals(y, sL.F, sL.T);
      const vL = istftScnet(reL, imL, sL.F, sL.T, padLen);
      const vR = istftScnet(reR, imR, sR.F, sR.T, padLen);

      // Finalize all non-overlapping samples in this chunk using the shared
      // overlap-add blender so chunk seams match the browser worker bit-for-bit.
      const emitLen = isLast ? actualLen : stride;
      const outVoiceL = new Float32Array(emitLen);
      const outVoiceR = new Float32Array(emitLen);
      const needMusic = primaryUsesMusic || Boolean(musicWavWriter);
      const outMusicL = needMusic ? new Float32Array(emitLen) : null;
      const outMusicR = needMusic ? new Float32Array(emitLen) : null;

      blender.blend(vL, vR, actualLen, stride, isLast, outVoiceL, outVoiceR);

      for (let i = 0; i < emitLen; i++) {
        const vl = outVoiceL[i];
        const vr = outVoiceR[i];
        const ml = Number.isFinite(chunkMixL[i]) ? chunkMixL[i] : 0;
        const mr = Number.isFinite(chunkMixR[i]) ? chunkMixR[i] : 0;
        if (needMusic) {
          outMusicL[i] = ml - vl;
          outMusicR[i] = mr - vr;
        }
        mixEnergy += ml * ml + mr * mr;
        voiceEnergy += vl * vl + vr * vr;
        const p = Math.max(Math.abs(vl), Math.abs(vr));
        if (p > voicePeak) voicePeak = p;
      }
      totalFrames += emitLen;

      await stageStep("output", async () => {
        await primaryWavWriter.writeChunk(
          primaryUsesMusic ? outMusicL : outVoiceL,
          primaryUsesMusic ? outMusicR : outVoiceR,
        );
        if (musicWavWriter) {
          await musicWavWriter.writeChunk(outMusicL, outMusicR);
        }
      });

      queue.discard(isLast ? actualLen : stride);

      chunkIdx++;
      const fraction = isLast
        ? 1
        : estTotalFrames
          ? Math.min(0.99, totalFrames / estTotalFrames)
          : Math.min(0.95, 1 - 1 / (chunkIdx + 1));
      onProgress({
        stage: "separate",
        message: "Separating voice from background music",
        progress: 0.15 + 0.75 * fraction,
      });

      if (isLast) break;
    }

    signal?.throwIfAborted();

    if (copyVideo) {
      await primaryWavWriter.finalize();
      primaryWavWriter = null;
      onProgress({ stage: "remux", message: "Copying video stream with separated audio", progress: 0.92 });
      const remuxed = await stageStep("output", () =>
        remuxVideoWithAudio({
          inputVideoPath: absInput,
          audioWavPath: remuxTmpWavPath,
          outputVideoPath: primaryPath,
          audioSampleRate: probeInfo?.audioSampleRate ?? null,
          overwrite,
          signal,
        }),
      );
      finalPrimaryPath = remuxed.path;
      outSampleRate = remuxed.sampleRate;
      const hashed = await hashFile(finalPrimaryPath, signal);
      primaryBytes = hashed.bytes;
      primarySha256 = hashed.sha256;
    } else {
      onProgress({ stage: "encode", message: "Finalizing separated stereo WAV", progress: 0.92 });
      const fin = await stageStep("output", () => primaryWavWriter.finalize());
      primaryWavWriter = null;
      finalPrimaryPath = fin.path;
      const hashed = await hashFile(finalPrimaryPath, signal);
      primaryBytes = hashed.bytes;
      primarySha256 = hashed.sha256;
    }

    if (musicWavWriter) {
      onProgress({ stage: "encode", message: "Finalizing music stem WAV", progress: 0.97 });
      const finMusic = await stageStep("output", () => musicWavWriter.finalize());
      musicWavWriter = null;
      savedMusicPath = finMusic.path;
      const hashedMusic = await hashFile(savedMusicPath, signal);
      musicInfo = {
        bytes: hashedMusic.bytes,
        sha256: hashedMusic.sha256,
      };
    }
  } finally {
    await queue.close();
    if (primaryWavWriter) await primaryWavWriter.abort();
    if (musicWavWriter) await musicWavWriter.abort();
    if (remuxTmpDir) {
      await rm(remuxTmpDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  const metrics = finalizeSeparationMetrics({
    totalFrames,
    mixEnergy,
    voiceEnergy,
    voicePeak,
    sampleRate,
  });

  onProgress({ stage: "done", message: "Background music removed", progress: 1 });

  return {
    tool: TOOL_ID,
    inputPath: absInput,
    path: finalPrimaryPath,
    outputPath: finalPrimaryPath,
    musicPath: savedMusicPath,
    stem,
    videoCopied: copyVideo,
    durationSec: metrics.durationSec,
    sampleRate: outSampleRate,
    channels: 2,
    musicRemovedDb: metrics.musicRemovedDb,
    voiceRatio: metrics.voiceRatio,
    lowVoiceWarning: metrics.lowVoiceWarning,
    bytes: primaryBytes,
    sha256: primarySha256,
    ...(musicInfo ? { musicBytes: musicInfo.bytes, musicSha256: musicInfo.sha256 } : {}),
  };
}
