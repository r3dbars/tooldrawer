// Browser Web Worker for Identify Speakers, bundled to
// /edit-video-runtime/speakers-worker.js beside the ONNX Runtime WASM files.
// Downloads pinned Nemotron-3-Diarization ONNX Q4 weights via Cache Storage,
// loads externalData in onnxruntime-web, and runs chunked diarization via core.js.
import {
  IDENTIFY_SPEAKERS_ASSETS,
  IDENTIFY_SPEAKERS_GRAPH_FILE,
  IDENTIFY_SPEAKERS_TOTAL_BYTES,
  IDENTIFY_SPEAKERS_WEIGHTS_FILE,
  fetchIdentifySpeakersAsset,
} from "./assets.js";
import { libraryName } from "../video-libraries.js";
import { HIDDEN_DIM, N_MELS, diarizePcm } from "./core.js";

const GRAPH_BYTES =
  IDENTIFY_SPEAKERS_ASSETS.find((a) => a.file === IDENTIFY_SPEAKERS_GRAPH_FILE)?.bytes ?? 359731;
const WEIGHTS_BYTES =
  IDENTIFY_SPEAKERS_ASSETS.find((a) => a.file === IDENTIFY_SPEAKERS_WEIGHTS_FILE)?.bytes ?? 82768000;
// How far along the whole job is once the model has loaded. A first visit spends
// most of its time on the download, a later one hardly any on reading the saved copy.
const LOADED = { saved: 0.15, download: 0.6 };
const TOTAL_BYTES = IDENTIFY_SPEAKERS_TOTAL_BYTES || GRAPH_BYTES + WEIGHTS_BYTES;

export function speakerThreadCount(
  small = false,
  isolated = globalThis.crossOriginIsolated,
  nav = globalThis.navigator,
) {
  if (!isolated) return 1;
  const ua = nav?.userAgent || "";
  const mobile =
    small ||
    /Android|iPhone|iPad|iPod/.test(ua) ||
    (nav?.platform === "MacIntel" && (nav?.maxTouchPoints || 0) > 1);
  return Math.min(mobile ? 2 : 4, nav?.hardwareConcurrency || 1);
}

async function startRuntime(base, small = false) {
  const ort = await import(base + libraryName("ort.wasm.min.mjs"));
  const numThreads = speakerThreadCount(small);
  const stem = base + "ort-wasm-simd-threaded";
  let mjs = libraryName(stem + ".mjs");
  if (numThreads > 1) {
    const response = await fetch(mjs);
    if (!response.ok) {
      throw Object.assign(new Error("Runtime download failed"), {
        stage: "model_fetch",
        code: "fetch_failed",
        status: response.status,
      });
    }
    mjs = URL.createObjectURL(new Blob([await response.text()], { type: "text/javascript" }));
  }
  Object.assign(ort.env.wasm, {
    numThreads,
    wasmPaths: { mjs, wasm: libraryName(stem + ".wasm") },
  });
  return ort;
}

export function describeSpeakerFailure(error) {
  const err = error && typeof error === "object" ? error : new Error(String(error));
  const stage = err.stage || "run";
  const fallback = stage === "model_fetch" ? undefined : "inference_failed";
  const code = err.code || (err.name === "AbortError" ? "aborted" : fallback);
  let message = err.message || "Could not identify speakers in this recording.";
  if (code === "hash_mismatch" || code === "size_mismatch" || code === "truncated") {
    message = "The speaker model download was interrupted or damaged. Run it again to download a fresh copy.";
  } else if (code === "timeout" || code === "fetch_failed") {
    message = "Could not download the speaker model. Check your connection, then run it again.";
  } else if (code === "not_supported") {
    message = "This browser cannot verify on-device model downloads.";
  }
  return {
    message,
    code,
    stage,
    ...(err.status ? { status: err.status } : {}),
  };
}

export function createSpeakerWorker({
  runtime,
  fetchAsset = fetchIdentifySpeakersAsset,
  post = () => {},
} = {}) {
  let ort = null;
  let session = null;
  let sessionPromise = null;
  const activeControllers = new Map();

  async function ensureSession({ id, small = false, signal }) {
    if (session) return { ort, session, cached: true };
    if (sessionPromise) return sessionPromise;

    sessionPromise = (async () => {
      signal?.throwIfAborted();
      let graphFrac = 0;
      let weightsFrac = 0;
      let downloading = false;
      let lastSent = -1;

      const emitDownload = () => {
        const received = Math.round(graphFrac * GRAPH_BYTES + weightsFrac * WEIGHTS_BYTES);
        const fraction = Math.min(1, received / TOTAL_BYTES);
        if (fraction < 1 && fraction - lastSent < 0.005) return;
        lastSent = fraction;
        post({
          id,
          type: "progress",
          stage: "download",
          fraction: fraction * (downloading ? LOADED.download : LOADED.saved),
          label: downloading && fraction < 1 ? "Downloading model…" : "Preparing model…",
          ...(downloading ? { transfer: { received, total: TOTAL_BYTES } } : {}),
        });
      };

      const note = (info) => {
        if (info?.stage !== "cache_miss" || downloading) return;
        // Say so now. The first bytes can take a while.
        downloading = true;
        lastSent = -1;
        emitDownload();
      };

      const loadRuntime = runtime(small).catch((error) => {
        if (error && typeof error === "object") error.stage ??= "model_fetch";
        throw error;
      });
      const loadGraph = fetchAsset(
        IDENTIFY_SPEAKERS_GRAPH_FILE,
        signal,
        (f) => {
          graphFrac = f;
          emitDownload();
        },
        note,
      ).catch((error) => {
        if (error && typeof error === "object") error.stage ??= "model_fetch";
        throw error;
      });
      const loadWeights = fetchAsset(
        IDENTIFY_SPEAKERS_WEIGHTS_FILE,
        signal,
        (f) => {
          weightsFrac = f;
          emitDownload();
        },
        note,
      ).catch((error) => {
        if (error && typeof error === "object") error.stage ??= "model_fetch";
        throw error;
      });

      const [loadedOrt, graphBytes, weightsBytes] = await Promise.all([
        loadRuntime,
        loadGraph,
        loadWeights,
      ]);
      signal?.throwIfAborted();

      post({
        id,
        type: "progress",
        stage: "session",
        fraction: (downloading ? LOADED.download : LOADED.saved) + 0.01,
        label: "Preparing model…",
      });

      const created = await loadedOrt.InferenceSession.create(graphBytes, {
        executionProviders: ["wasm"],
        logSeverityLevel: 3,
        externalData: [{ path: "model_q4.onnx_data", data: weightsBytes }],
      }).catch((error) => {
        if (error && typeof error === "object") error.stage ??= "model_session";
        throw error;
      });

      ort = loadedOrt;
      session = created;
      return { ort, session, cached: !downloading };
    })().catch((error) => {
      sessionPromise = null;
      throw error;
    });

    return sessionPromise;
  }

  async function handle(request) {
    const { id, type } = request;
    if (type === "cancel") {
      activeControllers.get(request.targetId)?.abort(Object.assign(new Error("Cancelled"), { name: "AbortError" }));
      return { cancelled: true };
    }
    if (type === "release") {
      const s = session;
      session = null;
      sessionPromise = null;
      await s?.release?.();
      return { released: true };
    }

    const controller = new AbortController();
    activeControllers.set(id, controller);
    try {
      if (type === "preload") {
        const { cached } = await ensureSession({ id, small: Boolean(request.small), signal: controller.signal });
        return { ready: true, cached };
      }
      if (type === "diarize") {
        const { ort: rt, session: sess, cached } = await ensureSession({
          id,
          small: Boolean(request.small),
          signal: controller.signal,
        });
        controller.signal.throwIfAborted();
        const pcm = request.pcm instanceof Float32Array ? request.pcm : new Float32Array(request.pcm || 0);
        const options = request.options || {};
        const from = (cached ? LOADED.saved : LOADED.download) + 0.03;

        post({
          id,
          type: "progress",
          stage: "analyze",
          fraction: from,
          label: "Finding speakers…",
        });

        let first = true;
        const runModel = async ({ inputFeatures, frames, cachedEmbeds, ctxLen, attentionMask, totalEnc }) => {
          controller.signal.throwIfAborted();
          const feeds = {
            input_features: new rt.Tensor("float32", inputFeatures, [1, frames, N_MELS]),
            cached_embeds: new rt.Tensor("float32", cachedEmbeds, [1, ctxLen, HIDDEN_DIM]),
            attention_mask: new rt.Tensor("int64", attentionMask, [1, totalEnc]),
          };
          let out;
          try {
            out = await sess.run(feeds);
            if (first) {
              first = false;
              post({ id, type: "progress", stage: "first_infer" });
            }
            return {
              logits: Float32Array.from(out.logits.data),
              chunkEmbeds: Float32Array.from(out.chunk_embeds.data),
              silenceEmbeds: Float32Array.from(out.silence_embeds.data),
            };
          } catch (error) {
            if (error && typeof error === "object") error.stage ??= "model_infer";
            throw error;
          } finally {
            for (const t of Object.values(feeds)) t?.dispose?.();
            if (out) for (const t of Object.values(out)) t?.dispose?.();
          }
        };

        const result = await diarizePcm(pcm, runModel, {
          ...options,
          signal: controller.signal,
          onProgress: (f) => {
            post({
              id,
              type: "progress",
              stage: "analyze",
              fraction: from + Math.min(1, Math.max(0, f)) * (0.98 - from),
              label: "Finding speakers…",
            });
          },
        });
        return result;
      }
      throw Object.assign(new Error(`Unknown worker request: ${type}`), { code: "bad_format" });
    } finally {
      activeControllers.delete(id);
    }
  }

  return handle;
}

if (typeof WorkerGlobalScope !== "undefined" && globalThis instanceof WorkerGlobalScope) {
  const base = new URL("./", import.meta.url).href;
  const run = createSpeakerWorker({
    runtime: (small) => startRuntime(base, small),
    fetchAsset: fetchIdentifySpeakersAsset,
    post: (message) => self.postMessage(message),
  });
  let queue = Promise.resolve();
  self.onmessage = ({ data }) => {
    if (!data || typeof data !== "object") return;
    if (data.type === "cancel") {
      run(data).catch(() => {});
      return;
    }
    const { id } = data;
    queue = queue.then(async () => {
      try {
        const result = await run(data);
        self.postMessage({ id, result });
      } catch (error) {
        self.postMessage({ id, failure: describeSpeakerFailure(error) });
      }
    });
  };
}
