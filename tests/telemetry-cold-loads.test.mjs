// Cold model loads in the telemetry coverage run. Some drawer samples are text files that open
// with no model at all, so a page that runs only the sample sends no model_load of its own: in a
// full coverage run it seemed to, from the open-time prepare that reads weights an earlier page
// cached. Run alone, those tools had no load to report. Their coverage flow must choose a file
// or take the step that runs the model (tests/qa/telemetry-coverage.spec.mjs).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

class Node {
  constructor(tag) {
    this.tagName = tag;
    this.children = [];
    this.attrs = {};
    this.dataset = {};
    this.style = {};
    this.value = "";
    this.textContent = "";
  }
  append(...nodes) { this.children.push(...nodes); }
  add(option) { this.children.push(option); }
  prepend(...nodes) { this.children.unshift(...nodes); }
  replaceChildren(...nodes) { this.children = nodes; }
  remove() {}
  focus() {}
  setAttribute(k, v) { this.attrs[k] = v; }
  addEventListener() {}
  querySelector() { return null; }
  querySelectorAll() { return []; }
  get classList() { return { add() {}, remove() {}, toggle() {} }; }
}
globalThis.Option ??= class Option { constructor(text, value) { this.text = text; this.value = value; } };
globalThis.document ??= {
  createElement: (tag) => new Node(tag),
  createTextNode: (text) => ({ text }),
  body: new Node("body"),
  querySelector: () => null,
  querySelectorAll: () => [],
  getElementById: () => null,
};

// Anything that could load a model: a worker, a network fetch (weights, the OCR library).
const loads = [];
globalThis.Worker = class { constructor(url) { loads.push("worker"); throw Error("no workers in this test: " + url); } };
const realFetch = globalThis.fetch;
globalThis.fetch = (url) => { loads.push("fetch"); return Promise.reject(Error("no network in this test: " + url)); };
test.after(() => { globalThis.fetch = realFetch; });

const { runWorkflow } = await import("../src/tools/workflows.js");
const { liveTools, usesModel } = await import("../scripts/qa/telemetry-coverage.mjs");
const spec = readFileSync(new URL("./qa/telemetry-coverage.spec.mjs", import.meta.url), "utf8");

const ctxFor = (id) => ({
  tool: { id },
  signal: new AbortController().signal,
  run: async () => {},
  status() {},
  show() {},
  measure() {},
  cleanup() {},
  url: () => "blob:sample",
  isStandalone: () => true,
  isConnected: () => false,
});

// The tools whose own sample opens with no model run.
const MODEL_FREE_SAMPLES = ["missing-receipts", "support-ticket", "compare-estimates"];

for (const id of MODEL_FREE_SAMPLES) {
  test(`${id}: its sample opens with no model, so coverage takes a model step of its own`, async () => {
    const tool = liveTools().find((t) => t.id === id);
    assert.ok(tool && usesModel(tool), id + " is a live tool with a model");
    loads.length = 0;
    await runWorkflow(ctxFor(id), [], true);
    assert.deepEqual(loads, [], "the sample run loaded nothing");
    // A flow of its own, so the run does not end at the sample with nothing loaded.
    const flow = new RegExp(`^\\s*(?:async\\s+)?"${id}"\\s*[:(]`, "m");
    assert.match(spec, flow, id + " has its own coverage flow");
  });
}
