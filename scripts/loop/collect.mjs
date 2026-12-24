#!/usr/bin/env node
// Turn the output files existing gates already write into score records (contracts.mjs).
// Each adapter is pure: it takes a parsed report plus the commit and time it describes and
// returns validated scores. It throws on a missing or malformed field, never guesses a pass.
// Only numbers and fixed labels leave a report; transcripts, titles, file paths and error
// text stay behind.
//
//   npm run score:collect -- bench [dist/bench-<port>/results.json ...]
//   npm run score:collect -- mcp-perf <dist/mcp-perf/<sha>.json ...>
//   npm run score:collect -- fleet <dist/fleet/<id> | .../summary.json ...>
//   npm run score:collect -- local-package [dist/local-package/report-<os>-<arch>.json ...]
//   npm run score:collect -- voice <quick.json> <sweep.json> <bench.json>
//   npm run score:collect -- qa [dist/qa-<port>/results.json ...]
//   npm run score:collect -- --all            every known output under dist/
//   options: --dry-run (print, do not write)  --json  --dir <scores dir>  --commit <sha>
import { execFileSync } from "node:child_process";
import { recordPackageCoverage } from "./package-coverage.mjs";
import { benchScores } from "../bench/scores.mjs";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { guardArgs, isMain } from "../args.mjs";
import { score, validateScore, appendScores, envLabels, LABEL, SCORES_DIR } from "./contracts.mjs";
import { checkLatency, gate, MODES } from "../voice/gate.mjs";
import { flowLabel, toolsFor } from "../qa/flows.mjs";
import { DISCOVERY_SETS } from "../../tests/discovery-sets.mjs";

const isObject = v => v !== null && typeof v === "object" && !Array.isArray(v);
const bad = (what, why) => { throw Error(`Malformed ${what}: ${why}`); };
const num = (v, what) => (typeof v === "number" && Number.isFinite(v) ? v : bad(what, "expected a finite number, got " + JSON.stringify(v)));
const int = (v, what) => (Number.isSafeInteger(v) && v >= 0 ? v : bad(what, "expected a whole count, got " + JSON.stringify(v)));
const time = (v, what) => (typeof v === "string" && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : bad(what, "expected an ISO time"));
const sha = (v, what) => (typeof v === "string" && /^[0-9a-f]{7,40}$/.test(v) ? v : bad(what, "expected a git sha, got " + JSON.stringify(v)));
const bool = (v, what) => (typeof v === "boolean" ? v : bad(what, "expected true or false"));
// A fixed label from a name the report controls; falls back when the name is not label-safe.
const slug = (s, fallback) => {
  const v = String(s ?? "").toLowerCase().replace(/[^a-z0-9_.:-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
  return LABEL.test(v) ? v : fallback;
};
const round = (v, d = 4) => Math.round(v * 10 ** d) / 10 ** d;

// Shared score builder for one report: fixes commit, time and host, optionally the environment
// of the machine that ran it (a fleet host or another OS), then re-validates.
function builder({ git, at, host, env, source = "local", run_id }) {
  return fields => {
    const r = score({ source, host, at, git, run_id, ...fields });
    if (env) {
      const base = envLabels(host);
      r.env = { ...base, ...Object.fromEntries(Object.entries(env).filter(([, v]) => v != null).map(([k, v]) => [k, slug(v, base[k])])) };
      validateScore(r);
    }
    return r;
  };
}

// ---------------------------------------------------------------- discovery

export const DISCOVERY_THRESHOLDS = { top1: 0.9, top3: 0.95 };
// What a metric of this set starts with: dev-10 -> dev10_top1_rate, holdout-v2 -> holdout_v2_top1_rate.
// The training set keeps bare names. Stored records use these names, so a change here loses their history.
export const discoveryPrefix = set => set === "queries" ? "" : set.replace(/^dev-/, "dev").replaceAll("-", "_") + "_";

/** Discovery benchmark totals → scores. `result` is what tests/discovery-bench.mjs measures.
 *  `thresholds` overrides the gate for the combined rates; `unsupported` (requests no tool can do) is info. */
export function fromDiscovery(result, { git, at = new Date().toISOString(), thresholds = DISCOVERY_THRESHOLDS } = {}) {
  if (!isObject(result)) bad("discovery result", "not an object");
  if (!Object.hasOwn(DISCOVERY_SETS, result.folder)) bad("discovery folder", JSON.stringify(result.folder));
  if (!Array.isArray(result.tools) || !result.tools.length) bad("discovery tools", "expected a nonempty list");
  const prefix = discoveryPrefix(result.folder);
  const s = builder({ git, at });
  const counts = (hits) => {
    const total = int(hits.total, "discovery total");
    if (!total) bad("discovery total", "no queries");
    const top1 = int(hits.top1, "discovery top1"), top3 = int(hits.top3, "discovery top3");
    if (top1 > top3 || top3 > total) bad("discovery hits", "expected top1 <= top3 <= total");
    return { top1, top3, total };
  };
  const rates = (hits, tool, threshold) => {
    const c = counts(hits);
    return ["top1", "top3"].map(k => s({ check: "discovery", tool, metric: prefix + k + "_rate", value: round(c[k] / c.total),
      unit: "ratio", better: "higher", n: c.total, ...(threshold && { threshold: { op: ">=", value: thresholds[k] } }) }));
  };
  const out = [];
  for (const t of result.tools) {
    if (!isObject(t) || !LABEL.test(t.id ?? "")) bad("discovery tool", "expected an id label");
    out.push(...rates(t, t.id, false));
  }
  if (result.unsupported != null) {
    const c = counts(result.unsupported);
    out.push(s({ check: "discovery", tool: null, metric: prefix + "unsupported_rate", value: round(c.top1 / c.total),
      unit: "ratio", better: "higher", n: c.total }));
  }
  out.push(...rates(result.combined ?? bad("discovery combined", "missing"), null, true));
  return out;
}

// ---------------------------------------------------------------- model bench

/** scripts/bench/run.mjs results.json → scores. Uses the bench's own naming (scripts/bench/scores.mjs), so
 *  scores collected from an old report match the ones a new bench run appends, and the budgets apply to both. */
export function fromBench(report) {
  if (!isObject(report) || !Array.isArray(report.results) || !report.results.length) bad("bench report", "no results");
  const git = { commit: sha(report.head, "bench head"), dirty: bool(report.dirty, "bench dirty") }, at = time(report.utc, "bench utc");
  return report.results.flatMap((row, i) => {
    if (!isObject(row) || typeof row.task !== "string" || !LABEL.test(row.task)) bad(`bench row ${i}`, "unknown task " + JSON.stringify(row?.task));
    slug(row.id, null) ?? bad(`bench row ${i}`, "missing adapter id");
    if (!row.error && !Array.isArray(row.scores)) bad(`bench row ${i}`, "missing scores");
    return benchScores(row, { git, at });
  });
}

// ---------------------------------------------------------------- MCP perf

const endpoint = path => slug(String(path).replace(/^\//, "").replace(/\//g, "-"), null) ?? bad("mcp-perf endpoint", JSON.stringify(path));
const methodLabel = k => slug(k.replace(/\//g, "_"), null);

/** scripts/bench/mcp-perf.mjs JSON → scores. Per tool calls carry the tool name; find_tool queries are pooled. */
export function fromMcpPerf(report, { commit } = {}) {
  if (!isObject(report) || report.schema !== 1 || !isObject(report.meta)) bad("mcp-perf report", "expected schema 1 with meta");
  const meta = report.meta;
  const s = builder({ git: { commit: sha(commit ?? meta.sha, "mcp-perf meta.sha"), dirty: bool(meta.dirty, "mcp-perf meta.dirty") }, at: time(meta.date, "mcp-perf meta.date") });
  const out = [];
  // Timings a run could not take (a cold call not measured, a panel that never got ready) are
  // null and score as skip; every other field must be a number.
  const add = (metric, value, unit, tool = null, extra, optional = false) => out.push(s({ check: "mcp-perf", tool, metric,
    value: optional && value == null ? null : round(num(value, "mcp-perf " + metric), 3), unit, better: "lower", ...extra }));
  const maybe = (metric, value, unit, tool = null, extra) => add(metric, value, unit, tool, extra, true);
  if (report.moduleInit) add("module_init.median_ms", report.moduleInit.medianMs, "ms");
  for (const [path, cases] of Object.entries(report.server ?? {})) {
    const ep = endpoint(path);
    const calls = [], queries = [];
    for (const [key, c] of Object.entries(cases)) {
      if (!isObject(c) || !isObject(c.bytes)) bad("mcp-perf case " + key, "missing timings or bytes");
      const call = /^tools\/call:([a-z0-9_]+):(.+)$/.exec(key);
      if (call) {
        calls.push(c);
        if (call[2].startsWith("q=")) { queries.push({ tool: call[1], c }); continue; } // query variants: pooled below
        const variant = slug(call[2], "case");
        add(`server.${ep}.call_${variant}.median_ms`, c.medianMs, "ms", call[1]);
        maybe(`server.${ep}.call_${variant}.cold_ms`, c.coldMs, "ms", call[1]);
        add(`server.${ep}.call_${variant}.gzip_bytes`, c.bytes.gzip, "bytes", call[1]);
        continue;
      }
      const method = methodLabel(key) ?? bad("mcp-perf case", JSON.stringify(key));
      add(`server.${ep}.${method}.median_ms`, c.medianMs, "ms");
      add(`server.${ep}.${method}.p95_ms`, c.p95Ms, "ms");
      maybe(`server.${ep}.${method}.cold_ms`, c.coldMs, "ms");
      add(`server.${ep}.${method}.gzip_bytes`, c.bytes.gzip, "bytes");
    }
    // Search queries pooled per tool (the query text never leaves the report): median of the
    // per-query warm medians and of the first calls in a fresh process.
    for (const tool of [...new Set(queries.map(q => q.tool))]) {
      const mine = queries.filter(q => q.tool === tool).map(q => q.c);
      const mid = xs => { const s = xs.filter(Number.isFinite).sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : null; };
      add(`server.${ep}.call_query.median_ms`, mid(mine.map(c => num(c.medianMs, "mcp-perf medianMs"))), "ms", tool, { n: mine.length });
      maybe(`server.${ep}.call_query.median_cold_ms`, mid(mine.map(c => c.coldMs)), "ms", tool, { n: mine.length });
    }
    if (calls.length) {
      add(`server.${ep}.tools_call.max_median_ms`, Math.max(...calls.map(c => num(c.medianMs, "mcp-perf medianMs"))), "ms", null, { n: calls.length });
      add(`server.${ep}.tools_call.max_raw_bytes`, Math.max(...calls.map(c => num(c.bytes.raw, "mcp-perf bytes.raw"))), "bytes", null, { n: calls.length });
    }
  }
  if (report.app) {
    const rates = meta.config?.rates;
    if (!Array.isArray(rates) || !rates.length) bad("mcp-perf meta.config.rates", "expected a list");
    for (const rate of rates) {
      const r = slug(rate + "x", null) ?? bad("mcp-perf rate", JSON.stringify(rate));
      for (const kind of ["app", "directory"]) {
        const rows = Object.entries(report.app).filter(([k]) => k.startsWith(kind + "|"));
        if (!rows.length) continue;
        let notReady = 0;
        for (const [key, c] of rows) {
          const sample = c?.[rate + "x"];
          if (!isObject(sample)) bad("mcp-perf app case " + key, "missing " + rate + "x");
          const tool = slug(key.split("|")[1], null);
          notReady += sample.notReady ?? 0;
          if (tool === "default") continue;
          maybe(`app.${kind}.${r}.ready_ms`, sample.readyMs, "ms", tool);
        }
        const med = f => {
          const xs = rows.map(([, c]) => c[rate + "x"][f]).filter(Number.isFinite).sort((a, b) => a - b);
          return xs.length ? xs[Math.floor(xs.length / 2)] : null;
        };
        for (const [f, metric] of [["fcpMs", "fcp_ms"], ["readyMs", "ready_ms"], ["longTaskMs", "long_task_ms"]])
          maybe(`app.${kind}.${r}.median_${metric}`, med(f), "ms", null, { n: rows.length });
        add(`app.${kind}.${r}.not_ready`, notReady, "count", null, { threshold: { op: "<=", value: 0 } });
      }
    }
  }
  const runFields = { voice: ["firstAudioMs", "synthesisDoneMs", "voiceReadyMs"], transcribe: ["firstTextMs", "totalMs"] };
  for (const [tool, fields] of Object.entries(runFields)) {
    if (!report[tool]) continue;
    for (const run of ["cold", "reload", "warm"]) {
      const v = report[tool][run];
      if (!v) continue;
      for (const f of fields) maybe(`${tool}.${run}.${slug(f.replace(/Ms$/, "").replace(/[A-Z]/g, c => "_" + c), f)}_ms`, v[f], "ms", tool);
      add(`${tool}.${run}.error`, v.error ? 1 : 0, "bool", tool, { threshold: { op: "==", value: 0 } });
    }
  }
  if (!out.length) bad("mcp-perf report", "no measured sections");
  return out;
}

// ---------------------------------------------------------------- fleet

const FLEET_TIME = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(\d{3})Z/;
const fleetTime = id => { const m = FLEET_TIME.exec(id ?? ""); return m ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}.${m[7]}Z` : null; };

/** One host's fleet receipt (hosts/<target>/report.json or a summary result) → scores. */
export function fromFleetHost(job, target, receipt) {
  if (!isObject(job) || typeof job.suite !== "string") bad("fleet job", "missing suite");
  const host = slug(target, null) ?? bad("fleet target", JSON.stringify(target));
  if (!isObject(receipt) || !["passed", "failed", "blocked"].includes(receipt.status)) bad(`fleet receipt for ${host}`, "unknown status");
  const at = time(receipt.finished ?? receipt.started ?? fleetTime(job.id), `fleet ${host} time`);
  const hw = receipt.hardware;
  const s = builder({ git: { commit: sha(job.commit, "fleet job.commit"), dirty: bool(job.dirty, "fleet job.dirty") }, at, host,
    source: "fleet", run_id: slug(job.id, undefined), env: isObject(hw) ? { os: hw.os, arch: hw.arch, node: String(hw.node ?? "").replace(/^v/, "") || null } : null });
  const check = "fleet." + (slug(job.suite, null) ?? bad("fleet suite", JSON.stringify(job.suite)));
  const out = [s({ check, metric: "host_passed", value: receipt.status === "passed" ? 1 : 0, unit: "bool", better: "higher", threshold: { op: "==", value: 1 } })];
  // A host that could not start (SSH refused, no receipt) has no runs.
  const runs = receipt.status === "blocked" && receipt.runs == null ? [] : receipt.runs;
  if (!Array.isArray(runs)) bad(`fleet receipt for ${host}`, "runs is not a list");
  if (receipt.status === "passed" && !runs.length) bad(`fleet receipt for ${host}`, "passed with no runs");
  for (const [i, run] of runs.entries()) {
    if (!isObject(run)) bad(`fleet ${host} run ${i}`, "not an object");
    const total = int(run.total, `fleet ${host} run ${i} total`), seed = int(run.seed, `fleet ${host} run ${i} seed`);
    const failed = Array.isArray(run.failed) ? run.failed.length : bad(`fleet ${host} run ${i}`, "failed is not a list");
    const missing = Array.isArray(run.missing) ? run.missing.length : bad(`fleet ${host} run ${i}`, "missing is not a list");
    out.push(s({ check, metric: "passed", value: int(run.passed, `fleet ${host} run ${i} passed`), unit: "count", better: "higher", n: total, seed, threshold: { op: ">=", value: total } }));
    out.push(s({ check, metric: "failed", value: failed, unit: "count", better: "lower", n: total, seed, threshold: { op: "<=", value: 0 } }));
    out.push(s({ check, metric: "missing", value: missing, unit: "count", better: "lower", seed, threshold: { op: "<=", value: 0 } }));
    if (run.durationMs != null) out.push(s({ check, metric: "duration_ms", value: num(run.durationMs, `fleet ${host} duration`), unit: "ms", better: "lower", seed }));
  }
  return out;
}

/** dist/fleet/<id>/summary.json → scores for every host. */
export function fromFleetSummary(summary) {
  if (!isObject(summary) || !isObject(summary.job) || !Array.isArray(summary.results) || !summary.results.length)
    bad("fleet summary", "expected job and a nonempty results list");
  return summary.results.flatMap(r => fromFleetHost(summary.job, r?.target, r));
}

// ---------------------------------------------------------------- local package

const PACKAGE_GROUPS = new Set(["cli", "mcp", "cache", "npm"]);

/** scripts/verify-local-package.mjs report → per-step timings against budgets, plus check counts. */
export function fromLocalPackage(report, { git } = {}) {
  if (!isObject(report) || !Array.isArray(report.perf) || !Array.isArray(report.checks) || !isObject(report.environment))
    bad("local-package report", "expected perf, checks and environment");
  if (!["pass", "fail"].includes(report.result)) bad("local-package report", "unfinished run (no result)");
  if (report.git) {
    if (git && git.commit !== report.git.commit) bad("local-package report", "commit mismatch");
    git = report.git;
  }
  const env = report.environment;
  const s = builder({ git, at: time(report.finishedAt ?? report.startedAt, "local-package time"),
    run_id: report.options?.["skip-models"] ? "quick" : "full",
    env: { os: env.platform, arch: env.arch, node: String(env.node ?? "").replace(/^v/, "") || null } });
  const out = [];
  for (const [i, p] of report.perf.entries()) {
    if (!isObject(p) || typeof p.key !== "string") bad(`local-package perf ${i}`, "missing key");
    const metric = slug(p.key, null) ?? bad(`local-package perf ${i}`, "key is not a label");
    const [head, label] = [p.key.split(".")[0], p.key.split(":")[1]];
    const tool = PACKAGE_GROUPS.has(head) ? (label ? slug(label, null) : null) : slug(head, null);
    const rtf = p.key.split(":")[0].endsWith(".rtf");
    const budget = p.budget == null ? null : num(p.budget, `local-package ${p.key} budget`);
    out.push(s({ check: "local-package", tool, metric, value: num(p.value, `local-package ${p.key} value`), unit: rtf ? "x" : "ms", better: "lower",
      ...(budget != null && { threshold: { op: "<=", value: budget } }) }));
  }
  const counts = { pass: 0, fail: 0, skip: 0 };
  for (const c of report.checks) {
    if (!Object.hasOwn(counts, c?.status)) bad("local-package check", "unknown status " + JSON.stringify(c?.status));
    counts[c.status]++;
  }
  out.push(s({ check: "local-package", metric: "checks_passed", value: counts.pass, unit: "count", better: "higher" }));
  out.push(s({ check: "local-package", metric: "checks_failed", value: counts.fail, unit: "count", better: "lower", threshold: { op: "<=", value: 0 } }));
  out.push(s({ check: "local-package", metric: "checks_skipped", value: counts.skip, unit: "count", better: "lower" }));
  recordPackageCoverage(report, out);
  if (report.result === "fail" && !counts.fail) bad("local-package report", "failed with no failing check");
  return out;
}

// ---------------------------------------------------------------- Voice QA

const STAT_RANKS = ["p50", "p95"];

/** One scripts/voice/qa.mjs receipt → passed counts, and latency ranks for a bench receipt. */
export function fromVoiceReceipt(r) {
  if (!isObject(r) || !MODES.includes(r.mode)) bad("voice receipt", "mode is not quick, sweep or bench");
  if (!/^[0-9a-f]{40}$/.test(r.commit ?? "")) bad("voice receipt", "no full commit sha");
  const s = builder({ git: { commit: r.commit, dirty: bool(r.dirty, "voice receipt dirty") }, at: time(r.started, "voice receipt started") });
  const required = int(r.required, "voice receipt required");
  const out = [s({ check: "voice-qa", tool: "voice", metric: r.mode + ".passed", value: int(r.passed, "voice receipt passed"), unit: "count", better: "higher",
    n: required, threshold: { op: ">=", value: required } })];
  if (r.mode !== "bench") return out;
  const problems = checkLatency(r.latency);
  if (problems.length) bad("voice bench latency", problems[0]);
  const phases = Object.entries(r.latency.navigation).map(([k, v]) => ["navigation." + k, v]);
  for (const group of ["warm", "not_warm"])
    if (r.latency[group]) phases.push(...Object.entries(r.latency[group]).map(([k, v]) => [group + "." + (k === "ms" ? "play" : k), v]));
  for (const [phase, stat] of phases) {
    const name = slug(phase, null) ?? bad("voice latency phase", JSON.stringify(phase));
    for (const rank of STAT_RANKS)
      out.push(s({ check: "voice-qa", tool: "voice", metric: `bench.${name}.${rank}_ms`, value: num(stat[rank], name + " " + rank), unit: "ms", better: "lower", n: stat.n }));
  }
  return out;
}

/** voice/gate.mjs result → its verdict as scores, at the commit it checked. */
export function fromVoiceGate(result, { git, at = new Date().toISOString() } = {}) {
  if (!isObject(result) || typeof result.ok !== "boolean" || !Array.isArray(result.problems)) bad("voice gate result", "expected ok and problems");
  const s = builder({ git, at });
  return [
    s({ check: "voice-gate", tool: "voice", metric: "ok", value: result.ok ? 1 : 0, unit: "bool", better: "higher", threshold: { op: "==", value: 1 } }),
    s({ check: "voice-gate", tool: "voice", metric: "problems", value: result.problems.length, unit: "count", better: "lower", threshold: { op: "<=", value: 0 } }),
  ];
}

// ---------------------------------------------------------------- browser QA

export const QA_OUTCOMES = ["expected", "unexpected", "flaky", "skipped"];

/** One Playwright run → per-flow and per-tool counts. Each test is { flow, tools, outcome, duration_ms }
 *  with Playwright's outcome. A flow or tool with no test that ran scores skip, never pass. */
export function fromQaTests(tests, { git, at = new Date().toISOString(), run_id } = {}) {
  if (!Array.isArray(tests) || !tests.length) bad("qa run", "no tests");
  const s = builder({ git, at, run_id: run_id && LABEL.test(run_id) ? run_id : undefined });
  const groups = new Map();
  const add = (check, tool, t) => {
    const k = check + "|" + (tool ?? "-");
    const g = groups.get(k) ?? { check, tool, expected: 0, unexpected: 0, flaky: 0, skipped: 0, ms: 0 };
    g[t.outcome]++;
    g.ms += t.duration_ms;
    groups.set(k, g);
  };
  for (const [i, t] of tests.entries()) {
    if (!isObject(t) || !QA_OUTCOMES.includes(t.outcome)) bad(`qa test ${i}`, "unknown outcome " + JSON.stringify(t?.outcome));
    const check = "qa." + (slug(t.flow, null) ?? bad(`qa test ${i}`, "flow is not a label"));
    if (!LABEL.test(check)) bad(`qa test ${i}`, "flow label too long");
    num(t.duration_ms, `qa test ${i} duration`);
    add(check, null, t);
    for (const tool of t.tools ?? []) add(check, slug(tool, null) ?? bad(`qa test ${i}`, "tool is not a label"), t);
  }
  const out = [];
  for (const g of groups.values()) {
    const ran = g.expected + g.unexpected + g.flaky, total = ran + g.skipped;
    const counted = v => (ran ? v : null);
    out.push(s({ check: g.check, tool: g.tool, metric: "passed", value: counted(g.expected + g.flaky), unit: "count", better: "higher", n: ran, threshold: { op: ">=", value: ran } }));
    out.push(s({ check: g.check, tool: g.tool, metric: "failed", value: counted(g.unexpected), unit: "count", better: "lower", n: ran, threshold: { op: "<=", value: 0 } }));
    out.push(s({ check: g.check, tool: g.tool, metric: "flaky", value: counted(g.flaky), unit: "count", better: "lower", n: ran }));
    out.push(s({ check: g.check, tool: g.tool, metric: "skipped", value: g.skipped, unit: "count", better: "none", n: total }));
    out.push(s({ check: g.check, tool: g.tool, metric: "duration_ms", value: round(g.ms, 0), unit: "ms", better: "none", n: total }));
  }
  return out;
}

function visitQa(group, out, titles = []) {
  // Describe titles above each spec; the file-level suite's title is the file name.
  const path = group.title && !group.title.endsWith(".spec.mjs") ? [...titles, group.title] : titles;
  for (const spec of group.specs || []) out.push({ ...spec, describes: path });
  for (const sub of group.suites || []) visitQa(sub, out, path);
}

/** A Playwright JSON report (dist/qa*\/results.json) → the tests fromQaTests reads. */
export function qaTestsFromReport(report, tools = new Map()) {
  if (!isObject(report) || !Array.isArray(report.suites)) bad("qa report", "expected Playwright JSON with suites");
  const specs = [];
  for (const suite of report.suites) visitQa(suite, specs);
  return specs.flatMap(spec => {
    const flow = flowLabel(String(spec.file ?? bad("qa spec", "missing file")));
    const tags = [...new Set((spec.tags || []).map(t => t.replace(/^@/, "").toLowerCase()))];
    const found = [...toolsFor(tags, flow, tools, spec.describes)].sort();
    return (spec.tests || []).map(t => ({ flow, tools: found, outcome: t.status,
      duration_ms: (t.results || []).reduce((sum, r) => sum + (Number.isFinite(r.duration) ? r.duration : 0), 0) }));
  });
}

// ---------------------------------------------------------------- CLI

const readJson = path => {
  let text;
  try { text = readFileSync(path, "utf8"); } catch (e) { throw Error(`Cannot read ${path} (${e.code || e.message})`); }
  try { return JSON.parse(text); } catch { throw Error(`${path} is not valid JSON`); }
};
const ls = (dir, re) => (existsSync(dir) ? readdirSync(dir).filter(f => re.test(f)).map(f => join(dir, f)) : []);
const git = (...args) => execFileSync("git", ["--no-optional-locks", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const fullSha = short => { try { return git("rev-parse", "--verify", "--quiet", short + "^{commit}"); } catch { return short; } };
const headState = () => ({ commit: git("rev-parse", "HEAD"), dirty: !!git("status", "--porcelain", "--untracked-files=no") });

const DEFAULTS = {
  bench: () => ls("dist", /^bench-\d+$/).map(d => join(d, "results.json")).filter(existsSync),
  "mcp-perf": () => ls("dist/mcp-perf", /\.json$/),
  fleet: () => ls("dist/fleet", /./).filter(d => statSync(d).isDirectory()),
  "local-package": () => ls("dist/local-package", /^report-.*\.json$/),
  voice: () => ls("dist", /^qa(-\d+)?$/).flatMap(d => MODES.map(m => join(d, `voice-${m}.json`))).filter(existsSync),
  qa: () => ls("dist", /^qa(-\d+)?$/).map(d => join(d, "results.json")).filter(existsSync),
};

function fleetFiles(path) {
  if (path.endsWith(".json")) return fromFleetSummary(readJson(path));
  if (existsSync(join(path, "summary.json"))) return fromFleetSummary(readJson(join(path, "summary.json")));
  // A run still in progress or interrupted: per-host reports with the job from qa-run.json.
  const hosts = ls(join(path, "hosts"), /./).filter(d => existsSync(join(d, "report.json")));
  if (!hosts.length) throw Error(`${path} has no summary.json and no hosts/*/report.json`);
  const job = readJson(join(path, "qa-run.json"));
  return hosts.flatMap(d => fromFleetHost(job, d.split("/").at(-1), readJson(join(d, "report.json"))));
}

/** Scores for one kind of gate output. `paths` empty means the default locations. Each file is
 *  converted on its own: a malformed one lands in `errors` (never skipped quietly) and the rest
 *  still convert. */
export function collect(kind, paths, { commit, voiceGate = true, tools = new Map() } = {}) {
  if (!Object.hasOwn(DEFAULTS, kind)) throw Error(`Unknown kind ${JSON.stringify(kind)}. Use ${Object.keys(DEFAULTS).join(", ")}.`);
  const files = paths.length ? paths : DEFAULTS[kind]();
  const records = [], errors = [];
  const each = convert => {
    for (const file of files) {
      try { records.push(...convert(file)); } catch (e) { errors.push({ file, message: e.message }); }
    }
  };
  if (!files.length) return { files, records, errors };
  if (kind === "bench") each(f => fromBench(readJson(f)));
  if (kind === "mcp-perf") each(f => { const r = readJson(f); return fromMcpPerf(r, { commit: commit ?? (typeof r?.meta?.sha === "string" ? fullSha(r.meta.sha) : undefined) }); });
  if (kind === "fleet") each(fleetFiles);
  if (kind === "local-package") {
    // Only legacy reports need an inferred commit. They cannot establish coverage.
    const state = commit ? { commit, dirty: false } : headState();
    each(f => {
      const report = readJson(f);
      return fromLocalPackage(report, { git: !commit && report.git ? report.git : state });
    });
  }
  if (kind === "qa") {
    // The JSON report does not record its commit either; it describes the checkout's HEAD.
    const state = commit ? { commit, dirty: false } : headState();
    each(f => {
      const r = readJson(f);
      const at = typeof r?.stats?.startTime === "string" ? time(r.stats.startTime, "qa startTime") : undefined;
      return fromQaTests(qaTestsFromReport(r, tools), { git: state, at, run_id: r?.config?.metadata?.qa_run });
    });
  }
  if (kind === "voice") {
    each(f => fromVoiceReceipt(readJson(f)));
    // The gate's own verdict when a full set is named: one quick, one sweep, one bench.
    if (voiceGate && files.length === MODES.length) {
      const read = files.map(path => { try { return { path, text: readFileSync(path, "utf8") }; } catch (error) { return { path, error }; } });
      const mtime = p => { try { return statSync(p).mtimeMs; } catch { return Date.now(); } };
      const state = headState();
      const g = gate(read, { head: state.commit, cleanTree: !git("status", "--porcelain") });
      records.push(...fromVoiceGate(g, { git: state, at: new Date(Math.max(...files.map(mtime))).toISOString() }));
    }
  }
  return { files, records, errors };
}

/** Append, grouped by commit, skipping records already stored byte for byte (so a rerun is idempotent). */
export function store(records, { dir = SCORES_DIR } = {}) {
  const byCommit = new Map();
  for (const r of records) byCommit.set(r.commit, [...(byCommit.get(r.commit) ?? []), r]);
  const written = [];
  for (const [commit, rs] of byCommit) {
    const file = join(dir, commit + ".jsonl");
    const seen = new Set(existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : []);
    const fresh = rs.filter(r => { const line = JSON.stringify(r); if (seen.has(line)) return false; seen.add(line); return true; });
    if (fresh.length) appendScores(fresh, { dir });
    written.push({ commit, file, added: fresh.length, skipped: rs.length - fresh.length });
  }
  return written;
}

const USAGE = `Usage: npm run score:collect -- <${Object.keys(DEFAULTS).join("|")}> [file ...] [--dry-run] [--json] [--dir ${SCORES_DIR}] [--commit <sha>]
       npm run score:collect -- --all [--dry-run] [--json]
Reads existing gate output and appends score records to ${SCORES_DIR}/<commit>.jsonl.
With no files, reads the default locations under dist/. A malformed file is an error.`;

export function main(argv, { log = console.log, error = console.error, tools } = {}) {
  let values, positionals;
  try {
    ({ values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: {
      all: { type: "boolean" }, "dry-run": { type: "boolean" }, json: { type: "boolean" }, dir: { type: "string" },
      commit: { type: "string" } } }));
  } catch (e) { error(e.message + "\n\n" + USAGE); return 2; }
  const [kind, ...paths] = positionals;
  if (values.all ? positionals.length : !kind) { error(USAGE); return 2; }
  if (values.commit && !/^[0-9a-f]{7,40}$/.test(values.commit)) { error("--commit needs a git sha"); return 2; }
  const kinds = values.all ? Object.keys(DEFAULTS) : [kind];
  const report = [], records = [], errors = [];
  try {
    for (const k of kinds) {
      // --all never runs the voice gate: receipts lying around may be from unrelated runs.
      const r = collect(k, values.all ? [] : paths, { commit: values.commit, voiceGate: !values.all, tools });
      if (!values.all && !r.files.length) throw Error(`No ${k} output found in its default location. Run the gate first or pass a file.`);
      report.push({ kind: k, files: r.files.length, records: r.records.length, errors: r.errors.length });
      records.push(...r.records);
      errors.push(...r.errors.map(e => ({ kind: k, ...e })));
    }
  } catch (e) { error("score:collect failed: " + e.message); return 1; }
  const written = values["dry-run"] ? [] : store(records, { dir: values.dir ?? SCORES_DIR });
  if (values.json) log(JSON.stringify(values["dry-run"] ? { kinds: report, errors, records } : { kinds: report, errors, written }, null, 2));
  else {
    for (const r of report) log(`${r.kind.padEnd(14)} ${r.files} file${r.files === 1 ? "" : "s"}, ${r.records} score${r.records === 1 ? "" : "s"}` +
      (r.errors ? `, ${r.errors} unreadable` : ""));
    for (const w of written) log(`  ${w.file}: +${w.added}${w.skipped ? `, ${w.skipped} already stored` : ""}`);
    const failing = records.filter(r => r.verdict === "fail");
    if (failing.length) log(`${failing.length} score${failing.length === 1 ? "" : "s"} fail their threshold: ` +
      [...new Set(failing.map(r => `${r.check}${r.tool ? "/" + r.tool : ""} ${r.metric}`))].slice(0, 8).join(", "));
    if (values["dry-run"]) log("Dry run: nothing written.");
  }
  // A file that could not be converted fails the command, after the good ones are stored.
  for (const e of errors) error(`score:collect: ${e.file}: ${e.message}`);
  return errors.length ? 1 : 0;
}

if (isMain(import.meta)) {
  guardArgs("score:collect", USAGE);
  const argv = process.argv.slice(2);
  // Browser QA scores name tools from the registry; load it only when QA reports are read.
  const tools = argv.includes("qa") || argv.includes("--all")
    ? await import("../qa/flows.mjs").then(m => m.toolIndex()).catch(() => new Map()) : new Map();
  process.exitCode = main(argv, { tools });
}
