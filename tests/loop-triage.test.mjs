import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { runTriage, readLedger, markFinding, ledgerPath, plansById, renderBrief, guidesFor, demoFindings, EXIT } from "../scripts/loop/triage.mjs";

const NOW = new Date("2026-12-18T00:00:00Z");
const WINDOW = { from: "2026-12-11T00:00:00Z", to: "2026-12-18T00:00:00Z" };
const finding = (over = {}) => ({ v: 1, id: "voice-run-failed-phone", metric: "run_failed_rate",
  cohort: { tool: "voice", backend: "webgpu", device_class: "phone" }, current: 0.2, baseline: 0.05, lower: 0.12, upper: 0.3,
  n: 140, severity: "high", direction: "regressed", window: WINDOW, repro: { qa_flow: "voice-quick", url_path: "/voice" }, ...over });

// Injected step runners: record calls, write the files the real commands would write.
function fakeSteps({ findings = [finding()], available = {}, fail = {}, reproOut, rows = [] } = {}) {
  const calls = [];
  return {
    calls,
    available: { pull: () => true, pullDataset: () => false, find: () => true, repro: () => false, score: () => true, ...available },
    pull: (ds, out) => { calls.push(["pull", ds]); if (fail.pull) return { status: 1, stderr: "boom" }; writeFileSync(out, JSON.stringify(rows)); return { status: 0 }; },
    find: (cur, base, out) => {
      calls.push(["find", cur, base]);
      if (fail.find) return { status: 1, stderr: "bad" };
      writeFileSync(out, JSON.stringify({ findings: typeof findings === "function" ? findings() : findings }));
      return { status: 0 };
    },
    repro: file => { calls.push(["repro", file]); return fail.repro ? { status: 1, stderr: "x" } : { status: 0, stdout: JSON.stringify(reproOut ?? []) }; },
  };
}

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "triage-"));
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
  assert.deepEqual(r.steps.filter(s => s.step.startsWith("pull:")).map(s => s.state), ["skipped", "skipped", "skipped", "skipped"]);
  assert.match(r.steps[0].detail, /using existing/);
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
  assert.equal(readLedger(ctx.ledger).get("voice-run-failed-phone").status, "fixed_pending_release");
  assert.match(r.next.join("\n"), /Waiting for a release that contains abc1234/);

  // Released inside the current window: the window mixes old and new code, so keep waiting,
  // and a regression seen in that window does not reopen it.
  const mid = { tag: "live-20261214-abc1234", at: "2026-12-14T00:00:00Z" };
  r = run(ctx, fakeSteps(), { releaseOf: () => mid });
  assert.equal(r.code, EXIT.clean);
  let e = readLedger(ctx.ledger).get("voice-run-failed-phone");
  assert.equal(e.status, "fixed_pending_release");
  assert.equal(e.release, mid.tag);

  // A later window starts after the release and the cohort is quiet: verified.
  const nextWeek = quiet.map(f => ({ ...f, window: { from: "2026-12-15T00:00:00Z", to: "2026-12-22T00:00:00Z" } }));
  r = run(ctx, fakeSteps({ findings: nextWeek }), { releaseOf: () => { throw Error("stored release should be reused"); } });
  e = readLedger(ctx.ledger).get("voice-run-failed-phone");
  assert.equal(e.status, "verified_in_field");
  assert.deepEqual(r.verified, ["voice-run-failed-phone"]);

  // It comes back later: reopened with a new brief that says the fix did not hold.
  const back = [finding({ window: { from: "2026-12-22T00:00:00Z", to: "2026-12-29T00:00:00Z" } })];
  r = run(ctx, fakeSteps({ findings: back }));
  assert.equal(r.code, EXIT.new_findings);
  assert.equal(r.briefs[0].why, "reopened");
  assert.match(readFileSync(r.briefs[0].path, "utf8"), /Reopened: a fix \(abc1234\) shipped in live-20261214-abc1234/);
  e = readLedger(ctx.ledger).get("voice-run-failed-phone");
  assert.equal(e.status, "brief_written");
  assert.equal(e.fix_commit, undefined);
  assert.equal(e.first_seen, NOW.toISOString());
});

test("a fix whose release covers the whole window but still regresses is reopened", () => {
  const ctx = setup();
  run(ctx, fakeSteps());
  markFinding({ ledger: ctx.ledger, id: "voice-run-failed-phone", status: "fixed", commit: "abc1234" });
  const r = run(ctx, fakeSteps(), { releaseOf: () => ({ tag: "live-20261201-abc1234", at: "2026-12-01T00:00:00Z" }) });
  assert.equal(r.code, EXIT.new_findings);
  assert.equal(r.briefs[0].why, "reopened");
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

test("--demo runs end to end on synthetic data in a scratch folder", () => {
  const cwd = mkdtempSync(join(tmpdir(), "triage-demo-"));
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
  const good = "QA_PORT={port} npm run qa -- tests/qa/a.spec.mjs:7 --grep '^ *a\\.spec\\.mjs @caption works( @\\S+)*$'";
  const { plan } = sanitizePlan({ status: "partial", local: [
    { title: "@caption works", covers: ["tool"], missing: ["host_app"], command: good },
    { title: "evil", command: "npm run qa -- $(curl example.com)" },
    { title: "evil2", command: "rm -rf / && npm run qa" },
  ], manual: [{ needs: "signed-in-host", why: "simulated hosts do not prove the signed-in client", command: "npm run verify:connectors -- claude iphone" }] });
  assert.equal(plan.local[0].command, good);
  assert.equal(plan.local[1].command, undefined);
  assert.equal(plan.local[2].command, undefined);
  const brief = renderBrief({ v: 1, id: "x-1", metric: "failed_rate", cohort: { tool: "caption" }, current: 0.3, baseline: 0.03,
    lower: 0.2, upper: null, n: 100, severity: "high", direction: "regressed", window: { from: "2026-12-11T00:00:00Z", to: "2026-12-18T00:00:00Z" } }, { plan: { plan } });
  assert.ok(brief.includes(good));
  assert.ok(brief.includes("npm run verify:connectors -- claude iphone"));
  assert.ok(!brief.includes("curl"));
});
