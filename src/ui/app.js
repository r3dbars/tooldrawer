// The ToolDrawer shell: the tool panels and their mount contract, the
// switcher, opening and closing the drawer, and the host and telemetry glue.
// boot.js starts the shell; drawer.js draws the drawer's rows and categories.
import { websiteApps } from "../website.js";
import { browseTools } from "./browse-tools.js";
import { opened, metric, outcome, reporting, reportError, control } from "./metrics.js";
import { classifyError, errorFields } from "../telemetry/vocab.js";
import { classifyIntent } from "../tools/intent-category.js";
import { remember } from "./recent-tools.js";
import { setOutcomeSink, outcomeContext } from "./run-outcome.js";
import { getIntentHelpers, loadIntentHelpers, getLibrary, loadLibrary } from "./app-extras.js";
import { diagnostics } from "../tools/capabilities.js";
import { directoryBuild } from "../edition.js";
import { TOOL_REGISTRY, startingTools, toolById, loadTool } from "../tools/registry.js";
import { browserLink } from "../tools/controls.js";
import { closest } from "./closest.js";
import { tick } from "./sfx.js";
import { renderChunkRecovery } from "./chunk-recovery.js";
import { site, drawerTools, drawerTool, toolIcon, createDrawerView } from "./drawer.js";

const SITE_TITLE = "ToolDrawer \u00b7 Free local AI tools";

let app;
// boot.js hands over the host App (or null on the website) before the first tool mounts.
export function setHost(host) {
  app = host;
  return app;
}

export const appEl = document.getElementById("app");
export const switchBtn = document.getElementById("toolSwitch");
const switchNameEl = document.getElementById("toolSwitchName");
export const switchIconEl = document.getElementById("toolSwitchIcon");
const switchKbdEl = document.getElementById("toolSwitchKbd");
const drawerEl = document.getElementById("toolDrawer");
const drawerSheet = document.getElementById("drawerSheet");
const drawerSearch = document.getElementById("drawerSearch");
export const drawerSearchBox = document.getElementById("drawerSearchBox");
const drawerCats = document.getElementById("drawerCats");
export const drawerList = document.getElementById("drawerList");
export const drawerBrowse = document.getElementById("drawerBrowse");
const panelsEl = document.getElementById("tool-panels");
const statusTextEl = document.getElementById("statusText");
export const introEl = document.getElementById("intro");
export const standaloneBar = document.getElementById("standaloneBar");
const cacheInfoEl = document.getElementById("cacheInfo");
export const state = {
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

// Telemetry for the shell. Fixed labels only; reportError and control never throw.
// A lazy chunk that fails to import is a network failure; anything else that
// rejects while restoring a handoff or clearing storage is a storage failure.
export const loadStage = (err, other = "ui") => classifyError(err) === "module_load_failed" ? "network" : other;
export const lazyFailed = (tool, other = "network") => (err) => reportError(loadStage(err, other), err, tool ? { tool } : {});
// handoff.js reports its own storage failures, so only a chunk that failed to load is reported here.
export const chunkFailed = (err) => { if (classifyError(err) === "module_load_failed") reportError("network", err, { err_site: "lazy_chunk" }); };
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

// A status is { strong, rest } (strong shows in bold) or plain text. Built
// with text nodes so a tool or model name can never become markup.
function setStatus(status) {
  const { strong = "", rest = "" } = typeof status === "string" ? { rest: status } : status || {};
  const parts = [];
  if (strong) {
    const b = document.createElement("b");
    b.textContent = strong;
    parts.push(b);
  }
  if (rest) parts.push(rest);
  statusTextEl.replaceChildren(...parts);
}

function setBusy(on) {
  appEl.classList.toggle("busy", Boolean(on));
}

export async function copyText(text) {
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

export async function refreshCacheInfo() {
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
    else reportError("storage", err, { err_site: "storage_estimate" });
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
export function canWriteUrl() {
  return state.standalone && /^https?:$/.test(window.location.protocol);
}

export function syncTitle(tabId) {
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

export function hostNotice(message, error = false) {
  const status = document.getElementById("hostStatus");
  status.className = error ? "err" : "sr-only";
  status.textContent = message;
}

export function clearRecovery() {
  appEl?.querySelectorAll?.(".td-boot-recovery").forEach((el) => el.remove());
}

export function showToolLoadRecovery(tabId, { embedded = false, switching = false, onRetry } = {}) {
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

export function setActiveTab(tabId, playSound = false, { updateUrl = true } = {}) {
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
export function ensureTool(id) {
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
      onStatus: (status) => {
        if (state.activeTab === def.id) setStatus(status);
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

export function stopActiveTool() {
  document.querySelector("dialog.host-save[open]")?.close();
  state.mountedTools.get(state.activeTab)?.onDeactivate?.();
}

// ---------- Tool switcher + Tool Drawer sheet ----------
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

export function syncSwitcher(tabId) {
  const def = toolById(tabId);
  if (!def || !switchBtn) return;
  const narration = hasVoiceModes && (tabId === "voice" || tabId === "audiobook");
  // Keep the alternate input available without making it a first-run decision.
  if (tabId === "voice" && hasVoiceModes) {
    (document.getElementById("v-actions") || appEl.querySelector(".tool-info")).prepend(voiceModes);
  } else if (voiceModes.parentElement !== appEl) panelsEl.before(voiceModes);
  const sound = document.getElementById("sound");
  const audioTool = ["transcribe", "youtube", "clean-audio"].includes(tabId);
  const target = appEl.querySelector((site && websiteApps[tabId]) || tabId === "voice" || audioTool ? ".hd" : ".tool-info");
  if (sound.parentElement !== target) target.append(sound);
  voiceModes.hidden = !narration;
  if (narration) {
    for (const button of voiceModes.children)
      button.setAttribute("aria-pressed", String(button.dataset.voiceMode === tabId));
  }
  switchNameEl.textContent = def.label;
  introEl.querySelector("h1, h2").setAttribute("aria-label", def.label);
  introEl.querySelector("p").textContent = narration || audioTool ? "" : site && tabId === "cutout" ? "Cut out the subject of a photo." : def.blurb + ".";
  switchIconEl.innerHTML = site && websiteApps[tabId] ? `<img alt="" width="60" height="42" src="/art/tools/${tabId}.svg">` : toolIcon(def.id);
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

const {
  loadSearch, pendingSearch, renderDrawerCats, syncDrawerCats, renderDrawerList, setDrawerKb,
  syncDrawerBrowse, drawerFocusables, fitDrawer, scheduleFit, cancelFit,
} = createDrawerView(state);

export function openDrawer(opener = document.activeElement) {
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

export function closeDrawer({ restoreFocus = true, focusSwitcher = false } = {}) {
  if (!state.drawerOpen) return;
  state.drawerOpen = false;
  drawerEl.inert = true;
  window.visualViewport?.removeEventListener("resize", scheduleFit);
  window.visualViewport?.removeEventListener("scroll", scheduleFit);
  cancelFit();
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
export async function clearDownloads(button) {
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
    })().catch(err => { denied = true; reportError("storage", err, { err_site: "clear_caches" }); });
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

export function showLibrary() {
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
  setStatus({ strong: "On device", rest: " · Free" });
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

export function setupDrawer() {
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
          const pending = pendingSearch();
          if (typeof __SITE_BUILD__ !== "undefined" && pending && state.drawerQuery.trim()) {
            const query = state.drawerQuery;
            pending.then(() => {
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
