import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DOWNLOAD_SIZE } from "../src/tools/drawers.js";
import { note, openPanel, stub } from "./transcribe-harness.mjs";
import { flush } from "./voice-harness.mjs";
import { fadeMore } from "../src/tools/controls.js";

const transportCss = readFileSync(new URL("../src/ui/atelier/transport.css", import.meta.url), "utf8");

test("retry reads fresh sample bytes after a broken cached copy and keeps the replacement for offline use", async t => {
  const { $, heard } = openPanel(t, { site: true, decode(bytes) {
    if (bytes.byteLength === 1) throw new DOMException("Broken sample", "EncodingError");
  } });
  let stored = new Response(Uint8Array.of(0));
  const cache = {
    match: async () => stored?.clone(),
    delete: async () => { stored = undefined; },
    put: async (_, response) => { stored = response; },
  };
  stub(t, { caches: { open: async () => cache } });
  let requests = 0;
  t.mock.method(globalThis, "fetch", async url => {
    if (String(url).endsWith("/examples/jfk.wav")) requests++;
    return new Response(new Uint8Array(64));
  });
  $("#tx-sampleBtn").click();
  await flush();
  const recovery = $("#tx-recovery");
  assert.equal(recovery.hidden, false);
  assert.equal(requests, 0);
  recovery.children[1].click();
  await flush();
  assert.equal(requests, 1);
  assert.equal($("#tx-output").textContent, heard);
  assert.equal(recovery.hidden, true);
  assert.equal((await stored.blob()).size, 64);
});

test("a model failure keeps good sample bytes for an offline retry", async t => {
  const panel = openPanel(t, { site: true });
  const { $, heard } = panel;
  let deleted = false;
  const cache = {
    match: async () => new Response(new Uint8Array(64)),
    delete: async () => { deleted = true; },
  };
  stub(t, { caches: { open: async () => cache } });
  panel.failure = "Model unavailable";
  $("#tx-sampleBtn").click();
  await flush();
  assert.equal($("#tx-recovery").hidden, false);
  assert.equal(deleted, false);
  panel.failure = null;
  $("#tx-recovery").children[1].click();
  await flush();
  assert.equal($("#tx-output").textContent, heard);
  assert.equal(deleted, false);
});

test("granting microphone access pauses replay started while permission was pending", async t => {
  const { $, drop } = openPanel(t, { site: true });
  await drop(note());
  const permission = Promise.withResolvers();
  navigator.mediaDevices = { getUserMedia: () => permission.promise };
  const original = $("#tx-original");
  original.pause = () => { original.paused = true; };
  let pausedAtStart;
  stub(t, { MediaRecorder: class {
    start() { pausedAtStart = original.paused; this.state = "recording"; }
    stop() { this.state = "inactive"; }
  } });
  $("#tx-recBtn").click();
  original.paused = false;
  permission.resolve({ getTracks: () => [], getAudioTracks: () => [] });
  await flush();
  assert.equal(pausedAtStart, true);
  $("#tx-cancel").click();
  assert.equal($("#tx-result").hidden, false);
});

test("a successful replay clears its own error without dismissing a new file warning", async t => {
  const { $, drop } = openPanel(t, { site: true });
  await drop(note());
  const original = $("#tx-original"), play = $("#tx-play"), error = $("#tx-err");
  original.play = async () => { throw new DOMException("Blocked", "NotAllowedError"); };
  play.click();
  await flush();
  assert.match(error.textContent, /Could not play/);
  original.play = async () => { original.dispatchEvent({ type: "play" }); };
  play.click();
  await flush();
  assert.equal(error.hidden, true);
  const file = new File(["words"], "draft.txt", { type: "text/plain" });
  $("#tx-drop").dispatchEvent({ type: "drop", preventDefault() {}, dataTransfer: { files: [file] } });
  play.click();
  await flush();
  assert.match(error.textContent, /Choose an audio or video file/);
});

test("an uploaded file with a sample name keeps its own label, including after edits", async t => {
  const { $, drop } = openPanel(t, { site: true });
  await drop(new File([note()], "podcast-sample.mp3", { type: "audio/mpeg" }));
  assert.equal($("#tx-meta").textContent, "podcast-sample.mp3 · 5 words");
  $("#tx-edit").click();
  $("#tx-editor").value = "Check the map.";
  $("#tx-edit").click();
  assert.equal($("#tx-meta").textContent, "podcast-sample.mp3 · 3 words");
});

test("the file warning names audio and video and leaves a previous transcript available", async t => {
  const { $, drop, heard } = openPanel(t, { site: true });
  await drop(note());
  const file = new File(["words"], "draft.txt", { type: "text/plain" });
  $("#tx-drop").dispatchEvent({ type: "drop", preventDefault() {}, dataTransfer: { files: [file] } });
  assert.match($("#tx-err").textContent, /audio or video.*MP4/);
  assert.equal($("#tx-output").textContent, heard);
  assert.equal($("#tx-txtBtn").disabled, false);
});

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

test("a long file name keeps its word count, and both parts are plain text", async t => {
  const { $, drop, heard } = openPanel(t, { site: true });
  const name = "a long recording name from the harbour planning meeting <b>.wav";
  await drop(new File([new Uint8Array(4000)], name, { type: "audio/wav" }));
  const [label, count] = $("#tx-meta").children;
  assert.equal(label.textContent, name);
  assert.equal(count.textContent, ` · ${heard.split(/\s+/).length} words`);
  assert.equal($("#tx-meta").title, name);
});

test("a list fades at the bottom only while there is more below", () => {
  const classes = new Map(), on = {};
  const box = { scrollHeight: 400, clientHeight: 220, scrollTop: 0,
    classList: { toggle: (name, yes) => classes.set(name, yes) }, addEventListener: (type, run) => { on[type] = run; } };
  fadeMore(box);
  on.scroll();
  assert.equal(classes.get("has-more"), true);
  box.scrollTop = 180;
  on.scroll();
  assert.equal(classes.get("has-more"), false);
});
