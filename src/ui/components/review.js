import { glyph as icon } from "./controls.js";
import { scrollSafe } from "../../tools/controls.js";
import { control, reportError } from "../metrics.js";

export function formatTime(sec) {
  sec = Math.max(0, Math.floor((Number.isFinite(sec) ? sec : 0) + 1e-6));
  return Math.floor(sec / 60) + ":" + String(sec % 60).padStart(2, "0");
}

export function reviewPlayer(prefix) {
  return `<div class="td-review" id="${prefix}-listen" hidden>
    <audio preload="metadata" id="${prefix}-original"></audio>
    <button type="button" class="td-listen" id="${prefix}-play" aria-label="Play recording">${icon("M7 4v16l13-8z")}${icon("M8 5v14M16 5v14","pause")}</button>
    <div class="tx-seek"><canvas width="700" height="88" aria-hidden="true"></canvas>
      <input type="range" value="0" min="0" step=".01" aria-label="Recording position">
    </div>
    <span></span>
  </div>`;
}

// The owner supplies the original Blob and decoded samples separately. The
// canvas keeps just the peaks, so the decoder can release its sample buffer.
export function bindReviewPlayer(listen, showError, elapsedTime = true) {
  const audio = listen.querySelector("audio");
  const play = listen.querySelector("button"), seek = scrollSafe(listen.querySelector("input"));
  const clock = listen.querySelector("span");
  const canvas = listen.querySelector("canvas");
  const unplayed = elapsedTime ? "#89898f" : "#eee5ff";
  let ctx, frame, painted;
  function waveform(pcm) {
    ctx = canvas.getContext("2d");
    if (!ctx) return;
    painted = 0;
    ctx.clearRect(0, 0, 700, 88);
    ctx.fillStyle = unplayed;
    const step = pcm.length / 70;
    const stride = Math.max(1, Math.floor(step / 400));
    for (let i = 0; i < 70; i++) {
      let peak = 0;
      for (let j = Math.floor(i * step); j < (i + 1) * step && j < pcm.length; j += stride)
        peak = Math.max(peak, Math.abs(pcm[j]));
      const h = 3 + 40 * Math.sqrt(Math.min(1, peak));
      ctx.fillRect(i * 10, 44 - h, 5, 2 * h);
    }
  }
  // Tint the cached waveform without retaining the decoded audio.
  function position() {
    seek.value = audio.currentTime;
    if (!elapsedTime || !ctx) return;
    const x = Math.round(canvas.width * seek.valueAsNumber / +seek.max);
    if (x === painted) return;
    ctx.globalCompositeOperation = "source-atop";
    if (x < painted) {
      ctx.fillStyle = unplayed;
      ctx.fillRect(x, 0, painted - x, canvas.height);
    }
    ctx.fillStyle = getComputedStyle(canvas).color;
    ctx.fillRect(0, 0, x, canvas.height);
    ctx.globalCompositeOperation = "source-over";
    painted = x;
  }
  function animate() {
    position();
    if (!audio.paused) frame = requestAnimationFrame(animate);
  }
  play.onclick = () => {
    control("documents.review_player_play", { on: audio.paused, position_s: audio.currentTime || 0 });
    if (audio.paused) audio.play().catch(e => {
      if (e.name !== "AbortError") {
        reportError("playback", e);
        showError("Could not play this recording.");
      }
    });
    else audio.pause();
  };
  function syncPlayback() {
    play.classList.toggle("playing", !audio.paused);
    play.setAttribute("aria-label", audio.paused ? "Play recording" : "Pause recording");
    cancelAnimationFrame(frame);
    if (elapsedTime && !audio.paused) animate();
  }
  audio.onplay = audio.onpause = syncPlayback;
  function updateTime() {
    position();
    const elapsed = formatTime(audio.currentTime), total = formatTime(+seek.max);
    clock.textContent = elapsedTime ? elapsed + " / " + total : formatTime(+seek.max - audio.currentTime);
    seek.setAttribute("aria-valuetext", elapsed + " of " + total);
  }
  audio.ontimeupdate = updateTime;
  function seekRecording() {
    audio.currentTime = seek.valueAsNumber;
    updateTime();
  }
  // One seek event per release or key press, with positions only.
  let gesture = null, pending = null;
  seek.oninput = () => {
    if (!gesture && pending == null) pending = audio.currentTime || 0;
    seekRecording();
  };
  const seeked = (from, drag) => {
    const to = seek.valueAsNumber || 0;
    control("documents.review_player_seek", {
      position_s: to, jump_s: Math.abs(to - from), direction: to >= from ? "forward" : "backward",
      drag, ...(drag && gesture ? { drag_ms: performance.now() - gesture.t } : {}),
    });
    pending = null;
  };
  seek.addEventListener("pointerdown", () => { gesture = { from: audio.currentTime || 0, t: performance.now() }; });
  seek.addEventListener("pointercancel", () => { gesture = pending = null; });
  seek.addEventListener("keydown", () => { gesture = null; });
  seek.addEventListener("change", event => {
    if (!event.isTrusted) return;
    seeked(gesture ? gesture.from : pending ?? seek.valueAsNumber ?? 0, !!gesture);
    gesture = null;
  });
  // The range steps by 10 ms, too fine for a key press in either layout.
  seek.onkeydown = event => {
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
    event.preventDefault();
    const from = seek.valueAsNumber || 0;
    seek.valueAsNumber += event.key === "ArrowRight" ? 5 : -5;
    seekRecording();
    if (!event.repeat) seeked(from, false);
  };
  function clearAudio() {
    audio.pause();
    syncPlayback();
    if (audio.hasAttribute("src")) {
      if (audio.src.startsWith("blob:")) URL.revokeObjectURL(audio.src);
      audio.removeAttribute("src");
      audio.load();
    }
    listen.hidden = true;
  }
  audio.onerror = () => {
    if (!audio.error) return;
    reportError("playback", audio.error);
    clearAudio();
  };

  function load(source, duration) {
    if (audio.hasAttribute("src")) clearAudio();
    audio.src = URL.createObjectURL(source);
    // MediaRecorder files can lack a finite duration in their metadata.
    seek.max = duration;
    updateTime();
    listen.hidden = false;
  }
  return { audio, load, waveform, clearAudio };
}
