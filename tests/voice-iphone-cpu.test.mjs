import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// On a physical iPhone the 326 MB WebGPU voice session crashed the page before
// it could report a failure, so Safari reloaded it in a loop. Text to Speech
// keeps iPhones on the CPU; only scripts/iphone-voice/ measures the GPU path.
test("Text to Speech never opts iPhones into the WebGPU voice", () => {
  const voice = readFileSync(new URL("../src/tools/voice.js", import.meta.url), "utf8");
  assert.doesNotMatch(voice, /allowIPhoneGPU\s*:/);
  const trial = readFileSync(new URL("../scripts/iphone-voice/trial.js", import.meta.url), "utf8");
  assert.match(trial, /allowIPhoneGPU/, "the measurement page still compares both paths");
});
