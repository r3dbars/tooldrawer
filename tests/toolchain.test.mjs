import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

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

test("CI runs the check with SHA-pinned actions and read-only permissions", () => {
  const ci = read(".github/workflows/check.yml");
  assert.match(ci, /^permissions:\n {2}contents: read$/m);
  assert.match(ci, /branches: \[dev, main\]/);
  assert.match(ci, /cancel-in-progress: \$\{\{ github\.event_name == 'pull_request' \}\}/);
  assert.match(ci, /bun-version-file: \.bun-version/);
  assert.match(ci, /run: npm run check$/m);
  const uses = [...ci.matchAll(/uses: (\S+)/g)].map(m => m[1]);
  assert.ok(uses.length >= 3);
  for (const action of uses) assert.match(action, /@[0-9a-f]{40}$/, action + " must be pinned to a commit");
});

