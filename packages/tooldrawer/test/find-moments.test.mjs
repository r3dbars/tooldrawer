import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { mkdtemp, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { getCacheDir } from "../src/core/cache-dir.mjs";
import { sha256 } from "../src/core/io.mjs";
import { findCachedOrigin } from "../src/core/origin-assets.mjs";
import { browserIndex } from "../src/tools/find-moments-browser.mjs";
import {
  findMoments,
  findMomentsCacheStatus,
  findMomentsModels,
  prepareFindMomentsModels,
} from "../src/tools/find-moments.mjs";
import { indexCachePath, readIndexCache, writeIndexCache } from "../src/tools/find-moments-media.mjs";

function hasFfmpeg() {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

test("findMoments rejects fps outside 0.1–2.0 instead of clamping", async () => {
  await assert.rejects(
    () => findMoments({ inputPath: "/tmp/unused.mp4", fps: 0 }),
    (err) => err?.code === "invalid_input" && /Invalid fps/i.test(err.message),
  );
  await assert.rejects(
    () => findMoments({ inputPath: "/tmp/unused.mp4", fps: 3 }),
    (err) => err?.code === "invalid_input" && /Invalid fps/i.test(err.message),
  );
});

test("findMomentsModels exposes pinned TinyCLIP model and tokenizer", async () => {
  const models = await findMomentsModels();
  assert.equal(models.length, 2);
  const model = models.find((m) => m.file === "onnx/model_quantized.onnx");
  const tok = models.find((m) => m.file === "tokenizer.json");
  assert.ok(model && model.bytes === 85618595);
  assert.ok(tok && tok.bytes === 3642073);
  assert.match(model.sha256, /^[0-9a-f]{64}$/);
  assert.match(tok.sha256, /^[0-9a-f]{64}$/);
});

test("findMomentsCacheStatus and prepareFindMomentsModels honor offline mode on empty cache", async () => {
  const prevCache = process.env.TOOLDRAWER_CACHE_DIR;
  const prevQaDir = process.env.QA_MODEL_DIR;
  const emptyDir = await mkdtemp(join(tmpdir(), "td-fm-empty-cache-"));
  process.env.TOOLDRAWER_CACHE_DIR = emptyDir;
  process.env.QA_MODEL_DIR = emptyDir;
  try {
    const status = await findMomentsCacheStatus();
    assert.equal(status.ready, false);
    assert.ok(status.missingBytes > 80_000_000);
    assert.equal(status.files.length, 2);

    await assert.rejects(
      () => prepareFindMomentsModels({ offline: true }),
      (err) => err?.code === "network_error",
    );
  } finally {
    if (prevCache === undefined) delete process.env.TOOLDRAWER_CACHE_DIR;
    else process.env.TOOLDRAWER_CACHE_DIR = prevCache;
    if (prevQaDir === undefined) delete process.env.QA_MODEL_DIR;
    else process.env.QA_MODEL_DIR = prevQaDir;
    await rm(emptyDir, { recursive: true, force: true });
  }
});

test("a native fallback index cannot override browser highlight scores", () => {
  const input = { modelSha256: "a", filePath: "/tmp/scenes.mp4", videoSha256: "b", fps: 1, startSec: 0, endSec: null };
  assert.notEqual(indexCachePath(input), indexCachePath({ ...input, engine: "browser" }));
});

test("indexes made before the held picture corrections expire", () => {
  const filePath = "/tmp/late-start.mp4";
  const timing = { size: 100, mtimeMs: 1000, fps: 1, startSec: 0, endSec: null };
  const input = { modelSha256: "a", filePath, videoSha256: "b", ...timing };
  const previousPath = engine => {
    const key = JSON.stringify({ v: 3, engine, model: "a", file: filePath, ...timing });
    return join(getCacheDir(), "find-moments-index", createHash("sha256").update(key).digest("hex") + ".json");
  };
  assert.notEqual(indexCachePath(input), previousPath());
  assert.notEqual(indexCachePath({ ...input, engine: "browser" }), previousPath("browser"));
});

test("findMoments index cache uses v3 format and ignores stale v1/v2 entries", async () => {
  const workDir = await mkdtemp(join(tmpdir(), "td-fm-cache-v3-"));
  const v1Path = join(workDir, "v1.json");
  const v2Path = join(workDir, "v2.json");
  const v3Path = join(workDir, "v3.json");
  try {
    const emb = new Float32Array([1, 0, 0, 0]);
    const b64 = Buffer.from(emb.buffer).toString("base64");
    for (const [ver, filePath] of [[1, v1Path], [2, v2Path]]) {
      await writeFile(filePath, JSON.stringify({
        v: ver,
        durationSec: 9,
        fps: 1,
        dim: 4,
        timestamps: [0.5],
        audioRms: [0.05],
        embeddingsBase64: b64,
      }));
      assert.equal(await readIndexCache(filePath), null);
    }

    await writeIndexCache(v3Path, {
      durationSec: 9,
      fps: 1,
      dim: 4,
      frames: [{ t: 0.5, embedding: emb, audioRms: 0.05 }],
    });
    const loaded = await readIndexCache(v3Path);
    assert.equal(loaded?.durationSec, 9);
    assert.equal(loaded?.frames?.length, 1);
    assert.equal(loaded?.frames?.[0].t, 0.5);
    assert.equal(loaded?.frames?.[0].audioRms, 0.05);

    const key = { modelSha256: "a", filePath: "/tmp/x.mp4", videoSha256: "b", startSec: 0, endSec: null };
    const pA = indexCachePath({ ...key, fps: 1 });
    const pB = indexCachePath({ ...key, fps: 0.5 });
    assert.notEqual(pA, pB);
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
});

test("findMoments validates inputs before loading models", async () => {
  const tmpDir = await mkdtemp(join(tmpdir(), "td-fm-validate-"));
  const fakeVideo = join(tmpDir, "clip.mp4");
  try {
    await assert.rejects(
      () => findMoments({ inputPath: fakeVideo }),
      (err) => err?.code === "invalid_input",
    );

    // Create a placeholder file for parameter validation checks.
    await writeFile(fakeVideo, Buffer.from("not a video"));

    await assert.rejects(
      () => findMoments({ inputPath: fakeVideo, top: 0 }),
      (err) => err?.code === "invalid_input",
    );
    await assert.rejects(
      () => findMoments({ inputPath: fakeVideo, top: 99 }),
      (err) => err?.code === "invalid_input",
    );
    await assert.rejects(
      () => findMoments({ inputPath: fakeVideo, startSec: 10, endSec: 5 }),
      (err) => err?.code === "invalid_input",
    );
    await assert.rejects(
      () => findMoments({ inputPath: fakeVideo, padSec: -1 }),
      (err) => err?.code === "invalid_input",
    );
    await assert.rejects(
      () => findMoments({ inputPath: fakeVideo, padSec: 61 }),
      (err) => err?.code === "invalid_input",
    );
    await assert.rejects(
      () => findMoments({ inputPath: fakeVideo, query: "x".repeat(501) }),
      (err) => err?.code === "invalid_input",
    );
    await assert.rejects(
      () => findMoments({ inputPath: fakeVideo, queries: Array.from({ length: 26 }, (_, i) => `q${i}`) }),
      (err) => err?.code === "invalid_input",
    );
    await assert.rejects(
      () => findMoments({ inputPath: fakeVideo, query: "red", highlights: true }),
      (err) => err?.code === "invalid_input",
    );
    await assert.rejects(
      () => findMoments({ inputPath: fakeVideo, query: "red", queries: ["blue"] }),
      (err) => err?.code === "invalid_input",
    );
    await assert.rejects(
      () => findMoments({ inputPath: fakeVideo, query: "red", imagePath: fakeVideo }),
      (err) => err?.code === "invalid_input",
    );
    await assert.rejects(
      () => findMoments({ inputPath: fakeVideo, imagePath: fakeVideo, highlights: true }),
      (err) => err?.code === "invalid_input",
    );
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("findMoments preserves configurable top, fps, padSec and start/end while aligning short-video highlights", async (t) => {
  if (!hasFfmpeg()) {
    t.skip("needs ffmpeg on PATH");
    return;
  }
  const cacheStatus = await findMomentsCacheStatus();
  if (!cacheStatus.ready) {
    t.skip("needs cached TinyCLIP; run npm run models -- --cache first");
    return;
  }

  const examplesDir = new URL("../../../public/examples/", import.meta.url);
  const pics = ["daisy.png", "macaw.webp", "podcast.webp"].map((name) => new URL(name, examplesDir).pathname);
  const speech = new URL("speech/v1/af_heart-draft.mp3", examplesDir).pathname;
  if (!pics.every((p) => existsSync(p)) || !existsSync(speech)) {
    t.skip("needs public/examples media in this checkout");
    return;
  }

  const workDir = await mkdtemp(join(tmpdir(), "td-fm-align-"));
  const videoPath = join(workDir, "scenes-9s.mp4");
  try {
    const filter = pics.map((_, i) => `[${i}:v]scale=640:360:force_original_aspect_ratio=increase,crop=640:360,setsar=1,fps=15[v${i}]`).join(";") +
      ";[v0][v1][v2]concat=n=3:v=1:a=0[v]";
    execFileSync("ffmpeg", [
      "-v", "error", "-y",
      ...pics.flatMap((pic) => ["-loop", "1", "-t", "3", "-framerate", "15", "-i", pic]),
      "-i", speech,
      "-filter_complex", filter,
      "-map", "[v]", "-map", "3:a", "-t", "9",
      "-c:v", "libx264", "-crf", "16", "-pix_fmt", "yuv420p",
      "-c:a", "aac", "-b:a", "160k", "-ar", "48000", "-ac", "2",
      "-map_metadata", "-1", "-bitexact",
      videoPath,
    ]);

    // Default short-video highlights return all 3 scenes (matching browser minGapSec) and 9 sampled frames.
    const hlDefault = await findMoments({ inputPath: videoPath, highlights: true, noIndexCache: true, offline: true });
    assert.equal(hlDefault.sampledFrames, 9);
    assert.equal(hlDefault.moments.length, 3);
    assert.deepEqual(hlDefault.moments.map((m) => m.peakSec), [6.5, 3.5, 0.5]);

    // Configurable top and padSec still apply.
    const hlTop2 = await findMoments({ inputPath: videoPath, highlights: true, top: 2, padSec: 1, noIndexCache: true, offline: true });
    assert.equal(hlTop2.moments.length, 2);
    assert.equal(hlTop2.moments[0].start, 5.5);
    assert.equal(hlTop2.moments[0].end, 7.5);

    // Configurable fps=0.5 caps to canonical sampleTimestamps(9, 0.5) => 4 frames ([1, 3, 5, 7]).
    const hlHalfFps = await findMoments({ inputPath: videoPath, highlights: true, fps: 0.5, noIndexCache: true, offline: true });
    assert.equal(hlHalfFps.sampledFrames, 4);

    // Configurable startSec/endSec window works cleanly.
    const hlWindow = await findMoments({ inputPath: videoPath, highlights: true, startSec: 2, endSec: 7, noIndexCache: true, offline: true });
    assert.equal(hlWindow.sampledFrames, 5);
    assert.ok(hlWindow.moments.every((m) => m.peakSec >= 2 && m.peakSec <= 7));

    // Exact half-second cut boundary on even-fps (24 fps) stream: cut at 4.500s
    // must sample the post-cut scene at idx=4 (t=4.5s), matching browser <video>.currentTime.
    const cutPath = join(workDir, "cut-at-4_5s-24fps.mp4");
    const cutFilter = [pics[0], pics[1]].map((_, i) => `[${i}:v]scale=320:180:force_original_aspect_ratio=increase,crop=320:180,setsar=1,fps=24[v${i}]`).join(";") +
      ";[v0][v1]concat=n=2:v=1:a=0[v]";
    execFileSync("ffmpeg", [
      "-v", "error", "-y",
      "-loop", "1", "-t", "4.5", "-framerate", "24", "-i", pics[0],
      "-loop", "1", "-t", "4.5", "-framerate", "24", "-i", pics[1],
      "-filter_complex", cutFilter,
      "-map", "[v]", "-t", "9",
      "-c:v", "libx264", "-crf", "18", "-pix_fmt", "yuv420p",
      "-map_metadata", "-1", "-bitexact",
      cutPath,
    ]);
    const cutHl = await findMoments({ inputPath: cutPath, highlights: true, top: 1, noIndexCache: true, offline: true });
    assert.equal(cutHl.sampledFrames, 9);
    assert.equal(cutHl.moments[0].peakSec, 4.5);
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
});

async function mockIndexBrowser(t, context) {
  const { chromium } = await import("playwright-core");
  const old = process.env.TOOLDRAWER_CHROME_PATH;
  // Run on hosts without a Chrome installation. The launch below is mocked.
  process.env.TOOLDRAWER_CHROME_PATH = process.execPath;
  t.after(() => {
    if (old === undefined) delete process.env.TOOLDRAWER_CHROME_PATH;
    else process.env.TOOLDRAWER_CHROME_PATH = old;
  });
  t.mock.method(chromium, "launchPersistentContext", async () => ({
    async route() {},
    async close() {},
    ...context,
  }));
}

test("a replacement video with the same size and modification time gets its own highlights", async t => {
  if (!hasFfmpeg()) return t.skip("needs ffmpeg on PATH");
  const dir = await mkdtemp(join(tmpdir(), "td-index-"));
  const old = process.env.TOOLDRAWER_CACHE_DIR;
  process.env.TOOLDRAWER_CACHE_DIR = dir;
  t.after(async () => {
    if (old === undefined) delete process.env.TOOLDRAWER_CACHE_DIR;
    else process.env.TOOLDRAWER_CACHE_DIR = old;
    await rm(dir, { recursive: true, force: true });
  });
  const bytes = Buffer.from("synthetic highlights only");
  const pin = { sha256: sha256(bytes), bytes: bytes.length };
  await writeFile(join(dir, pin.sha256 + ".bin"), bytes);
  const origins = { fixture: { files: { "onnx/model_quantized.onnx": pin, "tokenizer.json": pin } } };
  const inputPath = join(dir, "scene.avi");
  const movie = color => execFileSync("ffmpeg", [
    "-v", "error", "-f", "lavfi", "-i", `color=${color}:s=16x16:r=1:d=5`, "-c:v", "rawvideo", "-f", "avi", "-",
  ]);
  const a = movie("red"), b = movie("blue");
  assert.equal(a.length, b.length);
  assert.notEqual(sha256(a), sha256(b));
  const put = async data => {
    await writeFile(inputPath, data);
    await utimes(inputPath, 1000, 1000);
  };
  const rows = t => [{ t, embedding: [1, 0], audioRms: null }];
  let scan;
  await mockIndexBrowser(t, {
    async newPage() {
      return { async goto() {}, locator: () => ({ async setInputFiles() {} }), async exposeFunction() {}, evaluate: () => scan() };
    },
  });
  const run = options => findMoments({ inputPath, origins, fps: 1, highlights: true, offline: true, ...options });
  await t.test("a browser scan is reused only for matching bytes", async () => {
    await put(a);
    scan = () => rows(1.5);
    assert.equal((await run()).indexCached, false);
    assert.equal((await run()).indexCached, true);
    await put(b);
    scan = () => rows(3.5);
    const fresh = await run();
    assert.deepEqual([fresh.indexCached, fresh.moments[0].peakSec], [false, 3.5]);
    assert.equal((await run({ noIndexCache: true })).indexCached, false);
  });
  await t.test("the native fallback distinguishes the same two recordings", async () => {
    scan = () => null;
    const key = { filePath: inputPath, modelSha256: pin.sha256, fps: 2, startSec: 0, endSec: null };
    for (const [data, time] of [[a, 1.5], [b, 3.5]]) {
      const cache = indexCachePath({ ...key, videoSha256: sha256(data) });
      await writeIndexCache(cache, { durationSec: 5, fps: 2, frames: rows(time), dim: 2 });
    }
    await put(a);
    const hit = await run({ fps: 2 });
    assert.deepEqual([hit.indexCached, hit.moments[0].peakSec], [true, 1.5]);
  });
  await t.test("a change during indexing preserves the old receipt and writes no stale entry", async () => {
    const outputPath = join(dir, "out.json");
    await writeFile(outputPath, "{}");
    await put(a);
    scan = async () => { await put(b); return rows(3.5); };
    await assert.rejects(run({ outputPath, overwrite: true, fps: 0.5 }), { details: { reason: "input_changed" } });
    assert.equal(await readFile(outputPath, "utf8"), "{}");
    await put(a);
    scan = () => rows(1.5);
    assert.equal((await run({ fps: 0.5 })).indexCached, false);
  });
  await t.test("a change after a cache hit also leaves the previous receipt alone", async () => {
    const outputPath = join(dir, "saved.json");
    await writeFile(outputPath, "{}");
    await put(a);
    scan = () => rows(1.5);
    await run();
    await assert.rejects(run({ outputPath, overwrite: true, onProgress({ stage }) {
      if (stage === "index") writeFileSync(inputPath, b);
    } }), { details: { reason: "input_changed" } });
    assert.equal(await readFile(outputPath, "utf8"), "{}");
  });
});

test("a Chrome crash before the first page can fall back even if close never settles", { timeout: 5000 }, async t => {
  let closing;
  const started = new Promise(resolve => { closing = resolve; });
  await mockIndexBrowser(t, {
    async newPage() { throw Error("Target page, context or browser has been closed"); },
    close() { closing(); return new Promise(() => {}); },
  });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const index = browserIndex("clip.mp4", { allowNativeFallback: true });
  await started;
  t.mock.timers.tick(6000);
  assert.equal(await index, null);
});

test("a failed index after startup still reports the error", async t => {
  const failure = Error("Could not read the input");
  await mockIndexBrowser(t, { async newPage() {
    return { async goto() {}, locator: () => ({ async setInputFiles() { throw failure; } }) };
  } });
  await assert.rejects(browserIndex("clip.mp4", {}), { errCode: "worker_failed" });
});

test("cancellation while opening the index page stops both engines", async t => {
  const controller = new AbortController();
  let closes = 0;
  await mockIndexBrowser(t, {
    async newPage() { controller.abort(); throw Error("Page closed"); },
    async close() { closes++; },
  });
  await assert.rejects(browserIndex("clip.mp4", { signal: controller.signal }), { name: "AbortError" });
  assert.equal(closes, 1);
});

test("the local index page is isolated and works after its saved models are removed", async (t) => {
  if (!(await findMomentsCacheStatus()).ready) return t.skip("needs cached TinyCLIP; run npm run models -- --cache first");
  const { chromium } = await import("playwright-core");
  const launch = chromium.launchPersistentContext;
  const isolated = [];
  let launched = false;
  t.mock.method(chromium, "launchPersistentContext", async function (...args) {
    const context = await launch.apply(this, args);
    launched = true;
    const observe = (page) => page.on("domcontentloaded", () => {
      isolated.push(page.evaluate(() => crossOriginIsolated));
    });
    context.pages().forEach(observe);
    context.on("page", observe);
    return context;
  });
  // A running server keeps verified models in memory, so their files may already be gone.
  const models = new Map();
  for (const pin of await findMomentsModels()) {
    const cached = await findCachedOrigin("find-moments", pin);
    assert.ok(cached, `Missing cached ${pin.file}`);
    const bytes = await readFile(cached.path);
    models.set(pin.file, { path: "/nonexistent/" + pin.sha256, bytes });
  }
  const input = fileURLToPath(new URL("../../../public/examples/story.mp4", import.meta.url));
  const frames = await browserIndex(input, { timestamps: [0.5, 1.5, 2.5], stepSec: 1, assets: models, onProgress() {} });
  if (!launched) return t.skip("needs Google Chrome to launch the isolated index page");
  assert.equal(frames.length, 3);
  assert.deepEqual(await Promise.all(isolated), [true]);
});

test("findMoments integration: query, index cache reuse, highlights, clip & thumbnail export", async (t) => {
  if (!hasFfmpeg()) {
    t.skip("needs ffmpeg on PATH");
    return;
  }
  const cacheStatus = await findMomentsCacheStatus();
  if (!cacheStatus.ready) {
    t.skip("needs cached TinyCLIP; run npm run models -- --cache first (or set TOOLDRAWER_CACHE_DIR)");
    return;
  }

  const workDir = await mkdtemp(join(tmpdir(), "td-fm-int-"));
  const videoPath = join(workDir, "scenes.mp4");
  const refImgPath = join(workDir, "red-ref.png");
  const clipsDir = join(workDir, "clips");
  const thumbsDir = join(workDir, "thumbs");
  const jsonOut = join(workDir, "moments.json");

  try {
    // Build a 12-second 3-color-scene test video with distinct audio volume per scene:
    // 0-4s bright red (quiet), 4-8s bright green (loud), 8-12s bright blue (quiet)
    execFileSync("ffmpeg", [
      "-v", "error", "-y",
      "-f", "lavfi", "-i", "color=c=red:s=320x180:d=4:r=10",
      "-f", "lavfi", "-i", "color=c=green:s=320x180:d=4:r=10",
      "-f", "lavfi", "-i", "color=c=blue:s=320x180:d=4:r=10",
      "-f", "lavfi", "-i", "sine=frequency=220:duration=4,volume=0.05",
      "-f", "lavfi", "-i", "sine=frequency=440:duration=4,volume=0.45",
      "-f", "lavfi", "-i", "sine=frequency=330:duration=4,volume=0.05",
      "-filter_complex", "[0:v][1:v][2:v]concat=n=3:v=1:a=0[v];[3:a][4:a][5:a]concat=n=3:v=0:a=1[a]",
      "-map", "[v]", "-map", "[a]",
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
      "-c:a", "aac", "-movflags", "+faststart",
      videoPath,
    ]);

    // Extract frame at 1s as reference photo for image-query test.
    execFileSync("ffmpeg", ["-v", "error", "-y", "-ss", "1", "-i", videoPath, "-frames:v", "1", refImgPath]);

    // 1) Text query (first run builds index cache)
    const q1 = await findMoments({
      inputPath: videoPath,
      query: "a solid red screen",
      top: 3,
      fps: 1,
      minScore: 0.1,
      offline: true,
      outputPath: jsonOut,
    });
    assert.equal(q1.tool, "find-moments");
    assert.equal(q1.mode, "query");
    assert.equal(q1.indexCached, false);
    assert.equal(q1.sampledFrames, 12);
    assert.ok(q1.matchCount >= 1);
    assert.ok(q1.moments[0].peakSec <= 4.5, `Expected red scene peak <= 4.5s, got ${q1.moments[0].peakSec}`);
    assert.equal(q1.outputPath, jsonOut);
    assert.equal(existsSync(jsonOut), true);
    assert.ok(typeof q1.bytes === "number" && q1.bytes > 0);
    assert.match(q1.sha256, /^[0-9a-f]{64}$/);
    assert.equal(q1.moments[0].query, "a solid red screen");
    const savedJson = JSON.parse(await readFile(jsonOut, "utf8"));
    assert.equal(savedJson.tool, "find-moments");
    assert.equal(savedJson.moments.length, q1.moments.length);
    assert.ok(savedJson.chapters.includes("a solid red screen"));

    // 2) Second query reuses index cache, omits phantom bytes/sha256 without outputPath, and runs quickly
    const t0 = performance.now();
    const q2 = await findMoments({
      inputPath: videoPath,
      query: "a solid blue screen",
      top: 3,
      fps: 1,
      minScore: 0.1,
      offline: true,
    });
    const elapsedMs = performance.now() - t0;
    assert.equal(q2.indexCached, true);
    assert.equal("bytes" in q2, false);
    assert.equal("sha256" in q2, false);
    assert.ok(q2.matchCount >= 1);
    assert.ok(q2.moments[0].peakSec >= 7.5, `Expected blue scene peak >= 7.5s, got ${q2.moments[0].peakSec}`);
    assert.ok(elapsedMs < 2000, `Cached query took too long: ${elapsedMs.toFixed(1)} ms`);

    // 2b) Multi-query round-robin diversity ensures both queries appear in top results
    const qMulti = await findMoments({
      inputPath: videoPath,
      queries: ["a solid red screen", "a solid blue screen"],
      top: 2,
      fps: 1,
      minScore: 0.1,
      offline: true,
    });
    assert.equal(qMulti.mode, "queries");
    const multiQueries = new Set(qMulti.moments.map((m) => m.query));
    assert.equal(multiQueries.has("a solid red screen"), true);
    assert.equal(multiQueries.has("a solid blue screen"), true);

    // 3) Reference image query
    const qImg = await findMoments({
      inputPath: videoPath,
      imagePath: refImgPath,
      top: 2,
      fps: 1,
      offline: true,
    });
    assert.equal(qImg.mode, "image");
    assert.equal(qImg.indexCached, true);
    assert.ok(qImg.matchCount >= 1);
    assert.ok(qImg.moments[0].score > 0.9, `Expected self-match score > 0.9, got ${qImg.moments[0].score}`);
    assert.ok(qImg.moments[0].peakSec <= 4.5);

    // 4) Highlights + clip export + thumbnail export
    const hl = await findMoments({
      inputPath: videoPath,
      highlights: true,
      top: 2,
      fps: 1,
      padSec: 1,
      exportClipsDir: clipsDir,
      thumbnailsDir: thumbsDir,
      offline: true,
    });
    assert.equal(hl.mode, "highlights");
    assert.equal(hl.indexCached, true);
    assert.ok(hl.matchCount >= 1);
    assert.equal(hl.exportedClips.length, hl.moments.length);
    assert.equal(hl.thumbnails.length, hl.moments.length);

    for (const clip of hl.exportedClips) {
      const st = await stat(clip.path);
      assert.ok(st.size > 1000);
    }
    for (const thumb of hl.thumbnails) {
      const st = await stat(thumb.path);
      assert.ok(st.size > 200);
    }
    // Receipt must never expose raw embeddings
    assert.equal(JSON.stringify(hl).includes("embedding"), false);
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
});
