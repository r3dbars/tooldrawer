import { metric, connected, bindCall } from "./metrics.js";
import { youtubeId, videoUrl } from "../youtube.js";
import { remember } from "./library.js";
import { resolveTool, toolById } from "../tools/registry.js";
import { KOKORO_VOICES } from "../tools/voice.js";

const CALL_REF = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const TEXT_TOOLS = new Set(["voice", "redact", "audiobook", "compare", "client-check", "fit-thread", "cluster"]);
const EDGES = ["top", "right", "bottom", "left"];
function callRef(meta) {
  const ref = meta?.["tooldrawer/call"];
  return typeof ref === "string" && CALL_REF.test(ref) ? ref : undefined;
}
function legacyRefVal(globals) {
  const a = callRef(globals?.toolOutput?._meta);
  const b = callRef(globals?.toolResponseMetadata);
  return !a ? b : !b || a === b ? a : undefined;
}

export function connectHost(app, { state, setActiveTab, closeDrawer, stopActiveTool, hostNotice, drawerBrowse }) {
  drawerBrowse?.addEventListener("click", (e) => {
    if (!state.connected || !app.getHostCapabilities()?.openLinks) return;
    // Inside a chat host, ask the host to open the site instead of navigating the sandbox.
    e.preventDefault();
    const url = drawerBrowse.href;
    app.openLink({ url }, { timeout: 8000 }).catch(() => ({ isError: true })).then(result => {
      if (result.isError) {
        drawerBrowse.textContent = url;
        drawerBrowse.style.userSelect = "text";
      }
    });
  });

  // Allow the local drop target to handle accepted files first. Never let a
  // drop elsewhere navigate the iframe away from a draft or consent dialog.
  const preventFileDrop = event => {
    const t = event.dataTransfer?.types;
    if (t && (t.includes ? t.includes("Files") : Array.from(t).includes("Files"))) event.preventDefault();
  };
  window.addEventListener("dragover", preventFileDrop);
  window.addEventListener("drop", preventFileDrop);

  // Compare only the last host prefill, never the user's current edits. Hosts can
  // replay the same invocation as input, structured output and legacy JSON.
  let lastPrefill;
  // Pair out-of-order replies with pending input on hosts without call IDs.
  // Bound the history and allow an explicit new request for an older script.
  const pending = [];
  function supersedeInputs() {
    for (const item of pending) item.stale = true;
  }
  function track(input) {
    supersedeInputs();
    pending.push({ ...input, revision: state.panelRevision });
    if (pending.length > 8) pending.shift();
  }
  function launchFailed() {
    bindCall();
    metric("host", "launch_failed", {tool:"home"});
    hostNotice("Couldn’t open that tool. Use Switch tool to choose another.", true);
    return true;
  }
  function applyToolPayload(payload, fallback, source, call_id) {
    if (source) bindCall();
    if (payload?.isError || payload?.status === "not_found" || payload?.status === "soon") return launchFailed();
    const hint = payload?.tab ?? payload?.tool_id ?? fallback;
    // A new request drops the previous call until its own result is accepted.
    if (hint === "home") {
      if (source) metric("host", source, { tool: "home", call_id });
      if (source === "input") track({ id: "home" });
      if (source === "result") {
        const i = pending.findIndex(item => item.id === "home");
        if (i >= 0) {
          const [item] = pending.splice(i, 1);
          if (item.stale || item.revision !== state.panelRevision) return true;
        }
      }
      if (lastPrefill?.id !== "home" || source === "input") {
        lastPrefill = { id: "home" };
        setActiveTab("home");
      }
      return true;
    }
    const id = typeof hint === "string" && resolveTool(hint)?.id;
    if (!id || !toolById(id)) {
      if (source === "input" && typeof payload.text === "string") track({ text: payload.text });
      return false;
    }

    if (source) metric("host", source, {tool:id, call_id});
    const acceptsText = TEXT_TOOLS.has(id);
    const raw = acceptsText && typeof payload.text === "string" ? payload.text : "";
    const video = id === "transcribe" && youtubeId(payload.youtube_url);
    const text = video ? videoUrl(video) : id === "voice" ? raw.trim() : raw;
    const name = id === "voice" && typeof payload.voice === "string" && payload.voice.trim().toLowerCase();
    const voice = name ? KOKORO_VOICES.find(v => v.id === name || v.name.toLowerCase() === name)?.id
      : id === "voice" && text ? KOKORO_VOICES[0].id : undefined;
    if (source === "input") {
      track({ id, text, voice });
    } else if (source === "result") {
      const index = pending.findIndex(item => item.id
        ? item.id === id && item.text === text && item.voice === voice
        : acceptsText && (id === "voice" ? item.text.trim() : item.text) === text);
      if (index >= 0) {
        const [input] = pending.splice(index, 1);
        if (input.stale || input.revision !== state.panelRevision) {
          metric("host", "stale", {tool:id, call_id});
          return true;
        }
      }
    }
    if (state.activeTab !== id && state.mountedTools.get(state.activeTab)?.isRecording) {
      metric("host", "busy", {tool:id, call_id});
      hostNotice("Finish recording before switching tools.", true);
      return true;
    }
    const prev = lastPrefill?.id === id ? lastPrefill : null;
    // Attribute later runs only to a result that was accepted and applied. Before
    // the panel's first opt-in, metrics can hold only a Voice script's call.
    const bind = () => { if (source === "result" && call_id) bindCall(id, call_id, id === "voice" && !!text); };
    if (prev && (!text || text === prev.text) && (!voice || voice === prev.voice)) {
      if (source) metric("host", "unchanged", {tool:id, call_id});
      // An edit or run since that prefill spent its link. A late copy cannot restore it.
      if (state.activeTab === id && prev.revision === state.panelRevision &&
          prev.changes === state.mountedTools.get(id)?.changes) bind();
      return true;
    }
    // A new request must restore both supplied fields, even after local edits.
    const input = {};
    if (text) input.text = text;
    if (voice) input.voice = voice;

    lastPrefill = { id, text: text || prev?.text, voice: voice || prev?.voice || KOKORO_VOICES[0].id };
    if (state.drawerOpen) closeDrawer({ restoreFocus: false });
    if (state.activeTab !== id) setActiveTab(id);
    else {
      remember(id);
      state.mountedTools.get(id)?.prepareOnOpen?.();
    }
    if (input.text || input.voice) {
      const applied = state.mountedTools.get(id).applyInput?.(input, { host: true });
      if (applied === false) return true;
      hostNotice(toolById(id).label + " updated");
    }
    lastPrefill.revision = state.panelRevision;
    lastPrefill.changes = state.mountedTools.get(id)?.changes;
    bind();
    return true;
  }

  function handleToolInput({ arguments: args } = {}) {
    if (!args) return;
    // Several tools accept text. Wait for the result when the target is ambiguous.
    // toolInfo can still describe the previous invocation on a reused frame.
    const initialTool = !lastPrefill?.text && !state.chosePanel ? app.getHostContext()?.toolInfo?.tool?.name : undefined;
    return applyToolPayload(args, args.youtube_url ? "transcribe" : typeof args.voice === "string" ? "voice" : initialTool, "input");
  }

  // A bridge result links its call once. ChatGPT can leave the reference only
  // in window.openai, so borrow it while that global holds this same result.
  const results = new Set();
  const json = value => { try { return JSON.stringify(value); } catch {} };
  function handleToolResult(result) {
    const openai = window.openai, data = result?.structuredContent;
    let call = callRef(result?._meta);
    if (!call && data?.tab === "voice" && openai?.toolOutput) {
      const ref = legacyRefVal(openai);
      if (ref) {
        const out = openai.toolOutput.structuredContent ?? openai.toolOutput;
        if (out?.tab === "voice" && out.text === data.text && out.voice === data.voice) {
          const output = json(data);
          if (output && json(out) === output) call = ref;
        }
      }
    }
    // A replay must neither renew nor erase an unused binding. Keep the
    // replay guard bounded and stop attributing if the panel fills it.
    if (results.has(call)) return true;
    if (results.size >= 128) call = undefined;
    if (call) results.add(call);
    return readResult(result, "result", call);
  }

  function readResult(result, source, call) {
    if (result?.isError) return launchFailed();
    if (applyToolPayload(result?.structuredContent, undefined, source, call)) return true;
    if (!Array.isArray(result?.content)) return launchFailed();
    for (const block of result.content) {
      if (block?.type !== "text" || typeof block.text !== "string") continue;
      let payload;
      try { payload = JSON.parse(block.text); } catch { continue; }
      if (applyToolPayload(payload, undefined, source, call)) return true;
    }
    return launchFailed();
  }

  const lastInsets = [];
  function applyHostContext(context) {
    const { toolInfo, theme, safeAreaInsets } = context ?? {};
    if ((theme === "light" || theme === "dark") && document.documentElement.dataset.theme !== theme)
      document.documentElement.dataset.theme = theme;
    if (safeAreaInsets) {
      for (let i = 0; i < 4; i++) {
        const edge = EDGES[i], px = safeAreaInsets[edge];
        if (Number.isFinite(px)) {
          const val = Math.min(100, Math.max(0, px)) + "px";
          if (lastInsets[i] !== val) {
            lastInsets[i] = val;
            document.body.style.setProperty("--safe-" + edge, val);
          }
        }
      }
    }
    if (!state.chosePanel && !lastPrefill && toolInfo) applyToolPayload({ tab: toolInfo.tool?.name });
  }

  // Legacy globals repeat a result on unrelated updates, and a buffered event
  // can be older than window.openai. Link a call only at its first delivery,
  // while window.openai names the same call. An older event and a used link
  // therefore stay unlinked. Before consent only a Voice script can be held.
  const legacyCalls = new Set();
  let legacyResult, legacyInput;
  function legacyCall(globals) {
    const a = callRef(globals?.toolOutput?._meta);
    const b = callRef(globals?.toolResponseMetadata);
    const ref = !a ? b : !b || a === b ? a : undefined;
    let input = legacyInput;
    if (globals.toolInput !== undefined) try { input = JSON.stringify(globals.toolInput); } catch { input = {}; }
    // The same result without a new request keeps its link but cannot renew it.
    const replay = !!globals.toolOutput && !!ref && ref === legacyResult && input === legacyInput;
    const current = !window.openai || legacyRefVal(window.openai) === ref;
    const call = ref && current && !legacyCalls.has(ref) ? ref : undefined;
    if (a) { legacyCalls.delete(a); legacyCalls.add(a); }
    if (b && b !== a) { legacyCalls.delete(b); legacyCalls.add(b); }
    while (legacyCalls.size > 32) legacyCalls.delete(legacyCalls.values().next().value);
    legacyInput = input;
    if (globals.toolOutput) legacyResult = ref;
    return { call, replay };
  }

  // Read-only compatibility for widgets without a working MCP Apps bridge.
  function readWidget(globals) {
    if (!globals) return;
    applyHostContext({ theme: globals.theme, safeAreaInsets: globals.safeArea?.insets });
    const { toolOutput, toolInput } = globals;
    const { call, replay } = legacyCall(globals);
    if (toolOutput?.isError) return launchFailed();
    if (replay) {
      if (!applyToolPayload(toolOutput)) readResult(toolOutput);
      return;
    }
    // Some widgets include the previous output alongside a new, unambiguous input.
    const output = toolOutput?.structuredContent ?? toolOutput;
    if (toolInput && lastPrefill && output?.tab === lastPrefill.id && output.text === lastPrefill.text &&
        (toolInput.tool_id || toolInput.voice)) {
      handleToolInput({ arguments: toolInput });
      return;
    }
    if (toolOutput && (applyToolPayload(toolOutput, undefined, "result", call) || readResult(toolOutput, "result", call))) return;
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
  const cancel = () => {
    bindCall();
    metric("host","cancel");
    supersedeInputs();
    stopActiveTool();
  };
  app.addEventListener("toolcancelled", cancel);
  app.onteardown = () => {
    bindCall();
    if (closed) return {};
    closed = true;
    metric("host","closed");
    app.removeEventListener("toolcancelled", cancel);
    app.ontoolinput = app.ontoolresult = app.onhostcontextchanged = undefined;
    pending.length = 0;
    lastPrefill = null;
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
    connected(app.getHostVersion?.()?.name, app.getHostCapabilities?.());
    for (const tool of state.mountedTools.values()) tool.onHostConnected?.();
  }, () => { metric("host","failed"); fallback(); });
}
