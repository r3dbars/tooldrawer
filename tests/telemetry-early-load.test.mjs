// What the website reports for a model it loads when a tool opens, before the
// person has given it anything: one timeline, no run and no first value until
// there is a file, and a recovery rather than a failure when it goes wrong.
import test from "node:test";
import assert from "node:assert/strict";
import { infer, preload, prepareModel } from "../src/tools/inference.js";
import { hold, release } from "../src/tools/warm.js";
import { firstValue, inputGiven, onDiagnostic } from "../src/ui/metrics.js";

const sleep = (ms = 0) => new Promise((r) => setTimeout(r, ms));
class FakeWorker extends EventTarget {
  postMessage() {}
  terminate() {}
  // The page's own listener hears a note before the job does.
  reply(data) {
    this.dispatchEvent(new MessageEvent("message", { data }));
    this.onmessage?.({ data });
  }
}
// One open Upscaler with a stand-in worker. The worker's notes are the ones
// compact-worker.js, cutout-gpu.js and inference() send.
function open(t) {
  let worker;
  const entries = [], saved = [globalThis.Worker, URL.createObjectURL, URL.revokeObjectURL];
  globalThis.Worker = class extends FakeWorker { constructor() { super(); worker = this; } };
  URL.createObjectURL = () => "blob:synthetic";
  URL.revokeObjectURL = () => {};
  const stop = onDiagnostic((e) => entries.push(e));
  hold("upscale");
  t.after(() => {
    stop();
    release("upscale");
    [globalThis.Worker, URL.createObjectURL, URL.revokeObjectURL] = saved;
  });
  const context = (extra) => ({ signal: new AbortController().signal, status() {}, tool: { id: "upscale" }, ...extra });
  const of = (event) => entries.filter((e) => e.event === event);
  return {
    entries, of, context,
    stages: () => of("model_load").map((e) => e.action),
    async say(...notes) { for (const note of notes) { await sleep(); worker.reply(note); } await sleep(); },
    preload: (ctx = context({ preloadOnly: true })) => preload(ctx, "upscale"),
    job(ctx = context()) {
      inputGiven("upscale", "file");
      return infer(ctx, "upscale", new Uint8Array(4)).then(() => firstValue("upscale", "first_result", { warm: ctx.warm }));
    },
  };
}
const LOADING = { status: "Loading the local model…" }, LOADED = { loaded: true, cache: false };
const LOAD = ["start", "fetch_start", "cache_miss", "fetch_done", "session_created", "ready"];

test("a model that loads on open and is never used is one load and nothing else", async (t) => {
  const page = open(t), loading = page.preload();
  await page.say(LOADING, LOADED);
  await loading;
  assert.deepEqual(page.stages(), LOAD);
  // The page also says once whether it chose the GPU or the CPU (upscaleRunner).
  assert.deepEqual(page.of("capability").map((e) => e.action), ["backend"]);
  assert.deepEqual([...new Set(page.entries.map((e) => e.event))], ["capability", "model_load"]);
  assert.ok(page.of("model_load").every((e) => e.fields.run === undefined));
});

test("a file after that load is warm, joins it by ID and starts no second one", async (t) => {
  const page = open(t), loading = page.preload();
  await page.say(LOADING, LOADED);
  await loading;
  const job = page.job();
  await page.say({ result: "done" });
  await job;
  assert.deepEqual(page.stages(), [...LOAD, "first_infer"]);
  const loads = new Set(page.of("model_load").map((e) => e.fields.load)), { fields } = page.of("ttfv")[0];
  assert.deepEqual([loads.size, loads.has(fields.load), fields.warm, fields.cache], [1, true, true, undefined]);
});

test("asking again for a model that is ready reports nothing", async (t) => {
  const page = open(t), first = page.preload();
  await page.say(LOADING, LOADED);
  await first;
  const again = page.preload();
  await page.say(LOADED);
  await again;
  assert.deepEqual(page.stages(), LOAD);
});

test("a failed early load is a recovery, and the job's own failure is not", async (t) => {
  const page = open(t), broken = { error: "Failed to fetch", errorName: "TypeError", errorStage: "model_fetch" };
  const loading = assert.rejects(page.preload());
  await page.say(LOADING, broken);
  await loading;
  const job = assert.rejects(page.job());
  await page.say(LOADING, broken);
  await job;
  const failed = page.of("model_load").filter((e) => e.action === "failed"), errors = page.of("error");
  assert.deepEqual(failed.map((e) => e.fields.fallback), [true, undefined]);
  assert.deepEqual(errors.map((e) => [e.action, e.fields.fallback]), [["model_fetch", true], ["model_fetch", undefined]]);
  assert.equal(new Set(failed.map((e) => e.fields.load)).size, 2);
});

test("Cancel ends the early load once, and is not an error", async (t) => {
  const page = open(t), stop = new AbortController();
  const loading = assert.rejects(page.preload(page.context({ preloadOnly: true, signal: stop.signal })));
  await page.say(LOADING);
  stop.abort();
  await loading;
  assert.deepEqual(page.stages(), ["start", "fetch_start", "cancelled"]);
  assert.deepEqual([page.of("error").length, page.of("run_finished").length], [0, 0]);
});

// Chat panels only prepare a saved model, so the file can arrive mid-preparation.
test("a job that waits for a preparation is not warm", async (t) => {
  const page = open(t);
  release("upscale");
  prepareModel("upscale", "upscale");
  await sleep();
  const job = page.job();
  await page.say({ prepare: true, loaded: true, cache: true }, { result: "done" });
  await job;
  assert.deepEqual(page.stages(), ["start", "cache_hit", "session_created", "ready", "first_infer"]);
  assert.equal(page.of("ttfv")[0].fields.warm, false);
});

test("a preparation that downloaded from another host says why", async (t) => {
  const page = open(t);
  release("upscale");
  prepareModel("upscale", "upscale", true);
  await sleep();
  await page.say({ prepare: true, fetching: true }, { prepare: true, loaded: true, cache: false, fallback_reason: "mirror_timeout" });
  const ready = page.of("model_load").at(-1);
  assert.deepEqual([ready.action, ready.fields.mirror_fallback, ready.fields.fallback_reason], ["ready", true, "mirror_timeout"]);
});
