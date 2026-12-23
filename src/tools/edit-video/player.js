// Plays a video as if the cuts were already made. Two copies of the video take
// turns: while one plays, the other waits just before the next kept stretch, so
// a cut does not stall. Phones only allow one, so there the video seeks.
import { keptLength, toEdited, toSource } from "./cuts.js";

// Screen refreshes stop while a chat panel is covered or out of view, but the sound
// goes on. A timer checks for cuts whenever no refresh has come for TICK ms. Browsers
// may slow that timer to one a second. Chrome and Firefox still report cues on time, so
// each copy also carries empty cues at the moments step() has to act.
const LEAD = 0.12, NEAR = 0.012, TICK = 20, LATE = 0.06;

export function createPlayer(videos, { onTime = () => {}, onState = () => {}, onError = () => {}, single = false } = {}) {
  let kept = [], live = 0, waiting = -1, rolling = false, frame = 0, timer = 0, rate = 1, wanted = false, failed = false, turn = 0;
  // `alone` is also how the preview carries on when only the second copy breaks.
  let alone = single || videos.length < 2;
  const life = new AbortController();
  const look = () => { if (wanted) step(); };
  const marks = videos.map(video => {
    if (typeof VTTCue !== "function" || !video.addTextTrack) return null;
    const track = video.addTextTrack("metadata");
    track.mode = "hidden"; // Never drawn, but still reported.
    track.addEventListener("cuechange", look, { signal: life.signal });
    return { track, cues: [], at: "" };
  });
  function mark(i, times) {
    const own = marks[i], at = times.join();
    if (!own || own.at === at) return;
    own.at = at;
    own.cues.forEach(cue => own.track.removeCue(cue));
    // Chrome times one cue ahead, and drifts from the sound. An extra one before the
    // first sets it right again.
    own.cues = (times.length ? [Math.max(0, times[0] - 0.2), ...times] : []).map(t => new VTTCue(t, t + 0.1, ""));
    own.cues.forEach(cue => own.track.addCue(cue));
  }
  const now = () => videos[live], spare = () => alone ? null : videos[1 - live];
  const swap = () => {
    const old = now();
    live = 1 - live;
    old.muted = true;
    old.pause();
    now().muted = false;
    videos.forEach((video, i) => video.classList.toggle("on", i === live));
    waiting = -1;
    rolling = false;
  };
  // Which kept stretch is showing, or the next one when `t` is inside a cut.
  const index = t => {
    const at = kept.findIndex(([, to]) => t < to - 0.001);
    return at < 0 ? kept.length : at;
  };
  function ready(i) {
    if (alone || waiting === i || !kept[i]) return;
    waiting = i;
    rolling = false;
    const video = spare();
    video.muted = true;
    video.pause();
    video.currentTime = Math.max(0, kept[i][0] - LEAD);
  }
  function step() {
    const video = now(), t = video.currentTime, i = index(t);
    if (i >= kept.length) return finish();
    const [from, to] = kept[i], next = kept[i + 1];
    if (t < from - NEAR && !video.seeking) {
      // Landed inside a cut, which happens right after deleting under the playhead.
      if (rolling && waiting === i && spare()?.currentTime >= from - NEAR) {
        // Noticed late, the other copy is already into its first word. Start that again.
        if (spare().currentTime > from + LATE * rate) spare().currentTime = from;
        swap();
        return step();
      }
      // The other copy gets a moment to arrive. Then seek, so a stalled one
      // never leaves the deleted part on screen.
      const past = t - (kept[i - 1]?.[1] ?? 0);
      if (rolling && past < 0.3 * rate) video.muted = true;
      else {
        rolling = false;
        spare()?.pause();
        video.currentTime = from;
        mark(live, [to]);
      }
      return;
    }
    if (!video.seeking) video.muted = false;
    if (!next || alone) mark(live, [to]);
    if (!next || video.paused) return;
    const left = (to - t) / rate;
    ready(i + 1);
    if (alone) return;
    const other = spare(), lead = Math.min(LEAD, next[0]) / rate;
    mark(live, [Math.max(0, to - (lead + 0.02) * rate + 0.001), to]);
    mark(1 - live, [next[0]]);
    if (left < lead + 0.02 && !rolling && !other.seeking && other.readyState >= 3) {
      rolling = true;
      other.playbackRate = rate;
      const run = waiting;
      other.play().catch(() => { if (waiting === run) rolling = false; });
    }
  }
  function rest() {
    cancelAnimationFrame(frame);
    clearTimeout(timer);
  }
  function finish() {
    wanted = false;
    rest();
    videos.forEach(video => video.pause());
    now().currentTime = kept.at(-1)?.[1] ?? 0;
    onState(false);
  }
  function loop() {
    rest();
    step();
    tell();
    if (!wanted) return;
    frame = requestAnimationFrame(loop);
    timer = setTimeout(loop, TICK);
  }
  const tell = () => onTime({ source: now().currentTime, edited: toEdited(kept, now().currentTime), total: keptLength(kept) });
  function stopped() {
    wanted = false;
    rolling = false;
    rest();
    videos.forEach(video => video.pause());
    onState(false);
  }
  videos.forEach(video => {
    const on = (type, act) => video.addEventListener(type, act, { signal: life.signal });
    for (const type of ["timeupdate", "seeked", "canplay"]) on(type, look);
    on("seeked", () => { if (video === now()) tell(); });
    on("ended", () => { if (video === now() && wanted) finish(); });
    on("error", () => {
      if (!video.getAttribute("src") || failed) return;
      if (video !== now()) {
        alone = true;
        waiting = -1;
        rolling = false;
        return;
      }
      failed = true;
      if (wanted) stopped();
      onError();
    });
    // Headphones, a call or the lock screen can pause the video from outside.
    // A late event from our own pause finds the video already playing again.
    on("pause", () => {
      if (video !== now() || !wanted || video.ended || !video.paused) return;
      stopped();
    });
  });
  const api = {
    get playing() { return wanted; },
    get time() { return now().currentTime; },
    load(url) {
      api.pause();
      live = 0;
      waiting = -1;
      failed = false;
      alone = single || videos.length < 2;
      videos.forEach((video, i) => {
        mark(i, []);
        video.classList.toggle("on", i === 0);
        video.muted = i > 0;
        if (url && !(alone && i)) video.src = url;
        else video.removeAttribute("src");
        video.load();
      });
    },
    cut(ranges) {
      kept = ranges;
      waiting = -1;
      rolling = false;
      spare()?.pause();
      if (wanted) step();
      tell();
    },
    // Rejects when the browser refuses, for example until someone has tapped.
    async play() {
      if (!kept.length || failed) return;
      const t = now().currentTime, i = index(t);
      if (i >= kept.length || t >= kept.at(-1)[1] - 0.05) now().currentTime = kept[0][0];
      else if (t < kept[i][0] - NEAR) now().currentTime = kept[i][0];
      const mine = ++turn, video = now();
      wanted = true;
      onState(true);
      video.muted = false;
      video.playbackRate = rate;
      try {
        await video.play();
        if (mine === turn && wanted) loop();
      } catch (error) {
        // A pause, a new video or a second press already took over.
        if (mine !== turn || !wanted) return;
        stopped();
        if (error?.name !== "AbortError") throw error;
      }
    },
    pause() {
      turn++;
      stopped();
    },
    seek(source) {
      if (!Number.isFinite(source)) return;
      waiting = -1;
      rolling = false;
      spare()?.pause();
      now().currentTime = Math.max(0, source);
      tell();
    },
    seekEdited: edited => api.seek(toSource(kept, edited) + 0.001),
    speed(value) {
      rate = value;
      videos.forEach(video => { video.playbackRate = value; });
    },
    // Lets go of the file and every listener. The player cannot be used again.
    dispose() {
      api.load("");
      life.abort();
    },
  };
  return api;
}
