import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { receiptFor } from "../src/core/receipt.mjs";
import { encodeWav } from "../src/shared/encode-wav.js";
import { parseTranscript } from "../src/shared/identify-speakers/format.js";

// The recording marks each part by its level. The middle part returns no
// words on the first run, including the three attempts on shorter spans.
const heard = [];
let recover = false;
export class Tensor {
  constructor(type, data) { this.data = data; }
}
export function fetchAsset(model, file) {
  const json = file === "tokenizer.json" ? { model: { vocab: { First: 3, Middle: 4, Last: 5 } } } : {};
  return { path: file, bytes: Buffer.from(JSON.stringify(json)) };
}
export const InferenceSession = {
  create(file) {
    if (file.includes("encoder")) return {
      inputNames: ["input_values"], outputNames: ["last_hidden_state"],
      run({ input_values: { data } }) {
        const part = Math.round(data[data.length >> 1] * 8);
        heard.push(part);
        return { last_hidden_state: part };
      },
    };
    return {
      inputNames: ["input_ids", "encoder_hidden_states"], outputNames: ["logits"],
      run({ input_ids, encoder_hidden_states: part }) {
        const data = new Float32Array(6);
        data[input_ids.data[0] !== 1n || (part === 2 && !recover) ? 2 : part + 2] = 1;
        return { logits: { data, dims: [6] } };
      },
    };
  },
};

test("a partial transcript keeps its warning and retries just the missing audio", async t => {
  const hooks = registerHooks({
    resolve(spec, context, next) {
      if (context.parentURL?.endsWith("/tools/transcribe.mjs") && ["../core/ort.mjs", "../core/assets.mjs"].includes(spec)) {
        return { url: import.meta.url, shortCircuit: true };
      }
      return next(spec, context);
    },
  });
  t.after(() => hooks.deregister());
  const { transcribe } = await import("../src/tools/transcribe.mjs");
  const dir = await mkdtemp(join(tmpdir(), "td-transcript-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const inputPath = join(dir, "sample.wav"), rate = 16000;
  const pcm = new Int16Array(rate * 15);
  for (let i = 0; i < 3; i++) {
    const at = i * 5 * rate;
    pcm.fill(32, at + 1280, at + 5 * rate - 1280);
    pcm.fill(4096 * (i + 1), at + 2 * rate, at + 3 * rate);
  }
  await writeFile(inputPath, new Uint8Array(await encodeWav([pcm], rate).arrayBuffer()));
  const messages = [];
  const run = name => transcribe({ inputPath, chunkSec: 5, offline: true, outputPath: join(dir, name),
    onProgress: event => messages.push(event.message) });
  const first = await run("first.srt");
  assert.deepEqual(heard.splice(0), [1, 2, 2, 2, 2, 3]);
  assert.equal(first.text, "First Last");
  const saved = async result => parseTranscript(await readFile(result.outputPath, "utf8"));
  const partial = await saved(first);
  assert.deepEqual(partial.map(cue => cue.text), ["First", "Last"]);
  assert.deepEqual(partial.map(cue => cue.start), [2, 12]);
  recover = true;
  const retry = await run("retry.srt");
  assert.deepEqual(heard, [2]);
  assert.equal(retry.text, "First Middle Last");
  const complete = await saved(retry);
  assert.deepEqual([complete[0], complete[2]], partial);
  assert.deepEqual(complete.map(cue => cue.start), [2, 7, 12]);
  assert.match(first.warning, /incomplete/i);
  assert.equal(receiptFor("transcribe", first).warning, first.warning);
  assert.ok(messages.some(message => /incomplete/i.test(message)));
  assert.equal(retry.warning, undefined);
});
