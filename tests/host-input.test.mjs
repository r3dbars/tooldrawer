import assert from "node:assert/strict";
import test from "node:test";
import { connectHost } from "../src/ui/host-input.js";
import { browserAddress } from "../src/tools/controls.js";
import { startMetrics, offerPanelMetrics, begin, opened, bindCall } from "../src/ui/metrics.js";
import { createTranscribeTool } from "../src/tools/transcribe.js";
import { createVoiceHarness } from "./voice-harness.mjs";
import { read } from "./helpers.mjs";

const CALL_A = "0f8b2c4e-1d2a-4b3c-8d4e-5f6a7b8c9d0e";
const CALL_B = "1a2b3c4d-5e6f-4a7b-9c8d-7e6f5a4b3c2d";
const CALL_C = "2b3c4d5e-6f7a-4b8c-ad9e-0f1a2b3c4d5e";

// Reports stay in this process. Each test file runs in its own process.
const posted = [];
Object.assign(globalThis, {
  self: globalThis,
  innerWidth: 420,
  fetch: async (_, init) => { posted.push(...JSON.parse(init.body)); },
});

function simulate(t, drawerBrowse) {
  globalThis.window = new EventTarget();
  globalThis.document = { querySelector: () => null };
  const app = Object.assign(new EventTarget(), {
    connect: () => new Promise(() => {}),
    getHostContext: () => ({}),
  });
  const state = { mountedTools: new Map(), activeTab: "voice" };
  const inputs = [], notices = [];
  for (const id of ["voice", "transcribe", "cutout", "clean-audio", "upscale"]) {
    state.mountedTools.set(id, { applyInput: input => inputs.push({ id, ...input }) });
  }
  connectHost(app, {
    state, drawerBrowse,
    setActiveTab: id => { state.activeTab = id; },
    hostNotice: text => notices.push(text),
    stopActiveTool() {},
  });
  t.after(() => {
    app.onteardown();
    delete globalThis.window;
    delete globalThis.document;
  });
  return { app, state, inputs, notices };
}

test("a delayed drawer refusal offers the current address", async t => {
  const browse = Object.assign(new EventTarget(), {
    href: "https://tooldrawer.app/", textContent: "All tools", style: {},
  });
  const { app, state } = simulate(t, browse);
  state.connected = true;
  document.querySelectorAll = () => [browse];
  app.getHostCapabilities = () => ({ openLinks: {} });
  const refused = Promise.withResolvers();
  app.openLink = () => refused.promise;
  browse.dispatchEvent(new Event("click", { cancelable: true }));
  app.ontoolresult({ structuredContent: {
    tab: "voice", webUrl: "https://tooldrawer.app/voice?td_probe=audit&unrelated=example#text=Draft",
  } });
  assert.equal(browse.href, "https://tooldrawer.app/?td_probe=audit");
  refused.resolve({ isError: true });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(browse.textContent, browse.href);
});

test("only an accepted result updates a panel's audit links, never a stale request or its draft", t => {
  const { app, state } = simulate(t);
  const link = { href: "https://tooldrawer.app/voice?voice=bm_george" };
  const external = { href: "https://example.invalid/other" };
  const tool = { href: "https://tooldrawer.app/cutout", dataset: { tdBrowser: "https://tooldrawer.app/cutout" } };
  const copy = { href: "https://tooldrawer.app/", textContent: "https://tooldrawer.app/" };
  document.createElement = () => ({ dataset: {}, style: {} });
  const address = browserAddress(tool);
  document.querySelectorAll = () => [link, external, tool, copy, address, {}];
  const marker = "?td_probe=audit&td_qa_run=abc123def4";
  const result = (text, query) => app.ontoolresult({ structuredContent: {
    tab: "voice", text, webUrl: "https://tooldrawer.app/voice" + query,
  } });
  app.ontoolinput({ arguments: { text: "Before" } });
  app.ontoolinput({ arguments: { text: "After" } });
  result("After", marker + "&ignored=example#text=After");
  assert.equal(state.browserQuery, marker);
  assert.equal(link.href, "https://tooldrawer.app/voice?voice=bm_george&" + marker.slice(1));
  assert.equal(external.href, "https://example.invalid/other");
  assert.equal(tool.dataset.tdBrowser, "https://tooldrawer.app/cutout" + marker);
  assert.equal(address.textContent, tool.href);
  assert.equal(copy.textContent, "https://tooldrawer.app/" + marker);
  result("Before", "?td_probe=audit&td_qa_run=old1234567");
  assert.equal(state.browserQuery, marker);
  assert.equal(address.textContent, "https://tooldrawer.app/cutout" + marker);
  result("New session", "?voice=af_heart#text=New");
  assert.equal(state.browserQuery, "");
  assert.equal(link.href, "https://tooldrawer.app/voice?voice=bm_george");
  assert.equal(address.textContent, "https://tooldrawer.app/cutout");
});

// A fresh panel starts opted out. `consent(true)` is the panel checkbox.
function panelMetrics(t) {
  const element = tag => ({ tag, children: [], append(...nodes) { this.children.push(...nodes); } });
  Object.assign(document, { createElement: element, documentElement: { dataset: {} } });
  startMetrics("panel", true);
  const settings = element("details");
  offerPanelMetrics(settings);
  const box = settings.children[0].children.find(node => node.type === "checkbox");
  const consent = on => { box.checked = on; box.onchange(); };
  t.after(() => consent(false));
  // The call a run started now would report, consuming the binding.
  const started = id => {
    const before = posted.length;
    begin(id, "script");
    return posted.slice(before).find(e => e.event === "run_started")?.call_id;
  };
  return { consent, started };
}

// ChatGPT updates window.openai before it announces the new globals.
function publish(globals) {
  window.openai = globals;
  window.dispatchEvent(new CustomEvent("openai:set_globals", { detail: { globals } }));
}
const announce = globals => window.dispatchEvent(new CustomEvent("openai:set_globals", { detail: { globals } }));
const readAloud = (text, call) => ({
  toolInput: { text, voice: "af_heart" },
  toolOutput: { tab: "voice", text, voice: "af_heart" },
  toolResponseMetadata: { "tooldrawer/call": call },
});

test("a delayed launch cannot stop a recording", t => {
  const { app, state, inputs, notices } = simulate(t);
  state.activeTab = "transcribe";
  state.chosePanel = true;
  state.mountedTools.get("transcribe").isRecording = true;
  app.onhostcontextchanged({ toolInfo: { tool: { name: "read_aloud" } } });
  app.ontoolresult({ structuredContent: { tab: "voice", text: "Old script" } });
  assert.equal(state.activeTab, "transcribe");
  assert.equal(notices.at(-1), read("src/ui/app.js").match(/finishFirst = "(.+)"/)?.[1],
    "Use the words of finishFirst in app.js, which clears the notice by its text when the recording is over.");
  assert.deepEqual(inputs, []);
});

test("after A and B, retain B when its result arrives first and A is delayed", t => {
  const { app, inputs } = simulate(t);
  const input = text => app.ontoolinput({ arguments: { tool_id: "voice", text } });
  const output = text => app.ontoolresult({ structuredContent: { tab: "voice", text, voice: "af_heart" } });
  input("A");
  input("B");
  output("B");
  output("A");
  assert.deepEqual(inputs.map(item => item.text), ["A", "B"]);
  input("A");
  assert.deepEqual(inputs.map(item => item.text), ["A", "B", "A"]);
});

for (const repeat of [false, true]) {
  test(`a fresh photo request works after an earlier input was ${repeat ? "replayed" : "left unanswered"}`, t => {
    const { app, state } = simulate(t);
    const pick = id => app.ontoolinput({ arguments: { tool_id: id } });
    const result = tab => app.ontoolresult({ structuredContent: { tab } });
    pick("cutout");
    if (repeat) {
      result("cutout");
      pick("cutout");
    }
    pick("home");
    result("home");
    assert.equal(state.activeTab, "home");
    app.ontoolinput({ arguments: {} });
    result("cutout");
    assert.equal(state.activeTab, "cutout");
    pick("upscale");
    result("upscale");
    result("cutout");
    assert.equal(state.activeTab, "upscale", "the older result cannot steal the panel");
  });
}

test("a cancelled or superseded empty request cannot redirect the panel", t => {
  const { app, state } = simulate(t);
  app.ontoolinput({ arguments: {} });
  app.dispatchEvent(new Event("toolcancelled"));
  app.ontoolresult({ structuredContent: { tab: "cutout" } });
  assert.equal(state.activeTab, "voice");
  app.ontoolinput({ arguments: {} });
  state.panelRevision = 1;
  state.activeTab = "transcribe";
  app.ontoolresult({ structuredContent: { tab: "cutout" } });
  assert.equal(state.activeTab, "transcribe");
});

test("a manually chosen panel wins while an ambiguous text result is outstanding", t => {
  const { app, state, inputs } = simulate(t);
  app.ontoolinput({ arguments: { text: "Unidentified" } });
  state.chosePanel = true;
  state.panelRevision = 1;
  state.activeTab = "transcribe";
  app.ontoolresult({ structuredContent: { tab: "voice", text: "Unidentified" } });
  assert.equal(state.activeTab, "transcribe");
  assert.deepEqual(inputs, []);
});

test("teardown removes callbacks even if the iframe remains mounted", t => {
  const { app, inputs } = simulate(t);
  app.onteardown();
  assert.equal(app.ontoolinput, undefined);
  assert.equal(app.ontoolresult, undefined);
  assert.equal(app.onhostcontextchanged, undefined);
  assert.deepEqual(inputs, []);
});

test("stale toolInfo cannot route ambiguous text to the previous editor", t => {
  const { app, inputs } = simulate(t);
  app.getHostContext = () => ({ toolInfo: { tool: { name: "read_aloud" } } });
  app.ontoolinput({ arguments: { text: "Read this" } });
  app.ontoolinput({ arguments: { text: "Second draft" } });
  assert.deepEqual(inputs.map(item => item.text), ["Read this"]);
  app.ontoolresult({ structuredContent: { tab: "voice", text: "Second draft" } });
  assert.deepEqual(inputs.map(item => item.text), ["Read this", "Second draft"]);
});

test("caller cancellation invalidates pending ambiguous input", t => {
  const { app, inputs } = simulate(t);
  app.ontoolinput({ arguments: { text: "Cancelled" } });
  app.dispatchEvent(new Event("toolcancelled"));
  app.ontoolresult({ structuredContent: { tab: "voice", text: "Cancelled" } });
  assert.deepEqual(inputs, []);
});

// This must be the file's first opt-in. Metrics hold a call only before a panel's first consent.
test("a fresh ChatGPT panel links the initial Read Aloud call to the first run after opt-in", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { app, state, inputs } = simulate(t);
  const { consent, started } = panelMetrics(t);
  opened("voice", "route");
  // The fallback reads window.openai first. The bridge then repeats the call without _meta.
  window.openai = readAloud("Initial script", CALL_A);
  t.mock.timers.tick(2500);
  app.ontoolinput({ arguments: window.openai.toolInput });
  app.ontoolresult({ structuredContent: window.openai.toolOutput });
  app.ontoolresult({ structuredContent: window.openai.toolOutput });
  assert.deepEqual(inputs.map(item => item.text), ["Initial script"]);
  // Voice, then home to opt in, then back to the unchanged draft.
  state.activeTab = "home";
  opened("home", "library");
  assert.equal(posted.length, 0, "nothing reported before opt-in");
  consent(true);
  state.activeTab = "voice";
  opened("voice", "switch");
  const before = posted.length;
  assert.equal(started("voice"), CALL_A);
  const events = posted.slice(before);
  const start = events.find(e => e.event === "run_started");
  assert.equal(start.call_link, "late_detailed");
  assert.ok(start.run);
  assert.ok(events.some(e => e.event === "host" && e.action === "linked" && e.call_id === CALL_A && e.run === start.run));
  app.ontoolresult({ structuredContent: window.openai.toolOutput });
  assert.equal(started("voice"), undefined, "a repeated bridge result cannot renew a used link");
});

test("legacy toolResponseMetadata links one opted-in run and survives unrelated replays", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { inputs } = simulate(t);
  const { consent, started } = panelMetrics(t);
  consent(true);
  t.mock.timers.tick(2500);
  publish(readAloud("Fresh script", CALL_A));
  assert.deepEqual(inputs.map(item => item.text), ["Fresh script"]);
  // A theme change repeats every global, including the explicit voice.
  publish({ ...readAloud("Fresh script", CALL_A), theme: "dark" });
  assert.equal(started("voice"), CALL_A);
  publish({ ...readAloud("Fresh script", CALL_A), theme: "light" });
  assert.equal(started("voice"), undefined, "a replay cannot renew a used link");
  assert.deepEqual(inputs.map(item => item.text), ["Fresh script"]);
});

test("legacy metadata delivered after revoking consent stays unlinked after opting in again", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { inputs } = simulate(t);
  const { consent, started } = panelMetrics(t);
  consent(true);
  consent(false);
  // Without a voice, the input alone cannot choose between text tools.
  window.openai = { ...readAloud("Before consent", CALL_A), toolInput: { text: "Before consent" } };
  t.mock.timers.tick(2500);
  consent(true);
  publish({ ...window.openai, theme: "dark" });
  publish({ ...window.openai, toolOutput: { structuredContent: window.openai.toolOutput, _meta: { "tooldrawer/call": CALL_A } } });
  assert.equal(started("voice"), undefined);
  publish(readAloud("After consent", CALL_B));
  assert.equal(started("voice"), CALL_B);
  assert.deepEqual(inputs.map(item => item.text), ["Before consent", "After consent"]);
});

test("a buffered legacy event for an older call cannot replace the current script or take its link", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { inputs } = simulate(t);
  const { consent, started } = panelMetrics(t);
  consent(true);
  // The older event waits for the handshake while window.openai moves on.
  announce(readAloud("Older script", CALL_A));
  window.openai = readAloud("Current script", CALL_B);
  t.mock.timers.tick(2500);
  assert.deepEqual(inputs.map(item => item.text), ["Current script"]);
  assert.equal(started("voice"), CALL_B);
  announce(readAloud("Older script", CALL_A));
  assert.deepEqual(inputs.map(item => item.text), ["Current script"]);
  assert.equal(started("voice"), undefined);
  publish(readAloud("Next script", CALL_C));
  assert.deepEqual(inputs.map(item => item.text), ["Current script", "Next script"]);
  assert.equal(started("voice"), CALL_C);
  publish(readAloud("Older script", CALL_A));
  assert.equal(started("voice"), undefined, "a discarded call cannot renew its link");
});

test("a new legacy request beside the previous output drops its link", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  simulate(t);
  const { consent, started } = panelMetrics(t);
  consent(true);
  t.mock.timers.tick(2500);
  publish(readAloud("First script", CALL_A));
  publish({ ...readAloud("First script", CALL_A), toolInput: { text: "Second script" } });
  assert.equal(started("voice"), undefined);
  // Conflicting references are ambiguous.
  publish({ ...readAloud("Third script", CALL_B), toolOutput: {
    structuredContent: { tab: "voice", text: "Third script", voice: "af_heart" },
    _meta: { "tooldrawer/call": CALL_C },
  } });
  assert.equal(started("voice"), undefined);
});

test("the MCP bridge still links an accepted result from its _meta", t => {
  const { app } = simulate(t);
  const { consent, started } = panelMetrics(t);
  consent(true);
  app.ontoolinput({ arguments: { text: "Bridge script", voice: "af_heart" } });
  app.ontoolresult({
    structuredContent: { tab: "voice", text: "Bridge script", voice: "af_heart" },
    _meta: { "tooldrawer/call": CALL_C },
  });
  assert.equal(started("voice"), CALL_C);
});

test("an edit or run after a prefill spends its link, even for a late copy of the result", t => {
  const { app, state } = simulate(t);
  const { consent, started } = panelMetrics(t);
  consent(true);
  // Voice counts edits and runs, and an edit drops the pending link.
  const voice = Object.assign(state.mountedTools.get("voice"), { changes: 0 });
  const input = text => app.ontoolinput({ arguments: { text, voice: "af_heart" } });
  const output = (text, call) => app.ontoolresult({
    structuredContent: { tab: "voice", text, voice: "af_heart", webUrl: "https://tooldrawer.app/voice?td_probe=audit" },
    _meta: { "tooldrawer/call": call },
  });
  input("Edited script");
  voice.changes++;
  bindCall();
  output("Edited script", CALL_A);
  assert.equal(state.browserQuery, "?td_probe=audit");
  // A replay with no matching input must not undo the marker after editing.
  app.ontoolresult({ structuredContent: {
    tab: "voice", text: "Edited script", voice: "af_heart", webUrl: "https://tooldrawer.app/voice",
  } });
  assert.equal(state.browserQuery, "?td_probe=audit");
  assert.equal(started("voice"), undefined);
  input("Played script");
  voice.changes++;
  started("voice");
  output("Played script", CALL_B);
  assert.equal(started("voice"), undefined);
  input("Fresh script");
  output("Fresh script", CALL_C);
  assert.equal(started("voice"), CALL_C);
});

test("the bridge borrows the window.openai reference only for the same result", t => {
  const { app } = simulate(t);
  const { consent, started } = panelMetrics(t);
  consent(true);
  const output = text => app.ontoolresult({ structuredContent: { tab: "voice", text, voice: "af_heart" } });
  window.openai = readAloud("Older script", CALL_A);
  output("Bridge script");
  assert.equal(started("voice"), undefined);
  window.openai = readAloud("Next script", CALL_B);
  output("Next script");
  assert.equal(started("voice"), CALL_B);
  // Conflicting references are ambiguous.
  window.openai = { ...readAloud("Third script", CALL_C), toolOutput: {
    structuredContent: { tab: "voice", text: "Third script", voice: "af_heart" },
    _meta: { "tooldrawer/call": CALL_A },
  } };
  output("Third script");
  assert.equal(started("voice"), undefined);
});

test("chat panel forwards unhandled file drops to the active drawer without double-firing or bypassing dialogs", t => {
  const { state } = simulate(t);
  const dropped = [];
  state.activeTab = "cutout";
  state.mountedTools.set("cutout", {
    acceptFiles(files, options) {
      dropped.push({ names: files.map(f => f.name), ...options });
    },
  });
  const file = { name: "pet.png", size: 1200 };
  const fireDrop = (alreadyPrevented = false) => {
    const ev = Object.assign(new Event("drop", { cancelable: true }), {
      dataTransfer: { types: ["Files"], files: [file] },
    });
    if (alreadyPrevented) ev.preventDefault();
    window.dispatchEvent(ev);
    return ev;
  };

  // Unhandled drop outside .studio is forwarded to the active tool.
  const first = fireDrop(false);
  assert.equal(first.defaultPrevented, true);
  assert.deepEqual(dropped, [{ names: ["pet.png"], via: "drop" }]);

  // A drop already handled by .studio (defaultPrevented) is not forwarded twice.
  fireDrop(true);
  assert.equal(dropped.length, 1);

  // A drop while a consent dialog is open is prevented but never forwarded.
  document.querySelector = (sel) => (sel === "dialog[open]" ? {} : null);
  const behindDialog = fireDrop(false);
  assert.equal(behindDialog.defaultPrevented, true);
  assert.equal(dropped.length, 1);
});

// The real panel, so a member the shell does not know by name fails here.
test("a recording dropped anywhere on the Speech to Text chat panel is taken", t => {
  const { state } = simulate(t), page = window;
  const { appEl, cleanup } = createVoiceHarness(t, { chat: true });
  const container = document.createElement("main");
  // The voice page's stand-in elements miss two methods this panel calls.
  Object.assign(Object.getPrototypeOf(container), { after() {}, pause() {} });
  const panel = createTranscribeTool({ container, appEl, isStandalone: () => false });
  state.activeTab = "transcribe";
  state.mountedTools.set("transcribe", panel);
  page.dispatchEvent(Object.assign(new Event("drop", { cancelable: true }), {
    dataTransfer: { types: ["Files"], files: [new File([new Uint8Array(1000)], "talk.mp3", { type: "audio/mpeg" })] },
  }));
  const reading = panel.modelBusy;
  panel.dispose();
  state.mountedTools.delete("transcribe");
  cleanup();
  assert.equal(reading, true, "the panel is reading the recording");
});

test("a repeated input cannot consume the current result's call reference", t => {
  const { app, state } = simulate(t);
  const { consent, started } = panelMetrics(t);
  consent(true);
  const args = { tool_id: "cutout" };
  app.ontoolinput({ arguments: args });
  app.ontoolinput({ arguments: args });
  app.ontoolresult({ structuredContent: { tab: "cutout" }, _meta: { "tooldrawer/call": CALL_B } });
  assert.equal(state.activeTab, "cutout");
  assert.equal(started("cutout"), CALL_B);
});

test("a later call that names no voice keeps the one in the card", t => {
  const { app, inputs } = simulate(t);
  const call = args => {
    app.ontoolinput({ arguments: args });
    app.ontoolresult({ structuredContent: { tab: "voice", text: "", ...args, webUrl: "https://tooldrawer.app/voice" } });
  };
  call({ text: "One", voice: "bm_george" });
  call({ tool_id: "voice" });
  call({ text: "Two" });
  assert.deepEqual(inputs.map(({ text, voice }) => [text, voice]), [["One", "bm_george"], ["Two", undefined]]);
});

test("a call that cannot open says what to press, by the name on the screen", t => {
  const { app, state, notices } = simulate(t);
  state.activeTab = "cutout";
  app.ontoolresult({ isError: true, content: [] });
  assert.equal(notices.at(-1), "Couldn’t open that tool. Press Background Remover above to pick another.");
  state.activeTab = "home";
  app.ontoolresult({ isError: true, content: [] });
  assert.equal(notices.at(-1), "Couldn’t open that tool. Pick one below.");
});
