// Review player Web Audio fallback: hosts whose CSP blocks blob: media
// (ChatGPT, Grok) must fall back cleanly to Web Audio without emitting a
// spurious MediaError or hiding the replay deck, while normal blob: playback
// and genuine corrupt-file errors keep working as expected.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

class FakeNode {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.attributes = {};
    this.listeners = {};
    this.classes = new Set();
    this.hidden = false;
    this.textContent = "";
    this.value = "0";
    this.max = "0";
    this.classList = {
      add: (c) => this.classes.add(c),
      remove: (c) => this.classes.delete(c),
      toggle: (c, on) => (on === undefined ? (this.classes.has(c) ? (this.classes.delete(c), false) : (this.classes.add(c), true))
        : on ? (this.classes.add(c), true) : (this.classes.delete(c), false)),
      contains: (c) => this.classes.has(c),
    };
  }
  setAttribute(k, v) { this.attributes[k] = String(v); }
  getAttribute(k) { return this.attributes[k]; }
  removeAttribute(k) { delete this.attributes[k]; }
  hasAttribute(k) { return k in this.attributes; }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  removeEventListener(type, fn) { this.listeners[type] = (this.listeners[type] || []).filter(f => f !== fn); }
  dispatch(type) {
    const event = { type, target: this, isTrusted: true, preventDefault() {} };
    for (const fn of [...(this.listeners[type] || [])]) fn(event);
    this["on" + type]?.(event);
  }
  dispatchEvent(event) {
    for (const fn of [...(this.listeners[event.type] || [])]) fn(event);
    this["on" + event.type]?.(event);
    return true;
  }
}

globalThis.document ??= { createElement: tag => new FakeNode(tag), querySelector: () => null, getElementById: () => null };
const { bindReviewPlayer } = await import("../src/ui/components/review.js");
const { diagnosticLog } = await import("../src/ui/metrics.js");

function swap(t, name, value) {
  const old = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  t.after(() => (old ? Object.defineProperty(globalThis, name, old) : delete globalThis[name]));
}

function makePlayer(t, { elapsedTime = true, playImpl } = {}) {
  const listen = new FakeNode("div");
  listen.hidden = true;
  const audio = Object.assign(new FakeNode("audio"), {
    paused: true,
    ended: false,
    currentTime: 0,
    playbackRate: 1,
    error: null,
    _src: "",
    loads: 0,
    pauses: 0,
    plays: 0,
    removeAttribute(k) {
      delete this.attributes[k];
      if (k === "src") this._src = "";
    },
    load() { this.loads++; },
    pause() {
      this.pauses++;
      if (!this.paused) {
        this.paused = true;
        this.dispatch("pause");
      }
    },
    play() {
      this.plays++;
      if (playImpl) return playImpl(this);
      this.paused = false;
      this.ended = false;
      this.dispatch("play");
      return Promise.resolve();
    },
  });
  Object.defineProperty(audio, "src", {
    get() { return this._src; },
    set(v) { this._src = v; this.attributes.src = v; },
    configurable: true,
  });
  const play = new FakeNode("button");
  const seek = new FakeNode("input");
  // Both value and valueAsNumber use the same min=0 range constraints.
  let position = 0;
  Object.defineProperty(seek, "value", {
    get() { return String(position); },
    set(v) {
      const bounded = Math.max(0, Math.min(Number(v), Number(this.max)));
      if (this.step === "any") position = bounded;
      else {
        const step = Number(this.step) || 1;
        position = Math.min(Math.round(bounded / step), Math.floor(this.max / step)) * step;
      }
    },
  });
  Object.defineProperty(seek, "valueAsNumber", {
    get() { return position; },
    set(v) { this.value = v; },
  });
  const clock = new FakeNode("span");
  const canvas = new FakeNode("canvas");
  canvas.getContext = () => null;
  listen.querySelector = (sel) => ({ audio, button: play, input: seek, span: clock, canvas })[sel];

  let rafSeq = 0;
  const rafs = new Map();
  swap(t, "requestAnimationFrame", fn => { const id = ++rafSeq; rafs.set(id, fn); return id; });
  swap(t, "cancelAnimationFrame", id => { rafs.delete(id); });
  const flushRaf = () => {
    const fns = [...rafs.values()];
    rafs.clear();
    for (const fn of fns) fn(performance.now());
  };

  const created = [], revoked = [];
  const origCreate = URL.createObjectURL, origRevoke = URL.revokeObjectURL;
  URL.createObjectURL = () => { const u = `blob:review-${created.length + 1}`; created.push(u); return u; };
  URL.revokeObjectURL = (u) => { revoked.push(u); };
  t.after(() => { URL.createObjectURL = origCreate; URL.revokeObjectURL = origRevoke; });

  const shown = [];
  const bound = bindReviewPlayer(listen, (m) => shown.push(m), elapsedTime);
  return { listen, audio, play, seek, clock, shown, bound, created, revoked, flushRaf };
}

function fakeAudioContext(t, { duration = 11, decodeError = null, resumeError = null } = {}) {
  const contexts = [];
  class FakeAudioContext {
    constructor() {
      this.state = "suspended";
      this.currentTime = 0;
      this.destination = { kind: "dest" };
      this.resumes = 0;
      this.decodes = 0;
      this.sources = [];
      contexts.push(this);
    }
    resume() {
      this.resumes++;
      if (resumeError) return Promise.reject(resumeError);
      this.state = "running";
      return Promise.resolve();
    }
    async decodeAudioData() {
      this.decodes++;
      if (decodeError) throw decodeError;
      return { duration, sampleRate: 16000, numberOfChannels: 1, length: Math.round(duration * 16000) };
    }
    createBufferSource() {
      const src = {
        buffer: null,
        playbackRate: { value: 1 },
        connected: false,
        startedAt: null,
        stopped: false,
        disconnected: false,
        onended: null,
        connect() { this.connected = true; },
        disconnect() { this.disconnected = true; },
        start(when, offset) { this.startedAt = { when, offset }; },
        stop() { this.stopped = true; },
      };
      this.sources.push(src);
      return src;
    }
  }
  swap(t, "AudioContext", FakeAudioContext);
  return contexts;
}

const flush = () => new Promise(r => setTimeout(r, 0));

test("blob-blocked CSP MediaError falls back to Web Audio without reporting an error or hiding the deck", async (t) => {
  const contexts = fakeAudioContext(t, { duration: 11 });
  // Compact chat mode uses remaining-time countdown (elapsedTime = false).
  const { listen, audio, play, seek, clock, shown, bound, created, revoked, flushRaf } = makePlayer(t, { elapsedTime: false });
  const events = [];
  bound.audio.addEventListener("play", () => events.push("play"));
  bound.audio.addEventListener("pause", () => events.push(bound.audio.ended ? "pause:ended" : "pause"));
  bound.audio.addEventListener("ended", () => events.push("ended"));

  const mark = diagnosticLog().length;
  bound.load(new Blob([new Uint8Array([82, 73, 70, 70])], { type: "audio/wav" }), 11);
  assert.equal(listen.hidden, false);
  assert.equal(created.length, 1);

  // Host CSP blocks blob: media right after load (MEDIA_ERR_SRC_NOT_SUPPORTED = 4).
  audio.error = { code: 4, message: "MEDIA_ELEMENT_ERROR: Format error" };
  audio.onerror();

  // No MediaError reported, deck stays visible, blob URL revoked cleanly, no AudioContext created before tap.
  const playbackErrors = diagnosticLog().slice(mark).filter(e => e.event === "error" && e.action === "playback");
  assert.deepEqual(playbackErrors, []);
  assert.deepEqual(shown, []);
  assert.equal(listen.hidden, false);
  assert.deepEqual(revoked, [created[0]]);
  assert.equal(audio.hasAttribute("src"), false);
  assert.equal(bound.audio.hasAttribute("src"), true);
  assert.equal(contexts.length, 0, "AudioContext stays lazy until the user taps Play");
  assert.equal(clock.textContent, "0:11");

  // Tap Play: AudioContext resumes synchronously inside click, decodes once, plays from 0.
  play.onclick();
  assert.equal(contexts.length, 1);
  assert.equal(contexts[0].resumes, 1);
  await flush();
  assert.equal(contexts[0].decodes, 1);
  assert.equal(contexts[0].sources.length, 1);
  assert.deepEqual(contexts[0].sources[0].startedAt, { when: 0, offset: 0 });
  assert.equal(bound.audio.paused, false);
  assert.equal(play.classList.contains("playing"), true);
  assert.equal(play.getAttribute("aria-label"), "Pause recording");
  assert.deepEqual(events, ["play"]);

  // Advance Web Audio clock and tick rAF: countdown clock and slider update.
  contexts[0].currentTime = 3.2;
  flushRaf();
  assert.equal(Math.round(bound.audio.currentTime * 10) / 10, 3.2);
  assert.equal(clock.textContent, "0:07");
  assert.equal(seek.getAttribute("aria-valuetext"), "0:03 of 0:11");

  // Seek forward +5s via ArrowRight while playing: restarts source at new offset without spurious pause/play.
  bound.audio.playbackRate = 1.5;
  seek.onkeydown({ key: "ArrowRight", preventDefault() {}, repeat: false });
  assert.equal(contexts[0].sources[0].stopped, true);
  assert.equal(contexts[0].sources.length, 2);
  assert.equal(contexts[0].sources[1].playbackRate.value, 1.5);
  assert.equal(Math.round(contexts[0].sources[1].startedAt.offset * 10) / 10, 8.2);
  assert.deepEqual(events, ["play"]);
  assert.equal(seek.getAttribute("aria-valuetext"), "0:08 of 0:11");

  // Pause via external audio.pause() (as transcribe.js pauseReplay does on tab switch or new recording).
  contexts[0].currentTime = 4.2; // +1s since seek
  bound.audio.pause();
  assert.equal(bound.audio.paused, true);
  assert.equal(Math.round(bound.audio.currentTime * 10) / 10, 9.7);
  assert.equal(play.classList.contains("playing"), false);
  assert.equal(play.getAttribute("aria-label"), "Play recording");
  assert.deepEqual(events, ["play", "pause"]);

  // Resume: reuses decoded AudioBuffer without re-decoding.
  play.onclick();
  await flush();
  assert.equal(contexts[0].decodes, 1, "reuses decoded AudioBuffer");
  assert.equal(contexts[0].sources.length, 3);
  assert.equal(Math.round(contexts[0].sources[2].startedAt.offset * 10) / 10, 9.7);
  assert.equal(contexts[0].sources[2].playbackRate.value, 1.5);
  assert.deepEqual(events, ["play", "pause", "play"]);

  // Natural end: emits pause (with audio.ended === true) then ended, matching HTMLMediaElement.
  contexts[0].sources[2].onended();
  assert.equal(bound.audio.paused, true);
  assert.equal(bound.audio.ended, true);
  assert.deepEqual(events, ["play", "pause", "play", "pause:ended", "ended"]);

  // Playing again after ended rewinds to 0.
  play.onclick();
  await flush();
  assert.equal(contexts[0].sources[3].startedAt.offset, 0);
  assert.equal(bound.audio.ended, false);

  // clearAudio stops playback and hides the deck.
  bound.clearAudio();
  assert.equal(contexts[0].sources[3].stopped, true);
  assert.equal(bound.audio.paused, true);
  assert.equal(listen.hidden, true);
  assert.deepEqual(diagnosticLog().slice(mark).filter(e => e.event === "error" && e.action === "playback"), []);
});

for (const estimate of [4, 12]) {
  test(`review arrows and clock use the decoded 7.005 seconds after a ${estimate}-second estimate`, async t => {
    fakeAudioContext(t, { duration: 7.005 });
    const { bound, audio, seek, play, clock } = makePlayer(t);
    bound.load(new Blob(["clip"]), estimate);
    audio.error = { code: 4 };
    audio.onerror();
    await bound.audio.play();
    assert.equal(Number(seek.max), 7.005);
    assert.equal(seek.getAttribute("aria-valuetext"), "0:00 of 0:07");

    const press = key => seek.dispatchEvent({ type: "keydown", key, preventDefault() {} });
    press("ArrowRight");
    press("ArrowRight");
    assert.equal(seek.valueAsNumber, 7.005);
    assert.equal(bound.audio.currentTime, 7.005);
    assert.equal(bound.audio.ended, true);
    assert.equal(play.getAttribute("aria-label"), "Play recording");
    assert.equal(clock.textContent, "0:07 / 0:07");
    assert.equal(seek.getAttribute("aria-valuetext"), "0:07 of 0:07");

    press("ArrowLeft");
    press("ArrowLeft");
    assert.equal(bound.audio.currentTime, 0);
    assert.equal(bound.audio.ended, false);
    assert.equal(seek.getAttribute("aria-valuetext"), "0:00 of 0:07");
    bound.clearAudio();
  });
}

test("NotSupportedError on play() falls back to Web Audio seamlessly", async (t) => {
  const contexts = fakeAudioContext(t, { duration: 6 });
  const { listen, play, bound, shown } = makePlayer(t, {
    playImpl: () => Promise.reject(new DOMException("The element has no supported sources.", "NotSupportedError")),
  });
  const mark = diagnosticLog().length;
  bound.load(new Blob([new Uint8Array(16)], { type: "audio/wav" }), 6);
  play.onclick();
  await flush();
  assert.equal(contexts.length, 1);
  assert.equal(bound.audio.paused, false);
  assert.equal(listen.hidden, false);
  assert.deepEqual(shown, []);
  assert.deepEqual(diagnosticLog().slice(mark).filter(e => e.event === "error" && e.action === "playback"), []);
  bound.clearAudio();
});

for (const action of ["pause", "replace", "clear"]) {
  test(`a late native playback failure after ${action} cannot start another recording or report a stale error`, async t => {
    const contexts = fakeAudioContext(t);
    const pending = Promise.withResolvers();
    const { play, bound, shown, audio } = makePlayer(t, { playImpl: () => pending.promise });
    bound.load(new Blob(["first"]), 6);
    play.onclick();
    if (action === "pause") bound.audio.pause();
    if (action === "replace") bound.load(new Blob(["second"]), 4);
    if (action === "clear") bound.clearAudio();
    pending.reject(new DOMException("Cannot play this type", "NotSupportedError"));
    await flush();
    assert.equal(contexts.length, 0, "a stale Play must not start Web Audio");
    assert.equal(bound.audio.paused, true);
    assert.deepEqual(shown, []);
    if (action === "replace") assert.equal(audio.src, "blob:review-2");
  });
}

test("genuine corrupt files still report playback errors and behave cleanly", async (t) => {
  // Case 1: MEDIA_ERR_DECODE (code 3) falls back lazily to Web Audio (so .mov AAC
  // containers can recover via mp4AudioToAdts); corrupt bytes still report on Play.
  const contexts1 = fakeAudioContext(t, { decodeError: new DOMException("Corrupt MP3 frames", "DataError") });
  const p1 = makePlayer(t);
  const mark1 = diagnosticLog().length;
  p1.bound.load(new Blob([new Uint8Array([1, 2, 3])], { type: "audio/mpeg" }), 5);
  p1.audio.error = { code: 3, message: "MEDIA_ERR_DECODE" };
  p1.audio.onerror();
  assert.equal(p1.listen.hidden, false);
  assert.equal(contexts1.length, 0, "AudioContext stays lazy until Play");
  p1.play.onclick();
  await flush();
  const errs1 = diagnosticLog().slice(mark1).filter(e => e.event === "error" && e.action === "playback");
  assert.equal(errs1.length, 1);
  assert.equal(errs1[0].fields.err_name, "DataError");
  assert.deepEqual(p1.shown, ["Could not play this recording."]);
  assert.equal(p1.bound.audio.paused, true);

  // Case 2: MEDIA_ERR_SRC_NOT_SUPPORTED (code 4) on corrupt bytes -> Web Audio decode fails on Play -> reports EncodingError.
  fakeAudioContext(t, { decodeError: new DOMException("Unable to decode audio data", "EncodingError") });
  const p2 = makePlayer(t);
  const mark2 = diagnosticLog().length;
  p2.bound.load(new Blob(["not audio"], { type: "audio/wav" }), 5);
  p2.audio.error = { code: 4, message: "MEDIA_ERR_SRC_NOT_SUPPORTED" };
  p2.audio.onerror();
  assert.equal(p2.listen.hidden, false);
  p2.play.onclick();
  await flush();
  const errs2 = diagnosticLog().slice(mark2).filter(e => e.event === "error" && e.action === "playback");
  assert.equal(errs2.length, 1);
  assert.equal(errs2[0].fields.err_name, "EncodingError");
  assert.deepEqual(p2.shown, ["Could not play this recording."]);
  assert.equal(p2.bound.audio.paused, true);

  // Case 3: Mid-playback error after loadedmetadata reports immediately without fallback.
  const p3 = makePlayer(t);
  const mark3 = diagnosticLog().length;
  p3.bound.load(new Blob([new Uint8Array(16)], { type: "audio/wav" }), 5);
  p3.audio.onloadedmetadata();
  p3.audio.error = { code: 4, message: "Stream broken" };
  p3.audio.onerror();
  const errs3 = diagnosticLog().slice(mark3).filter(e => e.event === "error" && e.action === "playback");
  assert.equal(errs3.length, 1);
  assert.equal(p3.listen.hidden, true);
});

test("normal blob-allowed playback uses native <audio> without constructing AudioContext", async (t) => {
  const contexts = fakeAudioContext(t);
  const { audio, play, bound } = makePlayer(t);
  bound.load(new Blob([new Uint8Array(16)], { type: "audio/wav" }), 8);
  audio.onloadedmetadata();
  play.onclick();
  await flush();
  assert.equal(audio.plays, 1);
  assert.equal(bound.audio.paused, false);
  assert.equal(contexts.length, 0);
  bound.clearAudio();
});

test("stale in-flight decode from recording A never overwrites recording B or its decode state", async (t) => {
  const pending = [];
  const sources = [];
  class DeferredAudioContext {
    constructor() {
      this.state = "running";
      this.currentTime = 0;
      this.destination = { kind: "dest" };
    }
    resume() { return Promise.resolve(); }
    decodeAudioData(buf) {
      const tag = new Uint8Array(buf)[0];
      return new Promise((resolve, reject) => pending.push({ tag, resolve, reject }));
    }
    createBufferSource() {
      const src = {
        buffer: null,
        playbackRate: { value: 1 },
        onended: null,
        connect() {},
        disconnect() {},
        start(when, offset) { this.startedAt = { when, offset }; },
        stop() { this.stopped = true; },
      };
      sources.push(src);
      return src;
    }
  }
  swap(t, "AudioContext", DeferredAudioContext);

  const { audio, play, bound, shown } = makePlayer(t);
  const mark = diagnosticLog().length;

  // Load recording A (tag=1), hit CSP blob block, start Play (decode A stays in flight).
  bound.load(new Blob([new Uint8Array([1, 2, 3, 4])], { type: "audio/wav" }), 5);
  audio.error = { code: 4, message: "CSP blocked" };
  audio.onerror();
  play.onclick();
  await flush();
  assert.equal(pending.length, 1);
  assert.equal(pending[0].tag, 1);

  // Load recording B (tag=2) before A finishes decoding, hit CSP blob block.
  bound.load(new Blob([new Uint8Array([2, 2, 3, 4])], { type: "audio/wav" }), 9);
  audio.error = { code: 4, message: "CSP blocked" };
  audio.onerror();

  // Resolve stale decode A: must NOT overwrite B's buffer or start playing A.
  const bufA = { duration: 5, tag: "A" };
  pending[0].resolve(bufA);
  await flush();
  assert.equal(sources.length, 0, "stale decode A must not start playback after B loaded");
  assert.equal(bound.audio.paused, true);

  // Tap Play on B: must decode B (not reuse A's buffer) and play B's buffer.
  play.onclick();
  await flush();
  assert.equal(pending.length, 2);
  assert.equal(pending[1].tag, 2);
  const bufB = { duration: 9, tag: "B" };
  pending[1].resolve(bufB);
  await flush();
  assert.equal(sources.length, 1);
  assert.equal(sources[0].buffer, bufB);
  assert.equal(bound.audio.paused, false);

  // Second race: slow failing decode C must not clear in-flight decode D.
  bound.load(new Blob([new Uint8Array([3, 0, 0, 0])], { type: "audio/wav" }), 4);
  audio.error = { code: 4, message: "CSP blocked" };
  audio.onerror();
  play.onclick();
  await flush();
  assert.equal(pending.length, 3);
  assert.equal(pending[2].tag, 3);

  bound.load(new Blob([new Uint8Array([4, 0, 0, 0])], { type: "audio/wav" }), 7);
  audio.error = { code: 4, message: "CSP blocked" };
  audio.onerror();
  play.onclick();
  await flush();
  assert.equal(pending.length, 4);
  assert.equal(pending[3].tag, 4);

  // Reject stale C while D is still decoding; D's decode must stay intact and succeed.
  pending[2].reject(new DOMException("late failure", "EncodingError"));
  await flush();
  assert.deepEqual(shown, [], "stale rejection from C must not surface an error on D");
  const bufD = { duration: 7, tag: "D" };
  pending[3].resolve(bufD);
  await flush();
  assert.equal(sources.length, 2);
  assert.equal(sources[1].buffer, bufD);

  // Reload the same Blob after another input. Only the latest decode owns the cache.
  for (const fail of [false, true]) {
    const file = new Blob(["a"]);
    const start = async () => {
      bound.load(file, 5);
      audio.error = { code: 4 };
      audio.onerror();
      play.onclick();
      await flush();
      return pending.at(-1);
    };
    const old = await start();
    bound.load(new Blob(["b"]), 7);
    const current = await start();
    const count = sources.length;
    if (fail) old.reject(new DOMException("late failure", "EncodingError"));
    else old.resolve({ duration: 5 });
    await flush();
    bound.audio.pause();
    play.onclick();
    await flush();
    assert.equal(sources.length, count, "wait for the current decode");
    assert.equal(pending.at(-1), current, "resume must reuse the current decode");
    const buffer = { duration: 5 };
    current.resolve(buffer);
    await flush();
    assert.equal(sources.at(-1).buffer, buffer);
    assert.deepEqual(shown, []);
  }

  // Stray post-clear error event (after src attribute was removed) must be ignored.
  bound.clearAudio();
  audio.error = { code: 4, message: "Empty src attribute" };
  audio.onerror();
  assert.deepEqual(diagnosticLog().slice(mark).filter(e => e.event === "error" && e.action === "playback"), []);
});

test("arrow seeks stay within zero and sub-step recordings and reset on replacement", t => {
  const { audio, seek, bound } = makePlayer(t);
  const press = key => seek.onkeydown({ key, preventDefault() {} });
  for (const duration of [0, 0.003, 12]) {
    bound.load(new Blob(["sample"]), duration);
    press("ArrowRight");
    assert.equal(audio.currentTime, Math.min(5, duration));
    assert.equal(seek.valueAsNumber, audio.currentTime);
    press("ArrowLeft");
    assert.equal(audio.currentTime, 0);
  }
  bound.clearAudio();
});

test("arrow seeks use a sub-step duration discovered by Web Audio", async t => {
  fakeAudioContext(t, { duration: 0.004 });
  const { audio, play, seek, bound } = makePlayer(t);
  bound.load(new Blob(["sample"]), 0);
  audio.error = { code: 4 };
  audio.dispatch("error");
  play.onclick();
  await flush();
  seek.onkeydown({ key: "ArrowRight", preventDefault() {} });
  assert.equal(bound.audio.currentTime, 0.004);
  assert.equal(bound.audio.ended, true);
  bound.clearAudio();
});

test("timestamp seek before first Play on readyState 0 (iOS Safari) applies once metadata loads", async (t) => {
  const { audio, play, seek, bound } = makePlayer(t);
  audio.readyState = 0;
  let assignedTime = 0;
  Object.defineProperty(audio, "currentTime", {
    get() { return assignedTime; },
    set(v) {
      if (this.readyState === 0) throw new DOMException("InvalidStateError", "InvalidStateError");
      assignedTime = v;
    },
    configurable: true,
  });

  bound.load(new Blob([new Uint8Array(16)], { type: "audio/wav" }), 90);
  // Simulate clicking [01:05] before first Play while readyState === 0.
  assert.doesNotThrow(() => { bound.audio.currentTime = 65; });
  assert.equal(seek.valueAsNumber, 65);
  assert.equal(bound.audio.currentTime, 65);
  assert.equal(assignedTime, 0, "native currentTime waits until metadata loads");

  play.onclick();
  audio.readyState = 1;
  audio.onloadedmetadata();
  await flush();
  assert.equal(assignedTime, 65, "pending seek applied on loadedmetadata");
  assert.equal(bound.audio.currentTime, 65);
  assert.equal(bound.audio.paused, false);
  bound.clearAudio();
});

test("timestamp seek before lazy NotSupportedError fallback starts Web Audio at clicked time", async (t) => {
  const contexts = fakeAudioContext(t, { duration: 90 });
  const { audio, play, seek, bound } = makePlayer(t, {
    playImpl: () => Promise.reject(new DOMException("The element has no supported sources.", "NotSupportedError")),
  });
  audio.readyState = 0;

  bound.load(new Blob([new Uint8Array(16)], { type: "audio/wav" }), 90);
  bound.audio.currentTime = 42;
  assert.equal(seek.valueAsNumber, 42);
  play.onclick();
  await flush();
  assert.equal(contexts.length, 1);
  assert.equal(contexts[0].sources.length, 1);
  assert.equal(contexts[0].sources[0].startedAt.offset, 42);
  assert.equal(bound.audio.paused, false);
  bound.clearAudio();
});

test("MEDIA_ERR_DECODE recovers .mov AAC via mp4AudioToAdts without eager slice(0)", async (t) => {
  const movBytes = readFileSync(new URL("./fixtures/camera-clip.mov", import.meta.url));
  const decodedInputs = [];
  const sources = [];
  class MovAudioContext {
    constructor() {
      this.state = "running";
      this.currentTime = 0;
      this.destination = { kind: "dest" };
    }
    resume() { return Promise.resolve(); }
    async decodeAudioData(buf) {
      const bytes = new Uint8Array(buf);
      decodedInputs.push(bytes.slice(0, 2));
      // First attempt (raw .mov container) fails like WebKit; ADTS fallback (0xff 0xf1) succeeds.
      if (bytes[0] !== 0xff) throw new DOMException("Unable to decode audio data", "EncodingError");
      return { duration: 2, sampleRate: 16000, numberOfChannels: 1, length: 32000 };
    }
    createBufferSource() {
      const src = {
        buffer: null,
        playbackRate: { value: 1 },
        onended: null,
        connect() {},
        disconnect() {},
        start(when, offset) { this.startedAt = { when, offset }; },
        stop() { this.stopped = true; },
      };
      sources.push(src);
      return src;
    }
  }
  swap(t, "AudioContext", MovAudioContext);

  const blob = new Blob([movBytes], { type: "video/quicktime" });
  let arrayBufferCalls = 0;
  let sliceCalls = 0;
  const origArrayBuffer = blob.arrayBuffer.bind(blob);
  blob.arrayBuffer = async () => {
    arrayBufferCalls++;
    const buf = await origArrayBuffer();
    const origSlice = buf.slice.bind(buf);
    buf.slice = (...args) => { sliceCalls++; return origSlice(...args); };
    return buf;
  };

  const { listen, audio, play, bound, shown } = makePlayer(t);
  bound.load(blob, 2);
  audio.error = { code: 3, message: "MEDIA_ERR_DECODE" };
  audio.onerror();
  assert.equal(listen.hidden, false, "player stays visible for Web Audio fallback");

  play.onclick();
  await flush();
  assert.equal(sliceCalls, 0, "never eagerly clones ArrayBuffer before decodeAudioData");
  assert.equal(arrayBufferCalls, 2, "re-reads Blob only inside catch fallback for mp4AudioToAdts");
  assert.equal(decodedInputs.length, 2);
  assert.equal(decodedInputs[1][0], 0xff);
  assert.equal(sources.length, 1);
  assert.equal(bound.audio.paused, false);
  assert.deepEqual(shown, []);
  bound.clearAudio();
});

test("decodeBlob happy path reads Blob once with zero eager ArrayBuffer cloning", async (t) => {
  const contexts = fakeAudioContext(t, { duration: 4 });
  const blob = new Blob([new Uint8Array([82, 73, 70, 70, 0, 0, 0, 0])], { type: "audio/wav" });
  let arrayBufferCalls = 0;
  let sliceCalls = 0;
  const origArrayBuffer = blob.arrayBuffer.bind(blob);
  blob.arrayBuffer = async () => {
    arrayBufferCalls++;
    const buf = await origArrayBuffer();
    const origSlice = buf.slice.bind(buf);
    buf.slice = (...args) => { sliceCalls++; return origSlice(...args); };
    return buf;
  };

  const { audio, play, bound } = makePlayer(t);
  bound.load(blob, 4);
  audio.error = { code: 4, message: "CSP blocked" };
  audio.onerror();
  play.onclick();
  await flush();
  assert.equal(contexts.length, 1);
  assert.equal(arrayBufferCalls, 1, "Blob read once on happy path");
  assert.equal(sliceCalls, 0, "no eager ArrayBuffer.slice(0) copy");
  bound.clearAudio();
});
