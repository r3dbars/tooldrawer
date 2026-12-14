import test from "node:test";
import assert from "node:assert/strict";
import { voiceOutcomes } from "../../scripts/analytics/voice-outcomes.mjs";
import { quality } from "../../scripts/analytics/quality.mjs";
import { report } from "../../scripts/agent-report.mjs";

// Synthetic feedback only. Fixed v4-shaped IDs and a fixed clock keep every run identical.
const T0 = Date.parse("2026-12-14T20:00:00Z");
let serial = 0, clock = 0;
const id = () => `00000000-0000-4000-8000-${(++serial).toString(16).padStart(12, "0")}`;
const at = (s) => new Date(T0 + 1000 * s).toISOString();

function visit({ release = "deadbeef", surface = "panel", client = "openai" } = {}) {
  const distinct_id = id(), rows = [];
  const emit = (event, action, props = {}, s = clock++) => {
    const row = { event, uuid: id(), timestamp: at(s), distinct_id,
      properties: { release, tool: "voice", surface, client, action, ...props } };
    rows.push(row);
    return row;
  };
  const ready = (run = id()) => {
    emit("td_run_started", "script", { run });
    emit("td_run_finished", "ready", { run });
    return run;
  };
  return { distinct_id, rows, emit, ready };
}

const votes = (o) => ({ voted: o.totals.value.voted, helpful: o.totals.value.helpful, unhelpful: o.totals.value.unhelpful });

test("a vote redelivered under the same uuid counts once in voice outcomes and the quality report", () => {
  const v = visit(), run = v.ready();
  const vote = v.emit("td_feedback", "helpful", { run });
  // One copy arrives ahead of its run in a later batch, another after everything.
  const events = [structuredClone(vote), ...v.rows, { ...vote, properties: { ...vote.properties } }];

  const o = voiceOutcomes(events);
  assert.equal(o.events, v.rows.length);
  assert.equal(o.data_quality.duplicate_events, 2);
  assert.equal(o.data_quality.conflicting_votes, 0);
  assert.equal(o.data_quality.event_before_start, 0, "the surviving copy keeps its own timestamp");
  assert.deepEqual(votes(o), { voted: 1, helpful: 1, unhelpful: 0 });

  const q = quality(events);
  assert.equal(q.excluded.duplicate_events, 2);
  assert.deepEqual(q.totals.feedback, { helpful: 1, unhelpful: 0, total: 1 });
  assert.deepEqual(q.feedback, [{ tool: "voice", helpful: 1, unhelpful: 0, total: 1, helpful_rate: 1 }]);
});

test("a same-uuid copy with altered contents cannot add, flip into a conflict or move a second vote", () => {
  const v = visit(), run = v.ready(), other = v.ready();
  const vote = v.emit("td_feedback", "helpful", { run });
  const flipped = { ...vote, timestamp: at(clock + 5), properties: { ...vote.properties, action: "unhelpful" } };
  const moved = { ...vote, properties: { ...vote.properties, run: other } };
  const base = v.rows.filter((r) => r !== vote);

  for (const order of [[vote, flipped, moved], [flipped, vote, moved], [moved, flipped, vote]]) {
    const events = [...base, ...order];
    const o = voiceOutcomes(events), q = quality(events);
    assert.equal(o.data_quality.duplicate_events, 2);
    assert.equal(o.data_quality.conflicting_votes, 0);
    assert.equal(o.totals.value.voted, 1);
    assert.equal(o.totals.value.helpful + o.totals.value.unhelpful, 1);
    assert.equal(q.excluded.duplicate_events, 2);
    assert.equal(q.totals.feedback.total, 1);
    // Both reports keep the same copy, so they agree on the direction of the one vote.
    assert.equal(o.totals.value.helpful, q.totals.feedback.helpful);
    assert.equal(o.totals.value.unhelpful, q.totals.feedback.unhelpful);
  }
});

test("a malformed first copy does not claim the uuid from a valid redelivery", () => {
  const v = visit(), run = v.ready();
  const vote = v.emit("td_feedback", "unhelpful", { run });
  const events = [...v.rows.filter((r) => r !== vote), { ...vote, timestamp: "not a time" }, vote];

  const o = voiceOutcomes(events);
  assert.equal(o.data_quality.invalid, 1);
  assert.equal(o.data_quality.duplicate_events, 0);
  assert.deepEqual(votes(o), { voted: 1, helpful: 0, unhelpful: 1 });

  const q = quality(events);
  assert.equal(q.excluded.invalid, 1);
  assert.equal(q.excluded.duplicate_events, 0);
  assert.deepEqual(q.totals.feedback, { helpful: 0, unhelpful: 1, total: 1 });
});

test("repeated votes with fresh uuids are one vote per run in voice outcomes, the latest one", () => {
  const v = visit(), changed = v.ready(), doubled = v.ready();
  v.emit("td_feedback", "helpful", { run: changed });
  v.emit("td_feedback", "unhelpful", { run: changed });
  const t = clock++;
  v.emit("td_feedback", "helpful", { run: doubled }, t);
  v.emit("td_feedback", "helpful", { run: doubled }, t); // Same click sent twice under new ids.

  const o = voiceOutcomes(v.rows);
  assert.equal(o.data_quality.duplicate_events, 0);
  assert.equal(o.data_quality.conflicting_votes, 0);
  assert.deepEqual(votes(o), { voted: 2, helpful: 1, unhelpful: 1 });
});

test("votes that cannot join a started run in the same release and visit never count as voice value", () => {
  const a = visit(), b = visit(), started = a.ready();
  b.emit("td_feedback", "helpful", { run: started }); // Another visit reused the run id.
  a.emit("td_feedback", "unhelpful", { run: started, release: "cafebabe" }); // Another release.
  a.emit("td_feedback", "helpful", { run: id() }); // A run that never started.
  a.emit("td_feedback", "unhelpful", {}); // No run.
  a.emit("td_feedback", "helpful", { run: "run-1" }); // Not a run id.
  const late = id(), s = clock;
  clock += 2;
  a.emit("td_feedback", "unhelpful", { run: late }, s); // Before its own start.
  a.emit("td_run_started", "script", { run: late }, s + 1);
  a.emit("td_run_finished", "ready", { run: late });
  const events = [...a.rows, ...b.rows];

  const o = voiceOutcomes(events);
  assert.equal(o.data_quality.invalid, 0);
  assert.equal(o.totals.attempts, 2);
  assert.deepEqual(votes(o), { voted: 0, helpful: 0, unhelpful: 0 });
  assert.equal(o.unknown.orphan_runs, 3);
  assert.equal(o.unknown.unbound.feedback, 2);
  assert.equal(o.data_quality.event_before_start, 1);
  assert.equal(o.data_quality.conflicting_votes, 0);

  // The quality report is a tool-level tally by design: it needs no run, so it keeps every valid vote.
  const q = quality(events);
  assert.deepEqual(q.totals.feedback, { helpful: 3, unhelpful: 3, total: 6 });
  assert.deepEqual(q.excluded, { invalid: 0, duplicate_events: 0, unlisted_tool: 0, unlisted_check: 0 });
});

test("the agent report drops redelivered votes before both reports and raises no negative-vote advice for them", () => {
  const v = visit(), run = v.ready();
  const vote = v.emit("td_feedback", "unhelpful", { run });
  v.emit("td_feedback", "unhelpful", {}); // Unjoined.
  const events = [...v.rows, { ...vote }, structuredClone(vote), { ...vote, properties: { ...vote.properties } }];

  const r = report(events);
  assert.deepEqual([r.coverage.accepted, r.coverage.skipped], [v.rows.length, 3]);
  const o = r.voice.outcomes;
  assert.equal(o.data_quality.duplicate_events, 0, "duplicates leave before voiceOutcomes sees them");
  assert.deepEqual(votes(o), { voted: 1, helpful: 0, unhelpful: 1 });
  assert.equal(o.unknown.unbound.feedback, 1);
  assert.equal(r.quality.excluded.duplicate_events, 0);
  assert.deepEqual(r.quality.feedback, [{ tool: "voice", helpful: 0, unhelpful: 2, total: 2, helpful_rate: 0 }]);
  assert.ok(!r.next.some((line) => /negative votes/.test(line)), r.next.join("\n"));
});
