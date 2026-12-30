// Remove Background Music Web Worker, bundled to /edit-video-runtime/music-worker.js
// beside the ONNX Runtime WASM files it loads.
import { libraryName } from "../video-libraries.js";
import { fetchRemoveMusicAsset, REMOVE_MUSIC_TOTAL_BYTES } from "./assets.js";
import {
  SCNET_DEFAULT_CHUNK_SEC,
  SCNET_OVERLAP_RATIO,
  SCNET_SAMPLE_RATE,
  separateTracks,
} from "./core.js";

const SESSION_OPTIONS = { executionProviders: ["wasm"], logSeverityLevel: 3 };

export function threadsFor(small, isolated = globalThis.crossOriginIsolated, nav = globalThis.navigator) {
  if (!isolated) return 1;
  const cores = Math.max(1, Number(nav?.hardwareConcurrency) || 2);
  return Math.min(small ? 2 : 4, cores);
}

async function startRuntime(base, small) {
  const ort = await import(base + libraryName("ort.wasm.min.mjs"));
  const numThreads = threadsFor(small);
  const file = base + "ort-wasm-simd-threaded";
  let mjs = libraryName(file + ".mjs");
  if (numThreads > 1) {
    const response = await fetch(mjs);
    if (!response.ok) {
      throw Object.assign(new Error("Runtime download failed"), {
        stage: "model_fetch",
        status: response.status,
      });
    }
    mjs = URL.createObjectURL(new Blob([await response.text()], { type: "text/javascript" }));
  }
  Object.assign(ort.env.wasm, { numThreads, wasmPaths: { mjs, wasm: libraryName(file + ".wasm") } });
  return ort;
}

const tagStage = (stage, work) =>
  work.catch((error) => {
    const err = error && typeof error === "object" ? error : new Error(String(error));
    try {
      err.stage ??= stage;
    } catch {}
    throw err;
  });

export function serializeWorkerError(error) {
  return {
    name: error?.name || "Error",
    message: error?.message || String(error || "Music separation failed"),
    code: error?.code,
    stage: error?.stage,
    status: error?.status,
  };
}

export function createMusicRunner({ runtime, fetchAsset, post }) {
  let ortPromise = null;
  let sessionPromise = null;
  let activeJob = null;

  async function ensureSession(small, signal) {
    if (!ortPromise) {
      ortPromise = tagStage("model_session", runtime(small)).catch((err) => {
        ortPromise = null;
        throw err;
      });
    }
    const ort = await ortPromise;
    signal?.throwIfAborted();

    if (!sessionPromise) {
      sessionPromise = (async () => {
        let downloading = false;
        const report = (fraction) => {
          post({
            type: "progress",
            stage: "download",
            fraction,
            downloading,
            received: Math.round(fraction * REMOVE_MUSIC_TOTAL_BYTES),
            total: REMOVE_MUSIC_TOTAL_BYTES,
          });
        };
        const bytes = await tagStage(
          "model_fetch",
          fetchAsset(
            "scnet.onnx",
            signal,
            report,
            (info) => {
              if (info?.stage !== "cache_miss" || downloading) return;
              // Say so now. The first bytes can take a while.
              downloading = true;
              report(0);
            },
          ),
        );
        signal?.throwIfAborted();
        post({ type: "progress", stage: "session", fraction: 0 });
        return tagStage("model_session", ort.InferenceSession.create(bytes, SESSION_OPTIONS));
      })().catch((err) => {
        sessionPromise = null;
        throw err;
      });
    }

    const session = await sessionPromise;
    signal?.throwIfAborted();
    return { ort, session };
  }

  return {
    cancel(id) {
      if (activeJob && (id == null || activeJob.id === id)) {
        activeJob.controller.abort(Object.assign(new Error("Cancelled"), { name: "AbortError", code: "cancelled" }));
      }
    },
    async separate({ id, mixL, mixR, sampleRate = SCNET_SAMPLE_RATE, small = false, chunkSec }) {
      const controller = new AbortController();
      const { signal } = controller;
      activeJob = { id, controller };
      try {
        const { ort, session } = await ensureSession(small, signal);
        let first = true;
        const effectiveChunkSec = chunkSec ?? SCNET_DEFAULT_CHUNK_SEC;
        const result = await tagStage(
          "model_infer",
          separateTracks(
            mixL,
            mixR,
            async (specData, dims) => {
              let tensor = null;
              let outputs = null;
              try {
                tensor = new ort.Tensor("float32", specData, dims);
                outputs = await session.run({ spec: tensor });
                if (first) {
                  first = false;
                  post({ id, type: "progress", stage: "first_infer" });
                }
                const outKey = outputs.y ? "y" : Object.keys(outputs)[0];
                const outTensor = outputs[outKey];
                return new Float32Array(outTensor.data);
              } finally {
                if (outputs && typeof outputs === "object") {
                  for (const t of Object.values(outputs)) t?.dispose?.();
                }
                tensor?.dispose?.();
              }
            },
            {
              chunkSec: effectiveChunkSec,
              overlapRatio: SCNET_OVERLAP_RATIO,
              sampleRate,
              signal,
              onProgress: (fraction) => {
                post({ type: "progress", stage: "separate", fraction });
              },
            },
          ),
        );
        signal.throwIfAborted();
        return result;
      } finally {
        if (activeJob?.id === id) activeJob = null;
      }
    },
  };
}

if (typeof WorkerGlobalScope !== "undefined" && globalThis instanceof WorkerGlobalScope) {
  const base = new URL("./", import.meta.url).href;
  const runner = createMusicRunner({
    runtime: (small) => startRuntime(base, small),
    fetchAsset: fetchRemoveMusicAsset,
    post: (msg) => self.postMessage(msg),
  });

  self.onmessage = async ({ data }) => {
    if (!data || typeof data !== "object") return;
    if (data.type === "cancel") {
      runner.cancel(data.id);
      return;
    }
    if (data.type !== "separate") return;
    const { id } = data;
    try {
      const result = await runner.separate(data);
      const transfers = [
        result.voiceL.buffer,
        result.voiceR.buffer,
        result.musicL.buffer,
        result.musicR.buffer,
      ];
      self.postMessage({ id, type: "done", result }, transfers);
    } catch (error) {
      self.postMessage({ id, type: "error", failure: serializeWorkerError(error) });
    }
  };
}
