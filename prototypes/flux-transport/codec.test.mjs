import test from "node:test";
import assert from "node:assert/strict";
import { block, pack, unpack, digest } from "./codec.mjs";

test("every BF16 bit pattern survives split encoding, including NaN payloads", () => {
  const raw = Buffer.alloc(65536 * 2);
  for (let i = 0; i < 65536; i++) raw.writeUInt16LE(i, i * 2);
  const frame = pack(raw);
  assert.equal(frame[0], 1);
  assert.deepEqual(unpack(frame, raw.length, digest(raw)), raw);
});

test("literal tails, tiny inputs and maximum block", () => {
  for (const size of [1, 2, 17, block]) {
    const raw = Buffer.alloc(size, 37);
    const frame = pack(raw);
    assert.equal(frame[0], size === block ? 1 : 0);
    assert.deepEqual(unpack(frame, size, digest(raw)), raw);
  }
  assert.throws(() => pack(Buffer.alloc(0)));
  assert.throws(() => pack(Buffer.alloc(block + 1)));
});

test("reject damage to either section, wrong pins, bad lengths and truncation", () => {
  for (const size of [127, 4096]) {
    const raw = Buffer.alloc(size);
    const frame = pack(raw);
    const pin = digest(raw);
    for (const i of [0, 1, frame.length - 1]) {
      const damaged = Buffer.from(frame);
      damaged[i] ^= 8;
      assert.throws(() => unpack(damaged, size, pin));
    }
    assert.throws(() => unpack(frame.subarray(0, -1), size, pin));
    assert.throws(() => unpack(frame, size + 2, pin));
    assert.throws(() => unpack(frame, size, digest(Buffer.of(1))));
  }
});

test("reject exponent inflation beyond declared size", () => {
  const frame = pack(Buffer.alloc(4096));
  const shortened = Buffer.concat([frame.subarray(0, 513), frame.subarray(2049)]);
  assert.throws(() => unpack(shortened, 1024, digest(Buffer.alloc(1024))), { code: "ERR_BUFFER_TOO_LARGE" });
});
