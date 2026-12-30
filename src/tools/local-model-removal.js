import { dropBlocks } from "./kept-parts.js";
import { inspectModelEntry, readModelInventory } from "./local-model-inventory.js";
import { repairFiles, repairSources } from "./local-model-repair.js";

function fail(code) {
  throw Object.assign(Error("Could not update the model. Refresh storage and try again."), { code });
}

// Both operations use the same allowlist. Even a missing shared file belongs
// to the normal tool loader, never to one tool's private maintenance action.
function plan(entry, snapshots, sources) {
  const targets = [], files = new Map();
  let shared = 0, hasShared = false, repairBytes = 0;
  for (const [url, hit] of entry.hits) {
    const usedElsewhere = [...snapshots.values()].some(other =>
      other !== entry && other.bucket === entry.bucket && other.hits.has(url));
    if (usedElsewhere) {
      hasShared = true;
      if (hit.state !== "missing") shared++;
      continue;
    }
    if (hit.state !== "missing") targets.push(url);
    const source = sources.get(url);
    if (source) {
      files.set(url, source);
      repairBytes += source.pin.bytes;
    }
  }
  return { targets, files, shared, hasShared, repairBytes };
}

// Give one instance to one view. Accept a confirmed inventory ID only.
// FLUX belongs to the image engine and has no Cache Storage snapshot.
export function createModelStorage(options = {}) {
  let snapshot, busy = false;
  const sources = repairSources(options.origin);

  async function listLocalModels() {
    if (busy) fail("busy");
    busy = true;
    snapshot = undefined;
    try {
      snapshot = await readModelInventory(options);
      return snapshot.rows.map(row => {
        const entry = snapshot.snapshots.get(row.id);
        if (!entry || row.state === "unknown" || row.state === "missing")
          return { ...row, canRemove: false, canRepair: false };
        entry.version = options.modelVersion?.(row.id);
        const { targets, files, shared, hasShared, repairBytes } = plan(entry, snapshot.snapshots, sources);
        return { ...row, shared, hasShared, repairBytes, canRemove: !!targets.length, canRepair: !!files.size };
      });
    } finally {
      busy = false;
    }
  }

  async function update(id, repair, { signal, progress } = {}) {
    if (busy) fail("busy");
    const entry = snapshot?.snapshots.get(id);
    if (!entry) fail("unavailable");
    const { storage, snapshots } = snapshot;
    const { bucket, hits } = entry;
    snapshot = undefined;
    if ([...hits.values()].some(hit => hit.state === "unknown")) fail("unknown");
    const { targets, files, shared } = plan(entry, snapshots, sources);
    if (!targets.length && !shared) fail("missing");
    if (repair ? !files.size : !targets.length) fail(shared ? "shared" : "unavailable");

    let changed = false;
    const markChanged = () => { changed = true; };
    busy = true;
    try {
      const locks = options.locks === undefined ? globalThis.navigator?.locks : options.locks;
      if (!locks?.request) fail("unavailable");
      async function idle() {
        if (await options.inUse?.(id)) fail("busy");
        if (entry.version !== options.modelVersion?.(id)) fail("stale");
        if (signal?.aborted) fail("cancelled");
      }
      await idle();
      return await locks.request("td-model-removal:" + bucket, { ifAvailable: true }, async lock => {
        if (!lock) fail("busy");
        if (!await storage.has(bucket)) fail("stale");
        const cache = await storage.open(bucket);
        async function check(url) {
          const now = await inspectModelEntry(cache, bucket, url);
          const before = hits.get(url);
          if (now.state !== before.state || now.bytes !== before.bytes) fail("stale");
        }
        async function beforeWrite(url) {
          await check(url);
          await idle();
        }
        // Cache Storage lacks compare-and-delete. Validate the entire snapshot
        // before changing anything and each key again just before mutation.
        await Promise.all([...hits.keys()].map(check));
        await idle();
        if (repair) return repairFiles({ cache, storage, bucket, files, check: beforeWrite, signal, progress, markChanged });
        for (const url of targets) {
          await beforeWrite(url);
          if (!await cache.delete(url)) fail("stale");
          markChanged();
        }
        // And the kept blocks of a file that never finished (kept-parts.js).
        await dropBlocks(cache, url => !signal?.aborted &&
          entry.version === options.modelVersion?.(id) && files.has(url)).catch(() => {});
        await idle();
        for (const url of targets) {
          if ((await inspectModelEntry(storage, bucket, url)).state !== "missing") fail("stale");
        }
        return { removed: targets.length, shared };
      });
    } catch (error) {
      if (signal?.aborted) fail("cancelled");
      if (repair && error?.name === "QuotaExceededError") fail("quota_exceeded");
      if (["busy", "unavailable", "stale"].includes(error?.code)) throw error;
      fail("unavailable");
    } finally {
      busy = false;
      if (changed) options.onChange?.(id);
    }
  }

  return { listLocalModels, removeModel: (id, callbacks) => update(id, false, callbacks), repairModel: (id, callbacks) => update(id, true, callbacks) };
}
