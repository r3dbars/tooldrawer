// The website's own copies of the video and sound models, against two real local servers:
// "ours" stands in for models.tooldrawer.app, "theirs" for the publisher.
import test, { after, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import list from "../src/tools/our-copies.json" with { type: "json" };
import { OUR_COPIES, downloadVerifiedAsset, fetchOriginAsset, forgetHosts, targetsFor } from "../src/tools/origin-assets.js";
import { NOT_COPIED, checkPublic, noticeObject, objectsOf, pinnedFiles, putNew, run, sign } from "../scripts/upload-copies.mjs";
import { BLOCK, LoopbackModelServer, NATIVE_FETCH, createMockCacheStorage, flipOneBit, makeSyntheticBytes, partsFor, rangeHandler, sha256Hex } from "./loopback-harness.mjs";
import { clock } from "./helpers.mjs";

const ours = new LoopbackModelServer(), theirs = new LoopbackModelServer();
const real = [...OUR_COPIES];
const big = makeSyntheticBytes(2 * BLOCK + 5000, 7), small = makeSyntheticBytes(90_000, 8);
const pinOf = bytes => ({ bytes: bytes.length, sha256: sha256Hex(bytes), parts: partsFor(bytes), gzip: gzipSync(bytes, { level: 1 }).length });
const REV = "1".repeat(40);
const origins = { demo: { repo: "someone/demo", revision: REV, files: { "big.bin": pinOf(big), "small.bin": pinOf(small) } } };
// Only timing tests should trigger a publisher probe after 150 ms of local scheduling delay.
const PACE = { every: 150, floor: 1_000_000, sample: 150, faster: 3, again: 60_000 };
const fastTimers = { stalledMs: 300, pace: PACE };
const bodies = { "big.bin": big, "small.bin": small };

const path = { theirs: name => `/someone/demo/resolve/${REV}/${name}`, ours: (name, gz) => `/v1/${origins.demo.files[name].sha256}.bin${gz ? ".gz" : ""}` };
const zipped = bytes => ({ body: gzipSync(bytes, { level: 1 }), headers: { "content-encoding": "gzip" } });
const good = {
  ours: () => Object.fromEntries(Object.entries(bodies).flatMap(([name, bytes]) => [[path.ours(name, true), zipped(bytes)], [path.ours(name), rangeHandler(bytes)]])),
  theirs: () => Object.fromEntries(Object.entries(bodies).map(([name, bytes]) => [path.theirs(name), rangeHandler(bytes)])),
};
const everywhere = (routes, reply) => Object.fromEntries(Object.keys(routes).map(key => [key, reply]));
// Sends `rate` bytes a second, ten times a second.
const slowly = (bytes, rate) => (req, res, entry) => {
  const start = Number(/^bytes=(\d+)-/.exec(req.headers.range ?? "")?.[1] ?? 0);
  entry.status = start ? 206 : 200;
  res.writeHead(entry.status, { "content-length": bytes.length - start, ...start && { "content-range": `bytes ${start}-${bytes.length - 1}/${bytes.length}` } });
  let at = start;
  const timer = setInterval(() => {
    res.write(bytes.subarray(at, at += rate / 10));
    if (at >= bytes.length) { clearInterval(timer); res.end(); }
  }, 100);
  res.on("close", () => clearInterval(timer));
  return "HANDLED";
};

before(async () => { await ours.start(); await theirs.start(); });
after(async () => { for (const s of [ours, theirs]) { s.server.closeAllConnections(); await s.close(); } });
beforeEach(t => {
  forgetHosts();
  OUR_COPIES.clear();
  for (const { sha256 } of Object.values(origins.demo.files)) OUR_COPIES.add(sha256);
  ours.reset(good.ours());
  theirs.reset(good.theirs());
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const { host, pathname } = new URL(url);
    const server = { "models.tooldrawer.app": ours, "huggingface.co": theirs }[host];
    assert.ok(server, "asked " + host);
    return NATIVE_FETCH(server.origin + pathname, init);
  });
});
const load = (name = "big.bin", options = {}) =>
  downloadVerifiedAsset(targetsFor("demo", origins.demo, name), origins.demo.files[name], options.signal, options.report, { allowDownload: true, ...options });
const same = (bytes, name = "big.bin") => assert.equal(sha256Hex(bytes), origins.demo.files[name].sha256);

test("a listed file comes from us, compressed, and an unlisted one only from its publisher", async () => {
  same(await load());
  assert.deepEqual([ours.logs.map(l => l.path), theirs.logs.length], [[path.ours("big.bin", true)], 0]);
  OUR_COPIES.clear();
  assert.deepEqual(targetsFor("demo", origins.demo, "big.bin").map(t => t.url), ["https://huggingface.co" + path.theirs("big.bin")]);
  same(await load());
  assert.deepEqual([ours.logs.length, theirs.logs.length], [1, 1]);
});

test("our host refuses connections: the publisher serves it, and the next file does not ask us first", async () => {
  ours.reset(everywhere(good.ours(), (req, res) => { res.socket.destroy(); return "HANDLED"; }));
  same(await load());
  assert.deepEqual([ours.logs.length, theirs.logs.length], [1, 1]);
  same(await load("small.bin"), "small.bin");
  assert.deepEqual([ours.logs.length, theirs.logs.length], [1, 2]);
});

test("our host never answers: one wait, then the publisher", async () => {
  ours.reset(everywhere(good.ours(), () => "HANDLED"));
  const began = performance.now();
  same(await load("big.bin", { ...fastTimers, pace: { ...PACE, every: 5000 } }));
  assert.ok(performance.now() - began < 2000);
  assert.deepEqual([ours.logs.length, theirs.logs.length], [1, 1]);
});

for (const status of [404, 429, 503]) test(`our host answers ${status}: the publisher serves it`, async () => {
  ours.reset(everywhere(good.ours(), { status }));
  same(await load());
  assert.equal(theirs.logs.length, 1);
});

test("our host sends wrong bytes: nothing wrong is kept, and the publisher finishes from the last good block", async () => {
  const bad = flipOneBit(big, BLOCK + 9);
  ours.reset({ [path.ours("big.bin", true)]: zipped(bad), [path.ours("big.bin")]: rangeHandler(bad) });
  same(await load());
  assert.deepEqual(theirs.logs.map(l => l.range), [`bytes=${BLOCK}-`]);
});

test("our host cuts off halfway: the rest continues from the last good block", async () => {
  const { body, headers } = zipped(big);
  const cut = { body, headers, truncateAfter: Math.floor(body.length * 0.8) };
  ours.reset({ ...good.ours(), [path.ours("big.bin", true)]: cut });
  same(await load());
  assert.match(ours.logs[1].range, /^bytes=(4194304|8388608)-$/);
  assert.equal(theirs.logs.length, 0);
  // And when our original copy is cut off too.
  ours.reset({ [path.ours("big.bin", true)]: cut, [path.ours("big.bin")]: { status: 503 } });
  same(await load());
  assert.match(theirs.logs[0].range, /^bytes=(4194304|8388608)-$/);
});

test("our host is slow: the worker leaves for a clearly faster one and takes other files there", async () => {
  ours.reset(everywhere(good.ours(), slowly(big, 400_000)));
  const began = performance.now();
  same(await load("big.bin", fastTimers));
  assert.ok(performance.now() - began < 5000, "left the slow host");
  const asked = ours.logs.length;
  same(await load("small.bin"), "small.bin");
  assert.equal(ours.logs.length, asked);
});

test("a slow connection stays where it is, because the other host is no faster", async () => {
  ours.reset({ [path.ours("big.bin", true)]: slowly(big, 4_000_000) });
  theirs.reset(everywhere(good.theirs(), slowly(big, 4_000_000)));
  same(await load("big.bin", { ...fastTimers, pace: { ...PACE, floor: 100_000_000 } }));
  assert.equal(ours.logs.length, 1);
  assert.equal(theirs.logs.length, 1, "compared once");
  assert.match(theirs.logs[0].range, /^bytes=\d+-\d+$/);
});

test("both hosts down: they take turns, then the person gets one download error", async t => {
  let asked = [];
  t.mock.method(globalThis, "fetch", async url => { asked.push(new URL(url).host); throw new TypeError("Failed to fetch"); });
  const { error, waited } = await clock(t, () => load());
  assert.ok(error instanceof Error);
  assert.deepEqual(asked, ["models.tooldrawer.app", "huggingface.co", "models.tooldrawer.app", "huggingface.co", "models.tooldrawer.app", "huggingface.co", "models.tooldrawer.app"]);
  assert.equal(waited, 17_500);
});

test("a publisher that comes back is still used while our host is down", async t => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", async url => {
    if (new URL(url).host === "huggingface.co" && ++calls === 2) return new Response(big);
    throw new TypeError("Failed to fetch");
  });
  const { value } = await clock(t, () => load());
  same(value);
});

test("a saved model is used as it is, whichever host is first now, and works offline", async t => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "caches");
  Object.defineProperty(globalThis, "caches", { configurable: true, value: createMockCacheStorage() });
  t.after(() => original ? Object.defineProperty(globalThis, "caches", original) : delete globalThis.caches);
  const get = options => fetchOriginAsset(origins, "demo", "small.bin", "our-copies-test", options);
  OUR_COPIES.clear();
  same(await get({ allowDownload: true }), "small.bin");
  for (const { sha256 } of Object.values(origins.demo.files)) OUR_COPIES.add(sha256);
  same(await get({ allowDownload: true }), "small.bin");
  same(await get({ offline: true }), "small.bin");
  assert.deepEqual([ours.logs.length, theirs.logs.length], [0, 1]);
});

test("cancelling during a comparison stops both hosts", async () => {
  ours.reset(everywhere(good.ours(), slowly(big, 200_000)));
  theirs.reset(everywhere(good.theirs(), () => "HANDLED"));
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 250);
  await assert.rejects(load("big.bin", { ...fastTimers, signal: stop.signal }), { name: "AbortError" });
  assert.ok(theirs.logs.length <= 1);
});

test("the live list holds only pinned files that we may copy", async () => {
  const { files, skipped } = await pinnedFiles(), allowed = new Set(files.map(f => f.pin.sha256));
  assert.deepEqual(real, list.files);
  assert.deepEqual(list.files, [...new Set(list.files)].sort());
  for (const sha256 of list.files) assert.ok(allowed.has(sha256), sha256);
  assert.deepEqual(skipped.map(s => s.key), Object.keys(NOT_COPIED));
  for (const { pin } of skipped) assert.ok(!list.files.includes(pin.sha256));
});

// ---- scripts/upload-copies.mjs

test("requests are signed as the storage expects", () => {
  // The GET Object example in Amazon's Signature Version 4 documentation.
  const { authorization } = sign({
    method: "GET", url: "https://examplebucket.s3.amazonaws.com/test.txt", headers: { range: "bytes=0-9" }, region: "us-east-1",
    bodyHash: createHash("sha256").digest("hex"), now: new Date("2013-05-24T00:00:00Z"),
    id: "AKIAIOSFODNN7EXAMPLE", secret: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
  });
  assert.match(authorization, /Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41$/);
});

// A stand-in for the bucket: S3 writes at /bucket, public reads at /v1.
async function bucket(t, { spoil } = {}) {
  const objects = new Map(), writes = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const key = new URL(req.url, "http://x").pathname.replace(/^\/bucket/, "").slice(1);
    if (req.method === "PUT") {
      const body = Buffer.concat(chunks);
      writes.push(key);
      assert.equal(req.headers["if-none-match"], "*");
      assert.equal(req.headers["content-md5"], createHash("md5").update(body).digest("base64"));
      assert.match(req.headers.authorization, /SignedHeaders=.*if-none-match/);
      if (objects.has(key)) return res.writeHead(412).end();
      const { "content-type": type, "cache-control": cache, "content-encoding": encoding } = req.headers;
      objects.set(key, { body: spoil?.(key, body) ?? body, headers: { "content-type": type, "cache-control": cache, ...encoding && { "content-encoding": encoding } } });
      return res.end();
    }
    assert.ok(["GET", "HEAD"].includes(req.method), "never " + req.method);
    const found = objects.get(key);
    if (!found) return res.writeHead(404).end();
    res.writeHead(200, { ...found.headers, "content-length": found.body.length, "access-control-allow-origin": "*" });
    res.end(req.method === "GET" ? found.body : undefined);
  });
  await new Promise(done => server.listen(0, "127.0.0.1", done));
  t.after(() => { server.closeAllConnections(); server.close(); });
  t.mock.method(globalThis, "fetch", NATIVE_FETCH);
  const dir = await mkdtemp(join(tmpdir(), "td-copies-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const list = join(dir, "list.json");
  await writeFile(list, '{"files":[]}');
  const pin = { ...pinOf(small), gzip: gzipSync(small, { level: 9 }).length };
  await writeFile(join(dir, "anything.bin"), small);
  const at = "http://127.0.0.1:" + server.address().port;
  const pins = { files: [{ key: "demo", file: "small.bin", pin, tools: ["demo"], url: at + "/missing" }], skipped: [] };
  const go = options => run({ from: [dir], base: at + "/v1/", endpoint: at + "/bucket", list, pins, log() {},
    env: { R2_ACCOUNT_ID: "a", R2_ACCESS_KEY_ID: "b", R2_SECRET_ACCESS_KEY: "c" }, ...options });
  return { objects, writes, go, pin, at, listed: async () => JSON.parse(await readFile(list, "utf8")).files };
}

test("the upload script writes nothing unless asked, and needs its key", async t => {
  const { writes, go, listed } = await bucket(t);
  assert.equal((await go()).objects, 3);
  await assert.rejects(go({ upload: true, env: {} }), /Nothing was uploaded/);
  assert.deepEqual([writes, await listed()], [[], []]);
});

test("it uploads both copies and the notice, checks them, lists the file, and a second run writes nothing", async t => {
  const { objects, writes, go, pin, listed } = await bucket(t);
  await go({ upload: true });
  assert.deepEqual(writes, [(await noticeObject()).key, `v1/${pin.sha256}.bin`, `v1/${pin.sha256}.bin.gz`]);
  assert.deepEqual(await listed(), [pin.sha256]);
  assert.match(objects.get(`v1/${pin.sha256}.bin.gz`).headers["cache-control"], /no-transform/);
  await go({ upload: true });
  assert.equal(writes.length, 3);
});

test("a copy that reads back wrong is never listed", async t => {
  const { go, listed } = await bucket(t, { spoil: (key, body) => key.endsWith(".bin") ? flipOneBit(body, 5) : body });
  await assert.rejects(go({ upload: true }), /does not match its SHA-256/);
  assert.deepEqual(await listed(), []);
});

test("an existing object is never replaced, even if it appeared a moment ago", async t => {
  const { objects, go, pin, at, listed } = await bucket(t);
  const [object] = objectsOf({ pin }), store = { endpoint: at + "/bucket", id: "b", secret: "c" };
  assert.equal(await putNew(store, object, Buffer.from("already here")), "uploaded");
  assert.equal(await putNew(store, object, small), "exists");
  assert.equal(String(objects.get(object.key).body), "already here");
  await assert.rejects(checkPublic(object, pin, { base: at + "/v1/" }), /SHA-256/);
  await assert.rejects(go({ upload: true }), /SHA-256/);
  assert.deepEqual(await listed(), []);
});
