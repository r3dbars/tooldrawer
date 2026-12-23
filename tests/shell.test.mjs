// The shell (src/ui/app.js and the modules it works with) and the tool panels it holds.
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { parse } from "acorn";
import { REPO, read } from "./helpers.mjs";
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

// The real shell on the voice page's stand-in elements.
async function openShell(t) {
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
  return import("../src/ui/app.js"); // It reads the page when it loads.
}

test("a recording in progress keeps its tool open", async t => {
  const { state } = await openShell(t);
  let allow, mic;
  navigator.mediaDevices = { getUserMedia: () => new Promise(resolve => { allow = () => {
    mic = { live: true, stop() { this.live = false; }, addEventListener() {} };
    resolve({ getTracks: () => [mic], getAudioTracks: () => [mic] });
  }; }) };
  globalThis.MediaRecorder = class { start() {} stop() {} };
  const onWindow = {};
  window.addEventListener = (type, run) => { onWindow[type] = run; };
  history.pushState = (data, title, address) => { location.pathname = address; };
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
  const fromBack = tool => { location.pathname = "/" + tool; onWindow.popstate(); };

  press("#tx-recBtn");
  fromSwitcher("voice");
  assert.equal(state.activeTab, "voice", "nothing is recorded while the browser asks for the microphone");
  assert.equal(notice.textContent, "");

  fromSwitcher("transcribe");
  press("#tx-recBtn");
  allow();
  await flush();
  for (const leave of [fromSwitcher, fromGuide, fromBack]) {
    leave("voice");
    assert.deepEqual([state.activeTab, location.pathname], ["transcribe", "/transcribe"], leave.name + " leaves the recording alone");
    assert.equal(mic.live, true);
    assert.equal(notice.textContent, "Finish recording before switching tools.");
    notice.textContent = "";
  }
  press("#tx-recBtn");
  fromSwitcher("voice");
  assert.equal(state.activeTab, "transcribe", "Stop was pressed, but the sound is not there yet");
  press("#tx-cancel");
  assert.equal(notice.textContent, "", "the notice goes with the recording");
  fromGuide("voice");
  assert.equal(state.activeTab, "voice");
  for (const tool of state.mountedTools.values()) tool.dispose();
  state.mountedTools.clear();
});

test("copying without the clipboard API leaves the keyboard on the button", async t => {
  const { copyText } = await openShell(t);
  const button = document.createElement("button"), El = Object.getPrototypeOf(button), { remove } = El;
  let copied;
  Object.assign(El, {
    focus() { document.activeElement = this; },
    select() { this.focus(); },
    remove() { remove.call(this); if (document.activeElement === this) document.activeElement = document.body; },
  });
  document.execCommand = () => Boolean(copied = document.activeElement.value);
  button.focus();
  assert.equal(await copyText("npx -y tooldrawer mcp"), true);
  assert.equal(copied, "npx -y tooldrawer mcp");
  assert.equal(document.activeElement.tagName, "BUTTON");
});

test("Clear downloads empties every cache a tool saves to, and no other", async t => {
  const { clearDownloads } = await openShell(t);
  const modules = await Promise.all(["model-storage", "edit-video/assets", "edit-video/clarity", "reframe-video/assets"]
    .map(name => import(`../src/tools/${name}.js`)));
  const ours = modules.flatMap(Object.entries).filter(([name]) => /(_CACHE|Bucket)$/.test(name)).map(([, cache]) => cache);
  // Functions sent to a worker spell the name out.
  for (const file of readdirSync(new URL("src/tools", REPO), { recursive: true }).filter(name => name.endsWith(".js")))
    for (const [, cache] of read("src/tools/" + file).matchAll(/caches\??\.open\("([^"]+)"/g)) ours.push(cache);
  const saved = new Set([...ours, "another-app"]);
  assert.ok(saved.has("kokoro-voices") && saved.has("td-edit-video-v1"), "finds names both ways");
  globalThis.caches = { keys: async () => [...saved], delete: async name => saved.delete(name) };
  globalThis.indexedDB = { databases: async () => [] };
  t.after(() => { delete globalThis.caches; delete globalThis.indexedDB; });
  assert.equal(await clearDownloads(document.createElement("button")), "Cleared. Models download again when needed.");
  assert.deepEqual([...saved], ["another-app"]);
});
