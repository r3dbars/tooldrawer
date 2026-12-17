import test from "node:test";
import assert from "node:assert/strict";
import { voiceOutcomes } from "../../scripts/analytics/voice-outcomes.mjs";

const T0 = Date.parse("2026-12-14T20:00:00Z");

// Fixed v4-shaped IDs keep every run byte-identical.
let serial = 0;
const id = () => {
  const n = (++serial).toString(16).padStart(12, "0");
  return `00000000-0000-4000-8000-${n}`;
};

// Seeded shuffle so a failing order can be replayed.
function shuffler(seed) {
  let s = seed >>> 0;
  const next = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return (list) => {
    const out = list.slice();
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(next() * (i + 1));
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  };
}

// One ChatGPT panel visit. Times are milliseconds after T0, as a client would report them.
function streamedVisit() {
  const distinct_id = id(), rows = [];
  const emit = (ms, event, action, props = {}) => {
    const row = {
      event, uuid: id(), timestamp: new Date(T0 + ms).toISOString(), distinct_id,
      properties: { release: "7a337c0", tool: "voice", surface: "panel", client: "openai", action, ...props },
    };
    rows.push(row);
    return row;
  };
  const redeliver = (row) => rows.push({ ...row, properties: { ...row.properties } });
  const call_id = id(), streamed = id(), failed = id(), retried = id(), tapped = id();

  emit(0, "$mcp_tool_call", undefined, {
    surface: undefined, client: undefined, $mcp_client_name: "chatgpt", $mcp_tool_name: "read_aloud",
    route: "direct", outcome: "panel_offered", call_id,
  });
  redeliver(emit(120, "td_host", "result", { call_id }));

  // Streamed first start: audio begins 380 ms in, generation finishes at 2.2 s.
  emit(200, "td_run_started", "script", { run: streamed, call_id });
  redeliver(emit(580, "td_playback", "started", { run: streamed, player: "web_audio" }));
  redeliver(emit(2200, "td_run_finished", "ready", {
    run: streamed, ms: 2000, warm: false, silent: false, reused: 0, stalls: 2, stall_ms: 340,
  }));
  emit(3100, "td_playback", "paused", { run: streamed });
  emit(4300, "td_playback", "resumed", { run: streamed });
  emit(5000, "td_playback", "speed", { run: streamed });
  redeliver(emit(9100, "td_playback", "ended", { run: streamed }));
  emit(9400, "td_export", "requested", { run: streamed });
  redeliver(emit(9650, "td_export", "host_confirmed", { run: streamed }));
  redeliver(emit(9800, "td_host", "context_sent", { run: streamed }));
  redeliver(emit(10200, "td_feedback", "helpful", { run: streamed }));

  // A failure, then an explicit retry that streams before it is ready.
  emit(12000, "td_run_started", "script", { run: failed });
  redeliver(emit(13000, "td_run_finished", "timeout", { run: failed, problem: "timeout" }));
  emit(14000, "td_run_started", "script", { run: retried, retry: true, retry_of: failed });
  redeliver(emit(14450, "td_playback", "started", { run: retried, player: "web_audio" }));
  emit(15600, "td_run_finished", "ready", { run: retried, warm: true, silent: false, fallback: true });
  emit(19000, "td_playback", "ended", { run: retried });

  // Autoplay is refused, then a tap starts the stream before generation ends.
  emit(20000, "td_run_started", "script", { run: tapped });
  redeliver(emit(20300, "td_playback", "blocked", { run: tapped, player: "web_audio" }));
  emit(20900, "td_playback", "started", { run: tapped, player: "web_audio" });
  emit(21700, "td_run_finished", "ready", { run: tapped, warm: true, silent: false });
  emit(22100, "td_action_taken", "copied", { run: tapped });

  return rows;
}

const panel = (r) => r.rows.find((x) => x.surface === "panel" && x.client === "openai");

test("a streamed first start with redelivered events scores as expected in time order", () => {
  const rows = streamedVisit();
  const unique = new Set(rows.map((r) => r.uuid)).size;
  const r = voiceOutcomes(rows);

  assert.equal(r.events, unique);
  assert.deepEqual(r.data_quality, {
    invalid: 0, duplicate_events: rows.length - unique, repeated_starts: 0, contradictory_endings: 0,
    duplicate_endings: 0, ending_before_start: 0, event_before_start: 0, conflicting_attribution: 0,
    controls_without_start: 0, conflicting_votes: 0,
  });
  assert.equal(r.rows.length, 1);
  const p = panel(r);
  assert.equal(p.attempts, 4);
  assert.equal(p.host_results, 1);
  assert.deepEqual(p.call, { linked: 1, unlinked: 3 });
  assert.deepEqual([p.outcome.ready, p.outcome.timeout, p.outcome.pending, p.outcome.unresolved], [3, 1, 0, 0]);
  assert.deepEqual(
    [p.playback.played, p.playback.starts, p.playback.multi_start, p.playback.stalled, p.playback.stalls,
      p.playback.stall_ms, p.playback.blocked_before_start, p.playback.blocked_after_start,
      p.playback.recovered, p.playback.unrecovered, p.playback.ready_without_playback],
    [3, 3, 0, 1, 2, 340, 1, 0, 1, 0, 0]);
  assert.deepEqual(p.controls.attempts, { paused: 1, resumed: 1, replayed: 0, stalled: 0, recovered: 0, interrupted: 0, seek: 0, speed: 1, ended: 2 });
  assert.deepEqual(p.controls.events, { paused: 1, resumed: 1, replayed: 0, stalled: 0, recovered: 0, interrupted: 0, seek: 0, speed: 1, ended: 2 });
  assert.deepEqual([p.delivery.export.requested, p.delivery.export.host_confirmed, p.delivery.context_sent, p.delivery.copied],
    [1, 1, 1, 1]);
  assert.deepEqual([p.failures.attempts, p.failures.timeout, p.failures.problem.timeout], [1, 1, 1]);
  assert.deepEqual([p.production.retries, p.production.retry_recovered, p.production.fallback, p.production.warm, p.production.cold],
    [1, 1, 1, 2, 1]);
  assert.deepEqual(
    [p.value.listened_to_end, p.value.confirmed_export, p.value.handoff, p.value.listened_and_handoff,
      p.value.any, p.value.helpful, p.value.voted],
    [2, 1, 2, 1, 3, 1, 1]);
  assert.deepEqual(p.value.primary, { script_attempts: 4, advancing: 3, sustained_or_handoff: 2 });
  assert.deepEqual(r.invocations, [{ client: "chatgpt", calls: 1, direct: 1, open: 0, offered: 1, rejected: 0, errors: 0, other: 0 }]);
  assert.deepEqual(r.unknown.unbound, { run_started: 0, run_finished: 0, playback: 0, export: 0, host: 0, action_taken: 0, feedback: 0 });
});

test("the same streamed visit scores identically in any delivery order", () => {
  const rows = streamedVisit();
  const now = T0 + 3_600_000; // Fixed reference so pending vs unresolved cannot depend on the latest event seen.
  const expected = voiceOutcomes(rows, { now });
  const byTimeDesc = rows.slice().sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp));
  const duplicatesFirst = [...rows].sort((a, b) =>
    rows.filter((x) => x.uuid === b.uuid).length - rows.filter((x) => x.uuid === a.uuid).length);
  const orders = [
    ["reversed", rows.slice().reverse()],
    ["newest first", byTimeDesc],
    ["redeliveries first", duplicatesFirst],
  ];
  const shuffle = shuffler(0x05);
  for (let i = 0; i < 400; i++) orders.push([`shuffle ${i}`, shuffle(rows)]);

  for (const [label, order] of orders) {
    assert.deepEqual(voiceOutcomes(order, { now }), expected, label);
  }
  // Without an explicit reference the latest event is the same in every order too.
  for (const [label, order] of orders.slice(0, 50)) {
    assert.deepEqual(voiceOutcomes(order), voiceOutcomes(rows), `${label} without now`);
  }
});
