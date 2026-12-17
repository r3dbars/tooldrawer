import test from "node:test";
import assert from "node:assert/strict";
import { experiments, EXPERIMENT, VARIANTS } from "../scripts/analytics/experiments.mjs";

let seq = 0;
const id = () => `00000000-0000-4000-8000-${(++seq).toString(16).padStart(12, "0")}`;
const at = (s) => new Date(Date.UTC(2026, 11, 1, 0, 0, s)).toISOString();

function start(visit, run, t, variant, props = {}) {
  return {
    uuid: id(),
    event: "td_run_started",
    timestamp: at(t),
    distinct_id: visit,
    properties: {
      tool: "voice",
      surface: "web",
      action: "script",
      run,
      distinct_id: visit,
      experiment: EXPERIMENT,
      variant,
      ...props,
    },
  };
}

function play(visit, run, t, action, props = {}) {
  return {
    uuid: id(),
    event: "td_playback",
    timestamp: at(t),
    distinct_id: visit,
    properties: { tool: "voice", surface: "web", action, run, distinct_id: visit, ...props },
  };
}

function finish(visit, run, t, action, props = {}) {
  return {
    uuid: id(),
    event: "td_run_finished",
    timestamp: at(t),
    distinct_id: visit,
    properties: {
      tool: "voice",
      surface: "web",
      action,
      run,
      distinct_id: visit,
      ...props,
    },
  };
}

test("aggregates control and treatment by assigned visits and run+visit outcomes", () => {
  const c1 = id(), c2 = id(), t1 = id(), t2 = id();
  const [rc1a, rc1b, rc2, rt1, rt2] = [id(), id(), id(), id(), id()];
  const report = experiments([
    start(c1, rc1a, 0, "control"),
    finish(c1, rc1a, 4, "ready", { first_ms: 500, ms: 1200 }),
    start(c1, rc1b, 10, "control"),
    finish(c1, rc1b, 15, "failed"),
    start(c2, rc2, 20, "control"),
    finish(c2, rc2, 24, "ready", { first_ms: 700, ms: 1600 }),
    start(t1, rt1, 30, "treatment"),
    finish(t1, rt1, 32, "ready", { first_ms: 250, ms: 900 }),
    start(t2, rt2, 40, "treatment"),
    finish(t2, rt2, 43, "timeout"),
  ]);

  assert.equal(report.experiment, "voice_startup");
  assert.equal(report.analysis, "intent_to_treat");
  assert.deepEqual(Object.keys(report.variants), [...VARIANTS]);

  const { control, treatment } = report.variants;
  assert.equal(control.visits, 2);
  assert.equal(control.runs, 3);
  assert.equal(control.finished, 3);
  assert.equal(control.missing, 0);
  assert.equal(control.outcomes.ready, 2);
  assert.equal(control.outcomes.failed, 1);
  assert.deepEqual(control.visit_counts, {
    finished: 2, ready: 2, failed: 1, missing: 0, fallback: 0,
    playback_started: 0, playback_blocked: 0, playback_missing: 2,
  });
  assert.deepEqual(control.first_ms, { count: 2, p50: 500, p95: 700 });
  assert.deepEqual(control.ms, { count: 2, p50: 1200, p95: 1600 });

  assert.equal(treatment.visits, 2);
  assert.equal(treatment.runs, 2);
  assert.equal(treatment.finished, 2);
  assert.equal(treatment.outcomes.ready, 1);
  assert.equal(treatment.outcomes.timeout, 1);
  assert.deepEqual(treatment.visit_counts, {
    finished: 2, ready: 1, failed: 1, missing: 0, fallback: 0,
    playback_started: 0, playback_blocked: 0, playback_missing: 1,
  });
  assert.deepEqual(treatment.first_ms, { count: 1, p50: 250, p95: 250 });
  assert.equal(treatment.rates.ready, 0.5);
  assert.equal(treatment.rates.visit_ready, 0.5);
});

test("counts missing endings, out-of-order endings and fallbacks under intent-to-treat", () => {
  const v1 = id(), v2 = id(), v3 = id();
  const [r1, r2, r3, r4] = [id(), id(), id(), id()];
  const report = experiments([
    // Missing ending stays in treatment denominator.
    start(v1, r1, 10, "treatment"),
    // Out-of-order ending before start does not count as finished or fallback.
    start(v1, r2, 20, "treatment"),
    finish(v1, r2, 19, "ready", { fallback: true, first_ms: 100, ms: 200 }),
    // Fallback recovery stays in treatment (not dropped or moved to control).
    start(v2, r3, 30, "treatment"),
    finish(v2, r3, 35, "ready", { fallback: true, first_ms: 800, ms: 1400 }),
    // Fallback that still fails counts both failed and fallback.
    start(v3, r4, 40, "control"),
    finish(v3, r4, 45, "failed", { fallback: true }),
  ]);

  const { control, treatment } = report.variants;
  assert.equal(treatment.visits, 2);
  assert.equal(treatment.runs, 3);
  assert.equal(treatment.finished, 1);
  assert.equal(treatment.missing, 2);
  assert.equal(treatment.outcomes.missing, 2);
  assert.equal(treatment.outcomes.ready, 1);
  assert.equal(treatment.fallback, 1);
  assert.deepEqual(treatment.visit_counts, {
    finished: 1, ready: 1, failed: 0, missing: 1, fallback: 1,
    playback_started: 0, playback_blocked: 0, playback_missing: 1,
  });
  assert.deepEqual(treatment.first_ms, { count: 1, p50: 800, p95: 800 });
  assert.equal(report.excluded.out_of_order_endings, 1);

  assert.equal(control.visits, 1);
  assert.equal(control.runs, 1);
  assert.equal(control.outcomes.failed, 1);
  assert.equal(control.fallback, 1);
  assert.equal(control.rates.fallback, 1);
});

test("separates observed clock starts, blocks and missing playback from ready runs", () => {
  const c1 = id(), c2 = id(), t1 = id(), t2 = id(), cross = id(), other = id();
  const [ra, rb, rc, rd, re, rf, rg, rh, rx, ry, ro] = Array.from({ length: 11 }, id);
  const replay = play(t1, rf, 66, "started", { player: "media", ms: 40 });
  const report = experiments([
    // Ready and the clock advanced.
    start(c1, ra, 0, "control"),
    play(c1, ra, 3, "started", { player: "web_audio", ms: 600 }),
    finish(c1, ra, 4, "ready", { first_ms: 400, ms: 900 }),
    play(c1, ra, 5, "paused"),
    // Ready but blocked, never started.
    start(c1, rb, 10, "control"),
    finish(c1, rb, 12, "ready"),
    play(c1, rb, 13, "blocked", { player: "web_audio" }),
    // Ready with no playback report at all.
    start(c2, rc, 20, "control"),
    finish(c2, rc, 22, "ready"),
    play(c2, rc, 19, "started", { player: "web_audio", ms: 5 }), // before its start
    play(c2, rc, 23, "started", { tool: "transcribe", ms: 7 }), // another tool
    play(c2, rc, 24, "ended"),
    // Streamed start, then cancelled: a start without a ready ending.
    start(c2, rd, 30, "control"),
    play(c2, rd, 32, "started", { player: "stream", ms: 1900 }),
    finish(c2, rd, 34, "cancelled"),
    // Blocked, then recovered on a second tap.
    start(t1, re, 50, "treatment"),
    finish(t1, re, 52, "ready"),
    play(t1, re, 53, "blocked", { player: "web_audio" }),
    play(t1, re, 55, "started", { player: "web_audio", ms: 2500 }),
    // Repeated start reports count one start with the first latency.
    start(t1, rf, 60, "treatment"),
    finish(t1, rf, 62, "ready"),
    play(t1, rf, 63, "started", { player: "media" }),
    replay,
    { ...replay },
    // Ending never arrived, playback did.
    start(t2, rg, 70, "treatment"),
    play(t2, rg, 72, "started", { player: "stream", ms: 1100 }),
    // Malformed playback joined to an assigned run.
    start(t2, rh, 80, "treatment"),
    finish(t2, rh, 82, "failed"),
    play(t2, rh, 83, "started", { player: "web_audio", ms: 9, surface: "desktop" }),
    play(t2, rh, 84, "warmed_up"),
    // Crossover, unassigned and runless playback stay out of every arm.
    start(cross, rx, 90, "control"),
    start(cross, ry, 91, "treatment"),
    play(cross, rx, 92, "started", { ms: 1 }),
    play(other, ro, 95, "started", { ms: 1 }),
    play(other, ro, 96, "nonsense"),
    play(other, undefined, 97, "started", { ms: 1 }),
  ]);

  const { control, treatment } = report.variants;
  assert.equal(control.outcomes.ready, 3);
  assert.equal(control.outcomes.cancelled, 1);
  assert.deepEqual(control.playback, {
    started: 2,
    blocked: 1,
    blocked_without_start: 1,
    recovered: 0,
    repeated_starts: 0,
    started_without_ready: 1,
    startup_unknown: 0,
    players: { device: 0, media: 0, stream: 1, web_audio: 1, unknown: 0 },
    ready: { started: 1, blocked: 1, missing: 1 },
    startup_ms: { count: 2, p50: 600, p95: 1900 },
  });
  assert.deepEqual(
    [control.visit_counts.playback_started, control.visit_counts.playback_blocked, control.visit_counts.playback_missing],
    [2, 1, 1],
  );
  assert.equal(control.rates.ready, 0.75);
  assert.equal(control.rates.playback_started, 0.5);
  assert.equal(control.rates.playback_blocked, 0.25);
  assert.equal(control.rates.ready_without_playback, 0.25);
  assert.equal(control.rates.visit_playback_started, 1);
  // Generation latency is unchanged by playback.
  assert.deepEqual(control.ms, { count: 1, p50: 900, p95: 900 });

  assert.equal(treatment.runs, 4);
  assert.equal(treatment.outcomes.ready, 2);
  assert.equal(treatment.outcomes.missing, 1);
  assert.deepEqual(treatment.playback, {
    started: 3,
    blocked: 1,
    blocked_without_start: 0,
    recovered: 1,
    repeated_starts: 1,
    started_without_ready: 1,
    startup_unknown: 1,
    players: { device: 0, media: 1, stream: 1, web_audio: 1, unknown: 0 },
    ready: { started: 2, blocked: 0, missing: 0 },
    startup_ms: { count: 2, p50: 1100, p95: 2500 },
  });
  assert.deepEqual(
    [treatment.visit_counts.playback_started, treatment.visit_counts.playback_blocked, treatment.visit_counts.playback_missing],
    [2, 0, 0],
  );
  assert.equal(treatment.rates.ready_without_playback, 0);

  for (const arm of [control, treatment]) {
    const { started, blocked, missing } = arm.playback.ready;
    assert.equal(started + blocked + missing, arm.outcomes.ready);
  }
  assert.equal(report.excluded.out_of_order_playback, 1);
  assert.equal(report.excluded.conflicting_playback, 1);
  assert.equal(report.excluded.invalid_playback, 2);
  assert.equal(report.excluded.duplicate_events, 1);
  assert.equal(report.excluded.crossover_visits, 1);
});

test("excludes crossover visits across starts or start-to-finish while ignoring other experiments", () => {
  const crossStart = id(), crossFinish = id(), clean = id();
  const [r1, r2, r3, r4, r5] = [id(), id(), id(), id(), id()];
  const report = experiments([
    // Same visit assigned to both control and treatment across runs.
    start(crossStart, r1, 0, "control"),
    finish(crossStart, r1, 2, "ready"),
    start(crossStart, r2, 5, "treatment"),
    finish(crossStart, r2, 7, "ready"),
    // Same visit started as control, finish reports treatment for voice_startup.
    start(crossFinish, r3, 10, "control"),
    finish(crossFinish, r3, 12, "ready", { experiment: EXPERIMENT, variant: "treatment" }),
    // Clean visit with an unrelated experiment on another run is NOT a crossover.
    start(clean, r4, 20, "treatment"),
    finish(clean, r4, 22, "ready"),
    start(clean, r5, 25, "control", { experiment: "other_experiment" }),
    finish(clean, r5, 27, "ready", { experiment: "other_experiment" }),
  ]);

  assert.equal(report.variants.control.visits, 0);
  assert.equal(report.variants.control.runs, 0);
  assert.equal(report.variants.treatment.visits, 1);
  assert.equal(report.variants.treatment.runs, 1);
  assert.equal(report.variants.treatment.outcomes.ready, 1);
  assert.equal(report.excluded.crossover_visits, 2);
  assert.equal(report.excluded.crossover_runs, 3);
  assert.equal(report.excluded.other_experiment, 2);
});

test("joins strictly by run+visit and ignores orphan endings and unassigned runs", () => {
  const sharedRun = id();
  const a = id(), b = id(), orphanVisit = id(), otherVisit = id();
  const report = experiments([
    start(a, sharedRun, 0, "control"),
    finish(a, sharedRun, 3, "ready", { ms: 400 }),
    start(b, sharedRun, 0, "treatment"),
    // Visit b has no finish; visit a's finish must not attach to visit b.
    finish(orphanVisit, id(), 5, "ready", { experiment: EXPERIMENT, variant: "treatment" }),
    // Unassigned non-experiment runs should not count as assigned or orphan endings.
    {
      uuid: id(),
      event: "td_run_started",
      timestamp: at(10),
      distinct_id: otherVisit,
      properties: { tool: "transcribe", surface: "web", action: "file", run: id() },
    },
    {
      uuid: id(),
      event: "td_run_finished",
      timestamp: at(15),
      distinct_id: otherVisit,
      properties: { tool: "transcribe", surface: "web", action: "ready", run: id() },
    },
  ]);

  assert.equal(report.variants.control.visits, 1);
  assert.equal(report.variants.control.outcomes.ready, 1);
  assert.equal(report.variants.treatment.visits, 1);
  assert.equal(report.variants.treatment.outcomes.ready, 0);
  assert.equal(report.variants.treatment.missing, 1);
  assert.equal(report.excluded.orphan_endings, 1);
  assert.equal(report.excluded.unassigned, 1);
});

test("deduplicates redelivered events and handles duplicate, conflicting and ambiguous runs", () => {
  const v = id();
  const [rDup, rConflictEnd, rAmbStart, rToolConflict] = [id(), id(), id(), id()];
  const s1 = start(v, rDup, 0, "control");
  const e1 = finish(v, rDup, 3, "ready", { first_ms: 300, ms: 600 });
  const e2 = finish(v, rDup, 5, "ready", { first_ms: 900, ms: 900, fallback: true });

  const report = experiments([
    s1,
    { ...s1 }, // duplicate uuid
    e1,
    { ...e1 }, // duplicate uuid
    e2,        // second finish with same action
    start(v, rConflictEnd, 10, "control"),
    finish(v, rConflictEnd, 12, "ready"),
    finish(v, rConflictEnd, 13, "failed"),
    start(v, rAmbStart, 20, "control"),
    start(v, rAmbStart, 21, "control"),
    start(v, rToolConflict, 30, "control"),
    finish(v, rToolConflict, 32, "ready", { tool: "transcribe" }),
  ]);

  const { control } = report.variants;
  assert.equal(report.excluded.duplicate_events, 2);
  assert.equal(report.excluded.ambiguous_runs, 1);
  assert.equal(report.excluded.conflicting_events, 1);
  assert.equal(control.visits, 1);
  assert.equal(control.runs, 2);
  assert.equal(control.finished, 1);
  assert.equal(control.outcomes.ready, 1);
  assert.equal(control.outcomes.conflicting, 1);
  assert.equal(control.duplicate_endings, 2);
  assert.equal(control.fallback, 1);
  assert.deepEqual(control.first_ms, { count: 1, p50: 300, p95: 300 });
});

test("emits no identifiers, raw strings or winner claims and tolerates bad input", () => {
  const secretVisit = "visit-secret-jane@example.com";
  const secretRun = "run-secret-999";
  const secretUuid = "evt-secret-123";
  const report = experiments([
    {
      uuid: secretUuid,
      event: "td_run_started",
      timestamp: at(0),
      distinct_id: secretVisit,
      properties: {
        tool: "voice",
        surface: "web",
        action: "script",
        run: secretRun,
        experiment: EXPERIMENT,
        variant: "treatment",
        note: "private transcript text",
      },
    },
    {
      uuid: "evt-secret-124",
      event: "td_run_finished",
      timestamp: at(2),
      distinct_id: secretVisit,
      properties: {
        tool: "voice",
        surface: "web",
        action: "ready",
        run: secretRun,
        first_ms: 150,
        ms: 350,
        note: "private transcript text",
      },
    },
    // Malformed and prototype-like rows.
    null,
    {},
    { uuid: id(), event: "td_run_started", timestamp: "not-a-date", distinct_id: id(), properties: { run: id(), experiment: EXPERIMENT, variant: "control" } },
    { uuid: id(), event: "td_run_started", timestamp: at(0), distinct_id: "__proto__", properties: { run: "constructor", experiment: EXPERIMENT, variant: "__proto__" } },
    { uuid: id(), event: "td_run_started", timestamp: at(0), distinct_id: id(), properties: { run: id(), distinct_id: id(), experiment: EXPERIMENT, variant: "control" } },
    { uuid: id(), event: "td_page_viewed", timestamp: at(0), distinct_id: id(), properties: { action: "app" } },
    {
      uuid: "evt-secret-125",
      event: "td_playback",
      timestamp: at(3),
      distinct_id: secretVisit,
      properties: { tool: "voice", surface: "web", action: "started", run: secretRun, player: "web_audio", ms: 420, note: "private transcript text" },
    },
    { uuid: id(), event: "td_playback", timestamp: at(0), distinct_id: secretVisit, properties: null },
  ]);

  const text = JSON.stringify(report);
  for (const forbidden of [
    secretVisit,
    secretRun,
    secretUuid,
    "evt-secret-124",
    "evt-secret-125",
    "private transcript text",
    "2026-12",
    "winner",
    "better",
    "recommended",
    "significant",
    "verdict",
    "ship",
  ]) {
    assert.ok(!text.toLowerCase().includes(forbidden.toLowerCase()), `unexpected token in report: ${forbidden}`);
  }
  assert.equal(report.variants.treatment.visits, 1);
  assert.equal(report.variants.treatment.outcomes.ready, 1);
  assert.equal(report.excluded.invalid, 3);
  assert.equal(report.variants.treatment.playback.ready.started, 1);
  assert.deepEqual(report.variants.treatment.playback.startup_ms, { count: 1, p50: 420, p95: 420 });

  const empty = experiments(null);
  assert.equal(empty.variants.control.visits, 0);
  assert.equal(empty.variants.treatment.visits, 0);
  assert.equal(empty.variants.control.rates.ready, null);
  assert.deepEqual(empty.variants.control.first_ms, { count: 0, p50: null, p95: null });
  assert.deepEqual(empty.variants.control.playback.startup_ms, { count: 0, p50: null, p95: null });
  assert.equal(empty.variants.control.rates.playback_started, null);
});
