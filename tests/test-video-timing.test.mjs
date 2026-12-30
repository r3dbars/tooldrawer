import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { FILES, MODEL_SKIPS, notRun } from "../scripts/test-video-timing.mjs";

const [[name, reason]] = Object.entries(MODEL_SKIPS);

test("only a named model test may skip, and only for its missing model", () => {
  assert.equal(notRun({ name, nesting: 0 }), null);
  assert.equal(notRun({ name, nesting: 0, skip: reason }), null);
  assert.ok(notRun({ name, nesting: 0, skip: "needs FFmpeg" }));
  assert.ok(notRun({ name, nesting: 0, skip: true }));
  assert.ok(notRun({ name, nesting: 1, skip: reason }));
  assert.ok(notRun({ name: "another test", nesting: 0, skip: reason }));
  assert.ok(notRun({ name: "constructor", nesting: 0, skip: reason }));
});

test("a todo never counts as run", () => {
  assert.ok(notRun({ name, nesting: 0, todo: true }));
  assert.ok(notRun({ name: "another test", nesting: 0, todo: "later" }));
});

test("every allowed skip still names a real test and its reason", async () => {
  const text = (await Promise.all(FILES.map(file => readFile(file, "utf8")))).join("\n");
  for (const [title, why] of Object.entries(MODEL_SKIPS)) {
    assert.ok(text.includes(`test("${title}"`), title);
    assert.ok(text.includes(`t.skip("${why}")`), why);
  }
});
