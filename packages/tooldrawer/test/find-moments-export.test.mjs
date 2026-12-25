import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test from "node:test";
import { sha256 } from "../src/core/io.mjs";
import { sampleTimestamps } from "../src/shared/find-moments/core.js";
import { indexCachePath, writeIndexCache } from "../src/tools/find-moments-media.mjs";
import { findMoments } from "../src/tools/find-moments.mjs";

function pixel(path) {
  return execFileSync("ffmpeg", [
    "-v", "error", "-i", path, "-frames:v", "1", "-vf", "scale=1:1", "-pix_fmt", "rgb24", "-f", "rawvideo", "-",
  ]);
}

test("cached highlights export the ranked frames, including the last displayed frame", async t => {
  if (spawnSync("ffmpeg", ["-version"]).error) return t.skip("requires ffmpeg");
  const dir = await mkdtemp(join(tmpdir(), "td-moments-export-"));
  const previous = process.env.TOOLDRAWER_CACHE_DIR;
  process.env.TOOLDRAWER_CACHE_DIR = dir;
  t.after(async () => {
    if (previous === undefined) delete process.env.TOOLDRAWER_CACHE_DIR;
    else process.env.TOOLDRAWER_CACHE_DIR = previous;
    await rm(dir, { recursive: true, force: true });
  });
  const inputPath = join(dir, "silent.mp4");
  // Only the last frame is blue. A seek to an earlier frame would return red.
  execFileSync("ffmpeg", [
    "-v", "error", "-f", "lavfi", "-i", "color=red:s=64x64:r=4:d=4",
    "-vf", "drawbox=color=blue:t=fill:enable='eq(n,15)'", "-c:v", "libx264", inputPath,
  ]);
  const { size, mtimeMs } = await stat(inputPath);
  // A cache hit needs verified asset bytes but never opens an inference session.
  const bytes = Buffer.from("synthetic index only");
  const pin = { sha256: sha256(bytes), bytes: bytes.length };
  await writeFile(join(dir, pin.sha256 + ".bin"), bytes);
  const origins = { fixture: { files: { "onnx/model_quantized.onnx": pin, "tokenizer.json": pin } } };

  async function run(startSec, padSec, { clips = true, thumbnails = true } = {}) {
    const fps = 2;
    const frames = sampleTimestamps(4, fps, { startSec }).map(t => ({ t, embedding: [1, 0], audioRms: null }));
    const cache = indexCachePath({
      modelSha256: pin.sha256, filePath: inputPath, size, mtimeMs, fps, startSec, endSec: null, engine: "browser",
    });
    await writeIndexCache(cache, { durationSec: 4, fps, frames, dim: 2 });
    const folder = join(dir, String(startSec));
    const result = await findMoments({
      inputPath, startSec, padSec, fps, origins, offline: true, full: true,
      exportClipsDir: clips ? folder : undefined, thumbnailsDir: thumbnails ? folder : undefined,
      outputPath: join(folder, "out.json"),
    });
    assert.equal(result.indexCached, true);
    const saved = JSON.parse(await readFile(result.outputPath, "utf8"));
    assert.deepEqual(saved.moments, result.moments);
    assert.equal(saved.chapters, result.chapters);
    return saved;
  }

  await t.test("ties keep distinct filenames even when padded starts share a second", async () => {
    const { moments, exportedClips, thumbnails } = await run(0, 2);
    assert.deepEqual(moments.map(m => [m.rank, m.start, m.peakSec]), [[1, 0, 0.25], [2, 0.75, 2.75]]);
    assert.deepEqual(exportedClips.map(c => basename(c.path)), ["moment-01_00m00s.mp4", "moment-02_00m00s.mp4"]);
    assert.deepEqual(thumbnails.map(c => basename(c.path)), ["moment-01_00m00s.jpg", "moment-02_00m02s.jpg"]);
    for (const file of [...exportedClips, ...thumbnails]) assert.ok(pixel(file.path)[0] > 200);
  });

  await t.test("a seek within the final frame cannot silently save an empty MP4", async () => {
    const { exportedClips } = await run(3.9, 0, { thumbnails: false });
    assert.ok(pixel(exportedClips[0].path)[2] > 200);
  });

  await t.test("a JSON-only export does not place a chapter at EOF", async () => {
    const { moments: [m], chapters } = await run(3.996, 0, { clips: false, thumbnails: false });
    assert.deepEqual([m.start, m.peakSec, m.end], [3.75, 3.75, 4]);
    assert.equal(chapters, "0:03 Visual reveal");
  });

  await t.test("a sample rounded to the duration uses the last frame in both exports and the receipt", async () => {
    const { moments: [m], chapters, exportedClips: [clip], thumbnails: [thumb] } = await run(3.994, 0);
    assert.deepEqual([m.start, m.peakSec, m.end], [3.75, 3.75, 4]);
    assert.deepEqual([clip.start, clip.end, thumb.peakSec], [3.75, 4, 3.75]);
    assert.equal(chapters, "0:03 Visual reveal");
    assert.equal(basename(clip.path), "moment-01_00m03s.mp4");
    assert.equal(basename(thumb.path), "moment-01_00m03s.jpg");
    for (const file of [m.clipPath, m.thumbnailPath]) assert.ok(pixel(file)[2] > 200);
  });
});
