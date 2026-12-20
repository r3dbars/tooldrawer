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
//        docs/model-benchmarks.md, "drift" for a guard set here, "default" for a fallback.
//
// Benchmark metrics use the names `scripts/bench/scorecard.mjs --budgets` derives from a
// results.json: check bench.<task>; metrics wer, wer_<band>, cer, iou, alpha_mae,
// aligned_gain_db_<band>, first_ms, repeat_ms, cold_bytes, rss_delta_mib. Rates are ratios.

export const BUDGETS = [
  // Proposed swap gates (docs/model-benchmarks.md, "Proposed swap gates").
  { check: "bench.voice", metric: ["wer", "roundtrip_wer"], abs: 0.01, gate: "swap", why: "Round-trip WER within 1 percentage point of Kokoro" },
  { check: "bench.voice", metric: "clipped_ratio", limits: [{ op: "<", value: 0.001 }], gate: "swap", why: "Under 0.1% clipped samples" },
  { check: "bench.transcribe", metric: "wer*", abs: 0.01, gate: "swap", why: "Within 1 WER point per noise band" },
  { check: "bench.ocr", metric: "cer*", abs: 0.005, gate: "swap", why: "CER within 0.5 points of baseline" },
  { check: "bench.cutout", metric: "iou*", abs: 0.01, limits: [{ op: ">=", value: 0.95 }], gate: "swap", why: "Mean IoU at least 0.95; 0.01 drift guard against the base" },
  { check: "bench.cutout", metric: "alpha_mae*", abs: 0.005, limits: [{ op: "<=", value: 0.03 }], gate: "swap", why: "Alpha MAE at most 0.03; 0.005 drift guard against the base" },
  { check: "bench.cleanup", metric: "aligned_gain_db*", abs: 1, limits: [{ op: ">", value: 0 }], gate: "swap", why: "Positive aligned gain, at most 1 dB behind baseline" },
  // Blur Faces (approved 2026-12-18): a privacy tool should find every face first. Never lose a
  // face; masks are padded boxes, so box IoU may wobble 0.01; detection stays under 100 ms a photo.
  { check: "bench.blur-faces", metric: "face_recall*", abs: 0, gate: "drift", why: "Never find fewer faces" },
  { check: "bench.blur-faces", metric: "iou*", abs: 0.01, gate: "drift", why: "Box IoU drift guard; padded boxes are a weak proxy" },
  { check: "bench.blur-faces", metric: "repeat_ms", abs: 100, limits: [{ op: "<=", value: 100 }], gate: "drift", why: "Under 100 ms a photo" },
  // Agent trials (docs/agent-trials.md): real agents vary run to run. Five points on 60 tasks is
  // three tasks, inside the spread of repeat runs.
  { check: "agents-trial", metric: "*false_use_rate", abs: 0.05, limits: [{ op: "<=", value: 0.05 }], gate: "drift", why: "False use at most 5% on can't-do tasks" },
  { check: "agents-trial", abs: 0.05, gate: "drift", why: "Agent runs vary; five points either way is noise" },
  // First search in a fresh Worker: steady when the machine is quiet (0.05 ms apart), but two runs
  // under the shared Mac's load differed by half (11.5 and 19.4 ms). Hill-climb target
  // find-tool-first-query (scripts/loop/targets.mjs) aims for less than half the time, past this.
  { check: "mcp-perf", tool: "find_tool", metric: "server.*.call_query.median_cold_ms", rel: 0.5, gate: "drift",
    why: "First-search timing swings about 50% with machine load" },
  // mcp-perf times the Worker in-process: warm calls take tens of microseconds, first calls a few
  // ms. Two runs of the same app code under the shared Mac's load (Dec 18, 0bcc62cc and d1875f57)
  // moved 27 such keys past 10%, by up to 0.13 ms warm and 0.73 ms cold. The cold floor is the
  // one mcp-perf.mjs --compare already uses; neither move is one a person could notice.
  { check: "mcp-perf", metric: /^server\..*\.(median_ms|p95_ms|max_median_ms)$/, abs: 0.2, rel: 0.1, gate: "drift",
    why: "In-process warm call times move up to 0.2 ms with machine load" },
  { check: "mcp-perf", metric: /^server\..*\.cold_ms$/, abs: 1.5, rel: 0.1, gate: "drift",
    why: "First-call times move up to 1.5 ms with machine load (mcp-perf --compare noise floor)" },
  // Chat panel boot in a simulated host (headless Chrome, about 80 ms): over four runs of the same
  // app code on Dec 18, each tool's ready time ranged by 19.5 ms at the median and 28 ms at p90.
  { check: "mcp-perf", metric: /^app\..*_ms$/, abs: 30, rel: 0.1, gate: "drift",
    why: "Panel boot times in a loaded headless Chrome move up to 30 ms run to run" },
  // Importing the Worker in a fresh process: 45 ms median, but two runs of one commit under load
  // were 15 ms apart. Recorded as context, too noisy to be a hill-climb target.
  { check: "mcp-perf", metric: "module_init.median_ms", rel: 0.5, gate: "drift", why: "Module init moves a third with machine load" },
  // Bench times come from the browser's performance.now(), which ticks in 0.1 ms. A tool that runs in
  // 0.2 ms moved 0.2 to 0.3 ms between two runs of a pure-logic change (clean-contacts, Dec 18), past
  // a 10% budget. Two ticks either way is the clock, not the code.
  { check: "bench.*", metric: ["first_ms", "repeat_ms"], abs: 0.2, rel: 0.1, gate: "drift", why: "Browser timers tick in 0.1 ms; two ticks is clock noise" },
  // Costs: no more than 10% regression on time, bytes or memory.
  { unit: ["ms", "bytes", "mib"], rel: 0.1, gate: "swap", why: "No more than 10% regression on the other costs or peak memory" },
  // Anything else must not move unless repeats show it is noise.
  { gate: "default", why: "No budget: any change in the worse direction counts" },
];

// A swap candidate must cut median first time, repeat time or cold bytes by at least this much.
export const SWAP_MIN_GAIN = 0.2;

const KEYS = ["check", "tool", "metric", "unit", "abs", "rel", "limits", "gate", "why"];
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
    if (b.limits != null) {
      if (!Array.isArray(b.limits)) throw Error(`Invalid ${at}.limits: expected an array`);
      for (const l of b.limits) if (!OPS.includes(l?.op) || !Number.isFinite(l.value)) throw Error(`Invalid ${at}.limits: expected { op, value }`);
    }
  });
  return list;
}

const glob = p => p instanceof RegExp ? p : RegExp("^" + p.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*") + "$");
const fits = (pattern, value) => pattern == null || [pattern].flat().some(p => glob(p).test(value ?? "-"));

// The first budget whose patterns match { check, tool, metric, unit }, or null.
export function budgetFor(r, list = BUDGETS) {
  return list.find(b => fits(b.check, r.check) && fits(b.tool, r.tool) && fits(b.metric, r.metric) && fits(b.unit, r.unit)) ?? null;
}

// The change a budget allows around a base value.
export function budgetTolerance(budget, base) {
  if (!budget) return 0;
  return Math.max(budget.abs ?? 0, (budget.rel ?? 0) * Math.abs(base ?? 0));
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
