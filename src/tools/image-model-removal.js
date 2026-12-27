// Clear cache on the website, in every build: a computer that saved the image
// model during a beta must still be able to delete it after the beta ends.
// The engine keeps each model in a folder of its own, named klein- and its
// revision or package. Never touch anything else in the site's private files.
const owned = /^klein-(?:[a-f0-9]{40}|q[48]-[a-f0-9]{16})$/;

async function folders(opfs) {
  const root = await opfs.getDirectory(), found = [];
  for await (const [name, handle] of root.entries())
    if (handle.kind === "directory" && owned.test(name)) found.push([name, handle]);
  return { root, found };
}

async function size(folder) {
  let bytes = 0;
  for await (const handle of folder.values())
    bytes += handle.kind === "directory" ? await size(handle) : (await handle.getFile()).size;
  return bytes;
}

// null means nothing is saved. Read only, so it can run before the question.
// NaN bytes mean files that could not be measured, which still count as saved.
export async function savedImageModel(opfs = globalThis.navigator?.storage) {
  if (!opfs?.getDirectory) return null;
  const { found } = await folders(opfs);
  if (!found.length) return null;
  let bytes = 0;
  for (const [, folder] of found) bytes += await size(folder).catch(() => NaN);
  return bytes === 0 ? null : { bytes };
}

// Call only after the person agreed. The engine holds this lock through every
// check, download and picture, in any tab. Never wait for it or go around it.
export async function removeImageModel({ opfs = globalThis.navigator?.storage, locks = globalThis.navigator?.locks } = {}) {
  await locks.request("td-klein", { ifAvailable: true }, async lock => {
    if (!lock) throw Object.assign(Error("The image model is in use."), { code: "busy" });
    const { root, found } = await folders(opfs);
    for (const [name] of found) {
      try {
        await root.removeEntry(name, { recursive: true });
      } catch (error) {
        if (error.name !== "NotFoundError") throw error;
      }
    }
  });
}
