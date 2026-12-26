import assert from "node:assert/strict";
import test from "node:test";
import { SAMPLE_RATE } from "../src/tools/identify-speakers/core.js";
import { installPcmFallbackPlayer } from "../src/tools/identify-speakers/player.js";

function createHarness(
  t,
  {
    initialState = "suspended",
    deferResume = false,
    deferSuspend = false,
    durationSec = 4,
    onStart = null,
    onResume = null,
  } = {},
) {
  const contexts = [];
  const events = [];
  const cleanups = [];

  class MockAudioContext {
    constructor() {
      this.state = initialState;
      this.currentTime = 10;
      this.destination = {};
      this.sources = [];
      this.resumes = [];
      this.suspends = [];
      this.resumeCalls = 0;
      this.suspendCalls = 0;
      this.closeCalls = 0;
      contexts.push(this);
    }

    createBuffer(channels, length, rate) {
      return { channels, length, rate, copyToChannel() {} };
    }

    createBufferSource() {
      const idx = this.sources.length;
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
          onStart?.(idx, when, offset, node);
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
      this.resumeCalls++;
      if (onResume) return onResume(this, this.resumeCalls);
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
      if (!deferSuspend) {
        if (this.state !== "closed") this.state = "suspended";
        return Promise.resolve();
      }
      return new Promise((resolve, reject) => {
        this.suspends.push({
          resolve: () => {
            if (this.state !== "closed") this.state = "suspended";
            resolve();
          },
          reject,
        });
      });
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

  const restore = () => {
    for (const fn of cleanups.splice(0)) fn();
    if (prevAudioCtx === undefined) delete globalThis.AudioContext;
    else globalThis.AudioContext = prevAudioCtx;
    if (prevWebkitAudioCtx === undefined) delete globalThis.webkitAudioContext;
    else globalThis.webkitAudioContext = prevWebkitAudioCtx;
  };
  t.after(restore);

  // Use real EventTarget + dispatchEvent(new Event(type)) to match browser DOM behavior.
  const media = Object.assign(new EventTarget(), {
    dataset: {},
    controls: true,
    removeAttribute() {},
    load() {},
  });
  const nativeDispatch = EventTarget.prototype.dispatchEvent;
  media.dispatchEvent = (ev) => {
    events.push(ev.type);
    return nativeDispatch.call(media, ev);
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
  };
}

test("pause() while audioCtx.resume() is pending prevents stale playback from starting", async (t) => {
  const h = createHarness(t, { initialState: "suspended", deferResume: true });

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
  const h = createHarness(t, { initialState: "running", deferResume: false });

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

test("pause() -> play() while async audioCtx.suspend() is still in flight queues resume() and stays running", async (t) => {
  const h = createHarness(t, { initialState: "running", deferResume: true, deferSuspend: true });

  await h.media.play();
  assert.equal(h.media.paused, false);
  assert.equal(h.ctx.state, "running");

  // pause() starts async suspend(); per Web Audio spec, state stays "running" until it settles.
  h.media.pause();
  assert.equal(h.media.paused, true);
  assert.equal(h.ctx.state, "running");
  assert.equal(h.ctx.suspends.length, 1);

  // User immediately clicks Play before suspend() finishes.
  const replay = h.media.play();
  assert.equal(h.ctx.resumeCalls, 1, "play() must queue resume() behind an in-flight suspend()");

  // Web Audio control queue completes suspend(), then resume() behind it.
  h.ctx.suspends[0].resolve();
  assert.equal(h.ctx.state, "suspended");
  h.ctx.resumes[0].resolve();
  await replay;

  assert.equal(h.media.paused, false);
  assert.equal(h.ctx.state, "running");
  assert.equal(h.ctx.sources.length, 2);
});

test("play -> pause while pending -> play recovers without stale resume hijacking or suspending", async (t) => {
  const h = createHarness(t, { initialState: "suspended", deferResume: true });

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

test("double play() while resume() is pending starts only the latest request", async (t) => {
  const h = createHarness(t, { initialState: "suspended", deferResume: true });

  h.media.currentTime = 0.5;
  const first = h.media.play();
  h.media.currentTime = 2.5;
  const second = h.media.play();
  h.events.length = 0;

  h.ctx.resumes[0].resolve();
  await first;
  assert.equal(h.media.paused, true);
  assert.equal(h.ctx.sources.length, 0);

  h.ctx.resumes[1].resolve();
  await second;
  assert.equal(h.media.paused, false);
  assert.equal(h.ctx.sources.length, 1);
  assert.equal(h.ctx.sources[0].startedAt, 2.5);
  assert.deepEqual(h.events, ["play", "playing"]);
});

test("startNode() failure in play() or seek() rolls back state cleanly instead of wedging", async (t) => {
  let failIdx = 0;
  const h = createHarness(t, {
    initialState: "running",
    deferResume: false,
    onStart(idx) {
      if (idx === failIdx) throw Object.assign(new Error("start failed"), { name: "InvalidStateError" });
    },
  });

  h.events.length = 0;
  await assert.rejects(() => h.media.play(), { name: "InvalidStateError" });
  assert.equal(h.media.paused, true);
  assert.equal(h.ctx.sources[0].disconnected, true);
  assert.deepEqual(h.events, []);
  h.ctx.currentTime += 2;
  assert.equal(h.media.currentTime, 0, "currentTime must not drift after failed play()");

  // Recovery: next play() succeeds.
  failIdx = 2;
  await h.media.play();
  assert.equal(h.media.paused, false);
  assert.equal(h.ctx.sources.length, 2);
  assert.deepEqual(h.events, ["play", "playing"]);

  // Failure during active seek() rolls back playing state, disconnects failed node, emits pause + seeked.
  h.events.length = 0;
  assert.throws(() => {
    h.media.currentTime = 1.5;
  }, { name: "InvalidStateError" });
  assert.equal(h.media.paused, true);
  assert.equal(h.ctx.sources[2].disconnected, true);
  assert.deepEqual(h.events, ["seeking", "pause", "seeked"]);

  // Recovery after failed seek(): play() starts from 1.5.
  failIdx = -1;
  await h.media.play();
  assert.equal(h.media.paused, false);
  assert.equal(h.ctx.sources[3].startedAt, 1.5);
});

test("synchronous audioCtx.resume() throw rejects play() as a Promise and clears wantPlay", async (t) => {
  let throwOnSecond = true;
  const h = createHarness(t, {
    initialState: "suspended",
    deferResume: true,
    onResume(ctx, call) {
      if (call === 2 && throwOnSecond) {
        throw Object.assign(new Error("sync resume error"), { name: "InvalidStateError" });
      }
      return new Promise((resolve, reject) => {
        ctx.resumes.push({
          resolve: () => {
            if (ctx.state !== "closed") ctx.state = "running";
            resolve();
          },
          reject,
        });
      });
    },
  });

  const first = h.media.play();
  const second = h.media.play();
  assert.ok(second instanceof Promise, "play() must return a rejected Promise on sync resume() throw");
  await assert.rejects(second, { name: "InvalidStateError" });

  // When superseded first resume settles, wantPlay is false so the idle AudioContext is suspended.
  h.ctx.resumes[0].resolve();
  await first;
  assert.equal(h.media.paused, true);
  assert.equal(h.ctx.state, "suspended");
  assert.equal(h.ctx.sources.length, 0);
});

test("seeking to >= duration during pending resume() cancels start cleanly without zero-length play", async (t) => {
  const h = createHarness(t, { initialState: "suspended", deferResume: true, durationSec: 4 });

  h.events.length = 0;
  const pendingPlay = h.media.play();
  h.media.currentTime = 4;

  assert.equal(h.media.paused, true);
  assert.equal(h.media.ended, true);
  assert.equal(h.media.currentTime, 4);
  assert.deepEqual(h.events, ["seeking", "seeked", "ended"]);

  h.ctx.resumes[0].resolve();
  await pendingPlay;
  assert.equal(h.media.paused, true);
  assert.equal(h.media.ended, true);
  assert.equal(h.ctx.sources.length, 0);
  assert.equal(h.ctx.state, "suspended");
  assert.deepEqual(h.events, ["seeking", "seeked", "ended"]);
});

test("re-entrant listeners across play, pause, seek, and onended preserve coherent events and context state", async (t) => {
  // 1. Re-entrant play() inside pause listener must not be suspended by finishing pause().
  {
    const h = createHarness(t, { initialState: "running", deferResume: false });
    await h.media.play();
    let restarted;
    h.media.addEventListener("pause", () => { restarted = h.media.play(); }, { once: true });
    h.media.pause();
    await restarted;
    assert.equal(h.media.paused, false);
    assert.equal(h.ctx.state, "running");
    assert.equal(h.ctx.suspendCalls, 0);
    assert.equal(h.ctx.sources.length, 2);
  }

  // 2. Re-entrant seek(< duration) inside play listener still emits playing; pause inside play suppresses it.
  {
    const h = createHarness(t, { initialState: "running", deferResume: false });
    h.events.length = 0;
    h.media.addEventListener("play", () => { h.media.currentTime = 1.5; }, { once: true });
    await h.media.play();
    assert.equal(h.media.paused, false);
    assert.deepEqual(h.events, ["play", "seeking", "seeked", "playing"]);

    h.media.pause();
    h.events.length = 0;
    h.media.addEventListener("play", () => { h.media.pause(); }, { once: true });
    await h.media.play();
    assert.equal(h.media.paused, true);
    assert.deepEqual(h.events, ["play", "pause"]);
  }

  // 3. Re-entrant play() inside pause listener during onended suppresses stale ended event.
  {
    const h = createHarness(t, { initialState: "running", deferResume: false, durationSec: 4 });
    await h.media.play();
    h.events.length = 0;
    let replayed;
    h.media.addEventListener("pause", () => { replayed = h.media.play(); }, { once: true });
    h.ctx.sources[0].triggerEnded();
    await replayed;
    assert.equal(h.media.paused, false);
    assert.equal(h.media.ended, false);
    assert.deepEqual(h.events, ["pause", "play", "playing"]);
  }

  // 4. Seeking to >= duration while playing emits seeked/pause/ended, and suppresses stale events if replayed on seeked.
  {
    const h = createHarness(t, { initialState: "running", deferResume: false, durationSec: 4 });
    await h.media.play();
    h.events.length = 0;
    h.media.currentTime = 4;
    assert.equal(h.media.paused, true);
    assert.equal(h.media.ended, true);
    assert.equal(h.ctx.state, "suspended");
    assert.deepEqual(h.events, ["seeking", "seeked", "pause", "ended"]);

    await h.media.play();
    h.events.length = 0;
    let replayed;
    h.media.addEventListener("seeked", () => { replayed = h.media.play(); }, { once: true });
    h.media.currentTime = 4;
    await replayed;
    assert.equal(h.media.paused, false);
    assert.equal(h.media.ended, false);
    assert.deepEqual(h.events, ["seeking", "seeked", "play", "playing"]);
  }
});

test("resume() rejections propagate when active, stay quiet once superseded, and external close recovers on next play()", async (t) => {
  const h = createHarness(t, { initialState: "suspended", deferResume: true });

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

  // External AudioContext close during pending resume() bails out cleanly and recreates context on next play().
  const closedPlay = h.media.play();
  const firstCtx = h.ctx;
  firstCtx.state = "closed";
  firstCtx.resumes[2].resolve();
  await closedPlay;
  assert.equal(h.media.paused, true);
  assert.equal(firstCtx.sources.length, 0);

  const recoveredPlay = h.media.play();
  assert.equal(h.contexts.length, 2, "closed AudioContext should be replaced by ensureGraph()");
  h.ctx.resumes[0].resolve();
  await recoveredPlay;
  assert.equal(h.media.paused, false);
  assert.equal(h.ctx.sources.length, 1);

  // Stale play() interrupted by cleanup() ignores late resume() rejection.
  h.media.pause();
  const disposedPlay = h.media.play();
  const secondCtx = h.ctx;
  h.cleanup();
  secondCtx.resumes[1].reject(Object.assign(new Error("Context closed"), { name: "InvalidStateError" }));
  await disposedPlay;
  assert.equal(secondCtx.closeCalls, 1);
  assert.equal(h.media.paused, true);
});

test("pause() when idle or disposed is a safe no-op and natural onended restarts from 0", async (t) => {
  const h = createHarness(t, { initialState: "running", deferResume: false, durationSec: 4 });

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
