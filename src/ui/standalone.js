import { boot } from "./app.js";
let active, storageEl, storageDetails, guideEl;

// Keep the full guide available without JS. Fold audio guides below the player once it loads.
function foldAudioGuide(guide) {
  if (!["voice", "transcribe", "youtube"].includes(guide.dataset.tool)) return;
  const heading = guide.querySelector(":scope > h2");
  if (!heading) return;
  const details = document.createElement("details");
  const summary = document.createElement("summary");
  summary.append(heading);
  details.append(summary, ...guide.childNodes);
  guide.append(details);
}

// The first guide is server-rendered. Fetch other guides only on a switch.
async function syncPage(id, name) {
  active = id;
  storageEl ??= document.querySelector("#standaloneBar .sb-left");
  if (storageEl) {
    const parent = storageEl.parentElement;
    const audio = id === "voice" || id === "transcribe" || id === "youtube";
    if (audio && parent?.tagName === "DETAILS") {
      parent.open = false;
    } else if (audio) {
      if (!storageDetails) {
        storageDetails = document.createElement("details");
        const summary = document.createElement("summary");
        summary.textContent = "Storage";
        storageDetails.append(summary);
      }
      // Reopen the audio tools with Storage collapsed, like a freshly built expander.
      storageDetails.open = false;
      storageEl.replaceWith(storageDetails);
      storageDetails.append(storageEl);
    } else if (parent?.tagName === "DETAILS") {
      parent.replaceWith(storageEl);
    }
  }
  const guide = (guideEl ??= document.getElementById("tool-guide"));
  if (!guide) return;
  guide.hidden = guide.dataset.tool !== id;
  if (!guide.hidden) return foldAudioGuide(guide);
  const src = "/guides.js?v=__GUIDE_VERSION__";
  const module = await import(src).catch(() => null);
  if (active !== id) return;
  if (!module) {
    document.title = id + " | ToolDrawer";
    return;
  }
  module.updateGuide(guide, id, name);
  foldAudioGuide(guide);
}

async function mountTabAudio(options) {
  if (!navigator.mediaDevices?.getDisplayMedia || !window.MediaRecorder ||
      !/Chrome\//.test(navigator.userAgent) || /Android/.test(navigator.userAgent)) return;
  return (await import("./tab-audio.js")).mountTabAudio(options);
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

boot(null, { syncPage, mountTabAudio, installAddDialog,
  loadSiteSearch: () => import("./atelier/switch-search.js"),
});

// Optional enhancements load after the working panel, independently of model code.
import("./craft/commands.js").then(({ install }) => install()).catch(() => {});
