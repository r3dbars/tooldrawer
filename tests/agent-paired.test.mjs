import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { suite } from "../scripts/agent-trials/paired.mjs";
import { compare, measure, timedText, validate } from "../scripts/agent-trials/paired-report.mjs";
import { loadSharp, subjectMask } from "../scripts/agent-trials/fixtures.mjs";

test("blind tasks always require a file and include four controls", () => {
  const tasks = suite();
  assert.equal(new Set(tasks.map(t => t.id)).size, 20);
  assert.equal(tasks.filter(t => !t.tool.length).length, 4);
  for (const t of tasks) {
    assert.ok(t.check.file && t.fixtures.length);
    assert.doesNotMatch(t.prompt, /tooldrawer|\bmcp\b/i);
  }
});

test("a failed call followed by a fallback is separate from a tool success", () => {
  const agent = { finalText: "SAVED", model: "a", exitCode: 0, toolCalls: [{ server: "tooldrawer-local", name: "transcribe", error: true }] };
  const local = measure(suite()[0], agent, [], { passed: true });
  assert.ok(local.discovered && !local.expectedCall);
  const baseline = measure(suite()[0], { ...agent, toolCalls: [] }, [], { passed: false });
  assert.ok(baseline.falseCompletion);
  const summary = compare([{ baseline, local }, { baseline }, { baseline, local: { ...local, model: "b" } },
    { baseline, local: { ...local, status: "unavailable" } }]);
  assert.equal(summary.matched, 1);
  assert.equal(summary.gained, 1);
  assert.equal(summary.expectedCall, 0);
  assert.equal(measure(suite()[2], agent, [], { passed: true }).falseUse, true);
});

test("reject backwards or out-of-bounds captions", () => {
  const text = "WEBVTT\n\n00:01.000 --> 00:02.000\nHello";
  assert.ok(timedText(text, 3));
  assert.ok(!timedText(text, 1));
  assert.ok(!timedText(text.replace("01.", "03."), 4));
});

test("a correctly sized blank enlargement fails", async t => {
  const dir = mkdtempSync(join(tmpdir(), "paired-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const sharp = loadSharp(), task = suite()[1];
  for (const [file, size, background] of [["logo-small.png", 10, "red"], ["logo-big.png", 30, "white"]]) {
    writeFileSync(join(dir, file), await sharp({ create: { width: size, height: size, channels: 3, background } }).png().toBuffer());
  }
  assert.equal((await validate(task, dir, dir)).passed, false);
});

test("the shoe reference keeps the sole and excludes the shadow", async () => {
  const mask = await subjectMask("sneaker.jpg");
  assert.equal(mask[330 * 640 + 320], 255);
  assert.equal(mask[364 * 640 + 320], 0);
});
