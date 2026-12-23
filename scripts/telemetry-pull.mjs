// Pull production telemetry into ignored files that the local readers already accept, with no
// copy step. Read-only: every request is a query or a GET.
//
//   npm run telemetry:pull -- <dataset> [--out dist/telemetry/<dataset>.json] [--max-age 36h]
//                                       [--allow-empty] [--page-size 10000] [--days 7] [--since 24h] [--json]
//   npm run telemetry:pull -- audit-run --qa-run <id> [--days 2] [--max-age 2d] [--allow-empty]
//   npm run telemetry:pull -- --list
//
// Writes <out> ({columns, results}) and <out minus .json>.meta.json (fetched_at, query hash,
// window, row count, pages, complete). A failed pull writes the meta file with complete: false and
// removes any older data file, so a reader can never pick up a stale window by mistake.
//
// Credentials come from the environment or, on macOS when the variable is unset, from a Keychain
// item read inline. They are only ever sent in the Authorization header:
//   POSTHOG_PERSONAL_API_KEY  (Keychain posthog-personal-api-key)  PostHog datasets
//   SENTRY_AUTH_TOKEN         (Keychain sentry-auth-token)         sentry-issues
//       [SENTRY_ORG, SENTRY_PROJECT, SENTRY_ENVIRONMENT, SENTRY_HOST]  found from the token when unset
//   CLOUDFLARE_API_TOKEN      (Keychain cloudflare-api-token)      cf-mcp, cf-worker-timing
//       [CLOUDFLARE_ACCOUNT_ID]                                    found from the token when unset
//       [CLOUDFLARE_WORKER]                                        cf-worker-timing script, default tooldrawer
// Exit codes: 0 pulled, 1 failed or incomplete, 2 credential not set or refused.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { isMain } from "./args.mjs";
import { client, HOST, PROJECT } from "./posthog-publish.mjs";
import { exportQuery } from "./analytics/export.mjs";
import { MAX_EVENTS } from "./analytics/handoffs.mjs";
import { funnelQuery, MAX_ROWS as FUNNEL_MAX_ROWS } from "./analytics/funnel.mjs";
import { channelsQuery, MAX_ROWS as CHANNELS_MAX_ROWS } from "./analytics/channels.mjs";
import { sessionsQuery, MAX_ROWS as SESSIONS_MAX_ROWS } from "./analytics/sessions.mjs";
import { mcpEdgeQuery, MCP_EDGE_COLUMNS, MCP_EDGE_LIMIT } from "./analytics/mcp-edge.mjs";
import { WORKER_GRAPHQL, WORKER_SCRIPT, WORKER_TIMING_COLUMNS, UPSTREAM_LIMIT, upstreamRows, upstreamTimingQuery, workerRows } from "./analytics/worker-timing.mjs";
import { SENTRY_COLUMNS, SENTRY_TAGS } from "./analytics/sentry-issues.mjs";
import { diagnosticsQuery, MAX_ROWS as DIAGNOSTICS_MAX_ROWS } from "./analytics/diagnostics-summary.mjs";
import { agentsQuery, agentsCfQuery, DEFAULT_DAYS as AGENTS_DAYS, MAX_ROWS as AGENTS_MAX_ROWS } from "./analytics/agents.mjs";
import { auditRunQuery, fromPosthog } from "./loop/audit-cohort.mjs";
import { validQaRun } from "../src/telemetry/qa-run.js";

export const OUT_DIR = "dist/telemetry";
export const PAGE_SIZE = 10000;
export const DEFAULT_MAX_AGE = "36h";
export const KEYCHAIN_SERVICE = "posthog-personal-api-key";
export const SENTRY_KEYCHAIN_SERVICE = "sentry-auth-token";
export const CLOUDFLARE_KEYCHAIN_SERVICE = "cloudflare-api-token";
const DAY = 86400000;
// Rows per window. Each window is its own query, so one cap covers both.
const SENTRY_MAX_ROWS = 5000;
const SENTRY_PAGE = 100;
// Both edge datasets compare the last --since with the --baseline-days before it.
export const BASELINE_DAYS = 7;
// Rows one plain Analytics Engine statement may return before the pull calls it cut off.
const CF_LIMIT = 2000;

export class PullError extends Error {
  constructor(message, code = 1) { super(message); this.code = code; }
}
// The exit code for a failed request: a key the service refuses counts as one that is not set.
const exitCode = status => status === 401 || status === 403 ? 2 : 1;

// Each dataset names the query builder its reader already pairs with. `lag` is how far the
// window ends before now, so freshness is judged against the window, not the wall clock.
export const AUDIT_DAYS = 2;
const auditWindow = o => {
  const days = o.days ?? AUDIT_DAYS;
  return { from: o.startedAt - days * DAY, to: o.startedAt, days };
};
export const DATASETS = {
  "agent-current": { source: "posthog", paged: true, previous: false, max: MAX_EVENTS, lag: 0,
    page: (o, q) => exportQuery(false, q), reader: "npm run analytics:report -- <file> [baseline]" },
  "agent-baseline": { source: "posthog", paged: true, previous: true, max: MAX_EVENTS, lag: 7 * DAY,
    page: (o, q) => exportQuery(true, q), reader: "npm run analytics:report -- <current> <file>" },
  // Error, model-load and panel aggregates for the same two windows (scripts/analytics/diagnostics-summary.mjs).
  "diagnostics-current": { source: "posthog", sql: () => diagnosticsQuery(false), limit: DIAGNOSTICS_MAX_ROWS + 1, max: DIAGNOSTICS_MAX_ROWS,
    window: () => ({ days: 7 }), time: null, reader: "npm run analytics:report -- <current> [baseline] --diagnostics <file> [baseline]" },
  "diagnostics-baseline": { source: "posthog", sql: () => diagnosticsQuery(true), limit: DIAGNOSTICS_MAX_ROWS + 1, max: DIAGNOSTICS_MAX_ROWS,
    window: () => ({ days: 7, offset_days: 7 }), time: null, reader: "npm run analytics:report -- <current> [baseline] --diagnostics <current> <file>" },
  funnel: { source: "posthog", sql: o => funnelQuery({ days: o.days ?? 7 }), limit: FUNNEL_MAX_ROWS, max: FUNNEL_MAX_ROWS - 1,
    window: o => ({ days: o.days ?? 7 }), time: null, reader: "npm run report:funnel -- <file>" },
  channels: { source: "posthog", sql: () => channelsQuery(), limit: CHANNELS_MAX_ROWS, max: CHANNELS_MAX_ROWS - 1,
    window: () => ({ days: 7, baseline_days: 7 }), time: null, reader: "npm run report:channels -- <file>" },
  sessions: { source: "posthog", sql: o => sessionsQuery({ since: o.since ?? "24h" }), limit: SESSIONS_MAX_ROWS + 1, max: SESSIONS_MAX_ROWS,
    window: o => ({ since: o.since ?? "24h" }), time: "timestamp", reader: "npm run analytics:sessions -- <file>" },
  // Agent use in the wild: MCP calls and the panel runs they led to, two rolling windows ending now.
  agents: { source: "posthog", sql: o => agentsQuery({ days: o.days ?? AGENTS_DAYS }), limit: AGENTS_MAX_ROWS, max: AGENTS_MAX_ROWS - 1,
    window: o => ({ days: o.days ?? AGENTS_DAYS, rolling: true }), time: "timestamp", reader: "npm run report:agents -- <file>" },
  // Error events per Sentry issue for the last --since (by fixed tags) and the baseline before it.
  "sentry-issues": { source: "sentry", max: SENTRY_MAX_ROWS, time: null, emptyOk: true,
    reader: "npm run analytics:sentry -- <file> [--findings-out f]" },
  // MCP requests, failures and handler time at the edge for the same two windows.
  "cf-mcp": { source: "cloudflare", max: MCP_EDGE_LIMIT - 1, time: null, emptyOk: true,
    reader: "npm run analytics:mcp-edge -- <file> [--findings-out f]" },
  // A Cloudflare dataset with its own sql runs that one statement (pullCloudflareSql).
  "agents-cf": { source: "cloudflare", sql: o => agentsCfQuery({ days: o.days ?? AGENTS_DAYS }), max: CF_LIMIT - 1,
    window: o => ({ days: o.days ?? AGENTS_DAYS, rolling: true }), time: null, emptyOk: true,
    reader: "npm run report:agents -- <agents file> --cf <file>" },
  // Worker CPU, wall and request time quantiles (Workers analytics) and the Worker's upstream waits.
  "cf-worker-timing": { source: "cloudflare", worker: true, time: null, emptyOk: true,
    reader: "npm run analytics:worker-timing -- <file> [--findings-out f]" },
  // One synthetic audit run (npm run loop:audit-traffic) by its QA run id: audit rows only, in a
  // fixed window of --days (default 2, at most 30) ending now. Written in the audit cohort's export
  // shape (scripts/loop/audit-cohort.mjs), not {columns, results}. A run is as old as it is, so
  // --max-age defaults to the window: a row inside it is never stale.
  "audit-run": { source: "posthog", paged: true, qaRun: true, max: MAX_EVENTS, lag: 0, maxDays: 30,
    page: (o, q) => auditRunQuery(o.qaRun, { ...auditWindow(o), ...q }),
    window: o => { const w = auditWindow(o); return { days: w.days, qa_run: o.qaRun }; },
    maxAge: o => (o.days ?? AUDIT_DAYS) + "d",
    shape: (got, o) => fromPosthog(got, { qaRun: o.qaRun }),
    file: o => "audit-run-" + o.qaRun,
    reader: "npm run loop:triage -- --cohort audit --qa-run <id> --source posthog" },
};

// ---- Credentials ----

// Read a generic password from the macOS Keychain without printing it. Tries the current user's
// account first, then any account. Returns null when there is none.
export function readKeychain(service, { exec = execFileSync, user = process.env.USER, platform = process.platform } = {}) {
  if (platform !== "darwin") return null;
  for (const account of [user ? ["-a", user] : null, []].filter(Boolean)) {
    try {
      const value = String(exec("security", ["find-generic-password", "-s", service, ...account, "-w"],
        { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })).trim();
      if (value) return value;
    } catch { /* not found under this account */ }
  }
  return null;
}

// The environment variable wins; otherwise the Keychain item. A missing credential is exit code 2.
function credential(what, variable, service, { env = process.env, ...keychain } = {}) {
  const key = env[variable] || readKeychain(service, keychain);
  if (!key) throw new PullError(`${what} not set: export ${variable} or add the Keychain item ${service}`, 2);
  return key;
}

export const posthogKey = deps => credential("PostHog key", "POSTHOG_PERSONAL_API_KEY", KEYCHAIN_SERVICE, deps);
export const sentryToken = deps => credential("Sentry token", "SENTRY_AUTH_TOKEN", SENTRY_KEYCHAIN_SERVICE, deps);
export const cloudflareToken = deps => credential("Cloudflare token", "CLOUDFLARE_API_TOKEN", CLOUDFLARE_KEYCHAIN_SERVICE, deps);

// ---- Time ----

const DURATION = /^(\d{1,4})([mhd])$/;
export function duration(text) {
  const m = DURATION.exec(String(text));
  if (!m) throw new PullError("Durations take a number and m, h or d, for example 36h");
  return Number(m[1]) * { m: 60000, h: 3600000, d: DAY }[m[2]];
}

// Timestamps without a zone (Cloudflare, some HogQL strings) are UTC.
export function parseTime(value) {
  if (typeof value !== "string") return NaN;
  let s = value.trim().replace(" ", "T");
  if (!/(?:Z|[+-]\d{2}:?\d{2})$/.test(s)) s += "Z";
  return Date.parse(s);
}

const span = ms => ms < 3600000 ? Math.round(ms / 60000) + "m" : ms < 2 * DAY ? (ms / 3600000).toFixed(1) + "h" : (ms / DAY).toFixed(1) + "d";
const sha256 = text => createHash("sha256").update(text).digest("hex");
const sleeper = ms => new Promise(r => setTimeout(r, ms));

// ---- PostHog ----

// One HogQL query through the Query API. The client retries 429s; this also retries 5xx.
export async function hogql(api, sql, { retries = 2, sleep = sleeper } = {}) {
  for (let attempt = 0; ; attempt++) {
    let res;
    try {
      res = await api("POST", "query/", { query: { kind: "HogQLQuery", query: sql }, refresh: "force_blocking" });
    } catch (err) {
      if ((err.status >= 500 || err.status === undefined) && attempt < retries) { await sleep(2000 * (attempt + 1)); continue; }
      throw new PullError("PostHog query failed: " + err.message, exitCode(err.status));
    }
    if (res?.error) throw new PullError("PostHog query failed: " + String(res.error).slice(0, 200));
    if (!Array.isArray(res?.columns) || !Array.isArray(res?.results)) throw new PullError("PostHog returned no columns or results");
    return res;
  }
}

// Keyset pages over an export ordered by (timestamp, uuid). A count of the window runs first,
// so a silent per-response cap or a lost page shows up as a mismatch instead of a short file.
async function pullPaged(api, def, { pageSize = PAGE_SIZE, ...opts }) {
  const counted = await hogql(api, def.page(opts, { count: true }), opts);
  const [[expected, from, to] = []] = counted.results;
  const total = Number(expected);
  const window = { from: from ?? null, to: to ?? null, ...(def.window ? def.window(opts) : { days: 7 }) };
  const progress = { pages: 0, rows: 0, window, expected: Number.isFinite(total) ? total : null };
  if (!Number.isSafeInteger(total) || total < 0) throw Object.assign(new PullError("PostHog returned no row count"), { progress });
  if (total > def.max)
    throw Object.assign(new PullError(`The window holds ${total} rows, more than the ${def.max} the report accepts. Narrow the window.`), { progress });
  const results = [], seen = new Set();
  let columns, after, uuidAt, timeAt;
  const maxPages = Math.ceil((def.max + 1) / pageSize) + 2;
  for (;;) {
    if (progress.pages >= maxPages) throw Object.assign(new PullError("Pagination did not finish"), { progress });
    const page = await hogql(api, def.page(opts, { after, limit: pageSize }), opts);
    progress.pages++;
    if (!columns) {
      columns = page.columns;
      uuidAt = columns.indexOf("uuid");
      timeAt = columns.indexOf("timestamp");
      if (uuidAt < 0 || timeAt < 0) throw Object.assign(new PullError("The export has no uuid or timestamp column"), { progress });
    } else if (JSON.stringify(page.columns) !== JSON.stringify(columns))
      throw Object.assign(new PullError("Columns changed between pages"), { progress });
    if (page.results.length > pageSize) throw Object.assign(new PullError("A page held more rows than requested"), { progress });
    for (const row of page.results) {
      if (!Array.isArray(row) || row.length !== columns.length) throw Object.assign(new PullError("Incomplete export row"), { progress });
      if (seen.has(row[uuidAt])) throw Object.assign(new PullError("Duplicate row across pages; refusing to stitch"), { progress });
      seen.add(row[uuidAt]);
      results.push(row);
    }
    progress.rows = results.length;
    if (results.length > def.max) throw Object.assign(new PullError(`More than ${def.max} rows`), { progress });
    if (page.results.length < pageSize) {
      if (page.hasMore) throw Object.assign(new PullError("PostHog truncated a page (hasMore) below the requested size"), { progress });
      break;
    }
    const last = page.results.at(-1);
    after = { timestamp: String(last[timeAt]), uuid: String(last[uuidAt]) };
  }
  if (results.length !== total)
    throw Object.assign(new PullError(`Incomplete pagination: the window counts ${total} rows, pages returned ${results.length}. Retry.`), { progress });
  return { columns, results, pages: progress.pages, window, query: def.page(opts, {}) };
}

async function pullSingle(api, def, opts) {
  const query = def.sql(opts);
  const res = await hogql(api, query, opts);
  const progress = { pages: 1, rows: res.results.length, window: def.window(opts) };
  if (res.hasMore || res.results.length >= def.limit || res.results.length > def.max)
    throw Object.assign(new PullError(`The response is cut off at ${res.results.length} rows. Narrow the window.`), { progress });
  return { columns: res.columns, results: res.results, pages: 1, window: progress.window, query };
}

// ---- Edge windows ----

// The current window is the last `since`; the baseline is the BASELINE_DAYS before it.
export function edgeWindows(since, now) {
  const span = duration(since);
  const iso = t => new Date(t).toISOString().replace(/\.\d{3}Z$/, "Z");
  return { since, baseline_days: BASELINE_DAYS,
    from: iso(now - span), to: iso(now), baseline_from: iso(now - span - BASELINE_DAYS * DAY), baseline_to: iso(now - span) };
}

async function getJson(fetch, url, token, what) {
  const res = await fetch(url, { headers: { Authorization: "Bearer " + token } });
  if (!res.ok) throw new PullError(`${what} ${res.status}`, exitCode(res.status));
  return { body: await res.json(), headers: res.headers };
}

// ---- Sentry ----

const nextLink = header => {
  for (const part of String(header || "").split(",")) {
    if (/rel="next"/.test(part) && /results="true"/.test(part)) return /<([^>]+)>/.exec(part)?.[1] ?? null;
  }
  return null;
};
const SLUG = /^[a-z0-9][a-z0-9_-]{0,63}$/;

// The organization and project the token can read. Set SENTRY_ORG or SENTRY_PROJECT (slug or
// numeric id) when the token sees more than one; otherwise the only one, or the one whose slug
// names ToolDrawer, is used.
export async function sentryTarget({ env, fetch, token, host }) {
  let org = env.SENTRY_ORG;
  if (org && !SLUG.test(org)) throw new PullError("SENTRY_ORG takes an organization slug", 2);
  if (!org) {
    const { body } = await getJson(fetch, host + "/api/0/organizations/", token, "Sentry organizations");
    const slugs = (Array.isArray(body) ? body : []).map(o => o?.slug).filter(s => typeof s === "string" && SLUG.test(s));
    if (slugs.length !== 1) throw new PullError(`SENTRY_ORG not set and the token sees ${slugs.length} organizations. Export SENTRY_ORG.`, 2);
    org = slugs[0];
  }
  const want = env.SENTRY_PROJECT;
  if (want && /^\d{1,20}$/.test(want)) return { org, project: want };
  if (want && !SLUG.test(want)) throw new PullError("SENTRY_PROJECT takes a project slug or numeric id", 2);
  const { body } = await getJson(fetch, `${host}/api/0/organizations/${org}/projects/`, token, "Sentry projects");
  const projects = (Array.isArray(body) ? body : []).filter(p => /^\d{1,20}$/.test(String(p?.id)) && SLUG.test(p?.slug ?? ""));
  const pick = want ? projects.filter(p => p.slug === want)
    : projects.length === 1 ? projects : projects.filter(p => /tooldrawer/.test(p.slug));
  if (pick.length !== 1)
    throw new PullError(want ? "SENTRY_PROJECT is not a project this token can read" : `SENTRY_PROJECT not set and ${projects.length} projects match none or several. Export SENTRY_PROJECT.`, 2);
  return { org, project: String(pick[0].id) };
}

// Discover rows for one window, every page. Fields are fixed tags and counts: titles, messages
// and culprits carry error text, so they stay in Sentry.
async function sentryWindow({ fetch, token, host, org, project, environment, start, end, fields }) {
  const params = new URLSearchParams({ dataset: "errors", project, environment, start, end,
    query: "!has:qa_run", per_page: String(SENTRY_PAGE), sort: "-count()" });
  for (const f of fields) params.append("field", f);
  const query = `/api/0/organizations/${org}/events/?${params}`;
  let url = host + query, pages = 0;
  const rows = [];
  while (url) {
    if (++pages > SENTRY_MAX_ROWS / SENTRY_PAGE + 1) throw new PullError("Sentry pagination did not finish");
    const { body, headers } = await getJson(fetch, url, token, "Sentry events");
    if (!Array.isArray(body?.data)) throw new PullError("Sentry returned no event rows");
    rows.push(...body.data);
    if (rows.length > SENTRY_MAX_ROWS) throw Object.assign(new PullError(`More than ${SENTRY_MAX_ROWS} Sentry rows in one window. Narrow --since.`),
      { progress: { pages, rows: rows.length } });
    url = nextLink(headers?.get?.("link"));
    if (url && !url.startsWith(host + "/api/0/")) throw new PullError("Sentry sent a next page on another host");
  }
  return { rows, pages, query };
}

const tagValue = (row, k) => row[`tags[${k}]`] ?? row[k] ?? null;
const str = v => (v == null || v === "" ? null : String(v));

// Error events per issue: the current window by fixed tags, the baseline by issue only.
export async function pullSentry(opts = {}, { env = process.env, fetch = globalThis.fetch, now = Date.now(), keychain = {} } = {}) {
  const token = sentryToken({ env, ...keychain });
  const host = env.SENTRY_HOST || "https://sentry.io";
  if (!/^https:\/\/[a-z0-9.-]+$/.test(host)) throw new PullError("SENTRY_HOST takes https://<host>", 2);
  const environment = env.SENTRY_ENVIRONMENT || "production";
  if (!SLUG.test(environment)) throw new PullError("SENTRY_ENVIRONMENT takes a label", 2);
  const { org, project } = await sentryTarget({ env, fetch, token, host });
  const window = edgeWindows(opts.since ?? "24h", now);
  const base = { fetch, token, host, org, project, environment };
  const current = await sentryWindow({ ...base, start: window.from, end: window.to,
    fields: ["issue.id", "level", "release", ...SENTRY_TAGS.map(k => `tags[${k}]`), "count()"] });
  const baseline = await sentryWindow({ ...base, start: window.baseline_from, end: window.baseline_to, fields: ["issue.id", "level", "count()"] });
  const results = [];
  for (const [period, got] of [["current", current], ["baseline", baseline]]) {
    for (const r of got.rows) {
      results.push([period, str(r["issue.id"]), str(r.level), period === "current" ? str(r.release) : null,
        ...SENTRY_TAGS.map(k => (period === "current" ? str(tagValue(r, k)) : null)), Number(r["count()"]) || 0]);
    }
  }
  return { columns: SENTRY_COLUMNS, results, pages: current.pages + baseline.pages, window,
    query: current.query.replace(/start=[^&]*&end=[^&]*/, "") + "\n" + baseline.query.replace(/start=[^&]*&end=[^&]*/, "") };
}

// ---- Cloudflare Analytics Engine ----

// The account the token can read, unless CLOUDFLARE_ACCOUNT_ID names one.
export async function cloudflareAccount({ env, fetch, token }) {
  const want = env.CLOUDFLARE_ACCOUNT_ID;
  if (want) {
    if (!/^[a-f0-9]{32}$/.test(want)) throw new PullError("CLOUDFLARE_ACCOUNT_ID takes a 32-character account id", 2);
    return want;
  }
  const { body } = await getJson(fetch, "https://api.cloudflare.com/client/v4/accounts?per_page=50", token, "Cloudflare accounts");
  const ids = (Array.isArray(body?.result) ? body.result : []).map(a => a?.id).filter(id => /^[a-f0-9]{32}$/.test(id ?? ""));
  if (ids.length !== 1) throw new PullError(`CLOUDFLARE_ACCOUNT_ID not set and the token sees ${ids.length} accounts. Export CLOUDFLARE_ACCOUNT_ID.`, 2);
  return ids[0];
}

async function cloudflareSql({ fetch, token, account, query }) {
  const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/analytics_engine/sql`, {
    method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "text/plain" }, body: query,
  });
  if (!res.ok) throw new PullError(`Cloudflare Analytics Engine ${res.status}`, exitCode(res.status));
  const body = await res.json();
  if (!Array.isArray(body?.meta) || !Array.isArray(body?.data)) throw new PullError("Cloudflare returned no meta or data");
  return body;
}

// One Analytics Engine statement from a dataset's own sql (agents-cf), cut off at CF_LIMIT rows.
export async function pullCloudflareSql(def, opts = {}, { env = process.env, fetch = globalThis.fetch, keychain = {} } = {}) {
  const token = cloudflareToken({ env, ...keychain });
  const account = await cloudflareAccount({ env, fetch, token });
  // The builder leads with explanatory comment lines; send the statement alone.
  const query = def.sql(opts).split("\n").filter(line => !line.startsWith("--")).join("\n");
  const body = await cloudflareSql({ fetch, token, account, query });
  const columns = body.meta.map(m => m.name);
  const results = body.data.map(row => columns.map(c => row[c] ?? null));
  const window = def.window(opts);
  if (results.length >= CF_LIMIT || (Number(body.rows_before_limit_at_least) || 0) > results.length)
    throw Object.assign(new PullError(`The response is cut off at ${results.length} rows. Narrow --since.`),
      { progress: { pages: 1, rows: results.length, window } });
  return { columns, results, pages: 1, window, query };
}

// MCP requests by method, tool, outcome and client for each window, plus Worker failures by route.
export async function pullCloudflare(opts = {}, { env = process.env, fetch = globalThis.fetch, now = Date.now(), keychain = {} } = {}) {
  const token = cloudflareToken({ env, ...keychain });
  const account = await cloudflareAccount({ env, fetch, token });
  const since = opts.since ?? "24h";
  const window = edgeWindows(since, now);
  const results = [];
  const queries = [];
  for (const period of ["current", "baseline"]) {
    // The builder leads with explanatory comment lines; send the statement alone.
    const query = mcpEdgeQuery({ since, period, baselineDays: BASELINE_DAYS }).split("\n").filter(line => !line.startsWith("--")).join("\n");
    queries.push(query);
    const body = await cloudflareSql({ fetch, token, account, query });
    const names = body.meta.map(m => m.name);
    const missing = MCP_EDGE_COLUMNS.slice(1).filter(c => !names.includes(c));
    if (missing.length) throw new PullError("Cloudflare rows lack " + missing.join(", "));
    if (body.data.length >= MCP_EDGE_LIMIT || (Number(body.rows_before_limit_at_least) || 0) > body.data.length)
      throw Object.assign(new PullError(`The ${period} response is cut off at ${body.data.length} rows. Narrow --since.`),
        { progress: { pages: queries.length, rows: results.length + body.data.length, window } });
    for (const row of body.data) results.push([period, ...MCP_EDGE_COLUMNS.slice(1).map(c => row[c] ?? null)]);
  }
  return { columns: MCP_EDGE_COLUMNS, results, pages: 2, window, query: queries.join("\n") };
}

// Worker timing: one GraphQL query per window for the script's CPU, wall and request quantiles,
// and one Analytics Engine query per window for the Worker's own upstream waits.
export async function pullWorkerTiming(opts = {}, { env = process.env, fetch = globalThis.fetch, now = Date.now(), keychain = {} } = {}) {
  const token = cloudflareToken({ env, ...keychain });
  const account = await cloudflareAccount({ env, fetch, token });
  const script = env.CLOUDFLARE_WORKER || WORKER_SCRIPT;
  if (!/^[a-z0-9][a-z0-9_-]{0,62}$/.test(script)) throw new PullError("CLOUDFLARE_WORKER takes a Worker script name", 2);
  const since = opts.since ?? "24h";
  const window = edgeWindows(since, now);
  const results = [], queries = [];
  for (const [period, from, to] of [["current", window.from, window.to], ["baseline", window.baseline_from, window.baseline_to]]) {
    const res = await fetch("https://api.cloudflare.com/client/v4/graphql", {
      method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify({ query: WORKER_GRAPHQL, variables: { account, script, from, to } }),
    });
    if (!res.ok) throw new PullError(`Cloudflare GraphQL ${res.status}`, exitCode(res.status));
    const body = await res.json();
    if (Array.isArray(body?.errors) && body.errors.length) {
      const denied = body.errors.some(e => /auth|permission|access/i.test(String(e?.message)));
      throw new PullError(denied
        ? "Cloudflare refused the Workers analytics query. The token needs Account > Account Analytics > Read."
        : "Cloudflare GraphQL returned an error", denied ? 2 : 1);
    }
    const accounts = body?.data?.viewer?.accounts;
    if (!Array.isArray(accounts) || accounts.length !== 1) throw new PullError("Cloudflare GraphQL returned no account");
    results.push(...workerRows(period, accounts[0].workersInvocationsAdaptive));

    const query = upstreamTimingQuery({ since, period, baselineDays: BASELINE_DAYS }).split("\n").filter(line => !line.startsWith("--")).join("\n");
    queries.push(query);
    const ae = await cloudflareSql({ fetch, token, account, query });
    if (ae.data.length >= UPSTREAM_LIMIT || (Number(ae.rows_before_limit_at_least) || 0) > ae.data.length)
      throw Object.assign(new PullError(`The ${period} upstream response is cut off at ${ae.data.length} rows. Narrow --since.`),
        { progress: { pages: queries.length, rows: results.length, window } });
    results.push(...upstreamRows(period, ae.data));
  }
  return { columns: WORKER_TIMING_COLUMNS, results, pages: 4, window, query: WORKER_GRAPHQL + "\n" + queries.join("\n") };
}

// ---- Pull ----

export function metaPath(out) { return out.replace(/\.json$/, "") + ".meta.json"; }

function writeJson(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = file + ".tmp";
  writeFileSync(tmp, JSON.stringify(value) + "\n");
  renameSync(tmp, file);
}

function newestTime(columns, results, column) {
  const at = columns.indexOf(column);
  if (at < 0) return null;
  let newest = -Infinity;
  for (const row of results) { const t = parseTime(row[at]); if (t > newest) newest = t; }
  return Number.isFinite(newest) ? newest : null;
}

// Pull one dataset. Returns the meta record. Throws PullError (with .code) on any failure after
// writing a meta record with complete: false.
export async function pull(name, opts = {}, deps = {}) {
  const def = DATASETS[name];
  if (!def) throw new PullError("Unknown dataset " + JSON.stringify(name) + ". Try --list.");
  const { now = () => Date.now(), env = process.env, fetch = globalThis.fetch } = deps;
  if (def.qaRun ? !validQaRun(opts.qaRun) : opts.qaRun != null)
    throw new PullError(def.qaRun ? name + " needs --qa-run <id> (a QA run id from npm run loop:audit-traffic)" : "--qa-run is only for audit-run");
  const out = opts.out ?? join(deps.outDir ?? OUT_DIR, (def.file ? def.file(opts) : name) + ".json");
  const meta = metaPath(out);
  const maxAgeText = opts.maxAge ?? (def.maxAge ? def.maxAge(opts) : DEFAULT_MAX_AGE);
  const maxAge = duration(maxAgeText);
  if (opts.pageSize != null && !(Number.isInteger(opts.pageSize) && opts.pageSize >= 100 && opts.pageSize <= 50000))
    throw new PullError("--page-size takes 100 to 50000");
  const maxDays = def.maxDays ?? 90;
  if (opts.days != null && !(Number.isInteger(opts.days) && opts.days >= 1 && opts.days <= maxDays)) throw new PullError("--days takes 1 to " + maxDays);
  if (opts.since != null) duration(opts.since);

  // Credentials first: a missing token changes no file.
  let api;
  if (def.source === "posthog") {
    api = client(posthogKey({ env, exec: deps.exec, user: deps.user ?? env.USER, platform: deps.platform }), {
      fetch, host: env.POSTHOG_HOST || HOST, project: env.POSTHOG_PROJECT_ID || PROJECT });
  }
  const started = now();
  const record = { dataset: name, source: def.source, fetched_at: new Date(started).toISOString(), out,
    ...(def.qaRun && { qa_run: opts.qaRun }) };
  try {
    const qopts = { ...opts, startedAt: started, sleep: deps.sleep };
    const edge = { env, fetch, now: started, keychain: { exec: deps.exec, user: deps.user ?? env.USER, platform: deps.platform } };
    const got = def.source === "sentry" ? await pullSentry(opts, edge)
      : def.worker ? await pullWorkerTiming(opts, edge)
      : def.source === "cloudflare" ? await (def.sql ? pullCloudflareSql(def, opts, edge) : pullCloudflare(opts, edge))
      : def.paged ? await pullPaged(api, def, qopts) : await pullSingle(api, def, qopts);
    Object.assign(record, { query_sha256: sha256(got.query), window: got.window, rows: got.results.length, pages: got.pages });
    if (!got.results.length && !opts.allowEmpty && !def.emptyOk)
      throw Object.assign(new PullError("Zero rows. Check the window, release and delivery, or pass --allow-empty."), { progress: got });
    const timeColumn = def.time === undefined ? "timestamp" : def.time;
    const newest = timeColumn && got.results.length ? newestTime(got.columns, got.results, timeColumn) : null;
    record.newest = newest == null ? null : new Date(newest).toISOString();
    if (timeColumn && got.results.length) {
      if (newest == null) throw Object.assign(new PullError("No readable " + timeColumn + " in the rows"), { progress: got });
      const age = started - (def.lag ?? 0) - newest;
      if (age > maxAge)
        throw Object.assign(new PullError(`Stale: the newest row is ${span(age)} old${def.lag ? " at the window end" : ""}, past --max-age ${maxAgeText}.`), { progress: got });
    }
    let data = { columns: got.columns, results: got.results };
    if (def.shape) {
      try {
        const shaped = def.shape(got, qopts);
        data = shaped.file;
        record.stats = shaped.stats;
      } catch (err) { throw Object.assign(new PullError(err.message), { progress: got }); }
    }
    record.elapsed_ms = now() - started;
    record.complete = true;
    writeJson(out, data);
    writeJson(meta, record);
    return record;
  } catch (err) {
    const failure = err instanceof PullError ? err : new PullError(err.message);
    if (failure.code === 2) throw failure; // A missing credential changes no file.
    const p = err.progress;
    if (p) {
      record.window ??= p.window ?? null;
      record.rows ??= Array.isArray(p.results) ? p.results.length : p.rows ?? 0;
      record.pages ??= p.pages ?? 0;
      if (p.expected != null) record.expected_rows = p.expected;
    }
    Object.assign(record, { elapsed_ms: now() - started, complete: false, reason: failure.message });
    rmSync(out, { force: true });
    writeJson(meta, record);
    throw failure;
  }
}

// ---- CLI ----

const USAGE = `Usage: npm run telemetry:pull -- <dataset> [--out file.json] [--max-age 36h] [--allow-empty]
                                     [--page-size 10000] [--days 7] [--since 24h] [--json]
       npm run telemetry:pull -- audit-run --qa-run <id> [--days 2] [--out file.json] [--max-age 2d] [--allow-empty]
       npm run telemetry:pull -- --list`;

export function parseArgs(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = () => {
      const v = argv[++i];
      if (v === undefined || v.startsWith("--")) throw new PullError(a + " needs a value");
      return v;
    };
    if (a === "--list") o.list = true;
    else if (a === "--json") o.json = true;
    else if (a === "--allow-empty") o.allowEmpty = true;
    else if (a === "--out") o.out = value();
    else if (a === "--max-age") o.maxAge = value();
    else if (a === "--page-size") o.pageSize = Number(value());
    else if (a === "--days") o.days = Number(value());
    else if (a === "--since") o.since = value();
    else if (a === "--qa-run") o.qaRun = value();
    else if (a === "--help" || a === "-h") o.help = true;
    else if (a.startsWith("--")) throw new PullError("Unknown option " + a);
    else if (o.dataset) throw new PullError("Give one dataset");
    else o.dataset = a;
  }
  if (o.out && !o.out.endsWith(".json")) throw new PullError("--out takes a .json path");
  return o;
}

export async function main(argv = process.argv.slice(2), deps = {}) {
  const log = deps.log ?? console.log, error = deps.error ?? console.error;
  let o;
  try { o = parseArgs(argv); } catch (err) { error(err.message + "\n" + USAGE); return 1; }
  if (o.help) { log(USAGE); return 0; }
  if (o.list) {
    for (const [name, d] of Object.entries(DATASETS)) log(`${name.padEnd(15)} ${d.source.padEnd(11)} ${d.reader}`);
    return 0;
  }
  if (!o.dataset) { error(USAGE); return 1; }
  try {
    const m = await pull(o.dataset, o, deps);
    log(o.json ? JSON.stringify(m, null, 2)
      : `${m.dataset}: ${m.rows} rows in ${m.pages} page${m.pages === 1 ? "" : "s"}, ${(m.elapsed_ms / 1000).toFixed(1)} s -> ${m.out}`);
    return 0;
  } catch (err) {
    error(`telemetry:pull ${o.dataset} failed: ${err.message}`);
    return err.code ?? 1;
  }
}

if (isMain(import.meta)) {
  main().then(code => { process.exitCode = code; });
}
