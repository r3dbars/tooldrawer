import test from "node:test";
import assert from "node:assert/strict";
import { createVoiceHarness, flush } from "./voice-harness.mjs";

// On a physical iPhone the 326 MB WebGPU voice session crashed the page before
// it could report a failure, so Safari reloaded it in a loop. Text to Speech
// keeps iPhones on the CPU.
test("Text to Speech keeps an iPhone with a working GPU on the CPU voice", async t => {
  const onGPU = [];
  const page = createVoiceHarness(t, { workerBehavior(worker, { input, gpu }) {
    onGPU.push(gpu);
    worker.onmessage({ data: { result: input.prepare ? {} : { audio: new Uint8Array(48000), peaks: new Float32Array(100), sampling_rate: 24000 } } });
  } });
  navigator.userAgent = "Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X)";
  navigator.gpu = { requestAdapter: async () => ({ features: new Set(), info: { vendor: "apple" } }) };
  page.tool.applyInput({ text: "The first line." });
  page.container.querySelector("#v-playBtn").click();
  for (const end = Date.now() + 10_000; !onGPU.length && Date.now() < end;) await flush();
  assert.deepEqual([...new Set(onGPU)], [false]);
});
