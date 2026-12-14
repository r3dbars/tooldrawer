import assert from "node:assert/strict";
import test from "node:test";
import { connectHost } from "../src/ui/host-input.js";
import { startMetrics, offerPanelMetrics, begin } from "../src/ui/metrics.js";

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

function simulate(t) {
  globalThis.window = new EventTarget();
  globalThis.document = { querySelector: () => null };
  const app = Object.assign(new EventTarget(), {
    connect: () => new Promise(() => {}),
    getHostContext: () => ({}),
  });
  const state = { mountedTools: new Map(), activeTab: "voice" };
  const inputs = [], notices = [];
  for (const id of ["voice", "transcribe", "redact", "audiobook"]) {
    state.mountedTools.set(id, { applyInput: input => inputs.push({ id, ...input }) });
  }
  connectHost(app, {
    state,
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
  assert.match(notices.at(-1), /recording/);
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

test("a manually chosen panel wins while an ambiguous text result is outstanding", t => {
  const { app, state, inputs } = simulate(t);
  app.ontoolinput({ arguments: { text: "Unidentified" } });
  state.chosePanel = true;
  state.panelRevision = 1;
  state.activeTab = "transcribe";
  app.ontoolresult({ structuredContent: { tab: "redact", text: "Unidentified" } });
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
  app.ontoolinput({ arguments: { text: "Private draft" } });
  assert.deepEqual(inputs.map(item => item.text), ["Read this"]);
  app.ontoolresult({ structuredContent: { tab: "redact", text: "Private draft" } });
  assert.deepEqual(inputs.map(item => item.id), ["voice", "redact"]);
});

test("caller cancellation invalidates pending ambiguous input", t => {
  const { app, inputs } = simulate(t);
  app.ontoolinput({ arguments: { text: "Cancelled" } });
  app.dispatchEvent(new Event("toolcancelled"));
  app.ontoolresult({ structuredContent: { tab: "audiobook", text: "Cancelled" } });
  assert.deepEqual(inputs, []);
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

test("legacy metadata delivered before consent stays unlinked after opt-in", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { inputs } = simulate(t);
  const { consent, started } = panelMetrics(t);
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

test("a buffered legacy event for an older call cannot take the link", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  simulate(t);
  const { consent, started } = panelMetrics(t);
  consent(true);
  // The older event waits for the handshake while window.openai moves on.
  announce(readAloud("Older script", CALL_A));
  window.openai = readAloud("Current script", CALL_B);
  t.mock.timers.tick(2500);
  assert.notEqual(started("voice"), CALL_A);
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
