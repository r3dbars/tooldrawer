// Use real stdio and the batch worker. Seed verified results so no model runs.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { runBatch } from "../src/core/batch.mjs";

test("run_batch resumes only the requested folder through a literal path or encoded file URL", {
  skip: process.platform === "win32" && "Windows strips trailing spaces from folder names",
}, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "td-mcp-output-"));
  const client = new Client({ name: "batch-path-test", version: "1.0.0" });
  t.after(async () => {
    await client.close();
    await rm(dir, { recursive: true, force: true });
  });
  const input = join(dir, "talk.mp4");
  await writeFile(input, "talk");
  const args = { inputs: [input], steps: ["edit-video", "identify-speakers"], format: "srt", offline: true };
  const shorter = join(dir, "cuts #1 %"), literal = shorter + " ";
  const seed = (outputDir, text) => runBatch({
    ...args, outputDir,
    execute: ({ tool, outputPath }) => writeFile(outputPath, tool === "edit-video" ? "edit" : text, { flag: "wx" }),
  });
  const sibling = await seed(shorter, "other");
  // A preview of the wrong sibling would now report a conflict.
  await writeFile(sibling.items[0].outputs[1].path, "changed");
  const before = await readFile(sibling.manifestPath);
  const wanted = await seed(literal, "wanted");
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL("../bin/tooldrawer.mjs", import.meta.url)), "mcp"],
    env: { TOOLDRAWER_CACHE_DIR: join(dir, "cache") },
  }));
  const call = outputDir => client.callTool({ name: "run_batch", arguments: { ...args, outputDir } });
  for (const blank of ["", " \t\n"]) {
    const reply = await call(blank);
    assert.equal(reply.structuredContent.error.code, "invalid_input");
    assert.match(reply.structuredContent.error.message, /outputDir/);
  }
  // Node 20.12 strips the final space in pathToFileURL(literal).
  for (const outputDir of [literal, pathToFileURL(shorter).href + "%20"]) {
    const reply = await call(outputDir);
    assert.equal(reply.structuredContent.outputDir, literal);
    assert.equal(reply.structuredContent.skipped, 1);
    assert.equal(reply.structuredContent.manifestPath, wanted.manifestPath);
    const { uri } = reply.content.find(part => part.type === "resource_link");
    assert.equal(uri, pathToFileURL(wanted.manifestPath).href);
    const { contents } = await client.readResource({ uri });
    const preview = await client.callTool({ name: "run_batch", arguments: { ...args, outputDir, dryRun: true } });
    assert.equal(preview.structuredContent.readiness.status, "no-work");
    assert.deepEqual(preview.structuredContent.items, [{ index: 1, reason: "already_done" }]);
    assert.doesNotMatch(JSON.stringify(preview), /td-mcp-output-|cuts|talk\.mp4|file:\/\//);
    assert.deepEqual((await client.readResource({ uri })).contents, contents);
    const [, result] = JSON.parse(contents[0].text).outputs;
    assert.equal(result.tool, "identify-speakers");
    assert.equal(await readFile(result.path, "utf8"), "wanted");
    assert.deepEqual(await readFile(sibling.manifestPath), before);
  }
});
