import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DATASETS, PullError, main, metaPath, parseArgs, parseTime, posthogKey, sentryToken, cloudflareToken, pull, readKeychain } from "../scripts/telemetry-pull.mjs";
import { sentryFindings } from "../scripts/analytics/sentry-issues.mjs";
import { readPulled } from "../scripts/analytics/edge-findings.mjs";
import { columns as EXPORT_COLUMNS, exportQuery } from "../scripts/analytics/export.mjs";
import { MAX_EVENTS } from "../scripts/analytics/handoffs.mjs";
import { report } from "../scripts/agent-report.mjs";

const KEY = "phx_test_" + "k".repeat(24);
const NOW = Date.parse("2026-12-18T12:00:00Z");
const tmp = () => { const dir = mkdtempSync(join(tmpdir(), "td-pull-")); after(() => rmSync(dir, { recursive: true, force: true })); return dir; };
const read = file => JSON.parse(readFileSync(file, "utf8"));
const uuid = i => "0192f0a0-0000-7000-8000-" + String(i).padStart(12, "0");

// Rows in the export projection that the agent report accepts. Some share a sub-second timestamp
// so both DateTime64(6) cursor precision and the uuid half of the cursor matter across pages.
function exportRows(n, { newest = NOW - 3600000 } = {}) {
  return Array.from({ length: n }, (_, i) => {
    const group = Math.floor((n - 1 - i) / 3);
    const ms = newest - group * 1000 - ((group % 7) * 137);
    const frac = String((group * 211) % 1000).padStart(3, "0");
    const t = new Date(ms).toISOString().replace("Z", frac + "Z");
    return EXPORT_COLUMNS.map(c => c === "uuid" ? uuid(i) : c === "timestamp" ? t : c === "distinct_id" ? "visit-" + (i % 7)
      : c === "event" ? "td_run_started" : c === "release" ? "deadbeef" : c === "tool" ? "voice" : c === "surface" ? "panel"
      : c === "action" ? "script" : c === "run" ? "run-" + i : null);
  });
}

// A fake PostHog Query API that runs the export queries over `rows` the way ClickHouse would:
// count, keyset cursor, ORDER BY timestamp, uuid and LIMIT.
function fakePosthog(rows, { cap = Infinity, ignoreCursor = false, hasMore = false, status, failFirst = 0, count } = {}) {
  const calls = [];
  const t = EXPORT_COLUMNS.indexOf("timestamp"), u = EXPORT_COLUMNS.indexOf("uuid");
  const sorted = [...rows].sort((a, b) => a[t] < b[t] ? -1 : a[t] > b[t] ? 1 : a[u] < b[u] ? -1 : a[u] > b[u] ? 1 : 0);
  let failures = failFirst;
  const fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    const sql = body.query.query;
    calls.push({ url, auth: init.headers.Authorization, sql, refresh: body.refresh });
    const reply = (code, data) => ({ ok: code < 300, status: code, headers: { get: () => null }, text: async () => JSON.stringify(data) });
    if (failures > 0) { failures--; return reply(502, { detail: "bad gateway" }); }
    if (status) return reply(status, { detail: "denied" });
    if (/^SELECT count\(\)/.test(sql))
      return reply(200, { columns: ["rows", "window_from", "window_to"], results: [[count ?? rows.length, "2026-12-11 00:00:00", "2026-12-18 00:00:00"]], error: null });
    const limit = Number(/LIMIT (\d+)\s*$/.exec(sql)[1]);
    const cursor64 = /timestamp > toDateTime64\('([^']+)', 6\) OR \(timestamp = toDateTime64\('[^']+', 6\) AND uuid > toUUID\('([^']+)'\)\)/.exec(sql);
    const cursor32 = !cursor64 && /timestamp > toDateTime\('([^']+)'\) OR \(timestamp = toDateTime\('[^']+'\) AND uuid > toUUID\('([^']+)'\)\)/.exec(sql);
    let from = sorted;
    if ((cursor64 || cursor32) && !ignoreCursor) {
      // Simulate ClickHouse's DateTime (1-second truncation) vs DateTime64(6) (microsecond precision).
      const afterTs = cursor64 ? cursor64[1] : cursor32[1].replace(/\.\d+/, ".000000");
      const afterId = (cursor64 || cursor32)[2];
      from = sorted.filter(r => r[t] > afterTs || (r[t] === afterTs && r[u] > afterId));
    }
    return reply(200, { columns: EXPORT_COLUMNS, results: from.slice(0, Math.min(limit, cap)), hasMore, error: null });
  };
  return { fetch, calls };
}

const deps = (fetch, outDir, extra = {}) => ({ fetch, outDir, env: { POSTHOG_PERSONAL_API_KEY: KEY }, now: () => NOW,
  sleep: async () => {}, platform: "linux", ...extra });

test("agent exports page by (timestamp, uuid) and stitch into the shape the report reads", async () => {
  const dir = tmp(), rows = exportRows(250);
  const { fetch, calls } = fakePosthog(rows);
  const meta = await pull("agent-current", { pageSize: 100 }, deps(fetch, dir));
  assert.equal(meta.complete, true);
  assert.equal(meta.rows, 250);
  assert.equal(meta.pages, 3);
  assert.equal(meta.query_sha256, createHash("sha256").update(exportQuery(false)).digest("hex"));
  assert.deepEqual(meta.window, { from: "2026-12-11 00:00:00", to: "2026-12-18 00:00:00", days: 7 });
  const data = read(join(dir, "agent-current.json"));
  assert.deepEqual(Object.keys(data), ["columns", "results"]);
  assert.deepEqual(data.results.map(r => r[0]), rows.map(r => r[0]));
  assert.deepEqual(read(join(dir, "agent-current.meta.json")), meta);
  // The key only travels in the Authorization header, and every request asks for fresh data.
  assert.ok(calls.every(c => c.auth === "Bearer " + KEY && c.url === "https://us.posthog.com/api/projects/817129/query/"));
  assert.ok(calls.every(c => c.refresh === "force_blocking" && !c.sql.includes(KEY)));
  for (const f of readdirSync(dir)) assert.ok(!readFileSync(join(dir, f), "utf8").includes(KEY), f);
  // The second page starts after the last row of the first.
  assert.ok(calls[2].sql.includes("toUUID('" + rows[99][0] + "')"));
  const r = report(data);
  assert.equal(r.coverage.accepted, 250);
  assert.equal(r.coverage.skipped, 0);
});

test("a baseline pull pages the previous window and judges freshness at the window end", async () => {
  const dir = tmp();
  const { fetch, calls } = fakePosthog(exportRows(40, { newest: NOW - 8 * 86400000 }));
  const meta = await pull("agent-baseline", {}, deps(fetch, dir));
  assert.equal(meta.complete, true);
  assert.ok(calls.every(c => c.sql.includes("INTERVAL 14 DAY")));
  // The same rows are stale as a current window.
  await assert.rejects(pull("agent-current", {}, deps(fakePosthog(exportRows(40, { newest: NOW - 8 * 86400000 })).fetch, dir)), /Stale/);
});

test("duplicate rows across pages are refused and leave no data file", async () => {
  const dir = tmp();
  writeFileSync(join(dir, "agent-current.json"), "{}");
  const { fetch } = fakePosthog(exportRows(250), { ignoreCursor: true });
  await assert.rejects(pull("agent-current", { pageSize: 100 }, deps(fetch, dir)), /Duplicate row/);
  assert.equal(existsSync(join(dir, "agent-current.json")), false, "an older file must not survive a failed pull");
  const meta = read(join(dir, "agent-current.meta.json"));
  assert.equal(meta.complete, false);
  assert.match(meta.reason, /Duplicate/);
  assert.equal(meta.rows, 100);
});

test("a silent per-response cap is caught by the window count", async () => {
  const dir = tmp();
  const { fetch } = fakePosthog(exportRows(250), { cap: 50 });
  await assert.rejects(pull("agent-current", { pageSize: 100 }, deps(fetch, dir)), /Incomplete pagination: the window counts 250 rows, pages returned 50/);
  const meta = read(join(dir, "agent-current.meta.json"));
  assert.equal(meta.complete, false);
  assert.equal(meta.expected_rows, 250);
});

test("a short page that says it has more is a truncation", async () => {
  const { fetch } = fakePosthog(exportRows(50), { hasMore: true });
  await assert.rejects(pull("agent-current", { pageSize: 100 }, deps(fetch, tmp())), /truncated/);
});

test("a window larger than the report accepts fails before any page is fetched", async () => {
  const { fetch, calls } = fakePosthog(exportRows(10), { count: MAX_EVENTS + 1 });
  await assert.rejects(pull("agent-current", {}, deps(fetch, tmp())), /more than the 200000 the report accepts/);
  assert.equal(calls.length, 1);
});

test("zero rows fail unless --allow-empty", async () => {
  const dir = tmp();
  await assert.rejects(pull("agent-baseline", {}, deps(fakePosthog([]).fetch, dir)), /Zero rows/);
  assert.equal(read(join(dir, "agent-baseline.meta.json")).complete, false);
  const meta = await pull("agent-baseline", { allowEmpty: true }, deps(fakePosthog([]).fetch, dir));
  assert.equal(meta.complete, true);
  assert.equal(meta.rows, 0);
  assert.equal(meta.newest, null);
  assert.deepEqual(read(join(dir, "agent-baseline.json")), { columns: EXPORT_COLUMNS, results: [] });
});

test("the newest row must be within --max-age", async () => {
  const dir = tmp();
  const old = exportRows(5, { newest: NOW - 40 * 3600000 });
  await assert.rejects(pull("agent-current", {}, deps(fakePosthog(old).fetch, dir)), /Stale: the newest row is 40\.0h old, past --max-age 36h/);
  assert.equal((await pull("agent-current", { maxAge: "48h" }, deps(fakePosthog(old).fetch, dir))).complete, true);
});

test("HTTP errors fail loudly and server errors are retried", async () => {
  await assert.rejects(pull("agent-current", {}, deps(fakePosthog(exportRows(5), { status: 400 }).fetch, tmp())),
    e => e instanceof PullError && e.code === 1 && /400/.test(e.message) && !e.message.includes(KEY));
  const flaky = fakePosthog(exportRows(5), { failFirst: 2 });
  assert.equal((await pull("agent-current", {}, deps(flaky.fetch, tmp()))).rows, 5);
  await assert.rejects(pull("agent-current", {}, deps(fakePosthog(exportRows(5), { failFirst: 3 }).fetch, tmp())), /502/);
});

test("a key PostHog refuses exits 2 and changes no file", async () => {
  for (const status of [401, 403]) {
    const dir = tmp();
    writeFileSync(join(dir, "agent-current.json"), "from an earlier pull");
    await assert.rejects(pull("agent-current", {}, deps(fakePosthog(exportRows(5), { status }).fetch, dir)),
      e => e instanceof PullError && e.code === 2 && e.message.includes(status) && !e.message.includes(KEY));
    assert.deepEqual(readdirSync(dir), ["agent-current.json"]);
  }
});

test("no key exits 2 and changes no file", async () => {
  const dir = tmp();
  await assert.rejects(pull("agent-current", {}, { ...deps(fakePosthog([]).fetch, dir), env: {} }),
    e => e.code === 2 && /PostHog key not set/.test(e.message));
  assert.deepEqual(readdirSync(dir), []);
});

test("the key falls back to the Keychain, current user first, without printing it", async () => {
  const seen = [];
  const exec = (cmd, args, opts) => {
    seen.push([cmd, ...args]);
    assert.deepEqual(opts.stdio, ["ignore", "pipe", "ignore"]);
    if (args.includes("-a")) throw Error("not found");
    return "kc-secret\n";
  };
  assert.equal(readKeychain("posthog-personal-api-key", { exec, user: "alex", platform: "darwin" }), "kc-secret");
  assert.deepEqual(seen, [
    ["security", "find-generic-password", "-s", "posthog-personal-api-key", "-a", "alex", "-w"],
    ["security", "find-generic-password", "-s", "posthog-personal-api-key", "-w"],
  ]);
  assert.equal(readKeychain("x", { exec: () => { throw Error("nope"); }, user: "alex", platform: "darwin" }), null);
  assert.equal(readKeychain("x", { exec: () => "never", platform: "linux" }), null);
  // The environment wins and the Keychain is not touched.
  assert.equal(posthogKey({ env: { POSTHOG_PERSONAL_API_KEY: KEY }, exec: () => assert.fail("read the Keychain"), platform: "darwin" }), KEY);

  const { fetch, calls } = fakePosthog(exportRows(3));
  const out = [];
  const code = await main(["agent-current"], { ...deps(fetch, tmp()), env: { USER: "alex" }, platform: "darwin",
    exec: () => "kc-secret\n", log: s => out.push(s), error: s => out.push(s) });
  assert.equal(code, 0);
  assert.ok(calls.every(c => c.auth === "Bearer kc-secret"));
  assert.ok(!out.join("\n").includes("kc-secret"));
  assert.match(out[0], /^agent-current: 3 rows in 1 page, /);
});

test("funnel and sessions refuse a response cut off at their reader's limit", async () => {
  const reply = results => async () => ({ ok: true, status: 200, headers: { get: () => null },
    text: async () => JSON.stringify({ columns: ["stage", "source", "host", "client_key", "tool_key", "units"], results }) });
  const row = ["discovery", "mcp", "claude", "all", "all", 3];
  const dir = tmp();
  const ok = await pull("funnel", { days: 3 }, deps(reply([row]), dir));
  assert.deepEqual([ok.complete, ok.rows, ok.newest], [true, 1, null]);
  assert.deepEqual(ok.window, { days: 3 });
  await assert.rejects(pull("funnel", {}, deps(reply(Array(50000).fill(row)), dir)), /cut off at 50000 rows/);
  await assert.rejects(pull("sessions", {}, deps(reply(Array(20001).fill(row)), dir)), /cut off at 20001 rows/);
});

const linux = { platform: "linux" };
const json = (body, link = null, status = 200) => ({ ok: status < 300, status, json: async () => body, headers: { get: () => link } });

test("edge tokens come from the environment or the Keychain, never printed, and a missing one changes no file", async () => {
  const dir = tmp();
  await assert.rejects(pull("sentry-issues", {}, { env: {}, outDir: dir, ...linux }),
    e => e.code === 2 && /Sentry token not set: export SENTRY_AUTH_TOKEN or add the Keychain item sentry-auth-token/.test(e.message));
  await assert.rejects(pull("cf-mcp", {}, { env: {}, outDir: dir, ...linux }),
    e => e.code === 2 && /Cloudflare token not set: export CLOUDFLARE_API_TOKEN or add the Keychain item cloudflare-api-token/.test(e.message));
  assert.deepEqual(readdirSync(dir), []);
  assert.equal(sentryToken({ env: { SENTRY_AUTH_TOKEN: "env-t" }, exec: () => assert.fail("read the Keychain"), platform: "darwin" }), "env-t");
  const services = [];
  const exec = (_cmd, args) => { services.push(args[args.indexOf("-s") + 1]); return "kc-t\n"; };
  assert.equal(sentryToken({ env: {}, exec, user: "alex", platform: "darwin" }), "kc-t");
  assert.equal(cloudflareToken({ env: {}, exec, user: "alex", platform: "darwin" }), "kc-t");
  assert.deepEqual(services, ["sentry-auth-token", "cloudflare-api-token"]);

  // A refused token is a credential problem too: exit 2, no file.
  const out = [];
  const code = await main(["cf-mcp"], { env: { USER: "alex" }, platform: "darwin", exec: () => "kc-secret\n", outDir: dir, now: () => NOW,
    fetch: async () => json({}, null, 403), log: s => out.push(s), error: s => out.push(s) });
  assert.equal(code, 2);
  assert.ok(!out.join("\n").includes("kc-secret"));
  assert.deepEqual(readdirSync(dir), []);
});

// A fake Sentry API: organizations, projects and Discover rows per window, two pages for the current one.
function fakeSentry({ orgs = [{ slug: "example-org" }], projects = [{ id: "42", slug: "tooldrawer-web" }, { id: "7", slug: "other-app" }] } = {}) {
  const calls = [];
  const current = [
    { "issue.id": 101, level: "error", release: "abc1234", "tags[runtime]": "", "tags[tool]": "voice", "tags[surface]": "panel", "tags[stage]": "load",
      "tags[err_code]": "gpu_lost", "tags[host_app]": "browser", "tags[backend]": "webgpu", "tags[browser]": "safari", "tags[major]": "0",
      "tags[platform]": "ios", "tags[os_major]": "18", "tags[device_class]": "iphone", "tags[model_id]": "kokoro", "tags[err_name]": "TypeError",
      "tags[app_build]": "0123456789ab", title: "TypeError: secret message", "count()": 40 },
  ];
  const fetch = async (url, init) => {
    calls.push({ url, auth: init.headers.Authorization });
    const u = new URL(url);
    if (u.pathname === "/api/0/organizations/") return json(orgs);
    if (u.pathname.endsWith("/projects/")) return json(projects);
    const fields = u.searchParams.getAll("field");
    if (fields.includes("tags[tool]")) {
      // Sentry's Link header repeats every parameter with the cursor.
      if (!u.searchParams.has("cursor")) return json({ data: current, meta: {} }, `<${url}&cursor=0:100:1>; rel="next"; results="true"`);
      return json({ data: [{ ...current[0], "issue.id": 102, "count()": 2, "tags[tool]": "transcribe" }] },
        `<${url}&cursor=0:200:1>; rel="next"; results="false"`);
    }
    return json({ data: [{ "issue.id": 101, level: "error", "count()": 7 }] });
  };
  return { fetch, calls };
}

test("sentry-issues finds the org and project, pulls both windows by fixed tags and keeps no error text", async () => {
  const dir = tmp();
  const { fetch, calls } = fakeSentry();
  const meta = await pull("sentry-issues", {}, { fetch, env: { SENTRY_AUTH_TOKEN: "sntry-t" }, outDir: dir, now: () => NOW, ...linux });
  assert.deepEqual([meta.complete, meta.rows, meta.pages], [true, 3, 3]);
  assert.deepEqual(meta.window, { since: "24h", baseline_days: 7, from: "2026-12-17T12:00:00Z", to: "2026-12-18T12:00:00Z",
    baseline_from: "2026-12-10T12:00:00Z", baseline_to: "2026-12-17T12:00:00Z" });
  assert.ok(calls.every(c => c.auth === "Bearer sntry-t"));
  const events = calls.filter(c => c.url.includes("/events/")).map(c => new URL(c.url).searchParams);
  assert.deepEqual([events[0].get("project"), events[0].get("environment"), events[0].get("dataset"), events[0].get("query")],
    ["42", "production", "errors", "!has:qa_run"]);
  assert.equal(events[0].get("start"), "2026-12-17T12:00:00Z");
  assert.equal(events.at(-1).get("end"), "2026-12-17T12:00:00Z");
  assert.ok(!events.some(p => p.getAll("field").some(f => /title|message|culprit|user/.test(f))));
  const data = readFileSync(join(dir, "sentry-issues.json"), "utf8");
  assert.ok(!data.includes("secret message") && !data.includes("sntry-t"));
  const parsed = JSON.parse(data);
  assert.deepEqual(parsed.columns, ["period", "issue_id", "level", "release", "runtime", "tool", "surface", "stage", "err_code", "host_app", "backend", "destination",
    "browser", "major", "platform", "os_major", "device_class", "model_id", "err_name", "status", "route", "client", "app_build", "events"]);
  assert.deepEqual(parsed.results[0], ["current", "101", "error", "abc1234", null, "voice", "panel", "load", "gpu_lost", "browser", "webgpu", null,
    "safari", "0", "ios", "18", "iphone", "kokoro", "TypeError", null, null, null, "0123456789ab", 40]);
  assert.deepEqual(parsed.results[2], ["baseline", "101", "error", ...Array(20).fill(null), 7]);

  // The reader turns it into a regressed finding with labels only.
  const r = sentryFindings(readPulled(join(dir, "sentry-issues.json")));
  assert.equal(r.findings.length, 1);
  // Every tag the Worker sends names the cohort. A chat app's webview reports browser version 0, which names none.
  assert.deepEqual(r.findings[0].cohort, { release: "abc1234", tool: "voice", surface: "panel", stage: "load", err_code: "gpu_lost", host_app: "browser",
    backend: "webgpu", browser: "safari", platform: "ios", os_major: "18", device_class: "iphone", model: "kokoro", err_name: "typeerror",
    app_build: "0123456789ab" });
});

test("sentry-issues asks for SENTRY_ORG or SENTRY_PROJECT when the token sees several", async () => {
  const env = { SENTRY_AUTH_TOKEN: "t" };
  await assert.rejects(pull("sentry-issues", {}, { fetch: fakeSentry({ orgs: [{ slug: "a" }, { slug: "b" }] }).fetch, env, outDir: tmp(), ...linux }),
    e => e.code === 2 && /token sees 2 organizations. Export SENTRY_ORG/.test(e.message));
  const two = [{ id: "1", slug: "tooldrawer-web" }, { id: "2", slug: "tooldrawer-worker" }];
  await assert.rejects(pull("sentry-issues", {}, { fetch: fakeSentry({ projects: two }).fetch, env, outDir: tmp(), ...linux }),
    e => e.code === 2 && /Export SENTRY_PROJECT/.test(e.message));
  const { fetch, calls } = fakeSentry({ projects: two });
  await pull("sentry-issues", {}, { fetch, env: { ...env, SENTRY_ORG: "example-org", SENTRY_PROJECT: "tooldrawer-worker" }, outDir: tmp(), now: () => NOW, ...linux });
  assert.ok(!calls.some(c => c.url.endsWith("/api/0/organizations/")));
  assert.equal(new URL(calls.find(c => c.url.includes("/events/")).url).searchParams.get("project"), "2");
  await assert.rejects(pull("sentry-issues", {}, { fetch, env: { ...env, SENTRY_ORG: "Bad Org" }, outDir: tmp(), ...linux }), e => e.code === 2 && /SENTRY_ORG/.test(e.message));
});

test("cf-mcp finds the account, posts one Analytics Engine query per window and refuses a cut-off result", async () => {
  const account = "a".repeat(32);
  const sent = [];
  const cols = ["edition", "method", "route", "tool", "outcome", "client", "requests", "handler_ms_sum"];
  const fetch = extra => async (url, init) => {
    if (url.startsWith("https://api.cloudflare.com/client/v4/accounts?")) return json({ success: true, result: [{ id: account, name: "Example" }] });
    sent.push({ url, init });
    return json({ meta: cols.map(name => ({ name })), data: [{ edition: "full", method: "tools/call", route: "direct", tool: "voice", outcome: "ok",
      client: "claude", requests: "4", handler_ms_sum: 40 }], rows: 1, ...extra });
  };
  const dir = tmp();
  const meta = await pull("cf-mcp", { since: "2h" }, { fetch: fetch({ rows_before_limit_at_least: 1 }), env: { CLOUDFLARE_API_TOKEN: "cf-t" }, outDir: dir, now: () => NOW, ...linux });
  assert.deepEqual([meta.complete, meta.rows, meta.pages], [true, 2, 2]);
  assert.equal(meta.window.from, "2026-12-18T10:00:00Z");
  assert.equal(sent.length, 2);
  assert.equal(sent[0].url, `https://api.cloudflare.com/client/v4/accounts/${account}/analytics_engine/sql`);
  assert.equal(sent[0].init.headers.Authorization, "Bearer cf-t");
  assert.match(sent[0].init.body, /^SELECT .*FROM tooldrawer_mcp/s);
  assert.match(sent[0].init.body, /timestamp >= now\(\) - INTERVAL '120' MINUTE/);
  assert.match(sent[1].init.body, /INTERVAL '10200' MINUTE\n  AND timestamp < now\(\) - INTERVAL '120' MINUTE/);
  assert.ok(!sent[0].init.body.includes("--"));
  assert.deepEqual(read(join(dir, "cf-mcp.json")).results[1], ["baseline", "full", "tools/call", "direct", "voice", "ok", "claude", "4", 40]);
  await assert.rejects(pull("cf-mcp", {}, { fetch: fetch({ rows_before_limit_at_least: 9000 }), env: { CLOUDFLARE_API_TOKEN: "cf-t", CLOUDFLARE_ACCOUNT_ID: account }, outDir: dir, now: () => NOW, ...linux }), /cut off/);
  await assert.rejects(pull("cf-mcp", {}, { fetch: fetch(), env: { CLOUDFLARE_API_TOKEN: "cf-t", CLOUDFLARE_ACCOUNT_ID: "nope" }, outDir: dir, ...linux }), e => e.code === 2);
  const many = async () => json({ result: [{ id: account }, { id: "b".repeat(32) }] });
  await assert.rejects(pull("cf-mcp", {}, { fetch: many, env: { CLOUDFLARE_API_TOKEN: "cf-t" }, outDir: tmp(), ...linux }),
    e => e.code === 2 && /token sees 2 accounts/.test(e.message));
});

test("agents-cf still runs its own Analytics Engine statement through the plain SQL path", async () => {
  const account = "a".repeat(32);
  const sent = [];
  const fetch = extra => async (url, init) => {
    sent.push({ url, init });
    return json({ meta: [{ name: "client" }, { name: "calls" }], data: [{ client: "claude", calls: "3" }], rows: 1, ...extra });
  };
  const dir = tmp();
  const env = { CLOUDFLARE_API_TOKEN: "cf-t", CLOUDFLARE_ACCOUNT_ID: account };
  const meta = await pull("agents-cf", {}, { fetch: fetch(), env, outDir: dir, now: () => NOW, ...linux });
  assert.deepEqual([meta.complete, meta.rows, meta.pages], [true, 1, 1]);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].url, `https://api.cloudflare.com/client/v4/accounts/${account}/analytics_engine/sql`);
  assert.ok(!sent[0].init.body.split("\n").some(line => line.startsWith("--")));
  assert.deepEqual(read(join(dir, "agents-cf.json")), { columns: ["client", "calls"], results: [["claude", "3"]] });
  await assert.rejects(pull("agents-cf", {}, { fetch: fetch({ rows_before_limit_at_least: 9000 }), env, outDir: tmp(), now: () => NOW, ...linux }), /cut off/);
});

test("the export query keeps its default text and checks every cursor value", () => {
  const plain = exportQuery();
  assert.match(plain, /ORDER BY timestamp, uuid LIMIT 200001$/);
  assert.doesNotMatch(plain, /toUUID|count\(\)/);
  const paged = exportQuery(true, { after: { timestamp: "2026-12-10T01:02:03.123456Z", uuid: uuid(1) }, limit: 500 });
  assert.match(paged, /AND \(timestamp > toDateTime64\('2026-12-10T01:02:03\.123456Z', 6\) OR \(timestamp = toDateTime64\('2026-12-10T01:02:03\.123456Z', 6\) AND uuid > toUUID\('0192f0a0-0000-7000-8000-000000000001'\)\)\)\nORDER BY timestamp, uuid LIMIT 500$/);
  assert.match(exportQuery(false, { count: true }), /^SELECT count\(\) AS `rows`, toString\(toStartOfDay\(now\(\)\) - INTERVAL 7 DAY\) AS window_from/);
  assert.doesNotMatch(exportQuery(false, { count: true }), /ORDER BY|LIMIT/);
  assert.throws(() => exportQuery(false, { after: { timestamp: "2026-12-10' OR 1=1 --", uuid: uuid(1) } }), /Invalid export cursor/);
  assert.throws(() => exportQuery(false, { after: { timestamp: "2026-12-10T01:02:03Z", uuid: "x') OR (1=1" } }), /Invalid export cursor/);
  assert.throws(() => exportQuery(false, { limit: 0 }), /page size/);
  assert.throws(() => exportQuery(false, { limit: MAX_EVENTS + 2 }), /page size/);
});

test("arguments, datasets and helpers", async () => {
  assert.deepEqual(parseArgs(["agent-current", "--out", "x/y.json", "--max-age", "2d", "--allow-empty", "--page-size", "500"]),
    { dataset: "agent-current", out: "x/y.json", maxAge: "2d", allowEmpty: true, pageSize: 500 });
  assert.throws(() => parseArgs(["a", "b"]), /one dataset/);
  assert.throws(() => parseArgs(["a", "--out", "x.csv"]), /\.json/);
  assert.throws(() => parseArgs(["a", "--bogus"]), /Unknown option/);
  assert.equal(metaPath("dist/telemetry/funnel.json"), "dist/telemetry/funnel.meta.json");
  assert.deepEqual(Object.keys(DATASETS), ["agent-current", "agent-baseline", "diagnostics-current", "diagnostics-baseline", "funnel", "channels", "sessions", "agents", "sentry-issues", "cf-mcp", "agents-cf", "cf-worker-timing", "audit-run"]);
  assert.equal(parseTime("2026-12-18 11:00:00"), Date.parse("2026-12-18T11:00:00Z"));
  assert.equal(parseTime("2026-12-18T11:00:00.123456-06:00"), Date.parse("2026-12-18T17:00:00.123Z"));
  await assert.rejects(pull("nope", {}, {}), /Unknown dataset/);
  await assert.rejects(pull("agent-current", { pageSize: 5 }, deps(fakePosthog([]).fetch, tmp())), /--page-size/);
  await assert.rejects(pull("agent-current", { maxAge: "soon" }, deps(fakePosthog([]).fetch, tmp())), /Durations/);
  const out = [];
  assert.equal(await main(["--list"], { log: s => out.push(s) }), 0);
  assert.equal(out.length, Object.keys(DATASETS).length);
  assert.equal(await main(["cf-mcp"], { env: {}, platform: "linux", log: () => {}, error: s => out.push(s) }), 2);
  assert.match(out.at(-1), /Cloudflare token not set/);
  assert.equal(await main(["agent-current", "--nope"], { error: () => {} }), 1);
});
