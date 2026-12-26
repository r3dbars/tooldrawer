import assert from "node:assert/strict";
import test from "node:test";
import { rankTools } from "../src/tools/intent.js";
import { startingTools } from "../src/tools/registry.js";
import { NO_TOOL, TOOLS_CATALOG } from "../src/worker/catalog.js";

function expectBrowseOnly(query, tools) {
  const result = rankTools(query, tools);
  assert.equal(result.matched, 0, query);
  assert.equal(result.message, NO_TOOL.message, query);
  assert.deepEqual(result.tools, tools, query);
}

test("a filename alone keeps the picker in browse order without a recommendation", () => {
  for (const query of ["denoise.wav", "./cutout/transparent.png", "“../raw files/voiceover.txt”", "transcribe.M4A!"]) {
    expectBrowseOnly(query, startingTools);
  }
});

test("quoted tool-name files are still filenames when the named tool is hidden", () => {
  for (const { id, name } of TOOLS_CATALOG) {
    const restricted = startingTools.filter(tool => tool.id !== id).reverse();
    for (const query of [`"${name}.mp4"`, `‘${name}.wav’`, `[${name}.png]`]) {
      expectBrowseOnly(query, startingTools);
      expectBrowseOnly(query, restricted);
    }
  }
  expectBrowseOnly('"Add Captions.mp4"', []);
});

test("a quoted instruction or a quoted input still allows a real job", () => {
  for (const [query, id] of [
    ['"Transcribe audio.wav"', "transcribe"],
    ["“upscale garden.png”", "upscale"],
    ['remove noise from "morning recording.wav"', "clean-audio"],
    ['"add captions to the concert.mp4"', "add-captions"],
  ]) {
    const result = rankTools(query, startingTools);
    assert.equal(result.message, "", query);
    assert.ok(result.matched > 0, query);
    assert.equal(result.tools[0].id, id, query);
  }
});
