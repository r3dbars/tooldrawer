import { mediaPlayback } from "../ui/metrics.js";

// Basic playback reports for one audio or video element, with the actions Text
// to Speech sends: started, resumed, replayed, paused, seek, speed, stalled,
// recovered and ended. Each carries the player kind, the rounded position and
// rate, and for a seek its direction and distance. Never the media, its source
// or its name. A burst of seeks (one drag, held arrow keys, native controls)
// is one report. Moving the playhead before the first play only sets it up and
// sends nothing. A pause from the app clearing a player is not reported.
const watched = new WeakSet();
const seconds = s => Math.min(86400, Math.max(0, Math.round(Number.isFinite(s) ? s : 0)));
export function watchPlayback(media, tool, report = mediaPlayback(tool), quiet = 800) {
  if (!media || watched.has(media)) return;
  watched.add(media);
  let source, heard = false, live = false, ended = false, asked = null, stall = null, from = null, last = 0, timer;
  // Clean Audio can play a long recording before its file exists (sound.js). It
  // sets data-stream, and data-source keeps it one source when the file arrives.
  const streaming = () => !!media.dataset?.stream;
  const shown = () => media.isConnected && (!!media.getAttribute("src") || streaming());
  const send = (action, data) => {
    try {
      report(action, {
        player: streaming() ? "stream" : "media", position_s: seconds(media.currentTime),
        rate_pct: Math.min(200, Math.round(media.playbackRate * 100)), ...data,
      });
    } catch { /* Best effort. */ }
  };
  const settle = () => {
    clearTimeout(timer);
    const start = from;
    from = null;
    last = media.currentTime;
    if (start == null || !shown()) return;
    const jump = media.currentTime - start;
    if (Math.abs(jump) >= 0.1) send("seek", { jump_s: seconds(Math.abs(jump)), direction: jump > 0 ? "forward" : "backward" });
  };
  const on = (type, fn) => media.addEventListener(type, () => {
    try { fn(); } catch { /* Best effort. */ }
  });
  on("play", () => {
    const src = media.dataset?.source ?? media.getAttribute("src");
    if (src !== source) {
      source = src;
      heard = false;
    }
    asked = { t: performance.now(), action: !heard ? "started" : ended ? "replayed" : "resumed" };
    ended = false;
  });
  on("playing", () => {
    if (stall != null) send("recovered", { stall_ms: Math.round(performance.now() - stall) });
    else if (asked) {
      heard = true;
      send(asked.action, { ms: Math.round(performance.now() - asked.t) });
    }
    asked = stall = null;
    live = true;
  });
  on("pause", () => {
    asked = stall = null;
    if (!live) return;
    live = false;
    if (!media.ended && shown()) send("paused");
  });
  on("ended", () => {
    live = false;
    ended = true;
    asked = stall = null;
    send("ended");
  });
  on("waiting", () => {
    if (!live || media.paused || media.seeking || stall != null) return;
    stall = performance.now();
    send("stalled");
  });
  on("ratechange", () => {
    if (heard && shown()) send("speed");
  });
  on("seeking", () => {
    // play() on a finished player rewinds it first. That is the replay, not a seek.
    if (!heard || (ended && !media.paused)) return;
    ended = false;
    from ??= last;
    clearTimeout(timer);
  });
  on("seeked", () => {
    if (from == null) return;
    clearTimeout(timer);
    timer = setTimeout(settle, quiet);
  });
  on("timeupdate", () => {
    if (from == null && !media.seeking) last = media.currentTime;
  });
  on("emptied", () => {
    clearTimeout(timer);
    heard = live = ended = false;
    asked = stall = from = source = null;
    last = 0;
  });
}
