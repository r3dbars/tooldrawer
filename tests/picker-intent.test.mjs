import assert from "node:assert/strict";
import test from "node:test";
import { rankTools } from "../src/tools/intent.js";
import { startingTools } from "../src/tools/registry.js";
import { NO_TOOL, searchCatalog } from "../src/worker/catalog.js";

test("an unavailable job does not promote a tool that shares the input", () => {
  for (const [id, query] of [
    ["upscale", "sharpen a photo"],
    ["remove-music", "remove the background music from my interview"],
    ["clean-audio", "remove hiss from the recording"],
  ]) {
    const tools = startingTools.filter(t => t.id !== id);
    assert.deepEqual(rankTools(query, tools), { tools, matched: 0, message: NO_TOOL.message });
    const found = rankTools(query, startingTools);
    assert.equal(found.tools[0].id, id);
    assert.equal(found.message, "");
  }
});

test("an empty picker distinguishes browsing, partial words and known limits", () => {
  for (const q of ["", "what do you have", "z", "zx"]) {
    assert.deepEqual(rankTools(q, []), { tools: [], matched: 0, message: "" });
  }
  for (const q of ["transcribe my interview", "zxy"]) {
    assert.deepEqual(rankTools(q, []), { tools: [], matched: 0, message: NO_TOOL.message });
  }
  const query = "convert jpg to webp";
  assert.deepEqual(rankTools(query, []), { tools: [], matched: 0, message: searchCatalog(query).boundary.message });
});

test("partial words preserve the filtered browse order without a recommendation", () => {
  const tools = startingTools.slice(0, 3).reverse();
  for (const query of ["z", "zx"]) {
    assert.deepEqual(rankTools(query, tools), { tools, matched: 0, message: "" });
  }
  assert.deepEqual(rankTools("what do you have", tools), { tools, matched: tools.length, message: "" });
});

test("a visual search within a video keeps the catalog order without a refusal", () => {
  const query = "Search my cycling video for the green taxi";
  const { tools, matched, message } = rankTools(query, startingTools);
  assert.equal(message, "");
  assert.equal(tools[0].id, "find-moments");
  assert.deepEqual(tools.slice(0, matched).map(t => t.id), searchCatalog(query).liveMatches.map(t => t.id));
  assert.equal(rankTools("Find where they said taxi in a video", startingTools).tools[0].id, "transcribe");
});

test("a preset voice cannot clone the speaker", () => {
  assert.deepEqual(rankTools("Clone my voice to read this story aloud", startingTools),
    { tools: startingTools, matched: 0, message: NO_TOOL.message });
});

test("a recording typed out is a transcript, while a file search stays uncertain", () => {
  const result = rankTools("Get my recording typed out", startingTools);
  assert.equal(result.tools[0].id, "transcribe");
  assert.equal(result.message, "");
  assert.equal(rankTools("Search for my video file", startingTools).message, NO_TOOL.message);
  assert.equal(rankTools("Transcribe the lecture about voice cloning", startingTools).message, "");
});
