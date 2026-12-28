// The browser runs a release needs (scripts/qa/required.mjs): one real run per tool on the website
// and one in a chat panel. A tool without one, or one that was skipped, is not a pass.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildListing, flowsFromReport, toolIndexFrom } from "../scripts/qa/flows.mjs";
import { main, requiredRows, SURFACES, TAG } from "../scripts/qa/required.mjs";
import { fullMatrix } from "../scripts/qa-matrix.mjs";
import { TOOL_REGISTRY } from "../src/tools/registry.js";

const registry = [{ id: "voice", mcpToolName: "read_aloud" }, { id: "upscale", mcpToolName: "upscale" }];
const spec = (id, tags, status) => ({ id, file: id + ".spec.mjs", line: 1, title: id, tags, tests: [{ status, annotations: [], results: [{ status: status === "expected" ? "passed" : "failed" }] }] });
const report = (...specs) => ({ suites: [{ title: "x.spec.mjs", specs }] });
const ok = rows => rows.filter(r => r.ok).map(r => r.tool + " " + r.surface);

function coversEveryTool(flows, plan) {
  const required = flows.filter(f => f.tags.includes(TAG.slice(1)));
  for (const { id } of TOOL_REGISTRY) for (const surface of SURFACES)
    assert.ok(required.some(f => f.tools.includes(id) && f.surfaces.includes(surface)), `${id} needs a ${TAG} test on ${surface} in ${plan}`);
}

test("every live tool has a required run on the website and in a chat panel", async () => {
  coversEveryTool((await buildListing(["--grep", TAG])).flows, "tests/qa");
});

test("the scheduled browser plan includes the required runs, and passing them all leaves no tool missing", () => {
  const listing = execFileSync(process.execPath, ["scripts/qa/nightly.mjs", "--list", "--reporter=json"], { encoding: "utf8" });
  const plan = JSON.parse(listing), passed = JSON.parse(listing);
  const flows = flowsFromReport(plan, { tools: toolIndexFrom(TOOL_REGISTRY) });
  coversEveryTool(flows, "the plan of scripts/qa/nightly.mjs");
  const pass = suite => {
    for (const spec of suite.specs ?? []) for (const t of spec.tests) Object.assign(t, { status: "expected", results: [{ status: "passed" }] });
    suite.suites?.forEach(pass);
  };
  pass(passed);
  const { rows } = fullMatrix(passed, plan);
  assert.deepEqual(rows.filter(row => row.qa_case === "missing"), []);
  // Another passing journey can hide a misattributed run in the totals.
  for (const flow of flows) {
    const row = rows.find(r => r.qa_id === flow.id);
    const surfaces = SURFACES.filter(s => flow.surfaces.includes(s));
    assert.equal(row.tool, flow.tools[0] ?? "shell", flow.title);
    assert.equal(row.qa_surface, surfaces.length === 2 ? "both" : surfaces[0], flow.title);
  }
});

test("a tool with no run, a skipped run or a flaky run does not pass", () => {
  const rows = requiredRows(report(
    spec("a", ["required", "voice"], "expected"),
    spec("b", ["required", "read_aloud", "directory-acceptance"], "skipped"),
    spec("c", ["required", "upscale"], "flaky"),
    spec("d", ["upscale", "directory-acceptance"], "expected"),
  ), registry);
  assert.deepEqual(ok(rows), ["voice web"]);
  assert.equal(rows.find(r => r.tool === "upscale" && r.surface === "panel").tests, 0, "an untagged test does not count");
});

test("one failure among several runs of a tool fails it", () => {
  const rows = requiredRows(report(spec("a", ["required", "voice"], "expected"), spec("b", ["required", "voice"], "unexpected")), registry);
  assert.deepEqual(ok(rows), []);
});

test("a run that stops before it reports fails, scores nothing and ignores the last results", async () => {
  const results = join(mkdtempSync(join(tmpdir(), "qa-required-")), "results.json");
  const all = report(...registry.flatMap(({ id }) => [spec(id + "w", ["required", id], "expected"), spec(id + "p", ["required", id, "directory-acceptance"], "expected")]));
  const written = [];
  const go = run => main({ run, results, registry, log: () => {}, write: (_, records) => written.push(records) });
  assert.equal(await go(() => { writeFileSync(results, JSON.stringify(all)); return 0; }), 0);
  assert.equal(await go(() => 1), 1);
  // What Playwright writes when the port is taken.
  assert.equal(await go(() => { writeFileSync(results, JSON.stringify({ suites: [], errors: [{ message: "already used" }] })); return 1; }), 1);
  assert.deepEqual(written.map(rs => rs.find(r => r.check === "qa-required" && r.metric === "passed").value), [4]);
});

test("shared required checks must pass before any surface can supply release evidence", async t => {
  const results = join(mkdtempSync(join(tmpdir(), "qa-required-")), "results.json");
  const tools = registry.flatMap(({ id }) => [
    spec(id + "w", ["required", id], "expected"),
    spec(id + "p", ["required", id, "embedded"], "expected"),
  ]);
  const global = spec("page-load", ["@required", "site"], "expected");
  const plan = flowsFromReport(report(...tools, global));
  for (const [name, change, status = 0] of [
    ["green", () => {}],
    ["failed", s => s.tests[0].status = "unexpected", 1],
    ["skipped", s => s.tests[0].status = "skipped"],
    ["flaky", s => s.tests[0].status = "flaky"],
    ["incomplete", s => s.tests[0].results = []],
    ["missing", (_, r) => r.suites[0].specs.pop()],
    ["suite error", (_, r) => r.errors = [{ message: "teardown failed" }]],
    ["runner error", () => {}, 1],
  ]) await t.test(name, async () => {
    const page = structuredClone(global);
    const data = report(...tools, spec("optional", ["site"], "unexpected"), page);
    change(page, data);
    const run = () => { writeFileSync(results, JSON.stringify(data)); return status; };
    let scores;
    const code = await main({ registry, results, plan, run, log: () => {}, write: (_, records) => scores = records });
    const green = name === "green";
    assert.equal(code, green ? 0 : 1);
    assert.equal(scores.find(s => s.metric === "passed").value, green ? 4 : 0);
    assert.equal(scores.find(s => s.metric === "failed").value, green ? 0 : 4);
    for (const s of scores.filter(s => s.metric !== "duration_ms")) assert.equal(s.verdict, green ? "pass" : "fail");
  });
});
