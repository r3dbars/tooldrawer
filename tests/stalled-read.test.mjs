import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { installDelivery } from "../src/tools/delivery.js";

const url = "https://huggingface.co/onnx-community/test/resolve/main/weights";
const stride = 4 * 1024 * 1024;
const sha = bytes => createHash("sha256").update(bytes).digest();
function worker(data, fetch, gzip) {
  const parts = [];
  for (let i = 0; i < data.length; i += stride) {
    parts.push(sha(data.subarray(i, i + stride)).toString("base64"));
  }
  const weights = { bytes: data.length, gzip, parts, sha256: sha(data).toString("hex") };
  const scope = { fetch, stats: {} };
  scope.start = installDelivery({ test: { revision: "pinned", files: { weights } } }, scope, scope.stats);
  return scope;
}

test("empty chunks cannot keep an idle transfer alive", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const data = Buffer.from("voice");
  const waiting = Promise.withResolvers();
  let requests = 0, cancelled;
  const scope = worker(data, () => ++requests > 1 ? new Response(data) : new Response(new ReadableStream({
    start(controller) { controller.enqueue(data.subarray(0, 2)); },
    pull(controller) { waiting.resolve(controller); },
    cancel(reason) { cancelled = reason; },
  }, { highWaterMark: 0 })));
  const result = scope.fetch(url);
  const stream = await waiting.promise;
  t.mock.timers.tick(11000);
  stream.enqueue(new Uint8Array());
  await new Promise(setImmediate);
  t.mock.timers.tick(1000);
  await new Promise(setImmediate);
  assert.equal(cancelled?.code, "timeout");
  assert.equal(await (await result).text(), "voice");
  assert.equal(requests, 2);
});

test("raw gzip times the incoming bytes even before the first decoded byte", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const data = Buffer.from("voice");
  const wire = gzipSync(data);
  for (const stalled of [false, true]) {
    const reads = [Promise.withResolvers(), Promise.withResolvers()];
    let requests = 0, pulls = 0;
    const scope = worker(data, () => ++requests > 1 ? new Response(data) : new Response(new ReadableStream({
      start(controller) { controller.enqueue(wire.subarray(0, 2)); },
      pull(controller) { reads[pulls++].resolve(controller); },
    }, { highWaterMark: 0 })), wire.length);
    const result = scope.fetch(url);
    const first = await reads[0].promise;
    t.mock.timers.tick(7000);
    first.enqueue(wire.subarray(2, 6));
    const next = await reads[1].promise;
    t.mock.timers.tick(stalled ? 12000 : 7000);
    if (!stalled) {
      next.enqueue(wire.subarray(6));
      next.close();
    }
    assert.equal(await (await result).text(), "voice");
    assert.equal(requests, stalled ? 2 : 1);
    assert.equal(scope.stats.fallback_reason, stalled ? "mirror_timeout" : undefined);
    assert.equal(scope.stats.transfer_kb * 1024, stalled ? 6 + data.length : wire.length);
  }
});

test("missing EOF resumes at the verified block and reports completion only after recovery", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const data = Buffer.alloc(stride + 37, 7);
  data.fill(9, stride);
  const waiting = Promise.withResolvers();
  const ranges = [], progress = [];
  const scope = worker(data, (_, init) => {
    ranges.push(init.headers?.Range);
    if (ranges.length === 1) return new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(data.subarray(0, stride));
        controller.enqueue(data.subarray(stride));
      },
      pull() { waiting.resolve(); },
    }, { highWaterMark: 0 }));
    return new Response(data.subarray(stride), {
      status: 206, headers: { "Content-Range": `bytes ${stride}-${data.length - 1}/${data.length}` },
    });
  });
  scope.start.onBytes = (_, received, total) => progress.push([received, total]);
  const result = (await scope.fetch(url)).arrayBuffer();
  await waiting.promise;
  assert.deepEqual(progress, [[stride, data.length]]);
  t.mock.timers.tick(12000);
  assert.deepEqual(Buffer.from(await result), data);
  assert.deepEqual(ranges, [undefined, `bytes=${stride}-`]);
  assert.equal(scope.stats.fallback_reason, "mirror_timeout");
  assert.equal(scope.stats.transfer_kb * 1024, data.length + 37);
  assert.deepEqual(progress, [[stride, data.length], [data.length, data.length]]);
});

test("shared downloads time out on missing bytes and missing EOF, then retry cleanly", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const data = Buffer.from("voice");
  const waiting = [Promise.withResolvers(), Promise.withResolvers()];
  const calls = [], cancelled = [];
  const scope = worker(data, path => {
    const attempt = calls.length;
    calls.push(path);
    if (attempt >= 2) return new Response(data);
    return new Response(new ReadableStream({
      start(controller) { controller.enqueue(attempt ? data : data.subarray(0, 2)); },
      pull() { waiting[attempt].resolve(); },
      cancel(reason) { cancelled.push(reason); },
    }, { highWaterMark: 0 }));
  });

  const rejected = [scope.fetch(url), scope.fetch(url)].map(p => assert.rejects(p, /Model download timed out/));
  for (const [i, read] of waiting.entries()) {
    await read.promise;
    t.mock.timers.tick(12000);
    // Drain promise reactions and fail promptly if the stalled read never settles.
    await new Promise(resolve => process.nextTick(resolve));
    assert.equal(cancelled.length, i + 1);
  }
  await Promise.all(rejected);
  assert.equal(calls[1], url.replace("/main/", "/pinned/"));
  assert.equal(await (await scope.fetch(url)).text(), "voice");
  assert.equal(calls.length, 3);
  assert.equal(calls[2], calls[0]);
});

test("each read gets a fresh timeout, consumer pauses do not count as stalls, and a stalled mirror falls back cleanly", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const data = Buffer.alloc(stride + 2, 7);
  const reads = Array.from({ length: 3 }, () => Promise.withResolvers());
  let calls = 0, pulls = 0, cancelled = false, failAll = true;
  const scope = worker(data, () => {
    calls++;
    if (calls === 1) {
      return new Response(new ReadableStream({
        pull(controller) { reads[pulls++].resolve(controller); },
        cancel() { cancelled = true; },
      }, { highWaterMark: 0 }));
    }
    if (failAll) return new Response("down", { status: 404 });
    return new Response(data);
  });

  const reader = (await scope.fetch(url)).body.getReader();
  const first = reader.read();
  const start = await reads[0].promise;
  t.mock.timers.tick(11000);
  start.enqueue(data.subarray(0, 1));
  const next = await reads[1].promise;
  t.mock.timers.tick(11000);
  next.enqueue(data.subarray(1, stride));
  assert.deepEqual(Buffer.from((await first).value), data.subarray(0, stride));
  t.mock.timers.tick(60000);
  assert.equal(pulls, 2);
  assert.equal(cancelled, false);

  const stalled = assert.rejects(reader.read(), /Model download/);
  await reads[2].promise;
  t.mock.timers.tick(12000);
  await new Promise(resolve => process.nextTick(resolve));
  assert.equal(cancelled, true);
  await stalled;
  assert.equal(calls, 2, "stalled mirror fell back to pinned source before failing");

  failAll = false;
  assert.deepEqual(Buffer.from(await (await scope.fetch(url)).arrayBuffer()), data);
  assert.equal(calls, 3);
});

test("cancelling a pending body read does not start a fallback download", async () => {
  const data = Buffer.alloc(stride + 7, 3);
  const waiting = Promise.withResolvers();
  let calls = 0;
  const scope = worker(data, () => {
    if (++calls > 1) return new Response(data);
    return new Response(new ReadableStream({
      pull() { waiting.resolve(); },
    }, { highWaterMark: 0 }));
  });
  const reader = (await scope.fetch(url)).body.getReader();
  const read = reader.read();
  await waiting.promise;
  await reader.cancel();
  assert.equal((await read).done, true);
  await new Promise(setImmediate);
  assert.equal(calls, 1);
  assert.equal(scope.stats.mirror_fallback, undefined);
  assert.equal(scope.stats.dropped, undefined);
  assert.deepEqual(Buffer.from(await (await scope.fetch(url)).arrayBuffer()), data);
  assert.equal(calls, 2);
});

test("cancelling during recovery aborts the replacement request before it can retry", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const data = Buffer.alloc(stride + 7, 4);
  const waiting = Promise.withResolvers();
  let calls = 0;
  const scope = worker(data, (_, { signal }) => {
    if (++calls === 1) return new Response(data.subarray(0, stride));
    waiting.resolve(signal);
    return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
  });
  const reader = (await scope.fetch(url)).body.getReader();
  assert.deepEqual(Buffer.from((await reader.read()).value), data.subarray(0, stride));
  const read = reader.read();
  const replacement = await waiting.promise;
  await reader.cancel();
  assert.equal((await read).done, true);
  assert.equal(replacement.aborted, true);
  await new Promise(setImmediate);
  t.mock.timers.tick(500);
  await new Promise(setImmediate);
  assert.equal(calls, 2);
  assert.equal(scope.stats.dropped, undefined);
});

test("abort during the storage probe prevents the first request", async () => {
  const data = Buffer.alloc(stride + 1, 5);
  const opened = Promise.withResolvers();
  const storage = Promise.withResolvers();
  const controller = new AbortController();
  let calls = 0;
  const scope = worker(data, () => { calls++; return new Response(data); });
  scope.caches = { open() { opened.resolve(); return storage.promise; } };
  const request = scope.fetch(url, { signal: controller.signal });
  await opened.promise;
  controller.abort();
  storage.resolve({});
  await assert.rejects(request, { name: "AbortError" });
  assert.equal(calls, 0);
});
