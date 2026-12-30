// Browser-compatible frame indexing with a native FFmpeg fallback.
import { browserIndex } from "./find-moments-browser.mjs";
import { mkdir, stat } from "node:fs/promises";
import { join } from "node:path";
import ort from "../core/ort.mjs";
import sharp from "sharp";
import { noteModel } from "../core/diagnostics.mjs";
import { imageError } from "../core/image-error.mjs";
import { readImageHeader } from "../core/still-image.mjs";
import { inputError, ToolError } from "../core/errors.mjs";
import { modelIdentity, RUNTIMES } from "../core/model-identity.mjs";
import {
  assertOutputFolder,
  assertOutputPathAllowed,
  ensureReadableFile,
  hashFile,
  localPath,
  resolveOutputPath,
  sha256,
  withOutputGroup,
  writeOutputFile,
} from "../core/io.mjs";
import {
  expandOriginModels,
  fetchOriginModel,
  originCacheStatus,
  prepareOriginModels,
  readOriginPins,
} from "../core/origin-assets.mjs";
import { noteInference, step as stageStep } from "../core/stage.mjs";
import {
  CLIP_SIZE,
  DEFAULT_TOP,
  adaptiveFps,
  averageEmbeddings,
  createClipTokenizer,
  defaultHighlightMinGap,
  formatChapters,
  l2Normalize,
  publicMoment,
  queryPrompts,
  compareMomentRank,
  rankHighlightMoments,
  rankQueryMoments,
  rgbToClipTensor,
  sampleTimestamps,
} from "../shared/find-moments/core.js";
import {
  checkAndProbeVideo,
  emitProgress,
  exportFrameTimes,
  exportMomentClip,
  exportMomentThumbnail,
  extractAudioRmsStreaming,
  formatFileStamp,
  indexCachePath,
  readIndexCache,
  streamEncodeVideoFrames,
  writeIndexCache,
} from "./find-moments-media.mjs";

const MODEL_FOLDER = "find-moments";
const TOOL_TITLE = "Find Video Moments";
const PINS_SHARED = "find-moments-origins.json";
const PINS_CHECKOUT = "../../../../src/tools/find-moments/origins.json";
const MODEL_FILE = "onnx/model_quantized.onnx";
const TOKENIZER_FILE = "tokenizer.json";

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

    // Keep the native session lazy. A browser highlight run only needs the verified bytes.
    let native;
    const identity = modelIdentity(modelDef.key, modelDef.file, modelAsset.source);
    return {
      modelSha256: modelDef.sha256,
      identity,
      assets: new Map([[MODEL_FILE, modelAsset], [TOKENIZER_FILE, tokAsset]]),
      native() {
        if (identity) noteModel({ ...identity, runtime: RUNTIMES.onnx });
        native ??= nativeRuntime(modelAsset, tokAsset).catch(error => {
          native = null;
          throw error;
        });
        return native;
      },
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

async function nativeRuntime(modelAsset, tokAsset) {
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
  };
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

async function readReferenceImage(resolved) {
  await readImageHeader(resolved);
  // Full-frame resize to 224x224 (fit: fill), never center-crop.
  const { data } = await sharp(resolved)
    .rotate()
    .removeAlpha()
    .resize(CLIP_SIZE, CLIP_SIZE, { fit: "fill", kernel: "mitchell" })
    .raw()
    .toBuffer({ resolveWithObject: true })
    .catch(err => { throw imageError(err); });
  return rgbToClipTensor(data, CLIP_SIZE, CLIP_SIZE);
}

async function encodeReferenceImage(runtime, pixels, signal) {
  signal?.throwIfAborted();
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
  top = DEFAULT_TOP,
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
  if (fps !== undefined && fps !== null) {
    const parsedFps = Number(fps);
    if (!Number.isFinite(parsedFps) || parsedFps < 0.1 || parsedFps > 2) {
      throw inputError(`Invalid fps: ${String(fps)}.`, "Use a number between 0.1 and 2.0 frames per second.", { fps });
    }
  }
  const input = await ensureReadableFile(inputPath);

  const topN = Number(top);
  if (!Number.isInteger(topN) || topN < 1 || topN > 25) {
    throw inputError(`Invalid top count: ${String(top)}.`, "Use an integer between 1 and 25.", { top });
  }
  if (!Number.isFinite(Number(padSec)) || Number(padSec) < 0 || Number(padSec) > 60) {
    throw inputError(`Invalid padSec: ${String(padSec)}.`, "Use a number of seconds between 0 and 60.", { padSec });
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
  if (trimmedQuery.length > 500) {
    throw inputError("query is too long.", "Use at most 500 characters.");
  }
  if (normalizedQueries.length > 25) {
    throw inputError("Too many queries.", "Pass between 1 and 25 queries.");
  }
  for (const item of normalizedQueries) {
    if (item.length > 500) {
      throw inputError("A query is too long.", "Use at most 500 characters per query.");
    }
  }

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
  const inputPaths = resolvedImagePath ? [input, resolvedImagePath] : [input];

  let mode = "highlights";
  if (resolvedImagePath) mode = "image";
  else if (normalizedQueries.length > 0) mode = "queries";
  else if (trimmedQuery) mode = "query";
  else if (highlights) mode = "highlights";

  const jsonOutputPath = outputPath != null
    ? await assertOutputPathAllowed(resolveOutputPath(input, outputPath, "json", "-moments"), { overwrite, inputPaths })
    : null;
  const clipsDir = exportClipsDir ? localPath(exportClipsDir) : null;
  if (clipsDir) await assertOutputFolder(clipsDir);
  const thumbsDir = thumbnailsDir ? localPath(thumbnailsDir) : null;
  if (thumbsDir) await assertOutputFolder(thumbsDir);

  // Validate the media before a missing model can mask an input error.
  const original = await stageStep("input_read", () => stat(input, { bigint: true }));
  const checkVideo = () => stageStep("input_read", async () => {
    signal?.throwIfAborted();
    const current = await stat(input, { bigint: true }).catch(error => {
      if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
    });
    if (["dev", "ino", "size", "mtimeNs", "ctimeNs"].some(key => original[key] !== current?.[key])) {
      throw inputError("The video changed while it was being read.",
        "Run the search again once the file is complete.", { reason: "input_changed" });
    }
  });
  const [probe, pixels] = await stageStep("input_read", () => Promise.all([
    checkAndProbeVideo(input, signal),
    resolvedImagePath ? readReferenceImage(resolvedImagePath) : null,
  ]));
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
  const resolvedFps = fps !== undefined && fps !== null ? Number(fps) : adaptiveFps(windowDur);
  const stepSec = 1 / resolvedFps;

  const runtime = await loadRuntime({ offline, signal, onProgress, origins });
  signal?.throwIfAborted();
  // A replacement can have the same path, length and modification time. Read
  // the bytes once for both engines, unless the caller opted out of the cache.
  const cacheKey = noIndexCache ? null : {
    modelSha256: runtime.modelSha256,
    filePath: input,
    videoSha256: (await stageStep("input_read", () => hashFile(input, signal))).sha256,
    fps: resolvedFps,
    startSec: rangeStart,
    endSec: rangeEnd,
  };
  await checkVideo();
  let cacheFile;

  // A warm server can reuse the model without another file lookup. Reading
  // cached highlights needs no inference, so leave the runtime unset then.
  noteModel(runtime.identity);
  let indexCached = false;
  let frames = null;

  if (cacheKey) {
    cacheFile = indexCachePath({ ...cacheKey, engine: "browser" });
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
    const expectedTimestamps = sampleTimestamps(durationSec, resolvedFps, {
      startSec: rangeStart,
      endSec: effectiveEnd,
    });
    frames = await browserIndex(input, {
      allowNativeFallback: true,
      timestamps: expectedTimestamps, stepSec, signal, assets: runtime.assets,
      onProgress: fraction => emitProgress(onProgress, {
        stage: "index", message: "Indexing video frames", progress: 0.36 + 0.49 * fraction,
      }),
    });
    if (frames) {
      noteInference();
      if (runtime.identity) noteModel({ ...runtime.identity, runtime: RUNTIMES.videoChecks });
    } else {
      if (cacheKey) {
        cacheFile = indexCachePath(cacheKey);
        frames = (await readIndexCache(cacheFile))?.frames;
        indexCached = Boolean(frames);
      }
      if (!frames) frames = await nativeIndex(await runtime.native(), expectedTimestamps);
    }
    if (cacheKey && !indexCached) {
      await checkVideo();
      await writeIndexCache(cacheFile, { durationSec, fps: resolvedFps, frames, dim: frames[0].embedding.length });
    }
  }

  async function nativeIndex(native, expectedTimestamps) {
    const audioPromise = probe.hasAudio
      ? extractAudioRmsStreaming(input, stepSec, {
          timestamps: expectedTimestamps,
          startSec: rangeStart,
          endSec: effectiveEnd,
          signal,
        })
      : Promise.resolve(null);

    const [{ embeddings }, audioRms] = await Promise.all([
      streamEncodeVideoFrames(input, {
        fps: resolvedFps,
        startSec: rangeStart,
        frameCount: expectedTimestamps.length,
        encodeBatch: (rgbBatch, batchSignal) => encodeImageBatch(native, rgbBatch, batchSignal),
        signal,
        onProgress,
      }),
      audioPromise,
    ]);
    signal?.throwIfAborted();

    if (!embeddings.length) {
      throw inputError("No frames could be extracted from this video.", "Check startSec/endSec and try again.");
    }

    const timestamps = embeddings.map(
      (_, idx) => expectedTimestamps[idx] ?? round2(Math.min(effectiveEnd, rangeStart + (idx + 0.5) * stepSec)),
    );
    const hasAudioRms = Array.isArray(audioRms) && audioRms.length > 0;
    return timestamps.map((t, idx) => ({
      t,
      embedding: embeddings[idx],
      audioRms: hasAudioRms ? (audioRms[idx] ?? 0) : null,
    }));
  }

  let rankedMoments = [];
  let queryResults = null;

  if (mode === "query") {
    const [qEmb] = await encodeTextQueries(await runtime.native(), [trimmedQuery], signal);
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
    const qEmbs = await encodeTextQueries(await runtime.native(), normalizedQueries, signal);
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
      roundCandidates.sort(compareMomentRank);
      for (const item of roundCandidates) {
        interleaved.push(item);
        if (interleaved.length >= topN) break;
      }
    }
    rankedMoments = interleaved.map((m, i) => ({ ...m, rank: i + 1 }));
  } else if (mode === "image") {
    const imgEmb = await encodeReferenceImage(await runtime.native(), pixels, signal);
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
      ...(rangeStart > 0 || rangeEnd !== null ? { minGapSec: defaultHighlightMinGap(windowDur) } : {}),
    });
  }

  // The final sample can round to EOF. Use the same playable timestamps for
  // the seeks, filenames, chapters and both views of multi-query results.
  const times = [];
  for (const m of rankedMoments) {
    if (clipsDir) times.push(m.start);
    if (clipsDir || thumbsDir || m.peakSec >= round2(durationSec)) times.push(m.peakSec);
  }
  const { seeks, last } = await exportFrameTimes(input, times, signal);
  // Any earlier time plays, however long the last picture stays on screen.
  const playable = sec => sec >= round2(durationSec) ? Math.min(sec, last) : sec;
  function outputMoment(ranked) {
    const moment = publicMoment(ranked);
    return { ...moment, start: playable(moment.start), peakSec: playable(moment.peakSec) };
  }
  const moments = rankedMoments.map(outputMoment);
  if ((clipsDir || thumbsDir) && moments.some(m => seeks.get(m.peakSec).frame >= m.end)) {
    throw inputError("The selected moment precedes the first picture.", "Choose a later start time.");
  }

  const result = await withOutputGroup({ overwrite, signal }, async stage => {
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
        const saved = await exportMomentClip(input, clipOut, m.start, m.end, {
          overwrite, signal, stage, inputPaths, seek: seeks.get(m.start), hasAudio: probe.hasAudio,
        });
        m.clipPath = saved.path;
        exportedClips.push({ rank: m.rank, path: saved.path, start: m.start, end: m.end, bytes: saved.bytes, sha256: saved.sha256 });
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
        const saved = await exportMomentThumbnail(input, thumbOut, seeks.get(m.peakSec), { overwrite, signal, stage, inputPaths });
        m.thumbnailPath = saved.path;
        thumbnails.push({ rank: m.rank, path: saved.path, peakSec: m.peakSec, bytes: saved.bytes, sha256: saved.sha256 });
      }
    }

    const chapters = formatChapters(rankedMoments.map(m => ({ ...m, hitSec: playable(m.hitSec) })));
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
      ...(full && queryResults ? { results: queryResults.map((r) => ({ ...r, moments: r.moments.map(outputMoment) })) } : {}),
      ...(full ? { chapters } : {}),
      exportedClips,
      thumbnails,
      indexCached,
    };

    let writtenFileFields = {};
    if (jsonOutputPath) {
      const jsonBuffer = Buffer.from(JSON.stringify({ ...receiptBase, chapters }, null, 2) + "\n", "utf8");
      await writeOutputFile(jsonOutputPath, jsonBuffer, { overwrite, inputPaths, signal, stage });
      writtenFileFields = {
        bytes: jsonBuffer.length,
        sha256: sha256(jsonBuffer),
      };
    }

    // All outputs are still staged. An edit during a scan or export must
    // leave the previous clips and receipt together.
    await checkVideo();
    return { ...receiptBase, ...writtenFileFields };
  });
  emitProgress(onProgress, { stage: "done", message: "Done", progress: 1 });
  return result;
}
