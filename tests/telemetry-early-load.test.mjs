// What a model load that starts with the press of Choose reports: one start and
// one end, timed from Choose, `transfer: "early"` where bytes were downloaded,
// and `warm: false` for a job that had to wait for it.
import test from "node:test";
import assert from "node:assert/strict";
import { fetchModel, infer, prepareModel } from "../src/tools/inference.js";
import { release } from "../src/tools/warm.js";
import { firstValue, inputGiven, onDiagnostic } from "../src/ui/metrics.js";
import { eventSchema } from "../src/worker/observability.js";

const sleep = (ms = 0) => new Promise((r) => setTimeout(r, ms));
class FakeWorker extends EventTarget {
  postMessage() {}
  terminate() {}
  reply(data) {
    this.dispatchEvent(new MessageEvent("message", { data }));
    this.onmessage?.({ data });
  }
}
// One open Upscaler with a stand-in worker. The worker's notes are the ones
// compact-worker.js, cutout-gpu.js and inference() send.
async function open(t) {
  let worker;
  const entries = [], saved = [globalThis.Worker, URL.createObjectURL, URL.revokeObjectURL];
  globalThis.Worker = class extends FakeWorker { constructor() { super(); worker = this; } };
  URL.createObjectURL = () => "blob:synthetic";
  URL.revokeObjectURL = () => {};
  const stop = onDiagnostic((e) => entries.push(e));
  t.after(() => {
    stop();
    release("upscale");
    [globalThis.Worker, URL.createObjectURL, URL.revokeObjectURL] = saved;
  });
  prepareModel("upscale", "upscale");
  await sleep();
  const ctx = { signal: new AbortController().signal, status() {}, tool: { id: "upscale" } };
  return {
    say: (data) => worker.reply(data),
    async choose() {
      fetchModel("upscale", "upscale");
      await sleep();
      worker.reply({ prepare: true, fetching: true });
    },
    file() {
      inputGiven("upscale", "file");
      return infer(ctx, "upscale", new Uint8Array(4));
    },
    // The job's result, then what the page sent about its load and first value.
    async result(job) {
      await sleep();
      worker.reply({ result: "done" });
      assert.equal(await job, "done");
      firstValue("upscale", "first_result", { warm: ctx.warm });
      const loads = entries.filter((e) => e.event === "model_load"), of = (action) => loads.filter((e) => e.action === action);
      for (const once of ["start", "ready", "first_infer"]) assert.equal(of(once).length, 1, once);
      assert.equal(new Set(loads.map((e) => e.fields.load)).size, 1, "one load ID");
      const ttfv = entries.find((e) => e.event === "ttfv").fields;
      assert.equal(ttfv.load, loads[0].fields.load, "the first value names its load");
      return { stages: loads.map((e) => e.action), looked: (of("cache_miss")[0] ?? of("cache_hit")[0]).fields, ready: of("ready")[0].fields, ttfv };
    },
  };
}
const LOADED = { prepare: true, loaded: true, cache: false };

test("early is a fixed label the collector accepts, not a new field", () => {
  assert.ok(eventSchema.options.transfer.includes("early"));
});

test("a load that ends before the file is timed from Choose, not from the page open", async (t) => {
  const tool = await open(t);
  await sleep(250);
  await tool.choose();
  const began = performance.now();
  await sleep(20);
  tool.say(LOADED);
  const took = performance.now() - began;
  const { looked, ready, ttfv } = await tool.result(tool.file());
  assert.deepEqual([looked.cache, looked.transfer], [false, "early"]);
  assert.ok(ready.load_ms <= took + 5, `load_ms ${ready.load_ms}, but the load took ${Math.round(took)} ms`);
  assert.ok(Math.abs(ready.load_ms - ready.session_ms) <= 5);
  assert.deepEqual([ttfv.warm, ttfv.cache, ttfv.transfer], [true, undefined, undefined]);
});

test("a job that joins the download is not warm, and its first value says early", async (t) => {
  const tool = await open(t);
  await tool.choose();
  const job = tool.file();
  await sleep();
  tool.say({ status: "Loading model · 4 MB" });
  tool.say(LOADED);
  tool.say({ loaded: true, cache: false });
  const { stages, looked, ttfv } = await tool.result(job);
  assert.deepEqual(stages, ["start", "fetch_start", "cache_miss", "fetch_done", "session_created", "ready", "first_infer"]);
  assert.equal(looked.transfer, "early");
  assert.deepEqual([ttfv.warm, ttfv.cache, ttfv.transfer], [false, false, "early"]);
});

// The weights are here but the session is still starting: no more "Loading" status.
test("a job that arrives while the session starts is not warm either, and the load is sent once", async (t) => {
  const tool = await open(t);
  await tool.choose();
  const job = tool.file();
  await sleep();
  tool.say(LOADED);
  tool.say({ loaded: true, cache: false });
  const { stages, ttfv } = await tool.result(job);
  assert.deepEqual(stages, ["start", "cache_miss", "session_created", "ready", "first_infer"]);
  assert.deepEqual([ttfv.warm, ttfv.cache, ttfv.transfer], [false, false, "early"]);
});

test("a dropped file's own download and a saved model are never called early", async (t) => {
  await t.test("download by the job", async (t) => {
    const tool = await open(t), job = tool.file();
    await sleep();
    tool.say({ status: "Loading the local model…" });
    tool.say({ loaded: true, cache: false });
    const { looked, ttfv } = await tool.result(job);
    assert.deepEqual([looked.cache, looked.transfer, ttfv.warm, ttfv.cache, ttfv.transfer], [false, undefined, false, false, undefined]);
  });
  await t.test("saved model", async (t) => {
    const tool = await open(t);
    tool.say({ prepare: true, loaded: true, cache: true });
    const { looked, ttfv } = await tool.result(tool.file());
    assert.deepEqual([looked.cache, looked.transfer, ttfv.warm], [true, undefined, true]);
  });
});
