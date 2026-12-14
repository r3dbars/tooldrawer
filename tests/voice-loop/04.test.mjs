import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { voiceOutcomes } from "../../scripts/analytics/voice-outcomes.mjs";

const T0 = Date.parse("2026-12-14T20:00:00Z");
let clock = 0;

// Every visit shares release, surface and client, so the visit is the only thing that differs.
function visit() {
  const distinct_id = randomUUID(), rows = [];
  const emit = (event, action, props = {}) => {
    rows.push({
      event, uuid: randomUUID(), timestamp: new Date(T0 + 1000 * clock++).toISOString(), distinct_id,
      properties: { release: "deadbeef", tool: "voice", surface: "panel", client: "openai", action, ...props },
    });
  };
  return { rows, emit };
}

const panel = (r) => {
  assert.equal(r.rows.length, 1);
  return r.rows[0];
};
const clean = (r) => {
  for (const [k, n] of Object.entries(r.data_quality)) assert.equal(n, 0, `data_quality.${k}`);
  assert.equal(r.unknown.orphan_runs, 0);
};

test("control: a retry of a failed run in the same visit counts as recovered", () => {
  const a = visit(), failed = randomUUID(), retry = randomUUID();
  a.emit("td_run_started", "script", { run: failed });
  a.emit("td_run_finished", "failed", { run: failed, problem: "network" });
  a.emit("td_run_started", "script", { run: retry, retry: true, retry_of: failed });
  a.emit("td_run_finished", "ready", { run: retry });

  const r = voiceOutcomes(a.rows);
  clean(r);
  const p = panel(r);
  assert.equal(p.attempts, 2);
  assert.equal(p.production.retries, 1);
  assert.equal(p.production.retry_recovered, 1);
});

test("the same run id in two visits stays two attempts, not a repeated start", () => {
  const run = randomUUID(), a = visit(), b = visit();
  a.emit("td_run_started", "script", { run });
  a.emit("td_run_finished", "failed", { run, problem: "network" });
  b.emit("td_run_started", "script", { run });
  b.emit("td_run_finished", "ready", { run });

  const r = voiceOutcomes([...a.rows, ...b.rows]);
  clean(r);
  const p = panel(r);
  assert.equal(p.attempts, 2);
  assert.deepEqual([p.outcome.failed, p.outcome.ready], [1, 1]);
  assert.equal(p.production.retry_recovered, 0);
});

test("a retry cannot reach a failed run of the same id in another visit", () => {
  const failed = randomUUID(), a = visit(), b = visit();
  a.emit("td_run_started", "script", { run: failed });
  a.emit("td_run_finished", "failed", { run: failed, problem: "network" });
  // Visit B never started `failed`; its retry points at an id that only failed elsewhere.
  const retry = randomUUID();
  b.emit("td_run_started", "script", { run: retry, retry: true, retry_of: failed });
  b.emit("td_run_finished", "ready", { run: retry });

  const r = voiceOutcomes([...a.rows, ...b.rows]);
  clean(r);
  const p = panel(r);
  assert.equal(p.attempts, 2);
  assert.equal(p.production.retries, 1);
  assert.equal(p.production.retry_recovered, 0);
});

test("a retry resolves retry_of in its own visit when another visit failed the same id", () => {
  const shared = randomUUID(), a = visit(), b = visit();
  a.emit("td_run_started", "script", { run: shared });
  a.emit("td_run_finished", "failed", { run: shared, problem: "network" });
  // In visit B the run with the same id succeeded, so retrying it is not a recovery.
  b.emit("td_run_started", "script", { run: shared });
  b.emit("td_run_finished", "ready", { run: shared });
  const retry = randomUUID();
  b.emit("td_run_started", "script", { run: retry, retry: true, retry_of: shared });
  b.emit("td_run_finished", "ready", { run: retry });

  const r = voiceOutcomes([...a.rows, ...b.rows]);
  clean(r);
  const p = panel(r);
  assert.equal(p.attempts, 3);
  assert.deepEqual([p.outcome.failed, p.outcome.ready], [1, 2]);
  assert.equal(p.production.retry_recovered, 0);

  // Mirror: B's own copy failed, A's succeeded. Recovery is credited once, to B.
  const c = visit(), d = visit(), other = randomUUID(), again = randomUUID();
  c.emit("td_run_started", "script", { run: other });
  c.emit("td_run_finished", "ready", { run: other });
  d.emit("td_run_started", "script", { run: other });
  d.emit("td_run_finished", "timeout", { run: other, problem: "timeout" });
  d.emit("td_run_started", "script", { run: again, retry: true, retry_of: other });
  d.emit("td_run_finished", "ready", { run: again });
  assert.equal(panel(voiceOutcomes([...c.rows, ...d.rows])).production.retry_recovered, 1);
});

test("a retry in one visit is not credited when the same retry and failed ids repeat elsewhere", () => {
  // Both visits reuse the same failed and retry ids; only visit A actually recovers.
  const failed = randomUUID(), retry = randomUUID(), a = visit(), b = visit();
  a.emit("td_run_started", "script", { run: failed });
  a.emit("td_run_finished", "failed", { run: failed, problem: "network" });
  a.emit("td_run_started", "script", { run: retry, retry: true, retry_of: failed });
  a.emit("td_run_finished", "ready", { run: retry });
  b.emit("td_run_started", "script", { run: failed });
  b.emit("td_run_finished", "ready", { run: failed });
  b.emit("td_run_started", "script", { run: retry, retry: true, retry_of: failed });
  b.emit("td_run_finished", "ready", { run: retry });

  const r = voiceOutcomes([...b.rows, ...a.rows]);
  clean(r);
  const p = panel(r);
  assert.equal(p.attempts, 4);
  assert.equal(p.production.retries, 2);
  assert.equal(p.production.retry_recovered, 1);
});

test("playback blocked in one visit is not recovered by a start under the same run id in another", () => {
  const run = randomUUID(), a = visit(), b = visit();
  a.emit("td_run_started", "script", { run });
  a.emit("td_run_finished", "ready", { run });
  a.emit("td_playback", "blocked", { run });
  b.emit("td_run_started", "script", { run });
  b.emit("td_run_finished", "ready", { run });
  b.emit("td_playback", "started", { run });

  const r = voiceOutcomes([...a.rows, ...b.rows]);
  clean(r);
  const p = panel(r);
  assert.equal(p.attempts, 2);
  assert.equal(p.playback.played, 1);
  assert.equal(p.playback.recovered, 0);
  assert.equal(p.playback.unrecovered, 1);
  assert.equal(p.failures.playback_unrecovered, 1);
});
