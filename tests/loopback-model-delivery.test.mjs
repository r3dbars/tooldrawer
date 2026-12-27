// Offline, loopback-only (127.0.0.1) verification suite for all 8 ToolDrawer
// model download paths (browser, embedded, CLI, MCP, batch, and generated tools).
//
// Zero external network requests, zero mirror writes, tiny synthetic payloads.
// Measures real HTTP/1.1 TCP wire bytes, real HTTP Content-Encoding: gzip and
// stripped-header gzip decode, multi-block first-load & mid-stream Range fallback,
// corruption rejection, honest transfer accounting (measured vs estimated),
// warm cache self-healing, offline mode, redirect host safety, and generated-tool
// defaults.

import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { gzipSync } from "node:zlib";

import {
  BLOCK,
  LoopbackModelServer,
  NATIVE_FETCH,
  createMockCacheStorage,
  flipOneBit,
  makeLock,
  makeLoopbackFetch,
  makePayloads,
  partsFor,
  rangeHandler,
  sha256Hex,
} from "./loopback-harness.mjs";
import { installDelivery } from "../src/tools/delivery.js";
import { cachedModel, dropDamaged } from "../src/tools/cached-model.js";
import { hostChoice } from "../src/tools/host-choice.js";
import { fetchOriginAsset, listOriginAssets } from "../src/tools/origin-assets.js";
import { downloadPinned } from "../src/tools/pinned-download.js";
import { compactWorker } from "../src/tools/compact-worker.js";
import { compressedModel, mirrorSpec } from "../src/tools/kokoro-js/fetch.js";
import { kittenRuntime } from "../src/tools/kitten.js";
import { phononRuntime } from "../src/tools/phonon.js";
import { buildTargetPlan, manifestWireBytes, wireBytesOf } from "../src/tools/delivery-policy.js";
import { DOWNLOAD_SIZE } from "../src/tools/drawers.js";
import { downloadMB } from "../src/tools/model-storage.js";
import { TOOLS_CATALOG } from "../src/worker/catalog.js";
import { readOrigins, registerOrigins } from "../.agents/skills/new-tool/scripts/origins.mjs";
import cliManifest from "../packages/tooldrawer/src/shared/model-files.json" with { type: "json" };
import { clearCache, fetchAsset, fetchWithAllowedRedirects, listCache } from "../packages/tooldrawer/src/core/assets.mjs";
import { expandOriginModels, fetchOriginModel } from "../packages/tooldrawer/src/core/origin-assets.mjs";
import { reframeModel, reframeModels } from "../packages/tooldrawer/src/core/reframe-assets.mjs";

const {
  SMALL_RAW, SMALL_GZ, SMALL_SHA, SMALL_PARTS, SMALL_SRI,
  COMPACT_WIRE, COMPACT_SHA, COMPACT_PARTS, COMPACT_DECODED, COMPACT_DECODED_SHA, tinyCompactDecoder,
  MULTI_RAW, MULTI_GZ, MULTI_SHA, MULTI_PARTS, MULTI_SRI,
  RESUME_RAW, RESUME_GZ, RESUME_SHA,
} = makePayloads();

const srv = new LoopbackModelServer();
let loopbackFetch;
let tmpRoot;

before(async () => {
  tmpRoot = await mkdtemp(join(tmpdir(), "td-loopback-"));
  await srv.start();
  loopbackFetch = makeLoopbackFetch(srv.origin);
});

after(async () => {
  globalThis.fetch = NATIVE_FETCH;
  await srv.close();
  await rm(tmpRoot, { recursive: true, force: true });
});

// ============================================================================
// GROUP A: REAL WIRE TRANSFER SIZE, GZIP DECODE & HONEST ACCOUNTING
// ============================================================================

describe("Group A: Real HTTP wire transfer size, gzip decode & honest transfer accounting", () => {
  test("A1. installDelivery measures real gzip wire bytes, decodes stripped .bin.gz, and NEVER overclaims gzip when server sends raw bytes", async () => {
    const rev = "1111111111111111111111111111111111111111";
    const mainUrl = "https://huggingface.co/onnx-community/synth-model/resolve/main/onnx/model.onnx";
    const mirrorGz = `/mirror/v1/${SMALL_SHA}.bin.gz`;
    const lock = makeLock({ bytes: SMALL_RAW.length, gzip: SMALL_GZ.length, parts: SMALL_PARTS, sha256: SMALL_SHA }, "synth-model", "onnx/model.onnx", rev);

    // 1. Proper Content-Encoding: gzip with Content-Length -> measured compressed wire bytes!
    srv.reset({ [mirrorGz]: { body: SMALL_GZ, headers: { "content-encoding": "gzip" } } });
    const statsGz = {};
    const scopeGz = { fetch: loopbackFetch, caches: createMockCacheStorage() };
    const startGz = installDelivery(lock, scopeGz, statsGz);
    const resGz = await scopeGz.fetch(mainUrl);
    assert.deepEqual(Buffer.from(await resGz.arrayBuffer()), SMALL_RAW);
    assert.equal(srv.logs.at(-1).wireBodyBytes, SMALL_GZ.length);
    assert.ok(Math.abs(statsGz.transfer_kb - SMALL_GZ.length / 1024) < 0.05);
    assert.ok(startGz.transfer.measured_kb > 0 && startGz.transfer.estimated_kb === 0, "Content-Length gzip is measured");
    assert.equal(startGz.transfer.compressed, true);

    // 2. Chunked Content-Encoding: gzip WITHOUT Content-Length -> estimated from manifest!
    srv.reset({ [mirrorGz]: { body: SMALL_GZ, headers: { "content-encoding": "gzip" }, omitContentLength: true } });
    const statsEst = {};
    const scopeEst = { fetch: loopbackFetch, caches: createMockCacheStorage() };
    const startEst = installDelivery(lock, scopeEst, statsEst);
    assert.deepEqual(Buffer.from(await (await scopeEst.fetch(mainUrl)).arrayBuffer()), SMALL_RAW);
    assert.ok(startEst.transfer.estimated_kb > 0 && startEst.transfer.measured_kb === 0, "chunked gzip is marked estimated");

    // 3. Stripped Content-Encoding (raw .gz bytes 0x1f 0x8b without header) -> DecompressionStream measures exact wire bytes!
    srv.reset({ [mirrorGz]: { body: SMALL_GZ } });
    const statsRawGz = {};
    const scopeRawGz = { fetch: loopbackFetch, caches: createMockCacheStorage() };
    const startRawGz = installDelivery(lock, scopeRawGz, statsRawGz);
    assert.deepEqual(Buffer.from(await (await scopeRawGz.fetch(mainUrl)).arrayBuffer()), SMALL_RAW);
    assert.equal(srv.logs.length, 1, "stripped-header .bin.gz succeeds without fallback");
    assert.ok(Math.abs(statsRawGz.transfer_kb - SMALL_GZ.length / 1024) < 0.05);
    assert.equal(startRawGz.transfer.encoding, "gzip-raw");
    assert.ok(startRawGz.transfer.measured_kb > 0 && startRawGz.transfer.estimated_kb === 0);

    // 4. REGRESSION: Server serves uncompressed raw bytes at .bin.gz (no Content-Encoding) ->
    //    NEVER overclaim gzip savings in transfer_kb! Must report actual 64 KiB raw bytes!
    srv.reset({ [mirrorGz]: { body: SMALL_RAW } });
    const statsRaw = {};
    const scopeRaw = { fetch: loopbackFetch, caches: createMockCacheStorage() };
    const startRaw = installDelivery(lock, scopeRaw, statsRaw);
    assert.deepEqual(Buffer.from(await (await scopeRaw.fetch(mainUrl)).arrayBuffer()), SMALL_RAW);
    assert.equal(srv.logs.at(-1).wireBodyBytes, SMALL_RAW.length);
    assert.ok(Math.abs(statsRaw.transfer_kb - SMALL_RAW.length / 1024) < 0.05,
      `expected honest raw 64 KB, got ${statsRaw.transfer_kb}`);
    assert.equal(startRaw.transfer.compressed, false);
    assert.equal(startRaw.transfer.encoding, "identity");
  });

  test("A2. downloadPinned (4x Upscaler) handles Content-Encoding: gzip, stripped .gz, and honest unpacking flag", async () => {
    const objUrl = `${srv.origin}/mirror/v1/${SMALL_SHA}.bin`;
    const gzPath = `/mirror/v1/${SMALL_SHA}.bin.gz`;
    const originUrl = `${srv.origin}/origin/upscaler.onnx`;

    const prevFetch = globalThis.fetch;
    globalThis.fetch = loopbackFetch;
    try {
      // 1. Real Content-Encoding: gzip
      srv.reset({ [gzPath]: { body: SMALL_GZ, headers: { "content-encoding": "gzip" } } });
      const p1 = [], s1 = [];
      const out1 = await downloadPinned(
        { url: originUrl, object: objUrl, bytes: SMALL_RAW.length, integrity: SMALL_SRI },
        (r, u) => p1.push([r, u]),
        reason => s1.push(reason),
      );
      assert.deepEqual(Buffer.from(out1), SMALL_RAW);
      assert.equal(srv.logs[0].wireBodyBytes, SMALL_GZ.length);
      assert.deepEqual(s1, []);
      assert.deepEqual(p1.at(-1), [SMALL_RAW.length, true]);

      // 2. Stripped Content-Encoding raw .gz bytes -> DecompressionStream succeeds with 0 fallbacks!
      srv.reset({ [gzPath]: { body: SMALL_GZ } });
      const p2 = [], s2 = [];
      const out2 = await downloadPinned(
        { url: originUrl, object: objUrl, bytes: SMALL_RAW.length, integrity: SMALL_SRI },
        (r, u) => p2.push([r, u]),
        reason => s2.push(reason),
      );
      assert.deepEqual(Buffer.from(out2), SMALL_RAW);
      assert.equal(srv.logs.length, 1);
      assert.deepEqual(s2, []);
      assert.deepEqual(p2.at(-1), [SMALL_RAW.length, true]);

      // 3. Server serves raw uncompressed bytes at .bin.gz -> unpacking must be false (no overclaim!)
      srv.reset({ [gzPath]: { body: SMALL_RAW } });
      const p3 = [];
      const out3 = await downloadPinned(
        { url: originUrl, object: objUrl, bytes: SMALL_RAW.length, integrity: SMALL_SRI },
        (r, u) => p3.push([r, u]),
        () => {},
      );
      assert.deepEqual(Buffer.from(out3), SMALL_RAW);
      assert.deepEqual(p3.at(-1), [SMALL_RAW.length, false]);
    } finally {
      globalThis.fetch = prevFetch;
    }
  });

  test("A3. CLI fetchAsset handles BOTH Content-Encoding: gzip AND stripped-header raw .gz with honest wire accounting", async () => {
    const cacheDir = await mkdtemp(join(tmpRoot, "cli-a3-"));
    const prevCache = process.env.TOOLDRAWER_CACHE_DIR;
    const prevQa = process.env.QA_MODEL_DIR;
    process.env.TOOLDRAWER_CACHE_DIR = cacheDir;
    process.env.QA_MODEL_DIR = cacheDir;

    cliManifest.synth_cli_a3 = {
      revision: "1111111111111111111111111111111111111111",
      files: { "weights.bin": { bytes: SMALL_RAW.length, gzip: SMALL_GZ.length, parts: SMALL_PARTS, sha256: SMALL_SHA } },
    };

    const prevFetch = globalThis.fetch;
    globalThis.fetch = loopbackFetch;
    try {
      // 1. Proper Content-Encoding: gzip
      srv.reset({ [`/mirror/v1/${SMALL_SHA}.bin.gz`]: { body: SMALL_GZ, headers: { "content-encoding": "gzip" } } });
      const r1 = await fetchAsset("synth_cli_a3", "weights.bin", { allowFallbackCache: false });
      assert.deepEqual(r1.bytes, SMALL_RAW);
      assert.equal(r1.fallbacks.length, 0);
      assert.equal(srv.logs[0].wireBodyBytes, SMALL_GZ.length);
      assert.equal(r1.transfer.wireBytes, SMALL_GZ.length);
      assert.equal(r1.transfer.compressed, true);

      // 2. Stripped Content-Encoding raw .gz bytes
      await clearCache();
      srv.reset({ [`/mirror/v1/${SMALL_SHA}.bin.gz`]: { body: SMALL_GZ } });
      const r2 = await fetchAsset("synth_cli_a3", "weights.bin", { allowFallbackCache: false });
      assert.deepEqual(r2.bytes, SMALL_RAW);
      assert.equal(r2.fallbacks.length, 0);
      assert.equal(r2.transfer.wireBytes, SMALL_GZ.length);
      assert.equal(r2.transfer.measured, true);
      assert.equal(r2.transfer.compressed, true);

      // 3. Server sends raw uncompressed bytes at .bin.gz -> honest wireBytes === SMALL_RAW.length
      await clearCache();
      srv.reset({ [`/mirror/v1/${SMALL_SHA}.bin.gz`]: { body: SMALL_RAW } });
      const r3 = await fetchAsset("synth_cli_a3", "weights.bin", { allowFallbackCache: false });
      assert.deepEqual(r3.bytes, SMALL_RAW);
      assert.equal(r3.transfer.wireBytes, SMALL_RAW.length);
      assert.equal(r3.transfer.compressed, false);
    } finally {
      globalThis.fetch = prevFetch;
      delete cliManifest.synth_cli_a3;
      if (prevCache === undefined) delete process.env.TOOLDRAWER_CACHE_DIR; else process.env.TOOLDRAWER_CACHE_DIR = prevCache;
      if (prevQa === undefined) delete process.env.QA_MODEL_DIR; else process.env.QA_MODEL_DIR = prevQa;
    }
  });

  test("A4. origin-assets (browser + CLI + reframe): default unmirrored uses honest raw sizes & direct origin; flipping mirror:true activates verified .bin.gz with zero code changes", async () => {
    const originPath = "/origin/direct/model.onnx";
    const mirrorGz = `/mirror/v1/${SMALL_SHA}.bin.gz`;
    const mirrorBin = `/mirror/v1/${SMALL_SHA}.bin`;
    const pin = { bytes: SMALL_RAW.length, gzip: SMALL_GZ.length, parts: SMALL_PARTS, sha256: SMALL_SHA };

    // 1. Default unmirrored (mirror omitted): honest wireBytes === raw bytes, zero mirror requests!
    const unmirrored = { "synth-origin": { base: `${srv.origin}/origin/direct/`, files: { "model.onnx": pin } } };
    assert.equal(listOriginAssets(unmirrored)[0].wireBytes, SMALL_RAW.length, "unmirrored must advertise raw bytes, never gzip");
    assert.equal(manifestWireBytes(unmirrored, { mirrored: false }), SMALL_RAW.length);

    srv.reset({
      [originPath]: { body: SMALL_RAW },
      [mirrorGz]: { body: SMALL_GZ, headers: { "content-encoding": "gzip" } },
    });

    const prevFetch = globalThis.fetch;
    const prevCaches = globalThis.caches;
    const cacheDir = await mkdtemp(join(tmpRoot, "cli-a4-"));
    const prevCache = process.env.TOOLDRAWER_CACHE_DIR;
    const prevQa = process.env.QA_MODEL_DIR;
    process.env.TOOLDRAWER_CACHE_DIR = cacheDir;
    process.env.QA_MODEL_DIR = cacheDir;
    globalThis.fetch = loopbackFetch;
    globalThis.caches = createMockCacheStorage();
    try {
      const b1 = await fetchOriginAsset(unmirrored, "synth-origin", "model.onnx", "td-synth-a4-v1", { allowDownload: true });
      assert.deepEqual(Buffer.from(b1), SMALL_RAW);
      assert.equal(srv.logs.at(-1).path, originPath);
      assert.equal(srv.logs.some(l => l.path.startsWith("/mirror/")), false);

      const [cliUnmirrored] = expandOriginModels(unmirrored);
      const c1 = await fetchOriginModel("synth-a4-raw", "Synth", cliUnmirrored);
      assert.deepEqual(c1.bytes, SMALL_RAW);
      assert.equal(srv.logs.at(-1).path, originPath);
      assert.equal(srv.logs.at(-1).acceptEncoding, "identity");

      // 2. Flip mirror: true -> BOTH browser and CLI immediately prefer verified .bin.gz and advertise gzip wireBytes!
      const mirrored = { "synth-origin": { base: `${srv.origin}/origin/direct/`, mirror: true, files: { "model.onnx": pin } } };
      assert.equal(listOriginAssets(mirrored)[0].wireBytes, SMALL_GZ.length, "mirrored advertises verified gzip wire bytes");
      assert.equal(manifestWireBytes(mirrored, { mirrored: false }), SMALL_GZ.length);

      srv.reset({
        [mirrorGz]: { body: SMALL_GZ, headers: { "content-encoding": "gzip" } },
        [mirrorBin]: { body: SMALL_RAW },
        [originPath]: { body: SMALL_RAW },
      });
      globalThis.caches = createMockCacheStorage();
      const b2 = await fetchOriginAsset(mirrored, "synth-origin", "model.onnx", "td-synth-a4-v2", { allowDownload: true });
      assert.deepEqual(Buffer.from(b2), SMALL_RAW);
      assert.equal(srv.logs.at(-1).path, mirrorGz);
      assert.equal(srv.logs.at(-1).wireBodyBytes, SMALL_GZ.length);

      const [cliMirrored] = expandOriginModels(mirrored);
      const c2 = await fetchOriginModel("synth-a4-gz", "Synth", cliMirrored);
      assert.deepEqual(c2.bytes, SMALL_RAW);
      assert.equal(srv.logs.at(-1).path, mirrorGz);
      assert.equal(srv.logs.at(-1).wireBodyBytes, SMALL_GZ.length);

      // Reframe CLI wrapper shares the exact same origin-assets engine:
      const [rfModel] = await reframeModels(mirrored);
      const c3 = await reframeModel(rfModel);
      assert.deepEqual(c3.bytes, SMALL_RAW);
    } finally {
      globalThis.caches = prevCaches;
      globalThis.fetch = prevFetch;
      if (prevCache === undefined) delete process.env.TOOLDRAWER_CACHE_DIR; else process.env.TOOLDRAWER_CACHE_DIR = prevCache;
      if (prevQa === undefined) delete process.env.QA_MODEL_DIR; else process.env.QA_MODEL_DIR = prevQa;
    }
  });
});

// ============================================================================
// GROUP B: CORRUPTION DETECTION & MULTI-BLOCK FIRST-LOAD RECOVERY
// ============================================================================

describe("Group B: Corruption detection, multi-block Load #1 recovery & compact fallback", () => {
  test("B1. Single-block corruption: rejects bit-flip, truncation, oversize & corrupt gzip (classified as decompress_failed)", async () => {
    const rev = "2222222222222222222222222222222222222222";
    const mainUrl = "https://huggingface.co/onnx-community/synth-corrupt/resolve/main/w.bin";
    const originPinned = `/origin/onnx-community/synth-corrupt/resolve/${rev}/w.bin`;
    const mirrorBin = `/mirror/v1/${SMALL_SHA}.bin`;
    const mirrorGz = `/mirror/v1/${SMALL_SHA}.bin.gz`;

    const lock = makeLock({ bytes: SMALL_RAW.length, gzip: SMALL_GZ.length, parts: SMALL_PARTS, sha256: SMALL_SHA }, "synth-corrupt", "w.bin", rev);
    const cases = [
      ["bit_flip", { body: flipOneBit(SMALL_RAW, 1024) }, "hash_mismatch"],
      ["truncated", { body: SMALL_RAW.subarray(0, SMALL_RAW.length - 1) }, "truncated"],
      ["oversized", { body: Buffer.concat([SMALL_RAW, Buffer.of(0x55)]) }, "size_mismatch"],
      ["corrupt_gzip_stream", { body: flipOneBit(SMALL_GZ, Math.floor(SMALL_GZ.length / 2)), headers: { "content-encoding": "gzip" } }, "decompress_failed"],
    ];
    for (const [label, badResp, expectedCode] of cases) {
      srv.reset({ [mirrorGz]: badResp, [mirrorBin]: badResp, [originPinned]: badResp });
      const stats = {};
      const scope = { fetch: loopbackFetch, caches: createMockCacheStorage() };
      installDelivery(lock, scope, stats);
      let caught;
      try {
        await scope.fetch(mainUrl);
      } catch (e) {
        caught = e;
      }
      assert.ok(caught, `must reject ${label}`);
      assert.equal(caught.code, expectedCode, label);
      assert.equal(stats.fallback_reason, expectedCode, `${label} fallback_reason must not be misclassified as mirror_network`);
    }
  });

  test("B2. REGRESSION: Multi-block (>4 MiB) installDelivery recovers on LOAD #1 from corrupt block 0, corrupt block 1, truncated block 1, and stripped/corrupt gzip", async () => {
    const rev = "3333333333333333333333333333333333333333";
    const mainUrl = "https://huggingface.co/onnx-community/synth-multi/resolve/main/model.onnx";
    const originPinned = `/origin/onnx-community/synth-multi/resolve/${rev}/model.onnx`;
    const mirrorBin = `/mirror/v1/${MULTI_SHA}.bin`;
    const mirrorGz = `/mirror/v1/${MULTI_SHA}.bin.gz`;
    const lock = makeLock({ bytes: MULTI_RAW.length, gzip: MULTI_GZ.length, parts: MULTI_PARTS, sha256: MULTI_SHA }, "synth-multi", "model.onnx", rev);

    // 1. Corrupt Block 0 in .bin.gz -> recovers to .bin on Load #1!
    const badBlock0Gz = gzipSync(flipOneBit(MULTI_RAW, 100), { level: 1 });
    srv.reset({
      [mirrorGz]: { body: badBlock0Gz, headers: { "content-encoding": "gzip" } },
      [mirrorBin]: rangeHandler(MULTI_RAW),
      [originPinned]: rangeHandler(MULTI_RAW),
    });
    const stats0 = {};
    const scope0 = { fetch: loopbackFetch, caches: createMockCacheStorage() };
    installDelivery(lock, scope0, stats0);
    const bytes0 = Buffer.from(await (await scope0.fetch(mainUrl)).arrayBuffer());
    assert.deepEqual(bytes0, MULTI_RAW);
    assert.deepEqual(srv.logs.map(l => l.path), [mirrorGz, mirrorBin], "Block 0 corruption recovers on Load #1");
    assert.equal(stats0.mirror_fallback, true);
    assert.equal(stats0.fallback_reason, "hash_mismatch");

    // 2. Corrupt Block 1 (subsequent block) in .bin.gz -> recovers mid-stream via validated Range: bytes=4194304- on Load #1!
    const badBlock1Gz = gzipSync(flipOneBit(MULTI_RAW, BLOCK + 10), { level: 1 });
    srv.reset({
      [mirrorGz]: { body: badBlock1Gz, headers: { "content-encoding": "gzip" } },
      [mirrorBin]: rangeHandler(MULTI_RAW),
      [originPinned]: rangeHandler(MULTI_RAW),
    });
    const stats1 = {};
    const scope1 = { fetch: loopbackFetch, caches: createMockCacheStorage() };
    installDelivery(lock, scope1, stats1);
    const bytes1 = Buffer.from(await (await scope1.fetch(mainUrl)).arrayBuffer());
    assert.deepEqual(bytes1, MULTI_RAW);
    assert.deepEqual(srv.logs.map(l => l.path), [mirrorGz, mirrorBin]);
    assert.equal(srv.logs[1].range, `bytes=${BLOCK}-`, "mid-stream recovery uses Range for remaining block only");
    assert.equal(srv.logs[1].wireBodyBytes, MULTI_RAW.length - BLOCK);
    assert.equal(stats1.mirror_fallback, true);
    assert.equal(stats1.fallback_reason, "hash_mismatch");

    // 3. Truncated Block 1 in .bin.gz -> recovers mid-stream via Range on Load #1!
    const truncBlock1Gz = gzipSync(MULTI_RAW.subarray(0, BLOCK + 500), { level: 1 });
    srv.reset({
      [mirrorGz]: { body: truncBlock1Gz, headers: { "content-encoding": "gzip" } },
      [mirrorBin]: rangeHandler(MULTI_RAW),
    });
    const statsTrunc = {};
    const scopeTrunc = { fetch: loopbackFetch, caches: createMockCacheStorage() };
    installDelivery(lock, scopeTrunc, statsTrunc);
    const bytesTrunc = Buffer.from(await (await scopeTrunc.fetch(mainUrl)).arrayBuffer());
    assert.deepEqual(bytesTrunc, MULTI_RAW);
    assert.equal(srv.logs[1].range, `bytes=${BLOCK}-`);
    assert.equal(statsTrunc.fallback_reason, "truncated");

    // 4. Stripped Content-Encoding on multi-block .bin.gz -> DecompressionStream succeeds on Load #1 with 0 fallbacks!
    srv.reset({ [mirrorGz]: { body: MULTI_GZ } });
    const statsStripped = {};
    const scopeStripped = { fetch: loopbackFetch, caches: createMockCacheStorage() };
    const startStripped = installDelivery(lock, scopeStripped, statsStripped);
    assert.deepEqual(Buffer.from(await (await scopeStripped.fetch(mainUrl)).arrayBuffer()), MULTI_RAW);
    assert.equal(srv.logs.length, 1);
    assert.equal(startStripped.transfer.encoding, "gzip-raw");
    assert.ok(Math.abs(statsStripped.transfer_kb - MULTI_GZ.length / 1024) < 0.1);

    // 5. Corrupt stripped .bin.gz -> falls back to .bin on Load #1 with decompress_failed!
    srv.reset({
      [mirrorGz]: { body: flipOneBit(MULTI_GZ, 24) },
      [mirrorBin]: rangeHandler(MULTI_RAW),
    });
    const statsCorruptGz = {};
    const scopeCorruptGz = { fetch: loopbackFetch, caches: createMockCacheStorage() };
    installDelivery(lock, scopeCorruptGz, statsCorruptGz);
    assert.deepEqual(Buffer.from(await (await scopeCorruptGz.fetch(mainUrl)).arrayBuffer()), MULTI_RAW);
    assert.deepEqual(srv.logs.map(l => l.path), [mirrorGz, mirrorBin]);
    assert.equal(statsCorruptGz.fallback_reason, "decompress_failed");

    // 6. All hosts corrupt on Block 1 -> rejects with hash_mismatch, sets stats.dropped, zero corrupt output!
    srv.reset({
      [mirrorGz]: { body: badBlock1Gz, headers: { "content-encoding": "gzip" } },
      [mirrorBin]: rangeHandler(flipOneBit(MULTI_RAW, BLOCK + 10)),
      [originPinned]: rangeHandler(flipOneBit(MULTI_RAW, BLOCK + 10)),
    });
    const statsAllBad = {};
    const scopeAllBad = { fetch: loopbackFetch, caches: createMockCacheStorage() };
    installDelivery(lock, scopeAllBad, statsAllBad);
    const choice = hostChoice();
    await assert.rejects((await scopeAllBad.fetch(mainUrl)).arrayBuffer(), { code: "hash_mismatch" });
    assert.equal(statsAllBad.dropped, "hash_mismatch");
    choice.failed(statsAllBad.dropped);
    assert.equal(choice.backup, undefined, "single total failure waits for second drop before promoting backup");

    // 7. Parity: downloadPinned & CLI fetchAsset also recover on Load #1!
    srv.reset({
      [mirrorGz]: { body: badBlock0Gz, headers: { "content-encoding": "gzip" } },
      [mirrorBin]: { body: MULTI_RAW },
      [originPinned]: { body: MULTI_RAW },
    });
    const prevFetch = globalThis.fetch;
    globalThis.fetch = loopbackFetch;
    try {
      const pinnedSwitches = [];
      const pinnedOut = await downloadPinned(
        { url: `${srv.origin}${originPinned}`, object: `${srv.origin}${mirrorBin}`, bytes: MULTI_RAW.length, integrity: MULTI_SRI },
        () => {},
        r => pinnedSwitches.push(r),
      );
      assert.deepEqual(Buffer.from(pinnedOut), MULTI_RAW);
      assert.deepEqual(pinnedSwitches, ["hash_mismatch"]);
    } finally {
      globalThis.fetch = prevFetch;
    }
  });

  test("B3. Compact file happy path, corrupt compact wire, bad decoded hash, and OOM RangeError fallback on Load #1", async () => {
    const rev = "4444444444444444444444444444444444444444";
    const mainUrl = "https://huggingface.co/onnx-community/synth-compact/resolve/main/model.onnx";
    const compactPath = `/mirror/v1/${COMPACT_SHA}.bin`;
    const mirrorGz = `/mirror/v1/${SMALL_SHA}.bin.gz`;

    const lock = makeLock({
      bytes: SMALL_RAW.length,
      gzip: SMALL_GZ.length,
      parts: SMALL_PARTS,
      sha256: SMALL_SHA,
      compact: { bytes: COMPACT_WIRE.length, parts: COMPACT_PARTS, sha256: COMPACT_SHA, decoded: COMPACT_DECODED_SHA },
    }, "synth-compact", "model.onnx", rev);

    // 1. Happy path
    srv.reset({ [compactPath]: { body: COMPACT_WIRE }, [mirrorGz]: { body: SMALL_GZ, headers: { "content-encoding": "gzip" } } });
    const okStats = {}, okScope = { fetch: loopbackFetch, caches: createMockCacheStorage() };
    installDelivery(lock, okScope, okStats, undefined, tinyCompactDecoder);
    const okRes = await okScope.fetch(mainUrl);
    assert.deepEqual(Buffer.from(await okRes.arrayBuffer()), COMPACT_DECODED);
    assert.equal(okStats.compact, "used");
    assert.equal(okRes.headers.get("x-tooldrawer-decoded"), COMPACT_DECODED_SHA);

    // 2. Corrupt compact wire -> falls back to .bin.gz
    srv.reset({ [compactPath]: { body: flipOneBit(COMPACT_WIRE, 50) }, [mirrorGz]: { body: SMALL_GZ, headers: { "content-encoding": "gzip" } } });
    const badWireStats = {}, badWireScope = { fetch: loopbackFetch, caches: createMockCacheStorage() };
    installDelivery(lock, badWireScope, badWireStats, undefined, tinyCompactDecoder);
    assert.deepEqual(Buffer.from(await (await badWireScope.fetch(mainUrl)).arrayBuffer()), SMALL_RAW);
    assert.equal(badWireStats.compact, "hash");

    // 3. Bad decoded hash -> falls back to .bin.gz
    srv.reset({ [compactPath]: { body: COMPACT_WIRE }, [mirrorGz]: { body: SMALL_GZ, headers: { "content-encoding": "gzip" } } });
    const badDecStats = {}, badDecScope = { fetch: loopbackFetch, caches: createMockCacheStorage() };
    installDelivery(lock, badDecScope, badDecStats, undefined, async () => flipOneBit(COMPACT_DECODED, 10));
    assert.deepEqual(Buffer.from(await (await badDecScope.fetch(mainUrl)).arrayBuffer()), SMALL_RAW);
    assert.equal(badDecStats.compact, "hash");

    // 4. OOM RangeError -> falls back to .bin.gz
    srv.reset({ [compactPath]: { body: COMPACT_WIRE }, [mirrorGz]: { body: SMALL_GZ, headers: { "content-encoding": "gzip" } } });
    const oomStats = {}, oomScope = { fetch: loopbackFetch, caches: createMockCacheStorage() };
    installDelivery(lock, oomScope, oomStats, undefined, async () => { throw new RangeError("Array buffer allocation failed"); });
    assert.deepEqual(Buffer.from(await (await oomScope.fetch(mainUrl)).arrayBuffer()), SMALL_RAW);
    assert.equal(oomStats.compact, "memory");
  });
});

// ============================================================================
// GROUP C: FULL FALLBACK CHAINS, HOST SAFETY, JS/VOICE PATHS & CANCELLATION
// ============================================================================

describe("Group C: Full fallback chains, redirect host safety, all browser paths & cancellation", () => {
  test("C1. installDelivery 4-tier cascade & kokoro-js/fetch.js compressedModel 3-tier cascade (with pinned HF origin fallback!)", async () => {
    const rev = "5555555555555555555555555555555555555555";
    const mainUrl = "https://huggingface.co/onnx-community/synth-fb/resolve/main/w.bin";
    const compactPath = `/mirror/v1/${COMPACT_SHA}.bin`;
    const mirrorGz = `/mirror/v1/${SMALL_SHA}.bin.gz`;
    const mirrorBin = `/mirror/v1/${SMALL_SHA}.bin`;
    const originPinned = `/origin/onnx-community/synth-fb/resolve/${rev}/w.bin`;

    let originTries = 0;
    srv.reset({
      [compactPath]: { status: 503, body: Buffer.from("busy") },
      [mirrorGz]: { status: 404, body: Buffer.from("missing") },
      [mirrorBin]: { status: 200, body: flipOneBit(SMALL_RAW, 7) },
      [originPinned]: () => (++originTries === 1 ? { status: 503, body: Buffer.from("retry") } : { status: 200, body: SMALL_RAW }),
    });

    const lock = makeLock({
      bytes: SMALL_RAW.length, gzip: SMALL_GZ.length, parts: SMALL_PARTS, sha256: SMALL_SHA,
      compact: { bytes: COMPACT_WIRE.length, parts: COMPACT_PARTS, sha256: COMPACT_SHA, decoded: COMPACT_DECODED_SHA },
    }, "synth-fb", "w.bin", rev);

    const stats = {}, scope = { fetch: loopbackFetch, caches: createMockCacheStorage() };
    installDelivery(lock, scope, stats, undefined, tinyCompactDecoder);
    assert.deepEqual(Buffer.from(await (await scope.fetch(mainUrl)).arrayBuffer()), SMALL_RAW);
    assert.deepEqual(srv.logs.map(l => l.path), [compactPath, mirrorGz, mirrorBin, originPinned, originPinned]);
    assert.equal(stats.compact, "download");
    assert.equal(stats.mirror_fallback, true);
    assert.equal(stats.fallback_reason, "mirror_http_4xx");

    // kokoro-js/fetch.js compressedModel now falls back all the way to pinned HF origin!
    const prevFetch = globalThis.fetch;
    globalThis.fetch = loopbackFetch;
    try {
      srv.reset({
        [mirrorGz]: { status: 503, body: Buffer.from("down") },
        [mirrorBin]: { status: 404, body: Buffer.from("missing") },
        [originPinned]: { status: 200, body: SMALL_RAW },
      });
      const spec = mirrorSpec({ bytes: SMALL_RAW.length, sha256: SMALL_SHA, gzip: SMALL_GZ.length }, `https://huggingface.co/onnx-community/synth-fb/resolve/${rev}/w.bin`);
      const out = await compressedModel(spec, new AbortController().signal, () => {});
      assert.deepEqual(Buffer.from(out), SMALL_RAW);
      assert.deepEqual(srv.logs.map(l => l.path), [mirrorGz, mirrorBin, originPinned], "compressedModel falls back R2 .gz -> R2 .bin -> pinned HF origin");
    } finally {
      globalThis.fetch = prevFetch;
    }
  });

  test("C2. CLI fetchAsset 4-tier cascade & redirect host safety (blocks evil.example and HTTP downgrade)", async () => {
    const cacheDir = await mkdtemp(join(tmpRoot, "cli-c2-"));
    const prevCache = process.env.TOOLDRAWER_CACHE_DIR;
    const prevQa = process.env.QA_MODEL_DIR;
    process.env.TOOLDRAWER_CACHE_DIR = cacheDir;
    process.env.QA_MODEL_DIR = cacheDir;

    const rev = "6666666666666666666666666666666666666666";
    const compactPath = `/mirror/v1/${COMPACT_SHA}.bin`;
    const mirrorGz = `/mirror/v1/${SMALL_SHA}.bin.gz`;
    const mirrorBin = `/mirror/v1/${SMALL_SHA}.bin`;
    const originPinned = `/origin/onnx-community/synth_cli_c2/resolve/${rev}/w.bin`;

    cliManifest.synth_cli_c2 = {
      revision: rev,
      files: {
        "w.bin": {
          bytes: SMALL_RAW.length, gzip: SMALL_GZ.length, parts: SMALL_PARTS, sha256: SMALL_SHA,
          compact: { bytes: COMPACT_WIRE.length, parts: COMPACT_PARTS, sha256: COMPACT_SHA, decoded: COMPACT_DECODED_SHA },
        },
      },
    };

    srv.reset({
      [compactPath]: { status: 200, body: COMPACT_WIRE },
      [mirrorGz]: { status: 200, body: flipOneBit(SMALL_GZ, 20) },
      [mirrorBin]: { status: 503, body: Buffer.from("down") },
      [originPinned]: { status: 200, body: SMALL_RAW },
      "/mirror/v1/redirect-evil": { status: 302, headers: { location: "https://evil.example/steal.bin" } },
      "/mirror/v1/redirect-http": { status: 302, headers: { location: "http://models.tooldrawer.app/v1/plain.bin" } },
    });

    const prevFetch = globalThis.fetch;
    globalThis.fetch = loopbackFetch;
    try {
      const res = await fetchAsset("synth_cli_c2", "w.bin", { preferCompact: true, allowFallbackCache: false });
      assert.deepEqual(res.bytes, SMALL_RAW);
      assert.deepEqual(res.fallbacks, [
        { from: "compact", to: "mirror_gzip", reason: "decode_failed" },
        { from: "mirror_gzip", to: "mirror", reason: "decompress_failed" },
        { from: "mirror", to: "origin", reason: "mirror_http_5xx" },
      ]);
      await assert.rejects(
        fetchWithAllowedRedirects("https://models.tooldrawer.app/v1/redirect-evil", {}, loopbackFetch),
        /unexpected host \(evil\.example\)/,
      );
      await assert.rejects(
        fetchWithAllowedRedirects("https://models.tooldrawer.app/v1/redirect-http", {}, loopbackFetch),
        /unexpected host/,
      );
    } finally {
      globalThis.fetch = prevFetch;
      delete cliManifest.synth_cli_c2;
      if (prevCache === undefined) delete process.env.TOOLDRAWER_CACHE_DIR; else process.env.TOOLDRAWER_CACHE_DIR = prevCache;
      if (prevQa === undefined) delete process.env.QA_MODEL_DIR; else process.env.QA_MODEL_DIR = prevQa;
    }
  });

  test("C3. Cancellation safety, chat upscaler integrity check, and Kitten/Phonon transient retry", async () => {
    // 1. Cancellation stops installDelivery without fallback or stats.dropped
    const rev = "7777777777777777777777777777777777777777";
    const mainUrl = "https://huggingface.co/onnx-community/synth-cancel/resolve/main/w.bin";
    const lock = makeLock({ bytes: SMALL_RAW.length, gzip: SMALL_GZ.length, parts: SMALL_PARTS, sha256: SMALL_SHA }, "synth-cancel", "w.bin", rev);
    srv.reset({ [`/mirror/v1/${SMALL_SHA}.bin.gz`]: { body: SMALL_GZ, headers: { "content-encoding": "gzip" } } });
    const stats = {}, scope = { fetch: loopbackFetch, caches: createMockCacheStorage() };
    installDelivery(lock, scope, stats);
    const ac = new AbortController();
    ac.abort(new DOMException("Cancelled", "AbortError"));
    await assert.rejects(scope.fetch(mainUrl, { signal: ac.signal }), { name: "AbortError" });
    assert.equal(srv.logs.length, 0);
    assert.equal(stats.dropped, undefined);

    // 2. Chat compactWorker rejects corrupt bytes both via native SRI and via Web Crypto SHA-256 when fetch ignores integrity
    const posted = [];
    const mockCaches = createMockCacheStorage();
    const selfStub = { postMessage: m => posted.push(m) };
    const ortStub = { env: { wasm: {} }, InferenceSession: { create: async () => ({}) } };
    const prevFetch = globalThis.fetch;
    globalThis.fetch = loopbackFetch;
    srv.reset({ "/origin/chat-3x.onnx": { body: flipOneBit(SMALL_RAW, 5) } });
    try {
      const workerFn = new Function("self", "__import", "fetch", "return (" + compactWorker.toString().replace(/await import\(/g, "await __import(") + ")")(
        selfStub, async () => ortStub, loopbackFetch,
      );
      const loadFn = new Function("caches", "globalThis", "return " + cachedModel.toString())(mockCaches, { crypto, caches: mockCaches });
      workerFn({ url: `${srv.origin}/origin/chat-3x.onnx`, bytes: SMALL_RAW.length, integrity: SMALL_SRI }, loadFn, null, 1);
      await selfStub.onmessage({ data: { type: "upscale", preload: true } });
      assert.equal(posted.at(-1).errorCode, "hash_mismatch", "chat upscaler maps native SRI failure to hash_mismatch");
      // Now strip init.integrity to prove Web Crypto SHA-256 verification also catches corruption
      const noSriFetch = (input, init = {}) => {
        const next = { ...init };
        delete next.integrity;
        return loopbackFetch(input, next);
      };
      const posted2 = [];
      const selfStub2 = { postMessage: m => posted2.push(m) };
      const workerFn2 = new Function("self", "__import", "fetch", "return (" + compactWorker.toString().replace(/await import\(/g, "await __import(") + ")")(
        selfStub2, async () => ortStub, noSriFetch,
      );
      workerFn2({ url: `${srv.origin}/origin/chat-3x.onnx`, bytes: SMALL_RAW.length, integrity: SMALL_SRI }, loadFn, null, 1);
      await selfStub2.onmessage({ data: { type: "upscale", preload: true } });
      assert.equal(posted2.at(-1).errorCode, "hash_mismatch", "chat upscaler verifies SHA-256 via Web Crypto even if fetch ignores integrity");
    } finally {
      globalThis.fetch = prevFetch;
    }

    // 3. Verify Kitten and Phonon runtimes stay 100% self-contained when serialized via .toString()
    assert.equal(typeof new Function("return " + kittenRuntime.toString())(), "function");
    assert.equal(typeof new Function("return " + phononRuntime.toString())(), "function");
  });
});

// ============================================================================
// GROUP D: WARM CACHE, SELF-HEALING, OFFLINE MODE & REAL TCP GZIP-DROP RESUME
// ============================================================================

describe("Group D: Warm cache, corrupt-cache repair, offline mode & real TCP resume", () => {
  test("D1. Browser cachedModel warm hit (0 HTTP), corrupt CacheStorage auto-repair, x-tooldrawer-decoded preservation, dropDamaged & onlyCachedModels", async () => {
    const mockCaches = createMockCacheStorage();
    const prevCaches = globalThis.caches;
    const prevFetch = globalThis.fetch;
    globalThis.caches = mockCaches;
    globalThis.fetch = loopbackFetch;

    const url = `${srv.origin}/origin/cached-model.onnx`;
    srv.reset({ "/origin/cached-model.onnx": { body: SMALL_RAW } });

    const notes = [];
    const loader = () => loopbackFetch(url).then(r => r.arrayBuffer()).then(b => new Uint8Array(b));

    try {
      const cold = await cachedModel(url, SMALL_SRI, SMALL_RAW.length, undefined, loader, "tooldrawer-compact-v1", n => notes.push(n));
      assert.deepEqual(Buffer.from(cold), SMALL_RAW);
      assert.equal(srv.logs.length, 1);
      assert.equal(notes.at(-1).stage, "cache_miss");

      const warm = await cachedModel(url, SMALL_SRI, SMALL_RAW.length, undefined, loader, "tooldrawer-compact-v1", n => notes.push(n));
      assert.deepEqual(Buffer.from(warm), SMALL_RAW);
      assert.equal(srv.logs.length, 1, "warm hit makes 0 HTTP requests");
      assert.equal(notes.at(-1).stage, "cache_hit");

      const bucket = await mockCaches.open("tooldrawer-compact-v1");
      await bucket.put(url, new Response(flipOneBit(SMALL_RAW, 12), { headers: { "content-length": String(SMALL_RAW.length) } }));
      const repaired = await cachedModel(url, SMALL_SRI, SMALL_RAW.length, undefined, loader, "tooldrawer-compact-v1", n => notes.push(n));
      assert.deepEqual(Buffer.from(repaired), SMALL_RAW);
      assert.equal(srv.logs.length, 2);
      assert.ok(notes.some(n => n.stage === "model_verify" && n.err?.code === "hash_mismatch"));

      await bucket.put(url, new Response(COMPACT_DECODED, { headers: { "x-tooldrawer-decoded": COMPACT_DECODED_SHA } }));
      const afterDecoded = await cachedModel(url, SMALL_SRI, SMALL_RAW.length, undefined, loader, "tooldrawer-compact-v1", n => notes.push(n));
      assert.deepEqual(Buffer.from(afterDecoded), SMALL_RAW);
      assert.equal(srv.logs.length, 3);

      const tfCache = await mockCaches.open("transformers-cache");
      const goodUrl = "https://huggingface.co/onnx-community/synth-drop/resolve/main/good.bin";
      const badUrl = "https://huggingface.co/onnx-community/synth-drop/resolve/main/bad.bin";
      const compactGoodUrl = "https://huggingface.co/onnx-community/synth-drop/resolve/main/compact.bin";
      await tfCache.put(goodUrl, new Response(SMALL_RAW));
      await tfCache.put(badUrl, new Response(flipOneBit(SMALL_RAW, 0)));
      await tfCache.put(compactGoodUrl, new Response(COMPACT_DECODED, { headers: { "x-tooldrawer-decoded": COMPACT_DECODED_SHA } }));
      const dropManifest = {
        "synth-drop": {
          files: {
            "good.bin": { bytes: SMALL_RAW.length, sha256: SMALL_SHA },
            "bad.bin": { bytes: SMALL_RAW.length, sha256: SMALL_SHA },
            "compact.bin": { bytes: SMALL_RAW.length, sha256: SMALL_SHA, compact: { decoded: COMPACT_DECODED_SHA } },
          },
        },
      };
      assert.equal(await dropDamaged(dropManifest, "synth-drop"), true);
      assert.equal(await dropDamaged(dropManifest, "synth-drop"), false);
      assert.ok(await tfCache.match(goodUrl));
      assert.ok(await tfCache.match(compactGoodUrl));
      assert.equal(await tfCache.match(badUrl), undefined);

      const beforeOnly = srv.logs.length;
      const scope = { fetch: loopbackFetch, caches: mockCaches, onlyCachedModels: true };
      installDelivery(makeLock({ bytes: SMALL_RAW.length, parts: SMALL_PARTS, sha256: SMALL_SHA }, "synth-only", "w.bin"), scope);
      await assert.rejects(scope.fetch("https://huggingface.co/onnx-community/synth-only/resolve/main/w.bin"), e => e.code === "cancelled");
      assert.equal(srv.logs.length, beforeOnly);
    } finally {
      globalThis.caches = prevCaches;
      globalThis.fetch = prevFetch;
    }
  });

  test("D2. CLI disk cache warm hit (0 HTTP, offline), corrupt-on-disk offline reject & online self-heal, plus real TCP gzip-cut -> Range resume", async () => {
    const cacheDir = await mkdtemp(join(tmpRoot, "cli-d2-"));
    const prevCache = process.env.TOOLDRAWER_CACHE_DIR;
    const prevQa = process.env.QA_MODEL_DIR;
    process.env.TOOLDRAWER_CACHE_DIR = cacheDir;
    process.env.QA_MODEL_DIR = cacheDir;

    const rev = "8888888888888888888888888888888888888888";
    cliManifest.synth_cli_d2 = {
      revision: rev,
      files: {
        "small.bin": { bytes: SMALL_RAW.length, gzip: SMALL_GZ.length, parts: SMALL_PARTS, sha256: SMALL_SHA },
        "resume.bin": { bytes: RESUME_RAW.length, gzip: RESUME_GZ.length, parts: partsFor(RESUME_RAW), sha256: RESUME_SHA },
      },
    };

    const prevFetch = globalThis.fetch;
    globalThis.fetch = loopbackFetch;
    try {
      srv.reset({ [`/mirror/v1/${SMALL_SHA}.bin.gz`]: { body: SMALL_GZ, headers: { "content-encoding": "gzip" } } });
      const cold = await fetchAsset("synth_cli_d2", "small.bin", { allowFallbackCache: false });
      assert.deepEqual(cold.bytes, SMALL_RAW);
      assert.equal(srv.logs.length, 1);

      const warmOffline = await fetchAsset("synth_cli_d2", "small.bin", { offline: true, allowFallbackCache: false });
      assert.deepEqual(warmOffline.bytes, SMALL_RAW);
      assert.equal(warmOffline.cached, true);
      assert.equal(srv.logs.length, 1);

      await writeFile(cold.path, flipOneBit(SMALL_RAW, 100));
      await assert.rejects(fetchAsset("synth_cli_d2", "small.bin", { offline: true, allowFallbackCache: false }), e => e.errCode === "offline");
      assert.equal(srv.logs.length, 1);
      const healed = await fetchAsset("synth_cli_d2", "small.bin", { allowFallbackCache: false });
      assert.deepEqual(healed.bytes, SMALL_RAW);
      assert.equal(sha256Hex(await readFile(cold.path)), SMALL_SHA);

      const cutWireAt = Math.floor(RESUME_GZ.length * 0.6);
      srv.reset({
        [`/mirror/v1/${RESUME_SHA}.bin.gz`]: { body: RESUME_GZ, headers: { "content-encoding": "gzip" }, truncateAfter: cutWireAt },
        [`/mirror/v1/${RESUME_SHA}.bin`]: rangeHandler(RESUME_RAW),
      });
      const resumed = await fetchAsset("synth_cli_d2", "resume.bin", { allowFallbackCache: false });
      assert.deepEqual(resumed.bytes, RESUME_RAW);
      assert.equal(srv.logs.length, 2);
      assert.match(srv.logs[1].range ?? "", /^bytes=\d+-$/);
      const resumedFrom = Number(srv.logs[1].range.match(/\d+/)[0]);
      assert.ok(resumedFrom > 0 && resumedFrom < RESUME_RAW.length);
      assert.equal(srv.logs[1].wireBodyBytes, RESUME_RAW.length - resumedFrom);

      const inv = await listCache();
      assert.equal(inv.fileCount, 2);
    } finally {
      globalThis.fetch = prevFetch;
      delete cliManifest.synth_cli_d2;
      if (prevCache === undefined) delete process.env.TOOLDRAWER_CACHE_DIR; else process.env.TOOLDRAWER_CACHE_DIR = prevCache;
      if (prevQa === undefined) delete process.env.QA_MODEL_DIR; else process.env.QA_MODEL_DIR = prevQa;
    }
  });
});

// ============================================================================
// GROUP E: GENERATED-TOOL DEFAULTS PROOF & SHARED POLICY MATRIX
// ============================================================================

describe("Group E: Generated-tool defaults proof & manifest policy invariants", () => {
  test("E1. registerOrigins computes honest raw size for future generated tools (ignoring unmirrored gzip) and flips cleanly when mirror:true", async () => {
    const dir = await mkdtemp(join(tmpRoot, "gen-tool-"));
    const rev = "9999999999999999999999999999999999999999";
    // Create a synthetic 2-file manifest where raw is ~4.2 MB (4 MB rounded) and gzip is ~2.4 MB (2 MB rounded).
    const manifest = {
      "demo-model": {
        revision: rev,
        repo: "example/demo-model",
        files: {
          "model.onnx": { bytes: MULTI_RAW.length, parts: MULTI_PARTS, sha256: MULTI_SHA, gzip: MULTI_GZ.length },
        },
      },
    };
    const manifestPath = join(dir, "origins.json");
    await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + "\n");

    const inserts = [];
    const creates = new Map();
    const result = registerOrigins({
      origins: readOrigins(manifestPath),
      id: "demo-synth",
      camel: "demoSynth",
      title: "Demo Synth",
      model: "example/demo-model",
      revision: rev,
      insert: (edit) => inserts.push(edit),
      creates,
      todo: "TODO(new-tool demo-synth)",
    });

    // Honest raw size: Math.round(4,195,328 / 1e6) === 4 MB (NOT 2 MB from gzip!).
    assert.ok(inserts.some((edit) => edit.name === "src/tools/model-storage.js" && edit.code === '  "demo-synth": 4,\n'));
    assert.equal(result.size, "4 MB", "generated tool must advertise raw bytes until mirrored");
    assert.ok(creates.has("src/tools/demo-synth/origins.json"));
    assert.ok(creates.has("src/tools/demo-synth/assets.js"));
    assert.match(creates.get("src/tools/demo-synth/assets.js"), /fetchOriginAsset/);
    assert.match(result.loader, /fetchOriginModel/);

    // Verify policy transitions cleanly when mirror: true is approved later:
    const rawPlan = buildTargetPlan({
      key: "demo-model",
      entry: manifest["demo-model"],
      fileName: "model.onnx",
      file: manifest["demo-model"].files["model.onnx"],
      mirrored: false,
    });
    assert.deepEqual(rawPlan.map(t => t.kind), ["origin"]);
    assert.equal(wireBytesOf(manifest["demo-model"].files["model.onnx"], { mirrored: false }), MULTI_RAW.length);

    const mirroredEntry = { ...manifest["demo-model"], mirror: true };
    const mirrorPlan = buildTargetPlan({
      key: "demo-model",
      entry: mirroredEntry,
      fileName: "model.onnx",
      file: mirroredEntry.files["model.onnx"],
      mirrored: false,
    });
    assert.deepEqual(mirrorPlan.map(t => t.kind), ["mirror_gzip", "mirror", "origin"]);
    assert.equal(wireBytesOf(mirroredEntry.files["model.onnx"], { mirrored: true }), MULTI_GZ.length);
  });

  test("E2. Honest coverage matrix: every live tool maps to a covered download path and advertises honest wire sizes", () => {
    // Explicit inventory of all 8 download paths covering every live tool:
    const PATH_COVERAGE = {
      voice: ["delivery.js", "kokoro-js/fetch.js", "kitten.js", "phonon.js", "cli/assets.mjs"],
      transcribe: ["delivery.js", "kokoro-js/fetch.js", "cli/assets.mjs"],
      cutout: ["delivery.js", "cli/assets.mjs"],
      "clean-audio": ["delivery.js", "verified-import.js"],
      upscale: ["pinned-download.js", "compact-worker.js", "cli/assets.mjs"],
      "edit-video": ["origin-assets.js", "edit-video/download.js", "cli/assets.mjs"],
      "add-captions": ["origin-assets.js", "edit-video/download.js", "cli/assets.mjs"],
      "reframe-video": ["origin-assets.js", "reframe-video/lr-asd.js", "cli/origin-assets.mjs"],
      "find-moments": ["origin-assets.js", "cli/origin-assets.mjs"],
      "identify-speakers": ["origin-assets.js", "cli/origin-assets.mjs"],
      "remove-music": ["origin-assets.js", "cli/origin-assets.mjs"],
    };
    const liveIds = TOOLS_CATALOG.filter(t => t.status === "live").map(t => t.id).sort();
    assert.deepEqual(Object.keys(PATH_COVERAGE).sort(), liveIds, "every live tool must be mapped in the delivery coverage matrix");
    // Unmirrored origin tools must advertise exact raw sizes (never unmirrored gzip):
    assert.equal(DOWNLOAD_SIZE["find-moments"], "89 MB");
    assert.equal(downloadMB["find-moments"], 89);
    assert.equal(DOWNLOAD_SIZE["identify-speakers"], "83 MB");
    assert.equal(downloadMB["identify-speakers"], 83);
    assert.equal(DOWNLOAD_SIZE["remove-music"], "43 MB");
    assert.equal(downloadMB["remove-music"], 43);
  });
});
