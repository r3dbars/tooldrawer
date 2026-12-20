import { encodeWav } from "../tools/encode-wav.js";
import { editSample, sampleRate as rate, join, repeatDuration } from "../tools/edit-sample.js";
import { control, reportError } from "./metrics.js";

export function syncBars(bars, prev, pct) {
  const n = bars.length;
  let next = pct <= 0 ? 0 : Math.min(n, Math.ceil(pct * n));
  while (next > 0 && (next - 1) / n >= pct) next--;
  while (next < n && next / n < pct) next++;
  if (next > prev) for (let i = prev; i < next; i++) bars[i].classList.add("played");
  else if (next < prev) for (let i = next; i < prev; i++) bars[i].classList.remove("played");
  return next;
}

// The sample has known word boundaries. Only the full tool downloads Whisper.
export function initTourClip(panel) {
  const find = selector => panel.querySelector(selector);
  const phrase = find(".cut-phrase");
  const instruction = find(".sample-instruction");
  const originalInstruction = instruction.textContent;
  const audio = find("audio");
  const play = find(".play-clip");
  const save = find(".sample-save");
  const status = find(".clip-status");
  const undo = find(".undo-cut");
  const wave = find(".clip-wave");
  const clipTime = find(".clip-time");
  const frag = document.createDocumentFragment();
  const bars = Array.from({ length: 38 }, () => frag.appendChild(document.createElement("i")));
  wave.appendChild(frag);
  let tracks, loading = false, cut = false;
  let lastSpeaking = null, lastTimeText = "", lastPlayLabel = "", lastPlaying = null, lastPlayedCount = 0;

  async function prepare() {
    if (loading || tracks) return;
    loading = true;
    let stage = "network";
    try {
      const response = await fetch("/examples/heart.mp3");
      if (!response.ok) throw Object.assign(new Error("Sample request failed"), { status: response.status });
      stage = "input_decode";
      tracks = (await editSample(await response.arrayBuffer())).map(pcm => {
        const step = Math.floor(pcm.length / bars.length);
        const peaks = new Array(bars.length);
        for (let i = 0; i < bars.length; i++) {
          let sum = 0;
          const base = i * step;
          const end = base + step;
          for (let j = base; j < end; j++) {
            const v = pcm[j];
            sum += v * v;
          }
          peaks[i] = Math.sqrt(sum / step);
        }
        return {url: URL.createObjectURL(encodeWav([pcm], rate)), peaks, duration: pcm.length / rate};
      });
      update();
    } catch (error) {
      reportError(stage, error, { tool: "home" });
      status.hidden = false;
      status.textContent = "Tap play to retry";
      play.disabled = false;
    } finally {
      loading = false;
    }
  }

  function progress() {
    if (!tracks) return;
    const { duration } = tracks[Number(cut)];
    const time = audio.ended ? 0 : audio.currentTime;
    const paused = audio.paused;
    const speaking = !cut && !paused && time >= join / rate && time < join / rate + repeatDuration;
    if (speaking !== lastSpeaking) {
      lastSpeaking = speaking;
      phrase.classList.toggle("speaking", speaking);
    }
    const timeText = "0:0" + Math.round(duration - time);
    if (timeText !== lastTimeText) clipTime.textContent = lastTimeText = timeText;
    lastPlayedCount = syncBars(bars, lastPlayedCount, time / duration);
    const playLabel = paused ? (cut ? "Play edit" : "Play original") : "Pause sample";
    if (playLabel !== lastPlayLabel) {
      lastPlayLabel = playLabel;
      play.setAttribute("aria-label", playLabel);
    }
    const playing = !paused;
    if (playing !== lastPlaying) {
      lastPlaying = playing;
      play.classList.toggle("playing-clip", playing);
    }
  }
  function update() {
    audio.pause();
    phrase.setAttribute("aria-pressed", String(cut));
    instruction.textContent = cut ? "Play the shorter recording." : originalInstruction;
    status.hidden = false;
    undo.hidden = !cut;
    status.textContent = cut ? repeatDuration.toFixed(1) + "s shorter" : "Original recording";
    if (!tracks) return;
    const {url, peaks} = tracks[Number(cut)];
    audio.src = url;
    const max = Math.max(...peaks, 1);
    bars.forEach((bar, i) => bar.style.height = (4 + 35 * peaks[i] / max) + "px");
    play.disabled = false;
    if (cut) save.href = url;
    else save.removeAttribute("href");
    save.setAttribute("aria-disabled", String(!cut));
    progress();
  }
  // Undo presses the phrase from script (not trusted), so only the visitor's own press counts here.
  phrase.onclick = event => {
    cut = !cut;
    if (event?.isTrusted) control("home.clip_cut", { tool: "home", on: cut });
    update();
    prepare();
  };
  undo.onclick = () => {
    control("home.clip_undo", { tool: "home" });
    phrase.click();
    phrase.focus({ preventScroll: true });
  };
  play.onclick = async () => {
    control("home.clip_play", { tool: "home", on: audio.paused });
    if (!tracks) await prepare();
    if (!tracks) return;
    if (!audio.paused) return audio.pause();
    try { await audio.play(); }
    catch (error) {
      if (error.name !== "AbortError") {
        reportError("playback", error, { tool: "home" });
        status.hidden = false;
        status.textContent = "Playback unavailable";
      }
    }
  };
  save.addEventListener("click", () => {
    if (save.hasAttribute("href")) control("home.clip_save", { tool: "home" });
  });
  // A sample that will not decode or load in this browser (the play() rejection may not say why).
  audio.addEventListener("error", () => {
    if (audio.getAttribute("src")) reportError("playback", audio.error || new Error("Sample audio failed"), { tool: "home", err_site: "tour_clip" });
  });
  for (const event of ["play", "pause", "ended", "timeupdate"]) audio.addEventListener(event, progress);
  const visibility = new IntersectionObserver(([entry]) => {
    if (entry.isIntersecting) prepare();
    else audio.pause();
  });
  visibility.observe(panel);
  return { audio, reset() { cut = false; update(); } };
}
