#!/usr/bin/env node
// Check the checkout's local MCP server, list its tools and verify a temporary
// PNG cutout offline. No models, client configuration or saved files needed.
//
//   node scripts/agent-setup/smoke.mjs
//   node scripts/agent-setup/smoke.mjs --help
//
// Install dependencies first with npm ci --prefix packages/tooldrawer.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { BATCH, LOCAL_TOOLS } from "../../packages/tooldrawer/src/catalog.mjs";
import { PROTOCOL_VERSION, StdioMcpClient } from "../../tests/local-package/stdio-client.mjs";
import { isMain, readArgs } from "../args.mjs";

const bin = fileURLToPath(new URL("../../packages/tooldrawer/bin/tooldrawer.mjs", import.meta.url));
const fromPackage = createRequire(bin);

export async function checkServer(client) {
  const init = await client.initialize({ timeoutMs: 15_000 });
  assert.equal(init.protocolVersion, PROTOCOL_VERSION);
  assert.equal(init.serverInfo?.name, "tooldrawer");
  assert.equal(init.serverInfo.version, fromPackage("../package.json").version);
  assert.ok(init.capabilities?.tools, "Missing MCP tools capability");
  const tools = await client.listTools();
  const names = tools.map(tool => tool.name).sort();
  assert.deepEqual(names, [...LOCAL_TOOLS, BATCH].map(tool => tool.mcpName).sort());
  const schema = tools.find(tool => tool.name === "cutout").inputSchema;
  for (const key of ["offline", "solidBackground"]) {
    assert.equal(schema.properties?.[key]?.type, "boolean", `Missing cutout option ${key}`);
  }
  return { server: init.serverInfo, protocolVersion: init.protocolVersion, tools: names };
}

async function checkCutout(client, dir, sharp) {
  const inputPath = join(dir, "tile.png");
  const outputPath = join(dir, "cutout.png");
  const raw = { width: 7, height: 7, channels: 3 };
  const pixels = Buffer.alloc(49 * 3, 255);
  // The white center enclosed by the black outline should survive.
  for (let y = 1; y <= 5; y++) for (let x = 1; x <= 5; x++) {
    const offset = (y * 7 + x) * 3;
    if (x === 1 || x === 5 || y === 1 || y === 5) pixels.fill(0, offset, offset + 3);
  }
  await sharp(pixels, { raw }).png().toFile(inputPath);
  const reply = await client.callTool("cutout", {
    inputPath, outputPath, solidBackground: true, offline: true,
  }, { timeoutMs: 15_000 });
  assert.ok(!reply.isError, reply.content?.[0]?.text);
  const receipt = reply.structuredContent;
  assert.equal(receipt?.tool, "cutout");
  assert.equal(receipt.path, outputPath);
  const png = await readFile(outputPath);
  assert.equal(receipt.bytes, png.length);
  assert.equal(receipt.sha256, createHash("sha256").update(png).digest("hex"));
  const { format, width, height } = await sharp(png).metadata();
  assert.deepEqual([format, width, height], ["png", 7, 7]);
  const rgba = await sharp(png).raw().toBuffer();
  for (let i = 0; i < 49; i++) {
    const border = i < 7 || i >= 42 || i % 7 === 0 || i % 7 === 6;
    assert.equal(rgba[i * 4 + 3], border ? 0 : 255, `Wrong opacity at pixel ${i}`);
    if (!border) assert.deepEqual(rgba.subarray(i * 4, i * 4 + 3), pixels.subarray(i * 3, i * 3 + 3));
  }
  return { format, width, height, pixelsChecked: 49 };
}

async function smoke() {
  const sharp = fromPackage("sharp");
  const dir = await mkdtemp(join(tmpdir(), "td-mcp-smoke-"));
  try {
    const blocker = new URL("../../tests/local-package/no-network.mjs", import.meta.url);
    const networkLog = join(dir, "network.jsonl");
    const client = new StdioMcpClient({
      command: process.execPath, args: ["--import", blocker.href, bin, "mcp"], cwd: dir, name: "tooldrawer-setup",
      env: {
        ...process.env, TOOLDRAWER_CACHE_DIR: join(dir, "cache"),
        TOOLDRAWER_DIAGNOSTICS: "audit", TOOLDRAWER_QA_RUN: randomBytes(5).toString("hex"),
        TD_VERIFY_NET_MODE: "block", TD_VERIFY_NET_LOG: networkLog,
      },
    }).start();
    let result, exit;
    try {
      result = { ...await checkServer(client), cutout: await checkCutout(client, dir, sharp) };
    } finally {
      exit = await client.close();
    }
    assert.deepEqual(exit, { code: 0, signal: null, forced: false });
    assert.ok(!existsSync(networkLog), "The offline smoke test attempted a network connection");
    assert.equal(client.stdoutNoise.length, 0, "Unexpected text on MCP stdout");
    return result;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

if (isMain(import.meta)) {
  readArgs(null, import.meta);
  try {
    console.log(JSON.stringify(await smoke()));
  } catch (error) {
    console.error("Local MCP smoke failed.", error.message);
    if (error.code === "MODULE_NOT_FOUND") console.error("Run npm ci --prefix packages/tooldrawer.");
    process.exitCode = 1;
  }
}
