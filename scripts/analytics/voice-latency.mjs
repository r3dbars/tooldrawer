// Offline Voice latency from normalized agent-report events. Reads only the array it is
// given. One observation per distinct run: the first timed playback start and, for ready
// runs, the generation time. Percentiles use nearest rank, ceil(n × p / 100). Tails below
// the observation floors in docs/voice-verification.md are labelled, never hidden, and
// every row keeps its outcomes, including runs with no ending, beside its timings.
// A run with no ending counts as `incomplete` and, as in voiceOutcomes, as `pending` until
// graceMs after its start, measured from `now` or the latest voice event, then `unresolved`.
// Output holds allowlisted categories and counts only: no ids, timestamps or free text.
import { eventSchema } from "../../src/worker/observability.js";
import { VOICE_GRACE_MS } from "./voice-outcomes.mjs";

export const PERCENTILES = Object.freeze([50, 90, 95, 99]);
export const TAIL_FLOORS = Object.freeze({ p90: 100, p95: 200, p99: 1000 });
// `incomplete` counts every run with no ending. `pending` and `unresolved` split it by grace period.
export const OUTCOMES = Object.freeze([...eventSchema.actions.run_finished, "incomplete", "pending", "unresolved"]);

const ID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const EVENTS = new Set(["td_run_started", "td_run_finished", "td_playback", "td_artifact"]);
const ACTIONS = {
  td_run_started: new Set(eventSchema.actions.run_started),
  td_run_finished: new Set(eventSchema.actions.run_finished),
  td_artifact: new Set(eventSchema.actions.artifact),
  td_playback: new Set(eventSchema.actions.playback),
};
const SURFACES = new Set(eventSchema.options.surface);
const CLIENTS = new Set(eventSchema.options.client);
const BACKENDS = new Set(eventSchema.options.backend);
const PLAYERS = eventSchema.options.player;
const MAX_MS = eventSchema.numeric.ms;
const MAX_CHUNKS = eventSchema.numeric.chunks;

const ms = v => (Number.isSafeInteger(v) && v >= 0 && v <= MAX_MS ? v : null);
const count = v => (Number.isSafeInteger(v) && v >= 0 && v <= MAX_CHUNKS ? v : null);
const flag = v => (typeof v === "boolean" ? v : null);
const known = v => v !== null && v !== undefined;

// A web page is its own host. A panel names the bounded client family that embeds it.
function place(p) {
  const surface = SURFACES.has(p.surface) ? p.surface : null;
  const host = surface === "web" ? "browser" : surface === "panel" && CLIENTS.has(p.client) ? p.client : null;
  return { surface, host };
}

// Whole-take cache hits, then sentence reuse from the ending's own counts.
function reuse(end) {
  if (!end) return null;
  if (end.cache === true) return "cached";
  const reused = count(end.reused), chunks = count(end.chunks);
  if (reused === null || chunks === null || chunks === 0 || reused > chunks) return null;
  return reused === 0 ? "none" : reused === chunks ? "full" : "partial";
}

/** Nearest-rank summary with tail labels. Never averages across groups. */
export function distribution(values) {
  const sorted = values.filter(v => ms(v) !== null).sort((a, b) => a - b);
  const n = sorted.length;
  const out = { n, max: n ? sorted[n - 1] : null };
  const beyond = {}, tails = {};
  for (const p of PERCENTILES) {
    const rank = n ? Math.max(1, Math.ceil((n * p) / 100)) : 0;
    out["p" + p] = n ? sorted[rank - 1] : null;
    if (p === 50) continue;
    const key = "p" + p;
    beyond[key] = n - rank;
    tails[key] = !n ? "no_data" : rank === n ? "max" : n < TAIL_FLOORS[key] ? "exploratory" : "floor_met";
  }
  return { ...out, beyond, tails };
}

const order = (a, b) => a.time - b.time || (a.uuid < b.uuid ? -1 : a.uuid > b.uuid ? 1 : 0);
const cmp = (a, b) =>
  a === b ? 0 : a === null ? 1 : b === null ? -1 : typeof a === "boolean" ? Number(a) - Number(b) : a < b ? -1 : 1;

/**
 * @param {Array<{event:string, uuid:string, distinct_id:string, timestamp:string, properties:object}>} events
 * @param {{graceMs?: number, now?: number|string}} [opts] Cutoff for runs with no ending:
 *   `pending` until graceMs (default VOICE_GRACE_MS) after the start, then `unresolved`. `now`
 *   is epoch ms or an ISO time; without a valid one the latest accepted voice event is used.
 *   An invalid or negative graceMs falls back to the default.
 * @returns {{rows: object[], excluded: Record<string, number>, data_quality: Record<string, number>, method: object}}
 */
export function voiceLatency(events, { graceMs = VOICE_GRACE_MS, now } = {}) {
  const excluded = { invalid: 0, duplicate_events: 0, unbound: 0 };
  const data_quality = { orphan_runs: 0, repeated_run_starts: 0, conflicting_endings: 0, conflicting_cohort: 0 };
  const seen = new Set();
  const runs = new Map(), pages = new Map();
  let latest = -Infinity;

  for (const e of Array.isArray(events) ? events : []) {
    if (e?.event === "td_tool_opened" && e.properties?.tool === "voice" && e.properties.surface === "web" &&
        e.properties.action === "route" && typeof e.uuid === "string" && e.uuid && !pages.has(e.uuid)) {
      pages.set(e.uuid, e.properties);
      continue;
    }
    if (!EVENTS.has(e?.event) || e.properties?.tool !== "voice") continue;
    const p = e.properties;
    const time = typeof e.timestamp === "string" ? Date.parse(e.timestamp) : NaN;
    if (typeof e.uuid !== "string" || !e.uuid || typeof e.distinct_id !== "string" || !e.distinct_id ||
        !Number.isFinite(time) || !ACTIONS[e.event].has(p.action)) {
      excluded.invalid++;
      continue;
    }
    if (seen.has(e.uuid)) {
      excluded.duplicate_events++;
      continue;
    }
    seen.add(e.uuid);
    latest = Math.max(latest, time);
    if (typeof p.run !== "string" || !ID.test(p.run)) {
      excluded.unbound++;
      continue;
    }
    const key = JSON.stringify([p.release, e.distinct_id, p.run]);
    let run = runs.get(key);
    if (!run) runs.set(key, (run = { starts: [], ends: [], playback: [] }));
    const entry = { ...p, time, uuid: e.uuid };
    (e.event === "td_run_started" ? run.starts : e.event === "td_run_finished" ? run.ends : run.playback).push(entry);
  }

  const given = typeof now === "number" ? now : typeof now === "string" ? Date.parse(now) : NaN;
  const reference = Number.isFinite(given) ? given : latest;
  const grace = Number.isFinite(graceMs) && graceMs >= 0 ? graceMs : VOICE_GRACE_MS;

  const rows = new Map();
  for (const run of runs.values()) {
    if (!run.starts.length) { data_quality.orphan_runs++; continue; }
    if (run.starts.length > 1) { data_quality.repeated_run_starts++; continue; }
    if (run.ends.length > 1) { data_quality.conflicting_endings++; continue; }
    const [start] = run.starts, end = run.ends[0] ?? null;
    const where = place(start);
    const warm = flag(start.warm) ?? flag(end?.warm);
    const conflict = [end, ...run.playback].some(r => {
      if (!r) return false;
      const other = place(r);
      return other.surface !== where.surface || other.host !== where.host;
    }) || (end && known(flag(start.warm)) && known(flag(end.warm)) && start.warm !== end.warm);
    if (conflict) { data_quality.conflicting_cohort++; continue; }

    const cohort = {
      surface: where.surface,
      host: where.host,
      backend: end && BACKENDS.has(end.backend) ? end.backend : null,
      warm,
      reuse: reuse(end),
    };
    const k = JSON.stringify(cohort);
    let row = rows.get(k);
    if (!row) {
      row = {
        ...cohort,
        runs: 0,
        outcomes: Object.fromEntries(OUTCOMES.map(o => [o, 0])),
        generation: [],
        start: [],
        raw_starts: 0,
        runs_with_start: 0,
        untimed_starts: 0,
        repeated_playback_starts: 0,
        blocked_without_start: 0,
        players: Object.fromEntries(PLAYERS.map(pl => [pl, 0])),
      };
      rows.set(k, row);
    }
    row.runs++;
    const outcome = end ? end.action : "incomplete";
    row.outcomes[outcome]++;
    if (!end) row.outcomes[reference - start.time < grace ? "pending" : "unresolved"]++;
    if (outcome === "ready" && ms(end.ms) !== null) row.generation.push(end.ms);

    const restored = run.playback.reduce((t,r) => r.action === "restored" ? Math.min(t,r.time) : t, Infinity);
    const started = run.playback.filter(r => r.action === "started" && r.time >= start.time && r.time < restored).sort(order);
    const blocked = run.playback.some(r => r.action === "blocked" && r.time >= start.time && r.time < restored);
    row.raw_starts += started.length;
    if (started.length) row.runs_with_start++;
    if (started.length > 1) row.repeated_playback_starts++;
    if (blocked && !started.length) row.blocked_without_start++;
    const first = started[0];
    // The Worker timestamps a whole batch together. UUID order cannot establish a first time.
    if (first && ms(first.ms) !== null && started[1]?.time !== first.time) {
      row.start.push(first.ms);
      if (PLAYERS.includes(first.player)) row.players[first.player]++;
    } else if (first) row.untimed_starts++;
  }

  return {
    web_routes: { observed: pages.size, ttfb: distribution([...pages.values()].map(p => p.ttfb_ms)),
      mounted: distribution([...pages.values()].map(p => p.mount_ms)) },
    rows: [...rows.values()]
      .map(({ generation, start, players, ...row }) => ({
        ...row,
        start: { ...distribution(start), players },
        generation: distribution(generation),
      }))
      .sort((a, b) =>
        cmp(a.surface, b.surface) || cmp(a.host, b.host) || cmp(a.backend, b.backend) ||
        cmp(a.warm, b.warm) || cmp(a.reuse, b.reuse)),
    excluded,
    data_quality,
    method: {
      unit: "run",
      percentile: "nearest_rank",
      start: "first unambiguous start before any cache restoration per run",
      generation: "ready runs only",
      open: "no ending: pending inside the grace period, unresolved at or after it",
      grace_ms: grace,
      tail_floors: { ...TAIL_FLOORS },
    },
  };
}
