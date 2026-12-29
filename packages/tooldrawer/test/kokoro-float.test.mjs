// The float version of the voice model, and the verified file it falls back to.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import * as ort from "../src/core/ort.mjs";
import { fetchAsset } from "../src/core/assets.mjs";
import { deliveryFields, trackDelivery } from "../src/core/diagnostics.mjs";
import { floatConvolutions } from "../src/core/kokoro-float.mjs";
import manifest from "../src/shared/model-files.json" with { type: "json" };
import { FLOAT_MODELS, floatModel, speak } from "../src/tools/speak.mjs";

const KEY = "Kokoro-82M-v1.0-ONNX", FILE = "onnx/model_quantized.onnx";

test("every voice file the package can load has a pinned float version", () => {
  const { sha256, compact } = manifest[KEY].files[FILE];
  assert.deepEqual(Object.keys(FLOAT_MODELS).sort(), [sha256, compact.decoded].sort());
});

test("the rewrite is the pinned one and leaves no integer convolution", async () => {
  const asset = await fetchAsset(KEY, FILE, { preferCompact: true });
  const model = floatModel(asset);
  assert.ok(model, "matches its pinned SHA-256");
  assert.ok(asset.bytes.includes("ConvInteger"));
  assert.equal(model.includes("ConvInteger"), false);
  assert.ok(model.length < asset.bytes.length, "the weights stay 8-bit in the file");
  // One changed weight, a cut file and a file that is not a model are all refused.
  const changed = Buffer.from(asset.bytes);
  changed[changed.length >> 1] ^= 1;
  for (const bytes of [changed, asset.bytes.subarray(0, 5_000_000), Buffer.from("not a model")]) {
    assert.equal(floatModel({ ...asset, bytes }), undefined);
  }
  assert.throws(() => floatConvolutions(Buffer.from("not a model")));
});

const APPLE = process.platform === "darwin";

test("speech still works from the verified file when the float version cannot start", { skip: !APPLE && "only Apple silicon runs the float version" }, async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "td-float-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const create = ort.InferenceSession.create, used = [];
  t.mock.method(ort.InferenceSession, "create", (model, options) => {
    used.push(model.includes("ConvInteger") ? "quantized" : "float");
    return used.at(-1) === "float" ? Promise.reject(new Error("cannot start")) : create(model, options);
  });
  await trackDelivery(async () => {
    const result = await speak({ text: "The red kite sailed over the dunes.", outputPath: path.join(dir, "kite.wav") });
    assert.ok(result.durationSec > 1.5);
    assert.deepEqual(deliveryFields().fallbacks.at(-1), { from: "other", to: "cpu", reason: "session_failed" });
  });
  assert.deepEqual(used, ["float", "quantized"]);
});
