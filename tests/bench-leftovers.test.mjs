// What measured a retired tool goes when the tool goes. TOOL_METRICS lists exactly the live tools
// (tests/tool-quality.test.mjs), and this file holds the rest of the benchmark, the loop's
// targets and the commands in both guides to that list. Nearby checks: stored scores in
// tests/noise-gates.test.mjs, audit calls in tests/audit-traffic.test.mjs, and
// tests/discovery-bench.mjs refuses requests for a missing tool.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { GROUPS, TOOL_METRICS, toolOf } from "../scripts/bench/tool-metrics.mjs";
import { QUALITY } from "../scripts/bench/scores.mjs";
import { BUDGETS } from "../scripts/loop/budgets.mjs";
import { TARGETS, guardsOf } from "../scripts/loop/targets.mjs";
import { TOOL_REGISTRY } from "../src/tools/registry.js";

const BENCH = "scripts/bench/", REFERENCES = "scripts/bench/references/";

test("every bench task, scorer, budget and reference file belongs to a live tool", () => {
  assert.deepEqual(Object.keys(GROUPS).filter(task => !toolOf(task)), [], "GROUPS has tasks that no TOOL_METRICS entry lists");
  assert.deepEqual(Object.keys(QUALITY).filter(task => !GROUPS[task]), [], "scores.mjs scores tasks that are gone");
  const budgeted = BUDGETS.flatMap(b => b.check ?? []).map(check => /^bench\.([\w-]+)/.exec(check)?.[1]);
  assert.deepEqual(budgeted.filter(task => task && !GROUPS[task]), [], "budgets.mjs has limits for tasks that are gone");
  const used = Object.values(TOOL_METRICS).map(entry => entry.reference);
  assert.deepEqual(readdirSync(REFERENCES).filter(file => !used.includes(REFERENCES + file)), [], "reference files no tool uses");
});

test("loop targets and their guards are about live tools", () => {
  const live = [...TOOL_REGISTRY.map(tool => tool.id), "find_tool", null];
  const named = TARGETS.flatMap(t => [t, ...guardsOf(t)].map(x => [t.id, x.tool]));
  assert.deepEqual(named.filter(([, tool]) => !live.includes(tool)), []);
});

test("commands in the two guides name live tasks and targets", () => {
  const live = [...Object.keys(GROUPS), "all", ...TARGETS.map(target => target.id)];
  const command = /(?:bench:models -- --run(?: --shipped| --guard)?|loop:(?:targets|auto) -- [^`\n]*--only|loop:fix -- target\.|memorize\.mjs --target) ?([a-z][\w-]*)/g;
  const named = ["docs/agent-loop.md", "docs/model-benchmarks.md"].map(guide => [guide, [...readFileSync(guide, "utf8").matchAll(command)].map(m => m[1])]);
  for (const [guide, ids] of named) {
    assert.ok(ids.length > 1, "no commands found in " + guide);
    assert.deepEqual(ids.filter(id => !live.includes(id)), [], guide + " shows a command for something that is gone");
  }
});

test("every module the benchmark imports exists", () => {
  // The benchmark page asks for the app's modules, and for its own, by an address from the root.
  const at = (file, name) => name.startsWith("/") ? ["src/tools" + name, "scripts/bench" + name] : [join(dirname(file), name)];
  const files = [BENCH, BENCH + "tasks/"].flatMap(dir => readdirSync(dir).filter(f => f.endsWith(".mjs")).map(f => dir + f));
  const imports = files.flatMap(file => [...readFileSync(file, "utf8").matchAll(/(?:from|import\()\s*"([./][\w./-]+)"/g)].map(m => [file, m[1]]));
  assert.ok(imports.some(([, name]) => name.startsWith("/")) && imports.length > files.length);
  assert.deepEqual(imports.filter(([file, name]) => !at(file, name).some(f => existsSync(f))), []);
});
