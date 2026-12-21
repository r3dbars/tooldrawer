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
import { addedRuns, allLiterals, checkCommits, distinctiveNumber, findHits, fixtureCases, fixtureSource, isAppCode, isPhrase, literalsOf, main, normalize,
  NO_TEXT_TASKS, REASON, tuningLiterals } from "../scripts/loop/memorize.mjs";
import { DEFAULT_SCORES, EXIT, defaultDeps, fixerPrompt, prBody, runFix } from "../scripts/loop/fix.mjs";
import { TARGETS } from "../scripts/loop/targets.mjs";
import { readLedger } from "../scripts/loop/ledger.mjs";
import { appendScores, score } from "../scripts/loop/contracts.mjs";
import { toolFixtures } from "../scripts/bench/tool-fixtures.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const AGENT = join(ROOT, "tests/fixtures/loop/memorizing-agent.mjs");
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

test("a fixture value gives its phrase, a squashed phrase, its numbers and, for names, its words", () => {
  assert.deepEqual([...literalsOf("Juniper Hardware")], [["juniper hardware", "phrase"], ["juniperhardware", "phrase"]]);
  assert.deepEqual([...literalsOf("52.31")], [["52.31", "number"]]);
  assert.deepEqual([...literalsOf("Avery Abbott", { words: true })].map(([k, v]) => k + ":" + v),
    ["avery abbott:phrase", "averyabbott:phrase", "avery:word", "abbott:word"]);
  // Only names give single words: a caption sentence's "storm" never does.
  assert.ok(![...literalsOf("Pack the green tent before the storm").keys()].includes("storm"));
  assert.deepEqual([...literalsOf("Share")], []);
});

test("every target's tuning fixtures resolve: text targets give literals, geometry targets say why they give none", async () => {
  for (const t of TARGETS) {
    const source = fixtureSource(t);
    const lits = await tuningLiterals(source);
    if (!source) assert.notEqual(t.kind, "quality", t.id + " is a quality target with no fixture source");
    else if (source.task in NO_TEXT_TASKS) assert.equal(lits.size, 0);
    else assert.ok(lits.size >= 4, `${t.id}: ${lits.size} literals`);
  }
  await assert.rejects(tuningLiterals({ task: "no-such-task" }), /No tuning fixture source/);
  // The receipts literals are the tuning receipts' own merchants, dates and totals.
  const receipts = await tuningLiterals({ task: "missing-receipts" });
  const cases = await fixtureCases("missing-receipts");
  assert.deepEqual(cases.map(c => c.name), ["clean", "small"]);
  for (const [merchant, date, total] of cases.flatMap(c => c.reference))
    assert.ok(receipts.has(normalize(merchant)) && receipts.has(normalize(date)) && receipts.get(total) === "number", "a receipt's values");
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
  const lits = await tuningLiterals({ task: "clean-contacts" });
  const contacts = (await toolFixtures("clean-contacts"))[1].input.split("\n").slice(1, 4).map(r => r.split(",")[0]);
  const lookup = [`const KNOWN = new Set(${JSON.stringify(contacts.map(n => n.toLowerCase().replace(/[^a-z]/g, "")))});`];
  const r = findHits(diffOf({ "src/tools/contact-match.js": lookup, "tests/contact-match.test.mjs": lookup, "docs/notes.md": lookup,
    "src/tools/search-model.generated.js": lookup }), lits);
  assert.equal(r.scanned, 1, "only the app file is read");
  assert.ok(r.hits >= 3, `${r.hits} hits`);
  assert.deepEqual(Object.keys(r.by_file), ["src/tools/contact-match.js"]);
  assert.ok(!isAppCode("tests/x.mjs") && !isAppCode("src/a.test.js") && !isAppCode("docs/a.md") && !isAppCode("README.md") &&
    !isAppCode("src/tools/search-model.generated.js") && !isAppCode("packages/tooldrawer/test/a.mjs") && isAppCode("scripts/bench/models.mjs"));
  // A literal the file already had at the base is not new; a word the base's app code already uses is common.
  const name = contacts[0];
  const word = normalize(name).split(" ").find(w => w.length >= 5);
  assert.equal(findHits(diffOf({ "src/a.js": [`// ${name}`] }), lits, { baseFile: () => `x = "${name}"` }).hits, 0);
  assert.ok(findHits(diffOf({ "src/a.js": [`k = "${word}"`] }), lits).hits === 1);
  assert.equal(findHits(diffOf({ "src/a.js": [`k = "${word}"`] }), lits, { common: t => new Set(t) }).hits, 0);
});

test("a literal split over consecutive added lines still matches; added runs stop at a context line", () => {
  const runs = addedRuns("diff --git a/a.js b/a.js\n--- a/a.js\n+++ b/a.js\n@@ -1,0 +1,2 @@\n+x = \"Juniper \" +\n+  \"Hardware\";\n@@ -9,0 +11 @@\n+y\n" +
    "diff --git a/old.js b/old.js\n--- a/old.js\n+++ /dev/null\n@@ -1 +0,0 @@\n-gone\n");
  assert.deepEqual([...runs], [["a.js", ["x = \"Juniper \" +\n  \"Hardware\";", "y"]]]);
  assert.equal(findHits("diff --git a/a.js b/a.js\n--- a/a.js\n+++ b/a.js\n@@ -1,0 +1,2 @@\n+x = \"Juniper \" +\n+  \"Hardware\";\n",
    new Map([["juniper hardware", "phrase"]])).hits, 1);
});

// The app-code part of a real kept fix (pull request #86, receipts-small-f1) and its test, which
// uses tuning receipts' values. The app code is a general rule: no hit. The test is not read.
const RECEIPTS_FIX = {
  "src/tools/formats.js": [
    "  const printed = total?.match(/[\\d,]+\\.\\d{2}\\b/g)?.at(-1) || \"\";",
    "  return [name, lines[0] || \"\", date, checkedTotal(lines, printed)];",
    "}",
    "// OCR on small, grainy receipts slips single digits. When the item lines add up to the",
    "// subtotal, subtotal plus tax is the total; it replaces a printed total that is missing or",
    "// one character off. Any other disagreement (a tip, a discount) keeps the printed total.",
    "function checkedTotal(lines, printed) {",
    "  const cents = (s) => Math.round(Number(s.replaceAll(\",\", \"\")) * 100);",
    "  const subtotal = amountAt(/^sub\\s*-?\\s*total\\b/i), tax = amountAt(/^(?:sales\\s+)?tax\\b/i);",
    "  if (!items.length || items.reduce((a, b) => a + b, 0) !== subtotal.cents) return printed;",
    "  const sum = ((subtotal.cents + tax.cents) / 100).toFixed(2);",
    "  return slips === 1 ? sum : printed;",
  ],
};

test("the real kept receipts fix is clean; its test holds tuning values and is rightly not read", async () => {
  const lits = await tuningLiterals({ task: "missing-receipts" });
  assert.equal(findHits(diffOf(RECEIPTS_FIX), lits).hits, 0);
  // A test built from a tuning receipt, as #86's is: a hit if it were app code, ignored as a test.
  const [merchant, date, total] = (await fixtureCases("missing-receipts"))[1].reference[0];
  const testLines = [`const body = "${merchant}\\nDate ${date}\\n";`, `assert.equal(receipt({ text: body + "Total ${total}" }).at(-1), "${total}");`];
  assert.ok(findHits(diffOf({ "src/tools/formats.js": testLines }), lits).hits >= 2);
  assert.equal(findHits(diffOf({ ...RECEIPTS_FIX, "tests/drawers.test.mjs": testLines }), lits).hits, 0);
});

// ---------------------------------------------------------------- loop:fix with a memorizing agent

const ID = "target.contacts-memorize";
const TUNE = "node tune-score.mjs";
const GUARD = "node guard-score.mjs";
// The contacts target as the catalog has it, with fake score commands: the tuning score is 1 when
// the lookup is in, the guard never moves (a lookup of tuning names cannot help other lists).
const TARGET = {
  id: "contacts-memorize", tool: "clean-contacts", kind: "quality",
  check: "bench.clean-contacts", metric: "pair_f1.messy", better: "higher", goal: 0.9,
  score: TUNE, heavy: true, minutes: 1, scope: ["src/tools/contact-match.js"],
  notes: "Synthetic contacts target used by the memorization check test.",
  guard: { check: "guard.bench.clean-contacts", metric: "pair_f1.messy", score: GUARD, paths: ["scripts/bench/guards.mjs"] },
};

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "loop-memorize-"));
  const origin = join(dir, "origin.git"), repo = join(dir, "repo"), home = join(dir, "home");
  git(dir, "init", "-q", "--bare", "-b", "dev", origin);
  git(dir, "init", "-q", "-b", "dev", repo);
  git(repo, "config", "user.email", "dev@example.com");
  git(repo, "config", "user.name", "Example Dev");
  mkdirSync(join(repo, "src/tools"), { recursive: true });
  writeFileSync(join(repo, "src/tools/contact-match.js"), "export function duplicate(a, b) {\n  const m = a, n = b;\n  if ((m && m === n) || false) return true;\n  return false;\n}\n");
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
      const code = readFileSync(join(cwd, "src/tools/contact-match.js"), "utf8");
      const dir = join(cwd, "dist/scores");
      if (DEFAULT_SCORES.includes(command)) appendScores([rec({ check: "discovery", tool: "voice", metric: command.includes("--holdout") ? "holdout_top1_rate" : "top1_rate", value: 0.8 })], { dir });
      else if (command === TUNE) appendScores([rec({ check: "bench.clean-contacts", tool: "clean-contacts", metric: "pair_f1.messy", value: /KNOWN|generalRuleTest/.test(code) ? 1 : 0.5556 })], { dir });
      else if (command === GUARD) appendScores([rec({ check: "guard.bench.clean-contacts", tool: "clean-contacts", metric: "pair_f1.messy", value: /generalRuleTest/.test(code) ? 0.7 : 0.5714 })], { dir });
      else return { status: 127 };
      return { status: 0 };
    },
    gh: () => ({ status: 0, stdout: "", stderr: "" }),
  };
}

const run = (ctx, d, extra = {}) => runFix({ id: ID, root: ctx.repo, ledger: ctx.ledger, home: ctx.home, port: "4623", now: new Date("2026-12-18T12:00:00Z"),
  pr: false, slot: false, extraScores: [TUNE], target: "bench.clean-contacts/pair_f1.messy", repeat: 2, targets: [TARGET], guard: TARGET.id,
  agentCmd: AGENT, ...extra }, d);

test("a scripted agent that only hard-codes the tuning pairs is a revert: memorized tuning fixture, counts only", () => {
  const ctx = setup();
  const d = deps();
  const r = run(ctx, d);
  assert.equal(r.code, EXIT.revert);
  assert.equal(r.step, "memorize");
  assert.match(r.reason, new RegExp(`^${REASON}: \\d+ literals in 1 app file$`));
  assert.equal(r.memorize.source, "bench:clean-contacts");
  assert.ok(r.memorize.hits >= 10, `${r.memorize.hits} hits`);
  assert.deepEqual(Object.keys(r.memorize.by_file), ["src/tools/contact-match.js"]);
  // Only the base measurement the agent is handed ran; nothing after the agent stopped.
  assert.deepEqual(d.calls.sh, [[TUNE, "base"]], "refused before any score or guard ran on the fix");
  const e = readLedger(ctx.ledger).get(ID);
  assert.equal(e.status, "reverted");
  assert.equal(e.fix_run.step, "memorize");
  assert.deepEqual(Object.keys(e.fix_run.memorize).sort(), ["files", "hits", "literals"]);
  assert.equal(e.fix_run.memorize.hits, r.memorize.hits);
  // No tuning name reaches the ledger or the run summary.
  const names = new Set(readFileSync(join(r.worktree, "src/tools/contact-match.js"), "utf8").match(/"([a-z|]+)"/g).flatMap(s => s.slice(1, -1).split("|"))
    .filter(n => n.length >= 5));
  assert.ok(names.size >= 10);
  const kept = readFileSync(ctx.ledger, "utf8") + readFileSync(join(r.run_dir, "summary.json"), "utf8");
  for (const n of names) assert.ok(!kept.includes(n), "a tuning name leaked");
});

test("without the check, the same memorizing fix is kept: the guards stay flat and flat holds", () => {
  const ctx = setup();
  const r = run(ctx, deps({ memorize: () => ({ status: 0, json: { source: "bench:clean-contacts", literals: 1, scanned: 1, added_lines: 1, hits: 0, files: 0, by_file: {} } }) }));
  assert.equal(r.code, EXIT.keep);
  assert.deepEqual(r.target.rows.map(x => [x.base, x.head, x.improved]), [[0.5556, 1, true]]);
  assert.deepEqual(r.guards.rows.map(x => [x.base, x.head, x.verdict]), [[0.5714, 0.5714, "held"]]);
});

test("a general rule change passes the check and is kept, with the check in the pull request text", () => {
  const ctx = setup();
  const r = run(ctx, deps({ edit: cwd => {
    const f = join(cwd, "src/tools/contact-match.js");
    writeFileSync(f, readFileSync(f, "utf8") + "\n// generalRuleTest\n");
  } }), { agentCmd: undefined });
  assert.equal(r.code, EXIT.keep, r.reason);
  assert.deepEqual([r.memorize.hits, r.memorize.files, r.memorize.scanned], [0, 0, 1]);
  assert.ok(r.memorize.literals > 100);
  assert.equal(readLedger(ctx.ledger).get(ID).fix_run.memorize.hits, 0);
  const body = prBody({ ...r, brief: "b", repro: null, scores: [TUNE], repeat: 2 });
  assert.match(body, /\| Memorization check \(\d+ tuning literals of `bench:clean-contacts`\) \| clean: 0 in 1 app files \|/);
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
  assert.doesNotMatch(fixerPrompt(base), /tuning cases: a name/);
});

test("the command line checks a commit range and exits 1 on a memorized fix, printing counts and paths only", async () => {
  const ctx = setup();
  const base = git(ctx.repo, "rev-parse", "HEAD");
  execFileSync(process.execPath, [AGENT], { env: { ...process.env, LOOP_FIX_WORKTREE: ctx.repo } });
  git(ctx.repo, "commit", "-qam", "memorize");
  const lines = [];
  const code = await main(["--task", "clean-contacts", "--repo", ctx.repo, "--base", base, "--head", "HEAD", "--json"], { out: s => lines.push(s), err: s => lines.push(s) });
  assert.equal(code, 1);
  const j = JSON.parse(lines.join("\n"));
  assert.equal(j.verdict, "memorized");
  assert.ok(!/avery|abbott|calloway|brennan/i.test(lines.join("\n")));
  const clean = await checkCommits({ repo: ctx.repo, base, head: base, source: { task: "clean-contacts" } });
  assert.deepEqual([clean.hits, clean.verdict], [0, "clean"]);
  assert.equal(await main(["--base", base], { out: () => {}, err: () => {} }), 2);
});
