import { Forecast, SpeechQueue } from "./voice-stream.mjs";

// A chapter's player before its WAV exists. The shared transport drives an
// ordinary <audio> element. Until the chapter is rendered, that element's
// playback properties come from the Text to Speech sentence queue on one Web
// Audio clock: Play starts once the forecast shows rendering will stay ahead
// of the listener, and each new sentence joins the same clock. Once the WAV
// is ready and the chapter is not playing (paused, ended or never started),
// the element gets the file and its native properties return.
const OVERRIDES = ["paused", "ended", "currentTime", "duration", "playbackRate", "play", "pause"];
// Seconds per character before the first sentence of a chapter is measured.
const PACE = 0.065;

// A short play can end before the first 250 ms clock tick. The final update
// already says paused, so compare positions from actual playback, ignoring seeks.
export function onChapterProgress(media, first) {
  let from, done = false;
  const start = () => { from = media.currentTime; };
  const check = () => {
    if (!done && media.currentTime > from) {
      done = true;
      first();
    }
  };
  media.addEventListener("playing", start);
  media.addEventListener("seeking", () => { from = undefined; });
  media.addEventListener("seeked", () => { if (!media.paused) start(); });
  media.addEventListener("timeupdate", check);
  media.addEventListener("pause", () => {
    check();
    from = undefined;
  });
}

export class ChapterStream {
  // units: each sentence's length, in order. shared: { ctx }, one audio
  // context for every chapter of the book.
  constructor(media, units, shared) {
    this.media = media;
    this.units = units;
    this.shared = shared;
    this.plan = new Forecast(units);
    this.parts = [];
    this.end = 0;
    this.offset = 0;
    this.rate = 1;
    this.wanted = false;
    this.stalled = 0;
    this.stalls = 0;
    this.streamed = false;
    this.stallGaps = { gaps: 0, gap_ms: 0, gap_max_ms: 0 };
    this.queue = new SpeechQueue(() => this.drained());
    // Playback reports (playback.js) call this a stream, one source throughout.
    media.dataset.stream = "1";
    media.dataset.source = "chapter";
    Object.defineProperties(media, {
      paused: { configurable: true, get: () => !this.wanted },
      ended: { configurable: true, get: () => !this.wanted && this.file !== undefined && this.offset >= this.end - 0.01 },
      currentTime: { configurable: true, get: () => this.time, set: t => this.seek(t) },
      duration: { configurable: true, get: () => this.estimate() },
      playbackRate: { configurable: true, get: () => this.rate, set: r => this.setRate(r) },
      play: { configurable: true, writable: true, value: () => { this.play(); return Promise.resolve(); } },
      pause: { configurable: true, writable: true, value: () => this.pause() },
    });
  }
  get time() {
    return this.queue.playing ? this.queue.time : this.offset;
  }
  // Rendered seconds plus the rest of the chapter at the measured pace.
  estimate() {
    if (this.file) return this.end;
    const pace = this.plan.measured ? this.plan.seconds / this.plan.measured : PACE;
    let left = 0;
    for (let i = this.plan.done; i < this.units.length; i++) left += this.units[i];
    return Math.max(this.time, this.end + left * pace);
  }
  fire(type) {
    try { this.media.dispatchEvent(new Event(type)); } catch {}
  }
  // A rendered sentence (16-bit PCM at 24 kHz) and the silence after it.
  // render: seconds spent synthesizing it, model loading excluded.
  add(pcm, pause, render) {
    if (this.released) return;
    const bytes = new Uint8Array(pcm.byteLength + pause * 2);
    bytes.set(new Uint8Array(pcm.buffer ?? pcm, pcm.byteOffset || 0, pcm.byteLength));
    const seconds = bytes.byteLength / 48000;
    const part = { bytes, start: this.end, end: this.end + seconds };
    this.parts.push(part);
    this.end = part.end;
    this.plan.record(seconds, render, false);
    // The queue reports its own failures. Rendering and the WAV carry on.
    try {
      if (this.queue.playing) this.queue.append(part);
      else this.resume();
    } catch {}
  }
  // The whole chapter is rendered and saved as `url`.
  finish(url) {
    this.file = url;
    if (this.released) return;
    if (!this.wanted) return this.toFile();
    if (this.queue.ctx && this.parts.length) {
      try { return this.resume(); } catch {}
    }
    // Nothing could stream here. Play the file now that it exists.
    this.toFile();
    this.media.play().catch(() => {});
  }
  // Start or continue on the queue when enough is rendered.
  resume() {
    const queue = this.queue;
    if (!this.wanted || queue.playing || this.released || !queue.ctx) return;
    const available = this.end - this.offset;
    if (available <= 0.01) return;
    const ready = this.file !== undefined ||
      (this.stalled ? this.plan.canResume(available, this.rate, this.stalls) : this.plan.canStart(available, this.rate, 0));
    if (!ready) return;
    if (this.stalled) this.noteStall(performance.now() - this.stalled);
    this.stalled = this.joining = 0;
    this.streamed = true;
    queue.offset = this.offset;
    queue.start(this.parts, this.rate);
    this.fire("playing");
  }
  play() {
    if (this.released || this.wanted) return;
    const queue = this.queue;
    queue.ctx ??= this.shared.ctx;
    // Inside the tap: create or resume the audio clock.
    queue.unlock();
    this.shared.ctx ??= queue.ctx;
    if (this.file !== undefined && this.offset >= this.end - 0.01) this.offset = 0;
    // The previous chapter just ended: any wait before this one is a gap.
    if (this.joining) this.stalled = performance.now();
    this.joining = false;
    this.wanted = true;
    this.fire("play");
    clearInterval(this.tick);
    this.tick = setInterval(() => this.fire("timeupdate"), 250);
    try { this.resume(); } catch {}
  }
  pause() {
    if (!this.wanted) return;
    this.wanted = false;
    this.stalled = 0;
    clearInterval(this.tick);
    if (this.queue.playing) {
      this.queue.pause();
      this.offset = this.queue.offset;
    }
    this.fire("timeupdate");
    this.fire("pause");
    if (this.file !== undefined) this.toFile();
  }
  seek(t) {
    if (this.released || !Number.isFinite(t)) return;
    this.fire("seeking");
    if (this.queue.playing) this.queue.pause();
    this.offset = Math.min(Math.max(0, t), this.end);
    // Waiting after a seek is the listener's choice, not a gap.
    this.stalled = 0;
    this.fire("seeked");
    this.fire("timeupdate");
    try { this.resume(); } catch {}
  }
  setRate(rate) {
    if (!(rate > 0)) return;
    this.rate = rate;
    if (this.queue.playing) {
      this.queue.pause();
      this.offset = this.queue.offset;
      try { this.queue.start(this.parts, rate); } catch {}
    }
    this.fire("ratechange");
  }
  // Every scheduled sentence has played.
  drained() {
    this.offset = this.queue.offset;
    if (!this.wanted) return;
    if (this.file !== undefined && this.offset >= this.end - 0.01) {
      this.wanted = false;
      clearInterval(this.tick);
      this.fire("timeupdate");
      this.fire("pause");
      this.toFile();
      this.fire("ended");
      return;
    }
    // Rendering fell behind. Keep the chapter playing and continue once the
    // forecast allows. The silence until then is a gap.
    this.stalled = performance.now();
    this.stalls++;
    this.fire("waiting");
    try { this.resume(); } catch {}
  }
  noteStall(ms) {
    ms = Math.round(ms);
    if (!(ms > 0)) return;
    const g = this.stallGaps;
    g.gaps++;
    g.gap_ms += ms;
    g.gap_max_ms = Math.max(g.gap_max_ms, ms);
  }
  // Hand the element its WAV at the current position, the end included.
  toFile() {
    if (this.released) return;
    const media = this.media, at = this.offset, rate = this.rate;
    this.release();
    media.src = this.file;
    media.defaultPlaybackRate = media.playbackRate = rate;
    if (!(at > 0.01)) return;
    // Some mobile players discard a seek made before metadata loads.
    media.currentTime = at;
    media.addEventListener("loadedmetadata", () => { media.currentTime = at; }, { once: true });
  }
  // Stop streaming and give the element back its native properties.
  release() {
    if (this.released) return;
    this.released = true;
    this.wanted = false;
    clearInterval(this.tick);
    try { this.queue.pause(); } catch {}
    this.parts = [];
    for (const key of OVERRIDES) delete this.media[key];
    delete this.media.dataset.stream;
  }
}

// Playback continuity for a book's run: buffering stalls plus late sentence
// joins, as Text to Speech reports them. Empty when nothing streamed.
export function continuity(streams) {
  let gaps = 0, gap_ms = 0, gap_max_ms = 0, streamed = false;
  for (const s of streams) {
    if (!s.streamed) continue;
    streamed = true;
    for (const g of [s.stallGaps, s.queue.gaps]) {
      gaps += g.gaps;
      gap_ms += g.gap_ms;
      gap_max_ms = Math.max(gap_max_ms, g.gap_max_ms);
    }
  }
  return streamed ? { gaps: Math.min(100000, gaps), gap_ms: Math.min(86400000, gap_ms), gap_max_ms: Math.min(86400000, gap_max_ms) } : {};
}
