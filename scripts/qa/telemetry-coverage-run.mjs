#!/usr/bin/env node
// `npm run qa:coverage`: the whole telemetry coverage run. First every live tool's sample in
// Chrome (tests/qa/telemetry-coverage.spec.mjs), then every CLI command
// (scripts/qa/telemetry-coverage-cli.mjs). Both write dist/telemetry-coverage/<port>/matrix.json
// and score records. Prints the summary and the total wall time. Exit 1 when any item is missing
// or invalid. Run it inside a heavy-job slot; it starts a local Worker and Chrome.
//
//   npm run qa:coverage
//   npm run qa:coverage -- --tools voice,cutout --cli-tools speak    a subset of each half
//   npm run qa:coverage -- --web-only | --cli-only
//   npm run qa:coverage -- --card         the web tools in a chat panel instead of on the website
//   npm run qa:coverage -- --alone        each web tool in its own empty browser profile, so a
//                                         tool cannot pass on weights an earlier tool cached
//
// QA_PORT picks the Worker port and the matrix folder. QA_MODEL_CACHE=1 serves pinned weights
// from dist/qa-models (npm run models -- --cache) instead of downloading them again.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readArgs, refuse } from "../args.mjs";
import { LOCAL_TOOLS } from "../../packages/tooldrawer/src/catalog.mjs";
import { newQaRun } from "../../src/telemetry/qa-run.js";
import { matrixDir, pickTools } from "./telemetry-coverage.mjs";
import { ROOT } from "./flows.mjs";

const values = readArgs("qa:coverage", import.meta, {
  tools: { type: "string" }, "cli-tools": { type: "string" }, "web-only": { type: "boolean" }, "cli-only": { type: "boolean" },
  alone: { type: "boolean" }, card: { type: "boolean" },
});
if (values["web-only"] && values["cli-only"]) refuse("Choose either --web-only or --cli-only.", import.meta);
const port = Number(process.env.QA_PORT || 8937);
const env = { ...process.env, QA_RUN: process.env.QA_RUN || newQaRun(), QA_PORT: String(port) };
if (values.tools) env.TD_COVERAGE_TOOLS = values.tools;
if (values.card) env.TD_COVERAGE_CARD = "1";
if (values.alone) env.TD_COVERAGE_ALONE = "1";
const browserTools = pickTools(values["cli-only"] ? values.tools : env.TD_COVERAGE_TOOLS).map(t => t.id);
const cliTools = values["cli-tools"] ? values["cli-tools"].split(",").map(s => s.trim()).filter(Boolean)
  : LOCAL_TOOLS.map(t => t.cliName);
const started = Date.now();
let failed = false;
const step = (args) => {
  const res = spawnSync(process.execPath, args, { cwd: ROOT, env, stdio: "inherit" });
  if (res.status !== 0) failed = true;
};
if (!values["cli-only"]) step([join(ROOT, "scripts/qa/run.mjs"), "tests/qa/telemetry-coverage.spec.mjs", "--grep", "@coverage"]);
if (!values["web-only"]) step([join(ROOT, "scripts/qa/telemetry-coverage-cli.mjs"), "--port", String(port),
  ...(values["cli-tools"] ? ["--tools", values["cli-tools"]] : [])]);
const file = join(matrixDir(port), "matrix.json");
try {
  const matrix = JSON.parse(readFileSync(join(ROOT, file), "utf8"));
  const { runs, summary } = matrix;
  // The file also keeps what an earlier run wrote for the other half.
  const half = (name, skipped) => {
    if (skipped) return name + " not run";
    const run = runs?.[name], result = summary?.[name];
    // Only the final write names the number of tools. A partial matrix on a
    // reused port may still contain passing rows from a previous invocation.
    if (run?.qa_run !== env.QA_RUN || !(Date.parse(run.at) >= started) ||
        !Number.isInteger(run.tools) || run.tools < 1 || run.tools !== result?.tools) {
      failed = true;
      return name + " missing current results";
    }
    const expected = new Set(name === "cli" ? cliTools : browserTools);
    const ids = Object.keys(matrix[name] ?? {});
    if (ids.length !== run.tools || ids.length !== expected.size || ids.some(id => !expected.has(id))) {
      failed = true;
      return name + " results do not match requested tools";
    }
    if (result.complete !== result.tools || result.missing || result.invalid) failed = true;
    return name + " " + JSON.stringify(result);
  };
  const browser = half(env.TD_COVERAGE_CARD === "1" ? "card" : "web", values["cli-only"]);
  console.log("\nTelemetry coverage (" + env.QA_RUN + "): " + browser + ", " + half("cli", values["web-only"]));
} catch {
  console.log("\nNo matrix at " + file);
  failed = true;
}
console.log("Wall time " + Math.round((Date.now() - started) / 1000) + " s. Matrix: " + file);
process.exit(failed ? 1 : 0);
