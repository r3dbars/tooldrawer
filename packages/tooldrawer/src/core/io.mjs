import { createHash, randomUUID } from "node:crypto";
import { access, constants, mkdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join, parse, resolve } from "node:path";
import { inputError } from "./errors.mjs";

export function sha256(data) {
  let input = data;
  if (data instanceof ArrayBuffer) {
    input = new Uint8Array(data);
  } else if (ArrayBuffer.isView(data) && !(data instanceof Uint8Array)) {
    input = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  return createHash("sha256").update(input).digest("hex");
}

export async function atomicWriteFile(filePath, data, { mode = 0o600 } = {}) {
  const target = resolve(filePath);
  const dir = dirname(target);
  await mkdir(dir, { recursive: true });
  const tmp = join(dir, `.${basename(target)}.${process.pid}.${randomUUID()}.tmp`);
  let renamed = false;
  try {
    await writeFile(tmp, data, { flag: "wx", mode });
    await rename(tmp, target);
    renamed = true;
    return target;
  } finally {
    if (!renamed) {
      await rm(tmp, { force: true }).catch(() => {});
    }
  }
}

export async function ensureReadableFile(filePath) {
  if (typeof filePath !== "string" || !filePath.trim()) {
    throw inputError("Input file path is required.", "Provide a path to an existing file.");
  }
  const absPath = resolve(filePath);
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

export function resolveOutputPath(inputPath, outOpt, defaultExt, suffix = "") {
  if (typeof outOpt === "string" && outOpt.trim()) {
    return resolve(outOpt);
  }

  const ext = defaultExt ? `.${String(defaultExt).replace(/^\.+/, "")}` : "";
  const suf = suffix ? String(suffix) : "";

  if (typeof inputPath === "string" && inputPath.trim()) {
    const absInput = resolve(inputPath);
    const { dir, name } = parse(absInput);
    return join(dir, `${name}${suf}${ext}`);
  }

  return join(process.cwd(), `output${suf}${ext}`);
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
