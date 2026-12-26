import assert from "node:assert/strict";
import test from "node:test";
import { begin, firstValue, inputGiven, onDiagnostic, outcome, reportError } from "../src/ui/metrics.js";
import { checkReports } from "./reports.mjs";

const tool = "upscale";

function capture(t) {
  checkReports(t, tool);
  const rows = [];
  t.after(onDiagnostic(({ event, action, fields }) => rows.push({ event, action, ...fields })));
  return rows;
}

test("a cancelled file cannot claim the replacement's first result or export", t => {
  const rows = capture(t);
  inputGiven(tool, "file");
  const finishFirst = begin(tool, "file");
  finishFirst("cancelled");
  inputGiven(tool, "file");
  const finishSecond = begin(tool, "file");
  finishFirst("step_complete"); // The first worker answers after its cancellation.
  firstValue(tool, "first_result");
  finishSecond("step_complete");
  const save = outcome("export", tool);
  save("requested", { format: "image" });
  save("browser_started", { ms: 10 });

  const [a, b] = rows.filter(e => e.event === "run_started");
  assert.notEqual(a.run, b.run);
  assert.equal(b.retry_of, undefined);
  assert.equal(b.workflow, b.run);
  assert.deepEqual(rows.map(e => [e.event, e.action, e.run]), [
    ["run_started", "file", a.run], ["run_finished", "cancelled", a.run],
    ["run_started", "file", b.run], ["ttfv", "first_result", b.run],
    ["run_finished", "step_complete", b.run],
    ["export", "requested", b.run], ["export", "browser_started", b.run],
  ]);
});

test("a late failure cannot redirect Retry away from the file that just failed", t => {
  const rows = capture(t);
  const old = begin(tool, "file");
  const current = begin(tool, "file");
  const error = new TypeError("Failed to fetch");
  reportError("model_fetch", error, { tool });
  reportError("model_fetch", error, { tool });
  current("failed", {}, error);
  old("failed", {}, error);
  begin(tool, "file", { retry: true })("step_complete");

  const [first, second, retry] = rows.filter(e => e.event === "run_started");
  assert.equal(new Set([first.run, second.run, retry.run]).size, 3);
  assert.deepEqual(rows.filter(e => e.event === "error").map(e => e.run), [second.run]);
  assert.deepEqual(rows.filter(e => e.event === "run_finished").map(e => e.run), [second.run, first.run, retry.run]);
  for (const e of rows.filter(e => e.run === retry.run)) {
    assert.equal(e.retry_of, second.run);
    assert.equal(e.workflow, second.run);
  }
});
