// A long recording through the real Speech to Text panel and the real engine.
// Only the page, the audio decoder and the speech workers are stand-ins, so the
// tests hold whichever file the job lives in.
import test from "node:test";
import assert from "node:assert/strict";
import { models } from "../src/tools/model-manifest.js";
import { createTranscribeTool } from "../src/tools/transcribe.js";
import { onDiagnostic } from "../src/ui/metrics.js";
import { Element } from "./helpers.mjs";
import { checkReports } from "./reports.mjs";

const RATE = 16000, MODEL = "moonshine-tiny-ONNX", PART = 22;
const SAVED = Object.keys(models[MODEL].files).map(file => ({ url: `https://huggingface.co/onnx-community/${MODEL}/resolve/main/${file}` }));

// Parts of 22 seconds with 0.16 seconds of silence between them, where the panel
// cuts. Every other sample is its part's number, one byte each.
function recording(parts) {
  const bytes = new Int8Array(parts * PART * RATE);
  for (let i = 0; i < parts; i++) bytes.fill(i + 1, i * PART * RATE + 1280, (i + 1) * PART * RATE - 1280);
  return new File([bytes], "meeting.wav", { type: "audio/wav" });
}
const part = pcm => Math.round(pcm[pcm.length >> 1] * 128);
const say = pcm => `Part ${part(pcm)}, ${Math.round(pcm.length / RATE)} seconds.`;
const transcript = parts => Array.from({ length: parts }, (_, i) =>
  `[0${Math.floor(i * PART / 60)}:${String(i * PART % 60).padStart(2, "0")}] Part ${i + 1}, ${PART} seconds.`).join("\n\n");

const until = async (check, what) => {
  for (const end = Date.now() + 20000; !check() && Date.now() < end;) await new Promise(resolve => setTimeout(resolve, 1));
  assert.ok(check(), what);
};

// hear(worker, pcm) is what a speech worker answers, and when. decode(pcm) may
// hold or change what the browser decodes. chat is what the panel gets from a chat app.
function open(t, { hear = (_, pcm) => say(pcm), decode = pcm => pcm, chat }) {
  let tool;
  t.after(() => tool.dispose()); // Before the page goes away.
  const workers = [];
  class Worker {
    constructor() { workers.push(this); queueMicrotask(() => this.reply({ started: true })); }
    reply(data) { if (!this.stopped) this.onmessage({ data }); }
    async postMessage({ input }) {
      if (!input?.length) return void this.reply({ result: {} }); // Only loads the model.
      this.hearing = part(input);
      try { this.reply({ result: { text: await hear(this, input) } }); }
      catch (error) { this.reply({ error: error.message }); }
    }
    terminate() { this.stopped = true; }
  }
  const set = (name, value) => {
    const old = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
    t.after(() => old ? Object.defineProperty(globalThis, name, old) : delete globalThis[name]);
  };
  set("Worker", Worker);
  set("navigator", { userAgent: "", platform: "", maxTouchPoints: 0, hardwareConcurrency: 8, deviceMemory: 8 });
  set("caches", { open: async () => ({ keys: async () => SAVED }) });
  set("document", { createElement: tag => new Element(tag), hasFocus: () => false });
  set("cancelAnimationFrame", () => {});
  set("OfflineAudioContext", class {
    async decodeAudioData(buffer) {
      const bytes = new Int8Array(buffer), read = new Float32Array(bytes.length);
      for (let i = 0; i < read.length; i++) read[i] = bytes[i] / 128;
      const pcm = await decode(read);
      return { length: pcm.length, numberOfChannels: 1, getChannelData: () => pcm };
    }
  });
  checkReports(t, "transcribe");
  const container = new Element("main"), $ = selector => container.querySelector(selector);
  tool = createTranscribeTool({ container, isStandalone: () => true, browserLink: () => new Element("a"), ...chat });
  return {
    $, workers,
    choose(file) { $("#tx-file").files = [file]; $("#tx-file").onchange(); },
    drop: file => tool.acceptFiles([file], { via: "drop" }),
    done: () => until(() => !tool.modelBusy, "the job never ended"),
  };
}

test("helpers share a long recording, and the transcript reads in order whoever finishes first", async t => {
  const heard = [], others = Promise.withResolvers();
  const { $, workers, choose, done } = open(t, { hear: async (_, pcm) => {
    if (pcm.length < 12 * RATE) return say(pcm); // The preview of the opening.
    heard.push(part(pcm));
    if (heard.length === 5) others.resolve();
    if (part(pcm) === 1) await others.promise;
    return say(pcm);
  } });
  choose(recording(5));
  await done();
  assert.equal(workers.length, 3);
  assert.deepEqual(heard.sort(), [1, 2, 3, 4, 5], "every part is heard once");
  assert.equal($("#tx-output").textContent, transcript(5));
});

test("a dropped recording becomes a transcript", async t => {
  const { $, drop, done } = open(t, {});
  drop(recording(1));
  await done();
  assert.equal($("#tx-output").textContent, "Part 1, 22 seconds.");
});

test("a helper that fails gives its part back", async t => {
  const failed = [], both = Promise.withResolvers();
  const { $, workers, choose, done } = open(t, { hear: async (worker, pcm) => {
    if (worker === workers[0]) { await both.promise; return say(pcm); }
    if (failed.push(part(pcm)) === 2) both.resolve();
    throw new Error("The helper stopped");
  } });
  choose(recording(5));
  await done();
  assert.deepEqual(failed, [1, 2]);
  assert.equal($("#tx-output").textContent, transcript(5));
});

test("text heard in an opening that decodes differently is dropped, even when it comes late", async t => {
  // The first tenth of a big file is decoded on its own, and in some formats
  // gives other samples. Here it holds two parts numbered 100. One has its text
  // before the whole file is decoded, the other after the panel starts over.
  const old = [], again = Promise.withResolvers(), whole = 13 * PART * RATE;
  const { $, choose, done } = open(t, {
    hear: async (_, pcm) => {
      const text = say(pcm);
      if (text === "Part 100, 25 seconds." && old.push(text) === 2) await again.promise;
      if (text === "Part 1, 22 seconds.") again.resolve();
      if (text === "Part 2, 22 seconds.") await again.promise.then(() => new Promise(setImmediate));
      return text;
    },
    decode: async pcm => {
      if (pcm.length < whole) return new Float32Array(60 * RATE).fill(100 / 128);
      await until(() => old.length === 2 && $("#tx-draft").textContent === "[00:00] Part 100, 25 seconds.", "the opening was never heard");
      return pcm;
    },
  });
  choose(recording(13));
  await done();
  assert.equal($("#tx-output").textContent, transcript(13));
});

for (const [end, act] of [
  ["Cancel", ({ $ }) => $("#tx-cancel").click()],
  ["a failed model", ({ workers }) => workers[0].reply({ error: "The model stopped" })],
]) test(end + " stops every worker of a long recording", async t => {
  const panel = open(t, { hear: () => new Promise(() => {}) }), { $, workers, choose, done } = panel;
  choose(recording(5));
  await until(() => workers.length === 3 && workers.every(w => w.hearing), "the helpers never started");
  act(panel);
  await done();
  assert.deepEqual(workers.map(w => !!w.stopped), [true, true, true]);
  assert.equal($("#tx-output").textContent, "");
  assert.equal($("#tx-pickBtn").disabled, false, "another file can be chosen");
});

test("a transcript the chat refuses says so and can be sent again", async t => {
  const events = [], sent = [];
  t.after(onDiagnostic(event => events.push(event)));
  const { $, choose, done } = open(t, { chat: { isConnected: () => true, onSendToHost: async message => { sent.push(message.structured.transcript); return false; } } });
  choose(recording(1));
  await done();
  $("#tx-sendBtn").click();
  await until(() => !$("#tx-sendBtn").disabled, "Send to chat never came back");
  assert.deepEqual(sent, ["Part 1, 22 seconds."]);
  assert.match($("#tx-err").textContent, /Could not send to chat/);
  assert.deepEqual(events.filter(event => event.event === "error"), [], "app.js sends it and reports the real cause");
});
