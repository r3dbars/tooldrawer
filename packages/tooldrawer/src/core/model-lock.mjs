import { mkdir, open, stat, unlink } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

// One writer per public model per cache, including separate stdio servers.
// Each reader checks the cache again after acquiring the lock. No job shares
// another job's AbortSignal, progress handler or mutable inference buffer.
export async function withModelLock(dir, digest, signal, work) {
  await mkdir(dir, { recursive: true });
  const path = join(dir, ".download-" + digest + ".lock");
  let handle;
  while (!handle) {
    signal?.throwIfAborted();
    try {
      handle = await open(path, "wx", 0o600);
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      // Recover abandoned locks. Even after a long system sleep two writers
      // can only publish verified bytes via atomic rename.
      try {
        const info = await stat(path);
        if (Date.now() - info.mtimeMs > 90_000) {
          await unlink(path);
          continue;
        }
      } catch (e) {
        if (e.code === "ENOENT") continue;
        throw e;
      }
      await delay(100, undefined, { signal });
    }
  }
  const heartbeat = setInterval(() => {
    const now = new Date();
    handle.utimes(now, now).catch(() => {});
  }, 10_000);
  heartbeat.unref();
  try {
    signal?.throwIfAborted();
    return await work();
  } finally {
    clearInterval(heartbeat);
    try {
      const owner = await handle.stat();
      const current = await stat(path);
      if (current.ino === owner.ino && current.dev === owner.dev) await unlink(path);
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
    } finally {
      await handle.close();
    }
  }
}
