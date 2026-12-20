// Offline scoring of exported PostHog run events. Reads only the array it is given and
// returns aggregate counts per allowlisted tool and surface: no visit, run or event ids,
// no free-form strings. Events that cannot be attributed unambiguously are left out of
// the rows and only counted in `excluded`.
//
// A run with no ending is `unknown`. The page's last word on it says why, as a subset of
// `unknown` (docs/telemetry-reference.md, Runs that stop without finishing):
//   interrupted  the next website load found it cut off without pagehide (td_run_interrupted)
//   closed       pagehide or a host app closing the card (td_run_closed)
//   hidden       it went hidden and was never heard from again (td_run_hidden only): on a
//                card, the closest sign of a host app or the system killing it
// `hidden_stages` splits `hidden` by the stage the run had reached when it went hidden.
import { TOOLS_CATALOG } from "../../src/worker/catalog.js";
import { eventSchema } from "../../src/worker/observability.js";
import { eventTime, qselect, DEDUPED_UUIDS, UUID_V4_VALID } from "./journeys.mjs";

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const SURFACES = new Set(eventSchema.options.surface);
const STARTS = new Set(eventSchema.actions.run_started);
const ENDINGS = new Set(eventSchema.actions.run_finished);
const MARKS = { td_run_hidden: "hidden", td_run_closed: "closed", td_run_interrupted: "interrupted" };
const MARK_STAGES = new Set(eventSchema.actions.run_hidden);
const FAILURES = new Set(["failed", "timeout", "blocked"]);
const SUCCESSES = new Set(["ready", "step_complete"]);
export const LIVE_TOOLS = Object.freeze(TOOLS_CATALOG.filter((t) => t.status === "live").map((t) => t.id));
const DEFAULT_LIVE_SET = new Set(LIVE_TOOLS);

const isUuid = (v) => typeof v === "string" && v.length === 36 && UUID.test(v);
const bounded = (value, max) => (Number.isInteger(value) && value >= 0 && value <= max ? value : undefined);

function p95InPlace(values) {
  const len = values.length;
  if (!len) return null;
  if (len === 1) return values[0];
  return qselect(values, Math.ceil(0.95 * len) - 1, 0, len - 1);
}

/**
 * @param {Array<{event:string, uuid:string, timestamp:string, distinct_id:string, properties:object}>} events
 * @param {{tools?: Iterable<string>}} [options]
 * @returns {{rows: object[], excluded: Record<string, number>}}
 */
export function scoreRuns(events, { tools = LIVE_TOOLS } = {}) {
  const allowed = tools === LIVE_TOOLS ? DEFAULT_LIVE_SET : new Set(tools);
  const excluded = {
    invalid: 0,
    duplicate_events: 0,
    conflicting_events: 0,
    orphan_endings: 0,
    ambiguous_runs: 0,
  };
  const listIn = Array.isArray(events) ? events : [];
  const deduped = listIn[DEDUPED_UUIDS] === true;
  const seen = deduped ? null : new Set();
  const validVisits = new Set();
  const runsById = new Map();
  const runList = [];
  // Runs with an otherwise valid event for a tool outside the allowlist. Their tool is
  // contested, so a narrower allowlist must not turn them into unknown or orphan runs.
  let disallowed = null;
  // Why a run stopped, by visit and run: {hidden: stage, closed, interrupted}. Only read
  // for runs that started here and have no ending.
  const marks = new Map();

  for (let idx = 0; idx < listIn.length; idx++) {
    const e = listIn[idx];
    const kind = e?.event;
    const mark = MARKS[kind];
    if (mark) {
      const p = e.properties;
      if (p && typeof p === "object" && isUuid(e.distinct_id) && isUuid(p.run) && SURFACES.has(p.surface)) {
        const key = e.distinct_id + "|" + p.run;
        const m = marks.get(key) ?? {};
        m[mark] = mark === "hidden" ? (MARK_STAGES.has(p.action) ? p.action : "other") : true;
        marks.set(key, m);
      }
      continue;
    }
    if (kind !== "td_run_started" && kind !== "td_run_finished") continue;
    const p = e.properties;
    const visit = e.distinct_id;
    const isStart = kind === "td_run_started";
    let wellFormed = false;
    let time = NaN;
    if (
      p &&
      typeof p === "object" &&
      (p.distinct_id === undefined || p.distinct_id === visit) &&
      SURFACES.has(p.surface) &&
      (isStart ? STARTS : ENDINGS).has(p.action)
    ) {
      let uuidOk = e[UUID_V4_VALID];
      if (uuidOk === undefined) {
        uuidOk = isUuid(e.uuid);
        if (deduped) e[UUID_V4_VALID] = uuidOk;
      }
      if (uuidOk) {
        let visitOk = validVisits.has(visit);
        if (!visitOk && isUuid(visit)) {
          validVisits.add(visit);
          visitOk = true;
        }
        if (visitOk) {
          const runId = p.run;
          const runOk = runsById.has(runId) || isUuid(runId);
          if (runOk) {
            time = eventTime(e);
            if (Number.isFinite(time)) wellFormed = true;
          }
        }
      }
    }
    if (!wellFormed || !allowed.has(p.tool)) {
      if (wellFormed) {
        if (!disallowed) disallowed = new Set();
        disallowed.add(visit + "|" + p.run);
      }
      excluded.invalid++;
      continue;
    }
    // The same uuid delivered twice is one event.
    if (seen) {
      const fingerprint = e.uuid;
      if (seen.has(fingerprint)) {
        excluded.duplicate_events++;
        continue;
      }
      seen.add(fingerprint);
    }

    const runId = p.run;
    let run = runsById.get(runId);
    if (!run) {
      run = {
        visit, runId, tool: p.tool, surface: p.surface,
        starts: [], ends: [], conflict: false, next: null,
        _start: 0, _ending: undefined, _first: undefined, _row: undefined, _grouped: false,
      };
      runsById.set(runId, run);
      runList.push(run);
    } else {
      let cur = run;
      while (cur.visit !== visit) {
        if (!cur.next) {
          cur.next = {
            visit, runId, tool: p.tool, surface: p.surface,
            starts: [], ends: [], conflict: false, next: null,
            _start: 0, _ending: undefined, _first: undefined, _row: undefined, _grouped: false,
          };
          runList.push(cur.next);
          cur = cur.next;
          break;
        }
        cur = cur.next;
      }
      run = cur;
    }
    if (run.tool !== p.tool || run.surface !== p.surface) run.conflict = true;
    if (isStart) {
      run.starts.push({ time, retry: p.retry === true, retry_of: p.retry_of });
    } else {
      run.ends.push({
        time,
        action: p.action,
        ms: bounded(p.ms, 86400000),
        processed_ms: bounded(p.processed_ms, 86400000),
        processed_s: bounded(p.processed_s, 86400),
      });
    }
  }

  const rows = new Map();
  const retryRuns = [];
  const getRow = (tool, surface) => {
    const k = tool + "|" + surface;
    let r = rows.get(k);
    if (!r) {
      r = {
        tool,
        surface,
        starts: 0,
        ready: 0,
        step_complete: 0,
        failed: 0,
        empty: 0,
        cancelled: 0,
        unknown: 0,
        interrupted: 0,
        closed: 0,
        hidden: 0,
        hidden_stages: {},
        duplicate_endings: 0,
        retries: 0,
        recovered: 0,
        transcription_minutes: 0,
        p95_ms: null,
        _ms: [],
      };
      rows.set(k, r);
    }
    return r;
  };

  for (let i = 0; i < runList.length; i++) {
    const run = runList[i];
    if (disallowed && disallowed.has(run.visit + "|" + run.runId)) run.conflict = true;
    if (run.conflict || run.starts.length > 1) {
      // Starts with different ids for one run, or tool/surface disagreement: attribution unclear.
      excluded[run.conflict ? "conflicting_events" : "ambiguous_runs"]++;
      continue;
    }
    if (!run.starts.length) {
      excluded.orphan_endings++;
      continue;
    }
    const r = getRow(run.tool, run.surface);
    const first = run.starts[0];
    const start = first.time;
    r.starts++;
    let outcome = "unknown";
    let ending;
    const ends = run.ends;
    const endLen = ends.length;
    if (endLen === 1) {
      const e0 = ends[0];
      if (e0.time >= start) {
        ending = e0;
        outcome = e0.action;
      }
    } else if (endLen > 1) {
      r.duplicate_endings++;
      // Endings that disagree leave the outcome unknown. When they agree, use the earliest
      // copy at or after the start: one from before the start has an untrustworthy time.
      const act0 = ends[0].action;
      let disagree = false;
      let earliest;
      for (let j = 0; j < endLen; j++) {
        const x = ends[j];
        if (x.action !== act0) { disagree = true; break; }
        if (x.time >= start && (!earliest || x.time < earliest.time)) earliest = x;
      }
      if (!disagree && earliest) {
        ending = earliest;
        outcome = earliest.action;
      }
    }
    if (outcome === "timeout" || outcome === "blocked") outcome = "failed";
    r[outcome]++;
    if (outcome === "unknown" && marks.size) {
      const m = marks.get(run.visit + "|" + run.runId);
      if (m?.interrupted) r.interrupted++;
      else if (m?.closed) r.closed++;
      else if (m?.hidden) {
        r.hidden++;
        r.hidden_stages[m.hidden] = (r.hidden_stages[m.hidden] || 0) + 1;
      }
    }
    if (ending && SUCCESSES.has(ending.action) && ending.ms !== undefined) r._ms.push(ending.ms);
    if (ending && run.tool === "transcribe")
      r.transcription_minutes += (ending.processed_ms ?? (ending.processed_s ?? 0) * 1000) / 60000;

    if (first.retry) {
      r.retries++;
      if (SUCCESSES.has(ending?.action) && isUuid(first.retry_of)) retryRuns.push(run);
    }
    run._start = start;
    run._ending = ending;
    run._first = first;
    run._row = r;
    run._grouped = true;
  }

  // A new job after a failure may be unrelated. Only link explicit retries, and recover
  // each failed run at most once even if several successful retries cite it.
  if (retryRuns.length) {
    const recovered = new Set();
    for (let i = 0; i < retryRuns.length; i++) {
      const run = retryRuns[i];
      let prior = runsById.get(run._first.retry_of);
      while (prior && prior.visit !== run.visit) prior = prior.next;
      if (!prior || !prior._grouped) continue;
      const terminal = prior._ending;
      if (prior.tool === run.tool && prior.surface === run.surface && !recovered.has(prior) &&
          FAILURES.has(terminal?.action) && terminal.time <= run._start) {
        recovered.add(prior);
        run._row.recovered++;
      }
    }
  }

  const out = [...rows.values()]
    .map(({ _ms, ...r }) => ({
      ...r,
      transcription_minutes: Math.round(r.transcription_minutes * 100) / 100,
      p95_ms: p95InPlace(_ms),
    }))
    .sort((a, b) => a.tool.localeCompare(b.tool) || a.surface.localeCompare(b.surface));
  return { rows: out, excluded };
}
