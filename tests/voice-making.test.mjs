// What a person can do while a long script is still being made.
import test from "node:test";
import assert from "node:assert/strict";
import { createVoiceHarness, flush } from "./voice-harness.mjs";

const script = Array.from({ length: 12 }, (_, i) => `This is sentence number ${i + 1} of a long script.`).join(" ");

// A worker that voices 2 s per sentence when the test says so, and an audio clock the test moves.
function making(t, options = {}) {
  const asked = [], waiting = [], contexts = [];
  const answer = worker => worker.onmessage({ data: { result: { audio: new Uint8Array(96000).fill(1), peaks: new Float32Array(500).fill(.4), sampling_rate: 24000 } } });
  const before = globalThis.AudioContext;
  globalThis.AudioContext = function () {
    const ctx = { state: "running", currentTime: 0, destination: {}, live: new Set(), close: async () => {}, resume: async () => {},
      createBuffer: (_, length, rate) => ({ length, duration: length / rate, copyToChannel() {} }),
      createBufferSource() { const node = { connect() {}, disconnect() {}, stop() { ctx.live.delete(node); }, start(when, offset) { Object.assign(node, { when, offset }); ctx.live.add(node); } }; return node; } };
    contexts.push(ctx);
    return ctx;
  };
  t.after(() => { if (before === undefined) delete globalThis.AudioContext; else globalThis.AudioContext = before; });
  const harness = createVoiceHarness(t, { ...options, workerBehavior(worker, msg) {
    if (msg.input?.prepare) {
      worker.onmessage({ data: { progress: { phase: "ready", gpu: false } } });
      return worker.onmessage({ data: { result: {} } });
    }
    asked.push(msg.input.text);
    waiting.push(() => answer(worker));
  } });
  const { container } = harness, editor = container.querySelector("#v-editor");
  container.querySelector("#v-editBtn").click();
  editor.value = script;
  editor.dispatchEvent({ type: "input" });
  container.querySelector("#v-editBtn").click();
  const make = async n => { for (let i = 0; i < n; i++) { await flush(); waiting.shift()?.(); await flush(); } };
  // The page settles before its stand-ins go.
  const leave = async () => { harness.tool.onDeactivate(); await flush(); };
  return { ...harness, leave, asked, make, ctx: () => contexts.at(-1), play: container.querySelector("#v-playBtn"),
    sentence: n => container.querySelectorAll(".sent")[n - 1], reader: container.querySelector("#v-reader") };
}
const press = (page, n) => page.reader.dispatchEvent({ type: "click", target: page.sentence(n) });

test("pressing a sentence that is ready jumps there, playing or paused", async t => {
  const page = making(t);
  page.play.click();
  await page.make(4);
  assert.equal(page.play.getAttribute("aria-label"), "Pause");
  assert.equal(page.sentence(4).style.cursor, "pointer");
  assert.equal(page.sentence(5).style.pointerEvents, "none");
  page.ctx().currentTime = 5;
  page.container.querySelector("#v-speed").click(); // 1.25×
  press(page, 1);
  await flush();
  assert.equal(page.play.getAttribute("aria-label"), "Pause");
  assert.equal(page.container.querySelector("#v-cur").textContent, "0:00");
  assert.equal(page.sentence(1).classList.contains("active"), true);
  const [first] = page.ctx().live;
  assert.equal(first.buffer.duration, 1.6, "two seconds of speech at 1.25×");
  page.ctx().currentTime = first.when + 0.8;
  page.draw();
  assert.equal(page.container.querySelector("#v-cur").textContent, "0:01");
  page.play.click();
  assert.equal(page.play.getAttribute("aria-label"), "Play");
  press(page, 3);
  await flush();
  assert.equal(page.play.getAttribute("aria-label"), "Pause", "a jump while paused plays from there");
  assert.equal(page.container.querySelector("#v-cur").textContent, "0:04");
  press(page, 9);
  await flush();
  assert.equal(page.container.querySelector("#v-cur").textContent, "0:04", "a sentence still to come does nothing");
  await page.leave();
});

test("after Cancel, Play makes only the sentences that were missing", async t => {
  const page = making(t);
  page.play.click();
  await page.make(5);
  const first = page.asked.length;
  assert.equal(first, 6);
  page.container.querySelector("#v-cancel").click();
  await flush();
  assert.equal(page.tool.hasAudioWork(), false, "nothing to save yet");
  page.play.click();
  await flush();
  assert.deepEqual(page.asked.slice(first), ["This is sentence number 6 of a long script."]);
  await page.make(8); // One more, for the answer the cancelled run no longer hears.
  assert.equal(page.asked.length, first + 7);
  assert.equal(page.container.querySelector("#v-tot").textContent, "0:24");
  assert.equal(page.tool.hasAudioWork(), true);
  await page.leave();
});

test("a second Cancel right away keeps the sentences from the first", async t => {
  const page = making(t);
  const cancel = page.container.querySelector("#v-cancel");
  page.play.click();
  await page.make(5);
  cancel.click();
  page.play.click();
  await flush(2);
  cancel.click();
  const before = page.asked.length;
  page.play.click();
  await flush();
  assert.deepEqual(page.asked.slice(before), ["This is sentence number 6 of a long script."]);
  await page.leave();
});

test("another voice starts from the first sentence", async t => {
  const page = making(t);
  page.play.click();
  await page.make(5);
  page.container.querySelectorAll(".key").find(key => /^George/.test(key.getAttribute("aria-label"))).click();
  await flush();
  const before = page.asked.length;
  page.play.click();
  await flush();
  assert.deepEqual(page.asked.slice(before), ["This is sentence number 1 of a long script."]);
  await page.leave();
});

test("Rosie and Bruno take a breath after each sentence, but not inside one or at the end", async t => {
  const page = making(t);
  const pick = name => page.container.querySelectorAll(".key").find(key => key.getAttribute("aria-label").startsWith(name)).click();
  const total = () => page.container.querySelector("#v-tot").textContent;
  const write = text => {
    const editor = page.container.querySelector("#v-editor");
    page.container.querySelector("#v-editBtn").click();
    editor.value = text;
    editor.dispatchEvent({ type: "input" });
    page.container.querySelector("#v-editBtn").click();
  };
  const three = "One is here. Two is here. Three is here.", cut = "word ".repeat(120).trim();
  for (const [name, text, parts, shown] of [["Bruno", three, 3, 6 + 2 * .352], ["Luna", three, 3, 6], ["Rosie", cut, 3, 6]]) {
    pick(name);
    write(text);
    await flush();
    page.play.click();
    await page.make(parts);
    const wave = page.container.querySelector("#v-wave");
    assert.ok(Math.abs(Number(wave.getAttribute("aria-valuemax")) - shown) < 1e-6, `${name}: ${wave.getAttribute("aria-valuemax")}`);
    assert.equal(total(), "0:06");
  }
  // A sentence used again in another script leaves its silence behind.
  pick("Bruno");
  write("One is here.");
  const before = page.asked.length;
  page.play.click();
  await flush();
  assert.equal(page.asked.length, before);
  assert.equal(Number(page.container.querySelector("#v-wave").getAttribute("aria-valuemax")), 2);
  await page.leave();
});

// Node's own channel answers on a later turn of the loop.
const heard = () => new Promise(resolve => setTimeout(resolve, 30));

test("another card that starts to speak pauses this one, which can go on later", async t => {
  const page = making(t), other = new BroadcastChannel("tooldrawer:speaking"), said = [];
  t.after(() => other.close());
  other.onmessage = event => said.push(event.data);
  const label = () => page.play.getAttribute("aria-label");
  page.play.click();
  await page.make(3);
  await heard();
  assert.deepEqual(said, ["playing"], "says only that it started");
  assert.equal(label(), "Pause");
  other.postMessage("playing");
  await heard();
  assert.equal(label(), "Play");
  await page.make(1);
  assert.equal(label(), "Play", "more speech does not start it again");
  page.play.click();
  assert.equal(label(), "Pause");
  await page.leave();
});

test("a card still making its first words stays quiet when another one starts", async t => {
  const page = making(t), other = new BroadcastChannel("tooldrawer:speaking");
  t.after(() => other.close());
  page.play.click();
  await flush();
  other.postMessage("playing");
  await heard();
  await page.make(12);
  assert.equal(page.play.getAttribute("aria-label"), "Play");
  assert.equal(page.container.querySelector("#v-tot").textContent, "0:24", "the speech is ready to play");
  await page.leave();
});

// Replaces the script the way a person does: Edit text, type, Done.
const write = (page, text) => {
  const editor = page.container.querySelector("#v-editor"), edit = page.container.querySelector("#v-editBtn");
  edit.click();
  editor.value = text;
  editor.dispatchEvent({ type: "input" });
  edit.click();
};

test("after a fix, Play starts at the sentence that changed", async t => {
  const page = making(t), at = () => page.container.querySelector("#v-cur").textContent;
  page.play.click();
  await page.make(12);
  assert.equal(page.container.querySelector("#v-tot").textContent, "0:24");
  const before = page.asked.length;
  write(page, script.replace("number 7", "number seven"));
  page.play.click();
  await page.make(1);
  await flush();
  assert.deepEqual(page.asked.slice(before), ["This is sentence number seven of a long script."]);
  assert.equal(at(), "0:12");
  assert.equal(page.sentence(7).classList.contains("active"), true);
  assert.equal(page.container.querySelector("#v-tot").textContent, "0:24", "the whole script is still there");
  // Most of it is new: from the top.
  write(page, script.replaceAll("number", "line"));
  page.play.click();
  await page.make(3);
  assert.equal(at(), "0:00");
  await page.leave();
});

test("with several fixes, sound starts at the first one before the rest are made", async t => {
  const page = making(t);
  page.play.click();
  await page.make(12);
  const before = page.asked.length;
  write(page, script.replace("number 4", "number four").replace("number 11", "number eleven"));
  page.play.click();
  await flush();
  assert.deepEqual(page.asked.slice(before), ["This is sentence number four of a long script."]);
  await page.make(1);
  await flush();
  assert.equal(page.asked.length, before + 2, "the second fix is still being made");
  assert.equal(page.play.getAttribute("aria-label"), "Pause");
  assert.equal(page.ctx().live.size, 7, "the sound on the clock is sentences 4 to 10, not 1 to 10");
  page.draw();
  assert.equal(page.container.querySelector("#v-cur").textContent, "0:06");
  assert.equal(page.sentence(4).classList.contains("active"), true);
  await page.leave();
});

test("another voice after a take plays from the top", async t => {
  const page = making(t);
  page.play.click();
  await page.make(12);
  page.container.querySelectorAll(".key").find(key => /^George/.test(key.getAttribute("aria-label"))).click();
  write(page, script.replace("number 7", "number seven"));
  page.play.click();
  await page.make(3);
  assert.equal(page.container.querySelector("#v-cur").textContent, "0:00");
  await page.leave();
});

test("pressing a sentence before Play selects it in the raw script, and Edit text goes to the one being read", async t => {
  const page = making(t), editor = page.container.querySelector("#v-editor"), edit = page.container.querySelector("#v-editBtn");
  const text = "First line.\n\n- **Second** line here.\n- Third line here.";
  write(page, text);
  await flush();
  const chosen = () => editor.value.slice(...editor.selectionRanges.at(-1));
  press(page, 2);
  assert.equal(editor.value, text);
  assert.equal(chosen(), "**Second** line here.");
  edit.click();
  edit.click();
  assert.deepEqual(editor.selectionRanges.at(-1), [text.length, text.length], "nothing was being read");
  edit.click();
  page.play.click();
  await page.make(3);
  press(page, 3);
  await flush();
  edit.click();
  assert.equal(chosen(), "Third line here.");
  await page.leave();
});
