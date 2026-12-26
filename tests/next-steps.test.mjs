// The shared next-tool row: wrap a result as a File without reading it, and
// open another tool only when this panel can.
import test from "node:test";
import assert from "node:assert/strict";
import { Element } from "./helpers.mjs";
import { nextSteps, resultFile } from "../src/tools/next-steps.js";

const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(setImmediate); };

function page(t) {
  const old = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", {
    value: { createElement: tag => new Element(tag) },
    configurable: true,
    writable: true,
  });
  t.after(() => old ? Object.defineProperty(globalThis, "document", old) : delete globalThis.document);
}

test("resultFile keeps a matching File and wraps a Blob without reading it", () => {
  const original = new File([new Uint8Array(4)], "talk.mp4", { type: "video/mp4" });
  assert.equal(resultFile(original, "talk.mp4"), original);
  assert.equal(resultFile(original, "talk.mp4", "video/mp4"), original);
  const blob = new Blob(["video"], { type: "video/mp4" });
  const wrapped = resultFile(blob, "talk-edited.mp4");
  assert.ok(wrapped instanceof File);
  assert.notEqual(wrapped, blob);
  assert.equal(wrapped.name, "talk-edited.mp4");
  assert.equal(wrapped.type, "video/mp4");
  assert.equal(wrapped.size, blob.size);
  assert.equal(resultFile(null, "talk.mp4"), null);
  assert.equal(resultFile(blob, ""), null);
});

test("nextSteps is absent without openLocal, and a press opens the File it was given", async t => {
  page(t);
  assert.equal(nextSteps({}, [{ id: "add-captions", label: "Add captions" }], () => null), null);
  assert.equal(nextSteps({ openLocal() {} }, [], () => null), null);

  const opened = [], asked = [];
  const file = new File([new Uint8Array(4)], "talk.mp4", { type: "video/mp4" });
  const row = nextSteps({ openLocal: (id, payload) => opened.push({ id, payload }) }, [
    { id: "add-captions", label: "Add captions" },
    { id: "reframe-video", label: "Reframe" },
  ], step => {
    asked.push(step.id);
    return file;
  });
  assert.equal(row.className, "tx-next");
  assert.equal(row.getAttribute("role"), "group");
  assert.deepEqual(row.children.map(node => node.textContent), ["Add captions", "Reframe"]);
  row.children[1].click();
  await settle();
  assert.deepEqual(asked, ["reframe-video"]);
  assert.equal(opened.length, 1);
  assert.equal(opened[0].id, "reframe-video");
  assert.equal(opened[0].payload, file);
});

test("a missing, failed or in-flight result does not open another tool", async t => {
  page(t);
  const opened = [];
  const ctx = { openLocal: (id, file) => opened.push({ id, file }) };

  nextSteps(ctx, [{ id: "add-captions", label: "Add captions" }], () => null).children[0].click();
  await settle();
  assert.deepEqual(opened, []);

  nextSteps(ctx, [{ id: "add-captions", label: "Add captions" }], () => { throw new Error("export failed"); }).children[0].click();
  await settle();
  assert.deepEqual(opened, []);

  let release;
  const pending = new Promise(resolve => { release = resolve; });
  const row = nextSteps(ctx, [{ id: "add-captions", label: "Add captions" }], () => pending);
  row.children[0].click();
  row.children[0].click();
  const file = new File(["x"], "talk.mp4", { type: "video/mp4" });
  release(file);
  await settle();
  assert.equal(opened.length, 1);
  assert.equal(opened[0].file, file);

  row.children[0].disabled = true;
  row.children[0].click();
  await settle();
  assert.equal(opened.length, 1);
});
