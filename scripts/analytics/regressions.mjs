import { METHODS, TOOL_IDS, DEDUPED_UUIDS } from "./journeys.mjs";
import { eventSchema } from "../../src/worker/observability.js";
import { isTestTraffic } from "../posthog-scope.mjs";
import { COHORT_KEYS, LABEL } from "../loop/contracts.mjs";
// Offline comparison of two windows of exported PostHog events. Reads no
// credentials and sends nothing. The report carries counts, rates and bounded
// enum values only: never uuids, distinct ids, sessions or free text.

export const KINDS = ["failed", "blocked", "timeout", "unfinished"];
const KIND_SET = new Set(KINDS);
const SURFACES = new Set(["web", "panel", "mcp"]);
const PROBLEM_SET = new Set(eventSchema.options.problem);
const BROWSER_SET = new Set(eventSchema.options.browser);
const DEFAULTS = { minRuns: 30, minGroupIds: 5, minCount: 3, confidence: 0.95, maxShare: 0.5, maxCohorts: 25 };

// Cohort dimensions read from exported web and panel run events. Names are COHORT_KEYS.
// host_app, client, platform, device_class, browser, os_major, gpu_vendor and backend are in
// basic diagnostics (src/telemetry/basic.js); model is sent in detailed reports only. MCP calls
// carry none of them, so MCP runs are compared by tool only. model_rev, model_variant and runtime
// (basic) name the pinned file, weights and library of the run's model load; the export joins
// them through the run's `load` ID (loadJoin in export.mjs).
export const COHORT_DIMENSIONS = ["host_app", "client", "platform", "device_class", "browser", "os_major", "gpu_vendor", "backend", "model",
  "model_rev", "model_variant", "runtime"];
const LABELED = COHORT_DIMENSIONS.filter((d) => d !== "os_major");
// Cohorts compared besides tool × surface: one dimension across every tool, the tool with one
// dimension, and three device pairs. os_major only means something next to platform.
export const COHORT_SPECS = Object.freeze([
  ...LABELED.map((d) => [d]),
  ...LABELED.map((d) => ["tool", d]),
  ["platform", "os_major"], ["device_class", "browser"], ["backend", "gpu_vendor"],
].map(Object.freeze));
// Tracked to tell whether a cohort only repeats its parent, never compared on its own.
const TRACKED = [["tool"], ...COHORT_SPECS];
for (const spec of TRACKED) for (const d of spec)
  if (!COHORT_KEYS.includes(d)) throw Error("Cohort dimension missing from COHORT_KEYS: " + d);
const OS_MAJOR_MAX = eventSchema.numeric.os_major ?? 99;
// Each label as a small code (1-based, 0 = absent) so a run's labels pack into one number.
// Only schema values that are also fixed labels can become a cohort.
const DIM_CODES = COHORT_DIMENSIONS.map((d) => d === "os_major" ? null :
  new Map((eventSchema.options[d] || []).filter((v) => LABEL.test(v)).map((v, i) => [v, i + 1])));
const DIM_LABELS = DIM_CODES.map((m) => m ? ["", ...m.keys()] : null);
const DIM_RADIX = DIM_CODES.map((m) => m ? m.size + 1 : OS_MAJOR_MAX + 1);
// Room for 100,000 tools in a packed key. The labels pack into the tool's number until it would
// pass 2^53, then into one more number each time; a run with labels past the first number gets
// a string key.
const PACKS = [];
for (let d = 0, start = 0, room = 1e5; d <= DIM_RADIX.length; d++) {
  if (d === DIM_RADIX.length) { PACKS.push([start, d]); break; }
  if (room * DIM_RADIX[d] > Number.MAX_SAFE_INTEGER) { PACKS.push([start, d]); start = d; room = 1; }
  room *= DIM_RADIX[d];
}

function dimCode(p, d) {
  const v = p[COHORT_DIMENSIONS[d]];
  if (v == null) return 0;
  const codes = DIM_CODES[d];
  if (codes) return typeof v === "string" ? codes.get(v) || 0 : 0;
  const n = typeof v === "string" && /^\d{1,3}$/.test(v) ? Number(v) : v;
  return Number.isInteger(n) && n > 0 && n <= OS_MAJOR_MAX ? n : 0;
}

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

// One-sided Newcombe (hybrid Wilson) bounds for p1 - p0.
function lowerBound(k1, n1, k0, n0, z) {
  const p1 = k1 / n1;
  const p0 = k0 / n0;
  const [l1] = wilson(k1, n1, z);
  const [, u0] = wilson(k0, n0, z);
  return p1 - p0 - Math.sqrt((p1 - l1) ** 2 + (u0 - p0) ** 2);
}

function upperBound(k1, n1, k0, n0, z) {
  const p1 = k1 / n1;
  const p0 = k0 / n0;
  const [, u1] = wilson(k1, n1, z);
  const [l0] = wilson(k0, n0, z);
  return p1 - p0 + Math.sqrt((u1 - p1) ** 2 + (p0 - l0) ** 2);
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
  const cohorts = new Map();
  const cohortList = [];
  const profiles = new Map();
  const toolCodes = new Map();
  let total = 0;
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
    if (!p || typeof p !== "object" || isTestTraffic(p, e.timestamp)) continue;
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
    if (!g) {
      g = group({ tool, surface });
      surfaceMap.set(tool, g);
      list.push(g);
    }
    const groupId = e.distinct_id;
    count(g, groupId, kind, problem, browser);
    if (surface === "mcp") continue;
    // Count the run once under its full set of labels; cohorts are summed from these below.
    let toolCode = toolCodes.get(tool);
    if (toolCode === undefined) toolCodes.set(tool, toolCode = toolCodes.size);
    let key = toolCode, more = "";
    for (let d = 0; d < PACKS[0][1]; d++) key = key * DIM_RADIX[d] + dimCode(p, d);
    for (let i = 1; i < PACKS.length; i++) {
      let part = 0;
      for (let d = PACKS[i][0]; d < PACKS[i][1]; d++) part = part * DIM_RADIX[d] + dimCode(p, d);
      if (part) more += ":" + i + "." + part;
    }
    if (more) key += more;
    let prof = profiles.get(key);
    if (!prof) {
      const values = { tool };
      for (let d = 0; d < COHORT_DIMENSIONS.length; d++) {
        const c = dimCode(p, d);
        if (c) values[COHORT_DIMENSIONS[d]] = DIM_LABELS[d] ? DIM_LABELS[d][c] : String(c);
      }
      prof = group({ values });
      profiles.set(key, prof);
    }
    count(prof, groupId, kind, problem, browser);
    total++;
  }
  // The same runs in every cohort their labels describe.
  for (const prof of profiles.values()) {
    const values = prof.values;
    for (let s = 0; s < TRACKED.length; s++) {
      const spec = TRACKED[s];
      let key = s + "";
      let complete = true;
      for (let d = 0; d < spec.length; d++) {
        const v = values[spec[d]];
        if (v === undefined) { complete = false; break; }
        key += "\u0001" + v;
      }
      if (!complete) continue;
      let c = cohorts.get(key);
      if (!c) {
        const cohort = {};
        for (let d = 0; d < spec.length; d++) cohort[spec[d]] = values[spec[d]];
        c = { cohort, spec: s, runs: 0, kinds: {}, profiles: [] };
        cohorts.set(key, c);
        if (s > 0) cohortList.push(c);
      }
      c.runs += prof.runs;
      for (const kind in prof.kinds) {
        const k = c.kinds[kind] ??= { count: 0 };
        k.count += prof.kinds[kind].count;
      }
      c.profiles.push(prof);
    }
  }
  return { byWeb, byPanel, byMcp, list, cohorts, cohortList, total };
}

// Runs and outcomes per temporary group. Runs without a group id are pooled as `unknown`.
const group = (fields) => ({ ...fields, runs: 0, distinct_groups: new Map(), unknown: 0, kinds: {} });
function count(g, groupId, kind, problem, browser) {
  g.runs++;
  if (groupId != null) g.distinct_groups.set(groupId, (g.distinct_groups.get(groupId) || 0) + 1);
  else g.unknown++;
  if (!kind) return;
  let k = g.kinds[kind];
  if (!k) k = g.kinds[kind] = { count: 0, distinct_groups: new Map(), unknown: 0, problems: new Map(), browsers: new Map() };
  k.count++;
  if (groupId != null) k.distinct_groups.set(groupId, (k.distinct_groups.get(groupId) || 0) + 1);
  else k.unknown++;
  if (problem) k.problems.set(problem, (k.problems.get(problem) || 0) + 1);
  if (browser) k.browsers.set(browser, (k.browsers.get(browser) || 0) + 1);
}

// A cohort holds run and outcome counts plus the label profiles it sums. Per-group detail is
// built only for the few cohorts that are compared and rose.
const addAll = (into, from) => { for (const [k, n] of from) into.set(k, (into.get(k) || 0) + n); };
function materialize(c) {
  if (c.distinct_groups) return c;
  c.distinct_groups = new Map();
  c.unknown = 0;
  const kinds = {};
  for (const prof of c.profiles) {
    c.unknown += prof.unknown;
    addAll(c.distinct_groups, prof.distinct_groups);
    for (const kind in prof.kinds) {
      const from = prof.kinds[kind];
      const k = kinds[kind] ??= { count: 0, distinct_groups: new Map(), unknown: 0, problems: new Map(), browsers: new Map() };
      k.count += from.count;
      k.unknown += from.unknown;
      addAll(k.distinct_groups, from.distinct_groups);
      addAll(k.problems, from.problems);
      addAll(k.browsers, from.browsers);
    }
  }
  c.kinds = kinds;
  return c;
}

// Whether a cohort has at least `min` distinct temporary groups, stopping once it does.
function enoughGroups(c, min) {
  if (c.distinct_groups) return c.distinct_groups.size >= min;
  const seen = new Set();
  for (const prof of c.profiles)
    for (const id of prof.distinct_groups.keys()) {
      seen.add(id);
      if (seen.size >= min) return true;
    }
  return seen.size >= min;
}

// The cohort a cohort narrows: tool for tool × dimension, the first dimension for a device
// pair, and every web and panel run for a single dimension.
function parentRuns(t, c) {
  const spec = TRACKED[c.spec];
  if (spec.length === 1) return t.total;
  const head = TRACKED.findIndex((s) => s.length === 1 && s[0] === spec[0]);
  return t.cohorts.get(head + "\u0001" + c.cohort[spec[0]])?.runs ?? 0;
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
    `Find the ${f.tool} flow with \`npm run qa -- --list --json\` (or \`node scripts/loop/repro.mjs <findings.json>\` for a finding) and reproduce a ${f.kind} run ${where} with synthetic input.`,
  ];
  if (f.problems.length) steps.push(`Check the most frequent problem code, ${f.problems[0].value}.`);
  if (f.browsers.length && f.browsers[0].count / f.current.count >= 0.8)
    steps.push(`Most of these runs came from ${f.browsers[0].value}. Test that browser first.`);
  steps.push("Compare the releases deployed in each window before naming a cause.");
  return steps.join(" ");
}

function cohortAdvice(f) {
  const { tool, ...rest } = f.cohort;
  const who = Object.entries(rest).map(([k, v]) => k + " " + v).join(", ");
  const steps = [
    tool
      ? `Find the ${tool} flow with \`npm run qa -- --list\` and reproduce a ${f.kind} run with synthetic input on ${who}.`
      : `Reproduce a ${f.kind} run on ${who} with synthetic input. Start with the tools that carry most of these runs.`,
  ];
  if (f.problems.length) steps.push(`Check the most frequent problem code, ${f.problems[0].value}.`);
  steps.push("Compare with the same tool outside this cohort and the releases deployed in each window before naming a cause.");
  return steps.join(" ");
}

// Test each pair of current and baseline groups for a rise in every outcome kind. The
// confidence level is split across this family of tests (Bonferroni).
function compare(pairs, o, describe, prepare = (g) => g) {
  const tests = pairs.length * KINDS.length;
  const z = tests ? quantile(1 - (1 - o.confidence) / tests) : 0;
  const found = [];
  const watch = [];
  for (const [g, b] of pairs)
    for (const kind of KINDS) {
      const k1 = g.kinds[kind]?.count || 0;
      const k0 = b.kinds[kind]?.count || 0;
      const r1 = k1 / g.runs;
      const r0 = k0 / b.runs;
      if (r1 <= r0 || k1 < o.minCount) continue;
      prepare(g);
      const k = g.kinds[kind];
      const lower = lowerBound(k1, g.runs, k0, b.runs, z);
      // Largest share of the rise above the baseline rate that one temporary group accounts for.
      // A group with many runs at the baseline rate adds no rise. Runs without an id count as one group.
      const excess = (count, total) => count - r0 * total;
      let most = k.unknown ? excess(k.unknown, g.unknown) : -Infinity;
      for (const [id, count] of k.distinct_groups) most = Math.max(most, excess(count, g.distinct_groups.get(id)));
      const share = most / excess(k1, g.runs);
      const f = {
        ...describe(g),
        kind,
        current: { runs: g.runs, count: k1, rate: round(r1), distinct_groups: k.distinct_groups.size },
        baseline: { runs: b.runs, count: k0, rate: round(r0) },
        increase: round(r1 - r0),
        lowerBound: round(lower),
        upperBound: round(upperBound(k1, g.runs, k0, b.runs, z)),
        problems: top(k.problems),
        browsers: top(k.browsers),
      };
      if (lower > 0 && share <= o.maxShare) found.push(f);
      else {
        f.reason = lower > 0 ? "concentrated_in_one_group" : "within_noise";
        watch.push(f);
      }
    }
  return { found, watch, tests };
}

const order = (a, b) => b.lowerBound - a.lowerBound || b.increase - a.increase;
const cohortId = (f) => Object.entries(f.cohort).map(([k, v]) => k + "=" + v).join(",") + "|" + f.kind;
// On a tie, the tool-scoped cohort first (easiest to reproduce), then fewer dimensions, then
// COHORT_DIMENSIONS order, then by name so the output is stable.
const rank = (f) => ("tool" in f.cohort ? 0 : 100) + f.dimensions.length * 10 + COHORT_DIMENSIONS.indexOf(f.dimensions.find((d) => d !== "tool"));
const cohortOrder = (a, b) => order(a, b) || rank(a) - rank(b) || (cohortId(a) < cohortId(b) ? -1 : cohortId(a) > cohortId(b) ? 1 : 0);

// Labels that imply each other (claude_ios, ios, iphone) slice out the same runs. Cohorts with
// identical counts in both windows are folded into the first, listed under `aliases`.
function fold(list) {
  const kept = new Map();
  for (const f of list) {
    const sig = [f.kind, f.current.runs, f.current.count, f.baseline.runs, f.baseline.count, f.current.distinct_groups].join("|");
    const first = kept.get(sig);
    if (first) (first.aliases ??= []).push(f.cohort);
    else kept.set(sig, f);
  }
  return [...kept.values()];
}

/**
 * Rank increases in failed, blocked and timeout rates per tool and surface.
 * Only groups with enough runs and distinct temporary groups in both windows are compared, the
 * confidence level is split across every comparison (Bonferroni), and a rise
 * driven mostly by one temporary group (more than maxShare of the excess over the
 * baseline rate) is reported as a watch item, not a regression.
 *
 * `cohorts` repeats the test for web and panel runs sliced by COHORT_SPECS (one dimension
 * across tools, the tool with one dimension, three device pairs), with the same minimums and
 * its own Bonferroni family. A cohort that holds every run of its parent in both windows is
 * left out as a repeat, and cohorts with identical counts are folded into one entry with
 * `aliases`. Each list keeps the maxCohorts entries with the highest lower bound.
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
  const base = compare(comparable, o, (g) => ({ tool: g.tool, surface: g.surface, cohort: { tool: g.tool, surface: g.surface } }));
  for (const f of base.found) f.advice = advice(f);

  const cohortPairs = [];
  let cohortSkipped = 0, repeats = 0;
  for (const c of now.cohortList) {
    const key = c.spec + Object.values(c.cohort).map((v) => "\u0001" + v).join("");
    const b = before.cohorts.get(key);
    const enough = (x) => x && x.runs >= o.minRuns && enoughGroups(x, o.minGroupIds);
    if (!enough(c) || !enough(b)) { cohortSkipped++; continue; }
    if (c.runs === parentRuns(now, c) && b.runs === parentRuns(before, b)) { repeats++; continue; }
    cohortPairs.push([c, b]);
  }
  const sliced = compare(cohortPairs, o, (c) => ({ cohort: { ...c.cohort }, dimensions: [...TRACKED[c.spec]] }), materialize);
  for (const f of sliced.found) f.advice = cohortAdvice(f);
  const cohortFound = fold(sliced.found.sort(cohortOrder));
  const cohortWatch = fold(sliced.watch.sort(cohortOrder));
  return {
    regressions: base.found.sort(order),
    watch: base.watch.sort(order),
    compared: comparable.length,
    skipped,
    cohorts: {
      regressions: cohortFound.slice(0, o.maxCohorts),
      watch: cohortWatch.slice(0, o.maxCohorts),
      compared: cohortPairs.length,
      skipped: cohortSkipped,
      repeats,
      tests: sliced.tests,
      capped: Math.max(0, cohortFound.length - o.maxCohorts) + Math.max(0, cohortWatch.length - o.maxCohorts),
    },
    method: {
      ...o,
      tests: base.tests,
      cohort_specs: COHORT_SPECS.map((s) => s.join("×")),
      note: "Screening estimates assume independent runs. Repeated visits may be correlated. An unfinished run can mean late or lost telemetry, and a run that ends before a model loads has no backend, gpu_vendor or model label. Cohorts overlap, so one cause can show in several. Reproduce before attributing a cause.",
    },
  };
}

// Interval helpers shared with scripts/analytics/diagnostics-summary.mjs.
export { quantile, wilson, lowerBound };
