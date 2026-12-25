import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

// Run the actual wrapper with successful stand-ins for the two expensive jobs.
// An earlier invocation may have left a valid matrix on the same port.
function run(args, runs, rows = { web: ["voice"], card: ["voice"], cli: ["speak"] }, filter = "") {
  const preload = "data:text/javascript," + encodeURIComponent(`
    import cp from "node:child_process";
    import fs from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    cp.spawnSync = () => ({ status: 0 });
    const read = fs.readFileSync;
    fs.readFileSync = (file, ...rest) => {
      if (!String(file).endsWith("matrix.json")) return read(file, ...rest);
      const runs = ${JSON.stringify(runs)}, rows = ${JSON.stringify(rows)}, summary = {}, matrix = {};
      for (const [half, run] of Object.entries(runs)) {
        run.at ??= new Date().toISOString();
        matrix[half] = Object.fromEntries(rows[half].map(id => [id, {}]));
        const tools = rows[half].length;
        summary[half] = { tools, complete: tools, missing: 0, invalid: 0 };
      }
      return JSON.stringify({ ...matrix, runs, summary });
    };
    syncBuiltinESMExports();
  `);
  return spawnSync(process.execPath, ["--import", preload, "scripts/qa/telemetry-coverage-run.mjs", ...args], {
    env: { ...process.env, QA_RUN: "current123", TD_COVERAGE_CARD: "0", TD_COVERAGE_TOOLS: filter }, encoding: "utf8",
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
  const subset = ["--tools", "voice", "--cli-tools", "speak"];
  assert.equal(run([...subset, "--web-only"], { web: current, cli: old }).status, 0);
  assert.equal(run([...subset, "--cli-only"], { web: old, cli: current }).status, 0);
  assert.equal(run([...subset, "--card"], { card: current, cli: current }).status, 0);
  assert.equal(run(subset, { web: current, cli: old }).status, 1);
  assert.equal(run([...subset, "--card", "--web-only"], { web: current }).status, 1);
  assert.equal(run([...subset, "--web-only"], { web: { qa_run: current.qa_run } }).status, 1);
  assert.equal(run([...subset, "--cli-only"], { cli: { ...current, at: "2000-01-01T00:00:00Z" } }).status, 1);
});

test("a current matrix must cover exactly the requested tools on each surface", () => {
  for (const [half, flags, option, tool] of [
    ["web", ["--web-only"], "--tools", "voice"],
    ["card", ["--web-only", "--card"], "--tools", "voice"],
    ["cli", ["--cli-only"], "--cli-tools", "speak"],
  ]) {
    const check = (filter, ids) => {
      const args = filter ? [...flags, option, filter] : flags;
      return run(args, { [half]: { ...current, tools: ids.length } }, { [half]: ids }).status;
    };
    assert.equal(check("cutout", [tool]), 1, half + " wrong tool");
    assert.equal(check(tool + ",cutout", [tool]), 1, half + " missing tool");
    assert.equal(check(tool, [tool, "cutout"]), 1, half + " extra tool");
    assert.equal(check("", [tool]), 1, half + " incomplete default set");
    assert.equal(check(tool + ", cutout", ["cutout", tool]), 0, half + " order independent");
  }
});

test("the browser tool filter from the environment applies unless overridden", () => {
  const web = { web: current }, rows = { web: ["voice"] };
  assert.equal(run(["--web-only"], web, rows, "cutout").status, 1);
  assert.equal(run(["--web-only"], web, rows, "voice").status, 0);
  assert.equal(run(["--web-only", "--tools", "voice"], web, rows, "cutout").status, 0);
});
