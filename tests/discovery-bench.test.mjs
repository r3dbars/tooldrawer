import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { assertUnsealed, checkThresholds, resolveSets } from "./discovery-bench.mjs";
import { DISCOVERY_SETS } from "./discovery-sets.mjs";
import { discoveryPrefix } from "../scripts/loop/collect.mjs";
import { validateScore } from "../scripts/loop/contracts.mjs";
import { TOOLS_CATALOG } from "../src/worker/catalog.js";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const ALL_SETS = Object.keys(DISCOVERY_SETS);

function makeTmp() {
  const dir = mkdtempSync(join(tmpdir(), "discovery-bench-test-"));
  after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function runBench(args, { env = {} } = {}) {
  return spawnSync(process.execPath, ["tests/discovery-bench.mjs", ...args], {
    cwd: ROOT,
    encoding: "utf8",
    env: { ...process.env, ...env },
  });
}

function readScoreRecords(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith(".jsonl"))
    .sort()
    .flatMap((name) =>
      readFileSync(join(dir, name), "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => validateScore(JSON.parse(line)))
    );
}

// Strip wall-clock timestamp so score records from serial and multi-set runs compare identically.
function stripAt(records) {
  return records.map(({ at, ...rest }) => rest);
}

test("resolveSets handles single, comma-separated, all-sets, defaults, ordering, and invalid inputs", () => {
  assert.deepEqual(resolveSets({}), ["queries"]);
  assert.deepEqual(resolveSets({ holdout: true }), ["holdout"]);
  assert.deepEqual(resolveSets({ set: "dev-2" }), ["dev-2"]);
  assert.deepEqual(resolveSets({ set: "holdout, queries, dev-3" }), ["holdout", "queries", "dev-3"]);
  assert.deepEqual(resolveSets({ set: ["queries", "holdout, dev-3"] }), ["queries", "holdout", "dev-3"]);
  assert.deepEqual(resolveSets({ "all-sets": true }), ALL_SETS);

  assert.throws(() => resolveSets({ "all-sets": true, set: "queries" }), /Choose only one/);
  assert.throws(() => resolveSets({ "all-sets": true, set: ["queries"] }), /Choose only one/);
  assert.throws(() => resolveSets({ "all-sets": true, holdout: true }), /Choose only one/);
  assert.throws(() => resolveSets({ set: "queries", holdout: true }), /Choose only one/);

  for (const bad of ["", "   ", ",", "queries,", ",queries", "queries,,holdout"]) {
    assert.throws(() => resolveSets({ set: bad }), /Invalid --set list/, JSON.stringify(bad));
  }
  assert.throws(() => resolveSets({ set: "no-such-set" }), /Unknown set no-such-set/);
  assert.throws(() => resolveSets({ set: "queries,no-such-set" }), /Unknown set no-such-set/);
  assert.throws(() => resolveSets({ set: ["queries", "no-such-set"] }), /Unknown set no-such-set/);
  assert.throws(() => resolveSets({ set: "toString" }), /Unknown set toString/);
  assert.throws(() => resolveSets({ set: "constructor" }), /Unknown set constructor/);
  assert.throws(() => resolveSets({ set: "queries,queries" }), /Duplicate set queries/);
  assert.throws(() => resolveSets({ set: ["queries", "queries"] }), /Duplicate set queries/);
  assert.throws(() => resolveSets({ "all-sets": true }, {}), /No discovery sets selected/);
});

test("checkThresholds collects top1/top3 failures in set order, guards zero total and unknown sets", () => {
  const sets = {
    a: { top1: 0.98, top3: 0.99 },
    b: { top1: 0.95, top3: 0.97 },
    c: { top1: 0.9, top3: 0.95 },
    d: { top1: 0.9, top3: 0.98 },
  };
  const ok = [
    { folder: "a", result: { combined: { top1: 99, top3: 100, total: 100 } } },
    { folder: "b", result: { combined: { top1: 95, top3: 97, total: 100 } } },
  ];
  assert.deepEqual(checkThresholds(ok, sets), []);

  const failing = [
    { folder: "a", result: { combined: { top1: 97, top3: 100, total: 100 } } },
    { folder: "b", result: { combined: { top1: 96, top3: 98, total: 100 } } },
    { folder: "d", result: { combined: { top1: 95, top3: 97, total: 100 } } },
    { folder: "c", result: { combined: { top1: 0, top3: 0, total: 0 } } },
  ];
  const msgs = checkThresholds(failing, sets);
  assert.equal(msgs.length, 3);
  assert.match(msgs[0], /tests\/a\.$/);
  assert.match(msgs[1], /tests\/d\.$/);
  assert.match(msgs[2], /tests\/c\.$/);

  assert.throws(
    () => checkThresholds([{ folder: "toString", result: { combined: { top1: 1, top3: 1, total: 1 } } }], sets),
    /Unknown set toString/
  );
});

test("CLI exit codes: --help exits 0, bad/kept flags exit 2, invalid/repeated/missing sets and conflicts exit 1 with no scores written", () => {
  const help = runBench(["--help"]);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /--all-sets/);

  for (const [args, env] of [
    [["--unknown-flag"], {}],
    [["--set", ""], {}],
    [["--set", "queries", "--set", ""], {}],
    [[], { npm_lifecycle_event: "bench:discovery", npm_config_all_sets: "true" }],
    [[], { npm_lifecycle_event: "bench:discovery", npm_config_set: "true" }],
  ]) {
    const dir = makeTmp();
    const r = runBench(args, { env: { ...env, TOOLDRAWER_SCORES_DIR: dir } });
    assert.equal(r.status, 2, args.join(" ") + ": " + r.stderr);
    assert.deepEqual(readScoreRecords(dir), [], "exit-2 invocation must write no scores");
  }

  for (const args of [
    ["--set", "no-such-set"],
    ["--set", "queries,no-such-set"],
    ["--set", "no-such-set", "--set", "queries"],
    ["--set", "queries,queries"],
    ["--set", "queries", "--set", "queries"],
    ["--set", "queries,"],
    ["--set", ","],
    ["--set", "toString"],
    ["--all-sets", "--set", "queries"],
    ["--all-sets", "--holdout"],
    ["--set", "queries", "--holdout"],
  ]) {
    const dir = makeTmp();
    const r = runBench(args, { env: { TOOLDRAWER_SCORES_DIR: dir } });
    assert.equal(r.status, 1, args.join(" ") + ": " + r.stderr);
    assert.match(r.stderr, /^Discovery benchmark failed:/);
    assert.deepEqual(readScoreRecords(dir), [], args.join(" ") + " must write no scores");
  }

  // Repeated --set flags run every named set in order rather than silently dropping earlier flags.
  const repDir = makeTmp();
  const rep = runBench(["--check", "--quiet", "--set", "queries", "--set", "holdout"], { env: { TOOLDRAWER_SCORES_DIR: repDir } });
  assert.equal(rep.status, 0, rep.stderr);
  assert.deepEqual(
    rep.stdout.split("\n").filter((l) => l.startsWith("Discovery benchmark (")),
    ["Discovery benchmark (tests/queries)", "Discovery benchmark (tests/holdout)"]
  );

  // Missing folder on disk fails upfront with exit 1 and writes zero scores.
  const missDir = makeTmp();
  const hookDir = makeTmp();
  const hook = join(hookDir, "missing-set.mjs");
  const setsUrl = new URL("./discovery-sets.mjs", import.meta.url).href;
  writeFileSync(hook, `
import { registerHooks } from "node:module";
const target = ${JSON.stringify(setsUrl)};
registerHooks({
  load(url, context, nextLoad) {
    if (url === target) {
      return { format: "module", shortCircuit: true, source: 'export const TRAINING_SETS = ["queries"]; export const HELD_OUT_SETS = []; export const DISCOVERY_SETS = { queries: { top1: 0.9, top3: 0.95 }, "missing-dir": { top1: 0.9, top3: 0.95 } };' };
    }
    return nextLoad(url, context);
  },
});
`);
  const miss = spawnSync(process.execPath, ["--import", hook, "tests/discovery-bench.mjs", "--check", "--quiet", "--set", "queries,missing-dir"], {
    cwd: ROOT,
    encoding: "utf8",
    env: { ...process.env, TOOLDRAWER_SCORES_DIR: missDir },
  });
  assert.equal(miss.status, 1, miss.stdout + miss.stderr);
  assert.match(miss.stderr, /Missing tests\/missing-dir/);
  assert.deepEqual(readScoreRecords(missDir), []);
});

test("multi-set --set matches serial runs identically in scores, unsupported_rate, ordering, stdout, and independence", () => {
  const serialDir = makeTmp();
  const s1 = runBench(["--check", "--quiet", "--set", "queries"], { env: { TOOLDRAWER_SCORES_DIR: serialDir } });
  const s2 = runBench(["--check", "--quiet", "--set", "adversarial"], { env: { TOOLDRAWER_SCORES_DIR: serialDir } });
  const s3 = runBench(["--check", "--quiet", "--set", "holdout"], { env: { TOOLDRAWER_SCORES_DIR: serialDir } });
  assert.equal(s1.status, 0, s1.stderr);
  assert.equal(s2.status, 0, s2.stderr);
  assert.equal(s3.status, 0, s3.stderr);

  const multiDir = makeTmp();
  const multi = runBench(["--check", "--quiet", "--set", "queries,adversarial,holdout"], { env: { TOOLDRAWER_SCORES_DIR: multiDir } });
  assert.equal(multi.status, 0, multi.stderr);

  const serialRecords = readScoreRecords(serialDir);
  const multiRecords = readScoreRecords(multiDir);
  assert.deepEqual(stripAt(multiRecords), stripAt(serialRecords));
  assert.ok(multiRecords.some((r) => r.tool === null && r.metric === "adversarial_unsupported_rate"));

  // Reverse order emits holdout, adversarial, then queries records with identical values.
  const revDir = makeTmp();
  const rev = runBench(["--check", "--quiet", "--set", "holdout,adversarial,queries"], { env: { TOOLDRAWER_SCORES_DIR: revDir } });
  assert.equal(rev.status, 0, rev.stderr);
  const revRecords = readScoreRecords(revDir);
  const bucket = (r) => (r.metric.startsWith("holdout_") ? 0 : r.metric.startsWith("adversarial_") ? 1 : 2);
  const expectedRev = [0, 1, 2].flatMap((b) => serialRecords.filter((r) => bucket(r) === b));
  assert.deepEqual(stripAt(revRecords), stripAt(expectedRev));

  const lines = (out) => out.split("\n").filter((l) => /^(?:Discovery benchmark \(|unsupported |Combined )/.test(l));
  assert.deepEqual(lines(multi.stdout), lines(s1.stdout + s2.stdout + s3.stdout));
  assert.deepEqual(
    rev.stdout.split("\n").filter((l) => l.startsWith("Discovery benchmark (")),
    ["Discovery benchmark (tests/holdout)", "Discovery benchmark (tests/adversarial)", "Discovery benchmark (tests/queries)"]
  );
});

test("--verbose isolates misses per set without bleeding into later sets", () => {
  const hookDir = makeTmp();
  const hook = join(hookDir, "force-miss.mjs");
  const searchUrl = new URL("../src/worker/find-tool-search.js", import.meta.url).href;
  const firstQuery = JSON.parse(readFileSync(join(ROOT, "tests/queries/voice.json"), "utf8"))[0];
  writeFileSync(hook, `
import { registerHooks } from "node:module";
const target = ${JSON.stringify(searchUrl)};
const missQuery = ${JSON.stringify(firstQuery)};
registerHooks({
  load(url, context, nextLoad) {
    if (url === target) {
      const res = nextLoad(url, context);
      const src = typeof res.source === "string" ? res.source : Buffer.from(res.source).toString("utf8");
      const wrapped = src.replace("export const searchTools = searchWith(rankByModel);",
        "const _searchTools = searchWith(rankByModel); export const searchTools = (q, s) => q === " + JSON.stringify(missQuery) + " ? { liveMatches: [], totalLive: 11, boundary: { id: 'forced' } } : _searchTools(q, s);");
      return { ...res, source: wrapped };
    }
    return nextLoad(url, context);
  },
});
`);
  const r = spawnSync(process.execPath, ["--import", hook, "tests/discovery-bench.mjs", "--verbose", "--no-scores", "--set", "queries,holdout"], {
    cwd: ROOT,
    encoding: "utf8",
  });
  assert.equal(r.status, 0, r.stderr);
  const [queriesPart, holdoutPart] = r.stdout.split("Discovery benchmark (tests/holdout)");
  assert.ok(queriesPart && holdoutPart, r.stdout);
  assert.match(queriesPart, /top-1 and top-3 miss: expected voice, got \[unsupported:forced\]/);
  assert.doesNotMatch(holdoutPart, /miss: expected/);
});

test("verbose reporting keeps held-out misses private", () => {
  const result = runBench(["--verbose", "--no-scores", "--set", "holdout-v3,adversarial-v2"]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.match(/^Combined /gm)?.length, 2);
  assert.doesNotMatch(result.stdout, /miss: expected/);
});

test("--all-sets runs every registered set in DISCOVERY_SETS order, writes all 396 records, and honors --no-scores", () => {
  const dir = makeTmp();
  const r = runBench(["--check", "--quiet", "--all-sets"], { env: { TOOLDRAWER_SCORES_DIR: dir } });
  assert.equal(r.status, 0, r.stderr);
  const headings = r.stdout.split("\n").filter((l) => l.startsWith("Discovery benchmark ("));
  assert.deepEqual(headings, ALL_SETS.map((s) => `Discovery benchmark (tests/${s})`));

  const records = readScoreRecords(dir);
  const liveToolCount = TOOLS_CATALOG.filter((t) => t.status === "live").length;
  const unsupportedSets = ALL_SETS.filter((s) => existsSync(new URL(`./${s}/unsupported.json`, import.meta.url)));
  const expectedCount = ALL_SETS.length * (liveToolCount * 2 + 2) + unsupportedSets.length;
  assert.equal(records.length, expectedCount);
  const combinedMetrics = records.filter((rec) => rec.tool === null && rec.metric.endsWith("top1_rate")).map((rec) => rec.metric);
  assert.deepEqual(combinedMetrics, ALL_SETS.map((s) => discoveryPrefix(s) + "top1_rate"));
  const unsupportedMetrics = records.filter((rec) => rec.tool === null && rec.metric.endsWith("unsupported_rate")).map((rec) => rec.metric);
  assert.deepEqual(unsupportedMetrics, unsupportedSets.map((s) => discoveryPrefix(s) + "unsupported_rate"));
  assert.equal(records.filter((rec) => rec.tool !== null).length, ALL_SETS.length * liveToolCount * 2);
  assert.equal(new Set(records.map((rec) => rec.at)).size, 1, "all records from one --all-sets run share one timestamp");

  const noScoresDir = makeTmp();
  const noScores = runBench(["--check", "--quiet", "--all-sets", "--no-scores"], { env: { TOOLDRAWER_SCORES_DIR: noScoresDir } });
  assert.equal(noScores.status, 0, noScores.stderr);
  assert.deepEqual(readScoreRecords(noScoresDir), []);
});

test("LOOP_FIX_SEALED refuses --all-sets and sealed --set without leaking sealed names while allowing unsealed subsets", () => {
  assert.doesNotThrow(() => assertUnsealed(["queries", "holdout"], {}));
  assert.doesNotThrow(() => assertUnsealed(["queries", "holdout"], { LOOP_FIX_SEALED: "scripts/bench/guards.mjs,tests/holdout-v3/" }));
  assert.throws(() => assertUnsealed(["queries", "holdout-v3"], { LOOP_FIX_SEALED: "tests/holdout-v3/" }), /LOOP_FIX_SEALED/);
  assert.throws(() => assertUnsealed(["holdout-v3"], { LOOP_FIX_SEALED: "tests/holdout-v3/voice.json" }), /LOOP_FIX_SEALED/);
  assert.throws(() => assertUnsealed(["queries"], { LOOP_FIX_SEALED: "tests/" }), /LOOP_FIX_SEALED/);

  const sealedEnv = { LOOP_FIX_SEALED: "scripts/bench/guards.mjs,tests/holdout-v3/,tests/adversarial-v2/" };
  for (const args of [["--all-sets"], ["--set", "holdout-v3"], ["--set", "queries,adversarial-v2"]]) {
    const dir = makeTmp();
    const r = runBench(["--check", "--quiet", ...args], { env: { ...sealedEnv, TOOLDRAWER_SCORES_DIR: dir } });
    assert.equal(r.status, 1, args.join(" "));
    assert.equal(r.stdout, "", "sealed refusal must emit no stdout");
    assert.match(r.stderr, /LOOP_FIX_SEALED/);
    assert.doesNotMatch(r.stderr, /holdout-v3|adversarial-v2/, "stderr must not leak sealed set names");
    assert.deepEqual(readScoreRecords(dir), [], "sealed refusal writes no scores");
  }

  const okDir = makeTmp();
  const ok = runBench(["--check", "--quiet", "--set", "queries,holdout"], { env: { ...sealedEnv, TOOLDRAWER_SCORES_DIR: okDir } });
  assert.equal(ok.status, 0, ok.stderr);
  const okRecords = readScoreRecords(okDir);
  assert.ok(okRecords.length > 0);
  assert.ok(!okRecords.some((rec) => rec.metric.startsWith("holdout_v3_") || rec.metric.startsWith("adversarial_v2_")));
});

test("headGuard detects mid-run HEAD movement because contracts load before scoring starts", () => {
  const dir = makeTmp();
  const repoDir = makeTmp();
  const hookDir = makeTmp();
  const git = (...args) => {
    const res = spawnSync("git", args, { cwd: repoDir, encoding: "utf8" });
    assert.equal(res.status, 0, args.join(" ") + ": " + res.stderr);
    return res.stdout.trim();
  };
  git("init", "-q", "-b", "dev");
  git("config", "user.name", "Example Dev");
  git("config", "user.email", "dev@example.com");
  git("config", "commit.gpgsign", "false");
  writeFileSync(join(repoDir, "a.txt"), "one\n");
  git("add", "a.txt");
  git("commit", "-qm", "base");
  const headBefore = git("rev-parse", "HEAD");

  // Commit inside repoDir right as the second set is loaded, simulating a mid-run HEAD move.
  const hook = join(hookDir, "move-head.mjs");
  writeFileSync(hook, `
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
const origRead = fs.readFileSync;
let moved = false;
fs.readFileSync = function(p, ...rest) {
  const s = typeof p === "string" ? p : String(p);
  if (!moved && s.includes("/tests/holdout/")) {
    moved = true;
    fs.writeFileSync("b.txt", "two\\n");
    execFileSync("git", ["add", "b.txt"]);
    execFileSync("git", ["commit", "-qm", "mid-run"]);
  }
  return origRead.call(this, p, ...rest);
};
syncBuiltinESMExports();
`);
  const r = spawnSync(process.execPath, ["--import", hook, join(ROOT, "tests/discovery-bench.mjs"), "--check", "--quiet", "--set", "queries,holdout"], {
    cwd: repoDir,
    encoding: "utf8",
    env: { ...process.env, TOOLDRAWER_SCORES_DIR: dir },
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const headAfter = git("rev-parse", "HEAD");
  assert.notEqual(headBefore, headAfter);
  assert.match(r.stderr, /HEAD moved from/);
  const records = readScoreRecords(dir);
  assert.ok(records.length > 0);
  assert.ok(records.every((rec) => rec.dirty === true), "every record must be marked dirty after mid-run HEAD move");

  // Mid-run dirty-to-clean revert must also mark scores dirty (tree was dirty when scoring started).
  const dir2 = makeTmp();
  writeFileSync(join(repoDir, "a.txt"), "dirty-at-start\n");
  const revertHook = join(hookDir, "revert-dirty.mjs");
  writeFileSync(revertHook, `
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
const origRead = fs.readFileSync;
let reverted = false;
fs.readFileSync = function(p, ...rest) {
  const s = typeof p === "string" ? p : String(p);
  if (!reverted && s.includes("/tests/holdout/")) {
    reverted = true;
    execFileSync("git", ["checkout", "--", "a.txt"]);
  }
  return origRead.call(this, p, ...rest);
};
syncBuiltinESMExports();
`);
  const r2 = spawnSync(process.execPath, ["--import", revertHook, join(ROOT, "tests/discovery-bench.mjs"), "--check", "--quiet", "--set", "queries,holdout"], {
    cwd: repoDir,
    encoding: "utf8",
    env: { ...process.env, TOOLDRAWER_SCORES_DIR: dir2 },
  });
  assert.equal(r2.status, 0, r2.stdout + r2.stderr);
  assert.equal(git("status", "--porcelain", "--untracked-files=no"), "", "tree ended clean after revert");
  const records2 = readScoreRecords(dir2);
  assert.ok(records2.length > 0);
  assert.ok(records2.every((rec) => rec.dirty === true), "scores from a run that started dirty must stay marked dirty even after mid-run revert");
});

test("multi-set --check threshold failures exit 1, report every failing set in order, and still save scores", () => {
  const dir = makeTmp();
  const hookDir = makeTmp();
  const hook = join(hookDir, "fail-thresholds.mjs");
  const setsUrl = new URL("./discovery-sets.mjs", import.meta.url).href;
  writeFileSync(hook, `
import { registerHooks } from "node:module";
const target = ${JSON.stringify(setsUrl)};
registerHooks({
  load(url, context, nextLoad) {
    if (url === target) {
      return {
        format: "module",
        shortCircuit: true,
        source: \`export const TRAINING_SETS = ["queries"]; export const HELD_OUT_SETS = []; export const DISCOVERY_SETS = {
          queries: { top1: 1.01, top3: 1.01 },
          holdout: { top1: 0.5, top3: 0.5 },
          "dev-2": { top1: 1.01, top3: 1.01, minPerTool: 5 },
        };\`,
      };
    }
    return nextLoad(url, context);
  },
});
`);
  const r = spawnSync(process.execPath, ["--import", hook, "tests/discovery-bench.mjs", "--check", "--quiet", "--set", "queries,holdout,dev-2"], {
    cwd: ROOT,
    encoding: "utf8",
    env: { ...process.env, TOOLDRAWER_SCORES_DIR: dir },
  });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /tests\/queries\. Expected at least .* tests\/dev-2\./);
  assert.doesNotMatch(r.stderr, /tests\/holdout\./);

  const records = readScoreRecords(dir);
  const byMetric = (metric) => records.find((rec) => rec.tool === null && rec.metric === metric);
  assert.equal(byMetric("top1_rate")?.verdict, "fail");
  assert.equal(byMetric("holdout_top1_rate")?.verdict, "pass");
  assert.equal(byMetric("dev2_top1_rate")?.verdict, "fail");
});
