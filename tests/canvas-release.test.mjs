import test from "node:test";
import assert from "node:assert/strict";
import { imageSize, release } from "../src/tools/local-vision.js";
import { upscale } from "../src/tools/photos.js";

// Synthetic image headers only: no pixel data follows them.
function pngHeader(width, height) {
  const b = new Uint8Array(33);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(b.buffer).setUint32(16, width);
  new DataView(b.buffer).setUint32(20, height);
  return b;
}
function jpegHeader(width, height) {
  // SOI, an APP0 segment of 16 bytes, then a progressive SOF2.
  const app0 = [0xff, 0xe0, 0, 16, ...new Array(14).fill(0)];
  const sof = [0xff, 0xc2, 0, 17, 8, height >> 8, height & 255, width >> 8, width & 255, 3];
  return new Uint8Array([0xff, 0xd8, ...app0, ...sof, ...new Array(10).fill(0)]);
}
const ascii = (s) => [...s].map((c) => c.charCodeAt(0));
function webpHeader(kind, width, height) {
  const b = new Uint8Array(40);
  b.set([...ascii("RIFF"), 0, 0, 0, 0, ...ascii("WEBP"), ...ascii(kind)]);
  const v = new DataView(b.buffer);
  if (kind === "VP8X") {
    v.setUint16(24, (width - 1) & 0xffff, true);
    b[26] = (width - 1) >> 16;
    v.setUint16(27, (height - 1) & 0xffff, true);
    b[29] = (height - 1) >> 16;
  } else if (kind === "VP8L") {
    b[20] = 0x2f;
    v.setUint32(21, ((width - 1) | ((height - 1) << 14)) >>> 0, true);
  } else {
    b.set([0x9d, 0x01, 0x2a], 23);
    v.setUint16(26, width, true);
    v.setUint16(28, height, true);
  }
  return b;
}

test("imageSize reads dimensions from PNG, JPEG, GIF and WebP headers", () => {
  assert.deepEqual(imageSize(pngHeader(4000, 3000)), { width: 4000, height: 3000 });
  assert.deepEqual(imageSize(jpegHeader(6000, 4500)), { width: 6000, height: 4500 });
  const gif = new Uint8Array([...ascii("GIF89a"), 0x40, 0x01, 0xf0, 0x00]);
  assert.deepEqual(imageSize(gif), { width: 320, height: 240 });
  assert.deepEqual(imageSize(webpHeader("VP8X", 5000, 70000)), { width: 5000, height: 70000 });
  assert.deepEqual(imageSize(webpHeader("VP8L", 1500, 900)), { width: 1500, height: 900 });
  assert.deepEqual(imageSize(webpHeader("VP8 ", 800, 600)), { width: 800, height: 600 });
});

test("imageSize returns null for unknown or cut-off headers", () => {
  assert.equal(imageSize(new Uint8Array(0)), null);
  assert.equal(imageSize(new Uint8Array(ascii("not an image at all"))), null);
  assert.equal(imageSize(pngHeader(10, 10).subarray(0, 20)), null);
  assert.equal(imageSize(jpegHeader(10, 10).subarray(0, 12)), null);
});

test("an oversized image is refused from its header before any decode", async () => {
  // No DOM in node: reaching decode or a canvas would throw a ReferenceError.
  const bytes = pngHeader(8000, 8000);
  const file = { size: bytes.length, type: "image/png", name: "Example Harbor.png", slice: () => new Blob([bytes]) };
  const ctx = { tool: { id: "upscale" }, signal: new AbortController().signal };
  await assert.rejects(upscale(ctx, file), /Try a smaller crop/);
});

test("release empties a canvas and ignores a missing one", () => {
  const canvas = { width: 3200, height: 2400 };
  release(canvas);
  assert.deepEqual(canvas, { width: 0, height: 0 });
  assert.doesNotThrow(() => release(undefined));
});
