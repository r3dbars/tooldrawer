import test from "node:test";
import assert from "node:assert/strict";
import { voiceOutcomes } from "../../scripts/analytics/voice-outcomes.mjs";

// Synthetic receipts with fixed ids. Each run has two playback starts and one or two
// blocks; attribution is by event time, so every receipt order must give the same counts.
const T0 = Date.parse("2026-12-14T20:00:00Z");
const VISIT = "00000000-0000-4000-8000-00000000a001";
const RUN = "00000000-0000-4000-8000-00000000b001";
const id = (n) => `00000000-0000-4000-9000-${n.toString(16).padStart(12, "0")}`;

// `steps` are playback actions at seconds 2, 3, ... after a ready script run.
function receipts(steps) {
  const timeline = [["td_run_started", "script"], ["td_run_finished", "ready"], ...steps.map((a) => ["td_playback", a])];
  return timeline.map(([event, action], s) => ({
    event, uuid: id(s + 1), timestamp: new Date(T0 + 1000 * s).toISOString(), distinct_id: VISIT,
    properties: { release: "deadbeef", tool: "voice", surface: "panel", client: "openai", action, run: RUN },
  }));
}

function attribution(events) {
  const r = voiceOutcomes(events, { now: T0 + 60_000 });
  assert.equal(r.rows.length, 1);
  const { starts, played, multi_start, blocked_before_start, blocked_after_start, recovered, unrecovered } = r.rows[0].playback;
  return {
    starts, played, multi_start, blocked_before_start, blocked_after_start, recovered, unrecovered,
    playback_unrecovered: r.rows[0].failures.playback_unrecovered,
  };
}

function* permutations(list) {
  if (list.length <= 1) return yield list;
  for (let i = 0; i < list.length; i++)
    for (const rest of permutations([...list.slice(0, i), ...list.slice(i + 1)])) yield [list[i], ...rest];
}

const base = { starts: 2, played: 1, multi_start: 1 };
const CASES = [
  ["block between the starts is after the first start", ["started", "blocked", "started"],
    { ...base, blocked_before_start: 0, blocked_after_start: 1, recovered: 1, unrecovered: 0, playback_unrecovered: 0 }],
  ["block before both starts is before the first start", ["blocked", "started", "started"],
    { ...base, blocked_before_start: 1, blocked_after_start: 0, recovered: 1, unrecovered: 0, playback_unrecovered: 0 }],
  ["blocks before and between the starts count once each", ["blocked", "started", "blocked", "started"],
    { ...base, blocked_before_start: 1, blocked_after_start: 1, recovered: 1, unrecovered: 0, playback_unrecovered: 0 }],
  ["block after both starts is after and unrecovered", ["started", "started", "blocked"],
    { ...base, blocked_before_start: 0, blocked_after_start: 1, recovered: 0, unrecovered: 1, playback_unrecovered: 1 }],
];

for (const [label, steps, expected] of CASES) {
  test(`${label}, in time order`, () => {
    assert.deepEqual(attribution(receipts(steps)), expected);
  });

  test(`${label}, in every receipt order`, () => {
    const events = receipts(steps);
    const wrong = [];
    for (const order of permutations(events)) {
      const got = attribution(order);
      try {
        assert.deepEqual(got, expected);
      } catch {
        wrong.push({ order: order.map((e) => e.properties.action + "@" + (Date.parse(e.timestamp) - T0) / 1000).join(" "), got });
      }
    }
    assert.deepEqual(wrong.slice(0, 3), [], `${wrong.length} receipt orders misattribute the blocks`);
  });
}
