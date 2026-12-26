import test from "node:test";
import assert from "node:assert/strict";
import { searchTools, searchWith } from "../src/worker/find-tool-search.js";

test("a model runner-up cannot invent a job when the winner is unavailable", () => {
  for (const [query, id, scope] of [
    ["Give me a transcript of this audio interview", "transcribe", { "identify-speakers": true, "clean-audio": true, "remove-music": true }],
    ["Get rid of the loud hum in my video", "clean-audio", { "remove-music": true, "edit-video": true, cutout: true }],
    ["Remove the background on my JPEG headshot", "cutout", { "remove-music": true, upscale: true }],
  ]) {
    const result = searchTools(query, scope);
    assert.equal(result.boundary?.id, "no-tool", query);
    assert.deepEqual(result.liveMatches, []);
    assert.equal(searchTools(query, { ...scope, [id]: true }).liveMatches[0]?.id, id);
  }
});

test("only an available main job can clear a side request's refusal", () => {
  const query = "Transcribe the recorded seminar and summarize it";
  assert.equal(searchTools(query, { voice: true, cutout: true }).boundary?.id, "writing");
  assert.equal(searchTools(query, { voice: true, transcribe: true }).liveMatches[0]?.id, "transcribe");
});

test("an unavailable model winner leaves independent catalog evidence intact", () => {
  const search = searchWith(() => [
    { id: "identify-speakers", score: 100 },
    { id: "clean-audio", score: 80 },
    { id: "transcribe", score: 0 },
    { id: "unsupported", score: -10 },
  ]);
  const scope = { transcribe: true, "clean-audio": true };
  const result = search("Label each speaker then transcribe the interview", scope);
  assert.deepEqual(result.liveMatches.map(t => t.id), ["transcribe"]);
});
