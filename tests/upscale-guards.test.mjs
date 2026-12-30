import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { lumaDiff } from "../src/tools/photo-detail.js";
import { imageSize } from "../src/tools/local-vision.js";
import { busiestSpot, upscale } from "../src/tools/photos.js";
import { MAX_UPSCALE_MB, MAX_UPSCALE_PIXELS, MAX_UPSCALE_SIDE } from "../src/tools/limits.js";
import { heifHeader } from "./heif-build.mjs";

function pngHeader(width, height) {
  const b = new Uint8Array(33);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(b.buffer).setUint32(16, width);
  new DataView(b.buffer).setUint32(20, height);
  return b;
}

function jpegWithLargeAppSegments(width, height, appCount = 6, segmentBytes = 60000) {
  // Each APP1 segment is 2 + segmentBytes; 6 * 60 KB = 360 KB (> 256 KB, < 512 KB).
  const segLen = segmentBytes;
  const total = 2 + appCount * (2 + segLen) + 19;
  const out = new Uint8Array(total);
  let pos = 0;
  out[pos++] = 0xff;
  out[pos++] = 0xd8;
  for (let s = 0; s < appCount; s++) {
    out[pos++] = 0xff;
    out[pos++] = 0xe1;
    out[pos++] = (segLen >> 8) & 0xff;
    out[pos++] = segLen & 0xff;
    pos += segLen - 2;
  }
  out.set([0xff, 0xc0, 0, 17, 8, height >> 8, height & 255, width >> 8, width & 255, 3], pos);
  return out;
}

function heicHeader() {
  const b = new Uint8Array(24);
  b.set([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63]); // ftypheic
  return b;
}

test("lumaDiff allocates a Float32Array instead of Float64Array to halve peak RAM", () => {
  const base = new Uint8ClampedArray([100, 120, 140, 255, 50, 60, 70, 128]);
  const diff = lumaDiff(base, [150, 90]);
  assert.ok(diff instanceof Float32Array);
  assert.equal(diff.length, 2);
});

test("standalone transcript.css does not hide format and size limits on /upscale", () => {
  const css = readFileSync(new URL("../src/ui/craft/transcript.css", import.meta.url), "utf8");
  assert.doesNotMatch(css, /\.pick\s+small:first-child\s*\{\s*display\s*:\s*none/i);
});

test("upscale rejects oversized PNG with actual dimensions in the message", async () => {
  const bytes = pngHeader(4032, 3024);
  const file = { size: bytes.length, type: "image/png", name: "photo.png", slice: () => new Blob([bytes]) };
  const ctx = { tool: { id: "upscale" }, signal: new AbortController().signal };
  await assert.rejects(upscale(ctx, file), (err) => {
    assert.match(err.message, /4032 × 3024 px/);
    assert.match(err.message, /Try a smaller crop/);
    assert.equal(err.code, "too_large");
    return true;
  });
});

for (const [device, value, most] of [
  ["a computer", { userAgent: "Macintosh", platform: "MacIntel", maxTouchPoints: 0 }, MAX_UPSCALE_SIDE ** 2],
  ["a phone", { userAgent: "iPhone", platform: "iPhone", maxTouchPoints: 5 }, MAX_UPSCALE_PIXELS],
  ["a tablet that calls itself a Mac", { userAgent: "Macintosh", platform: "MacIntel", maxTouchPoints: 5 }, MAX_UPSCALE_PIXELS],
]) test("on " + device + " upscale takes a photo at every limit and refuses one just past any of them", async t => {
  const real = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", { configurable: true, value });
  t.after(() => real ? Object.defineProperty(globalThis, "navigator", real) : delete globalThis.navigator);
  const ctx = { tool: { id: "upscale" }, signal: new AbortController().signal };
  const open = (width, height, size = 1000) => upscale(ctx, { size, type: "image/png", name: "photo.png", slice: () => new Blob([pngHeader(width, height)]) });
  const side = MAX_UPSCALE_SIDE, rows = Math.floor(most / side), size = MAX_UPSCALE_MB * 1e6;
  // There is no page here, so a photo that passes the checks stops at decoding.
  await assert.rejects(open(side, rows, size), { name: "ReferenceError" });
  for (const past of [[side + 1, 10], [10, side + 1], [side, rows + 1], [10, 10, size + 1]])
    await assert.rejects(open(...past), { code: "too_large" }, past.join(" × "));
});

test("a zoomed preview opens on the detail, not on an empty part", () => {
  const width = 240, height = 120, data = new Uint8ClampedArray(4 * width * height).fill(255);
  assert.deepEqual(busiestSpot({ data, width, height }), [0, 0], "a plain picture opens in the middle");
  // Lettering in the lower right quarter.
  for (let y = 80; y < 110; y++) for (let x = 170; x < 220; x += 3) data.fill(0, 4 * (y * width + x), 4 * (y * width + x) + 3);
  const [x, y] = busiestSpot({ data, width, height });
  assert.ok(x > .2 && x < .4 && y > .2 && y < .4, x + ", " + y);
  // Detail nobody can see does not count.
  for (let i = 3; i < data.length; i += 4) data[i] = 0;
  assert.deepEqual(busiestSpot({ data, width, height }), [0, 0]);
});

test("precheck reads JPEG SOF past 256 KB metadata and rejects oversized photos before decode", async () => {
  const bytes = jpegWithLargeAppSegments(4000, 3000);
  assert.deepEqual(imageSize(bytes), { width: 4000, height: 3000 });
  const file = {
    size: bytes.length,
    type: "image/jpeg",
    name: "hdr-phone.jpg",
    slice: (start, end) => new Blob([bytes.subarray(start, end)]),
  };
  const ctx = { tool: { id: "upscale" }, signal: new AbortController().signal };
  await assert.rejects(upscale(ctx, file), /4000 × 3000 px.*Try a smaller crop/);
});

test("imageSize returns null cleanly on malformed JPEG segment length", () => {
  const malformed = new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0x00, 0x00, 0xff, 0xc0, 0, 11, 8, 0, 10, 0, 10]);
  assert.equal(imageSize(malformed), null);
});

test("JPEG dimensions require a complete frame header with all declared components", () => {
  for (const marker of [0xc0, 0xc2]) {
    const header = Uint8Array.of(0xff, 0xd8, 0xff, marker, 0, 11, 8, 0, 20, 0, 30, 1, 1, 0x11, 0);
    assert.deepEqual(imageSize(header), { width: 30, height: 20 });
    assert.equal(imageSize(header.slice(0, -1)), null);
    header[11] = 3;
    assert.equal(imageSize(header), null);
    // A short segment must not borrow the width from the next marker.
    assert.equal(imageSize(Uint8Array.of(0xff, 0xd8, 0xff, marker, 0, 6, 8, 0, 1, 4, 0xff, 0xd9)), null);
  }
});

test("upscale rejects huge HEIC photos before full decode", async () => {
  const bytes = heicHeader();
  const bigHeic = {
    size: 2_500_000,
    type: "image/heic",
    name: "camera.heic",
    slice: () => new Blob([bytes]),
  };
  const ctx = { tool: { id: "upscale" }, signal: new AbortController().signal };
  await assert.rejects(upscale(ctx, bigHeic), (err) => {
    assert.match(err.message, /Try a smaller crop/);
    assert.equal(err.code, "too_large");
    return true;
  });
});

test("upscale rejects an oversized HEIC from ispe even when the file is small", async () => {
  const bytes = heifHeader({ width: 4032, height: 3024 });
  assert.deepEqual(imageSize(bytes), { width: 4032, height: 3024 });
  const file = {
    size: bytes.length,
    type: "image/heic",
    name: "phone.heic",
    slice: (start, end) => new Blob([bytes.subarray(start, end ?? bytes.length)]),
  };
  const ctx = { tool: { id: "upscale" }, signal: new AbortController().signal };
  await assert.rejects(upscale(ctx, file), (err) => {
    assert.match(err.message, /4032 × 3024 px/);
    assert.equal(err.code, "too_large");
    return true;
  });
});

test("upscale releases photo canvas on early failure and guards saveButton status and disposal", async (t) => {
  const prevDoc = globalThis.document;
  const prevBitmap = globalThis.createImageBitmap;
  const prevWorker = globalThis.Worker;
  const prevCreateUrl = URL.createObjectURL;
  const prevRevokeUrl = URL.revokeObjectURL;

  const canvases = [];
  let failCreateImageData = false;
  let failResizedDraw = false;

  class MockEl {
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
      this.classList = { toggle() { return false; } };
    }
    get valueAsNumber() { return Number(this.value); }
    append(...nodes) { this.children.push(...nodes); }
    setAttribute(k, v) { this.attributes.set(k, String(v)); }
    addEventListener() {}
    getContext() {
      const self = this;
      return {
        imageSmoothingQuality: "low",
        drawImage() {
          if (failResizedDraw && self.width === 12) throw new Error("draw failed");
        },
        getImageData: (x, y, w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
        createImageData: (w, h) => {
          if (failCreateImageData) throw new Error("oom");
          return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
        },
        putImageData() {},
      };
    }
    toBlob(cb) {
      cb(new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" }));
    }
  }

  globalThis.document = {
    createElement(tag) {
      const el = new MockEl(tag);
      if (tag === "canvas") canvases.push(el);
      return el;
    },
  };
  globalThis.createImageBitmap = async () => ({ width: 8, height: 8, close() {} });
  URL.createObjectURL = () => "blob:mock";
  URL.revokeObjectURL = () => {};
  globalThis.Worker = class {
    postMessage() {
      queueMicrotask(() => this.onmessage({ data: { result: new Uint8ClampedArray(8 * 8 * 48) } }));
    }
    terminate() {}
  };

  t.after(() => {
    globalThis.document = prevDoc;
    globalThis.createImageBitmap = prevBitmap;
    globalThis.Worker = prevWorker;
    URL.createObjectURL = prevCreateUrl;
    URL.revokeObjectURL = prevRevokeUrl;
  });

  // 1. Failure after allocating `photo` releases `photo` cleanly in finally.
  failCreateImageData = true;
  const ctxFail = {
    tool: { id: "upscale" },
    signal: new AbortController().signal,
    status() {},
    measure() {},
    show() {},
    run: (fn) => fn(ctxFail),
    cleanup() {},
  };
  await assert.rejects(upscale(ctxFail, { size: 500 }), /oom/);
  for (const c of canvases) assert.deepEqual([c.width, c.height], [0, 0]);

  // 2. Normal run: saveButton reports "Saving PNG...", releases resized canvas on error, and guards disposal.
  failCreateImageData = false;
  canvases.length = 0;
  let shown, cleanupFn;
  const statuses = [];
  const ctx = {
    tool: { id: "upscale" },
    signal: new AbortController().signal,
    status(msg) { statuses.push(msg); },
    measure() {},
    show(...nodes) { shown = nodes; },
    run: (fn) => fn(ctx),
    cleanup(fn) { cleanupFn = fn; },
  };
  await upscale(ctx, { size: 500 });
  const widthField = shown[4].children[0];
  const saveButton = shown[5].children[1];

  // Resize failure releases temporary resized canvas and sets clear status first.
  widthField.value = "12";
  failResizedDraw = true;
  await assert.rejects(saveButton.onclick(), /draw failed/);
  assert.ok(statuses.includes("Saving PNG..."));
  const resizedCanvas = canvases.at(-1);
  assert.deepEqual([resizedCanvas.width, resizedCanvas.height], [0, 0]);

  // After cleanup, saveButton refuses to export disposed photo.
  failResizedDraw = false;
  cleanupFn();
  await assert.rejects(saveButton.onclick(), /no longer available/);
});
