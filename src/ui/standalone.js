import { appEl, state, hostNotice, refreshCacheInfo } from "./app.js";
import { modelInUse } from "./model-use.js";
import { button as key, el, line } from "../tools/controls.js";
import { invalidateModelNote } from "./model-note.js";
import { deferModel } from "../tools/model-storage.js";
import { boot } from "./boot.js";
import { watchFolderDrops } from "./folder-drop.js";
import { installModelStorage } from "./model-storage-entry.js";
import { modelRemoved, modelVersion, watchCode } from "./offline.js";
// Help and keyboard actions share a deferred bundle, separate from model code.
const enhancements = import("./craft/commands.js").catch(() => null);
const entryPath = location.pathname;
const guide = document.getElementById("tool-guide");
const task = document.getElementById("search-hero");
const entryTool = guide?.dataset.tool;
const fields = 'title,link[rel=canonical],link[type="text/markdown"],meta[name=description],meta[property^="og:"],meta[name^="twitter:"],script[type="application/ld+json"]';
let current, entry;

// Save the actual server response on the first switch. Back must restore a
// task's own URL, description and schema even if another guide failed to load.
function showEntry(atEntry, name) {
  if (!atEntry && !entry) {
    entry = {
      head: [...document.head.querySelectorAll(fields)].map(el => el.cloneNode(true)),
      body: task && !current?.ready ? [] : [...guide.childNodes],
    };
  } else if (atEntry && entry) {
    document.head.querySelectorAll(fields).forEach(el => el.remove());
    document.head.append(...entry.head);
    guide.replaceChildren(...entry.body);
    entry = null;
  }
  if (!task) return;
  for (const part of document.querySelectorAll("[data-search-page]")) part.hidden = !atEntry;
  const old = document.querySelector("#intro h1, #intro h2");
  const level = atEntry ? "h2" : "h1";
  if (old.localName === level) return;
  const heading = document.createElement(level);
  heading.setAttribute("aria-label", name);
  const focused = old.contains(document.activeElement) && document.activeElement;
  heading.append(...old.childNodes);
  old.replaceWith(heading);
  if (focused) focused.focus({ preventScroll: true });
}

async function syncPage(id, name) {
  if (!guide || (current?.id === id && current.path === location.pathname)) return;
  if (current) {
    const dialog = document.querySelector("#td-commands[open], #tx-help[open]");
    dialog?.close();
    if (dialog) document.getElementById("toolSwitch").focus({ preventScroll: true });
  }
  const atEntry = id === entryTool && location.pathname === entryPath;
  showEntry(atEntry, name);
  const visit = current = { id, path: location.pathname, ready: atEntry && !!guide.firstElementChild };
  guide.dataset.tool = id;
  guide.hidden = true;
  guide.dataset.ready = "";
  const needsHelp = !visit.ready;
  if (needsHelp) guide.innerHTML = '<p role="status">Loading steps…</p>';
  const load = async () => {
    try {
      const src = "/guides.js?v=__GUIDE_VERSION__";
      const module = await import(src);
      const data = await module.loadGuide(id);
      if (current !== visit) return;
      guide.innerHTML = data.html;
      visit.ready = true;
      if (atEntry) guide.querySelector(`li a[href="${entryPath}"]`)?.closest("li").remove();
      else module.updateHead(data, name);
    } catch {
      if (current !== visit) return;
      const link = document.createElement("a");
      link.href = "/" + id;
      link.target = "_blank";
      link.rel = "noopener";
      link.textContent = "Open " + name + " in a new tab";
      guide.replaceChildren("Couldn’t load the steps. ", link);
    }
  };
  if (!atEntry) {
    // Never offer the previous tool's address or details while offline.
    const canonical = document.querySelector("link[rel=canonical]");
    const url = canonical.href = new URL("/" + id, canonical.href).href;
    const markdown = document.querySelector('link[type="text/markdown"]');
    if (markdown) markdown.href = url + ".md";
    document.title = name + " | ToolDrawer";
    document.querySelector('meta[property="og:url"]').content = url;
    document.querySelector('meta[property="og:title"]').content = document.title;
    document.querySelectorAll('meta[name="twitter:title"], meta[name="twitter:description"]').forEach(el => el.remove());
    document.querySelectorAll('meta[name=description], meta[property="og:description"], meta[property^="og:image"]').forEach(el => el.content = "");
    document.querySelector('script[type="application/ld+json"]').textContent = "{}";
    load();
  }
  const controls = await enhancements;
  if (current !== visit) return;
  guide.hidden = !controls && atEntry && needsHelp;
  controls?.layoutGuide(id, guide, atEntry && needsHelp ? load : null);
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

// One dialog at a time: inside How it works, the question takes the button's place.
state.askHere = (button, title, text, yes, no) => {
  const help = button.closest("dialog[open]");
  return help && new Promise(resolve => {
    const box = el("div", "studio ask-here"), done = answer => {
      help.removeEventListener("close", closed);
      box.remove();
      button.hidden = false;
      if (help.open) button.focus({ preventScroll: true });
      resolve(answer);
    };
    const closed = () => done(false), keep = key(no, closed);
    box.setAttribute("role", "group");
    box.setAttribute("aria-label", title);
    box.append(el("strong", "", title), el("p", "note", text), line(keep, key(yes, () => done(true))));
    help.addEventListener("close", closed);
    button.hidden = true;
    button.after(box);
    keep.focus();
  });
};

// Listen before the first tool opens and starts a worker.
watchCode();
watchFolderDrops(state, hostNotice);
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
    const storage = createModelStorage({ ...options, inUse, modelVersion, onChange: modelRemoved });
    return {
      listLocalModels: storage.listLocalModels,
      async removeModel(id, callbacks) {
        const result = await storage.removeModel(id, callbacks);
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
