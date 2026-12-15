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
export function visualWorker() {
  let run;
  const cdn = "https://cdn.jsdelivr.net/npm/";
  async function init(id, [url, sha]) {
    let cache;
    try {
      cache = await caches.open("tooldrawer-compact-v1");
    } catch {}
    let response = await cache?.match(url).catch(() => null);
    const hit = !!response;
    if (!hit) response = await fetch(url, { credentials: "omit" });
    if (!response.ok) throw Error("Model unavailable. Check your connection and retry.");
    const bytes = new Uint8Array(await response.arrayBuffer());
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    if (Array.from(new Uint8Array(digest), (v) => v.toString(16).padStart(2, "0")).join("") !== sha) {
      await cache?.delete(url).catch(() => {});
      throw Error("Incomplete model download. Try again.");
    }
    if (!hit && cache) await cache.put(url, new Response(bytes)).catch(() => {});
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
    const n = side * side,
      n2 = n + n;
    const le = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
    const lut0 = new Float32Array(256),
      lut1 = board ? lut0 : new Float32Array(256),
      lut2 = board ? lut0 : new Float32Array(256);
    for (let v = 0; v < 256; v++) {
      if (board) {
        lut0[v] = v / 127.5 - 1;
      } else {
        lut0[v] = (v / 255 - 0.485) / 0.229;
        lut1[v] = (v / 255 - 0.456) / 0.224;
        lut2[v] = (v / 255 - 0.406) / 0.225;
      }
    }
    const t = new Float32Array(n * channels);
    if (board) t.fill(1 / 127.5 - 1, n2 + n);
    const t0 = t.subarray(0, n),
      t1 = t.subarray(n, n2),
      t2 = t.subarray(n2, n2 + n);
    const canvas = new OffscreenCanvas(side, side),
      ctx = canvas.getContext("2d", { willReadFrequently: true });
    function prepare(image) {
      ctx.drawImage(image, 0, 0, side, side);
      const { data } = ctx.getImageData(0, 0, side, side);
      if (le && (data.byteOffset & 3) === 0) {
        const d32 = new Uint32Array(data.buffer, data.byteOffset, n);
        if (board) {
          for (let i = 0; i < n; i++) {
            const pix = d32[i];
            t0[i] = lut0[pix & 255];
            t1[i] = lut0[(pix >>> 8) & 255];
            t2[i] = lut0[(pix >>> 16) & 255];
          }
        } else {
          for (let i = 0; i < n; i++) {
            const pix = d32[i];
            t0[i] = lut0[pix & 255];
            t1[i] = lut1[(pix >>> 8) & 255];
            t2[i] = lut2[(pix >>> 16) & 255];
          }
        }
      } else if (board) {
        for (let i = 0, p = 0; i < n; i++, p += 4) {
          t0[i] = lut0[data[p]];
          t1[i] = lut0[data[p + 1]];
          t2[i] = lut0[data[p + 2]];
        }
      } else {
        for (let i = 0, p = 0; i < n; i++, p += 4) {
          t0[i] = lut0[data[p]];
          t1[i] = lut1[data[p + 1]];
          t2[i] = lut2[data[p + 2]];
        }
      }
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
  self.onmessage = async ({ data }) => {
    try {
      run ||= await init(data.id, data.source);
      const result = await run(data);
      const view = ArrayBuffer.isView(result)
        ? result
        : result && ArrayBuffer.isView(result.alpha)
          ? result.alpha
          : null;
      const transfer =
        view && view.buffer instanceof ArrayBuffer && view.byteLength === view.buffer.byteLength
          ? [view.buffer]
          : [];
      self.postMessage({ result }, transfer);
    } catch (e) {
      self.postMessage({ error: e.message || "Cannot run this model here." });
    } finally {
      data.image?.close();
    }
  };
}
