import { intentFor, fallbackTools } from "../tools/intent.js";
import {
  TOOL_REGISTRY,
  UPCOMING_TOOLS,
  TOOL_CATEGORIES,
  toolById,
  toolByPath,
  resolveTool,
  toolInCategory,
  toolMatchesQuery,
} from "../tools/registry.js";
import { KOKORO_VOICES } from "../tools/voice.js";
import { browserLink } from "../tools/controls.js";
import { tick } from "./sfx.js";

import { HOSTED_MCP_URL, CLAUDE_CONNECTORS_URL, CHATGPT_PLUGINS_URL, SETUP } from "../connectors.js";

const MCP_NAME = "tooldrawer";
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
const drawerBrowse = document.getElementById("drawerBrowse");
const panelsEl = document.getElementById("tool-panels");
const statusTextEl = document.getElementById("statusText");
const topbarEl = document.getElementById("topbar");
const introEl = document.getElementById("intro");
const standaloneBar = document.getElementById("standaloneBar");
const cacheInfoEl = document.getElementById("cacheInfo");
const clearCacheBtn = document.getElementById("clearCacheBtn");
const dropzoneEl = document.getElementById("dropzone");
const modalEl = document.getElementById("addModal");
const mcpUrlText = document.getElementById("mcpUrlText");
const hostSeg = document.getElementById("hostSeg");
const hostPanel = document.getElementById("hostPanel");
const cliList = document.getElementById("cliList");

const state = {
  connected: false,
  standalone: false,
  activeTab: TOOL_REGISTRY[0].id,
  mountedTools: new Map(),
  nudged: false,
  modalOpen: false,
  modalHost: "claude",
  lastFocus: null,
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

// ---------- Tool icons (keyed by registry `icon`) ----------
const TOOL_ICONS = {
  trace: '<path d="M4 20l5-1L21 7l-4-4L5 15zM14 6l4 4"/>',
  erase: '<path d="M3 14L14 3l7 7-10 10H8zM8 9l7 7M11 20h10"/>',
  compare: '<path d="M3 3h7v18H3zM14 3h7v18h-7zM5 9h3M16 9h3M17.5 7.5v3"/>',
  "client-check": '<circle cx="9" cy="7" r="4"/><path d="M2 21c0-9 10-10 13-6m-2 3 3 3 6-7"/>',
  "fit-thread": '<path d="M3 4h18v12H9l-6 5zM7 8h10M7 12h6"/>',
  dumpling: '<path d="M2 14c0-5 7-6 10-11 3 5 10 6 10 11 0 8-20 8-20 0zM8 12v1m8-1v1m-6 2q2 2 4 0"/>',
  voice: '<path d="M4 10v4M8 7v10M12 4v16M16 8v8M20 10.5v3"/>',
  transcribe: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/>',
  cutout:
    '<path d="M4 8V5.5A1.5 1.5 0 0 1 5.5 4H8M16 4h2.5A1.5 1.5 0 0 1 20 5.5V8M20 16v2.5a1.5 1.5 0 0 1-1.5 1.5H16M8 20H5.5A1.5 1.5 0 0 1 4 18.5V16"/><circle cx="12" cy="10" r="2.6"/><path d="M7.6 17.2a4.6 4.6 0 0 1 8.8 0"/>',
  extract: '<path d="M4 8V5.5A1.5 1.5 0 0 1 5.5 4H8M16 4h2.5A1.5 1.5 0 0 1 20 5.5V8M20 16v2.5a1.5 1.5 0 0 1-1.5 1.5H16M8 20H5.5A1.5 1.5 0 0 1 4 18.5V16"/><path d="M8.5 9.5h7M8.5 12.5h7M8.5 15.5h4"/>',
  redact: '<path d="M4 6.5h16M4 17.5h11"/><rect x="4" y="10" width="13" height="4" rx="1.2" fill="currentColor" stroke="none"/>',
  "clean-audio": '<path d="M3 12h3.2l2.1-5.5 3.4 11 3-8 1.9 2.5H21"/>',
  clip: '<circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M8 8l13 13M8 16L21 3"/>',
  caption: '<rect x="2" y="5" width="20" height="14" rx="3"/><path d="M6 12h4m3 0h5M6 15h12"/>',
  audiobook: '<path d="M3 5q4-2 9 1 5-3 9-1v14q-4-2-9 1-5-3-9-1zM12 6v14"/>',
  spreadsheet: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 10h18M3 15h18M10 10v10"/>',
  upscale: '<path d="M14 4h6v6M10 20H4v-6M20 4l-6.5 6.5M4 20l6.5-6.5"/>',
  cluster:
    '<circle cx="7" cy="8" r="2.6"/><circle cx="17" cy="8" r="2.6"/><circle cx="12" cy="16.5" r="2.6"/><path d="M9.1 9.9l1.6 4.1M14.9 9.9l-1.6 4.1"/>',
  tool: '<rect x="4" y="5" width="16" height="14" rx="2.5"/><path d="M10 9h4"/>',
};

const iconSvg = (key) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${
    TOOL_ICONS[key] || TOOL_ICONS.tool
  }</svg>`;

const escapeHtml = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

function moveThumb(seg, noAnim = false) {
  if (!seg) return;
  const active = seg.querySelector('[aria-selected="true"],[aria-checked="true"]');
  const thumb = seg.querySelector(".thumb");
  if (!active || !thumb || !active.offsetWidth) return;
  if (noAnim) thumb.style.transition = "none";
  thumb.style.width = active.offsetWidth + "px";
  thumb.style.transform = `translateX(${active.offsetLeft - 2}px)`;
  if (noAnim) {
    void thumb.offsetWidth;
    thumb.style.transition = "";
  }
}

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
  if (!cacheInfoEl) return;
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
  const formats = state.connected && app.getHostCapabilities()?.updateModelContext;
  return !!(formats?.text || formats?.structuredContent);
}

async function sendSilentContext({ summary, structured }) {
  if (!canSendContext()) return false;
  try {
    // Silent handoff: adds context for the model without posting a chat message.
    const formats = app.getHostCapabilities().updateModelContext;
    const result = await app.updateModelContext({
      ...(formats.text && { content: [{ type: "text", text: summary }] }),
      ...(formats.structuredContent && { structuredContent: structured }),
    }, { timeout: 15000 });
    return !result.isError;
  } catch {
    return false;
  }
}

// ---------- Routing (standalone only writes the URL) ----------
function canWriteUrl() {
  return state.standalone && /^https?:$/.test(window.location.protocol);
}

function syncTitle(tabId) {
  if (!state.standalone) return;
  if (state.syncPage) return state.syncPage(tabId);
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
    const next = def.path + (qs ? `?${qs}` : "") + window.location.hash;
    const cur = window.location.pathname + window.location.search + window.location.hash;
    if (next !== cur) history.pushState(null, "", next);
  } catch {
    // Sandboxed contexts can refuse history writes. Routing still works in memory.
  }
}

function initialTab() {
  const q = new URLSearchParams(window.location.search).get("tab");
  if (q && toolById(q)) return { id: q, explicit: true };
  const byPath = toolByPath(window.location.pathname);
  if (byPath) return { id: byPath.id, explicit: true };
  return { id: TOOL_REGISTRY[0].id, explicit: false };
}

function setActiveTab(tabId, playSound = false, { updateUrl = true } = {}) {
  const tool = ensureTool(tabId);
  if (!tool) return;
  const prevId = state.activeTab;
  if (prevId !== tabId) {
    stopActiveTool();
  }
  if (app && prevId !== tabId)
    document.getElementById("hostStatus").textContent = toolById(tabId).label + " opened";
  state.activeTab = tabId;
  if (playSound) tick(true);

  syncSwitcher(tabId);

  panelsEl.querySelectorAll("main[data-panel]").forEach((p) => {
    p.hidden = p.dataset.panel !== tabId;
  });

  tool.onActivate?.();

  if (updateUrl) {
    syncUrl(tabId);
    syncTitle(tabId);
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
      appEl,
      onStatusHtml: (html) => {
        if (state.activeTab === def.id) setStatusHtml(html);
      },
      onBusyChange: setBusy,
      onCacheChanged: refreshCacheInfo,
      onSendToHost: sendSilentContext,
      browserLink: () => browserLink(app, def.id),
      onResult: nudge,
      openLocal(id, payload) {
        setActiveTab(id, true);
        const target = state.mountedTools.get(id);
        if (payload instanceof File) target.transcribeFile(payload);
        else target.applyInput(payload);
      },
      onOpenInVoice: (text) => {
        setActiveTab("voice", false);
        state.mountedTools.get("voice")?.applyInput?.({ text });
      },
      isConnected: canSendContext,
      isStandalone: () => state.standalone,
      moveThumb,
    });
    if (state.standalone) instance.onStandaloneReady?.();
    if (state.connected) instance.onHostConnected?.();
    state.mountedTools.set(id, instance);
    return instance;
  } catch (error) {
    panel.remove();
    throw error;
  }
}

// Compare only the last host prefill, never the user's current edits. Hosts can
// replay the same invocation as input, structured output and legacy JSON.
let lastPrefill, chosePanel = false;
function applyToolPayload(payload, fallback) {
  const hint = payload?.tab ?? payload?.tool_id ?? fallback;
  const id = typeof hint === "string" && resolveTool(hint)?.id;
  if (!id || !toolById(id)) return false;

  const acceptsText = ["voice", "redact", "audiobook", "compare", "client-check", "fit-thread"].includes(id);
  const raw = acceptsText && typeof payload.text === "string" ? payload.text : "";
  const text = id === "voice" ? raw.trim() : raw;
  const name = id === "voice" && typeof payload.voice === "string" && payload.voice.trim().toLowerCase();
  const voice = name ? KOKORO_VOICES.find(v => v.id === name || v.name.toLowerCase() === name)?.id
    : id === "voice" && text ? KOKORO_VOICES[0].id : undefined;
  const prev = lastPrefill?.id === id ? lastPrefill : null;
  const input = {};
  if (text && (text !== prev?.text || (voice && voice !== prev?.voice))) input.text = text;
  if (voice && voice !== prev?.voice) input.voice = voice;
  if (prev && !input.text && !input.voice) return true;

  lastPrefill = { id, text: text || prev?.text, voice: voice || prev?.voice || KOKORO_VOICES[0].id };
  if (state.drawerOpen) closeDrawer({ restoreFocus: false });
  if (state.activeTab !== id) setActiveTab(id);
  if (input.text || input.voice) state.mountedTools.get(id).applyInput?.(input, { host: true });
  return true;
}

function handleToolInput({ arguments: args } = {}) {
  if (!args) return;
  // Several tools accept text. Wait for the result when the target is ambiguous.
  const tool = app.getHostContext()?.toolInfo?.tool?.name;
  applyToolPayload(args, tool ?? (typeof args.voice === "string" ? "voice" : undefined));
}

function handleToolResult(result) {
  if (result?.isError) return;
  if (applyToolPayload(result?.structuredContent)) return true;
  if (!Array.isArray(result?.content)) return;
  for (const block of result.content) {
    if (block?.type !== "text" || typeof block.text !== "string") continue;
    let payload;
    try { payload = JSON.parse(block.text); } catch { continue; }
    if (applyToolPayload(payload)) return true;
  }
}

function applyHostContext(context) {
  const { toolInfo, theme, safeAreaInsets } = context ?? {};
  if (theme === "light" || theme === "dark") document.documentElement.dataset.theme = theme;
  for (const edge of ["top", "right", "bottom", "left"]) {
    const px = safeAreaInsets?.[edge];
    if (Number.isFinite(px)) document.body.style.setProperty("--safe-" + edge, Math.min(100, Math.max(0, px)) + "px");
  }
  if (!chosePanel && !lastPrefill && toolInfo) applyToolPayload({ tab: toolInfo.tool?.name });
}

// Read-only compatibility for widgets without a working MCP Apps bridge.
function readWidget(globals) {
  if (!globals) return;
  applyHostContext({ theme: globals.theme, safeAreaInsets: globals.safeArea?.insets });
  const { toolOutput, toolInput } = globals;
  if (toolOutput?.isError) return;
  // Some widgets include the previous output alongside a new, unambiguous input.
  const output = toolOutput?.structuredContent ?? toolOutput;
  if (toolInput && lastPrefill && output?.tab === lastPrefill.id && output.text === lastPrefill.text &&
      (toolInput.tool_id || toolInput.voice)) {
    handleToolInput({ arguments: toolInput });
    return;
  }
  if (applyToolPayload(toolOutput) || handleToolResult(toolOutput)) return;
  if (toolInput) handleToolInput({ arguments: toolInput });
}

function stopActiveTool() {
  document.querySelector("dialog.host-save[open]")?.close();
  state.mountedTools.get(state.activeTab)?.onDeactivate?.();
}

function connectHost() {
  app.ontoolinput = handleToolInput;
  app.ontoolresult = handleToolResult;
  app.onhostcontextchanged = applyHostContext;

  // A legacy widget may deliver its only globals event during MCP negotiation.
  let earlyGlobals = [];
  const onGlobals = event => {
    if (timer === null) readWidget(event.detail?.globals);
    // Separate events can refer to different tools. Preserve their order
    // without retaining an unbounded number of host payloads.
    else {
      if (earlyGlobals.length === 16) earlyGlobals.shift();
      earlyGlobals.push(event.detail?.globals);
    }
  };
  const fallback = () => {
    if (timer === null) return;
    clearTimeout(timer);
    timer = null;
    readWidget(window.openai);
    earlyGlobals.forEach(readWidget);
    earlyGlobals = null;
  };
  // A slow handshake can still succeed. Keep the frame embedded throughout.
  let timer = setTimeout(fallback, 2500);
  window.addEventListener("openai:set_globals", onGlobals);
  let closed = false;
  app.addEventListener("toolcancelled", stopActiveTool);
  app.onteardown = () => {
    closed = true;
    document.querySelector("dialog.host-save[open]")?.close();
    clearTimeout(timer);
    timer = null;
    window.removeEventListener("openai:set_globals", onGlobals);
    state.connected = false;
    for (const tool of state.mountedTools.values()) {
      tool.onDeactivate?.();
      tool.dispose?.();
    }
    return {};
  };
  app.connect().then(() => {
    if (closed) return;
    earlyGlobals = null;
    clearTimeout(timer);
    window.removeEventListener("openai:set_globals", onGlobals);
    applyHostContext(app.getHostContext());
    state.connected = true;
    for (const tool of state.mountedTools.values()) tool.onHostConnected?.();
  }, fallback);
}

// New links keep scripts in the fragment. Accept older query links too.
function applyQueryPrefill(route) {
  const params = new URLSearchParams(window.location.search);
  const fragment = new URLSearchParams(window.location.hash.slice(1));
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
function syncSwitcher(tabId) {
  const def = toolById(tabId);
  if (!def || !switchBtn) return;
  switchNameEl.textContent = def.label;
  introEl.querySelector("h1").textContent = def.label;
  introEl.classList.toggle("speaker", tabId === "voice");
  introEl.querySelector("p").textContent = def.blurb + ".";
  switchIconEl.innerHTML = iconSvg(def.icon);
  const ready = TOOL_REGISTRY.length;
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

const matchesDrawer = t => toolMatchesQuery(t, state.drawerQuery, state.drawerIntent);
const drawerVisible = (list) =>
  list.filter(t => toolInCategory(t, state.drawerCat) && matchesDrawer(t));

function renderDrawerCats() {
  drawerCats.innerHTML = TOOL_CATEGORIES.map(
    (c) =>
      `<button type="button" class="dr-cat" data-cat="${escapeHtml(c.id)}" aria-pressed="false">${escapeHtml(
        c.label
      )}<span class="n"></span></button>`
  ).join("");
}

function syncDrawerCats() {
  const all = [...TOOL_REGISTRY, ...UPCOMING_TOOLS].filter(matchesDrawer);
  state.suggestions = all.length ? [] : fallbackTools(state.drawerQuery).map(toolById);
  all.push(...state.suggestions);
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
    <span class="dr-ico">${iconSvg(t.icon)}</span>
    <span class="dr-tx">
      <span class="dr-name"><b>${escapeHtml(t.label)}</b>${spec ? `<em>${escapeHtml(spec)}</em>` : ""}</span>
      <span class="dr-blurb">${escapeHtml(t.blurb || t.shortDesc || "")}</span>
    </span>
    <span class="dr-end"><span class="dr-on">Active</span><i class="kled" aria-hidden="true"></i></span>
  </button></li>`;
}

function soonRow(t) {
  return `<li><div class="dr-item soon" aria-disabled="true">
    <span class="dr-ico">${iconSvg(t.icon)}</span>
    <span class="dr-tx">
      <span class="dr-name"><b>${escapeHtml(t.label)}</b></span>
      <span class="dr-blurb">${escapeHtml(t.blurb || "")}</span>
    </span>
    <span class="badge">Soon</span>
  </div></li>`;
}

function renderDrawerList() {
  const live = state.suggestions.length
    ? state.suggestions.filter(t => toolInCategory(t, state.drawerCat))
    : drawerVisible(TOOL_REGISTRY);
  const soon = drawerVisible(UPCOMING_TOOLS);

  let html = "";
  if (live.length) {
    html += `<section class="dr-sec">
      <div class="dr-sec-hd"><h3>${state.suggestions.length ? "Suggested tools" : "Ready to use"}</h3><span>${live.length} on device</span></div>
      <ul class="dr-list">${live.map(liveRow).join("")}</ul>
    </section>`;
  }
  if (soon.length) {
    html += `<section class="dr-sec">
      <div class="dr-sec-hd"><h3>Coming to the drawer</h3><span>${soon.length} in the workshop</span></div>
      <ul class="dr-list">${soon.map(soonRow).join("")}</ul>
    </section>`;
  }
  if (!html) {
    const q = state.drawerQuery.trim();
    html = `<div class="dr-empty">
      <b>${q ? `Nothing in the drawer for "${escapeHtml(q)}" yet` : "Nothing in this drawer yet"}</b>
      <span>Try voice, transcribe, photo, or privacy.</span>
      <button type="button" class="hw-btn" data-drawer-reset>Show all tools</button>
    </div>`;
  }
  drawerList.innerHTML = html;
  drawerList.scrollTop = 0;
  setDrawerKb(state.drawerKb, { scroll: false });
}

function setDrawerKb(i, { focusItem = false, scroll = true } = {}) {
  const items = drawerList.querySelectorAll("button.dr-item[data-tool]");
  const next = Math.min(items.length - 1, Math.max(0, i));
  state.drawerKb = next;
  if (next < 0) {
    drawerSearch.removeAttribute("aria-activedescendant");
    return;
  }
  items.forEach((el, idx) => el.classList.toggle("kb", idx === next));
  const el = items[next];
  drawerSearch.setAttribute("aria-activedescendant", el.id);
  if (scroll) el.scrollIntoView({ block: "nearest" });
  if (focusItem) el.focus({ preventScroll: true });
}

function syncDrawerBrowse() {
  const web = state.standalone && /^https?:$/.test(window.location.protocol);
  drawerBrowse.href = web ? "/" : `${FALLBACK_ORIGIN}/`;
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
  ).filter((el) => el.offsetParent !== null);
}

// iOS keeps the layout viewport tall while the keyboard covers the search results.
function fitDrawer() {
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
  window.visualViewport?.addEventListener("resize", fitDrawer);
  window.visualViewport?.addEventListener("scroll", fitDrawer);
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
  window.visualViewport?.removeEventListener("resize", fitDrawer);
  window.visualViewport?.removeEventListener("scroll", fitDrawer);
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

function chooseTool(id) {
  if (!toolById(id)) return;
  chosePanel = true;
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
  drawerSheet.tabIndex = -1;
  renderDrawerCats();

  switchBtn.addEventListener("click", () => {
    if (state.drawerOpen) closeDrawer();
    else openDrawer(switchBtn);
  });

  drawerSearch.addEventListener("input", () => {
    state.drawerQuery = drawerSearch.value;
    state.drawerIntent = intentFor(state.drawerQuery);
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

  drawerBrowse.addEventListener("click", (e) => {
    if (!state.connected || !app.getHostCapabilities()?.openLinks) return;
    // Inside a chat host, ask the host to open the site instead of navigating the sandbox.
    e.preventDefault();
    const url = `${FALLBACK_ORIGIN}/`;
    app.openLink({ url }, { timeout: 8000 }).catch(() => ({ isError: true })).then(result => {
      if (result.isError) {
        drawerBrowse.textContent = url;
        drawerBrowse.style.userSelect = "text";
      }
    });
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
          closeDrawer();
          return;
        }
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          e.stopPropagation();
          setDrawerKb(state.drawerKb + (e.key === "ArrowDown" ? 1 : -1), { focusItem: e.target !== drawerSearch });
          return;
        }
        if (e.key === "Enter" && e.target === drawerSearch) {
          e.preventDefault();
          e.stopPropagation();
          drawerList.querySelector("button.dr-item.kb")?.click();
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
      openDrawer();
    },
    true
  );
}

// ---------- Add Everywhere modal ----------
const b64json = (obj) => btoa(JSON.stringify(obj));

const HOSTS = {
  claude: {
    name: "Claude",
    settings: CLAUDE_CONNECTORS_URL,
    action: "Connect Claude",
    ...SETUP.claude,
  },
  chatgpt: {
    name: "ChatGPT",
    settings: CHATGPT_PLUGINS_URL,
    action: "Copy URL & open ChatGPT",
    ...SETUP.chatgpt,
  },
};

function cliCommands(url) {
  return [
    { id: "claude-code", name: "Claude Code", cmd: `claude mcp add --transport http --scope user ${MCP_NAME} ${url}` },
    { id: "codex", name: "Codex CLI", cmd: `codex mcp add ${MCP_NAME} --url ${url}` },
    { id: "gemini", name: "Gemini CLI", cmd: `gemini mcp add --transport http ${MCP_NAME} ${url}` },
  ];
}

const COPY_ICON =
  '<svg class="i-idle" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>' +
  '<svg class="i-done" viewBox="0 0 24 24" aria-hidden="true"><path d="M5.5 12.6l4.1 4L18.5 7.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const OUT_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 16 16 8M9.5 8H16v6.5"/></svg>';

function renderHostPanel() {
  const h = HOSTS[state.modalHost];
  hostPanel.setAttribute("aria-label", h.name + " setup");
  hostPanel.innerHTML = `
    <a class="hw-btn primary wide" style="margin-top:12px" href="${escapeHtml(h.settings)}" target="_blank" rel="noopener noreferrer" data-open-host>${escapeHtml(h.action)} ${OUT_ICON}</a>
    <p class="step-tx" role="status"></p>
    <p class="step-tx" style="margin-top:12px"><span>${escapeHtml(h.steps)}</span></p>
    <p class="step-tx" style="margin-top:8px"><span>${escapeHtml(h.start)}</span></p>`;
}

function renderModalStatic() {
  const url = HOSTED_MCP_URL;
  mcpUrlText.textContent = url;

  document.getElementById("lnkCursor").href =
    `cursor://anysphere.cursor-deeplink/mcp/install?name=${MCP_NAME}&config=${b64json({ type: "http", url })}`;
  document.getElementById("lnkVscode").href =
    `vscode:mcp/install?${encodeURIComponent(JSON.stringify({ name: MCP_NAME, type: "http", url }))}`;
  document.getElementById("lnkLmstudio").href =
    `lmstudio://add_mcp?name=${MCP_NAME}&config=${encodeURIComponent(b64json({ url }))}`;

  cliList.innerHTML = cliCommands(url)
    .map(
      (c) => `
      <div class="cli-row">
        <span class="cli-name">${escapeHtml(c.name)}</span>
        <code>${escapeHtml(c.cmd)}</code>
        <button type="button" class="act" data-copy="${c.id}" aria-label="Copy ${escapeHtml(c.name)} command">
          ${COPY_ICON}<span class="l-idle">Copy</span><span class="l-done">Copied</span>
        </button>
      </div>`
    )
    .join("");
}

function setHost(host) {
  if (!HOSTS[host]) return;
  state.modalHost = host;
  hostSeg.querySelectorAll("button[data-host]").forEach((b) => {
    b.tabIndex = b.dataset.host === host ? 0 : -1;
    b.setAttribute("aria-selected", b.dataset.host === host ? "true" : "false");
  });
  moveThumb(hostSeg);
  renderHostPanel();
}

function flashCopied(btn) {
  tick(true);
  clearTimeout(btn._t);
  const label = btn.querySelector("[data-label]");
  if (label) {
    if (!btn._idle) btn._idle = label.textContent;
    label.textContent = "Copied";
    btn._t = setTimeout(() => {
      if (!btn.closest('[data-step-row="1"]')) label.textContent = btn._idle;
    }, 1600);
    return;
  }
  btn.classList.remove("done");
  void btn.offsetWidth;
  btn.classList.add("done");
  btn._t = setTimeout(() => btn.classList.remove("done"), 1800);
}

function focusables() {
  return Array.from(
    modalEl.querySelectorAll('summary,a[href],button:not([disabled]),[tabindex]:not([tabindex="-1"])')
  ).filter((el) => el.tabIndex >= 0 && el.offsetParent !== null && (el.matches("summary") || !el.closest("details:not([open])")));
}

function openAddModal() {
  if (state.modalOpen) return;
  if (state.drawerOpen) closeDrawer({ restoreFocus: false });
  state.modalOpen = true;
  state.lastFocus = document.activeElement === document.body ? document.querySelector(".topbar [data-open-add]") : document.activeElement;
  tick(true);
  renderModalStatic();
  renderHostPanel();
  modalEl.hidden = false;
  document.body.classList.add("modal-open");
  requestAnimationFrame(() => {
    if (!state.modalOpen) return;
    modalEl.classList.add("open");
    moveThumb(hostSeg, true);
    if (modalEl.contains(document.activeElement)) return;
    modalEl.querySelector("[data-copy='mcp']")?.focus({ preventScroll: true });
  });
}

function closeAddModal() {
  if (!state.modalOpen) return;
  state.modalOpen = false;
  modalEl.classList.remove("open");
  document.body.classList.remove("modal-open");
  const done = () => {
    if (!state.modalOpen) modalEl.hidden = true;
  };
  const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  if (reduce) done();
  else setTimeout(done, 220);
  if (/^#add(?:-claude|-chatgpt)?$/.test(window.location.hash) && canWriteUrl()) {
    try {
      history.replaceState(history.state, "", window.location.pathname + window.location.search);
    } catch {
      // ignore
    }
  }
  state.lastFocus?.focus?.({ preventScroll: true });
}

function setupModal() {
  document.querySelectorAll("[data-open-add]").forEach((b) =>
    b.addEventListener("click", (e) => {
      e.preventDefault();
      openAddModal();
    })
  );

  hostSeg.addEventListener("keydown", e => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
    e.preventDefault();
    setHost(e.key === "Home" ? "claude" : e.key === "End" ? "chatgpt" :
      state.modalHost === "claude" ? "chatgpt" : "claude");
    hostSeg.querySelector('[aria-selected="true"]').focus();
  });

  hostSeg.addEventListener("click", (e) => {
    const b = e.target.closest("button[data-host]");
    if (!b || b.dataset.host === state.modalHost) return;
    tick(true);
    setHost(b.dataset.host);
  });

  modalEl.addEventListener("click", async (e) => {
    if (e.target === modalEl || e.target.closest("[data-close-add]")) {
      closeAddModal();
      return;
    }
    const copyBtn = e.target.closest("[data-copy]");
    if (copyBtn) {
      const id = copyBtn.dataset.copy;
      const url = HOSTED_MCP_URL;
      const text = id === "mcp" ? url : cliCommands(url).find((c) => c.id === id)?.cmd;
      if (!text) return;
      if (await copyText(text)) {
        flashCopied(copyBtn);
      } else {
        hostPanel.querySelector('[role="status"]').textContent = "Copy blocked. Select the text above to copy it manually.";
      }
      return;
    }
    if (e.target.closest(".app-key,[data-open-host]")) tick(true);
    if (e.target.closest("[data-open-host]") && state.modalHost === "chatgpt") {
      // Leave navigation on the original gesture so mobile popup blockers do not intercept it.
      if (await copyText(HOSTED_MCP_URL)) flashCopied(modalEl.querySelector('[data-copy="mcp"]'));
      else if (state.modalHost === "chatgpt")
        hostPanel.querySelector('[role="status"]').textContent = "Copy blocked. Select the URL above, then paste it into Plugins.";
    }
  });

  document.addEventListener(
    "keydown",
    (e) => {
      if (!state.modalOpen) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        closeAddModal();
        return;
      }
      if (e.key === "Tab") {
        const els = focusables();
        if (!els.length) return;
        const first = els[0];
        const last = els[els.length - 1];
        if (e.shiftKey && (document.activeElement === first || !modalEl.contains(document.activeElement))) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && (document.activeElement === last || !modalEl.contains(document.activeElement))) {
          e.preventDefault();
          first.focus();
        }
      }
    },
    true
  );

  const connect = /^#add(?:-(claude|chatgpt))?$/.exec(window.location.hash);
  if (connect) {
    if (connect[1]) setHost(connect[1]);
    openAddModal();
  }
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
    const label = state.mountedTools.get(state.activeTab)?.acceptFiles ? toolById(state.activeTab).label : "Transcribe";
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
    if (active?.acceptFiles) return active.acceptFiles([...e.dataTransfer.files]);
    if (state.activeTab !== "transcribe") setActiveTab("transcribe", true);
    state.mountedTools.get("transcribe")?.transcribeFile?.(file);
  });
  window.addEventListener("blur", hide);
}

function setupStandalone() {
  state.standalone = true;
  document.body.classList.add("standalone");
  for (const tool of state.mountedTools.values()) tool.onStandaloneReady?.();
  topbarEl.hidden = false;
  introEl.hidden = false;
  standaloneBar.hidden = false;

  clearCacheBtn.addEventListener("click", async () => {
    if (state.mountedTools.get("voice")?.hasAudioWork() &&
        !window.confirm("Clear downloaded models and discard Voice audio? Save any WAV you want to keep first. Models will download again when needed.")) return;
    tick(true);
    clearCacheBtn.disabled = true;
    clearCacheBtn.textContent = "Clearing...";
    try {
      const deletion = (async () => {
        const owned = new Set(["kokoro-voices", "transformers-cache", "tooldrawer-sample-v1", "tooldrawer-compact-v1"]);
        const names = (await caches.keys()).filter(name => owned.has(name));
        await Promise.all(names.map(n => caches.delete(n)));
      })().catch(() => {}); // Private browsing may disable Cache Storage.
      for (const tool of state.mountedTools.values()) tool.clearCache?.(deletion);
      await deletion;
      await refreshCacheInfo();
    } catch {
      // Cache Storage may be unavailable; nothing to clear.
    } finally {
      clearCacheBtn.textContent = "Clear cache";
      clearCacheBtn.disabled = false;
    }
  });

  setupModal();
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
    if (state.modalOpen) closeAddModal();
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
      const record = await new Promise((resolve, reject) => {
        const req = indexedDB.open("tooldrawer-handoff", 1);
        req.onupgradeneeded = () => req.result.createObjectStore("files");
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
          const db = req.result;
          try {
            const tx = db.transaction("files", "readwrite");
            const store = tx.objectStore("files");
            const read = store.get("audio");
            let match;
            read.onsuccess = () => {
              if (read.result?.token !== token) return;
              match = read.result;
              store.delete("audio");
            };
            tx.oncomplete = () => resolve(match);
            tx.onabort = () => reject(tx.error);
          } catch (error) {
            reject(error);
          } finally {
            db.close();
          }
        };
      });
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
  // Header layout shifts once the standalone chrome appears.
  requestAnimationFrame(() => {
    state.mountedTools.get(state.activeTab)?.onResize?.();
  });
}

function setupResizeObservers() {
  const onResize = () => {
    state.mountedTools.get(state.activeTab)?.onResize?.();
    if (state.modalOpen) moveThumb(hostSeg, true);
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

export async function boot(host, syncPage) {
  state.syncPage = syncPage;
  app = host;
  const embedded = app && window.self !== window.top;
  const route = embedded ? { id: TOOL_REGISTRY[0].id } : initialTab();
  state.activeTab = route.id;
  setActiveTab(route.id, false, { updateUrl: false });
  window.addEventListener("pagehide", stopActiveTool);
  window.addEventListener("pageshow", event => {
    if (event.persisted) state.mountedTools.get(state.activeTab)?.onActivate?.();
  });
  window.addEventListener("paste", event => {
    const files = Array.from(event.clipboardData?.files || []).filter(f=>f.type.startsWith("image/"));
    if (state.modalOpen || state.drawerOpen || document.querySelector("dialog[open]") || !files.length || !toolById(state.activeTab)?.accept?.includes("image/")) return;
    event.preventDefault();
    state.mountedTools.get(state.activeTab)?.acceptFiles(files);
  });
  setupDrawer();
  setupResizeObservers();
  if (embedded) {
    connectHost();
  } else {
    applyQueryPrefill(route);
    setupStandalone();
  }

  await refreshCacheInfo();
}
