import test from "node:test";
import assert from "node:assert/strict";
import { scoreRuns } from "../scripts/analytics/runs.mjs";
import { RUN_MARK_STAGES } from "../src/telemetry/vocab.js";

let n = 0;
const id = () => {
  const hex = (++n).toString(16).padStart(12, "0");
  return `00000000-0000-4000-8000-${hex}`;
};
const at = (s) => new Date(Date.UTC(2026, 11, 1, 0, 0, s)).toISOString();

function start(visit, run, t, props = {}) {
  return {
    event: "td_run_started",
    uuid: id(),
    timestamp: at(t),
    distinct_id: visit,
    properties: { tool: "transcribe", surface: "web", action: "file", run, distinct_id: visit, ...props },
  };
}
function end(visit, run, t, action, props = {}) {
  return {
    event: "td_run_finished",
    uuid: id(),
    timestamp: at(t),
    distinct_id: visit,
    properties: { tool: "transcribe", surface: "web", action, run, distinct_id: visit, ...props },
  };
}
const rowOf = (result, tool = "transcribe", surface = "web") =>
  result.rows.find((r) => r.tool === tool && r.surface === surface);

test("counts outcomes, minutes and p95 per tool and surface", () => {
  const v = id();
  const runs = Array.from({ length: 4 }, id);
  const result = scoreRuns([
    start(v, runs[0], 0),
    end(v, runs[0], 5, "ready", { ms: 100, processed_s: 120 }),
    start(v, runs[1], 10),
    end(v, runs[1], 15, "step_complete", { ms: 300, processed_s: 30 }),
    start(v, runs[2], 20),
    end(v, runs[2], 25, "cancelled"),
    start(v, runs[3], 30, { surface: "panel" }),
  ]);
  const web = rowOf(result);
  assert.equal(web.starts, 3);
  assert.equal(web.ready, 1);
  assert.equal(web.step_complete, 1);
  assert.equal(web.cancelled, 1);
  assert.equal(web.transcription_minutes, 2.5);
  assert.equal(web.p95_ms, 300);
  const panel = rowOf(result, "transcribe", "panel");
  assert.equal(panel.starts, 1);
  assert.equal(panel.unknown, 1);
  assert.equal(panel.p95_ms, null);
});

test("a redelivered event and a duplicate ending are counted once", () => {
  const v = id(), r = id();
  const s = start(v, r, 0);
  const e1 = end(v, r, 5, "ready", { processed_s: 60 });
  const e2 = end(v, r, 6, "ready", { processed_s: 60 });
  const result = scoreRuns([s, s, e1, e1, e2]);
  const row = rowOf(result);
  assert.equal(row.starts, 1);
  assert.equal(row.ready, 1);
  assert.equal(row.duplicate_endings, 1);
  assert.equal(row.transcription_minutes, 1);
  assert.equal(result.excluded.duplicate_events, 2);
});

test("conflicting endings are unknown, not a success or failure", () => {
  const v = id(), r = id();
  const row = rowOf(scoreRuns([start(v, r, 0), end(v, r, 2, "ready"), end(v, r, 3, "failed")]));
  assert.deepEqual([row.ready, row.failed, row.unknown, row.duplicate_endings], [0, 0, 1, 1]);
});

test("the same run id in different visits stays separate", () => {
  const r = id();
  const a = id(), b = id();
  const row = rowOf(scoreRuns([start(a, r, 0), end(a, r, 1, "ready"), start(b, r, 0), end(b, r, 1, "failed")]));
  assert.equal(row.starts, 2);
  assert.equal(row.ready, 1);
  assert.equal(row.failed, 1);
});

test("explicit retries match failed runs and success recovers the linked failure", () => {
  const v = id();
  const [r1, r2, r3] = [id(), id(), id()];
  const row = rowOf(
    scoreRuns([
      start(v, r1, 0),
      end(v, r1, 2, "timeout"),
      start(v, r2, 3, {retry:true, retry_of:r1}),
      end(v, r2, 4, "failed"),
      start(v, r3, 5, {retry:true, retry_of:r2}),
      end(v, r3, 6, "ready"),
    ]),
  );
  assert.equal(row.failed, 2);
  assert.equal(row.retries, 2);
  assert.equal(row.recovered, 1);
});

test("a start that overlaps a running failure is not a retry", () => {
  const v = id();
  const [r1, r2] = [id(), id()];
  const row = rowOf(scoreRuns([start(v, r1, 0), start(v, r2, 1), end(v, r1, 2, "failed"), end(v, r2, 3, "ready")]));
  assert.equal(row.retries, 0);
  assert.equal(row.recovered, 0);
});

test("unattributable events are excluded and no ids or raw strings are returned", () => {
  const v = id(), r = id(), orphan = id(), mixed = id();
  const result = scoreRuns([
    start(v, r, 0, { tool: "made-up-tool" }),
    start(v, id(), 0, { surface: "desktop" }),
    start(v, id(), 0, { action: "freeform text" }),
    { ...start(v, id(), 0), distinct_id: "someone@example.com" },
    start(v, id(), 0, { distinct_id: id() }),
    { ...start(v, id(), 0), timestamp: "not a date" },
    end(v, orphan, 1, "ready"),
    start(v, mixed, 0),
    end(v, mixed, 1, "ready", { tool: "voice" }),
  ]);
  assert.deepEqual(result.rows, []);
  assert.equal(result.excluded.invalid, 6);
  assert.equal(result.excluded.orphan_endings, 1);
  assert.equal(result.excluded.conflicting_events, 1);

  const ok = scoreRuns([start(v, r, 0), end(v, r, 1, "ready", { ms: 5 })]);
  const text = JSON.stringify(ok);
  assert.ok(!text.includes(v) && !text.includes(r));
  for (const [key, value] of Object.entries(ok.rows[0])) {
    // Stage counts: fixed stage labels to numbers.
    if (key === "hidden_stages") {
      assert.ok(Object.entries(value).every(([k, n]) => RUN_MARK_STAGES.includes(k) && typeof n === "number"));
      continue;
    }
    assert.ok(typeof value === "number" || value === null || ["transcribe", "web"].includes(value));
  }
});

test("respects a narrower tool allowlist and tolerates bad input", () => {
  const v = id(), r = id();
  assert.deepEqual(scoreRuns([start(v, r, 0)], { tools: ["voice"] }).rows, []);
  assert.deepEqual(scoreRuns(null).rows, []);
});

test("unfinished runs are split by the page's last word: interrupted, closed or hidden at a stage", () => {
  const v = id();
  const card = { tool: "voice", surface: "panel" };
  const mark = (event, run, t, action, props = {}) => ({ ...start(v, run, t, { ...card, action, ...props }), event });
  const [killed, left, crashed, quiet, fine] = Array.from({ length: 5 }, id);
  const result = scoreRuns([
    // Hidden mid-load and never heard from again: the card was killed.
    start(v, killed, 0, { ...card, action: "script" }), mark("td_run_hidden", killed, 1, "load", { heap_pct: 91 }),
    // Hidden, then closed: the person or the host closed it.
    start(v, left, 0, { ...card, action: "script" }), mark("td_run_hidden", left, 1, "infer"), mark("td_run_closed", left, 2, "infer"),
    // A website reload found it cut off.
    start(v, crashed, 0, { ...card, action: "script" }), mark("td_run_interrupted", crashed, 3, "reload"),
    // No sign at all.
    start(v, quiet, 0, { ...card, action: "script" }),
    // Hidden, then finished: not unfinished.
    start(v, fine, 0, { ...card, action: "script" }), mark("td_run_hidden", fine, 1, "load"),
    end(v, fine, 2, "ready", card),
    // A mark with no start here is ignored.
    mark("td_run_hidden", id(), 1, "load"),
  ]);
  const row = rowOf(result, "voice", "panel");
  assert.deepEqual([row.starts, row.ready, row.unknown, row.interrupted, row.closed, row.hidden], [5, 1, 4, 1, 1, 1]);
  assert.deepEqual(row.hidden_stages, { load: 1 });
  assert.equal(result.excluded.orphan_endings, 0);
});
