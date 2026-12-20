const MODEL_URL =
  "https://huggingface.co/onnx-community/depth-anything-v2-small/resolve/4472b7362082ad9968fee890ca0f1e5aca36b93d/onnx/model_quantized.onnx";
const MODEL_SHA256 = "fcf51f1b230362b28690bb9d1809bf0431f29cad20534e3f589bd7285547f20d";
const MODEL_BYTES = 27258801;
const MAX_SIDE = 448;
export const depthConfig = { url: MODEL_URL, sha256: MODEL_SHA256, bytes: MODEL_BYTES };

// Self-contained worker serialized via toString(): no imports or outer references.
function depthWorker() {
  let session, loading, step, ran = false;
  const cdn = "https://cdn.jsdelivr.net/npm/";
  const mark = (stage, extra) => self.postMessage({ load: stage, ...extra });

  async function verified(url, sha256, expectedBytes, cachedOnly) {
    let cache;
    step = "model_cache";
    try {
      cache = await caches.open("tooldrawer-compact-v1");
    } catch {}
    const found = await cache?.match(url).catch(() => null);
    if (!found && cachedOnly) throw Error("Not cached");
    mark("start");
    mark(found ? "cache_hit" : "cache_miss");
    step = "model_fetch";
    if (!found) mark("fetch_start");
    const response = found || (await fetch(url, { credentials: "omit" }));
    if (!response.ok) throw Object.assign(Error("Model unavailable. Check your connection and retry."), { status: response.status });
    const bytes = new Uint8Array(await response.arrayBuffer());
    mark("fetch_done", { bytes_mb: Math.ceil(bytes.byteLength / 1e6) });
    step = "model_verify";
    if (expectedBytes && bytes.byteLength !== expectedBytes) {
      await cache?.delete(url).catch(() => {});
      throw Object.assign(Error("Incomplete model download. Try again."), { code: "size_mismatch" });
    }
    if (self.crypto?.subtle) {
      const digest = await crypto.subtle.digest("SHA-256", bytes);
      const hex = Array.from(new Uint8Array(digest), (v) => v.toString(16).padStart(2, "0")).join("");
      if (hex !== sha256) {
        await cache?.delete(url).catch(() => {});
        throw Object.assign(Error("Incomplete model download. Try again."), { code: "hash_mismatch" });
      }
    }
    mark("verify_done");
    if (cache && !found) await cache.put(url, new Response(bytes)).catch(() => {});
    step = "model_session";
    return bytes;
  }

  async function ensure(cfg, cachedOnly) {
    if (session) return session;
    const bytes = await verified(cfg.url, cfg.sha256, cfg.bytes, cachedOnly);
    const base = cdn + "onnxruntime-web@1.23.2/dist/";
    const ort = await import(base + "ort.wasm.min.mjs");
    ort.env.wasm.wasmPaths = base;
    ort.env.wasm.numThreads = 1;
    const s = await ort.InferenceSession.create(bytes, { executionProviders: ["wasm"] });
    mark("session_created");
    session = { ort, s };
    return session;
  }

  self.onmessage = async ({ data }) => {
    try {
      if (!session) {
        loading ||= ensure(data.cfg, !!data.prepare).catch((e) => {
          loading = null;
          throw e;
        });
        await loading;
        mark("ready");
      }
      if (data.prepare) return self.postMessage({ ready: true });
      step = "model_infer";
      const { ort, s } = session;
      const { width, height, pixels } = data;
      const n = width * height;
      const mean = [0.485, 0.456, 0.406];
      const std = [0.229, 0.224, 0.225];
      const tensor = new Float32Array(3 * n);
      for (let i = 0; i < n; i++) {
        const p = i * 4;
        tensor[i] = (pixels[p] / 255 - mean[0]) / std[0];
        tensor[n + i] = (pixels[p + 1] / 255 - mean[1]) / std[1];
        tensor[2 * n + i] = (pixels[p + 2] / 255 - mean[2]) / std[2];
      }
      const out = await s.run({ pixel_values: new ort.Tensor("float32", tensor, [1, 3, height, width]) });
      const depth = out.predicted_depth;
      const [_, dh, dw] = depth.dims;
      const values = new Float32Array(depth.data);
      if (!ran) {
        ran = true;
        mark("first_output");
      }
      self.postMessage({ width: dw, height: dh, values }, [values.buffer]);
    } catch (error) {
      if (!(data.prepare && error?.message === "Not cached")) {
        self.postMessage({
          fail: {
            stage: step || "model_infer",
            name: error?.name || "Error",
            message: error?.message || String(error),
            status: error?.status,
            code: error?.code,
          },
        });
      }
      self.postMessage({ error: error?.message || String(error) });
    }
  };
}

export function createDepthWorker() {
  const url = URL.createObjectURL(new Blob(["(" + depthWorker.toString() + ")()"], { type: "text/javascript" }));
  try {
    return new Worker(url, { type: "module" });
  } finally {
    URL.revokeObjectURL(url);
  }
}

// Compute robust [0..255] depth bytes (255 = nearest, 0 = farthest) and spread metric.
export function normalizeDepth(values) {
  const n = values.length;
  if (!n) return { bytes: new Uint8Array(0), spread: 0 };
  const stride = Math.max(1, Math.floor(n / 4096));
  const sample = [];
  for (let i = 0; i < n; i += stride) {
    const v = values[i];
    if (Number.isFinite(v)) sample.push(v);
  }
  if (!sample.length) return { bytes: new Uint8Array(n), spread: 0 };
  sample.sort((a, b) => a - b);
  const lo = sample[Math.floor(sample.length * 0.015)];
  const hi = sample[Math.min(sample.length - 1, Math.floor(sample.length * 0.985))];
  const span = hi - lo;
  const bytes = new Uint8Array(n);
  if (!(span > 1e-6)) return { bytes, spread: 0 };
  for (let i = 0; i < n; i++) {
    bytes[i] = Math.round(Math.max(0, Math.min(1, (values[i] - lo) / span)) * 255);
  }
  return { bytes, spread: span };
}

function fit14(w, h) {
  const scale = Math.min(1, MAX_SIDE / Math.max(w, h));
  const snap = (v) => Math.max(140, Math.min(MAX_SIDE, Math.round((v * scale) / 14) * 14));
  return [snap(w), snap(h)];
}

export function depthInput(photoCanvas) {
  const [inW, inH] = fit14(photoCanvas.width, photoCanvas.height);
  const small = document.createElement("canvas");
  small.width = inW;
  small.height = inH;
  const sg = small.getContext("2d", { willReadFrequently: true });
  sg.imageSmoothingQuality = "high";
  sg.drawImage(photoCanvas, 0, 0, inW, inH);
  const pixels = new Uint8ClampedArray(sg.getImageData(0, 0, inW, inH).data);
  small.width = small.height = 0;
  return { width: inW, height: inH, pixels, cfg: depthConfig };
}

// Upsample depth map to display dimensions and compute a gently smoothed copy
// for the 3D mesh so surfaces stay silky without jagged stairstepping.
export function upsampleDepth(bytes, dw, dh, outW, outH) {
  const c = document.createElement("canvas");
  c.width = dw;
  c.height = dh;
  const g = c.getContext("2d");
  const img = g.createImageData(dw, dh);
  for (let i = 0; i < bytes.length; i++) {
    const v = bytes[i];
    const p = i * 4;
    img.data[p] = v;
    img.data[p + 1] = v;
    img.data[p + 2] = v;
    img.data[p + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  const out = document.createElement("canvas");
  out.width = outW;
  out.height = outH;
  const og = out.getContext("2d", { willReadFrequently: true });
  og.imageSmoothingEnabled = true;
  og.imageSmoothingQuality = "high";
  og.drawImage(c, 0, 0, outW, outH);
  c.width = c.height = 0;
  const data = og.getImageData(0, 0, outW, outH).data;
  const map = new Uint8Array(outW * outH);
  for (let i = 0; i < map.length; i++) map[i] = data[i * 4];
  return { canvas: out, map };
}
