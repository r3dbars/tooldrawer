import test from "node:test";
import assert from "node:assert/strict";
import { mixMono, mixInSteps } from "../src/tools/mono.js";
import { invertedStereo, mixRecording } from "../src/tools/stereo-pair.js";

for (const n of [1, 2, 6, 8]) {
  test(`mono conversion retains audio from every one of ${n} channels`, () => {
    const channels = Array.from({ length: n }, (_, i) => Float32Array.from({ length: n }, (_, j) => i === j ? 1 : 0));
    const mixed = mixMono({ numberOfChannels: n, length: n, getChannelData: i => channels[i] });
    assert.deepEqual(mixed, new Float32Array(n).fill(1/n));
    assert.equal(mixed, channels[0]);
  });
}

test("mixing in steps gives the same samples and pauses between them", async () => {
  const length = 2 * 2 ** 20 + 5;
  for (const [n, expected] of [[1, 0], [2, 2], [3, 2]]) {
    const channels = () => Array.from({ length: n }, (_, c) => Float32Array.from({ length }, (_, i) => Math.sin(i * (c + 1) / 100)));
    const decoded = list => ({ numberOfChannels: n, length, getChannelData: c => list[c] });
    let pauses = 0;
    const whole = mixMono(decoded(channels())), list = channels();
    const stepped = await mixInSteps(decoded(list), async () => { pauses++; });
    assert.equal(stepped, list[0]);
    assert.ok(Buffer.from(stepped.buffer).equals(Buffer.from(whole.buffer)), n + " channels");
    assert.equal(pauses, expected);
  }
  await assert.rejects(mixInSteps({ numberOfChannels: 2, length: 0 }, async () => {}), /No audio/);
});

test("cancellation, non-finite values and the noise floor cannot trigger an inverted-pair rescue", async () => {
  const channels = [new Float32Array(2 ** 20 + 4).fill(0.25), new Float32Array(2 ** 20 + 4).fill(-0.25)];
  const decoded = { length: channels[0].length, numberOfChannels: 2, getChannelData: c => channels[c] };
  await assert.rejects(mixRecording(decoded, () => { throw new DOMException("Stopped", "AbortError"); }), { name: "AbortError" });
  assert.ok(channels[0].every(v => v === 0.25), "the cancelled scan must leave the input untouched");
  const pause = () => assert.fail("unnecessary pause");
  assert.equal(await invertedStereo(30, (_, c) => c ? 0.0001 : -0.0001, pause), false);
  assert.equal(await invertedStereo(30, (i, c) => i === 10 ? NaN : c ? 0.1 : -0.1, pause), false);
  let reads = 0;
  assert.equal(await invertedStereo(decoded.length, () => { reads++; return 0.3; }, pause), false);
  assert.equal(reads, 2, "ordinary stereo stops at the first independent pair");
});
