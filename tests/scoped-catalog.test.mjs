import test from "node:test";
import assert from "node:assert/strict";
import { searchCatalog } from "../src/worker/catalog.js";
import { searchTools } from "../src/worker/find-tool-search.js";

test("an unavailable tool's exact name cannot open a different job", () => {
  const scope = { cutout: true, transcribe: true };
  for (const query of ["Remove Background Music", "add_captions"]) {
    const result = searchTools(query, scope);
    assert.deepEqual(result.liveMatches, []);
    assert.equal(result.boundary?.id, "no-tool");
  }
  // A request for captions alone can still mean a subtitle file.
  assert.equal(searchTools("captions", scope).liveMatches[0]?.id, "transcribe");
});

test("an unavailable image tag cannot block spelling correction for audio", () => {
  const scope = { "clean-audio": true, transcribe: true };
  assert.equal(searchTools("sharper audio please", scope).liveMatches[0]?.id, "clean-audio");
});

test("job evidence uses term frequency among the available tools", () => {
  // Exercise listings without a hand-written vocabulary. Both transcription and
  // visual search list timestamps, but only the first is available here.
  const listings = {
    hasCuratedTerms: () => false,
    scoreTerms: () => ({ scores: new Map(), evidence: new Set() }),
  };
  const scope = { transcribe: true, voice: true, cutout: true };
  const query = "Get timestamps from my audio file";
  const result = searchCatalog(query, scope, listings);
  assert.equal(result.liveMatches[0]?.id, "transcribe");
  assert.equal(searchCatalog(query, { ...scope, "find-moments": true }, listings).boundary?.id, "no-tool");
});
