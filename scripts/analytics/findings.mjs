// Turn what agent-report already computes into shared finding records (scripts/loop/contracts.mjs).
// Offline: reads only the aggregates and event arrays it is given. Records hold fixed labels and
// numbers only. Prose for people lives under the ADVICE symbol, which JSON never serializes.
// The finding shape, directions and severity rule are documented in docs/agent-loop.md.
import { createHash } from "node:crypto";
import { TOOLS_CATALOG } from "../../src/worker/catalog.js";
import { validateFinding, COHORT_KEYS, LABEL, SEVERITIES, VERSION } from "../loop/contracts.mjs";
import { eventTime, journeys } from "./journeys.mjs";
import { scoreRuns } from "./runs.mjs";
import { quality } from "./quality.mjs";
import { gaps } from "./gaps.mjs";
import { handoffs } from "./handoffs.mjs";
import { performanceReport } from "./performance.mjs";
import { voiceSummary } from "./voice.mjs";

// Evidence thresholds. MIN_RUNS and MIN_COUNT match the regression screen's defaults.
export const MIN_RUNS = 30;
export const MIN_COUNT = 3;
// Two-sided 99% for the secondary comparisons (feedback, checks, hand-offs, journeys, experiment
// arms, ChatGPT playback). The regression screen keeps its own Bonferroni-corrected bound.
export const Z = 2.576;
// Severity cut-offs on the conservative bound of a rate move (absolute, as a share).
export const HIGH_BOUND = 0.05;
export const MEDIUM_BOUND = 0.01;
// Latency moves have no confidence bound, so they are at most medium.
export const LATENCY_MIN_MS = 200;
export const LATENCY_RISE = 1.25;
export const LATENCY_MEDIUM = 1.5;
export const LATENCY_FIELDS = Object.freeze(["ms", "first_ms", "load_ms"]);
// Discovery misses are counts with no denominator: a category regresses only once it has at least this
// many misses now and at least doubled. Below it a doubling is noise (1 to 3 on a clean audit control).
export const DISCOVERY_MIN_REGRESSED = 5;
// How many findings of one source become `next` lines, matching the report's earlier caps.
const NEXT_CAPS = { regressions: 5, demand: 3 };
const NEXT_MAX = 12;
const EXPERIMENT_RATES = Object.freeze([
  ["failed_rate", a => a.outcomes.failed], ["timeout_rate", a => a.outcomes.timeout],
  ["blocked_rate", a => a.outcomes.blocked], ["missing_rate", a => a.missing],
  ["fallback_rate", a => a.fallback], ["playback_blocked_rate", a => a.playback.blocked_without_start],
]);

export const ADVICE = Symbol("td_finding_advice");
export const SEVERITY_RANK = Object.freeze({ low: 1, medium: 2, high: 3 });

const TOOL_PATH = new Map(TOOLS_CATALOG.filter(t => typeof t.path === "string").map(t => [t.id, t.path]));
const METHOD_TOOL = new Map(TOOLS_CATALOG.filter(t => t.mcpToolName).map(t => [t.mcpToolName, t.id]));
const round = x => Math.round(x * 10000) / 10000 || 0;
const count = v => (Number.isInteger(v) && v > 0 ? v : 0);

// Stable across runs: the same metric and cohort always give the same id.
export function findingId(metric, cohort) {
  const keys = Object.keys(cohort).sort();
  const canon = JSON.stringify([metric, keys.map(k => [k, cohort[k]])]);
  const head = metric.toLowerCase().replace(/[^a-z0-9_.:-]/g, "-").slice(0, 48);
  return head + "-" + createHash("sha256").update(canon).digest("hex").slice(0, 12);
}

// First and last accepted event time, or null when there are none.
export function windowOf(events) {
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < (events?.length ?? 0); i++) {
    const t = eventTime(events[i]);
    if (!Number.isFinite(t)) continue;
    if (t < lo) lo = t;
    if (t > hi) hi = t;
  }
  return Number.isFinite(lo) ? { from: new Date(lo).toISOString(), to: new Date(hi).toISOString() } : null;
}

function wilson(k, n) {
  const p = k / n, z2 = Z * Z;
  const den = 1 + z2 / n;
  const mid = (p + z2 / (2 * n)) / den;
  const half = (Z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / den;
  return [Math.max(0, mid - half), Math.min(1, mid + half)];
}

// Newcombe (hybrid Wilson) two-sided interval for p1 - p0.
export function rateChange(k1, n1, k0, n0) {
  const p1 = k1 / n1, p0 = k0 / n0;
  const [l1, u1] = wilson(k1, n1), [l0, u0] = wilson(k0, n0);
  return {
    lower: p1 - p0 - Math.sqrt((p1 - l1) ** 2 + (u0 - p0) ** 2),
    upper: p1 - p0 + Math.sqrt((u1 - p1) ** 2 + (p0 - l0) ** 2),
  };
}

// Severity of a rate move from its conservative bound and its size. `bound` is the lower bound of
// a rise (or minus the upper bound of a fall), so it is above zero only when the move is real.
export function rateSeverity(bound, worse, better) {
  if (bound >= HIGH_BOUND) return "high";
  if (bound >= MEDIUM_BOUND || (better > 0 && worse >= 2 * better)) return "medium";
  return "low";
}

// Severity of a problem seen in the current window with nothing comparable to test against.
export const newSeverity = (k, rate) => (k >= 10 && rate >= 0.1 ? "medium" : "low");

function cohortOf(fields) {
  const cohort = {};
  for (const k of COHORT_KEYS) {
    const v = fields[k];
    if (typeof v === "string" && LABEL.test(v)) cohort[k] = v;
  }
  return cohort;
}

function reproOf(cohort) {
  const repro = {};
  const path = TOOL_PATH.get(cohort.tool);
  if (path) repro.url_path = path;
  if (cohort.host_app) repro.host_app = cohort.host_app;
  return Object.keys(repro).length ? repro : undefined;
}

function build(ctx, { source, metric, fields, current, baseline = null, lower = null, upper = null, n, severity, direction, advice }) {
  const cohort = cohortOf(fields);
  const f = {
    v: VERSION, id: findingId(metric, cohort), source, metric, cohort,
    current: current == null ? null : round(current),
    baseline: baseline == null ? null : round(baseline),
    lower: lower == null ? null : round(lower),
    upper: upper == null ? null : round(upper),
    n, severity, direction, window: ctx.window,
  };
  const repro = reproOf(cohort);
  if (repro) f.repro = repro;
  try { validateFinding(f); } catch { ctx.invalid++; return; }
  if (ctx.ids.has(f.id)) return;
  ctx.ids.add(f.id);
  if (advice) Object.defineProperty(f, ADVICE, { value: advice });
  ctx.out.push(f);
}

// A rate where higher is worse. With enough runs in both windows a move must clear the confidence
// bound. A problem that reaches `minNew` (when given) without a measurable move is still reported:
// `persistent` when the baseline had it too, otherwise `new`.
function rate(ctx, { k1, n1, k0, n0, minNew, advice, ...rest }) {
  k1 = count(k1); n1 = count(n1); k0 = count(k0); n0 = n0 == null ? null : count(n0);
  if (!n1 || k1 > n1 || (n0 && k0 > n0)) return;
  const current = k1 / n1;
  if (n0 != null && n1 >= MIN_RUNS && n0 >= MIN_RUNS) {
    const baseline = k0 / n0;
    const { lower, upper } = rateChange(k1, n1, k0, n0);
    if (lower > 0 && k1 >= MIN_COUNT)
      return build(ctx, { ...rest, current, baseline, lower, upper, n: n1, direction: "regressed",
        severity: rateSeverity(lower, current, baseline), advice: advice?.(round(current), round(baseline)) });
    if (upper < 0 && k0 >= MIN_COUNT)
      return build(ctx, { ...rest, current, baseline, lower, upper, n: n1, direction: "improved",
        severity: rateSeverity(-upper, baseline, current) });
    if (minNew != null && k1 >= minNew)
      build(ctx, { ...rest, current, baseline, lower, upper, n: n1, direction: k0 ? "persistent" : "new",
        severity: newSeverity(k1, current), advice: advice?.(round(current), round(baseline)) });
    return;
  }
  if (minNew != null && k1 >= minNew)
    build(ctx, { ...rest, current, baseline: n0 ? k0 / n0 : null, n: n1, direction: n0 && k0 ? "persistent" : "new",
      severity: newSeverity(k1, current), advice: advice?.(round(current), n0 ? round(k0 / n0) : null) });
}

function fromRegressions(ctx, regression) {
  const one = (r, concentrated) => {
    const fields = { ...r, tool: r.surface === "mcp" ? METHOD_TOOL.get(r.tool) ?? r.tool : r.tool };
    build(ctx, {
      source: "regressions", metric: r.kind + "_rate", fields,
      current: r.current.rate, baseline: r.baseline.rate, lower: r.lowerBound, n: r.current.runs,
      direction: "regressed",
      severity: concentrated ? "low" : rateSeverity(r.lowerBound, r.current.rate, r.baseline.rate),
      advice: concentrated
        ? `Watch ${r.tool} ${r.kind} runs on ${r.surface}. One temporary group accounts for most of the rise, so check that group's browser and release before reproducing.`
        : r.advice,
    });
  };
  for (const r of regression?.regressions ?? []) one(r, false);
  // Cohort slices (tool × host_app and so on) carry their dimensions under `cohort`.
  for (const r of regression?.cohorts?.regressions ?? []) one({ ...r, ...r.cohort }, false);
  for (const r of regression?.watch ?? []) if (r.reason === "concentrated_in_one_group") one(r, true);
}

const topStage = stages => Object.entries(stages ?? {}).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]?.[0] ?? "unknown";

function fromRuns(ctx, runs, before, compared) {
  const base = new Map((before?.rows ?? []).map(r => [r.tool + "|" + r.surface, r]));
  for (const r of runs.rows) {
    const b = base.get(r.tool + "|" + r.surface);
    // Runs that went hidden and never came back: on a card, the closest sign that the host
    // app or the system killed it. No other screen reads them, so they are compared here.
    if (r.hidden !== undefined) rate(ctx, {
      source: "runs", metric: "vanished_hidden_rate", fields: { tool: r.tool, surface: r.surface },
      k1: r.hidden, n1: r.starts, k0: b?.hidden, n0: b ? b.starts : null, minNew: MIN_COUNT,
      advice: () => `Check ${r.tool} on ${r.surface} for ${r.hidden} runs that went hidden and never finished, most at stage ${topStage(r.hidden_stages)}. Reproduce on the cohort's device with the model at that stage and watch memory before naming a cause.`,
    });
    // The regression screen owns unfinished runs whenever both windows are large enough to compare.
    if (compared && r.starts >= MIN_RUNS && (b?.starts ?? 0) >= MIN_RUNS) continue;
    rate(ctx, {
      source: "runs", metric: "unfinished_rate", fields: { tool: r.tool, surface: r.surface },
      k1: r.unknown, n1: r.starts, k0: b?.unknown, n0: b ? b.starts : null, minNew: MIN_COUNT,
      advice: () => `Check ${r.tool} on ${r.surface} for ${r.unknown} unmatched starts. Exclude cutoff effects, duplicate endings and delivery loss before reproducing interruption.`,
    });
  }
}

function fromQuality(ctx, results, before) {
  const fb = new Map((before?.feedback ?? []).map(r => [r.tool, r]));
  for (const r of results.feedback) {
    const b = fb.get(r.tool);
    rate(ctx, {
      source: "quality", metric: "unhelpful_rate", fields: { tool: r.tool },
      k1: r.unhelpful, n1: r.total, k0: b?.unhelpful, n0: before ? b?.total ?? 0 : null, minNew: MIN_COUNT,
      advice: () => `Reproduce ${r.tool} with synthetic inputs. Compare ${r.unhelpful} negative votes out of ${r.total} with output checks and export outcomes.`,
    });
  }
  if (!before) return;
  const checks = new Map(before.checks.map(r => [r.tool + "|" + r.check, r]));
  for (const r of results.checks) {
    const b = checks.get(r.tool + "|" + r.check);
    rate(ctx, {
      source: "quality", metric: "issue_rate." + r.check, fields: { tool: r.tool },
      k1: r.with_issues, n1: r.events, k0: b?.with_issues, n0: b?.events ?? 0,
      advice: (c, p) => `Reproduce ${r.tool} with synthetic inputs and run its ${r.check} check. ${r.with_issues} of ${r.events} checked results had issues, a share of ${c} against ${p} before.`,
    });
  }
}

// Unmet demand has no denominator, so it never carries a bound and stays low severity.
function fromDemand(ctx, demand, before) {
  const base = before ? new Map(before.comparison.map(r => [r.category, r.total])) : null;
  for (const r of demand.comparison) {
    if (r.total < MIN_COUNT) continue;
    const prior = base ? base.get(r.category) ?? 0 : null;
    const direction = !prior ? "new" : r.total >= DISCOVERY_MIN_REGRESSED && r.total >= 2 * prior ? "regressed" : "persistent";
    build(ctx, {
      source: "demand", metric: "discovery_miss." + r.category, fields: {}, current: r.total, baseline: prior,
      n: r.total, severity: "low", direction,
      advice: `Review ${r.category} discovery misses with synthetic queries across editions, including unsupported arguments and unavailable tools.`,
    });
  }
  if (base) for (const [category, prior] of base) {
    if (prior < MIN_COUNT || demand.comparison.some(r => r.category === category)) continue;
    build(ctx, { source: "demand", metric: "discovery_miss." + category, fields: {}, current: 0, baseline: prior,
      n: 0, severity: "low", direction: "gone" });
  }
}

function fromHandoffs(ctx, funnel, before) {
  if (!before) return;
  const base = new Map(before.by_client_tool.map(r => [r.client + "|" + r.tool, r]));
  for (const r of funnel.by_client_tool) {
    const b = base.get(r.client + "|" + r.tool);
    rate(ctx, {
      source: "handoffs", metric: "handoff_no_start_rate", fields: { client: r.client, tool: r.tool },
      k1: r.offered - r.run_started, n1: r.offered, k0: b ? b.offered - b.run_started : 0, n0: b?.offered ?? 0,
      advice: (c, p) => `Check the ${r.tool} hand-off in ${r.client}. The share of offered panels with no linked start rose to ${c} from ${p}. Verify consent, collector origin, call IDs and host delivery before treating it as abandonment.`,
    });
  }
}

function fromJourneys(ctx, activity, before) {
  if (!before) return;
  const linked = s => s.total - s.unlinked - s.ambiguous - s.cutoff;
  for (const key of ["searches", "rejections"]) {
    const now = activity[key], prior = before[key];
    rate(ctx, {
      source: "journeys", metric: (key === "searches" ? "search" : "rejection") + "_no_follow_up_rate",
      fields: { surface: "mcp" }, k1: now.no_follow_up, n1: linked(now), k0: prior.no_follow_up, n0: linked(prior),
      advice: (c, p) => key === "searches"
        ? `Review find_tool results with synthetic queries. The share of linked searches with no follow-up call rose to ${c} from ${p}.`
        : `Review rejected MCP arguments with synthetic calls. The share of linked rejections with no follow-up rose to ${c} from ${p}.`,
    });
  }
}

function fromPerformance(ctx, performance, before) {
  if (!before) return;
  const key = r => [r.tool, r.backend, r.warm, r.cache].join("|");
  const base = new Map(before.rows.map(r => [key(r), r]));
  for (const r of performance.rows) {
    const b = base.get(key(r));
    if (!b) continue;
    const suffix = (r.warm == null ? "" : r.warm ? ".warm" : ".cold") + (r.cache == null ? "" : r.cache ? ".cached" : ".uncached");
    for (const field of LATENCY_FIELDS) {
      const now = r.timings[field], prior = b.timings[field];
      if (now.count < MIN_RUNS || prior.count < MIN_RUNS || !(prior.p95 > 0)) continue;
      const diff = now.p95 - prior.p95, ratio = now.p95 / prior.p95;
      const worse = diff >= LATENCY_MIN_MS && ratio >= LATENCY_RISE;
      const better = -diff >= LATENCY_MIN_MS && ratio <= 1 / LATENCY_RISE;
      if (!worse && !better) continue;
      build(ctx, {
        source: "performance", metric: field + "_p95" + suffix, fields: { tool: r.tool, backend: r.backend },
        current: now.p95, baseline: prior.p95, n: now.count, direction: worse ? "regressed" : "improved",
        severity: worse && ratio >= LATENCY_MEDIUM || better && ratio <= 1 / LATENCY_MEDIUM ? "medium" : "low",
        advice: `Benchmark ${r.tool} on ${r.backend ?? "an unknown backend"}${suffix ? " (" + suffix.slice(1).replace(".", ", ") + " runs)" : ""}. p95 ${field} rose from ${prior.p95} to ${now.p95} ms. Compare the releases and model files in each window before naming a cause.`,
      });
    }
  }
}

// The voice_startup experiment compares arms, not windows: baseline is control, current is treatment.
function fromExperiments(ctx, trial) {
  const control = trial?.variants?.control, treatment = trial?.variants?.treatment;
  if (!control || !treatment) return;
  for (const [metric, pick] of EXPERIMENT_RATES) {
    rate(ctx, {
      source: "experiments", metric: trial.experiment + "." + metric, fields: { tool: "voice", variant: "treatment" },
      k1: pick(treatment), n1: treatment.runs, k0: pick(control), n0: control.runs,
      advice: (c, p) => `Hold the ${trial.experiment} treatment. Its ${metric.replace("_rate", "")} rate is ${c} against ${p} in control. Reproduce both arms with synthetic input before changing the default.`,
    });
  }
}

function fromChatgptVoice(ctx, voice, before) {
  if (!voice) return;
  rate(ctx, {
    source: "chatgpt_voice", metric: "playback_blocked_without_start_rate",
    fields: { tool: "voice", surface: "panel", client: "openai" },
    k1: voice.blocked_without_start, n1: voice.runs, k0: before?.blocked_without_start, n0: before ? before.runs : null, minNew: 1,
    advice: () => `Reproduce ChatGPT Read Aloud playback. ${voice.blocked_without_start} ready runs reported blocked playback without a start. Check cached panels and the audio context.`,
  });
}

/**
 * Build validated findings from the report's aggregates. `baseline` is the baseline window's
 * accepted events (or null); the baseline aggregates needed for a comparison are computed here.
 * Returns findings in source order; use `rankFindings` for priority order.
 */
export function findings({ events, baseline = null, regression = null, runs, quality: results, demand,
  handoffs: funnel, journeys: activity, performance, experiments: trial, chatgpt_voice } = {}) {
  const ctx = { window: windowOf(events), out: [], ids: new Set(), invalid: 0 };
  if (!ctx.window) return [];
  const prev = baseline ? {
    runs: scoreRuns(baseline), quality: quality(baseline), demand: gaps(baseline), handoffs: handoffs(baseline),
    journeys: journeys(baseline), performance: performanceReport(baseline), voice: voiceSummary(baseline),
  } : {};
  fromRegressions(ctx, regression);
  if (chatgpt_voice) fromChatgptVoice(ctx, chatgpt_voice, prev.voice);
  if (runs) fromRuns(ctx, runs, prev.runs, Boolean(regression));
  if (results) fromQuality(ctx, results, prev.quality);
  if (funnel) fromHandoffs(ctx, funnel, prev.handoffs);
  if (activity) fromJourneys(ctx, activity, prev.journeys);
  if (performance) fromPerformance(ctx, performance, prev.performance);
  if (trial) fromExperiments(ctx, trial);
  if (demand) fromDemand(ctx, demand, prev.demand);
  return ctx.out;
}

const DIRECTION_RANK = { regressed: 0, new: 1, persistent: 2, improved: 3, gone: 4 };
export const rankFindings = list => [...list].sort((a, b) =>
  DIRECTION_RANK[a.direction] - DIRECTION_RANK[b.direction] ||
  SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] ||
  (b.lower ?? -Infinity) - (a.lower ?? -Infinity));

// Human next steps, one per actionable finding (regressed, new or persistent), highest priority first.
export function nextSteps(list) {
  const used = {}, lines = [];
  for (const f of rankFindings(list)) {
    if (f.direction === "improved" || f.direction === "gone") continue;
    const cap = NEXT_CAPS[f.source];
    if (cap != null && (used[f.source] = (used[f.source] ?? 0) + 1) > cap) continue;
    if (f[ADVICE] && lines.length < NEXT_MAX) lines.push(f[ADVICE]);
  }
  return lines;
}

// Findings that should fail a gate: direction `regressed` at or above `level`.
export function failing(list, level) {
  if (!SEVERITIES.includes(level)) throw Error("Expected --fail-on high|medium|low");
  return list.filter(f => f.direction === "regressed" && SEVERITY_RANK[f.severity] >= SEVERITY_RANK[level]);
}

// The --findings-out file. Window is the current window; baseline_window is null without a baseline.
export function findingsFile(list, { window = null, baseline_window = null, generated_at = new Date().toISOString() } = {}) {
  return { v: VERSION, generated_at, window, baseline_window, findings: list };
}

// Remove `--findings-out <file>` and `--fail-on <level>` from argv in place.
export function takeFindingFlags(args) {
  const take = name => {
    const i = args.indexOf(name);
    if (i < 0) return undefined;
    const value = args[i + 1];
    if (value === undefined || value.startsWith("--")) throw Error("Missing value for " + name);
    args.splice(i, 2);
    if (args.includes(name)) throw Error("Repeated " + name);
    return value;
  };
  const out = take("--findings-out"), failOn = take("--fail-on");
  if (failOn !== undefined && !SEVERITIES.includes(failOn)) throw Error("Expected --fail-on high|medium|low");
  return { out, failOn };
}
