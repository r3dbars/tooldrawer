import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { claim, discard, hold, keep, prepare, release, releaseAll } from "../src/tools/warm.js";

const rest = 5 * 60_000;
const worker = () => ({
  postMessage() {},
  stops: 0,
  terminate() { this.stops++; },
});

test("a cached model prepared on open expires even if no file arrives", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const key = "prepared", first = worker();
  t.after(() => release(key));
  prepare(key, () => first, { prepare: true });
  await setImmediate();
  t.mock.timers.tick(rest - 1);
  assert.equal(first.stops, 0);
  t.mock.timers.tick(1);
  assert.equal(first.stops, 1);
  assert.equal(claim(key), undefined);

  // The tool is still open and can reuse a fresh model after the first upload.
  const next = worker();
  assert.equal(keep(key, next), true);
  assert.equal(claim(key), next);
  t.mock.timers.tick(rest);
  assert.equal(next.stops, 0);
});

test("leaving the idle pool cancels the timer that holds the worker", t => {
  const pending = new Set();
  t.mock.method(globalThis, "setTimeout", () => {
    const handle = {};
    pending.add(handle);
    return handle;
  });
  t.mock.method(globalThis, "clearTimeout", handle => pending.delete(handle));
  const key = "switching", first = worker(), next = worker();
  t.after(() => release(key));
  hold(key);
  keep(key, first);
  assert.equal(pending.size, 1);
  assert.equal(claim(key), first);
  assert.equal(pending.size, 0);
  keep(key, first);
  release(key);
  assert.equal(pending.size, 0);
  assert.equal(first.stops, 1);

  hold(key);
  keep(key, next);
  assert.equal(discard(key, first), false);
  assert.equal(pending.size, 1);
  assert.equal(discard(key, next), true);
  assert.equal(pending.size, 0);
  assert.equal(next.stops, 1);
});

test("releaseAll terminates every parked worker", t => {
  const cutout = worker(), upscale = worker();
  t.after(() => { release("cutout"); release("upscale"); });
  hold("cutout");
  keep("cutout", cutout);
  hold("upscale");
  keep("upscale", upscale);
  releaseAll();
  assert.equal(cutout.stops, 1);
  assert.equal(upscale.stops, 1);
  assert.equal(claim("cutout"), undefined);
  assert.equal(claim("upscale"), undefined);
});
