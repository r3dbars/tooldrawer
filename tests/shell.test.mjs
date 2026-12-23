// The shell (src/ui/app.js and the modules it works with) and the tool panels it holds.
import test from "node:test";
import assert from "node:assert/strict";
import { parse } from "acorn";
import { read } from "./helpers.mjs";
import { createVoiceHarness, flush } from "./voice-harness.mjs";

// Members read on a mounted panel: on what ensureTool(), mount() and mountedTools
// return, and on a variable holding one.
function panelReads(file) {
  const reads = new Set();
  const isPanel = (node, held) => {
    if (node?.type === "ChainExpression") node = node.expression;
    if (node?.type === "Identifier") return held.has(node.name);
    if (node?.type !== "CallExpression") return false;
    const { name, object, property } = node.callee;
    return ["ensureTool", "instance"].includes(name) || property?.name === "mount" ||
      (object?.property?.name === "mountedTools" && ["get", "values"].includes(property.name));
  };
  const visit = (node, held) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) return node.forEach(child => visit(child, held));
    if (/Function|Statement$/.test(node.type)) held = new Set(held); // a new scope
    if (node.type === "ForOfStatement" && isPanel(node.right, held)) held.add(node.left.declarations[0].id.name);
    if (node.type === "VariableDeclarator" && node.init) held[isPanel(node.init, held) ? "add" : "delete"](node.id.name);
    if (node.type === "MemberExpression" && isPanel(node.object, held)) reads.add(node.property.name);
    Object.values(node).forEach(child => visit(child, held));
  };
  visit(parse(read(file), { ecmaVersion: "latest", sourceType: "module" }), new Set());
  return [...reads];
}

test("the list above def.mount names every member the shell uses on a panel", () => {
  const used = ["src/ui/app.js", "src/ui/boot.js", "src/ui/host-input.js", "src/ui/model-note.js"].flatMap(panelReads);
  const listed = [...read("src/ui/app.js").matchAll(/^ +\/\/   (\w+)[:(]/gm)].map(match => match[1]);
  assert.deepEqual(listed.sort(), [...new Set(used)].sort());
});

// The real shell and its real Speech to Text panel, on the voice page's stand-in elements.
test("a recording in progress keeps its tool open", async t => {
  createVoiceHarness(t);
  const create = document.createElement, byId = new Map();
  Object.assign(Object.getPrototypeOf(create("div")), { after() {}, pause() {} });
  document.getElementById = id => byId.get(id) ??
    byId.set(id, Object.assign(create("div"), { id, style: { removeProperty() {} } })).get(id);
  document.querySelectorAll = () => [];
  document.getElementById("app").innerHTML = '<header class="hd"></header><div class="tool-info"></div>';
  const heading = create("h1");
  document.getElementById("intro").querySelector = () => heading;
  window.scrollTo = () => {};
  Object.assign(location, { pathname: "/transcribe", protocol: "https:" });
  globalThis.history = { pushState() {} };
  globalThis.localStorage = globalThis.sessionStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  let allow, mic;
  navigator.mediaDevices = { getUserMedia: () => new Promise(resolve => { allow = () => {
    mic = { live: true, stop() { this.live = false; }, addEventListener() {} };
    resolve({ getTracks: () => [mic], getAudioTracks: () => [mic] });
  }; }) };
  globalThis.MediaRecorder = class { start() {} stop() {} };
  // Both read the page when they load.
  const { state } = await import("../src/ui/app.js");
  const { boot } = await import("../src/ui/boot.js");
  await boot(null, { syncPage() {} });

  const press = id => document.getElementById("tool-panels").querySelector(id).click();
  const notice = document.getElementById("hostStatus");
  const fromSwitcher = tool => {
    document.getElementById("toolSwitch").click();
    document.getElementById("toolDrawer").dispatchEvent({ type: "click",
      target: { closest: selector => selector.includes(".dr-item") ? { dataset: { tool, i: 0 } } : null } });
    assert.equal(state.drawerOpen, false);
  };
  const fromGuide = tool => document.getElementById("tool-guide").dispatchEvent({ type: "click", preventDefault() {},
    target: { closest: () => ({ origin: location.origin, pathname: "/" + tool }) } });

  press("#tx-recBtn");
  fromSwitcher("voice");
  assert.equal(state.activeTab, "voice", "nothing is recorded while the browser asks for the microphone");
  assert.equal(notice.textContent, "");

  fromSwitcher("transcribe");
  press("#tx-recBtn");
  allow();
  await flush();
  for (const leave of [fromSwitcher, fromGuide]) {
    leave("voice");
    assert.equal(state.activeTab, "transcribe", leave.name + " leaves the recording alone");
    assert.equal(mic.live, true);
    assert.equal(notice.textContent, "Finish recording before switching tools.");
    notice.textContent = "";
  }
  fromSwitcher("voice");
  press("#tx-cancel");
  assert.equal(notice.textContent, "", "the notice goes with the recording");
  fromGuide("voice");
  assert.equal(state.activeTab, "voice");
  for (const tool of state.mountedTools.values()) tool.dispose();
});
