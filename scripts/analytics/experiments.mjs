// Offline intent-to-treat aggregate for the voice_startup experiment from
// exported PostHog rows: { uuid, event, timestamp, distinct_id, properties }.
// Assignment comes from td_run_started; outcomes join from td_run_finished by
// (visit, run). Visits seen in both arms (crossovers) are excluded. Playback
// joins td_playback by the same (visit, run) and stays separate from the run
// ending: a ready take may still be blocked or never observed playing, and a
// streamed take may start before its ending. Startup is the first reported
// start per run. Rates divide by assigned runs or visits. Output holds
// aggregate counts, rates and latency quantiles only: never identifiers, raw
// strings or winner claims.
import { eventSchema } from "../../src/worker/observability.js";
import { eventTime, qselect, DEDUPED_UUIDS } from "./journeys.mjs";

export const EXPERIMENT = "voice_startup";
export const VARIANTS = Object.freeze(["control", "treatment"]);

const VARIANT_SET = new Set(VARIANTS);
const SURFACES = new Set(eventSchema.options.surface);
const STARTS = new Set(eventSchema.actions.run_started);
const ENDINGS = eventSchema.actions.run_finished;
const ENDING_SET = new Set(ENDINGS);
const FAILURES = new Set(["failed", "timeout", "blocked"]);
const SUCCESSES = new Set(["ready", "step_complete"]);
const PLAYBACK = new Set(eventSchema.actions.playback);
const PLAYERS = eventSchema.options.player;
const PLAYER_SET = new Set(PLAYERS);
const MAX_MS = eventSchema.numeric.ms;
const MAX_FIRST_MS = eventSchema.numeric.first_ms;

const nonEmpty = (v) =>
  typeof v === "string" && v.length > 0 && (v.charCodeAt(0) > 32 || v.trim().length > 0);
const bounded = (v, max) => (Number.isInteger(v) && v >= 0 && v <= max ? v : undefined);
const round = (x) => Math.round(x * 10000) / 10000;
const rate = (k, n) => (n ? round(k / n) : null);

function summarize(values) {
  const len = values.length;
  if (!len) return { count: 0, p50: null, p95: null };
  if (len === 1) return { count: 1, p50: values[0], p95: values[0] };
  const k50 = Math.ceil(0.5 * len) - 1;
  const k95 = Math.ceil(0.95 * len) - 1;
  const p50 = qselect(values, k50, 0, len - 1);
  const p95 = k95 === k50 ? p50 : qselect(values, k95, k50 + 1, len - 1);
  return { count: len, p50, p95 };
}

function emptyArm() {
  return {
    visits: 0,
    runs: 0,
    finished: 0,
    missing: 0,
    fallback: 0,
    duplicate_endings: 0,
    outcomes: {
      ...Object.fromEntries(ENDINGS.map((k) => [k, 0])),
      missing: 0,
      conflicting: 0,
    },
    playback: {
      started: 0,
      blocked: 0,
      blocked_without_start: 0,
      recovered: 0,
      repeated_starts: 0,
      started_without_ready: 0,
      startup_unknown: 0,
      players: Object.fromEntries([...PLAYERS, "unknown"].map((k) => [k, 0])),
      ready: { started: 0, blocked: 0, missing: 0 },
    },
    visit_counts: {
      finished: 0,
      ready: 0,
      failed: 0,
      missing: 0,
      fallback: 0,
      playback_started: 0,
      playback_blocked: 0,
      playback_missing: 0,
    },
    _first_ms: [],
    _ms: [],
    _startup_ms: [],
  };
}

function finalizeArm(arm) {
  const { _first_ms, _ms, _startup_ms, ...rest } = arm;
  return {
    ...rest,
    playback: { ...arm.playback, startup_ms: summarize(_startup_ms) },
    rates: {
      ready: rate(arm.outcomes.ready, arm.runs),
      missing: rate(arm.missing, arm.runs),
      fallback: rate(arm.fallback, arm.runs),
      visit_ready: rate(arm.visit_counts.ready, arm.visits),
      visit_missing: rate(arm.visit_counts.missing, arm.visits),
      visit_fallback: rate(arm.visit_counts.fallback, arm.visits),
      playback_started: rate(arm.playback.started, arm.runs),
      playback_blocked: rate(arm.playback.blocked_without_start, arm.runs),
      ready_without_playback: rate(arm.playback.ready.missing, arm.runs),
      visit_playback_started: rate(arm.visit_counts.playback_started, arm.visits),
    },
    first_ms: summarize(_first_ms),
    ms: summarize(_ms),
  };
}

function pushRunSlot(map, runId, visit, item) {
  let slot = map.get(runId);
  if (!slot) {
    map.set(runId, { visit, first: item, more: null, next: null });
    return;
  }
  let cur = slot;
  while (cur.visit !== visit) {
    if (!cur.next) {
      cur.next = { visit, first: item, more: null, next: null };
      return;
    }
    cur = cur.next;
  }
  if (!cur.more) cur.more = [item];
  else cur.more.push(item);
}

function findRunSlot(map, runId, visit) {
  let cur = map.get(runId);
  while (cur && cur.visit !== visit) cur = cur.next;
  return cur;
}

/**
 * Aggregate voice_startup control and treatment arms using intent-to-treat
 * attribution from td_run_started visits and td_run_finished outcomes.
 *
 * @param {Array<{uuid:string, event:string, timestamp:string, distinct_id:string, properties:object}>} events
 */
export function experiments(events) {
  const excluded = {
    invalid: 0,
    duplicate_events: 0,
    unassigned: 0,
    other_experiment: 0,
    crossover_visits: 0,
    crossover_runs: 0,
    orphan_endings: 0,
    ambiguous_runs: 0,
    conflicting_events: 0,
    out_of_order_endings: 0,
    invalid_playback: 0,
    conflicting_playback: 0,
    out_of_order_playback: 0,
  };

  const listIn = Array.isArray(events) ? events : [];
  const deduped = listIn[DEDUPED_UUIDS] === true;
  const seen = deduped ? null : new Set();
  const visits = new Map();
  const endsByRun = new Map();
  const finishVariantsByVisit = new Map();
  const playbackByRun = new Map();
  const invalidPlayback = new Map();

  for (let idx = 0; idx < listIn.length; idx++) {
    const e = listIn[idx];
    const ev = e?.event;
    if (ev === "td_playback") {
      // Playback without a visit and run cannot join an assigned run.
      const p = e.properties;
      const visit = e.distinct_id;
      if (!p || typeof p !== "object" || Array.isArray(p) || !nonEmpty(visit) || !nonEmpty(p.run)) continue;
      const runId = p.run;
      let time = NaN;
      if (
        !PLAYBACK.has(p.action) ||
        !nonEmpty(e.uuid) ||
        (p.distinct_id !== undefined && p.distinct_id !== visit) ||
        (p.surface !== undefined && !SURFACES.has(p.surface)) ||
        typeof e.timestamp !== "string" ||
        !Number.isFinite((time = eventTime(e)))
      ) {
        const key = `${visit}\u0000${runId}`;
        invalidPlayback.set(key, (invalidPlayback.get(key) || 0) + 1);
        continue;
      }
      if (seen) {
        if (seen.has(e.uuid)) {
          excluded.duplicate_events++;
          continue;
        }
        seen.add(e.uuid);
      }
      pushRunSlot(playbackByRun, runId, visit, {
        time,
        action: p.action,
        tool: typeof p.tool === "string" ? p.tool : undefined,
        surface: p.surface,
        player: PLAYER_SET.has(p.player) ? p.player : "unknown",
        ms: bounded(p.ms, MAX_MS),
      });
      continue;
    }
    if (ev !== "td_run_started" && ev !== "td_run_finished") continue;
    const p = e.properties;
    const visit = e.distinct_id;
    const isStart = ev === "td_run_started";
    let time = NaN;
    if (
      !p ||
      typeof p !== "object" ||
      Array.isArray(p) ||
      !nonEmpty(e.uuid) ||
      !nonEmpty(visit) ||
      !nonEmpty(p.run) ||
      (p.distinct_id !== undefined && p.distinct_id !== visit) ||
      (p.surface !== undefined && !SURFACES.has(p.surface)) ||
      (isStart ? p.action !== undefined && !STARTS.has(p.action) : !ENDING_SET.has(p.action)) ||
      typeof e.timestamp !== "string" ||
      !Number.isFinite((time = eventTime(e)))
    ) {
      excluded.invalid++;
      continue;
    }

    if (seen) {
      if (seen.has(e.uuid)) {
        excluded.duplicate_events++;
        continue;
      }
      seen.add(e.uuid);
    }

    const runId = p.run;
    if (isStart) {
      if (p.experiment === undefined) {
        if (p.variant !== undefined) excluded.invalid++;
        else excluded.unassigned++;
        continue;
      }
      if (p.experiment !== EXPERIMENT) {
        excluded.other_experiment++;
        continue;
      }
      if (!VARIANT_SET.has(p.variant) || (p.tool !== undefined && p.tool !== "voice")) {
        excluded.invalid++;
        continue;
      }

      let v = visits.get(visit);
      if (!v) visits.set(visit, (v = { variant: p.variant, crossover: false, runs: new Map() }));
      else if (v.variant !== p.variant) v.crossover = true;
      let r = v.runs.get(runId);
      if (!r) {
        v.runs.set(runId, {
          runId,
          ambiguous: false,
          time,
          tool: typeof p.tool === "string" ? p.tool : undefined,
          surface: p.surface,
          fallback: p.fallback === true,
        });
      } else {
        r.ambiguous = true;
      }
    } else {
      if (p.experiment !== undefined && p.experiment !== EXPERIMENT) {
        excluded.other_experiment++;
        continue;
      }
      if (
        (p.experiment === EXPERIMENT && p.variant !== undefined && !VARIANT_SET.has(p.variant)) ||
        (p.experiment === undefined && p.variant !== undefined)
      ) {
        excluded.invalid++;
        continue;
      }
      if (p.experiment === EXPERIMENT && VARIANT_SET.has(p.variant)) {
        let fv = finishVariantsByVisit.get(visit);
        if (!fv) finishVariantsByVisit.set(visit, (fv = new Set()));
        fv.add(p.variant);
      }
      pushRunSlot(endsByRun, runId, visit, {
        time,
        action: p.action,
        experiment: p.experiment,
        variant: p.variant,
        tool: typeof p.tool === "string" ? p.tool : undefined,
        surface: p.surface,
        fallback: p.fallback === true,
        first_ms: bounded(p.first_ms, MAX_FIRST_MS),
        ms: bounded(p.ms, MAX_MS),
      });
    }
  }

  for (const [runId, head] of endsByRun) {
    for (let slot = head; slot; slot = slot.next) {
      const v = visits.get(slot.visit);
      if (v && v.runs.has(runId)) continue;
      if (slot.first.experiment === EXPERIMENT) excluded.orphan_endings++;
      const more = slot.more;
      if (more) {
        for (let i = 0; i < more.length; i++) {
          if (more[i].experiment === EXPERIMENT) excluded.orphan_endings++;
        }
      }
    }
  }
  if (invalidPlayback.size) {
    for (const [key, n] of invalidPlayback) {
      const sep = key.indexOf("\u0000");
      const v = visits.get(key.slice(0, sep));
      if (v && v.runs.has(key.slice(sep + 1))) excluded.invalid_playback += n;
    }
  }

  const arms = {
    control: emptyArm(),
    treatment: emptyArm(),
  };

  for (const [visit, v] of visits) {
    let crossover = v.crossover;
    if (!crossover) {
      const finishVariants = finishVariantsByVisit.get(visit);
      if (finishVariants) {
        for (const variant of finishVariants) {
          if (variant !== v.variant) { crossover = true; break; }
        }
      }
    }
    if (crossover) {
      excluded.crossover_visits++;
      excluded.crossover_runs += v.runs.size;
      continue;
    }

    const arm = arms[v.variant];
    let includedRuns = 0;
    let visitFinished = false;
    let visitReady = false;
    let visitFailed = false;
    let visitMissing = false;
    let visitFallback = false;
    let visitStarted = false;
    let visitBlocked = false;
    let visitPlaybackMissing = false;

    for (const run of v.runs.values()) {
      if (run.ambiguous) {
        excluded.ambiguous_runs++;
        continue;
      }
      const startTool = run.tool ?? "voice";
      const startSurface = run.surface;
      const startTime = run.time;
      const endSlot = findRunSlot(endsByRun, run.runId, visit);
      let hasConflict = false;
      let totalEnds = 0;
      let inOrderCount = 0;
      let usedFallback = run.fallback;
      let firstAct = null;
      let actConflict = false;
      let earliestEnd = null;
      if (endSlot) {
        const checkEnd = (end) => {
          if (
            (end.tool !== undefined && end.tool !== startTool) ||
            (startSurface && end.surface && end.surface !== startSurface)
          ) {
            hasConflict = true;
            return false;
          }
          if (end.time >= startTime) {
            inOrderCount++;
            if (end.fallback) usedFallback = true;
            if (firstAct === null) firstAct = end.action;
            else if (end.action !== firstAct) actConflict = true;
            if (!earliestEnd || end.time < earliestEnd.time) earliestEnd = end;
          }
          return true;
        };
        totalEnds = 1;
        if (checkEnd(endSlot.first) && endSlot.more) {
          const more = endSlot.more;
          totalEnds += more.length;
          for (let i = 0; i < more.length; i++) {
            if (!checkEnd(more[i])) break;
          }
        }
      }
      if (hasConflict) {
        excluded.conflicting_events++;
        continue;
      }

      includedRuns++;
      arm.runs++;

      if (totalEnds) {
        excluded.out_of_order_endings += totalEnds - inOrderCount;
      }
      if (inOrderCount > 1) arm.duplicate_endings++;

      let outcome = "missing";
      if (!inOrderCount) {
        arm.missing++;
        arm.outcomes.missing++;
        visitMissing = true;
        if (run.fallback) {
          arm.fallback++;
          visitFallback = true;
        }
      } else {
        if (usedFallback) {
          arm.fallback++;
          visitFallback = true;
        }
        if (actConflict) {
          arm.outcomes.conflicting++;
          outcome = "conflicting";
        } else {
          const ending = earliestEnd;
          outcome = ending.action;
          arm.finished++;
          arm.outcomes[ending.action]++;
          visitFinished = true;
          if (ending.action === "ready") visitReady = true;
          if (FAILURES.has(ending.action)) visitFailed = true;
          if (SUCCESSES.has(ending.action)) {
            if (ending.first_ms !== undefined) arm._first_ms.push(ending.first_ms);
            if (ending.ms !== undefined) arm._ms.push(ending.ms);
          }
        }
      }

      const pbSlot = findRunSlot(playbackByRun, run.runId, visit);
      let startCount = 0, firstStart = null, lastStartTime = -Infinity;
      let blockCount = 0, lastBlockTime = -Infinity;
      if (pbSlot) {
        const visitPlay = (play) => {
          if (
            (play.tool !== undefined && play.tool !== startTool) ||
            (startSurface && play.surface && play.surface !== startSurface)
          ) {
            excluded.conflicting_playback++;
          } else if (play.time < startTime) {
            excluded.out_of_order_playback++;
          } else if (play.action === "started") {
            startCount++;
            if (!firstStart || play.time < firstStart.time) firstStart = play;
            if (play.time > lastStartTime) lastStartTime = play.time;
          } else if (play.action === "blocked") {
            blockCount++;
            if (play.time > lastBlockTime) lastBlockTime = play.time;
          }
        };
        visitPlay(pbSlot.first);
        if (pbSlot.more) {
          const more = pbSlot.more;
          for (let i = 0; i < more.length; i++) visitPlay(more[i]);
        }
      }

      const playback = arm.playback;
      if (startCount) {
        playback.started++;
        playback.players[firstStart.player]++;
        visitStarted = true;
        if (startCount > 1) playback.repeated_starts++;
        if (firstStart.ms === undefined) playback.startup_unknown++;
        else arm._startup_ms.push(firstStart.ms);
      }
      if (blockCount) {
        playback.blocked++;
        if (!startCount) {
          playback.blocked_without_start++;
          visitBlocked = true;
        } else if (lastStartTime > lastBlockTime) playback.recovered++;
      }
      if (outcome === "ready") {
        const state = startCount ? "started" : blockCount ? "blocked" : "missing";
        playback.ready[state]++;
        if (state === "missing") visitPlaybackMissing = true;
      } else if (startCount) playback.started_without_ready++;
    }

    if (includedRuns > 0) {
      arm.visits++;
      if (visitFinished) arm.visit_counts.finished++;
      if (visitReady) arm.visit_counts.ready++;
      if (visitFailed) arm.visit_counts.failed++;
      if (visitMissing) arm.visit_counts.missing++;
      if (visitFallback) arm.visit_counts.fallback++;
      if (visitStarted) arm.visit_counts.playback_started++;
      if (visitBlocked) arm.visit_counts.playback_blocked++;
      if (visitPlaybackMissing) arm.visit_counts.playback_missing++;
    }
  }

  return {
    experiment: EXPERIMENT,
    analysis: "intent_to_treat",
    variants: {
      control: finalizeArm(arms.control),
      treatment: finalizeArm(arms.treatment),
    },
    excluded,
  };
}
