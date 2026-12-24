import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkThresholds, resolveSets } from "./discovery-bench.mjs";
import { DISCOVERY_SETS } from "./discovery-sets.mjs";
import { discoveryPrefix } from "../scripts/loop/collect.mjs";
import { validateScore } from "../scripts/loop/contracts.mjs";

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
  assert.deepEqual(resolveSets({ "all-sets": true }), ALL_SETS);

  assert.throws(() => resolveSets({ "all-sets": true, set: "queries" }), /Choose only one/);
  assert.throws(() => resolveSets({ "all-sets": true, holdout: true }), /Choose only one/);
  assert.throws(() => resolveSets({ set: "queries", holdout: true }), /Choose only one/);

  for (const bad of ["", "   ", ",", "queries,", ",queries", "queries,,holdout"]) {
    assert.throws(() => resolveSets({ set: bad }), /Invalid --set list/, JSON.stringify(bad));
  }
  assert.throws(() => resolveSets({ set: "no-such-set" }), /Unknown set no-such-set/);
  assert.throws(() => resolveSets({ set: "queries,no-such-set" }), /Unknown set no-such-set/);
  assert.throws(() => resolveSets({ set: "toString" }), /Unknown set toString/);
  assert.throws(() => resolveSets({ set: "constructor" }), /Unknown set constructor/);
  assert.throws(() => resolveSets({ set: "queries,queries" }), /Duplicate set queries/);
  assert.throws(() => resolveSets({ "all-sets": true }, {}), /No discovery sets selected/);
});

test("checkThresholds collects failures in set order and guards zero total", () => {
  const sets = { a: { top1: 0.98, top3: 0.99 }, b: { top1: 0.95, top3: 0.97 }, c: { top1: 0.9, top3: 0.95 } };
  const ok = [
    { folder: "a", result: { combined: { top1: 99, top3: 100, total: 100 } } },
    { folder: "b", result: { combined: { top1: 95, top3: 97, total: 100 } } },
  ];
  assert.deepEqual(checkThresholds(ok, sets), []);

  const failing = [
    { folder: "a", result: { combined: { top1: 97, top3: 100, total: 100 } } },
    { folder: "b", result: { combined: { top1: 96, top3: 98, total: 100 } } },
    { folder: "c", result: { combined: { top1: 0, top3: 0, total: 0 } } },
  ];
  const msgs = checkThresholds(failing, sets);
  assert.equal(msgs.length, 2);
  assert.match(msgs[0], /tests\/a\.$/);
  assert.match(msgs[1], /tests\/c\.$/);
});

test("CLI exit codes: --help exits 0, bad flags exit 2, invalid set lists and conflicts exit 1 with no scores written", () => {
  const help = runBench(["--help"]);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /--all-sets/);

  assert.equal(runBench(["--unknown-flag"]).status, 2);
  assert.equal(runBench(["--set", ""]).status, 2);

  for (const args of [
    ["--set", "no-such-set"],
    ["--set", "queries,no-such-set"],
    ["--set", "queries,queries"],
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
});

test("multi-set --set matches serial runs identically in scores, ordering, stdout, and independence", () => {
  const serialDir = makeTmp();
  const s1 = runBench(["--check", "--quiet", "--set", "queries"], { env: { TOOLDRAWER_SCORES_DIR: serialDir } });
  const s2 = runBench(["--check", "--quiet", "--set", "holdout"], { env: { TOOLDRAWER_SCORES_DIR: serialDir } });
  assert.equal(s1.status, 0, s1.stderr);
  assert.equal(s2.status, 0, s2.stderr);

  const multiDir = makeTmp();
  const multi = runBench(["--check", "--quiet", "--set", "queries,holdout"], { env: { TOOLDRAWER_SCORES_DIR: multiDir } });
  assert.equal(multi.status, 0, multi.stderr);

  const serialRecords = readScoreRecords(serialDir);
  const multiRecords = readScoreRecords(multiDir);
  assert.deepEqual(stripAt(multiRecords), stripAt(serialRecords));

  // Reverse order emits holdout records first, then queries records, with identical values.
  const revDir = makeTmp();
  const rev = runBench(["--check", "--quiet", "--set", "holdout,queries"], { env: { TOOLDRAWER_SCORES_DIR: revDir } });
  assert.equal(rev.status, 0, rev.stderr);
  const revRecords = readScoreRecords(revDir);
  const isHoldout = (r) => r.metric.startsWith("holdout_");
  const expectedRev = [...serialRecords.filter(isHoldout), ...serialRecords.filter((r) => !isHoldout(r))];
  assert.deepEqual(stripAt(revRecords), stripAt(expectedRev));

  const headings = (out) => out.split("\n").filter((l) => l.startsWith("Discovery benchmark (") || l.startsWith("Combined "));
  assert.deepEqual(headings(multi.stdout), headings(s1.stdout + s2.stdout));
  assert.deepEqual(
    rev.stdout.split("\n").filter((l) => l.startsWith("Discovery benchmark (")),
    ["Discovery benchmark (tests/holdout)", "Discovery benchmark (tests/queries)"]
  );
});

test("--all-sets runs every registered set in DISCOVERY_SETS order and honors --no-scores", () => {
  const dir = makeTmp();
  const r = runBench(["--check", "--quiet", "--all-sets"], { env: { TOOLDRAWER_SCORES_DIR: dir } });
  assert.equal(r.status, 0, r.stderr);
  const headings = r.stdout.split("\n").filter((l) => l.startsWith("Discovery benchmark ("));
  assert.deepEqual(headings, ALL_SETS.map((s) => `Discovery benchmark (tests/${s})`));

  const records = readScoreRecords(dir);
  const combinedMetrics = records.filter((rec) => rec.tool === null && rec.metric.endsWith("top1_rate")).map((rec) => rec.metric);
  assert.deepEqual(combinedMetrics, ALL_SETS.map((s) => discoveryPrefix(s) + "top1_rate"));

  const noScoresDir = makeTmp();
  const noScores = runBench(["--check", "--quiet", "--all-sets", "--no-scores"], { env: { TOOLDRAWER_SCORES_DIR: noScoresDir } });
  assert.equal(noScores.status, 0, noScores.stderr);
  assert.deepEqual(readScoreRecords(noScoresDir), []);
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
        source: \`export const DISCOVERY_SETS = {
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
