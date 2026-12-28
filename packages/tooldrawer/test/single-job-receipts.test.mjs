import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import sharp from "sharp";
import { writeMonoWav } from "../src/core/audio.mjs";
import { captionWords } from "../src/core/caption-cache.mjs";

const bin = fileURLToPath(new URL("../bin/tooldrawer.mjs", import.meta.url));
const run = promisify(execFile);

// Seed only recognition. Both processes still decode the WAV, format, save and report the file.
async function recording(dir, seconds) {
  const inputPath = join(dir, `sample ${seconds}.wav`);
  const pcm = new Float32Array(16000 * seconds);
  await writeMonoWav(inputPath, [pcm], pcm.length, 16000);
  const words = Array.from({ length: seconds * 2 }, (_, i) => ({
    text: "Marigold", start: i / 2, end: i / 2 + 0.4,
  }));
  await captionWords(pcm, seconds, async () => ({ words }), new AbortController().signal);
  return { inputPath, words };
}

async function withClients(t, check) {
  const dir = await mkdtemp(join(await realpath(tmpdir()), "td-receipts-"));
  const cache = join(dir, "cache");
  const previous = process.env.TOOLDRAWER_CACHE_DIR;
  process.env.TOOLDRAWER_CACHE_DIR = cache;
  t.after(async () => {
    if (previous === undefined) delete process.env.TOOLDRAWER_CACHE_DIR;
    else process.env.TOOLDRAWER_CACHE_DIR = previous;
    await rm(dir, { recursive: true, force: true });
  });
  const env = { ...getDefaultEnvironment(), TOOLDRAWER_CACHE_DIR: cache, TOOLDRAWER_DIAGNOSTICS: "0" };
  const client = new Client({ name: "receipt-test", version: "1" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [bin, "mcp"], env }));
  try {
    await check(dir, env, client);
  } finally {
    await client.close();
  }
}

test("CLI and stdio MCP hand off saved transcripts without returning their contents", t =>
  withClients(t, async (dir, env, client) => {
    const short = await recording(dir, 1);
    const long = await recording(dir, 120);
    const cli = async (input, out, { exit = 0, full = false } = {}) => {
      const args = [bin, "transcribe", input, "--word-timestamps", "--offline", "--json", "--out", out];
      if (full) args.push("--full");
      const { stdout, stderr, code = 0 } = await run(process.execPath, args, { env }).catch(error => error);
      assert.equal(code, exit, stdout + stderr);
      assert.doesNotMatch(stderr, /Marigold/);
      if (!full) assert.doesNotMatch(stdout, /Marigold/);
      return JSON.parse(stdout);
    };
    const mcp = (inputPath, outputPath, full) => client.callTool({
      name: "transcribe", arguments: { inputPath, outputPath, full, wordTimestamps: true, offline: true },
    });

    const taken = join(dir, "occupied.srt");
    await writeFile(taken, "keep this");
    const failed = await cli(short.inputPath, taken, { exit: 2 });
    assert.equal(failed.ok, false);
    assert.equal(failed.error.code, "invalid_input");
    assert.equal(failed.error.exitCode, 2);
    assert.match(failed.error.hint, /new output path/i);
    const rejected = await mcp(short.inputPath, taken);
    assert.equal(rejected.isError, true);
    assert.deepEqual(rejected.structuredContent.error, failed.error);
    assert.deepEqual(rejected.content.map(item => item.type), ["text"]);
    assert.ok(rejected.content[0].text.includes(failed.error.hint));
    assert.equal(await readFile(taken, "utf8"), "keep this");

    const sizes = [];
    for (const [ext, mimeType, { inputPath, words }] of [
      ["srt", "application/x-subrip", short], ["vtt", "text/vtt", short],
      ["txt", "text/plain", short], ["json", "application/json", short],
      ["json", "application/json", long],
    ]) {
      const cliPath = join(dir, `CLI ${words.length} #50% café.${ext}`);
      const path = join(dir, `MCP ${words.length} #50% café.${ext}`);
      // file:// may encode even the dot or a letter of the extension.
      const receipt = await cli(inputPath, ext === "srt" ? pathToFileURL(cliPath).href.replace(/\.srt$/, "%2Esrt") : cliPath);
      assert.equal(receipt.ok, true);
      const reply = await mcp(inputPath, ext === "srt" ? pathToFileURL(path).href.replace(/\.srt$/, ".%73rt") : path);
      assert.ok(!reply.isError, reply.content[0].text);
      assert.doesNotMatch(JSON.stringify(reply), /Marigold/);
      const saved = await readFile(path);
      assert.deepEqual(await readFile(cliPath), saved);
      for (const [result, expected] of [[receipt, cliPath], [reply.structuredContent, path]]) {
        assert.equal(result.tool, "transcribe");
        assert.equal(result.inputPath, inputPath);
        assert.equal(result.path, expected);
        assert.equal(result.outputPath, expected);
        assert.equal(result.analysisCached, true);
        assert.equal(result.wordCount, words.length);
        assert.equal(result.bytes, saved.length);
        assert.equal(result.sha256, createHash("sha256").update(saved).digest("hex"));
        assert.ok(JSON.stringify(result).length < 1024 + inputPath.length + 2 * expected.length);
      }
      assert.deepEqual(reply.content, [
        { type: "text", text: JSON.stringify(reply.structuredContent) },
        { type: "resource_link", uri: pathToFileURL(path).href, name: basename(path), mimeType, size: saved.length },
      ]);
      if (ext === "json") sizes.push([JSON.stringify(receipt).length, JSON.stringify(reply).length]);
      const text = saved.toString();
      if (ext === "json") assert.deepEqual(JSON.parse(text).words, words);
      if (ext === "txt") assert.equal(text.trim(), "Marigold Marigold");
      if (ext === "srt") assert.match(text, /^1\n00:00:00,000 --> 00:00:00,900\nMarigold Marigold/);
      if (ext === "vtt") assert.match(text, /^WEBVTT\n\n1\n00:00:00\.000 --> 00:00:00\.900\nMarigold Marigold/);
    }
    // Only counters, paths and file sizes should grow as the transcript gets longer.
    const [small, large] = sizes;
    assert.ok(large[0] <= small[0] + 64);
    assert.ok(large[1] <= small[1] + 128);

    const expanded = await cli(short.inputPath, join(dir, "full-cli.json"), { full: true });
    const requested = await mcp(short.inputPath, join(dir, "full-mcp.json"), true);
    assert.deepEqual(expanded.words, short.words);
    assert.deepEqual(requested.structuredContent.words, short.words);
  }));

test("a model-free cutout hands off a PNG from a relative CLI path to an absolute MCP path", t =>
  withClients(t, async (dir, env, client) => {
    const input = "square #1.png";
    const pixels = Buffer.alloc(9 * 9 * 3, 255);
    for (let y = 2; y < 7; y++) pixels.fill(0, (y * 9 + 2) * 3, (y * 9 + 7) * 3);
    await sharp(pixels, { raw: { width: 9, height: 9, channels: 3 } }).png().toFile(join(dir, input));
    const { stdout } = await run(process.execPath, [
      bin, "cutout", input, "--solid-background", "--bg", "#ff8000", "--offline", "--json", "--out", "saved %.png",
    ], { cwd: dir, env });
    const cli = JSON.parse(stdout);
    assert.equal(cli.ok, true);
    assert.equal(cli.path, join(dir, "saved %.png"));
    const outputPath = join(dir, "second #2.png");
    const reply = await client.callTool({
      name: "cutout", arguments: { inputPath: cli.path, outputPath, solidBackground: true, offline: true },
    });
    assert.ok(!reply.isError, reply.content[0].text);
    assert.equal(reply.structuredContent.inputPath, cli.path);
    assert.equal(reply.structuredContent.path, outputPath);
    assert.equal(reply.content[1].mimeType, "image/png");
    assert.equal(reply.content[1].uri, pathToFileURL(outputPath).href);
    for (const result of [cli, reply.structuredContent]) {
      const file = await readFile(result.path);
      assert.equal(result.bytes, file.length);
      assert.equal(result.sha256, createHash("sha256").update(file).digest("hex"));
      const image = sharp(file);
      assert.equal((await image.metadata()).format, "png");
      const rgba = await image.ensureAlpha().raw().toBuffer();
      assert.equal(rgba.length, 9 * 9 * 4);
      assert.deepEqual([...rgba.subarray(160, 164)], [0, 0, 0, 255]);
      if (result === cli) assert.deepEqual([...rgba.subarray(0, 4)], [255, 128, 0, 255]);
      else assert.equal(rgba[3], 0);
    }
  }));
