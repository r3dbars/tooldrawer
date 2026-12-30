import test from "node:test";
import assert from "node:assert/strict";
import { cachedKokoroQ8 } from "../src/tools/kokoro-patch.js";
import lock from "../src/tools/model-files.json" with { type: "json" };

const q8 = lock["Kokoro-82M-v1.0-ONNX"].files["onnx/model_quantized.onnx"];

// Let the caller decide when fetch settles, even after the request is aborted.
async function startPatch(t, stats, signal) {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  t.mock.method(performance, "now", () => Date.now());
  const started = Promise.withResolvers(), headers = Promise.withResolvers();
  const result = cachedKokoroQ8(q8.sha256, {
    crypto,
    caches: { open: async () => ({ match: async () => new Response(new Uint8Array(1)) }) },
    fetch(_url, options) {
      started.resolve(options.signal);
      return headers.promise;
    },
  }, signal, stats);
  return { result, headers, request: await started.promise };
}

test("cancelling before Kokoro patch headers adds only the wait until abort", async t => {
  const caller = new AbortController(), stats = { download_ms: 7, transfer_kb: 2, verify_ms: 3 };
  const { result, headers, request } = await startPatch(t, stats, caller.signal);
  t.mock.timers.tick(23);
  caller.abort(new Error("cancelled"));
  assert.equal(request.aborted, true);
  t.mock.timers.tick(100);
  headers.reject(request.reason);
  await assert.rejects(result, error => error === caller.signal.reason);
  assert.deepEqual(stats, { download_ms: 30, transfer_kb: 2, verify_ms: 3 });
});

test("a late Kokoro patch body cannot turn cancellation into a completed transfer", async t => {
  const caller = new AbortController(), stats = {};
  const { result, headers } = await startPatch(t, stats, caller.signal);
  const reading = Promise.withResolvers(), body = Promise.withResolvers();
  t.mock.timers.tick(5);
  headers.resolve({ ok: true, arrayBuffer() {
    reading.resolve();
    return body.promise;
  } });
  await reading.promise;
  t.mock.timers.tick(12);
  caller.abort();
  t.mock.timers.tick(100);
  body.resolve(new ArrayBuffer(1));
  await assert.rejects(result, { name: "AbortError" });
  assert.deepEqual(stats, { download_ms: 17 });
});

test("a stalled Kokoro patch counts 12 seconds once and ignores late headers", async t => {
  const stats = {};
  const { result, headers, request } = await startPatch(t, stats);
  t.mock.timers.tick(11999);
  assert.equal(request.aborted, false);
  t.mock.timers.tick(1);
  assert.equal(request.aborted, true);
  t.mock.timers.tick(100);
  const arrayBuffer = t.mock.fn(() => new ArrayBuffer(1));
  headers.resolve({ ok: true, arrayBuffer });
  assert.equal(await result, undefined);
  assert.equal(arrayBuffer.mock.callCount(), 0);
  assert.deepEqual(stats, { download_ms: 12000, compact: "patch_stalled" });
});
