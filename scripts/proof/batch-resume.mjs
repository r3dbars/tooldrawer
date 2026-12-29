// Usage: node scripts/proof/batch-resume.mjs --out <existing private directory> [--inference]
// Interrupt and resume 100 offline cutouts through both checkout entry points.
// Requires the package dependencies. Keeps synthetic inputs, outputs and evidence
// in a new subdirectory. --inference runs 12 cached CPU upscales instead.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { newQaRun } from "../../src/telemetry/qa-run.js";
import { isMain, readArgs, refuse } from "../args.mjs";

const bin = fileURLToPath(new URL("../../packages/tooldrawer/bin/tooldrawer.mjs", import.meta.url));
const require = createRequire(bin);
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const json = async path => JSON.parse(await readFile(path, "utf8"));
const save = (path, value) => writeFile(path, JSON.stringify(value, null, 2) + "\n", { flag: "wx" });
const manifest = dir => join(dir, "tooldrawer-batch.json");

export async function fingerprint(path) {
  const stat = await lstat(path, { bigint: true });
  assert.ok(stat.isFile(), path);
  const bytes = await readFile(path);
  return { path, sha256: hash(bytes), bytes: bytes.length, inode: String(stat.ino), mtime: String(stat.mtimeNs) };
}

export async function tile(id) {
  const pixels = Buffer.alloc(16 * 16 * 3, 255);
  for (let y = 2; y < 14; y++) for (let x = 2; x < 14; x++) {
    pixels.set([id, 80, 140], (16 * y + x) * 3);
  }
  return require("sharp")(pixels, { raw: { width: 16, height: 16, channels: 3 } }).png().toBuffer();
}

export async function checkTile(path, id) {
  const { data, info } = await require("sharp")(path).raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual([info.width, info.height, info.channels], [16, 16, 4]);
  for (let i = 0; i < 256; i++) {
    const x = i % 16, y = Math.floor(i / 16);
    if (x < 2 || x >= 14 || y < 2 || y >= 14) assert.equal(data[i * 4 + 3], 0, path);
    else assert.deepEqual([...data.subarray(i * 4, i * 4 + 4)], [id, 80, 140, 255], path);
  }
}

// The bright square identifies the source even when basenames collide.
export async function marker(id) {
  const pixels = Buffer.alloc(32 * 24 * 3, 32);
  for (let y = 0; y < 24; y++) for (let x = 0; x < 32; x++) {
    if (Math.floor(y / 8) * 4 + Math.floor(x / 8) === id) {
      pixels.set([238, 190, 72], (32 * y + x) * 3);
    } else if (x === y + 3) pixels.set([60, 120, 200], (32 * y + x) * 3);
  }
  return require("sharp")(pixels, { raw: { width: 32, height: 24, channels: 3 } }).png().toBuffer();
}

export async function checkUpscale(path, id) {
  const sharp = require("sharp");
  const { data, info } = await sharp(path).raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual([info.width, info.height, info.channels], [128, 96, 4]);
  const { enlargeBase } = await import("../../packages/tooldrawer/src/tools/upscale.mjs");
  const rgb = await sharp(await marker(id)).ensureAlpha().raw().toBuffer();
  const base = await enlargeBase({ rgb, width: 32, height: 24 });
  let changed = 0, mismatches = 0;
  for (let i = 0; i < data.length; i += 4) {
    assert.equal(data[i + 3], 255);
    const pixel = i / 4, x = pixel % info.width, y = Math.floor(pixel / info.width);
    const cell = Math.floor(y / 32) * 4 + Math.floor(x / 32);
    if ((data[i] > 135) !== (cell === id)) mismatches++;
    if (Math.abs(data[i] - base[i]) >= 2) changed++;
  }
  // Interpolation can move the threshold at the edges of the 32×32 square.
  assert.ok(mismatches <= 32, path);
  assert.ok(changed > 100, "Expected model detail beyond the bicubic base");
}

const cutouts = { tool: "cutout", total: 100, stop: 10, make: tile, check: checkTile };
const upscales = { tool: "upscale", total: 12, stop: 4, make: marker, check: checkUpscale };

// A kill can land between publishing a file and marking its item done.
// Count actual files and check the earlier durable checkpoint for each.
async function published(plan, dir, sources, record, blocked) {
  const files = {};
  for (const name of await readdir(dir)) {
    const path = join(dir, name);
    if (path === blocked || path === manifest(dir)) continue;
    // A hard kill may leave an unpublished atomic manifest write.
    if (name.startsWith(".tooldrawer-batch.json.") && name.endsWith(".tmp")) continue;
    if (record.state !== "finished" && name.startsWith(".")) continue;
    assert.ok(name.endsWith(".png"), name);
    const checkpoint = record.checkpoints[name];
    assert.ok(checkpoint, name);
    if (record.state === "finished") assert.equal(checkpoint.itemDone, true);
    const input = checkpoint.input.path;
    assert.ok(sources.has(input) && !files[input], name);
    assert.equal(checkpoint.input.sha256, sources.get(input).sha256);
    const file = await fingerprint(path);
    assert.equal(checkpoint.output.sha256, file.sha256);
    assert.equal(checkpoint.output.bytes, file.bytes);
    await plan.check(path, sources.get(input).id);
    files[input] = file;
  }
  return files;
}

export function reconcile(items, files, previous, failure, tool = "cutout") {
  const expected = Object.keys(files);
  if (failure) expected.push(failure.input);
  assert.deepEqual(items.map(item => item.inputPath).sort(), expected.sort());
  assert.equal(new Set(items.map(item => item.inputPath)).size, items.length);
  for (const [input, file] of Object.entries(previous)) assert.deepEqual(files[input], file, input);
  for (const item of items) {
    const input = item.inputPath;
    if (input === failure?.input) {
      assert.equal(item.status, "failed");
      assert.equal(item.reason, failure.reason);
      assert.deepEqual(item.outputs, []);
      assert.equal(item.skipped, false);
      continue;
    }
    assert.ok(files[input], input);
    const { path, bytes, sha256 } = files[input];
    assert.equal(item.status, "succeeded");
    assert.equal(item.skipped, Boolean(previous[input]));
    assert.equal(item.reason, previous[input] ? "already_done" : "ok");
    assert.equal(item.outputs.length, 1);
    assert.partialDeepStrictEqual(item.outputs[0], { tool, path, bytes, sha256 });
  }
}

async function until(ready) {
  const deadline = Date.now() + 60_000;
  while (!await ready()) {
    assert.ok(Date.now() < deadline, "Batch did not reach the expected checkpoint");
    await delay(5);
  }
}

const started = async (dir, stop) => (await readdir(dir)).filter(name => name.endsWith(".png")).length >= stop;

async function cli(env, plan, inputs, dir, interrupt) {
  const child = spawn(process.execPath, [bin, "batch", ...inputs, "--steps", plan.tool,
    ...(plan === cutouts ? ["--solid-background"] : []),
    "-o", dir, "--offline", "--quiet", "--json"], { env, timeout: 120_000, killSignal: "SIGKILL" });
  let out = "", err = "";
  child.stdout.on("data", chunk => { out += chunk; });
  child.stderr.on("data", chunk => { err += chunk; });
  const done = once(child, "close");
  if (interrupt) {
    try {
      await until(async () => child.exitCode !== null || await started(dir, plan.stop));
    } finally {
      child.kill("SIGKILL");
    }
    assert.equal((await done)[1], "SIGKILL", err || out);
    return;
  }
  const [code] = await done;
  assert.ok([0, 5].includes(code), err || out);
  const reply = JSON.parse(out);
  assert.equal(code, reply.ok ? 0 : 5);
  return reply;
}

async function mcp(client, plan, inputs, dir, interrupt) {
  const controller = new AbortController();
  const request = client.callTool({ name: "run_batch", arguments: {
    inputs, outputDir: dir, steps: [plan.tool], ...(plan === cutouts ? { solidBackground: true } : {}), offline: true,
  } }, undefined, { signal: controller.signal, timeout: 120_000 });
  if (interrupt) {
    let settled = false;
    request.then(() => { settled = true; }, () => { settled = true; });
    try {
      await until(async () => settled || await started(dir, plan.stop));
    } finally {
      controller.abort();
    }
    assert.ok(!settled, "Call finished before cancellation");
    await assert.rejects(request);
    await until(async () => !(await readdir(dir)).includes(".tooldrawer-batch.lock")
      && (await json(manifest(dir))).state === "cancelled");
    return;
  }
  const result = await request;
  assert.ok(!result.isError, JSON.stringify(result.structuredContent));
  assert.equal(result.structuredContent.tool, "run_batch");
  return result.structuredContent;
}

async function exercise(root, surface, plan, run) {
  const { total, make } = plan;
  const half = total / 2, badId = total * 3 / 4;
  const dir = join(root, surface);
  const inputs = ["first", "second"].map(name => join(root, surface + "-" + name));
  for (const folder of [dir, ...inputs]) await mkdir(folder);
  const sources = new Map();
  // Every basename appears twice. The pattern identifies the correct source.
  for (let id = 0; id < total; id++) {
    const path = join(inputs[Math.floor(id / half)], String(id % half).padStart(2, "0") + ".png");
    const bytes = id === badId ? Buffer.from("broken PNG") : await make(id);
    await writeFile(path, bytes);
    sources.set(path, { id, sha256: hash(bytes) });
  }
  const bad = [...sources.keys()][badId];
  await run(plan, inputs, dir, true);
  const stopped = await json(manifest(dir));
  assert.equal(stopped.state, surface === "cli" ? "running" : "cancelled");
  let previous = await published(plan, dir, sources, stopped);
  const interrupted = Object.keys(previous).length;
  assert.ok(interrupted >= plan.stop && interrupted < total - 1);
  await save(join(root, surface + "-interrupted.json"), { stopped, files: previous });

  async function finish(stage, failure, blocked) {
    const reply = await run(plan, inputs, dir, false);
    const record = await json(manifest(dir));
    const failed = failure ? 1 : 0;
    const counts = { ok: !failure, total, succeeded: total - failed, failed, skipped: Object.keys(previous).length };
    assert.partialDeepStrictEqual(reply, { ...counts, manifestPath: manifest(dir), outputDir: dir });
    assert.equal(record.state, "finished");
    assert.deepEqual(record.summary, counts);
    if (failure) {
      assert.equal(reply.error.code, "batch_incomplete");
      assert.partialDeepStrictEqual(reply.firstFailure, { path: failure.input, reason: failure.reason });
    }
    const files = await published(plan, dir, sources, record, blocked);
    assert.equal(Object.keys(files).length, counts.succeeded);
    reconcile(record.items, files, previous, failure, plan.tool);
    if (surface === "cli") reconcile(reply.items, files, previous, failure, plan.tool);
    await save(join(root, surface + "-" + stage + ".json"), { reply, record, files });
    previous = files;
    return counts;
  }

  const resumed = await finish("resumed", { input: bad, reason: "corrupt_input" });
  const repaired = await make(badId);
  await writeFile(bad, repaired);
  sources.get(bad).sha256 = hash(repaired);
  const retried = await finish("retried");

  // Put unrelated bytes in a known output slot and require an explicit conflict.
  const input = [...sources.keys()][1];
  const original = previous[input];
  delete previous[input];
  await rename(original.path, join(root, surface + "-original.png"));
  await writeFile(original.path, "keep this file", { flag: "wx" });
  const sentinel = await fingerprint(original.path);
  const collision = await finish("collision", { input, reason: "output_conflict" }, original.path);
  const after = await fingerprint(original.path);
  assert.deepEqual(after, sentinel);
  await save(join(root, surface + "-protected.json"), { original, sentinel, after });
  await rename(original.path, join(root, surface + "-sentinel"));
  const restored = await finish("restored");
  assert.equal(previous[input].sha256, original.sha256);
  for (const [path, source] of sources) assert.equal(hash(await readFile(path)), source.sha256);
  const temporaryFiles = (await readdir(dir)).filter(name => name.endsWith(".tmp")).length;
  return { interrupted, resumed, retried, collision, restored, temporaryFiles };
}

if (isMain(import.meta)) {
  const { out, inference } = readArgs(null, import.meta, { out: { type: "string" }, inference: { type: "boolean" } });
  const plan = inference ? upscales : cutouts;
  if (!out) refuse("Provide --out.", import.meta);
  const root = await mkdtemp(join(await realpath(out), "batch-"));
  console.error(root);
  const env = { ...process.env, TOOLDRAWER_DIAGNOSTICS: "audit", TOOLDRAWER_QA_RUN: newQaRun() };
  const report = { run: env.TOOLDRAWER_QA_RUN, node: process.version, tool: plan.tool };
  report.cli = await exercise(root, "cli", plan, cli.bind(null, env));
  const { Client } = require("@modelcontextprotocol/sdk/client/index.js");
  const { StdioClientTransport } = require("@modelcontextprotocol/sdk/client/stdio.js");
  const client = new Client({ name: "batch-proof", version: "1.0.0" });
  try {
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [bin, "mcp"], env }));
    report.mcp = await exercise(root, "mcp", plan, mcp.bind(null, client));
  } finally {
    await client.close();
  }
  await save(join(root, "report.json"), report);
  console.log(JSON.stringify(report, null, 2));
}
