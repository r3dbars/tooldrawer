import { opened, startMetrics, metric, outcome, reporting } from "./metrics.js";
import { classifyIntent } from "../tools/intent-category.js";
import { assetBase } from "../tools/examples.js";
import { library, remember } from "./library.js";
import { diagnostics } from "../tools/capabilities.js";
import { directoryBuild } from "../edition.js";
import { workflowIntent } from "../tools/workflow-intent.js";
import { takeAudio } from "./handoff.js";
import { intentFor, fallbackTools } from "../tools/intent.js";
import {
  TOOL_REGISTRY,
  TOOL_CATEGORIES,
  toolById,
  toolByPath,
  toolInCategory,
} from "../tools/registry.js";
import { validVideoId, videoUrl } from "../youtube.js";
import { browserLink, el } from "../tools/controls.js";
import { setupTapeKeys } from "./tape-keys.js";
import { tick, setupSound } from "./sfx.js";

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
const hostStatusEl = document.getElementById("hostStatus");
const soundEl = document.getElementById("sound");
const hdEl = appEl?.querySelector(".hd");
const toolInfoEl = appEl?.querySelector(".tool-info");
const introH1El = introEl?.querySelector("h1");
const introPEl = introEl?.querySelector("p");
const dropzoneH3El = dropzoneEl?.querySelector("h3");
const panelEls = new Map();
let activePanelEl = null;
const toolMap = new Map(TOOL_REGISTRY.map((t) => [t.id, t]));
const toolOf = (id) => toolMap.get(id) || null;
const dialogs = document.getElementsByTagName?.("dialog");
function openDialog(hostOnly) {
  if (!dialogs) return document.querySelector(hostOnly ? "dialog.host-save[open]" : "dialog[open]");
  for (let i = 0; i < dialogs.length; i++) {
    const d = dialogs[i];
    if (d.open && (!hostOnly || d.classList.contains("host-save"))) return d;
  }
  return null;
}
const READY_SUFFIX = `${TOOL_REGISTRY.length} ${TOOL_REGISTRY.length === 1 ? "tool" : "tools"} ready.`;
const NON_TEXT_INPUTS = new Set(["button", "checkbox", "radio", "range", "submit", "reset", "file", "color", "image"]);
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
let switchImg, switchImgId;
function setSwitchIcon(id) {
  switchImg ??= Object.assign(el("img"), { alt: "", width: 64, height: 64, loading: "lazy", decoding: "async" });
  if (switchImgId !== id) {
    switchImgId = id;
    switchImg.hidden = false;
    switchImg.src = `${assetBase}/art/${id}.webp`;
  }
  if (switchImg.parentElement !== switchIconEl) switchIconEl.replaceChildren(switchImg);
}

const ESC_MAP = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ESC_MAP[c]);

function setStatusHtml(html) {
  statusTextEl.innerHTML = html;
}

function setBusy(on) {
  appEl.classList.toggle("busy", Boolean(on));
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Fall through to the legacy path (non-secure contexts, some iframes).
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
    return ok;
  } catch {
    return false;
  }
}

async function refreshCacheInfo() {
  if (!cacheInfoEl || standaloneBar?.hidden) return;
  try {
    const est = await navigator.storage.estimate();
    const mb = (est.usage || 0) / 1e6;
    cacheInfoEl.textContent =
      mb < 1 ? "Local cache: empty" : mb >= 1000 ? `Local cache: ${(mb / 1000).toFixed(1)} GB` : `Local cache: ${mb.toFixed(0)} MB`;
  } catch {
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
    const result = await app.updateModelContext({
      ...(formats.text && { content: [{ type: "text", text: summary }] }),
      ...(formats.structuredContent && { structuredContent: structured }),
    }, { timeout: 15000 });
    report(result.isError ? "context_failed" : "context_sent");
    return !result.isError;
  } catch {
    report("context_failed");
    return false;
  }
}

// ---------- Routing (standalone only writes the URL) ----------
function canWriteUrl() {
  return state.standalone && /^https?:$/.test(window.location.protocol);
}

function syncTitle(tabId) {
  if (!state.standalone) return;
  const def = toolOf(tabId);
  if (state.syncPage) return state.syncPage(tabId, def.label);
  document.title = def?.title ? `${def.title} \u00b7 ToolDrawer` : SITE_TITLE;
}

function syncUrl(tabId) {
  if (!canWriteUrl()) return;
  const def = toolOf(tabId);
  if (!def?.path) return;
  try {
    let qs = "";
    if (window.location.search) {
      const params = new URLSearchParams(window.location.search);
      params.delete("tab");
      params.delete("text");
      params.delete("voice");
      qs = params.toString();
    }
    const hash = tabId !== "transcribe" && location.hash.startsWith("#youtube=") ? "" : location.hash;
    const next = (directoryBuild ? "/claude" : "") + def.path + (qs ? `?${qs}` : "") + hash;
    const cur = window.location.pathname + window.location.search + window.location.hash;
    if (next !== cur) history.pushState(null, "", next);
  } catch {
    // Sandboxed contexts can refuse history writes. Routing still works in memory.
  }
}

function initialTab() {
  if (window.location.search) {
    const q = new URLSearchParams(window.location.search).get("tab");
    if (q && toolOf(q)) return { id: q, explicit: true };
  }
  if (directoryBuild && location.pathname === "/claude/home") return { id: "home", explicit: true };
  const byPath = toolByPath(directoryBuild ? location.pathname.replace(/^\/claude/, "") : location.pathname);
  if (byPath) return { id: byPath.id, explicit: true };
  return { id: TOOL_REGISTRY[0].id, explicit: false };
}

function hostNotice(message, error = false) {
  const status = hostStatusEl || document.getElementById("hostStatus");
  status.className = error ? "err" : "sr-only";
  status.textContent = message;
}

function showPanel(id) {
  const next = panelEls.get(id);
  if (activePanelEl && activePanelEl !== next) activePanelEl.hidden = true;
  if (next) next.hidden = false;
  activePanelEl = next || null;
}

function setActiveTab(tabId, playSound = false, { updateUrl = true } = {}) {
  if (tabId === "home") return showLibrary();
  const tool = ensureTool(tabId);
  if (!tool) return;
  const prevId = state.activeTab;
  if (prevId !== tabId) {
    stopActiveTool();
  }
  if (app && prevId !== tabId)
    hostNotice(toolOf(tabId).label + " opened");
  state.activeTab = tabId;
  opened(tabId, playSound ? "switch" : updateUrl && app ? "host" : "route");
  if ((directoryBuild && state.standalone) || (app && (prevId !== tabId || state.connected))) remember(tabId);
  if (playSound) tick(true);

  syncSwitcher(tabId);
  showPanel(tabId);

  tool.onActivate?.();

  if (updateUrl) {
    syncUrl(tabId);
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
    const box = el("div", "td-feedback");
    box.setAttribute("role", "group");
    box.setAttribute("aria-label", "Was this result helpful?");
    const label = el("span", "", "Helpful?");
    label.setAttribute("aria-live", "polite");
    box.append(label);
    let voted = false;
    for (const [action, glyph, name] of [["helpful", "👍", "Helpful"], ["unhelpful", "👎", "Not helpful"]]) {
      const b = el("button", "", glyph);
      b.type = "button";
      b.setAttribute("aria-label", name);
      b.title = name;
      b.addEventListener("click", () => {
        if (voted) return;
        voted = true;
        box.replaceChildren(label);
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
  const def = toolOf(id);
  if (!def) return;
  const panel = document.createElement("main");
  panel.dataset.panel = id;
  panel.hidden = id !== state.activeTab;
  panelsEl.appendChild(panel);
  panelEls.set(id, panel);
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
      grokVoice: state.grokVoice,
      isChatGPT: typeof __SITE_BUILD__ !== "undefined" ? undefined : () => !!app && (self.origin === "https://tooldrawer-app.web-sandbox.oaiusercontent.com" ||
        /chatgpt|openai/i.test(app.getHostVersion?.()?.name)),
      canDownload: typeof __SITE_BUILD__ !== "undefined" ? undefined : () => !!app?.getHostCapabilities()?.downloadFile,
      voiceLinkOpener: typeof __SITE_BUILD__ !== "undefined" ? undefined : () => app?.getHostCapabilities()?.openLinks
        ? url => app.openLink({ url }, { timeout: 8000 }) : null,
      onResult() {
        if (app && state.activeTab === id) hostNotice(def.label + " result ready");
        nudge();
        offerFeedback(panel, id);
      },
      openLocal(id, payload) {
        setActiveTab(id, true);
        const target = state.mountedTools.get(id);
        if (!target) return;
        if (payload instanceof File) {
          if (target.transcribeFile) target.transcribeFile(payload);
          else target.acceptFiles?.([payload]);
        }
        else target.applyInput(payload);
      },
      onOpenInVoice: !toolOf("voice") ? null : (text) => {
        setActiveTab("voice", false);
        state.mountedTools.get("voice")?.applyInput?.({ text });
        document.getElementById("v-playBtn")?.focus();
      },
      isConnected: canSendContext,
      isStandalone: () => state.standalone,
    });
    if (state.standalone) instance.onStandaloneReady?.();
    if (state.connected) instance.onHostConnected?.();
    state.mountedTools.set(id, instance);
    return instance;
  } catch (error) {
    panelEls.delete(id);
    panel.remove();
    throw error;
  }
}

function stopActiveTool() {
  openDialog(true)?.close();
  state.mountedTools.get(state.activeTab)?.onDeactivate?.();
}

// New links keep scripts in the fragment. Accept older query links too.
function applyQueryPrefill(route) {
  const params = new URLSearchParams(window.location.search);
  const fragment = new URLSearchParams(window.location.hash.slice(1));
  const video = fragment.get("youtube");
  if (route.id === "transcribe" && validVideoId(video)) {
    ensureTool("transcribe")?.applyInput({ text: videoUrl(video) });
    return;
  }
  if (directoryBuild) return;
  const text = fragment.get("text") ?? params.get("text");
  if (fragment.has("text") || params.has("text")) {
    const clean = new URL(location.href);
    clean.searchParams.delete("text");
    if (fragment.has("text")) clean.hash = "";
    try { history.replaceState(history.state, "", clean); } catch { /* restricted host */ }
  }
  const voice = params.get("voice");
  if (!(text && text.trim()) && !voice) return;
  const args = {};
  if (text && text.trim()) args.text = text.slice(0, 8000);
  if (voice) args.voice = voice.trim();
  if (!route.explicit || route.id === "voice") {
    setActiveTab("voice", false, { updateUrl: false });
  }
  ensureTool("voice")?.applyInput?.(args);
}

// ---------- Tool switcher + Tool Drawer sheet ----------
// Keep both deep links and their drafts, including the original MCP actions.
const voiceModes = document.getElementById("voiceModes");
const hasVoiceModes = toolOf("voice") && toolOf("audiobook");
for (const button of voiceModes.children) {
  button.onclick = (event) => {
    if (button.dataset.voiceMode === state.activeTab) return;
    state.chosePanel = true;
    state.panelRevision = (state.panelRevision || 0) + 1;
    setActiveTab(button.dataset.voiceMode, false);
    if (event.detail === 0) (state.activeTab === "voice" ? switchBtn : button).focus();
  };
}

function syncSwitcher(tabId) {
  const def = toolOf(tabId);
  if (!def || !switchBtn) return;
  const narration = hasVoiceModes && (tabId === "voice" || tabId === "audiobook");
  // Keep the alternate input available without making it a first-run decision.
  if (tabId === "voice" && hasVoiceModes) {
    if (voiceModes.parentElement !== toolInfoEl) toolInfoEl.prepend(voiceModes);
  } else if (voiceModes.parentElement !== appEl) panelsEl.before(voiceModes);
  const target = tabId === "voice" ? hdEl : toolInfoEl;
  if (soundEl.parentElement !== target) target.append(soundEl);
  voiceModes.hidden = !narration;
  if (narration) {
    for (const button of voiceModes.children)
      button.setAttribute("aria-pressed", String(button.dataset.voiceMode === tabId));
  }
  switchNameEl.textContent = def.label;
  introH1El.setAttribute("aria-label", def.label);
  introPEl.textContent = narration ? "" : def.blurb + ".";
  setSwitchIcon(def.id);
  switchBtn.setAttribute("aria-label", `Switch tool. ${def.label} is open. ${READY_SUFFIX}`);
  if (state.drawerOpen) renderDrawerList();
}

function isTextEntry(el) {
  if (!el || !el.tagName) return false;
  if (el.isContentEditable) return true;
  const tag = el.tagName;
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  if (tag !== "INPUT") return false;
  return !NON_TEXT_INPUTS.has((el.type || "").toLowerCase());
}

function finePointer() {
  return Boolean(window.matchMedia?.("(hover: hover) and (pointer: fine)").matches);
}

const h = (tag, cls, ...kids) => { const n = el(tag, cls); n.append(...kids); return n; };
let drawerIndex, drawerIndexById, drawerCatEls, drawerMatched = [];
let drawerItems = [], drawerKbEl = null, drawerActiveBtn = null, drawerCatBit = 1;
let drawerUl, drawerSugHd, drawerEmptyEl, drawerEmptyTitle, drawerMode = 0;

function getDrawerIndex() {
  if (!drawerIndex) {
    drawerIndexById = new Map();
    drawerIndex = TOOL_REGISTRY.map((t) => {
      let mask = 0;
      for (let c = 0; c < TOOL_CATEGORIES.length; c++) if (toolInCategory(t, TOOL_CATEGORIES[c].id)) mask |= 1 << c;
      const e = {
        tool: t,
        low: t.label.toLowerCase(),
        hay: [t.label, t.title, t.blurb, t.shortDesc, t.model, t.category, ...(t.tags || [])].filter(Boolean).join(" ").toLowerCase(),
        mask,
      };
      drawerIndexById.set(t.id, e);
      return e;
    });
  }
  return drawerIndex;
}

function ensureDrawerCats() {
  if (drawerCatEls) return;
  const frag = document.createDocumentFragment();
  drawerCatEls = TOOL_CATEGORIES.map((c, i) => {
    const nEl = el("span", "n"), btn = h("button", "dr-cat", c.label, nEl);
    btn.type = "button";
    btn.dataset.cat = c.id;
    btn.setAttribute("aria-pressed", "false");
    frag.append(btn);
    return { id: c.id, bit: 1 << i, btn, nEl, p: false, z: false, n: -1 };
  });
  drawerCats.replaceChildren(frag);
}

const catCounts = new Int32Array(TOOL_CATEGORIES.length);
function syncDrawerCats() {
  ensureDrawerCats();
  const idx = getDrawerIndex(), q = String(state.drawerQuery || "").trim().toLowerCase(), intent = state.drawerIntent;
  let all = !q ? idx : (() => {
    const words = q.split(/\s+/);
    return idx.filter((e) => {
      const t = e.tool;
      return q === t.id || q === t.mcpToolName || q === e.low || intent === t.id || words.every((w) => e.hay.includes(w));
    });
  })();
  state.suggestions = all.length ? [] : (all = fallbackTools(state.drawerQuery).map((id) => drawerIndexById.get(id)).filter(Boolean));
  drawerMatched = all;
  catCounts.fill(0);
  const catLen = drawerCatEls.length;
  for (const e of all) for (let c = 0; c < catLen; c++) if (e.mask & (1 << c)) catCounts[c]++;
  for (let c = 0; c < catLen; c++) {
    const item = drawerCatEls[c], pressed = item.id === state.drawerCat, n = catCounts[c], zero = n === 0;
    if (pressed) drawerCatBit = item.bit;
    if (pressed !== item.p) item.btn.setAttribute("aria-pressed", String(item.p = pressed));
    if (zero !== item.z) item.btn.classList.toggle("zero", item.z = zero);
    if (n !== item.n) item.nEl.textContent = String(item.n = n);
  }
}

function ensureDrawerRow(e) {
  if (e.li) return e;
  const t = e.tool, spec = [t.model, t.size].filter(Boolean).join(" \u00b7 ");
  const img = Object.assign(el("img"), { alt: "", width: 64, height: 64, loading: "lazy", decoding: "async", src: `${assetBase}/art/grid/${t.id}.webp` });
  const name = h("span", "dr-name", el("b", "", t.label));
  if (spec) name.append(el("em", "", spec));
  const btn = Object.assign(h("button", "dr-item", h("span", "dr-ico", img), h("span", "dr-tx", name, el("span", "dr-blurb", t.blurb || t.shortDesc || ""))),
    { type: "button", id: "drawer-" + t.id, tabIndex: -1 });
  btn.dataset.tool = t.id;
  return (e.li = h("li", "", btn), e.btn = btn, e);
}

function renderDrawerList() {
  const items = [];
  let nextActiveBtn = null, same = true;
  for (const e of drawerMatched) {
    if (!(e.mask & drawerCatBit)) continue;
    ensureDrawerRow(e);
    const i = items.length, idxStr = String(i);
    if (e.lastI !== idxStr) e.btn.dataset.i = e.lastI = idxStr;
    if (e.tool.id === state.activeTab) nextActiveBtn = e.btn;
    if (same && drawerItems[i] !== e.btn) same = false;
    items.push(e.btn);
  }
  if (items.length !== drawerItems.length) same = false;
  if (drawerActiveBtn !== nextActiveBtn) {
    drawerActiveBtn?.removeAttribute("aria-current");
    nextActiveBtn?.setAttribute("aria-current", "true");
    drawerActiveBtn = nextActiveBtn;
  }
  drawerItems = items;
  drawerCount.textContent = items.length === 1 ? "1 tool" : items.length + " tools";

  if (items.length) {
    const mode = state.suggestions.length ? 2 : 1;
    if (!same || drawerMode !== mode) {
      drawerUl ??= el("ul", "dr-list");
      const frag = document.createDocumentFragment();
      for (const b of items) frag.append(b.parentElement);
      drawerUl.replaceChildren(frag);
      if (drawerMode !== mode) {
        drawerMode = mode;
        if (mode === 2) drawerList.replaceChildren((drawerSugHd ??= el("h3", "dr-sec-hd", "Suggested tools")), drawerUl);
        else drawerList.replaceChildren(drawerUl);
      }
    }
  } else {
    if (!drawerEmptyEl) {
      drawerEmptyTitle = el("b");
      const reset = Object.assign(el("button", "hw-btn", "Show all tools"), { type: "button" });
      reset.setAttribute("data-drawer-reset", "");
      drawerEmptyEl = h("div", "dr-empty", drawerEmptyTitle, el("span", "", "Try voice, transcribe, photo, or privacy."), reset);
    }
    const q = state.drawerQuery.trim();
    drawerEmptyTitle.textContent = q ? `Nothing in the drawer for "${q}" yet` : "Nothing in this drawer yet";
    if (drawerMode !== 3) {
      drawerMode = 3;
      drawerList.replaceChildren(drawerEmptyEl);
    }
  }
  if (drawerList.scrollTop !== 0) drawerList.scrollTop = 0;
  setDrawerKb(state.drawerKb, { scroll: false });
}

function setDrawerKb(i, { focusItem = false, scroll = true, announce = false } = {}) {
  const len = drawerItems.length;
  const next = Math.min(len - 1, Math.max(0, i));
  state.drawerKb = next;
  if (next < 0) {
    if (drawerKbEl) {
      drawerKbEl.classList.remove("kb");
      drawerKbEl.tabIndex = -1;
      drawerKbEl = null;
    }
    return;
  }
  // Keep the list to one Tab stop. The rows remain native buttons, and
  // arrow keys can move the selection without taking focus from search.
  const el = drawerItems[next];
  if (drawerKbEl !== el) {
    if (drawerKbEl) {
      drawerKbEl.classList.remove("kb");
      drawerKbEl.tabIndex = -1;
    }
    el.classList.add("kb");
    el.tabIndex = 0;
    drawerKbEl = el;
  }
  if (announce) drawerCount.textContent = toolOf(el.dataset.tool).label + ", " + (next + 1) + " of " + len;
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
  drawerBrowse.href = directoryBuild ? FALLBACK_ORIGIN + "/claude/home" : web ? "/" : `${FALLBACK_ORIGIN}/`;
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
  state.drawerLastFocus = opener;
  state.drawerQuery = "";
  state.drawerIntent = null;
  state.suggestions = [];
  state.drawerCat = "all";
  drawerSearch.value = "";
  state.drawerKb = Math.max(0, TOOL_REGISTRY.findIndex((t) => t.id === state.activeTab));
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
      ((drawerActiveBtn && drawerItems.includes(drawerActiveBtn) ? drawerActiveBtn : null) || drawerSheet).focus({ preventScroll: true });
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

async function clearDownloads(control) {
  if (state.mountedTools.get("voice")?.hasAudioWork() &&
      !window.confirm("Clear downloaded models and discard Text to Speech audio? Save any WAV you want to keep first. Models will download again when needed.")) return;
  tick(true);
  const label = control.textContent;
  control.disabled = true;
  control.textContent = "Clearing…";
  try {
    let denied = false;
    const deletion = (async () => {
      const names = (await caches.keys()).filter(name => ownedCaches.has(name));
      await Promise.all(names.map(name => caches.delete(name)));
    })().catch(() => { denied = true; });
    for (const tool of state.mountedTools.values()) tool.clearCache?.(deletion);
    await Promise.all([deletion, takeAudio(null, true).catch(() => {})]);
    await refreshCacheInfo();
    metric("action_taken", denied ? "cache_failed" : "cache_clear");
    return denied ? "Cache unavailable here." : "Cleared. Models download again when needed.";
  } finally {
    control.textContent = label;
    control.disabled = false;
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
    const panel = document.createElement("main");
    panel.dataset.panel = "home";
    panelsEl.append(panel);
    panelEls.set("home", panel);
    home = library(panel, id => {
      chooseTool(id);
      switchBtn.focus({ preventScroll: true });
    }, copyText, () => diagnostics(state.connected, canSendContext()), clearDownloads,
    id => state.mountedTools.get(id)?.modelReady);
    state.mountedTools.set("home", home);
  }
  voiceModes.hidden = true;
  state.activeTab = "home";
  opened("home","library");
  showPanel("home");
  switchNameEl.textContent = "All tools";
  switchIconEl.replaceChildren();
  introH1El.setAttribute("aria-label", "All tools");
  introPEl.textContent = "";
  switchBtn.setAttribute("aria-label", "Switch tool. All tools are open.");
  setStatusHtml("<b>On device</b> · Free");
  hostNotice("ToolDrawer opened");
  home.onActivate();
}

function chooseTool(id) {
  if (!toolOf(id)) return;
  state.chosePanel = true;
  state.panelRevision = (state.panelRevision || 0) + 1;
  if (drawerSearch.value.trim()) {
    const rank = drawerItems.findIndex(b => b.dataset.tool === id) + 1;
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
  if (switchKbdEl) switchKbdEl.textContent = SHORTCUT_LABEL;
  switchBtn.title = `Switch tool (${SHORTCUT_LABEL})`;
  drawerSheet.tabIndex = -1;

  switchBtn.addEventListener("click", () => {
    if (state.drawerOpen) closeDrawer();
    else openDrawer(switchBtn);
  });

  drawerSearch.addEventListener("change", () => {
    if (!drawerSearch.value.trim()) return;
    const matches = drawerItems.length;
    metric("action_taken", matches ? "search_hit" : "search_empty", {
      matches, intent: classifyIntent(drawerSearch.value), fallback: !!state.suggestions.length,
    });
  });
  drawerSearch.addEventListener("input", () => {
    state.drawerQuery = drawerSearch.value;
    const q = state.drawerQuery.trim();
    state.drawerIntent = q ? (workflowIntent(q) || intentFor(q)) : null;
    state.drawerKb = 0;
    syncDrawerCats();
    renderDrawerList();
  });

  drawerEl.addEventListener("click", (e) => {
    if (e.target === drawerEl || e.target.closest("[data-close-drawer]")) {
      closeDrawer();
      return;
    }
    const item = e.target.closest("button.dr-item[data-tool]");
    if (item) {
      chooseTool(item.dataset.tool);
      return;
    }
    const cat = e.target.closest("button[data-cat]");
    if (cat) {
      if (cat.dataset.cat !== state.drawerCat) {
        tick(true);
        state.drawerCat = cat.dataset.cat;
        state.drawerKb = 0;
        syncDrawerCats();
        renderDrawerList();
      }
      return;
    }
    if (e.target.closest("[data-drawer-reset]")) {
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
    const item = e.target.closest("button.dr-item[data-tool]");
    if (!item) return;
    const i = Number(item.dataset.i);
    if (i !== state.drawerKb) setDrawerKb(i, { scroll: false });
  });

  document.addEventListener(
    "keydown",
    (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      const isK =
        (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && (e.key === "k" || e.key === "K");

      if (!state.drawerOpen) {
        if (!isK || state.modalOpen || e.repeat || isTextEntry(e.target) || openDialog()) return;
        e.preventDefault();
        e.stopPropagation();
        openDrawer();
        return;
      }

      if (openDialog()) return;
      if (e.key === "Escape" || isK) {
        e.preventDefault();
        e.stopPropagation();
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
        drawerKbEl?.click();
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
    },
    true
  );
}

// ---------- Page-wide drop to transcribe (standalone) ----------
function setupPageDrop() {
  if (!dropzoneEl) return;
  let depth = 0;
  const hasFiles = (e) => {
    const t = e.dataTransfer?.types;
    return !!t && (t.includes ? t.includes("Files") : Array.from(t).includes("Files"));
  };
  const hide = () => {
    depth = 0;
    dropzoneEl.classList.remove("show");
  };

  window.addEventListener("dragenter", (e) => {
    if (!hasFiles(e) || state.modalOpen) return;
    e.preventDefault();
    if (state.drawerOpen) closeDrawer({ restoreFocus: false });
    if (depth === 0) {
      const label = state.mountedTools.get(state.activeTab)?.acceptFiles ? toolOf(state.activeTab).label : "Transcribe";
      dropzoneH3El.textContent = "Drop to open in " + label;
      dropzoneEl.classList.add("show");
    }
    depth++;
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
    if (active?.acceptFiles) return active.acceptFiles([...e.dataTransfer.files]);
    if (state.activeTab !== "transcribe") setActiveTab("transcribe", true);
    state.mountedTools.get("transcribe")?.transcribeFile?.(file);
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
      button.onclick = () => location.assign(FALLBACK_ORIGIN + "/#add");
    }
  }
  setupPageDrop();
  // Follow related links in the current drawer so Back restores unsaved work.
  document.getElementById("tool-guide")?.addEventListener("click", event => {
    if (event.defaultPrevented || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = event.target.closest("a[href]");
    const tool = link?.origin === location.origin && toolByPath(link.pathname);
    if (!tool) return;
    event.preventDefault();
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

  if (toolByPath(window.location.pathname) || new URLSearchParams(window.location.search).has("tab")) {
    syncTitle(state.activeTab);
  }
  async function pickupAudioHandoff(token) {
    const tool = state.mountedTools.get("transcribe");
    window.history.replaceState(null, "", window.location.pathname + window.location.search);
    let expired = false;
    const fail = () => {
      expired = true;
      tool?.handoffFailed();
    };
    const timer = setTimeout(fail, 15000);
    try {
      const record = await takeAudio(token);
      if (expired || state.activeTab !== "transcribe") return;
      if (!record?.file || Date.now() - record.savedAt > 120000) return fail();
      const file = record.file instanceof File ? record.file :
        new File([record.file], record.name || "audio", { type: record.type || "audio/mpeg" });
      tool?.transcribeFile(file);
    } catch {
      if (!expired) fail();
    } finally {
      clearTimeout(timer);
    }
  }

  if (window.location.hash === "#drawer" && !state.modalOpen) openDrawer();
  const token = new URLSearchParams(window.location.hash.slice(1)).get("handoff");
  if (token !== null && state.activeTab === "transcribe") void pickupAudioHandoff(token);
  else void takeAudio().catch(() => {});
  window.addEventListener("hashchange", () => {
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

export async function boot(host, { syncPage, connectHost, mountTabAudio, grokVoice, installAddDialog }) {
  setupTapeKeys({ useThock: key => key.matches(".transport button") });
  state.syncPage = syncPage;
  state.mountTabAudio = mountTabAudio;
  state.grokVoice = grokVoice;
  app = host;
  const embedded = app && window.self !== window.top;
  startMetrics(embedded ? "panel" : "app", !!embedded);
  // Upgrade the static, no-script heading into the same switcher in both hosts.
  introH1El.replaceChildren(switchBtn);
  hdEl.append(introEl);
  introEl.hidden = false;
  document.getElementById("allToolsLink").hidden = embedded || directoryBuild;
  for (const parent of [switchIconEl, drawerList]) {
    parent.addEventListener("error", e => {
      if (e.target instanceof HTMLImageElement) e.target.hidden = true;
    }, true);
  }
  const route = embedded ? { id: TOOL_REGISTRY[0].id } : initialTab();
  setupSound({ defaultOn: route.id === "voice", volume: .85 });
  state.activeTab = route.id;
  setActiveTab(route.id, false, { updateUrl: false });
  window.addEventListener("pagehide", stopActiveTool);
  window.addEventListener("pageshow", event => {
    if (event.persisted) state.mountedTools.get(state.activeTab)?.onActivate?.();
  });
  window.addEventListener("paste", event => {
    const clipFiles = event.clipboardData?.files;
    if (!clipFiles?.length || state.modalOpen || state.drawerOpen) return;
    if (event.target.closest?.('input,textarea,[contenteditable]')) return;
    if (openDialog() || !toolOf(state.activeTab)?.accept?.includes("image/")) return;
    const files = Array.from(clipFiles).filter(f=>f.type.startsWith("image/"));
    if (!files.length) return;
    event.preventDefault();
    state.mountedTools.get(state.activeTab)?.acceptFiles(files);
  });
  setupDrawer();
  setupResizeObservers();
  if (embedded || directoryBuild) {
    const brand = hdEl.querySelector(".brand");
    const home = document.createElement("button");
    home.className = "brand";
    home.type = "button";
    home.setAttribute("aria-label", "Open ToolDrawer home");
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
  }
  if (embedded) {
    connectHost(app, { state, setActiveTab, closeDrawer, stopActiveTool, hostNotice, drawerBrowse });
  } else {
    applyQueryPrefill(route);
    setupStandalone(installAddDialog);
  }

  await refreshCacheInfo();
}
