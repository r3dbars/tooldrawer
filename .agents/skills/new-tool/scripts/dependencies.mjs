// Clone installed dependencies without sharing writable caches or install state.
import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync, realpathSync, renameSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";

const source = realpathSync(process.argv[2]);
assert.equal(process.platform, "darwin", "Use npm ci in both roots outside macOS");
const dirs = [".", "packages/tooldrawer"];
for (const dir of dirs) {
  for (const file of ["package.json", "package-lock.json"]) {
    assert(readFileSync(join(dir, file)).equals(readFileSync(join(source, dir, file))), "Dependency mismatch in " + dir);
  }
  const dest = join(dir, "node_modules");
  assert(!lstatSync(dest, { throwIfNoEntry: false }), "Refusing existing " + dest);
  assert(lstatSync(join(source, dest)).isDirectory());
  const installed = JSON.parse(readFileSync(join(source, dest, ".package-lock.json"))).packages;
  const locked = JSON.parse(readFileSync(join(dir, "package-lock.json"))).packages;
  for (const [name, pkg] of Object.entries(installed)) {
    assert(locked[name]?.version === pkg.version && locked[name]?.integrity === pkg.integrity, "Stale install: " + name);
  }
  execFileSync("npm", ["ls", "--all"], { cwd: join(source, dir) });
}
for (const dir of dirs) {
  assert(!lstatSync(join(dir, "node_modules"), { throwIfNoEntry: false }));
  const temp = mkdtempSync(join(dir, ".deps-"));
  try {
    execFileSync("/bin/cp", ["-cR", join(source, dir, "node_modules"), temp]);
    renameSync(join(temp, "node_modules"), join(dir, "node_modules"));
  } finally { rmSync(temp, { recursive: true, force: true }); }
}
