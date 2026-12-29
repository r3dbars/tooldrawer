import { el, line, button, scrollSafe } from "./controls.js";
import { control, reportError } from "../ui/metrics.js";
import { mediaErrorCode } from "../telemetry/vocab.js";
import { watchPlayback } from "./playback.js";
import { formatTime as clock } from "../ui/components/clock.js";

// Telemetry for the shared scrubber. Only positions, distances and timings,
// never the media itself. One drag is one event, never one per pointermove.
const SEEK_KEYS = new Set(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End"]);
const travel = (from, to) => ({
  position_s: Math.round(to),
  jump_s: Math.round(Math.abs(to - from)),
  ...(to !== from ? { direction: to > from ? "forward" : "backward" } : {}),
});
export function trackScrub(seek, media, emit = control, quiet = 800) {
  let gesture = null, keys = null, timer;
  const at = () => {
    const d = media.duration, t = media.currentTime;
    if (Number.isFinite(d) && d > 0 && Number.isFinite(seek.valueAsNumber)) return (d * seek.valueAsNumber) / 1000;
    return Number.isFinite(t) ? t : 0;
  };
  const send = (id, data) => { try { emit(id, data); } catch { /* Best effort. */ } };
  const finish = () => {
    const g = gesture;
    gesture = null;
    if (!g?.inputs) return;
    const drag = g.moved || g.inputs > 1;
    send(drag ? "player.scrub_drag" : "player.seek", {
      ...travel(g.from, at()), drag, ...(drag ? { drag_ms: performance.now() - g.t } : {}),
    });
  };
  const flush = () => {
    const k = keys;
    keys = null;
    if (k?.count) send("player.seek_key", { ...travel(k.from, at()), count: k.count });
  };
  const burst = () => {
    keys ??= { from: at(), count: 0 };
    clearTimeout(timer);
    timer = setTimeout(flush, quiet);
  };
  seek.addEventListener("pointerdown", e => {
    gesture = { from: at(), t: performance.now(), x: e.clientX || 0, moved: false, inputs: 0 };
  });
  seek.addEventListener("pointermove", e => {
    if (gesture && !gesture.moved && Math.abs((e.clientX || 0) - gesture.x) > 6) gesture.moved = true;
  });
  seek.addEventListener("keydown", e => { if (!gesture && SEEK_KEYS.has(e.key)) burst(); });
  seek.addEventListener("input", () => {
    if (gesture) gesture.inputs++;
    else {
      burst();
      keys.count++;
    }
  });
  // A mouse released outside the slider skips pointerup there; change still commits.
  seek.addEventListener("pointerup", finish);
  seek.addEventListener("change", () => { if (gesture) finish(); });
  // The page took the touch for a scroll and scrollSafe restored the value.
  seek.addEventListener("pointercancel", () => { gesture = null; });
}

// The slider has 1,000 stops, too fine for a key press. An arrow moves 5 seconds, or 1
// in a clip so short that 5 would jump to its end. Only the keys change: a drag keeps
// every stop. at() and length() are seconds, and go(seconds) seeks.
export function arrowSeek(seek, { at, length, go }) {
  seek.addEventListener("keydown", e => {
    if (!/^Arrow/.test(e.key) || e.altKey || e.ctrlKey || e.metaKey) return;
    const end = length();
    if (!Number.isFinite(end) || end <= 0) return;
    e.preventDefault();
    const by = end < 20 ? 1 : 5, on = e.key === "ArrowRight" || e.key === "ArrowUp";
    const from = at(), to = Math.max(0, Math.min(end, from + (on ? by : -by)));
    if (to === from) return;
    seek.value = Math.round((to / end) * 1000);
    // The same events a native key press sends, so everything that follows the slider still does.
    seek.dispatchEvent(new Event("input", { bubbles: true }));
    // The slider's nearest stop can be seconds away in a long recording.
    go(to);
    seek.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

// A media element error as a fixed message and code (mediaErrorCode in
// vocab.js). Browser messages can carry codec and source details, so they stay out.
const MEDIA_MESSAGES = {
  1: "Media playback aborted", 2: "Media network error", 3: "Media decode error", 4: "Media source not supported",
};
export function mediaError(error) {
  const err = new Error(MEDIA_MESSAGES[error?.code] || "Media playback error");
  err.name = "MediaError";
  err.code = mediaErrorCode(error?.code);
  return err;
}
// play() rejections. AbortError means a pause or new source interrupted it.
// NotSupportedError is reported by the element's own error event.
export function playFailed(err, report = reportError) {
  try {
    if (err?.name === "AbortError" || err?.name === "NotSupportedError") return;
    if (err?.name === "NotAllowedError") err = { name: err.name, message: err.message, code: "autoplay_blocked" };
    report("playback", err);
  } catch { /* Best effort. */ }
}

export function waveform(data, bars = 120) {
  // One path per colour keeps the bars crisp on a phone. CSS handles host theme changes.
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const path = document.createElementNS(svg.namespaceURI, "path");
  svg.setAttribute("class", "signal");
  svg.setAttribute("viewBox", `0 0 ${bars * 4} 100`);
  svg.setAttribute("preserveAspectRatio", "none");
  svg.setAttribute("aria-hidden", "true");
  const step = data.length / bars;
  let segments = "";
  for (let i = 0; i < bars; i++) {
    let max = 0;
    const end = Math.min(data.length, (i + 1) * step);
    for (let j = Math.floor(i * step); j < end; j += Math.max(1, Math.floor(step / 320)))
      max = Math.max(max, Math.abs(data[j]));
    const y = Math.min(43, Math.round(Math.sqrt(max) * 43));
    segments += `M${i * 4 + 2} ${50 - y}v${2 * y}`;
  }
  path.setAttribute("d", segments);
  // The same bars again in the played colour. --played shows them up to the needle.
  const played = document.createElementNS(svg.namespaceURI, "path");
  played.setAttribute("d", segments);
  played.setAttribute("class", "played");
  svg.append(path, played);
  return svg;
}

// Use the same media element as the audio clock for seeking and playback.
export function transport(media, plot = el("div", "plot"), { onTime, onControl, holdClock, note } = {}) {
  media.controls = false;
  watchPlayback(media);
  const deck = el("div", "playback"),
    seek = el("input", "scrub"),
    readout = el("span", "timecode");
  const marker = plot.childElementCount ? el("div") : null;
  const play = button(
    "",
    async () => {
      // Callers with onControl already record play and pause themselves.
      if (onControl) onControl(media.paused ? "play" : "pause");
      else control(media.paused ? "player.play" : "player.pause");
      if (!media.paused) return media.pause();
      try {
        await media.play();
      } catch (err) {
        playFailed(err);
        media.controls = true;
      }
    },
    true,
  );
  play.classList.add("round");
  play.innerHTML = '<svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor" aria-hidden="true"><path d="M6 5a2 2 0 0 1 3-1.73l12 7a2 2 0 0 1 0 3.46l-12 7A2 2 0 0 1 6 19Z"/><path d="M5 4h5v16H5zM14 4h5v16h-5z"/></svg>';
  play.setAttribute("aria-label", "Play");
  seek.type = "range";
  seek.min = 0;
  seek.max = 1000;
  seek.value = 0;
  seek.setAttribute("aria-label", "Seek playback");
  scrollSafe(seek);
  trackScrub(seek, media);
  media.addEventListener("error", () => {
    // Clearing the source on teardown, or a detached player, is not a failure anyone saw.
    if (media.error && media.isConnected && media.getAttribute("src")) reportError("playback", mediaError(media.error));
  });
  let lastFraction, lastSecond, lastDuration;
  const time = () => {
    // A comparison may be replacing the source at this same moment.
    if (holdClock?.()) return;
    const at = media.currentTime,
      length = media.duration,
      duration = Number.isFinite(length) ? length : 0;
    const f = duration ? at / duration : 0;
    if (marker && f !== lastFraction) {
      marker.style.transform = `translateX(${f * 100}%)`;
      plot.style.setProperty("--played", `${f * 100}%`);
      lastFraction = f;
    }
    onTime?.(media.paused ? null : at);
    const position = Math.round(f * 1000);
    if (seek.valueAsNumber !== position) seek.value = position;
    const second = Math.floor(at || 0),
      total = Math.floor(duration);
    if (second === lastSecond && total === lastDuration) return;
    lastSecond = second;
    lastDuration = total;
    const elapsed = clock(second),
      end = clock(total);
    seek.setAttribute("aria-valuetext", elapsed + " of " + end);
    readout.textContent = elapsed + " / " + end;
  };
  let frame;
  const update = () => {
    time();
    if (!media.paused) frame = requestAnimationFrame(update);
  };
  media.addEventListener("loadedmetadata", time);
  media.addEventListener("seeked", time);
  media.addEventListener("play", () => {
    play.setAttribute("aria-label", "Pause");
    cancelAnimationFrame(frame);
    update();
  });
  media.addEventListener("pause", () => {
    cancelAnimationFrame(frame);
    play.setAttribute("aria-label", "Play");
    time();
  });
  if (onControl) {
    seek.onchange = () => onControl("seek");
    media.addEventListener("ended", () => onControl("end"));
  }
  seek.oninput = () => {
    if (Number.isFinite(media.duration)) {
      media.currentTime = (media.duration * seek.valueAsNumber) / 1000;
      time();
    }
  };
  arrowSeek(seek, {
    at: () => media.currentTime,
    length: () => holdClock?.() ? NaN : media.duration,
    go: (seconds) => { media.currentTime = seconds; time(); },
  });
  // A note sits beside the clock, so a message never moves the keys below the player.
  if (note) note.style.cssText = "flex:1;min-width:0;text-wrap:balance";
  const bar = note ? line(play, note, readout) : line(play, readout);
  if (marker) {
    // Translate by a percentage of the plot width without measuring it on resize.
    // The box stops short by the needle's own 2px, so the needle still shows at the end.
    marker.style.cssText = "position:absolute;inset:0 2px 0 0;pointer-events:none";
    marker.append(el("i", "needle"));
    plot.append(marker, seek);
  } else bar.insertBefore(seek, readout);
  time();
  deck.append(plot, bar, media);
  return deck;
}
