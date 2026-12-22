import { enhanceTiles, upscaleTiles } from "./upscale-tiles.js";
import { installDelivery } from "./delivery.js";

// Image Upscaler's weights come through verified delivery: the pinned mirror,
// then the original Hugging Face file as the last fallback.
const DELIVERED = { upscale: "realesr-general-x4v3" };

// The small model it falls back to. The package pins the same file in
// packages/tooldrawer/src/core/origin-models.json; a test compares the two.
export const UPSCALE_MODEL = {
  url: "https://huggingface.co/onnxmodelzoo/super-resolution-10/resolve/395472c4b6b92f788357237983d83fd913cfe7e3/super-resolution-10.onnx",
  bytes: 240078,
  integrity: "sha256-hfNv+IzFBKJK9eBgIUi8VqiqCaWOyowNonVvPoGGA14=",
};

// The worker program for upscale. models is the loaded manifest, or null.
export function compactScript(type, models) {
  const key = DELIVERED[type], entry = key && models?.[key];
  // Upscale passes its two tile functions to the worker.
  const tiles = key ? `, ${enhanceTiles.toString()}, ${upscaleTiles.toString()}` : "";
  // What a cached or directly fetched copy must match: its size, SHA-256 and integrity.
  const pins = { [UPSCALE_MODEL.url.split("/").pop()]: { bytes: UPSCALE_MODEL.bytes, integrity: UPSCALE_MODEL.integrity,
    sha256: Array.from(atob(UPSCALE_MODEL.integrity.slice(7)), (c) => c.charCodeAt(0).toString(16).padStart(2, "0")).join("") } };
  if (!entry) return tiles ? `(${compactWorker.toString()})(null, ${JSON.stringify(pins)}${tiles});` : "(" + compactWorker.toString() + ")()";
  const lock = JSON.stringify({ [key]: entry }), names = JSON.stringify(Object.keys(entry.files));
  for (const [name, file] of Object.entries(entry.files)) {
    const raw = String.fromCharCode(...file.sha256.match(/../g).map((h) => parseInt(h, 16)));
    pins[name] = { bytes: file.bytes, sha256: file.sha256, integrity: "sha256-" + btoa(raw) };
  }
  // Delivery hashes every block, so it needs a secure context.
  return `const delivered = self.crypto?.subtle ? ${names} : null;
    if (delivered) (${installDelivery.toString()})(${lock}, self, self.tdDelivery = {});
    (${compactWorker.toString()})(delivered, ${JSON.stringify(pins)}${tiles});`;
}

// Serialized into a fresh worker by infer(). No file or document data goes in a URL.
// A worker serves one model. It keeps the session for later jobs of its tool,
// and a prepare message loads only weights already in Cache Storage.
// delivered lists the files that installDelivery serves for this worker.
// pins maps a file to { bytes, sha256, integrity }.
// The two tile functions are the compact 4x model (enhanceTiles) and the small
// 2016 model it falls back to (upscaleTiles).
export function compactWorker(delivered, pins, enhanceTiles, upscaleTiles) {
  // The runtime, the compact model and the small fallback session.
  let loaded, runtime, fallback;
  const noted = new Set();
  const recovered = (stage, error, code) => {
    try {
      if (error?.name === "QuotaExceededError") code = "quota_exceeded";
      if (noted.has(stage + code)) return;
      noted.add(stage + code);
      self.postMessage({ recovered: { stage, code, name: typeof error?.name === "string" ? error.name.slice(0, 40) : "Error" } });
    } catch {}
  };
  self.onmessage = async ({ data }) => {
    if (!data) return;
    const { type, input, prepare } = data;
    const tell = (status, fraction) => self.postMessage({ status, fraction });
    // Where a failure happened, for telemetry. ERROR_STAGES values only.
    let stage = "model_fetch";
    try {
      if (type !== "upscale") throw Error("Unsupported model request.");
      const specs = {
        upscale: [
          "vlad-grig/realesr-general-x4v3-onnx",
          "0e95d93e454cf6b5de9bdf5a1c9e7ec340d38231",
          "onnx/model.onnx",
        ],
        // The fallback when the compact model cannot load, and the quick model
        // for large images on the CPU.
        quick: [
          "onnxmodelzoo/super-resolution-10",
          "395472c4b6b92f788357237983d83fd913cfe7e3",
          "super-resolution-10.onnx",
        ],
      };
      const spec = specs.upscale;
      const [repo, , path] = spec;
      // Whether every model file came from Cache Storage, for load telemetry.
      let fetched = false;
      // at: the [repo, revision] to fetch from; the quick model has its own.
      async function asset(file, at = spec) {
        const url = "https://huggingface.co/" + at[0] + "/resolve/" + at[1] + "/" + file;
        const pin = pins?.[file];
        let cache;
        try {
          cache = await caches.open("tooldrawer-compact-v1");
        } catch (e) {
          recovered("model_cache", e, "cache_unavailable");
        }
        try {
          const hit = cache && await cache.match(url);
          if (hit && !pin) return hit;
          if (hit) {
            // A pinned file must match its manifest entry. Drop a damaged copy.
            const bytes = new Uint8Array(await hit.arrayBuffer());
            const whole = hit.ok && bytes.length === pin.bytes;
            let ok = whole;
            if (ok && self.crypto?.subtle) {
              const hash = new Uint8Array(await self.crypto.subtle.digest("SHA-256", bytes));
              ok = Array.from(hash, (b) => b.toString(16).padStart(2, "0")).join("") === pin.sha256;
            }
            if (ok) return new Response(bytes);
            recovered("model_verify", null, whole ? "hash_mismatch" : "size_mismatch");
            await cache.delete(url);
          }
        } catch (e) {
          recovered("model_cache", e, "cache_unavailable");
        }
        if (prepare) throw Object.assign(Error("Not cached"), { code: "cancelled" });
        fetched = true;
        // Delivery intercepts the library-style main URL and returns verified
        // bytes. The cache keeps the pinned URL.
        const served = at === spec && delivered?.includes(file);
        const source = served ? "https://huggingface.co/" + repo + "/resolve/main/" + file : url;
        // Without delivery, the browser checks a pinned file's integrity itself.
        const get = () => fetch(source, pin && !served ? { credentials: "omit", integrity: pin.integrity } : { credentials: "omit" });
        let response = await get().catch((e) => { if (served) throw e; });
        // Delivery already tried its other hosts. A file with one host is tried once more after a brief failure.
        if (!served && !(response?.status < 500)) {
          await new Promise((resolve) => setTimeout(resolve, 500));
          response = await get();
        }
        if (!response.ok) throw Object.assign(Error("Download unavailable. Check your connection and try again."), { status: response.status });
        const bytes = await response.arrayBuffer();
        if (pin && bytes.byteLength !== pin.bytes) throw Error("Download incomplete. Check your connection and try again.");
        if (cache)
          try {
            await cache.put(url, new Response(bytes));
          } catch (e) {
            recovered("model_cache", e, "cache_unavailable");
          }
        return new Response(bytes);
      }
      // The page decides whether this device may use the GPU (inference.js
      // upscaleBackend). The WebGPU build of the runtime also runs WASM.
      const gpu = !!(prepare ? data.gpu : input?.gpu), quick = !!input?.quick;
      const library = gpu ? "ort.webgpu.min.mjs" : "ort.wasm.min.mjs";
      runtime ??= (async () => {
        const dist = "onnxruntime-web@1.23.2/dist/";
        let base = "https://cdn.jsdelivr.net/npm/" + dist, ort;
        try {
          ort = await import(base + library);
        } catch {
          // Take the module and its WASM from the same backup host.
          base = "https://fastly.jsdelivr.net/npm/" + dist;
          ort = await import(base + library);
        }
        ort.env.wasm.wasmPaths = base;
        // Threads need a cross-origin isolated page. The site sends no such
        // headers today, so production runs one thread.
        ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) >> 1)) : 1;
        return ort;
      })();
      runtime.catch(() => (runtime = null));
      const session = async (file, pin, providers) => {
        const ort = await runtime, graph = new Uint8Array(await (await asset(file, pin)).arrayBuffer());
        stage = "model_session";
        const made = await ort.InferenceSession.create(graph, { executionProviders: providers });
        stage = "model_fetch";
        return made;
      };
      // The small 2016 model: the fallback, and the quick model for large
      // images on the CPU.
      const small = () => (fallback ??= session(specs.quick[2], specs.quick, ["wasm"]).catch((e) => {
        fallback = null;
        throw e;
      }));
      // The compact model on the GPU, then on the CPU. If neither starts,
      // the small model takes its place and the reason goes back to the page.
      // The GPU runs the fp16 file: ten times faster there than fp32, and the
      // same result to within 2 levels (docs/model-benchmarks.md).
      const main = () => (loaded ??= (async () => {
        let gpuFailed = false;
        if (gpu)
          try {
            return { session: await session(path.replace(".onnx", "_fp16.onnx"), spec, ["webgpu"]), backend: "webgpu" };
          } catch {
            gpuFailed = true;
          }
        try {
          return { session: await session(path, spec, ["wasm"]), backend: "wasm", gpuFailed };
        } catch (e) {
          if (prepare) throw e;
          return { session: await small(), backend: "wasm", gpuFailed, small: true, fallback: true };
        }
      })().catch((e) => {
        loaded = null;
        throw e;
      }));
      if (prepare) {
        await main();
        self.postMessage({ prepare: true, loaded: true });
        return;
      }
      // A warm worker reports nothing about loading.
      const cold = quick ? !fallback : !loaded;
      if (cold) tell("Loading the local model…");
      // Wait for a preparation in progress. If it found no cached weights, load normally.
      let model = quick ? { session: await small(), backend: "wasm", small: true }
        : (loaded && (await loaded.catch(() => null))) || (await main());
      const net = self.tdDelivery;
      if (cold) self.postMessage({ loaded: true, cache: !fetched,
        ...(net?.mirror_fallback && { fallback_reason: net.fallback_reason || "other" }) });
      stage = "model_infer";
      const ort = await runtime;
      const run = (m) => (m.small ? upscaleTiles : enhanceTiles)(input, ort, m.session, (tile, total) =>
        tell("Enlarging · " + tile + " of " + total, (tile - 1) / total));
      let pixels, gpuFailed = model.gpuFailed;
      try {
        pixels = await run(model);
      } catch (e) {
        // A GPU that fails mid-run (lost device, out of memory): once more on the CPU.
        if (model.backend !== "webgpu") throw e;
        gpuFailed = true;
        model = { session: await session(path, spec, ["wasm"]), backend: "wasm", gpuFailed };
        loaded = Promise.resolve(model);
        pixels = await run(model);
      }
      const result = { pixels, model: model.small ? "quick" : "enhance", backend: model.backend,
        ...(gpuFailed && { gpuFailed }), ...(model.fallback && !quick && { fallback: true }) };
      self.postMessage({ result }, [pixels.buffer]);
    } catch (e) {
      const error = e?.message || "Could not finish this job. Try again.";
      const errorCode = typeof e?.code === "string" ? e.code : undefined;
      if (prepare) {
        if (errorCode !== "cancelled")
          self.postMessage({ prepare: true, error, errorName: e?.name, errorStage: stage, errorStatus: e?.status, errorCode });
      } else {
        self.postMessage({ error, errorName: e?.name, errorStage: stage, errorStatus: e?.status, errorCode });
      }
    }
  };
}
