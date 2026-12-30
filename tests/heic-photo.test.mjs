import test from "node:test";
import assert from "node:assert/strict";
import { HEIC_RED } from "./fixtures/heic-red.mjs";
import { heifGrid, heifTileGrid, heifWithIdat, withIrot } from "./heif-build.mjs";
import { decodeHeic, heicUnsupported, openHeic } from "../src/tools/heic-decode.js";
import { parseHevcStill } from "../src/tools/heif.js";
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
        transform() {},
      };
    }
  }
  return MockCanvas;
}

test("decodeHeic stitches a HEVC still through WebCodecs and keeps 300 × 200", async (t) => {
  const MockCanvas = mockCanvas();
  let configured;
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
    configure(config) { configured = config; }
    decode({ timestamp }) {
      this.output({ timestamp, width: 300, height: 200, close() {} });
    }
    flush() { return Promise.resolve(); }
    close() {}
  };
  t.after(() => Object.assign(globalThis, prev));

  const image = await decodeHeic(HEIC_RED);
  assert.equal(image.width, 300);
  assert.equal(image.height, 200);
  assert.deepEqual(configured.colorSpace, { matrix: "smpte170m", fullRange: true });

  // Naming the matrix alone would hide a wide-gamut photo's other colors.
  const wide = HEIC_RED.slice(), tag = Buffer.from(wide).indexOf("nclx");
  wide[tag + 5] = 12;
  wide[tag + 7] = 13;
  await decodeHeic(wide);
  assert.deepEqual(configured.colorSpace, { primaries: "smpte432", transfer: "iec61966-2-1", matrix: "smpte170m", fullRange: true });

  const other = HEIC_RED.slice();
  const pos = Buffer.from(other).indexOf("nclx");
  other[pos + 9] = 1;
  await decodeHeic(other);
  assert.equal(configured.colorSpace, undefined, "leave other matrices to the decoder");
  globalThis.VideoDecoder.isConfigSupported = async () => ({ supported: false });
  await decodeHeic(HEIC_RED);
  assert.equal(configured.colorSpace, undefined, "keep the basic config when colour overrides are unsupported");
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
    decode({ timestamp }) { this.output({ timestamp, width: 300, height: 200, close() {} }); }
    flush() { return Promise.resolve(); }
    close() {}
  };
  t.after(() => Object.assign(globalThis, prev));

  const image = await decodeHeic(withIrot(HEIC_RED, 1));
  assert.equal(image.width, 200);
  assert.equal(image.height, 300);
});

function observeFrames(t) {
  const { VideoDecoder, EncodedVideoChunk, OffscreenCanvas, createImageBitmap } = globalThis;
  t.after(() => Object.assign(globalThis, { VideoDecoder, EncodedVideoChunk, OffscreenCanvas, createImageBitmap }));
  const seen = { draws: [], moves: [], open: 0, peak: 0 };
  globalThis.EncodedVideoChunk = class { constructor(init) { Object.assign(this, init); } };
  globalThis.createImageBitmap = async canvas => canvas;
  globalThis.OffscreenCanvas = class extends mockCanvas() {
    getContext() {
      return {
        ...super.getContext(),
        transform(...move) { seen.moves.push(move); },
        drawImage(_, ...rect) { seen.draws.push(rect); },
      };
    }
  };
  globalThis.VideoDecoder = class {
    constructor({ output }) { this.output = output; }
    configure() {}
    decode({ timestamp }) {
      seen.peak = Math.max(seen.peak, ++seen.open);
      this.output({ timestamp, close() { seen.open--; } });
    }
    async flush() {}
    close() {}
  };
  return seen;
}

test("a HEIC clean aperture can be offset and rotated without stretching the padded row", async t => {
  const seen = observeFrames(t);
  const bytes = heifWithIdat({ rotation: 90, clap: [29, 1, 21, 1, 1, 2, -1, 2] });
  const image = await decodeHeic(bytes);
  assert.deepEqual([image.width, image.height], [21, 29]);
  assert.deepEqual(seen.moves, [[0, -1, 1, 0, 0, 29], [1, 0, 0, 1, -2, -1]]);
  assert.deepEqual(seen.draws, [[0, 0, 32, 24]]);
});

test("scaled HEIC tiles share exact pixel edges and release each frame before decoding the next", async t => {
  const seen = observeFrames(t);
  const [tile] = parseHevcStill(HEIC_RED).tiles;
  const image = await decodeHeic(heifTileGrid(tile, { cols: 3, rows: 3 }), { maxSide: 298 });
  assert.deepEqual([image.width, image.height], [298, 199]);
  assert.equal(seen.draws.length, 9);
  const pixels = new Uint8Array(image.width * image.height);
  for (const [x, y, width, height] of seen.draws) {
    assert.ok(x + width <= image.width && y + height <= image.height);
    for (let j = y; j < y + height; j++) {
      for (let i = x; i < x + width; i++) pixels[j * image.width + i]++;
    }
  }
  assert.ok(pixels.every(count => count === 1), "no one-pixel holes or overlap");
  assert.equal(seen.open, 0);
  assert.equal(seen.peak, 1);
});

for (const failure of ["empty", "configure", "decode", "flush", "callback"]) {
  test(`decodeHeic rejects a failed or empty frame and releases the decoder (${failure})`, async t => {
    const saved = { VideoDecoder: globalThis.VideoDecoder, EncodedVideoChunk: globalThis.EncodedVideoChunk, OffscreenCanvas: globalThis.OffscreenCanvas };
    globalThis.OffscreenCanvas = mockCanvas();
    t.after(() => Object.assign(globalThis, saved));
    let closes = 0, frames = 0;
    globalThis.EncodedVideoChunk = class { constructor(init) { Object.assign(this, init); } };
    globalThis.VideoDecoder = class {
      constructor(callbacks) { Object.assign(this, callbacks); }
      configure() { if (failure === "configure") throw Error("unsupported"); }
      decode({ timestamp }) {
        if (failure === "decode") throw Error("bad sample");
        if (failure !== "empty") this.output({ timestamp, close() { frames++; } });
      }
      async flush() {
        if (failure === "callback") this.error(Error("empty stream"));
        if (failure === "flush" || failure === "callback") throw Error("aborted");
      }
      close() { closes++; }
    };
    // The stand-in only queues microtasks. A pending result on the next turn
    // would leave the photo picker busy indefinitely.
    const decoding = decodeHeic(HEIC_RED).then(() => "success", e => e.name);
    const nextTurn = new Promise(resolve => setImmediate(() => resolve("pending")));
    assert.equal(await Promise.race([decoding, nextTurn]), "HeicUnsupportedError");
    assert.equal(closes, 1);
    assert.equal(frames, failure === "callback" || failure === "flush" ? 1 : 0);
  });
}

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
    decode({ timestamp }) { this.output({ timestamp, width: 300, height: 200, close() {} }); }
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

// Decode a tiled photo with a stand-in decoder and record what it was asked for.
async function decodeGrid(options, { drop = 0, maxSide } = {}) {
  const seen = { decoders: 0, configs: [], open: 0, mostOpen: 0, drawn: [], moves: [] };
  const names = ["VideoDecoder", "EncodedVideoChunk", "OffscreenCanvas", "createImageBitmap"];
  const prev = names.map((name) => globalThis[name]);
  globalThis.EncodedVideoChunk = class { constructor(init) { Object.assign(this, init); } };
  globalThis.OffscreenCanvas = class {
    constructor(width, height) { Object.assign(this, { width, height }); }
    getContext() {
      return {
        drawImage: (source, ...box) => { if (source.frame) seen.drawn.push(box); },
        transform: (...move) => seen.moves.push(move),
      };
    }
  };
  globalThis.createImageBitmap = async (c) => c;
  globalThis.VideoDecoder = class {
    constructor({ output }) { this.output = output; this.state = "unconfigured"; this.queue = []; seen.decoders++; }
    configure(config) { this.state = "configured"; seen.configs.push(config); }
    decode(chunk) { this.queue.push(chunk.timestamp); }
    async flush() {
      for (const timestamp of this.queue.slice(drop)) {
        seen.mostOpen = Math.max(seen.mostOpen, ++seen.open);
        this.output({ frame: true, timestamp, close: () => seen.open-- });
      }
    }
    close() { this.state = "closed"; }
  };
  try {
    return { image: await decodeHeic(heifGrid(options), { maxSide }), seen };
  } finally {
    names.forEach((name, i) => { globalThis[name] = prev[i]; });
  }
}

test("one decoder reads every tile and holds one at a time", async () => {
  const { image, seen } = await decodeGrid({ rows: 7, cols: 13, width: 8064, height: 6048, rotation: 270 }, { maxSide: 4096 });
  assert.deepEqual([image.width, image.height], [3072, 4096]);
  assert.equal(seen.decoders, 1);
  assert.equal(seen.configs.length, 1);
  assert.equal(seen.drawn.length, 91);
  assert.equal(seen.mostOpen, 1);
  assert.equal(seen.open, 0);
});

test("tiles scaled to fit still meet, with no gap and no overlap", async () => {
  const { seen } = await decodeGrid({ rows: 6, cols: 6, width: 3745, height: 5333 }, { maxSide: 4096 });
  seen.drawn.forEach(([x, y, w, h], i) => {
    const right = seen.drawn[i + 1], below = seen.drawn[i + 6];
    if (i % 6 < 5) assert.equal(x + w, right[0]);
    if (below) assert.equal(y + h, below[1]);
  });
});

test("a photo with a missing tile fails instead of opening with a hole", async () => {
  await assert.rejects(decodeGrid({ rows: 2, cols: 2, width: 1280, height: 1792 }, { drop: 1 }), { name: "HeicUnsupportedError" });
});

test("only a Display P3 photo tells the decoder its colors", async () => {
  const size = { rows: 1, cols: 1, width: 640, height: 896 };
  const p3 = await decodeGrid({ ...size, profile: "Display P3" });
  assert.deepEqual(p3.seen.configs[0].colorSpace, { primaries: "smpte432", transfer: "iec61966-2-1", matrix: "smpte170m", fullRange: true });
  assert.equal("colorSpace" in (await decodeGrid(size)).seen.configs[0], false);
});

test("a mirrored selfie flips left to right, not upside down", async () => {
  const size = { rows: 1, cols: 1, width: 640, height: 896 };
  assert.deepEqual((await decodeGrid({ ...size, mirror: 1 })).seen.moves, [[-1, 0, 0, 1, 640, 0]]);
  assert.deepEqual((await decodeGrid({ ...size, mirror: 0 })).seen.moves, [[1, 0, 0, -1, 0, 896]]);
});

test("openHeic leaves a file that is not a HEIC to the caller's own error", async () => {
  assert.equal(await openHeic(new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], "broken.jpg", { type: "image/jpeg" })), null);
  await assert.rejects(openHeic(new File([HEIC_RED], "photo.heic")), { name: "HeicUnsupportedError" });
});

test("raster passes a stream to ImageDecoder and draws the rotated frame at its display size", async (t) => {
  const prev = { createImageBitmap: globalThis.createImageBitmap, ImageDecoder: globalThis.ImageDecoder, document: globalThis.document };
  t.after(() => Object.assign(globalThis, prev));
  const Canvas = mockCanvas();
  globalThis.document = { createElement: () => new Canvas() };
  globalThis.createImageBitmap = async () => { throw new Error("native bitmap unavailable"); };
  let source, decoderClosed = false, frameClosed = false;
  const types = [];
  globalThis.ImageDecoder = class {
    constructor({ data, type }) { source = data; types.push(type); }
    async decode() {
      return { image: { displayWidth: 200, displayHeight: 300, codedWidth: 300, codedHeight: 200,
        close() { frameClosed = true; } } };
    }
    close() { decoderClosed = true; }
  };
  const file = new File([withIrot(HEIC_RED, 1)], "turn.heic", { type: "image/heic" });
  const canvas = await raster(file);
  assert.ok(source instanceof ReadableStream);
  assert.deepEqual(new Uint8Array(await new Response(source).arrayBuffer()), withIrot(HEIC_RED, 1));
  assert.deepEqual([canvas.width, canvas.height], [200, 300]);
  assert.ok(decoderClosed && frameClosed);
  await raster(new File([file], "clipboard.HEIF", { type: "application/octet-stream" }));
  assert.deepEqual(types, ["image/heic", "image/heic"]);
});

test("photo size, completeness and decoder selection share a single header read", async (t) => {
  const prev = { createImageBitmap: globalThis.createImageBitmap, OffscreenCanvas: globalThis.OffscreenCanvas };
  t.after(() => Object.assign(globalThis, prev));
  globalThis.OffscreenCanvas = mockCanvas();
  globalThis.createImageBitmap = async () => ({ width: 300, height: 200, close() {} });
  const reads = [];
  class Photo extends File {
    slice(from, to) {
      const part = super.slice(from, to);
      reads.push([from, part.size]);
      return part;
    }
  }
  const photo = new Photo([HEIC_RED, new Uint8Array(600000)], "wide.heic", { type: "image/heic" });
  const dimensions = [];
  await raster(photo, (w, h) => dimensions.push([w, h]), { apart: true });
  assert.deepEqual(dimensions, [[300, 200], [300, 200]], "check both the header and the actual bitmap");
  assert.deepEqual(reads, [[0, 512 * 1024]]);
});
