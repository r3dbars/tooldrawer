import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { expandOriginModels, fetchOriginModel } from "../packages/tooldrawer/src/core/origin-assets.mjs";
import { coverageCache } from "../scripts/qa/telemetry-coverage-cli.mjs";

const script = fileURLToPath(new URL("../scripts/qa/telemetry-coverage-cli.mjs", import.meta.url));

function caches(t) {
  const root = mkdtempSync(join(tmpdir(), "coverage-cache-"));
  const source = join(root, "source"), flat = join(root, "flat"), cache = join(root, "private");
  const saved = process.env;
  t.after(() => {
    process.env = saved;
    rmSync(root, { recursive: true, force: true });
  });
  process.env = { ...saved, QA_MODEL_CACHE: "1", TOOLDRAWER_CACHE_DIR: source, QA_MODEL_DIR: flat };
  return { root, source, flat, cache };
}

const pin = data => ({ bytes: data.length, sha256: createHash("sha256").update(data).digest("hex") });
const pins = { sample: { base: "https://example.com/", files: { graph: pin("graph"), weights: pin("weights") } } };
const [graph, weights] = expandOriginModels(pins);
function put(dir, model, data) {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, model.sha256 + ".bin");
  writeFileSync(file, data);
  return file;
}

test("empty, partial, truncated and same-length damaged caches never satisfy a pin", async t => {
  const { source, flat, cache } = caches(t);
  const check = async () => (await coverageCache("find-moments", cache, pins)).missing;
  assert.deepEqual(await check(), [graph.name, weights.name]);
  put(join(source, "other"), graph, "graph");
  put(flat, weights, "weights");
  assert.deepEqual(await check(), [graph.name], "unrelated subfolders are out of scope");
  put(flat, graph, "grap");
  assert.deepEqual(await check(), [graph.name]);
  const bad = put(join(source, "find-moments"), graph, "Graph");
  assert.deepEqual(await check(), [graph.name]);
  assert.equal(readFileSync(bad, "utf8"), "Graph");
  assert.equal(existsSync(cache), false);
  put(flat, graph, "graph");
  assert.deepEqual(await coverageCache("find-moments", cache, pins), { dir: flat, missing: [] });
  assert.equal(readFileSync(bad, "utf8"), "Graph");
});

test("Reframe can read pins split across its folder, the cache root and a flat QA fallback", async t => {
  const { source, flat, cache } = caches(t);
  const command = "reframe-video";
  const models = { sample: { ...pins.sample, files: { ...pins.sample.files, vad: pin("vad") } } };
  const entries = expandOriginModels(models);
  const nested = join(source, command);
  const original = put(nested, graph, "graph");
  put(source, weights, "weights");
  put(flat, entries[2], "vad");
  writeFileSync(join(source, "report-day-audit"), "untouched");
  const { dir, missing } = await coverageCache(command, cache, models);
  assert.deepEqual(missing, []);
  assert.equal(dir, source, "the largest file stays in place");
  // Check through the child's real model reader, with its private cache.
  process.env.TOOLDRAWER_CACHE_DIR = cache;
  process.env.QA_MODEL_DIR = dir;
  for (const entry of entries) {
    const asset = await fetchOriginModel(command, command, entry, { offline: true });
    assert.equal(asset.bytes.toString(), entry.file);
  }
  assert.equal(readdirSync(cache).length, 2);
  writeFileSync(join(cache, graph.sha256 + ".bin"), "changed");
  assert.equal(readFileSync(original, "utf8"), "graph");
  assert.equal(readFileSync(join(source, "report-day-audit"), "utf8"), "untouched");
});

test("an explicit fallback isolates coverage from a populated dist/qa-models", async t => {
  const { root, cache } = caches(t);
  t.mock.method(process, "cwd", () => root);
  put(join(root, "dist/qa-models"), graph, "graph");
  put(join(root, "dist/qa-models"), weights, "weights");
  assert.deepEqual((await coverageCache("remove-music", cache, pins)).missing, [graph.name, weights.name]);
  delete process.env.QA_MODEL_DIR;
  assert.deepEqual((await coverageCache("remove-music", cache, pins)).missing, []);
});

test("empty or duplicate selectors and malformed run IDs fail before writing any results", t => {
  const { root } = caches(t);
  for (const [tools, expected, run = "abcdefghij"] of [
    [" , ", /Empty CLI command/],
    ["find-moments,", /Empty CLI command/],
    ["find-moments, find-moments", /Duplicate CLI command/],
    ["identify-speakers", /Invalid QA run id/, "bad"],
  ]) {
    const result = spawnSync(process.execPath, [script, "--tools", tools],
      { cwd: root, env: { ...process.env, QA_RUN: run }, encoding: "utf8", timeout: 10000 });
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, expected);
    assert.deepEqual(readdirSync(root), []);
  }
});

test("the coverage launcher respects Do Not Track even for its local audit capture", t => {
  const { root } = caches(t);
  const result = spawnSync(process.execPath, [script, "--tools", "clean-audio", "--port", "9401"],
    { cwd: root, env: { ...process.env, DO_NOT_TRACK: "true" }, encoding: "utf8", timeout: 10000 });
  assert.equal(result.status, 1, result.stderr);
  const { cli } = JSON.parse(readFileSync(join(root, "dist/telemetry-coverage/9401/matrix.json")));
  assert.equal(cli["clean-audio"].exit, 0, "the command itself still produced its output");
  assert.equal(cli["clean-audio"].items.reported, "missing");
  assert.deepEqual(cli["clean-audio"].fields, []);
});

test("missing real TinyCLIP and SCNet pins fail the run and identify both gaps without a report", t => {
  const { root } = caches(t);
  const result = spawnSync(process.execPath, [script, "--tools", "find-moments,remove-music", "--port", "9401"],
    { cwd: root, env: { ...process.env }, encoding: "utf8", timeout: 10000 });
  assert.equal(result.status, 1, result.stderr);
  const { cli, summary } = JSON.parse(readFileSync(join(root, "dist/telemetry-coverage/9401/matrix.json")));
  assert.equal(summary.cli.complete, 0);
  for (const [tool, pattern] of [["find-moments", /TinyCLIP.*tokenizer/], ["remove-music", /scnet\.onnx/]]) {
    assert.equal(cli[tool].exit, null);
    assert.equal(cli[tool].items.reported, "missing");
    assert.match(cli[tool].detail.reported.join(" "), pattern);
    assert.ok(result.stdout.includes("cache prepare " + tool));
  }
});

test("a pin removed after coverage preflight cannot trigger an external fetch", async t => {
  const { root, flat, cache } = caches(t);
  const file = put(flat, graph, "graph");
  put(flat, weights, "weights");
  const { dir, missing } = await coverageCache("find-moments", cache, pins);
  assert.deepEqual(missing, []);
  unlinkSync(file);
  process.env.QA_MODEL_DIR = dir;
  process.env.TOOLDRAWER_CACHE_DIR = cache;
  process.env.TD_COVERAGE_CAPTURE = join(root, "capture");
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => { calls.push([url, init]); return new Response(); });
  await import("../scripts/qa/capture-local-events.mjs");
  await assert.rejects(fetchOriginModel("find-moments", "Find Video Moments", graph, { waits: [] }), { code: "network_error" });
  assert.deepEqual(calls, []);
  await fetch("http://127.0.0.1:9000/");
  assert.deepEqual(calls, [["http://127.0.0.1:9000/", { redirect: "error" }]]);
  delete process.env.QA_MODEL_CACHE;
  await fetch(graph.url);
  assert.equal(calls.at(-1)[0], graph.url);
});
