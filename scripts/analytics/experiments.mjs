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

const nonEmpty = (v) => typeof v === "string" && v.trim().length > 0;
const bounded = (v, max) => (Number.isInteger(v) && v >= 0 && v <= max ? v : undefined);
const round = (x) => Math.round(x * 10000) / 10000;
const rate = (k, n) => (n ? round(k / n) : null);

function summarize(values) {
  if (!values.length) return { count: 0, p50: null, p95: null };
  const sorted = [...values].sort((a, b) => a - b);
  const at = (q) => sorted[Math.max(0, Math.ceil(q * sorted.length) - 1)];
  return { count: sorted.length, p50: at(0.5), p95: at(0.95) };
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

// Keep a run's start and block reports that match its tool and surface and
// arrive after its start. Other playback actions are transport controls.
function playbackFor(list = [], start, excluded) {
  const kept = [];
  for (const play of list) {
    if (
      (play.tool !== undefined && play.tool !== (start.tool ?? "voice")) ||
      (start.surface && play.surface && play.surface !== start.surface)
    ) excluded.conflicting_playback++;
    else if (play.time < start.time) excluded.out_of_order_playback++;
    else kept.push(play);
  }
  const pick = (action) => kept.filter((p) => p.action === action).sort((a, b) => a.time - b.time);
  return { starts: pick("started"), blocks: pick("blocked") };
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

  const seen = new Set();
  const visits = new Map();
  const assignedKeys = new Set();
  const endsByKey = new Map();
  const finishVariantsByVisit = new Map();
  const playbackByKey = new Map();
  const invalidPlayback = new Map();

  for (const e of Array.isArray(events) ? events : []) {
    if (e?.event === "td_playback") {
      // Playback without a visit and run cannot join an assigned run.
      const p = e.properties;
      if (!p || typeof p !== "object" || Array.isArray(p) || !nonEmpty(e.distinct_id) || !nonEmpty(p.run)) continue;
      const key = `${e.distinct_id}\u0000${p.run}`;
      const time = typeof e.timestamp === "string" ? Date.parse(e.timestamp) : NaN;
      if (
        !nonEmpty(e.uuid) ||
        !Number.isFinite(time) ||
        !PLAYBACK.has(p.action) ||
        (p.distinct_id !== undefined && p.distinct_id !== e.distinct_id) ||
        (p.surface !== undefined && !SURFACES.has(p.surface))
      ) {
        invalidPlayback.set(key, (invalidPlayback.get(key) || 0) + 1);
        continue;
      }
      if (seen.has(e.uuid)) {
        excluded.duplicate_events++;
        continue;
      }
      seen.add(e.uuid);
      let list = playbackByKey.get(key);
      if (!list) playbackByKey.set(key, (list = []));
      list.push({
        time,
        action: p.action,
        tool: typeof p.tool === "string" ? p.tool : undefined,
        surface: p.surface,
        player: PLAYER_SET.has(p.player) ? p.player : "unknown",
        ms: bounded(p.ms, MAX_MS),
      });
      continue;
    }
    if (e?.event !== "td_run_started" && e?.event !== "td_run_finished") continue;
    const p = e.properties;
    const visit = e.distinct_id;
    const time = typeof e.timestamp === "string" ? Date.parse(e.timestamp) : NaN;
    if (
      !p ||
      typeof p !== "object" ||
      Array.isArray(p) ||
      !nonEmpty(e.uuid) ||
      !nonEmpty(visit) ||
      !nonEmpty(p.run) ||
      (p.distinct_id !== undefined && p.distinct_id !== visit) ||
      !Number.isFinite(time) ||
      (p.surface !== undefined && !SURFACES.has(p.surface)) ||
      (e.event === "td_run_started"
        ? p.action !== undefined && !STARTS.has(p.action)
        : !ENDING_SET.has(p.action))
    ) {
      excluded.invalid++;
      continue;
    }

    if (seen.has(e.uuid)) {
      excluded.duplicate_events++;
      continue;
    }
    seen.add(e.uuid);

    const key = `${visit}\u0000${p.run}`;
    if (e.event === "td_run_started") {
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
      if (!v) visits.set(visit, (v = { variants: new Set(), runs: new Map() }));
      v.variants.add(p.variant);
      let r = v.runs.get(p.run);
      if (!r) v.runs.set(p.run, (r = { key, starts: [] }));
      r.starts.push({
        time,
        variant: p.variant,
        tool: typeof p.tool === "string" ? p.tool : undefined,
        surface: p.surface,
        fallback: p.fallback === true,
      });
      assignedKeys.add(key);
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
      let list = endsByKey.get(key);
      if (!list) endsByKey.set(key, (list = []));
      list.push({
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

  for (const [key, list] of endsByKey) {
    if (assignedKeys.has(key)) continue;
    for (const end of list) {
      if (end.experiment === EXPERIMENT) excluded.orphan_endings++;
    }
  }
  for (const [key, n] of invalidPlayback) {
    if (assignedKeys.has(key)) excluded.invalid_playback += n;
  }

  const arms = {
    control: emptyArm(),
    treatment: emptyArm(),
  };

  for (const [visit, v] of visits) {
    const seenVariants = new Set(v.variants);
    const finishVariants = finishVariantsByVisit.get(visit);
    if (finishVariants) {
      for (const variant of finishVariants) seenVariants.add(variant);
    }
    if (seenVariants.size > 1) {
      excluded.crossover_visits++;
      excluded.crossover_runs += v.runs.size;
      continue;
    }

    const [variant] = seenVariants;
    const arm = arms[variant];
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
      if (run.starts.length > 1) {
        excluded.ambiguous_runs++;
        continue;
      }
      const start = run.starts[0];
      const ends = endsByKey.get(run.key) || [];
      const hasConflict = ends.some(
        (end) =>
          (end.tool !== undefined && end.tool !== (start.tool ?? "voice")) ||
          (start.surface && end.surface && end.surface !== start.surface),
      );
      if (hasConflict) {
        excluded.conflicting_events++;
        continue;
      }

      includedRuns++;
      arm.runs++;

      const inOrder = ends.filter((end) => end.time >= start.time);
      excluded.out_of_order_endings += ends.length - inOrder.length;
      if (inOrder.length > 1) arm.duplicate_endings++;

      let outcome = "missing";
      if (!inOrder.length) {
        arm.missing++;
        arm.outcomes.missing++;
        visitMissing = true;
        if (start.fallback) {
          arm.fallback++;
          visitFallback = true;
        }
      } else {
        const usedFallback = start.fallback || inOrder.some((end) => end.fallback);
        if (usedFallback) {
          arm.fallback++;
          visitFallback = true;
        }

        const actions = new Set(inOrder.map((end) => end.action));
        if (actions.size > 1) {
          arm.outcomes.conflicting++;
          outcome = "conflicting";
        } else {
          const ending = inOrder.reduce((a, b) => (b.time < a.time ? b : a));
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

      const { starts, blocks } = playbackFor(playbackByKey.get(run.key), start, excluded);
      const playback = arm.playback;
      if (starts.length) {
        const [first] = starts;
        playback.started++;
        playback.players[first.player]++;
        visitStarted = true;
        if (starts.length > 1) playback.repeated_starts++;
        if (first.ms === undefined) playback.startup_unknown++;
        else arm._startup_ms.push(first.ms);
      }
      if (blocks.length) {
        playback.blocked++;
        if (!starts.length) {
          playback.blocked_without_start++;
          visitBlocked = true;
        } else if (starts.at(-1).time > blocks.at(-1).time) playback.recovered++;
      }
      if (outcome === "ready") {
        const state = starts.length ? "started" : blocks.length ? "blocked" : "missing";
        playback.ready[state]++;
        if (state === "missing") visitPlaybackMissing = true;
      } else if (starts.length) playback.started_without_ready++;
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
