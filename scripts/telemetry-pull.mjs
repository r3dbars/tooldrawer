// Pull production telemetry into ignored files that the local readers already accept, with no
// copy step. Read-only: every request is a query or a GET.
//
//   npm run telemetry:pull -- <dataset> [--out dist/telemetry/<dataset>.json] [--max-age 36h]
//                                       [--allow-empty] [--page-size 10000] [--days 7] [--since 24h] [--json]
//   npm run telemetry:pull -- --list
//
// Writes <out> ({columns, results}) and <out minus .json>.meta.json (fetched_at, query hash,
// window, row count, pages, complete). A failed pull writes the meta file with complete: false and
// removes any older data file, so a reader can never pick up a stale window by mistake.
//
// Credentials come from the environment and are only ever sent in the Authorization header:
//   POSTHOG_PERSONAL_API_KEY   PostHog datasets; on macOS, read from the Keychain item
//                              posthog-personal-api-key when unset
//   SENTRY_AUTH_TOKEN, SENTRY_ORG [, SENTRY_PROJECT, SENTRY_HOST]   sentry-issues
//   CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID                     cf-mcp
// Exit codes: 0 pulled, 1 failed or incomplete, 2 credential not set.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { client, HOST, PROJECT } from "./posthog-publish.mjs";
import { exportQuery } from "./analytics/export.mjs";
import { MAX_EVENTS } from "./analytics/handoffs.mjs";
import { funnelQuery, MAX_ROWS as FUNNEL_MAX_ROWS } from "./analytics/funnel.mjs";
import { channelsQuery, MAX_ROWS as CHANNELS_MAX_ROWS } from "./analytics/channels.mjs";
import { sessionsQuery, cfQuery, MAX_ROWS as SESSIONS_MAX_ROWS } from "./analytics/sessions.mjs";
import { diagnosticsQuery, MAX_ROWS as DIAGNOSTICS_MAX_ROWS } from "./analytics/diagnostics-summary.mjs";
import { agentsQuery, agentsCfQuery, DEFAULT_DAYS as AGENTS_DAYS, MAX_ROWS as AGENTS_MAX_ROWS } from "./analytics/agents.mjs";

export const OUT_DIR = "dist/telemetry";
export const PAGE_SIZE = 10000;
export const DEFAULT_MAX_AGE = "36h";
export const KEYCHAIN_SERVICE = "posthog-personal-api-key";
const DAY = 86400000;
const SENTRY_MAX_ROWS = 1000;
const CF_LIMIT = 2000;

export class PullError extends Error {
  constructor(message, code = 1) { super(message); this.code = code; }
}

// Each dataset names the query builder its reader already pairs with. `lag` is how far the
// window ends before now, so freshness is judged against the window, not the wall clock.
export const DATASETS = {
  "agent-current": { source: "posthog", paged: true, previous: false, max: MAX_EVENTS, lag: 0,
    reader: "npm run analytics:report -- <file> [baseline]" },
  "agent-baseline": { source: "posthog", paged: true, previous: true, max: MAX_EVENTS, lag: 7 * DAY,
    reader: "npm run analytics:report -- <current> <file>" },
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
  "sentry-issues": { source: "sentry", max: SENTRY_MAX_ROWS, window: o => ({ since: o.since ?? "24h" }), time: null, emptyOk: true,
    reader: "none yet" },
  "cf-mcp": { source: "cloudflare", sql: o => cfQuery({ since: o.since ?? "24h" }), max: CF_LIMIT - 1,
    window: o => ({ since: o.since ?? "24h" }), time: "minute", reader: "none yet" },
  "agents-cf": { source: "cloudflare", sql: o => agentsCfQuery({ days: o.days ?? AGENTS_DAYS }), max: CF_LIMIT - 1,
    window: o => ({ days: o.days ?? AGENTS_DAYS, rolling: true }), time: null, emptyOk: true,
    reader: "npm run report:agents -- <agents file> --cf <file>" },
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

export function posthogKey({ env = process.env, ...keychain } = {}) {
  const key = env.POSTHOG_PERSONAL_API_KEY || readKeychain(KEYCHAIN_SERVICE, keychain);
  if (!key) throw new PullError("PostHog key not set: export POSTHOG_PERSONAL_API_KEY or add the Keychain item " + KEYCHAIN_SERVICE, 2);
  return key;
}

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
      throw new PullError("PostHog query failed: " + err.message);
    }
    if (res?.error) throw new PullError("PostHog query failed: " + String(res.error).slice(0, 200));
    if (!Array.isArray(res?.columns) || !Array.isArray(res?.results)) throw new PullError("PostHog returned no columns or results");
    return res;
  }
}

// Keyset pages over an export ordered by (timestamp, uuid). A count of the window runs first,
// so a silent per-response cap or a lost page shows up as a mismatch instead of a short file.
async function pullPaged(api, def, { pageSize = PAGE_SIZE, ...opts }) {
  const counted = await hogql(api, exportQuery(def.previous, { count: true }), opts);
  const [[expected, from, to] = []] = counted.results;
  const total = Number(expected);
  const window = { from: from ?? null, to: to ?? null, days: 7 };
  const progress = { pages: 0, rows: 0, window, expected: Number.isFinite(total) ? total : null };
  if (!Number.isSafeInteger(total) || total < 0) throw Object.assign(new PullError("PostHog returned no row count"), { progress });
  if (total > def.max)
    throw Object.assign(new PullError(`The window holds ${total} rows, more than the ${def.max} the report accepts. Narrow the window.`), { progress });
  const results = [], seen = new Set();
  let columns, after, uuidAt, timeAt;
  const maxPages = Math.ceil((def.max + 1) / pageSize) + 2;
  for (;;) {
    if (progress.pages >= maxPages) throw Object.assign(new PullError("Pagination did not finish"), { progress });
    const page = await hogql(api, exportQuery(def.previous, { after, limit: pageSize }), opts);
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
  return { columns, results, pages: progress.pages, window, query: exportQuery(def.previous) };
}

async function pullSingle(api, def, opts) {
  const query = def.sql(opts);
  const res = await hogql(api, query, opts);
  const progress = { pages: 1, rows: res.results.length, window: def.window(opts) };
  if (res.hasMore || res.results.length >= def.limit || res.results.length > def.max)
    throw Object.assign(new PullError(`The response is cut off at ${res.results.length} rows. Narrow the window.`), { progress });
  return { columns: res.columns, results: res.results, pages: 1, window: progress.window, query };
}

// ---- Sentry (stub until a token exists) ----

export const SENTRY_COLUMNS = ["id", "short_id", "project", "level", "status", "count", "user_count", "first_seen", "last_seen"];
const nextLink = header => {
  for (const part of String(header || "").split(",")) {
    if (/rel="next"/.test(part) && /results="true"/.test(part)) return /<([^>]+)>/.exec(part)?.[1] ?? null;
  }
  return null;
};

// Unresolved issues seen in the window: counts and fixed labels only. Titles and culprits carry
// error text, so they stay in Sentry.
export async function pullSentry(opts = {}, { env = process.env, fetch = globalThis.fetch } = {}) {
  const token = env.SENTRY_AUTH_TOKEN;
  if (!token) throw new PullError("SENTRY_AUTH_TOKEN not set", 2);
  if (!env.SENTRY_ORG || !/^[a-z0-9_-]{1,64}$/.test(env.SENTRY_ORG)) throw new PullError("SENTRY_ORG not set", 2);
  if (env.SENTRY_PROJECT && !/^\d{1,20}$/.test(env.SENTRY_PROJECT)) throw new PullError("SENTRY_PROJECT takes a numeric project id");
  const since = opts.since ?? "24h";
  duration(since);
  const host = env.SENTRY_HOST || "https://sentry.io";
  const params = new URLSearchParams({ query: "is:unresolved", statsPeriod: since, limit: "100", sort: "freq" });
  if (env.SENTRY_PROJECT) params.set("project", env.SENTRY_PROJECT);
  const query = `/api/0/organizations/${env.SENTRY_ORG}/issues/?${params}`;
  let url = host + query;
  const results = [];
  let pages = 0;
  while (url) {
    if (++pages > SENTRY_MAX_ROWS / 100 + 1) throw new PullError("Sentry pagination did not finish");
    const res = await fetch(url, { headers: { Authorization: "Bearer " + token } });
    if (!res.ok) throw new PullError(`Sentry issues ${res.status}`);
    const body = await res.json();
    if (!Array.isArray(body)) throw new PullError("Sentry returned no issue list");
    for (const i of body) results.push([String(i.id), i.shortId ?? null, i.project?.slug ?? null, i.level ?? null, i.status ?? null,
      Number(i.count) || 0, Number(i.userCount) || 0, i.firstSeen ?? null, i.lastSeen ?? null]);
    if (results.length > SENTRY_MAX_ROWS) throw new PullError(`More than ${SENTRY_MAX_ROWS} issues. Narrow --since.`);
    url = nextLink(res.headers?.get?.("link"));
    if (url && !url.startsWith(host + "/api/0/")) throw new PullError("Sentry sent a next page on another host");
  }
  return { columns: SENTRY_COLUMNS, results, pages, window: { since }, query };
}

// ---- Cloudflare Analytics Engine (stub until a token exists) ----

export async function pullCloudflare(def, opts = {}, { env = process.env, fetch = globalThis.fetch } = {}) {
  const token = env.CLOUDFLARE_API_TOKEN, account = env.CLOUDFLARE_ACCOUNT_ID;
  if (!token) throw new PullError("CLOUDFLARE_API_TOKEN not set", 2);
  if (!account || !/^[a-f0-9]{32}$/.test(account)) throw new PullError("CLOUDFLARE_ACCOUNT_ID not set", 2);
  // The builder leads with explanatory comment lines; send the statement alone.
  const query = def.sql(opts).split("\n").filter(line => !line.startsWith("--")).join("\n");
  const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/analytics_engine/sql`, {
    method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "text/plain" }, body: query,
  });
  if (!res.ok) throw new PullError(`Cloudflare Analytics Engine ${res.status}`);
  const body = await res.json();
  if (!Array.isArray(body?.meta) || !Array.isArray(body?.data)) throw new PullError("Cloudflare returned no meta or data");
  const columns = body.meta.map(m => m.name);
  const results = body.data.map(row => columns.map(c => row[c] ?? null));
  const window = def.window(opts);
  if (results.length >= CF_LIMIT || (Number(body.rows_before_limit_at_least) || 0) > results.length)
    throw Object.assign(new PullError(`The response is cut off at ${results.length} rows. Narrow --since.`),
      { progress: { pages: 1, rows: results.length, window } });
  return { columns, results, pages: 1, window, query };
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
  const out = opts.out ?? join(deps.outDir ?? OUT_DIR, name + ".json");
  const meta = metaPath(out);
  const maxAge = duration(opts.maxAge ?? DEFAULT_MAX_AGE);
  if (opts.pageSize != null && !(Number.isInteger(opts.pageSize) && opts.pageSize >= 100 && opts.pageSize <= 50000))
    throw new PullError("--page-size takes 100 to 50000");
  if (opts.days != null && !(Number.isInteger(opts.days) && opts.days >= 1 && opts.days <= 90)) throw new PullError("--days takes 1 to 90");
  if (opts.since != null) duration(opts.since);

  // Credentials first: a missing token changes no file.
  let api;
  if (def.source === "posthog") {
    api = client(posthogKey({ env, exec: deps.exec, user: deps.user ?? env.USER, platform: deps.platform }), {
      fetch, host: env.POSTHOG_HOST || HOST, project: env.POSTHOG_PROJECT_ID || PROJECT });
  }
  const started = now();
  const record = { dataset: name, source: def.source, fetched_at: new Date(started).toISOString(), out };
  try {
    const qopts = { ...opts, sleep: deps.sleep };
    const got = def.source === "sentry" ? await pullSentry(opts, { env, fetch })
      : def.source === "cloudflare" ? await pullCloudflare(def, opts, { env, fetch })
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
        throw Object.assign(new PullError(`Stale: the newest row is ${span(age)} old${def.lag ? " at the window end" : ""}, past --max-age ${opts.maxAge ?? DEFAULT_MAX_AGE}.`), { progress: got });
    }
    record.elapsed_ms = now() - started;
    record.complete = true;
    writeJson(out, { columns: got.columns, results: got.results });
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

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(code => { process.exitCode = code; });
}
