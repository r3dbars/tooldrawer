import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { CI_PARTS, STEPS, parseShard, runCheck, unitTestArgs } from "../scripts/check.mjs";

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

test("CI runs every check step with SHA-pinned actions, cache safety and read-only permissions", () => {
  const ci = read(".github/workflows/check.yml");
  assert.match(ci, /^permissions:\n {2}contents: read$/m);
  assert.match(ci, /^ {2}push:\n {4}branches: \[dev, main\]/m);
  assert.match(ci, /^ {2}pull_request:\n {4}branches: \[dev, main\]/m);
  assert.match(ci, /cancel-in-progress: \$\{\{ github\.event_name == 'pull_request' \}\}/);
  assert.match(ci, /bun-version-file: \.bun-version/);
  assert.doesNotMatch(ci, /npm ci[^\n]*&\s*$/m, "npm ci must not run concurrently against shared cache");

  const runs = [...ci.matchAll(/run: npm run check(?: -- --part ([\w-]+)(?: --shard (\d+\/\d+))?)?$/gm)];
  assert.ok(runs.length >= 1, "check.yml must invoke npm run check");
  const covered = new Set();
  const unitShards = [];
  for (const [, part, shard] of runs) {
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
        unitShards.push(parseShard(shard));
      } else {
        assert.equal(shard, undefined, `part ${part} must not pass --shard`);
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

  // Cache safety: full keys (including OS + lockfile / all model manifests), push-only saves, transient prune.
  const runtimeKeys = [...ci.matchAll(/key:\s*(edit-video-runtime-[^\n]+)/g)].map(m => m[1]);
  assert.ok(runtimeKeys.length >= 2);
  for (const key of runtimeKeys) {
    assert.ok(key.includes("${{ runner.os }}"), key);
    assert.ok(key.includes("'scripts/edit-video-runtime.mjs'"), key);
    assert.ok(key.includes("'package-lock.json'"), key);
  }
  const modelKey = ci.match(/key:\s*(tooldrawer-models-[^\n]+)/)?.[1];
  assert.ok(modelKey, "check.yml caches pinned local models");
  for (const required of ["${{ runner.os }}", "'src/tools/model-files.json'", "'packages/tooldrawer/src/core/origin-models.json'", "'packages/tooldrawer/src/shared/*.json'"]) {
    assert.ok(modelKey.includes(required), `model cache key missing ${required}: ${modelKey}`);
  }
  assert.match(ci, /Prune transient files before saving model cache/);
  assert.match(ci, /caption-analysis.*reframe-analysis.*find-moments-index/);
  const saves = [...ci.matchAll(/if:\s*([^\n]+)\n\s+uses:\s*actions\/cache\/save@/g)].map(m => m[1]);
  assert.equal(saves.length, 2, "only shard 1 runtime and package models save on push");
  for (const cond of saves) assert.match(cond, /github\.event_name == 'push'/, cond);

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

  // Prove Node actually splits files across 1/2 and 2/2 with zero overlap or drops.
  writeFileSync(join(dir, "tests/a.test.mjs"), 'import test from "node:test"; test("only-a", () => { console.log("RAN:A"); });\n');
  writeFileSync(join(dir, "tests/b.test.mjs"), 'import test from "node:test"; test("only-b", () => { console.log("RAN:B"); });\n');
  // Keep space-separated option values beside their flags, even before other options.
  const cmd = "node --test --test-concurrency 1 --test-timeout=10000 tests/*.test.mjs";
  writeFileSync(join(dir, "package.json"), JSON.stringify({ scripts: { test: cmd } }));
  assert.deepEqual(unitTestArgs("1/2", { root: dir }).slice(0, 5),
    ["--test", "--test-shard=1/2", "--test-concurrency", "1", "--test-timeout=10000"]);
  // Nested node --test needs its own runner, independent of this test process.
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const r1 = spawnSync(process.execPath, unitTestArgs("1/2", { root: dir }), { cwd: dir, env, encoding: "utf8" });
  const r2 = spawnSync(process.execPath, unitTestArgs("2/2", { root: dir }), { cwd: dir, env, encoding: "utf8" });
  assert.equal(r1.status, 0, r1.stderr);
  assert.equal(r2.status, 0, r2.stderr);
  const ran1 = (r1.stdout + r1.stderr).match(/RAN:[AB]/g) ?? [];
  const ran2 = (r2.stdout + r2.stderr).match(/RAN:[AB]/g) ?? [];
  assert.equal(ran1.length, 1, "shard 1/2 runs exactly one file");
  assert.equal(ran2.length, 1, "shard 2/2 runs exactly one file");
  assert.deepEqual([...ran1, ...ran2].sort(), ["RAN:A", "RAN:B"], "shards cover all files without overlap");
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
