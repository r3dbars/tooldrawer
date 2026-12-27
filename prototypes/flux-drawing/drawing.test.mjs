import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createDrawing } from "./drawing.mjs";

const source = readFileSync(new URL("../../public/flux/engine.js", import.meta.url), "utf8");
const blob = new Blob(["finished"], { type: "image/png" });

function harness(t) {
  const motion = Object.assign(new EventTarget(), { matches: true });
  const document = new EventTarget();
  for (const [name, value] of Object.entries({ document, matchMedia: () => motion,
    ImageData: class { constructor(data) { this.data = data; } } })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() => original ? Object.defineProperty(globalThis, name, original) : delete globalThis[name]);
  }
  const workers = [], paints = [], statuses = [];
  const canvas = { hidden: true, getContext: () => ({ putImageData: image => paints.push(image.data[0]) }) };
  const drawing = createDrawing({ source, revision: "test", spawnWorker(script) {
    const worker = {
      script, terminate() { this.stopped = true; },
      postMessage(data) { this.sent = structuredClone(data); },
      reply(data) { this.onmessage({ data }); },
      frame(step, job = this.sent.preview?.job) {
        this.reply({ type: "flux-preview", job, step, width: 64, height: 64,
          rgba: new Uint8ClampedArray(64 * 64 * 4).fill(step) });
      },
    };
    workers.push(worker);
    return worker;
  } });
  function start(extra) {
    const promise = drawing.generate({ prompt: "Blue kite", canvas, onStatus: s => statuses.push(s), ...extra });
    return { promise, worker: workers.at(-1) };
  }
  async function calibrate() {
    const ready = drawing.calibrate();
    const worker = workers.at(-1);
    assert.equal(worker.sent.allowDownload, false);
    assert.equal(worker.sent.retain, false);
    assert.equal(worker.sent.preview.calibrate, true);
    worker.reply({ type: "flux-calibration", job: worker.sent.preview.job, projection: new Float32Array(99).fill(.1) });
    worker.reply({ blob });
    assert.equal(await ready, undefined);
    assert.ok(worker.stopped);
  }
  return { start, calibrate, drawing, canvas, paints, statuses, workers, motion, document };
}

test("no calibration, reduced motion, hidden tab or no canvas sends the untouched engine", async t => {
  const h = harness(t);
  async function plain(extra) {
    const { promise, worker } = h.start(extra);
    assert.equal(worker.script, source);
    assert.equal(worker.sent.preview, undefined);
    worker.reply({ blob });
    assert.equal(await promise, blob);
  }
  await plain();
  await h.calibrate();
  await plain({ canvas: undefined });
  h.motion.matches = false;
  await plain();
  h.motion.matches = true;
  h.document.hidden = true;
  await plain();
  assert.deepEqual(h.paints, []);
});

test("replacement, queued frames, Cancel and successful completion share no pixels", async t => {
  const h = harness(t);
  await h.calibrate();
  const a = h.start();
  a.worker.reply({ status: "Drawing · Step 2 of 4" });
  assert.deepEqual(h.paints, []);
  a.worker.frame(2);
  assert.equal(h.canvas.hidden, false);
  const b = h.start();
  assert.ok(a.worker.stopped && h.canvas.hidden);
  b.worker.frame(2);
  await assert.rejects(a.promise, { name: "AbortError" });
  assert.equal(h.canvas.hidden, false);
  a.worker.frame(3);
  a.worker.reply({ blob });
  b.worker.frame(3, a.worker.sent.preview.job);
  assert.deepEqual(h.paints, [2, 2]);
  h.drawing.cancel();
  assert.ok(h.canvas.hidden && b.worker.stopped);
  await assert.rejects(b.promise, { name: "AbortError" });
  const c = h.start();
  c.worker.frame(2);
  c.worker.frame(3);
  c.worker.reply({ blob });
  assert.equal(await c.promise, blob);
  assert.ok(h.canvas.hidden && c.worker.stopped);
  assert.equal(h.canvas.width, 0);
  c.worker.frame(3);
  assert.deepEqual(h.paints, [2, 2, 2, 3]);
  assert.deepEqual(h.statuses, ["Drawing · Step 2 of 4"]);
});

test("external abort, worker failure and late calibration never become a result", async t => {
  const h = harness(t);
  await h.calibrate();
  const controller = new AbortController();
  const a = h.start({ signal: controller.signal });
  a.worker.frame(2);
  controller.abort();
  assert.ok(a.worker.stopped && h.canvas.hidden);
  await assert.rejects(a.promise, { name: "AbortError" });
  await assert.rejects(h.drawing.generate({ signal: controller.signal }), { name: "AbortError" });
  assert.equal(h.workers.length, 2);
  const b = h.start();
  b.worker.frame(2);
  b.worker.reply({ error: "Could not render" });
  await assert.rejects(b.promise, /Could not render/);
  assert.ok(h.canvas.hidden && b.worker.stopped);
  const pending = h.drawing.calibrate();
  const w = h.workers.at(-1);
  w.reply({ type: "flux-calibration", job: 0, projection: new Float32Array(99).fill(1) });
  w.reply({ blob });
  await assert.rejects(pending, /No usable/);
});

test("visibility change, motion change and canvas failure only retire the preview", async t => {
  const h = harness(t);
  await h.calibrate();
  for (const [target, event] of [[h.document, "visibilitychange"], [h.motion, "change"]]) {
    const { promise, worker } = h.start();
    worker.frame(2);
    target.dispatchEvent(new Event(event));
    assert.ok(h.canvas.hidden);
    worker.frame(3);
    worker.reply({ blob });
    assert.equal(await promise, blob);
  }
  h.canvas.getContext = () => null;
  const { promise, worker } = h.start();
  worker.frame(2);
  worker.reply({ blob });
  assert.equal(await promise, blob);
  assert.deepEqual(h.paints, [2, 2]);
});
