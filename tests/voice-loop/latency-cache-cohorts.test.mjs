import test from "node:test";
import assert from "node:assert/strict";
import { columns } from "../../scripts/analytics/export.mjs";
import { report } from "../../scripts/agent-report.mjs";

// Rows arrive the way the PostHog connector returns the fixed projection: pipe-delimited
// strings after a taxonomy warning, "(null)" for absent properties, and the report's own
// loader normalizes them. Field sets mirror what the panel emits for each kind of take.
const T0 = Date.UTC(2026, 11, 14, 20, 0, 0);
let ids = 0, tick = 0;
const id = () => `00000000-0000-4000-8000-${(++ids).toString(16).padStart(12, "0")}`;
const stamp = () => new Date(T0 + 1000 * ++tick).toISOString().replace("Z", "000Z");
const PANEL = { release: "deadbeef", tool: "voice", surface: "panel", client: "openai" };

function row(visit, event, props) {
  const values = { uuid: id(), timestamp: stamp(), distinct_id: visit, event, ...PANEL, ...props };
  return columns.map(k => (values[k] === undefined ? "(null)" : String(values[k]))).join("|");
}

// A synthesized take: start, ready ending with sentence counts, first playback start.
function synth(visit, { warm, ms, reused, chunks, start }) {
  const run = id();
  return {
    run,
    lines: [
      row(visit, "td_run_started", { action: "script", run, workflow: run, warm, save_only: false }),
      row(visit, "td_run_finished", { action: "ready", run, workflow: run, warm, save_only: false, ms,
        backend: "webgpu", model: "kokoro", cache: false, fallback: false, stalls: 0, stall_ms: 0,
        reused, chunks, audio_s: 6 }),
      row(visit, "td_playback", { action: "started", run, workflow: run, ms: start, player: "web_audio" }),
    ],
  };
}

// A whole-take cache hit: the new run ends with cache:true and no backend or sentence
// counts. Restoring the take rebinds playback to the run that made it, after a restore.
function cacheHit(visit, { warm, ms, original, replay }) {
  const run = id();
  return [
    row(visit, "td_run_started", { action: "script", run, workflow: run, warm, save_only: false }),
    row(visit, "td_run_finished", { action: "ready", run, workflow: run, warm, save_only: false, ms,
      cache: true, model: "cached", audio_s: 6 }),
    row(visit, "td_artifact", { action: "restored", run: original, workflow: original }),
    row(visit, "td_playback", { action: "started", run: original, workflow: original, ms: replay, player: "web_audio" }),
  ];
}

function export_() {
  const a = "11111111-1111-4111-8111-111111111111", b = "22222222-2222-4222-8222-222222222222";
  const coldA = synth(a, { warm: false, ms: 4120, reused: 0, chunks: 4, start: 1730 });
  const warmA = synth(a, { warm: true, ms: 910, reused: 0, chunks: 3, start: 380 });
  const partA = synth(a, { warm: true, ms: 460, reused: 2, chunks: 5, start: 310 });
  const coldB = synth(b, { warm: false, ms: 3880, reused: 0, chunks: 4, start: 1650 });
  const warmB = synth(b, { warm: true, ms: 870, reused: 0, chunks: 3, start: 410 });
  const partB = synth(b, { warm: true, ms: 520, reused: 1, chunks: 3, start: 290 });
  const lines = [
    ...coldA.lines, ...warmA.lines, ...partA.lines,
    ...cacheHit(a, { warm: true, ms: 4, original: warmA.run, replay: 35 }),
    ...coldB.lines, ...warmB.lines, ...partB.lines,
    // The engine was released before this replay, so the cache hit starts cold.
    ...cacheHit(b, { warm: false, ms: 6, original: partB.run, replay: 40 }),
  ];
  return { results: ["Warning: some properties are not in the taxonomy", columns.join("|"), ...lines].join("\n") };
}

const shape = r => ({
  backend: r.backend, warm: r.warm, reuse: r.reuse, runs: r.runs, ready: r.outcomes.ready,
  generation: [r.generation.n, r.generation.p50, r.generation.max],
  start: [r.start.n, r.start.p50, r.start.max], raw_starts: r.raw_starts, repeats: r.repeated_playback_starts,
});

test("cold, warm, partial reuse and cache hits stay in separate latency cohorts", () => {
  const latency = report(export_()).voice.latency;

  assert.deepEqual(latency.excluded, { invalid: 0, duplicate_events: 0, unbound: 0 });
  assert.deepEqual(latency.data_quality,
    { orphan_runs: 0, repeated_run_starts: 0, conflicting_endings: 0, conflicting_cohort: 0 });
  for (const r of latency.rows) assert.deepEqual([r.surface, r.host], ["panel", "openai"]);

  assert.deepEqual(latency.rows.map(shape), [
    { backend: "webgpu", warm: false, reuse: "none", runs: 2, ready: 2,
      generation: [2, 3880, 4120], start: [2, 1650, 1730], raw_starts: 2, repeats: 0 },
    { backend: "webgpu", warm: true, reuse: "none", runs: 2, ready: 2,
      generation: [2, 870, 910], start: [2, 380, 410], raw_starts: 2, repeats: 0 },
    { backend: "webgpu", warm: true, reuse: "partial", runs: 2, ready: 2,
      generation: [2, 460, 520], start: [2, 290, 310], raw_starts: 2, repeats: 0 },
    // A cache hit carries no backend and no start of its own: its replay belongs to the
    // original run after restoration, which the method leaves out of first-start timing.
    { backend: null, warm: false, reuse: "cached", runs: 1, ready: 1,
      generation: [1, 6, 6], start: [0, null, null], raw_starts: 0, repeats: 0 },
    { backend: null, warm: true, reuse: "cached", runs: 1, ready: 1,
      generation: [1, 4, 4], start: [0, null, null], raw_starts: 0, repeats: 0 },
  ]);
});

test("string-typed connector values still separate warm from cold and cached from synthesized", () => {
  const { rows } = report(export_()).voice.latency;
  for (const r of rows) {
    assert.equal(typeof r.warm, "boolean", "warm must be normalized from 'true'/'false'");
    assert.equal(r.generation.tails.p90, "max", "two-run cohorts are labelled, not hidden");
  }
  const cold = rows.filter(r => r.warm === false), cached = rows.filter(r => r.reuse === "cached");
  // Pooling would drag cold synthesis toward cache-hit milliseconds, or the reverse.
  assert.ok(cold.every(r => r.reuse === "cached" ? r.generation.max < 100 : r.generation.p50 > 3000));
  assert.ok(cached.every(r => r.generation.max < 100 && r.start.n === 0));
  // Post-restoration replays (35 ms, 40 ms) never leak into the original runs' first starts.
  assert.ok(rows.every(r => r.start.p50 === null || r.start.p50 >= 290));
});
