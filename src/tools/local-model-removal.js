import { inspectModelEntry, readModelInventory } from "./local-model-inventory.js";

function fail(code) {
  throw Object.assign(Error("Could not remove the model. Refresh storage and try again."), { code });
}

// Give one instance to one view. The view must confirm before calling
// removeModel(id). Never take a cache name, key or list of files from the UI.
// FLUX belongs to the image engine and has no Cache Storage snapshot.
export function createModelStorage(options = {}) {
  let snapshot, busy = false;

  async function listLocalModels() {
    if (busy) fail("busy");
    busy = true;
    snapshot = undefined;
    try {
      snapshot = await readModelInventory(options);
      return snapshot.rows;
    } finally {
      busy = false;
    }
  }

  async function removeModel(id) {
    if (busy) fail("busy");
    const entry = snapshot?.snapshots.get(id);
    if (!entry) fail("unavailable");
    const { storage, snapshots } = snapshot;
    const { bucket, hits } = entry;
    snapshot = undefined;
    const targets = [];
    let shared = 0;
    for (const [url, hit] of hits) {
      if (hit.state === "unknown") fail("unknown");
      if (hit.state === "missing") continue;
      const usedElsewhere = [...snapshots.values()].some(other =>
        other !== entry && other.bucket === bucket && other.hits.has(url));
      if (usedElsewhere) shared++;
      else targets.push(url);
    }
    if (!targets.length) fail(shared ? "shared" : "missing");

    busy = true;
    try {
      const locks = options.locks === undefined ? globalThis.navigator?.locks : options.locks;
      if (!locks?.request) fail("unavailable");
      return await locks.request("td-model-removal:" + bucket, { ifAvailable: true }, async lock => {
        if (!lock) fail("busy");
        if (!await storage.has(bucket)) fail("stale");
        const cache = await storage.open(bucket);
        async function check(url) {
          const now = await inspectModelEntry(cache, bucket, url);
          const before = hits.get(url);
          if (now.state !== before.state || now.bytes !== before.bytes) fail("stale");
        }
        // Validate the entire snapshot before deleting anything. Cache Storage
        // lacks compare-and-delete, so also check each key just before deletion.
        await Promise.all([...hits.keys()].map(check));
        for (const url of targets) {
          await check(url);
          if (!await cache.delete(url)) fail("stale");
        }
        for (const url of targets) {
          if ((await inspectModelEntry(storage, bucket, url)).state !== "missing") fail("stale");
        }
        return { removed: targets.length, shared };
      });
    } catch (error) {
      if (["busy", "unavailable", "stale"].includes(error?.code)) throw error;
      fail("unavailable");
    } finally {
      busy = false;
    }
  }

  return { listLocalModels, removeModel };
}
