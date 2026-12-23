import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DOWNLOAD_SIZE } from "../src/tools/drawers.js";
import { createTranscribeTool } from "../src/tools/transcribe.js";
import { createVoiceHarness, flush } from "./voice-harness.mjs";

const transportCss = readFileSync(new URL("../src/ui/atelier/transport.css", import.meta.url), "utf8");

const stub = (t, globals) => {
  Object.assign(globalThis, globals);
  t.after(() => { for (const name in globals) delete globalThis[name]; });
};
const note = () => new File([new Uint8Array(64)], "note.mp3", { type: "audio/mpeg" });

// The real Speech to Text panel on the voice harness's page, with a stand-in
// model and decoder. `heard` is what the model hears in every file.
function openPanel(t, { site = false, decode = () => {} } = {}) {
  const panel = { heard: "Maple Harbor opens at nine." };
  // As a chat closes it, before the harness takes the page away. dispose() alone leaves a recording's timers running.
  t.after(() => { panel.tool?.onDeactivate(); panel.tool?.dispose(); });
  createVoiceHarness(t, { chat: !site, workerBehavior: (worker, { input }) =>
    worker.onmessage({ data: { result: input.prepare ? {} : { text: panel.heard } } }) });
  // What this panel asks of a page and the voice panel does not.
  const create = document.createElement;
  document.createElement = tag => Object.assign(create(tag), { style: { setProperty() {}, removeProperty() {} } });
  document.hasFocus = () => true;
  Object.assign(Object.getPrototypeOf(create("p")), {
    paused: true, pause() {},
    after(node) { this.before(node); node.before(this); },
  });
  if (site) stub(t, { __SITE_BUILD__: true });
  stub(t, { getComputedStyle: () => ({}), OfflineAudioContext: class {
    async decodeAudioData(bytes) {
      decode(bytes);
      return { numberOfChannels: 1, length: 16000, getChannelData: () => new Float32Array(16000).fill(0.1) };
    }
  } });
  const container = create("main");
  panel.$ = selector => container.querySelector(selector);
  let idle;
  panel.tool = createTranscribeTool({ container, appEl: create("div"), isStandalone: () => site,
    onBusyChange: busy => busy || idle?.(),
    browserLink: () => Object.assign(create("a"), { textContent: "tooldrawer.app" }) });
  // Resolves when the panel is done with the file.
  panel.drop = file => new Promise(resolve => {
    idle = resolve;
    panel.$("#tx-drop").dispatchEvent({ type: "drop", preventDefault() {}, dataTransfer: { files: [file] } });
  });
  return panel;
}

test("recording places Cancel before Stop so Stop stays in Record's column, and Cancel drops the take", async t => {
  const { $ } = openPanel(t);
  const track = { addEventListener() {}, stop() {} };
  navigator.mediaDevices = { getUserMedia: async () => ({ getTracks: () => [track], getAudioTracks: () => [track] }) };
  stub(t, { MediaRecorder: class {
    start() { this.state = "recording"; }
    stop() {
      this.state = "inactive";
      queueMicrotask(() => { this.ondataavailable({ data: new Blob(["sound"]) }); this.onstop(); });
    }
  } });
  const record = $("#tx-recBtn"), cancel = $("#tx-cancel");
  record.click();
  await flush();
  assert.equal(record.getAttribute("aria-label"), "Stop recording");
  assert.ok(cancel.nextElementSibling === record, "Cancel is not right before Stop");
  cancel.click();
  await flush();
  assert.equal(record.getAttribute("aria-label"), "Start recording");
  assert.equal($("#tx-status").textContent, "Cancelled");
  // Chat light mode overrides tape-keys white text on #tx-cancel with --ink.
  assert.match(transportCss, /\.standalone\s+\.recording\s+\.tx\s+\.td-keys\s+#tx-cancel\s*\{\s*color:\s*var\(--ink\);?\s*\}/);
});

for (const site of [true, false]) test(`Edit text corrects the words that were heard, ${site ? "on the website" : "in a chat"}`, async t => {
  const panel = openPanel(t, { site }), { $, drop, heard } = panel;
  panel.heard = "";
  await drop(note());
  assert.equal($("#tx-edit").hidden, true, "no words, nothing to edit");
  panel.heard = heard;
  await drop(note());
  assert.equal($("#tx-edit").hidden, false, "there are words to edit");
  $("#tx-edit").click();
  assert.equal($("#tx-editor").value, heard);
  $("#tx-editor").value = "Maple Harbor opens at ten.";
  $("#tx-edit").click();
  assert.equal($("#tx-output").textContent, "Maple Harbor opens at ten.");
});

test("a camera clip the browser cannot decode is read a second time for its sound track", async t => {
  const read = [], given = [];
  const { $, drop, heard } = openPanel(t, { decode: bytes => {
    const video = Buffer.from(bytes).includes("ftyp");
    given.push(bytes);
    structuredClone(bytes, { transfer: [bytes] }); // A browser takes the bytes it is given.
    if (video) throw new DOMException("Unable to decode audio data", "EncodingError");
  } });
  await drop(new File([readFileSync(new URL("./fixtures/camera-clip.mov", import.meta.url))], "clip.mov"));
  assert.equal($("#tx-output").textContent, heard);
  const plain = note(), bytes = plain.arrayBuffer.bind(plain);
  plain.arrayBuffer = async () => { read.push(await bytes()); return read.at(-1); };
  await drop(plain);
  assert.equal(read.length, 1, "a file that decodes is read once");
  assert.ok(given.at(-1) === read[0], "the decoder got a copy of the bytes");
});

test("a chat says how much the model downloads, and quietly offers a browser when no file picker opens", t => {
  let blur;
  stub(t, { addEventListener: (type, run) => { if (type === "blur") blur = run; } });
  const { $ } = openPanel(t), help = $("#tx-err");
  assert.equal($(".tx-size").textContent, `About ${DOWNLOAD_SIZE.transcribe} on first use`);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  $("#tx-pickBtn").click();
  blur(); // The picker opened and took the focus.
  t.mock.timers.tick(10000);
  assert.equal(help.hidden, true);
  document.hasFocus = () => false; // It opened, and no blur said so.
  $("#tx-pickBtn").click();
  t.mock.timers.tick(10000);
  assert.equal(help.hidden, true);
  document.hasFocus = () => true;
  $("#tx-pickBtn").click();
  t.mock.timers.tick(1000);
  assert.equal(help.hidden, true, "a picker may take a moment");
  t.mock.timers.tick(9000);
  assert.equal(help.hidden, false);
  assert.equal(help.querySelector("a").textContent, "tooldrawer.app");
  assert.equal(help.getAttribute("role"), "status", "an alert would interrupt");
});
