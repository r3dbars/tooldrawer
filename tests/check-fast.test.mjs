import { after, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  extractRefs, resolveRef, makeIndex, buildGraph, affected, plan, sealPlan, staleBuild, runUnitTests, coalesceRun, execute, gaps, changedFiles, runScores,
  parseArgs, isUnitTest, loadGraph, repoFiles, ALWAYS_TESTS, CHECKS, FULL_TRIGGERS, PANELS, ROOT, TEST_FLAGS,
} from "../scripts/check-fast.mjs";
import { validateScore } from "../scripts/loop/contracts.mjs";
import { globalSetup, globalTeardown } from "../scripts/test-temp.mjs";
import { TOOLS_CATALOG } from "../src/worker/catalog.js";
import { DISCOVERY_SETS } from "./discovery-sets.mjs";

// A small synthetic repo. Each entry is a file and its source.
const REPO = {
  "src/a.js": `import { b } from "./b.js"; export const a = b;`,
  "src/b.js": `export const b = 2;`,
  "src/lonely.js": `export const lonely = 1;`,
  "src/untested.js": `export const untested = 1;`,
  "src/data/list.json": `{}`,
  "src/guides.js": `import { a } from "./a.js";`,
  "scripts/build-html.mjs": `import fs from "node:fs"; fs.readFileSync(path.join(root, "dist/guides.js"), "utf8");`,
  "src/worker/index.js": `import html from "./html.generated.js"; export default { html };`,
  "src/worker/routes.js": `export const routes = [];`,
  "tests/fixtures/sample.json": `{}`,
  "tests/a.test.mjs": `import { a } from "../src/a.js";`,
  "tests/dir.test.mjs": `const f = "list.json"; readFileSync(new URL("../src/data/" + f, import.meta.url));`,
  "tests/own.test.mjs": "readdirSync(new URL(`./${folder}/`, import.meta.url));",
  "tests/worker.test.mjs": `import worker from "../src/worker/index.js";`,
  "tests/join.test.mjs": `readFileSync(path.join(root, "src", "b.js"));`,
  "tests/fixture.test.mjs": `readFileSync(new URL("./fixtures/sample.json", import.meta.url));`,
  "tests/deleted.test.mjs": `import { gone } from "../src/gone.js";`,
  "tests/fresh.test.mjs": `const n = await import("../src/lonely.js?copy=1");`,
  "tests/reads-tests.test.mjs": `readFileSync("tests/a.test.mjs");`,
  "scripts/places.mjs": `export const PLACES = ["tests/", "src/"];`,
  "tests/places.test.mjs": `import { PLACES } from "../scripts/places.mjs";`,
  ...Object.fromEntries(ALWAYS_TESTS.map(f => [f, ""])),
};
const files = Object.keys(REPO);
const graph = buildGraph(files, f => extractRefs(REPO[f]));
const unitTests = files.filter(isUnitTest);
const run = (changed, extra) => plan({ changed, graph, unitTests, ...extra });
const testFiles = p => p.tests.map(t => t.file);

test("imports, dynamic imports, require, re-exports and path strings are found", () => {
  const r = extractRefs(`
    import x from "./x.js"; export * from "../y.js"; const z = await import("./z.js");
    const w = require("./w.cjs"); readFileSync("src/tools/voice.js"); new URL(\`../art/tools/\${id}.svg\`, import.meta.url);
    path.join(ROOT, "src", "tools", "model-files.json"); const plain = \`docs/agent-loop.md\`;`);
  assert.deepEqual(r.imports.sort(), ["../y.js", "./w.cjs", "./x.js", "./z.js"]);
  for (const s of ["src/tools/voice.js", "../art/tools/", "src/tools/model-files.json", "docs/agent-loop.md"]) assert.ok(r.literals.includes(s), s);
});

test("source that does not parse as JS falls back to quoted strings", () => {
  const r = extractRefs(`const x: string = "src/a.js"; type T = { a: number };`);
  assert.deepEqual(r.imports, []);
  assert.ok(r.literals.includes("src/a.js"));
});

test("strings resolve to repo files and folders, never to URLs, packages or the referrer's own folder", () => {
  const index = makeIndex(files);
  assert.deepEqual(resolveRef("../src/a.js", "tests/x.test.mjs", index), { file: "src/a.js" });
  assert.deepEqual(resolveRef("src/a.js", "tests/x.test.mjs", index), { file: "src/a.js" });
  assert.deepEqual(resolveRef("../src/data/", "tests/x.test.mjs", index), { dir: "src/data" });
  assert.deepEqual(resolveRef("Dockerfile", "tests/x.test.mjs", makeIndex(["Dockerfile"])), { file: "Dockerfile" });
  assert.equal(resolveRef("./", "tests/x.test.mjs", index), null);
  assert.equal(resolveRef("../", "tests/x.test.mjs", index), null);
  assert.equal(resolveRef("https://example.com/src/a.js", "tests/x.test.mjs", index), null);
  assert.equal(resolveRef("node:fs", "tests/x.test.mjs", index, { isImport: true }), null);
  assert.equal(resolveRef("acorn", "tests/x.test.mjs", index, { isImport: true }), null);
  assert.equal(resolveRef("/voice/", "tests/x.test.mjs", index), null);
  assert.equal(resolveRef("src", "tests/x.test.mjs", index), null, "a bare word is not a folder reference");
  assert.equal(resolveRef("src/missing.js", "tests/x.test.mjs", index), null);
  // A missing import still points somewhere, so deleting a file maps to its importers.
  assert.deepEqual(resolveRef("../src/gone.js", "tests/x.test.mjs", index, { isImport: true }), { file: "src/gone.js" });
});

test("a test covers what it imports, transitively", () => {
  const p = run(["src/b.js"]);
  assert.equal(p.mode, "selected");
  assert.deepEqual(testFiles(p), ["tests/join.test.mjs", "tests/a.test.mjs", "tests/worker.test.mjs", ...ALWAYS_TESTS], "nearest first");
  assert.match(p.tests.find(t => t.file === "tests/a.test.mjs").why, /src\/b\.js via src\/a\.js/);
  assert.equal(p.tests.at(-1).why, "always run");
});

test("a change that feeds the UI build rebuilds first and reaches tests of the generated file", () => {
  const p = run(["src/b.js"]);
  assert.equal(p.build.needed, true);
  assert.match(p.build.why, /src\/b\.js feeds/);
  assert.ok(testFiles(p).includes("tests/worker.test.mjs"));
  const q = run(["src/data/list.json"]);
  assert.equal(q.build.needed, false);
});

test("a UI build that is missing, or older than a file it reads, is made again first", () => {
  const page = "src/worker/html.generated.js";
  const stale = times => staleBuild(graph, f => f in times ? times[f] : 1);
  assert.equal(stale({ [page]: 2 }), null);
  assert.equal(stale({ [page]: 2, "src/b.js": 3 }), "src/b.js is newer than the UI build");
  assert.equal(stale({ [page]: 2, "tests/a.test.mjs": 3, "dist/guides.js": 3 }), null, "neither a test nor another output is an input");
  assert.match(stale({ [page]: undefined }), /no UI build/);
  const why = { stale: "src/b.js is newer than the UI build" };
  assert.deepEqual(run(["tests/own.test.mjs"], why).build, { needed: true, why: why.stale });
  assert.equal(run(["tests/own.test.mjs"], { ...why, direct: true }).build.needed, false, "--direct builds only for a test that reads it");
  assert.equal(run(["tests/worker.test.mjs"], { ...why, direct: true }).build.needed, true);
});

// Both commands for real, on a small copy of the repo whose UI build is new, then old, then gone.
test("npm test says that the UI build is old, and check:fast makes it again unless no test it picked reads it", () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "check-fast-build-"))), at = file => join(dir, file);
  const npm = (...args) => spawnSync("npm", args, { cwd: dir, encoding: "utf8", env: { ...process.env, NODE_TEST_CONTEXT: undefined } }).stdout;
  const page = at("src/worker/html.generated.js"), source = at("src/ui/app.js"), old = /The UI build is older than src\/ui\/app\.js/;
  try {
    for (const path of ["package.json", "scripts", "tests/build-output.mjs", "tests/discovery-sets.mjs"]) cpSync(join(ROOT, path), at(path), { recursive: true });
    for (const folder of ["src/home", "src/telemetry", "src/tools", "src/ui", "src/worker", "tests/voice-loop"]) mkdirSync(at(folder), { recursive: true });
    for (const file of ["tests/one.test.mjs", "tests/voice-loop/two.test.mjs"]) writeFileSync(at(file), `import { test } from "node:test"; test("passes", () => {});`);
    symlinkSync(join(ROOT, "node_modules"), at("node_modules"));
    execFileSync("git", ["init", "-q"], { cwd: dir });
    writeFileSync(source, "");
    writeFileSync(page, `export const APP_BUILD = "0";`);
    const now = npm("test"), later = new Date(Date.now() + 10_000);
    assert.match(now, /2 passed, 0 failed/);
    assert.doesNotMatch(now, /UI build/);
    utimesSync(source, later, later);
    assert.match(npm("test"), old);
    const direct = npm("run", "check:fast", "--", "--direct", "--no-scores", "--files", "tests/one.test.mjs");
    assert.match(direct, /Build UI first: no \(no selected test reads the UI build\)[^]*1 passed, 0 failed/);
    assert.doesNotMatch(direct, old, "no test read the old build");
    const dryRun = () => npm("run", "check:fast", "--", "--dry-run", "--files", "notes.md");
    assert.match(dryRun(), /Build UI first: yes \(src\/ui\/app\.js is newer than the UI build\)/);
    rmSync(page);
    assert.match(dryRun(), /Build UI first: yes \(there is no UI build yet\)/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("folder references cover every file inside, except the referrer's own folder", () => {
  assert.deepEqual(testFiles(run(["src/data/list.json"])), ["tests/dir.test.mjs", ...ALWAYS_TESTS]);
  const p = run(["tests/fixtures/sample.json"]);
  assert.deepEqual(testFiles(p), ["tests/fixture.test.mjs", ...ALWAYS_TESTS]);
});

test("a changed test runs itself and a deleted file maps to its importers", () => {
  assert.deepEqual(testFiles(run(["tests/own.test.mjs"])), ["tests/own.test.mjs", ...ALWAYS_TESTS]);
  assert.equal(run(["tests/own.test.mjs"]).tests[0].why, "changed");
  assert.ok(testFiles(run(["src/gone.js"])).includes("tests/deleted.test.mjs"));
});

test("an import with a query string is still that file", () => {
  assert.deepEqual(testFiles(run(["src/lonely.js"])), ["tests/fresh.test.mjs", ...ALWAYS_TESTS]);
});

test("a script that only lists top-level folders does not depend on what is in them", () => {
  assert.ok(!testFiles(run(["src/untested.js"])).includes("tests/places.test.mjs"));
  assert.ok(!testFiles(run(["tests/own.test.mjs"])).includes("tests/places.test.mjs"));
  // Sealing must not miss a reader, so it follows those lists too.
  assert.ok(affected(graph, ["src/untested.js"], { lists: true }).has("tests/places.test.mjs"));
});

test("a test is an end point: another test that names it is not selected for what it covers", () => {
  assert.ok(testFiles(run(["src/a.js"])).includes("tests/a.test.mjs"));
  assert.ok(!testFiles(run(["src/a.js"])).includes("tests/reads-tests.test.mjs"));
  assert.ok(testFiles(run(["tests/a.test.mjs"])).includes("tests/reads-tests.test.mjs"), "a changed test still selects what reads it");
});

test("--direct keeps the tests that name the change and the quick checks", () => {
  const p = run(["src/b.js"], { direct: true });
  assert.equal(p.mode, "direct");
  assert.deepEqual(testFiles(p), ["tests/join.test.mjs"]);
  const checks = [{ id: "slow", roots: ["src/b.js"] }, { id: "quick", quick: true, roots: ["src/b.js"] }];
  assert.deepEqual(run(["src/b.js"], { direct: true, checks }).checks.map(c => c.id), ["quick"]);
  assert.match(gaps(run(["src/untested.js"], { direct: true })).join("\n"), /No test names src\/untested\.js\. Run again without --direct/);
});

test("uncovered files are reported, not silently passed", () => {
  const p = run(["src/untested.js"]);
  assert.deepEqual(testFiles(p), ALWAYS_TESTS);
  assert.deepEqual(p.uncovered, ["src/untested.js"]);
  assert.deepEqual(run(["src/b.js"]).uncovered, []);
  assert.match(gaps(p).join("\n"), /No unit test or check covers src\/untested\.js/);
});

test("dependency and build changes fall back to every unit test", () => {
  for (const f of FULL_TRIGGERS) {
    assert.ok(existsSync(join(ROOT, f)), f + " is not in the repo, so it can never trigger");
    const p = run([f, "src/untested.js"]);
    assert.equal(p.mode, "full-tests");
    assert.equal(p.tests.length, unitTests.length);
    assert.equal(p.build.needed, true);
    assert.match(p.reasons[0], new RegExp(f.replace(/[.]/g, "\\.")));
    assert.deepEqual(p.uncovered, []);
  }
  const all = run([], { all: true });
  assert.equal(all.mode, "all");
  assert.equal(all.tests.length, unitTests.length);
  assert.equal(all.checks.length, CHECKS.length);
});

test("checks run by path, by deep dependency, or by direct reference when shallow", () => {
  const checks = [
    { id: "paths", paths: ["src/worker/", "wrangler.toml"] },
    { id: "deep", roots: ["src/worker/index.js"] },
    { id: "shallow", roots: ["tests/a.test.mjs"], shallow: true },
  ];
  const ids = changed => run(changed, { checks }).checks.map(c => c.id);
  assert.deepEqual(ids(["src/worker/routes.js"]), ["paths"]);
  assert.deepEqual(ids(["wrangler.toml"]), ["paths"]);
  assert.deepEqual(ids(["src/b.js"]), ["deep"], "src/b.js reaches the worker through the UI build");
  assert.deepEqual(ids(["src/a.js"]), ["deep", "shallow"]);
  assert.deepEqual(ids(["src/data/list.json"]), []);
  assert.deepEqual(run(["src/worker/routes.js"], { checks }).uncovered, []);
});

test("the explicit table covers the non-import cases", () => {
  const byId = Object.fromEntries(CHECKS.map(c => [c.id, c]));
  for (const file of ["model-files.json", "upscale-model.json", "find-moments/origins.json"]) assert.ok(byId["add-model"].paths.includes("src/tools/" + file), file);
  assert.ok(byId["sync-cli-shared"].paths.includes("packages/tooldrawer/"));
  assert.ok(byId["package-tests"].paths.includes("packages/tooldrawer/"));
  assert.ok(byId["wrangler-dry-run"].paths.includes("src/worker/"));
  for (const id of ["mcp-smoke", "mcp-client", "directory-acceptance", "search-smoke", "agent-smoke"]) {
    assert.ok(byId[id].worker, id);
    for (const p of ["src/worker/", "wrangler.toml", "tests/runtime-worker.js"])
      assert.ok(byId[id].paths.includes(p), `${id} includes ${p}`);
  }
  assert.deepEqual(byId.discovery.run.map(args => args.at(-1)), Object.keys(DISCOVERY_SETS), "every discovery set is scored");
  assert.ok(Object.keys(DISCOVERY_SETS).every(set => byId.discovery.paths.includes(`tests/${set}/`)));
});

test("unit test patterns match the npm test script", () => {
  const { test: main, posttest } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).scripts;
  const loads = "--import=./scripts/test-end.mjs --test-global-setup=./scripts/test-temp.mjs --test-reporter=./scripts/test-reporter.mjs";
  assert.equal(main, `node ${TEST_FLAGS.join(" ")} ${loads} tests/*.test.mjs tests/voice-loop/*.test.mjs`);
  assert.equal(posttest, `node ${TEST_FLAGS.join(" ")} --test-concurrency=1 ${loads} tests/alone/*.test.mjs`);
  assert.ok(isUnitTest("tests/alone/scale-regression.test.mjs"));
  assert.ok(isUnitTest("tests/quote.test.mjs") && isUnitTest("tests/voice-loop/01.test.mjs"));
  assert.ok(!isUnitTest("tests/qa/e2e-audio.spec.mjs") && !isUnitTest("tests/mcp-smoke.mjs") && !isUnitTest("tests/a/b/c.test.mjs"));
});

test("the real repo maps a source file to its own test and shared files to the CLI checks", () => {
  const dir = mkdtempSync(join(tmpdir(), "check-fast-")), cacheFile = join(dir, "graph.json");
  after(() => rmSync(dir, { recursive: true, force: true }));
  const repo = repoFiles();
  const first = loadGraph(repo, { cacheFile });
  const again = loadGraph(repo, { cacheFile });
  assert.equal(again.scanned, 0, "a second scan comes from the cache");
  const tests = repo.filter(isUnitTest);
  const quote = plan({ changed: ["src/tools/quote.js"], graph: first.graph, unitTests: tests });
  assert.ok(quote.tests.some(t => t.file === "tests/quote.test.mjs"));
  assert.ok(quote.tests.length < tests.length / 2, "one file does not select most of the suite");
  const shared = plan({ changed: ["src/tools/formats.js"], graph: first.graph, unitTests: tests }).checks.map(c => c.id);
  assert.ok(shared.includes("sync-cli-shared") && shared.includes("package-tests"));
  const discovery = plan({ changed: ["src/worker/catalog.js"], graph: first.graph, unitTests: tests }).checks.map(c => c.id);
  for (const id of ["discovery", "wrangler-dry-run", "mcp-smoke", "mcp-client", "directory-acceptance", "search-smoke", "agent-smoke"])
    assert.ok(discovery.includes(id), id);
  assert.ok(plan({ changed: ["src/tools/model-files.json"], graph: first.graph, unitTests: tests }).checks.some(c => c.id === "add-model"));
  // To the scan "src" is a word and "src/" is a folder, so a test that reads a whole folder needs the slash.
  const unpicked = tests.flatMap(f => {
    const source = readFileSync(join(ROOT, f), "utf8");
    if (!source.includes("readdir")) return [];
    // A test may call its throwaway folder root too. The repo's own comes from import.meta.url.
    const root = /const (root|ROOT) = .*import\.meta\.url/.exec(source)?.[1];
    // A method call such as img.getAttribute("src") names no folder. A function such as walk() does, also after "...".
    const named = [...source.matchAll(/(?<!\w|(?<!\.)\.)\w+\("([\w.-]+)"\)|\((\w+), "([\w.-]+)"\)/g)].filter(m => m[1] || m[2] === root).map(m => m[1] ?? m[3]);
    return named.filter(d => repo.some(r => r.startsWith(d + "/")) && !affected(first.graph, [d + "/new.js"]).has(f)).map(d => `${f}: "${d}"`);
  });
  assert.deepEqual(unpicked, [], 'check:fast does not pick these tests for a new file in the folder they read. Write it with a slash: "src/".');
});

// Real test files through the real runner. A report typed by hand once missed that node leaves ">" as
// it is in a test name, which hid failures behind "check:fast passed".
test("a run names each failing file, whatever its tests are called, and each skip", () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "check-fast-run-")));
  const file = (name, body) => { writeFileSync(join(dir, name), `import { test } from "node:test";\n${body}\n`); return join(dir, name); };
  try {
    const good = file("good.test.mjs", `test("a > b", () => {}); test("needs a model", { skip: "no <weights> here" }, () => {}); test("bare", { skip: true }, () => {});`);
    const arrow = file("arrow.test.mjs", `test("fine", () => {}); test("a -> b", () => { throw Error("1 > 0"); });`);
    const nested = file("nested.test.mjs", `test("outer", t => t.test("in > ner", () => { throw Error("x"); }));`);
    const broken = file("broken.test.mjs", `import "./missing.mjs";`);
    const todo = file("todo.test.mjs", `test("later", { todo: "known gap" }, () => { throw Error("x"); });`);
    const r = runUnitTests([good, arrow, nested, broken, todo], { stdio: "ignore" });
    assert.equal(r.ok, false);
    assert.deepEqual(r.failed.sort(), [arrow, broken, nested], "node does not fail a run for a todo test");
    assert.deepEqual(r.skipped, [{ file: good, name: "needs a model", why: "no <weights> here" }, { file: good, name: "bare", why: "no reason given" }]);
    assert.match(gaps(run(["src/a.js"]), r.skipped).join("\n"), /2 skipped test\(s\), which is not a pass/);
    assert.equal(runUnitTests([good, todo], { stdio: "ignore" }).ok, true);
    const gone = runUnitTests([good, join(dir, "gone.test.mjs")], { stdio: "ignore" });
    assert.deepEqual([gone.ok, gone.failed], [false, [join(dir, "gone.test.mjs")]], "a file that never ran did not pass");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a run removes the folders its tests leave in the temp folder, whether it passes or fails", () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "check-fast-temp-"))), temp = join(dir, "temp"), saved = process.env.TMPDIR;
  mkdirSync(temp);
  try {
    process.env.TMPDIR = temp;
    for (const [name, end] of [["good", ""], ["bad", `throw Error("x");`]]) {
      const file = join(dir, name + ".test.mjs");
      writeFileSync(file, `import { test } from "node:test"; import { mkdtempSync } from "node:fs"; import { tmpdir } from "node:os";
        test("leaves a folder", () => { mkdtempSync(tmpdir() + "/left-"); ${end} });`);
      assert.equal(runUnitTests([file], { stdio: "ignore" }).ok, name === "good");
      assert.deepEqual(readdirSync(temp), [], name);
    }
  } finally {
    if (saved === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = saved;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a temp folder that cannot be removed is named, and fails no run", { skip: process.getuid?.() === 0 && "root can remove any folder. Run this as another user" }, t => {
  const saved = process.env.TMPDIR, said = t.mock.method(console, "error", () => {});
  globalSetup();
  const dir = process.env.TMPDIR, locked = join(dir, "locked");
  if (saved === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = saved;
  try {
    mkdirSync(join(locked, "in"), { recursive: true });
    chmodSync(locked, 0o500);
    globalTeardown();
    assert.deepEqual(said.mock.calls.map(call => call.arguments[0].includes(`Delete it by hand: ${dir}`)), [true]);
  } finally {
    chmodSync(locked, 0o700);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a run that fails without naming a test is a failure, never a pass", async () => {
  const { steps } = await execute({ build: { needed: false }, checks: [], tests: [{ file: "tests/no-such-file.test.mjs" }] }, { log: () => {}, quiet: true });
  assert.ok(steps.some(s => !s.ok && !s.summary), "a counted step carries the failure");
  assert.equal(runScores(steps, 1, { git: { commit: "abcdef1", dirty: false } }).find(s => s.metric === "failed").value, 1);
});

test("each live tool has the panel module that its browser flows are chosen by", () => {
  assert.deepEqual(Object.keys(PANELS).sort(), TOOLS_CATALOG.filter(t => t.status === "live").map(t => t.id).sort());
  const mounts = ["src/tools/registry-mounts.js", "src/tools/studio.js"].map(f => readFileSync(join(ROOT, f), "utf8")).join("\n");
  for (const [id, file] of Object.entries(PANELS)) assert.ok(mounts.includes(`"./${file.slice("src/tools/".length)}"`), `${id}: nothing mounts ${file}`);
});

test("a run becomes valid check-fast score records", () => {
  const steps = [{ name: "tests/a.test.mjs", ok: true }, { name: "tests/b.test.mjs", ok: false },
    { name: "unit-tests", ok: false, ms: 900, summary: true }, { name: "wrangler-dry-run", ok: true, ms: 600 }];
  const scores = runScores(steps, 1234.4, { git: { commit: "abcdef1", dirty: true } });
  scores.forEach(validateScore);
  const by = Object.fromEntries(scores.map(s => [s.metric, s]));
  assert.equal(by.passed.value, 2);
  assert.equal(by.failed.value, 1);
  assert.equal(by.failed.verdict, "fail");
  assert.equal(by.passed.n, 3);
  assert.equal(by.duration_ms.value, 1234);
  assert.ok(scores.every(s => s.check === "check-fast" && s.tool === null));
  assert.equal(runScores([{ name: "x", ok: true }], 5, { git: { commit: "abcdef1", dirty: false } })[1].verdict, "pass");
});

test("options parse and unknown options are refused", () => {
  assert.deepEqual(parseArgs(["--files", "./src/a.js, src/b.js", "--dry-run"]).files, ["src/a.js", "src/b.js"]);
  assert.equal(parseArgs(["--all"]).all, true);
  assert.equal(parseArgs(["--base=main"]).base, "main");
  assert.equal(parseArgs(["--json", "--no-scores"]).scores, false);
  assert.equal(parseArgs(["--direct"]).direct, true);
  assert.throws(() => parseArgs(["--fast"]), /Unknown option --fast[\s\S]*--dry-run/, "the message lists the options");
  assert.throws(() => parseArgs(["--files"]), /--files needs a value/);
  assert.throws(() => parseArgs(["--base", "--json"]), /--base needs a value/);
  assert.throws(() => changedFiles("no-such-ref-here"), /no commit in this repository has that name/, "a mistyped base must not pass on the working tree alone");
});

test("coalesceRun collapses per-set discovery commands in order and leaves other shapes alone", () => {
  const discoveryRun = CHECKS.find(c => c.id === "discovery").run;
  const sets = Object.keys(DISCOVERY_SETS);
  assert.deepEqual(coalesceRun(discoveryRun), [["node", "tests/discovery-bench.mjs", "--check", "--quiet", "--set", sets.join(",")]]);

  const single = [["node", "tests/discovery-bench.mjs", "--check", "--quiet", "--set", "queries"]];
  assert.deepEqual(coalesceRun(single), single);
  assert.deepEqual(coalesceRun([]), []);

  const other = [["node", "scripts/add-model.mjs", "--check"], ["node", "scripts/sync-cli-shared.mjs", "--check"]];
  assert.deepEqual(coalesceRun(other), other);

  const mixedFlags = [
    ["node", "tests/discovery-bench.mjs", "--check", "--quiet", "--set", "queries"],
    ["node", "tests/discovery-bench.mjs", "--check", "--verbose", "--set", "holdout"],
  ];
  assert.deepEqual(coalesceRun(mixedFlags), mixedFlags);

  const duplicate = [
    ["node", "tests/discovery-bench.mjs", "--check", "--quiet", "--set", "queries"],
    ["node", "tests/discovery-bench.mjs", "--check", "--quiet", "--set", "queries"],
  ];
  assert.deepEqual(coalesceRun(duplicate), duplicate);

  const paddedDuplicate = [
    ["node", "tests/discovery-bench.mjs", "--check", "--quiet", "--set", "queries"],
    ["node", "tests/discovery-bench.mjs", "--check", "--quiet", "--set", " queries "],
  ];
  assert.deepEqual(coalesceRun(paddedDuplicate), paddedDuplicate);

  const leadingDash = [
    ["node", "tests/discovery-bench.mjs", "--check", "--quiet", "--set", "queries"],
    ["node", "tests/discovery-bench.mjs", "--check", "--quiet", "--set", "-bad"],
  ];
  assert.deepEqual(coalesceRun(leadingDash), leadingDash);

  const commaInSet = [
    ["node", "tests/discovery-bench.mjs", "--check", "--quiet", "--set", "queries,holdout"],
    ["node", "tests/discovery-bench.mjs", "--check", "--quiet", "--set", "dev-2"],
  ];
  assert.deepEqual(coalesceRun(commaInSet), commaInSet);

  const selectorFlag = [
    ["node", "tests/discovery-bench.mjs", "--all-sets", "--set", "queries"],
    ["node", "tests/discovery-bench.mjs", "--all-sets", "--set", "holdout"],
  ];
  assert.deepEqual(coalesceRun(selectorFlag), selectorFlag);
});

test("execute runs discovery once for unsealed sets and once for remaining sets after sealPlan", async () => {
  const allSets = Object.keys(DISCOVERY_SETS);
  const calls = [];
  const fakeRun = (cmd, args) => { calls.push([cmd, ...args]); return true; };

  const unsealed = await execute({ build: { needed: false }, tests: [], checks: [{ id: "discovery", why: "x" }] }, { log: () => {}, quiet: true, run: fakeRun });
  assert.deepEqual(calls, [["node", "tests/discovery-bench.mjs", "--check", "--quiet", "--set", allSets.join(",")]]);
  assert.equal(unsealed.steps.find(s => s.name === "discovery")?.ok, true);

  // After sealPlan removes held-out sets, execute coalesces only the unsealed sets in order.
  calls.length = 0;
  const basePlan = { mode: "selected", reasons: [], build: { needed: false }, uncovered: [], tests: [], checks: [{ id: "discovery", why: "x" }] };
  const sealed = sealPlan(basePlan, ["tests/holdout-v3/", "tests/adversarial-v2/"], { graph, files, source: () => "" });
  const expectedRemaining = allSets.filter(s => s !== "holdout-v3" && s !== "adversarial-v2");
  assert.equal(sealed.sealed.commands, 2);
  const sealedResult = await execute(sealed, { log: () => {}, quiet: true, run: fakeRun });
  assert.deepEqual(calls, [["node", "tests/discovery-bench.mjs", "--check", "--quiet", "--set", expectedRemaining.join(",")]]);
  assert.equal(sealedResult.steps.find(s => s.name === "discovery")?.ok, true);

  // Failure propagates as ok: false.
  const failed = await execute(sealed, { log: () => {}, quiet: true, run: () => false });
  assert.equal(failed.steps.find(s => s.name === "discovery")?.ok, false);
});

test("runUnitTests enforces bounded concurrency when requested and runs single files cleanly", () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "check-fast-conc-")));
  const trace = join(dir, "trace.jsonl");
  const savedTrace = process.env.CHECK_FAST_TRACE;
  process.env.CHECK_FAST_TRACE = trace;
  try {
    const files = [];
    for (let i = 0; i < 6; i++) {
      const f = join(dir, `c${i}.test.mjs`);
      writeFileSync(f, `import { test } from "node:test"; import { appendFileSync } from "node:fs";
        test("c${i}", async () => { const s = Date.now(); await new Promise(r => setTimeout(r, 120));
          appendFileSync(process.env.CHECK_FAST_TRACE, JSON.stringify([s, Date.now()]) + "\\n"); });\n`);
      files.push(f);
    }
    const r = runUnitTests(files, { stdio: "ignore", concurrency: 2 });
    assert.equal(r.ok, true);
    const intervals = readFileSync(trace, "utf8").trim().split("\n").map(l => JSON.parse(l));
    assert.equal(intervals.length, 6);
    const events = intervals.flatMap(([s, e]) => [[s, 1], [e, -1]]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    let cur = 0, peak = 0;
    for (const [, d] of events) { cur += d; if (cur > peak) peak = cur; }
    assert.ok(peak >= 1 && peak <= 2, `expected <= 2 concurrent workers, got ${peak}`);
    assert.equal(runUnitTests([files[0]], { stdio: "ignore" }).ok, true, "single-file fast path runs cleanly");
  } finally {
    if (savedTrace === undefined) delete process.env.CHECK_FAST_TRACE; else process.env.CHECK_FAST_TRACE = savedTrace;
    rmSync(dir, { recursive: true, force: true });
  }
});
