import assert from "node:assert/strict";
import test from "node:test";
import { workerLoad } from "../src/tools/worker-load.js";
import { begin, firstValue, inputGiven, onDiagnostic } from "../src/ui/metrics.js";
import { wasReported } from "../src/telemetry/reported.js";
import { checkReports } from "./reports.mjs";

function observe(t, tool) {
  checkReports(t, tool);
  const rows = [];
  t.after(onDiagnostic(({ event, action, fields }) => rows.push({ event, action, ...fields })));
  return rows;
}

for (const [tool, model, variant] of [
  ["find-moments", "tinyclip", "q8"],
  ["identify-speakers", "nemotron_diarize", "q4"],
  ["remove-music", "scnet", "fp32"],
]) {
  test(tool + " joins one worker load to its first result and finished run", t => {
    const rows = observe(t, tool);
    inputGiven(tool, "file");
    const finish = begin(tool, "file");
    const load = workerLoad(tool, new AbortController().signal);
    load.fetching(false);
    load.fetching(true);
    load.fetching(false);
    load.fetched();
    load.ready();
    load.ready();
    load.firstInfer();
    load.firstInfer();
    load.close();
    firstValue(tool, "first_result");
    finish("step_complete");

    const stages = rows.filter(row => row.event === "model_load");
    assert.deepEqual(stages.map(row => row.action),
      ["start", "fetch_start", "cache_miss", "fetch_done", "session_created", "ready", "first_infer"]);
    for (const row of stages) {
      assert.deepEqual([row.tool, row.model_id, row.model_variant, row.runtime], [tool, model, variant, "ort-1-31-1"]);
      assert.match(row.model_rev, /-[a-f0-9]{7}$/);
    }
    const value = rows.find(row => row.event === "ttfv");
    assert.equal(value.cache, false);
    assert.equal(value.model_id, model);
    assert.ok(stages[0].load);
    for (const row of [...stages, value, rows.find(r => r.event === "run_finished")]) {
      assert.equal(row.load, stages[0].load);
      assert.equal(row.backend, "wasm");
    }
  });
}

test("abort closes the old model load before a replacement and ignores late replies", t => {
  const tool = "identify-speakers", rows = observe(t, tool);
  const controller = new AbortController();
  const old = workerLoad(tool, controller.signal);
  controller.abort();
  const next = workerLoad(tool, new AbortController().signal);
  old.ready();
  old.firstInfer();
  assert.equal(old.fail(new Error()), false);
  next.fetching(false);
  next.fetched();
  next.ready();
  assert.equal(next.fail(new Error()), false, "errors after ready belong to the job");
  next.close();
  const stages = rows.filter(row => row.event === "model_load");
  assert.deepEqual(stages.map(row => row.action),
    ["start", "cancelled", "start", "fetch_start", "cache_hit", "fetch_done", "session_created", "ready"]);
  assert.notEqual(stages[0].load, stages.at(-1).load);
  assert.equal(stages.at(-1).cache, true);
});

test("a load failure reports its stage and code once without the worker message", t => {
  const tool = "remove-music", rows = observe(t, tool);
  const load = workerLoad(tool, new AbortController().signal);
  const error = Object.assign(new Error("private-file.wav"), { stage: "model_session", code: "session_failed" });
  assert.equal(load.fail(error), true);
  assert.ok(wasReported(error));
  assert.equal(load.fail(error), false);
  load.close();
  load.ready();
  assert.deepEqual(rows.map(row => row.action), ["start", "failed", "model_session"]);
  assert.equal(rows[2].err_code, "session_failed");
  assert.equal(rows[2].load, rows[0].load);
  assert.doesNotMatch(JSON.stringify(rows), /private-file/);
});
