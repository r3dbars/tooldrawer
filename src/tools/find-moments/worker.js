// Browser Web Worker for Find Video Moments (TinyCLIP ViT-40M-32).
// Bundled to /edit-video-runtime/moments-worker.js beside ONNX Runtime Web files.
// No default exports.
import { fetchFindMomentsAsset, FIND_MOMENTS_FILES, FIND_MOMENTS_ASSETS } from "./assets.js";
import { libraryName } from "../video-libraries.js";
import { describeFailure } from "../edit-video/failure.js";
import { averageEmbeddings, CLIP_SIZE, createClipTokenizer, l2Normalize, queryPrompts } from "./core.js";

// The npm package ships this same ESM bundle for its isolated local page.
export { loadVideoMetadata, scanFrames } from "./scan.js";

const SESSION_OPTIONS = {
  executionProviders: ["wasm"],
  graphOptimizationLevel: "all",
  logSeverityLevel: 3,
};

const FILE_BYTES = Object.fromEntries(FIND_MOMENTS_ASSETS.map((a) => [a.file, a.bytes]));
const TOTAL_BYTES = FIND_MOMENTS_ASSETS.reduce((sum, a) => sum + a.bytes, 0);

function threadCount() {
  if (!globalThis.crossOriginIsolated) return 1;
  return Math.min(4, globalThis.navigator?.hardwareConcurrency || 2);
}

async function startRuntime(base) {
  const ort = await import(base + libraryName("ort.wasm.min.mjs"));
  const numThreads = threadCount();
  const stem = base + "ort-wasm-simd-threaded";
  let mjs = libraryName(stem + ".mjs");
  if (numThreads > 1) {
    const response = await fetch(mjs);
    if (!response.ok) {
      throw Object.assign(new Error("Runtime download failed"), { status: response.status, code: "fetch_failed" });
    }
    mjs = URL.createObjectURL(new Blob([await response.text()], { type: "text/javascript" }));
  }
  Object.assign(ort.env.wasm, {
    numThreads,
    wasmPaths: { mjs, wasm: libraryName(stem + ".wasm") },
  });
  return ort;
}

export function serializeFailure(error, defaultStage) {
  const stage = error?.stage || defaultStage;
  return {
    message: error?.message ? String(error.message) : String(error),
    code: error?.code || (stage === "model_fetch" ? undefined : "inference_failed"),
    stage,
    ...(error?.status ? { status: error.status } : {}),
  };
}

// The files are here, so a failure now is not the download's. The runtime does fetch its
// own program while it starts, and a lost connection there still is.
const LOST = /failed to fetch|load failed|networkerror|fetching of the wasm/i;
function startFailure(error) {
  const failure = error instanceof Error ? error : new Error(String(error));
  failure.stage ??= LOST.test(failure.message) ? "model_fetch" : "model_session";
  if (failure.stage === "model_session") failure.code = describeFailure(failure).code;
  return failure;
}

export function createMomentsWorker({
  runtime = startRuntime,
  fetchAsset = fetchFindMomentsAsset,
  post = (msg, transfer) => self.postMessage(msg, transfer),
} = {}) {
  let ort = null;
  let session = null;
  let tokenizer = null;
  let hasAttentionMask = true;
  let dummyIdsTensor = null;
  let dummyMaskTensor = null;
  let dummyPixelsTensor = null;
  let embedDim = 512;

  function makeDummyTensors() {
    dummyIdsTensor = new ort.Tensor("int64", BigInt64Array.from([49406n, 320n, 49407n]), [1, 3]);
    dummyMaskTensor = new ort.Tensor("int64", BigInt64Array.from([1n, 1n, 1n]), [1, 3]);
    dummyPixelsTensor = new ort.Tensor("float32", new Float32Array(3 * CLIP_SIZE * CLIP_SIZE), [1, 3, CLIP_SIZE, CLIP_SIZE]);
  }

  function assertReady() {
    if (!session || !tokenizer || !ort) {
      throw Object.assign(new Error("Model is not initialized yet."), { code: "invalid_state", stage: "model_session" });
    }
  }

  async function init({ base } = {}) {
    if (session && tokenizer && ort) {
      return { ready: true, dim: embedDim };
    }
    const rawBase = base || new URL("./", import.meta.url).href;
    const resolvedBase = rawBase.endsWith("/") ? rawBase : rawBase + "/";

    const received = new Map();
    let downloading = false;
    let lastShown = -1;

    const reportDownload = () => {
      let sum = 0;
      for (const [file, share] of received) sum += share * (FILE_BYTES[file] || 0);
      const fraction = TOTAL_BYTES > 0 ? Math.min(1, sum / TOTAL_BYTES) : 0;
      if (fraction < 1 && fraction - lastShown < 0.005) return;
      lastShown = fraction;
      post({
        type: "progress",
        stage: "model_fetch",
        fraction,
        ...(downloading ? { transfer: { received: Math.round(sum), total: TOTAL_BYTES } } : {}),
      });
    };

    const note = (event) => {
      if (event?.stage !== "cache_miss" || downloading) return;
      // Say so now. The first bytes can take a while.
      downloading = true;
      lastShown = -1;
      reportDownload();
    };

    const [loadedOrt, modelBytes, tokenizerBytes] = await Promise.all([
      runtime(resolvedBase),
      fetchAsset(FIND_MOMENTS_FILES.model, undefined, (share) => {
        received.set(FIND_MOMENTS_FILES.model, share);
        reportDownload();
      }, note),
      fetchAsset(FIND_MOMENTS_FILES.tokenizer, undefined, (share) => {
        received.set(FIND_MOMENTS_FILES.tokenizer, share);
        reportDownload();
      }, note),
    ]);

    ort = loadedOrt;
    post({ type: "progress", stage: "model_session", fraction: 1 });

    try {
      const tokenizerJson = JSON.parse(new TextDecoder().decode(tokenizerBytes));
      tokenizer = createClipTokenizer(tokenizerJson);
      session = await ort.InferenceSession.create(modelBytes, SESSION_OPTIONS);
    } catch (error) {
      throw startFailure(error);
    }
    hasAttentionMask = session.inputNames.includes("attention_mask");
    makeDummyTensors();

    return { ready: true, dim: embedDim };
  }

  async function encodeFrames({ frames, count }) {
    assertReady();
    const batch = Math.floor(Number(count) || 0);
    if (!(batch > 0)) {
      return { embeddings: new Float32Array(0), count: 0, dim: embedDim };
    }
    const pixels = frames instanceof Float32Array ? frames : new Float32Array(frames);
    const expected = batch * 3 * CLIP_SIZE * CLIP_SIZE;
    if (pixels.length !== expected) {
      throw Object.assign(new Error(`Expected ${expected} floats for ${batch} frames, got ${pixels.length}`), {
        code: "invalid_input",
      });
    }

    const pixelTensor = new ort.Tensor("float32", pixels, [batch, 3, CLIP_SIZE, CLIP_SIZE]);
    const feeds = {
      pixel_values: pixelTensor,
      input_ids: dummyIdsTensor,
    };
    if (hasAttentionMask) feeds.attention_mask = dummyMaskTensor;

    let outputs;
    try {
      outputs = await session.run(feeds, ["image_embeds"]);
      const raw = outputs.image_embeds.data;
      const dim = raw.length / batch;
      embedDim = dim;

      const embeddings = new Float32Array(batch * dim);
      for (let i = 0; i < batch; i++) {
        const norm = l2Normalize(raw.subarray(i * dim, (i + 1) * dim));
        embeddings.set(norm, i * dim);
      }
      return {
        result: { embeddings, count: batch, dim },
        transfer: [embeddings.buffer],
      };
    } finally {
      pixelTensor.dispose?.();
      outputs?.image_embeds?.dispose?.();
    }
  }

  async function encodeText({ queries }) {
    assertReady();
    const list = Array.isArray(queries) ? queries : [];
    if (!list.length) {
      return { embeddings: new Float32Array(0), count: 0, dim: embedDim };
    }

    const promptGroups = list.map((q) => {
      const prompts = queryPrompts(q);
      return prompts.length ? prompts : [""];
    });
    const flatPrompts = promptGroups.flat();
    const totalPrompts = flatPrompts.length;
    const maxLen = tokenizer.maxLen;

    const ids = new BigInt64Array(totalPrompts * maxLen);
    const mask = new BigInt64Array(totalPrompts * maxLen);
    for (let i = 0; i < totalPrompts; i++) {
      const encoded = tokenizer.encode(flatPrompts[i]);
      ids.set(encoded.inputIds, i * maxLen);
      mask.set(encoded.attentionMask, i * maxLen);
    }

    const idsTensor = new ort.Tensor("int64", ids, [totalPrompts, maxLen]);
    const maskTensor = hasAttentionMask ? new ort.Tensor("int64", mask, [totalPrompts, maxLen]) : null;
    const feeds = {
      pixel_values: dummyPixelsTensor,
      input_ids: idsTensor,
    };
    if (maskTensor) {
      feeds.attention_mask = maskTensor;
    }

    let outputs;
    try {
      outputs = await session.run(feeds, ["text_embeds"]);
      const raw = outputs.text_embeds.data;
      const dim = raw.length / totalPrompts;
      embedDim = dim;

      const embeddings = new Float32Array(list.length * dim);
      let offset = 0;
      for (let q = 0; q < list.length; q++) {
        const groupLen = promptGroups[q].length;
        const vecs = [];
        for (let k = 0; k < groupLen; k++) {
          const idx = offset + k;
          vecs.push(l2Normalize(raw.subarray(idx * dim, (idx + 1) * dim)));
        }
        offset += groupLen;
        embeddings.set(averageEmbeddings(vecs), q * dim);
      }

      return {
        result: { embeddings, count: list.length, dim },
        transfer: [embeddings.buffer],
      };
    } finally {
      idsTensor.dispose?.();
      maskTensor?.dispose?.();
      outputs?.text_embeds?.dispose?.();
    }
  }

  async function encodeImage({ pixels }) {
    assertReady();
    const arr = pixels instanceof Float32Array ? pixels : new Float32Array(pixels);
    const expected = 3 * CLIP_SIZE * CLIP_SIZE;
    if (arr.length !== expected) {
      throw Object.assign(new Error(`Expected ${expected} floats for reference image, got ${arr.length}`), {
        code: "invalid_input",
      });
    }

    const pixelTensor = new ort.Tensor("float32", arr, [1, 3, CLIP_SIZE, CLIP_SIZE]);
    const feeds = {
      pixel_values: pixelTensor,
      input_ids: dummyIdsTensor,
    };
    if (hasAttentionMask) feeds.attention_mask = dummyMaskTensor;

    let outputs;
    try {
      outputs = await session.run(feeds, ["image_embeds"]);
      const embedding = l2Normalize(outputs.image_embeds.data);
      embedDim = embedding.length;

      return {
        result: { embedding, dim: embedDim },
        transfer: [embedding.buffer],
      };
    } finally {
      pixelTensor.dispose?.();
      outputs?.image_embeds?.dispose?.();
    }
  }

  const handlers = { init, encodeFrames, encodeText, encodeImage };

  return async function handle(request) {
    const handler = handlers[request?.type];
    if (!handler) {
      throw Object.assign(new Error(`Unknown worker request: ${String(request?.type)}`), { code: "invalid_input" });
    }
    return handler(request);
  };
}

if (typeof WorkerGlobalScope !== "undefined" && globalThis instanceof WorkerGlobalScope) {
  const handle = createMomentsWorker();
  let queue = Promise.resolve();
  self.onmessage = ({ data }) => {
    const { id, ...request } = data || {};
    queue = queue.then(async () => {
      try {
        const out = await handle(request);
        if (out && out.transfer) {
          self.postMessage({ id, result: out.result }, out.transfer);
        } else {
          self.postMessage({ id, result: out });
        }
      } catch (error) {
        self.postMessage({ id, failure: serializeFailure(error, request?.type === "init" ? "model_fetch" : "model_infer") });
      }
    });
  };
}
