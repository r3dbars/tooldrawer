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
import { eventTime, parseIsoTimestamp, qselect, DEDUPED_UUIDS } from "./journeys.mjs";

export const PERCENTILES = Object.freeze([50, 90, 95, 99]);
export const TAIL_FLOORS = Object.freeze({ p90: 100, p95: 200, p99: 1000 });
// `incomplete` counts every run with no ending. `pending` and `unresolved` split it by grace period.
export const OUTCOMES = Object.freeze([...eventSchema.actions.run_finished, "incomplete", "pending", "unresolved"]);

const ID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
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
const PLAYER_SET = new Set(PLAYERS);
const MAX_MS = eventSchema.numeric.ms;
const MAX_CHUNKS = eventSchema.numeric.chunks;

const isId = v => typeof v === "string" && v.length === 36 && ID.test(v);
const ms = v => (Number.isSafeInteger(v) && v >= 0 && v <= MAX_MS ? v : null);
const count = v => (Number.isSafeInteger(v) && v >= 0 && v <= MAX_CHUNKS ? v : null);
const flag = v => (typeof v === "boolean" ? v : null);

// A web page is its own host. A panel names the bounded client family that embeds it.
function surfaceOf(p) {
  return SURFACES.has(p.surface) ? p.surface : null;
}
function hostOf(surface, client) {
  return surface === "web" ? "browser" : surface === "panel" && CLIENTS.has(client) ? client : null;
}

// Whole-take cache hits, then sentence reuse from the ending's own counts.
function reuse(end) {
  if (!end) return null;
  if (end.cache === true) return "cached";
  const reused = count(end.reused), chunks = count(end.chunks);
  if (reused === null || chunks === null || chunks === 0 || reused > chunks) return null;
  return reused === 0 ? "none" : reused === chunks ? "full" : "partial";
}

function summarizeDist(arr, maxVal) {
  const n = arr.length;
  if (!n) {
    return {
      n: 0, max: null, p50: null, p90: null, p95: null, p99: null,
      beyond: { p90: 0, p95: 0, p99: 0 },
      tails: { p90: "no_data", p95: "no_data", p99: "no_data" },
    };
  }
  const r50 = Math.max(1, Math.ceil((n * 50) / 100));
  const r90 = Math.max(1, Math.ceil((n * 90) / 100));
  const r95 = Math.max(1, Math.ceil((n * 95) / 100));
  const r99 = Math.max(1, Math.ceil((n * 99) / 100));
  let p50, p90, p95, p99;
  if (n === 1) {
    p50 = p90 = p95 = p99 = arr[0];
  } else {
    const k50 = r50 - 1, k90 = r90 - 1, k95 = r95 - 1, k99 = r99 - 1;
    p50 = qselect(arr, k50, 0, n - 1);
    p90 = k90 === k50 ? p50 : qselect(arr, k90, k50 + 1, n - 1);
    p95 = k95 === k90 ? p90 : qselect(arr, k95, k90 + 1, n - 1);
    p99 = k99 === k95 ? p95 : qselect(arr, k99, k95 + 1, n - 1);
  }
  return {
    n,
    max: maxVal,
    p50,
    p90,
    p95,
    p99,
    beyond: { p90: n - r90, p95: n - r95, p99: n - r99 },
    tails: {
      p90: r90 === n ? "max" : n < TAIL_FLOORS.p90 ? "exploratory" : "floor_met",
      p95: r95 === n ? "max" : n < TAIL_FLOORS.p95 ? "exploratory" : "floor_met",
      p99: r99 === n ? "max" : n < TAIL_FLOORS.p99 ? "exploratory" : "floor_met",
    },
  };
}

/** Nearest-rank summary with tail labels. Never averages across groups. */
export function distribution(values) {
  const len = values.length;
  const filtered = [];
  let maxVal = -Infinity;
  for (let i = 0; i < len; i++) {
    const v = values[i];
    if (Number.isSafeInteger(v) && v >= 0 && v <= MAX_MS) {
      filtered.push(v);
      if (v > maxVal) maxVal = v;
    }
  }
  return summarizeDist(filtered, maxVal);
}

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
  const listIn = Array.isArray(events) ? events : [];
  const deduped = listIn[DEDUPED_UUIDS] === true;
  const seen = deduped ? null : new Set();
  const runsById = new Map();
  const runList = [];
  const pages = new Map();
  let latest = -Infinity;

  for (let idx = 0; idx < listIn.length; idx++) {
    const e = listIn[idx];
    const ev = e?.event;
    if (ev === "td_tool_opened") {
      const p = e.properties;
      if (p?.tool === "voice" && p.surface === "web" && p.action === "route" &&
          typeof e.uuid === "string" && e.uuid && !pages.has(e.uuid)) {
        pages.set(e.uuid, p);
      }
      continue;
    }
    const actionSet = ACTIONS[ev];
    if (!actionSet) continue;
    const p = e.properties;
    if (!p || p.tool !== "voice") continue;
    const eid = e.uuid;
    const did = e.distinct_id;
    let time = NaN;
    if (typeof eid !== "string" || !eid || typeof did !== "string" || !did ||
        !actionSet.has(p.action) || typeof e.timestamp !== "string" ||
        !Number.isFinite((time = eventTime(e)))) {
      excluded.invalid++;
      continue;
    }
    if (seen) {
      if (seen.has(eid)) {
        excluded.duplicate_events++;
        continue;
      }
      seen.add(eid);
    }
    if (time > latest) latest = time;
    const runId = p.run;
    const rel = p.release === undefined ? null : p.release;
    let run = runsById.get(runId);
    if (!run) {
      if (!isId(runId)) {
        excluded.unbound++;
        continue;
      }
      run = { release: rel, visit: did, starts: [], ends: [], playback: [], restored: Infinity, next: null };
      runsById.set(runId, run);
      runList.push(run);
    } else {
      let cur = run;
      while (cur.release !== rel || cur.visit !== did) {
        if (!cur.next) {
          cur.next = { release: rel, visit: did, starts: [], ends: [], playback: [], restored: Infinity, next: null };
          runList.push(cur.next);
          cur = cur.next;
          break;
        }
        cur = cur.next;
      }
      run = cur;
    }
    if (ev === "td_run_started") {
      run.starts.push({ time, surface: p.surface, client: p.client, warm: p.warm });
    } else if (ev === "td_run_finished") {
      run.ends.push({
        time, action: p.action, surface: p.surface, client: p.client, warm: p.warm,
        backend: p.backend, cache: p.cache, reused: p.reused, chunks: p.chunks, ms: p.ms,
      });
    } else {
      if (p.action === "restored" && time < run.restored) run.restored = time;
      run.playback.push({
        time, uuid: eid, action: p.action, surface: p.surface, client: p.client, ms: p.ms, player: p.player,
      });
    }
  }

  const given = typeof now === "number" ? now : typeof now === "string" ? parseIsoTimestamp(now) : NaN;
  const reference = Number.isFinite(given) ? given : latest;
  const grace = Number.isFinite(graceMs) && graceMs >= 0 ? graceMs : VOICE_GRACE_MS;

  const rows = new Map();
  for (let i = 0; i < runList.length; i++) {
    const run = runList[i];
    if (!run.starts.length) { data_quality.orphan_runs++; continue; }
    if (run.starts.length > 1) { data_quality.repeated_run_starts++; continue; }
    if (run.ends.length > 1) { data_quality.conflicting_endings++; continue; }
    const start = run.starts[0], end = run.ends[0] ?? null;
    const surface = surfaceOf(start);
    const host = hostOf(surface, start.client);
    const startWarm = flag(start.warm);
    const endWarm = end ? flag(end.warm) : null;
    const warm = startWarm ?? endWarm;

    let conflict = false;
    if (end) {
      const es = surfaceOf(end);
      if (es !== surface || hostOf(es, end.client) !== host) conflict = true;
      else if (startWarm !== null && endWarm !== null && startWarm !== endWarm) conflict = true;
    }

    const pb = run.playback;
    const pbLen = pb.length;
    const restored = run.restored;
    const startTime = start.time;
    let startedCount = 0;
    let firstStart = null;
    let firstTied = false;
    let hasBlocked = false;

    if (!conflict) {
      for (let j = 0; j < pbLen; j++) {
        const r = pb[j];
        const rs = surfaceOf(r);
        if (rs !== surface || hostOf(rs, r.client) !== host) {
          conflict = true;
          break;
        }
        const rt = r.time;
        if (rt >= startTime && rt < restored) {
          if (r.action === "started") {
            startedCount++;
            if (!firstStart || rt < firstStart.time) {
              firstStart = r;
              firstTied = false;
            } else if (rt === firstStart.time) {
              firstTied = true;
              if (r.uuid < firstStart.uuid) firstStart = r;
            }
          } else if (r.action === "blocked") {
            hasBlocked = true;
          }
        }
      }
    }
    if (conflict) { data_quality.conflicting_cohort++; continue; }

    const backend = end && BACKENDS.has(end.backend) ? end.backend : null;
    const reuseVal = reuse(end);
    const k = `${surface ?? ""}|${host ?? ""}|${backend ?? ""}|${warm ?? ""}|${reuseVal ?? ""}`;
    let row = rows.get(k);
    if (!row) {
      row = {
        surface,
        host,
        backend,
        warm,
        reuse: reuseVal,
        runs: 0,
        outcomes: Object.fromEntries(OUTCOMES.map(o => [o, 0])),
        generation: [],
        genMax: -Infinity,
        start: [],
        startMax: -Infinity,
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
    if (!end) row.outcomes[reference - startTime < grace ? "pending" : "unresolved"]++;
    if (outcome === "ready") {
      const ems = ms(end.ms);
      if (ems !== null) {
        row.generation.push(ems);
        if (ems > row.genMax) row.genMax = ems;
      }
    }

    row.raw_starts += startedCount;
    if (startedCount) row.runs_with_start++;
    if (startedCount > 1) row.repeated_playback_starts++;
    if (hasBlocked && !startedCount) row.blocked_without_start++;
    if (firstStart) {
      const fms = ms(firstStart.ms);
      // The Worker timestamps a whole batch together. UUID order cannot establish a first time.
      if (fms !== null && !firstTied) {
        row.start.push(fms);
        if (fms > row.startMax) row.startMax = fms;
        if (PLAYER_SET.has(firstStart.player)) row.players[firstStart.player]++;
      } else {
        row.untimed_starts++;
      }
    }
  }

  const ttfbVals = [];
  let ttfbMax = -Infinity;
  const mountVals = [];
  let mountMax = -Infinity;
  for (const p of pages.values()) {
    const t = ms(p.ttfb_ms);
    if (t !== null) { ttfbVals.push(t); if (t > ttfbMax) ttfbMax = t; }
    const m = ms(p.mount_ms);
    if (m !== null) { mountVals.push(m); if (m > mountMax) mountMax = m; }
  }

  const outRows = [];
  for (const r of rows.values()) {
    outRows.push({
      surface: r.surface,
      host: r.host,
      backend: r.backend,
      warm: r.warm,
      reuse: r.reuse,
      runs: r.runs,
      outcomes: r.outcomes,
      raw_starts: r.raw_starts,
      runs_with_start: r.runs_with_start,
      untimed_starts: r.untimed_starts,
      repeated_playback_starts: r.repeated_playback_starts,
      blocked_without_start: r.blocked_without_start,
      start: { ...summarizeDist(r.start, r.startMax), players: r.players },
      generation: summarizeDist(r.generation, r.genMax),
    });
  }
  outRows.sort((a, b) =>
    cmp(a.surface, b.surface) || cmp(a.host, b.host) || cmp(a.backend, b.backend) ||
    cmp(a.warm, b.warm) || cmp(a.reuse, b.reuse));

  return {
    web_routes: {
      observed: pages.size,
      ttfb: summarizeDist(ttfbVals, ttfbMax),
      mounted: summarizeDist(mountVals, mountMax),
    },
    rows: outRows,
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
