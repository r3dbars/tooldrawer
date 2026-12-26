import test from "node:test";
import assert from "node:assert/strict";
import { DRAWERS } from "../src/tools/drawers.js";

// Build an independent catalog in this test process before the Worker takes
// its frozen copy. Leave the real word model unchanged.
const additions = [
  ["Steady Camera", "Video", "Correct handheld jitter in a movie.", "stabilize shaky jitter"],
  ["Reduce Document Size", "PDF", "Downsample embedded images in a PDF.", "shrink compress smaller"],
  ["Remove Scenery", "Video", "Erase the background behind a person in a video.", "background remove"],
  ["Restore Detail", "Images", "Correct motion blur in a photo.", "shaky blur stabilize"],
  ["Filter Microphone Pops", "Audio", "Suppress plosive bursts in audio.", "pops plosive microphone"],
  ["Remux AVI to MP4", "Video", "Convert AVI to MP4 video.", "avi mp4 convert video remux"],
  ["Remux MP4 to AVI", "Video", "Convert MP4 to AVI video.", "avi mp4 convert video remux"],
].map(([name, category, tagline, tags]) => ({
  id: name.toLowerCase().replaceAll(" ", "-"), mcpToolName: name.toLowerCase().replaceAll(" ", "_"),
  name, category, tagline, tags: tags.split(" "), status: "live",
}));
DRAWERS.push(...additions);
const { searchTools, searchWith } = await import("../src/worker/find-tool-search.js");
DRAWERS.splice(-additions.length);
const [steady, reduce, scenery, detail, filter, toMP4, toAVI] = additions;

test("an operation in the listing's tags can retire a stale rule only in scope", () => {
  const query = "Stabilize my shaky video";
  const scope = { [steady.id]: true, [detail.id]: true };
  assert.equal(searchTools(query, scope).liveMatches[0]?.id, steady.id);
  delete scope[steady.id];
  assert.equal(searchTools(query, scope).boundary?.id, "media-edit");
  assert.equal(searchTools(query).liveMatches[0]?.id, steady.id);
});

test("the requested medium and any other refusal still matter", () => {
  assert.equal(searchTools("Shrink a PDF for me").liveMatches[0]?.id, reduce.id);
  for (const q of ["Shrink my MP4", "Shrink this PDF and translate it", "Compress the PDF and unlock it"]) {
    assert.deepEqual(searchTools(q).liveMatches, [], q);
  }
});

test("an incidental subject in the listing is not an edit target", () => {
  assert.equal(searchTools("Remove the background from my video").liveMatches[0]?.id, scenery.id);
  assert.deepEqual(searchTools("Remove a person from my video").liveMatches, []);
  assert.deepEqual(searchTools("Blur the background in a video").liveMatches, []);
});

test("two specific job terms can outweigh a broad model choice", () => {
  const search = searchWith(() => [{ id: "clean-audio", score: 50 }, { id: filter.id, score: 0 }]);
  const result = search("Filter the microphone pops from my audio");
  assert.equal(result.liveMatches[0]?.id, filter.id);
  assert.equal(result.liveMatches.filter(t => t.id === filter.id).length, 1);
});

test("browse, exact names and no available tools retain the catalog result", () => {
  const search = searchWith(() => assert.fail("unnecessary model call"));
  assert.equal(search(steady.name).liveMatches[0].id, steady.id);
  assert.equal(search("", { [detail.id]: true }).liveMatches[0].id, detail.id);
  assert.deepEqual(search("what tools are available", {}).liveMatches, []);
});

test("only the runner-up can provide the requested conversion direction", () => {
  let calls = 0;
  const search = searchWith(() => {
    calls++;
    return [{ id: toMP4.id, score: 50 }, { id: toAVI.id, score: 0 }];
  });
  assert.equal(search("Convert MP4 to AVI").liveMatches[0]?.id, toAVI.id);
  assert.equal(calls, 1);
  assert.equal(search("Convert AVI to MP4").liveMatches[0]?.id, toMP4.id);
  assert.deepEqual(search("Convert MP4 to AVI", { [toMP4.id]: true }).liveMatches, []);
  assert.deepEqual(search("Convert AVI to MP4 and translate it").liveMatches, []);
  assert.equal(calls, 4);
});

test("the first action and its input must both belong to the same job", () => {
  for (const mode of ["agrees", "disagrees", "missing"]) {
    const search = searchWith(() => {
      const other = { id: "unsupported", score: 1 };
      const newer = { id: reduce.id, score: mode === "agrees" ? 10 : 0 };
      return mode === "missing" ? [other] : [other, newer].sort((a, b) => b.score - a.score);
    });
    assert.equal(search("Compress a PDF").liveMatches[0]?.id, reduce.id);
    for (const q of ["Compress an MP3 referenced in a PDF", "Rotate the PDF and compress my audio"]) {
      assert.deepEqual(search(q).liveMatches, [], q);
    }
  }
});

test("a shared target cannot reverse the requested edit", () => {
  const scope = { [scenery.id]: true };
  assert.equal(searchTools("remove the background from my video", scope).liveMatches[0]?.id, scenery.id);
  assert.deepEqual(searchTools("add a background to my video", scope).liveMatches, []);
});
