import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pull } from "../scripts/telemetry-pull.mjs";
import { readPulled } from "../scripts/analytics/edge-findings.mjs";
import { validateFinding } from "../scripts/loop/contracts.mjs";
import {
  WORKER_GRAPHQL, WORKER_TIMING_COLUMNS, upstreamRows, upstreamTimingQuery, workerRows, workerTimingFindings,
} from "../scripts/analytics/worker-timing.mjs";

const NOW = Date.parse("2026-12-18T12:00:00Z");
const linux = { platform: "linux" };
const account = "a".repeat(32);
const window = { from: "2026-12-17T12:00:00Z", to: "2026-12-18T12:00:00Z", baseline_from: "2026-12-10T12:00:00Z", baseline_to: "2026-12-17T12:00:00Z" };
const group = (requests, cpu95, wall95, req95) => ({
  dimensions: { scriptName: "tooldrawer" },
  sum: { requests, errors: 2, wallTime: requests * 9000 },
  quantiles: { cpuTimeP50: 500, cpuTimeP95: cpu95, cpuTimeP99: cpu95 * 2, wallTimeP50: 900, wallTimeP95: wall95, wallTimeP99: wall95 * 2,
    requestDurationP50: 800, requestDurationP95: req95, requestDurationP99: req95 * 3 },
});
const objects = rows => rows.map(r => Object.fromEntries(WORKER_TIMING_COLUMNS.map((c, i) => [c, r[i]])));

test("Workers analytics microseconds become cpu, wall and request rows in milliseconds", () => {
  const rows = workerRows("current", [group(48275, 2615, 85232, 3670)]);
  assert.deepEqual(rows.map(r => r[1]), ["cpu", "wall", "request"]);
  assert.deepEqual(rows[0], ["current", "cpu", "all", "worker", 48275, 0.5, 2.615, 5.23, null, 2]);
  assert.equal(rows[1][8], 9, "mean wall time from the summed wall time");
  assert.deepEqual(workerRows("current", []), []);
  assert.throws(() => workerRows("current", [group(1, 1, 1, 1), group(1, 1, 1, 1)]), /one script/);
  // The query asks for quantiles and sums only, never a path, URL or client detail.
  assert.match(WORKER_GRAPHQL, /scriptName: \$script/);
  assert.doesNotMatch(WORKER_GRAPHQL, /clientRequestPath|\burl\b|clientIp|country|userAgent/i);
});

test("upstream rows keep quantiles for per-request rows and only the mean for summed rows", () => {
  const rows = upstreamRows("current", [
    { route: "youtube", upstream: "youtube", shape: "request", rows_n: "40", waits: "60", wait_ms_sum: "40000", not_ok: "4", p50_ms: 800, p95_ms: 2400, p99_ms: 4000 },
    { route: "background", upstream: "posthog", shape: "minute", rows_n: "10", waits: "500", wait_ms_sum: "40000", not_ok: "0", p50_ms: 1, p95_ms: 1, p99_ms: 1 },
    { route: "Bad Route", upstream: "assets", shape: "request", rows_n: "1", waits: "1", wait_ms_sum: "5", not_ok: "0" },
    { route: "sample", upstream: "assets", shape: "other", rows_n: "1" },
  ]);
  assert.deepEqual(rows[0], ["current", "upstream", "youtube", "youtube", 40, 800, 2400, 4000, 1000, 4]);
  assert.deepEqual(rows[1], ["current", "upstream_sum", "background", "posthog", 500, null, null, null, 80, 0]);
  assert.equal(rows[2][2], "other");
  assert.equal(rows.length, 3);
  const sql = upstreamTimingQuery({ since: "24h", period: "baseline" });
  assert.match(sql, /blob1 = 'upstream'/);
  assert.match(sql, /blob9 NOT LIKE 'audit-%'/);
  assert.match(sql, /quantileExactWeighted\(0\.95\)\(double1, _sample_interval\)/);
  assert.match(sql, /INTERVAL '11520' MINUTE/);
  assert.throws(() => upstreamTimingQuery({ since: "soon" }), /--since/);
});

test("missing timings stay unknown and only measured zero counts as a zero baseline", () => {
  for (const missing of [null, "", " ", false, -1, "bad"]) {
    const base = group(100, missing, 0, 0);
    base.sum.wallTime = missing;
    const rows = workerRows("baseline", [base]);
    assert.equal(rows[0][6], null);
    assert.equal(rows[1][8], null);
    const [sum] = upstreamRows("baseline", [{ route: "background", upstream: "assets", shape: "minute",
      waits: "100", wait_ms_sum: missing }]);
    assert.equal(sum[8], null);
    const paired = objects([...workerRows("current", [group(100, 9000, 0, 0)]), ...rows]);
    assert.equal(workerTimingFindings({ rows: paired, window }).findings.length, 0);
    paired.find(row => row.period === "baseline" && row.metric === "cpu").p95_ms = "0";
    assert.equal(workerTimingFindings({ rows: paired, window }).findings[0].baseline, 0);
  }
});

test("Worker timing accepts UTC exports and refuses rolled dates and trailing text", () => {
  const read = changes => workerTimingFindings({ rows: [], window: { ...window, ...changes } });
  assert.doesNotThrow(() => read({ from: "2026-12-17T12:00:00.000Z" }));
  for (const field of Object.keys(window)) {
    for (const value of ["2026-02-30T12:00:00Z", "2026-12-17", window[field] + " notes"])
      assert.throws(() => read({ [field]: value }), /window/);
  }
});

test("a p95 rise past the floor and by a quarter becomes a finding; noise and thin windows do not", () => {
  const rows = objects([
    ...workerRows("current", [group(5000, 9000, 90000, 4000)]),
    ...workerRows("baseline", [group(30000, 3000, 85000, 3500)]),
    ["current", "upstream", "youtube", "youtube", 40, 800, 2600, 4000, 1000, 0],
    ["baseline", "upstream", "youtube", "youtube", 200, 700, 1800, 3000, 900, 0],
    ["current", "upstream", "sample", "assets", 20, 5, 900, 900, 10, 0],
    ["baseline", "upstream", "sample", "assets", 200, 5, 30, 40, 10, 0],
    ["current", "upstream_sum", "background", "posthog", 400, null, null, null, 260, 0],
    ["baseline", "upstream_sum", "background", "posthog", 4000, null, null, null, 120, 0],
  ]);
  const r = workerTimingFindings({ rows, window });
  for (const f of r.findings) validateFinding(f);
  const got = Object.fromEntries(r.findings.map(f => [f.metric, f]));
  // CPU 3 -> 9 ms: 6 ms past the 5 ms floor and three times higher.
  assert.equal(got["worker.cpu_ms_p95"].severity, "medium");
  assert.deepEqual([got["worker.cpu_ms_p95"].baseline, got["worker.cpu_ms_p95"].current], [3, 9]);
  assert.deepEqual(got["worker.cpu_ms_p95"].cohort, { runtime: "worker" });
  // Wall 85 -> 90 ms and request 3.5 -> 4 ms are noise.
  assert.ok(!got["worker.wall_ms_p95"] && !got["worker.request_ms_p95"]);
  // YouTube 1.8 -> 2.6 s: past 200 ms and 44% higher, so low.
  assert.equal(got["upstream.youtube.youtube.ms_p95"].severity, "low");
  assert.equal(got["upstream.youtube.youtube.ms_p95"].repro.url_path, "/youtube");
  // Only 20 sample requests now: too thin to judge.
  assert.ok(!got["upstream.sample.assets.ms_p95"]);
  // Summed delivery waits compare means.
  assert.equal(got["upstream.background.posthog.ms_mean"].current, 260);
  assert.match(r.summary.cpu_ms, /^p50 0\.5, p95 9, p99 18 \(n 5000\); baseline p95 3 \(n 30000\)$/);
  assert.equal(r.findings.length, 3);
});

test("cf-worker-timing pulls both windows from GraphQL and Analytics Engine, and names a missing scope", async () => {
  const dir = mkdtempSync(join(tmpdir(), "td-timing-"));
  const calls = [];
  const reply = body => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => body });
  const fetch = (gql = {}) => async (url, init = {}) => {
    calls.push({ url: String(url), auth: init.headers?.Authorization, body: init.body });
    if (String(url).includes("/accounts?")) return reply({ result: [{ id: account }] });
    if (String(url).endsWith("/graphql")) {
      if (gql.errors) return reply({ data: null, errors: gql.errors });
      const { variables } = JSON.parse(init.body);
      const recent = variables.from === "2026-12-17T12:00:00Z";
      return reply({ data: { viewer: { accounts: [{ workersInvocationsAdaptive: [group(recent ? 900 : 7000, 2600, 85000, 3600)] }] } } });
    }
    return reply({ meta: [{ name: "route" }], data: [{ route: "youtube", upstream: "youtube", shape: "request", rows_n: 3, waits: 5, wait_ms_sum: 3000, not_ok: 0, p50_ms: 900, p95_ms: 1400, p99_ms: 1500 }], rows_before_limit_at_least: 1 });
  };
  const meta = await pull("cf-worker-timing", {}, { fetch: fetch(), env: { CLOUDFLARE_API_TOKEN: "cf-t" }, outDir: dir, now: () => NOW, ...linux });
  assert.equal(meta.complete, true);
  assert.equal(meta.rows, 8);
  const gql = calls.filter(c => c.url.endsWith("/graphql")).map(c => JSON.parse(c.body).variables);
  assert.deepEqual(gql.map(v => [v.script, v.from, v.to]), [
    ["tooldrawer", "2026-12-17T12:00:00Z", "2026-12-18T12:00:00Z"], ["tooldrawer", "2026-12-10T12:00:00Z", "2026-12-17T12:00:00Z"]]);
  assert.ok(calls.every(c => c.auth === "Bearer cf-t"));
  const pulled = readPulled(join(dir, "cf-worker-timing.json"));
  assert.equal(pulled.rows.filter(r => r.period === "current").length, 4);
  assert.ok(!readFileSync(join(dir, "cf-worker-timing.json"), "utf8").includes("cf-t"));

  await assert.rejects(pull("cf-worker-timing", {}, { fetch: fetch({ errors: [{ message: "not authorized for that account" }] }),
    env: { CLOUDFLARE_API_TOKEN: "cf-t" }, outDir: dir, now: () => NOW, ...linux }),
  e => e.code === 2 && /Account Analytics > Read/.test(e.message));
  await assert.rejects(pull("cf-worker-timing", {}, { fetch: fetch(), env: { CLOUDFLARE_API_TOKEN: "cf-t", CLOUDFLARE_WORKER: "Bad Name" }, outDir: dir, ...linux }),
    e => e.code === 2);
});
