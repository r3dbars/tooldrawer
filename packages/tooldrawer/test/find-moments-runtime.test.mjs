import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { constants, existsSync } from "node:fs";
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { measure } from "../src/core/diagnostics.mjs";
import { hashFile } from "../src/core/io.mjs";
import { RUNTIMES } from "../src/core/model-identity.mjs";
import { findCachedOrigin } from "../src/core/origin-assets.mjs";
import { findMoments, findMomentsModels } from "../src/tools/find-moments.mjs";
import { indexCachePath } from "../src/tools/find-moments-media.mjs";

test("a warm server reports the TinyCLIP engine that actually ran for each request", async t => {
  const inputPath = fileURLToPath(new URL("../../../public/examples/story.mp4", import.meta.url));
  if (!existsSync(inputPath) || spawnSync("ffmpeg", ["-version"]).status !== 0) return t.skip("needs the example video and ffmpeg");
  const dir = await mkdtemp(join(tmpdir(), "td-moments-engine-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const models = await findMomentsModels();
  for (const pin of models) {
    const asset = await findCachedOrigin("find-moments", pin);
    if (!asset) return t.skip("needs cached TinyCLIP");
    await copyFile(asset.path, join(dir, pin.sha256 + ".bin"), constants.COPYFILE_FICLONE);
  }
  const old = process.env;
  process.env = { ...old, TOOLDRAWER_CACHE_DIR: dir, QA_MODEL_DIR: dir, TOOLDRAWER_DIAGNOSTICS: "audit", DO_NOT_TRACK: "" };
  t.after(() => { process.env = old; });
  const reports = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(url, "https://tooldrawer.app/api/local-events");
    assert.equal(new Headers(init.headers).get("x-tooldrawer-probe"), "audit");
    reports.push(JSON.parse(init.body));
    return new Response(null, { status: 204 });
  });
  const run = options => measure("find-moments", "0.12.0", "t3", false, () => findMoments({ inputPath, fps: 1, ...options }));
  const fresh = await run({ highlights: true });
  assert.ok(fresh.moments.length && !fresh.indexCached);
  const { sha256: videoSha256 } = await hashFile(inputPath);
  const key = { filePath: inputPath, videoSha256, fps: 1, startSec: 0, endSec: null,
    modelSha256: models.find(pin => pin.file.endsWith(".onnx")).sha256 };
  // Chrome is optional. Use the index that was really written as an independent check.
  const browser = existsSync(indexCachePath({ ...key, engine: "browser" }));
  assert.equal(existsSync(indexCachePath(key)), !browser);
  assert.equal((await run({ highlights: true })).indexCached, true);
  assert.equal((await run({ query: "a radio" })).indexCached, true);
  process.env.TOOLDRAWER_CHROME_PATH = join(dir, "no-chrome");
  assert.equal((await run({ highlights: true, noIndexCache: true })).indexCached, false);
  assert.deepEqual(reports.map(r => r.runtime), [
    browser ? RUNTIMES.videoChecks : RUNTIMES.onnx, undefined, RUNTIMES.onnx, RUNTIMES.onnx,
  ]);
  assert.ok(reports.every(r => r.ok && r.surface === "stdio" && r.model_variant === "q8" && r.model_rev === reports[0].model_rev));
  assert.doesNotMatch(JSON.stringify(reports), /a radio|story\.mp4|https?:/);
});
