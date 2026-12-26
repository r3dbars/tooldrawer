import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { encodePng, sha256Hex } from "../scripts/fixtures/encoders.mjs";
import { checkJob, inject, observe, verifySaved } from "../scripts/flux-repeat.mjs";

test("repeat benchmark observes reuse, release and cancellation on the correct job", () => {
  let now = 0;
  class Worker extends EventTarget {
    postMessage(data) { this.sent = data; }
    terminate() { this.stopped = true; }
    reply(data) { this.dispatchEvent(new MessageEvent("message", { data })); }
  }
  const window = {};
  vm.runInNewContext("(" + observe.toString() + ")()", { Worker, window, performance: { now: () => now } });
  const worker = new Worker();
  const job = { action: "generate", prompt: "Synthetic teapot" };
  assert.throws(() => worker.postMessage({ ...job, allowDownload: true }), /Saved model/);
  for (const stage of ["first", "warm", "expired", "cancel", "loss", "retry"]) {
    const w = ["first", "warm"].includes(stage) ? worker : new Worker();
    window.injectLoss = stage === "loss";
    w.postMessage(job);
    now += 10;
    w.reply({ status: "Reading your description…" });
    now += 25;
    if (stage === "cancel") w.terminate();
    else if (stage === "loss") {
      assert.equal(w.sent.injectLoss, true);
      w.reply({ error: "GPU disconnected", injectedLoss: true });
    } else w.reply({ blob: {}, resident: true, reused: stage === "warm" });
    const record = window.repeatJobs.at(-1);
    assert.equal(checkJob(stage, record).workerMs, 35);
    if (stage === "warm") {
      now += 60000;
      w.reply({ released: true });
      assert.equal(record.idleMs, 60000);
      assert.throws(() => checkJob("expired", record));
    }
    if (stage === "cancel") assert.throws(() => checkJob(stage, { ...record, end: now }));
    if (stage === "loss") assert.throws(() => checkJob(stage, { ...record, lost: false }));
  }
  assert.equal(window.repeatJobs.length, 6);
  assert.ok(!JSON.stringify(window.repeatJobs).includes(job.prompt));
});

test("fault injection requires an armed job and observed device loss", async () => {
  const messages = [], signal = Promise.withResolvers();
  let destroyed = 0;
  const self = new EventTarget();
  self.postMessage = message => messages.push(message);
  const resident = { d: { lost: signal.promise, destroy() { destroyed++; } } };
  vm.runInNewContext("(" + inject.toString() + ")(() => resident.d)", { self, resident });
  const prepare = () => self.postMessage({ status: "Preparing image…" });
  prepare();
  assert.equal(destroyed, 0);
  self.dispatchEvent(new MessageEvent("message", { data: { injectLoss: true } }));
  prepare();
  prepare();
  assert.equal(destroyed, 1);
  self.postMessage({ error: "other" });
  assert.equal(messages.at(-1).injectedLoss, undefined);
  signal.resolve();
  await signal.promise;
  self.postMessage({ error: "GPU disconnected" });
  assert.equal(messages.at(-1).injectedLoss, true);
});

test("saved PNG must decode, match preview, be opaque, varied and the expected size", () => {
  const pixels = Buffer.alloc(512 * 512 * 4, 255);
  const encode = () => encodePng(512, 512, pixels);
  const verify = bytes => verifySaved(bytes, sha256Hex(bytes));
  assert.throws(() => verify(encode()), /Solid/);
  pixels[0] = 0;
  const png = encode();
  assert.equal(verify(png).bytes, png.length);
  assert.throws(() => verifySaved(png, "stale"), /preview/);
  assert.throws(() => verify(png.subarray(0, -1)), /Incomplete/);
  assert.throws(() => verify(encodePng(1, 1, pixels.subarray(0, 4))));
  pixels[3] = 0;
  assert.throws(() => verify(encode()), /transparency/);
  png[30] ^= 1;
  assert.throws(() => verify(png), /CRC/);
});
