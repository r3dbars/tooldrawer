// Prepare the public, lossless HTTP representation locally. Never upload from this script.
//
//   node scripts/pack-voice.mjs [model-file]   default: the one in dist/qa-models. Writes dist/voice-model/.
import { createHash } from "node:crypto";
import { gzipSync, gunzipSync } from "node:zlib";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import assert from "node:assert/strict";
import models from "../src/tools/model-files.json" with {type:"json"};
import { guardArgs } from "./args.mjs";

guardArgs(null, import.meta);
const {bytes, sha256} = models["Kokoro-82M-v1.0-ONNX"].files["onnx/model_quantized.onnx"];
const model = await readFile(process.argv[2] ?? "dist/qa-models/" + sha256 + ".bin");
assert.equal(model.length, bytes);
assert.equal(createHash("sha256").update(model).digest("hex"), sha256);
const encoded = gzipSync(model, {level:9});
assert.ok(gunzipSync(encoded).equals(model));
await mkdir("dist/voice-model", {recursive:true});
const name = sha256 + ".bin.gz";
await writeFile("dist/voice-model/" + name, encoded);
console.log("Prepared", name, encoded.length, "bytes from", bytes);
