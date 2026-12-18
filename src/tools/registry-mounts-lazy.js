import { TOOL_REGISTRY, toolById } from "./registry.js";

// Split website builds use this in place of registry-mounts.js (see
// scripts/build-html.mjs): no tool module or intent search is in the first
// bundle, and loadTool fetches one family of tools on first use.

export const mountFor = () => null;
export const intentOf = () => null;

const loads = new Map();
export function loadTool(id) {
  const def = toolById(id);
  if (!def || def.mount) return Promise.resolve();
  const kind = id === "voice" ? "voice" : id === "transcribe" || id === "youtube" ? "transcribe" : "studio";
  if (!loads.has(kind)) {
    const p =
      kind === "voice"
        ? import("./voice.js").then((m) => {
            const v = toolById("voice");
            if (v) v.mount = m.createVoiceTool;
          })
        : kind === "transcribe"
          ? import("./transcribe.js").then((m) => {
              for (const k of ["transcribe", "youtube"]) {
                const t = toolById(k);
                if (t) t.mount = m.createTranscribeTool;
              }
            })
          : import("./studio.js").then((m) => {
              for (const t of TOOL_REGISTRY) {
                if (t.id !== "voice" && t.id !== "transcribe" && t.id !== "youtube") t.mount = (opts) => m.mountDrawer(t, opts);
              }
            });
    loads.set(
      kind,
      p.catch((err) => {
        loads.delete(kind);
        throw err;
      }),
    );
  }
  return loads.get(kind);
}
