import manifest from "../../public/flux/manifest.json" with { type: "json" };
import { imageGenerator } from "./image-generator-meta.js";

// The engine can fetch a manifest and create empty files on inspect. Inventory
// only checks the bundled revision's sizes under the same lock. Even a complete
// set needs the engine's receipts and block checks before it is ready.
export async function inspectFlux({ opfs, locks } = {}) {
  const pins = Object.values(manifest.files);
  const row = {
    id: imageGenerator.id, label: imageGenerator.model, usedBy: [imageGenerator.name],
    stored: 0, total: pins.reduce((total, pin) => total + pin.bytes, 0), state: "unknown",
  };
  try {
    if (locks === undefined) locks = globalThis.navigator?.locks;
    return await locks.request("td-klein", { ifAvailable: true }, async lock => {
      if (!lock) return row;
      if (opfs === undefined) opfs = globalThis.navigator?.storage;
      const root = await opfs.getDirectory();
      let dir;
      try {
        dir = await root.getDirectoryHandle("klein-" + manifest.revision);
      } catch (error) {
        if (error.name === "NotFoundError") return { ...row, state: "missing" };
        throw error;
      }
      let stored = 0;
      for (const pin of pins) {
        try {
          const handle = await dir.getFileHandle(pin.sha256);
          const file = await handle.getFile();
          if (!Number.isSafeInteger(file.size) || file.size < 0) return row;
          stored += Math.min(file.size, pin.bytes);
        } catch (error) {
          if (error.name !== "NotFoundError") throw error;
        }
      }
      const state = !stored ? "missing" : stored < row.total ? "partial" : "unchecked";
      return { ...row, stored, state };
    });
  } catch {
    return row;
  }
}
