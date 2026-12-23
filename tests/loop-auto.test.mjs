import { after, test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir, hostname } from "node:os";
import { join } from "node:path";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { EXIT, scriptOf, benchCandidates, compareCandidates, findingCandidates, fixArgs, marginOf, mergeCandidates, optionsFrom, plan, protectFor,
  reapAutoRuns, renderTargetBrief, skipReason, targetCandidates, targetId, writeBriefs, latestScores, offBaseHeads } from "../scripts/loop/auto.mjs";
import { EXIT as FIX_EXIT } from "../scripts/loop/fix.mjs";
import { interruptRun, listRuns, readLock, reapRuns, takeRunLock, writeJson } from "../scripts/loop/runs.mjs";
import { locksDir, pidAlive, tryAcquire } from "../scripts/loop/slots.mjs";
import { readLedger, recordFixRun } from "../scripts/loop/triage.mjs";
import { TARGETS } from "../scripts/loop/targets.mjs";
import { score as makeScore } from "../scripts/loop/contracts.mjs";

const AUTO = fileURLToPath(new URL("../scripts/loop/auto.mjs", import.meta.url));
const FIX = fileURLToPath(new URL("../scripts/loop/fix.mjs", import.meta.url));
const STATUS = fileURLToPath(new URL("../scripts/loop/status.mjs", import.meta.url));
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const DAY = 86400000;
const NOW = new Date("2026-12-18T12:00:00Z");
const rec = (check, tool, metric, value, threshold, extra = {}) => ({ v: 1, check, tool, metric, value, unit: "ratio", better: "higher",
  verdict: "info", commit: "a".repeat(40), dirty: false, source: "local", at: "2026-12-18T10:00:00.000Z", env: { os: "darwin", arch: "arm64", node: "24" },
  ...(threshold && { threshold }), ...extra });
const latestOf = records => new Map(records.map(r => [`${r.check}|${r.tool ?? "-"}|${r.metric}`, r]));
const T = (id, metric, extra = {}) => ({ id, tool: null, kind: "quality", check: "discovery", metric, better: "higher",
  score: "node tests/discovery-bench.mjs --scores", repro: "npm run bench:discovery -- --check", heavy: false, minutes: 1, scope: ["src/worker/"], notes: "n", ...extra });

// ---- Ranking ----

test("margins: failing is negative, unknown is null, both directions", () => {
  assert.equal(marginOf(0.95, { op: ">=", value: 0.9 }).toFixed(4), "0.0556");
  assert.ok(marginOf(0.85, { op: ">=", value: 0.9 }) < 0);
  assert.equal(marginOf(0.04, { op: "<=", value: 0.05 }).toFixed(2), "0.20");
  assert.ok(marginOf(0.06, { op: "<=", value: 0.05 }) < 0);
  assert.equal(marginOf(null, { op: ">=", value: 1 }), null);
  assert.equal(marginOf(0.5, null), null);
});

test("candidates rank failing first, then least headroom, then unmeasured; a target beats the same bench gate", () => {
  const latest = latestOf([
    rec("discovery", null, "top1_rate", 0.98, { op: ">=", value: 0.9 }),
    rec("discovery", null, "holdout_top1_rate", 0.92, { op: ">=", value: 0.9 }),
    rec("bench.add-captions", "add-captions", "transcript_wer.clean", 0.14),
    rec("bench.cutout", "cutout", "iou", 0.99),
  ]);
  const targets = [T("discovery-top1", "top1_rate"), T("holdout", "holdout_top1_rate"),
    T("cutout-iou", "iou", { tool: "cutout", check: "bench.cutout", score: "npm run bench:models -- --run cutout", repro: null })];
  const metrics = { "add-captions": { thresholds: { "add-captions": { "transcript_wer.clean": { op: "<=", value: 0.1 } } } }, cutout: { thresholds: { cutout: { iou: { op: ">=", value: 0.95 } } } },
    transcribe: { thresholds: { transcribe: { "wer.clean": { op: "<=", value: 0.05 } } } } };
  const ranked = mergeCandidates([[], targetCandidates(latest, targets), benchCandidates(latest, metrics)]);
  assert.deepEqual(ranked.map(c => c.id), ["target.bench.add-captions.transcript_wer.clean", "target.holdout", "target.cutout-iou", "target.discovery-top1", "target.bench.transcribe.wer.clean"]);
  const [captions, , cutout] = ranked;
  assert.equal(captions.failing, true);
  assert.equal(captions.better, "lower");
  assert.equal(captions.repro, "npm run bench:models -- --run add-captions");
  // The target had no threshold: it takes the bench gate's. Its evidence is its own score, so it needs no repro.
  assert.deepEqual(cutout.threshold, { op: ">=", value: 0.95 });
  assert.equal(cutout.source, "target");
  assert.equal(cutout.repro, null);
  assert.equal(skipReason(cutout, { openPrs: [], newCommits: () => false, now: NOW }), null);
  // The brief names the bench's measuring stick, from loop:fix's MEASURE_PATHS; the model adapters stay editable.
  assert.ok(cutout.protect.includes("scripts/bench/references/") && cutout.protect.includes("scripts/bench/scores.mjs"));
  assert.ok(!cutout.protect.includes("scripts/bench/models.mjs"));
  assert.equal(ranked.at(-1).margin, null);
  for (const p of ["tests/discovery-bench.mjs", "tests/queries/", "tests/holdout/", "tests/holdout-v3/", "tests/adversarial/"]) assert.ok(protectFor("discovery").includes(p), p);
  // A field finding is failing by definition and sorts by severity.
  assert.equal(captions.margin.toFixed(2), "-0.40");
  assert.ok(compareCandidates({ id: "f", source: "finding", failing: true, margin: -1 }, captions) < 0);
  assert.ok(compareCandidates({ id: "f", source: "finding", failing: true, margin: -0.25 }, captions) > 0);
  assert.equal(targetId("Some Target!"), "target.some-target-");
});

test("skip rules: wont_fix, an open fix pull request, a revert in cooldown without new code, no repro", () => {
  const c = { id: "target.holdout", source: "target", scope: ["src/worker/"], repro: "npm run bench:discovery -- --check" };
  const none = () => false, some = () => true;
  const base = { openPrs: [], newCommits: none, now: NOW, cooldownDays: 7 };
  assert.equal(skipReason(c, { ...base, entry: undefined }), null);
  assert.equal(skipReason(c, { ...base, entry: { status: "wont_fix" } }), "wont_fix");
  assert.equal(skipReason(c, { ...base, entry: { status: "fix_pr_open" } }), "fix pull request open");
  assert.match(skipReason(c, { ...base, openPrs: ["loop/fix-target-holdout-2"] }), /pull request open \(loop\/fix-target-holdout-2\)/);
  assert.equal(skipReason(c, { ...base, openPrs: ["loop/fix-target-holdout-other"] }), null);
  // GitHub unreachable: fall back to the ledger's last kept run.
  const kept = { status: "brief_written", fix_run: { verdict: "keep", pr: 12, at: NOW.toISOString() } };
  assert.match(skipReason(c, { ...base, openPrs: null, entry: kept }), /#12 may be open/);
  const reverted = days => ({ status: "brief_written", fix_run: { verdict: "revert", at: new Date(NOW - days * DAY).toISOString() } });
  assert.match(skipReason(c, { ...base, entry: reverted(2) }), /reverted 2\.0 days ago; no new commits in src\/worker\//);
  assert.equal(skipReason(c, { ...base, entry: reverted(2), newCommits: some }), null, "new code in scope lifts the cooldown");
  assert.equal(skipReason(c, { ...base, entry: reverted(8) }), null, "the cooldown ends");
  // The newer ledger shape: a fix_runs list and a reverted status.
  assert.match(skipReason(c, { ...base, entry: { status: "reverted", fix_runs: [{ verdict: "keep" }, { verdict: "revert", at: new Date(NOW - DAY).toISOString() }] } }), /cooldown/);
  assert.equal(skipReason({ ...c, repro: null }, base), "no runnable repro or score command");
  assert.equal(skipReason(c, { ...base, baseScripts: new Set(["qa"]) }), "repro script bench:discovery is not in the base's package.json");
  assert.equal(skipReason({ ...c, repro: null, score: "npm run bench:models -- --run --shipped cutout" }, { ...base, baseScripts: new Set(["qa"]) }),
    "score script bench:models is not in the base's package.json");
  assert.equal(skipReason(c, { ...base, baseScripts: new Set(["bench:discovery"]) }), null);
  assert.equal(scriptOf("QA_PORT=9 npm run qa -- voice"), "qa");
  assert.match(skipReason(c, { ...base, running: [{ id: "target.holdout", run: "r9", pid: 42 }] }), /fix run is in progress \(r9, pid 42\)/);
  const [best] = targetCandidates(latestOf([rec("discovery", null, "top1_rate", 1, { op: ">=", value: 0.9 })]), [T("t", "top1_rate")]);
  assert.equal(best.at_best, true);
  assert.equal(skipReason(best, base), "already at its best possible value");
  const [zero] = targetCandidates(latestOf([rec("bench.cutout-hard", "cutout", "false_holes.pet-flat", 0, { op: "<=", value: 0 }, { unit: "count", better: "lower" })]),
    [T("holes", "false_holes.pet-flat", { tool: "cutout", check: "bench.cutout-hard", better: "lower" })]);
  assert.equal(zero.at_best, true);
  assert.equal(skipReason({ ...c, source: "finding" }, { ...base, entry: { status: "merged" } }), "already fixed (merged)");
  // A score target waits for its merged fix to ship and verify before it climbs again.
  assert.equal(skipReason(c, { ...base, entry: { status: "merged" } }), "fix merged, waiting on a release");
  assert.equal(skipReason(c, { ...base, entry: { status: "released" } }), "fix released, waiting on scores to verify it");
  assert.equal(skipReason(c, { ...base, entry: { status: "verified" } }), null);
});

test("targets with a goal rank by the room left to it, after failing ones; a target at its goal is skipped", () => {
  const G = (id, metric, value, goal, extra = {}) => [T(id, metric, { goal, ...extra }), rec("discovery", null, metric, value)];
  const rows = [G("far", "a", 0.5, 0.9), G("near", "b", 0.85, 0.9), G("done", "c", 0.95, 0.9),
    G("bytes", "d", 120000, 90000, { better: "lower" })];
  const failing = rec("discovery", null, "e", 0.7, { op: ">=", value: 0.8 });
  const latest = latestOf([...rows.map(r => r[1]), failing]);
  const targets = [...rows.map(r => r[0]), T("gate", "e", { goal: 0.95 }), T("unmeasured", "f", { goal: 1 })];
  const ranked = mergeCandidates([[], targetCandidates(latest, targets), []]);
  assert.deepEqual(ranked.map(c => c.id), ["target.gate", "target.far", "target.bytes", "target.near", "target.done", "target.unmeasured"]);
  const far = ranked.find(c => c.id === "target.far");
  assert.equal(far.goal, 0.9);
  assert.equal(far.headroom.toFixed(4), "0.4444");
  assert.equal(ranked.find(c => c.id === "target.bytes").headroom.toFixed(2), "0.25");
  const done = ranked.find(c => c.id === "target.done");
  assert.equal(done.at_best, true);
  assert.equal(skipReason(done, { openPrs: [], newCommits: () => false, now: NOW }), "already at its goal (0.9)");
  // A repro that is not an npm script cannot be handed to loop:fix; a target's score is its evidence.
  const [node] = targetCandidates(latest, [T("node", "a", { goal: 1, repro: "node tests/discovery-bench.mjs --verbose", score: "node tests/discovery-bench.mjs && node tests/discovery-bench.mjs --holdout" })]);
  assert.equal(node.repro, null);
  assert.equal(skipReason(node, { openPrs: [], newCommits: () => false, now: NOW }), null);
  assert.match(renderTargetBrief(far), /\| goal \| 0\.9 \(44\.4% of the way still to go\) \|/);
});

test("loop:auto without --run ranks every hill-climb target, starts nothing and says what --run would cost", () => {
  const dir = mkdtempSync(join(tmpdir(), "loop-auto-dry-"));
  after(() => rmSync(dir, { recursive: true, force: true }));
  const home = join(dir, "home"), store = join(home, "scores");
  mkdirSync(store, { recursive: true });
  // Two stored scores: one target far from its goal, one already at it.
  const at = "2026-12-18T10:00:00.000Z";
  writeFileSync(join(store, "b".repeat(40) + ".jsonl"), [
    { ...rec("bench.transcribe-hard", "transcribe", "wer_hard", 0.75, null, { better: "lower" }), commit: "b".repeat(40), at },
    { ...rec("mcp-perf", null, "app.app.1x.not_ready", 0, null, { unit: "count", better: "lower" }), commit: "b".repeat(40), at },
  ].map(r => JSON.stringify(r)).join("\n") + "\n");
  const auto = (...args) => spawnSync(process.execPath, [AUTO, ...args], { encoding: "utf8",
    env: { ...process.env, TOOLDRAWER_LOOP_HOME: home, TOOLDRAWER_LOOP_ROOT: dir } });
  const r = auto("--json", "--max", "2");
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  const targets = out.candidates.filter(c => c.source === "target");
  assert.equal(targets.length, TARGETS.length);
  assert.ok(TARGETS.length >= 6);
  assert.equal(out.candidates[0].id, "target.transcribe-hard-wer", "the measured target with the most room ranks first");
  assert.equal(out.candidates[0].goal, 0.35);
  assert.equal(out.candidates.find(c => c.id === "target.chat-panels-ready").skip, "already at its goal (0)");
  assert.equal(out.picks[0], "target.transcribe-hard-wer");
  assert.ok(out.briefs["dist/loop/briefs/target.transcribe-hard-wer.md"].includes("wer_hard"));
  assert.match(auto("--max", "2").stdout, /\nNothing was started\. Add --run to start 2 fixers, at most \$5 each and \$10 in all\.\n$/);
  assert.match(auto("--max", "1", "--max-budget-usd", "2").stdout, /Add --run to start 1 fixer, at most \$2\.\n$/);
  // A mistyped id must not end in "nothing to do", and a mistyped flag must not start anything.
  for (const [args, reason] of [[["--only", "transcribe-hard-wer,no-such-id"], /no-such-id/], [["--run", "--only", "no-such-id"], /no-such-id/],
    [["--run", "--only", ""], /--only/], [["--run", "--max", "0"], /--max must be/], [["--run", "--bogus"], /Unknown option '--bogus'/]]) {
    const refused = auto(...args);
    assert.equal(refused.status, EXIT.broken, args.join(" "));
    assert.match(refused.stderr, reason);
  }
  assert.ok(!existsSync(join(dir, "dist")) && !existsSync(join(home, "fix-runs")), "nothing was written");
});

test("field findings come from briefed or reverted ledger entries, with the brief's repro", () => {
  const root = mkdtempSync(join(tmpdir(), "loop-auto-f-"));
  after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "dist/loop/briefs"), { recursive: true });
  writeFileSync(join(root, "dist/loop/briefs/a.md"), "# Fix brief: a\n\n## Reproduce\n\n```sh\nnpm run qa -- voice-quick\n```\n");
  const ledger = new Map([
    ["a", { id: "a", status: "brief_written", metric: "run_failed_rate", cohort: { tool: "voice" }, severity: "high", brief: "dist/loop/briefs/a.md" }],
    ["b", { id: "b", status: "reverted", metric: "m", cohort: {}, severity: "low" }],
    ["c", { id: "c", status: "fixed_pending_release", metric: "m", cohort: {}, severity: "high" }],
    ["target.x", { id: "target.x", status: "brief_written", source: "score", metric: "m", cohort: {} }],
  ]);
  const out = findingCandidates(ledger, { root });
  assert.deepEqual(out.map(c => [c.id, c.repro, c.margin]), [["a", "npm run qa -- voice-quick", -1], ["b", null, -0.25]]);
});

test("a target brief holds labels and numbers, the commands, the bar and the privacy rules", () => {
  const [c] = targetCandidates(latestOf([rec("discovery", null, "holdout_top1_rate", 0.9273, { op: ">=", value: 0.9 }, { n: 440 })]),
    [T("holdout", "holdout_top1_rate", { repro: "npm run bench:discovery -- --check --holdout", score: "node tests/discovery-bench.mjs --scores --holdout" })]);
  const b = renderTargetBrief(c);
  assert.match(b, /^# Fix brief: target\.holdout/);
  assert.match(b, /\| current \| 0\.9273 \(n 440\), commit aaaaaaaaaa, 2026-12-18 \|/);
  assert.match(b, /\| threshold \| >= 0\.9 \|/);
  assert.match(b, /\| headroom \| \+3\.0% \|/);
  assert.match(b, /## Reproduce\n\n```sh\nnpm run bench:discovery -- --check --holdout\n```/);
  assert.match(b, /## Score\n\n```sh\nnode tests\/discovery-bench\.mjs --scores --holdout\n```/);
  assert.match(b, /Do not edit the measuring stick: `tests\/discovery-bench\.mjs`, `tests\/discovery-sets\.mjs`, `tests\/queries\/`/);
  assert.match(b, /## Verification bar/);
  // The bar is loop:fix --target's, not the 10% regression budget: a fixer once gave up thinking it needed a 10% cut.
  assert.match(b, /by at least 0\.2% of its base value/);
  assert.doesNotMatch(b, /noise tolerance/);
  assert.match(b, /## Privacy rules/);
  assert.doesNotMatch(b, /https?:|@|undefined|NaN/);
  // Most targets have only a score command, so their brief may not point at a repro.
  const scoreOnly = renderTargetBrief({ ...c, repro: null });
  assert.doesNotMatch(scoreOnly, /## Reproduce|repro command|null/);
  assert.match(scoreOnly, /\n4\. `npm run check:fast` passes on your change\.\n/);
});

test("plan and writeBriefs: ranked picks, briefs on disk, ledger entries with source score that survive a fix run", () => {
  const root = mkdtempSync(join(tmpdir(), "loop-auto-p-"));
  after(() => rmSync(root, { recursive: true, force: true }));
  const ledger = join(root, "ledger.jsonl");
  const deps = { latest: () => latestOf([rec("discovery", null, "holdout_top1_rate", 0.92, { op: ">=", value: 0.9 }), rec("discovery", null, "top1_rate", 0.97, { op: ">=", value: 0.9 })]),
    openPrs: () => [], newCommits: () => false };
  const targets = [T("discovery-top1", "top1_rate"), T("holdout", "holdout_top1_rate")];
  const p = plan({ ledger, root, home: root, max: 1, targets, metrics: {}, now: NOW, deps });
  assert.deepEqual(p.picks.map(c => c.id), ["target.holdout"]);
  assert.equal(p.candidates.length, 2);
  assert.deepEqual(writeBriefs(p.picks, { root, ledger, now: NOW }), ["dist/loop/briefs/target.holdout.md"]);
  assert.ok(readFileSync(join(root, "dist/loop/briefs/target.holdout.md"), "utf8").includes("holdout_top1_rate"));
  const briefed = readLedger(ledger).get("target.holdout");
  assert.deepEqual([briefed.kind, briefed.status, briefed.source, briefed.target_id], ["target", "brief_written", "score", "holdout"]);
  assert.deepEqual(briefed.target, { check: "discovery", metric: "holdout_top1_rate", better: "higher" });
  assert.deepEqual(briefed.history.map(h => [h.status, h.ref, h.by]), [["open", "target:holdout", "auto"], ["brief_written", "brief:target.holdout", "auto"]]);
  recordFixRun({ ledger, id: "target.holdout", now: NOW, run: { run: "r1", verdict: "revert", step: "compare", reason: "1 regressed, 0 missing" } });
  const e = readLedger(ledger).get("target.holdout");
  assert.equal(e.status, "reverted");
  assert.deepEqual(e.history.at(-1), { status: "reverted", at: NOW.toISOString(), ref: "revert:compare", by: "fix", note: "1 regressed, 0 missing" });
  assert.equal(e.fix_runs.at(-1).verdict, "revert");
  // The revert now cools the target down, and --only narrows the plan.
  const again = plan({ ledger, root, home: root, max: 3, targets, metrics: {}, now: NOW, deps });
  assert.match(again.candidates.find(c => c.id === "target.holdout").skip, /cooldown/);
  assert.deepEqual(again.picks.map(c => c.id), ["target.discovery-top1"]);
  assert.deepEqual(plan({ ledger, root, home: root, only: ["holdout"], targets, metrics: {}, now: NOW, deps }).candidates.map(c => c.id), ["target.holdout"]);
  // Briefed again after its cooldown, a reverted target moves back to brief_written; an open pull request keeps its status.
  writeBriefs(again.candidates.filter(c => c.id === "target.holdout"), { root, ledger, now: new Date(NOW.getTime() + 8 * DAY) });
  assert.equal(readLedger(ledger).get("target.holdout").status, "brief_written");
  recordFixRun({ ledger, id: "target.holdout", now: NOW, run: { run: "r2", verdict: "keep", step: "pr", pr: 77, base: "c".repeat(40) } });
  writeBriefs(again.candidates.filter(c => c.id === "target.holdout"), { root, ledger, now: NOW });
  const kept = readLedger(ledger).get("target.holdout");
  assert.deepEqual([kept.status, kept.pr, kept.base_commit, kept.fix_runs.length], ["fix_pr_open", 77, "c".repeat(40), 2]);
});

test("fixArgs: repro, port, the target and its repeats, pass-through flags; default scores are not repeated", () => {
  const c = { id: "target.x", source: "target", kind: "quality", check: "discovery", metric: "holdout_top1_rate", repro: "npm run bench:discovery -- --check",
    score: "node tests/discovery-bench.mjs --scores", protect: ["tests/holdout/"] };
  assert.deepEqual(fixArgs(c, { pr: false, maxBudgetUsd: 3, agentCmd: "/a.sh", slot: false }, 9172),
    ["target.x", "--json", "--repro", "npm run bench:discovery -- --check", "--port", "9172", "--target", "discovery/holdout_top1_rate", "--repeat", "2",
      "--max-budget-usd", "3", "--agent-cmd", "/a.sh", "--no-pr", "--no-slot"]);
  // A score target without a repro: its score command and its target, three runs a side for a timing.
  assert.deepEqual(fixArgs({ ...c, kind: "speed", check: "mcp-perf", metric: "m", repro: null, score: "npm run bench:models -- --run cutout" }, {}, 9170),
    ["target.x", "--json", "--port", "9170", "--score", "npm run bench:models -- --run cutout", "--target", "mcp-perf/m", "--repeat", "3"]);
  // A field finding: its repro only.
  assert.deepEqual(fixArgs({ id: "f", source: "finding", check: "field", metric: "m", repro: "npm run qa -- voice", score: null }, {}, 9170),
    ["f", "--json", "--repro", "npm run qa -- voice", "--port", "9170"]);
  const o = optionsFrom({ run: true, max: "2", only: "a, b", "no-pr": true, "cooldown-days": "0" });
  assert.deepEqual([o.run, o.max, o.only, o.pr, o.slot, o.cooldownDays], [true, 2, ["a", "b"], false, true, 0]);
});

// ---- Locks and reaping ----

const deadPid = () => spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8" }).stdout * 1;

test("the run lock is exclusive while its holder lives and replaced once it is gone", () => {
  const home = mkdtempSync(join(tmpdir(), "loop-auto-l-"));
  after(() => rmSync(home, { recursive: true, force: true }));
  const a = takeRunLock("auto", { home, info: { run: "r1" } });
  assert.equal(readLock("auto", { home }).run, "r1");
  assert.throws(() => takeRunLock("auto", { home }), e => e.code === "LOCKED" && e.holder.pid === process.pid);
  a.release();
  assert.equal(readLock("auto", { home }), null);
  writeFileSync(join(locksDir(home), "auto.lock"), JSON.stringify({ pid: deadPid(), host: hostname(), started: "2026-12-18T00:00:00Z" }));
  const b = takeRunLock("auto", { home });
  assert.equal(b.stale, "replaced a stale lock");
  b.release();
  // A dead auto run's summary is marked interrupted by the next start.
  mkdirSync(join(home, "fix-runs", "auto-x"), { recursive: true });
  writeJson(join(home, "fix-runs", "auto-x", "summary.json"), { run: "auto-x", pid: deadPid(), host: hostname(), status: "running" });
  assert.deepEqual(reapAutoRuns({ home }), ["auto-x"]);
  assert.equal(JSON.parse(readFileSync(join(home, "fix-runs", "auto-x", "summary.json"), "utf8")).status, "interrupted");
});

// A repo with dev on a local bare origin, a briefed finding in the ledger, all in a temp folder.
function setup() {
  const dir = mkdtempSync(join(tmpdir(), "loop-auto-"));
  after(() => rmSync(dir, { recursive: true, force: true }));
  const origin = join(dir, "origin.git"), repo = join(dir, "repo"), home = join(dir, "home");
  git(dir, "init", "-q", "--bare", "-b", "dev", origin);
  git(dir, "init", "-q", "-b", "dev", repo);
  git(repo, "config", "user.email", "dev@example.com");
  git(repo, "config", "user.name", "Example Dev");
  writeFileSync(join(repo, "rate.txt"), "0.6\n");
  writeFileSync(join(repo, ".gitignore"), "dist/\nnode_modules\n");
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "base");
  git(repo, "remote", "add", "origin", origin);
  git(repo, "push", "-q", "origin", "dev");
  mkdirSync(join(repo, "dist/loop/briefs"), { recursive: true });
  writeFileSync(join(repo, "dist/loop/briefs/finding-a.md"), "# Fix brief: finding-a\n\n## Reproduce\n\n```sh\nnpm run bench:discovery -- --check\n```\n");
  const ledger = join(home, "ledger.jsonl");
  mkdirSync(home, { recursive: true });
  writeFileSync(ledger, JSON.stringify({ v: 1, id: "finding-a", status: "brief_written", metric: "m", cohort: {}, severity: "low",
    first_seen: NOW.toISOString(), last_seen: NOW.toISOString(), brief: "dist/loop/briefs/finding-a.md" }) + "\n");
  // The fake agent records its pid and sleeps: the run is always killed mid-agent.
  const agent = join(dir, "sleep-agent.sh");
  writeFileSync(agent, "#!/bin/sh\necho $$ > \"$AGENT_PID_FILE\"\nexec sleep 120\n");
  chmodSync(agent, 0o755);
  const env = { ...process.env, TOOLDRAWER_LOOP_HOME: home, TOOLDRAWER_LOOP_ROOT: repo, AGENT_PID_FILE: join(dir, "agent.pid") };
  return { dir, origin, repo, home, ledger, agent, env, pidFile: join(dir, "agent.pid") };
}

async function waitFor(cond, what, ms = 30000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = cond(); if (v) return v; await new Promise(r => setTimeout(r, 50)); }
  throw Error("timed out waiting for " + what);
}
const exited = child => new Promise(r => child.exitCode !== null || child.signalCode !== null ? r([child.exitCode, child.signalCode]) : child.on("exit", (c, s) => r([c, s])));
const agentPid = ctx => existsSync(ctx.pidFile) && Number(readFileSync(ctx.pidFile, "utf8")) || 0;
const worktrees = ctx => existsSync(join(ctx.home, "worktrees")) ? readdirSync(join(ctx.home, "worktrees")) : [];
const registered = ctx => git(ctx.repo, "worktree", "list", "--porcelain").split("\n").filter(l => l.startsWith("worktree ")).length - 1;
const slots = ctx => existsSync(locksDir(ctx.home)) ? readdirSync(locksDir(ctx.home)).filter(n => n.startsWith("slot-")) : [];
const lastRun = (ctx, id) => readLedger(ctx.ledger).get(id)?.fix_run;

test("reapRuns cleans dead and interrupted runs, keeps live runs and kept verdicts", () => {
  const ctx = setup();
  const base = git(ctx.repo, "rev-parse", "HEAD");
  const mk = (run, state, summary) => {
    const runDir = join(ctx.home, "fix-runs", run), head = join(ctx.home, "worktrees", run), baseDir = head + "-base";
    mkdirSync(runDir, { recursive: true });
    git(ctx.repo, "worktree", "add", "-q", "-b", "loop/fix-" + run, head, base);
    git(ctx.repo, "worktree", "add", "-q", "--detach", baseDir, base);
    writeJson(join(runDir, "state.json"), { run, id: "finding-a", host: hostname(), status: "running", step: "agent", head_dir: head, base_dir: baseDir,
      base, branch: "loop/fix-" + run, ...state });
    if (summary) writeJson(join(runDir, "summary.json"), summary);
    return { runDir, head, baseDir };
  };
  const dead = deadPid();
  tryAcquire({ owner: "loop:fix finding-a", home: ctx.home, pid: dead });
  const killed = mk("killed", { pid: dead });
  const live = mk("live", { pid: process.pid });
  const kept = mk("kept", { pid: dead, status: "done", verdict: "revert" }, { verdict: "revert" });
  const orphanOld = join(ctx.home, "worktrees", "stray-old"), orphanNew = join(ctx.home, "worktrees", "stray-new");
  git(ctx.repo, "worktree", "add", "-q", "--detach", orphanOld, base);
  git(ctx.repo, "worktree", "add", "-q", "--detach", orphanNew, base);
  const old = new Date(Date.now() - 7 * 3600000);
  utimesSync(orphanOld, old, old);
  const r = reapRuns({ root: ctx.repo, home: ctx.home, ledger: ctx.ledger });
  assert.deepEqual(r.interrupted.map(i => [i.run, i.verdict, i.slots]), [["killed", "interrupted", [1]]]);
  assert.equal(lastRun(ctx, "finding-a").verdict, "interrupted");
  assert.equal(lastRun(ctx, "finding-a").step, "agent");
  assert.ok(!existsSync(killed.head) && !existsSync(killed.baseDir));
  assert.ok(existsSync(live.head) && existsSync(live.baseDir), "a live run is never touched");
  assert.ok(existsSync(kept.head) && !existsSync(kept.baseDir), "a verdict keeps its head worktree for inspection, never its base");
  assert.ok(!existsSync(orphanOld) && existsSync(orphanNew));
  assert.deepEqual(slots(ctx), []);
  assert.equal(git(ctx.repo, "branch", "--list", "loop/fix-killed"), "", "the killed run's empty branch is gone");
  assert.notEqual(git(ctx.repo, "branch", "--list", "loop/fix-kept"), "");
  assert.equal(JSON.parse(readFileSync(join(killed.runDir, "state.json"), "utf8")).status, "reaped");
  // git worktree list has no entry whose folder is gone.
  for (const line of git(ctx.repo, "worktree", "list", "--porcelain").split("\n").filter(l => l.startsWith("worktree "))) assert.ok(existsSync(line.slice(9)), line);
  // interruptRun on a live run without force does nothing.
  assert.equal(interruptRun({ runDir: live.runDir, root: ctx.repo, home: ctx.home, ledger: ctx.ledger }).verdict, "live");
});

// ---- Signals, with real processes ----

test("loop:fix SIGTERM mid-agent: the agent dies, the slot and base worktree go, the run is recorded interrupted", async () => {
  const ctx = setup();
  const child = spawn(process.execPath, [FIX, "finding-a", "--agent-cmd", ctx.agent, "--no-pr", "--json"], { env: ctx.env, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  child.stdout.on("data", d => { out += d; });
  const pid = await waitFor(() => agentPid(ctx), "the agent");
  assert.deepEqual(slots(ctx), ["slot-1"]);
  assert.equal(worktrees(ctx).length, 2);
  child.kill("SIGTERM");
  const [code] = await exited(child);
  assert.equal(code, FIX_EXIT.interrupted);
  assert.equal(JSON.parse(out).verdict, "interrupted");
  await waitFor(() => !pidAlive(pid), "the agent to die", 5000);
  assert.deepEqual(slots(ctx), []);
  assert.equal(worktrees(ctx).length, 1, "the head worktree waits for the next start");
  const [run] = listRuns({ home: ctx.home });
  assert.equal(run.state.status, "interrupted");
  assert.equal(lastRun(ctx, "finding-a").verdict, "interrupted");
  assert.equal(lastRun(ctx, "finding-a").reason, "SIGTERM");
  reapRuns({ root: ctx.repo, home: ctx.home, ledger: ctx.ledger });
  assert.equal(worktrees(ctx).length, 0);
  assert.equal(registered(ctx), 0);
});

// A real hill-climb target from scripts/loop/targets.mjs whose score command is an npm script.
const KILL_TARGET = "transcribe-hard-wer";
const autoArgs = ctx => [AUTO, "--run", "--max", "1", "--only", KILL_TARGET, "--agent-cmd", ctx.agent, "--no-pr", "--port", "9171"];

test("loop:auto SIGTERM mid-agent: exit 3, no lock, no slot, no base worktree; the next start removes the rest", async () => {
  const ctx = setup();
  const child = spawn(process.execPath, autoArgs(ctx), { env: ctx.env, stdio: "ignore" });
  const pid = await waitFor(() => agentPid(ctx), "the agent");
  assert.ok(existsSync(join(locksDir(ctx.home), "auto.lock")));
  child.kill("SIGTERM");
  const [code] = await exited(child);
  assert.equal(code, EXIT.interrupted);
  await waitFor(() => !pidAlive(pid), "the agent to die", 5000);
  assert.deepEqual(readdirSync(locksDir(ctx.home)).filter(n => !n.startsWith(".")), []);
  assert.equal(worktrees(ctx).length, 1);
  assert.equal(lastRun(ctx, "target." + KILL_TARGET).verdict, "interrupted");
  const auto = readdirSync(join(ctx.home, "fix-runs")).find(n => n.startsWith("auto-"));
  const s = JSON.parse(readFileSync(join(ctx.home, "fix-runs", auto, "summary.json"), "utf8"));
  assert.equal(s.status, "interrupted");
  assert.equal(s.results[0].verdict, "interrupted");
  const r = spawnSync(process.execPath, [AUTO, "--reap"], { env: ctx.env, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(worktrees(ctx).length, 0);
  assert.equal(registered(ctx), 0);
});

test("loop:auto SIGKILL: its fixer notices the parent is gone and cleans up; the next start clears the stale lock", async () => {
  const ctx = setup();
  const child = spawn(process.execPath, autoArgs(ctx), { env: ctx.env, stdio: "ignore" });
  const pid = await waitFor(() => agentPid(ctx), "the agent");
  child.kill("SIGKILL");
  await exited(child);
  await waitFor(() => !pidAlive(pid), "the orphaned agent to be stopped", 20000);
  await waitFor(() => lastRun(ctx, "target." + KILL_TARGET)?.verdict === "interrupted", "the ledger", 10000);
  assert.equal(lastRun(ctx, "target." + KILL_TARGET).reason, "parent process gone");
  assert.deepEqual(slots(ctx), []);
  assert.ok(existsSync(join(locksDir(ctx.home), "auto.lock")), "SIGKILL leaves the lock; the next start must clear it");
  const r = spawnSync(process.execPath, [AUTO, "--reap"], { env: ctx.env, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /replaced a stale auto\.lock/);
  assert.equal(worktrees(ctx).length, 0);
  assert.equal(registered(ctx), 0);
  const killed = readdirSync(join(ctx.home, "fix-runs")).filter(n => n.startsWith("auto-")).map(n => JSON.parse(readFileSync(join(ctx.home, "fix-runs", n, "summary.json"), "utf8")));
  assert.ok(killed.some(s => s.status === "interrupted" && /next start/.test(s.reason)));
});

test("SIGKILL of every process in the run: the next start records it, frees its slot and removes both worktrees", async () => {
  const ctx = setup();
  const child = spawn(process.execPath, autoArgs(ctx), { env: ctx.env, stdio: "ignore" });
  const agent = await waitFor(() => agentPid(ctx), "the agent");
  const [run] = await waitFor(() => listRuns({ home: ctx.home }).length && listRuns({ home: ctx.home }), "the run");
  const worker = run.state.pid;
  const supervisor = Number(execFileSync("ps", ["-o", "ppid=", "-p", String(worker)], { encoding: "utf8" }).trim());
  for (const p of [child.pid, supervisor, worker, agent]) process.kill(p, "SIGKILL");
  await exited(child);
  await waitFor(() => ![supervisor, worker, agent].some(pidAlive), "every process to die", 5000);
  assert.deepEqual(slots(ctx), ["slot-1"], "nothing ran a handler");
  assert.equal(worktrees(ctx).length, 2);
  assert.equal(lastRun(ctx, "target." + KILL_TARGET), undefined);
  const r = spawnSync(process.execPath, [AUTO, "--reap"], { env: ctx.env, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /owner pid \d+ is gone; recorded as interrupted/);
  assert.deepEqual(slots(ctx), []);
  assert.equal(worktrees(ctx).length, 0);
  assert.equal(registered(ctx), 0);
  assert.equal(lastRun(ctx, "target." + KILL_TARGET).verdict, "interrupted");
  assert.equal(git(ctx.repo, "branch", "--list", "loop/fix-*"), "");
});

test("a second loop:auto exits 2 while the first holds the lock", async () => {
  const ctx = setup();
  const first = spawn(process.execPath, autoArgs(ctx), { env: ctx.env, stdio: "ignore" });
  await waitFor(() => agentPid(ctx), "the agent");
  const second = spawnSync(process.execPath, [AUTO, "--run", "--max", "1"], { env: ctx.env, encoding: "utf8" });
  assert.equal(second.status, EXIT.broken);
  assert.match(second.stderr, /auto is already running \(pid \d+/);
  first.kill("SIGINT");
  assert.equal((await exited(first))[0], EXIT.interrupted);
});

// ---- One whole pass, with a fake agent ----

// A throwaway repo whose npm scripts stand in for the real ones: bench:models scores the receipts
// target from rate.txt, the discovery benchmark writes the same scores on both sides, check:fast passes.
function e2eRepo() {
  const ctx = setup();
  const contracts = new URL("../scripts/loop/contracts.mjs", import.meta.url).href;
  const scorer = `import { readFileSync } from "node:fs";
import { score, appendScores } from ${JSON.stringify(contracts)};
const [check, tool, metric, file, better = "higher"] = process.argv.slice(2);
const value = file ? Number(readFileSync(file, "utf8")) : 0.9;
appendScores([score({ check, tool: tool === "-" ? null : tool, metric, value, unit: "ratio", better })]);
`;
  writeFileSync(join(ctx.repo, "score.mjs"), scorer);
  mkdirSync(join(ctx.repo, "tests"), { recursive: true });
  writeFileSync(join(ctx.repo, "tests/discovery-bench.mjs"), `import { execFileSync } from "node:child_process";
execFileSync(process.execPath, ["score.mjs", "discovery", "-", process.argv.includes("--holdout") ? "holdout_top1_rate" : "top1_rate"]);
`);
  writeFileSync(join(ctx.repo, "tests/loop-text-output.test.mjs"), `import { test } from "node:test"; test("ok", () => {});\n`);
  // bench:models scores the tuning set from rate.txt, or with --guard the guard set from guard.txt.
  writeFileSync(join(ctx.repo, "bench.mjs"), `import { execFileSync } from "node:child_process";
const guard = process.argv.includes("--guard");
execFileSync(process.execPath, ["score.mjs", (guard ? "guard." : "") + "bench.transcribe-hard", "transcribe", "wer_hard",
  guard ? "guard.txt" : "rate.txt", "lower"]);
`);
  writeFileSync(join(ctx.repo, "guard.txt"), "0.5\n");
  writeFileSync(join(ctx.repo, "package.json"), JSON.stringify({ name: "loop-e2e", private: true, type: "module", scripts: {
    "check:fast": "true", "bench:models": "node bench.mjs" } }, null, 2) + "\n");
  git(ctx.repo, "add", ".");
  git(ctx.repo, "commit", "-qm", "scorers");
  git(ctx.repo, "push", "-q", "origin", "dev");
  // The agent lowers wer_hard from 0.6 to 0.5 and leaves the guard alone.
  const agent = join(ctx.dir, "fix-agent.sh");
  writeFileSync(agent, "#!/bin/sh\necho 0.5 > \"$LOOP_FIX_WORKTREE/rate.txt\"\n");
  chmodSync(agent, 0o755);
  // This one also lowers wer_hard, but raises the held-out guard: an overfit.
  const overfit = join(ctx.dir, "overfit-agent.sh");
  writeFileSync(overfit, "#!/bin/sh\necho 0.5 > \"$LOOP_FIX_WORKTREE/rate.txt\"\necho 0.8 > \"$LOOP_FIX_WORKTREE/guard.txt\"\n");
  chmodSync(overfit, 0o755);
  return { ...ctx, fixAgent: agent, overfitAgent: overfit };
}

test("a fake-agent loop:auto pass runs loop:fix on a real target with --target and --repeat, and the ledger records the keep", () => {
  const ctx = e2eRepo();
  const r = spawnSync(process.execPath, [AUTO, "--run", "--max", "1", "--only", KILL_TARGET, "--agent-cmd", ctx.fixAgent, "--no-pr", "--port", "9171", "--json"],
    { env: ctx.env, encoding: "utf8", timeout: 240000 });
  assert.equal(r.status, EXIT.done, r.stderr.slice(-2000));
  const summary = JSON.parse(r.stdout);
  const id = "target." + KILL_TARGET;
  assert.deepEqual(summary.picks.map(p => p.id), [id]);
  assert.equal(summary.results[0].verdict, "keep", JSON.stringify(summary.results[0]));
  // loop:fix measured the target itself, two runs a side, and judged it by the target's own move.
  const [run] = listRuns({ home: ctx.home });
  const fix = JSON.parse(readFileSync(join(run.dir, "summary.json"), "utf8"));
  assert.equal(fix.target.score, "bench.transcribe-hard/wer_hard");
  assert.deepEqual(fix.target.rows.map(x => [x.base, x.head, x.n_base, x.n_head, x.improved]), [[0.6, 0.5, 2, 2, true]]);
  assert.equal(fix.gates.repro.command, null, "a target needs no repro");
  // loop:auto passed the target through: its held-out guard ran on both sides after the agent and held.
  assert.equal(fix.guard_target, KILL_TARGET);
  assert.deepEqual(fix.guards.rows.map(x => [x.check, x.metric, x.base, x.head, x.verdict]),
    [["guard.bench.transcribe-hard", "wer_hard", 0.5, 0.5, "held"]]);
  assert.deepEqual([summary.results[0].guards_held, summary.results[0].guards], [true, 1]);
  // The ledger, written through scripts/loop/ledger.mjs: a target entry, briefed by auto, with the kept run.
  const e = readLedger(ctx.ledger).get(id);
  assert.deepEqual([e.kind, e.source, e.target_id, e.status], ["target", "score", KILL_TARGET, "brief_written"]);
  assert.deepEqual(e.target, { check: "bench.transcribe-hard", metric: "wer_hard", tool: "transcribe", better: "lower" });
  assert.deepEqual(e.history.map(h => [h.status, h.by]), [["open", "auto"], ["brief_written", "auto"]]);
  assert.deepEqual([e.fix_runs.length, e.fix_run.verdict, e.fix_run.step], [1, "keep", "done"]);
  // Nothing left behind but the kept head worktree; every slot is free.
  assert.deepEqual(slots(ctx), []);
  assert.deepEqual(readdirSync(locksDir(ctx.home)).filter(n => !n.startsWith(".")), []);
  // loop:status reads the same home: the target waits on the fixer (no PR with --no-pr), the run is a loop:auto KEEP.
  const st = spawnSync(process.execPath, [STATUS, "--json", "--home", ctx.home, "--no-gh"], { encoding: "utf8" });
  assert.equal(st.status, 0, st.stderr);
  const m = JSON.parse(st.stdout);
  const open = m.open.find(o => o.id === id);
  assert.deepEqual([open.kind, open.status, open.waiting_on, open.target_id, open.check, open.last_fix.verdict],
    ["target", "brief_written", "fixer", KILL_TARGET, "bench.transcribe-hard", "keep"]);
  const keep = m.history.find(h => h.id === id);
  assert.deepEqual([keep.verdict, keep.step, keep.auto, keep.base, keep.head], ["keep", "done", true, fix.base, fix.head]);
  assert.deepEqual([m.health.last_auto.run, m.health.last_auto.status, m.health.last_auto.picks, m.health.last_auto.verdicts],
    [summary.run, "done", 1, { keep: 1 }]);
  assert.deepEqual(m.in_flight, []);
});

test("a fake-agent loop:auto pass reverts an overfit: the target rises but its held-out guard drops", () => {
  const ctx = e2eRepo();
  const r = spawnSync(process.execPath, [AUTO, "--run", "--max", "1", "--only", KILL_TARGET, "--agent-cmd", ctx.overfitAgent, "--no-pr", "--port", "9171", "--json"],
    { env: ctx.env, encoding: "utf8", timeout: 240000 });
  assert.equal(r.status, EXIT.done, r.stderr.slice(-2000));
  const res = JSON.parse(r.stdout).results[0];
  assert.deepEqual([res.verdict, res.step, res.guards_held], ["revert", "guards", false], JSON.stringify(res));
  assert.match(res.reason, /^guard regressed: guard\.bench\.transcribe-hard wer_hard 0\.5 to 0\.8$/);
  const [run] = listRuns({ home: ctx.home });
  const fix = JSON.parse(readFileSync(join(run.dir, "summary.json"), "utf8"));
  assert.deepEqual(fix.target.rows.map(x => [x.base, x.head, x.improved]), [[0.6, 0.5, true]], "the tuning score improved");
  const e = readLedger(ctx.ledger).get("target." + KILL_TARGET);
  assert.deepEqual([e.status, e.fix_run.verdict, e.fix_run.guards_held], ["reverted", "revert", false]);
});

// A real run saved its reverted head's 1.0 to the score store, and the next plan skipped the target
// as already at its goal. A fix head counts only once the base contains it.
test("scores from a fix head that is not on the base never stand in for the base", () => {
  const dir = mkdtempSync(join(tmpdir(), "loop-auto-offbase-"));
  after(() => rmSync(dir, { recursive: true, force: true }));
  const repo = join(dir, "repo"), home = join(dir, "home"), store = join(dir, "scores");
  mkdirSync(repo); mkdirSync(store, { recursive: true });
  git(repo, "init", "-q", "-b", "main");
  const commit = msg => { git(repo, "-c", "user.name=Loop Test", "-c", "user.email=loop@example.com", "commit", "-q", "--allow-empty", "-m", msg); return git(repo, "rev-parse", "HEAD"); };
  const base = commit("base");
  git(repo, "checkout", "-q", "-b", "loop/fix-x");
  const reverted = commit("fix");
  git(repo, "checkout", "-q", "main");
  const run = (name, head) => { const d = join(home, "fix-runs", name); mkdirSync(d, { recursive: true });
    writeFileSync(join(d, "state.json"), JSON.stringify({ run: name, id: "target.x", status: "done" }));
    writeFileSync(join(d, "summary.json"), JSON.stringify({ verdict: head === base ? "keep" : "revert", base, head })); };
  run("target-x-1", reverted);
  run("target-x-2", base);
  const skip = offBaseHeads({ root: repo, home, base: "main" });
  assert.deepEqual([...skip], [reverted]);
  const line = (c, value, at) => JSON.stringify(makeScore({ check: "bench.cutout", tool: "cutout", metric: "iou.hair-busy", value, unit: "ratio",
    better: "higher", host: "ci-mac", at, git: { commit: c, dirty: false } })) + "\n";
  writeFileSync(join(store, base + ".jsonl"), line(base, 0.5556, "2026-12-18T01:00:00Z"));
  writeFileSync(join(store, reverted + ".jsonl"), line(reverted, 1, "2026-12-18T02:00:00Z"));
  const key = "bench.cutout|cutout|iou.hair-busy";
  assert.equal(latestScores({ dirs: [store] }).get(key).value, 1, "without the skip the newest record wins");
  assert.equal(latestScores({ dirs: [store], skip }).get(key).value, 0.5556);
});

test("a provider usage limit leaves the remaining briefs queued without starting more fixers", () => {
  const ctx = e2eRepo();
  const stub = join(ctx.dir, "claude");
  writeFileSync(stub, `#!/bin/sh
echo "$@" > "${join(ctx.dir, "claude-args.txt")}"
cat >/dev/null
echo '{"type":"result","subtype":"success","is_error":true,"api_error":"usage_limit_reached","result":"private detail"}'
exit 1
`);
  chmodSync(stub, 0o755);
  const r = spawnSync(process.execPath, [AUTO, "--run", "--max", "2", "--only", KILL_TARGET + ",cutout-discovery", "--no-pr", "--json"],
    { env: { ...ctx.env, PATH: ctx.dir + ":" + ctx.env.PATH }, encoding: "utf8", timeout: 60000 });
  assert.equal(r.status, EXIT.pick_broken, r.stderr);
  const s = JSON.parse(r.stdout);
  assert.equal(s.picks.length, 2);
  assert.deepEqual(s.deferred, [s.picks[1].id]);
  assert.equal(s.status, "broken");
  assert.equal(s.results[0].reason, "agent usage limit reached");
  assert.match(readFileSync(join(ctx.dir, "claude-args.txt"), "utf8"), / --max-budget-usd 5\n/, "the cap the plan names is the one the agent gets");
  assert.equal(listRuns({ home: ctx.home }).length, 1);
  assert.doesNotMatch(r.stdout, /private detail/);
  assert.deepEqual(slots(ctx), []);
});
