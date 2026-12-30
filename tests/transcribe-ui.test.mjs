import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DOWNLOAD_SIZE } from "../src/tools/drawers.js";
import { note, openPanel, stub } from "./transcribe-harness.mjs";
import { flush } from "./voice-harness.mjs";
import { speechCuts } from "../src/tools/transcribe-chunks.js";
import { onDiagnostic, opened } from "../src/ui/metrics.js";
import { fadeMore, setHostSave } from "../src/tools/controls.js";

const transportCss = readFileSync(new URL("../src/ui/atelier/transport.css", import.meta.url), "utf8");

test("retry reads fresh sample bytes after a broken cached copy and keeps the replacement for offline use", async t => {
  const { $, heard } = openPanel(t, { site: true, decode(bytes) {
    if (bytes.byteLength === 1) throw new DOMException("Broken sample", "EncodingError");
  } });
  let stored = new Response(Uint8Array.of(0));
  const cache = {
    match: async () => stored?.clone(),
    delete: async () => false, // Cache Storage can leave the damaged entry in place.
    put: async (_, response) => { stored = response; },
  };
  stub(t, { caches: { open: async () => cache } });
  let requests = 0;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (String(url).endsWith("/examples/jfk.wav")) {
      requests++;
      if (options?.cache !== "reload") return new Response(Uint8Array.of(0));
    }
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

for (const site of [true, false]) test(`granting microphone access pauses replay started while permission was pending, ${site ? "on the website" : "in a chat"}`, async t => {
  const { $, drop } = openPanel(t, { site });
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

test("a chosen file that has moved or been deleted is asked for again, without Retry or a word about the connection", async t => {
  const { $, drop } = openPanel(t, { site: true });
  const file = note();
  file.slice = () => ({ arrayBuffer: async () => { throw new DOMException("Missing", "NotFoundError"); } });
  await drop(file);
  assert.equal($("#tx-err").textContent, "Could not read the file. Try choosing it again.");
  assert.equal($("#tx-recovery").hidden, true);
});

test("an uploaded file with a sample name keeps its own label, including after edits", async t => {
  const { $, drop } = openPanel(t, { site: true });
  await drop(new File([note()], "podcast-sample.mp3", { type: "audio/mpeg" }));
  assert.equal($("#tx-meta").textContent, "podcast-sample.mp35 words");
  $("#tx-edit").click();
  $("#tx-editor").value = "Check the map.";
  $("#tx-edit").click();
  assert.equal($("#tx-meta").textContent, "podcast-sample.mp33 words");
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
  assert.equal(count.textContent, `${heard.split(/\s+/).length} words`);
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

// A pretend microphone. `mic.seconds` is how long the person has talked so far,
// and `mic.recorder` hands over its sound a moment after it stops, as a browser does.
function openMic(t, options) {
  const mic = { seconds: 0, sound: "sound" };
  const start = performance.now();
  t.mock.method(performance, "now", () => start + mic.seconds * 1000);
  const panel = openPanel(t, options);
  navigator.mediaDevices = { getUserMedia: async () => {
    mic.track = { stop() {}, addEventListener(type, run) { this[type] = run; } };
    return { getTracks: () => [mic.track], getAudioTracks: () => [mic.track] };
  } };
  navigator.clipboard = { writeText: async () => {} };
  stub(t, { MediaRecorder: class {
    constructor() { mic.recorder = this; }
    start() { this.state = "recording"; }
    stop() {
      this.state = "inactive";
      queueMicrotask(() => { this.ondataavailable({ data: new Blob([mic.sound]) }); this.onstop(); });
    }
  } });
  mic.record = async seconds => { panel.$("#tx-recBtn").click(); await flush(); mic.seconds += seconds; };
  mic.live = () => panel.$("#tx-recBtn").getAttribute("aria-label") === "Stop recording";
  return Object.assign(panel, { mic });
}

test("a paragraph ends where a sentence does, or after a minute", async t => {
  const panel = openPanel(t, { site: true }), rate = 16000;
  // Each sample says which second it is from, so the stand-in model knows which piece it hears.
  const pcm = Float32Array.from({ length: 200 * rate }, (_, i) => 0.1 + Math.floor(i / rate) / 1e4);
  stub(t, { OfflineAudioContext: class {
    async decodeAudioData() { return { numberOfChannels: 1, length: pcm.length, getChannelData: () => pcm }; }
  } });
  const cuts = speechCuts(pcm, rate).map(cut => Math.floor(cut / rate));
  const mark = i => `[0${Math.floor(cuts[i] / 60)}:${String(cuts[i] % 60).padStart(2, "0")}] `;
  const read = async (...said) => {
    panel.heard = audio => said[cuts.indexOf(Math.round((audio[0] - 0.1) * 1e4))] ?? "";
    await panel.drop(note());
    return panel.$("#tx-output").textContent;
  };
  assert.equal(await read("We walked past the", "old mill.", "Then it rained."),
    mark(0) + "We walked past the old mill.\n\n" + mark(2) + "Then it rained.");
  assert.equal(await read('She said "stop."', "and went on"), mark(0) + 'She said "stop."\n\n' + mark(1) + "and went on");
  assert.equal(await read("so", "and", "then", "but"), mark(0) + "so and\n\n" + mark(2) + "then but");
  assert.equal(await read("one", "", "two"), mark(0) + "one\n\n" + mark(2) + "two", "a silent stretch ends it");
});

test("a failed file mentions the previous transcript only when there is one", async t => {
  const panel = openPanel(t, { site: true, decode(bytes) { if (bytes.byteLength === 1) throw new DOMException("Unable to decode audio data", "EncodingError"); } });
  const { $, drop } = panel, bad = () => new File([new Uint8Array(1)], "bad.mp3", { type: "audio/mpeg" });
  panel.heard = "";
  await drop(note());
  assert.match($("#tx-output").textContent, /^No speech detected/);
  await drop(bad());
  assert.match($("#tx-err").textContent, /^Could not read that file as audio\..*WebM\.$/);
  panel.heard = "Maple Harbor opens at nine.";
  await drop(note());
  await drop(bad());
  assert.match($("#tx-err").textContent, /WebM\. Your previous transcript is still here\.$/);
});

test("a long transcript's word count has a comma", async t => {
  const panel = openPanel(t, { site: true });
  panel.heard = "word ".repeat(11173);
  await panel.drop(note());
  assert.equal(panel.$("#tx-meta").textContent, "note.mp311,173 words");
});

test("a microphone that goes away leaves its recording transcribed, and says how much was kept", async t => {
  const { $, mic, heard } = openMic(t, { site: true });
  await mic.record(252);
  mic.track.ended();
  await flush();
  assert.equal($("#tx-output").textContent, heard);
  assert.equal($("#tx-err").textContent, "The microphone stopped. 4:12 kept.");
  // The recorder can also stop first, or report an error.
  for (const end of ["stop", "onerror"]) {
    $("#tx-copyBtn").click();
    await flush();
    await mic.record(9);
    mic.recorder[end]({});
    await flush();
    assert.equal($("#tx-err").textContent, "The microphone stopped. 0:09 kept.", end);
    assert.equal(mic.live(), false);
  }
});

test("a microphone that goes away before any sound says so and keeps the last transcript", async t => {
  const { $, mic, drop, heard } = openMic(t, { site: true });
  await drop(note());
  mic.sound = "";
  await mic.record(0);
  mic.track.ended();
  await flush();
  assert.equal($("#tx-err").textContent, "Recording stopped unexpectedly. Try again or choose a file.");
  assert.equal($("#tx-output").textContent, heard);
  assert.equal($("#tx-result").hidden, false);
});

test("a recording that is only a header is not kept, and nothing asks about it", async t => {
  const { $, mic } = openMic(t, { site: true, decode() { throw new DOMException("Unable to decode audio data", "EncodingError"); } });
  await mic.record(0);
  mic.track.ended();
  await flush();
  assert.equal($("#tx-err").textContent, "No audio captured. Try recording a longer clip.");
  assert.equal($("#tx-recovery").hidden, true);
  // A real recording the browser cannot read may still be read on another try.
  mic.sound = "sound".repeat(2000);
  await mic.record(6);
  $("#tx-recBtn").click();
  await flush();
  assert.equal($("#tx-recovery").hidden, false);
});

test("the screen stays on from Record until the recording ends, however it ends", async t => {
  const { $, mic } = openMic(t, { site: true }), locks = [];
  document.visibilityState = "visible";
  navigator.wakeLock = { request: async kind => {
    locks.push(kind);
    return { addEventListener() {}, release: async () => { locks.push("released"); } };
  } };
  for (const end of [() => $("#tx-recBtn").click(), () => $("#tx-cancel").click(), () => mic.track.ended()]) {
    locks.length = 0;
    await mic.record(1);
    await flush();
    assert.deepEqual(locks, ["screen"]);
    end();
    await flush();
    assert.deepEqual(locks, ["screen", "released"]);
    $("#tx-copyBtn").click();
    await flush();
  }
});

test("Cancel keeps a recording until it is transcribed, discarded or recorded over", async t => {
  const { $, mic, drop, heard } = openMic(t, { site: true });
  const row = $("#tx-recovery"), go = $("#tx-retry"), discard = $("#tx-discard");
  const cancelled = async seconds => { await mic.record(seconds); $("#tx-cancel").click(); await flush(); };
  await cancelled(2);
  assert.equal(row.hidden, true, "a slip of the thumb leaves nothing behind");
  await cancelled(6);
  assert.deepEqual([row.hidden, go.textContent, discard.hidden, $("#tx-err").hidden], [false, "Transcribe it", false, true]);
  // A file, good or bad, has its own copy. It never takes the recording's place.
  await drop(note());
  assert.equal($("#tx-output").textContent, heard);
  assert.deepEqual([row.hidden, go.textContent], [false, "Transcribe it"]);
  go.click();
  await flush();
  assert.equal($("#tx-meta").children[0].textContent, "Recording");
  assert.equal(row.hidden, true);
  $("#tx-copyBtn").click();
  await flush();
  await cancelled(6);
  discard.click();
  assert.equal(row.hidden, true);
  go.click();
  await flush();
  assert.equal(row.hidden, true, "a discarded recording cannot come back");
});

test("Cancel right after Stop, and leaving the page, keep the recording too", async t => {
  const { $, mic, tool } = openMic(t);
  await mic.record(6);
  $("#tx-recBtn").click();
  $("#tx-cancel").click();
  await flush();
  assert.equal($("#tx-recovery").hidden, false);
  $("#tx-discard").click();
  await mic.record(6);
  tool.onDeactivate();
  assert.equal(mic.live(), false);
  await flush();
  assert.equal($("#tx-recovery").hidden, false);
});

// Answers the question on screen. Native dialogs need a browser.
function openDialogs() {
  const asked = [];
  Object.assign(Object.getPrototypeOf(document.createElement("p")), {
    showModal() { this.open = true; asked.push(this); },
    close(answer = "") { this.open = false; this.returnValue = answer; this.dispatchEvent({ type: "close" }); },
  });
  asked.answer = label => {
    const dialog = asked.at(-1), key = dialog.querySelectorAll("button").find(b => b.textContent === label);
    assert.ok(dialog.open && key, `nothing asks with "${label}"`);
    key.click();
  };
  asked.text = () => asked.at(-1)?.open ? asked.at(-1).querySelector(".note").textContent : "";
  return asked;
}

test("Save edits takes the place of Edit text, and Cancel edit asks before it loses a correction", async t => {
  const { $, drop, heard } = openPanel(t, { site: true }), asked = openDialogs();
  await drop(note());
  assert.ok($("#tx-edit").nextElementSibling === $("#tx-again"), "Save edits stays where Edit text was");
  assert.ok($("#tx-again").nextElementSibling === $("#tx-edit-cancel"), "Cancel edit takes the place of Start over");
  const cancels = [() => $("#tx-edit-cancel").click(),
    () => $("#tx-editor").onkeydown({ key: "Escape", preventDefault() {}, stopPropagation() {} })];
  for (const cancel of cancels) {
    $("#tx-edit").click();
    cancel();
    assert.equal(asked.text(), "", "nothing changed, so nothing to ask");
    assert.equal($("#tx-editor").hidden, true);
    $("#tx-edit").click();
    $("#tx-editor").value = "Maple Harbor opens at ten.";
    cancel();
    assert.equal(asked.text(), "Lose your corrections?");
    asked.answer("Keep editing");
    assert.equal($("#tx-editor").value, "Maple Harbor opens at ten.");
    cancel();
    asked.answer("Lose them");
    assert.equal($("#tx-editor").hidden, true);
    assert.equal($("#tx-output").textContent, heard);
  }
});

test("leaving the page asks only while a recording or a correction would be lost", async t => {
  const on = {};
  stub(t, { addEventListener: (type, run) => { on[type] = run; } });
  const { $, mic, drop } = openMic(t, { site: true });
  const asks = () => { let stopped = false; on.beforeunload({ preventDefault() { stopped = true; } }); return stopped; };
  assert.equal(asks(), false, "a fresh page");
  await drop(note());
  assert.equal(asks(), false, "a chosen file can be run again");
  $("#tx-edit").click();
  assert.equal(asks(), false, "an open editor with nothing changed");
  $("#tx-editor").value = "Maple Harbor opens at ten.";
  assert.equal(asks(), true, "a correction being typed");
  $("#tx-edit").click();
  assert.equal(asks(), true, "a saved correction");
  $("#tx-copyBtn").click();
  await flush();
  assert.equal(asks(), false, "copied");
  await mic.record(6);
  assert.equal(asks(), true, "recording");
  $("#tx-cancel").click();
  await flush();
  assert.equal(asks(), true, "a kept recording");
  $("#tx-retry").click();
  await flush();
  assert.equal(asks(), true, "a recording's transcript");
  window.getSelection = () => "Maple Harbor";
  $("#tx-output").dispatchEvent({ type: "copy" });
  assert.equal(asks(), true, "some of the words copied by hand");
  window.getSelection = () => $("#tx-output").textContent;
  $("#tx-output").dispatchEvent({ type: "copy" });
  assert.equal(asks(), false, "every word copied by hand");
});

test("Record asks before it replaces a recording nobody copied or saved", async t => {
  const { $, mic, drop } = openMic(t, { site: true }), asked = openDialogs();
  const record = $("#tx-recBtn"), take = async () => { await mic.record(6); record.click(); await flush(); };
  await drop(note());
  await take();
  assert.equal(asked.length, 0, "a chosen file has its own copy");
  record.click();
  await flush();
  assert.match(asked.text(), /^Record over your last recording\? Copy it/);
  asked.answer("Keep it");
  await flush();
  assert.equal(mic.live(), false);
  // A second file would replace it just the same.
  $("#tx-drop").dispatchEvent({ type: "drop", preventDefault() {}, dataTransfer: { files: [note()] } });
  assert.match(asked.text(), /^Replace the transcript of your last recording\?/);
  asked.answer("Keep it");
  assert.equal($("#tx-meta").children[0].textContent, "Recording");
  record.click();
  asked.answer("Record again");
  await flush();
  assert.equal(mic.live(), true);
  mic.seconds += 6;
  record.click();
  await flush();
  assert.equal(asked.length, 3, "one question for each recording, not one more after Stop");
  $("#tx-copyBtn").click();
  await flush();
  await take();
  assert.equal(asked.length, 3, "copied words are safe");
});

test("Record asks before it replaces a kept recording, which is then gone", async t => {
  const { $, mic } = openMic(t), asked = openDialogs();
  await mic.record(6);
  $("#tx-cancel").click();
  await flush();
  $("#tx-recBtn").click();
  assert.match(asked.text(), /^Record over the recording you kept\?/);
  asked.answer("Record again");
  await flush();
  mic.seconds += 1;
  $("#tx-cancel").click();
  await flush();
  assert.equal($("#tx-recovery").hidden, true);
});

test("Start over clears the result, and asks only when a correction or a recording would be lost", async t => {
  const { $, mic, drop, heard } = openMic(t, { site: true }), asked = openDialogs();
  const again = $("#tx-again"), gone = () => [$("#tx-result").hidden, $("#tx-output").textContent];
  await drop(note());
  again.click();
  assert.equal(asked.length, 0, "a chosen file has its own copy");
  assert.deepEqual(gone(), [true, ""]);
  assert.equal($("#tx-listen").hidden, true);

  await drop(note());
  $("#tx-edit").click();
  $("#tx-editor").value = "Maple Harbor opens at ten.";
  $("#tx-edit").click();
  again.click();
  assert.equal(asked.text(), "Start over and lose this transcript? Copy it or save the TXT first to keep your changes.");
  asked.answer("Keep editing");
  assert.deepEqual(gone(), [false, "Maple Harbor opens at ten."]);
  again.click();
  asked.answer("Start over");
  assert.deepEqual(gone(), [true, ""]);

  const take = async () => { await mic.record(6); $("#tx-recBtn").click(); await flush(); };
  await take();
  assert.equal(asked.length, 2, "nothing is left to lose");
  assert.equal($("#tx-output").textContent, heard);
  again.click();
  assert.match(asked.text(), /^Start over and lose this transcript\?/);
  asked.answer("Keep it");
  assert.equal($("#tx-result").hidden, false);
  $("#tx-copyBtn").click();
  await flush();
  again.click();
  assert.equal(asked.length, 3, "copied words are safe");
  assert.deepEqual(gone(), [true, ""]);
});

test("Start over keeps offering a recording that was cancelled, and a second press on Cancel edit is not Start over", async t => {
  const { $, mic, drop } = openMic(t, { site: true });
  await mic.record(6);
  $("#tx-cancel").click();
  await flush();
  await drop(note());
  $("#tx-edit").click();
  $("#tx-edit-cancel").click();
  $("#tx-again").click();
  assert.equal($("#tx-result").hidden, false);
  mic.seconds += 1;
  $("#tx-again").click();
  assert.equal($("#tx-result").hidden, true);
  assert.equal($("#tx-recovery").hidden, false);
  assert.equal($("#tx-retry").textContent, "Transcribe it");
});

test("a chat keeps its keys above the transcript, with no Start over", async t => {
  const { $, drop } = openPanel(t);
  await drop(note());
  assert.equal($("#tx-again"), null);
  assert.ok($("#tx-edit-cancel").nextElementSibling === $("#tx-edit"));
});

for (const site of [true, false]) test(`the paragraph being spoken lights up while it plays, ${site ? "on the website" : "in a chat"}`, async t => {
  const panel = openPanel(t, { site }), { $, drop } = panel;
  await drop(note());
  // Paragraph times are plain text, so a corrected transcript can hold any of them.
  const words = "[00:00] One.\n\n[00:24] Two.\n\n[01:10] Three.";
  $("#tx-edit").click();
  $("#tx-editor").value = words;
  $("#tx-edit").click();
  assert.equal($("#tx-output").textContent, words);
  const audio = $("#tx-original");
  audio.readyState = 4;
  const lit = () => $("#tx-output").children.filter(p => p.classList.contains("tx-lit")).map(p => p.textContent.trim());
  const at = (time, ended = false) => { Object.assign(audio, { currentTime: time, ended }); audio.dispatchEvent({ type: "timeupdate" }); return lit(); };
  assert.deepEqual(at(0), [], "nothing is spoken yet");
  assert.deepEqual(at(3), ["[00:00] One."]);
  assert.deepEqual(at(24.2), ["[00:24] Two."]);
  assert.deepEqual(at(69.9), ["[00:24] Two."]);
  // Correcting a word in the middle keeps the place.
  $("#tx-edit").click();
  $("#tx-editor").value = words.replace("Two", "Too");
  $("#tx-edit").click();
  assert.deepEqual(lit(), ["[00:24] Too."]);
  assert.deepEqual(at(71), ["[01:10] Three."]);
  assert.deepEqual(at(80, true), [], "the end");
});

for (const site of [true, false]) test(`Retry never runs the last file once another one was refused, ${site ? "on the website" : "in a chat"}`, async t => {
  const panel = openMic(t, { site }), { $, mic, drop, heard } = panel, asked = openDialogs();
  const recovery = $("#tx-recovery"), retry = $("#tx-retry"), error = $("#tx-err");
  const long = new File(["sound"], "long.wav", { type: "audio/wav" });
  Object.defineProperty(long, "size", { value: 501 * 2 ** 20 });
  const refused = [
    [new File([], "empty.wav", { type: "audio/wav" }), /^This file is empty\./],
    [new File(["words"], "draft.txt", { type: "text/plain" }), /^Choose an audio or video file/],
    [long, /^This file is over 500 MB\./],
  ];
  const give = file => $("#tx-drop").dispatchEvent({ type: "drop", preventDefault() {}, dataTransfer: { files: [file] } });
  const fail = async () => { panel.failure = "Model stopped"; await drop(note()); panel.failure = null; assert.equal(recovery.hidden, false); };
  for (const [file, message] of refused) {
    await fail();
    give(file);
    assert.match(error.textContent, message);
    assert.equal(recovery.hidden, true, file.name);
    retry.click();
    await flush();
    assert.match(error.textContent, message);
    assert.equal($("#tx-output").textContent, "", "the first file was run after all");
  }
  // A passing failure can still be tried again.
  await fail();
  retry.click();
  await flush();
  assert.equal($("#tx-output").textContent, heard);
  assert.equal(recovery.hidden, true);

  // A correction stays, and so does a recording that has no other copy.
  $("#tx-edit").click();
  $("#tx-editor").value = "Maple Harbor opens at ten.";
  $("#tx-edit").click();
  $("#tx-recBtn").click();
  asked.answer("Record again");
  await flush();
  mic.seconds += 6;
  $("#tx-cancel").click();
  await flush();
  for (const [file, message] of refused) {
    give(file);
    assert.match(error.textContent, message);
    assert.equal($("#tx-output").textContent, "Maple Harbor opens at ten.");
    assert.deepEqual([recovery.hidden, retry.textContent, $("#tx-discard").hidden], [false, "Transcribe it", false], file.name);
  }
  retry.click();
  asked.answer("Replace transcript");
  await flush();
  assert.equal($("#tx-output").textContent, heard);
  if (site) assert.equal($("#tx-meta").children[0].textContent, "Recording");
});

for (const reason of ["empty", "failed", "cancelled"]) {
  test(`TXT after a replacement (${reason}) belongs to the visible transcript`, async t => {
    const panel = openPanel(t, { site: true });
    const { $, drop, heard } = panel;
    opened("transcribe", "route");
    const rows = [];
    t.after(onDiagnostic(({ event, action, fields }) => rows.push({ event, action, ...fields })));
    let saved;
    setHostSave(async (blob, _name, report, info) => {
      saved = await blob.text();
      report("requested", info);
      report("host_confirmed", { ms: 1 });
      return true;
    });
    t.after(() => setHostSave(undefined));
    await drop(note());
    if (reason === "empty") {
      $("#tx-drop").dispatchEvent({ type: "drop", preventDefault() {}, dataTransfer: { files: [new File([], "empty.mp3")] } });
    } else {
      if (reason === "failed") panel.failure = "Model unavailable";
      const pending = drop(note());
      if (reason === "cancelled") $("#tx-cancel").click();
      await pending;
    }
    $("#tx-txtBtn").click();
    await flush();
    assert.equal(saved, heard + "\n");
    const starts = () => rows.filter(e => e.event === "run_started");
    const [first, replacement] = starts();
    assert.equal(rows.find(e => e.event === "run_finished" && e.run === replacement.run).action, reason === "cancelled" ? "cancelled" : "failed");
    assert.deepEqual(rows.filter(e => e.event === "ttfv").map(e => e.run), [first.run]);
    assert.deepEqual(rows.filter(e => e.event === "export").map(e => [e.run, e.workflow]),
      [[first.run, first.workflow], [first.run, first.workflow]]);
    if (reason === "failed") {
      panel.failure = null;
      $("#tx-retry").click();
      await flush();
      const retry = starts().at(-1);
      assert.equal(retry.retry_of, replacement.run);
      assert.deepEqual(rows.filter(e => e.event === "ttfv").map(e => [e.run, e.input_kind]),
        [[first.run, "drop"], [retry.run, "drop"]]);
    }
    assert.doesNotMatch(JSON.stringify(rows), /Maple Harbor|empty\.mp3|note\.mp3/);
  });
}

test("a kept recording retries its own failure after another file fails", async t => {
  const panel = openMic(t, { site: true });
  const { $, mic, drop } = panel;
  opened("transcribe", "route");
  const rows = [];
  t.after(onDiagnostic(({ event, fields }) => rows.push({ event, ...fields })));
  panel.failure = "Model stopped";
  await mic.record(6);
  $("#tx-recBtn").click();
  await flush();
  mic.seconds += 2;
  await drop(note());
  panel.failure = null;
  $("#tx-retry").click();
  await flush();
  const [recording, file, retry] = rows.filter(e => e.event === "run_started");
  assert.notEqual(recording.run, file.run);
  assert.equal(retry.retry_of, recording.run);
  assert.deepEqual(rows.filter(e => e.event === "ttfv").map(e => [e.run, e.input_kind, e.ttfv_ms]),
    [[retry.run, "mic", 2000]]);
});
