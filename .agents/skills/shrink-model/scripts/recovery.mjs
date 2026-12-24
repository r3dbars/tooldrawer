// Exercise the package compact loader separately from the cutout adapter.
// Only the child process sees the temporary compact metadata.
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import assert from "node:assert/strict";
import manifest from "../../../../packages/tooldrawer/src/shared/model-files.json" with { type: "json" };

const hash = bytes => createHash("sha256").update(bytes).digest("hex");
export async function recovery(dir, original, packed, decoded) {
  const cache = mkdtempSync(join(dir, "recovery-"));
  const { stdout } = await promisify(execFile)(process.execPath, [import.meta.filename, dir, original, packed, decoded],
    { timeout: 120000, env: { ...process.env, TOOLDRAWER_CACHE_DIR: cache, QA_MODEL_DIR: cache,
      TOOLDRAWER_DIAGNOSTICS: "audit", TOOLDRAWER_QA_RUN: randomUUID() } });
  return JSON.parse(stdout);
}

async function probe(dir, original, packed, decoded) {
  const key = "ormbg-ONNX", file = "onnx/model_quantized.onnx";
  const asset = manifest[key].files[file];
  const data = readFileSync(join(dir, "gptq.tdk"));
  const raw = readFileSync(original);
  assert.equal(hash(data), packed);
  assert.equal(hash(raw), asset.sha256);
  asset.compact = { sha256: packed, decoded, bytes: data.length };
  const requests = [];
  const base = "https://models.tooldrawer.app/v1/";
  globalThis.fetch = async url => {
    if (url === base + packed + ".bin") {
      requests.push("compact");
      return new Response(data);
    }
    assert.equal(url, base + asset.sha256 + ".bin.gz");
    requests.push("original");
    // Node fetch normally returns the decompressed response body.
    return new Response(raw);
  };
  const { fetchAsset } = await import("../../../../packages/tooldrawer/src/core/assets.mjs");
  const get = (offline = false) => fetchAsset(key, file, { preferCompact: true, allowFallbackCache: false, offline });
  const good = await get();
  assert.equal(good.source, "compact");
  assert.equal(hash(good.bytes), decoded);
  const warm = await get(true);
  assert(warm.cached && hash(warm.bytes) === decoded);
  const next = mkdtempSync(join(dir, "fault-"));
  process.env.TOOLDRAWER_CACHE_DIR = process.env.QA_MODEL_DIR = next;
  data[data.length-1] ^= 1;
  const bad = await get();
  assert.equal(hash(bad.bytes), asset.sha256);
  assert.equal(bad.fallbacks[0].from, "compact");
  assert.deepEqual(requests, ["compact", "compact", "original"]);
  return { requests, offline: warm.cached, decoded, restored: bad.sha256, fallbacks: bad.fallbacks,
    scope: "CLI fetchAsset with process-local compact entry and synthetic fetch responses" };
}

if (process.argv[1] === import.meta.filename) {
  const args = process.argv.slice(2);
  if (args.length === 2) {
    const [dir, original] = args;
    const report = JSON.parse(readFileSync(join(dir, "report.json")));
    const tdk = report.candidates.find(c => c.variant === "tdk");
    const proof = await recovery(dir, original, tdk.packedSha256, tdk.sha256);
    writeFileSync(join(dir, "recovery.json"), JSON.stringify(proof, null, 2));
    console.log(proof);
  } else console.log(JSON.stringify(await probe(...args)));
}
