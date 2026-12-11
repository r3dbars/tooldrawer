import { el, line, button } from "./controls.js";

function clock(time) {
  const seconds = Math.floor(time || 0);
  return Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
}

// Use the same media element as the audio clock for seeking and playback.
export function transport(media, plot = el("div", "plot"), speed = false) {
  media.controls = false;
  const deck = el("div", "playback"),
    seek = el("input", "scrub"),
    readout = el("span", "timecode");
  const marker = el("i", "needle");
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
  const time = () => {
    const at = media.currentTime,
      duration = Number.isFinite(media.duration) ? media.duration : 0;
    const f = duration ? at / duration : 0;
    marker.style.left = f * 100 + "%";
    seek.value = Math.round(f * 1000);
    seek.setAttribute("aria-valuetext", clock(at) + " of " + clock(duration));
    readout.textContent = clock(at) + " / " + clock(duration);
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
  if (plot.childElementCount) {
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
