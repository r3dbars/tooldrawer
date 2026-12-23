// Where a video tool writes its finished video: a file in the browser's private
// storage, so a long export never sits in memory. Each file has its own name and a
// lock this page holds while the file is still wanted. Whatever a closed or crashed
// page left behind has no lock.
import { BufferTarget, StreamTarget } from "mediabunny";

const DAY = 864e5;

// `folderName` is the tool's own, and studio.js looks there for leftovers.
export function scratchFolder(folderName, streaming = {}) {
  const holds = new Map();
  const folder = async create => (await navigator.storage.getDirectory()).getDirectoryHandle(folderName, { create });
  const lockName = name => folderName + "/" + name;
  const hold = name => new Promise(ready => {
    if (!navigator.locks) return ready();
    navigator.locks.request(lockName(name), () => {
      ready();
      return new Promise(free => holds.set(name, free));
    }).catch(ready);
  });

  // With the name of a finished file, deletes it: call this once the video is no
  // longer needed. Without one, deletes what other visits left.
  async function clear(name) {
    try {
      const place = await folder(false);
      if (name) {
        holds.get(name)?.();
        holds.delete(name);
        return await place.removeEntry(name);
      }
      for await (const [old, handle] of place.entries()) {
        // Exports take the lock before creating their unique file. Query after
        // seeing the entry so a concurrent save in another tab is protected.
        const wanted = navigator.locks
          ? (await navigator.locks.query()).held.some(lock => lock.name === lockName(old))
          : Date.now() - (await handle.getFile()).lastModified < DAY;
        if (!wanted) await place.removeEntry(old).catch(() => {});
      }
    } catch { /* No storage here, or nothing in it. */ }
  }

  // The next file to write. Without storage its name is null, and the video sits in
  // memory instead.
  // A download may still be reading the file on pagehide. Let the browser
  // release locks at unload and the next visit sweep any leftover exports.
  async function create() {
    let name;
    try {
      const place = await folder(true);
      name = crypto.randomUUID();
      await hold(name);
      const handle = await place.getFileHandle(name, { create: true }), writer = await handle.createWritable();
      return {
        name,
        target: new StreamTarget(new WritableStream({
          write: chunk => writer.write({ type: "write", data: chunk.data, position: chunk.position }),
          close: () => writer.close(),
          abort: () => writer.abort().catch(() => {}),
        }), { chunked: true, ...streaming }),
        result: async type => new Blob([await handle.getFile()], { type }),
        async discard() {
          await writer.abort().catch(() => {});
          await clear(name);
        },
      };
    } catch {
      if (name) await clear(name);
      const target = new BufferTarget();
      return { name: null, target, result: async type => new Blob([target.buffer], { type }), async discard() {} };
    }
  }
  return { clear, create };
}
