import assert from "node:assert/strict";
import test from "node:test";
import { SAMPLE_RATE } from "../src/tools/identify-speakers/core.js";
import { installPcmFallbackPlayer } from "../src/tools/identify-speakers/player.js";

function createHarness({ initialState = "suspended", deferResume = false, durationSec = 4 } = {}) {
  const contexts = [];
  const events = [];
  const cleanups = [];
  const listeners = new Map();

  class MockAudioContext {
    constructor() {
      this.state = initialState;
      this.currentTime = 10;
      this.destination = {};
      this.sources = [];
      this.resumes = [];
      this.suspendCalls = 0;
      this.closeCalls = 0;
      contexts.push(this);
    }

    createBuffer(channels, length, rate) {
      return { channels, length, rate, copyToChannel() {} };
    }

    createBufferSource() {
      const node = {
        playbackRate: { value: 1 },
        buffer: null,
        onended: null,
        startedAt: null,
        startedWhen: null,
        stopped: false,
        disconnected: false,
        connect() {},
        disconnect() {
          this.disconnected = true;
        },
        start(when, offset) {
          this.startedWhen = when;
          this.startedAt = offset;
        },
        stop() {
          this.stopped = true;
        },
        triggerEnded() {
          this.onended?.();
        },
      };
      this.sources.push(node);
      return node;
    }

    resume() {
      if (!deferResume) {
        if (this.state !== "closed") this.state = "running";
        return Promise.resolve();
      }
      return new Promise((resolve, reject) => {
        this.resumes.push({
          resolve: () => {
            if (this.state !== "closed") this.state = "running";
            resolve();
          },
          reject,
        });
      });
    }

    suspend() {
      this.suspendCalls++;
      if (this.state !== "closed") this.state = "suspended";
      return Promise.resolve();
    }

    close() {
      this.closeCalls++;
      this.state = "closed";
      return Promise.resolve();
    }
  }

  const prevAudioCtx = globalThis.AudioContext;
  const prevWebkitAudioCtx = globalThis.webkitAudioContext;
  globalThis.AudioContext = MockAudioContext;
  delete globalThis.webkitAudioContext;

  const media = {
    dataset: {},
    controls: true,
    removeAttribute() {},
    load() {},
    addEventListener(type, fn, opts) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push({ fn, once: Boolean(opts?.once) });
    },
    dispatch(type) {
      events.push(type);
      const list = listeners.get(type);
      if (!list?.length) return;
      for (const entry of [...list]) {
        if (entry.once) {
          const idx = list.indexOf(entry);
          if (idx !== -1) list.splice(idx, 1);
        }
        entry.fn({ type });
      }
    },
  };

  // Silent zero-filled buffer: tests playback state transitions without generating sound.
  const silentPcm = new Float32Array(SAMPLE_RATE * durationSec);
  const installed = installPcmFallbackPlayer(
    { cleanup: (fn) => cleanups.push(fn) },
    media,
    silentPcm,
    SAMPLE_RATE,
  );
  assert.equal(installed, true);

  return {
    media,
    events,
    contexts,
    get ctx() {
      return contexts.at(-1) ?? null;
    },
    cleanup() {
      for (const fn of cleanups.splice(0)) fn();
    },
    restore() {
      for (const fn of cleanups.splice(0)) fn();
      if (prevAudioCtx === undefined) delete globalThis.AudioContext;
      else globalThis.AudioContext = prevAudioCtx;
      if (prevWebkitAudioCtx === undefined) delete globalThis.webkitAudioContext;
      else globalThis.webkitAudioContext = prevWebkitAudioCtx;
    },
  };
}

test("pause() while audioCtx.resume() is pending prevents stale playback from starting", async (t) => {
  const h = createHarness({ initialState: "suspended", deferResume: true });
  t.after(() => h.restore());

  h.media.currentTime = 1.25;
  h.events.length = 0;

  const pendingPlay = h.media.play();
  assert.equal(h.contexts.length, 1);
  assert.equal(h.ctx.resumes.length, 1);
  assert.equal(h.media.paused, true);
  assert.equal(h.ctx.sources.length, 0);

  // User clicks Pause before AudioContext.resume() settles.
  h.media.pause();
  assert.equal(h.media.paused, true);
  assert.equal(h.ctx.suspendCalls, 1);
  assert.deepEqual(h.events, []);

  // The in-flight resume() now resolves; playback must remain paused and silent.
  h.ctx.resumes[0].resolve();
  await pendingPlay;

  assert.equal(h.media.paused, true);
  assert.equal(h.ctx.sources.length, 0);
  assert.deepEqual(h.events, []);
  assert.equal(h.ctx.state, "suspended");
  assert.equal(h.media.currentTime, 1.25);
});

test("synchronous pause() immediately after play() on a running AudioContext cancels pending microtask start", async (t) => {
  const h = createHarness({ initialState: "running", deferResume: false });
  t.after(() => h.restore());

  h.media.currentTime = 0.5;
  h.events.length = 0;

  const pendingPlay = h.media.play();
  h.media.pause();
  await pendingPlay;

  assert.equal(h.media.paused, true);
  assert.equal(h.ctx.sources.length, 0);
  assert.deepEqual(h.events, []);
  assert.equal(h.ctx.state, "suspended");
  assert.equal(h.media.currentTime, 0.5);
});

test("play -> pause while pending -> play recovers without stale resume hijacking or suspending", async (t) => {
  const h = createHarness({ initialState: "suspended", deferResume: true });
  t.after(() => h.restore());

  h.media.currentTime = 2.0;
  h.events.length = 0;

  const firstPlay = h.media.play();
  h.media.pause();
  const secondPlay = h.media.play();
  assert.equal(h.ctx.resumes.length, 2);
  const suspendsBeforeStaleResolve = h.ctx.suspendCalls;

  // Stale first resume settles first: must neither start audio nor suspend the newer play().
  h.ctx.resumes[0].resolve();
  await firstPlay;
  assert.equal(h.media.paused, true);
  assert.equal(h.ctx.sources.length, 0);
  assert.equal(h.ctx.suspendCalls, suspendsBeforeStaleResolve);

  // Second resume settles: playback starts once at the preserved offset.
  h.ctx.resumes[1].resolve();
  await secondPlay;
  assert.equal(h.media.paused, false);
  assert.equal(h.ctx.sources.length, 1);
  assert.equal(h.ctx.sources[0].startedAt, 2.0);
  assert.deepEqual(h.events, ["play", "playing"]);

  // Active playback advances and pauses cleanly.
  h.ctx.currentTime += 0.75;
  h.media.pause();
  assert.equal(h.media.paused, true);
  assert.equal(h.ctx.sources[0].stopped, true);
  assert.equal(h.media.currentTime, 2.75);
  assert.equal(h.ctx.state, "suspended");
  assert.deepEqual(h.events, ["play", "playing", "pause"]);

  // Subsequent play resumes from the paused offset.
  const thirdPlay = h.media.play();
  h.ctx.resumes[2].resolve();
  await thirdPlay;
  assert.equal(h.media.paused, false);
  assert.equal(h.ctx.sources.length, 2);
  assert.equal(h.ctx.sources[1].startedAt, 2.75);
});

test("re-entrant play() inside a pause listener is not suspended by the finishing pause()", async (t) => {
  const h = createHarness({ initialState: "running", deferResume: false });
  t.after(() => h.restore());

  await h.media.play();
  assert.equal(h.media.paused, false);

  let restarted;
  h.media.addEventListener(
    "pause",
    () => {
      restarted = h.media.play();
    },
    { once: true },
  );

  h.media.pause();
  await restarted;

  assert.equal(h.media.paused, false);
  assert.equal(h.ctx.state, "running");
  assert.equal(h.ctx.suspendCalls, 0);
  assert.equal(h.ctx.sources.length, 2);
});

test("resume() rejections propagate when active but stay quiet once superseded by pause() or cleanup()", async (t) => {
  const h = createHarness({ initialState: "suspended", deferResume: true });
  t.after(() => h.restore());

  // Active play() rejection (e.g. autoplay blocked) still propagates.
  const blocked = h.media.play();
  h.ctx.resumes[0].reject(Object.assign(new Error("Autoplay blocked"), { name: "NotAllowedError" }));
  await assert.rejects(blocked, { name: "NotAllowedError" });
  assert.equal(h.media.paused, true);
  assert.equal(h.ctx.sources.length, 0);

  // Stale play() interrupted by pause() ignores late resume() rejection.
  const pausedPlay = h.media.play();
  h.media.pause();
  h.ctx.resumes[1].reject(Object.assign(new Error("Context suspended"), { name: "InvalidStateError" }));
  await pausedPlay;
  assert.equal(h.media.paused, true);
  assert.equal(h.ctx.sources.length, 0);

  // Stale play() interrupted by cleanup() ignores late resume() rejection.
  const disposedPlay = h.media.play();
  h.cleanup();
  h.ctx.resumes[2].reject(Object.assign(new Error("Context closed"), { name: "InvalidStateError" }));
  await disposedPlay;
  assert.equal(h.ctx.closeCalls, 1);
  assert.equal(h.media.paused, true);
});

test("pause() when idle or disposed is a safe no-op and natural onended restarts from 0", async (t) => {
  const h = createHarness({ initialState: "running", deferResume: false, durationSec: 4 });
  t.after(() => h.restore());

  // Idle pause before any play() does not construct an AudioContext or emit pause.
  h.events.length = 0;
  h.media.pause();
  assert.equal(h.contexts.length, 0);
  assert.deepEqual(h.events, []);

  // Natural completion marks ended and suspends context; replay restarts at 0.
  await h.media.play();
  h.ctx.sources[0].triggerEnded();
  assert.equal(h.media.paused, true);
  assert.equal(h.media.ended, true);
  assert.equal(h.media.currentTime, 4);
  assert.equal(h.ctx.state, "suspended");
  assert.deepEqual(h.events, ["play", "playing", "pause", "ended"]);

  await h.media.play();
  assert.equal(h.media.paused, false);
  assert.equal(h.media.ended, false);
  assert.equal(h.ctx.sources[1].startedAt, 0);

  // Cleanup closes AudioContext; subsequent pause/play are harmless no-ops.
  h.cleanup();
  assert.equal(h.ctx.closeCalls, 1);
  assert.equal(h.media.paused, true);
  h.media.pause();
  await h.media.play();
  assert.equal(h.media.paused, true);
  assert.equal(h.ctx.sources.length, 2);
});
