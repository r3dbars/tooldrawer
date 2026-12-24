// Checks that the plain JavaScript Moonshine engine (Grok Bot cards) writes the
// same transcript as the WebAssembly path's library, Transformers.js 4.3.2 on
// ONNX Runtime, for each clip. Prints both texts and the JavaScript timings.
//
//   npm i --no-save @huggingface/transformers@4.3.2
//   npm run models -- --cache        # or QA_MODEL_DIR=<dir of <sha256>.bin files>
//   node scripts/bench/moonshine-parity.mjs public/examples/jfk.wav other-16k-mono.wav
//
// Clips are 16-bit PCM WAV, 16 kHz mono (ffmpeg -i in.m4a -ac 1 -ar 16000 out.wav).
// Each clip runs whole, as one Transcribe chunk (up to 25 seconds).
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseModel } from "../../src/tools/kokoro-js/model.js";
import { prepareModels, readTokenizer, transcribe } from "../../src/tools/moonshine-js/transcriber.js";
import lock from "../../src/tools/model-files.json" with { type: "json" };
import { guardArgs } from "../args.mjs";

guardArgs(null, import.meta);
const clips = process.argv.slice(2);
if (!clips.length) clips.push("public/examples/jfk.wav");
const dir = resolve(process.env.QA_MODEL_DIR || "dist/qa-models");
const { files } = lock["moonshine-tiny-ONNX"];
const path = name => join(dir, files[name].sha256 + ".bin");
const bytes = name => {
  const data = new Uint8Array(readFileSync(path(name)));
  assert.equal(createHash("sha256").update(data).digest("hex"), files[name].sha256, name);
  return data;
};

function samples(file) {
  const b = readFileSync(file), view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  assert.equal(view.getUint16(22, true), 1, file + ": mono");
  assert.equal(view.getUint32(24, true), 16000, file + ": 16 kHz");
  assert.equal(view.getUint16(34, true), 16, file + ": 16-bit");
  let p = 12;
  while (b.toString("ascii", p, p + 4) !== "data") p += 8 + view.getUint32(p + 4, true);
  const n = view.getUint32(p + 4, true) / 2, out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = view.getInt16(p + 8 + 2 * i, true) / 32768;
  return out;
}

let library;
try {
  library = await import("@huggingface/transformers");
} catch {
  console.error("Install the reference first: npm i --no-save @huggingface/transformers@4.3.2");
  process.exit(2);
}
// Transformers.js reads <root>/<repo>/<file>. Point it at the verified files.
const root = mkdtempSync(join(tmpdir(), "moonshine-parity-"));
for (const name of Object.keys(files)) {
  const target = join(root, "onnx-community/moonshine-tiny-ONNX", name);
  mkdirSync(dirname(target), { recursive: true });
  bytes(name);
  symlinkSync(path(name), target);
}
library.env.allowRemoteModels = false;
library.env.localModelPath = root;
const reference = await library.pipeline("automatic-speech-recognition", "onnx-community/moonshine-tiny-ONNX", { dtype: "q8" });

const models = {
  encoder: parseModel(bytes("onnx/encoder_model_quantized.onnx"), true),
  decoder: parseModel(bytes("onnx/decoder_model_merged_quantized.onnx"), true),
  tokenizer: readTokenizer(JSON.parse(new TextDecoder().decode(bytes("tokenizer.json")))),
};
prepareModels(models);

let failed = 0;
for (const clip of clips) {
  const pcm = samples(clip);
  const expected = (await reference(pcm)).text;
  const began = performance.now();
  let encoded;
  const steps = transcribe(models, pcm, null, step => { if (step.phase) encoded = performance.now() - began; });
  let step;
  do step = steps.next(); while (!step.done);
  const total = performance.now() - began;
  const same = step.value.text === expected;
  if (!same) failed++;
  console.log(JSON.stringify({
    clip, seconds: +(pcm.length / 16000).toFixed(2), same, reference: expected, javascript: step.value.text,
    encoder_ms: Math.round(encoded), ms_per_token: +((total - encoded) / step.value.tokens).toFixed(1),
    tokens: step.value.tokens, total_ms: Math.round(total),
  }));
}
rmSync(root, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
