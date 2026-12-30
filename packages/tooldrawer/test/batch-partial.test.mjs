// One bad file in a batch: the rest still run, receipts name each outcome, and
// a later run can pick up. The executor is a stand-in, so no models.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { runCli } from "../src/cli.mjs";
import { runBatch } from "../src/core/batch.mjs";
import { EXIT_CODES, batchError, batchExitCode } from "../src/core/errors.mjs";
import { BATCH_REASONS, batchItemReceipt, receiptFor } from "../src/core/receipt.mjs";

const BROKEN = "unreadable";

async function sandbox(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "td-batch-partial-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { dir, outputDir: path.join(dir, "results"), at: (...parts) => path.join(dir, ...parts) };
}

async function put(file, content) {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, content);
  return file;
}

function fakeExecutor(hook = async () => {}) {
  const calls = [];
  const execute = async (step, options) => {
    const source = await readFile(options.inputPath, "utf8");
    const call = { tool: step.tool, source, outputPath: step.outputPath, options, finished: false };
    calls.push(call);
    if ((await hook(call, calls.length)) === "handled") return { path: step.outputPath };
    options.signal?.throwIfAborted();
    if (source.includes(BROKEN)) throw Object.assign(new Error("Could not read this recording."), { code: "invalid_input" });
    await mkdir(path.dirname(step.outputPath), { recursive: true });
    await writeFile(step.outputPath, `${call.tool}<${source}>`, { flag: "wx" });
    call.finished = true;
    return { path: step.outputPath, text: `FULL TRANSCRIPT ${source} `.repeat(20) };
  };
  return { execute, calls };
}

async function leftoverWork(dir) {
  return (await readdir(dir).catch(() => [])).filter((name) =>
    name === ".tooldrawer-batch.lock" || name.startsWith(".tooldrawer-batch-"));
}

function byInput(summary) {
  return Object.fromEntries(summary.items.map((item) => [path.basename(item.inputPath), item]));
}

describe("partial failures", () => {
  it("records each bad file and still finishes the rest, with no leftover outputs", async (t) => {
    const box = await sandbox(t);
    const good = await put(box.at("ok.wav"), "sound of ok");
    const missing = box.at("gone.wav");
    const empty = await put(box.at("empty.wav"), "");
    const picture = await put(box.at("notes.png"), "not audio");
    const corrupt = await put(box.at("bad.wav"), BROKEN);
    const later = await put(box.at("later.wav"), "sound of later");
    const plan = {
      inputs: [good, missing, empty, picture, corrupt, later],
      steps: ["transcribe"],
      outputDir: box.outputDir,
    };

    const first = fakeExecutor();
    const summary = await runBatch({ ...plan, execute: first.execute });
    assert.deepEqual(
      [summary.ok, summary.total, summary.succeeded, summary.failed, summary.skipped, summary.pending ?? 0],
      [false, 6, 2, 4, 0, 0],
    );
    assert.equal(summary.firstFailure.file, "gone.wav");
    assert.equal(summary.firstFailure.path, missing);
    assert.equal(summary.firstFailure.reason, "missing_input");
    assert.deepEqual(await leftoverWork(box.outputDir), []);

    const items = byInput(summary);
    assert.equal(items["ok.wav"].status, "succeeded");
    assert.equal(items["ok.wav"].reason, "ok");
    assert.equal(items["later.wav"].status, "succeeded");
    assert.equal(items["later.wav"].reason, "ok");
    assert.equal(items["gone.wav"].reason, "missing_input");
    assert.equal(items["empty.wav"].reason, "empty_input");
    assert.equal(items["notes.png"].reason, "unsupported_type");
    assert.equal(items["bad.wav"].reason, "corrupt_input");
    for (const name of ["gone.wav", "empty.wav", "notes.png", "bad.wav"]) {
      assert.equal(items[name].status, "failed");
      assert.equal(items[name].outputs?.length ?? 0, 0);
      assert.equal(typeof items[name].error.step, "string");
      assert.equal(typeof items[name].elapsedMs, "number");
    }
    assert.equal(first.calls.length, 3, "missing, empty and unsupported never reach the tool");
    const saved = (await readdir(box.outputDir)).filter((name) => name.endsWith(".txt"));
    assert.equal(saved.length, 2);
    assert.doesNotMatch(JSON.stringify(summary.items), /FULL TRANSCRIPT/);

    const retry = fakeExecutor();
    const again = await runBatch({ ...plan, execute: retry.execute });
    assert.equal(again.succeeded, 2);
    assert.equal(again.skipped, 2);
    assert.equal(again.failed, 4);
    assert.equal(retry.calls.length, 1, "only the corrupt recording is retried");
  });

  it("fail-fast leaves the rest pending, then a later run continues", async (t) => {
    const box = await sandbox(t);
    const files = [];
    for (const name of ["one", "two", "three", "four"]) {
      files.push(await put(box.at(`${name}.wav`), name === "two" ? BROKEN : `sound of ${name}`));
    }
    const plan = { inputs: files, steps: ["clean-audio"], outputDir: box.outputDir };

    const first = fakeExecutor();
    const stopped = await runBatch({ ...plan, execute: first.execute, failFast: true });
    assert.deepEqual(
      [stopped.ok, stopped.total, stopped.succeeded, stopped.failed, stopped.pending],
      [false, 4, 1, 1, 2],
    );
    assert.equal(stopped.firstFailure.reason, "corrupt_input");
    const pending = stopped.items.filter((item) => item.status === "pending");
    assert.equal(pending.length, 2);
    assert.ok(pending.every((item) => item.reason === "fail_fast"));
    assert.equal(first.calls.length, 2, "nothing after the first failure is started");
    assert.deepEqual(await leftoverWork(box.outputDir), []);
    const manifest = JSON.parse(await readFile(stopped.manifestPath, "utf8"));
    assert.equal(manifest.state, "stopped");

    await writeFile(files[1], "sound of two");
    const second = fakeExecutor();
    const resumed = await runBatch({ ...plan, execute: second.execute });
    assert.deepEqual(
      [resumed.ok, resumed.succeeded, resumed.failed, resumed.skipped, resumed.pending ?? 0],
      [true, 4, 0, 1, 0],
    );
    assert.equal(second.calls.map((call) => call.source).join(","), "sound of two,sound of three,sound of four");
    assert.equal(JSON.parse(await readFile(resumed.manifestPath, "utf8")).state, "finished");
  });

  it("does not leave a half-written result when a step throws after saving bytes", async (t) => {
    const box = await sandbox(t);
    const [broken, good] = [
      await put(box.at("copying.wav"), "sound of copying"),
      await put(box.at("ready.wav"), "sound of ready"),
    ];
    const plan = { inputs: [broken, good], steps: ["clean-audio"], outputDir: box.outputDir };
    const { execute } = fakeExecutor(async ({ source, outputPath }) => {
      if (!source.includes("copying")) return undefined;
      await put(outputPath, "clean-audio<half");
      throw new Error("The disk is full.");
    });
    const summary = await runBatch({ ...plan, execute });
    assert.equal(summary.succeeded, 1);
    assert.equal(summary.failed, 1);
    assert.equal(summary.items.find((item) => item.status === "failed").reason, "step_failed");
    const outputs = (await readdir(box.outputDir)).filter((name) => !name.endsWith(".json"));
    assert.equal(outputs.length, 1);
    assert.equal(await readFile(path.join(box.outputDir, outputs[0]), "utf8"), "clean-audio<sound of ready>");
    assert.deepEqual(await leftoverWork(box.outputDir), []);
  });
});

describe("duplicate basenames and output conflicts", () => {
  it("identifies a failed duplicate by batch position without printing input folders", async (t) => {
    const box = await sandbox(t);
    const good = await put(box.at("east", "talk.wav"), "sound");
    const empty = await put(box.at("west", "talk.wav"), "");
    for (const flags of [[], ["-q"]]) {
      let stderr = "";
      const code = await runCli(["batch", good, empty, "--steps", "transcribe", "-o", box.outputDir, "--offline", ...flags], {
        runBatch: options => runBatch({ ...options, execute: fakeExecutor().execute }),
        stdout: { write() {} },
        stderr: { write(text) { stderr += text; } },
      });
      assert.equal(code, 5);
      assert.match(stderr, /^Failed: talk\.wav \(item 2\)/m);
      assert.ok(!stderr.includes(empty));
    }
  });

  it("keeps same-named files in different folders as separate results", async (t) => {
    const box = await sandbox(t);
    const monday = await put(box.at("mon", "talk.wav"), "sound of monday");
    const tuesday = await put(box.at("tue", "talk.wav"), "sound of tuesday");
    const summary = await runBatch({
      inputs: [monday, tuesday],
      steps: ["transcribe"],
      outputDir: box.outputDir,
      execute: fakeExecutor().execute,
    });
    assert.equal(summary.succeeded, 2);
    const outputs = summary.items.flatMap((item) => item.outputs.map((entry) => entry.path));
    assert.equal(new Set(outputs).size, 2);
    assert.notEqual(path.basename(outputs[0]), path.basename(outputs[1]));
    assert.equal(await readFile(outputs[0], "utf8"), "transcribe<sound of monday>");
    assert.equal(await readFile(outputs[1], "utf8"), "transcribe<sound of tuesday>");
  });

  it("fails only the file whose output is already taken, and leaves that file alone", async (t) => {
    const box = await sandbox(t);
    const monday = await put(box.at("mon", "talk.wav"), "sound of monday");
    const tuesday = await put(box.at("tue", "talk.wav"), "sound of tuesday");
    const plan = { inputs: [monday, tuesday], steps: ["clean-audio"] };
    const trial = await runBatch({ ...plan, outputDir: box.at("trial"), execute: fakeExecutor().execute });
    const mondayOut = path.basename(trial.items.find((item) => item.inputPath === monday).outputs[0].path);
    const tuesdayOut = path.basename(trial.items.find((item) => item.inputPath === tuesday).outputs[0].path);
    await put(path.join(box.outputDir, mondayOut), "my own file");

    const { execute, calls } = fakeExecutor();
    const summary = await runBatch({ ...plan, outputDir: box.outputDir, execute });
    assert.equal(summary.succeeded, 1);
    assert.equal(summary.failed, 1);
    assert.equal(summary.firstFailure.path, monday);
    assert.equal(summary.firstFailure.reason, "output_conflict");
    assert.equal(await readFile(path.join(box.outputDir, mondayOut), "utf8"), "my own file");
    assert.equal(await readFile(path.join(box.outputDir, tuesdayOut), "utf8"), "clean-audio<sound of tuesday>");
    assert.deepEqual(calls.map((call) => call.source), ["sound of tuesday"]);
  });
});

describe("receipts", () => {
  it("names succeeded, failed and skipped files with reasons, paths and timings", async (t) => {
    const box = await sandbox(t);
    const good = await put(box.at("ok.wav"), "sound of ok");
    const bad = await put(box.at("bad.wav"), BROKEN);
    const plan = { inputs: [good, bad], steps: ["clean-audio"], outputDir: box.outputDir };
    const first = await runBatch({ ...plan, execute: fakeExecutor().execute });
    const receipt = receiptFor("batch", first);
    assert.equal(receipt.tool, "batch");
    assert.equal(receipt.manifestPath, first.manifestPath);
    assert.equal(receipt.items.length, 2);
    const [ok, failed] = receipt.items;
    assert.equal(ok.status, "succeeded");
    assert.equal(ok.reason, "ok");
    assert.equal(ok.outputs[0].tool, "clean-audio");
    assert.equal(ok.outputs[0].path, first.items[0].outputs[0].path);
    assert.equal(typeof ok.elapsedMs, "number");
    assert.equal(failed.status, "failed");
    assert.equal(failed.reason, "corrupt_input");
    assert.equal(failed.error.reason, "corrupt_input");
    assert.ok(BATCH_REASONS.includes(failed.reason));
    assert.doesNotMatch(JSON.stringify(receipt), /FULL TRANSCRIPT/);

    const second = await runBatch({ ...plan, execute: fakeExecutor().execute });
    const skipped = second.items.find((item) => item.skipped);
    assert.equal(skipped.status, "succeeded");
    assert.equal(skipped.reason, "already_done");
  });
});

describe("exit codes", () => {
  it("is 0 when every file is done, 5 when some failed, 1 when none succeeded", () => {
    assert.equal(batchExitCode({ failed: 0, succeeded: 4, pending: 0 }), EXIT_CODES.OK);
    assert.equal(batchExitCode({ failed: 1, succeeded: 3, pending: 0 }), EXIT_CODES.PARTIAL);
    assert.equal(batchExitCode({ failed: 1, succeeded: 1, pending: 2 }), EXIT_CODES.PARTIAL);
    assert.equal(batchExitCode({ failed: 4, succeeded: 0, pending: 0 }), EXIT_CODES.ERROR);
    assert.equal(batchExitCode({ failed: 1, succeeded: 0, pending: 3 }), EXIT_CODES.ERROR);
    assert.equal(batchError({ total: 4, failed: 1, succeeded: 3 }).code, "batch_incomplete");
    assert.equal(batchError({ total: 4, failed: 1, succeeded: 3 }).exitCode, 5);
    assert.equal(batchError({ total: 4, failed: 4, succeeded: 0 }).code, "batch_failed");
    assert.equal(batchError({ total: 4, failed: 4, succeeded: 0 }).exitCode, 1);
  });

  it("matches the run's counts for a mixed batch", async (t) => {
    const box = await sandbox(t);
    const good = await put(box.at("ok.wav"), "sound of ok");
    const bad = await put(box.at("bad.wav"), BROKEN);
    const mixed = await runBatch({
      inputs: [good, bad], steps: ["clean-audio"], outputDir: box.outputDir, execute: fakeExecutor().execute,
    });
    assert.equal(batchExitCode(mixed), EXIT_CODES.PARTIAL);
    const none = await runBatch({
      inputs: [bad], steps: ["clean-audio"], outputDir: box.at("none"), execute: fakeExecutor().execute,
    });
    assert.equal(batchExitCode(none), EXIT_CODES.ERROR);
    const all = await runBatch({
      inputs: [good], steps: ["clean-audio"], outputDir: box.at("all"), execute: fakeExecutor().execute,
    });
    assert.equal(batchExitCode(all), EXIT_CODES.OK);
  });
});

describe("batch item receipts", () => {
  it("keeps only typed fields and drops unknown reasons and contents", () => {
    const receipt = batchItemReceipt({
      inputPath: "/in/a.wav",
      status: "failed",
      reason: "not_a_reason",
      skipped: false,
      elapsedMs: 12.8,
      text: "secret transcript",
      error: { step: "transcribe", code: "invalid_input", reason: "corrupt_input", message: "Could not read this recording.", extra: { text: "secret" } },
      outputs: [{ tool: "transcribe", path: "/out/a.txt", bytes: 12, sha256: "ab", nested: { text: "secret" } }],
    });
    assert.equal(receipt.reason, undefined);
    assert.equal(receipt.elapsedMs, 13);
    assert.ok(!("text" in receipt));
    assert.deepEqual(receipt.error, {
      step: "transcribe", code: "invalid_input", reason: "corrupt_input", message: "Could not read this recording.",
    });
    assert.deepEqual(receipt.outputs, [{ tool: "transcribe", path: "/out/a.txt", bytes: 12, sha256: "ab" }]);
    assert.doesNotMatch(JSON.stringify(receipt), /secret/);
  });
});

it("reports an error for a cancelled batch with pending only", () => {
  assert.equal(batchExitCode({ pending: 3 }), EXIT_CODES.ERROR);
});

it("drops unknown nested reasons from batch receipts", () => {
  const error = { reason: "private", code: "invalid_input" };
  const receipt = receiptFor("batch", { manifestPath: "manifest.json", firstFailure: error, items: [{ error }] });
  assert.deepEqual(receipt.firstFailure, { code: error.code });
  assert.deepEqual(receipt.items[0].error, { code: error.code });
});
