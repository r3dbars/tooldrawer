// Held-out output checks. Supply model answers directly so the test measures
// what the panel does to them, independently of recognition.
import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

// Expose the panel's actual queue consumer with a one-chunk engine. Keep
// imports intact so any new postprocessing runs on preview and final text.
const hooks = registerHooks({
  load(url, context, next) {
    const mod = next(url, context);
    if (!url.endsWith("/src/tools/transcribe.js")) return mod;
    const source = String(mod.source);
    const start = source.indexOf("const work = async eng =>");
    const end = source.indexOf("// Keep one worker busy until every chunk has its text.", start);
    assert.ok(start >= 0 && end > start, "update the test harness for the current chunk consumer");
    return { ...mod, source: source + `
      export async function replay(text) {
        const engine = { run: async () => ({ text }), ready: false };
        const queue = [-1, 0], job = 1, current = 1, totalChunks = 1, pcm = new Float32Array(16), head = 8, cuts = [0, 16];
        const stats = {}, segments = [], texts = [], draft = {};
        const firstWords = () => {}, flush = () => {}, assist = () => {}, call = () => {}, counted = () => true;
        let heardAudio = false, compute = 0, processed = 0, round = 0;
        ${source.slice(start, end)}
        await work(engine);
        return [draft.textContent, texts[0]];
      }` };
  },
});
const { replay } = await import("../src/tools/transcribe.js");
hooks.deregister();

test("Transcribe preserves deliberate repetition in the preview and final chunk", async () => {
  for (const text of [
    "Turn and clap. Turn and clap. Turn and clap.",
    "Left right, left right, left right, left right.",
    "Can you hear me? Can you hear me? Can you hear me?",
    "Wait, wait, wait. Now!",
  ]) {
    const [preview, final] = await replay("  " + text + "  ");
    assert.ok(preview.endsWith("] " + text));
    assert.equal(final, text);
  }
});
