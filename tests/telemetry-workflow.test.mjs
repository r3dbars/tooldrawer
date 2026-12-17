// Workflow drawer telemetry: the shared step runner reports each failure once
// with its stage and original error, and the shared result, review and reorder
// controls send counts only. No real DOM: a tiny fake document is enough.
import test from "node:test";
import assert from "node:assert/strict";

class Node {
  constructor(tag) {
    this.tagName = tag;
    this.children = [];
    this.listeners = {};
    this.attrs = {};
    this.value = "";
    this.checked = false;
    this.dataset = {};
    this.disabled = false;
    this.textContent = "";
  }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = nodes; }
  remove() {}
  focus() {}
  click() { this.onclick?.(); }
  setAttribute(k, v) { this.attrs[k] = v; }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  fire(type) { for (const fn of this.listeners[type] || []) fn({ type }); this["on" + type]?.({ type }); }
  get firstChild() { return this.children[0]; }
}
globalThis.document = {
  createElement: (tag) => new Node(tag),
  createTextNode: (text) => ({ text }),
  body: new Node("body"),
  querySelector: () => null,
  querySelectorAll: () => [],
  getElementById: () => null,
};

const kit = await import("../src/tools/workflow-kit.js");
const { diagnosticLog } = await import("../src/ui/metrics.js");
const { CONTROL_SET, INVALID_CONTROLS } = await import("../src/telemetry/controls/index.js");
const { default: WORKFLOW_CONTROLS } = await import("../src/telemetry/controls/workflow.js");

const since = (mark) => diagnosticLog().slice(mark);
const errors = (mark) => since(mark).filter((e) => e.event === "error");
const controls = (mark) => since(mark).filter((e) => e.event === "control");
const ctxFor = (id) => ({ tool: { id }, signal: new AbortController().signal });
const walk = (node, out = []) => {
  if (node && typeof node === "object" && "children" in node) {
    out.push(node);
    for (const c of node.children) walk(c, out);
  }
  return out;
};

test("workflow control labels are valid, sorted and known to the collector", () => {
  assert.deepEqual([...WORKFLOW_CONTROLS].sort(), WORKFLOW_CONTROLS);
  for (const id of WORKFLOW_CONTROLS) {
    assert.match(id, /^workflow\.[a-z0-9_]+$/);
    assert.ok(CONTROL_SET.has(id), id);
  }
  assert.equal(INVALID_CONTROLS.filter((x) => x.startsWith("workflow:")).length, 0);
});

test("reportStep reports once with the marked stage and bounded fields", () => {
  const mark = diagnosticLog().length;
  const err = kit.markStage(Object.assign(Error("This file is not a CSV."), { code: "bad_format" }), "input_read");
  kit.reportStep(ctxFor("find-source"), err);
  kit.reportStep(ctxFor("find-source"), err);
  const seen = errors(mark);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].action, "input_read");
  assert.equal(seen[0].fields.tool, "find-source");
  assert.equal(seen[0].fields.err_name, "Error");
  assert.equal(seen[0].fields.err_code, "bad_format");
  assert.equal(err[Symbol.for("td.reported")], true);
  assert.equal(Object.keys(err).includes("td.reported"), false);
});

test("reportStep skips cancelled steps and maps decode and module failures", () => {
  const mark = diagnosticLog().length;
  const stopped = new AbortController();
  stopped.abort();
  kit.reportStep({ tool: { id: "bleep" }, signal: stopped.signal }, Error("gone"));
  assert.equal(errors(mark).length, 0);
  const decode = Object.assign(new Error("Unable to decode audio data"), { name: "EncodingError" });
  kit.reportStep(ctxFor("bleep"), decode);
  kit.reportStep(ctxFor("bleep"), new TypeError("Importing a module script failed."));
  const [a, b] = errors(mark);
  assert.equal(a.action, "input_decode");
  assert.equal(a.fields.err_name, "EncodingError");
  assert.equal(b.action, "network");
  assert.equal(b.fields.err_code, "module_load_failed");
});

test("guardSteps reports a later step failure and rethrows the same error", async () => {
  const mark = diagnosticLog().length;
  let calls = 0;
  const ctx = ctxFor("missing-receipts");
  // A stand-in for the drawer's run: same contract, one job context per step.
  ctx.run = async (work) => {
    calls++;
    const job = { ...ctxFor("missing-receipts"), run: ctx.run };
    try {
      await work(job);
    } catch (e) {
      return e;
    }
  };
  kit.guardSteps(ctx);
  const guarded = ctx.run;
  kit.guardSteps(ctx);
  assert.equal(ctx.run, guarded, "guarding twice keeps one wrapper");
  const failure = new RangeError("Invalid array length");
  const returned = await ctx.run(() => { throw failure; });
  assert.equal(returned, failure);
  assert.equal(calls, 1);
  const [e] = errors(mark);
  assert.equal(e.action, "run");
  assert.equal(e.fields.err_name, "RangeError");
  assert.equal(e.fields.tool, "missing-receipts");
  assert.equal(await ctx.run(async () => "ok"), undefined);
});

test("downloadBatch failures are reported at the export stage", async () => {
  const mark = diagnosticLog().length;
  const err = new Error("Could not save");
  const job = { ...ctxFor("product-photos"), signal: { throwIfAborted() { throw err; }, aborted: false } };
  await assert.rejects(kit.downloadBatch(job, [], "product"), (e) => e === err);
  kit.reportStep(job, err);
  assert.equal(errors(mark)[0].action, "export");
});

test("result edits, the review gate and reordering send counts only", () => {
  const mark = diagnosticLog().length;
  const secret = "Rowan Hill, 12 Harbor Lane";
  const wrapper = kit.report({ ...ctxFor("private-copy"), isStandalone: () => true }, secret, true);
  const nodes = walk(wrapper);
  const area = nodes.find((n) => n.tagName === "textarea");
  const box = nodes.find((n) => n.tagName === "input");
  area.fire("focus");
  area.value = secret + " (edited)";
  area.fire("change");
  box.checked = true;
  box.fire("change");
  const rows = [{ name: "First" }, { name: "Second" }];
  const list = kit.ordered(rows, () => []);
  const up = walk(list).filter((n) => n.tagName === "button")[1];
  up.click();
  assert.deepEqual(rows.map((r) => r.name), ["Second", "First"]);
  const seen = controls(mark);
  assert.deepEqual(seen.map((e) => e.action), ["workflow.result_edit", "workflow.review_gate", "workflow.move_up"]);
  assert.deepEqual(seen[0].fields, { tool: "private-copy", chars: secret.length + 9, chars_added: 9, chars_removed: 0 });
  assert.deepEqual(seen[1].fields, { on: true });
  assert.deepEqual(seen[2].fields, { index: 0, count: 2 });
  const text = JSON.stringify(since(mark));
  assert.equal(text.includes("Rowan"), false);
  assert.equal(text.includes("First"), false);
});

test("check counts a press only when the caller names a control", () => {
  const mark = diagnosticLog().length;
  let last;
  const plain = kit.check("Include", (v) => (last = v));
  plain.firstChild.checked = true;
  plain.firstChild.fire("change");
  assert.equal(last, true);
  assert.equal(controls(mark).length, 0);
});

test("a failed sample keeps its message and carries the HTTP status", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: false, status: 404 });
  try {
    const { examples } = await import("../src/tools/examples.js");
    await assert.rejects(examples("clean-audio", ctxFor("clean-audio")), (e) => {
      assert.equal(e.message, "Sample unavailable. Choose a file instead.");
      assert.equal(e.status, 404);
      return true;
    });
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("runWorkflow reports input problems once at input_read and keeps the message", async (t) => {
  let runWorkflow;
  try {
    ({ runWorkflow } = await import("../src/tools/workflows.js"));
  } catch (e) {
    t.skip("workflow modules need a browser: " + e.message);
    return;
  }
  const mark = diagnosticLog().length;
  const ctx = { ...ctxFor("compare-estimates"), run: async () => {} };
  const files = [{ name: "North.txt", size: 10 }];
  await assert.rejects(runWorkflow(ctx, files, false), (e) => e.message === "Choose two to four estimates together.");
  const many = Array.from({ length: 13 }, (_, i) => ({ name: "Page " + i + ".png", size: 10 }));
  await assert.rejects(runWorkflow({ ...ctxFor("find-source"), run: async () => {} }, many, false), /up to 12 files/);
  const seen = errors(mark);
  assert.deepEqual(seen.map((e) => [e.action, e.fields.err_code]), [["input_read", "empty_input"], ["input_read", "too_large"]]);
  assert.equal(JSON.stringify(seen).includes("North"), false);
});
