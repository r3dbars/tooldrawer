import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { installDelivery } from "../src/tools/delivery.js";

const url = "https://huggingface.co/onnx-community/test/resolve/main/weights";
const stride = 4 * 1024 * 1024;
const sha = bytes => createHash("sha256").update(bytes).digest();
function worker(data, fetch) {
  const parts = [];
  for (let i = 0; i < data.length; i += stride) {
    parts.push(sha(data.subarray(i, i + stride)).toString("base64"));
  }
  const weights = { bytes: data.length, parts, sha256: sha(data).toString("hex") };
  const scope = { fetch };
  installDelivery({ test: { revision: "pinned", files: { weights } } }, scope);
  return scope;
}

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
