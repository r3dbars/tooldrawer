import { transcribe as transcriptIcon } from "./atelier/icons.json";
import { browseTools } from "./browse-tools.js";
import { opened, startMetrics, metric, outcome, reporting, reportError, control } from "./metrics.js";
import { classifyError, errorFields } from "../telemetry/vocab.js";
import { classifyIntent } from "../tools/intent-category.js";
import { assetBase } from "../tools/asset-base.js";
import { remember } from "./recent-tools.js";
import { setOutcomeSink, outcomeContext } from "./run-outcome.js";
import { getIntentHelpers, loadIntentHelpers, getLibrary, loadLibrary } from "./app-extras.js";
import { diagnostics } from "../tools/capabilities.js";
import { watchCapabilities } from "../telemetry/capabilities.js";
import { websiteIcon } from "../website.js";
import { directoryBuild } from "../edition.js";
import { searchPageTool } from "../search-paths.js";
import {
  TOOL_REGISTRY,
  TOOL_CATEGORIES,
  startingTools,
  toolById,
  toolByPath,
  toolInCategory,
  toolMatchesQuery,
  loadTool,
} from "../tools/registry.js";
import { validVideoId, videoUrl } from "../youtube.js";
import { browserLink } from "../tools/controls.js";
import { setupTapeKeys } from "./tape-keys.js";
import { closest } from "./closest.js";
import { tick, setupSound } from "./sfx.js";
import { tryChunkReload, clearChunkReloadGuard, renderChunkRecovery } from "./chunk-recovery.js";

const SITE_TITLE = "ToolDrawer \u00b7 Free local AI tools";
// Used only when the page is opened from a non-web origin (file://, about:srcdoc).
const FALLBACK_ORIGIN = "https://tooldrawer.app";

let app;

const appEl = document.getElementById("app");
const switchBtn = document.getElementById("toolSwitch");
const switchNameEl = document.getElementById("toolSwitchName");
const switchIconEl = document.getElementById("toolSwitchIcon");
const switchKbdEl = document.getElementById("toolSwitchKbd");
const drawerEl = document.getElementById("toolDrawer");
const drawerSheet = document.getElementById("drawerSheet");
const drawerSearch = document.getElementById("drawerSearch");
const drawerSearchBox = document.getElementById("drawerSearchBox");
const drawerCats = document.getElementById("drawerCats");
const drawerList = document.getElementById("drawerList");
const drawerCount = document.getElementById("drawerCount");
const drawerBrowse = document.getElementById("drawerBrowse");
const panelsEl = document.getElementById("tool-panels");
const statusTextEl = document.getElementById("statusText");
const topbarEl = document.getElementById("topbar");
const introEl = document.getElementById("intro");
const standaloneBar = document.getElementById("standaloneBar");
const cacheInfoEl = document.getElementById("cacheInfo");
const clearCacheBtn = document.getElementById("clearCacheBtn");
const dropzoneEl = document.getElementById("dropzone");
const state = {
  connected: false,
  standalone: false,
  activeTab: TOOL_REGISTRY[0].id,
  mountedTools: new Map(),
  nudged: false,
  modalOpen: false,
  drawerOpen: false,
  drawerQuery: "",
  drawerIntent: null,
  suggestions: [],
  drawerCat: "all",
  drawerKb: -1,
  drawerLastFocus: null,
};

const IS_MAC = /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || "");
const SHORTCUT_LABEL = IS_MAC ? "\u2318K" : "Ctrl K";

// Only the active tool and visible drawer rows should request artwork.
const toolIcon = id => {
  const src = (site ? "" : assetBase) + websiteIcon(id);
  return `<img alt="" width="64" height="64" loading="lazy" decoding="async" src="${src}">`;
};

// Telemetry for the shell. Fixed labels only; reportError and control never throw.
// A lazy chunk that fails to import is a network failure; anything else that
// rejects while restoring a handoff or clearing storage is a storage failure.
const loadStage = (err, other = "ui") => classifyError(err) === "module_load_failed" ? "network" : other;
const lazyFailed = (tool, other = "network") => (err) => reportError(loadStage(err, other), err, tool ? { tool } : {});
// handoff.js reports its own storage failures, so only a chunk that failed to load is reported here.
const chunkFailed = (err) => { if (classifyError(err) === "module_load_failed") reportError("network", err); };
// Same classification as reportHostError in host-input.js, which only the panel loads.
function hostFailed(err, data) {
  try {
    const message = typeof err?.message === "string" ? err.message : "";
    const code = err == null ? "host_refused"
      : err.code === -32001 || /timed? ?out/i.test(message) ? "host_timeout"
      : err.code === -32601 || /method not found|not supported|unsupported/i.test(message) ? "host_unsupported"
      : undefined;
    reportError("host", !code ? err : err ? { name: err.name, message, status: err.status, code }
      : { name: "Error", message: "Host refused the request", code }, data);
  } catch {}
}

const escapeHtml = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

function setStatusHtml(html) {
  statusTextEl.innerHTML = html;
}

function setBusy(on) {
  appEl.classList.toggle("busy", Boolean(on));
}

async function copyText(text) {
  let clipboardError;
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (err) {
    // Fall through to the legacy path (non-secure contexts, some iframes).
    clipboardError = err;
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.cssText = "position:fixed;top:0;left:0;opacity:0;pointer-events:none";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    if (!ok) reportError("ui", clipboardError, { tool: state.activeTab });
    return ok;
  } catch (err) {
    reportError("ui", clipboardError || err, { tool: state.activeTab });
    return false;
  }
}

async function refreshCacheInfo() {
  if (!cacheInfoEl) return;
  try {
    const est = await navigator.storage.estimate();
    const mb = (est.usage || 0) / 1e6;
    cacheInfoEl.textContent =
      mb < 1 ? "Local cache: empty" : mb >= 1000 ? `Local cache: ${(mb / 1000).toFixed(1)} GB` : `Local cache: ${mb.toFixed(0)} MB`;
  } catch (err) {
    // A sandboxed card with an opaque origin may not read storage estimates.
    // That is expected there: record it without counting it as an error.
    if (globalThis.origin === "null") metric("lifecycle", "storage_blocked", errorFields(err));
    else reportError("storage", err);
    cacheInfoEl.textContent = "Local cache";
  }
}

function canSendContext() {
  if (typeof __SITE_BUILD__ !== "undefined") return false;
  const formats = state.connected && app.getHostCapabilities()?.updateModelContext;
  return !!(formats?.text || formats?.structuredContent);
}

async function sendSilentContext({ summary, structured }) {
  if (typeof __SITE_BUILD__ !== "undefined") return false;
  if (!canSendContext()) return false;
  const report = outcome("host");
  try {
    // Silent handoff: adds context for the model without posting a chat message.
    const formats = app.getHostCapabilities().updateModelContext;
    const params = {
      ...(formats.text && { content: [{ type: "text", text: summary }] }),
      ...(formats.structuredContent && { structuredContent: structured }),
    };
    const result = await app.updateModelContext(params, { timeout: 15000 });
    if (result.isError) hostFailed(null, { tool: state.activeTab });
    // Each update replaces the panel's context, so a later run outcome keeps this share.
    else state.shared = params;
    report(result.isError ? "context_failed" : "context_sent");
    return !result.isError;
  } catch (err) {
    hostFailed(err, { tool: state.activeTab });
    report("context_failed");
    return false;
  }
}

// How a run ended, as fixed labels (run-outcome.js). Silent where the host
// cannot take model context; the result itself still needs Send to chat.
async function sendRunOutcome(outcome) {
  if (typeof __SITE_BUILD__ !== "undefined") return;
  if (!canSendContext()) return;
  const params = outcomeContext(outcome, app.getHostCapabilities().updateModelContext, state.shared);
  if (!params) return;
  try {
    await app.updateModelContext(params, { timeout: 15000 });
  } catch {}
}
if (typeof __SITE_BUILD__ === "undefined") setOutcomeSink(sendRunOutcome, { isTool: id => !!toolById(id) });

// ---------- Routing (standalone only writes the URL) ----------
function canWriteUrl() {
  return state.standalone && /^https?:$/.test(window.location.protocol);
}

function syncTitle(tabId) {
  if (!state.standalone) return;
  if (state.syncPage) return state.syncPage(tabId, toolById(tabId).label);
  const def = toolById(tabId);
  document.title = def?.title ? `${def.title} \u00b7 ToolDrawer` : SITE_TITLE;
}

function syncUrl(tabId) {
  if (!canWriteUrl()) return;
  const def = toolById(tabId);
  if (!def?.path) return;
  try {
    const params = new URLSearchParams(window.location.search);
    ["tab", "text", "voice"].forEach((k) => params.delete(k));
    const qs = params.toString();
    const hash = (tabId !== "youtube" && location.hash.startsWith("#youtube=")) ||
      (location.hash === "#example" && location.pathname !== def.path) ? "" : location.hash;
    const next = (directoryBuild ? "/claude" : "") + def.path + (qs ? `?${qs}` : "") + hash;
    const cur = window.location.pathname + window.location.search + window.location.hash;
    if (next !== cur) history.pushState(null, "", next);
  } catch (err) {
    reportError("ui", err, { tool: tabId });
    // Sandboxed contexts can refuse history writes. Routing still works in memory.
  }
}

function initialTab() {
  const q = new URLSearchParams(window.location.search).get("tab");
  if (q && toolById(q)) return { id: q, explicit: true };
  if (directoryBuild && location.pathname === "/claude/home") return { id: "home", explicit: true };
  const byPath = toolByPath(directoryBuild ? location.pathname.replace(/^\/claude/, "") : location.pathname);
  if (!directoryBuild && byPath?.id === "transcribe" && validVideoId(new URLSearchParams(location.hash.slice(1)).get("youtube"))) {
    history.replaceState(history.state, "", location.pathname.replace(/transcribe\/?$/, "youtube") + location.search + location.hash);
    return { id: "youtube", explicit: true };
  }
  if (byPath) return { id: byPath.id, explicit: true };
  // A task page (src/search-paths.js) opens its tool without changing the address.
  const task = !directoryBuild && toolById(searchPageTool(location.pathname));
  if (task) return { id: task.id, explicit: true };
  return { id: TOOL_REGISTRY[0].id, explicit: false };
}

function hostNotice(message, error = false) {
  const status = document.getElementById("hostStatus");
  status.className = error ? "err" : "sr-only";
  status.textContent = message;
}

function clearRecovery() {
  appEl?.querySelectorAll?.(".td-boot-recovery").forEach((el) => el.remove());
}

function showToolLoadRecovery(tabId, { embedded = false, switching = false, onRetry } = {}) {
  clearRecovery();
  const def = toolById(tabId);
  const toolLabel = tabId === "home" ? "ToolDrawer home" : def?.label || "";
  const hasMounted = switching && state.mountedTools.size > 0;
  const targetPath = !embedded && hasMounted && def?.path ? (directoryBuild ? "/claude" : "") + def.path : undefined;
  renderChunkRecovery(panelsEl, {
    toolLabel,
    offline: navigator.onLine === false,
    embedded,
    canReload: /^https?:$/.test(location.protocol),
    switching: hasMounted,
    targetPath,
    onRetry,
    onDismiss: clearRecovery,
    prepend: hasMounted,
  });
}

function setActiveTab(tabId, playSound = false, { updateUrl = true } = {}) {
  if (tabId === "home") return showLibrary();
  const def = toolById(tabId);
  if (!def) return;
  if (!def.mount && !state.mountedTools.has(tabId)) {
    const target = (state.pendingTab = tabId);
    loadTool(tabId).then(() => {
      if (state.pendingTab === target) {
        state.pendingTab = null;
        setActiveTab(tabId, playSound, { updateUrl });
      }
    }).catch((err) => {
      if (state.pendingTab === target) state.pendingTab = null;
      lazyFailed(tabId, "ui")(err);
      showToolLoadRecovery(tabId, {
        embedded: !state.standalone,
        switching: state.mountedTools.size > 0,
        onRetry: () => {
          clearRecovery();
          setActiveTab(tabId, playSound, { updateUrl });
        },
      });
    });
    return;
  }
  state.pendingTab = null;
  clearRecovery();
  const tool = ensureTool(tabId);
  if (!tool) return;
  const prevId = state.activeTab;
  if (prevId !== tabId) {
    stopActiveTool();
  }
  if (app && prevId !== tabId)
    hostNotice(toolById(tabId).label + " opened");
  state.activeTab = tabId;
  opened(tabId, playSound ? "switch" : updateUrl && app ? "host" : "route");
  if ((directoryBuild && state.standalone) || (app && (prevId !== tabId || state.connected))) remember(tabId);
  if (playSound) tick(true);

  syncSwitcher(tabId);

  panelsEl.querySelectorAll("main[data-panel]").forEach((p) => {
    p.hidden = p.dataset.panel !== tabId;
  });

  if (updateUrl) syncUrl(tabId);
  tool.onActivate?.();

  if (updateUrl) {
    syncTitle(tabId);
  }
}

// One-tap "was this helpful" for opted-in visitors. Sends only the vote,
// tied to the run that produced the result. Never blocks the tool.
function offerFeedback(panel, id) {
  try {
    if (!reporting(id)) return;
    panel.querySelector(":scope > .td-feedback")?.remove();
    const report = outcome("feedback", id);
    const box = document.createElement("div");
    box.className = "td-feedback";
    box.setAttribute("role", "group");
    box.setAttribute("aria-label", "Was this result helpful?");
    const label = document.createElement("span");
    label.textContent = "Helpful?";
    label.setAttribute("aria-live", "polite");
    box.append(label);
    let voted = false;
    for (const [action, glyph, name] of [["helpful", "👍", "Helpful"], ["unhelpful", "👎", "Not helpful"]]) {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = glyph;
      b.setAttribute("aria-label", name);
      b.title = name;
      b.addEventListener("click", () => {
        if (voted) return;
        voted = true;
        box.querySelectorAll("button").forEach((x) => x.remove());
        label.textContent = "Thanks";
        label.tabIndex = -1;
        label.focus({preventScroll:true});
        try { report(action); } catch {}
      });
      box.append(b);
    }
    panel.append(box);
  } catch {
    /* Feedback is optional. */
  }
}

function nudge() {
  if (!state.standalone || state.nudged || !standaloneBar) return;
  state.nudged = true;
  standaloneBar.classList.add("nudged");
}

// Mount once on first use. Keep visited panels alive for drafts and Back/Forward.
function ensureTool(id) {
  const existing = state.mountedTools.get(id);
  if (existing) return existing;
  const def = toolById(id);
  if (!def) return;
  const panel = document.createElement("main");
  panel.dataset.panel = id;
  panel.hidden = id !== state.activeTab;
  panelsEl.appendChild(panel);
  try {
    const instance = def.mount({
      container: panel,
      mountTabAudio: state.mountTabAudio,
      appEl,
      onStatusHtml: (html) => {
        if (state.activeTab === def.id) setStatusHtml(html);
      },
      onBusyChange: setBusy,
      onCacheChanged: refreshCacheInfo,
      onSendToHost: sendSilentContext,
      browserLink: () => browserLink(app, def.id),
      copyText,
      grokVoice: state.grokVoice,
      isChatGPT: typeof __SITE_BUILD__ !== "undefined" ? undefined : () => !!app && (self.origin === "https://tooldrawer-app.web-sandbox.oaiusercontent.com" ||
        /chatgpt|openai/i.test(app.getHostVersion?.()?.name)),
      canDownload: typeof __SITE_BUILD__ !== "undefined" ? undefined : () => !!app?.getHostCapabilities()?.downloadFile,
      voiceLinkOpener: typeof __SITE_BUILD__ !== "undefined" ? undefined : () => app?.getHostCapabilities()?.openLinks
        ? url => app.openLink({ url }, { timeout: 8000 }) : null,
      onResult() {
        if (app && state.activeTab === id) hostNotice(def.label + " result ready");
        if (typeof __SITE_BUILD__ !== "undefined" && state.activeTab === id && !["voice", "transcribe", "youtube"].includes(id))
          document.dispatchEvent(new Event("td-result"));
        nudge();
        offerFeedback(panel, id);
      },
      openLocal(id, payload) {
        metric("action_taken","handoff",{tool:id});
        control("host.handoff_tool", { tool: id });
        const finish = () => {
          setActiveTab(id, true);
          const target = state.mountedTools.get(id);
          if (!target) return;
          if (payload instanceof File) {
            if (target.transcribeFile) target.transcribeFile(payload, "other");
            else target.acceptFiles?.([payload], false, false, false, "other");
          }
          else target.applyInput(payload);
        };
        if (!toolById(id)?.mount && !state.mountedTools.has(id)) {
          loadTool(id).then(finish, (err) => {
            lazyFailed(id, "panel")(err);
            showToolLoadRecovery(id, { embedded: !state.standalone, switching: state.mountedTools.size > 0 });
          });
        } else finish();
      },
      onOpenInVoice: !toolById("voice") ? null : (text) => {
        metric("action_taken","handoff",{tool:"voice"});
        control("host.handoff_voice");
        const finish = () => {
          setActiveTab("voice", false);
          state.mountedTools.get("voice")?.applyInput?.({ text });
          document.getElementById("v-playBtn")?.focus();
        };
        if (!toolById("voice")?.mount && !state.mountedTools.has("voice")) {
          loadTool("voice").then(finish, (err) => {
            lazyFailed("voice", "panel")(err);
            showToolLoadRecovery("voice", { embedded: !state.standalone, switching: state.mountedTools.size > 0 });
          });
        } else finish();
      },
      isConnected: canSendContext,
      isStandalone: () => state.standalone,
    });
    if (state.standalone) instance.onStandaloneReady?.();
    if (state.connected) instance.onHostConnected?.();
    state.mountedTools.set(id, instance);
    return instance;
  } catch (error) {
    reportError("ui", error, { tool: id });
    panel.remove();
    throw error;
  }
}

function stopActiveTool() {
  document.querySelector("dialog.host-save[open]")?.close();
  state.mountedTools.get(state.activeTab)?.onDeactivate?.();
}

// New links keep scripts in the fragment. Accept older query links too.
function applyQueryPrefill(route) {
  const params = new URLSearchParams(window.location.search);
  const fragment = new URLSearchParams(window.location.hash.slice(1));
  const video = fragment.get("youtube");
  if (route.id === "youtube" && validVideoId(video)) {
    ensureTool("youtube")?.applyInput({ text: videoUrl(video) });
    return;
  }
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
  if (!route.explicit || route.id === "voice") {
    const finish = () => {
      setActiveTab("voice", false, { updateUrl: false });
      ensureTool("voice")?.applyInput?.(args);
    };
    if (!toolById("voice")?.mount && !state.mountedTools.has("voice")) loadTool("voice").then(finish, lazyFailed("voice"));
    else finish();
    return;
  }
  const applyVoice = () => ensureTool("voice")?.applyInput?.(args);
  if (!toolById("voice")?.mount && !state.mountedTools.has("voice")) loadTool("voice").then(applyVoice, lazyFailed("voice"));
  else applyVoice();
}

// ---------- Tool switcher + Tool Drawer sheet ----------
// Site search, offline filtering and reset share the same six choices.
const site = typeof __SITE_BUILD__ !== "undefined";
const drawerTools = site ? startingTools : TOOL_REGISTRY;
const drawerTool = id => drawerTools.find(t => t.id === id);
const voiceModes = document.getElementById("voiceModes");
const hasVoiceModes = drawerTool("voice") && drawerTool("audiobook");
for (const button of voiceModes.children) {
  button.onclick = (event) => {
    if (button.dataset.voiceMode === state.activeTab) return;
    control("app.voice_mode", { tool: button.dataset.voiceMode });
    state.chosePanel = true;
    state.panelRevision = (state.panelRevision || 0) + 1;
    setActiveTab(button.dataset.voiceMode, false);
    if (event.detail === 0) (state.activeTab === "voice" ? switchBtn : button).focus();
  };
}

function syncSwitcher(tabId) {
  const def = toolById(tabId);
  if (!def || !switchBtn) return;
  const narration = hasVoiceModes && (tabId === "voice" || tabId === "audiobook");
  // Keep the alternate input available without making it a first-run decision.
  if (tabId === "voice" && hasVoiceModes) {
    (document.getElementById("v-actions") || appEl.querySelector(".tool-info")).prepend(voiceModes);
  } else if (voiceModes.parentElement !== appEl) panelsEl.before(voiceModes);
  const sound = document.getElementById("sound");
  const audioTool = ["transcribe", "youtube", "clean-audio"].includes(tabId);
  const target = appEl.querySelector(tabId === "voice" || audioTool ? ".hd" : ".tool-info");
  if (sound.parentElement !== target) target.append(sound);
  voiceModes.hidden = !narration;
  if (narration) {
    for (const button of voiceModes.children)
      button.setAttribute("aria-pressed", String(button.dataset.voiceMode === tabId));
  }
  switchNameEl.textContent = def.label;
  introEl.querySelector("h1, h2").setAttribute("aria-label", def.label);
  introEl.querySelector("p").textContent = narration || audioTool ? "" : def.blurb + ".";
  switchIconEl.innerHTML = site && tabId === "transcribe" ? transcriptIcon : toolIcon(def.id);
  const ready = drawerTools.length;
  switchBtn.setAttribute(
    "aria-label",
    `Switch tool. ${def.label} is open. ${ready} ${ready === 1 ? "tool" : "tools"} ready.`
  );
  switchBtn.title = `Switch tool (${SHORTCUT_LABEL})`;
  if (state.drawerOpen) renderDrawerList();
}

function isTextEntry(el) {
  if (!el || !el.tagName) return false;
  if (el.isContentEditable) return true;
  const tag = el.tagName;
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  if (tag !== "INPUT") return false;
  return !["button", "checkbox", "radio", "range", "submit", "reset", "file", "color", "image"].includes(
    (el.type || "").toLowerCase()
  );
}

function finePointer() {
  return Boolean(window.matchMedia?.("(hover: hover) and (pointer: fine)").matches);
}

let searchSite, searchPending, drawerMatches = drawerTools;
function loadSearch() {
  if (typeof __SITE_BUILD__ === "undefined" || !state.loadSiteSearch || searchSite || searchPending) return;
  searchPending = state.loadSiteSearch().then(({ findTools }) => {
    searchSite = findTools;
  }).catch(err => { /* Offline: use registry search. */ reportError("network", err); }).then(() => {
    searchPending = null;
    if (state.drawerOpen && state.drawerQuery.trim()) {
      state.drawerKb = 0;
      syncDrawerCats();
      renderDrawerList();
    }
  });
}
// Warm search when the user reaches for the switcher; loadSearch no-ops until boot and once loaded or pending.
if (typeof __SITE_BUILD__ !== "undefined" && switchBtn) {
  for (const type of ["pointerenter", "focus"]) switchBtn.addEventListener(type, () => loadSearch(), { passive: true });
}

function renderDrawerCats() {
  drawerCats.innerHTML = TOOL_CATEGORIES.filter(c => directoryBuild || c.id === "all" || startingTools.some(t => t.category === c.id)).map(
    (c) =>
      `<button type="button" class="dr-cat" data-cat="${escapeHtml(c.id)}" aria-pressed="false">${escapeHtml(
        c.label
      )}<span class="n"></span></button>`
  ).join("");
}

function syncDrawerCats() {
  const q = state.drawerQuery.trim();
  let suggested = null;
  if (!q) drawerMatches = startingTools;
  else if (typeof __SITE_BUILD__ !== "undefined" && searchPending) drawerMatches = [];
  else if (typeof __SITE_BUILD__ !== "undefined" && searchSite) {
    const found = searchSite(q);
    drawerMatches = found.map(toolById).filter(Boolean);
    // The site ranking falls back to loose matches itself; show them as suggestions.
    if (found.suggested) suggested = drawerMatches;
  } else drawerMatches = drawerTools.filter(t => toolMatchesQuery(t, q, state.drawerIntent));
  const helpers = getIntentHelpers();
  state.suggestions = suggested ||
    (!site && !drawerMatches.length && helpers ? helpers.fallbackTools(q).map(drawerTool).filter(Boolean) : []);
  const all = state.suggestions.length ? state.suggestions : drawerMatches;
  drawerCats.querySelectorAll("button[data-cat]").forEach((b) => {
    const cat = b.dataset.cat;
    const n = all.filter((t) => toolInCategory(t, cat)).length;
    b.setAttribute("aria-pressed", cat === state.drawerCat ? "true" : "false");
    b.classList.toggle("zero", n === 0);
    const nEl = b.querySelector(".n");
    if (nEl) nEl.textContent = String(n);
  });
}

function liveRow(t, i) {
  const active = t.id === state.activeTab;
  const spec = [t.model, t.size].filter(Boolean).join(" \u00b7 ");
  return `<li><button type="button" class="dr-item" id="drawer-${escapeHtml(t.id)}" data-tool="${escapeHtml(
    t.id
  )}" data-i="${i}"${active ? ' aria-current="true"' : ""}>
    <span class="dr-ico">${toolIcon(t.id)}</span>
    <span class="dr-tx">
      <span class="dr-name"><b>${escapeHtml(t.label)}</b>${spec ? `<em>${escapeHtml(spec)}</em>` : ""}</span>
      <span class="dr-blurb">${escapeHtml(t.blurb || t.shortDesc || "")}</span>
    </span>
  </button></li>`;
}

function renderDrawerList() {
  const live = state.suggestions.length
    ? state.suggestions.filter(t => toolInCategory(t, state.drawerCat))
    : drawerMatches.filter(t => toolInCategory(t, state.drawerCat));

  drawerCount.textContent = live.length === 1 ? "1 tool" : live.length + " tools";
  let html = "";
  if (live.length) {
    html = (state.suggestions.length ? '<h3 class="dr-sec-hd">Suggested tools</h3>' : "") +
      `<ul class="dr-list">${live.map(liveRow).join("")}</ul>`;
  }
  if (typeof __SITE_BUILD__ !== "undefined" && searchPending && state.drawerQuery.trim()) html = '<p role="status">Searching…</p>';
  if (!html) {
    const q = state.drawerQuery.trim();
    html = `<div class="dr-empty">
      <b>${q ? `Nothing in the drawer for "${escapeHtml(q)}" yet` : "Nothing in this drawer yet"}</b>
      <span>Try voice, transcribe or photo.</span>
      <button type="button" class="hw-btn" data-drawer-reset>Show all tools</button>
    </div>`;
  }
  drawerList.innerHTML = html;
  drawerList.scrollTop = 0;
  setDrawerKb(state.drawerKb, { scroll: false });
}

function setDrawerKb(i, { focusItem = false, scroll = true, announce = false } = {}) {
  const items = drawerList.querySelectorAll("button.dr-item[data-tool]");
  const next = Math.min(items.length - 1, Math.max(0, i));
  state.drawerKb = next;
  if (next < 0) return;
  // Keep the list to one Tab stop. The rows remain native buttons, and
  // arrow keys can move the selection without taking focus from search.
  items.forEach((el, idx) => {
    el.classList.toggle("kb", idx === next);
    el.tabIndex = idx === next ? 0 : -1;
  });
  const el = items[next];
  if (announce) drawerCount.textContent = toolById(el.dataset.tool).label + ", " + (next + 1) + " of " + items.length;
  if (scroll) {
    // Keep keyboard navigation inside the sheet, even when a landscape
    // keyboard leaves so little height that the whole sheet must scroll.
    const pane = getComputedStyle(drawerList).overflowY === "visible" ? drawerSheet : drawerList;
    const bounds = pane.getBoundingClientRect(), row = el.getBoundingClientRect();
    if (row.top < bounds.top) pane.scrollTop += row.top - bounds.top;
    else if (row.bottom > bounds.bottom) pane.scrollTop += row.bottom - bounds.bottom;
  }
  if (focusItem) el.focus({ preventScroll: true });
}

function syncDrawerBrowse() {
  const web = state.standalone && /^https?:$/.test(window.location.protocol);
  drawerBrowse.href = directoryBuild ? FALLBACK_ORIGIN + "/claude/home" : web ? "/tools" : `${FALLBACK_ORIGIN}/`;
  if (web) {
    drawerBrowse.removeAttribute("target");
    drawerBrowse.removeAttribute("rel");
  } else {
    drawerBrowse.target = "_blank";
    drawerBrowse.rel = "noopener";
  }
}

function drawerFocusables() {
  return Array.from(
    drawerEl.querySelectorAll('a[href],button:not([disabled]),input,[tabindex]:not([tabindex="-1"])')
  ).filter((el) => el.tabIndex >= 0 && el.getClientRects().length);
}

// iOS keeps the layout viewport tall while the keyboard covers the search results.
let fitFrame = 0;
function scheduleFit() {
  if (!fitFrame) fitFrame = requestAnimationFrame(fitDrawer);
}
function fitDrawer() {
  fitFrame = 0;
  const view = window.visualViewport;
  if (!view || view.scale !== 1 || view.height >= window.innerHeight - 1) {
    drawerEl.style.removeProperty("top");
    drawerEl.style.removeProperty("bottom");
    return;
  }
  const bottom = Math.max(0, window.innerHeight - view.height - view.offsetTop);
  drawerEl.style.top = `max(var(--safe-top, 0px), ${view.offsetTop}px)`;
  drawerEl.style.bottom = `max(var(--safe-bottom, 0px), ${bottom}px)`;
}

function openDrawer(opener = document.activeElement) {
  if (state.drawerOpen || state.modalOpen || !drawerEl) return;
  state.drawerOpen = true;
  loadSearch();
  if (!getIntentHelpers()) {
    loadIntentHelpers().then(() => {
      if (state.drawerOpen && state.drawerQuery.trim()) {
        const h = getIntentHelpers();
        state.drawerIntent = h ? (h.workflowIntent(state.drawerQuery) || h.intentFor(state.drawerQuery)) : null;
        syncDrawerCats();
        renderDrawerList();
      }
    }).catch(lazyFailed());
  }
  state.drawerLastFocus = opener;
  state.drawerQuery = "";
  state.drawerIntent = null;
  state.suggestions = [];
  state.drawerCat = "all";
  drawerSearch.value = "";
  state.drawerKb = Math.max(0, startingTools.findIndex((t) => t.id === state.activeTab));
  syncDrawerCats();
  renderDrawerList();
  syncDrawerBrowse();
  tick(true);
  drawerEl.hidden = false;
  drawerEl.inert = false;
  fitDrawer();
  window.visualViewport?.addEventListener("resize", scheduleFit);
  window.visualViewport?.addEventListener("scroll", scheduleFit);
  document.body.classList.add("modal-open");
  switchBtn?.setAttribute("aria-expanded", "true");
  requestAnimationFrame(() => {
    if (!state.drawerOpen) return;
    drawerEl.classList.add("open");
    // An immediate tap or keyboard shortcut may already have moved focus.
    if (drawerEl.contains(document.activeElement)) return;
    setDrawerKb(state.drawerKb);
    if (finePointer()) {
      drawerSearch.focus({ preventScroll: true });
    } else {
      // Touch: focus the active row so the on-screen keyboard stays down.
      (drawerList.querySelector('[aria-current="true"]') || drawerSheet).focus({ preventScroll: true });
    }
  });
}

function closeDrawer({ restoreFocus = true, focusSwitcher = false } = {}) {
  if (!state.drawerOpen) return;
  state.drawerOpen = false;
  drawerEl.inert = true;
  window.visualViewport?.removeEventListener("resize", scheduleFit);
  window.visualViewport?.removeEventListener("scroll", scheduleFit);
  cancelAnimationFrame(fitFrame);
  fitFrame = 0;
  drawerEl.classList.remove("open");
  if (!state.modalOpen) document.body.classList.remove("modal-open");
  switchBtn?.setAttribute("aria-expanded", "false");
  const done = () => {
    if (!state.drawerOpen) drawerEl.hidden = true;
  };
  const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  if (reduce) done();
  else setTimeout(done, 200);
  if (window.location.hash === "#drawer" && canWriteUrl()) {
    try {
      history.replaceState(history.state, "", window.location.pathname + window.location.search);
    } catch {
      // ignore
    }
  }
  const prev = state.drawerLastFocus;
  state.drawerLastFocus = null;
  if (!restoreFocus) return;
  if (!focusSwitcher && prev?.isConnected && prev !== document.body) {
    prev.focus({ preventScroll: true });
    if (document.activeElement === prev) return;
  }
  switchBtn.focus({ preventScroll: true });
}

const ownedCaches = new Set(["kokoro-voices", "transformers-cache", "tooldrawer-sample-v1", "tooldrawer-compact-v1"]);

// Shared by the web header button and the library's Device & privacy button,
// so the app.clear_cache control is counted here once for either.
async function clearDownloads(button) {
  if (state.mountedTools.get("voice")?.hasAudioWork() &&
      !window.confirm("Clear downloaded models and discard Text to Speech audio? Save any WAV you want to keep first. Models will download again when needed.")) {
    control("app.clear_cache_cancel");
    return;
  }
  control("app.clear_cache");
  tick(true);
  const label = button.textContent;
  button.disabled = true;
  button.textContent = "Clearing…";
  try {
    let denied = false;
    const deletion = (async () => {
      const names = (await caches.keys()).filter(name => ownedCaches.has(name));
      await Promise.all(names.map(name => caches.delete(name)));
    })().catch(err => { denied = true; reportError("storage", err); });
    for (const tool of state.mountedTools.values()) tool.clearCache?.(deletion);
    await Promise.all([
      deletion,
      import("./handoff.js").then(m => m.takeAudio(null, true)).catch(chunkFailed),
      import("./clear-ocr.js").then(m => m.clearOCR()).catch(err => { denied = true; lazyFailed(null, "storage")(err); }),
    ]);
    await refreshCacheInfo();
    metric("action_taken", denied ? "cache_failed" : "cache_clear");
    return denied ? "Cache unavailable here." : "Cleared. Models download again when needed.";
  } finally {
    button.textContent = label;
    button.disabled = false;
  }
}

function showLibrary() {
  // The standalone build uses the website home. Only chat and the focused
  // directory build mount a library inside the panel.
  if (typeof __SITE_BUILD__ !== "undefined") return;
  if (state.mountedTools.get(state.activeTab)?.isRecording) {
    hostNotice("Finish recording before switching tools.", true);
    return;
  }
  stopActiveTool();
  if (state.drawerOpen) closeDrawer({ restoreFocus: false });
  let home = state.mountedTools.get("home");
  if (!home) {
    const lib = getLibrary();
    if (!lib) {
      loadLibrary().then(() => showLibrary()).catch((err) => {
        lazyFailed("home")(err);
        showToolLoadRecovery("home", {
          embedded: !state.standalone,
          switching: state.mountedTools.size > 0,
          onRetry: () => {
            clearRecovery();
            showLibrary();
          },
        });
      });
      return;
    }
    const panel = document.createElement("main");
    panel.dataset.panel = "home";
    panelsEl.append(panel);
    home = lib(panel, id => {
      chooseTool(id);
      switchBtn.focus({ preventScroll: true });
    }, copyText, () => diagnostics(state.connected, canSendContext()), clearDownloads,
    id => state.mountedTools.get(id)?.modelReady);
    state.mountedTools.set("home", home);
  }
  clearRecovery();
  voiceModes.hidden = true;
  state.activeTab = "home";
  opened("home","library");
  panelsEl.querySelectorAll("main[data-panel]").forEach(p => p.hidden = p.dataset.panel !== "home");
  switchNameEl.textContent = "All tools";
  switchIconEl.replaceChildren();
  introEl.querySelector("h1, h2").setAttribute("aria-label", "All tools");
  introEl.querySelector("p").textContent = "";
  switchBtn.setAttribute("aria-label", "Switch tool. All tools are open.");
  setStatusHtml("<b>On device</b> · Free");
  hostNotice("ToolDrawer opened");
  home.onActivate();
}

function chooseTool(id) {
  if (!toolById(id)) return;
  state.chosePanel = true;
  state.panelRevision = (state.panelRevision || 0) + 1;
  if (drawerSearch.value.trim()) {
    const rank = [...drawerList.querySelectorAll("button.dr-item")].findIndex(b => b.dataset.tool === id) + 1;
    if (rank) metric("action_taken", "tool_card", {tool:id, rank, intent:classifyIntent(drawerSearch.value)});
  }
  if (id !== state.activeTab) setActiveTab(id, true);
  closeDrawer({ focusSwitcher: true });
}

function resetDrawerFilters() {
  state.drawerQuery = "";
  state.drawerIntent = null;
  state.suggestions = [];
  state.drawerCat = "all";
  state.drawerKb = 0;
  drawerSearch.value = "";
  syncDrawerCats();
  renderDrawerList();
}

function setupDrawer() {
  if (!drawerEl || !switchBtn) return;
  if (typeof __SITE_BUILD__ !== "undefined") {
    drawerBrowse.addEventListener("click", e => browseTools(e, drawerSearch.value));
    drawerSearch.placeholder = "Search " + drawerTools.length + " tools";
  }
  if (switchKbdEl) switchKbdEl.textContent = SHORTCUT_LABEL;
  drawerSheet.tabIndex = -1;
  renderDrawerCats();

  drawerBrowse.addEventListener("click", () => control("app.drawer_browse"));

  // The header tags this button as extras.tool_switch; don't count the press twice.
  switchBtn.addEventListener("click", () => {
    if (state.drawerOpen) closeDrawer();
    else openDrawer(switchBtn);
  });

  drawerSearch.addEventListener("change", () => {
    if (!drawerSearch.value.trim()) return;
    const matches = state.suggestions.length ? 0 : drawerList.querySelectorAll("button.dr-item").length;
    metric("action_taken", matches ? "search_hit" : "search_empty", {
      matches, intent: classifyIntent(drawerSearch.value), fallback: !!state.suggestions.length,
    });
  });
  drawerSearch.addEventListener("input", () => {
    state.drawerQuery = drawerSearch.value;
    const h = getIntentHelpers();
    state.drawerIntent = h ? (h.workflowIntent(state.drawerQuery) || h.intentFor(state.drawerQuery)) : null;
    if (!h && state.drawerQuery.trim()) {
      loadIntentHelpers().then(() => {
        if (state.drawerOpen && state.drawerQuery.trim()) {
          const loaded = getIntentHelpers();
          state.drawerIntent = loaded ? (loaded.workflowIntent(state.drawerQuery) || loaded.intentFor(state.drawerQuery)) : null;
          syncDrawerCats();
          renderDrawerList();
        }
      }).catch(lazyFailed());
    }
    state.drawerKb = 0;
    syncDrawerCats();
    renderDrawerList();
  });

  drawerEl.addEventListener("click", (e) => {
    if (e.target === drawerEl || closest(e.target, "[data-close-drawer]")) {
      control("app.drawer_close");
      closeDrawer();
      return;
    }
    const item = closest(e.target, "button.dr-item[data-tool]");
    if (item) {
      // Row position and list size only. Enter in search reaches here too.
      control("app.drawer_tool", { tool: item.dataset.tool, index: Number(item.dataset.i),
        count: drawerList.querySelectorAll("button.dr-item[data-tool]").length });
      chooseTool(item.dataset.tool);
      return;
    }
    const cat = closest(e.target, "button[data-cat]");
    if (cat) {
      if (cat.dataset.cat !== state.drawerCat) {
        control("app.drawer_category", { index: [...drawerCats.querySelectorAll("button[data-cat]")].indexOf(cat) });
        tick(true);
        state.drawerCat = cat.dataset.cat;
        state.drawerKb = 0;
        syncDrawerCats();
        renderDrawerList();
      }
      return;
    }
    if (closest(e.target, "[data-drawer-reset]")) {
      control("app.drawer_show_all");
      tick(true);
      resetDrawerFilters();
      drawerSearch.focus({ preventScroll: true });
      return;
    }
    if (drawerSearchBox.contains(e.target) && e.target !== drawerSearch) {
      drawerSearch.focus({ preventScroll: true });
    }
  });

  drawerList.addEventListener("focusin", (e) => {
    if (e.target.matches("button[data-tool]")) setDrawerKb(Number(e.target.dataset.i));
  });

  drawerList.addEventListener("pointermove", (e) => {
    if (e.pointerType !== "mouse" || drawerList.contains(document.activeElement)) return;
    const item = closest(e.target, "button.dr-item[data-tool]");
    if (!item) return;
    const i = Number(item.dataset.i);
    if (i !== state.drawerKb) setDrawerKb(i, { scroll: false });
  });

  document.addEventListener(
    "keydown",
    (e) => {
      if (e.isComposing || e.keyCode === 229 || document.querySelector("dialog[open]")) return;
      const isK =
        (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && (e.key === "k" || e.key === "K");

      if (state.drawerOpen) {
        if (e.key === "Escape" || isK) {
          e.preventDefault();
          e.stopPropagation();
          control("app.drawer_close");
          closeDrawer();
          return;
        }
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          e.stopPropagation();
          setDrawerKb(state.drawerKb + (e.key === "ArrowDown" ? 1 : -1), {
            focusItem: e.target !== drawerSearch, announce: e.target === drawerSearch,
          });
          return;
        }
        if (e.key === "Enter" && e.target === drawerSearch) {
          e.preventDefault();
          e.stopPropagation();
          const open = () => drawerList.querySelector("button.dr-item.kb")?.click();
          if (typeof __SITE_BUILD__ !== "undefined" && searchPending && state.drawerQuery.trim()) {
            const query = state.drawerQuery;
            searchPending.then(() => {
              if (state.drawerOpen && document.activeElement === drawerSearch && state.drawerQuery === query) open();
            });
          } else open();
          return;
        }
        if (e.key === "Tab") {
          const els = drawerFocusables();
          if (!els.length) return;
          const first = els[0];
          const last = els[els.length - 1];
          const inside = drawerEl.contains(document.activeElement) && document.activeElement !== drawerSheet;
          if (e.shiftKey && (document.activeElement === first || !inside)) {
            e.preventDefault();
            last.focus();
          } else if (!e.shiftKey && (document.activeElement === last || !inside)) {
            e.preventDefault();
            first.focus();
          }
        }
        return;
      }

      if (!isK || state.modalOpen || e.repeat) return;
      if (isTextEntry(e.target)) return;
      e.preventDefault();
      e.stopPropagation();
      control("app.switcher_key", { on: true });
      openDrawer();
    },
    true
  );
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
    dropzoneEl.querySelector("h3").textContent = "Drop to open in " + label;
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
  window.addEventListener("drop", (e) => {
    if (!hasFiles(e)) return;
    // The Transcribe hero handles its own drops and calls preventDefault first.
    const handledByHero = e.defaultPrevented;
    e.preventDefault();
    hide();
    if (handledByHero || state.modalOpen || state.drawerOpen) return;
    const file = e.dataTransfer?.files?.[0];
    if (!file) return;
    const active = state.mountedTools.get(state.activeTab);
    control("app.page_drop", { tool: active?.acceptFiles ? state.activeTab : "transcribe", count: e.dataTransfer.files.length });
    if (active?.acceptFiles) return active.acceptFiles([...e.dataTransfer.files], false, false, false, "drop");
    const finish = () => {
      if (state.activeTab !== "transcribe") setActiveTab("transcribe", true);
      state.mountedTools.get("transcribe")?.transcribeFile?.(file, "drop");
    };
    if (!toolById("transcribe")?.mount && !state.mountedTools.has("transcribe")) loadTool("transcribe").then(finish, lazyFailed("transcribe"));
    else finish();
  });
  window.addEventListener("blur", hide);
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
  // Follow related links in the current drawer so Back restores unsaved work.
  document.getElementById("tool-guide")?.addEventListener("click", event => {
    if (event.defaultPrevented || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = closest(event.target, "a[href]");
    const tool = link?.origin === location.origin && toolByPath(link.pathname);
    if (!tool) return;
    event.preventDefault();
    control("app.guide_link", { tool: tool.id });
    setActiveTab(tool.id);
    window.scrollTo(0, 0);
    switchBtn.focus({ preventScroll: true });
  });
  window.addEventListener("popstate", () => {
    const id = initialTab().id;
    if (state.drawerOpen) closeDrawer({ restoreFocus: false });
    if (state.modalOpen) addDialog?.close();
    if (id !== state.activeTab) setActiveTab(id, false, { updateUrl: false });
    syncTitle(id);
  });

  if (toolByPath(window.location.pathname) || searchPageTool(window.location.pathname) || new URLSearchParams(window.location.search).has("tab")) {
    syncTitle(state.activeTab);
  }
  if (window.location.hash === "#drawer" && !state.modalOpen) openDrawer();
  const token = new URLSearchParams(window.location.hash.slice(1)).get("handoff");
  if (token !== null && state.activeTab === "transcribe") {
    const tool = state.mountedTools.get("transcribe");
    window.history.replaceState(null, "", window.location.pathname + window.location.search);
    import("./handoff.js").then(m => m.pickupAudioHandoff(token, state, tool)).catch(err => {
      lazyFailed("transcribe", "panel")(err);
      tool?.handoffFailed();
    });
  } else {
    const sweep = () => void import("./handoff.js").then(m => m.takeAudio()).catch(chunkFailed);
    if (typeof requestIdleCallback === "function") requestIdleCallback(sweep, { timeout: 2500 });
    else setTimeout(sweep, 1500);
  }
  window.addEventListener("hashchange", () => {
    state.mountedTools.get(state.activeTab)?.onHashChange?.();
    const fields = new URLSearchParams(location.hash.slice(1));
    if (fields.has("youtube") || fields.has("text")) applyQueryPrefill(initialTab());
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

export async function boot(host, { loadSiteSearch, syncPage, connectHost, mountTabAudio, grokVoice, installAddDialog }) {
  setupTapeKeys();
  if (typeof __SITE_BUILD__ !== "undefined") state.loadSiteSearch = loadSiteSearch;
  state.syncPage = syncPage;
  state.mountTabAudio = mountTabAudio;
  state.grokVoice = grokVoice;
  app = host;
  const embedded = app && window.self !== window.top;
  startMetrics(embedded ? "panel" : "app", !!embedded);
  // One capability snapshot per page, after the first reported tool open.
  watchCapabilities();
  // Upgrade the static, no-script heading into the same switcher in both hosts.
  const heading = introEl.querySelector("h1, h2");
  heading.replaceChildren(switchBtn);
  appEl.querySelector(".hd").append(introEl);
  introEl.hidden = false;
  document.getElementById("allToolsLink").hidden = embedded || directoryBuild;
  for (const parent of [switchIconEl, drawerList]) {
    parent.addEventListener("error", e => {
      if (e.target instanceof HTMLImageElement) e.target.hidden = true;
    }, true);
  }
  const tabHint = embedded && (new URLSearchParams(location.search).get("tab") || (typeof globalThis.__TD_TAB__ === "string" && globalThis.__TD_TAB__));
  const hinted = tabHint && toolById(tabHint);
  const route = embedded ? { id: hinted ? hinted.id : TOOL_REGISTRY[0].id } : initialTab();
  state.activeTab = route.id;
  syncSwitcher(route.id);
  let loaded = true;
  try {
    await loadTool(route.id);
    clearChunkReloadGuard({ embedded });
  } catch (err) {
    loaded = false;
    reportError(loadStage(err, "network"), err, { tool: route.id });
    if (tryChunkReload(err, { embedded })) return;
  }
  setupSound({ defaultOn: typeof __SITE_BUILD__ !== "undefined" || route.id === "voice" || route.id === "transcribe" || route.id === "youtube", volume: .85 });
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
  window.addEventListener("pagehide", stopActiveTool);
  window.addEventListener("pageshow", event => {
    if (event.persisted) state.mountedTools.get(state.activeTab)?.onActivate?.();
  });
  window.addEventListener("paste", event => {
    const files = Array.from(event.clipboardData?.files || []).filter(f=>f.type.startsWith("image/"));
    if (event.target.closest?.('input,textarea,[contenteditable]')) return;
    if (state.modalOpen || state.drawerOpen || document.querySelector("dialog[open]") || !files.length || !toolById(state.activeTab)?.accept?.includes("image/")) return;
    event.preventDefault();
    control("app.page_paste", { tool: state.activeTab, count: files.length });
    state.mountedTools.get(state.activeTab)?.acceptFiles(files, false, false, false, "paste");
  });
  setupDrawer();
  setupResizeObservers();
  if (embedded || directoryBuild) {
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
      if (state.activeTab === "home") return;
      state.chosePanel = true;
      state.panelRevision = (state.panelRevision || 0) + 1;
      if (directoryBuild && state.standalone) history.pushState(null, "", "/claude/home");
      showLibrary();
    };
    if (embedded && !directoryBuild) {
      // Voice has no brand button. Keep favorites and privacy in the title menu.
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
