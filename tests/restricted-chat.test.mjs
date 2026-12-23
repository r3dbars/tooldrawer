// What a chat that blocks WebAssembly is told. The check for it runs once per
// process, so these cases have their own file.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createVoiceHarness } from "./voice-harness.mjs";
import { browserLink } from "../src/tools/controls.js";
import { mountDrawer } from "../src/tools/studio.js";
import { DRAWERS } from "../src/tools/drawers.js";
import { library } from "../src/ui/library.js";
import { diagnosticLog } from "../src/ui/metrics.js";

const blockWasm = t => t.mock.method(WebAssembly, "Module", function () { throw new WebAssembly.CompileError("blocked"); });
const grokVoice = { matches: () => true, hintVoice() {}, spelledNote: () => "" };
const host = (abilities, openLink) => ({ getHostCapabilities: () => abilities, openLink });

function sentence(app) {
  const box = document.createElement("div"), link = browserLink(app, "cutout");
  box.append("Open ", link, " in your browser.");
  return { box, link };
}
const HELP = "Open tooldrawer.app/cutout in your browser. Nothing opened? Copy this address into your browser. https://tooldrawer.app/cutout";

test("Grok Bot says where to get a WAV only when it cannot save one", t => {
  blockWasm(t);
  for (const canSave of [false, true]) {
    const { container, tool, cleanup } = createVoiceHarness(t, { chat: true, grokVoice, canSave });
    tool.onHostConnected();
    tool.applyInput({ text: "A private draft for the kite club." });
    const note = container.querySelector("#v-keep");
    assert.ok(note, "the note is in the card");
    assert.equal(note.hidden, canSave);
    assert.equal(container.querySelector("#v-wavBtn").hidden, !canSave);
    assert.equal(note.textContent, "This chat can’t save audio. For a WAV, open tooldrawer.app in your browser and paste your script.");
    cleanup();
  }
});

test("a refused or failed link keeps its sentence and adds one address to copy", async t => {
  blockWasm(t);
  createVoiceHarness(t, { chat: true });
  for (const openLink of [async () => ({ isError: true }), async () => { throw new Error("Method not found"); }]) {
    const { box, link } = sentence(host({ openLinks: {} }, openLink));
    await link.onclick({ preventDefault() {} });
    await link.onclick({ preventDefault() {} });
    assert.equal(box.textContent, HELP);
    assert.ok(box.contains(link), "the link can be tried again");
  }
  let answer = { isError: true };
  const { box, link } = sentence(host({ openLinks: {} }, async () => answer));
  await link.onclick({ preventDefault() {} });
  answer = {};
  await link.onclick({ preventDefault() {} });
  assert.equal(box.textContent, "Open tooldrawer.app/cutout in your browser.", "a link that opens clears the help");
});

test("a chat with no way to open links explains a press that did nothing", async t => {
  blockWasm(t);
  createVoiceHarness(t, { chat: true });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const page = new EventTarget();
  for (const name of ["addEventListener", "removeEventListener"]) {
    const old = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value: page[name].bind(page) });
    t.after(() => old ? Object.defineProperty(globalThis, name, old) : delete globalThis[name]);
  }
  const before = diagnosticLog().length;
  const press = async link => {
    let stopped = false;
    await link.onclick({ preventDefault() { stopped = true; } });
    assert.equal(stopped, false, "the browser may still follow the link");
  };
  const silent = sentence(host({}));
  await press(silent.link);
  assert.equal(silent.box.textContent, "Open tooldrawer.app/cutout in your browser.");
  t.mock.timers.tick(1000);
  assert.equal(silent.box.textContent, HELP);

  // The page lost focus, so something opened.
  const opened = sentence(host({}));
  await press(opened.link);
  page.dispatchEvent(new Event("blur"));
  t.mock.timers.tick(1000);
  assert.equal(opened.box.textContent, "Open tooldrawer.app/cutout in your browser.");

  // The website has no host. Its links are ordinary links.
  const web = sentence(null);
  await press(web.link);
  t.mock.timers.tick(1000);
  assert.equal(web.box.textContent, "Open tooldrawer.app/cutout in your browser.");
  assert.equal(diagnosticLog().length, before, "no new reports");
});

test("a file tool that cannot run here says so before a press and quotes no download", t => {
  blockWasm(t);
  createVoiceHarness(t, { chat: true });
  for (const id of ["cutout", "clean-audio"]) {
    const container = document.createElement("main");
    const drawer = mountDrawer(DRAWERS.find(tool => tool.id === id), {
      container, isStandalone: () => false, isConnected: () => true, onStatus() {}, browserLink: () => browserLink(host({}), id),
    });
    drawer.onActivate();
    const said = `This chat blocks on-device processing. Open tooldrawer.app/${id} in your browser.`;
    assert.ok(container.textContent.includes(said), id);
    assert.doesNotMatch(container.textContent, /First use downloads/);
    drawer.onDeactivate();
    drawer.onActivate();
    assert.ok(container.textContent.includes(said), id + " after a return visit");
    drawer.onDeactivate();
    drawer.dispose();
  }
});

test("the library promises only what this chat can do", t => {
  blockWasm(t);
  createVoiceHarness(t, { chat: true });
  const rows = limits => {
    const panel = document.createElement("main");
    library(panel, () => {}, async () => true, () => "", async () => "", () => false, () => limits).onActivate();
    const row = id => panel.querySelectorAll(".lib-row").find(r => r.querySelector(".lib-star").dataset.pin === id).querySelector(".lib-open").textContent;
    return { panel, row };
  };
  const { files } = JSON.parse(readFileSync(new URL("../src/tools/model-files.json", import.meta.url)))["Kokoro-82M-v1.0-ONNX"];
  const size = Math.round((files["onnx/model_quantized.onnx"].gzip + files["voices/am_michael.bin"].gzip) / 1e6) + " MB";

  const grok = rows({ grok: true, saves: false });
  assert.match(grok.panel.textContent, /Text to Speech and Speech to Text work in this chat\./);
  assert.ok(grok.row("voice").includes("Listen here · WAV on the website"));
  assert.ok(grok.row("voice").includes("First use downloads about " + size), grok.row("voice"));
  assert.ok(grok.row("transcribe").includes("Text to copy"));
  for (const id of ["cutout", "upscale", "clean-audio", "edit-video"]) {
    assert.ok(grok.row(id).includes("Runs on the website"), id);
    assert.doesNotMatch(grok.row(id), /MB/);
  }

  const saving = rows({ grok: true, saves: true });
  assert.ok(saving.row("voice").includes("English voices · WAV") && saving.row("voice").includes(size));

  // Another chat that blocks WebAssembly may still play speech in a frame of its own.
  const other = rows({ grok: false, saves: false });
  assert.ok(other.row("voice").includes("English voices · WAV") && other.row("voice").includes("32–35 MB"));
  assert.ok(other.row("cutout").includes("Runs on the website"));

  const open = rows(undefined);
  assert.ok(open.row("voice").includes("English voices · WAV") && open.row("voice").includes("32–35 MB"));
  assert.ok(open.row("cutout").includes("First use downloads about 30 MB"));
});
