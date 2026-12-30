// Audit traffic (scripts/loop/audit-traffic.mjs), the audit cohort export (audit-cohort.mjs) and
// loop:triage --cohort audit. No network: requests go to an injected fetch or a loopback server, and
// the Worker's fault hook is exercised as a function.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import {
  parseArgs, resolveTarget, Budget, BudgetExceeded, Refused, assertAudited, send, planSessions, runSessions, newTally,
  estimate, HARD, DEFAULT_MIX, parseMix, PRODUCTION, takeSlot,
} from "../scripts/loop/audit-traffic.mjs";
import { toExport, scope } from "../scripts/loop/audit-cohort.mjs";
import { runTriage, labelAudit, auditLedgerPath, ledgerPath, renderBrief, readLedger, EXIT } from "../scripts/loop/triage.mjs";
import { validateFinding } from "../scripts/loop/contracts.mjs";
import { isTestTraffic } from "../scripts/posthog-scope.mjs";
import { TOOLS_CATALOG } from "../src/worker/catalog.js";
import { report } from "../scripts/agent-report.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const RUN = "a1b2c3d4e5";
const BASE_RUN = "f6g7h8i9j0";
const SHA = "0123456789abcdef0123456789abcdef01234567";

// A fake clock: sleep advances time instead of waiting.
function clock(start = 1_000_000) {
  const c = { t: start, slept: [] };
  c.now = () => c.t;
  c.sleep = async ms => { c.slept.push(ms); c.t += ms; };
  return c;
}

// ---- Budget caps ----

test("hard caps are refused, never clamped", () => {
  assert.throws(() => parseArgs(["--sessions", String(HARD.sessions + 1)]), Refused);
  assert.throws(() => parseArgs(["--sessions", "0"]), Refused);
  assert.throws(() => parseArgs(["--rps", "2.5"]), Refused);
  assert.throws(() => parseArgs(["--max-mb", String(HARD.mb + 1)]), Refused);
  assert.throws(() => parseArgs(["--max-minutes", String(HARD.minutes + 1)]), Refused);
  assert.throws(() => parseArgs(["--mix", "mcp=10,site=1"]), /adds up to 11/);
  assert.throws(() => parseArgs(["--qa-run", "Not A Run"]), Refused);
  const o = parseArgs([], {});
  assert.equal(o.sessions, 40);
  assert.equal(o.rps, 2);
  assert.deepEqual(o.mix, DEFAULT_MIX);
  assert.deepEqual(parseMix("mcp=3,browser=1", 4), { mcp: 3, browser: 1 });
});

test("the budget spaces requests by the rate and caps them per minute", async () => {
  const c = clock();
  const b = new Budget({ sessions: 40, rps: 2, mb: 1, minutes: 10 }, c);
  for (let i = 0; i < 5; i++) await b.take();
  assert.equal(b.used.requests, 5);
  assert.deepEqual(c.slept, [500, 500, 500, 500]);
  assert.ok(c.now() - 1_000_000 >= 2000);
  // 120 requests a minute at most, even if the gap were bypassed.
  const c2 = clock();
  const b2 = new Budget({ sessions: 40, rps: 2, mb: 1, minutes: 10 }, c2);
  b2.caps.perMinute = 3;
  for (let i = 0; i < 4; i++) await b2.take();
  assert.ok(c2.slept.some(ms => ms > 50000), "the fourth request waited for the minute window");
});

test("the budget stops at the session, byte and wall-time caps", async () => {
  const c = clock();
  const b = new Budget({ sessions: 2, rps: 2, mb: 0.001, minutes: 1 }, c);
  b.session(); b.session();
  assert.throws(() => b.session(), e => e instanceof BudgetExceeded && e.cap === "sessions");
  b.spend(600, 600);
  await assert.rejects(() => b.take(), e => e instanceof BudgetExceeded && e.cap === "bytes");
  const b2 = new Budget({ sessions: 2, rps: 2, mb: 1, minutes: 1 }, c);
  c.t += 61000;
  await assert.rejects(() => b2.take(), e => e instanceof BudgetExceeded && e.cap === "wall_time");
});

test("a run stops cleanly on a spent budget and keeps what it sent", async () => {
  const c = clock();
  const calls = [];
  const fetch = async (url, init) => { calls.push({ url, init }); return new Response("<html></html>", { headers: { "content-type": "text/html" } }); };
  const ctx = { base: "http://127.0.0.1:9183", run: RUN, budget: new Budget({ sessions: 2, rps: 2, mb: 5, minutes: 5 }, c), tally: newTally(), fetch };
  const sessions = planSessions({ mix: { mcp: 0, site: 3, browser: 0 }, seed: 3 });
  const stopped = await runSessions(ctx, sessions);
  assert.equal(stopped, "sessions");
  assert.equal(ctx.tally.sessions.site, 2);
  assert.equal(calls.length, 6);
  for (const { url, init } of calls) assert.ok(assertAudited(url, init.headers, RUN));
});

test("one seed gives one plan, and the estimate counts every request", () => {
  const a = planSessions({ mix: DEFAULT_MIX, seed: 7 }), b = planSessions({ mix: DEFAULT_MIX, seed: 7 });
  assert.deepEqual(a, b);
  assert.equal(a.length, 40);
  assert.notDeepEqual(a, planSessions({ mix: DEFAULT_MIX, seed: 8 }));
  const requests = { mcp: s => 4 + s.calls.length, site: s => s.paths.length, browser: () => 1 };
  assert.equal(estimate(DEFAULT_MIX).requests, a.reduce((n, s) => n + requests[s.kind](s), 0));
});

test("every session calls every live tool on the real Worker, and a planted fault fails its share of one", async () => {
  const { default: worker } = await import("../src/worker/index.js");
  const { DEV_FAULT } = await import("../src/worker/dev-fault.js");
  const { parseFault } = await import("../scripts/loop/audit-worker.js");
  const mix = { mcp: 4, site: 0, browser: 0 };
  const run = async (args) => {
    const { fault } = parseArgs(args), env = { [DEV_FAULT]: parseFault(fault) };
    const ctx = { base: "http://127.0.0.1:9183", run: RUN, budget: new Budget({ sessions: 4, rps: 2, mb: 5, minutes: 5 }, clock()), tally: newTally(),
      fetch: (url, init) => worker.fetch(new Request(url, init), env, { waitUntil() {}, passThroughOnException() {} }) };
    await runSessions(ctx, planSessions({ mix, seed: 8 }));
    assert.equal(ctx.tally.skipped_calls + ctx.tally.session_errors, 0);
    assert.equal(ctx.budget.used.requests, estimate(mix).requests);
    return ctx.tally.calls;
  };
  const clean = await run([]);
  assert.deepEqual(Object.keys(clean).sort(), ["find_tool", ...TOOLS_CATALOG.map(t => t.mcpToolName)].sort());
  assert.deepEqual(new Set(Object.values(clean).map(c => c.ok + "/" + c.failed)), new Set(["4/0"]));
  assert.deepEqual(await run(["--fault", "mcp-error:cutout:0.5"]), { ...clean, cutout: { ok: 2, failed: 2 } });
});

test("a run that skips a call exits 1 and says why", async t => {
  const cwd = mkdtempSync(join(tmpdir(), "audit-skip-"));
  t.after(() => rmSync(cwd, { recursive: true }));
  // This server lists none of the tools, as if each had a new name.
  const server = createServer((req, res) => req.resume().on("end", () =>
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { tools: [] } }))));
  await once(server.listen(0, "127.0.0.1"), "listening");
  const child = spawn(process.execPath, [join(root, "scripts/loop/audit-traffic.mjs"), "--sessions", "1", "--target", "http://127.0.0.1:" + server.address().port],
    { cwd, stdio: ["ignore", "ignore", "pipe"] });
  let said = "";
  child.stderr.on("data", d => { said += d; });
  const [code] = await once(child, "close");
  server.close();
  assert.equal(code, 1, said);
  assert.match(said, new RegExp(`Calls not made because the server does not list the tool: ${TOOLS_CATALOG.length}\\.`));
});

// ---- The audit mark ----

test("send refuses any request without the audit mark and run id, before it reaches the network", async () => {
  const good = { "X-ToolDrawer-Probe": "audit", "X-ToolDrawer-QA-Run": RUN };
  const url = `http://127.0.0.1:9183/voice?td_probe=audit&td_qa_run=${RUN}`;
  assert.ok(assertAudited(url, good, RUN));
  assert.throws(() => assertAudited(url, {}, RUN), Refused);
  assert.throws(() => assertAudited(url, { "X-ToolDrawer-Probe": "smoke", "X-ToolDrawer-QA-Run": RUN }, RUN), Refused);
  assert.throws(() => assertAudited(url, { ...good, "X-ToolDrawer-QA-Run": BASE_RUN }, RUN), Refused);
  assert.throws(() => assertAudited("http://127.0.0.1:9183/voice", good, RUN), /URL without/);
  assert.throws(() => assertAudited(url, good, "bad"), /no valid QA run/);

  let called = 0;
  const ctx = { base: "http://127.0.0.1:9183", run: "bad id", budget: new Budget({ sessions: 1, rps: 2, mb: 1, minutes: 1 }, clock()),
    tally: newTally(), fetch: async () => { called++; return new Response(""); } };
  await assert.rejects(() => send(ctx, "GET", "/voice"), Refused);
  assert.equal(called, 0);
  // A valid run: both headers and both URL marks are added by send itself.
  ctx.run = RUN;
  const seen = [];
  ctx.fetch = async (u, init) => { seen.push([u, init.headers]); return new Response("ok"); };
  await send(ctx, "GET", "/voice", { headers: { "X-ToolDrawer-Probe": "smoke" } });
  assert.equal(seen[0][1]["X-ToolDrawer-Probe"], "audit", "a caller cannot override the mark");
  assert.match(seen[0][0], /td_probe=audit&td_qa_run=a1b2c3d4e5/);
});

// ---- Targets ----

test("production is refused without the owner flag, and other hosts always", () => {
  assert.throws(() => resolveTarget(PRODUCTION), /without --i-have-owner-ok/);
  assert.equal(resolveTarget(PRODUCTION, { ownerOk: true }).kind, "production");
  assert.throws(() => resolveTarget(PRODUCTION + "/mcp", { ownerOk: true }), Refused);
  assert.throws(() => resolveTarget("https://tooldrawer.example.workers.dev", { ownerOk: true }), Refused);
  assert.throws(() => resolveTarget("http://192.168.1.4:8787"), Refused);
  assert.deepEqual(resolveTarget("local"), { kind: "local", managed: true });
  assert.equal(resolveTarget("http://127.0.0.1:9183").managed, false);
  assert.throws(() => parseArgs(["--target", PRODUCTION]), /owner-ok/);
  assert.throws(() => parseArgs(["--target", PRODUCTION, "--i-have-owner-ok", "--fault", "mcp-error:cutout"]), /local audit build only/);
  assert.equal(parseArgs(["--fault", "mcp-error:cutout:0.5"]).fault, "mcp-error:cutout:0.5");
  assert.equal(parseArgs(["--fault", "mcp-error:find_tool"]).fault, "mcp-error:find_tool");
  // A fault on a tool no session calls would never fire, so the run would prove nothing.
  for (const fault of ["rm -rf", "mcp-error:cutout:2", "mcp-error:open_tool", "mcp-error:no_such_tool"])
    assert.throws(() => parseArgs(["--fault", fault]), /tools a session calls: find_tool, read_aloud/, fault);
});

// ---- Slots ----

test("a slot is a directory with an owner file, a taken slot is skipped, and release frees only our own", async () => {
  // scripts/loop/slots.mjs keeps slots in <loop home>/locks.
  const home = mkdtempSync(join(tmpdir(), "slots-")), dir = join(home, "locks");
  const { mkdirSync } = await import("node:fs");
  mkdirSync(join(dir, "slot-1"), { recursive: true });
  const s = await takeSlot("test", { home, timeoutMs: 10, pollMs: 1 });
  assert.equal(s.slot, 2);
  assert.equal(JSON.parse(readFileSync(join(dir, "slot-2", "owner"), "utf8")).owner, "test");
  s.release();
  assert.ok(!existsSync(join(dir, "slot-2")));
  // Another job takes the same slot; a second release (an exit hook) must leave its lock alone.
  mkdirSync(join(dir, "slot-2"));
  writeFileSync(join(dir, "slot-2", "owner"), "another job\n");
  s.release();
  assert.ok(existsSync(join(dir, "slot-2")));
  // A slot whose owner file was replaced is not freed by its first owner either.
  const t = await takeSlot("test", { home, timeoutMs: 10, pollMs: 1 });
  assert.equal(t.slot, 3);
  writeFileSync(join(dir, "slot-3", "owner"), "reaped and retaken\n");
  t.release();
  assert.ok(existsSync(join(dir, "slot-3")));
  await assert.rejects(() => takeSlot("test", { home, timeoutMs: 5, pollMs: 1 }), /No heavy-job slot/);
});

// ---- The planted fault can never ship ----

test("the fault hook is a private symbol that only the local audit entry sets", async () => {
  const { DEV_FAULT } = await import("../src/worker/dev-fault.js");
  assert.equal(typeof DEV_FAULT, "symbol");
  assert.equal(Symbol.keyFor(DEV_FAULT), undefined, "not in the global symbol registry");
  const toml = readFileSync(join(root, "wrangler.toml"), "utf8");
  assert.match(toml, /^main = "src\/worker\/index\.js"$/m);
  assert.doesNotMatch(toml, /AUDIT_FAULT|AUDIT_SINK|audit-worker/);
  const release = readFileSync(join(root, "scripts/release.mjs"), "utf8");
  assert.doesNotMatch(release, /AUDIT_FAULT|AUDIT_SINK|audit-worker|DEV_FAULT/);
  const walk = d => readdirSync(d).flatMap(n => statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : [join(d, n)]);
  const setters = walk(join(root, "src/")).filter(f => /\.m?js$/.test(f) && /\[DEV_FAULT\]\s*:/.test(readFileSync(f, "utf8")));
  assert.deepEqual(setters.map(f => relative(root, f)), []);
  const entry = readFileSync(join(root, "scripts/loop/audit-worker.js"), "utf8");
  assert.match(entry, /\[DEV_FAULT\]: fault/);
});

test("the planted fault fails the named tool's share of calls and nothing else", async () => {
  const { parseFault } = await import("../scripts/loop/audit-worker.js");
  assert.equal(parseFault(""), null);
  assert.throws(() => parseFault("slow:cutout"), /Unknown AUDIT_FAULT/);
  const half = parseFault("mcp-error:cutout:0.5");
  const call = (name, id) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: {} } });
  const results = Array.from({ length: 10 }, (_, i) => half(call("cutout", i)));
  assert.equal(results.filter(Boolean).length, 5);
  const r = results.find(Boolean);
  const body = await r.json();
  assert.deepEqual(body.error, { code: -32603, message: "Internal error" });
  assert.equal(half(call("upscale", 1)), undefined);
  assert.equal(half({ jsonrpc: "2.0", id: 1, method: "tools/list" }), undefined);
  const all = parseFault("mcp-error:cutout");
  assert.ok(Array.from({ length: 4 }, (_, i) => all(call("cutout", i))).every(Boolean));
});

// ---- Export conversion ----

const props = (over = {}) => ({ release: "local", audit_release: SHA, qa_run: RUN, distinct_id: "s1", surface: "mcp", ...over });
const row = (event, p, extra = {}) => ({ received_at: "2026-12-18T10:00:00.000Z", event, properties: p, ...extra });

test("only audit rows of the named runs are converted, with the audit build's commit as release", () => {
  const captured = [
    row("$mcp_tool_call", props({ $mcp_tool_name: "cutout", $mcp_is_error: false }), { uuid: "11111111-1111-4111-8111-111111111111" }),
    row("$mcp_tool_call", props({ $mcp_tool_name: "cutout", qa_run: BASE_RUN })),
    row("$mcp_tool_call", props({ release: SHA, audit_release: undefined })),
    row("$mcp_tool_call", props({ audit_release: "not-a-sha" })),
    null,
  ];
  const { rows, stats } = toExport(captured, { qaRuns: [RUN] });
  assert.deepEqual(stats, { captured: 5, kept: 1, unreadable: 1, not_audit: 1, other_run: 1, no_release: 1 });
  assert.equal(rows[0].uuid, "11111111-1111-4111-8111-111111111111");
  assert.equal(rows[0].properties.release, SHA);
  assert.equal("audit_release" in rows[0].properties, false);
  assert.equal("qa_run" in rows[0].properties, false);
  assert.equal(rows[0].timestamp, "2026-12-18T10:00:00.000Z");
  assert.equal(rows[0].distinct_id, "s1");
  assert.throws(() => toExport(captured, { qaRuns: [] }), /valid QA run/);
  // A row without a uuid gets a stable one.
  const two = toExport([row("$mcp_tool_call", props())], { qaRuns: [RUN] }).rows[0].uuid;
  assert.equal(two, toExport([row("$mcp_tool_call", props())], { qaRuns: [RUN] }).rows[0].uuid);
  assert.match(two, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/);
});

test("the adoption rule drops every captured audit row", () => {
  const captured = [row("$mcp_tool_call", props()), row("td_page_viewed", props({ surface: "web" })), row("td_tool_opened", props({ surface: "web" }))];
  const s = scope(captured);
  assert.equal(s.rows, 3);
  assert.equal(s.adoption_kept, 0);
  assert.equal(s.dropped_share, 1);
  assert.equal(s.qa_run, 3);
  for (const r of captured) assert.equal(isTestTraffic(r.properties, r.received_at), true);
});

test("scope counts each release mark independently while audit exports require both", () => {
  const captured = [
    props(),
    { release: "local", qa_run: RUN },
    { release: SHA, audit_release: SHA, qa_run: RUN },
    { release: "local", audit_release: true },
    { release: SHA, audit_release: "" },
    { release: SHA },
  ].map(p => row("$mcp_tool_call", p));

  assert.deepEqual(scope(captured), {
    rows: 6, release_local: 3, audit_release: 2, qa_run: 3,
    adoption_kept: 1, adoption_dropped: 5, dropped_share: 5 / 6, events: { $mcp_tool_call: 6 },
  });
  const { stats } = toExport(captured, { qaRuns: [RUN] });
  assert.equal(stats.kept, 1);
  assert.equal(stats.not_audit, 5);
});

// Synthetic MCP calls: n sessions, each calling every tool once; `failing` fails that tool.
function mcpRun(run, n, failing, t0) {
  const out = [];
  for (let s = 0; s < n; s++) for (const [j, tool] of ["read_aloud", "transcribe_audio", "clean_audio", "cutout"].entries()) {
    const failed = tool === failing && s % 2 === 0;
    out.push(row("$mcp_tool_call", props({ qa_run: run, distinct_id: `session-${run}-${s}`, $session_id: `session-${run}-${s}`,
      $mcp_tool_name: tool, $mcp_is_error: failed, ...(failed && { $mcp_error_type: "internal" }), outcome: failed ? "-32603" : "panel_offered",
      session_evidence: "continued", tool: "none" }), { received_at: new Date(t0 + (s * 4 + j) * 1000).toISOString() }));
  }
  return out;
}

test("converted audit runs go through the report and find the one faulted tool", () => {
  const base = toExport(mcpRun(BASE_RUN, 36, null, Date.parse("2026-12-18T09:00:00Z")), { qaRuns: [BASE_RUN] });
  const cur = toExport(mcpRun(RUN, 36, "clean_audio", Date.parse("2026-12-18T10:00:00Z")), { qaRuns: [RUN] });
  const r = report({ cohort: "audit", results: cur.rows }, { cohort: "audit", results: base.rows });
  assert.equal(r.coverage.accepted, 144);
  const regressed = r.findings.filter(f => f.direction === "regressed");
  assert.deepEqual(regressed.map(f => [f.metric, f.cohort.tool, f.cohort.surface]), [["failed_rate", "clean-audio", "mcp"]]);
  // Unconverted rows are test traffic and the report drops all of them.
  const raw = report(mcpRun(RUN, 36, "clean_audio", Date.parse("2026-12-18T10:00:00Z")).map((x, i) =>
    ({ uuid: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`, event: x.event, timestamp: x.received_at, distinct_id: x.properties.distinct_id, properties: x.properties })));
  assert.equal(raw.coverage.accepted, 0);
});

// ---- Triage on the audit cohort ----

const WINDOW = { from: "2026-12-18T10:00:00Z", to: "2026-12-18T10:05:00Z" };
const finding = (over = {}) => ({ v: 1, id: "failed_rate-0123456789ab", source: "regressions", metric: "failed_rate",
  cohort: { tool: "upscale", surface: "mcp" }, current: 0.5, baseline: 0, lower: 0.3, upper: 0.66, n: 36,
  severity: "high", direction: "regressed", window: WINDOW, repro: { url_path: "/upscale" }, ...over });

test("audit findings are labelled, get their own ids and never touch the field ledger", () => {
  const dir = mkdtempSync(join(tmpdir(), "audit-triage-"));
  const ledger = join(dir, "home", "audit-ledger.jsonl"), field = join(dir, "home", "ledger.jsonl");
  const pulls = [];
  const steps = {
    available: { pull: () => true, pullDataset: () => false, find: () => true, repro: () => false, score: () => true },
    pull: (ds, out) => { pulls.push(ds); writeFileSync(out, JSON.stringify({ cohort: "audit", results: [] })); return { status: 0 }; },
    find: (_c, _b, out) => { writeFileSync(out, JSON.stringify({ findings: [finding(), finding({ id: "failed_rate-ffffffffffff", cohort: { tool: "cutout", surface: "mcp" }, direction: "improved", severity: "low" })] })); return { status: 0 }; },
    repro: () => ({ status: 1 }),
  };
  const r = runTriage({ steps, ledger, out: join(dir, "loop"), telemetryDir: join(dir, "telemetry"), releaseOf: () => null,
    audit: { qaRuns: [RUN, BASE_RUN] }, now: new Date("2026-12-18T11:00:00Z") });
  assert.equal(r.code, EXIT.new_findings);
  assert.equal(r.cohort, "audit");
  assert.deepEqual(r.briefs.map(b => b.id), ["audit-failed_rate-0123456789ab"]);
  const file = JSON.parse(readFileSync(join(dir, "loop", "findings.json"), "utf8"));
  assert.equal(file.cohort, "audit");
  for (const f of file.findings) { assert.equal(f.traffic, "audit"); assert.deepEqual(f.qa_runs, [RUN, BASE_RUN]); assert.match(f.id, /^audit-/); validateFinding(f); }
  const brief = readFileSync(r.briefs[0].path, "utf8");
  assert.match(brief, /\*\*Cohort: audit\.\*\*/);
  assert.match(brief, /\| cohort \| `audit` \(QA runs a1b2c3d4e5, f6g7h8i9j0\) \|/);
  assert.match(brief, /--cohort audit --mark audit-failed_rate-0123456789ab fixed/);
  assert.doesNotMatch(brief, /In the field/);
  assert.equal(readLedger(ledger).get("audit-failed_rate-0123456789ab").status, "brief_written");
  assert.equal(existsSync(field), false);
  // Nor the field window ledger sync verifies field findings against, nor the field's edge sources.
  assert.equal(existsSync(join(dir, "home", "field-window.json")), false);
  assert.deepEqual(r.steps.filter(s => /^(pull|find):(sentry|cloudflare|sentry-issues|cf-mcp)$/.test(s.step)), []);
  assert.deepEqual(pulls, ["agent-current", "agent-baseline"]);
  assert.match(r.next.join("\n"), /--cohort audit --mark/);
});

test("audit ids stay valid labels and the audit ledger sits beside the field ledger", () => {
  const long = finding({ id: "voice_startup.playback_blocked_without_start_ra-0123456789ab" });
  const f = labelAudit(long, [RUN]);
  assert.ok(f.id.length <= 64);
  assert.ok(f.id.endsWith("-0123456789ab"));
  validateFinding(f);
  const env = { TOOLDRAWER_LOOP_HOME: "/tmp/loop-home" };
  assert.equal(auditLedgerPath(env), "/tmp/loop-home/audit-ledger.jsonl");
  assert.notEqual(auditLedgerPath(env), ledgerPath(env));
  assert.throws(() => validateFinding({ ...finding(), traffic: "lab" }), /traffic/);
  assert.throws(() => validateFinding({ ...finding(), qa_runs: [RUN] }), /qa_runs/);
  assert.doesNotMatch(renderBrief(finding()), /Cohort: audit/);
});
