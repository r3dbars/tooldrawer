import test from "node:test";
import assert from "node:assert/strict";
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
  for (const script of [check, read("scripts/check-fast.mjs"), read("scripts/release.mjs")]) {
    assert.match(script, /node_modules\/\.bin\/wrangler/);
    assert.doesNotMatch(script, /(run|spawn)\("wrangler"/);
  }
  assert.match(check, /\.bun-version/);
  assert.match(check, /rmSync\(new URL\("dist\/check-worker"/);
  assert.match(check, /"test", "--prefix", "packages\/tooldrawer"/);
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

