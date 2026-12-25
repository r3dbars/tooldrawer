import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

// Run the actual wrapper with successful stand-ins for the two expensive jobs.
// An earlier invocation may have left a valid matrix on the same port.
function run(args, runs) {
  const preload = "data:text/javascript," + encodeURIComponent(`
    import cp from "node:child_process";
    import fs from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    cp.spawnSync = () => ({ status: 0 });
    const read = fs.readFileSync;
    fs.readFileSync = (file, ...rest) => {
      if (!String(file).endsWith("matrix.json")) return read(file, ...rest);
      const runs = ${JSON.stringify(runs)}, summary = {};
      for (const [half, run] of Object.entries(runs)) {
        run.at ??= new Date().toISOString();
        summary[half] = { tools: 1, complete: 1, missing: 0, invalid: 0 };
      }
      return JSON.stringify({ runs, summary });
    };
    syncBuiltinESMExports();
  `);
  return spawnSync(process.execPath, ["--import", preload, "scripts/qa/telemetry-coverage-run.mjs", ...args], {
    env: { ...process.env, QA_RUN: "current123", TD_COVERAGE_CARD: "0" }, encoding: "utf8",
  });
}

const current = { qa_run: "current123", tools: 1 };
const old = { ...current, qa_run: "earlier123" };

test("mutually exclusive coverage flags cannot pass using a previous matrix", () => {
  const result = run(["--web-only", "--cli-only"], { web: old, cli: old });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /--web-only.*--cli-only/);
});

test("only the requested halves need fresh results, even on a reused port", () => {
  assert.equal(run(["--web-only"], { web: current, cli: old }).status, 0);
  assert.equal(run(["--cli-only"], { web: old, cli: current }).status, 0);
  assert.equal(run(["--card"], { card: current, cli: current }).status, 0);
  assert.equal(run([], { web: current, cli: old }).status, 1);
  assert.equal(run(["--card", "--web-only"], { web: current }).status, 1);
  assert.equal(run(["--web-only"], { web: { qa_run: current.qa_run } }).status, 1);
  assert.equal(run(["--cli-only"], { cli: { ...current, at: "2000-01-01T00:00:00Z" } }).status, 1);
});
