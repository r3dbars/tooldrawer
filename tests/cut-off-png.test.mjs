import { createRequire } from "node:module";
import test from "node:test";
import assert from "node:assert/strict";
import { cutOffPng } from "../src/tools/image-copy.js";
import { cutout, raster } from "../src/tools/local-vision.js";
import { upscale } from "../src/tools/photos.js";
import { diagnosticLog } from "../src/ui/metrics.js";

const sharp = createRequire(new URL("../packages/tooldrawer/package.json", import.meta.url))("sharp");
// A real photo, for the checks that read its checksums.
const photo = () => sharp({ create: { width: 64, height: 48, channels: 4, background: "teal" } }).png().toBuffer();

// Only the layout matters here, so chunk contents and checksums are filler.
function chunk(type, length = 0) {
  const b = new Uint8Array(12 + length).fill(0xa5);
  new DataView(b.buffer).setUint32(0, length);
  b.set(new TextEncoder().encode(type), 4);
  return b;
}
const header = chunk("IHDR", 13);
new DataView(header.buffer).setUint32(8, 64);
new DataView(header.buffer).setUint32(12, 48);
const start = [Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a), header];
const data = [chunk("IDAT", 8192), chunk("IDAT", 8192), chunk("IDAT", 500)];
const whole = new Blob([...start, ...data, chunk("IEND")], { type: "image/png" });

test("a whole PNG passes, with or without something after the picture", async () => {
  for (const file of [
    whole,
    new Blob([whole, "a note some apps add after the picture"]),
    new Blob([whole, new Uint8Array(4096)]),
    new Blob([...start, ...data, chunk("tEXt", 40), chunk("IEND")]),
    // Every chunk with pixels arrived. Only the end marker's checksum is short.
    whole.slice(0, -4),
  ]) assert.equal(await cutOffPng(file), false);
});

test("a PNG that stops before its end is cut off", async () => {
  const pixels = whole.size - 12;
  for (const at of [8, 33, 40, 5000, 33 + 8204, pixels - 1, pixels, pixels + 4])
    assert.equal(await cutOffPng(whole.slice(0, at)), true, "cut at byte " + at);
  // Some copies reserve the full size first and fill it in.
  assert.equal(await cutOffPng(new Blob([whole.slice(0, 9000), new Uint8Array(whole.size - 9000)])), true);
});

test("a fallback image can load its header and still fail to decode its pixels", async t => {
  const bitmap = globalThis.createImageBitmap, page = globalThis.document;
  let drawn = false, decoded = false;
  globalThis.createImageBitmap = async () => { throw new DOMException("bad image", "InvalidStateError"); };
  globalThis.document = { createElement: tag => tag === "img" ? {
    naturalWidth: 64, naturalHeight: 48,
    set src(value) { this.onload(); },
    async decode() { decoded = true; throw new DOMException("private-name.png", "EncodingError"); },
  } : { getContext: () => ({ drawImage() { drawn = true; } }) } };
  t.after(() => { globalThis.createImageBitmap = bitmap; globalThis.document = page; });
  await assert.rejects(raster(new Blob([await photo()])), { code: "decode_failed", message: /^Could not open this photo\. Try a JPG/ });
  assert.equal(decoded, true);
  assert.equal(drawn, false);
});

test("a PNG with damaged pixels is refused even when an <img> would draw it", async t => {
  const bitmap = globalThis.createImageBitmap, page = globalThis.document;
  let drawn = 0;
  globalThis.createImageBitmap = async () => { throw new DOMException("bad image", "InvalidStateError"); };
  globalThis.document = { createElement: tag => tag === "img" ? {
    naturalWidth: 64, naturalHeight: 48,
    set src(value) { this.onload(); },
    async decode() {},
  } : { getContext: () => ({ drawImage() { drawn++; } }) } };
  t.after(() => { globalThis.createImageBitmap = bitmap; globalThis.document = page; });
  const good = await photo();
  const bad = Buffer.from(good), at = bad.indexOf("IDAT");
  bad.fill(0, at + 4, at + 4 + bad.readUInt32BE(at - 4));
  await assert.rejects(raster(new Blob([bad])), { code: "decode_failed", message: /^Could not open this photo\. Try a JPG/ });
  assert.equal(drawn, 0);
  // A browser that cannot make a bitmap from a sound photo still uses the <img>.
  await raster(new Blob([good]));
  assert.equal(drawn, 1);
});

test("other files are left to the decoder", async () => {
  for (const bytes of [[], [0x89, 0x50], [0xff, 0xd8, 0xff, 0xe0, 0, 16, 1, 2, 3]])
    assert.equal(await cutOffPng(new Blob([Uint8Array.from(bytes)])), false);
});

test("a whole PNG is settled by its first and last bytes", async () => {
  let read = 0;
  const file = { slice: (from, to) => { const part = whole.slice(from, to); read += part.size; return part; } };
  assert.equal(await cutOffPng(file), false);
  assert.equal(read, 20);
});

test("checking for a PNG end before trailing data skips large pixel chunks", async () => {
  const blob = new Blob([...start, chunk("IDAT", 2 ** 20), chunk("IEND"), "notes"]);
  let read = 0;
  const file = { size: blob.size, slice(from, to) {
    const part = blob.slice(from, to);
    read += part.size;
    return part;
  } };
  assert.equal(await cutOffPng(file), false);
  assert.ok(read < 70000);
});

test("Image Upscaler and Background Remover refuse a cut-off PNG before decoding it", async (t) => {
  const bitmap = globalThis.createImageBitmap, page = globalThis.document;
  let decoded = 0;
  globalThis.createImageBitmap = async () => { decoded++; return { width: 64, height: 48, close() {} }; };
  globalThis.document = { createElement: () => ({ getContext: () => null }) };
  t.after(() => { globalThis.createImageBitmap = bitmap; globalThis.document = page; });
  const n = diagnosticLog().length;
  for (const [id, run] of [["upscale", upscale], ["cutout", cutout]]) {
    const ctx = { tool: { id }, signal: new AbortController().signal };
    await assert.rejects(run(ctx, new File([whole.slice(0, 9000)], "Garden party.png", { type: "image/png" })), (e) => {
      assert.match(e.message, /PNG is incomplete.*choose it again/);
      // The drawer's Retry opens the file picker for this name.
      assert.equal(e.name, "EncodingError");
      return true;
    });
  }
  // The same failure twice within two seconds is one report.
  const errors = diagnosticLog().slice(n).filter((e) => e.event === "error");
  assert.equal(errors.length, 1);
  assert.equal(errors[0].action, "input_decode");
  assert.equal(errors[0].fields.err_code, "truncated");
  assert.doesNotMatch(JSON.stringify(errors), /Garden/);
  assert.equal(decoded, 0);
});
