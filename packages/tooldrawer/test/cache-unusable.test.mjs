import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { errorCode } from "../src/core/reasons.mjs";
import { getFallbackCacheDirs } from "../src/core/assets.mjs";
import { localPath } from "../src/core/io.mjs";
import { pathToFileURL } from "node:url";

test("a deleted start folder leaves absolute paths usable and explains how to retry a relative path", t => {
  const full = join(tmpdir(), "memo.wav");
  const url = pathToFileURL(full).href;
  const failure = Object.assign(new Error("uv_cwd"), { code: "ENOENT" });
  t.mock.method(process, "cwd", () => { throw failure; });
  assert.throws(() => localPath("memo.wav"), {
    code: "invalid_input", message: /start folder/, hint: /absolute path/,
  });
  assert.equal(localPath(full), full);
  assert.equal(localPath(url), full);
});

test("a persistent server can still find models after its start folder is removed", (t) => {
  const previous = process.env.QA_MODEL_DIR;
  delete process.env.QA_MODEL_DIR;
  t.after(() => {
    if (previous !== undefined) process.env.QA_MODEL_DIR = previous;
  });
  const failure = Object.assign(new Error("uv_cwd"), { code: "ENOENT" });
  const mock = t.mock.method(process, "cwd", () => { throw failure; });
  assert.ok(Array.isArray(getFallbackCacheDirs()));
  assert.ok(mock.mock.callCount() > 0);
  // An explicitly named absolute fallback never depends on a task directory.
  process.env.QA_MODEL_DIR = tmpdir();
  assert.deepEqual(getFallbackCacheDirs(), [join(tmpdir(), ".")]);
});

test("an explicit QA cache isolates cold starts from a warm checkout", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "td-qa-fallback-"));
  const cwd = process.cwd(), previous = process.env.QA_MODEL_DIR;
  t.after(() => {
    process.chdir(cwd);
    if (previous === undefined) delete process.env.QA_MODEL_DIR;
    else process.env.QA_MODEL_DIR = previous;
    rmSync(dir, { recursive: true, force: true });
  });
  process.chdir(dir);
  const automatic = join(process.cwd(), "dist", "qa-models");
  mkdirSync(automatic, { recursive: true });
  delete process.env.QA_MODEL_DIR;
  assert.ok(getFallbackCacheDirs().includes(automatic));
  process.env.QA_MODEL_DIR = join(dir, "empty");
  assert.deepEqual(getFallbackCacheDirs(), []);
  mkdirSync(process.env.QA_MODEL_DIR);
  assert.deepEqual(getFallbackCacheDirs(), [process.env.QA_MODEL_DIR]);
});

// A cache folder that is really a file must fail with a fixed code, not "unknown", so a run
// report can say the cache, not the network, was the problem.
test("a cache path that is a file fails the lookup with cache_unavailable", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "td-cache-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cache = join(dir, "cache");
  writeFileSync(cache, "not a folder");
  const saved = { cache: process.env.TOOLDRAWER_CACHE_DIR, qa: process.env.QA_MODEL_DIR };
  process.env.TOOLDRAWER_CACHE_DIR = cache;
  process.env.QA_MODEL_DIR = join(dir, "none");
  t.after(() => {
    for (const [k, v] of [["TOOLDRAWER_CACHE_DIR", saved.cache], ["QA_MODEL_DIR", saved.qa]]) v === undefined ? delete process.env[k] : process.env[k] = v;
  });
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw Error("no network in this test"); };
  t.after(() => { globalThis.fetch = realFetch; });
  const { clearCache, fetchAsset, listCache } = await import("../src/core/assets.mjs");
  const err = await fetchAsset("Kokoro-82M-v1.0-ONNX", "onnx/model_quantized.onnx", { allowFallbackCache: false }).then(() => null, e => e);
  assert.ok(err, "the lookup must fail");
  assert.equal(errorCode(err), "cache_unavailable");
  for (const use of [listCache, clearCache]) await assert.rejects(use(), { code: "cache_error", hint: /TOOLDRAWER_CACHE_DIR/ });
});
