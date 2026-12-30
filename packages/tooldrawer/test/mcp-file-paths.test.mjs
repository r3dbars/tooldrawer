import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import sharp from "sharp";
import { createMcpServer } from "../src/mcp-server.mjs";

// The solid-background path uses a real worker and no model.
for (const mode of ["direct", "two-stage"]) {
  test(`${mode} file calls never read or replace a trimmed sibling`, async t => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), "td-stdio-files-")));
    const client = new Client({ name: "file-path-test", version: "1.0.0" });
    t.after(async () => {
      await client.close();
      await rm(dir, { recursive: true, force: true });
    });
    const image = async (name, width) => {
      const pixels = Buffer.alloc(width * 12 * 3, 255);
      pixels.fill(0, 3 * (5 * width + 3), 3 * (5 * width + 8));
      await sharp(pixels, { raw: { width, height: 12, channels: 3 } }).png().toFile(join(dir, name));
    };
    await image("tile.png", 20);
    await image(" tile.png", 32);
    await writeFile(join(dir, "result.png"), "keep me");
    await client.connect(new StdioClientTransport({
      command: process.execPath, cwd: dir,
      args: [fileURLToPath(new URL("../bin/tooldrawer.mjs", import.meta.url)), "mcp",
        ...(mode === "two-stage" ? ["--two-stage"] : [])],
      env: {
        TOOLDRAWER_CACHE_DIR: join(dir, "cache"),
        TOOLDRAWER_DIAGNOSTICS: "audit",
        ...(process.env.TOOLDRAWER_QA_RUN && { TOOLDRAWER_QA_RUN: process.env.TOOLDRAWER_QA_RUN }),
      },
    }));
    const cutout = (inputPath, outputPath) => {
      const args = { inputPath, outputPath, solidBackground: true, overwrite: true, offline: true };
      return client.callTool(mode === "direct"
        ? { name: "cutout", arguments: args }
        : { name: "run_tool", arguments: { tool_id: "cutout", arguments: args } });
    };
    const result = await cutout(" tile.png", " result.png");
    const path = join(dir, " result.png");
    assert.equal(await readFile(join(dir, "result.png"), "utf8"), "keep me");
    assert.equal(result.structuredContent.path, path);
    assert.equal(result.content.find(part => part.type === "resource_link").uri, pathToFileURL(path).href);
    assert.equal((await sharp(path).metadata()).width, 32);
    for (const [input, output] of [["tile.png", "result.png "], [" \t", "result.png"], ["tile.png", " \n"]]) {
      const refused = await cutout(input, output);
      assert.equal(refused.structuredContent.error.code, "invalid_input");
      assert.equal(await readFile(join(dir, "result.png"), "utf8"), "keep me");
    }
    if (process.platform !== "win32") {
      await image("tile.png ", 48);
      const literal = await cutout(join(dir, "tile.png "), "last.png");
      assert.equal((await sharp(literal.structuredContent.path).metadata()).width, 48);
      // Keep .. literal so the filesystem checks a folder beneath a regular file.
      const refused = await cutout("tile.png/canary-folder/../missing.png", "result.png");
      assert.equal(refused.isError, true);
      const { error } = refused.structuredContent;
      assert.equal(error.code, "invalid_input");
      assert.equal(error.exitCode, 2);
      assert.match(error.hint, /direct path/);
      assert.ok(refused.content[0].text.includes(error.hint));
      assert.doesNotMatch(JSON.stringify(refused), /canary-folder|tile\.png|missing\.png/);
      assert.equal(await readFile(join(dir, "result.png"), "utf8"), "keep me");
    }
    // JSON can contain a lone surrogate. Passing it to a filesystem API
    // would select the sibling with a literal replacement character.
    const neighbor = join(dir, "copy\uFFFD.png");
    await writeFile(neighbor, "unchanged");
    const url = pathToFileURL(neighbor).href;
    for (const output of ["copy\uD800.png", url + "#2.png", url + "?v=2.png", url + "%20"]) {
      const refused = await cutout("tile.png", output);
      assert.equal(refused.structuredContent.error.code, "invalid_input");
      assert.equal(await readFile(neighbor, "utf8"), "unchanged");
    }
    const next = join(dir, "再開 #100% 🐦" + "x".repeat(218) + ".png");
    const retry = await cutout(" tile.png", pathToFileURL(next).href);
    assert.equal(retry.structuredContent.path, next);
    assert.equal(retry.content.find(part => part.type === "resource_link").uri, pathToFileURL(next).href);
    assert.equal((await sharp(await readFile(next)).metadata()).width, 32);
  });
}

test("every direct tool passes literal paths to its worker, including sidecars and export folders", async t => {
  let received;
  const jobs = {
    stop() {},
    run(_tool, args) {
      received = args;
      throw new Error("Stop before opening files.");
    },
  };
  const client = new Client({ name: "path-contract", version: "1.0.0" });
  const server = createMcpServer({ jobs, discoveryMode: "direct" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  t.after(() => client.close());
  await Promise.all([server.connect(a), client.connect(b)]);
  const { tools } = await client.listTools();
  for (const { name, inputSchema } of tools) {
    if (name === "run_batch") continue;
    const paths = Object.keys(inputSchema.properties).filter(key => /(?:Path|Dir)$/.test(key));
    const outputs = paths.filter(key => /outputPath$/i.test(key));
    const args = { offline: true, ...(name === "speak" && { text: "A short sample." }) };
    for (const key of paths) args[key] = outputs.includes(key) ? " result.wav" : " source #1 ";
    received = null;
    await client.callTool({ name, arguments: args });
    assert.ok(received, name);
    for (const key of paths) assert.equal(resolve(received[key]), resolve(args[key]), name + "." + key);
    for (const key of outputs) {
      received = null;
      const reply = await client.callTool({ name, arguments: { ...args, [key]: "result.wav " } });
      assert.equal(reply.structuredContent.error.code, "invalid_input", name + "." + key);
      assert.equal(received, null);
    }
  }
});
