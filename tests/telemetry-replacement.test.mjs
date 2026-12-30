import assert from "node:assert/strict";
import test from "node:test";
import { begin, firstValue, inputGiven, onDiagnostic, opened, outcome, reportError } from "../src/ui/metrics.js";
import { save, setHostSave } from "../src/tools/controls.js";
import { checkReports } from "./reports.mjs";
import { privateError, setupStudio, stubNeed, until } from "./studio-page.mjs";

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

for (const end of ["cancelled", "failed"]) {
  test(`saving the retained result after a ${end} replacement leaves the new input's clock for Retry`, async t => {
    let original, attempts = 0;
    stubNeed(t, tool, async (ctx, [file]) => {
      if (file.name === "first.png") original = ctx;
      else if (++attempts === 1) {
        if (end === "failed") throw privateError({ stage: "worker", code: "worker_crashed" });
        await new Promise((_, reject) => ctx.signal.addEventListener("abort", () => reject(ctx.signal.reason)));
      }
      ctx.show(document.createElement("button"));
    });
    const { drawer, studio, body, retry } = setupStudio(t);
    t.after(() => drawer.dispose());
    opened(tool, "route");
    const rows = [];
    t.after(onDiagnostic(({ event, action, fields }) => rows.push({ event, action, ...fields })));
    setHostSave(async (_file, _name, report, info) => {
      report("requested", info);
      report("host_confirmed", { ms: 1 });
      return true;
    });
    t.after(() => setHostSave(undefined));
    const file = name => new File(["pixels"], name, { type: "image/png" });
    drawer.acceptFiles([file("first.png")]);
    await until(() => original && !body.inert);
    await original.run(async job => job.exportReady());
    drawer.acceptFiles([file("next.png")], { via: "drop" });
    await until(() => attempts === 1);
    if (end === "cancelled") studio.querySelectorAll("button").find(b => b.textContent === "Cancel").click();
    await until(() => !body.inert);
    await save(file("saved.png"), "saved.png");

    const starts = () => rows.filter(e => e.event === "run_started");
    const [first, step, replacement] = starts();
    assert.equal(rows.find(e => e.event === "run_finished" && e.run === replacement.run).action, end);
    assert.deepEqual(rows.filter(e => e.event === "ttfv").map(e => e.run), [first.run]);
    assert.deepEqual(rows.filter(e => e.event === "export").map(e => [e.run, e.workflow]), [
      [step.run, first.run], [step.run, first.run],
    ]);
    retry.click();
    await until(() => attempts === 2 && !body.inert);
    const again = starts().at(-1);
    assert.equal(again.retry_of, end === "failed" ? replacement.run : undefined);
    assert.equal(again.workflow, end === "failed" ? replacement.run : again.run);
    assert.deepEqual(rows.filter(e => e.event === "ttfv").map(e => [e.run, e.input_kind]), [
      [first.run, "file"], [again.run, "drop"],
    ]);
  });
}

test("an empty file cannot take credit for a retained image", async t => {
  let saved;
  setHostSave(async (blob, _name, report, info) => {
    report("requested", info);
    saved = await blob.text();
    report("host_confirmed", { ms: 1 });
    return true;
  });
  t.after(() => setHostSave(undefined));
  stubNeed(t, tool, async (ctx, [file]) => {
    const button = document.createElement("button");
    button.onclick = () => save(file, "result.png");
    ctx.show(button);
  });
  const { drawer, body } = setupStudio(t);
  t.after(() => drawer.dispose());
  opened(tool, "route");
  const rows = [];
  t.after(onDiagnostic(({ event, action, fields }) => rows.push({ event, action, ...fields })));
  drawer.acceptFiles([new File(["pixels"], "original.png", { type: "image/png" })]);
  await until(() => body.children.length && !body.inert);
  drawer.acceptFiles([new File([], "empty.png", { type: "image/png" })]);
  body.children[0].click();
  await until(() => saved !== undefined);
  assert.equal(saved, "pixels");
  const [first, rejected] = rows.filter(e => e.event === "run_started");
  assert.equal(rows.find(e => e.event === "error").run, rejected.run);
  assert.deepEqual(rows.filter(e => e.event === "export").map(e => [e.run, e.workflow]),
    [[first.run, first.run], [first.run, first.run]]);
  assert.deepEqual(rows.filter(e => e.event === "ttfv").map(e => e.run), [first.run]);
  assert.doesNotMatch(JSON.stringify(rows), /pixels|original\.png|empty\.png/);
});

test("Retry after visible draft words cannot claim a second first value", t => {
  const rows = capture(t);
  inputGiven("transcribe", "drop");
  const finish = begin("transcribe", "file");
  firstValue("transcribe", "first_words");
  finish("failed");
  inputGiven("transcribe", "drop", { keep: true });
  const retry = begin("transcribe", "file", { retry: true });
  firstValue("transcribe", "first_words");
  retry("ready");
  assert.equal(rows.filter(e => e.event === "ttfv").length, 1);
});
