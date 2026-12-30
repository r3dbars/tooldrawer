// What a person would notice if Text to Speech broke: the wrong words or voice, old speech,
// a file that skips, a button that never comes back. No browser and no model.
import test from "node:test";
import assert from "node:assert/strict";
import { setHostSave } from "../src/tools/controls.js";
// Named here so that `npm run check:fast -- --direct` picks this file for a change in voice.js.
import { KOKORO_VOICES } from "../src/tools/voice.js";
import { TakeCache } from "../src/tools/voice-takes.js";
import { onDiagnostic, opened } from "../src/ui/metrics.js";
import { createVoiceHarness, flush } from "./voice-harness.mjs";

// The stand-in engine holds one sample value for a whole sentence, and each value names the
// voice, words and processor it stands for. heard() reads sound back as those names, one
// second at a time, so a cut in the wrong place shows two names in one second.
const RATE = 24000;
const names = [];
function sampleFor(name) {
  if (!names.includes(name)) names.push(name);
  return 1000 + names.indexOf(name);
}
const heard = pcm => Array.from({ length: Math.ceil(pcm.length / RATE) }, (_, i) =>
  [...new Set(pcm.subarray(i * RATE, (i + 1) * RATE))].map(value => names[value - 1000]).join(" + "));

// A busy machine can take a while to load a module or read a file.
async function until(done) {
  const end = Date.now() + 10_000;
  while (!done()) {
    assert.ok(Date.now() < end, `still waiting after 10 seconds: ${done}`);
    await flush();
  }
  await flush();
}

// `hold` names the sentences that wait for release(). `fail` gives a sentence an error instead.
function open(t, { chat = false, accepts, seconds = 1, hold = () => false, fail = () => null } = {}) {
  const asked = [], held = [], sent = [], wavs = new Set();
  const page = createVoiceHarness(t, { chat, sent, accepts, workerBehavior(worker, { input, gpu }) {
    const reply = data => worker.onmessage({ data });
    if (input.prepare) {
      reply({ progress: { phase: "ready", gpu } });
      return reply({ result: {} });
    }
    const name = `${input.voice}: ${input.text}${gpu ? " (GPU)" : ""}`;
    asked.push(name);
    const speak = () => {
      const error = fail(name);
      if (error) return reply({ error });
      reply({ result: {
        audio: new Uint8Array(new Int16Array(RATE * seconds).fill(sampleFor(name)).buffer),
        peaks: new Float32Array(100).fill(0.4), sampling_rate: RATE,
      } });
    };
    if (hold(name)) held.push(speak); else speak();
  } });
  const createUrl = URL.createObjectURL;
  URL.createObjectURL = blob => {
    const url = createUrl(blob);
    if (blob.type === "audio/wav") wavs.add(url);
    return url;
  };
  URL.revokeObjectURL = url => wavs.delete(url);
  const $ = selector => page.container.querySelector(selector);
  const stopped = () => held.length || !page.tool.modelBusy;
  return {
    ...page, $, asked, held, sent, wavs,
    async play() { $("#v-playBtn").click(); await until(stopped); },
    async release() { held.shift()(); await until(stopped); },
    pick(voice) { page.container.querySelectorAll("#v-keys .key").find(key => key.textContent.includes(voice)).click(); },
    seek(key) { $("#v-wave").dispatchEvent({ type: "keydown", key, preventDefault() {}, stopPropagation() {} }); },
    word: () => page.container.querySelectorAll("#v-reader .on").at(-1)?.textContent,
    async saved() {
      let wav;
      setHostSave(async blob => { wav = blob; return true; });
      $("#v-wavBtn").click();
      await until(() => wav || !$("#v-err").hidden);
      assert.ok(wav, `no file: ${$("#v-err").textContent}`);
      this.wav = wav;
      return heard(new Int16Array(await wav.slice(44).arrayBuffer()));
    },
  };
}

test("Cancel stops the job without an error, and Play works at once", async t => {
  let holding = true;
  const page = open(t, { hold: () => holding });
  const endings = [];
  t.after(onDiagnostic(e => { if (e.event === "run_finished") endings.push(e.action); }));
  page.tool.applyInput({ text: "The first line. The second line." });
  await page.play();
  page.$("#v-cancel").click();
  assert.deepEqual(endings, ["cancelled"]);
  await flush();
  assert.equal(page.$("#v-err").hidden, true, "a cancel is not a failure");
  assert.equal(page.tool.modelBusy, false);
  holding = false;
  const cancelled = page.held.shift();
  await page.play();
  assert.equal(page.$("#v-err").textContent, "", "Play does not wait for the cancelled job");
  cancelled(); // The engine answers after all.
  assert.deepEqual(await page.saved(), ["af_heart: The first line.", "af_heart: The second line."]);
});

test("changing one sentence speaks only that sentence, and the file keeps the rest in order", async t => {
  const page = open(t);
  page.tool.applyInput({ text: "The first line. The second line. The third line." });
  await page.play();
  page.tool.applyInput({ text: "The first line. A new second line. The third line." });
  await page.play();
  assert.deepEqual(page.asked.slice(3), ["af_heart: A new second line."]);
  assert.deepEqual(await page.saved(), ["af_heart: The first line.", "af_heart: A new second line.", "af_heart: The third line."]);
});

test("sentences reused in another order are cut at their exact ends", async t => {
  const page = open(t);
  page.tool.applyInput({ text: "The first line. The second line. The third line." });
  await page.play();
  page.tool.applyInput({ text: "The third line. The second line." });
  assert.deepEqual(await page.saved(), ["af_heart: The third line.", "af_heart: The second line."]);
  assert.equal(page.asked.length, 3);
});

test("the file has the speed on the key, with each sentence in its place", async t => {
  const page = open(t);
  page.tool.applyInput({ text: "The first line. The second line." });
  await page.play();
  const speed = page.$("#v-speed");
  for (const [rate, seconds] of [[1.25, 0.8], [0.8, 1.25], [1, 1]]) {
    speed.value = String(rate);
    speed.dispatchEvent({ type: "change" });
    await page.saved();
    const pcm = new Int16Array(await page.wav.slice(44).arrayBuffer());
    assert.equal(pcm.length, 2 * seconds * RATE);
    assert.ok(pcm.subarray(0, seconds * RATE).every(value => value === sampleFor("af_heart: The first line.")));
    assert.ok(pcm.subarray(seconds * RATE).every(value => value === sampleFor("af_heart: The second line.")));
  }
  assert.equal(page.asked.length, 2, "no sentence is spoken again");
});

test("each voice in the picker speaks every sentence itself", async t => {
  const page = open(t);
  page.tool.applyInput({ text: "The first line. The second line." });
  for (const { id, name } of KOKORO_VOICES) {
    page.pick(name);
    assert.deepEqual(await page.saved(), [`${id}: The first line.`, `${id}: The second line.`]);
  }
});

test("speech made early in one voice is never used in another", async t => {
  const page = open(t, { chat: true });
  page.tool.prepareOnOpen();
  page.tool.applyInput({ text: "The first line. The second line." }, { host: true });
  await until(() => page.asked.length);
  page.pick("George");
  assert.deepEqual(await page.saved(), ["bm_george: The first line.", "bm_george: The second line."]);
});

test("speech made early for other words is never used", async t => {
  const page = open(t, { chat: true, hold: name => name.endsWith(": The first line.") });
  page.tool.prepareOnOpen();
  page.tool.applyInput({ text: "The first line. The second line." }, { host: true });
  await until(() => page.held.length);
  page.tool.applyInput({ text: "A new first line. The second line." });
  const saved = page.saved();
  await page.release();
  assert.deepEqual(await saved, ["af_heart: A new first line.", "af_heart: The second line."]);
});

test("Play ends the early render at the sentence it is on", async t => {
  // Speech this short is never enough to start on, so the early render would carry on.
  const page = open(t, { chat: true, seconds: 0.4, hold: name => name.endsWith("A new first line.") });
  page.tool.applyInput({ text: "The first line. The second line. The third line." }, { host: true });
  await page.play();
  page.tool.applyInput({ text: "A new first line. The second line. The third line." }, { host: true });
  await until(() => page.held.length);
  await page.play();
  await page.release();
  assert.deepEqual(page.asked.slice(3), ["af_heart: A new first line."], "the other two are already spoken");
});

function streamAudio(t, time) {
  const queued = [];
  globalThis.AudioContext = class {
    state = "running"; destination = {};
    get currentTime() { return time(); }
    createBuffer(_, length) { return { duration: length / RATE, copyToChannel(data) { this.data = data; } }; }
    createBufferSource() { return { connect() {}, disconnect() {}, stop() {}, start() { queued.push(this.buffer.data); } }; }
    async close() {}
  };
  t.after(() => { delete globalThis.AudioContext; });
  return () => queued.flatMap(data => [...new Set(heard(Int16Array.from(data, value => value * 32768)))]);
}

test("a script starts on its first sentence, and each later one joins when it is ready", async t => {
  // The clocks move only when told to, so the start never depends on how busy this machine is.
  let clock = 0;
  t.mock.method(performance, "now", () => 0);
  const playing = streamAudio(t, () => clock);
  const page = open(t, { seconds: 4, hold: name => !name.endsWith("The first line.") });
  page.tool.applyInput({ text: "The first line. The second line. The third line." });
  await page.play();
  assert.deepEqual(playing(), ["af_heart: The first line."]);
  assert.equal(page.$("#v-playBtn").getAttribute("aria-label"), "Pause");
  await page.release();
  clock = 6;
  page.draw();
  assert.equal(page.word(), "second", "halfway through the second sentence");
  await page.release();
  assert.deepEqual(playing(), ["af_heart: The first line.", "af_heart: The second line.", "af_heart: The third line."]);
});

test("a graphics card failure never leaves two kinds of speech in one file, and the next visit skips the card", async t => {
  const stored = new Map([["td-metrics-v1", "on"]]); // Reporting stays allowed, as in checkReports.
  const own = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value:
    { getItem: key => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, value) } });
  t.after(() => own ? Object.defineProperty(globalThis, "localStorage", own) : delete globalThis.localStorage);
  const visit = async () => {
    const page = open(t, { fail: name => name === "af_heart: The second line. (GPU)" && "Invalid voice output" });
    navigator.gpu = { requestAdapter: async () => ({ features: new Set(), info: { vendor: "nvidia" } }) };
    page.tool.applyInput({ text: "The first line. The second line. The third line." });
    assert.deepEqual(await page.saved(), ["af_heart: The first line.", "af_heart: The second line.", "af_heart: The third line."]);
    page.cleanup();
    return page.asked[0];
  };
  assert.equal(await visit(), "af_heart: The first line. (GPU)");
  assert.equal(await visit(), "af_heart: The first line.");
});

test("the last highlighted word is the one being spoken", async t => {
  // Twelve words of five letters over twelve seconds are one word a second.
  const text = "Eight green birds watch three small boats cross every quiet river again.";
  const page = open(t, { seconds: 12 });
  page.tool.applyInput({ text });
  await page.play();
  const word = key => { page.seek(key); return page.word(); };
  assert.deepEqual([word("Home"), ...Array.from({ length: 11 }, () => word("ArrowRight"))], text.split(" "));
});

test("Play after the end starts the speech again, at the speed on the key", async t => {
  const page = open(t, { seconds: 3 }), started = [];
  Audio.prototype.play = async function () { this.paused = false; started.push([this.currentTime, this.playbackRate]); };
  page.tool.applyInput({ text: "The first line." });
  await page.play();
  await page.play(); // Pause.
  page.seek("End");
  page.$("#v-speed").click();
  await page.play();
  assert.deepEqual(started.at(-1), [0, 1.25]);
});

test("the wave shows the speech once there is some", async t => {
  const page = open(t), bars = new Set();
  Path2D.prototype.roundRect = (x, y, width, height) => bars.add(height);
  page.tool.applyInput({ text: "The first line." });
  page.draw();
  assert.ok(bars.size > 10, "before Play it is a sketch of the words");
  await page.play();
  bars.clear();
  page.draw();
  assert.deepEqual([...bars], [70], "this speech is equally loud from start to end");
});

test("only the last six takes stay in memory", async t => {
  const page = open(t);
  for (let i = 1; i <= 9; i++) {
    page.tool.applyInput({ text: `Take number ${i} is here.` });
    await page.play();
  }
  assert.equal(page.wavs.size, 6);
  page.tool.dispose();
  assert.equal(page.wavs.size, 0, "closing the tool frees the rest");
});

test("long takes push out the oldest at 32 MB, and one longer than that stays alone", t => {
  const freed = [], takes = new TakeCache();
  t.mock.method(URL, "revokeObjectURL", url => freed.push(url));
  const store = (script, mb) => takes.store(script, { url: "blob:" + script, bytes: mb * 1024 * 1024 });
  for (const script of ["one", "two", "three"]) store(script, 12);
  assert.deepEqual([...takes.keys()], ["two", "three"]);
  store("long", 90);
  assert.deepEqual([...takes.keys()], ["long"]);
  store("long", 1);
  assert.deepEqual(freed, ["blob:one", "blob:two", "blob:three", "blob:long"], "a take made again replaces the old one");
});

test("leaving the tool stops the speech being made without an error", async t => {
  const page = open(t, { hold: () => true });
  page.tool.applyInput({ text: "The first line. The second line." });
  await page.play();
  assert.equal(page.tool.modelBusy, true);
  page.tool.onDeactivate();
  await flush();
  assert.equal(page.tool.modelBusy, false);
  assert.equal(page.$("#v-err").hidden, true, "leaving is not a failure");
});

test("new text never plays or saves the old speech", async t => {
  const page = open(t);
  page.tool.applyInput({ text: "The old line." });
  await page.play();
  page.tool.applyInput({ text: "The new line." });
  await page.play();
  assert.deepEqual(page.asked, ["af_heart: The old line.", "af_heart: The new line."]);
  assert.deepEqual(await page.saved(), ["af_heart: The new line."]);
});

test("a failed sentence says so, and Play tries again", async t => {
  let failing = true;
  const page = open(t, { fail: () => failing && "boom" });
  page.tool.applyInput({ text: "The first line." });
  await page.play();
  const error = page.$("#v-err");
  assert.equal(error.hidden, false);
  assert.match(error.textContent, /try again/i);
  failing = false;
  await page.play();
  assert.equal(error.hidden, true);
  assert.deepEqual(await page.saved(), ["af_heart: The first line."]);
});

// Reports only: a retry must be told apart from a new script, or failures never look recovered.
for (const [next, retry] of [["The first line.", true], ["The second line.", undefined]])
  test(`after a failure, making ${retry ? "the same words again is" : "other words is not"} reported as a retry`, async t => {
    let failing = true;
    const starts = [];
    t.after(onDiagnostic(e => { if (e.event === "run_started") starts.push(e.fields.retry); }));
    const page = open(t, { fail: () => failing && "boom" });
    page.tool.applyInput({ text: "The first line." });
    await page.play();
    failing = false;
    page.tool.applyInput({ text: next });
    await page.play();
    page.tool.applyInput({ text: "A third line." });
    await page.play();
    assert.deepEqual(starts, [undefined, retry, undefined]);
  });

for (const line of ["first", "second"]) {
  test(`a retry counts first audio once when the ${line} sentence fails`, async t => {
    const heardFirst = line === "second";
    let ms = 0, failing = true;
    t.mock.method(performance, "now", () => ms);
    streamAudio(t, () => ms / 1000);
    const blocked = name => failing && name.endsWith(`The ${line} line.`);
    const page = open(t, { hold: blocked, fail: name => blocked(name) && "Failed to fetch" });
    const starts = [], plays = [], values = [];
    t.after(onDiagnostic(({ event, action, fields }) => {
      if (event === "run_started") starts.push(fields);
      if (event === "playback" && action === "started") plays.push(fields.run);
      if (event === "ttfv") values.push([fields.run, action, fields.ttfv_ms, fields.warm]);
    }));

    page.tool.applyInput({ text: "The first line. The second line." });
    await page.play();
    ms = 100;
    page.draw();
    await page.release();
    assert.equal(page.$("#v-err").hidden, false);
    assert.equal(values.length, heardFirst ? 1 : 0);

    failing = false;
    ms = 600;
    await page.play();
    ms = 700;
    page.draw();
    assert.deepEqual(await page.saved(), ["af_heart: The first line.", "af_heart: The second line."]);
    const [first, retry] = starts;
    assert.notEqual(retry.run, first.run);
    assert.equal(retry.retry_of, first.run);
    assert.deepEqual([first.warm, retry.warm], [false, true]);
    assert.deepEqual(plays, heardFirst ? [first.run, retry.run] : [retry.run]);
    assert.deepEqual(values, [[heardFirst ? first.run : retry.run, "first_audio", heardFirst ? 100 : 700, false]]);

    page.tool.applyInput({ text: "A new draft. A fresh start." });
    await page.play();
    ms = 900;
    page.draw();
    assert.deepEqual(values.slice(1), [[starts[2].run, "first_audio", 200, true]]);
  });
}

test("saving an older WAV cannot take the first result from a script waiting for Retry", async t => {
  let ms = 0, failing = false;
  t.mock.method(performance, "now", () => ms);
  streamAudio(t, () => ms / 1000);
  const page = open(t, { fail: () => failing && "Failed to fetch" });
  opened("voice", "route");
  const starts = [], values = [];
  t.after(onDiagnostic(({ event, action, fields }) => {
    if (event === "run_started") starts.push(fields);
    if (event === "ttfv") values.push([fields.run, action, fields.ttfv_ms]);
  }));
  const old = { text: "The old line." }, next = { text: "The new line. The new ending." };
  page.tool.applyInput(old);
  assert.deepEqual(await page.saved(), ["af_heart: The old line."]);
  ms = 100;
  failing = true;
  page.tool.applyInput(next);
  await page.play();
  assert.equal(page.$("#v-err").hidden, false);
  ms = 300;
  failing = false;
  page.tool.applyInput(old);
  assert.deepEqual(await page.saved(), ["af_heart: The old line."]);
  ms = 600;
  page.tool.applyInput(next);
  await page.play();
  ms = 700;
  page.draw();
  assert.deepEqual(await page.saved(), ["af_heart: The new line.", "af_heart: The new ending."]);
  const [original, failed, retry] = starts;
  assert.equal(starts.length, 3);
  assert.equal(retry.retry_of, failed.run);
  assert.deepEqual(values, [[original.run, "export_ready", 0], [retry.run, "first_audio", 600]]);
});

test("Undo sample brings back the person's own words and voice", async t => {
  const page = open(t);
  page.pick("George");
  page.$("#v-editBtn").click();
  page.$("#v-editor").value = "My own draft.";
  page.$("#v-editor").dispatchEvent({ type: "input" });
  page.$(".chip[data-sample]").click();
  page.$("#v-undoSample").click();
  assert.deepEqual(await page.saved(), ["bm_george: My own draft."]);
});

test("Send to chat sends the words and the voice, then is ready again", async t => {
  const page = open(t, { chat: true });
  page.tool.applyInput({ text: "The first line." });
  page.pick("George");
  page.$("#v-sendBtn").click();
  await flush();
  assert.deepEqual(page.sent.map(({ structured }) => [structured.voice, structured.text]), [["bm_george", "The first line."]]);
  assert.equal(page.$("#v-sendBtn").disabled, false);
});

test("a send the chat refuses says so and can be tried again", async t => {
  const events = [];
  t.after(onDiagnostic(event => events.push(event)));
  const page = open(t, { chat: true, accepts: false });
  page.tool.applyInput({ text: "The first line." });
  page.$("#v-sendBtn").click();
  await flush();
  assert.match(page.$("#v-err").textContent, /Couldn’t send to chat/);
  assert.equal(page.$("#v-sendBtn").disabled, false);
  assert.deepEqual(events.filter(event => event.event === "error"), [], "app.js sends it and reports the real cause");
});

test("Hear plays a voice as soon as the tool is on the page", t => {
  const page = open(t), played = [];
  Audio.prototype.play = async function () { played.push(this.src); };
  page.$(".hear").click();
  assert.deepEqual(played, ["/examples/voices/names/heart-name.mp3"]);
});

test("stopping a pending voice preview reports one audition and one stop", async t => {
  const page = open(t);
  const choices = [], presses = [];
  t.after(onDiagnostic(({ event, action, fields }) => {
    if (event === "audio_control" && action === "audition") choices.push(action);
    if (event === "control" && action === "voice.audition") presses.push(fields.on);
  }));
  let clip;
  globalThis.Audio = class extends Audio {
    play() { clip = this; return new Promise((_, reject) => { this.reject = reject; }); }
  };
  const button = page.$("#v-keys .hear");
  button.click();
  button.click();
  clip.reject(new DOMException("Stopped", "AbortError"));
  await flush();
  assert.deepEqual(presses, [true, false]);
  assert.deepEqual(choices, ["audition"]);
  assert.equal(button.getAttribute("aria-pressed"), "false");
  assert.equal(page.$("#v-err").hidden, true);
});

// Model the browser dropping focus when a key becomes disabled.
function pressFocused(key, keyboard = true) {
  document.hasFocus = () => true;
  let disabled = key.disabled;
  Object.defineProperty(key, "disabled", {
    get: () => disabled,
    set(value) {
      disabled = value;
      if (disabled && document.activeElement === key) document.activeElement = document.body;
    },
  });
  const matches = key.matches.bind(key);
  key.matches = s => s === ":focus-visible" ? keyboard && document.activeElement === key : matches(s);
  key.focus = () => { if (!key.disabled && !key.hidden) document.activeElement = key; };
  key.focus();
  assert.ok(document.activeElement === key);
  key.click();
  assert.ok(key.disabled && document.activeElement === document.body, "busy key lost focus");
}

for (const outcome of ["refusal", "confirmed", "moved", "left", "replaced", "blocked"]) {
  test("WAV focus after " + outcome, async t => {
    const page = open(t, { chat: outcome !== "blocked" });
    page.tool.applyInput({ text: "The first line." });
    await page.play();
    const save = page.$("#v-wavBtn"), other = page.$("#v-examples");
    const pending = Promise.withResolvers();
    let file;
    if (outcome === "blocked") {
      URL.createObjectURL = blob => {
        file = blob;
        throw new DOMException("Blocked", "SecurityError");
      };
    } else {
      setHostSave(blob => { file = blob; return pending.promise; });
    }
    pressFocused(save);
    await until(() => file);
    if (outcome === "moved") document.activeElement = other;
    if (outcome === "left") document.hasFocus = () => false;
    if (outcome === "replaced") page.tool.applyInput({ text: "A new line." });
    pending.resolve(outcome === "confirmed");
    await flush();
    assert.equal(save.disabled, false);
    const expected = outcome === "moved" ? other : ["left", "replaced"].includes(outcome) ? document.body : save;
    assert.ok(expected && document.activeElement === expected, "focus after save");
    assert.equal(save.classList.contains("done"), outcome === "confirmed");
    if (outcome === "blocked") assert.match(page.$("#v-err").textContent, /save the WAV/);
    if (outcome === "refusal") {
      assert.deepEqual(await page.saved(), ["af_heart: The first line."]);
      assert.deepEqual(await file.arrayBuffer(), await page.wav.arrayBuffer());
    }
  });
}

for (const [id, mode] of [["playBtn", "keyboard"], ["playBtn", "moved"], ["playBtn", "pointer"], ["wavBtn", "keyboard"], ["wavBtn", "chat"]]) {
  test("voice failure focus on " + id + " via " + mode, async t => {
    const { tool, container } = createVoiceHarness(t, {
      chat: mode === "chat",
      workerBehavior(worker) { worker.onmessage({ data: { error: "Failed to fetch" } }); },
    });
    tool.applyInput({ text: "The first line." });
    const key = container.querySelector("#v-" + id), other = container.querySelector("#v-examples");
    pressFocused(key, mode !== "pointer");
    if (mode === "moved") document.activeElement = other;
    await until(() => !container.querySelector("#v-err").hidden);
    assert.match(container.querySelector("#v-err").textContent, mode === "chat" ? /Read aloud again/ : /download/i);
    assert.equal(key.disabled, false);
    const expected = mode === "moved" ? other : mode === "pointer" ? document.body : key;
    assert.ok(expected && document.activeElement === expected, "focus after synthesis failure");
  });
}
