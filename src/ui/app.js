import { App } from "@modelcontextprotocol/ext-apps/app-with-deps";
import { TOOL_REGISTRY } from "../tools/registry.js";

const app = new App({ name: "pocketgpu", version: "0.2.0" }, {});

const state = {
  connected: false,
  activeTab: "voice",
  mountedTools: new Map(),
  sfxEnabled: true,
};

let tickCtx = null;

function playTick(freq = 560) {
  if (!state.sfxEnabled) return;
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    if (!tickCtx) tickCtx = new AudioCtx();
    if (tickCtx.state === "suspended") tickCtx.resume().catch(() => {});
    const now = tickCtx.currentTime;
    const osc = tickCtx.createOscillator();
    const gain = tickCtx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(freq, now);
    osc.frequency.exponentialRampToValueAtTime(freq * 0.65, now + 0.022);
    gain.gain.setValueAtTime(0.032, now);
    gain.gain.exponentialRampToValueAtTime(0.0008, now + 0.024);
    osc.connect(gain);
    gain.connect(tickCtx.destination);
    osc.start(now);
    osc.stop(now + 0.026);
  } catch {
    // ignore audio block before gesture
  }
}

const $ = (id) => document.getElementById(id);

function setStatus(msg) {
  $("status-line").textContent = msg;
}

function setHostPill(ok, text) {
  $("host-pill").innerHTML = `<span class="dot ${ok ? "ok" : ""}"></span><span>${text}</span>`;
}

async function refreshCacheInfo() {
  try {
    const est = await navigator.storage.estimate();
    const usedMB = ((est.usage || 0) / 1e6).toFixed(1);
    const quotaGB = ((est.quota || 0) / 1e9).toFixed(1);
    const cacheNames = await caches.keys();
    let files = 0;
    for (const name of cacheNames) {
      const c = await caches.open(name);
      files += (await c.keys()).length;
    }
    $("cache-info").textContent = `Local cache: ${usedMB} MB (${files} files · ${quotaGB} GB free)`;
  } catch {
    $("cache-info").textContent = "100% local in browser";
  }
}

async function clearModelCache() {
  const btn = $("clear-cache-btn");
  btn.disabled = true;
  btn.textContent = "Clearing...";
  try {
    const names = await caches.keys();
    await Promise.all(names.map((n) => caches.delete(n)));
    playTick(400);
    setStatus("Model cache cleared");
    await refreshCacheInfo();
  } finally {
    btn.textContent = "Clear Cache";
    btn.disabled = false;
  }
}

function setActiveTab(tabId) {
  if (!state.mountedTools.has(tabId)) return;
  state.activeTab = tabId;
  $("tabs")
    .querySelectorAll(".tab-btn")
    .forEach((b) => b.classList.toggle("active", b.dataset.tab === tabId));
  $("tool-panels")
    .querySelectorAll(".panel")
    .forEach((p) => (p.style.display = p.dataset.panel === tabId ? "block" : "none"));
}

async function sendSilentContext({ tool, filename, transcript }) {
  if (!state.connected) return false;
  try {
    await app.updateModelContext({
      content: [
        {
          type: "text",
          text: `Local transcript from Pocket GPU (${filename}, transcribed 100% on-device):\n\n${transcript}`,
        },
      ],
      structuredContent: {
        source: "pocketgpu",
        tool,
        filename,
        transcript,
      },
    });
    playTick(680);
    setStatus("Transcript sent silently to chat context");
    return true;
  } catch (err) {
    setStatus(`Context update failed: ${err?.message || err}`);
    return false;
  }
}

function mountAllTools() {
  const tabsEl = $("tabs");
  const panelsEl = $("tool-panels");

  tabsEl.innerHTML = TOOL_REGISTRY.map(
    (t) => `<button type="button" class="tab-btn" data-tab="${t.id}">${t.label}</button>`
  ).join("");

  tabsEl.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-tab]");
    if (btn) {
      playTick(540);
      setActiveTab(btn.dataset.tab);
    }
  });

  for (const def of TOOL_REGISTRY) {
    const panel = document.createElement("div");
    panel.className = "panel";
    panel.dataset.panel = def.id;
    panelsEl.appendChild(panel);

    const instance = def.mount({
      container: panel,
      onStatus: setStatus,
      onCacheChanged: refreshCacheInfo,
      onSendToHost: sendSilentContext,
      isConnected: () => state.connected,
      playTick,
    });
    state.mountedTools.set(def.id, instance);
  }

  setActiveTab(TOOL_REGISTRY[0].id);
}

function applyToolPayload(payload) {
  if (!payload) return;
  if (payload.tab && state.mountedTools.has(payload.tab)) {
    setActiveTab(payload.tab);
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

$("clear-cache-btn").addEventListener("click", clearModelCache);

$("sfx-toggle").addEventListener("click", () => {
  state.sfxEnabled = !state.sfxEnabled;
  $("sfx-toggle").textContent = state.sfxEnabled ? "UI Sound: On" : "UI Sound: Off";
  if (state.sfxEnabled) playTick(620);
});

function setupStandaloneBanner() {
  if (state.connected) return;
  const mcpUrl = `${window.location.origin}/mcp`;
  $("mcp-url-text").textContent = mcpUrl;
  $("connect-banner").style.display = "flex";
  $("copy-mcp-btn").addEventListener("click", async () => {
    playTick(640);
    try {
      await navigator.clipboard.writeText(mcpUrl);
      $("copy-mcp-btn").textContent = "Copied!";
      setTimeout(() => ($("copy-mcp-btn").textContent = "Copy MCP URL"), 1400);
    } catch {
      $("copy-mcp-btn").textContent = "Select URL";
    }
  });
}

async function boot() {
  mountAllTools();

  const urlTab = new URLSearchParams(window.location.search).get("tab");
  if (urlTab && state.mountedTools.has(urlTab)) {
    setActiveTab(urlTab);
  }

  try {
    await app.connect();
    state.connected = true;
    const hostInfo = app.getHostVersion?.() || {};
    const label = hostInfo.name ? `${hostInfo.name}` : "MCP Connected";
    setHostPill(true, label);
    for (const tool of state.mountedTools.values()) {
      tool.onHostConnected?.();
    }
  } catch {
    state.connected = false;
    setHostPill(true, "Web Studio");
    setupStandaloneBanner();
  }

  await refreshCacheInfo();
}

boot();
