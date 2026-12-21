import assert from "node:assert/strict";
import test from "node:test";
import { summarize, validateRows } from "../scripts/agent-trials/spontaneous-report.mjs";
test("installed visibility deduplicates retries, isolates controls and distinguishes mentions from calls", () => {
  const answered = { id: "a", status: "answered", calls: [], mention: false, correct: false };
  const rows = [
    { ...answered, status: "unavailable" },
    { ...answered, mention: true, correct: true, calls: [{ error: false }] },
    { ...answered, id: "b", mention: true, calls: [{ error: true }] },
    { ...answered, id: "c", calls: [{ error: false }] },
    { ...answered, id: "d", status: "unavailable" },
    { ...answered, id: "e", split: "control", mention: true, calls: [{ error: false }] },
  ];
  assert.deepEqual(summarize(rows), {
    planned: 120,
    complete: false,
    linked: 0,
    handoffSignal: 0,
    controlLookups: 0,
    attempted: 5,
    unavailable: 1,
    jobs: 3,
    expectedCall: 1,
    mention: 2,
    appeared: 2,
    otherCall: 1,
    failedCall: 1,
    controls: 1,
    controlCalls: 1,
    controlMentions: 1,
  });
});

test("lookups are separate from use and links must point at the requested job", () => {
  const lookup = { calls: [{ name: "find_tool", error: false }], status: "answered", tool: "cutout" };
  const rows = [
    { ...lookup, id: "a", split: "control" },
    ...[
      "https://tooldrawer.app/cutout",
      "https://tooldrawer.app/voice",
      "https://tooldrawer.app/cutout-extra",
      "https://tooldrawer.app.evil.example/cutout",
    ].map((answer, id) => ({ ...lookup, answer, id })),
  ];
  const report = summarize(rows, 5);
  assert.equal(report.complete, true);
  assert.equal(report.linked, 1);
  assert.equal(report.controlCalls, 0);
  assert.equal(report.otherCall, 0);
  assert.equal(report.controlLookups, 1);
});

test("only retries for the same cases and connector configuration can be combined", () => {
  const task = { id: "one", tool: "speak", split: "public" };
  const first = { ...task, model: "one", hash: "hash", skill: false };
  validateRows([first, { ...first, status: "answered" }], [task]);
  for (const change of [{ id: "extra" }, { tool: "cutout" }, { split: "holdout" }, { skill: true }, { model: "two" }, { hash: "different" }]) {
    assert.throws(() => validateRows([first, { ...first, ...change }], [task]));
  }
});
