// A workflow is one entry in workflow-list.js plus its guide copy, sample and
// run code, all keyed by id. Missing pieces fail at load, and an id no router
// knows fails with a coded error instead of running another workflow's code.
import test from "node:test";
import assert from "node:assert/strict";

globalThis.document ??= { createElement: () => ({}), createTextNode: () => ({}) };

const { workflows, workflowSpecs, unknownWorkflow } = await import("../src/tools/workflow-list.js");
const { workflowGuides } = await import("../src/workflow-guides.js");
const { runWorkflow } = await import("../src/tools/workflows.js");
const { textWorkflow } = await import("../src/tools/workflow-text.js");
const { audioWorkflow } = await import("../src/tools/workflow-audio.js");
const { images } = await import("../src/tools/workflow-images.js");
const { diagnosticLog } = await import("../src/ui/metrics.js");

const ctxFor = (id) => ({ tool: { id }, signal: new AbortController().signal, run: async () => {} });
const isUnknown = (e) => e.code === "not_supported" && /unavailable/.test(e.message);

test("every workflow has file limits and guide copy, and ids are unique", () => {
  assert.equal(new Set(workflows.map((t) => t.id)).size, workflows.length);
  for (const t of workflows) {
    const spec = workflowSpecs[t.id];
    assert.ok(spec, t.id);
    assert.ok(spec.minFiles >= 1 && spec.maxFiles >= spec.minFiles && spec.maxFiles <= 12, t.id);
    if (spec.minFiles > 1 || spec.maxFiles < 12) assert.ok(spec.countHint, t.id);
    for (const key of ["output", "limit", "description"]) assert.ok(workflowGuides[t.id][key], t.id + " " + key);
  }
  assert.deepEqual(Object.keys(workflowSpecs).sort(), workflows.map((t) => t.id).sort());
});

test("workflow records keep the drawer shape: no limits or guide copy on them", () => {
  for (const t of workflows)
    for (const key of ["minFiles", "maxFiles", "countHint", "guide", "type", "keywords"]) assert.equal(key in t, false, t.id + " " + key);
});

test("Read Handwriting points to Extract, not the coloring sheet tool", () => {
  const handwriting = workflows.find((t) => t.id === "handwriting");
  assert.equal(handwriting.relatedTool, "extract");
  assert.deepEqual(workflowGuides.handwriting.related, ["extract", "redact"]);
});

test("an unknown workflow id fails with a coded error and is reported once", async () => {
  const mark = diagnosticLog().length;
  await assert.rejects(runWorkflow(ctxFor("night-ferry"), [{ name: "Note.txt", size: 5 }], false), isUnknown);
  const errors = diagnosticLog().slice(mark).filter((e) => e.event === "error");
  assert.deepEqual(errors.map((e) => [e.action, e.fields.err_code, e.fields.tool]), [["input_read", "not_supported", "night-ferry"]]);
  // No other workflow's sample loads either.
  await assert.rejects(runWorkflow(ctxFor("night-ferry"), [], true), isUnknown);
});

test("the inner routers refuse ids they have no flow for instead of falling back", async () => {
  const pages = [{ name: "Page 1", text: "Readable words", pageIndex: 1 }];
  await assert.rejects(textWorkflow(ctxFor("clean-contacts"), pages), isUnknown);
  // Refused before the recording is decoded, so a file object is never read.
  await assert.rejects(audioWorkflow(ctxFor("find-source"), null), isUnknown);
  await assert.rejects(images(ctxFor("fill-forms"), []), isUnknown);
  assert.ok(isUnknown(unknownWorkflow("x")));
});

test("file counts come from each workflow's limits", async () => {
  const file = (name) => ({ name, size: 10 });
  await assert.rejects(runWorkflow(ctxFor("compare-estimates"), [file("A.txt")], false), {
    message: workflowSpecs["compare-estimates"].countHint,
    code: "empty_input",
  });
  await assert.rejects(runWorkflow(ctxFor("compare-estimates"), ["A", "B", "C", "D", "E"].map((n) => file(n + ".txt")), false), {
    message: "Choose two to four estimates together.",
    code: "too_large",
  });
  const many = Array.from({ length: 13 }, (_, i) => file("Page " + i + ".png"));
  await assert.rejects(runWorkflow(ctxFor("compare-estimates"), many, false), /up to 12 files/);
});
