import test from "node:test";
import assert from "node:assert/strict";
import { scoreRuns } from "../scripts/analytics/runs.mjs";

let n = 0;
const id = () => `00000000-0000-4000-8000-${(++n).toString(16).padStart(12, "0")}`;
const at = (s) => new Date(Date.UTC(2026, 11, 1, 0, 0, s)).toISOString();
const event = (name, visit, run, t, props) => ({
  event: name,
  uuid: id(),
  timestamp: at(t),
  distinct_id: visit,
  properties: { tool: "voice", surface: "web", run, distinct_id: visit, ...props },
});
const start = (visit, run, t, props = {}) => event("td_run_started", visit, run, t, { action: "script", ...props });
const end = (visit, run, t, action, props = {}) => event("td_run_finished", visit, run, t, { action, ...props });
const rowOf = (result, tool = "voice", surface = "web") =>
  result.rows.find((r) => r.tool === tool && r.surface === surface);

test("one failure is recovered once even when two successful retries cite it", () => {
  const v = id(), [r1, r2, r3] = [id(), id(), id()];
  const row = rowOf(scoreRuns([
    start(v, r1, 0), end(v, r1, 1, "failed"),
    start(v, r2, 2, { retry: true, retry_of: r1 }), end(v, r2, 3, "ready"),
    start(v, r3, 4, { retry: true, retry_of: r1 }), end(v, r3, 5, "ready"),
  ]));
  assert.deepEqual([row.failed, row.retries, row.recovered], [1, 2, 1]);
});

test("a retry is not linked across visits, before the failure, or to an unscored prior", () => {
  const a = id(), b = id();
  const [r1, r2, r3, r4, r5, r6, r7] = Array.from({ length: 7 }, id);
  const row = rowOf(scoreRuns([
    // Prior failed in another visit.
    start(a, r1, 0), end(a, r1, 1, "failed"),
    start(b, r2, 2, { retry: true, retry_of: r1 }), end(b, r2, 3, "ready"),
    // Retry started while the prior was still running.
    start(b, r3, 4), start(b, r4, 5, { retry: true, retry_of: r3 }), end(b, r3, 6, "failed"), end(b, r4, 7, "ready"),
    // Prior has no start in the export, so its failure is not counted either.
    end(b, r5, 8, "failed"),
    start(b, r6, 9, { retry: true, retry_of: r5 }), end(b, r6, 10, "ready"),
    // Prior failure was cancelled, not failed.
    start(b, r7, 11), end(b, r7, 12, "cancelled"),
    start(b, id(), 13, { retry: true, retry_of: r7 }),
  ]));
  assert.equal(row.recovered, 0);
  assert.equal(row.retries, 4);
  assert.equal(row.unknown, 1);
});

test("an ending from a tool outside the allowlist marks the run conflicting at any allowlist width", () => {
  const v = id(), r1 = id(), r2 = id();
  const mismatched = [
    start(v, r1, 0), end(v, r1, 1, "ready", { tool: "transcribe" }),
    start(v, r2, 2, { tool: "transcribe" }), end(v, r2, 3, "ready"),
  ];
  const wide = scoreRuns(mismatched);
  const narrow = scoreRuns(mismatched, { tools: ["voice"] });
  assert.deepEqual(wide.rows, []);
  assert.deepEqual(narrow.rows, []);
  assert.equal(wide.excluded.conflicting_events, 2);
  assert.equal(narrow.excluded.conflicting_events, 2);
  assert.equal(narrow.excluded.orphan_endings, 0);

  const r3 = id();
  const retired = scoreRuns([start(v, r3, 0), end(v, r3, 1, "ready", { tool: "retired-tool" })]);
  assert.deepEqual(retired.rows, []);
  assert.equal(retired.excluded.conflicting_events, 1);
  assert.equal(retired.excluded.invalid, 1);
});

test("a copy of a unanimous ending from before the start does not hide the ending after it", () => {
  const v = id(), r1 = id(), r2 = id();
  const result = scoreRuns([
    end(v, r1, 0, "ready", { ms: 900 }), start(v, r1, 1), end(v, r1, 2, "ready", { ms: 400 }),
    end(v, r2, 3, "failed"), start(v, r2, 4), end(v, r2, 5, "ready"),
  ]);
  const row = rowOf(result);
  assert.deepEqual([row.starts, row.ready, row.unknown, row.duplicate_endings, row.p95_ms], [2, 1, 1, 2, 400]);
});

test("missing and pre-start endings stay unknown and orphan runs stay out of the rows", () => {
  const v = id(), [r1, r2, r3] = [id(), id(), id()];
  const result = scoreRuns([
    start(v, r1, 0),
    end(v, r2, 1, "ready"), start(v, r2, 2),
    end(v, r3, 3, "ready"),
  ]);
  const row = rowOf(result);
  assert.deepEqual([row.starts, row.ready, row.unknown], [2, 0, 2]);
  assert.equal(result.excluded.orphan_endings, 1);
});
