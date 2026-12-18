// MCP traffic at the edge: the Analytics Engine query behind the cf-mcp dataset, and a reader that
// turns its export into shared findings (failure, rejection and tool error rates, handler time and
// Worker failures, each against the baseline window before it).
//
//   npm run analytics:mcp-edge -- dist/telemetry/cf-mcp.json [--findings-out f] [--fail-on high] [--json]
//   npm run analytics:mcp-edge -- --query [--since 24h] [--baseline]
//
// The dataset stores fixed labels and numbers only (docs/telemetry.md, MCP activity by hour).
import { pathToFileURL } from "node:url";
import { rateChange, rateSeverity, newSeverity, MIN_RUNS, LATENCY_RISE, LATENCY_MEDIUM } from "./findings.mjs";
import { countChange, makeFinding, readerCli, label, toolPath, MIN_COUNT } from "./edge-findings.mjs";

export const MCP_EDGE_COLUMNS = ["period", "edition", "method", "route", "tool", "outcome", "client", "requests", "handler_ms_sum"];
export const MCP_EDGE_LIMIT = 5000;
// Handler time is Worker time, usually a few milliseconds, so the floor is lower than the browser's.
export const HANDLER_MIN_MS = 50;
const SINCE = /^(\d{1,4})([mhd])$/;
const MINUTES = { m: 1, h: 60, d: 1440 };

// Outcome labels (src/worker/observability.js tagReply): server faults, protocol rejections of the
// client's request, and tool results flagged isError.
export const FAULT = o => o === "exception" || o === "-32603" || /^-320\d\d$/.test(o);
export const REJECTED = o => ["-32700", "-32600", "-32601", "-32602"].includes(o);
export const TOOL_ERROR = o => o === "error";
const RATES = [["error_rate", FAULT], ["rejected_rate", REJECTED], ["tool_error_rate", TOOL_ERROR]];
// MCP client family to the host hint the repro step understands.
const HOST_HINT = { claude: "claude", openai: "chatgpt", grok: "grok", cursor: "cursor", codex: "codex", t3: "t3" };
// Worker route categories with a fixed path to try.
const ROUTE_PATH = { home: "/", health: "/health", directory: "/tools" };

// Read-only Analytics Engine SQL for one window. Audit probes, local builds and public discovery
// documents are left out. Weighted by _sample_interval for sampling.
export function mcpEdgeQuery({ since = "24h", period = "current", baselineDays = 7 } = {}) {
  const m = SINCE.exec(since);
  if (!m) throw Error("--since takes a number and m, h or d, for example 24h");
  if (!Number.isInteger(baselineDays) || baselineDays < 1 || baselineDays > 30) throw Error("baselineDays takes 1 to 30");
  const minutes = Number(m[1]) * MINUTES[m[2]];
  const time = period === "current" ? [`timestamp >= now() - INTERVAL '${minutes}' MINUTE`]
    : period === "baseline" ? [`timestamp >= now() - INTERVAL '${minutes + baselineDays * 1440}' MINUTE`, `timestamp < now() - INTERVAL '${minutes}' MINUTE`]
    : null;
  if (!time) throw Error("period is current or baseline");
  return [
    `-- ToolDrawer MCP requests and Worker failures at the edge, ${period} window. Weighted for sampling.`,
    "-- Labels and numbers only: method, route, tool, outcome, client family, counts and handler time.",
    "SELECT index1 AS edition, blob1 AS method, blob2 AS route, blob3 AS tool, blob4 AS outcome, blob5 AS client,",
    "       sum(_sample_interval) AS requests,",
    "       sum(_sample_interval * double1) AS handler_ms_sum",
    "FROM tooldrawer_mcp",
    "WHERE " + [...time, "blob9 NOT LIKE 'audit-%'", "blob9 != 'local'", "blob1 != 'discovery'"].join("\n  AND "),
    "GROUP BY edition, method, route, tool, outcome, client",
    "ORDER BY requests DESC",
    `LIMIT ${MCP_EDGE_LIMIT}`,
  ].join("\n");
}

const metricOf = method => String(method).toLowerCase().replace(/[^a-z0-9_.:-]/g, "_").slice(0, 32);
const add = (map, key, make) => map.get(key) ?? (map.set(key, make()), map.get(key));

// A rate where higher is worse, as in findings.mjs: a move must clear the 99% bound with 30
// requests in each window and three problems; without a baseline, ten problems at 10% are new.
function rate(ctx, { k1, n1, k0, n0, ...rest }) {
  if (!n1 || k1 > n1) return;
  const current = k1 / n1;
  if (n1 >= MIN_RUNS && n0 >= MIN_RUNS) {
    const baseline = k0 / n0;
    const { lower, upper } = rateChange(k1, n1, k0, n0);
    if (lower > 0 && k1 >= MIN_COUNT)
      makeFinding(ctx, { ...rest, current, baseline, lower, upper, n: n1, direction: "regressed", severity: rateSeverity(lower, current, baseline) });
    else if (k0 === 0 && k1 >= MIN_COUNT)
      makeFinding(ctx, { ...rest, current, baseline, lower, upper, n: n1, direction: "new", severity: newSeverity(k1, current) });
  } else if (n0 < MIN_RUNS && k1 >= 10 && current >= 0.1) {
    makeFinding(ctx, { ...rest, current, baseline: n0 ? k0 / n0 : null, n: n1, direction: "new", severity: newSeverity(k1, current) });
  }
}

export function mcpEdgeFindings({ rows, skipped = 0, window, days, baseline_days }) {
  // groups: key → { cohort, metricBase, repro, current: {n, ms, k: {...}}, baseline: {...} }
  const groups = new Map(), failures = new Map();
  const totals = { current: 0, baseline: 0 }, seen = { current: false, baseline: false };
  const blank = () => ({ n: 0, ms: 0, k: { error_rate: 0, rejected_rate: 0, tool_error_rate: 0 } });
  for (const r of rows) {
    const requests = Number(r.requests), ms = Number(r.handler_ms_sum) || 0;
    const period = r.period;
    if (!["current", "baseline"].includes(period) || !Number.isFinite(requests) || requests < 0 || typeof r.method !== "string") { skipped++; continue; }
    seen[period] = true;
    const outcome = String(r.outcome ?? "");
    if (r.edition === "server") {
      if (r.method !== "server_error") continue;
      const route = label(r.route) ?? "other", code = label(outcome) ?? "other";
      add(failures, route + "|" + code, () => ({ route, code, current: 0, baseline: 0 }))[period] += requests;
      continue;
    }
    totals[period] += requests;
    const method = metricOf(r.method);
    const tool = label(r.tool) && r.tool !== "none" ? r.tool : null;
    const client = label(r.client) && r.client !== "other" ? r.client : null;
    const slices = [[method, {}], ...(tool ? [[method + "|tool|" + tool, { tool }]] : []), ...(client ? [[method + "|client|" + client, { client }]] : [])];
    for (const [key, extra] of slices) {
      const g = add(groups, key, () => ({ method, extra, current: blank(), baseline: blank() }))[period];
      g.n += requests; g.ms += ms;
      for (const [name, test] of RATES) if (test(outcome)) g.k[name] += requests;
    }
  }

  const ctx = { window, out: [], ids: new Set(), invalid: 0 };
  const n = v => Math.round(v);
  for (const g of groups.values()) {
    const cohort = { surface: "mcp", ...g.extra };
    const repro = { url_path: toolPath(g.extra.tool), host_app: HOST_HINT[g.extra.client] };
    for (const [name] of RATES)
      rate(ctx, { source: "edge", metric: `mcp.${g.method}.${name}`, cohort, repro,
        k1: n(g.current.k[name]), n1: n(g.current.n), k0: n(g.baseline.k[name]), n0: n(g.baseline.n) });
    // Mean handler time: additive across groups, unlike a percentile.
    if (g.current.n >= MIN_RUNS && g.baseline.n >= MIN_RUNS) {
      const now = g.current.ms / g.current.n, before = g.baseline.ms / g.baseline.n;
      if (now - before >= HANDLER_MIN_MS && now >= LATENCY_RISE * before)
        makeFinding(ctx, { source: "edge", metric: `mcp.${g.method}.handler_ms_mean`, cohort, repro, current: now, baseline: before,
          n: g.current.n, direction: "regressed", severity: now >= LATENCY_MEDIUM * before ? "medium" : "low" });
    }
  }
  const hasBaseline = seen.baseline;
  for (const f of failures.values()) {
    const c = n(f.current), b = n(f.baseline);
    if (c < MIN_COUNT) continue;
    const ch = countChange(c, days, b, baseline_days);
    const common = { source: "edge", metric: `edge.${f.route}.server_errors_per_day`, cohort: { runtime: "worker", err_code: f.code },
      repro: { url_path: ROUTE_PATH[f.route] }, n: c };
    if (hasBaseline && ch.lower > 0 && ch.current >= 1.5 * ch.baseline)
      makeFinding(ctx, { ...common, ...ch, direction: "regressed", severity: ch.lower >= 25 ? "high" : ch.lower >= 5 ? "medium" : "low" });
    else if (b === 0)
      makeFinding(ctx, { ...common, ...ch, ...(hasBaseline ? {} : { baseline: null, lower: null, upper: null }), direction: "new", severity: "low" });
  }
  return {
    findings: ctx.out,
    window: { from: window.from, to: window.to },
    baseline_window: { from: window.baseline_from, to: window.baseline_to },
    summary: { window: `${window.from} to ${window.to}`, current_requests: n(totals.current), baseline_requests: n(totals.baseline),
      cohorts: groups.size, server_failure_groups: failures.size, rows_skipped: skipped, findings: ctx.out.length, invalid: ctx.invalid },
  };
}

const USAGE = `Usage: npm run analytics:mcp-edge -- <cf-mcp.json> [--findings-out file] [--fail-on high|medium|low] [--json]
       npm run analytics:mcp-edge -- --query [--since 24h] [--baseline]`;
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const argv = process.argv.slice(2);
  if (argv.includes("--query")) {
    try {
      const i = argv.indexOf("--since");
      console.log(mcpEdgeQuery({ since: i >= 0 ? argv[i + 1] : "24h", period: argv.includes("--baseline") ? "baseline" : "current" }));
    } catch (e) { console.error(e.message + "\n" + USAGE); process.exitCode = 2; }
  } else process.exitCode = readerCli(argv, { usage: USAGE, read: mcpEdgeFindings });
}
