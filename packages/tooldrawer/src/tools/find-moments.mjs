// Native Node implementation of Find Video Moments using onnxruntime-node,
// sharp, and ffmpeg with TinyCLIP ViT-40M-32.
import { execFile, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { link, lstat, mkdir, readFile, rename, rm, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";
import ort from "onnxruntime-node";
import sharp from "sharp";
import { getCacheDir } from "../core/assets.mjs";
import { inputError, ToolError, unsupportedError } from "../core/errors.mjs";
import {
  assertOutputFolder,
  assertOutputPathAllowed,
  atomicWriteFile,
  ensureReadableFile,
  localPath,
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
import {
  CLIP_SIZE,
  adaptiveFps,
  averageEmbeddings,
  clampFps,
  createClipTokenizer,
  formatChapters,
  l2Normalize,
  queryPrompts,
  rankHighlightMoments,
  rankQueryMoments,
  rgbToClipTensor,
} from "../shared/find-moments/core.js";

const execFileAsync = promisify(execFile);

const MODEL_FOLDER = "find-moments";
const INDEX_CACHE_FOLDER = "find-moments-index";
const TOOL_TITLE = "Find Video Moments";
const PINS_SHARED = "find-moments-origins.json";
const PINS_CHECKOUT = "../../../../src/tools/find-moments/origins.json";
const MODEL_FILE = "onnx/model_quantized.onnx";
const TOKENIZER_FILE = "tokenizer.json";
const BATCH_SIZE = 8;
const FRAME_BYTES = CLIP_SIZE * CLIP_SIZE * 3;
const AUDIO_RATE = 16000;

let cachedPinsPromise = null;
let cachedRuntimeKey = null;
let cachedRuntimePromise = null;

async function loadPins(origins) {
  if (origins) return origins;
  cachedPinsPromise ??= readOriginPins(PINS_SHARED, PINS_CHECKOUT).catch((err) => {
    cachedPinsPromise = null;
    throw err;
  });
  return cachedPinsPromise;
}

/** Lists all pinned model files required by Find Video Moments. */
export async function findMomentsModels(origins) {
  return expandOriginModels(await loadPins(origins));
}

/** Downloads and verifies all Find Video Moments model files into the cache. */
export async function prepareFindMomentsModels({ offline = false, signal, onProgress, origins, waits } = {}) {
  const pins = await loadPins(origins);
  return prepareOriginModels(MODEL_FOLDER, TOOL_TITLE, pins, { offline, signal, onProgress, waits });
}

/** Reports cache readiness and missing bytes for Find Video Moments models. */
export async function findMomentsCacheStatus({ origins } = {}) {
  const pins = await loadPins(origins);
  return originCacheStatus(MODEL_FOLDER, pins);
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

function formatFileStamp(sec) {
  const whole = Math.max(0, Math.floor((Number.isFinite(sec) ? sec : 0) + 1e-6));
  const m = String(Math.floor(whole / 60)).padStart(2, "0");
  const s = String(whole % 60).padStart(2, "0");
  return `${m}m${s}s`;
}

function emitProgress(onProgress, event) {
  if (typeof onProgress === "function") onProgress(event);
}

async function loadRuntime({ offline = false, signal, onProgress, origins } = {}) {
  signal?.throwIfAborted();
  const models = await findMomentsModels(origins);
  const modelDef = models.find((m) => m.file === MODEL_FILE);
  const tokDef = models.find((m) => m.file === TOKENIZER_FILE);
  if (!modelDef || !tokDef) {
    throw new ToolError("Find Video Moments model manifest is incomplete.", { code: "runtime_missing" });
  }

  const runtimeKey = `${modelDef.sha256}:${tokDef.sha256}`;
  if (cachedRuntimeKey === runtimeKey && cachedRuntimePromise) {
    const rt = await cachedRuntimePromise;
    signal?.throwIfAborted();
    return rt;
  }

  const pending = (async () => {
    emitProgress(onProgress, { stage: "model", message: "Loading video search model", progress: 0.05 });
    const [modelAsset, tokAsset] = await Promise.all([
      fetchOriginModel(MODEL_FOLDER, TOOL_TITLE, modelDef, {
        offline,
        signal,
        onProgress: (ev) => {
          if (ev?.loaded !== undefined && ev?.total > 0) {
            emitProgress(onProgress, {
              stage: "model",
              message: "Downloading video search model",
              loaded: ev.loaded,
              total: ev.total,
              progress: 0.05 + 0.25 * Math.min(1, ev.loaded / ev.total),
            });
          } else {
            emitProgress(onProgress, ev);
          }
        },
      }),
      fetchOriginModel(MODEL_FOLDER, TOOL_TITLE, tokDef, { offline, signal }),
    ]);
    signal?.throwIfAborted();

    emitProgress(onProgress, { stage: "session", message: "Initializing video search model", progress: 0.32 });
    const tokJson = JSON.parse(tokAsset.bytes.toString("utf8"));
    const tokenizer = createClipTokenizer(tokJson);
    const session = await stageStep("model_session", () =>
      ort.InferenceSession.create(modelAsset.path ?? modelAsset.bytes, {
        executionProviders: ["cpu"],
        graphOptimizationLevel: "all",
        logSeverityLevel: 3,
      }),
    );

    const hasAttentionMask = session.inputNames.includes("attention_mask");
    const dummyIds = new ort.Tensor("int64", BigInt64Array.from([49406n, 320n, 49407n]), [1, 3]);
    const dummyMask = new ort.Tensor("int64", BigInt64Array.from([1n, 1n, 1n]), [1, 3]);
    const dummyPixels = new ort.Tensor(
      "float32",
      new Float32Array(3 * CLIP_SIZE * CLIP_SIZE),
      [1, 3, CLIP_SIZE, CLIP_SIZE],
    );

    return {
      session,
      tokenizer,
      hasAttentionMask,
      dummyIds,
      dummyMask,
      dummyPixels,
      modelSha256: modelDef.sha256,
    };
  })();

  cachedRuntimeKey = runtimeKey;
  cachedRuntimePromise = pending;
  try {
    return await pending;
  } catch (err) {
    if (cachedRuntimePromise === pending) {
      cachedRuntimeKey = null;
      cachedRuntimePromise = null;
    }
    throw err;
  }
}

function ffmpegMissingError(cause) {
  return unsupportedError(
    "Find Video Moments requires ffmpeg on PATH.",
    "Install ffmpeg (for example `brew install ffmpeg` on macOS) and try again.",
    cause ? { cause: cause.message } : undefined,
  );
}

async function checkAndProbeVideo(inputPath, signal) {
  signal?.throwIfAborted();
  let stderr = "";
  try {
    await execFileAsync("ffmpeg", ["-hide_banner", "-i", inputPath], {
      signal,
      maxBuffer: 4 * 1024 * 1024,
    });
  } catch (err) {
    if (signal?.aborted) throw signal.reason;
    if (err?.code === "ENOENT") throw ffmpegMissingError(err);
    stderr = String(err?.stderr ?? "");
  }

  const hasVideo = /Stream\s+#\d+:\d+.*:\s+Video:/i.test(stderr);
  if (!hasVideo) {
    throw inputError(
      `No readable video stream found in ${inputPath}.`,
      "Pass a playable video file such as MP4, MOV, MKV, or WebM.",
      { inputPath },
    );
  }
  const hasAudio = /Stream\s+#\d+:\d+.*:\s+Audio:/i.test(stderr);
  const durMatch = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(stderr);
  const durationSec = durMatch
    ? Number(durMatch[1]) * 3600 + Number(durMatch[2]) * 60 + Number(durMatch[3])
    : null;
  if (!(Number.isFinite(durationSec) && durationSec > 0)) {
    throw inputError(
      `Could not determine duration for ${inputPath}.`,
      "Check that the video file is complete and playable.",
      { inputPath },
    );
  }
  return { durationSec, hasAudio };
}

async function encodeImageBatch(runtime, rgbBatch, signal) {
  signal?.throwIfAborted();
  const b = rgbBatch.length;
  const singleLen = 3 * CLIP_SIZE * CLIP_SIZE;
  const merged = new Float32Array(b * singleLen);
  for (let j = 0; j < b; j++) {
    merged.set(rgbToClipTensor(rgbBatch[j], CLIP_SIZE, CLIP_SIZE), j * singleLen);
  }

  const pixelTensor = new ort.Tensor("float32", merged, [b, 3, CLIP_SIZE, CLIP_SIZE]);
  const feeds = {
    pixel_values: pixelTensor,
    input_ids: runtime.dummyIds,
  };
  if (runtime.hasAttentionMask) feeds.attention_mask = runtime.dummyMask;

  let out;
  try {
    out = await stageStep("model_infer", () => runtime.session.run(feeds, ["image_embeds"]));
    const data = out.image_embeds.data;
    const dim = data.length / b;
    const embeddings = new Array(b);
    for (let j = 0; j < b; j++) {
      embeddings[j] = l2Normalize(data.subarray(j * dim, (j + 1) * dim));
    }
    return { embeddings, dim };
  } finally {
    pixelTensor.dispose?.();
    out?.image_embeds?.dispose?.();
  }
}

async function streamEncodeVideoFrames(
  runtime,
  inputPath,
  { fps, startSec, endSec, estimatedFrames, signal, onProgress },
) {
  signal?.throwIfAborted();
  const args = ["-v", "error", "-nostdin"];
  if (startSec > 0) args.push("-ss", String(startSec));
  if (Number.isFinite(endSec) && endSec > startSec) args.push("-to", String(endSec));
  args.push(
    "-i",
    inputPath,
    "-vf",
    `fps=${fps},scale=${CLIP_SIZE}:${CLIP_SIZE}:flags=bicubic`,
    "-pix_fmt",
    "rgb24",
    "-f",
    "rawvideo",
    "pipe:1",
  );

  const child = spawn("ffmpeg", args, { stdio: ["ignore", "pipe", "pipe"] });
  let errText = "";
  let spawnErr = null;
  let exitCode = null;
  child.stderr.on("data", (chunk) => {
    if (errText.length < 4096) errText += chunk.toString("utf8");
  });

  const exitPromise = new Promise((resolve) => {
    child.once("error", (err) => {
      spawnErr = err;
      resolve();
    });
    child.once("close", (code) => {
      exitCode = code;
      resolve();
    });
  });

  const onAbort = () => {
    try { child.kill("SIGKILL"); } catch {}
    child.stdout.destroy();
  };
  signal?.addEventListener("abort", onAbort, { once: true });

  const embeddings = [];
  let dim = 512;
  let batch = [];
  let frameBuf = Buffer.allocUnsafe(FRAME_BYTES);
  let frameOffset = 0;
  const estTotal = Math.max(1, Math.round(estimatedFrames || 1));

  async function flushBatch() {
    if (!batch.length) return;
    const toEncode = batch;
    batch = [];
    const encoded = await encodeImageBatch(runtime, toEncode, signal);
    dim = encoded.dim;
    for (const emb of encoded.embeddings) embeddings.push(emb);
    const done = embeddings.length;
    const denom = Math.max(estTotal, done);
    emitProgress(onProgress, {
      stage: "index",
      message: `Indexing video frames (${done}/${denom})`,
      progress: 0.36 + 0.49 * Math.min(1, done / denom),
    });
  }

  try {
    for await (const chunk of child.stdout) {
      signal?.throwIfAborted();
      let offset = 0;
      while (offset < chunk.length) {
        const needed = FRAME_BYTES - frameOffset;
        const take = Math.min(needed, chunk.length - offset);
        chunk.copy(frameBuf, frameOffset, offset, offset + take);
        frameOffset += take;
        offset += take;
        if (frameOffset === FRAME_BYTES) {
          batch.push(frameBuf);
          frameBuf = Buffer.allocUnsafe(FRAME_BYTES);
          frameOffset = 0;
          if (batch.length >= BATCH_SIZE) {
            await flushBatch();
          }
        }
      }
    }
    signal?.throwIfAborted();
    await flushBatch();
    await exitPromise;
    signal?.throwIfAborted();

    if (spawnErr) {
      throw spawnErr?.code === "ENOENT" ? ffmpegMissingError(spawnErr) : spawnErr;
    }
    if (exitCode !== 0) {
      throw inputError(
        `Could not decode video frames from ${inputPath}.`,
        errText.trim() || "Check that the file is a valid playable video.",
      );
    }
    return { embeddings, dim };
  } catch (err) {
    if (child.exitCode === null && !child.killed) {
      try { child.kill("SIGKILL"); } catch {}
    }
    child.stdout.destroy();
    if (signal?.aborted) throw signal.reason || err;
    throw err;
  } finally {
    signal?.removeEventListener("abort", onAbort);
    if (child.exitCode === null && !child.killed) {
      try { child.kill("SIGKILL"); } catch {}
    }
  }
}

function extractAudioRmsStreaming(inputPath, stepSec, { startSec, endSec, signal }) {
  return new Promise((resolve) => {
    const args = ["-v", "error", "-nostdin"];
    if (startSec > 0) args.push("-ss", String(startSec));
    if (Number.isFinite(endSec) && endSec > startSec) args.push("-to", String(endSec));
    args.push("-i", inputPath, "-vn", "-ac", "1", "-ar", String(AUDIO_RATE), "-f", "f32le", "pipe:1");

    const child = spawn("ffmpeg", args, { stdio: ["ignore", "pipe", "ignore"] });
    const samplesPerBin = Math.max(1, stepSec * AUDIO_RATE);
    const rmsBins = [];
    let carry = Buffer.alloc(0);
    let sampleIdx = 0;
    let curBin = 0;
    let sumSq = 0;
    let binCount = 0;

    const onAbort = () => {
      try { child.kill("SIGKILL"); } catch {}
      resolve(null);
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    child.stdout.on("data", (chunk) => {
      const buf = carry.length ? Buffer.concat([carry, chunk]) : chunk;
      const usableBytes = buf.length - (buf.length % 4);
      carry = usableBytes < buf.length ? Buffer.from(buf.subarray(usableBytes)) : Buffer.alloc(0);

      for (let off = 0; off < usableBytes; off += 4) {
        const sample = buf.readFloatLE(off);
        const bin = Math.floor(sampleIdx / samplesPerBin);
        while (curBin < bin) {
          rmsBins.push(binCount > 0 ? Math.sqrt(sumSq / binCount) : 0);
          sumSq = 0;
          binCount = 0;
          curBin++;
        }
        sumSq += sample * sample;
        binCount++;
        sampleIdx++;
      }
    });
    child.on("error", () => {
      signal?.removeEventListener("abort", onAbort);
      resolve(null);
    });
    child.on("close", (code) => {
      signal?.removeEventListener("abort", onAbort);
      if (signal?.aborted || code !== 0 || sampleIdx === 0) {
        resolve(null);
        return;
      }
      if (binCount > 0) {
        rmsBins.push(Math.sqrt(sumSq / binCount));
      }
      resolve(rmsBins);
    });
  });
}

async function encodeTextQueries(runtime, queries, signal) {
  signal?.throwIfAborted();
  const promptGroups = queries.map((q) => {
    const prompts = queryPrompts(q);
    return prompts.length ? prompts : [""];
  });
  const flatPrompts = promptGroups.flat();
  const totalPrompts = flatPrompts.length;
  const maxLen = runtime.tokenizer.maxLen;

  const ids = new BigInt64Array(totalPrompts * maxLen);
  const mask = new BigInt64Array(totalPrompts * maxLen);
  for (let i = 0; i < totalPrompts; i++) {
    const enc = runtime.tokenizer.encode(flatPrompts[i]);
    ids.set(enc.inputIds, i * maxLen);
    mask.set(enc.attentionMask, i * maxLen);
  }

  const idsTensor = new ort.Tensor("int64", ids, [totalPrompts, maxLen]);
  const maskTensor = runtime.hasAttentionMask ? new ort.Tensor("int64", mask, [totalPrompts, maxLen]) : null;
  const feeds = {
    pixel_values: runtime.dummyPixels,
    input_ids: idsTensor,
  };
  if (maskTensor) {
    feeds.attention_mask = maskTensor;
  }

  let out;
  try {
    out = await stageStep("model_infer", () => runtime.session.run(feeds, ["text_embeds"]));
    const data = out.text_embeds.data;
    const dim = data.length / totalPrompts;

    const result = [];
    let offset = 0;
    for (let q = 0; q < queries.length; q++) {
      const groupLen = promptGroups[q].length;
      const vecs = [];
      for (let k = 0; k < groupLen; k++) {
        const idx = offset + k;
        vecs.push(l2Normalize(data.subarray(idx * dim, (idx + 1) * dim)));
      }
      offset += groupLen;
      result.push(averageEmbeddings(vecs));
    }
    return result;
  } finally {
    idsTensor.dispose?.();
    maskTensor?.dispose?.();
    out?.text_embeds?.dispose?.();
  }
}

async function encodeReferenceImage(runtime, imagePath, signal) {
  signal?.throwIfAborted();
  const resolved = await ensureReadableFile(imagePath);
  // Full-frame resize to 224x224 (fit: fill), never center-crop.
  const { data } = await sharp(resolved)
    .rotate()
    .removeAlpha()
    .resize(CLIP_SIZE, CLIP_SIZE, { fit: "fill", kernel: "cubic" })
    .raw()
    .toBuffer({ resolveWithObject: true });

  const pixels = rgbToClipTensor(data, CLIP_SIZE, CLIP_SIZE);
  const pixelTensor = new ort.Tensor("float32", pixels, [1, 3, CLIP_SIZE, CLIP_SIZE]);
  const feeds = {
    pixel_values: pixelTensor,
    input_ids: runtime.dummyIds,
  };
  if (runtime.hasAttentionMask) feeds.attention_mask = runtime.dummyMask;

  let out;
  try {
    out = await stageStep("model_infer", () => runtime.session.run(feeds, ["image_embeds"]));
    return l2Normalize(out.image_embeds.data);
  } finally {
    pixelTensor.dispose?.();
    out?.image_embeds?.dispose?.();
  }
}

function indexCachePath({ modelSha256, filePath, size, mtimeMs, fps, startSec, endSec }) {
  const key = createHash("sha256")
    .update(
      JSON.stringify({
        v: 1,
        model: modelSha256,
        file: filePath,
        size,
        mtimeMs: Math.round(mtimeMs),
        fps: Math.round(fps * 1000) / 1000,
        startSec: Math.round(startSec * 1000) / 1000,
        endSec: endSec === null ? null : Math.round(endSec * 1000) / 1000,
      }),
    )
    .digest("hex");
  return join(getCacheDir(), INDEX_CACHE_FOLDER, `${key}.json`);
}

async function readIndexCache(cachePath) {
  try {
    const raw = JSON.parse(await readFile(cachePath, "utf8"));
    if (raw?.v !== 1 || !Array.isArray(raw.timestamps) || typeof raw.embeddingsBase64 !== "string") {
      return null;
    }
    const dim = Number(raw.dim);
    const count = raw.timestamps.length;
    if (!(dim > 0 && count > 0)) return null;
    const buf = Buffer.from(raw.embeddingsBase64, "base64");
    if (buf.byteLength !== count * dim * 4) return null;
    const flat = new Float32Array(buf.buffer, buf.byteOffset, count * dim);
    const frames = [];
    for (let i = 0; i < count; i++) {
      frames.push({
        t: raw.timestamps[i],
        embedding: flat.slice(i * dim, (i + 1) * dim),
        audioRms: Array.isArray(raw.audioRms) ? raw.audioRms[i] : null,
      });
    }
    return { durationSec: raw.durationSec, fps: raw.fps, frames };
  } catch {
    return null;
  }
}

async function writeIndexCache(cachePath, { durationSec, fps, frames, dim }) {
  try {
    const flat = new Float32Array(frames.length * dim);
    const timestamps = new Array(frames.length);
    const audioRms = new Array(frames.length);
    let hasAudio = false;
    for (let i = 0; i < frames.length; i++) {
      timestamps[i] = frames[i].t;
      flat.set(frames[i].embedding, i * dim);
      audioRms[i] = frames[i].audioRms;
      if (frames[i].audioRms !== null) hasAudio = true;
    }
    const bytes = Buffer.from(flat.buffer, flat.byteOffset, flat.byteLength);
    const payload = JSON.stringify({
      v: 1,
      durationSec,
      fps,
      dim,
      timestamps,
      audioRms: hasAudio ? audioRms : null,
      embeddingsBase64: bytes.toString("base64"),
    });
    await atomicWriteFile(cachePath, payload);
  } catch {
    // Cache write failures must never break indexing.
  }
}

async function exportMomentClip(inputPath, outPath, startSec, endSec, { overwrite, signal }) {
  const target = await assertOutputPathAllowed(outPath, { overwrite, inputPaths: [inputPath] });
  const dir = dirname(target);
  await mkdir(dir, { recursive: true });
  const tmp = join(dir, `.${basename(target)}.${process.pid}.${randomUUID()}.tmp.mp4`);
  const duration = Math.max(0.5, endSec - startSec);
  const args = [
    "-v",
    "error",
    "-nostdin",
    "-y",
    "-ss",
    String(Math.max(0, startSec)),
    "-t",
    String(duration),
    "-i",
    inputPath,
    "-map",
    "0:v:0",
    "-map",
    "0:a?",
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-crf",
    "20",
    "-pix_fmt",
    "yuv420p",
    "-c:a",
    "aac",
    "-b:a",
    "128k",
    "-af",
    "aresample=async=1:first_pts=0",
    "-avoid_negative_ts",
    "make_zero",
    "-movflags",
    "+faststart",
    tmp,
  ];
  let renamed = false;
  try {
    await execFileAsync("ffmpeg", args, { signal, maxBuffer: 4 * 1024 * 1024 });
    signal?.throwIfAborted();
    if (overwrite) {
      await rename(tmp, target);
      renamed = true;
    } else {
      try {
        await link(tmp, target);
      } catch (err) {
        if (err?.code === "EEXIST") {
          throw inputError(
            `Output file already exists: ${target}`,
            "Choose a new output path, or pass --overwrite (CLI) / overwrite: true (MCP) to replace it.",
            { path: target },
          );
        }
        if (await lstat(target).then(() => true, () => false)) {
          throw inputError(
            `Output file already exists: ${target}`,
            "Choose a new output path, or pass --overwrite (CLI) / overwrite: true (MCP) to replace it.",
            { path: target },
          );
        }
        signal?.throwIfAborted();
        await rename(tmp, target);
        renamed = true;
      }
    }
    const info = await stat(target);
    return { path: target, bytes: info.size };
  } finally {
    if (!renamed) {
      await rm(tmp, { force: true }).catch(() => {});
    }
  }
}

async function exportMomentThumbnail(inputPath, outPath, peakSec, { overwrite, signal }) {
  const target = await assertOutputPathAllowed(outPath, { overwrite, inputPaths: [inputPath] });
  const { stdout } = await execFileAsync(
    "ffmpeg",
    [
      "-v",
      "error",
      "-nostdin",
      "-ss",
      String(Math.max(0, peakSec)),
      "-i",
      inputPath,
      "-frames:v",
      "1",
      "-f",
      "image2pipe",
      "-vcodec",
      "png",
      "pipe:1",
    ],
    { signal, encoding: "buffer", maxBuffer: 25 * 1024 * 1024 },
  );
  const jpeg = await sharp(stdout)
    .resize({ width: 640, withoutEnlargement: true })
    .jpeg({ quality: 84 })
    .toBuffer();
  await writeOutputFile(target, jpeg, { overwrite, inputPaths: [inputPath], signal });
  return { path: target, bytes: jpeg.length };
}

/**
 * Finds moments in a local video by plain-English query, multiple queries,
 * reference photo, or automatic highlight discovery.
 */
export async function findMoments({
  inputPath,
  query,
  queries,
  imagePath,
  highlights = false,
  top = 5,
  fps,
  padSec = 2,
  minScore,
  startSec,
  endSec,
  exportClipsDir,
  thumbnailsDir,
  outputPath,
  overwrite = false,
  offline = false,
  noIndexCache = false,
  full = false,
  onProgress,
  signal,
  origins,
} = {}) {
  signal?.throwIfAborted();
  const input = await ensureReadableFile(inputPath);

  const topN = Number(top);
  if (!Number.isInteger(topN) || topN < 1 || topN > 25) {
    throw inputError(`Invalid top count: ${String(top)}.`, "Use an integer between 1 and 25.", { top });
  }
  if (!Number.isFinite(Number(padSec)) || Number(padSec) < 0) {
    throw inputError(`Invalid padSec: ${String(padSec)}.`, "Use a non-negative number of seconds.", { padSec });
  }
  const pad = Number(padSec);
  let explicitMinScore;
  if (minScore !== undefined && minScore !== null) {
    const parsedScore = Number(minScore);
    if (!Number.isFinite(parsedScore) || parsedScore < -1 || parsedScore > 1) {
      throw inputError(`Invalid minScore: ${String(minScore)}.`, "Use a number between -1 and 1.", { minScore });
    }
    explicitMinScore = parsedScore;
  }

  const rangeStart = startSec !== undefined && startSec !== null ? Number(startSec) : 0;
  const rangeEnd = endSec !== undefined && endSec !== null ? Number(endSec) : null;
  if (!Number.isFinite(rangeStart) || rangeStart < 0) {
    throw inputError(`Invalid startSec: ${String(startSec)}.`, "Use a non-negative start time in seconds.");
  }
  if (rangeEnd !== null && (!Number.isFinite(rangeEnd) || rangeEnd <= rangeStart)) {
    throw inputError(`Invalid endSec: ${String(endSec)}.`, "endSec must be greater than startSec.");
  }

  const normalizedQueries = Array.isArray(queries)
    ? queries.map((q) => String(q ?? "").trim()).filter(Boolean)
    : [];
  const trimmedQuery = typeof query === "string" ? query.trim() : "";

  const hasTextMode = Boolean(trimmedQuery) || normalizedQueries.length > 0;
  const hasImageMode = Boolean(imagePath);
  const hasHighlightsMode = Boolean(highlights);
  if (Boolean(trimmedQuery) && normalizedQueries.length > 0) {
    throw inputError(
      "Cannot combine query and queries in the same search.",
      "Pass either a single query or a queries array, not both.",
    );
  }
  const activeModes = [
    hasImageMode ? "imagePath" : null,
    hasTextMode ? (normalizedQueries.length > 0 ? "queries" : "query") : null,
    hasHighlightsMode ? "highlights" : null,
  ].filter(Boolean);
  if (activeModes.length > 1) {
    throw inputError(
      `Cannot combine ${activeModes.join(" and ")} in one search.`,
      "Choose one mode: query/queries, imagePath, or highlights.",
    );
  }

  const resolvedImagePath = imagePath ? await ensureReadableFile(imagePath) : null;

  let mode = "highlights";
  if (resolvedImagePath) mode = "image";
  else if (normalizedQueries.length > 0) mode = "queries";
  else if (trimmedQuery) mode = "query";
  else if (highlights) mode = "highlights";

  const jsonOutputPath = outputPath
    ? await assertOutputPathAllowed(outputPath, { overwrite, inputPaths: [input] })
    : null;
  const clipsDir = exportClipsDir ? localPath(exportClipsDir) : null;
  if (clipsDir) await assertOutputFolder(clipsDir);
  const thumbsDir = thumbnailsDir ? localPath(thumbnailsDir) : null;
  if (thumbsDir) await assertOutputFolder(thumbsDir);

  const [inputInfo, probe, runtime] = await Promise.all([
    stat(input),
    checkAndProbeVideo(input, signal),
    loadRuntime({ offline, signal, onProgress, origins }),
  ]);
  signal?.throwIfAborted();

  const durationSec = probe.durationSec;
  if (rangeStart >= durationSec) {
    throw inputError(
      `startSec (${rangeStart}s) is past the end of the video (${round2(durationSec)}s).`,
      "Choose a start time inside the video duration.",
    );
  }
  const effectiveEnd = rangeEnd !== null ? Math.min(durationSec, rangeEnd) : durationSec;
  const windowDur = Math.max(0.1, effectiveEnd - rangeStart);
  const resolvedFps = fps !== undefined && fps !== null ? clampFps(fps) : adaptiveFps(windowDur);
  const stepSec = 1 / resolvedFps;

  const cacheFile = indexCachePath({
    modelSha256: runtime.modelSha256,
    filePath: input,
    size: inputInfo.size,
    mtimeMs: inputInfo.mtimeMs,
    fps: resolvedFps,
    startSec: rangeStart,
    endSec: rangeEnd,
  });

  let indexCached = false;
  let frames = null;

  if (!noIndexCache) {
    const cached = await readIndexCache(cacheFile);
    if (cached?.frames?.length) {
      frames = cached.frames;
      indexCached = true;
      emitProgress(onProgress, {
        stage: "index",
        message: `Loaded cached index (${frames.length} frames)`,
        progress: 0.85,
      });
    }
  }

  if (!frames) {
    emitProgress(onProgress, { stage: "decode", message: "Indexing video frames", progress: 0.36 });
    const estimatedFrames = Math.max(1, Math.round(windowDur * resolvedFps));
    const audioPromise = probe.hasAudio
      ? extractAudioRmsStreaming(input, stepSec, { startSec: rangeStart, endSec: effectiveEnd, signal })
      : Promise.resolve(null);

    const [{ embeddings, dim }, audioRms] = await Promise.all([
      streamEncodeVideoFrames(runtime, input, {
        fps: resolvedFps,
        startSec: rangeStart,
        endSec: effectiveEnd,
        estimatedFrames,
        signal,
        onProgress,
      }),
      audioPromise,
    ]);
    signal?.throwIfAborted();

    if (!embeddings.length) {
      throw inputError("No frames could be extracted from this video.", "Check startSec/endSec and try again.");
    }

    const timestamps = embeddings.map((_, idx) => round2(Math.min(effectiveEnd, rangeStart + (idx + 0.5) * stepSec)));
    const hasAudioRms = Array.isArray(audioRms) && audioRms.length > 0;
    frames = timestamps.map((t, idx) => ({
      t,
      embedding: embeddings[idx],
      audioRms: hasAudioRms ? (audioRms[idx] ?? 0) : null,
    }));

    if (!noIndexCache) {
      await writeIndexCache(cacheFile, { durationSec, fps: resolvedFps, frames, dim });
    }
  }

  emitProgress(onProgress, { stage: "rank", message: "Ranking matching moments", progress: 0.88 });
  let rankedMoments = [];
  let queryResults = null;

  if (mode === "query") {
    const [qEmb] = await encodeTextQueries(runtime, [trimmedQuery], signal);
    const textFloor = explicitMinScore ?? 0.16;
    rankedMoments = rankQueryMoments(frames, qEmb, {
      top: topN,
      padSec: pad,
      minScore: textFloor,
      durationSec,
      fps: resolvedFps,
      matchMode: "text",
      query: trimmedQuery,
    });
  } else if (mode === "queries") {
    const qEmbs = await encodeTextQueries(runtime, normalizedQueries, signal);
    const textFloor = explicitMinScore ?? 0.16;
    queryResults = [];
    const perQueryHits = [];
    for (let i = 0; i < normalizedQueries.length; i++) {
      const q = normalizedQueries[i];
      const hits = rankQueryMoments(frames, qEmbs[i], {
        top: topN,
        padSec: pad,
        minScore: textFloor,
        durationSec,
        fps: resolvedFps,
        matchMode: "text",
        query: q,
      });
      queryResults.push({ query: q, matchCount: hits.length, moments: hits });
      perQueryHits.push(hits);
    }
    // Round-robin interleave across queries so no single high-scoring query
    // starves the others out of moments, chapters, or --export-clips.
    const interleaved = [];
    for (let round = 0; interleaved.length < topN; round++) {
      const roundCandidates = [];
      for (const hits of perQueryHits) {
        if (round < hits.length) roundCandidates.push(hits[round]);
      }
      if (!roundCandidates.length) break;
      roundCandidates.sort((a, b) => b.score - a.score || a.peakSec - b.peakSec);
      for (const item of roundCandidates) {
        interleaved.push(item);
        if (interleaved.length >= topN) break;
      }
    }
    rankedMoments = interleaved.map((m, i) => ({ ...m, rank: i + 1 }));
  } else if (mode === "image") {
    const imgEmb = await encodeReferenceImage(runtime, resolvedImagePath, signal);
    const imgFloor = explicitMinScore ?? 0.35;
    rankedMoments = rankQueryMoments(frames, imgEmb, {
      top: topN,
      padSec: pad,
      minScore: imgFloor,
      durationSec,
      fps: resolvedFps,
      matchMode: "image",
    });
  } else {
    rankedMoments = rankHighlightMoments(frames, {
      top: topN,
      padSec: pad,
      durationSec,
    });
  }

  // Strip internal frameIndex so receipts stay compact and clean.
  const moments = rankedMoments.map(({ frameIndex: _unused, ...rest }) => rest);

  const exportedClips = [];
  if (clipsDir && moments.length) {
    await mkdir(clipsDir, { recursive: true });
    for (let i = 0; i < moments.length; i++) {
      signal?.throwIfAborted();
      const m = moments[i];
      const name = `moment-${String(m.rank).padStart(2, "0")}_${formatFileStamp(m.start)}.mp4`;
      const clipOut = join(clipsDir, name);
      emitProgress(onProgress, {
        stage: "export_clips",
        message: `Exporting clip ${i + 1}/${moments.length}`,
        progress: 0.9 + 0.06 * ((i + 1) / moments.length),
      });
      const saved = await exportMomentClip(input, clipOut, m.start, m.end, { overwrite, signal });
      m.clipPath = saved.path;
      exportedClips.push({ rank: m.rank, path: saved.path, start: m.start, end: m.end, bytes: saved.bytes });
    }
  }

  const thumbnails = [];
  if (thumbsDir && moments.length) {
    await mkdir(thumbsDir, { recursive: true });
    for (let i = 0; i < moments.length; i++) {
      signal?.throwIfAborted();
      const m = moments[i];
      const name = `moment-${String(m.rank).padStart(2, "0")}_${formatFileStamp(m.peakSec)}.jpg`;
      const thumbOut = join(thumbsDir, name);
      const saved = await exportMomentThumbnail(input, thumbOut, m.peakSec, { overwrite, signal });
      m.thumbnailPath = saved.path;
      thumbnails.push({ rank: m.rank, path: saved.path, peakSec: m.peakSec, bytes: saved.bytes });
    }
  }

  const chapters = formatChapters(moments);
  const receiptBase = {
    tool: "find-moments",
    inputPath: input,
    outputPath: jsonOutputPath,
    mode,
    query: mode === "query" ? trimmedQuery : mode === "queries" ? normalizedQueries.join("; ") : null,
    ...(mode === "image" ? { imagePath: resolvedImagePath } : {}),
    durationSec: round2(durationSec),
    fps: resolvedFps,
    sampledFrames: frames.length,
    matchCount: moments.length,
    topScore: moments.length ? moments[0].score : null,
    moments,
    ...(full && queryResults ? { results: queryResults.map((r) => ({ ...r, moments: r.moments.map(({ frameIndex: _u, ...m }) => m) })) } : {}),
    ...(full ? { chapters } : {}),
    exportedClips,
    thumbnails,
    indexCached,
  };

  let writtenFileFields = {};
  if (jsonOutputPath) {
    const jsonBuffer = Buffer.from(JSON.stringify({ ...receiptBase, chapters }, null, 2) + "\n", "utf8");
    await writeOutputFile(jsonOutputPath, jsonBuffer, { overwrite, inputPaths: [input], signal });
    writtenFileFields = {
      bytes: jsonBuffer.length,
      sha256: sha256(jsonBuffer),
    };
  }

  emitProgress(onProgress, { stage: "done", message: "Done", progress: 1 });

  return {
    ...receiptBase,
    ...writtenFileFields,
  };
}
