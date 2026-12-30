// Turn captured deliveries into the exact files `npm run telemetry:pull` writes, by running the
// real pull (scripts/telemetry-pull.mjs) against fake PostHog, Sentry and Cloudflare APIs that
// answer its own queries from the captured rows:
//
//   diagnostics-current, diagnostics-baseline  the diagnostics aggregate (HogQL GROUP BY), evaluated
//                                               here with the query's label rules
//   sentry-issues                               Discover rows per issue (fingerprint) and fixed tags
//   cf-mcp                                      Analytics Engine rows grouped as mcpEdgeQuery() asks
//
// plus the agent row export (exportQuery columns) that analytics:report reads. A window is a list
// of [template id, weight]; each copy of a visit gets its own random IDs.
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pull } from "../telemetry-pull.mjs";
import { diagnosticsQuery, EVENTS as DIAG_EVENTS, LABELS, COLUMNS } from "../analytics/diagnostics-summary.mjs";
import { SENTRY_TAGS } from "../analytics/sentry-issues.mjs";
import { MCP_EDGE_COLUMNS } from "../analytics/mcp-edge.mjs";
import { columns as EXPORT_COLUMNS, LOAD_LABELS } from "../analytics/export.mjs";
import { DELIVERY_FAILURE_KINDS } from "../../src/worker/observability.js";
import { isTestTraffic } from "../posthog-scope.mjs";

export const NOW = Date.parse("2026-12-18T12:00:00Z");
const DAY = 86400000;

// ---- Diagnostics aggregate: the label rules of diagnosticsQuery() ----

const LABEL_RE = /^[A-Za-z0-9_.-]{1,40}$/;
const asLabel = v => v == null ? "none" : LABEL_RE.test(String(v)) ? String(v) : "other";
const num = v => Number.isFinite(Number(v)) ? Number(v) : 0;
const failures = (p, dests, kinds) => dests.flatMap(d => kinds.map(k => num(p[d + "_" + k]))).reduce((a, b) => a + b, 0);
function labelOf(event, key, p) {
  if (key === "fallback") return String(p.fallback) === "true" ? "true" : String(p.fallback) === "false" ? "false" : "none";
  if (event === "tooldrawer_local_run") {
    if (key === "action") return String(p.ok) === "true" ? "ok" : "failed";
    if (key === "platform") return { darwin: "mac", win32: "windows", linux: "linux" }[String(p.os)] ?? "other";
    if (key === "client") return asLabel(p.agent);
  }
  if (event === "td_delivery_failures") {
    const both = ["sentry", "posthog"];
    if (key === "action") {
      const s = failures(p, ["sentry"], DELIVERY_FAILURE_KINDS) > 0, h = failures(p, ["posthog"], DELIVERY_FAILURE_KINDS) > 0;
      return s && h ? "both" : s ? "sentry" : h ? "posthog" : "none";
    }
    if (key === "err_code") return failures(p, both, ["5xx"]) ? "http_5xx" : failures(p, both, ["timeout"]) ? "timeout"
      : failures(p, both, ["transport"]) ? "fetch_failed" : failures(p, both, ["4xx"]) ? "http_4xx" : failures(p, both, ["3xx"]) ? "redirect_blocked" : "unknown";
  }
  return asLabel(p[key]);
}
// The export's test-traffic exclusions (scripts/posthog-scope.mjs), as the queries apply them.
const adoption = e => !isTestTraffic(e.properties, e.timestamp);

// Expand a window into delivered PostHog events with per-copy IDs. The Worker's own events keep
// their fixed distinct_id (tooldrawer-worker), as in production.
function* copies(window, captures, pick) {
  for (const [n, [id, weight]] of window.entries()) {
    const cap = captures.get(id);
    if (!cap) throw Error("No capture for " + id);
    for (let i = 0; i < weight; i++) {
      const ids = new Map();
      const rename = v => v === "tooldrawer-worker" ? v : (ids.get(v) ?? ids.set(v, n + "#" + i + "#" + v).get(v));
      for (const item of pick(cap)) yield { item, i, rename, cap };
    }
  }
}
const distinctOf = e => e.properties?.distinct_id ?? e.distinct_id ?? "none";

// The query's load join (loadJoin): an event without a model label takes the last value its
// load's td_model_load events sent. Load IDs are per visit, so the join runs per capture.
const loadLabels = new WeakMap();
function joined(capture, p) {
  let byLoad = loadLabels.get(capture);
  if (!byLoad) {
    loadLabels.set(capture, byLoad = new Map());
    for (const e of capture.posthog) {
      const q = e.properties ?? {};
      if (e.event !== "td_model_load" || q.load == null || !adoption(e)) continue;
      const m = byLoad.get(String(q.load)) ?? byLoad.set(String(q.load), {}).get(String(q.load));
      for (const k of LOAD_LABELS) if (q[k] != null) m[k] = q[k];
    }
  }
  const m = p.load != null && byLoad.get(String(p.load));
  return m ? { ...p, ...Object.fromEntries(LOAD_LABELS.filter(k => p[k] == null && m[k] != null).map(k => [k, m[k]])) } : p;
}

export function diagnosticsAggregate(window, captures) {
  const groups = new Map();
  for (const { item: e, rename, cap } of copies(window, captures, c => c.posthog)) {
    if (!DIAG_EVENTS.includes(e.event) || !adoption(e)) continue;
    const p = joined(cap, e.properties ?? {});
    const labels = [e.event, ...LABELS.slice(1).map(k => labelOf(e.event, k, p))];
    const key = labels.join("|");
    const g = groups.get(key) ?? groups.set(key, { labels, events: 0, visits: new Set() }).get(key);
    g.events++;
    g.visits.add(rename(distinctOf(e)));
  }
  const results = [...groups.values()].sort((a, b) => b.events - a.events).map(g => [...g.labels, g.events, g.visits.size]);
  return { columns: COLUMNS, results };
}

// ---- Agent row export (exportQuery columns), timestamps spread through the window ----

export function agentExport(window, captures, { previous = false, thin = 1 } = {}) {
  const end = Math.floor(NOW / DAY) * DAY - (previous ? 7 * DAY : 0), start = end - 7 * DAY;
  const keys = EXPORT_COLUMNS.slice(4);
  const results = [];
  let n = 0;
  const thinned = window.map(([id, w]) => [id, Math.max(1, Math.round(w / thin))]);
  for (const { item: e, i, rename, cap } of copies(thinned, captures, c => c.posthog)) {
    if (!/^td_|^\$mcp_/.test(e.event) || ["td_error", "td_model_load", "td_panel", "td_control"].includes(e.event)) continue;
    if (!adoption(e)) continue;
    const p = joined(cap, e.properties ?? {});
    const t = start + ((n++ * 7919 + i * 104729) % (7 * DAY - 60000)) + Math.min(59000, Number(p.elapsed_ms) || 0);
    results.push([randomUUID(), new Date(t).toISOString(), rename(distinctOf(e)), e.event, ...keys.map(k => p[k] ?? null)]);
  }
  results.sort((a, b) => (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
  return { columns: EXPORT_COLUMNS, results };
}

// ---- Sentry: Discover rows per issue ----

const issueId = fingerprint => String(parseInt(createHash("sha256").update(JSON.stringify(fingerprint)).digest("hex").slice(0, 12), 16));
function sentryRows(window, captures, withTags) {
  const groups = new Map();
  for (const { item: s } of copies(window, captures, c => c.sentry)) {
    if (s.environment !== "production" || s.tags?.qa_run) continue;
    const row = { "issue.id": issueId(s.fingerprint), level: s.level };
    if (withTags) {
      row.release = s.release;
      for (const k of SENTRY_TAGS) row[`tags[${k}]`] = s.tags?.[k] ?? null;
    }
    const key = JSON.stringify(row);
    const g = groups.get(key) ?? groups.set(key, { row, n: 0 }).get(key);
    g.n++;
  }
  return [...groups.values()].map(g => ({ ...g.row, "count()": g.n })).sort((a, b) => b["count()"] - a["count()"]);
}

// ---- Analytics Engine: rows as mcpEdgeQuery() groups them ----

function aeRows(window, captures) {
  const groups = new Map();
  for (const { item: pt } of copies(window, captures, c => c.ae)) {
    const [blob1, blob2, blob3, blob4, blob5, , , , blob9] = pt.blobs;
    if (/^audit-/.test(blob9) || blob9 === "local" || blob1 === "discovery") continue;
    const row = { edition: pt.indexes[0], method: blob1, route: blob2, tool: blob3, outcome: blob4, client: blob5 };
    const key = JSON.stringify(row);
    const g = groups.get(key) ?? groups.set(key, { row, requests: 0, ms: 0 }).get(key);
    g.requests++;
    g.ms += Number(pt.doubles?.[0]) || 0;
  }
  return [...groups.values()].map(g => ({ ...g.row, requests: g.requests, handler_ms_sum: g.ms }));
}

// ---- Fake services answering the real pull's requests ----

function fakeServices({ current, baseline, captures }) {
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const queries = [];
  return {
    queries,
    fetch: async (url, init = {}) => {
      const u = new URL(String(url));
      if (u.hostname.endsWith("posthog.com") && u.pathname.endsWith("/query/")) {
        const sql = JSON.parse(init.body).query.query;
        queries.push(sql);
        if (sql === diagnosticsQuery(false)) return json(diagnosticsAggregate(current, captures));
        if (sql === diagnosticsQuery(true)) return json(diagnosticsAggregate(baseline, captures));
        return json({ error: "The fault suite answers only the diagnostics queries" }, 400);
      }
      if (u.hostname === "sentry.io" && u.pathname.endsWith("/events/")) {
        const params = u.searchParams;
        const isCurrent = params.getAll("field").includes("release");
        return json({ data: sentryRows(isCurrent ? current : baseline, captures, isCurrent) });
      }
      if (u.hostname === "api.cloudflare.com" && u.pathname.endsWith("/analytics_engine/sql")) {
        const sql = String(init.body);
        const isBaseline = /timestamp < now\(\)/.test(sql);
        const data = aeRows(isBaseline ? baseline : current, captures);
        return json({ meta: MCP_EDGE_COLUMNS.slice(1).map(name => ({ name })), data, rows: data.length, rows_before_limit_at_least: data.length });
      }
      return json({ detail: "not found" }, 404);
    },
  };
}

const ENV = { POSTHOG_PERSONAL_API_KEY: "synthetic", SENTRY_AUTH_TOKEN: "synthetic", SENTRY_ORG: "example-org", SENTRY_PROJECT: "42",
  CLOUDFLARE_API_TOKEN: "synthetic", CLOUDFLARE_ACCOUNT_ID: "0".repeat(32) };

// Pull every dataset into `dir` with the real telemetry:pull, from the two windows.
export async function pullAll({ current, baseline, captures, dir }) {
  mkdirSync(dir, { recursive: true });
  const services = fakeServices({ current, baseline, captures });
  const deps = { fetch: services.fetch, env: ENV, outDir: dir, now: () => NOW, platform: "linux", user: "suite" };
  const meta = {};
  for (const name of ["diagnostics-current", "diagnostics-baseline"]) meta[name] = await pull(name, {}, deps);
  // The edge windows match the diagnostics windows: the last seven days and the seven before.
  for (const name of ["sentry-issues", "cf-mcp"]) meta[name] = await pull(name, { since: "7d" }, deps);
  const read = name => JSON.parse(readFileSync(join(dir, name + ".json"), "utf8"));
  return { meta, files: Object.fromEntries(Object.keys(meta).map(n => [n, join(dir, n + ".json")])), read };
}
