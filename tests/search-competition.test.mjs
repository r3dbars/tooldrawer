import test from "node:test";
import assert from "node:assert/strict";
import { searchWith, searchTools } from "../src/worker/find-tool-search.js";
import { modelRanker } from "../src/tools/search-model.js";
import { buildModel, TRAINING_SETS } from "../scripts/build-search-model.mjs";

test("an image without a background means cutout, while background noise means audio cleanup", () => {
  for (const query of ["photo without background", "product image without a background", "logo without the background"]) {
    assert.equal(searchTools(query).liveMatches[0]?.id, "cutout", query);
  }
  for (const query of ["a recording without background noise", "a voice memo without a background hum"]) {
    assert.equal(searchTools(query).liveMatches[0]?.id, "clean-audio", query);
  }
  assert.equal(searchTools("a job without background checks").liveMatches.length, 0);
});

test("a competing catalog result can win without training on its request", () => {
  const rank = modelRanker(buildModel(TRAINING_SETS.filter(s => s !== "dev-4")));
  const q = "Remove the background from my headshot photo";
  assert.equal(searchWith(rank)(q).liveMatches[0].id, "cutout");
});

test("a weak model lead cannot turn a file name into a supported action", () => {
  const q = "Recreate this screenshot";
  const search = (lead) => searchWith(() => [
    { id: "cutout", score: lead },
    { id: "upscale", score: 0 },
    { id: "unsupported", score: -10 },
  ])(q);
  assert.equal(search(0.5).boundary.id, "no-tool");
  assert.equal(search(2).liveMatches[0].id, "cutout");
  assert.equal(searchTools(q).liveMatches.length, 0);
});

test("paired conversion terms distinguish spoken output from written output", () => {
  for (const [query, expected] of [
    ["Generate a narration from my short script", "voice"],
    ["Give me an audio file of somebody reading the safety notice", "voice"],
    ["Convert the voice track to text", "transcribe"],
    ["Pull text from an MP3", "transcribe"],
    ["Improve clarity in an old speech recording", "clean-audio"],
    ["Increase pixel count on a small jpeg", "upscale"],
  ]) assert.equal(searchTools(query).liveMatches[0]?.id, expected, query);
  assert.equal(searchTools("Turn this audio into a Word document").boundary?.id, "word-file");
  assert.equal(searchTools("Render the guitar tab into a recording").liveMatches.length, 0);
});
