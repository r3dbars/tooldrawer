// From the repo root after build:ui, with cached upscale and transcribe models:
// npm run loop:slot -- run --owner handoffs -- node --test packages/tooldrawer/test/cli-handoffs.test.mjs
// Set TOOLDRAWER_HANDOFF_DIR to an existing directory to keep the files for inspection.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import sharp from "sharp";
import { findCachedAsset, PREPARE_TARGETS } from "../src/core/assets.mjs";
import { nativeSupport } from "../src/core/native-support.mjs";

const run = promisify(execFile);
const cli = fileURLToPath(new URL("../bin/tooldrawer.mjs", import.meta.url));
const story = fileURLToPath(new URL("../../../public/examples/story.mp4", import.meta.url));
const hash = async path => createHash("sha256").update(await readFile(path)).digest("hex");

async function scratch(t, tool) {
  const [model, ...files] = PREPARE_TARGETS[tool];
  for (const name of files) {
    if (!await findCachedAsset(model, name, { sizeOnly: true })) return t.skip(`needs cached ${tool} models; run npm run models -- --cache first`);
  }
  const keep = process.env.TOOLDRAWER_HANDOFF_DIR;
  const dir = await mkdtemp(join(keep || tmpdir(), `handoff-${tool}-`));
  if (!keep) t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function invoke([tool, ...args], path, ...flags) {
  const env = { ...process.env };
  if (tool === "add-captions") {
    // Rendering the SRT must work even when recognition is unavailable.
    env.TOOLDRAWER_VIDEO_ENGINE = "ffmpeg";
    env.TOOLDRAWER_CACHE_DIR = env.QA_MODEL_DIR = path + ".empty-cache";
  }
  return run(process.execPath, [cli, tool, ...args, "-o", path, "--json", "--offline", ...flags],
    { env, timeout: 90_000 });
}

async function save(args, path) {
  const { stdout } = await invoke(args, path);
  const receipt = JSON.parse(stdout);
  assert.equal(receipt.ok, true);
  assert.equal(receipt.tool, args[0]);
  assert.equal(receipt.path, path);
  assert.equal(receipt.sha256, await hash(path));
  assert.equal(receipt.bytes, (await readFile(path)).length);
  return receipt;
}

async function rejectDamaged(args, good, fresh) {
  for (const path of [fresh, good.path]) {
    await assert.rejects(invoke(args, path, "--overwrite"), err => {
      assert.equal(err.code, 2, err.stderr);
      const reply = JSON.parse(err.stdout || err.stderr);
      assert.equal(reply.ok, false);
      assert.equal(reply.error.code, "invalid_input");
      assert.equal(reply.path, undefined);
      assert.equal(reply.outputPath, undefined);
      return true;
    });
  }
  await assert.rejects(readFile(fresh), { code: "ENOENT" });
  assert.equal(await hash(good.path), good.sha256);
}

test("CLI cutout to upscale keeps the white inside an outlined tile and clears only the outside", async t => {
  const dir = await scratch(t, "upscale");
  if (!dir) return;
  const input = join(dir, "tile.png");
  // The 7 by 7 pale tile from solid-background.test.mjs.
  const pixels = Buffer.alloc(49, 255);
  for (let y = 1; y <= 5; y++) for (let x = 1; x <= 5; x++) {
    if (x === 1 || x === 5 || y === 1 || y === 5) pixels[y * 7 + x] = 200;
  }
  await sharp(pixels, { raw: { width: 7, height: 7, channels: 1 } }).png().toFile(input);
  const original = await hash(input);
  const cut = await save(["cutout", input, "--solid-background"], join(dir, "cut.png"));
  const big = await save(["upscale", cut.path], join(dir, "large.png"));
  for (const [file, scale] of [[cut, 1], [big, 4]]) {
    const image = sharp(file.path);
    assert.equal((await image.metadata()).format, "png");
    const { data, info } = await image.raw().toBuffer({ resolveWithObject: true });
    assert.deepEqual([info.width, info.height, info.channels], [7 * scale, 7 * scale, 4]);
    // Inside: the center of the original pixel, away from interpolated edges.
    // Outside: the outer edge of that pixel, away from the opaque outline.
    const center = Math.floor(scale / 2);
    const outline = [], interior = [];
    for (let y = 0; y < 7; y++) for (let x = 0; x < 7; x++) {
      const outside = x === 0 || y === 0 || x === 6 || y === 6;
      const sx = x === 0 ? 0 : x === 6 ? scale - 1 : center;
      const sy = y === 0 ? 0 : y === 6 ? scale - 1 : center;
      const offset = 4 * ((y * scale + sy) * info.width + x * scale + sx);
      const inner = x >= 2 && x <= 4 && y >= 2 && y <= 4;
      if (outside) {
        // 4× bicubic can leave a 1-level fringe on a 1 px clear border.
        assert.ok(data[offset + 3] < 8, `${scale}x alpha at ${x},${y}: ${data[offset + 3]}`);
      } else if (inner) {
        assert.equal(data[offset + 3], 255, `${scale}x alpha at ${x},${y}`);
      } else {
        // Outline pixels sit next to the clear ring, so 4× smoothing can dip below 255.
        assert.ok(data[offset + 3] > 200, `${scale}x alpha at ${x},${y}: ${data[offset + 3]}`);
      }
      if (!outside) {
        const samples = pixels[y * 7 + x] === 255 ? interior : outline;
        samples.push(...data.subarray(offset, offset + 3));
      }
    }
    // Detail enhancement changes brightness. The whole outline should still
    // contrast with the enclosed white area, including at its brightest point.
    const lightestEdge = Math.max(...outline), darkestInside = Math.min(...interior);
    t.diagnostic(`${scale}x: lightest outline ${lightestEdge}, darkest interior ${darkestInside}`);
    assert.ok(darkestInside >= 240 && darkestInside - lightestEdge >= 10);
  }
  const broken = join(dir, "truncated.png");
  await writeFile(broken, (await readFile(cut.path)).subarray(0, 12));
  await rejectDamaged(["upscale", broken], big, join(dir, "retry.png"));
  assert.equal(await hash(cut.path), cut.sha256);
  assert.equal(await hash(input), original);
});

test("CLI transcribe to add-captions burns the saved SRT on its own timeline", async t => {
  if (!(await nativeSupport()).captions) return t.skip("needs FFmpeg with libx264, AAC, ffprobe, and canvas");
  const dir = await scratch(t, "transcribe");
  if (!dir) return;
  const input = join(dir, "story with margins.mp4");
  // Silent margins on a black picture make early, late and stuck captions measurable.
  const source = await hash(story);
  await run("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=black:s=180x320:r=24:d=7",
    "-i", story, "-map", "0:v", "-map", "1:a", "-af", "adelay=1000:all=1,apad", "-t", "7",
    "-c:v", "libx264", "-c:a", "aac", input]);
  const original = await hash(input);
  const sub = await save(["transcribe", input], join(dir, "story.srt"));
  assert.equal(sub.text, undefined);
  const srt = await readFile(sub.path, "utf8");
  assert.match(srt, /kite/i);
  assert.match(srt, /ocean/i);
  const cues = [...srt.matchAll(/00:00:(\d\d,\d{3}) --> 00:00:(\d\d,\d{3})/g)];
  assert.equal(cues.length, 2);
  const seconds = stamp => Number(stamp.replace(",", "."));
  assert.ok(seconds(cues[0][1]) > 0.7 && seconds(cues[1][2]) < 6.4);
  const render = path => ["add-captions", input, "--transcript", path, "--no-cache", "--style", "classic"];
  const video = await save(render(sub.path), join(dir, "captioned.mp4"));
  assert.equal(video.engine, "ffmpeg");
  assert.equal(video.wordCount, sub.wordCount);
  const { stdout: probe } = await run("ffprobe", ["-v", "error", "-select_streams", "v:0",
    "-show_entries", "stream=codec_name,width,height,avg_frame_rate", "-of", "json", video.path]);
  const stream = JSON.parse(probe).streams[0];
  assert.deepEqual([stream.codec_name, stream.width, stream.height, stream.avg_frame_rate], ["h264", 180, 320, "24/1"]);
  const { stdout: frames } = await run("ffmpeg", ["-v", "error", "-i", video.path, "-pix_fmt", "gray",
    "-f", "rawvideo", "-"], { encoding: "buffer", maxBuffer: 12_000_000 });
  const size = 180 * 320;
  assert.equal(frames.length, size * 24 * 7);
  const transitions = [];
  let visible = false;
  for (let i = 0; i < frames.length; i += size) {
    const ink = frames.subarray(i, i + size).some(v => v > 180);
    if (visible !== ink) transitions.push(i / size / 24);
    visible = ink;
  }
  // Two separate cues with a blank gap. Allow three frames of quantization
  // and the renderer's short hold after each cue.
  const expected = cues.flatMap(([, start, end]) => [seconds(start), seconds(end) + 0.16]);
  t.diagnostic(`Caption on/off in seconds: ${transitions.map(n => n.toFixed(3)).join(", ")}`);
  assert.equal(transitions.length, expected.length);
  for (const [i, time] of expected.entries()) assert.ok(Math.abs(transitions[i] - time) <= 3 / 24, `expected transition at ${time}`);
  const audio = async path => (await run("ffmpeg", ["-v", "error", "-i", path, "-map", "0:a",
    "-c", "copy", "-f", "hash", "-"])).stdout;
  assert.equal(await audio(video.path), await audio(input));
  const broken = join(dir, "reversed.srt");
  await writeFile(broken, srt.replace(cues[0][0], "00:00:02,000 --> 00:00:01,000"));
  await rejectDamaged(render(broken), video, join(dir, "retry.mp4"));
  assert.equal(await hash(sub.path), sub.sha256);
  assert.equal(await hash(input), original);
  assert.equal(await hash(story), source);
});
