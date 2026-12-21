// Image Upscaler's panel against a mock browser: which model it asks for, the
// pixels it shows and what Save PNG keeps.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as photos from "../src/tools/photos.js";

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
      // No Detail slider: the small model's luminance at a fixed half strength.
      assert.deepEqual(shownInputs(shown).map((n) => n.type), ["number"], "Export width is the only field: no Detail slider");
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
      assert.deepEqual(shownInputs(shown).map((n) => n.type), ["number"], "Export width is the only field: no Detail slider");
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

test("Save PNG keeps the enhanced image at full size, whichever view is showing", async () => {
  const rand = mulberry32(505);
  const sw = 9, sh = 7, W = sw * 3, H = sh * 3;
  const model = new Uint8ClampedArray(W * H * 3).map(() => (rand() * 256) | 0);
  await withMockBrowser(
    async (canvases) => {
      let shown = null, saved = null;
      const ctx = { signal: new AbortController().signal, status() {}, measure() {}, show(...els) { shown = els; }, run(fn) { return fn(ctx); }, cleanup() {} };
      await photos.upscale(ctx, { size: 1000, _fakeBitmap: { width: sw, height: sh, close() {} } });
      const enhanced = new Uint8ClampedArray(canvases.at(-1)._ctx._imageData.data);
      const [original] = shown[0].children, save = shown.at(-1).children[1], width = shown.at(-2).children[0];
      original.onclick();
      assert.equal(save.disabled, false, "Save PNG stays enabled while Original is showing");
      assert.equal(width.disabled, false, "so does Export width");
      // Take the pixels at the encoder, then stop before a real download.
      const create = document.createElement;
      document.createElement = (tag) => {
        const el = create(tag);
        el.toBlob = () => {
          saved = { width: el.width, height: el.height, data: new Uint8ClampedArray(el._ctx._imageData.data) };
          throw Error("stop at the encoder");
        };
        return el;
      };
      await assert.rejects(save.onclick(), /stop at the encoder/);
      assert.deepEqual([saved.width, saved.height], [W, H]);
      assert.deepEqual(saved.data, enhanced);
      // A smaller Export width saves that size.
      width.value = "18";
      width.oninput();
      await assert.rejects(save.onclick(), /stop at the encoder/);
      assert.deepEqual([saved.width, saved.height], [18, 14]);
    },
    (w) => queueMicrotask(() => w.onmessage({ data: { result: { pixels: model, model: "enhance", backend: "wasm" } } })),
  );
});
