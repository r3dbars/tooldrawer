// Budgets: how far a score may move before `npm run score -- compare` calls it a change, and the
// hard limits a value must meet regardless of the base. The first entry that matches a score wins,
// so keep specific entries above general ones. See docs/agent-loop.md.
//
// Match fields (all optional; omitted matches anything). A string may use * as a wildcard; a
// RegExp is tested as is; an array matches when any item does.
//   check, tool, metric, unit   the score record's fields
// Tolerance (the larger applies):
//   abs    absolute change allowed, in the metric's unit (0.01 is one point of a ratio)
//   rel    change allowed as a fraction of the base value (0.1 is 10%)
// Limits the head value must meet on its own, even when the base failed them too:
//   limits [{ op: ">=" | "<=" | ">" | "<", value }]
// gate   where the number comes from: "swap" for the proposed swap gates in
//        docs/model-benchmarks.md; "drift" for a guard set here; "noise" for a tolerance derived
//        from measured repeats; "default" for a fallback.
// scope  "swap" limits an entry to `scorecard.mjs --budgets` (a candidate against the shipped
//        adapter in one run); omitted applies everywhere. `score compare` skips swap-scoped entries.
// measured  the noise behind a non-zero "drift" or "noise" tolerance, from `npm run score -- noise
//        budgets`: { sigma | rel_sigma (90th percentile over the keys it judges), n (fewest repeats),
//        keys, commit }. tests/noise.test.mjs fails when one is missing, unless UNMEASURED names it.
// pool   for a "noise" entry: measured over every varying key its patterns match, not only the
//        keys it is the first match for (a fallback for gates with no entry of their own).
// A "noise" entry never applies to a key that noise.json stores as exact: that key does not drift.
//
// Benchmark metrics use the names `scripts/bench/scorecard.mjs --budgets` derives from a
// results.json: check bench.<task>; metrics wer, wer_<band>, clipped_ratio, iou, alpha_mae,
// aligned_gain_db_<band>, first_ms, repeat_ms, cold_bytes, rss_delta_mib. Rates are ratios.
// Every other task keeps the names of its score records (scripts/bench/scores.mjs).

export const BUDGETS = [
  // Proposed swap gates (docs/model-benchmarks.md, "Proposed swap gates").
  { check: "bench.voice", metric: ["wer", "roundtrip_wer"], abs: 0.01, gate: "swap", why: "Round-trip WER within 1 percentage point of Kokoro" },
  { check: "bench.voice", metric: "clipped_ratio", abs: 0.001, limits: [{ op: "<", value: 0.001 }], gate: "swap", why: "Under 0.1% clipped samples in every clip" },
  { check: "bench.transcribe", metric: "wer*", abs: 0.01, gate: "swap", why: "Within 1 WER point per noise band" },
  { check: "bench.cutout", metric: "iou*", abs: 0.01, limits: [{ op: ">=", value: 0.95 }], gate: "swap", why: "Mean IoU at least 0.95; 0.01 drift guard against the base" },
  { check: "bench.cutout", metric: "alpha_mae*", abs: 0.005, limits: [{ op: "<=", value: 0.03 }], gate: "swap", why: "Alpha MAE at most 0.03; 0.005 drift guard against the base" },
  { check: "bench.cleanup", metric: "aligned_gain_db*", abs: 1, limits: [{ op: ">", value: 0 }], gate: "swap", why: "Positive aligned gain, at most 1 dB behind baseline" },
  // Swap scorecard only: between commits these scores repeat exactly, so score compare allows no slip.
  { check: "bench.transcribe-hard", metric: "wer*", abs: 0.01, gate: "swap", scope: "swap", why: "Within 1 WER point per hard clip" },
  // Agent trials (docs/agent-trials.md): real agents vary run to run. Not yet measured: see UNMEASURED.
  { check: "agents-trial", metric: "*false_use_rate", abs: 0.05, limits: [{ op: "<=", value: 0.05 }], gate: "drift", why: "False use at most 5% on can't-do tasks" },
  { check: "agents-trial", abs: 0.05, gate: "drift", why: "Agent runs vary; five points either way is noise" },
  // Proposed swap gates for a candidate model against the shipped one in one run (scorecard.mjs
  // --budgets): no more than 10% regression on the other costs, and none on any other score. The
  // costs go by name, because some quality scores are in ms too. A policy, not noise; score compare
  // skips both. Above the noise entries so the scorecard finds them first.
  { metric: ["first_ms", "repeat_ms", "cold_bytes", "rss_delta_mib"], rel: 0.1, gate: "swap", scope: "swap", why: "No more than 10% regression on the other costs or peak memory" },
  { gate: "swap", scope: "swap", why: "No worse than the shipped model on any other score" },
  // Costs between commits, from measured noise (npm run score -- noise budgets, 2026-12-18, shared
  // M5 Max under the usual load of six threads). rel = 3 * sqrt(2) * the 90th percentile relative
  // sigma over the keys each entry judges, the larger of 5 back-to-back repeats and the spread of
  // per-commit medians across stored sessions. Keys with their own entry in noise.json are also held
  // to their own noise; the larger applies. The old blanket 10% sat below the measured noise of
  // every timing family here, so single runs flagged wobble as regressions.
  { check: "bench.*", metric: "first_ms", rel: 1.96, gate: "noise", why: "Bench first run (load and first result)",
    measured: { rel_sigma: 0.188, session_rel_sigma: 0.46, n: 5, keys: 40, sessions: 4, commit: "200dd2d" } },
  { check: "bench.*", metric: "repeat_ms", rel: 1.27, gate: "noise", why: "Bench repeat run",
    measured: { rel_sigma: 0.175, session_rel_sigma: 0.299, n: 5, keys: 38, sessions: 4, commit: "200dd2d" } },
  // Cold bytes move a few hundred bytes run to run (response headers), never with machine load.
  // The recovered measurements at c5f223a put the 90th percentile at 0.01075%.
  { check: "bench.*", metric: "cold_bytes", rel: 0.000457, gate: "noise", why: "Bench cold download bytes",
    measured: { rel_sigma: 0.0001075, n: 5, keys: 45, commit: "c5f223a" } },
  { check: "mcp-perf", unit: "ms", rel: 0.96, gate: "noise", why: "MCP server, app and module timings",
    measured: { rel_sigma: 0.167, session_rel_sigma: 0.225797, n: 5, keys: 327, sessions: 6, commit: "b9beaa4" } },
  { check: "local-package", unit: "ms", rel: 0.911, gate: "noise", why: "Local package CLI and MCP timings",
    measured: { rel_sigma: 0.167107, session_rel_sigma: 0.214564, n: 5, keys: 14, sessions: 3, commit: "b9beaa4" } },
  { check: "check", metric: "*duration_ms", rel: 1.18, gate: "noise", why: "npm run check durations",
    measured: { rel_sigma: 0.0665, session_rel_sigma: 0.276, n: 5, keys: 15, sessions: 15, commit: "34b922f" } },
  // check:fast runs a different plan at each commit (the files changed since dev), so its duration
  // between commits measures the plan, not the code: 7.5% within one plan, 153% across 8 commits.
  { check: "check-fast", metric: "duration_ms", rel: 6.5, gate: "noise", why: "check:fast duration (plans differ by commit)",
    measured: { rel_sigma: 0.075, session_rel_sigma: 1.53, n: 5, keys: 1, sessions: 8, commit: "074e247" } },
  // Any other timing or size, such as a gate not measured yet: pooled over every timing (or size)
  // in noise.json that varies (pool: true). A key stored as exact is never judged by a noise entry.
  { unit: "ms", rel: 1.081, gate: "noise", pool: true, why: "Any other timing",
    measured: { rel_sigma: 0.164733, session_rel_sigma: 0.254736, n: 5, keys: 450, sessions: 3, commit: "b9beaa4" } },
  { unit: ["bytes", "mib"], rel: 0.000457, gate: "noise", pool: true, why: "Any other size",
    measured: { rel_sigma: 0.0001075, n: 5, keys: 45, commit: "c5f223a" } },
  // Anything else must not move the worse way beyond its own measured noise.
  { gate: "default", why: "No budget: any change in the worse direction counts" },
];

// Budgets with a non-zero tolerance that no measurement backs yet, each with the reason and the
// command that would measure it. Shrink this list; never grow it without a reason.
export const UNMEASURED = [
  { why: "False use at most 5% on can't-do tasks", reason: "Real agent trials cost credits; five repeats need the owner's OK", measure: "npm run agents:trial -- --setups claude-remote,claude-local,claude-cli (5 runs at one commit), then npm run score -- noise build" },
  { why: "Agent runs vary; five points either way is noise", reason: "Real agent trials cost credits; five repeats need the owner's OK", measure: "npm run agents:trial -- --setups claude-remote,claude-local,claude-cli (5 runs at one commit), then npm run score -- noise build" },
];

// A swap candidate must cut median first time, repeat time or cold bytes by at least this much.
export const SWAP_MIN_GAIN = 0.2;

const KEYS = ["check", "tool", "metric", "unit", "abs", "rel", "limits", "gate", "why", "scope", "measured", "pool"];
const OPS = [">=", "<=", ">", "<"];

export function validateBudgets(list) {
  if (!Array.isArray(list) || !list.length) throw Error("Invalid budgets: expected a non-empty array");
  list.forEach((b, i) => {
    const at = `budgets[${i}]`;
    if (!b || typeof b !== "object") throw Error(`Invalid ${at}: not an object`);
    const extra = Object.keys(b).filter(k => !KEYS.includes(k));
    if (extra.length) throw Error(`Invalid ${at}: unknown keys ${extra.join(", ")}`);
    for (const k of ["abs", "rel"]) if (b[k] != null && !(Number.isFinite(b[k]) && b[k] >= 0)) throw Error(`Invalid ${at}.${k}: expected a number >= 0`);
    for (const k of ["check", "tool", "metric", "unit"]) {
      for (const p of b[k] == null ? [] : [b[k]].flat()) if (typeof p !== "string" && !(p instanceof RegExp)) throw Error(`Invalid ${at}.${k}: expected a string or RegExp`);
    }
    if (b.scope != null && b.scope !== "swap") throw Error(`Invalid ${at}.scope: expected "swap"`);
    if (b.measured != null && (typeof b.measured !== "object" || Array.isArray(b.measured))) throw Error(`Invalid ${at}.measured: expected an object`);
    if (b.limits != null) {
      if (!Array.isArray(b.limits)) throw Error(`Invalid ${at}.limits: expected an array`);
      for (const l of b.limits) if (!OPS.includes(l?.op) || !Number.isFinite(l.value)) throw Error(`Invalid ${at}.limits: expected { op, value }`);
    }
  });
  return list;
}

const glob = p => p instanceof RegExp ? p : RegExp("^" + p.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*") + "$");
const fits = (pattern, value) => pattern == null || [pattern].flat().some(p => glob(p).test(value ?? "-"));

// The first budget whose patterns match { check, tool, metric, unit }, or null. Entries scoped to
// another use (scope: "swap" outside the swap scorecard) are skipped.
export function budgetFor(r, list = BUDGETS, scope = "compare") {
  return list.find(b => (!b.scope || b.scope === scope) && fits(b.check, r.check) && fits(b.tool, r.tool) && fits(b.metric, r.metric) && fits(b.unit, r.unit)) ?? null;
}

// The change a budget allows around a base value.
export function budgetTolerance(budget, base) {
  if (!budget) return 0;
  return Math.max(budget.abs ?? 0, (budget.rel ?? 0) * Math.abs(base ?? 0));
}

// How far a value moved, to hold against a tolerance around the base. Timing noise is a ratio, so
// half the time is as big a move as twice the time. Measured from the base alone, a tolerance of
// 100% or more could never see a tool get faster.
export function moveSize(base, head, unit) {
  const delta = head - base;
  return unit === "ms" && delta < 0 && head > 0 ? -delta * base / head : Math.abs(delta);
}

export const meets = (value, { op, value: t }) =>
  op === ">=" ? value >= t : op === "<=" ? value <= t : op === ">" ? value > t : op === "<" ? value < t : value === t;

// Load budgets from a module path (exports BUDGETS or default), or the built-in list.
export async function loadBudgets(path) {
  if (!path) return validateBudgets(BUDGETS);
  const { pathToFileURL } = await import("node:url");
  const { resolve } = await import("node:path");
  const mod = await import(pathToFileURL(resolve(path)).href);
  return validateBudgets(mod.BUDGETS ?? mod.default);
}

validateBudgets(BUDGETS);
