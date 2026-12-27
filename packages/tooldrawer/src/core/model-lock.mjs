import { unlinkSync } from "node:fs";
import { open, readFile, stat, unlink } from "node:fs/promises";
import { hostname } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { ensureCacheDir, sweepCacheDebris } from "./cache-dir.mjs";

const HEARTBEAT_MS = 1000;
// A lock whose process is gone is free after two missed heartbeats. Host names
// and pids can repeat across containers that share a cache, so a missing pid
// alone is not enough. A lock nobody can vouch for is free after 30 seconds.
const GONE_MS = 2000, STALE_MS = 30_000;

export const MODEL_LOCK = Object.freeze({ HEARTBEAT_MS, GONE_MS, STALE_MS });

const held = new Set();

// Free this process's locks when it is about to end without unwinding.
export function releaseModelLocks() {
  for (const path of held) try { unlinkSync(path); } catch { /* already gone */ }
  held.clear();
}

async function ownerIsGone(path) {
  try {
    const { pid, host } = JSON.parse(await readFile(path, "utf8"));
    if (host !== hostname() || !Number.isInteger(pid) || pid <= 0) return false;
    process.kill(pid, 0);
    return false;
  } catch (e) {
    return e.code === "ESRCH";
  }
}

// One writer per public model per cache, including separate stdio servers.
// Each reader checks the cache again after acquiring the lock. No job shares
// another job's AbortSignal, progress handler or mutable inference buffer.
function lockIsFree(age, gone) {
  return age > STALE_MS || (age > GONE_MS && gone);
}

export async function withModelLock(dir, digest, signal, work, onWait) {
  if (typeof digest !== "string" || !digest || /[\\/]/.test(digest)) {
    throw Object.assign(new Error("Invalid model lock id."), { code: "ERR_INVALID_ARG_VALUE" });
  }
  await ensureCacheDir(dir);
  await sweepCacheDebris(dir);
  const path = join(dir, ".download-" + digest + ".lock");
  let handle, waited = false;
  while (!handle) {
    signal?.throwIfAborted();
    try {
      handle = await open(path, "wx", 0o600);
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      // Recover abandoned locks. Even after a long system sleep two writers
      // can only publish verified bytes via atomic rename.
      try {
        const age = Date.now() - (await stat(path)).mtimeMs;
        if (lockIsFree(age, await ownerIsGone(path))) {
          await unlink(path);
          continue;
        }
      } catch (e) {
        if (e.code === "ENOENT") continue;
        throw e;
      }
      if (!waited) onWait?.();
      waited = true;
      await delay(100, undefined, { signal });
    }
  }
  held.add(path);
  // On a full disk the lock stays empty and only its age counts.
  await handle.writeFile(JSON.stringify({ pid: process.pid, host: hostname() })).catch(() => {});
  const heartbeat = setInterval(() => {
    const now = new Date();
    handle.utimes(now, now).catch(() => {});
  }, HEARTBEAT_MS);
  heartbeat.unref();
  try {
    signal?.throwIfAborted();
    return await work();
  } finally {
    clearInterval(heartbeat);
    held.delete(path);
    try {
      const owner = await handle.stat();
      const current = await stat(path);
      if (current.ino === owner.ino && current.dev === owner.dev) await unlink(path);
    } catch {
      // A lock left behind frees itself after STALE_MS. It must not hide how the job ended.
    } finally {
      await handle.close();
    }
  }
}
