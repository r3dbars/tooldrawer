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
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { planBatch } from "./batch-plan.mjs";
import { noteFirstFailure } from "./diagnostics.mjs";
import { ToolError, inputError, serializeError } from "./errors.mjs";
import { assertOutputFolder, atomicWriteFile, ensureReadableFile, hashFile, localPath } from "./io.mjs";
import { BATCH_REASONS, batchItemReceipt } from "./receipt.mjs";
import { shortSpeechWarning, SPELLING_NOTE } from "./speech-warning.mjs";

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

const statOrNull = (path) => lstat(path).catch((err) => {
  if (err?.code === "ENOENT" || err?.code === "ENOTDIR") return null;
  throw err;
});

const sameVersion = (a, b) =>
  a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs;

// ---------------------------------------------------------------- the lock

const batchRunning = (outputDir) => inputError(
  `Another batch is already running in this folder: ${outputDir}`,
  "Wait for it to finish, then run the same command again to pick up from there. Or choose another output folder.",
  { path: outputDir },
);

async function readLock(path) {
  const [text, info] = await Promise.all([
    readFile(path, "utf8").catch(() => null), statOrNull(path),
  ]);
  if (!info) return null;
  let owner = null;
  try { owner = JSON.parse(text); } catch { /* cut short while it was written */ }
  return { text, owner, mtimeMs: info.mtimeMs, age: Date.now() - info.mtimeMs };
}

async function isAbandoned(path, lock) {
  let current = lock;
  if (!current.owner) {
    if (current.age < TRUNCATED_GRACE_MS) await delay(TRUNCATED_GRACE_MS - current.age + 25);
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
      if (err?.code === "EEXIST") throw err;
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

async function takeLock(outputDir) {
  const path = join(outputDir, LOCK_NAME), token = randomUUID();
  const payload = JSON.stringify({ token, pid: process.pid, host: hostname() });
  // Held before the file exists, so another call here never sees it as abandoned.
  locksHeld.add(token);
  try {
    for (let tries = 0; ; tries += 1) {
      try {
        await createLockFile(path, payload, token);
        break;
      } catch (err) {
        if (err?.code !== "EEXIST") throw err;
      }
      const lock = await readLock(path);
      if (!lock) continue;
      if (tries >= 5 || !await isAbandoned(path, lock)) throw batchRunning(outputDir);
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
    throw err;
  }

  const mine = async () => (await readLock(path))?.owner?.token === token;
  const heartbeat = setInterval(() => {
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
}

async function readManifest(path) {
  await checkManifestPath(path);
  let text;
  try {
    text = await readFile(path, "utf8");
  } catch (err) {
    if (err?.code === "ENOENT") return null;
    throw err;
  }
  let saved = null;
  try { saved = JSON.parse(text); } catch { /* reported below */ }
  if (saved?.kind !== KIND || saved.version !== VERSION || !saved.checkpoints || typeof saved.checkpoints !== "object") {
    throw inputError(
      `This file is in the way and is not a batch record this version can read: ${path}`,
      "Choose another output folder, or move that file.",
      { path },
    );
  }
  return saved;
}

// ---------------------------------------------------------------- the plan

function checkPlan(plan, outputDir, reserved) {
  if (!Array.isArray(plan) || !plan.length) {
    throw inputError("There are no files to process.", "Pass at least one file, or a folder that contains supported files.");
  }
  const inputs = new Set(plan.map((item) => item.inputPath));
  const outputs = new Set();
  const folded = new Set([...reserved].map((path) => path.toLowerCase()));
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
  `The input changed after this result was saved: ${path}`,
  "The earlier result was kept. Move it, or choose another output folder, then run the batch again.",
  { path, reason: "input_changed" },
);

// Puts a finished file under its final name without replacing anything, except
// an out-of-date file from an unfinished item that this batch made itself.
async function publish(staged, target, replacing, signal) {
  await mkdir(dirname(target), { recursive: true });
  if (replacing) {
    const now = await statOrNull(target);
    if (now) {
      if (!now.isFile() || (await hashFile(target)).sha256 !== replacing) throw inTheWay(target);
      signal?.throwIfAborted();
      return rename(staged, target);
    }
  }
  signal?.throwIfAborted();
  try {
    await link(staged, target);
  } catch (err) {
    // Drives without hard links: check, then rename.
    if (err?.code === "EEXIST" || await statOrNull(target)) throw inTheWay(target);
    signal?.throwIfAborted();
    await rename(staged, target);
  }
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
  if (/File not found|not accessible|Cannot stat/i.test(message)) return "missing_input";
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
  return { step: tool, code, reason, message: tidy(message), hint: tidy(hint) };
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
export async function runBatch({
  inputs, steps, outputDir, format, offline = false, failFast = false,
  signal, onProgress, execute, includeOutputIndex = false, ...settings
} = {}) {
  signal?.throwIfAborted();
  if (typeof outputDir !== "string" || !outputDir.trim()) {
    throw inputError("An output folder is required.", "Pass a folder for the results.");
  }
  const root = resolve(localPath(outputDir));
  const manifestPath = join(root, MANIFEST_NAME);
  const omitted = { files: 0, folders: 0 };
  // Only existing subtitle jobs may have legacy filenames. Under the lock
  // below, always reread and verify the actual checkpoints before reuse.
  const priorOutputs = format === "srt" || format === "vtt" ? (await readManifest(manifestPath))?.checkpoints : undefined;
  const plan = await planBatch({ inputs, steps, outputDir: root, format, ...settings }, omitted, priorOutputs);
  checkPlan(plan, root, new Set([manifestPath, join(root, LOCK_NAME)]));
  const run = execute ?? (await import("./batch-execute.mjs")).executeStep;

  await assertOutputFolder(root);
  await mkdir(root, { recursive: true });
  const lock = await takeLock(root);
  let workDir;
  try {
    const saved = await readManifest(manifestPath);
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
      return {
        ...(omitted.files || omitted.folders ? { omitted } : {}),
        ...items.some(item => item.outputs.some(o => o.warning)) && { warning: "Check the manifest for voiceovers with skipped or spelled-out words." },
        ok: succeeded === items.length, total: items.length, succeeded, failed,
        skipped: items.filter((item) => item.skipped).length,
        ...(pending ? { pending } : {}),
      };
    };
    const save = async (state) => {
      await lock.check();
      await atomicWriteFile(manifestPath, `${JSON.stringify({
        kind: KIND, version: VERSION, state, startedAt, updatedAt: new Date().toISOString(),
        steps, format: format ?? null, ...settings, workDir: state === "running" ? workName : null,
        summary: count(), items, checkpoints: Object.fromEntries(checkpoints),
      }, null, 2)}\n`, { beforeCommit: () => checkManifestPath(manifestPath) });
    };
    const keyOf = (path) => relative(root, path).split(sep).join("/");

    // Runs one step and returns the saved file's facts.
    async function runStep(step, { inputPath, input, before, replacing, tell, script }) {
      const stagedDir = join(workDir, randomUUID());
      const staged = join(stagedDir, basename(step.outputPath));
      await mkdir(stagedDir, { recursive: true });
      try {
        const reply = await run({ ...step, outputPath: staged }, { inputPath, offline, signal, onProgress: tell, script });
        if (reply?.ok === false) {
          throw new ToolError(reply.error?.message ?? `${step.tool} did not finish.`, reply.error);
        }
        if (!sameVersion(before, await stat(inputPath))) {
          throw inputError(`The input changed while it was being processed: ${inputPath}`, "Run the batch again once the file is complete.");
        }
        const made = await statOrNull(staged);
        // Only a recording without speech may give an empty file.
        if (!made?.isFile() || (!made.size && step.tool !== "transcribe")) {
          throw new ToolError(`${step.tool} finished without saving a result.`, {
            hint: "Run the batch again to retry this file.",
            details: { reason: "incomplete_output" },
          });
        }
        const output = await hashFile(staged);
        const key = keyOf(step.outputPath), earlier = checkpoints.get(key);
        checkpoints.set(key, {
          tool: step.tool, format: step.format ?? null, input: { path: inputPath, ...input }, output, itemDone: false,
          facts: outputFacts(reply, step),
          ...(replacing && { replaces: replacing }),
          ...(reply?.warning && { warning: shortSpeechWarning(reply.warning) }),
        });
        await saveOrStop("running");
        try {
          await publish(staged, step.outputPath, replacing, signal);
          delete checkpoints.get(key).replaces;
        } catch (err) {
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
        // Look at every output first: no slow work for a result that cannot be saved.
        const found = [];
        for (current of planned) {
          const info = await statOrNull(current.outputPath);
          const record = checkpoints.get(keyOf(current.outputPath));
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
            found.push({ record, output: now });
          } else if (record.itemDone === false && now.sha256 === record.replaces) {
            found.push({ record, output: now, retry: true });
          } else throw inTheWay(current.outputPath);
        }
        current = planned[0];
        if (issue === "missing_input") {
          throw inputError(`File not found: ${inputPath}`, "Check the path and try again.", { path: inputPath, reason: issue });
        }
        if (issue === "unreadable_input") {
          throw inputError(`File is not accessible: ${inputPath}`, "Check file permissions and try again.", { path: inputPath, reason: issue });
        }
        if (issue === "unsupported_type") {
          throw inputError(
            `The first step cannot open this file: ${inputPath}`,
            "Use a file type the first step can open, or leave this file out of the batch.",
            { path: inputPath, reason: issue },
          );
        }
        await ensureReadableFile(inputPath);
        // Taken before the hash, so a file still being copied here is noticed.
        let source = inputPath, before = await stat(source), input = await hashFile(source, signal);
        // Check the chain to the last finished result before filling a gap.
        // Rebuilding a discarded intermediate could hide a changed input if
        // it produces identical bytes, even when adding steps to the plan.
        const gap = found.indexOf(null);
        const lastDone = found.findLastIndex(file => file?.record.itemDone);
        let resumeAt = 0;
        if (gap >= 0 && lastDone > gap) {
          const prefix = planned.slice(0, lastDone + 1);
          let previous = input.sha256;
          const intact = prefix.every(step => {
            const record = checkpoints.get(keyOf(step.outputPath));
            if (!record?.itemDone || record.input?.sha256 !== previous || !record.output?.sha256) return false;
            previous = record.output.sha256;
            return true;
          });
          if (!intact) {
            current = planned[lastDone];
            throw inputChanged(current.outputPath);
          }
          item.outputs = prefix.flatMap((step, i) => found[i] ?
            [describeOutput(step, found[i].output)] : []);
          resumeAt = prefix.length;
          source = planned[lastDone].outputPath;
          before = await stat(source);
          input = found[lastDone].output;
        }
        for (let at = resumeAt; at < planned.length; at++) {
          const step = planned[at];
          current = step;
          signal?.throwIfAborted();
          const { record, output: kept } = found[at] ?? {};
          const matches = kept && !found[at].retry && record.input?.sha256 === input.sha256;
          let output = kept;
          if (!matches) {
            // Finished work stays. Only an unfinished item's own leftovers are redone.
            if (kept && record.itemDone !== false) throw inputChanged(step.outputPath);
            if (at === 0 && source === inputPath && !before.size) {
              throw inputError(
                `This file is empty: ${inputPath}`,
                "Give the file contents, then run the same batch again.",
                { path: inputPath, reason: "empty_input" },
              );
            }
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
            if (at && planned[at - 1].tool === "speak" && ["srt", "vtt"].includes(step.format)) {
              const speech = checkpoints.get(keyOf(source));
              // A discarded transcript cannot supply words for new captions.
              const path = at === 1 ? inputPath : planned[at - 2].outputPath;
              const available = at === 1 || item.outputs.at(-2)?.path === path;
              // Spelling out a name keeps the word in the script. Skipping it does not.
              if (available && (!speech.warning || speech.warning === SPELLING_NOTE)) script = { path, sha256: speech.input.sha256 };
            }
            output = await runStep(step, { inputPath: source, input, before, replacing: kept?.sha256, tell, script });
          }
          item.outputs.push(describeOutput(step, output));
          source = step.outputPath;
          before = await stat(source);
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

    await save("running");
    workDir = join(root, workName);
    await mkdir(workDir, { mode: 0o700 });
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
