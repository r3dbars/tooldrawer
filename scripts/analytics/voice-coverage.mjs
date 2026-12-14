// Offline coverage of Voice telemetry from normalized agent-report events. Reads only the
// array it is given. A run is visit + release + run, as in docs/voice-verification.md.
// A finish, playback or export row counts toward its run only when that run has a start
// timestamped at or before it; otherwise it lands in a data-quality counter. Row counters
// (missing_run, orphan_play, orphan_finishes, unmatched_exports) never share a row. Run
// counters describe started runs only. app_build is the build-time panel version; "unknown"
// or a malformed value counts as missing. Output holds counts and fixed labels only: no
// visit, run or event ids, builds, timestamps or free text.
import { eventSchema } from "../../src/worker/observability.js";

const RUN = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const BUILD = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/;
const KINDS = { td_run_started: "start", td_run_finished: "finish", td_playback: "play", td_export: "export" };
const ACTIONS = Object.fromEntries(Object.keys(KINDS).map(e => [e, new Set(eventSchema.actions[e.slice(3)])]));

const build = v => (typeof v === "string" && BUILD.test(v) && v.toLowerCase() !== "unknown" ? v : null);
const share = (n, d) => (d ? Math.round((n / d) * 1000) / 1000 : null);

/**
 * @param {Array<{event:string, uuid:string, distinct_id:string, timestamp:string, properties:object}>} events
 * @returns {{events: Record<string, number>, runs: Record<string, number>,
 *   coverage: Record<string, number|null>, data_quality: Record<string, number>, method: object}}
 */
export function voiceCoverage(events) {
  if (!Array.isArray(events)) throw TypeError("Expected an array of normalized agent-report events");
  const excluded = { invalid: 0, duplicate_events: 0 };
  const data_quality = {
    missing_run: 0,
    orphan_play: 0,
    orphan_finishes: 0,
    unmatched_exports: 0,
    repeated_starts: 0,
    duplicate_finishes: 0,
    conflicting_finishes: 0,
    missing_app_build: 0,
    conflicting_app_build: 0,
  };
  const seen = new Set();
  const runs = new Map();

  for (const e of events) {
    const kind = KINDS[e?.event];
    const p = e?.properties;
    if (!kind || !p || typeof p !== "object" || p.tool !== "voice") continue;
    const time = typeof e.timestamp === "string" ? Date.parse(e.timestamp) : NaN;
    if (typeof e.uuid !== "string" || !e.uuid || typeof e.distinct_id !== "string" || !e.distinct_id ||
        !Number.isFinite(time) || !ACTIONS[e.event].has(p.action)) {
      excluded.invalid++;
      continue;
    }
    // The same uuid delivered twice is one event.
    if (seen.has(e.uuid)) {
      excluded.duplicate_events++;
      continue;
    }
    seen.add(e.uuid);
    if (typeof p.run !== "string" || !RUN.test(p.run)) {
      data_quality.missing_run++;
      continue;
    }
    const key = JSON.stringify([e.distinct_id, p.release ?? null, p.run]);
    let run = runs.get(key);
    if (!run) runs.set(key, (run = { start: [], finish: [], play: [], export: [] }));
    run[kind].push({ time, action: p.action, build: build(p.app_build) });
  }

  const totals = { started: 0, finished: 0, played: 0, exported: 0, app_build: 0 };
  for (const run of runs.values()) {
    const first = run.start.reduce((t, r) => Math.min(t, r.time), Infinity);
    const after = rows => rows.filter(r => r.time >= first);
    const finishes = after(run.finish), plays = after(run.play), exports = after(run.export);
    data_quality.orphan_finishes += run.finish.length - finishes.length;
    data_quality.orphan_play += run.play.length - plays.length;
    data_quality.unmatched_exports += run.export.length - exports.length;
    if (!run.start.length) continue;

    totals.started++;
    if (run.start.length > 1) data_quality.repeated_starts++;
    // Two endings for one take overlap, whether redelivered or contradictory: neither counts.
    if (finishes.length > 1) {
      data_quality.duplicate_finishes++;
      if (new Set(finishes.map(r => r.action)).size > 1) data_quality.conflicting_finishes++;
    } else if (finishes.length) totals.finished++;
    if (plays.some(r => r.action === "started")) totals.played++;
    if (exports.length) totals.exported++;
    const builds = new Set([...run.start, ...finishes, ...plays, ...exports].map(r => r.build).filter(Boolean));
    if (!builds.size) data_quality.missing_app_build++;
    else if (builds.size > 1) data_quality.conflicting_app_build++;
    else totals.app_build++;
  }

  return {
    events: { accepted: seen.size, ...excluded },
    runs: totals,
    coverage: {
      finished: share(totals.finished, totals.started),
      played: share(totals.played, totals.started),
      exported: share(totals.exported, totals.started),
      app_build: share(totals.app_build, totals.started),
    },
    data_quality,
    method: {
      unit: "run",
      key: "visit + release + run",
      matched: "start timestamped at or before the row",
      finished: "exactly one matched ending",
      played: "a matched playback start",
      coverage: "share of started runs, three decimals",
    },
  };
}
