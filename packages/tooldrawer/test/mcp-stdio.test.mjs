import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  StdioClientTransport,
  getDefaultEnvironment,
} from "@modelcontextprotocol/sdk/client/stdio.js";
import sharp from "sharp";
import { BATCH, LOCAL_TOOLS } from "../src/catalog.mjs";
import { findCachedAsset } from "../src/core/assets.mjs";

const BIN_PATH = fileURLToPath(new URL("../bin/tooldrawer.mjs", import.meta.url));
const REPO_ROOT = fileURLToPath(new URL("../../..", import.meta.url));

// These ship today. Each new tool joins from the catalog.
const SHIPPED_TOOLS = [
  "add_captions",
  "clean_audio",
  "cutout",
  "edit_video",
  "find_moments",
  "identify_speakers",
  "reframe_video",
  "remove_music",
  "run_batch",
  "speak",
  "transcribe",
  "upscale",
];
const EXPECTED_TOOLS = [...LOCAL_TOOLS, BATCH].map((tool) => tool.mcpName).sort();
for (const name of SHIPPED_TOOLS) assert.ok(EXPECTED_TOOLS.includes(name), name);
function sha256Hex(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

function assertValidWav(buffer, expectedRate) {
  assert.ok(buffer.length > 44, `WAV file too short: ${buffer.length} bytes`);
  assert.equal(buffer.toString("ascii", 0, 4), "RIFF", "Missing RIFF magic");
  assert.equal(buffer.toString("ascii", 8, 12), "WAVE", "Missing WAVE magic");
  const sampleRate = buffer.readUInt32LE(24);
  if (expectedRate !== undefined) {
    assert.equal(sampleRate, expectedRate, `Expected sampleRate ${expectedRate}, got ${sampleRate}`);
  }
  const channels = buffer.readUInt16LE(22);
  const bitsPerSample = buffer.readUInt16LE(34);
  assert.equal(channels, 1, "Expected mono WAV");
  assert.equal(bitsPerSample, 16, "Expected 16-bit PCM WAV");

  // Extract normalized mono samples from data chunk
  let offset = 12;
  let data = null;
  while (offset + 8 <= buffer.length) {
    const id = buffer.toString("ascii", offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    const start = offset + 8;
    if (id === "data") {
      data = buffer.subarray(start, Math.min(start + size, buffer.length));
      break;
    }
    offset = start + size + (size & 1);
  }
  assert.ok(data && data.length >= 2, "WAV missing PCM data");
  const count = Math.floor(data.length / 2);
  const samples = new Float32Array(count);
  let sumSq = 0;
  for (let i = 0; i < count; i++) {
    const s = data.readInt16LE(i * 2) / 32768;
    samples[i] = s;
    sumSq += s * s;
  }
  const rms = Math.sqrt(sumSq / count);
  return { sampleRate, samples, durationSec: count / sampleRate, rms };
}

function writeMonoWav16(samples, sampleRate) {
  const dataBytes = samples.length * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    const int16 = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
    buf.writeInt16LE(int16, 44 + i * 2);
  }
  return buf;
}

function upsample2x(samples24k) {
  const out = new Float32Array(samples24k.length * 2);
  for (let i = 0; i < samples24k.length; i++) {
    const cur = samples24k[i];
    const next = i + 1 < samples24k.length ? samples24k[i + 1] : cur;
    out[i * 2] = cur;
    out[i * 2 + 1] = 0.5 * (cur + next);
  }
  return out;
}

async function createMugPng(filePath) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
    <defs>
      <linearGradient id="body" x1="0" y1="0" x2="1" y2="0">
        <stop offset="0%" stop-color="#111827"/>
        <stop offset="30%" stop-color="#374151"/>
        <stop offset="100%" stop-color="#0f172a"/>
      </linearGradient>
    </defs>
    <rect width="512" height="512" fill="#f4f5f7"/>
    <path d="M 342 186 C 414 186, 414 328, 342 328" fill="none" stroke="#1f2937" stroke-width="28" stroke-linecap="round"/>
    <rect x="148" y="138" width="206" height="238" rx="28" ry="28" fill="url(#body)"/>
    <ellipse cx="251" cy="144" rx="103" ry="22" fill="#4b5563"/>
    <ellipse cx="251" cy="146" rx="91" ry="15" fill="#1c1917"/>
    <rect x="180" y="176" width="20" height="172" rx="10" fill="#9ca3af" opacity="0.28"/>
  </svg>`;
  await sharp(Buffer.from(svg)).png().toFile(filePath);
}

async function hasMediaInputs(t, status, model) {
  if (!(await status()).ready) t.skip("needs cached " + model + " weights");
  else if (spawnSync("ffmpeg", ["-version"], { stdio: "ignore" }).status !== 0) t.skip("needs ffmpeg to build the synthetic sample");
  else return true;
  return false;
}

async function callToolOk(client, name, args) {
  const result = await client.callTool(
    { name, arguments: args },
    undefined,
    { timeout: 180_000 },
  );
  assert.ok(
    !result.isError,
    `MCP tool "${name}" returned isError: ${JSON.stringify(result.content)}`,
  );
  assert.ok(
    result.structuredContent && typeof result.structuredContent === "object",
    `MCP tool "${name}" missing structuredContent`,
  );
  assert.ok(
    Array.isArray(result.content) && result.content.length >= 1,
    `MCP tool "${name}" missing content items`,
  );
  assert.equal(result.content[0].type, "text");
  assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
  return { result, data: result.structuredContent };
}

// A receipt agrees with the full result and never carries what the file says.
function assertReceipt(receipt, full) {
  for (const [key, value] of Object.entries(receipt)) {
    if (key in full) assert.deepEqual(value, full[key], `${receipt.tool} receipt.${key}`);
    assert.ok(value === null || typeof value !== "object", `${receipt.tool} receipt.${key} is not a short fact`);
  }
  for (const key of ["text", "segments", "srt", "vtt"]) assert.ok(!(key in receipt), `${receipt.tool} receipt has ${key}`);
  for (const key of ["path", "bytes", "sha256"]) assert.ok(receipt[key], `${receipt.tool} receipt.${key} missing`);
  assert.ok(JSON.stringify(receipt).length < 1500, `${receipt.tool} receipt is long`);
}

describe("tooldrawer stdio MCP server", () => {
  let tmpDir;
  let client;
  let transport;
  let stderrOutput = "";
  let firstSpeak;
  let firstSpeakWav;

  before(async () => {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), "tooldrawer-mcp-test-"));

    const childEnv = {
      ...getDefaultEnvironment(),
      TD_SPEECH_DIR: tmpDir,
      TOOLDRAWER_DIAGNOSTICS: "0",
      // List every tool here however many there are. mcp-discovery.test.mjs covers the short list.
      TOOLDRAWER_MCP_MODE: "direct",
    };
    for (const key of ["TOOLDRAWER_CACHE_DIR", "XDG_CACHE_HOME", "QA_MODEL_DIR"]) {
      if (process.env[key]) childEnv[key] = process.env[key];
    }

    transport = new StdioClientTransport({
      command: process.execPath,
      args: [BIN_PATH, "mcp"],
      cwd: REPO_ROOT,
      env: childEnv,
      stderr: "pipe",
    });

    if (transport.stderr) {
      transport.stderr.on("data", (chunk) => {
        stderrOutput += String(chunk);
      });
    }

    client = new Client(
      { name: "tooldrawer-mcp-stdio-test", version: "1.0.0" },
      { capabilities: {} },
    );
    await client.connect(transport);
  });

  after(async () => {
    try {
      await client?.close();
    } catch {
      // Ignore shutdown errors if already closed.
    }
    try {
      await transport?.close();
    } catch {
      // Ignore shutdown errors if already closed.
    }
    if (tmpDir) {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("serves each listed skill over stdio with verified Markdown", async () => {
    const { z } = await import("zod");
    const { createHash } = await import("node:crypto");
    assert.deepEqual(client.getServerCapabilities().extensions["io.modelcontextprotocol/skills"], {});
    const { skills } = await client.request({ method: "skills/list", params: {} }, z.object({ skills: z.array(z.any()) }));
    assert.equal(skills.length, 9);
    for (const skill of skills) {
      const params = { uri: skill.uri };
      const entry = await client.request({ method: "skills/get", params }, z.object({ skill: z.any() }));
      assert.deepEqual(entry.skill, skill);
      const {contents: [file]} = await client.readResource(params);
      assert.equal("sha256:" + createHash("sha256").update(file.text).digest("hex"), skill.resources[0].digest);
      assert.equal(Buffer.byteLength(file.text), skill.resources[0].size);
    }
  });

  it("lists every catalog tool and run_batch with valid input schemas", async () => {
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((t) => t.name), [...LOCAL_TOOLS, BATCH].map((tool) => tool.mcpName), `server stderr:\n${stderrOutput}`);
    const names = tools.map((t) => t.name).sort();
    assert.deepEqual(names, EXPECTED_TOOLS, `Unexpected MCP tool list (stderr:\n${stderrOutput})`);
    // run_batch is not a catalog tool. mcp-quality.test.mjs checks its schema.
    for (const tool of tools.filter(t => t.name !== "run_batch")) {
      const entry = LOCAL_TOOLS.find(t => t.mcpName === tool.name);
      assert.ok(entry, tool.name + " missing from local catalog");
      const expected = entry.jsonSchema.input;
      const actual = tool.inputSchema;
      assert.deepEqual(Object.keys(actual.properties).sort(), Object.keys(expected.properties).sort(), tool.name);
      // These stdio tools accept {} for browser guidance. The CLI still
      // requires an input file and every other schema requirement stays intact.
      const browserOnly = !["speak", "run_batch"].includes(tool.name);
      const required = [...(expected.required ?? [])];
      if (browserOnly) assert.ok(required.includes("inputPath"), tool.name);
      assert.deepEqual([...(actual.required ?? [])].sort(),
        required.filter(k => !browserOnly || k !== "inputPath").sort(), tool.name);
      for (const [key, field] of Object.entries(expected.properties)) {
        for (const constraint of ["minimum", "maximum", "enum"]) {
          if (field[constraint] !== undefined) {
            assert.deepEqual(actual.properties[key][constraint], field[constraint], tool.name + "." + key + "." + constraint);
          }
        }
      }
      assert.equal(tool.inputSchema?.type, "object", `${tool.name} must have an object inputSchema`);
      assert.ok(tool.description && tool.description.length > 0, `${tool.name} needs a description`);
    }
  });

  it("runs speak and supports takeId revision at a different speed", async () => {
    const wavPath = path.join(tmpDir, "mcp-kite.wav");
    const { result, data } = await callToolOk(client, "speak", {
      text: "The red kite sailed over the dunes.",
      voice: "af_heart",
      outputPath: wavPath,
    });

    assert.equal(data.tool, "speak");
    assert.equal(data.voice, "af_heart");
    assert.equal(data.speed, 1);
    assert.equal(typeof data.takeId, "string");
    assert.ok(data.takeId.length >= 16, "takeId should be a UUID");
    assert.equal(path.resolve(data.path), path.resolve(wavPath));

    const wavBytes = await readFile(data.path);
    assert.equal(data.bytes, wavBytes.length);
    assert.equal(data.sha256, sha256Hex(wavBytes));
    firstSpeakWav = assertValidWav(wavBytes, 24000);
    assert.ok(firstSpeakWav.rms > 0.01, `Expected audible WAV, got rms=${firstSpeakWav.rms}`);
    assert.ok(
      result.content.some((item) => item.type === "resource_link" && item.mimeType === "audio/wav"),
      "speak reply should include an audio/wav resource_link",
    );
    firstSpeak = data;

    // The same request returns the same take, now with every field.
    const { data: whole } = await callToolOk(client, "speak", {
      text: "The red kite sailed over the dunes.", voice: "af_heart", outputPath: wavPath, full: true,
    });
    assert.equal(whole.takeId, data.takeId);
    assert.equal(whole.replay, true);
    assert.equal(whole.generatedGroups, 0);
    const {
      replay: _firstReplay, warmSession: _firstWarm, generatedGroups: _firstGenerated,
      reusedGroups: _firstReused, firstAudioMs: _firstAudio, wavMs: _firstWav, ...stable
    } = data;
    const {
      replay: _wholeReplay, warmSession: _wholeWarm, generatedGroups: _wholeGenerated,
      reusedGroups: _wholeReused, firstAudioMs: _wholeAudio, wavMs: _wholeWav, ...fullStable
    } = whole;
    assertReceipt(stable, fullStable);

    // Revise the take via takeId at faster speed without resending text/voice.
    const { data: revised } = await callToolOk(client, "speak", {
      takeId: firstSpeak.takeId,
      speed: 1.35,
    });

    assert.equal(revised.tool, "speak");
    assert.equal(revised.voice, "af_heart");
    assert.equal(revised.speed, 1.35);
    assert.notEqual(revised.takeId, firstSpeak.takeId);
    assert.notEqual(path.resolve(revised.path), path.resolve(firstSpeak.path));

    const revisedBytes = await readFile(revised.path);
    assert.equal(revised.bytes, revisedBytes.length);
    assert.equal(revised.sha256, sha256Hex(revisedBytes));
    const revisedWav = assertValidWav(revisedBytes, 24000);
    assert.ok(revisedWav.rms > 0.01, "Revised take should be audible");
    assert.ok(
      revised.durationSec < firstSpeak.durationSec,
      `Faster speed (1.35x) should shorten audio (${revised.durationSec}s vs ${firstSpeak.durationSec}s)`,
    );
  });

  it("runs transcribe on the generated WAV", async () => {
    assert.ok(firstSpeak?.path, "speak test must run first");
    const srtPath = path.join(tmpDir, "mcp-kite.srt");

    const { data } = await callToolOk(client, "transcribe", {
      inputPath: firstSpeak.path,
      format: "srt",
      outputPath: srtPath,
      full: true,
    });

    assert.equal(data.tool, "transcribe");
    assert.match(data.text, /kite/i, `Transcript missed "kite": ${data.text}`);
    assert.match(data.text, /dunes/i, `Transcript missed "dunes": ${data.text}`);
    assert.ok(Array.isArray(data.segments) && data.segments.length >= 1);
    assert.match(data.srt, /\d{2}:\d{2}:\d{2},\d{3}\s+-->/);
    assert.match(data.vtt, /^WEBVTT/);

    const savedSrt = await readFile(srtPath, "utf8");
    assert.equal(savedSrt, data.srt);
    assert.match(savedSrt, /kite/i);

    // By default a saved transcript stays in its file.
    const receiptPath = path.join(tmpDir, "mcp-kite-receipt.srt");
    const { result, data: receipt } = await callToolOk(client, "transcribe", { inputPath: firstSpeak.path, outputPath: receiptPath });
    assertReceipt(receipt, { ...data, path: receiptPath, outputPath: receiptPath });
    assert.equal(receipt.path, receiptPath);
    assert.equal(receipt.segmentCount, data.segments.length);
    assert.equal(receipt.wordCount, data.text.split(/\s+/).length);
    assert.doesNotMatch(JSON.stringify(result.content[0]), /dunes/i);
    assert.equal(await readFile(receiptPath, "utf8"), savedSrt, "the file is the same either way");

    // With nothing saved the reply is the only copy, so it is always whole.
    for (const args of [{}, { full: false }]) {
      const { result: reply, data: unsaved } = await callToolOk(client, "transcribe", { inputPath: firstSpeak.path, ...args });
      assert.deepEqual([unsaved.text, unsaved.srt, unsaved.vtt, unsaved.segments], [data.text, data.srt, data.vtt, data.segments]);
      assert.ok(!reply.content.some((item) => item.type === "resource_link"));
    }
  });

  it("keeps the reply for a long saved transcript as short as for a brief one", async () => {
    const once = await readFile(firstSpeak.path);
    const samples = assertValidWav(once, 24000).samples;
    const long = new Float32Array(samples.length * 20);
    for (let i = 0; i < 20; i++) long.set(samples, i * samples.length);
    const longPath = path.join(tmpDir, "mcp-long.wav");
    await writeFile(longPath, writeMonoWav16(long, 24000));
    const reply = async (inputPath, name) => {
      const outputPath = path.join(tmpDir, name);
      const { result, data } = await callToolOk(client, "transcribe", { inputPath, outputPath });
      return { data, size: JSON.stringify(result).length, saved: await readFile(outputPath, "utf8") };
    };
    const brief = await reply(firstSpeak.path, "size-1.txt"), whole = await reply(longPath, "size-2.txt");
    assert.ok(whole.saved.length > brief.saved.length * 10, "the long transcript is in its file");
    assert.ok(whole.data.wordCount > brief.data.wordCount * 10);
    assert.ok(Math.abs(whole.size - brief.size) < 60, `replies are ${brief.size} and ${whole.size} characters`);
  });

  it("runs two steps over a folder in one call and keeps the words in the files", async () => {
    const inputs = path.join(tmpDir, "memos"), outputDir = path.join(tmpDir, "memos-out");
    await mkdir(inputs);
    const wav = await readFile(firstSpeak.path);
    await Promise.all([
      writeFile(path.join(inputs, "one.wav"), wav), writeFile(path.join(inputs, "two.wav"), wav),
      writeFile(path.join(inputs, "broken.wav"), "RIFF\x04\x00\x00\x00WAVE", "latin1"),
      writeFile(path.join(inputs, "notes.md"), "Not a recording."),
    ]);
    const args = { inputs: [inputs], steps: ["clean-audio", "transcribe"], outputDir, format: "srt" };
    const { result, data } = await callToolOk(client, "run_batch", args);
    assert.deepEqual([data.ok, data.total, data.succeeded, data.failed, data.skipped], [false, 3, 2, 1, 0]);
    assert.doesNotMatch(JSON.stringify(result), /kite|dunes/i);
    const saved = (await readdir(outputDir)).filter((name) => name.endsWith(".srt")).sort();
    assert.deepEqual(saved.map((name) => name.slice(0, 3)), ["one", "two"]);
    for (const name of saved) {
      const srt = await readFile(path.join(outputDir, name), "utf8");
      assert.match(srt, /^1\n00:00:0\d,\d{3} --> /);
      assert.match(srt, /kite/i);
    }
    const { data: again } = await callToolOk(client, "run_batch", args);
    assert.deepEqual([again.succeeded, again.failed, again.skipped], [2, 1, 2]);
  });

  it("saves a transcript in the format its file name says", async () => {
    const kinds = [
      ["named.srt", "application/x-subrip", /^1\n00:00:0\d,\d{3} --> /],
      ["named.vtt", "text/vtt", /^WEBVTT\n/],
      ["named.json", "application/json", /^\{\n/],
      ["named.txt", "text/plain", /^The red kite/],
      ["named", "text/plain", /^The red kite/],
    ];
    for (const [name, mimeType, start] of kinds) {
      const { result, data } = await callToolOk(client, "transcribe", {
        inputPath: firstSpeak.path,
        outputPath: path.join(tmpDir, name),
      });
      assert.match(await readFile(data.outputPath, "utf8"), start, name);
      assert.equal(result.content.find((item) => item.type === "resource_link")?.mimeType, mimeType, name);
    }
  });

  it("reuses a take saved to a path without a file type", async () => {
    const outputPath = pathToFileURL(path.join(tmpDir, "mcp-take")).href;
    const { data } = await callToolOk(client, "speak", { text: "Same words.", outputPath });
    assert.equal(path.resolve(data.path), path.join(tmpDir, "mcp-take.wav"));
    assert.equal((await callToolOk(client, "speak", { text: "Same words.", outputPath })).data.takeId, data.takeId);
  });

  it("upscales a transparent image with the requested width and detail", async () => {
    const inputPath = path.join(tmpDir, "small.png");
    await sharp({ create: { width: 60, height: 40, channels: 4, background: "#ffff0080" } }).png().toFile(inputPath);
    const { data } = await callToolOk(client, "upscale", { inputPath, width: 150, detail: 75 });
    assertReceipt(data, (await callToolOk(client, "upscale", { inputPath, width: 150, detail: 75, overwrite: true, full: true })).data);
    assert.equal(data.tool, "upscale");
    const png = await readFile(data.path);
    assert.equal(data.sha256, sha256Hex(png));
    const { info, data: rgba } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
    assert.deepEqual([info.width, info.height, data.detail], [150, 100, 75]);
    assert.equal(rgba[3], 128);
  });

  it("keeps a batch's finished step when the next one cannot run", async () => {
    const inputPath = path.join(tmpDir, "wide.png"), outputDir = path.join(tmpDir, "wide-out");
    await sharp({ create: { width: 400, height: 300, channels: 3, background: "#c33" } }).png().toFile(inputPath);
    // The first pass saves 1600 x 1200, which is too large for the second.
    const run = () => client.callTool({ name: "run_batch", arguments: { inputs: [inputPath], steps: ["upscale", "upscale"], outputDir } });
    const reply = await run();
    assert.equal(reply.isError, true);
    const { ok, total, succeeded, failed, skipped, manifestPath } = reply.structuredContent;
    assert.deepEqual([ok, total, succeeded, failed, skipped], [false, 1, 0, 1, 0]);
    assert.match(await readFile(manifestPath, "utf8"), /1,024/);
    const pngs = async () => (await readdir(outputDir)).filter((name) => name.endsWith(".png"));
    const [enlarged, ...others] = await pngs();
    assert.deepEqual(others, [], "nothing saved for the step that failed");
    const saved = path.join(outputDir, enlarged), before = await stat(saved);
    const { width, height } = await sharp(saved).metadata();
    assert.deepEqual([width, height], [1600, 1200]);
    assert.equal((await run()).structuredContent.failed, 1);
    assert.deepEqual(await pngs(), [enlarged]);
    assert.equal((await stat(saved)).mtimeMs, before.mtimeMs, "the retry starts from the saved step");
  });

  it("runs add_captions and reuses timed words", async t => {
    const { videoBlocker, parseMp4 } = await import("../../../tests/local-package/video.mjs");
    const { checkVideoSupport } = await import("../src/core/video-support.mjs");
    const support = await checkVideoSupport(), blocker = videoBlocker(support.chrome, support);
    if (blocker) return t.skip(blocker.reason);
    const { existsSync } = await import("node:fs");
    if (!existsSync(new URL("../src/video-runtime/agent.js", import.meta.url))) return t.skip("needs npm run build:video-cli first");
    if (spawnSync("ffmpeg", ["-version"], { stdio: "ignore" }).status !== 0) return t.skip("needs ffmpeg on PATH to build the video sample");
    const { makeEditVideo } = await import("../../../tests/local-package/make-edit-video.mjs");
    const inputPath = path.join(tmpDir, "Caption sample.mp4");
    makeEditVideo(inputPath);
    const captioned = await callToolOk(client, "add_captions", { inputPath, full: true });
    const { words, wordCount, durationSec } = captioned.data;
    assert.ok(wordCount > 0 && words.length === wordCount);
    assert.match(captioned.data.srt, /00:00:.* --> 00:00:/);
    const layoutPath = path.join(tmpDir, "framing.json");
    await writeFile(layoutPath, JSON.stringify({ scenes: [{ start: 0, end: durationSec, layout: "split" }] }));
    assert.ok(Math.abs(parseMp4(await readFile(inputPath)).durationSec - durationSec) < 0.2);
    assert.equal(sha256Hex(await readFile(captioned.data.path)), captioned.data.sha256);
    const wordsPath = path.join(tmpDir, "review.json");
    await writeFile(wordsPath, JSON.stringify({ words }));
    const restyled = await callToolOk(client, "add_captions", {
      inputPath, wordsPath, layoutPath, style: "classic", offline: true, outputPath: path.join(tmpDir, "classic.mp4"),
    });
    assert.equal(restyled.data.wordCount, wordCount);
    assert.equal(restyled.data.words, undefined);
    assert.notEqual(restyled.data.sha256, captioned.data.sha256);
  });

  it("runs edit_video and transcribes its saved MP4", async t => {
    const { videoBlocker, checkEditedVideo, checkEditedWords } = await import("../../../tests/local-package/video.mjs");
    const { checkVideoSupport } = await import("../src/core/video-support.mjs");
    const support = await checkVideoSupport(), blocker = videoBlocker(support.chrome, support);
    if (blocker) return t.skip(blocker.reason);
    const { existsSync } = await import("node:fs");
    if (!existsSync(new URL("../src/video-runtime/agent.js", import.meta.url))) return t.skip("needs npm run build:video-cli first");
    if (spawnSync("ffmpeg", ["-version"], { stdio: "ignore" }).status !== 0) return t.skip("needs ffmpeg on PATH to build the video sample");
    const { makeEditVideo } = await import("../../../tests/local-package/make-edit-video.mjs");
    const inputPath = path.join(tmpDir, "Team update.mp4");
    makeEditVideo(inputPath);
    const original = sha256Hex(await readFile(inputPath));
    // Only the receipt is checked here. A full result would take a second edit.
    const { data, result } = await callToolOk(client, "edit_video", { inputPath });
    assertReceipt(data, data);
    assert.equal(data.path, path.join(tmpDir, "Team update-edited.mp4"));
    assert.equal(result.content.find(item => item.type === "resource_link")?.mimeType, "video/mp4");
    const bytes = await readFile(data.path);
    assert.equal(sha256Hex(bytes), data.sha256);
    checkEditedVideo(data, bytes);
    assert.equal(sha256Hex(await readFile(inputPath)), original);
    const outputPath = path.join(tmpDir, "Team update-edited.srt");
    const subtitles = await callToolOk(client, "transcribe", { inputPath: data.path, outputPath, full: true });
    assert.equal(await readFile(outputPath, "utf8"), subtitles.data.srt);
    checkEditedWords(subtitles.data.text, data);
  });

  it("runs reframe_video analyzeOnly, then re-exports from local cache with size and overrides", async t => {
    const { videoBlocker, checkReframedVideo, parseMp4 } = await import("../../../tests/local-package/video.mjs");
    const { checkVideoSupport } = await import("../src/core/video-support.mjs");
    const support = await checkVideoSupport(), blocker = videoBlocker(support.chrome, support);
    if (blocker) return t.skip(blocker.reason);
    const { existsSync } = await import("node:fs");
    if (!existsSync(new URL("../src/video-runtime/reframe-agent.js", import.meta.url))) return t.skip("needs npm run build:video-cli first");
    if (spawnSync("ffmpeg", ["-version"], { stdio: "ignore" }).status !== 0) return t.skip("needs ffmpeg on PATH to build the video sample");
    const { makeEditVideo } = await import("../../../tests/local-package/make-edit-video.mjs");
    const inputPath = path.join(tmpDir, "Wide talk.mp4");
    makeEditVideo(inputPath);
    const original = sha256Hex(await readFile(inputPath));

    // Rejects analyzeOnly + outputPath upfront.
    const conflict = await client.callTool({
      name: "reframe_video",
      arguments: { inputPath, analyzeOnly: true, outputPath: path.join(tmpDir, "conflict.mp4") },
    });
    assert.equal(conflict.isError, true);

    // Step 1: Inspect scenes without encoding an MP4.
    const inspected = await callToolOk(client, "reframe_video", { inputPath, analyzeOnly: true });
    assert.equal(inspected.data.analyzedOnly, true);
    assert.equal(inspected.data.analysisCached, false);
    assert.equal(inspected.data.path, undefined);
    assert.ok(Array.isArray(inspected.data.scenes) && inspected.data.scenes.length >= 1);
    assert.equal(inspected.result.content.find(item => item.type === "resource_link"), undefined);
    assert.equal(existsSync(path.join(tmpDir, "Wide talk-vertical.mp4")), false);

    // Step 2: Re-export with size: 720 and scene 1 override, hitting automatic local analysis cache.
    const overridePath = path.join(tmpDir, "Wide talk-fit.mp4");
    const overridden = await callToolOk(client, "reframe_video", {
      inputPath,
      outputPath: overridePath,
      size: 720,
      overrides: [{ scene: 1, layout: "fit" }],
      full: true,
    });
    assert.equal(overridden.data.path, overridePath);
    assert.equal(overridden.data.analysisCached, true);
    assert.equal(overridden.data.width, 720);
    assert.equal(overridden.data.height, 1280);
    assert.equal(overridden.data.layout, "fit");
    assert.equal(overridden.data.scenes[0].layout, "fit");
    assert.equal(overridden.data.scenes[0].edited, true);
    const overrideBytes = await readFile(overridePath);
    assert.equal(sha256Hex(overrideBytes), overridden.data.sha256);
    const mp4 = parseMp4(overrideBytes);
    assert.deepEqual(mp4.tracks.map(tr => `${tr.kind} ${tr.codec}`).sort(), ["audio mp4a", "video avc1"]);

    // Step 3: Default export beside the video still hits cache and matches checkReframedVideo.
    const { data, result } = await callToolOk(client, "reframe_video", { inputPath });
    assert.equal(data.path, path.join(tmpDir, "Wide talk-vertical.mp4"));
    assert.equal(data.analysisCached, true);
    assert.equal(result.content.find(item => item.type === "resource_link")?.mimeType, "video/mp4");
    const bytes = await readFile(data.path);
    assert.equal(sha256Hex(bytes), data.sha256);
    checkReframedVideo(data, bytes);
    assert.equal(sha256Hex(await readFile(inputPath)), original);
  });

  async function savedMedia(name, args, mimeType, check) {
    const { result, data } = await callToolOk(client, name, { ...args, offline: true });
    assert.equal(data.path, args.outputPath);
    assert.deepEqual(result.content.find(item => item.type === "resource_link"), {
      type: "resource_link", uri: pathToFileURL(data.path).href, name: path.basename(data.path),
      mimeType, size: data.bytes,
    });
    assert.deepEqual(await check(data.path, data), []);
    return data;
  }

  it("runs find_moments on a synthetic video", async t => {
    const { findMomentsCacheStatus } = await import("../src/tools/find-moments.mjs");
    if (!await hasMediaInputs(t, findMomentsCacheStatus, "TinyCLIP")) return;
    const { buildInputs } = await import("../../../scripts/parity/inputs.mjs");
    const { findMomentsProblems } = await import("../../../scripts/parity/media.mjs");
    const inputs = await buildInputs(["find-moments.mp4"], tmpDir);
    const outputPath = path.join(tmpDir, "Saved highlights.json");
    const data = await savedMedia("find_moments", {
      inputPath: inputs["find-moments.mp4"].path, outputPath, highlights: true, noIndexCache: true,
    }, "application/json", findMomentsProblems);
    const saved = JSON.parse(await readFile(outputPath, "utf8"));
    assert.equal(data.matchCount, saved.moments.length);
    assert.ok(Math.abs(saved.durationSec - 9) < 0.1);
  });

  it("runs identify_speakers on a synthetic WAV", async t => {
    const { identifySpeakersCacheStatus } = await import("../src/tools/identify-speakers.mjs");
    if (!await hasMediaInputs(t, identifySpeakersCacheStatus, "Nemotron Q4")) return;
    const { twoSpeakerSample } = await import("./fixtures/speech-drafts.mjs");
    const { identifySpeakersProblems } = await import("../../../scripts/parity/media.mjs");
    const inputPath = path.join(tmpDir, "Two speakers.wav"), outputPath = path.join(tmpDir, "Saved turns.json");
    await writeFile(inputPath, twoSpeakerSample());
    const data = await savedMedia("identify_speakers", { inputPath, outputPath },
      "application/json", identifySpeakersProblems);
    const saved = JSON.parse(await readFile(outputPath, "utf8"));
    assert.equal(data.speakerCount, 2);
    assert.equal(data.turnCount, saved.turns.length);
    assert.ok(data.turnCount >= 4);
    assert.equal(new Set(saved.turns.map(t => t.speakerId)).size, 2);
  });

  it("runs remove_music on a synthetic WAV", async t => {
    const { removeMusicCacheStatus } = await import("../src/tools/remove-music.mjs");
    if (!await hasMediaInputs(t, removeMusicCacheStatus, "SCNet")) return;
    const { draft } = await import("./fixtures/speech-drafts.mjs");
    const { removeMusicProblems, readWav } = await import("../../../scripts/parity/media.mjs");
    const { synthesizeMusicBedStereo } = await import("../../../src/tools/remove-music/sample.js");
    const { encodeStereoWav } = await import("../src/shared/remove-music/core.js");
    const inputPath = path.join(tmpDir, "Voice and music.wav"), outputPath = path.join(tmpDir, "Isolated voice.wav");
    const voice = draft("af_heart", 44100);
    const { mixL, mixR } = synthesizeMusicBedStereo(44100, 4);
    for (let i = 0; i < mixL.length; i++) {
      mixL[i] += voice[i];
      mixR[i] += voice[i];
    }
    const mix = Buffer.from(encodeStereoWav(mixL, mixR, 44100));
    await writeFile(inputPath, mix);
    await savedMedia("remove_music", { inputPath, outputPath }, "audio/wav", removeMusicProblems);
    const before = readWav(mix).samples, after = readWav(await readFile(outputPath)).samples;
    assert.equal(after.length, before.length);
    const error = samples => samples.reduce((sum, value, i) => sum + (value / 32768 - voice[i >> 1]) ** 2, 0);
    assert.ok(error(after) < error(before), "the saved voice must be closer to the clean speech than the input mix");
  });

  it("runs cutout on a synthetic PNG", async () => {
    const mugPath = path.join(tmpDir, "mcp-mug.png");
    const outPath = path.join(tmpDir, "mcp-mug-cutout.png");
    await createMugPng(mugPath);
    const cachedBefore = Boolean(await findCachedAsset("ormbg-ONNX", "onnx/model_quantized.onnx"));

    const { data } = await callToolOk(client, "cutout", {
      inputPath: mugPath,
      outputPath: outPath,
    });

    assert.equal(data.tool, "cutout");
    const { data: full } = await callToolOk(client, "cutout", { inputPath: mugPath, outputPath: outPath, overwrite: true, full: true });
    // Each reply says whether its own request found the model here. On a clean
    // install the first one downloads it, so the two replies rightly differ.
    // Another test file can save the model between the check and the call.
    assert.equal(typeof data.cachedModel, "boolean");
    if (cachedBefore) assert.equal(data.cachedModel, true);
    assert.equal(full.cachedModel, true);
    assertReceipt({ ...data, cachedModel: true }, full);
    assert.equal(path.resolve(data.path), path.resolve(outPath));
    assert.equal(data.width, 512);
    assert.equal(data.height, 512);
    assert.ok(data.transparentRatio > 0.05 && data.transparentRatio < 0.95);

    const pngBytes = await readFile(outPath);
    assert.equal(data.bytes, pngBytes.length);
    assert.equal(data.sha256, sha256Hex(pngBytes));

    const { data: rgba, info } = await sharp(pngBytes)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    assert.equal(info.width, 512);
    assert.equal(info.height, 512);
    assert.ok(rgba[(10 * 512 + 10) * 4 + 3] < 32, "Top-left corner should be transparent");
    assert.ok(rgba[(260 * 512 + 256) * 4 + 3] > 200, "Center subject should be opaque");
  });

  it("rejects blank input paths for both single files and batches", async () => {
    const blank = " \t\n";
    const outputDir = path.join(tmpDir, "blank-batch");
    for (const [name, args] of [
      ["clean_audio", { inputPath: blank }],
      ["run_batch", { inputs: [blank], steps: ["clean-audio"], outputDir }],
    ]) {
      const reply = await client.callTool({ name, arguments: { ...args, offline: true } });
      assert.equal(reply.isError, true, name);
      assert.equal(reply.structuredContent.error.code, "invalid_input", name);
    }
  });

  it("clean_audio reads the literal filename even when a shorter sibling exists", {
    skip: process.platform === "win32" && "Windows strips trailing spaces from file names",
  }, async () => {
    const shorter = path.join(tmpDir, "sibling.wav");
    const inputPath = shorter + " ";
    await writeFile(shorter, writeMonoWav16(new Float32Array(4800), 48000));
    await writeFile(inputPath, writeMonoWav16(new Float32Array(14400), 48000));
    const outputPath = path.join(tmpDir, "literal.wav");
    const { data } = await callToolOk(client, "clean_audio", { inputPath, outputPath, offline: true });
    assert.equal(data.inputPath, inputPath);
    assert.equal(data.path, outputPath);
    assert.equal(assertValidWav(await readFile(data.path), 48000).samples.length, 14400);
  });

  it("run_batch reads the literal folder even when a shorter sibling exists", {
    skip: process.platform === "win32" && "Windows strips trailing spaces from folder names",
  }, async () => {
    const shorter = path.join(tmpDir, "recordings");
    const folder = shorter + " ";
    const inputPath = path.join(folder, "wanted.wav");
    await mkdir(shorter);
    await mkdir(folder);
    await writeFile(path.join(shorter, "other.wav"), writeMonoWav16(new Float32Array(4800), 48000));
    await writeFile(inputPath, writeMonoWav16(new Float32Array(14400), 48000));
    const outputDir = path.join(tmpDir, "literal-batch");
    const { data } = await callToolOk(client, "run_batch", {
      inputs: [folder], steps: ["clean-audio"], outputDir, offline: true,
    });
    assert.equal(data.succeeded, 1);
    const { items } = JSON.parse(await readFile(data.manifestPath, "utf8"));
    assert.deepEqual(items.map(item => item.inputPath), [inputPath]);
    const [output] = items[0].outputs;
    assert.equal(path.dirname(output.path), outputDir);
    assert.match(path.basename(output.path), /^wanted-.*\.wav$/);
    assert.equal(assertValidWav(await readFile(output.path), 48000).samples.length, 14400);
  });

  it("preserves an extensionless input and links to the exact WAV in a dotted folder", async () => {
    const folder = path.join(tmpDir, "takes.v1");
    await mkdir(folder);
    const inputPath = path.join(folder, "--雪 'take one'");
    const outputPath = path.join(folder, "--雪 'clean' #1%");
    const original = writeMonoWav16(new Float32Array(4800), 48000);
    await writeFile(inputPath, original);

    const { result, data } = await callToolOk(client, "clean_audio", { inputPath, outputPath, offline: true });
    assert.equal(data.inputPath, inputPath);
    assert.equal(data.path, outputPath + ".wav");
    const link = result.content.find(item => item.type === "resource_link");
    assert.equal(fileURLToPath(link.uri), data.path);
    const saved = await readFile(data.path);
    assert.equal(assertValidWav(saved, 48000).samples.length, 4800);
    assert.equal(data.sha256, sha256Hex(saved));
    assert.deepEqual(await readFile(inputPath), original);
  });

  it("runs clean_audio on a synthetic noisy WAV with pause shortening", async () => {
    assert.ok(firstSpeakWav?.samples, "speak test must run first");

    const sampleRate = 48000;
    const speech48k = upsample2x(firstSpeakWav.samples).subarray(0, Math.round(sampleRate * 1.4));
    const pauseSamples = Math.round(sampleRate * 1.5);
    const total = speech48k.length * 2 + pauseSamples;
    const noisy = new Float32Array(total);
    let seed = 0x51a7f319;
    const noise = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return ((seed / 0xffffffff) * 2 - 1) * 0.02;
    };
    for (let i = 0; i < speech48k.length; i++) {
      noisy[i] = Math.max(-1, Math.min(1, speech48k[i] + noise()));
    }
    for (let i = speech48k.length; i < speech48k.length + pauseSamples; i++) {
      noisy[i] = noise();
    }
    const secondStart = speech48k.length + pauseSamples;
    for (let i = 0; i < speech48k.length; i++) {
      noisy[secondStart + i] = Math.max(-1, Math.min(1, speech48k[i] + noise()));
    }

    const noisyPath = path.join(tmpDir, "mcp-noisy.wav");
    const cleanPath = path.join(tmpDir, "mcp-clean.wav");
    await writeFile(noisyPath, writeMonoWav16(noisy, sampleRate));

    const { data } = await callToolOk(client, "clean_audio", {
      inputPath: noisyPath,
      outputPath: cleanPath,
      shortenPauses: true,
    });

    assert.equal(data.tool, "clean-audio");
    assertReceipt(data, (await callToolOk(client, "clean_audio", {
      inputPath: noisyPath, outputPath: cleanPath, shortenPauses: true, overwrite: true, full: true,
    })).data);
    assert.equal(path.resolve(data.path), path.resolve(cleanPath));
    assert.equal(data.sampleRate, 48000);
    assert.ok(data.pauseCuts >= 1, `Expected pauseCuts >= 1, got ${data.pauseCuts}`);
    assert.ok(data.durationSec < data.originalDurationSec);

    const cleanBytes = await readFile(cleanPath);
    assert.equal(data.bytes, cleanBytes.length);
    assert.equal(data.sha256, sha256Hex(cleanBytes));
    assertValidWav(cleanBytes, 48000);
  });
});
