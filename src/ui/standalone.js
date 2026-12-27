import { appEl, state, refreshCacheInfo } from "./app.js";
import { modelInUse } from "./model-use.js";
import { invalidateModelNote } from "./model-note.js";
import { deferModel } from "../tools/model-storage.js";
import { boot } from "./boot.js";
import { installModelStorage } from "./model-storage-entry.js";
import { watchCode } from "./offline.js";
// Help and keyboard actions share a deferred bundle, separate from model code.
const enhancements = import("./craft/commands.js").catch(() => null);
let active;
// A task page keeps its own title, headline and notes only while its tool is open.
const taskTitle = document.querySelector("#search-hero") && document.title;
const taskPath = location.pathname;

// The first guide is server-rendered. Fetch other guides only on a switch.
async function syncPage(id, name) {
  active = id;
  const guide = document.getElementById("tool-guide");
  if (!guide) return;
  guide.hidden = true;
  if (guide.dataset.tool !== id) {
    const src = "/guides.js?v=__GUIDE_VERSION__";
    const module = await import(src).catch(() => null);
    if (active !== id) return;
    const ok = module && await Promise.resolve(module.updateGuide(guide, id, name)).then(() => true, () => false);
    if (active !== id) return;
    if (!ok) document.title = id + " | ToolDrawer";
  }
  const controls = await enhancements;
  if (active !== id) return;
  for (const part of document.querySelectorAll("[data-search-page]")) part.hidden = part.dataset.searchPage !== id;
  if (taskTitle && location.pathname === taskPath && guide.dataset.tool === id) {
    document.title = taskTitle;
    guide.querySelector(`li a[href="${taskPath}"]`)?.closest("li").remove();
  }
  guide.hidden = guide.dataset.tool !== id;
  controls?.layoutGuide(id, guide);
}

// Most visits only use a tool. Load the connection instructions and their
// dialog on demand, including links that open directly to a specific host.
function installAddDialog(options) {
  let dialog, pending;
  const buttons = document.querySelectorAll("[data-open-add]");
  async function open(host) {
    if (dialog) return dialog.open(host);
    if (pending) return;
    const request = pending = new AbortController();
    const cancel = () => request.abort();
    const listen = { signal: request.signal };
    window.addEventListener("popstate", cancel, listen);
    window.addEventListener("keydown", e => { if (e.key === "Escape") cancel(); }, listen);
    for (const button of buttons) button.setAttribute("aria-busy", "true");
    try {
      const module = await import("./add-modal.js");
      if (request.signal.aborted) return;
      dialog = module.createAddDialog(options);
      dialog.open(host);
    } catch {
      if (request.signal.aborted) return;
      // Preserve unsaved work even if an old tab requests an expired chunk.
      const message = document.createElement("div");
      message.setAttribute("role", "alert");
      const link = document.createElement("a");
      link.href = "/#add" + (host ? "-" + host : "");
      link.target = "_blank";
      link.rel = "noopener";
      link.textContent = "Open setup in a new tab";
      message.append("Couldn’t load setup. ", link);
      document.getElementById("intro").append(message);
      for (const button of buttons) button.onclick = () => link.click();
    } finally {
      cancel();
      pending = null;
      for (const button of buttons) button.removeAttribute("aria-busy");
    }
  }
  for (const button of buttons) button.onclick = () => open();
  const direct = /^#add(?:-(claude|chatgpt))?$/.exec(location.hash);
  if (direct) open(direct[1]);
  return { close: () => dialog?.close(), resize: () => dialog?.resize() };
}

// Listen before the first tool opens and starts a worker.
watchCode();
boot(null, { syncPage, installAddDialog,
});

// Each open gets its own confirmation snapshot. The image engine owns OPFS
// removal, and caption files are shared with the video editor.
installModelStorage({
  async load() {
    const { createModelStorage } = await import("../tools/local-model-removal.js");
    const options = typeof __FLUX_BETA__ !== "undefined" && __FLUX_BETA__
      ? { fluxBeta: true, inspectFlux: (await import("../tools/flux-inventory.js")).inspectFlux }
      : {};
    const inUse = () => modelInUse(state, appEl);
    const storage = createModelStorage({ ...options, inUse });
    return {
      listLocalModels: storage.listLocalModels,
      async removeModel(id) {
        const result = await storage.removeModel(id);
        deferModel(id);
        invalidateModelNote(id);
        // Only release an idle engine. A full clear can discard finished audio.
        const voice = ["kokoro", "kitten08", "kitten", "phonon"].includes(id);
        const selected = document.getElementById("v-voiceMeta")?.dataset.engine || "kokoro";
        const tool = voice && selected !== id ? null : state.mountedTools.get(voice ? "voice" : id);
        if (tool && !await inUse()) {
          if (tool.releaseModel) await tool.releaseModel();
          else if (id === "transcribe") tool.clearCache?.();
        }
        await refreshCacheInfo();
        return result;
      },
      async repairModel(id, callbacks) {
        try { return await storage.repairModel(id, callbacks); }
        finally { await refreshCacheInfo(); }
      },
    };
  },
});

enhancements.then(module => module?.install()).catch(() => {});
