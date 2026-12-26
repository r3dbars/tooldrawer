import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { test } from "node:test";
import { planBatch } from "../src/core/batch-plan.mjs";
import { runBatch } from "../src/core/batch.mjs";

async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), "td-sidecars-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const input = join(dir, "talk.mp4");
  await writeFile(input, "talk");
  const calls = [];
  const execute = async ({ tool, outputPath }, { inputPath }) => {
    calls.push(tool);
    await writeFile(outputPath, `${tool}<${await readFile(inputPath, "utf8")}>`, { flag: "wx" });
  };
  const job = (tool, format) => ({ inputs: [input], outputDir: join(dir, "out"), steps: ["edit-video", tool], format });
  const run = async (options, skipped = 0) => {
    const result = await runBatch({ ...options, offline: true, includeOutputIndex: true, execute });
    assert.equal(result.succeeded, 1);
    assert.equal(result.skipped, skipped);
    return { ...result, outputs: JSON.parse(result.outputIndex).outputs };
  };
  return { dir, job, run, calls, execute };
}

// Recreate the older spelling without changing the verified output bytes.
async function legacyCaption({ outputs, manifestPath }, path, itemDone) {
  const saved = JSON.parse(await readFile(manifestPath, "utf8"));
  const original = outputs[1].path;
  const record = saved.checkpoints[basename(original)];
  delete saved.checkpoints[basename(original)];
  saved.checkpoints[basename(path)] = { ...record, itemDone };
  saved.items[0].outputs[1].path = path;
  if (original !== path) await rename(original, path);
  await writeFile(manifestPath, JSON.stringify(saved));
}

for (const format of ["srt", "vtt"]) {
  for (const first of ["transcribe", "identify-speakers"]) {
    const second = first === "transcribe" ? "identify-speakers" : "transcribe";
    test(`${format} plans and resumes ${first} then ${second} beside one edit`, async (t) => {
      const { job, run, calls } = await setup(t);
      const a = job(first, format), b = job(second, format);
      const [one] = await planBatch(a), [two] = await planBatch(b);
      assert.equal(one.steps[0].outputPath, two.steps[0].outputPath);
      assert.notEqual(one.steps[1].outputPath, two.steps[1].outputPath);
      for (const [options, { steps }] of [[a, one], [b, two]]) {
        const { outputs } = await run(options);
        assert.deepEqual(outputs.map(o => o.path), steps.map(s => s.outputPath));
      }
      for (const options of [a, b]) {
        const { outputs } = await run(options, 1);
        assert.equal(await readFile(outputs[1].path, "utf8"), `${options.steps[1]}<edit-video<talk>>`);
      }
      assert.deepEqual(calls, ["edit-video", first, second]);
    });
  }

  test(`resumes legacy speaker ${format} even when a transcript is requested first`, async (t) => {
    const { job, run, calls } = await setup(t);
    const speakers = job("identify-speakers", format), transcript = job("transcribe", format);
    const result = await run(speakers);
    const paired = result.outputs[0].path.replace(/\.mp4$/, `.${format}`);
    // Simulate a stop after publication but before marking the item done.
    await legacyCaption(result, paired, false);

    const plain = (await run(transcript)).outputs[1].path;
    assert.notEqual(plain, paired);
    assert.equal(await readFile(paired, "utf8"), "identify-speakers<edit-video<talk>>");
    assert.equal((await run(speakers, 1)).outputs[1].path, paired);
    assert.equal((await run(transcript, 1)).outputs[1].path, plain);
    assert.deepEqual(calls, ["edit-video", "identify-speakers", "transcribe"]);
  });

  test(`keeps the original .transcribe.${format} checkpoint when the paired name is free`, async (t) => {
    const { job, run, calls } = await setup(t);
    const transcript = job("transcribe", format);
    const result = await run(transcript);
    const original = result.outputs[0].path.replace(/\.mp4$/, `.transcribe.${format}`);
    await legacyCaption(result, original, true);
    assert.equal((await run(transcript, 1)).outputs[1].path, original);
    assert.deepEqual(calls, transcript.steps);
  });
}

test("refuses to replace an unfinished checkpoint from another tool at the planned path", async (t) => {
  const { job, run, calls, execute } = await setup(t);
  const options = job("identify-speakers", "srt");
  const { outputs, manifestPath } = await run(options);
  const saved = JSON.parse(await readFile(manifestPath, "utf8"));
  const caption = outputs[1].path;
  const record = saved.checkpoints[basename(caption)];
  record.tool = "transcribe";
  record.itemDone = false;
  await writeFile(manifestPath, JSON.stringify(saved));
  const retry = await runBatch({ ...options, offline: true, execute });
  assert.equal(retry.failed, 1);
  assert.equal(retry.firstFailure.step, "identify-speakers");
  assert.deepEqual(calls, options.steps);
  assert.deepEqual(JSON.parse(await readFile(manifestPath, "utf8")).checkpoints, saved.checkpoints);
  assert.equal(await readFile(caption, "utf8"), "identify-speakers<edit-video<talk>>");
});

test("the runner saves and resumes in the exact trailing-space folder the planner selected", async (t) => {
  const { dir, job, run } = await setup(t);
  const options = { ...job("transcribe", "srt"), outputDir: join(dir, "out ") };
  const [plan] = await planBatch(options);
  const result = await run(options);
  assert.equal(result.outputDir, options.outputDir);
  assert.deepEqual(result.outputs.map(o => o.path), plan.steps.map(s => s.outputPath));
  // Windows can normalize trailing spaces in the directory entry itself.
  if (process.platform !== "win32") assert.equal((await readdir(dir)).includes("out"), false);
  await run(options, 1);
});
