// Pinned revisions and digests. The worker sees pixels, never a filename or a URL supplied by a user.
export const sources = {
  takes: [
    "https://huggingface.co/litert-community/MediaPipe-GestureRecognizer/resolve/cdc67a52ca3c423d75bb32c5e636a94a2163cf73/gesture_recognizer.task",
    "97952348cf6a6a4915c2ea1496b4b37ebabc50cbbf80571435643c455f2b0482",
  ],
  charts: [
    "https://huggingface.co/stefanj0/PP-DocLayout-S-ONNX/resolve/7e851b9e5ad66613d7318a3213ab3336ebe0a514/pp_doclayout_s.onnx",
    "33688dbee1c23e34b81777e97cb428eb40f24b242c02b5f623484959e830aec8",
  ],
  attention: [
    "https://huggingface.co/litert-community/UniSal-Saliency-LiteRT/resolve/a699e0f86da9adc73d2fbf210a673870bfef8b72/unisal_fp16.tflite",
    "60121fd9701d474e130f7ac6c2a45bdf48390c6157f640ff5ac01f22f7a0fe65",
  ],
  whiteboard: [
    "https://huggingface.co/litert-community/M-LSD-tiny-LiteRT/resolve/ae7c5698d5bbef1976aa5a1f7ad7b9b28d324e3c/mlsd_fp16.tflite",
    "e5da930ae4a0dacd7725b0126a1d1481eaac3b3f537000f7f981461d1b1305f2",
  ],
  grab: [
    "https://huggingface.co/litert-community/MediaPipe-InteractiveSegmenter-MagicTouch/resolve/61de3ef0dcf18e1ad21636bb206439dff5cf516d/interactive_segmentation.task",
    "38431bc66b883404e8397f74c3579404315b9b52b04a46c6346fe906a7309b03",
  ],
};
// Runs in a disposable worker. A session can handle multiple PDF pages,
// segmentation prompts or video frames without rebuilding the model.
// A prepare message builds the model only from weights already cached.
// Telemetry: the worker posts { load: <model stage> } as loading progresses and
// { fail: { stage, name, message, status, code } } before an error, so the page
// can time each stage and report the original error. A prepare that finds no
// cached weights posts nothing.
export function visualWorker() {
  let run, loading, step, ran = false;
  const cdn = "https://cdn.jsdelivr.net/npm/";
  const mark = (stage, extra) => self.postMessage({ load: stage, ...extra });
  async function init(id, [url, sha], cachedOnly) {
    let cache;
    step = "model_cache";
    try {
      cache = await caches.open("tooldrawer-compact-v1");
    } catch {}
    let response = await cache?.match(url).catch(() => null);
    const hit = !!response;
    if (!hit && cachedOnly) throw Error("Not cached");
    mark("start");
    mark(hit ? "cache_hit" : "cache_miss");
    step = "model_fetch";
    if (!hit) {
      mark("fetch_start");
      response = await fetch(url, { credentials: "omit" });
    }
    if (!response.ok) throw Object.assign(Error("Model unavailable. Check your connection and retry."), { status: response.status });
    const bytes = new Uint8Array(await response.arrayBuffer());
    mark("fetch_done", { bytes_mb: Math.ceil(bytes.byteLength / 1e6) });
    step = "model_verify";
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    if (Array.from(new Uint8Array(digest), (v) => v.toString(16).padStart(2, "0")).join("") !== sha) {
      await cache?.delete(url).catch(() => {});
      throw Object.assign(Error("Incomplete model download. Try again."), { code: "hash_mismatch" });
    }
    mark("verify_done");
    if (!hit && cache) await cache.put(url, new Response(bytes)).catch(() => {});
    step = "model_session";
    if (id === "grab" || id === "takes") {
      const base = cdn + "@mediapipe/tasks-vision@1.4.0/";
      const mp = await import(base + "vision_bundle.mjs");
      const files = await mp.FilesetResolver.forVisionTasks(base + "wasm", true);
      if (id === "takes") {
        const gesture = await mp.GestureRecognizer.createFromModelBuffer(files, bytes);
        return ({ image }) => {
          const top = gesture.recognize(image).gestures[0]?.[0];
          return top?.categoryName === "Thumb_Up" ? top.score : 0;
        };
      }
      const model = await mp.InteractiveSegmenter.createFromModelBuffer(files, bytes);
      return ({ image, strokes }) => {
        if (image) model.setImage(image);
        const mask = model.segment(strokes);
        try {
          return { width: mask.width, height: mask.height, alpha: mask.getAsFloat32Array().slice() };
        } finally {
          mask.close();
        }
      };
    }
    const board = id === "whiteboard",
      layout = id === "charts";
    const side = board ? 512 : layout ? 480 : 256;
    const channels = board ? 4 : 3;
    const shape = [1, channels, side, side];
    const canvas = new OffscreenCanvas(side, side),
      ctx = canvas.getContext("2d", { willReadFrequently: true });
    function prepare(image) {
      ctx.drawImage(image, 0, 0, side, side);
      const { data } = ctx.getImageData(0, 0, side, side);
      const n = side * side,
        t = new Float32Array(n * channels);
      for (let i = 0; i < n; i++)
        for (let c = 0; c < 3; c++) {
          const v = data[i * 4 + c];
          t[c * n + i] = board
            ? v / 127.5 - 1
            : (v / 255 - [0.485, 0.456, 0.406][c]) / [0.229, 0.224, 0.225][c];
        }
      if (board) t.fill(1 / 127.5 - 1, 3 * n);
      return t;
    }
    if (layout) {
      const base = cdn + "onnxruntime-web@1.23.2/dist/";
      const ort = await import(base + "ort.wasm.min.mjs");
      ort.env.wasm.wasmPaths = base;
      ort.env.wasm.numThreads = 1;
      const session = await ort.InferenceSession.create(bytes, { executionProviders: ["wasm"] });
      return async ({ image }) => {
        const out = await session.run({
          image: new ort.Tensor("float32", prepare(image), shape),
          scale_factor: new ort.Tensor(
            "float32",
            new Float32Array([side / image.height, side / image.width]),
            [1, 2],
          ),
        });
        return out[session.outputNames[0]].data.slice(0, Number(out[session.outputNames[1]].data[0]) * 6);
      };
    }
    const base = cdn + "@litertjs/core@2.6.0/";
    const rt = await import(base + "+esm");
    // LiteRT resolves its companion WASM relative to the worker, which is a blob.
    const get = self.fetch.bind(self);
    self.fetch = (url, opts) => get(/^litert_wasm_\w+\.wasm$/.test(url) ? base + "wasm/" + url : url, opts);
    await rt.loadLiteRt(base + "wasm/", { threads: false });
    const model = await rt.loadAndCompile(bytes, { accelerator: "wasm" });
    return async ({ image }) => {
      const input = new rt.Tensor(prepare(image), shape);
      let output;
      try {
        [output] = await model.run(input);
        return (await output.data()).slice();
      } finally {
        output?.delete();
        input.delete();
      }
    };
  }
  // Mark session creation and readiness once per successful load.
  async function build(id, source, cachedOnly) {
    const ready = await init(id, source, cachedOnly);
    mark("session_created");
    mark("ready");
    return ready;
  }
  self.onmessage = async ({ data }) => {
    try {
      // Wait for a preparation in progress. If it found no cached weights, load normally.
      run ||= (loading && (await loading.catch(() => null))) || await (loading = build(data.id, data.source, data.prepare)).catch((e) => {
        loading = null;
        throw e;
      });
      if (data.prepare) return;
      step = "model_infer";
      const result = await run(data);
      if (!ran) mark("first_infer");
      ran = true;
      self.postMessage({ result });
    } catch (e) {
      if (!(data.prepare && e?.message === "Not cached")) {
        const status = Number.isInteger(e?.status) ? e.status : undefined;
        const code = typeof e?.code === "string" ? e.code : undefined;
        self.postMessage({ fail: { stage: step || "model_fetch", name: String(e?.name || "Error"), message: String(e?.message ?? e).slice(0, 500), status, code } });
      }
      if (!data.prepare) self.postMessage({ error: e.message || "Cannot run this model here." });
    } finally {
      data.image?.close();
    }
  };
}
