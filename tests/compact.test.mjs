import { test } from "node:test";
import assert from "node:assert/strict";
import { joinWindow } from "../src/tools/inference.js";
import { shortenPauses } from "../src/tools/pauses.js";

test("faint room tone is shortened even with an isolated silent lead-in", () => {
  const rate = 48000;
  for (const pad of [0, 480, 960]) {
    const pcm = new Float32Array(rate * 4 + pad);
    for (let i = 0; i < rate * 4; i++)
      pcm[pad + i] =
        i < rate || i >= 3 * rate
          ? 0.15 * Math.sin((i * 2 * Math.PI * 440) / rate)
          : 0.001 * Math.sin((i * 2 * Math.PI * 100) / rate);
    assert.equal(shortenPauses(pcm, rate).removedSeconds, 1.55);
  }
});
test("adjacent ASR windows retain one boundary word for either drift direction", () => {
  for (const drift of [-0.02, 0, 0.02]) {
    const a = [
      { text: "Hi", start: 23 },
      { text: "Sam", start: 24 + drift },
    ];
    joinWindow(
      a,
      [
        { text: "Sam", start: 24 - drift },
        { text: "Sam", start: 24.35 },
      ],
      24,
    );
    assert.deepEqual(
      a.map((w) => w.text),
      ["Hi", "Sam", "Sam"],
    );
  }
});
