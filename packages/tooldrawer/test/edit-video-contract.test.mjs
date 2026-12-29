// How the CLI and the local MCP server call Edit Video: options, results, errors,
// cancellation and cleanup. A stand-in replaces src/tools/edit-video.mjs, so this
// starts no browser, downloads nothing and says nothing about the cuts themselves.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { findTool } from "../src/catalog.mjs";
import { createMcpServer } from "../src/mcp-server.mjs";
import { suggestCommand } from "../src/suggest.mjs";

const BIN = fileURLToPath(new URL("../bin/tooldrawer.mjs", import.meta.url));
const url = (file) => JSON.stringify(new URL(file, import.meta.url).href);

// Records what it was given, then acts by the input's file name.
const STAND_IN = `
import { writeFile } from "node:fs/promises";
import { basename } from "node:path";
import { networkError, unsupportedError } from ${url("../src/core/errors.mjs")};
import { assertOutputPathAllowed, ensureReadableFile, resolveOutputPath, sha256, writeOutputFile } from ${url("../src/core/io.mjs")};
export async function editVideo({ signal, onProgress = () => {}, ...options }) {
  const inputPath = await ensureReadableFile(options.inputPath);
  await writeFile(inputPath + ".options.json", JSON.stringify(options));
  if (options.analyzeOnly) return { tool: "edit-video", inputPath, analyzedOnly: true, analysisCached: false, originalDurationSec: 12.5, wordCount: 1, transcript: "[0:00] 1:Hello." };
  const path = await assertOutputPathAllowed(resolveOutputPath(inputPath, options.outputPath, "mp4", "-edited"), { overwrite: options.overwrite, inputPaths: [inputPath] });
  const name = basename(inputPath);
  if (name === "no-chrome.mp4") throw unsupportedError("Google Chrome is not installed.", "Install Chrome, then try again.");
  if (name === "no-models.mp4") throw networkError("The model files are not on this computer yet.", "Run it once without offline.", { missing: 8 });
  if (name === "stuck.mp4") {
    setInterval(() => {}, 1000);
    await writeFile(inputPath + ".started", "");
    await new Promise(() => {});
  }
  if (name === "slow.mp4") {
    onProgress({ stage: "transcribe", message: "Finding words", progress: 0.1 });
    const alive = setInterval(() => {}, 1000);
    // Listen first: the cancel can come the moment the file is there.
    const stopped = new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
    await writeFile(inputPath + ".started", "");
    await stopped;
    clearInterval(alive);
    await new Promise((resolve) => setTimeout(resolve, 200));
    await writeFile(inputPath + ".cleaned", "");
    throw signal.reason;
  }
  onProgress({ stage: "export", message: "Saving the video", progress: 1 });
  const bytes = Buffer.from("edited");
  await writeOutputFile(path, bytes, { overwrite: options.overwrite, inputPaths: [inputPath] });
  const none = name === "clean.mp4";
  return { tool: "edit-video", inputPath, path, originalDurationSec: 12.5, durationSec: none ? 12.5 : 9.25, removedSec: none ? 0 : 3.25,
    fillerCuts: none ? 0 : 2, pauseCuts: none ? 0 : 1, held: none ? 0 : 1, bytes: bytes.length, sha256: sha256(bytes),
    cuts: none ? [] : [{ start: 1, end: 2, text: "um" }] };
}
`;

let dir, env;
const saved = process.env.NODE_OPTIONS;
const video = async (name) => {
  const file = path.join(dir, name);
  await writeFile(file, "video");
  return file;
};
const given = async (file) => JSON.parse(await readFile(file + ".options.json", "utf8"));
const until = async (check, ms = 8000) => {
  for (const end = Date.now() + ms; !check(); await delay(25)) if (Date.now() > end) return false;
  return true;
};

before(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "td-edit-video-"));
  const standIn = path.join(dir, "stand-in.mjs");
  await writeFile(standIn, STAND_IN);
  const hooks = `export const resolve = (name, context, next) => name.endsWith("/tools/edit-video.mjs")
    ? { url: ${JSON.stringify(pathToFileURL(standIn).href)}, shortCircuit: true } : next(name, context);`;
  const preload = path.join(dir, "preload.mjs");
  await writeFile(preload, `import { register } from "node:module"; register("data:text/javascript," + ${JSON.stringify(encodeURIComponent(hooks))});`);
  const options = `--import=${pathToFileURL(preload).href}`;
  env = { ...process.env, NODE_OPTIONS: options, NODE_NO_WARNINGS: "1", TOOLDRAWER_DIAGNOSTICS: "0" };
  // The MCP server's child process takes it from here.
  process.env.NODE_OPTIONS = options;
});
after(async () => {
  if (saved === undefined) delete process.env.NODE_OPTIONS;
  else process.env.NODE_OPTIONS = saved;
  await rm(dir, { recursive: true, force: true });
});

function start(args) {
  const child = spawn(process.execPath, [BIN, ...args], { env, cwd: dir, stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "", stderr = "";
  child.stdout.on("data", (chunk) => { stdout += chunk; });
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  return { child, done: new Promise((resolve) => child.on("close", (code, signal) => resolve({ code, signal, stdout, stderr }))) };
}
const cli = (...args) => start(["edit-video", ...args]).done;

describe("edit-video command", () => {
  it("is one catalog entry that answers to both names", () => {
    assert.equal(findTool("edit_video"), findTool("edit-video"));
    assert.equal(findTool("edit-video").id, "edit-video");
    assert.equal(suggestCommand("edit video"), "edit-video");
    assert.equal(suggestCommand("edit-audio"), null, "a removed tool is not taken for this one");
  });

  it("cuts fillers and pauses by default and prints one JSON object that names the MP4", async () => {
    const input = await video("talk.mp4");
    const { code, stdout, stderr } = await cli(input, "--json");
    assert.equal(code, 0, stderr);
    const result = JSON.parse(stdout);
    assert.equal(result.ok, true);
    assert.equal(result.path, path.join(dir, "talk-edited.mp4"));
    assert.ok(existsSync(result.path), "the next tool can open it");
    const { required, properties } = findTool("edit-video").jsonSchema.output;
    for (const key of required) assert.ok(key in result, key);
    for (const key of Object.keys(result)) assert.ok(key in properties || ["ok", "source", "fallbacks"].includes(key), key);
    assert.ok(!("cuts" in result), "the short receipt leaves out what the video says");
    assert.match(stderr, /\[export\] Saving the video/);
    assert.deepEqual(await given(input), { inputPath: input, overwrite: false, removeFillers: true, shortenPauses: true, offline: false });
  });

  it("returns every field with --full, and keeps the switch away from the tool", async () => {
    const input = await video("full.mp4");
    const { code, stdout } = await cli(input, "--json", "--full");
    assert.equal(code, 0, stdout);
    const result = JSON.parse(stdout);
    assert.equal(result.path, path.join(dir, "full-edited.mp4"));
    assert.deepEqual(result.cuts, [{ start: 1, end: 2, text: "um" }]);
    assert.ok(!("full" in await given(input)));
  });

  it("passes every option on", async () => {
    const input = await video("options.mp4");
    const out = path.join(dir, "out.mp4");
    assert.equal((await cli(input, "-o", out, "--keep-fillers", "--overwrite", "--offline", "--json")).code, 0);
    assert.deepEqual(await given(input), { inputPath: input, outputPath: out, overwrite: true, removeFillers: false, shortenPauses: true, offline: true });
    assert.equal((await cli(input, "-o", out, "--keep-pauses", "--overwrite", "--json")).code, 0);
    const second = await given(input);
    assert.deepEqual([second.removeFillers, second.shortenPauses], [true, false]);
  });

  it("passes chosen cuts and --analyze-only on, only when they are given", async () => {
    const input = await video("chosen.mp4");
    assert.equal((await cli(input, "--cut", "12-16", "--cut", "40", "--keep-fillers", "--keep-pauses", "--json")).code, 0);
    assert.deepEqual((await given(input)).cuts, [{ from: 12, to: 16 }, { from: 40 }]);
    const listed = await cli(input, "--analyze-only");
    assert.equal(listed.stdout, "[0:00] 1:Hello.\n");
    assert.deepEqual(await given(input), { inputPath: input, overwrite: false, removeFillers: true, shortenPauses: true, analyzeOnly: true, offline: false });
    const { ok, transcript } = JSON.parse((await cli(input, "--analyze-only", "--json")).stdout);
    assert.deepEqual([ok, transcript], [true, "[0:00] 1:Hello."]);
  });

  it("answers to the MCP name", async () => {
    const input = await video("alias.mp4");
    const { code, stdout } = await start(["edit_video", input, "--json"]).done;
    assert.equal(code, 0);
    assert.equal(JSON.parse(stdout).tool, "edit-video");
  });

  it("says what changed, and prints only the path with --quiet", async () => {
    const [cut, same] = [await video("human.mp4"), await video("clean.mp4")];
    assert.match((await cli(cut)).stdout, /human-edited\.mp4\n9\.25s · 2 fillers cut · 1 pause shortened · -3\.25s · 1 possible cut left in · 6 B\n$/);
    assert.match((await cli(same)).stdout, /clean-edited\.mp4\n12\.50s · nothing cut, saved a re-encoded copy · 6 B\n$/);
    const quiet = await cli(cut, "--overwrite", "-q");
    assert.equal(quiet.stdout, path.join(dir, "human-edited.mp4") + "\n", quiet.stderr);
    assert.equal(quiet.stderr, "");
  });

  it("refuses bad arguments before it starts the tool", async () => {
    const input = await video("refused.mp4");
    for (const [args, message] of [
      [[], /Missing video file path/],
      [[input, input], /takes one file at a time/],
      [[input, "--keep-fillers", "--keep-pauses"], /Nothing to edit/],
      [[input, "--cut", "the first line"], /--cut needs numbers such as 12-16/],
      [[input, "--shorten-pauses"], /edit-video has no option --shorten-pauses\./],
    ]) {
      const { code, stdout } = await cli(...args, "--json");
      assert.equal(code, 2, stdout);
      const { ok, error } = JSON.parse(stdout);
      assert.equal(ok, false);
      assert.equal(error.code, "invalid_input");
      assert.match(error.message, message);
      assert.ok(error.hint);
    }
    assert.ok(!existsSync(input + ".options.json"));
  });

  it("keeps the exit code for a missing file, Chrome or model", async () => {
    for (const [file, code, name] of [
      [path.join(dir, "gone.mp4"), 2, "invalid_input"],
      [await video("no-chrome.mp4"), 4, "unsupported"],
      [await video("no-models.mp4"), 3, "network_error"],
    ]) {
      const result = await cli(file, "--json");
      assert.equal(result.code, code);
      assert.equal(JSON.parse(result.stdout).error.code, name);
    }
  });

  it("lets the edit clean up when it is stopped", { skip: process.platform === "win32" && "needs POSIX SIGTERM/SIGINT" }, async () => {
    const input = await video("slow.mp4");
    for (const signal of ["SIGTERM", "SIGINT"]) {
      await Promise.all([".started", ".cleaned"].map((end) => rm(input + end, { force: true })));
      const { child, done } = start(["edit-video", input, "--json"]);
      assert.ok(await until(() => existsSync(input + ".started")));
      child.kill(signal);
      const { code, stdout } = await done;
      assert.equal(code, 1, signal);
      assert.equal(JSON.parse(stdout).error.code, "aborted");
      assert.ok(existsSync(input + ".cleaned"), signal);
    }
  });

  it("ends at once on a second signal, even if the edit will not stop", { skip: process.platform === "win32" && "needs POSIX SIGTERM/SIGINT" }, async () => {
    const input = await video("stuck.mp4");
    const { child, done } = start(["edit-video", input]);
    assert.ok(await until(() => existsSync(input + ".started")));
    child.kill("SIGINT");
    await delay(700);
    assert.equal(child.exitCode, null);
    child.kill("SIGINT");
    assert.equal((await done).code, 130);
  });

  // npm passes Ctrl-C on to a command the terminal has already told.
  it("treats a repeated signal as one stop under npx", { skip: process.platform === "win32" && "needs POSIX SIGTERM/SIGINT" }, async () => {
    const input = await video("slow.mp4");
    await Promise.all([".started", ".cleaned"].map((end) => rm(input + end, { force: true })));
    const { child, done } = start(["edit-video", input, "--json"]);
    assert.ok(await until(() => existsSync(input + ".started")));
    child.kill("SIGINT");
    await delay(30);
    child.kill("SIGINT");
    const { code, stdout } = await done;
    assert.equal(code, 1);
    assert.equal(JSON.parse(stdout).error.code, "aborted");
    assert.ok(existsSync(input + ".cleaned"));
  });
});

describe("edit_video over MCP", () => {
  let client, server;
  before(async () => {
    process.env.TOOLDRAWER_DIAGNOSTICS = "0";
    client = new Client({ name: "edit-video-test", version: "1.0.0" });
    server = createMcpServer({ speechDir: dir });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
  });
  after(() => client.close());
  const call = (args, options) => client.callTool({ name: "edit_video", arguments: args }, undefined, options);

  it("lists the words, then takes the cuts, and refuses a cut without a number", async () => {
    const input = await video("mcp-chosen.mp4");
    const listed = await call({ inputPath: input, analyzeOnly: true });
    assert.equal(listed.structuredContent.transcript, "[0:00] 1:Hello.");
    assert.ok(!("path" in listed.structuredContent));
    const cuts = [{ from: 3, to: 5 }];
    const cut = await call({ inputPath: input, cuts, removeFillers: false, shortenPauses: false });
    assert.ok(!cut.isError, JSON.stringify(cut));
    assert.deepEqual((await given(input)).cuts, cuts);
    assert.ok((await call({ inputPath: input, cuts: [{ to: 5 }] })).isError);
  });

  it("opens the browser tool for an empty call", async () => {
    const { structuredContent, isError } = await call({});
    assert.ok(!isError);
    assert.equal(structuredContent.webUrl, "https://tooldrawer.app/edit-video");
    assert.equal(structuredContent.completed, false);
  });

  it("returns the MP4 as a path and a link", async () => {
    const input = await video("mcp.mp4");
    const reply = await call({ inputPath: input, removeFillers: false });
    assert.ok(!reply.isError, reply.content[0].text);
    assert.equal(reply.structuredContent.path, path.join(dir, "mcp-edited.mp4"));
    assert.deepEqual(JSON.parse(reply.content[0].text), reply.structuredContent);
    assert.deepEqual(reply.content[1], { type: "resource_link", uri: pathToFileURL(reply.structuredContent.path).href, name: "mcp-edited.mp4", mimeType: "video/mp4", size: 6 });
    assert.ok(!("cuts" in reply.structuredContent), "the short receipt leaves out what the video says");
    assert.deepEqual(await given(input), { inputPath: input, removeFillers: false });
  });

  it("returns every field when full is true", async () => {
    const input = await video("mcp-full.mp4");
    const reply = await call({ inputPath: input, full: true });
    assert.ok(!reply.isError, reply.content[0].text);
    assert.deepEqual(reply.structuredContent.cuts, [{ start: 1, end: 2, text: "um" }]);
    assert.deepEqual(JSON.parse(reply.content[0].text), reply.structuredContent);
    assert.equal(reply.content[1].type, "resource_link");
    assert.deepEqual(await given(input), { inputPath: input });
  });

  it("explains errors from the child process and keeps working", async () => {
    const input = await video("both.mp4");
    for (const [args, message] of [
      [{ inputPath: input, removeFillers: false, shortenPauses: false }, /Nothing to edit.*Hint:/],
      [{ inputPath: await video("no-chrome.mp4") }, /Chrome is not installed\. Hint: Install Chrome/],
      [{ inputPath: path.join(dir, "gone.mp4") }, /File not found/],
      [{ inputPath: await video("mcp.mp4") }, /already exists/],
    ]) {
      const reply = await call(args);
      assert.equal(reply.isError, true);
      assert.match(reply.content[0].text, message);
    }
    assert.ok(!existsSync(input + ".options.json"), "nothing started for an empty edit");
    assert.ok(!(await call({ inputPath: input })).isError);
  });

  it("cancels, and cleans up when the server closes during an edit", { skip: process.platform === "win32" && "needs POSIX abort of a child MCP session" }, async () => {
    const input = await video("slow.mp4");
    const reset = () => Promise.all([".started", ".cleaned"].map((end) => rm(input + end, { force: true })));
    await reset();
    const controller = new AbortController();
    const cancelled = assert.rejects(call({ inputPath: input }, { signal: controller.signal }));
    assert.ok(await until(() => existsSync(input + ".started")));
    controller.abort();
    await cancelled;
    assert.ok(await until(() => existsSync(input + ".cleaned")));

    await reset();
    call({ inputPath: input }).catch(() => {});
    assert.ok(await until(() => existsSync(input + ".started")));
    await server.close();
    assert.ok(await until(() => existsSync(input + ".cleaned")), "the child stops the edit before it ends");
  });
});
