import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DOWNLOAD_SIZE } from "../src/tools/drawers.js";
import { note, openPanel, stub } from "./transcribe-harness.mjs";
import { flush } from "./voice-harness.mjs";

const transportCss = readFileSync(new URL("../src/ui/atelier/transport.css", import.meta.url), "utf8");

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

test("a task page and #example offer the podcast sample; a bare /transcribe does not", t => {
  const { $, tool } = openPanel(t, { site: true });
  for (const [href, podcast] of [
    ["https://tooldrawer.app/transcribe", false],
    ["https://tooldrawer.app/transcribe#example", true],
    ["https://tooldrawer.app/free-transcription", true],
    ["https://tooldrawer.app/meeting-action-items", true],
  ]) {
    Object.defineProperty(globalThis, "location", { configurable: true, value: new URL(href) });
    tool.onHashChange();
    const label = $("#tx-sampleBtn").textContent;
    if (podcast) assert.equal(label, "Try a podcast sample", href);
    else assert.notEqual(label, "Try a podcast sample", href);
  }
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
