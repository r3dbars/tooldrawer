// loop:fix with a target's held-out guards: guards run on both sides only after the agent stops,
// stay out of what the agent sees, and a fix is kept only when every guard held.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { runFix, defaultDeps, parseArgs, fixerSettings, fixerPrompt, prBody, copyMeasurements, sealedTokens, EXIT, DEFAULT_SCORES,
  GATE_PATHS, MEASURE_PATHS, SEALED_ENV, commandEnv } from "../scripts/loop/fix.mjs";
import { fixArgs, renderTargetBrief, targetCandidates } from "../scripts/loop/auto.mjs";
import { TARGETS, guardPaths, protectedPaths } from "../scripts/loop/targets.mjs";
import { sealPlan, sealedFrom } from "../scripts/check-fast.mjs";
import { readLedger } from "../scripts/loop/ledger.mjs";
import { score, appendScores } from "../scripts/loop/contracts.mjs";

const ID = "target.contacts-messy";
const TUNE = "node tune-score.mjs";
const GUARD = "node guard-score.mjs";
const GUARD_FILE = "scripts/bench/guards.mjs";
// A quality target shaped like the real ones: a tuning score and a guard scored by its own command.
const TARGET = {
  id: "contacts-messy", tool: "clean-contacts", kind: "quality", check: "bench.clean-contacts", metric: "pair_f1.messy",
  better: "higher", goal: 0.9, score: TUNE, heavy: false, minutes: 1, scope: ["model.json"],
  guard: { check: "guard.bench.clean-contacts", metric: "pair_f1.messy", score: GUARD, paths: [GUARD_FILE] },
  notes: "Pair F1 of duplicate suggestions on a messy contact list, from the duplicate rule alone.",
};
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

function setup({ entry = {} } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "loop-fix-guards-"));
  const origin = join(dir, "origin.git"), repo = join(dir, "repo"), home = join(dir, "home");
  git(dir, "init", "-q", "--bare", "-b", "dev", origin);
  git(dir, "init", "-q", "-b", "dev", repo);
  git(repo, "config", "user.email", "dev@example.com");
  git(repo, "config", "user.name", "Example Dev");
  // model.json stands in for the app code: the tuning score reads tune, the guard reads guard.
  writeFileSync(join(repo, "model.json"), JSON.stringify({ tune: 0.556, guard: 0.571 }) + "\n");
  mkdirSync(join(repo, "scripts/bench"), { recursive: true });
  writeFileSync(join(repo, GUARD_FILE), "export const GUARD_CONTACTS = [];\n");
  writeFileSync(join(repo, ".gitignore"), "dist/\nnode_modules\n");
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "base");
  git(repo, "remote", "add", "origin", origin);
  git(repo, "push", "-q", "origin", "dev");
  mkdirSync(join(repo, "dist/loop/briefs"), { recursive: true });
  writeFileSync(join(repo, "dist/loop/briefs", ID + ".md"), "# Fix brief: " + ID + "\n\n## Reproduce\n\nThe runner measures the score.\n");
  const ledger = join(home, "ledger.jsonl");
  mkdirSync(home, { recursive: true });
  writeFileSync(ledger, JSON.stringify({ v: 1, id: ID, status: "brief_written", metric: "pair_f1.messy", kind: "target", source: "score",
    severity: "medium", first_seen: "2026-12-18T00:00:00.000Z", last_seen: "2026-12-18T00:00:00.000Z", brief: "dist/loop/briefs/" + ID + ".md",
    history: [{ status: "brief_written", at: "2026-12-18T00:00:00.000Z", ref: "brief:" + ID }], ...entry }) + "\n");
  return { dir, origin, repo, home, ledger };
}

// The agent writes model.json. The tuning command also leaves a stray guard record and guard output,
// as a careless --score could, so the test sees them filtered from the agent's view.
// guardWrites[side] false: the guard command writes no value on that side.
function fakeDeps({ model, guardWrites = { base: true, head: true } } = {}) {
  const calls = { sh: [], agent: [], order: [] };
  return {
    calls,
    ...defaultDeps(),
    install: () => {},
    agent: opts => {
      calls.agent.push(opts);
      calls.order.push("agent");
      // What the agent could see when it ran: the base folder and the worktree's dist.
      calls.seen = { base: listAll(join(opts.cwd, "dist/loop/base")), dist: readdirSync(join(opts.cwd, "dist")) };
      if (model) writeFileSync(join(opts.cwd, "model.json"), JSON.stringify(model) + "\n");
      return { status: 0, result: { type: "result", subtype: "success", is_error: false, num_turns: 4, total_cost_usd: 0.5, result: "Changed the rule." } };
    },
    sh: (command, { cwd }) => {
      const side = cwd.endsWith("-base") ? "base" : "head";
      calls.sh.push([command, side]);
      calls.order.push(command + "@" + side);
      if (command.startsWith("npm run check:fast")) return { status: 0 };
      const commit = git(cwd, "rev-parse", "HEAD");
      const rec = fields => score({ git: { commit, dirty: false }, ...fields });
      const m = JSON.parse(readFileSync(join(cwd, "model.json"), "utf8"));
      const dir = join(cwd, "dist/scores");
      if (DEFAULT_SCORES.includes(command)) {
        appendScores([rec({ check: "discovery", tool: "voice", metric: command.includes("--holdout") ? "holdout_top1_rate" : "top1_rate",
          value: 0.8, unit: "ratio", better: "higher" })], { dir });
        return { status: 0 };
      }
      if (command === TUNE) {
        appendScores([rec({ check: "bench.clean-contacts", tool: "clean-contacts", metric: "pair_f1.messy", value: m.tune, unit: "ratio", better: "higher" }),
          rec({ check: "guard.bench.clean-contacts", tool: "clean-contacts", metric: "pair_f1.easy", value: 0.97, unit: "ratio", better: "higher" })], { dir });
        mkdirSync(join(cwd, "dist/bench-4621"), { recursive: true });
        writeFileSync(join(cwd, "dist/bench-4621/results.json"), JSON.stringify({ cases: [{ name: "messy", score: m.tune }] }));
        mkdirSync(join(cwd, "dist/guard-4621"), { recursive: true });
        writeFileSync(join(cwd, "dist/guard-4621/results.json"), JSON.stringify({ cases: [{ name: "messy", score: 0.123456 }] }));
        return { status: 0 };
      }
      if (command === GUARD) {
        mkdirSync(join(cwd, "dist/guard-4621"), { recursive: true });
        writeFileSync(join(cwd, "dist/guard-4621/results.json"), JSON.stringify({ cases: [{ name: "messy", score: m.guard }] }));
        if (guardWrites[side]) appendScores([rec({ check: "guard.bench.clean-contacts", tool: "clean-contacts", metric: "pair_f1.messy", value: m.guard, unit: "ratio", better: "higher" })], { dir });
        return { status: 0 };
      }
      return { status: 127 };
    },
    gh: () => ({ status: 0, stdout: "", stderr: "" }),
  };
}

function listAll(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true }).map(String);
}

const run = (ctx, deps, extra = {}) => runFix({ id: ID, root: ctx.repo, ledger: ctx.ledger, home: ctx.home, port: "4621",
  now: new Date("2026-12-18T12:00:00Z"), pr: false, extraScores: [TUNE], target: "bench.clean-contacts/pair_f1.messy", repeat: 2,
  targets: [TARGET], guard: TARGET.id, ...extra }, deps);

test("a fix that raises the tuning score but lowers a guard is a revert: guard regressed", () => {
  const ctx = setup();
  const deps = fakeDeps({ model: { tune: 0.9, guard: 0.3 } });
  const r = run(ctx, deps);
  assert.equal(r.code, EXIT.revert);
  assert.equal(r.step, "guards");
  assert.match(r.reason, /^guard regressed: guard\.bench\.clean-contacts pair_f1\.messy 0\.571 to 0\.3$/);
  assert.equal(r.compare.verdict, "keep", "the tuning scores alone would keep it");
  assert.deepEqual(r.target.rows.map(x => [x.base, x.head, x.improved]), [[0.556, 0.9, true]]);
  assert.equal(r.guards.held, false);
  assert.deepEqual(r.guards.rows.map(x => [x.check, x.metric, x.base, x.head, x.verdict]),
    [["guard.bench.clean-contacts", "pair_f1.messy", 0.571, 0.3, "regressed"]]);
  // The ledger keeps the verdict and the numbers, and the reverted entry waits out its cooldown.
  const e = readLedger(ctx.ledger).get(ID);
  assert.equal(e.status, "reverted");
  assert.equal(e.fix_run.guards_held, false);
  assert.equal(e.fix_run.step, "guards");
  assert.match(e.fix_run.reason, /^guard regressed/);
  assert.deepEqual(e.fix_run.guards.map(g => [g.metric, g.base, g.head, g.verdict]), [["pair_f1.messy", 0.571, 0.3, "regressed"]]);
  // Guard outputs are gone from the worktree kept for inspection.
  assert.ok(existsSync(r.worktree));
  assert.ok(!existsSync(join(r.worktree, "dist/guard-4621")));
  const summary = JSON.parse(readFileSync(join(r.run_dir, "summary.json"), "utf8"));
  assert.equal(summary.guards.held, false);
});

test("a fix that raises the tuning score and holds every guard is kept, with the guards in the pull request", () => {
  const ctx = setup();
  const r = run(ctx, fakeDeps({ model: { tune: 0.7, guard: 0.65 } }));
  assert.equal(r.code, EXIT.keep, r.reason);
  assert.equal(r.guards.held, true);
  assert.deepEqual(r.guards.rows.map(x => [x.base, x.head, x.verdict]), [[0.571, 0.65, "held"]]);
  const body = prBody({ ...r, brief: "# Fix brief", repro: null, scores: [...DEFAULT_SCORES, TUNE], repeat: 2 });
  assert.match(body, /\| Held-out guards of `contacts-messy` \(run after the agent stopped, never shown to it\) \| held: 1 of 1 \|/);
  assert.match(body, /## Held-out guards\n\n\| Verdict \| Check \| Tool \| Metric \| Base \| Head \| Tolerance \|/);
  assert.match(body, /\| held \| guard\.bench\.clean-contacts \| clean-contacts \| pair_f1\.messy \| 0\.571 \| 0\.65 \| 0 \|/);
  // A guard that only holds flat is held too: the bar is "no worse".
  const flat = run(setup(), fakeDeps({ model: { tune: 0.7, guard: 0.571 } }));
  assert.equal(flat.verdict, "keep", flat.reason);
});

test("a guard with no value on either side is a revert", () => {
  const head = run(setup(), fakeDeps({ model: { tune: 0.7, guard: 0.65 }, guardWrites: { base: true, head: false } }));
  assert.equal(head.verdict, "revert");
  assert.equal(head.step, "guards");
  assert.match(head.reason, /^guard unmeasured: guard\.bench\.clean-contacts pair_f1\.messy 0\.571 to -$/);
  const base = run(setup(), fakeDeps({ model: { tune: 0.7, guard: 0.65 }, guardWrites: { base: false, head: true } }));
  assert.equal(base.verdict, "revert");
  assert.equal(base.guards.rows[0].verdict, "unmeasured");
});

test("guard commands run on both sides only after the agent stopped, and only when everything else passed", () => {
  const deps = fakeDeps({ model: { tune: 0.9, guard: 0.3 } });
  run(setup(), deps);
  const agentAt = deps.calls.order.indexOf("agent");
  const guards = deps.calls.order.map((c, i) => [c, i]).filter(([c]) => c.startsWith(GUARD));
  assert.deepEqual(guards.map(([c]) => c), [GUARD + "@base", GUARD + "@head"]);
  assert.ok(guards.every(([, i]) => i > agentAt), "no guard command before the agent");
  assert.ok(guards.every(([, i]) => i > deps.calls.order.lastIndexOf(TUNE + "@head")), "guards run after the tuning scores");
  // A fix the tuning scores already revert never spends time on the guards.
  const none = fakeDeps({ model: { tune: 0.5, guard: 0.9 } });
  const r = run(setup(), none);
  assert.equal(r.step, "compare");
  assert.equal(r.guards, null);
  assert.ok(!none.calls.sh.some(([c]) => c === GUARD));
});

test("the agent never sees a guard record, a guard output, the guard command or a guard value", () => {
  const deps = fakeDeps({ model: { tune: 0.9, guard: 0.3 } });
  const r = run(setup(), deps);
  // dist/loop/base holds the base's tuning records and bench outputs only.
  assert.ok(deps.calls.seen.base.includes("bench-4621/results.json"), "bench outputs are copied for the agent");
  assert.ok(!deps.calls.seen.base.some(f => /guard/.test(f)), "no guard outputs in the base folder: " + deps.calls.seen.base.join(", "));
  const scoreFile = deps.calls.seen.base.find(f => f.startsWith("scores/") && f.endsWith(".jsonl"));
  const base = readFileSync(join(r.worktree, "dist/loop/base", scoreFile), "utf8");
  assert.match(base, /"bench\.clean-contacts"/);
  assert.doesNotMatch(base, /guard\./);
  const prompt = deps.calls.agent[0].prompt;
  assert.doesNotMatch(prompt, new RegExp(GUARD.replace(/[.]/g, "\\.")));
  assert.doesNotMatch(prompt, /0\.571|guard\.bench|0\.123456/);
  assert.match(prompt, /5\. A held-out guard built from other cases, scored the same way after you stop, is no worse than on the base\./);
  assert.match(prompt, /Do not read scripts\/bench\/guards\.mjs: they hold the held-out guard set/);
  // The agent's commands carry the sealed paths for check:fast.
  assert.deepEqual(deps.calls.agent[0].env, { [SEALED_ENV]: GUARD_FILE });
  // The comparison never saw the stray guard record the tuning command wrote.
  assert.ok(!r.compare.rows.some(x => x.check.startsWith("guard.")));
});

test("the fixer's settings deny Read and Edit on guard paths, in its worktree and the runner's checkouts", () => {
  const s = fixerSettings("/w/fix", { root: "/r/repo", sealed: [GUARD_FILE, "tests/holdout-v3/"], protect: ["scripts/bench/run.mjs"],
    home: "/h/loop", checkouts: ["/r/repo", "/r/runner"] });
  const deny = s.permissions.deny;
  for (const dir of ["/w/fix", "/r/repo", "/r/runner"]) {
    assert.ok(deny.includes(`Read(/${dir}/${GUARD_FILE})`), dir);
    assert.ok(deny.includes(`Read(/${dir}/tests/holdout-v3/**)`), dir);
  }
  assert.ok(deny.includes(`Edit(//w/fix/${GUARD_FILE})`));
  assert.ok(deny.includes("Edit(//w/fix/tests/holdout-v3/**)"));
  assert.ok(deny.includes("Edit(//w/fix/scripts/bench/run.mjs)"), "protected paths are not editable");
  // Other runs' logs and the score store hold guard values from earlier runs.
  assert.ok(deny.includes("Read(//h/loop/fix-runs/**)"));
  assert.ok(deny.includes("Read(//h/loop/scores/**)"));
  // Commands that name a sealed path (git show <rev>:<path> reads Git's objects), score the
  // sealed sets or run a bench guard.
  for (const rule of ["Bash(*guards.mjs*)", "Bash(*holdout-v3*)", "Bash(*--guard*)", "Bash(npm run check)", "Bash(npm run bench:discovery)"])
    assert.ok(deny.includes(rule), rule);
  assert.ok(!deny.includes("Bash(npm run check:fast)"));
  assert.deepEqual(s.env, { [SEALED_ENV]: GUARD_FILE + ",tests/holdout-v3/" });
  // A run without guards keeps the old settings.
  const plain = fixerSettings("/w/fix", { root: "/r/repo" });
  assert.ok(!plain.permissions.deny.some(d => d.startsWith("Read(")));
  assert.ok(!plain.env);
  assert.deepEqual(sealedTokens(["scripts/bench/guards.mjs", "tests/adversarial-v2/"]), ["guards.mjs", "adversarial-v2"]);
});

test("the run's settings file seals the guard paths and the gate refuses a fix that edits a protected path", () => {
  const ctx = setup();
  const deps = fakeDeps();
  deps.agent = opts => {
    deps.calls.agent.push(opts);
    writeFileSync(join(opts.cwd, GUARD_FILE), "export const GUARD_CONTACTS = [1];\n");
    return { status: 0, result: { type: "result", subtype: "success", is_error: false, num_turns: 1 } };
  };
  const r = run(ctx, deps);
  const settings = JSON.parse(readFileSync(deps.calls.agent[0].settings, "utf8"));
  assert.ok(settings.permissions.deny.includes(`Read(/${join(r.worktree, GUARD_FILE)})`));
  assert.ok(settings.permissions.deny.includes(`Read(/${join(ctx.home, "scores")}/**)`));
  assert.equal(r.verdict, "revert");
  assert.equal(r.step, "gate-files");
  assert.match(r.reason, /scripts\/bench\/guards\.mjs/);
  assert.ok(MEASURE_PATHS.includes(GUARD_FILE) && GATE_PATHS.includes(GUARD_FILE), "every run refuses an edit to the guard generator");
});

test("a score target's ledger entry names its guards by itself; --guard must name a target", () => {
  const ctx = setup({ entry: { target_id: "contacts-messy" } });
  const r = runFix({ id: ID, root: ctx.repo, ledger: ctx.ledger, home: ctx.home, port: "4621", now: new Date("2026-12-18T12:00:00Z"),
    pr: false, extraScores: [TUNE], target: "bench.clean-contacts/pair_f1.messy", repeat: 2, targets: [TARGET] },
  fakeDeps({ model: { tune: 0.9, guard: 0.3 } }));
  assert.equal(r.guard_target, "contacts-messy");
  assert.equal(r.step, "guards");
  assert.throws(() => run(setup(), fakeDeps(), { guard: "no-such-target" }), /--guard no-such-target is not a hill-climb target/);
  assert.equal(parseArgs(["x", "--guard", "contacts-messy-f1"]).guard, "contacts-messy-f1");
  assert.throws(() => parseArgs(["x", "--guard", "Bad Id"]), /--guard takes a target id/);
});

test("copyMeasurements drops guard records and guard outputs", () => {
  const dir = mkdtempSync(join(tmpdir(), "loop-fix-guards-copy-"));
  const dist = join(dir, "dist"), dest = join(dir, "out");
  mkdirSync(join(dist, "scores"), { recursive: true });
  mkdirSync(join(dist, "guard-9172"), { recursive: true });
  writeFileSync(join(dist, "guard-9172/results.json"), "{}");
  const rec = f => JSON.stringify(score({ git: { commit: "a".repeat(40), dirty: false }, unit: "ratio", better: "higher", value: 0.5, ...f }));
  writeFileSync(join(dist, "scores", "a".repeat(40) + ".jsonl"), [rec({ check: "bench.missing-receipts", tool: "missing-receipts", metric: "cell_f1.small" }),
    rec({ check: "guard.bench.missing-receipts", tool: "missing-receipts", metric: "cell_f1.small" }),
    rec({ check: "discovery", tool: "youtube", metric: "holdout_v3_top1_rate" })].join("\n") + "\n");
  copyMeasurements(dist, dest);
  assert.ok(!existsSync(join(dest, "guard-9172")));
  const kept = readFileSync(join(dest, "scores", "a".repeat(40) + ".jsonl"), "utf8").trim().split("\n").map(l => JSON.parse(l));
  assert.deepEqual(kept.map(r => r.check + "/" + r.metric), ["bench.missing-receipts/cell_f1.small"], "sealed discovery rates are guard records too");
});

test("loop:auto passes a guarded target through to loop:fix and its brief names no guard value", () => {
  const latest = new Map();
  const cands = targetCandidates(latest, TARGETS);
  const transcribe = cands.find(c => c.target === "transcribe-hard-wer");
  assert.equal(transcribe.guards, 1);
  const args = fixArgs(transcribe, {}, 9172);
  assert.deepEqual(args.slice(args.indexOf("--guard"), args.indexOf("--guard") + 2), ["--guard", "transcribe-hard-wer"]);
  const cutout = cands.find(c => c.target === "cutout-discovery");
  assert.equal(cutout.guards, 4);
  const brief = renderTargetBrief(cutout);
  assert.match(brief, /6\. Held out: 4 guard checks built from other cases/);
  assert.doesNotMatch(brief, /guard\.bench|--guard|guards\.mjs|114\.9|0\.767/);
  // A target without guards passes none.
  const bytes = cands.find(c => c.target === "voice-page-bytes");
  assert.equal(bytes.guards, 0);
  assert.ok(!fixArgs(bytes, {}, 9172).includes("--guard"));
  // loop:fix seals exactly the target's guard paths and protects its measuring stick.
  const t = TARGETS.find(x => x.id === "transcribe-hard-wer");
  assert.deepEqual(guardPaths(t), [GUARD_FILE]);
  assert.ok(protectedPaths(t).includes("scripts/bench/run.mjs"));
});

test("check:fast in the agent's sandbox skips the tests and check commands that read a sealed path", () => {
  const graph = depsGraph({});
  // a imports lib.mjs, which imports the guard file; b names a sealed set; c reads neither.
  const p = { mode: "selected", reasons: [], build: { needed: false }, uncovered: [],
    tests: [{ file: "tests/a.test.mjs", why: "x" }, { file: "tests/b.test.mjs", why: "x" }, { file: "tests/c.test.mjs", why: "x" }],
    checks: [{ id: "discovery", why: "x" }, { id: "metrics-smoke", why: "x" }] };
  const sources = { "tests/a.test.mjs": "import x from '../lib.mjs'", "tests/b.test.mjs": "loadFixtures('holdout-v3')", "tests/c.test.mjs": "ok" };
  const files = ["tests/a.test.mjs", "tests/b.test.mjs", "tests/c.test.mjs", "lib.mjs", GUARD_FILE, "tests/holdout-v3/youtube.json"];
  const sealed = sealPlan(p, [GUARD_FILE, "tests/holdout-v3/"], { graph: depsGraph({ "tests/a.test.mjs": ["lib.mjs"], "lib.mjs": [GUARD_FILE] }), files,
    source: f => sources[f] ?? "" });
  assert.deepEqual(sealed.tests.map(t => t.file), ["tests/c.test.mjs"]);
  const discovery = sealed.checks.find(c => c.id === "discovery");
  assert.ok(discovery.run.length > 0 && !discovery.run.some(a => a.includes("holdout-v3")));
  assert.equal(sealed.sealed.tests, 2);
  assert.equal(sealed.sealed.commands, 1);
  assert.deepEqual(sealPlan(p, [], { graph, files, source: () => "" }), p, "no sealed paths: the plan is unchanged");
  assert.deepEqual(sealedFrom({ [SEALED_ENV]: "a.mjs, tests/x/" }), ["a.mjs", "tests/x/"]);
});

// check-fast's graph as buildGraph returns it: edges, their reverse and directory references.
function depsGraph(imports) {
  const edges = new Map(Object.entries(imports).map(([f, list]) => [f, new Set(list)]));
  const reverse = new Map();
  for (const [from, tos] of edges) for (const to of tos) (reverse.get(to) ?? reverse.set(to, new Set()).get(to)).add(from);
  return { files: new Set(), edges, dirEdges: [], reverse };
}

test("gate commands never inherit the runner's own supervision variables", () => {
  // A Clean Contacts fix reaches tests/loop-auto.test.mjs, whose crash tests start loop:fix: with
  // LOOP_FIX_WORKER inherited, that loop:fix ran as a bare worker and the tests failed in the gate.
  const env = commandEnv({ QA_PORT: "9172" }, { PATH: "/bin", LOOP_FIX_WORKER: "1", LOOP_FIX_SUPERVISOR: "7", LOOP_FIX_PARENT: "8",
    LOOP_AUTO_RUN: "auto-x", TOOLDRAWER_LOOP_HOME: "/h" });
  assert.deepEqual(env, { PATH: "/bin", TOOLDRAWER_LOOP_HOME: "/h", QA_PORT: "9172" });
  const sh = defaultDeps().sh;
  const dir = mkdtempSync(join(tmpdir(), "loop-fix-env-"));
  const saved = process.env.LOOP_FIX_WORKER;
  process.env.LOOP_FIX_WORKER = "1";
  try { sh('echo "worker=${LOOP_FIX_WORKER:-none}"', { cwd: dir, env: {}, timeout: 10000, log: join(dir, "x.log") }); }
  finally { if (saved === undefined) delete process.env.LOOP_FIX_WORKER; else process.env.LOOP_FIX_WORKER = saved; }
  assert.equal(readFileSync(join(dir, "x.log"), "utf8").trim(), "worker=none");
});

test("text targets seal the panel checks and reject output loss before scoring or opening a PR", () => {
  const file = "tests/loop-text-output.test.mjs";
  assert.ok(GATE_PATHS.includes(file));
  for (const target of ["bench.transcribe-hard/wer_hard", "bench.translate-subtitles/chrf.hard"]) {
    const deps = fakeDeps({ model: { tune: 1, guard: 1 } });
    const sh = deps.sh;
    deps.sh = (cmd, opts) => {
      if (cmd !== "node --test " + file) return sh(cmd, opts);
      assert.equal(deps.calls.agent.length, 1);
      assert.ok(deps.calls.agent[0].env[SEALED_ENV].split(",").includes(file));
      return { status: 1 };
    };
    const r = run(setup(), deps, { target });
    assert.equal(r.step, "text-output");
    assert.equal(r.verdict, "revert");
    assert.equal(r.gates.text_output, "fail");
    assert.equal(r.pr, null);
    assert.equal(r.compare, null);
  }
});
