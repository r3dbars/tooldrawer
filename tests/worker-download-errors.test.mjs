import assert from "node:assert/strict";
import test from "node:test";
import { serializeFailure } from "../src/tools/find-moments/worker.js";
import { describeSpeakerFailure } from "../src/tools/identify-speakers/worker.js";
import { serializeWorkerError } from "../src/tools/remove-music/worker.js";
import { classifyError } from "../src/telemetry/vocab.js";
import { workerLoad } from "../src/tools/worker-load.js";
import { begin, onDiagnostic } from "../src/ui/metrics.js";
import { wasReported } from "../src/telemetry/reported.js";
import { checkReports } from "./reports.mjs";

for (const [tool, serialize] of [
  ["find-moments", serializeFailure],
  ["identify-speakers", describeSpeakerFailure],
  ["remove-music", serializeWorkerError],
]) {
  // Moments supplies the stage at dispatch. The other workers tag the error.
  function fromWorker(error, stage) {
    if (tool !== "find-moments") error.stage = stage;
    const failure = serialize(error, stage);
    return Object.assign(new Error(failure.message), failure);
  }

  test(tool + " distinguishes disconnect, HTTP rejection and offline without worker messages", t => {
    checkReports(t, tool);
    const rows = [];
    t.after(onDiagnostic(({ event, action, fields }) => rows.push({ event, action, ...fields })));
    for (const [expected, cause] of [
      ["fetch_failed", new TypeError("Failed to fetch https://example.com/private-file.wav")],
      ["http_403", Object.assign(new Error("Download failed"), { code: "fetch_failed", status: 403 })],
      ["offline", Object.assign(new Error("No connection"), { code: "offline" })],
    ]) {
      rows.length = 0;
      const finish = begin(tool, "file");
      const load = workerLoad(tool, new AbortController().signal);
      load.fetching(true);
      const error = fromWorker(cause, "model_fetch");
      assert.equal(load.fail(error), true);
      assert.ok(wasReported(error));
      assert.equal(load.fail(error), false);
      finish("failed", {}, error);

      assert.equal(rows.filter(r => r.event === "error").length, 1);
      assert.deepEqual(rows.filter(r => r.err_code).map(r => [r.event, r.action, r.err_code]), [
        ["model_load", "failed", expected],
        ["error", "model_fetch", expected],
        ["run_finished", "failed", expected],
      ]);
      assert.doesNotMatch(JSON.stringify(rows), /private-file|example\.com|err_msg/);
    }
  });

  test(tool + " preserves an inference failure after startup", () => {
    const inference = fromWorker(new WebAssembly.RuntimeError("kernel failed"), "model_infer");
    assert.equal(classifyError(inference), "inference_failed");
  });

  test(tool + " ignores a late download error after cancel", t => {
    const rows = [];
    t.after(onDiagnostic(row => rows.push(row)));
    const controller = new AbortController();
    const load = workerLoad(tool, controller.signal);
    load.fetching(true);
    controller.abort();
    assert.equal(load.fail(fromWorker(new TypeError("Failed to fetch"), "model_fetch")), false);
    assert.deepEqual(rows.map(r => r.action), ["start", "fetch_start", "cancelled"]);
  });
}
