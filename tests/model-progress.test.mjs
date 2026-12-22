import test from "node:test";
import assert from "node:assert/strict";
import { modelProgress, workProgress, estimatedProgress } from "../src/ui/components/model-progress.js";

test("counts match actual bytes and distinguish expansion from transfer", () => {
  const meter = modelProgress({ received: 5200000, total: 31900000, unpacking: true });
  assert.equal(meter.text, "5.2 / 31.9 MB unpacked");
  assert.equal(meter.fraction, 52 / 319);
  assert.equal(modelProgress({ received: 512, total: 4870921 }).text, "<0.1 / 4.9 MB");
});

test("engine and model stages only show completion after the last byte", () => {
  const total = 14848852;
  const loading = modelProgress({ received: total - 1, total, runtime: true });
  assert.equal(loading.text, "14.7 / 14.8 MB");
  assert.equal(loading.title, "Loading engine");
  const complete = modelProgress({ received: total, total, runtime: true });
  assert.equal(complete.title, "Preparing model");
  assert.equal(complete.fraction, 1);
});

test("work reports only measured progress and reserves 100% for a completed result", () => {
  const work = fraction => workProgress("Transcribing", fraction, 75000);
  assert.equal(work(0).text, "0%");
  assert.equal(work(1 / 3).text, "33%");
  assert.equal(work(.9999).text, "99%");
  assert.equal(work(1).text, "99%");
  assert.equal(workProgress("Done", 1, 75000, true).text, "100%");
  for (const unknown of [undefined, null, NaN]) {
    assert.deepEqual(work(unknown), { title: "Transcribing", text: "1:15 elapsed" });
  }
});

test("single-pass estimates show only percentages and never announce completion", () => {
  const times = [0, 100, 500, 1000, 2500, 10000, 60000];
  let last = -1;
  for (const elapsed of times) {
    const step = estimatedProgress("Enlarging photo", elapsed, 1000);
    assert.equal(step.estimated, true);
    assert.equal(step.text, Math.floor(100 * step.fraction) + "%");
    assert.ok(step.fraction > last && step.fraction < 1);
    last = step.fraction;
  }
  assert.ok(estimatedProgress("Transcribing", 250, 500).fraction >
    estimatedProgress("Transcribing", 250, 1000).fraction);
});
