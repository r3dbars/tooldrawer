// The website's Image Upscaler on WebGPU, for computers whose browser has a
// real GPU adapter. Same pinned file as the CPU path (compact-worker.js,
// real-upscale.js) and the same picture, to within one level of 255. 16-bit
// floats were up to 11 levels off and saved under half a second a photo.
// Phones, Linux, low memory and data saver stay on the CPU (cpuPolicyReason),
// and any GPU failure sends the photo there too.
import { cachedModel } from "./cached-model.js";
import { tilePlan, webUpscaler } from "./real-upscale.js";
import { cpuPolicyReason, noteBackend, requestAdapterOnce, softwareAdapter } from "../telemetry/capabilities.js";

// The build the Background Remover's GPU path uses, so one saved copy serves both.
const RUNTIME = "onnxruntime-web@1.31.0-dev.20260914-8d85527a0", RUNTIME_BYTES = 26861777;

// What the CPU path answers at 64 places of the self-check's drawn pattern
// (selfCheck below), from 0 to 255. Work these out again if the model changes.
export const CHECK = [
  30, 97, 148, 96, 116, 124, 192, 152, 120, 148, 127, 110, 0, 170, 92, 101,
  57, 29, 204, 223, 236, 107, 219, 150, 141, 139, 96, 200, 0, 205, 59, 68,
  212, 14, 71, 1, 68, 29, 162, 217, 201, 146, 4, 82, 118, 246, 160, 92,
  255, 130, 131, 39, 18, 204, 203, 100, 39, 210, 75, 102, 20, 52, 186, 194,
];

let choice, broken = false;
// Which worker enlarges photos on this page: "upscale" (CPU) or "upscale-gpu". Decided once.
export function upscaleRunner(tool) {
  return choice ??= (async () => {
    const chosen = (type, cpu_reason) => {
      noteBackend({ tool, model_id: "upscale", backend: cpu_reason ? "wasm" : "webgpu", cpu_reason });
      return type;
    };
    // Chat panels keep the smaller 3x model.
    if (typeof __SITE_BUILD__ === "undefined") return chosen("upscale", "cpu_only");
    const n = navigator, policy = cpuPolicyReason(n);
    if (policy || !n.gpu) return chosen("upscale", policy || "no_webgpu");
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

export function upscaleGpuScript() {
  const file = { url: webUpscaler.url, bytes: webUpscaler.bytes, integrity: webUpscaler.integrity,
    runtime: RUNTIME, runtimeBytes: RUNTIME_BYTES, check: CHECK };
  return `(${upscaleGpu.toString()})(${JSON.stringify(file)}, ${cachedModel.toString()}, ${tilePlan.toString()});`;
}

// Serialized: no imports or outside variables. Speaks the same messages as
// compactWorker() in compact-worker.js, and answers with the same RGB pixels.
export function upscaleGpu(file, loadCached, plan) {
  const TILE = 324;
  let loading, ready = false, fetched = false;
  // Where a failure happened, for telemetry. ERROR_STAGES values only.
  let stage = "model_fetch";
  const coded = (message, code, more) => Object.assign(Error(message), { code, ...more });

  const base = host => "https://" + host + ".jsdelivr.net/npm/" + file.runtime + "/dist/";
  // On a first visit, get the runtime's WASM while the weights download, and
  // count both. The runtime asks for the same URL later and finds it saved.
  async function download() {
    if (self.onlyCachedModels) throw coded("Not cached", "cancelled");
    fetched = true;
    const total = file.bytes + file.runtimeBytes;
    let received = 0, last = -Infinity;
    async function read(response, size) {
      const bytes = size && new Uint8Array(size), reader = response.body.getReader();
      for (let at = 0; ;) {
        const { done, value } = await reader.read();
        if (done) return bytes?.subarray(0, at);
        bytes?.set(value, at);
        at += value.length;
        received += value.length;
        const now = performance.now();
        if (now - last < 90 && received !== total) continue;
        last = now;
        self.postMessage({ status: "Loading model…", transfer: { received, total, unpacking: true } });
      }
    }
    fetch(base("cdn") + "ort-wasm-simd-threaded.asyncify.wasm").then(r => read(r)).catch(() => {});
    for (let again = false; ; again = true) {
      const response = await fetch(file.url, { credentials: "omit", cache: "no-store" }).catch(e => e);
      if (response.ok) {
        const bytes = await read(response, file.bytes), hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
        if ("sha256-" + btoa(String.fromCharCode(...hash)) === file.integrity) return bytes;
        throw coded("Model download failed verification.", "hash_mismatch");
      }
      // This file has one host. Try it once more after a brief failure.
      if (again || response.status < 500)
        throw response.status ? Object.assign(Error("Model download failed with HTTP " + response.status), { status: response.status }) : response;
      await new Promise(resolve => setTimeout(resolve, 500));
    }
  }

  async function load() {
    stage = "model_fetch";
    fetched = false;
    const runtime = (async () => {
      let from = base("cdn"), ort;
      try {
        ort = await import(from + "ort.webgpu.min.mjs");
      } catch {
        // Take the module and its WASM from the same backup host.
        from = base("fastly");
        ort = await import(from + "ort.webgpu.min.mjs");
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
    const session = await ort.InferenceSession.create(saved, { executionProviders: ["webgpu"] });
    // One tile: a function that reads its pixels in, and one that takes the enlarged ones out.
    const run = async (wide, high, fill, take) => {
      const pixels = new Float32Array(3 * wide * high);
      fill(pixels);
      const input = new ort.Tensor("float32", pixels, [1, 3, high, wide]);
      const output = (await session.run({ [session.inputNames[0]]: input }))[session.outputNames[0]];
      try {
        const data = await output.getData();
        if (data.length !== 48 * wide * high) throw coded("Unexpected image dimensions.", "webgpu_validation");
        take(data);
      } finally {
        output.dispose();
        input.dispose();
      }
    };
    await selfCheck(run);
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

  self.onmessage = async ({ data: { input, prepare, preload, fetch: download } }) => {
    const failure = e => ({ errorName: e?.name, errorStage: stage, errorStatus: e?.status,
      errorCode: typeof e?.code === "string" ? e.code : undefined, error: e?.message || "The local model stopped." });
    if (prepare) {
      // Only weights already saved here, unless the person is choosing a photo.
      self.onlyCachedModels = !download;
      try {
        if (download) {
          // An earlier look in the cache may still be running. Let it finish.
          await loading?.catch(() => {});
          self.onlyCachedModels = false;
          if (!ready) self.postMessage({ prepare: true, fetching: true });
        }
        await (loading ??= load());
        ready = true;
        self.postMessage({ prepare: true, loaded: true, cache: !fetched });
      } catch (e) {
        loading = null;
        if (e?.code !== "cancelled") self.postMessage({ prepare: true, ...failure(e) });
      } finally {
        self.onlyCachedModels = false;
      }
      return;
    }
    try {
      const fresh = !ready;
      let run = loading && (await loading.catch(() => null));
      if (!run) {
        self.postMessage({ status: "Loading model…" });
        run = await (loading = load());
      }
      ready = true;
      // A preload waits for this answer, even from a worker that is ready.
      if (fresh || preload) self.postMessage({ loaded: true, cache: !fetched });
      if (preload) return;
      stage = "model_infer";
      const result = await enlarge(run, input);
      self.postMessage({ result }, [result.buffer]);
    } catch (e) {
      loading = null;
      ready = false;
      self.postMessage(failure(e));
    }
  };
}
