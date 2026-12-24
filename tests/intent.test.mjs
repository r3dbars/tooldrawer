import test from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import { intentFor } from "../src/tools/intent.js";
import { searchCatalog } from "../src/worker/catalog.js";

// The landing page must be able to run the function without its module scope.
const serializedIntentFor = runInNewContext(`(${intentFor.toString()})`);

// Keep the drawer searches from qa/swarm/search.spec.mjs and prompts from queries/.
const searches = [
  ["remove hiss from my voice memo", "clean-audio"],
  ["shorten pauses", "clean-audio"],
  ["make this picture a sticker", "cutout"],
  ["MP4 to text", "transcribe"],
  ["Can you read this email out loud? I wanna hear if it sounds too harsh.", "voice"],
  ["upscale this blurry photo", "upscale"],
  ["", null],
  ["Tesseract", null],
  ["remove background music", "remove-music"],
  ["identify speakers in my podcast", "identify-speakers"],
  ["find best moments in this video", "find-moments"],
];

for (const [name, resolve] of [["module", intentFor], ["serialized", serializedIntentFor]]) {
  for (const [query, expected] of searches) {
    test(`${name} intentFor("${query}") returns ${expected}`, () => {
      assert.equal(resolve(query), expected);
    });
  }
}

for (const [query, expected] of [
  ["Where can I transcribe an M4A in my browser without uploading it?", "transcribe_audio"],
  ["What free browser tool reads text aloud and exports WAV without signup?", "read_aloud"],
  ["Generate speech from my podcast script", "read_aloud"],
  ["Convert interview.webm to text", "transcribe_audio"],
  ["Extract text from this audio file", "transcribe_audio"],
  ["Remove background noise from my video", "clean_audio"],
  ["Make a transparent background for this photo", "cutout"],
  ["Get rid of the fan hum in my M4A", "clean_audio"],
  ["Drop the backdrop from my product.webp", "cutout"],
  ["Upscale this low resolution photo", "upscale"],
]) {
  test(`first live match for "${query}"`, () => {
    assert.equal(searchCatalog(query).liveMatches[0]?.mcpToolName, expected);
  });
}
