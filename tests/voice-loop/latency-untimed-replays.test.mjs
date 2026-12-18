import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { voiceLatency } from "../../scripts/analytics/voice-latency.mjs";

const T0 = Date.parse("2026-12-14T20:00:00Z");
const VISIT = randomUUID();

// A normalized row. `second` is relative to T0, so rows can share one batch timestamp.
const row = (event, run, second, props) => ({
  event, uuid: randomUUID(), distinct_id: VISIT, timestamp: new Date(T0 + 1000 * second).toISOString(),
  properties: { release: "deadbeef", tool: "voice", surface: "panel", client: "openai", run, ...props },
});

// A ready run with the given playback rows as [action, second, extra].
function run(playback) {
  const id = randomUUID();
  return [
    row("td_run_started", id, 0, { action: "script", warm: false }),
    row("td_run_finished", id, 1, { action: "ready", ms: 900, backend: "webgpu", warm: false, reused: 0, chunks: 2 }),
    ...playback.map(([action, second, extra]) => row("td_playback", id, second, { action, ...extra })),
  ];
}

// Replays carry a player but no ms, as the panel reports them.
const replays = (count, from) =>
  Array.from({ length: count }, (_, i) => ["replayed", from + i, { player: "web_audio", rate_pct: 100 }]);

const startFields = r => {
  const { raw_starts, runs_with_start, untimed_starts, repeated_playback_starts, blocked_without_start } = r;
  return { raw_starts, runs_with_start, untimed_starts, repeated_playback_starts, blocked_without_start };
};

test("many untimed replays after one timed start keep that start as the run's only timing", () => {
  const data = run([["started", 2, { ms: 450, player: "web_audio" }], ...replays(60, 3)]);
  // Replays sent in the same Worker batch as the start share its timestamp.
  data.push(...run([["started", 2, { ms: 610, player: "web_audio" }], ...replays(40, 2).map(([a, , x]) => [a, 2, x])]));

  for (const events of [data, [...data].reverse()]) {
    const r = voiceLatency(events);
    assert.equal(r.rows.length, 1);
    const [only] = r.rows;
    assert.equal(only.runs, 2);
    assert.equal(only.outcomes.ready, 2);
    assert.deepEqual(startFields(only),
      { raw_starts: 2, runs_with_start: 2, untimed_starts: 0, repeated_playback_starts: 0, blocked_without_start: 0 });
    assert.equal(only.start.n, 2);
    assert.equal(only.start.p50, 450);
    assert.equal(only.start.max, 610);
    assert.deepEqual(only.start.players, { device: 0, media: 0, stream: 0, web_audio: 2 });
    assert.equal(only.generation.n, 2);
    assert.deepEqual(r.excluded, { invalid: 0, duplicate_events: 0, unbound: 0 });
    assert.deepEqual(r.data_quality,
      { orphan_runs: 0, repeated_run_starts: 0, conflicting_endings: 0, conflicting_cohort: 0 });
  }
});

test("a replay-only run has no start and does not dilute a timed run in its cohort", () => {
  const replayOnly = run(replays(25, 2));
  let r = voiceLatency(replayOnly);
  assert.equal(r.rows.length, 1);
  assert.equal(r.rows[0].runs, 1);
  assert.equal(r.rows[0].outcomes.ready, 1);
  assert.deepEqual(startFields(r.rows[0]),
    { raw_starts: 0, runs_with_start: 0, untimed_starts: 0, repeated_playback_starts: 0, blocked_without_start: 0 });
  assert.equal(r.rows[0].start.n, 0);
  assert.equal(r.rows[0].start.p50, null);
  assert.equal(r.rows[0].start.tails.p90, "no_data");
  assert.deepEqual(r.rows[0].start.players, { device: 0, media: 0, stream: 0, web_audio: 0 });
  assert.equal(r.rows[0].generation.n, 1);

  r = voiceLatency([...replayOnly, ...run([["started", 2, { ms: 300, player: "web_audio" }], ...replays(5, 3)])]);
  assert.equal(r.rows.length, 1);
  assert.equal(r.rows[0].runs, 2);
  assert.deepEqual(startFields(r.rows[0]),
    { raw_starts: 1, runs_with_start: 1, untimed_starts: 0, repeated_playback_starts: 0, blocked_without_start: 0 });
  assert.equal(r.rows[0].start.n, 1);
  assert.equal(r.rows[0].start.p50, 300);
  assert.deepEqual(r.rows[0].start.players, { device: 0, media: 0, stream: 0, web_audio: 1 });
});
