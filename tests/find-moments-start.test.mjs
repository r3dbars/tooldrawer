// What Find Video Moments says, and reports, when its model cannot start.
import assert from "node:assert/strict";
import test from "node:test";
import { createMomentsWorker, serializeFailure } from "../src/tools/find-moments/worker.js";
import { drawerRecovery } from "../src/tools/studio-recovery.js";

test("a model that cannot start is not reported as a failed download", async () => {
  const tokenizer = new TextEncoder().encode(JSON.stringify({ model: { vocab: {}, merges: [] } }));
  const start = async (thrown, fetchAsset) => {
    const handle = createMomentsWorker({
      runtime: async () => ({ InferenceSession: { create: async () => { throw thrown; } } }),
      fetchAsset: fetchAsset ?? (async file => file.endsWith("tokenizer.json") ? tokenizer : new Uint8Array(3)),
      post: () => {},
    });
    const error = await handle({ type: "init", base: "https://example.com/" }).then(() => null, e => e);
    const failure = serializeFailure(error, "model_fetch");
    return { ...failure, said: drawerRecovery(failure, { id: "find-moments", noun: "video", source: "sample", videoTool: true }).message };
  };
  const memory = await start(new RangeError("Out of memory"));
  assert.deepEqual([memory.stage, memory.code], ["model_session", "out_of_memory"]);
  assert.match(memory.said, /^The model stopped\. Close other tabs/);
  // The runtime can throw a bare number.
  const other = await start(1234);
  assert.deepEqual([other.stage, other.code], ["model_session", "session_failed"]);
  assert.match(other.said, /^The model stopped\./);
  const lost = await start(new Error("no available backend found. ERR: [wasm] TypeError: Failed to fetch"));
  assert.equal(lost.stage, "model_fetch");
  assert.match(lost.said, /Check your connection/);
  const download = await start(null, async () => { throw Object.assign(new Error("Download failed"), { code: "fetch_failed" }); });
  assert.equal(download.stage, "model_fetch");
  assert.match(download.said, /Check your connection/);
});
