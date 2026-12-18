import test from "node:test";
import assert from "node:assert/strict";
import { mixMono } from "../src/tools/mono.js";

for (const n of [1, 2, 6, 8]) {
  test(`mono conversion retains audio from every one of ${n} channels`, () => {
    const channels = Array.from({ length: n }, (_, i) => Float32Array.from({ length: n }, (_, j) => i === j ? 1 : 0));
    const mixed = mixMono({ numberOfChannels: n, length: n, getChannelData: i => channels[i] });
    assert.deepEqual(mixed, new Float32Array(n).fill(1/n));
    assert.equal(mixed, channels[0]);
  });
}
