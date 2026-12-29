import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createMockCacheStorage } from "./loopback-harness.mjs";
import { clock } from "./helpers.mjs";
import { downloadVerifiedAsset, fetchOriginAsset, sha256Hex } from "../src/tools/origin-assets.js";

function makePin(bytes) {
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const BLOCK = 4 * 1024 * 1024;
  const parts = [];
  for (let i = 0; i < bytes.length; i += BLOCK) {
    parts.push(createHash("sha256").update(bytes.subarray(i, Math.min(i + BLOCK, bytes.length))).digest("base64"));
  }
  return { bytes: bytes.length, sha256, parts };
}

function streamOf(chunks) {
  let idx = 0;
  return new ReadableStream({
    pull(controller) {
      if (idx < chunks.length) controller.enqueue(chunks[idx++]);
      else controller.close();
    },
  });
}

test("fetchOriginAsset verifies full SHA-256 at EOF before returning", async (t) => {
  const data = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
  const pin = makePin(data);
  // Corrupt the full sha256 while keeping block part hash valid so only EOF check catches it.
  const badPin = { ...pin, sha256: "0".repeat(64) };
  const origins = { demo: { base: "https://example.test/", files: { "m.bin": badPin } } };

  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    return new Response(streamOf([data]), { status: 200 });
  });
  await assert.rejects(
    fetchOriginAsset(origins, "demo", "m.bin", "test-cache", { allowDownload: true }),
    (err) => err?.code === "hash_mismatch",
  );
  assert.equal(calls, 2, "retries once after hash_mismatch from byte 0");
});

test("fetchOriginAsset rejects HTTP 206 with mismatched Content-Range and resets offset", async (t) => {
  const BLOCK = 4 * 1024 * 1024;
  const data = new Uint8Array(BLOCK + 16);
  for (let i = 0; i < data.length; i++) data[i] = i & 0xff;
  const pin = makePin(data);
  const origins = { demo: { base: "https://example.test/", files: { "big.bin": pin } } };

  const ranges = [];
  let attempt = 0;
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    attempt++;
    ranges.push(init?.headers?.Range ?? null);
    if (attempt === 1) {
      // Deliver first 4 MiB block then truncate so state.checked advances to BLOCK.
      return new Response(streamOf([data.subarray(0, BLOCK)]), { status: 200 });
    }
    if (attempt === 2) {
      // Bad 206 with wrong Content-Range start.
      return new Response(streamOf([data.subarray(BLOCK)]), {
        status: 206,
        headers: { "content-range": `bytes 0-${data.length - 1}/${data.length}` },
      });
    }
    // Attempt 3 should have reset state.checked to 0 (no Range header) and succeed.
    return new Response(streamOf([data]), { status: 200 });
  });

  const result = await fetchOriginAsset(origins, "demo", "big.bin", "test-cache", { allowDownload: true });
  assert.equal(await sha256Hex(result), pin.sha256);
  assert.deepEqual(ranges, [null, `bytes=${BLOCK}-`, null]);
});

test("fetchOriginAsset fails immediately with code offline when navigator.onLine is false at byte 0", async (t) => {
  const data = new Uint8Array([9, 8, 7, 6]);
  const pin = makePin(data);
  const origins = { demo: { base: "https://example.test/", files: { "m.bin": pin } } };

  const origDesc = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", { value: { onLine: false }, configurable: true });
  t.after(() => {
    if (origDesc) Object.defineProperty(globalThis, "navigator", origDesc);
    else delete globalThis.navigator;
  });

  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    throw new TypeError("Failed to fetch");
  });

  const started = performance.now();
  await assert.rejects(
    fetchOriginAsset(origins, "demo", "m.bin", "test-cache", { allowDownload: true }),
    (err) => err?.code === "offline",
  );
  const elapsed = performance.now() - started;
  assert.equal(calls, 1, "does not retry while offline at byte 0");
  assert.ok(elapsed < 1000, `expected instant offline error, took ${elapsed}ms`);
});

const sample = new Uint8Array([12, 34, 56, 78]);
const url = "https://example.com/model.bin";
const demo = { demo: { base: "https://example.com/", mirror: true, files: { "model.bin": makePin(sample) } } };
const load = options => fetchOriginAsset(demo, "demo", "model.bin", "test-cache", options);

test("a cache miss needs explicit permission, even for repair, and offline wins over permission", async t => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "caches");
  Object.defineProperty(globalThis, "caches", { configurable: true, value: createMockCacheStorage() });
  const saved = await caches.open("test-cache");
  t.after(() => original ? Object.defineProperty(globalThis, "caches", original) : delete globalThis.caches);
  const requests = t.mock.method(globalThis, "fetch", async () => new Response(sample));
  for (const options of [undefined, { allowDownload: false }, { allowDownload: "true" }])
    await assert.rejects(load(options), { code: "cancelled" });
  await assert.rejects(downloadVerifiedAsset(url, makePin(sample)), { code: "cancelled" });
  await assert.rejects(load({ allowDownload: true, offline: true }), { code: "offline" });
  assert.equal(requests.mock.callCount(), 0);

  const progress = [];
  assert.deepEqual(await load({ allowDownload: true, progress: f => progress.push(f) }), sample);
  assert.deepEqual(progress, [0, 0.99, 1]);
  assert.deepEqual(new Uint8Array(await (await saved.match(url)).arrayBuffer()), sample);
  assert.deepEqual(await load(), sample);
  assert.deepEqual(await load({ offline: true }), sample);
  await saved.put(url, new Response(sample.with(0, 0)));
  await assert.rejects(load(), { code: "cancelled" });
  assert.equal(await saved.match(url), undefined);
  assert.equal(requests.mock.callCount(), 1);
});

test("busy and network failures share four retries at the last host", async t => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => new Response(null, { status: ++calls % 2 ? 429 : 503 }));
  const { error, waited } = await clock(t, () => downloadVerifiedAsset(url, makePin(sample), undefined, undefined, { allowDownload: true }));
  assert.equal(error.status, 429);
  assert.equal(calls, 5);
  assert.equal(waited, 17_500);
});

test("replaying a checked prefix after ignoring Range cannot renew retries forever", async t => {
  const block = 4 * 1024 * 1024;
  const data = new Uint8Array(block + 1);
  const ranges = [];
  t.mock.method(globalThis, "fetch", async (_, { headers }) => {
    ranges.push(headers?.Range);
    if (ranges.length > 5) return new Response(null, { status: 404 });
    return new Response(data.subarray(0, headers ? 0 : block));
  });
  const { error } = await clock(t, () => downloadVerifiedAsset(url, makePin(data), undefined, undefined, { allowDownload: true }));
  assert.equal(error.code, "truncated");
  const range = "bytes=" + block + "-";
  assert.deepEqual(ranges, [undefined, range, undefined, range, undefined]);
});

test("cancellation before a request, during headers or a stalled body, or in backoff stops every host", async t => {
  for (const phase of ["before", "headers", "body", "backoff"]) {
    const stop = new AbortController(), reason = new DOMException("Stopped", "AbortError");
    let cancelled = false;
    const requests = t.mock.method(globalThis, "fetch", async () => {
      if (phase === "headers") return new Promise(() => {});
      if (phase === "body") return new Response(new ReadableStream({
        start(c) { c.enqueue(sample.slice(0, 1)); },
        cancel() { cancelled = true; },
      }));
      return new Response(null, { status: 503 });
    });
    if (phase === "before") stop.abort(reason);
    const targets = phase === "backoff" ? url : [{ url }, { url: url + ".backup" }];
    const { error, waited } = await clock(t,
      () => downloadVerifiedAsset(targets, makePin(sample), stop.signal, undefined, { allowDownload: true }),
      now => { if (now === 100) stop.abort(reason); });
    assert.equal(error, reason, phase);
    assert.ok(waited <= 200, phase);
    assert.equal(requests.mock.callCount(), phase === "before" ? 0 : 1, phase);
    if (phase === "body") assert.ok(cancelled);
    requests.mock.restore();
  }
});

test("a stalled body that ignores the fetch signal times out and releases the reader on every try", async t => {
  let cancelled = 0;
  const requests = t.mock.method(globalThis, "fetch", async () => new Response(new ReadableStream({
    cancel() { cancelled++; },
  })));
  const { error, waited } = await clock(t, () => downloadVerifiedAsset(url, makePin(sample), undefined, undefined,
    { allowDownload: true, stalledMs: 1000 }));
  assert.equal(error.code, "timeout");
  assert.equal(requests.mock.callCount(), 5);
  assert.equal(cancelled, 5);
  assert.equal(waited, 22_500);
});

test("after a partial transfer loses connectivity the offline wait is bounded and cancellable", async t => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { onLine: false } });
  t.after(() => original ? Object.defineProperty(globalThis, "navigator", original) : delete globalThis.navigator);
  const requests = t.mock.method(globalThis, "fetch", async () => new Response(sample.slice(0, 1)));
  const stop = new AbortController();
  const run = () => downloadVerifiedAsset(url, makePin(sample), stop.signal, undefined, { allowDownload: true });
  const expired = await clock(t, run);
  assert.equal(expired.error.code, "offline");
  assert.equal(expired.waited, 60_000);
  const interrupted = await clock(t, run, now => { if (now === 200) stop.abort(); });
  assert.equal(interrupted.error, stop.signal.reason);
  assert.ok(interrupted.waited < 1000);
  assert.equal(requests.mock.callCount(), 2);
});

test("reconnect rechecks the current cache after eviction while waiting for a lock", async t => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "caches");
  const locks = Object.getOwnPropertyDescriptor(navigator, "locks");
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "caches", original);
    else delete globalThis.caches;
    if (locks) Object.defineProperty(navigator, "locks", locks);
    else delete navigator.locks;
  });
  let storage = createMockCacheStorage();
  Object.defineProperty(globalThis, "caches", { configurable: true, value: { open: name => storage.open(name) } });
  const requests = t.mock.method(globalThis, "fetch", async () => new Response(sample));
  const saved = await caches.open("test-cache");
  await saved.put(url, new Response(sample));
  assert.deepEqual(await load({ offline: true }), sample);
  await saved.delete(url);
  for (let i = 0; i < 2; i++)
    await assert.rejects(load({ offline: true, allowDownload: true }), { code: "offline" });
  assert.equal(requests.mock.callCount(), 0);

  // The first caller waits. The bucket is evicted and another caller
  // restores the file in a new bucket before the waiter gets the lock.
  let first = true;
  Object.defineProperty(navigator, "locks", { configurable: true, value: {
    async request(_name, _options, work) {
      if (first) {
        first = false;
        storage = createMockCacheStorage();
        assert.deepEqual(await load({ allowDownload: true }), sample);
      }
      return work();
    },
  } });
  assert.deepEqual(await load({ allowDownload: true }), sample);
  assert.equal(first, false);
  assert.deepEqual(await load({ offline: true }), sample);
  assert.equal(requests.mock.callCount(), 1);
});
