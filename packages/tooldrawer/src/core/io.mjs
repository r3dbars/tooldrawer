import { createHash, randomUUID } from "node:crypto";
import { createReadStream, statSync } from "node:fs";
import { access, constants, link, lstat, mkdir, open, rename, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, parse, resolve } from "node:path";
import { setImmediate as nextTurn } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { inputError } from "./errors.mjs";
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

export async function atomicWriteFile(filePath, data, { mode = 0o600, preserveMode = false, signal, beforeCommit } = {}) {
  const target = resolve(filePath);
  const dir = dirname(target);
  await mkdir(dir, { recursive: true });
  const tmp = join(dir, `.${basename(target)}.${process.pid}.${randomUUID()}.tmp`);
  let renamed = false;
  try {
    const file = await open(tmp, "wx", preserveMode ? 0o600 : mode);
    try {
      await file.writeFile(data);
      // Creation applies the umask. Restore existing permissions before publishing the replacement.
      if (preserveMode) await file.chmod(mode);
    } finally {
      await file.close();
    }
    if (signal) await beforePublish(signal);
    if (beforeCommit) await beforeCommit();
    await rename(tmp, target);
    renamed = true;
    return target;
  } finally {
    if (!renamed) {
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

async function statOrNull(filePath) {
  try {
    return await stat(filePath);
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

/**
 * Write a tool's result file with the same guards as assertOutputPathAllowed.
 * beforeCommit can publish a primary result while this companion is still
 * staged. If that fails the companion never appears under its final name.
 */
export function writeOutputFile(filePath, data, { overwrite = false, inputPaths = [], mode = 0o600, signal, beforeCommit } = {}) {
  // A failure here reports stage `output` in diagnostics (stage.mjs).
  return step("output", async () => {
    signal?.throwIfAborted();
    const target = await assertOutputPathAllowed(filePath, { overwrite, inputPaths });
    try {
      return await (overwrite ? atomicWriteFile : atomicCreateFile)(target, data, { mode, signal, beforeCommit });
    } catch (err) {
      // Access checks can be wrong on network and sandboxed folders.
      throw folderError(err, dirname(target));
    }
  });
}

// Like atomicWriteFile, but fails with EEXIST-style input error instead of
// replacing a file that appears between the existence check and the write.
async function atomicCreateFile(target, data, { mode, signal, beforeCommit }) {
  const dir = dirname(target);
  await mkdir(dir, { recursive: true });
  const tmp = join(dir, `.${basename(target)}.${process.pid}.${randomUUID()}.tmp`);
  try {
    await writeFile(tmp, data, { flag: "wx", mode });
    if (signal) await beforePublish(signal);
    if (beforeCommit) await beforeCommit();
    try {
      await link(tmp, target);
    } catch (err) {
      if (err?.code === "EEXIST") throw outputExistsError(target);
      // Filesystems without hard links: fall back to check-then-rename.
      if (await lstat(target).then(() => true, () => false)) throw outputExistsError(target);
      signal?.throwIfAborted();
      await rename(tmp, target);
    }
    return target;
  } finally {
    await rm(tmp, { force: true }).catch(() => {});
  }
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
