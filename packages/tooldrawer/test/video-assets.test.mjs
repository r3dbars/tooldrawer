// Edit Video's models come only from their publishers, are checked before use
// and are streamed from disk. Small synthetic files stand in for the real ones.
import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { VIDEO_ASSETS } from "../../../src/tools/edit-video/assets.js";
import { clearCache, findCachedAsset, inspectCachedAsset, listCache } from "../src/core/assets.mjs";
import { formatDoctor, runDoctor } from "../src/core/doctor.mjs";
import { sha256 } from "../src/core/io.mjs";
import { prepareCache } from "../src/core/prepare.mjs";
import { VIDEO_FILES, VIDEO_MODELS, videoModel } from "../src/core/video-assets.mjs";
import origins from "../src/shared/edit-video-origins.json" with { type: "json" };

const NANO = "cohere-transcribe-2.0-nano-ONNX";
const FILE = "generation_config.json";
let copy = 0;

// One pinned file replaced by a synthetic body no real cache can hold.
async function sandbox(t, size = 64) {
  const dir = await mkdtemp(join(tmpdir(), "td-video-"));
  const saved = process.env.TOOLDRAWER_CACHE_DIR, pin = origins[NANO].files[FILE];
  process.env.TOOLDRAWER_CACHE_DIR = dir;
  const body = Buffer.alloc(size, dir), digest = sha256(body);
  origins[NANO].files[FILE] = { bytes: size, sha256: digest };
  t.after(async () => {
    origins[NANO].files[FILE] = pin;
    if (saved === undefined) delete process.env.TOOLDRAWER_CACHE_DIR;
    else process.env.TOOLDRAWER_CACHE_DIR = saved;
    await chmod(dir, 0o700);
    await rm(dir, { recursive: true, force: true });
  });
  // The list is built from the pins on import, so read it again.
  const video = await import(`../src/core/video-assets.mjs?copy=${++copy}`);
  const asset = video.VIDEO_MODELS.find(m => m.sha256 === digest);
  return { dir, body, digest, asset, load: options => video.videoModel(asset, options) };
}

test("the list is the 21 files the browser worker asks for, at their publishers' addresses", () => {
  const wanted = new Map(VIDEO_ASSETS.map(({ url, bytes }) => [url, bytes]));
  assert.equal(VIDEO_MODELS.length, 21);
  assert.deepEqual(new Map(VIDEO_MODELS.map(({ url, bytes }) => [url, bytes])), wanted);
  assert.equal(new Set(VIDEO_MODELS.map(m => m.sha256)).size, 21);
  for (const model of VIDEO_MODELS) {
    assert.deepEqual(Object.keys(model), ["url", "sha256", "bytes"]);
    assert.match(model.sha256, /^[0-9a-f]{64}$/);
    assert.match(model.url, /^https:\/\/(huggingface\.co\/[^/]+\/[^/]+\/resolve\/[0-9a-f]{40}\/|files\.pythonhosted\.org\/packages\/)/);
  }
});

test("a model downloads once from its pinned address, then works offline from its path", async t => {
  const { dir, body, digest, asset, load } = await sandbox(t);
  const urls = [];
  t.mock.method(globalThis, "fetch", async url => { urls.push(String(url)); return new Response(body); });
  const first = await load();
  assert.deepEqual(first, { path: join(dir, digest + ".bin"), sha256: digest, cached: false, source: "network" });
  assert.deepEqual(await readFile(first.path), body);
  assert.deepEqual(await load({ offline: true }), { ...first, cached: true, source: "cache" });
  assert.deepEqual(urls, [asset.url]);
  assert.equal((await listCache()).fileCount, 1);
  assert.equal((await clearCache()).removedFiles, 1);
});

test("a failed or altered download never tries another host or keeps the file", async t => {
  const { dir, body, asset, load } = await sandbox(t);
  const urls = [];
  let answer = () => new Response(null, { status: 503 });
  t.mock.method(globalThis, "fetch", async url => { urls.push(String(url)); return answer(); });
  const waits = [1, 1];
  await assert.rejects(load({ waits }), { code: "network_error" });
  assert.deepEqual(urls, Array(3).fill(asset.url));
  answer = () => new Response(Buffer.alloc(body.length));
  await assert.rejects(load({ waits }), (error) => {
    assert.equal(error.message, "The model for this tool could not be downloaded.");
    assert.match(error.hint, /arrived damaged/);
    assert.match(error.details.cause, /integrity/, "the details keep what went wrong");
    assert.ok(error.details.fileName);
    return true;
  });
  answer = () => new Response(null, { status: 404 });
  urls.length = 0;
  await assert.rejects(load({ waits }), { status: 404 });
  assert.deepEqual(urls, [asset.url], "a missing file is not asked for again");
  assert.deepEqual(await readdir(dir), []);
});

test("a dropped connection continues where it stopped, in the same call", async t => {
  const size = 3 * 2 ** 20, kept = 2 * 2 ** 20;
  const { dir, body, digest, load } = await sandbox(t, size);
  const ranges = [];
  t.mock.method(globalThis, "fetch", async (url, { headers }) => {
    ranges.push(headers?.Range);
    if (headers?.Range) {
      return new Response(body.subarray(kept), { status: 206, headers: { "content-range": `bytes ${kept}-${size - 1}/${size}` } });
    }
    let sent = false;
    return new Response(new ReadableStream({
      pull(controller) {
        if (sent) return controller.error(new Error("terminated"));
        sent = true;
        controller.enqueue(new Uint8Array(body.subarray(0, kept)));
      },
    }, { highWaterMark: 0 }));
  });
  const { path } = await load({ waits: [1] });
  assert.deepEqual(ranges, [undefined, `bytes=${kept}-`]);
  assert.equal(sha256(await readFile(path)), digest);
  assert.deepEqual(await readdir(dir), [digest + ".bin"]);
});

test("offline, a missing or damaged model names the command that prepares it", async t => {
  const { dir, body, digest, load } = await sandbox(t);
  const mock = t.mock.method(globalThis, "fetch", () => assert.fail("no requests offline"));
  const helpful = { code: "network_error", errCode: "offline", hint: /tooldrawer cache prepare edit-video/ };
  await assert.rejects(load({ offline: true }), helpful);
  const { timedSpeech } = await import("../src/core/local-video.mjs");
  await assert.rejects(timedSpeech(Buffer.alloc(0), 0, { offline: true, cache: false }), {
    ...helpful, hint: /tooldrawer cache prepare add-captions/,
  });
  await writeFile(join(dir, digest + ".bin"), Buffer.alloc(body.length));
  await assert.rejects(load({ offline: true }), helpful);
  assert.equal(mock.mock.callCount(), 0);
});

test("a cache that cannot be written returns the checked bytes instead of a path",
  { skip: (process.platform === "win32" || process.getuid?.() === 0) && "needs folder permissions" }, async t => {
    const { dir, body, load } = await sandbox(t);
    t.mock.method(globalThis, "fetch", async () => new Response(body));
    await chmod(dir, 0o500);
    const result = await load();
    assert.equal(result.path, null);
    assert.deepEqual(result.bytes, body);
  });

test("a cancelled or unknown request downloads nothing", async t => {
  const { load } = await sandbox(t);
  const mock = t.mock.method(globalThis, "fetch", () => assert.fail("no requests"));
  await assert.rejects(load({ signal: AbortSignal.abort() }), { name: "AbortError" });
  for (const bad of [undefined, {}, { ...VIDEO_MODELS[0], url: "https://example.com/model.onnx" }]) {
    await assert.rejects(videoModel(bad), { code: "invalid_input" });
  }
  assert.equal(mock.mock.callCount(), 0);
});

test("cache prepare edit-video saves every listed file", async t => {
  const { dir, body, digest } = await sandbox(t);
  t.mock.method(globalThis, "fetch", async () => new Response(body));
  const all = VIDEO_FILES.splice(0, VIDEO_FILES.length, [NANO, FILE]);
  t.after(() => VIDEO_FILES.splice(0, VIDEO_FILES.length, ...all));
  const result = await prepareCache("edit-video");
  assert.deepEqual([result.tool, result.cacheDir, result.hashes], ["edit-video", dir, [digest]]);
  assert.deepEqual(await readdir(dir), [digest + ".bin"]);
  await assert.rejects(prepareCache("edit-video", { voice: "heart" }), /voice/);
});

test("doctor distinguishes a quick Edit Video size check from offline verification", async t => {
  const { dir, body, digest } = await sandbox(t);
  await writeFile(join(dir, digest + ".bin"), Buffer.alloc(body.length));
  assert.equal((await findCachedAsset(NANO, FILE, { sizeOnly: true })).sha256, digest);
  assert.equal(await findCachedAsset(NANO, FILE), null, "a normal lookup still checks the hash");

  const isVideo = key => VIDEO_FILES.some(([k]) => k === key);
  const seen = [];
  const fetch = t.mock.fn(async () => { throw new TypeError("fetch failed"); });
  const run = ({ offline = false, readOnly = false, missingVideo = false } = {}) => runDoctor({
    offline, readOnly, fetch, reframeStatus: async () => ({ files: [] }), cacheDir: dir,
    nodeVersion: "24.0.0", platform: "darwin", arch: "arm64", globalInstall: false,
    inspectAsset: async (key, file, options) => {
      if (!isVideo(key)) return { status: "verified" };
      seen.push(options.sizeOnly);
      if (missingVideo) return { status: "missing" };
      if (key === NANO && file === FILE) return inspectCachedAsset(key, file, options);
      return { status: options.sizeOnly ? "found" : "verified" };
    },
  });
  const ready = await run();
  assert.deepEqual(seen, Array(21).fill(true));
  assert.deepEqual(ready.checks.models.tools.find(({ tool }) => tool === "edit-video"),
    { tool: "edit-video", model: null, status: "ready", files: 21, verified: null, found: 21 });
  assert.match(formatDoctor(ready), /edit-video: 21 of 21 model files found \(hashes are checked when it runs\)/);

  seen.length = 0;
  const requests = fetch.mock.callCount();
  const damaged = await run({ offline: true });
  assert.deepEqual(seen, Array(21).fill(false));
  assert.deepEqual(damaged.checks.models.tools.find(({ tool }) => tool === "edit-video"),
    { tool: "edit-video", model: null, status: "corrupt", files: 21, verified: 20, corrupt: 1 });
  assert.match(formatDoctor(damaged), /edit-video: 1 of 21 model files failed an integrity check/);

  const readOnly = await run({ readOnly: true });
  assert.equal(readOnly.checks.models.tools.find(({ tool }) => tool === "edit-video").status, "corrupt");
  assert.deepEqual(await readFile(join(dir, digest + ".bin")), Buffer.alloc(body.length));

  await writeFile(join(dir, digest + ".bin"), body);
  const repaired = await run({ offline: true });
  assert.deepEqual(repaired.checks.models.tools.find(({ tool }) => tool === "edit-video"),
    { tool: "edit-video", model: null, status: "ready", files: 21, verified: 21 });
  assert.match(formatDoctor(repaired), /edit-video: 21 of 21 model files verified/);
  assert.equal(fetch.mock.callCount(), requests, "offline checks never contact the network");

  // Missing video files come from their publishers, not the model host.
  const missing = await run({ missingVideo: true });
  assert.equal(missing.ok, true);
  assert.equal(missing.checks.network.status, "warn");
  assert.match(formatDoctor(missing), /edit-video: 0 of 21 model files found in the cache\. Run `tooldrawer cache prepare edit-video` .*about 580 MB/);
});
