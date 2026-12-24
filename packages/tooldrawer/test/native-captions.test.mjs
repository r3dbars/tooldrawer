import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, writeFile, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { splitScenes } from "../src/core/split-scenes.mjs";
import { subtitleWords } from "../src/core/subtitle-input.mjs";
import { nativeSupport } from "../src/core/native-support.mjs";
import { captionFileKey, captionWords, readCachedCaptionWords, writeCachedCaptionWords } from "../src/core/caption-cache.mjs";
import { clearCache, listCache } from "../src/core/assets.mjs";
import { addCaptions } from "../src/tools/edit-video.mjs";

const run = promisify(execFile);
const bin = fileURLToPath(new URL("../bin/tooldrawer.mjs", import.meta.url));
const words = [{ text: "Good", start: 0.05, end: 0.45 }, { text: "morning!", start: 0.45, end: 0.9 }];
async function scratch(t) {
  const dir = await mkdtemp(join(tmpdir(), "caption-native-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test("SRT and WebVTT cues turn into bounded words and reject reversed clocks", () => {
  const expected = [{ text: "Good", start: 1, end: 1.5 }, { text: "morning!", start: 1.5, end: 2 }];
  assert.deepEqual(subtitleWords("1\r\n00:00:01,000 --> 00:00:02,000\r\nGood\r\nmorning!"), expected);
  assert.deepEqual(subtitleWords("WEBVTT\n\n00:01.000 --> 00:02.000 align:center\nGood <i>morning!</i>"), expected);
  assert.throws(() => subtitleWords("00:01.000 --> 00:00.500\nOops"), /ordered/);
});

test("word cache uses audio content, permits opt-out and recovers from damaged entries", async t => {
  const dir = await scratch(t);
  const previous = process.env.TOOLDRAWER_CACHE_DIR;
  process.env.TOOLDRAWER_CACHE_DIR = dir;
  t.after(() => {
    if (previous === undefined) delete process.env.TOOLDRAWER_CACHE_DIR;
    else process.env.TOOLDRAWER_CACHE_DIR = previous;
  });
  let calls = 0;
  const lookup = (n, cache) => captionWords(new Float32Array([n]), 1, async () => {
    calls++;
    return { words };
  }, new AbortController().signal, cache);
  assert.equal((await lookup(1)).analysisCached, false);
  assert.equal((await lookup(1)).analysisCached, true);
  assert.equal(calls, 1);
  assert.equal((await lookup(1, false)).analysisCached, false);
  const file = (await listCache()).files[0].name;
  await writeFile(join(dir, file), "broken");
  assert.equal((await lookup(1)).analysisCached, false);
  assert.equal((await lookup(2)).analysisCached, false);
  assert.equal((await clearCache()).removedFiles, 2);

  // File-keyed cache used by the default Chrome caption path.
  const clip = join(dir, "sample.mp4");
  await writeFile(clip, "video-bytes");
  const key = await captionFileKey(clip);
  assert.equal(await readCachedCaptionWords(key), null);
  await writeCachedCaptionWords(key, words);
  assert.deepEqual(await readCachedCaptionWords(key), words);
  const cachedFile = (await listCache()).files[0].name;
  await writeFile(join(dir, cachedFile), "broken");
  assert.equal(await readCachedCaptionWords(key), null);
  assert.equal((await clearCache()).removedFiles, 1);
});

test("CLI and stdio MCP render reviewed words offline without Chrome or speech models", async t => {
  if (!(await nativeSupport()).captions) return t.skip("Requires FFmpeg, ffprobe, libx264, AAC and canvas");
  const dir = await scratch(t);
  const inputPath = join(dir, "short clip.mp4"), wordsPath = join(dir, "words.json"), layoutPath = join(dir, "layout.json");
  await run("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=black:s=180x320:r=24:d=1",
    "-i", fileURLToPath(new URL("../../../public/examples/jfk.wav", import.meta.url)),
    "-t", "1", "-c:v", "libx264", "-c:a", "aac", inputPath]);
  await writeFile(wordsPath, JSON.stringify({ version: 1, words }));
  await writeFile(layoutPath, JSON.stringify([{ start: 0, end: 1, layout: "split" }]));
  const env = { PATH: process.env.PATH, TMPDIR: dir, TOOLDRAWER_CACHE_DIR: dir, TOOLDRAWER_VIDEO_ENGINE: "ffmpeg" };
  const dry = await run(process.execPath, [bin, "add-captions", inputPath, "--dry-run", "--json", "--offline"], { env });
  const plan = JSON.parse(dry.stdout);
  assert.equal(plan.needsRecognition, true);
  await assert.rejects(readFile(plan.plannedOutput), { code: "ENOENT" });
  const config = join(dir, "style.json");
  await writeFile(config, JSON.stringify({ position: "top", maxWords: 2 }));
  const { stdout, stderr } = await run(process.execPath, [bin, "add-captions", inputPath, "--transcript", wordsPath,
    "--layout-file", layoutPath, "--config", config, "--position", "auto", "--json", "--progress-json", "--offline"], { env });
  const receipt = JSON.parse(stdout);
  assert.equal(receipt.engine, "ffmpeg");
  assert.equal(receipt.wordCount, 2);
  assert.equal(receipt.words, undefined);
  assert.equal(stderr.trim().split("\n").map(x => JSON.parse(x)).at(-1).progress, 1);
  const { stdout: frame } = await run("ffmpeg", ["-v", "error", "-ss", "0.2", "-i", receipt.path,
    "-frames:v", "1", "-pix_fmt", "gray", "-f", "rawvideo", "-"], { encoding: "buffer" });
  assert.ok(frame.subarray(135 * 180, 185 * 180).some(v => v > 180));
  assert.ok(frame.subarray(205 * 180).every(v => v < 40));
  const audioHash = async path => (await run("ffmpeg", ["-v", "error", "-i", path, "-map", "0:a", "-c", "copy", "-f", "hash", "-"])).stdout;
  assert.equal(await audioHash(receipt.path), await audioHash(inputPath));
  for (const style of ["classic", "stack", "editorial", "solo"]) {
    const rendered = await addCaptions({ inputPath, wordsPath, offline: true, style, maxWords: 2,
      previewStart: 0.2, previewDuration: 0.5, outputPath: join(dir, style + ".mp4") });
    assert.ok(Math.abs(rendered.durationSec - 0.5) < 0.1, style);
  }
  const client = new Client({ name: "local-caption-test", version: "1" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [bin, "mcp"], env }));
  t.after(() => client.close());
  const outputPath = join(dir, "review.mp4");
  const response = await client.callTool({ name: "add_captions", arguments: { inputPath, wordsPath, outputPath,
    offline: true, full: true, style: "karaoke", position: "top" } });
  assert.ok(!response.isError, JSON.stringify(response.content));
  assert.deepEqual(response.structuredContent.words, words);
  assert.equal((await readFile(outputPath)).toString("ascii", 4, 8), "ftyp");
  await writeFile(wordsPath, JSON.stringify([{ ...words[0], end: 50 }]));
  await assert.rejects(
    addCaptions({ inputPath, wordsPath, outputPath, overwrite: true }),
    error => error.code === "invalid_input" && /ordered timed words/.test(error.message),
  );
  assert.equal((await readFile(outputPath)).length, response.structuredContent.bytes);
});

test("the divider must persist with picture above and below it", () => {
  const clip = Buffer.alloc(512 * 15, 90);
  for (const n of [0, 3, 4, 5, 6]) clip.fill(13, n * 512 + 128, n * 512 + 384);
  clip.fill(0, 10 * 512);
  assert.deepEqual(splitScenes(clip, 1.5), [{ layout: "split", start: 0.3, end: 0.7 }]);
});
