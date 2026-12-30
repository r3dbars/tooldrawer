import { markModelUse } from "./model-use.js";
import { ask } from "./components/ask.js";
import { glyph } from "./components/controls.js";
import { loadModel, showModelNote, refreshModelNote, stopModelDownloads, forgetOffline } from "./model-note.js";
// The ToolDrawer shell: the tool panels and their mount contract, the
// switcher, opening and closing the drawer, and the host and telemetry glue.
// boot.js starts the shell; drawer.js draws the drawer's rows and categories.
import { websiteArt } from "../website-art.js";
import { opened, metric, outcome, canGiveFeedback, reportError, control } from "./metrics.js";
import { reportHostError as hostFailed } from "./host-error.js";
import { legacyCopy } from "./legacy-copy.js";
import { classifyError, errorFields } from "../telemetry/vocab.js";
import { classifyIntent } from "../tools/intent-category.js";
import { remember } from "./recent-tools.js";
import { rememberReturnTool } from "./focus.js";
import { setOutcomeSink, holdOutcomes, outcomeContext } from "./run-outcome.js";
import { getLibrary, loadLibrary } from "./app-extras.js";
import { chatRow } from "./chat-limits.js";
import { canCompile, diagnostics } from "../tools/capabilities.js";
import { directoryBuild } from "../edition.js";
import { TOOL_REGISTRY, toolById, loadTool, catalogReady, startingToolsCount, isWebsiteApp, websiteIntroFor } from "../tools/registry.js";
import { browserLink, focusIfLost } from "../tools/controls.js";
import { ownedBuckets } from "../tools/model-storage.js";
import { savedCache } from "./offline.js";
import { tick } from "./sfx.js";
import { renderChunkRecovery } from "./chunk-recovery.js";
import { dropStep, takeStep } from "./sheet-back.js";
import { site, toolIcon, createDrawer } from "./drawer.js";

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
const drawerSearch = document.getElementById("drawerSearch");
export const drawerSearchBox = document.getElementById("drawerSearchBox");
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
  activeTab: TOOL_REGISTRY[0]?.id || "voice",
  mountedTools: new Map(),
  nudged: false,
  modalOpen: false,
  drawerOpen: false,
  drawerQuery: "",
  drawerMatched: 0,
  drawerCat: "all",
  drawerKb: -1,
  drawerLastFocus: null,
  pendingTab: null, // the tool to open once its code has loaded
  chosePanel: false, // the person picked a tool, so the chat's first hint no longer may
  panelRevision: 0, // counts those picks, so a late chat reply cannot undo one
  shared: undefined, // what the last Send to chat gave the chat
  // Handed over by the entry file through boot().
  syncPage: undefined,
  grokVoice: undefined,
  askHere: undefined, // website only: asks inside the dialog that holds the button
};

const IS_MAC = /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || "");
const SHORTCUT_LABEL = IS_MAC ? "\u2318K" : "Ctrl K";

// Telemetry for the shell. Fixed labels only; reportError and control never throw.
// A lazy chunk that fails to import is a network failure; anything else that
// rejects while clearing storage is a storage failure.
export const loadStage = (err, other = "ui") => classifyError(err) === "module_load_failed" ? "network" : other;
const lazyFailed = (tool, other = "network") => (err) => reportError(loadStage(err, other), err, tool ? { tool } : {});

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

const finishFirst = "Finish recording before switching tools.";
const recording = () => state.mountedTools.get(state.activeTab)?.isRecording;
function setBusy(on) {
  appEl.classList.toggle("busy", Boolean(on));
  // That notice only applies until the recording is over.
  if (!recording() && document.getElementById("hostStatus").textContent === finishFirst) hostNotice("");
}
// Opening another tool throws away the recording in progress, so refuse.
export function keepsRecording(id) {
  if (id === state.activeTab || !recording()) return false;
  hostNotice(finishFirst, true);
  return true;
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
    const ok = legacyCopy(text);
    if (!ok) reportError("ui", clipboardError, { tool: state.activeTab });
    return ok;
  } catch (err) {
    reportError("ui", clipboardError || err, { tool: state.activeTab });
    return false;
  }
}

// The size of the saved model files. The browser's own estimate covers the whole
// site and lags behind a clear. Undefined when a file does not say its size, or
// when a beta may keep an image model outside these caches.
async function savedBytes() {
  if (!site || (typeof __FLUX_BETA__ !== "undefined" && __FLUX_BETA__)) return;
  let bytes = 0;
  for (const name of ownedBuckets) {
    const cache = await savedCache(name);
    for (const hit of cache ? await Promise.all((await cache.keys()).map(key => cache.match(key))) : []) {
      const size = Number(hit?.headers.get("content-length") ?? NaN);
      if (hit && !Number.isFinite(size)) return;
      bytes += hit ? size : 0;
    }
  }
  return bytes;
}

export async function refreshCacheInfo(loadedTool) {
  if (site) refreshModelNote(loadedTool);
  if (!cacheInfoEl) return;
  try {
    const mb = (await savedBytes() ?? (await navigator.storage?.estimate?.())?.usage) / 1e6;
    // Some browsers give no figure or have no estimate at all. Only a measured zero is empty.
    cacheInfoEl.textContent =
      !(mb >= 0) ? "Local cache" : !mb ? "Local cache: empty" : mb < 1 ? "Local cache: <1 MB" : mb >= 1000 ? `Local cache: ${(mb / 1000).toFixed(1)} GB` : `Local cache: ${mb.toFixed(0)} MB`;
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

let shareRevision = 0;
let acceptedRevision = 0;
async function sendSilentContext({ summary, structured }) {
  if (typeof __SITE_BUILD__ !== "undefined") return false;
  if (!canSendContext()) return false;
  const tool = state.activeTab;
  const report = outcome("host", tool);
  const revision = ++shareRevision;
  const resume = holdOutcomes();
  try {
    // Silent handoff: adds context for the model without posting a chat message.
    const formats = app.getHostCapabilities().updateModelContext;
    const params = {
      ...(formats.text && { content: [{ type: "text", text: summary }] }),
      ...(formats.structuredContent && { structuredContent: structured }),
    };
    const result = await app.updateModelContext(params, { timeout: 15000 });
    if (result.isError) hostFailed(null, { tool });
    // Another tool's Send may have been accepted while this one was pending.
    else if (revision > acceptedRevision) {
      acceptedRevision = revision;
      state.shared = params;
    }
    report(result.isError ? "context_failed" : "context_sent");
    return !result.isError;
  } catch (err) {
    hostFailed(err, { tool });
    report("context_failed");
    return false;
  } finally {
    resume();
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

export function syncUrl(tabId) {
  if (!canWriteUrl()) return;
  const def = toolById(tabId);
  if (!def?.path) return;
  try {
    const params = new URLSearchParams(window.location.search);
    ["tab", "text", "voice"].forEach((k) => params.delete(k));
    const qs = params.toString();
    const hash = location.hash === "#example" && location.pathname !== def.path ? "" : location.hash;
    const next = (directoryBuild ? "/claude" : "") + def.path + (qs ? `?${qs}` : "") + hash;
    const cur = window.location.pathname + window.location.search + window.location.hash;
    if (next !== cur) history[takeStep() ? "replaceState" : "pushState"](null, "", next);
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

// Keep the current panel usable while its replacement loads. Fast switches
// never flash a notice. The switcher remains available to change one's mind.
let opening;
export function showOpening(id) {
  if (!site) return;
  clearTimeout(opening);
  const status = document.getElementById("hostStatus");
  if (status.classList.contains("opening")) hostNotice("");
  if (switchNameEl.style.width) {
    switchNameEl.style.width = "";
    switchNameEl.textContent = toolById(state.activeTab).label;
  }
  if (!id) return panelsEl.removeAttribute("aria-busy");
  panelsEl.setAttribute("aria-busy", "true");
  opening = setTimeout(() => {
    hostNotice("Opening " + (toolById(id)?.label || "tool") + "…");
    status.classList.add("opening");
    if (state.mountedTools.size) {
      switchNameEl.style.width = switchNameEl.getBoundingClientRect().width + "px";
      switchNameEl.textContent = "Opening…";
    } else status.classList.remove("sr-only");
  }, 250);
}

export function showToolLoadRecovery(tabId, { embedded = false, switching = false, onRetry } = {}) {
  clearRecovery();
  dropStep();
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
    onDismiss: () => {
      clearRecovery();
      if (site) switchBtn.focus();
    },
    prepend: hasMounted,
  });
}

/** Runs `use` once the tool's code is here. If it cannot load, the person is told and can reload. */
export function withToolCode(id, use, stage = "network", stillSelected) {
  if (toolById(id)?.mount || state.mountedTools.has(id)) return use();
  // A handoff can wait for a split bundle while the person is still free
  // to change files or pick another tool. Only the latest choice may open.
  const source = state.mountedTools.get(state.activeTab);
  const changes = source?.changes, revision = state.panelRevision;
  const request = source && (state.pendingTab = { id });
  const current = () => {
    if (!source) return true;
    if (state.pendingTab !== request) return false;
    state.pendingTab = null;
    return revision === state.panelRevision && source === state.mountedTools.get(state.activeTab) &&
      source.changes === changes && (!stillSelected || stillSelected());
  };
  loadTool(id).then(() => {
    if (current()) use();
  }, (err) => {
    if (!current()) return;
    lazyFailed(id, stage)(err);
    showToolLoadRecovery(id, { embedded: !state.standalone, switching: state.mountedTools.size > 0 });
  });
}

export function setActiveTab(tabId, playSound = false, { updateUrl = true } = {}) {
  if (tabId === "home") return showLibrary();
  const def = toolById(tabId);
  if (!def && catalogReady()) return;
  if ((!def || !def.mount) && !state.mountedTools.has(tabId)) {
    const target = (state.pendingTab = site ? { id: tabId } : tabId);
    if (site) showOpening(tabId);
    loadTool(tabId).then(() => {
      if (state.pendingTab !== target) return;
      state.pendingTab = null;
      // Recording can start in the current panel while the module loads.
      if (site) {
        showOpening();
        if (keepsRecording(tabId)) return dropStep();
      }
      if (!toolById(tabId)) return;
      // Someone can tab back into the old panel after the drawer closes.
      // Capture focus before deactivation can hide the editor.
      const focused = site ? document.activeElement : null;
      const panel = focused?.closest("main[data-panel]");
      setActiveTab(tabId, playSound, { updateUrl });
      if (panel?.hidden) focusIfLost(switchBtn, focused, { preventScroll: true });
    }, err => {
      // Ignore a superseded download, but still handle errors during mount.
      if (!site || state.pendingTab === target) throw err;
      lazyFailed(tabId, "ui")(err);
    }).catch((err) => {
      if (state.pendingTab === target) state.pendingTab = null;
      if (site) showOpening();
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
  if (site) showOpening();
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
  if (playSound) tick();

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
    panel.querySelector(":scope > .td-feedback")?.remove();
    if (!canGiveFeedback(id)) return;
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
    for (const [action, path, name] of [["helpful", "M7 11v9H4v-9h3Zm0 0 4-8q2.5 0 2.5 3v3h5q2 0 1.6 2l-1.3 6.5Q18.4 20 17 20H7", "Helpful"],
      ["unhelpful", "M7 13V4H4v9h3Zm0 0 4 8q2.5 0 2.5-3v-3h5q2 0 1.6-2l-1.3-6.5Q18.4 4 17 4H7", "Not helpful"]]) {
      const b = document.createElement("button");
      b.type = "button";
      b.innerHTML = glyph(path);
      b.setAttribute("aria-label", name);
      b.title = name;
      b.addEventListener("click", () => {
        if (voted) return;
        if (!canGiveFeedback(id)) { box.remove(); return; }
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
  // The server sends the first tool's empty panel, which holds its place while the code loads.
  let panel = panelsEl.querySelector(`main[data-panel="${id}"]:empty`);
  if (!panel) {
    panel = document.createElement("main");
    panel.dataset.panel = id;
    panelsEl.appendChild(panel);
  }
  panel.hidden = id !== state.activeTab;
  try {
    // The panel contract: every member the shell calls or reads on what a tool's
    // mount returns. All are optional. A panel returns the ones it needs.
    //   onActivate: the tool opened, or came back with the page.
    //   onDeactivate: another tool opened, the page is leaving or the chat cancelled. Stop work and sound.
    //   dispose: the chat closed the panel for good.
    //   onStandaloneReady: the panel is on a web page, not in a chat.
    //   onHostConnected: the chat app answered, so what it can do is known.
    //   onHashChange: the part of the address after # changed.
    //   onResize: the app changed size.
    //   prepareOnOpen: the chat asked again for the tool that is already open.
    //   acceptFiles(files, { via }): files were dropped, pasted or sent by another tool.
    //   applyInput({ text, voice }, { host }): input from a link, another tool or the chat (host). Return false to refuse it.
    //   preloadModel(report, signal, savedOnly): get the model ready before there is a job.
    //   modelReady: the model is loaded.
    //   modelBusy: a job is using the model.
    //   releaseModel: the saved model is being deleted and no job is using it. Let go of the loaded copy.
    //   clearCache(deletion): every saved model is being deleted, even during a job. Stop it and let go.
    //     (The shell uses one of these two if the panel lacks the other.)
    //   modelRemoved: Clear cache deleted the saved image model. Image Generator only.
    //   hasAudioWork: clearing would discard finished audio, so ask first. Text to Speech only.
    //   isRecording: opening another tool would lose a recording, so refuse.
    //   changes: counts edits and runs, so a late chat reply cannot claim them.
    const instance = def.mount({
      container: panel,
      appEl,
      onStatus: (status) => {
        if (state.activeTab === def.id) setStatus(status);
      },
      onBusyChange(on) {
        if (typeof __SITE_BUILD__ !== "undefined") markModelUse(id, on);
        setBusy(on);
      },
      onModelUse: typeof __SITE_BUILD__ !== "undefined" ? on => markModelUse(id, on) : undefined,
      // `used` is false while this tool has not loaded its model yet.
      onCacheChanged: (used = true) => refreshCacheInfo(used && id),
      onSendToHost: sendSilentContext,
      browserLink: () => browserLink(app, def.id, state.browserQuery),
      copyText,
      grokVoice: state.grokVoice,
      isChatGPT: typeof __SITE_BUILD__ !== "undefined" ? undefined : () => !!app && (self.origin === "https://tooldrawer-app.web-sandbox.oaiusercontent.com" ||
        /chatgpt|openai/i.test(app.getHostVersion?.()?.name)),
      canDownload: typeof __SITE_BUILD__ !== "undefined" ? undefined : () => !!app?.getHostCapabilities()?.downloadFile,
      voiceLinkOpener: typeof __SITE_BUILD__ !== "undefined" ? undefined : () => app?.getHostCapabilities()?.openLinks
        ? url => app.openLink({ url }, { timeout: 8000 }) : null,
      // quiet: no result sound, for a voice that speaks for itself or an empty transcript.
      onResult(quiet) {
        if (app && state.activeTab === id) hostNotice(def.label + " result ready");
        if (typeof __SITE_BUILD__ !== "undefined" && state.activeTab === id && !quiet)
          document.dispatchEvent(new Event("td-result"));
        nudge();
        offerFeedback(panel, id);
      },
      openLocal(id, payload, stillSelected) {
        metric("action_taken","handoff",{tool:id});
        control("host.handoff_tool", { tool: id });
        withToolCode(id, () => {
          setActiveTab(id, true);
          const target = state.mountedTools.get(id);
          if (!target) return;
          if (payload instanceof File) target.acceptFiles?.([payload], { via: "other" });
          else target.applyInput?.(payload);
        }, "panel", stillSelected);
      },
      onOpenInVoice: !(site || toolById("voice")) ? null : (text) => {
        metric("action_taken","handoff",{tool:"voice"});
        control("host.handoff_voice");
        withToolCode("voice", () => {
          setActiveTab("voice", false);
          state.mountedTools.get("voice")?.applyInput?.({ text });
          document.getElementById("v-playBtn")?.focus();
        }, "panel");
      },
      isConnected: canSendContext,
      isStandalone: () => state.standalone,
      loadModel: site ? loadModel : undefined,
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
// What a chat without WebAssembly can still do, for the tool lists. Read when
// a list draws, because the host names itself after the panel loads.
function chatLimits() {
  if (typeof __SITE_BUILD__ !== "undefined" || state.standalone || canCompile()) return;
  return { grok: !!state.grokVoice?.matches(), saves: !!app?.getHostCapabilities()?.downloadFile };
}

export function syncSwitcher(tabId) {
  const def = toolById(tabId);
  if (!def || !switchBtn) return;
  const sound = document.getElementById("sound");
  const speech = tabId === "transcribe";
  const target = appEl.querySelector(!site && (tabId === "voice" || speech) ? ".hd" : ".tool-info");
  target.classList.toggle("site-sound", site && isWebsiteApp(tabId));
  if (site) showModelNote(tabId, target, () => state.mountedTools.get(tabId));
  if (sound.parentElement !== target) target.append(sound);
  switchNameEl.textContent = def.label;
  introEl.querySelector("h1, h2").setAttribute("aria-label", def.label);
  introEl.querySelector("p").textContent = (site ? websiteIntroFor(tabId) : speech ? "" : undefined) ?? def.blurb + ".";
  switchIconEl.innerHTML = site && isWebsiteApp(tabId) ? websiteArt(tabId, { lazy: false }) : toolIcon(def.id);
  if (switchKbdEl) switchKbdEl.textContent = SHORTCUT_LABEL;
  const ready = startingToolsCount();
  switchBtn.setAttribute(
    "aria-label",
    `Switch tool. ${def.label} is open. ${ready} ${ready === 1 ? "tool" : "tools"} ready.`
  );
  switchBtn.title = `Switch tool (${SHORTCUT_LABEL})`;
  if (state.drawerOpen) renderDrawerList();
}

export const { openDrawer, closeDrawer, setupDrawer, renderDrawerList } = createDrawer(state, {
  chooseTool, canWriteUrl, tick,
  onToggle: typeof __SITE_BUILD__ !== "undefined" ? undefined : open => {
    // Clear the previous library pick before a touch drawer adds its own history step.
    if (directoryBuild && open && state.activeTab === "home" && canWriteUrl()) rememberReturnTool(null);
  },
  chatRow: id => typeof __SITE_BUILD__ !== "undefined" ? {} : chatRow(id, chatLimits()),
  onSearch() {
    if (!drawerSearch.value.trim()) return;
    const matches = state.drawerMatched;
    metric("action_taken", matches ? "search_hit" : "search_empty", { matches, intent: classifyIntent(drawerSearch.value) });
  },
});

// Shared by the web header button and the library's Device & privacy button,
// so the app.clear_cache control is counted here once for either.
export async function clearDownloads(button) {
  // The image model is several GB in the site's private files, not in a cache.
  // Any build can find one, because a beta may have ended since it was saved.
  let images, saved, imageFailure;
  if (typeof __SITE_BUILD__ !== "undefined") {
    if (button.disabled) return;
    button.disabled = true;
    try {
      images = await import("../tools/image-model-removal.js");
      saved = await images.savedImageModel();
    } catch (err) {
      // A saved model may still be there. Clear the rest, but never call it done.
      imageFailure = "Couldn’t check for a saved image model. Reload the page, then clear the cache again.";
      reportError("storage", err, { err_site: "image_model" });
    } finally { button.disabled = false; }
  }
  const audio = state.mountedTools.get("voice")?.hasAudioWork();
  const title = "Clear downloaded models" + (saved ? ", including the image model" +
      (saved.bytes >= 1e8 ? " (" + (saved.bytes / 1e9).toFixed(1) + " GB)" : "") + (audio ? "," : "") : "") +
    (audio ? " and discard Text to Speech audio?" : "?");
  const text = (audio ? "Save any WAV you want to keep first. " : saved ? "Saved pictures stay. " : "") +
    "Models will download again when needed.";
  if ((audio || saved) && !await (state.askHere?.(button, title, text, "Clear", "Keep them") ?? ask(title, text, "Clear", "Keep them"))) {
    control("app.clear_cache_cancel");
    return;
  }
  if (site) stopModelDownloads();
  control("app.clear_cache");
  tick();
  const label = button.textContent;
  button.disabled = true;
  button.textContent = "Clearing…";
  try {
    let denied = !!imageFailure;
    const deletion = (async () => {
      const names = (await caches.keys()).filter(name => ownedBuckets.includes(name));
      await Promise.all(names.map(name => caches.delete(name)));
      // After the models, or the line under the tool would find one and save the pages again.
      if (site) await forgetOffline();
    })().catch(err => { denied = true; reportError("storage", err, { err_site: "clear_caches" }); });
    for (const tool of state.mountedTools.values()) {
      if (tool.clearCache) tool.clearCache(deletion);
      else if (!tool.modelBusy) await tool.releaseModel?.();
    }
    await Promise.all([
      deletion,
      import("./clear-ocr.js").then(m => m.clearOCR()).catch(err => { denied = true; lazyFailed(null, "storage")(err); }),
      saved && images.removeImageModel().then(() => state.mountedTools.get("generate-image")?.modelRemoved?.(), err => {
        denied = true;
        imageFailure = err?.code === "busy"
          ? "The image model is in use. Finish or cancel the picture, then clear the cache again."
          : "Couldn’t delete the image model. Close other ToolDrawer tabs, then clear the cache again.";
        if (err?.code !== "busy") reportError("storage", err, { err_site: "image_model" });
      }),
    ]);
    await refreshCacheInfo("cleared");
    // The website button shows no other reply. Never let it look finished.
    if (imageFailure && cacheInfoEl) cacheInfoEl.textContent = imageFailure;
    metric("action_taken", denied ? "cache_failed" : "cache_clear");
    return imageFailure ?? (denied ? "Cache unavailable here." : "Cleared. Models download again when needed.");
  } finally {
    button.textContent = label;
    button.disabled = false;
  }
}

export function showLibrary() {
  // The standalone build uses the website home. Only chat and the focused
  // directory build mount a library inside the panel.
  if (typeof __SITE_BUILD__ !== "undefined") return;
  if (keepsRecording("home")) return;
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
      if (directoryBuild && canWriteUrl()) rememberReturnTool(id);
      chooseTool(id);
      switchBtn.focus({ preventScroll: true });
    }, copyText, () => diagnostics(state.connected, canSendContext()), clearDownloads,
    id => state.mountedTools.get(id)?.modelReady, chatLimits);
    state.mountedTools.set("home", home);
  }
  clearRecovery();
  state.activeTab = "home";
  opened("home","library");
  panelsEl.querySelectorAll("main[data-panel]").forEach(p => p.hidden = p.dataset.panel !== "home");
  switchNameEl.textContent = "All tools";
  switchIconEl.replaceChildren();
  introEl.querySelector("h1, h2").setAttribute("aria-label", "All tools");
  introEl.querySelector("p").textContent = "";
  switchBtn.setAttribute("aria-label", "Switch tool. All tools are open.");
  setStatus({ strong: "On device", rest: ", free" });
  hostNotice("ToolDrawer opened");
  home.onActivate();
}

function chooseTool(id) {
  if (!toolById(id) && catalogReady()) return;
  if (keepsRecording(id)) return closeDrawer({ focusSwitcher: true });
  state.chosePanel = true;
  state.panelRevision++;
  if (drawerSearch.value.trim()) {
    const rank = [...drawerList.querySelectorAll("button.dr-item")].findIndex(b => b.dataset.tool === id) + 1;
    if (rank) metric("action_taken", "tool_card", {tool:id, rank, intent:classifyIntent(drawerSearch.value)});
  }
  const switching = id !== state.activeTab;
  if (switching) setActiveTab(id, true);
  else if (site && state.pendingTab) {
    state.pendingTab = null;
    showOpening();
  }
  // The new tool's address takes over the picker's Back step, even when its code is still loading.
  closeDrawer({ focusSwitcher: true, keepStep: switching });
}
