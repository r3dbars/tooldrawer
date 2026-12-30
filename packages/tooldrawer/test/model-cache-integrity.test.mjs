// Failure injection for the local model cache: stale locks, truncated and
// hash-mismatched files, atomic temp writes, and cache-directory creation.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { access, chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { constants, renameSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import manifest from "../src/shared/model-files.json" with { type: "json" };
import { fetchAsset, saveModel } from "../src/core/assets.mjs";
import { ensureCacheDir, getCacheDir, isInsideDir, sweepCacheDebris } from "../src/core/cache-dir.mjs";
import { atomicWriteFile, sha256 } from "../src/core/io.mjs";
import { nodeErrorCode } from "../src/core/reasons.mjs";
import { MODEL_LOCK, withModelLock, releaseModelLocks } from "../src/core/model-lock.mjs";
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

test("a dead owner's lock still expires after two missed heartbeats if the clock moved back", async t => {
  const dir = await sandbox(t);
  const lock = join(dir, ".download-demo.lock");
  await writeFile(lock, JSON.stringify({ pid: deadPid(), host: hostname() }));
  const ahead = new Date(Date.now() + 3_600_000);
  await utimes(lock, ahead, ahead);
  const start = performance.now();
  const signal = AbortSignal.timeout(MODEL_LOCK.GONE_MS + 2000);
  assert.equal(await withModelLock(dir, "demo", signal, () => "resumed"), "resumed");
  assert.ok(performance.now() - start >= MODEL_LOCK.GONE_MS);
  assert.deepEqual(await readdir(dir), []);
});

test("another retry can take over while the dead owner's pid is being checked", async t => {
  const dir = await sandbox(t);
  const lock = join(dir, ".download-demo.lock");
  const pid = deadPid();
  await writeFile(lock, JSON.stringify({ pid, host: hostname() }));
  await utimes(lock, new Date(), new Date(Date.now() - MODEL_LOCK.GONE_MS - 50));
  const next = join(dir, "next");
  const owner = JSON.stringify({ pid: process.pid, host: hostname() });
  await writeFile(next, owner);
  const kill = process.kill.bind(process);
  t.mock.method(process, "kill", (target, signal) => {
    if (target === pid) renameSync(next, lock);
    return kill(target, signal);
  });
  const waiter = new AbortController();
  await assert.rejects(withModelLock(dir, "demo", waiter.signal, () => assert.fail(), () => waiter.abort()),
    { name: "AbortError" });
  assert.equal(await readFile(lock, "utf8"), owner);
});

test("exit cleanup leaves a replacement writer’s lock in place", async t => {
  const dir = await sandbox(t), file = join(dir, ".download-demo.lock");
  await withModelLock(dir, "demo", undefined, async () => {
    await rm(file);
    await writeFile(file, "replacement");
    releaseModelLocks();
    assert.equal(await readFile(file, "utf8"), "replacement");
  });
  assert.equal(await readFile(file, "utf8"), "replacement");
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

test("offline lookups report a blocked cache parent only after checking other copies", {
  skip: (process.platform === "win32" || process.getuid?.() === 0) && "needs POSIX folder permissions",
}, async t => {
  const dir = await sandbox(t);
  const parent = join(dir, "private");
  const cache = join(parent, "models");
  process.env.TOOLDRAWER_CACHE_DIR = cache;
  const body = Buffer.from("verified offline weights");
  const model = originModel(body);
  const name = `${model.sha256}.bin`;
  manifest.fixture = { files: { weights: model } };
  t.after(() => { delete manifest.fixture; });
  const fetch = t.mock.method(globalThis, "fetch", () => assert.fail("offline"));
  const loads = [
    () => fetchAsset("fixture", "weights", { offline: true }),
    () => fetchOriginModel("integrity", "Integrity", model, { offline: true }),
  ];
  await mkdir(cache, { recursive: true });
  await writeFile(join(cache, name), body);
  await chmod(parent, 0);
  try {
    for (const load of loads) await assert.rejects(load(), {
      code: "cache_error", errCode: "permission_denied", exitCode: 1,
      message: /read/i, hint: /permissions.*TOOLDRAWER_CACHE_DIR/,
    });
    await mkdir(process.env.QA_MODEL_DIR);
    await writeFile(join(process.env.QA_MODEL_DIR, name), body);
    for (const load of loads) assert.deepEqual((await load()).bytes, body);
  } finally {
    await chmod(parent, 0o700);
  }
  assert.deepEqual(await readFile(join(cache, name)), body);
  assert.equal(fetch.mock.callCount(), 0);
});

test("a truncated cached file survives offline verification and is replaced on retry", async t => {
  await sandbox(t);
  const body = Buffer.from("verified-cache-bytes");
  const digest = sha256(body);
  manifest.fixture = { files: { weights: { bytes: body.length, sha256: digest } } };
  t.after(() => { delete manifest.fixture; });
  const mock = t.mock.method(globalThis, "fetch", async () => new Response(body));
  const first = await fetchAsset("fixture", "weights");
  assert.equal(first.cached, false);
  const truncated = body.subarray(0, 3);
  await writeFile(first.path, truncated);
  await assert.rejects(fetchAsset("fixture", "weights", { offline: true }), { errCode: "offline" });
  assert.deepEqual(await readFile(first.path), truncated);
  const second = await fetchAsset("fixture", "weights");
  assert.equal(second.cached, false);
  assert.deepEqual(second.bytes, body);
  assert.deepEqual(await readFile(first.path), body);
  assert.equal(mock.mock.callCount(), 2);
});

test("a same-size hash mismatch is replaced only after the new bytes verify", async t => {
  await sandbox(t);
  const body = Buffer.from("hash-checked-weights");
  const digest = sha256(body);
  manifest.fixture = { files: { weights: { bytes: body.length, sha256: digest } } };
  t.after(() => { delete manifest.fixture; });
  const requests = t.mock.method(globalThis, "fetch", async () => new Response(body)).mock;
  const first = await fetchAsset("fixture", "weights");
  const damaged = Buffer.alloc(body.length, 7);
  await writeFile(first.path, damaged);
  requests.mockImplementationOnce(async () => new Response(Buffer.alloc(body.length)));
  await assert.rejects(fetchAsset("fixture", "weights"), { errCode: "hash_mismatch" });
  assert.deepEqual(await readFile(first.path), damaged);
  const second = await fetchAsset("fixture", "weights");
  assert.equal(second.cached, false);
  assert.deepEqual(second.bytes, body);
  assert.deepEqual(await readFile(first.path), body);
  assert.equal(requests.callCount(), 3);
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

test("saveModel keeps a verified file when the replacement fails its digest check", async t => {
  const dir = await sandbox(t);
  const original = Buffer.from("verified weights");
  const digest = sha256(original);
  const path = join(dir, `${digest}.bin`);
  await writeFile(path, original);
  t.mock.method(process.stderr, "write", () => true);
  assert.equal(await saveModel(dir, digest, Buffer.alloc(original.length)), null);
  assert.deepEqual(await readFile(path), original);
  assert.deepEqual(await readdir(dir), [`${digest}.bin`]);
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

test("a truncated origin-cache file survives offline verification and is replaced on retry", async t => {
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
  assert.deepEqual(await readFile(cached), body.subarray(0, 4));
  await assert.rejects(fetchOriginModel(folder, "Integrity", model, { offline: true }), { errCode: "offline" });
  assert.deepEqual(await readFile(cached), body.subarray(0, 4));
  const mock = t.mock.method(globalThis, "fetch", async () => new Response(body));
  const asset = await fetchOriginModel(folder, "Integrity", model);
  assert.equal(asset.cached, false);
  assert.deepEqual(asset.bytes, body);
  assert.deepEqual(await readFile(cached), body);
  assert.equal(mock.mock.callCount(), 1);
  assert.equal((await originCacheStatus(folder, pins)).files[0].cached, true);
});

test("a same-size origin-cache mismatch is replaced only after the new bytes verify", async t => {
  await sandbox(t);
  const body = Buffer.from("origin-hash-checked");
  const model = originModel(body);
  const folder = "integrity";
  const cached = join(originCacheDir(folder), `${model.sha256}.bin`);
  await mkdir(originCacheDir(folder), { recursive: true });
  const damaged = Buffer.alloc(body.length, 3);
  await writeFile(cached, damaged);
  const requests = t.mock.method(globalThis, "fetch", async () => new Response(body)).mock;
  requests.mockImplementationOnce(async () => new Response(Buffer.alloc(body.length)));
  await assert.rejects(fetchOriginModel(folder, "Integrity", model, { waits: [] }), { errCode: "hash_mismatch" });
  assert.deepEqual(await readFile(cached), damaged);
  const asset = await fetchOriginModel(folder, "Integrity", model);
  assert.equal(asset.cached, false);
  assert.deepEqual(asset.bytes, body);
  assert.deepEqual(await readFile(cached), body);
});

test("an aborted second recovery cannot remove the lock being reclaimed by another process", async t => {
  const dir = await sandbox(t), lock = join(dir, ".download-demo.lock");
  await writeFile(lock, "");
  await utimes(lock, new Date(), new Date(Date.now() - MODEL_LOCK.STALE_MS - 500));
  const waiter = new AbortController();
  await withModelLock(dir, "demo.reap", undefined, async () => {
    await assert.rejects(withModelLock(dir, "demo", waiter.signal, () => assert.fail(), () => waiter.abort()),
      { name: "AbortError" });
    assert.equal(await readFile(lock, "utf8"), "");
  });
  assert.equal(await withModelLock(dir, "demo", undefined, () => "ready"), "ready");
  assert.deepEqual(await readdir(dir), []);
});

test("Node file read restrictions count as permission denials", () => {
  assert.equal(nodeErrorCode({ code: "ERR_ACCESS_DENIED", permission: "FileSystemRead" }), "permission_denied");
});

test("a pending recovery excludes exit cleanup and normal owner cleanup", async t => {
  const dir = await sandbox(t), file = join(dir, ".download-demo.lock");
  let owner, unlock;
  const done = new Promise(resolve => { unlock = resolve; });
  const started = new Promise(resolve => {
    owner = withModelLock(dir, "demo", undefined, () => { resolve(); return done; });
  });
  await started;
  await withModelLock(dir, "demo.reap", undefined, async () => {
    releaseModelLocks();
    // Synchronous exit cleanup also releases guards held by this process.
    await access(file);
    await writeFile(join(dir, ".download-demo.reap.lock"), "another process", { flag: "wx" });
    unlock();
    await delay(30);
    await access(file);
    await rm(join(dir, ".download-demo.reap.lock"));
  });
  await owner;
  await assert.rejects(access(file), { code: "ENOENT" });
});

test("cancellation during the final stale lock check leaves the lock intact", async t => {
  const dir = await sandbox(t), file = join(dir, ".download-demo.lock");
  await writeFile(file, "old");
  await utimes(file, new Date(0), new Date(0));
  const { default: fs } = await import("node:fs/promises");
  const { syncBuiltinESMExports } = await import("node:module");
  const original = fs.lstat, stop = new AbortController();
  let checks = 0;
  fs.lstat = async (...args) => {
    const info = await original(...args);
    if (args[0] === file && ++checks === 2) stop.abort();
    return info;
  };
  syncBuiltinESMExports();
  try {
    await assert.rejects(withModelLock(dir, "demo", stop.signal, () => assert.fail()), { name: "AbortError" });
  } finally {
    fs.lstat = original;
    syncBuiltinESMExports();
  }
  assert.equal(await readFile(file, "utf8"), "old");
});

test("recovery that lost its guard leaves both replacement locks alone", async t => {
  const dir = await sandbox(t), file = join(dir, ".download-demo.lock");
  const guard = join(dir, ".download-demo.reap.lock");
  await writeFile(file, "old");
  await utimes(file, new Date(0), new Date(0));
  const { default: fs } = await import("node:fs/promises");
  const { syncBuiltinESMExports } = await import("node:module");
  const original = fs.lstat, stop = new AbortController();
  let checks = 0;
  fs.lstat = async (...args) => {
    const info = await original(...args);
    if (args[0] === file && ++checks === 2) {
      for (const path of [guard, file]) {
        await writeFile(path + ".next", "replacement");
        renameSync(path + ".next", path);
      }
    }
    return info;
  };
  syncBuiltinESMExports();
  try {
    await assert.rejects(withModelLock(dir, "demo", stop.signal, () => assert.fail(), () => stop.abort()),
      { name: "AbortError" });
  } finally {
    fs.lstat = original;
    syncBuiltinESMExports();
  }
  for (const path of [guard, file]) assert.equal(await readFile(path, "utf8"), "replacement");
});

test("a dangling guard cannot block cancellation or redirect cleanup", {
  skip: process.platform === "win32" && "creating a file symlink requires Windows Developer Mode or elevated privileges",
}, async t => {
  const { symlink, readlink } = await import("node:fs/promises");
  const dir = await sandbox(t), guard = join(dir, ".download-demo.reap.lock");
  const stop = new AbortController();
  await symlink("missing", guard);
  const timeout = setTimeout(() => rm(guard, { force: true }), 2500);
  try {
    await assert.rejects(withModelLock(dir, "demo", stop.signal, () => {
      stop.abort();
      stop.signal.throwIfAborted();
    }), { name: "AbortError" });
    assert.equal(await readlink(guard), "missing");
  } finally {
    clearTimeout(timeout);
  }
});
