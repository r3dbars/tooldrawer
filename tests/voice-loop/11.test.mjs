import test from "node:test";
import assert from "node:assert/strict";
import { voiceLatency, distribution, TAIL_FLOORS } from "../../scripts/analytics/voice-latency.mjs";

// Deterministic ids and clock so every run of this file sees identical input.
let serial = 0;
const uid = () => `00000000-0000-4000-8000-${(++serial).toString(16).padStart(12, "0")}`;
const T0 = Date.UTC(2026, 11, 14, 20, 0, 0);
let tick = 0;
const at = () => new Date(T0 + 1000 * ++tick).toISOString();

const row = (event, visit, props, timestamp = at()) => ({
  event, uuid: uid(), distinct_id: visit, timestamp,
  properties: { release: "deadbeef", tool: "voice", surface: "panel", client: "openai", ...props },
});

// One complete ready run: start, ending and one timed playback start.
function run(visit, genMs, startMs) {
  const id = uid();
  return [
    row("td_run_started", visit, { action: "script", run: id, warm: false }),
    row("td_run_finished", visit, { action: "ready", run: id, warm: false, ms: genMs, backend: "webgpu", reused: 0, chunks: 2 }),
    row("td_playback", visit, { action: "started", run: id, ms: startMs, player: "web_audio" }),
  ];
}

// n runs whose timings are heavily tied: every value repeats.
const runs = (n, visit = "visit-a") => Array.from({ length: n }, (_, i) => run(visit, 900 + (i % 3) * 100, 400)).flat();
const only = r => { assert.equal(r.rows.length, 1); return r.rows[0]; };

test("p99 floor flips exactly at n=1000 and stays rank-based under fully tied values", () => {
  assert.equal(TAIL_FLOORS.p99, 1000);
  const cases = [[999, 9, "exploratory"], [1000, 10, "floor_met"], [1001, 10, "floor_met"], [1099, 10, "floor_met"], [1100, 11, "floor_met"]];
  for (const [n, beyond, label] of cases) {
    const d = distribution(Array(n).fill(250));
    assert.equal(d.n, n);
    assert.deepEqual([d.p50, d.p90, d.p95, d.p99, d.max], [250, 250, 250, 250, 250], `n=${n}`);
    assert.equal(d.beyond.p99, beyond, `n=${n} beyond`);
    assert.equal(d.tails.p99, label, `n=${n} label`);
    // A tied top never reads as the rank-n maximum once there is room beyond the threshold.
    assert.deepEqual([d.tails.p90, d.tails.p95], ["floor_met", "floor_met"]);
  }
});

test("ties straddling the n=1000 p99 rank pick the 990th observation", () => {
  const atBoundary = distribution([...Array(10).fill(500), ...Array(990).fill(100)]);
  assert.deepEqual([atBoundary.p99, atBoundary.max, atBoundary.beyond.p99, atBoundary.tails.p99], [100, 500, 10, "floor_met"]);
  const pastBoundary = distribution([...Array(11).fill(500), ...Array(989).fill(100)]);
  assert.deepEqual([pastBoundary.p99, pastBoundary.max, pastBoundary.tails.p99], [500, 500, "floor_met"]);
  // Every value twice: 0,0,1,1,...,499,499. Rank 990 is the value 494.
  const pairs = distribution(Array.from({ length: 1000 }, (_, i) => 999 - i).map(v => v >> 1));
  assert.deepEqual([pairs.p50, pairs.p90, pairs.p95, pairs.p99, pairs.max], [249, 449, 474, 494, 499]);
});

test("invalid values near the floor never count toward n", () => {
  const values = [...Array(999).fill(300), -1, 1.5, null, NaN, "300", 86400001];
  const d = distribution(values);
  assert.equal(d.n, 999);
  assert.deepEqual([d.beyond.p99, d.tails.p99], [9, "exploratory"]);
  assert.equal(distribution([...values, 86400000]).tails.p99, "floor_met");
});

test("duplicate deliveries of the same events do not lift 999 runs over the floor", () => {
  const events = runs(999);
  // Replay the last 30 rows verbatim (same uuids): a retried batch.
  const replay = events.slice(-30).map(e => structuredClone(e));
  const r = voiceLatency([...events, ...replay]);
  assert.equal(r.excluded.duplicate_events, 30);
  const g = only(r);
  assert.equal(g.runs, 999);
  for (const d of [g.generation, g.start]) {
    assert.equal(d.n, 999);
    assert.deepEqual([d.beyond.p99, d.tails.p99], [9, "exploratory"]);
  }
  assert.deepEqual([g.generation.p50, g.generation.p99, g.generation.max], [1000, 1100, 1100]);

  const crossed = only(voiceLatency([...events, ...replay, ...runs(1)]));
  assert.equal(crossed.generation.n, 1000);
  assert.deepEqual([crossed.generation.beyond.p99, crossed.generation.tails.p99], [10, "floor_met"]);
  assert.equal(crossed.start.tails.p99, "floor_met");
});

test("a re-sent run start with a fresh uuid is a data-quality run, not the 1000th observation", () => {
  const events = runs(999);
  const extra = run("visit-b", 900, 400);
  const restart = { ...extra[0], uuid: uid(), timestamp: at() };
  const r = voiceLatency([...events, ...extra, restart]);
  assert.equal(r.data_quality.repeated_run_starts, 1);
  const g = only(r);
  assert.deepEqual([g.runs, g.generation.n, g.generation.tails.p99], [999, 999, "exploratory"]);
});

test("playback start ties at the 1000th run: one timed observation per run, same-instant starts are untimed", () => {
  const base = runs(999);

  // Two starts at different times count once, from the first.
  const twice = run("visit-c", 900, 50);
  twice.push(row("td_playback", "visit-c", { action: "started", run: twice[0].properties.run, ms: 99999, player: "media" }));
  const g1 = only(voiceLatency([...base, ...twice]));
  assert.deepEqual([g1.start.n, g1.start.tails.p99, g1.repeated_playback_starts, g1.raw_starts], [1000, "floor_met", 1, 1001]);
  assert.equal(g1.start.max, 400);
  assert.equal(g1.start.players.web_audio, 1000);

  // Two starts sharing one batch timestamp cannot be ordered, so that run stays untimed.
  const tied = run("visit-d", 900, 50);
  const when = tied[2].timestamp;
  tied.push(row("td_playback", "visit-d", { action: "started", run: tied[0].properties.run, ms: 60, player: "web_audio" }, when));
  const g2 = only(voiceLatency([...base, ...tied]));
  assert.deepEqual([g2.untimed_starts, g2.start.n, g2.start.beyond.p99, g2.start.tails.p99], [1, 999, 9, "exploratory"]);
  // Generation is independent of playback ambiguity and does reach the floor.
  assert.deepEqual([g2.generation.n, g2.generation.tails.p99], [1000, "floor_met"]);
});
