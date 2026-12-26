import test from "node:test";
import assert from "node:assert/strict";
import { inflateSync } from "node:zlib";
import { compose, overlay, supportsUpscale } from "./compose.mjs";
import { generate } from "./browser.mjs";
import { fixture, encode } from "./demo.mjs";

const { photo, subject, scene } = fixture();
const job = { photo, setting: "  Blue wall  " };

test("white-backed PNG reference, local worker request and reopened product pixels", async () => {
  const { png } = await compose(job, {
    encode,
    cutout(input) {
      assert.equal(input, photo);
      return subject;
    },
    async generate(request) {
      assert.equal(request.action, "generate");
      assert.equal(request.allowDownload, false);
      assert.equal(request.retain, false);
      assert.equal(request.size, 512);
      assert.match(request.prompt, /Blue wall$/);
      assert.equal(request.reference.type, "image/png");
      const ref = await rows(request.reference);
      assert.deepEqual([...ref.subarray(1, 5)], [255, 255, 255, 255]);
      return scene;
    },
  });
  const raw = await rows(png);
  for (let y = 0; y < 512; y++) {
    assert.equal(raw[y * 2049], 0);
    for (let x = 0; x < 512; x++) {
      const i = 4 * (y * 512 + x);
      const alpha = subject.data[i + 3];
      const expected = alpha === 255 ? photo : alpha === 0 ? scene : null;
      if (expected)
        for (let c = 0; c < 4; c++) assert.equal(raw[i + y + 1 + c], expected.data[i + c]);
    }
  }
});

// The demo writes one IDAT and unfiltered RGBA rows.
async function rows(blob) {
  const b = Buffer.from(await blob.arrayBuffer());
  assert.equal(b.readUInt32BE(16), 512);
  assert.equal(b.readUInt32BE(20), 512);
  return inflateSync(b.subarray(41, 41 + b.readUInt32BE(33)));
}

test("partial edges blend without modifying the scene", () => {
  const mask = { ...subject, data: subject.data.slice() };
  mask.data.set([255, 0, 0, 128]);
  assert.deepEqual([...overlay(mask, scene).data.slice(0, 4)], [175, 81, 84, 255]);
  assert.equal(scene.data[0], 95);
});

test("bad inputs and failed removal stop before generation", async () => {
  await assert.rejects(compose({ ...job, setting: " " }, {}), /setting/);
  await assert.rejects(compose({ ...job, photo: { ...photo, width: 12 } }, {}), /RGBA/);
  for (const mask of [photo, { ...subject, data: new Uint8ClampedArray(subject.data.length) }])
    await assert.rejects(compose(job, { encode, cutout: () => mask }), /cutout/);
  assert.throws(() => overlay(subject, subject), /opaque/);
});

test("cancel during generation prevents final encoding", async () => {
  const ctl = new AbortController();
  let encodes = 0;
  await assert.rejects(compose({ ...job, signal: ctl.signal }, {
    cutout: () => subject, encode(image) { encodes++; return encode(image); },
    generate() { ctl.abort(); return scene; },
  }), { name: "AbortError" });
  assert.equal(encodes, 1);
});

test("worker terminates on both failure and cancellation", async t => {
  let worker, stops = 0;
  const original = globalThis.Worker;
  t.after(() => { if (original) globalThis.Worker = original; else delete globalThis.Worker; });
  globalThis.Worker = class {
    constructor(path) { assert.equal(path, "/flux/engine.js"); worker = this; }
    postMessage() {}
    terminate() { stops++; }
  };
  const ctl = new AbortController();
  const failed = generate({}, ctl.signal);
  worker.onmessage({ data: { error: "private detail" } });
  await assert.rejects(failed, /Local generation failed/);
  const pending = generate({}, ctl.signal);
  ctl.abort();
  await assert.rejects(pending, { name: "AbortError" });
  assert.equal(stops, 2);
});

test("upscale eligibility follows website limits without resizing", () => {
  const candidate = { width: 1024, height: 576, size: 12e6, type: "image/png" };
  assert.ok(supportsUpscale(candidate));
  for (const changes of [{ width: 1025 }, { height: 768 }, { size: 12000001 }, { size: 0 }, { type: "text/plain" }])
    assert.equal(supportsUpscale({ ...candidate, ...changes }), false);
});
