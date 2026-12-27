// Usage: node scripts/agent-trials/offline-plans.mjs [--prompts | --plans FILE]
// With no flags, validate the synthetic fixture and run scoring controls offline.
// --prompts prints goals without answers. --plans scores a JSON array, one row per goal:
// {"id":"p01","steps":["transcribe"],"batch":false} (illustrative only).
// List local CLI or MCP names in order, each consuming the previous result.
// Set batch true for one batch/run_batch job, listing only its inner steps.
// Abstain with steps [] and batch false. Exit 1 for mismatches, 2 for invalid input.
// Measures proposed routes only. Never starts agents, opens media or runs tools.
import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { LOCAL_TOOLS } from "../../packages/tooldrawer/src/catalog.mjs";
import { isMain, readArgs, refuse } from "../args.mjs";

const names = new Map(LOCAL_TOOLS.flatMap(t => [[t.cliName, t.cliName], [t.mcpName, t.cliName]]));
const lengths = {
  choice: n => n === 1,
  order: n => n >= 2,
  bulk: n => n >= 1,
  abstain: n => n === 0,
};
const nonempty = value => typeof value === "string" && value.trim().length > 0;

function validate(tasks) {
  const ids = new Set();
  const prompts = new Set();
  if (!Array.isArray(tasks)) throw Error("Expected a fixture array");
  for (const { id, prompt, kind, steps } of tasks) {
    if (!nonempty(id) || ids.has(id) || !nonempty(prompt) || prompts.has(prompt.trim()))
      throw Error("Expected unique task IDs and prompts");
    ids.add(id);
    prompts.add(prompt.trim());
    if (!nonempty(kind) || !Object.hasOwn(lengths, kind) || !Array.isArray(steps) ||
        !lengths[kind](steps.length) || steps.some(s => names.get(s) !== s))
      throw Error(`Invalid reference plan for ${id}`);
  }
  for (const kind of Object.keys(lengths)) {
    if (!tasks.some(t => t.kind === kind)) throw Error(`Missing ${kind} cases`);
  }
}

function score(tasks, plans) {
  if (!Array.isArray(plans)) throw Error("Expected a plans array");
  const byId = new Map();
  for (const plan of plans) {
    if (!plan || !tasks.some(t => t.id === plan.id) || byId.has(plan.id) ||
        Object.keys(plan).length !== 3 || typeof plan.batch !== "boolean" ||
        !Array.isArray(plan.steps) || !plan.steps.every(nonempty))
      throw Error(`Invalid, unknown or duplicate plan at row ${byId.size + 1}`);
    byId.set(plan.id, plan);
  }

  const failures = [];
  for (const { id, kind, steps } of tasks) {
    const plan = byId.get(id);
    if (!plan) throw Error(`Missing plan for ${id}`);
    const actual = plan.steps.map(s => names.get(s));
    if (!isDeepStrictEqual(actual, steps)) {
      const sameTools = isDeepStrictEqual(actual.toSorted(), steps.toSorted());
      failures.push({ id, kind, reason: kind === "abstain" ? "unexpected tool" : sameTools ? "step order" : "tool choice" });
    } else if ((kind === "bulk" && !plan.batch) || (kind === "abstain" && plan.batch)) {
      failures.push({ id, kind, reason: "batch mode" });
    }
  }
  return { total: tasks.length, passed: tasks.length - failures.length, failures };
}

function controls(tasks) {
  const plans = tasks.map(({ id, steps, kind }) => ({ id, steps, batch: kind === "bulk" }));
  if (score(tasks, plans).failures.length) throw Error("Reference plans failed");
  const wrong = plans.map((plan, i) => {
    switch (tasks[i].kind) {
      case "choice": return { ...plan, steps: [] };
      case "order": return { ...plan, steps: plan.steps.toReversed() };
      case "bulk": return { ...plan, batch: false };
      case "abstain": return { ...plan, steps: ["transcribe"] };
    }
  });
  if (score(tasks, wrong).passed) throw Error("A negative control passed");
  return { fixture: "valid", referencePlansAccepted: plans.length, incorrectPlansRejected: wrong.length };
}

if (isMain(import.meta)) {
  const args = readArgs(null, import.meta, { prompts: { type: "boolean" }, plans: { type: "string" } });
  if (args.prompts && args.plans) refuse("Choose --prompts or --plans", import.meta);
  try {
    const tasks = JSON.parse(readFileSync(new URL("./offline-plans.json", import.meta.url), "utf8"));
    validate(tasks);
    const result = args.prompts ? tasks.map(({ id, prompt }) => ({ id, prompt }))
      : args.plans ? score(tasks, JSON.parse(readFileSync(args.plans, "utf8"))) : controls(tasks);
    console.log(JSON.stringify(result, null, 2));
    if (result.failures?.length) process.exitCode = 1;
  } catch (error) {
    console.error(error instanceof SyntaxError ? "Invalid JSON" : error.message);
    process.exitCode = 2;
  }
}
