import test from "node:test";
import assert from "node:assert/strict";
import { phonemes, groups } from "../src/tools/kokoro-js/english.js";
import { conv } from "../src/tools/kokoro-js/kernels.js";
import { createEngine } from "../src/tools/engine.js";

test("Grok Voice converts English and bounds long phoneme sequences without dropping words", () => {
  const dict = { kite: "K AY1 T", two: "T UW1", red: "R EH1 D" };
  assert.equal(phonemes("The red kite.", dict), "ðə ɹˈɛd kˈIt.");
  assert.equal(phonemes("2 AI", dict), "tˈuː A I");
  const chunks = groups(Array(150).fill("ab").join(" "), { a: 1, b: 2, " ": 3 });
  assert.ok(chunks.every(ids => ids[0] === 0 && ids.at(-1) === 0 && ids.length <= 202));
  assert.equal(chunks.flat().filter(id => id === 1).length, 150);
  assert.throws(() => groups("...", {}), /English/);
});

test("Kokoro CPU convolution respects integer zero points and zero padding", () => {
  const x = { s: [1, 1, 3], d: Uint8Array.of(4, 5, 6) };
  const w = { s: [1, 1, 3], d: Uint8Array.of(4, 5, 6) };
  const result = conv([x, w, { d: [3] }, { d: [4] }], { strides: [1], dilations: [1], pads: [1, 1] });
  assert.deepEqual([...result.d], [5, 8, 3]);
});

test("cancelling a pending speech worker download cannot start a stale take", async () => {
  let complete, signal, disposed = false;
  const engine = createEngine("voice", { frame: start => {
    signal = start;
    return new Promise(resolve => { complete = resolve; });
  }});
  engine.setSmallModel(true);
  const result = engine.run({ prepare: true }, () => {});
  engine.cancel();
  assert.equal(signal.aborted, true);
  complete({ terminate() { disposed = true; } });
  await assert.rejects(result, { name: "AbortError" });
  assert.equal(disposed, true);
  assert.equal(engine.ready, false);
});
