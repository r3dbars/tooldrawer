import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { sha256 } from "../src/core/io.mjs";
import { sampleTimestamps } from "../src/shared/find-moments/core.js";
import { indexCachePath, streamEncodeVideoFrames, writeIndexCache } from "../src/tools/find-moments-media.mjs";
import { findMoments } from "../src/tools/find-moments.mjs";

function pixel(path) {
  return execFileSync("ffmpeg", [
    "-v", "error", "-i", path, "-frames:v", "1", "-vf", "scale=1:1", "-pix_fmt", "rgb24", "-f", "rawvideo", "-",
  ]);
}

test("cached highlights export the ranked frames, including the last displayed frame", async t => {
  if (spawnSync("ffmpeg", ["-version"]).error) return t.skip("needs ffmpeg on PATH");
  const dir = await mkdtemp(join(tmpdir(), "td-moments-export-"));
  const previous = process.env.TOOLDRAWER_CACHE_DIR;
  process.env.TOOLDRAWER_CACHE_DIR = dir;
  t.after(async () => {
    if (previous === undefined) delete process.env.TOOLDRAWER_CACHE_DIR;
    else process.env.TOOLDRAWER_CACHE_DIR = previous;
    await rm(dir, { recursive: true, force: true });
  });
  const silent = join(dir, "silent.mp4");
  // Only the last frame is blue. A seek to an earlier frame would return red.
  execFileSync("ffmpeg", [
    "-v", "error", "-f", "lavfi", "-i", "color=red:s=64x64:r=4:d=4",
    "-vf", "drawbox=color=blue:t=fill:enable='eq(n,15)'", "-c:v", "libx264", silent,
  ]);
  // A cache hit needs verified asset bytes but never opens an inference session.
  const bytes = Buffer.from("synthetic index only");
  const pin = { sha256: sha256(bytes), bytes: bytes.length };
  await writeFile(join(dir, pin.sha256 + ".bin"), bytes);
  const origins = { fixture: { files: { "onnx/model_quantized.onnx": pin, "tokenizer.json": pin } } };

  async function run(startSec, padSec, {
    clips = true, thumbnails = true, inputPath = silent, durationSec = 4, endSec = null,
  } = {}) {
    const { size, mtimeMs } = await stat(inputPath);
    const fps = 2;
    const frames = sampleTimestamps(durationSec, fps, { startSec, endSec })
      .map(t => ({ t, embedding: [1, 0], audioRms: null }));
    const cache = indexCachePath({
      modelSha256: pin.sha256, filePath: inputPath, size, mtimeMs, fps, startSec, endSec, engine: "browser",
    });
    await writeIndexCache(cache, { durationSec, fps, frames, dim: 2 });
    const folder = join(dir, basename(inputPath) + startSec);
    const result = await findMoments({
      inputPath, startSec, endSec, padSec, fps, origins, offline: true, full: true,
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

  await t.test("a hit between frame boundaries exports the displayed frame and the exact padded duration", async t => {
    if (spawnSync("ffprobe", ["-version"]).error) return t.skip("needs ffprobe on PATH for timestamps");
    // Red at 0, green at 0.25 and blue at 2.10. The last frame lasts one second.
    const inputPath = join(dir, "held.mp4");
    execFileSync("ffmpeg", [
      "-v", "error", "-f", "lavfi", "-i", "color=red:s=64x64:r=1:d=3",
      "-vf", [
        "drawbox=color=lime:t=fill:enable='eq(n,1)'",
        "drawbox=color=blue:t=fill:enable='eq(n,2)'",
        "settb=1/1000", "setpts='if(eq(N,2),2100,N*250)'",
      ].join(","),
      "-fps_mode", "passthrough", "-enc_time_base", "1:1000", "-bf", "0", "-c:v", "libx264", inputPath,
    ]);
    const options = { inputPath, durationSec: 3.1 };
    const held = await run(0.62, 0, { ...options, endSec: 0.64 });
    const [hit] = held.moments;
    assert.deepEqual([hit.start, hit.end, hit.peakSec], [0.63, 1.13, 0.63]);
    for (const file of [hit.clipPath, hit.thumbnailPath]) assert.ok(pixel(file)[1] > 200);

    const padded = await run(3.08, 2, options);
    const [clip] = padded.exportedClips;
    assert.deepEqual([clip.start, clip.end], [1.09, 3.1]);
    assert.ok(pixel(clip.path)[1] > 200);
    assert.ok(pixel(padded.thumbnails[0].path)[2] > 200);
    const info = JSON.parse(execFileSync("ffprobe", [
      "-v", "error", "-show_entries", "frame=pts_time:stream=duration", "-of", "json", clip.path,
    ]));
    assert.deepEqual(info.frames.map(f => Number(f.pts_time)), [0, 1.01]);
    assert.equal(Number(info.streams[0].duration), 2.01);
  });

  await t.test("a fractional first frame never pulls the excluded end frame into the clip", async t => {
    if (spawnSync("ffprobe", ["-version"]).error) return t.skip("needs ffprobe on PATH for timestamps");
    const inputPath = join(dir, "film.mp4");
    execFileSync("ffmpeg", [
      "-v", "error", "-f", "lavfi", "-i", "color=red:s=64x64:r=24:d=1.25",
      "-c:v", "libx264", "-video_track_timescale", "24000", inputPath,
    ]);
    const { exportedClips: [clip] } = await run(0.52, 0.47, { inputPath, durationSec: 1.25, endSec: 0.54 });
    assert.deepEqual([clip.start, clip.end], [0.06, 1]);
    const { frames } = JSON.parse(execFileSync("ffprobe", [
      "-v", "error", "-show_entries", "frame=pts_time,duration_time", "-of", "json", clip.path,
    ]));
    // Frame 1 is held at the start. Frame 24 is exactly at the exclusive end.
    assert.deepEqual(frames.map(f => Math.round(Number(f.pts_time) * 1e6)),
      Array.from({ length: 23 }, (_, i) => i === 0 ? 0 : Math.round((i + 1) * 1e6 / 24) - 60000));
    assert.equal(Number(frames.at(-1).duration_time), 0.041667);
  });

  await t.test("padding can precede the first picture and a clip can outlast its audio", async t => {
    if (spawnSync("ffprobe", ["-version"]).error) return t.skip("needs ffprobe on PATH for streams");
    const inputPath = join(dir, "offset.mp4");
    execFileSync("ffmpeg", [
      "-v", "error", "-itsoffset", "0.75", "-f", "lavfi", "-i", "color=blue:s=64x64:r=4:d=2",
      "-f", "lavfi", "-i", "anullsrc=r=48000:cl=mono:d=1.5", "-c:v", "libx264", "-c:a", "aac", inputPath,
    ]);
    const options = { inputPath, durationSec: 2.75 };
    const streams = file => JSON.parse(execFileSync("ffprobe", [
      "-v", "error", "-show_entries", "stream=codec_type,start_time,duration", "-of", "json", file,
    ])).streams.map(s => [s.codec_type, Number(s.start_time), Number(s.duration)]);

    await t.test("picture-only interval after audio ends", async () => {
      const { moments: [m] } = await run(1.99, 0, { ...options, endSec: 2.01 });
      assert.deepEqual(streams(m.clipPath), [["video", 0, 0.5]]);
      assert.ok(pixel(m.clipPath)[2] > 200);
    });
    await t.test("a valid peak with leading audio keeps its padded interval", async () => {
      const { moments: [m] } = await run(0.89, 0.4, { ...options, endSec: 0.91 });
      assert.deepEqual([m.start, m.peakSec, m.end], [0.5, 0.9, 1.3]);
      assert.deepEqual(streams(m.clipPath), [["video", 0, 0.8], ["audio", 0, 0.8]]);
      for (const file of [m.clipPath, m.thumbnailPath]) assert.ok(pixel(file)[2] > 200);
    });
    await assert.rejects(run(0.1, 0, { ...options, endSec: 0.12 }), { code: "invalid_input" });
  });

  await t.test("a cut MP4 keeps speech near the end of its edit list", async () => {
    const speech = fileURLToPath(new URL("../../../public/examples/speech/v1/af_heart-draft.mp3", import.meta.url));
    const original = join(dir, "original.mp4");
    const inputPath = join(dir, "cut.mp4");
    execFileSync("ffmpeg", [
      "-v", "error", "-f", "lavfi", "-i", "color=red:s=64x64:r=30000/1001:d=10", "-i", speech,
      "-c:v", "libx264", "-g", "250", "-ar", "48000", "-ac", "2", "-c:a", "aac", "-t", "10", original,
    ]);
    execFileSync("ffmpeg", [
      "-v", "error", "-ss", "1.234567", "-i", original, "-t", "8", "-c", "copy", "-use_editlist", "1", inputPath,
    ]);
    const { exportedClips: [clip] } = await run(7.29, 0, { inputPath, durationSec: 8.07, endSec: 7.31 });
    const samples = (file, start) => {
      // Output-side seek decodes continuously through the edit, unlike the fast input seek.
      const data = execFileSync("ffmpeg", [
        "-v", "error", "-i", file, "-ss", String(start), "-t", "0.5", "-map", "0:a:0", "-f", "f32le", "-",
      ]);
      return new Float32Array(data.buffer, data.byteOffset, data.length / 4);
    };
    const source = samples(inputPath, 7.3);
    const saved = samples(clip.path, 0);
    assert.equal(source.length, 24000 * 2);
    assert.equal(saved.length, source.length);
    let energy = 0, error = 0;
    for (let i = 0; i < source.length; i++) {
      energy += source[i] ** 2;
      error += (source[i] - saved[i]) ** 2;
    }
    assert.ok(energy > 0 && error < energy * 0.05, "decoded speech should match at the same sample positions");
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

  // Slides as many editors save them: a few pictures at each change, stored out of order, so the
  // next slide's key frame is stored long before it is shown. The sound outlasts the last picture.
  const COLORS = ["red", "lime", "blue"], SLIDE = [0, 3.3, 6.3], TOTAL = 40;
  function slides(name, late = 0) {
    const path = join(dir, name);
    execFileSync("ffmpeg", [
      "-v", "error", ...COLORS.flatMap(c => ["-f", "lavfi", "-i", `color=${c}:s=64x64:r=30:d=0.2`]),
      "-f", "lavfi", "-i", `sine=f=300:r=48000:d=${TOTAL}`,
      "-filter_complex", "[0][1][2]concat=n=3,settb=1/30000,setpts='" +
        `(mod(N,6)/30+if(lt(N,6),${late},if(lt(N,12),3.3,6.3)))/TB'[v]`,
      "-map", "[v]", "-map", "3:a", "-fps_mode", "passthrough", "-enc_time_base", "1:30000",
      "-c:v", "libx264", "-bf", "2", "-force_key_frames", "3.3,6.3", "-c:a", "aac", path,
    ]);
    return path;
  }
  const slideOf = rgb => rgb.indexOf(Math.max(...rgb));
  // Which slide each picture of a file shows, one every 0.1 s.
  function shown(path) {
    const rgb = execFileSync("ffmpeg", [
      "-v", "error", "-i", path, "-vf", "fps=10:start_time=0,scale=1:1", "-pix_fmt", "rgb24", "-f", "rawvideo", "-",
    ]);
    return Array.from({ length: rgb.length / 3 }, (_, i) => rgb.subarray(i * 3, i * 3 + 3))
      .map(slideOf);
  }
  const slideAt = sec => SLIDE.findLastIndex(s => s <= sec + 0.001);

  for (const late of [0, 0.7]) await t.test(`slides that stay on screen are saved whole, first picture at ${late} s`, async t => {
    if (spawnSync("ffprobe", ["-version"]).error) return t.skip("needs ffprobe on PATH for packets");
    const inputPath = slides(`slides-${late}.mp4`, late);
    // The fault needs this order. Fail here if the encoder ever stops making it.
    const keys = execFileSync("ffprobe", [
      "-v", "error", "-select_streams", "v", "-show_entries", "packet=pts_time,dts_time,flags", "-of", "csv=p=0", inputPath,
    ], { encoding: "utf8" }).split("\n").filter(l => l.includes("K")).map(l => l.split(",").map(Number));
    assert.equal(keys.length, 3);
    assert.ok(keys.slice(1).every(([pts, dts]) => pts - dts > 2), "each later key frame is stored long before it is shown");

    for (const [at, pad] of [[1, 0], [2.8, 2], [3.5, 0], [5, 2], [6.1, 0], [8, 2], [20, 2], [39, 0]]) {
      const { moments: [m] } = await run(at - 0.01, pad, { inputPath, durationSec: TOTAL, endSec: at + 0.01 });
      assert.equal(m.peakSec, at);
      assert.ok(m.start <= at && m.start >= at - pad - 0.5, `${m.start} is the start asked for, not the last stored picture`);
      const seen = shown(m.clipPath);
      assert.ok(seen.length >= 1);
      seen.forEach((slide, i) => {
        const time = m.start + i / 10;
        if (SLIDE.every(s => Math.abs(s - time) > 0.11)) assert.equal(slide, slideAt(time), `clip of ${at} s, at ${time} s`);
      });
      assert.equal(slideOf(pixel(m.thumbnailPath)), slideAt(at), `picture of ${at} s`);
      const [video, audio] = JSON.parse(execFileSync("ffprobe", [
        "-v", "error", "-show_entries", "stream=codec_type,duration", "-of", "json", m.clipPath,
      ])).streams.map(s => Number(s.duration));
      for (const length of [video, audio]) assert.ok(Math.abs(length - (m.end - m.start)) < 0.03, `${length} s of ${m.end - m.start}`);
    }
  });

  await t.test("a match just before a late first picture saves that picture", async () => {
    const inputPath = join(dir, "slides-0.7.mp4");
    const { moments: [m] } = await run(0.49, 2, { inputPath, durationSec: TOTAL, endSec: 0.51 });
    assert.deepEqual([m.start, m.peakSec, m.end], [0, 0.5, 2.5]);
    assert.ok(shown(m.clipPath).every(slide => slide === 0));
    assert.equal(slideOf(pixel(m.thumbnailPath)), 0);
  });

  await t.test("the FFmpeg scan gives every sample the slide on screen", async () => {
    for (const late of [0, 0.7]) for (const [startSec, endSec] of [[0, TOTAL], [1.5, 9], [5, 8], [27, TOTAL]]) {
      const times = sampleTimestamps(TOTAL, 2, { startSec, endSec });
      const { embeddings } = await streamEncodeVideoFrames(join(dir, `slides-${late}.mp4`), {
        fps: 2, startSec, frameCount: times.length,
        encodeBatch: async batch => ({ dim: 3, embeddings: batch.map(rgb => rgb.subarray(0, 3)) }),
      });
      assert.deepEqual(embeddings.map(slideOf), times.map(slideAt), `${late}: ${startSec} to ${endSec} s`);
    }
  });
});
