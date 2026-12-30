import { closeSync, fstatSync, openSync, lstatSync, unlinkSync } from "node:fs";
import { lstat, open, readFile } from "node:fs/promises";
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

const held = new Map();
const sameFile = (a, b) => a && a.dev === b.dev && a.ino === b.ino;

// Free this process's locks when it is about to end without unwinding.
export function releaseModelLocks() {
  for (const [path, handle] of held) {
    // Exit cannot wait for another process to finish a takeover.
    const guard = path.slice(0, -5) + ".reap.lock";
    let fd;
    try {
      if (!path.endsWith(".reap.lock")) fd = openSync(guard, "wx", 0o600);
      if (sameFile(fstatSync(handle.fd), lstatSync(path))) unlinkSync(path);
    } catch { /* busy or already gone */ }
    finally {
      if (fd !== undefined) {
        try { if (sameFile(fstatSync(fd), lstatSync(guard))) unlinkSync(guard); } catch { /* gone */ }
        closeSync(fd);
      }
    }
  }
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

function sameHeartbeat(a, b) {
  return sameFile(a, b) && a.mtimeMs === b.mtimeMs;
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
  function reportWait() {
    if (!waited) onWait?.();
    waited = true;
  }
  let observed, observedAt;
  while (!handle) {
    signal?.throwIfAborted();
    try {
      handle = await open(path, "wx", 0o600);
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      // Recover abandoned locks. Even after a long system sleep two writers
      // can only publish verified bytes via atomic rename.
      try {
        const current = await lstat(path);
        if (!current.isFile()) throw error;
        const now = performance.now();
        // A restart can put the wall clock behind the last heartbeat.
        // Count elapsed time only while the same lock stays unchanged.
        if (!sameHeartbeat(observed, current)) {
          observed = current;
          observedAt = now;
        }
        const age = Math.max(Date.now() - current.mtimeMs, now - observedAt);
        if (lockIsFree(age, await ownerIsGone(path))) {
          // Serialize the check and unlink across processes. A crashed
          // recovery has the same heartbeat and takeover rules.
          await withModelLock(dir, digest + ".reap", signal, async ownsGuard => {
            const latest = await lstat(path);
            signal?.throwIfAborted();
            // A suspended reaper can wake after another process took over.
            // Recheck both names without yielding between the checks and removal.
            if (sameHeartbeat(current, latest) && ownsGuard() && sameHeartbeat(latest, lstatSync(path))) {
              unlinkSync(path);
            }
          }, reportWait);
          continue;
        }
      } catch (e) {
        if (e.code === "ENOENT") continue;
        throw e;
      }
      reportWait();
      await delay(100, undefined, { signal });
    }
  }
  held.set(path, handle);
  // On a full disk the lock stays empty and only its age counts.
  await handle.writeFile(JSON.stringify({ pid: process.pid, host: hostname() })).catch(() => {});
  const heartbeat = setInterval(() => {
    const now = new Date();
    handle.utimes(now, now).catch(() => {});
  }, HEARTBEAT_MS);
  heartbeat.unref();
  const ownsLock = () => sameFile(fstatSync(handle.fd), lstatSync(path));
  try {
    signal?.throwIfAborted();
    return await work(ownsLock);
  } finally {
    clearInterval(heartbeat);
    if (held.get(path) === handle) held.delete(path);
    try {
      const remove = ownsGuard => {
        if (ownsGuard() && ownsLock()) unlinkSync(path);
      };
      // A reaper must finish checking and removing the old owner before
      // cleanup can free the same name for another writer.
      if (digest.endsWith(".reap")) {
        if (ownsLock()) unlinkSync(path);
      } else {
        await withModelLock(dir, digest + ".reap", AbortSignal.timeout(1000), remove);
      }
    } catch {
      // A lock left behind frees itself after STALE_MS. It must not hide how the job ended.
    } finally {
      await handle.close();
    }
  }
}
