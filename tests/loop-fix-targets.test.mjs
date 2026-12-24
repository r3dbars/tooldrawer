// loop:fix on hill-climb score targets: no repro, repeated noisy scores, a target score judged by
// noise rather than its regression budget, and measurement files a fix may not touch.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, existsSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { runFix, defaultDeps, parseArgs, fixerSettings, fixerPrompt, targetMoves, splitTarget, prBody, EXIT, DEFAULT_SCORES,
  GATE_PATHS, MEASURE_PATHS, MIN_TARGET_GAIN, ALLOW_BASH, modelCache, shareModelCache } from "../scripts/loop/fix.mjs";
import { readLedger } from "../scripts/loop/triage.mjs";
import { score, appendScores } from "../scripts/loop/contracts.mjs";

const ID = "panel-bytes";
const BYTES = "node bench-bytes.mjs";
const TARGET = "mcp-perf/server.mcp.resources_read.gzip_bytes";
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "loop-fix-targets-"));
  after(() => rmSync(dir, { recursive: true, force: true }));
  const origin = join(dir, "origin.git"), repo = join(dir, "repo"), home = join(dir, "home");
  git(dir, "init", "-q", "--bare", "-b", "dev", origin);
  git(dir, "init", "-q", "-b", "dev", repo);
  git(repo, "config", "user.email", "dev@example.com");
  git(repo, "config", "user.name", "Example Dev");
  writeFileSync(join(repo, "panel.txt"), "100000\n");
  mkdirSync(join(repo, "tests/queries"), { recursive: true });
  writeFileSync(join(repo, "tests/queries/voice.json"), "[]\n");
  writeFileSync(join(repo, ".gitignore"), "dist/\nnode_modules\n");
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "base");
  git(repo, "remote", "add", "origin", origin);
  git(repo, "push", "-q", "origin", "dev");
  mkdirSync(join(repo, "dist/loop/briefs"), { recursive: true });
  // A score target's brief: its Reproduce section has no npm run command.
  writeFileSync(join(repo, "dist/loop/briefs", ID + ".md"), "# Fix brief: " + ID + "\n\n## Reproduce\n\nThe runner measures the panel bytes.\n");
  const ledger = join(home, "ledger.jsonl");
  mkdirSync(home, { recursive: true });
  writeFileSync(ledger, JSON.stringify({ v: 1, id: ID, status: "brief_written", metric: "score_target", cohort: {}, severity: "low",
    first_seen: "2026-12-18T00:00:00.000Z", last_seen: "2026-12-18T00:00:00.000Z", brief: "dist/loop/briefs/" + ID + ".md" }) + "\n");
  return { dir, origin, repo, home, ledger };
}

// The agent writes panel.txt (or edits what `edit` names). The bytes score reads panel.txt; a
// timing score on the same command draws from `timing[side]` in turn, so tests control the noise.
function fakeDeps({ panel = "97000", edit, timing = { base: [5], head: [5] }, timeouts = {}, bytesExit = {} } = {}) {
  const calls = { sh: [], agent: [] };
  const draws = { base: 0, head: 0 };
  return {
    calls,
    ...defaultDeps(),
    install: () => {},
    agent: opts => {
      calls.agent.push(opts);
      if (edit) edit(opts.cwd);
      else if (panel !== null) writeFileSync(join(opts.cwd, "panel.txt"), panel + "\n");
      return { status: 0, result: { type: "result", subtype: "success", is_error: false, num_turns: 3, total_cost_usd: 0.4, result: "Trimmed the panel." } };
    },
    sh: (command, { cwd }) => {
      const side = cwd.endsWith("-base") ? "base" : "head";
      calls.sh.push([command, side]);
      if (timeouts[command]) return { status: 1, timedOut: true };
      if (command.startsWith("npm run check:fast")) return { status: 0 };
      const commit = git(cwd, "rev-parse", "HEAD");
      const rec = fields => score({ git: { commit, dirty: false }, ...fields });
      // These scores are about the throwaway repo, so appendScores need not ask git about this checkout.
      const out = { dir: join(cwd, "dist/scores"), guard: records => ({ records, moved: false }) };
      if (DEFAULT_SCORES.includes(command)) {
        appendScores([rec({ check: "discovery", tool: "voice", metric: command.includes("--holdout") ? "holdout_top1_rate" : "top1_rate",
          value: 0.8, unit: "ratio", better: "higher" })], out);
        return { status: 0 };
      }
      if (command === BYTES) {
        const list = timing[side];
        const ms = list[draws[side]++ % list.length];
        appendScores([
          rec({ check: "mcp-perf", tool: null, metric: "server.mcp.resources_read.gzip_bytes", value: Number(readFileSync(join(cwd, "panel.txt"), "utf8")), unit: "bytes", better: "lower" }),
          rec({ check: "mcp-perf", tool: null, metric: "server.mcp.resources_read.cold_ms", value: ms, unit: "ms", better: "lower" }),
        ], out);
        return { status: bytesExit[side] ?? 0 };
      }
      return { status: 127 };
    },
    gh: () => ({ status: 0, stdout: "", stderr: "" }),
  };
}

const run = (ctx, deps, extra = {}) => runFix({ id: ID, root: ctx.repo, ledger: ctx.ledger, home: ctx.home, port: "4621",
  now: new Date("2026-12-18T12:00:00Z"), pr: false, extraScores: [BYTES], ...extra }, deps);

test("a score target runs without a repro command and is judged by its scores alone", () => {
  const ctx = setup();
  const deps = fakeDeps({ panel: "80000" });
  const r = run(ctx, deps);
  assert.equal(r.code, EXIT.keep, r.reason);
  assert.deepEqual(r.gates.repro, { command: null, head: "none", base: "none" });
  assert.ok(!deps.calls.sh.some(([c]) => c.startsWith("npm run bench")), "no repro ran");
  assert.match(deps.calls.agent[0].prompt, /No repro command: this is a score target/);
  assert.equal(r.compare.counts.improved, 1, "a 20% cut clears the measured bytes budget");
  // A field finding without a repro still needs one.
  assert.throws(() => run(setup(), fakeDeps(), { extraScores: [] }), /no runnable repro command/);
});

test("--repeat alternates the sides so load lands on both, and compare reads the repeats as one median", () => {
  const ctx = setup();
  const deps = fakeDeps({ panel: "80000", timing: { base: [5, 6, 5], head: [5, 5, 6] } });
  const r = run(ctx, deps, { repeat: 3 });
  assert.equal(r.code, EXIT.keep, r.reason);
  const order = deps.calls.sh.filter(([c]) => c === BYTES).map(([, side]) => side);
  assert.deepEqual(order, ["base", "head", "base", "head", "base", "head"]);
  const row = r.compare.rows.find(x => x.metric === "server.mcp.resources_read.gzip_bytes");
  assert.equal(row.n_base, 3);
  assert.equal(row.n_head, 3);
});

test("a repeated size gain can count without a compare improvement, a single observation cannot", () => {
  const rec = (commit, value) => score({ check: "c", tool: null, metric: "m", value, unit: "bytes", better: "lower", git: { commit, dirty: false } });
  const base = rec("aaaaaaa", 100000), head = rec("bbbbbbb", 97000);
  assert.equal(targetMoves([base], [head], "c/m")[0].improved, false);
  assert.equal(targetMoves([base, base], [head, head], "c/m")[0].improved, true);
  const kept = run(setup(), fakeDeps(), { target: TARGET, repeat: 3 });
  assert.equal(kept.verdict, "keep", kept.reason);
  assert.equal(kept.compare.counts.improved, 1, "the measured size budget also detects this reduction");
  assert.deepEqual(kept.target.rows.map(r => [r.base, r.head, r.noise, r.improved]), [[100000, 97000, 0, true]]);
  const body = prBody({ ...kept, brief: "# Fix brief", repro: null, scores: [BYTES], repeat: 3 });
  assert.match(body, /\| Repro \| none: a score target \|/);
  assert.match(body, /3 times each/);
  const e = readLedger(setup().ledger).get(ID);
  assert.equal(e.status, "brief_written");
});

test("a noisy target does not count as improved when its move is inside the spread between repeats", () => {
  const ctx = setup();
  // The target is a timing here: base 10, 14, 6 ms; head 9, 13, 5 ms. The 1 ms move is noise.
  const r = run(ctx, fakeDeps({ panel: "99999", timing: { base: [10, 14, 6], head: [9, 13, 5] } }),
    { target: "mcp-perf/server.mcp.resources_read.cold_ms", repeat: 3 });
  assert.equal(r.verdict, "revert");
  assert.equal(r.step, "improvement");
  assert.equal(r.target.rows[0].improved, false);
  assert.ok(r.target.rows[0].noise > 1);
  const drift = run(setup(), fakeDeps({ timing: { base: [10], head: [7] } }),
    { target: "mcp-perf/server.mcp.resources_read.cold_ms", repeat: 3 });
  assert.equal(drift.verdict, "revert", "steady repeats still have to clear measured session drift");
});

test("no-op control: a comment-only change on a noisy machine comes out REVERT, never KEEP", () => {
  for (const repeat of [1, 3]) {
    const ctx = setup();
    const deps = fakeDeps({ edit: cwd => writeFileSync(join(cwd, "notes.txt"), "a comment\n"), timing: { base: [5, 7, 5.5], head: [6, 5, 7] } });
    const r = run(ctx, deps, { target: TARGET, repeat });
    assert.equal(r.verdict, "revert", `repeat ${repeat}: ${r.reason}`);
    assert.ok(["improvement", "compare"].includes(r.step), r.step);
    assert.equal(readLedger(ctx.ledger).get(ID).fix_run.verdict, "revert");
  }
});

test("a fix that edits the measurement (queries, references, fixtures, scoring) is refused", () => {
  for (const p of ["tests/queries/", "tests/discovery-bench.mjs", "scripts/bench/references/", "scripts/bench/tasks/", "scripts/bench/tool-fixtures.mjs", "scripts/bench/run.mjs"])
    assert.ok(MEASURE_PATHS.includes(p) && GATE_PATHS.includes(p), p);
  assert.ok(GATE_PATHS.includes("scripts/bench/browser.mjs"), "it holds the scoring dispatch");
  assert.ok(!GATE_PATHS.includes("scripts/bench/models.mjs"), "model adapters stay editable");
  const ctx = setup();
  const r = run(ctx, fakeDeps({ edit: cwd => writeFileSync(join(cwd, "tests/queries/voice.json"), '["make it say hello"]\n') }));
  assert.equal(r.verdict, "revert");
  assert.equal(r.step, "gate-files");
  assert.match(r.reason, /tests\/queries\/voice\.json/);
  const deny = fixerSettings("/w").permissions.deny;
  assert.ok(deny.includes("Edit(//w/tests/queries/**)"));
  assert.ok(deny.includes("Edit(//w/scripts/bench/references.mjs)"));
  assert.match(fixerPrompt({ brief: "", worktree: "/w", base: "abc", repro: null, scores: [], id: ID }), /tests\/queries\//);
});

test("a score command that runs past the step timeout stops the run as broken", () => {
  const ctx = setup();
  const r = run(ctx, fakeDeps({ timeouts: { [BYTES]: true } }), { stepTimeoutMin: 7 });
  assert.equal(r.verdict, "broken");
  assert.equal(r.step, "scores");
  assert.match(r.reason, /timed out on base after 7 min/);
});

test("target and repeat options parse and validate", () => {
  const o = parseArgs(["x", "--repeat", "3", "--target", TARGET, "--step-timeout-min", "45"]);
  assert.equal(o.repeat, 3);
  assert.equal(o.target, TARGET);
  assert.equal(o.stepTimeoutMin, 45);
  assert.throws(() => parseArgs(["x", "--repeat", "0"]), /repeat must be a positive number/);
  assert.deepEqual(splitTarget("bench.cutout-hard/boundary_f.hair"), ["bench.cutout-hard", "boundary_f.hair"]);
  assert.throws(() => splitTarget("boundary_f.hair"), /--target must be/);
  assert.throws(() => run(setup(), fakeDeps(), { repeat: 12 }), /--repeat must be a whole number from 1 to 9/);
  assert.throws(() => run(setup(), fakeDeps(), { target: "nope" }), /--target must be/);
  // Rows need the target on both sides.
  const rec = (commit, v) => score({ check: "c", tool: null, metric: "m", value: v, unit: "ms", better: "lower", git: { commit, dirty: false } });
  assert.deepEqual(targetMoves([rec("aaaaaaa", 3)], [], "c/m"), []);
});

test("a repro that is also a score command is judged by the score run, not run twice more", () => {
  const ctx = setup();
  const deps = fakeDeps({ panel: "80000" });
  const r = run(ctx, deps, { repro: "npm run bytes", extraScores: ["npm run bytes"], repeat: 2 });
  // "npm run bytes" is unknown to the fake, so it exits 127 on both sides: the repro fails on head.
  assert.equal(r.verdict, "revert");
  assert.equal(r.step, "repro");
  assert.deepEqual(r.gates.repro, { command: "npm run bytes", head: "fail", base: "fail", from_scores: true });
  assert.equal(deps.calls.sh.filter(([c]) => c === "npm run bytes").length, 4, "two repeats a side, no extra repro runs");

  // The score command's exit on each side is the repro result: base failed, head passes.
  const d2 = fakeDeps({ panel: "80000", bytesExit: { base: 1 } });
  const fixed = run(setup(), d2, { repro: "npm run bytes", extraScores: [BYTES] });
  assert.equal(fixed.gates.repro.from_scores, undefined, "a repro that is not a score command runs on its own");
  assert.equal(d2.calls.sh.filter(([c]) => c === "npm run bytes").length, 2);
});

test("no-op control: timings that drift the better way once a side are not evidence of a fix", () => {
  // Seen on the shared Mac: a comment-only change, one mcp-perf run a side, 96 timings "improved"
  // past their 10% budget and none regressed in one draw. That must not be a KEEP.
  const comment = cwd => writeFileSync(join(cwd, "notes.txt"), "a comment\n");
  // Two and a half times as fast: past the 96% allowance for MCP timings.
  const r = run(setup(), fakeDeps({ edit: comment, timing: { base: [10], head: [4] } }));
  assert.equal(r.compare.counts.improved, 1, "compare sees the drift");
  assert.equal(r.compare.counts.regressed, 0);
  assert.equal(r.verdict, "revert");
  assert.equal(r.step, "improvement");
  assert.match(r.reason, /timings measured once a side do not count/);
  // Repeated, a timing move the better way does count when it clears budget and spread.
  const kept = run(setup(), fakeDeps({ edit: comment, timing: { base: [10, 10.1, 10], head: [4, 4, 4.1] } }), { repeat: 3 });
  assert.equal(kept.verdict, "keep", kept.reason);
  assert.deepEqual(kept.evidence, [kept.compare.rows.find(x => x.status === "improved").key]);
});

test("with --target, only the target's own move is evidence", () => {
  const comment = cwd => writeFileSync(join(cwd, "notes.txt"), "a comment\n");
  const r = run(setup(), fakeDeps({ edit: comment, timing: { base: [10, 10.1, 10], head: [4, 4, 4.1] } }), { repeat: 3, target: TARGET });
  assert.equal(r.compare.counts.improved, 1, "a timing improved");
  assert.equal(r.verdict, "revert", "but it is not the target");
  assert.equal(r.step, "improvement");
  assert.match(r.reason, /the target mcp-perf\/server\.mcp\.resources_read\.gzip_bytes did not move/);
  // The target is reported even when compare reverts.
  const reg = run(setup(), fakeDeps({ timing: { base: [5, 5, 5], head: [12, 12, 12] } }), { repeat: 3, target: TARGET });
  assert.equal(reg.step, "compare");
  assert.equal(reg.target.rows[0].improved, true);
});

test("a target move under the minimum gain is not evidence, however steady", () => {
  // A no-op comment moved the real chat panel by one byte; repeats agree to the byte.
  const r = run(setup(), fakeDeps({ panel: "99999" }), { repeat: 3, target: TARGET });
  assert.equal(r.verdict, "revert");
  assert.equal(r.step, "improvement");
  assert.deepEqual(r.target.rows.map(x => [x.delta, x.noise, x.improved]), [[-1, 0, false]]);
  const just = run(setup(), fakeDeps({ panel: String(100000 * (1 - MIN_TARGET_GAIN)) }), { repeat: 3, target: TARGET });
  assert.equal(just.verdict, "keep", just.reason);
  // A fixer's real 0.37% build change on the chat panel clears the default floor; --min-gain raises it.
  assert.equal(run(setup(), fakeDeps({ panel: "99630" }), { repeat: 3, target: TARGET }).verdict, "keep");
  const ctx = setup();
  const strict = run(ctx, fakeDeps({ panel: "99630" }), { repeat: 3, target: TARGET, minGain: 0.01 });
  assert.equal(strict.verdict, "revert");
  assert.match(strict.reason, /beyond noise and 1%/);
  const entry = readLedger(ctx.ledger).get(ID);
  assert.equal(entry.fix_run.reason, strict.reason);
  assert.equal(entry.history.at(-1).note, strict.reason);
  assert.equal(parseArgs(["x", "--min-gain", "0.01"]).minGain, 0.01);
  assert.throws(() => run(setup(), fakeDeps(), { minGain: 2 }), /--min-gain must be a fraction/);
});

test("compare uses the repo's budgets: loop:fix takes no budgets file and no extra protected paths", () => {
  // budgets.mjs holds the noise budgets every run uses; a caller cannot loosen the gate.
  assert.throws(() => parseArgs(["x", "--budgets", "b.mjs"]), /Unknown option --budgets/);
  // MEASURE_PATHS is the one list of measuring sticks; every discovery query set is in it.
  assert.throws(() => parseArgs(["x", "--protect", "scripts/bench/"]), /Unknown option --protect/);
  for (const set of ["queries", "holdout", "holdout-v3", "adversarial", "dev-2"]) assert.ok(MEASURE_PATHS.includes(`tests/${set}/`), set);
});

test("the fixer may copy a shared file into the CLI package, as check:fast requires", () => {
  assert.ok(ALLOW_BASH.includes("node scripts/sync-cli-shared.mjs"));
  assert.ok(fixerSettings("/w").permissions.allow.includes("Bash(node scripts/sync-cli-shared.mjs)"));
  assert.match(fixerPrompt({ brief: "", worktree: "/w", base: "abc", repro: null, scores: [], id: ID }), /node scripts\/sync-cli-shared\.mjs/);
});

test("with --target the runner measures the base first and hands the agent its outputs", () => {
  const ctx = setup();
  let seen = null;
  const deps = fakeDeps({ edit: cwd => {
    const dir = join(cwd, "dist/loop/base/scores");
    seen = existsSync(dir) ? readdirSync(dir) : [];
    writeFileSync(join(cwd, "panel.txt"), "90000\n");
  } });
  const r = run(ctx, deps, { target: TARGET, repeat: 2 });
  assert.equal(r.verdict, "keep", r.reason);
  assert.equal(seen.length, 1, "the base's score records were in the worktree when the agent ran");
  assert.match(deps.calls.agent[0].prompt, /measured the base before you started: `dist\/loop\/base\/`/);
  // One measuring run, then the gate's two repeats a side, which start from scratch.
  assert.deepEqual(deps.calls.sh.filter(([c]) => c === BYTES).map(([, side]) => side), ["base", "base", "head", "base", "head"]);
  assert.equal(r.compare.rows.find(x => x.metric.endsWith("gzip_bytes")).n_base, 2);
  // Without a target nothing is measured early.
  const plain = fakeDeps({ panel: "80000" });
  run(setup(), plain);
  assert.doesNotMatch(plain.calls.agent[0].prompt, /measured the base/);
});

test("every measurement path exists, so a rename cannot quietly open the gate", () => {
  const root = fileURLToPath(new URL("..", import.meta.url));
  for (const p of MEASURE_PATHS) assert.ok(existsSync(join(root, p)), p);
});

test("worktrees share the content-addressed model cache, so model tests run instead of skipping", () => {
  const ctx = setup();
  const git2 = (cwd, ...args) => git(cwd, ...args);
  // Nothing anywhere: no cache, and no link.
  assert.equal(modelCache({ root: ctx.repo, env: {}, git: git2 }), null);
  // The main checkout's cache is found from a linked worktree.
  mkdirSync(join(ctx.repo, "dist/qa-models"), { recursive: true });
  writeFileSync(join(ctx.repo, "dist/qa-models", "a".repeat(64) + ".bin"), "model");
  const wt = join(ctx.dir, "wt");
  git(ctx.repo, "worktree", "add", "-q", "--detach", wt, "HEAD");
  assert.equal(modelCache({ root: wt, env: {}, git: git2 }), realpathSync(join(ctx.repo, "dist/qa-models")));
  // TOOLDRAWER_MODEL_CACHE wins.
  const other = join(ctx.dir, "cache");
  mkdirSync(other);
  writeFileSync(join(other, "b".repeat(64) + ".bin"), "model");
  assert.equal(modelCache({ root: wt, env: { TOOLDRAWER_MODEL_CACHE: other }, git: git2 }), other);
  // The link reads through, and an existing folder is left alone.
  assert.equal(shareModelCache(wt, other), other);
  assert.equal(readFileSync(join(wt, "dist/qa-models", "b".repeat(64) + ".bin"), "utf8"), "model");
  assert.equal(shareModelCache(wt, other), null);
  assert.equal(shareModelCache(join(ctx.dir, "nowhere"), null), null);
});
