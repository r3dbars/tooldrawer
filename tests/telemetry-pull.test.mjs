import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DATASETS, PullError, main, metaPath, parseArgs, parseTime, posthogKey, pull, readKeychain } from "../scripts/telemetry-pull.mjs";
import { columns as EXPORT_COLUMNS, exportQuery } from "../scripts/analytics/export.mjs";
import { MAX_EVENTS } from "../scripts/analytics/handoffs.mjs";
import { report } from "../scripts/agent-report.mjs";

const KEY = "phx_test_" + "k".repeat(24);
const NOW = Date.parse("2026-12-18T12:00:00Z");
const tmp = () => mkdtempSync(join(tmpdir(), "td-pull-"));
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
  await assert.rejects(pull("agent-current", {}, deps(fakePosthog(exportRows(5), { status: 403 }).fetch, tmp())),
    e => e instanceof PullError && e.code === 1 && /403/.test(e.message) && !e.message.includes(KEY));
  const flaky = fakePosthog(exportRows(5), { failFirst: 2 });
  assert.equal((await pull("agent-current", {}, deps(flaky.fetch, tmp()))).rows, 5);
  await assert.rejects(pull("agent-current", {}, deps(fakePosthog(exportRows(5), { failFirst: 3 }).fetch, tmp())), /502/);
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

test("sentry-issues needs a token, follows Link pages and keeps labels and counts only", async () => {
  await assert.rejects(pull("sentry-issues", {}, { env: {}, outDir: tmp() }), e => e.code === 2 && /SENTRY_AUTH_TOKEN not set/.test(e.message));
  await assert.rejects(pull("sentry-issues", {}, { env: { SENTRY_AUTH_TOKEN: "t" }, outDir: tmp() }), e => e.code === 2 && /SENTRY_ORG/.test(e.message));
  const calls = [];
  const issue = (id, lastSeen) => ({ id, shortId: "TD-" + id, title: "TypeError: secret message", culprit: "x", level: "error",
    status: "unresolved", count: "12", userCount: 3, firstSeen: "2026-12-10T00:00:00Z", lastSeen, project: { slug: "tooldrawer" } });
  const fetch = async (url, init) => {
    calls.push({ url, auth: init.headers.Authorization });
    const first = !url.includes("cursor=");
    return { ok: true, status: 200, json: async () => first ? [issue("1", "2026-12-18T10:00:00Z")] : [issue("2", "2026-12-17T10:00:00Z")],
      headers: { get: () => first
        ? '<https://sentry.io/api/0/organizations/example-org/issues/?cursor=0:100:0>; rel="previous"; results="false", <https://sentry.io/api/0/organizations/example-org/issues/?cursor=0:100:1>; rel="next"; results="true"'
        : '<https://sentry.io/api/0/organizations/example-org/issues/?cursor=0:200:1>; rel="next"; results="false"' } };
  };
  const dir = tmp();
  const meta = await pull("sentry-issues", { since: "7d" }, { fetch, env: { SENTRY_AUTH_TOKEN: "sntry-t", SENTRY_ORG: "example-org" }, outDir: dir, now: () => NOW });
  assert.deepEqual([meta.complete, meta.rows, meta.pages], [true, 2, 2]);
  assert.match(calls[0].url, /^https:\/\/sentry\.io\/api\/0\/organizations\/example-org\/issues\/\?query=is%3Aunresolved&statsPeriod=7d/);
  assert.ok(calls.every(c => c.auth === "Bearer sntry-t"));
  const data = readFileSync(join(dir, "sentry-issues.json"), "utf8");
  assert.ok(!data.includes("secret message") && !data.includes("sntry-t"));
  assert.deepEqual(JSON.parse(data).results[0], ["1", "TD-1", "tooldrawer", "error", "unresolved", 12, 3, "2026-12-10T00:00:00Z", "2026-12-18T10:00:00Z"]);
});

test("cf-mcp needs a token and account, posts Analytics Engine SQL and refuses a cut-off result", async () => {
  await assert.rejects(pull("cf-mcp", {}, { env: {}, outDir: tmp() }), e => e.code === 2 && /CLOUDFLARE_API_TOKEN not set/.test(e.message));
  await assert.rejects(pull("cf-mcp", {}, { env: { CLOUDFLARE_API_TOKEN: "t" }, outDir: tmp() }), e => e.code === 2 && /CLOUDFLARE_ACCOUNT_ID not set/.test(e.message));
  const account = "a".repeat(32);
  let sent;
  const answer = extra => async (url, init) => {
    sent = { url, init };
    return { ok: true, status: 200, json: async () => ({ meta: [{ name: "minute", type: "DateTime" }, { name: "tool", type: "String" }, { name: "requests", type: "UInt64" }],
      data: [{ minute: "2026-12-18 11:00:00", tool: "voice", requests: 4 }], rows: 1, ...extra }) };
  };
  const env = { CLOUDFLARE_API_TOKEN: "cf-t", CLOUDFLARE_ACCOUNT_ID: account };
  const dir = tmp();
  const meta = await pull("cf-mcp", { since: "2h" }, { fetch: answer({ rows_before_limit_at_least: 1 }), env, outDir: dir, now: () => NOW });
  assert.deepEqual([meta.complete, meta.rows, meta.newest], [true, 1, "2026-12-18T11:00:00.000Z"]);
  assert.equal(sent.url, `https://api.cloudflare.com/client/v4/accounts/${account}/analytics_engine/sql`);
  assert.equal(sent.init.headers.Authorization, "Bearer cf-t");
  assert.match(sent.init.body, /^SELECT .*FROM tooldrawer_mcp/s);
  assert.match(sent.init.body, /INTERVAL '2' HOUR/);
  assert.ok(!sent.init.body.includes("--"));
  assert.deepEqual(read(join(dir, "cf-mcp.json")), { columns: ["minute", "tool", "requests"], results: [["2026-12-18 11:00:00", "voice", 4]] });
  await assert.rejects(pull("cf-mcp", {}, { fetch: answer({ rows_before_limit_at_least: 5000 }), env, outDir: dir, now: () => NOW }), /cut off/);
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
  assert.deepEqual(Object.keys(DATASETS), ["agent-current", "agent-baseline", "diagnostics-current", "diagnostics-baseline", "funnel", "channels", "sessions", "agents", "sentry-issues", "cf-mcp", "agents-cf"]);
  assert.equal(parseTime("2026-12-18 11:00:00"), Date.parse("2026-12-18T11:00:00Z"));
  assert.equal(parseTime("2026-12-18T11:00:00.123456-06:00"), Date.parse("2026-12-18T17:00:00.123Z"));
  await assert.rejects(pull("nope", {}, {}), /Unknown dataset/);
  await assert.rejects(pull("agent-current", { pageSize: 5 }, deps(fakePosthog([]).fetch, tmp())), /--page-size/);
  await assert.rejects(pull("agent-current", { maxAge: "soon" }, deps(fakePosthog([]).fetch, tmp())), /Durations/);
  const out = [];
  assert.equal(await main(["--list"], { log: s => out.push(s) }), 0);
  assert.equal(out.length, 11);
  assert.equal(await main(["cf-mcp"], { env: {}, log: () => {}, error: s => out.push(s) }), 2);
  assert.match(out.at(-1), /CLOUDFLARE_API_TOKEN not set/);
  assert.equal(await main(["agent-current", "--nope"], { error: () => {} }), 1);
});
