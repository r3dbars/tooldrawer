import { el, line, button, scrollSafe } from "./controls.js";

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
  const deck = el("div", "playback"),
    seek = el("input", "scrub"),
    readout = el("span", "timecode");
  const marker = plot.childElementCount ? el("div") : null;
  const play = button(
    "",
    async () => {
      onControl?.(media.paused ? "play" : "pause");
      if (!media.paused) return media.pause();
      try {
        await media.play();
      } catch {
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
