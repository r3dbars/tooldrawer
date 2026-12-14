import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { voiceOutcomes } from "../../scripts/analytics/voice-outcomes.mjs";

const T0 = Date.parse("2026-12-14T20:00:00Z");

function visit() {
  const distinct_id = randomUUID(), rows = [];
  const emit = (ms, event, action, props = {}) => rows.push({
    event, uuid: randomUUID(), timestamp: new Date(T0 + ms).toISOString(), distinct_id,
    properties: { release: "deadbeef", tool: "voice", surface: "panel", client: "openai", action, ...props },
  });
  return { rows, emit };
}

// One script run that generated audio, followed by playback events as [ms, action] in array order.
function scriptRun(v, playback) {
  const run = randomUUID();
  v.emit(0, "td_run_started", "script", { run });
  v.emit(100, "td_run_finished", "ready", { run, silent: false });
  for (const [ms, action] of playback) v.emit(ms, "td_playback", action, { run });
}

function score(...runs) {
  const v = visit();
  for (const playback of runs) scriptRun(v, playback);
  const r = voiceOutcomes(v.rows);
  assert.equal(r.events, v.rows.length);
  assert.equal(r.rows.length, 1);
  return { p: r.rows[0], dq: r.data_quality };
}

const proxy = ({ value: v }) => ({
  listened_to_end: v.listened_to_end, ended_after_seek: v.ended_after_seek, any: v.any, primary: v.primary,
});

test("uninterrupted play to the end passes the listening proxy", () => {
  const { p, dq } = score([[200, "started"], [60_200, "ended"]]);
  assert.deepEqual(proxy(p), {
    listened_to_end: 1, ended_after_seek: 0, any: 1,
    primary: { script_attempts: 1, advancing: 1, sustained_or_handoff: 1 },
  });
  assert.deepEqual([p.controls.attempts.seek, p.controls.attempts.ended], [0, 1]);
  assert.equal(dq.controls_without_start, 0);
});

test("a seek to the end is reported apart and never passes", () => {
  const { p, dq } = score([[200, "started"], [1_000, "seek"], [1_050, "ended"]]);
  assert.deepEqual(proxy(p), {
    listened_to_end: 0, ended_after_seek: 1, any: 0,
    primary: { script_attempts: 1, advancing: 1, sustained_or_handoff: 0 },
  });
  assert.deepEqual([p.controls.attempts.seek, p.controls.attempts.ended], [1, 1]);
  assert.equal(dq.controls_without_start, 0);
});

test("a seek sharing a timestamp with the start or the end still disqualifies listening", () => {
  const cases = {
    "seek logged before start, same ms": [[200, "seek"], [200, "started"], [60_200, "ended"]],
    "seek then ended, same ms": [[200, "started"], [1_000, "seek"], [1_000, "ended"]],
    "ended then seek, same ms": [[200, "started"], [1_000, "ended"], [1_000, "seek"]],
    "start, seek and ended, same ms": [[200, "started"], [200, "seek"], [200, "ended"]],
  };
  for (const [name, playback] of Object.entries(cases)) {
    const { p, dq } = score(playback);
    assert.deepEqual(proxy(p), {
      listened_to_end: 0, ended_after_seek: 1, any: 0,
      primary: { script_attempts: 1, advancing: 1, sustained_or_handoff: 0 },
    }, name);
    assert.equal(p.controls.attempts.seek, 1, name);
    assert.equal(dq.controls_without_start, 0, name);
  }
});

test("runs with identical timestamps in one visit are judged by run, not by time", () => {
  const { p, dq } = score(
    [[200, "started"], [1_000, "seek"], [1_000, "ended"]],
    [[200, "started"], [1_000, "ended"]],
  );
  assert.equal(p.attempts, 2);
  assert.deepEqual(proxy(p), {
    listened_to_end: 1, ended_after_seek: 1, any: 1,
    primary: { script_attempts: 2, advancing: 2, sustained_or_handoff: 1 },
  });
  assert.deepEqual([p.controls.attempts.seek, p.controls.attempts.ended, p.controls.events.ended], [1, 2, 2]);
  assert.equal(dq.controls_without_start, 0);
});
