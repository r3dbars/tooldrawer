import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { runTriage, readLedger, markFinding, recordFindings, recordFixRun, ledgerPath, plansById, renderBrief, guidesFor, demoFindings, EXIT, causesFor } from "../scripts/loop/triage.mjs";
import { syncLedger, fieldWindowPath } from "../scripts/loop/ledger.mjs";

const NOW = new Date("2026-12-18T00:00:00Z");
const WINDOW = { from: "2026-12-11T00:00:00Z", to: "2026-12-18T00:00:00Z" };
const finding = (over = {}) => ({ v: 1, id: "voice-run-failed-phone", metric: "run_failed_rate",
  cohort: { tool: "voice", backend: "webgpu", device_class: "phone" }, current: 0.2, baseline: 0.05, lower: 0.12, upper: 0.3,
  n: 140, severity: "high", direction: "regressed", window: WINDOW, repro: { qa_flow: "voice-quick", url_path: "/voice" }, ...over });

// Injected step runners: record calls, write the files the real commands would write.
function fakeSteps({ findings = [finding()], available = {}, fail = {}, reproOut, rows = [], window } = {}) {
  const calls = [];
  return {
    calls,
    available: { pull: () => true, pullDataset: () => false, find: () => true, repro: () => false, score: () => true, ...available },
    pull: (ds, out) => { calls.push(["pull", ds]); if (fail.pull) return { status: 1, stderr: "boom" }; writeFileSync(out, JSON.stringify(rows)); return { status: 0 }; },
    find: (cur, base, out) => {
      calls.push(["find", cur, base]);
      if (fail.find) return { status: 1, stderr: "bad" };
      writeFileSync(out, JSON.stringify({ ...(window && { window }), findings: typeof findings === "function" ? findings() : findings }));
      return { status: 0 };
    },
    repro: file => { calls.push(["repro", file]); return fail.repro ? { status: 1, stderr: "x" } : { status: 0, stdout: JSON.stringify(reproOut ?? []) }; },
  };
}

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "triage-"));
  after(() => rmSync(dir, { recursive: true, force: true }));
  return { dir, ledger: join(dir, "home", "ledger.jsonl"), out: join(dir, "loop"), telemetryDir: join(dir, "telemetry") };
}
const run = (ctx, steps, opts = {}) => runTriage({ steps, ledger: ctx.ledger, out: ctx.out, telemetryDir: ctx.telemetryDir, now: NOW, releaseOf: () => null, ...opts });

test("a new high regression gets one brief and is remembered across runs", () => {
  const ctx = setup();
  const steps = fakeSteps();
  const first = run(ctx, steps);
  assert.equal(first.code, EXIT.new_findings);
  assert.equal(first.briefs.length, 1);
  assert.ok(existsSync(join(ctx.out, "briefs", "voice-run-failed-phone.md")));
  assert.deepEqual(steps.calls.map(c => c[0] + ":" + (c[1] || "").split("/").pop()), ["pull:agent-current", "pull:agent-baseline", "find:agent-current.json"]);
  assert.match(first.next.join("\n"), /Start a fixer agent in a fresh worktree off dev with brief .*voice-run-failed-phone\.md/);
  assert.equal(readLedger(ctx.ledger).get("voice-run-failed-phone").status, "brief_written");

  const later = new Date("2026-12-19T00:00:00Z");
  const second = run(ctx, fakeSteps(), { now: later });
  assert.equal(second.code, EXIT.clean);
  assert.equal(second.briefs.length, 0);
  const e = readLedger(ctx.ledger).get("voice-run-failed-phone");
  assert.equal(e.first_seen, NOW.toISOString());
  assert.equal(e.last_seen, later.toISOString());
  assert.equal(e.status, "brief_written");
});

test("no regressions exits 0 and improvements are not briefed", () => {
  const ctx = setup();
  const r = run(ctx, fakeSteps({ findings: [finding({ direction: "improved", current: 0.01 })] }));
  assert.equal(r.code, EXIT.clean);
  assert.equal(readLedger(ctx.ledger).size, 0);
});

test("findings below --min-severity are recorded as open, then briefed when the bar drops or severity rises", () => {
  const ctx = setup();
  const med = finding({ id: "transcribe-slow-load", severity: "medium", metric: "load_p95_ms", cohort: { tool: "transcribe", host_app: "chatgpt" } });
  const r = run(ctx, fakeSteps({ findings: [med] }));
  assert.equal(r.code, EXIT.clean);
  assert.equal(readLedger(ctx.ledger).get("transcribe-slow-load").status, "open");
  assert.match(r.next.join("\n"), /--min-severity medium/);
  const r2 = run(ctx, fakeSteps({ findings: [med] }), { minSeverity: "medium" });
  assert.equal(r2.code, EXIT.new_findings);
  const brief = readFileSync(r2.briefs[0].path, "utf8");
  assert.match(brief, /docs\/mcp-tools\.md/);
  assert.match(brief, /docs\/model-delivery\.md/);
  // Already briefed at medium; a jump to high rewrites it.
  const r3 = run(ctx, fakeSteps({ findings: [{ ...med, severity: "high" }] }), { minSeverity: "medium" });
  assert.equal(r3.briefs[0].why, "escalated");
  assert.throws(() => run(ctx, fakeSteps(), { minSeverity: "urgent" }));
});

test("a missing pull step is reported as unavailable, and existing exports are used", () => {
  const ctx = setup();
  const r = run(ctx, fakeSteps({ available: { pull: () => false } }));
  assert.equal(r.code, EXIT.broken);
  assert.equal(r.steps[0].state, "unavailable");
  assert.match(r.next[0], /Step unavailable: npm run telemetry:pull/);

  const ctx2 = setup();
  run(ctx2, fakeSteps());
  const steps = fakeSteps({ available: { pull: () => false } });
  const r2 = run(ctx2, steps, { ledger: join(ctx2.dir, "other.jsonl") });
  assert.equal(r2.code, EXIT.new_findings);
  assert.ok(!steps.calls.some(c => c[0] === "pull"));
  assert.match(r2.steps[0].detail, /using existing/);
});

test("pull: false reads exports already in the folder and never pulls", () => {
  const ctx = setup();
  const steps = fakeSteps({ available: { pullDataset: () => true } });
  let r = run(ctx, steps, { pull: false });
  assert.equal(r.code, EXIT.broken);
  assert.match(r.next[0], /No export at .*agent-current\.json/);
  assert.deepEqual(steps.calls, []);

  for (const ds of ["agent-current", "agent-baseline", "diagnostics-current", "diagnostics-baseline"])
    writeFileSync(join(ctx.telemetryDir, ds + ".json"), "[]");
  r = run(ctx, steps, { pull: false });
  assert.equal(r.code, EXIT.new_findings);
  assert.ok(!steps.calls.some(c => c[0] === "pull"));
  assert.deepEqual(r.steps.filter(s => s.step.startsWith("pull:")).map(s => s.state), ["skipped", "skipped", "skipped", "skipped", "skipped", "skipped"]);
  assert.match(r.steps[0].detail, /using existing/);
  // Edge exports absent: each edge source is skipped with no network call, and not as a missing credential.
  assert.deepEqual(r.steps.filter(s => /^pull:(sentry-issues|cf-mcp)$/.test(s.step)).map(s => s.detail.replace(/ at .*/, "")), ["no export", "no export"]);
  assert.deepEqual(r.skipped ?? [], []);
});

test("pull: false reads edge exports already in the folder with their readers and never pulls", () => {
  const ctx = setup();
  const steps = edgeSteps({ findings: { sentry: [sentryFinding()], cloudflare: [edgeFinding()] } });
  mkdirSync(ctx.telemetryDir, { recursive: true });
  for (const ds of ["agent-current", "agent-baseline", "sentry-issues", "cf-mcp"]) writeFileSync(join(ctx.telemetryDir, ds + ".json"), "[]");
  const r = run(ctx, steps, { pull: false });
  assert.equal(r.code, EXIT.new_findings);
  assert.ok(!steps.calls.some(c => c[0] === "pull"));
  assert.deepEqual(steps.calls.filter(c => c[0] === "read").map(c => c[1]), ["sentry", "cloudflare"]);
  assert.deepEqual(r.briefs.map(b => b.id).sort(), ["mcp.tools_call.error_rate-0123456789ab", "sentry-issue-101", "voice-run-failed-phone"]);
});

test("optional diagnostics datasets are pulled only when offered", () => {
  const ctx = setup();
  const steps = fakeSteps({ available: { pullDataset: ds => ds.startsWith("diagnostics-") } });
  run(ctx, steps);
  assert.deepEqual(steps.calls.filter(c => c[0] === "pull").map(c => c[1]),
    ["agent-current", "agent-baseline", "diagnostics-current", "diagnostics-baseline"]);
  const r = run(setup(), fakeSteps());
  assert.equal(r.steps.find(s => s.step === "pull:diagnostics-current").state, "unavailable");
});

test("broken steps exit 2 without writing briefs or ledger entries", () => {
  for (const [name, steps] of [
    ["pull", fakeSteps({ fail: { pull: true } })],
    ["find-missing", fakeSteps({ available: { find: () => false } })],
    ["find", fakeSteps({ fail: { find: true } })],
    ["invalid", fakeSteps({ findings: [finding({ cohort: { person: "Jane" } })] })],
    ["repro", fakeSteps({ available: { repro: () => true }, fail: { repro: true } })],
  ]) {
    const ctx = setup();
    const r = run(ctx, steps);
    assert.equal(r.code, EXIT.broken, name);
    assert.equal(r.briefs.length, 0, name);
    assert.ok(!existsSync(ctx.ledger), name);
  }
});

test("repro plans are used when present and stripped to labels, paths and commands", () => {
  const ctx = setup();
  const reproOut = { plans: [{ finding_id: "voice-run-failed-phone", qa_flow: "voice-quick", project: "iphone",
    command: "npm run qa -- --grep voice-quick", url: "/voice?text=private-canary", note: "line one\nprivate-canary" }] };
  const steps = fakeSteps({ available: { repro: () => true }, reproOut });
  const r = run(ctx, steps);
  assert.equal(r.steps.find(s => s.step === "repro").state, "ok");
  const brief = readFileSync(r.briefs[0].path, "utf8");
  assert.match(brief, /command: `npm run qa -- --grep voice-quick`/);
  assert.match(brief, /project: `iphone`/);
  assert.doesNotMatch(brief, /private-canary/);
  assert.doesNotMatch(brief, /Repro mapping step unavailable/);
  assert.equal(plansById([{ id: "a-b", x: "y" }]).get("a-b").plan.x, "y");
});

test("briefs hold labels and numbers, never event rows", () => {
  const ctx = setup();
  const rows = [{ event: "td_run_finished", uuid: "row-uuid-canary", distinct_id: "person-canary", properties: { text: "Hello from Jane" } }];
  const r = run(ctx, fakeSteps({ rows }));
  const brief = readFileSync(r.briefs[0].path, "utf8");
  for (const canary of ["row-uuid-canary", "person-canary", "Jane", "td_run_finished"]) assert.doesNotMatch(brief, new RegExp(canary));
  assert.match(brief, /current \| 0\.2 \(bounds 0\.12 to 0\.3\)/);
  assert.match(brief, /baseline \| 0\.05/);
  assert.match(brief, /\| n \| 140 \|/);
  assert.match(brief, /npm run score -- compare <base> <head>/);
  assert.match(brief, /Privacy rules/);
  assert.match(brief, /back down to 0\.05 or lower/);
  const ledger = readFileSync(ctx.ledger, "utf8");
  for (const canary of ["row-uuid-canary", "person-canary", "Jane"]) assert.doesNotMatch(ledger, new RegExp(canary));
});

test("a fix is verified only after a full field window past its release", () => {
  const ctx = setup();
  run(ctx, fakeSteps());
  assert.throws(() => markFinding({ ledger: ctx.ledger, id: "voice-run-failed-phone", status: "fixed" }), /--commit/);
  assert.throws(() => markFinding({ ledger: ctx.ledger, id: "nope", status: "wont_fix" }), /No ledger entry/);
  markFinding({ ledger: ctx.ledger, id: "voice-run-failed-phone", status: "fixed", commit: "abc1234" });
  const quiet = [finding({ id: "other-thing", direction: "improved" })];

  // Not released yet: still pending even though the finding is quiet.
  let r = run(ctx, fakeSteps({ findings: quiet }));
  assert.equal(readLedger(ctx.ledger).get("voice-run-failed-phone").status, "merged");
  assert.match(r.next.join("\n"), /Waiting for a release that contains abc1234/);

  // Released inside the current window: the window mixes old and new code, so keep waiting,
  // and a regression seen in that window does not reopen it.
  const mid = { tag: "live-20261214-abc1234", at: "2026-12-14T00:00:00Z" };
  r = run(ctx, fakeSteps(), { releaseOf: () => mid });
  assert.equal(r.code, EXIT.clean);
  let e = readLedger(ctx.ledger).get("voice-run-failed-phone");
  assert.equal(e.status, "released");
  assert.equal(e.release, mid.tag);

  // A later window starts after the release and the cohort is quiet: verified.
  const nextWeek = quiet.map(f => ({ ...f, window: { from: "2026-12-15T00:00:00Z", to: "2026-12-22T00:00:00Z" } }));
  r = run(ctx, fakeSteps({ findings: nextWeek }), { releaseOf: () => { throw Error("stored release should be reused"); } });
  e = readLedger(ctx.ledger).get("voice-run-failed-phone");
  assert.equal(e.status, "verified_in_field");
  assert.deepEqual(r.verified, ["voice-run-failed-phone"]);
  assert.deepEqual(e.history.map(h => [h.status, h.ref, h.by]), [
    ["open", "window:2026-12-11T00:00:00.000Z/2026-12-18T00:00:00.000Z", "triage"],
    ["brief_written", "brief:voice-run-failed-phone", "triage"],
    ["merged", "commit:abc1234", "manual"],
    ["released", mid.tag, "triage"],
    ["verified_in_field", "window:2026-12-15T00:00:00.000Z/2026-12-22T00:00:00.000Z", "triage"],
  ]);

  // It comes back later: reopened with a new brief that says the fix did not hold.
  const back = [finding({ window: { from: "2026-12-22T00:00:00Z", to: "2026-12-29T00:00:00Z" } })];
  r = run(ctx, fakeSteps({ findings: back }));
  assert.equal(r.code, EXIT.new_findings);
  assert.equal(r.briefs[0].why, "reopened");
  assert.match(readFileSync(r.briefs[0].path, "utf8"), /Reopened: a fix \(abc1234\) shipped in live-20261214-abc1234/);
  e = readLedger(ctx.ledger).get("voice-run-failed-phone");
  assert.equal(e.status, "brief_written");
  assert.equal(e.history.at(-1).note, "regressed again after " + mid.tag);
  assert.equal(e.fix_commit, undefined);
  assert.equal(e.first_seen, NOW.toISOString());
});

test("a quiet window that started before the release does not verify the fix, however late triage runs", () => {
  const ctx = setup();
  run(ctx, fakeSteps());
  markFinding({ ledger: ctx.ledger, id: "voice-run-failed-phone", status: "fixed", commit: "abc1234" });
  const mid = { tag: "live-20261214-abc1234", at: "2026-12-14T00:00:00Z" };
  // No findings at all; the report's window (Dec 11 to 18) started before the Dec 14 release.
  // Triage runs on Dec 30, long after the release.
  const r = run(ctx, fakeSteps({ findings: [], window: WINDOW }), { releaseOf: () => mid, now: new Date("2026-12-30T00:00:00Z") });
  assert.equal(readLedger(ctx.ledger).get("voice-run-failed-phone").status, "released");
  assert.deepEqual(r.verified, []);
  // The next report's window starts after the release: verified.
  run(ctx, fakeSteps({ findings: [], window: { from: "2026-12-15T00:00:00Z", to: "2026-12-22T00:00:00Z" } }), { releaseOf: () => mid });
  assert.equal(readLedger(ctx.ledger).get("voice-run-failed-phone").status, "verified_in_field");
});

test("a fix whose release covers the whole window but still regresses is reopened", () => {
  const ctx = setup();
  run(ctx, fakeSteps());
  markFinding({ ledger: ctx.ledger, id: "voice-run-failed-phone", status: "fixed", commit: "abc1234" });
  const r = run(ctx, fakeSteps(), { releaseOf: () => ({ tag: "live-20261201-abc1234", at: "2026-12-01T00:00:00Z" }) });
  assert.equal(r.code, EXIT.new_findings);
  assert.equal(r.briefs[0].why, "reopened");
});

test("a loop:fix outcome is recorded, moves the status, and survives later runs", () => {
  const ctx = setup();
  run(ctx, fakeSteps());
  assert.throws(() => recordFixRun({ ledger: ctx.ledger, id: "nope", run: { verdict: "keep" } }), /No ledger entry/);
  assert.throws(() => recordFixRun({ ledger: ctx.ledger, id: "voice-run-failed-phone", run: { verdict: "maybe" } }), /verdict/);
  recordFixRun({ ledger: ctx.ledger, id: "voice-run-failed-phone", now: NOW, run: { verdict: "revert", step: "compare", head: "abc1234" } });
  let e = readLedger(ctx.ledger).get("voice-run-failed-phone");
  assert.equal(e.status, "reverted");
  assert.deepEqual(e.fix_run, { at: NOW.toISOString(), verdict: "revert", step: "compare", head: "abc1234" });
  run(ctx, fakeSteps(), { now: new Date("2026-12-19T00:00:00Z") });
  e = readLedger(ctx.ledger).get("voice-run-failed-phone");
  assert.equal(e.fix_run.verdict, "revert");
  assert.equal(e.status, "reverted", "triage does not re-brief a finding the fixer is working on");
  assert.equal(e.last_seen, "2026-12-19T00:00:00.000Z");
  const first = run(setup(), fakeSteps());
  assert.ok(first.next.some(n => n === "Or let the loop do it, gated by scores, ending in a PR for owner approval: npm run loop:fix -- voice-run-failed-phone"));
});

test("a loop:fix write that lands while triage runs is kept, and the field window is saved for sync", () => {
  const ctx = setup();
  const other = finding({ id: "cutout-slow-desktop", cohort: { tool: "cutout" } });
  run(ctx, fakeSteps({ findings: [finding(), other] }));
  markFinding({ ledger: ctx.ledger, id: "cutout-slow-desktop", status: "fixed", commit: "abc1234" });
  // releaseOf runs after triage read the ledger: the fixer opens a pull request in between.
  const releaseOf = () => { recordFixRun({ ledger: ctx.ledger, id: "voice-run-failed-phone", now: NOW, run: { verdict: "keep", pr: 31 } }); return null; };
  const later = new Date("2026-12-19T00:00:00Z");
  run(ctx, fakeSteps({ findings: [finding({ severity: "high" })] }), { now: later, releaseOf });
  const e = readLedger(ctx.ledger).get("voice-run-failed-phone");
  assert.equal(e.status, "fix_pr_open");
  assert.equal(e.pr, 31);
  assert.equal(e.last_seen, later.toISOString(), "triage still records the sighting");
  const w = JSON.parse(readFileSync(join(ctx.dir, "home", "field-window.json"), "utf8"));
  assert.deepEqual(w.window, { from: WINDOW.from.replace("Z", ".000Z"), to: WINDOW.to.replace("Z", ".000Z") });
  assert.deepEqual(w.regressed, ["voice-run-failed-phone"]);
});

test("wont_fix findings are tracked but never re-briefed", () => {
  const ctx = setup();
  run(ctx, fakeSteps());
  markFinding({ ledger: ctx.ledger, id: "voice-run-failed-phone", status: "wont_fix" });
  const r = run(ctx, fakeSteps(), { now: new Date("2026-12-20T00:00:00Z") });
  assert.equal(r.code, EXIT.clean);
  const e = readLedger(ctx.ledger).get("voice-run-failed-phone");
  assert.equal(e.status, "wont_fix");
  assert.equal(e.last_seen, "2026-12-20T00:00:00.000Z");
});

test("ledger path honours TOOLDRAWER_LOOP_HOME and skips corrupt lines", () => {
  assert.equal(ledgerPath({ TOOLDRAWER_LOOP_HOME: "/x/y" }), "/x/y/ledger.jsonl");
  assert.match(ledgerPath({}), /\.local\/share\/tooldrawer-loop\/ledger\.jsonl$/);
  const ctx = setup();
  run(ctx, fakeSteps());
  writeFileSync(ctx.ledger, readFileSync(ctx.ledger, "utf8") + "not json\n" + JSON.stringify({ v: 1, id: "Bad Id", status: "open" }) + "\n");
  assert.deepEqual([...readLedger(ctx.ledger).keys()], ["voice-run-failed-phone"]);
});

test("guides follow the cohort", () => {
  const paths = f => guidesFor(f).map(g => g[0]);
  assert.ok(paths(finding()).includes("docs/local-runtime-plan.md"));
  assert.ok(!paths(finding({ cohort: { surface: "cli" } })).includes("docs/app-design.md"));
  assert.ok(paths(finding({ cohort: { surface: "cli" } })).includes("docs/agent-cli.md"));
  assert.doesNotThrow(() => renderBrief(finding({ current: null, baseline: null, lower: null, upper: null, repro: undefined })));
  assert.equal(demoFindings(NOW).length, 3);
});

test("--record adds findings from another source, then --mark works on them", () => {
  const ctx = setup();
  const f = finding({ id: "diag.error_rate.browser:firefox", metric: "error_rate", cohort: { browser: "firefox" },
    current: 1, baseline: null, lower: null, upper: null, n: 4, severity: "low", direction: "new", repro: { url_path: "/voice" } });
  assert.throws(() => recordFindings({ ledger: ctx.ledger, findings: [] }), /list of findings/);
  assert.throws(() => recordFindings({ ledger: ctx.ledger, findings: [{ ...f, cohort: { text: "free" } }] }), /unknown dimension/);
  assert.equal(existsSync(ctx.ledger), false, "an invalid finding writes nothing");
  const [r] = recordFindings({ ledger: ctx.ledger, findings: { findings: [f] }, now: NOW });
  assert.deepEqual([r.id, r.status, r.first_seen, r.cohort], [f.id, "open", NOW.toISOString(), { browser: "firefox" }]);
  markFinding({ ledger: ctx.ledger, id: f.id, status: "fixed", commit: "abc1234" });
  // Recording it again keeps its status and first sighting.
  const later = new Date(NOW.getTime() + 86400000);
  const [again] = recordFindings({ ledger: ctx.ledger, findings: [f], now: later });
  assert.deepEqual([again.status, again.fix_commit, again.first_seen, again.last_seen],
    ["merged", "abc1234", NOW.toISOString(), later.toISOString()]);
  // The CLI writes to $TOOLDRAWER_LOOP_HOME only.
  const script = fileURLToPath(new URL("../scripts/loop/triage.mjs", import.meta.url));
  const file = join(ctx.dir, "findings.json");
  writeFileSync(file, JSON.stringify({ findings: [finding()] }));
  const env = { ...process.env, TOOLDRAWER_LOOP_HOME: join(ctx.dir, "cli-home") };
  const cli = spawnSync(process.execPath, [script, "--record", file], { encoding: "utf8", env });
  assert.equal(cli.status, 0, cli.stderr);
  assert.match(cli.stdout, /voice-run-failed-phone: open/);
  assert.equal(readLedger(join(ctx.dir, "cli-home", "ledger.jsonl")).get("voice-run-failed-phone").status, "open");
});

test("--demo runs end to end on synthetic data in a scratch folder", () => {
  const cwd = mkdtempSync(join(tmpdir(), "triage-demo-"));
  after(() => rmSync(cwd, { recursive: true, force: true }));
  const script = fileURLToPath(new URL("../scripts/loop/triage.mjs", import.meta.url));
  const env = { ...process.env, TOOLDRAWER_LOOP_HOME: join(cwd, "never-used") };
  const r = spawnSync(process.execPath, [script, "--demo", "--json"], { cwd, encoding: "utf8", env });
  assert.equal(r.status, EXIT.new_findings, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.source, "synthetic");
  assert.equal(out.briefs.length, 1);
  assert.ok(existsSync(join(cwd, "dist/loop/demo/briefs/voice-run-failed-webgpu-iphone.md")));
  assert.ok(existsSync(join(cwd, "dist/loop/demo/ledger.jsonl")));
  assert.ok(!existsSync(join(cwd, "never-used")));
  const exportRows = JSON.parse(readFileSync(join(cwd, "dist/loop/demo/telemetry/agent-current.json"), "utf8"));
  assert.ok(exportRows.some(e => e.properties.action === "failed"));
  // Demo starts fresh each run, so it always shows the full path.
  assert.equal(spawnSync(process.execPath, [script, "--demo"], { cwd, encoding: "utf8", env }).status, EXIT.new_findings);
  assert.equal(readdirSync(join(cwd, "dist/loop/demo/briefs")).length, 1);
  const bad = spawnSync(process.execPath, [script, "--nope"], { cwd, encoding: "utf8" });
  assert.equal(bad.status, EXIT.broken);
  assert.match(bad.stderr, /Usage/);
});

test("--exports, --out and --release-repo run the real steps on given exports, folders and tags", () => {
  const dir = mkdtempSync(join(tmpdir(), "triage-cli-"));
  after(() => rmSync(dir, { recursive: true, force: true }));
  const script = fileURLToPath(new URL("../scripts/loop/triage.mjs", import.meta.url));
  const root = fileURLToPath(new URL("..", import.meta.url));
  const env = { ...process.env, TOOLDRAWER_LOOP_HOME: join(dir, "home") };
  const cli = args => spawnSync(process.execPath, [script, ...args], { cwd: root, encoding: "utf8", env });

  // Missing exports: broken, and nothing written to the given --out.
  let r = cli(["--exports", join(dir, "none"), "--out", join(dir, "loop"), "--json"]);
  assert.equal(r.status, EXIT.broken, r.stderr);
  assert.match(JSON.parse(r.stdout).next[0], /No export at/);
  assert.equal(cli(["--exports"]).status, EXIT.broken);
  assert.match(cli(["--out", "--json"]).stderr, /--out needs a folder/);

  // Empty exports: the real find step runs, finds nothing and writes findings under --out.
  const exp = join(dir, "exports");
  mkdirSync(exp);
  for (const ds of ["agent-current", "agent-baseline"]) writeFileSync(join(exp, ds + ".json"), "[]");
  r = cli(["--exports", exp, "--out", join(dir, "loop"), "--json"]);
  assert.equal(r.status, EXIT.clean, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout).steps.slice(0, 2).map(s => s.state), ["skipped", "skipped"]);
  assert.ok(existsSync(join(dir, "loop", "findings.json")));

  // --release-repo: releases come from that repo's live-* tags.
  const repo = join(dir, "repo");
  mkdirSync(repo);
  const g = (...a) => spawnSync("git", a, { cwd: repo, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@example.com",
    GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@example.com", GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z", GIT_AUTHOR_DATE: "2026-01-01T00:00:00Z" } }).stdout.trim();
  g("init", "-q"); g("commit", "-q", "--allow-empty", "--no-gpg-sign", "-m", "fix");
  const sha = g("rev-parse", "HEAD");
  g("tag", "live-test-1");
  mkdirSync(join(dir, "home"), { recursive: true });
  writeFileSync(join(dir, "home", "ledger.jsonl"), JSON.stringify({ v: 1, id: "voice-run-failed-phone", status: "fixed_pending_release",
    metric: "failed_rate", cohort: { tool: "voice" }, severity: "high", fix_commit: sha }) + "\n");
  r = cli(["--exports", exp, "--out", join(dir, "loop"), "--release-repo", repo, "--json"]);
  assert.equal(r.status, EXIT.clean, r.stderr);
  const e = readLedger(join(dir, "home", "ledger.jsonl")).get("voice-run-failed-phone");
  assert.equal(e.status, "verified_in_field");
  assert.equal(e.release, "live-test-1");
});

test("a brief keeps the repro plan's runnable QA commands and drops shell tricks", async () => {
  const { sanitizePlan, renderBrief } = await import("../scripts/loop/triage.mjs");
  const good = "QA_PORT={port} npm run qa -- tests/qa/a.spec.mjs:7 --grep '^ *a\\.spec\\.mjs @voice works( @\\S+)*$'";
  const { plan } = sanitizePlan({ status: "partial", local: [
    { title: "@voice works", covers: ["tool"], missing: ["host_app"], command: good },
    { title: "evil", command: "npm run qa -- $(curl example.com)" },
    { title: "evil2", command: "rm -rf / && npm run qa" },
  ], manual: [{ needs: "signed-in-host", why: "simulated hosts do not prove the signed-in client", command: "npm run verify:connectors -- claude iphone" }] });
  assert.equal(plan.local[0].command, good);
  assert.equal(plan.local[1].command, undefined);
  assert.equal(plan.local[2].command, undefined);
  const brief = renderBrief({ v: 1, id: "x-1", metric: "failed_rate", cohort: { tool: "voice" }, current: 0.3, baseline: 0.03,
    lower: 0.2, upper: null, n: 100, severity: "high", direction: "regressed", window: { from: "2026-12-11T00:00:00Z", to: "2026-12-18T00:00:00Z" } }, { plan: { plan } });
  assert.ok(brief.includes(good));
  assert.ok(brief.includes("npm run verify:connectors -- claude iphone"));
  assert.ok(!brief.includes("curl"));
});

// Edge sources: fake pulls that exit like telemetry:pull (0 pulled, 1 failed, 2 no credential) and
// fake readers that write their findings file.
const gone = () => sentryFinding({ direction: "gone", window: WINDOW, current: 0, baseline: 10, n: 0, lower: -15, upper: -3, severity: "low" });
const EDGE_WINDOW = { from: "2026-12-17T00:00:00Z", to: "2026-12-18T00:00:00Z" };
const sentryFinding = (over = {}) => ({ v: 1, id: "sentry-issue-101", source: "sentry", metric: "sentry.new_issue_events_per_day",
  cohort: { tool: "voice", err_code: "gpu_lost", release: "abc1234" }, current: 40, baseline: 0, lower: 23, upper: 59, n: 40,
  severity: "high", direction: "regressed", window: EDGE_WINDOW, repro: { url_path: "/voice" }, ...over });
const edgeFinding = (over = {}) => ({ v: 1, id: "mcp.tools_call.error_rate-0123456789ab", source: "edge", metric: "mcp.tools_call.error_rate",
  cohort: { surface: "mcp", tool: "transcribe", client: "claude" }, current: 0.2, baseline: 0.01, lower: 0.1, upper: 0.3, n: 200,
  severity: "high", direction: "regressed", window: EDGE_WINDOW, repro: { host_app: "claude" }, ...over });

function edgeSteps({ posthog = 0, sentry = 0, cloudflare = 0, findings = {}, readers = true } = {}) {
  const base = fakeSteps({ available: { pullDataset: ds => ["sentry-issues", "cf-mcp"].includes(ds) } });
  const status = { "agent-current": posthog, "agent-baseline": posthog, "sentry-issues": sentry, "cf-mcp": cloudflare };
  const pull = base.pull;
  return {
    ...base,
    available: { ...base.available, read: () => readers },
    pull: (ds, out, extra) => {
      if (status[ds] === 2) { base.calls.push(["pull", ds]); return { status: 2, stderr: `telemetry:pull ${ds} failed: token not set: export X or add the Keychain item y` }; }
      if (status[ds] === 1) { base.calls.push(["pull", ds]); return { status: 1, stderr: "Sentry events 500" }; }
      if (ds in { "sentry-issues": 1, "cf-mcp": 1 }) { base.calls.push(["pull", ds]); writeFileSync(out, JSON.stringify({ columns: ["period"], results: [["current"]] })); return { status: 0 }; }
      return pull(ds, out, extra);
    },
    read: (source, file, out) => {
      base.calls.push(["read", source]);
      writeFileSync(out, JSON.stringify({ findings: findings[source] ?? [] }));
      return { status: 0 };
    },
  };
}

test("triage pulls every source with a credential and briefs Sentry and MCP regressions", () => {
  const ctx = setup();
  const steps = edgeSteps({ findings: { sentry: [sentryFinding()], cloudflare: [edgeFinding()] } });
  const r = run(ctx, steps);
  assert.equal(r.code, EXIT.new_findings);
  assert.deepEqual(steps.calls.filter(c => c[0] === "pull").map(c => c[1]), ["agent-current", "agent-baseline", "sentry-issues", "cf-mcp"]);
  assert.deepEqual(r.briefs.map(b => b.id).sort(), ["mcp.tools_call.error_rate-0123456789ab", "sentry-issue-101", "voice-run-failed-phone"]);
  const merged = JSON.parse(readFileSync(join(ctx.out, "findings.json"), "utf8")).findings;
  assert.equal(merged.length, 3);
  const brief = readFileSync(join(ctx.out, "briefs", "sentry-issue-101.md"), "utf8");
  assert.match(brief, /Source: Sentry error events in production, issue `101`/);
  assert.match(readFileSync(join(ctx.out, "briefs", "mcp.tools_call.error_rate-0123456789ab.md"), "utf8"), /Cloudflare Analytics Engine/);
  assert.equal(readLedger(ctx.ledger).get("sentry-issue-101").source, "sentry");
});

test("a missing token skips that source with its reason, and the others still brief", () => {
  const ctx = setup();
  const steps = edgeSteps({ posthog: 2, cloudflare: 2, findings: { sentry: [sentryFinding()] } });
  const r = run(ctx, steps);
  assert.equal(r.code, EXIT.new_findings);
  assert.deepEqual(r.skipped, ["posthog", "cloudflare"]);
  const skippedSteps = r.steps.filter(s => s.state === "skipped").map(s => s.step);
  assert.deepEqual(skippedSteps, ["pull:agent-current", "pull:cf-mcp"]);
  assert.ok(r.steps.every(s => s.state !== "skipped" || /credential not set/.test(s.detail)));
  assert.ok(!steps.calls.some(c => c[0] === "find"), "no PostHog report without its export");
  assert.deepEqual(r.briefs.map(b => b.id), ["sentry-issue-101"]);
  assert.match(r.next.at(-1), /Skipped for lack of a credential: posthog, cloudflare/);

  const none = run(setup(), edgeSteps({ posthog: 2, sentry: 2, cloudflare: 2 }));
  assert.equal(none.code, EXIT.broken);
  assert.match(none.next[0], /No source had a credential/);
});

test("a failed PostHog pull is named and exits 2, while Sentry and Cloudflare still brief", () => {
  const ctx = setup();
  const r = run(ctx, edgeSteps({ posthog: 1, findings: { sentry: [sentryFinding()], cloudflare: [edgeFinding()] } }));
  assert.equal(r.code, EXIT.broken);
  assert.deepEqual(r.failed, ["agent-current"]);
  assert.deepEqual(r.briefs.map(b => b.id).sort(), ["mcp.tools_call.error_rate-0123456789ab", "sentry-issue-101"]);
  assert.ok(r.next.some(n => /The agent-current source failed this run/.test(n)));

  // With nothing read there is nothing to judge, so the ledger stays as it was.
  const none = setup(), nothing = run(none, edgeSteps({ posthog: 1, sentry: 1, cloudflare: 2 }));
  assert.equal(nothing.code, EXIT.broken);
  assert.match(nothing.next[0], /No source could be read\. Failed: agent-current, sentry-issues\./);
  assert.equal(readLedger(none.ledger).size, 0);
});

test("a failed edge source is named and exits 2, while other sources still brief", () => {
  const ctx = setup();
  const r = run(ctx, edgeSteps({ sentry: 1, findings: { cloudflare: [edgeFinding()] } }));
  assert.equal(r.code, EXIT.broken);
  assert.deepEqual(r.failed, ["sentry-issues"]);
  assert.equal(r.briefs.length, 2);
  assert.ok(r.next.some(n => /The sentry-issues source failed this run/.test(n)));

  const bad = run(setup(), edgeSteps({ findings: { sentry: [sentryFinding({ cohort: { title: "free text" } })] } }));
  assert.equal(bad.code, EXIT.broken);
  assert.match(bad.steps.find(s => s.step === "find:sentry").detail, /failed validateFinding/);
  assert.ok(!bad.briefs.some(b => b.id === "sentry-issue-101"));

  const noReader = run(setup(), edgeSteps({ readers: false }));
  assert.equal(noReader.steps.find(s => s.step === "find:sentry").state, "unavailable");
});

test("a fixed finding is not verified in a run where its source was skipped", () => {
  const ctx = setup();
  run(ctx, edgeSteps({ findings: { sentry: [sentryFinding()] } }));
  markFinding({ ledger: ctx.ledger, id: "sentry-issue-101", status: "fixed", commit: "abc1234" });
  const releaseOf = () => ({ tag: "live-2026-12-01", at: "2026-12-01T00:00:00Z" });
  const skipped = run(ctx, edgeSteps({ sentry: 2 }), { releaseOf });
  assert.equal(readLedger(ctx.ledger).get("sentry-issue-101").status, "released", "released, but not verified");
  assert.ok(skipped.next.some(n => /Could not check sentry-issue-101: its source \(sentry\) did not run/.test(n)));
  run(ctx, edgeSteps({ findings: { sentry: [gone()] } }), { releaseOf });
  assert.equal(readLedger(ctx.ledger).get("sentry-issue-101").status, "verified_in_field");
});

// Causes: the diagnostics screen names a fault; its brief and the briefs it explains say which.
const faultFinding = finding({ id: "diag.fault.model_download_failed", fault: "model_download_failed", source: "diagnostics",
  metric: "fault.model_download_failed", cohort: { platform: "ios", stage: "model_fetch", err_code: "fetch_failed" }, repro: undefined });
const iosLoads = finding({ id: "diag.model_load_failure_rate.platform:ios", metric: "model_load_failure_rate", cohort: { platform: "ios" }, repro: undefined });
const reported = [{ fault: "model_download_failed", stage: "model_fetch", cohort: { platform: "ios" }, sources: ["posthog", "sentry"],
  evidence: [{ source: "posthog", id: "diag.fault.model_download_failed", metric: "fault.model_download_failed" }], err_code: "fetch_failed" }];

test("briefs name the fault, cohort and stage the diagnostics screen traced", () => {
  const ctx = setup();
  const steps = fakeSteps({ findings: [faultFinding, iosLoads, finding()] });
  const find = steps.find;
  steps.find = (cur, base, out) => {
    const r = find(cur, base, out);
    writeFileSync(out, JSON.stringify({ ...JSON.parse(readFileSync(out, "utf8")), causes: reported }));
    return r;
  };
  const r = run(ctx, steps);
  assert.equal(r.code, EXIT.new_findings);
  const brief = id => readFileSync(r.briefs.find(b => b.id === id).path, "utf8");
  for (const id of [faultFinding.id, iosLoads.id]) {
    const text = brief(id);
    assert.match(text, /Likely cause: fault `model_download_failed` at stage `model_fetch`/);
    assert.match(text, /## Likely cause[\s\S]*- Fault `model_download_failed` at stage `model_fetch`, cohort platform `ios`, error code `fetch_failed` \(seen in posthog and sentry\)\. Inject it with `npm run faults -- --only model_download_failed`/);
  }
  // A finding on another cohort gets no borrowed cause.
  assert.doesNotMatch(brief("voice-run-failed-phone"), /Likely cause/);
  assert.equal(readLedger(ctx.ledger).get(faultFinding.id).fault, "model_download_failed");
});

test("causesFor joins the report's causes with the edge findings' own and keeps labels only", () => {
  const sentry = finding({ id: "sentry-issue-101", source: "sentry", metric: "sentry.issue_events_per_day",
    cohort: { tool: "voice", stage: "model_fetch", err_code: "fetch_failed", browser: "safari" }, repro: undefined });
  const map = causesFor([faultFinding, sentry, finding()], reported);
  const own = map.get(faultFinding.id)[0];
  assert.deepEqual([own.fault, own.stage, own.cohort], ["model_download_failed", "model_fetch", { platform: "ios" }]);
  assert.deepEqual(own.sources.sort(), ["posthog", "sentry"]);
  assert.ok(own.evidence.includes("sentry-issue-101"), "the Sentry finding is evidence for the same fault");
  assert.equal(map.get("sentry-issue-101")[0].fault, "model_download_failed");
  assert.equal(map.has("voice-run-failed-phone"), false);
  // A fault finding with no reported cause still names itself.
  const alone = causesFor([faultFinding]).get(faultFinding.id)[0];
  assert.deepEqual([alone.fault, alone.stage, alone.err_code], ["model_download_failed", "model_fetch", "fetch_failed"]);
  assert.doesNotMatch(JSON.stringify([...map.values()]), /[A-Z ]{2,}|https?:/);
});

// Facts for loop:ledger sync with no network: the field window triage just saved, nothing else.
const syncFacts = ledger => ({ fetchTags: () => true, pr: () => { throw Error("no PRs here"); }, release: () => null, resolve: () => null,
  parent: () => null, isAncestor: () => false, onDev: () => false, scoreCommits: () => [], scores: async () => [],
  fieldWindow: () => JSON.parse(readFileSync(fieldWindowPath(ledger), "utf8")) });

test("a fixed finding that is still reported as new or persistent is not verified, even after its release", async () => {
  for (const direction of ["new", "persistent"]) {
    const ctx = setup();
    run(ctx, edgeSteps({ findings: { sentry: [sentryFinding()] } }));
    markFinding({ ledger: ctx.ledger, id: "sentry-issue-101", status: "fixed", commit: "abc1234" });
    const released = () => ({ tag: "live-2026-12-01", at: "2026-12-01T00:00:00Z" });
    // Sentry reports an issue that keeps firing at the same rate as new, never regressed.
    const firing = sentryFinding({ direction, severity: "low", baseline: null, lower: null, upper: null, current: 4, n: 4 });

    // Not released yet: waiting, and the next step says it is still reported.
    let r = run(ctx, edgeSteps({ findings: { sentry: [firing] } }));
    assert.equal(readLedger(ctx.ledger).get("sentry-issue-101").status, "merged", direction);
    assert.ok(r.next.some(n => n.includes(`sentry-issue-101 is still reported (${direction})`) && n.includes("abc1234")), direction);

    // Released before the window: the issue is still there, so the fix is not verified.
    r = run(ctx, edgeSteps({ findings: { sentry: [firing] } }), { releaseOf: released });
    const e = readLedger(ctx.ledger).get("sentry-issue-101");
    assert.equal(e.status, "released", direction, "the release is a Git fact; only the verdict waits");
    assert.equal(e.release, "live-2026-12-01");
    assert.deepEqual(r.verified, [], direction);
    assert.equal(r.code, EXIT.clean, direction);
    assert.ok(r.next.some(n => /still reported .* after live-2026-12-01, so it is not verified/.test(n)), direction);

    // The window saved for sync says so too, so loop:ledger sync does not verify it either.
    const w = JSON.parse(readFileSync(join(ctx.dir, "home", "field-window.json"), "utf8"));
    assert.equal(w.v, 3);
    assert.ok(!w.regressed.includes("sentry-issue-101") && w.still.includes("sentry-issue-101"), direction);
    const synced = await syncLedger({ ledger: ctx.ledger, now: NOW, facts: syncFacts(ctx.ledger) });
    assert.deepEqual(synced.moves, [], direction);
    assert.match(synced.notes.join("\n"), /sentry-issue-101: still reported after live-2026-12-01, so it is not verified/, direction);

    // Gone from the next window: now it verifies.
    r = run(ctx, edgeSteps({ findings: { sentry: [gone()] } }), { releaseOf: released });
    assert.equal(readLedger(ctx.ledger).get("sentry-issue-101").status, "verified_in_field", direction);
  }
  // A label alone cannot turn a recurring issue into a verified fix.
  const ctx = setup();
  run(ctx, edgeSteps({ findings: { sentry: [sentryFinding()] } }));
  markFinding({ ledger: ctx.ledger, id: "sentry-issue-101", status: "fixed", commit: "abc1234" });
  run(ctx, edgeSteps({ findings: { sentry: [sentryFinding({ direction: "improved", severity: "low" })] } }),
    { releaseOf: () => ({ tag: "live-2026-12-01", at: "2026-12-01T00:00:00Z" }) });
  assert.equal(readLedger(ctx.ledger).get("sentry-issue-101").status, "released");
});

test("a fresh checkout builds the UI before the repro step lists QA flows", () => {
  // Missing build: build:ui runs once, then repro, and triage goes on to brief.
  let built = false;
  const ctx = setup();
  const steps = fakeSteps({ available: { repro: () => true, uiBuilt: () => built } });
  steps.buildUi = () => { steps.calls.push(["build:ui"]); built = true; return { status: 0 }; };
  const r = run(ctx, steps);
  assert.equal(r.code, EXIT.new_findings);
  assert.deepEqual(steps.calls.filter(c => c[0] !== "pull").map(c => c[0]), ["find", "build:ui", "repro"]);
  assert.deepEqual(r.steps.find(s => s.step === "build:ui"), { step: "build:ui", state: "ok", detail: "src/worker/html.generated.js was missing" });
  // Already built: no build step.
  const again = run(ctx, steps);
  assert.equal(again.steps.filter(s => s.step === "build:ui").length, 0);
  assert.equal(steps.calls.filter(c => c[0] === "build:ui").length, 1);
  // A failed build stops before repro with exit 2 and writes nothing to the ledger.
  const fresh = setup();
  const failing = fakeSteps({ available: { repro: () => true, uiBuilt: () => false } });
  failing.buildUi = () => ({ status: 1, stderr: "bun: command not found" });
  const broke = run(fresh, failing);
  assert.equal(broke.code, EXIT.broken);
  assert.equal(broke.steps.find(s => s.step === "build:ui").state, "failed");
  assert.ok(!failing.calls.some(c => c[0] === "repro"));
  assert.match(broke.next[0], /npm run build:ui failed, and the repro step needs it/);
  assert.ok(!existsSync(fresh.ledger));
  // Nothing to reproduce: no build either.
  const quiet = fakeSteps({ findings: [], available: { repro: () => true, uiBuilt: () => false } });
  quiet.buildUi = () => { throw Error("should not build"); };
  assert.equal(run(setup(), quiet).code, EXIT.clean);
});

test("the default runner builds the UI only when its output is missing", async () => {
  const { defaultRunner, UI_BUILD } = await import("../scripts/loop/triage.mjs");
  const dir = mkdtempSync(join(tmpdir(), "triage-ui-"));
  after(() => rmSync(dir, { recursive: true, force: true }));
  const r = defaultRunner({ cwd: dir });
  assert.equal(r.available.uiBuilt(), false);
  mkdirSync(join(dir, "src", "worker"), { recursive: true });
  writeFileSync(join(dir, UI_BUILD), "export {};\n");
  assert.equal(r.available.uiBuilt(), true);
  assert.equal(typeof r.buildUi, "function");
});

test("a repro step that cannot list the QA flows says to build the UI first", () => {
  const ctx = setup();
  const steps = fakeSteps({ available: { repro: () => true } });
  steps.repro = () => ({ status: 1, stderr: "Playwright could not list the QA specs: Error: Cannot find module 'src/worker/html.generated.js' (run npm run build:ui first)" });
  const r = run(ctx, steps);
  assert.equal(r.code, EXIT.broken);
  assert.equal(r.steps.find(s => s.step === "repro").state, "failed");
  assert.deepEqual(r.next, ["repro.mjs failed. Run npm run build:ui, then rerun loop:triage."]);
  assert.ok(!existsSync(ctx.ledger));
});

test("an audit fault keeps its stage and QA run without opening a field finding", () => {
  const ctx = setup();
  const qaRuns = ["abc123def4"];
  const result = run(ctx, fakeSteps({ findings: [faultFinding] }), { audit: { qaRuns } });
  assert.equal(result.code, EXIT.new_findings);
  const id = "audit-" + faultFinding.id;
  const brief = readFileSync(result.briefs.find(b => b.id === id).path, "utf8");
  assert.match(brief, /Cohort: audit.*abc123def4/);
  assert.match(brief, /Likely cause: fault `model_download_failed` at stage `model_fetch`/);
  const ledger = readLedger(ctx.ledger);
  assert.equal(ledger.get(id).fault, faultFinding.fault);
  assert.equal(ledger.has(faultFinding.id), false);
  assert.equal(existsSync(fieldWindowPath(ctx.ledger)), false);
});

test("filtered Sentry recurrences and sparse windows cannot verify through triage or sync", async () => {
  const { sentryFindings } = await import("../scripts/analytics/sentry-issues.mjs");
  for (const [current, baseline, days, expected] of [[1, 0, 7, false], [3, 3, 7, false], [1, 100, 7, false],
    [0, 0, 7, false], [0, 3, 7, false], [0, 100, 1, false], [0, 100, 7, true]]) {
    const ctx = setup(), id = "sentry-issue-101";
    run(ctx, edgeSteps({ findings: { sentry: [sentryFinding()] } }));
    markFinding({ ledger: ctx.ledger, id, status: "fixed", commit: "abc1234" });
    const window = { ...(days === 7 ? WINDOW : EDGE_WINDOW), baseline_from: "2026-12-04T00:00:00Z",
      baseline_to: days === 7 ? WINDOW.from : EDGE_WINDOW.from };
    const rows = [{ issue_id: "101", period: "current", events: current }, { issue_id: "101", period: "baseline", events: baseline },
      { issue_id: "202", period: "current", events: 2 }].filter(r => r.events);
    const { findings } = sentryFindings({ window, days, baseline_days: 7, rows });
    const r = run(ctx, edgeSteps({ findings: { sentry: findings } }), {
      releaseOf: () => ({ tag: "live-2026-12-01", at: "2026-12-01T00:00:00Z" }) });
    assert.equal(readLedger(ctx.ledger).get(id).status, expected ? "verified_in_field" : "released");
    if (!expected) {
      assert.match(r.next.join(" "), /Insufficient evidence/);
      const synced = await syncLedger({ ledger: ctx.ledger, now: NOW, facts: syncFacts(ctx.ledger) });
      assert.deepEqual(synced.moves, []);
      assert.match(synced.notes.join(" "), /insufficient evidence/);
    }
  }
});

test("diagnostics require a complete pair and measured improvement for the same cohort", async () => {
  for (const mode of ["missing", "empty", "partial", "stale", "different", "improved"]) {
    const ctx = setup(), id = "diag.error_rate.browser:firefox";
    const initial = finding({ id, metric: "error_rate", cohort: { browser: "firefox" } });
    // Older diagnostic rate findings carried the id without a source label.
    run(ctx, fakeSteps({ findings: [initial] }));
    markFinding({ ledger: ctx.ledger, id, status: "fixed", commit: "abc1234" });
    const better = { ...initial, source: "diagnostics", direction: "improved", current: 0, baseline: 0.2, lower: -0.3, upper: -0.1 };
    if (mode === "different") { better.id = "diag.error_rate.browser:safari"; better.cohort = { browser: "safari" }; }
    const steps = fakeSteps({ available: { pullDataset: ds => mode !== "missing" && ds.startsWith("diagnostics-") },
      findings: mode === "empty" ? [] : [better], window: WINDOW });
    const pull = steps.pull;
    steps.pull = (ds, out) => {
      if (ds.startsWith("diagnostics-")) writeFileSync(out.replace(/\.json$/, ".meta.json"), JSON.stringify({
        dataset: ds, complete: mode !== "partial", fetched_at: mode === "stale" ? "2026-12-17T00:00:00Z" : WINDOW.to,
        window: { days: 7, offset_days: ds.endsWith("baseline") ? 7 : 0 } }));
      return pull(ds, out);
    };
    const r = run(ctx, steps, { releaseOf: () => ({ tag: "live-2026-12-01", at: "2026-12-01T00:00:00Z" }) });
    assert.equal(readLedger(ctx.ledger).get(id).status, mode === "improved" ? "verified_in_field" : "released", mode);
    if (mode === "improved") {
      const saved = syncFacts(ctx.ledger).fieldWindow();
      assert.deepEqual(saved.improved, [id]);
      continue;
    }
    assert.match(r.next.join(" "), /Insufficient evidence/);
    const facts = syncFacts(ctx.ledger);
    const saved = facts.fieldWindow();
    for (const window of [saved, { ...saved, v: 2, improved: [id] }]) {
      const synced = await syncLedger({ ledger: ctx.ledger, now: NOW, facts: { ...facts, fieldWindow: () => window } });
      assert.deepEqual(synced.moves, []);
      assert.match(synced.notes.join(" "), /insufficient evidence/);
    }
  }
});

test("sync can credit measured improvement after the release tag becomes available", async () => {
  const ctx = setup(), id = "sentry-issue-101";
  run(ctx, edgeSteps({ findings: { sentry: [sentryFinding()] } }));
  markFinding({ ledger: ctx.ledger, id, status: "fixed", commit: "abc1234" });
  run(ctx, edgeSteps({ findings: { sentry: [gone()] } }));
  assert.equal(readLedger(ctx.ledger).get(id).status, "merged");
  await syncLedger({ ledger: ctx.ledger, now: NOW, facts: { ...syncFacts(ctx.ledger),
    release: () => ({ tag: "live-2026-12-01", at: "2026-12-01T00:00:00Z" }) } });
  assert.equal(readLedger(ctx.ledger).get(id).status, "verified_in_field");
});
