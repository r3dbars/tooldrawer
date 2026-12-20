import test from "node:test";
import assert from "node:assert/strict";
import { indexTranscript } from "../src/tools/quote-search.js";

const words = ["The", "other", "lemons", "—", "were", "the", "best,", "Mira", "said."]
  .map((text, i) => ({ text, start: i, end: i + 0.5 }));
const find = indexTranscript(words);

test("clip search matches whole words, not letters inside other words", () => {
  const hits = find("the");
  assert.deepEqual(hits.map(hit => hit.start), [0, 5], '"the" does not match "other"');
  assert.deepEqual(find("ther"), [], "a fragment inside a word is not a match");
});

test("clip search lets the last word be a prefix while typing", () => {
  assert.deepEqual(find("lem").map(hit => hit.start), [2]);
  assert.deepEqual(find("the bes").map(hit => [hit.start, hit.end]), [[5, 6.5]]);
  assert.deepEqual(find("th bes"), [], "earlier words must match whole");
});

test("clip search steps over words with no letters and keeps context", () => {
  const [hit] = find("lemons were");
  assert.deepEqual([hit.start, hit.end], [2, 4.5]);
  assert.equal(hit.text, "The other lemons — were the best, Mira");
  assert.deepEqual(find("best mira said").map(hit => [hit.start, hit.end]), [[6, 8.5]]);
  assert.deepEqual(find("  "), []);
  assert.deepEqual(find("said mira"), []);
});
