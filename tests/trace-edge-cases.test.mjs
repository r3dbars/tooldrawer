import test from "node:test";
import assert from "node:assert/strict";
import { trace } from "../src/tools/photos.js";
import { raster, png } from "../src/tools/local-vision.js";
import { compactWorker } from "../src/tools/compact-worker.js";
import { examples } from "../src/tools/examples.js";
import { diagnosticLog } from "../src/ui/metrics.js";

class MockImageData {
  constructor(w, h, data) {
    this.width = w;
    this.height = h;
    this.data = data || new Uint8ClampedArray(w * h * 4);
  }
}

class MockContext2D {
  constructor(canvas) {
    this.canvas = canvas;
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
    return new MockImageData(w, h, new Uint8ClampedArray(this._ensure().data));
  }
  putImageData(img) {
    this._imageData = img;
  }
  drawImage() {}
  fillRect() {}
}

class MockElement {
  constructor(tag, onGetContext) {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.attributes = new Map();
    this.className = "";
    this.textContent = "";
    this.value = "";
    this.width = 0;
    this.height = 0;
    this._ctx = null;
    this._onGetContext = onGetContext;
  }
  append(...nodes) {
    this.children.push(...nodes);
  }
  setAttribute(k, v) {
    this.attributes.set(k, String(v));
  }
  addEventListener() {}
  getContext(type, opts) {
    if (this._onGetContext) {
      const override = this._onGetContext(this, type, opts);
      if (override !== undefined) return override;
    }
    if (!this._ctx) this._ctx = new MockContext2D(this);
    return this._ctx;
  }
  toBlob(cb) {
    cb(this.width > 0 && this.height > 0 ? new Blob([new Uint8Array([137, 80, 78, 71])], { type: "image/png" }) : null);
  }
}

async function withMockEnv({ onGetContext, onWorkerPost, bitmap, fetchImpl } = {}, fn) {
  const prevDoc = globalThis.document;
  const prevBitmap = globalThis.createImageBitmap;
  const prevWorker = globalThis.Worker;
  const prevCreateUrl = URL.createObjectURL;
  const prevRevokeUrl = URL.revokeObjectURL;
  const prevFetch = globalThis.fetch;
  const canvases = [];
  globalThis.document = {
    createElement(tag) {
      const el = new MockElement(tag, tag === "canvas" ? onGetContext : null);
      if (tag === "canvas") canvases.push(el);
      return el;
    },
  };
  globalThis.createImageBitmap =
    bitmap === null
      ? undefined
      : async (src) => {
          if (typeof bitmap === "function") return bitmap(src);
          return src?._fakeBitmap || { width: 32, height: 32, close() {} };
        };
  URL.createObjectURL = () => "blob:mock";
  URL.revokeObjectURL = () => {};
  if (fetchImpl) globalThis.fetch = fetchImpl;
  globalThis.Worker = class {
    constructor() {
      this.onmessage = null;
      this.onerror = null;
      this.terminated = false;
    }
    postMessage(msg, transfer) {
      onWorkerPost?.(this, msg, transfer);
    }
    terminate() {
      this.terminated = true;
    }
  };
  try {
    return await fn(canvases);
  } finally {
    globalThis.document = prevDoc;
    globalThis.createImageBitmap = prevBitmap;
    globalThis.Worker = prevWorker;
    URL.createObjectURL = prevCreateUrl;
    URL.revokeObjectURL = prevRevokeUrl;
    globalThis.fetch = prevFetch;
  }
}

function makeCtx(controller = new AbortController()) {
  const cleanups = [];
  let shown = null;
  const ctx = {
    tool: { id: "trace" },
    signal: controller.signal,
    status() {},
    measure() {},
    show(...nodes) {
      shown = nodes;
    },
    run(work) {
      return work(ctx);
    },
    cleanup(fn) {
      cleanups.push(fn);
    },
    get shown() {
      return shown;
    },
    dispose() {
      for (const fn of cleanups.splice(0)) fn();
    },
  };
  return ctx;
}

test("trace rejects null/missing file with empty_input Error, never TypeError", async () => {
  const n = diagnosticLog().length;
  const ctx = makeCtx();
  await assert.rejects(trace(ctx, null), (err) => {
    assert.equal(err.name, "Error");
    assert.equal(err.code, "empty_input");
    return true;
  });
  const errors = diagnosticLog().slice(n).filter((e) => e.event === "error");
  assert.equal(errors.length, 1);
  assert.equal(errors[0].fields.err_name, "Error");
  assert.equal(errors[0].fields.err_code, "empty_input");
});

test("trace handles null 2D context in fit() without TypeError and releases original canvas", async () => {
  let canvasCount = 0;
  await withMockEnv(
    {
      onGetContext() {
        canvasCount++;
        // 1st canvas is raster()'s original; 2nd canvas is fit()'s resized photo.
        if (canvasCount === 2) return null;
      },
    },
    async (canvases) => {
      const ctx = makeCtx();
      await assert.rejects(trace(ctx, { _fakeBitmap: { width: 64, height: 64, close() {} } }), (err) => {
        assert.equal(err.name, "Error");
        assert.equal(err.code, "out_of_memory");
        return true;
      });
      assert.equal(canvases[0].width, 0, "original canvas released");
      assert.equal(canvases[1].width, 0, "fit canvas released");
    },
  );
});

test("trace handles null 2D context on outline canvas without TypeError and releases canvases", async () => {
  let canvasCount = 0;
  const edges = new Float32Array(32 * 32).fill(0.6);
  await withMockEnv(
    {
      onGetContext() {
        canvasCount++;
        // 1 = raster, 2 = fit, 3 = pixels(photo), 4 = outline.
        if (canvasCount === 4) return null;
      },
      onWorkerPost: (w) => queueMicrotask(() => w.onmessage({ data: { result: edges } })),
    },
    async (canvases) => {
      const ctx = makeCtx();
      await assert.rejects(trace(ctx, { _fakeBitmap: { width: 32, height: 32, close() {} } }), (err) => {
        assert.equal(err.name, "Error");
        assert.equal(err.code, "out_of_memory");
        return true;
      });
      for (const c of canvases) assert.equal(c.width, 0, "all canvases released on failure");
    },
  );
});

test("trace rejects null or truncated worker edge output with inference_failed Error, never TypeError", async () => {
  for (const badResult of [null, undefined, new Float32Array(10)]) {
    await withMockEnv(
      {
        onWorkerPost: (w) => queueMicrotask(() => w.onmessage({ data: { result: badResult } })),
      },
      async (canvases) => {
        const ctx = makeCtx();
        await assert.rejects(trace(ctx, { _fakeBitmap: { width: 32, height: 32, close() {} } }), (err) => {
          assert.equal(err.name, "Error");
          assert.equal(err.code, "inference_failed");
          return true;
        });
        for (const c of canvases) assert.equal(c.width, 0);
      },
    );
  }
});

test("trace guards non-finite slider values and late callbacks after cleanup without TypeError", async () => {
  const edges = new Float32Array(32 * 32).fill(0.75);
  await withMockEnv(
    {
      onWorkerPost: (w) => queueMicrotask(() => w.onmessage({ data: { result: edges } })),
    },
    async (canvases) => {
      const ctx = makeCtx();
      await trace(ctx, { _fakeBitmap: { width: 32, height: 32, close() {} } });
      const outline = ctx.shown[0];
      const detailInput = ctx.shown[1].children[0];
      const inkInput = ctx.shown[2].children[0];
      const saveRow = ctx.shown[3];
      const savePngBtn = saveRow.children[0];
      const savePdfBtn = saveRow.children[1];

      // Non-finite slider values fall back cleanly without crashing.
      detailInput.value = "not-a-number";
      inkInput.value = "NaN";
      assert.doesNotThrow(() => detailInput.oninput());
      assert.ok(outline._ctx._imageData.data[0] < 255, "rendered with default detail/ink");

      // After cleanup (Start over / switch tool), canvases are zeroed and late callbacks stay safe.
      ctx.dispose();
      assert.equal(outline.width, 0);
      assert.equal(canvases[1].width, 0);
      assert.doesNotThrow(() => detailInput.oninput());
      await assert.rejects(savePngBtn.onclick(), (err) => err.name === "Error" && err.code === "invalid_state");
      await assert.rejects(savePdfBtn.onclick(), (err) => err.name === "Error" && err.code === "invalid_state");
    },
  );
});

test("trace handles abort during inference cleanly without calling show() or leaking canvases", async () => {
  const controller = new AbortController();
  await withMockEnv(
    {
      onWorkerPost: () => {
        queueMicrotask(() => controller.abort(new DOMException("Aborted", "AbortError")));
      },
    },
    async (canvases) => {
      const ctx = makeCtx(controller);
      await assert.rejects(trace(ctx, { _fakeBitmap: { width: 32, height: 32, close() {} } }), (err) => err.name === "AbortError");
      assert.equal(ctx.shown, null);
      for (const c of canvases) assert.equal(c.width, 0);
    },
  );
});

test("raster and png reject null/invalid inputs with clean Error instead of TypeError", async () => {
  await withMockEnv({ bitmap: null }, async () => {
    await assert.rejects(raster(null), (err) => err.name === "Error");
    await assert.rejects(raster({ notABlob: true }), (err) => err.name === "Error");
    await assert.rejects(png(null), (err) => err.name === "Error");
    await assert.rejects(png({ width: 0, height: 0, toBlob() {} }), (err) => err.name === "Error");
  });
});

test("examples('trace') handles null 2D context with out_of_memory Error, not TypeError", async () => {
  await withMockEnv(
    {
      onGetContext: () => null,
      fetchImpl: async () => new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { "content-type": "image/webp" } }),
    },
    async (canvases) => {
      const ctx = makeCtx();
      await assert.rejects(examples("trace", ctx), (err) => err.name === "Error" && err.code === "out_of_memory");
      for (const c of canvases) assert.equal(c.width, 0);
    },
  );
});

test("serialized compactWorker guards malformed messages, missing outputs and string throws without TypeError", async () => {
  const src = compactWorker.toString().replace(/await import\([^)]+\)/g, "await __mockImport()");
  const posted = [];
  const mockSelf = {
    postMessage(msg) {
      posted.push(msg);
    },
  };
  let nextRunOutput = {};
  const mockImport = async () => ({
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
        run: async () => {
          if (typeof nextRunOutput === "string") throw nextRunOutput;
          return nextRunOutput;
        },
      }),
    },
  });
  const runWorker = new Function("__mockImport", "self", "caches", "fetch", "Response", `return (${src})()`);
  runWorker(
    mockImport,
    mockSelf,
    undefined,
    async () => new Response(new Uint8Array([1, 2, 3]), { status: 200 }),
    Response,
  );

  // Null message data is ignored cleanly.
  await mockSelf.onmessage({ data: null });
  assert.equal(posted.length, 0);

  // Unknown model type posts a structured error instead of throwing.
  await mockSelf.onmessage({ data: { type: "unknown-tool", input: {} } });
  assert.match(posted.at(-1).error, /Unsupported model/);

  // Zero-size rgb input posts a structured error.
  await mockSelf.onmessage({ data: { type: "trace", input: { width: 0, height: 0, rgb: new Uint8ClampedArray(0) } } });
  assert.match(posted.at(-1).error, /Invalid image input/);

  // Missing output tensor posts a structured error instead of TypeError.
  nextRunOutput = {};
  await mockSelf.onmessage({ data: { type: "trace", input: { width: 2, height: 2, rgb: new Uint8ClampedArray(16) } } });
  assert.match(posted.at(-1).error, /no image output/);

  // Non-Error string throw inside worker is reported cleanly without crashing catch block.
  nextRunOutput = "wasm trap";
  await mockSelf.onmessage({ data: { type: "trace", input: { width: 2, height: 2, rgb: new Uint8ClampedArray(16) } } });
  assert.equal(posted.at(-1).error, "wasm trap");
});
