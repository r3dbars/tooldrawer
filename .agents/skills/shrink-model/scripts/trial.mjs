// Isolated child only. Override the test pin in memory before loading the CLI.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import manifest from "../../../../packages/tooldrawer/src/shared/model-files.json" with { type: "json" };
import { decodeKokoroCompact } from "../../../../src/tools/kokoro-compact.js";

const [dir, port, mode, pin, length, packedPin, ...fixtures] = process.argv.slice(2);
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const asset = manifest["ormbg-ONNX"].files["onnx/model_quantized.onnx"];
Object.assign(asset, { sha256: pin, bytes: Number(length) });
const local = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  assert.equal(url, "https://models.tooldrawer.app/v1/" + pin + ".bin.gz");
  const response = await local("http://127.0.0.1:" + port + "/", init);
  if (mode !== "tdk") return response;
  const packed = new Uint8Array(await response.arrayBuffer());
  assert.equal(hash(packed), packedPin);
  return new Response(await decodeKokoroCompact(packed));
};
const { cutout } = await import("../../../../packages/tooldrawer/src/tools/cutout.mjs");
const outputs = [];
for (const [i, inputPath] of fixtures.entries()) {
  const start = performance.now();
  const result = await cutout({ inputPath, outputPath: join(dir, i + ".png"),
    offline: i > 0 || mode === "lazy", solidBackground: mode === "lazy" });
  outputs.push({ path: result.path, latencyMs: performance.now() - start, sha256: result.sha256 });
}
const peakMemoryBytes = process.resourceUsage().maxRSS * 1024;
if (mode !== "lazy") {
  assert.equal(hash(readFileSync(join(process.env.TOOLDRAWER_CACHE_DIR, pin + ".bin"))), pin);
}
console.log(JSON.stringify({ outputs, peakMemoryBytes }));
