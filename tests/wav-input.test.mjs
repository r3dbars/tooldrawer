import { test } from "node:test";
import assert from "node:assert/strict";
import { wavHeader } from "../src/tools/encode-wav.js";
import { EMPTY_WAV, INCOMPLETE_AUDIO, INCOMPLETE_WAV, INVALID_WAV, recordingHeaderProblem, recordingProblem, wavFileProblem, wavProblem } from "../src/tools/wav-input.js";

function recording(stated, actual, channels = 1) {
  const file = new Uint8Array(44 + actual);
  file.set(new Uint8Array(wavHeader(stated, 24000, channels)));
  return file.buffer;
}

test("the browser refuses missing WAV frames before a decoder can hide them", () => {
  assert.equal(wavProblem(recording(4000, 2000)), INCOMPLETE_WAV);
  assert.equal(wavProblem(recording(4000, 3999, 2)), INCOMPLETE_WAV);
  assert.equal(wavProblem(recording(4000, 0)), INCOMPLETE_WAV);
  assert.equal(wavProblem(recording(4000, 4000)), null);
  assert.equal(wavProblem(recording(4003, 4000, 2)), null);
});

test("no samples and a silent recording are different", () => {
  assert.equal(wavProblem(recording(0, 0)), EMPTY_WAV);
  assert.equal(wavProblem(recording(0xffffffff, 0)), EMPTY_WAV);
  assert.equal(wavProblem(recording(800, 800)), null);
});

test("a complete but invalid format header needs a new export", () => {
  for (const [at, value] of [[16, 8], [24, 0], [24, 768001]]) {
    const bytes = recording(800, 800);
    new DataView(bytes).setUint32(at, value, true);
    assert.equal(wavProblem(bytes), INVALID_WAV);
  }
  assert.equal(wavProblem(recording(800, 800, 0)), INVALID_WAV);
});

test("an impossible PCM block size is damaged, while compressed WAVs can use other block sizes", () => {
  const bytes = recording(65536, 65536);
  const view = new DataView(bytes);
  view.setUint16(32, 65535, true);
  assert.equal(wavProblem(bytes), INVALID_WAV);
  view.setUint16(20, 17, true); // IMA ADPCM
  assert.equal(wavProblem(bytes), null);
});

test("the browser locates sound after an odd-sized, padded metadata chunk", () => {
  const source = new Uint8Array(recording(800, 800));
  const file = new Uint8Array(source.length + 12);
  file.set(source.subarray(0, 36));
  file.set([74, 85, 78, 75, 3, 0, 0, 0, 10, 11, 12, 0], 36);
  file.set(source.subarray(36), 48);
  assert.equal(wavProblem(file.buffer), null);
  assert.equal(wavProblem(file.buffer.slice(0, -60)), INCOMPLETE_WAV);
});

test("checking a prefix uses the file length, including before streaming", async () => {
  const wav = recording(180000, 180000);
  assert.equal(await recordingHeaderProblem(new Blob([wav])), null);
  assert.equal(await recordingHeaderProblem(new Blob([wav.slice(0, -10)])), INCOMPLETE_WAV);
  assert.equal(await recordingHeaderProblem(new Blob([recording(0, 0)])), EMPTY_WAV);
  assert.equal(wavProblem(wav.slice(0, 21), wav.byteLength), null);
});

test("both browser readers check the last Ogg page beyond the initial header", async () => {
  const page = new Uint8Array(27 + 255 + 255 * 255);
  page.set(new TextEncoder().encode("OggS"));
  page.fill(255, 26, 27 + 255);
  const whole = new Blob([page, page, page]);
  for (const [file, problem] of [[whole, null], [whole.slice(0, -1), INCOMPLETE_AUDIO]]) {
    assert.equal(await recordingHeaderProblem(file), problem);
    assert.equal(await recordingProblem(await file.arrayBuffer()), problem);
  }
});

test("the streamed and in-memory checks agree when a WAV header crosses a page", async () => {
  const signal = new AbortController().signal;
  for (const at of [12, 36]) {
    for (const end of [4074, 4088, 4094, 4096, 4098]) {
      const extra = new Uint8Array(end - at);
      extra.set(new TextEncoder().encode("JUNK"));
      new DataView(extra.buffer).setUint32(4, extra.length - 9, true); // odd, padded
      for (const stated of [4000, 4002, 0xffffffff]) {
        const wav = recording(stated, 4000);
        const file = new Blob([wav.slice(0, at), extra, wav.slice(at)]);
        assert.equal(await wavFileProblem(file, signal), wavProblem(await file.arrayBuffer()));
      }
    }
  }
});

test("Cancel stops a streaming WAV check between reads", async () => {
  const controller = new AbortController();
  const file = new Blob([recording(1234, 600)]);
  file.slice = () => {
    controller.abort();
    return file;
  };
  await assert.rejects(wavFileProblem(file, controller.signal), { name: "AbortError" });
});

test("streamed lengths and unknown metadata stay with the decoder", () => {
  for (const n of [0, 0x7fffffff, 0x80000000, 0xfffff000, 0xffffffff]) {
    assert.equal(wavProblem(recording(n, 800)), null);
  }
  for (let length = 0; length < 44; length++) {
    // Once the fmt header names its length, a shorter copy is provably incomplete.
    assert.equal(wavProblem(recording(1024, 0).slice(0, length)), length >= 20 && length < 36 ? INCOMPLETE_WAV : null);
  }
  const other = recording(800, 60);
  new Uint8Array(other).set(new TextEncoder().encode("WEBP"), 8);
  assert.equal(wavProblem(other), null);
});
