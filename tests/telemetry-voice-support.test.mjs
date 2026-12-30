import test from "node:test";
import assert from "node:assert/strict";
import { diagnosticLog } from "../src/ui/metrics.js";
import { deviceSpeech, localPreview, synthesisError } from "../src/tools/device-speech.js";
import { voiceFrame } from "../src/tools/voice-frame.js";
import { createEngine } from "../src/tools/engine.js";
import { SpeechQueue } from "../src/tools/voice-stream.mjs";
import { recordedSpeech } from "../src/tools/voice-samples.js";
import { errorFields } from "../src/telemetry/vocab.js";

const SECRET = "Marigold Pemberton wrote this private draft";
const errorsSince = n => diagnosticLog().slice(n).filter(e => e.event === "error");
const mark = () => diagnosticLog().length;

function swap(t, name, value) {
  const had = Object.prototype.hasOwnProperty.call(globalThis, name), before = globalThis[name];
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  t.after(() => {
    if (had) Object.defineProperty(globalThis, name, { value: before, configurable: true, writable: true });
    else delete globalThis[name];
  });
}

test("speech synthesis error enum maps to a bounded code with a fixed message", () => {
  const cases = {
    "audio-busy": "busy", "not-allowed": "autoplay_blocked", "network": "fetch_failed",
    "synthesis-failed": "inference_failed", "text-too-long": "too_large", "interrupted": "cancelled",
  };
  for (const [kind, code] of Object.entries(cases)) {
    const f = errorFields(synthesisError({ error: kind }), { detail: true });
    assert.equal(f.err_code, code);
    assert.equal(f.err_name, "Error");
    assert.equal(f.err_msg, "Speech synthesis failed: " + kind);
  }
  // Anything outside the enum never reaches the message.
  const odd = errorFields(synthesisError({ error: SECRET }), { detail: true });
  assert.deepEqual(odd, { err_name: "Error", err_code: "unknown", err_msg: "Speech synthesis failed: other" });
});

test("a voice handoff uses the latest audit mark for the original draft and its refused link", async t => {
  let draft = "The ferry is here.";
  const panel = {
    ".preview": {}, ".instructions": {},
    ".browser": { replaceChildren(node) { this.child = node; }, before(node) { this.copy = node; } },
    querySelector(key) { return this[key]; },
  };
  let player;
  t.after(() => player?.dispose());
  swap(t, "window", new EventTarget());
  swap(t, "document", { createElement: () => ({ classList: { add() {} }, dataset: {} }) });
  let query = "", opened;
  player = deviceSpeech(panel, {
    draft: () => draft, chatDraft: () => draft, narrator: () => ({ id: "am_michael", name: "Michael" }),
    browserLink: () => new URL("https://tooldrawer.app/voice" + query),
    voiceLinkOpener: () => async url => {
      opened = url;
      query = "?td_probe=audit&td_qa_run=second1234";
      return { isError: true };
    },
  });
  player.reset();
  query = "?td_probe=audit&td_qa_run=first12345";
  await panel[".browser"].child.onclick();
  assert.equal(opened, "https://tooldrawer.app/voice?voice=am_michael&td_probe=audit&td_qa_run=first12345#text=The+ferry+is+here.");
  assert.equal(panel[".browser"].child.href, "https://tooldrawer.app/voice?voice=am_michael&td_probe=audit&td_qa_run=second1234");

  // The draft fits until the marker arrives. Do not open an empty player.
  opened = query = "";
  draft = "?".repeat(662);
  player.reset();
  assert.equal(panel[".browser"].child.textContent, "Open with draft in browser");
  query = "?td_probe=audit&td_qa_run=first12345";
  await panel[".browser"].child.onclick();
  assert.equal(opened, "");
  const copy = panel[".browser"].copy;
  assert.equal(copy.textContent, "Copy text");
  let refuse;
  swap(t, "navigator", { clipboard: { writeText: () => new Promise((_, reject) => { refuse = reject; }) } });
  const copying = copy.onclick();
  panel.hidden = true;
  refuse(new Error("Blocked"));
  await copying;
  assert.equal(copy.textContent, "Copy text");
  assert.equal(panel[".browser"].child.href, "https://tooldrawer.app/voice?voice=am_michael&td_probe=audit&td_qa_run=first12345");
});

function devicePreview(t) {
  const synth = {
    getVoices: () => [{ name: "Local", lang: "en-US", localService: true, default: true }],
    cancel() {}, speak(say) { this.last = say; },
    addEventListener() {}, removeEventListener() {},
  };
  class Utterance { constructor(text) { this.text = text; } }
  swap(t, "SpeechSynthesisUtterance", Utterance);
  swap(t, "window", { speechSynthesis: synth, SpeechSynthesisUtterance: Utterance, addEventListener() {}, removeEventListener() {} });
  const preview = { hidden: true, disabled: false, textContent: "", onclick: null, dataset: {} };
  const note = { textContent: "" };
  const panel = { hidden: false, querySelector: sel => (sel === ".preview" ? preview : note) };
  const outcomes = [];
  const player = localPreview(panel, () => SECRET + ".", null, undefined, undefined,
    () => ({ play: a => outcomes.push(a), finish: a => outcomes.push(a) }));
  return { synth, preview, note, player, outcomes };
}

test("device speech error reports the enum code, keeps the fallback and never the text", t => {
  const { synth, preview, note, outcomes, player } = devicePreview(t);
  assert.equal(preview.dataset.tdControl, "voice.device_listen");
  const n = mark();
  preview.onclick();
  synth.last.onstart();
  synth.last.onerror({ error: "audio-busy" });
  assert.deepEqual(outcomes, ["started", "interrupted", "failed"]);
  assert.equal(player.playing, false);
  assert.match(note.textContent, /Playback stopped/);
  const [entry, ...rest] = errorsSince(n);
  assert.equal(rest.length, 0);
  assert.equal(entry.action, "playback");
  assert.equal(entry.fields.err_code, "busy");
  assert.equal(entry.fields.model_id, "device_speech");
  assert.equal(entry.fields.tool, "voice");
  assert.ok(!JSON.stringify(diagnosticLog()).includes("Marigold"));
  player.dispose();
});

test("device speech that never starts reports a timeout", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { preview, outcomes, player } = devicePreview(t);
  const n = mark();
  preview.onclick();
  t.mock.timers.tick(5000);
  assert.deepEqual(outcomes, ["blocked", "failed"]);
  const [entry] = errorsSince(n);
  assert.equal(entry.fields.err_code, "timeout");
  assert.equal(entry.fields.err_name, "TimeoutError");
  player.dispose();
});

function fakeFrameDom(t) {
  const listeners = new Map(), frames = [];
  swap(t, "self", { origin: "https://tooldrawer.app" });
  swap(t, "document", {
    createElement: () => { const f = { remove() {} }; frames.push(f); return f; },
    addEventListener: (type, fn) => listeners.set(type, fn),
    removeEventListener: type => listeners.delete(type),
    body: { append() {} },
  });
  return { listeners, frames };
}

// One frame failure is one error event: the frame passes a fixed code to the
// engine, which reports it with the model and attempt; the frame reports nothing.
async function frameFailure(t, fail) {
  const dom = fakeFrameDom(t);
  const n = mark();
  const engine = createEngine("voice", { frame: () => voiceFrame() });
  const run = engine.run({ text: SECRET });
  for (let i = 0; i < 20 && !dom.listeners.size; i++) await new Promise(r => setTimeout(r, 0));
  fail(dom);
  const error = await run.then(() => null, e => e);
  // The WebGPU probe is a separate, once-per-page note.
  const errors = errorsSince(n).filter(e => e.fields.err_code !== "webgpu_unavailable" && e.fields.err_code !== "webgpu_no_adapter");
  return { error, errors };
}

test("a blocked voice frame is one error event with its specific code", async t => {
  const { error, errors } = await frameFailure(t, ({ listeners }) => {
    listeners.get("securitypolicyviolation")({ effectiveDirective: "frame-src", blockedURI: "https://tooldrawer.app/voice-engine.html" });
  });
  assert.equal(error.name, "FrameDenied");
  assert.equal(errors.length, 1);
  assert.equal(errors[0].fields.err_code, "csp_blocked");
  assert.equal(errors[0].fields.err_name, "FrameDenied");
  assert.equal(errors[0].fields.model_id, "kokoro");
  assert.ok(!JSON.stringify(diagnosticLog()).includes("Marigold"));
  assert.ok(!JSON.stringify(errors).includes("tooldrawer.app"));
});

test("a voice frame that fails to load names the cause, not just the handshake", async t => {
  const { error, errors } = await frameFailure(t, ({ frames }) => {
    frames[0].onerror();
  });
  assert.equal(error.name, "VoiceHandshakeError");
  assert.equal(errors.length, 1);
  assert.equal(errors[0].fields.err_code, "fetch_failed");
  assert.equal(errors[0].fields.err_name, "VoiceHandshakeError");
});

test("the frame message keeps its shape; the code rides along unenumerated", t => {
  const { listeners } = fakeFrameDom(t);
  const n = mark();
  const channel = voiceFrame();
  const seen = [];
  channel.onmessage = ({ data }) => seen.push(data);
  listeners.get("securitypolicyviolation")({ effectiveDirective: "frame-src", blockedURI: "https://tooldrawer.app/voice-engine.html" });
  assert.deepEqual(seen[0], { error: "Voice frame unavailable", errorName: "FrameDenied" });
  assert.equal(seen[0].errorCode, "csp_blocked");
  assert.equal(seen[0].errorStage, "worker");
  assert.equal(errorsSince(n).length, 0);
  channel.terminate();
});

test("SpeechQueue reports AudioContext creation and autoplay blocks without changing unlock", async t => {
  swap(t, "AudioContext", function () { throw Object.assign(new Error("boom"), { name: "NotSupportedError" }); });
  let n = mark();
  assert.equal(new SpeechQueue(() => {}).unlock(), undefined);
  let [entry] = errorsSince(n);
  assert.equal(entry.fields.err_code, "audio_context_failed");
  assert.equal(entry.fields.err_name, "NotSupportedError");

  t.mock.timers.enable({ apis: ["setTimeout"] });
  swap(t, "AudioContext", function () { this.state = "suspended"; this.resume = () => new Promise(() => {}); });
  n = mark();
  const unlocking = new SpeechQueue(() => {}).unlock();
  t.mock.timers.tick(1000);
  assert.equal(await unlocking, undefined);
  [entry] = errorsSince(n);
  assert.equal(entry.fields.err_code, "autoplay_blocked");
  assert.equal(entry.fields.err_name, "NotAllowedError");
});

test("recorded samples report HTTP status but not a caller's abort", async t => {
  t.mock.method(globalThis, "fetch", async () => new Response("", { status: 404 }));
  let n = mark();
  assert.equal(await recordedSpeech("af_bella", "radio", 1, new AbortController()), undefined);
  const [entry] = errorsSince(n).filter(e => e.action === "network");
  assert.equal(entry.fields.err_code, "http_404");
  assert.equal(entry.fields.status, 404);

  const controller = new AbortController();
  t.mock.method(globalThis, "fetch", async (_, { signal }) => {
    controller.abort();
    signal.throwIfAborted();
  });
  n = mark();
  assert.equal(await recordedSpeech("af_sky", "radio", 1, controller), undefined);
  assert.equal(errorsSince(n).filter(e => e.action === "network").length, 0);
});
