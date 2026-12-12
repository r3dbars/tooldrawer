import { resolveTool, toolById } from "../tools/registry.js";
import { KOKORO_VOICES } from "../tools/voice.js";

export function connectHost(app, { state, setActiveTab, closeDrawer, stopActiveTool }) {
  // Compare only the last host prefill, never the user's current edits. Hosts can
  // replay the same invocation as input, structured output and legacy JSON.
  let lastPrefill;
  function applyToolPayload(payload, fallback) {
    if (payload?.status === "not_found") return false;
    const hint = payload?.tab ?? payload?.tool_id ?? fallback;
    const id = typeof hint === "string" && resolveTool(hint)?.id;
    if (!id || !toolById(id)) return false;

    const acceptsText = ["voice", "redact", "audiobook", "compare", "client-check", "fit-thread", "cluster"].includes(id);
    const raw = acceptsText && typeof payload.text === "string" ? payload.text : "";
    const text = id === "voice" ? raw.trim() : raw;
    const name = id === "voice" && typeof payload.voice === "string" && payload.voice.trim().toLowerCase();
    const voice = name ? KOKORO_VOICES.find(v => v.id === name || v.name.toLowerCase() === name)?.id
      : id === "voice" && text ? KOKORO_VOICES[0].id : undefined;
    const prev = lastPrefill?.id === id ? lastPrefill : null;
    if (prev && (!text || text === prev.text) && (!voice || voice === prev.voice)) return true;
    // A new request must restore both supplied fields, even after local edits.
    const input = {};
    if (text) input.text = text;
    if (voice) input.voice = voice;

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
    return applyToolPayload(args, tool ?? (typeof args.voice === "string" ? "voice" : undefined));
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
    if (!state.chosePanel && !lastPrefill && toolInfo) applyToolPayload({ tab: toolInfo.tool?.name });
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

  // A successful handshake alone does not select a tool. Keep widget
  // events until a usable MCP payload arrives, then ignore legacy replays.
  function stopFallback() {
    clearTimeout(timer);
    timer = null;
    earlyGlobals = null;
    window.removeEventListener("openai:set_globals", onGlobals);
  }
  app.ontoolinput = event => { if (handleToolInput(event)) stopFallback(); };
  app.ontoolresult = event => { if (handleToolResult(event)) stopFallback(); };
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
    stopFallback();
    state.connected = false;
    for (const tool of state.mountedTools.values()) {
      tool.onDeactivate?.();
      tool.dispose?.();
    }
    return {};
  };
  app.connect().then(() => {
    if (closed) return;
    applyHostContext(app.getHostContext());
    if (!lastPrefill && !state.chosePanel) fallback();
    else stopFallback();
    state.connected = true;
    for (const tool of state.mountedTools.values()) tool.onHostConnected?.();
  }, fallback);
}
