import test from "node:test";
import assert from "node:assert/strict";
import { rankTools } from "../src/tools/intent.js";
import { TOOLS_CATALOG } from "../src/worker/catalog.js";

test("punctuated filenames in different scripts leave the picker in its original order", () => {
  const tools = [...TOOLS_CATALOG].reverse();
  const expected = { tools: [...tools], matched: 0, message: "No clear match for this request." };
  for (const path of ["صوت/voice.wav", "音声/transcribe.MOV", "café/cutout.png", "café/cutout.png".normalize("NFD")]) {
    for (const query of [path + "؟", path + "،", path + "؛", path + "，", path + "．", "（" + path + "）！"]) {
      assert.deepEqual(rankTools(query, tools), expected, query);
    }
  }
});

test("punctuation around an instruction ending in a filename still allows a match", () => {
  for (const query of ["（Transcribe audio.wav）！", "Transcribe audio.wav؟"]) {
    const { tools, matched, message } = rankTools(query, TOOLS_CATALOG);
    assert.deepEqual(tools.slice(0, matched).map(t => t.id), ["transcribe"], query);
    assert.equal(message, "");
  }
});
