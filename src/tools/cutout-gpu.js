// The Background Remover on WebGPU, for computers whose browser has a real GPU
// adapter. Same pinned download and same steps as the CPU pipeline in
// inference.js, without its image-file round trips: pixels go in and pixels
// come out. Phones, Linux, low memory and data saver stay on the CPU
// (cpuPolicyReason), and any GPU failure sends the photo there too.
import { cachedModel } from "./cached-model.js";
import { cutoutHoles, fillHoles, secondInput, secondMask } from "./cutout-holes.js";
import { decodeKokoroCompact } from "./kokoro-compact.js";
import { floatCutout } from "./cutout-float.js";
import { installDelivery } from "./delivery.js";
import { cpuPolicyReason, noteBackend, requestAdapterOnce, softwareAdapter } from "../telemetry/capabilities.js";

// The ONNX Runtime build that the pinned Transformers.js on the CPU path uses.
const RUNTIME = "onnxruntime-web@1.31.0-dev.20260914-8d85527a0";
// The second model's manifest key: it checks holes inside the subject (cutout-holes.js).
export const SECOND = "IS-Net";
const KEY = "ormbg-ONNX", WEIGHTS = "onnx/model_quantized.onnx";

let choice, broken = false;
// Which worker removes backgrounds on this page: "cutout" (CPU), or
// "cutout-gpu" / "cutout-gpu32" with 16-bit or 32-bit weights. Decided once,
// except on a slow network or with data saver: those can end, so ask again.
export function cutoutRunner(tool) {
  if (choice) return choice;
  const chosen = (type, cpu_reason) => {
    noteBackend({ tool, model_id: "segment", backend: cpu_reason ? "wasm" : "webgpu", cpu_reason });
    return type;
  };
  // Chat panels run in frames nobody has tried this in yet.
  if (typeof __SITE_BUILD__ === "undefined") return choice = Promise.resolve(chosen("cutout", "cpu_only"));
  const n = navigator, policy = cpuPolicyReason(n);
  if (policy === "slow_net" || policy === "save_data") return Promise.resolve(chosen("cutout", policy));
  return choice = (async () => {
    if (policy || !n.gpu) return chosen("cutout", policy || "no_webgpu");
    try {
      const { adapter } = await requestAdapterOnce(n.gpu, { tool, model_id: "segment" });
      if (!adapter || softwareAdapter(adapter)) return chosen("cutout", "no_adapter");
      return chosen(adapter.features.has("shader-f16") ? "cutout-gpu" : "cutout-gpu32");
    } catch {
      return chosen("cutout", "no_adapter");
    }
  })().then(type => broken ? "cutout" : type);
}
// A GPU that failed once is not tried again until the next visit.
export function gpuCutoutFailed(tool) {
  if (broken) return;
  broken = true;
  choice = Promise.resolve("cutout");
  noteBackend({ tool, model_id: "segment", backend: "wasm", cpu_reason: "gpu_failed" });
}

// The worker program. `half` picks 16-bit weights.
// `finish` is the source of finishScript() in last-steps.js.
export function cutoutGpuScript(models, half, finish = "() => {}") {
  const { repo, files } = models[KEY], { sha256, bytes } = files[WEIGHTS];
  const file = {
    // The key the CPU pipeline saves this file under, so both share one copy.
    url: "https://huggingface.co/" + (repo || "onnx-community/" + KEY) + "/resolve/main/" + WEIGHTS,
    integrity: "sha256-" + btoa(String.fromCharCode(...sha256.match(/../g).map(x => parseInt(x, 16)))),
    bytes, half, runtime: RUNTIME,
  };
  const isnet = models[SECOND], lock = { [KEY]: models[KEY], ...(isnet && { [SECOND]: isnet }) };
  const decode = isnet ? `, undefined, ${decodeKokoroCompact.toString()}` : "";
  const graph = isnet?.files["onnx/model.onnx"];
  const second = isnet ? `{ url: ${JSON.stringify("https://huggingface.co/" + isnet.repo + "/resolve/main/onnx/model.onnx")},
      sha256: ${JSON.stringify(graph.sha256)}, decoded: ${JSON.stringify(graph.compact?.decoded)}, cutoutHoles: ${cutoutHoles.toString()},
      secondInput: ${secondInput.toString()}, secondMask: ${secondMask.toString()}, fillHoles: ${fillHoles.toString()} }` : "null";
  return `(${installDelivery.toString()})(${JSON.stringify(lock)}, self, self.tdDelivery = {}${decode}).onBytes = (name, received, total, unpacking) => {
      self.tdMeasured = true;
      self.postMessage({ status: name === ${JSON.stringify(WEIGHTS)} ? "Downloading model…" : "Double-checking with a second model…", transfer: { received, total, unpacking } });
    };
    (${cutoutGpu.toString()})(${JSON.stringify(file)}, ${cachedModel.toString()}, ${floatCutout.toString()}, ${second}, ${finish});`;
}

// Serialized: no imports or outside variables. Speaks the same messages as
// inference() in inference.js. A job's input is an ImageBitmap, and so is its result.
export function cutoutGpu(file, loadCached, toFloat, second, finish) {
  const SIDE = 1024, AREA = SIDE * SIDE;
  let loading, ready = false, session, runtimeReady, checker;
  // Where a failure happened, for telemetry. ERROR_STAGES values only.
  let stage = "model_fetch";
  const coded = (message, code) => Object.assign(Error(message), { code });
  const dropSession = async () => {
    const held = session;
    session = undefined;
    try { await held?.release?.(); } catch {}
  };

  async function download() {
    const response = await fetch(file.url), reader = response.body.getReader(), bytes = new Uint8Array(file.bytes);
    for (let at = 0, shown = 0; ;) {
      const { done, value } = await reader.read();
      if (done) return bytes.subarray(0, at);
      bytes.set(value, at);
      at += value.length;
      const mb = Math.ceil(at / 1e6);
      if (!self.tdMeasured && mb !== shown) self.postMessage({ status: "Downloading model · " + (shown = mb) + " MB" });
    }
  }

  // Whether WebAssembly here can wait for the GPU by itself (JSPI). The runtime
  // has a build for that with the same math, 3.1 MB to download instead of 5.5,
  // which also starts sooner. It needs the newer exceptions too: this is the
  // runtime's own check for both, which its later versions do for us.
  function canPause() {
    return "Suspending" in WebAssembly && typeof WebAssembly.promising === "function" && WebAssembly.validate(new Uint8Array(
      [0, 97, 115, 109, 1, 0, 0, 0, 1, 4, 1, 96, 0, 0, 3, 2, 1, 0, 10, 10, 1, 8, 1, 1, 105, 31, 64, 0, 11, 11]));
  }

  async function load() {
    stage = "model_fetch";
    // The runtime and the weights come from different hosts. Fetch both at once.
    const runtime = (async () => {
      const [module, wasm] = canPause() ? ["ort.jspi.min.mjs", "jspi"] : ["ort.webgpu.min.mjs", "asyncify"];
      let base = "https://cdn.jsdelivr.net/npm/" + file.runtime + "/dist/", ort;
      try {
        ort = await import(base + module);
      } catch {
        // Take the module and its WASM from the same backup host.
        base = "https://fastly.jsdelivr.net/npm/" + file.runtime + "/dist/";
        ort = await import(base + module);
      }
      ort.env.wasm.wasmPaths = base;
      // The GPU does the work. More threads only take longer to start.
      ort.env.wasm.numThreads = 1;
      ort.env.logLevel = "error";
      // On a first visit, get the WASM while the weights download. The runtime
      // asks for the same URL later and finds it in the browser's cache.
      fetch(base + "ort-wasm-simd-threaded." + wasm + ".wasm").then(r => r.arrayBuffer()).catch(() => {});
      return ort;
    })();
    runtime.catch(() => {});
    const saved = await loadCached(file.url, file.integrity, file.bytes, undefined, download, "transformers-cache",
      ({ kind, stage, err }) => { if (kind === "error") self.postMessage({ recovered: { stage, name: err.name, code: err.code } }); });
    // Only a failed weights download is a model_fetch: the CPU path needs the
    // same file. It can still help a browser that cannot run this runtime.
    stage = "model_session";
    const ort = runtimeReady = await runtime;
    const { model, files } = toFloat(saved, file.half);
    // The default cache keeps every buffer a photo used until the worker ends.
    // This one frees them after each photo, which halves what waiting holds.
    session = await ort.InferenceSession.create(model,
      { executionProviders: [{ name: "webgpu", storageBufferCacheMode: "lazyRelease" }], externalData: files });
    const device = await ort.env.webgpu.device, kinds = ["validation", "out-of-memory", "internal"];
    // A call can wait forever on a GPU that is gone, for example after a driver restart.
    const gone = device.lost.then(() => { throw coded("GPU device lost", "webgpu_device_lost"); });
    gone.catch(() => {});
    const run = async pixels => {
      // The runtime can miss a GPU error, such as too little memory, and answer
      // with zeros. Collect every error this run causes.
      for (const kind of kinds) device.pushErrorScope(kind);
      let pending = kinds.length;
      const input = new ort.Tensor("float32", pixels, [1, 3, SIDE, SIDE]);
      let alphas;
      try {
        ({ alphas } = await Promise.race([session.run({ pixel_values: input }), gone]));
        const answer = await Promise.race([alphas.getData(), gone]);
        const errors = await Promise.race([Promise.all(kinds.map(() => {
          pending--;
          return device.popErrorScope();
        })), gone]);
        const error = errors.find(Boolean);
        if (error) throw coded(error.message || "The GPU reported an error", errors[1] ? "webgpu_oom" : "webgpu_validation");
        return answer;
      } finally {
        alphas?.dispose?.();
        input.dispose();
        while (pending > 0) {
          pending--;
          try { await device.popErrorScope(); } catch {}
        }
      }
    };
    try {
      await selfCheck(run);
    } catch (error) {
      await dropSession();
      throw error;
    }
    return run;
  }

  // Some GPU drivers return wrong numbers without an error. Before any photo,
  // cut out a drawn figure whose shape is known. This run also compiles the
  // shaders, so the first photo does not wait for them.
  async function selfCheck(run) {
    const pixels = new Float32Array(3 * AREA), inside = new Uint8Array(AREA);
    for (let i = 0; i < AREA; i++) {
      const x = i % SIDE, y = Math.floor(i / SIDE);
      const head = Math.hypot(x - 512, y - 330) < 150, body = Math.hypot((x - 512) / 330, (y - 930) / 400) < 1;
      const wall = 0.92 - y / SIDE * 0.12, color = head ? [0.78, 0.56, 0.44] : body ? [0.12, 0.25, 0.5] : [wall, wall, wall];
      inside[i] = head || body ? 1 : 0;
      for (let c = 0; c < 3; c++) pixels[c * AREA + i] = color[c];
    }
    const alphas = await run(pixels);
    let wrong = 0;
    for (let i = 0; i < AREA; i++) wrong += Math.abs(alphas[i] - inside[i]);
    // Not a number fails too.
    if (!(wrong / AREA < 0.05)) throw coded("The GPU gave a wrong result", "webgpu_validation");
  }

  // The second model's file, checked on every read. Its saved copy can be the
  // original or the decoded compact one, which a header marks, as on the CPU path.
  async function secondGraph() {
    const mark = "x-tooldrawer-decoded";
    let cache;
    try {
      cache = await caches.open("transformers-cache");
      // A CPU worker can replace a bad copy during the hash check.
      // Reread once on damage. A verified download replaces the key.
      for (let attempt = 0; attempt < 2; attempt++) {
        const hit = await cache.match(second.url);
        if (!hit) break;
        const bytes = new Uint8Array(await hit.arrayBuffer());
        const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
        if (Array.from(hash, b => b.toString(16).padStart(2, "0")).join("") === (hit.headers.has(mark) ? second.decoded : second.sha256)) return bytes;
        if (!attempt) self.postMessage({ recovered: { stage: "model_verify", name: "Error", code: "hash_mismatch" } });
      }
    } catch (error) {
      self.postMessage({ recovered: { stage: "model_cache", name: typeof error?.name === "string" ? error.name.slice(0, 40) : "Error", code: "cache_unavailable" } });
    }
    // Delivery verifies what it downloads.
    const response = await fetch(second.url);
    if (!response.ok) throw coded("Model download failed", "fetch_failed");
    const bytes = new Uint8Array(await response.arrayBuffer()), decoded = response.headers.get(mark);
    await cache?.put(second.url, new Response(bytes, { headers: decoded ? { [mark]: decoded } : {} })).catch(() => {});
    return bytes;
  }
  // A second opinion on holes inside the subject (cutout-holes.js), as in the
  // CPU pipeline and with the same math: this model runs on the CPU. Only a
  // photo with such holes loads it. Any failure keeps the first mask as it is.
  async function check(mask, pixels) {
    const holes = second.cutoutHoles(mask, SIDE, SIDE);
    if (!holes.length) return {};
    let filled = 0;
    try {
      self.postMessage({ status: "Double-checking with a second model…" });
      const fresh = !checker;
      if (fresh) self.postMessage({ second: "start" });
      const session = await (checker ??= (async () => {
        self.onlyCachedModels = false;
        return runtimeReady.InferenceSession.create(await secondGraph(), { executionProviders: ["wasm"] });
      })().catch(e => {
        checker = null;
        self.postMessage({ second: "failed", errorName: e?.name });
        throw e;
      }));
      if (fresh) self.postMessage({ second: "ready", compact: self.tdDelivery?.compact === "used" });
      const input = new runtimeReady.Tensor("float32", second.secondInput(pixels), [1, 3, SIDE, SIDE]);
      let answers;
      try {
        answers = await session.run({ [session.inputNames[0]]: input });
        filled = second.fillHoles(mask, second.secondMask(answers[session.outputNames[0]].data, AREA), holes, SIDE);
      } finally {
        input.dispose?.();
        for (const output of Object.values(answers || {})) output.dispose?.();
      }
    } catch {
      // Keep the first model's mask.
    }
    return { holes: holes.length, filled };
  }

  const canvas = (width, height, options) => {
    const c = new OffscreenCanvas(width, height), g = c.getContext("2d", options);
    if (!g) throw coded("Could not allocate image memory", "out_of_memory");
    return { c, g };
  };

  async function cut(run, photo) {
    const { width, height } = photo;
    const { c: small, g } = canvas(SIDE, SIDE, { willReadFrequently: true });
    try {
      // On a clear canvas, getImageData keeps the color of translucent
      // edges. Drawing over black would darken them before inference.
      // The original alpha is applied once below, with source-in.
      g.drawImage(photo, 0, 0, SIDE, SIDE);
      const frame = g.getImageData(0, 0, SIDE, SIDE), px = frame.data, pixels = new Float32Array(3 * AREA);
      for (let i = 0; i < AREA; i++) {
        pixels[i] = px[i * 4] / 255;
        pixels[AREA + i] = px[i * 4 + 1] / 255;
        pixels[2 * AREA + i] = px[i * 4 + 2] / 255;
      }
      const alphas = await run(pixels);
      // A solid subject can stop just short of opaque, and the background can
      // keep a faint trace. Both become exact, as in the CPU pipeline.
      const exact = a => a < 5 ? 0 : a > 250 ? 255 : a;
      const alpha = new Uint8ClampedArray(AREA);
      let total = 0;
      for (let i = 0; i < AREA; i++) total += exact(alpha[i] = Math.floor(alphas[i] * 255));
      // Not a number anywhere: 16-bit weights can overflow on one photo and not on others.
      if (Number.isNaN(total)) throw coded("The GPU gave a wrong result", "webgpu_validation");
      // Nothing or everything is a rare answer, and a failing GPU's likeliest one.
      if (!total || total === 255 * AREA) await selfCheck(run);
      const found = second ? await check(alpha, pixels) : {};
      for (let i = 0; i < AREA; i++) px[i * 4 + 3] = alpha[i];
      g.putImageData(frame, 0, 0);
      // At the photo's size, because resizing the mask makes more faint pixels.
      const { c: out, g: o } = canvas(width, height);
      try {
        o.drawImage(small, 0, 0, width, height);
        // Keep only the mask's alpha, a strip at a time, then read the photo's
        // own pixels into the same canvas: one full copy in memory, not two.
        const mask = new Uint8Array(width * height), rows = 256;
        for (let y = 0, at = 0; y < height; y += rows) {
          const strip = o.getImageData(0, y, width, Math.min(rows, height - y)).data;
          for (let i = 3; i < strip.length; i += 4) mask[at++] = exact(strip[i]);
        }
        o.globalCompositeOperation = "copy";
        o.drawImage(photo, 0, 0);
        const whole = o.getImageData(0, 0, width, height), m = whole.data;
        // The photo's own transparency multiplies in, and then its colors stay as they are.
        let own = false;
        for (let i = 3, j = 0; i < m.length; i += 4, j++) {
          if (m[i] !== 255) own = true;
          m[i] = m[i] === 255 ? mask[j] : Math.round((m[i] * mask[j]) / 255);
        }
        if (!own) finish(m, width, height);
        o.putImageData(whole, 0, 0);
        return { result: out.transferToImageBitmap(), found };
      } finally {
        out.width = 0;
        out.height = 0;
      }
    } finally {
      small.width = 0;
      small.height = 0;
    }
  }

  self.onmessage = async ({ data: { input, preload, cached, backup } }) => {
    // Read only weights already saved here. A miss ends this worker.
    if (cached) self.onlyCachedModels = true;
    if (backup) self.tdDelivery.backup = backup;
    try {
      const fresh = !ready;
      let run = loading && (await loading.catch(() => null));
      if (!run) {
        self.postMessage({ status: "Preparing model…" });
        run = await (loading = load());
      }
      ready = true;
      const net = self.tdDelivery;
      // A preload waits for this answer, even from a worker that is ready.
      if (fresh || preload) self.postMessage({ loaded: true, cache: !(net.download_ms > 0 || net.transfer_kb > 0),
        ...(net.mirror_fallback ? { fallback_reason: net.fallback_reason || "other" } : {}) });
      if (preload) return;
      stage = "model_infer";
      self.postMessage({ status: "Separating subject…", singlePassUnits: 1 });
      const { result, found } = await cut(run, input);
      self.postMessage({ result, ...found }, [result]);
    } catch (e) {
      loading = null;
      ready = false;
      await dropSession();
      self.postMessage({ errorName: e?.name, errorStage: stage, errorStatus: e?.status,
        errorCode: typeof e?.code === "string" ? e.code : undefined,
        dropped: stage === "model_fetch" ? self.tdDelivery.dropped : undefined, error: e?.message || "The local model stopped." });
    } finally {
      input?.close?.();
    }
  };
}
