import { test } from "node:test";
import assert from "node:assert/strict";
import * as photos from "../src/tools/photos.js";
import * as visual from "../src/tools/visual.js";
import * as visualModel from "../src/tools/visual-model.js";
import * as board from "../src/tools/board.js";
import * as sticker from "../src/tools/sticker.js";
import * as localVision from "../src/tools/local-vision.js";

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

class MockImageData {
  constructor(w, h, data) {
    this.width = w;
    this.height = h;
    this.data = data || new Uint8ClampedArray(w * h * 4);
  }
}

class MockContext2D {
  constructor(canvas, opts) {
    this.canvas = canvas;
    this.opts = opts;
    this.globalAlpha = 1;
    this.globalCompositeOperation = "source-over";
    this.fillStyle = "#000";
    this.strokeStyle = "#000";
    this.lineWidth = 1;
    this.lineCap = "butt";
    this.lineJoin = "miter";
    this.imageSmoothingQuality = "low";
    this._imageData = null;
  }
  _ensure() {
    const w = this.canvas.width | 0,
      h = this.canvas.height | 0;
    if (!this._imageData || this._imageData.width !== w || this._imageData.height !== h) {
      this._imageData = new MockImageData(w, h);
    }
    return this._imageData;
  }
  createImageData(w, h) {
    return new MockImageData(w, h);
  }
  getImageData(x, y, w, h) {
    const src = this._ensure();
    if (x === 0 && y === 0 && w === src.width && h === src.height) {
      return new MockImageData(w, h, new Uint8ClampedArray(src.data));
    }
    return new MockImageData(w, h);
  }
  putImageData(img) {
    this._imageData = img;
  }
  drawImage(src) {
    const dst = this._ensure();
    if (src?._ctx?._imageData && src.width === dst.width && src.height === dst.height) {
      dst.data.set(src._ctx._imageData.data);
    }
  }
  fillRect() {}
  clearRect() {}
  beginPath() {}
  closePath() {}
  moveTo() {}
  lineTo() {}
  arc() {}
  rect() {}
  fill() {}
  stroke() {}
}

// Every input element under the nodes a panel showed.
function shownInputs(nodes) {
  return nodes.flatMap((n) => (n && typeof n === "object" ? [...(n.tagName === "INPUT" ? [n] : []), ...shownInputs(n.children || [])] : []));
}

class MockElement {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.attributes = new Map();
    this.style = {};
    this.className = "";
    this.textContent = "";
    this.value = "";
    this.disabled = false;
    this.hidden = false;
    this.width = 0;
    this.height = 0;
    this.validity = { valid: true };
    this._ctx = null;
    this.classList = { add() {}, remove() {}, toggle() { return false; } };
  }
  get valueAsNumber() {
    return Number(this.value);
  }
  append(...nodes) {
    this.children.push(...nodes);
  }
  setAttribute(k, v) {
    this.attributes.set(k, String(v));
  }
  hasAttribute(k) {
    return this.attributes.has(k);
  }
  removeAttribute(k) {
    this.attributes.delete(k);
  }
  addEventListener() {}
  removeEventListener() {}
  getBoundingClientRect() {
    return { left: 0, top: 0, width: this.width || 100, height: this.height || 100 };
  }
  getContext(type, opts) {
    if (!this._ctx) this._ctx = new MockContext2D(this, opts);
    return this._ctx;
  }
}

async function withMockBrowser(fn, onWorkerPost) {
  const prevDoc = globalThis.document;
  const prevBitmap = globalThis.createImageBitmap;
  const prevWorker = globalThis.Worker;
  const prevCreateUrl = URL.createObjectURL;
  const prevRevokeUrl = URL.revokeObjectURL;
  const createdCanvases = [];
  globalThis.document = {
    createElement(tag) {
      const el = new MockElement(tag);
      if (tag === "canvas") createdCanvases.push(el);
      return el;
    },
  };
  globalThis.createImageBitmap = async (src) =>
    src?._fakeBitmap || { width: src?.width || 64, height: src?.height || 64, close() {} };
  URL.createObjectURL = () => "blob:mock";
  URL.revokeObjectURL = () => {};
  globalThis.Worker = class {
    constructor() {
      this.onmessage = null;
      this.onerror = null;
    }
    postMessage(msg, transfer) {
      onWorkerPost?.(this, msg, transfer);
    }
    terminate() {}
  };
  try {
    return await fn(createdCanvases);
  } finally {
    globalThis.document = prevDoc;
    globalThis.createImageBitmap = prevBitmap;
    globalThis.Worker = prevWorker;
    URL.createObjectURL = prevCreateUrl;
    URL.revokeObjectURL = prevRevokeUrl;
  }
}

test("all vision tool exports remain intact", () => {
  for (const name of ["trace", "composite", "erase", "upscale"]) assert.equal(typeof photos[name], "function");
  assert.equal(typeof visual.runVisual, "function");
  assert.equal(typeof visualModel.visualWorker, "function");
  assert.equal(typeof visualModel.sources, "object");
  for (const name of ["corners", "rectify"]) assert.equal(typeof board[name], "function");
  assert.equal(typeof sticker.sticker, "function");
  for (const name of ["readPDF", "raster", "png", "scanFiles", "cutout"])
    assert.equal(typeof localVision[name], "function");
});

test("visualWorker serializes cleanly with zero external references and normalizes pixels exactly", async () => {
  const source = visualModel.visualWorker.toString();
  const parsed = new Function("return " + source)();
  assert.equal(typeof parsed, "function");

  const mockSrc = source.replace(/await import\([^)]+\)/g, "await __mockImport()");
  const runWorker = new Function(
    "__mockImport",
    "self",
    "OffscreenCanvas",
    "caches",
    "fetch",
    "crypto",
    "Response",
    "return (" + mockSrc + ")()",
  );

  for (const [id, side, channels] of [
    ["charts", 480, 3],
    ["whiteboard", 512, 4],
    ["attention", 256, 3],
  ]) {
    const rand = mulberry32(id.length * 97);
    const n = side * side;
    const rgbaA = new Uint8ClampedArray(n * 4);
    const rgbaB = new Uint8ClampedArray(n * 4);
    for (let i = 0; i < rgbaA.length; i++) {
      rgbaA[i] = (rand() * 256) | 0;
      rgbaB[i] = (rand() * 256) | 0;
    }
    let curRgba = rgbaA;
    let capturedTensor = null;
    const mockSelf = {
      fetch: async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(8) }),
      postMessage() {},
    };
    const mockDigest = async () => {
      const hex = visualModel.sources[id][1];
      const buf = new Uint8Array(32);
      for (let i = 0; i < 32; i++) buf[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
      return buf.buffer;
    };
    class MockOffscreenCanvas {
      constructor(w, h) {
        this.width = w;
        this.height = h;
      }
      getContext() {
        return {
          drawImage() {},
          getImageData() {
            return { data: curRgba };
          },
        };
      }
    }
    const mockImport = async () => {
      if (id === "charts") {
        return {
          env: { wasm: {} },
          Tensor: class {
            constructor(type, data, dims) {
              this.type = type;
              this.data = data;
              this.dims = dims;
            }
          },
          InferenceSession: {
            create: async () => ({
              outputNames: ["boxes", "count"],
              run: async (feeds) => {
                capturedTensor = feeds.image.data.slice();
                return {
                  boxes: { data: new Float32Array([1, 0.9, 10, 10, 100, 100]) },
                  count: { data: new Int32Array([1]) },
                };
              },
            }),
          },
        };
      }
      return {
        loadLiteRt: async () => {},
        loadAndCompile: async () => ({
          run: async (input) => {
            capturedTensor = input.data.slice();
            return [{ data: async () => new Float32Array(n), delete() {} }];
          },
        }),
        Tensor: class {
          constructor(data, shape) {
            this.data = data;
            this.shape = shape;
          }
          delete() {}
        },
      };
    };
    runWorker(
      mockImport,
      mockSelf,
      MockOffscreenCanvas,
      undefined,
      mockSelf.fetch,
      { subtle: { digest: mockDigest } },
      Response,
    );

    const checkParity = (rgba, actual) => {
      const expected = new Float32Array(n * channels);
      const isBoard = id === "whiteboard";
      for (let i = 0; i < n; i++) {
        for (let c = 0; c < 3; c++) {
          const v = rgba[i * 4 + c];
          expected[c * n + i] = isBoard
            ? v / 127.5 - 1
            : (v / 255 - [0.485, 0.456, 0.406][c]) / [0.229, 0.224, 0.225][c];
        }
      }
      if (isBoard) expected.fill(1 / 127.5 - 1, 3 * n);
      assert.deepEqual(actual, expected);
    };

    await mockSelf.onmessage({ data: { id, source: visualModel.sources[id], image: { width: side, height: side, close() {} } } });
    checkParity(rgbaA, capturedTensor);

    // A second page or frame gets its own pixels.
    curRgba = rgbaB;
    await mockSelf.onmessage({ data: { id, source: visualModel.sources[id], image: { width: side, height: side, close() {} } } });
    checkParity(rgbaB, capturedTensor);
  }
});

test("photos.composite matches reference pixel-for-pixel across aligned, unaligned, and array masks", () => {
  const rand = mulberry32(2026);
  const n = 4096;
  const src = new Uint8ClampedArray(n * 4);
  const out = new Uint8Array(n * 3);
  const mask = new Uint8ClampedArray(n * 4);
  for (let i = 0; i < n; i++) {
    const p = i * 4;
    src[p] = (rand() * 256) | 0;
    src[p + 1] = (rand() * 256) | 0;
    src[p + 2] = (rand() * 256) | 0;
    src[p + 3] = (rand() * 256) | 0;
    out[i] = (rand() * 256) | 0;
    out[i + n] = (rand() * 256) | 0;
    out[i + 2 * n] = (rand() * 256) | 0;
    if (rand() < 0.25) mask[p + 3] = 255;
  }

  const ref = new Uint8ClampedArray(src);
  let refMetric = null;
  {
    let marked = 0,
      changed = 0;
    for (let i = 0; i < n; i++) {
      if (!mask[i * 4 + 3]) continue;
      marked++;
      let differs = false;
      for (let c = 0; c < 3; c++) {
        const value = out[i + c * n];
        if (Math.abs(ref[i * 4 + c] - value) > 1) differs = true;
        ref[i * 4 + c] = value;
      }
      if (differs) changed++;
    }
    refMetric = marked && changed / marked < 0.05 ? 1 : 0;
  }

  // Aligned typed-array mask with measure
  const a1 = new Uint8ClampedArray(src);
  let gotMetric = null;
  photos.composite(a1, out, mask, (_name, _count, bad) => {
    gotMetric = bad;
  });
  assert.deepEqual(a1, ref);
  assert.equal(gotMetric, refMetric);

  // Aligned typed-array mask without measure
  const a2 = new Uint8ClampedArray(src);
  photos.composite(a2, out, mask);
  assert.deepEqual(a2, ref);

  // Unaligned subarray mask (byteOffset = 1)
  const padded = new Uint8Array(mask.length + 1);
  padded.set(mask, 1);
  const unaligned = padded.subarray(1);
  const a3 = new Uint8ClampedArray(src);
  photos.composite(a3, out, unaligned, () => {});
  assert.deepEqual(a3, ref);

  // Plain JS array mask
  const a4 = new Uint8ClampedArray(src);
  photos.composite(a4, out, Array.from(mask), () => {});
  assert.deepEqual(a4, ref);
});

test("photos.trace matches reference pixel-for-pixel across slider range, banker rounding, and NaN", async () => {
  const rand = mulberry32(101);
  const W = 64,
    H = 64,
    N = W * H;
  const edges = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    const r = rand();
    edges[i] = r < 0.7 ? r * 0.45 : r < 0.88 ? 0.45 + (r - 0.7) * 2.5 : 0.85 + (r - 0.88) * 3.0;
  }
  edges[0] = 0;
  edges[1] = 0.29;
  edges[2] = 0.53;
  edges[3] = 0.73;
  edges[4] = NaN;
  edges[5] = Infinity;
  edges[6] = -Infinity;

  await withMockBrowser(
    async () => {
      let shown = null;
      const ctx = {
        signal: new AbortController().signal,
        status() {},
        measure() {},
        show(...els) {
          shown = els;
        },
        run(fn) {
          return fn(ctx);
        },
        cleanup() {},
      };
      await photos.trace(ctx, { _fakeBitmap: { width: W, height: H, close() {} } });
      const outline = shown[0];
      const detailInput = shown[1].children[0];
      const inkInput = shown[2].children[0];

      // Sweep including ink=30 (178.5 half-to-even), out-of-range detail=110 (dirtyFull), and return to 55
      for (const [d, k] of [
        [55, 90],
        [80, 30],
        [95, 50],
        [110, 75],
        [55, 30],
        [1, 100],
        [40, 20],
      ]) {
        detailInput.value = String(d);
        inkInput.value = String(k);
        detailInput.oninput();

        const expected = new Uint8ClampedArray(N * 4);
        const threshold = 0.86 - d * 0.006;
        for (let i = 0; i < N; i++) {
          const edge = Math.max(0, Math.min(1, (edges[i] - threshold) * 5));
          expected.fill(255 - edge * k * 2.55, 4 * i, 4 * i + 3);
          expected[4 * i + 3] = 255;
        }
        assert.deepEqual(outline._ctx._imageData.data, expected, `mismatch at detail=${d} ink=${k}`);
      }
    },
    (w) => queueMicrotask(() => w.onmessage({ data: { result: edges } })),
  );
});

test("photos.upscale matches reference pixel-for-pixel across opaque, translucent, and odd sizes", async () => {
  const rand = mulberry32(303);
  const sw = 17,
    sh = 19; // 3x -> 51x57 = 2907 (odd pixel count!)
  const W = sw * 3,
    H = sh * 3,
    N = W * H;
  const luma = new Uint8ClampedArray(N);
  const basePixels = new Uint8ClampedArray(N * 4);
  for (let i = 0; i < N; i++) {
    luma[i] = (rand() * 256) | 0;
    const k = i * 4;
    basePixels[k] = (rand() * 256) | 0;
    basePixels[k + 1] = (rand() * 256) | 0;
    basePixels[k + 2] = (rand() * 256) | 0;
    basePixels[k + 3] = i % 5 === 0 ? (rand() * 256) | 0 : 255;
  }

  await withMockBrowser(
    async () => {
      const origCreate = document.createElement;
      let photoCanvas = null;
      document.createElement = (tag) => {
        const el = origCreate(tag);
        if (tag === "canvas") {
          const origGetCtx = el.getContext.bind(el);
          el.getContext = (type, opts) => {
            const c = origGetCtx(type, opts);
            if (el.width === W && el.height === H && !c._seeded) {
              c._seeded = true;
              photoCanvas = el;
              c._imageData = new MockImageData(W, H, new Uint8ClampedArray(basePixels));
            }
            return c;
          };
        }
        return el;
      };
      let shown = null;
      const ctx = {
        signal: new AbortController().signal,
        status() {},
        measure() {},
        show(...els) {
          shown = els;
        },
        run(fn) {
          return fn(ctx);
        },
        cleanup() {},
      };
      await photos.upscale(ctx, { size: 1000, _fakeBitmap: { width: sw, height: sh, close() {} } });
      // No Detail slider or Export width: the small model's luminance at a fixed half strength.
      assert.equal(shownInputs(shown).length, 0, "the result has no slider or number field");
      const expected = new Uint8ClampedArray(N * 4);
      for (let k = 0, i = 0; k < basePixels.length; k += 4, i++) {
        const delta =
          ((luma[i] - (0.299 * basePixels[k] + 0.587 * basePixels[k + 1] + 0.114 * basePixels[k + 2])) *
            0.5 *
            basePixels[k + 3]) /
          255;
        expected[k] = basePixels[k] + delta;
        expected[k + 1] = basePixels[k + 1] + delta;
        expected[k + 2] = basePixels[k + 2] + delta;
        expected[k + 3] = basePixels[k + 3];
      }
      assert.deepEqual(photoCanvas._ctx._imageData.data, expected, "mismatch at the fixed half strength");
    },
    (w) => queueMicrotask(() => w.onmessage({ data: { result: { pixels: luma, model: "quick", backend: "wasm" } } })),
  );
});

test("photos.upscale sends images over the CPU budget to the quick model", async () => {
  const { UPSCALE_CPU_PIXELS } = photos;
  assert.ok(UPSCALE_CPU_PIXELS <= 50000, "a phone-class CPU must stay under about 10 s");
  for (const [w, h, quick] of [[256, 171, false], [250, 200, false], [251, 200, true], [400, 320, true], [224, 224, true]]) {
    let sent;
    await withMockBrowser(
      async () => {
        const ctx = { signal: new AbortController().signal, status() {}, measure() {}, show() {}, run(fn) { return fn(ctx); }, cleanup() {} };
        await photos.upscale(ctx, { size: 1000, _fakeBitmap: { width: w, height: h, close() {} } });
      },
      (worker, msg) => {
        sent = msg.input;
        const n = w * h * 9;
        queueMicrotask(() => worker.onmessage({ data: { result: { pixels: new Uint8ClampedArray(sent.quick ? n : 3 * n), model: sent.quick ? "quick" : "enhance", backend: "wasm" } } }));
      },
    );
    assert.equal(sent.quick, quick, `${w} x ${h}`);
    assert.equal(sent.gpu, false, "no WebGPU in this test");
  }
});

test("photos.upscale shows the compact model's colors at full strength, keeps alpha and compares with the original", async () => {
  const rand = mulberry32(404);
  const sw = 13, sh = 11, W = sw * 3, H = sh * 3, N = W * H;
  const model = new Uint8ClampedArray(N * 3);
  for (let i = 0; i < model.length; i++) model[i] = (rand() * 256) | 0;
  const basePixels = new Uint8ClampedArray(N * 4);
  for (let i = 0; i < N * 4; i++) basePixels[i] = i % 4 === 3 ? (i % 7 === 3 ? (rand() * 256) | 0 : 255) : (rand() * 256) | 0;
  await withMockBrowser(
    async () => {
      const origCreate = document.createElement;
      let photoCanvas = null;
      document.createElement = (tag) => {
        const el = origCreate(tag);
        if (tag === "canvas") {
          const origGetCtx = el.getContext.bind(el);
          el.getContext = (type, opts) => {
            const c = origGetCtx(type, opts);
            if (el.width === W && el.height === H && !c._seeded) {
              c._seeded = true;
              photoCanvas = el;
              c._imageData = new MockImageData(W, H, new Uint8ClampedArray(basePixels));
            }
            return c;
          };
        }
        return el;
      };
      let shown = null;
      const ctx = { signal: new AbortController().signal, status() {}, measure() {}, show(...els) { shown = els; }, run(fn) { return fn(ctx); }, cleanup() {} };
      await photos.upscale(ctx, { size: 1000, _fakeBitmap: { width: sw, height: sh, close() {} } });
      // The compact model's colors at full strength, with the enlargement's alpha.
      assert.equal(shownInputs(shown).length, 0, "the result has no slider or number field");
      const expected = new Uint8ClampedArray(N * 4);
      for (let i = 0, k = 0; k < expected.length; i += 3, k += 4) {
        for (let c = 0; c < 3; c++) expected[k + c] = model[i + c];
        expected[k + 3] = basePixels[k + 3];
      }
      assert.deepEqual(photoCanvas._ctx._imageData.data, expected, "mismatch at full strength");
      // Original shows the plain enlargement; Enhanced brings the result back.
      const [original, enhanced] = shown[0].children;
      original.onclick();
      assert.deepEqual(photoCanvas._ctx._imageData.data, basePixels, "Original shows the plain enlargement");
      assert.equal(original.attributes.get("aria-pressed"), "true");
      enhanced.onclick();
      assert.deepEqual(photoCanvas._ctx._imageData.data, expected, "Enhanced shows the result again");
    },
    (w) => queueMicrotask(() => w.onmessage({ data: { result: { pixels: model, model: "enhance", backend: "wasm" } } })),
  );
});

test("visual.attention and visual.grab match reference pixel-for-pixel including edge cases", async () => {
  const N = 65536;
  const clamp = (v) => Math.max(0, Math.min(1, v));
  const sweep = new Float32Array(N);
  for (let i = 0; i < N; i++) sweep[i] = -(i / N) * 16;
  const flat = new Float32Array(N).fill(2.5);
  const withNaN = new Float32Array(N).fill(1);
  withNaN[77] = NaN;

  for (const [label, vals] of [
    ["sweep", sweep],
    ["flat", flat],
    ["nan", withNaN],
  ]) {
    await withMockBrowser(
      async (canvases) => {
        const measures = [];
        let shown = null;
        const ctx = {
          tool: { id: "attention", model: "UniSal" },
          signal: new AbortController().signal,
          status() {},
          measure(...a) {
            measures.push(a);
          },
          show(...els) {
            shown = els;
          },
          run(fn) {
            return fn(ctx);
          },
          cleanup() {},
        };
        await visual.runVisual(ctx, { _fakeBitmap: { width: 128, height: 128, close() {} } });
        const heat = canvases.find((c) => c.width === 256 && c.height === 256);

        const refMax = vals.reduce((a, b) => Math.max(a, b), -Infinity);
        const refFlat = Number.isFinite(refMax) && vals.some((v) => v < refMax) ? 0 : 1;
        assert.deepEqual(measures, [["attention_flat_map", 1, refFlat]], `measure mismatch on ${label}`);
        const expected = new Uint8ClampedArray(N * 4);
        vals.forEach((v, i) => {
          const x = Math.exp((v - refMax) * 0.55);
          expected.set([255 * clamp(x * 3), 32 + 210 * clamp(2 * x - 1), 120 * (1 - clamp(x * 2)), 255], 4 * i);
        });
        assert.deepEqual(heat._ctx._imageData.data, expected, `pixel mismatch on ${label}`);
        assert.ok(shown[1].textContent.startsWith("Predicted focus · "));
      },
      (w) => queueMicrotask(() => w.onmessage({ data: { result: vals } })),
    );
  }

  // visual.grab matte parity including NaN and boundary thresholds
  const W = 64,
    H = 64;
  const alpha = new Float32Array(W * H);
  for (let i = 0; i < alpha.length; i++) alpha[i] = (i / alpha.length) * 1.2 - 0.1;
  alpha[0] = NaN;
  alpha[1] = 0.25;
  alpha[2] = 0.5;
  alpha[3] = 0.75;

  await withMockBrowser(
    async () => {
      let shown = null,
        lastRun = null,
        capturedMatte = null;
      const origCreate = document.createElement;
      document.createElement = (tag) => {
        const el = origCreate(tag);
        if (tag === "canvas") {
          const origGetCtx = el.getContext.bind(el);
          el.getContext = (type, opts) => {
            const c = origGetCtx(type, opts);
            const origPut = c.putImageData.bind(c);
            c.putImageData = (img, x, y) => {
              capturedMatte = img.data;
              return origPut(img, x, y);
            };
            return c;
          };
        }
        return el;
      };
      const ctx = {
        tool: { id: "grab", model: "EdgeTAM" },
        signal: new AbortController().signal,
        status() {},
        measure() {},
        show(...els) {
          shown = els;
        },
        run(fn) {
          return (lastRun = fn(ctx));
        },
        cleanup() {},
      };
      await visual.runVisual(ctx, { _fakeBitmap: { width: W, height: H, close() {} } });
      shown[2].children[0].onclick();
      await lastRun;
      const expected = new Uint8ClampedArray(W * H * 4);
      alpha.forEach((v, i) => {
        expected[i * 4 + 3] = 255 * clamp((v - 0.25) * 2);
      });
      assert.deepEqual(capturedMatte, expected);
    },
    (w) => queueMicrotask(() => w.onmessage({ data: { result: { width: W, height: H, alpha } } })),
  );
});

test("board.corners and board.rectify match reference pixel-for-pixel across shapes and lighting", () => {
  // corners() parity
  const rand = mulberry32(606);
  const N = 65536;
  const tensor = new Float32Array(5 * N);
  for (let i = 0; i < N; i++) {
    tensor[i] = rand() < 0.12 ? -2.197 + rand() * 5 : -4 - rand() * 3;
    tensor[i + N] = (rand() - 0.5) * 20;
    tensor[i + 2 * N] = (rand() - 0.5) * 20;
    tensor[i + 3 * N] = (rand() - 0.5) * 200;
    tensor[i + 4 * N] = (rand() - 0.5) * 200;
  }
  const refCorners = (t) => {
    const edges = [null, null, null, null];
    for (let i = 257; i < N - 257; i++) {
      if (t[i] < -2.197 || [-257, -256, -255, -1, 1, 255, 256, 257].some((d) => t[i + d] > t[i])) continue;
      let x = ((i % 256) + t[i + N]) / 256,
        y = ((i >> 8) + t[i + N * 2]) / 256;
      let dx = (t[i + N * 3] - t[i + N]) / 256,
        dy = (t[i + N * 4] - t[i + N * 2]) / 256;
      const vertical = Math.abs(dy) > Math.abs(dx);
      if (vertical) {
        [x, y] = [y, x];
        [dx, dy] = [dy, dx];
      }
      if (Math.abs(dx) < 0.24 || Math.abs(dy / dx) > 0.55) continue;
      const m = dy / dx,
        b = y - m * x,
        mid = b + 0.5 * m;
      if (Math.abs(0.5 - mid) < 0.15) continue;
      const slot = (vertical ? 2 : 0) + Number(mid > 0.5);
      const score = (Math.abs(dx) * (0.2 + Math.abs(mid - 0.5)) ** 2) / (1 + 0.05 * Math.exp(-t[i]));
      if (!edges[slot] || edges[slot].score < score) edges[slot] = { m, b, score };
    }
    return [
      [0, 2],
      [0, 3],
      [1, 3],
      [1, 2],
    ].map(([row, col]) => {
      const a = edges[row] || { m: 0, b: row ? 0.96 : 0.04 },
        b = edges[col] || { m: 0, b: col === 3 ? 0.96 : 0.04 };
      const x = (b.m * a.b + b.b) / (1 - b.m * a.m);
      return [x, a.m * x + a.b].map((v) => Math.max(0, Math.min(1, v)));
    });
  };
  assert.deepEqual(board.corners(tensor), refCorners(tensor));
  assert.deepEqual(board.corners(new Float32Array(5 * N).fill(-5)), [
    [0.04, 0.04],
    [0.96, 0.04],
    [0.96, 0.96],
    [0.04, 0.96],
  ]);

  // rectify() parity across skewed, aligned, tiny (<24), band-boundary (49, 97), and dark (<100) tiles
  const SW = 220,
    SH = 180;
  const srcCanvas = new MockElement("canvas");
  srcCanvas.width = SW;
  srcCanvas.height = SH;
  const srcImg = srcCanvas.getContext("2d")._ensure();
  for (let y = 0; y < SH; y++) {
    for (let x = 0; x < SW; x++) {
      const p = (y * SW + x) * 4;
      // Mix dark shadow (<100), slope, and bright white (255) regions
      const base = x < 60 ? 60 + (y >> 2) : x > 160 ? 255 : 110 + ((x + y) % 130);
      srcImg.data[p] = Math.min(255, base);
      srcImg.data[p + 1] = Math.min(255, Math.max(0, base - ((x * 7 + y) % 40)));
      srcImg.data[p + 2] = Math.min(255, Math.max(0, base - ((x + y * 5) % 60)));
      srcImg.data[p + 3] = 255;
    }
  }

  function refRectify(src, points, clean) {
    const p = points.map(([x, y]) => [x * (src.width - 1), y * (src.height - 1)]);
    const lengths = p.map(([x, y], i) => {
      const [a, b] = p[(i + 1) % 4];
      return Math.hypot(a - x, b - y);
    });
    const [[x, y], [a, b], [c, d], [e, f]] = p;
    const det = (a - c) * (f - d) - (e - c) * (b - d),
      u = x - a + c - e,
      v = y - b + d - f;
    const g = (u * (f - d) - v * (e - c)) / det,
      h = (v * (a - c) - u * (b - d)) / det;
    const width = Math.max(lengths[0], lengths[2]),
      height = Math.max(lengths[1], lengths[3]);
    const scale = Math.min(1, 2400 / Math.max(width, height));
    const w = Math.max(2, Math.round(width * scale)),
      k = Math.max(2, Math.round(height * scale));
    const data = src.getContext("2d").getImageData(0, 0, src.width, src.height).data;
    const out = new Uint8ClampedArray(w * k * 4);
    const stride = Math.ceil(w / 48),
      rows = Math.ceil(k / 48),
      light = new Uint8Array(stride * rows);
    for (let j = 0; j < k; j++)
      for (let i = 0; i < w; i++) {
        const s = i / (w - 1),
          t = j / (k - 1),
          z = 1 + g * s + h * t;
        const px = Math.round((x + ((1 + g) * a - x) * s + ((1 + h) * e - x) * t) / z),
          py = Math.round((y + ((1 + g) * b - y) * s + ((1 + h) * f - y) * t) / z);
        const index = 4 * (j * w + i),
          offset = 4 * (py * src.width + px);
        for (let ch = 0; ch < 4; ch++) out[index + ch] = data[offset + ch];
        const cell = Math.floor(j / 48) * stride + Math.floor(i / 48);
        light[cell] = Math.max(light[cell], Math.min(data[offset], data[offset + 1], data[offset + 2]));
      }
    if (clean)
      for (let j = 0; j < k; j++)
        for (let i = 0; i < w; i++) {
          const sx = Math.max(0, i / 48 - 0.5),
            sy = Math.max(0, j / 48 - 0.5);
          const l = Math.floor(sx),
            r = Math.min(l + 1, stride - 1),
            top = Math.floor(sy),
            bottom = Math.min(top + 1, rows - 1);
          const fx = sx - l,
            fy = sy - top;
          const bg =
            (light[top * stride + l] * (1 - fx) + light[top * stride + r] * fx) * (1 - fy) +
            (light[bottom * stride + l] * (1 - fx) + light[bottom * stride + r] * fx) * fy;
          const index = 4 * (j * w + i);
          for (let ch = 0; ch < 3; ch++)
            out[index + ch] = ((out[index + ch] * 266) / Math.max(100, bg) - 30) * 1.1;
        }
    return { w, k, data: out };
  }

  for (const pts of [
    [[0.05, 0.08], [0.95, 0.04], [0.97, 0.93], [0.03, 0.89]], // skewed full
    [[0, 0], [1, 0], [1, 1], [0, 1]], // axis-aligned identity
    [[0.1, 0.1], [0.16, 0.1], [0.16, 0.17], [0.1, 0.17]], // tiny (<24px)
    [[0.1, 0.1], [0.323, 0.1], [0.323, 0.373], [0.1, 0.373]], // 49x49 (band boundary!)
    [[0.05, 0.05], [0.493, 0.06], [0.493, 0.592], [0.05, 0.592]], // ~97x97 (3 bands!)
  ]) {
    for (const clean of [true, false]) {
      const dst = new MockElement("canvas");
      board.rectify(srcCanvas, pts, dst, clean);
      const expected = refRectify(srcCanvas, pts, clean);
      assert.equal(dst.width, expected.w);
      assert.equal(dst.height, expected.k);
      assert.deepEqual(dst._ctx._imageData.data, expected.data);
    }
  }

  // A sample that lands exactly on a half-pixel tie (x = 87.5 for output pixel 892) must round
  // like the reference. Reordering the projective sums or rounding with (v + 0.5) | 0 picks x = 88.
  const tieCanvas = new MockElement("canvas");
  tieCanvas.width = 200;
  tieCanvas.height = 150;
  const tieImg = tieCanvas.getContext("2d")._ensure();
  for (let y = 0; y < 150; y++)
    for (let x = 0; x < 200; x++) {
      const p = (y * 200 + x) * 4;
      tieImg.data[p] = x;
      tieImg.data[p + 1] = y;
      tieImg.data[p + 2] = 120 + ((x * 3 + y) % 136);
      tieImg.data[p + 3] = 255;
    }
  const tiePts = [[0.3, 0.2], [0.7, 0.25], [0.8, 0.85], [0.2, 0.7]];
  for (const clean of [false, true]) {
    const dst = new MockElement("canvas");
    board.rectify(tieCanvas, tiePts, dst, clean);
    const expected = refRectify(tieCanvas, tiePts, clean);
    assert.equal(dst.width, expected.w);
    assert.equal(dst.height, expected.k);
    if (!clean) assert.equal(dst._ctx._imageData.data[892 * 4], 87);
    assert.deepEqual(dst._ctx._imageData.data, expected.data);
  }

  // Degenerate / counter-clockwise quad still rejected
  assert.throws(
    () =>
      board.rectify(
        srcCanvas,
        [
          [0, 0],
          [0, 1],
          [1, 1],
          [1, 0],
        ],
        new MockElement("canvas"),
        true,
      ),
    /clockwise/i,
  );
});

test("local-vision.release frees a canvas, and the image tools use it instead of resizing by hand", async () => {
  const canvas = { width: 640, height: 480 };
  localVision.release(canvas);
  assert.deepEqual(canvas, { width: 0, height: 0 });
  assert.doesNotThrow(() => localVision.release(null));
  const { readFile } = await import("node:fs/promises");
  for (const file of ["photos.js", "workflow-images.js"]) {
    const src = await readFile(new URL("../src/tools/" + file, import.meta.url), "utf8");
    assert.doesNotMatch(src, /\b\w+\.width = 0\b/, file);
  }
});
