import test from "node:test";
import assert from "node:assert/strict";
import { rankTools } from "../src/tools/intent.js";
import { startingTools } from "../src/tools/registry.js";
import { searchCatalog } from "../src/worker/catalog.js";

const search = (query, tools = startingTools) => {
  const { tools: all, matched, message } = rankTools(query, tools);
  assert.equal(all.length, tools.length, query + " hid a tool");
  return { ids: all.slice(0, matched).map(t => t.id), message };
};

// In a box that holds only our tools, the job word alone is a request.
const first = {
  "reframe-video": ["vertical", "Vertical ", "make vertical", "make it vertical", "upright", "portrait video", "9:16", "9x16", "tiktok", "reels", "shorts", "make vertcal"],
  "edit-video": ["um", "uh", "filler words", "cut video", "trim my video", "shorten the video", "dead air"],
  "clean-audio": ["bad audio", "remove silence"],
  upscale: ["blurry photo", "resize image"],
  cutout: ["logo", "product photo"],
  voice: ["ai voice"],
  transcribe: ["type what i say", "notes from a meeting", "interview"],
  "find-moments": ["highlights", "make clips"],
  "identify-speakers": ["speakers"],
  "remove-music": ["voice only", "acapella"],
};
for (const [id, queries] of Object.entries(first)) {
  test(`one job word in the search box finds ${id}`, () => {
    for (const query of queries) {
      const { ids, message } = search(query);
      assert.equal(ids[0], id, query);
      assert.equal(message, "", query);
    }
  });
}

test("subtitles in the search box offers Add Captions, then Speech to Text", () => {
  for (const query of ["subtitles", "subtitels", "closed captions", "captions"]) assert.deepEqual(search(query), { ids: ["add-captions", "transcribe"], message: "" }, query);
  // A file of them is still a job for the tool that writes text.
  assert.equal(search("subtitles file").ids[0], "transcribe");
});

test("a job word inside a request no tool can do changes nothing", () => {
  for (const query of ["louder", "rotate video", "translate this pdf into french", "design a logo", "add a title to my video", "post to tiktok",
    "make my video square", "cut the last minute off this video", "convert jpg to webp", "vertical garden ideas", "book a flight to Denver"]) {
    const { ids, message } = search(query);
    assert.notEqual(message, "", `${query} offered [${ids}]`);
  }
});

test("a job word never offers another tool when its own is hidden", () => {
  const { ids, message } = search("vertical", startingTools.filter(t => t.id !== "reframe-video"));
  assert.deepEqual(ids, []);
  assert.match(message, /^No clear match/);
});

test("the shared ranking that chat also uses does not read the short words", () => {
  for (const query of ["vertical", "tiktok", "9:16"]) assert.deepEqual(searchCatalog(query).liveMatches, [], query);
});
