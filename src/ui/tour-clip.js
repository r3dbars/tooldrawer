import { encodeWav } from "../tools/encode-wav.js";
import { editSample, sampleRate as rate, join, repeatDuration } from "../tools/edit-sample.js";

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
  const bars = Array.from({ length: 38 }, () => wave.appendChild(document.createElement("i")));
  let tracks, loading = false, cut = false;

  async function prepare() {
    if (loading || tracks) return;
    loading = true;
    try {
      const response = await fetch("/examples/heart.mp3");
      if (!response.ok) throw Error();
      tracks = (await editSample(await response.arrayBuffer())).map(pcm => {
        const step = Math.floor(pcm.length / bars.length);
        const peaks = bars.map((_, i) => {
          const slice = pcm.subarray(i * step, (i + 1) * step);
          return Math.sqrt(slice.reduce((sum, n) => sum + n * n, 0) / step);
        });
        return {url: URL.createObjectURL(encodeWav([pcm], rate)), peaks, duration: pcm.length / rate};
      });
      update();
    } catch {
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
    phrase.classList.toggle("speaking", !cut && !audio.paused && time >= join / rate && time < join / rate + repeatDuration);
    find(".clip-time").textContent = "0:0" + Math.round(duration - time);
    bars.forEach((bar, i) => bar.classList.toggle("played", i / bars.length < time / duration));
    play.setAttribute("aria-label", audio.paused ? (cut ? "Play edit" : "Play original") : "Pause sample");
    play.classList.toggle("playing-clip", !audio.paused);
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
  phrase.onclick = () => {
    cut = !cut;
    update();
    prepare();
  };
  undo.onclick = () => {
    phrase.click();
    phrase.focus({ preventScroll: true });
  };
  play.onclick = async () => {
    if (!tracks) await prepare();
    if (!tracks) return;
    if (!audio.paused) return audio.pause();
    try { await audio.play(); }
    catch (error) {
      if (error.name !== "AbortError") {
        status.hidden = false;
        status.textContent = "Playback unavailable";
      }
    }
  };
  for (const event of ["play", "pause", "ended", "timeupdate"]) audio.addEventListener(event, progress);
  const visibility = new IntersectionObserver(([entry]) => {
    if (entry.isIntersecting) prepare();
    else audio.pause();
  });
  visibility.observe(panel);
  return { audio, reset() { cut = false; update(); } };
}
