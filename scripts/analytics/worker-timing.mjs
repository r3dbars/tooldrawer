// Where server time goes: Worker CPU, wall and request time per script from Cloudflare's Workers
// analytics (GraphQL), and the Worker's own upstream waits from Analytics Engine (the
// "upstream" rows in docs/telemetry-reference.md#worker-clock). The queries behind the cf-worker-timing
// dataset, and a reader that turns a p95 rise into a shared finding.
//
//   npm run analytics:worker-timing -- dist/telemetry/cf-worker-timing.json [--findings-out f] [--fail-on high] [--json]
//   npm run analytics:worker-timing -- --query [--since 24h] [--baseline]
//
// MCP handlers wait on no I/O, so the Worker clock reads 0 for them; Cloudflare measures CPU
// time outside the isolate, so these quantiles are the measured alternative. They cover every
// route of the script: Cloudflare does not split them by path.
import { guardArgs, isMain } from "../args.mjs";
import { LATENCY_MIN_MS, LATENCY_RISE, LATENCY_MEDIUM, MIN_RUNS } from "./findings.mjs";
import { makeFinding, readerCli, label } from "./edge-findings.mjs";

export const WORKER_TIMING_COLUMNS = ["period", "metric", "route", "upstream", "samples", "p50_ms", "p95_ms", "p99_ms", "mean_ms", "errors"];
export const WORKER_SCRIPT = "tooldrawer";
export const UPSTREAM_LIMIT = 1000;
// The smallest p95 rise worth a finding, per measure. CPU is a few milliseconds per request, so
// its floor is low; wall and request time include upstream waits; upstreams are network calls.
export const RISE_FLOOR_MS = { cpu: 5, wall: 50, request: 50, upstream: LATENCY_MIN_MS, upstream_sum: 50 };
const SINCE = /^(\d{1,4})([mhd])$/;
const MINUTES = { m: 1, h: 60, d: 1440 };
// Route categories with a fixed path to try.
const ROUTE_PATH = { youtube: "/youtube", sample: "/", home: "/", events: "/", discovery: "/llms.txt" };

// Workers invocations for one script and window. Quantiles are microseconds. Read-only.
export const WORKER_GRAPHQL = `query WorkerTiming($account: String!, $script: String!, $from: Time!, $to: Time!) {
  viewer {
    accounts(filter: { accountTag: $account }) {
      workersInvocationsAdaptive(limit: 10, filter: { scriptName: $script, datetime_geq: $from, datetime_lt: $to }) {
        dimensions { scriptName }
        sum { requests errors wallTime }
        quantiles {
          cpuTimeP50 cpuTimeP95 cpuTimeP99
          wallTimeP50 wallTimeP95 wallTimeP99
          requestDurationP50 requestDurationP95 requestDurationP99
        }
      }
    }
  }
}`;

// Analytics Engine returns numeric strings too. Keep missing measurements separate from zero.
function num(value) {
  const n = typeof value === "string" && value.trim() ? Number(value) : value;
  return Number.isFinite(n) && n >= 0 ? n : null;
}
const ms = us => num(us) == null ? null : Math.round(us) / 1000;

// The GraphQL reply for one window as dataset rows: cpu, wall and request.
export function workerRows(period, groups) {
  const g = (Array.isArray(groups) ? groups : []).filter(x => x?.sum && x?.quantiles);
  if (!g.length) return [];
  if (g.length !== 1) throw Error("Expected one script group, got " + g.length);
  const { sum, quantiles: q } = g[0];
  const requests = num(sum.requests), errors = num(sum.errors), wall = num(sum.wallTime);
  const mean = requests && wall != null ? ms(wall / requests) : null;
  return [
    [period, "cpu", "all", "worker", requests, ms(q.cpuTimeP50), ms(q.cpuTimeP95), ms(q.cpuTimeP99), null, errors],
    [period, "wall", "all", "worker", requests, ms(q.wallTimeP50), ms(q.wallTimeP95), ms(q.wallTimeP99), mean, errors],
    [period, "request", "all", "worker", requests, ms(q.requestDurationP50), ms(q.requestDurationP95), ms(q.requestDurationP99), null, errors],
  ];
}

// Read-only Analytics Engine SQL for the Worker's upstream rows in one window. Audit probes and
// local builds are left out. Weighted by _sample_interval for sampling. Request rows give
// quantiles per request; minute rows give sums, so only their mean is meaningful.
export function upstreamTimingQuery({ since = "24h", period = "current", baselineDays = 7 } = {}) {
  const m = SINCE.exec(since);
  if (!m) throw Error("--since takes a number and m, h or d, for example 24h");
  if (!Number.isInteger(baselineDays) || baselineDays < 1 || baselineDays > 30) throw Error("baselineDays takes 1 to 30");
  const minutes = Number(m[1]) * MINUTES[m[2]];
  const time = period === "current" ? [`timestamp >= now() - INTERVAL '${minutes}' MINUTE`]
    : period === "baseline" ? [`timestamp >= now() - INTERVAL '${minutes + baselineDays * 1440}' MINUTE`, `timestamp < now() - INTERVAL '${minutes}' MINUTE`]
    : null;
  if (!time) throw Error("period is current or baseline");
  return [
    `-- ToolDrawer Worker upstream waits, ${period} window. Weighted for sampling. Labels and numbers only.`,
    "SELECT blob2 AS route, blob3 AS upstream, blob10 AS shape,",
    "       sum(_sample_interval) AS rows_n,",
    "       sum(_sample_interval * double2) AS waits,",
    "       sum(_sample_interval * double1) AS wait_ms_sum,",
    "       sum(if(blob4 != '2xx', _sample_interval, 0)) AS not_ok,",
    "       quantileExactWeighted(0.5)(double1, _sample_interval) AS p50_ms,",
    "       quantileExactWeighted(0.95)(double1, _sample_interval) AS p95_ms,",
    "       quantileExactWeighted(0.99)(double1, _sample_interval) AS p99_ms",
    "FROM tooldrawer_mcp",
    "WHERE " + [...time, "index1 = 'server'", "blob1 = 'upstream'", "blob9 NOT LIKE 'audit-%'", "blob9 != 'local'"].join("\n  AND "),
    "GROUP BY route, upstream, shape",
    "ORDER BY rows_n DESC",
    `LIMIT ${UPSTREAM_LIMIT}`,
  ].join("\n");
}

// Analytics Engine rows for one window as dataset rows: upstream (per request) and upstream_sum.
export function upstreamRows(period, data) {
  const out = [];
  for (const r of Array.isArray(data) ? data : []) {
    const route = label(r.route) ?? "other", upstream = label(r.upstream) ?? "other";
    const n = num(r.rows_n), waits = num(r.waits), sum = num(r.wait_ms_sum), notOk = num(r.not_ok);
    if (r.shape === "request")
      out.push([period, "upstream", route, upstream, n, num(r.p50_ms), num(r.p95_ms), num(r.p99_ms), n && sum != null ? sum / n : null, notOk]);
    else if (r.shape === "minute")
      out.push([period, "upstream_sum", route, upstream, waits, null, null, null, waits && sum != null ? sum / waits : null, notOk]);
  }
  return out;
}

const fmt = v => num(v) == null ? "-" : String(v >= 100 ? Math.round(v) : Math.round(v * 100) / 100);

// A p95 (or, for summed waits, mean) that rose past its floor and by a quarter, with 30 samples in
// each window. Medium at half again. There is no interval on a percentile, so never high.
export function workerTimingFindings({ rows, skipped = 0, window }) {
  // Require UTC timestamps from the puller. Date.parse alone rolls impossible dates forward.
  for (const key of ["from", "to", "baseline_from", "baseline_to"]) {
    const value = window?.[key];
    const time = typeof value === "string" ? Date.parse(value) : NaN;
    const iso = Number.isFinite(time) ? new Date(time).toISOString() : null;
    if (!iso || (value !== iso && value !== iso.replace(".000Z", "Z"))) throw Error("Invalid Worker timing window");
  }
  const by = { current: new Map(), baseline: new Map() };
  for (const r of rows) {
    if (!by[r.period] || !WORKER_TIMING_COLUMNS.every(c => c in r) || !Object.hasOwn(RISE_FLOOR_MS, r.metric)) { skipped++; continue; }
    by[r.period].set(r.metric + "|" + r.route + "|" + r.upstream, r);
  }
  const ctx = { window, out: [], ids: new Set(), invalid: 0 };
  const summary = { window: `${window.from} to ${window.to}` };
  for (const [key, now] of by.current) {
    const before = by.baseline.get(key);
    const { metric, route, upstream } = now;
    const worker = route === "all";
    const field = metric === "upstream_sum" ? "mean_ms" : "p95_ms";
    if (worker) {
      summary[metric + "_ms"] = `p50 ${fmt(now.p50_ms)}, p95 ${fmt(now.p95_ms)}, p99 ${fmt(now.p99_ms)} (n ${fmt(now.samples)})` +
        (before ? `; baseline p95 ${fmt(before.p95_ms)} (n ${fmt(before.samples)})` : "");
    } else {
      summary[`${metric}.${route}.${upstream}`] = (field === "p95_ms" ? `p50 ${fmt(now.p50_ms)}, p95 ${fmt(now.p95_ms)}` : `mean ${fmt(now.mean_ms)}`) +
        ` (n ${fmt(now.samples)})` + (before ? `; baseline ${fmt(before[field])}` : "");
    }
    const cur = num(now[field]), base = num(before?.[field]);
    if (cur == null || base == null || (num(now.samples) ?? 0) < MIN_RUNS || (num(before.samples) ?? 0) < MIN_RUNS) continue;
    if (cur - base < RISE_FLOOR_MS[metric] || cur < LATENCY_RISE * base) continue;
    const name = worker ? `worker.${metric}_ms_p95` : metric === "upstream" ? `upstream.${route}.${upstream}.ms_p95` : `upstream.${route}.${upstream}.ms_mean`;
    makeFinding(ctx, { source: "edge", metric: name, cohort: { runtime: "worker" },
      repro: { url_path: ROUTE_PATH[route] }, current: cur, baseline: base, n: now.samples,
      direction: "regressed", severity: cur >= LATENCY_MEDIUM * base ? "medium" : "low" });
  }
  summary.rows_skipped = skipped;
  summary.findings = ctx.out.length;
  summary.invalid = ctx.invalid;
  return {
    findings: ctx.out,
    window: { from: window.from, to: window.to },
    baseline_window: { from: window.baseline_from, to: window.baseline_to },
    summary,
  };
}

const USAGE = `Usage: npm run analytics:worker-timing -- <cf-worker-timing.json> [--findings-out file] [--fail-on high|medium|low] [--json]
       npm run analytics:worker-timing -- --query [--since 24h] [--baseline]`;
if (isMain(import.meta)) {
  guardArgs("analytics:worker-timing", USAGE);
  const argv = process.argv.slice(2);
  if (argv.includes("--query")) {
    try {
      const i = argv.indexOf("--since");
      console.log(WORKER_GRAPHQL + "\n\n" + upstreamTimingQuery({ since: i >= 0 ? argv[i + 1] : "24h", period: argv.includes("--baseline") ? "baseline" : "current" }));
    } catch (e) { console.error(e.message + "\n" + USAGE); process.exitCode = 2; }
  } else process.exitCode = readerCli(argv, { usage: USAGE, read: workerTimingFindings });
}
