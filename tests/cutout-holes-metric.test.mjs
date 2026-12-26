import { test } from "node:test";
import assert from "node:assert/strict";
import { enclosedHoles } from "../scripts/bench/quality.mjs";

// Background Remover's hole metric: a cutout must not open holes through its subject, such as
// a dog's eyes or nose, while real holes like a mug handle stay open.
test("enclosedHoles counts holes cut through the subject apart from real holes", () => {
  const W = 40, ref = new Uint8Array(W * W), cut = new Uint8Array(W * W);
  for (let y = 5; y < 35; y++) for (let x = 5; x < 35; x++) ref[y * W + x] = cut[y * W + x] = 1;
  // A real hole, clear in both. A false hole, clear only in the cutout.
  for (let y = 8; y < 12; y++) for (let x = 8; x < 12; x++) ref[y * W + x] = cut[y * W + x] = 0;
  for (let y = 20; y < 24; y++) for (let x = 20; x < 24; x++) cut[y * W + x] = 0;
  // A reference hole the cutout fills in.
  for (let y = 28; y < 31; y++) for (let x = 28; x < 31; x++) ref[y * W + x] = 0;
  const h = enclosedHoles(ref, cut, W, W);
  assert.deepEqual([h.falseHoles, h.realHoles, h.filledHoles], [1, 1, 1]);
  assert.ok(Math.abs(h.falseHoleShare - 16 / (900 - 16 - 9)) < 1e-9);
  // With the default threshold a 2 x 2 hole counts and a single clear pixel is speckle.
  const small = cut.slice();
  for (const [x, y] of [[14, 14], [15, 14], [14, 15], [15, 15]]) small[y * W + x] = 0;
  small[30 * W + 10] = 0;
  assert.equal(enclosedHoles(ref, small, W, W).falseHoles, 2);
  // Speckle under 0.05% of the subject is ignored, and a clear region at the edge is no hole.
  const speck = cut.slice(); speck[15 * W + 15] = 0;
  for (let x = 0; x < W; x++) speck[x] = 0;
  assert.equal(enclosedHoles(ref, speck, W, W, 0.002).falseHoles, 1);
  assert.equal(enclosedHoles(ref, cut, W, W, 0.02).falseHoles, 0, "a larger minimum skips the 16 px hole");
  assert.throws(() => enclosedHoles(ref, cut.subarray(1), W, W), /size mismatch/);
});

import { benchScores } from "../scripts/bench/scores.mjs";

test("the shipped cutout's false holes on the cartoon dog are a gated score", () => {
  const row = (falseHoles) => ({ task: "cutout-hard", id: "ormbg", coldBytes: 1, firstMs: 1, medianMs: 1, deltaMiB: 1,
    scores: [{ name: "pet-flat", iou: 0.99, alphaMAE: 0.01, boundaryF: 0.99, falseHoles }] });
  const pick = (falseHoles) => benchScores(row(falseHoles), { git: { commit: "a".repeat(40), dirty: false }, at: "2026-12-18T00:00:00.000Z" })
    .find(r => r.metric === "false_holes.pet-flat");
  assert.deepEqual([pick(0).value, pick(0).unit, pick(0).better, pick(0).verdict], [0, "count", "lower", "pass"]);
  assert.equal(pick(1).verdict, "fail", "one hole fails the gate");
  const dark = (falseHoles) => ({ task: "cutout-hard", id: "ormbg", coldBytes: 1, firstMs: 1, medianMs: 1, deltaMiB: 1,
    scores: [{ name: "pet-dark", iou: 0.99, alphaMAE: 0.01, boundaryF: 0.99, falseHoles }] });
  const pickDark = (falseHoles) => benchScores(dark(falseHoles), { git: { commit: "a".repeat(40), dirty: false }, at: "2026-12-18T00:00:00.000Z" })
    .find(r => r.metric === "false_holes.pet-dark");
  assert.equal(pickDark(0).verdict, "pass");
  assert.equal(pickDark(1).verdict, "fail", "one hole on pet-dark fails the gate");
});
