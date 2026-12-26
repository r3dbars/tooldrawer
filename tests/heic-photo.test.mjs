import test from "node:test";
import assert from "node:assert/strict";
import { HEIC_RED } from "./fixtures/heic-red.mjs";
import { withIrot } from "./heif-build.mjs";
import { decodeHeic, heicUnsupported } from "../src/tools/heic-decode.js";
import { raster } from "../src/tools/local-vision.js";

function mockCanvas() {
  class MockCanvas {
    constructor(w = 0, h = 0) {
      this.width = w;
      this.height = h;
    }
    getContext() {
      return {
        drawImage() {},
        translate() {},
        rotate() {},
        scale() {},
        setTransform() {},
      };
    }
  }
  return MockCanvas;
}

test("decodeHeic stitches a HEVC still through WebCodecs and keeps 300 × 200", async (t) => {
  const MockCanvas = mockCanvas();
  const prev = {
    VideoDecoder: globalThis.VideoDecoder,
    EncodedVideoChunk: globalThis.EncodedVideoChunk,
    OffscreenCanvas: globalThis.OffscreenCanvas,
    createImageBitmap: globalThis.createImageBitmap,
    document: globalThis.document,
  };
  globalThis.EncodedVideoChunk = class {
    constructor(init) { Object.assign(this, init); }
  };
  globalThis.OffscreenCanvas = MockCanvas;
  globalThis.createImageBitmap = async (c) => ({ width: c.width, height: c.height, close() {} });
  globalThis.VideoDecoder = class {
    static async isConfigSupported(config) {
      assert.match(config.codec, /^hvc1\./);
      return { supported: true, config };
    }
    constructor({ output }) { this.output = output; }
    configure() {}
    decode() {
      this.output({ width: 300, height: 200, close() {} });
    }
    flush() { return Promise.resolve(); }
    close() {}
  };
  t.after(() => Object.assign(globalThis, prev));

  const image = await decodeHeic(HEIC_RED);
  assert.equal(image.width, 300);
  assert.equal(image.height, 200);
});

test("decodeHeic applies irot so a 90° still is 200 × 300", async (t) => {
  const MockCanvas = mockCanvas();
  const prev = {
    VideoDecoder: globalThis.VideoDecoder,
    EncodedVideoChunk: globalThis.EncodedVideoChunk,
    OffscreenCanvas: globalThis.OffscreenCanvas,
    createImageBitmap: globalThis.createImageBitmap,
  };
  globalThis.EncodedVideoChunk = class {
    constructor(init) { Object.assign(this, init); }
  };
  globalThis.OffscreenCanvas = MockCanvas;
  globalThis.createImageBitmap = async (c) => ({ width: c.width, height: c.height, close() {} });
  globalThis.VideoDecoder = class {
    static async isConfigSupported() { return { supported: true }; }
    constructor({ output }) { this.output = output; }
    configure() {}
    decode() { this.output({ width: 300, height: 200, close() {} }); }
    flush() { return Promise.resolve(); }
    close() {}
  };
  t.after(() => Object.assign(globalThis, prev));

  const image = await decodeHeic(withIrot(HEIC_RED, 1));
  assert.equal(image.width, 200);
  assert.equal(image.height, 300);
});

test("decodeHeic says when this browser has no HEVC decoder", async (t) => {
  const prev = { VideoDecoder: globalThis.VideoDecoder, EncodedVideoChunk: globalThis.EncodedVideoChunk };
  delete globalThis.VideoDecoder;
  delete globalThis.EncodedVideoChunk;
  t.after(() => Object.assign(globalThis, prev));
  await assert.rejects(decodeHeic(HEIC_RED), (err) => {
    assert.equal(err.name, "HeicUnsupportedError");
    assert.match(err.message, /Safari/);
    return true;
  });
  assert.match(heicUnsupported().message, /export the photo as JPEG/i);
});

test("raster falls back to WebCodecs after native HEIC decode fails", async (t) => {
  const MockCanvas = mockCanvas();
  const prev = {
    createImageBitmap: globalThis.createImageBitmap,
    document: globalThis.document,
    VideoDecoder: globalThis.VideoDecoder,
    EncodedVideoChunk: globalThis.EncodedVideoChunk,
    OffscreenCanvas: globalThis.OffscreenCanvas,
    createObjectURL: URL.createObjectURL,
    revokeObjectURL: URL.revokeObjectURL,
  };
  globalThis.createImageBitmap = async (file) => {
    if (file && file.close) return file;
    throw new Error("no native heic");
  };
  URL.createObjectURL = () => "blob:mock";
  URL.revokeObjectURL = () => {};
  globalThis.document = {
    createElement(tag) {
      const el = {
        tagName: tag.toUpperCase(),
        style: {},
        width: 0,
        height: 0,
        naturalWidth: 0,
        children: [],
        append() {},
        setAttribute() {},
        addEventListener() {},
        getContext() {
          return { drawImage() {}, fillRect() {}, getImageData: () => ({ data: new Uint8ClampedArray(4) }) };
        },
        set src(_v) { queueMicrotask(() => this.onerror?.()); },
      };
      return el;
    },
  };
  globalThis.OffscreenCanvas = MockCanvas;
  globalThis.EncodedVideoChunk = class {
    constructor(init) { Object.assign(this, init); }
  };
  globalThis.VideoDecoder = class {
    static async isConfigSupported() { return { supported: true }; }
    constructor({ output }) { this.output = output; }
    configure() {}
    decode() { this.output({ width: 300, height: 200, close() {} }); }
    flush() { return Promise.resolve(); }
    close() {}
  };
  t.after(() => {
    Object.assign(globalThis, {
      VideoDecoder: prev.VideoDecoder,
      EncodedVideoChunk: prev.EncodedVideoChunk,
      OffscreenCanvas: prev.OffscreenCanvas,
      createImageBitmap: prev.createImageBitmap,
      document: prev.document,
    });
    URL.createObjectURL = prev.createObjectURL;
    URL.revokeObjectURL = prev.revokeObjectURL;
  });
  const file = new File([HEIC_RED], "photo.heic", { type: "image/heic" });
  const canvas = await raster(file);
  assert.equal(canvas.width, 300);
  assert.equal(canvas.height, 200);
});

test("raster uses the native bitmap path for HEIC when the browser can decode it", async (t) => {
  const prev = { createImageBitmap: globalThis.createImageBitmap, document: globalThis.document };
  globalThis.createImageBitmap = async (_file, opts) => {
    assert.equal(opts.imageOrientation, "from-image");
    return { width: 300, height: 200, close() {} };
  };
  globalThis.document = {
    createElement(tag) {
      return {
        tagName: tag.toUpperCase(),
        style: {},
        width: 0,
        height: 0,
        children: [],
        append() {},
        setAttribute() {},
        addEventListener() {},
        getContext() {
          return { drawImage() {}, fillRect() {}, getImageData: () => ({ data: new Uint8ClampedArray(4) }) };
        },
      };
    },
  };
  t.after(() => Object.assign(globalThis, prev));
  const file = new File([HEIC_RED], "photo.heic", { type: "image/heic" });
  const canvas = await raster(file);
  assert.equal(canvas.width, 300);
  assert.equal(canvas.height, 200);
});
