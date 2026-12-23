import { test } from "node:test";
import assert from "node:assert/strict";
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
