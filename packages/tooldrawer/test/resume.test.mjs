// Interrupted downloads continue where they stopped, abandoned locks do not hold
// up the next run, and a cache that cannot be written does not stop a tool.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import fs, { chmod, mkdtemp, readFile, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import manifest from "../src/shared/model-files.json" with { type: "json" };
import { clearCache, fetchAsset, listCache, saveModel } from "../src/core/assets.mjs";
import { sha256 } from "../src/core/io.mjs";
import { withModelLock } from "../src/core/model-lock.mjs";

const BODY = Buffer.from(Uint8Array.from({ length: 3 * 2 ** 20 }, (_, i) => (i * 7919) >> 5));
const DIGEST = sha256(BODY), PART = `.download-${DIGEST}.part`;
const MIB = 2 ** 20;

async function sandbox(t, extra = {}) {
  const dir = await mkdtemp(join(tmpdir(), "td-resume-"));
  const previous = process.env.TOOLDRAWER_CACHE_DIR;
  process.env.TOOLDRAWER_CACHE_DIR = dir;
  manifest.fixture = { files: { weights: { bytes: BODY.length, sha256: DIGEST, ...extra } } };
  t.after(async () => {
    delete manifest.fixture;
    if (previous === undefined) delete process.env.TOOLDRAWER_CACHE_DIR;
    else process.env.TOOLDRAWER_CACHE_DIR = previous;
    await chmod(dir, 0o700);
    await rm(dir, { recursive: true, force: true });
  });
  return dir;
}

// A model host. `serve` can answer a request itself; otherwise the raw file is
// sent as the mirror sends it, with Range.
function host(t, serve = () => undefined) {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, { headers, signal }) => {
    const range = headers?.Range, from = Number(/bytes=(\d+)-/.exec(range)?.[1] ?? 0);
    calls.push([String(url).startsWith("https://huggingface.co/") ? "origin" : String(url).endsWith(".gz") ? "gzip" : "raw", from]);
    const answer = await serve({ url: String(url), from, signal, call: calls.length });
    if (answer) return answer;
    return new Response(BODY.subarray(from), from ? { status: 206, headers: { "content-range": `bytes ${from}-${BODY.length - 1}/${BODY.length}` } } : {});
  });
  return calls;
}
// The first `bytes` of the file, then a dropped connection, or silence until the call is cancelled.
const cut = (bytes, { signal, headers } = {}) => new Response(new ReadableStream({
  async pull(controller) {
    controller.enqueue(new Uint8Array(BODY.subarray(0, bytes)));
    if (signal) await once(signal, "abort");
    controller.error(new Error("terminated"));
  },
}, { highWaterMark: 0 }), { headers });

// Cap individual writes to the partial file, leaving locks and final saves alone.
function limitPartialWrites(t, part, ...limits) {
  const { open } = fs;
  t.mock.method(fs, "open", async (path, ...args) => {
    const file = await open(path, ...args);
    if (path === part) {
      const write = file.write.bind(file);
      file.write = (data, offset, length, position) =>
        write(data, offset, Math.min(length, limits.shift() ?? length), position);
    }
    return file;
  });
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
    assert.equal(limits.length, 0, "each write limit was exercised");
  });
}

test("short writes keep a resumed download contiguous across another interruption", async (t) => {
  const part = join(await sandbox(t), PART);
  await writeFile(part, BODY.subarray(0, 8));
  limitPartialWrites(t, part, 3, 5);
  async function* interrupted() {
    yield BODY.subarray(8, 24);
    yield BODY.subarray(24, 40);
    throw new Error("terminated");
  }
  const calls = host(t, ({ call }) => call === 1 && new Response(interrupted(), { status: 206 }));
  const progress = [];
  await assert.rejects(fetchAsset("fixture", "weights", {
    onProgress: ({ loaded }) => loaded && progress.push(loaded),
  }), { errCode: "truncated" });
  assert.deepEqual(progress, [24, 40]);
  assert.deepEqual(await readFile(part), BODY.subarray(0, 40));

  const asset = await fetchAsset("fixture", "weights");
  assert.deepEqual(calls, [["raw", 8], ["raw", 40]]);
  assert.deepEqual(asset.bytes, BODY);
  assert.deepEqual(await readFile(asset.path), BODY);
});

test("a zero-byte write drops the partial file and finishes the download in memory", async (t) => {
  const part = join(await sandbox(t), PART);
  await writeFile(part, BODY.subarray(0, 8));
  limitPartialWrites(t, part, 0);
  const calls = host(t);
  let kept;
  const asset = await fetchAsset("fixture", "weights", {
    onProgress: ({ loaded }) => { if (loaded) kept = existsSync(part); },
  });
  assert.equal(kept, false, "remove the partial before final verification");
  assert.deepEqual(calls, [["raw", 8]]);
  assert.deepEqual(asset.bytes, BODY);
  assert.deepEqual(await readFile(asset.path), BODY);
});

test("a cancelled download continues on the next call", async (t) => {
  const dir = await sandbox(t);
  const calls = host(t, ({ call, signal }) => call === 1 && cut(2 * MIB, { signal }));
  const controller = new AbortController();
  await assert.rejects(fetchAsset("fixture", "weights", {
    signal: controller.signal, onProgress: ({ loaded }) => loaded === 2 * MIB && setTimeout(() => controller.abort(), 20),
  }), { name: "AbortError" });
  assert.deepEqual(await readdir(dir), [PART]);
  const seen = [];
  const asset = await fetchAsset("fixture", "weights", { onProgress: ({ loaded, total }) => loaded && seen.push([loaded, total]) });
  assert.deepEqual(asset.bytes, BODY);
  assert.deepEqual(calls, [["raw", 0], ["raw", 2 * MIB]]);
  assert.deepEqual(seen.at(-1), [BODY.length, BODY.length]);
  assert.ok(seen[0][0] > 2 * MIB, "progress carries on from where it was");
  assert.deepEqual(await readdir(dir), [`${DIGEST}.bin`]);
});

test("a gzip copy that stops part way continues as the raw file, in the same call", async (t) => {
  await sandbox(t, { gzip: 10 });
  const calls = host(t, ({ call }) => call === 1 && cut(MIB, { headers: { "content-encoding": "gzip" } }));
  const asset = await fetchAsset("fixture", "weights");
  assert.deepEqual(asset.bytes, BODY);
  assert.deepEqual(calls, [["gzip", 0], ["raw", MIB]]);
  assert.deepEqual(asset.fallbacks, [{ from: "mirror_gzip", to: "mirror", reason: "truncated" }]);
});

test("a damaged start is thrown away and the whole file fetched", async (t) => {
  const dir = await sandbox(t);
  const calls = host(t);
  await writeFile(join(dir, PART), Buffer.alloc(MIB));
  assert.deepEqual((await fetchAsset("fixture", "weights")).bytes, BODY);
  assert.deepEqual(calls, [["raw", MIB], ["raw", 0]]);
});

test("an interrupted restart keeps only the new prefix and reports the pinned size", async t => {
  const dir = await sandbox(t);
  await writeFile(join(dir, PART), Buffer.alloc(32, 1));
  const calls = host(t, ({ call, from }) => call === 1
    ? cut(8, { headers: { "content-length": "4" } })
    : new Response(BODY.subarray(from), { status: 206, headers: { "content-length": "5" } }));
  const seen = [];
  const load = (offline = false) => fetchAsset("fixture", "weights", {
    offline, onProgress: ({ loaded, total }) => loaded && seen.push([loaded, total]),
  });
  await assert.rejects(load(), { errCode: "truncated" });
  assert.deepEqual(await readFile(join(dir, PART)), BODY.subarray(0, 8));
  assert.deepEqual((await load()).bytes, BODY);
  assert.deepEqual(seen, [[8, BODY.length], [BODY.length, BODY.length]]);
  assert.deepEqual((await load(true)).bytes, BODY);
  assert.deepEqual(calls, [["raw", 32], ["raw", 8]]);
  assert.deepEqual(await readdir(dir), [DIGEST + ".bin"]);
});

test("a host that ignores Range, or answers another one, still gives the right file", async (t) => {
  for (const answer of [
    () => new Response(BODY),
    ({ from }) => from && new Response(BODY.subarray(5), { status: 206, headers: { "content-range": "bytes 5-9/10" } }),
    ({ from }) => from && new Response(null, { status: 416 }),
  ]) {
    const dir = await sandbox(t);
    host(t, answer);
    await writeFile(join(dir, PART), BODY.subarray(0, MIB));
    assert.deepEqual((await fetchAsset("fixture", "weights")).bytes, BODY);
    t.mock.restoreAll();
  }
});

test("a mirror outage falls back to the pinned origin file", async (t) => {
  await sandbox(t, { gzip: 10 });
  manifest.fixture.revision = "0123abc";
  const urls = [];
  const calls = host(t, ({ url }) => { urls.push(url); return url.startsWith("https://models.tooldrawer.app/") && new Response("down", { status: 503 }); });
  const asset = await fetchAsset("fixture", "weights");
  assert.deepEqual(asset.bytes, BODY);
  assert.deepEqual(calls.map(([name]) => name), ["gzip", "raw", "origin"]);
  assert.equal(urls.at(-1), "https://huggingface.co/onnx-community/fixture/resolve/0123abc/weights");
  assert.deepEqual(asset.fallbacks.map((f) => [f.from, f.to, f.reason]),
    [["mirror_gzip", "mirror", "mirror_http_5xx"], ["mirror", "origin", "mirror_http_5xx"]]);
});

test("cache clear counts current partial downloads and leaves other revisions alone", async (t) => {
  const dir = await sandbox(t);
  const retired = "a".repeat(64);
  const old = ".download-" + retired + ".part";
  const folder = join(dir, "remove-music");
  await fs.mkdir(folder);
  await writeFile(join(dir, old), "resume");
  await writeFile(join(dir, retired + ".bin"), "keep");
  await writeFile(join(folder, old), "other");
  await writeFile(join(dir, PART), "start");
  assert.equal((await listCache()).fileCount, 0);
  assert.deepEqual(await clearCache(), { cacheDir: dir, removedFiles: 1, freedBytes: 5 });
  assert.deepEqual(await clearCache(), { cacheDir: dir, removedFiles: 0, freedBytes: 0 });
  assert.equal(existsSync(join(dir, PART)), false);
  assert.equal(await readFile(join(dir, old), "utf8"), "resume");
  assert.equal(await readFile(join(dir, retired + ".bin"), "utf8"), "keep");
  assert.equal(await readFile(join(folder, old), "utf8"), "other");
});

test("a cache that cannot be written is named once and the tool still gets its model", {
  skip: (process.platform === "win32" || process.getuid?.() === 0) && "needs a folder this user cannot write to",
}, async (t) => {
  const dir = await sandbox(t);
  const calls = host(t);
  const said = [];
  t.mock.method(process.stderr, "write", (text) => said.push(text));
  await chmod(dir, 0o500);
  for (let i = 0; i < 2; i++) {
    const asset = await fetchAsset("fixture", "weights");
    assert.deepEqual([asset.bytes.equals(BODY), asset.path], [true, null]);
  }
  assert.equal(calls.length, 2, "one download a run, not one for each copy of the file");
  assert.equal(said.length, 1);
  assert.match(said[0], /Cannot write to the model cache.*TOOLDRAWER_CACHE_DIR/);
  await assert.rejects(saveModel(dir, DIGEST, BODY), (err) => err.errCode === "permission_denied" && /TOOLDRAWER_CACHE_DIR/.test(err.hint));
});

test("a killed download frees its lock within seconds, and says it is waiting", {
  skip: process.platform === "win32" && "needs POSIX SIGKILL",
}, async (t) => {
  const dir = await sandbox(t);
  const child = spawn(process.execPath, ["--input-type=module", "-e", `
    import { withModelLock } from "${new URL("../src/core/model-lock.mjs", import.meta.url)}";
    setInterval(() => {}, 1000);
    withModelLock(${JSON.stringify(dir)}, "demo", undefined, () => { console.log("held"); return new Promise(() => {}); });
  `], { stdio: ["ignore", "pipe", "inherit"] });
  await once(child.stdout, "data");
  await delay(50);
  // Still running: nobody else gets in.
  let waits = 0;
  await assert.rejects(withModelLock(dir, "demo", AbortSignal.timeout(3000), () => assert.fail(), () => waits++), (e) => ["AbortError", "TimeoutError"].includes(e.name));
  assert.equal(waits, 1);
  child.kill("SIGKILL");
  await once(child, "exit");
  const start = Date.now();
  await withModelLock(dir, "demo", undefined, () => {});
  assert.ok(Date.now() - start < 4000, `took ${Date.now() - start} ms`);
  assert.deepEqual(await readdir(dir), []);
});

test("a lock that cannot be removed never hides how the job ended", {
  skip: (process.platform === "win32" || process.getuid?.() === 0) && "needs a folder this user cannot write to",
}, async (t) => {
  const dir = await sandbox(t);
  // The cache folder turns read-only while the job runs.
  const job = (name, work) => withModelLock(dir, name, undefined, async () => { await chmod(dir, 0o500); return work(); });
  assert.equal(await job("works", () => "saved"), "saved");
  await chmod(dir, 0o700);
  await assert.rejects(job("fails", () => { throw Object.assign(new Error("disk is full"), { code: "ENOSPC" }); }), { code: "ENOSPC" });
});

test("a lock from another computer is left alone until it is 30 seconds old", async (t) => {
  const dir = await sandbox(t);
  const lock = join(dir, ".download-demo.lock");
  await writeFile(lock, JSON.stringify({ pid: 2 ** 22 + 1, host: "another-computer.example" }));
  const old = (seconds) => utimes(lock, new Date(), new Date(Date.now() - seconds * 1000));
  await old(10);
  await assert.rejects(withModelLock(dir, "demo", AbortSignal.timeout(300), () => assert.fail()));
  assert.match(await readFile(lock, "utf8"), /another-computer/);
  await old(31);
  await withModelLock(dir, "demo", undefined, () => {});
});
