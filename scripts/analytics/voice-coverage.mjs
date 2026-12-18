// Offline coverage of Voice telemetry from normalized agent-report events. Reads only the
// array it is given. A run is visit + release + run, as in docs/voice-verification.md.
// A finish, playback or export row counts toward its run only when that run has a start
// timestamped at or before it; otherwise it lands in a data-quality counter. Row counters
// (missing_run, orphan_play, orphan_finishes, unmatched_exports) never share a row. Run
// counters describe started runs only. app_build is the build-time panel version; "unknown"
// or a malformed value counts as missing. Output holds counts and fixed labels only: no
// visit, run or event ids, builds, timestamps or free text.
import { eventSchema } from "../../src/worker/observability.js";
import { eventTime, DEDUPED_UUIDS } from "./journeys.mjs";

const RUN = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const BUILD = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/;
const KINDS = { td_run_started: "start", td_run_finished: "finish", td_playback: "play", td_export: "export" };
const ACTIONS = Object.fromEntries(Object.keys(KINDS).map(e => [e, new Set(eventSchema.actions[e.slice(3)])]));

const isRun = v => typeof v === "string" && v.length === 36 && RUN.test(v);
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
  const deduped = events[DEDUPED_UUIDS] === true;
  const seen = deduped ? null : new Set();
  let acceptedCount = 0;
  const runsById = new Map();
  const runList = [];
  let lastValidBuild = null;

  for (let idx = 0; idx < events.length; idx++) {
    const e = events[idx];
    const ev = e?.event;
    const kind = KINDS[ev];
    if (!kind) continue;
    const p = e.properties;
    if (!p || typeof p !== "object" || p.tool !== "voice") continue;
    const eid = e.uuid;
    const did = e.distinct_id;
    let time = NaN;
    if (typeof eid !== "string" || !eid || typeof did !== "string" || !did ||
        !ACTIONS[ev].has(p.action) || typeof e.timestamp !== "string" ||
        !Number.isFinite((time = eventTime(e)))) {
      excluded.invalid++;
      continue;
    }
    // The same uuid delivered twice is one event.
    if (seen) {
      if (seen.has(eid)) {
        excluded.duplicate_events++;
        continue;
      }
      seen.add(eid);
    }
    acceptedCount++;
    const runId = p.run;
    const rel = p.release ?? null;
    let run = runsById.get(runId);
    if (!run) {
      if (!isRun(runId)) {
        data_quality.missing_run++;
        continue;
      }
      run = { visit: did, release: rel, start: [], finish: [], play: [], export: [], next: null };
      runsById.set(runId, run);
      runList.push(run);
    } else {
      let cur = run;
      while (cur.visit !== did || cur.release !== rel) {
        if (!cur.next) {
          cur.next = { visit: did, release: rel, start: [], finish: [], play: [], export: [], next: null };
          runList.push(cur.next);
          cur = cur.next;
          break;
        }
        cur = cur.next;
      }
      run = cur;
    }
    let b = p.app_build;
    if (b === lastValidBuild && b !== null) {
      // cache hit
    } else {
      b = build(b);
      if (b !== null) lastValidBuild = b;
    }
    run[kind].push({ time, action: p.action, build: b });
  }

  const totals = { started: 0, finished: 0, played: 0, exported: 0, app_build: 0 };
  for (let i = 0; i < runList.length; i++) {
    const run = runList[i];
    const starts = run.start;
    const startLen = starts.length;
    if (!startLen) {
      data_quality.orphan_finishes += run.finish.length;
      data_quality.orphan_play += run.play.length;
      data_quality.unmatched_exports += run.export.length;
      continue;
    }
    let first = starts[0].time;
    let seenBuild = starts[0].build;
    let buildConflict = false;
    for (let j = 1; j < startLen; j++) {
      const r = starts[j];
      if (r.time < first) first = r.time;
      if (r.build !== null) {
        if (seenBuild === null) seenBuild = r.build;
        else if (seenBuild !== r.build) buildConflict = true;
      }
    }

    let finishCount = 0, firstFinAct = null, finConflict = false;
    const fin = run.finish;
    for (let j = 0; j < fin.length; j++) {
      const r = fin[j];
      if (r.time >= first) {
        finishCount++;
        if (firstFinAct === null) firstFinAct = r.action;
        else if (r.action !== firstFinAct) finConflict = true;
        if (r.build !== null) {
          if (seenBuild === null) seenBuild = r.build;
          else if (seenBuild !== r.build) buildConflict = true;
        }
      }
    }
    data_quality.orphan_finishes += fin.length - finishCount;

    let playCount = 0, hasStartedPlay = false;
    const pl = run.play;
    for (let j = 0; j < pl.length; j++) {
      const r = pl[j];
      if (r.time >= first) {
        playCount++;
        if (r.action === "started") hasStartedPlay = true;
        if (r.build !== null) {
          if (seenBuild === null) seenBuild = r.build;
          else if (seenBuild !== r.build) buildConflict = true;
        }
      }
    }
    data_quality.orphan_play += pl.length - playCount;

    let exportCount = 0;
    const ex = run.export;
    for (let j = 0; j < ex.length; j++) {
      const r = ex[j];
      if (r.time >= first) {
        exportCount++;
        if (r.build !== null) {
          if (seenBuild === null) seenBuild = r.build;
          else if (seenBuild !== r.build) buildConflict = true;
        }
      }
    }
    data_quality.unmatched_exports += ex.length - exportCount;

    totals.started++;
    if (startLen > 1) data_quality.repeated_starts++;
    // Two endings for one take overlap, whether redelivered or contradictory: neither counts.
    if (finishCount > 1) {
      data_quality.duplicate_finishes++;
      if (finConflict) data_quality.conflicting_finishes++;
    } else if (finishCount) totals.finished++;
    if (hasStartedPlay) totals.played++;
    if (exportCount) totals.exported++;
    if (seenBuild === null) data_quality.missing_app_build++;
    else if (buildConflict) data_quality.conflicting_app_build++;
    else totals.app_build++;
  }

  return {
    events: { accepted: acceptedCount, ...excluded },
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
