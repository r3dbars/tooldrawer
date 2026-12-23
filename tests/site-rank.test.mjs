import test from "node:test";
import assert from "node:assert/strict";
import { rankTools } from "../src/tools/intent.js";
import { startingTools } from "../src/tools/registry.js";

// The search box in the website switcher, the chat panel switcher and the
// panel library. Every tool stays listed; a search moves the likely ones up.
const search = (query) => {
  const found = rankTools(query, startingTools);
  assert.deepEqual(found.tools.map(t => t.id).sort(), startingTools.map(t => t.id).sort(), query + " hid a tool");
  return found;
};

const likely = (query) => { const { tools, matched } = search(query); return tools.slice(0, matched).map(t => t.id); };

// Phrases from the site search review, plus two typos.
const expected = {
  clean_audio: "clean-audio",
  "Speech to Text": "transcribe",
  "read this aloud": "voice",
  "text to speech": "voice",
  "remove background": "cutout",
  "clean up audio": "clean-audio",
  "make my photo bigger": "upscale",
  voiceover: "voice",
  captions: "add-captions",
  "remove noise": "clean-audio",
  upscale: "upscale",
  transcirbe: "transcribe",
  "remove hiss from my voice memo": "clean-audio",
  "How do I get my iPhone to read directions I copied at half speed?": "voice",
  "how do i shorten long pauses in recorded lectures without making the professor talk faster": "clean-audio",
  "jump cuts": "edit-video",
  "jump cut editor": "edit-video",
};

for (const [query, id] of Object.entries(expected)) {
  test(`search box: "${query}"`, () => {
    const { tools, matched, message } = search(query);
    assert.equal(tools[0].id, id);
    assert.ok(matched >= 1);
    assert.equal(message, "");
  });
}

test("search box: \"captions\" offers words on the video, then a file of them", () => {
  assert.deepEqual(likely("captions"), ["add-captions", "transcribe"]);
  assert.deepEqual(likely("captions file"), ["transcribe"]);
});

test("search box: a blank or browsing search keeps the order and says nothing", () => {
  for (const query of ["", "  ", null, "what tools do you have"]) {
    const { tools, matched, message } = search(query);
    assert.deepEqual(tools, startingTools);
    assert.equal(matched, startingTools.length);
    assert.equal(message, "");
  }
});

test("search box: a miss keeps the order and says so once a word is typed", () => {
  assert.deepEqual(search("zq"), { tools: startingTools, matched: 0, message: "" });
  assert.deepEqual(search("zqxj kettle"), { tools: startingTools, matched: 0, message: "No clear match for this request." });
});

test("search box: a job no tool does names the limit instead of a tool", () => {
  assert.deepEqual(search("translate this pdf into french"),
    { tools: startingTools, matched: 0, message: "ToolDrawer can't translate documents, text or subtitles." });
});

test("search box: a request that only shares a word with a tool says no match is clear", () => {
  const { tools, matched, message } = search("make a photo collage");
  assert.deepEqual(tools.slice(0, matched).map(t => t.category), ["images", "images"]);
  assert.equal(message, "No clear match for this request.");
});

test("search box: an everyday word near a catalog word is not read as a typo", () => {
  // "chapter" is one letter from "chatter", a noise term, and "clear" from "clean".
  assert.ok(!likely("a chapter from my book").includes("clean-audio"));
  assert.ok(!likely("clear photo").includes("clean-audio"));
});

test("search box: a request in another script says no match is clear", () => {
  assert.deepEqual(search("画像の背景を透明にする"), { tools: startingTools, matched: 0, message: "No clear match for this request." });
});

test("search box: a narrower list ranks only what it holds", () => {
  const two = startingTools.filter(t => ["cutout", "upscale"].includes(t.id));
  assert.deepEqual(rankTools("make this photo bigger", two).tools.map(t => t.id), ["upscale", "cutout"]);
  assert.equal(rankTools("read this aloud", two).tools.length, 2);
  assert.deepEqual(rankTools("read this aloud", []), { tools: [], matched: 0, message: "No clear match for this request." });
});
