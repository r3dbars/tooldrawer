// Every model loader, in a browser worker or the package, must treat the same
// broken first host the same way: the pinned bytes come back, or nothing does.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { installDelivery } from "../src/tools/delivery.js";
import { downloadPinned } from "../src/tools/pinned-download.js";
import { downloadVerifiedAsset } from "../src/tools/origin-assets.js";
import { buildTargetPlan } from "../src/tools/delivery-policy.js";
import { fetchAsset } from "../packages/tooldrawer/src/core/assets.mjs";
import { sha256 } from "../packages/tooldrawer/src/core/io.mjs";
import { expandOriginModels, fetchOriginModel } from "../packages/tooldrawer/src/core/origin-assets.mjs";
import cliManifest from "../packages/tooldrawer/src/shared/model-files.json" with { type: "json" };

const raw = Buffer.from(Array.from({ length: 8192 }, (_, i) => (i * i) >> 3 & 15));
const gzip = gzipSync(raw);
const corrupt = Buffer.from(raw);
corrupt[raw.length - 1] ^= 1;
const digest = sha256(raw), base64 = Buffer.from(digest, "hex").toString("base64");
const file = { bytes: raw.length, gzip: gzip.length, sha256: digest, parts: [base64] };
const entry = { mirror: true, revision: "1".repeat(40), repo: "example/parity", files: { weights: file } };
const source = "https://huggingface.co/example/parity/resolve/" + entry.revision + "/weights";
const object = "https://models.tooldrawer.app/v1/" + digest + ".bin";

// A worker receives these two as text, so run them from their text here too.
const fromText = fn => (0, eval)("(" + fn.toString() + ")");

const loaders = {
  async installDelivery() {
    const stats = {}, scope = { fetch: (...args) => globalThis.fetch(...args) };
    fromText(installDelivery)({ parity: entry }, scope, stats);
    const bytes = await (await scope.fetch(source)).arrayBuffer();
    return { bytes, reason: stats.fallback_reason };
  },
  async downloadPinned() {
    let reason;
    const bytes = await fromText(downloadPinned)({ url: source, bytes: raw.length, integrity: "sha256-" + base64, object, gzip: true },
      () => {}, why => { reason = why; });
    return { bytes, reason };
  },
  // Its callers get no fallback reason to compare.
  async downloadVerifiedAsset() {
    const targets = buildTargetPlan({ key: "parity", entry, fileName: "weights", file, mirrored: true });
    return { bytes: await downloadVerifiedAsset(targets, file, undefined, undefined, { allowDownload: true, checkOffline: false }), reason: null };
  },
  async fetchAsset() {
    const { bytes, fallbacks } = await fetchAsset("parity", "weights", {});
    return { bytes, reason: fallbacks[0]?.reason };
  },
  async fetchOriginModel() {
    const [model] = expandOriginModels({ parity: entry });
    const { bytes, fallbacks } = await fetchOriginModel("parity", "Parity", model, { waits: [] });
    return { bytes, reason: fallbacks[0]?.reason };
  },
};

const cases = [
  ["a gzip copy sent without its header", gzip, undefined],
  ["the original at the gzip address", raw, undefined],
  ["gzip that expands past the pin", gzipSync(Buffer.alloc(128 * 1024)), ["size_mismatch", "decompress_failed"]],
  ["gzip of a changed last byte", gzipSync(corrupt), ["hash_mismatch"]],
  ["gzip cut before its trailer", gzip.subarray(0, -3), ["decompress_failed"]],
  ["an original that is too long", Buffer.concat([raw, raw.subarray(0, 1)]), ["size_mismatch"]],
];

async function cacheDir(t) {
  const dir = await mkdtemp(join(tmpdir(), "td-parity-"));
  for (const key of ["TOOLDRAWER_CACHE_DIR", "QA_MODEL_DIR"]) {
    const previous = process.env[key];
    process.env[key] = dir;
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
  t.after(() => rm(dir, { recursive: true, force: true }));
  cliManifest.parity = entry;
  t.after(() => { delete cliManifest.parity; });
}

for (const [name, load] of Object.entries(loaders)) {
  for (const [label, body, reasons] of cases) {
    test(`${name} returns the pinned bytes after ${label}`, async t => {
      await cacheDir(t);
      const asked = [];
      t.mock.method(globalThis, "fetch", async url => {
        asked.push(String(url));
        return new Response(asked.length === 1 ? body : raw);
      });
      const { bytes, reason } = await load();
      assert.deepEqual(Buffer.from(bytes), raw);
      assert.equal(asked[0], object + ".gz");
      assert.equal(asked.length, reasons ? 2 : 1);
      if (reason !== null) assert.ok(reasons ? reasons.includes(reason) : reason === undefined, `reason was ${reason}`);
    });
  }

  test(`${name} returns nothing when every host sends changed bytes`, async t => {
    await cacheDir(t);
    t.mock.timers.enable({ apis: ["setTimeout"] });
    t.mock.method(globalThis, "fetch", async () => new Response(corrupt));
    let settled = false;
    const failed = assert.rejects(load()).finally(() => { settled = true; });
    while (!settled) {
      t.mock.timers.tick(1000);
      await new Promise(setImmediate);
    }
    await failed;
  });
}
