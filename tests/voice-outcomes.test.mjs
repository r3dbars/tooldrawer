import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { voiceOutcomes } from "../scripts/analytics/voice-outcomes.mjs";
import { normalizeProperties } from "../scripts/analytics/export.mjs";
import { example } from "../scripts/agent-report.mjs";

const T0 = Date.parse("2026-12-14T20:00:00Z");
const ID = /[a-f0-9]{8}-[a-f0-9]{4}-4/;
let clock = 0;

function visit({ surface = "panel", client = "openai", release = "deadbeef" } = {}) {
  const distinct_id = randomUUID(), rows = [];
  const emit = (event, action, props = {}) => {
    const row = {
      event, uuid: randomUUID(), timestamp: new Date(T0 + 1000 * clock++).toISOString(), distinct_id,
      properties: { release, tool: "voice", surface, client, action, ...props },
    };
    rows.push(row);
    return row;
  };
  return { rows, emit };
}

const row = (r, surface = "panel", client = "openai") =>
  r.rows.find((x) => x.surface === surface && x.client === client);

test("a linked script attempt reaches listening, export, context and a vote; a sample stays separate", () => {
  const v = visit(), run = randomUUID(), sample = randomUUID(), call_id = randomUUID();
  v.emit("$mcp_tool_call", undefined, { surface: undefined, client: undefined, $mcp_client_name: "chatgpt",
    $mcp_tool_name: "read_aloud", route: "direct", outcome: "panel_offered", call_id });
  v.emit("td_host", "result", { call_id });
  v.emit("td_run_started", "script", { run, call_id });
  v.emit("td_playback", "started", { run, player: "stream", ms: 400 }); // Streaming starts before generation ends.
  v.emit("td_run_finished", "ready", { run, ms: 900, warm: false, silent: false, reused: 0 });
  for (const a of ["paused", "resumed", "speed", "speed", "ended"]) v.emit("td_playback", a, { run });
  v.emit("td_export", "requested", { run });
  v.emit("td_export", "host_confirmed", { run });
  v.emit("td_host", "context_sent", { run });
  v.emit("td_feedback", "helpful", { run });
  v.emit("td_run_started", "sample", { run: sample });
  v.emit("td_run_finished", "ready", { run: sample, warm: true });

  const r = voiceOutcomes(v.rows);
  assert.equal(r.events, v.rows.length);
  assert.equal(r.rows.length, 1);
  const p = row(r);
  assert.equal(p.attempts, 2);
  assert.equal(p.host_results, 1);
  assert.deepEqual([p.intent.script, p.intent.sample], [1, 1]);
  assert.deepEqual(p.call, { linked: 1, unlinked: 1 });
  assert.equal(p.outcome.ready, 2);
  assert.equal(p.playback.played, 1);
  assert.equal(p.playback.starts, 1);
  assert.equal(p.playback.ready_without_playback, 1);
  assert.deepEqual(p.controls.attempts, { paused: 1, resumed: 1, replayed: 0, stalled: 0, recovered: 0, interrupted: 0, seek: 0, speed: 1, ended: 1 });
  assert.equal(p.controls.events.speed, 2);
  assert.equal(p.delivery.export.host_confirmed, 1);
  assert.equal(p.delivery.context_sent, 1);
  assert.equal(p.failures.attempts, 0);
  assert.deepEqual([p.production.warm, p.production.cold], [1, 1]);
  assert.deepEqual(p.value.primary, { script_attempts: 1, advancing: 1, sustained_or_handoff: 1 });
  assert.deepEqual(
    [p.value.listened_to_end, p.value.confirmed_export, p.value.context_ack, p.value.handoff,
      p.value.listened_and_handoff, p.value.any, p.value.helpful, p.value.voted],
    [1, 1, 1, 1, 1, 1, 1, 1]);
  assert.deepEqual(r.invocations, [{ client: "chatgpt", calls: 1, direct: 1, open: 0, offered: 1, rejected: 0, errors: 0, other: 0 }]);
  assert.equal(r.totals.attempts, 2);
  assert.equal(r.totals.value.primary.sustained_or_handoff, 1);
  assert.doesNotMatch(JSON.stringify(r), ID);
});

test("failures, recovery and unknowns stay separate, and a cancellation is not a failure", () => {
  const v = visit(), [a, b, c, d, e, f, g] = Array.from({ length: 7 }, () => randomUUID());
  v.emit("td_run_started", "script", { run: g }); // Never ends, long before the window closes.
  v.emit("td_run_started", "script", { run: a });
  v.emit("td_run_finished", "blocked", { run: a, problem: "security" });
  v.emit("td_run_started", "script", { run: b, retry: true, retry_of: a });
  v.emit("td_run_finished", "ready", { run: b, fallback: true });
  v.emit("td_playback", "blocked", { run: b });
  v.emit("td_playback", "started", { run: b });
  v.emit("td_run_started", "script", { run: c });
  v.emit("td_run_finished", "ready", { run: c, silent: true });
  v.emit("td_playback", "blocked", { run: c });
  v.emit("td_action_taken", "copy_failed", { run: c });
  v.emit("td_run_started", "script", { run: d });
  v.emit("td_run_finished", "failed", { run: d, problem: "timeout" });
  v.emit("td_run_started", "script", { run: e });
  v.emit("td_run_finished", "cancelled", { run: e });
  v.emit("td_run_finished", "ready", { run: randomUUID() }); // Ending without a start.
  v.emit("td_playback", "started", {}); // No run binding.
  v.emit("td_issue", "promise", {});
  v.emit("td_artifact", "restored", { run: b });
  const other = visit({ client: "not-a-family" });
  other.emit("td_run_started", "script", { run: randomUUID() });
  v.emit("td_run_started", "script", { run: f }); // Latest event: still inside the grace period.

  const r = voiceOutcomes([...v.rows, ...other.rows], { graceMs: 5000 });
  const p = row(r);
  assert.equal(p.attempts, 7);
  assert.deepEqual(
    { ...p.outcome },
    { ready: 2, empty: 0, cancelled: 1, failed: 1, timeout: 0, blocked: 1, step_complete: 0, pending: 1, unresolved: 1 });
  assert.equal(p.playback.blocked_before_start, 2);
  assert.equal(p.playback.recovered, 1);
  assert.equal(p.playback.unrecovered, 1);
  assert.equal(p.production.retries, 1);
  assert.equal(p.production.retry_recovered, 1);
  assert.equal(p.production.fallback, 1);
  const fails = p.failures;
  assert.deepEqual(
    [fails.attempts, fails.blocked, fails.failed, fails.silent_output, fails.playback_unrecovered, fails.copy_failed],
    [3, 1, 1, 1, 1, 1]);
  assert.deepEqual([fails.problem.security, fails.problem.timeout], [1, 1]);
  assert.equal(p.delivery.copy_failed, 1);
  assert.equal(r.unknown.pending, 2); // Includes the unknown client's recent open start.
  assert.equal(r.unknown.unresolved, 1);
  assert.equal(r.unknown.orphan_runs, 1);
  assert.equal(r.unknown.unbound.playback, 1);
  assert.equal(r.unknown.unknown_segment, 1);
  assert.equal(row(r, "panel", "unknown").attempts, 1);
  assert.equal(r.issues.promise, 1);
  assert.equal(r.restored, 1);
  assert.equal(r.totals.attempts, 8);
  // A late reference moves the open start out of grace; recompute rather than mutate.
  const late = voiceOutcomes(v.rows, { graceMs: 5000, now: T0 + 3_600_000 });
  assert.deepEqual([late.unknown.pending, late.unknown.unresolved], [0, 2]);
});

test("ambiguous runs go to data quality and conservative proxies never inflate", () => {
  const v = visit(), [rep, contra, early, mixed, seek, save, dup] = Array.from({ length: 7 }, () => randomUUID());
  v.emit("td_run_started", "script", { run: rep });
  v.emit("td_run_started", "script", { run: rep });
  v.emit("td_run_started", "script", { run: contra });
  v.emit("td_run_finished", "ready", { run: contra });
  v.emit("td_run_finished", "failed", { run: contra });
  v.emit("td_run_finished", "ready", { run: early });
  v.emit("td_run_started", "script", { run: early });
  v.emit("td_run_started", "script", { run: mixed });
  v.emit("td_playback", "started", { run: mixed, surface: "web" });
  const repeated = v.emit("td_run_started", "script", { run: seek });
  v.rows.push(repeated); // Same event delivered twice.
  v.emit("td_run_finished", "ready", { run: seek });
  for (const a of ["started", "started", "started", "seek", "ended"]) v.emit("td_playback", a, { run: seek });
  v.emit("td_run_started", "script", { run: save });
  v.emit("td_run_finished", "ready", { run: save });
  v.emit("td_export", "requested", { run: save });
  v.emit("td_export", "host_confirmed", { run: save });
  v.emit("td_run_started", "script", { run: dup });
  v.emit("td_playback", "paused", { run: dup });
  v.emit("td_run_finished", "ready", { run: dup });
  v.emit("td_run_finished", "ready", { run: dup });
  v.emit("td_playback", "started", { run: dup });
  const vote = v.emit("td_feedback", "helpful", { run: dup });
  v.rows.push({ ...vote, uuid: randomUUID(), properties: { ...vote.properties, action: "unhelpful" } });

  const r = voiceOutcomes(v.rows);
  assert.deepEqual(
    [r.data_quality.repeated_starts, r.data_quality.contradictory_endings, r.data_quality.ending_before_start,
      r.data_quality.conflicting_attribution, r.data_quality.duplicate_events, r.data_quality.duplicate_endings,
      r.data_quality.controls_without_start, r.data_quality.conflicting_votes],
    [1, 1, 1, 1, 1, 1, 1, 1]);
  const p = row(r);
  assert.equal(p.attempts, 3);
  assert.equal(p.outcome.ready, 3);
  assert.equal(p.playback.played, 2);
  assert.equal(p.playback.starts, 4);
  assert.equal(p.playback.multi_start, 1);
  assert.equal(p.playback.save_only, 1);
  assert.equal(p.controls.attempts.paused, 0);
  assert.equal(p.value.listened_to_end, 0);
  assert.equal(p.value.ended_after_seek, 1);
  assert.equal(p.value.voted, 0);
  assert.deepEqual(p.value.primary, { script_attempts: 3, advancing: 2, sustained_or_handoff: 0 });
  assert.equal(p.value.confirmed_export, 1);
  assert.equal(p.value.handoff, 1);
});

test("arbitrary values and hostile shapes never reach output", () => {
  const canary = "private-canary-5521";
  const v = visit({ client: canary, surface: canary });
  const run = randomUUID();
  v.emit("td_run_started", "script", { run, call_id: canary });
  v.emit("td_run_finished", "failed", { run, problem: canary, backend: canary });
  v.emit("td_playback", canary, { run });
  v.emit("$mcp_tool_call", undefined, { $mcp_client_name: canary, route: canary, outcome: canary });
  v.emit("td_toString", "script", { run });
  v.emit("td___proto__", "script", { run });
  v.emit("td_run_started", "script", { run: randomUUID(), release: canary });
  v.rows.push(
    { event: 42, uuid: randomUUID(), timestamp: new Date(T0).toISOString(), distinct_id: randomUUID(), properties: { tool: "voice" } },
    { event: "td_run_started", uuid: canary, timestamp: canary, properties: { tool: "voice", text: canary } },
    null, "td_run_started", { event: "td_run_started", properties: null },
  );
  const r = voiceOutcomes(v.rows);
  assert.equal(r.data_quality.invalid, 6);
  assert.equal(row(r, "unknown", "unknown").failures.failed, 1);
  assert.equal(r.invocations[0].client, "unknown");
  assert.equal(r.invocations[0].other, 1);
  assert.doesNotMatch(JSON.stringify(r), new RegExp(canary.slice(0, 13)));
  assert.doesNotMatch(JSON.stringify(r), ID);
  assert.deepEqual(voiceOutcomes(undefined).rows, []);
  assert.equal(voiceOutcomes({ results: [] }).totals.attempts, 0);
});

test("connector strings normalized by the report keep their types, and the report example scores", () => {
  const v = visit({ client: "openai" }), run = randomUUID();
  v.emit("td_run_started", "script", { run, retry: "False" });
  v.emit("td_run_finished", "ready", { run, warm: "False", silent: "True", fallback: "true", reused: "2.0", edited: "true" });
  const r = voiceOutcomes(v.rows.map((e) => ({ ...e, properties: normalizeProperties(e.properties) })));
  const p = row(r);
  assert.deepEqual([p.production.cold, p.production.fallback, p.production.reused, p.production.edited, p.production.retries],
    [1, 1, 1, 1, 0]);
  assert.equal(p.failures.silent_output, 1);

  const demo = voiceOutcomes(example().map((e) => ({ ...e, properties: normalizeProperties(e.properties) })));
  const panel = row(demo, "panel", "unknown");
  assert.equal(panel.attempts, 1);
  assert.equal(panel.call.linked, 1);
  assert.equal(panel.host_results, 1);
  assert.equal(panel.outcome.ready, 1);
  assert.equal(panel.playback.save_only, 1);
  assert.deepEqual([panel.value.confirmed_export, panel.value.helpful], [1, 1]);
  assert.deepEqual(demo.invocations, [{ client: "unknown", calls: 1, direct: 1, open: 0, offered: 1, rejected: 0, errors: 0, other: 0 }]);
});

test("text, save attempts, silent takes and save-only requests cannot inflate listening success", () => {
  const v = visit();
  for (const kind of ["text", "silent", "export"]) {
    const run = randomUUID();
    v.emit("td_run_started","script",{run,save_only:kind==="export"});
    v.emit("td_run_finished","ready",{run,silent:kind==="silent"});
    v.emit("td_playback","started",{run});
    v.emit("td_action_taken","copied",{run});
    v.emit("td_host","context_sent",{run});
    v.emit("td_export","browser_started",{run});
    if (kind !== "text") v.emit("td_playback","ended",{run});
  }
  const value = row(voiceOutcomes(v.rows)).value;
  assert.equal(value.copied,3);
  assert.deepEqual(value.primary,{script_attempts:2, advancing:2,sustained_or_handoff:0});
});

test("an event without a release stays invalid before the first valid release", () => {
  const missing = visit({ release: null }), run = randomUUID();
  missing.emit("td_run_started", "script", { run });
  const v = visit(), other = randomUUID();
  v.emit("td_run_started", "script", { run: other });
  v.emit("td_run_finished", "ready", { run: other });
  const r = voiceOutcomes([...missing.rows, ...v.rows]);
  assert.equal(r.data_quality.invalid, 1);
  assert.equal(r.totals.attempts, 1);
});
