import { METHODS, TOOL_IDS, DEDUPED_UUIDS } from "./journeys.mjs";
import { eventSchema } from "../../src/worker/observability.js";
// Offline comparison of two windows of exported PostHog events. Reads no
// credentials and sends nothing. The report carries counts, rates and bounded
// enum values only: never uuids, distinct ids, sessions or free text.

export const KINDS = ["failed", "blocked", "timeout", "unfinished"];
const KIND_SET = new Set(KINDS);
const SURFACES = new Set(["web", "panel", "mcp"]);
const PROBLEM_SET = new Set(eventSchema.options.problem);
const BROWSER_SET = new Set(eventSchema.options.browser);
const DEFAULTS = { minRuns: 30, minGroupIds: 5, minCount: 3, confidence: 0.95, maxShare: 0.5 };

const Q_A = [-39.6968302866538, 220.946098424521, -275.928510446969, 138.357751867269, -30.6647980661472, 2.50662827745924];
const Q_B = [-54.4760987982241, 161.585836858041, -155.698979859887, 66.8013118877197, -13.2806815528857];
const Q_C = [-0.00778489400243029, -0.322396458041136, -2.40075827716184, -2.54973253934373, 4.37466414146497, 2.93816398269878];
const Q_D = [0.00778469570904146, 0.32246712907004, 2.445134137143, 3.75440866190742];

// Acklam's rational approximation of the standard normal quantile.
function quantile(p) {
  const lo = 0.02425;
  if (p < lo) {
    const q = Math.sqrt(-2 * Math.log(p));
    return (((((Q_C[0] * q + Q_C[1]) * q + Q_C[2]) * q + Q_C[3]) * q + Q_C[4]) * q + Q_C[5]) /
      ((((Q_D[0] * q + Q_D[1]) * q + Q_D[2]) * q + Q_D[3]) * q + 1);
  }
  if (p > 1 - lo) return -quantile(1 - p);
  const q = p - 0.5;
  const r = q * q;
  return ((((((Q_A[0] * r + Q_A[1]) * r + Q_A[2]) * r + Q_A[3]) * r + Q_A[4]) * r + Q_A[5]) * q) /
    (((((Q_B[0] * r + Q_B[1]) * r + Q_B[2]) * r + Q_B[3]) * r + Q_B[4]) * r + 1);
}

function wilson(k, n, z) {
  const p = k / n;
  const den = 1 + (z * z) / n;
  const mid = (p + (z * z) / (2 * n)) / den;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / den;
  return [Math.max(0, mid - half), Math.min(1, mid + half)];
}

// One-sided Newcombe (hybrid Wilson) lower bound for p1 - p0.
function lowerBound(k1, n1, k0, n0, z) {
  const p1 = k1 / n1;
  const p0 = k0 / n0;
  const [l1] = wilson(k1, n1, z);
  const [, u0] = wilson(k0, n0, z);
  return p1 - p0 - Math.sqrt((p1 - l1) ** 2 + (u0 - p0) ** 2);
}

// Single-map collision-free state for (distinct_id, tool, surface, run):
// flags bit 1 = has td_run_finished, bit 2 = already scored.
function markEnd(runMap, endFallback, d, t, s, run) {
  const dn = d === undefined ? null : d;
  const tn = t === undefined ? null : t;
  const sn = s === undefined ? null : s;
  if ((dn === null || typeof dn === "string") &&
      (tn === null || typeof tn === "string") &&
      (sn === null || typeof sn === "string") &&
      typeof run === "string") {
    const slot = runMap.get(run);
    if (slot === undefined) {
      runMap.set(run, { d: dn, t: tn, s: sn, flags: 1, extra: null });
      return;
    }
    if (slot.extra === null) {
      if (slot.d === dn && slot.t === tn && slot.s === sn) { slot.flags |= 1; return; }
      const m = new Map();
      m.set(JSON.stringify([slot.d, slot.t, slot.s, run]), slot.flags);
      m.set(JSON.stringify([dn, tn, sn, run]), 1);
      slot.extra = m;
      return;
    }
    const k = JSON.stringify([dn, tn, sn, run]);
    slot.extra.set(k, (slot.extra.get(k) || 0) | 1);
    return;
  }
  const k = JSON.stringify([d, t, s, run]);
  endFallback.set(k, (endFallback.get(k) || 0) | 1);
}

// Returns true if this run event should be scored now (not skipped as already-finished start or duplicate scored run).
function claimScore(runMap, fallback, d, t, s, run, isStart) {
  const dn = d === undefined ? null : d;
  const tn = t === undefined ? null : t;
  const sn = s === undefined ? null : s;
  if ((dn === null || typeof dn === "string") &&
      (tn === null || typeof tn === "string") &&
      (sn === null || typeof sn === "string") &&
      typeof run === "string") {
    const slot = runMap.get(run);
    if (slot === undefined) {
      runMap.set(run, { d: dn, t: tn, s: sn, flags: 2, extra: null });
      return true;
    }
    if (slot.extra === null) {
      if (slot.d === dn && slot.t === tn && slot.s === sn) {
        if (isStart && (slot.flags & 1)) return false;
        if (slot.flags & 2) return false;
        slot.flags |= 2;
        return true;
      }
      const m = new Map();
      m.set(JSON.stringify([slot.d, slot.t, slot.s, run]), slot.flags);
      m.set(JSON.stringify([dn, tn, sn, run]), 2);
      slot.extra = m;
      return true;
    }
    const k = JSON.stringify([dn, tn, sn, run]);
    const fl = slot.extra.get(k) || 0;
    if (isStart && (fl & 1)) return false;
    if (fl & 2) return false;
    slot.extra.set(k, fl | 2);
    return true;
  }
  const k = JSON.stringify([d, t, s, run]);
  const fl = fallback.get(k) || 0;
  if (isStart && (fl & 1)) return false;
  if (fl & 2) return false;
  fallback.set(k, fl | 2);
  return true;
}

function tally(events) {
  const rows = Array.isArray(events) ? events : [];
  const deduped = rows[DEDUPED_UUIDS] === true;
  const seen = deduped ? null : new Set();
  const byWeb = new Map();
  const byPanel = new Map();
  const byMcp = new Map();
  const list = [];
  const runMap = new Map();
  const fallback = new Map();
  const len = rows.length;
  for (let i = 0; i < len; i++) {
    const e = rows[i];
    if (e?.event === "td_run_finished") {
      const p = e.properties;
      if (p?.run) markEnd(runMap, fallback, e.distinct_id, p.tool, p.surface, p.run);
    }
  }
  for (let i = 0; i < len; i++) {
    const e = rows[i];
    const p = e?.properties;
    if (!p || typeof p !== "object" || p.release === "local" || p.audit_release) continue;
    let evName = e.event;
    let actionOverride = null;
    if (p.run && (evName === "td_run_started" || evName === "td_run_finished")) {
      const isStart = evName === "td_run_started";
      if (!claimScore(runMap, fallback, e.distinct_id, p.tool, p.surface, p.run, isStart)) continue;
      if (isStart) {
        evName = "td_run_finished";
        actionOverride = "unfinished";
      }
    }
    if (seen) {
      const uuid = e.uuid;
      if (uuid != null) {
        if (seen.has(uuid)) continue;
        seen.add(uuid);
      }
    }

    let tool, surface, surfaceMap, kind, problem, browser;
    if (evName === "td_run_finished") {
      surface = p.surface;
      if (surface === "web") surfaceMap = byWeb;
      else if (surface === "panel") surfaceMap = byPanel;
      else continue;
      tool = p.tool;
      if (!TOOL_IDS.has(tool)) continue;
      const act = actionOverride !== null ? actionOverride : p.action;
      kind = KIND_SET.has(act) ? act : null;
      if (kind !== null) {
        problem = PROBLEM_SET.has(p.problem) ? p.problem : undefined;
        browser = BROWSER_SET.has(p.browser) ? p.browser : undefined;
      }
    } else if (evName === "$mcp_tool_call") {
      tool = p.$mcp_tool_name;
      if (!METHODS.has(tool) || p.$mcp_error_type === "validation") continue;
      surface = "mcp";
      surfaceMap = byMcp;
      kind = p.$mcp_is_error === true ? "failed" : null;
    } else {
      continue;
    }

    let g = surfaceMap.get(tool);
    // Runs and outcomes per temporary group. Runs without a group id are pooled as `unknown`.
    if (!g) {
      g = { tool, surface, runs: 0, distinct_groups: new Map(), unknown: 0, kinds: {} };
      surfaceMap.set(tool, g);
      list.push(g);
    }
    g.runs++;
    const groupId = e.distinct_id;
    if (groupId != null) g.distinct_groups.set(groupId, (g.distinct_groups.get(groupId) || 0) + 1);
    else g.unknown++;
    if (!kind) continue;
    let k = g.kinds[kind];
    if (!k) k = g.kinds[kind] = { count: 0, distinct_groups: new Map(), unknown: 0, problems: new Map(), browsers: new Map() };
    k.count++;
    if (groupId != null) k.distinct_groups.set(groupId, (k.distinct_groups.get(groupId) || 0) + 1);
    else k.unknown++;
    if (problem) k.problems.set(problem, (k.problems.get(problem) || 0) + 1);
    if (browser) k.browsers.set(browser, (k.browsers.get(browser) || 0) + 1);
  }
  return { byWeb, byPanel, byMcp, list };
}

const top = (m) =>
  [...m]
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    .slice(0, 3)
    .map(([value, count]) => ({ value, count }));
const round = (x) => Math.round(x * 10000) / 10000;

function advice(f) {
  const where = f.surface === "mcp" ? "through the MCP server" : f.surface === "panel" ? "in the host panel" : "on the website";
  const steps = [
    `Find the ${f.tool} flow with \`npm run qa -- --list\` and reproduce a ${f.kind} run ${where} with synthetic input.`,
  ];
  if (f.problems.length) steps.push(`Check the most frequent problem code, ${f.problems[0].value}.`);
  if (f.browsers.length && f.browsers[0].count / f.current.count >= 0.8)
    steps.push(`Most of these runs came from ${f.browsers[0].value}. Test that browser first.`);
  steps.push("Compare the releases deployed in each window before naming a cause.");
  return steps.join(" ");
}

/**
 * Rank increases in failed, blocked and timeout rates per tool and surface.
 * Only groups with enough runs and distinct temporary groups in both windows are compared, the
 * confidence level is split across every comparison (Bonferroni), and a rise
 * driven mostly by one temporary group (more than maxShare of the excess over the
 * baseline rate) is reported as a watch item, not a regression.
 */
export function regressions(current, baseline, options = {}) {
  const o = { ...DEFAULTS, ...options };
  const now = tally(current);
  const before = tally(baseline);
  const comparable = [];
  let skipped = 0;
  const ok = (x) => x && x.runs >= o.minRuns && x.distinct_groups.size >= o.minGroupIds;
  for (let i = 0; i < now.list.length; i++) {
    const g = now.list[i];
    const bMap = g.surface === "web" ? before.byWeb : g.surface === "panel" ? before.byPanel : before.byMcp;
    const b = bMap.get(g.tool);
    if (!ok(g) || !ok(b)) {
      skipped++;
      continue;
    }
    comparable.push([g, b]);
  }
  const tests = comparable.length * KINDS.length;
  const z = tests ? quantile(1 - (1 - o.confidence) / tests) : 0;
  const found = [];
  const watch = [];
  for (const [g, b] of comparable)
    for (const kind of KINDS) {
      const k1 = g.kinds[kind]?.count || 0;
      const k0 = b.kinds[kind]?.count || 0;
      const r1 = k1 / g.runs;
      const r0 = k0 / b.runs;
      if (r1 <= r0 || k1 < o.minCount) continue;
      const k = g.kinds[kind];
      const lower = lowerBound(k1, g.runs, k0, b.runs, z);
      // Largest share of the rise above the baseline rate that one temporary group accounts for.
      // A group with many runs at the baseline rate adds no rise. Runs without an id count as one group.
      const excess = (count, total) => count - r0 * total;
      let most = k.unknown ? excess(k.unknown, g.unknown) : -Infinity;
      for (const [id, count] of k.distinct_groups) most = Math.max(most, excess(count, g.distinct_groups.get(id)));
      const share = most / excess(k1, g.runs);
      const f = {
        tool: g.tool,
        surface: g.surface,
        kind,
        current: { runs: g.runs, count: k1, rate: round(r1), distinct_groups: k.distinct_groups.size },
        baseline: { runs: b.runs, count: k0, rate: round(r0) },
        increase: round(r1 - r0),
        lowerBound: round(lower),
        problems: top(k.problems),
        browsers: top(k.browsers),
      };
      if (lower > 0 && share <= o.maxShare) {
        f.advice = advice(f);
        found.push(f);
      } else {
        f.reason = lower > 0 ? "concentrated_in_one_group" : "within_noise";
        watch.push(f);
      }
    }
  const order = (a, b) => b.lowerBound - a.lowerBound || b.increase - a.increase;
  return {
    regressions: found.sort(order),
    watch: watch.sort(order),
    compared: comparable.length,
    skipped,
    method: {
      ...o,
      tests,
      note: "Screening estimates assume independent runs. Repeated visits may be correlated. An unfinished run can mean late or lost telemetry. Reproduce before attributing a cause.",
    },
  };
}

// Interval helpers shared with scripts/analytics/diagnostics-summary.mjs.
export { quantile, wilson, lowerBound };
