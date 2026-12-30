// The shell (src/ui/app.js and the modules it works with) and the tool panels it holds.
import test from "node:test";
import { registerHooks } from "node:module";
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { parse } from "acorn";
import { encodePng } from "../scripts/fixtures/encoders.mjs";
import { REPO, privateFiles, read } from "./helpers.mjs";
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
  const storage = { getItem: () => null, setItem() {}, removeItem() {} };
  for (const key of ["localStorage", "sessionStorage"]) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    t.after(() => previous ? Object.defineProperty(globalThis, key, previous) : delete globalThis[key]);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: storage });
  }
  // The shell reads its document once. Give boot and app the same fresh page per test.
  const hooks = registerHooks({ resolve(id, context, next) {
    const hit = next(id, context);
    return /\/src\/ui\/(app|boot)\.js$/.test(hit.url)
      ? { ...hit, url: hit.url + "?" + encodeURIComponent(t.name) }
      : hit;
  } });
  t.after(() => hooks.deregister());
  const shell = await import("../src/ui/app.js");
  assert.equal(shell.appEl, document.getElementById("app"));
  return shell;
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

test("image paste falls back to the extension only for missing or generic types", async t => {
  const { state } = await openShell(t);
  location.pathname = "/cutout";
  const opened = [];
  state.mountedTools.set("cutout", { acceptFiles: (files, { via }) => opened.push({ files, via }) });
  t.after(() => state.mountedTools.delete("cutout"));
  let paste;
  window.addEventListener = (type, run) => { if (type === "paste") paste = run; };
  const { boot } = await import("../src/ui/boot.js");
  await boot(null, { syncPage() {} });

  const png = encodePng(32, 16, Buffer.alloc(32 * 16 * 4, 180));
  const notes = new File(["notes"], "notes.png", { type: "text/plain" });
  const send = (...files) => {
    const preventDefault = t.mock.fn();
    paste({ target: document.body, clipboardData: { files }, preventDefault });
    return preventDefault.mock.callCount();
  };
  assert.equal(send(notes, new File(["text"], "photo.png.txt")), 0);
  for (const photo of [
    new File([png], "Sketch.PnG"),
    new File([png], "copy.png", { type: "application/octet-stream" }),
    new File([png], "clipboard", { type: "image/png" }),
  ]) {
    assert.equal(send(notes, photo), 1, photo.name);
    assert.equal(opened.length, 1);
    const { files, via } = opened.pop();
    assert.equal(via, "paste");
    assert.equal(files.length, 1);
    assert.equal(files[0], photo);
  }

  const photo = new File([png], "copy.PNG", { type: "application/octet-stream" });
  const editor = { closest: s => s.includes("[contenteditable]") && editor };
  for (const event of [
    { target: { nodeType: 3, parentElement: editor } },
    { target: { closest: s => s.includes("select") } },
    { target: document.body, defaultPrevented: true },
  ]) paste({ ...event, clipboardData: { files: [photo] }, preventDefault: assert.fail });
  assert.equal(opened.length, 0);

  const gif = new File(["GIF89a"], "tile.gif", { type: "image/gif" });
  state.mountedTools.set("upscale", state.mountedTools.get("cutout"));
  state.activeTab = "upscale";
  t.after(() => { state.activeTab = "cutout"; state.mountedTools.delete("upscale"); });
  assert.equal(send(gif), 0);
  assert.equal(send(gif, photo), 1);
  assert.deepEqual(opened.pop().files, [photo]);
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
  // The names as the tools write them: in a constant, or where a cache is opened.
  const ours = readdirSync(new URL("src/tools", REPO), { recursive: true }).filter(name => name.endsWith(".js"))
    .flatMap(name => [...read("src/tools/" + name).matchAll(/(?:caches\??\.open\(|\w*(?:cache|bucket)\w* = )"([^"]+)"/gi)])
    .map(([, cache]) => cache);
  const saved = new Set([...ours, "another-app"]);
  assert.ok(saved.has("kokoro-voices") && saved.has("td-reframe-video-v1"), "finds names both ways");
  globalThis.caches = { keys: async () => [...saved], delete: async name => saved.delete(name) };
  globalThis.indexedDB = { databases: async () => [] };
  t.after(() => { delete globalThis.caches; delete globalThis.indexedDB; });
  assert.equal(await clearDownloads(document.createElement("button")), "Cleared. Models download again when needed.");
  assert.deepEqual([...saved], ["another-app"],
    "Every name here but another-app belongs on the list clearDownloads() in src/ui/app.js reads.");
});

test("Clear cache asks before deleting the saved image model, and says when it could not", async t => {
  await openShell(t);
  // A fresh copy, so its cache line is the one on this page.
  const { clearDownloads, state } = await import("../src/ui/app.js?clear");
  const models = ["klein-" + "a".repeat(40), "klein-q4-" + "b".repeat(16)];
  const others = ["klein-notes", "klein-q4-" + "b".repeat(16) + "-copy", "someone-else"];
  let saved = new Set(["kokoro-voices"]), held = false, answer = false, told = 0;
  const asked = [], opfs = privateFiles(), button = document.createElement("button");
  const fill = () => {
    for (const name of [...models, ...others]) opfs.add(name, { [name]: 2e9, encoder: { part: 69e6 } });
    saved = new Set(["kokoro-voices"]);
  };
  globalThis.__SITE_BUILD__ = true;
  globalThis.caches = { keys: async () => [...saved], delete: async name => saved.delete(name) };
  globalThis.indexedDB = { databases: async () => [] };
  navigator.storage = { getDirectory: opfs.getDirectory, estimate: async () => ({ usage: 0 }) };
  navigator.locks = { request: async (name, options, run) => {
    assert.deepEqual([name, options], ["td-klein", { ifAvailable: true }]);
    return run(held ? null : {});
  } };
  // The app's own box: read the question, then press one of its two keys.
  Object.getPrototypeOf(button).showModal = function () {
    asked.push(this.children.slice(0, 2).map(el => el.textContent).join(" "));
    this.children[2].children[answer ? 1 : 0].onclick();
  };
  Object.getPrototypeOf(button).close = function (value) { this.returnValue = value; this.dispatchEvent({ type: "close" }); };
  state.mountedTools.set("generate-image", { modelRemoved() { told++; } });
  t.after(() => {
    state.mountedTools.clear();
    for (const name of ["__SITE_BUILD__", "caches", "indexedDB"]) delete globalThis[name];
  });

  fill();
  assert.equal(await clearDownloads(button), undefined);
  assert.match(asked[0], /^Clear downloaded models, including the image model \(4\.1 GB\)\? Saved pictures stay\./);
  assert.deepEqual([...saved], ["kokoro-voices"], "No keeps everything, the other models too");
  assert.equal(opfs.names().length, 5);

  answer = held = true;
  assert.match(await clearDownloads(button), /The image model is in use\. Finish or cancel the picture/);
  assert.match(document.getElementById("cacheInfo").textContent, /in use/);
  assert.equal(opfs.names().length, 5, "a picture or download in any tab keeps its files");
  assert.equal(told, 0);
  assert.equal(saved.size, 0);

  held = false;
  assert.match(await clearDownloads(button), /^Cleared\./);
  assert.deepEqual(opfs.names(), others);
  assert.equal(told, 1);
  assert.equal(await clearDownloads(button), "Cleared. Models download again when needed.");
  assert.equal(asked.length, 3, "nothing saved, nothing to ask");

  fill();
  opfs.root.removeEntry = async () => { throw new DOMException("", "NoModificationAllowedError"); };
  assert.match(await clearDownloads(button), /Couldn’t delete the image model/);
  assert.equal(button.disabled, false);

  // The browser has private files but will not open them, so a model may remain.
  const questions = asked.length, line = document.getElementById("cacheInfo");
  saved.add("kokoro-voices");
  navigator.storage.getDirectory = async () => { throw new DOMException("", "SecurityError"); };
  assert.match(await clearDownloads(button), /^Couldn’t check for a saved image model\. Reload/);
  assert.match(line.textContent, /^Couldn’t check for a saved image model/);
  assert.equal(saved.size, 0, "the other models are still cleared");
  assert.equal(asked.length, questions);
  assert.equal(button.disabled, false);

  // Without private files there is no image model to miss.
  delete navigator.storage.getDirectory;
  assert.equal(await clearDownloads(button), "Cleared. Models download again when needed.");
  assert.equal(line.textContent, "Local cache: empty");
});

test("the cache line reserves empty for a measured zero", async t => {
  await openShell(t);
  const { refreshCacheInfo } = await import("../src/ui/app.js?cache-size");
  const line = document.getElementById("cacheInfo");
  for (const [usage, label] of [
    [0, "Local cache: empty"],
    [18, "Local cache: <1 MB"],
    [999_999, "Local cache: <1 MB"],
    [1_000_000, "Local cache: 1 MB"],
    [1_000_000_000, "Local cache: 1.0 GB"],
    [undefined, "Local cache"],
  ]) {
    navigator.storage = { estimate: async () => ({ usage }) };
    await refreshCacheInfo();
    assert.equal(line.textContent, label, "Storage estimate " + usage);
  }
});

test("a browser without a storage estimate gets a plain cache line, not an error report", async t => {
  await openShell(t);
  const { refreshCacheInfo } = await import("../src/ui/app.js?no-estimate");
  const { diagnosticLog } = await import("../src/ui/metrics.js");
  const line = document.getElementById("cacheInfo");
  const errors = () => diagnosticLog().filter(entry => entry.event === "error" && entry.action === "storage");
  const before = errors().length;
  for (const storage of [undefined, {}]) {
    line.textContent = "";
    navigator.storage = storage;
    await refreshCacheInfo();
    assert.equal(line.textContent, "Local cache");
  }
  assert.equal(errors().length, before);

  // An estimate that exists and fails is still reported.
  navigator.storage = { estimate: async () => { throw new TypeError("Internal error"); } };
  await refreshCacheInfo();
  assert.equal(line.textContent, "Local cache");
  assert.equal(errors().length, before + 1);
});
