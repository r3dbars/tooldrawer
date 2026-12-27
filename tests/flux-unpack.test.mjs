import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { gzipSync } from "node:zlib";
import { block, digest, pack } from "../prototypes/flux-transport/codec.mjs";

const source = readFileSync(new URL("../public/flux/unpack.js", import.meta.url), "utf8");
function worker(overrides = {}) {
  const self = {};
  runInNewContext(source, { self, crypto, btoa, ReadableStream, WritableStream, DecompressionStream, ...overrides });
  return self.unpackFlux;
}
const unpack = worker();

test("classic worker restores every BF16 pattern and a full block from offset views", async () => {
  const raw = Buffer.alloc(block);
  for (let i = 0; i < block / 2; i++) raw.writeUInt16LE(i & 65535, i * 2);
  const frame = pack(raw);
  assert.equal(frame[0], 1);
  const window = Buffer.concat([Buffer.of(42), frame, Buffer.of(37)]);
  const result = await unpack(window.subarray(1, -1), block, digest(raw));
  assert.deepEqual(Buffer.from(result), raw);
});

test("literal tails need no inflater and return independent verified bytes", async () => {
  const literal = worker({ DecompressionStream: undefined });
  for (const size of [1, 2, 127]) {
    const raw = Buffer.alloc(size, 37);
    const frame = pack(raw);
    const result = await literal(frame, size, digest(raw));
    frame.fill(0);
    assert.deepEqual(Buffer.from(result), raw);
    assert.equal(result.buffer.byteLength, size);
  }
});

test("rejects malformed frames, corruption, wrong pins and missing worker capabilities", async () => {
  for (const size of [127, 4096]) {
    const raw = Buffer.alloc(size), frame = pack(raw), pin = digest(raw);
    for (const bad of [0, -1, 1.5, String(size), block + 1, size + 2])
      await assert.rejects(unpack(frame, bad, pin));
    for (const bad of [[], new Int8Array(frame), frame.subarray(0, -1), Buffer.alloc(size + 2)])
      await assert.rejects(unpack(bad, size, pin));
    for (const index of [0, 1, frame.length - 1]) {
      const damaged = Buffer.from(frame);
      damaged[index] ^= 8;
      await assert.rejects(unpack(damaged, size, pin));
    }
    await assert.rejects(unpack(frame, size, digest(Buffer.of(1))), /verification/);
    await assert.rejects(worker({ crypto: undefined })(frame, size, pin));
  }
  const raw = Buffer.alloc(4096);
  await assert.rejects(worker({ DecompressionStream: undefined })(pack(raw), raw.length, digest(raw)));
});

test("rejects short and excessive inflation even when the expected bytes are all zero", async () => {
  const raw = Buffer.alloc(4096);
  for (const count of [2047, 2049, 1024 ** 2]) {
    const frame = Buffer.concat([Buffer.of(1), Buffer.alloc(2048), gzipSync(Buffer.alloc(count))]);
    await assert.rejects(unpack(frame, raw.length, digest(raw)), /exponent count/);
  }
});
