import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  findMoments,
  findMomentsCacheStatus,
  findMomentsModels,
  prepareFindMomentsModels,
} from "../src/tools/find-moments.mjs";

function hasFfmpeg() {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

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
  const emptyDir = await mkdtemp(join(tmpdir(), "td-fm-empty-cache-"));
  process.env.TOOLDRAWER_CACHE_DIR = emptyDir;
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
    await rm(emptyDir, { recursive: true, force: true });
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
    const { writeFile } = await import("node:fs/promises");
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

test("findMoments integration: query, index cache reuse, highlights, clip & thumbnail export", async (t) => {
  if (!hasFfmpeg()) {
    t.skip("ffmpeg not available on PATH");
    return;
  }
  const cacheStatus = await findMomentsCacheStatus();
  if (!cacheStatus.ready) {
    t.skip("TinyCLIP model not cached locally (set TOOLDRAWER_CACHE_DIR to run offline integration test)");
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
