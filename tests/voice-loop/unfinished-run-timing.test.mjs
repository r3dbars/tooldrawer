import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { voiceLatency } from "../../scripts/analytics/voice-latency.mjs";
import { VOICE_GRACE_MS } from "../../scripts/analytics/voice-outcomes.mjs";
import { eventSchema } from "../../src/worker/observability.js";

const T0 = Date.parse("2026-12-14T20:00:00Z");
const MIN = 60_000;
const ENDINGS = eventSchema.actions.run_finished;

const event = (name, visit, at, props) => ({
  event: name, uuid: randomUUID(), distinct_id: visit, timestamp: new Date(at).toISOString(),
  properties: { release: "deadbeef", tool: "voice", surface: "panel", client: "openai", ...props },
});

// One run started at `at`. `end` is an ending's properties or null; playback starts 2s after the start.
function run(at, { end = null, play = { ms: 640, player: "stream" } } = {}) {
  const visit = randomUUID(), id = randomUUID();
  const rows = [event("td_run_started", visit, at, { action: "script", run: id, warm: false })];
  if (play) rows.push(event("td_playback", visit, at + 2000, { action: "started", run: id, ...play }));
  if (end) rows.push(event("td_run_finished", visit, at + 5000, { run: id, warm: false, ...end }));
  return rows;
}

const READY = { action: "ready", ms: 1200, backend: "webgpu", reused: 0, chunks: 2 };
const open = (r) => r.rows.find((row) => row.host === "openai" && row.backend === null && row.reuse === null);
const finished = (r) => r.rows.find((row) => row.host === "openai" && row.backend === "webgpu");

test("an unfinished run keeps its playback timing but no ending, generation, backend or reuse", () => {
  const r = voiceLatency([...run(T0), ...run(T0 + MIN, { end: READY })]);
  const row = open(r);
  assert.equal(row.runs, 1);
  for (const ending of ENDINGS) assert.equal(row.outcomes[ending], 0, ending);
  assert.equal(row.generation.n, 0);
  assert.deepEqual([row.start.n, row.start.p50, row.start.players.stream], [1, 640, 1]);
  assert.deepEqual([finished(r).runs, finished(r).outcomes.ready, finished(r).generation.p50], [1, 1, 1200]);
});

// Intended: docs/voice-verification.md keeps unmatched starts open until a defined grace period,
// then shows them as unresolved, and recomputes after late arrivals, as voiceOutcomes does.
test("an explicit window cutoff and grace period separate pending from unresolved starts", () => {
  const now = T0 + 20 * MIN, graceMs = 5 * MIN;
  const recent = run(now - MIN);
  const data = [
    ...recent,
    ...run(now - graceMs), // exactly at the grace boundary
    ...run(now - 15 * MIN),
    ...run(now - 15 * MIN, { end: READY }),
  ];
  for (const cutoff of [now, new Date(now).toISOString()]) {
    const r = voiceLatency(data, { graceMs, now: cutoff });
    const row = open(r);
    assert.equal(row.runs, 3);
    assert.equal(row.outcomes.pending, 1, "start inside the grace period is still pending");
    assert.equal(row.outcomes.unresolved, 2, "starts at or past the grace period are unresolved");
    assert.equal(row.start.n, 3, "playback timing still counts for open runs");
    assert.deepEqual([finished(r).outcomes.ready, finished(r).outcomes.pending, finished(r).outcomes.unresolved], [1, 0, 0]);
  }

  // A late ending moves the pending run to its real outcome on recompute.
  const late = event("td_run_finished", recent[0].distinct_id, now + MIN,
    { run: recent[0].properties.run, warm: false, ...READY });
  const r = voiceLatency([...data, late], { graceMs, now: now + 2 * MIN });
  assert.equal(open(r).outcomes.pending, 0);
  assert.equal(finished(r).outcomes.ready, 2);
});

test("without a cutoff the latest voice event is the reference and the default grace applies", () => {
  const last = T0 + 30 * MIN;
  const data = [
    ...run(last - VOICE_GRACE_MS + MIN, { play: null }),
    ...run(last - VOICE_GRACE_MS - MIN, { play: null }),
    ...run(last - 5000, { end: READY, play: null }), // its ending at `last` is the latest event
  ];
  for (const opts of [undefined, {}, { graceMs: -1 }, { graceMs: Number.NaN }, { now: "not a time" }]) {
    const row = open(voiceLatency(data, opts));
    assert.deepEqual([row.outcomes.pending, row.outcomes.unresolved], [1, 1], JSON.stringify(opts ?? null));
  }
});
