import assert from "node:assert/strict";
import test from "node:test";
import { decodePart } from "../flux-quant/packed.mjs";
import { verifyCPU } from "./verify.mjs";

test("exact Q8 decoding across every finite nonnegative scale and byte", () => {
  assert.deepEqual(verifyCPU(), { backend: "CPU", checked: 8126464, maxAbsoluteError: 0 });
});

test("detect swapped scales, subnormal loss, invalid results and truncation", () => {
  for (const corrupt of [
    (a) => a.copyWithin(0, 32, 64),
    (a) => a.fill(0, 32, 64),
    (a) => { a[63] = NaN; },
  ]) {
    assert.throws(() => verifyCPU((bytes) => {
      const result = decodePart(bytes, 8);
      corrupt(result);
      return result;
    }), /scale .*code/);
  }
  assert.throws(() => verifyCPU(() => new Float32Array(64)), /size/);
  for (let tail = 0; tail < 68; tail++) {
    assert.throws(() => decodePart(new Uint8Array(tail), 8), /Partial/);
    if (tail) assert.throws(() => decodePart(new Uint8Array(68 + tail), 8), /Partial/);
  }
});
