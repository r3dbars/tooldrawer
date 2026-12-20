import test from "node:test";
import assert from "node:assert/strict";
import { voiceOutcomes } from "../../scripts/analytics/voice-outcomes.mjs";

// Synthetic events only, with deterministic version-4 UUIDs and timestamps.
const T0 = Date.parse("2026-12-14T20:00:00Z");
let seq = 0;
const id = () => `00000000-0000-4000-8000-${(++seq).toString(16).padStart(12, "0")}`;

// One run: script start, ready, playback started, then `controls`, then optionally ended.
function run({ visit = id(), controls = [], end = true } = {}) {
  const runId = id(), rows = [];
  let tick = 0;
  const emit = (event, action) => rows.push({
    event, uuid: id(), timestamp: new Date(T0 + 1000 * tick++).toISOString(), distinct_id: visit,
    properties: { release: "deadbeef", tool: "voice", surface: "web", client: "other", action, run: runId },
  });
  emit("td_run_started", "script");
  emit("td_run_finished", "ready");
  emit("td_playback", "started");
  for (const action of controls) emit("td_playback", action);
  if (end) emit("td_playback", "ended");
  return rows;
}
const repeat = (n, ...actions) => Array.from({ length: n }, () => actions).flat();
const web = (r) => {
  assert.equal(r.rows.length, 1, "one segment");
  return r.rows[0];
};
// Everything that describes how many attempts were made, played or listened through.
const listening = (row) => ({
  attempts: row.attempts,
  outcome_ready: row.outcome.ready,
  played: row.playback.played,
  starts: row.playback.starts,
  multi_start: row.playback.multi_start,
  listened_to_end: row.value.listened_to_end,
  ended_after_seek: row.value.ended_after_seek,
  any: row.value.any,
  primary: row.value.primary,
  ended_attempts: row.controls.attempts.ended,
});

test("repeated speed, pause and resume in one run count as one listening attempt", () => {
  const busy = voiceOutcomes(run({ controls: [...repeat(3, "speed"), ...repeat(4, "paused", "resumed")] }));
  const plain = voiceOutcomes(run());
  const row = web(busy);

  assert.equal(busy.events, 3 + 11 + 1);
  assert.deepEqual(listening(row), listening(web(plain)));
  assert.deepEqual(listening(row), {
    attempts: 1, outcome_ready: 1, played: 1, starts: 1, multi_start: 0,
    listened_to_end: 1, ended_after_seek: 0, any: 1,
    primary: { script_attempts: 1, advancing: 1, sustained_or_handoff: 1 }, ended_attempts: 1,
  });
  // Raw control events are kept; per-attempt control counts stay at one.
  assert.deepEqual(
    [row.controls.events.speed, row.controls.events.paused, row.controls.events.resumed],
    [3, 4, 4],
  );
  assert.deepEqual(
    [row.controls.attempts.speed, row.controls.attempts.paused, row.controls.attempts.resumed],
    [1, 1, 1],
  );
  assert.equal(busy.data_quality.controls_without_start, 0);
  assert.deepEqual(busy.totals.controls, row.controls);
});

test("control-heavy runs across visits and within one visit stay one attempt each", () => {
  const visit = id();
  const events = [
    ...run({ controls: repeat(6, "speed", "paused", "resumed") }),
    ...run({ controls: ["speed", "paused", "resumed"] }),
    ...run({ visit, controls: repeat(5, "paused", "resumed") }),
    ...run({ visit, controls: repeat(2, "speed"), end: false }),
    ...run(),
  ];
  const r = voiceOutcomes(events);
  const row = web(r);

  assert.equal(row.attempts, 5);
  assert.equal(row.outcome.ready, 5);
  assert.equal(row.playback.played, 5);
  assert.equal(row.playback.starts, 5);
  assert.equal(row.playback.multi_start, 0);
  assert.equal(row.value.listened_to_end, 4);
  assert.equal(row.value.any, 4);
  assert.deepEqual(row.value.primary, { script_attempts: 5, advancing: 5, sustained_or_handoff: 4 });
  assert.deepEqual(
    { speed: row.controls.attempts.speed, paused: row.controls.attempts.paused, resumed: row.controls.attempts.resumed },
    { speed: 3, paused: 3, resumed: 3 },
  );
  assert.deepEqual(
    { speed: row.controls.events.speed, paused: row.controls.events.paused, resumed: row.controls.events.resumed },
    { speed: 6 + 1 + 2, paused: 6 + 1 + 5, resumed: 6 + 1 + 5 },
  );
  assert.equal(row.controls.attempts.ended, 4);
  assert.equal(r.totals.attempts, 5);
  assert.deepEqual(Object.values(r.data_quality).filter(Boolean), []);
});
