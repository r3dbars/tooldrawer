import { metric, connected, bindCall, unlinkCall, acceptPanelTicket, reportError, control, hostClosing } from "./metrics.js";
import { reportHostError } from "./host-error.js";
import { remember } from "./recent-tools.js";
import { resolveTool, toolById, loadTool } from "../tools/registry.js";
import { KOKORO_VOICES } from "../tools/kokoro-voices.js";
import { watchNavigation } from "../tools/controls.js";
import { handoffQuery } from "../telemetry/qa-run.js";

const CALL_REF = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
function callRef(meta) {
  const ref = meta?.["tooldrawer/call"];
  return typeof ref === "string" && CALL_REF.test(ref) ? ref : undefined;
}

export function connectHost(app, { state, setActiveTab, closeDrawer, stopActiveTool, hostNotice, drawerBrowse }) {
  let navigation;
  drawerBrowse?.addEventListener("click", (e) => {
    if (!state.connected) return;
    const url = drawerBrowse.href;
    const showAddress = () => {
      drawerBrowse.textContent = drawerBrowse.href;
      drawerBrowse.style.webkitUserSelect = drawerBrowse.style.userSelect = "all";
    };
    navigation?.abort();
    if (!app.getHostCapabilities()?.openLinks) {
      navigation = watchNavigation(showAddress);
      return;
    }
    // Inside a chat host, ask the host to open the site instead of navigating the sandbox.
    e.preventDefault();
    control("host.open_site");
    app.openLink({ url }, { timeout: 8000 }).catch(err => {
      reportHostError(err);
      return { isError: true, reported: true };
    }).then(result => {
      if (result?.isError) {
        if (!result.reported) reportHostError();
        showAddress();
      }
    });
  });

  // Allow the local drop target to handle accepted files first. Never let a
  // drop elsewhere navigate the iframe away from a draft or consent dialog.
  const onWindowDrag = (event) => {
    if (!Array.from(event.dataTransfer?.types || []).includes("Files")) return;
    const handled = event.defaultPrevented;
    event.preventDefault();
    if (event.type === "dragover") {
      if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
      return;
    }
    if (handled || state.drawerOpen || document.querySelector?.("dialog[open]")) return;
    const files = event.dataTransfer?.files;
    if (files?.length) state.mountedTools.get(state.activeTab)?.acceptFiles?.([...files], { via: "drop" });
  };
  for (const name of ["dragover", "drop"]) window.addEventListener(name, onWindowDrag);

  // Compare only the last host prefill, never the user's current edits. Hosts can
  // replay the same invocation as input, structured output and legacy JSON.
  let lastPrefill;
  // Pair out-of-order replies with pending input on hosts without call IDs.
  // Prefer the newest matching request. An earlier unanswered call or a
  // replay of its input must not consume the next call's result.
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
    unlinkCall("other");
    metric("host", "launch_failed", {tool:"home"});
    // Name what is on the screen: the key above shows the open tool.
    const open = state.activeTab !== "home" && toolById(state.activeTab)?.label;
    hostNotice("Couldn’t open that tool. " + (open ? "Press " + open + " above to pick another." : "Pick one below."), true);
    return true;
  }
  // A link may have mounted before the host delivered its result. Only copy the
  // audit fields from an accepted result, never its origin, draft or voice.
  function updateBrowserLinks(payload) {
    if (typeof payload?.webUrl !== "string") return;
    let query;
    try { query = handoffQuery(new URL(payload.webUrl).search); } catch { return; }
    if ((state.browserQuery || "") === query) return;
    state.browserQuery = query;
    const fields = new URLSearchParams(query);
    for (const link of document.querySelectorAll?.("[data-td-browser], #drawerBrowse[href]") ?? []) {
      const previous = link.href || link.dataset?.tdBrowser;
      if (!previous?.startsWith("https://tooldrawer.app/")) continue;
      const target = new URL(previous);
      target.searchParams.delete("td_probe");
      target.searchParams.delete("td_qa_run");
      for (const [key, value] of fields) target.searchParams.set(key, value);
      if (link.textContent === previous) link.textContent = target.href;
      if (link.dataset?.tdBrowser === previous) link.dataset.tdBrowser = target.href;
      if (link.href) link.href = target.href;
    }
  }
  // `fromResult`: a result whose tool had to load first, applied again once it
  // has. It binds its call like the result itself would have.
  function applyToolPayload(payload, fallback, source, call_id, fromResult = source === "result") {
    // A new request drops the previous call until its own result is applied.
    // A result without a call ID leaves the next run unlinked for that reason.
    if (source) unlinkCall(source === "result" && !call_id ? "no_meta" : "no_result");
    if (payload?.isError || payload?.status === "not_found") return launchFailed();
    const hint = payload?.tab ?? payload?.tool_id ?? fallback;
    if (hint === "home") {
      if (source) metric("host", source, { tool: "home", call_id });
      if (source) unlinkCall("other_tool");
      if (source === "input") track({ id: "home" });
      if (source === "result") {
        const i = pending.findLastIndex(item => item.id === "home");
        if (i >= 0) {
          const [item] = pending.splice(i, 1);
          if (item.stale || item.revision !== state.panelRevision) return true;
        }
      }
      if (fromResult) updateBrowserLinks(payload);
      if (lastPrefill?.id !== "home" || source === "input") {
        lastPrefill = { id: "home" };
        setActiveTab("home");
      }
      return true;
    }
    const id = typeof hint === "string" && resolveTool(hint)?.id;
    if (!id || !toolById(id)) {
      if (source === "input" && typeof payload.text === "string") track({ text: payload.text });
      // Direct file tools all send {}. Only their result identifies the tool.
      else if (source === "input" && payload && Object.keys(payload).length === 0) track({ empty: true });
      return false;
    }

    const acceptsText = id === "voice";
    const raw = acceptsText && typeof payload.text === "string" ? payload.text : "";
    const text = id === "voice" ? raw.trim() : raw;
    const name = id === "voice" && typeof payload.voice === "string" && payload.voice.trim().toLowerCase();
    // Only the size of the supplied text, never the text.
    if (source) metric("host", source, {tool:id, call_id, ...(text ? { chars: text.length } : {})});
    // Without one, the card keeps the voice it has. It starts on the first.
    const voice = name ? KOKORO_VOICES.find(v => v.id === name || v.name.toLowerCase() === name)?.id : undefined;
    let matched = false;
    if (source === "input") {
      track({ id, text, voice });
    } else if (source === "result") {
      const index = pending.findLastIndex(item => {
        if (item.empty) return !acceptsText;
        if (item.id) return item.id === id && item.text === text && (!item.voice || item.voice === voice);
        return acceptsText && item.text.trim() === text;
      });
      if (index >= 0) {
        const [input] = pending.splice(index, 1);
        if (input.stale || input.revision !== state.panelRevision) {
          metric("host", "stale", {tool:id, call_id});
          unlinkCall("stale");
          return true;
        }
        matched = true;
      }
    }
    if (state.activeTab !== id && state.mountedTools.get(state.activeTab)?.isRecording) {
      metric("host", "busy", {tool:id, call_id});
      unlinkCall("busy");
      hostNotice("Finish recording before switching tools.", true);
      return true;
    }
    const prev = lastPrefill?.id === id ? lastPrefill : null;
    // Attribute later runs only to a result that was accepted and applied. Before
    // the panel's first opt-in, metrics can hold only a Voice script's call.
    const bind = () => {
      if (!fromResult) return;
      updateBrowserLinks(payload);
      if (call_id) bindCall(id, call_id, id === "voice" && !!text);
    };
    if (prev && (!text || text === prev.text) && (!voice || voice === prev.voice)) {
      if (source) metric("host", "unchanged", {tool:id, call_id});
      // An edit or run since that prefill spent its link. A late copy cannot restore it.
      const active = state.activeTab === id && prev.revision === state.panelRevision;
      if (active && prev.changes === state.mountedTools.get(id)?.changes) bind();
      else if (fromResult) {
        // Play or an edit spent the call ID. Its matching reply still tells
        // us whether to mark a browser handoff from this same panel.
        if (active && matched) updateBrowserLinks(payload);
        if (call_id) unlinkCall(state.activeTab !== id ? "other_tool" : prev.revision !== state.panelRevision ? "stale" : "edited");
      }
      return true;
    }
    // A new request must restore both supplied fields, even after local edits.
    const input = {};
    if (text) input.text = text;
    if (voice) input.voice = voice;

    // A tool whose code is not loaded yet (split card and website builds) is
    // applied again once it loads. Until then this request is not the last
    // prefill, so the second pass opens the tool, applies the input and binds
    // a result's call instead of reading as an unchanged copy.
    const def = toolById(id);
    if (def && !def.mount && !state.mountedTools.has(id)) {
      const targetRev = state.panelRevision;
      loadTool(id).then(() => {
        if (state.panelRevision !== targetRev) return;
        applyToolPayload(payload, fallback, undefined, call_id, fromResult);
      }, err => {
        reportError("panel", err, { tool: id });
        launchFailed();
      });
      return true;
    }
    lastPrefill = { id, text: text || prev?.text, voice: voice || prev?.voice || KOKORO_VOICES[0].id, revision: state.panelRevision };
    if (state.drawerOpen) closeDrawer({ restoreFocus: false });
    if (state.activeTab !== id) setActiveTab(id);
    else {
      remember(id);
      state.mountedTools.get(id)?.prepareOnOpen?.();
    }
    if (input.text || input.voice) {
      const target = state.mountedTools.get(id);
      if (!target.applyInput || target.applyInput(input, { host: true }) === false) return true;
      hostNotice(toolById(id).label + " updated");
    }
    lastPrefill.changes = state.mountedTools.get(id)?.changes;
    bind();
    return true;
  }

  function handleToolInput({ arguments: args } = {}) {
    if (!args) return;
    // Several tools accept text. Wait for the result when the target is ambiguous.
    // toolInfo can still describe the previous invocation on a reused frame.
    const called = !lastPrefill?.text && !state.chosePanel ? app.getHostContext()?.toolInfo?.tool?.name : undefined;
    return applyToolPayload(args, typeof args.voice === "string" ? "voice" : called, "input");
  }

  // A bridge result links its call once. ChatGPT can leave the reference only
  // in window.openai, so borrow it while that global holds this same result.
  const results = new Set();
  const json = value => { try { return JSON.stringify(value); } catch {} };
  function handleToolResult(result) {
    const openai = window.openai, data = result?.structuredContent;
    let call = callRef(result?._meta);
    if (!call && data?.tab === "voice" && openai?.toolOutput) {
      const output = json(data);
      if (output && json(openai.toolOutput.structuredContent ?? openai.toolOutput) === output)
        call = legacyRef(openai).ref;
    }
    // A replay must neither renew nor erase an unused binding. Keep the
    // replay guard bounded and stop attributing if the panel fills it.
    if (results.has(call)) return true;
    if (results.size >= 128) call = undefined;
    if (call) results.add(call);
    // Open the requested tool first, so card diagnostics that start with this
    // ticket name that tool rather than the default tab.
    const handled = readResult(result, "result", call);
    if (!result?.isError) acceptPanelTicket(result?._meta?.["tooldrawer/report"]);
    return handled;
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

  function applyHostContext(context) {
    const { toolInfo, theme, safeAreaInsets } = context ?? {};
    if (theme === "light" || theme === "dark") document.documentElement.dataset.theme = theme;
    for (const edge of ["top", "right", "bottom", "left"]) {
      const px = safeAreaInsets?.[edge];
      if (Number.isFinite(px)) document.body.style.setProperty("--safe-" + edge, Math.min(100, Math.max(0, px)) + "px");
    }
    if (!state.chosePanel && !lastPrefill && toolInfo) applyToolPayload({ tab: toolInfo.tool?.name });
  }

  // Legacy globals repeat a result on unrelated updates, and a buffered event
  // can be older than window.openai. Link a call only at its first delivery,
  // while window.openai names the same call. An older event and a used link
  // therefore stay unlinked. Before consent only a Voice script can be held.
  const legacyCalls = new Set();
  let legacyResult, legacyInput;
  function legacyRef(globals) {
    const refs = new Set([callRef(globals?.toolOutput?._meta), callRef(globals?.toolResponseMetadata)]);
    refs.delete(undefined);
    return { refs, ref: refs.size === 1 ? [...refs][0] : undefined };
  }
  function legacyCall(globals) {
    const { refs, ref } = legacyRef(globals);
    const latest = window.openai && legacyRef(window.openai).ref;
    let input = legacyInput;
    if (globals.toolInput !== undefined) try { input = JSON.stringify(globals.toolInput); } catch { input = {}; }
    // The same result without a new request keeps its link but cannot renew it.
    const replay = !!globals.toolOutput && !!ref && ref === legacyResult && input === legacyInput;
    const current = !window.openai || latest === ref;
    const call = ref && current && !legacyCalls.has(ref) ? ref : undefined;
    for (const seen of refs) {
      legacyCalls.delete(seen);
      legacyCalls.add(seen);
    }
    while (legacyCalls.size > 32) legacyCalls.delete(legacyCalls.values().next().value);
    // The widget updates its globals before dispatching events. Remember an
    // older call as seen without replacing the current draft or its ticket.
    if (ref && latest && ref !== latest && window.openai.toolOutput) return;
    legacyInput = input;
    if (globals.toolOutput) legacyResult = ref;
    return { call, replay };
  }

  // Read-only compatibility for widgets without a working MCP Apps bridge.
  function readWidget(globals) {
    if (!globals) return;
    applyHostContext({ theme: globals.theme, safeAreaInsets: globals.safeArea?.insets });
    const { toolOutput, toolInput } = globals;
    const pendingCall = legacyCall(globals);
    if (!pendingCall) return;
    const { call, replay } = pendingCall;
    if (toolOutput?.isError) return launchFailed();
    // Accept the ticket after the tool opens (see handleToolResult).
    const ticket = toolOutput && (toolOutput._meta?.["tooldrawer/report"] ?? globals.toolResponseMetadata?.["tooldrawer/report"]);
    try {
      return showWidget(globals, toolOutput, toolInput, call, replay);
    } finally {
      if (ticket) acceptPanelTicket(ticket);
    }
  }
  function showWidget(globals, toolOutput, toolInput, call, replay) {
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
  // Handshake timing and its error report come from watchPanel
  // (src/ui/panel-app.js), which wraps app.connect() in every panel build.
  let timer = setTimeout(fallback, 2500);
  window.addEventListener("openai:set_globals", onGlobals);
  let closed = false;
  const cancel = () => {
    unlinkCall("cancelled");
    metric("host","cancel");
    supersedeInputs();
    stopActiveTool();
  };
  app.addEventListener("toolcancelled", cancel);
  app.onteardown = () => {
    unlinkCall("other");
    if (closed) return {};
    closed = true;
    metric("host","closed");
    // Before the tools stop: a run the host cut off ends as run_closed.
    hostClosing();
    app.removeEventListener("toolcancelled", cancel);
    for (const name of ["dragover", "drop"]) window.removeEventListener(name, onWindowDrag);
    app.ontoolinput = app.ontoolresult = app.onhostcontextchanged = undefined;
    pending.length = 0;
    state.browserQuery = "";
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
  }, () => {
    metric("host","failed");
    fallback();
  });
}
