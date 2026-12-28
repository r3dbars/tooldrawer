import test from "node:test";
import assert from "node:assert/strict";
import { answer } from "../src/home/chapters/ask/words.js";
import { TOOLS } from "../src/home/parts/bits.mjs";

const ask = text => answer(text, id => TOOLS.find(tool => tool.id === id).name);

test("the homepage's chat box sends each request to the tool that can do it", () => {
  for (const [id, ...asks] of [
    ["music", "remove the noise and music", "Take the background music out of this interview", "the music is too loud", "strip music from my podcast"],
    ["speakers", "who is talking in this meeting recording", "Who said what?", "label the speakers", "who’s speaking"],
    ["moments", "find the goal in this video", "pull out the highlights", "the best parts of my video"],
    ["clean", "take the traffic out of this recording", "remove the background noise"],
    ["transcribe", "write down what they say", "turn this song into text", "what did the speaker say"],
    ["fillers", "find the ums in my video", "cut the pauses"],
    ["cutout", "remove the background from this photo"],
    ["captions", "put captions on this video"],
    ["reframe", "make this a vertical video"],
    ["upscale", "make this photo bigger"],
    ["voice", "read this article out loud"],
  ]) for (const text of asks) assert.equal(ask(text).tool, id, text);
});

test("the homepage's chat box doesn't promise what no tool does", () => {
  for (const text of ["make a song", "write me a song about rain", "add music to my video", "generate a picture of a cat", "translate this"])
    assert.equal(ask(text).tool, null, text);
});

test("the homepage's chat box counts the tools there are", () => {
  const number = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
  const kinds = { photos: ["cutout", "upscale"], video: ["fillers", "captions", "reframe", "moments"], sound: ["voice", "transcribe", "clean", "speakers", "music"] };
  assert.deepEqual(Object.values(kinds).flat().sort(), TOOLS.map(tool => tool.id).sort());
  assert.ok(ask("what is this").says.toLowerCase().startsWith(number[TOOLS.length] + " small ai tools"));
  for (const [text, kind] of [["my photo", "photos"], ["a video", "video"], ["my audio", "sound"]])
    assert.equal(ask(text).says, `There are ${number[kinds[kind].length]} tools for ${kind}.`);
});
