import { openSync, readSync, closeSync, fstatSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import * as z from "node:zlib";
import assert from "node:assert/strict";
import manifest from "../../public/flux/manifest.json" with { type: "json" };
import { block, digest, pack, unpack } from "./codec.mjs";

const codecs = {
  gzip: [b => z.gzipSync(b, { level: 9 }), z.gunzipSync],
  br: [b => z.brotliCompressSync(b, { params: { [z.constants.BROTLI_PARAM_QUALITY]: 6 } }), z.brotliDecompressSync],
  zstd: [b => z.zstdCompressSync(b, { params: { [z.constants.ZSTD_c_compressionLevel]: 9 } }), z.zstdDecompressSync],
  split: [pack, unpack],
};
const mode = process.argv[2] ?? "split";
assert(Object.hasOwn(codecs, mode));
const [encode, decode] = codecs[mode];
const root = join(homedir(), ".cache/huggingface/hub/models--black-forest-labs--FLUX.2-klein-4B/snapshots", manifest.revision);
const initialRSS = process.memoryUsage().rss;
const files = [];
let total = 0, projected = 0;
for (const [name, { bytes, parts }] of Object.entries(manifest.files)) {
  total += bytes;
  if (!name.endsWith(".safetensors")) {
    projected += bytes;
    continue;
  }
  const fd = openSync(join(root, name), "r");
  assert.equal(fstatSync(fd).size, bytes);
  const samples = [];
  // Midpoints of three equal strata, aligned to independent delivery blocks.
  for (const fraction of [1/6, 1/2, 5/6]) {
    const index = Math.floor(parts.length * fraction);
    const raw = Buffer.allocUnsafe(block);
    assert.equal(readSync(fd, raw, 0, block, index * block), block);
    const pin = parts[index];
    assert.equal(digest(raw), pin);
    const frame = encode(raw);
    const start = performance.now();
    const output = mode === "split" ? decode(frame, block, pin) : decode(frame, { maxOutputLength: block });
    if (mode !== "split") assert.equal(digest(output), pin);
    const decodeVerifyMs = performance.now() - start;
    assert(raw.equals(output));
    samples.push({ index, pin, packed: frame.length, decodeVerifyMs });
  }
  closeSync(fd);
  const ratio = samples.reduce((sum, s) => sum + s.packed, 0) / (samples.length * block);
  projected += Math.round(bytes * ratio);
  files.push({ name, bytes, ratio, samples });
}
console.log(JSON.stringify({ mode, node: process.version, revision: manifest.revision, block, files,
  total, projected, initialRSS, peakRSS: process.resourceUsage().maxRSS * 1024 }, null, 2));
