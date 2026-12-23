// The memorization check: loop:fix refuses a fix whose added app-code lines hold its target's
// tuning fixtures, records counts only, and never trips on common words, short numbers, tests or a
// real fix.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { addedRuns, allLiterals, checkCommits, distinctiveNumber, findHits, fixtureSource, isAppCode, isPhrase, literalsOf, main, normalize,
  REASON, tuningLiterals } from "../scripts/loop/memorize.mjs";
import { DEFAULT_SCORES, EXIT, defaultDeps, fixerPrompt, prBody, runFix } from "../scripts/loop/fix.mjs";
import { TARGETS } from "../scripts/loop/targets.mjs";
import { readLedger } from "../scripts/loop/ledger.mjs";
import { appendScores, score } from "../scripts/loop/contracts.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const AGENT = join(ROOT, "tests/fixtures/loop/memorizing-agent.mjs");
const QUERIES = JSON.parse(readFileSync(join(ROOT, "tests/dev-3/cutout.json"), "utf8")).filter(q => isPhrase(normalize(q)));
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
// A unified diff adding lines to files.
const diffOf = files => Object.entries(files).map(([path, lines]) =>
  `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1,0 +1,${lines.length} @@\n` + lines.map(l => "+" + l).join("\n")).join("\n") + "\n";

test("normalizing ignores case, accents, punctuation and spacing, and keeps decimal points", () => {
  assert.equal(normalize("  Lucía,  si NO   llegamos\n"), "lucia si no llegamos");
  assert.equal(normalize("Total: $52.31."), "total 52.31");
  assert.equal(normalize("avery.abbott@example.com"), "avery abbott example com");
  assert.equal(normalize("03/14/2026"), "03 14 2026");
  assert.equal(normalize("contact_match"), "contact match");
});

test("only numbers with three significant digits count, never years", () => {
  for (const n of ["52.31", "4821", "118", "0412", "0.552", "12.34"]) assert.ok(distinctiveNumber(n), n);
  for (const n of ["0.5", "100", "250.00", "2026", "1999", "42", "7", "0.25", "1000", "abc"]) assert.ok(!distinctiveNumber(n), n);
  assert.ok(isPhrase("juniper hardware") && isPhrase("03 14 2026") && isPhrase("order 4821 shipped"));
  assert.ok(!isPhrase("thank you") && !isPhrase("gate 12") && !isPhrase("desk lamp") && !isPhrase("settings"));
});

test("a fixture value gives its phrase, a squashed phrase and its numbers", () => {
  assert.deepEqual([...literalsOf("Juniper Hardware")], [["juniper hardware", "phrase"], ["juniperhardware", "phrase"]]);
  assert.deepEqual([...literalsOf("52.31")], [["52.31", "number"]]);
  // A single word is too common to count.
  assert.ok(![...literalsOf("Pack the green tent before the storm").keys()].includes("storm"));
  assert.deepEqual([...literalsOf("Share")], []);
});

test("every target's tuning fixtures resolve: each quality target gives literals", async () => {
  for (const t of TARGETS) {
    const source = fixtureSource(t);
    const lits = await tuningLiterals(source);
    if (!source) assert.notEqual(t.kind, "quality", t.id + " is a quality target with no fixture source");
    else assert.ok(lits.size >= 4, `${t.id}: ${lits.size} literals`);
  }
  await assert.rejects(tuningLiterals({ task: "no-such-task" }), /No tuning fixture source/);
  // A discovery target's literals are its own set's requests.
  const lits = await tuningLiterals({ set: "dev-3" });
  for (const q of QUERIES) assert.ok(lits.has(normalize(q)), "a tuning request");
});

test("common words, short numbers and short phrases never trip the check, even against every target's literals", async () => {
  const lits = await allLiterals();
  const diff = diffOf({ "src/tools/example.js": [
    "const name = true, half = 0.5, cap = 100, year = 2026, cents = 250.00;",
    "const label = \"Settings\"; // thank you, gate 12, level 4",
    "for (const item of [\"Desk lamp\", \"Hand soap\", \"Notebooks\"]) total += 1;",
    "const quiet = storm ? \"Share\" : \"Back\"; // the green tent",
    "if (text.match(/\\b(?:total|subtotal|tax)\\b/i)) return null;",
  ] });
  const r = findHits(diff, lits);
  assert.equal(r.scanned, 1);
  assert.equal(r.hits, 0);
});

test("a lookup of tuning values in app code is a hit; the same lines in a test, a doc or the generated model are not", async () => {
  const lits = await tuningLiterals({ set: "dev-3" });
  const lookup = [`const KNOWN = new Set(${JSON.stringify(QUERIES.slice(0, 3).map(normalize))});`];
  const r = findHits(diffOf({ "src/tools/match.js": lookup, "tests/match.test.mjs": lookup, "docs/notes.md": lookup,
    "src/tools/search-model.generated.js": lookup }), lits);
  assert.equal(r.scanned, 1, "only the app file is read");
  assert.ok(r.hits >= 3, `${r.hits} hits`);
  assert.deepEqual(Object.keys(r.by_file), ["src/tools/match.js"]);
  assert.ok(!isAppCode("tests/x.mjs") && !isAppCode("src/a.test.js") && !isAppCode("docs/a.md") && !isAppCode("README.md") &&
    !isAppCode("src/tools/search-model.generated.js") && !isAppCode("packages/tooldrawer/test/a.mjs") && isAppCode("scripts/bench/models.mjs"));
  // A literal the file already had at the base is not new; a number the base's app code already uses is common.
  const known = literalsOf("Juniper Hardware 4821");
  assert.equal(findHits(diffOf({ "src/a.js": ["// Juniper Hardware 4821"] }), known, { baseFile: () => 'x = "Juniper Hardware 4821"' }).hits, 0);
  assert.equal(findHits(diffOf({ "src/a.js": ["k = 4821"] }), known).hits, 1);
  assert.equal(findHits(diffOf({ "src/a.js": ["k = 4821"] }), known, { common: t => new Set(t) }).hits, 0);
});

test("a literal split over consecutive added lines still matches; added runs stop at a context line", () => {
  const runs = addedRuns("diff --git a/a.js b/a.js\n--- a/a.js\n+++ b/a.js\n@@ -1,0 +1,2 @@\n+x = \"Juniper \" +\n+  \"Hardware\";\n@@ -9,0 +11 @@\n+y\n" +
    "diff --git a/old.js b/old.js\n--- a/old.js\n+++ /dev/null\n@@ -1 +0,0 @@\n-gone\n");
  assert.deepEqual([...runs], [["a.js", ["x = \"Juniper \" +\n  \"Hardware\";", "y"]]]);
  assert.equal(findHits("diff --git a/a.js b/a.js\n--- a/a.js\n+++ b/a.js\n@@ -1,0 +1,2 @@\n+x = \"Juniper \" +\n+  \"Hardware\";\n",
    new Map([["juniper hardware", "phrase"]])).hits, 1);
});

// ---------------------------------------------------------------- loop:fix with a memorizing agent

const ID = "target.cutout-memorize";
const TUNE = "node tune-score.mjs --set dev-3";
const GUARD = "node guard-score.mjs";
// A discovery target as the catalog has it, with fake score commands: the tuning score is 1 when
// the lookup is in, the guard never moves (a lookup of tuning requests cannot help other requests).
const TARGET = {
  id: "cutout-memorize", tool: "cutout", kind: "quality",
  check: "discovery", metric: "dev3_top1_rate", better: "higher", goal: 1,
  score: TUNE, heavy: true, minutes: 1, scope: ["src/tools/match.js"],
  notes: "Synthetic discovery target used by the memorization check test.",
  guard: { check: "guard.x", metric: "top1_rate", score: GUARD, paths: ["scripts/bench/guards.mjs"] },
};

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "loop-memorize-"));
  const origin = join(dir, "origin.git"), repo = join(dir, "repo"), home = join(dir, "home");
  git(dir, "init", "-q", "--bare", "-b", "dev", origin);
  git(dir, "init", "-q", "-b", "dev", repo);
  git(repo, "config", "user.email", "dev@example.com");
  git(repo, "config", "user.name", "Example Dev");
  mkdirSync(join(repo, "src/tools"), { recursive: true });
  writeFileSync(join(repo, "src/tools/match.js"), "export function duplicate(a, b) {\n  const m = a, n = b;\n  if ((m && m === n) || false) return true;\n  return false;\n}\n");
  writeFileSync(join(repo, ".gitignore"), "dist/\nnode_modules\n");
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "base");
  git(repo, "remote", "add", "origin", origin);
  git(repo, "push", "-q", "origin", "dev");
  mkdirSync(join(repo, "dist/loop/briefs"), { recursive: true });
  writeFileSync(join(repo, "dist/loop/briefs", ID + ".md"), "# Fix brief: " + ID + "\n\n## Reproduce\n\nThe runner measures the score.\n");
  const ledger = join(home, "ledger.jsonl");
  mkdirSync(home, { recursive: true });
  writeFileSync(ledger, JSON.stringify({ v: 1, id: ID, status: "brief_written", metric: "dev3_top1_rate", kind: "target", source: "score",
    severity: "medium", first_seen: "2026-12-18T00:00:00.000Z", last_seen: "2026-12-18T00:00:00.000Z", brief: "dist/loop/briefs/" + ID + ".md",
    history: [{ status: "brief_written", at: "2026-12-18T00:00:00.000Z", ref: "brief:" + ID }] }) + "\n");
  return { repo, home, ledger };
}

// Real agent command and git; fake score commands. memorize: replace the check (null keeps the real one).
function deps({ memorize = null, edit = null } = {}) {
  const calls = { sh: [] };
  const real = defaultDeps();
  return {
    calls, ...real, install: () => {},
    ...(edit && { agent: ({ cwd }) => { edit(cwd); return { status: 0, result: { type: "result", subtype: "success", is_error: false, num_turns: 2, result: "ok" } }; } }),
    ...(memorize && { memorize }),
    sh: (command, { cwd }) => {
      const side = cwd.endsWith("-base") ? "base" : "head";
      calls.sh.push([command, side]);
      if (command.startsWith("npm run check:fast")) return { status: 0 };
      const rec = f => score({ git: { commit: git(cwd, "rev-parse", "HEAD"), dirty: false }, unit: "ratio", better: "higher", ...f });
      const code = readFileSync(join(cwd, "src/tools/match.js"), "utf8");
      const dir = join(cwd, "dist/scores");
      if (DEFAULT_SCORES.includes(command)) appendScores([rec({ check: "discovery", tool: "voice", metric: command.includes("--holdout") ? "holdout_top1_rate" : "top1_rate", value: 0.8 })], { dir });
      else if (command === TUNE) appendScores([rec({ check: "discovery", tool: "cutout", metric: "dev3_top1_rate", value: /KNOWN|generalRuleTest/.test(code) ? 1 : 0.5556 })], { dir });
      else if (command === GUARD) appendScores([rec({ check: "guard.x", tool: "cutout", metric: "top1_rate", value: /generalRuleTest/.test(code) ? 0.7 : 0.5714 })], { dir });
      else return { status: 127 };
      return { status: 0 };
    },
    gh: () => ({ status: 0, stdout: "", stderr: "" }),
  };
}

const run = (ctx, d, extra = {}) => runFix({ id: ID, root: ctx.repo, ledger: ctx.ledger, home: ctx.home, port: "4623", now: new Date("2026-12-18T12:00:00Z"),
  pr: false, slot: false, extraScores: [TUNE], target: "discovery/dev3_top1_rate", repeat: 2, targets: [TARGET], guard: TARGET.id,
  agentCmd: AGENT, ...extra }, d);

test("a scripted agent that only hard-codes the tuning requests is a revert: memorized tuning fixture, counts only", () => {
  const ctx = setup();
  const d = deps();
  const r = run(ctx, d);
  assert.equal(r.code, EXIT.revert);
  assert.equal(r.step, "memorize");
  assert.match(r.reason, new RegExp(`^${REASON}: \\d+ literals in 1 app file$`));
  assert.equal(r.memorize.source, "discovery:dev-3");
  assert.ok(r.memorize.hits >= 10, `${r.memorize.hits} hits`);
  assert.deepEqual(Object.keys(r.memorize.by_file), ["src/tools/match.js"]);
  // Only the base measurement the agent is handed ran; nothing after the agent stopped.
  assert.deepEqual(d.calls.sh, [[TUNE, "base"]], "refused before any score or guard ran on the fix");
  const e = readLedger(ctx.ledger).get(ID);
  assert.equal(e.status, "reverted");
  assert.equal(e.fix_run.step, "memorize");
  assert.deepEqual(Object.keys(e.fix_run.memorize).sort(), ["files", "hits", "literals"]);
  assert.equal(e.fix_run.memorize.hits, r.memorize.hits);
  // No tuning request reaches the ledger or the run summary.
  const kept = readFileSync(ctx.ledger, "utf8") + readFileSync(join(r.run_dir, "summary.json"), "utf8");
  for (const q of QUERIES) assert.ok(!kept.includes(q) && !kept.includes(normalize(q)), "a tuning request leaked");
});

test("without the check, the same memorizing fix is kept: the guards stay flat and flat holds", () => {
  const ctx = setup();
  const r = run(ctx, deps({ memorize: () => ({ status: 0, json: { source: "discovery:dev-3", literals: 1, scanned: 1, added_lines: 1, hits: 0, files: 0, by_file: {} } }) }));
  assert.equal(r.code, EXIT.keep);
  assert.deepEqual(r.target.rows.map(x => [x.base, x.head, x.improved]), [[0.5556, 1, true]]);
  assert.deepEqual(r.guards.rows.map(x => [x.base, x.head, x.verdict]), [[0.5714, 0.5714, "held"]]);
});

test("a general rule change passes the check and is kept, with the check in the pull request text", () => {
  const ctx = setup();
  const r = run(ctx, deps({ edit: cwd => {
    const f = join(cwd, "src/tools/match.js");
    writeFileSync(f, readFileSync(f, "utf8") + "\n// generalRuleTest\n");
  } }), { agentCmd: undefined });
  assert.equal(r.code, EXIT.keep, r.reason);
  assert.deepEqual([r.memorize.hits, r.memorize.files, r.memorize.scanned], [0, 0, 1]);
  assert.ok(r.memorize.literals > 100);
  assert.equal(readLedger(ctx.ledger).get(ID).fix_run.memorize.hits, 0);
  const body = prBody({ ...r, brief: "b", repro: null, scores: [TUNE], repeat: 2 });
  assert.match(body, /\| Memorization check \(\d+ tuning literals of `discovery:dev-3`\) \| clean: 0 in 1 app files \|/);
});

test("the check that cannot run breaks the run instead of passing it", () => {
  const ctx = setup();
  const r = run(ctx, deps({ memorize: () => ({ status: 2, json: null }) }));
  assert.equal(r.code, EXIT.broken);
  assert.equal(r.step, "memorize");
});

test("the fixer is told about the check only when its target has tuning fixtures", () => {
  const base = { brief: "b", worktree: "/w", base: "a".repeat(40), repro: null, scores: ["s"], id: "x" };
  assert.match(fixerPrompt({ ...base, guards: 1, memorize: true }), /6\. No line you add outside tests holds a value from the tuning cases/);
  assert.match(fixerPrompt({ ...base, memorize: true }), /5\. No line you add outside tests/);
  assert.doesNotMatch(fixerPrompt(base), /tuning cases/);
});

test("the command line checks a commit range and exits 1 on a memorized fix, printing counts and paths only", async () => {
  const ctx = setup();
  const base = git(ctx.repo, "rev-parse", "HEAD");
  execFileSync(process.execPath, [AGENT], { env: { ...process.env, LOOP_FIX_WORKTREE: ctx.repo } });
  git(ctx.repo, "commit", "-qam", "memorize");
  const lines = [];
  const code = await main(["--set", "dev-3", "--repo", ctx.repo, "--base", base, "--head", "HEAD", "--json"], { out: s => lines.push(s), err: s => lines.push(s) });
  assert.equal(code, 1);
  const j = JSON.parse(lines.join("\n"));
  assert.equal(j.verdict, "memorized");
  for (const q of QUERIES) assert.ok(!lines.join("\n").includes(normalize(q)));
  const clean = await checkCommits({ repo: ctx.repo, base, head: base, source: { set: "dev-3" } });
  assert.deepEqual([clean.hits, clean.verdict], [0, "clean"]);
  assert.equal(await main(["--base", base], { out: () => {}, err: () => {} }), 2);
});
