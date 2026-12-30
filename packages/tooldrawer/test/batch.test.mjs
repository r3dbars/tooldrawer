// One plan over many files: every input is accounted for, a second run picks up
// where the first stopped, and nothing a person already has is replaced.
// The executor is a stand-in, so there are no models and no network. Like the
// real tools, it refuses to write over a file that already exists.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { runBatch } from "../src/core/batch.mjs";

const BATCH_URL = new URL("../src/core/batch.mjs", import.meta.url).href;
const BROKEN = "unreadable";

async function sandbox(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "td-batch-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { dir, outputDir: path.join(dir, "results"), at: (...parts) => path.join(dir, ...parts) };
}

async function put(file, content) {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, content);
  return file;
}

async function makeClips(box, count, folder = "clips") {
  const files = [];
  for (let i = 0; i < count; i += 1) {
    const name = `clip-${String(i).padStart(3, "0")}`;
    files.push(await put(box.at(folder, `${name}.wav`), `sound of ${folder}/${name}`));
  }
  return files;
}

// Each output names the tool and the exact bytes it was given, such as
// "transcribe<clean-audio<sound of a>>", so a mixed-up file cannot pass.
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
    return { path: step.outputPath, text: `FULL TRANSCRIPT ${source} `.repeat(50) };
  };
  return { execute, calls };
}

// Every saved file by relative path, with its contents and modified time.
async function snapshot(dir) {
  const files = new Map();
  for (const entry of await readdir(dir, { recursive: true, withFileTypes: true }).catch(() => [])) {
    if (!entry.isFile()) continue;
    const file = path.join(entry.parentPath ?? entry.path, entry.name);
    files.set(path.relative(dir, file), { content: await readFile(file, "utf8"), mtimeMs: (await stat(file)).mtimeMs });
  }
  return files;
}

// Finished results of the last step, by exact contents.
const results = async (dir, tool) =>
  [...await snapshot(dir)].filter(([, { content }]) => content.startsWith(`${tool}<`) && content.endsWith(">"))
    .map(([name, file]) => ({ name, ...file }));
const contents = async (dir, tool) => (await results(dir, tool)).map((file) => file.content).sort();

function assertCounts(summary, expected) {
  const pending = summary.pending || 0;
  const actual = {
    total: summary.total, succeeded: summary.succeeded, failed: summary.failed, skipped: summary.skipped,
    ...(expected.pending != null && { pending }),
  };
  assert.deepEqual(actual, expected);
  assert.equal(actual.succeeded + actual.failed + pending, actual.total, "every input is accounted for");
  assert.ok(actual.skipped <= actual.succeeded, "skipped inputs are earlier successes");
  assert.equal(summary.ok, expected.failed === 0 && pending === 0);
}

const cancelled = (run) => assert.rejects(run, { name: "AbortError" });

it("budgets just the unfinished suffix, restoring recipe order when a new input joins", async t => {
  const box = await sandbox(t);
  const first = await put(box.at("one.txt"), "The kite is blue.");
  const second = await put(box.at("two.txt"), "The sky is clear.");
  const settings = { steps: ["speak", "clean-audio", "transcribe"], voice: "Emma", outputDir: box.outputDir, offline: true };
  const stop = fakeExecutor(call => { if (call.tool === "transcribe") throw Error("stopped"); });
  const partial = await runBatch({ ...settings, inputs: [first], execute: stop.execute });
  assert.equal(partial.failed, 1);
  const before = await snapshot(box.outputDir);
  const preview = inputs => runBatch({ ...settings, inputs, dryRun: true, execute: assert.fail });
  const resumed = await preview([first]);
  assert.deepEqual(resumed.readiness.tools.map(t => t.tool), ["transcribe"]);
  assert.deepEqual(resumed.items, [{ index: 1, reason: "would_run", nextStep: 3 }]);
  const mixed = await preview([first, second]);
  assert.deepEqual(mixed.readiness.tools.map(t => t.tool), settings.steps);
  assert.equal(mixed.readiness.tools[0].voice, "bf_emma");
  assert.deepEqual(mixed.items.map(i => i.nextStep), [3, 1]);
  assert.deepEqual(await snapshot(box.outputDir), before);
  const finish = fakeExecutor();
  await runBatch({ ...settings, inputs: [first, second], execute: finish.execute });
  assert.deepEqual(finish.calls.map(c => c.tool), ["transcribe", ...settings.steps]);
  assert.equal((await preview([first, second])).readiness.status, "no-work");
});

describe("one plan over 100 mixed files", () => {
  it("saves 99, names the unreadable one, then redoes only that one", async (t) => {
    const box = await sandbox(t);
    // A folder and separate files, several types, and names that collide.
    const expected = [];
    const add = async (file) => {
      const source = `sound of ${path.relative(box.dir, file)}`;
      expected.push(`transcribe<clean-audio<${source}>>`);
      return put(file, source);
    };
    for (let i = 0; i < 60; i += 1) await add(box.at("meetings", `day ${i}.${["wav", "mp3", "m4a"][i % 3]}`));
    const singles = [];
    for (let i = 0; i < 13; i += 1) {
      for (const file of [box.at("a", `take-${i}.wav`), box.at("b", `take-${i}.wav`), box.at("a", `take-${i}.mp4`)]) singles.push(await add(file));
    }
    const bad = await put(box.at("a", "needs-attention.wav"), BROKEN);
    const plan = { inputs: [box.at("meetings"), ...singles.slice(0, 20), bad, ...singles.slice(20)], steps: ["clean-audio", "transcribe"], outputDir: box.outputDir, format: "srt", offline: true };

    const first = fakeExecutor();
    const summary = await runBatch({ ...plan, execute: first.execute });
    assertCounts(summary, { total: 100, succeeded: 99, failed: 1, skipped: 0 });
    assert.equal(path.resolve(summary.outputDir), box.outputDir);
    assert.deepEqual(await contents(box.outputDir, "transcribe"), [...expected].sort(), "each input has its own result");
    const saved = await results(box.outputDir, "transcribe");
    for (const { name } of saved) assert.equal(path.extname(name), ".srt");
    assert.equal(first.calls.filter((call) => call.tool === "transcribe").length, 99, "a failed step stops that file");
    assert.ok(first.calls.every((call) => call.options.offline === true));

    assert.equal(summary.firstFailure.file, "needs-attention.wav");
    assert.equal(summary.firstFailure.step, "clean-audio");
    assert.equal(summary.firstFailure.path, bad, "the path tells same-named files apart");
    assert.equal(summary.firstFailure.reason, "corrupt_input");
    const { items, ...counts } = summary;
    const reply = JSON.stringify(counts);
    assert.doesNotMatch(reply, /FULL TRANSCRIPT/);
    assert.ok(reply.length < 4000, `summary is ${reply.length} characters`);
    assert.equal(items.length, 100);
    assert.doesNotMatch(JSON.stringify(items), /FULL TRANSCRIPT/);
    const failedItem = items.find((item) => item.status === "failed");
    assert.equal(failedItem.reason, "corrupt_input");
    assert.equal(typeof failedItem.elapsedMs, "number");
    const manifest = await readFile(summary.manifestPath, "utf8");
    assert.match(manifest, /needs-attention\.wav/);
    assert.match(manifest, /Could not read this recording/);

    await writeFile(bad, "sound of a fixed file");
    const second = fakeExecutor();
    const retried = await runBatch({ ...plan, execute: second.execute });
    assertCounts(retried, { total: 100, succeeded: 100, failed: 0, skipped: 99 });
    assert.deepEqual(second.calls.map((call) => call.source), ["sound of a fixed file", "clean-audio<sound of a fixed file>"]);
    const after = await snapshot(box.outputDir);
    for (const { name, content, mtimeMs } of saved) assert.deepEqual(after.get(name), { content, mtimeMs }, `${name} was left alone`);
    assert.equal((await contents(box.outputDir, "transcribe")).length, 100);

    const third = fakeExecutor();
    assertCounts(await runBatch({ ...plan, execute: third.execute }), { total: 100, succeeded: 100, failed: 0, skipped: 100 });
    assert.equal(third.calls.length, 0);
  });
});

describe("an interrupted run", () => {
  it("keeps the old partial output if cancelled after staging and before publishing", async (t) => {
    const box = await sandbox(t);
    const inputs = await makeClips(box, 1);
    const plan = { inputs, steps: ["clean-audio", "transcribe"], outputDir: box.outputDir };
    const first = fakeExecutor(({ tool }) => {
      if (tool === "transcribe") throw new Error("No transcript yet");
    });
    assert.equal((await runBatch({ ...plan, execute: first.execute })).failed, 1);
    const old = await contents(box.outputDir, "clean-audio");
    assert.equal(old.length, 1);
    await put(inputs[0], "new recording");
    const stop = new AbortController();
    const execute = async (step, options) => {
      const staged = await fakeExecutor().execute(step, options);
      stop.abort();
      return staged;
    };
    await cancelled(runBatch({ ...plan, signal: stop.signal, execute }));
    assert.deepEqual(await contents(box.outputDir, "clean-audio"), old);
    assert.equal((await runBatch({ ...plan, execute: fakeExecutor().execute })).succeeded, 1);
    assert.notDeepEqual(await contents(box.outputDir, "clean-audio"), old);
  });

  it("stops starting work on cancel and continues without repeating a finished file", async (t) => {
    const box = await sandbox(t);
    const plan = { inputs: await makeClips(box, 100), steps: ["clean-audio"], outputDir: box.outputDir };
    const controller = new AbortController();
    let startedAtCancel;
    const first = fakeExecutor(async (call, count) => {
      if (count !== 40) return;
      startedAtCancel = first.calls.length;
      controller.abort();
      call.options.signal.throwIfAborted();
    });
    await cancelled(runBatch({ ...plan, signal: controller.signal, execute: first.execute }));
    assert.equal(first.calls.length, startedAtCancel, "nothing starts after the cancel");
    const done = first.calls.filter((call) => call.finished).map((call) => call.source);
    assert.equal(done.length, 39);

    const second = fakeExecutor();
    const summary = await runBatch({ ...plan, execute: second.execute });
    assertCounts(summary, { total: 100, succeeded: 100, failed: 0, skipped: done.length });
    const again = second.calls.map((call) => call.source).filter((source) => done.includes(source));
    assert.deepEqual(again, [], "finished files are not processed twice");
    assert.equal((await contents(box.outputDir, "clean-audio")).length, 100);
  });

  it("does nothing when it is already cancelled", async (t) => {
    const box = await sandbox(t);
    const { execute, calls } = fakeExecutor();
    await cancelled(runBatch({ inputs: await makeClips(box, 3), steps: ["clean-audio"], outputDir: box.outputDir, signal: AbortSignal.abort(), execute }));
    assert.equal(calls.length, 0);
  });

  it("continues after the process is killed between the steps of a file", { skip: process.platform === "win32" && "needs POSIX SIGKILL between batch steps" }, async (t) => {
    const box = await sandbox(t);
    const plan = { inputs: await makeClips(box, 12), steps: ["clean-audio", "transcribe"], outputDir: box.outputDir, format: "text" };
    // Dies on the eighth transcript, with half of it written: no cleanup runs.
    const script = await put(box.at("killed.mjs"), `
      import { mkdir, readFile, writeFile } from "node:fs/promises";
      import { dirname } from "node:path";
      import { runBatch } from ${JSON.stringify(BATCH_URL)};
      let transcripts = 0;
      await runBatch({ ...${JSON.stringify(plan)}, execute: async (step, { inputPath }) => {
        const source = await readFile(inputPath, "utf8");
        const tool = source.startsWith("clean-audio<") ? "transcribe" : "clean-audio";
        await mkdir(dirname(step.outputPath), { recursive: true });
        if (tool === "transcribe" && ++transcripts === 8) {
          await writeFile(step.outputPath, "transcribe<half a tran", { flag: "wx" });
          process.kill(process.pid, "SIGKILL");
          await new Promise(() => setInterval(() => {}, 1000));
        }
        await writeFile(step.outputPath, tool + "<" + source + ">", { flag: "wx" });
        return { path: step.outputPath };
      } });
    `);
    const child = spawn(process.execPath, [script], { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    const [, signal] = await once(child, "close");
    assert.equal(signal, "SIGKILL", stderr);

    const { execute, calls } = fakeExecutor();
    const summary = await runBatch({ ...plan, execute });
    assertCounts(summary, { total: 12, succeeded: 12, failed: 0, skipped: 7 });
    assert.equal(calls.filter((call) => call.tool === "transcribe").length, 5);
    const expected = plan.inputs.map((file) => `transcribe<clean-audio<sound of clips/${path.basename(file, ".wav")}>>`);
    assert.deepEqual(await contents(box.outputDir, "transcribe"), expected.sort(), "the half-written transcript is not a result");
  });
});

describe("what counts as done", () => {
  it("distinguishes files left out of the folder scan from verified successes", async t => {
    const box = await sandbox(t);
    await makeClips(box, 1);
    await put(box.at("clips", "notes.pdf"), "unsupported");
    await mkdir(box.at("clips", "nested"));
    const plan = { inputs: [box.at("clips")], steps: ["transcribe"], outputDir: box.outputDir };
    const summary = await runBatch({ ...plan, execute: fakeExecutor().execute });
    assert.equal(summary.succeeded, 1);
    assert.deepEqual(summary.omitted, { files: 1, folders: 1 });
  });

  it("fails a file whose step saved nothing or broke halfway, and retries it cleanly", async (t) => {
    const box = await sandbox(t);
    const [silent, broken, good] = await makeClips(box, 3);
    const plan = { inputs: [silent, broken, good], steps: ["clean-audio"], outputDir: box.outputDir };
    const { execute } = fakeExecutor(async ({ source, outputPath }) => {
      if (source.endsWith("000")) return "handled"; // Says it worked. Saved nothing.
      if (!source.endsWith("001")) return undefined;
      await put(outputPath, "clean-audio<half");
      throw new Error("The disk is full.");
    });
    assertCounts(await runBatch({ ...plan, execute }), { total: 3, succeeded: 1, failed: 2, skipped: 0 });

    const retry = fakeExecutor();
    assertCounts(await runBatch({ ...plan, execute: retry.execute }), { total: 3, succeeded: 3, failed: 0, skipped: 1 });
    assert.equal(retry.calls.length, 2);
    assert.equal((await contents(box.outputDir, "clean-audio")).length, 3);
  });

  it("makes a deleted result again", async (t) => {
    const box = await sandbox(t);
    const plan = { inputs: await makeClips(box, 3), steps: ["clean-audio"], outputDir: box.outputDir };
    await runBatch({ ...plan, execute: fakeExecutor().execute });
    const [lost] = await results(box.outputDir, "clean-audio");
    await rm(path.join(box.outputDir, lost.name));

    const { execute, calls } = fakeExecutor();
    assertCounts(await runBatch({ ...plan, execute }), { total: 3, succeeded: 3, failed: 0, skipped: 2 });
    assert.deepEqual(calls.map((call) => `clean-audio<${call.source}>`), [lost.content]);
    assert.equal((await contents(box.outputDir, "clean-audio")).length, 3);
  });

  it("never passes off an old result as the answer to a changed file or plan", async (t) => {
    const box = await sandbox(t);
    const inputs = await makeClips(box, 2);
    const plan = { inputs, steps: ["transcribe"], outputDir: box.outputDir, format: "text" };
    await runBatch({ ...plan, execute: fakeExecutor().execute });
    const old = await results(box.outputDir, "transcribe");
    const oldFilesAreKept = async () => {
      const now = await snapshot(box.outputDir);
      for (const { name, content, mtimeMs } of old) assert.deepEqual(now.get(name), { content, mtimeMs }, `${name} was replaced`);
    };

    // Another format or recipe is new work, saved beside the old results.
    for (const changed of [{ ...plan, format: "srt" }, { ...plan, steps: ["clean-audio", "transcribe"] }]) {
      assertCounts(await runBatch({ ...changed, execute: fakeExecutor().execute }), { total: 2, succeeded: 2, failed: 0, skipped: 0 });
      await oldFilesAreKept();
    }
    assert.equal((await results(box.outputDir, "transcribe")).length, 6);

    // A different recording under the same name needs a person to look.
    await writeFile(inputs[0], "a different recording under the same name");
    const { execute, calls } = fakeExecutor();
    const summary = await runBatch({ ...plan, execute });
    assertCounts(summary, { total: 2, succeeded: 1, failed: 1, skipped: 1 });
    assert.equal(calls.length, 0);
    assert.match(await readFile(summary.manifestPath, "utf8"), /The input changed after this result was saved/);
    await oldFilesAreKept();
  });

  it("checks the original input before rebuilding a missing step under a finished result", async (t) => {
    const box = await sandbox(t);
    const inputs = await Promise.all(["a", "b"].map(folder => put(box.at(folder, "take.wav"), folder)));
    const plan = { inputs, steps: ["clean-audio", "transcribe"], outputDir: box.outputDir };
    // A change to metadata can leave the cleaned audio byte-for-byte identical.
    const cleaner = () => fakeExecutor(async ({ tool, outputPath }) => {
      if (tool !== "clean-audio") return;
      await writeFile(outputPath, "same audio", { flag: "wx" });
      return "handled";
    });
    const { manifestPath } = await runBatch({ ...plan, execute: cleaner().execute });
    const { items, checkpoints } = JSON.parse(await readFile(manifestPath, "utf8"));
    const [audio, transcript] = items[0].outputs;
    await rm(audio.path);
    await writeFile(inputs[0], "changed");
    const before = await snapshot(box.outputDir);
    const retry = cleaner();
    const result = await runBatch({ ...plan, execute: retry.execute, includeOutputIndex: true });
    assertCounts(result, { total: 2, succeeded: 1, failed: 1, skipped: 1 });
    assert.equal(result.firstFailure.path, inputs[0]);
    assert.equal(retry.calls.length, 0);
    assert.deepEqual(JSON.parse(result.outputIndex).outputs, items[1].outputs);
    assert.deepEqual(JSON.parse(await readFile(manifestPath, "utf8")).checkpoints, checkpoints);
    const after = await snapshot(box.outputDir);
    assert.equal(after.has(path.basename(audio.path)), false);
    const name = path.basename(transcript.path);
    assert.deepEqual(after.get(name), before.get(name));

    // Adding a step must not let the same stale transcript through either.
    const extended = await runBatch({ ...plan, inputs: [inputs[0]], steps: [...plan.steps, "speak"], execute: retry.execute });
    assert.equal(extended.failed, 1);
    assert.equal(retry.calls.length, 0);
  });

  for (const steps of [["edit-video", "clean-audio", "transcribe"], ["transcribe", "speak", "transcribe"]]) {
    it(`retries only captions after discarding the ${steps[0]} result`, async (t) => {
      const box = await sandbox(t);
      const plan = { inputs: [await put(box.at("talk.mp4"), "talk")], outputDir: box.outputDir, steps, format: "srt" };
      const first = fakeExecutor();
      const { manifestPath } = await runBatch({ ...plan, execute: first.execute });
      const [discarded, audio, captions] = JSON.parse(await readFile(manifestPath, "utf8")).items[0].outputs;
      if (steps[1] === "speak") assert.equal(first.calls[2].options.script.path, discarded.path);
      await rm(discarded.path);
      await rm(captions.path);
      const retry = fakeExecutor();
      const result = await runBatch({ ...plan, execute: retry.execute, includeOutputIndex: true });
      assertCounts(result, { total: 1, succeeded: 1, failed: 0, skipped: 0 });
      assert.deepEqual(retry.calls.map(call => call.tool), ["transcribe"]);
      assert.equal(retry.calls[0].options.script, undefined);
      assert.deepEqual(JSON.parse(result.outputIndex).outputs, [audio, captions]);
    });
  }

  for (const legacy of [false, true]) {
    it(`keeps an interrupted final export on a longer retry with ${legacy ? "an old" : "a current"} manifest`, async (t) => {
      const box = await sandbox(t);
      const source = await put(box.at("Café 🎤.wav"), "first");
      const plan = { inputs: [source], steps: ["clean-audio"], outputDir: box.outputDir };
      const first = await runBatch({ ...plan, execute: fakeExecutor().execute });
      const saved = JSON.parse(await readFile(first.manifestPath, "utf8"));
      const [record] = Object.values(saved.checkpoints);
      const target = saved.items[0].outputs[0].path;
      // The final file is visible. The process died before marking it done.
      assert.equal(record.lastStep, true);
      if (legacy) delete record.lastStep;
      record.itemDone = false;
      saved.state = "running";
      saved.items = [{ inputPath: source, status: "pending", startedAt: saved.startedAt, outputs: [] }];
      await writeFile(first.manifestPath, JSON.stringify(saved));
      await put(source, "second");
      const retry = fakeExecutor();
      const longer = { ...plan, steps: ["clean-audio", "clean-audio"], execute: retry.execute };
      for (const steps of [longer.steps, plan.steps]) {
        const result = await runBatch({ ...longer, steps });
        assert.equal(result.items[0].reason, "input_changed");
        assert.equal(await readFile(target, "utf8"), "clean-audio<first>");
        assert.equal(retry.calls.length, 0);
      }
      await put(source, "first");
      assert.equal((await runBatch(longer)).succeeded, 1);
      assert.deepEqual(retry.calls.map(call => call.source), ["clean-audio<first>"]);
    });
  }

  it("recovers when interrupted between recording a replacement and publishing it", async (t) => {
    const box = await sandbox(t);
    const inputs = await makeClips(box, 1);
    const plan = { inputs, steps: ["clean-audio", "transcribe"], outputDir: box.outputDir };
    const fail = fakeExecutor(async ({ tool }) => {
      if (tool === "transcribe") throw new Error("unavailable");
    });
    const first = await runBatch({ ...plan, execute: fail.execute });
    assert.equal(first.failed, 1);
    const manifest = JSON.parse(await readFile(first.manifestPath, "utf8"));
    const [record] = Object.values(manifest.checkpoints);
    record.replaces = record.output.sha256;
    record.output = { sha256: "0".repeat(64), bytes: 7 };
    await writeFile(first.manifestPath, JSON.stringify(manifest));
    const { execute, calls } = fakeExecutor();
    const resumed = await runBatch({ ...plan, execute });
    assert.equal(resumed.succeeded, 1);
    assert.deepEqual(calls.map(c => c.tool), plan.steps);
  });

  it("keeps a finished result when its large in-between file is deleted", async (t) => {
    const box = await sandbox(t);
    const plan = { inputs: [await put(box.at("talk.mp4"), "sound of a talk")], steps: ["edit-video", "transcribe"], outputDir: box.outputDir, format: "srt" };
    // Encoding the same video twice does not give the same bytes.
    let encodes = 0;
    const encoder = () => fakeExecutor(async ({ tool, source, outputPath }) => {
      if (tool !== "edit-video") return undefined;
      await writeFile(outputPath, `edit-video<${source} encode ${encodes += 1}>`, { flag: "wx" });
      return "handled";
    });
    await runBatch({ ...plan, execute: encoder().execute });
    const [subtitles] = await results(box.outputDir, "transcribe");
    const [video] = await results(box.outputDir, "edit-video");
    await rm(path.join(box.outputDir, video.name));

    const summary = await runBatch({ ...plan, execute: encoder().execute });
    assert.equal(summary.failed, 0, await readFile(summary.manifestPath, "utf8"));
    // If the video was made again, the subtitles have to match the new one.
    const [now] = await results(box.outputDir, "transcribe");
    const [remade] = await results(box.outputDir, "edit-video");
    assert.equal(now.content, remade ? `transcribe<${remade.content}>` : subtitles.content);
  });
});

describe("files that are already there", () => {
  it("never replaces a file the batch did not make", async (t) => {
    const box = await sandbox(t);
    const plan = { inputs: await makeClips(box, 3), steps: ["clean-audio"] };
    // A trial run shows which names a batch picks.
    await runBatch({ ...plan, outputDir: box.at("trial"), execute: fakeExecutor().execute });
    const names = (await results(box.at("trial"), "clean-audio")).map((file) => file.name);
    assert.equal(names.length, 3);
    for (const name of names) await put(path.join(box.outputDir, name), "my own file");

    const { execute, calls } = fakeExecutor();
    assertCounts(await runBatch({ ...plan, outputDir: box.outputDir, execute }), { total: 3, succeeded: 0, failed: 3, skipped: 0 });
    assert.equal(calls.length, 0, "no slow work for a result that cannot be saved");
    const now = await snapshot(box.outputDir);
    for (const name of names) assert.equal(now.get(name).content, "my own file");
  });

  it("keeps a result someone edited after the run", async (t) => {
    const box = await sandbox(t);
    const plan = { inputs: await makeClips(box, 2), steps: ["transcribe"], outputDir: box.outputDir, format: "text" };
    await runBatch({ ...plan, execute: fakeExecutor().execute });
    const [edited] = await results(box.outputDir, "transcribe");
    await writeFile(path.join(box.outputDir, edited.name), "Names corrected by hand.");
    assertCounts(await runBatch({ ...plan, execute: fakeExecutor().execute }), { total: 2, succeeded: 1, failed: 1, skipped: 1 });
    assert.equal(await readFile(path.join(box.outputDir, edited.name), "utf8"), "Names corrected by hand.");
  });

  it("keeps every result when the manifest is damaged", async (t) => {
    const box = await sandbox(t);
    const plan = { inputs: await makeClips(box, 4), steps: ["clean-audio"], outputDir: box.outputDir };
    const { manifestPath } = await runBatch({ ...plan, execute: fakeExecutor().execute });
    const before = await results(box.outputDir, "clean-audio");
    const manifest = await readFile(manifestPath, "utf8");
    await writeFile(manifestPath, manifest.slice(0, Math.floor(manifest.length / 2)));

    await assert.rejects(runBatch({ ...plan, execute: fakeExecutor().execute }), { code: "invalid_input" });
    const now = await snapshot(box.outputDir);
    for (const { name, content, mtimeMs } of before) assert.deepEqual(now.get(name), { content, mtimeMs });
  });

  it("refuses a second batch in the same folder while one is running", async (t) => {
    const box = await sandbox(t);
    const plan = { inputs: await makeClips(box, 2), steps: ["clean-audio"], outputDir: box.outputDir };
    const intruder = fakeExecutor();
    const { execute, calls } = fakeExecutor(async (call, count) => {
      if (count === 1) await assert.rejects(runBatch({ ...plan, execute: intruder.execute }), /already running/);
    });
    assertCounts(await runBatch({ ...plan, execute }), { total: 2, succeeded: 2, failed: 0, skipped: 0 });
    assert.deepEqual([calls.length, intruder.calls.length], [2, 0]);
  });

  it("recovers from a 0-byte or truncated lock file left by an interrupted process", { timeout: 3000 }, async (t) => {
    const box = await sandbox(t);
    const plan = { inputs: await makeClips(box, 2), steps: ["clean-audio"], outputDir: box.outputDir };
    await mkdir(box.outputDir, { recursive: true });
    await writeFile(path.join(box.outputDir, ".tooldrawer-batch.lock"), "");
    const first = fakeExecutor();
    assertCounts(await runBatch({ ...plan, execute: first.execute }), { total: 2, succeeded: 2, failed: 0, skipped: 0 });

    await writeFile(path.join(box.outputDir, ".tooldrawer-batch.lock"), '{"token":');
    const future = new Date(Date.now() + 5000);
    await utimes(path.join(box.outputDir, ".tooldrawer-batch.lock"), future, future);
    const second = fakeExecutor();
    assertCounts(await runBatch({ ...plan, execute: second.execute }), { total: 2, succeeded: 2, failed: 0, skipped: 2 });
    assert.equal(second.calls.length, 0);
  });

  it("does not feed results back in when they are saved inside the input folder", async (t) => {
    const box = await sandbox(t);
    await makeClips(box, 5);
    const folder = box.at("clips");
    const originals = await snapshot(folder);
    const plan = { inputs: [folder], steps: ["clean-audio"], outputDir: path.join(folder, "cleaned") };
    await runBatch({ ...plan, execute: fakeExecutor().execute });

    const { execute, calls } = fakeExecutor();
    assertCounts(await runBatch({ ...plan, execute }), { total: 5, succeeded: 5, failed: 0, skipped: 5 });
    assert.equal(calls.length, 0);
    const now = await snapshot(folder);
    for (const [name, file] of originals) assert.deepEqual(now.get(name), file, `${name} is an original`);
  });
  it("persists summary facts for find-moments, identify-speakers and remove-music in the manifest", async (t) => {
    const box = await sandbox(t);
    const clip = box.at("clips/episode.mp4");
    await put(clip, "video");
    const execute = async (step) => {
      await put(step.outputPath, step.tool);
      if (step.tool === "remove-music") return { tool: step.tool, path: step.outputPath, durationSec: 12, musicRemovedDb: 15.3, lowVoiceWarning: false };
      if (step.tool === "identify-speakers") return { tool: step.tool, path: step.outputPath, durationSec: 12, speakerCount: 2, turnCount: 8 };
      return { tool: step.tool, path: step.outputPath, matchCount: 3 };
    };
    const res = await runBatch({ inputs: [clip], steps: ["remove-music", "identify-speakers"], outputDir: box.outputDir, format: "srt", execute });
    assertCounts(res, { total: 1, succeeded: 1, failed: 0, skipped: 0 });
    const manifest = JSON.parse(await readFile(res.manifestPath, "utf8"));
    const [rmOut, isOut] = manifest.items[0].outputs;
    assert.deepEqual(rmOut.facts, { durationSec: 12, musicRemovedDb: 15.3, lowVoiceWarning: false });
    assert.deepEqual(isOut.facts, { durationSec: 12, speakerCount: 2, turnCount: 8 });

    const out2 = box.at("moments-out");
    const res2 = await runBatch({ inputs: [clip], steps: ["find-moments"], outputDir: out2, execute });
    const manifest2 = JSON.parse(await readFile(res2.manifestPath, "utf8"));
    assert.deepEqual(manifest2.items[0].outputs[0].facts, { matchCount: 3 });
  });
});

describe("a plan that cannot work", () => {
  for (const [name, change] of [
    ["an unknown step", { steps: ["compose-music"] }],
    ["no steps", { steps: [] }],
    ["no inputs", { inputs: [] }],
    ["steps that do not fit together", { steps: ["transcribe", "upscale"] }],
  ]) {
    it(`${name} is refused before any file is processed`, async (t) => {
      const box = await sandbox(t);
      const { execute, calls } = fakeExecutor();
      await assert.rejects(runBatch({ inputs: await makeClips(box, 2), steps: ["transcribe"], outputDir: box.outputDir, execute, ...change }), { code: "invalid_input" });
      assert.equal(calls.length, 0);
    });
  }
});

for (const linked of [false, true]) {
  it("rejects a queued input " + (linked ? "redirected" : "replaced") + " before its turn", { skip: linked && process.platform === "win32" }, async t => {
    const box = await sandbox(t);
    const inputs = await makeClips(box, 2);
    const other = await put(box.at("new.wav"), "replacement");
    if (linked) {
      await symlink(inputs[1], box.at("alias.wav"));
      inputs[1] = box.at("alias.wav");
    }
    const plan = { inputs, steps: ["clean-audio"], outputDir: box.outputDir };
    const first = fakeExecutor(async (_, n) => {
      if (n !== 1) return;
      await rm(inputs[1]);
      if (linked) await symlink(other, inputs[1]);
      else await put(inputs[1], "replacement");
    });
    const result = await runBatch({ ...plan, execute: first.execute });
    assert.equal(result.items[1].reason, "input_changed");
    assert.equal(first.calls.length, 1);
    const retry = fakeExecutor();
    const done = await runBatch({ ...plan, execute: retry.execute });
    assert.equal(done.skipped, 1);
    assert.deepEqual(retry.calls.map(c => c.source), ["replacement"]);
    assert.equal(await readFile(done.items[1].outputs[0].path, "utf8"), "clean-audio<replacement>");
  });
}

it("accepts empty silent speaker text only with explicit zero counts and preserves the warning", async t => {
  const box = await sandbox(t);
  const inputs = await makeClips(box, 1);
  for (const [format, speakerCount, turnCount, valid] of [
    ["txt", 0, 0, true], ["srt", 0, 0, true], ["vtt", 0, 0], ["json", 0, 0], ["txt", 1, 0], ["srt", 0, undefined],
  ]) {
    const plan = { inputs, steps: ["identify-speakers"], format, outputDir: box.at(format + speakerCount + turnCount) };
    const result = await runBatch({ ...plan, execute: async step => {
      await put(step.outputPath, "");
      return { speakerCount, turnCount };
    } });
    if (!valid) {
      assert.equal(result.items[0].reason, "incomplete_output");
      continue;
    }
    assert.equal(result.succeeded, 1);
    assert.equal(await readFile(result.items[0].outputs[0].path, "utf8"), "");
    assert.match(result.warning, /No speech/);
    const retry = await runBatch({ ...plan, execute: () => assert.fail("already saved") });
    assert.equal(retry.skipped, 1);
    assert.equal(retry.warning, result.warning);
  }
});
