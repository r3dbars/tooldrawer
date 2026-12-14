// Offline scoring of exported PostHog run events. Reads only the array it is given and
// returns aggregate counts per allowlisted tool and surface: no visit, run or event ids,
// no free-form strings. Events that cannot be attributed unambiguously are left out of
// the rows and only counted in `excluded`.
import { TOOLS_CATALOG } from "../../src/worker/catalog.js";
import { eventSchema } from "../../src/worker/observability.js";

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const SURFACES = new Set(eventSchema.options.surface);
const STARTS = new Set(eventSchema.actions.run_started);
const ENDINGS = new Set(eventSchema.actions.run_finished);
const FAILURES = new Set(["failed", "timeout", "blocked"]);
const SUCCESSES = new Set(["ready", "step_complete"]);
export const LIVE_TOOLS = Object.freeze(TOOLS_CATALOG.filter((t) => t.status === "live").map((t) => t.id));

const bounded = (value, max) => (Number.isInteger(value) && value >= 0 && value <= max ? value : undefined);

function p95(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.ceil(0.95 * sorted.length) - 1];
}

/**
 * @param {Array<{event:string, uuid:string, timestamp:string, distinct_id:string, properties:object}>} events
 * @param {{tools?: Iterable<string>}} [options]
 * @returns {{rows: object[], excluded: Record<string, number>}}
 */
export function scoreRuns(events, { tools = LIVE_TOOLS } = {}) {
  const allowed = new Set(tools);
  const excluded = {
    invalid: 0,
    duplicate_events: 0,
    conflicting_events: 0,
    orphan_endings: 0,
    ambiguous_runs: 0,
  };
  const seen = new Set();
  const runs = new Map();
  // Runs with an otherwise valid event for a tool outside the allowlist. Their tool is
  // contested, so a narrower allowlist must not turn them into unknown or orphan runs.
  const disallowed = new Set();

  for (const e of Array.isArray(events) ? events : []) {
    if (e?.event !== "td_run_started" && e?.event !== "td_run_finished") continue;
    const p = e.properties;
    const time = Date.parse(e.timestamp);
    const visit = e.distinct_id;
    const wellFormed =
      p &&
      typeof p === "object" &&
      UUID.test(e.uuid ?? "") &&
      UUID.test(visit ?? "") &&
      UUID.test(p.run ?? "") &&
      (p.distinct_id === undefined || p.distinct_id === visit) &&
      Number.isFinite(time) &&
      SURFACES.has(p.surface) &&
      (e.event === "td_run_started" ? STARTS : ENDINGS).has(p.action);
    if (!wellFormed || !allowed.has(p.tool)) {
      if (wellFormed) disallowed.add(visit + "|" + p.run);
      excluded.invalid++;
      continue;
    }
    // The same uuid delivered twice is one event.
    const fingerprint = e.uuid;
    if (seen.has(fingerprint)) {
      excluded.duplicate_events++;
      continue;
    }
    seen.add(fingerprint);

    const key = visit + "|" + p.run;
    let run = runs.get(key);
    if (!run) runs.set(key, (run = { visit, tool: p.tool, surface: p.surface, starts: [], ends: [], conflict: false }));
    if (run.tool !== p.tool || run.surface !== p.surface) run.conflict = true;
    const entry = { time, retry: p.retry === true, retry_of: p.retry_of, processed_ms: bounded(p.processed_ms, 86400000), action: p.action, ms: bounded(p.ms, 86400000), processed_s: bounded(p.processed_s, 86400) };
    (e.event === "td_run_started" ? run.starts : run.ends).push(entry);
  }

  const rows = new Map();
  const groups = new Map();
  const row = (tool, surface) => {
    const k = tool + "|" + surface;
    if (!rows.has(k))
      rows.set(k, {
        tool,
        surface,
        starts: 0,
        ready: 0,
        step_complete: 0,
        failed: 0,
        empty: 0,
        cancelled: 0,
        unknown: 0,
        duplicate_endings: 0,
        retries: 0,
        recovered: 0,
        transcription_minutes: 0,
        p95_ms: null,
        _ms: [],
      });
    return rows.get(k);
  };

  for (const [key, run] of runs) {
    if (disallowed.has(key)) run.conflict = true;
    if (run.conflict || run.starts.length > 1) {
      // Starts with different ids for one run, or tool/surface disagreement: attribution unclear.
      excluded[run.conflict ? "conflicting_events" : "ambiguous_runs"]++;
      continue;
    }
    if (!run.starts.length) {
      excluded.orphan_endings++;
      continue;
    }
    const r = row(run.tool, run.surface);
    const start = run.starts[0].time;
    r.starts++;
    let outcome = "unknown";
    let ending;
    if (run.ends.length > 1) r.duplicate_endings++;
    // Endings that disagree leave the outcome unknown. When they agree, use the earliest
    // copy at or after the start: one from before the start has an untrustworthy time.
    const actions = new Set(run.ends.map((x) => x.action));
    const inOrder = run.ends.filter((x) => x.time >= start);
    if (actions.size === 1 && inOrder.length) {
      ending = inOrder.reduce((a, b) => (b.time < a.time ? b : a));
      outcome = ending.action;
    }
    if (outcome === "timeout" || outcome === "blocked") outcome = "failed";
    r[outcome]++;
    if (ending && SUCCESSES.has(ending.action) && ending.ms !== undefined) r._ms.push(ending.ms);
    if (ending && run.tool === "transcribe")
      r.transcription_minutes += (ending.processed_ms ?? (ending.processed_s ?? 0) * 1000) / 60000;

    const first = run.starts[0];
    if (first.retry) r.retries++;
    groups.set(run, { start, ending, first, row: r });
  }

  // A new job after a failure may be unrelated. Only link explicit retries, and recover
  // each failed run at most once even if several successful retries cite it.
  const recovered = new Set();
  for (const [run, {start, ending, first, row}] of groups) {
    if (!first.retry || !UUID.test(first.retry_of) || !SUCCESSES.has(ending?.action)) continue;
    const prior = runs.get(run.visit + "|" + first.retry_of);
    const terminal = groups.get(prior)?.ending;
    if (prior?.tool === run.tool && prior.surface === run.surface && !recovered.has(prior) &&
        FAILURES.has(terminal?.action) && terminal.time <= start) {
      recovered.add(prior);
      row.recovered++;
    }
  }

  const out = [...rows.values()]
    .map(({ _ms, ...r }) => ({
      ...r,
      transcription_minutes: Math.round(r.transcription_minutes * 100) / 100,
      p95_ms: p95(_ms),
    }))
    .sort((a, b) => a.tool.localeCompare(b.tool) || a.surface.localeCompare(b.surface));
  return { rows: out, excluded };
}
