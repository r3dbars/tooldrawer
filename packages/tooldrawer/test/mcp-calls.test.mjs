// What a client hears during a call and when it asks for a tool that is not here.
// In-process server, fake downloads, no models.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import sharp from "sharp";
import { createMcpServer } from "../src/mcp-server.mjs";

describe("MCP calls", () => {
  let dir, client;
  const saved = { ...process.env };
  const reconnect = async () => {
    await client?.close();
    client = new Client({ name: "calls-test", version: "1.0.0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([createMcpServer({ speechDir: dir }).connect(a), client.connect(b)]);
  };

  before(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "td-mcp-calls-"));
    Object.assign(process.env, { TOOLDRAWER_CACHE_DIR: path.join(dir, "cache"), QA_MODEL_DIR: path.join(dir, "none"), TOOLDRAWER_DIAGNOSTICS: "0" });
    await reconnect();
  });
  after(async () => {
    process.env = saved;
    await client.close();
    await rm(dir, { recursive: true, force: true });
  });
  const call = (name, args = {}, options) => client.callTool({ name, arguments: args }, undefined, options);
  const errorText = async (name, args) => {
    const reply = await call(name, args);
    assert.equal(reply.isError, true);
    return reply.content[0].text;
  };

  it("names this server's call for a hosted, website or removed name", async () => {
    assert.equal(await errorText("read_aloud"), 'This server has no tool named "read_aloud". Call speak.');
    assert.match(await errorText("transcribe_audio"), /Call transcribe\.$/);
    assert.match(await errorText("clean-audio"), /Call clean_audio\.$/);
    assert.match(await errorText("redact"), /removed after ToolDrawer 0\.6\.0.*tooldrawer@0\.6\.0 redact/);
    assert.match(await errorText("open_tool"), /Its tools are speak, transcribe, cutout, clean_audio, upscale\.$/);
  });

  it("clean_audio accepts offline like the other tools", async () => {
    assert.match(await errorText("clean_audio", { inputPath: path.join(dir, "gone.wav"), offline: true }), /File not found/);
  });

  it("a missing model offline reads right over MCP", async () => {
    const inputPath = path.join(dir, "small.png");
    await sharp({ create: { width: 20, height: 20, channels: 3, background: "#c33" } }).png().toFile(inputPath);
    const text = await errorText("upscale", { inputPath, offline: true });
    assert.match(text, /not on this computer yet/);
    assert.doesNotMatch(text, /--offline/);
  });

  it("reports a slow model download about once a second", async () => {
    // The tools run in a child process, so the slow download is faked in there.
    const slowFetch = async () => new Response(new ReadableStream({
      async start(controller) {
        for (let i = 0; i < 24; i++) {
          controller.enqueue(new Uint8Array(5000));
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        controller.close();
      },
    }));
    process.env.NODE_OPTIONS = `--import="data:text/javascript,${encodeURIComponent(`globalThis.fetch = ${slowFetch}`)}"`;
    await reconnect();
    const heard = [];
    const args = { inputPath: path.join(dir, "small.png"), outputPath: path.join(dir, "big.png") };
    // Upscale tries each copy of its model, then its small fallback, so this covers several slow downloads.
    const began = performance.now();
    const reply = await call("upscale", args, { onprogress: (progress) => heard.push(progress) });
    const seconds = (performance.now() - began) / 1000;
    assert.equal(reply.isError, true, "the fake model fails its checksum");
    assert.ok(heard.length >= 1 && heard.length <= seconds + 2, `heard ${heard.length} in ${seconds.toFixed(1)} s`);
    assert.match(heard[0].message, /^Downloading the model, first use only: \d+%$/);
    assert.deepEqual(heard.map((p) => p.progress), heard.map((_, i) => i + 1), "progress always rises");
    const total = heard.length;
    await new Promise((resolve) => setTimeout(resolve, 1200));
    assert.equal(heard.length, total, "nothing after the reply");
  });
});
