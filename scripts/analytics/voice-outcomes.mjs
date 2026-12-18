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
import { isDiagnostic } from "./diagnostic-events.mjs";
import { eventTime, parseIsoTimestamp, DEDUPED_UUIDS, UUID_V4_VALID } from "./journeys.mjs";

const TOOL = "voice";
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const RELEASE = /^[a-f0-9]{7,40}$/;
// No event value equals this, so a missing release is always checked.
const NO_RELEASE = Symbol("no release");
const { actions, options } = eventSchema;
const ACTION_SETS = new Map(Object.entries(actions).map(([k, list]) => [k, new Set(list)]));
const SURFACES = new Set(options.surface);
const CLIENTS = new Set(options.client);
const INTENTS = actions.run_started;
const ENDINGS = actions.run_finished;
const EXPORTS = actions.export;
const EXPORT_BIT = new Map(EXPORTS.map((k, i) => [k, 1 << i]));
const BIT_UNCONFIRMED = EXPORT_BIT.get("unconfirmed");
const BIT_HOST_CONFIRMED = EXPORT_BIT.get("host_confirmed");
const BIT_BROWSER_STARTED = EXPORT_BIT.get("browser_started");
const BIT_EXP_FAILED = EXPORT_BIT.get("failed");
const BIT_EXP_TIMEOUT = EXPORT_BIT.get("timeout");
const BIT_EXP_UNSUPPORTED = EXPORT_BIT.get("unsupported");
const CONTROLS = actions.playback.filter((a) => a !== "started" && a !== "blocked");
const CONTROL_SET = new Set(CONTROLS);
const PROBLEMS = options.problem;
const PROBLEM_SET = new Set(PROBLEMS);
const FAILED = new Set(["failed", "timeout", "blocked"]);
const MAX_STALLS = eventSchema.numeric.stalls;
const MAX_STALL_MS = eventSchema.numeric.stall_ms;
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

const isUuid = (v) => typeof v === "string" && v.length === 36 && UUID.test(v);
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
  const runsById = new Map();
  const runList = [];
  const listIn = Array.isArray(events) ? events : [];
  const deduped = listIn[DEDUPED_UUIDS] === true;
  const seen = deduped ? null : new Set();
  const validVisits = new Set();
  let lastValidRelease = NO_RELEASE;
  let accepted = 0, latest = -Infinity, restored = 0;
  const segment = (surface, client) => {
    const k = surface + "|" + client;
    let row = segments.get(k);
    if (!row) segments.set(k, (row = { surface, client, ...segmentRow() }));
    return row;
  };

  for (let idx = 0; idx < listIn.length; idx++) {
    const e = listIn[idx];
    const p = e?.properties;
    if (!p || typeof p !== "object" || p.tool !== TOOL) continue;
    const name = typeof e.event === "string" ? e.event : "";
    // Diagnostics carry a run but are not run steps: they must not count as accepted or move the clock.
    if (isDiagnostic(name)) continue;
    const kind = name === "$mcp_tool_call" ? "mcp" : name.startsWith("td_") ? name.slice(3) : "";
    const actionSet = kind !== "mcp" ? ACTION_SETS.get(kind) : null;
    const eid = e.uuid;
    const rel = p.release;
    let valid = e[UUID_V4_VALID];
    if (valid === undefined) {
      valid = isUuid(eid);
      if (deduped) e[UUID_V4_VALID] = valid;
    }
    if (valid && kind !== "mcp") {
      if (!actionSet || !actionSet.has(p.action)) valid = false;
      else {
        const did = e.distinct_id;
        if (!validVisits.has(did)) {
          if (isUuid(did)) validVisits.add(did);
          else valid = false;
        }
      }
    }
    if (valid && rel !== lastValidRelease) {
      if (typeof rel === "string" && RELEASE.test(rel)) lastValidRelease = rel;
      else valid = false;
    }
    if (!valid) {
      data_quality.invalid++;
      continue;
    }
    const time = eventTime(e);
    if (!Number.isFinite(time)) {
      data_quality.invalid++;
      continue;
    }
    if (seen) {
      if (seen.has(eid)) {
        data_quality.duplicate_events++;
        continue;
      }
      seen.add(eid);
    }
    accepted++;
    if (time > latest) latest = time;

    if (kind === "mcp") {
      const client = mcpClient(p.$mcp_client_name);
      let row = invocations.get(client);
      if (!row) {
        row = { client, calls: 0, direct: 0, open: 0, offered: 0, rejected: 0, errors: 0, other: 0 };
        invocations.set(client, row);
      }
      row.calls++;
      if (p.route === "direct") row.direct++;
      else if (p.route === "open") row.open++;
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
      const surf = SURFACES.has(p.surface) ? p.surface : "unknown";
      const cli = CLIENTS.has(p.client) ? p.client : "unknown";
      segment(surf, cli).host_results++;
      continue;
    }
    if (!Object.hasOwn(BOUND, name) || (kind === "host" && !RUN_HOST.has(p.action)) ||
        (kind === "action_taken" && !RUN_ACTIONS.has(p.action))) continue;
    const runId = p.run;
    let run = runsById.get(runId);
    if (!run) {
      if (!isUuid(runId)) {
        unknown.unbound[kind]++;
        continue;
      }
      run = { release: rel, visit: e.distinct_id, runId, events: [], next: null };
      runsById.set(runId, run);
      runList.push(run);
    } else {
      const visit = e.distinct_id;
      let cur = run;
      while (cur.release !== rel || cur.visit !== visit) {
        if (!cur.next) {
          cur.next = { release: rel, visit, runId, events: [], next: null };
          runList.push(cur.next);
          cur = cur.next;
          break;
        }
        cur = cur.next;
      }
      run = cur;
    }
    run.events.push({ kind, time, uuid: eid, p });
  }

  const given = typeof now === "number" ? now : typeof now === "string" ? parseIsoTimestamp(now) : NaN;
  const reference = Number.isFinite(given) ? given : latest;
  const grace = Number.isFinite(graceMs) && graceMs >= 0 ? graceMs : VOICE_GRACE_MS;
  const attemptsByRun = new Map();
  const attemptList = [];

  for (let rIdx = 0; rIdx < runList.length; rIdx++) {
    const run = runList[rIdx];
    const evs = run.events;
    const evLen = evs.length;
    // Receipts arrive in any order. Attribution goes by event time, then id for ties, so
    // the first start, last block and first ending never depend on arrival.
    if (evLen > 1) {
      let sorted = true;
      for (let i = 1; i < evLen; i++) {
        const prev = evs[i - 1], cur = evs[i];
        if (prev.time > cur.time || (prev.time === cur.time && prev.uuid > cur.uuid)) {
          sorted = false;
          break;
        }
      }
      if (!sorted) {
        evs.sort((a, b) => a.time - b.time || (a.uuid < b.uuid ? -1 : a.uuid > b.uuid ? 1 : 0));
      }
    }

    let start = null;
    let startCount = 0;
    for (let i = 0; i < evLen; i++) {
      if (evs[i].kind === "run_started") {
        if (!start) start = evs[i];
        startCount++;
      }
    }
    if (startCount === 0) {
      unknown.orphan_runs++;
      continue;
    }
    if (startCount > 1) {
      data_quality.repeated_starts++;
      continue;
    }

    const startP = start.p;
    const startTime = start.time;
    const startSurf = startP.surface;
    const startClient = startP.client;
    let conflict = false;
    let firstEnd = null;
    let endCount = 0;
    let endingBeforeStart = false;
    let contradictoryEndings = false;
    let eventBeforeStart = 0;

    for (let i = 0; i < evLen; i++) {
      const x = evs[i];
      const xp = x.p;
      if ((xp.surface !== undefined && xp.surface !== startSurf) ||
          (xp.client !== undefined && startClient !== undefined && xp.client !== startClient)) {
        conflict = true;
        break;
      }
      if (x === start) continue;
      if (x.kind === "run_finished") {
        if (x.time < startTime) endingBeforeStart = true;
        if (!firstEnd) firstEnd = x;
        else if (xp.action !== firstEnd.p.action) contradictoryEndings = true;
        endCount++;
      } else if (x.time < startTime) {
        eventBeforeStart++;
      }
    }
    if (conflict) {
      data_quality.conflicting_attribution++;
      continue;
    }
    if (endingBeforeStart) {
      data_quality.ending_before_start++;
      continue;
    }
    if (contradictoryEndings) {
      data_quality.contradictory_endings++;
      continue;
    }
    if (endCount > 1) data_quality.duplicate_endings++;
    data_quality.event_before_start += eventBeforeStart;

    const surf = SURFACES.has(startSurf) ? startSurf : "unknown";
    const cli = CLIENTS.has(startClient) ? startClient : "unknown";
    const row = segment(surf, cli);
    if (surf === "unknown" || cli === "unknown") unknown.unknown_segment++;
    row.attempts++;
    row.intent[startP.action]++;
    if (isUuid(startP.call_id)) row.call.linked++;
    else row.call.unlinked++;

    // Production
    const end = firstEnd;
    let outcome = end ? end.p.action : (reference - startTime < grace ? "pending" : "unresolved");
    row.outcome[outcome]++;
    if (outcome === "pending" || outcome === "unresolved") unknown[outcome]++;
    const ep = end ? end.p : null;
    if (startP.retry === true) row.production.retries++;
    if (ep) {
      if (ep.fallback === true) row.production.fallback++;
      if (ep.warm === true) row.production.warm++;
      else if (ep.warm === false) row.production.cold++;
      if (ep.edited === true) row.production.edited++;
      if (Number.isInteger(ep.reused) && ep.reused > 0) row.production.reused++;
    }

    // Playback, Controls, Delivery, Votes in single pass over later events.
    let playedCount = 0, firstPlay = Infinity, lastPlay = -Infinity;
    let blockCount = 0, firstBlock = Infinity, lastBlock = -Infinity;
    let hasControl = false;
    let exportMask = 0;
    let copied = 0, copyFailed = 0, sent = 0, sendFailed = 0;
    let lastVoteTime = -Infinity, lastVoteAction = null, voteConflict = false;

    for (let i = 0; i < evLen; i++) {
      const x = evs[i];
      if (x === start || x.kind === "run_finished" || x.time < startTime) continue;
      const k = x.kind;
      const act = x.p.action;
      if (k === "playback") {
        if (act === "started") {
          playedCount++;
          if (x.time < firstPlay) firstPlay = x.time;
          if (x.time > lastPlay) lastPlay = x.time;
        } else if (act === "blocked") {
          blockCount++;
          if (x.time < firstBlock) firstBlock = x.time;
          if (x.time > lastBlock) lastBlock = x.time;
        } else if (CONTROL_SET.has(act)) {
          hasControl = true;
        }
      } else if (k === "export") {
        const bit = EXPORT_BIT.get(act);
        if (bit) exportMask |= bit;
      } else if (k === "action_taken") {
        if (act === "copied") copied = 1;
        else if (act === "copy_failed") copyFailed = 1;
      } else if (k === "host") {
        if (act === "context_sent") sent = 1;
        else if (act === "context_failed") sendFailed = 1;
      } else if (k === "feedback") {
        if (x.time > lastVoteTime) {
          lastVoteTime = x.time;
          lastVoteAction = act;
          voteConflict = false;
        } else if (x.time === lastVoteTime && act !== lastVoteAction) {
          voteConflict = true;
        }
      }
    }

    const pb = row.playback;
    if (ep && Number.isInteger(ep.stalls) && ep.stalls > 0 && ep.stalls <= MAX_STALLS) {
      pb.stalled++;
      pb.stalls += ep.stalls;
      if (Number.isInteger(ep.stall_ms) && ep.stall_ms >= 0 && ep.stall_ms <= MAX_STALL_MS)
        pb.stall_ms += ep.stall_ms;
    }
    pb.starts += playedCount;
    if (playedCount) pb.played++;
    if (playedCount > 1) pb.multi_start++;
    if (blockCount > 0) {
      if (firstBlock < firstPlay) pb.blocked_before_start++;
      if (lastBlock > firstPlay) pb.blocked_after_start++;
    }
    const recovered = blockCount > 0 && playedCount > 0 && lastPlay > lastBlock;
    if (recovered) pb.recovered++;
    if (blockCount && !recovered) pb.unrecovered++;

    // Controls count only after the clock advanced. Before that, the order is suspect.
    let seek = false, ended = false;
    if (hasControl) {
      let seenCtrlMask = 0;
      const ctrlEvents = row.controls.events;
      const ctrlAttempts = row.controls.attempts;
      for (let i = 0; i < evLen; i++) {
        const x = evs[i];
        if (x === start || x.kind !== "playback" || x.time < startTime) continue;
        const act = x.p.action;
        if (act === "started" || act === "blocked" || !CONTROL_SET.has(act)) continue;
        if (x.time < firstPlay) {
          data_quality.controls_without_start++;
        } else {
          ctrlEvents[act]++;
          const ci = CONTROLS.indexOf(act);
          if (!(seenCtrlMask & (1 << ci))) {
            seenCtrlMask |= (1 << ci);
            ctrlAttempts[act]++;
          }
          if (act === "seek") seek = true;
          else if (act === "ended") ended = true;
        }
      }
    }

    // Delivery
    if (exportMask) {
      for (let b = 0; b < EXPORTS.length; b++) {
        if (exportMask & (1 << b)) row.delivery.export[EXPORTS[b]]++;
      }
    }
    row.delivery.copied += copied;
    row.delivery.copy_failed += copyFailed;
    row.delivery.context_sent += sent;
    row.delivery.context_failed += sendFailed;
    if (startP.save_only || (!playedCount && exportMask)) pb.save_only++;
    if (outcome === "ready" && !startP.save_only && !playedCount && !blockCount && !exportMask) pb.ready_without_playback++;
    if ((exportMask & BIT_UNCONFIRMED) && !(exportMask & BIT_HOST_CONFIRMED)) unknown.unconfirmed_exports++;

    // Failures across stages. A cancellation is neither a failure nor a success.
    const f = row.failures;
    let hasFailure = false;
    const isFailedOutcome = FAILED.has(outcome);
    if (isFailedOutcome || outcome === "empty") { f[outcome]++; hasFailure = true; }
    if (outcome === "ready" && ep?.silent === true) { f.silent_output++; hasFailure = true; }
    if (blockCount && !recovered) { f.playback_unrecovered++; hasFailure = true; }
    if (exportMask & BIT_EXP_FAILED) { f.export_failed++; hasFailure = true; }
    if (exportMask & BIT_EXP_TIMEOUT) { f.export_timeout++; hasFailure = true; }
    if (exportMask & BIT_EXP_UNSUPPORTED) { f.export_unsupported++; hasFailure = true; }
    if (copyFailed) { f.copy_failed++; hasFailure = true; }
    if (sendFailed) { f.context_failed++; hasFailure = true; }
    if (hasFailure) f.attempts++;
    if (isFailedOutcome && ep && PROBLEM_SET.has(ep.problem)) f.problem[ep.problem]++;

    // Value proxies
    const v = row.value;
    const listened = playedCount > 0 && ended && !seek ? 1 : 0;
    const confirmed = (exportMask & BIT_HOST_CONFIRMED) ? 1 : 0;
    const download = (exportMask & BIT_BROWSER_STARTED) ? 1 : 0;
    const handoff = (confirmed || download || sent || copied) ? 1 : 0;
    v.listened_to_end += listened;
    if (playedCount > 0 && ended && seek) v.ended_after_seek++;
    v.confirmed_export += confirmed;
    v.download_started += download;
    v.context_ack += sent;
    v.copied += copied;
    v.handoff += handoff;
    if (listened && handoff) v.listened_and_handoff++;
    if (listened || handoff) v.any++;
    if (lastVoteAction !== null) {
      if (voteConflict) data_quality.conflicting_votes++;
      else {
        v.voted++;
        v[lastVoteAction]++;
      }
    }
    if (startP.action === "script" && !startP.save_only) {
      v.primary.script_attempts++;
      if (playedCount) {
        v.primary.advancing++;
        // Text handoffs and a browser save attempt cannot establish audio value.
        if (outcome === "ready" && !ep?.silent && (listened || confirmed)) v.primary.sustained_or_handoff++;
      }
    }
    const attempt = {
      release: run.release,
      visit: run.visit,
      row,
      start: startTime,
      end,
      outcome,
      startP,
      next: null,
    };
    const prevAttempt = attemptsByRun.get(run.runId);
    if (!prevAttempt) attemptsByRun.set(run.runId, attempt);
    else {
      attempt.next = prevAttempt;
      attemptsByRun.set(run.runId, attempt);
    }
    attemptList.push(attempt);
  }

  // Only explicit retries count as recovery. A later run after a failure may be unrelated.
  for (let i = 0; i < attemptList.length; i++) {
    const a = attemptList[i];
    const p = a.startP;
    if (p.retry !== true || a.outcome !== "ready" || !isUuid(p.retry_of)) continue;
    let prior = attemptsByRun.get(p.retry_of);
    while (prior && (prior.release !== a.release || prior.visit !== a.visit)) prior = prior.next;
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
