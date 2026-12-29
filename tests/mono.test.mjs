import test from "node:test";
import assert from "node:assert/strict";
import { mixMono, mixInSteps } from "../src/tools/mono.js";
import { invertedStereo, mixRecording, sideMeter, twoSides } from "../src/tools/stereo-pair.js";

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

const rate = 48000, length = 3 * rate, none = async () => {};
const voice = gain => Float32Array.from({ length }, (_, i) => gain * Math.sin(i / 15) * (Math.floor(i / 4800) % 3 ? 1 : 0));
const hiss = gain => Float32Array.from({ length }, (_, i) => gain * Math.sin(i * i));
const pair = (left, right) => ({ numberOfChannels: 2, length, getChannelData: c => c ? right : left });
const loud = voice(0.4), silent = new Float32Array(length);

test("two sides that differ are kept, and one microphone recorded twice is not stereo", async () => {
  const late = loud.slice();
  late[length - 1] += 0.01;
  const dithered = loud.map((v, i) => v + (i % 3 - 1) / 32768);
  for (const [name, left, right, wanted] of [["one side silent", loud, silent, true], ["two people", loud, voice(0.3).reverse(), true],
    ["the last sample", loud, late, true], ["the same twice", loud, loud.slice(), false], ["dither", loud, dithered, false],
    ["reversed cable", loud, loud.map(v => -v), false], ["silence", silent, silent.slice(), false]]) {
    assert.equal(await twoSides(pair(left, right), none), wanted, name);
  }
  assert.equal(await twoSides({ numberOfChannels: 1, length, getChannelData: () => loud }, none), false);
  assert.equal(await twoSides({ numberOfChannels: 6, length, getChannelData: c => c ? silent : loud }, none), false);
});

test("a mono copy uses the side with the voice when the other is nearly silent", () => {
  const only = (left, right) => {
    const meter = sideMeter();
    meter.push(left, right);
    return meter.side();
  };
  const guest = new Float32Array(length);
  guest.set(loud.subarray(4800, 9600).map(v => v / 10), length - 6000);
  const damaged = loud.slice();
  damaged[70000] = Infinity;
  assert.equal(only(loud, silent), 0);
  assert.equal(only(silent, loud), 1);
  assert.equal(only(hiss(0.002), loud), 1, "microphone hiss is not a voice");
  assert.equal(only(voice(0.03), silent), 0, "a quiet recording is helped too");
  for (const [name, left, right] of [["equal", loud, loud], ["one short word", loud, guest], ["quieter side", loud, voice(0.02)],
    ["silence", silent, silent], ["both faint", hiss(0.002), hiss(0.001)], ["damaged", damaged, silent]]) {
    assert.equal(only(left, right), -1, name);
  }
});
