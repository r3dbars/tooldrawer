import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { makeWorker, directRuntime } from "../src/tools/engine-runtime.js";

test("worker source shares one stats object with delivery and the runtime", () => {
  let blob;
  const restore = { url: URL.createObjectURL, revoke: URL.revokeObjectURL, worker: globalThis.Worker };
  URL.createObjectURL = value => { blob = value; return "blob:synthetic"; };
  URL.revokeObjectURL = () => {};
  globalThis.Worker = class { constructor(url) { this.url = url; } };
  try {
    makeWorker(null);
  } finally {
    URL.createObjectURL = restore.url;
    URL.revokeObjectURL = restore.revoke;
    globalThis.Worker = restore.worker;
  }
  return blob.text().then(source => {
    assert.match(source, /const stats = \{\};/);
    assert.match(source, /\(files,self,stats,async function cachedKokoroQ8\(/);
    assert.match(source, /,null,stats,async function dropDamaged\(/);
    // The stringified functions must still form a valid worker script.
    assert.doesNotThrow(() => new vm.Script(source));
  });
});

test("the compact voice reports its load time on ready", async () => {
  const events = [];
  globalThis.self ??= { fetch: async () => assert.fail("no network for the compact voice") };
  const runtime = directRuntime(() => ({ kitten: async () => () => new Float32Array(1) }));
  await runtime({ kind: "voice", gpu: false, input: { quick: "kitten", prepare: true } }, e => events.push(e));
  const ready = events.find(e => e.phase === "ready");
  assert.equal(ready.gpu, false);
  assert.ok(Number.isInteger(ready.load_ms) && ready.load_ms >= 0);
});

test("without Web Crypto the direct runtime refuses model files instead of loading them unverified", async t => {
  const calls = [];
  const descriptors = { self: Object.getOwnPropertyDescriptor(globalThis, "self"), crypto: Object.getOwnPropertyDescriptor(globalThis, "crypto") };
  t.after(() => {
    for (const [key, descriptor] of Object.entries(descriptors)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });
  Object.defineProperty(globalThis, "crypto", { value: {}, configurable: true });
  const scope = { fetch: async url => { calls.push(url); return new Response("unverified"); } };
  Object.defineProperty(globalThis, "self", { value: scope, configurable: true, writable: true });
  // A fresh module copy, so this document installs delivery on this scope.
  const { directRuntime: fresh } = await import("../src/tools/engine-runtime.js?no-subtle");
  fresh(null);
  const weights = "https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main/onnx/model_quantized.onnx";
  await assert.rejects(scope.fetch(weights), { code: "not_supported", message: /download/ });
  assert.deepEqual(calls, []);
});
