// Pinned revisions and digests. The worker sees pixels, never a filename or a URL supplied by a user.
const EDGETAM = "https://huggingface.co/onnx-community/EdgeTAM-ONNX/resolve/9c77c7bff7fd0f3079585fa17af7f730ddc531ed/onnx/";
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
  // EdgeTAM: an FP16 image encoder that runs once per photo and a 4-bit prompt decoder
  // that runs per tap, each with its external weights (14.7 MB). Both run on WebAssembly:
  // FP16 masks drifted on WebGPU. MagicTouch loads only if EdgeTAM cannot start here.
  grab: {
    files: [
      [EDGETAM + "vision_encoder_fp16.onnx", "d8f560849085892866a5c652a600cafbbd301e11c15ff0d89c81e15fe91264ac"],
      [EDGETAM + "vision_encoder_fp16.onnx_data", "6a6741eb00b3049939675569818b207953cb13113a80ca9580c9c714d8646b38"],
      [EDGETAM + "prompt_encoder_mask_decoder_q4f16.onnx", "2c0cf476b1b76dae17aa200d53222ee212668a633cb3174b379b5c0b177dfd2b"],
      [EDGETAM + "prompt_encoder_mask_decoder_q4f16.onnx_data", "bdbd81bab1bee37b57f2c0cc00287064c2d6b4d52b42b79b6854534677300d8e"],
    ],
    fallback: [
      "https://huggingface.co/litert-community/MediaPipe-InteractiveSegmenter-MagicTouch/resolve/61de3ef0dcf18e1ad21636bb206439dff5cf516d/interactive_segmentation.task",
      "38431bc66b883404e8397f74c3579404315b9b52b04a46c6346fe906a7309b03",
    ],
  },
};
// Every pinned file with its digest, for inventories and caches.
// Attention and Whiteboard load their runtime with importScripts, so their worker is classic;
// the rest import a module.
export const workerType = (id) => (id === "attention" || id === "whiteboard" ? "classic" : "module");
export const sourceFiles = (id) => (Array.isArray(sources[id]) ? [sources[id]] : [...sources[id].files, sources[id].fallback]);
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
  // Read pinned files from the compact cache or the network, and check each digest.
  // A load marks start once; a fallback load continues the same timeline.
  async function verified(files, cachedOnly, fallback) {
    let cache;
    step = "model_cache";
    try {
      cache = await caches.open("tooldrawer-compact-v1");
    } catch {}
    const found = await Promise.all(files.map(([url]) => cache?.match(url).catch(() => null)));
    const hit = found.every(Boolean);
    if (!hit && cachedOnly) throw Error("Not cached");
    if (!fallback) mark("start");
    mark(hit ? "cache_hit" : "cache_miss");
    step = "model_fetch";
    if (!hit) mark("fetch_start");
    const responses = await Promise.all(files.map(([url], i) => found[i] || fetch(url, { credentials: "omit" })));
    const bad = responses.find((r) => !r.ok);
    if (bad) throw Object.assign(Error("Model unavailable. Check your connection and retry."), { status: bad.status });
    const all = await Promise.all(responses.map(async (r) => new Uint8Array(await r.arrayBuffer())));
    mark("fetch_done", { bytes_mb: Math.ceil(all.reduce((n, b) => n + b.byteLength, 0) / 1e6) });
    step = "model_verify";
    for (let i = 0; i < files.length; i++) {
      const digest = await crypto.subtle.digest("SHA-256", all[i]);
      if (Array.from(new Uint8Array(digest), (v) => v.toString(16).padStart(2, "0")).join("") !== files[i][1]) {
        await cache?.delete(files[i][0]).catch(() => {});
        throw Object.assign(Error("Incomplete model download. Try again."), { code: "hash_mismatch" });
      }
    }
    mark("verify_done");
    if (cache) await Promise.all(files.map(([url], i) => found[i] || cache.put(url, new Response(all[i])).catch(() => {})));
    step = "model_session";
    return all;
  }
  async function mediapipe() {
    const base = cdn + "@mediapipe/tasks-vision@1.4.0/";
    const mp = await import(base + "vision_bundle.mjs");
    return [mp, await mp.FilesetResolver.forVisionTasks(base + "wasm", true)];
  }
  // Both engines take strokes of normalized points and return a probability per pixel.
  // A photo key that matches the last one reuses that photo's encoding, so later taps
  // only run the prompt decoder.
  async function magicTouch(source, cachedOnly, fallback) {
    const [[bytes], [mp, files]] = await Promise.all([verified([source], cachedOnly, fallback), mediapipe()]);
    const model = await mp.InteractiveSegmenter.createFromModelBuffer(files, bytes);
    let seen;
    return ({ image, strokes, photo }) => {
      if (photo === undefined || photo !== seen) model.setImage(image);
      seen = photo;
      const mask = model.segment(strokes);
      try {
        return { width: mask.width, height: mask.height, alpha: mask.getAsFloat32Array().slice() };
      } finally {
        mask.close();
      }
    };
  }
  async function edgeTam(files, cachedOnly) {
    const [encoderGraph, encoderData, decoderGraph, decoderData] = await verified(files, cachedOnly);
    const base = cdn + "onnxruntime-web@1.23.2/dist/";
    const ort = await import(base + "ort.wasm.min.mjs");
    ort.env.wasm.wasmPaths = base;
    ort.env.wasm.numThreads = 1;
    const open = (graph, data, i) =>
      ort.InferenceSession.create(graph, { executionProviders: ["wasm"], externalData: [{ path: files[i][0].split("/").at(-1), data }] });
    const encoder = await open(encoderGraph, encoderData, 1),
      decoder = await open(decoderGraph, decoderData, 3);
    // The encoder sees the whole photo stretched to 1024 square, as in training.
    const side = 1024, grid = 256, n = side * side;
    const canvas = new OffscreenCanvas(side, side),
      ctx = canvas.getContext("2d", { willReadFrequently: true });
    const mean = [0.485, 0.456, 0.406], std = [0.229, 0.224, 0.225];
    let seen, features;
    return async ({ image, strokes, photo }) => {
      if (!features || photo === undefined || photo !== seen) {
        features = null;
        ctx.imageSmoothingQuality = "high";
        ctx.drawImage(image, 0, 0, side, side);
        const { data } = ctx.getImageData(0, 0, side, side);
        const t = new Float32Array(3 * n);
        for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) t[c * n + i] = (data[i * 4 + c] / 255 - mean[c]) / std[c];
        const out = await encoder.run({ pixel_values: new ort.Tensor("float32", t, [1, 3, side, side]) });
        features = [0, 1, 2].map((i) => out["image_embeddings." + i]);
        seen = photo;
      }
      const points = strokes.flatMap((s) => s.point.map((p) => [p.x * side, p.y * side, s.brushMode === 2 ? 0 : 1]));
      const out = await decoder.run({
        input_points: new ort.Tensor("float32", Float32Array.from(points.flatMap((p) => [p[0], p[1]])), [1, 1, points.length, 2]),
        input_labels: new ort.Tensor("int64", BigInt64Array.from(points, (p) => BigInt(p[2])), [1, 1, points.length]),
        input_boxes: new ort.Tensor("float32", new Float32Array(0), [1, 0, 4]),
        "image_embeddings.0": features[0],
        "image_embeddings.1": features[1],
        "image_embeddings.2": features[2],
      });
      // Of the three candidate masks, keep the one the model scores highest.
      const scores = out.iou_scores.data, masks = out.pred_masks.data;
      let best = 0;
      for (let i = 1; i < scores.length; i++) if (scores[i] > scores[best]) best = i;
      const present = out.object_score_logits.data[0] > 0;
      // Upsample the mask logits bilinearly, then squash them, so edges stay sharp.
      const scale = Math.min(1, side / Math.max(image.width, image.height));
      const width = Math.max(1, Math.round(image.width * scale)),
        height = Math.max(1, Math.round(image.height * scale));
      const alpha = new Float32Array(width * height);
      if (present) {
        const at = (v, size) => Math.min(grid - 1, Math.max(0, ((v + 0.5) * grid) / size - 0.5));
        const offset = best * grid * grid;
        for (let y = 0; y < height; y++) {
          const fy = at(y, height), y0 = Math.floor(fy), y1 = Math.min(grid - 1, y0 + 1), wy = fy - y0;
          for (let x = 0; x < width; x++) {
            const fx = at(x, width), x0 = Math.floor(fx), x1 = Math.min(grid - 1, x0 + 1), wx = fx - x0;
            const r0 = offset + y0 * grid, r1 = offset + y1 * grid;
            const top = masks[r0 + x0] * (1 - wx) + masks[r0 + x1] * wx,
              bottom = masks[r1 + x0] * (1 - wx) + masks[r1 + x1] * wx;
            alpha[y * width + x] = 1 / (1 + Math.exp(-(top * (1 - wy) + bottom * wy)));
          }
        }
      }
      return { width, height, alpha };
    };
  }
  async function init(id, source, cachedOnly) {
    if (id === "grab") {
      try {
        return await edgeTam(source.files, cachedOnly);
      } catch (e) {
        // A download or digest failure would fail the fallback too.
        if (step !== "model_session") throw e;
        // The page turns the cause into a fixed reason. It never leaves the page.
        mark("fallback", { cause: { name: e?.name, message: e?.message, code: e?.code } });
        return magicTouch(source.fallback, cachedOnly, true);
      }
    }
    const [bytes] = await verified([source], cachedOnly);
    if (id === "takes") {
      const [mp, files] = await mediapipe();
      const gesture = await mp.GestureRecognizer.createFromModelBuffer(files, bytes);
      return ({ image }) => {
        const top = gesture.recognize(image).gestures[0]?.[0];
        return top?.categoryName === "Thumb_Up" ? top.score : 0;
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
