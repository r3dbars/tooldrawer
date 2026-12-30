// Where downloaded models live. A file of its own, because assets.mjs reports
// through diagnostics.mjs and both of them need the folder.
import { constants } from "node:fs";
import { access, mkdir, readdir, stat, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";

// A leftover temp or interrupted download older than this is abandoned. Live
// writes of large files can take minutes, so this is not a heartbeat.
export const CACHE_ABANDONED_MS = 7 * 86_400_000;
const CACHE_DIR_MODE = 0o700;

const PART_RE = /^\.download-[0-9a-f]{64}\.part$/;
const TMP_RE = /^\..+\.(\d+)\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.tmp$/;

export function getCacheDir() {
  const explicit = process.env.TOOLDRAWER_CACHE_DIR?.trim();
  if (explicit) return resolve(explicit);
  const xdg = process.env.XDG_CACHE_HOME?.trim();
  if (xdg) return resolve(xdg, "tooldrawer");
  return join(homedir(), ".cache", "tooldrawer");
}

// True when `filePath` is `dir` or a file inside it. A sibling whose name only
// starts with the cache path must not count.
export function isInsideDir(dir, filePath) {
  const rel = relative(resolve(dir), resolve(filePath));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

// Create the cache folder if needed, then check it is a writable directory.
// Existing permissions are left as they are; only a new folder gets 0o700.
export async function ensureCacheDir(dir = getCacheDir()) {
  const target = resolve(dir);
  try {
    await mkdir(target, { recursive: true, mode: CACHE_DIR_MODE });
  } catch (err) {
    if (err.code !== "EEXIST") throw err;
  }
  const info = await stat(target);
  if (!info.isDirectory()) {
    throw Object.assign(new Error("The model cache is not a folder."), { code: "ENOTDIR" });
  }
  await access(target, constants.W_OK | constants.X_OK);
  return target;
}

// Remove crash leftovers: atomic-write temps and interrupted `.part` files.
// Lock files are left for withModelLock, which knows about heartbeats and hosts.
export async function sweepCacheDebris(dir, { now = Date.now(), abandonedMs = CACHE_ABANDONED_MS, includeParts = true } = {}) {
  for (const name of await readdir(dir).catch(() => [])) {
    const part = includeParts && PART_RE.test(name);
    const tmp = TMP_RE.exec(name);
    if (!part && !tmp) continue;
    if (tmp && Number(tmp[1]) === process.pid) continue;
    const path = join(dir, name);
    const info = await stat(path).catch(() => null);
    if (!info?.isFile()) continue;
    const age = now - info.mtimeMs;
    // A write can finish after the sweep began. Fractional mtimes can
    // also be newer than Date.now(). Only explicit clearing ignores age.
    if (abandonedMs === 0 || age >= abandonedMs) await unlink(path).catch(() => {});
  }
}
