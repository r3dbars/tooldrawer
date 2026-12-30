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
  set("getComputedStyle", () => ({}));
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

// Like the real model, this one answers nothing when more than a second of sound comes before the voice.
const VOICE = .5, hearLate = pcm => {
  const voice = pcm.findIndex(x => x === VOICE);
  return voice >= 0 && voice <= RATE ? "Words." : "";
};
// The opening of part `n`: faint music with a click at its edge, then the voice after two seconds.
function musicBefore(pcm, n) {
  const from = n * PART * RATE + (n && 1280), voice = (n * PART + 2.3) * RATE;
  for (let i = from; i < voice; i++) pcm[i] = .0004 * Math.sin(i / 11.6);
  pcm.fill(.01, from, from + .03 * RATE);
}
const voices = pcm => pcm.map(x => x && VOICE);

test("a part that opens with faint music keeps its words, at the start and in the middle", async t => {
  const heard = [];
  const { $, choose, done } = open(t, { decode: pcm => {
    const out = voices(pcm);
    for (const n of [0, 2]) musicBefore(out, n);
    // A click at the far edge too, or the usual second try would already do.
    for (const n of [1, 3]) { out.fill(0, n * PART * RATE - 3 * RATE, n * PART * RATE - 1280); out.fill(.01, n * PART * RATE - 1600, n * PART * RATE - 1280); }
    return out;
  }, hear: (_, pcm) => { heard.push(pcm.length / RATE); return hearLate(pcm); } });
  choose(recording(4));
  await done();
  assert.equal($("#tx-output").textContent, "[00:00] Words.\n\n[00:22] Words.\n\n[00:44] Words.\n\n[01:06] Words.");
  // Parts with words are heard once: four parts, and two more tries for each of the two.
  assert.equal(heard.filter(s => s > 12).length, 8);
});

test("a missing audible part is flagged beside the words and announced without moving later times", async t => {
  let tries = 0, recover = false, silent = false;
  const { $, drop } = open(t, {
    decode(pcm) {
      // Leave the only pauses at the original cuts.
      pcm.fill(silent ? 0 : 0.001, PART * RATE + 1280, 2 * PART * RATE - 1280);
      if (!silent) pcm.fill(2 / 128, (PART + 4) * RATE, (2 * PART - 4) * RATE);
      return pcm;
    },
    hear(_, pcm) {
      if (!part(pcm)) return "";
      if (part(pcm) === 2 && !recover) { tries++; return ""; }
      return say(pcm);
    },
  });
  await drop(recording(3));
  assert.equal(tries, 4);
  assert.equal($("#tx-output").textContent, transcript(3).replace("[00:22] Part 2, 22 seconds.\n\n", ""));
  assert.match($("#tx-status").textContent, /incomplete.*00:22.*00:44/i);
  assert.equal($("#tx-gap").hidden, false);
  assert.equal($("#tx-gap").textContent, $("#tx-status").textContent);
  assert.equal($("#tx-txtBtn").disabled, false);

  recover = true;
  await drop(recording(3));
  assert.equal($("#tx-err").textContent, "");
  assert.equal($("#tx-output").textContent, transcript(3));
  assert.equal($("#tx-gap").hidden, true);
  assert.equal($("#tx-status").textContent, "Transcript ready");
  silent = true;
  await drop(recording(3));
  assert.equal($("#tx-gap").hidden, true);
  assert.equal($("#tx-status").textContent, "Transcript ready");
});

test("music without a voice still says there is no speech, after a few tries at most", async t => {
  let tries = 0;
  const { $, choose, done } = open(t, { decode: pcm => { const out = pcm.map(() => 0); musicBefore(out, 0); out.fill(.01, 5 * RATE, 5.2 * RATE); return out; },
    hear: (_, pcm) => { tries++; return hearLate(pcm); } });
  choose(recording(1));
  await done();
  assert.match($("#tx-output").textContent, /^No speech detected/);
  assert.ok(tries > 1 && tries <= 4, `${tries} tries`);
});
