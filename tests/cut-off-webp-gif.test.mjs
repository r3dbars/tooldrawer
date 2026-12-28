import test from "node:test";
import assert from "node:assert/strict";
import { cutOffGif, cutOffWebp } from "../src/tools/image-copy.js";
import { cutout } from "../src/tools/local-vision.js";
import { upscale } from "../src/tools/photos.js";
import { diagnosticLog } from "../src/ui/metrics.js";

// Only the layout matters here, so picture data is filler.
const ascii = (s) => new TextEncoder().encode(s);
const join = (...parts) => new Uint8Array(parts.flatMap((p) => [...p]));
const cutAt = (bytes, at) => new Blob([bytes.subarray(0, at)]);

function webpChunk(type, length) {
  const b = new Uint8Array(8 + length + (length & 1)).fill(0xa5);
  b.set(ascii(type));
  new DataView(b.buffer).setUint32(4, length, true);
  return b;
}
function webp(...chunks) {
  const b = join(ascii("RIFF"), [0, 0, 0, 0], ascii("WEBP"), ...chunks);
  new DataView(b.buffer).setUint32(4, b.length - 8, true);
  return b;
}
const extended = webpChunk("VP8X", 10);
extended.set([0, 0, 0, 0, 63, 0, 0, 47, 0, 0], 8); // 64 x 48
const WEBPS = {
  lossy: webp(webpChunk("VP8 ", 901)),
  lossless: webp(webpChunk("VP8L", 640)),
  extended: webp(extended, webpChunk("ICCP", 481), webpChunk("ALPH", 77), webpChunk("VP8 ", 900), webpChunk("EXIF", 60)),
  animated: webp(extended, webpChunk("ANIM", 6), webpChunk("ANMF", 500), webpChunk("ANMF", 500)),
};

const blocks = (...sizes) => join(...sizes.map((n) => [n, ...new Array(n).fill(0xa5)]), [0]);
const gifHead = (colors) => join(ascii("GIF89a"), [64, 0, 48, 0, colors ? 0x81 : 0, 0, 0], new Array(colors ? 12 : 0).fill(9));
const frame = (own, ...sizes) => join([0x2c, 0, 0, 0, 0, 64, 0, 48, 0, own ? 0x82 : 0], new Array(own ? 24 : 0).fill(9), [8], blocks(...sizes));
const control = join([0x21, 0xf9], blocks(4)), loop = join([0x21, 0xff], blocks(11, 3)), note = join([0x21, 0xfe], blocks(255, 40));
const END = [0x3b];
// The bytes up to the end of the first picture, then whatever follows it.
const GIFS = {
  plain: [join(gifHead(true), frame(false, 255, 255, 90)), END],
  "own colors": [join(gifHead(false), control, frame(true, 255, 30)), END],
  "one short block": [join(gifHead(true), frame(false, 57)), END],
  "last block is full": [join(gifHead(true), frame(false, 255, 255)), END],
  animated: [join(gifHead(true), loop, note, control, frame(false, 255, 80)), join(control, frame(true, 255, 255, 12), END)],
};

test("a WebP shorter than its own stated length is cut off", async () => {
  for (const [name, bytes] of Object.entries(WEBPS)) {
    assert.equal(await cutOffWebp(new Blob([bytes])), false, name);
    assert.equal(await cutOffWebp(new Blob([bytes, "a note some apps add after the picture"])), false, name + " with a note");
    for (let at = 12; at < bytes.length; at++) assert.equal(await cutOffWebp(cutAt(bytes, at)), true, `${name} cut at byte ${at}`);
  }
});

test("a WebP is settled by its first 12 bytes", async () => {
  const blob = new Blob([WEBPS.extended]);
  let read = 0;
  const file = { size: blob.size, slice(from, to) { const part = blob.slice(from, to); read += part.size; return part; } };
  assert.equal(await cutOffWebp(file), false);
  assert.equal(read, 12);
});

test("a GIF that stops inside its first picture is cut off", async () => {
  for (const [name, [first]] of Object.entries(GIFS)) {
    const full = name === "last block is full";
    for (let at = 6; at < first.length; at++) {
      // One byte short is only the marker that ends the picture. After a full
      // block, more data may have been on its way.
      const whole = at === first.length - 1 && !full;
      assert.equal(await cutOffGif(cutAt(first, at)), !whole, `${name} cut at byte ${at}`);
    }
  }
});

test("a GIF with its whole first picture passes, whatever follows", async () => {
  for (const [name, [first, rest]] of Object.entries(GIFS)) {
    const bytes = join(first, rest);
    for (let at = first.length; at <= bytes.length; at++) assert.equal(await cutOffGif(cutAt(bytes, at)), false, `${name} cut at byte ${at}`);
    assert.equal(await cutOffGif(new Blob([bytes, new Uint8Array(4096)])), false, name + " with zeros after it");
  }
});

test("a large GIF is read in parts, and across their edges", async () => {
  const first = join(gifHead(true), frame(false, ...new Array(600).fill(255), 90)); // over two 64 KB parts
  for (const [bytes, expected] of [[join(first, END), false], [first.subarray(0, 65536), true], [first.subarray(0, 131072), true], [first.subarray(0, -40), true]])
    assert.equal(await cutOffGif(new Blob([bytes])), expected);
});

test("other and unreadable formats are left to the decoder", async () => {
  const jpeg = Uint8Array.of(0xff, 0xd8, 0xff, 0xe0, 0, 16, 1, 2, 3, 4, 5, 6, 7);
  const wav = join(ascii("RIFF"), [0xff, 0xff, 0, 0], ascii("WAVE"));
  const odd = join(gifHead(true), [0x77, 1, 2, 3]);
  for (const bytes of [new Uint8Array(0), ascii("GIF"), ascii("RIFF"), jpeg, wav, odd]) {
    assert.equal(await cutOffWebp(new Blob([bytes])), false);
    assert.equal(await cutOffGif(new Blob([bytes])), false);
  }
});

test("Image Upscaler and Background Remover refuse a cut-off WebP or GIF before decoding it", async (t) => {
  const bitmap = globalThis.createImageBitmap, page = globalThis.document;
  let decoded = 0;
  globalThis.createImageBitmap = async () => { decoded++; return { width: 64, height: 48, close() {} }; };
  globalThis.document = { createElement: () => ({ getContext: () => null }) };
  t.after(() => { globalThis.createImageBitmap = bitmap; globalThis.document = page; });
  const n = diagnosticLog().length;
  const run = (id, bytes, type) => ({ upscale, cutout })[id]({ tool: { id }, signal: new AbortController().signal }, new File([bytes], "Garden party." + type, { type: "image/" + type }));
  const gif = join(...GIFS.animated);
  for (const id of ["upscale", "cutout"]) {
    for (const [kind, bytes] of [["WebP", WEBPS.extended.subarray(0, 700)], ["GIF", gif.subarray(0, 500)]]) {
      await assert.rejects(run(id, bytes, kind.toLowerCase()), (e) => {
        assert.match(e.message, new RegExp(`^This ${kind} is incomplete\\..*choose it again\\.$`));
        // The drawer's Retry opens the file picker for this name.
        assert.equal(e.name, "EncodingError");
        return true;
      });
    }
  }
  assert.equal(decoded, 0);
  const errors = diagnosticLog().slice(n).filter((e) => e.event === "error");
  assert.ok(errors.length > 0);
  for (const e of errors) assert.deepEqual([e.action, e.fields.err_code], ["input_decode", "truncated"]);
  assert.doesNotMatch(JSON.stringify(errors), /Garden/);
  // Whole files, and a GIF cut in a later frame, still reach the decoder.
  for (const id of ["upscale", "cutout"]) {
    for (const [bytes, type] of [[WEBPS.extended, "webp"], [gif, "gif"], [gif.subarray(0, -200), "gif"]]) {
      const before = decoded;
      await assert.rejects(run(id, bytes, type), (e) => !/incomplete/.test(e.message));
      assert.ok(decoded > before, `${id} decodes a whole first picture`);
    }
  }
});
