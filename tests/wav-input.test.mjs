import { test } from "node:test";
import assert from "node:assert/strict";
import { wavHeader } from "../src/tools/encode-wav.js";
import { incompleteWav } from "../src/tools/wav-input.js";

function recording(stated, actual, channels = 1) {
  const file = new Uint8Array(44 + actual);
  file.set(new Uint8Array(wavHeader(stated, 24000, channels)));
  return file.buffer;
}

test("the browser refuses missing WAV frames before a decoder can hide them", () => {
  assert.equal(incompleteWav(recording(4000, 2000)), true);
  assert.equal(incompleteWav(recording(4000, 3999, 2)), true);
  assert.equal(incompleteWav(recording(4000, 0)), true);
  assert.equal(incompleteWav(recording(4000, 4000)), false);
  assert.equal(incompleteWav(recording(4003, 4000, 2)), false);
});

test("the browser locates sound after an odd-sized, padded metadata chunk", () => {
  const source = new Uint8Array(recording(800, 800));
  const file = new Uint8Array(source.length + 12);
  file.set(source.subarray(0, 36));
  file.set([74, 85, 78, 75, 3, 0, 0, 0, 10, 11, 12, 0], 36);
  file.set(source.subarray(36), 48);
  assert.equal(incompleteWav(file.buffer), false);
  assert.equal(incompleteWav(file.buffer.slice(0, -60)), true);
});

test("streamed lengths, incomplete metadata and other media stay with the decoder", () => {
  for (const n of [0, 0x7fffffff, 0x80000000, 0xfffff000, 0xffffffff]) {
    assert.equal(incompleteWav(recording(n, 800)), false);
  }
  for (let length = 0; length < 44; length++) {
    assert.equal(incompleteWav(recording(1024, 0).slice(0, length)), false);
  }
  const other = recording(800, 60);
  new Uint8Array(other).set(new TextEncoder().encode("WEBP"), 8);
  assert.equal(incompleteWav(other), false);
});
