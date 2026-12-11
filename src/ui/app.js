import { App } from "@modelcontextprotocol/ext-apps/app-with-deps";
import { TOOL_REGISTRY } from "../tools/registry.js";
import { tick } from "./sfx.js";

const app = new App({ name: "pocketgpu", version: "0.3.0" }, {});

const appEl = document.getElementById("app");
const tabsEl = document.getElementById("tabs");
const panelsEl = document.getElementById("tool-panels");
const statusTextEl = document.getElementById("statusText");
const standaloneBar = document.getElementById("standaloneBar");
const mcpUrlText = document.getElementById("mcpUrlText");
const copyMcpBtn = document.getElementById("copyMcpBtn");
const cacheInfoEl = document.getElementById("cacheInfo");
const clearCacheBtn = document.getElementById("clearCacheBtn");

const state = {
  connected: false,
  activeTab: "voice",
  mountedTools: new Map(),
};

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

async function refreshCacheInfo() {
  if (!cacheInfoEl) return;
  try {
    const est = await navigator.storage.estimate();
    const usedMB = ((est.usage || 0) / 1e6).toFixed(0);
    cacheInfoEl.textContent = `Cache: ${usedMB} MB local`;
  } catch {
    cacheInfoEl.textContent = "100% local";
  }
}

async function sendSilentContext({ summary, structured }) {
  if (!state.connected) return false;
  try {
    await app.updateModelContext({
      content: [{ type: "text", text: summary }],
      structuredContent: structured,
    });
    return true;
  } catch {
    return false;
  }
}

function setActiveTab(tabId, playSound = false) {
  if (!state.mountedTools.has(tabId)) return;
  const prevId = state.activeTab;
  if (prevId !== tabId) {
    state.mountedTools.get(prevId)?.onDeactivate?.();
  }
  state.activeTab = tabId;
  if (playSound) tick(true);

  tabsEl.querySelectorAll("button[data-tab]").forEach((b) => {
    b.setAttribute("aria-selected", b.dataset.tab === tabId ? "true" : "false");
  });
  moveThumb(tabsEl, false);

  panelsEl.querySelectorAll("main[data-panel]").forEach((p) => {
    p.hidden = p.dataset.panel !== tabId;
  });

  state.mountedTools.get(tabId)?.onActivate?.();
}

function mountAllTools() {
  tabsEl.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-tab]");
    if (!btn || btn.dataset.tab === state.activeTab) return;
    setActiveTab(btn.dataset.tab, true);
  });

  for (const def of TOOL_REGISTRY) {
    const panel = document.createElement("main");
    panel.dataset.panel = def.id;
    panel.hidden = def.id !== state.activeTab;
    panelsEl.appendChild(panel);

    const instance = def.mount({
      container: panel,
      appEl,
      onStatusHtml: (html) => {
        if (state.activeTab === def.id) setStatusHtml(html);
      },
      onBusyChange: setBusy,
      onCacheChanged: refreshCacheInfo,
      onSendToHost: sendSilentContext,
      onOpenInVoice: (text) => {
        setActiveTab("voice", false);
        state.mountedTools.get("voice")?.applyInput?.({ text });
      },
      isConnected: () => state.connected,
      moveThumb,
    });
    state.mountedTools.set(def.id, instance);
  }

  moveThumb(tabsEl, true);
}

function applyToolPayload(payload) {
  if (!payload) return;
  if (payload.tab && state.mountedTools.has(payload.tab)) {
    setActiveTab(payload.tab, false);
  }
  const active = state.mountedTools.get(payload.tab || state.activeTab);
  active?.applyInput?.(payload);
}

app.ontoolinput = (params) => {
  const args = params?.arguments || {};
  if (args.text !== undefined || args.voice !== undefined) {
    applyToolPayload({ tab: "voice", ...args });
  }
};

app.ontoolresult = (result) => {
  try {
    const raw = result?.content?.[0]?.text;
    if (!raw) return;
    const data = JSON.parse(raw);
    applyToolPayload(data);
  } catch {
    // non-json result
  }
};

function setupStandalone() {
  document.body.classList.add("standalone");
  const mcpUrl = `${window.location.origin}/mcp`;
  mcpUrlText.textContent = mcpUrl;
  standaloneBar.hidden = false;

  copyMcpBtn.addEventListener("click", async () => {
    tick(true);
    try {
      await navigator.clipboard.writeText(mcpUrl);
      copyMcpBtn.textContent = "Copied";
      setTimeout(() => (copyMcpBtn.textContent = "Copy URL"), 1400);
    } catch {
      copyMcpBtn.textContent = "Select URL";
    }
  });

  clearCacheBtn.addEventListener("click", async () => {
    tick(true);
    clearCacheBtn.disabled = true;
    clearCacheBtn.textContent = "Clearing...";
    try {
      const names = await caches.keys();
      await Promise.all(names.map((n) => caches.delete(n)));
      await refreshCacheInfo();
    } finally {
      clearCacheBtn.textContent = "Clear cache";
      clearCacheBtn.disabled = false;
    }
  });
}

function setupResizeObservers() {
  const onResize = () => {
    moveThumb(tabsEl, true);
    state.mountedTools.get(state.activeTab)?.onResize?.();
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

async function boot() {
  mountAllTools();
  setupResizeObservers();

  const urlTab = new URLSearchParams(window.location.search).get("tab");
  if (urlTab && state.mountedTools.has(urlTab)) {
    setActiveTab(urlTab, false);
  }

  const inIframe = (() => {
    try {
      return window.self !== window.top;
    } catch {
      return true;
    }
  })();

  if (!inIframe) {
    state.connected = false;
    setupStandalone();
  } else {
    try {
      await Promise.race([
        app.connect(),
        new Promise((_, rej) => setTimeout(() => rej(new Error("connect timeout")), 2500)),
      ]);
      state.connected = true;
      for (const tool of state.mountedTools.values()) {
        tool.onHostConnected?.();
      }
    } catch {
      state.connected = false;
      setupStandalone();
    }
  }

  await refreshCacheInfo();
}

boot();
