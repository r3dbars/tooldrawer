// Wires all skill test suites under .agents/skills/ into routine unit checks
// (`npm test`, `npm run check`, `npm run check:fast`, CI) with cross-platform
// process, temp-dir and cache isolation.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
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
const CHILD_TIMEOUT_MS = 240_000;

const SKILL_SUITES = [
  { file: ".agents/skills/discover-models/scripts/discover.test.mjs", minPassed: 6, allowPlatformSkip: false },
  { file: ".agents/skills/new-tool/scripts/trial.test.mjs", minPassed: 17, allowPlatformSkip: true },
  { file: ".agents/skills/shrink-model/scripts/compare.test.mjs", minPassed: 10, allowPlatformSkip: false },
  { file: ".agents/skills/shrink-model/scripts/masks.test.mjs", minPassed: 3, allowPlatformSkip: false },
];

function discoverSkillTestFiles(dir = join(ROOT, SKILLS_DIR)) {
  const found = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === ".git") continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...discoverSkillTestFiles(full));
    else if (entry.isFile() && entry.name.endsWith(".test.mjs")) {
      found.push(relative(ROOT, full).split(sep).join("/"));
    }
  }
  return found.sort();
}

function isolatedChildEnv(baseEnv, { tempDir, stateDir }) {
  const overrides = {
    TMPDIR: tempDir,
    TEMP: tempDir,
    TMP: tempDir,
    TOOLDRAWER_CACHE_DIR: join(stateDir, "cache"),
    QA_MODEL_DIR: join(stateDir, "models"),
    TOOLDRAWER_LOOP_HOME: join(stateDir, "loop-home"),
    NODE_DISABLE_COMPILE_CACHE: "1",
    PYTHONDONTWRITEBYTECODE: "1",
  };
  const drop = new Set([
    "NODE_TEST_CONTEXT",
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

function appendCapped(current, chunk) {
  if (current.length >= MAX_CAPTURE_CHARS) return current;
  return (current + chunk).slice(0, MAX_CAPTURE_CHARS);
}

function makeSandbox(t) {
  const sandbox = realpathSync(mkdtempSync(join(tmpdir(), "td-skill-suite-")));
  t.after(() => rmSync(sandbox, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const realRoot = realpathSync(ROOT);
  const rel = relative(realRoot, sandbox);
  assert.ok(rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel),
    `Skill test sandbox must stay outside repo checkout: ${sandbox}`);
  const tempDir = join(sandbox, "tmp");
  const stateDir = join(sandbox, "state");
  const reportPath = join(sandbox, "results.json");
  mkdirSync(tempDir);
  mkdirSync(stateDir);
  return { sandbox, tempDir, stateDir, reportPath };
}

async function runIsolatedTestFile(testFilePath, { signal, tempDir, stateDir, reportPath }) {
  const args = [
    "--test",
    `--test-timeout=${CHILD_TIMEOUT_MS}`,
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
      env: isolatedChildEnv(process.env, { tempDir, stateDir }),
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "", stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", chunk => { stdout = appendCapped(stdout, chunk); });
    child.stderr.on("data", chunk => { stderr = appendCapped(stderr, chunk); });
    const onAbort = () => {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
    };
    if (signal?.aborted) onAbort();
    else signal?.addEventListener("abort", onAbort, { once: true });
    child.once("error", err => {
      signal?.removeEventListener("abort", onAbort);
      rejectRun(err);
    });
    child.once("close", (code, termSignal) => {
      signal?.removeEventListener("abort", onAbort);
      resolveRun({ code, signal: termSignal, stdout, stderr });
    });
  });

  let report = null;
  if (existsSync(reportPath)) {
    const raw = readFileSync(reportPath, "utf8").trim();
    if (raw) report = JSON.parse(raw);
  }
  return { ...run, report };
}

function formatRunFailure(label, run) {
  const parts = [`${label} failed (exit=${run.code}, signal=${run.signal ?? "none"})`];
  if (run.stderr.trim()) parts.push("stderr:\n" + run.stderr.trim());
  if (run.stdout.trim()) parts.push("stdout:\n" + run.stdout.trim());
  return parts.join("\n\n");
}

function verifySuiteOutcome(suite, run, { tempDir, stateDir, platform = process.platform }) {
  const reportKey = inRepo(resolve(ROOT, suite.file));
  assert.equal(run.code, 0, formatRunFailure(suite.file, run));
  assert.equal(run.signal, null, formatRunFailure(suite.file, run));
  assert.ok(run.report, `Missing structured test report for ${suite.file}`);
  assert.equal(run.report.files[reportKey], "pass", formatRunFailure(suite.file, run));
  assert.equal(run.report.counts.failed, 0, formatRunFailure(suite.file, run));
  assert.ok(
    run.report.counts.passed >= suite.minPassed,
    `${suite.file}: expected at least ${suite.minPassed} passed tests, got ${run.report.counts.passed}`,
  );
  assert.deepEqual(readdirSync(tempDir), [], `${suite.file} left temporary files in isolated temp dir`);
  assert.deepEqual(readdirSync(stateDir), [], `${suite.file} wrote to isolated cache/state dir`);

  if (!suite.allowPlatformSkip || platform === "darwin") {
    assert.equal(
      run.report.counts.skipped,
      0,
      `${suite.file}: unexpected skipped tests: ${JSON.stringify(run.report.skipped)}`,
    );
    return [];
  }
  assert.equal(run.report.counts.skipped, run.report.skipped.length);
  return run.report.skipped.map(entry => ({
    name: entry.name,
    why: entry.why === "no reason given"
      ? `${suite.file}: platform-gated on ${platform}`
      : `${suite.file}: ${entry.why}`,
  }));
}

test("every skill test suite under .agents/skills/ is wired into routine checks", () => {
  const discovered = discoverSkillTestFiles();
  const wired = SKILL_SUITES.map(s => s.file).sort();
  assert.deepEqual(discovered, wired, "Every *.test.mjs under .agents/skills/ must be listed in SKILL_SUITES.");
});

test("child env isolation overrides temp/state vars case-insensitively and strips runner context", () => {
  const env = isolatedChildEnv(
    {
      Path: "C:\\Windows\\System32",
      NODE_PATH: "/offline/node_modules",
      Temp: "C:\\OldTemp",
      Tmp: "C:\\OldTmp",
      tmpdir: "/old/tmp",
      NODE_TEST_CONTEXT: "child-v8",
      NODE_COMPILE_CACHE: "/shared/compile-cache",
      QA_PORT: "8937",
      TOOLDRAWER_CACHE_DIR: "/shared/cache",
      QA_MODEL_DIR: "/shared/models",
      TOOLDRAWER_LOOP_HOME: "/shared/loop",
      CUSTOM_KEEP: "ok",
    },
    { tempDir: "/sandbox/tmp", stateDir: "/sandbox/state" },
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
  const keys = Object.keys(env);
  for (const key of ["NODE_TEST_CONTEXT", "NODE_COMPILE_CACHE", "QA_PORT", "Temp", "Tmp", "tmpdir"]) {
    assert.ok(!keys.includes(key), `unexpected leftover env key: ${key}`);
  }
});

test("isolated skill runner fails closed on failing, empty, skipped and temp-leaking suites", async t => {
  const { sandbox, tempDir, stateDir, reportPath } = makeSandbox(t);
  const fixturesDir = join(sandbox, "fixtures");
  mkdirSync(fixturesDir);

  const failing = join(fixturesDir, "failing.test.mjs");
  writeFileSync(failing, `import test from "node:test"; import assert from "node:assert/strict"; test("fails", () => assert.equal(1, 2));\n`);
  const failRun = await runIsolatedTestFile(failing, { signal: t.signal, tempDir, stateDir, reportPath });
  assert.notEqual(failRun.code, 0);
  assert.throws(() => verifySuiteOutcome({ file: failing, minPassed: 1, allowPlatformSkip: false }, failRun, { tempDir, stateDir }));

  const empty = join(fixturesDir, "empty.test.mjs");
  writeFileSync(empty, `// intentionally defines no tests\n`);
  const emptyRun = await runIsolatedTestFile(empty, { signal: t.signal, tempDir, stateDir, reportPath });
  assert.equal(emptyRun.report?.counts.passed, 0);
  assert.equal(emptyRun.report?.counts.failed, 1);
  assert.throws(() => verifySuiteOutcome({ file: empty, minPassed: 1, allowPlatformSkip: false }, emptyRun, { tempDir, stateDir }));

  const skipped = join(fixturesDir, "skipped.test.mjs");
  writeFileSync(skipped, `import test from "node:test"; test("runs", () => {}); test("darwin only", { skip: true }, () => {});\n`);
  const skipRun = await runIsolatedTestFile(skipped, { signal: t.signal, tempDir, stateDir, reportPath });
  assert.throws(
    () => verifySuiteOutcome({ file: skipped, minPassed: 1, allowPlatformSkip: false }, skipRun, { tempDir, stateDir, platform: "linux" }),
    /unexpected skipped tests/,
  );
  assert.throws(
    () => verifySuiteOutcome({ file: skipped, minPassed: 1, allowPlatformSkip: true }, skipRun, { tempDir, stateDir, platform: "darwin" }),
    /unexpected skipped tests/,
  );
  const forwarded = verifySuiteOutcome({ file: skipped, minPassed: 1, allowPlatformSkip: true }, skipRun, { tempDir, stateDir, platform: "linux" });
  assert.deepEqual(forwarded, [{ name: "darwin only", why: `${skipped}: platform-gated on linux` }]);

  const leaking = join(fixturesDir, "leaking.test.mjs");
  writeFileSync(leaking, `import test from "node:test"; import { mkdtempSync } from "node:fs"; import { tmpdir } from "node:os"; import { join } from "node:path"; test("leaks", () => { mkdtempSync(join(tmpdir(), "leak-")); });\n`);
  const leakRun = await runIsolatedTestFile(leaking, { signal: t.signal, tempDir, stateDir, reportPath });
  assert.equal(leakRun.code, 0);
  assert.throws(
    () => verifySuiteOutcome({ file: leaking, minPassed: 1, allowPlatformSkip: false }, leakRun, { tempDir, stateDir }),
    /left temporary files/,
  );
});

for (const suite of SKILL_SUITES) {
  test(`skill suite: ${suite.file}`, async t => {
    const { tempDir, stateDir, reportPath } = makeSandbox(t);
    const run = await runIsolatedTestFile(resolve(ROOT, suite.file), {
      signal: t.signal,
      tempDir,
      stateDir,
      reportPath,
    });
    const skipped = verifySuiteOutcome(suite, run, { tempDir, stateDir });
    for (const entry of skipped) {
      await t.test(entry.name, { skip: entry.why }, () => {});
    }
  });
}
