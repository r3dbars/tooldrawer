// The website's Image Upscaler on WebGPU, for computers whose browser has a
// real GPU adapter. Same pinned file as the CPU path (compact-worker.js,
// real-upscale.js) and the same picture, to within one level of 255. 16-bit
// floats were up to 11 levels off and saved under half a second a photo.
// Phones, Linux, low memory and data saver stay on the CPU (cpuPolicyReason),
// and any GPU failure sends the photo there too.
import { cachedModel } from "./cached-model.js";
import { downloadPinned } from "./pinned-download.js";
import { tilePlan, webUpscaler } from "./real-upscale.js";
import { cpuPolicyReason, noteBackend, requestAdapterOnce, softwareAdapter } from "../telemetry/capabilities.js";

// The two builds the Background Remover's GPU path uses, so one saved copy serves
// both tools. The first is smaller, for browsers that can pause WebAssembly.
const RUNTIME = "onnxruntime-web@1.31.0-dev.20260914-8d85527a0";
const BUILDS = [
  { module: "ort.jspi.min.mjs", wasm: "ort-wasm-simd-threaded.jspi.wasm", bytes: 16811691 },
  { module: "ort.webgpu.min.mjs", wasm: "ort-wasm-simd-threaded.asyncify.wasm", bytes: 26861777 },
];

// What the CPU path answers at 64 places of the self-check's drawn pattern
// (selfCheck below), from 0 to 255. Work these out again if the model changes.
export const CHECK = [
  30, 97, 148, 96, 116, 124, 192, 152, 120, 148, 127, 110, 0, 170, 92, 101,
  57, 29, 204, 223, 236, 107, 219, 150, 141, 139, 96, 200, 0, 205, 59, 68,
  212, 14, 71, 1, 68, 29, 162, 217, 201, 146, 4, 82, 118, 246, 160, 92,
  255, 130, 131, 39, 18, 204, 203, 100, 39, 210, 75, 102, 20, 52, 186, 194,
];

let choice, broken = false;
// Which worker enlarges photos on this page: "upscale" (CPU) or "upscale-gpu".
// Decided once, except on a slow network or with data saver: those can end, so
// ask again.
export function upscaleRunner(tool) {
  if (choice) return choice;
  const chosen = (type, cpu_reason) => {
    noteBackend({ tool, model_id: "upscale", backend: cpu_reason ? "wasm" : "webgpu", cpu_reason });
    return type;
  };
  // Chat panels stay on the CPU. GPU is website-only.
  if (typeof __SITE_BUILD__ === "undefined") return choice = Promise.resolve(chosen("upscale", "cpu_only"));
  const n = navigator, policy = cpuPolicyReason(n);
  if (policy === "slow_net" || policy === "save_data") return Promise.resolve(chosen("upscale", policy));
  return choice = (async () => {
    if (policy || !n.gpu) return chosen("upscale", policy || "no_webgpu");
    // Firefox 162 on a Mac cannot compile one of this runtime's shaders for this
    // model, so each visit would fetch the runtime and lose 3 seconds for nothing.
    if (/Firefox\//.test(n.userAgent)) return chosen("upscale", "policy_other");
    try {
      const { adapter } = await requestAdapterOnce(n.gpu, { tool, model_id: "upscale" });
      return !adapter || softwareAdapter(adapter) ? chosen("upscale", "no_adapter") : chosen("upscale-gpu");
    } catch {
      return chosen("upscale", "no_adapter");
    }
  })().then(type => broken ? "upscale" : type);
}
// A GPU that failed once is not tried again until the next visit.
export function gpuUpscaleFailed(tool) {
  if (broken) return;
  broken = true;
  choice = Promise.resolve("upscale");
  noteBackend({ tool, model_id: "upscale", backend: "wasm", cpu_reason: "gpu_failed" });
}

// `color` is the source of keepColor() in real-upscale.js.
export function upscaleGpuScript(color = "(input, out) => out") {
  const { url, object, bytes, integrity } = webUpscaler;
  const file = { url, object, bytes, integrity, runtime: RUNTIME, builds: BUILDS, check: CHECK };
  return `(${upscaleGpu.toString()})(${JSON.stringify(file)}, ${cachedModel.toString()}, ${tilePlan.toString()}, ${downloadPinned.toString()}, ${color});`;
}

// Serialized: no imports or outside variables. Speaks the same messages as
// compactWorker() in compact-worker.js, and answers with the same RGB pixels.
export function upscaleGpu(file, loadCached, plan, downloadCopy, keepColor) {
  const TILE = 324;
  let loading, ready = false, fetched = false, switched, session;
  // Where a failure happened, for telemetry. ERROR_STAGES values only.
  let stage = "model_fetch";
  const coded = (message, code, more) => Object.assign(Error(message), { code, ...more });
  const dropSession = async () => {
    const held = session;
    session = undefined;
    try { await held?.release?.(); } catch {}
  };

  // Whether WebAssembly here can wait for the GPU by itself. The same check as
  // canPause() in cutout-gpu.js, which says more.
  const pauses = "Suspending" in WebAssembly && typeof WebAssembly.promising === "function" && WebAssembly.validate(new Uint8Array(
    [0, 97, 115, 109, 1, 0, 0, 0, 1, 4, 1, 96, 0, 0, 3, 2, 1, 0, 10, 10, 1, 8, 1, 1, 105, 31, 64, 0, 11, 11]));
  const build = file.builds[pauses ? 0 : 1];
  const base = host => "https://" + host + ".jsdelivr.net/npm/" + file.runtime + "/dist/";
  // On a first visit, get the runtime's WASM while the weights download, and
  // count both. The runtime asks for the same URL later and finds it saved.
  async function download() {
    if (self.onlyCachedModels) throw coded("Not cached", "cancelled");
    fetched = true;
    let weights = 0, runtime = 0;
    const show = () => self.postMessage({ status: "Downloading model…",
      transfer: { received: weights + runtime, total: file.bytes + build.bytes, unpacking: true } });
    fetch(base("cdn") + build.wasm).then(async response => {
      const reader = response.body.getReader();
      for (let last = -Infinity; ;) {
        const { done, value } = await reader.read();
        if (done) return;
        runtime += value.length;
        // The model can be running before this second copy has arrived.
        if (ready) return reader.cancel();
        const now = performance.now();
        if (now - last < 90 && runtime !== build.bytes) continue;
        last = now;
        show();
      }
    }).catch(() => {});
    return downloadCopy(file, received => { weights = received; show(); }, reason => { switched = reason; });
  }

  async function load() {
    stage = "model_fetch";
    fetched = false;
    switched = undefined;
    const runtime = (async () => {
      let from = base("cdn"), ort;
      try {
        ort = await import(from + build.module);
      } catch {
        // Take the module and its WASM from the same backup host.
        from = base("fastly");
        ort = await import(from + build.module);
      }
      ort.env.wasm.wasmPaths = from;
      // The GPU does the work. More threads only take longer to start.
      ort.env.wasm.numThreads = 1;
      ort.env.logLevel = "error";
      return ort;
    })();
    runtime.catch(() => {});
    const saved = await loadCached(file.url, file.integrity, file.bytes, undefined, download, "tooldrawer-compact-v1",
      ({ kind, stage, err }) => { if (kind === "error") self.postMessage({ recovered: { stage, name: err.name, code: err.code } }); });
    // Only a failed weights download is a model_fetch: the CPU path needs the
    // same file. It can still help a browser that cannot run this runtime.
    stage = "model_session";
    const ort = await runtime;
    session = await ort.InferenceSession.create(saved, {
      executionProviders: [{ name: "webgpu", storageBufferCacheMode: "lazyRelease" }],
    });
    const device = await ort.env.webgpu.device, kinds = ["validation", "out-of-memory", "internal"];
    // A call can wait forever on a GPU that is gone, for example after a driver restart.
    const gone = device.lost.then(() => { throw coded("GPU device lost", "webgpu_device_lost"); });
    gone.catch(() => {});
    // One tile: a function that reads its pixels in, and one that takes the enlarged ones out.
    const run = async (wide, high, fill, take) => {
      const pixels = new Float32Array(3 * wide * high);
      fill(pixels);
      // The runtime can miss a GPU error, such as too little memory, and answer
      // with zeros: a black tile. Collect every error this tile causes.
      for (const kind of kinds) device.pushErrorScope(kind);
      let pending = kinds.length;
      const input = new ort.Tensor("float32", pixels, [1, 3, high, wide]);
      let output;
      try {
        output = (await Promise.race([session.run({ [session.inputNames[0]]: input }), gone]))[session.outputNames[0]];
        const data = await Promise.race([output.getData(), gone]);
        const errors = await Promise.race([Promise.all(kinds.map(() => {
          pending--;
          return device.popErrorScope();
        })), gone]);
        const error = errors.find(Boolean);
        if (error) throw coded(error.message || "The GPU reported an error", errors[1] ? "webgpu_oom" : "webgpu_validation");
        if (data.length !== 48 * wide * high) throw coded("Unexpected image dimensions.", "webgpu_validation");
        take(data);
      } finally {
        output?.dispose?.();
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
  // enlarge a drawn pattern and compare 64 places with what the CPU path
  // answers there. Layers that give nothing are 18 levels off on average, a
  // good GPU about a quarter of one, from rounding. This run compiles the
  // shaders too.
  async function selfCheck(run) {
    const area = TILE * TILE, big = 4 * TILE;
    let wrong = 0;
    await run(TILE, TILE, pixels => {
      for (let y = 0, i = 0; y < TILE; y++) for (let x = 0; x < TILE; x++, i++)
        for (let c = 0; c < 3; c++) pixels[c * area + i] = (((x * x + y * y * (c + 2)) >> 5) & 255) / 255;
    }, data => {
      file.check.forEach((level, i) => {
        const k = i + 1, at = (k % 3) * big * big + (k * 811 % big) * big + k * 397 % big;
        wrong += Math.abs(data[at] * 255 - level) / file.check.length;
      });
    });
    if (!(wrong < 1)) throw coded("The GPU gave a wrong result", "webgpu_validation");
  }

  async function enlarge(run, { width, height, rgb }) {
    const across = plan(width, TILE), down = plan(height, TILE), wide = across.length, high = down.length, area = wide * high;
    const out = new Uint8ClampedArray(width * height * 48), total = across.tiles.length * down.tiles.length;
    let done = 0;
    for (const y of down.tiles) for (const x of across.tiles) {
      self.postMessage({ status: "Enlarging photo", fraction: done++ / total });
      await run(wide, high, pixels => {
        for (let j = 0, i = 0; j < high; j++) {
          const row = 4 * ((y.start + j) * width + x.start);
          for (let k = row; k < row + 4 * wide; k += 4, i++) {
            pixels[i] = rgb[k] / 255;
            pixels[area + i] = rgb[k + 1] / 255;
            pixels[2 * area + i] = rgb[k + 2] / 255;
          }
        }
      }, data => {
        const green = 16 * area, blue = 32 * area;
        for (let j = 4 * y.from; j < 4 * y.to; j++) {
          let to = 3 * (4 * width * j + 4 * x.from), k = 4 * wide * (j - 4 * y.start) + 4 * (x.from - x.start);
          for (const end = k + 4 * (x.to - x.from); k < end; k++) {
            out[to++] = data[k] * 255;
            out[to++] = data[green + k] * 255;
            out[to++] = data[blue + k] * 255;
          }
        }
      });
    }
    return out;
  }

  const loadedNote = () => ({ loaded: true, cache: !fetched, ...(switched && { fallback_reason: switched }) });
  self.onmessage = async ({ data: { input, preload, cached } }) => {
    // Read only weights already saved here. A miss ends this worker.
    if (cached) self.onlyCachedModels = true;
    try {
      const fresh = !ready;
      let run = loading && (await loading.catch(() => null));
      if (!run) {
        self.postMessage({ status: "Preparing model…" });
        run = await (loading = load());
      }
      ready = true;
      // A preload waits for this answer, even from a worker that is ready.
      if (fresh || preload) self.postMessage(loadedNote());
      if (preload) return;
      stage = "model_infer";
      const result = keepColor(input, await enlarge(run, input));
      self.postMessage({ result }, [result.buffer]);
    } catch (e) {
      loading = null;
      ready = false;
      await dropSession();
      self.postMessage({ errorName: e?.name, errorStage: stage, errorStatus: e?.status,
        errorCode: typeof e?.code === "string" ? e.code : undefined, error: e?.message || "The local model stopped." });
    }
  };
}
