#!/usr/bin/env node
// `npm run qa:required`: the browser runs a release needs. Every tool does one real job on the
// website and one in a simulated chat panel, and that run checks the file it saved. Text to Speech
// has more runs, for cancelling, changing voice, early playback and losing the GPU. The tests are
// the ones tagged @required in tests/qa; this runs them, prints a line per tool and surface, and
// writes `qa-required` scores for the release gate (docs/agent-loop.md, "Release gate").
//
// A tool with no @required run on a surface fails here, so a new tool needs both before a release.
// A skipped or flaky run is not a pass. Uses QA_PORT like every other browser run.
import { spawnSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { isMain, readArgs } from "../args.mjs";
import { score } from "../loop/contracts.mjs";
import { writeGateScores } from "../loop/gate-scores.mjs";
import { ROOT, buildListing, flowsFromReport, specsIn, toolIndexFrom } from "./flows.mjs";

export const TAG = "@required";
export const SURFACES = ["web", "panel"];

// One row per tool and surface: { tool, surface, tests, ok }. `report` is Playwright's JSON report.
export function requiredRows(report, registry, { plan = [], status = 0, log = () => {} } = {}) {
  const outcomes = new Map();
  const problems = [];
  for (const { spec } of specsIn(report)) {
    if (!spec.tags?.some(tag => tag.replace(/^@/, "").toLowerCase() === TAG.slice(1))) continue;
    if (!spec.tests?.length) problems.push(spec.file + " has no test outcome");
    for (const t of spec.tests || []) {
      const id = spec.id + (t.projectId ? ":" + t.projectId : "");
      const passed = t.status === "expected" && t.results?.at(-1)?.status === "passed";
      outcomes.set(id, passed && outcomes.get(id) !== false);
    }
  }
  for (const f of plan) if (!outcomes.has(f.id)) problems.push(f.file + " missing from report");
  if (report.errors?.length) problems.push("Playwright reported suite errors");
  const flows = flowsFromReport(report, { tools: toolIndexFrom(registry) }).filter(f => f.tags.includes(TAG.slice(1)));
  for (const f of flows) if (!f.tools.length && !outcomes.get(f.id)) problems.push(f.file + " did not pass");
  const rows = registry.flatMap(({ id: tool }) => SURFACES.map(surface => {
    const runs = flows.filter(f => f.tools.includes(tool) && f.surfaces.includes(surface)).map(f => outcomes.get(f.id));
    return { tool, surface, tests: runs.length, ok: runs.length > 0 && runs.every(Boolean) };
  }));
  // Keep ordinary tool failures local. A failed shared prerequisite or unexplained
  // runner failure invalidates the evidence for every tool, with the same denominator.
  if (status !== 0 && rows.every(r => r.ok)) problems.push("runner exited " + status);
  if (problems.length) {
    log("Invalid " + TAG + " evidence: " + [...new Set(problems)].join(", "));
    for (const row of rows) row.ok = false;
  }
  return rows;
}

export function requiredScores(rows, { ms, git, at } = {}) {
  const base = { check: "qa-required", ...(git && { git }), ...(at && { at }) }, passed = rows.filter(r => r.ok).length;
  return [
    ...rows.map(r => score({ ...base, check: "qa-required." + r.tool, tool: r.tool, metric: r.surface + ".passed", value: r.ok ? 1 : 0, unit: "bool", better: "higher", threshold: { op: "==", value: 1 } })),
    score({ ...base, metric: "passed", value: passed, unit: "count", better: "higher", n: rows.length, threshold: { op: ">=", value: rows.length } }),
    score({ ...base, metric: "failed", value: rows.length - passed, unit: "count", better: "lower", n: rows.length, threshold: { op: "<=", value: 0 } }),
    score({ ...base, metric: "duration_ms", value: ms, unit: "ms", better: "none" }),
  ];
}

const defaultRun = () => spawnSync(process.execPath, [join(ROOT, "scripts/qa/run.mjs"), "--grep", TAG], { cwd: ROOT, stdio: "inherit" }).status ?? 1;

export async function main({ run = defaultRun, write = writeGateScores, log = console.log, clock = Date.now, registry, plan,
  results = join(ROOT, "dist/qa" + (process.env.QA_PORT ? "-" + process.env.QA_PORT : ""), "results.json") } = {}) {
  registry ??= (await import("../../src/tools/registry.js")).TOOL_REGISTRY;
  // A run that dies before it reports must not be judged on the last run's results.
  rmSync(results, { force: true });
  if (process.env.QA_MODEL_CACHE !== "1") log("This run downloads about 2.3 GB of models, as the run before a release must. While you work, run `npm run models -- --cache` once and set QA_MODEL_CACHE=1 to use saved ones.");
  const started = clock(), status = run();
  let report = { suites: [] };
  try { report = JSON.parse(readFileSync(results, "utf8")); } catch {}
  // A truncated report can still cover every surface. Compare against the same
  // Playwright selection without registering any extra opt-in tests.
  if (run === defaultRun && report?.suites?.length) {
    try { plan = (await buildListing(["--grep", TAG], { gates: [] })).flows; }
    catch { log("Could not verify the " + TAG + " test list."); report.errors = [{}]; }
  }
  const rows = requiredRows(report ?? {}, registry, { plan, status, log });
  // A busy port or a server that did not start measured no tool. Storing that as ten failures would
  // hold the release after a good run too, so the check stays missing instead.
  if (!rows.some(r => r.tests)) { log("No " + TAG + " test ran, so nothing was scored. Fix the error above and run it again."); return 1; }
  for (const r of rows) log(`${r.ok ? "ok  " : "FAIL"}  ${r.tool} ${r.surface === "web" ? "on the website" : "in a chat panel"}${r.tests ? "" : `: no ${TAG} test ran`}`);
  write("qa-required", requiredScores(rows, { ms: clock() - started }), { log });
  return status === 0 && rows.every(r => r.ok) ? 0 : 1;
}

if (isMain(import.meta)) {
  readArgs("qa:required", `Usage: npm run qa:required

Runs the browser tests tagged ${TAG}, several minutes: each tool does one real job on the website and one in a
chat panel. Prints a line for each and writes the qa-required scores a release needs.
Set QA_PORT to a free port when another browser run is going. Each run downloads about 2.3 GB of models, and
the run before a release must. While you work, run npm run models -- --cache once and set QA_MODEL_CACHE=1 to
use saved ones.`);
  process.exitCode = await main();
}
