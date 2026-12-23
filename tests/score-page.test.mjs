import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { score } from "../scripts/loop/contracts.mjs";
import { buildModel, renderPage, loadLine, esc, REPO_BLOB } from "../scripts/loop/score-page.mjs";
import { TOOL_METRICS, PENDING } from "../scripts/bench/tool-metrics.mjs";

const A = "a".repeat(40), B = "b".repeat(40), C = "c".repeat(40), D = "d".repeat(40);
const DATES = { [A]: "2026-12-18T12:00:00-06:00", [B]: "2026-12-17T12:00:00-06:00", [C]: "2026-12-16T12:00:00-06:00", [D]: "2026-12-15T12:00:00-06:00" };

// A small fixture TOOL_METRICS: one tool with an easy and a hard tier, one shared, one with a reference.
const METRICS = {
  "fixture-tool": { tasks: ["fixture-task"], reference: "scripts/bench/references.mjs",
    thresholds: { "fixture-task": { "f1.easy": { op: ">=", value: 0.9 }, "f1.hard": { op: ">=", value: 0.5 } } } },
  "slow-tool": { tasks: ["slow-task"], reference: "scripts/bench/fixtures.mjs",
    thresholds: { "slow-task": { "wer.clean": { op: "<=", value: 0.05 } } } },
  "shared-tool": { same: "fixture-tool" },
};

const bench = (commit, task, tool, metric, value, threshold, extra = {}) => score({ check: "bench." + task, tool, metric, value,
  unit: "ratio", better: metric.startsWith("wer") ? "lower" : "higher", threshold, git: { commit, dirty: false },
  at: extra.at ?? DATES[commit].replace("-06:00", "Z"), run_id: extra.run_id, host: extra.host });
const easy = (c, v, at) => bench(c, "fixture-task", "fixture-tool", "f1.easy", v, { op: ">=", value: 0.9 }, { at });
const hard = (c, v) => bench(c, "fixture-task", "fixture-tool", "f1.hard", v, { op: ">=", value: 0.5 });
const cost = (c, ms) => score({ check: "bench.fixture-task", tool: "fixture-tool", metric: "first_ms", value: ms, unit: "ms", better: "lower",
  git: { commit: c, dirty: false }, at: DATES[c].replace("-06:00", "Z") });
const commitsOf = byCommit => [A, B, C, D].map(sha => ({ sha, date: DATES[sha], records: byCommit[sha] ?? [] }));

test("a red key shows as red, with the commit it went red at", () => {
  const model = buildModel({ commits: commitsOf({
    [A]: [easy(A, 0.7), hard(A, 0.6)],
    [B]: [easy(B, 0.8), hard(B, 0.6)],
    [C]: [easy(C, 0.95), hard(C, 0.6)],
  }), metrics: METRICS, pending: [] });
  const tool = model.tools.find(t => t.tool === "fixture-tool");
  const e = tool.metrics.find(m => m.metric === "f1.easy");
  assert.equal(e.status, "fail");
  assert.equal(e.since.sha, B);
  assert.equal(e.since.passedBefore, C);
  assert.equal(tool.status, "fail");
  assert.equal(model.tools[0].tool, "fixture-tool", "red tools sort first");
  assert.equal(model.summary.redMetrics, 1);
  const html = renderPage(model);
  assert.match(html, /class="st st-fail"/);
  assert.match(html, /since bbbbbbb/);
  assert.match(html, /<div class="tile red"><div class="k">Red now<\/div><div class="v">1<\/div>/);
});

test("a missing key shows as missing, never as pass", () => {
  // slow-tool has no records at all; fixture-tool's hard tier was recorded without a value.
  const nullHard = bench(A, "fixture-task", "fixture-tool", "f1.hard", null, { op: ">=", value: 0.5 });
  const model = buildModel({ commits: commitsOf({ [A]: [easy(A, 0.95), nullHard] }), metrics: METRICS, pending: [] });
  const slow = model.tools.find(t => t.tool === "slow-tool");
  assert.equal(slow.metrics[0].status, "missing");
  assert.equal(slow.status, "missing");
  const fixture = model.tools.find(t => t.tool === "fixture-tool");
  assert.equal(fixture.metrics.find(m => m.metric === "f1.hard").status, "missing");
  assert.equal(fixture.status, "missing");
  assert.equal(model.summary.missing, 2);
  const html = renderPage(model);
  const slowBody = html.slice(html.indexOf(">slow-tool<"), html.indexOf("</tbody>", html.indexOf(">slow-tool<")));
  assert.match(slowBody, /st-missing/);
  assert.doesNotMatch(slowBody, /st-pass/);
  assert.match(slowBody, /never on this line/);
});

test("every TOOL_METRICS tool gets a row and every PENDING tool is listed", () => {
  const model = buildModel({ commits: commitsOf({}), metrics: TOOL_METRICS, pending: PENDING });
  const html = renderPage(model);
  for (const tool of Object.keys(TOOL_METRICS)) assert.match(html, new RegExp(`<th scope="rowgroup"[^>]*>${esc(tool)}</th>`), tool);
  for (const tool of PENDING) assert.ok(html.includes(`<span>${esc(tool)}</span>`), tool);
  // With nothing stored, no gated metric passes.
  assert.ok(model.tools.filter(t => !t.same).every(t => t.status === "missing" || t.status === "info"));
  assert.ok(!html.includes('class="st st-pass"'));
});

test("the latest value is the median of repeats with its spread", () => {
  const runs = [0.91, 0.93, 0.92, 0.99, 0.92].map((v, i) => easy(A, v, `2026-12-18T1${i}:00:00Z`));
  const model = buildModel({ commits: commitsOf({ [A]: [...runs, hard(A, 0.6)] }), metrics: METRICS, pending: [] });
  const e = model.tools.find(t => t.tool === "fixture-tool").metrics.find(m => m.metric === "f1.easy");
  assert.equal(e.latest.median, 0.92);
  assert.equal(e.latest.n, 5);
  assert.ok(e.latest.sigma > 0);
  assert.match(renderPage(model), /<b>0\.92<\/b> <span class="muted">± /);
});

test("releases are marked on the axis and regressions compare against them", () => {
  const model = buildModel({ commits: commitsOf({
    [A]: [easy(A, 0.92), hard(A, 0.6), cost(A, 2500)],
    [C]: [easy(C, 0.98), hard(C, 0.6), cost(C, 500)],
  }), releases: [{ tag: "live-20261216-ccccccc", sha: C, pos: 2 }], metrics: METRICS, pending: [] });
  assert.deepEqual(model.releases.map(r => [r.tag, r.x]), [["live-20261216-ccccccc", 0]]);
  assert.equal(model.regressions.baselineStored, true);
  assert.deepEqual(model.regressions.rows.map(r => r.metric), ["f1.easy", "first_ms"]);
  assert.equal(model.summary.regressions, 2);
  const html = renderPage(model);
  // Quality regressions are listed first; timings sit in a closed disclosure below them.
  assert.ok(html.indexOf(">f1.easy<") < html.indexOf("<details>"));
  assert.ok(html.indexOf(">first_ms<") > html.indexOf("<details>"));
  assert.match(html, /1 quality · 1 time or size/);
  assert.match(html, /<line class="rel"[^>]*><title>live-20261216-ccccccc<\/title>/);
  assert.match(html, /Regressions since live-20261216-ccccccc/);
});

test("the page judges package runs as the release gate does: a full run is not compared with a quick one", () => {
  const run = (commit, minute, passed, extra = []) => [["checks_passed", passed, "count", "higher"], ...extra].map(([metric, value, unit, better]) =>
    score({ check: "local-package", metric, value, unit, better, git: { commit, dirty: false }, at: `${DATES[commit].slice(0, 10)}T12:0${minute}:00Z` }));
  const model = buildModel({ commits: commitsOf({ [A]: run(A, 1, 33), [C]: [...run(C, 1, 33), ...run(C, 2, 41, [["cache.prepare:cutout", 9000, "ms", "lower"]])] }),
    releases: [{ tag: "live-20261216-ccccccc", sha: C, pos: 2 }], metrics: METRICS, pending: [] });
  assert.deepEqual([model.regressions.compared, model.regressions.rows.length], [1, 0]);
});

test("a release without stored scores is no baseline, not zero regressions", () => {
  const model = buildModel({ commits: commitsOf({ [A]: [easy(A, 0.92)] }),
    releases: [{ tag: "live-20261216-ccccccc", sha: C, pos: 2 }], metrics: METRICS, pending: [] });
  assert.equal(model.summary.regressions, null);
  assert.match(renderPage(model), /No baseline/);
});

test("only labels and numbers from records reach the page, and the only links are fixture links", () => {
  const root = mkdtempSync(join(tmpdir(), "score-page-"));
  const store = join(root, "store"), dist = join(root, "dist");
  mkdirSync(store, { recursive: true }); mkdirSync(dist, { recursive: true });
  const good = bench(A, "fixture-task", "fixture-tool", "f1.easy", 0.95, { op: ">=", value: 0.9 }, { run_id: "sentinel-run-label", host: "sentinel-host-label" });
  const lines = [
    JSON.stringify(good),
    // Free text in an unknown field, a person's name as a label, and a URL as a metric: all invalid.
    JSON.stringify({ ...good, note: "Ada Example wrote this at ada@example.com" }),
    JSON.stringify({ ...good, tool: "Ada Example" }),
    JSON.stringify({ ...good, metric: "https://example.com/private?q=1" }),
    "{not json",
  ];
  writeFileSync(join(store, A + ".jsonl"), lines.join("\n") + "\n");
  writeFileSync(join(dist, B + ".jsonl"), JSON.stringify({ ...good, commit: B, dirty: true, env: { ...good.env, host: "sentinel-dirty-host" } }) + "\n");
  const git = (...args) => {
    if (args[0] === "log") return [A, B, C, D].map(s => s + " " + DATES[s]).join("\n");
    if (args[0] === "tag") return "";
    throw Error("unexpected git " + args.join(" "));
  };
  const line = loadLine({ git, store, dist, cwd: root });
  assert.equal(line.invalid, 4);
  assert.equal(line.dirtySkipped, 1);
  const model = buildModel({ ...line, metrics: METRICS, pending: ["pending-fixture"] });
  const html = renderPage(model);
  for (const secret of ["Ada Example", "ada@example.com", "example.com/private", "sentinel-run-label", "sentinel-host-label", "sentinel-dirty-host"])
    assert.ok(!html.includes(secret), secret + " leaked into the page");
  assert.match(html, /<b>0\.95<\/b>/);
  const urls = [...html.matchAll(/(?:href|src)="([^"]*)"|url\(([^)]*)\)|(https?:\/\/[^\s"<)]+)/g)].map(m => m[1] ?? m[2] ?? m[3]);
  assert.ok(urls.length > 0);
  for (const u of urls) assert.match(u, new RegExp("^" + REPO_BLOB.replace(/[./]/g, "\\$&") + "[0-9a-f]{40}/scripts/bench/(references|fixtures)\\.mjs$"), u);
  assert.doesNotMatch(html, /<script|<link|@import|<img|<iframe/i);
  // The fixture link points at the commit the tool was last measured at.
  assert.ok(html.includes(`href="${REPO_BLOB}${A}/scripts/bench/references.mjs"`));
});
