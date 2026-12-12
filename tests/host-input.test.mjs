import assert from "node:assert/strict";
import test from "node:test";
import { connectHost } from "../src/ui/host-input.js";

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
