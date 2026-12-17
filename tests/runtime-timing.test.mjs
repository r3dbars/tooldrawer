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
    assert.match(source, /,null,stats\)\);$/);
    // The stringified functions must still form a valid worker script.
    assert.doesNotThrow(() => new vm.Script(source));
  });
});

test("the compact voice reports its load time on ready", async () => {
  const events = [];
  // No crypto.subtle: the direct runtime skips the verified delivery hook.
  globalThis.self ??= {};
  const runtime = directRuntime(() => ({ kitten: async () => () => new Float32Array(1) }));
  await runtime({ kind: "voice", gpu: false, input: { quick: "kitten", prepare: true } }, e => events.push(e));
  const ready = events.find(e => e.phase === "ready");
  assert.equal(ready.gpu, false);
  assert.ok(Number.isInteger(ready.load_ms) && ready.load_ms >= 0);
});
