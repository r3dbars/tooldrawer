import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { evidence, hostedJobs, jobEnv, pushStarts, sameWorkflow, skipsIn, staleInstall } from "../scripts/ci-local.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const read = path => readFileSync(join(root, path), "utf8");
const check = read(".github/workflows/check.yml"), local = read(".github/workflows/local-package.yml");
const jobs = (a = check, b = local) => hostedJobs(a, b, "20.12.0");

test("every hosted job is listed with the flags GitHub gives it", () => {
  const all = jobs();
  assert.deepEqual(all.filter(job => job.workflow === "Check").map(job => [job.id, job.node, job.args.slice(1).join(" ")]), [
    ["check:unit-and-gates", "26", "--part unit-and-gates --shard 1/2"], ["check:unit", "26", "--part unit --shard 2/2"],
    ["check:package", "26", "--part package"]]);
  const cells = all.filter(job => job.workflow === "Local package");
  assert.equal(cells.length, 11);
  assert.deepEqual(cells.filter(job => job.id === "local-package:20.12.0").map(job => job.os), ["ubuntu-latest"]);
  assert.deepEqual(cells.filter(job => !job.id).map(job => job.name), ["Read the Node floor", "Clean container"]);
});

test("a workflow this command does not understand stops it", () => {
  const changed = (yml, from, to) => { assert.ok(yml.includes(from), from); return yml.replace(from, to); };
  assert.throws(() => jobs(changed(check, "npm run check -- --part package", "npm run check -- --part package --quick")), /Check runs/);
  assert.throws(() => jobs(changed(check, "npm run check -- --part unit --shard 2/2", "npm test")), /one check per shard/);
  assert.throws(() => jobs(check + "\n  extra:\n    runs-on: ubuntu-latest\n    steps:\n      - run: true\n"), /Check job extra/);
  assert.throws(() => jobs(check, local + "\n  extra:\n    runs-on: ubuntu-latest\n"), /other jobs/);
  assert.throws(() => jobs(check, changed(local, "macos-latest, windows-latest", "macos-latest, freebsd-latest")), /freebsd/);
  assert.throws(() => jobs(check, changed(local, 'then args+=(--release); fi', 'then args+=(--release); fi\n          args+=(--new)')), /other flags/);
  assert.throws(() => jobs(check, changed(local, "        include:\n", "        include:\n          - os: macos-latest\n            node: \"26\"\n")), /matrix/);
});

test("any change to what a workflow does stops this command, however it is written", () => {
  const same = (file, yml) => sameWorkflow(".github/workflows/" + file, yml);
  same("check.yml", check); same("local-package.yml", local);
  same("check.yml", "# A new comment\n" + check.replace(/(actions\/checkout)@\S+ # \S+/, "$1@abc # v9"));
  for (const added of ["  lint: # new\n", '  "lint":\n', "      - run: npm run lint\n"]) assert.throws(() => same("check.yml", check + added), /check\.yml changed/);
  for (const [from, to] of [['- "LICENSE"', "- LICENSE.md"], ["    env:\n", "    env:\n      NEW: 1\n"], ["    paths:\n", "    paths-ignore:\n"]]) {
    assert.ok(local.includes(from));
    assert.throws(() => same("local-package.yml", local.replace(from, to)), /local-package\.yml changed/);
  }
});

test("only macOS on the same Node major counts as the same system", () => {
  const mac = { platform: "darwin", arch: "arm64" }, cell = name => jobs().find(job => job.name === name);
  assert.equal(evidence(cell("macos-latest / Node 24"), "24.21.0", mac).level, "same system");
  assert.equal(evidence(cell("macos-latest / Node 24"), "24.21.0", { platform: "darwin", arch: "x64" }).level, "partial");
  assert.equal(evidence(cell("macos-latest / Node 22"), "24.21.0", mac).level, "partial");
  assert.equal(evidence(cell("ubuntu-latest / Node 20.12.0"), "20.19.0", mac).why, "GitHub uses ubuntu-latest, this is darwin arm64. GitHub uses Node 20.12.0, this is 20.19.0");
  for (const name of ["windows-latest / Node 24", "ubuntu-24.04-arm / Node 24"]) assert.equal(evidence(cell(name), "24.21.0", mac).level, "partial");
  assert.equal(evidence(cell("Clean container"), "22.24.0", mac).level, "none");
  assert.equal(evidence(cell("macos-latest / Node 22"), undefined, mac).level, "none");
});

test("the path filter decides whether Local package starts", () => {
  assert.equal(pushStarts(check, ["docs/README.md"]), true);
  assert.equal(pushStarts(check, []), true, "Check has no path filter, so an empty commit starts it too");
  assert.equal(pushStarts(local, []), false);
  assert.equal(pushStarts(local, ["docs/README.md", "packages/tooldrawer.md"]), false);
  for (const file of ["packages/tooldrawer/src/cli.mjs", "LICENSE", "package.json"]) assert.equal(pushStarts(local, [file]), true, file);
  assert.throws(() => pushStarts(local.replaceAll('"LICENSE"', '"*.md"'), []), /path filter/);
});

test("installed packages must match the lockfile", () => {
  const lock = { packages: { "": {}, "node_modules/a": { version: "1.0.0", integrity: "x" }, "node_modules/win": { version: "1.0.0", optional: true } } };
  const installed = packages => staleInstall(lock, { packages });
  const a = { version: "1.0.0", integrity: "x" };
  assert.equal(installed({ "node_modules/a": a }), null);
  assert.match(installed({}), /not installed/);
  assert.match(installed({ "node_modules/a": { ...a, version: "1.0.1" } }), /1\.0\.1/);
  assert.match(installed({ "node_modules/a": { ...a, integrity: "y" } }), /node_modules\/a/);
  assert.match(installed({ "node_modules/a": a, "node_modules/b": a }), /not in the lockfile/);
});

test("jobs get no tokens, and skips are counted", () => {
  const env = jobEnv({ HOME: "/h", PATH: "/bin", GH_TOKEN: "t", NPM_TOKEN: "t", NODE_OPTIONS: "--import=x", npm_config_registry: "x" }, "/n/bin", "run");
  assert.deepEqual(Object.keys(env).sort(), ["HOME", "PATH", "TOOLDRAWER_DIAGNOSTICS", "TOOLDRAWER_QA_RUN", "WRANGLER_SEND_METRICS", "npm_config_userconfig"]);
  assert.deepEqual([env.PATH.split(":")[0], env.TOOLDRAWER_DIAGNOSTICS], ["/n/bin", "audit"]);
  assert.equal(skipsIn("✔ 5 passed, 0 failed, 2 skipped in\n✔ 1 passed, 0 failed, 1 skipped"), 3);
  assert.equal(skipsIn("nothing"), null);
  assert.equal(skipsIn("", { checks: [{ status: "skip" }, { status: "pass" }] }), 1);
});

// A small repository whose check.mjs does what CHECK says, so the real command runs in seconds.
function repo(t, body = "process.exit(0)") {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "td-ci-local-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const file of [".github/workflows/check.yml", ".github/workflows/local-package.yml", "scripts/ci-local.mjs", "scripts/args.mjs"])
    cpSync(join(root, file), join(dir, file), { recursive: true });
  for (const at of ["", "packages/tooldrawer/"]) {
    mkdirSync(join(dir, at, "node_modules"), { recursive: true });
    writeFileSync(join(dir, at, "package.json"), JSON.stringify({ engines: { node: ">=20.12.0" } }));
    for (const lock of ["package-lock.json", "node_modules/.package-lock.json"]) writeFileSync(join(dir, at, lock), '{"packages":{}}');
  }
  writeFileSync(join(dir, ".bun-version"), "1.2.3\n");
  mkdirSync(join(dir, "node_modules/fake"));
  writeFileSync(join(dir, "node_modules/fake/bun"), "#!/bin/sh\necho 1.2.3\n", { mode: 0o755 });
  writeFileSync(join(dir, ".gitignore"), "node_modules\ndist/\n");
  const git = (...args) => execFileSync("git", ["-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" }).trim();
  const commit = (message, ...args) => { git("add", "-A"); git("commit", "-qm", message, ...args); return git("rev-parse", "HEAD"); };
  writeFileSync(join(dir, "LICENSE"), "");
  git("init", "-q"); git("config", "user.email", "dev@example.com"); git("config", "user.name", "Dev");
  commit("base"); git("branch", "base");
  writeFileSync(join(dir, "scripts/check.mjs"), body);
  const head = commit("change");
  const env = { ...process.env, PATH: join(dir, "node_modules/fake") + ":" + process.env.PATH }; delete env.GITHUB_ACTIONS;
  const start = (args, extra) => [process.execPath, ["scripts/ci-local.mjs", "--base", "base", ...args], { cwd: dir, encoding: "utf8", env: { ...env, ...extra } }];
  return { dir, git, commit, head, start, run: (args, extra) => spawnSync(...start(args, extra)) };
}
const mac = { skip: process.platform !== "darwin" && "running jobs is for a Mac" };

test("a passing run writes a receipt for this commit that leaves Linux to GitHub", mac, t => {
  const { run, head } = repo(t, "if (process.env.SECRET) process.exit(3)");
  const { status, stdout, stderr } = run(["--run", "check:package", "--json"], { SECRET: "x" });
  assert.equal(status, 0, stderr);
  const receipt = JSON.parse(stdout);
  assert.deepEqual([receipt.commit, receipt.passed, receipt.hosted.length, receipt.results[0].skipped], [head, true, 14, null]);
  assert.deepEqual(receipt.hosted.filter(job => job.local !== "not run").map(job => [job.name, job.local, job.evidence]), [["package", "passed", "partial"]]);
});

test("the steps run on the Node the receipt names, whatever its file is called", mac, t => {
  const { dir, start } = repo(t, `import { execFileSync } from "node:child_process";
    process.exit(execFileSync("node", ["-p", "process.execPath"], { encoding: "utf8" }).trim() === process.execPath ? 0 : 1);`);
  const renamed = join(dir, "node_modules/node-26");
  cpSync(realpathSync(process.execPath), renamed);
  const [, args, options] = start(["--run", "check:package"]);
  const { status, stderr } = spawnSync(renamed, args, options);
  assert.equal(status, 0, stderr);
});

test("a failed job, or a checkout that changes under it, fails the run", mac, t => {
  for (const [body, problem] of [["process.exit(7)", undefined], ["import { writeFileSync } from 'node:fs'; writeFileSync('new.txt', '')", /changed during/]]) {
    const { status, stdout } = repo(t, body).run(["--run", "check:package", "--json"]);
    const receipt = JSON.parse(stdout);
    assert.deepEqual([status, receipt.passed, receipt.hosted.find(job => job.name === "package").local], [1, false, "failed"]);
    if (problem) assert.match(receipt.results[0].problem, problem); else assert.equal(receipt.results[0].exitCode, 7);
  }
});

test("it refuses before starting: Actions, a dirty tree, another author, old packages and unknown jobs", mac, t => {
  const { dir, run, git, commit } = repo(t);
  const other = join(dir, "node_modules/other");
  mkdirSync(other);
  writeFileSync(join(other, "bun"), "#!/bin/sh\necho 9\n", { mode: 0o755 });
  const refused = (args, reason, env) => {
    const { status, stderr } = run(args, env);
    assert.deepEqual([status, existsSync(join(dir, "dist"))], [2, false], stderr);
    assert.match(stderr.trim().split("\n").at(-1), reason);
  };
  refused([], /never inside GitHub Actions/, { GITHUB_ACTIONS: "true" });
  refused(["--run", "local-package:19"], /cannot run here/);
  refused(["--run", "check:package,"], /cannot run here/);
  refused(["--base", "nowhere"], /not a commit/);
  writeFileSync(join(dir, "new.txt"), "");
  git("config", "status.showUntrackedFiles", "no");
  refused(["--run", "check:package"], /not committed/);
  rmSync(join(dir, "new.txt"));
  git("update-index", "--skip-worktree", "LICENSE");
  refused(["--run", "check:package"], /not committed/);
  git("update-index", "--no-skip-worktree", "LICENSE");
  writeFileSync(join(dir, "new.txt"), "");
  commit("theirs", "--author=Pat Example <pat@example.org>");
  refused(["--run", "check:package"], /Another author wrote 1 /);
  git("commit", "-q", "--amend", "--allow-empty", "-m", "theirs", "--author=Pat <>");
  const nameless = git("rev-parse", "HEAD");
  refused(["--run", "check:package"], /Another author/);
  refused(["--run", "check:package", "--reviewed", nameless.slice(0, 8)], /Another author/);
  writeFileSync(join(dir, "node_modules/.package-lock.json"), '{"packages":{"node_modules/x":{}}}');
  refused(["--run", "check:package", "--reviewed", nameless], /does not match/);
  writeFileSync(join(dir, "node_modules/.package-lock.json"), '{"packages":{}}');
  refused(["--run", "check:unit", "--reviewed", nameless], /Bun 1\.2\.3 and PATH has 9/, { PATH: other + ":" + process.env.PATH });
  assert.equal(run(["--run", "check:package", "--reviewed", nameless]).status, 0);
});

test("stopping it stops the job's own children, also a job that ignores the signal, and records no pass", mac, async t => {
  const { dir, start } = repo(t, `import { spawn } from "node:child_process";
    const child = spawn("sleep", ["60"], { stdio: "ignore" }); process.on("SIGTERM", () => {}); console.log("child " + child.pid); setInterval(() => {}, 1000);`);
  const [command, args, options] = start(["--run", "check:package,check:unit"]);
  const child = spawn(command, args, options);
  let text = "";
  const pid = await new Promise((done, fail) => (child.once("close", () => fail(Error(text))), child.stderr.on("data", chunk => { text += chunk; const m = /child (\d+)/.exec(text); if (m) done(Number(m[1])); })));
  child.kill("SIGTERM");
  assert.equal(await new Promise(done => child.once("close", done)), 1);
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  const at = join(dir, "dist/ci-local"), one = path => join(path, readdirSync(path)[0]);
  const receipt = JSON.parse(readFileSync(join(one(one(at)), "receipt.json"), "utf8"));
  assert.deepEqual([receipt.stopped, receipt.passed, receipt.results.length], ["SIGTERM", false, 1]);
});
