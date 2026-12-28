import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, readlink, rm, stat, symlink, writeFile } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import sharp from "sharp";
import { BATCH } from "../src/catalog.mjs";
import { modelFor, PREPARE_TARGETS } from "../src/core/assets.mjs";
import { planBatch } from "../src/core/batch-plan.mjs";
import { sha256 } from "../src/core/io.mjs";
import { inspectModels } from "../src/core/prepare.mjs";
import manifest from "../src/shared/model-files.json" with { type: "json" };

const validate = new AjvJsonSchemaValidator().getValidator(BATCH.jsonSchema.output);
const bin = fileURLToPath(new URL("../bin/tooldrawer.mjs", import.meta.url));
const permission = Number(process.versions.node.split(".")[0]) >= 24 ? "--permission" : "--experimental-permission";
// Record even a swallowed best-effort diagnostic. Deny writes and subprocesses
// independently of the snapshots so creating and removing a probe also fails.
const denyFetch = `globalThis.fetch = async () => {
  process.stderr.write("PREVIEW_FETCH_ATTEMPT\\n");
  throw Error("Offline preview");
};`;
const readOnly = [permission, "--allow-fs-read=*", "--import=data:text/javascript," + encodeURIComponent(denyFetch)];
const audit = dir => ({
  TOOLDRAWER_DIAGNOSTICS: "audit", TOOLDRAWER_QA_RUN: randomBytes(5).toString("hex"),
  TOOLDRAWER_CACHE_DIR: join(dir, "cache"), QA_MODEL_DIR: join(dir, "cache"),
});

async function snapshot(dir) {
  return Promise.all((await readdir(dir, { recursive: true })).sort().map(async name => {
    const path = join(dir, name), info = await stat(path);
    return [name, info.mtimeMs, info.isFile() && await readFile(path)];
  }));
}

async function connectPreview(t, client, env) {
  const transport = new StdioClientTransport({ command: process.execPath, args: [...readOnly, bin, "mcp"], env, stderr: "pipe" });
  let stderr = "";
  transport.stderr.on("data", chunk => { stderr += chunk; });
  t.after(() => assert.doesNotMatch(stderr, /PREVIEW_FETCH_ATTEMPT|td-privacy-|td-preview-|hidden-script|hidden-output/));
  await client.connect(transport);
}

test("an interrupted compact cache file still counts toward a speech batch download", async t => {
  const dir = await mkdtemp(join(tmpdir(), "td-preview-cache-"));
  const { TOOLDRAWER_CACHE_DIR, QA_MODEL_DIR } = process.env;
  const original = PREPARE_TARGETS.speak;
  const decoded = Buffer.from("complete synthetic model"), voice = Buffer.from("synthetic preset");
  const compact = { decoded: sha256(decoded), bytes: 13 };
  manifest.previewFixture = { files: {
    "model.bin": { bytes: 20, sha256: sha256("uncompressed fixture"), compact },
    "voices/af_heart.bin": { bytes: voice.length, sha256: sha256(voice) },
  } };
  PREPARE_TARGETS.speak = ["previewFixture", "model.bin"];
  process.env.TOOLDRAWER_CACHE_DIR = process.env.QA_MODEL_DIR = dir;
  t.after(async () => {
    PREPARE_TARGETS.speak = original;
    delete manifest.previewFixture;
    for (const [key, value] of Object.entries({ TOOLDRAWER_CACHE_DIR, QA_MODEL_DIR })) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(dir, { recursive: true, force: true });
  });
  await writeFile(join(dir, sha256(voice) + ".bin"), voice);
  const file = join(dir, compact.decoded + ".bin");
  for (const bytes of [Buffer.alloc(0), decoded.subarray(0, 4), Buffer.alloc(decoded.length), decoded]) {
    await writeFile(file, bytes);
    const before = await snapshot(dir);
    const plan = await inspectModels([{ tool: "speak", voice: "af_heart" }]);
    assert.equal(plan.estimatedDownloadBytes, bytes === decoded ? 0 : compact.bytes);
    assert.deepEqual(await snapshot(dir), before);
  }
});

test("offline preview matches real cutouts, collisions, exclusions, retries and stdio", async t => {
  const dir = await mkdtemp(join(tmpdir(), "td-preview-"));
  const input = join(dir, "in"), outputDir = join(dir, "out"), unsupported = join(dir, "note.txt");
  const client = new Client({ name: "batch-preview-test", version: "1.0.0" });
  t.after(async () => {
    await client.close();
    await rm(dir, { recursive: true, force: true });
  });
  await mkdir(join(input, "nested"), { recursive: true });
  await writeFile(join(input, "notes.md"), "ignored");
  await writeFile(unsupported, "unsupported");
  const png = await sharp({ create: { width: 64, height: 64, channels: 3, background: "white" } })
    .composite([{ input: { create: { width: 32, height: 32, channels: 3, background: "red" } } }]).png().toBuffer();
  const first = join(input, "a.png"), second = join(input, "b.png");
  await writeFile(first, png);
  await writeFile(second, png);
  const inputs = [input, first, unsupported];
  const cli = async (steps, flags, dry = true) => {
    const before = dry && await snapshot(dir);
    const args = [...(dry ? readOnly : []), bin, "batch", ...inputs,
      "--steps", steps, "-o", outputDir, ...flags, dry ? "--dry-run" : "--offline", "--json"];
    const result = await promisify(execFile)(process.execPath, args, { env: { ...process.env, ...audit(dir) } })
      .catch(err => { if (dry || err.code !== 5) throw err; return err; });
    if (dry) {
      assert.deepEqual(await snapshot(dir), before);
      assert.doesNotMatch(result.stdout + result.stderr, /PREVIEW_FETCH_ATTEMPT|td-preview-|a\.png|b\.png|note\.txt/);
    }
    const body = JSON.parse(result.stdout);
    assert.equal(validate(body).errorMessage, undefined);
    return body;
  };
  const preview = () => cli("cutout", ["--solid-background"]);
  const run = () => cli("cutout", ["--solid-background"], false);
  const plan = await preview();
  assert.deepEqual([plan.total, plan.wouldRun, plan.unsupported, plan.estimatedDownloadBytes], [3, 2, 1, 0]);
  assert.deepEqual(plan.omitted, { files: 1, folders: 1 });
  assert.equal(plan.manifestPath, undefined);
  assert.equal(plan.outputDir, undefined);
  assert.equal(plan.readiness.status, "ready");
  assert.ok(validate({ ...plan, outputDir }).errorMessage);
  assert.ok(validate({ ...plan, items: [{ index: 1, reason: "would_run", inputPath: first }] }).errorMessage);
  assert.deepEqual(plan.readiness.tools.map(t => [t.tool, t.models]), [["cutout", "bundled"]]);
  const [key, name] = PREPARE_TARGETS.upscale;
  const estimate = await cli("cutout,upscale,upscale", ["--solid-background"]);
  assert.equal(estimate.readiness.status, "needs-model-download");
  assert.deepEqual(estimate.readiness.tools.map(t => [t.tool, t.status]),
    [["cutout", "ready"], ["upscale", "needs-model-download"]]);
  assert.equal(estimate.estimatedDownloadBytes, modelFor(key).files[name].bytes);
  await mkdir(join(dir, "cache"));
  const pin = modelFor(key).files[name], cached = join(dir, "cache", pin.sha256 + ".bin");
  for (const data of [Buffer.from("truncated"), Buffer.alloc(pin.bytes)]) {
    await writeFile(cached, data);
    const damaged = await cli("cutout,upscale", ["--solid-background"]);
    assert.equal(damaged.estimatedDownloadBytes, pin.bytes);
    assert.equal(damaged.readiness.status, "unavailable");
    assert.deepEqual(damaged.readiness.tools.map(t => t.status), ["ready", "unavailable"]);
    assert.equal(damaged.readiness.tools[1].models, "corrupt");
    assert.match(damaged.readiness.tools[1].fix, /cache prepare upscale/);
    assert.deepEqual(await readFile(cached), data);
  }
  await rm(cached);
  await mkdir(outputDir);
  const paths = await planBatch({ inputs, outputDir, steps: ["cutout"], solidBackground: true });
  const collision = paths[0].steps[0].outputPath;
  await writeFile(collision, "keep");
  const blocked = await preview();
  assert.equal(blocked.collisions, 1);
  assert.deepEqual(blocked.items[0], { index: 1, reason: "output_conflict", conflictStep: 1 });
  const stopped = await cli("cutout", ["--solid-background", "--fail-fast"]);
  assert.deepEqual([stopped.blocked, stopped.pending, stopped.wouldRun], [1, 2, 0]);
  assert.deepEqual(stopped.readiness.tools, []);
  assert.equal(stopped.readiness.status, "no-work");
  const result = await run();
  assert.deepEqual(result.items.map(item => item.reason), ["output_conflict", "ok", "unsupported_type"]);
  assert.deepEqual([result.succeeded, result.failed, result.omitted], [blocked.wouldRun, blocked.blocked, blocked.omitted]);
  assert.equal(await readFile(collision, "utf8"), "keep");
  const path = result.items[1].outputs[0].path;
  assert.equal(path, paths[1].steps[0].outputPath);
  const pixels = await sharp(path).ensureAlpha().raw().toBuffer();
  assert.equal(pixels[3], 0);
  assert.equal(pixels[(32 * 64 + 32) * 4 + 3], 255);
  const resume = await preview();
  assert.equal(resume.skipped, 1);
  const before = await snapshot(dir);
  await connectPreview(t, client, audit(dir));
  const reply = await client.callTool({ name: "run_batch", arguments: {
    inputs, outputDir, steps: ["cutout"], solidBackground: true, dryRun: true,
  } });
  assert.deepEqual(reply.structuredContent, { tool: "run_batch", ...resume });
  assert.doesNotMatch(JSON.stringify(reply), /td-preview-|a\.png|b\.png|note\.txt|file:\/\//);
  assert.deepEqual(await snapshot(dir), before);
  await writeFile(second, "changed");
  assert.equal((await preview()).items[1].reason, "input_changed");
  await writeFile(second, png);
  await writeFile(path, "damaged");
  assert.equal((await preview()).collisions, 2);
  await rm(collision);
  const retry = await preview();
  const actual = await run();
  assert.deepEqual(actual.items.map(item => item.reason), retry.items.map(item => item.reason === "would_run" ? "ok" : item.reason));
  assert.equal(await readFile(path, "utf8"), "damaged");
});

test("preview errors and invalid options never echo paths, and a busy destination stays untouched", async t => {
  const dir = await mkdtemp(join(tmpdir(), "td-privacy-"));
  const script = join(dir, "hidden-script.txt"), outputDir = join(dir, "hidden-output");
  const client = new Client({ name: "batch-privacy-test", version: "1.0.0" });
  t.after(async () => {
    await client.close();
    await rm(dir, { recursive: true, force: true });
  });
  await mkdir(outputDir);
  await writeFile(script, "A green kite in the wind.");
  const env = audit(dir);
  await connectPreview(t, client, env);
  const privateInfo = /PREVIEW_FETCH_ATTEMPT|td-privacy-|hidden-script|hidden-output|file:\/\/|green kite/;
  const args = { inputs: [script], steps: ["speak"], outputDir, dryRun: true };
  const mcp = async (change = {}) => {
    const reply = await client.callTool({ name: "run_batch", arguments: { ...args, ...change } });
    assert.doesNotMatch(JSON.stringify(reply), privateInfo);
    assert.ok(!reply.content.some(item => item.type === "resource_link"));
    return reply;
  };
  const cli = async (options = []) => {
    const cmd = [...readOnly, bin, "batch", script, "--steps", "speak", "-o", outputDir, "--dry-run", ...options];
    const result = await promisify(execFile)(process.execPath, cmd, { env: { ...process.env, ...env } })
      .catch(err => { assert.equal(err.code, 2); return err; });
    assert.doesNotMatch(result.stdout + result.stderr, privateInfo);
    return options.includes("--json") ? result.stdout : result.stdout + result.stderr;
  };
  const before = await snapshot(dir);
  const plan = (await mcp({ voice: "Emma" })).structuredContent;
  assert.deepEqual(plan.readiness.tools.map(t => t.voice), ["bf_emma"]);
  assert.equal(validate(plan).errorMessage, undefined);
  assert.match(await cli(["--voice", "Emma"]), /speak \(Emma\).*needs a model download/);
  for (const format of ["srt", "vtt", "json"]) {
    const { structuredContent: preview } = await mcp({ steps: ["speak", "transcribe"], format });
    const row = preview.readiness.tools[1];
    assert.equal(row.status, "needs-model-download");
    assert.ok(row.missingBytes > 0);
    assert.equal(row.warnings.includes("script_captions_possible"), format !== "json");
    if (format !== "json") assert.match(row.fix, /try.*offline/i);
  }
  const repeated = await mcp({ steps: ["speak", "transcribe", "speak", "transcribe"], format: "vtt" });
  assert.ok(!repeated.structuredContent.readiness.tools[1].warnings.includes("script_captions_possible"));
  const narration = await cli(["--steps", "speak,transcribe", "--format", "srt"]);
  assert.match(narration, /transcribe.*may need a model download.*script.*offline/i);
  for (const bad of [{ [script]: true }, { voice: script }, { steps: [script] }, { inputs: [outputDir] }]) {
    assert.equal((await mcp(bad)).isError, true);
  }
  for (const option of ["--voice", "--format", "--steps", "--width"]) {
    assert.equal(JSON.parse(await cli([option, script, "--json"])).error.code, "invalid_input");
  }
  assert.deepEqual(await snapshot(dir), before);

  const lock = join(outputDir, ".tooldrawer-batch.lock");
  await writeFile(lock, JSON.stringify({ host: hostname(), pid: process.pid, token: "hidden-output" }));
  const locked = await snapshot(dir);
  assert.match(await cli(), /already running/);
  assert.match((await mcp()).structuredContent.error.message, /already running/);
  assert.deepEqual(await snapshot(dir), locked);
  await rm(lock);
  await writeFile(join(outputDir, "tooldrawer-batch.json"), "hidden-script broken");
  const damaged = await snapshot(dir);
  assert.match(await cli(), /batch record/);
  assert.equal((await mcp()).isError, true);
  assert.deepEqual(await snapshot(dir), damaged);
});

test("previews distinguish missing folders from broken output and cache links", async t => {
  const dir = await mkdtemp(join(tmpdir(), "td-privacy-"));
  const script = join(dir, "hidden-script.txt"), output = join(dir, "hidden-output");
  const link = join(dir, "cache"), target = join(dir, "hidden-target");
  const client = new Client({ name: "batch-folder-test", version: "1" });
  t.after(async () => {
    await client.close();
    await rm(dir, { recursive: true, force: true });
  });
  await writeFile(script, "The blue kite.");
  await symlink(target, link, "dir");
  await connectPreview(t, client, audit(dir));
  const preview = async outputDir => {
    const args = { inputs: [script], outputDir, steps: ["speak"], dryRun: true };
    const reply = await client.callTool({ name: "run_batch", arguments: args });
    assert.doesNotMatch(JSON.stringify(reply), /td-privacy-|hidden-|file:\/\//);
    return reply.structuredContent;
  };
  for (const dest of [script, join(script, "sub"), link, join(link, "sub")]) {
    const { error } = await preview(dest);
    assert.equal(error?.code, "invalid_input");
    assert.match(error.message, /Cannot save in this folder/);
  }
  const broken = await preview(output);
  assert.equal(broken.readiness.status, "unavailable");
  assert.ok(broken.readiness.tools[0].blockers.includes("cache"));
  assert.equal(await readlink(link), target);
  await assert.rejects(stat(target), { code: "ENOENT" });
  await mkdir(target);
  for (const dest of [output, link, join(link, "sub")]) {
    assert.equal((await preview(dest)).readiness.status, "needs-model-download");
  }
  assert.deepEqual(await readdir(target), []);
  await assert.rejects(stat(output), { code: "ENOENT" });
});
