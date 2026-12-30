// A damaged saved file makes Speech to Text start again in a new worker. Files that were still
// downloading in the old one must be saved first, or the new one downloads them a second time.
import assert from "node:assert/strict";
import test from "node:test";
import { createRuntime } from "../src/tools/engine-runtime.js";

const ENCODER = "onnx/encoder_model_quantized.onnx", DECODER = "onnx/decoder_model_merged_quantized.onnx";

/** Loads speech with a damaged saved encoder. `decoder(report, stats)` plays the other download; the clock runs with the waits. */
async function load(decoder, repaired = true) {
  let time = 0;
  const steps = [], stats = {}, waits = [];
  const wait = (done, ms) => { waits.push(ms); time += ms; setImmediate(done); };
  const lib = { env: { backends: { onnx: { wasm: { wasmPaths: {} } } } }, async pipeline(task, model, { progress_callback }) {
    const report = (file, status, more) => progress_callback({ file, status, ...more });
    report(ENCODER, "initiate");
    report(DECODER, "initiate");
    report(ENCODER, "done");
    decoder(status => { steps.push(status); report(DECODER, status, { loaded: time + 1 }); }, stats, () => time);
    throw Error("protobuf parsing failed");
  } };
  const source = createRuntime.toString().replace(/await import\((?:[^()]|\([^()]*\))*\)/g, "await library()");
  const run = Function("library", "self", "navigator", "performance", "setTimeout", "caches", "return (" + source + ")")(
    async () => lib, {}, {}, { now: () => time }, wait, {})({}, null, null, null, stats, async () => { steps.push("damaged file removed"); return repaired; });
  const error = await run({ kind: "transcribe", input: { prepare: true } }, () => {}).then(() => assert.fail("loaded"), e => e);
  return { error, steps, time, waits: waits.length };
}

const later = (fn, turns) => turns ? setImmediate(later, fn, turns - 1) : fn();

test("a file still downloading is saved before the damaged one starts a new worker", async () => {
  const { error, steps } = await load(report => { later(() => report("progress"), 20); later(() => report("done"), 60); });
  assert.deepEqual(steps, ["damaged file removed", "progress", "done"]);
  assert.deepEqual([error.code, error.cacheRemoved], ["hash_mismatch", true]);
});

test("a download that failed or went quiet does not hold up the repair", async () => {
  const quiet = await load(() => {});
  assert.equal(quiet.error.code, "hash_mismatch");
  assert.ok(quiet.time >= 15000 && quiet.time < 16000, "gave up after " + quiet.time + " ms");
  const slow = await load(report => { for (const at of [250, 500, 750]) later(() => report("progress"), at); later(() => report("done"), 1000); });
  assert.equal(slow.steps.at(-1), "done", "a slow one that still moves is waited for, however long it takes");
  const failed = await load((report, stats) => later(() => { stats.dropped = "mirror_network"; }, 10));
  assert.ok(failed.time < 1500, "gave up after " + failed.time + " ms");
});

test("without a damaged file the error is passed on at once", async () => {
  const { error, waits } = await load(() => {}, false);
  assert.equal(error.message, "protobuf parsing failed");
  assert.equal(waits, 0);
});
