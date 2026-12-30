import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { evidence, hostedJobs, jobEnv, pushStarts, sameWorkflow, jobProof, staleInstall } from "../scripts/ci-local.mjs";
import { CI_PARTS, STEPS, unitTestArgs } from "../scripts/check.mjs";
import { SHARED_FILES } from "../scripts/sync-cli-shared.mjs";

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
  assert.equal(cells.length, 13);
  assert.deepEqual(cells.filter(job => job.os === "windows-11-arm").map(job => job.node), ["22", "24"]);
  assert.deepEqual(cells.filter(job => job.id === "local-package:20.12.0").map(job => job.os), ["ubuntu-latest"]);
  assert.deepEqual(cells.filter(job => !job.id).map(job => job.name), ["Read the Node floor", "Clean container"]);
});

test("a workflow this command does not understand stops it", () => {
  const changed = (yml, from, to) => { assert.ok(yml.includes(from), from); return yml.replace(from, to); };
  assert.throws(() => jobs(changed(check, "npm run check -- --part package", "npm run check -- --part package --quick")), /Check runs/);
  assert.throws(() => jobs(changed(check, "npm run check -- --part unit --shard 2/2", "npm test")), /one check per shard/);
  assert.throws(() => jobs(check + "\n  extra:\n    runs-on: ubuntu-latest\n    steps:\n      - run: true\n"), /Check job extra/);
  assert.throws(() => jobs(changed(check, "runs-on: ubuntu-latest", "runs-on: self-hosted")), /runs on self-hosted/);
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
  for (const [source] of SHARED_FILES) assert.equal(pushStarts(local, [source]), true, source);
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

test("jobs get no tokens", () => {
  const env = jobEnv({ HOME: "/h", PATH: "/bin", GH_TOKEN: "t", NPM_TOKEN: "t", NODE_OPTIONS: "--import=x", npm_config_registry: "x" }, "/n/bin", "run");
  assert.deepEqual(Object.keys(env).sort(), ["HOME", "PATH", "QA_RUN", "TOOLDRAWER_DIAGNOSTICS", "TOOLDRAWER_QA_RUN", "WRANGLER_SEND_METRICS", "npm_config_userconfig"]);
  assert.deepEqual([env.PATH.split(":")[0], env.TOOLDRAWER_DIAGNOSTICS], ["/n/bin", "audit"]);
});

test("five initial jobs cover every gate and both test inventories before the eleven package cells", () => {
  const all = jobs(), parts = all.filter(j => j.args);
  assert.equal(all.filter(j => !j.needs).length, 5);
  assert.equal(all.filter(j => j.needs === "engines").length, 11);
  assert.deepEqual(new Set(parts.flatMap(j => CI_PARTS[j.args[2]])), new Set(STEPS));
  for (const job of parts) {
    const count = CI_PARTS[job.args[2]].length;
    const first = job.id === "check:unit-and-gates", line = "✔ 1 passed, 0 failed, 0 skipped in 0.1s\n";
    const ending = `check (${job.name}) passed: ${count} of ${count} steps.`;
    const proof = jobProof(job, line.repeat(first ? 2 : 1) + ending);
    assert.deepEqual([proof.problem, proof.testsPassed], [undefined, first ? 2 : 1]);
    // One run too few or too many, or a second run that failed, is not a pass.
    for (const bad of [first ? line : line + line, first ? line + "✖ 0 passed, 1 failed, 0 skipped in 0.1s\n" : ""])
      assert.ok(jobProof(job, bad + ending).problem);
    const pkg = job.id === "check:package", dir = pkg ? join(root, "packages/tooldrawer") : root;
    const args = unitTestArgs(job.args[4] ?? "1/1", { root: dir });
    const folder = pkg ? "test" : "tests";
    const inventory = readdirSync(join(dir, folder), { recursive: true }).filter(f => f.endsWith(".test.mjs")).map(f => join(folder, f))
      .filter(f => dirname(f) !== join("tests", "alone")); // The first shard's second run (tests/toolchain.test.mjs).
    assert.deepEqual(args.filter(a => a.endsWith(".test.mjs")).sort(), inventory.sort());
    assert.ok(!args.some(a => /^--test-(only|name-pattern|skip-pattern|rerun-failures)/.test(a)));
  }
});

test("package proof checks the verifier's own tests and the report independently", () => {
  const job = { localNode: "24.1.0" };
  const log = "# tests 3\n# suites 0\n# pass 3\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n";
  const checks = "pack install cli npx offline models tools mcp network".split(" ").map(phase => ({ phase, status: "pass" }));
  const report = { result: "pass", checks, git: { commit: "abc", dirty: false }, environment: { node: "v24.1.0" } };
  const prove = (text, data = report) => jobProof(job, text, data, "abc");
  for (const text of [log, log.replaceAll("#", "ℹ")]) {
    assert.deepEqual(prove(text), { testsPassed: 3, checksPassed: 9, failed: 0, skipped: 0, todo: 0 });
    const skipped = prove(text.replace("pass 3", "pass 2").replace("skipped 0", "skipped 1"),
      { ...report, checks: [...checks, { status: "skip" }] });
    assert.equal(skipped.skipped, 2);
    assert.ok(skipped.problem);
  }
  for (const text of ["", log + log, log.replace("tests 3", "tests 4"), log.replace("todo 0", "todo 1")]) assert.ok(prove(text).problem);
  for (const change of [{ checks: [] }, { checks: [null] }, { checks: checks.slice(1) }, { result: "fail" },
    { checks: [...checks, { status: "fail" }] }, { git: { commit: "abc", dirty: true } }, { git: { commit: "def", dirty: false } },
    { environment: { node: "v22.1.0" } }, { options: { "skip-models": true } }]) assert.ok(prove(log, { ...report, ...change }).problem);
  assert.ok(prove(log, null).problem);
});

// A small repository whose check.mjs does what CHECK says, so the real command runs in seconds.
const good = 'console.log("✔ 3 passed, 0 failed, 0 skipped in 0.1s\\ncheck (package) passed: 1 of 1 steps.")';
function repo(t, body = good) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "td-ci-local-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const file of [".github/workflows/check.yml", ".github/workflows/local-package.yml", "scripts/ci-local.mjs", "scripts/args.mjs", "src/telemetry/qa-run.js"])
    cpSync(join(root, file), join(dir, file), { recursive: true });
  for (const at of ["", "packages/tooldrawer/"]) {
    mkdirSync(join(dir, at, "node_modules"), { recursive: true });
    writeFileSync(join(dir, at, "package.json"), JSON.stringify({ type: "module", engines: { node: ">=20.12.0" } }));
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

test("all flags missing Node versions even when each available job passes", mac, t => {
  const { run, dir, commit } = repo(t, `
    const part = process.argv[3], shard = process.argv[5], count = { "unit-and-gates": 15, unit: 2, package: 1 }[part];
    for (let i = part === "unit-and-gates" ? 2 : 1; i; i--) console.log("✔ 3 passed, 0 failed, 0 skipped in 0.1s");
    console.log("check (" + [part, shard].filter(Boolean).join(" ") + ") passed: " + count + " of " + count + " steps.");
  `);
  mkdirSync(join(dir, "tests"));
  writeFileSync(join(dir, "tests/local-package.test.mjs"), 'import test from "node:test"; test("fixture", () => {});');
  writeFileSync(join(dir, "scripts/verify-local-package.mjs"), `
    import { writeFileSync } from "node:fs";
    import { execFileSync } from "node:child_process";
    const commit = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
    const checks = "pack install cli npx offline models tools mcp network".split(" ").map(phase => ({ phase, status: "pass" }));
    writeFileSync(process.argv[3], JSON.stringify({ result: "pass", git: { commit, dirty: false }, environment: { node: process.version }, checks }));
  `);
  commit("verifier");
  const { status, stdout, stderr } = run(["--run", "all", "--json"]);
  const receipt = JSON.parse(stdout);
  assert.equal(status, 1, stderr);
  assert.equal(receipt.passed, false);
  assert.ok(receipt.results.length >= 3 && receipt.results.every(r => r.passed), stdout);
  assert.deepEqual(receipt.missingNodes, ["26", "22", "24", "20.12.0"].filter(v => !process.versions.node.startsWith(v + ".") && process.versions.node !== v));
});

test("a passing run writes a receipt for this commit that leaves Linux to GitHub", mac, t => {
  const { run, head } = repo(t, "if (process.env.SECRET) process.exit(3); " + good);
  const { status, stdout, stderr } = run(["--run", "check:package", "--json"], { SECRET: "x" });
  assert.equal(status, 0, stderr);
  const receipt = JSON.parse(stdout);
  assert.deepEqual([receipt.commit, receipt.passed, receipt.hosted.length, receipt.results[0].skipped], [head, true, 16, 0]);
  assert.deepEqual(receipt.hosted.filter(job => job.local !== "not run").map(job => [job.name, job.local, job.evidence]), [["package", "passed", "partial"]]);
});

test("the local CI receipt identifies both package and web probes in a child job", mac, t => {
  const cli = new URL("../packages/tooldrawer/src/core/diagnostics.mjs", import.meta.url);
  const web = new URL("../scripts/loop/qa-run.mjs", import.meta.url);
  const { run, dir } = repo(t, `import { writeFileSync } from "node:fs";
    import { qaHeaders } from ${JSON.stringify(cli)};
    import { qaRunHeaders } from ${JSON.stringify(web)};
    writeFileSync("dist/probes.json", JSON.stringify([qaHeaders(), qaRunHeaders()]));
    ${good}`);
  const { status, stdout, stderr } = run(["--run", "check:package", "--json"]);
  assert.equal(status, 0, stderr);
  const { qaRun } = JSON.parse(stdout);
  const expected = { "X-ToolDrawer-Probe": "audit", "X-ToolDrawer-QA-Run": qaRun };
  assert.deepEqual(JSON.parse(readFileSync(join(dir, "dist/probes.json"), "utf8")), [expected, expected]);
});

test("the steps run on the Node the receipt names, whatever its file is called", mac, t => {
  const { dir, start } = repo(t, `import { execFileSync } from "node:child_process";
    ${good}
    process.exit(execFileSync("node", ["-p", "process.execPath"], { encoding: "utf8" }).trim() === process.execPath ? 0 : 1);`);
  const renamed = join(dir, "node_modules/node-26");
  cpSync(realpathSync(process.execPath), renamed);
  const [, args, options] = start(["--run", "check:package"]);
  const { status, stderr } = spawnSync(renamed, args, options);
  assert.equal(status, 0, stderr);
});

test("missing or contradictory check results cannot pass", () => {
  const job = jobs().find(j => j.id === "check:package");
  const tests = "✔ 3 passed, 0 failed, 0 skipped in 0.2s", step = "check (package) passed: 1 of 1 steps.";
  for (const log of ["", tests, step, tests + "\n" + tests + "\n" + step, tests.replace("3 passed", "0 passed") + "\n" + step,
    tests.replace("0 failed", "1 failed") + "\n" + step, tests.replace("0 skipped", "1 skipped") + "\n" + step,
    tests.replace(" in", ", 1 todo in") + "\n" + step, tests + "\n" + step.replace("package", "unit 2/2"),
    tests + "\n" + step.replace("1 of 1", "2 of 2")]) assert.ok(jobProof(job, log).problem, log);
});

test("a failed job, or a checkout that changes under it, fails the run", mac, t => {
  for (const [body, problem] of [["process.exit(7)", undefined], ["process.exit(0)", /test summary/],
    [good.replace("0 skipped", "1 skipped"), /skipped/], ["import { writeFileSync } from 'node:fs'; writeFileSync('new.txt', '')", /changed during/]]) {
    const { status, stdout } = repo(t, body).run(["--run", body.includes("new.txt") ? "check:package,check:unit" : "check:package", "--json"]);
    const receipt = JSON.parse(stdout);
    assert.equal(receipt.results.length, 1);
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
