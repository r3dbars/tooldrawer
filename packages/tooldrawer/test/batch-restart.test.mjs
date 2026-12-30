import assert from "node:assert/strict";
import disk from "node:fs";
import fs, { chmod, mkdir, mkdtemp, readFile, readdir, readlink, rename, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { test } from "node:test";
import timers from "node:timers/promises";
import { planBatch } from "../src/core/batch-plan.mjs";
import { MANIFEST_NAME, runBatch } from "../src/core/batch.mjs";

// A preview explains the same refusal without naming a file.
const refusal = (path, dryRun) => dryRun
  ? err => err.code === "invalid_input" && /in the way/.test(err.message) && !JSON.stringify([err.message, err.hint, err.details]).includes(path)
  : { details: { reason: "output_conflict", path } };

async function job(t, steps = ["clean-audio"]) {
  const dir = await mkdtemp(join(tmpdir(), "td-restart-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const source = join(dir, "take.wav"), outputDir = join(dir, "out");
  await mkdir(outputDir);
  await writeFile(source, "one");
  const execute = async ({ outputPath }, { inputPath }) => {
    await writeFile(outputPath, await readFile(inputPath), { flag: "wx" });
  };
  const run = options => runBatch({ inputs: [source], steps, outputDir, offline: true, execute, ...options });
  const preview = () => run({ dryRun: true });
  // A preview never returns paths, so ask the planner where the first result goes.
  const planned = async () => (await planBatch({ inputs: [source], steps, outputDir }))[0].steps[0].outputPath;
  return { source, outputDir, manifest: join(outputDir, MANIFEST_NAME), execute, run, preview, planned };
}

test("a partial transcript warning survives batch resume without suggesting a voiceover issue", async t => {
  const { run, execute } = await job(t, ["transcribe"]);
  const warning = "Transcript may be incomplete. Check the recording for missing words.";
  const first = await run({ execute: async (...args) => {
    await execute(...args);
    return { warning };
  } });
  const resumed = await run();
  assert.equal(resumed.skipped, 1);
  for (const result of [first, resumed]) {
    assert.equal(result.items[0].outputs[0].warning, warning);
    assert.match(result.warning, /transcript/i);
    assert.doesNotMatch(result.warning, /voiceover/i);
  }
});

// Only fail publication of a finished result. Staging and the lock still use the real disk.
async function failLink(target, code, run) {
  const link = fs.link;
  fs.link = async (from, to) => {
    if (to === target) throw Object.assign(new Error(code), { code });
    return link(from, to);
  };
  syncBuiltinESMExports();
  try { return await run(); } finally {
    fs.link = link;
    syncBuiltinESMExports();
  }
}

for (const code of ["ENOSPC", "EACCES", "EIO"]) {
  test(`${code} saving a batch result cannot fall through to rename`, async t => {
    const { outputDir, manifest, run, preview, planned } = await job(t);
    const target = await planned();
    const failed = await failLink(target, code, run);
    assert.equal(failed.firstFailure?.code, code);
    assert.match(failed.items[0].error.hint, /run the same batch again/);
    assert.equal(failed.succeeded, 0);
    assert.deepEqual(await readdir(outputDir), [MANIFEST_NAME]);
    assert.deepEqual(JSON.parse(await readFile(manifest, "utf8")).checkpoints, {});
    assert.equal((await preview()).wouldRun, 1);
    assert.equal((await run()).succeeded, 1);
    assert.equal(await readFile(target, "utf8"), "one");
    assert.equal((await run()).skipped, 1);
  });
}

test("a drive without hard links still saves a new result exclusively", async t => {
  const { planned, run } = await job(t);
  const path = await planned();
  const saved = await failLink(path, "ENOTSUP", run);
  assert.equal(saved.succeeded, 1);
  assert.equal(await readFile(path, "utf8"), "one");
  assert.equal((await run()).skipped, 1);
});

test("a full disk during checkpoint save keeps the last manifest and publishes no unrecorded results", async t => {
  const { manifest, source, outputDir, run } = await job(t);
  const second = source + ".wav";
  await writeFile(second, "two");
  const start = () => run({ inputs: [source, second] });
  const move = fs.rename;
  let injected = false;
  fs.rename = async (from, to) => {
    if (to === manifest && Object.keys(JSON.parse(await readFile(from, "utf8")).checkpoints).length === 2) {
      injected = true;
      throw Object.assign(new Error("Disk full"), { code: "ENOSPC" });
    }
    return move(from, to);
  };
  syncBuiltinESMExports();
  try {
    await assert.rejects(start(), { code: "ENOSPC", hint: /Free up space/ });
  } finally {
    fs.rename = move;
    syncBuiltinESMExports();
  }
  assert.ok(injected);
  const saved = JSON.parse(await readFile(manifest, "utf8"));
  assert.equal(saved.summary.succeeded, 1);
  assert.equal(Object.keys(saved.checkpoints).length, 1);
  assert.equal((await readdir(outputDir)).length, 2);
  const result = await start();
  assert.deepEqual([result.skipped, result.succeeded], [1, 2]);
});

test("a different regular file at the manifest path is kept during a save", async t => {
  const { source, manifest, execute, run } = await job(t);
  const old = source + ".previous";
  await assert.rejects(run({ execute: async (...args) => {
    await rename(manifest, old);
    await writeFile(manifest, "keep this file", { flag: "wx" });
    await execute(...args);
  } }), { details: { reason: "output_conflict", path: manifest } });
  assert.equal(await readFile(manifest, "utf8"), "keep this file");
  await rm(manifest);
  await rename(old, manifest);
  assert.equal((await run()).succeeded, 1);
});

for (const dryRun of [false, true]) test("cancelling lock recovery preserves the old batch (preview=" + dryRun + ")", async t => {
  const { run, outputDir, manifest } = await job(t);
  await run();
  const saved = await readFile(manifest);
  const lock = join(outputDir, ".tooldrawer-batch.lock");
  const owner = dryRun ? "" : JSON.stringify({ token: "previous", pid: 1, host: "elsewhere.example.com" });
  await writeFile(lock, owner);
  // Keep the partial lock inside its grace period even on a slow machine.
  await utimes(lock, 0, dryRun ? new Date(Date.now() + 60_000) : 0);
  const stop = new AbortController();
  const delay = timers.setTimeout;
  let elapsed = false;
  // Cancel during heartbeat or truncated-lock recovery. Compress an ignored wait.
  const mock = t.mock.method(timers, "setTimeout", async (ms, value, options) => {
    const waiting = delay(10, value, options);
    stop.abort();
    await waiting;
    elapsed = true;
  });
  syncBuiltinESMExports();
  try {
    await assert.rejects(run({ dryRun, signal: stop.signal }), { name: "AbortError" });
    assert.equal(elapsed, false);
    assert.equal(await readFile(lock, "utf8"), owner);
    assert.deepEqual(await readFile(manifest), saved);
  } finally {
    mock.mock.restore();
    syncBuiltinESMExports();
  }
});

test("refuses a linked lock without reading, moving or deleting it", async t => {
  const { source, outputDir, preview, run } = await job(t);
  const lock = join(outputDir, ".tooldrawer-batch.lock");
  await symlink(source, lock, "file");
  for (const start of [preview, run]) {
    await assert.rejects(start(), refusal(lock, start === preview));
    assert.equal(await readlink(lock), source);
    assert.deepEqual(await readdir(outputDir), [basename(lock)]);
  }
  assert.equal(await readFile(source, "utf8"), "one");
});

test("preview does not promise work in a busy output folder", async t => {
  const { execute, run, preview } = await job(t);
  let refusal;
  const first = await run({ execute: async (...args) => {
    refusal = await preview().catch(err => err);
    await execute(...args);
  } });
  assert.equal(first.succeeded, 1);
  assert.match(refusal.message, /already running/);
  assert.equal((await preview()).skipped, 1);
});

for (const changeAt of [1, 2]) {
  test(`a same-size source edit with restored mtime during step ${changeAt} stops publication`, async t => {
    const { source, execute, outputDir, run } = await job(t, ["clean-audio", "transcribe"]);
    const stamp = 1_700_000_000;
    await utimes(source, stamp, stamp);
    let step = 0;
    const changed = await run({ execute: async (...args) => {
      await execute(...args);
      if (++step === changeAt) {
        await writeFile(source, "two");
        await utimes(source, stamp, stamp);
      }
    } });
    assert.equal(changed.firstFailure?.reason, "input_changed");
    assert.equal((await readdir(outputDir)).length, changeAt);
    const retry = await run();
    assert.equal(retry.succeeded, 1);
    for (const { path } of retry.items[0].outputs) assert.equal(await readFile(path, "utf8"), "two");
  });
}

for (const editAt of ["hash", "replace", "in-place"]) test(`resume preserves an edited transcript (${editAt})`, async t => {
  const { source, run, execute } = await job(t, ["transcribe", "speak"]);
  const partial = await run({ execute: async (step, options) => {
    if (step.tool === "speak") throw new Error("Stopped before narration");
    await execute(step, options);
  } });
  assert.equal(partial.firstFailure.step, "speak");
  const [{ path: transcript }] = partial.items[0].outputs;
  await writeFile(source, "two");
  const edit = source + ".txt";
  await writeFile(edit, "six");

  const stamp = 1_700_000_000;
  for (const path of [edit, transcript]) await utimes(path, stamp, stamp);
  const read = disk.createReadStream, move = fs.rename;
  let staged = false;
  if (editAt === "hash") disk.createReadStream = (path, options) => {
    const stream = read(path, options);
    if (staged && path === transcript) stream.once("end", () => disk.renameSync(edit, transcript));
    return stream;
  };
  else fs.rename = async (from, to) => {
    if (staged && (from === transcript || to === transcript)) {
      staged = false;
      if (editAt === "replace") await move(edit, transcript);
      else {
        await writeFile(transcript, "six");
        await utimes(transcript, stamp, stamp);
      }
    }
    return move(from, to);
  };
  syncBuiltinESMExports();
  try {
    const retry = await run({ execute: async (...args) => {
      await execute(...args);
      staged = true;
    } });
    assert.equal(retry.firstFailure?.reason, "output_conflict");
    assert.equal(retry.firstFailure.step, "transcribe");
    assert.deepEqual(retry.items[0].outputs, []);
  } finally {
    fs.rename = move;
    disk.createReadStream = read;
    syncBuiltinESMExports();
  }
  assert.equal(await readFile(transcript, "utf8"), "six");
  assert.equal((await run()).firstFailure?.reason, "output_conflict");
});

test("a finished chain needs no work after its intermediate file is discarded", async t => {
  const { run, preview } = await job(t, ["clean-audio", "transcribe"]);
  const [discarded, kept] = (await run()).items[0].outputs;
  await rm(discarded.path);
  const plan = await preview();
  assert.equal(plan.skipped, 1);
  assert.deepEqual(plan.items, [{ index: 1, reason: "already_done" }]);
  assert.deepEqual((await run()).items[0].outputs.map(file => file.path), [kept.path]);
});

test("a restart keeps a published final result even if the process died before marking it done", async t => {
  const { source, manifest, run, preview } = await job(t, ["clean-audio", "transcribe"]);
  const { items } = await run();
  const interrupted = JSON.parse(await readFile(manifest, "utf8"));
  interrupted.state = "running";
  for (const checkpoint of Object.values(interrupted.checkpoints)) checkpoint.itemDone = false;
  await writeFile(manifest, JSON.stringify(interrupted));
  await writeFile(source, "two");
  assert.equal((await preview()).items[0].reason, "input_changed");
  assert.equal((await run()).firstFailure?.reason, "input_changed");
  for (const { path } of items[0].outputs) assert.equal(await readFile(path, "utf8"), "one");
  await writeFile(source, "one");
  assert.equal((await run()).skipped, 1);
});

test("adding a step after a failed final checkpoint cannot replace the earlier result", async t => {
  const { source, manifest, run, planned } = await job(t);
  const target = await planned();
  const move = fs.rename;
  fs.rename = async (from, to) => {
    if (to === manifest && JSON.parse(await readFile(from, "utf8")).summary.succeeded) {
      throw Object.assign(new Error("Disk full"), { code: "ENOSPC" });
    }
    return move(from, to);
  };
  syncBuiltinESMExports();
  try {
    await assert.rejects(run(), { code: "ENOSPC" });
  } finally {
    fs.rename = move;
    syncBuiltinESMExports();
  }
  assert.equal(await readFile(target, "utf8"), "one");
  await writeFile(source, "two");
  const steps = ["clean-audio", "transcribe"];
  for (const dryRun of [true, false, true]) {
    const result = await run({ steps, dryRun });
    assert.equal(result.items[0].reason, "input_changed");
    assert.equal(await readFile(target, "utf8"), "one");
  }
  await writeFile(source, "one");
  assert.equal((await run({ steps, dryRun: true })).items[0].nextStep, 2);
  assert.equal((await run({ steps })).succeeded, 1);
});

test("an older interrupted job keeps its published result after adding a step", async t => {
  const { source, manifest, run } = await job(t);
  const [output] = (await run()).items[0].outputs;
  const old = JSON.parse(await readFile(manifest, "utf8"));
  const record = old.checkpoints[basename(output.path)];
  // Version 1 recorded the active item before publication without a last-step flag.
  delete record.lastStep;
  record.itemDone = false;
  old.state = "running";
  old.items = [{ inputPath: source, status: "pending", startedAt: old.startedAt, outputs: [] }];
  await writeFile(manifest, JSON.stringify(old));
  await writeFile(source, "two");
  const steps = ["clean-audio", "transcribe"];
  for (const dryRun of [true, false, true]) {
    assert.equal((await run({ steps, dryRun })).items[0].reason, "input_changed");
    assert.equal(await readFile(output.path, "utf8"), "one");
  }
  await writeFile(source, "one");
  assert.equal((await run()).skipped, 1);
});

test("an older incomplete first step stays retryable when the same tool is used twice", async t => {
  const { source, manifest, run } = await job(t);
  await run();
  const old = JSON.parse(await readFile(manifest, "utf8"));
  const [first] = Object.values(old.checkpoints);
  delete first.lastStep;
  first.itemDone = false;
  old.steps = ["clean-audio", "clean-audio"];
  old.state = "running";
  old.items = [{ inputPath: source, status: "pending", startedAt: old.startedAt, outputs: [] }];
  await writeFile(manifest, JSON.stringify(old));
  await writeFile(source, "two");
  assert.equal((await run({ steps: old.steps, dryRun: true })).items[0].nextStep, 1);
  const retry = await run({ steps: old.steps });
  assert.equal(retry.succeeded, 1);
  assert.equal(retry.items[0].outputs.length, 2);
  for (const file of retry.items[0].outputs) assert.equal(await readFile(file.path, "utf8"), "two");
});

test("a full drive when creating the batch lock gives a recovery hint and leaves no files", async t => {
  const { outputDir, run } = await job(t);
  const open = fs.open;
  fs.open = async (path, ...args) => {
    if (path.startsWith(join(outputDir, ".tooldrawer-batch.lock."))) {
      throw Object.assign(new Error("Disk full"), { code: "ENOSPC" });
    }
    return open(path, ...args);
  };
  syncBuiltinESMExports();
  try {
    await assert.rejects(run(), { code: "ENOSPC", hint: /Free up space/ });
  } finally {
    fs.open = open;
    syncBuiltinESMExports();
  }
  assert.deepEqual(await readdir(outputDir), []);
  assert.equal((await run()).succeeded, 1);
});

test("neither a batch record nor its lock can also be a listed input", async t => {
  const { manifest, outputDir, run } = await job(t);
  for (const path of [manifest, join(outputDir, ".tooldrawer-batch.lock")]) {
    await assert.rejects(run({ inputs: [path] }), { details: { reason: "output_conflict", path } });
    await assert.rejects(run({ dryRun: true, inputs: [path] }), err =>
      err.code === "invalid_input" && !JSON.stringify([err.message, err.hint, err.details]).includes(outputDir));
  }
  assert.deepEqual(await readdir(outputDir), []);
});

test("preserves unrelated files that happen to have the lock name", async t => {
  const { outputDir, run, preview } = await job(t);
  const path = join(outputDir, ".tooldrawer-batch.lock");
  await writeFile(path, "keep this");
  for (const start of [preview, run]) {
    await assert.rejects(start(), refusal(path, start === preview));
    assert.equal(await readFile(path, "utf8"), "keep this");
  }
});

test("a broken checkpoint table never authorizes replacing the manifest", async t => {
  const { manifest, run, preview } = await job(t);
  const record = JSON.stringify({ kind: "tooldrawer-batch", version: 1, checkpoints: [] });
  await writeFile(manifest, record);
  for (const start of [preview, run]) {
    await assert.rejects(start(), { code: "invalid_input" });
    assert.equal(await readFile(manifest, "utf8"), record);
  }
});

test("an unreadable file is reported as such before and during a run", {
  skip: (process.platform === "win32" || process.getuid?.() === 0) && "requires POSIX read permissions for an unprivileged account",
}, async t => {
  const { source, run, preview } = await job(t);
  await chmod(source, 0);
  try {
    assert.equal((await preview()).items[0].reason, "unreadable_input");
    assert.equal((await run()).firstFailure.reason, "unreadable_input");
  } finally {
    await chmod(source, 0o600);
  }
  assert.equal((await run()).succeeded, 1);
});

for (const rollback of [false, true]) test(`a late edit survives batch ${rollback ? "rollback without hard links" : "publication"} and restart`, async t => {
  const { source, execute, run, manifest, outputDir } = await job(t, ["transcribe", "speak"]);
  const partial = await run({ execute: async (step, options) => {
    if (step.tool === "speak") throw new Error("Interrupted");
    await execute(step, options);
  } });
  const [{ path }] = partial.items[0].outputs;
  await writeFile(source, "two");
  const editor = await fs.open(path, "r+");
  const link = fs.link;
  let attempted = false;
  fs.link = async (from, to) => {
    if (to !== path) return link(from, to);
    if (attempted) throw Object.assign(new Error("No hard links"), { code: "ENOTSUP" });
    attempted = true;
    await editor.write("six", 0);
    await editor.sync();
    if (rollback) throw Object.assign(new Error("Full"), { code: "ENOSPC" });
    return link(from, to);
  };
  syncBuiltinESMExports();
  let result;
  try { result = await run(); } finally {
    fs.link = link;
    syncBuiltinESMExports();
    await editor.close();
  }
  assert.ok(attempted);
  const backup = (await readdir(outputDir)).find(name => name.endsWith(".bak"));
  assert.ok(backup);
  const held = join(outputDir, backup);
  assert.equal(await readFile(held, "utf8"), "six");
  assert.equal(result.firstFailure?.reason, "output_conflict");
  assert.ok((await readFile(manifest, "utf8")).includes(backup));
  assert.equal((await run()).firstFailure?.reason, "output_conflict");
  assert.equal(await readFile(held, "utf8"), "six");
  if (!rollback) assert.equal(await readFile(path, "utf8"), "two");
  await rename(held, join(outputDir, "saved-edit.txt"));
  assert.equal((await run()).succeeded, 1);
});

test("an editor can still save through an old handle after an interrupted step is replaced", async t => {
  const { source, execute, run, manifest, outputDir, preview } = await job(t, ["transcribe", "speak"]);
  const partial = await run({ execute: async (step, options) => {
    if (step.tool === "speak") throw new Error("Interrupted");
    await execute(step, options);
  } });
  const [{ path }] = partial.items[0].outputs;
  const editor = await fs.open(path, "r+");
  try {
    await writeFile(source, "two");
    assert.equal((await run()).succeeded, 1);
    assert.equal((await run()).skipped, 1);
    await editor.write("six", 0);
  } finally {
    await editor.close();
  }
  const backup = (await readdir(outputDir)).find(name => name.endsWith(".bak"));
  assert.ok(backup);
  assert.ok((await readFile(manifest, "utf8")).includes(backup));
  assert.equal(await readFile(path, "utf8"), "two");
  assert.equal(await readFile(join(outputDir, backup), "utf8"), "six");
  assert.equal((await preview()).items[0].reason, "output_conflict");
  assert.equal((await run()).firstFailure?.reason, "output_conflict");
  await rename(join(outputDir, backup), join(outputDir, "saved-edit.txt"));
  assert.equal((await run()).skipped, 1);
});

test("a stale longer retry keeps a newer final file published before interruption", async t => {
  const { source, run, manifest } = await job(t);
  const steps = ["clean-audio", "transcribe"];
  const [audio, transcript] = (await run({ steps })).items[0].outputs;
  await rm(audio.path);
  await writeFile(source, "two");
  // Fail the shorter batch's last save after it publishes the new audio.
  const move = fs.rename;
  fs.rename = async (from, to) => {
    if (to === manifest && JSON.parse(await readFile(from, "utf8")).summary.succeeded) {
      throw Object.assign(new Error("Disk full"), { code: "ENOSPC" });
    }
    return move(from, to);
  };
  syncBuiltinESMExports();
  try {
    await assert.rejects(run(), { code: "ENOSPC" });
  } finally {
    fs.rename = move;
    syncBuiltinESMExports();
  }
  assert.equal(await readFile(audio.path, "utf8"), "two");
  await writeFile(source, "three");
  const retry = await run({ steps });
  assert.equal(await readFile(audio.path, "utf8"), "two");
  assert.equal(await readFile(transcript.path, "utf8"), "one");
  assert.equal(retry.items[0].reason, "input_changed");
  assert.equal((await run({ steps, dryRun: true })).items[0].reason, "input_changed");
});
