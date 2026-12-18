import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  extractRefs, resolveRef, makeIndex, buildGraph, plan, junitResults, runScores, parseArgs,
  isUnitTest, loadGraph, repoFiles, CHECKS, FULL_TRIGGERS, ROOT,
} from "../scripts/check-fast.mjs";
import { validateScore } from "../scripts/loop/contracts.mjs";

// A small synthetic repo. Each entry is a file and its source.
const REPO = {
  "src/a.js": `import { b } from "./b.js"; export const a = b;`,
  "src/b.js": `export const b = 2;`,
  "src/lonely.js": `export const lonely = 1;`,
  "src/data/list.json": `{}`,
  "src/ui/home.js": `import { a } from "../a.js";`,
  "src/guides.js": ``,
  "scripts/build-html.mjs": `import fs from "node:fs"; fs.readFileSync(path.join(root, "dist/home.js"), "utf8");`,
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
  "tests/loop-contracts.test.mjs": ``,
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
  assert.deepEqual(testFiles(p), ["tests/a.test.mjs", "tests/join.test.mjs", "tests/loop-contracts.test.mjs", "tests/worker.test.mjs"]);
  assert.match(p.tests.find(t => t.file === "tests/a.test.mjs").why, /src\/b\.js via src\/a\.js/);
  assert.equal(p.tests.find(t => t.file === "tests/loop-contracts.test.mjs").why, "always run");
});

test("a change that feeds the UI build rebuilds first and reaches tests of the generated file", () => {
  const p = run(["src/b.js"]);
  assert.equal(p.build.needed, true);
  assert.match(p.build.why, /src\/b\.js feeds/);
  assert.ok(testFiles(p).includes("tests/worker.test.mjs"));
  const q = run(["src/data/list.json"]);
  assert.equal(q.build.needed, false);
});

test("folder references cover every file inside, except the referrer's own folder", () => {
  assert.deepEqual(testFiles(run(["src/data/list.json"])), ["tests/dir.test.mjs", "tests/loop-contracts.test.mjs"]);
  const p = run(["tests/fixtures/sample.json"]);
  assert.deepEqual(testFiles(p), ["tests/fixture.test.mjs", "tests/loop-contracts.test.mjs"]);
});

test("a changed test runs itself and a deleted file maps to its importers", () => {
  assert.deepEqual(testFiles(run(["tests/own.test.mjs"])), ["tests/loop-contracts.test.mjs", "tests/own.test.mjs"]);
  assert.equal(run(["tests/own.test.mjs"]).tests[1].why, "changed");
  assert.ok(testFiles(run(["src/gone.js"])).includes("tests/deleted.test.mjs"));
});

test("uncovered files are reported, not silently passed", () => {
  const p = run(["src/lonely.js"]);
  assert.deepEqual(testFiles(p), ["tests/loop-contracts.test.mjs"]);
  assert.deepEqual(p.uncovered, ["src/lonely.js"]);
  assert.deepEqual(run(["src/b.js"]).uncovered, []);
});

test("dependency and build changes fall back to every unit test", () => {
  for (const f of ["package.json", "package-lock.json", "scripts/build-html.mjs"]) {
    assert.ok(FULL_TRIGGERS.includes(f));
    const p = run([f, "src/lonely.js"]);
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
  assert.ok(byId["add-model"].paths.includes("src/tools/model-files.json"));
  assert.ok(byId["sync-cli-shared"].paths.includes("packages/tooldrawer/"));
  assert.ok(byId["package-tests"].paths.includes("packages/tooldrawer/"));
  assert.ok(byId["wrangler-dry-run"].paths.includes("src/worker/"));
  for (const id of ["mcp-smoke", "mcp-client", "directory-acceptance", "search-smoke", "agent-smoke"]) {
    assert.ok(byId[id].worker, id);
    for (const p of ["src/worker/", "wrangler.toml", "tests/runtime-worker.js"])
      assert.ok(byId[id].paths.includes(p), `${id} includes ${p}`);
  }
  assert.ok(byId.discovery.paths.includes("tests/queries/"));
});

test("unit test patterns match the npm test script", () => {
  const script = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).scripts.test;
  assert.equal(script, "node --test tests/*.test.mjs tests/voice-loop/*.test.mjs");
  assert.ok(isUnitTest("tests/quote.test.mjs") && isUnitTest("tests/voice-loop/01.test.mjs"));
  assert.ok(!isUnitTest("tests/qa/e2e-audio.spec.mjs") && !isUnitTest("tests/mcp-smoke.mjs") && !isUnitTest("tests/a/b/c.test.mjs"));
});

test("the real repo maps a source file to its own test and shared files to the CLI checks", () => {
  const cacheFile = join(mkdtempSync(join(tmpdir(), "check-fast-")), "graph.json");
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
});

test("junit results give one outcome per test file", () => {
  const xml = `<testsuites>
    <testcase name="a" file="${ROOT}/tests/a.test.mjs"/>
    <testsuite name="s"><testcase name="b" file="${ROOT}/tests/b.test.mjs"><failure message="x"/></testcase>
    <testcase name="c" file="${ROOT}/tests/b.test.mjs"/></testsuite>
    <testcase name="d" file="${ROOT}/tests/c.test.mjs"><skipped/></testcase></testsuites>`;
  assert.deepEqual(Object.fromEntries(junitResults(xml)), { "tests/a.test.mjs": "pass", "tests/b.test.mjs": "fail", "tests/c.test.mjs": "pass" });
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
  assert.throws(() => parseArgs(["--fast"]), /Unknown option/);
});
