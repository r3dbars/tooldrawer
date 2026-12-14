import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { voiceOutcomes } from "../../scripts/analytics/voice-outcomes.mjs";

const T0 = Date.parse("2026-12-14T20:00:00Z");

// One visit with one script run: generation ready, audible, playback started, then `after`.
function scriptRun(after) {
  const distinct_id = randomUUID(), run = randomUUID(), rows = [];
  let tick = 0;
  const emit = (event, action) => rows.push({
    event, uuid: randomUUID(), timestamp: new Date(T0 + 1000 * tick++).toISOString(), distinct_id,
    properties: { release: "deadbeef", tool: "voice", surface: "panel", client: "openai", action, run },
  });
  emit("td_run_started", "script");
  emit("td_run_finished", "ready");
  emit("td_playback", "started");
  for (const [event, action] of after) emit(event, action);
  return rows;
}

const panel = (r) => r.rows.find((x) => x.surface === "panel" && x.client === "openai");

const COPY = ["td_action_taken", "copied"];
const CONTEXT = ["td_host", "context_sent"];

test("text-only handoffs after an audio start never count as primary value", () => {
  for (const [label, after] of [
    ["copy", [COPY]],
    ["context send", [CONTEXT]],
    ["copy and context send", [COPY, CONTEXT]],
    ["paused, then copy and context send", [["td_playback", "paused"], COPY, CONTEXT]],
  ]) {
    const v = panel(voiceOutcomes(scriptRun(after))).value;
    // The handoff is recognized, so its exclusion from primary value is deliberate.
    assert.equal(v.handoff, 1, label);
    assert.equal(v.any, 1, label);
    assert.equal(v.listened_to_end, 0, label);
    assert.equal(v.confirmed_export, 0, label);
    assert.deepEqual(v.primary, { script_attempts: 1, advancing: 1, sustained_or_handoff: 0 }, label);
  }
});

test("in a mixed batch only listening to the end or a confirmed export reach primary value", () => {
  const rows = [
    ...scriptRun([COPY]),
    ...scriptRun([CONTEXT]),
    ...scriptRun([COPY, CONTEXT]),
    ...scriptRun([["td_playback", "ended"]]),
    ...scriptRun([["td_export", "requested"], ["td_export", "host_confirmed"]]),
  ];
  const v = panel(voiceOutcomes(rows)).value;
  assert.deepEqual([v.copied, v.context_ack, v.handoff], [2, 2, 4]);
  assert.deepEqual(v.primary, { script_attempts: 5, advancing: 5, sustained_or_handoff: 2 });
});
