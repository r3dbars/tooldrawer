// Real local MCP calls and batch checkpoints. Replace inference with deterministic files.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import sharp from "sharp";
import { executeStep } from "../src/core/batch-execute.mjs";
import { runBatch } from "../src/core/batch.mjs";
import { createMcpServer } from "../src/mcp-server.mjs";
import { wavHeader } from "../src/shared/encode-wav.js";
import { cutout } from "../src/tools/cutout.mjs";

async function session(t, run) {
  const dir = await mkdtemp(join(tmpdir(), "td-handoff-"));
  const client = new Client({ name: "handoff-test", version: "1.0.0" });
  t.after(() => rm(dir, { recursive: true, force: true }));
  t.after(() => client.close());
  const server = createMcpServer({ jobs: { run, stop() {} }, discoveryMode: "direct" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = (name, args) => client.callTool({ name, arguments: { ...args, offline: true } });
  return { dir, client, call };
}

test("upscale receipt feeds cutout unchanged, including after a refused destination", async t => {
  const { dir, call } = await session(t, async (tool, args) => {
    if (tool === "cutout") {
      assert.equal(args.solidBackground, true);
      return cutout(args);
    }
    assert.equal(tool, "upscale");
    const { width, height, size } = await sharp(args.inputPath)
      .resize(args.width, null, { kernel: "nearest" }).png().toFile(args.outputPath);
    return { tool, outputPath: args.outputPath, width, height, bytes: size };
  });
  const inputPath = join(dir, "tile.png"), outputPath = join(dir, "large #1.png");
  const pixels = Buffer.alloc(5 * 5 * 3, 255);
  pixels.fill(0, 12 * 3, 13 * 3);
  await sharp(pixels, { raw: { width: 5, height: 5, channels: 3 } }).png().toFile(inputPath);
  const enlarged = await call("upscale", { inputPath, outputPath, width: 20 });
  assert.equal(enlarged.structuredContent.path, outputPath);
  const before = await readFile(outputPath);
  const next = { inputPath: enlarged.structuredContent.path, solidBackground: true };
  const wrong = join(dir, "subject.jpg");
  const refused = await call("cutout", { ...next, outputPath: wrong });
  assert.equal(refused.isError, true);
  assert.equal(refused.structuredContent.error.code, "invalid_input");
  assert.match(refused.structuredContent.error.hint, /ending in \.png/);
  assert.doesNotMatch(JSON.stringify(refused), /subject\./);
  await assert.rejects(readFile(wrong), { code: "ENOENT" });

  const saved = await call("cutout", { ...next, outputPath: join(dir, "subject.png") });
  const { path } = saved.structuredContent;
  assert.equal(saved.content.find(part => part.type === "resource_link").uri, pathToFileURL(path).href);
  const alpha = await sharp(path).extractChannel(3).raw().toBuffer();
  assert.equal(alpha.length, 400);
  assert.equal(alpha[10 * 20 + 10], 255);
  assert.equal(alpha.filter(value => value === 255).length, 16);
  assert.equal(alpha[0], 0);
  assert.deepEqual(await readFile(outputPath), before);
});

function batchSession(t, loaders) {
  return session(t, (tool, args, { signal, onProgress }) => {
    assert.equal(tool, "batch");
    return runBatch({ ...args, signal, onProgress, execute: (step, options) => executeStep(step, options, loaders) });
  });
}

test("run_batch rejects incompatible intermediate types before starting a step", async t => {
  let started = 0;
  const load = async () => { started++; throw new Error("Unexpected model load"); };
  const { dir, call } = await batchSession(t, { transcribe: load, cutout: load });
  for (const [name, steps, reason] of [
    ["talk.wav", ["transcribe", "clean_audio"], /clean-audio cannot open the \.txt/],
    ["tile.png", ["cutout", "transcribe"], /transcribe cannot open the \.png/],
  ]) {
    const input = join(dir, name);
    await writeFile(input, "never decoded");
    const reply = await call("run_batch", { inputs: [input], steps, outputDir: join(dir, "out") });
    assert.equal(reply.isError, true);
    assert.equal(reply.structuredContent.error.code, "invalid_input");
    assert.match(reply.structuredContent.error.message, reason);
  }
  assert.equal(started, 0);
});

test("run_batch keeps completed narration and subtitles and retries only the failed caption step", async t => {
  const calls = [];
  const wav = marker => Buffer.concat([Buffer.from(wavHeader(1600, 8000)), Buffer.alloc(1600, marker)]);
  const scripts = ["Blue boat.", "Red kite."];
  const subtitle = text => "1\n00:00:00,000 --> 00:00:00,100\n" + text + "\n";
  let injectedFailure = false;
  const { dir, client, call } = await batchSession(t, {
    speak: async () => async ({ text, outputPath }) => {
      calls.push(["speak", text]);
      const body = wav(scripts.indexOf(text) + 1);
      await writeFile(outputPath, body, { flag: "wx" });
      return { bytes: body.length };
    },
    transcribe: async () => async ({ inputPath, captionScript, format, outputPath }) => {
      calls.push(["transcribe", captionScript]);
      assert.equal(format, "srt");
      assert.deepEqual(await readFile(inputPath), wav(scripts.indexOf(captionScript) + 1));
      if (!injectedFailure && captionScript === scripts[0]) {
        injectedFailure = true;
        throw new Error("Synthetic caption failure");
      }
      const body = subtitle(captionScript);
      await writeFile(outputPath, body, { flag: "wx" });
      return { bytes: Buffer.byteLength(body) };
    },
  });
  const inputs = scripts.map((_, i) => join(dir, i + ".txt"));
  for (const [i, input] of inputs.entries()) await writeFile(input, scripts[i]);
  const args = { inputs, steps: ["speak", "transcribe"], format: "srt", outputDir: join(dir, "out") };
  const first = await call("run_batch", args);
  assert.ok(!first.isError);
  assert.doesNotMatch(JSON.stringify(first), /Blue boat|Red kite/);
  const { ok, succeeded, failed, firstFailure } = first.structuredContent;
  assert.deepEqual([ok, succeeded, failed], [false, 1, 1]);
  assert.deepEqual([firstFailure.path, firstFailure.step], [inputs[0], "transcribe"]);
  const { uri } = first.content.find(part => part.type === "resource_link");
  const outputs = async uri => JSON.parse((await client.readResource({ uri })).contents[0].text).outputs;
  const partial = await outputs(uri);
  assert.deepEqual(partial.map(o => o.tool), ["speak", "speak", "transcribe"]);
  assert.equal(await readFile(partial[2].path, "utf8"), subtitle(scripts[1]));

  assert.equal(injectedFailure, true);
  calls.length = 0;
  const retry = await call("run_batch", args);
  const summary = retry.structuredContent;
  assert.deepEqual([summary.ok, summary.succeeded, summary.failed, summary.skipped], [true, 2, 0, 1]);
  assert.deepEqual(calls, [["transcribe", scripts[0]]]);
  const latest = retry.content.find(part => part.type === "resource_link").uri;
  assert.notEqual(latest, uri);
  await assert.rejects(outputs(uri), /run_batch/);
  const complete = await outputs(latest);
  assert.equal(complete.length, 4);
  assert.deepEqual([complete[0], complete[2], complete[3]], partial);
  for (const [i, text] of scripts.entries()) {
    const [audio, captions] = complete.slice(i * 2, i * 2 + 2);
    assert.equal(captions.path, audio.path.replace(/\.wav$/, ".srt"));
    assert.equal(await readFile(captions.path, "utf8"), subtitle(text));
  }
  for (const output of complete) {
    const bytes = await readFile(output.path);
    assert.equal(output.bytes, bytes.length);
    assert.equal(output.sha256, createHash("sha256").update(bytes).digest("hex"));
  }
});
