// Proof: detection works on real production data today, read-only.
//
// Nothing is planted. The proof pulls today's production telemetry with the real pull script,
// checks that each pull is whole by counting the same things straight from each source, then runs
// the real triage loop on those exports against a COPY of the real ledger.
//
//   1. Pull: `scripts/telemetry-pull.mjs` for agent-current and agent-baseline (PostHog, in pages
//      of 100 rows so paging really happens), sentry-issues and cf-mcp, from ctx.root. Each meta
//      file says complete, its row count matches the file, the newest row reaches the window end,
//      and the two windows of each source do not overlap.
//   2. Cross-check: counts per event (MCP tool calls, runs started, runs finished) in the PostHog
//      export against a direct HogQL count for the same window; Sentry error events per window
//      against the Sentry events API; MCP requests per window against Cloudflare Analytics Engine.
//      The direct queries write their own test-traffic rule, so a pull that drops or keeps rows
//      shows up as a mismatch.
//   3. Test traffic: production holds local builds, audit marks and QA-window rows in the same
//      windows (counted directly); the exports hold none of them, the report accepts every row and
//      no finding's cohort names a local or audit release.
//   4. Find and triage: `scripts/loop/triage.mjs --exports --out` with TOOLDRAWER_LOOP_HOME set to
//      a folder seeded with a copy of the real ledger. It exits 0 or 1, every finding passes an
//      independent field check, each edge reader reports no invalid findings, and every ledger
//      entry keeps its status unless this run's data moved it, or a live-* tag this file checks
//      in Git itself released it. ctx.root's validateFinding must reject corrupted copies of a
//      real finding.
//
// Credentials come from the environment or the Keychain items telemetry:pull uses. They go only
// into Authorization headers; nothing here prints or writes them. Evidence holds labels, counts,
// windows and local paths only.
import { mkdirSync, writeFileSync, readFileSync, existsSync, copyFileSync } from "node:fs";
import { spawnSync, execFileSync } from "node:child_process";
import { join } from "node:path";
import os from "node:os";
import { check } from "../contract.mjs";
// Data only, from this checkout (never from ctx.root), so a patched scratch copy cannot move them.
import { QA_WINDOWS } from "../../posthog-scope.mjs";
import { COHORT_KEYS, SEVERITIES, DIRECTIONS, LABEL } from "../../loop/contracts.mjs";

const HOUR = 3600000;
const PAGE_SIZE = 100;
// The pull's own --max-age default: the newest row must be this close to the window end.
const FRESH_MS = 36 * HOUR;
// Cross-check tolerance. PostHog and Sentry windows are closed and identical on both sides, so
// only events ingested late (between the pull and the direct count) may differ, and only upward.
// Cloudflare windows roll with the clock, so the direct count runs seconds later on a slightly
// shifted window: either direction, small.
const CLOSED_TOLERANCE = n => Math.max(2, Math.ceil(n * 0.01));
const ROLLING_TOLERANCE = n => Math.max(10, Math.ceil(n * 0.02));
const CROSS_EVENTS = ["$mcp_tool_call", "td_run_started", "td_run_finished"];
const FINDING_SOURCES = ["regressions", "runs", "quality", "demand", "handoffs", "journeys", "performance", "experiments",
  "chatgpt_voice", "sentry", "edge"];
const EDGE = [
  { source: "sentry", dataset: "sentry-issues", script: "scripts/analytics/sentry-issues.mjs" },
  { source: "edge", dataset: "cf-mcp", script: "scripts/analytics/mcp-edge.mjs" },
];

// ---- Credentials and network: the environment, not the feature. Missing means the proof fails. ----

function secret(variable, service, env) {
  if (env[variable]) return env[variable];
  for (const account of [env.USER ? ["-a", env.USER] : null, []].filter(Boolean)) {
    try {
      const v = execFileSync("security", ["find-generic-password", "-s", service, ...account, "-w"],
        { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
      if (v) return v;
    } catch { /* not under this account */ }
  }
  return null;
}

async function reachable(url) {
  try { await fetch(url, { method: "HEAD", signal: AbortSignal.timeout(15000) }); return true; } catch { return false; }
}

async function getJson(url, headers, what) {
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(60000) });
  if (!res.ok) throw Error(`${what}: HTTP ${res.status}`);
  return res.json();
}

// ---- Direct counts, written here rather than imported, so they are independent of the pull ----

// Test traffic marked on the event itself: a local build, an audit mark, a debug browser.
const MARKED_TEST = "(properties.release = 'local' OR properties.audit_release IS NOT NULL OR lower(toString(properties.debug)) = 'true')";
// Rows inside the historical QA windows (half-open UTC seconds).
const IN_QA = "(" + QA_WINDOWS.map(({ from, to }) =>
  `(toUnixTimestamp(timestamp) >= ${Date.parse(from) / 1000} AND toUnixTimestamp(timestamp) < ${Date.parse(to) / 1000})`).join(" OR ") + ")";

async function hogql(posthog, sql) {
  const res = await fetch(`${posthog.host}/api/projects/${posthog.project}/query/`, {
    method: "POST", signal: AbortSignal.timeout(120000),
    headers: { Authorization: "Bearer " + posthog.key, "Content-Type": "application/json" },
    body: JSON.stringify({ query: { kind: "HogQLQuery", query: sql }, refresh: "force_blocking" }),
  });
  if (!res.ok) throw Error("Direct HogQL count: HTTP " + res.status);
  const body = await res.json();
  if (!Array.isArray(body?.columns) || !Array.isArray(body?.results)) throw Error("Direct HogQL count returned no rows");
  return body.results.map(r => Object.fromEntries(body.columns.map((c, i) => [c, r[i]])));
}

// Per window and event: every row, rows marked as test traffic, unmarked rows in a QA window, and
// real rows. The window bounds come back too, so a day rolling over mid-run is visible.
async function posthogDirect(posthog) {
  const rows = await hogql(posthog, [
    "SELECT if(timestamp >= toStartOfDay(now()) - INTERVAL 7 DAY, 'current', 'baseline') AS period, event,",
    "  count() AS any_rows,",
    `  countIf(${MARKED_TEST}) AS marked_test,`,
    `  countIf(NOT ${MARKED_TEST} AND ${IN_QA}) AS qa_window,`,
    `  countIf(NOT ${MARKED_TEST} AND NOT ${IN_QA}) AS real_rows`,
    "FROM events",
    "WHERE (startsWith(event, 'td_') OR event = '$mcp_tool_call')",
    "  AND timestamp >= toStartOfDay(now()) - INTERVAL 14 DAY AND timestamp < toStartOfDay(now())",
    "GROUP BY period, event",
  ].join("\n"));
  const bounds = await hogql(posthog, "SELECT toString(toStartOfDay(now()) - INTERVAL 14 DAY) AS baseline_from, " +
    "toString(toStartOfDay(now()) - INTERVAL 7 DAY) AS current_from, toString(toStartOfDay(now())) AS current_to");
  const out = { bounds: bounds[0], current: {}, baseline: {} };
  for (const r of rows) out[r.period][r.event] = { any: +r.any_rows, marked: +r.marked_test, qa: +r.qa_window, real: +r.real_rows };
  return out;
}

async function sentryDirect(sentry, window) {
  const H = { Authorization: "Bearer " + sentry.token };
  let org = sentry.env.SENTRY_ORG;
  if (!org) {
    const orgs = await getJson(sentry.host + "/api/0/organizations/", H, "Sentry organizations");
    if (orgs.length !== 1) throw Error("Sentry token sees " + orgs.length + " organizations; set SENTRY_ORG");
    org = orgs[0].slug;
  }
  let project = sentry.env.SENTRY_PROJECT;
  if (!/^\d+$/.test(project || "")) {
    const all = await getJson(`${sentry.host}/api/0/organizations/${org}/projects/`, H, "Sentry projects");
    const pick = project ? all.filter(p => p.slug === project) : all.length === 1 ? all : all.filter(p => /tooldrawer/.test(p.slug));
    if (pick.length !== 1) throw Error("Sentry project not found; set SENTRY_PROJECT");
    project = String(pick[0].id);
  }
  const count = async (start, end, query) => {
    const params = new URLSearchParams({ dataset: "errors", project, environment: sentry.env.SENTRY_ENVIRONMENT || "production",
      start, end, query, field: "count()" });
    const body = await getJson(`${sentry.host}/api/0/organizations/${org}/events/?${params}`, H, "Sentry events");
    return Number(body?.data?.[0]?.["count()"] ?? 0);
  };
  return {
    current: { real: await count(window.from, window.to, "!has:qa_run"), qa_run: await count(window.from, window.to, "has:qa_run") },
    baseline: { real: await count(window.baseline_from, window.baseline_to, "!has:qa_run"),
      qa_run: await count(window.baseline_from, window.baseline_to, "has:qa_run") },
  };
}

async function cloudflareDirect(cf, window) {
  const H = { Authorization: "Bearer " + cf.token };
  let account = cf.env.CLOUDFLARE_ACCOUNT_ID;
  if (!account) {
    const body = await getJson("https://api.cloudflare.com/client/v4/accounts?per_page=50", H, "Cloudflare accounts");
    if (body?.result?.length !== 1) throw Error("Cloudflare token sees " + body?.result?.length + " accounts; set CLOUDFLARE_ACCOUNT_ID");
    account = body.result[0].id;
  }
  const since = /^(\d+)([mhd])$/.exec(window.since);
  if (!since) throw Error("cf-mcp meta has no window.since");
  const minutes = Number(since[1]) * { m: 1, h: 60, d: 1440 }[since[2]];
  const total = minutes + window.baseline_days * 1440;
  // Test traffic at the edge: local builds and audit probes. Discovery requests are not MCP calls.
  const test = "(blob9 = 'local' OR startsWith(blob9, 'audit-'))";
  const sql = [
    `SELECT if(timestamp >= now() - INTERVAL '${minutes}' MINUTE, 'current', 'baseline') AS period,`,
    "  sum(_sample_interval) AS any_requests,",
    `  sum(if(${test}, _sample_interval, 0)) AS test_requests,`,
    `  sum(if(NOT ${test} AND blob1 != 'discovery', _sample_interval, 0)) AS real_requests`,
    "FROM tooldrawer_mcp",
    `WHERE timestamp >= now() - INTERVAL '${total}' MINUTE`,
    "GROUP BY period",
  ].join("\n");
  const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/analytics_engine/sql`,
    { method: "POST", headers: { ...H, "Content-Type": "text/plain" }, body: sql, signal: AbortSignal.timeout(60000) });
  if (!res.ok) throw Error("Cloudflare Analytics Engine: HTTP " + res.status);
  const body = await res.json();
  const out = { current: { any: 0, test: 0, real: 0 }, baseline: { any: 0, test: 0, real: 0 } };
  for (const r of body?.data || []) out[r.period] = { any: +r.any_requests, test: +r.test_requests, real: +r.real_requests };
  return out;
}

// ---- Reading what the feature wrote ----

const readJson = file => { try { return JSON.parse(readFileSync(file, "utf8")); } catch { return null; } };
const utc = s => typeof s === "string" ? Date.parse(/(?:Z|[+-]\d\d:?\d\d)$/.test(s) ? s.replace(" ", "T") : s.replace(" ", "T") + "Z") : NaN;
const countBy = (list, key) => list.reduce((m, x) => (m[key(x)] = (m[key(x)] || 0) + 1, m), {});

// The last record per finding id, like the runner's own reader.
function ledgerStatuses(file) {
  const byId = new Map();
  if (!existsSync(file)) return byId;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try { const r = JSON.parse(line); if (r?.id) byId.set(r.id, r); } catch { /* the runner skips it too */ }
  }
  return byId;
}

// ---- Releases, read from Git here, without the loop's own lookup ----

// Every live-* tag with the commit an annotated tag points at (empty for a lightweight one). Read
// before triage runs, so triage cannot make the tag it cites. No tags, or no Git, back nothing.
export function releaseTags(root) {
  try {
    return execFileSync("git", ["for-each-ref", "refs/tags/live-*",
      "--format=%(refname:strip=2) %(creatordate:unix) %(*objectname)"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
      .split("\n").filter(Boolean).map(l => { const [tag, at, commit] = l.split(" "); return { tag, at: Number(at) * 1000, commit }; });
  } catch { return []; }
}

// Why the ledger's move out of `merged` is not backed by a release, or null when it is. The entry
// must name the same fix as before, and the tag must be the first release that contains that fix.
export function releaseProblem(was, now, { tags, root, from, to }) {
  if (was.status !== "merged") return "was not merged";
  for (const k of ["kind", "pr", "merge_commit", "fix_commit", "base_commit", "merged_at"]) if (was[k] !== now[k]) return k + " changed";
  const steps = now.status === "released" ? ["released"] : ["released", "verified_in_field"];
  const past = was.history ?? [], added = (now.history ?? []).slice(past.length);
  if (JSON.stringify((now.history ?? []).slice(0, past.length)) !== JSON.stringify(past)) return "earlier history changed";
  if (added.map(h => h.status).join() !== steps.join() || added[0].ref !== now.release) return "history does not record the release";
  if (added.some(h => h.by !== "triage" || !(Date.parse(h.at) >= from && Date.parse(h.at) <= to))) return "not moved by this run";

  // npm run release tags the commit it deployed, after its live checks: annotated, live-<date>-<sha7>.
  const tag = tags.find(t => t.tag === now.release);
  if (!tag) return "no such live tag before triage ran";
  if (!/^live-\d{8}-[0-9a-f]{7}$/.test(tag.tag) || !tag.commit.startsWith(tag.tag.slice(-7))) return "not a release tag for its commit";
  if (Date.parse(now.release_at) !== tag.at || tag.at > from) return "release time does not match the tag";
  if (now.release_commit != null && !tag.commit.startsWith(now.release_commit)) return "release commit does not match the tag";
  const fix = was.merge_commit ?? was.fix_commit;
  if (!/^[0-9a-f]{7,40}$/.test(fix || "")) return "no fix commit";
  const git = (...args) => spawnSync("git", args, { cwd: root, encoding: "utf8" });
  const full = git("rev-parse", "--verify", "--quiet", fix + "^{commit}").stdout?.trim();
  if (!full?.startsWith(fix)) return "fix commit not found";
  const contains = t => git("merge-base", "--is-ancestor", full, t.commit).status === 0;
  if (!contains(tag)) return "tag does not contain the fix";
  if (tags.some(t => t.at < tag.at && t.commit && contains(t))) return "an earlier release contains the fix";
  return null;
}

// Status changes nothing in this run explains. A regressed finding may move its entry, and triage
// may verify one it lists. Leaving `merged` for a release always needs the release itself.
export function ledgerMoves({ before, after, regressed, verified, ...release }) {
  const changed = [...before.values()].filter(r => after.get(r.id)?.status !== r.status);
  const unexplained = [], released = [];
  for (const was of changed) {
    const now = after.get(was.id);
    const claimed = now?.status === "released" || was.status === "merged" && now?.status === "verified_in_field";
    const problem = claimed ? releaseProblem(was, now, release) : null;
    if (claimed && !problem) released.push({ id: was.id, tag: now.release });
    const explained = !problem && (now?.status === "released" || regressed.has(was.id) || verified.has(was.id) && now?.status === "verified_in_field");
    if (!explained) unexplained.push(`${was.id}: ${was.status} -> ${now?.status}${problem ? ` (${problem})` : ""}`);
  }
  return { changed, unexplained, released };
}

// Every field a finding must carry, checked here without the repo's validator.
function fieldProblems(f, windows) {
  const p = [];
  const num = v => v === null || typeof v === "number" && Number.isFinite(v);
  if (f?.v !== 1) p.push("v");
  if (!LABEL.test(f?.id || "")) p.push("id");
  if (!LABEL.test(f?.metric || "")) p.push("metric");
  if (!FINDING_SOURCES.includes(f?.source)) p.push("source");
  if (!f?.cohort || typeof f.cohort !== "object") p.push("cohort");
  else for (const [k, v] of Object.entries(f.cohort)) if (!COHORT_KEYS.includes(k) || typeof v !== "string" || !LABEL.test(v)) p.push("cohort." + k);
  for (const k of ["current", "baseline", "lower", "upper"]) if (!(k in (f || {})) || !num(f[k])) p.push(k);
  if (!Number.isInteger(f?.n) || f.n < 0) p.push("n");
  if (!SEVERITIES.includes(f?.severity)) p.push("severity");
  if (!DIRECTIONS.includes(f?.direction)) p.push("direction");
  const from = utc(f?.window?.from), to = utc(f?.window?.to);
  if (!Number.isFinite(from) || !Number.isFinite(to) || from > to) p.push("window");
  else {
    // A finding's window lies inside the export it came from (a minute of slack for rounding).
    const w = windows[f.source === "sentry" ? "sentry" : f.source === "edge" ? "edge" : "posthog"];
    if (w && (from < w.from - 60000 || to > w.to + 60000)) p.push("window outside its export");
  }
  return p;
}

// Quiet windows can produce no edge findings. Exercise the same builder on the actual
// request totals in isolation, without adding a finding to the export or the ledger.
export function edgeControl(root, window, current, baseline) {
  const code = `import { makeFinding } from "./scripts/analytics/edge-findings.mjs";
    import { readFileSync } from "node:fs";
    const { window, current, baseline } = JSON.parse(readFileSync(0, "utf8"));
    const ctx = { window, ids: new Set(), invalid: 0, out: [] };
    makeFinding(ctx, { source: "edge", metric: "edge.requests", cohort: {}, current, baseline,
      n: current, severity: "low", direction: "new" });
    console.log(JSON.stringify(ctx.out));`;
  const rows = JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", code],
    { cwd: root, input: JSON.stringify({ window, current, baseline }), encoding: "utf8" }));
  const [row] = rows;
  return rows.length === 1 && row.source === "edge" && row.window?.from === window.from &&
    row.window?.to === window.to && row.current === current && row.baseline === baseline ? row : null;
}

// Corrupted copies of one real finding: each breaks one rule validateFinding exists to enforce.
function corruptions(f) {
  const c = structuredClone(f);
  const { window: _w, ...noWindow } = c;
  return {
    "unknown cohort dimension": { ...c, cohort: { ...c.cohort, user_email: "someone" } },
    "free text in a cohort value": { ...c, cohort: { ...c.cohort, tool: "Hello there, see https://example.com" } },
    "no window": noWindow,
    "unknown severity": { ...c, severity: "urgent" },
    "unknown direction": { ...c, direction: "worse" },
    "fractional n": { ...c, n: 1.5 },
    "current as text": { ...c, current: "0.5" },
    "query in repro path": { ...c, repro: { url_path: "/voice?text=hello" } },
    "wrong version": { ...c, v: 2 },
  };
}

export const proof = {
  id: "live-detection",
  title: "Production data today: pulled whole, matches each source, no test traffic, triaged without touching the real ledger",
  needs: ["keychain", "network"],
  mutations: [
    { id: "pull-first-page", describe: "The PostHog pull stops after its first page",
      patch: [{ file: "scripts/telemetry-pull.mjs", find: "if (page.results.length < pageSize) {", replace: "if (true) {" }] },
    { id: "pull-silent-cap", describe: "The PostHog pull stops after its first page and no longer compares its rows with the window count",
      patch: [{ file: "scripts/telemetry-pull.mjs", find: "if (page.results.length < pageSize) {", replace: "if (true) {" },
        { file: "scripts/telemetry-pull.mjs", find: "if (results.length !== total)", replace: "if (false)" }] },
    { id: "export-drops-tool-calls", describe: "The export query silently leaves out MCP tool calls, in its count and its rows alike",
      patch: [{ file: "scripts/analytics/export.mjs", find: `["$mcp_tool_call", ...Object.keys`, replace: "[...Object.keys" }] },
    { id: "pull-keeps-test-traffic", describe: "The shared test-traffic filter no longer drops local builds and audit marks",
      patch: [{ file: "scripts/posthog-scope.mjs", find: "return `properties.release != 'local' AND properties.audit_release IS NULL AND ${NOT_DEBUG_SQL}",
        replace: "return `${NOT_DEBUG_SQL}" }] },
    { id: "edge-keeps-audit", describe: "The MCP edge query no longer drops audit probes",
      patch: [{ file: "scripts/analytics/mcp-edge.mjs", find: `"blob9 NOT LIKE 'audit-%'", `, replace: "" }] },
    { id: "validator-loose", describe: "validateFinding accepts a cohort dimension it does not know",
      patch: [{ file: "scripts/loop/contracts.mjs", find: `if (!COHORT_KEYS.includes(k)) fail("finding.cohort", "unknown dimension " + k);`, replace: "" }] },
    { id: "finder-drops-window", describe: "The edge finders build findings without a window",
      patch: [{ file: "scripts/analytics/edge-findings.mjs", find: "severity, direction, window: { from: ctx.window.from, to: ctx.window.to },",
        replace: "severity, direction," }] },
    { id: "finder-drops-source", describe: "The edge finders build findings without naming their source",
      patch: [{ file: "scripts/analytics/edge-findings.mjs", find: "v: VERSION, id: id ?? edgeId(metric, cohort), source, metric, cohort,",
        replace: "v: VERSION, id: id ?? edgeId(metric, cohort), metric, cohort," }] },
  ],

  async run(ctx) {
    const env = ctx.env;
    const work = ctx.outDir;
    const exportsDir = join(work, "exports");
    mkdirSync(exportsDir, { recursive: true });
    const checks = [];
    const add = (...a) => { checks.push(check(...a)); return checks.at(-1).pass; };
    const infra = (...a) => { const c = check(...a); c.infra = true; checks.push(c); return c.pass; };
    const evidence = { work, exports: {}, direct: {}, test_traffic: {}, cross_checks: {}, notes: [] };

    // ---- Environment: credentials and network. Missing ones fail the proof by name. ----
    const creds = {
      posthog: secret("POSTHOG_PERSONAL_API_KEY", "posthog-personal-api-key", env),
      sentry: secret("SENTRY_AUTH_TOKEN", "sentry-auth-token", env),
      cloudflare: secret("CLOUDFLARE_API_TOKEN", "cloudflare-api-token", env),
    };
    const missing = Object.entries(creds).filter(([, v]) => !v).map(([k]) => k);
    if (missing.length) throw Error("Missing credentials: " + missing.join(", ") +
      " (Keychain items posthog-personal-api-key, sentry-auth-token, cloudflare-api-token, or their environment variables)");
    const posthogHost = env.POSTHOG_HOST || "https://us.posthog.com", sentryHost = env.SENTRY_HOST || "https://sentry.io";
    const hosts = [posthogHost, sentryHost, "https://api.cloudflare.com"];
    const down = [];
    for (const h of hosts) if (!(await reachable(h))) down.push(h);
    if (down.length) throw Error("No network to " + down.join(", "));
    infra("credentials and network present", true, "posthog, sentry, cloudflare reachable", "posthog, sentry, cloudflare reachable");

    // ---- The real ledger: copied in, never written ----
    const realHome = env.TOOLDRAWER_LOOP_HOME || join(os.homedir(), ".local", "share", "tooldrawer-loop");
    const realLedger = join(realHome, "ledger.jsonl");
    const home = join(work, "loop-home");
    mkdirSync(home, { recursive: true });
    const seeded = join(home, "ledger.jsonl");
    if (existsSync(realLedger)) copyFileSync(realLedger, seeded); else writeFileSync(seeded, "");
    const realBefore = existsSync(realLedger) ? readFileSync(realLedger, "utf8") : "";
    const before = ledgerStatuses(seeded);
    const started = Date.now();

    // ---- 1. Pull, from ctx.root, as the triage runner would (plus small pages) ----
    const pull = (ds, extra) => {
      const out = join(exportsDir, ds + ".json");
      const r = spawnSync(process.execPath, ["scripts/telemetry-pull.mjs", ds, "--out", out, "--json", ...extra],
        { cwd: ctx.root, env, encoding: "utf8", timeout: 10 * 60000, maxBuffer: 64 << 20 });
      if (r.error) throw Error("Could not run telemetry:pull " + ds + ": " + r.error.message);
      if (r.status === 2) throw Error("telemetry:pull " + ds + " says a credential is not set or was refused");
      const meta = readJson(out.replace(/\.json$/, ".meta.json"));
      const data = readJson(out);
      evidence.exports[ds] = { exit: r.status, complete: meta?.complete ?? null, rows: meta?.rows ?? null, pages: meta?.pages ?? null,
        window: meta?.window ?? null, newest: meta?.newest ?? null, ...(meta?.reason && { reason: meta.reason.slice(0, 160) }) };
      return { ds, status: r.status, meta, data };
    };
    const pulled = {
      "agent-current": pull("agent-current", ["--page-size", String(PAGE_SIZE)]),
      "agent-baseline": pull("agent-baseline", ["--page-size", String(PAGE_SIZE), "--allow-empty"]),
      "sentry-issues": pull("sentry-issues", ["--allow-empty"]),
      "cf-mcp": pull("cf-mcp", ["--allow-empty"]),
    };
    // Direct counts right after the pulls, so the rolling edge windows barely move.
    const direct = {};
    try {
      direct.cloudflare = pulled["cf-mcp"].meta?.window ? await cloudflareDirect({ token: creds.cloudflare, env }, pulled["cf-mcp"].meta.window) : null;
      direct.sentry = pulled["sentry-issues"].meta?.window ? await sentryDirect({ token: creds.sentry, host: sentryHost, env }, pulled["sentry-issues"].meta.window) : null;
      direct.posthog = await posthogDirect({ key: creds.posthog, host: posthogHost, project: env.POSTHOG_PROJECT_ID || "817129" });
    } catch (e) { throw Error("Direct count failed: " + e.message); }
    evidence.direct = direct;

    for (const p of Object.values(pulled)) {
      add(`${p.ds}: pull exits 0 and its meta says complete`, p.status === 0 && p.meta?.complete === true, "exit 0, complete",
        `exit ${p.status}, complete ${p.meta?.complete ?? "no meta"}${p.meta?.reason ? " (" + p.meta.reason.slice(0, 120) + ")" : ""}`);
      const rows = Array.isArray(p.data?.results) ? p.data.results.length : null;
      add(`${p.ds}: meta row count matches the file`, rows !== null && rows === p.meta?.rows, p.meta?.rows ?? "a meta row count", rows ?? "no file");
    }

    // Rows > 0, unless production has no such events at all in that window (then the pull is right to be empty).
    const phAny = period => Object.values(direct.posthog[period]).reduce((t, e) => t + e.any, 0);
    for (const [ds, period] of [["agent-current", "current"], ["agent-baseline", "baseline"]]) {
      const rows = pulled[ds].meta?.rows ?? 0, any = phAny(period);
      add(`${ds}: holds rows, or production has no events in its window`, rows > 0 || any === 0,
        "rows > 0 (or 0 events of any kind in production)", `${rows} rows; production has ${any} td_* or MCP events, test traffic included`);
      if (rows === 0 && any === 0) evidence.notes.push(`${ds}: production has no td_* or MCP events at all in ${JSON.stringify(pulled[ds].meta?.window)}; regressions against it cannot be judged yet`);
    }
    const seTotal = direct.sentry ? direct.sentry.current.real + direct.sentry.baseline.real : null;
    add("sentry-issues: holds rows, or Sentry has no events in its windows", (pulled["sentry-issues"].meta?.rows ?? 0) > 0 || seTotal === 0,
      "rows > 0", `${pulled["sentry-issues"].meta?.rows ?? "none"} rows; Sentry counts ${seTotal ?? "unknown"} events`);
    const cfTotal = direct.cloudflare ? direct.cloudflare.current.real + direct.cloudflare.baseline.real : null;
    add("cf-mcp: holds rows, or the edge has no requests in its windows", (pulled["cf-mcp"].meta?.rows ?? 0) > 0 || cfTotal === 0,
      "rows > 0", `${pulled["cf-mcp"].meta?.rows ?? "none"} rows; Analytics Engine counts ${cfTotal ?? "unknown"} requests`);

    // Windows: the PostHog windows are the last two whole UTC days-aligned weeks and do not overlap;
    // the newest row reaches the window end. The edge windows end at the pull and do not overlap.
    const cw = pulled["agent-current"].meta?.window, bw = pulled["agent-baseline"].meta?.window;
    const b = direct.posthog.bounds;
    infra("PostHog: the day did not roll over between the pull and the direct count",
      cw?.from === b.current_from && cw?.to === b.current_to && bw?.from === b.baseline_from,
      `${b.baseline_from} / ${b.current_from} / ${b.current_to}`, `${bw?.from} / ${cw?.from} / ${cw?.to}`);
    add("PostHog: baseline and current windows do not overlap", !!cw && !!bw && utc(bw.to) <= utc(cw.from) && utc(bw.from) < utc(bw.to) && utc(cw.from) < utc(cw.to),
      "baseline.to <= current.from", `${bw?.from}..${bw?.to} then ${cw?.from}..${cw?.to}`);
    for (const ds of ["agent-current", "agent-baseline"]) {
      const m = pulled[ds].meta;
      if (!m?.rows) continue;
      const gap = utc(m.window?.to) - Date.parse(m.newest);
      add(`${ds}: newest row is within 36 h of the window end`, gap >= 0 && gap <= FRESH_MS, "0 to 36 h",
        Number.isFinite(gap) ? (gap / HOUR).toFixed(1) + " h" : "no newest row");
    }
    for (const ds of ["sentry-issues", "cf-mcp"]) {
      const m = pulled[ds].meta, w = m?.window;
      const lag = Date.parse(m?.fetched_at) - utc(w?.to);
      add(`${ds}: windows end at the pull and do not overlap`, !!w && Math.abs(lag) <= 5 * 60000 && utc(w.baseline_to) <= utc(w.from) && utc(w.from) < utc(w.to),
        "current ends within 5 min of the pull; baseline.to <= current.from",
        w ? `current ends ${Math.round(lag / 1000)} s from the pull; ${w.baseline_from}..${w.baseline_to} then ${w.from}..${w.to}` : "no window");
    }

    // ---- 2. Cross-check each export against its source ----
    const cur = pulled["agent-current"].data, curCols = cur?.columns || [];
    const col = name => curCols.indexOf(name);
    const curRows = cur?.results || [];
    const exportCounts = countBy(curRows, r => r[col("event")]);
    for (const event of CROSS_EVENTS) {
      // `real` leaves out marked test traffic and the unmarked rows inside QA windows.
      const expected = direct.posthog.current[event]?.real ?? 0;
      const got = exportCounts[event] ?? 0;
      const diff = expected - got;
      evidence.cross_checks["posthog " + event] = { export: got, direct: expected, tolerance: CLOSED_TOLERANCE(expected) };
      add(`agent-current: ${event} count matches a direct HogQL count`, diff >= 0 && diff <= CLOSED_TOLERANCE(expected),
        `${expected} (direct; late rows may add up to ${CLOSED_TOLERANCE(expected)})`, `${got} in the export`);
    }
    const baseRows = pulled["agent-baseline"].data?.results?.length ?? null;
    const baseExpected = Object.values(direct.posthog.baseline).reduce((t, e) => t + e.real, 0);
    const baseAny = phAny("baseline");
    // With no events of any kind the export must be empty; otherwise its rows are at most the real ones.
    add("agent-baseline: row count agrees with production", baseRows !== null && (baseAny === 0 ? baseRows === 0 : baseRows > 0 && baseRows <= baseExpected),
      baseAny === 0 ? "0 (production has none)" : `1..${baseExpected}`, baseRows ?? "no file");

    const se = pulled["sentry-issues"].data, seCols = se?.columns || [];
    const seSum = period => (se?.results || []).filter(r => r[seCols.indexOf("period")] === period).reduce((t, r) => t + Number(r[seCols.indexOf("events")]), 0);
    for (const period of ["current", "baseline"]) {
      const expected = direct.sentry?.[period]?.real ?? null, got = seSum(period), diff = expected - got;
      evidence.cross_checks["sentry " + period] = { export: got, direct: expected, tolerance: CLOSED_TOLERANCE(expected ?? 0) };
      add(`sentry-issues: ${period} error events match the Sentry events API`, expected !== null && diff >= 0 && diff <= CLOSED_TOLERANCE(expected),
        `${expected} (late events may add up to ${CLOSED_TOLERANCE(expected ?? 0)})`, got);
    }
    const cf = pulled["cf-mcp"].data, cfCols = cf?.columns || [];
    const cfSum = period => (cf?.results || []).filter(r => r[cfCols.indexOf("period")] === period).reduce((t, r) => t + Number(r[cfCols.indexOf("requests")]), 0);
    for (const period of ["current", "baseline"]) {
      const expected = direct.cloudflare?.[period]?.real ?? null, got = cfSum(period);
      evidence.cross_checks["cloudflare " + period] = { export: got, direct: expected, tolerance: ROLLING_TOLERANCE(expected ?? 0) };
      add(`cf-mcp: ${period} MCP requests match Analytics Engine`, expected !== null && Math.abs(expected - got) <= ROLLING_TOLERANCE(expected),
        `${expected} ± ${ROLLING_TOLERANCE(expected ?? 0)} (rolling window)`, got);
    }

    // ---- 3. Test traffic: present in production, absent from the exports ----
    const sum = (o, k) => Object.values(o).reduce((t, e) => t + e[k], 0);
    const phMarked = sum(direct.posthog.current, "marked") + sum(direct.posthog.baseline, "marked");
    const phQa = sum(direct.posthog.current, "qa") + sum(direct.posthog.baseline, "qa");
    const relAt = col("release"), auditAt = col("audit_release"), tsAt = col("timestamp");
    const qaSpans = QA_WINDOWS.map(w => [Date.parse(w.from), Date.parse(w.to)]);
    const allPh = [...curRows, ...(pulled["agent-baseline"].data?.results || [])];
    const exportMarked = allPh.filter(r => r[relAt] === "local" || (r[auditAt] != null && r[auditAt] !== "")).length;
    const exportQa = allPh.filter(r => { const t = utc(r[tsAt]); return qaSpans.some(([a, z]) => t >= a && t < z); }).length;
    evidence.test_traffic = {
      posthog_marked_in_production: phMarked, posthog_qa_window_in_production: phQa, posthog_marked_in_export: exportMarked, posthog_qa_window_in_export: exportQa,
      sentry_qa_run_in_production: direct.sentry ? direct.sentry.current.qa_run + direct.sentry.baseline.qa_run : null,
      cloudflare_test_in_production: direct.cloudflare ? direct.cloudflare.current.test + direct.cloudflare.baseline.test : null,
    };
    infra("production holds test traffic to filter (local, audit or QA-window rows)", phMarked + phQa > 0, "> 0", phMarked + phQa);
    add("PostHog exports hold no local-build or audit-marked rows", relAt >= 0 && auditAt >= 0 && exportMarked === 0,
      `0 of the ${phMarked} in production`, relAt < 0 || auditAt < 0 ? "no release or audit_release column" : exportMarked);
    add("PostHog exports hold no rows from the QA windows", tsAt >= 0 && exportQa === 0, `0 of the ${phQa} in production`, exportQa);
    if (!evidence.test_traffic.sentry_qa_run_in_production) evidence.notes.push("Sentry has no qa_run events in these windows, so its qa_run filter is not exercised today");

    // The report accepts every exported row: nothing it would drop as test traffic reached it.
    const rep = spawnSync(process.execPath, ["scripts/agent-report.mjs", join(exportsDir, "agent-current.json"), join(exportsDir, "agent-baseline.json")],
      { cwd: ctx.root, env, encoding: "utf8", timeout: 10 * 60000, maxBuffer: 256 << 20 });
    let report = null;
    try { report = JSON.parse(rep.stdout); } catch {}
    const cov = report?.coverage;
    evidence.report = cov ? { accepted: cov.accepted, skipped: cov.skipped, baseline: cov.baseline, baseline_skipped: cov.baseline_skipped } : { exit: rep.status };
    add("analytics:report accepts every exported row and skips none as test traffic",
      !!cov && cov.accepted === curRows.length && cov.skipped === 0 && cov.baseline_skipped === 0,
      `accepted ${curRows.length}, skipped 0`, cov ? `accepted ${cov.accepted}, skipped ${cov.skipped}, baseline skipped ${cov.baseline_skipped}` : "no report (exit " + rep.status + ")");

    // ---- 4. Find and triage on the real exports, against the copied ledger ----
    // The repro mapper lists QA flows through Playwright, which needs the built UI.
    if (!existsSync(join(ctx.root, "src/worker/html.generated.js"))) {
      const bu = spawnSync("npm", ["run", "--silent", "build:ui"], { cwd: ctx.root, env, encoding: "utf8", timeout: 5 * 60000 });
      if (bu.status !== 0) throw Error("npm run build:ui failed: " + String(bu.stderr).trim().split("\n").slice(-2).join(" | "));
    }
    const out = join(work, "loop");
    const tags = releaseTags(ctx.root);
    const triageFrom = Date.now();
    const tr = spawnSync(process.execPath, ["scripts/loop/triage.mjs", "--json", "--exports", exportsDir, "--out", out],
      { cwd: ctx.root, env: { ...env, TOOLDRAWER_LOOP_HOME: home }, encoding: "utf8", timeout: 15 * 60000, maxBuffer: 64 << 20 });
    const triageTo = Date.now();
    if (tr.error) throw Error("Could not run triage: " + tr.error.message);
    let tj = null;
    try { tj = JSON.parse(tr.stdout); } catch {}
    const steps = (tj?.steps || []).map(s => s.step + ":" + s.state);
    add("triage exits 0 or 1, never 2", tr.status === 0 || tr.status === 1, "0 or 1",
      tr.status + (tr.status === 2 ? " (" + (tj?.next?.[0] || String(tr.stderr).trim().split("\n").at(-1) || "").slice(0, 160) + ")" : ""));
    add("triage ran find on all three sources and repro", ["find", "find:sentry", "find:cloudflare"].every(s => steps.includes(s + ":ok"))
      && steps.some(s => s.startsWith("repro:ok")), "find, find:sentry, find:cloudflare, repro all ok", steps.filter(s => !s.startsWith("pull:")).join(", ") || "no steps");
    const findings = readJson(join(out, "findings.json"))?.findings || [];
    const windows = {
      posthog: cw && { from: utc(cw.from), to: utc(cw.to) },
      sentry: pulled["sentry-issues"].meta?.window && { from: utc(pulled["sentry-issues"].meta.window.from), to: utc(pulled["sentry-issues"].meta.window.to) },
      edge: pulled["cf-mcp"].meta?.window && { from: utc(pulled["cf-mcp"].meta.window.from), to: utc(pulled["cf-mcp"].meta.window.to) },
    };
    const bad = findings.map(f => ({ f, p: fieldProblems(f, windows) })).filter(x => x.p.length);
    add("every finding carries every field, checked independently of validateFinding", bad.length === 0, "0 findings with problems",
      bad.length ? bad.slice(0, 4).map(x => (x.f?.source ?? "?") + ": " + x.p.join("+")).join("; ") : `0 of ${findings.length}`);
    const testCohorts = findings.filter(f => f?.cohort?.release === "local" || /^audit-/.test(f?.cohort?.release || ""));
    add("no finding's cohort is a local or audit release", testCohorts.length === 0, 0, testCohorts.length);

    // Each edge reader on its own: no finding it built was dropped as invalid, and triage kept them all.
    for (const e of EDGE) {
      const r = spawnSync(process.execPath, [e.script, join(exportsDir, e.dataset + ".json"), "--json"], { cwd: ctx.root, env, encoding: "utf8", maxBuffer: 64 << 20 });
      let j = null;
      try { j = JSON.parse(r.stdout); } catch {}
      const inTriage = findings.filter(f => f?.source === e.source).length;
      evidence["reader_" + e.source] = j ? { findings: j.findings?.length, invalid: j.invalid, rows_skipped: j.rows_skipped } : { exit: r.status };
      add(`${e.dataset} reader drops no finding as invalid, and triage keeps all of them`, !!j && j.invalid === 0 && j.findings.length === inTriage,
        `invalid 0, findings = triage's ${e.source} findings`, j ? `invalid ${j.invalid}, reader ${j.findings.length}, triage ${inTriage}` : "reader exit " + r.status);
    }

    const edgeWindow = pulled["cf-mcp"].meta?.window;
    const control = edgeWindow && edgeControl(ctx.root, edgeWindow, cfSum("current"), cfSum("baseline"));
    add("edge builder preserves the source, window and request counts even without alerts",
      !!control, "one complete edge record", control ? "one complete edge record" : "missing or malformed");

    // Prefer a live finding. A quiet day still exercises the validator on the isolated record.
    const sample = findings.find(f => !fieldProblems(f, windows).length) ?? control;
    if (sample) {
      const cases = { original: sample, ...corruptions(sample) };
      const casesFile = join(work, "validator-cases.json");
      writeFileSync(casesFile, JSON.stringify(cases));
      const code = `import { validateFinding } from ${JSON.stringify(join(ctx.root, "scripts/loop/contracts.mjs"))};
        import { readFileSync } from "node:fs";
        const cases = JSON.parse(readFileSync(process.argv[1], "utf8"));
        const out = {};
        for (const [k, f] of Object.entries(cases)) { try { validateFinding(f); out[k] = "accepted"; } catch { out[k] = "rejected"; } }
        console.log(JSON.stringify(out));`;
      const v = spawnSync(process.execPath, ["--input-type=module", "-e", code, casesFile], { cwd: ctx.root, env, encoding: "utf8" });
      let verdicts = null;
      try { verdicts = JSON.parse(v.stdout); } catch {}
      if (!verdicts) throw Error("Could not run validateFinding: " + String(v.stderr).trim().split("\n").at(-1));
      const wrong = Object.entries(verdicts).filter(([k, r]) => (k === "original") !== (r === "accepted")).map(([k]) => k);
      evidence.validator = { isolated_control: sample === control, sample_source: sample.source, cases: Object.keys(verdicts).length };
      add("validateFinding accepts the sample and rejects each corrupted copy", wrong.length === 0,
        `original accepted, ${Object.keys(verdicts).length - 1} corruptions rejected`, wrong.length ? "wrong on: " + wrong.join(", ") : "all as expected");
    } else {
      add("a well-formed sample exists to probe validateFinding with", false, "at least one finding", findings.length + " findings, none well-formed");
    }

    // The ledger: every entry from the real one keeps its status unless this run's data or a release moved it.
    const after = ledgerStatuses(seeded);
    const regressedIds = new Set(findings.filter(f => f?.direction === "regressed").map(f => f.id));
    const verifiedIds = new Set(tj?.verified || []);
    const { changed, unexplained, released } = ledgerMoves({ before, after, regressed: regressedIds, verified: verifiedIds,
      tags, root: ctx.root, from: triageFrom, to: triageTo });
    evidence.ledger = { seeded_from: existsSync(realLedger) ? realLedger : "none (empty)", entries: before.size, changed: changed.length,
      released, statuses: countBy([...before.values()], r => r.status) };
    add("every real ledger entry keeps its status unless this run's data moved it", unexplained.length === 0,
      "0 unexplained changes", unexplained.length ? unexplained.join("; ")
        : `0 of ${before.size} entries (${changed.length} moved, ${released.length} of them by a release tag checked in Git)`);
    // The real ledger gained nothing from this run (another thread may still append its own lines).
    const realAfter = existsSync(realLedger) ? readFileSync(realLedger, "utf8") : "";
    const added = realAfter.startsWith(realBefore) ? realAfter.slice(realBefore.length).split("\n").filter(Boolean) : null;
    const lastSeen = l => { try { return Date.parse(JSON.parse(l).last_seen); } catch { return NaN; } };
    const ours = added === null ? null : added.filter(l => l.includes(work) || findings.some(f => l.includes(`"id":"${f.id}"`) && lastSeen(l) >= started));
    infra("the real ledger is untouched by this run", ours !== null && ours.length === 0, "no line written by this run",
      ours === null ? "the real ledger was rewritten" : ours.length + " lines from this run");

    evidence.triage = { exit: tr.status, steps, findings: findings.length,
      by_source: countBy(findings, f => f.source), by_direction: countBy(findings, f => f.direction),
      by_severity: countBy(findings, f => f.severity), briefs: (tj?.briefs || []).map(x => x.why + " " + x.severity) };
    return { checks, evidence };
  },
};
