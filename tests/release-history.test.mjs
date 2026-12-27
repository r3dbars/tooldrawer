import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const release = fileURLToPath(new URL("../scripts/release.mjs", import.meta.url));

// Use local repos and a fake candidate whose checks cannot deploy or contact npm.
test("historical release selects only the approved, pushed dev commit", t => {
  const root = mkdtempSync(join(tmpdir(), "release-history-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const origin = join(root, "remote.git"), dev = join(root, "current"), target = join(root, "candidate clone");
  const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com",
    "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  git(root, "init", "--bare", "-b", "dev", origin);
  git(root, "clone", origin, dev);
  const commit = (cwd, msg) => {
    git(cwd, "add", ".");
    git(cwd, "commit", "--allow-empty", "-m", msg);
    return git(cwd, "rev-parse", "HEAD");
  };
  const base = commit(dev, "base");
  git(dev, "push", "origin", base + ":refs/heads/main");
  mkdirSync(join(dev, "scripts"));
  writeFileSync(join(dev, "scripts/release.mjs"), `
    export function requireCandidateScores(sha) { console.log("candidate", sha); }
    export function requirePublishedPackage() { console.log("registry"); }
    export function requireSamePackage() { console.log("contents"); return []; }
    export function requireScores() { console.log("scores"); return {}; }
    export function publishRelease(sha) { console.log("fake publication", sha); }
  `);
  writeFileSync(join(dev, "scripts/models.mjs"), 'console.log("models")');
  writeFileSync(join(dev, "scripts/verify-local-package.mjs"), 'console.log("local package")');
  writeFileSync(join(dev, "package.json"), JSON.stringify({ private: true, scripts: { check: "echo candidate-check" } }));
  const sha = commit(dev, "approved");
  git(dev, "push", "origin", "dev");
  git(root, "clone", origin, target);
  const tip = commit(dev, "later work");
  git(dev, "push", "origin", "dev");

  const run = (id, ...args) => {
    const result = spawnSync(process.execPath, [release, "--from-dev", id, target, ...args],
      { cwd: dev, encoding: "utf8", env: { ...process.env, TOOLDRAWER_SECRETS_FILE: "" } });
    if (result.error) throw result.error;
    return { status: result.status, output: result.stdout + result.stderr };
  };
  const refused = (pattern, ...args) => {
    const result = run(...args);
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, pattern);
    assert.doesNotMatch(result.output, /fake publication/);
  };
  for (const url of ["https://github.com/r3dbars/tooldrawer.git", "git@example.com:r3dbars/tooldrawer"]) {
    git(dev, "remote", "set-url", "origin", url);
    refused(/Public repository releases are on hold/, sha, "--publish", sha);
  }
  git(dev, "remote", "set-url", "origin", origin);
  const check = run(sha);
  assert.equal(check.status, 0, check.output);
  assert.match(check.output, /candidate [a-f0-9]+\s+registry\s+contents\s+models\s+local package[\s\S]*candidate-check[\s\S]*scores/);
  assert.ok(check.output.includes("--from-dev " + sha) && check.output.includes("--publish " + sha));
  assert.doesNotMatch(check.output, /fake publication/);
  const published = run(sha, "--publish", sha);
  assert.equal(published.status, 0, published.output);
  assert.ok(published.output.includes("fake publication " + sha));
  assert.equal(git(dev, "rev-parse", "HEAD"), tip);
  assert.equal(git(target, "rev-parse", "HEAD"), sha);

  refused(/full-commit/, sha.slice(0, 7));
  refused(/reviewed commit has changed/, tip);
  refused(/check the current commit first/, sha, "--publish", tip);
  git(target, "remote", "set-url", "--push", "origin", join(root, "wrong"));
  refused(/matching origin/, sha);
  git(target, "remote", "set-url", "--push", "origin", origin);
  writeFileSync(join(target, "untracked"), "edit");
  refused(/Commit your changes/, sha);
  const unpushed = commit(target, "local only");
  refused(/history of origin\/dev/, unpushed);
  git(target, "switch", "--detach", sha);
  refused(/Release from dev only/, sha);
  git(target, "switch", "-c", "fixture", sha);
  git(target, "branch", "-f", "dev", sha);
  git(target, "switch", "dev");
  git(dev, "push", "origin", tip + ":refs/heads/main");
  refused(/Integrate the latest main/, sha);
});
