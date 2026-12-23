import test from "node:test";
import assert from "node:assert/strict";
import { createVoiceHarness, flush } from "./voice-harness.mjs";
import { PHONON_VOICES, KOKORO_VOICES } from "../src/tools/voice.js";
import { setHostSave } from "../src/tools/controls.js";

test("chat mousedown guard protects Play, Speed and Save while editing, and chat edit does not select custom scripts", async t => {
  const { container, tool } = createVoiceHarness(t, { chat: true });
  const editor = container.querySelector("#v-editor");
  const reader = container.querySelector("#v-reader");
  const playBtn = container.querySelector("#v-playBtn");
  const speedBtn = container.querySelector("#v-speed");
  const wavBtn = container.querySelector("#v-wavBtn");

  // Default script still auto-selects for quick replacement.
  reader.click();
  assert.equal(editor.selectCalls, 1);

  // While editing, mousedown on Play, Speed and Save prevents blur shift.
  for (const btn of [playBtn, speedBtn, wavBtn]) {
    let prevented = false;
    btn.dispatchEvent({ type: "mousedown", button: 0, preventDefault() { prevented = true; } });
    assert.equal(prevented, true, `expected preventDefault on ${btn.id}`);
  }

  // Exit edit via blur, supply a custom script, and tap to edit again.
  editor.dispatchEvent({ type: "blur" });
  for (const btn of [playBtn, speedBtn, wavBtn]) {
    let prevented = false;
    btn.dispatchEvent({ type: "mousedown", button: 0, preventDefault() { prevented = true; } });
    assert.equal(prevented, false, `expected no preventDefault on ${btn.id} outside edit mode`);
  }

  tool.applyInput({ text: "Move the review to Oct. 12." }, { host: true });
  editor.selectCalls = 0;
  editor.selectionRanges.length = 0;
  reader.click();
  assert.equal(editor.selectCalls, 0, "chat edit must not wipe custom scripts with select()");
  assert.deepEqual(editor.selectionRanges.at(-1), [27, 27]);
});

test("Save WAV exits edit mode and reports save() failures via #v-err instead of rejecting", async t => {
  const { container, appEl, tool } = createVoiceHarness(t, { chat: false });
  tool.applyInput({ text: "Move the review to Oct. 12." });
  const editBtn = container.querySelector("#v-editBtn");
  const wavBtn = container.querySelector("#v-wavBtn");
  const errEl = container.querySelector("#v-err");

  setHostSave(async () => { throw new Error("SecurityError: blocked"); });
  editBtn.click();
  assert.equal(appEl.classList.contains("editing"), true);

  let unhandled = null;
  const onUnhandled = reason => { unhandled = reason; };
  process.on("unhandledRejection", onUnhandled);
  t.after(() => process.off("unhandledRejection", onUnhandled));

  wavBtn.click();
  await flush(80);
  assert.equal(appEl.classList.contains("editing"), false, "Save WAV must exit edit mode");
  assert.equal(unhandled, null, "failed save() must not leak an unhandled rejection");
  assert.equal(errEl.hidden, false);
  assert.match(errEl.textContent, /save the WAV/i);
});

test("standalone errors never tell browser users to open in a browser, while non-restricted chat offers Retry and browser link", async t => {
  const blockedWorker = (w) => {
    w.onmessage({ data: { error: "Refused to load because it violates the Content Security Policy" } });
  };

  // Standalone browser error
  {
    const { container, tool, cleanup } = createVoiceHarness(t, { chat: false, workerBehavior: blockedWorker });
    tool.applyInput({ text: "Standalone error test." });
    container.querySelector("#v-playBtn").click();
    await flush(60);
    const errEl = container.querySelector("#v-err");
    assert.equal(errEl.hidden, false);
    assert.doesNotMatch(errEl.textContent, /open the tool in your browser/i);
    assert.match(errEl.textContent, /content blocker|try again/i);
    cleanup();
  }

  // Non-restricted chat error offers Try again + browser link
  {
    let fail = true;
    const { container, tool, getWorkerCalls } = createVoiceHarness(t, {
      chat: true,
      workerBehavior: (w, msg) => {
        if (fail) return blockedWorker(w);
        if (msg.input?.prepare) {
          w.onmessage({ data: { progress: { phase: "ready", gpu: false } } });
          w.onmessage({ data: { result: {} } });
        } else {
          w.onmessage({ data: { result: { audio: new Uint8Array(24000 * 2), peaks: new Float32Array(100).fill(0.4), sampling_rate: 24000 } } });
        }
      },
    });
    tool.applyInput({ text: "Chat retry test." }, { host: true });
    container.querySelector("#v-playBtn").click();
    await flush(60);
    const errEl = container.querySelector("#v-err");
    assert.equal(errEl.hidden, false);
    assert.ok(errEl.querySelector("a"), "chat error should include browserLink()");
    const retryBtn = errEl.querySelector("button");
    assert.ok(retryBtn, "chat error should include a Try again button");
    assert.equal(retryBtn.textContent, "Try again");

    const before = getWorkerCalls();
    fail = false;
    retryBtn.click();
    await flush(80);
    assert.ok(getWorkerCalls() > before, "Try again button should retry synthesis");
    assert.equal(errEl.hidden, true);
  }
});

test("background prepareOnOpen failure surfaces retry guidance in #v-deckLeft on custom scripts", async t => {
  const { container, tool } = createVoiceHarness(t, {
    chat: false,
    workerBehavior: (w) => {
      w.onmessage({ data: { error: "TypeError: Failed to fetch" } });
    },
  });
  tool.applyInput({ text: "Custom script for background load test." });
  tool.prepareOnOpen();
  await flush(60);
  const deckHeader = container.querySelector(".deck-top");
  const deckLeft = container.querySelector("#v-deckLeft");
  assert.equal(deckHeader.hidden, false);
  assert.match(deckLeft.textContent, /Press Play to retry/i);
});

test("Phonon voices are paused out of the default picker and never fetch sample recordings when opted in", async t => {
  assert.equal(PHONON_VOICES.length, 42);

  // Default picker: 8 Kokoro + 4 Quick = 12 verified voices, 0 Phonon
  {
    const { container, cleanup } = createVoiceHarness(t, { chat: false });
    const keys = container.querySelectorAll("#v-keys .key");
    assert.equal(keys.length, KOKORO_VOICES.length + 4);
    cleanup();
  }

  // Explicit opt-in (?phonon=1) exposes Phonon voices without firing 404 sample fetches
  {
    const fetched = [];
    t.mock.method(globalThis, "fetch", async url => {
      fetched.push(String(url));
      return new Response("not found", { status: 404 });
    });
    const { container, tool, cleanup } = createVoiceHarness(t, { chat: false, search: "?phonon=1" });
    await flush(20);
    const keys = container.querySelectorAll("#v-keys .key");
    assert.equal(keys.length, KOKORO_VOICES.length + PHONON_VOICES.length + 4);
    fetched.length = 0;
    tool.applyInput({ voice: PHONON_VOICES[0].id });
    tool.prepareOnOpen();
    container.querySelector("#v-playBtn").click();
    await flush(60);
    assert.deepEqual(fetched.filter(u => u.includes("/examples/speech/")), [], "Phonon must never fetch bundled sample MP3s");
    cleanup();
  }
});

test("words the voice cannot read are named before Play and never sent to the model", async t => {
  const said = [];
  const { container, tool, getWorkerCalls } = createVoiceHarness(t, {
    workerBehavior: (w, msg) => {
      if (msg.input?.prepare) {
        w.onmessage({ data: { progress: { phase: "ready", gpu: false } } });
        return w.onmessage({ data: { result: {} } });
      }
      said.push(msg.input.text);
      w.onmessage({ data: { result: { audio: new Uint8Array(24000 * 2), peaks: new Float32Array(100).fill(0.4), sampling_rate: 24000 } } });
    },
  });
  const [note, err, reader, play] = ["#v-skips", "#v-err", "#v-reader", "#v-playBtn"].map(s => container.querySelector(s));
  tool.applyInput({ text: "Café “day” costs €5 🎉." });
  assert.equal(note.hidden, true, "accents, quotes, currency and emoji are fine");

  tool.applyInput({ text: "Hello 你好 friend. 世界和平。 Привет! Bye now." });
  assert.equal(note.hidden, false);
  assert.equal(note.textContent, "This voice reads English text only. It skips 你好, 世界和平, Привет.");
  assert.match(reader.textContent, /你好.*世界和平.*Привет/, "the script still shows every word");
  play.click();
  await flush(80);
  assert.deepEqual(said, ["Hello friend.", "Bye now."]);
  assert.equal(err.hidden, true);

  tool.applyInput({ text: "Привет, как дела?" });
  assert.equal(note.textContent, "This voice reads English text only.");
  assert.match(reader.textContent, /Привет, как дела\?/);
  const calls = getWorkerCalls();
  play.click();
  await flush(80);
  assert.equal(getWorkerCalls(), calls, "nothing to voice, so no model runs");
  assert.equal(err.textContent, "This voice reads English text only.");
  assert.equal(err.hidden, false);
  assert.equal(note.hidden, true, "said once");
  tool.applyInput({ text: "All English again." });
  assert.deepEqual([note.hidden, err.hidden], [true, true]);
});
