import { test } from "node:test";
import assert from "node:assert/strict";
import { joinWindow } from "../src/tools/inference.js";
import { receipt } from "../src/tools/formats.js";
import { shortenPauses } from "../src/tools/pauses.js";
import { compareRows, passages, rankedLines, reviewNames } from "../src/tools/review.js";
import { composite } from "../src/tools/erase-mask.js";

test("a settled balance cannot overwrite a receipt total", () => {
  const text = "Diner\nSubtotal 20.00\nTax 2.00\nTotal $22.00\nPaid $22.00\nBalance Due $0.00";
  assert.equal(receipt({ text }).at(-1), "22.00");
  assert.equal(receipt({ text: "Amount due 18.99" }).at(-1), "18.99");
});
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
test("matching text under a different heading must remain visible", () => {
  const changes = compareRows(
    passages("Included\nService\nExcluded\nParts"),
    passages("Included\nParts\nExcluded\nService"),
    [],
  );
  assert.equal(changes.length, 2);
  assert.match(changes[0][2], /Excluded › Service/);
});
test("recipient checks include the actual field even when detection misses", () => {
  assert.equal(reviewNames(passages("Prepared for: Acme"), [[]], "Delta")[0][1], "Prepared for: Acme");
});
test("excerpt budget counts separators, source stays in original order", () => {
  const rows = passages("abc\ndef\nghi");
  const ranked = rankedLines(rows, [[1], [0.5], [0.2], [0.9]], 7);
  assert.deepEqual(
    rows.filter((r, i) => ranked.has(i)).map((r) => r.value),
    ["abc", "ghi"],
  );
});
test("expanded inpainting never replaces pixels outside the user stroke", () => {
  const rgba = new Uint8Array(8).fill(10);
  composite(rgba, new Uint8Array(6).fill(200), [0, 0, 0, 255, 0, 0, 0, 0]);
  assert.deepEqual([...rgba], [200, 200, 200, 10, 10, 10, 10, 10]);
});
