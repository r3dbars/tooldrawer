// The real drawer and the real editor around stand-ins for the video, the
// speech models, the preview and the transcript: unsaved edits are never
// dropped without asking, and finished videos do not pile up in storage.
import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { setHostSave } from "../src/tools/controls.js";
import { DRAWERS } from "../src/tools/drawers.js";
import { MAX_VIDEO_MINUTES } from "../src/tools/limits.js";
import { Element } from "./helpers.mjs";

const NAMES = {
  "media.js": ["openVideo", "speech", "protectScenes", "exportVideo", "clearSaved"],
  "analyze.js": ["analyze"], "player.js": ["createPlayer"], "transcript.js": ["createTranscript"],
};
const fake = globalThis.editVideoFakes = {};
registerHooks({
  resolve(spec, context, next) {
    const names = /\/(edit-video|captions)\.js$/.test(context.parentURL) && NAMES[spec.replace(/^\.\/(edit-video\/)?/, "")];
    if (!names) return next(spec, context);
    return { shortCircuit: true, format: "module", url: "data:text/javascript," + encodeURIComponent(
      names.map(name => `export const ${name} = (...args) => globalThis.editVideoFakes.${name}(...args);`).join("\n")) };
  },
});
const { mountDrawer } = await import("../src/tools/studio.js");
const { editedTimings, finishedFiles, holdVideo } = await import("../src/tools/edit-video.js");
const { runCaptions } = await import("../src/tools/edit-video/captions.js");
const { actionsFor } = await import("../src/ui/craft/actions.js");
const { colorSaveLabel } = await import("../src/tools/local-vision.js");
const { onDiagnostic } = await import("../src/ui/metrics.js");
const { checkReports } = await import("./reports.mjs");

const settle = async () => { for (let i = 0; i < 30; i++) await new Promise(setImmediate); };
const until = async check => { for (let i = 0; i < 200 && !check(); i++) await settle(); assert.ok(check(), String(check)); };
const clip = name => new File([new Uint8Array(4)], name, { type: "video/mp4" });

async function open(t, leftovers = [], id = "edit-video", extra = {}) {
  // Reporting schedules a flush immediately. A real flush can fire in a later
  // test and clear a stale timer handle against that test's mock clock.
  t.mock.timers.enable({ apis: ["setTimeout"] });
  checkReports(t, id);
  const set = (name, value) => {
    const old = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
    t.after(() => old ? Object.defineProperty(globalThis, name, old) : delete globalThis[name]);
  };
  for (const name of ["VideoDecoder", "VideoEncoder", "AudioDecoder", "AudioEncoder"]) set(name, class {});
  const body = new Element("body"), page = new EventTarget(), cleared = [], exports = [];
  set("document", { createElement: tag => new Element(tag), body, activeElement: null, hasFocus: () => false, querySelector: () => null, getElementById: () => null, fonts: { ready: Promise.resolve() } });
  set("navigator", { userAgent: "", platform: "", maxTouchPoints: 0, storage: { getDirectory: async () => ({ getDirectoryHandle: async name => {
    assert.equal(name, "edited-videos");
    return { async* keys() { yield* leftovers; } };
  } }) } });
  set("matchMedia", () => ({ matches: false }));
  set("addEventListener", page.addEventListener.bind(page));
  t.mock.method(URL, "createObjectURL", () => "blob:x");
  t.mock.method(URL, "revokeObjectURL", () => {});
  let range = null;
  Object.assign(fake, {
    openVideo: async () => ({ input: { dispose() {} }, audio: {}, length: 6 }),
    async *speech() { yield new Float32Array(96000); },
    protectScenes: async () => {},
    analyze: async () => ({ pieces: [{ text: "Um,", filler: true, start: 0, end: 1 }, { text: "hello", start: 1, end: 3 }, { text: "there.", start: 3, end: 6 }], held: 0, words: [{ text: "hello", start: 1, end: 3 }] }),
    createPlayer: () => ({ load() {}, cut() {}, seek() {}, pause() {}, speed() {} }),
    createTranscript: (_, __, on) => (fake.on = on, { paint() {}, range: () => range, mark() {}, caret() {}, destroy() {} }),
    exportVideo: async (_, kept, { signal }) => {
      const out = { blob: new Blob(["video"]), mp4: true, scratch: "file-" + (exports.length + 1) };
      exports.push(kept);
      await fake.hold?.(signal);
      return out;
    },
    clearSaved: async name => { cleared.push(name); },
    hold: null,
  });
  const container = new Element("main");
  const drawer = mountDrawer(DRAWERS.find(tool => tool.id === id), {
    container, isStandalone: () => true, isConnected: () => false, onStatus() {}, browserLink: () => new Element("a"),
    ...extra,
  });
  t.after(() => {
    drawer.dispose();
    t.mock.timers.runAll(); // Finish pending reports before the clock is reset.
  });
  const button = (label, root = container) => root.querySelectorAll("button").find(b => (b.attributes["aria-label"] ?? b.textContent) === label);
  const load = async name => {
    const prev = container.querySelector(".ev");
    drawer.acceptFiles([clip(name)]);
    await until(() => {
      const next = container.querySelector(".ev");
      return next && next !== prev && !container.querySelector(".output").inert;
    });
  };
  return {
    drawer, container, button, load, cleared, exports, set,
    name: () => container.querySelector(".filename").textContent,
    dialog: () => body.querySelector("dialog"),
    answer: label => button(label, body.querySelector("dialog")).click(),
    save: async () => { button("Save video").click(); await until(() => !container.querySelector(".output").inert); await settle(); },
    leaving: () => { const event = new Event("beforeunload", { cancelable: true }); page.dispatchEvent(event); return event.defaultPrevented; },
    async pass(ms) { t.mock.timers.tick(ms); await settle(); },
  };
}

test("Start over asks once about unsaved edits, and keeping them keeps Undo", async t => {
  const { button, load, dialog, answer, container, leaving } = await open(t);
  await load("one.mp4");
  assert.equal(leaving(), false);
  button("Remove fillers").click();
  assert.equal(leaving(), true);
  const editor = container.querySelector(".ev");
  button("Start over").click();
  assert.match(dialog().textContent, /^Start over and lose your edits\? Save first to keep them\./);
  assert.equal(dialog().querySelector("button").textContent, "Keep editing", "the safe answer comes first");
  assert.match(dialog().querySelector("button").className, /\bprimary\b/, "the safe answer is the main key");
  button("Start over").click();
  assert.equal(globalThis.document.body.querySelectorAll("dialog").length, 1);
  answer("Keep editing");
  assert.equal(dialog(), null);
  assert.equal(container.querySelector(".ev"), editor);
  assert.equal(button("Undo").disabled, false);
  button("Start over").click();
  dialog().close(); // Escape, or a tool switch.
  assert.equal(container.querySelector(".ev"), editor);
  button("Start over").click();
  answer("Discard edits");
  assert.equal(container.querySelector(".ev"), null);
  assert.equal(dialog(), null);
  assert.equal(leaving(), false, "one answer is enough");
});

test("another video asks too, then opens without a second question", async t => {
  const { button, load, dialog, answer, drawer, name, container } = await open(t);
  await load("one.mp4");
  button("Remove fillers").click();
  drawer.acceptFiles([clip("two.mp4")], { via: "drop" });
  assert.match(dialog().textContent, /^Open another video and lose your edits\?/);
  assert.equal(name(), "one.mp4");
  answer("Keep editing");
  assert.equal(name(), "one.mp4");
  assert.ok(container.querySelector(".ev"));
  const firstEditor = container.querySelector(".ev");
  drawer.acceptFiles([clip("two.mp4")], { via: "drop" });
  answer("Discard edits");
  assert.equal(name(), "two.mp4");
  assert.equal(dialog(), null);
  await until(() => {
    const next = container.querySelector(".ev");
    return next && next !== firstEditor && !container.querySelector(".output").inert;
  });
  assert.equal(name(), "two.mp4");
});

test("a failed replacement after Discard edits keeps the previous video, unsaved edits and exportability", async t => {
  const { button, load, dialog, answer, drawer, name, container, leaving, save, exports } = await open(t);
  await load("one.mp4");
  button("Remove fillers").click();
  const originalEditor = container.querySelector(".ev");
  assert.equal(leaving(), true);

  const goodOpen = fake.openVideo;
  fake.openVideo = async () => {
    throw Object.assign(new Error("This file could not be opened."), { plain: true, code: "unsupported_format" });
  };
  drawer.acceptFiles([clip("broken.mp4")], { via: "drop" });
  assert.match(dialog().textContent, /^Open another video and lose your edits\?/);
  answer("Discard edits");
  assert.equal(name(), "broken.mp4");
  await until(() => !container.querySelector(".output").inert);
  await settle();

  assert.equal(name(), "one.mp4", "filename restores to the surviving video");
  assert.equal(container.querySelector(".ev"), originalEditor, "previous editor DOM stays mounted");
  assert.match(container.querySelector(".readout").querySelector(".note").textContent, /previous result.*broken\.mp4 is damaged/);
  assert.equal(button("Undo").disabled, false, "unsaved edit history survives");
  assert.equal(leaving(), true, "beforeunload guard still protects surviving edits");

  // Surviving edits can still be exported cleanly.
  await save();
  assert.equal(exports.length, 1);
  assert.equal(leaving(), false, "after saving surviving edits, beforeunload clears");

  // A valid replacement afterwards succeeds and replaces the editor cleanly.
  fake.openVideo = goodOpen;
  drawer.acceptFiles([clip("two.mp4")], { via: "drop" });
  await until(() => container.querySelector(".ev") !== originalEditor && !container.querySelector(".output").inert);
  assert.equal(name(), "two.mp4");
  assert.equal(container.querySelector(".readout").querySelector(".note").textContent, "");
});

test("retrying a transient replacement failure still guards surviving unsaved edits and ignores external confirmed flags", async t => {
  const { button, load, dialog, answer, drawer, name, container, leaving } = await open(t);
  await load("one.mp4");
  button("Remove fillers").click();
  const originalEditor = container.querySelector(".ev");
  assert.equal(leaving(), true);

  const goodOpen = fake.openVideo;
  let attempts = 0;
  fake.openVideo = async () => {
    attempts++;
    throw new Error("Worker crashed");
  };
  // External callers cannot bypass the unsaved-edits guard with confirmed: true.
  drawer.acceptFiles([clip("flaky.mp4")], { via: "drop", confirmed: true });
  assert.match(dialog().textContent, /^Open another video and lose your edits\?/);
  assert.equal(attempts, 0);
  answer("Discard edits");
  await until(() => !container.querySelector(".output").inert);
  await settle();

  assert.equal(attempts, 1);
  assert.equal(name(), "one.mp4");
  assert.equal(container.querySelector(".ev"), originalEditor);
  assert.equal(leaving(), true);
  assert.equal(button("Transcribe again").hidden, false);

  // Clicking Retry asks again because one.mp4's unsaved edits survived.
  button("Transcribe again").click();
  assert.match(dialog().textContent, /^Open another video and lose your edits\?/);
  answer("Keep editing");
  assert.equal(attempts, 1, "Keep editing cancels the retry");
  assert.equal(container.querySelector(".ev"), originalEditor);
  assert.equal(leaving(), true);

  // Confirming Retry once the failure clears commits flaky.mp4 cleanly.
  fake.openVideo = goodOpen;
  button("Transcribe again").click();
  answer("Discard edits");
  await until(() => container.querySelector(".ev") !== originalEditor && !container.querySelector(".output").inert);
  assert.equal(name(), "flaky.mp4");
  assert.equal(leaving(), false);
});

test("nothing is asked when no edit would be lost", async t => {
  const { button, load, dialog, save, container } = await open(t);
  await load("one.mp4");
  button("Start over").click();
  assert.equal(container.querySelector(".ev"), null, "no edits yet");
  await load("one.mp4");
  button("Remove fillers").click();
  button("Undo").click();
  button("Start over").click();
  assert.equal(container.querySelector(".ev"), null, "everything was undone");
  await load("one.mp4");
  button("Remove fillers").click();
  await save();
  button("Start over").click();
  assert.equal(container.querySelector(".ev"), null, "already saved");
  assert.equal(dialog(), null);
});

test("a replaced video is deleted once its download has had time to read it", async t => {
  const { button, load, save, cleared, exports, pass } = await open(t);
  await load("one.mp4");
  button("Remove fillers").click();
  await save();
  await save();
  assert.equal(exports.length, 1, "the same cut saves again without a new export");
  fake.on.onCut(1, 1);
  await save();
  assert.equal(exports.length, 2);
  await pass(59000);
  assert.deepEqual(cleared, []);
  await pass(2000);
  assert.deepEqual(cleared, ["file-1"], "the current one stays");
  button("Start over").click();
  await settle();
  assert.deepEqual(cleared, ["file-1", "file-2"]);
});

test("a video finished as the person cancels or leaves is deleted at once and never offered", async t => {
  const { button, load, cleared, exports, drawer, leaving } = await open(t);
  const offer = t.mock.fn(async () => true);
  setHostSave(offer);
  t.after(() => setHostSave(undefined));
  await load("one.mp4");
  button("Remove fillers").click();
  let finish;
  fake.hold = () => new Promise(done => { finish = done; });
  button("Save video").click();
  await until(() => finish);
  button("Cancel").click();
  finish();
  await settle();
  assert.deepEqual(cleared, ["file-1"]);
  assert.equal(leaving(), true, "cancelling keeps the cuts unsaved");
  assert.equal(offer.mock.callCount(), 0);
  finish = null;
  button("Save video").click();
  await until(() => finish);
  drawer.dispose();
  finish();
  await settle();
  assert.deepEqual(cleared, ["file-1", "file-2"]);
  assert.equal(exports.length, 2);
  assert.equal(offer.mock.callCount(), 0);
  assert.equal(leaving(), false, "disposal removed the guard");
});

test("a failed or refused save still waits, since the file may be on its way out", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const cleared = [], files = finishedFiles(async name => { cleared.push(name); });
  const big = { scratch: "big", blob: { size: 1e9 } };
  let settleSave;
  files.reading(big, new Promise((_, no) => { settleSave = no; }));
  const dropped = files.drop(big);
  files.drop({ scratch: null, blob: { size: 1 } });
  files.drop(null);
  t.mock.timers.tick(1e6);
  await settle();
  assert.deepEqual(cleared, [], "the save dialog is still open");
  settleSave(new Error("refused"));
  await settle();
  t.mock.timers.tick(200000);
  await settle();
  assert.deepEqual(cleared, [], "a gigabyte gets longer than a minute");
  t.mock.timers.tick(59999);
  await settle();
  assert.deepEqual(cleared, [], "the full grace period starts after refusal");
  t.mock.timers.tick(1);
  await settle();
  assert.deepEqual(cleared, ["big"]);
  await dropped;
});

test("two readers of the same file both finish before it is deleted", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const cleared = [], files = finishedFiles(async name => { cleared.push(name); });
  const out = { scratch: "shared", blob: { size: 0 } };
  let settleSave;
  files.reading(out, new Promise(done => { settleSave = done; }));
  files.reading(out, Promise.resolve());
  const dropped = files.drop(out);
  await settle();
  t.mock.timers.tick(1e6);
  await settle();
  assert.deepEqual(cleared, [], "a later handoff does not drop the save's wait");
  settleSave();
  await settle();
  t.mock.timers.tick(59999);
  await settle();
  assert.deepEqual(cleared, []);
  t.mock.timers.tick(1);
  await settle();
  assert.deepEqual(cleared, ["shared"]);
  await dropped;
});

test("a refused save keeps edits guarded until a retry confirms the same video", async t => {
  const { button, load, save, exports, leaving, cleared, pass, drawer, container } = await open(t);
  const replies = [];
  setHostSave((blob, name) => {
    const { promise, resolve } = Promise.withResolvers();
    replies.push({ blob, name, resolve });
    return promise;
  });
  t.after(() => setHostSave(undefined));
  await load("one.mp4");
  button("Remove fillers").click();
  await save();
  assert.equal(replies.length, 1);
  assert.equal(leaving(), true);
  replies[0].resolve(false);
  await settle();
  assert.match(container.querySelector(".ev-note").textContent, /Check Downloads before trying again/);
  assert.equal(leaving(), true);
  assert.equal(button("Undo").disabled, false);

  await save();
  assert.equal(exports.length, 1);
  assert.equal(replies.length, 2);
  assert.equal(replies[1].name, "one-edited.mp4");
  assert.equal(replies[1].blob, replies[0].blob);
  await pass(120000);
  assert.equal(leaving(), true, "still waiting for confirmation");
  replies[1].resolve(true);
  await settle();
  assert.equal(leaving(), false);
  drawer.dispose();
  await pass(59000);
  assert.deepEqual(cleared, [], "the retry gets its own read time");
  await pass(2000);
  assert.deepEqual(cleared, ["file-1"]);
});

test("opening the tool clears what an earlier visit left, once, after its download can finish", async t => {
  const { drawer, cleared, pass } = await open(t, ["from-a-crashed-tab"]);
  drawer.onActivate();
  await pass(59000);
  assert.deepEqual(cleared, []);
  await pass(1000);
  await until(() => cleared.length);
  drawer.onActivate();
  await pass(120000);
  assert.deepEqual(cleared, [undefined], "no name: only files no open tab holds");
});

test("the hint says the start and end stay, only when there is something there", async t => {
  const { load, container } = await open(t);
  const line = /Only pauses between words are shortened\./, hint = () => container.querySelector(".ev-hint").textContent;
  await load("one.mp4");
  assert.doesNotMatch(hint(), line);
  fake.openVideo = async () => ({ input: { dispose() {} }, audio: {}, length: 12 });
  for (const [start, end] of [[4, 11.8], [0.2, 8]]) {
    fake.analyze = async () => ({ pieces: [{ text: "hello", start, end: 6 }, { text: "there.", start: 6.2, end }], held: 0 });
    await load("two.mp4");
    assert.match(hint(), line);
  }
});

test("the two halves of Clean up video show only when there are both to clean up", async t => {
  const { load, container } = await open(t);
  const shown = () => [...container.querySelector(".ev-helpers").children].filter(node => !node.hidden).map(node => node.textContent);
  const um = { text: "Um,", filler: true, start: 0, end: 1 }, words = [{ text: "hello", start: 1, end: 2 }, { text: "there.", start: 4, end: 6 }],
    gap = { text: "", pause: true, start: 2, end: 4 };
  for (const [pieces, keys] of [
    [[um, words[0], gap, words[1]], ["Clean up video", "Remove fillers", "Shorten pauses"]],
    [[um, ...words], ["Clean up video"]],
    [[words[0], gap, words[1]], ["Clean up video"]],
    [words, []],
  ]) {
    fake.analyze = async () => ({ pieces: structuredClone(pieces), held: 0 });
    await load("one.mp4");
    assert.deepEqual(shown(), keys);
  }
});

test("opening the tool with nothing left behind loads no editor", async t => {
  const { drawer, cleared, pass } = await open(t);
  drawer.onActivate();
  await pass(60000);
  assert.deepEqual(cleared, []);
});

test("every step says the length before and after it, even when both are 0:18", async t => {
  const { button, load, container } = await open(t);
  // Two ums of 0.35 s in an 18.95 s video, with a pause to shorten.
  fake.openVideo = async () => ({ input: { dispose() {} }, audio: {}, length: 18.95 });
  fake.analyze = async () => ({ held: 0, pieces: [
    { text: "Um,", filler: true, start: 1, end: 1.35 }, { text: "hello", start: 2, end: 3 }, { text: "", pause: true, start: 3.2, end: 5.2 },
    { text: "uh", filler: true, start: 8, end: 8.35 }, { text: "there.", start: 9, end: 10 }] });
  await load("one.mp4");
  const note = () => container.querySelector(".ev-note").textContent;
  button("Remove fillers").click();
  assert.equal(note(), "Removed 2 fillers. Now 0:18.2 (was 0:18.9).");
  button("Shorten pauses").click();
  assert.equal(note(), "Shortened 1 pause. Now 0:16.2 (was 0:18.2).", "compared with the step before");
  button("Undo").click();
  assert.equal(note(), "Undone. Now 0:18.2 (was 0:16.2).");
  button("Undo").click();
  assert.equal(note(), "Undone. Now 0:18.9 (was 0:18.2).");
  button("Redo").click();
  assert.equal(note(), "Redone. Now 0:18.2 (was 0:18.9).");
});

test("the command menu offers a tool's Save buttons only while they can be pressed", t => {
  const old = globalThis.getComputedStyle;
  globalThis.getComputedStyle = () => ({ visibility: "visible" });
  t.after(() => { globalThis.getComputedStyle = old; });
  const key = (label, disabled = false) => ({ tagName: "BUTTON", id: "", textContent: label, disabled, getAttribute: () => null, closest: () => null, getClientRects: () => [1] });
  const menu = (...keys) => actionsFor({ closest: query => query === "main" ? {} : null, contains: () => true, querySelector: () => null,
    querySelectorAll: query => query.includes(".td-keys") ? keys : [] }).map(({ name }) => name);
  assert.deepEqual(menu(key("Save video"), key("Delete"), key("Remove fillers")), ["Save video"]);
  assert.deepEqual(menu(key("Save video", true)), []);
  for (const color of ["white", "dark"]) assert.deepEqual(menu(key(colorSaveLabel(color))), [colorSaveLabel(color)]);
});

let later = 0;
for (const id of ["edit-video", "add-captions"]) test(id + " reports a video it cannot take or save once, at that stage", async t => {
  const { drawer, container, button, set } = await open(t, [], id);
  set("window", {});
  // The same error again within two seconds is not reported.
  const now = performance.now.bind(performance);
  t.mock.method(performance, "now", () => now() + later);
  const reports = [];
  t.after(onDiagnostic(({ event, action, fields }) => { if (event === "error") reports.push([fields.tool, action, fields.err_code, fields.err_site]); }));
  const { openVideo } = fake, broken = "This file could not be opened.";
  const refusals = [
    ["unsupported_format", "one.mp4 is damaged or not really a video. Try another copy.", async () => { throw Object.assign(new Error(broken), { plain: true, code: "unsupported_format" }); }],
    ["too_large", `This video is over ${MAX_VIDEO_MINUTES} minutes. Trim it, or choose a shorter one.`, async () => ({ ...await openVideo(), length: MAX_VIDEO_MINUTES * 60 + 1 })],
  ];
  // Add Captions also takes a video together with its timed words.
  for (const words of id === "add-captions" ? [[], [new File(["[]"], "words.json")]] : [[]]) for (const [code, message, opens] of refusals) {
    fake.openVideo = opens;
    later += 5000;
    drawer.acceptFiles([clip("one.mp4"), ...words]);
    await until(() => reports.length);
    await settle();
    assert.equal(container.querySelector(".note").textContent, words.length && code === "unsupported_format" ? "Could not open this video. Choose an MP4, MOV or WebM file." : message);
    assert.deepEqual(reports.splice(0), [[id, "input_decode", code, "video_read"]]);
  }

  Object.assign(fake, { openVideo, exportVideo: async () => { throw new Error("odd"); } });
  drawer.acceptFiles([clip("two.mp4")]);
  await until(() => button("Save video") && !container.querySelector(".output").inert);
  button("Remove fillers")?.click();
  button("Save video").click();
  await until(() => reports.length);
  await settle();
  assert.deepEqual(reports, [[id, "export", "encode_failed", "video_save"]]);
});

// Keep the real caption painter. The fake encoder records the face used on
// either side of its async work so we can read it back from the offered file.
async function captionSaves(t, accept = () => true) {
  const panel = await open(t, [], "add-captions");
  const ready = Promise.withResolvers(), saved = [];
  let loaded = false;
  document.fonts = { ready: ready.promise, check: font => !font.includes("InterLocal") || loaded };
  function finishFonts(interLoaded) {
    loaded = interLoaded;
    ready.resolve();
    return ready.promise;
  }
  const { exportVideo } = fake;
  fake.exportVideo = async (file, kept, options) => {
    const frames = [];
    const context = {
      canvas: { width: 320, height: 180 },
      save() {}, restore() {}, translate() {}, scale() {}, rotate() {}, strokeText() {},
      measureText: () => ({ width: 48 }),
      fillText() {
        const faces = this.font.match(/InterLocal|system-ui|Georgia/g);
        frames.push(faces.find(face => face !== "InterLocal" || loaded));
      },
    };
    options.overlay(context, 0.2);
    const result = await exportVideo(file, kept, options);
    options.overlay(context, 0.4);
    return { ...result, blob: new Blob([frames.join("/")]) };
  };
  setHostSave(async blob => { saved.push(await blob.text()); return accept(); });
  t.after(() => setHostSave(undefined));
  const words = new File(['[{"text":"Kite","start":0,"end":1}]'], "words.json");
  panel.drawer.acceptFiles([clip("kite.mp4"), words]);
  await until(() => panel.button("Save video") && !panel.container.querySelector(".output").inert);
  return { ...panel, saved, finishFonts };
}

test("a failed repaint and export cannot revive the previous style", async t => {
  const clearRect = t.mock.fn();
  const g = Object.create(new Element("canvas").getContext(), {
    clearRect: { value: clearRect },
  });
  t.mock.method(Element.prototype, "getContext", () => g);
  const { button, save, saved, finishFonts, leaving } = await captionSaves(t);
  await save();
  await finishFonts(true);
  clearRect.mock.mockImplementationOnce(() => { throw Error("repaint"); });
  assert.throws(() => button("Editorial").click(), /repaint/);
  fake.hold = () => { throw Error("encode"); };
  await save();
  assert.deepEqual(saved, ["system-ui/system-ui"]);
  assert.equal(leaving(), true);
  fake.hold = null;
  await save();
  assert.deepEqual(saved, ["system-ui/system-ui", "Georgia/Georgia"]);
});

test("Save video replaces cached fallback captions when the font arrives", async t => {
  const { save, saved, exports, finishFonts, leaving, pass, cleared } = await captionSaves(t);
  await save();
  await save();
  assert.equal(exports.length, 1, "the fallback can be saved again while waiting");
  await finishFonts(true);
  assert.equal(leaving(), false, "loading a font is not an edit");
  await save();
  await save();
  assert.deepEqual(saved, ["system-ui/system-ui", "system-ui/system-ui", "InterLocal/InterLocal", "InterLocal/InterLocal"]);
  assert.equal(exports.length, 2);
  assert.deepEqual(cleared, []);
  await pass(61000);
  assert.deepEqual(cleared, ["file-1"], "retire the old file after its readers finish");
});

test("a font arriving during export takes effect on retry, never halfway through a video", async t => {
  let accepted = false;
  const { button, save, saved, finishFonts, leaving } = await captionSaves(t, () => accepted);
  button("Mint").click();
  fake.hold = () => finishFonts(true);
  await save();
  assert.deepEqual(saved, ["system-ui/system-ui"]);
  assert.equal(leaving(), true);
  accepted = true;
  await save();
  assert.deepEqual(saved, ["system-ui/system-ui", "InterLocal/InterLocal"]);
  assert.equal(leaving(), false);
});

test("a failed font load keeps the fallback video reusable", async t => {
  const { save, saved, exports, finishFonts } = await captionSaves(t);
  await save();
  await finishFonts(false);
  await save();
  assert.deepEqual(saved, ["system-ui/system-ui", "system-ui/system-ui"]);
  assert.equal(exports.length, 1);
});

test("the Editorial style keeps its cached video when Inter loads", async t => {
  const { button, save, saved, exports, finishFonts } = await captionSaves(t);
  button("Editorial").click();
  await save();
  await finishFonts(true);
  await save();
  assert.deepEqual(saved, ["Georgia/Georgia", "Georgia/Georgia"]);
  assert.equal(exports.length, 1);
});

test("the next tools stay off when this panel cannot open another", async t => {
  const { load, container } = await open(t);
  await load("one.mp4");
  assert.equal(container.querySelector(".tx-next"), null);
});

test("an unchanged video opens Add captions on the original file, without exporting", async t => {
  const opened = [];
  const { button, load, exports, container } = await open(t, [], "edit-video", {
    openLocal: (id, file) => opened.push({ id, file }),
  });
  await load("one.mp4");
  const row = container.querySelector(".tx-next");
  assert.ok(row);
  assert.deepEqual(row.children.map(node => node.textContent), ["Add captions", "Reframe"]);
  button("Add captions").click();
  await until(() => opened.length);
  button("Reframe").click();
  await until(() => opened.length === 2);
  assert.equal(exports.length, 0);
  assert.equal(opened[0].id, "add-captions");
  assert.equal(opened[0].file.name, "one.mp4");
  assert.equal(opened[0].file.type, "video/mp4");
  assert.equal(opened[1].id, "reframe-video");
  assert.equal(opened[1].file, opened[0].file);
  const original = opened[0].file;
  assert.deepEqual(editedTimings(original).map(({ text, start, end }) => [text, start, end]),
    [["Um,", 0, 1], ["hello", 1, 3], ["there.", 3, 6]]);
  assert.equal(editedTimings(new File([original], original.name, { type: original.type })), undefined);
});

test("a delayed captions panel cannot take an old video after the last word is cut", async t => {
  const pending = [], received = [];
  const { button, load } = await open(t, [], "edit-video", {
    openLocal(id, file, current) {
      pending.push(() => { if (!current || current()) received.push(file); });
    },
  });
  await load("one.mp4");
  await button("Add captions").onclick();
  fake.on.onCut(0, 2);
  assert.equal(button("Add captions").disabled, true);
  pending.shift()();
  assert.deepEqual(received, []);
  button("Undo").click();
  await button("Add captions").onclick();
  pending.shift()();
  assert.equal(received.length, 1);
  assert.deepEqual(await received[0].bytes(), await clip("one.mp4").bytes());
});

test("a cut video is exported once for Add captions, without a download, and empty edits cannot go next", async t => {
  const opened = [];
  const { button, load, exports } = await open(t, [], "edit-video", {
    openLocal: (id, file) => opened.push({ id, file }),
  });
  setHostSave(async () => true);
  t.after(() => setHostSave(undefined));
  await load("one.mp4");
  button("Remove fillers").click();
  button("Reframe").click();
  await until(() => opened.length);
  assert.equal(exports.length, 1);
  assert.equal(opened[0].id, "reframe-video");
  assert.equal(opened[0].file.name, "one-edited.mp4");
  assert.equal(opened[0].file.type, "video/mp4");
  assert.equal(opened[0].file.size, 5);
  button("Add captions").click();
  await until(() => opened.length === 2);
  assert.equal(exports.length, 1, "the same cut is not exported again");
  assert.equal(opened[1].id, "add-captions");
  assert.equal(opened[1].file.name, "one-edited.mp4");
  assert.equal(editedTimings(opened[0].file), undefined);
  assert.deepEqual(editedTimings(opened[1].file).map(({ text, start, end }) => [text, start, end]),
    [["hello", 0, 2], ["there.", 2, 5]]);

  fake.on.onCut(0, 2);
  await settle();
  assert.equal(button("Save video").disabled, true);
  assert.equal(button("Add captions").disabled, true);
  button("Add captions").click();
  await settle();
  assert.equal(opened.length, 2);
});

test("the caption reader keeps an edit alive after its source closes and releases it on cancellation", async t => {
  let file;
  const { button, load, drawer, pass, cleared } = await open(t, [], "edit-video", {
    openLocal: (_, result) => { file = result; },
  });
  await load("one.mp4");
  button("Remove fillers").click();
  button("Add captions").click();
  await until(() => file);
  const opening = Promise.withResolvers(), controller = new AbortController(), cleanup = [];
  fake.openVideo = () => opening.promise;
  const pending = runCaptions({ status() {}, signal: controller.signal, cleanup: f => cleanup.push(f) }, [file]);
  drawer.dispose();
  await pass(120000);
  assert.deepEqual(cleared, [], "the other tool is still reading this file");
  controller.abort();
  for (const release of cleanup) release();
  opening.resolve({ input: { dispose() {} }, length: 5 });
  await assert.rejects(pending, { name: "AbortError" });
  await settle();
  assert.deepEqual(cleared, ["file-1"]);
});

test("an unopened transfer does not keep a private file forever", async t => {
  let file;
  const { button, load, drawer, pass, cleared } = await open(t, [], "edit-video", {
    openLocal: (_, result) => { file = result; },
  });
  await load("one.mp4");
  button("Remove fillers").click();
  button("Add captions").click();
  await until(() => file);
  drawer.dispose();
  await pass(59000);
  assert.deepEqual(cleared, []);
  await pass(2000);
  assert.deepEqual(cleared, ["file-1"]);
});

test("a late reader and a second destination each keep the same export until done", async t => {
  let first, second;
  const { button, load, drawer, pass, cleared } = await open(t, [], "edit-video", {
    openLocal: (id, file) => { if (id === "reframe-video") first = file; else second = file; },
  });
  await load("one.mp4");
  button("Remove fillers").click();
  button("Reframe").click();
  await until(() => first);
  button("Add captions").click();
  await until(() => second);
  drawer.dispose();
  await pass(30000);
  const release = [];
  for (const file of [first, second]) holdVideo({ cleanup: f => release.push(f) }, file);
  assert.equal(release.length, 2);
  await pass(60000);
  assert.deepEqual(cleared, [], "both readers started after the original editor closed");
  release[1]();
  await settle();
  assert.deepEqual(cleared, [], "the first tool still needs the file");
  release[0]();
  await settle();
  assert.deepEqual(cleared, ["file-1"]);
});

test("an incomplete word clock falls back to analyzing the transferred file", async t => {
  let transferred;
  const { button, load } = await open(t, [], "edit-video", {
    openLocal: (id, file) => { transferred = file; },
  });
  fake.analyze = async () => ({ pieces: [
    { text: "Hi", start: 0.5, end: 0.5 }, { text: "there.", start: 2, end: 3 },
  ] });
  await load("one.mp4");
  button("Add captions").click();
  await until(() => transferred);
  assert.equal(editedTimings(transferred), undefined);
  const analyzing = new Error("Fresh analysis started");
  fake.analyze = async (_pcm, _post, _signal, options) => {
    assert.equal(options.wordsOnly, true);
    throw analyzing;
  };
  const ctx = { status() {}, signal: new AbortController().signal };
  await assert.rejects(runCaptions(ctx, [transferred]), error => error === analyzing);
});

test("Save and the next tool share one export", async t => {
  const opened = [];
  const { button, load, exports, container } = await open(t, [], "edit-video", {
    openLocal: (id, file) => opened.push({ id, file }),
  });
  setHostSave(async () => true);
  t.after(() => setHostSave(undefined));
  await load("one.mp4");
  button("Remove fillers").click();
  let finish;
  fake.hold = () => new Promise(done => { finish = done; });
  button("Save video").click();
  await until(() => finish);
  button("Add captions").click();
  finish();
  await until(() => opened.length);
  await until(() => !container.querySelector(".output").inert);
  await settle();
  assert.equal(exports.length, 1, "one export for save and handoff");
  assert.equal(opened[0].id, "add-captions");
  assert.equal(opened[0].file.name, "one-edited.mp4");
});

test("cancelling the export leaves the next tool unopened", async t => {
  const opened = [];
  const { button, load, container } = await open(t, [], "edit-video", {
    openLocal: (id, file) => opened.push({ id, file }),
  });
  await load("one.mp4");
  button("Remove fillers").click();
  let finish;
  fake.hold = () => new Promise(done => { finish = done; });
  button("Add captions").click();
  await until(() => finish);
  button("Cancel").click();
  finish();
  await settle();
  await until(() => !container.querySelector(".output").inert);
  assert.deepEqual(opened, []);
});

test("a cancelled handoff can be retried before the first export finishes", async t => {
  const opened = [], attempts = [];
  const { button, load, cleared } = await open(t, [], "edit-video", {
    openLocal: id => opened.push(id),
  });
  await load("one.mp4");
  button("Remove fillers").click();
  fake.hold = () => new Promise(done => attempts.push(done));
  button("Add captions").click();
  await until(() => attempts.length === 1);
  button("Cancel").click();
  assert.equal(button("Reframe").disabled, false);
  button("Reframe").click();
  await until(() => attempts.length === 2);
  attempts[0]();
  await settle();
  assert.deepEqual(cleared, ["file-1"]);
  assert.deepEqual(opened, []);
  assert.equal(button("Add captions").disabled, true, "the old export cannot unlock the current one");
  attempts[1]();
  await until(() => opened.length > 0);
  assert.deepEqual(opened, ["reframe-video"]);
});

test("a late host reply after a cancelled replacement leaves the video edits protected", async t => {
  const { button, load, leaving, drawer, answer, name } = await open(t);
  const reply = Promise.withResolvers();
  const offer = t.mock.fn(() => reply.promise);
  setHostSave(offer);
  t.after(() => setHostSave(undefined));
  await load("one.mp4");
  button("Remove fillers").click();
  button("Save video").click();
  await until(() => offer.mock.callCount());
  drawer.acceptFiles([clip("two.mp4")], { via: "drop" });
  answer("Discard edits");
  button("Cancel").click();
  assert.equal(name(), "one.mp4");
  reply.resolve(true);
  await settle();
  assert.equal(leaving(), true);
});
