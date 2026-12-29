import { toolById, ensureCatalog, catalogReady, loadNeed } from "./registry.js";

// Split website builds use this in place of registry-mounts.js (see
// scripts/build-html.mjs): no tool module is in the first
// bundle, and loadTool fetches only the active tool's code on first use.

export const mountFor = () => null;

let studioLoad = null;
const loads = new Map();

export function loadTool(id) {
  const existing = toolById(id);
  if (existing?.mount) return Promise.resolve();
  const key = id === "voice" || id === "transcribe" ? id : "tool:" + id;
  if (!loads.has(key)) {
    const p = (async () => {
      // A directory row names the destination but cannot mount a panel.
      if ((!existing || existing.directoryOnly) && !catalogReady()) await ensureCatalog();
      const def = toolById(id);
      if (!def || def.mount) return;
      if (((typeof __FLUX_DEV__ !== "undefined" && __FLUX_DEV__) ||
        (typeof __FLUX_BETA__ !== "undefined" && __FLUX_BETA__)) && id === "generate-image") {
        def.mount = (await import("./generate-image.js")).createImageTool;
        return;
      }
      if (id === "voice") {
        const m = await import("./voice.js");
        def.mount = m.createVoiceTool;
        return;
      }
      if (id === "transcribe") {
        const m = await import("./transcribe.js");
        def.mount = m.createTranscribeTool;
        return;
      }
      studioLoad ??= import("./studio.js").catch((err) => {
        studioLoad = null;
        throw err;
      });
      const [studio, needMod] = await Promise.all([
        studioLoad,
        loadNeed(id),
      ]);
      if (needMod?.default) studio.registerNeed?.(id, needMod.default);
      def.mount = (opts) => studio.mountDrawer(def, opts);
    })();
    loads.set(
      key,
      p.catch((err) => {
        loads.delete(key);
        throw err;
      }),
    );
  }
  return loads.get(key);
}
