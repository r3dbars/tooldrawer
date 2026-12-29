// Reopen synthetic CLI and stdio MCP exports offline with ffmpeg and ffprobe.
// npm run loop:slot -- run --owner outputs -- node scripts/agent-output-checks/run.mjs
// Add --keep DIR to retain a fresh subdirectory in an existing private directory.
// Requires the package dependencies, cached speak, upscale and transcribe models,
// and FFmpeg with -display_rotation, libx264 and AAC. Missing prerequisites fail.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { StdioMcpClient } from "../../tests/local-package/stdio-client.mjs";
import { isMain, readArgs } from "../args.mjs";
import { currentQaRun } from "../loop/qa-run.mjs";
import {
  audio, captionPixels, compareAudio, ffmpeg, fingerprint, linkedFile, readCues, subtitles, tile, transparency, video,
} from "./consume.mjs";
import { movie, recording, review, sheet, sidecars, wordSchedule } from "./fixtures.mjs";

const bin = fileURLToPath(new URL("../../packages/tooldrawer/bin/tooldrawer.mjs", import.meta.url));
const blocker = new URL("../../tests/local-package/no-network.mjs", import.meta.url);

async function run(dir, report) {
  const file = name => join(dir, name);
  const env = {
    ...process.env, TOOLDRAWER_VIDEO_ENGINE: "ffmpeg", TOOLDRAWER_DIAGNOSTICS: "audit",
    TOOLDRAWER_QA_RUN: report.qa_run, TD_VERIFY_NET_MODE: "block", TD_VERIFY_NET_LOG: file("network.jsonl"),
  };
  const args = ["--import", blocker.href, bin];
  const client = new StdioMcpClient({ command: process.execPath, args: [...args, "mcp"], cwd: dir, env }).start();
  const originals = new Map();
  function remember(path, receipt, surface) {
    if (surface) assert.equal(receipt?.path, path, "Missing or incorrect receipt path");
    const actual = fingerprint(path, receipt ?? originals.get(path));
    if (surface) {
      assert.ok(!originals.has(path), "Attempt to reuse an input or export");
      report.saves.push({ surface, tool: receipt.tool, file: basename(path), ...actual });
    }
    originals.set(path, actual);
    return path;
  }
  function cli(tool, input, path, ...flags) {
    const reply = JSON.parse(execFileSync(process.execPath,
      [...args, tool, input, "-o", path, "--offline", "--json", ...flags], { env, cwd: dir, timeout: 90000 }));
    assert.equal(reply.tool, tool);
    return remember(path, reply, "cli");
  }
  async function mcp(tool, inputPath, outputPath, options = {}) {
    const reply = await client.callTool(tool, { inputPath, outputPath, ...options, offline: true }, { timeoutMs: 90000 });
    assert.ok(!reply.isError, tool + " failed: " + reply.structuredContent?.error?.code);
    assert.equal(reply.structuredContent.tool, tool.replaceAll("_", "-"));
    return remember(linkedFile(reply, outputPath), reply.structuredContent, "stdio");
  }
  async function pictures() {
    const sharp = createRequire(bin)("sharp");
    const pixels = Buffer.alloc(49, 255);
    for (let i = 0; i < 49; i++) {
      const x = i % 7, y = Math.floor(i / 7);
      if (Math.min(x, y, 6 - x, 6 - y) === 1) pixels[i] = 200;
    }
    await sharp(pixels, { raw: { width: 7, height: 7, channels: 1 } }).png().toFile(file("tile.png"));
    const cut = cli("cutout", remember(file("tile.png")), file("cut.png"), "--solid-background");
    report.cutout = tile(cut, 1);
    report.upscale = tile(await mcp("upscale", cut, file("large tile #1.png")), 4);

    await sheet(sharp, file("sheet.png"));
    const clear = await mcp("cutout", remember(file("sheet.png")), file("clear.png"), { solidBackground: true });
    report.transparent = transparency(clear, 1);
    report.enlarged = transparency(cli("upscale", clear, file("sheet-large.png")), 4);
  }

  async function encodings() {
    const clip = file("review.mp4");
    ffmpeg("-f", "lavfi", "-i", "color=black:s=320x180:r=24:d=2", "-c:v", "libx264", clip);
    remember(clip);
    const words = remember(wordSchedule(file("words.json")));
    const direct = cli("add-captions", clip, file("words.mp4"), "--transcript", words, "--style", "classic");
    const reference = captionPixels(direct, review);
    report.encodings = [];
    for (const [i, path] of sidecars(file).entries()) {
      assert.deepEqual(readCues(remember(path)), [review]);
      const out = path + ".mp4";
      if (i % 2) cli("add-captions", clip, out, "--transcript", path, "--style", "classic");
      else await mcp("add_captions", clip, out, { wordsPath: path, style: "classic" });
      // Equivalent cue text must paint the same glyphs, at the same times.
      const picture = captionPixels(out, review);
      assert.equal(picture, reference, "Different caption pixels for equivalent text");
      report.encodings.push({ file: basename(path), picture });
    }
    // A damaged replacement must leave the previous successful export intact.
    const bad = file("invalid.srt");
    writeFileSync(bad, Buffer.from("1\n00:00:00,500 --> 00:00:01,750\nCafé", "latin1"));
    const failed = spawnSync(process.execPath, [...args, "add-captions", clip, "--transcript", remember(bad),
      "--overwrite", "-o", file("plain.srt.mp4"), "--offline", "--json"], { env, cwd: dir, timeout: 90000 });
    assert.equal(failed.status, 2);
    const { error } = JSON.parse(failed.stdout);
    assert.equal(error.code, "invalid_input");
    assert.match(error.message, /UTF-8.*UTF-16/);
    remember(file("plain.srt.mp4"));
  }

  async function narration() {
    const one = cli("speak", "A red kite flew across the sky.", file("one.wav"));
    const two = cli("speak", "I could hear the ocean.", file("two.wav"));
    for (const take of [one, two]) assert.ok(audio(take, 24000).some(v => Math.abs(v) > 600), "Silent take");
    report.cleanAudio = [];
    const wav = file("clean.wav");
    for (const rate of [44100, 32000]) {
      const source = file("source-" + rate + ".wav");
      recording(one, two, source, rate);
      const before = audio(remember(source), rate, 2, 7);
      const result = rate === 44100 ? cli("clean-audio", source, wav)
        : await mcp("clean_audio", source, file("clean-32000.wav"));
      const clean = audio(result, 48000, 1, 7);
      const correlation = compareAudio(before, clean);
      assert.ok(correlation.some(value => value < 0.99999), "Unchanged cleanup output");
      report.cleanAudio.push({ rate, correlation, seconds: clean.length / 16000 });
    }
    const clean = audio(wav);
    const srt = await mcp("transcribe", wav, file("story.srt"));
    const vtt = cli("transcribe", wav, file("story.vtt"));
    const other = cli("transcribe", file("clean-32000.wav"), file("story-32000.vtt"));
    report.transcribe = subtitles(srt);
    assert.deepEqual(subtitles(vtt), report.transcribe);
    assert.deepEqual(subtitles(other), report.transcribe);
    assert.deepEqual(readCues(vtt), readCues(srt));
    report.movies = [];
    for (const rotation of [0, 90, -90, 180]) {
      const input = remember(movie(file, wav, rotation));
      const source = video(input, clean, null, { rotation });
      const path = file("captioned-" + rotation + ".mp4");
      if (Math.abs(rotation) === 90) await mcp("add_captions", input, path,
        { wordsPath: rotation === 90 ? vtt : other, style: "classic", cache: false });
      else cli("add-captions", input, path, "--transcript", srt, "--no-cache", "--style", "classic");
      const result = video(path, clean, report.transcribe);
      assert.equal(result.audio, source.audio, "Captioning changed the AAC packets");
      report.movies.push({ source, result });
      if (rotation === 90) {
        const direct = await mcp("reframe_video", input, file("direct-fit.mp4"), { mode: "fit", size: 720 });
        report.directFit = video(direct, clean, null, { scale: 4 });
        assert.equal(report.directFit.audio, source.audio, "Fitting rotated input changed the AAC packets");
        const fitted = cli("reframe-video", path, file("fitted.mp4"), "--mode", "fit", "--size", "720");
        report.reframed = video(fitted, clean, report.transcribe, { scale: 4 });
        assert.equal(report.reframed.audio, source.audio, "Reframing changed the AAC packets");
      }
    }
  }

  try {
    await client.initialize({ timeoutMs: 15000 });
    // Missing model weights should not hide the model-free caption checks.
    for (const job of [pictures, encodings, narration]) {
      try {
        await job();
      } catch (error) {
        console.error(job.name, error.message);
        report.failed.push(job.name);
      }
    }
  } finally {
    const exit = await client.close();
    assert.deepEqual(exit, { code: 0, signal: null, forced: false });
    assert.equal(client.stdoutNoise.length, 0);
    assert.ok(!existsSync(env.TD_VERIFY_NET_LOG), "Unexpected network attempt");
    for (const path of originals.keys()) remember(path);
    report.filesRechecked = originals.size;
  }
}

if (isMain(import.meta)) {
  const { keep } = readArgs(null, import.meta, { keep: { type: "string" } });
  const report = { passed: false, failed: [], qa_run: currentQaRun(), saves: [] };
  const dir = await mkdtemp(join(resolve(keep || tmpdir()), "exports-"));
  try {
    await run(dir, report);
    report.passed = !report.failed.length;
    if (!report.passed) process.exitCode = 1;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  } finally {
    if (!keep) await rm(dir, { recursive: true, force: true });
    console.log(JSON.stringify(report));
  }
}
