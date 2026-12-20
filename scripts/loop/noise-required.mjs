// Which score keys must have measured noise (docs/agent-loop.md, "Noise"), and which budgets must
// cite it. tests/noise.test.mjs runs these against the committed table, so a gated metric or a
// budget without at least MIN_REPEATS measured repeats fails the check.
import { existsSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { TOOL_METRICS, SHIPPED } from "../bench/tool-metrics.mjs";
import { MIN_REPEATS, SPREAD_K } from "./noise.mjs";
import { BUDGETS, budgetFor } from "./budgets.mjs";

const COST = ["completed", "first_ms", "repeat_ms", "cold_bytes"];
const COST_SET = new Set([...COST, "rss_delta_mib"]);

export const fillBench = task => `QA_PORT=<port> npm run bench:models -- --run ${task} --repeat ${MIN_REPEATS} && npm run score:history -- save && npm run score -- noise build`;
const fillGate = gate => `npm run score:repeat -- ${MIN_REPEATS} ${gate} && npm run score -- noise build`;

// The release gate's required checks (scripts/loop/release-scores.mjs), when this checkout has it.
export async function releaseRequired() {
  const file = fileURLToPath(new URL("./release-scores.mjs", import.meta.url));
  if (!existsSync(file)) return [];
  const mod = await import(pathToFileURL(file).href);
  return mod.requiredChecks?.() ?? [];
}

const FILL = { check: fillGate("check"), discovery: fillGate("discovery"), "discovery-holdout": fillGate("discovery"), "local-package": fillGate("local-package") };

// Requirements, each { id, check, tool, metric?, has?, fill }: the table needs an entry with that
// check and tool (any host), the metric when given, `has(entry)` when given, and n >= MIN_REPEATS.
export function requirements({ metrics = TOOL_METRICS, shipped = SHIPPED, release = [] } = {}) {
  const out = [];
  for (const [tool, entry] of Object.entries(metrics)) {
    if (entry.same) continue;
    for (const task of entry.tasks ?? []) {
      const check = "bench." + task, fill = fillBench(task);
      if (!shipped[task]) { out.push({ id: check + " (no shipped adapter)", check, tool, metric: "completed", fill }); continue; }
      for (const metric of Object.keys(entry.thresholds?.[task] ?? {})) out.push({ id: `${check}|${metric}`, check, tool, metric, fill });
      for (const metric of COST) out.push({ id: `${check}|${metric}`, check, tool, metric, fill });
      out.push({ id: `${check}|quality`, check, tool, has: e => !COST_SET.has(e.metric), fill });
    }
  }
  const seen = new Set(out.map(r => r.check));
  for (const c of release) {
    if (c.check.startsWith("bench.") && seen.has(c.check)) continue;
    // Noise entries have no run identity. Require every summary key separately.
    if (c.totals) {
      for (const metric of c.totals) out.push({ id: c.id + "|" + metric, check: c.check, tool: null, metric, fill: c.run });
      continue;
    }
    out.push({ id: c.id, check: c.check, tool: c.tool ?? undefined, has: e => c.has({ ...e, value: e.median }), fill: FILL[c.id] ?? c.run });
  }
  return out;
}

const fits = (req, e) => e.check === req.check && (req.tool === undefined || (e.tool ?? null) === (req.tool ?? null))
  && (!req.metric || e.metric === req.metric) && (!req.has || req.has(e)) && e.n >= MIN_REPEATS;

export function missingNoise(table, reqs) {
  const entries = Object.values(table.entries);
  return reqs.filter(req => !entries.some(e => fits(req, e)));
}

// Budget entries that must cite a measurement: any non-zero tolerance that is not a swap gate
// (a policy from docs/model-benchmarks.md) or listed in UNMEASURED with a reason.
export const needsMeasure = b => b.gate !== "swap" && b.gate !== "default" && ((b.abs ?? 0) > 0 || (b.rel ?? 0) > 0);

const glob = p => p instanceof RegExp ? p : RegExp("^" + p.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*") + "$");
const fitsPattern = (pattern, value) => pattern == null || [pattern].flat().some(p => glob(p).test(value ?? "-"));
const matches = (b, e) => fitsPattern(b.check, e.check) && fitsPattern(b.tool, e.tool) && fitsPattern(b.metric, e.metric) && fitsPattern(b.unit, e.unit);

// Noise entries this budget judges: the ones for which it is the first match in the list, or with
// pool every one its patterns match. A noise budget never judges an exact key.
export const budgetEntries = (table, b, list = BUDGETS) => Object.values(table.entries).filter(e => e.n >= MIN_REPEATS
  && (b.pool ? matches(b, e) : budgetFor(e, list) === b) && !(b.gate === "noise" && e.exact));

// Problems with one budget's measured source, as strings. Empty when it is backed.
export function budgetProblems(b, table, unmeasured = [], list = BUDGETS) {
  if (!needsMeasure(b)) return [];
  const label = b.why ?? JSON.stringify({ check: b.check, metric: b.metric, unit: b.unit });
  if (unmeasured.some(u => u.why === b.why)) return [];
  const m = b.measured;
  if (!m) return [`${label}: no measured source (add measured: { sigma | rel_sigma, n, keys } from npm run score -- noise budgets)`];
  const out = [];
  if (!(Number.isInteger(m.n) && m.n >= MIN_REPEATS)) out.push(`${label}: measured.n must be at least ${MIN_REPEATS}`);
  if (!(Number.isInteger(m.keys) && m.keys >= 1)) out.push(`${label}: measured.keys must count the noise entries behind it`);
  const matched = budgetEntries(table, b, list);
  if (!matched.length) out.push(`${label}: no noise entry with n >= ${MIN_REPEATS} matches this budget's patterns`);
  // The budget must at least cover the noise it cites, so a single-record compare is not stricter
  // than the noise: 3 * sqrt(2) * the larger of the repeat and session sigma.
  const k = SPREAD_K * Math.SQRT2;
  const rel = Math.max(m.rel_sigma ?? 0, m.session_rel_sigma ?? 0);
  if (m.sigma != null && (b.abs ?? 0) + 1e-12 < k * m.sigma && (b.rel ?? 0) === 0) out.push(`${label}: abs ${b.abs} is below ${SPREAD_K}*sqrt(2)*sigma = ${(k * m.sigma).toPrecision(3)}`);
  if ((m.rel_sigma != null || m.session_rel_sigma != null) && (b.rel ?? 0) + 1e-12 < k * rel && (b.abs ?? 0) === 0) out.push(`${label}: rel ${b.rel} is below ${SPREAD_K}*sqrt(2)*${rel.toPrecision(3)} = ${(k * rel).toPrecision(3)}`);
  // And the noise the committed table holds now for the keys it judges, so a rebuilt table that
  // grew noisier fails until the budget follows it (1% slack for rounding).
  const now = measuredFor(table, b, list);
  if (now && (b.rel ?? 0) > 0 && b.gate === "noise") {
    const need = k * Math.max(now.rel_sigma_p90 ?? 0, now.session_rel_sigma_p90 ?? 0);
    if (b.rel < need * 0.99) out.push(`${label}: rel ${b.rel} is below the table's noise now, ${need.toPrecision(3)} (npm run score -- noise budgets)`);
  }
  if (now && (b.abs ?? 0) > 0 && !(b.rel > 0) && b.gate === "noise" && b.abs < k * now.sigma_p90 * 0.99)
    out.push(`${label}: abs ${b.abs} is below the table's noise now, ${(k * now.sigma_p90).toPrecision(3)} (npm run score -- noise budgets)`);
  return out;
}

const quantile = (xs, q) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.ceil(q * s.length) - 1)] : null; };

// What a budget's patterns measure in the table: keys, smallest n, and the 90th percentile of
// sigma, relative sigma and session relative sigma across them. `noise budgets` prints this next to each budget.
export function measuredFor(table, b, list = BUDGETS) {
  const matched = budgetEntries(table, b, list);
  if (!matched.length) return null;
  // Absolute sigma a single record would see: the larger of the repeats' and the session spread.
  const rel = matched.map(e => e.rel_sigma).filter(v => v !== null);
  const abs = matched.map(e => Math.max(e.sigma, (e.session_rel_sigma ?? 0) * Math.abs(e.median ?? 0)));
  const sess = matched.filter(e => e.session_rel_sigma != null);
  return { keys: matched.length, n: Math.min(...matched.map(e => e.n)), sigma_p90: quantile(abs, 0.9), rel_sigma_p90: quantile(rel, 0.9),
    session_keys: sess.length, sessions: sess.length ? Math.min(...sess.map(e => e.sessions)) : null,
    session_rel_sigma_p90: sess.length ? quantile(sess.map(e => e.session_rel_sigma), 0.9) : null, exact: matched.filter(e => e.exact).length };
}
