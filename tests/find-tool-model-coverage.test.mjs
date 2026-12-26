import test from "node:test";
import assert from "node:assert/strict";
import { searchWith } from "../src/worker/find-tool-search.js";

const label = "Mark every speaker turn in this debate";
const older = [{ id: "transcribe", score: 0 }, { id: "unsupported", score: -20 }];

test("a word model missing a live class cannot compare against its catalog lead", () => {
  const search = searchWith(() => older);
  assert.equal(search(label).liveMatches[0]?.id, "identify-speakers");
  assert.equal(search(label, { "identify-speakers": true, transcribe: true }).liveMatches[0]?.id, "identify-speakers");
  assert.equal(search(label, { transcribe: true }).liveMatches[0]?.id, "transcribe");
});

test("a covered leader still competes with eligible alternatives", () => {
  const search = searchWith(() => [
    { id: "reframe-video", score: 100 }, ...older, { id: "identify-speakers", score: -100 },
  ]);
  assert.equal(search(label).liveMatches[0]?.id, "transcribe");
});

test("no clear match still gets a second opinion even without a refusal class", () => {
  const search = searchWith(() => [{ id: "clean-audio", score: 0 }, { id: "voice", score: -10 }]);
  assert.equal(search("Make the gaps shorter").liveMatches[0]?.id, "clean-audio");
});

test("exact and browse requests do not consult the word model", () => {
  const search = searchWith(() => assert.fail("unexpected model lookup"));
  assert.equal(search("Identify Speakers").liveMatches[0]?.id, "identify-speakers");
  assert.equal(search("what tools are available").liveMatches.length, search("").totalLive);
});

test("a missing visual class cannot reclaim a lookup in spoken words", () => {
  const query = "Locate moments where: the presenter says orange";
  for (const rows of [older, [{ id: "find-moments", score: 10 }, ...older]]) {
    const search = searchWith(() => rows);
    assert.equal(search(query).liveMatches[0]?.id, "transcribe");
    assert.equal(search(query, { transcribe: true, "find-moments": true }).liveMatches[0]?.id, "transcribe");
  }
  assert.equal(searchWith(() => older)("Locate moments showing a red bicycle").liveMatches[0]?.id, "find-moments");
});
