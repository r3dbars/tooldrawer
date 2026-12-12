import { el, line, button } from "./controls.js";

function clock(seconds) {
  return Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
}

// Use the same media element as the audio clock for seeking and playback.
export function transport(media, plot = el("div", "plot"), speed = false) {
  media.controls = false;
  const deck = el("div", "playback"),
    seek = el("input", "scrub"),
    readout = el("span", "timecode");
  const marker = plot.childElementCount ? el("div") : null;
  const play = button(
    "▶",
    async () => {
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
  play.setAttribute("aria-label", "Play");
  seek.type = "range";
  seek.min = 0;
  seek.max = 1000;
  seek.value = 0;
  seek.setAttribute("aria-label", "Seek playback");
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
    play.textContent = "Ⅱ";
    play.setAttribute("aria-label", "Pause");
    cancelAnimationFrame(frame);
    update();
  });
  media.addEventListener("pause", () => {
    cancelAnimationFrame(frame);
    play.textContent = "▶";
    play.setAttribute("aria-label", "Play");
    time();
  });
  seek.oninput = () => {
    if (Number.isFinite(media.duration)) {
      media.currentTime = (media.duration * seek.valueAsNumber) / 1000;
      time();
    }
  };
  const bar = line(play, readout);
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
  deck.append(plot, bar, media);
  return deck;
}
