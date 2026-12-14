// Offline Read Aloud outcomes from the normalized events built by agent-report.mjs.
// One observed attempt is one release + visit + run with exactly one start. Output is
// counts under fixed keys, by schema-listed surface and client: never event, visit,
// run or call IDs, timestamps or free-form strings. Runs that cannot be attributed
// cleanly go to `data_quality`, not into a guessed outcome.
//
// Value proxies are deliberately conservative. A clock that advanced and reached the
// end with no seek is the listening proxy; a seek to the end is reported apart and
// never passes. A handoff is a confirmed host export, a started browser download, an
// acknowledged context send or a successful copy. None of these proves attention.
import { eventSchema } from "../../src/worker/observability.js";
import { mcpClient } from "./handoffs.mjs";

const TOOL = "voice";
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const RELEASE = /^[a-f0-9]{7,40}$/;
const { actions, options } = eventSchema;
const SURFACES = new Set(options.surface);
const CLIENTS = new Set(options.client);
const INTENTS = actions.run_started;
const ENDINGS = actions.run_finished;
const EXPORTS = actions.export;
const CONTROLS = actions.playback.filter((a) => a !== "started" && a !== "blocked");
const PROBLEMS = options.problem;
const FAILED = new Set(["failed", "timeout", "blocked"]);
// Events that belong to one run and are joined on release + visit + run.
const BOUND = {
  td_run_started: "run_started",
  td_run_finished: "run_finished",
  td_playback: "playback",
  td_export: "export",
  td_host: "host",
  td_action_taken: "action_taken",
  td_feedback: "feedback",
};
const RUN_HOST = new Set(["context_sent", "context_failed"]);
const RUN_ACTIONS = new Set(["copied", "copy_failed"]);
export const VOICE_GRACE_MS = 10 * 60_000;

const keys = (list, value = 0) => Object.fromEntries(list.map((k) => [k, value]));

function segmentRow() {
  return {
    attempts: 0,
    host_results: 0,
    intent: keys(INTENTS),
    call: { linked: 0, unlinked: 0 },
    outcome: { ...keys(ENDINGS), pending: 0, unresolved: 0 },
    playback: {
      stalled: 0, stalls: 0, stall_ms: 0, played: 0, starts: 0, multi_start: 0, blocked_before_start: 0, blocked_after_start: 0,
      recovered: 0, unrecovered: 0, save_only: 0, ready_without_playback: 0,
    },
    controls: { attempts: keys(CONTROLS), events: keys(CONTROLS) },
    delivery: {
      export: keys(EXPORTS),
      copied: 0, copy_failed: 0, context_sent: 0, context_failed: 0,
    },
    failures: {
      attempts: 0, failed: 0, timeout: 0, blocked: 0, empty: 0, silent_output: 0,
      playback_unrecovered: 0, export_failed: 0, export_timeout: 0, export_unsupported: 0,
      copy_failed: 0, context_failed: 0, problem: keys(PROBLEMS),
    },
    value: {
      listened_to_end: 0, ended_after_seek: 0, confirmed_export: 0, download_started: 0,
      context_ack: 0, copied: 0, handoff: 0, listened_and_handoff: 0, any: 0,
      helpful: 0, unhelpful: 0, voted: 0,
      primary: { script_attempts: 0, advancing: 0, sustained_or_handoff: 0 },
    },
    production: { retries: 0, retry_recovered: 0, fallback: 0, warm: 0, cold: 0, edited: 0, reused: 0 },
  };
}

function add(into, from) {
  for (const [k, v] of Object.entries(from)) {
    if (typeof v === "number") into[k] = (into[k] ?? 0) + v;
    else if (v && typeof v === "object") add((into[k] ??= {}), v);
  }
  return into;
}

const segmentOf = (p) => ({
  surface: SURFACES.has(p.surface) ? p.surface : "unknown",
  client: CLIENTS.has(p.client) ? p.client : "unknown",
});

/**
 * @param {Array<{event:string, uuid:string, timestamp:string, distinct_id:string, properties:object}>} events
 * @param {{graceMs?: number, now?: number|string}} [opts] Starts without an ending stay
 *   `pending` until graceMs after them, measured from `now` or the latest voice event.
 */
export function voiceOutcomes(events, { graceMs = VOICE_GRACE_MS, now } = {}) {
  const data_quality = {
    invalid: 0, duplicate_events: 0, repeated_starts: 0, contradictory_endings: 0,
    duplicate_endings: 0, ending_before_start: 0, event_before_start: 0,
    conflicting_attribution: 0, controls_without_start: 0, conflicting_votes: 0,
  };
  const unknown = {
    pending: 0, unresolved: 0, orphan_runs: 0, unknown_segment: 0, unconfirmed_exports: 0,
    unbound: keys(Object.values(BOUND)),
  };
  const invocations = new Map();
  const issues = keys(actions.issue);
  const segments = new Map();
  const runs = new Map();
  const seen = new Set();
  let accepted = 0, latest = -Infinity, restored = 0;
  const segment = ({ surface, client }) => {
    const k = surface + "|" + client;
    if (!segments.has(k)) segments.set(k, { surface, client, ...segmentRow() });
    return segments.get(k);
  };

  for (const e of Array.isArray(events) ? events : []) {
    const p = e?.properties;
    if (!p || typeof p !== "object" || p.tool !== TOOL) continue;
    const name = typeof e.event === "string" ? e.event : "";
    const kind = name === "$mcp_tool_call" ? "mcp" : name.startsWith("td_") ? name.slice(3) : "";
    const time = Date.parse(e.timestamp);
    if (
      !UUID.test(e.uuid ?? "") || !Number.isFinite(time) ||
      (kind !== "mcp" && (!UUID.test(e.distinct_id ?? "") || !Object.hasOwn(actions, kind) ||
        !actions[kind].includes(p.action))) ||
      (typeof p.release !== "string" || !RELEASE.test(p.release))
    ) {
      data_quality.invalid++;
      continue;
    }
    if (seen.has(e.uuid)) {
      data_quality.duplicate_events++;
      continue;
    }
    seen.add(e.uuid);
    accepted++;
    latest = Math.max(latest, time);

    if (kind === "mcp") {
      const client = mcpClient(p.$mcp_client_name);
      if (!invocations.has(client)) invocations.set(client, {
        client, calls: 0, direct: 0, open: 0, offered: 0, rejected: 0, errors: 0, other: 0,
      });
      const row = invocations.get(client);
      row.calls++;
      if (p.route === "direct" || p.route === "open") row[p.route]++;
      if (p.outcome === "panel_offered") row.offered++;
      else if (p.outcome === "-32602") row.rejected++;
      else if (p.outcome === "error" || p.outcome === "exception" || p.$mcp_is_error === true) row.errors++;
      else row.other++;
      continue;
    }
    if (kind === "issue") {
      issues[p.action]++;
      continue;
    }
    if (kind === "artifact") {
      restored++;
      continue;
    }
    if (kind === "host" && p.action === "result") {
      segment(segmentOf(p)).host_results++;
      continue;
    }
    if (!Object.hasOwn(BOUND, name) || (kind === "host" && !RUN_HOST.has(p.action)) ||
        (kind === "action_taken" && !RUN_ACTIONS.has(p.action))) continue;
    if (!UUID.test(p.run ?? "")) {
      unknown.unbound[kind]++;
      continue;
    }
    const key = p.release + "|" + e.distinct_id + "|" + p.run;
    if (!runs.has(key)) runs.set(key, { key, events: [] });
    runs.get(key).events.push({ kind, time, uuid: e.uuid, p });
  }

  const given = typeof now === "number" ? now : typeof now === "string" ? Date.parse(now) : NaN;
  const reference = Number.isFinite(given) ? given : latest;
  const grace = Number.isFinite(graceMs) && graceMs >= 0 ? graceMs : VOICE_GRACE_MS;
  const attempts = new Map();

  for (const run of runs.values()) {
    // Receipts arrive in any order. Attribution goes by event time, then id for ties, so
    // the first start, last block and first ending never depend on arrival.
    run.events.sort((a, b) => a.time - b.time || (a.uuid < b.uuid ? -1 : a.uuid > b.uuid ? 1 : 0));
    const starts = run.events.filter((x) => x.kind === "run_started");
    if (!starts.length) {
      unknown.orphan_runs++;
      continue;
    }
    if (starts.length > 1) {
      data_quality.repeated_starts++;
      continue;
    }
    const start = starts[0];
    const seg = segmentOf(start.p);
    const conflict = run.events.some(({ p }) =>
      (p.surface !== undefined && p.surface !== start.p.surface) ||
      (p.client !== undefined && start.p.client !== undefined && p.client !== start.p.client));
    if (conflict) {
      data_quality.conflicting_attribution++;
      continue;
    }
    const rest = run.events.filter((x) => x !== start);
    const ends = rest.filter((x) => x.kind === "run_finished");
    if (ends.some((x) => x.time < start.time)) {
      data_quality.ending_before_start++;
      continue;
    }
    const endActions = new Set(ends.map((x) => x.p.action));
    if (endActions.size > 1) {
      data_quality.contradictory_endings++;
      continue;
    }
    if (ends.length > 1) data_quality.duplicate_endings++;
    const later = rest.filter((x) => x.kind !== "run_finished" && x.time >= start.time);
    data_quality.event_before_start += rest.length - ends.length - later.length;

    const row = segment(seg);
    if (seg.surface === "unknown" || seg.client === "unknown") unknown.unknown_segment++;
    row.attempts++;
    row.intent[start.p.action]++;
    row.call[UUID.test(start.p.call_id ?? "") ? "linked" : "unlinked"]++;

    // Production
    const end = ends[0];
    let outcome = end?.p.action;
    if (!end) outcome = reference - start.time < grace ? "pending" : "unresolved";
    row.outcome[outcome]++;
    if (outcome === "pending" || outcome === "unresolved") unknown[outcome]++;
    const ep = end?.p ?? {};
    if (start.p.retry === true) row.production.retries++;
    if (ep.fallback === true) row.production.fallback++;
    if (ep.warm === true) row.production.warm++;
    if (ep.warm === false) row.production.cold++;
    if (ep.edited === true) row.production.edited++;
    if (Number.isInteger(ep.reused) && ep.reused > 0) row.production.reused++;

    // Playback. Streaming may start before generation ends.
    const of = (kind, action) => later.filter((x) => x.kind === kind && (!action || x.p.action === action));
    const played = of("playback", "started");
    const blocks = of("playback", "blocked");
    const first = played[0]?.time ?? Infinity;
    const lastBlock = blocks.at(-1)?.time;
    const pb = row.playback;
    if (Number.isInteger(ep.stalls) && ep.stalls > 0 && ep.stalls <= eventSchema.numeric.stalls) {
      pb.stalled++;
      pb.stalls += ep.stalls;
      if (Number.isInteger(ep.stall_ms) && ep.stall_ms >= 0 && ep.stall_ms <= eventSchema.numeric.stall_ms)
        pb.stall_ms += ep.stall_ms;
    }
    pb.starts += played.length;
    if (played.length) pb.played++;
    if (played.length > 1) pb.multi_start++;
    if (blocks.some((x) => x.time < first)) pb.blocked_before_start++;
    if (blocks.some((x) => x.time > first)) pb.blocked_after_start++;
    const recovered = blocks.length > 0 && played.some((x) => x.time > lastBlock);
    if (recovered) pb.recovered++;
    if (blocks.length && !recovered) pb.unrecovered++;

    // Controls count only after the clock advanced. Before that, the order is suspect.
    let seek = false, ended = false;
    for (const action of CONTROLS) {
      const all = of("playback", action);
      const after = all.filter((x) => x.time >= first);
      data_quality.controls_without_start += all.length - after.length;
      row.controls.events[action] += after.length;
      if (after.length) row.controls.attempts[action]++;
      if (action === "seek") seek = after.length > 0;
      if (action === "ended") ended = after.length > 0;
    }

    // Delivery
    const exportsSeen = new Set(of("export").map((x) => x.p.action));
    for (const a of exportsSeen) row.delivery.export[a]++;
    const has = (kind, action) => of(kind, action).length > 0;
    const copied = has("action_taken", "copied"), copyFailed = has("action_taken", "copy_failed");
    const sent = has("host", "context_sent"), sendFailed = has("host", "context_failed");
    row.delivery.copied += copied;
    row.delivery.copy_failed += copyFailed;
    row.delivery.context_sent += sent;
    row.delivery.context_failed += sendFailed;
    if (start.p.save_only || (!played.length && exportsSeen.size)) pb.save_only++;
    if (outcome === "ready" && !start.p.save_only && !played.length && !blocks.length && !exportsSeen.size) pb.ready_without_playback++;
    if (exportsSeen.has("unconfirmed") && !exportsSeen.has("host_confirmed")) unknown.unconfirmed_exports++;

    // Failures across stages. A cancellation is neither a failure nor a success.
    const f = row.failures;
    const failures = [
      FAILED.has(outcome) || outcome === "empty" ? outcome : null,
      outcome === "ready" && ep.silent === true ? "silent_output" : null,
      blocks.length && !recovered ? "playback_unrecovered" : null,
      exportsSeen.has("failed") ? "export_failed" : null,
      exportsSeen.has("timeout") ? "export_timeout" : null,
      exportsSeen.has("unsupported") ? "export_unsupported" : null,
      copyFailed ? "copy_failed" : null,
      sendFailed ? "context_failed" : null,
    ].filter(Boolean);
    for (const k of failures) f[k]++;
    if (failures.length) f.attempts++;
    if (FAILED.has(outcome) && PROBLEMS.includes(ep.problem)) f.problem[ep.problem]++;

    // Value proxies
    const v = row.value;
    const listened = played.length > 0 && ended && !seek;
    const confirmed = exportsSeen.has("host_confirmed"), download = exportsSeen.has("browser_started");
    const handoff = confirmed || download || sent || copied;
    v.listened_to_end += listened;
    v.ended_after_seek += played.length > 0 && ended && seek;
    v.confirmed_export += confirmed;
    v.download_started += download;
    v.context_ack += sent;
    v.copied += copied;
    v.handoff += handoff;
    v.listened_and_handoff += listened && handoff;
    v.any += listened || handoff;
    const votes = of("feedback").sort((a, b) => a.time - b.time);
    const last = votes.at(-1);
    if (last && votes.some((x) => x.time === last.time && x.p.action !== last.p.action)) data_quality.conflicting_votes++;
    else if (last) {
      v.voted++;
      v[last.p.action]++;
    }
    if (start.p.action === "script" && !start.p.save_only) {
      v.primary.script_attempts++;
      if (played.length) {
        v.primary.advancing++;
        // Text handoffs and a browser save attempt cannot establish audio value.
        if (outcome === "ready" && !ep.silent && (listened || confirmed)) v.primary.sustained_or_handoff++;
      }
    }
    attempts.set(run.key, { row, start: start.time, end, outcome });
  }

  // Only explicit retries count as recovery. A later run after a failure may be unrelated.
  for (const [key, a] of attempts) {
    const p = runs.get(key).events.find((x) => x.kind === "run_started").p;
    if (p.retry !== true || !UUID.test(p.retry_of ?? "") || a.outcome !== "ready") continue;
    const prior = attempts.get(key.slice(0, key.lastIndexOf("|") + 1) + p.retry_of);
    if (prior?.row === a.row && FAILED.has(prior.outcome) && prior.end.time <= a.start)
      a.row.production.retry_recovered++;
  }

  const rows = [...segments.values()].sort((a, b) =>
    b.attempts - a.attempts || a.surface.localeCompare(b.surface) || a.client.localeCompare(b.client));
  const totals = rows.reduce((sum, { surface, client, ...r }) => add(sum, r), segmentRow());
  return {
    events: accepted,
    rows,
    totals,
    invocations: [...invocations.values()].sort((a, b) => b.calls - a.calls || a.client.localeCompare(b.client)),
    unknown,
    data_quality,
    restored,
    issues,
  };
}
