import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { promisify } from "node:util";
import manifest from "../src/shared/model-files.json" with { type: "json" };
import { clearCache, fetchAsset, listCache } from "../src/core/assets.mjs";
import { sha256 } from "../src/core/io.mjs";
import { prepareCache } from "../src/core/prepare.mjs";
import { withModelLock } from "../src/core/model-lock.mjs";
import { speakToBuffer, voiceSessionCache } from "../src/tools/speak.mjs";

async function sandbox(t) {
  const dir = await mkdtemp(join(tmpdir(), "td-models-"));
  const previous = process.env.TOOLDRAWER_CACHE_DIR;
  process.env.TOOLDRAWER_CACHE_DIR = dir;
  t.after(async () => {
    if (previous === undefined) delete process.env.TOOLDRAWER_CACHE_DIR;
    else process.env.TOOLDRAWER_CACHE_DIR = previous;
    await rm(dir, { recursive: true, force: true });
  });
  return dir;
}

test("parallel calls download once, reject corrupt bytes offline and repair them online", async t => {
  const dir = await sandbox(t);
  const body = Buffer.from("synthetic model");
  const digest = sha256(body);
  manifest.fixture = { files: { weights: { bytes: body.length, sha256: digest } } };
  t.after(() => { delete manifest.fixture; });
  const mock = t.mock.method(globalThis, "fetch", async () => {
    await delay(40);
    return new Response(body);
  });
  const load = (offline = false) => fetchAsset("fixture", "weights", { offline });
  const results = await Promise.all(Array.from({ length: 4 }, () => load()));
  assert.equal(mock.mock.callCount(), 1);
  assert.equal(results.filter(r => r.cached).length, 3);
  for (const r of results) assert.deepEqual(r.bytes, body);
  await writeFile(results[0].path, Buffer.alloc(body.length));
  await assert.rejects(load(true), /offline/);
  assert.equal(mock.mock.callCount(), 1);
  assert.deepEqual((await load()).bytes, body);
  const other = join(dir, "important.txt");
  await writeFile(other, "keep");
  assert.equal((await listCache()).fileCount, 1);
  assert.equal((await clearCache()).removedFiles, 1);
  assert.equal(await readFile(other, "utf8"), "keep");
});

test("offline, every tool names the command that fetches its own model", async t => {
  await sandbox(t);
  const previous = process.env.QA_MODEL_DIR;
  process.env.QA_MODEL_DIR = join(process.env.TOOLDRAWER_CACHE_DIR, "none");
  t.after(() => { if (previous === undefined) delete process.env.QA_MODEL_DIR; else process.env.QA_MODEL_DIR = previous; });
  for (const tool of ["transcribe", "upscale", "find-moments", "identify-speakers", "remove-music", "edit-video", "reframe-video"]) {
    await assert.rejects(prepareCache(tool, { offline: true }), (error) => {
      assert.equal(error.message, "This tool's model is not on this computer yet, and offline mode is on.", tool);
      assert.ok(error.hint.startsWith(`While online, run \`tooldrawer cache prepare ${tool}\`, then try again offline.`), error.hint);
      return true;
    });
  }
});

test("three independent stdio processes share one verified download", async t => {
  const dir = await sandbox(t);
  const source = `
    import { appendFile } from "node:fs/promises";
    import manifest from "${new URL("../src/shared/model-files.json", import.meta.url)}" with { type: "json" };
    import { fetchAsset } from "${new URL("../src/core/assets.mjs", import.meta.url)}";
    manifest.fixture = { files: { weights: { bytes: 4, sha256: "${sha256('demo')}" } } };
    globalThis.fetch = async () => {
      await appendFile("calls", "1");
      await new Promise(resolve => setTimeout(resolve, 300));
      return new Response("demo");
    };
    console.log((await fetchAsset("fixture", "weights")).bytes.toString());
  `;
  const outputs = await Promise.all(Array.from({ length: 3 }, () =>
    promisify(execFile)(process.execPath, ["--input-type=module", "-e", source], { cwd: dir })));
  assert.ok(outputs.every(r => r.stdout.trim() === "demo"));
  assert.equal(await readFile(join(dir, "calls"), "utf8"), "1");
});

test("a cancelled waiter does not interrupt the owner and abandoned locks recover", async t => {
  const dir = await sandbox(t);
  await withModelLock(dir, "demo", undefined, async () => {
    await assert.rejects(withModelLock(dir, "demo", AbortSignal.timeout(30), () => assert.fail()),
      e => ["AbortError", "TimeoutError"].includes(e.name));
    assert.equal((await readdir(dir)).length, 1);
  });
  const stale = join(dir, ".download-demo.lock");
  await writeFile(stale, "");
  await utimes(stale, new Date(0), new Date(0));
  await assert.rejects(withModelLock(dir, "demo", undefined, () => { throw Error("interrupted"); }), /interrupted/);
  assert.deepEqual(await readdir(dir), []);
});

test("offline preparation validates requests before starting downloads", async t => {
  await sandbox(t);
  const mock = t.mock.method(globalThis, "fetch", () => assert.fail());
  assert.deepEqual((await prepareCache("clean-audio")).hashes, []);
  await assert.rejects(prepareCache("youtube"), /Choose/);
  await assert.rejects(prepareCache("ocr", { voice: "heart" }), /voice/);
  assert.equal(mock.mock.callCount(), 0);
});

test("an offline miss suggests a command that prepares the requested tool, voice and weights", async t => {
  const dir = await sandbox(t);
  const prev = process.env.QA_MODEL_DIR;
  process.env.QA_MODEL_DIR = dir;
  t.after(() => {
    if (prev === undefined) delete process.env.QA_MODEL_DIR;
    else process.env.QA_MODEL_DIR = prev;
  });
  const mock = t.mock.method(globalThis, "fetch", () => assert.fail("offline"));
  const empty = { code: "network_error", errCode: "offline" };
  await Promise.all(["Bella", "Nova"].map(voice => assert.rejects(
    speakToBuffer({ text: "One blue train.", offline: true, voice }),
    { ...empty, hint: new RegExp("tooldrawer cache prepare speak --voice af_" + voice.toLowerCase() + "`") },
  )));
  await assert.rejects(prepareCache("speak", { offline: true, voice: "Bella", compact: false }),
    { ...empty, hint: /tooldrawer cache prepare speak --voice af_bella --no-compact`/ });
  await assert.rejects(prepareCache("cutout", { offline: true }),
    { ...empty, hint: /tooldrawer cache prepare cutout`.*closed outline.*--solid-background/ });
  for (const tool of ["transcribe", "upscale"]) {
    await assert.rejects(prepareCache(tool, { offline: true }), { ...empty, hint: new RegExp("tooldrawer cache prepare " + tool + "`") });
  }
  for (const tool of ["find-moments", "identify-speakers", "remove-music", "all"]) {
    await assert.rejects(prepareCache(tool, { offline: true }), empty);
  }
  assert.equal(mock.mock.callCount(), 0);
});

test("strict speech cannot reuse a compact session and another caller's abort is isolated", async () => {
  let count = 0;
  const session = voiceSessionCache(async ({ compact, signal }) => {
    count++;
    await delay(20, undefined, { signal });
    return { session: compact ? "small" : "standard", initialCached: false };
  });
  const compact = { compact: true };
  assert.equal((await session(compact)).session, "small");
  assert.equal((await session(compact)).cachedModel, true);
  assert.equal((await session(compact)).warmSession, true);
  assert.equal(count, 1);
  assert.equal((await session({ compact: false })).session, "standard");
  assert.equal(count, 2);
  assert.equal((await session(compact)).session, "small");
  assert.equal(count, 2);
  assert.deepEqual(session.inspect().map((slot) => slot.compact).sort(), [false, true]);

  let loads = 0;
  const loading = voiceSessionCache(async ({ compact, signal }) => {
    loads++;
    await delay(40, undefined, { signal });
    return { session: compact ? "small" : "standard", initialCached: false };
  });
  const controller = new AbortController();
  const first = loading({ ...compact, signal: controller.signal });
  const second = loading(compact);
  controller.abort();
  await assert.rejects(first, { name: "AbortError" });
  assert.equal((await second).session, "small");
  assert.equal(loads, 1);
  assert.equal((await loading(compact)).warmSession, true);
});
