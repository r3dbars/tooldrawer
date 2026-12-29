import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { CI_PARTS, STEPS, parseShard, runCheck, unitTestArgs, unitTests } from "../scripts/check.mjs";

const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const pkg = JSON.parse(read("package.json"));
const lock = JSON.parse(read("package-lock.json"));

test("root dependencies are pinned to the exact versions in the lockfile", () => {
  const all = { ...pkg.dependencies, ...pkg.devDependencies };
  for (const [name, version] of Object.entries(all)) {
    assert.match(version, /^\d+\.\d+\.\d+$/, name + " must be an exact version");
    assert.equal(lock.packages["node_modules/" + name]?.version, version, name + " lockfile version");
  }
  assert.ok(pkg.devDependencies.wrangler, "wrangler is a devDependency, not a global tool");
});

test("bun is pinned and check uses the local wrangler", () => {
  assert.match(read(".bun-version").trim(), /^\d+\.\d+\.\d+$/);
  const check = read("scripts/check.mjs");
  for (const file of ["scripts/local-worker.mjs", "scripts/release.mjs"]) assert.match(read(file), /node_modules\/\.bin\/wrangler/);
  for (const file of ["scripts/check.mjs", "scripts/check-fast.mjs", "scripts/local-worker.mjs", "scripts/release.mjs"])
    assert.doesNotMatch(read(file), /(run|spawn)\("wrangler"/);
  assert.match(check, /\.bun-version/);
  assert.match(check, /rmSync\(join\(cwd, "dist\/check-worker"\)/);
  assert.match(check, /"test", "--prefix", "packages\/tooldrawer"/);
});

test("Wrangler refuses to deploy unless the release or a dry run asks", () => {
  const guard = read("wrangler.toml").match(/^\[build\]\ncommand = "node (\S+)"$/m)?.[1];
  const run = env => spawnSync(process.execPath, [guard], { cwd: new URL("..", import.meta.url), encoding: "utf8", env });
  for (const WRANGLER_COMMAND of ["deploy", "versions upload"]) {
    const refused = run({ WRANGLER_COMMAND });
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /^Refused: .*npm run release/);
    for (const TOOLDRAWER_DEPLOY of ["release", "dry-run"]) assert.equal(run({ WRANGLER_COMMAND, TOOLDRAWER_DEPLOY }).status, 0);
  }
  for (const WRANGLER_COMMAND of ["dev", "types"]) assert.equal(run({ WRANGLER_COMMAND }).status, 0);
  assert.equal(pkg.scripts["check:worker"], "TOOLDRAWER_DEPLOY=dry-run wrangler deploy --dry-run");
});

test("npm publish works only in the CLI's folder", () => {
  assert.equal(pkg.private, true, "the root shares the CLI's name, so publishing it would replace the CLI");
  assert.equal(JSON.parse(read("packages/tooldrawer/package.json")).private, undefined);
});

// Verify every active job/matrix shard in check.yml executes and covers all of STEPS.
function assertCheckWorkflowCoverage(ci) {
  const jobsSection = ci.split(/^jobs:\n/m)[1];
  assert.ok(jobsSection, "check.yml must define jobs");
  const jobBlocks = [...jobsSection.matchAll(/^ {2}([\w-]+):\n([\s\S]*?)(?=^ {2}[\w-]+:\n|(?![\s\S]))/gm)];
  assert.ok(jobBlocks.length >= 1, "check.yml must define at least one job");

  const covered = new Set();
  const unitShards = [];
  for (const [, jobName, body] of jobBlocks) {
    const jobIf = body.match(/^ {4}if: (.+)$/m)?.[1];
    assert.equal(jobIf, undefined, `job ${jobName} must always run`);
    assert.match(body, /^ {4}runs-on: ubuntu-latest$/m, `job ${jobName} must use a GitHub-hosted runner`);
    assert.doesNotMatch(body, /^\s+exclude:/m, `job ${jobName} matrix must not exclude shards`);
    assert.doesNotMatch(body, /^\s+continue-on-error:/m, `job ${jobName} must not swallow failures`);
    const matrixMatch = body.match(/^ {8}shard:\s*\[([^\]]+)\]/m);
    const matrixShards = matrixMatch
      ? matrixMatch[1].split(",").map(s => Number(s.trim())).filter(Number.isInteger)
      : null;
    const stepsPart = body.split(/^ {4}steps:\n/m)[1] ?? "";
    const stepBlocks = stepsPart.split(/^ {6}- /m).slice(1);
    const activeRuns = [];
    for (const step of stepBlocks) {
      const runMatch = step.match(/^\s*run:\s*npm run check(?: -- --part ([\w-]+)(?: --shard (\d+\/\d+))?)?$/m);
      if (!runMatch) continue;
      const [, part, shard] = runMatch;
      const ifMatch = step.match(/^\s*if:\s*(.+)$/m);
      if (matrixShards) {
        if (!ifMatch) {
          for (const _ of matrixShards) activeRuns.push({ part, shard });
        } else {
          const cond = ifMatch[1].trim();
          const eq = /^matrix\.shard == (\d+)$/.exec(cond);
          assert.ok(eq, `unexpected step condition for check in ${jobName}: ${cond}`);
          const target = Number(eq[1]);
          assert.ok(matrixShards.includes(target), `step condition references shard ${target} missing from matrix [${matrixShards}]`);
          activeRuns.push({ part, shard, matrixShard: target });
        }
      } else {
        assert.equal(ifMatch, null, `check step in ${jobName} must not be conditional`);
        activeRuns.push({ part, shard });
      }
    }
    if (matrixShards) {
      assert.equal(activeRuns.length, matrixShards.length, `every matrix shard in ${jobName} must run check once`);
    }
    for (const { part, shard, matrixShard } of activeRuns) {
      if (!part) {
        for (const step of STEPS) covered.add(step);
      } else {
        assert.ok(Object.hasOwn(CI_PARTS, part), "unknown CI part in check.yml: " + part);
        for (const step of CI_PARTS[part]) {
          assert.ok(STEPS.includes(step), "CI_PARTS step not in STEPS: " + step);
          covered.add(step);
        }
        if (CI_PARTS[part].includes("unit-tests")) {
          assert.ok(shard, `part ${part} runs unit-tests without a shard`);
          const parsed = parseShard(shard);
          if (matrixShard !== undefined) assert.equal(parsed.index, matrixShard, "matrix.shard must match --shard index");
          unitShards.push(parsed);
        } else {
          assert.equal(shard, undefined, `part ${part} must not pass --shard`);
        }
      }
    }
  }
  assert.deepEqual([...covered].sort(), [...STEPS].sort(), "check.yml must cover every step in STEPS");
  if (unitShards.length) {
    const totals = new Set(unitShards.map(s => s.total));
    assert.equal(totals.size, 1, "unit shards must agree on total");
    const [total] = totals;
    assert.deepEqual(
      unitShards.map(s => s.index).sort((a, b) => a - b),
      Array.from({ length: total }, (_, i) => i + 1),
      "unit shards must cover 1..N without gaps or duplicates",
    );
  }
}

test("CI runs every check step with SHA-pinned actions, cache safety and read-only permissions", () => {
  const ci = read(".github/workflows/check.yml");
  assert.match(ci, /^permissions:\n {2}contents: read$/m);
  assert.match(ci, /^ {2}push:\n {4}branches: \[dev, main\]/m);
  assert.match(ci, /^ {2}pull_request:\n {4}branches: \[dev, main\]/m);
  assert.match(ci, /cancel-in-progress: true/);
  assert.match(ci, /bun-version-file: \.bun-version/);
  assert.doesNotMatch(ci, /npm ci[^\n]*(?<!&)&\s*$/m, "npm ci must not run concurrently against shared cache");

  assertCheckWorkflowCoverage(ci);
  // Prove disabling or weakening a shard in matrix, step `if:`, `exclude:`, or `continue-on-error:` fails.
  assert.throws(() => assertCheckWorkflowCoverage(ci.replace("shard: [1, 2]", "shard: [1]")));
  assert.throws(() => assertCheckWorkflowCoverage(ci.replace("runs-on: ubuntu-latest", "if: false\n    runs-on: ubuntu-latest")));
  assert.throws(() => assertCheckWorkflowCoverage(ci.replace("runs-on: ubuntu-latest", "runs-on: self-hosted")));
  assert.throws(() => assertCheckWorkflowCoverage(ci.replace("if: matrix.shard == 2", "if: false && matrix.shard == 2")));
  assert.throws(() => assertCheckWorkflowCoverage(ci.replace("shard: [1, 2]", "shard: [1, 2]\n        exclude:\n          - shard: 2")));
  assert.throws(() => assertCheckWorkflowCoverage(ci.replace("if: matrix.shard == 2", "if: matrix.shard == 2\n        continue-on-error: true")));

  // Cache safety: full keys (including OS + lockfile / all model manifests), push-only saves, transient prune.
  assert.doesNotMatch(ci, /uses:\s*actions\/cache@/, "check.yml must use cache/restore + conditional cache/save");
  const runtimeKeys = [...ci.matchAll(/key:\s*(edit-video-runtime-[^\n]+)/g)].map(m => m[1]);
  assert.ok(runtimeKeys.length >= 2);
  for (const key of runtimeKeys) {
    assert.ok(key.includes("${{ runner.os }}"), key);
    assert.ok(key.includes("'scripts/edit-video-runtime.mjs'"), key);
    assert.ok(key.includes("'package-lock.json'"), key);
  }
  const modelKey = ci.match(/key:\s*(tooldrawer-models-[^\n]+)/)?.[1];
  assert.ok(modelKey, "check.yml caches pinned local models");
  for (const required of [
    "${{ runner.os }}",
    "'src/tools/model-files.json'",
    "'src/tools/*/*origin*.json'",
    "'packages/tooldrawer/src/core/origin-models.json'",
    "'packages/tooldrawer/src/shared/*.json'",
  ]) {
    assert.ok(modelKey.includes(required), `model cache key missing ${required}: ${modelKey}`);
  }
  // Dynamically verify every JSON model manifest imported by assets.mjs is covered by modelKey globs.
  const assetsSrc = read("packages/tooldrawer/src/core/assets.mjs");
  const manifestImports = [...assetsSrc.matchAll(/from\s+"(\.\.?\/[^"]+\.json)"/g)].map(m => m[1]);
  assert.ok(manifestImports.length >= 8, "assets.mjs imports pinned model manifests");
  for (const rel of manifestImports) {
    const resolved = rel.startsWith("../shared/") ? "packages/tooldrawer/src/shared/" + rel.slice("../shared/".length)
      : "packages/tooldrawer/src/core/" + rel.slice("./".length);
    const coveredByKey = modelKey.includes(`'${resolved}'`) ||
      (resolved.startsWith("packages/tooldrawer/src/shared/") && modelKey.includes("'packages/tooldrawer/src/shared/*.json'"));
    assert.ok(coveredByKey, `model cache key omits manifest ${resolved}`);
  }
  assert.match(ci, /Prune transient files before saving model cache/);
  assert.match(ci, /caption-analysis.*reframe-analysis.*find-moments-index/);
  const totalSaves = [...ci.matchAll(/uses:\s*actions\/cache\/save@/g)].length;
  const saves = [...ci.matchAll(/^\s+if:\s*([^\n]+)\n\s+uses:\s*actions\/cache\/save@/gm)].map(m => m[1].trim());
  assert.equal(totalSaves, 2, "only shard 1 runtime and package models save on push");
  assert.equal(saves.length, totalSaves, "every actions/cache/save must have an immediately preceding if:");
  for (const cond of saves) assert.match(cond, /^github\.event_name == 'push'(?: && [^|]+)?$/, cond);

  const uses = [...ci.matchAll(/uses: (\S+)/g)].map(m => m[1]);
  assert.ok(uses.length >= 6);
  for (const action of uses) assert.match(action, /@[0-9a-f]{40}$/, action + " must be pinned to a commit");
});

test("sharded unit tests place --test-shard before sorted file paths and partition cleanly", t => {
  for (const bad of ["0/2", "3/2", "01/2", "-1/2", "1/0", "abc", "", undefined]) {
    assert.throws(() => parseShard(bad), String(bad));
  }
  assert.deepEqual(parseShard("1/2"), { index: 1, total: 2, flag: "--test-shard=1/2" });
  assert.deepEqual(parseShard("1/1"), { index: 1, total: 1, flag: "--test-shard=1/1" });

  const s1 = unitTestArgs("1/2");
  const s2 = unitTestArgs("2/2");
  const shardAt = s1.indexOf("--test-shard=1/2");
  const firstFile = s1.findIndex(a => a.endsWith(".test.mjs"));
  assert.ok(shardAt > 0 && firstFile > shardAt, "--test-shard must precede test file paths");
  assert.deepEqual(s1.slice(firstFile), s2.slice(firstFile), "both shards expand identical sorted file lists");
  assert.ok(s1.filter(a => a.endsWith(".test.mjs")).length > 100);

  // Reject unsupported globs and empty file lists instead of passing literal globs to node.
  const dir = mkdtempSync(join(tmpdir(), "td-shard-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "tests"), { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ scripts: { test: "node --test tests/**/*.test.mjs" } }));
  assert.throws(() => unitTestArgs("1/2", { root: dir }), /Unsupported glob/);
  writeFileSync(join(dir, "package.json"), JSON.stringify({ scripts: { test: "node --test tests/*.test.mjs" } }));
  assert.throws(() => unitTestArgs("1/2", { root: dir }), /No unit test files/);

  // Prove Node actually splits files across 1/2 and 2/2 with zero overlap or drops,
  // and preserves space-separated option values (e.g. --test-concurrency 4) before following options.
  writeFileSync(join(dir, "tests/a.test.mjs"), 'import test from "node:test"; test("only-a", () => { console.log("RAN:A"); });\n');
  writeFileSync(join(dir, "tests/b.test.mjs"), 'import test from "node:test"; test("only-b", () => { console.log("RAN:B"); });\n');
  writeFileSync(join(dir, "package.json"), JSON.stringify({
    scripts: { test: "node --test --test-concurrency 4 --test-timeout=300000 tests/*.test.mjs" },
  }));
  const withVal = unitTestArgs("1/2", { root: dir });
  assert.deepEqual(withVal, [
    "--test", "--test-shard=1/2", "--test-concurrency", "4", "--test-timeout=300000",
    join("tests", "a.test.mjs"), join("tests", "b.test.mjs"),
  ]);
  writeFileSync(join(dir, "package.json"), JSON.stringify({
    scripts: { test: "node --test --test-timeout=300000 --test-concurrency 4 --test-isolation none tests/*.test.mjs" },
  }));
  assert.deepEqual(unitTestArgs("1/2", { root: dir }), [
    "--test", "--test-shard=1/2", "--test-timeout=300000", "--test-concurrency", "4", "--test-isolation", "none",
    join("tests", "a.test.mjs"), join("tests", "b.test.mjs"),
  ]);
  // Boolean flags before positional directories must not swallow the directory path.
  writeFileSync(join(dir, "package.json"), JSON.stringify({
    scripts: { test: "node --test --test-only tests --test-timeout=300000" },
  }));
  assert.deepEqual(unitTestArgs("1/2", { root: dir }), [
    "--test", "--test-shard=1/2", "--test-only", "--test-timeout=300000", "tests",
  ]);
  // `--` separator and post-`--` args are preserved verbatim.
  writeFileSync(join(dir, "package.json"), JSON.stringify({
    scripts: { test: "node --test tests/*.test.mjs -- --custom-arg" },
  }));
  assert.deepEqual(unitTestArgs("1/2", { root: dir }), [
    "--test", "--test-shard=1/2", join("tests", "a.test.mjs"), join("tests", "b.test.mjs"), "--", "--custom-arg",
  ]);
  writeFileSync(join(dir, "package.json"), JSON.stringify({
    scripts: { test: "node --test -- -dash.test.mjs" },
  }));
  assert.deepEqual(unitTestArgs("1/2", { root: dir }), ["--test", "--test-shard=1/2", "--", "-dash.test.mjs"]);
  // Reject shell operators, quotes, missing option values, and duplicate --test-shard.
  for (const [script, pattern] of [
    ["node --test --test-concurrency --test-timeout=300000 tests/*.test.mjs", /Missing value for --test-concurrency/],
    ["node --test --test-shard=1/3 tests/*.test.mjs", /already specifies --test-shard/],
    ['node --test --test-name-pattern "foo bar" tests/*.test.mjs', /Unsupported shell syntax/],
    ["node --test tests/*.test.mjs && echo done", /Unsupported shell syntax/],
  ]) {
    writeFileSync(join(dir, "package.json"), JSON.stringify({ scripts: { test: script } }));
    assert.throws(() => unitTestArgs("1/2", { root: dir }), pattern, script);
  }

  writeFileSync(join(dir, "package.json"), JSON.stringify({
    scripts: { test: "node --test --test-concurrency 4 --test-timeout=300000 tests/*.test.mjs" },
  }));
  const childEnv = { ...process.env };
  delete childEnv.NODE_TEST_CONTEXT;
  const r1 = spawnSync(process.execPath, unitTestArgs("1/2", { root: dir }), { cwd: dir, encoding: "utf8", env: childEnv });
  const r2 = spawnSync(process.execPath, unitTestArgs("2/2", { root: dir }), { cwd: dir, encoding: "utf8", env: childEnv });
  assert.equal(r1.status, 0, r1.stderr);
  assert.equal(r2.status, 0, r2.stderr);
  const ran1 = (r1.stdout + r1.stderr).match(/RAN:[AB]/g) ?? [];
  const ran2 = (r2.stdout + r2.stderr).match(/RAN:[AB]/g) ?? [];
  assert.equal(ran1.length, 1, "shard 1/2 runs exactly one file");
  assert.equal(ran2.length, 1, "shard 2/2 runs exactly one file");
  assert.deepEqual([...ran1, ...ran2].sort(), ["RAN:A", "RAN:B"], "shards cover all files without overlap");
});

test("every unit test file runs once, and tests/alone/ runs by itself after the others", async t => {
  const onDisk = readdirSync(new URL(".", import.meta.url), { recursive: true }).filter(f => f.endsWith(".test.mjs")).map(f => join("tests", f)).sort();
  const alone = onDisk.filter(f => f.startsWith(join("tests", "alone")));
  assert.deepEqual(alone, [join("tests", "alone", "scale-regression.test.mjs")]);
  assert.deepEqual([...unitTestArgs("1/2").filter(a => a.endsWith(".test.mjs")), ...alone].sort(), onDisk);

  const calls = async (shard, failing) => {
    const seen = [];
    const run = async (cmd, ...args) => { seen.push(cmd === "npm" ? args.join(" ") : "shard"); if (seen.length === failing) throw Error("failed"); };
    const failed = await unitTests(run, shard).then(() => false, () => true);
    return [seen, failed];
  };
  assert.deepEqual(await calls(), [["test"], false]);
  assert.deepEqual(await calls("1/2"), [["shard", "run posttest"], false]);
  assert.deepEqual(await calls("2/2"), [["shard"], false]);
  assert.deepEqual(await calls("1/2", 1), [["shard"], true]);
  assert.deepEqual(await calls("1/2", 2), [["shard", "run posttest"], true]);

  // npm itself starts posttest after test, and either one can fail the command.
  const dir = mkdtempSync(join(tmpdir(), "td-posttest-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [main, last, ran, ok] of [[0, 0, "main alone", true], [1, 0, "main", false], [0, 1, "main alone", false]]) {
    const say = (word, code) => `node -e "console.log('RAN:${word}');process.exitCode=${code}"`;
    writeFileSync(join(dir, "package.json"), JSON.stringify({ scripts: { test: say("main", main), posttest: say("alone", last) } }));
    const r = spawnSync("npm test", { cwd: dir, encoding: "utf8", shell: true });
    assert.deepEqual([[...r.stdout.matchAll(/^RAN:(\w+)/gm)].map(m => m[1]).join(" "), r.status === 0], [ran, ok], r.stderr);
  }
});

test("runCheck validates --part/--shard strictly and never saves partial scores", async () => {
  const git = { commit: "0123456789abcdef0123456789abcdef01234567", dirty: false };
  let writes = 0, saves = 0, ran = [];
  const opts = { git, write: () => { writes++; }, save: () => { saves++; return { added: 0, kept: 0 }; }, log: () => {} };

  for (const bad of [{ part: "" }, { part: "nope" }, { part: "toString" }, { shard: "1/2" }, { part: "package", shard: "1/2" }, { part: "unit", shard: "3/2" }]) {
    await assert.rejects(runCheck({ ...opts, ...bad, body: () => { ran.push("bad"); } }));
  }
  assert.deepEqual(ran, []);
  assert.equal(writes, 0);
  assert.equal(saves, 0);

  await runCheck({
    ...opts, part: "unit", shard: "2/2",
    body: async (steps, { only, shard }) => {
      assert.deepEqual([...only], CI_PARTS.unit);
      assert.equal(shard, "2/2");
      for (const name of CI_PARTS.unit) await steps.step(name, () => { ran.push(name); });
    },
  });
  assert.deepEqual(ran, CI_PARTS.unit);
  assert.equal(writes, 0, "partial runs must not write gate scores");
  assert.equal(saves, 0, "partial runs must not save durable scores");

  // CLI argument guards exit 2 before doing work.
  const cli = (args, env) => spawnSync(process.execPath, ["scripts/check.mjs", ...args], {
    cwd: new URL("..", import.meta.url), encoding: "utf8", env: { ...process.env, ...env },
  });
  assert.equal(cli(["--help"]).status, 0);
  assert.equal(cli(["--part", "toString"]).status, 2);
  assert.equal(cli(["--shard", "1/2"]).status, 2);
  assert.equal(cli(["--part", "package", "--shard", "1/2"]).status, 2);
  assert.equal(cli([], { npm_lifecycle_event: "check", npm_config_part: "true" }).status, 2);
});
