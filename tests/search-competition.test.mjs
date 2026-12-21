import test from "node:test";
import assert from "node:assert/strict";
import { searchWith, searchTools } from "../src/worker/find-tool-search.js";
import { modelRanker } from "../src/tools/search-model.js";
import { buildModel, TRAINING_SETS } from "../scripts/build-search-model.mjs";

test("an unrelated runner-up does not let text redaction displace face masking", () => {
  const q = "Put black boxes over faces";
  const catalog = searchWith(() => [])(q).liveMatches.map(t => t.id);
  assert.equal(catalog[0], "blur-faces");
  assert.ok(catalog.length > 1);
  assert.ok(!catalog.includes("redact"));
  assert.equal(searchTools(q).liveMatches[0].id, "blur-faces");
});

test("a competing catalog result can win without training on its request", () => {
  const rank = modelRanker(buildModel(TRAINING_SETS.filter(s => s !== "dev-4")));
  const q = "I'd rather listen than read this long research paper. Make it into an audio file with sections.";
  assert.equal(searchWith(rank)(q).liveMatches[0].id, "audiobook");
});

test("a weak model lead cannot turn a file name into a supported action", () => {
  const q = "Recreate this screenshot";
  const search = (lead) => searchWith(() => [
    { id: "support-ticket", score: lead },
    { id: "extract", score: 0 },
    { id: "unsupported", score: -10 },
  ])(q);
  assert.equal(search(0.5).boundary.id, "no-tool");
  assert.equal(search(2).liveMatches[0].id, "support-ticket");
  assert.equal(searchTools(q).liveMatches.length, 0);
});

test("paired conversion terms distinguish spoken output from written output", () => {
  for (const [query, expected] of [
    ["Generate a narration from my short script", "voice"],
    ["Give me an audio file of somebody reading the safety notice", "voice"],
    ["Convert the voice track to text", "transcribe"],
    ["Pull text from an MP3", "transcribe"],
    ["Extract the words from a scanned poster", "extract"],
    ["Improve clarity in an old speech recording", "clean-audio"],
    ["Increase pixel count on a small jpeg", "upscale"],
    ["Cut the words from my audio", "edit-audio"],
  ]) assert.equal(searchTools(query).liveMatches[0]?.id, expected, query);
  assert.equal(searchTools("Turn this audio into a Word document").boundary?.id, "word-file");
  assert.equal(searchTools("Render the guitar tab into a recording").liveMatches.length, 0);
});
