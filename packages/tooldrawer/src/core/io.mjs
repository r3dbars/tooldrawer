import { createHash, randomUUID } from "node:crypto";
import { createReadStream, fstatSync, statSync } from "node:fs";
import { access, constants, link, lstat, mkdir, open, rename, rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, parse, resolve } from "node:path";
import { setImmediate as nextTurn } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { inputError, ToolError } from "./errors.mjs";
import { step } from "./stage.mjs";

export function sha256(data) {
  let input = data;
  if (data instanceof ArrayBuffer) {
    input = new Uint8Array(data);
  } else if (ArrayBuffer.isView(data) && !(data instanceof Uint8Array)) {
    input = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  return createHash("sha256").update(input).digest("hex");
}

/** Hash a whole file in pieces, so a long video never fills the memory. */
export async function hashFile(path, signal) {
  const hash = createHash("sha256");
  let bytes = 0;
  for await (const piece of createReadStream(path, { highWaterMark: 2 ** 20, signal })) {
    hash.update(piece);
    bytes += piece.length;
  }
  return { sha256: hash.digest("hex"), bytes };
}

// A synchronous inference can keep a cancellation waiting in the job worker's
// message queue. Let it run while the result is still a private temporary file.
async function beforePublish(signal) {
  await nextTurn();
  signal.throwIfAborted();
}

// Internal integrity failure. The cache layer translates it to a public error.
class IntegrityError extends Error {
  code = "hash_mismatch";
}

export async function atomicWriteFile(filePath, data, { mode = 0o600, preserveMode = false, signal, beforeCommit, publish = rename, digest, sync = false } = {}) {
  const target = resolve(filePath);
  const dir = dirname(target);
  await mkdir(dir, { recursive: true });
  const tmp = join(dir, `.${basename(target)}.${process.pid}.${randomUUID()}.tmp`);
  let handedOff = false;
  try {
    const file = await open(tmp, "wx", preserveMode ? 0o600 : mode);
    try {
      await file.writeFile(data);
      // Creation applies the umask. Restore existing permissions before publishing the replacement.
      if (preserveMode) await file.chmod(mode);
      if (sync) await file.sync().catch(() => {});
    } finally {
      await file.close();
    }
    if (digest) {
      const got = await hashFile(tmp, signal);
      if (got.sha256 !== digest) {
        throw new IntegrityError("Temporary file failed its integrity check.");
      }
    }
    if (signal) await beforePublish(signal);
    if (beforeCommit) await beforeCommit();
    signal?.throwIfAborted();
    await publish(tmp, target);
    handedOff = true;
    return target;
  } finally {
    if (!handedOff) {
      await rm(tmp, { force: true }).catch(() => {});
    }
  }
}

/** A path as people and agents write it: relative, from the home folder (~/), or a file:// link. */
export function localPath(value) {
  if (/^~[\\/]/.test(value)) return join(homedir(), value.slice(2));
  if (!/^file:\/\//i.test(value)) {
    // A long-lived agent can outlive the folder it launched us from. Never
    // guess a replacement directory, which might contain a different file.
    try {
      return resolve(value);
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
      throw inputError("The start folder is no longer available.", "Use an absolute path or restart ToolDrawer in the new folder.");
    }
  }
  try {
    return fileURLToPath(value);
  } catch {
    throw inputError(`Not a link to a file on this computer: ${value}`, "Pass the path itself, such as /home/you/photo.jpg.");
  }
}

async function statOrNull(filePath, inspect = stat) {
  try {
    return await inspect(filePath);
  } catch (err) {
    if (err?.code === "ENOENT" || err?.code === "ENOTDIR") return null;
    throw err;
  }
}

function sameFileStats(a, b) {
  return Boolean(a && b && a.dev === b.dev && a.ino === b.ino);
}

const folderAsFileError = (target) =>
  inputError(`Output path is a directory: ${target}`, "Pass a file path, not a directory.", { path: target });

function outputExistsError(target) {
  return inputError(
    `Output file already exists: ${target}`,
    "Choose a new output path, or pass --overwrite (CLI) / overwrite: true (MCP) to replace it.",
    { path: target },
  );
}

async function checkOutputTarget(target, { overwrite, inputPaths }) {
  const targetStat = await statOrNull(target);
  if (!targetStat) return null;
  if (targetStat.isDirectory()) throw folderAsFileError(target);
  for (const input of [inputPaths].flat()) {
    if (typeof input !== "string" || !input.trim()) continue;
    if (sameFileStats(targetStat, await statOrNull(resolve(input)))) {
      throw inputError(
        "The output path is the input file.",
        "Write to a new path so the original stays as it was until you have checked the copy.",
        { path: target },
      );
    }
  }
  return overwrite ? null : targetStat;
}

const FOLDER_CODES = new Set(["EACCES", "EPERM", "EROFS", "ENOENT", "ENOTDIR", "EEXIST"]);
// Name the folder when `err` says it cannot be written; keep any other error.
const folderError = (err, dir) => FOLDER_CODES.has(err?.code)
  ? inputError(`Cannot save in this folder: ${dir}`, "Choose an output path in a folder you can write to.", { path: dir })
  : err;

// The output folder may not exist yet, so check the nearest one that does.
export async function assertOutputFolder(dir) {
  try {
    let nearest = dir, found;
    while (!(found = await statOrNull(nearest)) && dirname(nearest) !== nearest) nearest = dirname(nearest);
    if (!found?.isDirectory()) throw Object.assign(new Error("not a folder"), { code: "ENOTDIR" });
    await access(nearest, constants.W_OK | constants.X_OK);
  } catch (err) {
    throw folderError(err, dir);
  }
}

/**
 * Fail early, before any slow work, when a tool would write over its input
 * (compared by device and inode, so symlinks and hard links count), over an
 * existing file without `overwrite` or in a folder it cannot write to.
 * Returns the resolved target path.
 */
export async function assertOutputPathAllowed(filePath, { overwrite = false, inputPaths = [] } = {}) {
  const target = localPath(filePath);
  try {
    if (await checkOutputTarget(target, { overwrite, inputPaths })) throw outputExistsError(target);
  } catch (err) {
    throw folderError(err, dirname(target));
  }
  await assertOutputFolder(dirname(target));
  return target;
}

/** Write a tool's result with the same guards as assertOutputPathAllowed.
 * A group can take ownership of the temporary file until all outputs are ready. */
export function writeOutputFile(filePath, data, { overwrite = false, inputPaths = [], mode = 0o600, signal, beforeCommit, stage } = {}) {
  return step("output", async () => {
    signal?.throwIfAborted();
    const target = await assertOutputPathAllowed(filePath, { overwrite, inputPaths });
    try {
      const publish = stage ?? (overwrite ? rename : (tmp, to) => publishNew(tmp, to, signal));
      return await atomicWriteFile(target, data, { mode, signal, beforeCommit, publish });
    } catch (err) {
      throw folderError(err, dirname(target));
    }
  });
}

const unsupportedLink = err => ["ENOTSUP", "EOPNOTSUPP", "ENOSYS"].includes(err?.code);
const entry = path => lstat(path, { bigint: true });
const sameVersion = (a, b) => sameFileStats(a, b) && a.size === b.size &&
  a.mtimeNs === b.mtimeNs && a.mode === b.mode;
const changedOutput = target => inputError(`The output changed while saving: ${target}`,
  "Check the changed file and choose a different output path before retrying.");

const readFlags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;

// A fresh destination is visible while it is being copied. An edit during
// writeFile could otherwise become our baseline for both success and cleanup.
// Check even a partial write against the corresponding prefix of the source.
async function matchesPrefix(source, path, version) {
  if (!version.size) return true;
  const reader = await open(path, readFlags);
  try {
    if (!sameVersion(version, await reader.stat({ bigint: true }))) return false;
    const expected = Buffer.allocUnsafe(64 * 1024), actual = Buffer.allocUnsafe(expected.length);
    for (let at = 0; at < Number(version.size);) {
      const length = Math.min(expected.length, Number(version.size) - at);
      const a = await source.read(expected, 0, length, at);
      const b = await reader.read(actual, 0, length, at);
      const n = Math.min(a.bytesRead, b.bytesRead);
      if (!n || !expected.subarray(0, n).equals(actual.subarray(0, n))) return false;
      at += n;
    }
    return true;
  } finally {
    await reader.close();
  }
}

async function copyBytes(source, copy, original, signal, preserve) {
  const buffer = Buffer.allocUnsafe(64 * 1024);
  signal?.throwIfAborted();
  for (let left = Number(original.size); left > 0;) {
    const { bytesRead } = await source.read(buffer, 0, Math.min(left, buffer.length));
    if (!bytesRead) break;
    await copy.writeFile(buffer.subarray(0, bytesRead));
    signal?.throwIfAborted();
    left -= bytesRead;
  }
  if (preserve) {
    await copy.chmod(Number(original.mode & 0o777n));
    await copy.utimes(Number(original.atimeNs) / 1e9, Number(original.mtimeNs) / 1e9);
  }
}

// Opening the destination exclusively protects a competing creator even on
// drives without hard links. Never remove an entry whose ownership is unclear.
async function copyExclusive(from, to, original, signal, preserve) {
  signal?.throwIfAborted();
  const source = await open(from, readFlags);
  let opened = false, version;
  try {
    try {
      if (!sameVersion(original, await source.stat({ bigint: true }))) throw changedOutput(from);
      const copy = await open(to, "wx", 0o600);
      opened = true;
      try {
        try {
          if ((await copy.stat({ bigint: true })).size !== 0n) throw changedOutput(to);
        } catch (err) {
          // A path lookup alone could mistake another writer's empty file for ours.
          const initial = fstatSync(copy.fd, { bigint: true });
          if (initial.size === 0n) version = initial;
          throw err;
        }
        try {
          await copyBytes(source, copy, original, signal, preserve);
        } finally {
          // Keep this snapshot through sync and close, even if either fails.
          const written = await copy.stat({ bigint: true });
          if (written.size <= original.size && (preserve || await matchesPrefix(source, to, written))) version = written;
        }
        if (!version) throw changedOutput(to);
        if (version.size !== original.size) throw new ToolError(preserve ?
          "Could not make a complete backup of the previous export." : "Could not save the complete file.");
        signal?.throwIfAborted();
        await copy.sync();
        signal?.throwIfAborted();
      } finally {
        await copy.close();
      }
    } finally {
      await source.close();
    }
    if (!sameVersion(original, await entry(from))) throw changedOutput(from);
    if (!sameVersion(version, await entry(to))) throw changedOutput(to);
    return version;
  } catch (err) {
    if (opened) {
      try {
        const current = await statOrNull(to, entry);
        if (current) {
          if (!sameVersion(version, current)) throw changedOutput(to);
          await rm(to, { force: true });
        }
      } catch {
        throw new OutputRecoveryError("The copy could not be confirmed.", {
          code: err.code === "ENOSPC" ? "ENOSPC" : "error",
          hint: `Check ${to} before retrying. It may be incomplete or have changed during the save.`, cause: err,
        });
      }
    }
    throw err;
  }
}

async function publishNew(tmp, target, signal, conflict = outputExistsError) {
  let copied;
  try {
    await link(tmp, target);
  } catch (err) {
    if (err?.code === "EEXIST") throw conflict(target);
    if (!unsupportedLink(err)) throw err;
    try {
      copied = await copyExclusive(tmp, target, await entry(tmp), signal, false);
    } catch (error) {
      if (error.code === "EEXIST") throw conflict(target);
      throw error;
    }
  }
  await rm(tmp, { force: true }).catch(() => {});
  return copied;
}

// Reserve the previous bytes without copying a large video where possible.
// Only a completed backup is eligible for rollback.
async function backupOutput(file, signal) {
  const { target, original } = file;
  const backup = join(dirname(target), `.tooldrawer-${randomUUID()}.bak`);
  try {
    await link(target, backup);
  } catch (err) {
    if (!unsupportedLink(err) || !original.isFile() || !constants.O_NOFOLLOW) throw err;
    await copyExclusive(target, backup, original, signal, true);
  }
  file.backup = backup;
}

export class OutputRecoveryError extends ToolError {}

// Compare each entry again immediately before replacing it. Node has no
// conditional rename/unlink, so another process can still race the last
// check and syscall. Size and mtime cannot detect edits that preserve both.
export function withOutputGroup({ overwrite, signal }, write) {
  return step("output", async () => {
    const files = [];
    const stage = async (tmp, target) => {
      const original = overwrite ? await statOrNull(target, entry) : null;
      files.push({ tmp, target, original, identity: await entry(tmp) });
    };
    try {
      const result = await write(stage);
      // The final successful publication completes the group.
      for (const file of files.slice(0, -1)) {
        signal?.throwIfAborted();
        if (file.original) await backupOutput(file, signal);
      }
      for (const file of files) {
        const { tmp, target, original } = file;
        signal?.throwIfAborted();
        if (original) {
          if (!sameVersion(original, await statOrNull(target, entry))) throw changedOutput(target);
          signal?.throwIfAborted();
          await rename(tmp, target);
        } else {
          const conflict = overwrite ? changedOutput : outputExistsError;
          file.identity = await publishNew(tmp, target, signal, conflict) ?? file.identity;
        }
        file.published = true;
      }
      return result;
    } catch (err) {
      const unrestored = [];
      for (const file of files.reverse()) {
        if (!file.published) continue;
        try {
          if (!sameVersion(file.identity, await entry(file.target))) throw changedOutput(file.target);
          if (file.backup) await rename(file.backup, file.target);
          else await rm(file.target);
        } catch {
          unrestored.push(file.backup ? `Previous copy of ${file.target} is at ${file.backup}` : `Check ${file.target}`);
          file.backup = null;
        }
      }
      if (unrestored.length) {
        const hint = err instanceof OutputRecoveryError ? err.hint : "Check the files before retrying.";
        throw new OutputRecoveryError("Some files could not be restored.", {
          hint: `${hint} ${unrestored.join(". ")}`, cause: err,
        });
      }
      throw err;
    } finally {
      for (const file of files) {
        if (!file.published) await rm(file.tmp, { force: true }).catch(() => {});
        if (file.backup) await rm(file.backup, { force: true }).catch(() => {});
      }
    }
  });
}

// A failure here reports stage `input_read` in diagnostics (stage.mjs).
export function ensureReadableFile(filePath) {
  return step("input_read", () => readableFile(filePath));
}

async function readableFile(filePath) {
  if (typeof filePath !== "string" || !filePath.trim()) {
    throw inputError("Input file path is required.", "Provide a path to an existing file.");
  }
  const absPath = localPath(filePath);
  let info;
  try {
    info = await stat(absPath);
  } catch (err) {
    if (err?.code === "ENOENT") {
      throw inputError(`File not found: ${filePath}`, "Check the file path and try again.", {
        path: absPath,
      });
    }
    if (err?.code === "EACCES" || err?.code === "EPERM") {
      throw inputError(`File is not accessible: ${filePath}`, "Check file permissions and try again.", {
        path: absPath,
      });
    }
    throw inputError(`Cannot stat file: ${filePath} (${err?.message || err})`, "Check the path and permissions.", {
      path: absPath,
    });
  }

  if (info.isDirectory()) {
    throw inputError(`Expected a file, got a directory: ${filePath}`, "Provide a path to a regular file.", {
      path: absPath,
    });
  }
  if (!info.isFile()) {
    throw inputError(`Path is not a regular file: ${filePath}`, "Provide a path to a regular file.", {
      path: absPath,
    });
  }

  try {
    await access(absPath, constants.R_OK);
  } catch {
    throw inputError(`File is not readable: ${filePath}`, "Check file permissions and try again.", {
      path: absPath,
    });
  }

  return absPath;
}

const isFolder = (path) => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

/** The file type a path ends in, or undefined. "v1.2" and "3 p.m" are names, not file types. */
export const fileType = (path) => /\.([a-z][a-z0-9]{1,4})$/i.exec(path)?.[1].toLowerCase();

/**
 * Where a tool saves its one file type: the path asked for, or
 * <input name><suffix>.<ext> beside the input. A path without a file type gets
 * the right one; another file type is an error that names the path to use.
 */
export function resolveOutputPath(inputPath, outputPath, ext, suffix = "") {
  const asked = typeof outputPath === "string" ? outputPath.trim() : "";
  if (!asked) {
    const { dir, name } = parse(inputPath);
    return join(dir, `${name}${suffix}.${ext}`);
  }
  const target = localPath(asked);
  if (isFolder(target) || /[\\/]$/.test(asked)) throw folderAsFileError(target);
  const type = fileType(target);
  if (!type) return `${target}.${ext}`;
  if (type === ext) return target;
  throw inputError(
    `This tool saves ${ext.toUpperCase()} files, not ${type.toUpperCase()}.`,
    `Use ${asked.slice(0, -type.length)}${ext} as the output path.`,
    { path: target },
  );
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes === 0) return "0 B";
  const sign = bytes < 0 ? "-" : "";
  let value = Math.abs(bytes);
  const units = ["B", "KB", "MB", "GB", "TB"];
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  if (unit === 0) return `${sign}${Math.round(value)} B`;
  const precision = value >= 10 ? 1 : 2;
  const text = value
    .toFixed(precision)
    .replace(/\.0+$/, "")
    .replace(/(\.\d*[1-9])0+$/, "$1");
  return `${sign}${text} ${units[unit]}`;
}

export function stderrLog(message, { quiet = false } = {}) {
  if (quiet) return;
  const text = String(message ?? "");
  process.stderr.write(text.endsWith("\n") ? text : `${text}\n`);
}
