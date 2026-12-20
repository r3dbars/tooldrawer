import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { voiceOutcomes } from "../../scripts/analytics/voice-outcomes.mjs";
import { columns } from "../../scripts/analytics/export.mjs";
import { report } from "../../scripts/agent-report.mjs";

const T0 = Date.parse("2026-12-14T20:00:00Z");

// One synthetic visit. Every run uses the properties the voice tool emits: save_only is
// always a boolean, samples play recorded clips and silent is set on ready endings.
function recording() {
  const distinct_id = randomUUID(), events = [];
  let clock = 0;
  const at = (seconds) => { clock = seconds; };
  const emit = (event, action, props = {}) => {
    events.push({
      event, uuid: randomUUID(), timestamp: new Date(T0 + 1000 * clock++).toISOString(), distinct_id,
      properties: { release: "deadbeef", tool: "voice", surface: "panel", client: "openai", action, ...props },
    });
  };
  const run = (intent, { save_only = false, client, end = "ready", silent, then = [] } = {}) => {
    const id = randomUUID(), seg = client ? { client } : {};
    emit("td_run_started", intent, { run: id, save_only, warm: true, ...seg });
    if (end) emit("td_run_finished", end, {
      run: id, ...seg,
      ...(end === "ready" ? { silent: silent === true, model: intent === "sample" ? "recording" : "auto" } : {}),
      ...(end === "failed" ? { problem: "network" } : {}),
    });
    for (const [event, action] of then) emit(event, action, { run: id, ...seg });
    return id;
  };
  return { events, emit, run, at };
}

const PLAY_TO_END = [["td_playback", "started"], ["td_playback", "ended"]];
const CONFIRM = [["td_export", "requested"], ["td_export", "host_confirmed"]];

function fixture() {
  const r = recording();
  r.run("script", { end: null }); // Unresolved: no ending more than the grace window before the last event.
  r.at(11 * 60);
  // Eligible: explicit Play on the visitor's own script, whatever happened next.
  r.run("script", { then: PLAY_TO_END });
  r.run("script", { then: [["td_playback", "started"], ...CONFIRM] });
  r.run("script", { silent: true, then: [...PLAY_TO_END, ...CONFIRM] });
  r.run("script", { silent: true });
  r.run("script", { end: "failed" });
  r.run("script", { end: "cancelled" });
  r.run("script", { then: [["td_export", "browser_started"]] }); // Never played, saved instead.
  // Not eligible: recorded samples and save-only requests, even when they reach the end.
  r.run("sample", { then: [...PLAY_TO_END, ...CONFIRM] });
  r.run("sample", { silent: true, then: PLAY_TO_END });
  r.run("sample", { save_only: true, then: CONFIRM });
  r.run("script", { save_only: true, then: [...CONFIRM, ...PLAY_TO_END] });
  r.run("script", { save_only: true, silent: true, then: [["td_export", "browser_started"]] });
  // A duplicated start is a data-quality problem, not an extra attempt.
  const dup = r.run("script", { then: PLAY_TO_END });
  r.emit("td_run_started", "script", { run: dup, save_only: false });
  // A second segment, so totals must add denominators rather than take one row.
  r.run("script", { client: "claude", then: PLAY_TO_END });
  r.run("script", { client: "claude", save_only: true, then: CONFIRM });
  return r.events;
}

const panel = (out) => out.rows.find((x) => x.surface === "panel" && x.client === "openai");
const claude = (out) => out.rows.find((x) => x.surface === "panel" && x.client === "claude");

test("silent takes, recorded samples and save-only requests leave the true primary denominator", () => {
  const out = voiceOutcomes(fixture());
  const p = panel(out);
  assert.equal(out.data_quality.repeated_starts, 1);
  assert.equal(out.unknown.unresolved, 1);
  assert.equal(out.unknown.pending, 0);
  assert.equal(p.attempts, 13);
  assert.deepEqual([p.intent.script, p.intent.sample], [10, 3]);
  assert.deepEqual(
    [p.outcome.ready, p.outcome.failed, p.outcome.cancelled, p.outcome.unresolved], [10, 1, 1, 1]);
  assert.equal(p.failures.silent_output, 4);
  assert.equal(p.playback.save_only, 4); // Three explicit, one inferred from a save without playback.
  // Proxies outside the primary metric still see every listened or confirmed run.
  assert.deepEqual([p.value.listened_to_end, p.value.confirmed_export], [5, 5]);

  // Denominator: the 10 script starts minus 2 save-only = 8, including failed, cancelled,
  // silent, unplayed and unresolved attempts. Samples and the duplicated start stay out.
  assert.deepEqual(p.value.primary, { script_attempts: 8, advancing: 3, sustained_or_handoff: 2 });
  assert.deepEqual(claude(out).value.primary, { script_attempts: 1, advancing: 1, sustained_or_handoff: 1 });
  assert.deepEqual(out.totals.value.primary, { script_attempts: 9, advancing: 4, sustained_or_handoff: 3 });
  assert.equal(out.totals.attempts, 15);
});

test("a connector export of the same recording yields the same denominator", () => {
  const events = fixture();
  const cell = (v) => (v == null ? "(null)" : String(v));
  const results = [
    columns.join("|"),
    ...events.map((e) => columns.map((k) => cell(k in e && k !== "properties" ? e[k] : e.properties[k])).join("|")),
  ].join("\n");
  assert.match(results, /\|false\|/); // save_only and silent arrive as strings.

  const viaReport = report({ results }).voice.outcomes;
  const direct = voiceOutcomes(events);
  assert.deepEqual(viaReport, direct);
  assert.deepEqual(viaReport.totals.value.primary, { script_attempts: 9, advancing: 4, sustained_or_handoff: 3 });
});
