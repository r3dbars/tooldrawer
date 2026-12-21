import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { voiceLatency } from "../../scripts/analytics/voice-latency.mjs";

const T0 = Date.parse("2026-12-14T20:00:00Z");
const OLD = "aaaa111";
const NEW = "bbbb222";

function event(name, visit, release, second, props) {
  return {
    event: name, uuid: randomUUID(), distinct_id: visit,
    timestamp: new Date(T0 + 1000 * second).toISOString(),
    properties: { release, tool: "voice", surface: "panel", client: "openai", ...props },
  };
}

test("a run whose start and ending straddle a release keeps each release's latency apart", () => {
  const visit = randomUUID();
  const split = randomUUID();
  const control = randomUUID();
  const events = [
    // Started and began streaming before a deploy, finished after it.
    event("td_run_started", visit, OLD, 0, { action: "script", run: split, warm: false }),
    event("td_playback", visit, OLD, 1, { action: "started", run: split, ms: 350, player: "stream" }),
    event("td_run_finished", visit, NEW, 2, { action: "ready", run: split, warm: false, ms: 7777, backend: "webgpu", reused: 0, chunks: 2 }),
    event("td_playback", visit, NEW, 3, { action: "started", run: split, ms: 6666, player: "web_audio" }),
    // An unrelated complete run in the same visit on the new release.
    event("td_run_started", visit, NEW, 4, { action: "script", run: control, warm: false }),
    event("td_run_finished", visit, NEW, 5, { action: "ready", run: control, warm: false, ms: 900, backend: "webgpu", reused: 0, chunks: 2 }),
    event("td_playback", visit, NEW, 6, { action: "started", run: control, ms: 400, player: "web_audio" }),
  ];

  const r = voiceLatency(events);
  assert.deepEqual(voiceLatency([...events].reverse()), r, "delivery order must not change the result");
  assert.deepEqual(r.excluded, { invalid: 0, duplicate_events: 0, unbound: 0 });
  // The new-release half has no start of its own: data quality, not latency.
  assert.deepEqual(r.data_quality, { orphan_runs: 1, repeated_run_starts: 0, conflicting_endings: 0, conflicting_cohort: 0 });
  assert.equal(r.rows.length, 2);

  // The old-release half stays open and keeps only its own timed start.
  const open = r.rows.find(row => row.backend === null);
  assert.deepEqual([open.host, open.warm, open.reuse, open.runs], ["openai", false, null, 1]);
  assert.equal(open.outcomes.incomplete, 1);
  assert.equal(open.outcomes.ready, 0);
  assert.deepEqual([open.generation.n, open.generation.max], [0, null]);
  assert.deepEqual([open.start.n, open.start.max, open.start.players.stream, open.start.players.web_audio], [1, 350, 1, 0]);
  assert.deepEqual([open.raw_starts, open.runs_with_start, open.repeated_playback_starts], [1, 1, 0]);

  // The unrelated run absorbs nothing from the orphaned ending or its playback.
  const done = r.rows.find(row => row.backend === "webgpu");
  assert.deepEqual([done.reuse, done.runs, done.outcomes.ready, done.outcomes.incomplete], ["none", 1, 1, 0]);
  assert.deepEqual([done.generation.n, done.generation.max], [1, 900]);
  assert.deepEqual([done.start.n, done.start.max, done.start.players.web_audio], [1, 400, 1]);
  assert.deepEqual([done.raw_starts, done.repeated_playback_starts], [1, 0]);

  const text = JSON.stringify(r);
  assert.doesNotMatch(text, /7777|6666/, "orphaned latency leaked into a row");
  assert.doesNotMatch(text, new RegExp(`${OLD}|${NEW}`), "release identifiers leaked");
});
