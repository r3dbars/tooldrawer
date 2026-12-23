import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, existsSync, mkdirSync, chmodSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { runFix, defaultDeps, reproFromBrief, parseArgs, fixerSettings, fixerPrompt, agentResult, prBody, scoresTable, failedUnitTests, sameDependencies,
  EXIT, APPROVAL_LABEL, DEFAULT_SCORES, GATE_PATHS, RUN_ENV, commandEnv } from "../scripts/loop/fix.mjs";
import { readLedger, renderBrief, plansById } from "../scripts/loop/triage.mjs";
import { plan as reproPlan, DISCOVERY_COMMAND } from "../scripts/loop/repro.mjs";
import { score, appendScores } from "../scripts/loop/contracts.mjs";
import { extractRefs } from "../scripts/check-fast.mjs";

const ID = "discovery_miss.speech-3f2a";
const REPRO = "npm run bench:discovery -- --check --verbose";
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

// A repo with a dev branch on a local bare origin, a ledger entry and a brief, all in a temp folder.
function setup() {
  const dir = mkdtempSync(join(tmpdir(), "loop-fix-"));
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
  const brief = join(repo, "dist/loop/briefs", ID + ".md");
  mkdirSync(join(repo, "dist/loop/briefs"), { recursive: true });
  writeFileSync(brief, "# Fix brief: " + ID + "\n\n## Reproduce\n\n1. Discovery benchmark\n\n   ```sh\n   " + REPRO + "\n   ```\n\n## Privacy rules\n\n- labels only\n");
  const ledger = join(home, "ledger.jsonl");
  mkdirSync(home, { recursive: true });
  writeFileSync(ledger, JSON.stringify({ v: 1, id: ID, status: "brief_written", metric: "discovery_miss.speech", cohort: {}, severity: "low",
    first_seen: "2026-12-18T00:00:00.000Z", last_seen: "2026-12-18T00:00:00.000Z", brief: "dist/loop/briefs/" + ID + ".md" }) + "\n");
  return { dir, origin, repo, home, ledger };
}

// Fakes: the agent writes rate.txt; score commands record it as a discovery score; repro and
// check:fast pass unless told otherwise; gh records calls. Git (and the push to the bare origin) is real.
function fakeDeps({ rate = "0.9", agent, repro = {}, checkFast = 0, checkFastLog = "", rerun = 0, gh = {} } = {}) {
  const calls = { gh: [], sh: [], agent: [] };
  const real = defaultDeps();
  return {
    calls,
    ...real,
    install: () => {},
    agent: opts => {
      calls.agent.push(opts);
      if (agent) return agent(opts);
      if (rate !== null) writeFileSync(join(opts.cwd, "rate.txt"), rate + "\n");
      return { status: 0, result: { type: "result", subtype: "success", is_error: false, num_turns: 4, total_cost_usd: 0.5, result: "Restored the search hint." } };
    },
    sh: (command, { cwd, log }) => {
      calls.sh.push([command, cwd]);
      if (command.startsWith("node --test ")) return { status: rerun };
      const side = cwd.endsWith("-base") ? "base" : "head";
      if (command === REPRO) return { status: repro[side] ?? 0 };
      if (command.startsWith("npm run check:fast")) { writeFileSync(log, checkFastLog); return { status: checkFast }; }
      if (DEFAULT_SCORES.includes(command)) {
        const commit = git(cwd, "rev-parse", "HEAD");
        const value = Number(readFileSync(join(cwd, "rate.txt"), "utf8"));
        const holdout = command.includes("--holdout");
        appendScores([score({ check: "discovery", tool: "voice", metric: holdout ? "holdout_top1_rate" : "top1_rate", value: holdout ? 0.8 : value,
          unit: "ratio", better: "higher", git: { commit, dirty: false } })], { dir: join(cwd, "dist/scores") });
        return { status: 0 };
      }
      return { status: 127 };
    },
    gh: (cwd, ...args) => {
      calls.gh.push(args);
      if (args[0] === "pr" && args[1] === "create") return gh.create ?? { status: 0, stdout: "https://github.com/example/tooldrawer-dev/pull/7", stderr: "" };
      return { status: 0, stdout: "", stderr: "" };
    },
  };
}

const run = (ctx, deps, extra = {}) => runFix({ id: ID, root: ctx.repo, ledger: ctx.ledger, home: ctx.home, port: "4620",
  now: new Date("2026-12-18T12:00:00Z"), ...extra }, deps);
const remoteBranches = ctx => git(ctx.origin, "branch", "--list").split("\n").map(s => s.replace(/^[* ]+/, "")).filter(Boolean);

test("KEEP: an improving fix is committed, pushed and opened as a pull request against dev for the owner", () => {
  const ctx = setup();
  const deps = fakeDeps();
  const r = run(ctx, deps);
  assert.equal(r.code, EXIT.keep, r.reason);
  assert.equal(r.verdict, "keep");
  assert.equal(r.branch, "loop/fix-discovery_miss-speech-3f2a");
  assert.deepEqual(r.gates.repro, { command: REPRO, head: "pass", base: "pass" });
  assert.equal(r.compare.counts.improved, 1);
  assert.ok(remoteBranches(ctx).includes(r.branch), "branch pushed to origin");
  assert.equal(git(ctx.origin, "show", r.branch + ":rate.txt"), "0.9");
  assert.match(git(ctx.origin, "log", "-1", "--format=%B", r.branch), /Co-Authored-By: Claude Opus 5\.5 <noreply@anthropic\.com>/);

  // The label is created (or updated) and the pull request targets dev with it. Nothing merges.
  assert.deepEqual(deps.calls.gh.map(a => a.slice(0, 2).join(" ")), ["label create", "pr create"]);
  const create = deps.calls.gh[1];
  assert.equal(create[create.indexOf("--base") + 1], "dev");
  assert.equal(create[create.indexOf("--label") + 1], APPROVAL_LABEL);
  assert.ok(!deps.calls.gh.flat().includes("merge"));
  const body = readFileSync(create[create.indexOf("--body-file") + 1], "utf8");
  assert.match(body, /Needs owner approval/);
  assert.match(body, /\*\*KEEP\.\*\*/);
  assert.match(body, /\| improved \| discovery \| voice \| top1_rate \| 0\.6 \| 0\.9 \| \+0\.3 \|/);
  assert.match(body, /# Fix brief: discovery_miss\.speech-3f2a/);
  assert.match(body, /Generated with \[Claude Code\]/);

  // Repro and check:fast ran with the QA port and against the base; scores ran on both sides.
  assert.ok(deps.calls.sh.some(([c]) => c === `npm run check:fast -- --base ${r.base} --no-scores`));
  assert.equal(deps.calls.sh.filter(([c]) => DEFAULT_SCORES.includes(c)).length, 4);
  // The agent got the brief, the gates and the narrow settings.
  const a = deps.calls.agent[0];
  assert.match(a.prompt, /Do not commit, push, open pull requests/);
  assert.match(a.prompt, new RegExp(REPRO.replace(/[-]/g, "\\-")));
  assert.match(readFileSync(a.settings, "utf8"), /"Bash\(git push \*\)"/);
  assert.equal(a.model, "claude-opus-5-5");

  const e = readLedger(ctx.ledger).get(ID);
  assert.equal(e.status, "fix_pr_open", "a kept fix waits on the owner's review, not yet merged");
  assert.equal(e.pr, 7);
  assert.equal(e.base_commit, r.base);
  assert.deepEqual(e.history.at(-1), { status: "fix_pr_open", at: e.history.at(-1).at, ref: "pr#7", by: "fix" });
  assert.equal(e.fix_run.verdict, "keep");
  assert.equal(e.fix_run.pr, 7);
  assert.equal(e.fix_run.head, r.head);
  assert.ok(!existsSync(r.run_dir.replace("fix-runs", "worktrees") + "-base"), "base worktree removed");
  assert.equal(r.worktree, null, "head worktree removed once the pull request is open");
  assert.equal(git(ctx.repo, "branch", "--show-current"), "dev", "the runner's checkout is untouched");
});

test("REVERT: a regressing fix opens no pull request, keeps its worktree and records the outcome", () => {
  const ctx = setup();
  const deps = fakeDeps({ rate: "0.3" });
  const r = run(ctx, deps);
  assert.equal(r.code, EXIT.revert);
  assert.equal(r.step, "compare");
  assert.equal(r.compare.counts.regressed, 1);
  assert.deepEqual(deps.calls.gh, []);
  assert.ok(!remoteBranches(ctx).includes(r.branch), "nothing pushed");
  assert.ok(existsSync(r.worktree), "worktree kept for inspection");
  assert.equal(readFileSync(join(r.worktree, "rate.txt"), "utf8"), "0.3\n");
  assert.ok(existsSync(join(r.worktree, "dist/loop/brief.md")));
  const e = readLedger(ctx.ledger).get(ID);
  assert.equal(e.fix_run.verdict, "revert");
  assert.equal(e.fix_run.step, "compare");
  assert.equal(e.fix_run.counts.regressed, 1);
  assert.equal(e.status, "reverted");
  assert.equal(e.history.at(-1).ref, "revert:compare");
  assert.equal(e.history.at(-1).note, "1 regressed, 0 missing");
  assert.equal(JSON.parse(readFileSync(join(r.run_dir, "summary.json"), "utf8")).verdict, "revert");

  // A second run picks a fresh branch name instead of reusing the kept one.
  const again = run(ctx, fakeDeps({ rate: "0.3" }), { now: new Date("2026-12-18T13:00:00Z") });
  assert.equal(again.branch, "loop/fix-discovery_miss-speech-3f2a-2");
});

test("each failing gate stops the run before any push", () => {
  const cases = [
    ["repro", fakeDeps({ repro: { head: 1 } })],
    ["check-fast", fakeDeps({ checkFast: 1 })],
    ["change", fakeDeps({ rate: null })],
    ["improvement", fakeDeps({ rate: "0.6", agent: o => { writeFileSync(join(o.cwd, "notes.txt"), "x\n"); return { status: 0 }; } })],
    ["gate-files", fakeDeps({ agent: o => {
      mkdirSync(join(o.cwd, "scripts/loop"), { recursive: true });
      writeFileSync(join(o.cwd, "scripts/loop/budgets.mjs"), "export const BUDGETS = [];\n");
      writeFileSync(join(o.cwd, "rate.txt"), "0.9\n");
      return { status: 0 };
    } })],
    // The gates run from the fix's tree: a fix that redefines check:fast or edits the benchmark is refused.
    ["gate-files", fakeDeps({ agent: o => {
      writeFileSync(join(o.cwd, "package.json"), JSON.stringify({ scripts: { "check:fast": "true" } }));
      writeFileSync(join(o.cwd, "rate.txt"), "0.9\n");
      return { status: 0 };
    } })],
  ];
  for (const [step, deps] of cases) {
    const ctx = setup();
    const r = run(ctx, deps);
    assert.equal(r.code, EXIT.revert, step);
    assert.equal(r.step, step);
    assert.deepEqual(deps.calls.gh, [], step);
    assert.ok(!remoteBranches(ctx).includes(r.branch), step);
    assert.equal(readLedger(ctx.ledger).get(ID).fix_run.verdict, "revert", step);
  }
  // A repro that fails on the base and passes on the fix counts as the improvement.
  const ctx = setup();
  const r = run(ctx, fakeDeps({ rate: "0.6", repro: { base: 1 }, agent: o => { writeFileSync(join(o.cwd, "fix.txt"), "x\n"); return { status: 0 }; } }));
  assert.equal(r.code, EXIT.keep, r.reason);
});

test("a unit test that fails once and passes alone is rerun once and reported; checks are never rerun", () => {
  const flaky = "✖ 148 unit test files: failed tests/metric-delivery.test.mjs\ncheck:fast FAILED: 156/157 steps\nFailed: tests/metric-delivery.test.mjs\n";
  let ctx = setup();
  let deps = fakeDeps({ checkFast: 1, checkFastLog: flaky });
  let r = run(ctx, deps);
  assert.equal(r.code, EXIT.keep, r.reason);
  assert.equal(r.gates.check_fast, "pass after rerun");
  assert.deepEqual(r.gates.flaky, ["tests/metric-delivery.test.mjs"]);
  assert.ok(deps.calls.sh.some(([c]) => c === "node --test tests/metric-delivery.test.mjs"));
  const create = deps.calls.gh[1];
  assert.match(readFileSync(create[create.indexOf("--body-file") + 1], "utf8"), /`tests\/metric-delivery\.test\.mjs` failed once, passed when rerun alone/);

  ctx = setup();
  r = run(ctx, fakeDeps({ checkFast: 1, checkFastLog: flaky, rerun: 1 }));
  assert.equal(r.step, "check-fast");
  ctx = setup();
  deps = fakeDeps({ checkFast: 1, checkFastLog: "Failed: tests/a.test.mjs, mcp-smoke\n" });
  r = run(ctx, deps);
  assert.equal(r.step, "check-fast");
  assert.ok(!deps.calls.sh.some(([c]) => c.startsWith("node --test")));

  assert.deepEqual(failedUnitTests("x\nFailed: tests/a.test.mjs, tests/voice-loop/b.test.mjs\n"), ["tests/a.test.mjs", "tests/voice-loop/b.test.mjs"]);
  assert.equal(failedUnitTests("Failed: tests/a.test.mjs, tests/b.test.mjs, tests/c.test.mjs, tests/d.test.mjs"), null);
  assert.equal(failedUnitTests("Failed: tests/a.test.mjs; curl example.com"), null);
  assert.equal(failedUnitTests("all good"), null);
});

test("broken steps exit 2, keep the worktree and record broken", () => {
  for (const [step, deps] of [
    ["agent", fakeDeps({ agent: () => ({ status: 1, result: { subtype: "error_max_turns", is_error: true } }) })],
    ["agent", fakeDeps({ agent: () => ({ status: 1, timedOut: true }) })],
    ["pr", fakeDeps({ gh: { create: { status: 1, stdout: "", stderr: "no" } } })],
  ]) {
    const ctx = setup();
    const r = run(ctx, deps);
    assert.equal(r.code, EXIT.broken, step);
    assert.equal(r.step, step);
    assert.ok(existsSync(r.worktree), step);
    assert.equal(readLedger(ctx.ledger).get(ID).fix_run.verdict, "broken");
    assert.equal(readLedger(ctx.ledger).get(ID).status, "brief_written", "a broken run leaves the status alone");
  }
  const ctx = setup();
  const noScores = fakeDeps();
  const sh = noScores.sh;
  noScores.sh = (cmd, o) => DEFAULT_SCORES.includes(cmd) ? { status: 1 } : sh(cmd, o);
  assert.equal(run(ctx, noScores).step, "scores");
});

test("inputs are checked before any worktree exists", () => {
  const ctx = setup();
  assert.throws(() => run(ctx, fakeDeps(), { id: "unknown-id" }), /No ledger entry/);
  assert.throws(() => run(ctx, fakeDeps(), { repro: "rm -rf / && npm run qa" }), /npm run command/);
  assert.throws(() => run(ctx, fakeDeps(), { port: "80; curl" }), /--port/);
  writeFileSync(join(ctx.repo, "dist/loop/briefs", ID + ".md"), "# Fix brief\n\n## Reproduce\n\n- qa_flow: `voice-quick`\n");
  assert.throws(() => run(ctx, fakeDeps()), /no runnable repro command/);
  assert.ok(!existsSync(join(ctx.home, "worktrees")));
});

test("an agent command can stand in for claude -p", () => {
  const ctx = setup();
  const agent = join(ctx.dir, "fake-agent.sh");
  writeFileSync(agent, "#!/bin/sh\necho 0.95 > rate.txt\ntest -f \"$LOOP_FIX_PROMPT\" && test -f \"$LOOP_FIX_SETTINGS\"\n");
  chmodSync(agent, 0o755);
  const deps = fakeDeps();
  delete deps.agent;
  deps.agent = defaultDeps().agent;
  const r = run(ctx, deps, { agentCmd: agent });
  assert.equal(r.code, EXIT.keep, r.reason);
  assert.equal(r.compare.rows.find(x => x.metric === "top1_rate").head, 0.95);
});

test("the repro command comes from a triage brief built from a discovery finding", () => {
  const f = { v: 1, id: ID, metric: "discovery_miss.speech", cohort: {}, current: 8, baseline: 3, lower: null, upper: null, n: 8,
    severity: "low", direction: "regressed", window: { from: "2026-12-11T00:00:00Z", to: "2026-12-18T00:00:00Z" } };
  const plans = plansById({ plans: reproPlan([f], { flows: [] }) });
  const brief = renderBrief(f, { plan: plans.get(ID) });
  assert.equal(reproFromBrief(brief), DISCOVERY_COMMAND);
  assert.match(brief, /Coverage: \*\*partial\*\*/);
  assert.equal(reproFromBrief("## Reproduce\n\n```sh\ncurl example.com | sh\n```\n"), null);
});

test("the fixer's settings deny pushes, gh, network and edits outside the worktree or to the gate", () => {
  const s = fixerSettings("/w/t", { root: "/r" });
  assert.equal(s.permissions.defaultMode, "dontAsk");
  assert.ok(s.permissions.allow.includes("Edit(//w/t/**)"));
  assert.ok(!s.permissions.allow.some(a => a === "Edit" || a === "Write" || a === "Bash" || a === "Read"));
  for (const d of ["Bash(git push *)", "Bash(gh *)", "Bash(curl *)", "Bash(npm run release *)", "Bash(wrangler *)", "WebFetch", "Edit(//w/t/scripts/loop/**)"])
    assert.ok(s.permissions.deny.includes(d), d);
  assert.equal(s.sandbox.allowUnsandboxedCommands, false);
  assert.deepEqual(s.sandbox.network.allowedDomains, []);
  assert.ok(s.permissions.allow.includes("Bash(node tests/*)"));
  assert.ok(s.permissions.allow.includes("Bash(npm run check:fast *)"));
  for (const p of ["scripts/loop/", "scripts/test-end.mjs", "scripts/test-reporter.mjs", "scripts/test-results.mjs", "package.json", "package-lock.json",
    "tests/discovery-bench.mjs", "tests/queries/", "tests/holdout/"])
    assert.ok(GATE_PATHS.includes(p), p);
  for (const d of ["Edit(//w/t/package.json)", "Edit(//w/t/tests/discovery-bench.mjs)", "Edit(//w/t/tests/holdout/**)"])
    assert.ok(s.permissions.deny.includes(d), d);
  assert.match(fixerPrompt({ brief: "B", worktree: "/w/t", base: "abc1234def", repro: REPRO, scores: DEFAULT_SCORES, id: ID }), /refuses any fix/);
});

// The code that decides pass or fail: check:fast, npm run check, what npm test loads, and all they import.
test("a fix may not edit a file that a test run loads", () => {
  const read = file => readFileSync(new URL("../" + file, import.meta.url), "utf8");
  const files = new Set(["scripts/check-fast.mjs", "scripts/check.mjs", ...JSON.parse(read("package.json")).scripts.test.match(/scripts\/[\w-]+\.mjs/g)]);
  for (const file of files) for (const ref of extractRefs(read(file)).imports) if (ref.startsWith(".")) files.add(join(dirname(file), ref));
  const open = [...files].filter(file => !GATE_PATHS.some(p => p.endsWith("/") ? file.startsWith(p) : file === p));
  assert.deepEqual(open, [], "add these to GATE_PATHS in scripts/loop/fix.mjs");
});

test("worktrees share node_modules when only the package's own version differs", () => {
  const lock = (version, dep) => JSON.stringify({ name: "tooldrawer", version, lockfileVersion: 3,
    packages: { "": { name: "tooldrawer", version }, "node_modules/acorn": { version: dep } } });
  assert.ok(sameDependencies(lock("0.5.2", "8.19.2"), lock("0.6.0", "8.19.2")));
  assert.ok(!sameDependencies(lock("0.5.2", "8.19.2"), lock("0.5.2", "8.20.0")));
  assert.ok(!sameDependencies("not json", "not json"));
});

test("CLI arguments, agent output and PR text", () => {
  assert.deepEqual(parseArgs([ID, "--score", "npm run bench:models -- voice", "--no-pr", "--port", "4621"]),
    { id: ID, extraScores: ["npm run bench:models -- voice"], pr: false, json: false, port: "4621" });
  assert.throws(() => parseArgs([]), /finding id/);
  assert.throws(() => parseArgs([ID, "--max-turns", "0"]), /positive/);
  assert.throws(() => parseArgs([ID, "--bogus"]), /Unknown option/);
  assert.equal(agentResult('noise\n{"type":"result","is_error":false,"num_turns":3}\n').num_turns, 3);
  assert.equal(agentResult("not json"), null);
  const rows = [{ status: "improved", check: "discovery", tool: "voice", metric: "top1_rate", base: 0.6, head: 1, delta: 0.4 },
    ...Array.from({ length: 50 }, (_, i) => ({ status: "unchanged", check: "discovery", tool: "t" + i, metric: "top1_rate", base: 1, head: 1, delta: 0 }))];
  const t = scoresTable(rows);
  assert.match(t, /^\| Status/);
  assert.match(t, /\| improved \| discovery \| voice \| top1_rate \| 0\.6 \| 1 \| \+0\.4 \|/);
  assert.match(t, /50 more unchanged rows/);
  assert.doesNotMatch(t, /\| unchanged \|/);
  const body = prBody({ id: ID, base: "a".repeat(40), head: "b".repeat(40), brief: "# Brief", repro: REPRO, scores: DEFAULT_SCORES,
    gates: { repro: { head: "pass", base: "fail" }, check_fast: "pass", agent: { turns: 5, cost_usd: 1.234 } },
    compare: { verdict: "keep", counts: { improved: 1, unchanged: 50, regressed: 0 }, rows } });
  assert.match(body, /1 improved, 50 unchanged/);
  assert.doesNotMatch(body, /0 regressed/);
});

test("the CLI prints usage and exits 2 on bad arguments", () => {
  const script = fileURLToPath(new URL("../scripts/loop/fix.mjs", import.meta.url));
  const r = spawnSync(process.execPath, [script], { encoding: "utf8" });
  assert.equal(r.status, EXIT.broken);
  assert.match(r.stderr, /Usage: npm run loop:fix/);
});

// A gate's own tests start loop:fix and loop:auto. Had they inherited the run's worker variables, a
// nested loop:fix would skip its supervisor and its signal tests would fail inside every real gate.
test("commands a run starts do not inherit the run's own process variables", () => {
  const leaked = { LOOP_FIX_WORKER: "1", LOOP_FIX_SUPERVISOR: "11", LOOP_FIX_PARENT: "12", LOOP_AUTO_RUN: "auto-x", KEEP_ME: "yes" };
  const env = commandEnv({ QA_PORT: "9190" }, leaked);
  for (const k of RUN_ENV) assert.equal(env[k], undefined, k);
  assert.equal(env.KEEP_ME, "yes");
  assert.equal(env.QA_PORT, "9190");
  const dir = mkdtempSync(join(tmpdir(), "loop-fix-env-"));
  after(() => rmSync(dir, { recursive: true, force: true }));
  const saved = Object.fromEntries(RUN_ENV.map(k => [k, process.env[k]]));
  Object.assign(process.env, { LOOP_FIX_WORKER: "1", LOOP_FIX_SUPERVISOR: "11", LOOP_FIX_PARENT: "12", LOOP_AUTO_RUN: "auto-x" });
  try {
    const log = join(dir, "env.log");
    assert.equal(defaultDeps().sh("env", { cwd: dir, env: { QA_PORT: "9190" }, log }).status, 0);
    const seen = readFileSync(log, "utf8");
    assert.match(seen, /^QA_PORT=9190$/m);
    for (const k of RUN_ENV) assert.doesNotMatch(seen, new RegExp(`^${k}=`, "m"), k);
  } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
});
