import test from "node:test";
import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { createLocalModelJob, localModelProgress, modelJobStatus } from "../src/tools/local-model-job.js";
import { realUpscale, tilePlan } from "../src/tools/real-upscale.js";

const progress = (completed, total, unit = "tiles") => ({ type: "progress", stage: "run", unit, completed, total });
const abortError = { name: "AbortError" };

function fixture(read) {
  const workers = [], events = [];
  const job = createLocalModelJob(() => {
    const worker = {
      stops: 0,
      terminate() { this.stops++; },
      postMessage(request, transfer) {
        this.request = structuredClone(request, { transfer });
        // Retain callbacks to simulate events in the queue before termination.
        const { onmessage, onerror, onmessageerror } = this;
        this.send = data => onmessage({ data });
        this.crash = () => onerror({});
        this.unreadable = () => onmessageerror({});
      },
    };
    workers.push(worker);
    return worker;
  }, read);
  const run = (signal, id = 1) => job.run({ id }, { signal, onProgress: event => events.push(event) });
  return { job, run, workers, events };
}

function released(worker, signal) {
  assert.equal(worker.stops, 1);
  assert.deepEqual([worker.onmessage, worker.onerror, worker.onmessageerror], [null, null, null]);
  if (signal) assert.equal(getEventListeners(signal, "abort").length, 0);
}

test("packed, raw, runtime and cached reads keep their own units and omit private fields", () => {
  const completed = 2 ** 33, total = completed + 1;
  assert.deepEqual(localModelProgress({ transfer: { packed: true, received: completed, total,
    wireBytes: 1700, edit: true, source: "example.com" } }),
    { stage: "unpack", unit: "bytes", completed, total, wireBytes: 1700, edit: true });
  assert.deepEqual(localModelProgress({ transfer: { received: 0, total, runtime: true } }),
    { stage: "download", unit: "bytes", completed: 0, total, runtime: true });
  const message = { type: "progress", stage: "download", received: 10, total: 20, fraction: 0.075 };
  assert.deepEqual(localModelProgress({ ...message, downloading: true }),
    { stage: "download", unit: "bytes", completed: 10, total: 20 });
  assert.deepEqual(localModelProgress({ ...message, downloading: false }), { stage: "load" });
  // The speaker worker omits transfer on a cache hit, even at fraction 0.15.
  assert.deepEqual(localModelProgress({ type: "progress", stage: "download", fraction: 0.15 }), { stage: "load" });
  assert.deepEqual(localModelProgress({ type: "progress", stage: "model_session", fraction: 1 }), { stage: "load" });
  assert.deepEqual(localModelProgress({ activity: true, status: "Step 2 of 4" }), { activity: true });
  assert.equal(localModelProgress({ status: "Step 2 of 4", fraction: 0.5 }), undefined);
});

test("unknown totals retain counts, impossible counts and unrecognized units stay indeterminate", () => {
  assert.deepEqual(localModelProgress({ transfer: { received: 8, wireBytes: -1 } }),
    { stage: "download", unit: "bytes", completed: 8 });
  for (const message of [progress(-1, 2), progress(3, 2), progress(1.5, 2), progress("1", 2),
    progress(0, 0), progress(1, Infinity), progress(1, 2 ** 53), progress(NaN, 5), progress(1, 2, "prompt")])
    assert.deepEqual(localModelProgress(message), { stage: "run" });
  assert.deepEqual(localModelProgress({ transfer: { received: 15, total: 10 } }), { stage: "download" });
  assert.equal(localModelProgress({ ...progress(1, 2), stage: "private text" }), undefined);
});

test("drawer gets only measured fractions and keeps wire traffic out of the unpacking meter", () => {
  const calls = [];
  const report = modelJobStatus({ status: (...args) => calls.push(args) },
    { run: "Enlarging", unpack: "Unpacking", download: "Downloading" });
  for (const data of [
    { transfer: { received: 1 } }, { transfer: { unpacking: true, received: 7, total: 9, wireBytes: 3, runtime: true } },
    progress(0, 4), progress(3, 4), progress(4, 4), { activity: true },
  ]) report(localModelProgress(data));
  assert.deepEqual(calls, [
    ["Downloading", undefined], ["Unpacking", undefined, { received: 7, total: 9, unpacking: true, runtime: true }],
    ["Enlarging", 0], ["Enlarging", 0.75], ["Enlarging", undefined],
  ]);
});

test("cancel A, immediately start B with the same id and ignore every late callback from A", async () => {
  const { job, run, workers, events } = fixture();
  const a = new AbortController(), b = new AbortController();
  const old = run(a.signal);
  workers[0].send(progress(0, 5));
  job.cancel();
  const current = run(b.signal);
  released(workers[0], a.signal);
  a.abort();
  workers[1].send({ id: 2, ...progress(4, 5) });
  workers[1].send({ id: 2, result: "wrong" });
  workers[1].send({ id: 1, ...progress(1, 2) });
  workers[0].send(progress(5, 5));
  workers[0].send({ id: 1, result: "old" });
  workers[0].send({ error: "old" });
  workers[0].crash();
  workers[0].unreadable();
  assert.equal(workers[1].stops, 0);
  workers[1].send({ id: 1, result: "new" });
  workers[1].send(progress(2, 2));
  workers[1].crash();
  await assert.rejects(old, abortError);
  assert.equal(await current, "new");
  assert.deepEqual(events, [
    { stage: "run", unit: "tiles", completed: 0, total: 5 },
    { stage: "run", unit: "tiles", completed: 1, total: 2 },
  ]);
  released(workers[1], b.signal);
});

test("replacement, external abort and disposal release only the current job", async () => {
  const { job, workers, run, events } = fixture();
  const controller = new AbortController();
  const old = run(controller.signal);
  const current = run(controller.signal);
  await assert.rejects(old, abortError);
  assert.equal(getEventListeners(controller.signal, "abort").length, 1);
  controller.abort();
  workers[1].send({ transfer: { received: 2, total: 3 } });
  workers[1].send({ result: "too late" });
  await assert.rejects(current, abortError);
  await assert.rejects(run(controller.signal), abortError);
  const last = run();
  job.dispose();
  job.dispose();
  await assert.rejects(last, abortError);
  await assert.rejects(run(), abortError);
  assert.equal(workers.length, 3);
  for (const worker of workers) released(worker, controller.signal);
  assert.deepEqual(events, []);
});

test("worker errors, unreadable replies, adapter exceptions and failed posts all clean up", async () => {
  const { workers, run, job } = fixture(data => {
    if (data.invalid) throw new RangeError("Bad dimensions");
    return data;
  });
  const { signal } = new AbortController();
  for (const fail of [w => w.crash(), w => w.unreadable(), w => w.send({ failure: { message: "private" } }),
    w => w.send({ error: "private", result: "discard" }), w => w.send({ type: "done" }), w => w.send({ invalid: true })]) {
    const pending = run(signal);
    const worker = workers.at(-1);
    fail(worker);
    worker.send({ result: "late" });
    await assert.rejects(pending, e => e instanceof RangeError || e.code === "worker_failed" && !e.message.includes("private"));
    released(worker, signal);
  }
  await assert.rejects(job.run({ uncloneable() {} }, { signal }), { name: "DataCloneError" });
  released(workers.at(-1), signal);
});

test("progress may cancel synchronously or throw without leaving a worker running", async () => {
  const { job, workers } = fixture();
  const first = job.run({}, { onProgress: job.cancel });
  workers[0].send(progress(1, 3));
  await assert.rejects(first, abortError);
  const second = job.run({}, { onProgress() { throw Error("Display closed"); } });
  workers[1].send(progress(1, 3));
  workers[1].send({ result: 0 });
  assert.equal(await second, 0);
  for (const worker of workers) released(worker);
});

test("cancellation inside the worker factory releases the worker before it gets input", async () => {
  let posts = 0, stops = 0;
  const job = createLocalModelJob(() => {
    job.cancel();
    return {
      postMessage() { posts++; this.onmessage({ data: { result: "unexpected" } }); },
      terminate() { stops++; },
    };
  });
  await assert.rejects(job.run({}), abortError);
  assert.deepEqual([posts, stops], [0, 1]);
});

test("a failed factory leaves the consumer reusable and a pre-aborted request leaves it alone", async () => {
  const { signal } = new AbortController();
  await assert.rejects(createLocalModelJob(() => null).run({}, { signal }), { code: "worker_failed" });
  assert.equal(getEventListeners(signal, "abort").length, 0);
  let worker;
  const job = createLocalModelJob(() => {
    if (!worker) {
      worker = { postMessage() {}, terminate() {} };
      throw new Error("Unavailable");
    }
    return worker;
  }, data => data.blob ? { result: data.blob } : data);
  await assert.rejects(job.run({}), /Unavailable/);
  const pending = job.run({});
  await assert.rejects(job.run({}, { signal: AbortSignal.abort() }), abortError);
  worker.onmessage({ data: { blob: new Blob(["ok"]) } });
  assert.equal(await (await pending).text(), "ok");
});

test("upscaler counts completed tiles, transfers pixels and returns the full synthetic RGB result", async () => {
  const { job, workers, events } = fixture();
  const width = 389, height = 1, rgb = new Uint8Array(width * height * 4).fill(51);
  const pending = job.run({ width, height, rgb }, { transfer: [rgb.buffer], onProgress: e => events.push(e) });
  assert.equal(rgb.byteLength, 0);
  const [worker] = workers;
  const ort = { Tensor: class { constructor(_type, data) { this.data = data; } } };
  const session = {
    inputNames: ["input"], outputNames: ["output"],
    run: ({ input }) => ({ output: { data: new Float32Array(input.data.length * 16).fill(input.data[0]) } }),
  };
  const result = await realUpscale(worker.request, ort, session,
    (tile, total) => worker.send(progress(tile - 1, total)), tilePlan);
  worker.send({ result });
  assert.deepEqual(await pending, new Uint8ClampedArray(width * height * 48).fill(51));
  assert.deepEqual(events, [0, 1].map(completed => ({ stage: "run", unit: "tiles", completed, total: 2 })));
  released(worker);
});
