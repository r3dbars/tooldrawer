import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const read = (name) => readFileSync(new URL("../public/flux/" + name, import.meta.url), "utf8");
function load(globals = {}) {
  const self = {};
  vm.runInNewContext(read("edit.js"), { self, Blob, ...globals });
  return self.fluxEdit;
}
const edit = load();

test("reference preparation preserves every sRGB code in each channel", async () => {
  // A contrast curve can preserve black, middle gray and white. Use a full
  // ramp with distinct channel orders so swaps and midtone shifts show up.
  const data = new Uint8ClampedArray(16 * 16 * 4);
  for (let i = 0; i < 256; i++) data.set([i, 255 - i, i ^ 85, 255], i * 4);
  const mock = load({
    createImageBitmap: async () => ({ width: 16, height: 16, close() {} }),
    OffscreenCanvas: class {
      getContext() { return this; }
      fillRect() {}
      drawImage() {}
      getImageData() { return { data: data.slice() }; }
    },
  });
  const { rgb } = await mock.prepare(new Blob(["synthetic ramp"]));
  assert.equal(rgb.length, 256 * 3);
  for (let i = 0; i < 256; i++) {
    for (let c = 0; c < 3; c++) {
      const code = data[i * 4 + c];
      // Float32 division before normalization can differ by up to 2^-24.
      const expected = 2 * Math.fround(code / 255) - 1;
      assert.ok(Math.abs(rgb[i * 3 + c] - expected) <= 2 ** -24, `pixel ${i}, channel ${c}`);
    }
  }
});

test("reference keeps its own aspect ratio and center crops to the 16px grid", async () => {
  const { width, height, scaledWidth, scaledHeight, left, top } = edit.geometry(1600, 1200);
  assert.deepEqual([width, height, scaledWidth, scaledHeight, left, top], [1168, 880, 1182, 887, 7, 3]);
  assert.throws(() => edit.geometry(15, 200), /16 pixels/);
  await assert.rejects(edit.prepare(new Blob()), /Choose an image/);

  let closed = false;
  const image = { width: 35, height: 21, close: () => { closed = true; } };
  const data = new Uint8ClampedArray(32 * 16 * 4);
  data.set([255, 0, 127, 255, 0, 255, 255, 255]);
  const mock = load({
    createImageBitmap: async (_blob, options) => {
      assert.equal(options.imageOrientation, "from-image");
      return image;
    },
    OffscreenCanvas: class {
      getContext() {
        return {
          fillRect(...args) {
            assert.equal(this.fillStyle, "white");
            assert.deepEqual(args, [0, 0, 32, 16]);
          },
          drawImage(...args) { assert.deepEqual(args, [image, -1, -2, 35, 21]); },
          getImageData: () => ({ data }),
        };
      }
    },
  });
  const { rgb } = await mock.prepare(new Blob(["synthetic"]));
  assert.equal(rgb.length, 32 * 16 * 3);
  assert.deepEqual([...rgb.slice(0, 6)], [1, -1, Math.fround(-1 / 255), -1, 1, 1]);
  assert.equal(closed, true);
});

test("four-axis RoPE positions reset at the output and at the reference", () => {
  const ids = edit.positions(512, 36, 64, { width: 48, height: 32 });
  const at = (n) => [...ids.slice(n * 4, n * 4 + 4)];
  const start = 512 + 36 * 64;
  assert.equal(ids.length, (start + 6) * 4);
  assert.deepEqual(at(511), [0, 0, 0, 511]);
  assert.deepEqual(at(512), [0, 0, 0, 0]);
  assert.deepEqual(at(start - 1), [0, 63, 35, 0]);
  assert.deepEqual(at(start), [10, 0, 0, 0]);
  assert.deepEqual(at(start + 5), [10, 1, 2, 0]);
});

test("packed means invert the decoder's batch norm and spatial layout, ignoring log variance", () => {
  const moments = new Float32Array(6 * 4 * 64).fill(NaN);
  const mean = Float32Array.from({ length: 128 }, (_, i) => i / 10);
  const variance = Float32Array.from(mean, (v) => v * v);
  for (let p = 0; p < 24; p++)
    for (let c = 0; c < 32; c++) moments[p * 64 + c] = p - c / 32;
  const tokens = edit.pack(moments, 6, 4, mean, variance);
  assert.equal(tokens.length, 6 * 128);
  for (let y = 0; y < 4; y++)
    for (let x = 0; x < 6; x++)
      for (let c = 0; c < 32; c++) {
        const j = c * 4 + (y % 2) * 2 + (x % 2);
        const r = Math.floor(y / 2) * 3 + Math.floor(x / 2);
        const value = tokens[r * 128 + j] * Math.sqrt(variance[j] + 0.0001) + mean[j];
        assert.ok(Math.abs(value - moments[(y * 6 + x) * 64 + c]) < 0.00001);
      }
  moments[0] = NaN;
  assert.throws(() => edit.pack(moments, 6, 4, mean, variance), /encode/);
});

test("encoder graph matches every pinned BF16 encoder, quantizer and batch norm tensor", async () => {
  const meta = JSON.parse(read("shapes.json"));
  const used = new Set();
  function weight(key) {
    const [shape, dtype, file] = meta[key];
    assert.equal(dtype, "BF16");
    assert.match(file, /^vae\//);
    used.add(key);
    return shape;
  }
  const picture = { width: 48, height: 32, rgb: new Float32Array(48 * 32 * 3) };
  const result = await edit.encode(picture, {
    meta, put: (a) => a, read: (a) => a, W: weight, bf() {},
    load() {}, flush() {},
    op: (n) => new Float32Array(n),
    mm(x, name, rows, width, stride) {
      const [out, channels, k = 1] = weight(name + ".weight");
      assert.deepEqual(weight(name + ".bias"), [out]);
      assert.equal(stride, name.includes("downsamplers") ? 2 : 1);
      assert.equal(width, Math.sqrt(rows * 1.5));
      assert.equal(x.length, channels * rows * stride ** 2);
      assert.ok(k === 3 || k === 1);
      return new Float32Array(rows * out);
    },
    norm(x, c, name, _mod, _base, _final, groups, active) {
      assert.deepEqual(weight(name + ".weight"), [c]);
      assert.deepEqual(weight(name + ".bias"), [c]);
      assert.equal(groups, 32);
      assert.equal(active, !name.endsWith("group_norm"));
      return x;
    },
    att(q, k, v, n, heads, dim) {
      assert.deepEqual([n, heads, dim], [24, 1, 512]);
      for (const tensor of [q, k, v]) assert.equal(tensor.length, n * dim);
      return q;
    },
    add(x, y) { assert.equal(x.length, y.length); return x; },
  });
  assert.equal(result.length, 6 * meta["x_embedder.weight"][0][1]);
  assert.deepEqual(used, new Set(Object.keys(meta).filter((name) =>
    /^(encoder\.|quant_conv\.|bn\.running_)/.test(name))));
});

test("full-size attention splits queries in order while retaining all keys and values", () => {
  const n = 512 + 4096 + 4096, heads = 24, dim = 128;
  const q = { length: n * heads * dim }, k = {}, v = {};
  let scratch, next = 0;
  const lengths = edit.attention(q, k, v, n, heads, dim, {
    buf: (size) => ({ size }),
    cut(x, start, length) {
      assert.equal(x, q);
      assert.equal(start, next);
      next += length;
      return { length };
    },
    cat: (...chunks) => chunks,
    att(query, keys, values, tokens, h, d, causal, work) {
      assert.equal(keys, k);
      assert.equal(values, v);
      assert.deepEqual([tokens, h, d, causal], [n, heads, dim, false]);
      scratch ??= work;
      assert.equal(work, scratch);
      for (const b of work) assert.ok(b.size >= query.length / d * tokens * 4);
      return query.length;
    },
  });
  assert.ok(lengths.length > 1);
  assert.equal(lengths.reduce((a, b) => a + b), q.length);
  assert.equal(next, q.length);
});

test("oriented portrait is cropped upright and translucent pixels blend over white in sRGB", async () => {
  const bitmap = { width: 19, height: 37, close() {} };
  const file = new Blob(["synthetic rotated photo"], { type: "image/jpeg" });
  const mock = load({
    async createImageBitmap(input, options) {
      assert.equal(input, file);
      return options.imageOrientation === "from-image" ? bitmap : { ...bitmap, width: 37, height: 19 };
    },
    OffscreenCanvas: class {
      constructor(w, h) {
        assert.deepEqual([w, h], [16, 32]);
      }
      getContext(type, options) {
        assert.deepEqual([type, options.colorSpace], ["2d", "srgb"]);
        const data = new Uint8ClampedArray(16 * 32 * 4);
        return {
          fillRect(...rect) {
            assert.equal(this.fillStyle, "white");
            assert.deepEqual(rect, [0, 0, 16, 32]);
            data.fill(255);
          },
          drawImage(image, ...rect) {
            assert.equal(image, bitmap);
            assert.deepEqual(rect, [-1, -2, 19, 37]);
            assert.equal(this.imageSmoothingQuality, "high");
            // Synthetic source-over raster. Leave the transparent corner
            // untouched and blend half-opaque red at the opposite corner.
            data[data.length - 3] *= 127 / 255;
            data[data.length - 2] *= 127 / 255;
          },
          getImageData: () => ({ data }),
        };
      }
    },
  });
  const { width, height, rgb } = await mock.prepare(file);
  assert.deepEqual([width, height], [16, 32]);
  assert.deepEqual([...rgb.slice(0, 3)], [1, 1, 1]);
  assert.deepEqual([...rgb.slice(-3)], [1, Math.fround(-1 / 255), Math.fround(-1 / 255)]);
});

test("reference rounding stays within 4096 tokens in either orientation", () => {
  for (const [w, h] of [[2626, 400], [16385, 99], [8000, 6000], [16, 16], [1024, 1024], [32000, 128]]) {
    for (const [x, y] of [[w, h], [h, w]]) {
      const { width, height, left, top, scaledWidth, scaledHeight } = edit.geometry(x, y);
      assert.ok(width * height <= 1024 ** 2);
      for (const [side, scaled, offset] of [[width, scaledWidth, left], [height, scaledHeight, top]]) {
        assert.ok(side >= 16 && side <= 16384 && side % 16 === 0);
        assert.ok(offset >= 0 && offset === Math.floor((scaled - side) / 2));
      }
    }
  }
  for (const side of [0, NaN, Infinity, -1, 16.5])
    assert.throws(() => edit.geometry(side, 32), /dimensions/);
  assert.throws(() => edit.geometry(60000, 16), /Crop/);
});

test("bad files fail before drawing and oversize files skip decode", async () => {
  let attempts = 0;
  const mock = load({
    createImageBitmap() {
      attempts++;
      throw Error("private decoder detail");
    },
  });
  class LargeBlob extends Blob {
    get size() { return 64 * 1024 ** 2 + 1; }
  }
  await assert.rejects(mock.prepare(new LargeBlob()), /64 MiB/);
  await assert.rejects(mock.prepare({ size: 1 }), /Choose an image/);
  assert.equal(attempts, 0);
  await assert.rejects(mock.prepare(new Blob(["broken"])), /^Error: Could not open the picture\. Try a PNG or JPEG\.$/);
  assert.equal(attempts, 1);
});

test("decoded references close even on oversized input, lost canvas or truncated readback", async () => {
  for (const failure of ["large", "missing", "lost", "short"]) {
    let closed = 0, allocations = 0;
    const mock = load({
      async createImageBitmap() {
        return { width: failure === "large" ? 8001 : 16, height: failure === "large" ? 8000 : 16,
          close() { closed++; } };
      },
      OffscreenCanvas: class {
        getContext() {
          allocations++;
          if (failure === "missing") return null;
          return {
            fillRect() {}, drawImage() {},
            isContextLost: () => failure === "lost",
            getImageData: () => ({ data: new Uint8ClampedArray(failure === "short" ? 4 : 1024) }),
          };
        }
      },
    });
    await assert.rejects(mock.prepare(new Blob(["picture"])), failure === "large" ? /64 megapixels/ : /smaller PNG/);
    assert.equal(allocations, failure === "large" ? 0 : 1);
    assert.equal(closed, 1);
  }
});
