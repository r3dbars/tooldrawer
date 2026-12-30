import test from "node:test";
import assert from "node:assert/strict";
import { MockNode } from "./studio-page.mjs";
import { loadTitle } from "../src/tools/engine.js";
import { modelProgress, processingMeter, showTransfer, workProgress, estimatedProgress } from "../src/ui/components/model-progress.js";
import { oneBar } from "../src/tools/one-bar.js";

test("a download shows a percentage, never a second size", () => {
  const meter = modelProgress({ received: 5200000, total: 31900000, unpacking: true });
  assert.equal(meter.text, "16%");
  assert.equal(meter.fraction, 52 / 319);
  assert.equal(modelProgress({ received: 512, total: 4870921 }).text, "0%");
});

test("a load is called a download only while bytes arrive from the network", () => {
  const cases = [
    [{ transfer: { received: 5, total: 10 } }, "Downloading model"],
    [{ transfer: { received: 10, total: 10 } }, "Preparing model"],
    [{ mb: 12 }, "Downloading model"],
    [{ phase: "buffered-download" }, "Downloading model"],
    [{ phase: "download", mb: 12 }, "Preparing model"],
    [{}, "Preparing model"],
  ];
  for (const [event, title] of cases) assert.equal(loadTitle(event), title, JSON.stringify(event));
});

test("engine and model stages only show completion after the last byte", () => {
  const total = 14848852;
  const loading = modelProgress({ received: total - 1, total, runtime: true });
  assert.equal(loading.text, "99%");
  assert.equal(loading.title, "Preparing model");
  assert.equal(modelProgress({ received: total - 1, total }).title, "Downloading model");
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

test("a model that is not saved says Downloading before its first byte, and Preparing only after", async t => {
  const { processingMeter, showTransfer } = await import("../src/ui/components/model-progress.js");
  const { Element } = await import("./helpers.mjs");
  let missing = true;
  const globals = { __SITE_BUILD__: true, document: { createElement: tag => new Element(tag), querySelector: () => missing ? {} : null } };
  for (const [name, value] of Object.entries(globals)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => old ? Object.defineProperty(globalThis, name, old) : delete globalThis[name]);
  }
  const host = new Element("div"), meter = processingMeter(host, "cutout");
  t.after(() => meter.reset());
  const says = message => { meter.update(message); return host.textContent; };
  assert.equal(says("Reading audio…"), "Reading audio0:00 elapsed");
  assert.equal(says("Preparing model…"), "Downloading model0%");
  assert.equal(says("Preparing model…"), "Downloading model0%");
  showTransfer(host, { received: 1, total: 2 });
  assert.equal(host.textContent, "Downloading model50%");
  assert.equal(says("Preparing model…"), "Preparing model0:00 elapsed");
  assert.equal(says("Preparing model…"), "Preparing model0:00 elapsed");
  missing = false;
  says("Reading audio…");
  assert.equal(says("Preparing model…"), "Preparing model0:00 elapsed", "a saved model is never called a download");
});

test("one bar covers the download and the work, and never goes back", t => {
  const page = globalThis.document;
  globalThis.document = { createElement: tag => new MockNode(tag), hidden: false };
  t.after(() => { globalThis.document = page; });
  function job(tool, place = oneBar()) {
    const host = new MockNode("div"), meter = processingMeter(host, tool, place);
    t.after(() => meter.reset());
    return { ...meter, transfer(data) { meter.reset(); showTransfer(host, data, place); }, get seen() {
      const [title, text, track] = host.children[0].children;
      return [title.textContent, text.textContent, track.getAttribute("aria-valuenow")];
    } };
  }
  const total = 580e6, percent = job => Number(job.seen[1].replace("%", ""));

  const first = job("edit-video");
  first.update("Reading the sound…", 0.04);
  const steps = [];
  for (const step of [
    () => first.transfer({ received: 0, total }),
    () => first.transfer({ received: total / 2, total }),
    () => first.transfer({ received: total, total }),
    () => first.update("Reading the words…", 0.12),
    () => first.update("Checking hesitations", 0.7),
    // A step with nothing to measure, then one that starts lower.
    () => first.update("Checking the picture…"),
    () => first.update("Checking pauses for speech", 0.6),
  ]) { step(); steps.push(percent(first)); }
  assert.deepEqual(steps, [4, 37, 71, 74, 91, 91, 91]);
  first.transfer({ received: total, total });
  assert.equal(first.seen[0], "Preparing model");
  assert.ok(percent(first) < 100, "a finished download is not a finished job");
  first.finish();
  assert.deepEqual(first.seen, ["Done", "100%", "100"]);

  // Most of the model was here already, so the work gets most of the bar.
  const resumed = job("edit-video");
  resumed.update("Reading the sound…", 0.04);
  resumed.transfer({ received: 0.8 * total, total });
  assert.equal(percent(resumed), 4);
  resumed.transfer({ received: total, total });
  assert.ok(percent(resumed) < 40);

  // A photo that joins a download halfway keeps its place. A second model starts where the bar is.
  const photo = job("cutout");
  photo.transfer({ received: 20, total: 40 });
  assert.equal(percent(photo), 35);
  photo.transfer({ received: 40, total: 40 });
  const ready = percent(photo);
  photo.update("Separating subject…", undefined, 1);
  assert.ok(percent(photo) >= ready);
  const before = percent(photo);
  photo.transfer({ received: 0, total: 39 });
  assert.ok(percent(photo) >= before && percent(photo) < 100);

  // Tools that measure each step on its own keep a bar for each.
  const other = job("reframe-video", null);
  other.transfer({ received: 40, total: 40 });
  assert.equal(other.seen[1], "100%");
  other.update("Finding people…", 0.1);
  assert.equal(other.seen[1], "10%");
});
