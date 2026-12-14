import { METHODS, TOOL_IDS } from "./journeys.mjs";
import { eventSchema } from "../../src/worker/observability.js";
// Offline comparison of two windows of exported PostHog events. Reads no
// credentials and sends nothing. The report carries counts, rates and bounded
// enum values only: never uuids, distinct ids, sessions or free text.

export const KINDS = ["failed", "blocked", "timeout", "unfinished"];
const SURFACES = new Set(["web", "panel", "mcp"]);
const DEFAULTS = { minRuns: 30, minGroupIds: 5, minCount: 3, confidence: 0.95, maxShare: 0.5 };

// Acklam's rational approximation of the standard normal quantile.
function quantile(p) {
  const a = [-39.6968302866538, 220.946098424521, -275.928510446969, 138.357751867269, -30.6647980661472, 2.50662827745924];
  const b = [-54.4760987982241, 161.585836858041, -155.698979859887, 66.8013118877197, -13.2806815528857];
  const c = [-0.00778489400243029, -0.322396458041136, -2.40075827716184, -2.54973253934373, 4.37466414146497, 2.93816398269878];
  const d = [0.00778469570904146, 0.32246712907004, 2.445134137143, 3.75440866190742];
  const lo = 0.02425;
  if (p < lo) {
    const q = Math.sqrt(-2 * Math.log(p));
    return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  if (p > 1 - lo) return -quantile(1 - p);
  const q = p - 0.5;
  const r = q * q;
  return ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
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

// One terminal run: { tool, surface, kind | null, groupId, problem, browser }.
function runOf(e) {
  const p = e?.properties;
  if (!p || typeof p !== "object" || p.release === "local") return;
  if (e.event === "td_run_finished") {
    if (!SURFACES.has(p.surface) || p.surface === "mcp" || !TOOL_IDS.has(p.tool)) return;
    return {
      tool: p.tool,
      surface: p.surface,
      kind: KINDS.includes(p.action) ? p.action : null,
      groupId: e.distinct_id,
      problem: eventSchema.options.problem.includes(p.problem) ? p.problem : undefined,
      browser: eventSchema.options.browser.includes(p.browser) ? p.browser : undefined,
    };
  }
  if (e.event === "$mcp_tool_call") {
    const tool = p.$mcp_tool_name;
    if (!METHODS.has(tool)) return;
    // Invalid input is the caller's mistake, not a tool failure.
    if (p.$mcp_error_type === "validation") return;
    return { tool, surface: "mcp", kind: p.$mcp_is_error === true ? "failed" : null, groupId: e.distinct_id };
  }
}

function tally(events) {
  const seen = new Set();
  const groups = new Map();
  const rows = Array.isArray(events) ? events : [];
  const keyOf = e => JSON.stringify([e.distinct_id, e.properties.tool, e.properties.surface, e.properties.run]);
  const ends = new Set(rows.filter(e => e?.event === "td_run_finished" && e.properties?.run).map(keyOf));
  const scored = new Set();
  for (let e of rows) {
    if (e?.properties?.release === "local" || e?.properties?.audit_release) continue;
    if (e?.properties?.run && ["td_run_started", "td_run_finished"].includes(e.event)) {
      const key = keyOf(e);
      if (e.event === "td_run_started") {
        if (ends.has(key)) continue;
        e = { ...e, event: "td_run_finished", properties: { ...e.properties, action:"unfinished" } };
      }
      if (scored.has(key)) continue;
      scored.add(key);
    }
    if (e?.uuid != null) {
      if (seen.has(e.uuid)) continue;
      seen.add(e.uuid);
    }
    const run = runOf(e);
    if (!run) continue;
    const key = run.tool + "\u0000" + run.surface;
    let g = groups.get(key);
    // Runs and outcomes per temporary group. Runs without a group id are pooled as `unknown`.
    if (!g) groups.set(key, (g = { tool: run.tool, surface: run.surface, runs: 0, distinct_groups: new Map(), unknown: 0, kinds: {} }));
    g.runs++;
    if (run.groupId != null) g.distinct_groups.set(run.groupId, (g.distinct_groups.get(run.groupId) || 0) + 1);
    else g.unknown++;
    if (!run.kind) continue;
    const k = (g.kinds[run.kind] ||= { count: 0, distinct_groups: new Map(), unknown: 0, problems: new Map(), browsers: new Map() });
    k.count++;
    if (run.groupId != null) k.distinct_groups.set(run.groupId, (k.distinct_groups.get(run.groupId) || 0) + 1);
    else k.unknown++;
    if (run.problem) k.problems.set(run.problem, (k.problems.get(run.problem) || 0) + 1);
    if (run.browser) k.browsers.set(run.browser, (k.browsers.get(run.browser) || 0) + 1);
  }
  return groups;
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
  for (const [key, g] of now) {
    const b = before.get(key);
    const ok = (x) => x && x.runs >= o.minRuns && x.distinct_groups.size >= o.minGroupIds;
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
