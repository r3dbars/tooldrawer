// Shell start-up: pick the first tool from the URL, apply links that carry
// text or a video, and wire the page-wide listeners.
// app.js owns the tools, the switcher and the drawer.
import { startMetrics, reportError, control } from "./metrics.js";
import { watchCapabilities } from "../telemetry/capabilities.js";
import { searchPageTool } from "../search-paths.js";
import { tryChunkReload, clearChunkReloadGuard } from "./chunk-recovery.js";
import { directoryBuild } from "../edition.js";
import { TOOL_REGISTRY, toolById, toolByPath, loadTool, ensureCatalog, catalogReady } from "../tools/registry.js";
import { releaseAll } from "../tools/warm.js";
import { setupTapeKeys } from "./tape-keys.js";
import { closest } from "./closest.js";
import { restoreToolFocus } from "./focus.js";
import { tick, setupSound } from "./sfx.js";
import { FALLBACK_ORIGIN, escapeHtml, site } from "./drawer.js";
import {
  state,
  setHost,
  appEl,
  switchBtn,
  switchIconEl,
  drawerList,
  drawerSearchBox,
  drawerBrowse,
  standaloneBar,
  loadStage,
  copyText,
  refreshCacheInfo,
  canWriteUrl,
  syncTitle,
  syncUrl,
  hostNotice,
  keepsRecording,
  setActiveTab,
  showOpening,
  syncSwitcher,
  clearRecovery,
  showToolLoadRecovery,
  withToolCode,
  ensureTool,
  stopActiveTool,
  openDrawer,
  closeDrawer,
  clearDownloads,
  showLibrary,
  setupDrawer,
} from "./app.js";

const topbarEl = document.getElementById("topbar");
const clearCacheBtn = document.getElementById("clearCacheBtn");
const dropzoneEl = document.getElementById("dropzone");

function initialTab() {
  const q = new URLSearchParams(window.location.search).get("tab");
  if (q && toolById(q)) return { id: q, explicit: true };
  if (directoryBuild && location.pathname === "/claude/home") return { id: "home", explicit: true };
  const byPath = toolByPath(directoryBuild ? location.pathname.replace(/^\/claude/, "") : location.pathname);
  if (byPath) return { id: byPath.id, explicit: true };
  // A task page (src/search-paths.js) opens its tool without changing the address.
  const task = !directoryBuild && toolById(searchPageTool(location.pathname));
  if (task) return { id: task.id, explicit: true };
  return { id: TOOL_REGISTRY[0].id, explicit: false };
}

// New links keep scripts in the fragment. Accept older query links too.
function applyQueryPrefill(route) {
  const params = new URLSearchParams(window.location.search);
  const fragment = new URLSearchParams(window.location.hash.slice(1));
  if (directoryBuild) return;
  const text = fragment.get("text") ?? params.get("text");
  const article = fragment.has("n") && route.id === "voice";
  if (article || fragment.has("text") || params.has("text")) {
    const clean = new URL(location.href);
    clean.searchParams.delete("text");
    if (article || fragment.has("text")) clean.hash = "";
    try { history.replaceState(history.state, "", clean); } catch { /* restricted host */ }
  }
  if (article && (!fragment.has("text") || text.length > 8000 || String(text.length) !== fragment.get("n"))) {
    hostNotice("The article link was shortened. Copy the full text from chat to listen.", true);
    return;
  }
  const voice = params.get("voice");
  if (!(text && text.trim()) && !voice) return;
  const args = {};
  if (text && text.trim()) args.text = text.slice(0, 8000);
  if (voice) args.voice = voice.trim();
  withToolCode("voice", () => {
    if (!route.explicit || route.id === "voice") setActiveTab("voice", false, { updateUrl: false });
    ensureTool("voice")?.applyInput?.(args);
  });
}

// ---------- Page-wide drop to transcribe (standalone) ----------
function setupPageDrop() {
  if (!dropzoneEl) return;
  let depth = 0;
  const hasFiles = (e) => Array.from(e.dataTransfer?.types || []).includes("Files");
  const hide = () => {
    depth = 0;
    dropzoneEl.classList.remove("show");
  };

  window.addEventListener("dragenter", (e) => {
    if (!hasFiles(e) || state.modalOpen) return;
    e.preventDefault();
    if (state.drawerOpen) closeDrawer({ restoreFocus: false });
    const label = state.mountedTools.get(state.activeTab)?.acceptFiles ? toolById(state.activeTab).label : toolById("transcribe")?.label ?? "Speech to Text";
    dropzoneEl.querySelector("strong").textContent = "Drop to open in " + label;
    depth++;
    dropzoneEl.classList.add("show");
  });
  window.addEventListener("dragover", (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
  });
  window.addEventListener("dragleave", (e) => {
    if (!hasFiles(e)) return;
    depth = Math.max(0, depth - 1);
    if (!depth) dropzoneEl.classList.remove("show");
  });
  // A tool may handle a drop itself and stop it reaching the page, for
  // example a reference photo dropped onto an already open video.
  window.addEventListener("drop", hide, true);
  window.addEventListener("drop", (e) => {
    if (!hasFiles(e)) return;
    // The Transcribe hero handles its own drops and calls preventDefault first.
    const handledByHero = e.defaultPrevented;
    e.preventDefault();
    if (handledByHero || state.modalOpen || state.drawerOpen) return;
    const file = e.dataTransfer?.files?.[0];
    if (!file) return;
    const active = state.mountedTools.get(state.activeTab);
    control("app.page_drop", { tool: active?.acceptFiles ? state.activeTab : "transcribe", count: e.dataTransfer.files.length });
    if (active?.acceptFiles) return active.acceptFiles([...e.dataTransfer.files], { via: "drop" });
    withToolCode("transcribe", () => {
      if (state.activeTab !== "transcribe") setActiveTab("transcribe", true);
      state.mountedTools.get("transcribe")?.acceptFiles([file], { via: "drop" });
    });
  });
  // On capture, because a tool may keep a drop for itself and stop it here.
  window.addEventListener("drop", hide, true);
  window.addEventListener("blur", hide);
}

function restoreLibraryFocus(traversal) {
  // The website has a separate directory page with its own Back handler.
  if (typeof __SITE_BUILD__ !== "undefined") return;
  if (!directoryBuild || !state.standalone || state.activeTab !== "home") return;
  // Picking a tool parks focus on the switcher. A hidden panel can also
  // still own focus until the browser has laid out the library again.
  const active = document.activeElement;
  const previous = active === switchBtn || active?.closest("main[hidden]") ? active : null;
  restoreToolFocus(appEl.querySelectorAll(".lib-open"), { traversal, previous });
}

let addDialog;

function setupStandalone(installAddDialog) {
  state.standalone = true;
  document.body.classList.add("standalone");
  for (const tool of state.mountedTools.values()) tool.onStandaloneReady?.();
  topbarEl.hidden = directoryBuild;
  standaloneBar.hidden = directoryBuild;

  clearCacheBtn.addEventListener("click", () => clearDownloads(clearCacheBtn));

  if (installAddDialog) addDialog = installAddDialog({ state, copyText, escapeHtml, canWriteUrl, closeDrawer, toolById, tick });
  else if (!directoryBuild) {
    // A detached MCP resource opened as its own document uses the web setup.
    for (const button of document.querySelectorAll("[data-open-add]")) {
      button.removeAttribute("aria-haspopup");
      button.onclick = () => {
        control("app.add_open");
        location.assign(FALLBACK_ORIGIN + "/#add");
      };
    }
  }
  setupPageDrop();
  restoreLibraryFocus(false);
  // Follow related links in the current drawer so Back restores unsaved work.
  document.getElementById("tool-guide")?.addEventListener("click", event => {
    if (event.defaultPrevented || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = closest(event.target, "a[href]");
    if (!link || link.origin !== location.origin || link.target) return;
    const open = (tool) => {
      control("app.guide_link", { tool: tool.id });
      if (!keepsRecording(tool.id)) setActiveTab(tool.id);
      window.scrollTo(0, 0);
      switchBtn.focus({ preventScroll: true });
    };
    const tool = toolByPath(link.pathname);
    if (tool) {
      event.preventDefault();
      return open(tool);
    }
    if (!catalogReady() && /^\/[a-z0-9-]+$/.test(link.pathname)) {
      event.preventDefault();
      ensureCatalog().then(() => {
        const loaded = toolByPath(link.pathname);
        if (loaded) open(loaded);
        else location.assign(link.href);
      }, () => location.assign(link.href));
    }
  });
  window.addEventListener("popstate", () => {
    const go = () => {
      const id = initialTab().id;
      const leavingPanel = site && (state.drawerOpen || document.activeElement?.closest("main[data-panel]"));
      if (state.drawerOpen) closeDrawer({ restoreFocus: false });
      if (state.modalOpen) addDialog?.close();
      if (site && state.pendingTab) {
        state.pendingTab = null;
        showOpening();
      }
      if (keepsRecording(id)) return syncUrl(state.activeTab); // Back stays on this tool, so its address does too.
      if (id !== state.activeTab) {
        setActiveTab(id, false, { updateUrl: false });
        if (leavingPanel) switchBtn.focus({ preventScroll: true });
        restoreLibraryFocus(true);
      }
      syncTitle(id);
    };
    if (!catalogReady() && !toolByPath(location.pathname) && !toolById(searchPageTool(location.pathname))) {
      ensureCatalog().then(go, () => location.reload());
      return;
    }
    go();
  });

  if (toolByPath(window.location.pathname) || searchPageTool(window.location.pathname) || new URLSearchParams(window.location.search).has("tab")) {
    syncTitle(state.activeTab);
  }
  if (window.location.hash === "#drawer" && !state.modalOpen) openDrawer();
  // Earlier homepages parked a dropped recording here for Transcribe. Nothing
  // writes it now, so remove any file one left behind.
  try { indexedDB.deleteDatabase("tooldrawer-handoff"); } catch {}
  window.addEventListener("hashchange", () => {
    state.mountedTools.get(state.activeTab)?.onHashChange?.();
    const fields = new URLSearchParams(location.hash.slice(1));
    if (fields.has("text")) applyQueryPrefill(initialTab());
  });
  // Header layout shifts once the standalone chrome appears.
  requestAnimationFrame(() => {
    state.mountedTools.get(state.activeTab)?.onResize?.();
  });
}

function setupResizeObservers() {
  const onResize = () => {
    state.mountedTools.get(state.activeTab)?.onResize?.();
    if (state.modalOpen) addDialog?.resize();
  };
  if (typeof ResizeObserver !== "undefined") {
    new ResizeObserver(onResize).observe(appEl);
  } else {
    window.addEventListener("resize", onResize);
  }
  if (document.fonts?.ready) {
    document.fonts.ready.then(onResize);
  }
}

export async function boot(host, { syncPage, connectHost, grokVoice, installAddDialog }) {
  setupTapeKeys();
  state.syncPage = syncPage;
  state.grokVoice = grokVoice;
  const app = setHost(host);
  const embedded = app && window.self !== window.top;
  startMetrics(embedded ? "panel" : "app", !!embedded);
  // One capability snapshot per page, after the first reported tool open.
  watchCapabilities();
  document.getElementById("allToolsLink").hidden = embedded || directoryBuild;
  for (const parent of [switchIconEl, drawerList]) {
    parent.addEventListener("error", e => {
      if (e.target instanceof HTMLImageElement) e.target.hidden = true;
    }, true);
  }
  if (!embedded && !catalogReady()) {
    const q = new URLSearchParams(window.location.search).get("tab");
    const needFull = (q && !toolById(q)) ||
      (!toolByPath(location.pathname) && !toolById(searchPageTool(location.pathname)));
    if (needFull) await ensureCatalog().catch(err => reportError("network", err, { err_site: "lazy_chunk" }));
  }
  const tabHint = embedded && new URLSearchParams(location.search).get("tab");
  const hinted = tabHint && toolById(tabHint);
  const route = embedded ? { id: hinted ? hinted.id : TOOL_REGISTRY[0].id } : initialTab();
  state.activeTab = route.id;
  syncSwitcher(route.id);
  let loaded = true;
  if (site) showOpening(route.id);
  try {
    await loadTool(route.id);
    clearChunkReloadGuard({ embedded });
  } catch (err) {
    loaded = false;
    if (site) showOpening();
    reportError(loadStage(err, "network"), err, { tool: route.id });
    if (tryChunkReload(err, { embedded })) return;
  }
  setupSound({ defaultOn: typeof __SITE_BUILD__ !== "undefined" || route.id === "voice" || route.id === "transcribe", volume: .85 });
  if (loaded) {
    setActiveTab(route.id, false, { updateUrl: false });
  } else {
    showToolLoadRecovery(route.id, {
      embedded,
      switching: false,
      onRetry: () => {
        clearRecovery();
        setActiveTab(route.id, false, { updateUrl: false });
      },
    });
  }
  window.addEventListener("pagehide", () => {
    stopActiveTool();
    releaseAll();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) releaseAll();
  });
  window.addEventListener("pageshow", event => {
    if (event.persisted) {
      state.mountedTools.get(state.activeTab)?.onActivate?.();
      restoreLibraryFocus(true);
    }
  });
  window.addEventListener("paste", event => {
    if (event.defaultPrevented || closest(event.target, "input,textarea,select,[contenteditable]")) return;
    if (state.modalOpen || state.drawerOpen || document.querySelector("dialog[open]")) return;
    const accept = toolById(state.activeTab)?.accept?.split(",") ?? [];
    const files = Array.from(event.clipboardData?.files || []).filter(({ type, name }) => {
      if (!type || type === "application/octet-stream") {
        const ext = /\.(jpe?g|png|webp|heic|heif)$/i.exec(name)?.[1].toLowerCase();
        if (!ext) return false;
        type = "image/" + (ext === "jpg" ? "jpeg" : ext);
      }
      return type.startsWith("image/") && (accept.includes("image/*") || accept.includes(type));
    });
    if (!files.length) return;
    event.preventDefault();
    control("app.page_paste", { tool: state.activeTab, count: files.length });
    state.mountedTools.get(state.activeTab)?.acceptFiles(files, { via: "paste" });
  });
  setupDrawer();
  setupResizeObservers();
  if (typeof __SITE_BUILD__ === "undefined" && (embedded || directoryBuild)) {
    const brand = appEl.querySelector(".hd .brand");
    const home = document.createElement("button");
    home.className = "brand";
    home.type = "button";
    home.setAttribute("aria-label", "Open ToolDrawer home");
    home.dataset.tdControl = "app.home";
    home.title = "All tools, favorites and recent tools";
    home.append(...brand.childNodes);
    brand.replaceWith(home);
    home.onclick = () => {
      if (state.activeTab === "home" || keepsRecording("home")) return;
      state.chosePanel = true;
      state.panelRevision++;
      if (directoryBuild && state.standalone) history.pushState(null, "", "/claude/home");
      showLibrary();
    };
    if (embedded && !directoryBuild) {
      // The picker over Text to Speech also leads to favorites and privacy.
      const libraryBtn = document.createElement("button");
      libraryBtn.type = "button";
      libraryBtn.className = "dr-library";
      libraryBtn.textContent = "Library";
      libraryBtn.setAttribute("aria-label", "Open ToolDrawer home library");
      libraryBtn.dataset.tdControl = "app.library";
      libraryBtn.onclick = home.onclick;
      drawerSearchBox.after(libraryBtn);
    }
  }
  if (embedded) {
    connectHost(app, { state, setActiveTab, closeDrawer, stopActiveTool, hostNotice, drawerBrowse });
  } else {
    if (loaded) applyQueryPrefill(route);
    setupStandalone(installAddDialog);
  }

  if (!embedded) await refreshCacheInfo();
}
