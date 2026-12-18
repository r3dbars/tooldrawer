import { el, line, button, scrollSafe } from "./controls.js";
import { control, reportError } from "../ui/metrics.js";
import { watchPlayback } from "./playback.js";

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

// A media element error as a fixed message and code. Browser messages can
// carry codec and source details, so they stay out.
const MEDIA_ERRORS = {
  1: ["Media playback aborted", "aborted"],
  2: ["Media network error", "fetch_failed"],
  3: ["Media decode error", "decode_failed"],
  4: ["Media source not supported", "unsupported_format"],
};
export function mediaError(error) {
  const [message, code] = MEDIA_ERRORS[error?.code] || ["Media playback error", "unknown"];
  const err = new Error(message);
  err.code = code;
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

function clock(seconds) {
  return Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
}

export function waveform(data, bars = 120) {
  // One path keeps the bars crisp on a phone. CSS handles host theme changes.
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
  svg.append(path);
  return svg;
}

export function audioStrip(media, samples, name, onTime) {
  const plot = el("div", "plot");
  plot.append(waveform(samples, 56));
  const deck = transport(media, plot, { compact: true, onTime });
  media.setAttribute("aria-label", name);
  deck.setAttribute("role", "group");
  deck.setAttribute("aria-label", name + " controls");
  return deck;
}

// Use the same media element as the audio clock for seeking and playback.
export function transport(media, plot = el("div", "plot"), { speed = false, action, compact = false, onTime, onControl } = {}) {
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
    const at = media.currentTime,
      length = media.duration,
      duration = Number.isFinite(length) ? length : 0;
    const f = duration ? at / duration : 0;
    if (marker && f !== lastFraction) {
      marker.style.transform = `translateX(${f * 100}%)`;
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
  const bar = line(play, readout);
  if (action) bar.append(action);
  if (marker) {
    // Translate by a percentage of the plot width without measuring it on resize.
    marker.style.cssText = "position:absolute;inset:0;pointer-events:none";
    marker.append(el("i", "needle"));
    plot.append(marker, seek);
  } else bar.insertBefore(seek, readout);
  if (speed) {
    const speeds = [1, 1.25, 1.5, 1.75, 2, 0.75];
    const rate = button("1×", () => {
      media.playbackRate = speeds[(speeds.indexOf(media.playbackRate) + 1) % speeds.length];
      rate.textContent = media.playbackRate + "×";
      control("player.speed", { rate_pct: media.playbackRate * 100 });
    });
    rate.title = "Playback speed";
    bar.append(rate);
  }
  time();
  if (compact) {
    bar.classList.add("audio-strip");
    bar.insertBefore(plot, readout);
  } else deck.append(plot);
  deck.append(bar, media);
  return deck;
}
