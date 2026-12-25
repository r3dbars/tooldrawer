// Wires all skill test suites under .agents/skills/ into routine unit checks
// (`npm test`, `npm run check`, `npm run check:fast`, CI) with cross-platform
// process, temp-dir and cache isolation.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { inRepo } from "../scripts/test-results.mjs";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const SKILLS_DIR = ".agents/skills/";
const TEST_END_URL = new URL("../scripts/test-end.mjs", import.meta.url).href;
const TEST_RESULTS_URL = new URL("../scripts/test-results.mjs", import.meta.url).href;
const MAX_CAPTURE_CHARS = 12_000;
const CHILD_TIMEOUT_MS = 60_000;
const WATCHDOG_GRACE_MS = 15_000;
const KILL_ESCALATION_MS = 2_000;
const CLEANUP = { recursive: true, force: true, maxRetries: 5, retryDelay: 50 };

const SKILL_SUITES = [
  {
    file: ".agents/skills/discover-models/scripts/discover.test.mjs",
    minPassed: () => 6,
    platformSkips: () => [],
  },
  {
    file: ".agents/skills/new-tool/scripts/model-proof.test.mjs",
    minPassed: () => 6,
    platformSkips: () => [],
  },
  {
    file: ".agents/skills/new-tool/scripts/trial.test.mjs",
    minPassed: platform => (platform === "darwin" ? 18 : 17),
    platformSkips: platform => (platform === "darwin" ? [] : [
      "dependency reuse checks both locks before cloning and refuses existing installs",
    ]),
  },
  {
    file: ".agents/skills/shrink-model/scripts/compare.test.mjs",
    minPassed: () => 10,
    platformSkips: () => [],
  },
  {
    file: ".agents/skills/shrink-model/scripts/masks.test.mjs",
    minPassed: () => 3,
    platformSkips: () => [],
  },
];

function discoverSkillTestFiles(dir = join(ROOT, SKILLS_DIR)) {
  const found = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === ".git") continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...discoverSkillTestFiles(full));
    else if (entry.isFile() && /\.test\.[mc]?js$/.test(entry.name)) {
      found.push(relative(ROOT, full).split(sep).join("/"));
    }
  }
  return found.sort();
}

function isolatedChildEnv(baseEnv, { tempDir, stateDir, npmCacheDir }) {
  const overrides = {
    TMPDIR: tempDir,
    TEMP: tempDir,
    TMP: tempDir,
    TOOLDRAWER_CACHE_DIR: join(stateDir, "cache"),
    QA_MODEL_DIR: join(stateDir, "models"),
    TOOLDRAWER_LOOP_HOME: join(stateDir, "loop-home"),
    NODE_DISABLE_COMPILE_CACHE: "1",
    PYTHONDONTWRITEBYTECODE: "1",
    npm_config_cache: npmCacheDir,
    npm_config_update_notifier: "false",
    npm_config_logs_max: "0",
  };
  const drop = new Set([
    "NODE_TEST_CONTEXT",
    "NODE_OPTIONS",
    "NODE_COMPILE_CACHE",
    "QA_PORT",
    ...Object.keys(overrides),
  ].map(k => k.toUpperCase()));
  const env = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    if (value !== undefined && !drop.has(key.toUpperCase())) env[key] = value;
  }
  return { ...env, ...overrides };
}

function appendTailCapped(current, chunk) {
  const combined = current + chunk;
  return combined.length <= MAX_CAPTURE_CHARS ? combined : combined.slice(-MAX_CAPTURE_CHARS);
}

function makeSandbox(t) {
  const sandbox = realpathSync(mkdtempSync(join(tmpdir(), "td-skill-suite-")));
  t.after(() => rmSync(sandbox, CLEANUP));
  const realRoot = realpathSync(ROOT);
  const rel = relative(realRoot, sandbox);
  assert.ok(rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel),
    `Skill test sandbox must stay outside repo checkout: ${sandbox}`);
  const tempDir = join(sandbox, "tmp");
  const stateDir = join(sandbox, "state");
  const npmCacheDir = join(sandbox, "npm-cache");
  const reportPath = join(sandbox, "results.json");
  mkdirSync(tempDir);
  mkdirSync(stateDir);
  mkdirSync(npmCacheDir);
  return { sandbox, tempDir, stateDir, npmCacheDir, reportPath };
}

function killProcessTree(child, force = false) {
  if (!child.pid) return;
  if (process.platform === "win32") {
    const res = spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
      stdio: "ignore",
      windowsHide: true,
      timeout: 10_000,
    });
    if (res.error || res.status !== 0) {
      try { child.kill(); } catch {}
    }
    return;
  }
  const sig = force ? "SIGKILL" : "SIGTERM";
  try { process.kill(-child.pid, sig); } catch (err) {
    if (err.code !== "ESRCH") {
      try { child.kill(sig); } catch {}
    }
  }
}

async function runIsolatedTestFile(testFilePath, {
  signal,
  tempDir,
  stateDir,
  npmCacheDir,
  reportPath,
  timeoutMs = CHILD_TIMEOUT_MS,
  watchdogMs = timeoutMs + WATCHDOG_GRACE_MS,
}) {
  if (signal?.aborted) {
    return { code: null, signal: "ABORTED", timedOut: false, stdout: "", stderr: "Aborted before start", report: null, reportError: null };
  }
  rmSync(reportPath, { force: true });

  const args = [
    "--test",
    `--test-timeout=${timeoutMs}`,
    "--import=" + TEST_END_URL,
    "--test-reporter=spec",
    "--test-reporter-destination=stdout",
    "--test-reporter=" + TEST_RESULTS_URL,
    "--test-reporter-destination=" + reportPath,
    testFilePath,
  ];
  const run = await new Promise((resolveRun, rejectRun) => {
    const child = spawn(process.execPath, args, {
      cwd: ROOT,
      env: isolatedChildEnv(process.env, { tempDir, stateDir, npmCacheDir }),
      stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32",
      windowsHide: true,
    });
    let stdout = "", stderr = "", timedOut = false, stopping = false;
    let escalateTimer = null;
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", chunk => { stdout = appendTailCapped(stdout, chunk); });
    child.stderr.on("data", chunk => { stderr = appendTailCapped(stderr, chunk); });

    const stopTree = () => {
      if (stopping || child.exitCode !== null || child.signalCode !== null) return;
      stopping = true;
      killProcessTree(child, false);
      if (process.platform !== "win32") {
        escalateTimer = setTimeout(() => {
          if (child.exitCode === null && child.signalCode === null) killProcessTree(child, true);
        }, KILL_ESCALATION_MS);
        escalateTimer.unref();
      }
    };
    const onParentExit = () => killProcessTree(child, true);
    const watchdog = setTimeout(() => {
      timedOut = true;
      stopTree();
    }, watchdogMs);
    watchdog.unref();

    const cleanup = () => {
      clearTimeout(watchdog);
      if (escalateTimer) clearTimeout(escalateTimer);
      signal?.removeEventListener("abort", stopTree);
      process.off("exit", onParentExit);
    };

    signal?.addEventListener("abort", stopTree, { once: true });
    process.once("exit", onParentExit);
    child.once("error", err => {
      cleanup();
      rejectRun(err);
    });
    child.once("close", (code, termSignal) => {
      cleanup();
      resolveRun({ code, signal: termSignal, timedOut, stdout, stderr });
    });
  });

  let report = null, reportError = null;
  if (existsSync(reportPath)) {
    const raw = readFileSync(reportPath, "utf8").trim();
    if (raw) {
      try { report = JSON.parse(raw); } catch (err) { reportError = err; }
    }
  }
  return { ...run, report, reportError };
}

function formatRunFailure(label, run) {
  const parts = [`${label} failed (exit=${run.code}, signal=${run.signal ?? "none"}, timedOut=${Boolean(run.timedOut)})`];
  if (run.reportError) parts.push(`reportError: ${run.reportError.message}`);
  if (run.stderr.trim()) parts.push("stderr:\n" + run.stderr.trim());
  if (run.stdout.trim()) parts.push("stdout:\n" + run.stdout.trim());
  return parts.join("\n\n");
}

function verifySuiteOutcome(suite, run, { tempDir, stateDir, platform = process.platform }) {
  const reportKey = inRepo(resolve(ROOT, suite.file));
  assert.equal(run.timedOut, false, formatRunFailure(suite.file, run));
  assert.equal(run.code, 0, formatRunFailure(suite.file, run));
  assert.equal(run.signal, null, formatRunFailure(suite.file, run));
  assert.equal(run.reportError, null, formatRunFailure(suite.file, run));
  assert.ok(run.report, `Missing structured test report for ${suite.file}\n${formatRunFailure(suite.file, run)}`);
  assert.equal(run.report.files[reportKey], "pass", formatRunFailure(suite.file, run));
  assert.equal(run.report.counts.failed, 0, formatRunFailure(suite.file, run));
  assert.equal(run.report.counts.todo ?? 0, 0, `${suite.file}: todo tests are not allowed to pass silently`);
  const minPassed = typeof suite.minPassed === "function" ? suite.minPassed(platform) : suite.minPassed;
  assert.ok(
    run.report.counts.passed >= minPassed,
    `${suite.file}: expected at least ${minPassed} passed tests on ${platform}, got ${run.report.counts.passed}`,
  );
  assert.deepEqual(readdirSync(tempDir), [], `${suite.file} left temporary files in isolated temp dir`);
  assert.deepEqual(readdirSync(stateDir), [], `${suite.file} wrote to isolated cache/state dir`);

  const allowedSkips = new Set(suite.platformSkips(platform));
  assert.equal(run.report.counts.skipped, run.report.skipped.length);
  const unexpected = run.report.skipped.filter(entry => !allowedSkips.has(entry.name));
  assert.deepEqual(
    unexpected,
    [],
    `${suite.file}: unexpected skipped tests on ${platform}: ${JSON.stringify(unexpected)}`,
  );
  return run.report.skipped.map(entry => ({
    name: entry.name,
    why: entry.why === "no reason given"
      ? `${suite.file}: darwin-only test on ${platform}`
      : `${suite.file}: ${entry.why}`,
  }));
}

test("every skill test suite under .agents/skills/ is wired into routine checks", () => {
  const discovered = discoverSkillTestFiles();
  const wired = SKILL_SUITES.map(s => s.file).sort();
  assert.deepEqual(discovered, wired, "Every skill test under .agents/skills/ must be listed in SKILL_SUITES.");
});

test("child env isolation overrides temp/cache vars case-insensitively and strips runner flags", () => {
  const env = isolatedChildEnv(
    {
      Path: "C:\\Windows\\System32",
      NODE_PATH: "/offline/node_modules",
      Temp: "C:\\OldTemp",
      Tmp: "C:\\OldTmp",
      tmpdir: "/old/tmp",
      NODE_TEST_CONTEXT: "child-v8",
      NODE_OPTIONS: "--test-name-pattern=skill",
      NODE_COMPILE_CACHE: "/shared/compile-cache",
      QA_PORT: "8937",
      TOOLDRAWER_CACHE_DIR: "/shared/cache",
      QA_MODEL_DIR: "/shared/models",
      TOOLDRAWER_LOOP_HOME: "/shared/loop",
      NPM_CONFIG_CACHE: "/shared/npm",
      NPM_CONFIG_UPDATE_NOTIFIER: "true",
      NPM_CONFIG_LOGS_MAX: "10",
      CUSTOM_KEEP: "ok",
    },
    { tempDir: "/sandbox/tmp", stateDir: "/sandbox/state", npmCacheDir: "/sandbox/npm-cache" },
  );
  assert.equal(env.Path, "C:\\Windows\\System32");
  assert.equal(env.NODE_PATH, "/offline/node_modules");
  assert.equal(env.CUSTOM_KEEP, "ok");
  assert.equal(env.TMPDIR, "/sandbox/tmp");
  assert.equal(env.TEMP, "/sandbox/tmp");
  assert.equal(env.TMP, "/sandbox/tmp");
  assert.equal(env.NODE_DISABLE_COMPILE_CACHE, "1");
  assert.equal(env.PYTHONDONTWRITEBYTECODE, "1");
  assert.equal(env.TOOLDRAWER_CACHE_DIR, join("/sandbox/state", "cache"));
  assert.equal(env.QA_MODEL_DIR, join("/sandbox/state", "models"));
  assert.equal(env.TOOLDRAWER_LOOP_HOME, join("/sandbox/state", "loop-home"));
  assert.equal(env.npm_config_cache, "/sandbox/npm-cache");
  assert.equal(env.npm_config_update_notifier, "false");
  assert.equal(env.npm_config_logs_max, "0");
  const keys = Object.keys(env);
  for (const key of [
    "NODE_TEST_CONTEXT", "NODE_OPTIONS", "NODE_COMPILE_CACHE", "QA_PORT",
    "Temp", "Tmp", "tmpdir", "NPM_CONFIG_CACHE", "NPM_CONFIG_UPDATE_NOTIFIER", "NPM_CONFIG_LOGS_MAX",
  ]) {
    assert.ok(!keys.includes(key), `unexpected leftover env key: ${key}`);
  }
});

test("isolated skill runner fails closed on failing, empty, todo, skipped, leaking and aborted suites", async t => {
  const fixtures = makeSandbox(t);
  const runFixture = async (name, body, opts = {}) => {
    const file = join(fixtures.sandbox, `${name}.test.mjs`);
    writeFileSync(file, body);
    const box = makeSandbox(t);
    const run = await runIsolatedTestFile(file, {
      signal: opts.signal ?? t.signal,
      tempDir: box.tempDir,
      stateDir: box.stateDir,
      npmCacheDir: box.npmCacheDir,
      reportPath: box.reportPath,
      ...opts,
    });
    return { file, run, ...box };
  };

  const fail = await runFixture("failing",
    `import test from "node:test"; import assert from "node:assert/strict"; test("fails", () => assert.equal(1, 2));\n`);
  assert.notEqual(fail.run.code, 0);
  assert.throws(() => verifySuiteOutcome({ file: fail.file, minPassed: () => 1, platformSkips: () => [] }, fail.run, fail));

  const empty = await runFixture("empty", `// intentionally defines no tests\n`);
  assert.equal(empty.run.report?.counts.passed, 0);
  assert.equal(empty.run.report?.counts.failed, 1);
  assert.throws(() => verifySuiteOutcome({ file: empty.file, minPassed: () => 1, platformSkips: () => [] }, empty.run, empty));

  const todo = await runFixture("todo",
    `import test from "node:test"; test("passes", () => {}); test("broken todo", { todo: true }, () => { throw Error("ignored by node"); });\n`);
  assert.equal(todo.run.code, 0);
  assert.equal(todo.run.report?.counts.todo, 1);
  assert.throws(
    () => verifySuiteOutcome({ file: todo.file, minPassed: () => 1, platformSkips: () => [] }, todo.run, todo),
    /todo tests are not allowed/,
  );

  const skipped = await runFixture("skipped",
    `import test from "node:test"; test("runs", () => {}); test("darwin only", { skip: true }, () => {});\n`);
  assert.throws(
    () => verifySuiteOutcome({ file: skipped.file, minPassed: () => 1, platformSkips: () => [] }, skipped.run, { ...skipped, platform: "linux" }),
    /unexpected skipped tests/,
  );
  assert.throws(
    () => verifySuiteOutcome({ file: skipped.file, minPassed: () => 1, platformSkips: () => ["other test"] }, skipped.run, { ...skipped, platform: "linux" }),
    /unexpected skipped tests/,
  );
  const forwarded = verifySuiteOutcome(
    { file: skipped.file, minPassed: () => 1, platformSkips: () => ["darwin only"] },
    skipped.run,
    { ...skipped, platform: "linux" },
  );
  assert.deepEqual(forwarded, [{ name: "darwin only", why: `${skipped.file}: darwin-only test on linux` }]);

  const tempLeak = await runFixture("temp-leak",
    `import test from "node:test"; import { mkdtempSync } from "node:fs"; import { tmpdir } from "node:os"; import { join } from "node:path"; test("leaks", () => { mkdtempSync(join(tmpdir(), "leak-")); });\n`);
  assert.equal(tempLeak.run.code, 0);
  assert.throws(
    () => verifySuiteOutcome({ file: tempLeak.file, minPassed: () => 1, platformSkips: () => [] }, tempLeak.run, tempLeak),
    /left temporary files/,
  );

  const stateLeak = await runFixture("state-leak",
    `import test from "node:test"; import { mkdirSync, writeFileSync } from "node:fs"; import { join } from "node:path"; test("writes cache", () => { mkdirSync(process.env.TOOLDRAWER_CACHE_DIR, { recursive: true }); writeFileSync(join(process.env.TOOLDRAWER_CACHE_DIR, "x"), "1"); });\n`);
  assert.equal(stateLeak.run.code, 0);
  assert.throws(
    () => verifySuiteOutcome({ file: stateLeak.file, minPassed: () => 1, platformSkips: () => [] }, stateLeak.run, stateLeak),
    /wrote to isolated cache\/state dir/,
  );

  const aborted = new AbortController();
  aborted.abort();
  const preAborted = await runFixture("pre-aborted", `import test from "node:test"; test("never", () => {});\n`, { signal: aborted.signal });
  assert.equal(preAborted.run.signal, "ABORTED");

  const pidFile = join(fixtures.sandbox, "grandchild.pid");
  const abortController = new AbortController();
  const sleeperPromise = runFixture("sleeper",
    `import test from "node:test"; import { spawn } from "node:child_process"; import { writeFileSync } from "node:fs";
    test("spawns grandchild", () => new Promise(() => {
      const grand = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
      writeFileSync(${JSON.stringify(pidFile)}, String(grand.pid));
    }));\n`,
    { signal: abortController.signal, timeoutMs: 30_000, watchdogMs: 15_000 },
  );
  let grandPid = 0;
  try {
    for (let i = 0; i < 200; i++) {
      if (existsSync(pidFile)) {
        const parsed = Number(readFileSync(pidFile, "utf8").trim());
        if (Number.isInteger(parsed) && parsed > 0) { grandPid = parsed; break; }
      }
      await new Promise(r => setTimeout(r, 25));
    }
    assert.ok(grandPid > 0, "sleeper fixture did not record grandchild pid");
  } finally {
    abortController.abort();
  }
  const sleeper = await sleeperPromise;
  assert.throws(() => verifySuiteOutcome({ file: sleeper.file, minPassed: () => 1, platformSkips: () => [] }, sleeper.run, sleeper));
  let alive = true;
  for (let i = 0; i < 40; i++) {
    try { process.kill(grandPid, 0); } catch (err) {
      if (err.code === "ESRCH") { alive = false; break; }
    }
    await new Promise(r => setTimeout(r, 50));
  }
  assert.equal(alive, false, `grandchild process ${grandPid} survived process-tree termination`);

  const hung = await runFixture("hung",
    `import test from "node:test"; test("hangs", () => new Promise(() => setInterval(() => {}, 1000)));\n`,
    { timeoutMs: 30_000, watchdogMs: 300 },
  );
  assert.equal(hung.run.timedOut, true);
  assert.throws(() => verifySuiteOutcome({ file: hung.file, minPassed: () => 1, platformSkips: () => [] }, hung.run, hung));
});

for (const suite of SKILL_SUITES) {
  test(`skill suite: ${suite.file}`, async t => {
    const { tempDir, stateDir, npmCacheDir, reportPath } = makeSandbox(t);
    const run = await runIsolatedTestFile(resolve(ROOT, suite.file), {
      signal: t.signal,
      tempDir,
      stateDir,
      npmCacheDir,
      reportPath,
    });
    const skipped = verifySuiteOutcome(suite, run, { tempDir, stateDir });
    for (const entry of skipped) {
      await t.test(entry.name, { skip: entry.why }, () => {});
    }
  });
}
