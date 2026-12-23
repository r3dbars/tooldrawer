import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// On a physical iPhone the 326 MB WebGPU voice session crashed the page before
// it could report a failure, so Safari reloaded it in a loop. Text to Speech
// keeps iPhones on the CPU.
test("Text to Speech never opts iPhones into the WebGPU voice", () => {
  const voice = readFileSync(new URL("../src/tools/voice.js", import.meta.url), "utf8");
  assert.doesNotMatch(voice, /allowIPhoneGPU\s*:/);
});
