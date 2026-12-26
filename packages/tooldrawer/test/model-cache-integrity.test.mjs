// Failure injection for the local model cache: stale locks, truncated and
// hash-mismatched files, atomic temp writes, and cache-directory creation.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { access, mkdir, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { constants } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import manifest from "../src/shared/model-files.json" with { type: "json" };
import { fetchAsset, saveModel } from "../src/core/assets.mjs";
import { ensureCacheDir, getCacheDir, isInsideDir, sweepCacheDebris } from "../src/core/cache-dir.mjs";
import { atomicWriteFile, sha256 } from "../src/core/io.mjs";
import { MODEL_LOCK, withModelLock } from "../src/core/model-lock.mjs";
import { fetchOriginModel, originCacheDir, originCacheStatus } from "../src/core/origin-assets.mjs";

async function sandbox(t) {
  const dir = await mkdtemp(join(tmpdir(), "td-cache-integrity-"));
  const previous = {
    cache: process.env.TOOLDRAWER_CACHE_DIR,
    qa: process.env.QA_MODEL_DIR,
  };
  process.env.TOOLDRAWER_CACHE_DIR = dir;
  process.env.QA_MODEL_DIR = join(dir, "qa-none");
  t.after(async () => {
    if (previous.cache === undefined) delete process.env.TOOLDRAWER_CACHE_DIR;
    else process.env.TOOLDRAWER_CACHE_DIR = previous.cache;
    if (previous.qa === undefined) delete process.env.QA_MODEL_DIR;
    else process.env.QA_MODEL_DIR = previous.qa;
    await rm(dir, { recursive: true, force: true });
  });
  return dir;
}

function deadPid() {
  for (const pid of [2 ** 22 - 1, 999_999_999, 2 ** 21]) {
    try {
      process.kill(pid, 0);
    } catch (error) {
      if (error.code === "ESRCH") return pid;
    }
  }
  throw new Error("could not find a dead pid");
}

function originModel(body) {
  const digest = sha256(body);
  const url = "https://huggingface.co/example/fixture-origin/resolve/0123abc/weights.bin";
  return {
    key: "fixture-origin",
    file: "weights.bin",
    name: "fixture-origin/weights.bin",
    url,
    bytes: body.length,
    sha256: digest,
    parts: [createHash("sha256").update(body).digest("base64")],
    targets: [{ kind: "origin", url, gzip: false }],
  };
}

test("a lock whose pid is gone on this host is stolen after two missed heartbeats", async t => {
  const dir = await sandbox(t);
  const lock = join(dir, ".download-demo.lock");
  await writeFile(lock, JSON.stringify({ pid: deadPid(), host: hostname() }));
  await utimes(lock, new Date(), new Date(Date.now() - MODEL_LOCK.GONE_MS - 50));
  const start = Date.now();
  assert.equal(await withModelLock(dir, "demo", undefined, () => "ok"), "ok");
  assert.ok(Date.now() - start < 1000);
  assert.deepEqual(await readdir(dir), []);
});

test("a live lock on this host is left alone until it expires", async t => {
  const dir = await sandbox(t);
  const lock = join(dir, ".download-demo.lock");
  await writeFile(lock, JSON.stringify({ pid: process.pid, host: hostname() }));
  let waits = 0;
  await assert.rejects(
    withModelLock(dir, "demo", AbortSignal.timeout(250), () => assert.fail(), () => waits++),
    error => ["AbortError", "TimeoutError"].includes(error.name),
  );
  assert.equal(waits, 1);
  assert.match(await readFile(lock, "utf8"), new RegExp(String(process.pid)));
});

test("an empty lock with an expired mtime is stolen", async t => {
  const dir = await sandbox(t);
  const lock = join(dir, ".download-demo.lock");
  await writeFile(lock, "");
  await utimes(lock, new Date(0), new Date(0));
  assert.equal(await withModelLock(dir, "demo", undefined, () => "ok"), "ok");
  assert.deepEqual(await readdir(dir), []);
});

test("waiters run one at a time under the same digest", async t => {
  const dir = await sandbox(t);
  let inside = 0, peak = 0, waits = 0;
  const run = () => withModelLock(dir, "demo", undefined, async () => {
    inside++;
    peak = Math.max(peak, inside);
    await delay(40);
    inside--;
    return "ok";
  }, () => waits++);
  assert.deepEqual(await Promise.all([run(), run(), run()]), ["ok", "ok", "ok"]);
  assert.equal(peak, 1);
  assert.ok(waits >= 1);
});

test("a truncated cached file is deleted and fetched again", async t => {
  await sandbox(t);
  const body = Buffer.from("verified-cache-bytes");
  const digest = sha256(body);
  manifest.fixture = { files: { weights: { bytes: body.length, sha256: digest } } };
  t.after(() => { delete manifest.fixture; });
  const mock = t.mock.method(globalThis, "fetch", async () => new Response(body));
  const first = await fetchAsset("fixture", "weights");
  assert.equal(first.cached, false);
  await writeFile(first.path, body.subarray(0, 3));
  const second = await fetchAsset("fixture", "weights");
  assert.equal(second.cached, false);
  assert.deepEqual(second.bytes, body);
  assert.deepEqual(await readFile(first.path), body);
  assert.equal(mock.mock.callCount(), 2);
});

test("a same-size hash mismatch is deleted and fetched again", async t => {
  await sandbox(t);
  const body = Buffer.from("hash-checked-weights");
  const digest = sha256(body);
  manifest.fixture = { files: { weights: { bytes: body.length, sha256: digest } } };
  t.after(() => { delete manifest.fixture; });
  const mock = t.mock.method(globalThis, "fetch", async () => new Response(body));
  const first = await fetchAsset("fixture", "weights");
  await writeFile(first.path, Buffer.alloc(body.length, 7));
  const second = await fetchAsset("fixture", "weights");
  assert.equal(second.cached, false);
  assert.deepEqual(second.bytes, body);
  assert.deepEqual(await readFile(first.path), body);
  assert.equal(mock.mock.callCount(), 2);
});

test("atomic write verifies SHA-256 before rename and removes the temp file on mismatch", async t => {
  const dir = await sandbox(t);
  const target = join(dir, "x.bin");
  await assert.rejects(
    atomicWriteFile(target, Buffer.from("hello"), { digest: "0".repeat(64) }),
    { code: "hash_mismatch" },
  );
  assert.deepEqual(await readdir(dir), []);
  const digest = sha256("hello");
  assert.equal(await atomicWriteFile(target, Buffer.from("hello"), { digest, sync: true }), target);
  assert.equal(await readFile(target, "utf8"), "hello");
});

test("an aborted atomic write leaves no temp or target file", async t => {
  const dir = await sandbox(t);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    atomicWriteFile(join(dir, "x.bin"), Buffer.from("hello"), { signal: controller.signal, digest: sha256("hello") }),
    { name: "AbortError" },
  );
  assert.deepEqual(await readdir(dir), []);
});

test("saveModel refuses to publish bytes that do not match the digest", async t => {
  const dir = await sandbox(t);
  t.mock.method(process.stderr, "write", () => true);
  assert.equal(await saveModel(dir, "0".repeat(64), Buffer.from("hello")), null);
  assert.equal((await readdir(dir)).filter(name => name.endsWith(".bin") || name.endsWith(".tmp")).length, 0);
});

test("a new partial download survives a sweep started just before its write", async t => {
  const dir = await sandbox(t);
  const part = join(dir, ".download-" + "a".repeat(64) + ".part");
  await writeFile(part, "resume");
  const now = (await stat(part)).mtimeMs - 0.5;
  await sweepCacheDebris(dir, { now });
  assert.equal(await readFile(part, "utf8"), "resume");
  await sweepCacheDebris(dir, { now, abandonedMs: 0 });
  await assert.rejects(stat(part), { code: "ENOENT" });
});

test("abandoned temp files are swept and in-flight temps for this process are kept", async t => {
  const dir = await sandbox(t);
  const leftover = join(dir, `.weights.bin.1.${randomUUID()}.tmp`);
  const live = join(dir, `.weights.bin.${process.pid}.${randomUUID()}.tmp`);
  await writeFile(leftover, "old");
  await writeFile(live, "in-flight");
  await utimes(leftover, new Date(0), new Date(0));
  await utimes(live, new Date(0), new Date(0));
  await sweepCacheDebris(dir);
  await assert.rejects(stat(leftover), { code: "ENOENT" });
  assert.equal(await readFile(live, "utf8"), "in-flight");
});

test("a missing nested TOOLDRAWER_CACHE_DIR is created with cache permissions", async t => {
  const dir = await sandbox(t);
  const nested = join(dir, "nested", "cache");
  process.env.TOOLDRAWER_CACHE_DIR = nested;
  assert.equal(getCacheDir(), resolve(nested));
  assert.equal(await ensureCacheDir(), resolve(nested));
  assert.ok((await stat(nested)).isDirectory());
  await access(nested, constants.W_OK | constants.X_OK | constants.R_OK);
  assert.equal((await stat(nested)).mode & 0o700, 0o700);
  const body = Buffer.from("nested-cache-weights");
  const digest = sha256(body);
  manifest.fixture = { files: { weights: { bytes: body.length, sha256: digest } } };
  t.after(() => { delete manifest.fixture; });
  t.mock.method(globalThis, "fetch", async () => new Response(body));
  const asset = await fetchAsset("fixture", "weights");
  assert.equal(asset.path, join(nested, `${digest}.bin`));
  assert.deepEqual(await readFile(asset.path), body);
});

test("ensureCacheDir names a path that is a file as not a folder", async t => {
  const dir = await sandbox(t);
  const file = join(dir, "not-a-folder");
  await writeFile(file, "nope");
  await assert.rejects(ensureCacheDir(file), { code: "ENOTDIR" });
});

test("isInsideDir does not treat a sibling prefix as the cache", () => {
  const cache = "/tmp/td-cache";
  assert.equal(isInsideDir(cache, join(cache, "abc.bin")), true);
  assert.equal(isInsideDir(cache, "/tmp/td-cache-evil/abc.bin"), false);
  assert.equal(isInsideDir(cache, "/tmp/other/abc.bin"), false);
});

test("a truncated origin-cache file is removed, reported missing, then fetched", async t => {
  await sandbox(t);
  const body = Buffer.from("origin-verified-weights");
  const model = originModel(body);
  const folder = "integrity";
  const cached = join(originCacheDir(folder), `${model.sha256}.bin`);
  await mkdir(originCacheDir(folder), { recursive: true });
  await writeFile(cached, body.subarray(0, 4));
  const pins = { "fixture-origin": { revision: "0123abc", repo: "example/fixture-origin", files: {
    "weights.bin": { bytes: model.bytes, sha256: model.sha256, parts: model.parts },
  } } };
  const before = await originCacheStatus(folder, pins);
  assert.equal(before.files[0].cached, false);
  assert.ok(await stat(cached).then(() => true, () => false), "status checks do not delete");
  const mock = t.mock.method(globalThis, "fetch", async () => new Response(body));
  const asset = await fetchOriginModel(folder, "Integrity", model);
  assert.equal(asset.cached, false);
  assert.deepEqual(asset.bytes, body);
  assert.deepEqual(await readFile(cached), body);
  assert.equal(mock.mock.callCount(), 1);
  assert.equal((await originCacheStatus(folder, pins)).files[0].cached, true);
});

test("a corrupt origin-cache file of the right size is replaced on fetch", async t => {
  await sandbox(t);
  const body = Buffer.from("origin-hash-checked");
  const model = originModel(body);
  const folder = "integrity";
  const cached = join(originCacheDir(folder), `${model.sha256}.bin`);
  await mkdir(originCacheDir(folder), { recursive: true });
  await writeFile(cached, Buffer.alloc(body.length, 3));
  t.mock.method(globalThis, "fetch", async () => new Response(body));
  const asset = await fetchOriginModel(folder, "Integrity", model);
  assert.equal(asset.cached, false);
  assert.deepEqual(asset.bytes, body);
  assert.deepEqual(await readFile(cached), body);
});
