// Pulling a production audit run from PostHog (telemetry:pull audit-run) and triaging it
// (loop:triage --cohort audit --source posthog). No network: PostHog is a stub that answers the
// HogQL the pull sends by applying that query's own filters to a fixed table of rows.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { AUDIT_COLUMNS, auditRunQuery, auditRunWhere, fromPosthog, toExport } from "../scripts/loop/audit-cohort.mjs";
import { pull, parseArgs, metaPath, AUDIT_DAYS } from "../scripts/telemetry-pull.mjs";
import { auditSteps, runTriage, EXIT } from "../scripts/loop/triage.mjs";
import { ADOPTION_SQL, AUDIT_SQL } from "../scripts/posthog-scope.mjs";
import { report } from "../scripts/agent-report.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const RUN = "a1b2c3d4e5";
const BASE_RUN = "f6g7h8i9j0";
const OTHER_RUN = "zzzzzzzzzz";
const SHA = "0123456789abcdef0123456789abcdef01234567";
const FIELD_SHA = "89abcdef";
const KEY = "phx_test_" + "k".repeat(24);
const NOW = Date.parse("2026-12-18T12:00:00Z");
const HOUR = 3600000;
const tmp = () => mkdtempSync(join(tmpdir(), "td-audit-pull-"));
const read = file => JSON.parse(readFileSync(file, "utf8"));
const uuid = i => "0192f0a0-0000-7000-8000-" + String(i).padStart(12, "0");
const iso = ms => new Date(ms).toISOString();

// One synthetic MCP session set, as PostHog would hold it: n sessions, each calling four tools;
// `failing` fails that tool in every other session. Rows are in AUDIT_COLUMNS order.
let next = 0;
function mcpRows(run, n, failing, t0, over = {}) {
  const out = [];
  for (let s = 0; s < n; s++) for (const [j, tool] of ["read_aloud", "transcribe_audio", "clean_audio", "cutout"].entries()) {
    const failed = tool === failing && s % 2 === 0;
    const p = { release: "local", audit_release: SHA, qa_run: run, $session_id: `session-${run}-${s}`, surface: "mcp",
      $mcp_tool_name: tool, $mcp_is_error: failed, ...(failed && { $mcp_error_type: "internal" }), outcome: failed ? "-32603" : "panel_offered",
      session_evidence: "continued", tool: "none", ...over };
    const at = t0 + (s * 4 + j) * 1000;
    out.push(AUDIT_COLUMNS.map(c => c === "uuid" ? uuid(next++) : c === "timestamp" ? iso(at) : c === "event" ? "$mcp_tool_call"
      : c === "distinct_id" ? `session-${run}-${s}` : p[c] ?? null));
  }
  return out;
}
const col = name => AUDIT_COLUMNS.indexOf(name);

// A fake PostHog Query API. It evaluates only the filters the SQL names: no qa_run clause means
// every run, no release clause means field rows too. So a query that forgot a filter gets rows it
// must not have, and the test sees it.
function fakePosthog(rows, { count, cap = Infinity, hasMore = false, ignoreWhere = false } = {}) {
  const calls = [];
  const [t, u] = [col("timestamp"), col("uuid")];
  const sorted = [...rows].sort((a, b) => a[t] < b[t] ? -1 : a[t] > b[t] ? 1 : a[u] < b[u] ? -1 : 1);
  const select = sql => {
    if (ignoreWhere) return sorted;
    const run = /properties\.qa_run = '([^']*)'/.exec(sql)?.[1];
    const local = /properties\.release = 'local'/.test(sql);
    const audit = /isNotNull\(properties\.audit_release\) AND properties\.audit_release != ''/.test(sql);
    const from = /timestamp >= toDateTime64\('([^']+)', 6, 'UTC'\)/.exec(sql)?.[1];
    const to = /timestamp < toDateTime64\('([^']+)', 6, 'UTC'\)/.exec(sql)?.[1];
    const ms = s => Date.parse(s.replace(" ", "T") + "Z");
    return sorted.filter(r => (!run || r[col("qa_run")] === run) && (!local || r[col("release")] === "local")
      && (!audit || (r[col("audit_release")] ?? "") !== "")
      && (!from || Date.parse(r[t]) >= ms(from)) && (!to || Date.parse(r[t]) < ms(to)));
  };
  const answer = body => {
    const sql = body.query.query;
    calls.push({ kind: body.query.kind, sql });
    const hit = select(sql);
    if (/^SELECT count\(\)/.test(sql)) {
      const [, from, to] = /'([^']+)' AS window_from, '([^']+)' AS window_to/.exec(sql);
      return { columns: ["rows", "window_from", "window_to"], results: [[count ?? hit.length, from, to]] };
    }
    const limit = Number(/LIMIT (\d+)\s*$/.exec(sql)[1]);
    const cursor = /timestamp > toDateTime64\('([^']+)', 6\) OR \(timestamp = toDateTime64\('[^']+', 6\) AND uuid > toUUID\('([^']+)'\)\)/.exec(sql);
    const after = cursor ? hit.filter(r => r[t] > cursor[1] || (r[t] === cursor[1] && r[u] > cursor[2])) : hit;
    return { columns: AUDIT_COLUMNS, results: after.slice(0, Math.min(limit, cap)), hasMore };
  };
  const fetch = async (url, init) => {
    calls.push({ url, method: init.method, auth: init.headers.Authorization });
    const data = answer(JSON.parse(init.body));
    return { ok: true, status: 200, headers: { get: () => null }, text: async () => JSON.stringify(data) };
  };
  return { fetch, calls, answer };
}

const deps = (fetch, outDir, extra = {}) => ({ fetch, outDir, env: { POSTHOG_PERSONAL_API_KEY: KEY }, now: () => NOW,
  sleep: async () => {}, platform: "linux", ...extra });

// A production table: the audit run, a second audit run, field rows, and a row with release
// 'local' but no audit_release (a local dev build, not audit traffic).
function table() {
  next = 0;
  return [
    ...mcpRows(RUN, 30, "redact", NOW - 3 * HOUR),
    ...mcpRows(OTHER_RUN, 5, null, NOW - 3 * HOUR),
    ...mcpRows(RUN, 5, null, NOW - 3 * HOUR, { release: FIELD_SHA, audit_release: null }),
    ...mcpRows(RUN, 3, null, NOW - 3 * HOUR, { audit_release: null }),
    ...mcpRows(RUN, 2, null, NOW - 5 * 24 * HOUR),
  ];
}

// ---- The query ----

test("the audit query selects one run's audit rows in a fixed window and never the adoption scope", () => {
  const w = { from: NOW - 2 * 24 * HOUR, to: NOW };
  const sql = auditRunQuery(RUN, w);
  assert.match(sql, /properties\.qa_run = 'a1b2c3d4e5'/);
  assert.match(sql, /properties\.release = 'local'/);
  assert.match(sql, /isNotNull\(properties\.audit_release\) AND properties\.audit_release != ''/);
  assert.match(sql, /timestamp >= toDateTime64\('2026-12-16 12:00:00\.000', 6, 'UTC'\)/);
  assert.match(sql, /timestamp < toDateTime64\('2026-12-18 12:00:00\.000', 6, 'UTC'\)/);
  assert.match(sql, /ORDER BY timestamp, uuid LIMIT \d+$/);
  assert.ok(sql.includes(auditRunWhere(RUN)) && auditRunWhere(RUN).endsWith(AUDIT_SQL));
  // The adoption filter selects field rows; the audit query must never carry it.
  assert.equal(sql.includes(ADOPTION_SQL), false);
  assert.doesNotMatch(sql, /release != 'local'|audit_release IS NULL/);
  for (const c of AUDIT_COLUMNS.slice(4)) assert.ok(sql.includes("properties.`" + c + "` AS `" + c + "`"), c);
  assert.match(auditRunQuery(RUN, { ...w, count: true }), /^SELECT count\(\) AS `rows`, '2026-12-16T12:00:00.000Z' AS window_from, '2026-12-18T12:00:00.000Z' AS window_to\nFROM events/);
  // Only well-formed ids, cursors and windows reach the query text.
  assert.throws(() => auditRunQuery("x' OR 1=1 --", w), /QA run/);
  assert.throws(() => auditRunQuery(RUN, { from: NOW, to: NOW }), /window/);
  assert.throws(() => auditRunQuery(RUN, { ...w, after: { timestamp: "now()", uuid: uuid(1) } }), /cursor/);
  assert.throws(() => auditRunQuery(RUN, { ...w, count: true, after: { timestamp: "2026-12-18 10:00:00", uuid: uuid(1) } }), /whole window/);
});

// ---- The pull ----

test("an audit run pulls by keyset pages into the audit export shape, with field rows never selected", async () => {
  const dir = tmp(), rows = table();
  const { fetch, calls } = fakePosthog(rows);
  const meta = await pull("audit-run", { qaRun: RUN, pageSize: 100 }, deps(fetch, dir));
  assert.equal(meta.complete, true);
  assert.equal(meta.qa_run, RUN);
  assert.equal(meta.rows, 120);
  assert.equal(meta.pages, 2);
  assert.deepEqual(meta.window, { from: iso(NOW - AUDIT_DAYS * 24 * HOUR), to: iso(NOW), days: AUDIT_DAYS, qa_run: RUN });
  assert.equal(meta.out, join(dir, "audit-run-" + RUN + ".json"));
  assert.deepEqual(read(metaPath(meta.out)), meta);
  assert.deepEqual(meta.stats, { captured: 120, kept: 120, unreadable: 0, not_audit: 0, other_run: 0, no_release: 0 });

  const file = read(meta.out);
  assert.equal(file.cohort, "audit");
  assert.deepEqual(file.qa_runs, [RUN]);
  assert.equal(file.source, "posthog");
  assert.equal(file.results.length, 120);
  for (const r of file.results) {
    assert.equal(r.properties.release, SHA);
    assert.equal("audit_release" in r.properties, false);
    assert.equal("qa_run" in r.properties, false);
    assert.match(r.distinct_id, /^session-a1b2c3d4e5-/);
  }
  // Same conversion as a local capture of the same rows.
  const capture = rows.filter(r => r[col("qa_run")] === RUN && r[col("release")] === "local" && r[col("audit_release")]
    && Date.parse(r[col("timestamp")]) >= NOW - 2 * 24 * HOUR).map(r => {
    const o = Object.fromEntries(AUDIT_COLUMNS.map((c, i) => [c, r[i]]).filter(([, v]) => v != null));
    const { uuid: id, timestamp, event, distinct_id, ...p } = o;
    return { uuid: id, timestamp, event, properties: { ...p, distinct_id } };
  });
  assert.deepEqual(file.results, toExport(capture, { qaRuns: [RUN] }).rows);

  // Read-only: every request is one HogQL SELECT through the Query API, with the key in the header only.
  const queries = calls.filter(c => c.sql);
  assert.equal(queries.length, 3); // count + 2 pages
  assert.ok(queries.every(c => c.kind === "HogQLQuery" && /^SELECT /.test(c.sql) && c.sql.includes(auditRunWhere(RUN))));
  const requests = calls.filter(c => c.url);
  assert.ok(requests.every(c => c.method === "POST" && c.url === "https://us.posthog.com/api/projects/817129/query/" && c.auth === "Bearer " + KEY));
  assert.ok(requests.every(c => !c.url.includes(KEY)));
});

test("a response holding any row that is not an audit row of the run is refused whole", async () => {
  const dir = tmp();
  // A server that ignores WHERE returns field rows, a dev-build row and another run.
  const { fetch } = fakePosthog(table(), { ignoreWhere: true, count: 180 });
  await assert.rejects(pull("audit-run", { qaRun: RUN, pageSize: 1000 }, deps(fetch, dir)), /not audit rows of a1b2c3d4e5 \(32 unmarked, 20 other runs/);
  const m = read(join(dir, "audit-run-" + RUN + ".meta.json"));
  assert.equal(m.complete, false);
  assert.equal(existsSync(join(dir, "audit-run-" + RUN + ".json")), false);
  // And fromPosthog alone refuses one stray row.
  const one = table().find(r => r[col("release")] === FIELD_SHA);
  assert.throws(() => fromPosthog({ columns: AUDIT_COLUMNS, results: [one] }, { qaRun: RUN }), /1 rows that are not audit rows/);
  assert.throws(() => fromPosthog({ columns: AUDIT_COLUMNS.filter(c => c !== "qa_run"), results: [] }, { qaRun: RUN }), /no qa_run column/);
});

test("a short or truncated pull is incomplete, writes complete: false and removes the old file", async () => {
  const dir = tmp();
  // A good pull first, so there is an older file to remove.
  await pull("audit-run", { qaRun: RUN, pageSize: 100 }, deps(fakePosthog(table()).fetch, dir));
  const out = join(dir, "audit-run-" + RUN + ".json");
  assert.equal(existsSync(out), true);

  await assert.rejects(pull("audit-run", { qaRun: RUN, pageSize: 100 }, deps(fakePosthog(table(), { count: 130 }).fetch, dir)),
    /Incomplete pagination: the window counts 130 rows, pages returned 120/);
  let m = read(metaPath(out));
  assert.deepEqual([m.complete, m.rows, m.expected_rows, m.pages, m.qa_run], [false, 120, 130, 2, RUN]);
  assert.equal(existsSync(out), false);

  await assert.rejects(pull("audit-run", { qaRun: RUN, pageSize: 100 }, deps(fakePosthog(table(), { cap: 50, hasMore: true }).fetch, dir)),
    /truncated a page/);
  m = read(metaPath(out));
  assert.equal(m.complete, false);
  assert.equal(existsSync(out), false);
});

test("a made-up run is an empty pull: refused by default, complete with --allow-empty", async () => {
  const dir = tmp();
  const made = "nosuchrun0";
  await assert.rejects(pull("audit-run", { qaRun: made }, deps(fakePosthog(table()).fetch, dir)), /Zero rows/);
  assert.equal(read(join(dir, "audit-run-" + made + ".meta.json")).complete, false);
  const meta = await pull("audit-run", { qaRun: made, allowEmpty: true }, deps(fakePosthog(table()).fetch, dir));
  assert.deepEqual([meta.complete, meta.rows, meta.pages, meta.newest], [true, 0, 1, null]);
  assert.deepEqual(read(meta.out), { cohort: "audit", qa_runs: [made], source: "posthog",
    stats: { captured: 0, kept: 0, unreadable: 0, not_audit: 0, other_run: 0, no_release: 0 }, results: [] });
});

test("the window and --max-age bound an audit pull", async () => {
  const dir = tmp();
  // --days 7 reaches the two sessions from five days ago; the default two-day window does not.
  assert.equal((await pull("audit-run", { qaRun: RUN, days: 7 }, deps(fakePosthog(table()).fetch, dir))).rows, 128);
  // The default --max-age is the window, so a three-hour-old run passes; an explicit 1h does not.
  await assert.rejects(pull("audit-run", { qaRun: RUN, maxAge: "1h" }, deps(fakePosthog(table()).fetch, dir)), /Stale: the newest row is 3\.0h old, past --max-age 1h/);
  await assert.rejects(pull("audit-run", { qaRun: RUN, days: 31 }, deps(fakePosthog(table()).fetch, dir)), /--days takes 1 to 30/);
});

test("--qa-run is required for audit-run, refused elsewhere, and checked before any request", async () => {
  const { fetch, calls } = fakePosthog([]);
  await assert.rejects(pull("audit-run", {}, deps(fetch, tmp())), /audit-run needs --qa-run/);
  await assert.rejects(pull("audit-run", { qaRun: "BAD id" }, deps(fetch, tmp())), /audit-run needs --qa-run/);
  await assert.rejects(pull("agent-current", { qaRun: RUN }, deps(fetch, tmp())), /only for audit-run/);
  assert.equal(calls.length, 0);
  assert.deepEqual(parseArgs(["audit-run", "--qa-run", RUN, "--days", "3"]), { dataset: "audit-run", qaRun: RUN, days: 3 });
  // A missing key changes no file and sends nothing.
  const dir = tmp();
  await assert.rejects(pull("audit-run", { qaRun: RUN }, deps(fetch, dir, { env: {} })), err => err.code === 2);
  assert.equal(existsSync(join(dir, "audit-run-" + RUN + ".meta.json")), false);
});

// ---- Triage ----

test("auto source reads a captured local run locally, and a production or uncaptured run from PostHog", () => {
  const cwd = tmp();
  mkdirSync(join(cwd, "dist/audit-traffic", BASE_RUN), { recursive: true });
  writeFileSync(join(cwd, "dist/audit-traffic", BASE_RUN, "events.jsonl"), "");
  const calls = [];
  const runner = { available: { pullDataset: ds => ds === "audit-run" }, pull: (ds, out, extra) => { calls.push([ds, extra]); return { status: 0 }; } };
  const s = auditSteps({ currentRun: RUN, baselineRun: BASE_RUN, cwd, runner, days: 5 });
  assert.deepEqual(s.sources, { [RUN]: "posthog", [BASE_RUN]: "local" });
  const r = s.pull("agent-current", join(cwd, "cur.json"));
  assert.deepEqual(calls, [["audit-run", ["--qa-run", RUN, "--days", "5"]]]);
  assert.equal(r.detail, "run a1b2c3d4e5 from PostHog");
  // A run whose receipt says it went to production is read from PostHog even with a stray capture.
  mkdirSync(join(cwd, "dist/audit-traffic", RUN), { recursive: true });
  writeFileSync(join(cwd, "dist/audit-traffic", RUN, "events.jsonl"), "");
  writeFileSync(join(cwd, "dist/audit-traffic", RUN, "receipt.json"), JSON.stringify({ v: 1, qa_run: RUN, target: "production" }));
  writeFileSync(join(cwd, "dist/audit-traffic", BASE_RUN, "receipt.json"), JSON.stringify({ v: 1, qa_run: BASE_RUN, target: "local" }));
  assert.deepEqual(auditSteps({ currentRun: RUN, baselineRun: BASE_RUN, cwd, runner }).sources, { [RUN]: "posthog", [BASE_RUN]: "local" });
  assert.deepEqual(auditSteps({ currentRun: RUN, baselineRun: BASE_RUN, cwd, runner, source: "posthog" }).sources, { [RUN]: "posthog", [BASE_RUN]: "posthog" });
  assert.deepEqual(auditSteps({ currentRun: RUN, cwd, runner, source: "local" }).sources, { [RUN]: "local" });
  assert.deepEqual(auditSteps({ currentRun: OTHER_RUN, cwd, runner }).sources, { [OTHER_RUN]: "posthog" });
  // PostHog runs need the audit-run dataset in this checkout.
  const old = { available: { pullDataset: () => false }, pull: () => ({ status: 0 }) };
  assert.equal(auditSteps({ currentRun: RUN, cwd, runner: old, source: "posthog" }).available.pull(), false);
  assert.throws(() => auditSteps({ currentRun: RUN, cwd, runner, source: "field" }), /--source/);
});

// Run a command without blocking this process, so the stub server below can answer it.
function run(cmd, args, opts) {
  return new Promise(resolve => {
    const p = spawn(cmd, args, opts);
    let stdout = "", stderr = "";
    p.stdout.on("data", d => (stdout += d));
    p.stderr.on("data", d => (stderr += d));
    p.on("close", status => resolve({ status, stdout, stderr }));
  });
}

test("loop:triage --cohort audit --source posthog goes from a stubbed PostHog to one audit finding", { timeout: 120000 }, async () => {
  next = 0;
  const rows = [...mcpRows(BASE_RUN, 36, null, NOW - 6 * HOUR), ...mcpRows(RUN, 36, "cutout", NOW - 3 * HOUR),
    ...mcpRows(RUN, 10, null, NOW - 3 * HOUR, { release: FIELD_SHA, audit_release: null })];
  // Rows sit a few hours before the real clock, so the pull's real window and freshness check accept them.
  const shift = Date.now() - NOW;
  for (const r of rows) r[col("timestamp")] = iso(Date.parse(r[col("timestamp")]) + shift);
  const fake = fakePosthog(rows);
  const seen = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", d => (body += d));
    req.on("end", () => {
      seen.push({ method: req.method, url: req.url, auth: req.headers.authorization });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(fake.answer(JSON.parse(body))));
    });
  });
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  const dir = tmp(), home = join(dir, "home");
  try {
    const env = { ...process.env, POSTHOG_HOST: "http://127.0.0.1:" + server.address().port, POSTHOG_PERSONAL_API_KEY: KEY,
      POSTHOG_PROJECT_ID: "1", TOOLDRAWER_LOOP_HOME: home };
    const r = await run(process.execPath, ["scripts/loop/triage.mjs", "--cohort", "audit", "--qa-run", RUN, "--baseline-run", BASE_RUN,
      "--source", "posthog", "--min-severity", "medium", "--out", join(dir, "loop"), "--json"], { cwd: root, env });
    assert.equal(r.status, EXIT.new_findings, r.stderr + r.stdout);
    const out = JSON.parse(r.stdout);
    assert.equal(out.cohort, "audit");
    assert.deepEqual(out.sources, { [RUN]: "posthog", [BASE_RUN]: "posthog" });
    assert.deepEqual(out.steps.slice(0, 2).map(s => [s.step, s.state, s.detail]), [
      ["pull:agent-current", "ok", "run a1b2c3d4e5 from PostHog"], ["pull:agent-baseline", "ok", "run f6g7h8i9j0 from PostHog"]]);
    const file = read(join(dir, "loop", "findings.json"));
    const regressed = file.findings.filter(f => f.direction === "regressed");
    assert.deepEqual(regressed.map(f => [f.metric, f.cohort.tool, f.traffic]), [["failed_rate", "cutout", "audit"]]);
    assert.deepEqual(regressed[0].qa_runs, [RUN, BASE_RUN]);
    assert.ok(out.briefs.some(b => b.id === regressed[0].id && existsSync(b.path)));
    // The ten field rows tagged with the run id never reached the export.
    const cur = read(join(dir, "loop", "telemetry", "agent-current.json"));
    assert.equal(cur.results.length, 144);
    assert.equal(report(cur, read(join(dir, "loop", "telemetry", "agent-baseline.json"))).coverage.accepted, 144);
    // Audit ledger only, and only read-only queries reached the stub.
    assert.equal(existsSync(join(home, "audit-ledger.jsonl")), true);
    assert.equal(existsSync(join(home, "ledger.jsonl")), false);
    assert.ok(seen.length >= 4 && seen.every(s => s.method === "POST" && s.url === "/api/projects/1/query/" && s.auth === "Bearer " + KEY));
    assert.ok(fake.calls.filter(c => c.sql).every(c => c.kind === "HogQLQuery" && /^SELECT /.test(c.sql)));
  } finally {
    server.close();
  }
});
