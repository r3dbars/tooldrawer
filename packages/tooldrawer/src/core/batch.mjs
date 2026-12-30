// Runs one decision over many files: each input goes through the same steps, one
// at a time, and the work can stop and resume at any point.
//
// How a result becomes a success:
//   1. The tool writes into a private work folder inside outputDir.
//   2. Its SHA-256 goes into the manifest, beside the SHA-256 of what it read.
//   3. Only then does the file appear under its final name, all at once.
// A stop between any two steps leaves nothing that looks finished and is not.
// A later run trusts a file only if it still matches the manifest, so a file
// this batch did not make is never replaced and never counted as a success.
import { randomUUID } from "node:crypto";
import { link, lstat, mkdir, open, readFile, rename, rm, stat, unlink, utimes } from "node:fs/promises";
import { hostname } from "node:os";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { planBatch } from "./batch-plan.mjs";
import { noteFirstFailure } from "./diagnostics.mjs";
import { ToolError, batchStorageHint, inputError, serializeError } from "./errors.mjs";
import { assertOutputFolder, atomicWriteFile, ensureReadableFile, hashFile, localPath, publishNew, unsupportedLink } from "./io.mjs";
import { BATCH_REASONS, batchItemReceipt } from "./receipt.mjs";
import { isNoSpeech, noSpeechCount, noSpeechWarning, shortSpeechWarning, SPELLING_NOTE } from "./speech-warning.mjs";
import { step as stage } from "./stage.mjs";

export const MANIFEST_NAME = "tooldrawer-batch.json";
const LOCK_NAME = ".tooldrawer-batch.lock";
const WORK_NAME = /^\.tooldrawer-batch-[0-9a-f-]{36}$/;
const KIND = "tooldrawer-batch", VERSION = 1;

const HEARTBEAT_MS = 5000;
// A lock on this computer is free once its process is gone. Anything else must
// miss ten minutes of heartbeats, then one more after the computer wakes.
const STALE_MS = 10 * 60_000;
// A truncated or 0-byte lock only happens if a process died mid-create; wait
// briefly so a concurrent writer can finish before treating it as abandoned.
const TRUNCATED_GRACE_MS = 200;
const MAX_ERROR_TEXT = 500;

const locksHeld = new Set();

const statOrNull = (path) => lstat(path, { bigint: true }).catch((err) => {
  if (err?.code === "ENOENT" || err?.code === "ENOTDIR") return null;
  throw err;
});

const sameVersion = (a, b) => a === b || Boolean(a && b &&
  a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs);

const versionOf = path => stat(path, { bigint: true });

async function checkSource(path, before) {
  const current = await versionOf(path).catch(err => {
    if (err?.code !== "ENOENT" && err?.code !== "ENOTDIR") throw err;
  });
  if (!sameVersion(before, current)) {
    throw inputError("The input changed while it was being processed.",
      "Run the batch again once the file is complete.", { path, reason: "input_changed" });
  }
  return current;
}

// ---------------------------------------------------------------- the lock

const batchRunning = (outputDir) => inputError(
  `Another batch is already running in this folder: ${outputDir}`,
  "Wait for it to finish, then run the same command again to pick up from there. Or choose another output folder.",
  { path: outputDir },
);

async function readLock(path) {
  const info = await statOrNull(path);
  if (!info) return null;
  if (!info.isFile() || info.size > 4096n) throw inTheWay(path);
  let text;
  try { text = await readFile(path, "utf8"); } catch (err) {
    if (err?.code === "ENOENT") return null;
    throw err;
  }
  let owner = null;
  try { owner = JSON.parse(text); } catch { /* cut short while it was written */ }
  // A partial write begins like our own lock. Preserve unrelated entries.
  const start = '{"token":"';
  const valid = typeof owner?.token === "string" && Number.isInteger(owner.pid) && owner.pid > 0 && typeof owner.host === "string";
  const partial = !owner && (start.startsWith(text) || text.startsWith(start));
  if (!valid && !partial) throw inTheWay(path);
  return { text, owner, mtimeMs: info.mtimeMs, age: Date.now() - Number(info.mtimeMs) };
}

async function isAbandoned(path, lock, signal) {
  const delay = ms => sleep(ms, undefined, { signal });
  let current = lock;
  if (!current.owner) {
    if (current.age < TRUNCATED_GRACE_MS) await delay(TRUNCATED_GRACE_MS - Math.max(0, current.age) + 25);
    const again = await readLock(path);
    if (!again) return false;
    if (!again.owner) return again.text === current.text && again.mtimeMs === current.mtimeMs;
    current = again;
  }
  const { owner } = current;
  if (owner?.host === hostname() && Number.isInteger(owner.pid) && owner.pid > 0) {
    // This process's own number, but not its lock: an earlier process had it.
    if (owner.pid === process.pid) return !locksHeld.has(owner.token);
    try {
      process.kill(owner.pid, 0);
    } catch (err) {
      if (err.code === "ESRCH") return true;
    }
  }
  if (current.age < STALE_MS) return false;
  await delay(HEARTBEAT_MS * 1.5);
  return (await readLock(path))?.mtimeMs === current.mtimeMs;
}

// Check the same ownership rules as a run. Never acquire, clear or refresh a
// lock during preview, even if a previous process left one behind.
async function checkPreviewLock(root, signal) {
  const path = join(root, LOCK_NAME);
  const lock = await readLock(path);
  if (lock && !await isAbandoned(path, lock, signal)) throw batchRunning(root);
}

async function createLockFile(path, payload, token) {
  const tmp = `${path}.${token}.tmp`;
  try {
    const file = await open(tmp, "wx", 0o600);
    try {
      await file.writeFile(payload);
    } finally {
      await file.close();
    }
    try {
      await link(tmp, path);
      return;
    } catch (err) {
      if (!unsupportedLink(err)) throw err;
      // Filesystems without hard links: fall back to direct exclusive create.
      const direct = await open(path, "wx", 0o600);
      try {
        await direct.writeFile(payload);
      } catch (writeErr) {
        await unlink(path).catch(() => {});
        throw writeErr;
      } finally {
        await direct.close();
      }
    }
  } finally {
    await rm(tmp, { force: true }).catch(() => {});
  }
}

async function takeLock(outputDir, signal) {
  const path = join(outputDir, LOCK_NAME), token = randomUUID();
  const payload = JSON.stringify({ token, pid: process.pid, host: hostname() });
  // Held before the file exists, so another call here never sees it as abandoned.
  locksHeld.add(token);
  try {
    for (let tries = 0; ; tries += 1) {
      signal?.throwIfAborted();
      try {
        await createLockFile(path, payload, token);
        break;
      } catch (err) {
        if (err?.code !== "EEXIST") throw err;
      }
      const lock = await readLock(path);
      if (!lock) continue;
      if (tries >= 5 || !await isAbandoned(path, lock, signal)) throw batchRunning(outputDir);
      signal?.throwIfAborted();
      // Move it aside first. If another batch replaced it meanwhile, put theirs back.
      const aside = `${path}.${token}`;
      try {
        await rename(path, aside);
      } catch (err) {
        if (err?.code === "ENOENT") continue;
        throw err;
      }
      const taken = await readFile(aside, "utf8").catch(() => null);
      if (taken !== lock.text) await link(aside, path).catch(() => {});
      await rm(aside, { force: true });
    }
  } catch (err) {
    locksHeld.delete(token);
    signal?.throwIfAborted();
    throw err;
  }

  const mine = async () => (await readLock(path))?.owner?.token === token;
  const heartbeat = setInterval(async () => {
    if (!await mine().catch(() => false)) return;
    const now = new Date();
    utimes(path, now, now).catch(() => {});
  }, HEARTBEAT_MS);
  heartbeat.unref();
  return {
    async check() {
      if (!await mine()) throw batchRunning(outputDir);
    },
    async release() {
      clearInterval(heartbeat);
      if (await mine().catch(() => false)) await unlink(path).catch(() => {});
      locksHeld.delete(token);
    },
  };
}

// ------------------------------------------------------------ the manifest

// Reading follows symlinks (even a dangling one looks absent), but saving
// replaces the link itself. Check the directory entry before both operations.
async function checkManifestPath(path) {
  const info = await statOrNull(path);
  if (info && !info.isFile()) throw inTheWay(path);
  return info;
}

async function readManifest(path) {
  const version = await checkManifestPath(path);
  if (!version) return { saved: null, version };
  const text = await readFile(path, "utf8");
  let saved = null;
  try { saved = JSON.parse(text); } catch { /* reported below */ }
  if (saved?.kind !== KIND || saved.version !== VERSION || !saved.checkpoints ||
      typeof saved.checkpoints !== "object" || Array.isArray(saved.checkpoints)) {
    throw inputError(
      `This file is in the way and is not a batch record this version can read: ${path}`,
      "Choose another output folder, or move that file.",
      { path },
    );
  }
  // Earlier records lack lastStep. A running item lists the outputs preceding
  // the pending publication. Recover its role before a longer retry rewrites
  // the step list. Only compare saved paths here, never open them.
  if (saved.state === "running" && Array.isArray(saved.steps) && Array.isArray(saved.items)) {
    const active = saved.items.find(item => item?.status === "pending" && item.startedAt && !item.finishedAt);
    if (Array.isArray(active?.outputs) && active.outputs.length === saved.steps.length - 1) {
      const source = active.outputs.at(-1)?.path ?? active.inputPath;
      for (const record of Object.values(saved.checkpoints)) {
        if (record?.itemDone === false && record.lastStep === undefined &&
            record.tool === saved.steps.at(-1) && record.input?.path === source) {
          record.lastStep = true;
        }
      }
    }
  }
  return { saved, version };
}

// ---------------------------------------------------------------- the plan

function checkPlan(plan, outputDir, reserved) {
  if (!Array.isArray(plan) || !plan.length) {
    throw inputError("There are no files to process.", "Pass at least one file, or a folder that contains supported files.");
  }
  const inputs = new Set(plan.map((item) => item.inputPath));
  const outputs = new Set();
  const folded = new Set([...reserved].map((path) => path.toLowerCase()));
  for (const input of inputs) if (folded.has(input.toLowerCase())) throw inTheWay(input);
  for (const { inputPath, steps } of plan) {
    if (!isAbsolute(inputPath ?? "") || !Array.isArray(steps) || !steps.length) {
      throw new ToolError("The batch plan is not valid.");
    }
    for (const { tool, outputPath } of steps) {
      if (typeof tool !== "string" || !isAbsolute(outputPath ?? "")) throw new ToolError("The batch plan is not valid.");
      const inside = relative(outputDir, outputPath);
      if (!inside || inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside)) {
        throw new ToolError(`The batch plan saves outside the output folder: ${outputPath}`);
      }
      const key = outputPath.toLowerCase();
      if (inputs.has(outputPath) || outputs.has(outputPath) || reserved.has(outputPath) || folded.has(key)) {
        throw inputError(
          `Two files in this batch would use the same path: ${outputPath}`,
          "Choose an output folder that does not hold the inputs, and give the inputs different names.",
          { path: outputPath, reason: "output_conflict" },
        );
      }
      outputs.add(outputPath);
      folded.add(key);
    }
  }
}

// -------------------------------------------------------------- one result

const inTheWay = (path) => inputError(
  `A file this batch did not make is in the way: ${path}`,
  "It was kept. Move or rename it, or choose another output folder, then run the batch again.",
  { path, reason: "output_conflict" },
);

const inputChanged = (path) => inputError(
  "The input changed after this result was saved.",
  "The earlier result was kept. Move it, or choose another output folder, then run the batch again.",
  { path, reason: "input_changed" },
);

const isBackup = name => typeof name === "string" && /^\.tooldrawer-[a-f0-9-]{36}\.bak$/.test(name);

async function checkPreviousOutputs(target, record, signal) {
  if (!Array.isArray(record?.previousOutputs)) return;
  const kept = [];
  for (const copy of record.previousOutputs) {
    if (!isBackup(copy?.name)) continue;
    const path = join(dirname(target), copy.name);
    const info = await statOrNull(path);
    if (!info) continue;
    if (!info.isFile() || (await hashFile(path, signal)).sha256 !== copy.sha256 ||
        !sameVersion(info, await statOrNull(path))) throw savedCopy(target, copy.name);
    kept.push(copy);
  }
  record.previousOutputs = kept;
}

function savedCopy(target, backup) {
  return inputError("The previous output was kept separately.",
    `Check the saved copy at ${join(dirname(target), backup)}. Move it before retrying.`,
    { path: target, reason: "output_conflict" });
}

// Puts a finished file under its final name without replacing anything, except
// an out-of-date file from an unfinished item that this batch made itself.
async function publish(staged, target, replacing, signal, backup) {
  await mkdir(dirname(target), { recursive: true });
  if (replacing) {
    const now = await statOrNull(target);
    if (now) {
      if (!now.isFile() || (await hashFile(target, signal)).sha256 !== replacing) throw inTheWay(target);
      // An editor can replace the path while the hash still reads the old file.
      if (!sameVersion(now, await statOrNull(target))) throw inTheWay(target);
      signal?.throwIfAborted();
      // Verify the entry we actually moved. A failed restore must survive workDir cleanup.
      const held = join(dirname(target), backup);
      let moved;
      await rename(target, held);
      try {
        moved = await statOrNull(held);
        if (!moved?.isFile() || moved.dev !== now.dev || moved.ino !== now.ino ||
            (await hashFile(held, signal)).sha256 !== replacing ||
            !sameVersion(moved, await statOrNull(held))) throw inTheWay(target);
        signal?.throwIfAborted();
        await publishNew(staged, target, signal, inTheWay);
      } catch (err) {
        // Restore the original inode, never a snapshot of a file still open for edits.
        try { await link(held, target); await unlink(held); }
        catch { throw savedCopy(target, backup); }
        throw err;
      }
      // Keep the original inode. An editor can save to it even after this
      // batch has finished, so there is no safe time here to unlink it.
      if (!sameVersion(moved, await statOrNull(held))) throw savedCopy(target, backup);
      return { name: backup, sha256: replacing };
    }
  }
  signal?.throwIfAborted();
  await publishNew(staged, target, signal, inTheWay);
}

function reasonFromError(err, fallback) {
  const fromDetails = err?.details?.reason;
  if (BATCH_REASONS.includes(fromDetails)) return fromDetails;
  if (BATCH_REASONS.includes(fallback)) return fallback;
  const code = typeof err?.code === "string" ? err.code : "";
  const message = String(err?.message ?? "");
  if (code === "unsupported") {
    return "unsupported_type";
  }
  if (/A file this batch did not make is in the way|Two files in this batch would use the same path|Output file already exists/i.test(message)) {
    return "output_conflict";
  }
  if (/The input changed/i.test(message)) return "input_changed";
  if (/without saving a result|missing or incomplete|saved file is missing/i.test(message)) return "incomplete_output";
  if (/not readable|not accessible/i.test(message)) return "unreadable_input";
  if (/File not found|Cannot stat/i.test(message)) return "missing_input";
  if (/This file is empty/i.test(message)) return "empty_input";
  if (/cannot open this file|Path is not a regular file|Expected a file/i.test(message)) return "unsupported_type";
  if (/not a UTF-8|Could not read|missing fmt|decode/i.test(message)) return "corrupt_input";
  return "step_failed";
}

// Plain facts for the manifest. A work folder path would mean nothing later.
function describeError(err, tool, stagedDir, target, reason) {
  const { code, message, hint } = serializeError(err).error;
  const tidy = (text) => {
    if (!text) return null;
    const shown = stagedDir ? String(text).replaceAll(stagedDir, dirname(target)) : String(text);
    return shown.length > MAX_ERROR_TEXT ? `${shown.slice(0, MAX_ERROR_TEXT - 1)}…` : shown;
  };
  return { step: tool, code, reason, message: tidy(message), hint: tidy(err?.hint ?? batchStorageHint(code) ?? hint) };
}

// The output drive can fill up before the first manifest even exists.
function saveProgress(write) {
  return stage("output", async () => {
    try { return await write(); } catch (err) {
      const hint = batchStorageHint(err?.code);
      if (!hint) throw err;
      throw new ToolError("Could not save batch progress.", { code: err.code, hint, cause: err });
    }
  });
}

// Persist a short, typed set of facts, never raw replies, scripts or transcripts.
function outputFacts(reply, step) {
  const facts = {};
  for (const key of [
    "durationSec", "wordCount", "removedSec", "fillerCuts", "pauseCuts", "width", "height", "transparentRatio", "segments",
    "matchCount", "speakerCount", "turnCount", "musicRemovedDb",
  ]) {
    if (Number.isFinite(reply?.[key])) facts[key] = reply[key];
  }
  if (typeof reply?.lowVoiceWarning === "boolean") facts.lowVoiceWarning = reply.lowVoiceWarning;
  if (step.voice) facts.voice = step.voice;
  return Object.keys(facts).length ? facts : undefined;
}

// Inspect the entire chain before deciding whether the first new step can run.
// Execution does this under lock. A preview is only a snapshot.
async function inspectItem({ inputPath, steps: planned, issue }, checkpoints, keyOf, signal, select, queuedVersion) {
  // Look at every output first: no slow work for a result that cannot be saved.
  const found = [];
  for (const current of planned) {
    select(current);
    const info = await statOrNull(current.outputPath);
    const record = checkpoints.get(keyOf(current.outputPath));
    await checkPreviousOutputs(current.outputPath, record, signal);
    if (isBackup(record?.backup)) {
      if (await statOrNull(join(dirname(current.outputPath), record.backup))) {
        throw savedCopy(current.outputPath, record.backup);
      }
      delete record.backup;
    }
    // Planning happens before the lock. Even an unfinished checkpoint
    // may only be replaced by the tool and format that created it.
    if (record && (record.tool !== current.tool || record.format !== (current.format ?? null))) {
      throw inTheWay(current.outputPath);
    }
    if (!info) { found.push(null); continue; }
    if (!info.isFile() || !record?.output?.sha256) throw inTheWay(current.outputPath);
    const now = await hashFile(current.outputPath, signal);
    // The process may have stopped between saving the replacement hash
    // and publishing its bytes. The previous file is still ours to redo.
    if (now.sha256 === record.output.sha256) {
      delete record.replaces;
      found.push({ record, output: now, version: info });
    } else if (record.itemDone === false && now.sha256 === record.replaces) {
      found.push({ record, output: now, retry: true });
    } else throw inTheWay(current.outputPath);
  }
  select(planned[0]);
  if (issue === "missing_input") {
    throw inputError("File not found.", "Check the path and try again.", { reason: issue });
  }
  if (issue === "unreadable_input") {
    throw inputError("File is not accessible.", "Check file permissions and try again.", { reason: issue });
  }
  if (issue === "unsupported_type") {
    throw inputError(
      "The first step cannot open this file.",
      "Use a file type the first step can open, or leave this file out of the batch.",
      { reason: issue },
    );
  }
  // Check finished work for changed inputs before rejecting an empty replacement.
  await ensureReadableFile(inputPath, { allowEmpty: true });
  // Taken before the hash, so a file still being copied here is noticed.
  const original = queuedVersion ? await checkSource(inputPath, queuedVersion) : await versionOf(inputPath);
  let source = inputPath, before = original, input = await hashFile(source, signal);
  await checkSource(inputPath, original);
  for (const [i, file] of found.entries()) {
    if (!file?.version) continue;
    const step = planned[i];
    if (!sameVersion(file.version, await statOrNull(step.outputPath))) {
      select(step);
      throw inTheWay(step.outputPath);
    }
  }
  // Check the chain to the last finished result before filling a gap.
  // Rebuilding a discarded intermediate could hide a changed input if
  // it produces identical bytes, even when adding steps to the plan.
  const gap = found.indexOf(null);
  // Publication can beat the last itemDone save. A verified final file already
  // belongs to the previous input, even if the process died in that interval.
  // An earlier final step can also be the start of a longer recipe on retry.
  const lastDone = found.findLastIndex((file, i) => file && !file.retry &&
    (file.record.itemDone || file.record.lastStep || i === planned.length - 1));
  const published = found[lastDone]?.record.itemDone === false;
  let resumeAt = 0;
  if (published || (gap >= 0 && lastDone > gap)) {
    const prefix = planned.slice(0, lastDone + 1);
    let previous = input.sha256;
    const intact = prefix.every((step, index) => {
      const record = checkpoints.get(keyOf(step.outputPath));
      if (!record || found[index]?.retry || (!published && !record.itemDone) ||
          record.input?.sha256 !== previous || !record.output?.sha256) return false;
      previous = record.output.sha256;
      return true;
    });
    if (!intact) {
      select(planned[lastDone]);
      throw inputChanged(planned[lastDone].outputPath);
    }
    resumeAt = prefix.length;
    source = planned[lastDone].outputPath;
    before = found[lastDone].version;
    input = found[lastDone].output;
  }
  return { found, resumeAt, source, before, input, original };
}

function canReuse(file, input, step, at, before, inputPath) {
  const { record, output: kept } = file ?? {};
  if (kept && !file.retry && record.input?.sha256 === input.sha256) return true;
  // Finished work stays. Only an unfinished item's own leftovers are redone.
  if (kept && (record.itemDone !== false || (record.lastStep && !file.retry))) throw inputChanged(step.outputPath);
  if (at === 0 && !before.size) {
    throw inputError(
      `This file is empty: ${inputPath}`,
      "Give the file contents, then run the same batch again.",
      { path: inputPath, reason: "empty_input" },
    );
  }
  return false;
}

// A short narration can supply subtitle text. Spelling out a word keeps it
// in the script. Skipping it or discarding the script requires recognition.
function canCaptionFromScript(steps, at, available, warning) {
  return steps[at - 1]?.tool === "speak" && ["srt", "vtt"].includes(steps[at].format)
    && available && (!warning || warning === SPELLING_NOTE);
}

async function previewBatch(plan, priorOutputs, omitted, failFast, signal, keyOf) {
  const checkpoints = new Map(Object.entries(priorOutputs ?? {}));
  const items = [], needed = new Map();
  let wouldRun = 0, skipped = 0, blocked = 0, pending = 0, collisions = 0, unsupported = 0;
  for (const entry of plan) {
    signal?.throwIfAborted();
    const { inputPath, steps } = entry;
    // The caller can match an item by position without sharing a filename.
    const item = { index: items.length + 1 };
    items.push(item);
    if (failFast && blocked) {
      item.reason = "fail_fast";
      pending++;
      continue;
    }
    let current = steps[0];
    try {
      const state = await inspectItem(entry, checkpoints, keyOf, signal, step => { current = step; });
      let { input, resumeAt } = state;
      while (resumeAt < steps.length) {
        current = steps[resumeAt];
        const file = state.found[resumeAt];
        if (!canReuse(file, input, current, resumeAt, state.before, inputPath)) break;
        input = file.output;
        resumeAt++;
      }
      // Beyond the first new output its hash is unknowable. Budget the remaining steps.
      if (resumeAt === steps.length) {
        item.reason = "already_done";
        skipped++;
      } else {
        item.reason = "would_run";
        item.nextStep = resumeAt + 1;
        wouldRun++;
        for (let at = resumeAt; at < steps.length; at++) {
          const { tool, voice, solidBackground } = steps[at];
          const source = at ? steps[at - 1].outputPath : inputPath;
          let request = needed.get(tool);
          if (!request) {
            request = { tool, voice, solidBackground, inputTypes: new Set() };
            needed.set(tool, request);
          }
          request.inputTypes.add(extname(source).toLowerCase());
          if (tool === "transcribe") {
            // Only suggest trying without the model when every remaining
            // transcription could use a script. Duration is not yet known.
            const available = at > resumeAt || at === 1 || Boolean(state.found[at - 2]);
            const warning = at === resumeAt && state.found[at - 1]?.record.warning;
            request.scriptCaptions = request.scriptCaptions !== false && canCaptionFromScript(steps, at, available, warning);
          }
        }
      }
    } catch (err) {
      signal?.throwIfAborted();
      item.reason = reasonFromError(err, entry.issue);
      if (["output_conflict", "input_changed"].includes(item.reason)) {
        item.conflictStep = steps.indexOf(current) + 1;
        collisions++;
      }
      if (item.reason === "unsupported_type") unsupported++;
      blocked++;
    }
  }
  // A resumed item might start later than the next one. Preserve recipe order.
  const order = new Set(plan[0].steps.map(step => step.tool));
  const requests = [...order].filter(tool => needed.has(tool)).map(tool => {
    const request = needed.get(tool);
    return { ...request, inputTypes: [...request.inputTypes] };
  });
  const { inspectBatchReadiness } = await import("./doctor.mjs");
  const checks = await inspectBatchReadiness(requests, { signal });
  return {
    ok: true, dryRun: true, total: plan.length, wouldRun, skipped, blocked, pending,
    collisions, unsupported, omitted, ...checks, items,
  };
}

// The execution errors can contain absolute paths, system messages or raw
// settings. A preview exposes only a fixed explanation and a recovery action.
const FOLDER_ADVICE = new Set(["Cannot save in this folder.", "The output path is too long.", "Could not follow the output link."]);
function previewError(err) {
  if (err?.details?.path) {
    // These errors come from the path checks in planBatch and readManifest.
    // Keep the actionable hint, never the path or the original error object.
    const suffix = ": " + err.details.path;
    const message = err.message.endsWith(suffix) ? err.message.slice(0, -suffix.length) + "."
      : "A planned output would replace an input.";
    return inputError(message, err.hint);
  }
  if (FOLDER_ADVICE.has(err?.message)) return inputError(err.message, err.hint);
  if (err?.details?.voice !== undefined) return inputError("Choose a supported voice.", "Try a preset such as Emma.");
  if (err?.code === "invalid_input") {
    return inputError("Cannot plan this batch.", "Check the file types, step order, options and output folder.");
  }
  return new ToolError("Cannot inspect this batch.", { hint: "Check local file permissions and try again." });
}

// --------------------------------------------------------------- the batch

/**
 * Run `steps` over every input and save the results in `outputDir`.
 *
 * Repeating the same call resumes: results that still match the manifest are
 * kept, everything else runs. One bad file never stops the others, unless
 * `failFast` is set. A stop through `signal` saves the progress so far and
 * throws the signal's reason.
 *
 * Returns counts, per-file receipts and the manifest path. The MCP worker can
 * also request the verified output list for a separate resource, never the
 * full manifest. `skipped` counts the successes that needed no work this time.
 */
export async function runBatch(options = {}) {
  if (!options.dryRun) return processBatch(options);
  try {
    return await processBatch(options);
  } catch (err) {
    options.signal?.throwIfAborted();
    throw previewError(err);
  }
}

async function processBatch({
  inputs, steps, outputDir, format, offline = false, failFast = false, dryRun = false,
  signal, onProgress, execute, includeOutputIndex = false, ...settings
} = {}) {
  signal?.throwIfAborted();
  if (typeof outputDir !== "string" || !outputDir.trim()) {
    throw inputError("An output folder is required.", "Pass a folder for the results.");
  }
  const root = resolve(localPath(outputDir));
  const manifestPath = join(root, MANIFEST_NAME);
  if (dryRun) await checkPreviewLock(root, signal);
  const omitted = { files: 0, folders: 0 };
  // Use one snapshot for a preview. Execution only needs the old manifest
  // here for subtitle names, then it rechecks the checkpoints under the lock.
  const priorOutputs = dryRun || format === "srt" || format === "vtt" ? (await readManifest(manifestPath)).saved?.checkpoints : undefined;
  const queued = new Map();
  const plan = await planBatch({ inputs, steps, outputDir: root, format, ...settings }, omitted, priorOutputs, queued);
  checkPlan(plan, root, new Set([manifestPath, join(root, LOCK_NAME)]));
  const keyOf = path => relative(root, path).split(sep).join("/");
  if (dryRun) return previewBatch(plan, priorOutputs, omitted, failFast, signal, keyOf);
  const run = execute ?? (await import("./batch-execute.mjs")).executeStep;

  await assertOutputFolder(root);
  const lock = await saveProgress(async () => {
    await mkdir(root, { recursive: true });
    return takeLock(root, signal);
  });
  let workDir;
  try {
    const { saved, version } = await readManifest(manifestPath);
    signal?.throwIfAborted();
    let manifestVersion = version;
    // Files left by a run that was killed. The manifest names the folder, so
    // nothing else is ever deleted.
    if (WORK_NAME.test(saved?.workDir ?? "")) await rm(join(root, saved.workDir), { recursive: true, force: true });

    const workName = `.tooldrawer-batch-${randomUUID()}`;
    const checkpoints = new Map(Object.entries(saved?.checkpoints ?? {}));
    const items = plan.map(({ inputPath }) => ({ inputPath, status: "pending", skipped: false, outputs: [] }));
    const startedAt = new Date().toISOString();
    const count = () => {
      const succeeded = items.filter((item) => item.status === "succeeded").length;
      const failed = items.filter((item) => item.status === "failed").length;
      const pending = items.filter((item) => item.status === "pending").length;
      const silent = items.filter(item => item.outputs.some(o => isNoSpeech(o.warning))).length;
      const warned = tool => items.some(item => item.outputs.some(o => o.tool === tool && o.warning && !isNoSpeech(o.warning)));
      const warnings = [
        warned("speak") && "Check the manifest for voiceovers with skipped or spelled-out words.",
        warned("transcribe") && "Check the manifest for transcripts that may be incomplete.",
        silent > 0 && noSpeechCount(silent),
      ].filter(Boolean);
      return {
        ...(omitted.files || omitted.folders ? { omitted } : {}),
        ...(warnings.length && { warning: warnings.join(" ") }),
        ok: succeeded === items.length, total: items.length, succeeded, failed,
        skipped: items.filter((item) => item.skipped).length,
        ...(pending ? { pending } : {}),
      };
    };
    const save = state => saveProgress(async () => {
      await lock.check();
      await atomicWriteFile(manifestPath, `${JSON.stringify({
        kind: KIND, version: VERSION, state, startedAt, updatedAt: new Date().toISOString(),
        steps, format: format ?? null, ...settings, workDir: state === "running" ? workName : null,
        summary: count(), items, checkpoints: Object.fromEntries(checkpoints),
      }, null, 2)}\n`, {
        beforeCommit: async () => {
          if (!sameVersion(await checkManifestPath(manifestPath), manifestVersion)) throw inTheWay(manifestPath);
        },
        publish: manifestVersion ? rename : (tmp, target) => publishNew(tmp, target, undefined, inTheWay),
      });
      manifestVersion = await checkManifestPath(manifestPath);
      if (!manifestVersion) throw inTheWay(manifestPath);
    });

    // Runs one step and returns the saved file's facts.
    async function runStep(step, { inputPath, input, before, originalPath, original, replacing, tell, script, lastStep }) {
      const stagedDir = join(workDir, randomUUID());
      const staged = join(stagedDir, basename(step.outputPath));
      await mkdir(stagedDir, { recursive: true });
      try {
        const reply = await run({ ...step, outputPath: staged }, { inputPath, offline, signal, onProgress: tell, script });
        if (reply?.ok === false) {
          throw new ToolError(reply.error?.message ?? `${step.tool} did not finish.`, reply.error);
        }
        const made = await statOrNull(staged);
        // Only a recording without speech may give an empty file.
        const silentSpeakers = step.tool === "identify-speakers" && !made?.size &&
          ["txt", "srt"].includes(step.format) && reply?.speakerCount === 0 && reply?.turnCount === 0;
        if (!made?.isFile() || (!made.size && step.tool !== "transcribe" && !silentSpeakers)) {
          throw new ToolError(`${step.tool} finished without saving a result.`, {
            hint: "Run the batch again to retry this file.",
            details: { reason: "incomplete_output" },
          });
        }
        const warning = silentSpeakers ? noSpeechWarning(true, step.format) : reply?.warning;
        const output = await hashFile(staged, signal);
        const key = keyOf(step.outputPath), earlier = checkpoints.get(key);
        const backup = replacing && `.tooldrawer-${randomUUID()}.bak`;
        checkpoints.set(key, {
          tool: step.tool, format: step.format ?? null, input: { path: inputPath, ...input }, output, itemDone: false,
          ...(lastStep && { lastStep: true }),
          facts: outputFacts(reply, step),
          ...(replacing && { replaces: replacing, backup }),
          ...(Array.isArray(earlier?.previousOutputs) && { previousOutputs: earlier.previousOutputs }),
          ...(warning && { warning: shortSpeechWarning(warning) }),
        });
        await saveOrStop("running");
        try {
          await checkSource(inputPath, before);
          if (originalPath !== inputPath) await checkSource(originalPath, original);
          const copy = await stage("output", () => publish(staged, step.outputPath, replacing, signal, backup));
          const record = checkpoints.get(key);
          if (copy) record.previousOutputs = [...(record.previousOutputs ?? []), copy];
          delete record.replaces;
          delete record.backup;
        } catch (err) {
          if (backup && await statOrNull(join(dirname(step.outputPath), backup))) throw savedCopy(step.outputPath, backup);
          if (earlier) checkpoints.set(key, earlier);
          else checkpoints.delete(key);
          throw err;
        }
        return output;
      } catch (err) {
        if (err && typeof err === "object") stagedAt.set(err, stagedDir);
        throw err;
      } finally {
        await rm(stagedDir, { recursive: true, force: true }).catch(() => {});
      }
    }

    const stagedAt = new WeakMap();
    // Without its record a batch cannot resume, so this failure is not one file's.
    let fatal = null, firstError;
    const saveOrStop = (state) => save(state).catch((err) => {
      fatal = { err };
      throw err;
    });

    const describeOutput = (step, output) => {
      const { facts, warning } = checkpoints.get(keyOf(step.outputPath));
      return { tool: step.tool, path: step.outputPath, ...output, ...(facts && { facts }), ...(warning && { warning }) };
    };
    async function runItem(index) {
      const { inputPath, steps: planned, issue } = plan[index], item = items[index];
      const total = plan.length;
      let current = planned[0], worked = false;
      const started = performance.now();
      item.startedAt = new Date().toISOString();
      try {
        const state = await inspectItem(plan[index], checkpoints, keyOf, signal, step => { current = step; }, queued.get(inputPath));
        const { found, resumeAt } = state;
        let { source, before, input } = state;
        item.outputs = planned.slice(0, resumeAt).flatMap((step, i) => found[i] ?
          [describeOutput(step, found[i].output)] : []);
        for (let at = resumeAt; at < planned.length; at++) {
          const step = planned[at];
          current = step;
          signal?.throwIfAborted();
          const kept = found[at]?.output;
          const matches = await stage("input_read", () => canReuse(found[at], input, step, at, before, inputPath));
          let output = kept;
          if (!matches) {
            const batch = { item: index + 1, total, step: at + 1, steps: planned.length, tool: step.tool };
            const label = `[${index + 1}/${total}] ${basename(inputPath)}`;
            const tell = (event) => {
              if (!onProgress) return;
              const fields = typeof event === "string" ? { message: event } : { ...event };
              if (fields.message) fields.message = `${label}: ${fields.message}`;
              // A listener's mistake must not cost someone a result.
              try { onProgress({ ...fields, batch }); } catch { /* ignored */ }
            };
            tell({ stage: `batch-${index + 1}-${at + 1}`, message: step.tool });
            worked = true;
            // Only the verified preceding speak step can supply a script. Use
            // the plan's path (never an arbitrary path from a saved manifest).
            let script;
            if (step.tool === "transcribe" && at) {
              const speech = checkpoints.get(keyOf(source));
              const path = at === 1 ? inputPath : planned[at - 2].outputPath;
              const available = at === 1 || item.outputs.at(-2)?.path === path;
              if (canCaptionFromScript(planned, at, available, speech.warning)) script = { path, sha256: speech.input.sha256 };
            }
            output = await runStep(step, {
              inputPath: source, input, before, originalPath: inputPath, original: state.original, replacing: kept?.sha256, tell, script,
              lastStep: at === planned.length - 1,
            });
          }
          item.outputs.push(describeOutput(step, output));
          source = step.outputPath;
          if (at + 1 < planned.length) before = matches ? found[at].version : await versionOf(source);
          input = output;
        }
        for (const step of planned) checkpoints.get(keyOf(step.outputPath)).itemDone = true;
        item.status = "succeeded";
        item.reason = worked ? "ok" : "already_done";
        item.skipped = !worked;
      } catch (err) {
        if (fatal) throw fatal.err;
        // A stop is not this file's fault. It stays pending for the next run.
        signal?.throwIfAborted();
        item.status = "failed";
        item.reason = reasonFromError(err, issue);
        firstError ??= err;
        item.error = describeError(err, current.tool, stagedAt.get(err), current.outputPath, item.reason);
      } finally {
        item.elapsedMs = Math.max(0, Math.round(performance.now() - started));
        item.finishedAt = new Date().toISOString();
      }
      // The last save covers items that needed no work.
      if (!item.skipped) await saveOrStop("running");
    }

    signal?.throwIfAborted();
    await save("running");
    workDir = join(root, workName);
    await saveProgress(() => mkdir(workDir, { mode: 0o700 }));
    try {
      for (let index = 0; index < plan.length; index += 1) {
        signal?.throwIfAborted();
        await runItem(index);
        if (failFast && items[index].status === "failed") {
          for (let rest = index + 1; rest < items.length; rest += 1) {
            items[rest].reason = "fail_fast";
          }
          break;
        }
      }
    } catch (err) {
      await rm(workDir, { recursive: true, force: true }).catch(() => {});
      // The first problem is the one to report.
      if (!fatal) await save(signal?.aborted ? "cancelled" : "stopped").catch(() => {});
      throw err;
    }
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
    const leftover = items.some((item) => item.status === "pending");
    await save(leftover ? "stopped" : "finished");
    // Surface one actionable failure without including arbitrary decoder text
    // or a list that grows with the batch. The manifest has every error. `path`
    // tells apart two files with the same name.
    const problem = items.find(item => item.status === "failed");
    const firstFailure = problem && {
      file: basename(problem.inputPath), path: problem.inputPath, step: problem.error.step, code: problem.error.code,
      ...(problem.reason && { reason: problem.reason }),
    };
    if (problem) noteFirstFailure(firstError);
    const result = {
      ...count(), manifestPath, outputDir: root, ...(firstFailure && { firstFailure }),
      items: items.map(batchItemReceipt),
    };
    if (includeOutputIndex) {
      // Use only facts established by this run. Do not relay input names,
      // error messages, checkpoint data or any later edits to the manifest.
      const outputs = items.flatMap(item => item.outputs.map(({ tool, path, bytes, sha256 }) => ({ tool, path, bytes, sha256 })));
      const index = JSON.stringify({ outputs });
      if (Buffer.byteLength(index) <= 1024 * 1024) result.outputIndex = index;
    }
    return result;
  } finally {
    if (workDir) await rm(workDir, { recursive: true, force: true }).catch(() => {});
    await lock.release();
  }
}
