import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { brotliDecompressSync } from "node:zlib";
import { cachedKokoroQ8 } from "../src/tools/kokoro-patch.js";
import lock from "../src/tools/model-files.json" with { type: "json" };

const files = lock["Kokoro-82M-v1.0-ONNX"].files;
const fp = files["onnx/model.onnx"], q8 = files["onnx/model_quantized.onnx"];
const wire = readFileSync(new URL("../public/voice/32c7d09e86ad.br", import.meta.url));
const patch = brotliDecompressSync(wire);

test("Kokoro patch is pinned and sent only for an accessible base and explicit Q8 load", async () => {
  assert.equal(wire.length, 56487);
  const calls = [];
  const scope = {crypto, fetch: url => calls.push(url)};
  const run = () => cachedKokoroQ8(q8.sha256, scope);
  assert.equal(await run(), undefined);
  scope.caches = {open: async () => ({match: async () => undefined})};
  assert.equal(await run(), undefined);
  Object.defineProperty(scope, "caches", {get() { calls.push("denied"); throw Error("opaque"); }});
  await cachedKokoroQ8(fp.sha256, scope);
  scope.onlyCachedModels = true;
  await run();
  assert.deepEqual(calls, []);
  scope.onlyCachedModels = false;
  assert.equal(await run(), undefined);
  assert.deepEqual(calls, ["denied"]);
});

function fixture(base, response) {
  const calls = [];
  const scope = {
    crypto,
    caches: {open: async name => ({match: async url => {
      calls.push([name,url]);
      return new Response(base);
    }})},
    fetch: async (url, opts) => {
      calls.push([url, opts.credentials, opts.referrerPolicy, opts.integrity]);
      return response(opts.signal);
    },
  };
  return {run: signal => cachedKokoroQ8(q8.sha256,scope,signal), calls};
}

test("even without native integrity enforcement, corrupt patch bytes cannot drive conversion", async () => {
  const bad = Buffer.from(patch);
  bad[bad.length-1] ^= 1;
  let cancelled = false, read = false;
  const base = new ReadableStream({pull(){read=true;},cancel(){cancelled=true;}},{highWaterMark:0});
  const {run,calls} = fixture(base, () => new Response(bad));
  assert.equal(await run(), undefined);
  assert.equal(read, false);
  assert.equal(cancelled, true);
  assert.deepEqual(calls, [
    ["transformers-cache","https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main/onnx/model.onnx"],
    ["https://tooldrawer.app/voice/32c7d09e86ad.bin","omit","no-referrer",
      "sha256-"+createHash("sha256").update(patch).digest("base64")],
  ]);
});

test("a bad base of the right length never produces usable weights", async () => {
  const chunk = new Uint8Array(1024*1024);
  let remaining = fp.bytes;
  const body = new ReadableStream({pull(controller) {
    const part = chunk.subarray(0, remaining);
    controller.enqueue(part);
    remaining -= part.length;
    if (!remaining) controller.close();
  }});
  const {run} = fixture(body, () => new Response(patch));
  assert.equal(await run(), undefined);
  assert.equal(remaining, 0);
});

test("cancelling the conversion aborts the patch request without a fallback download", async () => {
  const controller = new AbortController();
  let aborted = false;
  const {run} = fixture(new Uint8Array(1), signal => {
    controller.abort();
    aborted = signal.aborted;
    signal.throwIfAborted();
  });
  await assert.rejects(run(controller.signal), {name:"AbortError"});
  assert.equal(aborted, true);
});

// A cached base whose reads wait until the test releases them.
function heldBase() {
  const held = {cancelled: false, pending: null};
  held.body = new ReadableStream({
    pull: controller => new Promise(resolve => { held.pending = {controller, resolve}; }),
    cancel() { held.cancelled = true; },
  }, {highWaterMark: 0});
  held.waiting = async () => {
    while (!held.pending && !held.cancelled) await new Promise(resolve => setImmediate(resolve));
    const pending = held.pending;
    held.pending = null;
    return pending;
  };
  return held;
}

test("slow cached reads that keep moving are not cut off by a total time limit", async t => {
  t.mock.timers.enable({apis: ["setTimeout"]});
  const held = heldBase(), stats = {};
  const result = cachedKokoroQ8(q8.sha256, {crypto,
    caches: {open: async () => ({match: async () => new Response(held.body)})},
    fetch: async () => new Response(patch)}, undefined, stats);
  // Three reads, each just under the limit, take longer than 12 s in total.
  for (let i = 0; i < 3; i++) {
    const read = await held.waiting();
    assert.ok(read, "the read is still pending");
    t.mock.timers.tick(11900);
    read.controller.enqueue(new Uint8Array(1024));
    read.resolve();
  }
  // The base then ends early, which falls back without a stall reason.
  const last = await held.waiting();
  last.controller.close();
  last.resolve();
  assert.equal(await result, undefined);
  assert.equal(held.cancelled, false);
  assert.equal(stats.compact, undefined);
});

test("a cached read that stalls for 12 s falls back and records a fixed reason", async t => {
  t.mock.timers.enable({apis: ["setTimeout"]});
  const held = heldBase(), stats = {};
  const result = cachedKokoroQ8(q8.sha256, {crypto,
    caches: {open: async () => ({match: async () => new Response(held.body)})},
    fetch: async () => new Response(patch)}, undefined, stats);
  assert.ok(await held.waiting());
  t.mock.timers.tick(12000);
  assert.equal(await result, undefined);
  assert.equal(held.cancelled, true);
  assert.equal(stats.compact, "patch_stalled");
});

test("a patch download that stalls for 12 s is aborted", async t => {
  t.mock.timers.enable({apis: ["setTimeout"]});
  const stats = {};
  let started;
  const fetching = new Promise(resolve => { started = resolve; });
  const result = cachedKokoroQ8(q8.sha256, {crypto,
    caches: {open: async () => ({match: async () => new Response(new Uint8Array(1))})},
    fetch: (_url, {signal}) => new Promise((_, reject) => {
      started();
      signal.addEventListener("abort", () => reject(signal.reason));
    })}, undefined, stats);
  await fetching;
  t.mock.timers.tick(12000);
  assert.equal(await result, undefined);
  assert.equal(stats.compact, "patch_stalled");
});
