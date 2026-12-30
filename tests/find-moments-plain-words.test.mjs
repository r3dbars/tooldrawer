import test from "node:test";
import assert from "node:assert/strict";
import { PLAIN_WORDS, l2Normalize, rankQueryMoments } from "../src/tools/find-moments/core.js";

test("a picture that scores well for any words does not count as a find", () => {
  // Pictures here have the model's own size, 512 numbers, so the plain-words score comes off.
  assert.equal(PLAIN_WORDS.length, 512);
  const plain = l2Normalize(Float32Array.from(PLAIN_WORDS));
  // One direction for the search that shares nothing with plain words.
  const own = new Float32Array(512);
  own[0] = plain[1];
  own[1] = -plain[0];
  const subject = l2Normalize(own);
  const mix = (a, b, seed) => {
    const v = new Float32Array(512);
    for (let i = 0; i < 512; i++) v[i] = a * subject[i] + b * plain[i];
    v[100 + seed] += Math.sqrt(Math.max(0, 1 - a * a - b * b));
    return l2Normalize(v);
  };
  const query = l2Normalize(Float32Array.from(subject, (x, i) => 0.7 * x + 0.71 * plain[i]));
  // Fits plain words very well, the subject not at all.
  const anyWords = Array.from({ length: 11 }, (_, i) => ({ t: i, embedding: mix(0, 0.36, i) }));
  const absent = rankQueryMoments(anyWords, query, { durationSec: 40, query: "a red kite" });
  assert.ok(absent.every((m) => m.confidence === "low" && m.reason === "Possible match"), JSON.stringify(absent));
  // The one picture that shows the subject comes first, although it fits plain words less.
  const shown = rankQueryMoments([...anyWords, { t: 30, embedding: mix(0.34, 0.1, 20) }], query, { durationSec: 40, query: "a red kite" });
  assert.equal(shown[0].peakSec, 30);
  assert.notEqual(shown[0].confidence, "low");
  // A photo search compares pictures with a picture, so nothing comes off.
  const photo = rankQueryMoments(anyWords, anyWords[3].embedding, { durationSec: 40, matchMode: "image" });
  assert.equal(photo[0].score, 1);
});
